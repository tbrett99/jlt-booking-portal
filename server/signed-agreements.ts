import { and, desc, eq, inArray, like, or } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { parse } from "cookie";
import type { Request } from "express";
import { z } from "zod";
import { COOKIE_NAME } from "../shared/const";
import { HttpError } from "../shared/_core/errors";
import {
  contractTemplates,
  joinSessions,
  managementHqDatasets,
  prospectContracts,
  prospects,
  users,
} from "../drizzle/schema";
import { getDb } from "./db";
import { sdk } from "./_core/sdk";
import { getBusinessStaffAuthority } from "./business-staff-access";
import { isReadOnlyPortalAccount } from "./read-only-account";
import {
  storagePutEncrypted,
  storageGetRawBounded,
  decryptPrivateStoragePayload,
} from "./storage";
import {
  inspectAgreementPdf,
  validateDrawnSignature,
  buildSignedAgreementPdfs,
} from "./signed-agreement-pdf";
import type { SigningMetadata } from "../shared/signed-agreements";
import {
  businessIdentitySchema,
  type AgreementBusinessIdentity,
} from "../shared/agreement-business-identity";
import {
  agreementFeeScheduleSchema,
  CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
  snapshotAgreementFeeSchedule,
  type AgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";

import { readMembershipFeeSchedule } from "./membership-fee-registry";

export const AGREEMENT_EVIDENCE_NAMESPACE = "agreement-evidence-v1:";
export const AGREEMENT_VERSION_NAMESPACE = "agreement-version-v1:";
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 20 * 1024 * 1024;
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const sourceSchema = z.enum(["terms", "join", "invite", "crm"]);
const shaSchema = z.string().regex(/^[a-f0-9]{64}$/);
const idSchema = z.number().int().positive();
const keySchema = z
  .string()
  .regex(
    /^private\/signed-agreements\/[a-f0-9-]{36}\/(original|signed|certificate)\.enc$/
  );
const metadataSchema = z
  .object({
    reference: z.string().min(1).max(120),
    versionLabel: z.string().min(1).max(200),
    signerName: z.string().min(2).max(255),
    signerEmail: z.string().min(3).max(320),
    signerAddress: z.string().max(2000).nullable().optional(),
    signedAt: z.string().datetime(),
    ipAddress: z.string().max(64).nullable(),
    userAgent: z.string().max(1000).nullable(),
    consentConfirmed: z.literal(true),
    originalSha256: shaSchema,
    signatureSha256: shaSchema,
    businessIdentity: businessIdentitySchema.optional(),
    feeSchedule: agreementFeeScheduleSchema.optional(),
  })
  .strict()
  .transform(metadata => {
    if (metadata.businessIdentity) Object.freeze(metadata.businessIdentity);
    if (metadata.feeSchedule)
      metadata.feeSchedule = snapshotAgreementFeeSchedule(metadata.feeSchedule);
    return Object.freeze(metadata);
  });
const evidenceSchema = z
  .object({
    format: z.literal("agreement-evidence-v1"),
    source: sourceSchema,
    sourceId: idSchema,
    userId: idSchema.nullable(),
    templateId: idSchema.nullable(),
    signingId: idSchema.nullable(),
    templateDocumentKey: z.string().max(500).nullable(),
    metadata: metadataSchema,
    originalKey: keySchema,
    signedKey: keySchema,
    certificateKey: keySchema,
    originalSha256: shaSchema,
    signedSha256: shaSchema,
    certificateSha256: shaSchema,
    evidenceSha256: shaSchema,
    originalPageCount: z.number().int().min(1).max(150),
    integrityMac: shaSchema,
  })
  .strict();
export type PreparedEvidence = z.infer<typeof evidenceSchema> & {
  id: string;
  signedTermsUrl: string;
  certificateUrl: string;
};
export type PublicAgreementEvidence = {
  id: string;
  source: z.infer<typeof sourceSchema>;
  sourceId: number;
  versionLabel: string;
  signedName: string;
  signedAt: string;
  signedTermsUrl: string;
  certificateUrl: string;
};
const versionSchema = z
  .object({
    format: z.literal("agreement-version-v1"),
    termsVersionId: idSchema,
    versionLabel: z.string().min(1).max(50),
    originalKey: keySchema,
    documentSha256: shaSchema,
    pageCount: z.number().int().min(1).max(150),
    publishedById: idSchema,
    integrityMac: shaSchema,
  })
  .strict();
export type FrozenTermsVersion = z.infer<typeof versionSchema>;

function unavailable(
  message = "Signed-document storage is temporarily unavailable. No agreement has been changed."
): never {
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message });
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)])
    );
  return value;
}
function mac(value: Record<string, unknown>): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) return unavailable();
  return createHmac("sha256", secret)
    .update("jlt-agreement-evidence-v1\n" + JSON.stringify(canonical(value)))
    .digest("hex");
}
function verifyMac(value: Record<string, unknown> & { integrityMac: string }) {
  const { integrityMac, ...body } = value;
  const actual = mac(body);
  if (
    !timingSafeEqual(
      Buffer.from(actual, "hex"),
      Buffer.from(integrityMac, "hex")
    )
  )
    unavailable("The saved agreement evidence failed its integrity check.");
}
function parsedState<T>(row: any, schema: z.ZodType<T>): T {
  if (!row || row.mode !== "live" || row.stateVersion !== 1) unavailable();
  let value: unknown;
  try {
    value = typeof row.state === "string" ? JSON.parse(row.state) : row.state;
  } catch {
    return unavailable();
  }
  if (Buffer.byteLength(JSON.stringify(value)) > 32 * 1024) unavailable();
  const result = schema.safeParse(value);
  if (!result.success) return unavailable();
  verifyMac(result.data as Record<string, unknown> & { integrityMac: string });
  return result.data;
}
async function database() {
  const db = await getDb();
  if (!db) return unavailable();
  return db;
}
function evidenceId(source: z.infer<typeof sourceSchema>, sourceId: number) {
  return `${source}-${idSchema.parse(sourceId)}`;
}
export function signedAgreementUrl(
  id: string,
  kind: "signed" | "certificate" | "original"
) {
  return `/api/signed-agreements/${id}/${kind}`;
}
export function termsOriginalUrl(id: number) {
  return `/api/agreement-versions/terms/${id}/original`;
}
function publicEvidence(
  value: z.infer<typeof evidenceSchema>
): PublicAgreementEvidence {
  const id = evidenceId(value.source, value.sourceId);
  return {
    id,
    source: value.source,
    sourceId: value.sourceId,
    versionLabel: value.metadata.versionLabel,
    signedName: value.metadata.signerName,
    signedAt: value.metadata.signedAt,
    signedTermsUrl: signedAgreementUrl(id, "signed"),
    certificateUrl: signedAgreementUrl(id, "certificate"),
  };
}
function decodePdf(base64: string): Buffer {
  if (
    typeof base64 !== "string" ||
    base64.length > Math.ceil(MAX_PDF_BYTES / 3) * 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Upload a valid PDF of up to 10 MB.",
    });
  const bytes = Buffer.from(base64, "base64");
  if (
    !bytes.length ||
    bytes.length > MAX_PDF_BYTES ||
    bytes.toString("base64") !== base64
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Upload a valid PDF of up to 10 MB.",
    });
  return bytes;
}
function registeredKey(key: string) {
  if (
    !key ||
    key.length > 500 ||
    key.startsWith("/") ||
    /[\\?#\x00-\x20]/.test(key) ||
    key.split("/").some(p => !p || p === "." || p === "..")
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "The registered contract PDF is not available. Please contact JLT.",
    });
  return key;
}
async function readPrivate(key: string, expectedHash: string): Promise<Buffer> {
  keySchema.parse(key);
  const encrypted = await storageGetRawBounded(key, MAX_ARTIFACT_BYTES + 1024);
  const bytes = decryptPrivateStoragePayload(encrypted);
  if (
    !bytes.length ||
    bytes.length > MAX_ARTIFACT_BYTES ||
    hash(bytes) !== expectedHash
  )
    unavailable("The saved document failed its integrity check.");
  return bytes;
}

