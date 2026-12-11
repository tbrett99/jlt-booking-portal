import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  StaffCallsProvider,
  configuredSelfServiceHostIds,
  configuredStaffCallAppointmentTypes,
  configuredStaffCallDuration,
  verifyStaffCallWebhook,
  type StaffCallLink,
  type StaffCallTarget,
} from "./staff-calls-provider";

const start = "2026-12-01T10:00:00.000Z";
const later = "2026-12-02T10:00:00.000Z";
const rangeEnd = "2026-12-03T10:00:00.000Z";
const person = { name: "Synthetic Agent", email: "agent@example.test" };
const identity = {
  callId: 7,
  participantId: 9,
  operationId: "custom-operation-1",
};
const allow = async () => {};
const secret = "synthetic-custom-webhook-secret-at-least-32-characters";
const definitions = [
  { key: "support", label: "Support", durationMinutes: 15, eventTypeId: 21 },
  {
    key: "development",
    label: "Development",
    durationMinutes: 30,
    eventTypeId: 22,
  },
  {
    key: "custom_discovery",
    label: "Discovery",
    durationMinutes: 20,
    eventTypeId: 23,
    description: "A short introduction",
  },
  {
    key: "custom_strategy",
    label: "Strategy",
    durationMinutes: 60,
    eventTypeId: 24,
  },
];
type Definition = (typeof definitions)[number];
const custom = definitions[2];
const endAt = (time: string, minutes: number) =>
  new Date(Date.parse(time) + minutes * 60_000).toISOString();
const options = () =>
  definitions.map(({ eventTypeId: _eventTypeId, ...option }) => option);

