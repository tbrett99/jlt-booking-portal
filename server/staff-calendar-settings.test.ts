import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  users,
  staffRoleAssignments,
  staffCalls,
  staffCallOperations,
} from "../drizzle/schema";
import {
  createStaffCalendarSettingsService,
  getDiscoveryCalendarScope,
  loadStaffCalendarConfiguration,
} from "./staff-calendar-settings";
import {
  canSelfBookCalendar,
  runWithStaffCalendarConfiguration,
  staffCalendarConfigRaw,
  withStaffCalendarRuntime,
  assertStaffCalendarSettingsCurrent,
  currentStaffCalendarBookingToken,
} from "./staff-calendar-runtime";
import { staffCalendarSaveInput } from "../shared/staff-calendar-settings";

const f = vi.hoisted(() => ({ db: null as any }));
vi.mock("./db", () => ({ getDb: vi.fn(async () => f.db) }));
const dialect = new MySqlDialect();
const KEY = "cal_SecretCalendarCredential12345";
const SECRET =
  "f05459e643da997ca38e19b0460b097c62cb9a36dbbefde1eea84f035c6c5417";
const host = (overrides = {}) => ({
  apiKey: KEY,
  expectedCalUserId: 20,
  oneToOne: { eventTypeId: 30, durationMinutes: 15 },
  selfServiceEnabled: true,
  ...overrides,
});
const input = (overrides = {}) => ({
  hostUserId: 2,
  expectedRevision: 0,
  expectedCalUserId: 20,
  apiKey: KEY,
  mode: "link_only",
  oneToOneEventTypeId: 30,
  oneToOneDurationMinutes: 15,
  ...overrides,
});
function fixture() {
  const accounts = new Map<number, any>([
    [
      1,
      {
        id: 1,
        name: "Super",
        email: "super@example.test",
        role: "super_admin",
        isActive: true,
        portalStatus: "active",
        mustChangePassword: false,
      },
    ],
    [
      2,
      {
        id: 2,
        name: "Host",
        email: "host@example.test",
        role: "agent",
        isActive: true,
        portalStatus: "active",
        mustChangePassword: false,
      },
    ],
    [
      3,
      {
        id: 3,
        name: "Other",
        email: "other@example.test",
        role: "agent",
        isActive: true,
        portalStatus: "active",
        mustChangePassword: false,
      },
    ],
    [
      4,
      {
        id: 4,
        name: "Admin",
        email: "admin@example.test",
        role: "admin",
        isActive: true,
        portalStatus: "active",
        mustChangePassword: false,
      },
    ],
  ]);
  let row: any = null,
    tail = Promise.resolve();
  const stats = {
    reads: 0,
    writes: 0,
    sql: [] as string[],
    selects: [] as string[],
    activeCalls: [] as any[],
    operations: [] as any[],
    duringSelect: undefined as
      | undefined
      | ((table: any, params: unknown[]) => void),
  };
  const make = (
    transaction: boolean,
    getRow: () => any,
    setRow: (value: any) => void
  ): any => ({
    select(projection: any) {
      let table: any,
        condition: any,
        limit = Infinity;
      const query: any = {
        from(value: any) {
          table = value;
          return query;
        },
        leftJoin() {
          return query;
        },
        innerJoin() {
          return query;
        },
        where(value: any) {
          condition = value;
          return query;
        },
        limit(value: number) {
          limit = value;
          return query;
        },
        for() {
          return query;
        },
        then(resolve: any, reject: any) {
          return Promise.resolve()
            .then(() => {
              const parsed = condition
                ? dialect.sqlToQuery(condition)
                : { params: [], sql: "" };
              stats.selects.push(parsed.sql);
              stats.duringSelect?.(table, parsed.params);
              let rows: any[] = [];
              if (table === users) {
                const isCandidateList =
                  Object.keys(projection).join(",") === "id,name";
                rows = isCandidateList
                  ? Array.from(accounts.values())
                  : [accounts.get(Number(parsed.params[0]))].filter(Boolean);
              } else if (table === staffRoleAssignments) {
                rows = [2, 3].includes(Number(parsed.params[0]))
                  ? [{ id: 1 }]
                  : [];
              } else if (table === staffCalls) rows = stats.activeCalls;
              else if (table === staffCallOperations) rows = stats.operations;
              return rows
                .slice(0, limit)
                .map(source =>
                  Object.fromEntries(
                    Object.keys(projection).map(key => [
                      key,
                      source[key] ?? null,
                    ])
                  )
                );
            })
            .then(resolve, reject);
        },
      };
      return query;
    },
    async execute(statement: any) {
      const query = dialect.sqlToQuery(statement);
      stats.sql.push(query.sql);
      if (query.sql.startsWith("SELECT datasetId")) {
        stats.reads++;
        const current = getRow();
        return [
          current
            ? [
                {
                  ...current,
                  stateBytes:
                    current.stateBytes ??
                    Buffer.byteLength(JSON.stringify(current.state)),
                },
              ]
            : [],
          [],
        ];
      }
      if (query.sql.startsWith("INSERT IGNORE")) {
        expect(transaction).toBe(true);
        expect(query.params[0]).toBe("staff-calendar-settings-v1");
        if (getRow()) return [{ affectedRows: 0 }];
        setRow({
          datasetId: query.params[0],
          mode: "live",
          ownerUserId: 0,
          stateVersion: query.params[1],
          state: JSON.parse(String(query.params[2])),
        });
        stats.writes++;
        return [{ affectedRows: 1 }];
      }
      throw new Error("Unexpected SQL in synthetic settings database");
    },
    update() {
      return {
        set(values: any) {
          return {
            async where(condition: any) {
              expect(transaction).toBe(true);
              const query = dialect.sqlToQuery(condition),
                current = getRow();
              expect(query.params[0]).toBe("staff-calendar-settings-v1");
              if (
                !current ||
                current.stateVersion !== query.params.at(-1) ||
                current.mode !== "live" ||
                current.ownerUserId !== 0
              )
                return [{ affectedRows: 0 }];
              setRow({ ...current, ...structuredClone(values) });
              stats.writes++;
              return [{ affectedRows: 1 }];
            },
          };
        },
      };
    },
    async transaction(fn: any) {
      let release!: () => void;
      const previous = tail;
      tail = new Promise<void>(resolve => {
        release = resolve;
      });
      await previous;
      let draft = structuredClone(row);
      const tx = make(
        true,
        () => draft,
        value => {
          draft = value;
        }
      );
      try {
        const result = await fn(tx);
        row = draft;
        return result;
      } finally {
        release();
      }
    },
  });
  const db = make(
    false,
    () => row,
    value => {
      row = value;
    }
  );
  const provider = {
    checkConnection: vi.fn(async (_target: any, guard: () => Promise<void>) => {
      await guard();
      return {
        connected: true,
        code: "READY",
        stage: "ready",
        message: "Ready",
      } as const;
    }),
  };
  const service = createStaffCalendarSettingsService({
    getDb: async () => db,
    provider,
    now: () => new Date("2026-12-11T00:00:00Z"),
  });
  f.db = db;
  return {
    service,
    provider,
    accounts,
    stats,
    db,
    get row() {
      return row;
    },
    set row(value) {
      row = value;
    },
  };
}
beforeEach(() => {
  vi.stubEnv("JWT_SECRET", SECRET);
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", "");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network forbidden in settings tests");
    })
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("staff calendar settings with real staff-call actor guard and synthetic DB", () => {
  it("strictly validates direct-service inputs and never reflects secret input", async () => {
    const t = fixture();
    expect(
      staffCalendarSaveInput.safeParse(input({ extra: true })).success
    ).toBe(false);
    await expect(
      t.service.save(1, input({ extra: KEY }))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      t.service.save(1, input({ oneToOneDurationMinutes: 30 }))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(t.stats.writes).toBe(0);
  });
  it("lists legacy environment hosts without migration, preserves group, other hosts, optional profiles", async () => {
    const t = fixture();
    const group = {
      eventTypeId: 35,
      durationMinutes: 60,
      capacity: 8,
      seatedWritesEnabled: true,
    };
    vi.stubEnv(
      "JLT_STAFF_CAL_HOSTS_JSON",
      JSON.stringify({
        2: host({
          group,
          development: { eventTypeId: 31, durationMinutes: 30 },
        }),
        3: host({
          apiKey: "cal_OtherSafeCredential12345",
          expectedCalUserId: 21,
          oneToOne: { eventTypeId: 40, durationMinutes: 15 },
        }),
      })
    );
    const listed = await t.service.list(1);
    expect(listed.revision).toBe(0);
    expect(listed.discovery).toEqual({
      eventTypeIds: [],
      eventSlugs: ["jlt-discovery"],
    });
    expect(listed.hosts.find(h => h.hostUserId === 2)).toMatchObject({
      source: "environment",
      mode: "public",
      bookingPath: "/my-calls?hostId=2&book=1",
    });
    expect(t.row).toBeNull();
    expect(t.stats.writes).toBe(0);
    const saved = await t.service.save(1, input({ apiKey: undefined }));
    expect(saved.revision).toBe(1);
    expect(saved.hosts.find(h => h.hostUserId === 2)).toMatchObject({
      source: "portal",
      mode: "link_only",
      developmentEventTypeId: 31,
      bookingPath: null,
    });
    expect(Object.keys(t.row.state.hosts)).toEqual(["2"]);
    expect(t.row.state.hosts[2].configuration.group).toEqual(group);
    expect(JSON.stringify(t.row)).not.toContain(KEY);
    expect(JSON.stringify(saved)).not.toContain(KEY);
    expect(JSON.stringify(saved)).not.toContain("encryptedApiKey");
    expect(t.provider.checkConnection).toHaveBeenCalledTimes(3);
    expect(t.stats.sql[0]).toContain("OCTET_LENGTH");
    expect(t.stats.sql[0]).toContain("CASE WHEN");
  });
  it("round-trips authenticated encryption and rejects wrong roots/tampered host binding", async () => {
    const t = fixture();
    await t.service.save(1, input());
    const stored = t.row.state.hosts[2].configuration.encryptedApiKey;
    expect(stored).toMatch(/^v1\./);
    await t.service.save(1, input({ apiKey: undefined, expectedRevision: 1 }));
    expect(t.row.state.hosts[2].configuration.encryptedApiKey).not.toBe(stored);
    vi.stubEnv(
      "JWT_SECRET",
      "20babc17ed0ce6a481947a561f2337fb15442ca2717fc7dbf63de3495fbf2a6c"
    );
    await expect(t.service.list(1)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    vi.stubEnv("JWT_SECRET", SECRET);
    t.row.state.hosts[3] = t.row.state.hosts[2];
    delete t.row.state.hosts[2];
    await expect(t.service.list(1)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it.each([
    "",
    "short",
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "change-me-change-me-change-me-change-me",
  ])("rejects missing/weak encryption root (%s)", async secret => {
    const t = fixture();
    vi.stubEnv("JWT_SECRET", secret);
    await expect(t.service.save(1, input())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(t.row).toBeNull();
  });
  it("allows only fresh active human superadmins for settings and rotation", async () => {
    const t = fixture();
    for (const actorId of [2, 4]) {
      await expect(t.service.list(actorId)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(t.service.save(actorId, input())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        t.service.rotateLink(actorId, { hostUserId: 2, expectedRevision: 0 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    for (const overrides of [
      { email: "1t0pbsh3@mail.grokbot.com" },
      { businessId: 1 },
      { isActive: false },
      { portalStatus: "pending" },
      { mustChangePassword: true },
    ]) {
      Object.assign(
        t.accounts.get(1),
        {
          email: "super@example.test",
          businessId: null,
          isActive: true,
          portalStatus: "active",
          mustChangePassword: false,
        },
        overrides
      );
      await expect(t.service.list(1)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(t.stats.writes).toBe(0);
  });
  it.each([
    { isActive: false },
    { businessId: 1 },
    { email: "1t0pbsh3@mail.grokbot.com" },
    { crmStatus: "inactive" },
    { archiveId: 1 },
  ])("rejects fresh ineligible host %j", async overrides => {
    const t = fixture();
    Object.assign(t.accounts.get(2), overrides);
    await expect(t.service.save(1, input())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(t.row).toBeNull();
  });
  it("rechecks actor and host during provider reads and rolls back revocations", async () => {
    const t = fixture();
    t.provider.checkConnection.mockImplementationOnce(
      async (_target, guard) => {
        t.accounts.get(1).isActive = false;
        await guard();
        return {
          connected: true,
          code: "READY",
          stage: "ready",
          message: "Ready",
        };
      }
    );
    await expect(t.service.save(1, input())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(t.row).toBeNull();
    t.accounts.get(1).isActive = true;
    t.provider.checkConnection.mockImplementationOnce(
      async (_target, guard) => {
        t.accounts.get(2).businessId = 7;
        await guard();
        return {
          connected: true,
          code: "READY",
          stage: "ready",
          message: "Ready",
        };
      }
    );
    await expect(t.service.save(1, input())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(t.row).toBeNull();
  });
  it("rejects provider verification failure and environment changes without persisting", async () => {
    const t = fixture();
    t.provider.checkConnection.mockResolvedValueOnce({
      connected: false,
      code: "EVENT_NOT_FOUND",
      stage: "event_type",
      message: "No",
    } as any);
    await expect(t.service.save(1, input())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(t.row).toBeNull();
    t.provider.checkConnection.mockImplementationOnce(
      async (_target, guard) => {
        vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", "{}");
        await guard();
        return {
          connected: true,
          code: "READY",
          stage: "ready",
          message: "Ready",
        };
      }
    );
    await expect(t.service.save(1, input())).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(t.row).toBeNull();
  });
  it("serializes concurrent initial writes and rejects stale revisions without overwriting unrelated hosts", async () => {
    const t = fixture();
    const results = await Promise.allSettled([
      t.service.save(1, input()),
      t.service.save(
        1,
        input({
          hostUserId: 3,
          expectedCalUserId: 21,
          apiKey: "cal_AnotherCredential12345",
          oneToOneEventTypeId: 40,
        })
      ),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    await t.service.save(
      1,
      input({
        hostUserId: 3,
        expectedRevision: 1,
        expectedCalUserId: 21,
        apiKey: "cal_AnotherCredential12345",
        oneToOneEventTypeId: 40,
      })
    );
    expect(Object.keys(t.row.state.hosts)).toEqual(["2", "3"]);
    expect(t.row.stateVersion).toBe(2);
    await expect(
      t.service.rotateLink(1, { hostUserId: 2, expectedRevision: 1 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("validates unique accounts, keys and events across the complete merged registry", async () => {
    const t = fixture();
    await t.service.save(1, input());
    for (const overrides of [
      {
        expectedCalUserId: 20,
        apiKey: "cal_AnotherCredential12345",
        oneToOneEventTypeId: 40,
      },
      { expectedCalUserId: 21, apiKey: KEY, oneToOneEventTypeId: 40 },
      {
        expectedCalUserId: 21,
        apiKey: "cal_AnotherCredential12345",
        oneToOneEventTypeId: 30,
      },
    ])
      await expect(
        t.service.save(
          1,
          input({ hostUserId: 3, expectedRevision: 1, ...overrides })
        )
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(t.row.stateVersion).toBe(1);
  });
  it("preserves future calls, rejects profile deletion/account changes, permits same-account key rotation", async () => {
    const t = fixture();
    await t.service.save(1, input({ developmentEventTypeId: 31 }));
    t.stats.activeCalls.push({ id: 99 });
    for (const overrides of [
      { developmentEventTypeId: null },
      { oneToOneEventTypeId: 44 },
      { expectedCalUserId: 21 },
    ]) {
      await expect(
        t.service.save(1, input({ expectedRevision: 1, ...overrides }))
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
    await expect(
      t.service.save(
        1,
        input({ expectedRevision: 1, apiKey: "cal_RotatedCredential12345" })
      )
    ).resolves.toMatchObject({ revision: 2 });
    t.stats.activeCalls.length = 0;
    t.stats.operations.push({ id: 51 });
    await expect(
      t.service.save(
        1,
        input({
          expectedRevision: 2,
          apiKey: undefined,
          developmentEventTypeId: null,
        })
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    t.stats.operations.length = 0;
    await t.service.save(
      1,
      input({
        expectedRevision: 2,
        apiKey: undefined,
        developmentEventTypeId: null,
      })
    );
    expect(t.row.state.hosts[2].configuration.development).toBeUndefined();
  });
  it("returns host/admin-only link capabilities; rotation invalidates new bookings but retains owned-existing management", async () => {
    const t = fixture();
    await t.service.save(1, input());
    await expect(
      t.service.shareLink(3, { hostUserId: 2 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const shared = await t.service.shareLink(2, { hostUserId: 2 });
    expect(shared.bookingPath).toMatch(
      /^\/my-calls\?hostId=2&book=1&token=[A-Za-z0-9_-]{43}$/
    );
    await expect(
      t.service.shareLink(4, { hostUserId: 2 })
    ).resolves.toMatchObject({ actorId: 4 });
    const token = new URL(
      shared.bookingPath,
      "https://example.test"
    ).searchParams.get("token")!;
    vi.stubEnv("DATABASE_URL", "synthetic://not-a-real-connection");
    const old = await loadStaffCalendarConfiguration();
    runWithStaffCalendarConfiguration(old, () => {
      expect(canSelfBookCalendar(2, token)).toBe(true);
      expect(canSelfBookCalendar(2, "")).toBe(false);
      expect(canSelfBookCalendar(3, token)).toBe(false);
    });
    await t.service.rotateLink(1, { hostUserId: 2, expectedRevision: 1 });
    runWithStaffCalendarConfiguration(
      await loadStaffCalendarConfiguration(),
      () => {
        expect(canSelfBookCalendar(2, token)).toBe(false);
        expect(canSelfBookCalendar(2, token, true)).toBe(true);
      }
    );
    expect(JSON.stringify(t.row)).not.toContain(token);
    expect(t.row.state.hosts[2].linkVersion).toBe(2);
  });
  it("keeps isolated discovery edits without losing host/group configuration and rejects overlaps in either direction", async () => {
    const t = fixture();
    await t.service.save(1, input());
    await expect(
      t.service.saveDiscovery(1, {
        expectedRevision: 1,
        eventTypeIds: [30],
        eventSlugs: ["jlt-discovery"],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await t.service.saveDiscovery(1, {
      expectedRevision: 1,
      eventTypeIds: [90],
      eventSlugs: ["jlt-discovery", "new-discovery"],
    });
    expect(t.row.state.hosts[2].configuration).toBeDefined();
    await expect(
      t.service.save(1, input({ expectedRevision: 2, oneToOneEventTypeId: 90 }))
    ).rejects.toMatchObject({ code: "CONFLICT" });
    vi.stubEnv("DATABASE_URL", "synthetic://not-a-real-connection");
    await expect(getDiscoveryCalendarScope()).resolves.toEqual({
      eventTypeIds: [90],
      eventSlugs: ["jlt-discovery", "new-discovery"],
    });
    await expect(
      t.service.saveDiscovery(2, {
        expectedRevision: 2,
        eventTypeIds: [],
        eventSlugs: [],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("rejects oversized/corrupt storage before decrypting or returning settings", async () => {
    const t = fixture();
    t.row = {
      datasetId: "staff-calendar-settings-v1",
      mode: "live",
      ownerUserId: 0,
      stateVersion: 1,
      stateBytes: 65537,
      state: null,
    };
    await expect(t.service.list(1)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    t.row = {
      datasetId: "staff-calendar-settings-v1",
      mode: "sample",
      ownerUserId: 1,
      stateVersion: 1,
      state: { format: 1, hosts: {} },
    };
    await expect(t.service.list(1)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(t.stats.writes).toBe(0);
  });
  it("fresh runtime detects a concurrent save/environment rebinding before provider writes", async () => {
    const t = fixture();
    await t.service.save(1, input());
    vi.stubEnv("DATABASE_URL", "synthetic://not-a-real-connection");
    await withStaffCalendarRuntime(
      async () => {
        expect(staffCalendarConfigRaw()).toContain(KEY);
        expect(currentStaffCalendarBookingToken()).toBe("request-token");
        await assertStaffCalendarSettingsCurrent();
        await withStaffCalendarRuntime(
          async () => {
            expect(currentStaffCalendarBookingToken()).toBe("request-token");
          },
          { bookingLinkToken: "other" }
        );
        await t.service.rotateLink(1, { hostUserId: 2, expectedRevision: 1 });
        await expect(
          assertStaffCalendarSettingsCurrent()
        ).rejects.toMatchObject({ code: "CONFLICT" });
      },
      { bookingLinkToken: "request-token", hostUserId: 2 }
    );
    await withStaffCalendarRuntime(async () => {
      vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", "{}");
      await expect(assertStaffCalendarSettingsCurrent()).rejects.toMatchObject({
        code: "CONFLICT",
      });
    });
  });
});
