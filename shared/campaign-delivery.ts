/** Counts describe email_sends attempt rows, not distinct recipients. */
export interface CampaignDeliverySummary {
  total: number;
  queued: number;
  /** Attempts excluded because their historical agent identity is a merged archive. */
  excluded?: number;
  accepted: number;
  delivered: number;
  opened: number;
  clicked: number;
  failed: number;
  bounced: number;
  complained: number;
  issues: number;
  failureReasons: Array<{ reason: string; count: number }>;
  status: "draft" | "queued" | "sending" | "failed" | "partial_failure" | "complete" | "unavailable";
}

export interface CampaignDeliveryGroup {
  status: string;
  count: number | string;
  failedReason?: string | null;
  /** Rows with a nonblank provider message ID; omitted by older grouped fixtures. */
  acceptanceEvidenceCount?: number | string;
  /** Rows excluded from delivery counts, while remaining in total attempt history. */
  excludedCount?: number | string;
}

/** Derive delivery truth from grouped ledger evidence, never a legacy 'sent' label. */
export function buildCampaignDeliverySummary(
  groups: readonly CampaignDeliveryGroup[],
  campaignStatus?: string | null,
): CampaignDeliverySummary {
  const summary: CampaignDeliverySummary = {
    total: 0, queued: 0, accepted: 0, delivered: 0, opened: 0, clicked: 0,
    failed: 0, bounced: 0, complained: 0, issues: 0, failureReasons: [],
    status: "unavailable",
  };
  const reasons = new Map<string, number>();
  let unknown = 0;
  let successful = 0;
  for (const group of groups) {
    const count = Number(group.count);
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(summary.total + count)) {
      throw new Error("Invalid campaign delivery attempt count");
    }
    const excludedValue = group.excludedCount;
    const excluded = excludedValue === undefined ? 0 : Number(excludedValue);
    if ((excludedValue !== undefined && typeof excludedValue !== "number" && typeof excludedValue !== "string") ||
      (typeof excludedValue === "string" && excludedValue.trim() === "") ||
      !Number.isSafeInteger(excluded) || excluded < 0 || excluded > count) {
      throw new Error("Invalid campaign delivery excluded count");
    }
    const evidence = group.acceptanceEvidenceCount;
    const acceptanceEvidenceCount = evidence === undefined ? 0 : Number(evidence);
    if ((evidence !== undefined && typeof evidence !== "number" && typeof evidence !== "string") ||
      (typeof evidence === "string" && evidence.trim() === "") ||
      !Number.isSafeInteger(acceptanceEvidenceCount) || acceptanceEvidenceCount < 0 || acceptanceEvidenceCount > count) {
      throw new Error("Invalid campaign delivery acceptance evidence count");
    }
    // Exclusions are deliberately narrower than archive identity: only pure
    // queued/no-evidence rows may be excluded. Historical status or provider
    // evidence must remain in the truth, never be subtracted by a merge.
    if (excluded > 0 && (group.status !== "queued" || excluded > count - acceptanceEvidenceCount)) {
      throw new Error("Invalid campaign delivery exclusion metadata");
    }
    summary.total += count;
    if (excluded > 0) summary.excluded = (summary.excluded ?? 0) + excluded;
    const effectiveCount = count - excluded;
    // Downstream issue events prove acceptance, not successful delivery. IDs also
    // preserve acceptance for quarantined failed writes, without counting twice.
    const acceptedByStatus = ["sent", "delivered", "opened", "clicked", "bounced", "complained"].includes(group.status);
    summary.accepted += acceptedByStatus ? effectiveCount : acceptanceEvidenceCount;
    switch (group.status) {
      case "queued": summary.queued += effectiveCount; break;
      case "clicked": summary.clicked += effectiveCount; // Cumulative engagement / delivery counts.
      case "opened": summary.opened += effectiveCount;
      case "delivered": summary.delivered += effectiveCount;
      case "sent": successful += effectiveCount; break;
      case "failed": summary.failed += effectiveCount; break;
      case "bounced": summary.bounced += effectiveCount; break;
      case "complained": summary.complained += effectiveCount; break;
      default: unknown += effectiveCount;
    }
    if (["failed", "bounced", "complained"].includes(group.status) && effectiveCount > 0) {
      const reason = group.failedReason?.trim() || (
        group.status === "bounced" ? "Bounced" : group.status === "complained" ? "Complaint" : "Unknown failure"
      );
      reasons.set(reason, (reasons.get(reason) ?? 0) + effectiveCount);
    }
  }
  summary.issues = summary.failed + summary.bounced + summary.complained;
  summary.failureReasons = Array.from(reasons, ([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

  if (unknown > 0) return summary;
  if (summary.queued > 0) {
    summary.status = summary.total - (summary.excluded ?? 0) === summary.queued ? "queued" : "sending";
  } else if (summary.issues > 0) {
    summary.status = successful > 0 ? "partial_failure" : "failed";
  } else if (summary.accepted > 0) {
    summary.status = "complete";
  } else if ((summary.excluded ?? 0) > 0) {
    // Excluded-only is complete with no send, never accepted/delivered.
    summary.status = "complete";
  } else if (campaignStatus === "draft") {
    summary.status = "draft";
  }
  return summary;
}
