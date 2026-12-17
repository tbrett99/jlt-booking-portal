import { afterAll, describe, expect, it, vi } from "vitest";
import mysql, { type Pool, type RowDataPacket } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { getTableConfig, MySqlDialect } from "drizzle-orm/mysql-core";
import { SQL } from "drizzle-orm";
import {
  users,
  agentCrmProfiles,
  membershipPaymentControl,
  membershipPaymentAccounts,
  membershipPaymentInbox,
  membershipPaymentObligations,
  membershipPaymentFees,
  membershipPaymentOutbox,
  membershipPaymentSettlements,
  systemSettings,
  managementHqDatasets,
} from "../drizzle/schema";

let nativeDb: ReturnType<typeof drizzle> | null = null;
let pool: Pool | undefined;
const mail = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("./db", () => ({
  getDb: async () => nativeDb,
  areNotificationsPaused: async () => false,
}));
vi.mock("./email", () => ({
  sendDirectEmail: mail.send,
  sendSupportEmail: mail.send,
}));
const enabled = process.env.RUN_MEMBERSHIP_ENFORCEMENT_SQL_TESTS === "1";
afterAll(async () => {
  if (pool) await pool.end();
});

/** Empty, test-only schema reflecting the existing table definitions; no migration. */
function syntheticDdl(table: Parameters<typeof getTableConfig>[0]) {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map(c => {
    let value = `\`${c.name}\` ${c.getSQLType()}`;
    if (c.primary) value += " PRIMARY KEY";
    if ((c as { autoIncrement?: boolean }).autoIncrement)
      value += " AUTO_INCREMENT";
    if (c.notNull) value += " NOT NULL";
    if (c.isUnique) value += " UNIQUE";
    if (c.default !== undefined) {
      const d = c.default;
      value +=
        " DEFAULT " +
        (d instanceof SQL
          ? new MySqlDialect().sqlToQuery(d).sql
          : typeof d === "string"
            ? `'${d.replace(/'/g, "''")}'`
            : typeof d === "boolean"
              ? Number(d)
              : String(d));
    }
    return value;
  });
  if (cfg.name === "membership_payment_obligations")
    columns.push("UNIQUE KEY synthetic_obligation (userId,paymentId)");
  return `CREATE TABLE \`${cfg.name}\` (${columns.join(",")})`;
}

