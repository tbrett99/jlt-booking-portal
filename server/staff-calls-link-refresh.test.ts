import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const mocks = vi.hoisted(() => ({
  db: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  cancel: vi.fn(),
  reschedule: vi.fn(),
  scan: vi.fn(),
  slots: vi.fn(),
  verify: vi.fn(),
  selfHosts: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: mocks.db }));
vi.mock("./staff-calls-provider", () => ({
  configuredStaffCallAppointmentTypes: () => undefined,
  configuredStaffCallDuration: () => undefined,
  StaffCallsProvider: class {
    getBooking = mocks.get;
    createBooking = mocks.create;
    cancelBooking = mocks.cancel;
    rescheduleBooking = mocks.reschedule;
    reconcileOperation = mocks.scan;
    getBookableSlots = mocks.slots;
  },
  verifyStaffCallWebhook: mocks.verify,
  configuredSelfServiceHostIds: mocks.selfHosts,
}));
import {
  handleStaffCallsWebhook,
  reconcileStaffCallsBatch,
} from "./staff-calls-service";

// Focused version of staff-calls.test.ts's SQL-aware in-memory ORM: predicates
// apply before limits, reads are cloned, and refreshes use real transaction seams.
const dialect = new MySqlDialect();
const now = new Date("2026-12-03T14:00:00Z");
const start = new Date("2026-12-03T15:00:00Z");
const end = new Date("2026-12-03T15:30:00Z");
const oldUrl = "https://meet.example.test/old";
const newUrl = "https://meet.example.test/verified";
const requestId = "11111111-1111-4111-8111-111111111111";
type Row = Record<string, any>;
let tables: Record<string, Row[]>;
let writes: { table: string; record: Row; tx: boolean }[];
let depth = 0;
let protectedParticipant: Row;
const clone = <T>(value: T): T => structuredClone(value);

