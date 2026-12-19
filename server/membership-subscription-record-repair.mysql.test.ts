import { readFileSync } from "node:fs";
import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  generateMembershipSubscriptionRecordRepair,
  type MembershipRepairCase,
} from "../scripts/membership-subscription-record-repair";

const enabled = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1";
let poolCreations = 0;

// Authority is checked before importing mysql2 or opening any connection. No app imports.
function isolatedUri(): string {
  if (
    !enabled ||
    !process.env.MANUS_WEBDEV_TEST_META ||
    !process.env.DATABASE_URL
  ) {
    throw new Error(
      "Native repair SQL requires isolated runner activation and metadata"
    );
  }
  const metadata = JSON.parse(
    readFileSync(process.env.MANUS_WEBDEV_TEST_META, "utf8")
  );
  const uri = new URL(process.env.DATABASE_URL);
  if (
    !metadata ||
    metadata.db?.mode !== "isolated_tidb" ||
    metadata.db?.schema_source !== "empty" ||
    metadata.redis?.mode !== "disabled" ||
    uri.protocol !== "mysql:" ||
    !["127.0.0.1", "localhost"].includes(uri.hostname) ||
    !/^\/[a-zA-Z0-9_]+$/.test(uri.pathname) ||
    uri.pathname.slice(1) !== metadata.db.database ||
    Number(uri.port) !== metadata.db.port ||
    !Number.isSafeInteger(metadata.db.port) ||
    metadata.db.port <= 0 ||
    [...uri.searchParams.keys()].length !== 0
  ) {
    throw new Error(
      "Refusing non-empty, external or metadata-mismatched native database"
    );
  }
  return uri.toString();
}

