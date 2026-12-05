import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { Pool } from "mysql2/promise";
import { users } from "../drizzle/schema";
import {
  hqReadRequestActor,
  requireFreshHqReadActor,
  requireHqReadBackgroundActor,
} from "./management-hq-read-actor";
import { requireFreshHqSuperAdmin } from "./management-hq-store";
import * as background from "./management-hq-background-pool";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";
import {
  adminProcedure,
  protectedProcedure,
  publicProcedure,
  router,
} from "./_core/trpc";
import type { TrpcContext } from "./_core/context";

const offline = vi.hoisted(() => ({
  databaseUrl: "mysql://synthetic-unused@invalid.invalid/hq_read_actor_test",
  createPool: vi.fn(() => {
    throw new Error("A read-actor unit test must never create a database pool");
  }),
}));

// Keep both strict guards, startup-binding checks and deadlines real. Only the
// captured URL and pool factory are replaced; all SQL uses local fixtures.
vi.mock("./management-hq-background-config", () => ({
  HQ_BACKGROUND_STARTUP_DATABASE_URL: offline.databaseUrl,
}));
vi.mock("mysql2/promise", () => ({ createPool: offline.createPool }));

const ID = 47;
const actor = { id: ID, role: "super_admin", email: READ_ONLY_PORTAL_EMAIL };
const ordinaryActor = { ...actor, email: "ordinary-admin@example.test" };
const statuses = [
  "onboarding",
  "active",
  "paused",
  "suspended",
  "in_notice",
  "cancelled",
] as const;
const forbidden = {
  code: "FORBIDDEN",
  message: "Active Super Admin access required.",
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    ...actor,
    isActive: true,
    portalStatus: "onboarding",
    ...overrides,
  };
}

function readActor(overrides: Record<string, unknown> = {}) {
  return hqReadRequestActor({ ...actor, ...overrides }, "query");
}

function drizzleFixture(initialRows: unknown = [row()]) {
  let rows = initialRows;
  const limit = vi.fn(async (_count: number) => rows);
  const where = vi.fn((_condition: unknown) => ({ limit }));
  const from = vi.fn((_table: unknown) => ({ where }));
  const select = vi.fn((_projection: unknown) => ({ from }));
  return {
    db: { select },
    select,
    from,
    where,
    limit,
    setRows(next: unknown) {
      rows = next;
    },
  };
}