function matches(table: string, row: Row, predicate: any) {
  if (!predicate) return true;
  const q = dialect.sqlToQuery(predicate);
  const comparisons =
    /`([^`]+)`\.`([^`]+)`\s*(=|<>|>=|<=|>|<|in)\s*(\?|\([^)]*\))/gi;
  let match;
  while ((match = comparisons.exec(q.sql))) {
    if (match[1] !== table) continue;
    const offset = (q.sql.slice(0, match.index).match(/\?/g) ?? []).length;
    const count = (match[4].match(/\?/g) ?? []).length;
    const values = q.params.slice(offset, offset + count);
    const value = row[match[2]];
    const target =
      value instanceof Date && typeof values[0] === "string"
        ? new Date(values[0].replace(" ", "T") + "Z")
        : values[0];
    const operator = match[3].toLowerCase();
    if (operator === "in" && !values.includes(value)) return false;
    if (operator === "=" && value !== target) return false;
    if (operator === "<>" && value === target) return false;
    if (operator === "<" && !(value < target)) return false;
    if (operator === ">" && !(value > target)) return false;
    if (operator === "<=" && !(value <= target)) return false;
    if (operator === ">=" && !(value >= target)) return false;
  }
  const nulls = /`([^`]+)`\.`([^`]+)`\s+is\s+(not\s+)?null/gi;
  while ((match = nulls.exec(q.sql))) {
    if (match[1] !== table) continue;
    if (match[3] ? row[match[2]] == null : row[match[2]] != null) return false;
  }
  return true;
}

function fakeDb(tx = false): any {
  return {
    select(selection?: Row) {
      let table = "";
      let predicate: any;
      let limit = Infinity;
      let ordering: string[] = [];
      const builder: any = {
        from(t: any) {
          table = getTableName(t);
          return builder;
        },
        leftJoin() {
          return builder;
        },
        where(p: any) {
          predicate = p;
          return builder;
        },
        orderBy(...args: any[]) {
          ordering = args.map(
            a =>
              /`[^`]+`\.`([^`]+)`/.exec(dialect.sqlToQuery(a).sql)?.[1] ?? "id"
          );
          return builder;
        },
        limit(n: number) {
          limit = n;
          return builder;
        },
        for() {
          expect(tx).toBe(true);
          return builder;
        },
        then(resolve: any, reject: any) {
          const rows = tables[table]
            .filter(row => matches(table, row, predicate))
            .sort((a, b) => {
              for (const key of ordering) {
                if (a[key] < b[key]) return -1;
                if (a[key] > b[key]) return 1;
              }
              return a.id - b.id;
            })
            .slice(0, limit)
            .map(row =>
              selection
                ? Object.fromEntries(
                    Object.entries(selection).map(([key, column]) => [
                      key,
                      clone(
                        ["archiveId", "businessId", "crmStatus"].includes(key)
                          ? (row[key] ?? null)
                          : (row[column?.name] ?? row[key] ?? null)
                      ),
                    ])
                  )
                : clone(row)
            );
          return Promise.resolve(rows).then(resolve, reject);
        },
      };
      return builder;
    },
    update(t: any) {
      const table = getTableName(t);
      return {
        set(record: Row) {
          return {
            where: async (predicate: any) => {
              for (const row of tables[table])
                if (matches(table, row, predicate))
                  Object.assign(row, clone(record));
              writes.push({ table, record: clone(record), tx });
              return [{ affectedRows: 1 }];
            },
          };
        },
      };
    },
    insert(t: any) {
      const table = getTableName(t);
      return {
        values(record: Row) {
          const row = {
            id: tables[table].length + 1,
            ...(table === "staff_call_webhook_inbox"
              ? { state: "received", processedAt: null }
              : {}),
            ...clone(record),
          };
          tables[table].push(row);
          writes.push({ table, record: clone(record), tx });
          return {
            $returningId: async () => [{ id: row.id }],
            then: (resolve: any) => Promise.resolve().then(resolve),
          };
        },
      };
    },
    async transaction(fn: any) {
      expect(depth).toBe(0);
      const before = clone(tables);
      depth++;
      try {
        return await fn(fakeDb(true));
      } catch (error) {
        tables = before;
        throw error;
      } finally {
        depth--;
      }
    },
  };
}

function event(overrides: Row = {}) {
  return {
    receiptHash: "a".repeat(64),
    event: "BOOKING_CREATED",
    createdAt: now.toISOString(),
    appointmentType: "development",
    bookingUid: "booking31",
    eventTypeId: 42,
    hostUserId: 7,
    start: start.toISOString(),
    end: end.toISOString(),
    identity: { callId: 31, participantId: 51, operationId: requestId },
    ...overrides,
  };
}

beforeEach(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    delete process.env[key];
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected live network request");
    })
  );
  depth = 0;
  writes = [];
  const user = (id: number) => ({
    id,
    name: `Person ${id}`,
    role: "agent",
    isActive: true,
    mustChangePassword: false,
    portalStatus: "active",
    crmStatus: "active",
    archiveId: null,
    businessId: null,
  });
  tables = {
    users: [user(7), user(12), user(8)],
    staff_role_assignments: [
      { id: 1, userId: 7, staffRole: "agent_engagement", isActive: true },
      { id: 2, userId: 8, staffRole: "agent_engagement", isActive: true },
    ],
    staff_calls: [
      {
        id: 31,
        hostUserId: 7,
        reasonKey: "business_review",
        reasonExplanation: null,
        format: "one_to_one",
        status: "booked",
        startAt: start,
        endAt: end,
        providerBookingUid: "booking31",
        providerBookingId: "99",
        providerEventTypeId: "42",
        providerHostId: "7",
        meetingUrl: oldUrl,
        version: 4,
        activeOperationId: null,
        bookedAt: now,
        createdById: 7,
        createdAt: now,
        updatedAt: now,
      },
    ],
    staff_call_participants: [
      {
        id: 51,
        callId: 31,
        agentId: 12,
        status: "active",
        attendance: "no_show",
        outcome: "no_contact",
        privateNotes: "Existing private notes",
        sharedSummary: "Existing shared summary",
        sharedAt: now,
        version: 6,
        providerSeatUid: null,
        bookedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ],
    staff_call_operations: [
      {
        id: 71,
        requestId,
        actorId: 7,
        callId: 31,
        kind: "book",
        state: "succeeded",
        payload: { appointmentType: "development" },
        result: null,
        updatedAt: now,
      },
    ],
    staff_call_history: [],
    staff_call_webhook_inbox: [],
  };
  protectedParticipant = clone(tables.staff_call_participants[0]);
  mocks.db.mockImplementation(async () => {
    expect(depth).toBe(0);
    return fakeDb();
  });
  mocks.selfHosts.mockReturnValue([7]);
  mocks.verify.mockReturnValue({ ok: true, ignored: false, value: event() });
  mocks.get.mockImplementation(async link => ({
    ok: true,
    value: {
      ...link,
      eventTypeId: 42,
      status: "accepted",
      start: start.toISOString(),
      end: end.toISOString(),
      meetingUrl: newUrl,
    },
  }));
});

