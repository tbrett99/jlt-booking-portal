import type { Pool } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import {
  HQ_COST_MAX_REVISION,
  HqCostsError,
  emptyHqCostMonth,
  emptyHqCostPlan,
  hqCostPlanSchema,
  type HqCostStoreSave,
} from "../shared/management-hq-costs";
import {
  createHqCostsStore,
  HQ_COSTS_MAX_RECORD_BYTES,
  HQ_COSTS_NAMESPACE,
} from "./management-hq-costs-store";

type Row = {
  datasetId: string;
  mode: string;
  ownerUserId: number;
  stateVersion: number;
  state: string;
  updatedAtMs: number;
};
const root = "hq-costs-v1:2027";
const auditId = (revision: number) =>
  `${root}:audit:${String(revision).padStart(10, "0")}`;
const input = (
  expectedRevision: number | null = null,
  month = 1
): HqCostStoreSave => ({
  year: 2027,
  month,
  expectedRevision,
  values: {
    ...emptyHqCostMonth(),
    actual: {
      staff: "1.23",
      premises: "0.00",
      software: null,
      marketing: null,
      other: null,
    },
  },
  actorId: 7,
  reason: "Owner approved",
});
/** Only the actual store's fixed SQL is interpreted. Transactional in-memory test double;
 * no DB driver runtime, bootstrap, source services, environment lookup or real connection. */
