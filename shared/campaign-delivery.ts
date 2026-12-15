/** Counts describe email_sends attempt rows, not distinct recipients. */
export interface CampaignDeliverySummary {
  total: number;
  queued: number;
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
    const evidence = group.acceptanceEvidenceCount;
    const acceptanceEvidenceCount = evidence === undefined ? 0 : Number(evidence);
    if ((evidence !== undefined && typeof evidence !== "number" && typeof evidence !== "string") ||
      (typeof evidence === "string" && evidence.trim() === "") ||
      !Number.isSafeInteger(acceptanceEvidenceCount) || acceptanceEvidenceCount < 0 || acceptanceEvidenceCount > count) {
      throw new Error("Invalid campaign delivery acceptance evidence count");
    }
    summary.total += count;
    // Downstream issue events prove acceptance, not successful delivery. IDs also
    // preserve acceptance for quarantined failed writes, without counting twice.
    const acceptedByStatus = ["sent", "delivered", "opened", "clicked", "bounced", "complained"].includes(group.status);
    summary.accepted += acceptedByStatus ? count : acceptanceEvidenceCount;
    switch (group.status) {
      case "queued": summary.queued += count; break;
      case "clicked": summary.clicked += count; // Cumulative engagement / delivery counts.
      case "opened": summary.opened += count;
      case "delivered": summary.delivered += count;
      case "sent": successful += count; break;
      case "failed": summary.failed += count; break;
      case "bounced": summary.bounced += count; break;
      case "complained": summary.complained += count; break;
      default: unknown += count;
    }
    if (["failed", "bounced", "complained"].includes(group.status) && count > 0) {
      const reason = group.failedReason?.trim() || (
        group.status === "bounced" ? "Bounced" : group.status === "complained" ? "Complaint" : "Unknown failure"
      );
      reasons.set(reason, (reasons.get(reason) ?? 0) + count);
    }
  }
  summary.issues = summary.failed + summary.bounced + summary.complained;
  summary.failureReasons = Array.from(reasons, ([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

  if (unknown > 0) return summary;
  if (summary.queued > 0) {
    summary.status = summary.total === summary.queued ? "queued" : "sending";
  } else if (summary.issues > 0) {
    summary.status = successful > 0 ? "partial_failure" : "failed";
  } else if (summary.accepted > 0) {
    summary.status = "complete";
  } else if (campaignStatus === "draft") {
    summary.status = "draft";
  }
  return summary;
}
