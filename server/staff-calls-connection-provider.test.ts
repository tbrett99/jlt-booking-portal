import { TRPCError } from "@trpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STAFF_CAL_API_VERSIONS,
  STAFF_CALL_CONNECTION_DIAGNOSTICS,
  StaffCallsProvider,
  configuredSelfServiceHostIds,
  type StaffCallConnectionDiagnostic,
  type StaffCallTarget,
} from "./staff-calls-provider";

type Code = keyof typeof STAFF_CALL_CONNECTION_DIAGNOSTICS;
const target: StaffCallTarget = {
  hostUserId: 42,
  kind: "oneToOne",
  appointmentType: "support",
};
const profiles = [
  ["support", 11, 15],
  ["development", 13, 30],
  ["accountability", 14, 15],
  ["orbit_support", 15, 30],
] as const;
const privateText = "PRIVATE_PROVIDER_PAYLOAD_private@example.test";
const fakeKey = "cal_mock_DIAGNOSTIC_KEY_1234";
const allow = async () => {};
const start = "2026-12-01T10:00:00.000Z";
const end = "2026-12-02T10:00:00.000Z";

function config(overrides: Record<string, unknown> = {}) {
  return {
    "42": {
      apiKey: fakeKey,
      expectedCalUserId: 123,
      oneToOne: { eventTypeId: 11, durationMinutes: 15 },
      development: { eventTypeId: 13, durationMinutes: 30 },
      accountability: { eventTypeId: 14, durationMinutes: 15 },
      orbitSupport: { eventTypeId: 15, durationMinutes: 30 },
      selfServiceEnabled: true,
      group: {
        eventTypeId: 12,
        durationMinutes: 45,
        capacity: 4,
        seatedWritesEnabled: true,
      },
      ...overrides,
    },
  };
}
function setConfig(overrides: Record<string, unknown> = {}) {
  vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", JSON.stringify(config(overrides)));
}
function event(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    ownerId: 123,
    users: [{ id: 123, email: privateText }],
    lengthInMinutes: id === 13 || id === 15 ? 30 : id === 12 ? 45 : 15,
    isInstantEvent: false,
    recurrence: null,
    seatsPerTimeSlot: id === 12 ? 4 : null,
    seats:
      id === 12
        ? {
            seatsPerTimeSlot: 4,
            showAttendeeInfo: false,
            showAvailabilityCount: true,
          }
        : null,
    title: privateText,
    apiKey: fakeKey,
    destinationCalendar: { externalId: privateText },
    ...overrides,
  };
}
function json(data: unknown) {
  return new Response(JSON.stringify({ status: "success", data }), {
    headers: { "content-type": "application/json" },
  });
}
const harnesses: ReturnType<typeof makeHarness>[] = [];
function makeHarness(
  handle?: (path: string) => Response | Promise<Response>,
  eventOverrides: Record<string, unknown> = {}
) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.cal.com" || init?.method !== "GET")
      throw new Error("Unexpected mock-only request");
    if (handle) return handle(url.pathname);
    if (url.pathname === "/v2/me") return json({ id: 123, email: privateText });
    if (/^\/v2\/event-types\/\d+$/.test(url.pathname))
      return json(
        event(Number(url.pathname.split("/").at(-1)), eventOverrides)
      );
    if (url.pathname === "/v2/slots") return json({});
    throw new Error("Unexpected mock-only route");
  });
  const resolveParticipant = vi.fn(async () => null);
  const harness = {
    provider: new StaffCallsProvider({ fetch, resolveParticipant }),
    fetch,
    resolveParticipant,
  };
  harnesses.push(harness);
  return harness;
}
function diagnostic(code: Code): StaffCallConnectionDiagnostic {
  return {
    code,
    ...STAFF_CALL_CONNECTION_DIAGNOSTICS[code],
  } as StaffCallConnectionDiagnostic;
}
function expectSafe(result: StaffCallConnectionDiagnostic, code: Code) {
  expect(result).toEqual(diagnostic(code));
  expect(Object.keys(result).sort()).toEqual([
    "code",
    "connected",
    "message",
    "stage",
  ]);
  expect(JSON.stringify(result)).not.toContain(privateText);
  expect(JSON.stringify(result)).not.toContain(fakeKey);
  expect(JSON.stringify(result)).not.toMatch(
    /https?:\/\/|eventTypeId|apiKey|expectedCalUserId/
  );
}
function expectDiagnosticReads(
  h: ReturnType<typeof makeHarness>,
  id = 11,
  count = 2
) {
  expect(h.fetch).toHaveBeenCalledTimes(count);
  expect(
    h.fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)
  ).toEqual(["/v2/me", `/v2/event-types/${id}`].slice(0, count));
  for (const [url, init] of h.fetch.mock.calls) {
    expect(new URL(String(url)).search).toBe("");
    expect(init).toMatchObject({
      method: "GET",
      credentials: "omit",
      redirect: "manual",
      headers: { Authorization: `Bearer ${fakeKey}` },
    });
    expect(init).not.toHaveProperty("body");
    if (String(url).includes("/event-types/"))
      expect(init?.headers).toMatchObject({
        "cal-api-version": STAFF_CAL_API_VERSIONS.eventType,
      });
    else expect(init?.headers).not.toHaveProperty("cal-api-version");
  }
}

