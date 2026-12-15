import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({ pool: vi.fn(), summaries: vi.fn(), send: vi.fn() }));
vi.mock("./db", () => ({ getRawDbPool: dependencies.pool }));
vi.mock("./crm-db", () => ({ getCampaignDeliverySummaries: dependencies.summaries }));
vi.mock("./email", () => ({ sendDirectEmail: dependencies.send }));
import { getCampaignFailureAlertStates, runCampaignFailureAlerts } from "./campaign-failure-alerts";

const PREFIX = "campaign-failure-alert-v1:";
const id = 42;
const target = { id: 7, email: "max@thejltgroup.co.uk", name: "Max", role: "super_admin", isActive: 1, openId: "human-7", loginMethod: "password" };
const counts = { total: 399, queued: 0, accepted: 0, delivered: 0, opened: 0, clicked: 0, failed: 399, bounced: 0, complained: 0, issues: 399, status: "failed", failureReasons: [{ reason: "Sender domain not verified", count: 399 }] };
const copy = <T>(value: T): T => structuredClone(value);
type Row = { datasetId: string; mode: string; ownerUserId: number; stateVersion: number; state: any };

/** Offline SQL contract fixture, not a mock of the alert store. Implements unique
 * PK upsert, transaction commit/rollback, locked reads and versioned CAS against
 * durable rows. Concurrent connections queue at BEGIN; provider calls assert no
 * SQL transaction remains open. This is not a MySQL/TiDB integration test.
 */