function registry(hostOverrides: Record<string, unknown> = {}) {
  return {
    "42": {
      apiKey: "cal_mock_LEGACY_KEY_1234",
      expectedCalUserId: 123,
      oneToOne: { eventTypeId: 11, durationMinutes: 15 },
      development: { eventTypeId: 13, durationMinutes: 30 },
      accountability: { eventTypeId: 14, durationMinutes: 15 },
      orbitSupport: { eventTypeId: 15, durationMinutes: 30 },
      selfServiceEnabled: true,
    },
    "99": {
      apiKey: "cal_mock_CATALOGUE_KEY_1234",
      expectedCalUserId: 456,
      appointmentTypes: definitions,
      selfServiceEnabled: true,
      ...hostOverrides,
    },
  };
}
function setConfig(overrides: Record<string, unknown> = {}) {
  vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", JSON.stringify(registry(overrides)));
}
function selected(definition: Definition = custom): StaffCallLink {
  return {
    hostUserId: 99,
    kind: "oneToOne",
    appointmentType: definition.key,
    ...identity,
    bookingUid: "custom-booking-1",
  };
}
function metadata(key: string | undefined = custom.key, hostUserId = 99) {
  return {
    jltNamespace: "jlt-staff-calls",
    jltHostUserId: String(hostUserId),
    jltCallId: "7",
    jltParticipantId: "9",
    jltOperationId: identity.operationId,
    ...(key !== undefined ? { jltAppointmentType: key } : {}),
  };
}
function event(
  definition: Definition,
  overrides: Record<string, unknown> = {}
) {
  return {
    id: definition.eventTypeId,
    ownerId: 456,
    users: [{ id: 456 }],
    lengthInMinutes: definition.durationMinutes,
    isInstantEvent: false,
    recurrence: null,
    seatsPerTimeSlot: null,
    seats: null,
    ...overrides,
  };
}
function booking(
  definition: Definition = custom,
  overrides: Record<string, unknown> = {}
) {
  return {
    id: 1001,
    uid: "custom-booking-1",
    eventType: { id: definition.eventTypeId },
    eventTypeId: definition.eventTypeId,
    hosts: [{ id: 456 }],
    status: "accepted",
    start,
    end: endAt(start, definition.durationMinutes),
    duration: definition.durationMinutes,
    metadata: metadata(definition.key),
    attendees: [person],
    location: "https://meet.example.test/custom",
    title: "PRIVATE_PROVIDER_TITLE",
    ...overrides,
  };
}
function json(data: unknown, extra = {}) {
  return new Response(JSON.stringify({ status: "success", data, ...extra }), {
    headers: { "content-type": "application/json" },
  });
}
function harness(
  handler: (
    url: URL,
    init: RequestInit
  ) => Response | Promise<Response> = () => {
    throw new Error("Unexpected synthetic provider route");
  },
  eventOverrides:
    | Record<string, unknown>
    | ((id: number) => Record<string, unknown>) = {},
  me: unknown = { id: 456 }
) {
  const timeline: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://api.cal.com");
    expect(init).toMatchObject({
      redirect: "manual",
      credentials: "omit",
      headers: { Authorization: "Bearer cal_mock_CATALOGUE_KEY_1234" },
    });
    timeline.push(`${init!.method} ${url.pathname}`);
    if (url.pathname === "/v2/me") return json(me);
    if (url.pathname.startsWith("/v2/event-types/")) {
      const id = Number(url.pathname.split("/").at(-1));
      const definition = definitions.find(item => item.eventTypeId === id);
      if (!definition) throw new Error("Unexpected synthetic event");
      return json(
        event(
          definition,
          typeof eventOverrides === "function"
            ? eventOverrides(id)
            : eventOverrides
        )
      );
    }
    return handler(url, init!);
  });
  const resolveParticipant = vi.fn(async () => person);
  return {
    provider: new StaffCallsProvider({ fetch, resolveParticipant }),
    fetch,
    resolveParticipant,
    timeline,
  };
}
function lifecycle(
  definition: Definition = custom,
  payloadOverrides: Record<string, unknown> = {},
  bodyOverrides = {}
) {
  return {
    triggerEvent: "BOOKING_CREATED",
    createdAt: "2026-12-01T09:00:00Z",
    payload: {
      uid: "custom-booking-1",
      eventTypeId: definition.eventTypeId,
      organizer: { id: 456 },
      metadata: metadata(definition.key),
      startTime: start,
      endTime: endAt(start, definition.durationMinutes),
      status: "ACCEPTED",
      attendees: [{ email: "PRIVATE@example.test" }],
      ...payloadOverrides,
    },
    ...bodyOverrides,
  };
}
function verify(body: unknown, linked = vi.fn(() => true)) {
  const raw = Buffer.from(JSON.stringify(body));
  const signature = createHmac("sha256", secret).update(raw).digest("hex");
  return {
    result: verifyStaffCallWebhook(raw, signature, linked),
    linked,
    raw,
    signature,
  };
}

