import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { Pool } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import {
  HQ_ACTIONS_MAX_ACTIONS,
  HQ_ACTIONS_MAX_RECORD_BYTES,
  HQ_ACTIONS_MAX_REVISION,
  HqActionsError,
  emptyHqActionBoard,
  hqActionClientSaveSchema,
  hqActionDueDateSchema,
  type HqActionStoreSaveInput,
} from "../shared/management-hq-actions";
import {
  createHqActionsStore,
  HQ_ACTIONS_ROOT_ID,
} from "./management-hq-actions-store";
const root = HQ_ACTIONS_ROOT_ID;
const auditId = (r: number) => `${root}:audit:${String(r).padStart(10, "0")}`;
type Row = {
  datasetId: string;
  mode: string;
  ownerUserId: number;
  stateVersion: number;
  state: string;
  updatedAtMs: number;
};
type User = {
  id: number;
  role: string;
  isActive: number | boolean | string;
  portalStatus?: string;
  name: unknown;
};
const input = (expectedRevision = 0): HqActionStoreSaveInput => ({
  expectedRevision,
  title: "Review December plan",
  description: "Discuss owner and next steps\nRecord decision",
  ownerUserId: 8,
  dueDate: "2026-12-10",
  status: "open",
  outcome: "",
  actorId: 7,
});
/** Synthetic data only. Implements mysql2 execute result tuples, CAS and atomic rollback. */
function fixture() {
  let rows = new Map<string, Row>();
  const users = new Map<number, User>([
    [
      7,
      {
        id: 7,
        role: "super_admin",
        isActive: 1,
        portalStatus: "active",
        name: "Manager",
      },
    ],
    [8, { id: 8, role: "admin", isActive: 1, name: "Staff Owner" }],
    [9, { id: 9, role: "agent", isActive: 1, name: "Linked Agent" }],
  ]);
  let tail = Promise.resolve();
  let nowUtc = "2026-12-04T16:00:00.123Z";
  let hook:
    | ((sql: string, params: unknown[]) => void | Promise<void>)
    | undefined;
  let failure: ((sql: string, params: unknown[]) => unknown) | undefined;
  let overrides: ((row: Row) => Record<string, unknown>) | undefined;
  let casMiss = false;
  const log: { sql: string; params: unknown[] }[] = [];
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
          const error = failure?.(sql, params);
          if (error) throw error;
          const data = tx ?? rows;
          let result: unknown;
          const packet = (row: Row) => ({
            ...row,
            stateBytes: Buffer.byteLength(row.state, "utf8"),
            ...(overrides?.(row) ?? {}),
          });
          if (sql.startsWith("SELECT CONCAT")) result = [{ nowUtc }];
          else if (sql.includes(" FROM users ")) {
            const [owner, ...ids] = params;
            result = [...users.values()]
              .filter(u => ids.includes(u.id))
              .sort((a, b) => a.id - b.id)
              .map(u => ({
                ...u,
                name:
                  u.id === owner && typeof u.name === "string"
                    ? u.name.slice(0, 201)
                    : null,
              }));
          } else if (sql.includes("COUNT(*) AS auditCount")) {
            const matching = [...data.values()].filter(
              r =>
                r.datasetId >= String(params[0]) &&
                r.datasetId < String(params[1])
            );
            result = [
              {
                auditCount: matching.length,
                firstRevision: matching.length
                  ? Math.min(...matching.map(r => r.stateVersion))
                  : null,
                lastRevision: matching.length
                  ? Math.max(...matching.map(r => r.stateVersion))
                  : null,
              },
            ];
          } else if (sql.startsWith("SELECT") && sql.includes("datasetId >=")) {
            expect(params[2]).toBe("1"); // mysql2 prepared LIMIT must be a string, not DOUBLE.
            result = [...data.values()]
              .filter(
                r =>
                  r.datasetId >= String(params[0]) &&
                  r.datasetId < String(params[1])
              )
              .sort((a, b) => b.datasetId.localeCompare(a.datasetId))
              .slice(0, Number(params[2]))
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
            const [
              stateVersion,
              state,
              time,
              datasetId,
              mode,
              owner,
              revision,
            ] = params as [
              number,
              string,
              string,
              string,
              string,
              number,
              number,
            ];
            const row = data.get(datasetId);
            if (
              casMiss ||
              !row ||
              row.mode !== mode ||
              row.ownerUserId !== owner ||
              row.stateVersion !== revision
            )
              result = { affectedRows: 0 };
            else {
              data.set(datasetId, {
                ...row,
                stateVersion,
                state,
                updatedAtMs: Number(time) * 1000,
              });
              result = { affectedRows: 1 };
            }
          } else throw new Error("Unexpected synthetic SQL");
          await hook?.(sql, params);
          return [result, []];
        },
        async commit() {
          log.push({ sql: "COMMIT", params: [] });
          if (!tx) throw new Error("No synthetic transaction");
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
          log.push({ sql: "RELEASE", params: [] });
        },
      };
    },
  } as unknown as Pool;
  return {
    pool,
    users,
    log,
    get rows() {
      return rows;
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
    store = createHqActionsStore(f.pool);
  const board = await store.save(input());
  f.log.length = 0;
  return { f, store, board };
}
function expand(f: ReturnType<typeof fixture>, count: number, notes = "") {
  for (const id of [root, auditId(1)]) {
    const row = f.rows.get(id)!,
      doc = JSON.parse(row.state),
      first = doc.board.actions[0];
    doc.board.actions = Array.from({ length: count }, (_, i) => ({
      ...first,
      id: i === 0 ? first.id : randomUUID(),
      description: notes,
      outcome: notes,
    }));
    // Keep current and latest audit identical, including generated IDs.
    if (id === root) row.state = JSON.stringify(doc);
    else
      row.state = JSON.stringify({
        ...JSON.parse(f.rows.get(root)!.state),
        kind: "audit",
      });
  }
}

describe("HQ management actions fixed namespace store", () => {
  it("reads empty revision 0 without seeding any row", async () => {
    const f = fixture();
    expect(await createHqActionsStore(f.pool).read()).toEqual(
      emptyHqActionBoard()
    );
    expect(f.rows.size).toBe(0);
    expect(
      f.log.some(l => /INSERT|UPDATE|DELETE|CREATE|ALTER/.test(l.sql))
    ).toBe(false);
  });
  it("creates, edits, transitions status and preserves immutable full audits and provenance", async () => {
    const { f, store, board } = await seeded();
    const id = board.actions[0].id,
      originalAudit = f.rows.get(auditId(1))!.state;
    expect(board.actions[0]).toMatchObject({
      ownerName: "Staff Owner",
      createdBy: 7,
      updatedBy: 7,
      agentUserId: null,
    });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    f.setNow("2026-12-05T10:00:00.000Z");
    const saved = await store.save({
      ...input(1),
      id,
      status: "completed",
      outcome: "Approved budget",
      agentUserId: 9,
    });
    expect(saved).toMatchObject({
      revision: 2,
      actions: [
        {
          id,
          status: "completed",
          outcome: "Approved budget",
          agentUserId: 9,
          createdAt: board.actions[0].createdAt,
          updatedAt: "2026-12-05T10:00:00.000Z",
        },
      ],
    });
    expect(f.rows.get(auditId(1))!.state).toBe(originalAudit);
    expect([...f.rows.keys()]).toEqual([root, auditId(1), auditId(2)]);
    expect(JSON.parse(f.rows.get(auditId(2))!.state)).toMatchObject({
      kind: "audit",
      changedActionId: id,
      changedBy: 7,
      board: saved,
    });
    expect(await createHqActionsStore(f.pool).read()).toEqual(saved);
    const userQuery = f.log.find(l => l.sql.includes(" FROM users "))!;
    expect(userQuery.sql).toContain("ORDER BY id FOR UPDATE");
    expect(userQuery.sql).not.toMatch(/email|SELECT \*/i);
    expect(userQuery.params).toEqual([8, 7, 8, 9]);
    const update = f.log.find(l => l.sql.startsWith("UPDATE"))!;
    expect(update.sql).toContain(
      "WHERE datasetId = ? AND mode = ? AND ownerUserId = ? AND stateVersion = ?"
    );
    expect(update.params.slice(3)).toEqual([root, "live", 0, 1]);
    for (const row of f.rows.values())
      expect(row).toMatchObject({ mode: "live", ownerUserId: 0 });
  });
  it("edits one action without dropping other actions or their metadata", async () => {
    const { f, store, board } = await seeded();
    const second = await store.save({ ...input(1), title: "Second action" });
    const edited = await store.save({
      ...input(2),
      id: board.actions[0].id,
      status: "waiting",
    });
    expect(edited.actions).toHaveLength(2);
    expect(edited.actions[1]).toEqual(second.actions[1]);
    expect(f.rows.has(auditId(3))).toBe(true);
  });
  it.each([0, 2])(
    "rejects stale expectedRevision %s with no overwrite",
    async revision => {
      const { f, store } = await seeded(),
        before = structuredClone(f.rows);
      await expect(store.save(input(revision))).rejects.toMatchObject({
        code: "REVISION_CONFLICT",
      });
      expect(f.rows).toEqual(before);
      expect(
        f.log.some(
          l => l.sql.startsWith("UPDATE") || l.sql.startsWith("INSERT")
        )
      ).toBe(false);
    }
  );
  it.each([false, true])(
    "concurrent CAS has one winner (existing=%s)",
    async existing => {
      const f = fixture(),
        store = createHqActionsStore(f.pool);
      if (existing) await store.save(input());
      const results = await Promise.allSettled([
        store.save(input(existing ? 1 : 0)),
        createHqActionsStore(f.pool).save(input(existing ? 1 : 0)),
      ]);
      expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter(r => r.status === "rejected")).toMatchObject([
        { reason: { code: "REVISION_CONFLICT" } },
      ]);
      expect((await store.read()).revision).toBe(existing ? 2 : 1);
    }
  );
  it.each(["audit", "cas"])(
    "rolls back root and audit on %s failure",
    async kind => {
      const { f, store } = await seeded(),
        before = structuredClone(f.rows);
      if (kind === "audit")
        f.setFailure((sql, params) =>
          sql.startsWith("INSERT") && String(params[0]).includes(":audit:")
            ? new Error("synthetic raw SQL credentials")
            : undefined
        );
      else f.setCasMiss(true);
      await expect(store.save(input(1))).rejects.toEqual(
        new HqActionsError(
          kind === "audit" ? "STORE_UNAVAILABLE" : "REVISION_CONFLICT"
        )
      );
      expect(f.rows).toEqual(before);
      expect(f.log.some(l => l.sql === "ROLLBACK")).toBe(true);
      expect(f.log.some(l => l.sql === "COMMIT")).toBe(false);
    }
  );
  it.each([
    { code: "ER_DUP_ENTRY", errno: 1062 },
    { code: "ER_LOCK_DEADLOCK", errno: 1213 },
    { code: "ER_LOCK_WAIT_TIMEOUT", errno: 1205 },
  ])(
    "maps initial creation collision/contention to conflict %s",
    async error => {
      const f = fixture();
      f.setFailure(sql => (sql.startsWith("INSERT") ? error : undefined));
      await expect(
        createHqActionsStore(f.pool).save(input())
      ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
      expect(f.rows.size).toBe(0);
      expect(f.log.some(l => l.sql === "ROLLBACK")).toBe(true);
    }
  );
  it("never changes controls, samples, targets, history or other namespaces", async () => {
    const { f, store } = await seeded();
    const foreign = [
      "hq-history-v1:2026",
      "hq-targets-v1:2026",
      "live:company:orbit:v1:sync",
      "hq-regular-updates-v1",
      "sample:owner:7",
      `${root}-other`,
    ];
    for (const datasetId of foreign)
      f.rows.set(datasetId, {
        ...f.rows.get(root)!,
        datasetId,
        state: "untouched foreign",
      });
    const before = foreign.map(id => structuredClone(f.rows.get(id)));
    for (let r = 1; r < 23; r++)
      await store.save({
        ...input(r),
        id: JSON.parse(f.rows.get(root)!.state).board.actions[0].id,
      });
    expect(foreign.map(id => f.rows.get(id))).toEqual(before);
    expect(
      [...f.rows.keys()].filter(id => id.startsWith(`${root}:audit:`))
    ).toHaveLength(23);
    for (const entry of f.log) {
      expect(entry.sql).not.toMatch(
        /DELETE|CREATE|ALTER|REPLACE|ON DUPLICATE/i
      );
      if (entry.sql.startsWith("UPDATE")) expect(entry.params[3]).toBe(root);
      if (entry.sql.startsWith("INSERT"))
        expect(String(entry.params[0])).toMatch(
          new RegExp(`^${root}(:audit:[0-9]{10})?$`)
        );
      if (entry.sql.includes("datasetId >="))
        expect(entry.params.slice(0, 2)).toEqual([auditId(0), `${root}:audiu`]);
    }
  });
});

describe("HQ actions user validation and strict input limits", () => {
  it.each([
    { id: 8, role: "admin", isActive: 0, name: "Inactive" },
    { id: 8, role: "agent", isActive: 1, name: "Wrong role" },
  ])("requires freshly active staff owner %s", async user => {
    const f = fixture();
    f.users.set(8, user);
    await expect(
      createHqActionsStore(f.pool).save(input())
    ).rejects.toMatchObject({ code: "ASSIGNEE_UNAVAILABLE" });
    expect(f.rows.size).toBe(0);
    expect(f.log.some(l => /^(INSERT|UPDATE)/.test(l.sql))).toBe(false);
  });
  it("rejects missing owner and an owner who becomes inactive after a previous save", async () => {
    const { f, store } = await seeded(),
      before = structuredClone(f.rows);
    f.users.get(8)!.isActive = 0;
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "ASSIGNEE_UNAVAILABLE",
    });
    f.users.delete(8);
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "ASSIGNEE_UNAVAILABLE",
    });
    expect(f.rows).toEqual(before);
  });
  it.each([8, 10, 9])(
    "rejects invalid/nonagent/inactive linked agent %s",
    async agentUserId => {
      const f = fixture();
      if (agentUserId === 9) f.users.get(9)!.isActive = 0;
      await expect(
        createHqActionsStore(f.pool).save({ ...input(), agentUserId })
      ).rejects.toMatchObject({ code: "ASSIGNEE_UNAVAILABLE" });
      expect(f.rows.size).toBe(0);
    }
  );
  it.each([
    "owner@example.invalid",
    "x".repeat(201),
    null,
    "<b>owner</b>",
    "\nowner",
  ])("never returns unsafe directory name %s", async name => {
    const f = fixture();
    f.users.get(8)!.name = name;
    const saved = await createHqActionsStore(f.pool).save(input());
    expect(saved.actions[0].ownerName).toBe("Staff #8");
    expect(JSON.stringify(saved)).not.toContain("@");
  });
  it("allows active superadmin owner and explicit removal of agent link", async () => {
    const f = fixture(),
      store = createHqActionsStore(f.pool);
    const first = await store.save({
      ...input(),
      ownerUserId: 7,
      agentUserId: 9,
    });
    const saved = await store.save({
      ...input(1),
      ownerUserId: 7,
      id: first.actions[0].id,
      agentUserId: null,
    });
    expect(saved.actions[0]).toMatchObject({
      ownerUserId: 7,
      ownerName: "Manager",
      agentUserId: null,
    });
  });
  it.each([
    "2026-02-29",
    "2026-02-30",
    "2026-04-31",
    "2026-00-01",
    "2026-13-01",
    "2026-01-00",
    "2026-1-01",
    "0000-01-01",
    "2026-12-04T00:00:00Z",
  ])("rejects impossible/noncalendar date %s before SQL", async dueDate => {
    const f = fixture();
    await expect(
      createHqActionsStore(f.pool).save({ ...input(), dueDate })
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    expect(f.log).toHaveLength(0);
  });
  it.each(["2024-02-29", "2026-03-29", "2026-10-25", "2026-12-31"])(
    "London dates remain date-only across leap day and DST %s",
    dueDate => {
      expect(hqActionDueDateSchema.parse(dueDate)).toBe(dueDate);
    }
  );
  it.each([
    { title: "" },
    { title: " " },
    { title: "x".repeat(201) },
    { description: "x".repeat(1001) },
    { outcome: "x".repeat(1001) },
    { id: "not-a-uuid" },
    { ownerUserId: 0 },
    { ownerUserId: 1.1 },
    { agentUserId: -1 },
    { status: "done" },
    { expectedRevision: null },
    { expectedRevision: -1 },
    { expectedRevision: 1.1 },
    { actorId: 0 },
    { datasetId: "foreign" },
    { ownerName: "forged" },
    { userUri: "/admin/users/99" },
    { createdBy: 99 },
    { updatedAt: "spoof" },
  ])("invalid/unknown input never reaches SQL %s", async change => {
    const f = fixture();
    await expect(
      createHqActionsStore(f.pool).save({ ...input(), ...change } as never)
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    expect(f.log).toHaveLength(0);
  });
  it("client schema excludes actor provenance and permits exact field bounds", () => {
    const { actorId: _actorId, ...client } = input();
    expect(
      hqActionClientSaveSchema.safeParse({
        ...client,
        title: "x".repeat(200),
        description: "x".repeat(1000),
        outcome: "x".repeat(1000),
      }).success
    ).toBe(true);
    expect(hqActionClientSaveSchema.safeParse(input()).success).toBe(false);
  });
  it("unknown existing id is not an implicit create", async () => {
    const f = fixture();
    await expect(
      createHqActionsStore(f.pool).save({ ...input(), id: randomUUID() })
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    expect(f.rows.size).toBe(0);
  });
  it("captures owned input before first await", async () => {
    const f = fixture();
    let release!: () => void,
      first = true;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const store = createHqActionsStore(f.pool, {
      guard: async () => {
        if (first) {
          first = false;
          await gate;
        }
      },
    });
    const mutable = input(),
      saving = store.save(mutable);
    mutable.title = "mutated";
    mutable.actorId = 99;
    mutable.ownerUserId = 99;
    release();
    expect((await saving).actions[0]).toMatchObject({
      title: "Review December plan",
      createdBy: 7,
      ownerUserId: 8,
    });
  });
  it("enforces 200-action limit without dropping a row", async () => {
    const { f, store } = await seeded();
    expand(f, HQ_ACTIONS_MAX_ACTIONS);
    const before = structuredClone(f.rows);
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INPUT_INVALID",
    });
    expect(f.rows).toEqual(before);
    expect((await store.read()).actions).toHaveLength(200);
  });
  it("UTF-8 cap is enforced on encoding as well as persisted row loading", async () => {
    const { f, store, board } = await seeded();
    expand(f, 199, "x".repeat(1000));
    // Existing board fits, but replacing one ASCII action with 4-byte Unicode crosses the cap.
    const doc = JSON.parse(f.rows.get(root)!.state);
    for (let i = 0; i < 120; i++) {
      doc.board.actions[i].description = "é".repeat(1000);
    }
    // Ensure a valid root close enough to the byte ceiling for one permitted UTF-16 note edit to exceed it.
    while (
      Buffer.byteLength(JSON.stringify(doc)) >
      HQ_ACTIONS_MAX_RECORD_BYTES - 1200
    ) {
      const action = doc.board.actions.find((a: { description: string }) =>
        a.description.startsWith("é")
      );
      if (!action) break;
      action.description = "x".repeat(1000);
    }
    for (const id of [root, auditId(1)])
      f.rows.get(id)!.state = JSON.stringify({
        ...doc,
        kind: id === root ? "current" : "audit",
      });
    const size = Buffer.byteLength(f.rows.get(root)!.state);
    expect(size).toBeLessThanOrEqual(HQ_ACTIONS_MAX_RECORD_BYTES);
    const before = structuredClone(f.rows);
    await expect(
      store.save({
        ...input(1),
        id: board.actions[0].id,
        description: "é".repeat(1000),
        outcome: "é".repeat(1000),
      })
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    expect(f.rows).toEqual(before);
  });
});

