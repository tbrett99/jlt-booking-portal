import { describe, expect, it } from "vitest";
import { buildCampaignDeliverySummary } from "./campaign-delivery";

describe("campaign attempt delivery summary", () => {
  it("corrects the 399-attempt incident despite a historic sent campaign label", () => {
    expect(buildCampaignDeliverySummary([
      { status: "failed", count: "399", failedReason: "Campaign not found" },
    ], "sent")).toEqual({
      total: 399, queued: 0, accepted: 0, delivered: 0, opened: 0, clicked: 0,
      failed: 399, bounced: 0, complained: 0, issues: 399,
      failureReasons: [{ reason: "Campaign not found", count: 399 }], status: "failed",
    });
  });

  it("counts acceptance, delivery and engagement cumulatively but issue types separately", () => {
    expect(buildCampaignDeliverySummary([
      { status: "queued", count: 1 }, { status: "sent", count: 2 },
      { status: "delivered", count: 3 }, { status: "opened", count: 4 },
      { status: "clicked", count: 5 }, { status: "failed", count: 6, failedReason: "Rejected" },
      { status: "bounced", count: 7 }, { status: "complained", count: 8 },
    ], "sent")).toMatchObject({
      total: 36, queued: 1, accepted: 29, delivered: 12, opened: 9, clicked: 5,
      failed: 6, bounced: 7, complained: 8, issues: 21, status: "sending",
    });
  });

  it.each(["bounced", "complained"])("retains acceptance for all-%s attempts without inferring delivery or success", status => {
    expect(buildCampaignDeliverySummary([{ status, count: 3 }], "sent")).toMatchObject({
      total: 3, accepted: 3, delivered: 0, opened: 0, clicked: 0,
      [status]: 3, issues: 3, status: "failed",
    });
  });

  it("keeps mixed issue-only outcomes failed despite all having been accepted", () => {
    expect(buildCampaignDeliverySummary([
      { status: "bounced", count: 2 }, { status: "complained", count: 3 },
      { status: "failed", count: 1, acceptanceEvidenceCount: 1 },
    ], "sent")).toMatchObject({ total: 6, accepted: 6, delivered: 0, issues: 6, status: "failed" });
  });

  it.each(["sent", "delivered", "opened", "clicked"])("requires a non-issue %s outcome for partial failure", status => {
    expect(buildCampaignDeliverySummary([
      { status, count: 2 }, { status: "bounced", count: 3 }, { status: "complained", count: 4 },
    ], "sent")).toMatchObject({
      total: 9, accepted: 9, delivered: status === "sent" ? 0 : 2,
      bounced: 3, complained: 4, issues: 7, status: "partial_failure",
    });
  });

  it("counts provider-ID evidence for quarantined failed attempts while keeping failures and manual-review reason", () => {
    expect(buildCampaignDeliverySummary([
      { status: "failed", count: "3", acceptanceEvidenceCount: "2", failedReason: "Provider accepted; manual review required" },
    ], "sent")).toMatchObject({
      total: 3, accepted: 2, delivered: 0, failed: 3, issues: 3, status: "failed",
      failureReasons: [{ reason: "Provider accepted; manual review required", count: 3 }],
    });
  });

  it("does not double count provider-ID evidence already proven by accepted status events", () => {
    expect(buildCampaignDeliverySummary([
      ...["sent", "delivered", "opened", "clicked", "bounced", "complained"].map(status => ({ status, count: 2, acceptanceEvidenceCount: "2" })),
      { status: "failed", count: 3, acceptanceEvidenceCount: 1 },
    ], "sent")).toMatchObject({ total: 15, accepted: 13, delivered: 6, issues: 7, status: "partial_failure" });
  });

  it("keeps a 399-attempt archive incident complete without claiming excluded rows were sent", () => {
    expect(buildCampaignDeliverySummary([
      { status: "sent", count: 397, acceptanceEvidenceCount: 397 },
      { status: "queued", count: 2, excludedCount: 2 },
    ], "sending")).toMatchObject({
      total: 399, accepted: 397, delivered: 0, queued: 0, excluded: 2,
      failed: 0, issues: 0, status: "complete",
    });
  });

  it.each([-1, 0.5, 3, "not a count", "", " ", Number.MAX_SAFE_INTEGER + 1, null, true])("rejects malformed acceptance evidence %s", acceptanceEvidenceCount => {
    expect(() => buildCampaignDeliverySummary([
      { status: "failed", count: 2, acceptanceEvidenceCount: acceptanceEvidenceCount as any },
    ], "sent")).toThrow("Invalid campaign delivery acceptance evidence count");
  });

  it("accepts explicit zero evidence and defaults omitted evidence to zero", () => {
    const legacy = buildCampaignDeliverySummary([{ status: "failed", count: 2 }], "sent");
    expect(buildCampaignDeliverySummary([{ status: "failed", count: 2, acceptanceEvidenceCount: "0" }], "sent")).toEqual(legacy);
    expect(legacy).toMatchObject({ accepted: 0, status: "failed" });
  });

  it.each([
    [[], "draft", "draft"], [[], "sent", "unavailable"], [[], "sending", "unavailable"],
    [[{ status: "queued", count: 2 }], "sending", "queued"],
    [[{ status: "queued", count: 1 }, { status: "failed", count: 1 }], "sent", "sending"],
    [[{ status: "sent", count: 2 }], "sending", "complete"],
    [[{ status: "sent", count: 1 }, { status: "failed", count: 1 }], "sent", "partial_failure"],
    [[{ status: "bounced", count: 1 }], "sent", "failed"],
    [[{ status: "complained", count: 1 }], "sent", "failed"],
    [[{ status: "unknown", count: 1 }], "sent", "unavailable"],
  ] as const)("derives truthful state for %j / %s", (groups, status, expected) => {
    expect(buildCampaignDeliverySummary(groups, status).status).toBe(expected);
  });

  it("aggregates normalized reason groups across issue statuses with stable ordering", () => {
    expect(buildCampaignDeliverySummary([
      { status: "failed", count: 2, failedReason: " Rejected " },
      { status: "bounced", count: 3, failedReason: "Rejected" },
      { status: "failed", count: 1, failedReason: " " },
      { status: "sent", count: 7, failedReason: "stale reason must not count" },
    ], "sent").failureReasons).toEqual([
      { reason: "Rejected", count: 5 }, { reason: "Unknown failure", count: 1 },
    ]);
  });

  it.each([-1, 0.5, "not a count", Number.MAX_SAFE_INTEGER + 1])("rejects malformed count %s instead of false totals", count => {
    expect(() => buildCampaignDeliverySummary([{ status: "failed", count }], "sent")).toThrow("Invalid campaign delivery attempt count");
  });
});
