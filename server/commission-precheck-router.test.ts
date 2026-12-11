import { readFileSync } from "node:fs";
import { TRPCError } from "@trpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PrecheckError,
  type PrecheckWrite,
} from "../shared/commission-precheck";

const m = vi.hoisted(() => ({
  row: null as any,
  rows: [] as unknown[][],
  select: vi.fn(),
  getDb: vi.fn(),
  getPool: vi.fn(),
  pool: { getConnection: vi.fn() },
  factory: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  keyInfo: vi.fn(),
  rotateKey: vi.fn(),
  guards: [] as Array<() => Promise<void>>,
}));
vi.mock("./db", () => ({ getDb: m.getDb, getRawDbPool: m.getPool }));
vi.mock("./commission-precheck-store", () => ({
  createCommissionPrecheckStore: (
    pool: unknown,
    options: { guard: () => Promise<void> }
  ) => {
    m.factory(pool, options);
    m.guards.push(options.guard);
    // Mimic the real SQL store's checks before work and before settling a result.
    const checked = async (work: () => Promise<unknown>) => {
      await options.guard();
      const value = await work();
      await options.guard();
      return value;
    };
    return {
      read: (ids: number[]) => checked(() => m.read(ids)),
      save: (rows: PrecheckWrite[], actor: unknown) =>
        checked(() => m.save(rows, actor)),
      keyInfo: () => checked(() => m.keyInfo()),
      rotateKey: (id: number) => checked(() => m.rotateKey(id)),
    };
  },
}));
import { router, protectedProcedure } from "./_core/trpc";
import {
  commissionPrecheckProcedures,
  precheckRpcError,
} from "./commission-precheck-router";
import {
  readonlyQueryPaths,
  readOnlyMutationPaths,
} from "./read-only-query-paths";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

// Real protectedProcedure, businessStaffBoundary, readOnlyBoundary, sanitizers and projections.
const app = router({
  commissionDue: router(commissionPrecheckProcedures),
  bookings: router({
    arbitraryClaimMutation: protectedProcedure.mutation(() => {
      throw new Error("Must not reach a booking resolver");
    }),
  }),
});
const admin = {
  id: 41,
  name: "Fresh database administrator",
  email: "admin@example.test",
  role: "admin",
  isActive: true,
  mustChangePassword: false,
  portalStatus: "active",
};
const superAdmin = { ...admin, role: "super_admin" };
const bot = {
  ...superAdmin,
  id: 7001,
  email: READ_ONLY_PORTAL_EMAIL,
  name: "Synthetic Grok login",
  portalStatus: "onboarding",
};
const at = "2026-12-11T12:00:00.000Z";
const input = (patch: Record<string, unknown> = {}) => ({
  booking_id: 17,
  precheck_status: "ready",
  precheck_note: "PTS verified",
  precheck_pts_summary: "Current PTS",
  precheck_checked_at: at,
  precheck_pts_observed_at: at,
  source_token: "a".repeat(64),
  expected_revision: 0,
  ...patch,
});
const context = (user: any = admin, headers: Record<string, string> = {}) =>
  ({ user, req: { headers }, res: {} }) as any;
const caller = (user: any = admin, headers: Record<string, string> = {}) =>
  app.createCaller(context(user, headers)).commissionDue;
