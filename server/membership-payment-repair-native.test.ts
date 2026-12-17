import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { SQL } from "drizzle-orm";
import {
  getTableConfig,
  MySqlDialect,
  type AnyMySqlTable,
} from "drizzle-orm/mysql-core";
import { readFile } from "node:fs/promises";
import * as schema from "../drizzle/schema";
const external = vi.hoisted(() => ({
  db: vi.fn(),
  pool: vi.fn(),
  send: vi.fn(),
  support: vi.fn(),
}));
vi.mock("./db", () => ({
  getDb: external.db,
  getRawDbPool: external.pool,
  areNotificationsPaused: vi.fn(async () => true),
}));
vi.mock("./email", () => ({
  sendDirectEmail: external.send,
  sendSupportEmail: external.support,
}));
import { processMembershipPaymentAccount } from "./membership-payment-service";
import { runMembershipPaymentWorkerWatchdog } from "./membership-payment-worker-watchdog";
import {
  enrichMembershipProviderEvent,
  receiveMembershipProviderEvent,
} from "./membership-payment-sync";

const enabled = process.env.MEMBERSHIP_REPAIR_ISOLATED_SQL_TEST === "1";
const tableNames = [
  "users",
  "agentCrmProfiles",
  "membershipPaymentControl",
  "membershipPaymentAccounts",
  "membershipPaymentInbox",
  "membershipPaymentObligations",
  "membershipPaymentFees",
  "membershipPaymentOutbox",
  "membershipPaymentSettlements",
  "systemSettings",
  "agentStatusEvents",
  "gcPaymentFailures",
  "managementHqDatasets",
  "inAppNotifications",
  "gcSubscriptions",
  "gcMandates",
  "gcPaymentEvents",
  "agentRecordMerges",
] as const;
const quote = (value: string) => "`" + value.replaceAll("`", "``") + "`";
function createTable(table: AnyMySqlTable): string {
  const config = getTableConfig(table);
  const dialect = new MySqlDialect();
  const columns = config.columns.map(column => {
    let text = `${quote(column.name)} ${column.getSQLType()}`;
    if (column.notNull) text += " NOT NULL";
    if ((column as any).autoIncrement) text += " AUTO_INCREMENT";
    if (column.primary) text += " PRIMARY KEY";
    if (column.isUnique) text += " UNIQUE";
    if (column.default !== undefined && !(column as any).autoIncrement) {
      const value = column.default;
      if (value instanceof SQL) {
        const precision = column
          .getSQLType()
          .match(/^timestamp\((\d+)\)$/i)?.[1];
        const expression = dialect.sqlToQuery(value).sql;
        text +=
          " DEFAULT " +
          (precision
            ? expression.replace(
                /^(?:current_timestamp(?:\(\))?|\(now\(\)\))$/i,
                `CURRENT_TIMESTAMP(${precision})`
              )
            : expression);
      } else if (typeof value === "boolean")
        text += " DEFAULT " + Number(value);
      else if (typeof value === "number") text += " DEFAULT " + value;
      else if (typeof value === "string")
        text += " DEFAULT '" + value.replaceAll("'", "''") + "'";
      else
        throw new Error(
          "Unsupported fixture default: " + config.name + "." + column.name
        );
    }
    return text;
  });
  for (const key of config.primaryKeys)
    columns.push(
      `PRIMARY KEY (${key.columns.map(c => quote(c.name)).join(",")})`
    );
  for (const unique of config.uniqueConstraints)
    columns.push(
      `UNIQUE (${unique.columns.map(c => quote(c.name)).join(",")})`
    );
  for (const index of config.indexes) {
    const names = index.config.columns.map(c => (c as any).name);
    if (!names.every(name => typeof name === "string"))
      throw new Error("Unsupported fixture index");
    columns.push(
      `${index.config.unique ? "UNIQUE " : ""}KEY ${quote(index.config.name)} (${names.map(quote).join(",")})`
    );
  }
  return `CREATE TABLE ${quote(config.name)} (${columns.join(",")})`;
}