function rawFixture(
  initialRows: unknown = [row({ id: String(ID), isActive: "1" })]
) {
  let rows = initialRows;
  const execute = vi.fn(async (_sql: string, _args: unknown[]) => [rows]);
  return {
    pool: { execute } as unknown as Pool,
    execute,
    setRows(next: unknown) {
      rows = next;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DATABASE_URL", offline.databaseUrl);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  expect(offline.createPool).not.toHaveBeenCalled();
});

describe("HQ read request-local provenance", () => {
  it.each([
    READ_ONLY_PORTAL_EMAIL,
    `  ${READ_ONLY_PORTAL_EMAIL.toUpperCase()}\t`,
  ])(
    "brands only a cloned normalized exact-email query actor: %s",
    async email => {
      const original = Object.freeze({ ...actor, email, readOnly: true });
      const branded = hqReadRequestActor(original, "query");
      expect(branded).not.toBe(original);
      expect(branded).toEqual(original);
      expect(Object.getOwnPropertySymbols(original)).toEqual([]);
      expect(Reflect.ownKeys(original)).toEqual([
        "id",
        "role",
        "email",
        "readOnly",
      ]);
      expect(branded.email).toBe(email);
      const symbols = Object.getOwnPropertySymbols(branded);
      expect(symbols).toHaveLength(1);
      expect(
        Object.getOwnPropertyDescriptor(branded, symbols[0])
      ).toMatchObject({
        value: true,
        enumerable: false,
        writable: false,
        configurable: false,
      });
      expect(Object.keys(branded)).toEqual(Object.keys(original));
      expect(Object.getOwnPropertySymbols({ ...branded })).toEqual([]);
      expect(JSON.stringify(branded)).toBe(JSON.stringify(original));
      await expect(
        requireFreshHqReadActor(drizzleFixture().db, branded)
      ).resolves.toBeUndefined();
      await expect(
        requireFreshHqReadActor(drizzleFixture().db, original)
      ).rejects.toMatchObject(forbidden);
    }
  );

  it.each([
    "ordinary-admin@example.test",
    `${READ_ONLY_PORTAL_EMAIL}.evil.test`,
    `prefix-${READ_ONLY_PORTAL_EMAIL}`,
    "1t0pbsh3+readonly@mail.grokbot.com",
    "1t0pbsh3@mail.grokbot.com\u200b",
    "",
    null,
    undefined,
    47,
  ])(
    "does not turn a client readOnly flag into authority for %s",
    async email => {
      const original = { ...actor, email, readOnly: true };
      const candidate = hqReadRequestActor(original, "query");
      expect(candidate).toBe(original);
      expect(Object.getOwnPropertySymbols(candidate)).toEqual([]);
      await expect(
        requireFreshHqReadActor(drizzleFixture().db, candidate)
      ).rejects.toMatchObject(forbidden);
      const raw = rawFixture();
      await expect(
        requireHqReadBackgroundActor(raw.pool, ID, candidate)
      ).rejects.toMatchObject({ code: "AUTH_DENIED" });
      expect(raw.execute.mock.calls[0][0]).not.toContain("portalStatus,email");
    }
  );

  it("JSON, spread, string keys and a same-description symbol cannot mint the private brand", async () => {
    const branded = readActor();
    const symbol = Object.getOwnPropertySymbols(branded)[0];
    const candidates = [
      JSON.parse(JSON.stringify(branded)),
      { ...branded },
      JSON.parse(
        JSON.stringify({
          ...actor,
          readOnly: true,
          readRequest: true,
          "hq-read-only-query": true,
          "Symbol(hq-read-only-query)": true,
        })
      ),
      { ...actor, [Symbol(symbol.description)]: true },
    ];
    for (const candidate of candidates) {
      expect(Object.getOwnPropertySymbols(candidate)).not.toContain(symbol);
      await expect(
        requireFreshHqReadActor(drizzleFixture().db, candidate)
      ).rejects.toMatchObject(forbidden);
      await expect(
        requireHqReadBackgroundActor(rawFixture().pool, ID, candidate)
      ).rejects.toMatchObject({ code: "AUTH_DENIED" });
    }
  });

  it.each(["mutation", "subscription"] as const)(
    "%s never mints provenance and strips an already branded input without mutating it",
    async type => {
      const original = { ...actor };
      expect(hqReadRequestActor(original, type)).toBe(original);
      expect(Object.getOwnPropertySymbols(original)).toEqual([]);
      const branded = readActor();
      const stripped = hqReadRequestActor(branded, type);
      expect(stripped).not.toBe(branded);
      expect(stripped).toEqual(original);
      expect(Object.getOwnPropertySymbols(stripped)).toEqual([]);
      expect(Object.getOwnPropertySymbols(branded)).toHaveLength(1);
      await expect(
        requireFreshHqReadActor(drizzleFixture().db, stripped)
      ).rejects.toMatchObject(forbidden);
      await expect(
        requireHqReadBackgroundActor(rawFixture().pool, ID, stripped)
      ).rejects.toMatchObject({ code: "AUTH_DENIED" });
    }
  );

  it("a changed email invalidates an existing brand and a later request removes it", async () => {
    const branded = readActor();
    branded.email = ordinaryActor.email;
    await expect(
      requireFreshHqReadActor(drizzleFixture().db, branded)
    ).rejects.toMatchObject(forbidden);
    await expect(
      requireHqReadBackgroundActor(rawFixture().pool, ID, branded)
    ).rejects.toMatchObject({ code: "AUTH_DENIED" });
    const next = hqReadRequestActor(branded, "query");
    expect(next).not.toBe(branded);
    expect(Object.getOwnPropertySymbols(next)).toEqual([]);
    expect(Object.getOwnPropertySymbols(branded)).toHaveLength(1);
  });
});

describe("fresh Drizzle HQ read authority", () => {
  it("selects exactly five fresh authority fields for the exact actor ID, bounded to two rows", async () => {
    const fixture = drizzleFixture();
    await requireFreshHqReadActor(fixture.db, readActor());
    expect(fixture.select).toHaveBeenCalledOnce();
    expect(fixture.select).toHaveBeenCalledWith({
      id: users.id,
      role: users.role,
      isActive: users.isActive,
      portalStatus: users.portalStatus,
      email: users.email,
    });
    expect(fixture.from).toHaveBeenCalledOnce();
    expect(fixture.from).toHaveBeenCalledWith(users);
    expect(fixture.where).toHaveBeenCalledOnce();
    expect(fixture.where).toHaveBeenCalledWith(eq(users.id, ID));
    expect(fixture.limit).toHaveBeenCalledOnce();
    expect(fixture.limit).toHaveBeenCalledWith(2);
  });

  it.each(statuses)("restricted read status matrix: %s", async portalStatus => {
    const check = requireFreshHqReadActor(
      drizzleFixture([row({ portalStatus })]).db,
      readActor()
    );
    if (portalStatus === "active" || portalStatus === "onboarding") {
      await expect(check).resolves.toBeUndefined();
    } else {
      await expect(check).rejects.toMatchObject(forbidden);
    }
  });

  it.each([
    { role: "admin" },
    { role: "agent" },
    { isActive: false },
    { isActive: 1 },
    { isActive: "1" },
    { id: ID + 1 },
    { id: String(ID) },
    { email: ordinaryActor.email },
    { email: `${READ_ONLY_PORTAL_EMAIL}.evil.test` },
    { email: null },
    { email: undefined },
    { portalStatus: undefined },
    { portalStatus: "ACTIVE" },
  ])("rechecks fresh row revocation between calls: %j", async change => {
    const fixture = drizzleFixture();
    const branded = readActor();
    await requireFreshHqReadActor(fixture.db, branded);
    fixture.setRows([row(change)]);
    await expect(
      requireFreshHqReadActor(fixture.db, branded)
    ).rejects.toMatchObject(forbidden);
    expect(fixture.select).toHaveBeenCalledTimes(2);
    expect(fixture.limit).toHaveBeenCalledTimes(2);
  });

  it("accepts normalized exact fresh DB email, not just the session email", async () => {
    const fixture = drizzleFixture([
      row({ email: ` ${READ_ONLY_PORTAL_EMAIL.toUpperCase()} ` }),
    ]);
    await expect(
      requireFreshHqReadActor(fixture.db, readActor())
    ).resolves.toBeUndefined();
  });

  it.each([
    ["missing", []],
    ["duplicate", [row(), row()]],
    ["not an array", { 0: row(), length: 1 }],
    ["null result", null],
    ["null row", [null]],
  ])(
    "denies %s fresh result even after a prior successful read",
    async (_label, rows) => {
      const fixture = drizzleFixture();
      const branded = readActor();
      await requireFreshHqReadActor(fixture.db, branded);
      fixture.setRows(rows);
      await expect(
        requireFreshHqReadActor(fixture.db, branded)
      ).rejects.toMatchObject(forbidden);
      expect(fixture.select).toHaveBeenCalledTimes(2);
    }
  );

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "47", null])(
    "denies malformed branded actor ID %s",
    async id => {
      await expect(
        requireFreshHqReadActor(drizzleFixture().db, readActor({ id }))
      ).rejects.toMatchObject(forbidden);
    }
  );

  it.each(["admin", "agent", "user"])(
    "an exact email never substitutes for the session super_admin role: %s",
    async role => {
      await expect(
        requireFreshHqReadActor(drizzleFixture().db, readActor({ role }))
      ).rejects.toMatchObject(forbidden);
    }
  );

  it("keeps missing-database and original SQL errors distinct from authorization denial", async () => {
    await expect(
      requireFreshHqReadActor(null, readActor())
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Management HQ access could not be verified.",
    });
    const fixture = drizzleFixture();
    const failure = new Error("synthetic SELECT failure");
    fixture.limit.mockRejectedValueOnce(failure);
    await expect(requireFreshHqReadActor(fixture.db, readActor())).rejects.toBe(
      failure
    );
    expect(fixture.select).toHaveBeenCalledOnce();
  });
});