const row = {
  bookingId: 17,
  revision: 1,
  sourceFingerprint: "a".repeat(64),
  orbitRevision: null,
  ptsRef: "PTS-17",
  orbitRef: "JLT-17",
  record: null,
  displayStatus: "unchecked",
  staleReason: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  m.guards.length = 0;
  m.rows.length = 0;
  vi.stubEnv("DATABASE_URL", "offline-precheck-rpc-binding");
  m.row = { ...admin };
  m.select.mockImplementation(() => {
    const chain: any = {
      from: () => chain,
      where: () => chain,
      limit: async () =>
        m.rows.length ? m.rows.shift() : m.row ? [{ ...m.row }] : [],
    };
    return chain;
  });
  m.getDb.mockResolvedValue({ select: m.select });
  m.getPool.mockResolvedValue(m.pool);
  m.read.mockResolvedValue({ asOf: at, rows: [row] });
  m.save.mockResolvedValue([{ ...row, displayStatus: "ready" }]);
  m.keyInfo.mockResolvedValue({
    configured: true,
    createdAt: at,
    prefix: "cp_abcdefgh",
  });
  m.rotateKey.mockResolvedValue({
    apiKey: `cp_${"K".repeat(43)}`,
    prefix: "cp_KKKKKKKK",
    createdAt: at,
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("actual protected commission precheck procedures", () => {
  it("registers only the approved query and mutation paths at the production spread", () => {
    const paths = app._def.procedures as unknown as Record<
      string,
      { _def: { type: string } }
    >;
    expect(paths["commissionDue.prechecks"]._def.type).toBe("query");
    expect(paths["commissionDue.savePrecheck"]._def.type).toBe("mutation");
    expect(paths["commissionDue.precheckKeyStatus"]._def.type).toBe("query");
    expect(paths["commissionDue.rotatePrecheckKey"]._def.type).toBe("mutation");
    const source = readFileSync(
      new URL("./routers.ts", import.meta.url),
      "utf8"
    );
    expect(source).toMatch(
      /commissionDue:\s*router\(\{\s*\.\.\.commissionPrecheckProcedures,/
    );
    expect(readonlyQueryPaths.has("commissionDue.prechecks")).toBe(true);
    expect(readonlyQueryPaths.has("commissionDue.precheckKeyStatus")).toBe(
      false
    );
    expect(readOnlyMutationPaths.has("commissionDue.savePrecheck")).toBe(false);
    expect(readOnlyMutationPaths.has("commissionDue.rotatePrecheckKey")).toBe(
      false
    );
  });
  it("reads metadata as an active Admin and pins the response actor to the authenticated ID", async () => {
    const result = await caller().prechecks({ bookingIds: [17] });
    expect(result).toEqual({ actorId: admin.id, asOf: at, rows: [row] });
    expect(m.read).toHaveBeenCalledWith([17]);
    expect(m.select).toHaveBeenCalledTimes(4);
    expect(m.getPool).toHaveBeenCalledOnce();
    expect(m.save).not.toHaveBeenCalled();
  });
  it("saves a fresh human correction with database actor name and immutable session context", async () => {
    const ctx = context({ ...admin, name: "Stale cookie name" });
    const snapshot = structuredClone(ctx.user);
    expect(
      await app.createCaller(ctx).commissionDue.savePrecheck(input() as any)
    ).toEqual({ actorId: admin.id, row: { ...row, displayStatus: "ready" } });
    expect(m.save).toHaveBeenCalledWith([input()], {
      kind: "staff",
      id: 41,
      name: "Fresh database administrator",
    });
    expect(ctx.user).toEqual(snapshot);
  });
  it.each(["hold", "top_up_required", "unchecked"])(
    "permits the active Admin's %s correction",
    async precheck_status => {
      expect(
        await caller().savePrecheck(
          input({ precheck_status, precheck_pts_observed_at: null }) as any
        )
      ).toMatchObject({ actorId: 41 });
      expect(m.save.mock.calls[0][0][0].precheck_status).toBe(precheck_status);
    }
  );
  it("uses bounded fallback database actor names", async () => {
    m.row.name = "n".repeat(180);
    await caller().savePrecheck(input() as any);
    expect(m.save.mock.calls[0][1].name).toHaveLength(120);
    m.row.name = null;
    await caller().savePrecheck(input() as any);
    expect(m.save.mock.calls[1][1].name).toBe("Staff");
  });
  it.each([
    "prechecks",
    "savePrecheck",
    "precheckKeyStatus",
    "rotatePrecheckKey",
  ])("requires a session for %s even with an API key header", async method => {
    await expect(
      (caller(null, { "x-api-key": `cp_${"K".repeat(43)}` }) as any)[method](
        method === "prechecks" ? { bookingIds: [17] } : input()
      )
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(m.getDb).not.toHaveBeenCalled();
    expect(m.factory).not.toHaveBeenCalled();
  });
  it("rejects malformed read/write fields before any authority database access", async () => {
    await expect(
      caller().prechecks({ bookingIds: [17, 17] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const patch of [
      { authorId: 41 },
      { expectedCommission: 999 },
      { source_token: undefined },
      { expected_revision: undefined },
      { precheck_checked_at: undefined },
      { precheck_note: "n".repeat(241) },
    ]) {
      await expect(
        caller().savePrecheck(input(patch) as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(m.getDb).not.toHaveBeenCalled();
    expect(m.save).not.toHaveBeenCalled();
  });
  it("requires a safe positive authenticated user ID", async () => {
    for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(
        caller({ ...admin, id }).prechecks({ bookingIds: [17] })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(m.getDb).not.toHaveBeenCalled();
  });
  it("denies absent, inactive, archived, password-change, or demoted fresh staff on reads and writes", async () => {
    for (const fresh of [
      null,
      { ...admin, id: 99 },
      { ...admin, isActive: false },
      { ...admin, portalStatus: "archived" },
      { ...admin, mustChangePassword: true },
      { ...admin, role: "agent" },
      { ...admin, role: "staff" },
      { ...admin, portalStatus: "onboarding" },
    ]) {
      m.row = fresh;
      await expect(
        caller().prechecks({ bookingIds: [17] })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller().savePrecheck(input() as any)).rejects.toMatchObject(
        { code: "FORBIDDEN" }
      );
    }
    expect(m.factory).not.toHaveBeenCalled();
    expect(m.save).not.toHaveBeenCalled();
  });
  it("does not elevate an ordinary agent from a forged admin session role", async () => {
    m.row = { ...admin, role: "agent" };
    await expect(
      caller(superAdmin).savePrecheck(input() as any)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.save).not.toHaveBeenCalled();
  });
  it("runs the real business staff middleware for an ordinary agent and still denies prechecks", async () => {
    m.rows.push([]); // No business-staff membership; real boundary falls through to staff guard.
    m.row = { ...admin, role: "agent" };
    await expect(
      caller(m.row).prechecks({ bookingIds: [17] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.read).not.toHaveBeenCalled();
  });
  it("freshly rechecks role after pool acquisition and does not construct a store if demoted", async () => {
    m.getPool.mockImplementation(async () => {
      m.row.role = "agent";
      return m.pool;
    });
    await expect(caller().savePrecheck(input() as any)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(m.factory).not.toHaveBeenCalled();
  });
  it("withholds a read when the fresh Admin is deactivated before settlement", async () => {
    m.read.mockImplementation(async () => {
      m.row.isActive = false;
      return { asOf: at, rows: [row] };
    });
    await expect(
      caller().prechecks({ bookingIds: [17] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.read).toHaveBeenCalledOnce();
  });
  it("withholds save success after a role flip and permanently latches the denial", async () => {
    m.save.mockImplementation(async () => {
      m.row.role = "agent";
      return [row];
    });
    await expect(caller().savePrecheck(input() as any)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const count = m.select.mock.calls.length;
    m.row.role = "admin";
    await expect(m.guards[0]()).rejects.toMatchObject({ code: "AUTH_DENIED" });
    expect(m.select).toHaveBeenCalledTimes(count);
    expect(m.save).toHaveBeenCalledOnce();
  });
  it("denies database binding changes before pool and after work", async () => {
    m.getDb.mockImplementationOnce(async () => {
      vi.stubEnv("DATABASE_URL", "changed-db");
      return { select: m.select };
    });
    await expect(
      caller().prechecks({ bookingIds: [17] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.getPool).not.toHaveBeenCalled();
    vi.stubEnv("DATABASE_URL", "offline-precheck-rpc-binding");
    m.read.mockImplementation(async () => {
      vi.stubEnv("DATABASE_URL", "settled-on-wrong-db");
      return { rows: [] };
    });
    await expect(
      caller().prechecks({ bookingIds: [17] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("returns safe errors for a failed authority query or unavailable database/pool", async () => {
    m.select.mockImplementationOnce(() => {
      throw new Error("private SQL and credentials");
    });
    await expect(
      caller().prechecks({ bookingIds: [17] })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Current active staff authority is required.",
    });
    m.getDb.mockResolvedValueOnce(null);
    await expect(
      caller().prechecks({ bookingIds: [17] })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message:
        "Prechecks are unavailable. Existing commission actions are unchanged.",
    });
    m.getPool.mockResolvedValueOnce(null);
    await expect(caller().savePrecheck(input() as any)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it("rejects empty or mismatched service save results rather than claiming success", async () => {
    for (const rows of [[], [{ ...row, bookingId: 999 }]]) {
      m.save.mockResolvedValueOnce(rows);
      await expect(caller().savePrecheck(input() as any)).rejects.toMatchObject(
        { code: "PRECONDITION_FAILED" }
      );
    }
  });
  it("does not let a service-provided actorId override the authenticated response actor", async () => {
    m.read.mockResolvedValue({ actorId: 999, asOf: at, rows: [row] });
    expect(await caller().prechecks({ bookingIds: [17] })).toMatchObject({
      actorId: admin.id,
    });
  });
});

describe("existing bot login remains read-only, independent of the new API key", () => {
  it("reads metadata as the approved onboarding bot through actual safe-result middleware", async () => {
    m.row = { ...bot };
    const value = await caller(bot).prechecks({ bookingIds: [17] });
    expect(value).toMatchObject({
      actorId: bot.id,
      asOf: at,
      rows: [{ bookingId: 17, displayStatus: "unchecked" }],
    });
    expect(m.save).not.toHaveBeenCalled();
    expect(m.rotateKey).not.toHaveBeenCalled();
  });
  it("allows an active bot read while stripping credential-shaped fields", async () => {
    m.row = { ...bot, portalStatus: "active" };
    m.read.mockResolvedValue({
      asOf: at,
      apiKey: "must-not-leak",
      rows: [{ ...row, rawKey: "must-not-leak", secret: "must-not-leak" }],
    });
    const value = await caller(m.row).prechecks({ bookingIds: [17] });
    expect(JSON.stringify(value)).not.toContain("must-not-leak");
    expect(value).toMatchObject({ actorId: bot.id, rows: [{ bookingId: 17 }] });
  });
  it.each(["savePrecheck", "rotatePrecheckKey", "precheckKeyStatus"])(
    "denies bot %s before database work, despite valid API key and admin cookie",
    async method => {
      m.row = { ...bot };
      const headers = {
        "x-api-key": `cp_${"K".repeat(43)}`,
        cookie: "admin-session=synthetic",
      };
      await expect(
        (caller(bot, headers) as any)[method](input())
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "This account is read-only.",
      });
      expect(m.getDb).not.toHaveBeenCalled();
      expect(m.factory).not.toHaveBeenCalled();
    }
  );
  it("denies an arbitrary claim mutation after a successful bot read in the very same context", async () => {
    m.row = { ...bot };
    const ctx = context(bot, { "x-api-key": `cp_${"K".repeat(43)}` });
    const root = app.createCaller(ctx);
    await root.commissionDue.prechecks({ bookingIds: [17] });
    m.getDb.mockClear();
    await expect(root.bookings.arbitraryClaimMutation()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "This account is read-only.",
    });
    expect(m.getDb).not.toHaveBeenCalled();
    expect(ctx.user).toEqual(bot);
  });
  it("denies a freshly bot-bound account behind an ordinary human cookie before save", async () => {
    m.row = { ...admin, email: READ_ONLY_PORTAL_EMAIL };
    await expect(
      caller(admin).savePrecheck(input() as any)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.save).not.toHaveBeenCalled();
  });
  it("denies inactive or blocked bot accounts, with read-only-safe error messages", async () => {
    for (const fresh of [
      { ...bot, isActive: false },
      { ...bot, portalStatus: "archived" },
      { ...bot, portalStatus: "paused" },
      { ...bot, mustChangePassword: true },
    ]) {
      m.row = fresh;
      await expect(
        caller(bot).prechecks({ bookingIds: [17] })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "Read-only response could not be returned safely.",
      });
    }
    expect(m.read).not.toHaveBeenCalled();
  });
});

describe("Super Admin-only own-key lifecycle and bounded RPC errors", () => {
  it("denies both key status and rotation to a regular active Admin", async () => {
    await expect(caller().precheckKeyStatus()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller().rotatePrecheckKey()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(m.keyInfo).not.toHaveBeenCalled();
    expect(m.rotateKey).not.toHaveBeenCalled();
  });
  it("uses fresh Super Admin authority and returns the new raw key only from rotation", async () => {
    m.row = { ...superAdmin };
    const fresh = caller({ ...admin, role: "admin" });
    expect(await fresh.rotatePrecheckKey()).toEqual({
      apiKey: `cp_${"K".repeat(43)}`,
      prefix: "cp_KKKKKKKK",
      createdAt: at,
    });
    expect(m.rotateKey).toHaveBeenCalledWith(admin.id);
    expect(await fresh.precheckKeyStatus()).toEqual({
      configured: true,
      createdAt: at,
      prefix: "cp_abcdefgh",
    });
    expect(await fresh.precheckKeyStatus()).not.toHaveProperty("apiKey");
    expect(m.rotateKey).toHaveBeenCalledOnce();
  });
  it("does not trust a stale Super Admin cookie after fresh demotion", async () => {
    await expect(caller(superAdmin).rotatePrecheckKey()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(m.rotateKey).not.toHaveBeenCalled();
  });
  it("withholds a generated raw key if Super Admin authority is lost before settlement", async () => {
    m.row = { ...superAdmin };
    m.rotateKey.mockImplementation(async () => {
      m.row.role = "admin";
      return { apiKey: "must-not-be-returned" };
    });
    await expect(caller(superAdmin).rotatePrecheckKey()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(m.rotateKey).toHaveBeenCalledOnce();
  });
  it.each([
    ["INPUT_INVALID", "BAD_REQUEST"],
    ["AUTH_DENIED", "FORBIDDEN"],
    ["SOURCE_CHANGED", "CONFLICT"],
    ["REVISION_CONFLICT", "CONFLICT"],
    ["STAFF_OWNED", "CONFLICT"],
    ["NOT_DUE", "NOT_FOUND"],
    ["UNAVAILABLE", "PRECONDITION_FAILED"],
  ] as const)(
    "maps service %s to %s without exposing credentials or financial mutations",
    async (code, rpcCode) => {
      m.save.mockRejectedValue(new PrecheckError(code));
      await expect(caller().savePrecheck(input() as any)).rejects.toMatchObject(
        { code: rpcCode }
      );
      expect(m.save).toHaveBeenCalledOnce();
    }
  );
  it("bounds unexpected service errors while preserving existing authority TRPCErrors", async () => {
    m.read.mockRejectedValue(new Error("private-database-url and raw cp_key"));
    await expect(
      caller().prechecks({ bookingIds: [17] })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message:
        "Prechecks are unavailable. Existing commission actions are unchanged.",
    });
    for (const code of ["UNAUTHORIZED", "FORBIDDEN"] as const) {
      const error = new TRPCError({ code, message: "Authority denied safely" });
      expect(() => precheckRpcError(error)).toThrow(error);
    }
  });
});

describe("bounded fresh staff authority reads", () => {
  it("denies a hanging authority read and never starts a store after its late completion", async () => {
    vi.useFakeTimers();
    let settle!: (value: unknown[]) => void;
    const pending = new Promise(resolve => {
      settle = resolve;
    });
    m.select.mockImplementation(() => {
      const chain: any = {
        from: () => chain,
        where: () => chain,
        limit: () => pending,
      };
      return chain;
    });
    try {
      const result = expect(
        caller().savePrecheck(input() as any)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await vi.advanceTimersByTimeAsync(5_000);
      await result;
      settle([{ ...admin }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(m.factory).not.toHaveBeenCalled();
      expect(m.save).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("times out and permanently closes an inside-store guard before save", async () => {
    vi.useFakeTimers();
    let settle!: (value: unknown[]) => void;
    const pending = new Promise(resolve => {
      settle = resolve;
    });
    let calls = 0;
    m.select.mockImplementation(() => {
      const chain: any = {
        from: () => chain,
        where: () => chain,
        limit: () =>
          ++calls === 3 ? pending : Promise.resolve([{ ...admin }]),
      };
      return chain;
    });
    try {
      const result = expect(
        caller().savePrecheck(input() as any)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await vi.advanceTimersByTimeAsync(5_000);
      await result;
      settle([{ ...admin }]);
      await vi.advanceTimersByTimeAsync(0);
      const count = m.select.mock.calls.length;
      await expect(m.guards[0]()).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      expect(m.select).toHaveBeenCalledTimes(count);
      expect(m.save).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("precheck source fingerprint survives the actual read-only boundary", () => {
  it("preserves current and recorded source fingerprints without exposing credential tokens", async () => {
    m.row = { ...bot };
    const fingerprint = "a".repeat(64);
    const record = {
      bookingId: 17,
      revision: 1,
      status: "ready",
      note: "PTS checked",
      ptsSummary: "Reviewed",
      checkedAt: at,
      ptsObservedAt: at,
      receivedAt: at,
      checkedBy: "JLT Grok Bot",
      actorKind: "bot",
      sourceFingerprint: fingerprint,
      accessToken: "must-remain-secret",
    };
    m.read.mockResolvedValue({
      asOf: at,
      rows: [
        {
          ...row,
          revision: 1,
          sourceFingerprint: fingerprint,
          record,
          displayStatus: "ready",
          staleReason: null,
          sourceToken: "must-remain-secret",
        },
      ],
    });
    const result = await caller(bot).prechecks({ bookingIds: [17] });
    expect(result).toMatchObject({
      actorId: bot.id,
      rows: [
        {
          sourceFingerprint: fingerprint,
          displayStatus: "ready",
          record: {
            sourceFingerprint: fingerprint,
            actorKind: "bot",
            status: "ready",
          },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("must-remain-secret");
    expect(m.save).not.toHaveBeenCalled();
  });
});
