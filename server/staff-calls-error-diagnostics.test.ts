import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  StaffCallsProvider,
  type StaffCallLink,
  type StaffCallWriteGuard,
  type StaffProviderErrorCode,
} from "./staff-calls-provider";
import { staffCallErrorDiagnostic } from "../shared/staff-call-errors";

// Synthetic adapter-only tests: no DB modules, app startup, or real provider requests.
const databaseVariables = [
  "DATABASE_URL",
  "DRIZZLE_DATABASE_URL",
  "MYSQL_URL",
  "DB_HOST",
  "TEST_DATABASE_URL",
] as const;
const start = "2026-12-10T10:00:00.000Z";
const end = "2026-12-10T10:15:00.000Z";
const person = { name: "Synthetic Agent", email: "synthetic@example.test" };
const secret = "PRIVATE cal_mock_DIAGNOSTIC_KEY https://private.invalid/path";
const input = {
  hostUserId: 42,
  kind: "oneToOne" as const,
  appointmentType: "support" as const,
  callId: 7,
  participantId: 9,
  operationId: "synthetic-operation",
  start,
};
const link: StaffCallLink = { ...input, bookingUid: "synthetic-booking" };
const allowWrite: StaffCallWriteGuard = async () => {};
const metadata = {
  jltNamespace: "jlt-staff-calls",
  jltHostUserId: "42",
  jltCallId: "7",
  jltParticipantId: "9",
  jltOperationId: "synthetic-operation",
  jltAppointmentType: "support",
};
const messages: Partial<Record<StaffProviderErrorCode, string>> = {
  INVALID_INPUT: "Invalid staff-call request.",
  FORBIDDEN: "Staff-calendar access was denied.",
  UNCONNECTED: "Staff calendar is not connected.",
  UNAVAILABLE: "This staff-calendar capability is unavailable.",
  NOT_FOUND: "Staff-call booking was not found.",
  CONFLICT: "The requested booking conflicts with availability.",
  RATE_LIMITED: "Staff-calendar request limit reached.",
  PROVIDER_FAILURE: "Staff-calendar service is unavailable.",
  INVALID_PROVIDER_RESPONSE: "Staff-calendar response could not be verified.",
  UNCERTAIN:
    "The provider operation may have completed. Reconcile before retrying.",
};
function originalFailure(code: StaffProviderErrorCode) {
  return {
    ok: false,
    code,
    message: messages[code],
    uncertain: code === "UNCERTAIN",
  };
}
function configure(overrides: Record<string, unknown> = {}) {
  vi.stubEnv(
    "JLT_STAFF_CAL_HOSTS_JSON",
    JSON.stringify({
      "42": {
        apiKey: "cal_mock_DIAGNOSTIC_KEY",
        expectedCalUserId: 123,
        oneToOne: { eventTypeId: 11, durationMinutes: 15 },
        group: {
          eventTypeId: 12,
          durationMinutes: 15,
          capacity: 4,
          seatedWritesEnabled: true,
        },
        ...overrides,
      },
    })
  );
}
function event(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    ownerId: 123,
    users: [{ id: 123 }],
    lengthInMinutes: 15,
    isInstantEvent: false,
    recurrence: null,
    seatsPerTimeSlot: null,
    seats: null,
    ...overrides,
  };
}
function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: 1001,
    uid: link.bookingUid,
    eventType: { id: 11 },
    eventTypeId: 11,
    hosts: [{ id: 123 }],
    status: "accepted",
    start,
    end,
    duration: 15,
    metadata,
    attendees: [person],
    location: "https://meet.example.test/synthetic",
    ...overrides,
  };
}
function json(data: unknown) {
  return new Response(JSON.stringify({ status: "success", data }), {
    headers: { "content-type": "application/json" },
  });
}
type Stage = "account" | "event_type" | "create";
function adapter(
  stage: Stage = "create",
  handle: (init: RequestInit) => Response | Promise<Response> = () =>
    json(booking()),
  resolve: () => Promise<typeof person | null> = async () => person
) {
  const timeline: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const parsed = new URL(String(url));
    if (parsed.origin !== "https://api.cal.com")
      throw new Error("Unexpected synthetic route");
    timeline.push(`${init!.method} ${parsed.pathname}`);
    const current =
      parsed.pathname === "/v2/me"
        ? "account"
        : parsed.pathname.startsWith("/v2/event-types/")
          ? "event_type"
          : "create";
    if (current === stage) return handle(init!);
    return current === "account" ? json({ id: 123 }) : json(event());
  });
  const resolveParticipant = vi.fn(resolve);
  const provider = new StaffCallsProvider({ fetch, resolveParticipant });
  return { provider, fetch, timeline, resolveParticipant };
}
function posts(h: ReturnType<typeof adapter>) {
  return h.fetch.mock.calls.filter(([, init]) => init!.method === "POST");
}
function expectDiagnostic(
  result: unknown,
  code: StaffProviderErrorCode,
  diagnostic: unknown
) {
  expect(result).toEqual({ ...originalFailure(code), diagnostic });
  expect(staffCallErrorDiagnostic(diagnostic)).toEqual(diagnostic);
  expect(JSON.stringify(result)).not.toContain(secret);
}