describe("HQ actions permanently latched fresh authority", () => {
  it("surrounds acquisition, begin, all SQL and commit with guards", async () => {
    const f = fixture(),
      events: string[] = [];
    f.setHook(sql => {
      events.push(sql);
    });
    await createHqActionsStore(f.pool, {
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
  it.each(["CONNECT", "BEGIN", "USERS", "ROOT", "AUDIT"])(
    "revocation after %s rolls back and never reopens",
    async boundary => {
      const f = fixture();
      let allowed = true;
      f.setHook((sql, params) => {
        if (
          sql === boundary ||
          (boundary === "USERS" && sql.includes(" FROM users ")) ||
          (boundary === "ROOT" &&
            sql.startsWith("INSERT") &&
            params[0] === root) ||
          (boundary === "AUDIT" &&
            sql.startsWith("INSERT") &&
            params[0] === auditId(1))
        )
          allowed = false;
      });
      const store = createHqActionsStore(f.pool, {
        guard: async () => {
          if (!allowed) throw new Error("synthetic SQL credentials");
        },
      });
      await expect(store.save(input())).rejects.toEqual(
        new HqActionsError("AUTH_DENIED")
      );
      expect(f.rows.size).toBe(0);
      expect(f.log.filter(l => l.sql === "RELEASE")).toHaveLength(1);
      expect(f.log.some(l => l.sql === "COMMIT")).toBe(false);
      allowed = true;
      const calls = f.log.length;
      await expect(store.read()).rejects.toMatchObject({ code: "AUTH_DENIED" });
      expect(f.log).toHaveLength(calls);
    }
  );
  it("fresh authority revoked after UPDATE rolls back both revisions", async () => {
    const { f } = await seeded(),
      before = structuredClone(f.rows);
    let allowed = true;
    f.setHook(sql => {
      if (sql.startsWith("UPDATE")) allowed = false;
    });
    const store = createHqActionsStore(f.pool, {
      guard: async () => {
        if (!allowed) throw Error("revoked");
      },
    });
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "AUTH_DENIED",
    });
    expect(f.rows).toEqual(before);
    expect(f.log.some(l => l.sql === "COMMIT")).toBe(false);
  });
  it.each(["admin", "missing", "inactive", "suspended"])(
    "locked fresh actor denial overrides parent success: %s",
    async kind => {
      const f = fixture();
      if (kind === "missing") f.users.delete(7);
      else if (kind === "inactive") f.users.get(7)!.isActive = 0;
      else if (kind === "suspended") f.users.get(7)!.portalStatus = "suspended";
      else f.users.get(7)!.role = "admin";
      const store = createHqActionsStore(f.pool, { guard: async () => {} });
      await expect(store.save(input())).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      expect(f.rows.size).toBe(0);
      f.users.set(7, {
        id: 7,
        role: "super_admin",
        isActive: 1,
        name: "Restored",
      });
      await expect(store.read()).rejects.toMatchObject({ code: "AUTH_DENIED" });
    }
  );
  it("denies without I/O, retains trusted safe auth errors, and latches", async () => {
    const f = fixture(),
      error = new TRPCError({
        code: "FORBIDDEN",
        message: "Active Super Admin access required.",
      });
    const guard = vi.fn(async () => {
        throw error;
      }),
      store = createHqActionsStore(f.pool, { guard });
    await expect(store.read()).rejects.toBe(error);
    await expect(store.save(input())).rejects.toBe(error);
    expect(guard).toHaveBeenCalledOnce();
    expect(f.log).toHaveLength(0);
  });
  it.each([
    new TRPCError({ code: "FORBIDDEN", message: "synthetic SQL credentials" }),
    new TRPCError({
      code: "FORBIDDEN",
      message: "Active Super Admin access required.",
      cause: new Error("synthetic raw SQL"),
    }),
  ])("sanitizes arbitrary TRPC guard errors and raw causes", async error => {
    const f = fixture();
    const store = createHqActionsStore(f.pool, {
      guard: async () => {
        throw error;
      },
    });
    await expect(store.read()).rejects.toEqual(
      new HqActionsError("AUTH_DENIED")
    );
    expect(f.log).toHaveLength(0);
  });
  it("captures guard reference rather than mutable options", async () => {
    const f = fixture(),
      options = {
        guard: async () => {
          throw Error("deny");
        },
      };
    const store = createHqActionsStore(f.pool, options);
    options.guard = async () => {};
    await expect(store.read()).rejects.toMatchObject({ code: "AUTH_DENIED" });
  });
  it("final precommit denial rolls back and postcommit denial withholds without retries", async () => {
    for (const postcommit of [false, true]) {
      const f = fixture();
      let auditDone = false,
        commits = false,
        checks = 0;
      f.setHook((sql, params) => {
        if (sql.startsWith("INSERT") && params[0] === auditId(1))
          auditDone = true;
        if (sql === "COMMIT") commits = true;
      });
      const store = createHqActionsStore(f.pool, {
        guard: async () => {
          if (postcommit ? commits : auditDone && ++checks === 2)
            throw Error("deny");
        },
      });
      await expect(store.save(input())).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      expect(f.rows.size).toBe(postcommit ? 2 : 0);
      await expect(store.save(input())).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      expect(f.log.filter(l => l.sql === "COMMIT")).toHaveLength(
        postcommit ? 1 : 0
      );
    }
  });
});

describe("HQ actions malformed persisted state fails closed", () => {
  it.each([
    { datasetId: "foreign" },
    { mode: "sample" },
    { ownerUserId: 7 },
    { stateVersion: 2 },
    { stateVersion: "01" },
    { updatedAtMs: 1 },
    { state: null },
    { state: "not json" },
    { stateBytes: HQ_ACTIONS_MAX_RECORD_BYTES + 1 },
  ])("rejects metadata/schema corruption %s", async override => {
    const { f, store } = await seeded(),
      before = structuredClone(f.rows);
    f.setOverrides(row => (row.datasetId === root ? override : {}));
    await expect(store.read()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    expect(f.rows).toEqual(before);
  });
  it.each([
    "unknown",
    "wrong format",
    "count",
    "duplicate",
    "date",
    "provenance",
  ])("rejects document corruption %s", async kind => {
    const { f, store } = await seeded(),
      row = f.rows.get(root)!,
      doc = JSON.parse(row.state);
    if (kind === "unknown") doc.board.userUri = "foreign";
    if (kind === "wrong format") doc.format = "hq-targets-v1";
    if (kind === "count")
      doc.board.actions = Array(201).fill(doc.board.actions[0]);
    if (kind === "duplicate") doc.board.actions.push(doc.board.actions[0]);
    if (kind === "date") doc.board.actions[0].dueDate = "2026-02-30";
    if (kind === "provenance") doc.board.actions[0].updatedBy = 99;
    row.state = JSON.stringify(doc);
    await expect(store.read()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it.each(["missing audit", "orphan", "mismatch", "newer audit", "older hole"])(
    "never silently repairs %s",
    async kind => {
      const { f, store } = await seeded();
      if (kind === "missing audit") f.rows.delete(auditId(1));
      if (kind === "orphan") f.rows.delete(root);
      if (kind === "mismatch") {
        const row = f.rows.get(auditId(1))!,
          doc = JSON.parse(row.state);
        doc.board.actions[0].title = "tampered";
        row.state = JSON.stringify(doc);
      }
      if (kind === "newer audit")
        f.rows.set(auditId(2), {
          ...f.rows.get(auditId(1))!,
          datasetId: auditId(2),
          stateVersion: 2,
        });
      if (kind === "older hole") {
        await store.save(input(1));
        f.rows.delete(auditId(1));
      }
      const before = structuredClone(f.rows);
      await expect(store.read()).rejects.toMatchObject({
        code: "INVALID_PERSISTED_STATE",
      });
      await expect(
        store.save(input(kind === "older hole" ? 2 : 1))
      ).rejects.toMatchObject({ code: "INVALID_PERSISTED_STATE" });
      expect(f.rows).toEqual(before);
    }
  );
  it("rejects UTF-8 oversized persisted root and a backwards DB clock", async () => {
    const { f, store } = await seeded();
    f.setNow("2026-01-01T00:00:00.000Z");
    await expect(store.save(input(1))).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    f.rows.get(root)!.state = "é".repeat(HQ_ACTIONS_MAX_RECORD_BYTES / 2 + 1);
    await expect(store.read()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("never wraps database revision limit", async () => {
    const { f, store } = await seeded();
    await expect(
      store.save(input(HQ_ACTIONS_MAX_REVISION + 1))
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    expect(f.rows.size).toBe(2);
  });
  it("sanitizes unknown connection and SQL failures", async () => {
    const f = fixture();
    f.setFailure(() => new Error("synthetic raw SQL password"));
    await expect(createHqActionsStore(f.pool).read()).rejects.toEqual(
      new HqActionsError("STORE_UNAVAILABLE")
    );
    expect(() => createHqActionsStore(null as never)).toThrow(
      "STORE_UNAVAILABLE"
    );
    expect(() =>
      createHqActionsStore(f.pool, { unknown: true } as never)
    ).toThrow("STORE_UNAVAILABLE");
  });
});