function fixture() {
  const f = {
    rows: new Map<string, Row>(),
    bells: new Map<number, any>(),
    users: [copy(target)] as any[],
    missingCampaigns: new Set<number>(),
    recent: [id], paused: false, time: Date.now(), nextBell: 1,
    subject: '<img src=x onerror="alert(1)"> Winter & summer',
    trace: [] as Array<{ sql: string; args: any[]; tx: boolean }>,
    active: 0,
    fail: undefined as ((sql: string) => boolean) | undefined,
    casFail: false, commitFail: false, commitAmbiguous: false,
  };
  let tail = Promise.resolve();
  async function execute(sql: string, args: any[] = [], tx = false): Promise<any[]> {
    f.trace.push({ sql, args: copy(args), tx });
    if (f.fail?.(sql)) throw new Error("Synthetic storage failure");
    if (sql.startsWith("SELECT s.campaignId")) return [f.recent.map(campaignId => ({ campaignId }))];
    if (sql.startsWith("SELECT datasetId FROM")) return [[...f.rows.values()].filter(r => r.state.emailState === "pending" && r.state.attempts === 1).map(r => ({ datasetId: r.datasetId }))];
    if (sql.startsWith("SELECT id,subject")) return [f.missingCampaigns.has(args[0]) ? [] : [{ id: args[0], subject: f.subject }]];
    if (sql.startsWith("SELECT ROUND")) return [[{ nowMs: f.time }]];
    if (sql.startsWith("SELECT value FROM")) return [[{ value: String(f.paused) }]];
    if (sql.startsWith("SELECT id,email")) {
      return [copy(f.users.filter(u => typeof u.email === "string" && u.email.trim().toLowerCase() === args[0]))];
    }
    if (sql.startsWith("SELECT datasetId,mode")) return [copy(args.flatMap(k => f.rows.has(k) ? [f.rows.get(k)!] : []))];
    if (sql.startsWith("INSERT INTO management_hq_datasets")) {
      if (!tx) throw new Error("Insert outside transaction");
      if (!f.rows.has(args[0])) f.rows.set(args[0], { datasetId: args[0], mode: "live", ownerUserId: 0, stateVersion: 1, state: JSON.parse(args[1]) });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith("UPDATE management_hq_datasets")) {
      if (!tx) throw new Error("CAS outside transaction");
      const r = f.rows.get(args[2]);
      if (f.casFail || !r || r.mode !== "live" || r.ownerUserId !== 0 || r.stateVersion !== args[3]) return [{ affectedRows: 0 }];
      f.rows.set(args[2], { ...r, stateVersion: args[0], state: JSON.parse(args[1]) });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith("INSERT INTO in_app_notifications")) {
      if (!tx) throw new Error("Bell outside transaction");
      const insertId = f.nextBell++;
      f.bells.set(insertId, { id: insertId, userId: args[0], message: args[1], linkUrl: args[2], isUrgent: true });
      return [{ affectedRows: 1, insertId }];
    }
    if (sql.startsWith("UPDATE in_app_notifications")) {
      const row = f.bells.get(args[1]);
      if (row?.userId !== args[2]) return [{ affectedRows: 0 }];
      row.message = args[0];
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }
  const pool = {
    execute: (sql: string, args?: any[]) => execute(sql, args),
    getConnection: async () => {
      let releaseLock: (() => void) | undefined;
      let beforeRows: Map<string, Row>;
      let beforeBells: Map<number, any>;
      let inTransaction = false;
      return {
        beginTransaction: async () => {
          const previous = tail;
          tail = new Promise<void>(resolve => { releaseLock = resolve; });
          await previous;
          beforeRows = copy(f.rows); beforeBells = copy(f.bells);
          inTransaction = true; f.active++;
        },
        execute: (sql: string, args?: any[]) => execute(sql, args, inTransaction),
        commit: async () => {
          if (f.commitFail) throw new Error("Synthetic commit failure");
          inTransaction = false; f.active--; releaseLock?.(); releaseLock = undefined;
          if (f.commitAmbiguous) throw new Error("Synthetic commit response lost");
        },
        rollback: async () => {
          if (inTransaction) {
            f.rows = beforeRows; f.bells = beforeBells;
            inTransaction = false; f.active--; releaseLock?.(); releaseLock = undefined;
          }
        },
        release: () => { if (inTransaction) throw new Error("Leaked transaction"); },
      };
    },
  };
  dependencies.pool.mockResolvedValue(pool);
  dependencies.summaries.mockImplementation(async (ids: number[]) => new Map(ids.map(id => [id, copy(counts)])));
  dependencies.send.mockImplementation(async () => {
    expect(f.active).toBe(0);
    return { success: true, providerMessageId: "synthetic-provider-accepted-1" };
  });
  return f;
}
let f: ReturnType<typeof fixture>;
function stored(campaignId = id) { return f.rows.get(PREFIX + campaignId)!.state; }
function bell() { return [...f.bells.values()][0]; }
beforeEach(() => { vi.resetAllMocks(); f = fixture(); });

describe("durable campaign failure incidents", () => {
  it("creates one urgent bell and one operational email for 399 failures, not 399 alerts", async () => {
    expect(await runCampaignFailureAlerts()).toEqual({ observed: 1, emailAttempts: 1 });
    expect(f.bells.size).toBe(1);
    expect(dependencies.send).toHaveBeenCalledTimes(1);
    const [payload, launch] = dependencies.send.mock.calls[0];
    expect(payload).toMatchObject({ toEmail: target.email, toName: "Max", auditUserId: target.id, triggerKey: "campaign_failure_alert", idempotencyKey: "campaign-failure-alert-v1/42" });
    expect(payload).not.toHaveProperty("userId"); // Never resolve CRM aliases.
    expect(launch()).toBe(true);
    expect(payload.html).toContain("399 failed");
    expect(payload.html).toContain("not final counts");
    expect(payload.html).toContain("Provider acceptance is not confirmed delivery");
    expect(payload.html).not.toContain("<img");
    expect(payload.html).toContain("&lt;img");
    expect(payload.html).toContain("Winter &amp; summer");
    expect(bell()).toMatchObject({ userId: target.id, isUrgent: true, linkUrl: "/crm/email-marketing" });
    expect(bell().message).toContain("399 failed");
    expect(bell().message).toContain("accepted by provider (not confirmed delivered)");
    expect(stored()).toMatchObject({ emailState: "accepted", attempts: 1, providerMessageId: "synthetic-provider-accepted-1" });
    const reads = f.trace.filter(t => t.sql.startsWith("SELECT"));
    expect(reads.map(t => t.sql).join("\n")).not.toMatch(/recipientEmail|recipientName|bodyHtml|SELECT \*/);
    expect(reads.some(t => t.sql.includes("INTERVAL 7 DAY") && t.sql.includes("LIMIT 200"))).toBe(true);
    expect(f.trace.find(t => t.sql.startsWith("INSERT INTO management"))?.sql).toContain("ON DUPLICATE KEY UPDATE datasetId = datasetId");
    expect(f.trace.filter(t => t.sql.startsWith("INSERT INTO in_app")).every(t => t.tx)).toBe(true);
    expect(f.trace.filter(t => t.sql.startsWith("UPDATE management")).every(t => t.tx && /stateVersion = \?$/.test(t.sql))).toBe(true);
    expect(f.trace.some(t => t.sql === "SELECT datasetId,mode,ownerUserId,stateVersion,state FROM management_hq_datasets WHERE datasetId = ? FOR UPDATE")).toBe(true);
  });

  it("deduplicates repeated invocations and restart-style reuse of durable state", async () => {
    await runCampaignFailureAlerts();
    const first = copy(stored());
    await runCampaignFailureAlerts();
    await runCampaignFailureAlerts();
    expect(dependencies.send).toHaveBeenCalledTimes(1);
    expect(f.bells.size).toBe(1);
    expect(stored()).toEqual(first);
  });

  it("serializes concurrent claims while the first provider request is still in flight", async () => {
    let finish!: (value: any) => void;
    let sending!: () => void;
    const started = new Promise<void>(resolve => { sending = resolve; });
    dependencies.send.mockImplementationOnce(() => { sending(); return new Promise(resolve => { finish = resolve; }); });
    const first = runCampaignFailureAlerts();
    await started;
    expect(stored()).toMatchObject({ emailState: "pending", attempts: 1 });
    await runCampaignFailureAlerts();
    expect(dependencies.send).toHaveBeenCalledTimes(1);
    expect(f.bells.size).toBe(1);
    finish({ success: true, providerMessageId: "concurrent-accepted" });
    await first;
    expect(stored().providerMessageId).toBe("concurrent-accepted");
  });

  it("creates one alert per campaign, not per failed/bounced/complained recipient", async () => {
    f.recent = [42, 42, 43];
    await runCampaignFailureAlerts();
    expect(f.bells.size).toBe(2);
    expect(dependencies.send).toHaveBeenCalledTimes(2);
    expect(new Set(dependencies.send.mock.calls.map(([payload]) => payload.idempotencyKey)).size).toBe(2);
  });

  it("records a missing campaign's incident without blocking the next valid campaign or duplicating either alert", async () => {
    f.recent = [42, 43];
    f.missingCampaigns.add(42);
    expect(await runCampaignFailureAlerts()).toEqual({ observed: 2, emailAttempts: 2 });
    expect(stored(42).subject).toBe("Campaign metadata unavailable");
    expect(stored(43).emailState).toBe("accepted");
    expect(f.bells.size).toBe(2);
    expect(dependencies.send).toHaveBeenCalledTimes(2);
    await runCampaignFailureAlerts();
    expect(dependencies.send).toHaveBeenCalledTimes(2);
  });

  it("records provider rejection as failed, preserves the urgent Portal warning and never automatically retries", async () => {
    dependencies.send.mockResolvedValue({ success: false, error: "Recipient rejected by provider" });
    await runCampaignFailureAlerts();
    await runCampaignFailureAlerts();
    expect(dependencies.send).toHaveBeenCalledTimes(1);
    expect(stored()).toMatchObject({ emailState: "failed", providerMessageId: null, acceptedAt: null });
    expect(bell().message).toContain("Alert email failed");
    expect(bell().message).toContain("Portal warning remains active");
  });

  it("records unavailable Resend as failed without SMTP, alternate providers, or fallback emails", async () => {
    dependencies.send.mockResolvedValue({ success: false, error: "RESEND_API_KEY is not configured" });
    await runCampaignFailureAlerts();
    expect(stored().emailState).toBe("failed");
    expect(stored().emailError).toContain("configuration");
    expect(f.bells.size).toBe(1);
    expect(dependencies.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["timeout", { success: false, error: "Network timeout after request accepted?" }],
    ["missing accepted ID", { success: true }],
    ["unknown transport failure", { success: false, error: "Email provider request failed" }],
    ["provider internal error", { success: false, error: "500 internal_server_error" }],
  ])("records %s as uncertain, never green/delivered and never blindly replays", async (_label, result) => {
    dependencies.send.mockResolvedValue(result);
    await runCampaignFailureAlerts();
    await runCampaignFailureAlerts();
    expect(stored()).toMatchObject({ emailState: "uncertain", providerMessageId: null, acceptedAt: null });
    expect(dependencies.send).toHaveBeenCalledTimes(1);
    expect(bell().message).toContain("Alert email uncertain");
  });

  it("records thrown/ambiguous send failures without pretending no message was sent", async () => {
    dependencies.send.mockRejectedValue(new Error("Synthetic interrupted request"));
    await runCampaignFailureAlerts();
    expect(stored().emailState).toBe("uncertain");
    expect(stored().emailError).toContain("no automatic resend");
  });

  it("expires abandoned claims durably after a restart, even beyond the provider idempotency window and recent scan", async () => {
    await runCampaignFailureAlerts();
    const s = stored();
    s.emailState = "pending"; s.providerMessageId = null; s.acceptedAt = null;
    f.time = s.leaseUntilMs + 2 * 86400000;
    f.recent = [];
    await runCampaignFailureAlerts();
    expect(stored().emailState).toBe("uncertain");
    expect(dependencies.send).toHaveBeenCalledTimes(1);
    expect(f.bells.size).toBe(1);
  });

  it("respects global pause for both channels, persists the warning and resumes only never-attempted alerts", async () => {
    f.paused = true;
    await runCampaignFailureAlerts();
    expect(dependencies.send).not.toHaveBeenCalled();
    expect(f.bells.size).toBe(0);
    expect(stored()).toMatchObject({ inAppCreated: false, emailState: "failed", attempts: 0 });
    expect(stored().emailError).toContain("paused");
    f.paused = false;
    await runCampaignFailureAlerts();
    await runCampaignFailureAlerts();
    expect(dependencies.send).toHaveBeenCalledTimes(1);
    expect(f.bells.size).toBe(1);
  });

  it.each([
    ["inactive", { isActive: 0 }], ["active string is not authority", { isActive: "1" }],
    ["ordinary admin", { role: "admin" }], ["agent", { role: "agent" }],
    ["bot openId", { openId: "agent_bot_7" }], ["service login", { loginMethod: "service" }],
    ["bot name", { name: "Automation Bot" }], ["unrelated admin", { email: "another@example.test" }],
    ["known read-only bot", { email: "1t0pbsh3@mail.grokbot.com" }],
    ["CRM alias only", { email: "elsewhere@example.test", crmEmail: target.email }],
  ])("denies %s without any fallback or correspondence inference", async (_label, patch) => {
    f.users = [{ ...target, ...patch }];
    await runCampaignFailureAlerts();
    expect(dependencies.send).not.toHaveBeenCalled();
    expect(f.bells.size).toBe(0);
    expect(stored()).toMatchObject({ inAppCreated: false, emailState: "failed", attempts: 0 });
    expect(stored().emailError).toContain("no fallback");
  });

  it("fails closed on multiple exact login matches rather than picking an admin", async () => {
    f.users.push({ ...target, id: 8 });
    await runCampaignFailureAlerts();
    expect(dependencies.send).not.toHaveBeenCalled();
    expect(f.bells.size).toBe(0);
  });

  it("resolves the exact existing active super admin, not a higher-role fallback or CRM alias", async () => {
    f.users = [{ ...target, email: " MAX@THEJLTGROUP.CO.UK ", crmEmail: "do-not-use@example.test" },
      { ...target, id: 8, email: "other-admin@example.test" }];
    await runCampaignFailureAlerts();
    expect(dependencies.send.mock.calls[0][0].toEmail).toBe(target.email);
    expect(dependencies.send.mock.calls[0][0]).not.toHaveProperty("userId");
  });

  it.each(["SELECT s.campaignId", "INSERT INTO management_hq_datasets", "SELECT datasetId,mode", "SELECT value", "SELECT id,email", "INSERT INTO in_app_notifications", "UPDATE management_hq_datasets"])("propagates storage failure at %s and rolls back bells/claims", async boundary => {
    f.fail = sql => sql.startsWith(boundary);
    await expect(runCampaignFailureAlerts()).rejects.toThrow("Synthetic storage failure");
    expect(dependencies.send).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
    expect(f.bells.size).toBe(0);
    expect(f.active).toBe(0);
  });

  it("fails closed on CAS loss and commit failure", async () => {
    f.casFail = true;
    await expect(runCampaignFailureAlerts()).rejects.toThrow("compare-and-swap");
    expect(f.bells.size).toBe(0);
    f.casFail = false; f.commitFail = true;
    await expect(runCampaignFailureAlerts()).rejects.toThrow("commit failure");
    expect(dependencies.send).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
    expect(f.bells.size).toBe(0);
  });

  it("does not swallow a storage failure after provider acceptance into a success result", async () => {
    dependencies.send.mockImplementation(async () => {
      f.fail = sql => sql.startsWith("UPDATE management_hq_datasets");
      return { success: true, providerMessageId: "accepted-before-store-outage" };
    });
    await expect(runCampaignFailureAlerts()).rejects.toThrow("Synthetic storage failure");
    expect(stored()).toMatchObject({ emailState: "pending", attempts: 1 });
    f.fail = undefined; f.time += 86400000;
    await runCampaignFailureAlerts();
    expect(stored().emailState).toBe("uncertain");
    expect(dependencies.send).toHaveBeenCalledTimes(1);
  });

  it("does not retry or modify agent campaign sends or any campaign recipient rows", async () => {
    await runCampaignFailureAlerts();
    const writes = f.trace.filter(t => /^(INSERT|UPDATE|DELETE|REPLACE|ALTER|CREATE)/.test(t.sql));
    expect(writes.every(t => /^(INSERT INTO|UPDATE) (management_hq_datasets|in_app_notifications)\b/.test(t.sql))).toBe(true);
    expect(writes.some(t => /email_sends|email_campaigns|queue/i.test(t.sql))).toBe(false);
    expect(dependencies.summaries).toHaveBeenCalledWith([42]);
  });

  it("redacts recipient PII and raw errors from aggregate alert snapshots and email", async () => {
    dependencies.summaries.mockResolvedValue(new Map([[id, { ...counts, failureReasons: [{ reason: 'rejected private.recipient@example.test <script>secret</script>', count: 399 }] }]]));
    dependencies.send.mockResolvedValue({ success: false, error: "rejected private.recipient@example.test https://provider.example/private?key=secret" });
    await runCampaignFailureAlerts();
    expect(JSON.stringify(stored())).not.toContain("private.recipient");
    expect(JSON.stringify(stored())).not.toContain("secret");
    expect(dependencies.send.mock.calls[0][0].html).not.toContain("private.recipient");
  });

  it.each([
    ["Campaign not found", "Portal campaign lookup failed before sending"],
    ["Personalization failed for recipient private@example.test", "Portal email personalization/rendering failed before sending"],
    ["Email accepted by provider but delivery persistence failed; manual review; do not resend", "Email accepted by provider but Portal recording failed; manual review required, do not resend"],
  ])("distinguishes local failure %s from provider rejection", async (reason, category) => {
    dependencies.summaries.mockResolvedValue(new Map([[id, { ...counts, failureReasons: [{ reason, count: 399 }] }]]));
    await runCampaignFailureAlerts();
    expect(stored().counts.failureReasons).toEqual([{ reason: category, count: 399 }]);
    expect(dependencies.send.mock.calls[0][0].html).toContain(category);
  });

  it("labels partial in-progress counts and freezes one first-observation snapshot", async () => {
    dependencies.summaries.mockResolvedValue(new Map([[id, { ...counts, queued: 390, accepted: 3, failed: 6, issues: 6, status: "sending" }]]));
    await runCampaignFailureAlerts();
    const html = dependencies.send.mock.calls[0][0].html;
    expect(html).toContain("390 queued; 3 provider-accepted");
    expect(html).toContain("6 failed");
    dependencies.summaries.mockResolvedValue(new Map([[id, counts]]));
    await runCampaignFailureAlerts();
    expect(stored().counts.failed).toBe(6);
    expect(dependencies.send).toHaveBeenCalledTimes(1);
  });

  it("does not launch email after an ambiguous commit, and restart does not duplicate the committed bell", async () => {
    f.commitAmbiguous = true;
    await expect(runCampaignFailureAlerts()).rejects.toThrow("commit response lost");
    expect(f.bells.size).toBe(1);
    expect(stored()).toMatchObject({ emailState: "pending", attempts: 1 });
    expect(dependencies.send).not.toHaveBeenCalled();
    f.commitAmbiguous = false; f.time += 86400000;
    await runCampaignFailureAlerts();
    expect(f.bells.size).toBe(1);
    expect(stored().emailState).toBe("uncertain");
    expect(dependencies.send).not.toHaveBeenCalled();
  });

  it("allows a late acceptance from the same owner to resolve an expired lease without resend", async () => {
    let finish!: (value: any) => void;
    let sending!: () => void;
    const started = new Promise<void>(resolve => { sending = resolve; });
    dependencies.send.mockImplementationOnce(() => { sending(); return new Promise(resolve => { finish = resolve; }); });
    const first = runCampaignFailureAlerts();
    await started;
    f.time = stored().leaseUntilMs + 1000;
    await runCampaignFailureAlerts();
    expect(stored().emailState).toBe("uncertain");
    finish({ success: true, providerMessageId: "late-accepted" });
    await first;
    expect(stored()).toMatchObject({ emailState: "accepted", providerMessageId: "late-accepted" });
    expect(dependencies.send).toHaveBeenCalledTimes(1);
    await runCampaignFailureAlerts();
    expect(stored().providerMessageId).toBe("late-accepted");
  });
});

describe("read-only admin alert state projection", () => {
  it("returns minimal accepted state without PII, provider IDs or writes", async () => {
    await runCampaignFailureAlerts();
    f.trace = [];
    const result = await getCampaignFailureAlertStates([42, 42, 100]);
    expect(result.get(42)).toEqual({ inAppCreated: true, emailState: "accepted", acceptedAt: expect.any(String) });
    expect(result.has(100)).toBe(false);
    expect(f.trace.every(t => t.sql.startsWith("SELECT") && !t.sql.includes("FOR UPDATE"))).toBe(true);
    expect(dependencies.send).toHaveBeenCalledTimes(1);
  });
  it("exposes expired pending as uncertain without mutating the persisted state", async () => {
    await runCampaignFailureAlerts();
    stored().emailState = "pending"; stored().providerMessageId = null; stored().acceptedAt = null;
    stored().leaseUntilMs = Date.now() - 1000;
    const result = await getCampaignFailureAlertStates([42]);
    expect(result.get(42)?.emailState).toBe("uncertain");
    expect(stored().emailState).toBe("pending");
  });
  it("rejects malformed persisted state, missing pool and invalid/unbounded IDs", async () => {
    await runCampaignFailureAlerts();
    stored().requestKey = "wrong-key";
    await expect(getCampaignFailureAlertStates([42])).rejects.toThrow("Invalid persisted");
    await expect(getCampaignFailureAlertStates([-1])).rejects.toThrow("Invalid campaign");
    await expect(getCampaignFailureAlertStates(Array(1001).fill(42))).rejects.toThrow("Invalid campaign");
    dependencies.pool.mockRejectedValue(new Error("Synthetic pool unavailable"));
    await expect(getCampaignFailureAlertStates([42])).rejects.toThrow("pool unavailable");
  });
  it("does not access storage or send anything for an empty read", async () => {
    expect(await getCampaignFailureAlertStates([])).toEqual(new Map());
    expect(dependencies.pool).not.toHaveBeenCalled();
    expect(dependencies.send).not.toHaveBeenCalled();
  });
});