afterEach(() => {
  for (const method of [
    mocks.create,
    mocks.cancel,
    mocks.reschedule,
    mocks.scan,
    mocks.slots,
  ])
    expect(method).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(tables.staff_call_participants[0]).toEqual(protectedParticipant);
  expect(writes.filter(w => w.table === "staff_call_participants")).toEqual([]);
  for (const write of writes) {
    expect([
      "staff_calls",
      "staff_call_history",
      "staff_call_operations",
      "staff_call_webhook_inbox",
    ]).toContain(write.table);
    if ("meetingUrl" in write.record || write.table === "staff_call_history")
      expect(write.tx).toBe(true);
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const paths = ["worker", "webhook"] as const;
async function refresh(path: (typeof paths)[number]) {
  if (path === "worker")
    return reconcileStaffCallsBatch({ limit: 1, deadlineMs: 1000 });
  const result = await handleStaffCallsWebhook(Buffer.from("{}"), {
    "x-cal-signature-256": "mocked-offline-signature",
  });
  expect(result.status).toBe(202);
  return result;
}
function expectNoLinkChange() {
  expect(tables.staff_calls[0]).toMatchObject({
    meetingUrl: oldUrl,
    version: 4,
  });
  expect(tables.staff_call_history).toEqual([]);
  expect(
    writes.filter(w => w.table === "staff_calls" && "meetingUrl" in w.record)
  ).toEqual([]);
}

describe.each(paths)("verified link-only refresh via exported %s", path => {
  it.each([
    {
      label: "missing to known HTTPS",
      before: null,
      after: newUrl,
      changed: true,
    },
    {
      label: "changed HTTPS URL",
      before: oldUrl,
      after: newUrl,
      changed: true,
    },
    {
      label: "unchanged HTTPS URL",
      before: oldUrl,
      after: oldUrl,
      changed: false,
    },
    {
      label: "unchanged unavailable URL",
      before: null,
      after: null,
      changed: false,
    },
    {
      label: "verified null keeps existing after-state clearing semantics",
      before: oldUrl,
      after: null,
      changed: true,
    },
  ])(
    "$label without changing time, status, UID or attendance",
    async ({ before, after, changed }) => {
      tables.staff_calls[0].meetingUrl = before;
      const original = clone(tables.staff_calls[0]);
      const read = mocks.get.getMockImplementation()!;
      mocks.get.mockImplementation(async link => {
        const result = await read(link);
        result.value.meetingUrl = after;
        return result;
      });
      await refresh(path);
      expect(mocks.get).toHaveBeenCalledTimes(1);
      expect(mocks.get).toHaveBeenCalledWith(
        expect.objectContaining({
          callId: 31,
          participantId: 51,
          hostUserId: 7,
          operationId: requestId,
          bookingUid: "booking31",
          appointmentType: "development",
        })
      );
      expect(tables.staff_calls[0]).toEqual({
        ...original,
        meetingUrl: after,
        version: changed ? 5 : 4,
      });
      const history = tables.staff_call_history;
      expect(history).toHaveLength(changed ? 1 : 0);
      if (changed) {
        expect(history[0]).toMatchObject({
          action: "provider.refreshed",
          actorId: null,
          callId: 31,
          beforeState: { meetingUrl: before, version: 4 },
          afterState: { meetingUrl: after, version: 5 },
        });
        await refresh(path);
        expect(tables.staff_calls[0].version).toBe(5);
        expect(history).toHaveLength(1);
      }
    }
  );

  it.each([
    ["call identity", { callId: 999 }],
    ["participant identity", { participantId: 999 }],
    ["host identity", { hostUserId: 999 }],
    ["original operation proof", { operationId: "unrelated" }],
    ["stale booking UID", { bookingUid: "stale-booking" }],
    ["event type", { eventTypeId: 999 }],
    ["appointment profile", { appointmentType: "support" }],
    ["profile duration", { end: "2026-12-03T15:15:00Z" }],
  ])("never saves a URL with mismatched %s", async (_label, overrides) => {
    const read = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async link => {
      const result = await read(link);
      Object.assign(result.value, overrides);
      return result;
    });
    await refresh(path);
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expectNoLinkChange();
  });

  it("retains the old link when the provider read is unavailable", async () => {
    mocks.get.mockResolvedValue({
      ok: false,
      code: "UNAVAILABLE",
      uncertain: false,
    });
    await refresh(path);
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expectNoLinkChange();
  });

  it.each([
    "revoked host",
    "revoked original actor",
    "changed diary scope",
    "revoked during read",
  ])("cannot save a link after %s", async reason => {
    if (reason === "revoked host") tables.users[0].isActive = false;
    if (reason === "revoked original actor") {
      tables.staff_call_operations[0].actorId = 8;
      tables.users[2].isActive = false;
    }
    if (reason === "changed diary scope")
      tables.staff_call_operations[0].actorId = 8;
    if (reason === "revoked during read") {
      const read = mocks.get.getMockImplementation()!;
      mocks.get.mockImplementation(async link => {
        const result = await read(link);
        tables.users[0].isActive = false;
        return result;
      });
    }
    if (path === "webhook") {
      const response = await handleStaffCallsWebhook(Buffer.from("{}"), {});
      expect(response.status).toBe(503);
    } else await refresh(path);
    expect(mocks.get).toHaveBeenCalledTimes(
      reason === "revoked during read" ? 1 : 0
    );
    expectNoLinkChange();
  });

  it("does not override a call owned by a local operation", async () => {
    tables.staff_calls[0].activeOperationId = 900;
    await refresh(path);
    expect(mocks.get).not.toHaveBeenCalled();
    expectNoLinkChange();
  });
});

describe("webhook linkage and worker selection remain strict", () => {
  it.each([
    ["stale UID without a rooted predecessor", { bookingUid: "stale-booking" }],
    ["out-of-scope host", { hostUserId: 8 }],
    ["out-of-scope event type", { eventTypeId: 999 }],
    ["out-of-scope appointment", { appointmentType: "support" }],
    [
      "out-of-scope participant",
      { identity: { callId: 31, participantId: 999, operationId: requestId } },
    ],
    [
      "out-of-scope operation",
      { identity: { callId: 31, participantId: 51, operationId: "unrelated" } },
    ],
  ])("does not trust a signed receipt with %s", async (_label, overrides) => {
    mocks.verify.mockReturnValue({
      ok: true,
      ignored: false,
      value: event(overrides),
    });
    await refresh("webhook");
    expect(mocks.get).not.toHaveBeenCalled();
    expectNoLinkChange();
  });

  it("does not save a webhook link with a mismatched booking kind", async () => {
    const read = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async link => {
      const result = await read(link);
      result.value.kind = "group";
      return result;
    });
    await refresh("webhook");
    expectNoLinkChange();
  });

  it.each([
    [
      "older than the existing seven-day lookback",
      {
        startAt: new Date("2026-11-24T15:00:00Z"),
        endAt: new Date("2026-11-24T15:30:00Z"),
      },
    ],
    [
      "beyond the existing 31-day horizon",
      {
        startAt: new Date("2027-01-05T15:00:00Z"),
        endAt: new Date("2027-01-05T15:30:00Z"),
      },
    ],
    ["outside existing lifecycle statuses", { status: "pending" }],
    ["missing known provider linkage", { providerBookingUid: null }],
  ])("worker does not backfill calls %s", async (_label, overrides) => {
    Object.assign(tables.staff_calls[0], overrides);
    await refresh("worker");
    expect(mocks.get).not.toHaveBeenCalled();
    expectNoLinkChange();
  });
});

describe("group link refresh retains the existing whole-cohort proof boundary", () => {
  function groupSeed() {
    tables.staff_calls[0].format = "group";
    tables.staff_call_participants[0].providerSeatUid = "seat-51";
    protectedParticipant = clone(tables.staff_call_participants[0]);
    tables.staff_call_participants.push({
      ...clone(protectedParticipant),
      id: 52,
      agentId: 13,
      providerSeatUid: "seat-52",
    });
  }

  it.each([null, oldUrl])(
    "worker persists a link-only group URL from %s only after both exact seats are verified",
    async before => {
      groupSeed();
      tables.staff_calls[0].meetingUrl = before;
      const participants = clone(tables.staff_call_participants);
      await reconcileStaffCallsBatch({ limit: 2 });
      expect(mocks.get).toHaveBeenCalledTimes(2);
      expect(mocks.get).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "group",
          invitedParticipantIds: [51, 52],
          knownSeats: [
            { participantId: 51, seatUid: "seat-51" },
            { participantId: 52, seatUid: "seat-52" },
          ],
        })
      );
      expect(tables.staff_calls[0]).toMatchObject({
        meetingUrl: newUrl,
        version: 5,
      });
      expect(tables.staff_call_history).toHaveLength(1);
      expect(tables.staff_call_history[0]).toMatchObject({
        action: "provider.refreshed",
      });
      await reconcileStaffCallsBatch({ limit: 2 });
      expect(tables.staff_calls[0].version).toBe(5);
      expect(tables.staff_call_history).toHaveLength(1);
      expect(tables.staff_call_participants).toEqual(participants);
    }
  );

  it("worker cannot persist a link from an incomplete bounded group proof", async () => {
    groupSeed();
    await reconcileStaffCallsBatch({ limit: 1 });
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expectNoLinkChange();
  });

  it("worker cannot persist a link from a mismatched group seat", async () => {
    groupSeed();
    const read = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async link => {
      const result = await read(link);
      if (link.participantId === 52) result.value.seatUid = "wrong-seat";
      return result;
    });
    await reconcileStaffCallsBatch({ limit: 2 });
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expectNoLinkChange();
  });

  it("seat-scoped webhook does not promote one verified seat URL to the whole group", async () => {
    groupSeed();
    mocks.verify.mockReturnValue({
      ok: true,
      ignored: false,
      value: event({ seatUid: "seat-51" }),
    });
    await refresh("webhook");
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expectNoLinkChange();
  });
});