const tables = [
  "users",
  "agent_crm_profiles",
  "agent_record_merges",
  "gc_mandates",
  "gc_subscriptions",
  "join_sessions",
  "admin_onboarding_checklist",
  "management_hq_datasets",
  "gc_payment_events",
] as const;
const ddl = [
  `CREATE TABLE users (id INT PRIMARY KEY,openId VARCHAR(64) NOT NULL UNIQUE,name TEXT,email VARCHAR(320),
    role ENUM('super_admin','admin','agent') NOT NULL DEFAULT 'agent',isActive TINYINT NOT NULL DEFAULT 1,
    portalStatus ENUM('onboarding','active','paused','suspended','in_notice','cancelled') NOT NULL DEFAULT 'onboarding',
    tempPassword VARCHAR(255),crmAccess TINYINT NOT NULL DEFAULT 0,mustChangePassword TINYINT NOT NULL DEFAULT 0,
    createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`,
  `CREATE TABLE agent_crm_profiles (id INT PRIMARY KEY,userId INT NOT NULL UNIQUE,membershipTier VARCHAR(100),
    paymentExempt TINYINT NOT NULL DEFAULT 0,monthlySub VARCHAR(50),preferredPaymentDay INT,internalNotes TEXT,
    createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`,
  // Exact immutable marker DDL from the existing migration, no permissive substitute.
  readFileSync(
    new URL("../drizzle/0173_agent-record-merges.sql", import.meta.url),
    "utf8"
  )
    .split("--> statement-breakpoint")[0]
    .trim(),
  `CREATE TABLE gc_mandates (id INT PRIMARY KEY,userId INT,mandateId VARCHAR(100) COLLATE utf8mb4_general_ci,
    billingRequestId VARCHAR(100) COLLATE utf8mb4_unicode_ci,billingRequestFlowId VARCHAR(100),
    status ENUM('pending','pending_submission','submitted','active','cancelled','failed','expired','consumed','blocked','pending_customer_approval','suspended_by_payer') NOT NULL DEFAULT 'pending',
    preferredPaymentDay INT,joiningFeePaidAt TIMESTAMP NULL,createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARACTER SET utf8mb4`,
  `CREATE TABLE gc_subscriptions (id INT AUTO_INCREMENT PRIMARY KEY,userId INT,mandateId VARCHAR(100) COLLATE utf8mb4_unicode_ci NOT NULL,
    subscriptionId VARCHAR(100) COLLATE utf8mb4_general_ci,status ENUM('active','paused','cancelled','finished') NOT NULL DEFAULT 'active',
    amount INT NOT NULL,currency VARCHAR(3) NOT NULL DEFAULT 'GBP',startDate VARCHAR(10) NOT NULL,dayOfMonth INT,nextChargeDate VARCHAR(10),
    createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARACTER SET utf8mb4`,
  `CREATE TABLE join_sessions (id INT PRIMARY KEY,sessionToken VARCHAR(128) NOT NULL UNIQUE,email VARCHAR(320) NOT NULL,
    userId INT,billingRequestId VARCHAR(100) COLLATE utf8mb4_general_ci,mandateId VARCHAR(100) COLLATE utf8mb4_unicode_ci,
    joiningFeePaidAt TIMESTAMP NULL,step VARCHAR(30) NOT NULL DEFAULT 'plan',membershipTier VARCHAR(50),
    membershipType VARCHAR(20),discountedFeePence INT,signatureDataUrl MEDIUMTEXT,joiningFeeManualReceipt JSON,
    createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    expiresAt TIMESTAMP NOT NULL) DEFAULT CHARACTER SET utf8mb4`,
  `CREATE TABLE admin_onboarding_checklist (id INT PRIMARY KEY,userId INT NOT NULL,
    ddSubscriptionCreated TINYINT NOT NULL DEFAULT 0,portalAccessApproved TINYINT NOT NULL DEFAULT 0,
    academyAccessApproved TINYINT NOT NULL DEFAULT 0,welcomeEmailSent TINYINT NOT NULL DEFAULT 0,
    updatedById INT,createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`,
  `CREATE TABLE management_hq_datasets (datasetId VARCHAR(120) COLLATE utf8mb4_general_ci PRIMARY KEY,
    mode ENUM('sample','live') NOT NULL,ownerUserId INT NOT NULL,stateVersion INT NOT NULL,state JSON NOT NULL,
    updatedAt TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),KEY management_hq_owner_idx(ownerUserId,mode)) DEFAULT CHARACTER SET utf8mb4`,
  `CREATE TABLE gc_payment_events (id INT PRIMARY KEY,userId INT,mandateId VARCHAR(100),paymentId VARCHAR(100),
    eventType VARCHAR(60) NOT NULL,status VARCHAR(40),amount INT,currency VARCHAR(3),rawPayload TEXT,occurredAt TIMESTAMP NOT NULL)`,
];
const cases = {
  "jamie-32828759": {
    user: 32828759,
    join: 780141,
    mandate: 510251,
    checklist: 600426,
    brq: "BRQ01M7K0H82GYXQ788F6HH5BN8X8",
    old: "MD01M7K0KD0JM65YYR4BDKCC145T",
    correct: "MD01M7K0KMQNZR9EH0TTZT2TRRED",
    sub: "SB01MA6ZVX25E89D2VBA3162STY1",
    portal: "active",
    dd: 1,
    access: 1,
    day: 1,
  },
  "kamran-33663294": {
    user: 33663294,
    join: 780154,
    mandate: 510257,
    checklist: 600432,
    brq: "BRQ01MA59R2D1SF0TWHNHM48HSPXM",
    old: "MD01MA59TA175PZSJFW21TXTMJ0Y",
    correct: null,
    sub: null,
    portal: "onboarding",
    dd: 0,
    access: 0,
    day: 15,
  },
} as const;
type Snapshot = Record<string, any[]>;

// Native SQL is default-skipped even if a live DATABASE_URL was inherited.
describe.skipIf(enabled)("record repair native offline safety", () => {
  it("does not import a driver, connect or execute SQL without explicit runner activation", () => {
    expect(poolCreations).toBe(0);
    expect(() => isolatedUri()).toThrow(/isolated runner/);
  });
});

