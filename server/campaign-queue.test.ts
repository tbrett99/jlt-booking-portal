import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { emailCampaigns, emailSends, agentEmails } from "../drizzle/schema";

const mocks = vi.hoisted(() => ({
  send: vi.fn(), getDb: vi.fn(), branding: vi.fn(), mergeTarget: vi.fn(), signupLinked: vi.fn(), resolve: vi.fn(),
}));
vi.mock("resend", () => ({ Resend: vi.fn(function () { return { emails: { send: mocks.send } }; }) }));
vi.mock("./_core/env", () => ({ ENV: { resendApiKey: "offline-only-fake-key" } }));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./imap", () => ({ encryptPassword: vi.fn(), decryptPassword: vi.fn() }));
vi.mock("./crm-db", async importOriginal => ({ ...await importOriginal<typeof import("./crm-db")>(), getEmailBrandingSettings: mocks.branding }));
vi.mock("./recruitment-db", () => ({ encodeApplicationToken: vi.fn(), extractApplicationToken: vi.fn(), getRecruitmentProspectById: vi.fn(), updateRecruitmentProspect: vi.fn() }));
vi.mock("./recruitment-signup-link-integration", () => ({ isRecruitmentSignupLinked: mocks.signupLinked }));
vi.mock("./agent-correspondence", () => ({ resolveAgentCorrespondence: mocks.resolve }));
vi.mock("./agent-merge-identity", () => ({ getAgentMergeTarget: mocks.mergeTarget, getArchivedAgentMergeIds: vi.fn(async () => []) }));
import { EmailAcceptedPersistenceError, processCampaignQueue, sendMarketingEmail } from "./resend-email";
import { getCampaignDeliverySummaries } from "./crm-db";