describe("untagged calls preserve actual original strict guards", () => {
  it.each(statuses)(
    "ordinary administrator Drizzle status matrix: %s",
    async portalStatus => {
      const fixture = drizzleFixture([
        row({ portalStatus, email: ordinaryActor.email }),
      ]);
      const candidate = hqReadRequestActor(ordinaryActor, "query");
      expect(candidate).toBe(ordinaryActor);
      for (const check of [
        requireFreshHqReadActor(fixture.db, candidate),
        requireFreshHqSuperAdmin(fixture.db, candidate),
      ]) {
        if (portalStatus === "active")
          await expect(check).resolves.toBeUndefined();
        else await expect(check).rejects.toMatchObject(forbidden);
      }
      expect(fixture.select).toHaveBeenCalledTimes(2);
      for (const [projection] of fixture.select.mock.calls) {
        expect(Object.keys(projection as object)).toEqual([
          "id",
          "role",
          "isActive",
          "portalStatus",
        ]);
      }
    }
  );

  it.each(statuses)(
    "ordinary administrator raw status matrix: %s",
    async portalStatus => {
      const fixture = rawFixture([
        row({ portalStatus, email: ordinaryActor.email, isActive: 1 }),
      ]);
      for (const check of [
        requireHqReadBackgroundActor(fixture.pool, ID, ordinaryActor),
        background.requireHqBackgroundActor(fixture.pool, ID),
      ]) {
        if (portalStatus === "active")
          await expect(check).resolves.toBeUndefined();
        else await expect(check).rejects.toMatchObject({ code: "AUTH_DENIED" });
      }
      expect(fixture.execute).toHaveBeenCalledTimes(2);
      for (const call of fixture.execute.mock.calls) {
        expect(call).toEqual([
          "SELECT id,role,isActive,portalStatus FROM users WHERE id = ? LIMIT 2",
          [ID],
        ]);
      }
    }
  );

  it("the actual original guards still reject onboarding even if passed a branded actor", async () => {
    await expect(
      requireFreshHqSuperAdmin(drizzleFixture().db, readActor())
    ).rejects.toMatchObject(forbidden);
    await expect(
      background.requireHqBackgroundActor(rawFixture().pool, ID)
    ).rejects.toMatchObject({ code: "AUTH_DENIED" });
  });

  it.each([{ role: "admin" }, { isActive: false }, { id: ID + 1 }])(
    "ordinary administrator fresh Drizzle revocation is still strict: %j",
    async change => {
      await expect(
        requireFreshHqReadActor(
          drizzleFixture([row({ portalStatus: "active", ...change })]).db,
          ordinaryActor
        )
      ).rejects.toMatchObject(forbidden);
    }
  );

  it("the reserved session email alone remains untagged and cannot admit onboarding", async () => {
    await expect(
      requireFreshHqReadActor(drizzleFixture().db, actor)
    ).rejects.toMatchObject(forbidden);
    await expect(
      requireHqReadBackgroundActor(rawFixture().pool, ID, actor)
    ).rejects.toMatchObject({ code: "AUTH_DENIED" });
  });

  it("ordinary active admins need neither reserved fresh email nor a readOnly flag", async () => {
    const fixture = drizzleFixture([
      row({ portalStatus: "active", email: null }),
    ]);
    const candidate = { ...ordinaryActor, readOnly: true };
    await expect(
      requireFreshHqReadActor(fixture.db, candidate)
    ).resolves.toBeUndefined();
    expect(
      Object.keys(fixture.select.mock.calls[0][0] as object)
    ).not.toContain("email");
  });
});