beforeEach(() => {
  setConfig();
  vi.stubEnv("JLT_STAFF_CAL_WEBHOOK_SECRET", secret);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Live fetch prohibited");
    })
  );
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("authoritative, bounded, public per-host appointment catalogue", () => {
  it("projects only explicit public choices and exact configured durations, without mutating config", () => {
    expect(configuredSelfServiceHostIds()).toEqual([42, 99]);
    expect(configuredStaffCallAppointmentTypes(99)).toEqual(options());
    expect(configuredStaffCallAppointmentTypes(42)).toBeUndefined();
    expect(configuredStaffCallAppointmentTypes(100)).toBeUndefined();
    expect(configuredStaffCallAppointmentTypes(0)).toBeUndefined();
    expect(JSON.stringify(configuredStaffCallAppointmentTypes(99))).not.toMatch(
      /apiKey|eventTypeId|expectedCalUserId|cal_mock/
    );
    for (const definition of definitions) {
      expect(configuredStaffCallDuration(99, definition.key)).toBe(
        definition.durationMinutes
      );
    }
    expect(configuredStaffCallDuration(42, "support")).toBe(15);
    expect(configuredStaffCallDuration(42, "development")).toBe(30);
    expect(configuredStaffCallDuration(42, "accountability")).toBe(15);
    expect(configuredStaffCallDuration(42, "orbit_support")).toBe(30);
    for (const [hostId, key] of [
      [42, custom.key],
      [99, "accountability"],
      [99, "custom_unknown"],
      [100, custom.key],
      [0, custom.key],
      [99, "custom_BAD"],
    ] as const) {
      expect(configuredStaffCallDuration(hostId, key)).toBeUndefined();
    }
    const result = configuredStaffCallAppointmentTypes(99)!;
    result[0].label = "Changed only in local projection";
    result.pop();
    expect(configuredStaffCallAppointmentTypes(99)).toEqual(options());
  });

  it("keeps legacy 30-minute one-to-one distinct from support", () => {
    const config = registry();
    config["42"].oneToOne.durationMinutes = 30;
    vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", JSON.stringify(config));
    expect(configuredStaffCallDuration(42, "support")).toBeUndefined();
    expect(configuredStaffCallDuration(42, "development")).toBe(30);
    expect(configuredStaffCallAppointmentTypes(42)).toBeUndefined();
  });

  it.each([1, 480])(
    "accepts exact custom duration boundary %i",
    async minutes => {
      const definition = { ...custom, durationMinutes: minutes };
      setConfig({ appointmentTypes: [definition] });
      expect(configuredStaffCallDuration(99, custom.key)).toBe(minutes);
      const h = harness(undefined, { lengthInMinutes: minutes });
      expect(await h.provider.checkConnection(selected(), allow)).toMatchObject(
        { code: "READY" }
      );
      expect(h.fetch).toHaveBeenCalledTimes(2);
    }
  );

  const invalidCatalogues: unknown[] = [
    null,
    {},
    [],
    Array.from({ length: 13 }, (_, index) => ({
      ...custom,
      key: `custom_${index}`,
      eventTypeId: 100 + index,
    })),
    [custom, { ...custom, eventTypeId: 25 }],
    [custom, { ...custom, key: "custom_other" }],
    ...[
      "other",
      "custom_",
      "custom_UPPER",
      "custom_ space",
      `custom_${"a".repeat(41)}`,
      null,
    ].map(key => [{ ...custom, key }]),
    ...[0, 481, 1.5, "20", null].map(durationMinutes => [
      { ...custom, durationMinutes },
    ]),
    ...[0, -1, 1.5, "23", Number.MAX_SAFE_INTEGER + 1].map(eventTypeId => [
      { ...custom, eventTypeId },
    ]),
    ...["", "x".repeat(121), "bad\nlabel"].map(label => [{ ...custom, label }]),
    [{ ...custom, description: "x".repeat(401) }],
    [{ ...custom, apiKey: "cal_mock_SMUGGLED" }],
    ...["support", "accountability", "development", "orbit_support"].map(
      key => [{ ...custom, key, durationMinutes: 20 }]
    ),
  ];
  it.each(invalidCatalogues.map((value, index) => ({ value, index })))(
    "fails the whole registry closed for invalid catalogue $index",
    async ({ value }) => {
      setConfig({ appointmentTypes: value });
      const h = harness();
      expect(configuredSelfServiceHostIds()).toEqual([]);
      expect(configuredStaffCallAppointmentTypes(99)).toBeUndefined();
      expect(configuredStaffCallDuration(99, custom.key)).toBeUndefined();
      expect(await h.provider.checkConnection(selected(), allow)).toMatchObject(
        { code: "SETTINGS_INVALID" }
      );
      expect(await h.provider.getConnectionStatus(99)).toEqual({
        state: "UNCONNECTED",
        hostUserId: 99,
        oneToOne: { ready: false },
        group: { ready: false },
        busyTimes: "UNAVAILABLE",
      });
      expect(h.fetch).not.toHaveBeenCalled();
    }
  );

  it.each([
    "oneToOne",
    "development",
    "accountability",
    "orbitSupport",
    "group",
  ])(
    "counts retained legacy %s event IDs even when a catalogue is authoritative",
    async field => {
      setConfig({
        [field]: {
          eventTypeId: custom.eventTypeId,
          durationMinutes:
            field === "development" || field === "orbitSupport" ? 30 : 15,
          ...(field === "group" ? { capacity: 4 } : {}),
        },
      });
      const h = harness();
      expect(await h.provider.checkConnection(selected(), allow)).toMatchObject(
        { code: "SETTINGS_INVALID" }
      );
      expect(h.fetch).not.toHaveBeenCalled();
    }
  );

  it.each([11, 13, 14, 15])(
    "rejects catalogue event ID %i already used on another legacy host",
    eventTypeId => {
      setConfig({ appointmentTypes: [{ ...custom, eventTypeId }] });
      expect(configuredSelfServiceHostIds()).toEqual([]);
    }
  );

  it("rejects catalogue/group and catalogue/other-catalogue event ID reuse", () => {
    setConfig({ group: { eventTypeId: 23, durationMinutes: 45, capacity: 4 } });
    expect(configuredSelfServiceHostIds()).toEqual([]);
    vi.stubEnv(
      "JLT_STAFF_CAL_HOSTS_JSON",
      JSON.stringify({
        ...registry(),
        "100": {
          apiKey: "cal_mock_OTHER_CATALOGUE_1234",
          expectedCalUserId: 789,
          appointmentTypes: [{ ...custom, key: "custom_other" }],
        },
      })
    );
    expect(configuredSelfServiceHostIds()).toEqual([]);
  });

  it("does not use ignored legacy profiles, the first custom event, or another host as fallback", async () => {
    setConfig({
      oneToOne: { eventTypeId: 31, durationMinutes: 15 },
      accountability: { eventTypeId: 32, durationMinutes: 15 },
    });
    const h = harness();
    const unsupported: StaffCallTarget[] = [
      { hostUserId: 99, kind: "oneToOne" },
      { hostUserId: 99, kind: "oneToOne", appointmentType: "accountability" },
      { hostUserId: 99, kind: "oneToOne", appointmentType: "custom_unknown" },
      { hostUserId: 42, kind: "oneToOne", appointmentType: custom.key },
      { hostUserId: 100, kind: "oneToOne", appointmentType: custom.key },
    ];
    for (const input of unsupported) {
      const link = { ...input, ...identity, bookingUid: "custom-booking-1" };
      for (const result of [
        await h.provider.getBookableSlots({ ...input, start, end: rangeEnd }),
        await h.provider.createBooking({ ...link, start }, allow),
        await h.provider.getBooking(link),
        await h.provider.cancelBooking(link, "meeting", allow),
        await h.provider.rescheduleBooking(link, later, allow),
        await h.provider.reconcileOperation({ ...link, start, end: rangeEnd }),
      ])
        expect(result).toMatchObject({ code: "UNCONNECTED" });
    }
    expect(configuredStaffCallDuration(99, "accountability")).toBeUndefined();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(
      verify(
        lifecycle(custom, { eventTypeId: 31, metadata: metadata("support") })
      ).linked
    ).not.toHaveBeenCalled();
  });

  it.each([
    "custom_",
    "custom_BAD",
    "other",
    null,
    "custom_ space",
    `custom_${"a".repeat(41)}`,
  ])(
    "rejects malformed target key %s before resolver or network",
    async key => {
      const h = harness();
      const input = { ...selected(), appointmentType: key } as StaffCallLink;
      expect(
        await h.provider.createBooking({ ...input, start }, allow)
      ).toMatchObject({ code: "INVALID_INPUT" });
      expect(await h.provider.checkConnection(input, allow)).toMatchObject({
        code: "INVALID_REQUEST",
      });
      expect(h.resolveParticipant).not.toHaveBeenCalled();
      expect(h.fetch).not.toHaveBeenCalled();
    }
  );

  it("rejects typed group targets instead of treating them as custom one-to-one", async () => {
    const h = harness();
    const input = {
      ...selected(),
      kind: "group",
      invitedParticipantIds: [9],
      seatUid: "seat-1",
    } as StaffCallLink;
    expect(
      await h.provider.createBooking({ ...input, start }, allow)
    ).toMatchObject({ code: "INVALID_INPUT" });
    expect(h.resolveParticipant).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });
});