function fixture() {
  let rows = new Map<string, Row>();
  let tail = Promise.resolve();
  let nowUtc = "2026-12-04T20:00:00.123Z";
  const log: { sql: string; params: unknown[] }[] = [];
  type Hook = (sql: string, params: unknown[]) => Promise<void> | void;
  let hook: Hook | undefined;
  let failure: ((sql: string, params: unknown[]) => unknown) | undefined;
  let overrides: ((row: Row) => Record<string, unknown>) | undefined;
  let resultOverride: ((sql: string, result: unknown) => unknown) | undefined;
  let casMiss = false;
  let releases = 0;
  const event = async (sql: string, params: unknown[] = []) => {
    log.push({ sql, params });
    await hook?.(sql, params);
    const error = failure?.(sql, params);
    if (error) throw error;
  };
  const pool = {
    async getConnection() {
      await event("CONNECT");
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
          await event("BEGIN");
        },
        async execute(sql: string, params: unknown[] = []) {
          await event(sql, params);
          const data = tx ?? rows;
          const packet = (row: Row) => ({
            ...row,
            stateBytes: Buffer.byteLength(row.state),
            ...(overrides?.(row) ?? {}),
          });
          const range = () =>
            [...data.values()].filter(
              row =>
                row.datasetId >= String(params[0]) &&
                row.datasetId < String(params[1])
            );
          let result: unknown;
          if (sql.startsWith("SELECT CONCAT")) result = [{ nowUtc }];
          else if (sql.startsWith("SELECT COUNT")) {
            const auditRows = range(),
              versions = auditRows.map(row => row.stateVersion);
            result = [
              {
                auditCount: auditRows.length,
                distinctRevisions: new Set(versions).size,
                firstRevision: versions.length ? Math.min(...versions) : null,
                lastRevision: versions.length ? Math.max(...versions) : null,
              },
            ];
          } else if (sql.startsWith("SELECT") && sql.includes("datasetId >=")) {
            if (typeof params[2] !== "string" || typeof params[3] !== "string")
              throw new Error("Prepared LIMIT/OFFSET must bind strings");
            result = range()
              .sort((a, b) => b.datasetId.localeCompare(a.datasetId))
              .slice(Number(params[3]), Number(params[3]) + Number(params[2]))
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
              updatedAtMs: Math.round(Number(time) * 1000),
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
                updatedAtMs: Math.round(Number(time) * 1000),
              });
              result = { affectedRows: 1 };
            }
          } else throw new Error("Unexpected SQL");
          return [resultOverride ? resultOverride(sql, result) : result, []];
        },
        async commit() {
          log.push({ sql: "COMMIT", params: [] });
          if (!tx) throw new Error("No transaction");
          // Model an accepted commit whose acknowledgement may fail or authority may change.
          rows = tx;
          tx = undefined;
          unlock?.();
          unlock = undefined;
          await hook?.("COMMIT", []);
          const error = failure?.("COMMIT", []);
          if (error) throw error;
        },
        async rollback() {
          tx = undefined;
          unlock?.();
          unlock = undefined;
          await event("ROLLBACK");
        },
        release() {
          releases++;
          log.push({ sql: "RELEASE", params: [] });
          const error = failure?.("RELEASE", []);
          if (error) throw error;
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
    setFailure(value: typeof failure) {
      failure = value;
    },
    setOverrides(value: typeof overrides) {
      overrides = value;
    },
    setResultOverride(value: typeof resultOverride) {
      resultOverride = value;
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
    store = createHqCostsStore(f.pool);
  await store.save(input());
  f.log.length = 0;
  return { f, store };
}
const noDml = (f: ReturnType<typeof fixture>) =>
  expect(
    f.log.some(({ sql }) =>
      /^(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/.test(sql)
    )
  ).toBe(false);

describe("persistent HQ costs actual SQL store", () => {
  it("reads a missing year as empty and history as empty without any DML/DDL or seed writes", async () => {
    const f = fixture(),
      store = createHqCostsStore(f.pool);
    expect(await store.read(2027)).toEqual(emptyHqCostPlan(2027));
    expect(await store.history(2027)).toEqual({
      year: 2027,
      page: 1,
      pageSize: 25,
      entries: [],
      hasMore: false,
    });
    expect(f.rows.size).toBe(0);
    noDml(f);
    expect(f.releases).toBe(2);
  });
  it("persists only fixed current/audit namespace IDs with exact database UTC metadata", async () => {
    const f = fixture(),
      store = createHqCostsStore(f.pool);
    const save = input();
    save.values.actual.staff = "999999999999.99";
    save.values.budget.other = "2.3";
    save.reason = "  Approved  ";
    const saved = await store.save(save);
    expect(HQ_COSTS_NAMESPACE).toBe("hq-costs-v1");
    expect(saved).toMatchObject({
      year: 2027,
      revision: 1,
      updatedBy: 7,
      updatedAt: "2026-12-04T20:00:00.123Z",
    });
    expect(saved.months[0].actual.staff).toBe("999999999999.99");
    expect(saved.months[0].budget.other).toBe("2.30");
    expect(hqCostPlanSchema.safeParse(saved).success).toBe(true);
    expect([...f.rows.keys()]).toEqual([root, auditId(1)]);
    for (const row of f.rows.values()) {
      expect(row).toMatchObject({
        mode: "live",
        ownerUserId: 0,
        stateVersion: 1,
        updatedAtMs: Date.parse(saved.updatedAt!),
      });
      expect(Buffer.byteLength(row.state)).toBeLessThanOrEqual(
        HQ_COSTS_MAX_RECORD_BYTES
      );
    }
    expect(await createHqCostsStore(f.pool).read(2027)).toEqual(saved);
    expect((await store.history(2027)).entries[0]).toMatchObject({
      reason: "Approved",
      month: 1,
      updatedBy: 7,
      months: saved.months,
    });
    expect(f.log.some(({ sql }) => sql.endsWith("FOR UPDATE"))).toBe(true);
    const inserts = f.log.filter(({ sql }) => sql.startsWith("INSERT"));
    expect(inserts.every(({ params }) => params[5] === "1796414400.123")).toBe(
      true
    );
  });
  it("replaces only selected month from locked current, preserves other values/flags and never mutates audit", async () => {
    const f = fixture(),
      store = createHqCostsStore(f.pool);
    const first = input(null, 2);
    first.values.budget = {
      staff: "1.00",
      premises: "2.00",
      software: "3.00",
      marketing: "4.00",
      other: "0.00",
    };
    first.values.budgetComplete = true;
    const one = await store.save(first),
      immutable = f.rows.get(auditId(1))!.state;
    const second = input(1, 12);
    second.values.actual.other = "9.99";
    second.actorId = 8;
    const two = await store.save(second);
    expect(two.revision).toBe(2);
    expect(two.months[1]).toEqual(one.months[1]);
    expect(two.months[11]).toEqual(second.values);
    expect(two.months[0]).toEqual(emptyHqCostMonth());
    expect(f.rows.get(auditId(1))!.state).toBe(immutable);
    const clear = { ...input(2, 2), values: emptyHqCostMonth() };
    const three = await store.save(clear);
    expect(three.months[1]).toEqual(emptyHqCostMonth());
    expect(three.months[11]).toEqual(second.values);
    const history = await store.history(2027);
    expect(history.entries.map(entry => entry.revision)).toEqual([3, 2, 1]);
    expect(history.entries[2].months[1].budgetComplete).toBe(true);
    expect(history.entries[0].months[1].budgetComplete).toBe(false);
    expect(
      f.log
        .filter(({ sql }) => sql.startsWith("UPDATE"))
        .every(({ params }) => params[3] === root)
    ).toBe(true);
    expect(f.log.some(({ sql }) => /DELETE|TRUNCATE/.test(sql))).toBe(false);
  });
  it("explicit zero and partial costs remain distinct from unknown and complete flags roundtrip", async () => {
    const f = fixture(),
      store = createHqCostsStore(f.pool);
    const save = input();
    save.values.actual = {
      staff: "0",
      premises: "0.0",
      software: "0.00",
      marketing: "0",
      other: "0",
    };
    save.values.actualComplete = true;
    const saved = await store.save(save);
    expect(Object.values(saved.months[0].actual)).toEqual(
      Array(5).fill("0.00")
    );
    expect(saved.months[0].actualComplete).toBe(true);
    expect(saved.months[0].budget).toEqual(emptyHqCostMonth().budget);
    expect((await store.history(2027)).entries[0].months).toEqual(saved.months);
    f.log.length = 0;
    await store.read(2027);
    await store.history(2027);
    noDml(f);
  });
  it("rejects stale/null/nonexistent revisions without writing", async () => {
    const { f, store } = await seeded(),
      before = structuredClone(f.rows);
    for (const revision of [null, 2])
      await expect(store.save(input(revision))).rejects.toMatchObject({
        code: "REVISION_CONFLICT",
      });
    const fresh = fixture();
    await expect(
      createHqCostsStore(fresh.pool).save(input(1))
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(f.rows).toEqual(before);
    noDml(f);
    noDml(fresh);
  });
  it.each(["initial", "existing"])(
    "concurrent %s saves have exactly one CAS winner and coherent snapshot",
    async phase => {
      const f = fixture(),
        a = createHqCostsStore(f.pool),
        b = createHqCostsStore(f.pool);
      if (phase === "existing") await a.save(input());
      const expected = phase === "initial" ? null : 1;
      const left = input(expected, 2),
        right = input(expected, 3);
      right.values.actual.staff = "9.99";
      const results = await Promise.allSettled([a.save(left), b.save(right)]);
      const winners = results.filter(
        (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof a.save>>> =>
          r.status === "fulfilled"
      );
      expect(winners).toHaveLength(1);
      expect(results.filter(r => r.status === "rejected")).toMatchObject([
        { reason: { code: "REVISION_CONFLICT" } },
      ]);
      expect(await a.read(2027)).toEqual(winners[0].value);
      expect((await a.history(2027)).entries[0].months).toEqual(
        winners[0].value.months
      );
      expect(f.rows.size).toBe(phase === "initial" ? 2 : 3);
    }
  );
  it("owns all save inputs before its first await and does not alias returned DTOs", async () => {
    const f = fixture();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let first = true;
    const store = createHqCostsStore(f.pool, {
      guard: async () => {
        if (first) {
          first = false;
          await gate;
        }
      },
    });
    const mutable = input();
    const pending = store.save(mutable);
    mutable.values.actual.staff = "9.99";
    mutable.month = 12;
    mutable.actorId = 99;
    mutable.reason = "tampered";
    release();
    const saved = await pending;
    expect(saved.months[0].actual.staff).toBe("1.23");
    expect(saved.updatedBy).toBe(7);
    saved.months[0].actual.staff = "8.88";
    const history = await store.history(2027);
    expect(history.entries[0].reason).toBe("Owner approved");
    expect(history.entries[0].month).toBe(1);
    history.entries[0].months[0].actual.staff = null;
    expect((await store.read(2027)).months[0].actual.staff).toBe("1.23");
  });
  it("rolls back staged current update when immutable audit insertion fails with a safe error", async () => {
    const { f, store } = await seeded(),
      before = structuredClone(f.rows);
    f.setFailure((sql, params) =>
      sql.startsWith("INSERT") && String(params[0]).includes(":audit:")
        ? new Error("password DATABASE secret")
        : null
    );
    await expect(store.save(input(1))).rejects.toEqual(
      new HqCostsError("STORE_UNAVAILABLE")
    );
    expect(f.rows).toEqual(before);
    expect(f.log.some(({ sql }) => sql === "ROLLBACK")).toBe(true);
    expect(f.log.some(({ sql }) => sql === "COMMIT")).toBe(false);
  });
  it("rolls back CAS affectedRows miss without appending audit", async () => {
    const { f, store } = await seeded(),
      before = structuredClone(f.rows);
    f.setCasMiss(true);
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
    });
    expect(f.rows).toEqual(before);
    expect(f.log.some(({ sql }) => sql.startsWith("INSERT"))).toBe(false);
  });
  it.each([
    { code: "ER_DUP_ENTRY", errno: 1062 },
    { code: "ER_LOCK_DEADLOCK", errno: 1213 },
    { code: "ER_LOCK_WAIT_TIMEOUT", errno: 1205 },
  ])("maps precommit contention safely without retry: %s", async error => {
    const f = fixture();
    f.setFailure(sql => (sql.startsWith("INSERT") ? error : null));
    await expect(
      createHqCostsStore(f.pool).save(input())
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(f.rows.size).toBe(0);
    expect(f.log.filter(({ sql }) => sql === "CONNECT")).toHaveLength(1);
  });
  it("paginates immutable snapshots newest-first with <=25 bounded SQL rows", async () => {
    const f = fixture(),
      store = createHqCostsStore(f.pool);
    for (let i = 0; i < 28; i++)
      await store.save(input(i || null, (i % 12) + 1));
    const one = await store.history(2027),
      two = await store.history(2027, 2),
      three = await store.history(2027, 3);
    expect(one.entries.map(entry => entry.revision)).toEqual(
      Array.from({ length: 25 }, (_, index) => 28 - index)
    );
    expect(one.hasMore).toBe(true);
    expect(two.entries.map(entry => entry.revision)).toEqual([3, 2, 1]);
    expect(two.hasMore).toBe(false);
    expect(three.entries).toEqual([]);
    for (const { params } of f.log.filter(({ sql }) =>
      sql.includes("ORDER BY datasetId")
    )) {
      expect(params[0]).toBe(`${root}:audit:0000000000`);
      expect(params[1]).toBe(`${root}:audiu`);
      expect(["1", "25"]).toContain(params[2]);
      expect(typeof params[3]).toBe("string");
    }
  });
  it("isolates costs from targets/manual/actions/Orbit and other years", async () => {
    const { f, store } = await seeded();
    const foreignIds = [
      "hq-targets-v1:2027",
      "hq-targets-v1:2027:audit:0000000001",
      "hq-management-actions-v1",
      "hq-management-actions-v1:audit:0000000001",
      "hq-manual-v1:2027",
      "live:company:orbit:v1:sync",
      "hq-costs-v1:2028",
    ];
    for (const datasetId of foreignIds)
      f.rows.set(datasetId, { ...f.rows.get(root)!, datasetId });
    const foreignBefore = foreignIds.map(id => structuredClone(f.rows.get(id)));
    expect((await store.history(2027)).entries).toHaveLength(1);
    expect(await store.read(2026)).toEqual(emptyHqCostPlan(2026));
    await store.save(input(1));
    expect(foreignIds.map(id => f.rows.get(id))).toEqual(foreignBefore);
    for (const { sql, params } of f.log.filter(({ sql }) =>
      /^(SELECT|UPDATE|INSERT)/.test(sql)
    )) {
      expect(sql).not.toMatch(
        /\b(users|bookings|payments|commissions|orbit)\b/i
      );
      expect(
        params
          .filter(p => typeof p === "string" && /^(hq-|live:)/.test(p))
          .every(p => /^hq-costs-v1:(2027|2026)(:|$)/.test(String(p)))
      ).toBe(true);
    }
  });
  it.each([0, -1, 1.1, NaN, "1", Number.MAX_SAFE_INTEGER])(
    "rejects invalid history page %s before connecting",
    async page => {
      const f = fixture();
      await expect(
        createHqCostsStore(f.pool).history(2027, page as number)
      ).rejects.toMatchObject({ code: "INPUT_INVALID" });
      expect(f.log).toEqual([]);
    }
  );
  it("rejects malformed input/provenance/namespace injection before any SQL and validates config", async () => {
    const f = fixture(),
      store = createHqCostsStore(f.pool);
    for (const patch of [
      { datasetId: "anything" },
      { state: "{}" },
      { updatedBy: 99 },
      { month: 0 },
      { actorId: 0 },
      { values: { ...emptyHqCostMonth(), actualComplete: true } },
      {
        values: {
          ...emptyHqCostMonth(),
          actual: { ...emptyHqCostMonth().actual, staff: "" },
        },
      },
    ]) {
      await expect(
        store.save({ ...input(), ...patch } as HqCostStoreSave)
      ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    }
    for (const year of [1999, 2101, 2027.1, "2027", NaN])
      await expect(store.read(year as number)).rejects.toMatchObject({
        code: "INPUT_INVALID",
      });
    expect(() => createHqCostsStore(null as never)).toThrow("CONFIG_INVALID");
    expect(() => createHqCostsStore(f.pool, { guard: 1 } as never)).toThrow(
      "CONFIG_INVALID"
    );
    expect(() =>
      createHqCostsStore(f.pool, { unexpected: true } as never)
    ).toThrow("CONFIG_INVALID");
    expect(f.log).toEqual([]);
  });
});

describe("costs authority at await boundaries", () => {
  it("denies before acquisition and permanently latches across read/save/history", async () => {
    const f = fixture();
    let allowed = false;
    const guard = vi.fn(async () => {
      if (!allowed) throw Error("secret authority");
    });
    const store = createHqCostsStore(f.pool, { guard });
    await expect(store.read(2027)).rejects.toEqual(
      new HqCostsError("AUTH_DENIED")
    );
    allowed = true;
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    await expect(store.history(2027)).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(guard).toHaveBeenCalledTimes(1);
    expect(f.log).toEqual([]);
  });
  it("checks authority on both sides of every successful acquisition/begin/query/commit", async () => {
    const f = fixture(),
      events: string[] = [];
    f.setHook(sql => {
      events.push(sql);
    });
    await createHqCostsStore(f.pool, {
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
  it.each([
    "CONNECT",
    "BEGIN",
    "FOR UPDATE",
    "COUNT",
    "NOW",
    "INSERT current",
    "INSERT audit",
  ])(
    "revocation during awaited %s rolls back and releases without any commit",
    async boundary => {
      const f = fixture();
      let allowed = true;
      f.setHook(async (sql, params) => {
        await Promise.resolve();
        if (
          sql === boundary ||
          (boundary === "FOR UPDATE" && sql.endsWith("FOR UPDATE")) ||
          (boundary === "COUNT" && sql.startsWith("SELECT COUNT")) ||
          (boundary === "NOW" && sql.startsWith("SELECT CONCAT")) ||
          (boundary === "INSERT current" &&
            sql.startsWith("INSERT") &&
            params[0] === root) ||
          (boundary === "INSERT audit" &&
            sql.startsWith("INSERT") &&
            params[0] === auditId(1))
        )
          allowed = false;
      });
      const store = createHqCostsStore(f.pool, {
        guard: async () => {
          if (!allowed) throw Error("revoked");
        },
      });
      await expect(store.save(input())).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      expect(f.rows.size).toBe(0);
      expect(f.releases).toBe(1);
      expect(f.log.some(({ sql }) => sql === "COMMIT")).toBe(false);
      expect(f.log.some(({ sql }) => sql === "ROLLBACK")).toBe(true);
      allowed = true;
      await expect(store.read(2027)).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
    }
  );
  it.each(["CONNECT", "BEGIN", "SELECT", "INSERT", "COMMIT"])(
    "checks after failed %s promises and prioritizes/latches authority denial",
    async boundary => {
      const f = fixture();
      let allowed = true;
      const matches = (sql: string) =>
        boundary === "SELECT"
          ? sql.startsWith("SELECT")
          : boundary === "INSERT"
            ? sql.startsWith("INSERT")
            : sql === boundary;
      f.setHook(async sql => {
        if (matches(sql)) {
          await Promise.resolve();
          allowed = false;
        }
      });
      f.setFailure(sql =>
        matches(sql) ? new Error("raw SQL credentials") : null
      );
      const store = createHqCostsStore(f.pool, {
        guard: async () => {
          if (!allowed) throw Error("revoke");
        },
      });
      await expect(store.save(input())).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      allowed = true;
      await expect(store.history(2027)).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      expect(f.log.filter(({ sql }) => sql === "CONNECT")).toHaveLength(1);
      expect(f.releases).toBe(boundary === "CONNECT" ? 0 : 1);
      expect(f.rows.size).toBe(boundary === "COMMIT" ? 2 : 0);
    }
  );
  it("revocation at final precommit gate rolls back both staged rows", async () => {
    const f = fixture();
    let auditDone = false,
      checks = 0;
    f.setHook((sql, params) => {
      if (sql.startsWith("INSERT") && params[0] === auditId(1))
        auditDone = true;
    });
    const store = createHqCostsStore(f.pool, {
      guard: async () => {
        if (auditDone && ++checks === 3) throw Error("revoked");
      },
    });
    // Post-SQL, post-work, then final explicit gate. All remain inside rollback boundary.
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(f.rows.size).toBe(0);
    expect(f.log.some(({ sql }) => sql === "COMMIT")).toBe(false);
    expect(f.log.some(({ sql }) => sql === "ROLLBACK")).toBe(true);
  });
  it("authority loss on read/history prevents returning previously observed data", async () => {
    for (const method of ["read", "history"] as const) {
      const { f } = await seeded();
      let allowed = true;
      f.setHook(sql => {
        if (sql.startsWith("SELECT")) allowed = false;
      });
      const store = createHqCostsStore(f.pool, {
        guard: async () => {
          if (!allowed) throw Error("revoke");
        },
      });
      await expect(store[method](2027)).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      noDml(f);
    }
  });
  it("revocation after accepted COMMIT withholds response and never retries or rolls back accepted save", async () => {
    const f = fixture();
    let allowed = true;
    f.setHook(sql => {
      if (sql === "COMMIT") allowed = false;
    });
    const store = createHqCostsStore(f.pool, {
      guard: async () => {
        if (!allowed) throw Error("revoke");
      },
    });
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(f.rows.size).toBe(2);
    expect(f.log.filter(({ sql }) => sql === "COMMIT")).toHaveLength(1);
    expect(f.log.some(({ sql }) => sql === "ROLLBACK")).toBe(false);
    allowed = true;
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
  });
  it.each([
    new Error("socket after accept secret"),
    { code: "ER_LOCK_DEADLOCK", errno: 1213 },
  ])(
    "uncertain commit never retries or reports contention as a safe retry conflict: %s",
    async error => {
      const f = fixture();
      f.setFailure(sql => (sql === "COMMIT" ? error : null));
      await expect(createHqCostsStore(f.pool).save(input())).rejects.toEqual(
        new HqCostsError("STORE_UNAVAILABLE")
      );
      expect(f.rows.size).toBe(2);
      expect(f.log.filter(({ sql }) => sql === "COMMIT")).toHaveLength(1);
      expect(f.log.filter(({ sql }) => sql === "CONNECT")).toHaveLength(1);
      f.setFailure(undefined);
      expect((await createHqCostsStore(f.pool).read(2027)).revision).toBe(1);
    }
  );
  it("checks around failed rollback, preserves denial and releases even after rollback failure", async () => {
    const f = fixture();
    let allowed = true;
    f.setFailure(sql =>
      sql.startsWith("INSERT") || sql === "ROLLBACK" ? Error("secret") : null
    );
    f.setHook(sql => {
      if (sql === "ROLLBACK") allowed = false;
    });
    await expect(
      createHqCostsStore(f.pool, {
        guard: async () => {
          if (!allowed) throw Error("revoke");
        },
      }).save(input())
    ).rejects.toMatchObject({ code: "AUTH_DENIED" });
    expect(f.rows.size).toBe(0);
    expect(f.releases).toBe(1);
  });
  it("an overlapping operation cannot reopen a denial while another guard awaits", async () => {
    const f = fixture();
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(r => {
      release = r;
    });
    const ready = new Promise<void>(r => {
      entered = r;
    });
    let calls = 0;
    const store = createHqCostsStore(f.pool, {
      guard: async () => {
        calls++;
        if (calls === 1) {
          entered();
          await gate;
        } else throw Error("deny");
      },
    });
    const a = store.read(2027);
    await ready;
    await expect(store.history(2027)).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    release();
    await expect(a).rejects.toMatchObject({ code: "AUTH_DENIED" });
    expect(f.log).toEqual([]);
  });
});

describe("costs persisted state fails closed", () => {
  it.each([
    { mode: "sample" },
    { ownerUserId: 1 },
    { ownerUserId: null },
    { ownerUserId: "" },
    { ownerUserId: "0\n" },
    { stateVersion: 0 },
    { stateVersion: 1.1 },
    { stateVersion: "01" },
    { stateVersion: "1\n" },
    { stateVersion: 2 },
    { state: "not JSON" },
    { state: "null" },
    { state: "[]" },
    { state: null },
    { stateBytes: 0 },
    { stateBytes: "" },
    { stateBytes: HQ_COSTS_MAX_RECORD_BYTES + 1 },
    { state: " ".repeat(HQ_COSTS_MAX_RECORD_BYTES + 1), stateBytes: 1 },
    { updatedAtMs: null },
    { updatedAtMs: 1 },
    { datasetId: "foreign" },
  ])("rejects corrupt root SQL metadata %s without repairs", async override => {
    const { f, store } = await seeded(),
      before = structuredClone(f.rows);
    f.setOverrides(row => (row.datasetId === root ? override : {}));
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    expect(f.rows).toEqual(before);
    noDml(f);
  });
  it.each([
    { format: "hq-targets-v1" },
    { kind: "audit" },
    { year: 2028 },
    { revision: 2 },
    { updatedBy: 0 },
    { updatedAt: "2027-02-29T00:00:00.000Z" },
    { updatedAt: "2027-01-01T00:00:00Z" },
    { reason: "" },
    { reason: "a\nb" },
    { reason: " padded " },
    { reason: "x".repeat(501) },
    { months: [] },
    { month: 0 },
    { arbitrary: true },
  ])("rejects corrupt persisted snapshots %s", async patch => {
    const { f, store } = await seeded();
    for (const row of f.rows.values())
      row.state = JSON.stringify({ ...JSON.parse(row.state), ...patch });
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    noDml(f);
  });
  it.each([
    "missing cell",
    "blank",
    "noncanonical",
    "negative",
    "overcap",
    "complete unknown",
    "missing flag",
  ])("rejects %s in matching root/audit snapshots", async corruption => {
    const { f, store } = await seeded();
    for (const row of f.rows.values()) {
      const state = JSON.parse(row.state),
        month = state.months[0];
      if (corruption === "missing cell") delete month.actual.other;
      if (corruption === "blank") month.actual.other = "";
      if (corruption === "noncanonical") month.actual.other = "1.0";
      if (corruption === "negative") month.actual.other = "-0.01";
      if (corruption === "overcap") month.actual.other = "1000000000000.00";
      if (corruption === "complete unknown") month.actualComplete = true;
      if (corruption === "missing flag") delete month.budgetComplete;
      row.state = JSON.stringify(state);
    }
    const before = structuredClone(f.rows);
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    await expect(store.history(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    expect(f.rows).toEqual(before);
    noDml(f);
  });
  it("validates caps and metadata on audit rows as well as root", async () => {
    for (const override of [
      { stateBytes: HQ_COSTS_MAX_RECORD_BYTES + 1 },
      { mode: "sample" },
      { updatedAtMs: 1 },
      { state: "null" },
    ]) {
      const { f, store } = await seeded();
      f.setOverrides(row => (row.datasetId === auditId(1) ? override : {}));
      await expect(store.read(2027)).rejects.toMatchObject({
        code: "INVALID_PERSISTED_STATE",
      });
      noDml(f);
    }
  });
  it("accepts object JSON and canonical integer column strings, not raw query details", async () => {
    const { f, store } = await seeded();
    f.setOverrides(row => ({
      state: JSON.parse(row.state),
      ownerUserId: "0",
      stateVersion: String(row.stateVersion),
      updatedAtMs: String(row.updatedAtMs),
      stateBytes: String(Buffer.byteLength(row.state)),
    }));
    expect((await store.read(2027)).revision).toBe(1);
  });
  it("rejects missing/mismatched latest audit, extra future audit and orphaned root/history", async () => {
    for (const corruption of [
      "missing audit",
      "mismatch",
      "future audit",
      "orphan",
    ] as const) {
      const { f, store } = await seeded();
      if (corruption === "missing audit") f.rows.delete(auditId(1));
      if (corruption === "mismatch") {
        const row = f.rows.get(auditId(1))!;
        row.state = JSON.stringify({
          ...JSON.parse(row.state),
          reason: "tampered",
        });
      }
      if (corruption === "future audit")
        f.rows.set(auditId(2), {
          ...f.rows.get(auditId(1))!,
          datasetId: auditId(2),
          stateVersion: 2,
        });
      if (corruption === "orphan") f.rows.delete(root);
      const before = structuredClone(f.rows);
      await expect(store.read(2027)).rejects.toMatchObject({
        code: "INVALID_PERSISTED_STATE",
      });
      await expect(
        store.save(input(corruption === "orphan" ? null : 1))
      ).rejects.toMatchObject({ code: "INVALID_PERSISTED_STATE" });
      expect(f.rows).toEqual(before);
      noDml(f);
    }
  });
  it("read/save reject audit count gaps before returning or updating, not just history", async () => {
    const { f, store } = await seeded();
    await store.save(input(1));
    await store.save(input(2));
    f.rows.delete(auditId(2));
    f.log.length = 0;
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    await expect(store.save(input(3))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    noDml(f);
  });
  it("checks distinct audit versions so duplicate version cannot disguise a missing revision", async () => {
    const { f, store } = await seeded();
    await store.save(input(1));
    await store.save(input(2));
    await store.save(input(3));
    f.rows.get(auditId(2))!.stateVersion = 3;
    f.log.length = 0;
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    noDml(f);
  });
  it("rejects malformed reserved audit keys, older corrupt snapshots and noncontiguous history page", async () => {
    for (const corruption of ["key", "older state", "page order"] as const) {
      const { f, store } = await seeded();
      await store.save(input(1));
      if (corruption === "key")
        f.rows.set(`${root}:audit:xyz`, {
          ...f.rows.get(auditId(1))!,
          datasetId: `${root}:audit:xyz`,
        });
      if (corruption === "older state") f.rows.get(auditId(1))!.state = "null";
      if (corruption === "page order")
        f.setResultOverride((sql, result) =>
          sql.includes("ORDER BY datasetId") &&
          Array.isArray(result) &&
          result.length > 1
            ? [...result].reverse()
            : result
        );
      f.log.length = 0;
      await expect(store.history(2027)).rejects.toMatchObject({
        code: "INVALID_PERSISTED_STATE",
      });
      noDml(f);
    }
  });
  it("rejects missing/wrong first and latest revision aggregates", async () => {
    for (const patch of [
      { auditCount: "01" },
      { distinctRevisions: null },
      { firstRevision: 2 },
      { lastRevision: 2 },
    ]) {
      const { f, store } = await seeded();
      f.setResultOverride((sql, result) =>
        sql.startsWith("SELECT COUNT")
          ? [{ ...(result as object[])[0], ...patch }]
          : result
      );
      await expect(store.read(2027)).rejects.toMatchObject({
        code: "INVALID_PERSISTED_STATE",
      });
    }
  });
  it("rejects unbounded/invalid SQL result cardinalities", async () => {
    for (const phase of ["root", "count", "latest", "page", "now"] as const) {
      const { f, store } = await seeded();
      f.setResultOverride((sql, result) => {
        if (phase === "root" && sql.includes("WHERE datasetId = ?"))
          return [{}, {}];
        if (phase === "count" && sql.startsWith("SELECT COUNT")) return [];
        if (phase === "latest" && sql.includes("ORDER BY datasetId")) return [];
        if (
          phase === "page" &&
          sql.includes("ORDER BY datasetId") &&
          Array.isArray(result) &&
          result.length === 1
        )
          return result;
        if (phase === "now" && sql.startsWith("SELECT CONCAT")) return [];
        return result;
      });
      if (phase === "page") {
        f.setResultOverride((sql, result) =>
          sql.includes("ORDER BY datasetId") &&
          f.log[f.log.length - 1].params[2] === "25"
            ? Array(26).fill((result as unknown[])[0])
            : result
        );
        await expect(store.history(2027)).rejects.toMatchObject({
          code: "INVALID_PERSISTED_STATE",
        });
      } else
        await expect(
          phase === "now" ? store.save(input(1)) : store.read(2027)
        ).rejects.toMatchObject({ code: "INVALID_PERSISTED_STATE" });
      noDml(f);
    }
  });
  it("rejects invalid/backwards database UTC and inconsistent older audit dates", async () => {
    const { f, store } = await seeded(),
      before = structuredClone(f.rows);
    for (const date of [
      "2026-12-04T19:59:59.000Z",
      "2027-02-29T00:00:00.000Z",
      "2026-12-04T20:00:00Z",
    ]) {
      f.setNow(date);
      await expect(store.save(input(1))).rejects.toMatchObject({
        code: "INVALID_PERSISTED_STATE",
      });
      expect(f.rows).toEqual(before);
    }
    f.setNow("2026-12-04T20:01:00.000Z");
    await store.save(input(1));
    const old = f.rows.get(auditId(1))!;
    old.state = JSON.stringify({
      ...JSON.parse(old.state),
      updatedAt: "2026-12-05T00:00:00.000Z",
    });
    old.updatedAtMs = Date.parse("2026-12-05T00:00:00.000Z");
    await expect(store.history(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("saturates revision bounds without wrapping or writes", async () => {
    const { f, store } = await seeded();
    for (const row of f.rows.values()) {
      row.stateVersion = HQ_COST_MAX_REVISION;
      row.state = JSON.stringify({
        ...JSON.parse(row.state),
        revision: HQ_COST_MAX_REVISION,
      });
    }
    const audit = f.rows.get(auditId(1))!;
    f.rows.delete(auditId(1));
    f.rows.set(auditId(HQ_COST_MAX_REVISION), {
      ...audit,
      datasetId: auditId(HQ_COST_MAX_REVISION),
    });
    // Simulate validated bounded aggregate without allocating billions of rows in the test double.
    f.setResultOverride((sql, result) =>
      sql.startsWith("SELECT COUNT")
        ? [
            {
              auditCount: HQ_COST_MAX_REVISION,
              distinctRevisions: HQ_COST_MAX_REVISION,
              firstRevision: 1,
              lastRevision: HQ_COST_MAX_REVISION,
            },
          ]
        : result
    );
    const before = structuredClone(f.rows);
    await expect(store.save(input(HQ_COST_MAX_REVISION))).rejects.toMatchObject(
      { code: "REVISION_CONFLICT" }
    );
    expect(f.rows).toEqual(before);
    noDml(f);
  });
});

describe("costs maximum bounded plans", () => {
  it("retains all eleven other months when replacing each selected month, even at maximum cell/reason sizes", async () => {
    const f = fixture(),
      store = createHqCostsStore(f.pool);
    let previous = emptyHqCostPlan(2027);
    for (let month = 1; month <= 12; month++) {
      const save = input(previous.revision, month);
      const amounts = {
        staff: "999999999999.99",
        premises: "999999999999.99",
        software: "999999999999.99",
        marketing: "999999999999.99",
        other: "999999999999.99",
      };
      save.values = {
        actual: { ...amounts },
        budget: { ...amounts },
        actualComplete: true,
        budgetComplete: true,
      };
      save.reason = "界".repeat(500);
      const saved = await store.save(save);
      for (let index = 0; index < 12; index++) {
        expect(saved.months[index]).toEqual(
          index === month - 1 ? save.values : previous.months[index]
        );
      }
      previous = saved;
    }
    expect(await store.read(2027)).toEqual(previous);
    expect((await store.history(2027)).entries).toHaveLength(12);
    for (const row of f.rows.values()) {
      expect(Buffer.byteLength(row.state)).toBeLessThan(
        HQ_COSTS_MAX_RECORD_BYTES
      );
      // Emulate MySQL's extra structural JSON rendering whitespace on read.
      row.state = JSON.stringify(JSON.parse(row.state), null, 1);
    }
    expect(await store.read(2027)).toEqual(previous);
  });
});
