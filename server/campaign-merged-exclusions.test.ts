import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableColumns, getTableName } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql-proxy";
import { emailCampaigns, emailSends } from "../drizzle/schema";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(), archivedIds: vi.fn(), mergeTarget: vi.fn(), signupLinked: vi.fn(),
  provider: vi.fn(), send: vi.fn(), resolve: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./_core/env", () => ({ ENV: { resendApiKey: "offline-only-fake-key" } }));
vi.mock("resend", () => ({ Resend: mocks.provider }));
vi.mock("./imap", () => ({ encryptPassword: vi.fn(), decryptPassword: vi.fn() }));
vi.mock("./recruitment-db", () => ({
  encodeApplicationToken: vi.fn(), extractApplicationToken: vi.fn(),
  getRecruitmentProspectById: vi.fn(), updateRecruitmentProspect: vi.fn(),
}));
vi.mock("./recruitment-signup-link-integration", () => ({ isRecruitmentSignupLinked: mocks.signupLinked }));
vi.mock("./agent-correspondence", () => ({ resolveAgentCorrespondence: mocks.resolve }));
vi.mock("./agent-merge-identity", () => ({
  getArchivedAgentMergeIds: mocks.archivedIds, getAgentMergeTarget: mocks.mergeTarget,
}));

// These are the actual production functions, not replacements or SQL equivalents.
import { getCampaignDeliverySummaries } from "./crm-db";
import { processCampaignQueue } from "./resend-email";

type Campaign = Partial<typeof emailCampaigns.$inferSelect> & { id: number };
type Attempt = Partial<typeof emailSends.$inferSelect> & { id: number };
type RecordedQuery = { sql: string; params: unknown[]; rows: unknown[][] };
let campaigns: Campaign[];
let attempts: Attempt[];
let queries: RecordedQuery[];
let writes: RecordedQuery[];
let stopAfterQueue: boolean;
let corruptAggregate: ((rows: unknown[][]) => void) | undefined;
const stopBeforeDispatch = new Error("Intentional DB-boundary stop after executing queue SQL");
const archived = [60231, 30271107];
const stamp = new Date("2026-12-22T12:00:00.000Z");

// The proxy driver uses MySqlDialect to compile full production SELECTs (fields,
// predicates, correlated EXISTS, GROUP BY, and LIMIT). Python executes those exact
// SQL strings with their bound parameters; no predicates/projections are rewritten.
// SQLite tests shared NULL/IN/EXISTS semantics, not a real MySQL server, collation,
// concurrency, migration behavior, or the actual identity store/provider.
const sqliteSelect = String.raw`
import json, sqlite3, sys
payload = json.load(sys.stdin)
connection = sqlite3.connect(":memory:")
def quote(value):
    return '"' + value.replace('"', '""') + '"'
for table in payload["tables"]:
    columns = table["columns"]
    connection.execute("CREATE TABLE " + quote(table["name"]) + " (" +
        ", ".join(quote(c["name"]) + " " + c["affinity"] for c in columns) + ")")
    if table["rows"]:
        connection.executemany("INSERT INTO " + quote(table["name"]) + " VALUES (" +
            ", ".join("?" for c in columns) + ")", table["rows"])
# Read-only after fixture setup, including if production unexpectedly issues SQL writes.
connection.execute("PRAGMA query_only = ON")
rows = connection.execute(payload["sql"], payload["params"]).fetchall()
print(json.dumps(rows))
`;

function fixtureTable(table: typeof emailCampaigns | typeof emailSends, rows: Campaign[] | Attempt[]) {
  const columns = Object.values(getTableColumns(table));
  return {
    name: getTableName(table),
    columns: columns.map(column => ({
      name: column.name,
      affinity: column.dataType === "number" ? "INTEGER" : "TEXT",
    })),
    rows: rows.map(row => columns.map(column => {
      const value = (row as Record<string, unknown>)[column.name] ?? null;
      return value instanceof Date ? value.toISOString().slice(0, 19).replace("T", " ") : value;
    })),
  };
}

function executeSelect(sql: string, params: unknown[]): unknown[][] {
  return JSON.parse(execFileSync("/usr/bin/python3", ["-I", "-c", sqliteSelect], {
    input: JSON.stringify({
      tables: [fixtureTable(emailCampaigns, campaigns), fixtureTable(emailSends, attempts)],
      sql, params,
    }),
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    timeout: 10_000,
  }));
}