async function authenticateAgreementActor(req: Request) {
  try {
    return await sdk.authenticateRequest(req);
  } catch (error) {
    if (error instanceof HttpError && [401, 403].includes(error.statusCode))
      throw new TRPCError({ code: "FORBIDDEN" });
    throw error;
  }
}

/** Public token signers may be anonymous. A signed support cookie never grants signing consent. */
export async function assertGenuineAgreementSigner(ctx: {
  req: Request;
  user?: any;
  res?: any;
}) {
  if (ctx.user && (ctx.user.id < 1 || isReadOnlyPortalAccount(ctx.user)))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This account cannot sign agreements.",
    });
  const cookie = parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME];
  if (cookie) {
    const session = await sdk.verifySession(cookie, {
      allowExpiredForLifecycle: true,
    });
    if (
      session?.impersonatedBy !== undefined ||
      session?.supportImpersonation !== undefined
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Exit support impersonation before signing an agreement.",
      });
  }
  // A captured tRPC actor is not current authority after PDF generation/storage.
  // Public token flows remain genuinely anonymous; signed-in actors must refresh.
  let actor = ctx.user;
  if (actor) {
    const fresh = await authenticateAgreementActor(ctx.req);
    if (
      !fresh ||
      fresh.id !== actor.id ||
      fresh.role !== actor.role ||
      fresh.isActive !== true ||
      ["cancelled", "paused", "suspended"].includes(
        String(fresh.portalStatus)
      ) ||
      isReadOnlyPortalAccount(fresh)
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Your signing authority changed. Refresh before signing.",
      });
    actor = fresh;
  }
  if (
    actor?.role === "agent" &&
    (await getBusinessStaffAuthority(actor)).managed
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Business staff cannot sign another agent's agreement.",
    });
  return actor ?? null;
}
export async function assertAgreementReader(
  req: Request,
  expectedUser?: { id: number }
) {
  await assertGenuineAgreementSigner({ req });
  const user = await authenticateAgreementActor(req);
  if (
    !user ||
    user.id < 1 ||
    user.isActive !== true ||
    !["agent", "admin", "super_admin"].includes(user.role) ||
    ["cancelled", "paused", "suspended"].includes(String(user.portalStatus)) ||
    isReadOnlyPortalAccount(user)
  )
    throw new TRPCError({ code: "FORBIDDEN" });
  if (expectedUser && user.id !== expectedUser.id)
    throw new TRPCError({ code: "FORBIDDEN" });
  if (user.role === "agent" && (await getBusinessStaffAuthority(user)).managed)
    throw new TRPCError({ code: "FORBIDDEN" });
  return user;
}
export async function assertAgreementAdmin(ctx: {
  req: Request;
  user: { id: number };
}) {
  const user = await assertAgreementReader(ctx.req, ctx.user);
  if (!["admin", "super_admin"].includes(user.role))
    throw new TRPCError({ code: "FORBIDDEN" });
  return user;
}

