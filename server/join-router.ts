/**
 * Join Router — public tRPC procedures for the agent sign-up flow.
 *
 * Flow:
 *  1. startSession   → creates a join_sessions row, returns sessionToken
 *  2. getSession     → returns current session state (for page refresh recovery)
 *  3. getContractTemplate → returns the active contract PDF URL
 *  4. signContract   → stores signature data, advances step to 'payment'
 *  5. initiatePayment → calls GoCardless (Instant Bank Pay + mandate), returns hosted URL
 *  6. sendTeamInvite → (Phase 4) sends invite email to team members
 *  7. acceptInvite   → (Phase 4) team member accepts invite, signs contract
 */

import { z } from "zod";
import {
  businessIdentitySchema,
  businessIdentityEqual,
} from "../shared/agreement-business-identity";
import { eq, and, isNull, desc, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { publicProcedure, protectedProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { assertAgentNotMerged } from "./agent-merge-identity";
import {
  joinSessions,
  teamInvites,
  agentTeams,
  users,
  agentCrmProfiles,
  discountCodes,
} from "../drizzle/schema";
import { getActiveContractTemplate } from "./crm-db";
import { generateUniqueAgentIdForUser } from "./agent-crm-db";
import {
  createJoinBillingRequest,
  createBillingRequestFlow,
} from "./gocardless";
import {
  MEMBERSHIP_TIERS,
  MEMBERSHIP_TYPES,
  PAYMENT_DAYS,
  TIER_LABELS,
  TYPE_LABELS,
  MEMBER_COUNTS,
  LEGACY_JOINING_FEES,
} from "../shared/membership";
import { sendDirectEmail } from "./email";
import {
  assertNoManuallyRecoveredJoinForEmail,
  ManualJoiningFeeReceiptError,
} from "./join-manual-receipt";
import { nanoid } from "nanoid";
import bcrypt from "bcryptjs";
import { sdk } from "./_core/sdk";
import { readMembershipFeeSchedule } from "./membership-fee-registry";
import { resolveJoinSessionFeeSchedule } from "./join-direct-debit";
import type { AgreementFeeSchedule } from "../shared/agreement-fee-schedule";
import { getSessionCookieOptions } from "./_core/cookies";
import { COOKIE_NAME } from "@shared/const";
import { completeJoinPassword } from "./mfa-join-password";
import { beginPortalLogin } from "./mfa-login";
import {
  assertContractTemplateUnchanged,
  assertGenuineAgreementSigner,
  getPreparedEvidenceBySource,
  loadContractSigningDocument,
  prepareContractEvidence,
  savePreparedEvidence,
} from "./signed-agreements";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function generateSessionToken(): string {
  return nanoid(64);
}

function sessionExpiresAt(): Date {
  const d = new Date();
  d.setHours(d.getHours() + 24);
  return d;
}

async function getSessionByToken(token: string) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select()
    .from(joinSessions)
    .where(eq(joinSessions.sessionToken, token))
    .limit(1);
  if (rows[0]?.userId) await assertAgentNotMerged(rows[0].userId);
  return rows[0] ?? null;
}

async function pricingFeeSchedule(
  sessionToken?: string
): Promise<AgreementFeeSchedule> {
  if (!sessionToken) return readMembershipFeeSchedule();
  const session = await getSessionByToken(sessionToken);
  if (!session)
    throw new TRPCError({ code: "NOT_FOUND", message: "Session not found" });
  if (session.expiresAt <= new Date())
    throw new TRPCError({ code: "FORBIDDEN", message: "Session expired" });
  return resolveJoinSessionFeeSchedule(session);
}

function feeSchedulePrice(
  schedule: AgreementFeeSchedule,
  type: (typeof MEMBERSHIP_TYPES)[number],
  tier: (typeof MEMBERSHIP_TIERS)[number]
) {
  const price = schedule.prices.find(row => row.membershipType === type);
  if (!price || !MEMBERSHIP_TIERS.includes(tier))
    throw new TRPCError({
      code: "CONFLICT",
      message: "Membership pricing could not be verified. Please contact JLT.",
    });
  return {
    joiningFeePence: price.joiningFeePence,
    monthlyPence:
      tier === "first_class"
        ? price.firstClassMonthlyPence
        : price.businessClassMonthlyPence,
  };
}

function assertJoinSigner(
  session: typeof joinSessions.$inferSelect,
  user: { id: number; email: string | null } | null
) {
  // The opaque token is the authority for anonymous applications. An authenticated
  // caller must additionally be the session's owner, never another logged-in agent.
  if (
    user &&
    (session.userId != null
      ? session.userId !== user.id
      : user.email?.trim().toLowerCase() !== session.email.trim().toLowerCase())
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This sign-up belongs to a different person.",
    });
  }
}

function contractSnapshot(templateId: number, documentSha256: string) {
  return JSON.stringify({
    kind: "frozen-contract-pdf-v1",
    templateId,
    documentSha256,
    description:
      "The exact original PDF is retained in private agreement evidence; this is its binding metadata, not a full-text copy.",
  });
}

async function contractRecordHash(
  documentSha256: string,
  signature: string,
  signedAt: Date,
  signerName: string,
  ip: string | null
) {
  const { createHash } = await import("crypto");
  return createHash("sha256")
    .update(
      [
        documentSha256,
        signature,
        signedAt.toISOString(),
        signerName,
        ip ?? "",
      ].join("|")
    )
    .digest("hex");
}

function assertJoinReplay(
  session: typeof joinSessions.$inferSelect,
  input: {
    templateId: number;
    documentSha256: string;
    signatureDataUrl: string;
    signerName: string;
  }
) {
  let snapshot: {
    kind?: string;
    templateId?: number;
    documentSha256?: string;
  } = {};
  try {
    snapshot = JSON.parse(session.contractTextSnapshot ?? "null") ?? {};
  } catch {
    /* Legacy text remains untouched. */
  }
  if (
    snapshot.kind === "frozen-contract-pdf-v1" &&
    (snapshot.templateId !== input.templateId ||
      snapshot.documentSha256 !== input.documentSha256 ||
      session.signatureDataUrl !== input.signatureDataUrl ||
      session.signerName !== input.signerName ||
      !session.consentConfirmed)
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "This contract has already been signed with different evidence.",
    });
  }
}

// ─── Join Router ──────────────────────────────────────────────────────────────

