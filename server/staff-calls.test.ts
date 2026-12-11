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
  appointmentTypes: vi.fn(),
  duration: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: mocks.db }));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: vi.fn(async () => null),
  assertBusinessStaffRouteAllowed: vi.fn(async () => undefined),
}));
vi.mock("./staff-calls-provider", () => ({
  configuredStaffCallAppointmentTypes: mocks.appointmentTypes,
  configuredStaffCallDuration: mocks.duration,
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
import { createHmac } from "node:crypto";
import {
  runWithStaffCalendarConfiguration,
  staffCalendarPurposeKey,
} from "./staff-calendar-runtime";

import {
  createStaffCallsService,
  handleStaffCallsWebhook,
  reconcileStaffCallsBatch,
  staffCallPayloadHash,
} from "./staff-calls-service";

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
  mocks.appointmentTypes.mockReturnValue(undefined);
  mocks.duration.mockReturnValue(undefined);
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

describe("actual staffCalls router with offline ORM/provider mocks", () => {
  it.each([
    { isActive: false },
    { mustChangePassword: true },
    { portalStatus: "paused" },
    { archiveId: 55 },
    { crmStatus: "cancelled" },
    { businessId: 3 },
  ])(
    "denies fresh ineligible agent %j despite eligible session",
    async flags => {
      Object.assign(tables.users[0], flags);
      await expect(caller().context()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mocks.status).not.toHaveBeenCalled();
    }
  );
  it.each([{ isActive: false }, { mustChangePassword: true }])(
    "denies disabled fresh administrator %j",
    async flags => {
      Object.assign(tables.users[2], flags);
      await expect(caller(20, "admin").hosts()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
  );
  it("does not accept session admin promotion or instructor-only grants", async () => {
    tables.staff_role_assignments[0].staffRole = "instructor";
    await expect(caller(7, "admin").agents({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(writes).toHaveLength(0);
  });
  it("engagement sees only own minimal host and cannot request team diary", async () => {
    expect(await caller().hosts()).toEqual([{ id: 7, name: "Person 7" }]);
    await expect(
      caller().diary({
        from: new Date("2020-01-01"),
        to: new Date("2020-01-03"),
        hostUserId: 20,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("agentHistory is admin-only; restricted grant does not confer CRM access", async () => {
    await expect(caller().agentHistory({ agentId: 12 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("rejects malformed dates, duplicate IDs, unexplained Other and overbroad windows before provider", async () => {
    await expect(
      caller().book({ ...bookingInput(), reasonKey: "other" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().book({ ...bookingInput(), agentIds: [12, 12] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().diary({
        from: new Date("2020-01-01"),
        to: new Date("2021-01-01"),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("rejects instructor write and no-show successful-contact outcome", async () => {
    await expect(
      caller().saveNotes({
        callId: 31,
        participantId: 51,
        expectedVersion: 1,
        attendance: "no_show",
        outcome: "completed",
        privateNotes: "No contact",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
  });
  it("returns no invented availability/booking when disconnected", async () => {
    mocks.slots.mockResolvedValue({
      ok: false,
      code: "UNCONNECTED",
      message: "Not connected",
      uncertain: false,
    });
    const available = await caller().availability({
      hostUserId: 7,
      format: "one_to_one",
      agentIds: [12],
      from: start,
      to: end,
    });
    expect(available.slots).toEqual([]);
    expect(available.connected).toBe(false);
    await expect(caller().book(bookingInput())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(tables.staff_call_operations).toHaveLength(0);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("requires exact current selectable identities, not broad email/name matching", async () => {
    tables.users[1].archiveId = 44;
    await expect(caller().book(bookingInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("commits pending ledger before provider, only accepted becomes booked, durable idempotent replay", async () => {
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async input => {
      expect(tables.staff_call_operations).toHaveLength(1);
      expect(tables.staff_call_operations[0].state).toBe("pending");
      expect(transactionDepth).toBe(0);
      return original(input);
    });
    const result = await caller().book(bookingInput());
    expect(result).toMatchObject({ state: "succeeded", status: "booked" });
    expect(tables.staff_calls[0].bookedAt).toBeInstanceOf(Date);
    expect(tables.staff_call_participants[0].bookedAt).toBeInstanceOf(Date);
    expect(await caller().book(bookingInput())).toMatchObject({
      state: "succeeded",
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(writes.every(w => w.tx)).toBe(true);
  });
  it("requestId cannot be reused for different payload or actor", async () => {
    await caller().book(bookingInput());
    await expect(
      caller().book({ ...bookingInput(), reasonKey: "onboarding" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      caller(20, "admin").book(bookingInput())
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("timeout is never falsely booked and never blindly retried, exact metadata scan retains unknown recovery", async () => {
    mocks.create.mockRejectedValue(new Error("write timeout"));
    const result = await caller().book(bookingInput());
    expect(result).toMatchObject({
      state: "needs_recovery",
      status: "needs_recovery",
    });
    expect(tables.staff_calls[0].bookedAt).toBeNull();
    expect(await caller().book(bookingInput())).toMatchObject({
      state: "needs_recovery",
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(await caller().reconcile({ requestId })).toMatchObject({
      state: "needs_recovery",
    });
    expect(mocks.scan).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: requestId,
        participantId: 1,
        callId: 1,
      })
    );
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("recovers unknown booking UID only from exact single operation metadata", async () => {
    mocks.create.mockRejectedValue(new Error("timeout"));
    await caller().book(bookingInput());
    mocks.scan.mockResolvedValue({
      ok: true,
      value: {
        complete: true,
        bookings: [
          {
            hostUserId: 7,
            kind: "oneToOne",
            callId: 1,
            participantId: 1,
            operationId: requestId,
            bookingUid: "recovered",
            providerBookingId: 99,
            eventTypeId: 42,
            provider: "cal.com",
            start: start.toISOString(),
            end: end.toISOString(),
            status: "accepted",
          },
        ],
      },
    });
    expect(await caller().reconcile({ requestId })).toMatchObject({
      state: "succeeded",
      status: "booked",
    });
    expect(tables.staff_calls[0].providerBookingUid).toBe("recovered");
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("manual per-participant notes preserve exact immutable old/new revision and stay private", async () => {
    tables.staff_calls = [call()];
    tables.staff_call_participants = [participant()];
    expect(
      await caller().saveNotes({
        callId: 31,
        participantId: 51,
        expectedVersion: 1,
        attendance: "no_show",
        outcome: "no_contact",
        privateNotes: "No answer; try later",
      })
    ).toEqual({ participantId: 51, version: 2 });
    const p = tables.staff_call_participants[0];
    expect(p.sharedSummary).toBeNull();
    expect(p.sharedAt).toBeNull();
    expect(p.attendance).toBe("no_show");
    const h = tables.staff_call_history[0];
    expect(h.action).toBe("notes.saved");
    expect(h.beforeState.privateNotes).toBeNull();
    expect(h.afterState.privateNotes).toBe("No answer; try later");
    expect(writes.map(w => w.table)).toEqual([
      "staff_call_participants",
      "staff_call_history",
    ]);
    expect(writes.every(w => w.tx)).toBe(true);
    await expect(
      caller().saveNotes({
        callId: 31,
        participantId: 51,
        expectedVersion: 1,
        attendance: "attended",
        outcome: "completed",
        privateNotes: "stale",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(tables.staff_call_history).toHaveLength(1);
  });
  it("pre-end notes forbidden, explicit share only, safe agent detail excludes everyone else's notes", async () => {
    tables.staff_calls = [call({ startAt: start, endAt: end })];
    tables.staff_call_participants = [participant()];
    await expect(
      caller().saveNotes({
        callId: 31,
        participantId: 51,
        expectedVersion: 1,
        attendance: "attended",
        outcome: "completed",
        privateNotes: "future",
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    tables.staff_calls[0].endAt = ended;
    Object.assign(tables.staff_call_participants[0], {
      attendance: "attended",
      privateNotes: "internal sensitive",
    });
    await caller().shareRecap({
      callId: 31,
      participantId: 51,
      expectedVersion: 1,
      sharedSummary: "Your agreed next step",
    });
    const detail = await caller(12).get({ callId: 31 });
    expect(detail.participants).toHaveLength(1);
    expect(detail.participants[0].sharedSummary).toBe("Your agreed next step");
    expect(detail.participants[0]).not.toHaveProperty("privateNotes");
    expect(detail.participants[0]).not.toHaveProperty("outcome");
    expect(detail.history).toEqual([]);
    expect(detail.followUps).toEqual([]);
    expect(detail.call.reasonExplanation).toBeNull();
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("draft follow-up creates selected-agent existing Academy plan/target/source atomically with rewards off, no publish/assignment", async () => {
    tables.staff_calls = [call()];
    tables.staff_call_participants = [
      participant({
        attendance: "attended",
        privateNotes: "Learning follow-up",
        outcome: "follow_up_required",
      }),
    ];
    const draft = await caller().draftFollowUp({
      callId: 31,
      participantId: 51,
      expectedVersion: 1,
      title: "Practice planning",
      instructions: "Prepare your learning plan",
    });
    expect(draft).toEqual({ planId: 1, status: "draft" });
    expect(tables.academy_action_plans[0]).toMatchObject({
      actionType: "ad_hoc",
      assignmentTrigger: "immediate",
      audience: "selected_agents",
      status: "draft",
      courseId: null,
      momentumAwardMode: "off",
      momentumPoints: 0,
    });
    expect(tables.academy_action_plan_targets[0]).toMatchObject({
      agentId: 12,
      planId: 1,
    });
    expect(tables.staff_call_action_sources[0]).toMatchObject({
      callId: 31,
      participantId: 51,
      planId: 1,
    });
    expect(writes.every(w => w.tx)).toBe(true);
    await expect(
      caller().draftFollowUp({
        callId: 31,
        participantId: 51,
        expectedVersion: 1,
        title: "Practice planning",
        instructions: "Prepare your learning plan",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("private group saga records each exact seat, never copies a seat ID to others", async () => {
    tables.users.push(eligible(13));
    const input = {
      ...bookingInput(),
      format: "group" as const,
      agentIds: [12, 13],
    };
    const result = await caller().book(input);
    expect(result).toMatchObject({ state: "succeeded", status: "booked" });
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(tables.staff_call_participants.map(p => p.providerSeatUid)).toEqual([
      "seat-1",
      "seat-2",
    ]);
    expect(tables.staff_call_operations[0].result.seats).toHaveProperty("1");
    expect(tables.staff_call_operations[0].result.seats).toHaveProperty("2");
  });
  it("group partial acceptance stays recovery and cannot replay unconfirmed creation", async () => {
    tables.users.push(eligible(13));
    mocks.create
      .mockImplementationOnce(async i => ({
        ok: true,
        value: {
          ...i,
          bookingUid: "g1",
          seatUid: "s1",
          providerBookingId: 99,
          eventTypeId: 42,
          status: "accepted",
          start: start.toISOString(),
          end: end.toISOString(),
        },
      }))
      .mockRejectedValueOnce(new Error("seat timeout"));
    const input = {
      ...bookingInput(),
      format: "group" as const,
      agentIds: [12, 13],
    };
    expect(await caller().book(input)).toMatchObject({
      state: "needs_recovery",
      status: "needs_recovery",
    });
    expect(tables.staff_call_participants[0].providerSeatUid).toBe("s1");
    expect(tables.staff_call_participants[1].providerSeatUid).toBeNull();
    expect(tables.staff_calls[0].bookedAt).toBeNull();
    await caller().book(input);
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });
  it("group private booking cannot join an already populated external session", async () => {
    tables.users.push(eligible(13));
    mocks.slots.mockResolvedValue({
      ok: true,
      value: [
        {
          start: start.toISOString(),
          end: end.toISOString(),
          remainingSeats: 4,
          bookingUid: "outside-session",
        },
      ],
    });
    await expect(
      caller().book({ ...bookingInput(), format: "group", agentIds: [12, 13] })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("sanitizes unknown errors, never exposes Drizzle SQL or private notes", async () => {
    mocks.db.mockRejectedValue(new Error("INSERT SQL privateNotes = SECRET"));
    await expect(caller().context()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "The private diary operation could not be completed. Please reload or contact an administrator.",
    });
  });
  it("hashes exact canonical payload/date without object-key order dependence", () => {
    expect(staffCallPayloadHash({ b: 2, a: start })).toBe(
      staffCallPayloadHash({ a: start, b: 2 })
    );
    expect(staffCallPayloadHash({ a: start })).not.toBe(
      staffCallPayloadHash({ a: end })
    );
  });
  it("invalid raw webhook signatures never query storage", async () => {
    mocks.verify.mockReturnValue({ ok: false, code: "INVALID_SIGNATURE" });
    expect(
      await handleStaffCallsWebhook(Buffer.from("{}"), {
        "x-cal-signature-256": "bad",
      })
    ).toMatchObject({ status: 401, body: { accepted: false } });
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it("empty finite sync checks no provider and adds no timers/actions", async () => {
    expect(
      await reconcileStaffCallsBatch({ limit: 2, deadlineMs: 1000 })
    ).toEqual({ checked: 0, recovered: 0, processed: 0, skipped: 0 });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it("whole one-to-one cancellation retains first bookedAt and exact audited old/new state", async () => {
    await caller().book(bookingInput());
    const bookedAt = tables.staff_calls[0].bookedAt;
    const before = clone(tables.staff_calls[0]);
    mocks.cancel.mockImplementation(async (link: any) => ({
      ok: true,
      value: {
        ...link,
        providerBookingId: 99,
        eventTypeId: 42,
        providerHostUserId: 70,
        meetingUrl: null,
        start: start.toISOString(),
        end: end.toISOString(),
        status: "cancelled",
      },
    }));
    const result = await caller().cancel({
      requestId: "22222222-2222-4222-8222-222222222222",
      callId: 1,
      expectedVersion: tables.staff_calls[0].version,
      reason: "Agent unavailable",
    });
    expect(result).toMatchObject({ state: "succeeded", status: "cancelled" });
    expect(tables.staff_calls[0].bookedAt).toEqual(bookedAt);
    expect(tables.staff_call_participants[0].status).toBe("cancelled");
    expect(mocks.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ bookingUid: "b-new", operationId: requestId }),
      "meeting",
      expect.any(Function)
    );
    const revision = tables.staff_call_history.find(
      h => h.action === "cancel.succeeded"
    );
    expect(revision.beforeState.startAt).toBe(before.startAt.toISOString());
    expect(revision.afterState.status).toBe("cancelled");
  });
  it("reschedule audits retained prior and confirmed replacement UID/times, preserves booking date", async () => {
    await caller().book(bookingInput());
    const bookedAt = tables.staff_calls[0].bookedAt;
    const newStart = new Date("2090-01-03T12:00:00Z"),
      newEnd = new Date("2090-01-03T12:30:00Z");
    mocks.slots.mockResolvedValue({
      ok: true,
      value: [{ start: newStart.toISOString(), end: newEnd.toISOString() }],
    });
    mocks.reschedule.mockImplementation(async (link: any) => ({
      ok: true,
      value: {
        ...link,
        bookingUid: "b-replacement",
        providerBookingId: 100,
        eventTypeId: 42,
        providerHostUserId: 70,
        meetingUrl: "https://meet.example.test/new",
        start: newStart.toISOString(),
        end: newEnd.toISOString(),
        status: "accepted",
      },
    }));
    expect(
      await caller().reschedule({
        requestId: "22222222-2222-4222-8222-222222222222",
        callId: 1,
        expectedVersion: tables.staff_calls[0].version,
        startAt: newStart,
        endAt: newEnd,
      })
    ).toMatchObject({ state: "succeeded", status: "booked" });
    expect(tables.staff_calls[0]).toMatchObject({
      providerBookingUid: "b-replacement",
      providerHostId: "70",
      meetingUrl: "https://meet.example.test/new",
    });
    expect(tables.staff_calls[0].bookedAt).toEqual(bookedAt);
    const h = tables.staff_call_history.find(
      h => h.action === "reschedule.succeeded"
    );
    expect(h.beforeState.startAt).toBe(start.toISOString());
    expect(h.afterState.startAt).toBe(newStart.toISOString());
  });
  it("group participant cancellation only cancels its exact seat; whole group only retained seats", async () => {
    tables.users.push(eligible(13));
    await caller().book({
      ...bookingInput(),
      format: "group",
      agentIds: [12, 13],
    });
    mocks.cancel.mockImplementation(async (link: any) => ({
      ok: true,
      value: {
        ...link,
        providerBookingId: 99,
        eventTypeId: 42,
        providerHostUserId: 70,
        meetingUrl: null,
        start: start.toISOString(),
        end: end.toISOString(),
        status: "cancelled",
      },
    }));
    await caller().cancelParticipant({
      requestId: "22222222-2222-4222-8222-222222222222",
      callId: 1,
      participantId: 1,
      expectedVersion: tables.staff_calls[0].version,
      reason: "Unavailable",
    });
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
    expect(mocks.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ seatUid: "seat-1", participantId: 1 }),
      "seat",
      expect.any(Function)
    );
    expect(tables.staff_call_participants[1].status).toBe("active");
    expect(tables.staff_calls[0].status).toBe("booked");
    await caller().cancel({
      requestId: "33333333-3333-4333-8333-333333333333",
      callId: 1,
      expectedVersion: tables.staff_calls[0].version,
      reason: "Session cancelled",
    });
    expect(mocks.cancel).toHaveBeenCalledTimes(2);
    expect(mocks.cancel).toHaveBeenLastCalledWith(
      expect.objectContaining({ seatUid: "seat-2", participantId: 2 }),
      "seat",
      expect.any(Function)
    );
    expect(tables.staff_calls[0].status).toBe("cancelled");
  });
  it("group UID divergence stops after mismatched seat, saves exact distinct linkage but never marks booked", async () => {
    tables.users.push(eligible(13), eligible(14));
    mocks.create.mockImplementation(async i => ({
      ok: true,
      value: {
        ...i,
        bookingUid: i.participantId === 1 ? "g1" : "g2",
        seatUid: `seat-${i.participantId}`,
        providerBookingId: 99,
        eventTypeId: 42,
        providerHostUserId: 70,
        meetingUrl: null,
        status: "accepted",
        start: start.toISOString(),
        end: end.toISOString(),
      },
    }));
    expect(
      await caller().book({
        ...bookingInput(),
        format: "group",
        agentIds: [12, 13, 14],
      })
    ).toMatchObject({ state: "needs_recovery", status: "needs_recovery" });
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(mocks.create.mock.calls[1][0]).toMatchObject({
      expectedBookingUid: "g1",
    });
    expect(tables.staff_call_participants[2].providerSeatUid).toBeNull();
    expect(tables.staff_calls[0].bookedAt).toBeNull();
  });
  it("unshared summary remains hidden and unrelated agent cannot enumerate participant details", async () => {
    tables.staff_calls = [call({ reasonExplanation: "private reason" })];
    tables.staff_call_participants = [
      participant({
        privateNotes: "secret",
        sharedSummary: "unpublished",
        sharedAt: null,
      }),
    ];
    const detail = await caller(12).get({ callId: 31 });
    expect(detail.participants[0].sharedSummary).toBeNull();
    expect(detail.participants[0]).not.toHaveProperty("privateNotes");
    expect(detail.call.reasonExplanation).toBeNull();
    tables.users.push(eligible(13));
    await expect(caller(13).get({ callId: 31 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
  it("cancelled own group invitation retains history but loses booked status and meeting link", async () => {
    tables.staff_calls = [
      call({
        format: "group",
        meetingUrl: "https://meet.example.test/private-group",
      }),
    ];
    tables.staff_call_participants = [
      participant({
        status: "cancelled",
        privateNotes: "Never disclose",
        sharedSummary: "Earlier shared recap",
        sharedAt: ended,
      }),
      participant({ id: 52, agentId: 13 }),
    ];
    const detail = await caller(12).get({ callId: 31 });
    expect(detail.call.status).toBe("cancelled");
    expect(detail.call.meetingUrl).toBeNull();
    expect(detail.participants).toHaveLength(1);
    expect(detail.participants[0].sharedSummary).toBe("Earlier shared recap");
    const mine = await caller(12).mine({
      from: new Date("2020-01-01"),
      to: new Date("2020-01-03"),
    });
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({
      status: "cancelled",
      meetingUrl: null,
    });
    for (const summary of [detail.call, mine.items[0]])
      for (const key of [
        "bookingIssue",
        "bookedAt",
        "providerBookingUid",
        "providerBookingId",
        "activeOperationId",
      ])
        expect(summary).not.toHaveProperty(key);
    expect(detail.call.participantCount).toBe(1);
    expect(tables.staff_calls[0].status).toBe("booked");
    expect(tables.staff_call_participants[1].status).toBe("active");
  });
  it("active own group invitation retains the safe link without exposing the other agent", async () => {
    tables.staff_calls = [
      call({
        format: "group",
        meetingUrl: "https://meet.example.test/private-group",
      }),
    ];
    tables.staff_call_participants = [
      participant(),
      participant({ id: 52, agentId: 13, status: "cancelled" }),
    ];
    const detail = await caller(12).get({ callId: 31 });
    expect(detail.call).toMatchObject({
      status: "booked",
      meetingUrl: "https://meet.example.test/private-group",
      participantCount: 1,
    });
    expect(detail.participants.map(p => p.agentId)).toEqual([12]);
    for (const key of [
      "bookingIssue",
      "bookedAt",
      "providerBookingUid",
      "providerBookingId",
      "activeOperationId",
    ])
      expect(detail.call).not.toHaveProperty(key);
  });
  it("admin CRM history includes exact participant outcomes and independently queried next appointment", async () => {
    tables.staff_calls = [call({ startAt: start, endAt: end })];
    tables.staff_call_participants = [
      participant({
        attendance: "no_show",
        outcome: "no_contact",
        privateNotes: "No answer",
      }),
    ];
    const history = await caller(20, "admin").agentHistory({ agentId: 12 });
    expect(history.items[0]).toMatchObject({
      participantId: 51,
      attendance: "no_show",
      outcome: "no_contact",
      privateNotes: "No answer",
    });
    expect(history.nextCall).toMatchObject({ id: 31, status: "booked" });
    expect(queries.some(q => q.includes("agentId"))).toBe(true);
  });
  it("webhook ignores unknown exact identities and never stores raw body/email/attendance", async () => {
    const event = {
      receiptHash: "x".repeat(64),
      event: "BOOKING_CREATED",
      createdAt: start.toISOString(),
      bookingUid: "unknown",
      eventTypeId: 42,
      start: start.toISOString(),
      end: end.toISOString(),
      identity: { callId: 99, participantId: 50, operationId: requestId },
      hostUserId: 7,
    };
    mocks.verify.mockReturnValue({ ok: true, ignored: false, value: event });
    expect(
      await handleStaffCallsWebhook(Buffer.from("{raw:private@email}"), {
        "x-cal-signature-256": "valid",
      })
    ).toMatchObject({ status: 202 });
    expect(tables.staff_call_webhook_inbox[0].state).toBe("ignored");
    expect(JSON.stringify(tables.staff_call_webhook_inbox)).not.toContain(
      "private@email"
    );
    expect(mocks.get).not.toHaveBeenCalled();
    expect(tables.staff_call_participants).toEqual([]);
  });
  it("exact known webhook rereads current provider rather than trusting stale cancellation payload, notes untouched", async () => {
    await caller().book(bookingInput());
    tables.staff_call_participants[0].privateNotes = "Keep internal";
    const event = {
      receiptHash: "x".repeat(64),
      event: "BOOKING_CANCELLED",
      createdAt: start.toISOString(),
      bookingUid: "b-new",
      eventTypeId: 42,
      start: start.toISOString(),
      end: end.toISOString(),
      identity: { callId: 1, participantId: 1, operationId: requestId },
      hostUserId: 7,
    };
    mocks.verify.mockReturnValue({ ok: true, ignored: false, value: event });
    mocks.get.mockResolvedValue({
      ok: true,
      value: {
        hostUserId: 7,
        kind: "oneToOne",
        callId: 1,
        participantId: 1,
        operationId: requestId,
        bookingUid: "b-new",
        providerBookingId: 99,
        eventTypeId: 42,
        providerHostUserId: 70,
        meetingUrl: null,
        start: start.toISOString(),
        end: end.toISOString(),
        status: "accepted",
      },
    });
    expect(
      await handleStaffCallsWebhook(Buffer.from("{}"), {
        "x-cal-signature-256": "valid",
      })
    ).toMatchObject({ status: 202 });
    expect(tables.staff_calls[0].status).toBe("booked");
    expect(tables.staff_call_participants[0].privateNotes).toBe(
      "Keep internal"
    );
    expect(tables.staff_call_participants[0].attendance).toBe("awaiting");
    expect(tables.staff_call_webhook_inbox[0].state).toBe("processed");
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
});

describe("lifecycle review regressions (offline)", () => {
  function seeded() {
    tables.staff_calls = [call()];
    tables.staff_call_participants = [participant()];
    tables.staff_call_operations = [
      {
        id: 1,
        requestId: "old-book",
        actorId: 7,
        payloadHash: "old",
        kind: "book",
        callId: 31,
        participantId: null,
        state: "succeeded",
        payload: {},
        result: null,
        lastError: null,
        createdAt: ended,
        updatedAt: ended,
      },
    ];
  }
  const mutationId = "22222222-2222-4222-8222-222222222222";
  it("reserves destination during dispatch and recovery without overwriting original call times", async () => {
    seeded();
    let release!: () => void, entered!: () => void;
    const reached = new Promise<void>(r => (entered = r));
    mocks.reschedule.mockImplementation(async () => {
      entered();
      return new Promise(
        r =>
          (release = () =>
            r({
              ok: false,
              code: "UNCERTAIN",
              message: "Timeout",
              uncertain: true,
            }))
      );
    });
    const moving = caller().reschedule({
      requestId: mutationId,
      callId: 31,
      expectedVersion: 1,
      startAt: start,
      endAt: end,
    });
    await reached;
    expect(tables.staff_calls[0].startAt.getTime()).not.toBe(start.getTime());
    expect(
      (
        await caller().availability({
          hostUserId: 7,
          format: "one_to_one",
          agentIds: [12],
          from: start,
          to: end,
        })
      ).slots
    ).toEqual([]);
    await expect(caller().book(bookingInput())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(mocks.create).not.toHaveBeenCalled();
    release();
    expect(await moving).toMatchObject({ state: "needs_recovery" });
    expect(
      (
        await caller().availability({
          hostUserId: 7,
          format: "one_to_one",
          agentIds: [12],
          from: start,
          to: end,
        })
      ).slots
    ).toEqual([]);
    const pending = tables.staff_call_history.find(
      h => h.action === "reschedule.pending"
    );
    expect(pending.beforeState.startAt).toBe("2020-01-02T12:00:00.000Z");
    expect(pending.afterState.startAt).toBe(pending.beforeState.startAt);
  });
  it("rechecks destination reservations after serialized host lock under READ COMMITTED", async () => {
    afterHostLock = () => {
      tables.staff_calls.push(call({ id: 31, activeOperationId: 77 }));
      tables.staff_call_operations.push({
        id: 77,
        callId: 31,
        kind: "reschedule",
        state: "pending",
        payload: { startAt: start.toISOString(), endAt: end.toISOString() },
      });
    };
    await expect(caller().book(bookingInput())).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(transactionOptions[0]).toEqual({ isolationLevel: "read committed" });
    expect(locks).toContain("staff_call_operations");
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("rechecks actor grant after acquiring the host lock, before creating ledger", async () => {
    afterHostLock = () => {
      tables.staff_role_assignments = [];
    };
    await expect(caller().book(bookingInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(tables.staff_call_operations).toEqual([]);
  });
  it.each(["book", "cancel", "reschedule"] as const)(
    "sends no %s provider write when authority is revoked after ledger commit",
    async kind => {
      if (kind !== "book") seeded();
      afterCommit = () => {
        tables.staff_role_assignments = [];
      };
      const operation =
        kind === "book"
          ? caller().book(bookingInput())
          : kind === "cancel"
            ? caller().cancel({
                requestId: mutationId,
                callId: 31,
                expectedVersion: 1,
                reason: "Unavailable",
              })
            : caller().reschedule({
                requestId: mutationId,
                callId: 31,
                expectedVersion: 1,
                startAt: start,
                endAt: end,
              });
      await expect(operation).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.cancel).not.toHaveBeenCalled();
      expect(mocks.reschedule).not.toHaveBeenCalled();
      expect(tables.staff_call_operations.at(-1).state).toBe("pending");
      expect(tables.staff_calls[0].activeOperationId).not.toBeNull();
    }
  );
  it.each(["actor", "host", "participant", "owner", "state", "link"])(
    "fresh cancellation dispatch denies changed %s after commit",
    async changed => {
      seeded();
      afterCommit = () => {
        if (changed === "actor") tables.users[0].isActive = false;
        else if (changed === "host") tables.staff_calls[0].hostUserId = 20;
        else if (changed === "participant") tables.users[1].archiveId = 77;
        else if (changed === "owner")
          tables.staff_calls[0].activeOperationId = 999;
        else if (changed === "state")
          tables.staff_call_operations.at(-1).state = "needs_recovery";
        else tables.staff_calls[0].providerBookingUid = "different";
      };
      await expect(
        caller().cancel({
          requestId: mutationId,
          callId: 31,
          expectedVersion: 1,
          reason: "Unavailable",
        })
      ).rejects.toBeDefined();
      expect(mocks.cancel).not.toHaveBeenCalled();
    }
  );
  it("group dispatch rechecks active operation between seats and retains immediate acceptance", async () => {
    tables.users.push(eligible(13));
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async input => {
      const result = await original(input);
      afterCommit = () => {
        tables.staff_calls[0].activeOperationId = 999;
      };
      return result;
    });
    await expect(
      caller().book({ ...bookingInput(), format: "group", agentIds: [12, 13] })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(tables.staff_call_participants[0].providerSeatUid).toBe("seat-1");
    expect(tables.staff_call_participants[1].providerSeatUid).toBeNull();
  });
  it("deferred signed C-before-B chain converges to authenticated accepted C even after cancelled B", async () => {
    await caller().book(bookingInput());
    Object.assign(tables.staff_call_participants[0], {
      attendance: "no_show",
      privateNotes: "Keep internal",
      sharedSummary: "Already shared",
      sharedAt: ended,
    });
    const base = {
      event: "BOOKING_RESCHEDULED",
      createdAt: start.toISOString(),
      eventTypeId: 42,
      start: start.toISOString(),
      end: end.toISOString(),
      identity: { callId: 1, participantId: 1, operationId: requestId },
      hostUserId: 7,
    };
    mocks.verify.mockReturnValue({
      ok: true,
      ignored: false,
      value: {
        ...base,
        receiptHash: "c".repeat(64),
        bookingUid: "uid-C",
        previousBookingUid: "uid-B",
      },
    });
    await handleStaffCallsWebhook(Buffer.from("C"), {});
    expect(tables.staff_call_webhook_inbox[0].state).toBe("received");
    expect(mocks.get).not.toHaveBeenCalled();
    mocks.get.mockImplementation(async link => ({
      ok: true,
      value: {
        ...link,
        previousBookingUid: link.bookingUid === "uid-C" ? "uid-B" : "b-new",
        providerBookingId: 101,
        eventTypeId: 42,
        providerHostUserId: 70,
        meetingUrl: null,
        start: start.toISOString(),
        end: end.toISOString(),
        status: link.bookingUid === "uid-C" ? "accepted" : "cancelled",
      },
    }));
    mocks.verify.mockReturnValue({
      ok: true,
      ignored: false,
      value: {
        ...base,
        receiptHash: "b".repeat(64),
        bookingUid: "uid-B",
        previousBookingUid: "b-new",
      },
    });
    await handleStaffCallsWebhook(Buffer.from("B"), {});
    expect(tables.staff_calls[0]).toMatchObject({
      providerBookingUid: "uid-B",
      status: "cancelled",
    });
    await reconcileStaffCallsBatch({ limit: 2 });
    expect(tables.staff_calls[0]).toMatchObject({
      providerBookingUid: "uid-C",
      status: "booked",
    });
    expect(tables.staff_call_webhook_inbox.map(r => r.state)).toEqual([
      "processed",
      "processed",
    ]);
    expect(tables.staff_call_participants[0]).toMatchObject({
      status: "active",
      attendance: "no_show",
      privateNotes: "Keep internal",
      sharedSummary: "Already shared",
    });
  });
  it("signed metadata alone cannot jump to an unrelated authenticated provider UID", async () => {
    await caller().book(bookingInput());
    const event = {
      receiptHash: "c".repeat(64),
      event: "BOOKING_RESCHEDULED",
      createdAt: start.toISOString(),
      bookingUid: "unrelated",
      previousBookingUid: "b-new",
      eventTypeId: 42,
      start: start.toISOString(),
      end: end.toISOString(),
      identity: { callId: 1, participantId: 1, operationId: requestId },
      hostUserId: 7,
    };
    mocks.verify.mockReturnValue({ ok: true, ignored: false, value: event });
    mocks.get.mockResolvedValue({
      ok: true,
      value: {
        ...event.identity,
        hostUserId: 7,
        kind: "oneToOne",
        bookingUid: "unrelated",
        previousBookingUid: "not-current",
        eventTypeId: 42,
        start: start.toISOString(),
        end: end.toISOString(),
        status: "accepted",
      },
    });
    await handleStaffCallsWebhook(Buffer.from("{}"), {});
    expect(tables.staff_calls[0].providerBookingUid).toBe("b-new");
    expect(tables.staff_call_webhook_inbox[0].state).toBe("received");
  });
  it("pending local operation owns call even when a valid external reschedule receipt arrives", async () => {
    await caller().book(bookingInput());
    tables.staff_calls[0].activeOperationId = 99;
    const event = {
      receiptHash: "c".repeat(64),
      event: "BOOKING_RESCHEDULED",
      createdAt: start.toISOString(),
      bookingUid: "other",
      previousBookingUid: "b-new",
      eventTypeId: 42,
      start: start.toISOString(),
      end: end.toISOString(),
      identity: { callId: 1, participantId: 1, operationId: requestId },
      hostUserId: 7,
    };
    mocks.verify.mockReturnValue({ ok: true, ignored: false, value: event });
    await handleStaffCallsWebhook(Buffer.from("{}"), {});
    expect(mocks.get).not.toHaveBeenCalled();
    expect(tables.staff_calls[0].providerBookingUid).toBe("b-new");
    expect(tables.staff_call_webhook_inbox[0].state).toBe("received");
  });
  function workerSeed(n = 3, group = false) {
    const s = new Date(Date.now() + 3600000),
      e = new Date(Date.now() + 5400000);
    tables.staff_calls = group
      ? [
          call({
            id: 1,
            format: "group",
            startAt: s,
            endAt: e,
            providerBookingUid: "group-one",
          }),
        ]
      : Array.from({ length: n }, (_, i) =>
          call({
            id: i + 1,
            startAt: s,
            endAt: e,
            providerBookingUid: `booking-${i + 1}`,
          })
        );
    tables.staff_call_participants = Array.from({ length: n }, (_, i) =>
      participant({
        id: i + 1,
        callId: group ? 1 : i + 1,
        ...(group ? { providerSeatUid: `seat-${i + 1}` } : {}),
      })
    );
    tables.staff_call_operations = (
      group ? [1] : Array.from({ length: n }, (_, i) => i + 1)
    ).map(id => ({
      id,
      requestId: `original-${id}`,
      actorId: 7,
      kind: "book",
      callId: id,
      state: "succeeded",
      updatedAt: ended,
      result: null,
    }));
    mocks.get.mockImplementation(async link => ({
      ok: true,
      value: {
        ...link,
        status: "accepted",
        eventTypeId: 42,
        start: s.toISOString(),
        end: e.toISOString(),
        meetingUrl: null,
      },
    }));
  }
  it("unchanged known calls rotate beyond first bounded batch without business revisions", async () => {
    workerSeed();
    await reconcileStaffCallsBatch({ limit: 2 });
    await reconcileStaffCallsBatch({ limit: 2 });
    expect(mocks.get.mock.calls.map(c => c[0].callId)).toEqual([1, 2, 3, 1]);
    expect(tables.staff_calls.map(c => c.version)).toEqual([1, 1, 1]);
    expect(tables.staff_call_history).toEqual([]);
  });
  it("failed known reads rotate rather than starving later calls", async () => {
    workerSeed();
    mocks.get.mockResolvedValue({
      ok: false,
      code: "UNAVAILABLE",
      uncertain: false,
      message: "Unavailable",
    });
    await reconcileStaffCallsBatch({ limit: 2 });
    await reconcileStaffCallsBatch({ limit: 2 });
    expect(mocks.get.mock.calls.map(c => c[0].callId)).toEqual([1, 2, 3, 1]);
    expect(tables.staff_call_history).toEqual([]);
  });
  it("revoked original operations stay denied but attempts rotate past them", async () => {
    workerSeed(1);
    tables.users.push(eligible(8));
    tables.staff_call_operations.unshift({
      id: 10,
      callId: 10,
      requestId: "revoked",
      actorId: 8,
      kind: "book",
      state: "pending",
      updatedAt: new Date(0),
    });
    await reconcileStaffCallsBatch({ limit: 1 });
    expect(mocks.get).not.toHaveBeenCalled();
    await reconcileStaffCallsBatch({ limit: 1 });
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(tables.staff_call_operations[0].state).toBe("pending");
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("deferred inbox attempts rotate processedAt and do not permanently block a rooted later receipt", async () => {
    workerSeed(1);
    const base = {
      receiptHash: "x".repeat(64),
      event: "BOOKING_RESCHEDULED",
      createdAt: start.toISOString(),
      eventTypeId: 42,
      start: start.toISOString(),
      end: end.toISOString(),
      identity: { callId: 1, participantId: 1, operationId: "original-1" },
      hostUserId: 7,
    };
    tables.staff_call_webhook_inbox = [
      {
        id: 1,
        state: "received",
        processedAt: null,
        event: { ...base, bookingUid: "C", previousBookingUid: "B" },
      },
      {
        id: 2,
        state: "received",
        processedAt: null,
        event: { ...base, bookingUid: "B", previousBookingUid: "booking-1" },
      },
    ];
    mocks.get.mockImplementation(async link => ({
      ok: true,
      value: {
        ...link,
        previousBookingUid: "booking-1",
        eventTypeId: 42,
        status: "cancelled",
        start: start.toISOString(),
        end: end.toISOString(),
        meetingUrl: null,
      },
    }));
    await reconcileStaffCallsBatch({ limit: 1 });
    expect(tables.staff_call_webhook_inbox[0].processedAt).toBeInstanceOf(Date);
    expect(mocks.get).not.toHaveBeenCalled();
    await reconcileStaffCallsBatch({ limit: 1 });
    expect(mocks.get).toHaveBeenCalledWith(
      expect.objectContaining({ bookingUid: "B" })
    );
  });
  it("50-seat known group persists first 25 reads and completes remaining seats next batch", async () => {
    workerSeed(50, true);
    const first = await reconcileStaffCallsBatch({ limit: 25 });
    expect(first).toMatchObject({ checked: 25, recovered: 0, skipped: 1 });
    expect(
      Object.keys(tables.staff_call_operations[0].result.knownRefresh.seats)
    ).toHaveLength(25);
    expect(tables.staff_calls[0].version).toBe(1);
    const second = await reconcileStaffCallsBatch({ limit: 25 });
    expect(second).toMatchObject({ checked: 25, recovered: 1 });
    expect(mocks.get.mock.calls.map(c => c[0].participantId)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 1)
    );
    expect(tables.staff_call_operations[0].result.knownRefresh).toBeNull();
    expect(tables.staff_call_history).toEqual([]);
  });
  it("partial 50-seat refresh never promotes recovery to booked before all exact seats are read", async () => {
    workerSeed(50, true);
    tables.staff_calls[0].status = "needs_recovery";
    await reconcileStaffCallsBatch({ limit: 25 });
    expect(tables.staff_calls[0].status).toBe("needs_recovery");
    await reconcileStaffCallsBatch({ limit: 25 });
    expect(tables.staff_calls[0].status).toBe("booked");
  });
  it("group create and seat cancellation send full durable cohort and fresh known mappings including cancelled seats", async () => {
    tables.users.push(eligible(13));
    await caller().book({
      ...bookingInput(),
      format: "group",
      agentIds: [12, 13],
    });
    expect(mocks.create.mock.calls[0][0]).toMatchObject({
      invitedParticipantIds: [1, 2],
      knownSeats: [],
    });
    expect(mocks.create.mock.calls[1][0]).toMatchObject({
      invitedParticipantIds: [1, 2],
      knownSeats: [{ participantId: 1, seatUid: "seat-1" }],
      expectedBookingUid: "b-new",
    });
    mocks.cancel.mockImplementation(async link => ({
      ok: true,
      value: {
        ...link,
        eventTypeId: 42,
        status: "cancelled",
        start: start.toISOString(),
        end: end.toISOString(),
      },
    }));
    await caller().cancelParticipant({
      requestId: mutationId,
      callId: 1,
      participantId: 1,
      expectedVersion: tables.staff_calls[0].version,
      reason: "Unavailable",
    });
    await caller().cancel({
      requestId: "33333333-3333-4333-8333-333333333333",
      callId: 1,
      expectedVersion: tables.staff_calls[0].version,
      reason: "Cancelled",
    });
    expect(mocks.cancel.mock.calls[1][0]).toMatchObject({
      invitedParticipantIds: [1, 2],
      knownSeats: [
        { participantId: 1, seatUid: "seat-1" },
        { participantId: 2, seatUid: "seat-2" },
      ],
      operationId: requestId,
      participantId: 2,
    });
    expect(mocks.cancel.mock.calls.every(c => c[1] === "seat")).toBe(true);
  });
  it("group read-only recovery sends original metadata and durable full cohort/known seats", async () => {
    tables.users.push(eligible(13));
    mocks.create.mockRejectedValue(new Error("timeout"));
    await caller().book({
      ...bookingInput(),
      format: "group",
      agentIds: [12, 13],
    });
    await caller().reconcile({ requestId });
    expect(mocks.scan).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: requestId,
        invitedParticipantIds: [1, 2],
        knownSeats: [],
      })
    );
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("group dispatch has total deadline, retains accepted seat, and never continues blind writes", async () => {
    tables.users.push(eligible(13));
    const original = mocks.create.getMockImplementation()!;
    const base = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(base);
    mocks.create.mockImplementation(async input => {
      const result = await original(input);
      clock.mockReturnValue(base + 90_001);
      return result;
    });
    try {
      expect(
        await caller().book({
          ...bookingInput(),
          format: "group",
          agentIds: [12, 13],
        })
      ).toMatchObject({ state: "needs_recovery" });
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(tables.staff_call_participants[0].providerSeatUid).toBe("seat-1");
    } finally {
      clock.mockRestore();
    }
  });
  it("mine includes fresh actor binding without exposing extra participant data", async () => {
    seeded();
    const own = await caller(12).mine({
      from: new Date("2020-01-01"),
      to: new Date("2020-01-03"),
    });
    expect(own.actorId).toBe(12);
    expect(own.items).toHaveLength(1);
    expect(own.items[0]).not.toHaveProperty("privateNotes");
  });
});

describe("bounded recovery edge regressions", () => {
  it("known group with pending seat remains recovery even with other accepted seats", async () => {
    const s = new Date(Date.now() + 3600000),
      e = new Date(Date.now() + 5400000);
    tables.staff_calls = [
      call({
        id: 1,
        format: "group",
        startAt: s,
        endAt: e,
        status: "needs_recovery",
        providerBookingUid: "g",
      }),
    ];
    tables.staff_call_participants = [
      participant({ id: 1, callId: 1, providerSeatUid: "s1" }),
      participant({ id: 2, callId: 1, providerSeatUid: "s2" }),
    ];
    tables.staff_call_operations = [
      {
        id: 1,
        callId: 1,
        actorId: 7,
        kind: "book",
        state: "succeeded",
        requestId: "original",
        result: null,
      },
    ];
    mocks.get.mockImplementation(async link => ({
      ok: true,
      value: {
        ...link,
        eventTypeId: 42,
        start: s.toISOString(),
        end: e.toISOString(),
        status: link.participantId === 1 ? "accepted" : "pending",
      },
    }));
    await reconcileStaffCallsBatch({ limit: 2 });
    expect(tables.staff_calls[0].status).toBe("needs_recovery");
  });
  it("50-seat pending recovery rotates cursor durably and confirms only after all original-operation scans", async () => {
    const s = new Date(Date.now() + 3600000),
      e = new Date(Date.now() + 5400000);
    tables.users.push(
      ...Array.from({ length: 49 }, (_, i) => eligible(i + 100))
    );
    tables.staff_calls = [
      call({
        id: 1,
        format: "group",
        startAt: s,
        endAt: e,
        status: "needs_recovery",
        activeOperationId: 1,
        providerBookingUid: null,
        providerEventTypeId: null,
        bookedAt: null,
      }),
    ];
    tables.staff_call_participants = Array.from({ length: 50 }, (_, i) =>
      participant({
        id: i + 1,
        callId: 1,
        agentId: i === 0 ? 12 : i + 99,
        providerSeatUid: null,
        bookedAt: null,
      })
    );
    tables.staff_call_operations = [
      {
        id: 1,
        callId: 1,
        actorId: 7,
        kind: "book",
        state: "needs_recovery",
        requestId,
        payload: { startAt: s.toISOString(), endAt: e.toISOString() },
        result: null,
        lastError: "Uncertain",
        updatedAt: ended,
      },
    ];
    mocks.scan.mockImplementation(async link => ({
      ok: true,
      value: {
        complete: true,
        bookings: [
          {
            ...link,
            bookingUid: "g",
            seatUid: `s${link.participantId}`,
            eventTypeId: 42,
            providerBookingId: 99,
            providerHostUserId: 70,
            status: "accepted",
            meetingUrl: null,
          },
        ],
      },
    }));
    expect(await reconcileStaffCallsBatch({ limit: 25 })).toMatchObject({
      checked: 25,
      recovered: 0,
    });
    expect(tables.staff_call_operations[0].result.reconcileCursor).toBe(25);
    expect(tables.staff_calls[0].status).toBe("needs_recovery");
    expect(await reconcileStaffCallsBatch({ limit: 25 })).toMatchObject({
      checked: 25,
      recovered: 1,
    });
    expect(mocks.scan.mock.calls.map(c => c[0].participantId)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 1)
    );
    expect(tables.staff_calls[0].status).toBe("booked");
  });
  it("known polling preserves revoked original actor denial and rotates attempt without writes", async () => {
    const s = new Date(Date.now() + 3600000),
      e = new Date(Date.now() + 5400000);
    tables.users.push(eligible(8));
    tables.staff_calls = [call({ startAt: s, endAt: e })];
    tables.staff_call_participants = [participant()];
    tables.staff_call_operations = [
      {
        id: 1,
        callId: 31,
        actorId: 8,
        kind: "book",
        state: "succeeded",
        requestId: "original",
      },
    ];
    await reconcileStaffCallsBatch({ limit: 1 });
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(tables.staff_calls[0].updatedAt).not.toEqual(ended);
    expect(tables.staff_calls[0].version).toBe(1);
    expect(tables.staff_call_history).toEqual([]);
  });
});

// Permanent copies of the independent closure review's four safe-behavior assertions.
// The actual service and actual adapter use only the per-instance factory/fetch seam.
describe("final write and selection closure boundaries", () => {
  it("eligible known call is not starved behind active-operation call rows", async () => {
    const s = new Date(Date.now() + 3_600_000),
      e = new Date(Date.now() + 5_400_000);
    tables.staff_calls = [
      call({
        id: 1,
        startAt: s,
        endAt: e,
        status: "needs_recovery",
        activeOperationId: 11,
        updatedAt: new Date(0),
      }),
      call({
        id: 2,
        startAt: s,
        endAt: e,
        status: "needs_recovery",
        activeOperationId: 12,
        updatedAt: new Date(0),
      }),
      call({
        id: 3,
        startAt: s,
        endAt: e,
        updatedAt: new Date(1),
        providerBookingUid: "known-3",
      }),
    ];
    tables.staff_call_participants = [participant({ id: 3, callId: 3 })];
    tables.staff_call_operations = [
      {
        id: 11,
        callId: 1,
        requestId: "denied-1",
        actorId: 8,
        kind: "book",
        state: "pending",
        updatedAt: new Date(0),
      },
      {
        id: 12,
        callId: 2,
        requestId: "denied-2",
        actorId: 8,
        kind: "book",
        state: "pending",
        updatedAt: new Date(0),
      },
      {
        id: 13,
        callId: 3,
        requestId: "original-3",
        actorId: 7,
        kind: "book",
        state: "succeeded",
        updatedAt: new Date(1),
      },
    ];
    mocks.get.mockImplementation(async (link: any) => ({
      ok: true,
      value: {
        ...link,
        eventTypeId: 42,
        status: "accepted",
        start: s.toISOString(),
        end: e.toISOString(),
      },
    }));
    for (let i = 0; i < 4; i++) await reconcileStaffCallsBatch({ limit: 2 });
    expect(
      mocks.get.mock.calls.map(c => c[0].callId),
      "known call 3 must make progress despite revoked pending operations"
    ).toContain(3);
    expect(
      tables.staff_call_operations.slice(0, 2).every(o => o.state === "pending")
    ).toBe(true);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("eligible known calls progress past older unlinked rows before the bounded SQL selection", async () => {
    const s = new Date(Date.now() + 3_600_000),
      e = new Date(Date.now() + 5_400_000);
    tables.staff_calls = [
      call({
        id: 1,
        startAt: s,
        endAt: e,
        status: "needs_recovery",
        providerBookingUid: null,
        updatedAt: new Date(0),
      }),
      call({
        id: 2,
        startAt: s,
        endAt: e,
        providerBookingUid: null,
        updatedAt: new Date(0),
      }),
      call({
        id: 3,
        startAt: s,
        endAt: e,
        providerBookingUid: "known-3",
        updatedAt: new Date(1),
      }),
      call({
        id: 4,
        startAt: s,
        endAt: e,
        providerBookingUid: "known-4",
        updatedAt: new Date(2),
      }),
    ];
    tables.staff_call_participants = [
      participant({ id: 3, callId: 3 }),
      participant({ id: 4, callId: 4 }),
    ];
    tables.staff_call_operations = [3, 4].map(id => ({
      id,
      callId: id,
      requestId: `original-${id}`,
      actorId: 7,
      kind: "book",
      state: "succeeded",
    }));
    mocks.get.mockImplementation(async (link: any) => ({
      ok: true,
      value: {
        ...link,
        eventTypeId: 42,
        status: "accepted",
        start: s.toISOString(),
        end: e.toISOString(),
        meetingUrl: `https://meet.example.test/known-${link.callId}`,
      },
    }));
    expect(await reconcileStaffCallsBatch({ limit: 2 })).toMatchObject({
      checked: 2,
      recovered: 2,
    });
    expect(mocks.get.mock.calls.map(c => c[0].callId)).toEqual([3, 4]);
    expect(
      queries.some(
        q =>
          q.includes("`staff_calls`.`activeOperationId` is null") &&
          q.includes("`staff_calls`.`providerBookingUid` is not null")
      )
    ).toBe(true);
    expect(tables.staff_calls.slice(0, 2).map(c => c.updatedAt)).toEqual([
      new Date(0),
      new Date(0),
    ]);
    expect(tables.staff_calls.map(c => c.version)).toEqual([1, 1, 2, 2]);
    expect(tables.staff_calls.map(c => c.meetingUrl)).toEqual([
      null,
      null,
      "https://meet.example.test/known-3",
      "https://meet.example.test/known-4",
    ]);
    expect(tables.staff_call_history).toEqual([
      expect.objectContaining({
        callId: 3,
        action: "provider.refreshed",
        beforeState: expect.objectContaining({ meetingUrl: null, version: 1 }),
        afterState: expect.objectContaining({
          meetingUrl: "https://meet.example.test/known-3",
          version: 2,
        }),
      }),
      expect.objectContaining({
        callId: 4,
        action: "provider.refreshed",
        beforeState: expect.objectContaining({ meetingUrl: null, version: 1 }),
        afterState: expect.objectContaining({
          meetingUrl: "https://meet.example.test/known-4",
          version: 2,
        }),
      }),
    ]);
  });
  it.each(["book", "cancel", "reschedule"] as const)(
    "fresh grant must still be valid immediately before actual %s POST after adapter preflight",
    async kind => {
      const actual = await vi.importActual<
        typeof import("./staff-calls-provider")
      >("./staff-calls-provider");
      vi.stubEnv(
        "JLT_STAFF_CAL_HOSTS_JSON",
        JSON.stringify({
          "7": {
            apiKey: "cal_mock_CLOSURE_KEY_1234",
            expectedCalUserId: 123,
            oneToOne: { eventTypeId: 11, durationMinutes: 30 },
          },
        })
      );
      if (kind !== "book") {
        tables.staff_calls = [
          call({ providerEventTypeId: "11", providerHostId: "123" }),
        ];
        tables.staff_call_participants = [participant()];
        tables.staff_call_operations = [
          {
            id: 1,
            requestId: "old-book",
            actorId: 7,
            kind: "book",
            callId: 31,
            state: "succeeded",
            payload: {},
            result: null,
            createdAt: ended,
            updatedAt: ended,
          },
        ];
      }
      const posts: string[] = [];
      let revoked = false;
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = new URL(String(input));
        const json = (data: any) =>
          new Response(JSON.stringify({ status: "success", data }), {
            headers: { "content-type": "application/json" },
          });
        const metadata = {
          jltNamespace: "jlt-staff-calls",
          jltHostUserId: "7",
          jltCallId: kind === "book" ? "1" : "31",
          jltParticipantId: kind === "book" ? "1" : "51",
          jltOperationId: kind === "book" ? requestId : "old-book",
        };
        const b = (
          status: string,
          uid = "booking31",
          st = tables.staff_calls[0]?.startAt.toISOString(),
          en = tables.staff_calls[0]?.endAt.toISOString()
        ) => ({
          id: 99,
          uid,
          eventType: { id: 11 },
          hosts: [{ id: 123 }],
          status,
          start: st,
          end: en,
          duration: 30,
          metadata,
          attendees: [{ name: "Person 12", email: "p12@example.test" }],
        });
        if (init?.method === "POST") {
          posts.push(url.pathname);
          return json(
            kind === "cancel"
              ? b("cancelled")
              : kind === "reschedule"
                ? {
                    ...b(
                      "accepted",
                      "moved",
                      start.toISOString(),
                      end.toISOString()
                    ),
                    rescheduledFromUid: "booking31",
                  }
                : b(
                    "accepted",
                    "created",
                    start.toISOString(),
                    end.toISOString()
                  )
          );
        }
        if (url.pathname === "/v2/me") return json({ id: 123 });
        if (url.pathname === "/v2/event-types/11") {
          if (
            kind === "book" &&
            tables.staff_call_operations.some(o => o.state === "pending")
          ) {
            tables.staff_role_assignments = [];
            revoked = true;
          }
          return json({
            id: 11,
            ownerId: 123,
            users: [{ id: 123 }],
            lengthInMinutes: 30,
            isInstantEvent: false,
            recurrence: null,
            seatsPerTimeSlot: null,
            seats: null,
          });
        }
        if (url.pathname === "/v2/slots")
          return json({
            "2090-01-02": [
              { start: start.toISOString(), end: end.toISOString() },
            ],
          });
        if (url.pathname === "/v2/bookings/booking31") {
          tables.staff_role_assignments = [];
          revoked = true;
          return json(b("accepted"));
        }
        throw new Error("Unexpected mocked route " + url.pathname);
      });
      const service = createStaffCallsService({
        providerFactory: resolveParticipant =>
          new actual.StaffCallsProvider({ resolveParticipant, fetch }),
      });
      try {
        const pending =
          kind === "book"
            ? service.book(7, bookingInput())
            : kind === "cancel"
              ? service.cancel(7, {
                  requestId: "22222222-2222-4222-8222-222222222222",
                  callId: 31,
                  expectedVersion: 1,
                  reason: "Unavailable",
                })
              : service.reschedule(7, {
                  requestId: "22222222-2222-4222-8222-222222222222",
                  callId: 31,
                  expectedVersion: 1,
                  startAt: start,
                  endAt: end,
                });
        await expect(pending).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(revoked).toBe(true);
        expect(
          posts,
          "no provider write after revocation during authenticated preflight"
        ).toEqual([]);
        expect(tables.staff_call_operations.at(-1).state).toBe("pending");
        expect(tables.staff_calls[0].activeOperationId).toBe(
          tables.staff_call_operations.at(-1).id
        );
        expect(
          tables.staff_call_history.some(h =>
            /\.(succeeded|failed|needs_recovery)$/.test(h.action)
          )
        ).toBe(false);
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );
});

describe("per-write core authorization capability", () => {
  it.each([
    "actor",
    "grant",
    "host",
    "participant",
    "participant_status",
    "op_actor",
    "active_operation",
    "operation_state",
    "link",
  ] as const)(
    "final cancellation guard rejects changed %s inside provider preflight without recording uncertainty",
    async changed => {
      await caller().book(bookingInput());
      const posts: number[] = [];
      mocks.cancel.mockImplementation(async (_link, _scope, guard) => {
        expect(guard).toBeTypeOf("function");
        if (changed === "actor") tables.users[0].isActive = false;
        else if (changed === "grant") tables.staff_role_assignments = [];
        else if (changed === "host") tables.staff_calls[0].hostUserId = 20;
        else if (changed === "participant") tables.users[1].archiveId = 99;
        else if (changed === "participant_status")
          tables.staff_call_participants[0].status = "cancelled";
        else if (changed === "op_actor")
          tables.staff_call_operations.at(-1).actorId = 20;
        else if (changed === "active_operation")
          tables.staff_calls[0].activeOperationId = 999;
        else if (changed === "operation_state")
          tables.staff_call_operations.at(-1).state = "needs_recovery";
        else tables.staff_calls[0].providerBookingUid = "changed-link";
        await guard();
        posts.push(1);
        throw new Error("Guard incorrectly allowed a write");
      });
      const beforeHistory = tables.staff_call_history.length;
      await expect(
        caller().cancel({
          requestId: "22222222-2222-4222-8222-222222222222",
          callId: 1,
          expectedVersion: tables.staff_calls[0].version,
          reason: "Unavailable",
        })
      ).rejects.toMatchObject({
        code: ["actor", "grant", "host", "participant"].includes(changed)
          ? "FORBIDDEN"
          : changed === "participant_status"
            ? "BAD_REQUEST"
            : "CONFLICT",
      });
      expect(posts).toEqual([]);
      expect(tables.staff_call_operations.at(-1).state).toBe(
        changed === "operation_state" ? "needs_recovery" : "pending"
      );
      expect(
        tables.staff_call_history.slice(beforeHistory).map(h => h.action)
      ).toEqual(["cancel.pending"]);
    }
  );
  it.each(["book", "cancel", "reschedule"] as const)(
    "every group %s seat receives its own final guard; a denial retains accepted first-seat progress and stops later writes",
    async kind => {
      tables.users.push(eligible(13), eligible(14));
      const input = {
        ...bookingInput(),
        format: "group" as const,
        agentIds: [12, 13, 14],
      };
      if (kind !== "book") await caller().book(input);
      const posts: number[] = [];
      const guards: unknown[] = [];
      const method = async (link: any, guard: () => Promise<void>) => {
        expect(guard).toBeTypeOf("function");
        guards.push(guard);
        if (guards.length === 2) tables.staff_role_assignments = [];
        await guard();
        posts.push(link.participantId);
        return {
          ok: true,
          value: {
            ...link,
            bookingUid: "b-new",
            seatUid: `seat-${link.participantId}`,
            providerBookingId: 99,
            eventTypeId: 42,
            start: start.toISOString(),
            end: end.toISOString(),
            status: kind === "cancel" ? "cancelled" : "accepted",
          },
        };
      };
      mocks.create.mockImplementation(async (input, guard) =>
        method(input, guard)
      );
      mocks.cancel.mockImplementation(async (link, _scope, guard) =>
        method(link, guard)
      );
      mocks.reschedule.mockImplementation(async (link, _start, guard) =>
        method(link, guard)
      );
      const pending =
        kind === "book"
          ? caller().book(input)
          : kind === "cancel"
            ? caller().cancel({
                requestId: "22222222-2222-4222-8222-222222222222",
                callId: 1,
                expectedVersion: tables.staff_calls[0].version,
                reason: "Unavailable",
              })
            : caller().reschedule({
                requestId: "22222222-2222-4222-8222-222222222222",
                callId: 1,
                expectedVersion: tables.staff_calls[0].version,
                startAt: start,
                endAt: end,
              });
      await expect(pending).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(posts).toEqual([1]);
      expect(guards).toHaveLength(2);
      expect(guards[0]).not.toBe(guards[1]);
      const op = tables.staff_call_operations.at(-1);
      expect(op.state).toBe("pending");
      expect(Object.keys(op.result.seats)).toEqual(["1"]);
      expect(tables.staff_calls[0].activeOperationId).toBe(op.id);
      expect(tables.staff_call_participants[0].providerSeatUid).toBe("seat-1");
      expect(op.result.seats["1"].operationId).toBe(requestId);
      if (kind === "book")
        expect(tables.staff_call_participants[1].providerSeatUid).toBeNull();
      if (kind === "cancel") {
        expect(tables.staff_call_participants[0].status).toBe("cancelled");
        expect(tables.staff_call_participants[1].status).toBe("active");
      }
    }
  );
  it("group participant cancellation receives the final exact original-link guard", async () => {
    tables.users.push(eligible(13));
    await caller().book({
      ...bookingInput(),
      format: "group",
      agentIds: [12, 13],
    });
    const posts: number[] = [];
    mocks.cancel.mockImplementation(async (link, scope, guard) => {
      expect(link).toMatchObject({
        participantId: 2,
        seatUid: "seat-2",
        operationId: requestId,
      });
      expect(scope).toBe("seat");
      tables.staff_call_participants[1].providerSeatUid = "changed-seat";
      await guard();
      posts.push(link.participantId);
      throw new Error("Guard incorrectly allowed a write");
    });
    await expect(
      caller().cancelParticipant({
        requestId: "22222222-2222-4222-8222-222222222222",
        callId: 1,
        participantId: 2,
        expectedVersion: tables.staff_calls[0].version,
        reason: "Unavailable",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(posts).toEqual([]);
    expect(tables.staff_call_operations.at(-1).state).toBe("pending");
    expect(tables.staff_call_participants.map(p => p.status)).toEqual([
      "active",
      "active",
    ]);
  });
});

describe("self-service booking uses the existing bounded ledger (offline)", () => {
  const mutationId = "22222222-2222-4222-8222-222222222222";
  const thirdId = "33333333-3333-4333-8333-333333333333";
  const supportEnd = new Date("2090-01-02T12:15:00Z");
  const selfInput = (
    appointmentType:
      | "support"
      | "development"
      | "accountability"
      | "orbit_support" = "support"
  ) => ({
    requestId,
    hostUserId: 7,
    appointmentType,
    reasonKey: "onboarding" as const,
    reasonExplanation: "A short private agenda",
    startAt: start,
    endAt:
      appointmentType === "support" || appointmentType === "accountability"
        ? supportEnd
        : end,
  });
  function successfulBooking(input: any, overrides: any = {}) {
    return {
      ...input,
      provider: "cal.com",
      providerBookingId: 99,
      providerHostUserId: 123,
      eventTypeId: (
        {
          support: 42,
          development: 43,
          accountability: 44,
          orbit_support: 45,
        } as Record<string, number>
      )[input.appointmentType],
      meetingUrl: "https://meet.example.test/private",
      bookingUid: "b-self",
      start: start.toISOString(),
      end: (input.appointmentType === "support" ||
      input.appointmentType === "accountability"
        ? supportEnd
        : end
      ).toISOString(),
      status: "accepted",
      ...overrides,
    };
  }
  beforeEach(() => {
    mocks.selfHosts.mockReturnValue([7]);
    mocks.status.mockResolvedValue({
      state: "READY",
      oneToOne: { ready: true },
      group: { ready: true, capacity: 10 },
      support: { ready: true, durationMinutes: 15 },
      development: { ready: true, durationMinutes: 30 },
      accountability: { ready: true, durationMinutes: 15 },
      orbit_support: { ready: true, durationMinutes: 30 },
    });
    mocks.slots.mockImplementation(async (input: any) => ({
      ok: true,
      value: [
        {
          start: input.start,
          end: new Date(
            Date.parse(input.start) +
              (input.appointmentType === "support" ||
              input.appointmentType === "accountability"
                ? 15
                : 30) *
                60_000
          ).toISOString(),
        },
      ],
    }));
    mocks.create.mockImplementation(async (input: any, guard: any) => {
      await guard();
      return { ok: true, value: successfulBooking(input) };
    });
  });
  describe("link-only calendar access through the actual router and ledger", () => {
    const root =
      "synthetic-calendar-root-ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789";
    const snapshot = (
      version = 1,
      mode: "link_only" | "staff_only" = "link_only"
    ) => ({
      raw: undefined,
      revision: version,
      modes: { 7: mode, 20: "public" as const },
      linkVersions: { 7: version, 20: 1 },
    });
    const tokenFor = (hostId = 7, version = 1) =>
      createHmac("sha256", staffCalendarPurposeKey("booking-link"))
        .update(`${hostId}:${version}`)
        .digest("base64url");
    async function configured<T>(
      fn: (token: string) => Promise<T>,
      version = 1,
      mode: "link_only" | "staff_only" = "link_only",
      bindToken = true
    ) {
      vi.stubEnv("JWT_SECRET", root);
      try {
        const token = tokenFor(7, version);
        return await runWithStaffCalendarConfiguration(
          snapshot(version, mode),
          () => fn(token),
          bindToken ? { hostUserId: 7, bookingLinkToken: token } : undefined
        );
      } finally {
        vi.unstubAllEnvs();
      }
    }
    it("never lists a link-only host in the ordinary public directory, even in a valid link scope", async () => {
      mocks.selfHosts.mockReturnValue([7, 20]);
      await configured(async () => {
        expect(await caller(12).selfBookingHosts()).toEqual([
          { id: 20, name: "Person 20" },
        ]);
        expect(mocks.status).not.toHaveBeenCalled();
        expect(mocks.slots).not.toHaveBeenCalled();
      });
    });
    it("adds only the exact linked host after a valid token, not arbitrary guessed hosts", async () => {
      mocks.selfHosts.mockReturnValue([]);
      mocks.appointmentTypes.mockReturnValue(undefined);
      mocks.duration.mockReturnValue(undefined);
      await configured(
        async token => {
          expect(
            await caller(12).selfBookingHosts({
              hostUserId: 7,
              bookingLinkToken: token,
            })
          ).toEqual([{ id: 7, name: "Person 7" }]);
          await expect(
            caller(12).selfBookingHosts({
              hostUserId: 7,
              bookingLinkToken: tokenFor(20),
            })
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(mocks.status).not.toHaveBeenCalled();
        },
        1,
        "link_only",
        false
      );
    });
    it.each(["missing", "wrong", "rotated", "staff_only"] as const)(
      "denies %s capability before slot reads, ledger writes or provider creation",
      async kind => {
        await configured(
          async token => {
            const bookingLinkToken =
              kind === "missing"
                ? undefined
                : kind === "wrong"
                  ? "A".repeat(43)
                  : token;
            const input = {
              ...selfInput(),
              ...(bookingLinkToken ? { bookingLinkToken } : {}),
            };
            if (kind === "rotated") input.bookingLinkToken = tokenFor(7, 1);
            await expect(caller(12).selfBook(input)).rejects.toMatchObject({
              code: "FORBIDDEN",
            });
            await expect(
              caller(12).selfAvailability({
                hostUserId: 7,
                appointmentType: "support",
                from: start,
                to: supportEnd,
                ...(input.bookingLinkToken
                  ? { bookingLinkToken: input.bookingLinkToken }
                  : {}),
              })
            ).rejects.toMatchObject({ code: "FORBIDDEN" });
            expect(mocks.status).not.toHaveBeenCalled();
            expect(mocks.slots).not.toHaveBeenCalled();
            expect(mocks.create).not.toHaveBeenCalled();
            expect(writes).toEqual([]);
          },
          kind === "rotated" ? 2 : 1,
          kind === "staff_only" ? "staff_only" : "link_only",
          false
        );
      }
    );
    it.each([
      "support",
      "development",
      "accountability",
      "orbit_support",
    ] as const)(
      "books linked %s with the existing ledger but never persists the capability",
      async type => {
        await configured(async token => {
          expect(
            await caller(12).selfBook({
              ...selfInput(type),
              bookingLinkToken: token,
            })
          ).toMatchObject({ state: "succeeded", status: "booked" });
          expect(mocks.create).toHaveBeenCalledTimes(1);
          expect(tables.staff_call_operations).toHaveLength(1);
          expect(tables.staff_call_operations[0].payload).toMatchObject({
            selfService: true,
            agentIds: [12],
            appointmentType: type,
          });
          const persisted = JSON.stringify([
            tables.staff_call_operations,
            tables.staff_call_history,
            tables.staff_calls,
            tables.staff_call_participants,
          ]);
          expect(persisted).not.toContain(token);
          expect(persisted).not.toContain("bookingLinkToken");
        });
      }
    );
    it("retains exact own-call host and reschedule-slot access after rotation without granting new booking access", async () => {
      const booked = await configured(token =>
        caller(12).selfBook({ ...selfInput(), bookingLinkToken: token })
      );
      mocks.status.mockClear();
      mocks.slots.mockClear();
      mocks.create.mockClear();
      await configured(
        async () => {
          expect(
            await caller(12).selfBookingHosts({ callId: booked.callId })
          ).toEqual([{ id: 7, name: "Person 7" }]);
          expect(
            await caller(12).selfAvailability({
              callId: booked.callId,
              hostUserId: 7,
              appointmentType: "support",
              from: start,
              to: supportEnd,
            })
          ).toMatchObject({ connected: true });
          await expect(
            caller(12).selfAvailability({
              callId: booked.callId,
              hostUserId: 20,
              appointmentType: "support",
              from: start,
              to: supportEnd,
            })
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
          await expect(
            caller(12).selfAvailability({
              callId: booked.callId,
              hostUserId: 7,
              appointmentType: "development",
              from: start,
              to: end,
            })
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
          await expect(
            caller(12).selfBook({ ...selfInput(), requestId: mutationId })
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(mocks.create).not.toHaveBeenCalled();
        },
        2,
        "link_only",
        false
      );
    });
    it.each(["reschedule", "cancel"] as const)(
      "allows an owned %s after rotation without the original link",
      async kind => {
        const booked = await configured(token =>
          caller(12).selfBook({ ...selfInput(), bookingLinkToken: token })
        );
        const c = tables.staff_calls[0];
        const nextStart = new Date("2090-01-03T12:00:00Z"),
          nextEnd = new Date("2090-01-03T12:15:00Z");
        const fn = kind === "reschedule" ? mocks.reschedule : mocks.cancel;
        fn.mockImplementationOnce(
          async (link: any, _input: any, guard: any) => {
            await guard();
            return {
              ok: true,
              value: successfulBooking(
                link,
                kind === "cancel"
                  ? { status: "cancelled" }
                  : {
                      start: nextStart.toISOString(),
                      end: nextEnd.toISOString(),
                    }
              ),
            };
          }
        );
        await configured(
          async () => {
            const result =
              kind === "reschedule"
                ? await caller(12).selfReschedule({
                    requestId: mutationId,
                    callId: booked.callId,
                    expectedVersion: c.version,
                    startAt: nextStart,
                    endAt: nextEnd,
                  })
                : await caller(12).selfCancel({
                    requestId: mutationId,
                    callId: booked.callId,
                    expectedVersion: c.version,
                    reason: "Unavailable",
                  });
            expect(result).toMatchObject({
              state: "succeeded",
              status: kind === "cancel" ? "cancelled" : "booked",
            });
            expect(fn).toHaveBeenCalledTimes(1);
            expect(
              tables.staff_call_operations.every(
                op => !JSON.stringify(op).includes("bookingLinkToken")
              )
            ).toBe(true);
          },
          2,
          "link_only",
          false
        );
      }
    );
    it("reconciles an uncertain owned booking after rotation without starting another appointment", async () => {
      mocks.create.mockResolvedValueOnce({
        ok: false,
        code: "UNCERTAIN",
        message: "Timeout",
        uncertain: true,
      });
      await configured(async token => {
        expect(
          await caller(12).selfBook({ ...selfInput(), bookingLinkToken: token })
        ).toMatchObject({ state: "needs_recovery" });
      });
      const identity = mocks.create.mock.calls[0]![0];
      mocks.scan.mockResolvedValueOnce({
        ok: true,
        value: { complete: true, bookings: [successfulBooking(identity)] },
      });
      await configured(
        async () => {
          expect(await caller(12).selfReconcile({ requestId })).toMatchObject({
            state: "succeeded",
            status: "booked",
          });
          expect(mocks.create).toHaveBeenCalledTimes(1);
          expect(tables.staff_calls).toHaveLength(1);
        },
        2,
        "link_only",
        false
      );
    });
    it("does not turn another agent's existing call ID into availability access", async () => {
      const booked = await configured(token =>
        caller(12).selfBook({ ...selfInput(), bookingLinkToken: token })
      );
      tables.users.push(eligible(13));
      mocks.status.mockClear();
      mocks.slots.mockClear();
      await configured(
        async () => {
          await expect(
            caller(13).selfBookingHosts({ callId: booked.callId })
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
          await expect(
            caller(13).selfAvailability({
              callId: booked.callId,
              hostUserId: 7,
              appointmentType: "support",
              from: start,
              to: supportEnd,
            })
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(mocks.status).not.toHaveBeenCalled();
          expect(mocks.slots).not.toHaveBeenCalled();
        },
        2,
        "link_only",
        false
      );
    });
    it("still permits an ordinary public host without a bearer", async () => {
      await configured(
        async () => {
          expect(
            await caller(12).selfAvailability({
              hostUserId: 20,
              appointmentType: "support",
              from: start,
              to: supportEnd,
            })
          ).toMatchObject({ connected: true });
        },
        1,
        "link_only",
        false
      );
    });
  });
  it("returns only opted-in currently authorised minimal hosts, not a directory", async () => {
    mocks.selfHosts.mockReturnValue([7, 12, 20]);
    expect(await caller(12).selfBookingHosts()).toEqual([
      { id: 7, name: "Person 7" },
      { id: 20, name: "Person 20" },
    ]);
    tables.users[0].isActive = false;
    expect(await caller(12).selfBookingHosts()).toEqual([
      { id: 20, name: "Person 20" },
    ]);
    expect(mocks.status).not.toHaveBeenCalled();
    mocks.selfHosts.mockReturnValue([]);
    mocks.appointmentTypes.mockReturnValue(undefined);
    mocks.duration.mockReturnValue(undefined);
    expect(await caller(12).selfBookingHosts()).toEqual([]);
  });
  it.each([
    "support",
    "development",
    "accountability",
    "orbit_support",
  ] as const)(
    "books %s with server-derived agent identity and private optional agenda",
    async type => {
      const result = await caller(12).selfBook(selfInput(type));
      expect(result).toMatchObject({ state: "succeeded", status: "booked" });
      expect(Object.keys(result).sort()).toEqual([
        "callId",
        "message",
        "requestId",
        "state",
        "status",
      ]);
      expect(tables.staff_call_participants).toHaveLength(1);
      expect(tables.staff_call_participants[0].agentId).toBe(12);
      expect(tables.staff_call_operations[0]).toMatchObject({
        actorId: 12,
        payload: {
          selfService: true,
          appointmentType: type,
          format: "one_to_one",
          agentIds: [12],
          reasonKey: "onboarding",
        },
      });
      expect(tables.staff_calls[0].reasonExplanation).toBe(
        "A short private agenda"
      );
      expect(mocks.create.mock.calls[0][0]).toMatchObject({
        appointmentType: type,
        kind: "oneToOne",
      });
      expect(mocks.slots.mock.calls[0][0].appointmentType).toBe(type);
      const mine = await caller(12).mine({ from: start, to: end });
      expect(mine.items[0].reasonExplanation).toBeNull();
      expect(mine.items[0]).toHaveProperty("appointmentType", type);
      expect(mine.items[0]).not.toHaveProperty("selfService");
    }
  );
  it.each([
    "agentIds",
    "agentId",
    "actorId",
    "name",
    "email",
    "format",
    "selfService",
    "sourceCommand",
  ])(
    "rejects forged self booking field %s before any provider request",
    async key => {
      await expect(
        caller(12).selfBook({
          ...selfInput(),
          [key]: key === "agentIds" ? [7] : "forged",
        } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mocks.status).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
    }
  );
  it.each([
    { isActive: false },
    { mustChangePassword: true },
    { portalStatus: "paused" },
    { archiveId: 5 },
    { crmStatus: "cancelled" },
    { businessId: 9 },
  ])("fresh self agent ineligibility %j overrides session", async flags => {
    Object.assign(tables.users[1], flags);
    await expect(caller(12).selfBook(selfInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each(["inactive", "grant", "opt-in"])(
    "rejects %s host before booking",
    async change => {
      if (change === "inactive") tables.users[0].isActive = false;
      if (change === "grant") tables.staff_role_assignments = [];
      if (change === "opt-in") mocks.selfHosts.mockReturnValue([]);
      await expect(caller(12).selfBook(selfInput())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mocks.create).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
    }
  );
  it("does not grant any staff permissions or accept admin impersonation through self methods", async () => {
    for (const invoke of [
      () => caller(12).hosts(),
      () => caller(12).agents({}),
      () => caller(12).book(bookingInput()),
      () => caller(20, "admin").selfBookingHosts(),
      () => caller(12, "admin").book(bookingInput()),
    ])
      await expect(invoke()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await caller(12).selfBook(selfInput());
    const callId = tables.staff_calls[0].id;
    for (const invoke of [
      () =>
        caller(12).cancel({
          requestId: mutationId,
          callId,
          expectedVersion: 3,
          reason: "x",
        }),
      () =>
        caller(12).saveNotes({
          callId,
          participantId: 1,
          expectedVersion: 2,
          attendance: "attended",
          outcome: "completed",
          privateNotes: "No access",
        }),
      () => caller(12).agentHistory({ agentId: 12 }),
      () => caller(12).reconcile({ requestId }),
    ])
      await expect(invoke()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("availability rejects forged identity, overbroad dates and wrong-duration provider slots", async () => {
    const availability = {
      hostUserId: 7,
      appointmentType: "support" as const,
      from: start,
      to: end,
    };
    await expect(
      caller(12).selfAvailability({ ...availability, agentIds: [7] } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller(12).selfAvailability({
        ...availability,
        to: new Date(start.getTime() + 32 * 86_400_000),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    mocks.slots.mockResolvedValue({
      ok: true,
      value: [{ start: start.toISOString(), end: end.toISOString() }],
    });
    expect((await caller(12).selfAvailability(availability)).slots).toEqual([]);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("fails closed on profile readiness even when the legacy connection is ready", async () => {
    mocks.status.mockResolvedValue({
      state: "READY",
      oneToOne: { ready: true },
      group: { ready: true },
      support: { ready: false },
    });
    expect(
      await caller(12).selfAvailability({
        hostUserId: 7,
        appointmentType: "support",
        from: start,
        to: end,
      })
    ).toMatchObject({ connected: false, slots: [] });
    expect(mocks.slots).not.toHaveBeenCalled();
  });
  it.each([
    "support",
    "development",
    "accountability",
    "orbit_support",
  ] as const)(
    "rejects wrong fixed duration for %s and typed groups",
    async type => {
      await expect(
        caller(12).selfBook({
          ...selfInput(type),
          endAt:
            type === "support" || type === "accountability" ? end : supportEnd,
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        caller().book({
          ...bookingInput(),
          format: "group",
          appointmentType: type,
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        caller().availability({
          hostUserId: 7,
          agentIds: [12],
          format: "group",
          appointmentType: type,
          from: start,
          to: end,
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
  it("managed typed booking preserves profile and agenda without changing legacy booking semantics", async () => {
    const result = await caller().book({
      ...bookingInput(),
      appointmentType: "support",
      endAt: supportEnd,
      reasonExplanation: "Staff agenda",
    });
    expect(result.state).toBe("succeeded");
    expect(tables.staff_call_operations[0].payload.appointmentType).toBe(
      "support"
    );
    expect(tables.staff_calls[0].reasonExplanation).toBe("Staff agenda");
  });
  it("replays the same self request once, rejects changed profile or cross-agent replay", async () => {
    await caller(12).selfBook(selfInput());
    expect(await caller(12).selfBook(selfInput())).toMatchObject({
      state: "succeeded",
    });
    await expect(
      caller(12).selfBook(selfInput("development"))
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller(7).selfBook(selfInput())).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(tables.staff_calls).toHaveLength(1);
  });
  it.each(["actor", "host", "grant", "opt-in", "participant"])(
    "final per-write guard denies revoked %s without a provider POST",
    async revoked => {
      const posts: string[] = [];
      mocks.create.mockImplementation(async (_input: any, guard: any) => {
        if (revoked === "actor") tables.users[1].isActive = false;
        if (revoked === "host") tables.users[0].isActive = false;
        if (revoked === "grant") tables.staff_role_assignments = [];
        if (revoked === "opt-in") mocks.selfHosts.mockReturnValue([]);
        if (revoked === "participant")
          tables.staff_call_participants[0].agentId = 7;
        await guard();
        posts.push("create");
        throw new Error("Should not dispatch");
      });
      await expect(caller(12).selfBook(selfInput())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(posts).toEqual([]);
      expect(tables.staff_call_operations[0].state).toBe("pending");
      expect(tables.staff_calls[0].activeOperationId).toBe(
        tables.staff_call_operations[0].id
      );
    }
  );
  it("rechecks authority after availability await and after successful provider write", async () => {
    mocks.slots.mockImplementationOnce(async () => {
      tables.staff_role_assignments = [];
      return { ok: true, value: [] };
    });
    await expect(
      caller(12).selfAvailability({
        hostUserId: 7,
        appointmentType: "support",
        from: start,
        to: end,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    tables.staff_role_assignments = [
      { id: 1, userId: 7, staffRole: "agent_engagement", isActive: true },
    ];
    mocks.create.mockImplementationOnce(async (input: any, guard: any) => {
      await guard();
      tables.users[1].isActive = false;
      return { ok: true, value: successfulBooking(input) };
    });
    await expect(caller(12).selfBook(selfInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(tables.staff_call_operations[0].state).toBe("pending");
  });
  it.each([
    "support",
    "development",
    "accountability",
    "orbit_support",
  ] as const)(
    "uncertain %s booking stays reserved; exact own recovery reads the typed original without another create",
    async type => {
      let metadata: any;
      mocks.create.mockImplementationOnce(async (input: any) => {
        metadata = input;
        throw new Error("Transport uncertain");
      });
      expect(await caller(12).selfBook(selfInput(type))).toMatchObject({
        state: "needs_recovery",
      });
      expect(await caller(12).selfBook(selfInput(type))).toMatchObject({
        state: "needs_recovery",
      });
      await expect(
        caller(7).selfReconcile({ requestId })
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await caller(12).selfReconcile({ requestId })).toMatchObject({
        state: "needs_recovery",
      });
      expect(mocks.scan.mock.calls[0][0]).toMatchObject({
        appointmentType: type,
        operationId: requestId,
        callId: 1,
        participantId: 1,
      });
      mocks.scan.mockResolvedValue({
        ok: true,
        value: { complete: true, bookings: [successfulBooking(metadata)] },
      });
      expect(await caller(12).selfReconcile({ requestId })).toMatchObject({
        state: "succeeded",
        status: "booked",
      });
      expect(mocks.create).toHaveBeenCalledTimes(1);
    }
  );
  it.each(["profile", "duration"])(
    "does not confirm a provider %s mismatch",
    async mismatch => {
      mocks.create.mockImplementationOnce(async (input: any) => ({
        ok: true,
        value: successfulBooking(
          input,
          mismatch === "profile"
            ? { appointmentType: "development" }
            : { end: end.toISOString() }
        ),
      }));
      expect(await caller(12).selfBook(selfInput())).toMatchObject({
        state: "needs_recovery",
      });
      expect(tables.staff_calls[0].providerBookingUid).toBeNull();
      expect(tables.staff_call_operations[0].state).toBe("needs_recovery");
    }
  );
  it.each([
    "support",
    "development",
    "accountability",
    "orbit_support",
  ] as const)(
    "only the exact active own one-to-one can reschedule/cancel; original %s profile survives changes and recovery",
    async type => {
      await caller(12).selfBook(selfInput(type));
      const c = tables.staff_calls[0];
      await expect(
        caller(7).selfCancel({
          requestId: mutationId,
          callId: c.id,
          expectedVersion: c.version,
          reason: "No",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller(12).selfReschedule({
          requestId: mutationId,
          callId: c.id,
          expectedVersion: c.version,
          startAt: new Date("2090-01-03T12:00:00Z"),
          endAt: new Date(
            new Date("2090-01-03T12:00:00Z").getTime() +
              (type === "support" || type === "accountability" ? 30 : 15) *
                60_000
          ),
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const movedStart = new Date("2090-01-03T12:00:00Z"),
        movedEnd = new Date(
          movedStart.getTime() +
            (type === "support" || type === "accountability" ? 15 : 30) * 60_000
        );
      mocks.reschedule.mockImplementationOnce(
        async (link: any, _start: any, guard: any) => {
          expect(link.appointmentType).toBe(type);
          expect(link.operationId).toBe(requestId);
          await guard();
          return {
            ok: false,
            code: "UNCERTAIN",
            message: "Timeout",
            uncertain: true,
          };
        }
      );
      expect(
        await caller(12).selfReschedule({
          requestId: mutationId,
          callId: c.id,
          expectedVersion: c.version,
          startAt: movedStart,
          endAt: movedEnd,
        })
      ).toMatchObject({ state: "needs_recovery" });
      mocks.get.mockImplementationOnce(async (link: any) => ({
        ok: true,
        value: successfulBooking(link, {
          start: movedStart.toISOString(),
          end: movedEnd.toISOString(),
        }),
      }));
      expect(
        await caller(12).selfReconcile({ requestId: mutationId })
      ).toMatchObject({ state: "succeeded" });
      expect(mocks.get.mock.calls[0][0]).toMatchObject({
        appointmentType: type,
        operationId: requestId,
      });
      mocks.cancel.mockImplementationOnce(
        async (link: any, scope: any, guard: any) => {
          expect(scope).toBe("meeting");
          await guard();
          return {
            ok: true,
            value: successfulBooking(link, {
              status: "cancelled",
              start: movedStart.toISOString(),
              end: movedEnd.toISOString(),
            }),
          };
        }
      );
      expect(
        await caller(12).selfCancel({
          requestId: thirdId,
          callId: c.id,
          expectedVersion: c.version,
          reason: "Unavailable",
        })
      ).toMatchObject({ state: "succeeded", status: "cancelled" });
      expect(
        await caller(12).selfCancel({
          requestId: thirdId,
          callId: c.id,
          expectedVersion: c.version - 2,
          reason: "Unavailable",
        })
      ).toMatchObject({ state: "succeeded" });
      expect(mocks.cancel).toHaveBeenCalledTimes(1);
      expect(tables.staff_call_operations.every(o => o.actorId === 12)).toBe(
        true
      );
    }
  );
  it.each(["group", "cancelled participant", "additional participant"])(
    "self mutation rejects %s call",
    async changed => {
      await caller(12).selfBook(selfInput());
      if (changed === "group") tables.staff_calls[0].format = "group";
      if (changed === "cancelled participant")
        tables.staff_call_participants[0].status = "cancelled";
      if (changed === "additional participant")
        tables.staff_call_participants.push(
          participant({ id: 3, callId: 1, agentId: 7 })
        );
      await expect(
        caller(12).selfCancel({
          requestId: mutationId,
          callId: 1,
          expectedVersion: 3,
          reason: "No",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.cancel).not.toHaveBeenCalled();
    }
  );
  it("provider identity resolution permits only a valid pending self operation and its exact participant", async () => {
    let resolve!: (identity: any, host: number) => Promise<any>;
    const service = createStaffCallsService({
      providerFactory: resolver => {
        resolve = resolver;
        return {
          getConnectionStatus: mocks.status,
          getBookableSlots: mocks.slots,
          createBooking: vi.fn(async (input: any, guard: any) => {
            expect(await resolve(input, 7)).toEqual({
              name: "Person 12",
              email: "p12@example.test",
            });
            expect(
              await resolve({ ...input, participantId: 999 }, 7)
            ).toBeNull();
            expect(await resolve(input, 20)).toBeNull();
            await guard();
            return { ok: true, value: successfulBooking(input) };
          }),
        } as any;
      },
    });
    await expect(service.selfBook(12, selfInput())).resolves.toMatchObject({
      state: "succeeded",
    });
    expect(
      await resolve({ operationId: requestId, callId: 1, participantId: 1 }, 7)
    ).toBeNull();
  });
  it("finite batch recovery uses original self actor and typed read, never elevated staff impersonation", async () => {
    let metadata: any;
    mocks.create.mockImplementationOnce(async (input: any) => {
      metadata = input;
      throw new Error("Uncertain");
    });
    await caller(12).selfBook(selfInput("development"));
    mocks.scan.mockResolvedValue({
      ok: true,
      value: { complete: true, bookings: [successfulBooking(metadata)] },
    });
    expect(await reconcileStaffCallsBatch({ limit: 2 })).toMatchObject({
      recovered: 1,
    });
    expect(mocks.scan.mock.calls[0][0]).toMatchObject({
      appointmentType: "development",
    });
    expect(tables.staff_call_operations[0].actorId).toBe(12);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("known-call polling and signed webhook use original self typed profile without touching notes", async () => {
    await caller(12).selfBook(selfInput("development"));
    const c = tables.staff_calls[0],
      p = tables.staff_call_participants[0];
    const s = new Date(Date.now() + 86_400_000),
      e = new Date(s.getTime() + 30 * 60_000);
    c.startAt = s;
    c.endAt = e;
    p.privateNotes = "Private staff notes";
    mocks.get.mockImplementation(async (link: any) => ({
      ok: true,
      value: successfulBooking(link, {
        start: s.toISOString(),
        end: e.toISOString(),
      }),
    }));
    expect(await reconcileStaffCallsBatch({ limit: 2 })).toMatchObject({
      recovered: 1,
    });
    expect(mocks.get.mock.calls[0][0]).toMatchObject({
      appointmentType: "development",
      operationId: requestId,
    });
    mocks.verify.mockReturnValue({
      ok: true,
      ignored: false,
      value: {
        receiptHash: "typed-self-receipt",
        event: "BOOKING_CREATED",
        createdAt: new Date().toISOString(),
        bookingUid: "b-self",
        eventTypeId: 43,
        start: s.toISOString(),
        end: e.toISOString(),
        identity: { callId: c.id, participantId: p.id, operationId: requestId },
        hostUserId: 7,
        appointmentType: "development",
      },
    });
    await handleStaffCallsWebhook(Buffer.from("{}"), "signature");
    expect(tables.staff_call_webhook_inbox[0].state).toBe("processed");
    expect(mocks.get.mock.calls.at(-1)?.[0]).toMatchObject({
      appointmentType: "development",
    });
    expect(p.privateNotes).toBe("Private staff notes");
  });
});

describe("self-service real adapter final actual POST boundary (offline)", () => {
  it.each(["book", "reschedule", "cancel"] as const)(
    "revoked host grant blocks the actual self %s POST after authenticated preflight",
    async kind => {
      const actual = await vi.importActual<
        typeof import("./staff-calls-provider")
      >("./staff-calls-provider");
      vi.stubEnv(
        "JLT_STAFF_CAL_HOSTS_JSON",
        JSON.stringify({
          "7": {
            apiKey: "cal_mock_SELF_ONLY_NOT_LIVE_1234",
            expectedCalUserId: 123,
            oneToOne: { eventTypeId: 11, durationMinutes: 15 },
            development: { eventTypeId: 12, durationMinutes: 30 },
            selfServiceEnabled: true,
          },
        })
      );
      mocks.selfHosts.mockReturnValue([7]);
      const supportEnd = new Date(start.getTime() + 15 * 60_000);
      if (kind !== "book") {
        tables.staff_calls = [
          call({ providerEventTypeId: "11", providerHostId: "123" }),
        ];
        tables.staff_call_participants = [participant()];
        tables.staff_call_operations = [
          {
            id: 1,
            requestId: "old-self-book",
            actorId: 12,
            kind: "book",
            callId: 31,
            state: "succeeded",
            payload: {
              selfService: true,
              appointmentType: "support",
              hostUserId: 7,
              format: "one_to_one",
              agentIds: [12],
            },
            result: null,
            createdAt: ended,
            updatedAt: ended,
          },
        ];
      }
      const posts: string[] = [];
      let revoked = false;
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = new URL(String(input));
        const json = (data: any) =>
          new Response(JSON.stringify({ status: "success", data }), {
            headers: { "content-type": "application/json" },
          });
        if (init?.method === "POST") {
          posts.push(url.pathname);
          throw new Error("Revoked write escaped guard");
        }
        if (url.pathname === "/v2/me") return json({ id: 123 });
        if (
          url.pathname === "/v2/event-types/11" ||
          url.pathname === "/v2/event-types/12"
        ) {
          if (
            kind === "book" &&
            tables.staff_call_operations.some(o => o.state === "pending")
          ) {
            tables.staff_role_assignments = [];
            revoked = true;
          }
          const id = url.pathname.endsWith("/11") ? 11 : 12;
          return json({
            id,
            ownerId: 123,
            users: [{ id: 123 }],
            lengthInMinutes: id === 11 ? 15 : 30,
            isInstantEvent: false,
            recurrence: null,
            seatsPerTimeSlot: null,
            seats: null,
          });
        }
        if (url.pathname === "/v2/slots")
          return json({
            "2090-01-02": [
              { start: start.toISOString(), end: supportEnd.toISOString() },
            ],
          });
        if (url.pathname === "/v2/bookings/booking31") {
          tables.staff_role_assignments = [];
          revoked = true;
          return json({
            id: 99,
            uid: "booking31",
            eventType: { id: 11 },
            hosts: [{ id: 123 }],
            status: "accepted",
            start: tables.staff_calls[0].startAt.toISOString(),
            end: new Date(
              tables.staff_calls[0].startAt.getTime() + 15 * 60_000
            ).toISOString(),
            duration: 15,
            metadata: {
              jltNamespace: "jlt-staff-calls",
              jltHostUserId: "7",
              jltCallId: "31",
              jltParticipantId: "51",
              jltOperationId: "old-self-book",
              jltAppointmentType: "support",
            },
            attendees: [{ name: "Person 12", email: "p12@example.test" }],
          });
        }
        throw new Error("Unexpected mocked provider route: " + url.pathname);
      });
      const service = createStaffCallsService({
        providerFactory: resolveParticipant =>
          new actual.StaffCallsProvider({ resolveParticipant, fetch }),
      });
      try {
        const pending =
          kind === "book"
            ? service.selfBook(12, {
                requestId,
                hostUserId: 7,
                appointmentType: "support",
                reasonKey: "onboarding",
                startAt: start,
                endAt: supportEnd,
              })
            : kind === "reschedule"
              ? service.selfReschedule(12, {
                  requestId,
                  callId: 31,
                  expectedVersion: 1,
                  startAt: start,
                  endAt: supportEnd,
                })
              : service.selfCancel(12, {
                  requestId,
                  callId: 31,
                  expectedVersion: 1,
                  reason: "Unavailable",
                });
        await expect(pending).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(revoked).toBe(true);
        expect(posts).toEqual([]);
        expect(tables.staff_call_operations.at(-1).actorId).toBe(12);
        expect(tables.staff_call_operations.at(-1).state).toBe("pending");
        expect(tables.staff_calls[0].activeOperationId).toBe(
          tables.staff_call_operations.at(-1).id
        );
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );
});

describe("self-service recovery retains actual initiating authority (offline)", () => {
  beforeEach(() => {
    mocks.selfHosts.mockReturnValue([7]);
    mocks.status.mockResolvedValue({
      state: "READY",
      oneToOne: { ready: true },
      group: { ready: false },
      support: { ready: true },
    });
  });
  const supportEnd = new Date(start.getTime() + 15 * 60_000);
  async function uncertain() {
    let target: any;
    mocks.slots.mockResolvedValue({
      ok: true,
      value: [{ start: start.toISOString(), end: supportEnd.toISOString() }],
    });
    mocks.create.mockImplementationOnce(async input => {
      target = input;
      throw new Error("Uncertain");
    });
    await caller(12).selfBook({
      requestId,
      hostUserId: 7,
      appointmentType: "support",
      reasonKey: "onboarding",
      startAt: start,
      endAt: supportEnd,
    });
    return target;
  }
  it.each(["actor", "host", "grant", "opt-in"])(
    "does not confirm recovery when %s is revoked during provider read",
    async revoked => {
      const target = await uncertain();
      mocks.scan.mockImplementationOnce(async () => {
        if (revoked === "actor") tables.users[1].isActive = false;
        if (revoked === "host") tables.users[0].isActive = false;
        if (revoked === "grant") tables.staff_role_assignments = [];
        if (revoked === "opt-in") mocks.selfHosts.mockReturnValue([]);
        return {
          ok: true,
          value: {
            complete: true,
            bookings: [
              {
                ...target,
                bookingUid: "recovered",
                providerBookingId: 99,
                eventTypeId: 42,
                providerHostUserId: 123,
                status: "accepted",
                start: start.toISOString(),
                end: supportEnd.toISOString(),
              },
            ],
          },
        };
      });
      await expect(
        caller(12).selfReconcile({ requestId })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(tables.staff_call_operations[0].state).toBe("needs_recovery");
      expect(tables.staff_calls[0].providerBookingUid).toBeNull();
      expect(mocks.create).toHaveBeenCalledTimes(1);
    }
  );
  it("signed lifecycle cannot substitute another duration profile or bypass original self-actor revocation", async () => {
    const target = await uncertain();
    mocks.scan.mockResolvedValue({
      ok: true,
      value: {
        complete: true,
        bookings: [
          {
            ...target,
            bookingUid: "known-self",
            providerBookingId: 99,
            eventTypeId: 42,
            providerHostUserId: 123,
            status: "accepted",
            start: start.toISOString(),
            end: supportEnd.toISOString(),
          },
        ],
      },
    });
    await caller(12).selfReconcile({ requestId });
    const event = {
      receiptHash: "profile-mismatch-receipt",
      event: "BOOKING_CREATED",
      createdAt: new Date().toISOString(),
      bookingUid: "known-self",
      eventTypeId: 42,
      start: start.toISOString(),
      end: supportEnd.toISOString(),
      identity: { callId: 1, participantId: 1, operationId: requestId },
      hostUserId: 7,
      appointmentType: "development",
    };
    mocks.verify.mockReturnValue({ ok: true, ignored: false, value: event });
    await handleStaffCallsWebhook(Buffer.from("{}"), "signature");
    expect(tables.staff_call_webhook_inbox[0].state).toBe("ignored");
    expect(mocks.get).not.toHaveBeenCalled();
    tables.users[1].isActive = false;
    mocks.verify.mockReturnValue({
      ok: true,
      ignored: false,
      value: {
        ...event,
        receiptHash: "revoked-self-receipt",
        appointmentType: "support",
      },
    });
    await handleStaffCallsWebhook(Buffer.from("{}"), "signature");
    expect(mocks.get).not.toHaveBeenCalled();
    expect(tables.staff_calls[0].status).toBe("booked");
    expect(tables.staff_call_operations[0].actorId).toBe(12);
  });
});

describe("immutable appointment profile in safe call summaries", () => {
  it.each([
    { appointmentType: "support" },
    { appointmentType: "development" },
    { appointmentType: "accountability" },
    { appointmentType: "orbit_support" },
    { appointmentType: undefined },
  ])(
    "keeps original $appointmentType in staff and own-agent summaries without duration guessing",
    async ({ appointmentType }) => {
      // All rows deliberately have the same legacy 30-minute interval. The type
      // must come from the original book ledger, never from that interval.
      tables.staff_calls = [call()];
      tables.staff_call_participants = [
        participant({ privateNotes: "staff-only note" }),
      ];
      tables.staff_call_operations = [
        {
          id: 2,
          callId: 31,
          actorId: 7,
          kind: "reschedule",
          payload: { appointmentType: "support" },
        },
        {
          id: 1,
          callId: 31,
          actorId: 7,
          kind: "book",
          payload: {
            ...(appointmentType ? { appointmentType } : {}),
            selfService: true,
            reasonExplanation: "private original agenda",
          },
        },
      ];
      const window = {
        from: new Date("2020-01-01T00:00:00Z"),
        to: new Date("2020-01-03T00:00:00Z"),
      };
      const staff = await caller().diary(window);
      const own = await caller(12).mine(window);
      const detail = await caller(12).get({ callId: 31 });
      for (const summary of [staff.items[0], own.items[0], detail.call]) {
        expect(summary).toBeDefined();
        if (appointmentType)
          expect(summary).toHaveProperty("appointmentType", appointmentType);
        else expect(summary).not.toHaveProperty("appointmentType");
        expect(summary).not.toHaveProperty("payload");
        expect(summary).not.toHaveProperty("selfService");
        expect(JSON.stringify(summary)).not.toContain(
          "private original agenda"
        );
        expect(JSON.stringify(summary)).not.toContain("staff-only note");
      }
      expect(detail.call.reasonExplanation).toBeNull();
      expect(detail.participants[0]).not.toHaveProperty("privateNotes");
      expect(detail.history).toEqual([]);
    }
  );

  it("rejects an invalid saved original profile instead of guessing from the call duration", async () => {
    tables.staff_calls = [call()];
    tables.staff_call_participants = [participant()];
    tables.staff_call_operations = [
      {
        id: 1,
        callId: 31,
        actorId: 7,
        kind: "book",
        payload: { appointmentType: "invalid-profile" },
      },
    ];
    await expect(caller(12).get({ callId: 31 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
});

describe("staff-only failed booking display evidence", () => {
  const window = {
    from: new Date("2020-01-01T00:00:00Z"),
    to: new Date("2020-01-03T00:00:00Z"),
  };
  const privateSummaryKeys = [
    "bookedAt",
    "providerBookingUid",
    "activeOperationId",
    "providerBookingId",
    "providerEventTypeId",
    "providerHostId",
    "payload",
    "result",
    "lastError",
    "requestId",
    "payloadHash",
  ];
  function seedFailedCreate(overrides: any = {}, state: any = "failed") {
    tables.staff_calls = [
      call({
        status: "cancelled",
        bookedAt: null,
        providerBookingUid: null,
        providerBookingId: null,
        providerEventTypeId: null,
        providerHostId: null,
        activeOperationId: null,
        meetingUrl: null,
        reasonExplanation: "private failed request reason",
        ...overrides,
      }),
    ];
    tables.staff_call_participants = [
      participant({
        status: "cancelled",
        bookedAt: null,
        privateNotes: "staff-only failed note",
      }),
    ];
    tables.staff_call_operations = [
      {
        id: 1,
        callId: 31,
        actorId: 7,
        kind: "book",
        state,
        requestId,
        payloadHash: "private hash",
        payload: {
          appointmentType: "development",
          privateDetail: "private payload",
        },
        result: { message: "private operation result" },
        lastError: "private provider error",
      },
    ];
  }
  function expectPrivateColumnsOmitted(summary: unknown) {
    for (const key of privateSummaryKeys)
      expect(summary).not.toHaveProperty(key);
    const serialized = JSON.stringify(summary);
    for (const secret of [
      requestId,
      "private hash",
      "private payload",
      "private operation result",
      "private provider error",
    ])
      expect(serialized).not.toContain(secret);
  }
  function expectReadOnly(before: unknown) {
    expect(tables).toEqual(before);
    expect(writes).toEqual([]);
    for (const provider of [
      mocks.status,
      mocks.slots,
      mocks.create,
      mocks.get,
      mocks.cancel,
      mocks.reschedule,
      mocks.scan,
      mocks.verify,
    ])
      expect(provider).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  }

  it.each([
    { id: 7, role: "agent" as const },
    { id: 20, role: "admin" as const },
  ])(
    "adds a display-only issue for confirmed failed creation to staff $id without changing stored state",
    async ({ id, role }) => {
      seedFailedCreate();
      const before = clone(tables);
      const staff = caller(id, role);
      const diary = await staff.diary(window);
      const detail = await staff.get({ callId: 31 });
      const summaries = [diary.items[0], detail.call];
      if (role === "admin") {
        const history = await staff.agentHistory({ agentId: 12 });
        expect(history.items[0].privateNotes).toBe("staff-only failed note");
        summaries.push(history.items[0]);
      }
      for (const summary of summaries) {
        expect(summary).toMatchObject({
          id: 31,
          status: "cancelled",
          version: 1,
          bookingIssue: "creation_failed",
          appointmentType: "development",
          meetingUrl: null,
        });
        expectPrivateColumnsOmitted(summary);
      }
      expectReadOnly(before);
    }
  );

  it.each([
    {
      label: "genuine cancellation",
      state: "succeeded",
      overrides: { bookedAt: ended, providerBookingUid: "confirmed-booking" },
    },
    {
      label: "succeeded original without a meeting URL",
      state: "succeeded",
      overrides: {},
    },
    { label: "pending original", state: "pending", overrides: {} },
    { label: "recovery original", state: "needs_recovery", overrides: {} },
    { label: "missing original state", state: null, overrides: {} },
    {
      label: "saved confirmation date",
      state: "failed",
      overrides: { bookedAt: ended },
    },
    {
      label: "saved provider link",
      state: "failed",
      overrides: { providerBookingUid: "confirmed-booking" },
    },
    {
      label: "saved provider booking ID",
      state: "failed",
      overrides: { providerBookingId: "99" },
    },
    {
      label: "ambiguous empty provider UID",
      state: "failed",
      overrides: { providerBookingUid: "" },
    },
    {
      label: "active operation",
      state: "failed",
      overrides: { activeOperationId: 17 },
    },
    {
      label: "saved meeting URL",
      state: "failed",
      overrides: { meetingUrl: "https://meet.example.test/confirmed" },
    },
    {
      label: "booked without a meeting URL",
      state: "failed",
      overrides: { status: "booked" },
    },
    {
      label: "current recovery",
      state: "failed",
      overrides: { status: "needs_recovery" },
    },
    {
      label: "current pending",
      state: "failed",
      overrides: { status: "pending" },
    },
  ])(
    "does not label $label as failed creation",
    async ({ state, overrides }) => {
      seedFailedCreate(overrides, state);
      const before = clone(tables);
      const diary = await caller().diary(window);
      const detail = await caller().get({ callId: 31 });
      for (const summary of [diary.items[0], detail.call]) {
        expect(summary.status).toBe(tables.staff_calls[0].status);
        expect(summary).not.toHaveProperty("bookingIssue");
        expectPrivateColumnsOmitted(summary);
      }
      expectReadOnly(before);
    }
  );

  it.each([
    "bookedAt",
    "providerBookingUid",
    "providerBookingId",
    "activeOperationId",
    "meetingUrl",
  ])(
    "conservatively omits the issue when %s is undefined or absent instead of explicitly null",
    async key => {
      seedFailedCreate({ [key]: undefined });
      for (const absent of [false, true]) {
        if (absent) delete tables.staff_calls[0][key];
        const before = clone(tables);
        const diary = await caller().diary(window);
        const detail = await caller().get({ callId: 31 });
        for (const summary of [diary.items[0], detail.call]) {
          expect(summary.status).toBe("cancelled");
          expect(summary).not.toHaveProperty("bookingIssue");
          expectPrivateColumnsOmitted(summary);
        }
        expectReadOnly(before);
      }
    }
  );

  it("keeps unknown cancellation unchanged when the original book ledger is absent", async () => {
    seedFailedCreate();
    tables.staff_call_operations = [];
    const before = clone(tables);
    const detail = await caller().get({ callId: 31 });
    expect(detail.call.status).toBe("cancelled");
    expect(detail.call).not.toHaveProperty("bookingIssue");
    expectReadOnly(before);
  });

  it("does not infer failed creation from a book operation with no saved state", async () => {
    seedFailedCreate();
    delete tables.staff_call_operations[0].state;
    const before = clone(tables);
    const detail = await caller().get({ callId: 31 });
    expect(detail.call.status).toBe("cancelled");
    expect(detail.call).not.toHaveProperty("bookingIssue");
    expectReadOnly(before);
  });

  it.each([false, true])(
    "omits staff evidence from nonmanager participant get even with an engagement grant=%s",
    async engagement => {
      seedFailedCreate();
      if (engagement)
        tables.staff_role_assignments.push({
          id: 2,
          userId: 12,
          staffRole: "agent_engagement",
          isActive: true,
        });
      const before = clone(tables);
      const detail = await caller(12).get({ callId: 31 });
      expect(detail.call).toMatchObject({
        status: "cancelled",
        reasonExplanation: null,
        participantCount: 1,
      });
      expect(detail.call).not.toHaveProperty("bookingIssue");
      expectPrivateColumnsOmitted(detail.call);
      expect(detail.participants).toHaveLength(1);
      expect(detail.participants[0]).not.toHaveProperty("privateNotes");
      expect(detail.history).toEqual([]);
      expectReadOnly(before);
    }
  );

  it.each([
    { id: 12, role: "agent" as const },
    { id: 7, role: "agent" as const },
    { id: 20, role: "admin" as const },
  ])(
    "always omits the staff issue and private columns from mine for $role $id",
    async ({ id, role }) => {
      seedFailedCreate();
      tables.staff_call_participants[0].agentId = id;
      const before = clone(tables);
      const mine = await caller(id, role).mine(window);
      expect(mine.items).toHaveLength(1);
      expect(mine.items[0]).toMatchObject({
        status: "cancelled",
        reasonExplanation: null,
        participantCount: 1,
      });
      expect(mine.items[0]).not.toHaveProperty("bookingIssue");
      expectPrivateColumnsOmitted(mine.items[0]);
      expectReadOnly(before);
    }
  );

  it("keeps the failed original independent of an unrelated later successful booking UUID and appointment time", async () => {
    seedFailedCreate();
    const beforeDetail = await caller().get({ callId: 31 });
    tables.staff_calls.push(
      call({
        id: 32,
        startAt: new Date("2020-01-02T14:00:00Z"),
        endAt: new Date("2020-01-02T14:30:00Z"),
      })
    );
    tables.staff_call_participants.push(participant({ id: 52, callId: 32 }));
    tables.staff_call_operations.unshift({
      id: 2,
      callId: 32,
      actorId: 7,
      kind: "book",
      state: "succeeded",
      requestId: "22222222-2222-4222-8222-222222222222",
      payload: { appointmentType: "support" },
    });
    const before = clone(tables);
    const diary = await caller().diary(window);
    const detail = await caller().get({ callId: 31 });
    expect(detail.call).toEqual(beforeDetail.call);
    expect(diary.items.find(c => c.id === 31)).toEqual(beforeDetail.call);
    expect(detail.call).toMatchObject({
      status: "cancelled",
      bookingIssue: "creation_failed",
    });
    const succeeded = diary.items.find(c => c.id === 32);
    expect(succeeded).toMatchObject({
      status: "booked",
      appointmentType: "support",
    });
    expect(succeeded).not.toHaveProperty("bookingIssue");
    expectReadOnly(before);
  });

  it("uses the earliest book state rather than a later failed book or other operation", async () => {
    seedFailedCreate({}, "succeeded");
    tables.staff_call_operations.unshift(
      { ...clone(tables.staff_call_operations[0]), id: 3, state: "failed" },
      {
        ...clone(tables.staff_call_operations[0]),
        id: 2,
        kind: "cancel",
        state: "failed",
      }
    );
    const before = clone(tables);
    const detail = await caller().get({ callId: 31 });
    expect(detail.call.status).toBe("cancelled");
    expect(detail.call).not.toHaveProperty("bookingIssue");
    expectReadOnly(before);
  });
});

describe("server-derived attendee name normalization (real adapter, offline)", () => {
  const profiles = [
    { appointmentType: "support", eventTypeId: 11, minutes: 15 },
    { appointmentType: "development", eventTypeId: 12, minutes: 30 },
    { appointmentType: "accountability", eventTypeId: 13, minutes: 15 },
    { appointmentType: "orbit_support", eventTypeId: 14, minutes: 30 },
  ] as const;
  const actors = ["host", "admin", "self"] as const;
  const dbName = "Zoë  李\u00a0Álvarez";
  const dbEmail = "Agent.MixedCase@Example.test";
  const groupProfile = { eventTypeId: 15, minutes: 30 };
  const reasonCategories = [
    { reasonKey: "onboarding", title: "Onboarding" },
    { reasonKey: "accelerator_support", title: "Accelerator support" },
    { reasonKey: "business_review", title: "Business review" },
    { reasonKey: "welfare_check_in", title: "Welfare check-in" },
    { reasonKey: "training_follow_up", title: "Training follow-up" },
    { reasonKey: "booking_support", title: "Booking or supplier help" },
    { reasonKey: "orbit_help", title: "Orbit help" },
    { reasonKey: "academy_help", title: "Academy or training help" },
    { reasonKey: "membership_support", title: "Membership or account query" },
    { reasonKey: "sales_marketing", title: "Sales & marketing" },
    { reasonKey: "technical_support", title: "Portal or technical help" },
    { reasonKey: "other", title: "Other" },
  ] as const;
  const explanation = "PRIVATE explanation, not a calendar title";

  async function fixture() {
    const actual = await vi.importActual<
      typeof import("./staff-calls-provider")
    >("./staff-calls-provider");
    vi.stubEnv(
      "JLT_STAFF_CAL_HOSTS_JSON",
      JSON.stringify({
        "7": {
          apiKey: "cal_mock_NAME_ONLY_NOT_LIVE_1234",
          expectedCalUserId: 123,
          oneToOne: { eventTypeId: 11, durationMinutes: 15 },
          development: { eventTypeId: 12, durationMinutes: 30 },
          accountability: { eventTypeId: 13, durationMinutes: 15 },
          orbitSupport: { eventTypeId: 14, durationMinutes: 30 },
          group: {
            eventTypeId: 15,
            durationMinutes: 30,
            capacity: 4,
            seatedWritesEnabled: true,
          },
          selfServiceEnabled: true,
        },
      })
    );
    mocks.selfHosts.mockReturnValue([7]);
    const posts: any[] = [];
    let groupBooking: any;
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = new URL(String(input));
      const json = (data: unknown) =>
        new Response(JSON.stringify({ status: "success", data }), {
          headers: { "content-type": "application/json" },
        });
      if (init?.method === "POST") {
        if (url.pathname !== "/v2/bookings")
          throw new Error("Unexpected mocked write: " + url.pathname);
        const body = JSON.parse(String(init.body));
        posts.push(body);
        const group = body.eventTypeId === groupProfile.eventTypeId;
        const profile = group
          ? groupProfile
          : profiles.find(p => p.eventTypeId === body.eventTypeId)!;
        const booking = {
          id: 99,
          uid: "name-normalized-booking",
          eventType: { id: profile.eventTypeId },
          hosts: [{ id: 123 }],
          status: "accepted",
          start: body.start,
          end: new Date(
            Date.parse(body.start) + profile.minutes * 60_000
          ).toISOString(),
          duration: profile.minutes,
          metadata: body.metadata,
          attendees: [
            {
              name: body.attendee.name,
              email: body.attendee.email,
              ...(group
                ? {
                    seatUid: "mock-seat-1",
                    metadata: body.metadata,
                    confirmationStatus: "accepted",
                  }
                : {}),
            },
          ],
          ...(group ? { seatUid: "mock-seat-1" } : {}),
        };
        if (group) groupBooking = booking;
        return json(booking);
      }
      if (url.pathname === "/v2/me") return json({ id: 123 });
      if (url.pathname === "/v2/bookings/name-normalized-booking")
        return json(groupBooking);
      const profile = [...profiles, groupProfile].find(
        p => url.pathname === `/v2/event-types/${p.eventTypeId}`
      );
      if (profile)
        return json({
          id: profile.eventTypeId,
          ownerId: 123,
          users: [{ id: 123 }],
          lengthInMinutes: profile.minutes,
          isInstantEvent: false,
          recurrence: null,
          seatsPerTimeSlot: profile === groupProfile ? 4 : null,
          seats:
            profile === groupProfile
              ? {
                  seatsPerTimeSlot: 4,
                  showAttendeeInfo: false,
                  showAvailabilityCount: true,
                }
              : null,
        });
      if (url.pathname === "/v2/slots") {
        const selected = [...profiles, groupProfile].find(
          p => String(p.eventTypeId) === url.searchParams.get("eventTypeId")
        )!;
        return json({
          "2090-01-02": [
            {
              start: start.toISOString(),
              end: new Date(
                start.getTime() + selected.minutes * 60_000
              ).toISOString(),
            },
          ],
        });
      }
      throw new Error("Unexpected mocked provider route: " + url.pathname);
    });
    const service = createStaffCallsService({
      providerFactory: resolveParticipant =>
        new actual.StaffCallsProvider({ resolveParticipant, fetch }),
    });
    function book(
      actor: (typeof actors)[number],
      profile: (typeof profiles)[number],
      options: {
        reasonKey?: (typeof reasonCategories)[number]["reasonKey"];
        reasonExplanation?: string;
        legacy?: boolean;
      } = {}
    ) {
      const input = {
        requestId,
        hostUserId: 7,
        ...(options.legacy ? {} : { appointmentType: profile.appointmentType }),
        reasonKey: options.reasonKey ?? "onboarding",
        ...(options.reasonExplanation
          ? { reasonExplanation: options.reasonExplanation }
          : {}),
        startAt: start,
        endAt: new Date(start.getTime() + profile.minutes * 60_000),
      };
      return actor === "self"
        ? service.selfBook(12, {
            ...input,
            appointmentType: profile.appointmentType,
          })
        : service.book(actor === "admin" ? 20 : 7, {
            ...input,
            format: "one_to_one",
            agentIds: [12],
          });
    }
    return { posts, fetch, book, service };
  }

  it.each(
    actors.flatMap(actor =>
      profiles.flatMap(profile =>
        [false, true].map(padded => ({ actor, ...profile, padded }))
      )
    )
  )(
    "$actor $appointmentType padded=$padded preserves exact DB identity and replay",
    async test => {
      const originalName = test.padded
        ? `\u00a0\u2003\ufeff ${dbName} \u2003\u00a0`
        : dbName;
      Object.assign(tables.users[1], { name: originalName, email: dbEmail });
      const originalUsers = clone(tables.users);
      try {
        const { book, posts } = await fixture();
        const result = await book(test.actor, test);
        expect(
          posts,
          "actual booking POST count; old padded names produce zero POSTs"
        ).toHaveLength(1);
        expect(result).toMatchObject({ state: "succeeded", status: "booked" });
        expect(posts[0]).toEqual({
          eventTypeId: test.eventTypeId,
          start: start.toISOString(),
          attendee: {
            name: dbName,
            email: dbEmail,
            timeZone: "UTC",
            language: "en",
          },
          metadata: {
            jltNamespace: "jlt-staff-calls",
            jltHostUserId: "7",
            jltCallId: "1",
            jltParticipantId: "1",
            jltOperationId: requestId,
            jltAppointmentType: test.appointmentType,
          },
          ...(test.appointmentType === "support"
            ? { bookingFieldsResponses: { title: "Onboarding" } }
            : {}),
        });
        expect(tables.staff_calls[0]).toMatchObject({
          hostUserId: 7,
          status: "booked",
          providerBookingUid: "name-normalized-booking",
          startAt: start,
          endAt: new Date(start.getTime() + test.minutes * 60_000),
        });
        expect(tables.staff_call_participants[0].agentId).toBe(12);
        expect(tables.staff_call_operations[0]).toMatchObject({
          requestId,
          state: "succeeded",
          actorId: test.actor === "self" ? 12 : test.actor === "admin" ? 20 : 7,
        });
        expect(await book(test.actor, test)).toEqual(result);
        expect(posts).toHaveLength(1);
        expect(tables.staff_call_operations).toHaveLength(1);
        expect(tables.users).toEqual(originalUsers);
        expect(writes.filter(w => w.table === "users")).toEqual([]);
        expect(mocks.create).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );

  it.each(
    actors.flatMap(actor =>
      [
        {
          label: "over 200 normalized characters",
          name: `\u2003${"x".repeat(201)}\u00a0`,
        },
        { label: "NUL", name: "Agent\u0000Name" },
        { label: "ASCII unit separator", name: "Agent\u001fName" },
        { label: "DEL", name: "Agent\u007fName" },
        { label: "blank after trim", name: " \u2003\u00a0\ufeff " },
      ].map(test => ({ actor, ...test }))
    )
  )("$actor rejects $label before preparing any ledger or POST", async test => {
    Object.assign(tables.users[1], { name: test.name, email: dbEmail });
    const originalUsers = clone(tables.users);
    try {
      const { book, posts, fetch } = await fixture();
      const outcome = await book(test.actor, profiles[0]).then(
        result => ({ result }),
        error => ({ error })
      );
      expect.soft(outcome).toMatchObject({
        error: {
          code: "PRECONDITION_FAILED",
          message: expect.stringMatching(/booking identity/i),
        },
      });
      expect.soft(tables.staff_calls).toEqual([]);
      expect.soft(tables.staff_call_participants).toEqual([]);
      expect.soft(tables.staff_call_operations).toEqual([]);
      expect.soft(tables.staff_call_history).toEqual([]);
      expect(posts).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
      expect(tables.users).toEqual(originalUsers);
      expect(writes).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(
    actors.flatMap(actor =>
      reasonCategories.map(reason => ({ actor, ...reason }))
    )
  )(
    "support title: $actor sends only $title and same-UUID replay never POSTs again",
    async test => {
      try {
        const { book, posts } = await fixture();
        const input = {
          reasonKey: test.reasonKey,
          reasonExplanation: explanation,
        };
        const result = await book(test.actor, profiles[0], input);
        expect(result).toMatchObject({ state: "succeeded", status: "booked" });
        expect(posts).toHaveLength(1);
        expect(posts[0].bookingFieldsResponses).toEqual({ title: test.title });
        expect(JSON.stringify(posts[0])).not.toContain(explanation);
        const saved = clone(tables);
        const savedWrites = clone(writes);
        expect(await book(test.actor, profiles[0], input)).toEqual(result);
        await expect(
          book(test.actor, profiles[0], {
            ...input,
            reasonKey: test.reasonKey === "other" ? "onboarding" : "other",
          })
        ).rejects.toMatchObject({ code: "CONFLICT" });
        expect(posts).toHaveLength(1);
        expect(tables).toEqual(saved);
        expect(writes).toEqual(savedWrites);
        expect(tables.staff_call_operations[0].payload).not.toHaveProperty(
          "bookingTitle"
        );
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );

  it.each(["host", "admin"] as const)(
    "support title: legacy %s omitted profile keeps its exact existing body",
    async actor => {
      try {
        const { book, posts } = await fixture();
        expect(
          await book(actor, profiles[0], {
            legacy: true,
            reasonKey: "welfare_check_in",
            reasonExplanation: explanation,
          })
        ).toMatchObject({ state: "succeeded" });
        expect(posts).toEqual([
          {
            eventTypeId: 11,
            start: start.toISOString(),
            attendee: {
              name: "Person 12",
              email: "p12@example.test",
              timeZone: "UTC",
              language: "en",
            },
            metadata: {
              jltNamespace: "jlt-staff-calls",
              jltHostUserId: "7",
              jltCallId: "1",
              jltParticipantId: "1",
              jltOperationId: requestId,
            },
          },
        ]);
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );

  it("support title: existing terminal failed saved UUID stays unchanged without any provider request", async () => {
    try {
      const { service, posts, fetch } = await fixture();
      const input = {
        ...bookingInput(),
        appointmentType: "support" as const,
        reasonKey: "other" as const,
        reasonExplanation: explanation,
        endAt: new Date(start.getTime() + 15 * 60_000),
      };
      tables.staff_calls = [
        call({
          status: "cancelled",
          reasonKey: "other",
          reasonExplanation: explanation,
        }),
      ];
      tables.staff_call_participants = [
        participant({ privateNotes: "PRIVATE notes" }),
      ];
      tables.staff_call_operations = [
        {
          id: 1,
          requestId,
          actorId: 7,
          kind: "book",
          callId: 31,
          state: "failed",
          payload: clone(input),
          payloadHash: staffCallPayloadHash({ kind: "book", ...input }),
          lastError: "Previously rejected; do not retry",
          result: null,
          createdAt: ended,
          updatedAt: ended,
        },
      ];
      const saved = clone(tables);
      expect(await service.book(7, input)).toMatchObject({
        requestId,
        state: "failed",
        status: "cancelled",
        message: "Previously rejected; do not retry",
      });
      expect(posts).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
      expect(tables).toEqual(saved);
      expect(writes).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("support title: group booking keeps its exact existing outgoing body without a title", async () => {
    try {
      const { service, posts } = await fixture();
      expect(
        await service.book(7, {
          ...bookingInput(),
          format: "group",
          reasonExplanation: explanation,
        })
      ).toMatchObject({ state: "succeeded", status: "booked" });
      expect(posts).toEqual([
        {
          eventTypeId: 15,
          start: start.toISOString(),
          attendee: {
            name: "Person 12",
            email: "p12@example.test",
            timeZone: "UTC",
            language: "en",
          },
          metadata: {
            jltNamespace: "jlt-staff-calls",
            jltHostUserId: "7",
            jltCallId: "1",
            jltParticipantId: "1",
            jltOperationId: requestId,
          },
        },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("provider slot-window projection (real service and adapter, offline)", () => {
  const actors = ["host", "admin", "self"] as const;
  type Actor = (typeof actors)[number];
  type Slot = { start: string; end: string };
  const eventTypeId = 8144304;
  const slotStart = new Date("2026-12-04T13:45:00.000Z");
  const slotEnd = new Date("2026-12-04T14:00:00.000Z");
  // Exact public Cal range response captured on 2 December 2026: the valid
  // preceding neighbor is returned even for the requested 13:45–14:00 window.
  const neighbor: Slot = {
    start: "2026-12-04T13:30:00.000Z",
    end: "2026-12-04T13:45:00.000Z",
  };
  const target: Slot = {
    start: slotStart.toISOString(),
    end: slotEnd.toISOString(),
  };
  const following: Slot = {
    start: "2026-12-04T14:00:00.000Z",
    end: "2026-12-04T14:15:00.000Z",
  };
  const dbName = "Zoë  李 Álvarez";
  const dbEmail = "Agent.MixedCase@Example.test";

  async function fixture(rows: Slot[]) {
    const actual = await vi.importActual<
      typeof import("./staff-calls-provider")
    >("./staff-calls-provider");
    vi.stubEnv(
      "JLT_STAFF_CAL_HOSTS_JSON",
      JSON.stringify({
        "7": {
          apiKey: "cal_mock_SLOT_WINDOW_ONLY_NOT_LIVE_1234",
          expectedCalUserId: 123,
          oneToOne: { eventTypeId, durationMinutes: 15 },
          selfServiceEnabled: true,
        },
      })
    );
    mocks.selfHosts.mockReturnValue([7]);
    Object.assign(tables.users[1], { name: dbName, email: dbEmail });
    const originalUsers = clone(tables.users);
    const posts: any[] = [];
    const slotQueries: URLSearchParams[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = new URL(String(input));
      const json = (data: unknown) =>
        new Response(JSON.stringify({ status: "success", data }), {
          headers: { "content-type": "application/json" },
        });
      if (init?.method === "POST") {
        if (url.pathname !== "/v2/bookings")
          throw new Error("Unexpected mocked write: " + url.pathname);
        const body = JSON.parse(String(init.body));
        posts.push(body);
        return json({
          id: 99,
          uid: "slot-window-booking",
          eventType: { id: eventTypeId },
          hosts: [{ id: 123 }],
          status: "accepted",
          start: body.start,
          end: slotEnd.toISOString(),
          duration: 15,
          metadata: body.metadata,
          attendees: [{ name: body.attendee.name, email: body.attendee.email }],
        });
      }
      if (url.pathname === "/v2/me") return json({ id: 123 });
      if (url.pathname === `/v2/event-types/${eventTypeId}`)
        return json({
          id: eventTypeId,
          ownerId: 123,
          users: [{ id: 123 }],
          lengthInMinutes: 15,
          isInstantEvent: false,
          recurrence: null,
          seatsPerTimeSlot: null,
          seats: null,
        });
      if (url.pathname === "/v2/slots") {
        slotQueries.push(url.searchParams);
        return json({ "2026-12-04": rows });
      }
      throw new Error("Unexpected mocked provider route: " + url.pathname);
    });
    const service = createStaffCallsService({
      now: () => new Date("2026-12-02T18:04:00.000Z"),
      providerFactory: resolveParticipant =>
        new actual.StaffCallsProvider({ resolveParticipant, fetch }),
    });
    const actorId = (actor: Actor) =>
      actor === "self" ? 12 : actor === "admin" ? 20 : 7;
    function availability(actor: Actor) {
      const input = {
        hostUserId: 7,
        appointmentType: "support" as const,
        from: slotStart,
        to: slotEnd,
      };
      return actor === "self"
        ? service.selfAvailability(12, input)
        : service.availability(actorId(actor), {
            ...input,
            format: "one_to_one",
            agentIds: [12],
          });
    }
    function book(actor: Actor) {
      const input = {
        requestId,
        hostUserId: 7,
        appointmentType: "support" as const,
        reasonKey: "onboarding" as const,
        startAt: slotStart,
        endAt: slotEnd,
      };
      return actor === "self"
        ? service.selfBook(12, input)
        : service.book(actorId(actor), {
            ...input,
            format: "one_to_one",
            agentIds: [12],
          });
    }
    function expectExactQueries() {
      expect(slotQueries.length).toBeGreaterThan(0);
      for (const query of slotQueries) {
        expect(Object.fromEntries(query)).toEqual({
          eventTypeId: String(eventTypeId),
          start: slotStart.toISOString(),
          end: slotEnd.toISOString(),
          format: "range",
          timeZone: "UTC",
        });
      }
    }
    function expectNoLedgerOrPost() {
      expect(posts).toEqual([]);
      expect(tables.staff_calls).toEqual([]);
      expect(tables.staff_call_participants).toEqual([]);
      expect(tables.staff_call_operations).toEqual([]);
      expect(tables.staff_call_history).toEqual([]);
      expect(writes).toEqual([]);
      expect(tables.users).toEqual(originalUsers);
      expect(mocks.slots).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
      expectExactQueries();
    }
    return {
      availability,
      book,
      posts,
      fetch,
      actorId,
      originalUsers,
      expectExactQueries,
      expectNoLedgerOrPost,
    };
  }

  it.each(actors)(
    "%s support15 books the exact target despite a valid preceding neighbor and replays one UUID once",
    async actor => {
      try {
        const f = await fixture([neighbor, target]);
        const available = await f.availability(actor);
        expect.soft(available).toMatchObject({
          connected: true,
          slots: [{ startAt: slotStart, endAt: slotEnd }],
        });
        expect.soft(available.slots).toHaveLength(1);
        expect(writes).toEqual([]);
        const result = await f.book(actor);
        expect(result).toMatchObject({ state: "succeeded", status: "booked" });
        expect(f.posts).toEqual([
          {
            eventTypeId,
            start: slotStart.toISOString(),
            attendee: {
              name: dbName,
              email: dbEmail,
              timeZone: "UTC",
              language: "en",
            },
            metadata: {
              jltNamespace: "jlt-staff-calls",
              jltHostUserId: "7",
              jltCallId: "1",
              jltParticipantId: "1",
              jltOperationId: requestId,
              jltAppointmentType: "support",
            },
            bookingFieldsResponses: { title: "Onboarding" },
          },
        ]);
        expect(tables.staff_calls).toHaveLength(1);
        expect(tables.staff_calls[0]).toMatchObject({
          hostUserId: 7,
          status: "booked",
          startAt: slotStart,
          endAt: slotEnd,
          providerBookingUid: "slot-window-booking",
          providerEventTypeId: String(eventTypeId),
        });
        expect(tables.staff_call_participants).toHaveLength(1);
        expect(tables.staff_call_participants[0]).toMatchObject({
          callId: 1,
          agentId: 12,
          status: "active",
        });
        expect(tables.staff_call_operations).toHaveLength(1);
        expect(tables.staff_call_operations[0]).toMatchObject({
          requestId,
          actorId: f.actorId(actor),
          kind: "book",
          state: "succeeded",
          payload: { appointmentType: "support" },
        });
        expect(await f.book(actor)).toEqual(result);
        expect(f.posts).toHaveLength(1);
        expect(tables.staff_call_operations).toHaveLength(1);
        expect(tables.staff_calls).toHaveLength(1);
        expect(tables.staff_call_participants).toHaveLength(1);
        expect(tables.users).toEqual(f.originalUsers);
        expect(writes.filter(w => w.table === "users")).toEqual([]);
        expect(mocks.slots).not.toHaveBeenCalled();
        expect(mocks.create).not.toHaveBeenCalled();
        f.expectExactQueries();
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );

  it.each(
    actors.flatMap(actor =>
      [
        {
          label: "target missing with only the prior neighbor",
          rows: [neighbor],
        },
        {
          label: "all rows outside the window on both sides",
          rows: [neighbor, following],
        },
      ].map(test => ({ actor, ...test }))
    )
  )(
    "$actor does not invent a free slot when $label",
    async ({ actor, rows }) => {
      try {
        const f = await fixture(rows);
        expect(await f.availability(actor)).toMatchObject({
          connected: true,
          slots: [],
        });
        await expect(f.book(actor)).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
        f.expectNoLedgerOrPost();
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );

  it.each(actors)(
    "%s rejects a malformed outside neighbor even with a valid exact target before any ledger or POST",
    async actor => {
      try {
        const f = await fixture([
          { ...neighbor, end: "2026-12-04T13:44:00.000Z" },
          target,
        ]);
        expect(await f.availability(actor)).toMatchObject({
          connected: false,
          slots: [],
        });
        await expect(f.book(actor)).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
        f.expectNoLedgerOrPost();
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );
});

describe("per-host custom call types through the actual router and ledger", () => {
  const options = () => [
    { key: "custom_sen", label: "SEN support Chat 1:1", durationMinutes: 15 },
    {
      key: "custom_wellness",
      label: "Confidential Wellness Support Call 1:1",
      durationMinutes: 30,
    },
    {
      key: "custom_quick",
      label: "Support quick questions 1:1",
      durationMinutes: 15,
    },
    {
      key: "custom_academy",
      label: "Training Academy - Mandatory Sign Off Face to Face Meeting 1:1",
      durationMinutes: 30,
    },
  ];
  function configure(values = options()) {
    mocks.appointmentTypes.mockImplementation((id: number) =>
      id === 7 ? clone(values) : undefined
    );
    mocks.duration.mockImplementation((id: number, key: string) =>
      id === 7 ? values.find(v => v.key === key)?.durationMinutes : undefined
    );
    mocks.status.mockResolvedValue({
      state: "READY",
      oneToOne: { ready: true },
      group: { ready: false },
      appointmentTypes: Object.fromEntries(
        values.map(v => [
          v.key,
          { ready: true, durationMinutes: v.durationMinutes },
        ])
      ),
    });
    mocks.selfHosts.mockReturnValue([7]);
    mocks.slots.mockImplementation(async (input: any) => {
      const option = values.find(v => v.key === input.appointmentType);
      return {
        ok: true,
        value: option
          ? [
              {
                start: input.start,
                end: new Date(
                  +new Date(input.start) + option.durationMinutes * 60_000
                ).toISOString(),
              },
            ]
          : [],
      };
    });
    mocks.create.mockImplementation(
      async (input: any, guard: () => Promise<void>) => {
        await guard();
        const option = values.find(v => v.key === input.appointmentType)!;
        return {
          ok: true,
          value: {
            ...input,
            bookingUid: "custom-booking",
            providerBookingId: 99,
            eventTypeId: 42,
            providerHostUserId: 7,
            provider: "cal.com",
            meetingUrl: "https://meet.example.test/custom",
            end: new Date(
              +new Date(input.start) + option.durationMinutes * 60_000
            ).toISOString(),
            status: "accepted",
          },
        };
      }
    );
    return values;
  }
  const customInput = (key = "custom_wellness", duration = 30) => ({
    ...bookingInput(),
    appointmentType: key,
    endAt: new Date(+start + duration * 60_000),
  });
  it("returns only the selected host's public catalogue without provider IDs or credentials", async () => {
    const values = configure();
    // The actual granted support-host path avoids this old harness's SQL-OR limitation.
    const staff = await caller(7).hosts();
    expect(staff).toEqual([
      { id: 7, name: "Person 7", appointmentTypes: values },
    ]);
    expect(staff.some(host => host.id === 20)).toBe(false);
    const agent = await caller(12).selfBookingHosts();
    expect(agent).toEqual([
      { id: 7, name: "Person 7", appointmentTypes: values },
    ]);
    expect(JSON.stringify(agent)).not.toMatch(
      /apiKey|eventTypeId|expectedCalUserId/
    );
  });
  it.each(options())(
    "books $label at its exact configured duration and persists a server snapshot",
    async option => {
      configure();
      const result = await caller(20, "admin").book(
        customInput(option.key, option.durationMinutes)
      );
      expect(result.state).toBe("succeeded");
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(mocks.create.mock.calls[0][0].appointmentType).toBe(option.key);
      expect(
        tables.staff_call_operations[0].payload.appointmentSnapshot
      ).toEqual(option);
      const record = await caller(20, "admin").get({ callId: result.callId });
      expect(record.call.appointmentLabel).toBe(option.label);
      expect(record.call.appointmentDurationMinutes).toBe(
        option.durationMinutes
      );
    }
  );
  it("does not let an agent book a different duration or another host's custom key", async () => {
    configure();
    for (const input of [
      customInput("custom_sen", 30),
      customInput("custom_missing", 15),
    ]) {
      await expect(
        caller(12).selfBook({
          requestId: input.requestId,
          hostUserId: input.hostUserId,
          appointmentType: input.appointmentType,
          reasonKey: input.reasonKey,
          startAt: input.startAt,
          endAt: input.endAt,
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(writes).toHaveLength(0);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("does not expose a legacy type when the host has an authoritative custom catalogue", async () => {
    configure();
    await expect(
      caller(20, "admin").book(customInput("support", 15))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
  });
  it("filters provider slots that do not match a custom profile's duration", async () => {
    configure();
    mocks.slots.mockResolvedValue({
      ok: true,
      value: [{ start: start.toISOString(), end: end.toISOString() }],
    });
    const result = await caller(12).selfAvailability({
      hostUserId: 7,
      appointmentType: "custom_sen",
      from: start,
      to: new Date(+start + 3_600_000),
    });
    expect(result.connected).toBe(true);
    expect(result.slots).toHaveLength(0);
    expect(writes).toHaveLength(0);
  });
  it("supports a custom 45-minute profile without treating it as legacy development", async () => {
    configure([
      {
        key: "custom_planning",
        label: "Planning session",
        durationMinutes: 45,
      },
    ]);
    const result = await caller(20, "admin").book(
      customInput("custom_planning", 45)
    );
    expect(result.state).toBe("succeeded");
    expect(
      tables.staff_calls[0].endAt.getTime() -
        tables.staff_calls[0].startAt.getTime()
    ).toBe(45 * 60_000);
  });
  it("retains the original label when a host renames a call type, including replay", async () => {
    const values = configure();
    const input = customInput();
    const result = await caller(20, "admin").book(input);
    values[1].label = "New display name";
    const record = await caller(20, "admin").get({ callId: result.callId });
    expect(record.call.appointmentLabel).toBe(
      "Confidential Wellness Support Call 1:1"
    );
    expect(await caller(20, "admin").book(input)).toMatchObject({
      callId: result.callId,
      state: "succeeded",
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("rejects browser-supplied presentation snapshots before creating an operation", async () => {
    configure();
    await expect(
      caller(20, "admin").book({
        ...customInput(),
        appointmentSnapshot: {
          key: "custom_wellness",
          label: "spoofed",
          durationMinutes: 30,
        },
      } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
  });
  it("requires the custom duration even for an admin's explicit busy override", async () => {
    configure();
    await expect(
      caller(20, "admin").book({
        ...customInput("custom_sen", 30),
        adHoc: { overrideBusy: true },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
  });
  it("rechecks active host authority before dispatching a custom appointment", async () => {
    configure();
    afterCommit = () => {
      tables.users.find(u => u.id === 7).isActive = false;
    };
    await expect(caller(20, "admin").book(customInput())).rejects.toMatchObject(
      { code: "FORBIDDEN" }
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("retains the custom identity and duration through owned reschedule and cancellation", async () => {
    configure([
      {
        key: "custom_planning",
        label: "Planning session",
        durationMinutes: 45,
      },
    ]);
    const input = customInput("custom_planning", 45);
    const booked = await caller(12).selfBook({
      requestId,
      hostUserId: 7,
      appointmentType: input.appointmentType,
      reasonKey: input.reasonKey,
      startAt: input.startAt,
      endAt: input.endAt,
    });
    const next = new Date(+start + 86_400_000);
    mocks.reschedule.mockImplementation(
      async (link: any, destination: string, guard: () => Promise<void>) => {
        await guard();
        return {
          ok: true,
          value: {
            ...link,
            provider: "cal.com",
            providerBookingId: 99,
            providerHostUserId: 7,
            eventTypeId: 42,
            start: destination,
            end: new Date(+new Date(destination) + 45 * 60_000).toISOString(),
            meetingUrl: null,
            status: "accepted",
          },
        };
      }
    );
    const moved = await caller(12).selfReschedule({
      requestId: "22222222-2222-4222-8222-222222222222",
      callId: booked.callId,
      expectedVersion: tables.staff_calls[0].version,
      startAt: next,
      endAt: new Date(+next + 45 * 60_000),
    });
    expect(moved.state).toBe("succeeded");
    expect(mocks.reschedule.mock.calls[0][0].appointmentType).toBe(
      "custom_planning"
    );
    mocks.cancel.mockImplementation(
      async (link: any, _scope: string, guard: () => Promise<void>) => {
        await guard();
        return {
          ok: true,
          value: {
            ...link,
            provider: "cal.com",
            providerBookingId: 99,
            providerHostUserId: 7,
            eventTypeId: 42,
            start: next.toISOString(),
            end: new Date(+next + 45 * 60_000).toISOString(),
            meetingUrl: null,
            status: "cancelled",
          },
        };
      }
    );
    const cancelled = await caller(12).selfCancel({
      requestId: "33333333-3333-4333-8333-333333333333",
      callId: booked.callId,
      expectedVersion: tables.staff_calls[0].version,
      reason: "No longer needed",
    });
    expect(cancelled.state).toBe("succeeded");
    expect(cancelled.status).toBe("cancelled");
    expect(mocks.cancel.mock.calls[0][0].appointmentType).toBe(
      "custom_planning"
    );
    expect(
      tables.staff_call_operations[0].payload.appointmentSnapshot.label
    ).toBe("Planning session");
  });
  it("recovers a custom booking by exact original metadata without another create", async () => {
    configure();
    mocks.create.mockResolvedValueOnce({
      ok: false,
      code: "UNCERTAIN",
      message: "Check the saved request",
      uncertain: true,
    });
    const booked = await caller(20, "admin").book(customInput());
    expect(booked.state).toBe("needs_recovery");
    mocks.scan.mockImplementation(async (metadata: any) => ({
      ok: true,
      value: {
        complete: true,
        bookings: [
          {
            ...metadata,
            provider: "cal.com",
            providerBookingId: 99,
            providerHostUserId: 7,
            eventTypeId: 42,
            bookingUid: "recovered-custom",
            meetingUrl: null,
            status: "accepted",
          },
        ],
      },
    }));
    const recovered = await caller(20, "admin").reconcile({ requestId });
    expect(recovered.state).toBe("succeeded");
    expect(mocks.scan.mock.calls[0][0].appointmentType).toBe("custom_wellness");
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("does not let a custom busy override bypass approved Portal leave", async () => {
    configure();
    tables.staff_holiday_requests = [
      {
        id: 1,
        requesterId: 7,
        status: "approved",
        startDate: "2090-01-02",
        endDate: "2090-01-02",
      },
    ];
    await expect(
      caller(20, "admin").book({
        ...customInput(),
        adHoc: { overrideBusy: true },
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
  });
  it("books an agent's own custom call without accepting a substituted participant", async () => {
    configure();
    const input = customInput("custom_quick", 15);
    const result = await caller(12).selfBook({
      requestId: input.requestId,
      hostUserId: input.hostUserId,
      appointmentType: input.appointmentType,
      reasonKey: input.reasonKey,
      startAt: input.startAt,
      endAt: input.endAt,
    });
    expect(result.state).toBe("succeeded");
    expect(tables.staff_call_participants.map(p => p.agentId)).toEqual([12]);
    expect(tables.staff_call_operations[0].payload.selfService).toBe(true);
  });
});