function campaign(id: number, audienceType: "agent" | "prospect" = "agent"): Campaign {
  return { id, audienceType, status: "sent", name: `Campaign ${id}`, subject: "Offline fixture", bodyHtml: "<p>Do not send</p>" };
}
function attempt(id: number, campaignId: number, patch: Partial<Attempt> = {}): Attempt {
  return {
    id, campaignId, dripStepId: null, recipientType: "agent", recipientId: archived[0],
    recipientEmail: `recipient${id}@example.test`, recipientName: "Offline fixture",
    subject: "Offline fixture", status: "queued", resendMessageId: null,
    sentAt: null, deliveredAt: null, openedAt: null, clickedAt: null, bouncedAt: null,
    failedReason: null, ...patch,
  };
}
function queueQuery(): RecordedQuery {
  const query = queries.find(query => query.sql.startsWith("select") && query.sql.includes("from `email_sends`") && !query.sql.includes("count(*)"));
  expect(query, "The real worker must execute its queue SELECT").toBeDefined();
  return query!;
}
function selectedQueueIds(): unknown[] {
  // Full Drizzle SELECT ordering follows schema columns: id is the first column.
  return queueQuery().rows.map(row => row[0]);
}
function snapshot() {
  return {
    fixtures: structuredClone({ campaigns, attempts }),
    campaignRows: executeSelect("select * from email_campaigns order by id", []),
    attemptRows: executeSelect("select * from email_sends order by id", []),
  };
}
function expectUnchanged(before: ReturnType<typeof snapshot>) {
  expect(snapshot()).toEqual(before);
  expect(writes).toEqual([]);
}

beforeEach(() => {
  vi.resetAllMocks();
  campaigns = []; attempts = []; queries = []; writes = [];
  stopAfterQueue = false; corruptAggregate = undefined;
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden"); }));
  mocks.archivedIds.mockResolvedValue([...archived]);
  mocks.mergeTarget.mockResolvedValue(90000001);
  mocks.signupLinked.mockResolvedValue(true);
  mocks.resolve.mockImplementation(() => { throw new Error("Unexpected correspondence resolution"); });
  mocks.send.mockImplementation(() => { throw new Error("Unexpected provider send"); });
  mocks.provider.mockImplementation(function () {
    throw new Error("Unexpected provider construction");
  });
  // Only the DB transport boundary is replaced. Query building and result mapping
  // remain the real MySQL Drizzle driver, including aggregate numeric projections.
  const db = drizzle(async (sql, params, method) => {
    const query: RecordedQuery = { sql, params: [...params], rows: [] };
    if (method !== "all" || !/^select\b/i.test(sql)) {
      writes.push(query);
      throw new Error(`Unexpected database write: ${sql}`);
    }
    if (stopAfterQueue && queries.length > 0) throw stopBeforeDispatch;
    queries.push(query);
    query.rows = executeSelect(sql, params);
    if (sql.includes("count(*)") && corruptAggregate) corruptAggregate(query.rows);
    return { rows: query.rows };
  });
  mocks.getDb.mockResolvedValue(db);
});

afterEach(() => {
  expect(mocks.provider).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
  vi.unstubAllGlobals();
});