describe("catalogue-only readiness and shared exact verification", () => {
  it("checks every entry once, reuses the first result and projects no legacy or private fields", async () => {
    const h = harness();
    const status = await h.provider.getConnectionStatus(99);
    expect(status).toEqual({
      state: "READY",
      hostUserId: 99,
      oneToOne: { ready: true, durationMinutes: 15 },
      group: { ready: false },
      busyTimes: "UNAVAILABLE",
      appointmentTypes: Object.fromEntries(
        definitions.map(definition => [
          definition.key,
          { ready: true, durationMinutes: definition.durationMinutes },
        ])
      ),
    });
    expect(h.fetch).toHaveBeenCalledTimes(8);
    expect(h.timeline).toEqual(
      definitions.flatMap(definition => [
        "GET /v2/me",
        `GET /v2/event-types/${definition.eventTypeId}`,
      ])
    );
    expect(JSON.stringify(status)).not.toMatch(
      /apiKey|eventTypeId|expectedCalUserId|cal_mock/
    );
  });

  it("keeps an unready first catalogue entry unready without substituting another ready profile", async () => {
    const h = harness(undefined, id => (id === 21 ? { ownerId: 789 } : {}));
    expect(await h.provider.getConnectionStatus(99)).toMatchObject({
      state: "READY",
      oneToOne: { ready: false },
      appointmentTypes: {
        support: { ready: false },
        development: { ready: true },
        custom_discovery: { ready: true },
      },
    });
    expect(h.fetch).toHaveBeenCalledTimes(8);
  });

  const invalidEvents: [Record<string, unknown>, string][] = [
    [{ id: 999 }, "EVENT_NOT_FOUND"],
    [{ ownerId: 789 }, "EVENT_OWNER_MISMATCH"],
    [{ users: [{ id: 456 }, { id: 789 }] }, "EVENT_HOST_MISMATCH"],
    [{ users: [{ id: 789 }] }, "EVENT_HOST_MISMATCH"],
    [{ lengthInMinutes: 15 }, "EVENT_DURATION_MISMATCH"],
    [{ teamId: 1 }, "EVENT_MODE_UNSUPPORTED"],
    [{ schedulingType: "ROUND_ROBIN" }, "EVENT_MODE_UNSUPPORTED"],
    [{ isInstantEvent: true }, "EVENT_MODE_UNSUPPORTED"],
    [{ recurrence: {} }, "EVENT_MODE_UNSUPPORTED"],
    [
      { lengthInMinutesOptions: [20, 60] },
      "EVENT_DURATION_OPTIONS_UNSUPPORTED",
    ],
    [{ seatsPerTimeSlot: 2 }, "EVENT_SEATS_UNSUPPORTED"],
    [{ seats: { disabled: false } }, "EVENT_SEATS_UNSUPPORTED"],
  ];
  it.each(invalidEvents)(
    "rejects custom event mismatch %j consistently as %s",
    async (invalid, diagnostic) => {
      const h = harness(undefined, invalid);
      expect(await h.provider.checkConnection(selected(), allow)).toMatchObject(
        { code: diagnostic }
      );
      for (const result of [
        await h.provider.getBookableSlots({
          ...selected(),
          start,
          end: rangeEnd,
        }),
        await h.provider.createBooking({ ...selected(), start }, allow),
        await h.provider.getBooking(selected()),
        await h.provider.reconcileOperation({
          ...selected(),
          start,
          end: rangeEnd,
        }),
      ])
        expect(result).toMatchObject({ code: "UNCONNECTED" });
      expect(
        h.fetch.mock.calls.some(([, init]) => init?.method === "POST")
      ).toBe(false);
      expect(h.fetch).toHaveBeenCalledTimes(10);
    }
  );

  it("verifies the configured account before any selected event lookup", async () => {
    const h = harness(undefined, {}, { id: 789 });
    expect(await h.provider.checkConnection(selected(), allow)).toMatchObject({
      code: "CAL_ACCOUNT_MISMATCH",
    });
    expect(h.timeline).toEqual(["GET /v2/me"]);
  });

  it.each([1, 2, 3, 4, 5, 6])(
    "retains diagnostic authorization boundary %i for custom targets",
    async boundary => {
      const h = harness();
      const denial = new Error("Synthetic authorization revoked");
      let count = 0;
      const guard = vi.fn(async () => {
        if (++count === boundary) throw denial;
      });
      await expect(h.provider.checkConnection(selected(), guard)).rejects.toBe(
        denial
      );
      expect(guard).toHaveBeenCalledTimes(boundary);
      expect(h.fetch).toHaveBeenCalledTimes(
        boundary <= 2 ? 0 : boundary <= 4 ? 1 : 2
      );
    }
  );
});

