import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STAFF_CALL_REJECTION_CODES,
  type StaffCallRejectionCode,
} from "../shared/staff-call-errors";
import { StaffCallsProvider } from "./staff-calls-provider";
import {
  inspectStaffCallRejection,
  staffCallRejectionCode,
} from "./staff-calls-rejection";

const databaseVariables = [
  "DATABASE_URL",
  "DRIZZLE_DATABASE_URL",
  "MYSQL_URL",
  "DB_HOST",
  "TEST_DATABASE_URL",
] as const;
const privateValue =
  "PRIVATE_SYNTHETIC cal_mock_SECRET https://private.example.test name@example.test";
const examples: [StaffCallRejectionCode, string][] = [
  ["required_title", "responses - {title}error_required_field, "],
  ["required_name", "responses - {name}error_required_field, "],
  ["required_email", "responses - {email}error_required_field, "],
  ["required_phone", "responses - {attendeePhoneNumber}error_required_field, "],
  ["required_location", "responses - {location}error_required_field, "],
  ["required_custom_field", "responses - {private-slug}error_required_field, "],
  ["invalid_name", "responses - {name}Invalid string, "],
  ["invalid_email", "responses - {email}email_validation_error, "],
  ["invalid_phone", "responses - {attendeePhoneNumber}invalid_number, "],
  ["invalid_location", "responses - {location}invalid_number, "],
  ["invalid_custom_field", "responses - {private-slug}Invalid Boolean, "],
  [
    "slot_unavailable",
    "User either already has booking at this time or is not available",
  ],
  [
    "booking_limit",
    "Attendee with this email can't book because the maximum number of active bookings has been reached.",
  ],
  ["verification_required", "email_verification_required"],
];
const envelope = (message: unknown, extras = {}) => ({
  status: "error",
  error: { code: "BAD_REQUEST", message },
  ...extras,
});
const encoded = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const generic = {
  ok: false,
  code: "INVALID_INPUT",
  message: "Invalid staff-call request.",
  uncertain: false,
  diagnostic: { stage: "create", reason: "http_error", httpStatus: 400 },
};
const input = {
  hostUserId: 42,
  kind: "oneToOne" as const,
  appointmentType: "support" as const,
  callId: 7,
  participantId: 9,
  operationId: "synthetic-rejection",
  start: "2026-12-10T10:00:00.000Z",
};
const person = { name: "Synthetic Agent", email: "synthetic@example.test" };
const event = {
  id: 11,
  ownerId: 123,
  users: [{ id: 123 }],
  lengthInMinutes: 15,
  isInstantEvent: false,
  recurrence: null,
  seatsPerTimeSlot: null,
  seats: null,
};
function success(data: unknown) {
  return new Response(JSON.stringify({ status: "success", data }), {
    headers: { "content-type": "application/json" },
  });
}
function adapter(
  handle: (init: RequestInit) => Response | Promise<Response>,
  stage: "create" | "account" | "event_type" = "create"
) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const current =
      path === "/v2/me"
        ? "account"
        : path.startsWith("/v2/event-types/")
          ? "event_type"
          : "create";
    return current === stage
      ? handle(init!)
      : success(current === "account" ? { id: 123 } : event);
  });
  const guard = vi.fn(async () => {});
  const provider = new StaffCallsProvider({
    fetch,
    resolveParticipant: vi.fn(async () => person),
  });
  return {
    provider,
    fetch,
    guard,
    run: () => provider.createBooking(input, guard),
    posts: () => fetch.mock.calls.filter(([, init]) => init?.method === "POST"),
  };
}
function fakeResponse(reader: unknown, status = 400) {
  const forbidden = vi.fn(() => {
    throw new Error(privateValue);
  });
  const bodyCancel = vi.fn(async () => {});
  const getReader = vi.fn(() => reader);
  const response = {
    ok: false,
    status,
    body: { getReader, cancel: bodyCancel },
    text: forbidden,
    json: forbidden,
    get headers() {
      return forbidden();
    },
    get url() {
      return forbidden();
    },
    get statusText() {
      return forbidden();
    },
  } as unknown as Response;
  return { response, forbidden, bodyCancel, getReader };
}
function mockReader(chunks: Uint8Array[] = []) {
  const read = vi.fn();
  for (const value of chunks)
    read.mockResolvedValueOnce({ done: false, value });
  read.mockResolvedValue({ done: true });
  return { read, cancel: vi.fn(async () => {}), releaseLock: vi.fn() };
}
function padded(
  bytes: number,
  value: unknown = envelope(examples[0][1]),
  character = "x"
) {
  const base = { ...(value as object), private: privateValue, padding: "" };
  const overhead = Buffer.byteLength(JSON.stringify(base));
  const count = Math.floor((bytes - overhead) / Buffer.byteLength(character));
  const remainder = bytes - overhead - count * Buffer.byteLength(character);
  return encoded({
    ...base,
    padding: character.repeat(count) + "x".repeat(remainder),
  });
}
beforeEach(() => {
  for (const variable of databaseVariables) vi.stubEnv(variable, undefined);
  vi.stubEnv(
    "JLT_STAFF_CAL_HOSTS_JSON",
    JSON.stringify({
      "42": {
        apiKey: "cal_mock_REJECTION_KEY",
        expectedCalUserId: 123,
        oneToOne: { eventTypeId: 11, durationMinutes: 15 },
      },
    })
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Live provider prohibited");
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

describe("fixed Cal envelope classifier", () => {
  it("has exact 14-code coverage without inventing any enum", () => {
    expect(examples.map(([code]) => code)).toEqual(STAFF_CALL_REJECTION_CODES);
  });
  it.each(examples)(
    "classifies %s only from official fixed message shapes",
    (code, message) => {
      expect(
        staffCallRejectionCode(
          envelope(message, {
            data: privateValue,
            path: privateValue,
            instructions: privateValue,
          })
        )
      ).toBe(code);
      expect(
        staffCallRejectionCode({
          status: "error",
          error: {
            code: "BadRequestException",
            details: { statusCode: 400, message },
          },
        })
      ).toBe(code);
      expect(
        staffCallRejectionCode({
          status: "error",
          error: {
            code: "BadRequestException",
            message,
            details: {
              statusCode: 400,
              message: [message],
              private: privateValue,
            },
          },
        })
      ).toBe(code);
    }
  );
  it.each([
    [
      "required_phone",
      'Missing attendee phone number - it is required by the event type. Pass it as "attendee.phoneNumber" string in the request.',
    ],
    ["required_phone", "responses - {smsReminderNumber}error_required_field, "],
    [
      "required_custom_field",
      "Missing required booking field response: aiAgentCallPhoneNumber - it is required by the event type booking fields, but missing in the bookingFieldsResponses. You can fetch the event type with ID 123 to see the required fields.",
    ],
    [
      "invalid_custom_field",
      "Invalid type for booking field 'synthetic-field'. Expected type string (compatible with field type 'text'), but received number.",
    ],
    [
      "invalid_email",
      "responses - {email}require_emails_no_match_found_error_message, ",
    ],
    [
      "invalid_custom_field",
      "responses - {synthetic-field}url_validation_error, ",
    ],
    [
      "slot_unavailable",
      "One of the hosts either already has booking at this time or is not available",
    ],
    ["slot_unavailable", "no_available_users_found_error"],
    ["slot_unavailable", "booking_conflict_error"],
    ["slot_unavailable", "booking_seats_full_error"],
    ["slot_unavailable", "not_enough_available_seats_error"],
    ["booking_limit", "booking_limit_reached"],
    ["booking_limit", "duration_limit_reached"],
    ["booking_limit", "booker_limit_exceeded_error"],
    ["booking_limit", "booker_limit_exceeded_error_reschedule"],
    ["verification_required", "invalid_verification_code"],
  ] as const)("recognizes additional grounded %s variant", (code, message) => {
    expect(staffCallRejectionCode(envelope(message))).toBe(code);
  });
  it.each([
    undefined,
    null,
    [],
    "email_verification_required",
    { message: examples[0][1] },
    {
      status: "success",
      error: { code: "BAD_REQUEST", message: examples[0][1] },
    },
    { status: "error", data: { message: examples[0][1] } },
    { status: "error", error: { message: examples[0][1] } },
    { status: "error", error: { code: "UNKNOWN", message: examples[0][1] } },
    { status: "error", error: { code: "FORBIDDEN", message: examples[0][1] } },
    envelope("unknown"),
    envelope("<html>email_verification_required</html>"),
    envelope(`User said ${examples[0][1]}`),
    envelope(`email_verification_required ${privateValue}`),
    envelope({ message: examples[0][1] }),
    envelope([]),
    envelope([examples[0][1], examples[1][1]]),
    envelope([examples[0][1], "unknown"]),
    envelope(Array(17).fill(examples[0][1])),
    envelope(
      "responses - {title}error_required_field, responses - {name}error_required_field, "
    ),
    envelope("responses - {title}error_required_field, unknown, "),
    envelope(`responses - {${"x".repeat(129)}}error_required_field, `),
    envelope("x".repeat(2049)),
    envelope("responses - {__proto__.title}error_required_field, "),
    envelope("responses - {name}invalid_number, "),
    envelope("responses - {email}Invalid Boolean, "),
    envelope("responses - {attendeePhoneNumber}email_validation_error, "),
    envelope("responses - {location}Invalid string, "),
    envelope("responses - {title}invalid_number, "),
    envelope(
      "Invalid type for booking field 'synthetic-field'. Expected type string (compatible with field type 'text'), but received string."
    ),
    envelope(
      "Invalid type for booking field 'synthetic-field'. Expected type boolean (compatible with field type 'text'), but received number."
    ),
    envelope(
      "Invalid type for booking field 'attendeePhoneNumber'. Expected type boolean (compatible with field type 'boolean'), but received number."
    ),
    envelope(
      "Invalid option 'email_verification_required' for booking field 'private'. Allowed options are: private."
    ),
    envelope(
      "Attendee with this email can't book because the maximum number of active bookings has been reached. You can reschedule your existing booking (private) to a new timeslot instead."
    ),
    {
      status: "error",
      error: {
        code: "BAD_REQUEST",
        message: examples[0][1],
        details: { message: examples[1][1] },
      },
    },
    {
      status: "error",
      error: {
        code: "BAD_REQUEST",
        message: examples[0][1],
        details: { message: "unknown" },
      },
    },
    {
      status: "error",
      error: {
        code: "BAD_REQUEST",
        message: examples[0][1],
        details: { statusCode: 403 },
      },
    },
    {
      status: "error",
      error: {
        code: "BAD_REQUEST",
        details: { errors: [{ message: examples[0][1] }] },
      },
    },
    {
      status: "error",
      error: { code: "BAD_REQUEST", message: examples[0][1], details: [] },
    },
  ])(
    "abstains from unknown, mixed, contradictory, echoed or misplaced data %#",
    value => {
      expect(staffCallRejectionCode(value)).toBeNull();
    }
  );
  it("ignores unrelated hostile getters and does not execute message getters or inherited properties", () => {
    const getter = vi.fn(() => {
      throw new Error(privateValue);
    });
    const value = envelope(examples[0][1]);
    Object.defineProperty(value, "data", { get: getter });
    Object.defineProperty(value.error, "private", { get: getter });
    expect(staffCallRejectionCode(value)).toBe("required_title");
    expect(getter).not.toHaveBeenCalled();
    Object.defineProperty(value.error, "message", { get: getter });
    expect(staffCallRejectionCode(value)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    expect(
      staffCallRejectionCode(Object.create(envelope(examples[0][1])))
    ).toBeNull();
    expect(
      staffCallRejectionCode(new Proxy({}, { getPrototypeOf: getter }))
    ).toBeNull();
  });
  it("accepts null-prototype own data and same-code repeated recognized messages", () => {
    const value = Object.assign(
      Object.create(null),
      envelope([examples[0][1], examples[0][1]])
    );
    expect(staffCallRejectionCode(value)).toBe("required_title");
    expect(
      staffCallRejectionCode(envelope(examples[0][1] + examples[0][1]))
    ).toBe("required_title");
  });
});

describe("create-only bounded stream integration", () => {
  it.each(examples)(
    "projects only fixed %s from one POST and no private data",
    async (code, message) => {
      const reader = mockReader([
        encoded(envelope(message, { private: privateValue })),
      ]);
      const r = fakeResponse(reader);
      const h = adapter(() => r.response);
      const error = vi.spyOn(console, "error"),
        warn = vi.spyOn(console, "warn"),
        log = vi.spyOn(console, "log");
      const result = await h.run();
      expect(result).toEqual({
        ...generic,
        diagnostic: { ...generic.diagnostic, rejectionCode: code },
      });
      expect(JSON.stringify(result)).not.toContain(privateValue);
      expect(h.posts()).toHaveLength(1);
      expect(h.fetch).toHaveBeenCalledTimes(3);
      expect(h.guard).toHaveBeenCalledTimes(1);
      expect(reader.releaseLock).toHaveBeenCalledTimes(1);
      expect(reader.cancel).not.toHaveBeenCalled();
      for (const spy of [r.forbidden, error, warn, log])
        expect(spy).not.toHaveBeenCalled();
    }
  );
  it.each(["single", "split", "utf8"] as const)(
    "accepts precisely 8192 bytes: %s",
    async mode => {
      const bytes = padded(8192, undefined, mode === "utf8" ? "é" : "x");
      expect(bytes.byteLength).toBe(8192);
      const reader = mockReader(
        mode === "split" ? [bytes.slice(0, 4000), bytes.slice(4000)] : [bytes]
      );
      const h = adapter(() => fakeResponse(reader).response);
      expect(await h.run()).toMatchObject({
        diagnostic: { rejectionCode: "required_title" },
      });
      expect(h.posts()).toHaveLength(1);
      expect(reader.releaseLock).toHaveBeenCalledTimes(1);
    }
  );
  it.each(["single", "split", "large-backing"] as const)(
    "rejects oversized error without parsing a recognized prefix: %s",
    async mode => {
      const bytes = padded(mode === "large-backing" ? 1_000_000 : 8193);
      const reader = mockReader(
        mode === "split" ? [bytes.slice(0, 8192), bytes.slice(8192)] : [bytes]
      );
      const h = adapter(() => fakeResponse(reader).response);
      expect(await h.run()).toEqual(generic);
      expect(h.posts()).toHaveLength(1);
      expect(reader.cancel).toHaveBeenCalledTimes(1);
      expect(reader.releaseLock).toHaveBeenCalledTimes(1);
      expect(reader.read).toHaveBeenCalledTimes(mode === "split" ? 2 : 1);
    }
  );
  it.each([
    "",
    "<html>private</html>",
    "{",
    JSON.stringify({
      status: "success",
      error: { code: "BAD_REQUEST", message: examples[0][1] },
    }),
    JSON.stringify(envelope("unrecognized")),
    JSON.stringify(
      envelope(examples[0][1], {
        data: {
          deep: Array(17)
            .fill(0)
            .reduce(value => [value], [] as unknown[]),
        },
      })
    ),
    '{"status":"error","status":"error","error":{"code":"BAD_REQUEST","message":"email_verification_required"}}',
    '{"status":"error","error":{"code":"BAD_REQUEST","message":"email_verification_required","mess\\u0061ge":"email_verification_required"}}',
    JSON.stringify({
      status: "error",
      error: {
        code: "BAD_REQUEST",
        message: examples[0][1],
        details: { message: examples[1][1] },
      },
    }),
  ])(
    "keeps malformed/HTML/deep/duplicate/unknown body generic %#",
    async source => {
      const reader = mockReader([new TextEncoder().encode(source)]);
      const h = adapter(() => fakeResponse(reader).response);
      expect(await h.run()).toEqual(generic);
      expect(h.posts()).toHaveLength(1);
      expect(reader.releaseLock).toHaveBeenCalledTimes(1);
    }
  );
  it("rejects malformed UTF8 rather than replacing bytes", async () => {
    const reader = mockReader([
      Uint8Array.from([0xff, ...encoded(envelope(examples[0][1]))]),
    ]);
    expect(await adapter(() => fakeResponse(reader).response).run()).toEqual(
      generic
    );
  });
  it.each([
    "none",
    "body-getter",
    "getReader",
    "read-sync",
    "read-reject",
    "cancel-throw",
    "cancel-reject",
    "cancel-hang",
    "release-throw",
  ] as const)(
    "retains known HTTP400 when inspection breaks: %s",
    async mode => {
      const reader = mockReader([padded(8193)]);
      if (mode === "read-sync")
        reader.read.mockImplementation(() => {
          throw new Error(privateValue);
        });
      if (mode === "read-reject")
        reader.read.mockReset().mockRejectedValue(new Error(privateValue));
      if (mode === "cancel-throw")
        reader.cancel.mockImplementation(() => {
          throw new Error(privateValue);
        });
      if (mode === "cancel-reject")
        reader.cancel.mockRejectedValue(new Error(privateValue));
      if (mode === "cancel-hang")
        reader.cancel.mockImplementation(() => new Promise(() => {}));
      if (mode === "release-throw")
        reader.releaseLock.mockImplementation(() => {
          throw new Error(privateValue);
        });
      const r = fakeResponse(reader);
      if (mode === "getReader")
        r.getReader.mockImplementation(() => {
          throw new Error(privateValue);
        });
      if (mode === "none")
        Object.defineProperty(r.response, "body", { value: null });
      if (mode === "body-getter")
        Object.defineProperty(r.response, "body", {
          get() {
            throw new Error(privateValue);
          },
        });
      const h = adapter(() => r.response);
      expect(await h.run()).toEqual(generic);
      expect(h.posts()).toHaveLength(1);
      expect(r.forbidden).not.toHaveBeenCalled();
    }
  );
  it.each([
    "read-hang",
    "cancel-hang",
    "read-abort-reject",
    "late-read",
  ] as const)(
    "preserves HTTP400 at original five-second deadline and cleans up: %s",
    async mode => {
      vi.useFakeTimers();
      let late!: (value: unknown) => void;
      const reader = mockReader();
      reader.read.mockReset().mockImplementation(
        () =>
          new Promise(resolve => {
            late = resolve;
          })
      );
      if (mode === "cancel-hang")
        reader.cancel.mockImplementation(() => new Promise(() => {}));
      const h = adapter(init => {
        if (mode === "read-abort-reject")
          reader.read
            .mockReset()
            .mockImplementation(
              () =>
                new Promise((_resolve, reject) =>
                  init.signal!.addEventListener("abort", () =>
                    reject(new DOMException(privateValue, "AbortError"))
                  )
                )
            );
        return fakeResponse(reader).response;
      });
      let settled = false;
      const pending = h.run().then(result => {
        settled = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(4999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const result = await pending;
      expect(result).toEqual(generic);
      expect(h.posts()).toHaveLength(1);
      expect(reader.cancel).toHaveBeenCalledTimes(1);
      expect(reader.releaseLock).toHaveBeenCalledTimes(1);
      expect(h.fetch.mock.calls.at(-1)![1]!.signal!.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      if (mode === "late-read") {
        late({ done: false, value: encoded(envelope(examples[0][1])) });
        await vi.advanceTimersByTimeAsync(0);
        expect(result).toEqual(generic);
        expect(reader.read).toHaveBeenCalledTimes(1);
      }
    }
  );
  it("does not restart the deadline when HTTP400 arrives at 4999ms", async () => {
    vi.useFakeTimers();
    let respond!: (value: Response) => void;
    const reader = mockReader();
    reader.read.mockReset().mockImplementation(() => new Promise(() => {}));
    const h = adapter(
      () =>
        new Promise(resolve => {
          respond = resolve;
        })
    );
    const pending = h.run();
    await vi.advanceTimersByTimeAsync(4999);
    respond(fakeResponse(reader).response);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual(generic);
    expect(h.posts()).toHaveLength(1);
    expect(reader.cancel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not treat a late HTTP400 as known before fetch timed out", async () => {
    vi.useFakeTimers();
    let respond!: (value: Response) => void;
    const h = adapter(
      () =>
        new Promise(resolve => {
          respond = resolve;
        })
    );
    const pending = h.run();
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect(result).toMatchObject({
      code: "UNCERTAIN",
      uncertain: true,
      diagnostic: { stage: "create", reason: "timeout" },
    });
    const reader = mockReader([encoded(envelope(examples[0][1]))]);
    const r = fakeResponse(reader);
    respond(r.response);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.bodyCancel).toHaveBeenCalledTimes(1);
    expect(r.getReader).not.toHaveBeenCalled();
    expect(h.posts()).toHaveLength(1);
  });
  it.each([401, 403, 404, 408, 409, 429, 500, 503])(
    "leaves non-400 create bodies unread at %i",
    async status => {
      const reader = mockReader([encoded(envelope(examples[0][1]))]);
      const r = fakeResponse(reader, status);
      const h = adapter(() => r.response);
      const result = await h.run();
      expect(result).not.toHaveProperty("diagnostic.rejectionCode");
      expect(r.getReader).not.toHaveBeenCalled();
      expect(r.bodyCancel).toHaveBeenCalledTimes(1);
      expect(r.forbidden).not.toHaveBeenCalled();
      expect(h.posts()).toHaveLength(1);
    }
  );
  it.each(["account", "event_type"] as const)(
    "leaves %s preflight 400 body unread with zero POSTs",
    async stage => {
      const reader = mockReader([encoded(envelope(examples[0][1]))]);
      const r = fakeResponse(reader);
      const h = adapter(() => r.response, stage);
      const result = await h.run();
      expect(result).toMatchObject({
        code: "INVALID_INPUT",
        diagnostic: { stage, httpStatus: 400 },
      });
      expect(result).not.toHaveProperty("diagnostic.rejectionCode");
      expect(r.getReader).not.toHaveBeenCalled();
      expect(r.bodyCancel).toHaveBeenCalledTimes(1);
      expect(h.posts()).toHaveLength(0);
    }
  );
  it.each(["slots", "get", "reconcile"] as const)(
    "does not inspect downstream 400 on %s",
    async method => {
      const r = fakeResponse(mockReader([encoded(envelope(examples[0][1]))]));
      const h = adapter(() => r.response);
      const result =
        method === "slots"
          ? await h.provider.getBookableSlots({
              ...input,
              end: "2026-12-10T10:15:00.000Z",
            })
          : method === "get"
            ? await h.provider.getBooking({ ...input, bookingUid: "synthetic" })
            : await h.provider.reconcileOperation({
                ...input,
                end: "2026-12-10T10:15:00.000Z",
              });
      expect(result).toEqual({
        ok: false,
        code: "INVALID_INPUT",
        message: "Invalid staff-call request.",
        uncertain: false,
      });
      expect(r.getReader).not.toHaveBeenCalled();
      expect(r.bodyCancel).toHaveBeenCalledTimes(1);
      expect(h.posts()).toHaveLength(0);
    }
  );
  it.each(["cancel", "reschedule"] as const)(
    "does not inspect downstream write 400 on %s",
    async method => {
      const r = fakeResponse(mockReader([encoded(envelope(examples[0][1]))]));
      const h = adapter(init =>
        init.method === "POST"
          ? r.response
          : success({
              id: 1001,
              uid: "synthetic",
              eventType: { id: 11 },
              eventTypeId: 11,
              hosts: [{ id: 123 }],
              status: "accepted",
              start: input.start,
              end: "2026-12-10T10:15:00.000Z",
              duration: 15,
              attendees: [person],
              metadata: {
                jltNamespace: "jlt-staff-calls",
                jltHostUserId: "42",
                jltCallId: "7",
                jltParticipantId: "9",
                jltOperationId: input.operationId,
                jltAppointmentType: "support",
              },
            })
      );
      const link = { ...input, bookingUid: "synthetic" };
      const result =
        method === "cancel"
          ? await h.provider.cancelBooking(link, "meeting", h.guard)
          : await h.provider.rescheduleBooking(link, input.start, h.guard);
      expect(result).toEqual({
        ok: false,
        code: "INVALID_INPUT",
        message: "Invalid staff-call request.",
        uncertain: false,
      });
      expect(r.getReader).not.toHaveBeenCalled();
      expect(r.bodyCancel).toHaveBeenCalledTimes(1);
      expect(r.forbidden).not.toHaveBeenCalled();
      expect(h.posts()).toHaveLength(1);
      expect(h.fetch).toHaveBeenCalledTimes(4);
      expect(h.guard).toHaveBeenCalledTimes(1);
    }
  );
  it("bounds empty chunks instead of allowing an infinite microtask stream", async () => {
    const reader = mockReader();
    reader.read
      .mockReset()
      .mockResolvedValue({ done: false, value: new Uint8Array() });
    const h = adapter(() => fakeResponse(reader).response);
    expect(await h.run()).toEqual(generic);
    expect(reader.read).toHaveBeenCalledTimes(8193);
    expect(reader.cancel).toHaveBeenCalledTimes(1);
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
    expect(h.posts()).toHaveLength(1);
  });
  it("handles a direct abort during inspection and removes its listener", async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const reader = mockReader();
    reader.read.mockReset().mockImplementation(() => new Promise(() => {}));
    const pending = inspectStaffCallRejection(
      fakeResponse(reader).response.body,
      controller.signal
    );
    controller.abort();
    expect(await pending).toBeNull();
    expect(reader.cancel).toHaveBeenCalledTimes(1);
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });
  it("cancels already-aborted best-effort streams without acquiring a reader", async () => {
    const r = fakeResponse(mockReader());
    const controller = new AbortController();
    controller.abort();
    expect(
      await inspectStaffCallRejection(r.response.body, controller.signal)
    ).toBeNull();
    expect(r.getReader).not.toHaveBeenCalled();
    expect(r.bodyCancel).toHaveBeenCalledTimes(1);
  });
});
