import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { TrpcContext } from "./_core/context";

const mocks = vi.hoisted(() => ({
  db: vi.fn(),
  configuration: vi.fn(),
  check: vi.fn(),
  providerGet: vi.fn(),
  status: vi.fn(),
  slots: vi.fn(),
  create: vi.fn(),
  businessAuthority: vi.fn(async () => null),
  businessBoundary: vi.fn(async () => undefined),
}));
vi.mock("./db", () => ({ getDb: mocks.db }));
// External registry storage seam: these tests intentionally use opaque fake
// binding strings, not real provider keys or a live generic dataset table.
vi.mock("./staff-calendar-settings", () => ({
  loadStaffCalendarConfiguration: mocks.configuration,
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: mocks.businessAuthority,
  assertBusinessStaffRouteAllowed: mocks.businessBoundary,
}));
vi.mock("./staff-calls-provider", async importOriginal => {
  const actual =
    await importOriginal<typeof import("./staff-calls-provider")>();
  return {
    ...actual,
    StaffCallsProvider: class extends actual.StaffCallsProvider {
      checkConnection = mocks.check;
      getConnectionStatus = mocks.status;
      getBookableSlots = mocks.slots;
      createBooking = mocks.create;
    },
  };
});
import { staffCallsRouter } from "./staff-calls-router";
import { createStaffCallsService } from "./staff-calls-service";
import { STAFF_CALL_CONNECTION_DIAGNOSTICS } from "./staff-calls-provider";

const dialect = new MySqlDialect();
const input = { hostUserId: 7, appointmentType: "support" as const };
const secret = "PRIVATE-CONNECTION-SENTINEL";
const safeInternalMessage =
  "The private diary operation could not be completed. Please reload or contact an administrator.";
let actors: Map<number, ReturnType<typeof actor>>;
let grants: Set<number>;
let db: ReturnType<typeof fakeDb>;
let afterRead: (() => void) | undefined;
let network: ReturnType<typeof vi.fn>;