describe("merged campaign exclusions using actual production MySqlDialect SQL on SQLite", () => {
  it.each([150062, 150063])("reads 399 actual rows for campaign %i: 397 accepted and two archived queued attempts, without writes", async id => {
    campaigns = [campaign(id)];
    attempts = [
      ...Array.from({ length: 397 }, (_, index) => attempt(index + 1, id, {
        status: "sent", recipientId: index + 100000, resendMessageId: `accepted-${id}-${index}`, sentAt: stamp,
      })),
      ...archived.map(identity => attempt(identity, id, { recipientId: identity })),
    ];
    const before = snapshot();
    expect(before.attemptRows).toHaveLength(399);
    expect((await getCampaignDeliverySummaries([id])).get(id)).toMatchObject({
      total: 399, accepted: 397, queued: 0, excluded: 2, delivered: 0,
      issues: 0, failureReasons: [], status: "complete",
    });
    const aggregate = queries.find(query => query.sql.includes("count(*)"))!;
    expect(aggregate.sql).toContain("sum(case when");
    expect(aggregate.sql).toContain("group by");
    expect(aggregate.params).toContain(id);
    expect(aggregate.params).toEqual(expect.arrayContaining(archived));
    expect(await processCampaignQueue(1)).toEqual({ sent: 0, failed: 0, skipped: 0 });
    expect(selectedQueueIds()).toEqual([]);
    expect(mocks.archivedIds).toHaveBeenCalledTimes(2);
    expect(mocks.mergeTarget).not.toHaveBeenCalled();
    expectUnchanged(before);
  });

  it("returns both 399-row campaigns in one operation, binding distinct campaign IDs independently", async () => {
    campaigns = [campaign(150062), campaign(150063)];
    attempts = campaigns.flatMap((row, campaignIndex) => [
      ...Array.from({ length: 397 }, (_, index) => attempt(campaignIndex * 1000 + index + 1, row.id, {
        status: "sent", recipientId: index + 100000, resendMessageId: `accepted-${row.id}-${index}`, sentAt: stamp,
      })),
      ...archived.map((identity, index) => attempt(campaignIndex * 1000 + index + 398, row.id, { recipientId: identity })),
    ]);
    const before = snapshot();
    const summaries = await getCampaignDeliverySummaries([150062, 150063, 150062]);
    expect([...summaries.keys()]).toEqual([150062, 150063]);
    for (const id of [150062, 150063]) {
      expect(summaries.get(id)).toMatchObject({ total: 399, accepted: 397, queued: 0, excluded: 2, status: "complete" });
    }
    expect(queries[0].params).toEqual([150062, 150063]);
    expect(queries[0].sql).toContain("in (?, ?)");
    expect(queries).toHaveLength(2);
    expect(mocks.archivedIds).toHaveBeenCalledTimes(1);
    expectUnchanged(before);
  });

  it("never excludes or rewrites archived sent/delivered/opened/clicked/bounced/complained/failed evidence", async () => {
    for (const status of ["sent", "delivered", "opened", "clicked", "bounced", "complained", "failed"] as const) {
      queries = [];
      campaigns = [campaign(7)];
      attempts = [attempt(10, 7, {
        status, resendMessageId: `provider-${status}`, sentAt: stamp,
        deliveredAt: stamp, openedAt: stamp, clickedAt: stamp, bouncedAt: stamp,
        failedReason: `Original ${status} evidence`,
      })];
      const before = snapshot();
      const summary = (await getCampaignDeliverySummaries([7])).get(7)!;
      expect(summary).toMatchObject({ total: 1, accepted: 1, queued: 0 });
      expect(summary.excluded ?? 0).toBe(0);
      if (status === "failed" || status === "bounced" || status === "complained") {
        expect(summary).toMatchObject({ issues: 1, [status]: 1, failureReasons: [{ reason: `Original ${status} evidence`, count: 1 }] });
      } else {
        expect(summary.status).toBe("complete");
      }
      expect(await processCampaignQueue()).toEqual({ sent: 0, failed: 0, skipped: 0 });
      expect(selectedQueueIds()).toEqual([]);
      expectUnchanged(before);
    }
  });

  it("retains queued archive provider/timestamp/reason evidence in summary truth without rewriting rows", async () => {
    const evidenceFixtures = [
    { label: "nonblank provider ID", patch: { resendMessageId: "  provider-evidence  " }, accepted: 1 },
    { label: "sent timestamp", patch: { sentAt: stamp }, accepted: 0 },
    { label: "delivered timestamp", patch: { deliveredAt: stamp }, accepted: 0 },
    { label: "opened timestamp", patch: { openedAt: stamp }, accepted: 0 },
    { label: "clicked timestamp", patch: { clickedAt: stamp }, accepted: 0 },
    { label: "bounced timestamp", patch: { bouncedAt: stamp }, accepted: 0 },
    { label: "nonblank failedReason metadata", patch: { failedReason: "  Provider acceptance uncertain; manual review; do not resend  " }, accepted: 0 },
    ];
    for (const { label, patch, accepted } of evidenceFixtures) {
      queries = [];
      campaigns = [campaign(7)];
      attempts = [attempt(10, 7, patch)];
      const before = snapshot();
      const summary = (await getCampaignDeliverySummaries([7])).get(7)!;
      expect(summary, label).toMatchObject({ total: 1, queued: 1, accepted, status: "queued" });
      expect(summary.excluded ?? 0, label).toBe(0);
      expect(await processCampaignQueue()).toEqual({ sent: 0, failed: 0, skipped: 0 });
      expect(selectedQueueIds()).toEqual([]);
      expectUnchanged(before);
    }
  });

  it("allows only blank provider/reason metadata to count as a pure queued exclusion", async () => {
    campaigns = [campaign(7)];
    attempts = [attempt(10, 7, { resendMessageId: "   ", failedReason: "   " })];
    const before = snapshot();
    expect((await getCampaignDeliverySummaries([7])).get(7)).toMatchObject({
      total: 1, accepted: 0, queued: 0, excluded: 1, status: "complete",
    });
    expectUnchanged(before);
  });

  it.each([
    { audience: "prospect", recipient: "prospect", excluded: false },
    { audience: "prospect", recipient: "agent", excluded: true },
    { audience: "agent", recipient: "prospect", excluded: true },
    { audience: "agent", recipient: "agent", excluded: true },
  ] as const)("uses original audience/type guard for $audience campaign / $recipient recipient, including numeric collisions", async ({ audience, recipient, excluded }) => {
    campaigns = [campaign(7, audience)];
    attempts = [attempt(10, 7, { recipientType: recipient })];
    const before = snapshot();
    const summary = (await getCampaignDeliverySummaries([7])).get(7)!;
    expect(summary).toMatchObject({ total: 1, accepted: 0, queued: excluded ? 0 : 1, status: excluded ? "complete" : "queued" });
    expect(summary.excluded ?? 0).toBe(excluded ? 1 : 0);
    expect(await processCampaignQueue(1)).toEqual({ sent: 0, failed: 0, skipped: excluded ? 0 : 1 });
    expect(selectedQueueIds()).toEqual(excluded ? [] : [10]);
    // A true prospect's identical numeric ID is not an agent-identity lookup.
    expect(mocks.mergeTarget).not.toHaveBeenCalled();
    if (!excluded) expect(mocks.signupLinked).toHaveBeenCalledWith(archived[0]);
    expectUnchanged(before);
  });

  it("filters archive rows BEFORE LIMIT so eligible prospect collisions are actually returned and per-row guarded", async () => {
    campaigns = [campaign(7, "prospect")];
    attempts = [
      ...Array.from({ length: 6 }, (_, index) => attempt(index + 1, 7)),
      attempt(90, 7, { campaignId: null, recipientType: "prospect" }),
      attempt(91, 7, { dripStepId: 12, recipientType: "prospect" }),
      attempt(101, 7, { recipientType: "prospect", recipientId: archived[0] }),
      attempt(102, 7, { recipientType: "prospect", recipientId: archived[1] }),
      attempt(103, 7, { recipientType: "prospect", recipientId: 12345 }),
    ];
    const before = snapshot();
    expect(await processCampaignQueue(2)).toEqual({ sent: 0, failed: 0, skipped: 2 });
    expect(selectedQueueIds()).toEqual([101, 102]);
    const query = queueQuery();
    expect(query.sql).toContain("exists (select 1");
    expect(query.sql).toContain("archive_campaign.audienceType = 'agent'");
    expect(query.sql.indexOf("not (")).toBeLessThan(query.sql.lastIndexOf("limit"));
    expect(query.params.at(-1)).toBe(2);
    expect(mocks.signupLinked.mock.calls).toEqual([[archived[0]], [archived[1]]]);
    expect(mocks.mergeTarget).not.toHaveBeenCalled();
    expectUnchanged(before);
  });

  it("keeps NULL recipientId normal-queue eligible under SQL three-valued logic", async () => {
    campaigns = [campaign(7)];
    attempts = [attempt(1, 7), attempt(2, 7, { recipientId: null }), attempt(3, 7)];
    const before = snapshot();
    // NULL has no identity guard. Stop at the next DB boundary after executing
    // the actual queue SQL, rather than sending or mocking the worker itself.
    stopAfterQueue = true;
    await expect(processCampaignQueue(1)).rejects.toMatchObject({ cause: stopBeforeDispatch });
    expect(selectedQueueIds()).toEqual([2]);
    expect(queueQuery().sql).toContain("`email_sends`.`recipientId` is not null");
    expect(mocks.mergeTarget).not.toHaveBeenCalled();
    expect(mocks.resolve).not.toHaveBeenCalled();
    expectUnchanged(before);
  });

  it("an empty archive snapshot does not remove queued rows; the existing per-row archive guard still skips them", async () => {
    campaigns = [campaign(7)];
    attempts = [attempt(10, 7)];
    mocks.archivedIds.mockResolvedValue([]);
    const before = snapshot();
    expect((await getCampaignDeliverySummaries([7])).get(7)).toMatchObject({ total: 1, queued: 1, accepted: 0 });
    expect(await processCampaignQueue(1)).toEqual({ sent: 0, failed: 0, skipped: 1 });
    expect(selectedQueueIds()).toEqual([10]);
    expect(queueQuery().sql).not.toContain("archive_campaign");
    expect(mocks.mergeTarget).toHaveBeenCalledWith(archived[0]);
    expectUnchanged(before);
  });

  it("exact retries bind only the requested IDs and preserve archived status/provider/timestamp/reason safeguards", async () => {
    campaigns = [campaign(7)];
    const statuses = ["queued", "sent", "delivered", "opened", "clicked", "bounced", "complained", "failed"] as const;
    attempts = statuses.map((status, index) => attempt(index + 1, 7, {
      status, recipientType: index % 2 ? "prospect" : "agent",
      resendMessageId: `original-provider-${status}`, sentAt: stamp,
      deliveredAt: stamp, openedAt: stamp, clickedAt: stamp, bouncedAt: stamp,
      failedReason: `Original ${status} metadata`,
    }));
    attempts.push(attempt(99, 7), attempt(100, 7, { status: "failed" }));
    const requested = [8, 2, 5, 1, 7, 3, 6, 4];
    const before = snapshot();
    expect(await processCampaignQueue(50, requested)).toEqual({ sent: 0, failed: 0, skipped: requested.length });
    expect(selectedQueueIds()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(queueQuery().params).toEqual([...requested, 50]);
    expect(queueQuery().sql).toContain("`email_sends`.`id` in (?, ?, ?, ?, ?, ?, ?, ?)");
    expect(queueQuery().sql).not.toContain("archive_campaign");
    expect(queueQuery().sql).not.toContain("= 'queued'");
    expect(mocks.archivedIds).not.toHaveBeenCalled();
    expect(mocks.mergeTarget).toHaveBeenCalledTimes(requested.length);
    expectUnchanged(before);
  });

  it("an empty explicit-retry array retains normal scheduler filtering", async () => {
    campaigns = [campaign(7)]; attempts = [attempt(10, 7)];
    const before = snapshot();
    expect(await processCampaignQueue(1, [])).toEqual({ sent: 0, failed: 0, skipped: 0 });
    expect(selectedQueueIds()).toEqual([]);
    expect(queueQuery().sql).toContain("= 'queued'");
    expect(queueQuery().sql).toContain("archive_campaign");
    expectUnchanged(before);
  });

  it("fails honestly on archive snapshot read errors before either operation executes SQL", async () => {
    const error = new Error("Archive identity snapshot permission denied");
    mocks.archivedIds.mockRejectedValue(error);
    await expect(getCampaignDeliverySummaries([7])).rejects.toBe(error);
    await expect(processCampaignQueue()).rejects.toBe(error);
    expect(queries).toEqual([]);
  });

  it("rejects malformed archive snapshot IDs instead of false completion", async () => {
    for (const identity of [0, -1, 1.5, Number.NaN]) {
      mocks.archivedIds.mockResolvedValue([identity]);
      await expect(getCampaignDeliverySummaries([7])).rejects.toThrow("Invalid archived agent identity");
      expect(queries).toEqual([]);
    }
  });

  it("rejects malformed exclusion metadata at the DB result boundary after executing real aggregate SQL", async () => {
    campaigns = [campaign(7)]; attempts = [attempt(10, 7)];
    corruptAggregate = rows => { rows[0][5] = 2; }; // Production projection: excludedCount.
    await expect(getCampaignDeliverySummaries([7])).rejects.toThrow("Invalid campaign delivery excluded count");
    expect(queries).toHaveLength(2);
    expect(queries[1].sql).toContain("sum(case when");
  });
});
