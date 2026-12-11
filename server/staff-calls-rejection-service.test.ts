// Synthetic rejection integration tests; offline actual-router/ORM harness copied from staff-calls-operation-diagnostics.test.ts.
// No database or live provider access; only new rejection-code cases below.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { User } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";
const mocks = vi.hoisted(() => ({
  db: vi.fn(),
  slots: vi.fn(),
  status: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  cancel: vi.fn(),
  reschedule: vi.fn(),
  scan: vi.fn(),
  verify: vi.fn(),
  selfHosts: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: mocks.db }));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: vi.fn(async () => null),
  assertBusinessStaffRouteAllowed: vi.fn(async () => undefined),
}));
vi.mock("./staff-calls-provider", () => ({
  configuredStaffCallAppointmentTypes: () => undefined,
  configuredStaffCallDuration: () => undefined,
  StaffCallsProvider: class {
    getConnectionStatus = mocks.status;
    getBookableSlots = mocks.slots;
    createBooking = mocks.create;
    getBooking = mocks.get;
    cancelBooking = mocks.cancel;
    rescheduleBooking = mocks.reschedule;
    reconcileOperation = mocks.scan;
  },
  verifyStaffCallWebhook: mocks.verify,
  configuredSelfServiceHostIds: mocks.selfHosts,
}));
import { staffCallsRouter } from "./staff-calls-router";
import {
  STAFF_CALL_REJECTION_CODES,
  staffCallErrorMessage,
} from "../shared/staff-call-errors";

const dialect = new MySqlDialect();
let tables: Record<string, any[]>;
let writes: { table: string; record: any; type: string; tx: boolean }[];
let queries: string[];
let transactionDepth = 0;
let transactionOptions: any[];
let afterCommit: (() => void) | undefined;
let afterHostLock: (() => void) | undefined;
let locks: string[];
const start = new Date("2090-01-02T12:00:00Z"),
  end = new Date("2090-01-02T12:30:00Z");
const ended = new Date("2020-01-02T12:30:00Z");
const requestId = "11111111-1111-4111-8111-111111111111";
const clone = (v: any): any =>
  v instanceof Date
    ? new Date(v)
    : Array.isArray(v)
      ? v.map(clone)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]))
        : v;
