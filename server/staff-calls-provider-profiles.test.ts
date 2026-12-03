import { createHmac } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STAFF_CAL_API_VERSIONS,
  StaffCallsProvider,
  configuredSelfServiceHostIds,
  verifyStaffCallWebhook,
  type StaffCallAppointmentType,
  type StaffCallIdentity,
  type StaffCallLink,
  type StaffCallWriteGuard,
} from "./staff-calls-provider";

const start = "2026-12-01T10:00:00.000Z";
const laterStart = "2026-12-02T10:00:00.000Z";
const rangeEnd = "2026-12-03T10:00:00.000Z";
const person = { name: "Exact Agent", email: "agent@example.test" };
const identity: StaffCallIdentity = {
  callId: 7,
  participantId: 9,
  operationId: "profile-operation-1",
};
const allowWrite: StaffCallWriteGuard = async () => {};
const target = { hostUserId: 42, kind: "oneToOne" as const };
const profileTypes = [
  "support",
  "development",
  "accountability",
  "orbit_support",
] as const;
const addedProfiles = [
  { type: "accountability", field: "accountability", id: 14, minutes: 15 },
  { type: "orbit_support", field: "orbitSupport", id: 15, minutes: 30 },
] as const;
const profileEvents: Record<
  StaffCallAppointmentType,
  { eventTypeId: number; durationMinutes: 15 | 30 }
> = {
  support: { eventTypeId: 11, durationMinutes: 15 },
  development: { eventTypeId: 13, durationMinutes: 30 },
  accountability: { eventTypeId: 14, durationMinutes: 15 },
  orbit_support: { eventTypeId: 15, durationMinutes: 30 },
};
const eventId = (type?: StaffCallAppointmentType) =>
  profileEvents[type ?? "support"].eventTypeId;
const duration = (type?: StaffCallAppointmentType) =>
  profileEvents[type ?? "support"].durationMinutes;
const ends = (time: string, minutes: number) =>
  new Date(Date.parse(time) + minutes * 60_000).toISOString();