export async function loadContractSigningDocument(
  template: {
    id: number;
    name: string;
    pdfKey: string;
    pdfUrl?: string;
  },
  serverFeeSchedule?: AgreementFeeSchedule
) {
  const feeSchedule = serverFeeSchedule
    ? snapshotAgreementFeeSchedule(serverFeeSchedule)
    : await readMembershipFeeSchedule();
  const bytes = await storageGetRawBounded(
    registeredKey(template.pdfKey),
    MAX_PDF_BYTES
  );
  const checked = await inspectAgreementPdf(bytes);
  return {
    templateId: template.id,
    versionLabel: template.name,
    documentSha256: checked.sha256,
    pdfBase64: bytes.toString("base64"),
    feeSchedule,
  };
}
export async function getFrozenTermsVersion(
  termsVersionId: number,
  writer?: any
): Promise<FrozenTermsVersion | null> {
  const db = writer ?? (await database());
  const [row] = await db
    .select()
    .from(managementHqDatasets)
    .where(
      eq(
        managementHqDatasets.datasetId,
        `${AGREEMENT_VERSION_NAMESPACE}terms:${idSchema.parse(termsVersionId)}`
      )
    )
    .limit(1);
  if (!row) return null;
  const value = parsedState(row, versionSchema);
  if (
    value.termsVersionId !== termsVersionId ||
    row.ownerUserId !== value.publishedById
  )
    return unavailable();
  return value;
}
export async function prepareTermsVersion(pdfBase64: string) {
  const original = decodePdf(pdfBase64);
  const checked = await inspectAgreementPdf(original);
  const key = `private/signed-agreements/${randomUUID()}/original.enc`;
  await storagePutEncrypted(key, original);
  return {
    originalKey: key,
    documentSha256: checked.sha256,
    pageCount: checked.pageCount,
  };
}
export async function saveFrozenTermsVersion(
  writer: any,
  input: {
    termsVersionId: number;
    versionLabel: string;
    publishedById: number;
    originalKey: string;
    documentSha256: string;
    pageCount: number;
  }
) {
  const body = { format: "agreement-version-v1" as const, ...input };
  const state = versionSchema.parse({ ...body, integrityMac: mac(body) });
  await writer.insert(managementHqDatasets).values({
    datasetId: `${AGREEMENT_VERSION_NAMESPACE}terms:${input.termsVersionId}`,
    mode: "live",
    ownerUserId: input.publishedById,
    stateVersion: 1,
    state,
  });
}