function eligible(id: number, role = "agent") {
  return {
    id,
    name: `Person ${id}`,
    email: `p${id}@example.test`,
    role,
    isActive: true,
    mustChangePassword: false,
    portalStatus: "active",
    crmStatus: "active",
    archiveId: null,
    businessId: null,
  };
}
function call(overrides: any = {}) {
  return {
    id: 31,
    hostUserId: 7,
    reasonKey: "business_review",
    reasonExplanation: null,
    format: "one_to_one",
    startAt: new Date("2020-01-02T12:00:00Z"),
    endAt: ended,
    status: "booked",
    version: 1,
    activeOperationId: null,
    providerBookingUid: "booking31",
    providerBookingId: "99",
    providerEventTypeId: "42",
    providerHostId: "7",
    meetingUrl: null,
    bookedAt: ended,
    createdById: 7,
    createdAt: ended,
    updatedAt: ended,
    ...overrides,
  };
}
function participant(overrides: any = {}) {
  return {
    id: 51,
    callId: 31,
    agentId: 12,
    attendance: "awaiting",
    outcome: null,
    privateNotes: null,
    sharedSummary: null,
    sharedAt: null,
    status: "active",
    version: 1,
    providerSeatUid: null,
    bookedAt: ended,
    createdAt: ended,
    updatedAt: ended,
    ...overrides,
  };
}
function matches(table: string, row: any, predicate: any) {
  if (!predicate) return true;
  const q = dialect.sqlToQuery(predicate);
  queries.push(q.sql);
  let pi = 0;
  let good = true;
  const regex =
    /`([^`]+)`\.`([^`]+)`\s*(=|<>|>=|<=|>|<|in)\s*(\? |\?|\([^)]*\))/gi;
  let m;
  while ((m = regex.exec(q.sql))) {
    const count = (m[4].match(/\?/g) || []).length;
    const values = q.params.slice(
      (q.sql.slice(0, m.index).match(/\?/g) || []).length,
      (q.sql.slice(0, m.index).match(/\?/g) || []).length + count
    );
    pi += count;
    if (m[1] !== table) continue;
    const value = row[m[2]];
    // MySqlDialect encodes timestamp parameters as UTC SQL strings; compare
    // them as dates as the real database does, not Date > string (NaN).
    const target =
      value instanceof Date && typeof values[0] === "string"
        ? new Date(values[0].replace(" ", "T") + "Z")
        : values[0];
    if (m[3].toLowerCase() === "in") good &&= values.includes(value);
    else if (m[3] === "=") good &&= value === target;
    else if (m[3] === "<>") good &&= value !== target;
    else if (m[3] === "<") good &&= value < target;
    else if (m[3] === ">") good &&= value > target;
    else if (m[3] === "<=") good &&= value <= target;
    else good &&= value >= target;
  }
  // SQL eligibility must be evaluated before fake SELECT's limit, just as in MySQL.
  const nullPredicate = /`([^`]+)`\.`([^`]+)`\s+is\s+(not\s+)?null/gi;
  while ((m = nullPredicate.exec(q.sql))) {
    if (m[1] === table) good &&= m[3] ? row[m[2]] != null : row[m[2]] == null;
  }
  if (table === "users" && q.sql.includes("sc_merge"))
    good &&=
      !row.archiveId &&
      !row.businessId &&
      (!row.crmStatus || row.crmStatus === "active");
  return good;
}
function fakeDb(tx = false): any {
  return {
    select(selection?: any) {
      let table = "",
        pred: any,
        limit = 10000;
      let ordering: { key: string; desc: boolean }[] = [];
      let joinTable = "";
      let locked = false;
      let joinPredicate: any;
      const builder: any = {
        from(t: any) {
          table = getTableName(t);
          return builder;
        },
        leftJoin() {
          return builder;
        },
        innerJoin(t: any, p: any) {
          joinTable = getTableName(t);
          joinPredicate = p;
          return builder;
        },
        where(p: any) {
          pred = p;
          return builder;
        },
        orderBy(...args: any[]) {
          ordering = args.map(a => {
            const q = dialect.sqlToQuery(a).sql;
            return {
              key: /`[^`]+`\.`([^`]+)`/.exec(q)?.[1] ?? "id",
              desc: q.includes("desc"),
            };
          });
          return builder;
        },
        limit(n: number) {
          limit = n;
          return builder;
        },
        for() {
          locked = true;
          return builder;
        },
        groupBy() {
          return builder;
        },
        then(resolve: any, reject: any) {
          try {
            if (locked) {
              locks.push(table);
              if (tx && table === "users" && afterHostLock) {
                const hook = afterHostLock;
                afterHostLock = undefined;
                hook();
              }
            }
            let rows = tables[table].filter(r => matches(table, r, pred));
            if (joinTable === "staff_call_participants")
              rows = rows.flatMap(r =>
                tables[joinTable]
                  .filter(
                    p =>
                      p.callId === r.id &&
                      matches(joinTable, p, joinPredicate) &&
                      matches(joinTable, p, pred)
                  )
                  .map(p => ({
                    ...r,
                    ...Object.fromEntries(
                      Object.entries(p).map(([k, v]) => [`participant_${k}`, v])
                    ),
                  }))
              );
            rows = [...rows]
              .sort((a, b) => {
                for (const o of ordering) {
                  const x = a[o.key] ?? 0,
                    y = b[o.key] ?? 0;
                  if (x < y) return o.desc ? 1 : -1;
                  if (x > y) return o.desc ? -1 : 1;
                }
                return a.id - b.id;
              })
              .slice(0, limit);
            const result = rows.map(r => {
              if (!selection) return clone(r);
              const out: any = {};
              for (const [k, column] of Object.entries(selection) as any) {
                if (
                  k === "archiveId" ||
                  k === "businessId" ||
                  k === "crmStatus"
                )
                  out[k] = clone(r[k] ?? null);
                else if (k === "participantCount")
                  out[k] = tables.staff_call_participants.filter(
                    p => p.callId === r.id && p.status === "active"
                  ).length;
                else if (column?.name) {
                  const ct = column.table ? getTableName(column.table) : table;
                  out[k] =
                    ct === "staff_call_participants" && joinTable
                      ? clone(r[`participant_${column.name}`])
                      : clone(r[column.name]);
                } else out[k] = r[k];
              }
              return out;
            });
            return Promise.resolve(result).then(resolve, reject);
          } catch (e) {
            return Promise.reject(e).then(resolve, reject);
          }
        },
      };
      return builder;
    },
    insert(t: any) {
      const table = getTableName(t);
      return {
        values(value: any) {
          const records = Array.isArray(value) ? value : [value];
          const ids = records.map(record => {
            const id = Math.max(0, ...tables[table].map(r => r.id || 0)) + 1;
            let row = { id, ...clone(record) };
            if (table === "staff_calls")
              row = {
                ...call({
                  id,
                  status: "pending",
                  version: 1,
                  bookedAt: null,
                  providerBookingUid: null,
                  providerBookingId: null,
                  providerEventTypeId: null,
                  providerHostId: null,
                }),
                ...row,
              };
            if (table === "staff_call_participants")
              row = { ...participant({ id, bookedAt: null }), ...row };
            if (table === "staff_call_webhook_inbox")
              row = { state: "received", processedAt: null, ...row };
            if (table === "staff_call_operations")
              row = {
                participantId: null,
                result: null,
                lastError: null,
                ...row,
              };
            tables[table].push(row);
            writes.push({ table, record: clone(row), type: "insert", tx });
            return { id };
          });
          return {
            $returningId: async () => ids,
            then: (resolve: any) => Promise.resolve(undefined).then(resolve),
          };
        },
      };
    },
    update(t: any) {
      const table = getTableName(t);
      return {
        set(record: any) {
          return {
            where: async (pred: any) => {
              for (const row of tables[table])
                if (matches(table, row, pred))
                  Object.assign(row, clone(record));
              writes.push({ table, record: clone(record), type: "update", tx });
              return [{ affectedRows: 1 }];
            },
          };
        },
      };
    },
    async transaction(fn: any, options?: any) {
      transactionOptions.push(options);
      const before = clone(tables);
      transactionDepth++;
      try {
        const result = await fn(fakeDb(true));
        if (afterCommit) {
          const hook = afterCommit;
          afterCommit = undefined;
          hook();
        }
        return result;
      } catch (e) {
        tables = before;
        throw e;
      } finally {
        transactionDepth--;
      }
    },
  };
}
function caller(id = 7, role: User["role"] = "agent") {
  return staffCallsRouter.createCaller({
    user: { ...eligible(id, role) } as User,
    req: {},
    res: {},
  } as TrpcContext);
}
const bookingInput = () => ({
  requestId,
  hostUserId: 7,
  reasonKey: "business_review" as const,
  format: "one_to_one" as const,
  startAt: start,
  endAt: end,
  agentIds: [12],
});
beforeEach(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    delete process.env[key];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("Unexpected live network request");
    })
  );
  transactionOptions = [];
  afterCommit = undefined;
  afterHostLock = undefined;
  locks = [];
  vi.clearAllMocks();
  writes = [];
  queries = [];
  tables = {
    users: [eligible(7), eligible(12), eligible(20, "admin")],
    staff_role_assignments: [
      { id: 1, userId: 7, staffRole: "agent_engagement", isActive: true },
    ],
    agent_crm_profiles: [],
    agent_record_merges: [],
    business_staff_memberships: [],
    staff_calls: [],
    staff_call_participants: [],
    staff_call_operations: [],
    staff_call_history: [],
    staff_call_webhook_inbox: [],
    staff_call_action_sources: [],
    academy_action_plans: [],
    academy_action_plan_targets: [],
  };
  mocks.db.mockImplementation(async () => {
    if (transactionDepth) throw new Error("Global DB call inside transaction");
    return fakeDb();
  });
  mocks.selfHosts.mockReturnValue([]);
  mocks.status.mockResolvedValue({
    state: "READY",
    oneToOne: { ready: true },
    group: { ready: true, capacity: 10 },
  });
  mocks.slots.mockResolvedValue({
    ok: true,
    value: [
      {
        start: start.toISOString(),
        end: end.toISOString(),
        remainingSeats: 10,
      },
    ],
  });
  mocks.create.mockImplementation(async (input: any) => ({
    ok: true,
    value: {
      ...input,
      bookingUid: "b-new",
      providerBookingId: 99,
      eventTypeId: 42,
      provider: "cal.com",
      start: start.toISOString(),
      end: end.toISOString(),
      status: "accepted",
      ...(input.kind === "group"
        ? { seatUid: `seat-${input.participantId}` }
        : {}),
    },
  }));
  mocks.scan.mockResolvedValue({
    ok: true,
    value: { bookings: [], complete: true },
  });
});
const privateBody =
  "PRIVATE_PROVIDER_BODY Person 12 p12@example.test Bearer private-token";
