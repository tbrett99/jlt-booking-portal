import { createHash } from "node:crypto";
import type { Pool } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import {
  PrecheckError,
  type PrecheckWrite,
} from "../shared/commission-precheck";
import {
  createCommissionPrecheckStore,
  COMMISSION_PRECHECK_NAMESPACE,
  COMMISSION_PRECHECK_MAX_RECORD_BYTES,
  COMMISSION_PRECHECK_MAX_SOURCE_ROWS,
} from "./commission-precheck-store";

const AT = "2026-12-11T12:00:00.123Z";
const STAFF = { kind: "staff" as const, id: 7, name: "Synthetic Staff" };
const BOT = { kind: "bot" as const, id: 0, name: "JLT Grok Bot" };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const root = (id = 44) => `${COMMISSION_PRECHECK_NAMESPACE}:booking:${id}`;
const audit = (revision: number, id = 44) =>
  `${root(id)}:audit:${String(revision).padStart(10, "0")}`;
const KEY = `${COMMISSION_PRECHECK_NAMESPACE}:key`;
type Data = Record<string, unknown>;
type Row = {
  datasetId: string;
  mode: string;
  ownerUserId: number;
  stateVersion: number;
  state: string;
  updatedAtMs: number;
};
const booking = (id = 44): Data => ({
  id,
  agentId: 13,
  currentStage: "Added to PTS",
  ptsRef: `PTS-${id}`,
  crmRef: `ORB-${id}`,
  topdogRef: null,
  expectedCommission: "100.00",
  grossCost: "1000.00",
  orbitMarginPct: "10.000",
  commissionVat: null,
  isPersonalBooking: 0,
  commissionPreAuthorised: 0,
  reducedMarginApproved: 0,
  reducedMarginApprovedById: null,
  fnfVoucherUsed: 0,
  reimbursementsRequired: 0,
  reimbursementDocLateUpload: 0,
  suppliersAndDocsAddedToPts: 1,
  departureMs: Date.parse("2027-01-01T00:00:00.000Z"),
  finalPaymentMs: Date.parse("2026-12-11T23:00:00.000Z"),
  reducedMarginMs: null,
  reimbursementMs: null,
  reducedEvidenceHash: sha(""),
  reimbursementEvidenceHash: sha(""),
});
const orbit = (id = 44): Data => ({
  id: 90,
  bookingId: id,
  crmRef: `ORB-${id}`,
  currency: "GBP",
  grossBookingValue: "1000.00",
  totalNetCost: "900.00",
  netCostSubtotal: "900.00",
  netCostStatus: "complete",
  missingNetCostProducts: 0,
  grossMargin: "100.00",
  marginPct: "10.000",
  expectedCommission: "100.00",
  financialRevision: "orbit-rev-1",
  snapshotMs: Date.parse(AT) - 1000,
});
const remittance = (id = 1, bookingId = 44): Data => ({
  id,
  batchId: 1,
  bookingId,
  agentId: 13,
  ptsRef: `PTS-${bookingId}`,
  currency: "GBP",
  totalIn: "1000.00",
  totalOut: "900.00",
  sfi: null,
  safi: null,
  ptrc: null,
  pts: null,
  vatFromPts: "0.00",
  remittance: "100.00",
  vatFromPortal: null,
  remit80: "80.00",
  jlt20: "20.00",
  isMatched: 1,
  processingClaimId: null,
});
const note = (id = 1, bookingId = 44): Data => ({
  id,
  bookingId,
  authorId: 7,
  createdMs: Date.parse(AT) - 2000,
  contentBytes: 34,
  contentHash: sha("Private PTS confirmation evidence"),
});

/** Explicit transactional raw-SQL double. No imports of db.ts, application bootstrap,
 * providers, fixtures with real customers, network clients, or process environment. */
