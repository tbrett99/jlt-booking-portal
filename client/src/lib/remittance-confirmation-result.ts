// Presentation only: settlement and publication remain the existing server action's responsibility.
export type RemittanceConfirmationResult = {
  pushed: number;
  paidCount: number;
  alreadyPaidCount: number;
  skippedCount: number;
  skipped: { lineId: number; bookingId: number | null; reason: string }[];
};

const reasonLabels: Record<string, string> = {
  unmatched: "Unmatched remittance line",
  missing_booking: "Booking not found",
  missing_claim: "Commission record missing",
  missing_payee: "Financial payee missing",
  payee_mismatch: "Financial payee does not match",
  duplicate_remittance: "Conflicting remittance publication",
  unsupported_currency: "Unsupported currency",
  invalid_linkage: "Booking or remittance link needs review",
  ineligible_claim: "Commission record needs review",
  contract_departure_hold: "Contract or departure review required",
  membership_arrears: "Membership payment review required",
  // Older responses may contain these human labels rather than the current codes.
  membership_arrears_hold: "Membership payment review required",
};

export function remittanceExceptionLabel(reason: string): string {
  const key = reason.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return reasonLabels[key] ?? "Other issue requiring review";
}

export function summarizeRemittanceConfirmation(result: RemittanceConfirmationResult) {
  const alreadyPublishedCount = result.skipped.filter(line => line.reason === "already_pushed").length;
  const exceptions = result.skipped.filter(line => line.reason !== "already_pushed");
  const attentionCount = Math.max(0, result.skippedCount - alreadyPublishedCount);
  const grouped = new Map<string, number>();
  for (const line of exceptions) {
    const label = remittanceExceptionLabel(line.reason);
    grouped.set(label, (grouped.get(label) ?? 0) + 1);
  }
  const toastText = result.pushed === 0 && attentionCount === 0
    ? alreadyPublishedCount > 0
      ? `No new publications · ${alreadyPublishedCount} already published, unchanged`
      : "No new publications · no lines need attention"
    : `${result.pushed} published · ${attentionCount} need attention`;
  const tone: "warning" | "success" | "message" = attentionCount > 0 ? "warning" : result.pushed > 0 ? "success" : "message";
  return { alreadyPublishedCount, exceptions, attentionCount, groups: Array.from(grouped), toastText, tone };
}