describe.runIf(enabled)("actual empty-loopback membership repair SQL", () => {
  let pool: mysql.Pool;
  let current: Date;
  async function rows(statement: string, parameters: any[] = []) {
    const [value] = await pool.execute(statement, parameters);
    return value as any[];
  }
  async function member(
    userId: number,
    profile = true,
    reason: string | null = null
  ) {
    await pool.execute(
      "INSERT INTO users (id,openId,name,email,role,isActive,portalStatus,suspensionReason) VALUES (?,?,?,?, 'agent',1,'active',?)",
      [
        userId,
        `fictional-${userId}`,
        `Fictional agent ${userId}`,
        `agent${userId}@example.test`,
        reason,
      ]
    );
    if (profile)
      await pool.execute(
        "INSERT INTO agent_crm_profiles (userId,agentStatus,paymentExempt,suspensionReason) VALUES (?,'active',0,NULL)",
        [userId]
      );
  }
  async function failures(userId: number, historical = false) {
    for (let n = 1; n <= 3; n++) {
      const at = new Date(
        current.getTime() -
          (historical ? 3 * 60 * 60_000 : 30 * 60_000) +
          n * 1000
      );
      await pool.execute(
        "INSERT INTO membership_payment_inbox (eventId,userId,paymentId,subscriptionId,action,occurredAt,amountPence,currency,status,source,rawPayload) VALUES (?,?,?,?, 'failed',?,8700,'GBP',?,'webhook',?)",
        [
          `EV-fixture-${userId}-${n}`,
          userId,
          `PM-fixture-${userId}`,
          `SB-fixture-${userId}`,
          at,
          historical ? "processed" : "pending",
          JSON.stringify({
            resource_type: "payments",
            action: "failed",
            links: { payment: `PM-fixture-${userId}` },
          }),
        ]
      );
    }
  }
  async function decision(userId: number) {
    const records = await rows(
      "SELECT state FROM management_hq_datasets WHERE datasetId = ?",
      [`membership-enforcement-decision-v1:${userId}`]
    );
    const value = records[0]?.state;
    return typeof value === "string" ? JSON.parse(value) : value;
  }
  beforeAll(async () => {
    expect(process.env.MANUS_WEBDEV_TEST_ACTIVE).toBe("1");
    expect(process.env.NODE_ENV).toBe("test");
    const url = new URL(process.env.DATABASE_URL!);
    expect(["127.0.0.1", "localhost", "[::1]"]).toContain(url.hostname);
    expect(url.pathname).toBe("/membership_payment_repair_fixture");
    for (const key of [
      "GOCARDLESS_ACCESS_TOKEN",
      "RESEND_API_KEY",
      "OPENAI_API_KEY",
      "DATABASE_READ_URL",
      "REDIS_URL",
      "REDIS_REST_URL",
      "SMTP_PASS",
    ])
      expect(process.env[key]).toBeUndefined();
    pool = mysql.createPool({
      uri: url.toString(),
      connectionLimit: 8,
      multipleStatements: false,
    });
    expect(await rows("SHOW TABLES")).toEqual([]);
    for (const name of tableNames) await pool.query(createTable(schema[name]));
    external.db.mockResolvedValue(drizzle(pool));
    external.pool.mockResolvedValue(pool);
    console.log(
      "Native fixture: empty loopback schema generated from current source; no live schema/data/keys or provider requests."
    );
  }, 30_000);
  afterAll(async () => {
    if (pool) await pool.end();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  beforeEach(async () => {
    for (const name of tableNames)
      await pool.query(
        `TRUNCATE TABLE ${quote(getTableConfig(schema[name]).name)}`
      );
    external.send.mockReset();
    external.support.mockReset();
    external.send.mockResolvedValue({
      success: true,
      providerMessageId: "fictional-provider-acceptance",
    });
    current = new Date();
    await pool.execute(
      "INSERT INTO membership_payment_control (id,enabled,activatedAt) VALUES (1,1,?)",
      [new Date(current.getTime() - 2 * 60 * 60_000)]
    );
    await pool.execute(
      "INSERT INTO users (id,openId,name,email,role,isActive,portalStatus,loginMethod) VALUES (47,'jlt-superadmin-max','Max Kelly','max@thejltgroup.co.uk','super_admin',1,'active','password')"
    );
  });
  it("applies one atomic suspension, decision and status audit under concurrent processing", async () => {
    await member(10);
    await failures(10);
    await Promise.all([
      processMembershipPaymentAccount(10),
      processMembershipPaymentAccount(10),
    ]);
    expect(
      await rows(
        "SELECT isActive,portalStatus,suspensionReason FROM users WHERE id=10"
      )
    ).toEqual([
      {
        isActive: 0,
        portalStatus: "suspended",
        suspensionReason: "non_payment",
      },
    ]);
    expect(
      await rows(
        "SELECT agentStatus,suspensionReason FROM agent_crm_profiles WHERE userId=10"
      )
    ).toEqual([{ agentStatus: "suspended", suspensionReason: "non_payment" }]);
    expect(
      await rows("SELECT * FROM agent_status_events WHERE userId=10")
    ).toHaveLength(1);
    expect(await decision(10)).toMatchObject({
      schemaVersion: 1,
      userId: 10,
      status: "applied",
      failedAttempts: 3,
      outstandingCount: 1,
    });
    expect(
      await rows(
        "SELECT * FROM membership_payment_inbox WHERE userId=10 AND status='processed'"
      )
    ).toHaveLength(3);
    expect(external.send).not.toHaveBeenCalled();
    expect(external.support).not.toHaveBeenCalled();
  });
  it("retains a real applied decision through rules pause and resume without resuspension or duplicate notices", async () => {
    await member(15);
    await failures(15);
    await processMembershipPaymentAccount(15);
    const applied = await decision(15);
    const actualUser = await rows(
      "SELECT isActive,portalStatus,suspensionReason,suspendedAt FROM users WHERE id=15"
    );
    const actualCrm = await rows(
      "SELECT agentStatus,suspensionReason,suspendedAt FROM agent_crm_profiles WHERE userId=15"
    );
    const outbox = await rows(
      "SELECT * FROM membership_payment_outbox WHERE userId=15 ORDER BY id"
    );
    for (const enabled of [0, 0, 1, 1]) {
      await pool.execute(
        "UPDATE membership_payment_control SET enabled=? WHERE id=1",
        [enabled]
      );
      expect(await processMembershipPaymentAccount(15)).toMatchObject({
        suspended: false,
        failedAttempts: 3,
        outstandingCount: 1,
      });
      expect(await decision(15)).toMatchObject({
        status: "applied",
        reasonCode: "suspended_non_payment",
        triggerEventId: applied.triggerEventId,
      });
      expect(
        await rows(
          "SELECT isActive,portalStatus,suspensionReason,suspendedAt FROM users WHERE id=15"
        )
      ).toEqual(actualUser);
      expect(
        await rows(
          "SELECT agentStatus,suspensionReason,suspendedAt FROM agent_crm_profiles WHERE userId=15"
        )
      ).toEqual(actualCrm);
      expect(
        await rows(
          "SELECT * FROM membership_payment_outbox WHERE userId=15 ORDER BY id"
        )
      ).toEqual(outbox);
      expect(
        await rows("SELECT * FROM agent_status_events WHERE userId=15")
      ).toHaveLength(1);
    }
    expect(external.send).not.toHaveBeenCalled();
    expect(external.support).not.toHaveBeenCalled();
  });
  it("reconsiders a persisted live deferred trigger after CRM repair without a fourth failure", async () => {
    await member(11, false);
    await failures(11);
    await processMembershipPaymentAccount(11);
    expect(await decision(11)).toMatchObject({ status: "deferred" });
    expect(
      await rows("SELECT * FROM membership_payment_inbox WHERE userId=11")
    ).toHaveLength(3);
    await pool.query(
      "INSERT INTO agent_crm_profiles (userId,agentStatus,paymentExempt,suspensionReason) VALUES (11,'active',0,NULL)"
    );
    await processMembershipPaymentAccount(11);
    expect(await decision(11)).toMatchObject({ status: "applied" });
    expect(await rows("SELECT portalStatus FROM users WHERE id=11")).toEqual([
      { portalStatus: "suspended" },
    ]);
    expect(
      await rows("SELECT * FROM agent_status_events WHERE userId=11")
    ).toHaveLength(1);
  });
  it("does not clear a blank reason or execute historical catch-up", async () => {
    await member(12, true, "");
    await failures(12);
    await processMembershipPaymentAccount(12);
    expect(
      await rows(
        "SELECT isActive,portalStatus,suspensionReason FROM users WHERE id=12"
      )
    ).toEqual([{ isActive: 1, portalStatus: "active", suspensionReason: "" }]);
    await member(13);
    await failures(13, true);
    await processMembershipPaymentAccount(13);
    expect(
      await rows("SELECT isActive,portalStatus FROM users WHERE id=13")
    ).toEqual([{ isActive: 1, portalStatus: "active" }]);
    expect(await decision(13)).toMatchObject({ status: "historical_review" });
    expect(await rows("SELECT * FROM agent_status_events")).toEqual([]);
  });
  it("creates a single durable watchdog notification and email claim across concurrent checks", async () => {
    const started = new Date(current.getTime() - 60_000).toISOString();
    const worker = {
      schemaVersion: 1,
      lastStartedAt: started,
      lastFinishedAt: current.toISOString(),
      lastSuccessfulAt: null,
      status: "review_required",
      runId: "fictional-run",
      processedEvents: 0,
      failedEvents: 134,
      pendingEvents: 0,
      errorCode: "RECOVERY_REVIEW_REQUIRED",
    };
    await pool.execute(
      "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state) VALUES ('membership-payment-worker-v1','live',0,1,?)",
      [JSON.stringify(worker)]
    );
    await Promise.all([
      runMembershipPaymentWorkerWatchdog(),
      runMembershipPaymentWorkerWatchdog(),
    ]);
    await runMembershipPaymentWorkerWatchdog();
    expect(
      await rows("SELECT userId,linkUrl FROM in_app_notifications")
    ).toEqual([{ userId: 47, linkUrl: "/crm/memberships" }]);
    expect(external.send).toHaveBeenCalledTimes(1);
    expect(
      await rows(
        "SELECT * FROM management_hq_datasets WHERE datasetId='membership-payment-worker-alert-v1'"
      )
    ).toHaveLength(1);
  });
  it("executes Max's single read-only review against both empty and populated fictional records", async () => {
    const statement = await readFile(
      "/home/ubuntu/Railway-Membership-Payment-Repair-Review.sql",
      "utf8"
    );
    const clean = statement.replace(/--[^\n]*/g, "");
    expect(clean.split(";").filter(value => value.trim())).toHaveLength(1);
    expect(clean.trim()).toMatch(/^SELECT\b/);
    const empty = (await rows(statement))[0];
    expect(Number(empty.currentActiveThresholdAccounts)).toBe(0);
    await member(14, true, "non_payment");
    await failures(14, true);
    await pool.query(
      "INSERT INTO membership_payment_accounts (userId,failedAttempts,outstandingCount,historyReviewRequired,lastSyncedAt) VALUES (14,3,1,1,'2026-01-01 00:00:00')"
    );
    await pool.query(
      "UPDATE membership_payment_inbox SET status='failed',lastError='Fictional mapping error' WHERE userId=14"
    );
    const before = await rows("SELECT * FROM users ORDER BY id");
    const result = (await rows(statement))[0];
    expect(Number(result.currentActiveThresholdAccounts)).toBe(1);
    const parse = (value: any) =>
      typeof value === "string" ? JSON.parse(value) : value;
    expect(parse(result.failedReasonGroups)[0]).toMatchObject({
      reason: "Fictional mapping error",
      eventCount: 3,
    });
    expect(parse(result.catchupReview)[0]).toMatchObject({
      userId: 14,
      catchupApprovalRequired: true,
    });
    expect(await rows("SELECT * FROM users ORDER BY id")).toEqual(before);
  });
  async function mappingFixture(mirror?: "null" | "conflict") {
    await member(16);
    await pool.execute(
      "UPDATE membership_payment_control SET enabled=0,activatedAt=NULL WHERE id=1"
    );
    await pool.execute(
      "INSERT INTO gc_mandates (userId,mandateId,status) VALUES (16,'MD_MAPPING','active')"
    );
    if (mirror)
      await pool.execute(
        "INSERT INTO gc_subscriptions (userId,mandateId,subscriptionId,status,amount,startDate) VALUES (?,'MD_MAPPING','SB_MAPPING','active',8700,'2026-01-01')",
        [mirror === "null" ? null : 999]
      );
    const event = {
      id: "EV_MAPPING",
      action: "failed",
      resource_type: "payments",
      created_at: current.toISOString(),
      links: { payment: "PM_MAPPING" },
    };
    await receiveMembershipProviderEvent(event, "reconciliation");
    vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", "fictional-not-a-provider-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: true,
        json: async () =>
          url.includes("/subscriptions/")
            ? {
                subscriptions: {
                  id: "SB_MAPPING",
                  name: "JLT Member Membership",
                  interval_unit: "monthly",
                  interval: 1,
                  links: { mandate: "MD_MAPPING" },
                },
              }
            : {
                payments: {
                  id: "PM_MAPPING",
                  amount: 8700,
                  currency: "GBP",
                  status: "failed",
                  links: { subscription: "SB_MAPPING", mandate: "MD_MAPPING" },
                },
              },
      }))
    );
    return event;
  }
  it("maps and idempotently processes an exact linked mandate with no local subscription mirror, with controls still off", async () => {
    const event = await mappingFixture();
    const before = await rows("SELECT * FROM users ORDER BY id");
    expect(await enrichMembershipProviderEvent(event, "reconciliation")).toBe(
      16
    );
    expect(await enrichMembershipProviderEvent(event, "reconciliation")).toBe(
      16
    );
    expect(
      await rows(
        "SELECT userId,paymentId,subscriptionId,mandateId,status FROM membership_payment_inbox WHERE eventId='EV_MAPPING'"
      )
    ).toEqual([
      {
        userId: 16,
        paymentId: "PM_MAPPING",
        subscriptionId: "SB_MAPPING",
        mandateId: "MD_MAPPING",
        status: "processed",
      },
    ]);
    expect(
      await rows(
        "SELECT failedAttempts FROM membership_payment_accounts WHERE userId=16"
      )
    ).toEqual([{ failedAttempts: 1 }]);
    expect(await rows("SELECT * FROM gc_subscriptions")).toEqual([]);
    expect(
      await rows("SELECT enabled,activatedAt FROM membership_payment_control")
    ).toEqual([{ enabled: 0, activatedAt: null }]);
    expect(await rows("SELECT * FROM users ORDER BY id")).toEqual(before);
    expect(await rows("SELECT * FROM agent_status_events")).toEqual([]);
    expect(external.send).not.toHaveBeenCalled();
  });
  it("uses the exact linked mandate without rewriting a null-owned subscription mirror", async () => {
    const event = await mappingFixture("null");
    const before = await rows("SELECT * FROM gc_subscriptions");
    expect(await enrichMembershipProviderEvent(event, "reconciliation")).toBe(
      16
    );
    expect(await rows("SELECT * FROM gc_subscriptions")).toEqual(before);
    expect(
      await rows(
        "SELECT userId,status FROM membership_payment_inbox WHERE eventId='EV_MAPPING'"
      )
    ).toEqual([{ userId: 16, status: "processed" }]);
    expect(external.send).not.toHaveBeenCalled();
  });
  it("keeps conflicting ownership unresolved while retaining resource IDs, with no reassignment or false success", async () => {
    const event = await mappingFixture("conflict");
    await pool.execute(
      "UPDATE membership_payment_inbox SET status='failed',lastError='previous mapping review' WHERE eventId='EV_MAPPING'"
    );
    const before = await rows("SELECT * FROM gc_subscriptions");
    await expect(
      enrichMembershipProviderEvent(event, "reconciliation")
    ).rejects.toThrow("held for mapping review");
    expect(
      await rows(
        "SELECT userId,subscriptionId,mandateId,status,lastError FROM membership_payment_inbox WHERE eventId='EV_MAPPING'"
      )
    ).toEqual([
      {
        userId: null,
        subscriptionId: "SB_MAPPING",
        mandateId: "MD_MAPPING",
        status: "failed",
        lastError: "previous mapping review",
      },
    ]);
    expect(await rows("SELECT * FROM gc_subscriptions")).toEqual(before);
    expect(await rows("SELECT * FROM membership_payment_accounts")).toEqual([]);
    expect(
      await rows("SELECT lastSuccessAt FROM membership_payment_control")
    ).toEqual([{ lastSuccessAt: null }]);
    expect(external.send).not.toHaveBeenCalled();
  });
  it("does not reassign an already mapped receipt when a verified current mandate points elsewhere", async () => {
    const event = await mappingFixture();
    await pool.execute(
      "UPDATE membership_payment_inbox SET userId=17,subscriptionId='SB_MAPPING',mandateId='MD_MAPPING',status='processed',amountPence=8700,currency='GBP' WHERE eventId='EV_MAPPING'"
    );
    const before = await rows("SELECT * FROM membership_payment_inbox");
    await expect(
      enrichMembershipProviderEvent(event, "reconciliation")
    ).rejects.toThrow("Conflicting mapped membership event ID");
    expect(await rows("SELECT * FROM membership_payment_inbox")).toEqual(
      before
    );
    expect(await rows("SELECT * FROM membership_payment_accounts")).toEqual([]);
    expect(await rows("SELECT * FROM gc_payment_events")).toEqual([]);
  });
  it("does not overwrite conflicting retained resource IDs on an unowned failed receipt", async () => {
    const event = await mappingFixture();
    await pool.execute(
      "UPDATE membership_payment_inbox SET subscriptionId='SB_RETAINED',status='failed',lastError='previous mapping review' WHERE eventId='EV_MAPPING'"
    );
    const before = await rows("SELECT * FROM membership_payment_inbox");
    await expect(
      enrichMembershipProviderEvent(event, "reconciliation")
    ).rejects.toThrow("resource identity conflicts");
    expect(await rows("SELECT * FROM membership_payment_inbox")).toEqual(
      before
    );
    expect(await rows("SELECT * FROM membership_payment_accounts")).toEqual([]);
    expect(await rows("SELECT * FROM gc_payment_events")).toEqual([]);
  });
  it("does not reopen an already ignored unowned receipt on replay", async () => {
    const event = await mappingFixture();
    await pool.execute(
      "UPDATE membership_payment_inbox SET status='ignored',lastError='retained exclusion' WHERE eventId='EV_MAPPING'"
    );
    const before = await rows("SELECT * FROM membership_payment_inbox");
    expect(
      await enrichMembershipProviderEvent(event, "reconciliation")
    ).toBeNull();
    expect(await rows("SELECT * FROM membership_payment_inbox")).toEqual(
      before
    );
    expect(await rows("SELECT * FROM membership_payment_accounts")).toEqual([]);
    expect(await rows("SELECT * FROM gc_payment_events")).toEqual([]);
  });
  it("holds an unowned processed receipt without reopening it", async () => {
    const event = await mappingFixture();
    await pool.execute(
      "UPDATE membership_payment_inbox SET status='processed',lastError='retained anomaly' WHERE eventId='EV_MAPPING'"
    );
    const before = await rows("SELECT * FROM membership_payment_inbox");
    await expect(
      enrichMembershipProviderEvent(event, "reconciliation")
    ).rejects.toThrow("Unowned processed");
    expect(await rows("SELECT * FROM membership_payment_inbox")).toEqual(
      before
    );
    expect(await rows("SELECT * FROM membership_payment_accounts")).toEqual([]);
  });
  it("fails closed when the archive-history table is missing instead of assuming a linked owner is current", async () => {
    const event = await mappingFixture();
    await pool.query("DROP TABLE agent_record_merges");
    try {
      await expect(
        enrichMembershipProviderEvent(event, "reconciliation")
      ).rejects.toThrow();
      expect(
        await rows(
          "SELECT userId,status FROM membership_payment_inbox WHERE eventId='EV_MAPPING'"
        )
      ).toEqual([{ userId: null, status: "pending" }]);
      expect(await rows("SELECT * FROM membership_payment_accounts")).toEqual(
        []
      );
      expect(await rows("SELECT * FROM gc_payment_events")).toEqual([]);
    } finally {
      await pool.query(createTable(schema.agentRecordMerges));
    }
  });
  it("rejects an archived mandate owner without selecting its merge target", async () => {
    const event = await mappingFixture();
    await pool.execute(
      "INSERT INTO agent_record_merges (sourceUserId,primaryUserId,actorId,reason,previewDigest,manifestJson) VALUES (16,17,47,'Fictional archived record','fictional','{}')"
    );
    await expect(
      enrichMembershipProviderEvent(event, "reconciliation")
    ).rejects.toThrow("merged archive");
    expect(
      await rows(
        "SELECT userId,status FROM membership_payment_inbox WHERE eventId='EV_MAPPING'"
      )
    ).toEqual([{ userId: null, status: "pending" }]);
    expect(await rows("SELECT * FROM membership_payment_accounts")).toEqual([]);
    expect(await rows("SELECT * FROM gc_payment_events")).toEqual([]);
  });
  it("rejects frozen ownership before importing a matching late-success event for another owner", async () => {
    const event = await mappingFixture();
    await pool.execute(
      "UPDATE membership_payment_inbox SET userId=17,subscriptionId='SB_MAPPING',mandateId='MD_MAPPING',status='processed',amountPence=8700,currency='GBP' WHERE eventId='EV_MAPPING'"
    );
    const before = await rows("SELECT * FROM membership_payment_inbox");
    const fetcher = vi.mocked(fetch);
    const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (...args) => {
      if (String(args[0]).includes("/events?"))
        return new Response(
          JSON.stringify({
            events: [{ ...event, id: "EV_LATE_RECOVERY", action: "confirmed" }],
          })
        );
      const response = await original(...args);
      const body = await response.json();
      if (body.payments) body.payments.status = "confirmed";
      return new Response(JSON.stringify(body));
    });
    await expect(
      enrichMembershipProviderEvent(event, "reconciliation")
    ).rejects.toThrow("Conflicting mapped membership event ID");
    expect(
      fetcher.mock.calls.some(([url]) => String(url).includes("/events?"))
    ).toBe(false);
    expect(await rows("SELECT * FROM membership_payment_inbox")).toEqual(
      before
    );
    expect(await rows("SELECT * FROM membership_payment_accounts")).toEqual([]);
    expect(await rows("SELECT * FROM gc_payment_events")).toEqual([]);
  });
  it.each(["ignored", "processed"])(
    "never rewrites a frozen %s receipt when the provider labels the payment an admin fee",
    async status => {
      const event = await mappingFixture();
      await pool.execute(
        "UPDATE membership_payment_inbox SET status=?,lastError='retained fee review' WHERE eventId='EV_MAPPING'",
        [status]
      );
      const before = await rows("SELECT * FROM membership_payment_inbox");
      const fetcher = vi.mocked(fetch);
      fetcher.mockResolvedValue(
        new Response(
          JSON.stringify({
            payments: {
              id: "PM_MAPPING",
              amount: 8700,
              currency: "GBP",
              status: "failed",
              metadata: { jlt_payment_kind: "membership_admin_fee" },
              links: { mandate: "MD_MAPPING" },
            },
          })
        )
      );
      if (status === "ignored")
        expect(
          await enrichMembershipProviderEvent(event, "reconciliation")
        ).toBeNull();
      else
        await expect(
          enrichMembershipProviderEvent(event, "reconciliation")
        ).rejects.toThrow("Unowned processed");
      expect(fetcher).not.toHaveBeenCalled();
      expect(await rows("SELECT * FROM membership_payment_inbox")).toEqual(
        before
      );
      expect(await rows("SELECT * FROM membership_payment_accounts")).toEqual(
        []
      );
    }
  );
  it("does not reclassify a previously mapped membership receipt as an admin fee", async () => {
    const event = await mappingFixture();
    await pool.execute(
      "UPDATE membership_payment_inbox SET userId=16,subscriptionId='SB_MAPPING',mandateId='MD_MAPPING',status='processed',amountPence=8700,currency='GBP' WHERE eventId='EV_MAPPING'"
    );
    const before = await rows("SELECT * FROM membership_payment_inbox");
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          payments: {
            id: "PM_MAPPING",
            amount: 8700,
            currency: "GBP",
            status: "failed",
            metadata: { jlt_payment_kind: "membership_admin_fee" },
            links: { subscription: "SB_MAPPING", mandate: "MD_MAPPING" },
          },
        })
      )
    );
    await expect(
      enrichMembershipProviderEvent(event, "reconciliation")
    ).rejects.toThrow("cannot be reclassified");
    expect(await rows("SELECT * FROM membership_payment_inbox")).toEqual(
      before
    );
    expect(await rows("SELECT * FROM membership_payment_accounts")).toEqual([]);
  });
});