function snapshotBusinessIdentity<
  T extends { businessIdentity?: AgreementBusinessIdentity },
>(input: T): T {
  if (input.businessIdentity === undefined) return { ...input };
  const checked = businessIdentitySchema.safeParse(input.businessIdentity);
  if (!checked.success)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Check the contracting business details and confirm your authority to sign.",
    });
  return { ...input, businessIdentity: Object.freeze(checked.data) };
}

async function snapshotSigningInput<
  T extends {
    businessIdentity?: AgreementBusinessIdentity;
    feeScheduleVersion?: string;
    signedAt: Date;
  },
>(
  input: T,
  serverFeeSchedule?: AgreementFeeSchedule
): Promise<T & { feeSchedule?: AgreementFeeSchedule }> {
  // Detach caller values synchronously before the first asynchronous registry read.
  if (
    !(input.signedAt instanceof Date) ||
    !Number.isFinite(input.signedAt.getTime())
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A valid signing timestamp is required.",
    });
  const captured = {
    ...snapshotBusinessIdentity(input),
    signedAt: new Date(input.signedAt.getTime()),
  };
  const version = captured.feeScheduleVersion;
  if (version === undefined) return { ...captured, feeSchedule: undefined };
  if (
    typeof version !== "string" ||
    version.length > 64 ||
    version === "membership-fees-2026-12-22-v1" ||
    (version !== CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION &&
      !/^membership-fees-\d[A-Za-z0-9._-]*$/.test(version))
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The membership fee schedule changed. Refresh and review the agreement before signing.",
    });
  }
  const schedule = serverFeeSchedule
    ? snapshotAgreementFeeSchedule(serverFeeSchedule)
    : await readMembershipFeeSchedule();
  if (version !== schedule.version)
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The membership fee schedule changed. Refresh and review the agreement before signing.",
    });
  // Never trust a caller-authored table; only the separately supplied SERVER resolver may select it.
  return { ...captured, feeSchedule: schedule };
}

