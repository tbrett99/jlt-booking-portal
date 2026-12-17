import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import mysql, { type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { readFileSync } from "node:fs";
const enabled = process.env.MEMBERSHIP_PAYMENT_WORKER_NATIVE_TEST === "1";
let pool: Pool;
let db: ReturnType<typeof drizzle>;
const m = vi.hoisted(() => ({ process: vi.fn(), record: vi.fn() }));
vi.mock("./db", () => ({
  getDb: async () => db,
  getRawDbPool: async () => pool,
}));
vi.mock("./membership-payment-service", () => ({
  processMembershipPaymentAccount: m.process,
  recordMembershipPaymentEvent: m.record,
  processMembershipPaymentOutbox: vi.fn(async () => ({
    accepted: 0,
    failed: 0,
    ambiguous: 0,
    skipped: 1,
  })),
}));
vi.mock("./gocardless-db", () => ({ createPaymentEvent: vi.fn() }));
vi.mock("./agent-merge-identity", () => ({
  assertAgentNotMerged: vi.fn(async () => {}),
}));
vi.mock("./gocardless-email-link-lock", () => ({
  withGoCardlessEmailLinkLock: (work: () => unknown) => work(),
}));
import {
  createMembershipPaymentWorkerStore,
  MEMBERSHIP_PAYMENT_WORKER_KEY,
  parseMembershipPaymentWorkerRecord,
} from "./membership-payment-enforcement-worker";
import {
  recoverPendingMembershipEvents,
  reconcileMembershipPayments,
} from "./membership-payment-sync";
const at = "2026-12-17T10:00:00.000Z";
describe.skipIf(!enabled)(
  "real empty-loopback worker and durable queue SQL",
  () => {
    beforeAll(async () => {
      if (
        process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1" ||
        !process.env.MANUS_WEBDEV_TEST_META
      )
        throw new Error("Native empty fixture runner required");
      const metadata = JSON.parse(
        readFileSync(process.env.MANUS_WEBDEV_TEST_META, "utf8")
      );
      const uri = new URL(process.env.DATABASE_URL!);
      if (
        !["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname) ||
        uri.pathname !== "/membership_worker_synthetic" ||
        !metadata
      )
        throw new Error("Only named ephemeral synthetic loopback DB allowed");
      pool = mysql.createPool({ uri: uri.toString(), connectionLimit: 4 });
      db = drizzle(pool);
      await pool.execute(
        "CREATE TABLE management_hq_datasets (datasetId varchar(120) PRIMARY KEY, mode enum('sample','live') NOT NULL, ownerUserId int NOT NULL,stateVersion int NOT NULL,state json NOT NULL,updatedAt timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3))"
      );
      await pool.execute(
        "CREATE TABLE membership_payment_inbox (id int AUTO_INCREMENT PRIMARY KEY,eventId varchar(100) NOT NULL UNIQUE,userId int,paymentId varchar(100),mandateId varchar(100),subscriptionId varchar(100),action varchar(60) NOT NULL,occurredAt timestamp(3) NOT NULL,amountPence int,currency varchar(3),willAttemptRetry boolean,reason text,status varchar(30) NOT NULL DEFAULT 'pending',source varchar(30) NOT NULL,rawPayload mediumtext NOT NULL,lastError text,processingAttempts int NOT NULL DEFAULT 0,nextProcessingAt timestamp,processedAt timestamp,createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP)"
      );
      await pool.execute(
        "CREATE TABLE gc_subscriptions (id int PRIMARY KEY,userId int,subscriptionId varchar(100),mandateId varchar(100),amount int,currency varchar(3),intervalUnit varchar(30),`interval` int,name text,status varchar(30),createdAt timestamp DEFAULT CURRENT_TIMESTAMP,nextPaymentDate varchar(30),cancelledAt timestamp,metadata text)"
      );
      await pool.execute(
        "CREATE TABLE membership_payment_fees (id int PRIMARY KEY,userId int,runKey varchar(100),amountPence int,currency varchar(3),status varchar(30),approvedById int,approvedAt timestamp,paymentId varchar(100),assessedAt timestamp DEFAULT CURRENT_TIMESTAMP,assessmentEvidence text,collectionRequestedAt timestamp,collectionIdempotencyKey varchar(100),collectionError text)"
      );
      await pool.execute(
        "CREATE TABLE membership_payment_control (id int PRIMARY KEY,enabled boolean NOT NULL DEFAULT FALSE,activatedAt timestamp(3),feeAmountPence int NOT NULL DEFAULT 2500,feePolicyApproved boolean NOT NULL DEFAULT FALSE,feeCollectionMode varchar(30) NOT NULL DEFAULT 'staff_approval',lastEventSyncAt timestamp,lastSuccessAt timestamp,syncLockToken varchar(64),syncLockedUntil timestamp,schedule_cron_task_uid varchar(65),lastError text,updatedAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP)"
      );
    }, 30000);
    beforeEach(async () => {
      vi.clearAllMocks();
      m.process.mockReset();
      await pool.execute("DELETE FROM management_hq_datasets");
      await pool.execute("DELETE FROM membership_payment_inbox");
      await pool.execute("DELETE FROM membership_payment_control");
      vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", "synthetic-only");
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });
    afterAll(async () => {
      await pool?.end();
    });
    it("serializes overlapping stores and only owned runId can finish the exact durable JSON", async () => {
      const a = createMembershipPaymentWorkerStore(pool),
        b = createMembershipPaymentWorkerStore(pool);
      try {
        expect(await a.start("RUN_A", at)).toBe(true);
        expect(await b.start("RUN_B", at)).toBe(false);
        const [initial] = await pool.execute<any[]>(
          "SELECT * FROM management_hq_datasets WHERE datasetId = ?",
          [MEMBERSHIP_PAYMENT_WORKER_KEY]
        );
        expect(initial[0]).toMatchObject({
          datasetId: MEMBERSHIP_PAYMENT_WORKER_KEY,
          mode: "live",
          ownerUserId: 0,
          stateVersion: 1,
        });
        expect(
          parseMembershipPaymentWorkerRecord(initial[0].state)
        ).toMatchObject({
          status: "running",
          lastStartedAt: at,
          lastSuccessfulAt: null,
        });
        expect(
          await a.finish(
            "RUN_A",
            {
              status: "completed",
              processedEvents: 2,
              failedEvents: 0,
              pendingEvents: 0,
              errorCode: null,
            },
            at
          )
        ).toBe(true);
        const [final] = await pool.execute<any[]>(
          "SELECT * FROM management_hq_datasets WHERE datasetId = ?",
          [MEMBERSHIP_PAYMENT_WORKER_KEY]
        );
        expect(
          parseMembershipPaymentWorkerRecord(final[0].state)
        ).toMatchObject({
          status: "completed",
          lastSuccessfulAt: at,
          lastFinishedAt: at,
        });
        expect(final[0].stateVersion).toBe(2);
      } finally {
        await b.close();
        await a.close();
      }
    });
    it("a replaced persisted runId defeats final CAS without false successful time", async () => {
      const store = createMembershipPaymentWorkerStore(pool);
      try {
        await store.start("RUN_A", at);
        await pool.execute(
          "UPDATE management_hq_datasets SET state = JSON_SET(state,'$.runId','RUN_B') WHERE datasetId = ?",
          [MEMBERSHIP_PAYMENT_WORKER_KEY]
        );
        expect(
          await store.finish(
            "RUN_A",
            {
              status: "completed",
              processedEvents: 2,
              failedEvents: 0,
              pendingEvents: 0,
              errorCode: null,
            },
            at
          )
        ).toBe(false);
        const [rows] = await pool.execute<any[]>(
          "SELECT state FROM management_hq_datasets WHERE datasetId = ?",
          [MEMBERSHIP_PAYMENT_WORKER_KEY]
        );
        expect(parseMembershipPaymentWorkerRecord(rows[0].state)).toMatchObject(
          { status: "running", runId: "RUN_B", lastSuccessfulAt: null }
        );
      } finally {
        await store.close();
      }
    });
    it("real SQL excludes deferred old rows so later pending work runs without falsely processing paused rows", async () => {
      // Unsupported rows demonstrate the real due/order selection without provider
      // reads. Previously paused rows retain pending status and processing evidence.
      for (let n = 1; n <= 4; n++) {
        const event = {
          id: `EV_${n}`,
          action: "unsupported",
          resource_type: "payments",
          created_at: `2026-12-01T00:00:0${n}.000Z`,
          links: {},
        };
        await pool.execute(
          "INSERT INTO membership_payment_inbox (eventId,action,occurredAt,source,rawPayload,nextProcessingAt) VALUES (?,?,?,?,?,?)",
          [
            event.id,
            event.action,
            new Date(event.created_at),
            "reconciliation",
            JSON.stringify(event),
            n <= 2 ? new Date(Date.now() + 300000) : null,
          ]
        );
      }
      const fetcher = vi.fn(() => {
        throw new Error("No provider network allowed");
      });
      vi.stubGlobal("fetch", fetcher);
      expect(await recoverPendingMembershipEvents(2)).toEqual({
        completed: 2,
        errors: 0,
        pending: 2,
        failed: 0,
        backlog: 2,
      });
      const [rows] = await pool.execute<any[]>(
        "SELECT eventId,status,processingAttempts FROM membership_payment_inbox ORDER BY id"
      );
      expect(
        rows.map(r => [r.eventId, r.status, r.processingAttempts])
      ).toEqual([
        ["EV_1", "pending", 0],
        ["EV_2", "pending", 0],
        ["EV_3", "ignored", 0],
        ["EV_4", "ignored", 0],
      ]);
      expect(fetcher).not.toHaveBeenCalled();
    });
    it("list outage processes real durable receipt but does not advance original checkpoint or healthy time", async () => {
      await pool.execute(
        "INSERT INTO membership_payment_control (id,enabled,lastEventSyncAt,lastSuccessAt) VALUES (1,0,'2026-12-01 00:00:00','2026-11-01 00:00:00')"
      );
      const event = {
        id: "DURABLE",
        action: "unsupported",
        resource_type: "payments",
        created_at: "2026-12-01T00:00:01.000Z",
        links: {},
      };
      await pool.execute(
        "INSERT INTO membership_payment_inbox (eventId,action,occurredAt,source,rawPayload) VALUES (?,?,?,?,?)",
        [
          event.id,
          event.action,
          new Date(event.created_at),
          "reconciliation",
          JSON.stringify(event),
        ]
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({ ok: false, status: 429 }))
      );
      const [before] = await pool.execute<any[]>(
        "SELECT lastEventSyncAt,lastSuccessAt FROM membership_payment_control WHERE id=1"
      );
      await expect(reconcileMembershipPayments()).rejects.toThrow("HTTP 429");
      const [rows] = await pool.execute<any[]>(
        "SELECT status FROM membership_payment_inbox"
      );
      expect(rows[0].status).toBe("ignored");
      const [control] = await pool.execute<any[]>(
        "SELECT enabled,lastEventSyncAt,lastSuccessAt,syncLockToken,lastError FROM membership_payment_control WHERE id=1"
      );
      expect(control[0].enabled).toBe(0);
      expect(control[0].lastEventSyncAt).toEqual(before[0].lastEventSyncAt);
      expect(control[0].lastSuccessAt).toEqual(before[0].lastSuccessAt);
      expect(control[0].syncLockToken).toBeNull();
      expect(control[0].lastError).toContain("HTTP 429");
    });
    async function deferredFixture(
      count: number,
      malformed: (id: number) => boolean = () => false
    ) {
      await pool.execute(
        "INSERT INTO membership_payment_control (id,enabled,activatedAt,lastSuccessAt) VALUES (1,1,?,?)",
        [new Date("2026-11-01T00:00:00Z"), new Date("2026-11-02T00:00:00Z")]
      );
      for (let id = 1; id <= count; id++) {
        await pool.execute(
          "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt) VALUES (?,?,?,?,?,?)",
          [
            `membership-enforcement-decision-v1:${id}`,
            "live",
            0,
            1,
            JSON.stringify({
              schemaVersion: 1,
              userId: malformed(id) ? 999999 : id,
              status: "deferred",
              reasonCode: "missing_records",
              triggerEventId: `EV_${id}`,
              evaluatedAt: at,
              failedAttempts: 3,
              outstandingCount: 1,
            }),
            new Date(Date.parse("2026-12-01T00:00:00Z") + id),
          ]
        );
      }
      // No actual provider/email calls: only the event-list read is simulated;
      // all account and outbox operations remain mocked in this fixture.
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (!url.includes("/events?"))
            throw new Error("No provider resource call allowed");
          return {
            ok: true,
            json: async () => ({
              events: [],
              meta: { cursors: { after: null } },
            }),
          };
        })
      );
    }
    async function decisions() {
      const [rows] = await pool.execute<any[]>(
        "SELECT datasetId,mode,ownerUserId,stateVersion,CAST(state AS CHAR) AS state,updatedAt FROM management_hq_datasets ORDER BY datasetId"
      );
      return rows;
    }
    async function control() {
      const [rows] = await pool.execute<any[]>(
        "SELECT lastSuccessAt,lastError,syncLockToken FROM membership_payment_control WHERE id = ?",
        [1]
      );
      return rows[0];
    }
    it.each(["malformed", "account failures"])(
      "actual oldest-50 SQL rotates a FULL persistent %s batch so the next bounded run reaches the later valid member",
      async kind => {
        await deferredFixture(51, id => kind === "malformed" && id <= 50);
        const before = await decisions();
        const healthy = (await control()).lastSuccessAt;
        m.process.mockImplementation(async id => {
          if (kind === "account failures" && id <= 50)
            throw new Error("persistent account review");
        });
        const error = kind === "malformed" ? "metadata" : "account review";
        await expect(reconcileMembershipPayments()).rejects.toThrow(error);
        expect(m.process).not.toHaveBeenCalledWith(51);
        expect(m.process).toHaveBeenCalledTimes(kind === "malformed" ? 0 : 50);
        const rotated = await decisions();
        const later = rotated.find(r => r.datasetId.endsWith(":51"));
        expect(
          rotated
            .filter(r => !r.datasetId.endsWith(":51"))
            .every(r => r.updatedAt > later.updatedAt)
        ).toBe(true);
        expect(rotated.map(({ updatedAt, ...decision }) => decision)).toEqual(
          before.map(({ updatedAt, ...decision }) => decision)
        );
        m.process.mockClear();
        await expect(reconcileMembershipPayments()).rejects.toThrow(error);
        expect(m.process).toHaveBeenNthCalledWith(1, 51);
        expect(m.process.mock.calls.length).toBeLessThanOrEqual(50);
        expect((await control()).lastSuccessAt).toEqual(healthy);
        expect((await control()).lastError).toContain(error);
      }
    );
    it("actual SELECT cannot starve valid middle between 25 persistent bad oldest and 25 bad newest", async () => {
      await deferredFixture(51, id => id !== 26);
      await expect(reconcileMembershipPayments()).rejects.toThrow(
        "Invalid deferred enforcement metadata"
      );
      expect(m.process.mock.calls).toEqual([[26]]);
      await expect(reconcileMembershipPayments()).rejects.toThrow("metadata");
      expect(m.process).toHaveBeenCalledTimes(2);
      expect(m.process).toHaveBeenNthCalledWith(2, 26);
      const after = await decisions();
      expect(
        after.every(r => r.updatedAt > new Date("2026-12-01T00:00:01Z"))
      ).toBe(true);
    });
    it("invalid exact shapes and oversized states rotate but remain byte-exact, unapproved and unrevised", async () => {
      await deferredFixture(5);
      const mutations = [
        { userId: 999999 },
        { unexpected: "remain exact" },
        { schemaVersion: 2 },
        { triggerEventId: null },
        { reasonCode: "x".repeat(9000) },
      ];
      const seeded = await decisions();
      for (const [n, mutation] of mutations.entries()) {
        await pool.execute(
          "UPDATE management_hq_datasets SET state = ? WHERE datasetId = ?",
          [
            JSON.stringify({ ...JSON.parse(seeded[n].state), ...mutation }),
            seeded[n].datasetId,
          ]
        );
      }
      const before = await decisions();
      const healthy = (await control()).lastSuccessAt;
      await expect(reconcileMembershipPayments()).rejects.toThrow("metadata");
      expect(m.process).not.toHaveBeenCalled();
      const after = await decisions();
      expect(after.map(({ updatedAt, ...r }) => r)).toEqual(
        before.map(({ updatedAt, ...r }) => r)
      );
      expect(after.every((r, n) => r.updatedAt > before[n].updatedAt)).toBe(
        true
      );
      expect((await control()).lastSuccessAt).toEqual(healthy);
    });
    it("timestamp CAS skips a new concurrent decision revision including its new trigger", async () => {
      await deferredFixture(1);
      const replacementTime = new Date("2026-12-02T00:00:00Z");
      m.process.mockImplementation(async () => {
        await pool.execute(
          "UPDATE management_hq_datasets SET stateVersion = ?,state = JSON_SET(state,?,?),updatedAt = ? WHERE datasetId = ?",
          [
            2,
            "$.triggerEventId",
            "CONCURRENT_NEW_TRIGGER",
            replacementTime,
            "membership-enforcement-decision-v1:1",
          ]
        );
      });
      expect(await reconcileMembershipPayments()).toMatchObject({
        status: "in_progress",
      });
      const [row] = await decisions();
      expect(row.stateVersion).toBe(2);
      expect(row.updatedAt).toEqual(replacementTime);
      expect(JSON.parse(row.state).triggerEventId).toBe(
        "CONCURRENT_NEW_TRIGGER"
      );
    });
    it.each(["replaced", "expired"])(
      "actual timestamp UPDATE is defeated by a %s lease between ownership check and CAS",
      async lease => {
        await deferredFixture(1);
        const before = await decisions();
        const healthy = (await control()).lastSuccessAt;
        const execute = db.execute.bind(db);
        // Still execute the actual SELECT and timestamp UPDATE against TiDB;
        // inject the race only after the pre-touch ownership check.
        const { MySqlDialect } = await import("drizzle-orm/mysql-core");
        const dialect = new MySqlDialect();
        vi.spyOn(db, "execute").mockImplementation(async statement => {
          if (
            dialect
              .sqlToQuery(statement)
              .sql.startsWith("UPDATE management_hq_datasets SET updatedAt")
          ) {
            await pool.execute(
              lease === "replaced"
                ? "UPDATE membership_payment_control SET syncLockToken = ? WHERE id = ?"
                : "UPDATE membership_payment_control SET syncLockedUntil = ? WHERE id = ?",
              [
                lease === "replaced"
                  ? "OTHER_OWNER"
                  : new Date("2026-01-01T00:00:00Z"),
                1,
              ]
            );
          }
          return execute(statement);
        });
        await expect(reconcileMembershipPayments()).rejects.toThrow(
          "lease lost"
        );
        expect(await decisions()).toEqual(before);
        expect((await control()).lastSuccessAt).toEqual(healthy);
        if (lease === "replaced")
          expect((await control()).syncLockToken).toBe("OTHER_OWNER");
      }
    );
    it("a failed native rotation write retains review failure and original health time", async () => {
      await deferredFixture(1);
      const healthy = (await control()).lastSuccessAt;
      m.process.mockImplementation(async () => {
        await pool.execute(
          "ALTER TABLE management_hq_datasets RENAME COLUMN updatedAt TO synthetic_missing_updated_at"
        );
      });
      try {
        await expect(reconcileMembershipPayments()).rejects.toThrow(
          "updatedAt"
        );
        expect((await control()).lastSuccessAt).toEqual(healthy);
        expect((await control()).lastError).toContain("updatedAt");
      } finally {
        await pool.execute(
          "ALTER TABLE management_hq_datasets RENAME COLUMN synthetic_missing_updated_at TO updatedAt"
        );
      }
    });
  }
);
