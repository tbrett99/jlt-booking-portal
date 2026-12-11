import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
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
import {
  createStaffCallsService,
  reconcileStaffCallsBatch,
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
function matches(
  table: string,
  row: any,
  predicate: any,
  joined: Record<string, any> = {}
) {
  if (!predicate) return true;
  const q = dialect.sqlToQuery(predicate);
  queries.push(q.sql);
  let param = 0;
  // Preserve the existing synthetic authority joins; all ordinary predicates,
  // including AND/OR grouping, are interpreted from generated SQL below.
  const source = q.sql
    .replace(/\?/g, () => `@${param++}`)
    .replace(/NOT EXISTS \(SELECT 1 FROM (?:[^()]|\([^()]*\))*\)/g, text => {
      if (table !== "users") throw new Error(`Unexpected subquery: ${text}`);
      if (text.includes("sc_merge"))
        return row.archiveId == null ? "TRUE" : "FALSE";
      if (text.includes("sc_profile"))
        return !row.crmStatus || row.crmStatus === "active" ? "TRUE" : "FALSE";
      if (text.includes("sc_business"))
        return row.businessId == null ? "TRUE" : "FALSE";
      throw new Error(`Unsupported subquery: ${text}`);
    });
  const tokens = source.match(
    /`[^`]+`\.`[^`]+`|'(?:[^']|'')*'|@\d+|\d+|<>|<=|>=|[=<>(),]|[A-Za-z_]+|\S/g
  )!;
  let index = 0;
  const take = (token: string) => {
    if (tokens[index]?.toUpperCase() !== token) return false;
    index++;
    return true;
  };
  const need = (token: string) => {
    if (!take(token)) throw new Error(`Expected ${token} in ${source}`);
  };
  const dateValue = (value: any) =>
    value instanceof Date ? value.getTime() : value;
  const compare = (a: any, b: any, op: string): any => {
    if (a == null || b == null) return null;
    // Drizzle's MySQL timestamp encoder produces UTC SQL strings.
    if (a instanceof Date && typeof b === "string")
      b = new Date(b.replace(" ", "T") + "Z");
    if (b instanceof Date && typeof a === "string")
      a = new Date(a.replace(" ", "T") + "Z");
    a = dateValue(a);
    b = dateValue(b);
    if (op === "=") return a === b;
    if (op === "<>") return a !== b;
    if (op === "<") return a < b;
    if (op === ">") return a > b;
    if (op === "<=") return a <= b;
    if (op === ">=") return a >= b;
    if (op === "REGEXP") return new RegExp(b).test(a);
    throw new Error(`Unsupported operator ${op}`);
  };
  const term = (): any => {
    if (take("(")) {
      const value = expression();
      need(")");
      return value;
    }
    if (take("NOT")) {
      const value = term();
      return value == null ? null : !value;
    }
    if (take("NULL")) return null;
    if (take("TRUE")) return true;
    if (take("FALSE")) return false;
    const token = tokens[index++];
    if (!token) throw new Error(`Missing SQL operand: ${source}`);
    if (token.startsWith("@")) return q.params[Number(token.slice(1))];
    if (token.startsWith("'")) return token.slice(1, -1).replace(/''/g, "'");
    if (/^\d+$/.test(token)) return Number(token);
    const column = /^`([^`]+)`\.`([^`]+)`$/.exec(token);
    if (column) {
      const record = column[1] === table ? row : joined[column[1]];
      if (!record) throw new Error(`Missing joined table: ${column[1]}`);
      return record[column[2]] ?? null;
    }
    need("(");
    if (token.toUpperCase() === "CAST") {
      const value = term();
      need("AS");
      need("UNSIGNED");
      need(")");
      return value == null ? null : Number.parseInt(value, 10) || 0;
    }
    const args = [expression()];
    while (take(",")) args.push(expression());
    need(")");
    if (token.toUpperCase() === "COALESCE")
      return args.find(v => v != null) ?? null;
    if (args.some(v => v == null)) return null;
    if (token.toUpperCase() === "SUBSTRING")
      return String(args[0]).slice(args[1] - 1, args[1] - 1 + args[2]);
    if (token.toUpperCase() === "CONCAT") return args.join("");
    if (token.toUpperCase() === "LAST_DAY") {
      const date = new Date(`${args[0]}T00:00:00Z`);
      return Number.isFinite(date.getTime())
        ? new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0))
        : null;
    }
    if (token.toUpperCase() === "DAY") return args[0].getUTCDate();
    throw new Error(`Unsupported SQL function: ${token}`);
  };
  const comparison = (): any => {
    const left = term();
    if (take("IS")) {
      const not = take("NOT");
      need("NULL");
      return not ? left != null : left == null;
    }
    if (take("IN")) {
      need("(");
      const values = [term()];
      while (take(",")) values.push(term());
      need(")");
      return left == null ? null : values.includes(left);
    }
    const op = tokens[index]?.toUpperCase();
    if (["=", "<>", "<", ">", "<=", ">=", "REGEXP"].includes(op)) {
      index++;
      return compare(left, term(), op);
    }
    return left;
  };
  const conjunction = (): any => {
    let value = comparison();
    while (take("AND")) {
      const right = comparison();
      value =
        value === false || right === false
          ? false
          : value == null || right == null
            ? null
            : Boolean(value && right);
    }
    return value;
  };
  const expression = (): any => {
    let value = conjunction();
    while (take("OR")) {
      const right = conjunction();
      value =
        value === true || right === true
          ? true
          : value == null || right == null
            ? null
            : Boolean(value || right);
    }
    return value;
  };
  const result = expression();
  if (index !== tokens.length)
    throw new Error(
      `Unsupported SQL remainder: ${tokens.slice(index).join(" ")}`
    );
  return result === true;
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
            let rows = tables[table];
            if (joinTable === "staff_calls") {
              const joinSql = dialect.sqlToQuery(joinPredicate).sql;
              const equality =
                /^`([^`]+)`\.`([^`]+)` = `([^`]+)`\.`([^`]+)`$/.exec(joinSql);
              if (
                !equality ||
                equality[1] !== table ||
                equality[3] !== joinTable
              )
                throw new Error(`Unsupported synthetic join: ${joinSql}`);
              const byKey = new Map<any, any[]>();
              for (const joined of tables[joinTable]) {
                const key = joined[equality[4]];
                byKey.set(key, [...(byKey.get(key) ?? []), joined]);
              }
              rows = rows.flatMap(r =>
                (byKey.get(r[equality[2]]) ?? [])
                  .filter(c =>
                    matches(table, r, joinPredicate, { [joinTable]: c })
                  )
                  .map(c => ({ ...r, joinedCall: c }))
              );
            }
            rows = rows.filter(r =>
              matches(
                table,
                r,
                pred,
                r.joinedCall ? { staff_calls: r.joinedCall } : {}
              )
            );
            if (joinTable === "staff_call_participants")
              rows = rows.flatMap(r =>
                tables[joinTable]
                  .filter(
                    p =>
                      p.callId === r.id &&
                      matches(joinTable, p, joinPredicate, { [table]: r }) &&
                      matches(joinTable, p, pred, { [table]: r })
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
                      : ct === "staff_calls" && r.joinedCall
                        ? clone(r.joinedCall[column.name])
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
    staff_holiday_requests: [],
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
    development: { ready: true, durationMinutes: 30 },
    support: { ready: true, durationMinutes: 15 },
    accountability: { ready: true, durationMinutes: 15 },
    orbit_support: { ready: true, durationMinutes: 30 },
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
  mocks.create.mockImplementation(async (input: any, guard: any) => {
    await guard();
    return {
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
    };
  });
  mocks.scan.mockResolvedValue({
    ok: true,
    value: { bookings: [], complete: true },
  });
});

const service = () =>
  createStaffCallsService({ now: () => new Date("2089-12-01T12:00:00Z") });
const adHocInput = (overrideBusy = false) => ({
  ...bookingInput(),
  appointmentType: "development" as const,
  adHoc: { overrideBusy },
});
const checkInput = (overrides: any = {}) => ({
  hostUserId: 7,
  appointmentType: "development" as const,
  startAt: start,
  endAt: end,
  agentIds: [12],
  ...overrides,
});
const approvedLeave = (overrides: any = {}) => ({
  id: 1,
  requesterId: 7,
  status: "approved",
  startDate: "2090-01-02",
  endDate: "2090-01-02",
  ...overrides,
});
const busyCall = (overrides: any = {}) =>
  call({ startAt: start, endAt: end, ...overrides });

describe("staff-only ad-hoc service (synthetic offline ORM)", () => {
  it.each(["admin", "super_admin"])(
    "returns the exact read-only available DTO for a human %s",
    async role => {
      tables.users[2].role = role;
      const result = await service().checkAdHoc(20, checkInput());
      expect(result).toEqual({
        ...checkInput(),
        actorId: 20,
        checkedAt: new Date("2089-12-01T12:00:00Z"),
        status: "available",
        message: expect.any(String),
      });
      expect(writes).toEqual([]);
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
  it.each([
    { isActive: false },
    { mustChangePassword: true },
    { portalStatus: "paused" },
    { role: "agent" },
    { businessId: 3 },
    { email: " 1T0PBSH3@mail.grokbot.com " },
  ])("denies fresh unsuitable administrators %j", async change => {
    Object.assign(tables.users[2], change);
    await expect(service().checkAdHoc(20, checkInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(writes).toEqual([]);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each([7, 12])(
    "denies nonadmin %s even with staff engagement",
    async id => {
      await expect(
        service().checkAdHoc(id, checkInput())
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(service().book(id, adHocInput(true))).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
  );
  it.each([7, 12])(
    "requires a current active human host/agent %s",
    async id => {
      tables.users.find(u => u.id === id)!.email = "1t0pbsh3@mail.grokbot.com";
      await expect(
        service().checkAdHoc(20, checkInput())
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
  it.each([
    { isActive: false },
    { portalStatus: "paused" },
    { archiveId: 3 },
    { crmStatus: "cancelled" },
    { businessId: 2 },
    { mustChangePassword: true },
  ])("requires fresh eligible agent %j", async change => {
    Object.assign(tables.users[1], change);
    await expect(service().checkAdHoc(20, checkInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("rejects past intervals before provider work", async () => {
    await expect(
      service().checkAdHoc(
        20,
        checkInput({ startAt: new Date("2020-01-02T12:00:00Z"), endAt: ended })
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.slots).not.toHaveBeenCalled();
  });
  it.each(["slots", "booked"])(
    "returns a generic explicit warning for connected %s busy intervals",
    async kind => {
      if (kind === "slots")
        mocks.slots.mockResolvedValue({ ok: true, value: [] });
      else tables.staff_calls.push(busyCall());
      const result = await service().checkAdHoc(20, checkInput());
      expect(result.status).toBe("confirmation_required");
      expect(result.message).toMatch(/explicit confirmation/);
      expect(JSON.stringify(result)).not.toMatch(
        /booking31|private|business_review/
      );
      expect(writes).toEqual([]);
    }
  );
  it.each(["disconnected", "profile", "slots_error", "throw"])(
    "returns unavailable rather than override permission for %s",
    async kind => {
      if (kind === "disconnected" || kind === "profile")
        mocks.status.mockResolvedValue({
          state: "UNCONNECTED",
          oneToOne: { ready: false },
          group: { ready: false },
        });
      if (kind === "slots_error")
        mocks.slots.mockResolvedValue({
          ok: false,
          code: "PROVIDER_FAILURE",
          message: "private provider data",
          uncertain: false,
        });
      if (kind === "throw")
        mocks.slots.mockRejectedValue(new Error("private network data"));
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "unavailable",
      });
      await expect(service().book(20, adHocInput(true))).rejects.toBeDefined();
      expect(mocks.create).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
    }
  );
  it.each(["pending", "needs_recovery", "active"])(
    "never overrides %s local reservations",
    async state => {
      tables.staff_calls.push(
        busyCall(
          state === "active" ? { activeOperationId: 1 } : { status: state }
        )
      );
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "unavailable",
      });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(mocks.create).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
    }
  );
  it.each(["booked", "cancelled"])(
    "does not cap more than 1000 resolved historical %s calls or operations",
    async status => {
      tables.staff_calls = Array.from({ length: 1001 }, (_, i) =>
        call({ id: i + 1, status })
      );
      tables.staff_call_operations = tables.staff_calls.map(c => ({
        id: c.id,
        callId: c.id,
        kind: "book",
        state: "succeeded",
        payload: {
          startAt: c.startAt.toISOString(),
          endAt: c.endAt.toISOString(),
        },
      }));
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "available",
      });
      expect(await service().book(20, adHocInput(true))).toMatchObject({
        state: "succeeded",
      });
      expect(mocks.create).toHaveBeenCalledTimes(1);
    }
  );
  it("allows explicit override of more than 1000 resolved overlapping bookings", async () => {
    tables.staff_calls = Array.from({ length: 1001 }, (_, i) =>
      busyCall({ id: i + 1 })
    );
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "confirmation_required",
    });
    expect(await service().book(20, adHocInput(true))).toMatchObject({
      state: "succeeded",
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it.each(["pending", "needs_recovery", "active"])(
    "does not count more than 1000 nonoverlapping %s call markers as interval candidates",
    async marker => {
      tables.staff_calls = Array.from({ length: 1001 }, (_, i) =>
        call({
          id: i + 1,
          ...(marker === "active"
            ? { activeOperationId: i + 1 }
            : { status: marker }),
        })
      );
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "available",
      });
      expect(await service().book(20, adHocInput(true))).toMatchObject({
        state: "succeeded",
      });
    }
  );
  it.each(["pending", "needs_recovery", "active"])(
    "fails closed above 1000 overlapping unresolved %s calls",
    async marker => {
      tables.staff_calls = Array.from({ length: 1001 }, (_, i) =>
        busyCall({
          id: i + 1,
          ...(marker === "active"
            ? { activeOperationId: i + 1 }
            : { status: marker }),
        })
      );
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "unavailable",
      });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        message: "Unresolved diary reservations could not be verified",
      });
      expect(mocks.create).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
    }
  );
  it.each(["pending", "needs_recovery"])(
    "caps only actual %s operations, including nonoverlapping destinations",
    async state => {
      tables.staff_calls.push(call());
      tables.staff_call_operations = Array.from({ length: 1001 }, (_, i) => ({
        id: i + 1,
        callId: 31,
        kind: "reschedule",
        state,
        payload: {
          startAt: "2090-01-03T12:00:00Z",
          endAt: "2090-01-03T12:30:00Z",
        },
      }));
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "unavailable",
      });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        message: "Unresolved diary reservations could not be verified",
      });
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
  it("excludes other hosts from the unresolved-operation cap", async () => {
    tables.staff_calls.push(call({ hostUserId: 99 }));
    tables.staff_call_operations = Array.from({ length: 1001 }, (_, i) => ({
      id: i + 1,
      callId: 31,
      kind: "book",
      state: "needs_recovery",
      payload: { startAt: start.toISOString(), endAt: end.toISOString() },
    }));
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "available",
    });
    expect(await service().book(20, adHocInput(true))).toMatchObject({
      state: "succeeded",
    });
  });
  it.each(["pending", "needs_recovery"])(
    "protects a booked overlapping call with a %s cancel operation and no active marker",
    async state => {
      tables.staff_calls.push(busyCall());
      tables.staff_call_operations.push({
        id: 1,
        callId: 31,
        kind: "cancel",
        state,
        payload: {},
      });
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "unavailable",
      });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
  it.each(["book", "reschedule"])(
    "protects an uncertain %s destination without pending call status or active marker",
    async kind => {
      tables.staff_calls.push(call({ status: "cancelled" }));
      tables.staff_call_operations.push({
        id: 1,
        callId: 31,
        kind,
        state: "needs_recovery",
        payload: { startAt: start.toISOString(), endAt: end.toISOString() },
      });
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "unavailable",
      });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
  it.each(["pending", "needs_recovery"])(
    "protects the exact %s reschedule destination even if the old interval is elsewhere",
    async state => {
      tables.staff_calls.push(call({ activeOperationId: 1 }));
      tables.staff_call_operations.push({
        id: 1,
        callId: 31,
        kind: "reschedule",
        state,
        payload: { startAt: start.toISOString(), endAt: end.toISOString() },
      });
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "unavailable",
      });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
  it.each([
    { startAt: null, endAt: ended },
    { startAt: new Date("2020-01-02T12:00:00Z"), endAt: null },
    { startAt: ended, endAt: ended },
  ])("fails closed on corrupt unresolved call interval %j", async interval => {
    tables.staff_calls.push(call({ status: "needs_recovery", ...interval }));
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "unavailable",
    });
    await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("allows exactly 1000 verifiable nonoverlapping unresolved operations", async () => {
    tables.staff_calls.push(call());
    tables.staff_call_operations = Array.from({ length: 1000 }, (_, i) => ({
      id: i + 1,
      callId: 31,
      kind: "reschedule",
      state: "needs_recovery",
      payload: {
        startAt: "2090-01-03T12:00:00Z",
        endAt: "2090-01-03T12:30:00Z",
      },
    }));
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "available",
    });
    expect(await service().book(20, adHocInput(true))).toMatchObject({
      state: "succeeded",
    });
  });
  it("still protects a destination after more than 1000 resolved historical calls", async () => {
    tables.staff_calls = Array.from({ length: 1001 }, (_, i) =>
      call({ id: i + 1 })
    );
    tables.staff_call_operations.push({
      id: 1,
      callId: 1001,
      kind: "reschedule",
      state: "pending",
      payload: { startAt: start.toISOString(), endAt: end.toISOString() },
    });
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "unavailable",
    });
    await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("fails closed on corrupt unresolved destination dates", async () => {
    tables.staff_calls.push(call({ activeOperationId: 1 }));
    tables.staff_call_operations.push({
      id: 1,
      callId: 31,
      kind: "reschedule",
      state: "pending",
      payload: { startAt: "bad" },
    });
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "unavailable",
    });
    await expect(service().book(20, adHocInput(true))).rejects.toBeDefined();
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each(["normal", "false"])(
    "keeps %s booking free-only even for admins",
    async mode => {
      mocks.slots.mockResolvedValue({ ok: true, value: [] });
      const input: any = adHocInput(false);
      if (mode === "normal") delete input.adHoc;
      await expect(service().book(20, input)).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
  it("creates one new overlapping call only with explicit override, retaining immutable ledger and idempotency", async () => {
    const existing = busyCall();
    tables.staff_calls.push(clone(existing));
    mocks.slots.mockResolvedValue({ ok: true, value: [] });
    const input = adHocInput(true);
    expect(await service().book(20, input)).toMatchObject({
      state: "succeeded",
      status: "booked",
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0]).toMatchObject({
      allowConflicts: true,
      appointmentType: "development",
      kind: "oneToOne",
    });
    expect(tables.staff_calls.find(c => c.id === 31)).toEqual(existing);
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.reschedule).not.toHaveBeenCalled();
    expect(tables.staff_call_operations[0].payload.adHoc).toEqual({
      overrideBusy: true,
    });
    expect(await service().book(20, input)).toMatchObject({
      state: "succeeded",
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    await expect(
      service().book(20, { ...input, adHoc: { overrideBusy: false } })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("books a free manual interval without sending allowConflicts", async () => {
    expect(await service().book(20, adHocInput(false))).toMatchObject({
      state: "succeeded",
    });
    expect(mocks.create.mock.calls[0][0]).not.toHaveProperty("allowConflicts");
  });
  it("excludes its own call and unresolved operations from the final dispatch guard", async () => {
    const create = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (input: any, guard: any) => {
      const own = tables.staff_call_operations.find(
        o => o.requestId === requestId
      );
      tables.staff_call_operations.push(
        ...Array.from({ length: 1000 }, (_, i) => ({
          id: own.id + i + 1,
          callId: own.callId,
          kind: "reschedule",
          state: "pending",
          payload: { startAt: start.toISOString(), endAt: end.toISOString() },
        }))
      );
      return create(input, guard);
    });
    expect(await service().book(20, adHocInput(true))).toMatchObject({
      state: "succeeded",
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it.each([
    "support",
    "development",
    "accountability",
    "orbit_support",
  ] as const)("preserves the configured %s duration", async appointmentType => {
    const duration =
      appointmentType === "support" || appointmentType === "accountability"
        ? 15
        : 30;
    const input = {
      ...adHocInput(true),
      appointmentType,
      endAt: new Date(start.getTime() + duration * 60_000),
    };
    mocks.slots.mockResolvedValue({ ok: true, value: [] });
    mocks.create.mockImplementation(async (target: any, guard: any) => {
      await guard();
      return {
        ok: true,
        value: {
          ...target,
          provider: "cal.com",
          bookingUid: "new",
          providerBookingId: 99,
          eventTypeId: 42,
          providerHostUserId: 7,
          meetingUrl: null,
          start: input.startAt.toISOString(),
          end: input.endAt.toISOString(),
          status: "accepted",
        },
      };
    });
    expect(await service().book(20, input)).toMatchObject({
      state: "succeeded",
    });
  });
  it.each(["pending", "declined", "cancelled"])(
    "does not block %s leave",
    async status => {
      tables.staff_holiday_requests.push(approvedLeave({ status }));
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "available",
      });
    }
  );
  it("does not cap more than 1000 valid past approved leave rows", async () => {
    tables.staff_holiday_requests = Array.from({ length: 1001 }, (_, i) =>
      approvedLeave({
        id: i + 1,
        startDate: "2020-01-01",
        endDate: "2020-01-02",
      })
    );
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "available",
    });
    expect(await service().book(20, adHocInput(true))).toMatchObject({
      state: "succeeded",
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("finds relevant approved leave after more than 1000 valid past leave rows", async () => {
    tables.staff_holiday_requests = Array.from({ length: 1001 }, (_, i) =>
      approvedLeave({
        id: i + 1,
        startDate: "2020-01-01",
        endDate: "2020-01-02",
      })
    );
    tables.staff_holiday_requests.push(approvedLeave({ id: 1002 }));
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "leave_blocked",
    });
    await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each([
    "1999-12-31",
    "2101-01-01",
    "2100-02-29",
    "2021-02-29",
    "2020-02-30",
    "2020-04-31",
    "2020-00-01",
    "2020-13-01",
    "2020-01-00",
    "2020-01-32",
    "2020-1-01",
    "2020-01-1",
    "2020-01-01x",
    "bad",
    "",
    null,
  ])(
    "retains malformed nonoverlapping approved date %j for fail-closed validation",
    async date => {
      tables.staff_holiday_requests.push(
        approvedLeave({ startDate: date, endDate: date })
      );
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "unavailable",
      });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        message: "Approved Portal leave could not be verified",
      });
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
  it("retains a reversed nonoverlapping approved leave range for fail-closed validation", async () => {
    tables.staff_holiday_requests.push(
      approvedLeave({ startDate: "2020-01-02", endDate: "2020-01-01" })
    );
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "unavailable",
    });
    await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each(["2000-02-29", "2020-02-29", "2100-02-28", "2100-12-31"])(
    "does not treat valid nonoverlapping %s as malformed leave",
    async date => {
      tables.staff_holiday_requests = Array.from({ length: 1001 }, (_, i) =>
        approvedLeave({ id: i + 1, startDate: date, endDate: date })
      );
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "available",
      });
    }
  );
  it("blocks approved leave without exposing holiday details", async () => {
    tables.staff_holiday_requests.push(approvedLeave());
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "leave_blocked",
    });
    await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
  it("retains a malformed approved end date after more than 1000 valid past leaves", async () => {
    tables.staff_holiday_requests = Array.from({ length: 1001 }, (_, i) =>
      approvedLeave({
        id: i + 1,
        startDate: "2020-01-01",
        endDate: "2020-01-02",
      })
    );
    tables.staff_holiday_requests.push(
      approvedLeave({
        id: 1002,
        startDate: "2020-01-01",
        endDate: "2020-02-31",
      })
    );
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "unavailable",
    });
    await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each([
    ["2090-07-01T23:30:00Z", "2090-07-02", "leave_blocked"],
    ["2090-07-01T22:30:00Z", "2090-07-02", "available"],
    ["2090-07-01T23:00:00Z", "2090-07-01", "available"],
    ["2090-07-01T22:45:00Z", "2090-07-02", "leave_blocked"],
    ["2090-07-01T22:45:00Z", "2090-07-01", "leave_blocked"],
  ])("uses inclusive London leave dates for %s", async (time, date, status) => {
    const startAt = new Date(time),
      endAt = new Date(startAt.getTime() + 30 * 60_000);
    tables.staff_holiday_requests.push(
      approvedLeave({ startDate: date, endDate: date })
    );
    mocks.slots.mockResolvedValue({
      ok: true,
      value: [{ start: startAt.toISOString(), end: endAt.toISOString() }],
    });
    expect(
      await service().checkAdHoc(20, checkInput({ startAt, endAt }))
    ).toMatchObject({ status });
  });
  it.each(["missing", "bad_date", "reverse", "overlimit"])(
    "fails closed only for ad-hoc on %s leave evidence",
    async kind => {
      if (kind === "missing") delete tables.staff_holiday_requests;
      if (kind === "bad_date")
        tables.staff_holiday_requests.push(
          approvedLeave({ startDate: "2090-02-31" })
        );
      if (kind === "reverse")
        tables.staff_holiday_requests.push(
          approvedLeave({ endDate: "2090-01-01" })
        );
      if (kind === "overlimit")
        tables.staff_holiday_requests = Array.from({ length: 1001 }, (_, i) =>
          approvedLeave({ id: i + 1 })
        );
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "unavailable",
      });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(mocks.create).not.toHaveBeenCalled();
      const input: any = adHocInput(false);
      delete input.adHoc;
      expect(await service().book(20, input)).toMatchObject({
        state: "succeeded",
      });
    }
  );
  it("blocks leave approved during the interval check", async () => {
    mocks.slots.mockImplementation(async () => {
      tables.staff_holiday_requests.push(approvedLeave());
      return { ok: true, value: [] };
    });
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "leave_blocked",
    });
    expect(writes).toEqual([]);
  });
  it.each(["check", "host_lock", "commit", "pre_post"])(
    "blocks leave approved at %s with no provider write",
    async phase => {
      expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
        status: "available",
      });
      const approve = () => tables.staff_holiday_requests.push(approvedLeave());
      let externalPosts = 0;
      if (phase === "check") approve();
      if (phase === "host_lock") afterHostLock = approve;
      if (phase === "commit") afterCommit = approve;
      mocks.create.mockImplementation(async (_input: any, guard: any) => {
        if (phase === "pre_post") approve();
        await guard();
        externalPosts++;
        throw new Error("must not POST");
      });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(externalPosts).toBe(0);
      expect(mocks.cancel).not.toHaveBeenCalled();
      expect(mocks.reschedule).not.toHaveBeenCalled();
    }
  );
  it.each(["host_lock", "commit", "pre_post"])(
    "rechecks original admin demotion at %s",
    async phase => {
      const demote = () => {
        tables.users[2].role = "agent";
        tables.staff_role_assignments.push({
          id: 2,
          userId: 20,
          staffRole: "agent_engagement",
          isActive: true,
        });
      };
      let externalPosts = 0;
      if (phase === "host_lock") afterHostLock = demote;
      if (phase === "commit") afterCommit = demote;
      mocks.create.mockImplementation(async (_input: any, guard: any) => {
        if (phase === "pre_post") demote();
        await guard();
        externalPosts++;
        throw new Error("must not POST");
      });
      await expect(service().book(20, adHocInput(true))).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(externalPosts).toBe(0);
    }
  );
  it("freshly denies a read-only human check after async provider reads", async () => {
    mocks.slots.mockImplementation(async () => {
      tables.users[2].email = "1t0pbsh3@mail.grokbot.com";
      return { ok: true, value: [] };
    });
    await expect(service().checkAdHoc(20, checkInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(writes).toEqual([]);
  });
  it("keeps uncertain override identity unresolved and never resends", async () => {
    mocks.create.mockImplementation(async (_input: any, guard: any) => {
      await guard();
      return {
        ok: false,
        code: "UNCERTAIN",
        message: "Uncertain",
        uncertain: true,
      };
    });
    const input = adHocInput(true);
    expect(await service().book(20, input)).toMatchObject({
      state: "needs_recovery",
    });
    expect(await service().book(20, input)).toMatchObject({
      state: "needs_recovery",
    });
    expect(await service().reconcile(20, requestId)).toMatchObject({
      state: "needs_recovery",
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(await service().checkAdHoc(20, checkInput())).toMatchObject({
      status: "unavailable",
    });
    await expect(
      service().book(20, {
        ...input,
        requestId: "22222222-2222-4222-8222-222222222222",
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("denies original-actor demotion during manual and background reconciliation", async () => {
    mocks.create.mockImplementation(async (_input: any, guard: any) => {
      await guard();
      return {
        ok: false,
        code: "UNCERTAIN",
        message: "Uncertain",
        uncertain: true,
      };
    });
    await service().book(20, adHocInput(true));
    tables.users[2].role = "agent";
    tables.staff_role_assignments.push({
      id: 2,
      userId: 20,
      staffRole: "agent_engagement",
      isActive: true,
    });
    await expect(service().reconcile(20, requestId)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await reconcileStaffCallsBatch({ limit: 1 })).toMatchObject({
      skipped: 1,
      checked: 0,
    });
    expect(mocks.scan).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
});

describe("ad-hoc real service plus actual adapter final POST guard (offline)", () => {
  it.each(["leave", "admin_demotion", "unresolved"])(
    "blocks %s introduced during provider create readiness, before actual POST",
    async change => {
      const actual = await vi.importActual<
        typeof import("./staff-calls-provider")
      >("./staff-calls-provider");
      vi.stubEnv(
        "JLT_STAFF_CAL_HOSTS_JSON",
        JSON.stringify({
          "7": {
            apiKey: "cal_mock_ADHOC_NOT_LIVE_1234",
            expectedCalUserId: 123,
            oneToOne: { eventTypeId: 11, durationMinutes: 15 },
            development: { eventTypeId: 12, durationMinutes: 30 },
          },
        })
      );
      const posts: string[] = [];
      let changed = false;
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== "https://api.cal.com")
          throw new Error("Network prohibited");
        const json = (data: any) =>
          new Response(JSON.stringify({ status: "success", data }), {
            headers: { "content-type": "application/json" },
          });
        if (init?.method === "POST") {
          posts.push(url.pathname);
          throw new Error("Protected write escaped final guard");
        }
        if (url.pathname === "/v2/me") return json({ id: 123 });
        if (url.pathname.startsWith("/v2/event-types/")) {
          if (
            !changed &&
            tables.staff_call_operations.some(o => o.state === "pending")
          ) {
            changed = true;
            if (change === "leave")
              tables.staff_holiday_requests.push(approvedLeave());
            if (change === "admin_demotion") {
              tables.users[2].role = "agent";
              tables.staff_role_assignments.push({
                id: 2,
                userId: 20,
                staffRole: "agent_engagement",
                isActive: true,
              });
            }
            if (change === "unresolved")
              tables.staff_calls.push(
                busyCall({
                  id: 999,
                  status: "needs_recovery",
                  activeOperationId: 999,
                })
              );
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
              { start: start.toISOString(), end: end.toISOString() },
            ],
          });
        throw new Error("Unexpected provider request");
      });
      const core = createStaffCallsService({
        now: () => new Date("2089-12-01T12:00:00Z"),
        providerFactory: resolveParticipant =>
          new actual.StaffCallsProvider({ fetch, resolveParticipant }),
      });
      try {
        await expect(core.book(20, adHocInput(true))).rejects.toMatchObject({
          code:
            change === "admin_demotion" ? "FORBIDDEN" : "PRECONDITION_FAILED",
        });
        expect(changed).toBe(true);
        expect(posts).toEqual([]);
        expect(
          tables.staff_call_operations.filter(o => o.requestId === requestId)
        ).toHaveLength(1);
        expect(
          tables.staff_call_operations.find(o => o.requestId === requestId)
            .state
        ).toBe("pending");
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );
});
