import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STAFF_CAL_API_VERSIONS,
  StaffCallsProvider,
  type StaffCallLink,
  type StaffCallWriteGuard,
} from "./staff-calls-provider";

const start = "2026-12-04T14:30:00.000Z";
const end = "2026-12-04T15:00:00.000Z";
const laterStart = "2026-12-05T14:30:00.000Z";
const laterEnd = "2026-12-05T15:00:00.000Z";
const rangeEnd = "2026-12-06T14:30:00.000Z";
const person = { name: "Mock Participant", email: "participant@example.test" };
const allowWrite: StaffCallWriteGuard = async () => {};
const locationUrl = "https://meeting.example.test/location";
const legacyUrl = "https://meeting.example.test/legacy";
const videoUrl = "https://meeting.example.test/video?token=mock";
const link: StaffCallLink = {
  hostUserId: 42,
  kind: "oneToOne",
  appointmentType: "development",
  callId: 7,
  participantId: 9,
  operationId: "mock-meeting-link-operation",
  bookingUid: "mock-booking-1",
};
const groupLink: StaffCallLink = {
  ...link,
  kind: "group",
  appointmentType: undefined,
  invitedParticipantIds: [9, 10],
  knownSeats: [{ participantId: 9, seatUid: "mock-seat-1" }],
  seatUid: "mock-seat-1",
};
function metadata(group = false, overrides = {}) {
  return {
    jltNamespace: "jlt-staff-calls",
    jltHostUserId: "42",
    jltCallId: "7",
    jltParticipantId: "9",
    jltOperationId: link.operationId,
    ...(group ? {} : { jltAppointmentType: "development" }),
    ...overrides,
  };
}
function booking(group = false, overrides = {}) {
  return {
    id: 1001,
    uid: link.bookingUid,
    eventType: { id: group ? 12 : 13 },
    eventTypeId: group ? 12 : 13,
    hosts: [{ id: 123 }],
    status: "accepted",
    start,
    end,
    duration: 30,
    metadata: metadata(group, { videoCallUrl: videoUrl }),
    attendees: [
      {
        ...person,
        ...(group
          ? {
              seatUid: groupLink.seatUid,
              metadata: metadata(true),
              confirmationStatus: "accepted",
            }
          : {}),
      },
    ],
    ...(group ? { seatUid: groupLink.seatUid } : {}),
    location: "integrations:daily",
    ...overrides,
  };
}
function json(data: unknown, extra = {}) {
  return new Response(JSON.stringify({ status: "success", data, ...extra }), {
    headers: { "content-type": "application/json" },
  });
}
function mockProvider(
  group = false,
  overrides: Record<string, unknown> = {},
  options: {
    postOverrides?: Record<string, unknown>;
    eventOverrides?: Record<string, unknown>;
    meId?: number;
    listRows?: unknown[];
  } = {}
) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.cal.com")
      throw new Error("Only mock Cal routes are permitted");
    if (url.pathname === "/v2/me") return json({ id: options.meId ?? 123 });
    if (url.pathname === `/v2/event-types/${group ? 12 : 13}`)
      return json({
        id: group ? 12 : 13,
        ownerId: 123,
        users: [{ id: 123 }],
        lengthInMinutes: 30,
        isInstantEvent: false,
        recurrence: null,
        seatsPerTimeSlot: group ? 4 : null,
        seats: group
          ? {
              seatsPerTimeSlot: 4,
              showAttendeeInfo: false,
              showAvailabilityCount: true,
            }
          : null,
        ...options.eventOverrides,
      });
    if (url.pathname === "/v2/bookings" && init?.method === "GET")
      return json(options.listRows ?? [booking(group, overrides)], {
        pagination: { hasMore: false, nextCursor: null },
      });
    if (url.pathname === `/v2/bookings/${link.bookingUid}/reschedule`)
      return json(
        booking(group, {
          ...overrides,
          uid: "mock-replacement-1",
          rescheduledFromUid: link.bookingUid,
          start: laterStart,
          end: laterEnd,
          ...options.postOverrides,
        })
      );
    if (
      url.pathname === "/v2/bookings" ||
      url.pathname === `/v2/bookings/${link.bookingUid}` ||
      url.pathname === `/v2/bookings/by-seat/${groupLink.seatUid}`
    )
      return json(booking(group, overrides));
    throw new Error("Unexpected mock Cal route");
  });
  return {
    provider: new StaffCallsProvider({
      fetch,
      resolveParticipant: async () => person,
    }),
    fetch,
  };
}
beforeEach(() => {
  vi.stubEnv(
    "JLT_STAFF_CAL_HOSTS_JSON",
    JSON.stringify({
      "42": {
        apiKey: "cal_mock_MEETING_LINK_KEY_1234",
        expectedCalUserId: 123,
        oneToOne: { eventTypeId: 11, durationMinutes: 15 },
        development: { eventTypeId: 13, durationMinutes: 30 },
        group: {
          eventTypeId: 12,
          durationMinutes: 30,
          capacity: 4,
          seatedWritesEnabled: true,
        },
      },
    })
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Live network prohibited in meeting-link tests");
    })
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("verified booking meeting-link field precedence", () => {
  it.each([
    [{ location: locationUrl, meetingUrl: legacyUrl }, locationUrl],
    [{ location: locationUrl, meetingUrl: "javascript:alert(1)" }, locationUrl],
    [{ location: "integrations:daily", meetingUrl: legacyUrl }, legacyUrl],
    [
      { location: "http://unsafe.example.test", meetingUrl: legacyUrl },
      legacyUrl,
    ],
    [{ location: "integrations:daily" }, videoUrl],
    [{ location: undefined, meetingUrl: undefined }, videoUrl],
    [
      {
        location: "http://unsafe.example.test",
        meetingUrl: "javascript:alert(1)",
      },
      videoUrl,
    ],
  ])(
    "uses the first safe documented field for %j",
    async (overrides, expected) => {
      const { provider, fetch } = mockProvider(false, overrides);
      expect(await provider.getBooking(link)).toMatchObject({
        ok: true,
        value: {
          meetingUrl: expected,
          status: "accepted",
          appointmentType: "development",
        },
      });
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  );

  it.each([
    undefined,
    null,
    false,
    123,
    { url: videoUrl },
    [videoUrl],
    "",
    "integrations:daily",
    "Google Meet",
    "http://meet.example.test/room",
    "javascript:alert(1)",
    "//meet.example.test/room",
    "https://user:pass@meet.example.test/room",
    "https://user@meet.example.test/room",
    "https://127.0.0.1/room",
    "https://2130706433/room",
    "https://[::1]/room",
    "https://localhost/room",
    "https://meet.localhost/room",
    "https://meet.local/room",
    "https://calendar.internal/room",
    "https://meet.example.test:444/room",
    "https://meet.example.test/has space",
    "https://meet.example.test/has\nnewline",
    `https://meet.example.test/${"x".repeat(2048)}`,
  ])(
    "keeps an accepted booking but nulls unsafe videoCallUrl %j",
    async videoCallUrl => {
      const { provider, fetch } = mockProvider(false, {
        metadata: metadata(false, { videoCallUrl }),
      });
      expect(await provider.getBooking(link)).toMatchObject({
        ok: true,
        value: {
          meetingUrl: null,
          bookingUid: link.bookingUid,
          status: "accepted",
        },
      });
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  );

  it("normalizes the fallback with the same HTTPS URL validator", async () => {
    const { provider } = mockProvider(false, {
      metadata: metadata(false, {
        videoCallUrl: "https://MEET.example.test:443",
      }),
    });
    expect(await provider.getBooking(link)).toMatchObject({
      ok: true,
      value: { meetingUrl: "https://meet.example.test/" },
    });
  });

  it("never guesses a URL from labels, UIDs, unrelated fields or nested objects", async () => {
    const { provider } = mockProvider(false, {
      location: { url: videoUrl },
      meetingUrl: { url: videoUrl },
      videoCallUrl: videoUrl,
      url: videoUrl,
      references: [{ meetingUrl: videoUrl }],
      metadata: metadata(false, {
        meetingUrl: videoUrl,
        videoCallUrl: { url: videoUrl },
      }),
    });
    expect(await provider.getBooking(link)).toMatchObject({
      ok: true,
      value: { meetingUrl: null },
    });
  });
});

describe("shared meeting-link projection through actual provider operations", () => {
  it("reuses the fallback for create, exact get, list reconciliation and replacement reschedule", async () => {
    const { provider, fetch } = mockProvider();
    expect(
      await provider.createBooking({ ...link, start }, allowWrite)
    ).toMatchObject({
      ok: true,
      value: { meetingUrl: videoUrl, bookingUid: link.bookingUid },
    });
    expect(await provider.getBooking(link)).toMatchObject({
      ok: true,
      value: { meetingUrl: videoUrl },
    });
    expect(
      await provider.reconcileOperation({ ...link, start, end: rangeEnd })
    ).toMatchObject({
      ok: true,
      value: {
        complete: true,
        bookings: [{ meetingUrl: videoUrl, bookingUid: link.bookingUid }],
      },
    });
    expect(
      await provider.rescheduleBooking(link, laterStart, allowWrite)
    ).toMatchObject({
      ok: true,
      value: {
        meetingUrl: videoUrl,
        bookingUid: "mock-replacement-1",
        previousBookingUid: link.bookingUid,
        start: laterStart,
      },
    });
    const listRequest = fetch.mock.calls.find(
      ([input, init]) =>
        String(input).includes("bookings?") && init?.method === "GET"
    );
    expect(listRequest?.[1]?.headers).toMatchObject({
      "cal-api-version": STAFF_CAL_API_VERSIONS.list,
    });
    expect(
      fetch.mock.calls.filter(([, init]) => init?.method === "POST")
    ).toHaveLength(2);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("reuses the fallback only after the complete private group roster is verified", async () => {
    const { provider, fetch } = mockProvider(true);
    expect(
      await provider.createBooking({ ...groupLink, start }, allowWrite)
    ).toMatchObject({
      ok: true,
      value: { meetingUrl: videoUrl, seatUid: groupLink.seatUid },
    });
    expect(await provider.getBooking(groupLink)).toMatchObject({
      ok: true,
      value: { meetingUrl: videoUrl, seatUid: groupLink.seatUid },
    });
    expect(
      await provider.reconcileOperation({ ...groupLink, start, end: rangeEnd })
    ).toMatchObject({
      ok: true,
      value: {
        complete: true,
        bookings: [{ meetingUrl: videoUrl, seatUid: groupLink.seatUid }],
      },
    });
    expect(
      fetch.mock.calls.filter(([input]) =>
        String(input).endsWith(`/bookings/${link.bookingUid}`)
      )
    ).toHaveLength(3);
  });

  it.each([
    { uid: "wrong-booking" },
    { hosts: [{ id: 999 }] },
    { eventType: { id: 11 } },
    { duration: 15 },
    { end: "2026-12-04T15:01:00.000Z" },
    { status: "awaiting_host" },
    { metadata: metadata(false, { jltCallId: "8", videoCallUrl: videoUrl }) },
    {
      metadata: metadata(false, {
        jltAppointmentType: "support",
        videoCallUrl: videoUrl,
      }),
    },
    {
      metadata: metadata(false, {
        jltOperationId: "wrong-operation",
        videoCallUrl: videoUrl,
      }),
    },
    { attendees: [] },
  ])(
    "does not let a safe video URL bypass exact booking guards %j",
    async invalid => {
      const { provider, fetch } = mockProvider(false, invalid);
      expect(await provider.getBooking(link)).toMatchObject({
        ok: false,
        code: "INVALID_PROVIDER_RESPONSE",
      });
      expect(
        await provider.rescheduleBooking(link, laterStart, allowWrite)
      ).toMatchObject({ ok: false, code: "INVALID_PROVIDER_RESPONSE" });
      expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
        false
      );
    }
  );

  it.each([
    {
      metadata: metadata(false, {
        jltParticipantId: "10",
        videoCallUrl: videoUrl,
      }),
    },
    { attendees: [{ ...person, email: "wrong@example.test" }] },
    { start: "2026-12-04T14:31:00.000Z", end: "2026-12-04T15:01:00.000Z" },
  ])(
    "preserves create uncertainty despite a safe fallback %j",
    async invalid => {
      const { provider } = mockProvider(false, invalid);
      expect(
        await provider.createBooking({ ...link, start }, allowWrite)
      ).toMatchObject({ ok: false, code: "UNCERTAIN", uncertain: true });
    }
  );

  it("keeps reschedule replacement linkage verification despite a safe fallback", async () => {
    const { provider } = mockProvider(
      false,
      {},
      { postOverrides: { rescheduledFromUid: "unrelated-booking" } }
    );
    expect(
      await provider.rescheduleBooking(link, laterStart, allowWrite)
    ).toMatchObject({ ok: false, code: "UNCERTAIN", uncertain: true });
  });

  it("discards unrelated operation list metadata even when it contains a safe video URL", async () => {
    const { provider } = mockProvider(
      false,
      {},
      {
        listRows: [
          booking(false, {
            metadata: metadata(false, {
              jltOperationId: "other",
              videoCallUrl: videoUrl,
            }),
          }),
        ],
      }
    );
    expect(
      await provider.reconcileOperation({ ...link, start, end: rangeEnd })
    ).toEqual({ ok: true, value: { complete: true, bookings: [] } });
  });

  it("refuses an outsider group roster before exposing a safe fallback", async () => {
    const { provider } = mockProvider(true, {
      attendees: [
        ...booking(true).attendees,
        {
          ...person,
          seatUid: "outsider-seat",
          metadata: {},
          confirmationStatus: "accepted",
        },
      ],
    });
    expect(await provider.getBooking(groupLink)).toMatchObject({
      ok: false,
      code: "UNCERTAIN",
    });
    expect(
      await provider.reconcileOperation({ ...groupLink, start, end: rangeEnd })
    ).toMatchObject({ ok: false, code: "UNCERTAIN" });
  });

  it.each([
    { meId: 999 },
    { eventOverrides: { ownerId: 999 } },
    { eventOverrides: { lengthInMinutes: 15 } },
  ])(
    "never reaches booking link parsing when host/profile readiness fails %j",
    async options => {
      const { provider, fetch } = mockProvider(false, {}, options);
      expect(await provider.getBooking(link)).toMatchObject({
        ok: false,
        code: "UNCONNECTED",
      });
      expect(
        fetch.mock.calls.every(
          ([input]) => !String(input).includes("/bookings")
        )
      ).toBe(true);
    }
  );
});