function fixture() {
  let rows = new Map<string, Row>(),
    tail = Promise.resolve();
  let nowUtc = AT,
    casMiss = false,
    releases = 0;
  let hook:
    | ((sql: string, params: unknown[]) => Promise<void> | void)
    | undefined;
  let failure: ((sql: string, params: unknown[]) => unknown) | undefined;
  let override: ((row: Row) => Data) | undefined;
  const bookings = new Map<number, Data>([[44, booking()]]),
    orbits = new Map<number, Data[]>();
  const claims = new Set<number>(),
    remittances: Data[] = [],
    items: Data[] = [],
    notes: Data[] = [],
    reimbursements: Data[] = [];
  const log: { sql: string; params: unknown[] }[] = [];
  const pool = {
    async execute(sql: string, params: unknown[] = []) {
      log.push({ sql, params });
      const error = failure?.(sql, params);
      if (error) throw error;
      if (
        !sql.startsWith("SELECT") ||
        !sql.includes("FROM management_hq_datasets") ||
        params[0] !== KEY
      )
        throw new Error("Unexpected direct-pool SQL");
      const row = rows.get(KEY);
      const result = row
        ? [
            {
              ...row,
              stateBytes: Buffer.byteLength(row.state),
              ...(override?.(row) ?? {}),
            },
          ]
        : [];
      await hook?.(sql, params);
      return [structuredClone(result), []];
    },
    async getConnection() {
      log.push({ sql: "CONNECT", params: [] });
      await hook?.("CONNECT", []);
      let tx: Map<string, Row> | undefined, unlock: (() => void) | undefined;
      return {
        async beginTransaction() {
          const previous = tail;
          tail = new Promise<void>(resolve => {
            unlock = resolve;
          });
          await previous;
          tx = structuredClone(rows);
          log.push({ sql: "BEGIN", params: [] });
          await hook?.("BEGIN", []);
        },
        async execute(sql: string, params: unknown[] = []) {
          log.push({ sql, params });
          const error = failure?.(sql, params);
          if (error) throw error;
          const data = tx ?? rows;
          const packet = (row: Row) => ({
            ...row,
            stateBytes: Buffer.byteLength(row.state, "utf8"),
            ...(override?.(row) ?? {}),
          });
          let result: unknown;
          if (sql === "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            result = { affectedRows: 0 };
          else if (sql.startsWith("SELECT CONCAT")) result = [{ nowUtc }];
          else if (
            sql.startsWith("SELECT") &&
            sql.includes("FROM bookings b")
          ) {
            const [id, finalLimit, departureLimit] = params;
            const b = bookings.get(Number(id));
            result =
              b &&
              ["Added to PTS", "Commission Ready for Review"].includes(
                String(b.currentStage)
              ) &&
              Number(b.finalPaymentMs) < Number(finalLimit) * 1000 &&
              (!b.commissionPreAuthorised ||
                Number(b.departureMs) < Number(departureLimit) * 1000) &&
              !claims.has(Number(id))
                ? [structuredClone(b)]
                : [];
          } else if (
            sql.startsWith("SELECT") &&
            sql.includes("FROM commission_claims")
          )
            result = claims.has(Number(params[0]))
              ? [{ id: 5, bookingId: params[0] }]
              : [];
          else if (
            sql.startsWith("SELECT") &&
            sql.includes("FROM orbit_financial_snapshots")
          )
            result = structuredClone(orbits.get(Number(params[0])) ?? []);
          else if (
            sql.startsWith("SELECT") &&
            sql.includes("FROM remittance_lines")
          )
            result = remittances
              .filter(
                r =>
                  r.bookingId === params[0] ||
                  (params[1] !== null && r.ptsRef === params[2])
              )
              .slice(0, COMMISSION_PRECHECK_MAX_SOURCE_ROWS + 1);
          else if (
            sql.startsWith("SELECT") &&
            sql.includes("FROM commission_remittance_items")
          )
            result = items
              .filter(
                r => r.bookingRef !== null && params.includes(r.bookingRef)
              )
              .slice(0, COMMISSION_PRECHECK_MAX_SOURCE_ROWS + 1);
          else if (sql.startsWith("SELECT") && sql.includes("FROM notes"))
            result = notes
              .filter(r => r.bookingId === params[0])
              .slice(0, COMMISSION_PRECHECK_MAX_SOURCE_ROWS + 1);
          else if (
            sql.startsWith("SELECT") &&
            sql.includes("FROM reimbursement_items")
          )
            result = reimbursements
              .filter(r => r.bookingId === params[0])
              .slice(0, COMMISSION_PRECHECK_MAX_SOURCE_ROWS + 1);
          else if (sql.startsWith("SELECT") && sql.includes("datasetId >= ?")) {
            result = Array.from(data.values())
              .filter(
                r =>
                  r.datasetId >= String(params[0]) &&
                  r.datasetId < String(params[1])
              )
              .sort((a, b) => b.datasetId.localeCompare(a.datasetId))
              .slice(0, 1)
              .map(packet);
          } else if (
            sql.startsWith("SELECT") &&
            sql.includes("FROM management_hq_datasets") &&
            sql.includes("WHERE datasetId = ?")
          ) {
            const row = data.get(String(params[0]));
            result = row ? [packet(row)] : [];
          } else if (sql.startsWith("INSERT INTO management_hq_datasets")) {
            const [datasetId, mode, ownerUserId, stateVersion, state, time] =
              params as [string, string, number, number, string, string];
            if (data.has(datasetId))
              throw { code: "ER_DUP_ENTRY", errno: 1062 };
            data.set(datasetId, {
              datasetId,
              mode,
              ownerUserId,
              stateVersion,
              state,
              updatedAtMs: Math.round(Number(time) * 1000),
            });
            result = { affectedRows: 1 };
          } else if (sql.startsWith("UPDATE management_hq_datasets")) {
            const [stateVersion, state, time, id, mode, owner, old] =
              params as [
                number,
                string,
                string,
                string,
                string,
                number,
                number,
              ];
            const row = data.get(id);
            if (
              casMiss ||
              !row ||
              row.stateVersion !== old ||
              row.mode !== mode ||
              row.ownerUserId !== owner
            )
              result = { affectedRows: 0 };
            else {
              data.set(id, {
                ...row,
                stateVersion,
                state,
                updatedAtMs: Math.round(Number(time) * 1000),
              });
              result = { affectedRows: 1 };
            }
          } else throw new Error(`Unexpected SQL shape: ${sql}`);
          await hook?.(sql, params);
          return [structuredClone(result), []];
        },
        async commit() {
          log.push({ sql: "COMMIT", params: [] });
          if (!tx) throw new Error("No transaction");
          rows = tx;
          tx = undefined;
          unlock?.();
          unlock = undefined;
          await hook?.("COMMIT", []);
        },
        async rollback() {
          log.push({ sql: "ROLLBACK", params: [] });
          tx = undefined;
          unlock?.();
          unlock = undefined;
          await hook?.("ROLLBACK", []);
        },
        release() {
          releases++;
          log.push({ sql: "RELEASE", params: [] });
        },
      };
    },
  } as unknown as Pool;
  return {
    pool,
    log,
    bookings,
    orbits,
    claims,
    remittances,
    items,
    notes,
    reimbursements,
    get rows() {
      return rows;
    },
    get releases() {
      return releases;
    },
    setNow(value: string) {
      nowUtc = value;
    },
    setHook(value: typeof hook) {
      hook = value;
    },
    setFailure(value: typeof failure) {
      failure = value;
    },
    setOverride(value: typeof override) {
      override = value;
    },
    setCasMiss(value: boolean) {
      casMiss = value;
    },
  };
}
async function input(
  store: ReturnType<typeof createCommissionPrecheckStore>,
  id = 44,
  patch: Partial<PrecheckWrite> = {}
): Promise<PrecheckWrite> {
  const row = (await store.read([id])).rows[0];
  return {
    booking_id: id,
    precheck_status: "hold",
    precheck_note: "Check retained PTS evidence",
    precheck_checked_at: AT,
    source_token: row.sourceFingerprint,
    expected_revision: row.revision,
    ...patch,
  };
}
async function seeded(actor = BOT) {
  const f = fixture(),
    store = createCommissionPrecheckStore(f.pool);
  const write = await input(store);
  await store.save([write], actor);
  f.log.length = 0;
  return { f, store, write };
}
const writes = (f: ReturnType<typeof fixture>) =>
  f.log.filter(l => /^(?:INSERT|UPDATE|DELETE|CREATE|ALTER)/.test(l.sql));
const expectCode = async (work: Promise<unknown>, code: string) =>
  expect(work).rejects.toMatchObject({
    name: "PrecheckError",
    code,
    message: code,
  });

describe("commission precheck isolated persistence", () => {
  it("reads bounded due IDs only and never seeds or reads key data", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    f.bookings.set(45, {
      ...booking(45),
      currentStage: "Commission Claimable",
    });
    f.bookings.set(46, booking(46));
    f.claims.add(46);
    const result = await store.read([46, 44, 45, 999]);
    expect(result).toEqual({
      asOf: AT,
      rows: [
        {
          bookingId: 44,
          revision: 0,
          sourceFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
          orbitRevision: null,
          ptsRef: "PTS-44",
          orbitRef: "ORB-44",
          record: null,
          displayStatus: "unchecked",
          staleReason: null,
        },
      ],
    });
    expect(writes(f)).toEqual([]);
    expect(f.rows.size).toBe(0);
    expect(f.log.some(l => l.params.includes(KEY))).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(
      /expectedCommission|grossCost|agentId|totalNetCost/
    );
  });
  it("uses current final-payment UTC-day and seven-departure-day eligibility without excluding personal bookings", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    f.bookings.get(44)!.isPersonalBooking = 1;
    expect((await store.read([44])).rows).toHaveLength(1);
    f.bookings.get(44)!.commissionPreAuthorised = 1;
    f.bookings.get(44)!.departureMs = Date.parse("2026-12-04T23:59:59.000Z");
    expect((await store.read([44])).rows).toHaveLength(1);
    f.bookings.get(44)!.departureMs = Date.parse("2026-12-05T00:00:00.000Z");
    expect((await store.read([44])).rows).toHaveLength(0);
    f.bookings.get(44)!.commissionPreAuthorised = 0;
    f.bookings.get(44)!.finalPaymentMs = Date.parse("2026-12-12T00:00:00.000Z");
    expect((await store.read([44])).rows).toHaveLength(0);
    const q = f.log.find(l => l.sql.includes("FROM bookings b"))!;
    expect(q.sql).toContain("NOT EXISTS (SELECT 1 FROM commission_claims");
    expect(q.params.slice(1).every(p => typeof p === "string")).toBe(true);
  });
  it("persists one isolated current and immutable audit, canonical server receipt and derived author", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    const write = await input(store, 44, {
      precheck_checked_at: "2026-12-11T11:50:00Z",
    });
    const [saved] = await store.save([write], STAFF);
    expect(saved.record).toMatchObject({
      checkedAt: "2026-12-11T11:50:00.000Z",
      receivedAt: AT,
      checkedBy: STAFF.name,
      actorKind: "staff",
      ptsSummary: null,
      ptsObservedAt: null,
      revision: 1,
    });
    expect(Array.from(f.rows.keys())).toEqual([root(), audit(1)]);
    for (const row of Array.from(f.rows.values())) {
      expect(row).toMatchObject({
        mode: "live",
        ownerUserId: 0,
        stateVersion: 1,
        updatedAtMs: Date.parse(AT),
      });
      expect(row.datasetId.length).toBeLessThanOrEqual(120);
      expect(Buffer.byteLength(row.state)).toBeLessThanOrEqual(
        COMMISSION_PRECHECK_MAX_RECORD_BYTES
      );
      expect(row.state).not.toMatch(
        /expectedCommission|grossCost|totalNetCost/
      );
    }
    expect(
      (await createCommissionPrecheckStore(f.pool).read([44])).rows[0]
    ).toEqual(saved);
  });
  it("supports the exact dedicated HTTP bot identity id zero across save, retry and store recreation", async () => {
    const { f, store, write } = await seeded();
    const saved = (await store.read([44])).rows[0];
    expect(saved.record).toMatchObject({
      actorKind: "bot",
      checkedBy: "JLT Grok Bot",
    });
    expect(JSON.parse(f.rows.get(root())!.state).actorId).toBe(0);
    expect(JSON.parse(f.rows.get(audit(1))!.state).actorId).toBe(0);
    expect(
      (await createCommissionPrecheckStore(f.pool).read([44])).rows[0]
    ).toEqual(saved);
    expect(
      (
        await store.save([write], { kind: "bot", id: 0, name: "JLT Grok Bot" })
      )[0]
    ).toEqual(saved);
    expect(writes(f)).toHaveLength(0);
  });
  it.each(["staff-zero", "bot-positive"])(
    "persisted actor ID must match actor kind: %s",
    async type => {
      const { f, store } = await seeded();
      for (const row of Array.from(f.rows.values())) {
        const value = JSON.parse(row.state);
        if (type === "staff-zero") value.record.actorKind = "staff";
        else value.actorId = 9;
        row.state = JSON.stringify(value);
      }
      await expectCode(store.read([44]), "UNAVAILABLE");
    }
  );
  it("exact retry includes actor and the request's previous revision, adding no audit or revision", async () => {
    const { f, store, write } = await seeded();
    expect((await store.save([write], BOT))[0].revision).toBe(1);
    expect(writes(f)).toHaveLength(0);
    await expectCode(
      store.save([{ ...write, precheck_note: "Different result" }], BOT),
      "REVISION_CONFLICT"
    );
    await expectCode(
      store.save([write], { ...BOT, name: "Different author" }),
      "REVISION_CONFLICT"
    );
    await expectCode(store.save([write], { ...STAFF }), "REVISION_CONFLICT");
  });
  it("a new request at the current revision is a new audit, even for identical advisory values", async () => {
    const { f, store, write } = await seeded();
    const first = f.rows.get(audit(1))!.state;
    const [saved] = await store.save([{ ...write, expected_revision: 1 }], BOT);
    expect(saved.revision).toBe(2);
    expect(f.rows.get(audit(1))!.state).toBe(first);
    expect(f.rows.has(audit(2))).toBe(true);
    expect(
      writes(f).every(
        l =>
          l.sql.startsWith("INSERT INTO management_hq_datasets") ||
          (l.sql.startsWith("UPDATE management_hq_datasets") &&
            !String(l.params[3]).includes(":audit:"))
      )
    ).toBe(true);
  });
  it("staff can correct a bot; stale later bots cannot overwrite staff; unchecked staff resets release ownership", async () => {
    const { f, store, write } = await seeded();
    await store.save(
      [{ ...write, expected_revision: 1, precheck_note: "Staff correction" }],
      STAFF
    );
    await expectCode(store.save([write], BOT), "STAFF_OWNED");
    await expectCode(
      store.save([{ ...write, expected_revision: 2 }], BOT),
      "STAFF_OWNED"
    );
    const reset = {
      ...write,
      expected_revision: 2,
      precheck_status: "unchecked" as const,
      precheck_note: "Reset",
    };
    expect((await store.save([reset], STAFF))[0].displayStatus).toBe(
      "unchecked"
    );
    expect(
      (await store.save([{ ...write, expected_revision: 3 }], BOT))[0].revision
    ).toBe(4);
    expect(f.rows.get(audit(2))!.state).toContain("Staff correction");
  });
  it("rejects older checkedAt even with a current revision and accepts a staff correction", async () => {
    const { store, write } = await seeded();
    await expectCode(
      store.save(
        [
          {
            ...write,
            expected_revision: 1,
            precheck_checked_at: "2026-12-11T11:59:59.000Z",
          },
        ],
        STAFF
      ),
      "REVISION_CONFLICT"
    );
    expect(
      (
        await store.save(
          [{ ...write, expected_revision: 1, precheck_note: "Corrected" }],
          STAFF
        )
      )[0].revision
    ).toBe(2);
  });
  it("validates shared READY recent PTS observation and separates advisory data from payment state", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      write = await input(store);
    await expectCode(
      store.save([{ ...write, precheck_status: "ready" }], BOT),
      "INPUT_INVALID"
    );
    const [saved] = await store.save(
      [
        {
          ...write,
          precheck_status: "ready",
          precheck_pts_summary: "PTS observed separately",
          precheck_pts_observed_at: "2026-12-11T11:59:00Z",
        },
      ],
      BOT
    );
    expect(saved.displayStatus).toBe("ready");
    expect(f.bookings.get(44)!.currentStage).toBe("Added to PTS");
    expect(f.claims.size).toBe(0);
  });
  it.each([
    { precheck_checked_at: "2026-12-11T12:01:00.124Z" },
    { precheck_checked_at: "2026-12-10T12:00:00.122Z" },
    { precheck_pts_observed_at: "2026-12-11T12:00:00.124Z" },
    { precheck_pts_observed_at: "2026-12-10T12:00:00.122Z" },
    { precheck_checked_at: "2026-12-11T12:00:00+01:00" },
    { precheck_note: "a".repeat(241) },
    { precheck_note: "unsafe\nline" },
    { precheck_pts_summary: "x".repeat(241) },
    { expected_revision: -1 },
    { source_token: "x".repeat(64) },
    { checkedBy: "Forged Author" },
  ])("rejects malformed or unsafe DTO/time input %#", async patch => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      write = await input(store);
    await expectCode(
      store.save([{ ...write, ...patch }], BOT),
      "INPUT_INVALID"
    );
    expect(writes(f)).toHaveLength(0);
  });
  it("validates batch uniqueness/limits, IDs, actor shape and trims notes through the shared schema", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      write = await input(store);
    await expectCode(store.save([], BOT), "INPUT_INVALID");
    await expectCode(store.save([write, write], BOT), "INPUT_INVALID");
    await expectCode(
      store.save(
        Array.from({ length: 101 }, (_, i) => ({
          ...write,
          booking_id: i + 1,
        })),
        BOT
      ),
      "INPUT_INVALID"
    );
    await expectCode(store.read([]), "INPUT_INVALID");
    await expectCode(store.read([44, 44]), "INPUT_INVALID");
    await expectCode(store.read([0]), "INPUT_INVALID");
    await expectCode(
      store.read(Array.from({ length: 2001 }, (_, i) => i + 1)),
      "INPUT_INVALID"
    );
    await expectCode(store.save([write], { ...STAFF, id: 0 }), "INPUT_INVALID");
    await expectCode(store.save([write], { ...BOT, id: 9 }), "INPUT_INVALID");
    await expectCode(
      store.save([write], { ...BOT, extra: 1 } as typeof BOT),
      "INPUT_INVALID"
    );
    expect(
      (await store.save([{ ...write, precheck_note: "  plain  " }], BOT))[0]
        .record!.note
    ).toBe("plain");
  });
  it("captures caller data before asynchronous authority checks", async () => {
    const f = fixture(),
      baseline = createCommissionPrecheckStore(f.pool),
      write = await input(baseline);
    const actor = { ...BOT };
    const guard = vi.fn(async () => {
      write.precheck_note = "mutated";
      actor.name = "mutated";
    });
    const [saved] = await createCommissionPrecheckStore(f.pool, { guard }).save(
      [write],
      actor
    );
    expect(saved.record).toMatchObject({
      note: "Check retained PTS evidence",
      checkedBy: "JLT Grok Bot",
    });
  });
  it("atomic multi-ID batches lock bookings/source/current in ascending order and rollback the entire batch", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    f.bookings.set(22, booking(22));
    const a = await input(store, 44),
      b = await input(store, 22);
    f.log.length = 0;
    await expectCode(
      store.save([a, { ...b, expected_revision: 1 }], BOT),
      "REVISION_CONFLICT"
    );
    expect(f.rows.size).toBe(0);
    expect(
      f.log.filter(l => l.sql.includes("FROM bookings b")).map(l => l.params[0])
    ).toEqual([22, 44]);
    expect(
      f.log
        .filter(
          l => l.sql.startsWith("SELECT") && !l.sql.startsWith("SELECT CONCAT")
        )
        .every(l => l.sql.endsWith("FOR UPDATE"))
    ).toBe(true);
    expect(f.log.some(l => l.sql === "ROLLBACK")).toBe(true);
    const result = await store.save([a, b], BOT);
    expect(result.map(r => r.bookingId)).toEqual([22, 44]);
  });
  it("rolls back a first booking write if a later batch member is invalid", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    f.bookings.set(45, booking(45));
    const a = await input(store),
      b = await input(store, 45);
    await expectCode(
      store.save([a, { ...b, precheck_status: "ready" }], BOT),
      "INPUT_INVALID"
    );
    expect(f.rows.size).toBe(0);
    expect(writes(f)).toHaveLength(2);
  });
  it("concurrent same-revision conflicting submissions produce one winner", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      write = await input(store);
    const result = await Promise.allSettled([
      store.save([write], BOT),
      store.save([{ ...write, precheck_note: "Different" }], BOT),
    ]);
    expect(result.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const rejected = result.find(
      r => r.status === "rejected"
    ) as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "REVISION_CONFLICT" });
    expect(f.rows.size).toBe(2);
  });
  it("create unique conflicts and update CAS misses are safe conflicts, never upserts", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      write = await input(store);
    f.setFailure(sql =>
      sql.startsWith("INSERT")
        ? { code: "ER_DUP_ENTRY", errno: 1062 }
        : undefined
    );
    await expectCode(store.save([write], BOT), "REVISION_CONFLICT");
    expect(f.rows.size).toBe(0);
    f.setFailure(undefined);
    await store.save([write], BOT);
    f.setCasMiss(true);
    await expectCode(
      store.save(
        [{ ...write, expected_revision: 1, precheck_note: "New" }],
        BOT
      ),
      "REVISION_CONFLICT"
    );
    expect(f.rows.size).toBe(2);
    expect(f.log.some(l => /ON DUPLICATE|REPLACE INTO/.test(l.sql))).toBe(
      false
    );
  });
  it("source mutation makes prior advisory stale and rejects a write against an old token", async () => {
    const { f, store, write } = await seeded();
    f.bookings.get(44)!.expectedCommission = "110.00";
    const row = (await store.read([44])).rows[0];
    expect(row.displayStatus).toBe("stale");
    expect(row.staleReason).toContain("File data changed");
    await expectCode(
      store.save([{ ...write, expected_revision: 1 }], BOT),
      "SOURCE_CHANGED"
    );
    expect(f.rows.size).toBe(2);
  });
  it.each([
    "ptsRef",
    "crmRef",
    "currentStage",
    "agentId",
    "expectedCommission",
    "grossCost",
    "finalPaymentMs",
    "departureMs",
    "reducedMarginApproved",
    "commissionPreAuthorised",
    "reimbursementsRequired",
  ])("hashes relevant booking field %s", async field => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      before = (await store.read([44])).rows[0].sourceFingerprint;
    const b = f.bookings.get(44)!;
    const values: Data = {
      ptsRef: "NEW-PTS",
      crmRef: "NEW-ORB",
      currentStage: "Commission Ready for Review",
      agentId: 14,
      expectedCommission: "99.00",
      grossCost: "999.00",
      finalPaymentMs: Number(b.finalPaymentMs) - 1000,
      departureMs: Number(b.departureMs) - 1000,
      reducedMarginApproved: 1,
      commissionPreAuthorised: 1,
      reimbursementsRequired: 1,
    };
    if (field === "commissionPreAuthorised")
      b.departureMs = Date.parse("2026-12-01T00:00:00Z");
    b[field] = values[field];
    expect((await store.read([44])).rows[0].sourceFingerprint).not.toBe(before);
  });
  it("source hashes are deterministic across driver scalar formatting/key order and include Orbit snapshot/revision", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    f.orbits.set(44, [orbit()]);
    const first = (await store.read([44])).rows[0];
    const b = f.bookings.get(44)!;
    f.bookings.set(44, Object.fromEntries(Object.entries(b).reverse()));
    f.bookings.get(44)!.id = "44";
    f.bookings.get(44)!.expectedCommission = "100.000";
    expect((await store.read([44])).rows[0].sourceFingerprint).toBe(
      first.sourceFingerprint
    );
    f.orbits.get(44)![0].financialRevision = "orbit-rev-2";
    const second = (await store.read([44])).rows[0];
    expect(second.sourceFingerprint).not.toBe(first.sourceFingerprint);
    expect(second.orbitRevision).toBe("orbit-rev-2");
    f.orbits.get(44)![0].grossBookingValue = "1001.00";
    expect((await store.read([44])).rows[0].sourceFingerprint).not.toBe(
      second.sourceFingerprint
    );
    expect(JSON.stringify(second)).not.toContain("grossBookingValue");
  });
  it("hashes retained remittance financial rows, ref-matched legacy evidence and private notes without exposing contents", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      first = (await store.read([44])).rows[0].sourceFingerprint;
    f.remittances.push(remittance());
    const second = (await store.read([44])).rows[0].sourceFingerprint;
    expect(second).not.toBe(first);
    f.remittances[0].totalOut = "901.00";
    const third = (await store.read([44])).rows[0].sourceFingerprint;
    expect(third).not.toBe(second);
    f.items.push({
      id: 1,
      remittanceId: 1,
      agentId: 13,
      bookingRef: "PTS-44",
      amount: "20.00",
      descriptionHash: sha("Retained evidence"),
    });
    const fourth = (await store.read([44])).rows[0].sourceFingerprint;
    expect(fourth).not.toBe(third);
    f.notes.push(note());
    const row = (await store.read([44])).rows[0];
    expect(row.sourceFingerprint).not.toBe(fourth);
    const noteQuery = f.log.find(l => l.sql.includes("FROM notes"))!;
    expect(noteQuery.sql).toContain("SHA2(CAST(content AS BINARY),256)");
    expect(noteQuery.sql).toContain("isInternal = 1 AND tag = 'Commissions'");
    expect(JSON.stringify(row)).not.toMatch(
      /Private PTS|contentHash|contentBytes|amount|totalOut/
    );
    f.notes[0].contentHash = sha("Corrected evidence");
    expect((await store.read([44])).rows[0].sourceFingerprint).not.toBe(
      row.sourceFingerprint
    );
  });
  it("retained reimbursement financial/state evidence invalidates the source", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      first = (await store.read([44])).rows[0].sourceFingerprint;
    f.reimbursements.push({
      id: 1,
      bookingId: 44,
      agentId: 13,
      amount: "20.00",
      status: "pending",
      isLate: 0,
      jltCompanyCard: 0,
      scheduledMs: null,
      paidMs: null,
      actionedMs: null,
    });
    const second = (await store.read([44])).rows[0].sourceFingerprint;
    expect(second).not.toBe(first);
    f.reimbursements[0].status = "paid";
    expect((await store.read([44])).rows[0].sourceFingerprint).not.toBe(second);
  });
  it("source row-limit overflow fails closed instead of truncating a digest", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    f.remittances.push(
      ...Array.from(
        { length: COMMISSION_PRECHECK_MAX_SOURCE_ROWS + 1 },
        (_, i) => remittance(i + 1)
      )
    );
    await expectCode(store.read([44]), "UNAVAILABLE");
    expect(
      f.log.find(l => l.sql.includes("FROM remittance_lines"))!.sql
    ).toContain(`LIMIT ${COMMISSION_PRECHECK_MAX_SOURCE_ROWS + 1}`);
    expect(writes(f)).toHaveLength(0);
  });
  it.each([
    "booking",
    "orbit",
    "note",
    "remittance",
    "duplicateOrbit",
    "oversizedNote",
  ])("corrupt %s source fails closed", async type => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    if (type === "booking") f.bookings.get(44)!.expectedCommission = "NaN";
    if (type === "orbit")
      f.orbits.set(44, [{ ...orbit(), netCostStatus: "unknown" }]);
    if (type === "duplicateOrbit")
      f.orbits.set(44, [orbit(), { ...orbit(), id: 91 }]);
    if (type === "note") f.notes.push({ ...note(), contentHash: "bad" });
    if (type === "oversizedNote")
      f.notes.push({ ...note(), contentBytes: 64 * 1024 + 1 });
    if (type === "remittance")
      f.remittances.push({ ...remittance(), totalIn: "Infinity" });
    await expectCode(store.read([44]), "UNAVAILABLE");
  });
  it("advisory age uses shared stale display and unchecked never implies ready", async () => {
    const { f, store } = await seeded();
    f.setNow("2026-12-12T12:00:00.124Z");
    expect((await store.read([44])).rows[0]).toMatchObject({
      displayStatus: "stale",
      staleReason: "Check is over 24 hours old — recheck required.",
    });
  });
  it("queue removal rejects writes but does not delete historical advisory records", async () => {
    const { f, store, write } = await seeded();
    f.claims.add(44);
    expect((await store.read([44])).rows).toHaveLength(0);
    await expectCode(
      store.save([{ ...write, expected_revision: 1 }], STAFF),
      "NOT_DUE"
    );
    expect(f.rows.size).toBe(2);
  });
  it.each([
    "missingAudit",
    "missingCurrent",
    "futureAudit",
    "alteredAudit",
    "wrongMode",
    "wrongOwner",
    "wrongVersion",
    "wrongTimestamp",
    "oversize",
    "badJson",
    "badRecord",
  ])(
    "corrupt persisted %s fails closed without repairing records",
    async type => {
      const { f, store } = await seeded();
      if (type === "missingAudit") f.rows.delete(audit(1));
      if (type === "missingCurrent") f.rows.delete(root());
      if (type === "futureAudit") {
        const r = f.rows.get(audit(1))!;
        f.rows.set(audit(2), { ...r, datasetId: audit(2) });
      }
      if (type === "alteredAudit") {
        const r = f.rows.get(audit(1))!,
          v = JSON.parse(r.state);
        v.record.note = "Tampered";
        r.state = JSON.stringify(v);
      }
      if (type === "wrongMode") f.rows.get(root())!.mode = "sample";
      if (type === "wrongOwner") f.rows.get(root())!.ownerUserId = 7;
      if (type === "wrongVersion") f.rows.get(root())!.stateVersion = 2;
      if (type === "wrongTimestamp") f.rows.get(root())!.updatedAtMs++;
      if (type === "oversize")
        f.setOverride(() => ({
          stateBytes: COMMISSION_PRECHECK_MAX_RECORD_BYTES + 1,
          state: null,
        }));
      if (type === "badJson") f.rows.get(root())!.state = "{";
      if (type === "badRecord") {
        const r = f.rows.get(root())!,
          v = JSON.parse(r.state);
        v.record.actorKind = "other";
        r.state = JSON.stringify(v);
      }
      await expectCode(store.read([44]), "UNAVAILABLE");
      expect(writes(f)).toHaveLength(0);
    }
  );
  it("DB read failure reports unavailable, not empty or unchecked; errors contain no SQL details", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    f.setFailure(sql =>
      sql.includes("FROM bookings")
        ? new Error("Private database credentials and SQL")
        : undefined
    );
    await expectCode(store.read([44]), "UNAVAILABLE");
    expect(f.log.some(l => l.sql === "ROLLBACK")).toBe(true);
    expect(f.releases).toBe(1);
  });
  it("a failing audit insert rolls back current, never reports partial success", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      write = await input(store);
    f.setFailure((sql, params) =>
      sql.startsWith("INSERT") && String(params[0]).includes(":audit:")
        ? new Error("disk")
        : undefined
    );
    await expectCode(store.save([write], BOT), "UNAVAILABLE");
    expect(f.rows.size).toBe(0);
  });
  it.each(["CONNECT", "BEGIN", "read", "INSERT", "COMMIT"])(
    "fresh guard revocation at %s fails closed and latches",
    async stage => {
      const f = fixture(),
        base = createCommissionPrecheckStore(f.pool),
        write = await input(base);
      let active = true;
      f.setHook(sql => {
        if (
          sql === stage ||
          (stage === "read" && sql.includes("FROM bookings")) ||
          (stage === "INSERT" && sql.startsWith("INSERT"))
        )
          active = false;
      });
      const guard = vi.fn(async () => {
        if (!active) throw new Error("Denied");
      });
      const store = createCommissionPrecheckStore(f.pool, { guard });
      await expectCode(store.save([write], BOT), "AUTH_DENIED");
      if (stage !== "COMMIT") expect(f.rows.size).toBe(0);
      else expect(f.rows.size).toBe(2);
      active = true;
      const count = f.log.length;
      await expectCode(store.read([44]), "AUTH_DENIED");
      expect(f.log).toHaveLength(count);
      expect(f.releases).toBeGreaterThanOrEqual(2);
    }
  );
  it("fresh guard checks immediately before commit and rolls back on denial", async () => {
    const f = fixture(),
      base = createCommissionPrecheckStore(f.pool),
      write = await input(base);
    let callsAfterAudit = 0,
      audited = false;
    f.log.length = 0;
    f.setHook((sql, params) => {
      if (sql.startsWith("INSERT") && String(params[0]).includes(":audit:"))
        audited = true;
    });
    const store = createCommissionPrecheckStore(f.pool, {
      guard: async () => {
        if (audited && ++callsAfterAudit === 2)
          throw new Error("Denied before commit");
      },
    });
    await expectCode(store.save([write], BOT), "AUTH_DENIED");
    expect(f.rows.size).toBe(0);
    expect(f.log.some(l => l.sql === "COMMIT")).toBe(false);
  });
  it("uncertain commit and rollback failures report unavailable without an automatic retry", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      write = await input(store);
    f.log.length = 0;
    f.setHook(sql => {
      if (sql === "COMMIT") throw new Error("lost ack");
    });
    await expectCode(store.save([write], BOT), "UNAVAILABLE");
    expect(f.rows.size).toBe(2);
    expect(f.log.filter(l => l.sql === "COMMIT")).toHaveLength(1);
    f.setHook(sql => {
      if (sql === "ROLLBACK") throw new Error("rollback failed");
    });
    f.setFailure(sql =>
      sql.includes("FROM bookings") ? new Error("read failed") : undefined
    );
    await expectCode(store.read([44]), "UNAVAILABLE");
  });
  it("rejects corrupt server time and receipt clock regression", async () => {
    const { f, store, write } = await seeded();
    f.setNow("not a UTC date");
    await expectCode(store.read([44]), "UNAVAILABLE");
    f.setNow("2026-12-11T12:00:00.122Z");
    await expectCode(
      store.save([{ ...write, expected_revision: 1 }], STAFF),
      "UNAVAILABLE"
    );
  });
});