/** Mock-only configuration example: each actual host and event is explicitly configured. */
function config(overrides: Record<string, unknown> = {}) {
  return {
    "42": {
      apiKey: "cal_mock_HOST_KEY_1234",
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
function meta(type?: StaffCallAppointmentType) {
  return {
    jltNamespace: "jlt-staff-calls",
    jltHostUserId: "42",
    jltCallId: "7",
    jltParticipantId: "9",
    jltOperationId: identity.operationId,
    ...(type ? { jltAppointmentType: type } : {}),
  };
}
function event(id: number, overrides = {}) {
  return {
    id,
    ownerId: 123,
    users: [{ id: 123 }],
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
    ...overrides,
  };
}
function booking(type?: StaffCallAppointmentType, overrides = {}) {
  return {
    id: 1001,
    uid: "profile-booking-1",
    eventType: { id: eventId(type) },
    eventTypeId: eventId(type),
    hosts: [{ id: 123 }],
    status: "accepted",
    start,
    end: ends(start, duration(type)),
    duration: duration(type),
    metadata: meta(type),
    attendees: [person],
    location: "https://meet.example.test/private",
    title: "Private title",
    ...overrides,
  };
}
function link(type?: StaffCallAppointmentType): StaffCallLink {
  return {
    ...target,
    ...identity,
    bookingUid: "profile-booking-1",
    ...(type ? { appointmentType: type } : {}),
  };
}
function json(data: unknown, extra = {}) {
  return new Response(JSON.stringify({ status: "success", data, ...extra }), {
    headers: { "content-type": "application/json" },
  });
}
function mockProvider(
  handle: (
    url: URL,
    init: RequestInit
  ) => Response | Promise<Response> = () => {
    throw new Error("Unexpected mock provider route");
  },
  eventOverrides: (id: number) => Record<string, unknown> = () => ({})
) {
  const timeline: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.cal.com")
      throw new Error("No live fetch is permitted");
    timeline.push(`${init!.method} ${url.pathname}`);
    if (url.pathname === "/v2/me") return json({ id: 123 });
    if (url.pathname.startsWith("/v2/event-types/")) {
      const id = Number(url.pathname.split("/").at(-1));
      return json(event(id, eventOverrides(id)));
    }
    return handle(url, init!);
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
  type?: StaffCallAppointmentType,
  payloadOverrides = {},
  bodyOverrides = {}
) {
  return {
    triggerEvent: "BOOKING_CREATED",
    createdAt: "2026-12-01T09:00:00Z",
    payload: {
      uid: "profile-booking-1",
      eventTypeId: eventId(type),
      organizer: { id: 123 },
      metadata: meta(type),
      startTime: start,
      endTime: ends(start, duration(type)),
      status: "ACCEPTED",
      attendees: [{ email: "PRIVATE@example.test" }],
      title: "PRIVATE",
      ...payloadOverrides,
    },
    ...bodyOverrides,
  };
}
function verify(body: unknown, linked = vi.fn(() => true)) {
  const raw = Buffer.from(JSON.stringify(body));
  const signature = createHmac(
    "sha256",
    process.env.JLT_STAFF_CAL_WEBHOOK_SECRET!
  )
    .update(raw)
    .digest("hex");
  return { result: verifyStaffCallWebhook(raw, signature, linked), linked };
}

beforeEach(() => {
  setConfig();
  vi.stubEnv(
    "JLT_STAFF_CAL_WEBHOOK_SECRET",
    "mock-profile-secret-at-least-32-characters"
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Live network prohibited in provider profile tests");
    })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("strict per-host profile configuration and self-service allowlist", () => {
  it("returns only explicitly opted-in numeric hosts without making any request", () => {
    const other = config({
      apiKey: "cal_mock_OTHER_KEY_1234",
      expectedCalUserId: 456,
      oneToOne: { eventTypeId: 21, durationMinutes: 30 },
      development: undefined,
      accountability: undefined,
      orbitSupport: undefined,
      group: undefined,
      selfServiceEnabled: false,
    })["42"];
    vi.stubEnv(
      "JLT_STAFF_CAL_HOSTS_JSON",
      JSON.stringify({ ...config(), "99": other })
    );
    expect(configuredSelfServiceHostIds()).toEqual([42]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    setConfig({ selfServiceEnabled: undefined });
    expect(configuredSelfServiceHostIds()).toEqual([]);
    setConfig({ selfServiceEnabled: false });
    expect(configuredSelfServiceHostIds()).toEqual([]);
    delete process.env.JLT_STAFF_CAL_HOSTS_JSON;
    expect(configuredSelfServiceHostIds()).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each([
    { selfServiceEnabled: "true" },
    { selfServiceEnabled: 1 },
    { selfServiceEnabled: null },
    { development: null },
    { development: { eventTypeId: 13, durationMinutes: 15 } },
    { development: { eventTypeId: 13, durationMinutes: "30" } },
    { development: { eventTypeId: 13, durationMinutes: 30, capacity: 2 } },
    {
      development: {
        eventTypeId: 13,
        durationMinutes: 30,
        url: "https://bad.test",
      },
    },
    { development: { eventTypeId: 11, durationMinutes: 30 } },
    { development: { eventTypeId: 12, durationMinutes: 30 } },
    { oneToOne: undefined },
    { support: { eventTypeId: 14, durationMinutes: 15 } },
    { orbit_support: { eventTypeId: 15, durationMinutes: 30 } },
    ...addedProfiles.flatMap(({ field, id, minutes }) =>
      [
        null,
        {},
        { eventTypeId: 0, durationMinutes: minutes },
        { eventTypeId: String(id), durationMinutes: minutes },
        { eventTypeId: id, durationMinutes: minutes === 15 ? 30 : 15 },
        { eventTypeId: id, durationMinutes: String(minutes) },
        { eventTypeId: id, durationMinutes: minutes, capacity: 2 },
        {
          eventTypeId: id,
          durationMinutes: minutes,
          seatedWritesEnabled: true,
        },
        { eventTypeId: id, durationMinutes: minutes, url: "https://bad.test" },
        ...[11, 12, 13, 14, 15]
          .filter(other => other !== id)
          .map(eventTypeId => ({ eventTypeId, durationMinutes: minutes })),
      ].map(value => ({ [field]: value }))
    ),
  ])(
    "fails the whole strict config closed before provider requests: %j",
    async invalid => {
      setConfig(invalid);
      const { provider, fetch } = mockProvider();
      expect(configuredSelfServiceHostIds()).toEqual([]);
      expect(await provider.getConnectionStatus(42)).toEqual({
        state: "UNCONNECTED",
        hostUserId: 42,
        oneToOne: { ready: false },
        group: { ready: false },
        busyTimes: "UNAVAILABLE",
      });
      expect(
        await provider.getBookableSlots({
          ...target,
          appointmentType: "development",
          start,
          end: rangeEnd,
        })
      ).toMatchObject({ code: "UNCONNECTED" });
      expect(fetch).not.toHaveBeenCalled();
      for (const { type } of addedProfiles) {
        const { result, linked } = verify(lifecycle(type));
        expect(result).toMatchObject({ ok: true, ignored: true });
        expect(linked).not.toHaveBeenCalled();
      }
    }
  );

  it("rejects profile event-ID reuse across hosts", () => {
    const other = config({
      apiKey: "cal_mock_OTHER_KEY_1234",
      expectedCalUserId: 456,
      oneToOne: { eventTypeId: 21, durationMinutes: 15 },
      development: { eventTypeId: 13, durationMinutes: 30 },
      accountability: undefined,
      orbitSupport: undefined,
      group: undefined,
    })["42"];
    vi.stubEnv(
      "JLT_STAFF_CAL_HOSTS_JSON",
      JSON.stringify({ ...config(), "99": other })
    );
    expect(configuredSelfServiceHostIds()).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each(
    addedProfiles.flatMap(profile =>
      [
        "oneToOne",
        "development",
        "accountability",
        "orbitSupport",
        "group",
      ].map(otherField => ({ ...profile, otherField }))
    )
  )(
    "rejects $field event-ID reuse by another host's $otherField",
    ({ id, otherField }) => {
      const other = config({
        apiKey: "cal_mock_OTHER_KEY_1234",
        expectedCalUserId: 456,
        oneToOne: { eventTypeId: 21, durationMinutes: 15 },
        development: { eventTypeId: 23, durationMinutes: 30 },
        accountability: { eventTypeId: 24, durationMinutes: 15 },
        orbitSupport: { eventTypeId: 25, durationMinutes: 30 },
        group: {
          eventTypeId: 22,
          durationMinutes: 45,
          capacity: 4,
          seatedWritesEnabled: true,
        },
      })["42"];
      const field = otherField as
        | "oneToOne"
        | "development"
        | "accountability"
        | "orbitSupport"
        | "group";
      other[field].eventTypeId = id;
      vi.stubEnv(
        "JLT_STAFF_CAL_HOSTS_JSON",
        JSON.stringify({ ...config(), "99": other })
      );
      expect(configuredSelfServiceHostIds()).toEqual([]);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  );

  it("projects optional profile readiness without exposing config, secrets or URLs", async () => {
    const { provider } = mockProvider();
    expect(await provider.getConnectionStatus(42)).toEqual({
      state: "READY",
      hostUserId: 42,
      oneToOne: { ready: true, durationMinutes: 15 },
      support: { ready: true, durationMinutes: 15 },
      development: { ready: true, durationMinutes: 30 },
      accountability: { ready: true, durationMinutes: 15 },
      orbit_support: { ready: true, durationMinutes: 30 },
      group: { ready: true, durationMinutes: 45, capacity: 4 },
      busyTimes: "UNAVAILABLE",
    });
    expect(JSON.stringify(await provider.getConnectionStatus(42))).not.toMatch(
      /cal_|eventTypeId|apiKey|http|PRIVATE|selfServiceEnabled/
    );
  });

  it("never advertises legacy 30-minute one-to-one as support or substitutes it for development", async () => {
    setConfig({
      oneToOne: { eventTypeId: 11, durationMinutes: 30 },
      development: undefined,
      accountability: undefined,
      orbitSupport: undefined,
      group: undefined,
    });
    const { provider, fetch } = mockProvider(
      () => json(booking(undefined, { duration: 30, end: ends(start, 30) })),
      () => ({ lengthInMinutes: 30 })
    );
    expect(await provider.getConnectionStatus(42)).toEqual({
      state: "READY",
      hostUserId: 42,
      oneToOne: { ready: true, durationMinutes: 30 },
      group: { ready: false },
      busyTimes: "UNAVAILABLE",
    });
    fetch.mockClear();
    for (const appointmentType of profileTypes) {
      expect(
        await provider.getBookableSlots({
          ...target,
          appointmentType,
          start,
          end: rangeEnd,
        })
      ).toMatchObject({ code: "UNCONNECTED" });
      expect(
        await provider.createBooking(
          { ...link(appointmentType), start },
          allowWrite
        )
      ).toMatchObject({ code: "UNCONNECTED" });
    }
    expect(fetch).not.toHaveBeenCalled();
    const legacy = await provider.getBooking(link());
    expect(legacy).toMatchObject({
      ok: true,
      value: { eventTypeId: 11, end: ends(start, 30) },
    });
    if (legacy.ok) expect(legacy.value).not.toHaveProperty("appointmentType");
  });

  it.each(profileTypes)(
    "requires exact owner and duration for the %s event",
    async type => {
      for (const invalid of [
        { ownerId: 999 },
        { users: [{ id: 999 }] },
        { lengthInMinutes: 45 },
        { seatsPerTimeSlot: 2 },
      ]) {
        const { provider, fetch } = mockProvider(undefined, id =>
          id === eventId(type) ? invalid : {}
        );
        expect(
          await provider.getBookableSlots({
            ...target,
            appointmentType: type,
            start,
            end: rangeEnd,
          })
        ).toMatchObject({ code: "UNCONNECTED" });
        expect(
          fetch.mock.calls.some(([, init]) => init?.method === "POST")
        ).toBe(false);
      }
    }
  );

  it("keeps development unready when ownership verification fails, without falling back to support", async () => {
    const { provider } = mockProvider(undefined, id =>
      id === 13 ? { ownerId: 999 } : {}
    );
    expect(await provider.getConnectionStatus(42)).toMatchObject({
      support: { ready: true, durationMinutes: 15 },
      development: { ready: false },
    });
  });

  it.each(addedProfiles)(
    "keeps $type unready without substituting a same-duration event",
    async ({ type, id }) => {
      const { provider } = mockProvider(undefined, eventTypeId =>
        eventTypeId === id ? { ownerId: 999 } : {}
      );
      expect(await provider.getConnectionStatus(42)).toMatchObject({
        state: "READY",
        support: { ready: true, durationMinutes: 15 },
        development: { ready: true, durationMinutes: 30 },
        [type]: { ready: false },
      });
    }
  );

  it.each(addedProfiles)(
    "requires optional $field throughout all $type operations without fallback",
    async ({ type, field }) => {
      setConfig({ [field]: undefined });
      const { provider, fetch } = mockProvider();
      const status = await provider.getConnectionStatus(42);
      expect(status).not.toHaveProperty(type);
      fetch.mockClear();
      const selected = link(type);
      for (const result of [
        await provider.getBookableSlots({ ...selected, start, end: rangeEnd }),
        await provider.createBooking({ ...selected, start }, allowWrite),
        await provider.getBooking(selected),
        await provider.cancelBooking(selected, "meeting", allowWrite),
        await provider.rescheduleBooking(selected, laterStart, allowWrite),
        await provider.reconcileOperation({
          ...selected,
          start,
          end: rangeEnd,
        }),
      ])
        expect(result).toMatchObject({ code: "UNCONNECTED" });
      expect(fetch).not.toHaveBeenCalled();
      const { result, linked } = verify(lifecycle(type));
      expect(result).toMatchObject({ ok: true, ignored: true });
      expect(linked).not.toHaveBeenCalled();
    }
  );
});

describe.each(profileTypes)("exact %s profile lifecycle and recovery", type => {
  it("requests slots for only the selected event and exact fixed duration", async () => {
    const end = ends(start, duration(type));
    const { provider, fetch } = mockProvider(() =>
      json({ "2026-12-01": [{ start, end }] })
    );
    expect(
      await provider.getBookableSlots({
        ...target,
        appointmentType: type,
        start,
        end: rangeEnd,
      })
    ).toEqual({
      ok: true,
      value: [{ start, end }],
    });
    const [url, init] = fetch.mock.calls.at(-1)!;
    expect(new URL(String(url)).searchParams.get("eventTypeId")).toBe(
      String(eventId(type))
    );
    expect(init?.headers).toMatchObject({
      "cal-api-version": STAFF_CAL_API_VERSIONS.slots,
    });
  });

  it("rejects slots using the other profile's duration", async () => {
    const { provider } = mockProvider(() =>
      json({
        "2026-12-01": [
          { start, end: ends(start, duration(type) === 15 ? 30 : 15) },
        ],
      })
    );
    expect(
      await provider.getBookableSlots({
        ...target,
        appointmentType: type,
        start,
        end: rangeEnd,
      })
    ).toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
  });

  it("creates with exact profile metadata, actual IDs and resolver-only identity", async () => {
    const { provider, fetch, resolveParticipant } = mockProvider(() =>
      json(booking(type))
    );
    const result = await provider.createBooking(
      {
        ...link(type),
        start,
        name: "Wrong",
        email: "wrong@example.test",
      } as never,
      allowWrite
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        appointmentType: type,
        eventTypeId: eventId(type),
        end: ends(start, duration(type)),
      },
    });
    expect(resolveParticipant).toHaveBeenCalledWith(identity, 42);
    expect(JSON.parse(fetch.mock.calls.at(-1)![1]!.body as string)).toEqual({
      eventTypeId: eventId(type),
      start,
      attendee: { ...person, timeZone: "UTC", language: "en" },
      ...(type === "support"
        ? { bookingFieldsResponses: { title: "Support call" } }
        : {}),
      metadata: meta(type),
    });
    expect(JSON.stringify(result)).not.toMatch(
      /email|Private|attendees|apiKey/
    );
  });

  it.each([
    undefined,
    "wrong",
    ...profileTypes.filter(otherType => otherType !== type),
  ])(
    "does not trust missing/wrong profile metadata on a successful write: %s",
    async changed => {
      const { provider, fetch } = mockProvider(() =>
        json(
          booking(type, {
            metadata: { ...meta(type), jltAppointmentType: changed },
          })
        )
      );
      expect(
        await provider.createBooking({ ...link(type), start }, allowWrite)
      ).toMatchObject({ code: "UNCERTAIN", uncertain: true });
      expect(
        fetch.mock.calls.filter(([, init]) => init?.method === "POST")
      ).toHaveLength(1);
    }
  );

  it("reads and reconciles the explicit profile without losing it", async () => {
    const { provider, fetch } = mockProvider(url =>
      url.pathname === "/v2/bookings"
        ? json([booking(type)], {
            pagination: { hasMore: false, nextCursor: null },
          })
        : json(booking(type))
    );
    expect(await provider.getBooking(link(type))).toMatchObject({
      ok: true,
      value: { appointmentType: type },
    });
    expect(
      await provider.reconcileOperation({ ...link(type), start, end: rangeEnd })
    ).toMatchObject({
      ok: true,
      value: { complete: true, bookings: [{ appointmentType: type }] },
    });
    const [url, init] = fetch.mock.calls.at(-1)!;
    expect(new URL(String(url)).searchParams.get("eventTypeId")).toBe(
      String(eventId(type))
    );
    expect(init?.headers).toMatchObject({
      "cal-api-version": STAFF_CAL_API_VERSIONS.list,
    });
  });

  it("recovers an uncertain mock POST using only the original explicit event and metadata", async () => {
    let saved = false;
    const { provider, fetch } = mockProvider((url, init) => {
      if (init.method === "POST") {
        saved = true;
        throw new Error("Mock transport lost the successful write response");
      }
      expect(url.pathname).toBe("/v2/bookings");
      expect(url.searchParams.get("eventTypeId")).toBe(String(eventId(type)));
      return json(saved ? [booking(type)] : [], {
        pagination: { hasMore: false, nextCursor: null },
      });
    });
    const original = Object.freeze({ ...link(type), start, end: rangeEnd });
    expect(await provider.createBooking(original, allowWrite)).toMatchObject({
      code: "UNCERTAIN",
      uncertain: true,
    });
    expect(await provider.reconcileOperation(original)).toMatchObject({
      ok: true,
      value: {
        complete: true,
        bookings: [
          {
            appointmentType: type,
            eventTypeId: eventId(type),
            bookingUid: "profile-booking-1",
            end: ends(start, duration(type)),
          },
        ],
      },
    });
    const writes = fetch.mock.calls.filter(
      ([, init]) => init?.method === "POST"
    );
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0][1]!.body as string)).toMatchObject({
      eventTypeId: eventId(type),
      metadata: { jltAppointmentType: type },
    });
  });

  it.each(profileTypes.filter(otherType => otherType !== type))(
    "rejects %s event IDs even when profile metadata is relabelled",
    async otherType => {
      const { provider, fetch } = mockProvider(() =>
        json(booking(otherType, { metadata: meta(type) }))
      );
      expect(await provider.getBooking(link(type))).toMatchObject({
        code: "INVALID_PROVIDER_RESPONSE",
      });
      expect(
        await provider.rescheduleBooking(link(type), laterStart, allowWrite)
      ).toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
      expect(
        await provider.cancelBooking(link(type), "meeting", allowWrite)
      ).toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
      expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
        false
      );
    }
  );

  it("does not read or cancel a booking belonging to the other event profile", async () => {
    const otherType = type === "support" ? "development" : "support";
    const { provider, fetch } = mockProvider(() => json(booking(otherType)));
    expect(await provider.getBooking(link(type))).toMatchObject({
      code: "INVALID_PROVIDER_RESPONSE",
    });
    expect(
      await provider.cancelBooking(link(type), "meeting", allowWrite)
    ).toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
    expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
      false
    );
  });

  it("preserves profile on cancellation and actual replacement reschedule IDs", async () => {
    let cancelled = false;
    const cancellation = mockProvider((_url, init) => {
      if (init.method === "POST") cancelled = true;
      return json(
        booking(type, { status: cancelled ? "cancelled" : "accepted" })
      );
    });
    expect(
      await cancellation.provider.cancelBooking(
        link(type),
        "meeting",
        allowWrite
      )
    ).toMatchObject({
      ok: true,
      value: { appointmentType: type, status: "cancelled" },
    });
    let moved = false;
    const reschedule = mockProvider((_url, init) => {
      if (init.method === "POST") moved = true;
      return json(
        booking(
          type,
          moved
            ? {
                uid: "actual-replacement-1",
                rescheduledFromUid: "profile-booking-1",
                start: laterStart,
                end: ends(laterStart, duration(type)),
              }
            : {}
        )
      );
    });
    expect(
      await reschedule.provider.rescheduleBooking(
        link(type),
        laterStart,
        allowWrite
      )
    ).toMatchObject({
      ok: true,
      value: {
        appointmentType: type,
        bookingUid: "actual-replacement-1",
        previousBookingUid: "profile-booking-1",
        end: ends(laterStart, duration(type)),
      },
    });
  });

  it.each(["create", "cancel", "reschedule"] as const)(
    "retains the final fresh authorization guard for %s",
    async action => {
      const h = mockProvider(() => json(booking(type)));
      const denial = new TRPCError({ code: "FORBIDDEN" });
      const guard = vi.fn<StaffCallWriteGuard>(async () => {
        h.timeline.push("guard");
        throw denial;
      });
      const result =
        action === "create"
          ? h.provider.createBooking({ ...link(type), start }, guard)
          : action === "cancel"
            ? h.provider.cancelBooking(link(type), "meeting", guard)
            : h.provider.rescheduleBooking(link(type), laterStart, guard);
      await expect(result).rejects.toBe(denial);
      expect(guard).toHaveBeenCalledTimes(1);
      expect(h.timeline.at(-1)).toBe("guard");
      expect(
        h.fetch.mock.calls.some(([, init]) => init?.method === "POST")
      ).toBe(false);
    }
  );

  it("passes verified optional appointmentType to lifecycle service linkage only", () => {
    const { result, linked } = verify(lifecycle(type));
    expect(result).toMatchObject({
      ok: true,
      ignored: false,
      value: {
        appointmentType: type,
        eventTypeId: eventId(type),
        identity,
        hostUserId: 42,
      },
    });
    expect(linked).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentType: type })
    );
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|email|attendees/);
  });

  it("retains explicit profile on signed reschedule and cancellation lifecycle", () => {
    expect(
      verify(
        lifecycle(
          type,
          {
            uid: "actual-replacement-1",
            rescheduleUid: "profile-booking-1",
            rescheduleStartTime: start,
            rescheduleEndTime: ends(start, duration(type)),
          },
          { triggerEvent: "BOOKING_RESCHEDULED" }
        )
      ).result
    ).toMatchObject({
      ignored: false,
      value: { appointmentType: type, previousBookingUid: "profile-booking-1" },
    });
    expect(
      verify(
        lifecycle(
          type,
          { status: "CANCELLED" },
          { triggerEvent: "BOOKING_CANCELLED" }
        )
      ).result
    ).toMatchObject({
      ignored: false,
      value: { appointmentType: type, event: "BOOKING_CANCELLED" },
    });
  });

  it.each(profileTypes.filter(otherType => otherType !== type))(
    "ignores signed lifecycle for %s event IDs or metadata without fallback",
    otherType => {
      for (const body of [
        lifecycle(type, { eventTypeId: eventId(otherType) }),
        lifecycle(type, { metadata: meta(otherType) }),
        ...(type === "support" ? [] : [lifecycle(type, { metadata: meta() })]),
      ]) {
        const { result, linked } = verify(body);
        expect(result).toMatchObject({ ok: true, ignored: true });
        expect(linked).not.toHaveBeenCalled();
      }
    }
  );
});