describe.each(definitions)("exact catalogue lifecycle for $key", definition => {
  it("uses exact slots, authenticated booking identity and stable custom metadata", async () => {
    const h = harness((url, init) =>
      url.pathname === "/v2/slots"
        ? json({
            "2026-12-01": [
              { start, end: endAt(start, definition.durationMinutes) },
            ],
          })
        : json(booking(definition))
    );
    expect(
      await h.provider.getBookableSlots({
        ...selected(definition),
        start,
        end: rangeEnd,
      })
    ).toEqual({
      ok: true,
      value: [{ start, end: endAt(start, definition.durationMinutes) }],
    });
    expect(
      new URL(String(h.fetch.mock.calls.at(-1)![0])).searchParams.get(
        "eventTypeId"
      )
    ).toBe(String(definition.eventTypeId));
    const result = await h.provider.createBooking(
      { ...selected(definition), start, allowConflicts: true },
      allow
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        appointmentType: definition.key,
        eventTypeId: definition.eventTypeId,
        end: endAt(start, definition.durationMinutes),
      },
    });
    expect(h.resolveParticipant).toHaveBeenCalledWith(identity, 99);
    expect(JSON.parse(h.fetch.mock.calls.at(-1)![1]!.body as string)).toEqual({
      eventTypeId: definition.eventTypeId,
      start,
      attendee: { ...person, timeZone: "UTC", language: "en" },
      allowConflicts: true,
      metadata: metadata(definition.key),
      ...(definition.key === "support"
        ? { bookingFieldsResponses: { title: "Support call" } }
        : {}),
    });
    expect(JSON.stringify(result)).not.toMatch(
      /apiKey|PRIVATE|attendees|email/
    );
  });

  it("preserves the selected type through reads and exact-ID recovery without another POST", async () => {
    let saved = false;
    const h = harness((url, init) => {
      if (init.method === "POST") {
        saved = true;
        throw new Error("Synthetic lost response");
      }
      if (url.pathname === "/v2/bookings") {
        expect(url.searchParams.get("eventTypeId")).toBe(
          String(definition.eventTypeId)
        );
        return json(saved ? [booking(definition)] : [], {
          pagination: { hasMore: false, nextCursor: null },
        });
      }
      return json(booking(definition));
    });
    expect(
      await h.provider.createBooking({ ...selected(definition), start }, allow)
    ).toMatchObject({ code: "UNCERTAIN" });
    expect(
      await h.provider.reconcileOperation({
        ...selected(definition),
        start,
        end: rangeEnd,
      })
    ).toMatchObject({
      ok: true,
      value: {
        complete: true,
        bookings: [
          {
            appointmentType: definition.key,
            eventTypeId: definition.eventTypeId,
          },
        ],
      },
    });
    expect(await h.provider.getBooking(selected(definition))).toMatchObject({
      ok: true,
      value: { appointmentType: definition.key },
    });
    expect(
      h.fetch.mock.calls.filter(([, init]) => init?.method === "POST")
    ).toHaveLength(1);
  });

  it("cancels and reschedules only after exact preflight and final authorization", async () => {
    let mode = "read";
    const h = harness((url, init) => {
      if (init.method === "POST")
        mode = url.pathname.endsWith("/cancel") ? "cancel" : "move";
      return json(
        booking(
          definition,
          mode === "cancel"
            ? { status: "cancelled" }
            : mode === "move"
              ? {
                  uid: "replacement-custom-1",
                  rescheduledFromUid: "custom-booking-1",
                  start: later,
                  end: endAt(later, definition.durationMinutes),
                }
              : {}
        )
      );
    });
    const guard = vi.fn(async () => {
      h.timeline.push("guard");
    });
    expect(
      await h.provider.cancelBooking(selected(definition), "meeting", guard)
    ).toMatchObject({
      ok: true,
      value: { status: "cancelled", appointmentType: definition.key },
    });
    expect(h.timeline.slice(-2)).toEqual([
      "guard",
      "POST /v2/bookings/custom-booking-1/cancel",
    ]);
    mode = "read";
    expect(
      await h.provider.rescheduleBooking(selected(definition), later, guard)
    ).toMatchObject({
      ok: true,
      value: {
        appointmentType: definition.key,
        bookingUid: "replacement-custom-1",
        previousBookingUid: "custom-booking-1",
        end: endAt(later, definition.durationMinutes),
      },
    });
    expect(h.timeline.slice(-2)).toEqual([
      "guard",
      "POST /v2/bookings/custom-booking-1/reschedule",
    ]);
    expect(guard).toHaveBeenCalledTimes(2);
  });

  it("requires an exact key on signed lifecycle and never infers an untyped custom profile", () => {
    expect(verify(lifecycle(definition)).result).toMatchObject({
      ok: true,
      ignored: false,
      value: {
        appointmentType: definition.key,
        eventTypeId: definition.eventTypeId,
        identity,
        hostUserId: 99,
      },
    });
    for (const metadataOverride of [
      { ...metadata(definition.key), jltAppointmentType: undefined },
      metadata("custom_unknown"),
      metadata(definition.key === "support" ? "development" : "support"),
      metadata(definition.key, 42),
    ]) {
      const result = verify(
        lifecycle(definition, { metadata: metadataOverride })
      );
      expect(result.result).toMatchObject({ ok: true, ignored: true });
      expect(result.linked).not.toHaveBeenCalled();
    }
    expect(
      verify(
        lifecycle(
          definition,
          { status: "CANCELLED" },
          { triggerEvent: "BOOKING_CANCELLED" }
        )
      ).result
    ).toMatchObject({
      ignored: false,
      value: { appointmentType: definition.key },
    });
    expect(
      verify(
        lifecycle(
          definition,
          {
            uid: "replacement-custom-1",
            rescheduleUid: "custom-booking-1",
            rescheduleStartTime: start,
            rescheduleEndTime: endAt(start, definition.durationMinutes),
          },
          { triggerEvent: "BOOKING_RESCHEDULED" }
        )
      ).result
    ).toMatchObject({
      ignored: false,
      value: {
        appointmentType: definition.key,
        previousBookingUid: "custom-booking-1",
      },
    });
  });
});