describe.skipIf(!enabled)(
  "record repair: real SQL in authorized empty loopback TiDB",
  () => {
    let pool: Pool;
    let ownsFixture = false;
    const created: string[] = [];
    const assertFixture = () => {
      if (!ownsFixture || process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1")
        throw new Error(
          "Fixture DDL/DML outside authorized isolated schema forbidden"
        );
    };
    const query = async (sql: string, params: any[] = []) => {
      assertFixture();
      const connection = await pool.getConnection();
      try {
        await connection.query("SET time_zone = '+00:00'");
        return (await connection.query(sql, params))[0] as any;
      } finally {
        connection.release();
      }
    };
    const clear = async () => {
      for (const table of [...created].reverse())
        await query(`DELETE FROM \`${table}\``);
    };
    const snapshot = async (): Promise<Snapshot> => {
      assertFixture();
      const result: Snapshot = {};
      for (const table of tables)
        result[table] = await query(
          `SELECT * FROM \`${table}\` ORDER BY ${table === "management_hq_datasets" ? "datasetId" : "id"}`
        );
      return result;
    };
    const seed = async (caseId: MembershipRepairCase) => {
      const c = cases[caseId];
      await query(
        `INSERT INTO users(id,openId,name,email,role,isActive,portalStatus,tempPassword,crmAccess,mustChangePassword,createdAt)
      VALUES(?,?,'Fictional Record Subject','fictional@example.test','agent',1,?,'fixture-password-preserve',1,1,'2026-01-01'),
      (9,'fixture-other','Fictional Other','other@example.test','agent',1,'active','other-password',0,0,'2025-01-01')`,
        [c.user, `fixture-${c.user}`, c.portal]
      );
      await query(
        `INSERT INTO agent_crm_profiles(id,userId,membershipTier,paymentExempt,monthlySub,preferredPaymentDay,internalNotes)
      VALUES(1,?,'business_class',0,'preserve-current-monthly-text',?,'PRIVATE fixture CRM notes'),(9,9,'first_class',0,'other',28,'other')`,
        [c.user, c.day]
      );
      await query(
        `INSERT INTO gc_mandates(id,userId,mandateId,billingRequestId,billingRequestFlowId,status,preferredPaymentDay,joiningFeePaidAt,createdAt,updatedAt)
      VALUES(?,?,?,?,?,'active',?,'2026-12-19 10:00:00','2026-12-19 10:00:00','2026-12-19 10:00:00'),
      (8,?,'MD-fixture-history','BRQ-fixture-history','BRF-history','cancelled',28,'2025-01-01','2025-01-01','2025-01-01'),
      (9,9,'MD-fixture-other','BRQ-fixture-other','BRF-other','active',28,'2025-01-01','2025-01-01','2025-01-01')`,
        [c.mandate, c.user, c.old, c.brq, "BRF-fixture-preserve", c.day, c.user]
      );
      await query(
        `INSERT INTO join_sessions(id,sessionToken,email,userId,billingRequestId,mandateId,joiningFeePaidAt,step,membershipTier,discountedFeePence,signatureDataUrl,createdAt,updatedAt,expiresAt)
      VALUES(?,?,'fictional@example.test',?,?,NULL,'2026-12-19 10:00:00','complete','business_class',69700,'PRIVATE fixture signature','2026-12-19 10:00:00','2026-12-19 10:00:00','2026-12-20'),
      (8,'history','history@example.test',?,'BRQ-history','MD-history','2025-01-01','complete','first_class',100,'history','2025-01-01','2025-01-01','2025-01-02'),
      (9,'other','other@example.test',9,'BRQ-other','MD-other','2025-01-01','complete','first_class',100,'other','2025-01-01','2025-01-01','2025-01-02')`,
        [c.join, `token-${c.join}`, c.user, c.brq, c.user]
      );
      await query("UPDATE join_sessions SET membershipType='solo' WHERE id=?", [
        c.join,
      ]);
      await query(
        `INSERT INTO admin_onboarding_checklist(id,userId,ddSubscriptionCreated,portalAccessApproved,academyAccessApproved,welcomeEmailSent,updatedById,createdAt,updatedAt)
      VALUES(?,?,?,?,1,1,9,'2026-12-19 10:00:00','2026-12-19 10:00:00'),(8,?,0,0,1,1,9,'2025-01-01','2025-01-01'),(9,9,1,1,0,0,9,'2025-01-01','2025-01-01')`,
        [c.checklist, c.user, c.dd, c.access, c.user]
      );
      await query(`INSERT INTO gc_subscriptions(id,userId,mandateId,subscriptionId,status,amount,currency,startDate,dayOfMonth,nextChargeDate,createdAt,updatedAt)
      VALUES(9,9,'MD-fixture-other','SB-fixture-other','active',1234,'GBP','2025-01-01',28,'2027-01-28','2025-01-01','2025-01-01')`);
      await query(
        `INSERT INTO gc_payment_events VALUES(1,?,?,'PM-fixture-original-fee','payments_confirmed','confirmed',69700,'GBP','PRIVATE original receipt','2026-12-19 10:00:00')`,
        [c.user, c.old]
      );
      await query(
        `INSERT INTO management_hq_datasets VALUES('live:fixture:unrelated','live',0,1,JSON_OBJECT('preserve','unrelated'),'2025-01-01')`
      );
    };
    const run = async (caseId: MembershipRepairCase) => {
      assertFixture();
      const conn = await pool.getConnection();
      try {
        await conn.query("SET time_zone = '+00:00'");
        const [results] = await conn.query(
          generateMembershipSubscriptionRecordRepair(caseId).sql
        );
        const report = (results as any[]).find(
          r => Array.isArray(r) && r[0]?.repairCase === caseId
        )?.[0];
        expect(report).toBeDefined();
        return report;
      } catch (error) {
        await conn.rollback();
        throw error;
      } finally {
        conn.release();
      }
    };
    const assertPreserved = (
      before: Snapshot,
      after: Snapshot,
      caseId: MembershipRepairCase
    ) => {
      const c = cases[caseId];
      for (const table of [
        "users",
        "agent_crm_profiles",
        "agent_record_merges",
        "gc_payment_events",
        "admin_onboarding_checklist",
      ]) {
        expect(after[table], `${table} preserved`).toEqual(before[table]);
      }
      for (const table of ["gc_mandates", "join_sessions"]) {
        const targetId = table === "gc_mandates" ? c.mandate : c.join;
        expect(after[table].filter(r => r.id !== targetId)).toEqual(
          before[table].filter(r => r.id !== targetId)
        );
        const old = before[table].find(r => r.id === targetId)!;
        const next = after[table].find(r => r.id === targetId)!;
        const ignored =
          table === "gc_mandates"
            ? [c.correct ? "mandateId" : "status", "updatedAt"]
            : c.correct
              ? ["mandateId", "updatedAt"]
              : [];
        const project = (r: any) =>
          Object.fromEntries(
            Object.entries(r).filter(([key]) => !ignored.includes(key))
          );
        expect(project(next)).toEqual(project(old));
      }
      expect(after.gc_subscriptions.filter(r => r.userId !== c.user)).toEqual(
        before.gc_subscriptions
      );
      expect(
        after.management_hq_datasets.filter(
          r => r.datasetId === "live:fixture:unrelated"
        )
      ).toEqual(before.management_hq_datasets);
    };

    beforeAll(async () => {
      const uri = isolatedUri();
      const { createPool } = await import("mysql2/promise");
      poolCreations++;
      pool = createPool({
        uri,
        timezone: "Z",
        multipleStatements: true,
        connectionLimit: 2,
      });
      expect((await pool.query("SHOW TABLES"))[0]).toEqual([]);
      ownsFixture = true;
      for (const statement of ddl) {
        const name = statement.match(/^CREATE TABLE\s+`?([a-z_]+)`?/i)?.[1];
        if (!name || !tables.includes(name as any))
          throw new Error("Unexpected fixture table");
        await query(statement);
        created.push(name);
      }
    }, 30_000);
    beforeEach(clear);
    afterAll(async () => {
      try {
        if (ownsFixture) {
          await clear();
          for (const table of [...created].reverse())
            await query(`DROP TABLE \`${table}\``);
          expect(await query("SHOW TABLES")).toEqual([]);
        }
      } finally {
        ownsFixture = false;
        if (pool) await pool.end();
      }
    }, 30_000);

    it.each(Object.keys(cases) as MembershipRepairCase[])(
      "applies %s atomically, preserves all unrelated records/history and reruns with zero writes",
      async caseId => {
        await seed(caseId);
        const c = cases[caseId];
        const before = await snapshot();
        const report = await run(caseId);
        expect(report).toMatchObject({
          outcome: "APPLIED",
          matchingLocalState: 1,
          committedMandateRows: 1,
          committedSubscriptionRows: c.correct ? 1 : 0,
          committedJoinSessionRows: c.correct ? 1 : 0,
          committedChecklistRows: 0,
          committedAuditRows: 1,
        });
        const after = await snapshot();
        assertPreserved(before, after, caseId);
        const audit = after.management_hq_datasets.find(
          r => r.ownerUserId === c.user
        )!;
        const state =
          typeof audit.state === "string"
            ? JSON.parse(audit.state)
            : audit.state;
        expect(state.before.mandateId).toBe(c.old);
        expect(state.before.joiningFeePaidAt).toBeTruthy();
        expect(state.after.mandateId).toBe(c.correct ?? c.old);
        expect(state.providerWrites).toBe(0);
        expect(state.financialLedgerWrites).toBe(0);
        expect(state.emailWrites).toBe(0);
        if (c.correct) {
          expect(state.providerInterval).toBe(1);
          expect(state.providerIntervalUnit).toBe("monthly");
          expect(state.providerSubscriptionCreatedAt).toBe(
            "2026-12-19T11:09:20.323Z"
          );
          expect(
            after.gc_subscriptions.find(r => r.userId === c.user)
          ).toMatchObject({
            mandateId: c.correct,
            subscriptionId: c.sub,
            amount: 8700,
            currency: "GBP",
            startDate: "2027-01-01",
            dayOfMonth: 1,
            nextChargeDate: null,
          });
        } else expect(state.joiningPaymentConfirmedPence).toBe(69700);
        expect(await run(caseId)).toMatchObject({
          outcome: "ALREADY_CORRECT",
          attemptedAffectedRows: 0,
          committedMandateRows: 0,
          committedSubscriptionRows: 0,
          committedAuditRows: 0,
        });
        expect(await snapshot()).toEqual(after);
      }
    );

    const commonConflicts = [
      ["missing user", (c: any) => `DELETE FROM users WHERE id=${c.user}`],
      [
        "non-agent",
        (c: any) => `UPDATE users SET role='admin' WHERE id=${c.user}`,
      ],
      [
        "inactive",
        (c: any) => `UPDATE users SET isActive=0 WHERE id=${c.user}`,
      ],
      [
        "portal changed",
        (c: any) => `UPDATE users SET portalStatus='paused' WHERE id=${c.user}`,
      ],
      [
        "CRM missing",
        (c: any) => `DELETE FROM agent_crm_profiles WHERE userId=${c.user}`,
      ],
      [
        "exempt CRM",
        (c: any) =>
          `UPDATE agent_crm_profiles SET paymentExempt=1 WHERE userId=${c.user}`,
      ],
      [
        "CRM tier changed",
        (c: any) =>
          `UPDATE agent_crm_profiles SET membershipTier='first_class' WHERE userId=${c.user}`,
      ],
      [
        "CRM preferred day changed",
        (c: any) =>
          `UPDATE agent_crm_profiles SET preferredPaymentDay=28 WHERE userId=${c.user}`,
      ],
      [
        "mandate preferred day changed",
        (c: any) =>
          `UPDATE gc_mandates SET preferredPaymentDay=28 WHERE id=${c.mandate}`,
      ],
      [
        "merged source",
        (c: any) =>
          `INSERT INTO agent_record_merges(sourceUserId,primaryUserId,actorId,reason,previewDigest,manifestJson) VALUES(${c.user},9,9,'fixture','digest','{}')`,
      ],
      [
        "wrong mandate owner",
        (c: any) => `UPDATE gc_mandates SET userId=9 WHERE id=${c.mandate}`,
      ],
      [
        "mandate status changed",
        (c: any) =>
          `UPDATE gc_mandates SET status='cancelled' WHERE id=${c.mandate}`,
      ],
      [
        "mandate case mismatch",
        (c: any) =>
          `UPDATE gc_mandates SET mandateId=LOWER(mandateId) WHERE id=${c.mandate}`,
      ],
      [
        "BRQ case mismatch",
        (c: any) =>
          `UPDATE gc_mandates SET billingRequestId=LOWER(billingRequestId) WHERE id=${c.mandate}`,
      ],
      [
        "missing joining receipt",
        (c: any) =>
          `UPDATE gc_mandates SET joiningFeePaidAt=NULL WHERE id=${c.mandate}`,
      ],
      [
        "join owner changed",
        (c: any) => `UPDATE join_sessions SET userId=9 WHERE id=${c.join}`,
      ],
      [
        "join BRQ changed",
        (c: any) =>
          `UPDATE join_sessions SET billingRequestId='BRQ-stale' WHERE id=${c.join}`,
      ],
      [
        "join mandate changed",
        (c: any) =>
          `UPDATE join_sessions SET mandateId='MD-stale' WHERE id=${c.join}`,
      ],
      [
        "join step changed",
        (c: any) =>
          `UPDATE join_sessions SET step='payment' WHERE id=${c.join}`,
      ],
      [
        "join tier changed",
        (c: any) =>
          `UPDATE join_sessions SET membershipTier='first_class' WHERE id=${c.join}`,
      ],
      [
        "join membership type changed",
        (c: any) =>
          `UPDATE join_sessions SET membershipType='duo' WHERE id=${c.join}`,
      ],
      [
        "missing checklist",
        (c: any) =>
          `DELETE FROM admin_onboarding_checklist WHERE id=${c.checklist}`,
      ],
      [
        "checklist access changed",
        (c: any) =>
          `UPDATE admin_onboarding_checklist SET portalAccessApproved=${c.access ? 0 : 1} WHERE id=${c.checklist}`,
      ],
      [
        "checklist DD changed",
        (c: any) =>
          `UPDATE admin_onboarding_checklist SET ddSubscriptionCreated=${c.dd ? 0 : 1} WHERE id=${c.checklist}`,
      ],
      [
        "new latest mandate",
        (c: any) =>
          `INSERT INTO gc_mandates(id,userId,mandateId,status,createdAt) VALUES(999999,${c.user},'MD-later','pending','2026-12-19 11:00:00')`,
      ],
      [
        "same-time latest mandate tie",
        (c: any) =>
          `INSERT INTO gc_mandates(id,userId,mandateId,status,createdAt) VALUES(999999,${c.user},'MD-later','pending','2026-12-19 10:00:00')`,
      ],
      [
        "new latest join",
        (c: any) =>
          `INSERT INTO join_sessions(id,sessionToken,email,userId,createdAt,expiresAt) VALUES(999999,'later','later@example.test',${c.user},'2026-12-19 11:00:00','2026-12-20')`,
      ],
      [
        "new latest checklist",
        (c: any) =>
          `INSERT INTO admin_onboarding_checklist(id,userId,createdAt) VALUES(999999,${c.user},'2026-12-19 11:00:00')`,
      ],
      [
        "duplicate old mandate null owner",
        (c: any) =>
          `INSERT INTO gc_mandates(id,userId,mandateId,status) VALUES(99,NULL,'${c.old}','active')`,
      ],
      [
        "duplicate BRQ foreign owner",
        (c: any) =>
          `INSERT INTO gc_mandates(id,userId,mandateId,billingRequestId,status) VALUES(99,9,'MD-conflict','${c.brq}','active')`,
      ],
      [
        "duplicate join BRQ",
        (c: any) =>
          `INSERT INTO join_sessions(id,sessionToken,email,userId,billingRequestId,expiresAt) VALUES(99,'duplicate','dup@example.test',9,'${c.brq}','2026-12-20')`,
      ],
      [
        "existing own subscription",
        (c: any) =>
          `INSERT INTO gc_subscriptions(userId,mandateId,subscriptionId,amount,startDate) VALUES(${c.user},'MD-other','SB-other',9000,'2027-01-01')`,
      ],
      [
        "existing old-mandate subscription null owner",
        (c: any) =>
          `INSERT INTO gc_subscriptions(userId,mandateId,subscriptionId,amount,startDate) VALUES(NULL,'${c.old}','SB-other',9000,'2027-01-01')`,
      ],
      [
        "occupied audit namespace",
        (c: any) =>
          `INSERT INTO management_hq_datasets VALUES('live:membership-subscription-repair:20261219:${c.user}:v1','sample',9,8,JSON_OBJECT('preserve','collision'),CURRENT_TIMESTAMP(3))`,
      ],
    ] as const;
    for (const caseId of Object.keys(cases) as MembershipRepairCase[]) {
      it.each(commonConflicts)(
        `${caseId} refuses %s and leaves every row untouched`,
        async (_label, mutation) => {
          await seed(caseId);
          await query(mutation(cases[caseId]));
          const before = await snapshot();
          expect(await run(caseId)).toMatchObject({
            outcome: "REVIEW_NEEDED",
            committedMandateRows: 0,
            committedSubscriptionRows: 0,
            committedJoinSessionRows: 0,
            committedAuditRows: 0,
            attemptedAffectedRows: 0,
          });
          expect(await snapshot()).toEqual(before);
        }
      );
    }
    it.each([null, 0, 9, 32828759])(
      "refuses already-provider subscription ID owned by %s instead of overwriting/adopting it",
      async owner => {
        const caseId = "jamie-32828759";
        const c = cases[caseId];
        await seed(caseId);
        await query(
          `INSERT INTO gc_subscriptions(userId,mandateId,subscriptionId,amount,startDate) VALUES(?,'MD-foreign',?,8700,'2027-01-01')`,
          [owner, c.sub]
        );
        const before = await snapshot();
        expect(await run(caseId)).toMatchObject({
          outcome: "REVIEW_NEEDED",
          attemptedAffectedRows: 0,
        });
        expect(await snapshot()).toEqual(before);
      }
    );
    it.each([null, 0, 9, 32828759])(
      "refuses duplicate correct BACS mandate ownership %s including placeholders",
      async owner => {
        const caseId = "jamie-32828759";
        await seed(caseId);
        await query(
          `INSERT INTO gc_mandates(id,userId,mandateId,status) VALUES(99,?,?,'active')`,
          [owner, cases[caseId].correct]
        );
        const before = await snapshot();
        expect(await run(caseId)).toMatchObject({
          outcome: "REVIEW_NEEDED",
          attemptedAffectedRows: 0,
        });
        expect(await snapshot()).toEqual(before);
      }
    );
    it.each(["mandate", "subscription", "audit"])(
      "refuses case-insensitive %s collision despite mixed utf8 collations",
      async kind => {
        const caseId = "jamie-32828759";
        const c = cases[caseId];
        await seed(caseId);
        if (kind === "mandate")
          await query(
            `INSERT INTO gc_mandates(id,userId,mandateId,status) VALUES(99,9,?,'active')`,
            [c.correct!.toLowerCase()]
          );
        if (kind === "subscription")
          await query(
            `INSERT INTO gc_subscriptions(userId,mandateId,subscriptionId,amount,startDate) VALUES(9,'MD-other',?,8700,'2027-01-01')`,
            [c.sub!.toLowerCase()]
          );
        if (kind === "audit")
          await query(
            `INSERT INTO management_hq_datasets VALUES(UPPER('live:membership-subscription-repair:20261219:${c.user}:v1'),'live',9,1,'{}',CURRENT_TIMESTAMP(3))`
          );
        const before = await snapshot();
        expect(await run(caseId)).toMatchObject({
          outcome: "REVIEW_NEEDED",
          attemptedAffectedRows: 0,
        });
        expect(await snapshot()).toEqual(before);
      }
    );
    it("adopts Jamie when exact owned join has no mandate, without changing any other join field", async () => {
      const caseId = "jamie-32828759";
      await seed(caseId);
      await query(`UPDATE join_sessions SET mandateId=NULL WHERE id=780141`);
      const before = await snapshot();
      expect(await run(caseId)).toMatchObject({ outcome: "APPLIED" });
      assertPreserved(before, await snapshot(), caseId);
    });
    it("refuses Kamran preferred-day drift rather than rewriting it", async () => {
      const caseId = "kamran-33663294";
      await seed(caseId);
      await query(
        "UPDATE gc_mandates SET preferredPaymentDay=28 WHERE id=510257"
      );
      const before = await snapshot();
      expect(await run(caseId)).toMatchObject({ outcome: "REVIEW_NEEDED" });
      expect(await snapshot()).toEqual(before);
    });
    it("rolls back a complete adoption when final native state no longer matches, with no partial mapping/subscription/audit", async () => {
      const caseId = "jamie-32828759";
      await seed(caseId);
      const before = await snapshot();
      const conn = await pool.getConnection();
      const sql = generateMembershipSubscriptionRecordRepair(caseId).sql;
      const marker = "SET @msrr_final = COALESCE(";
      const index = sql.indexOf(marker);
      expect(index).toBeGreaterThan(0);
      try {
        // Exact generated statements, on one native connection; fixture mutation tests
        // the real final constraint/ROLLBACK path, not a mock of SQL or generator.
        await conn.query(sql.slice(0, index));
        await conn.query(
          "UPDATE gc_subscriptions SET amount=1 WHERE userId=32828759"
        );
        const [results] = await conn.query(sql.slice(index));
        const report = (results as any[]).find(
          r => Array.isArray(r) && r[0]?.repairCase === caseId
        )?.[0];
        expect(report).toMatchObject({
          outcome: "REVIEW_NEEDED",
          committedSubscriptionRows: 0,
          committedMandateRows: 0,
          committedJoinSessionRows: 0,
          committedAuditRows: 0,
        });
        expect(report.attemptedAffectedRows).toBe(3);
      } finally {
        await conn.rollback();
        conn.release();
      }
      expect(await snapshot()).toEqual(before);
    });
    it.each([
      "mysql://fixture@external.example.test:3306/live",
      "mysql://fixture@127.0.0.1:3306/live",
      "mysql://fixture@localhost:3306/test?socketPath=/tmp/mysql.sock",
      "postgres://fixture@127.0.0.1/test",
    ])("refuses unauthorized native URI %s before any new connection", uri => {
      const original = process.env.DATABASE_URL;
      try {
        process.env.DATABASE_URL = uri;
        expect(() => isolatedUri()).toThrow(/Refusing/);
        expect(poolCreations).toBe(1);
      } finally {
        process.env.DATABASE_URL = original;
      }
    });
    it("accepts Jamie exact old join mandate as well as the confirmed NULL initial state", async () => {
      const caseId = "jamie-32828759";
      await seed(caseId);
      await query("UPDATE join_sessions SET mandateId=? WHERE id=780141", [
        cases[caseId].old,
      ]);
      const before = await snapshot();
      expect(await run(caseId)).toMatchObject({ outcome: "APPLIED" });
      assertPreserved(before, await snapshot(), caseId);
    });
    it("refuses inventing an old instant mandate on Kamran's NULL join", async () => {
      const caseId = "kamran-33663294";
      await seed(caseId);
      await query("UPDATE join_sessions SET mandateId=? WHERE id=780154", [
        cases[caseId].old,
      ]);
      const before = await snapshot();
      expect(await run(caseId)).toMatchObject({
        outcome: "REVIEW_NEEDED",
        attemptedAffectedRows: 0,
      });
      expect(await snapshot()).toEqual(before);
    });
    it("real missing mandatory identity table fails before writes and transaction is explicitly rolled back", async () => {
      const caseId = "jamie-32828759";
      await seed(caseId);
      const before = await snapshot();
      await query("RENAME TABLE agent_record_merges TO fixture_hidden_merges");
      try {
        await expect(run(caseId)).rejects.toMatchObject({ errno: 1146 });
      } finally {
        await query(
          "RENAME TABLE fixture_hidden_merges TO agent_record_merges"
        );
      }
      expect(await snapshot()).toEqual(before);
    });
    it("real subscription insert schema failure cannot partially change mapping or checklist", async () => {
      const caseId = "jamie-32828759";
      await seed(caseId);
      const before = await snapshot();
      // Actual native fixture column drift: initial reads succeed, insert itself fails.
      await query(
        "ALTER TABLE gc_subscriptions RENAME COLUMN dayOfMonth TO fixture_hidden_day"
      );
      try {
        await expect(run(caseId)).rejects.toMatchObject({ errno: 1054 });
      } finally {
        await query(
          "ALTER TABLE gc_subscriptions RENAME COLUMN fixture_hidden_day TO dayOfMonth"
        );
      }
      expect(await snapshot()).toEqual(before);
    });
    it.each(Object.keys(cases) as MembershipRepairCase[])(
      "%s rolls back all local writes on a real immutable-audit insert error",
      async caseId => {
        await seed(caseId);
        const before = await snapshot();
        // Native fixture column drift leaves initial audit identity reads valid,
        // but fails the final insert after the intended operational writes.
        await query(
          "ALTER TABLE management_hq_datasets RENAME COLUMN state TO fixture_hidden_state"
        );
        try {
          await expect(run(caseId)).rejects.toMatchObject({ errno: 1054 });
        } finally {
          await query(
            "ALTER TABLE management_hq_datasets RENAME COLUMN fixture_hidden_state TO state"
          );
        }
        expect(await snapshot()).toEqual(before);
      }
    );
    it("never opens a second pool or imports application/provider modules", () => {
      expect(poolCreations).toBe(1);
      const source = readFileSync(
        new URL(
          "./membership-subscription-record-repair.mysql.test.ts",
          import.meta.url
        ),
        "utf8"
      );
      expect(source).not.toMatch(
        /from ["']\.\/(?:db|email|gocardless|storage)["']/
      );
    });
  }
);
