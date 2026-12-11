import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  StaffCallsProvider,
  STAFF_CAL_API_VERSIONS,
} from "./staff-calls-provider";
const start = "2090-01-02T12:00:00.000Z",
  end = "2090-01-02T12:30:00.000Z";
const input = {
  hostUserId: 42,
  kind: "oneToOne" as const,
  appointmentType: "development" as const,
  callId: 7,
  participantId: 9,
  operationId: "op-unique-1",
  start,
};
const meta = {
  jltNamespace: "jlt-staff-calls",
  jltHostUserId: "42",
  jltCallId: "7",
  jltParticipantId: "9",
  jltOperationId: "op-unique-1",
  jltAppointmentType: "development",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ status: "success", data }), {
    status,
    headers: { "content-type": "application/json" },
  });
function fixture(
  options: {
    reject?: boolean;
    beforeReady?: () => void;
    malformed?: boolean;
  } = {}
) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (new URL(String(url)).origin !== "https://api.cal.com")
      throw new Error("Network prohibited");
    if (path === "/v2/me") return json({ id: 123 });
    if (path.startsWith("/v2/event-types/")) {
      options.beforeReady?.();
      return json({
        id: 13,
        ownerId: 123,
        users: [{ id: 123 }],
        lengthInMinutes: 30,
        isInstantEvent: false,
        recurrence: null,
        seatsPerTimeSlot: null,
        seats: null,
      });
    }
    if (path !== "/v2/bookings" || init?.method !== "POST")
      throw new Error("Unexpected external effect");
    if (options.reject)
      return new Response(
        JSON.stringify({
          status: "error",
          error: { message: "Booking conflict" },
        }),
        { status: 409, headers: { "content-type": "application/json" } }
      );
    if (options.malformed) return json({ uid: "not-verified" });
    return json({
      id: 1001,
      uid: "verified-booking-1",
      eventType: { id: 13 },
      eventTypeId: 13,
      hosts: [{ id: 123 }],
      status: "accepted",
      start,
      end,
      duration: 30,
      metadata: meta,
      attendees: [{ name: "Synthetic Agent", email: "agent@example.test" }],
      location: "https://meeting.example.test/call",
      absentHost: false,
    });
  });
  return {
    provider: new StaffCallsProvider({
      fetch,
      resolveParticipant: async () => ({
        name: "Synthetic Agent",
        email: "agent@example.test",
      }),
    }),
    fetch,
  };
}
beforeEach(() => {
  vi.stubEnv(
    "JLT_STAFF_CAL_HOSTS_JSON",
    JSON.stringify({
      "42": {
        apiKey: "cal_mock_HOST_KEY_1234",
        expectedCalUserId: 123,
        oneToOne: { eventTypeId: 11, durationMinutes: 30 },
        development: { eventTypeId: 13, durationMinutes: 30 },
      },
    })
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("No real network permitted");
    })
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe("actual Cal adapter ad-hoc writes (offline mock fetch)", () => {
  it.each([undefined, false, true])(
    "emits only confirmed allowConflicts:true, input %s",
    async allowConflicts => {
      const { provider, fetch } = fixture();
      const guard = vi.fn(async () => {});
      const result = await provider.createBooking(
        {
          ...input,
          ...(allowConflicts === undefined ? {} : { allowConflicts }),
        },
        guard
      );
      expect(result).toMatchObject({
        ok: true,
        value: {
          bookingUid: "verified-booking-1",
          appointmentType: "development",
        },
      });
      const posts = fetch.mock.calls.filter(
        ([, init]) => init?.method === "POST"
      );
      expect(posts).toHaveLength(1);
      expect(guard).toHaveBeenCalledTimes(1);
      const body = JSON.parse(String(posts[0][1]?.body));
      expect(body).toEqual({
        eventTypeId: 13,
        start,
        attendee: {
          name: "Synthetic Agent",
          email: "agent@example.test",
          timeZone: "UTC",
          language: "en",
        },
        metadata: meta,
        ...(allowConflicts === true ? { allowConflicts: true } : {}),
      });
      expect(body).not.toHaveProperty("skipBookingLimits");
      expect(body).not.toHaveProperty("allowBookingOutOfBounds");
      expect(posts[0][1]?.headers).toMatchObject({
        "cal-api-version": "2026-02-25",
      });
      expect(STAFF_CAL_API_VERSIONS.booking).toBe("2026-02-25");
    }
  );
  it.each([
    { kind: "group", appointmentType: undefined },
    { appointmentType: undefined },
    { allowConflicts: "true" },
    { allowConflicts: 1 },
  ])("rejects unsupported override input before fetch %j", async change => {
    const { provider, fetch } = fixture();
    expect(
      await provider.createBooking(
        { ...input, allowConflicts: true, ...change } as any,
        async () => {}
      )
    ).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("never posts without a service-owned guard", async () => {
    const { provider, fetch } = fixture();
    expect(
      await provider.createBooking({ ...input, allowConflicts: true })
    ).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(
      fetch.mock.calls.filter(([, init]) => init?.method === "POST")
    ).toHaveLength(0);
  });
  it("runs the guard after provider readiness immediately before the actual POST", async () => {
    let leaveApproved = false;
    const { provider, fetch } = fixture({
      beforeReady: () => {
        leaveApproved = true;
      },
    });
    const denied = new Error("Approved leave blocks dispatch");
    await expect(
      provider.createBooking({ ...input, allowConflicts: true }, async () => {
        expect(leaveApproved).toBe(true);
        throw denied;
      })
    ).rejects.toBe(denied);
    expect(
      fetch.mock.calls.filter(([, init]) => init?.method === "POST")
    ).toHaveLength(0);
  });
  it("preserves provider rejection with exactly one POST, no fallback, retry, edit or cancel", async () => {
    const { provider, fetch } = fixture({ reject: true });
    expect(
      await provider.createBooking(
        { ...input, allowConflicts: true },
        async () => {}
      )
    ).toMatchObject({ ok: false, uncertain: false });
    const writes = fetch.mock.calls.filter(
      ([, init]) => init?.method !== "GET"
    );
    expect(writes).toHaveLength(1);
    expect(String(writes[0][0])).toBe("https://api.cal.com/v2/bookings");
    expect(JSON.parse(String(writes[0][1]?.body)).allowConflicts).toBe(true);
  });
  it("does not claim success for an unverified provider create response", async () => {
    const { provider, fetch } = fixture({ malformed: true });
    expect(
      await provider.createBooking(
        { ...input, allowConflicts: true },
        async () => {}
      )
    ).toMatchObject({ ok: false, uncertain: true });
    expect(
      fetch.mock.calls.filter(([, init]) => init?.method === "POST")
    ).toHaveLength(1);
  });
});
