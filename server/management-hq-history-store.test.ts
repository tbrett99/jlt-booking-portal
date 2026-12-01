import type { Pool } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import {
  HQ_HISTORY_DEFINITIONS,
  HQ_HISTORY_MAX_REVISION,
  HQ_HISTORY_MAX_RECORD_BYTES,
  HqHistoryError,
  emptyHqHistoricalBaseline,
  editableHqHistoryMonths,
  type HqHistorySaveInput,
} from "../shared/management-hq-history";
import { createHqHistoryStore } from "./management-hq-history-store";
type Row = {
  datasetId: string;
  mode: string;
  ownerUserId: number;
  stateVersion: number;
  state: string;
  updatedAtMs: number;
};
const root = "hq-history-v1:2026";
const auditId = (revision: number) =>
  `${root}:audit:${String(revision).padStart(10, "0")}`;
const input = (expectedRevision: number | null = null): HqHistorySaveInput => {
  const months = editableHqHistoryMonths(emptyHqHistoricalBaseline().months);
  months[0].grossSales = {
    ...months[0].grossSales,
    value: "100.00",
    status: "user_confirmed",
    coverage: "full_month",
    definitionVersion: HQ_HISTORY_DEFINITIONS.grossSales,
    sourceReference: "Legacy report January",
  };
  months[0].grossProfit = {
    ...months[0].grossProfit,
    value: "-1.25",
    status: "user_confirmed",
    coverage: "full_month",
    definitionVersion: HQ_HISTORY_DEFINITIONS.grossProfit,
    sourceReference: "Legacy report January",
  };
  months[0].bookingCount = {
    ...months[0].bookingCount,
    value: 0,
    status: "user_confirmed",
    coverage: "full_month",
    definitionVersion: HQ_HISTORY_DEFINITIONS.bookingCount,
    sourceReference: "Legacy report January",
  };
  return {
    year: 2026,
    expectedRevision,
    months,
    reason: "Reviewed source report",
    actorId: 7,
  };
};
/** Transactional SQL test double: no real database, environment lookup or production fixture import. */
function fixture() {
  let rows = new Map<string, Row>();
  let tail = Promise.resolve();
  let nowUtc = "2026-11-28T18:45:00.123Z";
  const log: { sql: string; params: unknown[] }[] = [];
  let hook:
    | ((sql: string, params: unknown[]) => Promise<void> | void)
    | undefined;
  let overrides: ((row: Row) => Record<string, unknown>) | undefined;
  let failure: ((sql: string, params: unknown[]) => unknown) | undefined;
  let casMiss = false;
  let releases = 0;
  const pool = {
    async getConnection() {
      log.push({ sql: "CONNECT", params: [] });
      await hook?.("CONNECT", []);
      let tx: Map<string, Row> | undefined;
      let unlock: (() => void) | undefined;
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
          const err = failure?.(sql, params);
          if (err) throw err;
          const data = tx ?? rows;
          let result: unknown;
          const packet = (row: Row) => ({
            ...row,
            stateBytes: Buffer.byteLength(row.state),
            ...(overrides?.(row) ?? {}),
          });
          if (sql.startsWith("SELECT CONCAT")) result = [{ nowUtc }];
          else if (sql.startsWith("SELECT") && sql.includes("datasetId >=")) {
            const [lo, hi, limit, offset] = params as [
              string,
              string,
              string,
              string,
            ];
            result = [...data.values()]
              .filter(r => r.datasetId >= lo && r.datasetId < hi)
              .sort((a, b) => b.datasetId.localeCompare(a.datasetId))
              .slice(Number(offset), Number(offset) + Number(limit))
              .map(packet);
          } else if (
            sql.startsWith("SELECT") &&
            sql.includes("WHERE datasetId = ?")
          ) {
            const row = data.get(String(params[0]));
            result = row ? [packet(row)] : [];
          } else if (sql.startsWith("INSERT")) {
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
              updatedAtMs: Number(time) * 1000,
            });
            result = { affectedRows: 1 };
          } else if (sql.startsWith("UPDATE")) {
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
                updatedAtMs: Number(time) * 1000,
              });
              result = { affectedRows: 1 };
            }
          } else throw new Error("Unexpected SQL");
          await hook?.(sql, params);
          return [result, []];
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
    get rows() {
      return rows;
    },
    get releases() {
      return releases;
    },
    setHook(value: typeof hook) {
      hook = value;
    },
    setOverrides(value: typeof overrides) {
      overrides = value;
    },
    setFailure(value: typeof failure) {
      failure = value;
    },
    setNow(value: string) {
      nowUtc = value;
    },
    setCasMiss(value: boolean) {
      casMiss = value;
    },
  };
}
async function seeded() {
  const f = fixture(),
    store = createHqHistoryStore(f.pool);
  await store.save(input());
  f.log.length = 0;
  return { f, store };
}
describe("isolated manual history persistence", () => {
  it("empty read/history never seeds; saved rows use legal namespace/columns", async () => {
    const f = fixture(),
      store = createHqHistoryStore(f.pool);
    expect(await store.read(2026)).toEqual(emptyHqHistoricalBaseline());
    expect(await store.history(2026)).toEqual({
      year: 2026,
      page: 1,
      pageSize: 25,
      entries: [],
      hasMore: false,
    });
    expect(f.rows.size).toBe(0);
    expect(
      f.log.some(l => /INSERT|UPDATE|DELETE|CREATE|ALTER/.test(l.sql))
    ).toBe(false);
    await store.save(input());
    expect([...f.rows.keys()]).toEqual([root, auditId(1)]);
    for (const row of f.rows.values())
      expect(row).toMatchObject({
        mode: "live",
        ownerUserId: 0,
        stateVersion: 1,
      });
    expect(
      (await createHqHistoryStore(f.pool).read(2026)).months[0]
    ).toMatchObject({
      grossSales: { value: "100.00" },
      grossProfit: { value: "-1.25" },
      bookingCount: { value: 0 },
    });
  });
  it("server provenance annotates changed cells; unchanged cell metadata and immutable audit retained", async () => {
    const { f, store } = await seeded(),
      original = await store.read(2026),
      old = f.rows.get(auditId(1))!.state;
    expect(original.months[0].grossSales).toMatchObject({
      changedRevision: 1,
      updatedBy: 7,
      updatedAt: "2026-11-28T18:45:00.123Z",
    });
    expect(original.months[1].grossSales.updatedAt).toBeNull();
    f.setNow("2026-11-29T12:00:00.000Z");
    const next = input(1);
    next.actorId = 8;
    next.months[0].grossSales.value = "101.00";
    const saved = await store.save(next);
    expect(saved).toMatchObject({ revision: 2, updatedBy: 8 });
    expect(saved.months[0].grossSales).toMatchObject({
      changedRevision: 2,
      updatedBy: 8,
    });
    expect(saved.months[0].grossProfit).toEqual(original.months[0].grossProfit);
    expect(saved.months[1]).toEqual(original.months[1]);
    expect(f.rows.get(auditId(1))!.state).toBe(old);
    expect(
      f.log
        .filter(l => l.sql.startsWith("UPDATE"))
        .every(l => l.params[3] === root)
    ).toBe(true);
  });
  it("clearing creates an audited withdrawal", async () => {
    const { store } = await seeded(),
      next = input(1);
    next.months[0].grossSales = {
      ...next.months[0].grossSales,
      value: null,
      status: "withdrawn",
      coverage: "missing",
    };
    expect((await store.save(next)).months[0].grossSales).toMatchObject({
      value: null,
      status: "withdrawn",
      changedRevision: 2,
    });
    expect(
      (await store.history(2026)).entries[1].months[0].grossSales.value
    ).toBe("100.00");
  });
  it.each([null, 2])("stale revision %s cannot write", async revision => {
    const { f, store } = await seeded(),
      before = structuredClone(f.rows);
    await expect(store.save(input(revision))).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
    });
    expect(f.rows).toEqual(before);
  });
  it.each([false, true])(
    "concurrent initial/revision CAS one winner: %s",
    async existing => {
      const f = fixture(),
        store = createHqHistoryStore(f.pool);
      if (existing) await store.save(input());
      const results = await Promise.allSettled([
        store.save(input(existing ? 1 : null)),
        createHqHistoryStore(f.pool).save(input(existing ? 1 : null)),
      ]);
      expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter(r => r.status === "rejected")).toMatchObject([
        { reason: { code: "REVISION_CONFLICT" } },
      ]);
      expect((await store.history(2026)).entries).toHaveLength(
        existing ? 2 : 1
      );
    }
  );
  it("owns input before first authority await", async () => {
    const f = fixture();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let first = true;
    const store = createHqHistoryStore(f.pool, {
      guard: async () => {
        if (first) {
          first = false;
          await gate;
        }
      },
    });
    const mutable = input(),
      saving = store.save(mutable);
    mutable.months[0].grossSales.value = "0.00";
    mutable.actorId = 99;
    mutable.reason = "tampered";
    mutable.months.reverse();
    release();
    const saved = await saving;
    expect(saved).toMatchObject({
      updatedBy: 7,
      reason: "Reviewed source report",
    });
    expect(saved.months[0].grossSales.value).toBe("100.00");
  });
  it.each(["audit", "cas"])("atomic rollback on %s failure", async failure => {
    const { f, store } = await seeded(),
      before = structuredClone(f.rows);
    if (failure === "audit")
      f.setFailure((sql, params) =>
        sql.startsWith("INSERT") && String(params[0]).includes(":audit:")
          ? new Error("SECRET credentials")
          : null
      );
    else f.setCasMiss(true);
    await expect(store.save(input(1))).rejects.toEqual(
      new HqHistoryError(
        failure === "audit" ? "STORE_UNAVAILABLE" : "REVISION_CONFLICT"
      )
    );
    expect(f.rows).toEqual(before);
    expect(f.log.some(l => l.sql === "ROLLBACK")).toBe(true);
    expect(f.log.some(l => l.sql === "COMMIT")).toBe(false);
  });
  it.each([
    { code: "ER_DUP_ENTRY", errno: 1062 },
    { code: "ER_LOCK_DEADLOCK", errno: 1213 },
    { code: "ER_LOCK_WAIT_TIMEOUT", errno: 1205 },
  ])("contention safely mapped %s", async error => {
    const f = fixture();
    f.setFailure(sql => (sql.startsWith("INSERT") ? error : null));
    await expect(
      createHqHistoryStore(f.pool).save(input())
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(f.rows.size).toBe(0);
    expect(f.log.filter(l => l.sql === "BEGIN")).toHaveLength(1);
  });
  it("25-entry bounded pages; manual never changes Orbit, targets, samples, control or cache", async () => {
    const f = fixture(),
      store = createHqHistoryStore(f.pool);
    for (let r = 0; r < 28; r++) await store.save(input(r || null));
    for (const datasetId of [
      "hq-history-v1:2027",
      "hq-targets-v1:2026",
      "live:company:orbit:v1:sync",
      "sample:owner:7",
      "hq-overview-v1:2026",
      "hq-regular-updates-v1",
    ])
      f.rows.set(datasetId, {
        ...f.rows.get(root)!,
        datasetId,
        state: "foreign untouched",
      });
    const foreign = [...f.rows].filter(([key]) => !key.startsWith(root));
    expect((await store.history(2026)).entries.map(e => e.revision)).toEqual(
      Array.from({ length: 25 }, (_, i) => 28 - i)
    );
    expect(await store.history(2026, 2)).toMatchObject({
      hasMore: false,
      entries: [{ revision: 3 }, { revision: 2 }, { revision: 1 }],
    });
    expect((await store.history(2026, 3)).entries).toEqual([]);
    await store.save(input(28));
    expect([...f.rows].filter(([key]) => !key.startsWith(root))).toEqual(
      foreign
    );
    for (const { params } of f.log.filter(l =>
      l.sql.includes("datasetId >=")
    )) {
      expect(params[1]).toBe(`${root}:audiu`);
      expect(typeof params[2]).toBe("string");
      expect(Number(params[2])).toBeLessThanOrEqual(25);
    }
  });
  it.each([0, -1, 1.1, NaN, "1", Number.MAX_SAFE_INTEGER])(
    "invalid page no I/O %s",
    async page => {
      const f = fixture();
      await expect(
        createHqHistoryStore(f.pool).history(2026, page as number)
      ).rejects.toMatchObject({ code: "INPUT_INVALID" });
      expect(f.log).toHaveLength(0);
    }
  );
  it("rejects year, provenance and namespace spoof before SQL", async () => {
    const f = fixture(),
      store = createHqHistoryStore(f.pool);
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INPUT_INVALID",
    });
    await expect(
      store.save({ ...input(), datasetId: "foreign" } as never)
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    const spoof = input();
    Object.assign(spoof.months[0].grossSales, {
      updatedBy: 99,
      updatedAt: "2026-01-01T00:00:00.000Z",
      changedRevision: 1,
    });
    await expect(store.save(spoof)).rejects.toMatchObject({
      code: "INPUT_INVALID",
    });
    expect(f.log).toHaveLength(0);
    expect(() => createHqHistoryStore(null as never)).toThrow("CONFIG_INVALID");
  });
});
describe("fresh authority rollback boundaries", () => {
  it("checks before and after every I/O/transaction boundary", async () => {
    const f = fixture(),
      events: string[] = [];
    f.setHook(sql => {
      events.push(sql);
    });
    await createHqHistoryStore(f.pool, {
      guard: async () => {
        events.push("GUARD");
      },
    }).save(input());
    for (let i = 0; i < events.length; i++)
      if (events[i] !== "GUARD") {
        expect(events[i - 1]).toBe("GUARD");
        expect(events[i + 1]).toBe("GUARD");
      }
  });
  it.each(["CONNECT", "BEGIN", "FOR UPDATE", "INSERT current", "INSERT audit"])(
    "revoked at %s rolls back and latches",
    async boundary => {
      const f = fixture();
      let allowed = true;
      f.setHook((sql, params) => {
        if (
          sql === boundary ||
          (boundary === "FOR UPDATE" && sql.endsWith("FOR UPDATE")) ||
          (boundary === "INSERT current" &&
            sql.startsWith("INSERT") &&
            params[0] === root) ||
          (boundary === "INSERT audit" &&
            sql.startsWith("INSERT") &&
            params[0] === auditId(1))
        )
          allowed = false;
      });
      const store = createHqHistoryStore(f.pool, {
        guard: async () => {
          if (!allowed) throw Error("secret");
        },
      });
      await expect(store.save(input())).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      expect(f.rows.size).toBe(0);
      expect(f.releases).toBe(1);
      expect(f.log.some(l => l.sql === "COMMIT")).toBe(false);
      allowed = true;
      await expect(store.read(2026)).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
    }
  );
  it("denial before connection never opens I/O", async () => {
    const f = fixture(),
      guard = vi.fn(async () => {
        throw Error("secret");
      }),
      store = createHqHistoryStore(f.pool, { guard });
    await expect(store.read(2026)).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    await expect(store.history(2026)).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(guard).toHaveBeenCalledOnce();
    expect(f.log).toHaveLength(0);
  });
  it("final precommit revocation rolls back both writes", async () => {
    const f = fixture();
    let auditDone = false,
      checks = 0;
    f.setHook((sql, params) => {
      if (sql.startsWith("INSERT") && params[0] === auditId(1))
        auditDone = true;
    });
    const store = createHqHistoryStore(f.pool, {
      guard: async () => {
        if (auditDone && ++checks === 2) throw Error("revoke");
      },
    });
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(f.rows.size).toBe(0);
    expect(f.log.some(l => l.sql === "COMMIT")).toBe(false);
  });
  it("postcommit denial withholds response, never retries committed save", async () => {
    const f = fixture();
    let allowed = true;
    f.setHook(sql => {
      if (sql === "COMMIT") allowed = false;
    });
    const store = createHqHistoryStore(f.pool, {
      guard: async () => {
        if (!allowed) throw Error();
      },
    });
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(f.rows.size).toBe(2);
    allowed = true;
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(f.log.filter(l => l.sql === "COMMIT")).toHaveLength(1);
  });
});
describe("corrupt history fails closed", () => {
  it.each([
    { mode: "sample" },
    { ownerUserId: 1 },
    { stateVersion: 2 },
    { stateVersion: "01" },
    { state: "not json" },
    { state: null },
    { stateBytes: HQ_HISTORY_MAX_RECORD_BYTES + 1 },
    { updatedAtMs: 1 },
    { datasetId: "foreign" },
  ])("column metadata %s", async override => {
    const { f, store } = await seeded(),
      before = structuredClone(f.rows);
    f.setOverrides(row => (row.datasetId === root ? override : {}));
    await expect(store.read(2026)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    expect(f.rows).toEqual(before);
  });
  it.each([
    "missing audit",
    "orphan",
    "mismatch",
    "newer audit",
    "bad cell provenance",
    "older hole",
  ])("%s cannot be silently repaired", async corruption => {
    const { f, store } = await seeded();
    if (corruption === "missing audit") f.rows.delete(auditId(1));
    if (corruption === "orphan") f.rows.delete(root);
    if (corruption === "mismatch") {
      const row = f.rows.get(auditId(1))!;
      row.state = row.state.replace(
        "Reviewed source report",
        "tampered source report"
      );
    }
    if (corruption === "newer audit") {
      const row = f.rows.get(auditId(1))!;
      f.rows.set(auditId(2), {
        ...row,
        datasetId: auditId(2),
        stateVersion: 2,
        state: JSON.stringify({ ...JSON.parse(row.state), revision: 2 }),
      });
    }
    if (corruption === "bad cell provenance") {
      const row = f.rows.get(root)!,
        doc = JSON.parse(row.state);
      doc.months[0].grossSales.changedRevision = 2;
      row.state = JSON.stringify(doc);
    }
    if (corruption === "older hole") {
      await store.save(input(1));
      f.rows.delete(auditId(1));
    }
    const before = structuredClone(f.rows);
    await expect(
      corruption === "older hole" ? store.history(2026) : store.read(2026)
    ).rejects.toMatchObject({ code: "INVALID_PERSISTED_STATE" });
    expect(f.rows).toEqual(before);
  });
  it("rejects backwards database clock", async () => {
    const { f, store } = await seeded();
    f.setNow("2026-01-01T00:00:00.000Z");
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("revision never wraps", async () => {
    const { f, store } = await seeded(),
      a = f.rows.get(auditId(1))!,
      c = f.rows.get(root)!;
    for (const row of [a, c]) {
      row.stateVersion = HQ_HISTORY_MAX_REVISION;
      row.state = JSON.stringify({
        ...JSON.parse(row.state),
        revision: HQ_HISTORY_MAX_REVISION,
      });
    }
    f.rows.delete(auditId(1));
    f.rows.set(auditId(HQ_HISTORY_MAX_REVISION), {
      ...a,
      datasetId: auditId(HQ_HISTORY_MAX_REVISION),
    });
    await expect(
      store.save(input(HQ_HISTORY_MAX_REVISION))
    ).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
  });
});