const dialect = new MySqlDialect();
let campaigns: any[];
let ledger: any[];
let audit: any[];
let selects: any[];
let writes: any[];
let failAcceptedWrite: boolean;
let failQuarantineWrite: boolean;
let acceptedWriteError: Error;
let quarantineWriteError: Error;
let missingAfterAcceptance: boolean;
const campaign = (id: number) => ({ id, status: "sending", audienceType: "agent", subject: `Campaign ${id}`, bodyHtml: "<p>Hello</p>" });
const attempt = (id: number, campaignId: number, status = "queued") => ({ id, campaignId, status, recipientType: "agent", recipientId: null, recipientEmail: `recipient${id}@example.test`, recipientName: "Agent", dripStepId: null, resendMessageId: null });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.send.mockReset();
  campaigns = []; ledger = []; audit = []; selects = []; writes = [];
  failAcceptedWrite = false; failQuarantineWrite = false; missingAfterAcceptance = false;
  acceptedWriteError = new Error("offline ledger write failed");
  quarantineWriteError = new Error("offline quarantine write failed");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden"); }));
  mocks.mergeTarget.mockResolvedValue(null);
  mocks.signupLinked.mockResolvedValue(false);
  mocks.branding.mockResolvedValue(null);
  mocks.send.mockResolvedValue({ data: { id: "provider-message-id" }, error: null });
  const db = {
    select(fields?: any) {
      const query: any = { fields };
      selects.push(query);
      const chain: any = {};
      chain.from = (table: any) => { query.table = table; return chain; };
      chain.where = (condition: any) => { query.condition = dialect.sqlToQuery(condition); return chain; };
      chain.groupBy = (...columns: any[]) => { query.groups = columns; return chain; };
      chain.limit = (limit: number) => { query.limit = limit; return chain; };
      chain.then = (resolve: any, reject: any) => {
        let rows: any[] = [];
        const params = query.condition?.params ?? [];
        if (query.table === emailCampaigns) {
          rows = campaigns.filter(row => params.includes(row.id));
        } else if (query.table === emailSends && fields?.count) {
          const grouped = new Map<string, any>();
          for (const row of ledger.filter(row => params.includes(row.campaignId))) {
            const key = JSON.stringify([row.campaignId, row.status, row.failedReason ?? null]);
            const group = grouped.get(key) ?? { campaignId: row.campaignId, status: row.status, failedReason: row.failedReason ?? null, count: 0 };
            group.count++;
            grouped.set(key, group);
          }
          rows = Array.from(grouped.values());
        } else if (query.table === emailSends && fields?.id) {
          rows = ledger.filter(row => row.campaignId === params[0] && row.status === "queued");
        } else if (query.table === emailSends) {
          rows = ledger.filter(row => row.status === "queued" && row.campaignId != null && row.dripStepId == null);
          if (!query.condition.sql.includes("'queued'")) rows = ledger.filter(row => params.includes(row.id));
        }
        return Promise.resolve(rows.slice(0, query.limit ?? rows.length).map(row => ({ ...row }))).then(resolve, reject);
      };
      return chain;
    },
    update(table: any) {
      return { set: (patch: any) => ({ where: async (condition: any) => {
        const { params } = dialect.sqlToQuery(condition);
        writes.push({ table, patch, params });
        if (table === emailSends && patch.status === "sent" && failAcceptedWrite) throw acceptedWriteError;
        if (table === emailSends && patch.status === "failed" && patch.resendMessageId && failQuarantineWrite) throw quarantineWriteError;
        const rows = table === emailSends ? ledger : campaigns;
        const row = rows.find(row => row.id === params[0]);
        if (row) Object.assign(row, patch);
      } }) };
    },
    insert(table: any) {
      return { values: async (value: any) => {
        if (table === agentEmails) audit.push(value);
        if (table === emailSends) ledger.push({ id: 900, ...value });
        return [{ insertId: 900 }];
      } };
    },
  };
  mocks.getDb.mockImplementation(async () => missingAfterAcceptance && mocks.send.mock.calls.length > 0 ? null : db);
});
afterEach(() => { expect(fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

const directParams = { to: "agent@example.test", toName: "Agent", subject: "Campaign", bodyHtml: "<p>Hello</p>", audienceType: "agent" as const, recipientType: "agent" as const, baseUrl: "https://example.test" };

describe("campaign queue actual worker regressions", () => {
  it("expands two distinct campaign IDs in the same batch and sends each campaign's content", async () => {
    campaigns = [campaign(150061), campaign(150062)];
    ledger = [attempt(1, 150061), attempt(2, 150062)];
    mocks.send.mockResolvedValueOnce({ data: { id: "provider-1" } }).mockResolvedValueOnce({ data: { id: "provider-2" } });
    expect(await processCampaignQueue()).toEqual({ sent: 2, failed: 0, skipped: 0 });
    const lookup = selects.find(query => query.table === emailCampaigns);
    expect(lookup.condition.sql).toContain("in (?, ?)");
    expect(lookup.condition.params).toEqual([150061, 150062]);
    expect(mocks.send.mock.calls.map(([value]) => value.subject)).toEqual(["Campaign 150061", "Campaign 150062"]);
    expect(ledger.map(row => row.resendMessageId)).toEqual(["provider-1", "provider-2"]);
    expect(campaigns.map(row => row.status)).toEqual(["sent", "sent"]);
    expect(selects.filter(query => query.table === emailSends && query.groups)).toHaveLength(1);
  });

  it("does not mark an all-rejected batch as sent", async () => {
    campaigns = [campaign(7)]; ledger = [attempt(1, 7), attempt(2, 7)];
    mocks.send.mockResolvedValue({ data: null, error: { message: "Rejected" } });
    expect(await processCampaignQueue()).toEqual({ sent: 0, failed: 2, skipped: 0 });
    expect(campaigns[0].status).toBe("failed");
    expect((await getCampaignDeliverySummaries([7])).get(7)).toMatchObject({ status: "failed", accepted: 0, issues: 2 });
  });

  it("persists mixed acceptance/rejection as failed and exposes partial_failure", async () => {
    campaigns = [campaign(7)]; ledger = [attempt(1, 7), attempt(2, 7)];
    mocks.send.mockResolvedValueOnce({ data: { id: "accepted-1" } }).mockResolvedValueOnce({ error: { message: "Rejected" } });
    expect(await processCampaignQueue()).toEqual({ sent: 1, failed: 1, skipped: 0 });
    expect(campaigns[0].status).toBe("failed");
    expect((await getCampaignDeliverySummaries([7])).get(7)).toMatchObject({ status: "partial_failure", accepted: 1, failed: 1 });
  });

  it("does not hide prior failures behind a successful final batch or automatically retry them", async () => {
    campaigns = [campaign(7)]; ledger = [attempt(1, 7, "failed"), attempt(2, 7)];
    ledger[0].failedReason = "Campaign not found";
    expect(await processCampaignQueue()).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(ledger[0]).toMatchObject({ status: "failed", resendMessageId: null, failedReason: "Campaign not found" });
    expect(campaigns[0].status).toBe("failed");
  });

  it("completes issue-free known accepted attempts, without claiming provider delivery", async () => {
    campaigns = [campaign(7)]; ledger = [attempt(1, 7)];
    expect(await processCampaignQueue()).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(campaigns[0].status).toBe("sent");
    expect((await getCampaignDeliverySummaries([7])).get(7)).toMatchObject({ status: "complete", accepted: 1, delivered: 0 });
  });

  it.each(["bounced", "complained"])("does not label a batch complete while a prior %s issue exists", async status => {
    campaigns = [campaign(7)]; ledger = [attempt(1, 7, status), attempt(2, 7)];
    await processCampaignQueue();
    expect(campaigns[0].status).toBe("failed");
  });

  it.each([{ data: null }, { data: {} }, { data: { id: "" } }, { data: { id: "  " } }])("rejects a resolved empty provider result %j", async result => {
    campaigns = [campaign(7)]; ledger = [attempt(1, 7)];
    mocks.send.mockResolvedValue(result);
    expect(await processCampaignQueue()).toEqual({ sent: 0, failed: 1, skipped: 0 });
    expect(ledger[0]).toMatchObject({ status: "failed", resendMessageId: null, failedReason: "Email provider did not return a message ID" });
    expect(campaigns[0].status).toBe("failed");
    expect(audit.every(row => row.status === "failed")).toBe(true);
  });

  it("leaves a campaign non-terminal while queued rows remain beyond the batch", async () => {
    campaigns = [campaign(7)]; ledger = [attempt(1, 7), attempt(2, 7)];
    expect(await processCampaignQueue(1)).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(campaigns[0].status).toBe("sending");
    expect(selects.some(query => query.groups)).toBe(false);
  });

  it("empty queues perform no campaign lookup or aggregate read", async () => {
    expect(await processCampaignQueue()).toEqual({ sent: 0, failed: 0, skipped: 0 });
    expect(selects).toHaveLength(1);
    expect(writes).toEqual([]);
  });

  it("quarantines provider acceptance after a recoverable write error and a SECOND worker invocation never resends it", async () => {
    campaigns = [campaign(7)]; ledger = [attempt(1, 7)]; failAcceptedWrite = true;
    const outcome = processCampaignQueue();
    await expect(outcome).rejects.toBeInstanceOf(EmailAcceptedPersistenceError);
    await expect(outcome).rejects.toMatchObject({ sendId: 1, providerMessageId: "provider-message-id", cause: acceptedWriteError, quarantineError: undefined });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(writes.filter(write => write.table === emailSends).map(write => write.patch.status)).toEqual(["sent", "failed"]);
    expect(ledger[0]).toMatchObject({ status: "failed", resendMessageId: "provider-message-id" });
    expect(ledger[0].failedReason).toMatch(/accepted by provider.*persistence uncertain; manual review required; do not resend/i);
    expect(campaigns[0].status).toBe("sending");
    expect(audit).toEqual([]);

    failAcceptedWrite = false; // Storage has recovered before the normal scheduler runs again.
    expect(await processCampaignQueue()).toEqual({ sent: 0, failed: 0, skipped: 0 });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(ledger[0]).toMatchObject({ status: "failed", resendMessageId: "provider-message-id" });
  });

  it("preserves typed acceptance, original failure and quarantine failure if both writes fail", async () => {
    campaigns = [campaign(7)]; ledger = [attempt(1, 7)];
    failAcceptedWrite = true; failQuarantineWrite = true;
    const outcome = processCampaignQueue();
    await expect(outcome).rejects.toBeInstanceOf(EmailAcceptedPersistenceError);
    await expect(outcome).rejects.toMatchObject({ sendId: 1, providerMessageId: "provider-message-id", cause: acceptedWriteError, quarantineError: quarantineWriteError });
    await expect(outcome).rejects.toThrow("manual review required; do not resend");
    expect(writes.filter(write => write.table === emailSends).map(write => write.patch.status)).toEqual(["sent", "failed"]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    // No durable quarantine is possible in a complete write outage.
    expect(ledger[0].status).toBe("queued");
    expect(audit).toEqual([]);
  });
});

describe("direct marketing provider acceptance", () => {
  it.each([{ data: null }, { data: {} }, { data: { id: "" } }, { data: { id: "   " } }])("requires nonempty provider ID for %j", async result => {
    mocks.send.mockResolvedValue(result);
    expect(await sendMarketingEmail(directParams)).toEqual({ sendId: 900, success: false, error: "Email provider did not return a message ID" });
    expect(ledger[0].status).toBe("failed");
    expect(audit.some(row => row.status === "sent")).toBe(false);
  });

  it("records the provider ID before reporting a successful attempt", async () => {
    expect(await sendMarketingEmail(directParams)).toEqual({ sendId: 900, success: true });
    expect(ledger[0]).toMatchObject({ status: "sent", resendMessageId: "provider-message-id" });
  });

  it("quarantines and propagates provider-accepted persistence failures, never reporting rejection", async () => {
    failAcceptedWrite = true;
    const outcome = sendMarketingEmail(directParams);
    await expect(outcome).rejects.toBeInstanceOf(EmailAcceptedPersistenceError);
    await expect(outcome).rejects.toMatchObject({ sendId: 900, providerMessageId: "provider-message-id", cause: acceptedWriteError, quarantineError: undefined });
    expect(writes.filter(write => write.table === emailSends).map(write => write.patch.status)).toEqual(["sent", "failed"]);
    expect(ledger[0]).toMatchObject({ status: "failed", resendMessageId: "provider-message-id" });
    expect(ledger[0].failedReason).toMatch(/accepted by provider.*persistence uncertain; manual review required; do not resend/i);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(audit).toEqual([]);
  });

  it("does not return success if the database disappears after provider acceptance", async () => {
    missingAfterAcceptance = true;
    const outcome = sendMarketingEmail(directParams);
    await expect(outcome).rejects.toBeInstanceOf(EmailAcceptedPersistenceError);
    await expect(outcome).rejects.toMatchObject({
      sendId: 900,
      providerMessageId: "provider-message-id",
      cause: expect.objectContaining({ message: "Email delivery persistence is unavailable" }),
      quarantineError: expect.objectContaining({ message: "Email delivery persistence is unavailable" }),
    });
    await expect(outcome).rejects.toThrow("Email accepted by provider (provider-message-id) but delivery persistence failed");
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(ledger[0].status).toBe("queued");
    expect(writes).toEqual([]);
    expect(audit).toEqual([]);
  });
});