beforeEach(() => {
  harnesses.length = 0;
  setConfig();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Real network prohibited");
    })
  );
  for (const method of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  for (const h of harnesses) {
    expect(h.resolveParticipant).not.toHaveBeenCalled();
    expect(h.fetch.mock.calls.every(([, init]) => init?.method === "GET")).toBe(
      true
    );
  }
  for (const method of ["log", "info", "warn", "error", "debug"] as const)
    expect(console[method]).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fixed connection diagnostic contract", () => {
  it("exports only the exact frozen allowlist and marks only READY connected", () => {
    expect(Object.keys(STAFF_CALL_CONNECTION_DIAGNOSTICS).sort()).toEqual(
      [
        "READY",
        "SETTINGS_MISSING",
        "SETTINGS_INVALID",
        "HOST_NOT_CONFIGURED",
        "PROFILE_NOT_CONFIGURED",
        "CAL_ACCESS_DENIED",
        "CAL_ACCOUNT_MISMATCH",
        "EVENT_NOT_FOUND",
        "EVENT_OWNER_MISMATCH",
        "EVENT_HOST_MISMATCH",
        "EVENT_DURATION_MISMATCH",
        "EVENT_MODE_UNSUPPORTED",
        "EVENT_DURATION_OPTIONS_UNSUPPORTED",
        "EVENT_SEATS_UNSUPPORTED",
        "PROVIDER_UNAVAILABLE",
        "PROVIDER_RESPONSE_INVALID",
        "PROVIDER_RATE_LIMITED",
        "INVALID_REQUEST",
      ].sort()
    );
    expect(Object.isFrozen(STAFF_CALL_CONNECTION_DIAGNOSTICS)).toBe(true);
    for (const [code, value] of Object.entries(
      STAFF_CALL_CONNECTION_DIAGNOSTICS
    )) {
      expect(Object.isFrozen(value)).toBe(true);
      expect(value.connected).toBe(code === "READY");
      expect(["configuration", "account", "event_type", "ready"]).toContain(
        value.stage
      );
      expect(value.message).toMatch(/\.$/);
      expectSafe(diagnostic(code as Code), code as Code);
    }
  });

  it.each(profiles)(
    "checks only the exact %s profile in two GETs",
    async (appointmentType, id) => {
      const h = makeHarness();
      expectSafe(
        await h.provider.checkConnection({ ...target, appointmentType }, allow),
        "READY"
      );
      expectDiagnosticReads(h, id);
    }
  );

  it("retains no-profile legacy compatibility without inferring support", async () => {
    setConfig({ oneToOne: { eventTypeId: 11, durationMinutes: 30 } });
    const h = makeHarness(undefined, { lengthInMinutes: 30 });
    expectSafe(
      await h.provider.checkConnection(
        { hostUserId: 42, kind: "oneToOne" },
        allow
      ),
      "READY"
    );
    expectDiagnosticReads(h);
    h.fetch.mockClear();
    expectSafe(
      await h.provider.checkConnection(target, allow),
      "PROFILE_NOT_CONFIGURED"
    );
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("supports group read diagnostics without enabling seated writes", async () => {
    setConfig({ group: { eventTypeId: 12, durationMinutes: 45, capacity: 4 } });
    const h = makeHarness();
    expectSafe(
      await h.provider.checkConnection(
        { hostUserId: 42, kind: "group" },
        allow
      ),
      "READY"
    );
    expectDiagnosticReads(h, 12);
    // Existing status still requires the separate seated-write opt-in.
    expect(await h.provider.getConnectionStatus(42)).toMatchObject({
      group: { ready: false },
    });
  });
});

describe("configuration diagnostics remain globally strict and network-free", () => {
  it.each([undefined, ""])("distinguishes missing settings: %s", async raw => {
    if (raw === undefined) delete process.env.JLT_STAFF_CAL_HOSTS_JSON;
    else vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", raw);
    vi.stubEnv("CALCOM_API_KEY", "cal_mock_NEVER_FALL_BACK");
    const h = makeHarness();
    expectSafe(
      await h.provider.checkConnection(target, allow),
      "SETTINGS_MISSING"
    );
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it.each([
    "{broken",
    "[]",
    "null",
    " ",
    "x".repeat(64 * 1024 + 1),
    JSON.stringify({ "042": config()["42"] }),
    JSON.stringify(config({ apiKey: "invalid" })),
    JSON.stringify(config({ unexpected: privateText })),
    JSON.stringify(config({ expectedCalUserId: "123" })),
    JSON.stringify(config({ oneToOne: undefined })),
    JSON.stringify(
      config({ development: { eventTypeId: 13, durationMinutes: 15 } })
    ),
    JSON.stringify(
      config({ accountability: { eventTypeId: 14, durationMinutes: 30 } })
    ),
    JSON.stringify(
      config({ orbitSupport: { eventTypeId: 15, durationMinutes: 15 } })
    ),
    JSON.stringify(
      config({ development: { eventTypeId: 11, durationMinutes: 30 } })
    ),
    JSON.stringify({ ...config(), "43": config()["42"] }),
    JSON.stringify({
      ...config(),
      "43": {
        ...config()["42"],
        apiKey: "cal_mock_OTHER_KEY_5678",
        expectedCalUserId: 456,
      },
    }),
    JSON.stringify({ ...config(), "43": { apiKey: "invalid" } }),
  ])(
    "classifies invalid settings without exposing or partly accepting them: case %#",
    async raw => {
      vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", raw);
      const h = makeHarness();
      expectSafe(
        await h.provider.checkConnection(target, allow),
        "SETTINGS_INVALID"
      );
      expect(configuredSelfServiceHostIds()).toEqual([]);
      expect((await h.provider.getConnectionStatus(42)).state).toBe(
        "UNCONNECTED"
      );
      expect(h.fetch).not.toHaveBeenCalled();
    }
  );

  it.each(["{}", JSON.stringify(config())])(
    "reports an absent host in valid settings",
    async raw => {
      vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", raw);
      const h = makeHarness();
      expectSafe(
        await h.provider.checkConnection({ ...target, hostUserId: 43 }, allow),
        "HOST_NOT_CONFIGURED"
      );
      expect(h.fetch).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["development", "development"],
    ["accountability", "accountability"],
    ["orbit_support", "orbitSupport"],
  ] as const)(
    "does not substitute any other event for missing %s",
    async (appointmentType, field) => {
      setConfig({ [field]: undefined });
      const h = makeHarness();
      expectSafe(
        await h.provider.checkConnection({ ...target, appointmentType }, allow),
        "PROFILE_NOT_CONFIGURED"
      );
      expect(h.fetch).not.toHaveBeenCalled();
    }
  );

  it("reports an absent legacy group profile", async () => {
    setConfig({ group: undefined });
    const h = makeHarness();
    expectSafe(
      await h.provider.checkConnection(
        { hostUserId: 42, kind: "group" },
        allow
      ),
      "PROFILE_NOT_CONFIGURED"
    );
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    {},
    { ...target, hostUserId: 0 },
    { ...target, hostUserId: "42" },
    { ...target, hostUserId: Number.MAX_SAFE_INTEGER + 1 },
    { ...target, kind: "other" },
    { ...target, appointmentType: null },
    { ...target, appointmentType: "other" },
    ...profiles.map(([appointmentType]) => ({
      ...target,
      kind: "group",
      appointmentType,
    })),
  ])("rejects an invalid target before network: case %#", async input => {
    const h = makeHarness();
    expectSafe(
      await h.provider.checkConnection(input as StaffCallTarget, allow),
      "INVALID_REQUEST"
    );
    expect(h.fetch).not.toHaveBeenCalled();
  });
});

const eventFailures: [Record<string, unknown>, Code][] = [
  [{ id: 999 }, "EVENT_NOT_FOUND"],
  [{ id: "11" }, "EVENT_NOT_FOUND"],
  [{ ownerId: 999 }, "EVENT_OWNER_MISMATCH"],
  [{ ownerId: undefined }, "EVENT_OWNER_MISMATCH"],
  [{ users: undefined }, "EVENT_HOST_MISMATCH"],
  [{ users: [] }, "EVENT_HOST_MISMATCH"],
  [{ users: [{ id: 123 }, { id: 999 }] }, "EVENT_HOST_MISMATCH"],
  [{ users: [{ id: 999 }] }, "EVENT_HOST_MISMATCH"],
  [{ users: [{ id: "123" }] }, "EVENT_HOST_MISMATCH"],
  [{ users: [null] }, "EVENT_HOST_MISMATCH"],
  [{ lengthInMinutes: 45 }, "EVENT_DURATION_MISMATCH"],
  [{ lengthInMinutes: "15" }, "EVENT_DURATION_MISMATCH"],
  [{ lengthInMinutes: undefined }, "EVENT_DURATION_MISMATCH"],
  [{ teamId: 0 }, "EVENT_MODE_UNSUPPORTED"],
  [{ team: {} }, "EVENT_MODE_UNSUPPORTED"],
  [{ schedulingType: "MANAGED" }, "EVENT_MODE_UNSUPPORTED"],
  [{ schedulingType: "" }, "EVENT_MODE_UNSUPPORTED"],
  [{ isInstantEvent: true }, "EVENT_MODE_UNSUPPORTED"],
  [{ isInstantEvent: undefined }, "EVENT_MODE_UNSUPPORTED"],
  [{ isInstantEvent: null }, "EVENT_MODE_UNSUPPORTED"],
  [{ recurrence: {} }, "EVENT_MODE_UNSUPPORTED"],
  [{ lengthInMinutesOptions: [15, 30] }, "EVENT_DURATION_OPTIONS_UNSUPPORTED"],
  [{ lengthInMinutesOptions: null }, "EVENT_DURATION_OPTIONS_UNSUPPORTED"],
  [{ lengthInMinutesOptions: ["15"] }, "EVENT_DURATION_OPTIONS_UNSUPPORTED"],
  [{ seatsPerTimeSlot: 0 }, "EVENT_SEATS_UNSUPPORTED"],
  [{ seatsPerTimeSlot: 2 }, "EVENT_SEATS_UNSUPPORTED"],
  [{ seats: {} }, "EVENT_SEATS_UNSUPPORTED"],
  [{ seats: { disabled: false } }, "EVENT_SEATS_UNSUPPORTED"],
  [{ seats: [] }, "EVENT_SEATS_UNSUPPORTED"],
];

describe.each(profiles)(
  "unchanged strict %s event acceptance",
  (appointmentType, _id, minutes) => {
    it.each(eventFailures)(
      "diagnoses %j as %s and old readiness still rejects it",
      async (overrides, code) => {
        const h = makeHarness(undefined, overrides);
        const input = { ...target, appointmentType };
        expectSafe(await h.provider.checkConnection(input, allow), code);
        expectDiagnosticReads(h, _id);
        h.fetch.mockClear();
        expect(
          await h.provider.getBookableSlots({ ...input, start, end })
        ).toMatchObject({ ok: false, code: "UNCONNECTED" });
        expectDiagnosticReads(h, _id);
      }
    );

    it.each([
      {},
      { team: null, teamId: null, schedulingType: null, recurrence: null },
      { lengthInMinutesOptions: [] },
      { seats: { disabled: true } },
    ])("preserves strict accepted shapes %j", async overrides => {
      const h = makeHarness(undefined, overrides);
      const input = { ...target, appointmentType };
      expectSafe(await h.provider.checkConnection(input, allow), "READY");
      expectDiagnosticReads(h, _id);
      expect(
        await h.provider.getBookableSlots({ ...input, start, end })
      ).toEqual({ ok: true, value: [] });
    });

    it("accepts only exact duration option values, including repeated exact options", async () => {
      const h = makeHarness(undefined, {
        lengthInMinutesOptions: [minutes, minutes],
      });
      const input = { ...target, appointmentType };
      expectSafe(await h.provider.checkConnection(input, allow), "READY");
      expectDiagnosticReads(h, _id);
      expect(
        await h.provider.getBookableSlots({ ...input, start, end })
      ).toEqual({ ok: true, value: [] });
    });
  }
);

describe("strict group seat diagnostics", () => {
  it.each([
    { seats: null },
    { seatsPerTimeSlot: 5 },
    {
      seats: {
        seatsPerTimeSlot: 4,
        disabled: true,
        showAttendeeInfo: false,
        showAvailabilityCount: true,
      },
    },
    {
      seats: {
        seatsPerTimeSlot: 4,
        showAttendeeInfo: true,
        showAvailabilityCount: true,
      },
    },
    {
      seats: {
        seatsPerTimeSlot: 4,
        showAttendeeInfo: false,
        showAvailabilityCount: false,
      },
    },
    {
      seats: {
        seatsPerTimeSlot: "4",
        showAttendeeInfo: false,
        showAvailabilityCount: true,
      },
    },
  ])(
    "rejects unsupported seats %j without changing existing readiness",
    async overrides => {
      const h = makeHarness(undefined, overrides);
      const input: StaffCallTarget = { hostUserId: 42, kind: "group" };
      expectSafe(
        await h.provider.checkConnection(input, allow),
        "EVENT_SEATS_UNSUPPORTED"
      );
      expectDiagnosticReads(h, 12);
      expect(
        await h.provider.getBookableSlots({ ...input, start, end })
      ).toMatchObject({ code: "UNCONNECTED" });
    }
  );
});

function errorResponse(status: number) {
  const read = vi.fn(() => {
    throw new Error(privateText);
  });
  const cancel = vi.fn(async () => {});
  return {
    response: {
      ok: false,
      status,
      body: { getReader: read, cancel },
      text: read,
      json: read,
      arrayBuffer: read,
    } as unknown as Response,
    read,
    cancel,
  };
}

describe("bounded account, HTTP, protocol and network diagnostics", () => {
  it("reports an authenticated account mismatch without requesting the event", async () => {
    const h = makeHarness(() =>
      json({ id: 456, email: privateText, token: fakeKey })
    );
    expectSafe(
      await h.provider.checkConnection(target, allow),
      "CAL_ACCOUNT_MISMATCH"
    );
    expectDiagnosticReads(h, 11, 1);
  });

  it.each([null, [], {}, { user: { id: 123 } }, { id: "123" }, { id: 0 }])(
    "rejects invalid account shape %j",
    async data => {
      const h = makeHarness(() => json(data));
      expectSafe(
        await h.provider.checkConnection(target, allow),
        "PROVIDER_RESPONSE_INVALID"
      );
      expectDiagnosticReads(h, 11, 1);
    }
  );

  it.each([null, [], privateText])(
    "rejects invalid event shape %j",
    async data => {
      const h = makeHarness(path =>
        path === "/v2/me" ? json({ id: 123 }) : json(data)
      );
      expectSafe(
        await h.provider.checkConnection(target, allow),
        "PROVIDER_RESPONSE_INVALID"
      );
      expectDiagnosticReads(h);
    }
  );

  it.each(["account", "event"] as const)(
    "maps %s HTTP failures without reading, returning or logging error bodies",
    async stage => {
      for (const [status, code] of [
        [401, "CAL_ACCESS_DENIED"],
        [403, "CAL_ACCESS_DENIED"],
        [
          404,
          stage === "event" ? "EVENT_NOT_FOUND" : "PROVIDER_RESPONSE_INVALID",
        ],
        [429, "PROVIDER_RATE_LIMITED"],
        [408, "PROVIDER_UNAVAILABLE"],
        [500, "PROVIDER_UNAVAILABLE"],
        [503, "PROVIDER_UNAVAILABLE"],
        [400, "PROVIDER_RESPONSE_INVALID"],
        [409, "PROVIDER_RESPONSE_INVALID"],
        [302, "PROVIDER_UNAVAILABLE"],
      ] as const) {
        const denied = errorResponse(status);
        const h = makeHarness(path =>
          stage === "event" && path === "/v2/me"
            ? json({ id: 123 })
            : denied.response
        );
        expectSafe(await h.provider.checkConnection(target, allow), code);
        expectDiagnosticReads(h, 11, stage === "event" ? 2 : 1);
        expect(denied.read).not.toHaveBeenCalled();
        expect(denied.cancel).toHaveBeenCalledTimes(1);
      }
    }
  );

  it.each(["account", "event"] as const)(
    "sanitizes %s network errors without logging raw errors",
    async stage => {
      const h = makeHarness(path => {
        if (stage === "event" && path === "/v2/me") return json({ id: 123 });
        throw new Error(
          `${fakeKey} ${privateText} https://private.example.test`
        );
      });
      expectSafe(
        await h.provider.checkConnection(target, allow),
        "PROVIDER_UNAVAILABLE"
      );
      expectDiagnosticReads(h, 11, stage === "event" ? 2 : 1);
    }
  );

  it.each([
    () =>
      new Response(privateText, { headers: { "content-type": "text/html" } }),
    () =>
      new Response(privateText, {
        headers: { "content-type": "application/json" },
      }),
    () =>
      new Response(JSON.stringify({ status: "error", data: privateText }), {
        headers: { "content-type": "application/json" },
      }),
    () =>
      new Response(JSON.stringify({ status: "success" }), {
        headers: { "content-type": "application/json" },
      }),
    () =>
      new Response("{}", {
        headers: {
          "content-type": "application/json",
          "content-length": "262145",
        },
      }),
    () =>
      new Response("{}", {
        headers: {
          "content-type": "application/json",
          "content-length": "invalid",
        },
      }),
    () =>
      new Response(null, { headers: { "content-type": "application/json" } }),
    () =>
      new Response(
        JSON.stringify({ status: "success", data: privateText.repeat(10_000) }),
        { headers: { "content-type": "application/json" } }
      ),
  ])(
    "sanitizes invalid/oversized protocol responses: case %#",
    async response => {
      for (const stage of ["account", "event"]) {
        const h = makeHarness(path =>
          stage === "event" && path === "/v2/me"
            ? json({ id: 123 })
            : response()
        );
        expectSafe(
          await h.provider.checkConnection(target, allow),
          "PROVIDER_RESPONSE_INVALID"
        );
        expectDiagnosticReads(h, 11, stage === "event" ? 2 : 1);
      }
    }
  );

  it("keeps the existing bounded timeout and still runs the post-request guard", async () => {
    vi.useFakeTimers();
    const h = makeHarness(() => new Promise<Response>(() => {}));
    const guard = vi.fn(allow);
    const result = h.provider.checkConnection(target, guard);
    await vi.advanceTimersByTimeAsync(5_001);
    expectSafe(await result, "PROVIDER_UNAVAILABLE");
    expectDiagnosticReads(h, 11, 1);
    expect(guard).toHaveBeenCalledTimes(4);
    expect((h.fetch.mock.calls[0][1]?.signal as AbortSignal).aborted).toBe(
      true
    );
  });
});

describe("fresh authorization and private binding guards", () => {
  it("requires a guard at runtime before any network request", async () => {
    const h = makeHarness();
    await expect(
      h.provider.checkConnection(target, undefined as never)
    ).rejects.toThrow("authorization is required");
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("checks authorization around both GETs and immediately before the final DTO", async () => {
    const timeline: string[] = [];
    const h = makeHarness(path => {
      timeline.push(path);
      return path === "/v2/me" ? json({ id: 123 }) : json(event(11));
    });
    const guard = vi.fn(async () => {
      timeline.push("guard");
    });
    expectSafe(await h.provider.checkConnection(target, guard), "READY");
    expect(timeline).toEqual([
      "guard",
      "guard",
      "/v2/me",
      "guard",
      "guard",
      "/v2/event-types/11",
      "guard",
      "guard",
    ]);
    expectDiagnosticReads(h);
  });

  it.each([1, 2, 3, 4, 5, 6])(
    "propagates exact guard denial at boundary %i, with no later fetch or DTO",
    async boundary => {
      const h = makeHarness();
      const denial = new TRPCError({
        code: "FORBIDDEN",
        message: "Mock fresh authorization denied",
      });
      let calls = 0;
      const guard = vi.fn(async () => {
        if (++calls === boundary) throw denial;
      });
      await expect(h.provider.checkConnection(target, guard)).rejects.toBe(
        denial
      );
      expect(guard).toHaveBeenCalledTimes(boundary);
      expectDiagnosticReads(h, 11, boundary <= 2 ? 0 : boundary <= 4 ? 1 : 2);
    }
  );

  it.each(["account", "event"] as const)(
    "checks revocation during an awaited %s response, including failed HTTP",
    async stage => {
      for (const failure of [false, true]) {
        let revoked = false;
        const denial = new TRPCError({ code: "FORBIDDEN" });
        const guard = vi.fn(async () => {
          if (revoked) throw denial;
        });
        const h = makeHarness(async path => {
          if (stage === "event" && path === "/v2/me") return json({ id: 123 });
          await Promise.resolve();
          revoked = true;
          return failure
            ? errorResponse(500).response
            : path === "/v2/me"
              ? json({ id: 123 })
              : json(event(11));
        });
        await expect(h.provider.checkConnection(target, guard)).rejects.toBe(
          denial
        );
        expectDiagnosticReads(h, 11, stage === "event" ? 2 : 1);
      }
    }
  );

  it("rechecks private settings binding after a fetch even if the transport throws", async () => {
    const binding = process.env.JLT_STAFF_CAL_HOSTS_JSON;
    const denial = new TRPCError({ code: "FORBIDDEN" });
    const guard = async () => {
      if (process.env.JLT_STAFF_CAL_HOSTS_JSON !== binding) throw denial;
    };
    const h = makeHarness(async () => {
      await Promise.resolve();
      setConfig({ apiKey: "cal_mock_ROTATED_KEY_5678" });
      throw new Error(privateText);
    });
    await expect(h.provider.checkConnection(target, guard)).rejects.toBe(
      denial
    );
    expectDiagnosticReads(h, 11, 1);
  });

  it("does not bypass the guard on a configuration-only final DTO", async () => {
    delete process.env.JLT_STAFF_CAL_HOSTS_JSON;
    const h = makeHarness();
    const denial = new TRPCError({ code: "FORBIDDEN" });
    let calls = 0;
    await expect(
      h.provider.checkConnection(target, async () => {
        if (++calls === 2) throw denial;
      })
    ).rejects.toBe(denial);
    expect(calls).toBe(2);
    expect(h.fetch).not.toHaveBeenCalled();
  });
});
