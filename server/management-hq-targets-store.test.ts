import type { Pool, RowDataPacket } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import {
  emptyHqTargetPlan,
  HQ_TARGET_MAX_REVISION,
  HqTargetsError,
  type HqTargetSaveInput,
} from "../shared/management-hq-targets";
import {
  createHqTargetsStore,
  HQ_TARGETS_MAX_RECORD_BYTES,
} from "./management-hq-targets-store";

type Row = {
  datasetId: string;
  mode: string;
  ownerUserId: number;
  stateVersion: number;
  state: string;
  updatedAtMs: number;
};
const root = "hq-targets-v1:2027";
const auditId = (revision: number) =>
  `${root}:audit:${String(revision).padStart(10, "0")}`;
const input = (expectedRevision: number | null = null): HqTargetSaveInput => {
  const p = emptyHqTargetPlan(2027);
  return {
    year: 2027,
    expectedRevision,
    annual: { ...p.annual, grossSales: "37500000.00", grossMarginPct: "9.00" },
    months: p.months,
    reason: "Approved by owner",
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
    store = createHqTargetsStore(f.pool);
  await store.save(input());
  f.log.length = 0;
  return { f, store };
}

describe("persistent HQ targets", () => {
  it("empty read/history never seed or infer targets", async () => {
    const f = fixture(),
      store = createHqTargetsStore(f.pool);
    expect(await store.read(2027)).toEqual(emptyHqTargetPlan(2027));
    expect(await store.history(2027)).toEqual({
      year: 2027,
      page: 1,
      pageSize: 25,
      entries: [],
      hasMore: false,
    });
    expect(f.rows.size).toBe(0);
    expect(
      f.log.some(l => /INSERT|UPDATE|DELETE|CREATE|ALTER/.test(l.sql))
    ).toBe(false);
    expect(f.releases).toBe(2);
  });
  it("binds bounded LIMIT/OFFSET as unsigned decimal strings and uses a linguistic-collation-safe audit upper bound", async () => {
    const f = fixture(),
      store = createHqTargetsStore(f.pool);
    await store.read(2027);
    await store.save(input());
    await store.history(2027, 2);
    const queries = f.log.filter(l => l.sql.includes("datasetId >="));
    expect(queries.length).toBeGreaterThan(0);
    for (const { params } of queries) {
      expect(params[1]).toBe("hq-targets-v1:2027:audiu");
      expect(typeof params[2]).toBe("string");
      expect(typeof params[3]).toBe("string");
      expect(params[2]).toMatch(/^(?:1|25)$/);
      expect(params[3]).toMatch(/^(?:0|[1-9][0-9]*)$/);
    }
    expect(
      queries.some(q => q.params[2] === "25" && q.params[3] === "25")
    ).toBe(true);
  });
  it("persists fixed current/audit IDs and revision with UTC actor/reason metadata across store recreation", async () => {
    const f = fixture(),
      store = createHqTargetsStore(f.pool);
    const saved = await store.save(input());
    expect(saved).toMatchObject({
      year: 2027,
      revision: 1,
      updatedAt: "2026-11-28T18:45:00.123Z",
      updatedBy: 7,
    });
    expect([...f.rows.keys()]).toEqual([root, auditId(1)]);
    for (const row of f.rows.values())
      expect(row).toMatchObject({
        mode: "live",
        ownerUserId: 0,
        stateVersion: 1,
      });
    expect(await createHqTargetsStore(f.pool).read(2027)).toEqual(saved);
    expect((await store.history(2027)).entries[0]).toMatchObject({
      revision: 1,
      reason: "Approved by owner",
      updatedBy: 7,
    });
    expect(f.log.some(l => l.sql.endsWith("FOR UPDATE"))).toBe(true);
    expect(
      f.log
        .filter(l => l.sql.startsWith("INSERT"))
        .every(
          l =>
            Buffer.byteLength(String(l.params[4])) <=
            HQ_TARGETS_MAX_RECORD_BYTES
        )
    ).toBe(true);
  });
  it("increments revisions but never changes an audit row", async () => {
    const { f, store } = await seeded();
    const first = f.rows.get(auditId(1))!.state;
    f.setNow("2026-11-28T18:46:00.000Z");
    const next = input(1);
    next.annual.grossSales = "40000000.00";
    next.actorId = 8;
    next.reason = "Updated plan";
    expect((await store.save(next)).revision).toBe(2);
    expect(f.rows.get(auditId(1))!.state).toBe(first);
    expect((await store.history(2027)).entries.map(e => e.revision)).toEqual([
      2, 1,
    ]);
    expect(
      f.log
        .filter(l => l.sql.startsWith("UPDATE"))
        .every(l => l.params[3] === root)
    ).toBe(true);
    expect(f.log.some(l => l.sql.startsWith("DELETE"))).toBe(false);
  });
  it("rejects stale revisions and initially non-null revisions without writing", async () => {
    const { f, store } = await seeded();
    const before = structuredClone(f.rows);
    await expect(store.save(input(null))).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
    });
    await expect(store.save(input(2))).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
    });
    const fresh = fixture();
    await expect(
      createHqTargetsStore(fresh.pool).save(input(1))
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(f.rows).toEqual(before);
    expect(
      f.log.some(l => l.sql.startsWith("UPDATE") || l.sql.startsWith("INSERT"))
    ).toBe(false);
  });
  it("concurrent initial saves produce exactly one winner and one immutable snapshot", async () => {
    const f = fixture();
    const results = await Promise.allSettled([
      createHqTargetsStore(f.pool).save(input()),
      createHqTargetsStore(f.pool).save(input()),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toMatchObject([
      { reason: { code: "REVISION_CONFLICT" } },
    ]);
    expect(f.rows.size).toBe(2);
  });
  it("concurrent revision saves are atomic and the loser cannot overwrite", async () => {
    const { f, store } = await seeded();
    const a = input(1),
      b = input(1);
    a.annual.grossSales = "1.00";
    b.annual.grossSales = "2.00";
    const results = await Promise.allSettled([
      store.save(a),
      createHqTargetsStore(f.pool).save(b),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect((await store.history(2027)).entries.map(e => e.revision)).toEqual([
      2, 1,
    ]);
    expect(f.rows.size).toBe(3);
  });
  it("owns the input before waiting for authority", async () => {
    const f = fixture();
    let resolve!: () => void;
    const gate = new Promise<void>(r => {
      resolve = r;
    });
    let first = true;
    const store = createHqTargetsStore(f.pool, {
      guard: async () => {
        if (first) {
          first = false;
          await gate;
        }
      },
    });
    const mutable = input();
    const saving = store.save(mutable);
    mutable.annual.grossSales = "0.00";
    mutable.months[0].grossSales = "0.00";
    mutable.actorId = 99;
    mutable.reason = "tampered";
    resolve();
    expect(await saving).toMatchObject({
      annual: { grossSales: "37500000.00" },
      updatedBy: 7,
    });
    expect((await store.history(2027)).entries[0].reason).toBe(
      "Approved by owner"
    );
  });
  it("rolls back current as well as history if the audit insert fails, using only safe fixed errors", async () => {
    const { f, store } = await seeded();
    const before = structuredClone(f.rows);
    f.setFailure((sql, params) =>
      sql.startsWith("INSERT") && String(params[0]).includes(":audit:")
        ? new Error("password DATABASE secret")
        : null
    );
    await expect(store.save(input(1))).rejects.toEqual(
      new HqTargetsError("STORE_UNAVAILABLE")
    );
    expect(f.rows).toEqual(before);
    expect(f.log.some(l => l.sql === "ROLLBACK")).toBe(true);
    expect(f.log.some(l => l.sql === "COMMIT")).toBe(false);
  });
  it("rolls back a CAS miss without appending audit", async () => {
    const { f, store } = await seeded();
    const before = structuredClone(f.rows);
    f.setCasMiss(true);
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
    });
    expect(f.rows).toEqual(before);
    expect(f.log.some(l => l.sql.startsWith("INSERT"))).toBe(false);
  });
  it.each([
    { code: "ER_DUP_ENTRY", errno: 1062 },
    { code: "ER_LOCK_DEADLOCK", errno: 1213 },
    { code: "ER_LOCK_WAIT_TIMEOUT", errno: 1205 },
  ])(
    "maps SQL contention to safe conflict without retries: %s",
    async error => {
      const f = fixture();
      f.setFailure(sql => (sql.startsWith("INSERT") ? error : null));
      await expect(
        createHqTargetsStore(f.pool).save(input())
      ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
      expect(f.rows.size).toBe(0);
      expect(f.log.filter(l => l.sql === "BEGIN")).toHaveLength(1);
    }
  );
  it("paginates deterministically newest-first with a strict bound of 25", async () => {
    const f = fixture(),
      store = createHqTargetsStore(f.pool);
    for (let revision = 0; revision < 28; revision++)
      await store.save(input(revision || null));
    const one = await store.history(2027, 1),
      two = await store.history(2027, 2),
      three = await store.history(2027, 3);
    expect(one.entries.map(e => e.revision)).toEqual(
      Array.from({ length: 25 }, (_, i) => 28 - i)
    );
    expect(one.hasMore).toBe(true);
    expect(two.entries.map(e => e.revision)).toEqual([3, 2, 1]);
    expect(two.hasMore).toBe(false);
    expect(three.entries).toEqual([]);
    expect(
      f.log
        .filter(l => l.sql.includes("datasetId >="))
        .every(l => Number(l.params[2]) <= 25)
    ).toBe(true);
  });
  it("does not cross the year or namespace boundaries", async () => {
    const { f, store } = await seeded();
    f.rows.set("hq-targets-v1:2028", {
      ...f.rows.get(root)!,
      datasetId: "hq-targets-v1:2028",
    });
    f.rows.set("live:company:orbit:v1:sync", {
      ...f.rows.get(root)!,
      datasetId: "live:company:orbit:v1:sync",
    });
    expect((await store.history(2027)).entries).toHaveLength(1);
    expect(await store.read(2026)).toEqual(emptyHqTargetPlan(2026));
  });
  it.each([0, -1, 1.1, NaN, "1", Number.MAX_SAFE_INTEGER])(
    "rejects invalid pages %s before connecting",
    async page => {
      const f = fixture();
      await expect(
        createHqTargetsStore(f.pool).history(2027, page as number)
      ).rejects.toMatchObject({ code: "INPUT_INVALID" });
      expect(f.log).toHaveLength(0);
    }
  );
  it("rejects invalid year/save inputs, arbitrary IDs/raw JSON and invalid config without SQL", async () => {
    const f = fixture(),
      store = createHqTargetsStore(f.pool);
    await expect(store.read(1999)).rejects.toMatchObject({
      code: "INPUT_INVALID",
    });
    await expect(
      store.save({ ...input(), datasetId: "anything" } as HqTargetSaveInput)
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    await expect(
      store.save({ ...input(), state: "{}" } as HqTargetSaveInput)
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    await expect(
      store.save({
        ...input(),
        annual: { ...input().annual, grossSales: 1.2 },
      } as unknown as HqTargetSaveInput)
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    expect(() => createHqTargetsStore(null as unknown as Pool)).toThrow(
      "CONFIG_INVALID"
    );
    expect(() => createHqTargetsStore(f.pool, { guard: 4 } as never)).toThrow(
      "CONFIG_INVALID"
    );
    expect(f.log).toHaveLength(0);
  });
});

describe("authority guard and rollback", () => {
  it("fails before opening a connection and permanently latches denial across operations", async () => {
    const f = fixture();
    let allowed = false;
    const guard = vi.fn(async () => {
      if (!allowed) throw new Error("secret auth");
    });
    const store = createHqTargetsStore(f.pool, { guard });
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    allowed = true;
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    await expect(store.history(2027)).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(guard).toHaveBeenCalledTimes(1);
    expect(f.log).toHaveLength(0);
  });
  it("checks before and after every SQL and transaction boundary", async () => {
    const f = fixture();
    const events: string[] = [];
    f.setHook(sql => {
      events.push(sql);
    });
    await createHqTargetsStore(f.pool, {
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
    "revocation after %s releases connection and commits neither row",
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
      const store = createHqTargetsStore(f.pool, {
        guard: async () => {
          if (!allowed) throw Error("revoked");
        },
      });
      await expect(store.save(input())).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      expect(f.rows.size).toBe(0);
      expect(f.log.some(l => l.sql === "COMMIT")).toBe(false);
      expect(f.releases).toBe(1);
      allowed = true;
      await expect(store.read(2027)).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
    }
  );
  it("revocation in final pre-COMMIT check rolls back both staged writes", async () => {
    const f = fixture();
    let auditDone = false;
    let postAuditChecks = 0;
    f.setHook((sql, params) => {
      if (sql.startsWith("INSERT") && params[0] === auditId(1))
        auditDone = true;
    });
    const store = createHqTargetsStore(f.pool, {
      guard: async () => {
        if (auditDone && ++postAuditChecks === 2) throw Error("revoke");
      },
    });
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(f.rows.size).toBe(0);
    expect(f.log.some(l => l.sql === "ROLLBACK")).toBe(true);
    expect(f.log.some(l => l.sql === "COMMIT")).toBe(false);
  });
  it("revoked read does not return an observed plan", async () => {
    const { f } = await seeded();
    let allowed = true;
    f.setHook(sql => {
      if (sql.startsWith("SELECT")) allowed = false;
    });
    await expect(
      createHqTargetsStore(f.pool, {
        guard: async () => {
          if (!allowed) throw Error("revoke");
        },
      }).read(2027)
    ).rejects.toMatchObject({ code: "AUTH_DENIED" });
  });
  it("post-COMMIT denial withholds the response, latches forever and never retries committed save", async () => {
    const f = fixture();
    let allowed = true;
    f.setHook(sql => {
      if (sql === "COMMIT") allowed = false;
    });
    const store = createHqTargetsStore(f.pool, {
      guard: async () => {
        if (!allowed) throw Error("revoke");
      },
    });
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(f.rows.size).toBe(2);
    expect(f.log.filter(l => l.sql === "COMMIT")).toHaveLength(1);
    allowed = true;
    await expect(store.save(input())).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
  });
});

describe("persisted targets fail closed", () => {
  it.each([
    { mode: "sample" },
    { ownerUserId: 1 },
    { ownerUserId: null },
    { ownerUserId: "" },
    { stateVersion: 0 },
    { stateVersion: 1.1 },
    { stateVersion: "01" },
    { stateVersion: 2 },
    { state: "not JSON" },
    { state: "null" },
    { state: "[]" },
    { state: null },
    { stateBytes: 0 },
    { stateBytes: "" },
    { stateBytes: HQ_TARGETS_MAX_RECORD_BYTES + 1 },
    { state: " ".repeat(HQ_TARGETS_MAX_RECORD_BYTES + 1), stateBytes: 1 },
    { updatedAtMs: null },
    { updatedAtMs: 1 },
    { datasetId: "foreign" },
  ])("rejects corrupt row metadata %s without repairing", async override => {
    const { f, store } = await seeded();
    const before = structuredClone(f.rows);
    f.setOverrides(row => (row.datasetId === root ? override : {}));
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    expect(f.rows).toEqual(before);
    expect(
      f.log.some(l => l.sql.startsWith("UPDATE") || l.sql.startsWith("INSERT"))
    ).toBe(false);
  });
  it.each([
    { format: "v2" },
    { kind: "audit" },
    { year: 2028 },
    { revision: 2 },
    { updatedBy: 0 },
    { updatedAt: "2027-02-29T00:00:00.000Z" },
    { updatedAt: "2027-01-01T00:00:00Z" },
    { reason: "" },
    { reason: "a\nb" },
    { reason: "a".repeat(501) },
    { annual: {} },
    { months: [] },
    { arbitrary: true },
  ])("rejects corrupt persisted schema %s", async patch => {
    const { f, store } = await seeded();
    const row = f.rows.get(root)!;
    row.state = JSON.stringify({ ...JSON.parse(row.state), ...patch });
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("rejects persisted monthly imbalance", async () => {
    const { f, store } = await seeded();
    const row = f.rows.get(root)!;
    const state = JSON.parse(row.state);
    state.months[0].grossSales = "37500000.01";
    row.state = JSON.stringify(state);
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("validates object JSON responses and canonical numeric column strings", async () => {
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
  it("rejects missing or mismatched audit rather than silently repairing", async () => {
    const { f, store } = await seeded();
    const first = f.rows.get(auditId(1))!;
    f.rows.delete(auditId(1));
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    f.rows.set(auditId(1), first);
    const state = JSON.parse(first.state);
    state.reason = "tampered";
    first.state = JSON.stringify(state);
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("rejects orphan history instead of treating it as a new plan", async () => {
    const { f, store } = await seeded();
    f.rows.delete(root);
    await expect(store.read(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    await expect(store.save(input())).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    expect(f.rows.size).toBe(1);
  });
  it("rejects holes or corrupted older history snapshots", async () => {
    const { f, store } = await seeded();
    await store.save(input(1));
    f.rows.delete(auditId(1));
    await expect(store.history(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("rejects backwards/invalid database dates without writes", async () => {
    const { f, store } = await seeded();
    const before = structuredClone(f.rows);
    f.setNow("2026-11-28T18:44:59.000Z");
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    f.setNow("2027-02-29T00:00:00.000Z");
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    expect(f.rows).toEqual(before);
  });
});

describe("version and audit ordering boundaries", () => {
  it("never wraps the signed database revision", async () => {
    const { f, store } = await seeded();
    const current = f.rows.get(root)!,
      oldAudit = f.rows.get(auditId(1))!;
    current.stateVersion = HQ_TARGET_MAX_REVISION;
    current.state = JSON.stringify({
      ...JSON.parse(current.state),
      revision: HQ_TARGET_MAX_REVISION,
    });
    f.rows.delete(auditId(1));
    f.rows.set(auditId(HQ_TARGET_MAX_REVISION), {
      ...oldAudit,
      datasetId: auditId(HQ_TARGET_MAX_REVISION),
      stateVersion: HQ_TARGET_MAX_REVISION,
      state: JSON.stringify({
        ...JSON.parse(oldAudit.state),
        revision: HQ_TARGET_MAX_REVISION,
      }),
    });
    const before = structuredClone(f.rows);
    await expect(
      store.save(input(HQ_TARGET_MAX_REVISION))
    ).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
    expect(f.rows).toEqual(before);
  });
  it("rejects foreign malformed keys inside the reserved audit interval", async () => {
    const { f, store } = await seeded();
    f.rows.set(`${root}:audit:xyz`, {
      ...f.rows.get(auditId(1))!,
      datasetId: `${root}:audit:xyz`,
    });
    await expect(store.history(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("rejects a backwards older audit timestamp", async () => {
    const { f, store } = await seeded();
    await store.save(input(1));
    const row = f.rows.get(auditId(1))!;
    row.state = JSON.stringify({
      ...JSON.parse(row.state),
      updatedAt: "2026-11-29T00:00:00.000Z",
    });
    row.updatedAtMs = Date.parse("2026-11-29T00:00:00.000Z");
    await expect(store.history(2027)).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
});

describe("persistent optional JLT income targets", () => {
  it("roundtrips exact annual/monthly income across recreation and retains immutable revision values", async () => {
    const f = fixture(),
      store = createHqTargetsStore(f.pool);
    const first = input();
    first.annual.jltIncome = "999999999999999.99";
    first.months[0].jltIncome = "123456789012345.67";
    first.months[1].jltIncome = "0.00";
    const saved = await store.save(first);
    expect(await createHqTargetsStore(f.pool).read(2027)).toEqual(saved);
    expect(saved.annual.jltIncome).toBe("999999999999999.99");
    expect(saved.months[0].jltIncome).toBe("123456789012345.67");
    expect(saved.months[1].jltIncome).toBe("0.00");
    const immutable = f.rows.get(auditId(1))!.state;
    const second = input(1);
    second.annual.jltIncome = "123456789012345.68";
    second.months[0].jltIncome = "123456789012345.68";
    await store.save(second);
    const history = await store.history(2027);
    expect(
      history.entries.map(e => [
        e.revision,
        e.annual.jltIncome,
        e.months[0].jltIncome,
        e.months[1].jltIncome,
      ])
    ).toEqual([
      [2, "123456789012345.68", "123456789012345.68", "0.00"],
      [1, "999999999999999.99", "123456789012345.67", "0.00"],
    ]);
    expect(f.rows.get(auditId(1))!.state).toBe(immutable);
  });

  it("reads old snapshots with no income key without migration, writes, or weakened legacy validation", async () => {
    const { f, store } = await seeded();
    for (const row of f.rows.values()) {
      const state = JSON.parse(row.state);
      delete state.annual.jltIncome;
      state.months.forEach((month: Record<string, unknown>) => {
        delete month.jltIncome;
      });
      row.state = JSON.stringify(state);
    }
    const before = structuredClone(f.rows);
    const legacy = await store.read(2027);
    expect(legacy.annual).not.toHaveProperty("jltIncome");
    expect(legacy.months.every(month => !("jltIncome" in month))).toBe(true);
    expect((await store.history(2027)).entries[0].annual).not.toHaveProperty(
      "jltIncome"
    );
    expect(legacy.monthlyStatus.jltIncome).toEqual({
      specifiedMonths: 0,
      total: null,
      reconciliation: "unset",
    });
    expect(f.rows).toEqual(before);
    expect(
      f.log.some(l => /INSERT|UPDATE|DELETE|CREATE|ALTER/.test(l.sql))
    ).toBe(false);
    const upgraded = input(1);
    upgraded.months[2].jltIncome = "12.34";
    const saved = await store.save(upgraded);
    expect(saved.annual.jltIncome).toBeNull();
    expect(saved.months[2].jltIncome).toBe("12.34");
    expect(f.rows.get(auditId(1))).toEqual(before.get(auditId(1)));
  });

  it("preserves omitted income independently for annual and every month from the locked current revision", async () => {
    const f = fixture(),
      store = createHqTargetsStore(f.pool);
    const first = input();
    first.annual.jltIncome = "100.00";
    first.months[0].jltIncome = "10.01";
    first.months[1].jltIncome = "20.02";
    first.months[11].jltIncome = "0.00";
    await store.save(first);
    const older = input(1);
    older.annual.grossSales = "40000000.00";
    const saved = await createHqTargetsStore(f.pool).save(older);
    expect(saved.annual).toMatchObject({
      grossSales: "40000000.00",
      jltIncome: "100.00",
    });
    expect(saved.months.map(month => month.jltIncome)).toEqual([
      "10.01",
      "20.02",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      "0.00",
    ]);
    const patch = input(2);
    patch.months[0].jltIncome = null;
    patch.months[2].jltIncome = "1.23";
    const third = await store.save(patch);
    expect(third.annual.jltIncome).toBe("100.00");
    expect(third.months.map(month => month.jltIncome)).toEqual([
      null,
      "20.02",
      "1.23",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      "0.00",
    ]);
    expect((await store.history(2027)).entries[1].months[0].jltIncome).toBe(
      "10.01"
    );
  });

  it("explicit null clears only requested income periods and leaves zero and unrelated targets intact", async () => {
    const f = fixture(),
      store = createHqTargetsStore(f.pool);
    const first = input();
    first.annual.jltIncome = "100.00";
    first.months[0].jltIncome = "1.00";
    first.months[1].jltIncome = "0.00";
    await store.save(first);
    const clear = input(1);
    clear.annual.jltIncome = null;
    clear.months[0].jltIncome = null;
    const saved = await store.save(clear);
    expect(saved.annual).toMatchObject({
      jltIncome: null,
      grossSales: "37500000.00",
      grossMarginPct: "9.00",
    });
    expect(saved.months[0].jltIncome).toBeNull();
    expect(saved.months[1].jltIncome).toBe("0.00");
    expect(saved.monthlyStatus.jltIncome).toEqual({
      specifiedMonths: 1,
      total: "0.00",
      reconciliation: "no-annual",
    });
    expect((await store.history(2027)).entries[1].annual.jltIncome).toBe(
      "100.00"
    );
  });

  it("validates reconciliation after merging omitted annual or monthly income and rolls back without writes", async () => {
    const f = fixture(),
      store = createHqTargetsStore(f.pool);
    const first = input();
    first.annual.jltIncome = "10.00";
    first.months[0].jltIncome = "5.00";
    await store.save(first);
    const before = structuredClone(f.rows);
    f.log.length = 0;
    const lowerAnnual = input(1);
    lowerAnnual.annual.jltIncome = "4.99";
    const higherMonth = input(1);
    higherMonth.months[1].jltIncome = "5.01";
    const fullMismatch = input(1);
    fullMismatch.months.forEach(month => {
      month.jltIncome = "0.00";
    });
    for (const patch of [lowerAnnual, higherMonth, fullMismatch]) {
      await expect(store.save(patch)).rejects.toMatchObject({
        code: "INPUT_INVALID",
      });
    }
    expect(f.rows).toEqual(before);
    expect(f.log.some(l => /^(INSERT|UPDATE)\b/.test(l.sql))).toBe(false);
  });

  it.each([
    undefined,
    "1.0",
    "-0.01",
    "01.00",
    "NaN",
    1,
    "1000000000000000.00",
  ])(
    "rejects malformed explicit income %s before SQL rather than treating it as omission",
    async jltIncome => {
      const f = fixture(),
        store = createHqTargetsStore(f.pool);
      for (const period of ["annual", "month"] as const) {
        const patch = input();
        if (period === "annual") patch.annual.jltIncome = jltIncome as never;
        else patch.months[3].jltIncome = jltIncome as never;
        await expect(store.save(patch)).rejects.toMatchObject({
          code: "INPUT_INVALID",
        });
      }
      expect(f.log).toHaveLength(0);
    }
  );

  it("rejects malformed or imbalanced persisted income and a missing legacy metric in matching current/audit snapshots", async () => {
    for (const corrupt of ["income", "imbalance", "legacy"] as const) {
      const { f, store } = await seeded();
      for (const row of f.rows.values()) {
        const state = JSON.parse(row.state);
        if (corrupt === "income") state.months[0].jltIncome = "1.0";
        else if (corrupt === "imbalance") {
          state.annual.jltIncome = "1.00";
          state.months[0].jltIncome = "1.01";
        } else delete state.months[0].grossProfit;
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
    }
  });

  it("concurrent income edit and legacy omission save have one CAS winner and retain exact winner history", async () => {
    const f = fixture(),
      store = createHqTargetsStore(f.pool);
    const first = input();
    first.months[0].jltIncome = "10.00";
    await store.save(first);
    const edit = input(1),
      older = input(1);
    edit.months[0].jltIncome = "20.01";
    const results = await Promise.allSettled([
      store.save(edit),
      createHqTargetsStore(f.pool).save(older),
    ]);
    expect(
      results.filter(result => result.status === "rejected")
    ).toMatchObject([{ reason: { code: "REVISION_CONFLICT" } }]);
    const winners = results.filter(result => result.status === "fulfilled");
    expect(winners).toHaveLength(1);
    const winner = winners[0] as PromiseFulfilledResult<
      Awaited<ReturnType<typeof store.save>>
    >;
    const current = await store.read(2027);
    expect(current).toEqual(winner.value);
    expect(["10.00", "20.01"]).toContain(current.months[0].jltIncome);
    const history = await store.history(2027);
    expect(history.entries.map(e => e.revision)).toEqual([2, 1]);
    expect(history.entries[0].months[0].jltIncome).toBe(
      current.months[0].jltIncome
    );
    expect(history.entries[1].months[0].jltIncome).toBe("10.00");
  });

  it("captures explicit income before waiting for authority and does not alias caller values", async () => {
    const f = fixture();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let firstCheck = true;
    const store = createHqTargetsStore(f.pool, {
      guard: async () => {
        if (firstCheck) {
          firstCheck = false;
          await gate;
        }
      },
    });
    const mutable = input();
    mutable.months[0].jltIncome = "12.34";
    const pending = store.save(mutable);
    mutable.months[0].jltIncome = null;
    mutable.annual.jltIncome = "0.00";
    release();
    expect((await pending).months[0].jltIncome).toBe("12.34");
    expect((await store.history(2027)).entries[0].months[0].jltIncome).toBe(
      "12.34"
    );
  });
});