describe("fresh raw-pool HQ read authority", () => {
  it("uses the supplied pool and exact actor ID with a bounded five-field SELECT", async () => {
    const fixture = rawFixture();
    await requireHqReadBackgroundActor(fixture.pool, ID, readActor());
    expect(fixture.execute).toHaveBeenCalledOnce();
    expect(fixture.execute).toHaveBeenCalledWith(
      "SELECT id,role,isActive,portalStatus,email FROM users WHERE id = ? LIMIT 2",
      [ID]
    );
  });

  it.each(statuses)(
    "restricted raw read status matrix: %s",
    async portalStatus => {
      const check = requireHqReadBackgroundActor(
        rawFixture([row({ portalStatus, isActive: 1 })]).pool,
        ID,
        readActor()
      );
      if (portalStatus === "active" || portalStatus === "onboarding") {
        await expect(check).resolves.toBeUndefined();
      } else {
        await expect(check).rejects.toMatchObject(forbidden);
      }
    }
  );

  it.each([1, "1", true])(
    "accepts raw Number-compatible active value %s",
    async isActive => {
      await expect(
        requireHqReadBackgroundActor(
          rawFixture([row({ id: String(ID), isActive })]).pool,
          ID,
          readActor()
        )
      ).resolves.toBeUndefined();
    }
  );

  it.each([
    { role: "admin" },
    { role: "agent" },
    { isActive: 0 },
    { isActive: "0" },
    { isActive: false },
    { isActive: 2 },
    { isActive: "true" },
    { isActive: null },
    { isActive: undefined },
    { id: ID + 1 },
    { id: "not-an-id" },
    { email: ordinaryActor.email },
    { email: `${READ_ONLY_PORTAL_EMAIL}.evil.test` },
    { email: null },
    { email: undefined },
    { portalStatus: undefined },
  ])("rechecks raw authority revocation between calls: %j", async change => {
    const fixture = rawFixture();
    const branded = readActor();
    await requireHqReadBackgroundActor(fixture.pool, ID, branded);
    fixture.setRows([row({ isActive: 1, ...change })]);
    await expect(
      requireHqReadBackgroundActor(fixture.pool, ID, branded)
    ).rejects.toMatchObject(forbidden);
    expect(fixture.execute).toHaveBeenCalledTimes(2);
  });

  it("accepts only normalized exact reserved fresh raw DB email", async () => {
    await expect(
      requireHqReadBackgroundActor(
        rawFixture([
          row({
            isActive: 1,
            email: ` ${READ_ONLY_PORTAL_EMAIL.toUpperCase()} `,
          }),
        ]).pool,
        ID,
        readActor()
      )
    ).resolves.toBeUndefined();
  });

  it.each([
    ["missing", []],
    ["duplicate", [row(), row()]],
    ["not an array", { 0: row(), length: 1 }],
    ["null result", null],
    ["null row", [null]],
  ])(
    "denies %s raw result after a prior successful read",
    async (_label, rows) => {
      const fixture = rawFixture();
      const branded = readActor();
      await requireHqReadBackgroundActor(fixture.pool, ID, branded);
      fixture.setRows(rows);
      await expect(
        requireHqReadBackgroundActor(fixture.pool, ID, branded)
      ).rejects.toMatchObject(forbidden);
      expect(fixture.execute).toHaveBeenCalledTimes(2);
    }
  );

  it.each([ID + 1, 0, -1, "47", null, NaN])(
    "wrong actorId %s cannot delegate restricted access to another otherwise valid admin",
    async actorId => {
      const fixture = rawFixture([
        row({ id: actorId, portalStatus: "active", isActive: 1 }),
      ]);
      await expect(
        requireHqReadBackgroundActor(
          fixture.pool,
          actorId as number,
          readActor()
        )
      ).rejects.toMatchObject(forbidden);
      expect(fixture.execute).not.toHaveBeenCalled();
    }
  );

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "matching malformed branded IDs %s cannot grant raw authority",
    async id => {
      await expect(
        requireHqReadBackgroundActor(
          rawFixture([row({ id, isActive: 1 })]).pool,
          id,
          readActor({ id })
        )
      ).rejects.toMatchObject(forbidden);
    }
  );

  it.each(["admin", "agent"])(
    "raw access still requires session super_admin, not %s",
    async role => {
      await expect(
        requireHqReadBackgroundActor(rawFixture().pool, ID, readActor({ role }))
      ).rejects.toMatchObject(forbidden);
    }
  );
});

