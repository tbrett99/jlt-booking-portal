import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { emailCampaigns, emailSends } from "../drizzle/schema";

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), select: vi.fn(), queries: [] as any[], results: [] as any[][] }));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./agent-merge-identity", () => ({ getArchivedAgentMergeIds: vi.fn(async () => []) }));
vi.mock("./imap", () => ({ encryptPassword: vi.fn(), decryptPassword: vi.fn() }));
import { getAllCampaigns, getCampaignDeliverySummaries, getCampaignStats } from "./crm-db";
const dialect = new MySqlDialect();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queries = [];
  mocks.results = [];
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden"); }));
  mocks.getDb.mockResolvedValue({ select: mocks.select });
  mocks.select.mockImplementation((fields?: any) => {
    const rows = mocks.results.shift() ?? [];
    const query: any = { fields };
    mocks.queries.push(query);
    const chain: any = {};
    for (const method of ["from", "where", "groupBy", "limit", "orderBy"]) {
      chain[method] = (...args: any[]) => { query[method] = args; return chain; };
    }
    chain.then = (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject);
    return chain;
  });
});
afterEach(() => { expect(fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

describe("bounded campaign delivery aggregate reads", () => {
  it("loads two distinct campaigns in grouped queries with independently bound IDs", async () => {
    mocks.results = [
      [{ id: 150061, status: "sent" }, { id: 150062, status: "sent" }],
      [{ campaignId: 150061, status: "failed", count: "399", failedReason: "Campaign not found" },
        { campaignId: 150062, status: "sent", count: "5", failedReason: null },
        { campaignId: 150062, status: "clicked", count: "2", failedReason: null }],
    ];
    const result = await getCampaignDeliverySummaries([150061, 150062, 150061]);
    expect(result.get(150061)).toMatchObject({ total: 399, failed: 399, accepted: 0, status: "failed" });
    expect(result.get(150062)).toMatchObject({ total: 7, accepted: 7, delivered: 2, status: "complete" });
    expect(mocks.select).toHaveBeenCalledTimes(2);
    for (const query of mocks.queries) {
      const compiled = dialect.sqlToQuery(query.where[0]);
      expect(compiled.params).toEqual([150061, 150062]);
      expect(compiled.sql).toContain("in (?, ?)");
    }
    const aggregate = mocks.queries[1];
    expect(aggregate.from).toEqual([emailSends]);
    expect(aggregate.groupBy).toEqual([emailSends.campaignId, emailSends.status, emailSends.failedReason]);
    expect(aggregate.fields.count).toBeDefined();
    const acceptanceEvidence = dialect.sqlToQuery(aggregate.fields.acceptanceEvidenceCount);
    expect(acceptanceEvidence.sql).toBe("sum(case when `email_sends`.`resendMessageId` is not null and trim(`email_sends`.`resendMessageId`) <> '' then 1 else 0 end)");
    expect(acceptanceEvidence.params).toEqual([]);
    expect(aggregate.limit).toEqual([10_001]);
  });

  it.each(["bounced", "complained"])("retains all-%s provider acceptances without claiming delivery or partial success", async status => {
    mocks.results = [[{ id: 1, status: "sent" }], [{ campaignId: 1, status, count: "3", acceptanceEvidenceCount: "3" }]];
    expect((await getCampaignDeliverySummaries([1])).get(1)).toMatchObject({
      total: 3, accepted: 3, delivered: 0, [status]: 3, issues: 3, status: "failed",
    });
  });

  it("reports partial failure only when mixed outcomes include successful non-issue attempts", async () => {
    mocks.results = [[{ id: 1, status: "sent" }], [
      { campaignId: 1, status: "delivered", count: "2", acceptanceEvidenceCount: "2" },
      { campaignId: 1, status: "bounced", count: "3", acceptanceEvidenceCount: "3" },
      { campaignId: 1, status: "complained", count: "1", acceptanceEvidenceCount: "1" },
      { campaignId: 1, status: "failed", count: "2", acceptanceEvidenceCount: "1", failedReason: "Provider accepted; manual review required" },
    ]];
    expect((await getCampaignDeliverySummaries([1])).get(1)).toMatchObject({
      total: 8, accepted: 7, delivered: 2, failed: 2, bounced: 3, complained: 1, issues: 6, status: "partial_failure",
    });
  });

  it("counts nonblank provider IDs from quarantined failed rows without treating them as successful", async () => {
    mocks.results = [[{ id: 1, status: "sent" }], [
      { campaignId: 1, status: "failed", count: "3", acceptanceEvidenceCount: "1", failedReason: "Provider accepted; manual review required" },
      { campaignId: 1, status: "bounced", count: "2", acceptanceEvidenceCount: "2" },
      { campaignId: 1, status: "complained", count: "1", acceptanceEvidenceCount: "1" },
    ]];
    expect((await getCampaignDeliverySummaries([1])).get(1)).toMatchObject({
      total: 6, accepted: 4, delivered: 0, failed: 3, issues: 6, status: "failed",
      failureReasons: expect.arrayContaining([{ reason: "Provider accepted; manual review required", count: 3 }]),
    });
  });

  it.each([-1, 0.5, 3, "invalid", null])("rejects malformed grouped acceptance evidence %s", async acceptanceEvidenceCount => {
    mocks.results = [[{ id: 1, status: "sent" }], [{ campaignId: 1, status: "failed", count: 2, acceptanceEvidenceCount }]];
    await expect(getCampaignDeliverySummaries([1])).rejects.toThrow("Invalid campaign delivery acceptance evidence count");
  });

  it.each([null, 2])("rejects null or out-of-chunk campaign ID %s in grouped results", async campaignId => {
    mocks.results = [[{ id: 1, status: "sent" }], [{ campaignId, status: "sent", count: 1, acceptanceEvidenceCount: 1 }]];
    await expect(getCampaignDeliverySummaries([1])).rejects.toThrow("Unexpected campaign delivery group");
  });

  it("chunks 501 IDs into six bounded queries, not a per-campaign N+1", async () => {
    const ids = Array.from({ length: 501 }, (_, index) => index + 1);
    const result = await getCampaignDeliverySummaries(ids);
    expect(result.size).toBe(501);
    expect(mocks.select).toHaveBeenCalledTimes(6);
    expect(mocks.queries.map(query => dialect.sqlToQuery(query.where[0]).params.length)).toEqual([250, 250, 250, 250, 1, 1]);
    expect(result.get(1)?.status).toBe("unavailable");
  });

  it("distinguishes empty draft evidence from unavailable or zero-row historical campaigns", async () => {
    mocks.results = [[{ id: 1, status: "draft" }, { id: 2, status: "sent" }], []];
    const result = await getCampaignDeliverySummaries([1, 2, 3]);
    expect(result.get(1)?.status).toBe("draft");
    expect(result.get(2)?.status).toBe("unavailable");
    expect(result.get(3)?.status).toBe("unavailable");
  });

  it("throws when database access or query execution fails, never false-zero summaries", async () => {
    mocks.getDb.mockResolvedValue(null);
    await expect(getCampaignDeliverySummaries([1])).rejects.toThrow("unavailable");
    await expect(getAllCampaigns()).rejects.toThrow("unavailable");
    await expect(getCampaignStats(1)).rejects.toThrow("unavailable");
    mocks.getDb.mockResolvedValue({ select: vi.fn(() => { throw new Error("read denied"); }) });
    await expect(getCampaignDeliverySummaries([1])).rejects.toThrow("read denied");
  });

  it("does not silently truncate campaign IDs or excessive reason groups", async () => {
    await expect(getCampaignDeliverySummaries(Array.from({ length: 10_001 }, (_, i) => i + 1))).rejects.toThrow("incomplete");
    expect(mocks.select).not.toHaveBeenCalled();
    mocks.results = [[], Array.from({ length: 10_001 }, () => ({ campaignId: 1, status: "failed", count: 1 }))];
    await expect(getCampaignDeliverySummaries([1])).rejects.toThrow("incomplete");
  });

  it("retains campaign fields and attaches evidence even when raw status says sent", async () => {
    const campaign = { id: 150061, name: "A new look", status: "sent", totalRecipients: 399, subject: "A new look..." };
    mocks.results = [[campaign], [{ id: 150061, status: "sent" }], [{ campaignId: 150061, status: "failed", count: 399, failedReason: "Campaign not found" }]];
    expect(await getAllCampaigns()).toEqual([expect.objectContaining({ ...campaign, delivery: expect.objectContaining({ status: "failed", failed: 399 }) })]);
    expect(mocks.queries[0].from).toEqual([emailCampaigns]);
    expect(mocks.queries[0].limit).toEqual([10_001]);
  });

  it("throws rather than presenting a silently incomplete campaign list", async () => {
    mocks.results = [Array.from({ length: 10_001 }, (_, i) => ({ id: i + 1 }))];
    await expect(getAllCampaigns()).rejects.toThrow("incomplete");
    expect(mocks.select).toHaveBeenCalledTimes(1);
  });

  it("retains the old stats fields and adds delivery without selecting recipient rows", async () => {
    mocks.results = [[{ id: 7, status: "sent" }], [
      { campaignId: 7, status: "clicked", count: 2 },
      { campaignId: 7, status: "sent", count: 3 },
      { campaignId: 7, status: "failed", count: 1 },
    ]];
    expect(await getCampaignStats(7)).toMatchObject({ total: 6, sent: 5, opened: 2, clicked: 2, failed: 1, delivery: { accepted: 5, delivered: 2, issues: 1, status: "partial_failure" } });
    expect(mocks.queries.every(query => query.fields !== undefined)).toBe(true);
  });

  it("empty input performs no selects and invalid IDs fail closed", async () => {
    expect(await getCampaignDeliverySummaries([])).toEqual(new Map());
    await expect(getCampaignDeliverySummaries([NaN])).rejects.toThrow("Invalid campaign ID");
    expect(mocks.select).not.toHaveBeenCalled();
  });
});