beforeEach(() => {
  for (const variable of databaseVariables) vi.stubEnv(variable, undefined);
  configure();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Live network prohibited");
    })
  );
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  for (const variable of databaseVariables)
    expect(process.env[variable]).toBeUndefined();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("create-only local and preflight diagnostics", () => {
  it.each([
    { hostUserId: 0 },
    { callId: 0 },
    { participantId: 0 },
    { operationId: "invalid/operation" },
    { start: "2026-02-30T10:00:00Z" },
    { expectedBookingUid: "not-a-group" },
  ])(
    "retains local invalid-input failure with no requests: %s",
    async change => {
      const h = adapter();
      expectDiagnostic(
        await h.provider.createBooking({ ...input, ...change }, allowWrite),
        "INVALID_INPUT",
        {
          stage: "local_validation",
          reason: "invalid_request",
        }
      );
      expect(h.fetch).not.toHaveBeenCalled();
      expect(h.resolveParticipant).not.toHaveBeenCalled();
    }
  );

  it.each(["", "  ", "x".repeat(121), "Private\nreason", 42])(
    "rejects unsafe title locally: %s",
    async title => {
      const h = adapter();
      expectDiagnostic(
        await h.provider.createBooking(
          { ...input, bookingTitle: title as string },
          allowWrite
        ),
        "INVALID_INPUT",
        {
          stage: "local_validation",
          reason: "invalid_title",
        }
      );
      expect(h.fetch).not.toHaveBeenCalled();
    }
  );

  it.each(["missing", "invalid", "host", "profile"] as const)(
    "reports unverified configuration without POST: %s",
    async mode => {
      if (mode === "missing") vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", undefined);
      if (mode === "invalid")
        vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", "{invalid");
      const h = adapter();
      const request =
        mode === "host"
          ? { ...input, hostUserId: 99 }
          : mode === "profile"
            ? { ...input, appointmentType: "development" as const }
            : input;
      expectDiagnostic(
        await h.provider.createBooking(request, allowWrite),
        "UNCONNECTED",
        {
          stage: "local_validation",
          reason: "configuration_unverified",
        }
      );
      expect(h.fetch).not.toHaveBeenCalled();
    }
  );

  it.each(["missing", "invalid", "throw", "timeout"] as const)(
    "reports participant unverified without provider requests: %s",
    async mode => {
      if (mode === "timeout") vi.useFakeTimers();
      const h = adapter("create", undefined, async () => {
        if (mode === "throw") throw new Error(secret);
        if (mode === "timeout") return new Promise(() => {});
        return mode === "missing" ? null : { name: "", email: "bad" };
      });
      const pending = h.provider.createBooking(input, allowWrite);
      if (mode === "timeout") await vi.advanceTimersByTimeAsync(5_000);
      expectDiagnostic(await pending, "FORBIDDEN", {
        stage: "participant",
        reason: "participant_unverified",
      });
      expect(h.fetch).not.toHaveBeenCalled();
    }
  );

  it.each([undefined, null, true] as const)(
    "reports missing guard only after the original preflight checks: %s",
    async guard => {
      const h = adapter();
      expectDiagnostic(
        await h.provider.createBooking(
          input,
          guard as unknown as StaffCallWriteGuard
        ),
        "FORBIDDEN",
        {
          stage: "local_validation",
          reason: "authorization_missing",
        }
      );
      expect(h.timeline).toEqual(["GET /v2/me", "GET /v2/event-types/11"]);
      expect(posts(h)).toHaveLength(0);
    }
  );

  it.each(["account", "event_type"] as const)(
    "distinguishes %s HTTP 400 from create HTTP 400 with zero POSTs",
    async stage => {
      const h = adapter(stage, () => new Response(secret, { status: 400 }));
      expectDiagnostic(
        await h.provider.createBooking(input, allowWrite),
        "INVALID_INPUT",
        {
          stage,
          reason: "http_error",
          httpStatus: 400,
        }
      );
      expect(posts(h)).toHaveLength(0);
      expect(h.fetch).toHaveBeenCalledTimes(stage === "account" ? 1 : 2);
    }
  );

  it.each(["account", "event_type"] as const)(
    "does not accept an unverified %s identity",
    async stage => {
      const h = adapter(stage, () =>
        json(
          stage === "account"
            ? { id: 999, secret }
            : event({ ownerId: 999, secret })
        )
      );
      expectDiagnostic(
        await h.provider.createBooking(input, allowWrite),
        "UNCONNECTED",
        {
          stage,
          reason: "configuration_unverified",
        }
      );
      expect(posts(h)).toHaveLength(0);
    }
  );

  it("retains group proof rejection and disables writes when not explicitly configured", async () => {
    const group = {
      ...input,
      appointmentType: undefined,
      kind: "group" as const,
    };
    const h = adapter();
    expectDiagnostic(
      await h.provider.createBooking(group, allowWrite),
      "UNCERTAIN",
      {
        stage: "local_validation",
        reason: "group_unverified",
      }
    );
    configure({ group: { eventTypeId: 12, durationMinutes: 15, capacity: 4 } });
    expectDiagnostic(
      await h.provider.createBooking(
        { ...group, invitedParticipantIds: [9] },
        allowWrite
      ),
      "UNAVAILABLE",
      {
        stage: "event_type",
        reason: "configuration_unverified",
      }
    );
    expect(h.fetch).not.toHaveBeenCalled();
  });
});

describe("numeric HTTP diagnostics never read or retain provider error data", () => {
  it.each([
    [400, "INVALID_INPUT"],
    [401, "FORBIDDEN"],
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
    [429, "RATE_LIMITED"],
    [408, "UNCERTAIN"],
    [503, "UNCERTAIN"],
    [302, "UNCERTAIN"],
    [599, "UNCERTAIN"],
  ] as const)(
    "preserves create %i code/message/uncertainty as %s and sends exactly one POST",
    async (status, code) => {
      const h = adapter("create", () => new Response(secret, { status }));
      expectDiagnostic(
        await h.provider.createBooking(input, allowWrite),
        code,
        {
          stage: "create",
          reason: "http_error",
          httpStatus: status,
        }
      );
      expect(posts(h)).toHaveLength(1);
      expect(h.fetch).toHaveBeenCalledTimes(3);
    }
  );

  it.each(["account", "event_type"] as const)(
    "never reads error body, headers, or status text at %s",
    async stage => {
      const cancel = vi.fn(async () => {});
      const getReader = vi.fn(() => {
        throw new Error("Error body must stay unread");
      });
      const text = vi.fn(() => {
        throw new Error(secret);
      });
      const jsonBody = vi.fn(() => {
        throw new Error(secret);
      });
      const sensitiveRead = vi.fn(() => {
        throw new Error("Sensitive metadata must stay unread");
      });
      const response = {
        ok: false,
        status: 400,
        body: { cancel, getReader },
        text,
        json: jsonBody,
        get headers() {
          return sensitiveRead();
        },
        get url() {
          return sensitiveRead();
        },
        get statusText() {
          return sensitiveRead();
        },
      } as unknown as Response;
      const error = vi.spyOn(console, "error");
      const warn = vi.spyOn(console, "warn");
      const h = adapter(stage, () => response);
      expectDiagnostic(
        await h.provider.createBooking(input, allowWrite),
        "INVALID_INPUT",
        {
          stage,
          reason: "http_error",
          httpStatus: 400,
        }
      );
      expect(cancel).toHaveBeenCalledTimes(1);
      for (const read of [
        getReader,
        text,
        jsonBody,
        sensitiveRead,
        error,
        warn,
      ])
        expect(read).not.toHaveBeenCalled();
      expect(posts(h)).toHaveLength(0);
    }
  );

  it("inspects only bounded create 400 bytes without reading metadata or retaining private output", async () => {
    const sensitiveRead = vi.fn(() => {
      throw new Error(
        "Sensitive metadata and convenience readers must stay unread"
      );
    });
    const base = {
      status: "error",
      error: {
        code: "BAD_REQUEST",
        message: "responses - {title}error_required_field, ",
      },
      private: secret,
      padding: "",
    };
    const bytes = Buffer.from(
      JSON.stringify({
        ...base,
        padding: "x".repeat(8_192 - Buffer.byteLength(JSON.stringify(base))),
      })
    );
    expect(bytes.byteLength).toBe(8_192);
    const read = vi
      .fn()
      .mockResolvedValueOnce({ done: false, value: bytes })
      .mockResolvedValueOnce({ done: true });
    const cancel = vi.fn(async () => {});
    const releaseLock = vi.fn();
    const getReader = vi.fn(() => ({ read, cancel, releaseLock }));
    const response = {
      ok: false,
      status: 400,
      body: { getReader, cancel },
      text: sensitiveRead,
      json: sensitiveRead,
      get headers() {
        return sensitiveRead();
      },
      get url() {
        return sensitiveRead();
      },
      get statusText() {
        return sensitiveRead();
      },
    } as unknown as Response;
    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    const h = adapter("create", () => response);
    expectDiagnostic(
      await h.provider.createBooking(input, allowWrite),
      "INVALID_INPUT",
      {
        stage: "create",
        reason: "http_error",
        httpStatus: 400,
        rejectionCode: "required_title",
      }
    );
    expect(getReader).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(releaseLock).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    for (const spy of [sensitiveRead, error, warn])
      expect(spy).not.toHaveBeenCalled();
    expect(posts(h)).toHaveLength(1);
    expect(h.fetch).toHaveBeenCalledTimes(3);
  });

  it.each([99, 600, 400.5, NaN, "400", undefined, 204])(
    "abstains from diagnostic for invalid or inconsistent HTTP status %s",
    async status => {
      const h = adapter(
        "create",
        () => ({ ok: false, status, body: null }) as unknown as Response
      );
      const result = await h.provider.createBooking(input, allowWrite);
      expect(result).not.toHaveProperty("diagnostic");
      expect(posts(h)).toHaveLength(1);
    }
  );
});

describe("bounded transport and post-write uncertainty", () => {
  it.each(["account", "event_type", "create"] as const)(
    "uses a fixed network reason at %s, ignoring exception text",
    async stage => {
      const h = adapter(stage, () => {
        throw new Error(`${secret} timeout 403 conflict`);
      });
      expectDiagnostic(
        await h.provider.createBooking(input, allowWrite),
        stage === "create" ? "UNCERTAIN" : "PROVIDER_FAILURE",
        {
          stage,
          reason: "network_error",
        }
      );
      expect(posts(h)).toHaveLength(stage === "create" ? 1 : 0);
    }
  );

  it("does not derive timeout from an independently thrown AbortError name or message", async () => {
    const h = adapter("create", () => {
      throw new DOMException(secret, "AbortError");
    });
    expectDiagnostic(
      await h.provider.createBooking(input, allowWrite),
      "UNCERTAIN",
      {
        stage: "create",
        reason: "network_error",
      }
    );
    expect(posts(h)).toHaveLength(1);
  });

  it.each(["account", "event_type", "create"] as const)(
    "keeps the exact five-second deadline and aborts %s without retry",
    async stage => {
      vi.useFakeTimers();
      const h = adapter(
        stage,
        init =>
          new Promise((_resolve, reject) => {
            init.signal!.addEventListener("abort", () =>
              reject(new DOMException(secret, "AbortError"))
            );
          })
      );
      let settled = false;
      const pending = h.provider
        .createBooking(input, allowWrite)
        .then(value => {
          settled = true;
          return value;
        });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expectDiagnostic(
        await pending,
        stage === "create" ? "UNCERTAIN" : "PROVIDER_FAILURE",
        { stage, reason: "timeout" }
      );
      expect(h.fetch.mock.calls.at(-1)![1]!.signal!.aborted).toBe(true);
      expect(posts(h)).toHaveLength(stage === "create" ? 1 : 0);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it("bounds a fetch that ignores abort and cancels a late response without an extra POST", async () => {
    vi.useFakeTimers();
    let finish!: (value: Response) => void;
    const h = adapter(
      "create",
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const pending = h.provider.createBooking(input, allowWrite);
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await pending;
    expectDiagnostic(result, "UNCERTAIN", {
      stage: "create",
      reason: "timeout",
    });
    const cancel = vi.fn(async () => {});
    finish({ body: { cancel } } as unknown as Response);
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      ...originalFailure("UNCERTAIN"),
      diagnostic: { stage: "create", reason: "timeout" },
    });
    expect(posts(h)).toHaveLength(1);
  });

  it("bounds a hung successful response body at five seconds", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const h = adapter(
      "create",
      () =>
        new Response(new ReadableStream({ cancel }), {
          headers: { "content-type": "application/json" },
        })
    );
    const pending = h.provider.createBooking(input, allowWrite);
    await vi.advanceTimersByTimeAsync(5_000);
    expectDiagnostic(await pending, "UNCERTAIN", {
      stage: "create",
      reason: "timeout",
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(posts(h)).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["account", "event_type", "create"] as const)(
    "marks malformed %s response without identifying a provider-string cause",
    async stage => {
      const h = adapter(
        stage,
        () =>
          new Response(`not JSON ${secret}`, {
            headers: { "content-type": "application/json" },
          })
      );
      expectDiagnostic(
        await h.provider.createBooking(input, allowWrite),
        stage === "create" ? "UNCERTAIN" : "INVALID_PROVIDER_RESPONSE",
        {
          stage,
          reason: "response_unverified",
        }
      );
      expect(posts(h)).toHaveLength(stage === "create" ? 1 : 0);
    }
  );

  it.each([
    "mime",
    "length",
    "stream",
    "envelope",
    "booking",
    "attendee",
  ] as const)("retains fail-closed post-write verification: %s", async mode => {
    const h = adapter("create", () => {
      if (mode === "mime")
        return new Response(secret, {
          headers: { "content-type": "text/html" },
        });
      if (mode === "length")
        return new Response("{}", {
          headers: {
            "content-type": "application/json",
            "content-length": "262145",
          },
        });
      if (mode === "stream")
        return new Response("x".repeat(262_145), {
          headers: { "content-type": "application/json" },
        });
      if (mode === "envelope")
        return new Response(JSON.stringify({ status: "error", data: secret }), {
          headers: { "content-type": "application/json" },
        });
      return json(
        mode === "booking"
          ? booking({ hosts: [{ id: 999 }] })
          : booking({ attendees: [{ ...person, email: "wrong@example.test" }] })
      );
    });
    expectDiagnostic(
      await h.provider.createBooking(input, allowWrite),
      "UNCERTAIN",
      { stage: "create", reason: "response_unverified" }
    );
    expect(posts(h)).toHaveLength(1);
  });
});

describe("fresh authority and successful bytes remain unchanged", () => {
  it.each(["sync", "async"] as const)(
    "propagates %s guard exception by identity after fresh reads with zero POSTs",
    async mode => {
      const h = adapter();
      const denial = Object.assign(new Error("Synthetic core denial"), {
        code: "FORBIDDEN",
      });
      const guard = vi.fn<StaffCallWriteGuard>(() => {
        h.timeline.push("guard");
        if (mode === "sync") throw denial;
        return Promise.reject(denial);
      });
      await expect(h.provider.createBooking(input, guard)).rejects.toBe(denial);
      expect(h.timeline).toEqual([
        "GET /v2/me",
        "GET /v2/event-types/11",
        "guard",
      ]);
      expect(guard).toHaveBeenCalledTimes(1);
      expect(posts(h)).toHaveLength(0);
    }
  );

  it.each([undefined, "  Academy help  "])(
    "keeps successful support payload byte-exact and performs only one POST for title %s",
    async title => {
      const h = adapter();
      const guard = vi.fn<StaffCallWriteGuard>(async () => {
        h.timeline.push("guard");
      });
      const result = await h.provider.createBooking(
        { ...input, ...(title === undefined ? {} : { bookingTitle: title }) },
        guard
      );
      expect(result).toEqual({
        ok: true,
        value: {
          provider: "cal.com",
          providerBookingId: 1001,
          providerHostUserId: 123,
          meetingUrl: "https://meet.example.test/synthetic",
          bookingUid: link.bookingUid,
          hostUserId: 42,
          kind: "oneToOne",
          appointmentType: "support",
          callId: 7,
          participantId: 9,
          operationId: input.operationId,
          eventTypeId: 11,
          start,
          end,
          status: "accepted",
        },
      });
      expect(h.timeline).toEqual([
        "GET /v2/me",
        "GET /v2/event-types/11",
        "guard",
        "POST /v2/bookings",
      ]);
      const writes = posts(h);
      expect(writes).toHaveLength(1);
      expect(writes[0][0]).toBe("https://api.cal.com/v2/bookings");
      expect(writes[0][1]!.body).toBe(
        JSON.stringify({
          eventTypeId: 11,
          start,
          attendee: { ...person, timeZone: "UTC", language: "en" },
          bookingFieldsResponses: { title: title?.trim() ?? "Support call" },
          metadata,
        })
      );
      expect(writes[0][1]).toMatchObject({
        method: "POST",
        redirect: "manual",
        credentials: "omit",
        headers: {
          Authorization: "Bearer cal_mock_DIAGNOSTIC_KEY",
          Accept: "application/json",
          "cal-api-version": "2026-02-25",
          "Content-Type": "application/json",
        },
      });
      expect(Buffer.byteLength(writes[0][1]!.body as string)).toBeLessThan(
        16 * 1024
      );
      expect(guard).toHaveBeenCalledTimes(1);
    }
  );

  it("still accepts a verified successful response exactly at the 256 KiB limit", async () => {
    const base = { status: "success", data: booking(), padding: "" };
    const payload = JSON.stringify({
      ...base,
      padding: "x".repeat(262_144 - Buffer.byteLength(JSON.stringify(base))),
    });
    expect(Buffer.byteLength(payload)).toBe(262_144);
    const h = adapter(
      "create",
      () =>
        new Response(payload, {
          headers: {
            "content-type": "application/json",
            "content-length": "262144",
          },
        })
    );
    expect(await h.provider.createBooking(input, allowWrite)).toMatchObject({
      ok: true,
    });
    expect(posts(h)).toHaveLength(1);
  });
});

describe("other provider APIs keep their original contracts", () => {
  it("does not leak create opt-in into later reads on the same adapter", async () => {
    const h = adapter("account", () => new Response(secret, { status: 400 }));
    expectDiagnostic(
      await h.provider.createBooking(input, allowWrite),
      "INVALID_INPUT",
      { stage: "account", reason: "http_error", httpStatus: 400 }
    );
    expect(await h.provider.getBookableSlots({ ...input, end })).toEqual(
      originalFailure("INVALID_INPUT")
    );
    expect(await h.provider.getBooking(link)).toEqual(
      originalFailure("INVALID_INPUT")
    );
    expect(await h.provider.cancelBooking(link, "meeting", allowWrite)).toEqual(
      originalFailure("INVALID_INPUT")
    );
    expect(await h.provider.rescheduleBooking(link, start, allowWrite)).toEqual(
      originalFailure("INVALID_INPUT")
    );
    expect(await h.provider.reconcileOperation({ ...input, end })).toEqual(
      originalFailure("INVALID_INPUT")
    );
    expect(await h.provider.getBusyTimes({ ...input, end })).toEqual(
      originalFailure("UNAVAILABLE")
    );
    expect(posts(h)).toHaveLength(0);
  });

  it.each(["slots", "get", "cancel", "reschedule", "reconcile"] as const)(
    "keeps %s downstream HTTP failures diagnostic-free",
    async method => {
      const h = adapter("create", init =>
        init.method === "GET" &&
        (method === "cancel" || method === "reschedule")
          ? json(booking())
          : new Response(secret, { status: 403 })
      );
      const result =
        method === "slots"
          ? await h.provider.getBookableSlots({ ...input, end })
          : method === "get"
            ? await h.provider.getBooking(link)
            : method === "cancel"
              ? await h.provider.cancelBooking(link, "meeting", allowWrite)
              : method === "reschedule"
                ? await h.provider.rescheduleBooking(link, start, allowWrite)
                : await h.provider.reconcileOperation({ ...input, end });
      expect(result).toEqual(originalFailure("FORBIDDEN"));
      expect(posts(h)).toHaveLength(
        method === "cancel" || method === "reschedule" ? 1 : 0
      );
    }
  );
});