export const joinRouter = router({
  /**
   * Step 1: Start a new join session.
   * Called when the user submits the plan selection form.
   * Returns a sessionToken stored in localStorage.
   */
  startSession: publicProcedure
    .input(
      z.object({
        email: z.string().email("Please enter a valid email address"),
        membershipTier: z.enum(MEMBERSHIP_TIERS),
        membershipType: z.enum(MEMBERSHIP_TYPES),
        feeScheduleVersion: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[A-Za-z0-9._-]+$/)
          .optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database unavailable",
        });

      try {
        await assertNoManuallyRecoveredJoinForEmail(db, input.email);
      } catch (error) {
        if (error instanceof ManualJoiningFeeReceiptError)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Your joining fee has already been recorded. Please sign in or contact JLT; do not pay again.",
          });
        throw error;
      }
      // Check if there's already an active session for this email
      // (allow re-use if not yet complete)
      const existing = await db
        .select()
        .from(joinSessions)
        .where(eq(joinSessions.email, input.email))
        .orderBy(joinSessions.createdAt)
        .limit(1);

      if (existing[0]?.userId) await assertAgentNotMerged(existing[0].userId);
      // If an active (non-expired, non-complete) session exists, return it
      if (
        existing[0] &&
        existing[0].step !== "complete" &&
        existing[0].expiresAt > new Date()
      ) {
        return db.transaction(async tx => {
          const [current] = await tx
            .select()
            .from(joinSessions)
            .where(eq(joinSessions.id, existing[0].id))
            .limit(1)
            .for("update");
          if (
            !current ||
            current.step === "complete" ||
            current.expiresAt <= new Date()
          )
            throw new TRPCError({
              code: "CONFLICT",
              message: "Sign-up changed. Please refresh.",
            });
          const signed = !!(
            current.contractSignedAt || current.signatureDataUrl
          );
          if (
            signed &&
            (current.membershipTier !== input.membershipTier ||
              current.membershipType !== input.membershipType)
          ) {
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "The signed membership plan cannot be changed. Please continue your existing sign-up or contact JLT.",
            });
          }
          // Resolve before writing; a resumed application never moves its original fee date.
          const feeSchedule = await resolveJoinSessionFeeSchedule(current, tx);
          const resetUnsignedPayment = current.step === "payment" && !signed;
          const resumeStep = resetUnsignedPayment ? "contract" : current.step;
          await tx
            .update(joinSessions)
            .set({
              membershipTier: input.membershipTier,
              membershipType: input.membershipType,
              step: resumeStep,
              ...(resetUnsignedPayment
                ? { billingRequestId: null, billingRequestFlowUrl: null }
                : {}),
            })
            .where(eq(joinSessions.id, current.id));
          return {
            sessionToken: current.sessionToken,
            step: resumeStep,
            isResumed: true,
            feeSchedule,
          };
        });
      }

      // Create a new session
      const sessionToken = generateSessionToken();
      const expiresAt = sessionExpiresAt();
      const createdAt = new Date();
      createdAt.setMilliseconds(0); // Match the persisted MySQL timestamp used by every later fee lookup.
      const feeSchedule = await readMembershipFeeSchedule(createdAt, db);
      if (
        input.feeScheduleVersion !== undefined &&
        input.feeScheduleVersion !== feeSchedule.version
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "Membership fees have changed. Please review the current pricing before starting your sign-up.",
        });
      }

      await db.insert(joinSessions).values({
        sessionToken,
        email: input.email,
        membershipTier: input.membershipTier,
        membershipType: input.membershipType,
        step: "contract",
        expiresAt,
        createdAt,
      });

      return {
        sessionToken,
        step: "contract",
        isResumed: false,
        feeSchedule,
      };
    }),

  /**
   * Get the current session state (for page refresh recovery).
   */
  getSession: publicProcedure
    .input(z.object({ sessionToken: z.string() }))
    .query(async ({ input }) => {
      const session = await getSessionByToken(input.sessionToken);
      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Session not found or expired",
        });
      }
      if (session.expiresAt < new Date()) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Session has expired. Please start again.",
        });
      }
      const feeSchedule = await resolveJoinSessionFeeSchedule(session);
      const price = feeSchedulePrice(
        feeSchedule,
        (session.membershipType ?? "solo") as (typeof MEMBERSHIP_TYPES)[number],
        (session.membershipTier ??
          "business_class") as (typeof MEMBERSHIP_TIERS)[number]
      );
      return {
        email: session.email,
        membershipTier: session.membershipTier,
        membershipType: session.membershipType,
        step: session.step,
        contractSignedAt: session.contractSignedAt,
        billingRequestFlowUrl: session.billingRequestFlowUrl,
        joiningFeePaidAt: session.joiningFeePaidAt,
        userId: session.userId,
        feeSchedule,
        ...price,
        discountCode: session.discountCode,
        discountedFeePence: session.discountedFeePence,
      };
    }),

  /**
   * Get the active contract template PDF URL.
   * Called on the contract signing page to display the PDF.
   */
  getContractTemplate: publicProcedure
    .input(
      z
        .object({
          sessionToken: z.string().min(1).optional(),
          inviteToken: z.string().min(1).optional(),
        })
        .refine(
          value => !(value.sessionToken && value.inviteToken),
          "Choose a sign-up or invitation, not both"
        )
        .optional()
    )
    .query(async ({ input }) => {
      let feeSchedule: AgreementFeeSchedule;
      if (input?.inviteToken) {
        const db = await getDb();
        if (!db)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Database unavailable",
          });
        const [invite] = await db
          .select()
          .from(teamInvites)
          .where(eq(teamInvites.token, input.inviteToken))
          .limit(1);
        if (!invite)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Invite not found",
          });
        if (invite.status !== "pending" || invite.expiresAt <= new Date())
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "This invitation is no longer pending or has expired",
          });
        feeSchedule = await readMembershipFeeSchedule(invite.createdAt, db);
      } else {
        feeSchedule = await pricingFeeSchedule(input?.sessionToken);
      }
      const template = await getActiveContractTemplate();
      if (!template) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No contract template available. Please contact JLT Group.",
        });
      }
      return {
        id: template.id,
        name: template.name,
        pdfUrl: template.pdfUrl,
        ...(await loadContractSigningDocument(template, feeSchedule)),
      };
    }),

  /**
   * Step 2: Sign the contract.
   * Stores drawn + typed signature, advances step to 'payment'.
   */
  signContract: publicProcedure
    .input(
      z.object({
        sessionToken: z.string(),
        signatureDataUrl: z.string().min(1, "Signature is required"),
        signerName: z.string().trim().min(2, "Please enter your full name"),
        signerAddress: z.string().min(5, "Please enter your address"),
        templateId: z.number().int().positive(),
        documentSha256: z.string().regex(/^[a-f0-9]{64}$/),
        consentConfirmed: z.literal(true),
        businessIdentity: businessIdentitySchema,
        feeScheduleVersion: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[A-Za-z0-9._-]+$/),
        signingUserAgent: z.string().optional(),
        contractTextSnapshot: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const signer = await assertGenuineAgreementSigner(ctx);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const session = await getSessionByToken(input.sessionToken);
      if (!session)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Session not found",
        });
      if (session.expiresAt < new Date())
        throw new TRPCError({ code: "FORBIDDEN", message: "Session expired" });
      assertJoinSigner(session, signer);
      const replay = async (current: typeof session, writer: any = db) => {
        assertJoinReplay(current, input);
        const saved = await getPreparedEvidenceBySource(
          "join",
          current.id,
          writer
        );
        const frozen = current.contractTextSnapshot?.includes(
          '"kind":"frozen-contract-pdf-v1"'
        );
        if (saved || frozen) {
          if (!current.contractSignedAt)
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "Stored contract evidence is incomplete. Please contact JLT.",
            });
          const expectedHash = await contractRecordHash(
            input.documentSha256,
            input.signatureDataUrl,
            current.contractSignedAt!,
            input.signerName,
            current.ipAddress
          );
          if (expectedHash !== current.contractHash)
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "Stored contract evidence does not match this signature.",
            });
          const { createHash } = await import("crypto");
          const signatureSha256 = createHash("sha256")
            .update(
              Buffer.from(
                input.signatureDataUrl.replace(/^data:image\/png;base64,/, ""),
                "base64"
              )
            )
            .digest("hex");
          if (
            !saved ||
            saved.source !== "join" ||
            saved.sourceId !== current.id ||
            saved.templateId !== input.templateId ||
            (saved.userId != null && saved.userId !== current.userId) ||
            saved.originalSha256 !== input.documentSha256 ||
            current.signatureDataUrl !== input.signatureDataUrl ||
            current.signerName !== input.signerName ||
            current.signerAddress !== input.signerAddress ||
            current.consentConfirmed !== true ||
            saved.metadata.signatureSha256 !== signatureSha256 ||
            saved.metadata.signerName !== input.signerName ||
            saved.metadata.signerEmail !== current.email ||
            saved.metadata.signerAddress !== input.signerAddress ||
            saved.metadata.ipAddress !== current.ipAddress ||
            saved.metadata.userAgent !== current.signingUserAgent ||
            saved.metadata.signedAt !==
              current.contractSignedAt.toISOString() ||
            saved.metadata.consentConfirmed !== true ||
            !businessIdentityEqual(
              saved.metadata.businessIdentity,
              input.businessIdentity
            ) ||
            (saved.metadata.feeSchedule &&
              saved.metadata.feeSchedule.version !== input.feeScheduleVersion)
          ) {
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "Saved contract evidence could not be verified. Please contact JLT.",
            });
          }
        }
        return { success: true, alreadySigned: true, step: current.step };
      };
      if (session.contractSignedAt || session.signatureDataUrl)
        return replay(session);
      const assertSignable = (current: typeof session) => {
        if (
          current.step !== "contract" ||
          current.joiningFeeManualReceipt != null ||
          current.joiningFeePaidAt
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "This sign-up is no longer at the contract step. Please continue onboarding or contact JLT.",
          });
        }
      };
      assertSignable(session);
      try {
        await assertNoManuallyRecoveredJoinForEmail(db, session.email);
      } catch (error) {
        if (error instanceof ManualJoiningFeeReceiptError)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Your joining fee has already been recorded. Please sign in or contact JLT; do not pay again.",
          });
        throw error;
      }

      // Capture IP address
      const signingIp =
        (ctx.req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ??
        ctx.req.socket?.remoteAddress ??
        null;

      const signedAt = new Date();
      signedAt.setMilliseconds(0); // Existing MySQL timestamp columns retain whole seconds.
      const signingUserAgent =
        (ctx.req.headers["user-agent"] as string | undefined) ??
        input.signingUserAgent ??
        null;
      const prepared = await prepareContractEvidence(
        {
          source: "join",
          sourceId: session.id,
          userId: session.userId,
          templateId: input.templateId,
          documentSha256: input.documentSha256,
          signerName: input.signerName,
          signerEmail: session.email,
          signerAddress: input.signerAddress,
          signatureImage: input.signatureDataUrl,
          consentConfirmed: input.consentConfirmed,
          businessIdentity: input.businessIdentity,
          feeScheduleVersion: input.feeScheduleVersion,
          signedAt,
          ipAddress: signingIp,
          userAgent: signingUserAgent,
        },
        await readMembershipFeeSchedule(session.createdAt, db)
      );
      const contractHash = await contractRecordHash(
        input.documentSha256,
        input.signatureDataUrl,
        signedAt,
        input.signerName,
        signingIp
      );
      const currentSigner = await assertGenuineAgreementSigner(ctx);
      return db.transaction(async tx => {
        const [current] = await tx
          .select()
          .from(joinSessions)
          .where(eq(joinSessions.id, session.id))
          .limit(1)
          .for("update");
        if (!current || current.sessionToken !== input.sessionToken)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Session not found",
          });
        if (current.expiresAt < new Date())
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Session expired",
          });
        assertJoinSigner(current, currentSigner);
        if (
          current.userId !== session.userId ||
          current.email !== session.email ||
          current.membershipTier !== session.membershipTier ||
          current.membershipType !== session.membershipType ||
          String(current.createdAt) !== String(session.createdAt)
        )
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "Sign-up identity or reviewed plan changed. Please refresh.",
          });
        if (current.contractSignedAt || current.signatureDataUrl)
          return replay(current, tx);
        assertSignable(current);
        // This existing helper uses only select(); its older annotation requires
        // a full DB (including $client), although a transaction exposes that reader.
        try {
          await assertNoManuallyRecoveredJoinForEmail(
            tx as unknown as Parameters<
              typeof assertNoManuallyRecoveredJoinForEmail
            >[0],
            current.email
          );
        } catch (error) {
          if (error instanceof ManualJoiningFeeReceiptError)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "Your joining fee has already been recorded. Please contact JLT; do not pay again.",
            });
          throw error;
        }
        await assertContractTemplateUnchanged(tx, prepared);
        await tx
          .update(joinSessions)
          .set({
            signatureDataUrl: input.signatureDataUrl,
            signerName: input.signerName,
            signerAddress: input.signerAddress,
            contractSignedAt: signedAt,
            step: "payment",
            ipAddress: signingIp,
            signingUserAgent,
            consentConfirmed: true,
            contractTextSnapshot: contractSnapshot(
              input.templateId,
              input.documentSha256
            ),
            contractHash,
          })
          .where(eq(joinSessions.id, current.id));
        await savePreparedEvidence(tx, prepared);
        return { success: true, alreadySigned: false, step: "payment" };
      });
    }),

  /**
   * Step 3: Initiate payment.
   * Creates a GoCardless Billing Request with:
   *   - payment_request: Instant Bank Pay (joining fee)
   *   - mandate_request: BACS Direct Debit mandate
   * Returns the GoCardless hosted page URL to redirect the user to.
   */
  initiatePayment: publicProcedure
    .input(
      z.object({
        sessionToken: z.string(),
        origin: z.string().url(), // window.location.origin from frontend
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const session = await getSessionByToken(input.sessionToken);
      if (!session)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Session not found",
        });
      if (session.expiresAt < new Date())
        throw new TRPCError({ code: "FORBIDDEN", message: "Session expired" });
      if (
        session.joiningFeeManualReceipt != null ||
        session.step === "complete" ||
        session.joiningFeePaidAt
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Joining fee already recorded. Do not pay again; contact JLT to finish onboarding.",
        });
      }
      try {
        await assertNoManuallyRecoveredJoinForEmail(db, session.email);
      } catch (error) {
        if (error instanceof ManualJoiningFeeReceiptError)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Joining fee already recorded. Do not pay again; contact JLT to finish onboarding.",
          });
        throw error;
      }
      if (!session.contractSignedAt) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Please sign the contract first",
        });
      }

      // If already initiated, return the existing URL (idempotency)
      if (session.billingRequestFlowUrl && session.step === "payment") {
        return { authorisationUrl: session.billingRequestFlowUrl };
      }

      const tier = (session.membershipTier ??
        "business_class") as (typeof MEMBERSHIP_TIERS)[number];
      const type = (session.membershipType ??
        "solo") as (typeof MEMBERSHIP_TYPES)[number];
      const tierLabel = TIER_LABELS[tier];
      const typeLabel = TYPE_LABELS[type];

      // Resolve joining fee — use discounted fee if a valid code was applied to this session
      const feeSchedule = await resolveJoinSessionFeeSchedule(session, db);
      let joiningFee = feeSchedulePrice(
        feeSchedule,
        type,
        tier
      ).joiningFeePence;
      if (session.discountedFeePence != null) {
        joiningFee = session.discountedFeePence;
      }

      // Build name parts from signer name
      const nameParts = (session.signerName ?? "").trim().split(/\s+/);
      const givenName = nameParts[0] ?? "";
      const familyName = nameParts.slice(1).join(" ") || undefined;

      // Create GoCardless Billing Request with Instant Bank Pay + mandate
      const brq = await createJoinBillingRequest({
        amountPence: joiningFee,
        description: `JLT Group Joining Fee — ${tierLabel} ${typeLabel}`,
      });

      // Create the hosted flow — prefilled_customer goes here, not in billing_request
      const flow = await createBillingRequestFlow({
        billingRequestId: brq.id,
        redirectUri: `${input.origin}/join/complete?token=${session.sessionToken}`,
        exitUri: `${input.origin}/join?step=payment&token=${session.sessionToken}`,
        prefilledCustomer: {
          givenName,
          familyName,
          email: session.email,
        },
      });

      // NOTE: gc_mandates row is created in the billing_request.fulfilled webhook
      // (not here) so we always have the real userId before inserting.

      // Store billing request details in session
      await db
        .update(joinSessions)
        .set({
          billingRequestId: brq.id,
          billingRequestFlowUrl: flow.authorisation_url,
        })
        .where(eq(joinSessions.id, session.id));

      return { authorisationUrl: flow.authorisation_url };
    }),

  /**
   * Get pricing info for display on the plan selection page.
   */
  getPricing: publicProcedure
    .input(z.object({ sessionToken: z.string().min(1).optional() }).optional())
    .query(async ({ input }) => {
      const feeSchedule = await pricingFeeSchedule(input?.sessionToken);
      const tiers = MEMBERSHIP_TIERS.map(tier => ({
        tier,
        label: TIER_LABELS[tier],
        types: MEMBERSHIP_TYPES.map(type => ({
          type,
          label: TYPE_LABELS[type],
          memberCount: MEMBER_COUNTS[type],
          ...feeSchedulePrice(feeSchedule, type, tier),
        })),
      }));
      // Also expose a per-type map for easy frontend lookup
      const joiningFees = Object.fromEntries(
        MEMBERSHIP_TYPES.map(type => [
          type,
          feeSchedulePrice(feeSchedule, type, "business_class").joiningFeePence,
        ])
      ) as Record<string, number>;
      return {
        tiers,
        joiningFeePence: joiningFees.solo, // kept for backwards compat
        joiningFees,
        paymentDays: [...PAYMENT_DAYS],
        feeSchedule,
        feeScheduleVersion: feeSchedule.version,
      };
    }),

  /**
   * Validate a discount code for a given membership type.
   * Returns the resolved fee if valid, or an error message if not.
   * Does NOT apply the code yet — call applyDiscountCode to commit it.
   */
  validateDiscountCode: publicProcedure
    .input(
      z.object({
        code: z.string().min(1),
        membershipType: z.enum(MEMBERSHIP_TYPES),
        sessionToken: z.string().min(1).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const rows = await db
        .select()
        .from(discountCodes)
        .where(eq(discountCodes.code, input.code.toUpperCase().trim()))
        .limit(1);
      const dc = rows[0];

      if (!dc || !dc.isActive) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Invalid or expired discount code",
        });
      }
      if (dc.expiresAt && dc.expiresAt < new Date()) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This discount code has expired",
        });
      }
      if (dc.maxUses != null && dc.usedCount >= dc.maxUses) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This discount code has reached its usage limit",
        });
      }

      // Resolve the fee for the requested membership type
      const feeMap: Record<string, number | null | undefined> = {
        solo: dc.soloFeePence,
        duo: dc.duoFeePence,
        trio: dc.trioFeePence,
      };
      const overrideFee = feeMap[input.membershipType];
      // Fall back to legacy fee if the code doesn't specify an amount for this type
      const resolvedFee =
        overrideFee ?? LEGACY_JOINING_FEES[input.membershipType];
      const feeSchedule = await pricingFeeSchedule(input.sessionToken);
      const standardFee = feeSchedulePrice(
        feeSchedule,
        input.membershipType,
        "business_class"
      ).joiningFeePence;
      const savingPence = standardFee - resolvedFee;

      return {
        valid: true,
        code: dc.code,
        description: dc.description,
        resolvedFeePence: resolvedFee,
        standardFeePence: standardFee,
        savingPence,
      };
    }),

  /**
   * Apply a validated discount code to a join session.
   * Stores the resolved fee on the session so initiatePayment uses it.
   */
  applyDiscountCode: publicProcedure
    .input(
      z.object({
        sessionToken: z.string(),
        code: z.string().min(1),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const session = await getSessionByToken(input.sessionToken);
      if (!session)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Session not found",
        });
      if (session.expiresAt < new Date())
        throw new TRPCError({ code: "FORBIDDEN", message: "Session expired" });

      const type = (session.membershipType ??
        "solo") as (typeof MEMBERSHIP_TYPES)[number];

      const rows = await db
        .select()
        .from(discountCodes)
        .where(eq(discountCodes.code, input.code.toUpperCase().trim()))
        .limit(1);
      const dc = rows[0];

      if (!dc || !dc.isActive) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Invalid or expired discount code",
        });
      }
      if (dc.expiresAt && dc.expiresAt < new Date()) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This discount code has expired",
        });
      }
      if (dc.maxUses != null && dc.usedCount >= dc.maxUses) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This discount code has reached its usage limit",
        });
      }

      const feeMap: Record<string, number | null | undefined> = {
        solo: dc.soloFeePence,
        duo: dc.duoFeePence,
        trio: dc.trioFeePence,
      };
      const resolvedFee = feeMap[type] ?? LEGACY_JOINING_FEES[type];
      const feeSchedule = await resolveJoinSessionFeeSchedule(session, db);
      const standardFee = feeSchedulePrice(
        feeSchedule,
        type,
        "business_class"
      ).joiningFeePence;

      // Save to session — also clear any stale billing request so initiatePayment
      // creates a fresh one at the discounted price rather than returning the old full-price URL.
      await db
        .update(joinSessions)
        .set({
          discountCode: dc.code,
          discountedFeePence: resolvedFee,
          billingRequestId: null,
          billingRequestFlowUrl: null,
        })
        .where(eq(joinSessions.id, session.id));

      return {
        success: true,
        resolvedFeePence: resolvedFee,
        savingPence: standardFee - resolvedFee,
      };
    }),

  /**
   * Send a team member invite email.
   * Called after the team leader completes sign-up.
   * (Phase 4 — team leader must have a userId set on their session)
   */
  sendTeamInvite: publicProcedure
    .input(
      z.object({
        sessionToken: z.string(),
        invitedEmail: z.string().email(),
        origin: z.string().url(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const session = await getSessionByToken(input.sessionToken);
      if (!session)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Session not found",
        });
      if (!session.userId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Sign-up not yet complete",
        });
      }
      if (session.membershipType === "solo") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Solo membership does not support team members",
        });
      }

      // Get or create the team record
      const leader = await db
        .select()
        .from(users)
        .where(eq(users.id, session.userId))
        .limit(1);
      if (!leader[0])
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Leader account not found",
        });

      // Find the team for this leader (via agentCrmProfiles.teamId)
      const leaderProfile = await db
        .select()
        .from(agentCrmProfiles)
        .where(eq(agentCrmProfiles.userId, session.userId))
        .limit(1);

      let teamId = leaderProfile[0]?.teamId;
      if (!teamId) {
        // Create a team record
        const tierLabel =
          TIER_LABELS[
            (session.membershipTier ??
              "business_class") as (typeof MEMBERSHIP_TIERS)[number]
          ];
        const typeLabel =
          TYPE_LABELS[
            (session.membershipType ??
              "duo") as (typeof MEMBERSHIP_TYPES)[number]
          ];
        const [teamResult] = await db.insert(agentTeams).values({
          name: `${leader[0].name ?? session.email} — ${tierLabel} ${typeLabel}`,
          membershipTier: session.membershipTier ?? undefined,
        });
        teamId = (teamResult as any).insertId as number;

        // Link leader to team
        await db
          .update(agentCrmProfiles)
          .set({ teamId })
          .where(eq(agentCrmProfiles.userId, session.userId));
      }

      // Check if already invited
      const existingInvite = await db
        .select()
        .from(teamInvites)
        .where(
          and(
            eq(teamInvites.teamId, teamId),
            sql`LOWER(${teamInvites.invitedEmail}) = LOWER(${input.invitedEmail})`
          )
        )
        .limit(1);

      if (
        existingInvite[0] &&
        existingInvite[0].status === "pending" &&
        existingInvite[0].expiresAt > new Date()
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "An invite has already been sent to this email",
        });
      }

      // Generate invite token
      const token = nanoid(64);
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 7); // 7-day expiry

      await db.insert(teamInvites).values({
        teamId,
        leaderId: session.userId,
        invitedEmail: input.invitedEmail,
        token,
        status: "pending",
        expiresAt,
      });

      // Send invite email
      const inviteUrl = `${input.origin}/join/accept?token=${token}`;
      const tierLabel =
        TIER_LABELS[
          (session.membershipTier ??
            "business_class") as (typeof MEMBERSHIP_TIERS)[number]
        ];
      const typeLabel =
        TYPE_LABELS[
          (session.membershipType ?? "duo") as (typeof MEMBERSHIP_TYPES)[number]
        ];
      const leaderName = leader[0].name ?? "Your team leader";

      await sendDirectEmail({
        toEmail: input.invitedEmail,
        toName: input.invitedEmail,
        subject: `You've been invited to join JLT Group — ${tierLabel} ${typeLabel}`,
        html: `
          <div style="font-family:'Poppins',Arial,sans-serif;max-width:600px;margin:0 auto;background:#FFF6ED;padding:32px;border-radius:16px;">
            <div style="text-align:center;margin-bottom:24px;">
              <div style="background:#70FFE8;border-radius:50%;width:56px;height:56px;display:inline-flex;align-items:center;justify-content:center;">
                <span style="font-weight:700;color:#414141;font-size:1rem">JLT</span>
              </div>
              <h1 style="color:#414141;font-size:1.4rem;margin:16px 0 4px;">You're invited to join JLT Group</h1>
              <p style="color:#6b7280;font-size:.9rem;margin:0;">${leaderName} has invited you to join their ${tierLabel} ${typeLabel} membership.</p>
            </div>
            <div style="background:#fff;border-radius:12px;padding:24px;margin-bottom:24px;">
              <p style="color:#414141;margin:0 0 16px;">As a team member, you'll need to:</p>
              <ol style="color:#414141;padding-left:20px;margin:0;">
                <li style="margin-bottom:8px;">Review and sign the JLT Group membership contract</li>
                <li style="margin-bottom:8px;">Complete your agent profile</li>
                <li style="margin-bottom:8px;">Upload your ID and proof of address</li>
              </ol>
              <p style="color:#6b7280;font-size:.85rem;margin:16px 0 0;"><strong>No payment required</strong> — your team leader covers the joining fee and monthly subscription.</p>
            </div>
            <div style="text-align:center;">
              <a href="${inviteUrl}" style="display:inline-block;background:#70FFE8;color:#414141;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:700;font-size:1rem;">Accept Invitation</a>
              <p style="color:#9ca3af;font-size:.75rem;margin:16px 0 0;">This invitation expires in 7 days. If you did not expect this email, please ignore it.</p>
            </div>
          </div>
        `,
      });

      return { success: true };
    }),

  /**
   * Get invite details by token (for the /join/accept page).
   */
  getInvite: publicProcedure
    .input(z.object({ token: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const rows = await db
        .select()
        .from(teamInvites)
        .where(eq(teamInvites.token, input.token))
        .limit(1);

      const invite = rows[0];
      if (!invite)
        throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
      if (invite.status === "accepted")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This invite has already been accepted",
        });
      if (invite.expiresAt < new Date())
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This invite has expired",
        });

      // Get team info
      const teamRows = await db
        .select()
        .from(agentTeams)
        .where(eq(agentTeams.id, invite.teamId))
        .limit(1);

      // Get leader info
      const leaderRows = await db
        .select({ name: users.name, email: users.email })
        .from(users)
        .where(eq(users.id, invite.leaderId))
        .limit(1);

      return {
        invitedEmail: invite.invitedEmail,
        teamName: teamRows[0]?.name ?? "JLT Group Team",
        membershipTier: teamRows[0]?.membershipTier ?? null,
        leaderName: leaderRows[0]?.name ?? "Your team leader",
        expiresAt: invite.expiresAt,
      };
    }),

  /**
   * Accept a team invite: sign contract and complete onboarding (no payment).
   * The invited person must already have an account (via /register or OAuth).
   */
  acceptInvite: protectedProcedure
    .input(
      z.object({
        token: z.string(),
        signatureDataUrl: z.string().min(1),
        signerName: z.string().trim().min(2),
        signerAddress: z.string().min(5),
        signingUserAgent: z.string().optional(),
        templateId: z.number().int().positive(),
        documentSha256: z.string().regex(/^[a-f0-9]{64}$/),
        consentConfirmed: z.literal(true),
        businessIdentity: businessIdentitySchema,
        feeScheduleVersion: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[A-Za-z0-9._-]+$/),
        contractTextSnapshot: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const signer = await assertGenuineAgreementSigner(ctx);
      if (!signer) throw new TRPCError({ code: "UNAUTHORIZED" });
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Validate invite
      const rows = await db
        .select()
        .from(teamInvites)
        .where(eq(teamInvites.token, input.token))
        .limit(1);
      const invite = rows[0];
      if (!invite)
        throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
      if (invite.status === "accepted")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Already accepted",
        });
      if (invite.status !== "pending")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This invitation is no longer pending.",
        });
      if (invite.expiresAt < new Date())
        throw new TRPCError({ code: "FORBIDDEN", message: "Invite expired" });
      const signedInEmail = signer.email?.trim().toLowerCase();
      if (
        !signedInEmail ||
        signedInEmail !== invite.invitedEmail.trim().toLowerCase()
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Please sign in with the email address that received this team invitation.",
        });
      }

      const [teamRows, leaderRows] = await Promise.all([
        db
          .select({
            membershipTier: agentTeams.membershipTier,
            monthlySub: agentTeams.monthlySub,
          })
          .from(agentTeams)
          .where(eq(agentTeams.id, invite.teamId))
          .limit(1),
        db
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, invite.leaderId))
          .limit(1),
      ]);
      const team = teamRows[0];
      const signingIp =
        (ctx.req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ??
        ctx.req.socket?.remoteAddress ??
        null;
      const signedAt = new Date();
      signedAt.setMilliseconds(0); // Match the original timestamp and certificate exactly.
      const signingUserAgent =
        (ctx.req.headers["user-agent"] as string | undefined) ??
        input.signingUserAgent ??
        null;
      const prepared = await prepareContractEvidence(
        {
          source: "invite",
          sourceId: invite.id,
          userId: signer.id,
          templateId: input.templateId,
          documentSha256: input.documentSha256,
          signerName: input.signerName,
          signerEmail: invite.invitedEmail,
          signerAddress: input.signerAddress,
          signatureImage: input.signatureDataUrl,
          consentConfirmed: input.consentConfirmed,
          businessIdentity: input.businessIdentity,
          feeScheduleVersion: input.feeScheduleVersion,
          signedAt,
          ipAddress: signingIp,
          userAgent: signingUserAgent,
        },
        await readMembershipFeeSchedule(invite.createdAt, db)
      );
      const contractHash = await contractRecordHash(
        input.documentSha256,
        input.signatureDataUrl,
        signedAt,
        input.signerName,
        signingIp
      );

      const currentSigner = await assertGenuineAgreementSigner(ctx);
      if (
        !currentSigner ||
        currentSigner.id !== ctx.user.id ||
        currentSigner.email?.trim().toLowerCase() !== signedInEmail
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Your invitation signing identity changed. Please refresh.",
        });
      }
      return db.transaction(async tx => {
        const [currentInvite] = await tx
          .select()
          .from(teamInvites)
          .where(eq(teamInvites.id, invite.id))
          .limit(1)
          .for("update");
        if (!currentInvite || currentInvite.token !== input.token)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Invite not found",
          });
        if (currentInvite.status !== "pending")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This invitation is no longer pending.",
          });
        if (currentInvite.expiresAt < new Date())
          throw new TRPCError({ code: "FORBIDDEN", message: "Invite expired" });
        if (
          currentInvite.invitedEmail.trim().toLowerCase() !== signedInEmail ||
          currentInvite.teamId !== invite.teamId ||
          currentInvite.invitedEmail !== invite.invitedEmail ||
          currentInvite.leaderId !== invite.leaderId ||
          String(currentInvite.createdAt) !== String(invite.createdAt)
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "This invitation belongs to a different person or team.",
          });
        }
        await assertContractTemplateUnchanged(tx, prepared);

        // Retire every outstanding link for this email and team before accepting
        // the one that was actually signed. This preserves the invite audit trail.
        await tx
          .update(teamInvites)
          .set({ status: "expired" })
          .where(
            and(
              eq(teamInvites.teamId, invite.teamId),
              eq(teamInvites.status, "pending"),
              sql`LOWER(${teamInvites.invitedEmail}) = LOWER(${invite.invitedEmail})`
            )
          );
        await tx
          .update(teamInvites)
          .set({
            status: "accepted",
            acceptedAt: signedAt,
            acceptedByUserId: currentSigner.id,
          })
          .where(eq(teamInvites.id, invite.id));

        // Store a dedicated record for the contract actually signed for this team.
        // An abandoned personal application must not become the CRM's legal evidence.
        await tx.insert(joinSessions).values({
          sessionToken: generateSessionToken(),
          email: currentSigner.email ?? invite.invitedEmail,
          expiresAt: sessionExpiresAt(),
          membershipTier: team?.membershipTier ?? null,
          membershipType: "team_member",
          step: "complete",
          contractSignedAt: signedAt,
          signatureDataUrl: input.signatureDataUrl,
          signerName: input.signerName,
          signerAddress: input.signerAddress,
          userId: currentSigner.id,
          ipAddress: signingIp,
          signingUserAgent,
          consentConfirmed: true,
          contractTextSnapshot: contractSnapshot(
            input.templateId,
            input.documentSha256
          ),
          contractHash,
        });
        await savePreparedEvidence(tx, prepared);

        // Link the signed team member and document their payment exemption. Portal
        // access remains under staff control in the onboarding checklist.
        const paymentExemptReason = `Team member — covered by ${leaderRows[0]?.name ?? "team leader"}`;
        const existingProfile = await tx
          .select()
          .from(agentCrmProfiles)
          .where(eq(agentCrmProfiles.userId, currentSigner.id))
          .limit(1);

        if (existingProfile[0]) {
          await tx
            .update(agentCrmProfiles)
            .set({
              teamId: invite.teamId,
              membershipTier:
                team?.membershipTier ?? existingProfile[0].membershipTier,
              monthlySub: team?.monthlySub ?? existingProfile[0].monthlySub,
              paymentExempt: true,
              paymentExemptReason,
            })
            .where(eq(agentCrmProfiles.userId, currentSigner.id));
        } else {
          // Auto-assign a unique Agent ID (JLT-XXXX) for team members who join via invite (no payment path)
          const uniqueAgentId = await generateUniqueAgentIdForUser();
          await tx.insert(agentCrmProfiles).values({
            userId: currentSigner.id,
            teamId: invite.teamId,
            uniqueAgentId,
            membershipTier: team?.membershipTier ?? null,
            monthlySub: team?.monthlySub ?? null,
            paymentExempt: true,
            paymentExemptReason,
          } as any);
        }

        return { success: true };
      });
    }),

  // ─── Admin: list join sessions ─────────────────────────────────────────────
  adminListSessions: protectedProcedure
    .input(
      z.object({
        status: z
          .enum(["all", "pending", "complete", "contract", "payment"])
          .default("all"),
        limit: z.number().min(1).max(200).default(50),
        offset: z.number().min(0).default(0),
      })
    )
    .query(async ({ ctx, input }) => {
      if (ctx.user.role !== "admin" && ctx.user.role !== "super_admin") {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const { desc } = await import("drizzle-orm");

      let query = db
        .select({
          id: joinSessions.id,
          sessionToken: joinSessions.sessionToken,
          email: joinSessions.email,
          membershipTier: joinSessions.membershipTier,
          membershipType: joinSessions.membershipType,
          step: joinSessions.step,
          contractSignedAt: joinSessions.contractSignedAt,
          signerName: joinSessions.signerName,
          joiningFeePaidAt: joinSessions.joiningFeePaidAt,
          joiningFeeManualReceipt: joinSessions.joiningFeeManualReceipt,
          mandateId: joinSessions.mandateId,
          userId: joinSessions.userId,
          createdAt: joinSessions.createdAt,
          expiresAt: joinSessions.expiresAt,
        })
        .from(joinSessions)
        .$dynamic();

      if (input.status !== "all") {
        const { eq: eqFn } = await import("drizzle-orm");
        query = query.where(eqFn(joinSessions.step, input.status));
      }

      const rows = await query
        .orderBy(desc(joinSessions.createdAt))
        .limit(input.limit)
        .offset(input.offset);

      return rows;
    }),

  // ─── Admin: activate portal access for an agent ────────────────────────────
  adminApproveAgent: protectedProcedure
    .input(z.object({ userId: z.number().int() }))
    .mutation(async ({ input, ctx }) => {
      if (ctx.user.role !== "admin" && ctx.user.role !== "super_admin") {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      await assertAgentNotMerged(input.userId);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db
        .update(users)
        .set({ portalStatus: "active" })
        .where(eq(users.id, input.userId));
      return { success: true };
    }),

  // ─── Set password after payment (auto-login) ────────────────────────────────
  setPassword: publicProcedure
    .input(
      z.object({
        sessionToken: z.string(),
        password: z.string().min(8, "Password must be at least 8 characters"),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const user = await completeJoinPassword(
        input.sessionToken,
        input.password
      );
      const login = await beginPortalLogin(user, ctx.req, ctx.res);
      if (login.mfaRequired)
        return { success: false as const, mfaRequired: true as const };
      return { success: true };
    }),

  // ─── Admin: list agent teams ───────────────────────────────────────────────
  adminListTeams: protectedProcedure.query(async ({ ctx }) => {
    if (ctx.user.role !== "admin" && ctx.user.role !== "super_admin") {
      throw new TRPCError({ code: "FORBIDDEN" });
    }
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

    const { desc } = await import("drizzle-orm");

    const teams = await db
      .select({
        id: agentTeams.id,
        name: agentTeams.name,
        membershipTier: agentTeams.membershipTier,
        monthlySub: agentTeams.monthlySub,
        notes: agentTeams.notes,
        createdAt: agentTeams.createdAt,
      })
      .from(agentTeams)
      .orderBy(desc(agentTeams.createdAt));

    // Get member counts
    const teamsWithCounts = await Promise.all(
      teams.map(async team => {
        const members = await db
          .select({ userId: agentCrmProfiles.userId })
          .from(agentCrmProfiles)
          .where(eq(agentCrmProfiles.teamId, team.id));
        const invites = await db
          .select({
            id: teamInvites.id,
            status: teamInvites.status,
            invitedEmail: teamInvites.invitedEmail,
          })
          .from(teamInvites)
          .where(eq(teamInvites.teamId, team.id));
        return { ...team, memberCount: members.length, invites };
      })
    );

    return teamsWithCounts;
  }),

  // ── Admin: list abandoned sign-up sessions ──────────────────────────────────
  getAbandonedSessions: protectedProcedure
    .input(
      z.object({ daysIdle: z.number().int().min(0).default(0) }).optional()
    )
    .query(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) return [];
      const rows = await db
        .select({
          id: joinSessions.id,
          email: joinSessions.email,
          membershipTier: joinSessions.membershipTier,
          membershipType: joinSessions.membershipType,
          step: joinSessions.step,
          contractSignedAt: joinSessions.contractSignedAt,
          joiningFeePaidAt: joinSessions.joiningFeePaidAt,
          createdAt: joinSessions.createdAt,
          updatedAt: joinSessions.updatedAt,
          expiresAt: joinSessions.expiresAt,
          sessionToken: joinSessions.sessionToken,
        })
        .from(joinSessions)
        .where(isNull(joinSessions.userId))
        .orderBy(desc(joinSessions.createdAt));

      const now = Date.now();
      const minDaysIdle = input?.daysIdle ?? 0;
      return rows
        .map(r => {
          const createdMs = r.createdAt
            ? new Date(r.createdAt as any).getTime()
            : now;
          const updatedMs = r.updatedAt
            ? new Date(r.updatedAt as any).getTime()
            : createdMs;
          const daysIdle = Math.floor(
            (now - updatedMs) / (1000 * 60 * 60 * 24)
          );
          const daysAgo = Math.floor((now - createdMs) / (1000 * 60 * 60 * 24));
          let progress = "Started application";
          if (r.joiningFeePaidAt) progress = "Paid — awaiting account creation";
          else if (r.contractSignedAt)
            progress = "Contract signed — payment pending";
          else if (r.step === "payment") progress = "Reached payment step";
          else if (r.step === "contract") progress = "Reached contract step";
          return { ...r, daysIdle, daysAgo, progress };
        })
        .filter(r => r.daysIdle >= minDaysIdle);
    }),

  // ── Admin: send a nudge email to an abandoned sign-up ──────────────────────
  sendNudge: protectedProcedure
    .input(z.object({ sessionId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const rows = await db
        .select()
        .from(joinSessions)
        .where(
          and(eq(joinSessions.id, input.sessionId), isNull(joinSessions.userId))
        )
        .limit(1);

      const session = rows[0];
      if (!session)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Session not found or already completed",
        });

      const baseUrl =
        process.env.VITE_OAUTH_PORTAL_URL ?? "https://portal.thejltgroup.co.uk";
      const resumeUrl = `${baseUrl}/join?token=${session.sessionToken}`;

      const tierLabel =
        session.membershipTier === "business_class"
          ? "Business Class"
          : session.membershipTier === "first_class"
            ? "First Class"
            : session.membershipTier === "charter"
              ? "Charter"
              : (session.membershipTier ?? "membership");

      const stepLabel = session.joiningFeePaidAt
        ? "finalising your account"
        : session.contractSignedAt
          ? "completing your payment"
          : session.step === "payment"
            ? "completing your payment"
            : "reviewing and signing your contract";

      await sendDirectEmail({
        toEmail: session.email,
        toName: session.email.split("@")[0],
        subject: `You're almost there — complete your JLT Group application`,
        html: `
          <p>Hi there,</p>
          <p>We noticed you started your application to join JLT Group as a <strong>${tierLabel}</strong> member, but didn't quite finish.</p>
          <p>You were at the step of <strong>${stepLabel}</strong> — you're so close!</p>
          <p>Click the button below to pick up right where you left off:</p>
          <p style="margin: 24px 0;">
            <a href="${resumeUrl}" style="background:#70FFE8;color:#0a0a0a;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block;">Resume My Application</a>
          </p>
          <p>If you have any questions or need help, just reply to this email — we'd love to have you on board.</p>
          <p>The JLT Group Team</p>
        `,
      });

      return { ok: true, email: session.email };
    }),

  // ── Admin: resend team invite ───────────────────────────────────────────────
  adminResendTeamInvite: protectedProcedure
    .input(
      z.object({
        userId: z.number().int(), // team leader's userId
        invitedEmail: z.string().email(),
        origin: z.string().url(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { eq: eqOp, and: andOp } = await import("drizzle-orm");
      const { nanoid } = await import("nanoid");

      // Find the leader's profile to get teamId
      const leaderProfile = await db
        .select({ teamId: agentCrmProfiles.teamId })
        .from(agentCrmProfiles)
        .where(eqOp(agentCrmProfiles.userId, input.userId))
        .limit(1);

      const leader = await db
        .select({
          name: users.name,
          membershipTier: agentCrmProfiles.membershipTier,
          membershipType: joinSessions.membershipType,
        })
        .from(users)
        .leftJoin(agentCrmProfiles, eqOp(agentCrmProfiles.userId, users.id))
        .leftJoin(joinSessions, eqOp(joinSessions.userId, users.id))
        .where(eqOp(users.id, input.userId))
        .limit(1);

      if (!leader[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "Leader not found" });

      let teamId = leaderProfile[0]?.teamId;
      if (!teamId) {
        // Create team if it doesn't exist yet
        const tierLabel =
          TIER_LABELS[
            (leader[0].membershipTier ??
              "business_class") as (typeof MEMBERSHIP_TIERS)[number]
          ];
        const typeLabel =
          TYPE_LABELS[
            (leader[0].membershipType ??
              "duo") as (typeof MEMBERSHIP_TYPES)[number]
          ];
        const [teamResult] = await db.insert(agentTeams).values({
          name: `${leader[0].name ?? "Team Leader"} — ${tierLabel} ${typeLabel}`,
          membershipTier: leader[0].membershipTier ?? undefined,
        });
        teamId = (teamResult as any).insertId as number;
        await db
          .update(agentCrmProfiles)
          .set({ teamId })
          .where(eqOp(agentCrmProfiles.userId, input.userId));
      }

      // Expire any existing pending invite for this email, ignoring casing.
      await db
        .update(teamInvites)
        .set({ status: "expired" })
        .where(
          andOp(
            eqOp(teamInvites.teamId, teamId),
            eqOp(teamInvites.status, "pending"),
            sql`LOWER(${teamInvites.invitedEmail}) = LOWER(${input.invitedEmail})`
          )
        );

      // Create new invite
      const token = nanoid(64);
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 7);

      await db.insert(teamInvites).values({
        teamId,
        leaderId: input.userId,
        invitedEmail: input.invitedEmail,
        token,
        status: "pending",
        expiresAt,
      });

      const inviteUrl = `${input.origin}/join/accept?token=${token}`;
      const tierLabel =
        TIER_LABELS[
          (leader[0].membershipTier ??
            "business_class") as (typeof MEMBERSHIP_TIERS)[number]
        ];
      const typeLabel =
        TYPE_LABELS[
          (leader[0].membershipType ??
            "duo") as (typeof MEMBERSHIP_TYPES)[number]
        ];
      const leaderName = leader[0].name ?? "Your team leader";

      await sendDirectEmail({
        toEmail: input.invitedEmail,
        toName: input.invitedEmail,
        subject: `You've been invited to join JLT Group — ${tierLabel} ${typeLabel}`,
        html: `
          <div style="font-family:'Poppins',Arial,sans-serif;max-width:600px;margin:0 auto;background:#FFF6ED;padding:32px;border-radius:16px;">
            <div style="text-align:center;margin-bottom:24px;">
              <div style="background:#70FFE8;border-radius:50%;width:56px;height:56px;display:inline-flex;align-items:center;justify-content:center;">
                <span style="font-weight:700;color:#414141;font-size:1rem">JLT</span>
              </div>
              <h1 style="color:#414141;font-size:1.4rem;margin:16px 0 4px;">You're invited to join JLT Group</h1>
              <p style="color:#6b7280;font-size:.9rem;margin:0;">${leaderName} has invited you to join their ${tierLabel} ${typeLabel} membership.</p>
            </div>
            <div style="background:#fff;border-radius:12px;padding:24px;margin-bottom:24px;">
              <p style="color:#414141;margin:0 0 16px;">As a team member, you'll need to:</p>
              <ol style="color:#414141;padding-left:20px;margin:0;">
                <li style="margin-bottom:8px;">Review and sign the JLT Group membership contract</li>
                <li style="margin-bottom:8px;">Complete your agent profile</li>
                <li style="margin-bottom:8px;">Upload your ID and proof of address</li>
              </ol>
              <p style="color:#6b7280;font-size:.85rem;margin:16px 0 0;"><strong>No payment required</strong> — your team leader covers the joining fee and monthly subscription.</p>
            </div>
            <div style="text-align:center;">
              <a href="${inviteUrl}" style="display:inline-block;background:#70FFE8;color:#414141;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:700;font-size:1rem;">Accept Invitation</a>
              <p style="color:#9ca3af;font-size:.75rem;margin:16px 0 0;">This invitation expires in 7 days. If you did not expect this email, please ignore it.</p>
            </div>
          </div>
        `,
      });

      return { ok: true };
    }),

  // ── Agent: get own team invite status (for portal UI) ──────────────────────
  getMyTeamInviteStatus: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const { eq: eqOp } = await import("drizzle-orm");

    // Get the agent's join session to find their membership type
    const sessionRows = await db
      .select({ membershipType: joinSessions.membershipType })
      .from(joinSessions)
      .where(eqOp(joinSessions.userId, ctx.user.id))
      .limit(1);

    const membershipType = sessionRows[0]?.membershipType as
      | "solo"
      | "duo"
      | "trio"
      | "team_member"
      | null
      | undefined;

    // Solo agents, secondary team members, or agents with no session don't get
    // team-leader invitation controls.
    if (
      !membershipType ||
      membershipType === "solo" ||
      membershipType === "team_member"
    ) {
      return {
        isTeam: false,
        maxMembers: 0,
        invitesSent: [],
        remainingSlots: 0,
      };
    }

    const maxMembers = MEMBER_COUNTS[membershipType] ?? 1;
    const maxInvites = maxMembers - 1; // leader doesn't count as an invite

    // Get the leader's team
    const profileRows = await db
      .select({ teamId: agentCrmProfiles.teamId })
      .from(agentCrmProfiles)
      .where(eqOp(agentCrmProfiles.userId, ctx.user.id))
      .limit(1);

    const teamId = profileRows[0]?.teamId;
    if (!teamId) {
      // Team not yet created — they haven't sent any invites
      return {
        isTeam: true,
        maxMembers,
        invitesSent: [],
        remainingSlots: maxInvites,
      };
    }

    // Get all invites sent by this leader for their team
    const invites = await db
      .select({
        invitedEmail: teamInvites.invitedEmail,
        status: teamInvites.status,
        expiresAt: teamInvites.expiresAt,
      })
      .from(teamInvites)
      .where(eqOp(teamInvites.leaderId, ctx.user.id));

    // Count how many slots are filled (accepted invites or pending non-expired)
    const activeInvites = invites.filter(
      i =>
        i.status === "accepted" ||
        (i.status === "pending" && i.expiresAt > new Date())
    );

    const remainingSlots = Math.max(0, maxInvites - activeInvites.length);

    return {
      isTeam: true,
      maxMembers,
      invitesSent: invites.map(i => ({
        email: i.invitedEmail,
        status: i.status,
        expired: i.status === "pending" && i.expiresAt <= new Date(),
      })),
      remainingSlots,
    };
  }),

  // ── Agent: send team invite from inside the portal ────────────────────────
  agentSendTeamInvite: protectedProcedure
    .input(
      z.object({
        invitedEmail: z.string().email(),
        origin: z.string().url(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { eq: eqOp, and: andOp } = await import("drizzle-orm");
      const { nanoid: nano } = await import("nanoid");

      // Verify this agent is a team leader with remaining slots
      const sessionRows = await db
        .select({
          membershipType: joinSessions.membershipType,
          membershipTier: joinSessions.membershipTier,
        })
        .from(joinSessions)
        .where(eqOp(joinSessions.userId, ctx.user.id))
        .limit(1);

      const membershipType = sessionRows[0]?.membershipType as
        | "solo"
        | "duo"
        | "trio"
        | "team_member"
        | null
        | undefined;
      if (
        !membershipType ||
        membershipType === "solo" ||
        membershipType === "team_member"
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Solo membership does not support team members",
        });
      }

      const maxInvites = (MEMBER_COUNTS[membershipType] ?? 1) - 1;

      // Get or create team
      const profileRows = await db
        .select({ teamId: agentCrmProfiles.teamId })
        .from(agentCrmProfiles)
        .where(eqOp(agentCrmProfiles.userId, ctx.user.id))
        .limit(1);

      const leaderUser = await db
        .select({ name: users.name })
        .from(users)
        .where(eqOp(users.id, ctx.user.id))
        .limit(1);

      let teamId = profileRows[0]?.teamId;
      if (!teamId) {
        const tierLabel =
          TIER_LABELS[
            (sessionRows[0]?.membershipTier ??
              "business_class") as (typeof MEMBERSHIP_TIERS)[number]
          ];
        const typeLabel = TYPE_LABELS[membershipType];
        const [teamResult] = await db.insert(agentTeams).values({
          name: `${leaderUser[0]?.name ?? ctx.user.email} — ${tierLabel} ${typeLabel}`,
          membershipTier: sessionRows[0]?.membershipTier ?? undefined,
        });
        teamId = (teamResult as any).insertId as number;
        await db
          .update(agentCrmProfiles)
          .set({ teamId })
          .where(eqOp(agentCrmProfiles.userId, ctx.user.id));
      }

      // Check remaining slots
      const existingInvites = await db
        .select({
          status: teamInvites.status,
          expiresAt: teamInvites.expiresAt,
        })
        .from(teamInvites)
        .where(eqOp(teamInvites.leaderId, ctx.user.id));

      const activeCount = existingInvites.filter(
        i =>
          i.status === "accepted" ||
          (i.status === "pending" && i.expiresAt > new Date())
      ).length;

      if (activeCount >= maxInvites) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "No remaining team member slots",
        });
      }

      // Check not already invited
      const alreadyInvited = await db
        .select({
          id: teamInvites.id,
          status: teamInvites.status,
          expiresAt: teamInvites.expiresAt,
        })
        .from(teamInvites)
        .where(
          andOp(
            eqOp(teamInvites.teamId, teamId),
            sql`LOWER(${teamInvites.invitedEmail}) = LOWER(${input.invitedEmail})`
          )
        )
        .limit(1);

      if (
        alreadyInvited[0] &&
        alreadyInvited[0].status === "pending" &&
        alreadyInvited[0].expiresAt > new Date()
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "An active invite has already been sent to this email",
        });
      }

      // Create invite
      const token = nano(64);
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 7);

      await db.insert(teamInvites).values({
        teamId,
        leaderId: ctx.user.id,
        invitedEmail: input.invitedEmail,
        token,
        status: "pending",
        expiresAt,
      });

      // Send invite email
      const inviteUrl = `${input.origin}/join/accept?token=${token}`;
      const tierLabel =
        TIER_LABELS[
          (sessionRows[0]?.membershipTier ??
            "business_class") as (typeof MEMBERSHIP_TIERS)[number]
        ];
      const typeLabel = TYPE_LABELS[membershipType];
      const leaderName = leaderUser[0]?.name ?? "Your team leader";

      await sendDirectEmail({
        toEmail: input.invitedEmail,
        toName: input.invitedEmail,
        subject: `You've been invited to join JLT Group — ${tierLabel} ${typeLabel}`,
        html: `
          <div style="font-family:'Poppins',Arial,sans-serif;max-width:600px;margin:0 auto;background:#FFF6ED;padding:32px;border-radius:16px;">
            <div style="text-align:center;margin-bottom:24px;">
              <div style="background:#70FFE8;border-radius:50%;width:56px;height:56px;display:inline-flex;align-items:center;justify-content:center;">
                <span style="font-weight:700;color:#414141;font-size:1rem">JLT</span>
              </div>
              <h1 style="color:#414141;font-size:1.4rem;margin:16px 0 4px;">You're invited to join JLT Group</h1>
              <p style="color:#6b7280;font-size:.9rem;margin:0;">${leaderName} has invited you to join their ${tierLabel} ${typeLabel} membership.</p>
            </div>
            <div style="background:#fff;border-radius:12px;padding:24px;margin-bottom:24px;">
              <p style="color:#414141;margin:0 0 16px;">As a team member, you'll need to:</p>
              <ol style="color:#414141;padding-left:20px;margin:0;">
                <li style="margin-bottom:8px;">Review and sign the JLT Group membership contract</li>
                <li style="margin-bottom:8px;">Complete your agent profile</li>
                <li style="margin-bottom:8px;">Upload your ID and proof of address</li>
              </ol>
              <p style="color:#6b7280;font-size:.85rem;margin:16px 0 0;"><strong>No payment required</strong> — your team leader covers the joining fee and monthly subscription.</p>
            </div>
            <div style="text-align:center;">
              <a href="${inviteUrl}" style="display:inline-block;background:#70FFE8;color:#414141;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:700;font-size:1rem;">Accept Invitation</a>
              <p style="color:#9ca3af;font-size:.75rem;margin:16px 0 0;">This invitation expires in 7 days. If you did not expect this email, please ignore it.</p>
            </div>
          </div>
        `,
      });

      return { ok: true };
    }),

  // ── Admin: delete a join session (abandoned or application) ───────────────
  deleteJoinSession: protectedProcedure
    .input(z.object({ sessionId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { eq: eqOp } = await import("drizzle-orm");
      // Safety: only allow deleting sessions that have NOT been converted to a user account
      const rows = await db
        .select({ id: joinSessions.id, userId: joinSessions.userId })
        .from(joinSessions)
        .where(eqOp(joinSessions.id, input.sessionId))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Session not found",
        });
      if (rows[0].userId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Cannot delete a session that has been converted to an agent account. Delete the agent account instead.",
        });
      }
      await db
        .delete(joinSessions)
        .where(eqOp(joinSessions.id, input.sessionId));
      return { ok: true };
    }),

  /**
   * Admin: get any pending (unsigned) team invite for a given agent userId.
   * Used in the CRM onboarding tab to surface a "Resend Invite" button.
   */
  adminGetPendingInviteForAgent: protectedProcedure
    .input(z.object({ userId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Look up the agent's email
      const userRows = await db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, input.userId))
        .limit(1);
      const email = userRows[0]?.email;
      if (!email) return null;
      // Find a pending invite for this email, ignoring address casing.
      const inviteRows = await db
        .select({
          id: teamInvites.id,
          invitedEmail: teamInvites.invitedEmail,
          leaderId: teamInvites.leaderId,
          teamId: teamInvites.teamId,
          expiresAt: teamInvites.expiresAt,
          status: teamInvites.status,
        })
        .from(teamInvites)
        .where(
          and(
            sql`LOWER(${teamInvites.invitedEmail}) = LOWER(${email})`,
            eq(teamInvites.status, "pending")
          )
        )
        .orderBy(desc(teamInvites.expiresAt))
        .limit(1);
      return inviteRows[0] ?? null;
    }),
});