async function prepareEvidence(
  input: {
    source: z.infer<typeof sourceSchema>;
    sourceId: number;
    userId: number | null;
    templateId: number | null;
    versionLabel: string;
    signerName: string;
    signerEmail: string;
    signerAddress?: string | null;
    businessIdentity?: AgreementBusinessIdentity;
    feeSchedule?: AgreementFeeSchedule;
    signatureImage: string;
    consentConfirmed: boolean;
    signedAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
  },
  original: Buffer
): Promise<PreparedEvidence> {
  if (input.consentConfirmed !== true)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Confirm that you have read and agree to this exact agreement.",
    });
  const checked = await inspectAgreementPdf(original);
  const signature = await validateDrawnSignature(input.signatureImage);
  const metadata = metadataSchema.parse({
    reference: `JLT-${input.source.toUpperCase()}-${input.sourceId}-${randomUUID()}`,
    versionLabel: input.versionLabel,
    signerName: input.signerName.trim(),
    signerEmail: input.signerEmail,
    signerAddress: input.signerAddress ?? null,
    signedAt: input.signedAt.toISOString(),
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    consentConfirmed: true,
    originalSha256: checked.sha256,
    signatureSha256: signature.sha256,
    ...(input.businessIdentity === undefined
      ? {}
      : { businessIdentity: input.businessIdentity }),
    ...(input.feeSchedule === undefined
      ? {}
      : { feeSchedule: input.feeSchedule }),
  });
  const built = await buildSignedAgreementPdfs(
    original,
    signature.bytes,
    metadata as SigningMetadata
  ).catch(error => {
    if (
      error instanceof Error &&
      error.message.startsWith("The business details cannot fit")
    )
      throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
    throw error;
  });
  if (
    built.signedPdf.length > MAX_ARTIFACT_BYTES ||
    built.certificatePdf.length > MAX_ARTIFACT_BYTES
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The agreement is too large to save safely.",
    });
  const root = `private/signed-agreements/${randomUUID()}`;
  const originalKey = `${root}/original.enc`,
    signedKey = `${root}/signed.enc`,
    certificateKey = `${root}/certificate.enc`;
  // No signing row is committed until all three exact artifacts exist.
  await storagePutEncrypted(originalKey, original);
  await storagePutEncrypted(signedKey, built.signedPdf);
  await storagePutEncrypted(certificateKey, built.certificatePdf);
  const body = {
    format: "agreement-evidence-v1" as const,
    source: input.source,
    sourceId: input.sourceId,
    userId: input.userId,
    templateId: input.templateId,
    signingId: null,
    templateDocumentKey: null,
    metadata,
    originalKey,
    signedKey,
    certificateKey,
    originalSha256: checked.sha256,
    signedSha256: built.signedSha256,
    certificateSha256: built.certificateSha256,
    evidenceSha256: built.evidenceSha256,
    originalPageCount: checked.pageCount,
  };
  const state = evidenceSchema.parse({ ...body, integrityMac: mac(body) });
  const item = publicEvidence(state);
  return {
    ...state,
    id: item.id,
    signedTermsUrl: item.signedTermsUrl,
    certificateUrl: item.certificateUrl,
  };
}
export async function prepareContractEvidence(
  input: {
    source: "join" | "invite" | "crm";
    sourceId: number;
    userId: number | null;
    templateId: number;
    documentSha256: string;
    signerName: string;
    signerEmail: string;
    signerAddress?: string | null;
    businessIdentity?: AgreementBusinessIdentity;
    feeScheduleVersion?: string;
    signatureImage: string;
    consentConfirmed: boolean;
    signedAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
  },
  serverFeeSchedule?: AgreementFeeSchedule
): Promise<PreparedEvidence> {
  // Snapshot before asynchronous reads; caller mutation cannot alter evidence.
  const captured = await snapshotSigningInput(input, serverFeeSchedule);
  input = captured;
  const db = await database();
  let template: any;
  if (input.source === "crm") {
    const [contract] = await db
      .select({ templateId: prospectContracts.templateId })
      .from(prospectContracts)
      .where(eq(prospectContracts.id, input.sourceId))
      .limit(1);
    if (!contract || contract.templateId !== input.templateId)
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "The contract changed. Review the refreshed document before signing.",
      });
    [template] = await db
      .select()
      .from(contractTemplates)
      .where(eq(contractTemplates.id, contract.templateId))
      .limit(1);
  } else {
    [template] = await db
      .select()
      .from(contractTemplates)
      .where(eq(contractTemplates.isActive, true))
      .limit(1);
  }
  if (!template || template.id !== input.templateId)
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The contract changed. Review the refreshed document before signing.",
    });
  const original = await storageGetRawBounded(
    registeredKey(template.pdfKey),
    MAX_PDF_BYTES
  );
  if (
    !shaSchema.safeParse(input.documentSha256).success ||
    hash(original) !== input.documentSha256
  )
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The contract changed. Review the refreshed document before signing.",
    });
  const prepared = await prepareEvidence(
    { ...captured, versionLabel: template.name },
    original
  );
  const {
    integrityMac: _mac,
    id,
    signedTermsUrl,
    certificateUrl,
    ...body
  } = prepared;
  const state = { ...body, templateDocumentKey: template.pdfKey };
  return {
    ...state,
    integrityMac: mac(state),
    id,
    signedTermsUrl,
    certificateUrl,
  };
}
export async function prepareTermsEvidence(
  input: {
    termsVersionId: number;
    documentSha256: string;
    userId: number;
    signerName: string;
    signerEmail: string;
    businessIdentity?: AgreementBusinessIdentity;
    feeScheduleVersion?: string;
    signatureImage: string;
    consentConfirmed: boolean;
    signedAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
  },
  serverFeeSchedule?: AgreementFeeSchedule
): Promise<PreparedEvidence> {
  const captured = await snapshotSigningInput(input, serverFeeSchedule);
  input = captured;
  const frozen = await getFrozenTermsVersion(input.termsVersionId);
  if (!frozen || frozen.documentSha256 !== input.documentSha256)
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The terms changed. Review the refreshed document before signing.",
    });
  const original = await readPrivate(frozen.originalKey, frozen.documentSha256);
  // A version is shared by many agents; the signing evidence uses the signing row ID, set at commit.
  return prepareEvidence(
    {
      ...captured,
      source: "terms",
      sourceId: input.termsVersionId,
      templateId: null,
      versionLabel: frozen.versionLabel,
      signerName: input.signerName,
    },
    original
  );
}
export async function savePreparedEvidence(
  writer: any,
  prepared: PreparedEvidence,
  signingId?: number
) {
  const {
    id: _id,
    signedTermsUrl: _signedUrl,
    certificateUrl: _certificateUrl,
    ...raw
  } = prepared;
  const checked = evidenceSchema.parse(raw);
  verifyMac(checked);
  const { integrityMac: _mac, ...body } = checked;
  const signedBody = {
    ...body,
    signingId: checked.source === "terms" ? idSchema.parse(signingId) : null,
  };
  const state = evidenceSchema.parse({
    ...signedBody,
    integrityMac: mac(signedBody),
  });
  // Terms records are keyed by the actual signing row, not shared terms-version ID.
  const recordId =
    state.source === "terms"
      ? `terms-signing-${idSchema.parse(signingId)}`
      : evidenceId(state.source, state.sourceId);
  await writer.insert(managementHqDatasets).values({
    datasetId: `${AGREEMENT_EVIDENCE_NAMESPACE}${recordId}`,
    mode: "live",
    ownerUserId: state.userId ?? 0,
    stateVersion: 1,
    state,
  });
}
export async function getPreparedEvidenceBySource(
  source: "join" | "invite" | "crm",
  sourceId: number,
  writer?: any
) {
  const db = writer ?? (await database());
  const [row] = await db
    .select()
    .from(managementHqDatasets)
    .where(
      eq(
        managementHqDatasets.datasetId,
        `${AGREEMENT_EVIDENCE_NAMESPACE}${evidenceId(source, sourceId)}`
      )
    )
    .limit(1);
  return row ? parsedState(row, evidenceSchema) : null;
}
/** Read an existing frozen terms acceptance for replay comparison; never regenerate it. */
export async function getPreparedTermsEvidence(
  signingId: number,
  writer?: any
) {
  idSchema.parse(signingId);
  const db = writer ?? (await database());
  const [row] = await db
    .select()
    .from(managementHqDatasets)
    .where(
      eq(
        managementHqDatasets.datasetId,
        `${AGREEMENT_EVIDENCE_NAMESPACE}terms-signing-${signingId}`
      )
    )
    .limit(1);
  if (!row) return null;
  const state = parsedState(row, evidenceSchema);
  if (state.source !== "terms" || state.signingId !== signingId)
    return unavailable();
  return state;
}