describe("custom profile anti-smuggling and unchanged signature and write guards", () => {
  it.each([
    { hosts: [{ id: 123 }] },
    { eventType: { id: 24 }, eventTypeId: 24 },
    { metadata: { ...metadata(), jltAppointmentType: undefined } },
    { metadata: metadata("custom_strategy") },
    { metadata: metadata(custom.key, 42) },
    { duration: 60, end: endAt(start, 60) },
    { attendees: [{ ...person, email: "other@example.test" }] },
  ])(
    "does not accept mismatched authenticated create response %j",
    async overrides => {
      const h = harness(() => json(booking(custom, overrides)));
      expect(
        await h.provider.createBooking({ ...selected(), start }, allow)
      ).toMatchObject({ code: "UNCERTAIN", uncertain: true });
      expect(
        h.fetch.mock.calls.filter(([, init]) => init?.method === "POST")
      ).toHaveLength(1);
    }
  );

  it("does not trust another custom profile event ID even with relabelled metadata", async () => {
    const h = harness(() =>
      json(booking(definitions[3], { metadata: metadata() }))
    );
    for (const result of [
      await h.provider.getBooking(selected()),
      await h.provider.cancelBooking(selected(), "meeting", allow),
      await h.provider.rescheduleBooking(selected(), later, allow),
      await h.provider.reconcileOperation({
        ...selected(),
        start,
        end: rangeEnd,
      }),
    ])
      expect(result).toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
    expect(h.fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
      false
    );
  });

  it("rejects slots with a same-host but wrong custom duration", async () => {
    const h = harness(() =>
      json({ "2026-12-01": [{ start, end: endAt(start, 60) }] })
    );
    expect(
      await h.provider.getBookableSlots({ ...selected(), start, end: rangeEnd })
    ).toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
  });

  it.each(["create", "cancel", "reschedule"])(
    "retains mandatory final fresh authorization for custom %s",
    async action => {
      const h = harness(() => json(booking()));
      const denial = new Error("Synthetic fresh guard denial");
      const guard = vi.fn(async () => {
        h.timeline.push("guard");
        throw denial;
      });
      await expect(
        action === "create"
          ? h.provider.createBooking({ ...selected(), start }, guard)
          : action === "cancel"
            ? h.provider.cancelBooking(selected(), "meeting", guard)
            : h.provider.rescheduleBooking(selected(), later, guard)
      ).rejects.toBe(denial);
      expect(h.timeline.at(-1)).toBe("guard");
      expect(guard).toHaveBeenCalledTimes(1);
      expect(
        h.fetch.mock.calls.some(([, init]) => init?.method === "POST")
      ).toBe(false);
    }
  );

  it.each([
    { eventTypeId: 24 },
    { eventTypeId: 11 },
    { eventTypeId: 999 },
    { organizer: { id: 123 } },
    { metadata: metadata("custom_BAD") },
    { attendeeSeatId: "seat-1" },
    { seatsPerTimeSlot: 4 },
  ])(
    "ignores signed cross-profile or cross-host payload %j before linkage",
    payloadOverride => {
      const result = verify(lifecycle(custom, payloadOverride));
      expect(result.result).toMatchObject({ ok: true, ignored: true });
      expect(result.linked).not.toHaveBeenCalled();
    }
  );

  it("retains raw-body HMAC and exact duration checks for custom lifecycle", () => {
    const signed = verify(lifecycle());
    const linked = vi.fn(() => true);
    expect(verifyStaffCallWebhook(signed.raw, "0".repeat(64), linked)).toEqual({
      ok: false,
      code: "INVALID_SIGNATURE",
    });
    expect(
      verifyStaffCallWebhook(
        Buffer.concat([signed.raw, Buffer.from(" ")]),
        signed.signature,
        linked
      )
    ).toEqual({ ok: false, code: "INVALID_SIGNATURE" });
    expect(linked).not.toHaveBeenCalled();
    const mismatch = verify(lifecycle(custom, { endTime: endAt(start, 60) }));
    expect(mismatch.result).toEqual({ ok: false, code: "INVALID_BODY" });
    expect(mismatch.linked).not.toHaveBeenCalled();
  });
});