describe("invalid profile combinations and exact webhook mapping", () => {
  it.each([
    { kind: "group", appointmentType: "support" },
    { kind: "group", appointmentType: "development" },
    { kind: "group", appointmentType: "accountability" },
    { kind: "group", appointmentType: "orbit_support" },
    { kind: "oneToOne", appointmentType: "coaching" },
    { kind: "oneToOne", appointmentType: null },
  ])(
    "rejects invalid targets before all provider calls and identity resolution: %j",
    async invalid => {
      const { provider, fetch, resolveParticipant } = mockProvider();
      const bad = { ...link(), ...invalid } as StaffCallLink;
      for (const result of [
        await provider.getBookableSlots({ ...bad, start, end: rangeEnd }),
        await provider.createBooking({ ...bad, start }, allowWrite),
        await provider.getBooking(bad),
        await provider.cancelBooking(bad, "meeting", allowWrite),
        await provider.rescheduleBooking(bad, laterStart, allowWrite),
        await provider.reconcileOperation({ ...bad, start, end: rangeEnd }),
      ])
        expect(result).toMatchObject({ code: "INVALID_INPUT" });
      expect(fetch).not.toHaveBeenCalled();
      expect(resolveParticipant).not.toHaveBeenCalled();
    }
  );

  it.each([
    lifecycle("support", { eventTypeId: 13 }),
    lifecycle("development", { eventTypeId: 11 }),
    lifecycle("development", { eventTypeId: 999 }),
    lifecycle("support", {
      metadata: { ...meta("support"), jltAppointmentType: "coaching" },
    }),
    lifecycle("support", {
      eventTypeId: 12,
      attendeeSeatId: "seat-1",
      seatsPerTimeSlot: 4,
    }),
    lifecycle("development", { metadata: meta() }),
  ])(
    "never falls back to another profile for signed mismatched payload %#",
    body => {
      const { result, linked } = verify(body);
      expect(result).toMatchObject({ ok: true, ignored: true });
      expect(linked).not.toHaveBeenCalled();
    }
  );

  it("does not silently infer a profile for legacy one-to-one lifecycle", () => {
    const { result } = verify(lifecycle());
    expect(result).toMatchObject({ ok: true, ignored: false });
    if (result.ok && !result.ignored)
      expect(result.value).not.toHaveProperty("appointmentType");
  });

  it("does not accept support metadata on an old 30-minute event", () => {
    setConfig({ oneToOne: { eventTypeId: 11, durationMinutes: 30 } });
    const { result, linked } = verify(
      lifecycle("support", { endTime: ends(start, 30) })
    );
    expect(result).toMatchObject({ ok: true, ignored: true });
    expect(linked).not.toHaveBeenCalled();
  });

  it("rejects fixed-duration webhook mismatches before service linkage", () => {
    const { result, linked } = verify(
      lifecycle("support", { endTime: ends(start, 30) })
    );
    expect(result).toMatchObject({ ok: false, code: "INVALID_BODY" });
    expect(linked).not.toHaveBeenCalled();
  });
});