describe("dedicated precheck API key dataset", () => {
  it("missing key fails closed and info/read never seed", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    expect(await store.keyInfo()).toEqual({
      configured: false,
      createdAt: null,
      prefix: null,
    });
    expect(await store.verifyKey(`cp_${"a".repeat(43)}`)).toBeNull();
    expect(writes(f)).toHaveLength(0);
  });
  it("rotates 32 random secret bytes, returns once, persists SHA256 only, and invalidates the prior key", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      first = await store.rotateKey(7);
    expect(first.apiKey).toMatch(/^cp_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(first.apiKey.slice(3), "base64url")).toHaveLength(32);
    expect(first).toMatchObject({
      createdAt: AT,
      prefix: first.apiKey.slice(0, 11),
    });
    expect(await store.verifyKey(first.apiKey)).toEqual({
      fingerprint: sha(first.apiKey),
      revision: 1,
    });
    expect(await store.keyInfo()).toEqual({
      configured: true,
      createdAt: AT,
      prefix: first.prefix,
    });
    expect(f.rows.get(KEY)!.state).toContain(sha(first.apiKey));
    expect(f.rows.get(KEY)!.state).not.toContain(first.apiKey);
    expect(JSON.stringify(f.log)).not.toContain(first.apiKey);
    const second = await createCommissionPrecheckStore(f.pool).rotateKey(8);
    expect(second.apiKey).not.toBe(first.apiKey);
    expect(await store.verifyKey(first.apiKey)).toBeNull();
    expect(await store.verifyKey(second.apiKey)).toEqual({
      fingerprint: sha(second.apiKey),
      revision: 2,
    });
    expect(f.rows.size).toBe(1);
    expect(f.rows.get(KEY)!.ownerUserId).toBe(0);
    expect(
      f.log
        .filter(l => l.sql.startsWith("UPDATE"))
        .every(l => l.params[3] === KEY)
    ).toBe(true);
  });
  it("verification is one bounded fresh SELECT without connection acquisition or transaction", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool),
      secret = await store.rotateKey(7);
    f.log.length = 0;
    expect(await store.verifyKey(secret.apiKey)).toEqual({
      fingerprint: sha(secret.apiKey),
      revision: 1,
    });
    expect(f.log).toHaveLength(1);
    expect(f.log[0]).toMatchObject({
      sql: expect.stringContaining("WHERE datasetId = ?"),
      params: [KEY],
    });
    expect(f.log[0].sql).toContain(
      `<= ${COMMISSION_PRECHECK_MAX_RECORD_BYTES}`
    );
  });
  it("a key-guarded bot batch uses one main transaction, not nested authority transactions", async () => {
    const f = fixture(),
      verifier = createCommissionPrecheckStore(f.pool),
      secret = await verifier.rotateKey(7);
    const write = await input(verifier);
    f.log.length = 0;
    const guarded = createCommissionPrecheckStore(f.pool, {
      guard: async () => {
        const verified = await verifier.verifyKey(secret.apiKey);
        if (!verified || verified.revision !== 1) throw new Error("Denied");
      },
    });
    expect(
      (
        await guarded.save([write], {
          kind: "bot",
          id: 0,
          name: "JLT Grok Bot",
        })
      )[0].revision
    ).toBe(1);
    expect(f.log.filter(l => l.sql === "BEGIN")).toHaveLength(1);
    expect(f.log.filter(l => l.sql === "COMMIT")).toHaveLength(1);
    expect(f.log.filter(l => l.sql === "CONNECT")).toHaveLength(1);
    expect(f.log.filter(l => l.params[0] === KEY).length).toBeGreaterThan(1);
  });
  it("verification checks authority after a fresh SELECT and fails closed on read errors", async () => {
    const f = fixture(),
      base = createCommissionPrecheckStore(f.pool),
      secret = await base.rotateKey(7);
    let active = true;
    const store = createCommissionPrecheckStore(f.pool, {
      guard: async () => {
        if (!active) throw new Error("Denied");
      },
    });
    f.setHook((sql, params) => {
      if (sql.startsWith("SELECT") && params[0] === KEY) active = false;
    });
    await expectCode(store.verifyKey(secret.apiKey), "AUTH_DENIED");
    active = true;
    f.setHook(undefined);
    await expectCode(store.verifyKey(secret.apiKey), "AUTH_DENIED");
    f.setFailure(sql =>
      sql.includes("FROM management_hq_datasets")
        ? new Error("DB unavailable")
        : undefined
    );
    await expectCode(base.verifyKey(secret.apiKey), "UNAVAILABLE");
  });
  it.each(["", "cp_wrong", "x".repeat(129), `cp_${"!".repeat(43)}`, null, 17])(
    "invalid or oversized credential %# fails closed without DB lookup",
    async raw => {
      const f = fixture(),
        store = createCommissionPrecheckStore(f.pool);
      expect(await store.verifyKey(raw as string)).toBeNull();
      expect(f.log).toHaveLength(0);
    }
  );
  it("same-shaped wrong credential returns null and corrupt key is unavailable", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    await store.rotateKey(7);
    expect(await store.verifyKey(`cp_${"z".repeat(43)}`)).toBeNull();
    const row = f.rows.get(KEY)!,
      value = JSON.parse(row.state);
    value.fingerprint = "a";
    row.state = JSON.stringify(value);
    await expectCode(store.keyInfo(), "UNAVAILABLE");
    await expectCode(store.verifyKey(`cp_${"z".repeat(43)}`), "UNAVAILABLE");
  });
  it("rotation is guarded transactionally and denial before commit preserves the old hash", async () => {
    const f = fixture(),
      base = createCommissionPrecheckStore(f.pool),
      old = await base.rotateKey(7),
      state = f.rows.get(KEY)!.state;
    let active = true;
    f.setHook(sql => {
      if (sql.startsWith("UPDATE")) active = false;
    });
    const store = createCommissionPrecheckStore(f.pool, {
      guard: async () => {
        if (!active) throw new Error("Denied");
      },
    });
    await expectCode(store.rotateKey(8), "AUTH_DENIED");
    expect(f.rows.get(KEY)!.state).toBe(state);
    f.setHook(undefined);
    expect(await base.verifyKey(old.apiKey)).toMatchObject({ revision: 1 });
    await expectCode(store.keyInfo(), "AUTH_DENIED");
  });
  it("invalid rotation actor and denied guard fail before generating/persisting credentials", async () => {
    const f = fixture(),
      store = createCommissionPrecheckStore(f.pool);
    await expectCode(store.rotateKey(0), "INPUT_INVALID");
    const denied = createCommissionPrecheckStore(f.pool, {
      guard: async () => {
        throw new Error("Denied");
      },
    });
    await expectCode(denied.rotateKey(7), "AUTH_DENIED");
    await expectCode(denied.verifyKey(""), "AUTH_DENIED");
    expect(f.rows.size).toBe(0);
  });
});