export async function assertContractTemplateUnchanged(
  writer: any,
  prepared: PreparedEvidence
) {
  const [template] = await writer
    .select()
    .from(contractTemplates)
    .where(eq(contractTemplates.id, prepared.templateId!))
    .limit(1)
    .for("update");
  if (
    !template ||
    template.pdfKey !== prepared.templateDocumentKey ||
    template.name !== prepared.metadata.versionLabel ||
    (prepared.source !== "crm" && template.isActive !== true)
  )
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The contract changed. Review the refreshed document before signing.",
    });
  // Original bytes were checked immediately before artifact creation. Stored keys are immutable by the upload flow.
}
export async function getAgreementEvidenceList(
  userId: number
): Promise<PublicAgreementEvidence[]> {
  idSchema.parse(userId);
  const db = await database();
  const joins = await db
    .select({ id: joinSessions.id })
    .from(joinSessions)
    .where(eq(joinSessions.userId, userId))
    .limit(201);
  if (joins.length > 200)
    unavailable(
      "This account has too many signing records to load in one view."
    );
  const joinIds = joins.map(r => `${AGREEMENT_EVIDENCE_NAMESPACE}join-${r.id}`);
  const contracts = await db
    .select({ id: prospectContracts.id })
    .from(prospectContracts)
    .innerJoin(prospects, eq(prospectContracts.prospectId, prospects.id))
    .where(eq(prospects.linkedUserId, userId))
    .limit(201);
  if (contracts.length > 200)
    unavailable(
      "This account has too many signing records to load in one view."
    );
  const relatedIds = [
    ...joinIds,
    ...contracts.map(r => `${AGREEMENT_EVIDENCE_NAMESPACE}crm-${r.id}`),
  ];
  const rows = await db
    .select()
    .from(managementHqDatasets)
    .where(
      and(
        like(
          managementHqDatasets.datasetId,
          `${AGREEMENT_EVIDENCE_NAMESPACE}%`
        ),
        or(
          eq(managementHqDatasets.ownerUserId, userId),
          ...(relatedIds.length
            ? [inArray(managementHqDatasets.datasetId, relatedIds)]
            : [])
        )
      )
    )
    .orderBy(desc(managementHqDatasets.updatedAt))
    .limit(201);
  if (rows.length > 200)
    unavailable(
      "This account has too many signing records to load in one view."
    );
  return rows.map(row => {
    const state = parsedState(row, evidenceSchema);
    if (
      row.ownerUserId !== (state.userId ?? 0) ||
      (state.userId !== null && state.userId !== userId)
    )
      return unavailable();
    const publicId = row.datasetId.slice(AGREEMENT_EVIDENCE_NAMESPACE.length);
    if (
      state.source === "terms" &&
      publicId !== `terms-signing-${state.signingId}`
    )
      return unavailable();
    if (
      state.source !== "terms" &&
      publicId !== evidenceId(state.source, state.sourceId)
    )
      return unavailable();
    return {
      ...publicEvidence(state),
      id: publicId,
      signedTermsUrl: signedAgreementUrl(publicId, "signed"),
      certificateUrl: signedAgreementUrl(publicId, "certificate"),
    };
  });
}
export async function assertAgreementArtifactAccess(
  id: string,
  reader: { id: number; role: string }
) {
  if (
    !/^(?:terms-signing|join|invite|crm)-[1-9]\d*$/.test(id) ||
    id.length > 80
  )
    throw new TRPCError({ code: "NOT_FOUND" });
  const db = await database();
  const [row] = await db
    .select()
    .from(managementHqDatasets)
    .where(
      eq(managementHqDatasets.datasetId, `${AGREEMENT_EVIDENCE_NAMESPACE}${id}`)
    )
    .limit(1);
  if (!row)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "No saved signed PDF is held for this record.",
    });
  const state = parsedState(row, evidenceSchema);
  if (row.ownerUserId !== (state.userId ?? 0)) return unavailable();
  if (
    id !==
    (state.source === "terms"
      ? `terms-signing-${state.signingId}`
      : evidenceId(state.source, state.sourceId))
  )
    return unavailable();
  if (!["admin", "super_admin"].includes(reader.role)) {
    if (state.userId !== reader.id) {
      if (state.userId !== null) throw new TRPCError({ code: "FORBIDDEN" });
      if (state.source === "join") {
        const [join] = await db
          .select({ userId: joinSessions.userId })
          .from(joinSessions)
          .where(eq(joinSessions.id, state.sourceId))
          .limit(1);
        if (join?.userId !== reader.id)
          throw new TRPCError({ code: "FORBIDDEN" });
      } else if (state.source === "crm") {
        const [contract] = await db
          .select({ userId: prospects.linkedUserId })
          .from(prospectContracts)
          .innerJoin(prospects, eq(prospectContracts.prospectId, prospects.id))
          .where(eq(prospectContracts.id, state.sourceId))
          .limit(1);
        if (contract?.userId !== reader.id)
          throw new TRPCError({ code: "FORBIDDEN" });
      } else throw new TRPCError({ code: "FORBIDDEN" });
    }
  }
  return state;
}
export async function readAgreementArtifact(
  id: string,
  kind: "signed" | "certificate" | "original",
  reader: { id: number; role: string }
) {
  const state = await assertAgreementArtifactAccess(id, reader);
  const key =
    kind === "signed"
      ? state.signedKey
      : kind === "certificate"
        ? state.certificateKey
        : state.originalKey;
  const digest =
    kind === "signed"
      ? state.signedSha256
      : kind === "certificate"
        ? state.certificateSha256
        : state.originalSha256;
  return {
    integrityMac: state.integrityMac,
    bytes: await readPrivate(key, digest),
    name: `${state.metadata.versionLabel} — ${state.metadata.signerName} — ${kind}.pdf`,
  };
}
export async function readFrozenTermsArtifact(id: number) {
  const version = await getFrozenTermsVersion(id);
  if (!version)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "The exact PDF was not saved for this older terms version.",
    });
  return {
    bytes: await readPrivate(version.originalKey, version.documentSha256),
    name: `${version.versionLabel}.pdf`,
  };
}
