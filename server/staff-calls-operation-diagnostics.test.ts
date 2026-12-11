// Synthetic router/service tests; copied offline ORM harness from staff-calls.test.ts.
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
import { staffCallErrorMessage } from "../shared/staff-call-errors";
import { createStaffCallsService } from "./staff-calls-service";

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

describe("staff-call operation diagnostics through actual router and service (offline)", () => {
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

  it.each(modes)(
    "%s saves only normalized failure facts and replays/checks the terminal UUID without provider reads or writes",
    async mode => {
      mocks.create.mockImplementation(async (_input: any, guard: any) => {
        await guard();
        return failure({
          ...httpDiagnostic,
          body: privateBody,
          name: "Person 12",
          agenda: privateAgenda,
          message: privateBody,
          state: "succeeded",
        });
      });
      const result = await book(mode);
      expect(result).toEqual({
        requestId,
        callId: 1,
        state: "failed",
        status: "cancelled",
        message: staffCallErrorMessage(httpDiagnostic),
        diagnostic: httpDiagnostic,
      });
      const operation = tables.staff_call_operations[0];
      expect(operation).toMatchObject({
        actorId: mode === "self" ? 12 : 20,
        kind: "book",
        state: "failed",
        lastError: staffCallErrorMessage(httpDiagnostic),
        result: { diagnostic: httpDiagnostic },
        payload: {
          agentIds: [12],
          hostUserId: 7,
          reasonExplanation: privateAgenda,
        },
      });
      expect(operation.result).toEqual({ diagnostic: httpDiagnostic });
      expect(operation.payload.selfService).toBe(
        mode === "self" ? true : undefined
      );
      expect(operation.payload.appointmentType).toBe(
        mode === "self" ? "support" : undefined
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
      const persisted = JSON.stringify({
        result: operation.result,
        lastError: operation.lastError,
        response: result,
      });
      for (const secret of [
        privateBody,
        "Person 12",
        "p12@example.test",
        privateAgenda,
        "private-token",
      ])
        expect(persisted).not.toContain(secret);
      expect(JSON.stringify(mocks.create.mock.calls[0][0])).not.toContain(
        privateAgenda
      );
      expect(writes.every(w => w.tx)).toBe(true);
      const before = clone(tables),
        writeCount = writes.length,
        counts = providerCounts();
      expect(await book(mode)).toEqual(result);
      expect(await check(mode)).toEqual(result);
      expect(tables).toEqual(before);
      expect(writes).toHaveLength(writeCount);
      expect(providerCounts()).toEqual(counts);
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it.each(
    modes.flatMap(mode => [false, true].map(uncertain => ({ mode, uncertain })))
  )(
    "$mode keeps original uncertainty=$uncertain and call lifecycle independent of diagnostic wording",
    async ({ mode, uncertain }) => {
      const diagnostic = {
        stage: "create",
        reason: "http_error",
        httpStatus: uncertain ? 400 : 503,
      };
      mocks.create.mockResolvedValue(failure(diagnostic, uncertain));
      const result = await book(mode);
      expect(result).toMatchObject({
        state: uncertain ? "needs_recovery" : "failed",
        status: uncertain ? "needs_recovery" : "cancelled",
        diagnostic,
      });
      expect(tables.staff_calls[0].activeOperationId).toBe(
        uncertain ? tables.staff_call_operations[0].id : null
      );
      expect(tables.staff_calls[0].bookedAt).toBeNull();
      expect(tables.staff_calls[0].providerBookingUid).toBeNull();
      expect(tables.staff_call_operations[0].result).toEqual({ diagnostic });
      const counts = providerCounts(),
        writeCount = writes.length;
      expect(await book(mode)).toEqual(result);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it.each([
    { stage: "local_validation", reason: "invalid_title" },
    { stage: "participant", reason: "participant_unverified" },
    { stage: "account", reason: "http_error", httpStatus: 403 },
    { stage: "event_type", reason: "http_error", httpStatus: 404 },
    { stage: "create", reason: "timeout" },
  ])(
    "saves reconstructed diagnostic facts for $stage/$reason",
    async diagnostic => {
      mocks.create.mockResolvedValue(failure(diagnostic));
      expect(await book("admin")).toMatchObject({
        diagnostic,
        message: staffCallErrorMessage(diagnostic),
        state: "failed",
      });
      expect(tables.staff_call_operations[0].result).toEqual({ diagnostic });
    }
  );

  const malformed = [
    undefined,
    null,
    [],
    "create/http_error/400",
    400,
    true,
    {},
    { stage: "create" },
    { reason: "http_error", httpStatus: 400 },
    { stage: ["create"], reason: "http_error", httpStatus: 400 },
    {
      stage: "create",
      reason: { toString: () => "http_error" },
      httpStatus: 400,
    },
    { stage: "private-stage", reason: "http_error", httpStatus: 400 },
    { stage: "create", reason: privateBody, httpStatus: 400 },
    { stage: "create", reason: "http_error" },
    { stage: "create", reason: "http_error", httpStatus: "400" },
    { stage: "create", reason: "http_error", httpStatus: null },
    { stage: "create", reason: "http_error", httpStatus: NaN },
    { stage: "create", reason: "http_error", httpStatus: Infinity },
    { stage: "create", reason: "http_error", httpStatus: 99 },
    { stage: "create", reason: "http_error", httpStatus: 600 },
    { stage: "create", reason: "http_error", httpStatus: 400.5 },
    { stage: "create", reason: "timeout", httpStatus: 400 },
    { stage: "participant", reason: "http_error", httpStatus: 400 },
    { stage: "create", reason: "invalid_title" },
    { stage: "account", reason: "participant_unverified" },
    { stage: "create", reason: "http_error", httpStatus: 200 },
    { stage: "local_validation", reason: "timeout" },
  ];
  it.each(malformed.map((diagnostic, index) => ({ diagnostic, index })))(
    "strips malformed diagnostic $index without changing legacy failure behavior",
    async ({ diagnostic }) => {
      mocks.create.mockResolvedValue({
        ...failure(diagnostic),
        message: legacyMessage,
      });
      const result = await book("admin");
      expect(result).toEqual({
        requestId,
        callId: 1,
        state: "failed",
        status: "cancelled",
        message: legacyMessage,
      });
      expect(tables.staff_call_operations[0].result).toBeNull();
      expect(tables.staff_call_operations[0].lastError).toBe(legacyMessage);
      expect(await book("admin")).toEqual(result);
      expect(await check("admin")).toEqual(result);
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(mocks.scan).not.toHaveBeenCalled();
    }
  );

  it.each(modes)(
    "%s legacy terminal requests retain generic saved messages without inventing past details",
    async mode => {
      mocks.create.mockResolvedValue({
        ok: false,
        code: "PROVIDER_FAILURE",
        message: legacyMessage,
        uncertain: false,
      });
      const result = await book(mode);
      expect(result).not.toHaveProperty("diagnostic");
      expect(tables.staff_call_operations[0].result).toBeNull();
      const before = clone(tables),
        counts = providerCounts(),
        writeCount = writes.length;
      expect(await book(mode)).toEqual(result);
      expect(await check(mode)).toEqual(result);
      expect(result.message).toBe(legacyMessage);
      expect(tables).toEqual(before);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it.each(
    [
      null,
      undefined,
      false,
      42,
      '{"diagnostic":{"stage":"create","reason":"timeout"}}',
      [{ diagnostic: httpDiagnostic }],
      httpDiagnostic,
      { diagnostic: "private" },
      { diagnostic: [] },
      { diagnostic: { ...httpDiagnostic, httpStatus: "400" } },
      { diagnostic: httpDiagnostic, state: "succeeded", body: privateBody },
      { diagnostic: httpDiagnostic, seats: {}, reconcileCursor: 1 },
      { diagnostic: httpDiagnostic, knownRefresh: true },
    ].map((saved, index) => ({ saved, index }))
  )(
    "rejects ill-typed saved marker $index without exposing arbitrary result keys",
    async ({ saved }) => {
      mocks.create.mockResolvedValue({
        ok: false,
        code: "PROVIDER_FAILURE",
        message: legacyMessage,
        uncertain: false,
      });
      const result = await book("admin");
      tables.staff_call_operations[0].result = saved;
      const counts = providerCounts(),
        writeCount = writes.length;
      expect(await book("admin")).toEqual(result);
      expect(await check("admin")).toEqual(result);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it.each(["failed", "needs_recovery"] as const)(
    "reconstructs only the saved diagnostic marker for original state %s",
    async state => {
      mocks.create.mockResolvedValue({
        ok: false,
        code: "PROVIDER_FAILURE",
        message: legacyMessage,
        uncertain: state === "needs_recovery",
      });
      await book("admin");
      Object.assign(tables.staff_call_operations[0], {
        state,
        lastError: privateBody,
        result: {
          diagnostic: {
            ...httpDiagnostic,
            body: privateBody,
            state: "succeeded",
            agent: "Person 12",
          },
        },
      });
      // The operation owns its state; the call still owns its current status.
      tables.staff_calls[0].status = "cancelled";
      const counts = providerCounts(),
        writeCount = writes.length;
      const result = await book("admin");
      expect(result).toEqual({
        requestId,
        callId: 1,
        state,
        status: "cancelled",
        message: staffCallErrorMessage(httpDiagnostic),
        diagnostic: httpDiagnostic,
      });
      expect(JSON.stringify(result)).not.toContain(privateBody);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
      if (state === "failed") expect(await check("admin")).toEqual(result);
    }
  );

  it.each(["pending", "succeeded"] as const)(
    "never exposes or injects diagnostic state from a marker on %s operations",
    async state => {
      await book("admin");
      Object.assign(tables.staff_call_operations[0], {
        state,
        lastError: null,
        result: {
          diagnostic: httpDiagnostic,
          state: "failed",
          status: "cancelled",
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
    "%s success retains existing booking snapshot and ignores a surplus response diagnostic",
    async mode => {
      let booking: any;
      mocks.create.mockImplementation(async (input: any) => {
        booking = successfulBooking(input);
        return { ok: true, value: booking, diagnostic: httpDiagnostic };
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
      expect(tables.staff_calls[0].bookedAt).toBeInstanceOf(Date);
      const counts = providerCounts(),
        writeCount = writes.length;
      expect(await book(mode)).toEqual(result);
      expect(await check(mode)).toEqual(result);
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it.each([
    {
      override: { callId: 999 },
      message: "Provider identity could not be verified",
    },
    {
      override: { participantId: 999 },
      message: "Provider identity could not be verified",
    },
    {
      override: { hostUserId: 999 },
      message: "Provider identity could not be verified",
    },
    {
      override: { kind: "group" },
      message: "Provider identity could not be verified",
    },
    {
      override: { appointmentType: "development" },
      message: "Provider identity could not be verified",
    },
    {
      override: { operationId: "foreign-operation" },
      message: "Provider operation metadata did not match",
    },
    {
      override: {
        start: new Date(start.getTime() + 60_000).toISOString(),
        end: new Date(start.getTime() + 16 * 60_000).toISOString(),
      },
      message: "Provider times did not match the exact request",
    },
    {
      override: { status: "pending" },
      message: "Provider booking has not been accepted",
    },
  ])(
    "core verification overrides success without inventing provider failure diagnostics: $message $override",
    async ({ override, message }) => {
      mocks.create.mockImplementation(async (input: any) => ({
        ok: true,
        value: successfulBooking(input, override),
        diagnostic: httpDiagnostic,
      }));
      const result = await book("self");
      expect(result).toEqual({
        requestId,
        callId: 1,
        state: "needs_recovery",
        status: "needs_recovery",
        message,
      });
      expect(result).not.toHaveProperty("diagnostic");
      expect(tables.staff_call_operations[0].result).not.toHaveProperty(
        "diagnostic"
      );
      expect(tables.staff_calls[0]).toMatchObject({
        providerBookingUid: null,
        bookedAt: null,
        activeOperationId: 1,
      });
    }
  );

  it("does not mislabel a successful but unverified booking snapshot containing diagnostic-shaped surplus data", async () => {
    mocks.create.mockImplementation(async (input: any) => ({
      ok: true,
      diagnostic: httpDiagnostic,
      value: successfulBooking(input, {
        callId: 999,
        diagnostic: httpDiagnostic,
      }),
    }));
    const result = await book("self");
    expect(result).toEqual({
      requestId,
      callId: 1,
      state: "needs_recovery",
      status: "needs_recovery",
      message: "Provider identity could not be verified",
    });
    expect(tables.staff_call_operations[0].result).toMatchObject({
      callId: 999,
      diagnostic: httpDiagnostic,
    });
    const counts = providerCounts(),
      writeCount = writes.length;
    expect(await book("self")).toEqual(result);
    expect(providerCounts()).toEqual(counts);
    expect(writes).toHaveLength(writeCount);
  });

  it.each(modes)(
    "%s same UUID cannot change actor or immutable payload even after diagnosed failure",
    async mode => {
      mocks.create.mockResolvedValue(failure(httpDiagnostic));
      await book(mode);
      const counts = providerCounts(),
        writeCount = writes.length;
      const changed =
        mode === "self"
          ? caller(12).selfBook({
              ...selfInput(),
              reasonKey: "business_review",
            })
          : caller(20, "admin").book({
              ...adminInput(),
              reasonKey: "onboarding",
            });
      await expect(changed).rejects.toMatchObject({ code: "CONFLICT" });
      const foreign =
        mode === "self"
          ? caller(7).selfBook(selfInput())
          : caller(7).book(adminInput());
      await expect(foreign).rejects.toMatchObject({ code: "CONFLICT" });
      expect(providerCounts()).toEqual(counts);
      expect(writes).toHaveLength(writeCount);
    }
  );

  it("keeps self-service provenance isolated from managed diagnostics access", async () => {
    mocks.create.mockResolvedValue(failure(httpDiagnostic));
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

  it.each(["actor", "host", "host-grant", "self-opt-in", "self-participant"])(
    "saved diagnostic does not bypass fresh replay authority: %s",
    async revoked => {
      mocks.create.mockResolvedValue(failure(httpDiagnostic));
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

  it("a final guard denial still leaves pending state without recording a false diagnostic", async () => {
    const posts: string[] = [];
    mocks.create.mockImplementation(async (_input: any, guard: any) => {
      tables.users[1].isActive = false;
      await guard();
      posts.push("create");
      return failure(httpDiagnostic);
    });
    await expect(book("self")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(posts).toEqual([]);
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
  });

  it("direct service injection uses the same diagnostic persistence boundary as the router", async () => {
    const service = createStaffCallsService({ getDb: mocks.db });
    mocks.create.mockResolvedValue(failure(httpDiagnostic));
    expect(await service.book(20, adminInput())).toMatchObject({
      state: "failed",
      diagnostic: httpDiagnostic,
      message: staffCallErrorMessage(httpDiagnostic),
    });
    expect(tables.staff_call_operations[0].result).toEqual({
      diagnostic: httpDiagnostic,
    });
  });

  it("group failure diagnostics do not clobber existing exact seats or reconciliation cursor", async () => {
    tables.users.push(eligible(13));
    mocks.create
      .mockImplementationOnce(async (input: any) => {
        tables.staff_call_operations[0].result = { reconcileCursor: 1 };
        return {
          ok: true,
          value: successfulBooking(input, { seatUid: "exact-seat-1" }),
        };
      })
      .mockResolvedValueOnce(failure(httpDiagnostic, true));
    const input = {
      ...adminInput(),
      format: "group" as const,
      agentIds: [12, 13],
    };
    const result = await caller(20, "admin").book(input);
    expect(result).toMatchObject({
      state: "needs_recovery",
      status: "needs_recovery",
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
    const before = clone(tables.staff_call_operations[0].result),
      counts = providerCounts(),
      writeCount = writes.length;
    expect(await caller(20, "admin").book(input)).toEqual(result);
    expect(tables.staff_call_operations[0].result).toEqual(before);
    expect(providerCounts()).toEqual(counts);
    expect(writes).toHaveLength(writeCount);
  });
});