function actor(id: number, role = "agent") {
  return {
    id,
    name: `Test person ${id}`,
    role,
    isActive: true,
    mustChangePassword: false,
    portalStatus: "active",
    crmStatus: "active",
    archiveId: null as number | null,
    businessId: null as number | null,
  };
}
function fakeDb() {
  return {
    select: vi.fn(() => {
      let table = "";
      let predicate: any;
      const builder: any = {
        from(value: any) {
          table = getTableName(value);
          return builder;
        },
        leftJoin() {
          return builder;
        },
        where(value: any) {
          predicate = value;
          return builder;
        },
        limit() {
          return builder;
        },
        then(resolve: any, reject: any) {
          try {
            const { params } = dialect.sqlToQuery(predicate);
            const id = params[0] as number;
            let rows: unknown[];
            if (table === "users") {
              const found = actors.get(id);
              rows = found ? [{ ...found }] : [];
            } else if (table === "staff_role_assignments") {
              rows = grants.has(id) ? [{ id: 1 }] : [];
            } else {
              throw new Error(`Unexpected table read: ${table}`);
            }
            const hook = afterRead;
            afterRead = undefined;
            hook?.();
            return Promise.resolve(rows).then(resolve, reject);
          } catch (error) {
            return Promise.reject(error).then(resolve, reject);
          }
        },
      };
      return builder;
    }),
    insert: vi.fn(() => {
      throw new Error("Diagnostic must not insert");
    }),
    update: vi.fn(() => {
      throw new Error("Diagnostic must not update");
    }),
    transaction: vi.fn(() => {
      throw new Error("Diagnostic must not create a transaction");
    }),
  };
}
function caller(id: number | null = 7, sessionRole = "agent") {
  return staffCallsRouter.createCaller({
    user: id === null ? null : { id, role: sessionRole },
    req: {},
    res: {},
  } as TrpcContext);
}
function dto(code: keyof typeof STAFF_CALL_CONNECTION_DIAGNOSTICS) {
  const fixed = STAFF_CALL_CONNECTION_DIAGNOSTICS[code];
  return {
    code,
    connected: code === "READY",
    stage: fixed.stage,
    message: fixed.message,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", "test-only-original-settings");
  // All database URLs are unset at process launch. This is a fake binding only;
  // getDb is mocked before any real module can attempt a connection.
  vi.stubEnv("DATABASE_URL", "test-only-original-database-binding");
  mocks.configuration.mockImplementation(async () => ({
    raw: process.env.JLT_STAFF_CAL_HOSTS_JSON,
    revision: 0,
    modes: {},
    linkVersions: {},
  }));
  network = vi.fn(() => {
    throw new Error("Real network is forbidden in diagnostic service tests");
  });
  vi.stubGlobal("fetch", network);
  actors = new Map([
    [7, actor(7)],
    [8, actor(8)],
    [9, actor(9, "admin")],
    [10, actor(10, "super_admin")],
    [12, actor(12)],
  ]);
  grants = new Set([7, 8]);
  afterRead = undefined;
  db = fakeDb();
  mocks.db.mockResolvedValue(db);
  mocks.businessBoundary.mockResolvedValue(undefined);
  mocks.businessAuthority.mockResolvedValue(null);
  mocks.providerGet.mockResolvedValue(undefined);
  mocks.check.mockImplementation(async (_target, guard) => {
    await guard();
    await mocks.providerGet("account");
    await guard();
    await guard();
    await mocks.providerGet("event_type");
    await guard();
    await guard();
    return dto("READY");
  });
});
afterEach(() => {
  expect(db.insert).not.toHaveBeenCalled();
  expect(db.update).not.toHaveBeenCalled();
  expect(db.transaction).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("staffCalls.checkConnection actual router", () => {
  it("is a query, never a mutation", () => {
    expect(staffCallsRouter._def.procedures.checkConnection._def.type).toBe(
      "query"
    );
  });

  it("denies anonymous calls before storage or provider reads", async () => {
    await expect(caller(null).checkConnection(input)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(mocks.db).not.toHaveBeenCalled();
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it.each([
    { hostUserId: 0, appointmentType: "support" },
    { hostUserId: -1, appointmentType: "support" },
    { hostUserId: 7.5, appointmentType: "support" },
    { hostUserId: Number.MAX_SAFE_INTEGER + 1, appointmentType: "support" },
    { hostUserId: "7", appointmentType: "support" },
    { hostUserId: 7 },
    { hostUserId: 7, appointmentType: "group" },
    { hostUserId: 7, appointmentType: "support", eventTypeId: 99 },
    { hostUserId: 7, appointmentType: "support", apiKey: secret },
    { hostUserId: 7, appointmentType: "support", format: "group" },
    { hostUserId: 7, appointmentType: "support", hostId: 99 },
  ])(
    "strictly rejects invalid or browser-supplied extra input %#",
    async raw => {
      await expect(caller().checkConnection(raw as any)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(mocks.db).not.toHaveBeenCalled();
      expect(mocks.check).not.toHaveBeenCalled();
    }
  );

  it.each([
    "support",
    "development",
    "accountability",
    "orbit_support",
  ] as const)(
    "checks exactly the authorised one-to-one %s profile",
    async appointmentType => {
      await expect(
        caller().checkConnection({ ...input, appointmentType })
      ).resolves.toEqual(dto("READY"));
      expect(mocks.check).toHaveBeenCalledWith(
        { ...input, appointmentType, kind: "oneToOne" },
        expect.any(Function)
      );
      expect(mocks.providerGet.mock.calls).toEqual([
        ["account"],
        ["event_type"],
      ]);
      expect(mocks.status).not.toHaveBeenCalled();
      expect(mocks.slots).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );

  it("denies ordinary agents without engagement access", async () => {
    await expect(
      caller(12).checkConnection({ ...input, hostUserId: 12 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it("does not trust a stale admin session over a fresh ordinary actor", async () => {
    await expect(
      caller(12, "admin").checkConnection(input)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it("denies another staff host to ordinary engagement staff", async () => {
    await expect(
      caller().checkConnection({ ...input, hostUserId: 8 })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Only your own diary is available",
    });
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it.each([9, 10])(
    "allows fresh admin %s existing team host access",
    async id => {
      await expect(caller(id).checkConnection(input)).resolves.toEqual(
        dto("READY")
      );
    }
  );

  it("denies an admin's target host without fresh manage authority", async () => {
    grants.delete(7);
    await expect(caller(9).checkConnection(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it.each([
    ["inactive", { isActive: false }],
    ["password reset", { mustChangePassword: true }],
    ["inactive portal", { portalStatus: "inactive" }],
    ["archived", { archiveId: 3 }],
    ["business staff", { businessId: 3 }],
    ["inactive CRM", { crmStatus: "inactive" }],
  ] as const)("denies a fresh %s actor", async (_label, patch) => {
    Object.assign(actors.get(7)!, patch);
    await expect(caller().checkConnection(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it("propagates business-staff middleware denial without invoking service", async () => {
    const { TRPCError } = await import("@trpc/server");
    mocks.businessBoundary.mockRejectedValueOnce(
      new TRPCError({ code: "FORBIDDEN", message: "Business access denied" })
    );
    await expect(caller().checkConnection(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Business access denied",
    });
    expect(mocks.db).not.toHaveBeenCalled();
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it.each(["actor", "grant", "host"] as const)(
    "blocks the second provider read when fresh %s authority is revoked",
    async subject => {
      mocks.providerGet.mockImplementationOnce(async () => {
        if (subject === "actor") actors.get(9)!.isActive = false;
        if (subject === "grant") grants.delete(7);
        if (subject === "host") actors.get(7)!.isActive = false;
      });
      await expect(caller(9).checkConnection(input)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mocks.providerGet).toHaveBeenCalledTimes(1);
    }
  );

  it.each(["JLT_STAFF_CAL_HOSTS_JSON", "DATABASE_URL"] as const)(
    "blocks a later provider read when %s rotates",
    async key => {
      mocks.providerGet.mockImplementationOnce(async () => {
        process.env[key] = secret;
      });
      const failure = await caller()
        .checkConnection(input)
        .catch(error => error);
      expect(failure).toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(failure.message).not.toContain(secret);
      expect(mocks.providerGet).toHaveBeenCalledTimes(1);
    }
  );

  it.each(["JLT_STAFF_CAL_HOSTS_JSON", "DATABASE_URL"] as const)(
    "permanently latches rejected %s rotation even after restoration",
    async key => {
      const original = process.env[key];
      let rejected: unknown;
      mocks.check.mockImplementationOnce(async (_target, guard) => {
        process.env[key] = secret;
        try {
          await guard();
        } catch (error) {
          rejected = error;
        }
        process.env[key] = original;
        await expect(guard()).rejects.toBe(rejected);
        return dto("READY");
      });
      const failure = await caller()
        .checkConnection(input)
        .catch(error => error);
      expect(rejected).toBeDefined();
      expect(failure).toBe(rejected);
      expect(mocks.providerGet).not.toHaveBeenCalled();
    }
  );

  it.each(["actor", "host", "grant"] as const)(
    "permanently latches rejected %s revocation even after restoration",
    async subject => {
      let rejected: unknown;
      mocks.check.mockImplementationOnce(async (_target, guard) => {
        if (subject === "actor") actors.get(9)!.isActive = false;
        if (subject === "host") actors.get(7)!.isActive = false;
        if (subject === "grant") grants.delete(7);
        try {
          await guard();
        } catch (error) {
          rejected = error;
        }
        actors.get(9)!.isActive = true;
        actors.get(7)!.isActive = true;
        grants.add(7);
        await expect(guard()).rejects.toBe(rejected);
        return dto("READY");
      });
      const failure = await caller(9)
        .checkConnection(input)
        .catch(error => error);
      expect(rejected).toBeDefined();
      expect(failure).toBe(rejected);
    }
  );

  it("checks settings immediately after the awaited database binding", async () => {
    mocks.db.mockImplementationOnce(async () => {
      process.env.DATABASE_URL = secret;
      return db;
    });
    await expect(caller().checkConnection(input)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(db.select).not.toHaveBeenCalled();
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it("checks settings after awaited fresh authority reads", async () => {
    afterRead = () => {
      process.env.JLT_STAFF_CAL_HOSTS_JSON = secret;
    };
    await expect(caller().checkConnection(input)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it("rejects a saved calendar revision change after the provider read", async () => {
    let revision = 0;
    mocks.configuration.mockImplementation(async () => ({
      raw: process.env.JLT_STAFF_CAL_HOSTS_JSON,
      revision,
      modes: {},
      linkVersions: {},
    }));
    mocks.check.mockImplementationOnce(async () => {
      revision = 1;
      return dto("READY");
    });
    await expect(caller().checkConnection(input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("rechecks fresh actor authority after the provider's final await", async () => {
    mocks.check.mockImplementationOnce(async () => {
      actors.get(7)!.isActive = false;
      return dto("READY");
    });
    await expect(caller().checkConnection(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("rechecks settings after a provider rejection without cleanup writes", async () => {
    mocks.check.mockImplementationOnce(async () => {
      process.env.JLT_STAFF_CAL_HOSTS_JSON = secret;
      throw new Error(secret);
    });
    const failure = await caller()
      .checkConnection(input)
      .catch(error => error);
    expect(failure).toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(failure.message).not.toContain(secret);
  });

  it("preserves fresh auth denial when the provider itself rejects", async () => {
    mocks.check.mockImplementationOnce(async () => {
      actors.get(7)!.isActive = false;
      throw new Error(secret);
    });
    const failure = await caller()
      .checkConnection(input)
      .catch(error => error);
    expect(failure).toMatchObject({ code: "FORBIDDEN" });
    expect(failure.message).not.toContain(secret);
  });

  it("sanitizes unexpected provider rejection through the existing router", async () => {
    mocks.check.mockRejectedValueOnce(new Error(secret));
    const failure = await caller()
      .checkConnection(input)
      .catch(error => error);
    expect(failure).toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: safeInternalMessage,
    });
    expect(failure.message).not.toContain(secret);
  });

  it("sanitizes database rejection through the existing router", async () => {
    mocks.db.mockRejectedValueOnce(new Error(secret));
    await expect(caller().checkConnection(input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: safeInternalMessage,
    });
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it.each(Object.keys(STAFF_CALL_CONNECTION_DIAGNOSTICS))(
    "reconstructs %s solely from its fixed allowlisted code",
    async rawCode => {
      const code = rawCode as keyof typeof STAFF_CALL_CONNECTION_DIAGNOSTICS;
      const malicious = {
        code,
        connected: code !== "READY",
        stage: secret,
        message: secret,
        apiKey: secret,
        email: secret,
        providerPayload: { raw: secret },
      };
      mocks.check.mockResolvedValueOnce(malicious);
      const result = await caller().checkConnection(input);
      expect(result).toEqual(dto(code));
      expect(Object.keys(result).sort()).toEqual([
        "code",
        "connected",
        "message",
        "stage",
      ]);
      expect(JSON.stringify(result)).not.toContain(secret);
    }
  );

  it.each([
    "UNKNOWN",
    "__proto__",
    "constructor",
    "toString",
    7,
    null,
    undefined,
  ])("fails closed for unknown or inherited provider code %s", async code => {
    mocks.check.mockResolvedValueOnce({
      code,
      connected: true,
      message: secret,
    });
    await expect(caller().checkConnection(input)).resolves.toEqual(
      dto("PROVIDER_RESPONSE_INVALID")
    );
  });

  it.each([null, undefined, "READY", true, []])(
    "fails closed for malformed provider return %s",
    async value => {
      mocks.check.mockResolvedValueOnce(value);
      await expect(caller().checkConnection(input)).resolves.toEqual(
        dto("PROVIDER_RESPONSE_INVALID")
      );
    }
  );

  it("never accesses provider-supplied message, stage, or arbitrary fields", async () => {
    const returned = { code: "READY" };
    for (const key of ["connected", "stage", "message", "raw", "apiKey"]) {
      Object.defineProperty(returned, key, {
        get() {
          throw new Error(secret);
        },
      });
    }
    mocks.check.mockResolvedValueOnce(returned);
    await expect(caller().checkConnection(input)).resolves.toEqual(
      dto("READY")
    );
  });

  it("guards again before DTO delivery when reading provider code revokes auth", async () => {
    mocks.check.mockResolvedValueOnce({
      get code() {
        actors.get(7)!.isActive = false;
        return "READY";
      },
    });
    await expect(caller().checkConnection(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("a successful read-only check never grants ordinary booking access", async () => {
    await expect(caller().checkConnection(input)).resolves.toEqual(
      dto("READY")
    );
    grants.delete(7);
    await expect(
      caller().book({
        requestId: "11111111-1111-4111-8111-111111111111",
        hostUserId: 7,
        agentIds: [12],
        appointmentType: "support",
        reasonKey: "training_follow_up",
        format: "one_to_one",
        startAt: new Date("2090-01-02T12:00:00Z"),
        endAt: new Date("2090-01-02T12:15:00Z"),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("keeps preexisting providerFactory mocks usable on unrelated calls", async () => {
    const status = vi.fn(async () => ({ state: "READY" }));
    const service = createStaffCallsService({
      getDb: mocks.db,
      providerFactory: () => ({ getConnectionStatus: status }) as any,
    });
    await expect(service.context(7)).resolves.toMatchObject({
      canManage: true,
      provider: { connected: true },
    });
    expect(status).toHaveBeenCalledWith(7);
  });
});
