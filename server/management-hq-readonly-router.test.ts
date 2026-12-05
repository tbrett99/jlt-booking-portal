import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
const m = vi.hoisted(() => ({
  row: null as any,
  raw: null as any,
  getDb: vi.fn(),
  execute: vi.fn(),
  strictPool: vi.fn(),
  binding: vi.fn(),
  finance: vi.fn(),
  people: vi.fn(),
  history: vi.fn(),
  write: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: m.getDb, getRawDbPool: vi.fn() }));
vi.mock("./management-hq-background-pool", () => ({
  assertHqBackgroundDatabaseBinding: m.binding,
  getHqBackgroundPool: () => ({ execute: m.execute }),
  requireHqBackgroundActor: m.strictPool,
}));
vi.mock("./management-hq-portal-finance", () => ({
  readHqPortalFinance: m.finance,
}));
vi.mock("./management-hq-portal-people", () => ({
  readHqPortalPeople: m.people,
}));
vi.mock("./management-hq-history-store", () => ({
  createHqHistoryStore: (_pool: any, options: any) => ({
    read: async (year: number) => {
      await options.guard();
      return m.history(year);
    },
    save: m.write,
  }),
}));
import { router } from "./_core/trpc";
import { managementHqRouter } from "./management-hq-router";
const app = router({ managementHq: managementHqRouter });
const bot = {
  id: 7001,
  email: "1t0pbsh3@mail.grokbot.com",
  role: "super_admin",
  isActive: true,
  portalStatus: "onboarding",
  readOnly: true,
};
const context = (user: any = { ...bot }) => ({ user, req: {}, res: {} }) as any;
const caller = (user?: any) => app.createCaller(context(user)).managementHq;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("DATABASE_URL", "offline-hq-readonly-binding");
  m.row = { ...bot };
  m.raw = { ...bot, isActive: 1 };
  m.getDb.mockImplementation(async () => {
    const chain: any = {
      from: () => chain,
      where: () => chain,
      limit: async () => [m.row],
    };
    return { select: () => chain };
  });
  m.execute.mockImplementation(async () => [[m.raw]]);
  m.finance.mockImplementation(async (input, options) => {
    await options.guard();
    return { year: input.year, months: [] };
  });
  m.people.mockImplementation(async (input, options) => {
    await options.guard();
    return { period: input };
  });
  m.history.mockResolvedValue({ year: 2026, months: [] });
});
afterEach(() => vi.unstubAllEnvs());

describe("confirmed onboarding Grok account through actual HQ router", () => {
  it("returns fresh actor-pinned Portal access without mutating the shared context", async () => {
    const ctx = context();
    expect(
      await app.createCaller(ctx).managementHq.portalAccess()
    ).toMatchObject({ actorId: 7001, checkedAt: expect.any(String) });
    expect(Reflect.ownKeys(ctx.user)).toEqual(Reflect.ownKeys(bot));
    expect(ctx.user).toEqual(bot);
  });
  it("returns its actual authenticated GET access DTO through the fetch adapter", async () => {
    const response = await fetchRequestHandler({
      endpoint: "/api/trpc",
      router: app,
      createContext: () => context(),
      req: new Request(
        "https://portal.example.test/api/trpc/managementHq.portalAccess"
      ),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).result.data.json).toMatchObject({
      actorId: 7001,
      checkedAt: expect.any(String),
    });
  });
  it("reads Portal finance and membership through their final fresh checks", async () => {
    expect(await caller().portalFinance({ year: 2026 })).toEqual({
      year: 2026,
      months: [],
    });
    expect(await caller().portalPeople({ year: 2026, month: 12 })).toEqual({
      period: { year: 2026, month: 12 },
    });
    expect(m.finance).toHaveBeenCalledOnce();
    expect(m.people).toHaveBeenCalledOnce();
  });
  it("reads saved historical values through both Drizzle and startup-bound raw pool rechecks", async () => {
    expect(await caller().historicalBaseline({ year: 2026 })).toEqual({
      year: 2026,
      months: [],
    });
    expect(m.execute).toHaveBeenCalledTimes(2);
    expect(
      m.execute.mock.calls.every(([sql]) => sql.includes("portalStatus,email"))
    ).toBe(true);
    expect(m.strictPool).not.toHaveBeenCalled();
  });
  it("withholds a result if the current DB email changes during the finance read", async () => {
    m.finance.mockImplementation(async () => {
      m.row = { ...bot, email: "other@example.test" };
      return { year: 2026, months: [] };
    });
    await expect(caller().portalFinance({ year: 2026 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("withholds saved values if the raw reporting identity is revoked before settlement", async () => {
    m.history.mockImplementation(async () => {
      m.raw = { ...m.raw, isActive: 0 };
      return { year: 2026, months: [] };
    });
    await expect(
      caller().historicalBaseline({ year: 2026 })
    ).rejects.toBeDefined();
  });
  it.each(["paused", "suspended", "cancelled", "in_notice"])(
    "does not admit a fresh %s bot",
    async portalStatus => {
      m.row = { ...bot, portalStatus };
      await expect(caller().portalAccess()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(m.finance).not.toHaveBeenCalled();
    }
  );
  it("does not admit an ordinary onboarding Super Admin through a forged readOnly flag", async () => {
    m.row = { ...bot, email: "ordinary@example.test" };
    await expect(caller(m.row).portalAccess()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("preserves the ordinary active Super Admin path", async () => {
    m.row = { ...bot, email: "ordinary@example.test", portalStatus: "active" };
    expect(await caller(m.row).portalAccess()).toMatchObject({ actorId: 7001 });
  });
  const writes = Object.entries(app._def.procedures)
    .filter(([, p]) => p._def.type === "mutation")
    .map(([path]) => path);
  it.each(writes)("still denies %s before any DB/resolver work", async path => {
    const ctx = context();
    // A successful query in the SAME context must not leak its provenance to a write.
    await app.createCaller(ctx).managementHq.portalAccess();
    m.getDb.mockClear();
    const method = (app.createCaller(ctx).managementHq as any)[
      path.split(".")[1]
    ];
    await expect(method({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "This account is read-only.",
    });
    expect(m.getDb).not.toHaveBeenCalled();
    expect(m.write).not.toHaveBeenCalled();
  });
});