const privateAgenda = "PRIVATE_AGENDA with confidential notes";
const httpDiagnostic = {
  stage: "create",
  reason: "http_error",
  httpStatus: 400,
} as const;
const legacyMessage = "Staff-calendar response could not be verified.";
const modes = ["admin", "self"] as const;
type Mode = (typeof modes)[number];
const selfInput = () => ({
  requestId,
  hostUserId: 7,
  appointmentType: "support" as const,
  reasonKey: "onboarding" as const,
  reasonExplanation: privateAgenda,
  startAt: start,
  endAt: new Date(start.getTime() + 15 * 60_000),
});
const adminInput = () => ({
  ...bookingInput(),
  reasonExplanation: privateAgenda,
});
const book = (mode: Mode) =>
  mode === "self"
    ? caller(12).selfBook(selfInput())
    : caller(20, "admin").book(adminInput());
const check = (mode: Mode) =>
  mode === "self"
    ? caller(12).selfReconcile({ requestId })
    : caller(20, "admin").reconcile({ requestId });
function successfulBooking(input: any, overrides: any = {}) {
  return {
    ...input,
    provider: "cal.com",
    providerBookingId: 99,
    providerHostUserId: 70,
    eventTypeId: 42,
    meetingUrl: "https://meet.example.test/private",
    bookingUid: "b-new",
    start: start.toISOString(),
    end: new Date(
      start.getTime() + (input.appointmentType === "support" ? 15 : 30) * 60_000
    ).toISOString(),
    status: "accepted",
    ...overrides,
  };
}
function providerCounts() {
  return [
    mocks.status,
    mocks.slots,
    mocks.create,
    mocks.get,
    mocks.scan,
    mocks.cancel,
    mocks.reschedule,
  ].map(fn => fn.mock.calls.length);
}
function failure(diagnostic: unknown, uncertain = false) {
  return {
    ok: false,
    code: "INVALID_PROVIDER_RESPONSE",
    message: privateBody,
    uncertain,
    diagnostic,
    body: privateBody,
    state: "succeeded",
  };
}

