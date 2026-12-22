import type { AgreementBusinessIdentity } from "./agreement-business-identity";
import type { AgreementFeeSchedule } from "./agreement-fee-schedule";

/** Factual metadata captured for a newly signed frozen agreement. */
export type SigningMetadata = {
  reference: string;
  versionLabel: string;
  signerName: string;
  signerEmail: string;
  signerAddress?: string | null;
  signedAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  consentConfirmed: boolean;
  originalSha256: string;
  signatureSha256: string;
  /** Absent on historical evidence; never synthesized from a current profile. */
  businessIdentity?: AgreementBusinessIdentity;
  /** Exact reviewed standard fee appendix; never injected into old evidence. */
  feeSchedule?: AgreementFeeSchedule;
};