describe.skipIf(!enabled)(
  "membership enforcement: real empty loopback SQL",
  () => {
    it("uses the actual SQL adapter for deferred recovery, exact NULL blockers and atomic suspension/decision rollback", async () => {
      expect(process.env.MANUS_WEBDEV_TEST_ACTIVE).toBe("1");
      const dsn = new URL(process.env.DATABASE_URL || "http://invalid.invalid");
      expect(["127.0.0.1", "localhost", "[::1]"]).toContain(dsn.hostname);
      expect(dsn.pathname).toBe("/membership_enforcement_synthetic");
      for (const key of [
        "GOCARDLESS_ACCESS_TOKEN",
        "RESEND_API_KEY",
        "SMTP_PASS",
        "STRIPE_SECRET_KEY",
      ])
        expect(process.env[key]).toBeUndefined();
      pool = mysql.createPool({ uri: dsn.toString(), connectionLimit: 4 });
      nativeDb = drizzle(pool);
      const [existing] = await pool.execute<RowDataPacket[]>(
        "SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema = DATABASE()"
      );
      expect(Number(existing[0].n)).toBe(0);
      for (const table of [
        users,
        agentCrmProfiles,
        membershipPaymentControl,
        membershipPaymentAccounts,
        membershipPaymentInbox,
        membershipPaymentObligations,
        membershipPaymentFees,
        membershipPaymentOutbox,
        membershipPaymentSettlements,
        systemSettings,
        managementHqDatasets,
      ])
        await pool.execute(syntheticDdl(table));
      await pool.execute(
        "CREATE TABLE agent_status_events (id int AUTO_INCREMENT PRIMARY KEY, userId int, fromStatus varchar(50), toStatus varchar(50), adminId int, notes text, createdAt timestamp)"
      );
      await pool.execute(
        "CREATE TABLE gc_payment_failures (id int AUTO_INCREMENT PRIMARY KEY,userId int UNIQUE,consecutiveFailures int,lastFailedAt timestamp NULL,lastFailedPaymentId varchar(100),autoSuspendedAt timestamp NULL,updatedAt timestamp)"
      );
      const service = await import("./membership-payment-service");
      const cutoff = "2026-12-01 00:00:00";
      await pool.execute(
        "INSERT INTO membership_payment_control (id,enabled,activatedAt,feePolicyApproved) VALUES (1,1,?,1)",
        [cutoff]
      );
      async function member(
        id: number,
        profile = true,
        reason: string | null = null
      ) {
        await pool!.execute(
          "INSERT INTO users (id,openId,role,isActive,portalStatus,suspensionReason) VALUES (?,?,'agent',1,'active',?)",
          [id, `synthetic-${id}`, reason]
        );
        if (profile)
          await pool!.execute(
            "INSERT INTO agent_crm_profiles (userId,agentStatus,paymentExempt,suspensionReason) VALUES (?,'active',0,NULL)",
            [id]
          );
        for (const n of [1, 2, 3])
          await service.recordMembershipPaymentEvent({
            eventId: `EV-${id}-${n}`,
            userId: id,
            paymentId: `PM-${id}`,
            action: "failed",
            occurredAt: `2026-12-02T00:0${n}:00.000Z`,
            amountPence: 8700,
            currency: "GBP",
            source: "webhook",
            rawPayload: {},
          });
      }
      async function decision(id: number) {
        const [rows] = await pool!.execute<RowDataPacket[]>(
          "SELECT state,mode,ownerUserId,stateVersion FROM management_hq_datasets WHERE datasetId=?",
          [`membership-enforcement-decision-v1:${id}`]
        );
        const value = rows[0]?.state;
        return typeof value === "string" ? JSON.parse(value) : value;
      }
      await member(7, false);
      expect(await service.processMembershipPaymentAccount(7)).toMatchObject({
        suspended: false,
        failedAttempts: 3,
        processedEvents: 3,
      });
      expect(await decision(7)).toMatchObject({
        status: "deferred",
        reasonCode: "missing_records",
      });
      await pool.execute(
        "INSERT INTO agent_crm_profiles (userId,agentStatus,paymentExempt,suspensionReason) VALUES (7,'active',0,NULL)"
      );
      expect(await service.processPendingMembershipAccounts()).toMatchObject({
        processed: 1,
        errors: 0,
      });
      expect(await decision(7)).toMatchObject({
        status: "applied",
        reasonCode: "suspended_non_payment",
        failedAttempts: 3,
      });
      await service.processMembershipPaymentAccount(7);
      const [actual] = await pool.execute<RowDataPacket[]>(
        "SELECT u.portalStatus,u.isActive,u.suspensionReason,p.agentStatus,p.suspensionReason crmReason FROM users u JOIN agent_crm_profiles p ON p.userId=u.id WHERE u.id=7"
      );
      expect(actual[0]).toMatchObject({
        portalStatus: "suspended",
        isActive: 0,
        suspensionReason: "non_payment",
        agentStatus: "suspended",
        crmReason: "non_payment",
      });
      const [audit] = await pool.execute<RowDataPacket[]>(
        "SELECT * FROM agent_status_events WHERE userId=7"
      );
      expect(audit).toHaveLength(1);
      expect(audit[0].adminId).toBe(0);
      const [intents] = await pool.execute<RowDataPacket[]>(
        "SELECT kind FROM membership_payment_outbox WHERE userId=7 AND kind='suspension_support'"
      );
      expect(intents).toHaveLength(1);
      for (const [id, reason] of [
        [8, ""],
        [9, " "],
        [10, "manual"],
        [11, "non_payment"],
      ] as const) {
        await member(id, true, reason);
        await service.processMembershipPaymentAccount(id);
        expect(await decision(id)).toMatchObject({
          status: "blocked",
          reasonCode: "existing_suspension_reason",
        });
        const [rows] = await pool.execute<RowDataPacket[]>(
          "SELECT portalStatus,suspensionReason FROM users WHERE id=?",
          [id]
        );
        expect(rows[0]).toMatchObject({
          portalStatus: "active",
          suspensionReason: reason,
        });
      }
      await member(12);
      await pool.execute(
        "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state) VALUES (?,'live',99,1,?)",
        [
          "membership-enforcement-decision-v1:12",
          JSON.stringify({
            schemaVersion: 1,
            userId: 12,
            status: "deferred",
            reasonCode: "missing_records",
            triggerEventId: "EV-12-3",
            evaluatedAt: "2026-12-17T00:00:00.000Z",
            failedAttempts: 3,
            outstandingCount: 1,
          }),
        ]
      );
      await expect(service.processMembershipPaymentAccount(12)).rejects.toThrow(
        "Invalid enforcement decision metadata"
      );
      const [wrong] = await pool.execute<RowDataPacket[]>(
        "SELECT ownerUserId FROM management_hq_datasets WHERE datasetId='membership-enforcement-decision-v1:12'"
      );
      expect(wrong[0].ownerUserId).toBe(99);
      await member(13);
      await pool.execute("DROP TABLE agent_status_events");
      await expect(
        service.processMembershipPaymentAccount(13)
      ).rejects.toThrow();
      const [unchanged] = await pool.execute<RowDataPacket[]>(
        "SELECT portalStatus,suspensionReason FROM users WHERE id=13"
      );
      expect(unchanged[0]).toMatchObject({
        portalStatus: "active",
        suspensionReason: null,
      });
      const [crm] = await pool.execute<RowDataPacket[]>(
        "SELECT agentStatus,suspensionReason FROM agent_crm_profiles WHERE userId=13"
      );
      expect(crm[0]).toMatchObject({
        agentStatus: "active",
        suspensionReason: null,
      });
      expect(await decision(13)).toBeUndefined();
      const [pending] = await pool.execute<RowDataPacket[]>(
        "SELECT status FROM membership_payment_inbox WHERE userId=13"
      );
      expect(pending.every(e => e.status === "pending")).toBe(true);
      const [fees] = await pool.execute<RowDataPacket[]>(
        "SELECT id FROM membership_payment_fees WHERE userId=13"
      );
      expect(fees).toHaveLength(0);
      expect(mail.send).not.toHaveBeenCalled();
    }, 60000);
  }
);