describe("rejection codes through the actual staff-call router and service (offline)", () => {
  beforeEach(() => {
    mocks.selfHosts.mockReturnValue([7]);
    mocks.status.mockResolvedValue({
      state: "READY",
      oneToOne: { ready: true },
      group: { ready: true, capacity: 10 },
      support: { ready: true, durationMinutes: 15 },
    });
    mocks.slots.mockImplementation(async (input: any) => ({
      ok: true,
      value: [
        {
          start: input.start,
          end: new Date(
            Date.parse(input.start) +
              (input.appointmentType === "support" ? 15 : 30) * 60_000
          ).toISOString(),
          remainingSeats: 10,
        },
      ],
    }));
    mocks.create.mockImplementation(async (input: any, guard: any) => {
      await guard();
      return { ok: true, value: successfulBooking(input) };
    });
  });

  it.each(
    modes.flatMap(mode =>
      STAFF_CALL_REJECTION_CODES.map(rejectionCode => ({ mode, rejectionCode }))
    )
  )(
    "$mode safely persists $rejectionCode and replays/checks its terminal UUID without new provider actions",
    async ({ mode, rejectionCode }) => {
      const diagnostic = { ...httpDiagnostic, rejectionCode };
      mocks.create.mockImplementation(async (_input: any, guard: any) => {
        await guard();
        return failure({
          ...diagnostic,
          body: privateBody,
          message: privateBody,
          attendee: { name: "Person 12", email: "p12@example.test" },
          agenda: privateAgenda,
          url: "https://private.example.test/token",
          headers: { authorization: "Bearer private-token" },
          state: "succeeded",
          status: "booked",
        });
      });
      const result = await book(mode);
      expect(result).toEqual({
        requestId,
        callId: 1,
        state: "failed",
        status: "cancelled",
        message: staffCallErrorMessage(diagnostic),
        diagnostic,
      });
      const operation = tables.staff_call_operations[0];
      expect(operation).toMatchObject({
        requestId,
        actorId: mode === "self" ? 12 : 20,
        kind: "book",
        state: "failed",
        lastError: staffCallErrorMessage(diagnostic),
      });
      expect(operation.result).toEqual({ diagnostic });
      expect(JSON.parse(JSON.stringify(operation.result))).toEqual({
        diagnostic,
      });
      expect(JSON.parse(JSON.stringify(result))).toEqual(result);
      expect(Object.keys(operation.result.diagnostic).sort()).toEqual([
        "httpStatus",
        "reason",
        "rejectionCode",
        "stage",
      ]);
      // Original request data is unchanged; only result/lastError receive safe facts.
      expect(operation.payload).toMatchObject({
        hostUserId: 7,
        agentIds: [12],
        reasonExplanation: privateAgenda,
      });
      expect(operation.payload.selfService).toBe(
        mode === "self" ? true : undefined
      );
      expect(tables.staff_calls[0]).toMatchObject({
        status: "cancelled",
        activeOperationId: null,
        providerBookingUid: null,
        providerBookingId: null,
        meetingUrl: null,
        bookedAt: null,
      });
      expect(tables.staff_call_participants[0]).toMatchObject({
        agentId: 12,
        status: "active",
        version: 1,
        bookedAt: null,
      });
      expect(tables.staff_call_history.at(-1).action).toBe("book.failed");
      const safe = JSON.stringify({
        response: result,
        result: operation.result,
        lastError: operation.lastError,
      });
      for (const secret of [
        privateBody,
        privateAgenda,
        "Person 12",
        "p12@example.test",
        "private-token",
        "private.example.test",
        '"headers":',
        '"attendee":',
      ])
        expect(safe).not.toContain(secret);
      expect(writes.every(write => write.tx)).toBe(true);
      const before = clone(tables),
        counts = providerCounts(),
        writeCount = writes.length,
        queryCount = queries.length;
      expect(await book(mode)).toEqual(result);
      expect(await check(mode)).toEqual(result);
      expect(queries.length).toBeGreaterThan(queryCount); // Fresh local authority checks remain.
      expect(tables).toEqual(before);
      expect(writes).toHaveLength(writeCount);
      expect(providerCounts()).toEqual(counts);
      expect(mocks.create).toHaveBeenCalledTimes(1);
      for (const fn of [
        mocks.get,
        mocks.scan,
        mocks.cancel,
        mocks.reschedule,
        fetch,
      ])
        expect(fn).not.toHaveBeenCalled();
    }
  );

  const malformedCodes: unknown[] = [
    undefined,
    null,
    false,
    true,
    400,
    [],
    ["required_email"],
    {},
    { code: "required_email" },
    "",
    "PRIVATE_PROVIDER_BODY",
    "REQUIRED_EMAIL",
    "required_email ",
    "required_email\nPRIVATE",
    "toString",
    "__proto__",
  ];
  it.each(
    malformedCodes.map((rejectionCode, index) => ({ rejectionCode, index }))
  )(
    "drops malformed/unknown rejection $index without discarding base HTTP 400",
    async ({ rejectionCode }) => {
      mocks.create.mockResolvedValue(
        failure({ ...httpDiagnostic, rejectionCode, rawBody: privateBody })
      );
      const result = await book("admin");
      expect(result).toEqual({
        requestId,
        callId: 1,
        state: "failed",
        status: "cancelled",
        diagnostic: httpDiagnostic,
        message: staffCallErrorMessage(httpDiagnostic),
      });
      expect(tables.staff_call_operations[0].result).toEqual({
        diagnostic: httpDiagnostic,
      });
      expect(tables.staff_call_operations[0].lastError).toBe(
        staffCallErrorMessage(httpDiagnostic)
      );
      expect(JSON.stringify(result)).not.toContain("PRIVATE");
      const counts = providerCounts(),
        writeCount = writes.length;
      expect(await book("admin")).toEqual(result);
      expect(await check("admin")).toEqual(result);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
      expect(mocks.create).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    { stage: "account", reason: "http_error", httpStatus: 400 },
    { stage: "event_type", reason: "http_error", httpStatus: 400 },
    { stage: "create", reason: "http_error", httpStatus: 401 },
    { stage: "create", reason: "http_error", httpStatus: 409 },
    { stage: "create", reason: "http_error", httpStatus: 422 },
    { stage: "create", reason: "http_error", httpStatus: 503 },
    { stage: "create", reason: "timeout" },
    { stage: "create", reason: "response_unverified" },
    { stage: "local_validation", reason: "invalid_title" },
  ])(
    "ignores a recognized code outside create/http_error/400, preserving base facts: %j",
    async base => {
      mocks.create.mockResolvedValue(
        failure({ ...base, rejectionCode: "required_email", body: privateBody })
      );
      const result = await book("admin");
      expect(result).toMatchObject({
        diagnostic: base,
        message: staffCallErrorMessage(base),
        state: "failed",
        status: "cancelled",
      });
      expect(result.diagnostic).not.toHaveProperty("rejectionCode");
      expect(tables.staff_call_operations[0].result).toEqual({
        diagnostic: base,
      });
      const counts = providerCounts();
      expect(await book("admin")).toEqual(result);
      expect(await check("admin")).toEqual(result);
      expect(providerCounts()).toEqual(counts);
    }
  );

  it.each(modes)(
    "%s rejection wording does not alter original uncertainty or lifecycle",
    async mode => {
      const diagnostic = {
        ...httpDiagnostic,
        rejectionCode: "slot_unavailable",
      };
      mocks.create.mockResolvedValue(failure(diagnostic, true));
      const result = await book(mode);
      expect(result).toMatchObject({
        state: "needs_recovery",
        status: "needs_recovery",
        diagnostic,
        message: staffCallErrorMessage(diagnostic),
      });
      expect(tables.staff_calls[0]).toMatchObject({
        activeOperationId: 1,
        providerBookingUid: null,
        bookedAt: null,
      });
      expect(tables.staff_call_operations[0].result).toEqual({ diagnostic });
      const counts = providerCounts(),
        writeCount = writes.length;
      expect(await book(mode)).toEqual(result);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
      expect(mocks.scan).not.toHaveBeenCalled();
    }
  );

  it.each(modes)(
    "%s reconstructs saved rejection facts without replaying surplus private data",
    async mode => {
      const diagnostic = { ...httpDiagnostic, rejectionCode: "invalid_email" };
      mocks.create.mockResolvedValue(failure(diagnostic));
      await book(mode);
      Object.assign(tables.staff_call_operations[0], {
        lastError: privateBody,
        result: {
          diagnostic: {
            ...diagnostic,
            rawBody: privateBody,
            privateAgenda,
            state: "succeeded",
            url: "https://private.example.test",
          },
        },
      });
      const counts = providerCounts(),
        writeCount = writes.length;
      const result = await book(mode);
      expect(result).toEqual({
        requestId,
        callId: 1,
        state: "failed",
        status: "cancelled",
        diagnostic,
        message: staffCallErrorMessage(diagnostic),
      });
      expect(await check(mode)).toEqual(result);
      expect(JSON.stringify(result)).not.toMatch(
        /PRIVATE|private\.example|rawBody|privateAgenda/
      );
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it.each(["unknown_private_code", { private: privateBody }])(
    "strips invalid rejection codes on stored replay but retains base 400: %j",
    async rejectionCode => {
      mocks.create.mockResolvedValue(failure(httpDiagnostic));
      await book("self");
      tables.staff_call_operations[0].result = {
        diagnostic: { ...httpDiagnostic, rejectionCode },
      };
      const counts = providerCounts(),
        writeCount = writes.length;
      const result = await book("self");
      expect(result).toMatchObject({
        diagnostic: httpDiagnostic,
        message: staffCallErrorMessage(httpDiagnostic),
      });
      expect(result.diagnostic).not.toHaveProperty("rejectionCode");
      expect(await check("self")).toEqual(result);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it.each(modes)(
    "%s rejection UUID cannot change actor or immutable payload",
    async mode => {
      mocks.create.mockResolvedValue(
        failure({ ...httpDiagnostic, rejectionCode: "booking_limit" })
      );
      await book(mode);
      const counts = providerCounts(),
        writeCount = writes.length;
      await expect(
        mode === "self"
          ? caller(12).selfBook({
              ...selfInput(),
              reasonKey: "business_review",
            })
          : caller(20, "admin").book({
              ...adminInput(),
              reasonKey: "onboarding",
            })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        mode === "self"
          ? caller(7).selfBook(selfInput())
          : caller(7).book(adminInput())
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it.each(["actor", "host", "host-grant", "self-opt-in", "self-participant"])(
    "saved rejection cannot bypass fresh replay/status authority: %s",
    async revoked => {
      mocks.create.mockResolvedValue(
        failure({ ...httpDiagnostic, rejectionCode: "required_custom_field" })
      );
      await book("self");
      if (revoked === "actor") tables.users[1].isActive = false;
      if (revoked === "host") tables.users[0].isActive = false;
      if (revoked === "host-grant") tables.staff_role_assignments = [];
      if (revoked === "self-opt-in") mocks.selfHosts.mockReturnValue([]);
      if (revoked === "self-participant")
        tables.staff_call_participants[0].agentId = 7;
      const counts = providerCounts(),
        writeCount = writes.length;
      await expect(book("self")).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(check("self")).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it("rejection markers do not cross self/managed or foreign-actor status boundaries", async () => {
    mocks.create.mockResolvedValue(
      failure({ ...httpDiagnostic, rejectionCode: "verification_required" })
    );
    await book("self");
    const counts = providerCounts(),
      writeCount = writes.length;
    await expect(caller(12).reconcile({ requestId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller(7).selfReconcile({ requestId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(providerCounts()).toEqual(counts);
    expect(writes).toHaveLength(writeCount);
  });

  it("final fresh-actor denial records no false rejection and reaches no simulated create action", async () => {
    const actions: string[] = [];
    mocks.create.mockImplementation(async (_input: any, guard: any) => {
      tables.users[1].isActive = false;
      await guard();
      actions.push("create");
      return failure({ ...httpDiagnostic, rejectionCode: "required_title" });
    });
    await expect(book("self")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(actions).toEqual([]);
    expect(tables.staff_call_operations[0]).toMatchObject({
      state: "pending",
      result: null,
      lastError: null,
    });
    expect(tables.staff_calls[0]).toMatchObject({
      status: "pending",
      activeOperationId: 1,
      bookedAt: null,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(modes)(
    "%s success excludes surplus rejection facts and retains its original booking snapshot",
    async mode => {
      const diagnostic = { ...httpDiagnostic, rejectionCode: "required_name" };
      let booking: any;
      mocks.create.mockImplementation(async (input: any) => {
        booking = successfulBooking(input);
        return { ok: true, value: booking, diagnostic };
      });
      const result = await book(mode);
      expect(result).toEqual({
        requestId,
        callId: 1,
        state: "succeeded",
        status: "booked",
        message: null,
      });
      expect(tables.staff_call_operations[0].result).toEqual(booking);
      expect(tables.staff_calls[0]).toMatchObject({
        status: "booked",
        activeOperationId: null,
        providerBookingUid: "b-new",
      });
      const counts = providerCounts(),
        writeCount = writes.length;
      expect(await book(mode)).toEqual(result);
      expect(await check(mode)).toEqual(result);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it.each(["pending", "succeeded"] as const)(
    "does not expose saved rejection markers on %s operations",
    async state => {
      await book("admin");
      Object.assign(tables.staff_call_operations[0], {
        state,
        lastError: null,
        result: {
          diagnostic: { ...httpDiagnostic, rejectionCode: "invalid_phone" },
        },
      });
      const counts = providerCounts(),
        writeCount = writes.length;
      const result = await book("admin");
      expect(result).toEqual({
        requestId,
        callId: 1,
        state,
        status: "booked",
        message: null,
      });
      expect(result).not.toHaveProperty("diagnostic");
      if (state === "succeeded") expect(await check("admin")).toEqual(result);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it.each(modes)(
    "%s old terminal requests remain generic without invented rejection details",
    async mode => {
      mocks.create.mockResolvedValue({
        ok: false,
        code: "PROVIDER_FAILURE",
        message: legacyMessage,
        uncertain: false,
      });
      const result = await book(mode);
      expect(result).toEqual({
        requestId,
        callId: 1,
        state: "failed",
        status: "cancelled",
        message: legacyMessage,
      });
      expect(tables.staff_call_operations[0].result).toBeNull();
      const counts = providerCounts(),
        writeCount = writes.length;
      expect(await book(mode)).toEqual(result);
      expect(await check(mode)).toEqual(result);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it("group rejection cannot replace exact seat/cursor progress with a one-to-one diagnostic marker", async () => {
    tables.users.push(eligible(13));
    mocks.create
      .mockImplementationOnce(async (input: any) => {
        tables.staff_call_operations[0].result = { reconcileCursor: 1 };
        return {
          ok: true,
          value: successfulBooking(input, { seatUid: "exact-seat-1" }),
        };
      })
      .mockResolvedValueOnce({
        ...failure(
          { ...httpDiagnostic, rejectionCode: "required_location" },
          true
        ),
        message: legacyMessage,
      });
    const input = {
      ...adminInput(),
      format: "group" as const,
      agentIds: [12, 13],
    };
    const result = await caller(20, "admin").book(input);
    expect(result).toMatchObject({
      state: "needs_recovery",
      status: "needs_recovery",
      message: legacyMessage,
    });
    expect(result).not.toHaveProperty("diagnostic");
    expect(tables.staff_call_operations[0].result).toMatchObject({
      reconcileCursor: 1,
      seats: { "1": { seatUid: "exact-seat-1", participantId: 1 } },
    });
    expect(tables.staff_call_operations[0].result).not.toHaveProperty(
      "diagnostic"
    );
    expect(tables.staff_call_participants[0].providerSeatUid).toBe(
      "exact-seat-1"
    );
    expect(tables.staff_call_participants[1].providerSeatUid).toBeNull();
    const before = clone(tables),
      counts = providerCounts(),
      writeCount = writes.length;
    expect(await caller(20, "admin").book(input)).toEqual(result);
    expect(tables).toEqual(before);
    expect(providerCounts()).toEqual(counts);
    expect(writes).toHaveLength(writeCount);
  });
});