describe("raw read startup binding, finally and actual deadline", () => {
  it.each([undefined, `${offline.databaseUrl}-changed`])(
    "rejects a missing or changed current binding before SQL: %s",
    async databaseUrl => {
      vi.stubEnv("DATABASE_URL", databaseUrl);
      const fixture = rawFixture();
      await expect(
        requireHqReadBackgroundActor(fixture.pool, ID, readActor())
      ).rejects.toMatchObject({ code: "STORE_UNAVAILABLE" });
      expect(fixture.execute).not.toHaveBeenCalled();
    }
  );

  it("checks the actual startup binding both before and after a successful read", async () => {
    const binding = vi.spyOn(background, "assertHqBackgroundDatabaseBinding");
    const fixture = rawFixture();
    fixture.execute.mockImplementationOnce(async () => {
      expect(binding).toHaveBeenCalledTimes(1);
      return [[row({ isActive: 1 })]];
    });
    await requireHqReadBackgroundActor(fixture.pool, ID, readActor());
    expect(binding).toHaveBeenCalledTimes(2);
    expect(fixture.execute).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "finally rejects binding drift even when SQL rejects: %s",
    async rejectSql => {
      const binding = vi.spyOn(background, "assertHqBackgroundDatabaseBinding");
      const fixture = rawFixture();
      fixture.execute.mockImplementationOnce(async () => {
        vi.stubEnv("DATABASE_URL", `${offline.databaseUrl}-rotated`);
        if (rejectSql)
          throw new Error("synthetic SQL failure private-provider-detail");
        return [[row({ isActive: 1 })]];
      });
      const failure = await requireHqReadBackgroundActor(
        fixture.pool,
        ID,
        readActor()
      ).catch(error => error);
      expect(failure).toMatchObject({ code: "STORE_UNAVAILABLE" });
      expect(failure.message).not.toMatch(/SQL|private-provider-detail/);
      expect(binding).toHaveBeenCalledTimes(2);
      expect(fixture.execute).toHaveBeenCalledOnce();
    }
  );

  it("preserves the exact database error when the binding remains unchanged, still checking finally", async () => {
    const binding = vi.spyOn(background, "assertHqBackgroundDatabaseBinding");
    const fixture = rawFixture();
    const failure = new Error("synthetic driver failure");
    fixture.execute.mockRejectedValueOnce(failure);
    await expect(
      requireHqReadBackgroundActor(fixture.pool, ID, readActor())
    ).rejects.toBe(failure);
    expect(binding).toHaveBeenCalledTimes(2);
    expect(fixture.execute).toHaveBeenCalledOnce();
  });

  it("the real ten-second deadline bounds SQL without retrying and still runs finally", async () => {
    vi.useFakeTimers();
    const binding = vi.spyOn(background, "assertHqBackgroundDatabaseBinding");
    const fixture = rawFixture();
    fixture.execute.mockImplementationOnce(() => new Promise(() => {}));
    const check = requireHqReadBackgroundActor(fixture.pool, ID, readActor());
    const rejected = expect(check).rejects.toThrow("HQ_READ_DEADLINE");
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.execute).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(binding).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(binding).toHaveBeenCalledTimes(2);
    expect(fixture.execute).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("actual central tRPC boundary remains deny-by-default", () => {
  const builders = [
    ["public", publicProcedure],
    ["protected", protectedProcedure],
    ["admin", adminProcedure],
  ] as const;

  it.each(builders)(
    "%s builder denies unknown queries and business writes before resolver even with a branded context user",
    async (_name, procedure) => {
      const read = vi.fn(() => ({ ok: true }));
      const write = vi.fn(() => ({ ok: true }));
      const fixtureRouter = router({
        syntheticHqReadActor: router({
          unknownQuery: procedure.query(read),
          businessWrite: procedure.mutation(write),
        }),
      });
      const ctx = {
        user: readActor(),
        req: { headers: {} },
        res: {},
      } as unknown as TrpcContext;
      const caller = fixtureRouter.createCaller(ctx);
      await expect(
        caller.syntheticHqReadActor.unknownQuery()
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "This account is read-only.",
      });
      await expect(
        caller.syntheticHqReadActor.businessWrite()
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "This account is read-only.",
      });
      expect(read).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(Object.getOwnPropertySymbols(ctx.user!)).toHaveLength(1);
      const normal = fixtureRouter.createCaller({
        ...ctx,
        user: ordinaryActor,
      } as TrpcContext);
      await expect(normal.syntheticHqReadActor.unknownQuery()).resolves.toEqual(
        { ok: true }
      );
      await expect(
        normal.syntheticHqReadActor.businessWrite()
      ).resolves.toEqual({ ok: true });
      expect(read).toHaveBeenCalledOnce();
      expect(write).toHaveBeenCalledOnce();
    }
  );
});
