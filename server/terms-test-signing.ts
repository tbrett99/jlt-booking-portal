import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { businessIdentitySchema } from "../shared/agreement-business-identity";
import { readMembershipFeeSchedule } from "./membership-fee-registry";
import type { TrpcContext } from "./_core/context";

const MIB = 1024 * 1024;
const MAX_ORIGINAL_BYTES = 10 * MIB;
const MAX_COMBINED_OUTPUT_BYTES = 22 * MIB;

export const testSigningInput = z
  .object({
    pdfBase64: z
      .string()
      .min(1)
      .max(4 * Math.ceil(MAX_ORIGINAL_BYTES / 3)),
    fileName: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine(
        value =>
          value.toLowerCase().endsWith(".pdf") && !/[\x00-\x1f]/.test(value),
        "Choose a PDF file."
      ),
    versionLabel: z.string().trim().min(1).max(50),
    signedName: z.string().trim().min(3).max(200),
    signatureImage: z.string().min(1).max(350000),
    businessIdentity: businessIdentitySchema,
    feeScheduleVersion: z.string().min(1).max(64),
    testConsent: z.literal(true),
  })
  .strict();

export type TestSigningInput = z.infer<typeof testSigningInput>;

function assertTestActor(
  actor: { id: number; role: string; email?: string | null } & Record<
    string,
    any
  >
) {
  if (
    !Number.isSafeInteger(actor.id) ||
    actor.id < 1 ||
    !["admin", "super_admin"].includes(actor.role) ||
    actor.mustChangePassword ||
    actor.readOnly ||
    actor.isBot ||
    actor.supportImpersonation ||
    actor.impersonatedBy ||
    actor.businessStaffOnly
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Test signing requires your own full admin session.",
    });
  }
}

/** Ephemeral rendering only: never creates a version, signature or saved artifact. */
export async function generateTestSigning(
  ctx: TrpcContext,
  supplied: TestSigningInput
) {
  // Detach submitted identity before asynchronous authority checks/rendering.
  const checkedInput = testSigningInput.safeParse(supplied);
  if (
    checkedInput.success &&
    (!/^membership-fees-\d[A-Za-z0-9._-]*$/.test(
      checkedInput.data.feeScheduleVersion
    ) ||
      checkedInput.data.feeScheduleVersion === "membership-fees-2026-12-22-v1")
  )
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The membership fee schedule changed. Refresh and review the agreement before signing.",
    });
  if (checkedInput.success) Object.freeze(checkedInput.data.businessIdentity);
  const { assertAgreementAdmin } = await import("./signed-agreements");
  const verifyAdmin = async (user: { id: number }) => {
    try {
      return await assertAgreementAdmin({ req: ctx.req, user });
    } catch (error) {
      const code =
        error instanceof TRPCError &&
        ["UNAUTHORIZED", "FORBIDDEN"].includes(error.code)
          ? error.code
          : "INTERNAL_SERVER_ERROR";
      throw new TRPCError({
        code,
        message:
          "Your own full admin session could not be verified. Reopen Test signing.",
      });
    }
  };
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });
  const actor = await verifyAdmin(ctx.user);
  assertTestActor(actor);
  if (!checkedInput.success)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Check the PDF, test name, business details, version and test-only acknowledgement.",
    });
  const input = checkedInput.data;
  const feeSchedule = await readMembershipFeeSchedule();
  if (input.feeScheduleVersion !== feeSchedule.version)
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The membership fee schedule changed. Refresh and review the agreement before signing.",
    });
  if (
    input.pdfBase64.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(input.pdfBase64)
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose a valid PDF of up to 10 MiB.",
    });
  }
  const original = Buffer.from(input.pdfBase64, "base64");
  if (
    !original.length ||
    original.length > MAX_ORIGINAL_BYTES ||
    original.toString("base64") !== input.pdfBase64 ||
    original.subarray(0, 5).toString("ascii") !== "%PDF-"
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose a valid PDF of up to 10 MiB.",
    });
  }
  const pdf = await import("./signed-agreement-pdf");
  let document: Awaited<ReturnType<typeof pdf.inspectAgreementPdf>>;
  let signature: Awaited<ReturnType<typeof pdf.validateDrawnSignature>>;
  try {
    document = await pdf.inspectAgreementPdf(original);
    signature = await pdf.validateDrawnSignature(input.signatureImage);
  } catch {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "The PDF or drawn signature could not be used. Check the file and draw your signature again.",
    });
  }
  let generated: Awaited<ReturnType<typeof pdf.buildSignedAgreementPdfs>>;
  try {
    generated = await pdf.buildSignedAgreementPdfs(
      original,
      signature.bytes,
      Object.freeze({
        reference: `JLT-TEST-${randomUUID()}`,
        versionLabel: input.versionLabel,
        signerName: input.signedName,
        signerEmail: actor.email || "Not supplied",
        signerAddress: null,
        signedAt: new Date().toISOString(),
        ipAddress: null,
        userAgent:
          "Private Terms Tracker test; no agreement acceptance recorded",
        consentConfirmed: false,
        originalSha256: document.sha256,
        signatureSha256: signature.sha256,
        businessIdentity: input.businessIdentity,
        feeSchedule,
      }),
      { testOnly: true }
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("The business details cannot fit")
    )
      throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "The test PDFs could not be generated. Check the test details or contact JLT.",
    });
  }
  if (
    generated.signedPdf.length + generated.certificatePdf.length >
    MAX_COMBINED_OUTPUT_BYTES
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "The test files are too large to return privately. Try a smaller PDF.",
    });
  }
  const fresh = await verifyAdmin(actor);
  assertTestActor(fresh);
  if (
    fresh.id !== actor.id ||
    fresh.role !== actor.role ||
    fresh.email !== actor.email
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Your admin session changed. Reopen Test signing.",
    });
  }
  ctx.res.setHeader("Cache-Control", "private, no-store, max-age=0");
  ctx.res.setHeader("X-Content-Type-Options", "nosniff");
  return {
    testOnly: true as const,
    signedPdfBase64: generated.signedPdf.toString("base64"),
    certificatePdfBase64: generated.certificatePdf.toString("base64"),
    originalSha256: document.sha256,
    signedSha256: generated.signedSha256,
    certificateSha256: generated.certificateSha256,
    originalPageCount: document.pageCount,
  };
}
