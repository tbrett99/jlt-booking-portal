import { describe, expect, it, vi } from "vitest";
import { getTableName, type SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  holidayCalendarInput,
  holidayTeamAvailabilityInput,
} from "../shared/staff-holidays";

// Only external effects are mocked. The service, authorization helper, schema,
// transaction wrapper and Drizzle predicates below are the real implementations.
vi.mock("./db", () => ({ getDb: vi.fn() }));
vi.mock("./email", () => ({ sendDirectEmail: vi.fn() }));
import { createStaffHolidaysService } from "./staff-holidays-service";

const dialect = new MySqlDialect();
const now = new Date("2026-12-11T16:00:00.000Z");
const input = { from: "2026-12-20", to: "2026-12-22" };
const requestsKey = "staff_holiday_requests";
const legacyKey = "calendar_events";
const reportedWeek = { from: "2027-02-15", to: "2027-02-21" };
type Row = Record<string, any>;
type State = Record<string, Row[]>;
type Event = {
  kind: string;
  table?: string;
  sql?: string;
  params?: unknown[];
  lock?: boolean;
  limit?: number;
  fields?: string[];
  joins?: string[];
  order?: string[];
  matched?: number;
  returned?: number;
};
const account = (id: number, patch: Row = {}): Row => ({
  id,
  name: `Staff <${id}>`,
  email: `private-${id}@example.invalid`,
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  ...patch,
});
const grant = (patch: Row = {}): Row => ({
  id: 5,
  userId: 11,
  staffRole: "agent_engagement",
  isActive: true,
  ...patch,
});
const request = (patch: Row = {}): Row => ({
  id: 1,
  requesterId: 22,
  clientRequestId: "11111111-1111-4111-8111-111111111111",
  startDate: input.from,
  endDate: input.to,
  status: "approved",
  note: "PRIVATE REQUEST NOTE",
  decisionNote: "PRIVATE DECISION NOTE",
  version: 2,
  decidedById: 47,
  notificationStatus: "PRIVATE NOTIFICATION",
  email: "private-request@example.invalid",
  createdAt: now,
  updatedAt: now,
  ...patch,
});
const legacyHoliday = (patch: Row = {}): Row => ({
  id: 1,
  type: "holiday",
  title: "Kate Holiday",
  assigneeId: null,
  startDate: new Date("2027-02-15T00:00:00.000Z"),
  endDate: new Date("2027-02-21T23:59:59.999Z"),
  recurrenceRule: "none",
  recurrenceEndDate: null,
  description: "PRIVATE LEGACY DESCRIPTION",
  createdById: 47,
  createdAt: now,
  dueDate: now,
  reminderSentAt: now,
  agentFacing: true,
  eventUrl: "https://private.example.invalid/holiday",
  registrationEnabled: true,
  ...patch,
});
const legacyItem = {
  eventId: 1,
  staffId: null,
  staffName: null,
  title: "Kate Holiday",
  startDate: reportedWeek.from,
  endDate: reportedWeek.to,
};
const selectedLegacyRow = (patch: Row = {}): Row => ({
  ...legacyItem,
  startDate: new Date("2027-02-15T00:00:00.000Z"),
  endDate: new Date("2027-02-21T23:59:59.999Z"),
  recurrenceRule: "none",
  recurrenceEndDate: null,
  ...patch,
});

// Reused grammar from the existing service suite: interpret the actual bound
// Drizzle SQL, rejecting unsupported grammar instead of guessing query intent.
function predicate(
  condition: SQL | undefined,
  tables: Record<string, Row>
): boolean {
  if (!condition) return true;
  const query = dialect.sqlToQuery(condition);
  const tokens =
    query.sql.match(
      /`[^`]+`|<=|>=|<>|!=|=|<|>|\?|\(|\)|,|\.|\b(?:and|or|in|is|null)\b/gi
    ) ?? [];
  let i = 0,
    p = 0;
  const take = () => tokens[i++];
  const value = (): any => {
    const token = take();
    if (token === "?") return query.params[p++];
    if (!token?.startsWith("`"))
      throw new Error(`Unsupported SQL token ${token}`);
    expect(take()).toBe(".");
    return tables[token.slice(1, -1)]?.[take().slice(1, -1)];
  };
  const atom = (): boolean => {
    if (tokens[i] === "(") {
      take();
      const result = or();
      expect(take()).toBe(")");
      return result;
    }
    const left = value(),
      op = take().toLowerCase();
    if (op === "is") {
      expect(take().toLowerCase()).toBe("null");
      return left === null || left === undefined;
    }
    if (op === "in") {
      expect(take()).toBe("(");
      const values = [value()];
      while (tokens[i] === ",") {
        take();
        values.push(value());
      }
      expect(take()).toBe(")");
      return values.includes(left);
    }
    const right = value();
    // Drizzle binds timestamp columns as UTC MySQL strings, while fixtures
    // retain the driver's Date objects. Compare the actual bound instants.
    const timestamp = (value: any) =>
      value instanceof Date
        ? value.getTime()
        : new Date(
            String(value).replace(" ", "T") +
              (String(value).includes("Z") ? "" : "Z")
          ).getTime();
    const [a, b] =
      left instanceof Date || right instanceof Date
        ? [timestamp(left), timestamp(right)]
        : [left, right];
    // SQL comparisons with NULL are not true, including NULL <> 'none'.
    if (left == null || right == null) return false;
    if (op === "=") return a === b;
    if (op === "<>" || op === "!=") return a !== b;
    if (op === "<=") return a <= b;
    if (op === ">=") return a >= b;
    if (op === "<") return a < b;
    if (op === ">") return a > b;
    throw new Error(`Unsupported SQL operator ${op}`);
  };
  const and = (): boolean => {
    let result = atom();
    while (tokens[i]?.toLowerCase() === "and") {
      take();
      const next = atom();
      result = result && next;
    }
    return result;
  };
  const or = (): boolean => {
    let result = and();
    while (tokens[i]?.toLowerCase() === "or") {
      take();
      const next = and();
      result = result || next;
    }
    return result;
  };
  const result = or();
  expect(i).toBe(tokens.length);
  expect(p).toBe(query.params.length);
  return result;
}

function fakeDb(patch: State = {}) {
  let state: State = structuredClone({
    users: [account(11), account(22), account(47, { role: "super_admin" })],
    agent_crm_profiles: [],
    agent_record_merges: [],
    business_staff_memberships: [],
    staff_role_assignments: [],
    staff_instructor_courses: [],
    academy_courses: [],
    [requestsKey]: [],
    [legacyKey]: [],
    staff_holiday_notifications: [],
    ...patch,
  });
  const events: Event[] = [];
  let hook: ((event: Event, draft: State) => void) | undefined;
  let overrideRows: (() => unknown) | undefined;
  let overrideLegacyRows: (() => unknown) | undefined;
  const faults = { read: false, legacyRead: false, commit: false };
  function connection(draft: State) {
    return {
      select(fields?: Row) {
        let table: string;
        let condition: SQL | undefined;
        let limit = Infinity;
        let lock = false;
        let order: SQL[] = [];
        const joins: { table: string; condition: SQL; inner: boolean }[] = [];
        const chain: any = {
          from(t: any) {
            table = getTableName(t);
            return chain;
          },
          where(c: SQL) {
            condition = c;
            return chain;
          },
          limit(n: number) {
            limit = n;
            return chain;
          },
          orderBy(...o: SQL[]) {
            order = o;
            return chain;
          },
          for(mode: string) {
            expect(mode).toBe("update");
            lock = true;
            return chain;
          },
          leftJoin(t: any, c: SQL) {
            joins.push({ table: getTableName(t), condition: c, inner: false });
            return chain;
          },
          innerJoin(t: any, c: SQL) {
            joins.push({ table: getTableName(t), condition: c, inner: true });
            return chain;
          },
          then(resolve: any, reject: any) {
            return Promise.resolve()
              .then(() => {
                const event: Event = {
                  kind: "select",
                  table,
                  limit,
                  lock,
                  fields: fields ? Object.keys(fields) : undefined,
                  joins: joins.map(join => join.table),
                  order: order.map(value => dialect.sqlToQuery(value).sql),
                  ...(condition ? dialect.sqlToQuery(condition) : {}),
                };
                events.push(event);
                hook?.(event, draft);
                if (table === requestsKey && faults.read)
                  throw new Error(
                    "PRIVATE SQL failed: private-request@example.invalid"
                  );
                if (table === legacyKey && faults.legacyRead)
                  throw new Error(
                    "PRIVATE calendar SQL failed: private-calendar@example.invalid"
                  );
                let rows = draft[table].map(row => ({ [table]: row }));
                for (const join of joins) {
                  rows = rows.flatMap(row => {
                    const matches = draft[join.table].filter(candidate =>
                      predicate(join.condition, {
                        ...row,
                        [join.table]: candidate,
                      })
                    );
                    return matches.length
                      ? matches.map(candidate => ({
                          ...row,
                          [join.table]: candidate,
                        }))
                      : join.inner
                        ? []
                        : [row];
                  });
                }
                rows = rows.filter(row => predicate(condition, row));
                event.matched = rows.length;
                if (order.length)
                  rows.sort((a, b) => b[table].id - a[table].id);
                const projected = rows.slice(0, limit).map(row =>
                  fields
                    ? Object.fromEntries(
                        Object.entries(fields).map(([key, column]) => {
                          const source = row[getTableName(column.table)];
                          return [key, source ? source[column.name] : null];
                        })
                      )
                    : structuredClone(row[table])
                );
                event.returned = projected.length;
                return table === requestsKey && overrideRows
                  ? overrideRows()
                  : table === legacyKey && overrideLegacyRows
                    ? overrideLegacyRows()
                    : projected;
              })
              .then(resolve, reject);
          },
        };
        return chain;
      },
      insert() {
        events.push({ kind: "insert" });
        throw new Error("Unexpected write");
      },
      update() {
        events.push({ kind: "update" });
        throw new Error("Unexpected write");
      },
      delete() {
        events.push({ kind: "delete" });
        throw new Error("Unexpected write");
      },
    };
  }
  const db = {
    async transaction(run: any, options: any) {
      expect(options).toEqual({ isolationLevel: "read committed" });
      const draft = structuredClone(state);
      events.push({ kind: "begin" });
      try {
        const result = await run(connection(draft));
        if (faults.commit) throw new Error("PRIVATE SQL commit failure");
        state = draft;
        events.push({ kind: "commit" });
        return result;
      } catch (error) {
        events.push({ kind: "rollback" });
        throw error;
      }
    },
  };
  const sendEmail = vi.fn(async () => {
    throw new Error("Unexpected email");
  });
  const service = createStaffHolidaysService({
    getDb: async () => db as any,
    sendEmail,
    now: () => now,
  });
  return {
    db,
    service,
    sendEmail,
    events,
    faults,
    state: () => state,
    hook: (value: typeof hook) => {
      hook = value;
    },
    rows: (value: typeof overrideRows) => {
      overrideRows = value;
    },
    legacyRows: (value: typeof overrideLegacyRows) => {
      overrideLegacyRows = value;
    },
  };
}
const internalStaff = (patch: State = {}) =>
  fakeDb({
    users: [
      account(11, { role: "agent" }),
      account(22),
      account(47, { role: "super_admin" }),
    ],
    staff_role_assignments: [grant()],
    [requestsKey]: [request()],
    ...patch,
  });
const minimalItem = {
  staffId: 22,
  staffName: "Staff <22>",
  startDate: input.from,
  endDate: input.to,
};

function expectReadOnly(f: ReturnType<typeof fakeDb>) {
  expect(f.sendEmail).not.toHaveBeenCalled();
  expect(
    f.events.every(event =>
      ["begin", "select", "commit", "rollback"].includes(event.kind)
    )
  ).toBe(true);
  expect(
    f.events.some(event => event.table === "staff_holiday_notifications")
  ).toBe(false);
}

describe("strict team availability contract", () => {
  it.each([
    ["2024-01-01", "2024-12-31"],
    ["2023-03-01", "2024-02-29"],
    ["2026-01-01", "2027-01-01"],
    ["2026-12-20", "2026-12-20"],
    ["2000-02-29", "2000-02-29"],
    ["2100-12-31", "2100-12-31"],
  ])("accepts inclusive 1..366 days %s to %s", (from, to) => {
    expect(holidayTeamAvailabilityInput.parse({ from, to })).toEqual({
      from,
      to,
    });
  });
  it.each([
    { from: "2024-01-01", to: "2025-01-01" },
    { from: "2026-01-01", to: "2027-01-02" },
    { from: input.to, to: input.from },
    { from: "2026-02-29", to: "2026-03-01" },
    { from: "2024-02-30", to: "2024-03-01" },
    { from: "1999-12-31", to: "2000-01-01" },
    { from: "2101-01-01", to: "2101-01-01" },
    { from: "2026-1-01", to: "2026-01-01" },
    { from: "2026-12-20T00:00:00Z", to: input.to },
    { from: new Date("2026-12-20"), to: input.to },
    { from: input.from },
    null,
  ])("rejects malformed or 367-day input %j before DB access", async value => {
    const getDb = vi.fn();
    const service = createStaffHolidaysService({ getDb });
    expect(holidayTeamAvailabilityInput.safeParse(value).success).toBe(false);
    await expect(
      service.teamAvailability(11, value as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getDb).not.toHaveBeenCalled();
  });
  it.each([
    "staffIds",
    "actorId",
    "status",
    "limit",
    "cursor",
    "note",
    "isAdmin",
  ])("rejects extra browser field %s", async key => {
    const f = fakeDb();
    await expect(
      f.service.teamAvailability(11, { ...input, [key]: 47 } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.events).toEqual([]);
  });
  it("does not reuse or widen the old 93-day calendar window", async () => {
    const range = { from: "2024-01-01", to: "2024-12-31" };
    expect(holidayCalendarInput.safeParse(range).success).toBe(false);
    const f = internalStaff();
    expect(await f.service.teamAvailability(11, range)).toMatchObject({
      ...range,
      items: [],
      truncated: false,
    });
    await expect(f.service.calendar(11, range)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});

describe("fresh internal-staff team authority", () => {
  it.each([11, 47])(
    "allows eligible staff and Max %s to read colleagues",
    async actorId => {
      const f = internalStaff();
      expect(await f.service.teamAvailability(actorId, input)).toEqual({
        actorId,
        ...input,
        checkedAt: now,
        items: [minimalItem],
        legacyItems: [],
        truncated: false,
      });
      expect(f.events.filter(event => event.table === "users")).toHaveLength(2);
      expect(
        f.events
          .filter(event => event.table === "users")
          .every(event => event.lock)
      ).toBe(true);
      expectReadOnly(f);
    }
  );
  it("allows instructor authority through a nonarchived course", async () => {
    const f = internalStaff({
      staff_role_assignments: [grant({ staffRole: "instructor" })],
      staff_instructor_courses: [{ assignmentId: 5, courseId: 3 }],
      academy_courses: [{ id: 3, status: "published" }],
    });
    expect((await f.service.teamAvailability(11, input)).items).toEqual([
      minimalItem,
    ]);
    expectReadOnly(f);
  });
  it.each([
    { role: "agent" },
    { isActive: false },
    { mustChangePassword: true },
    { mustChangePassword: undefined },
    { role: "business_staff" },
    { role: "instructor" },
  ])("denies fresh account %j before reading leave", async patch => {
    const f = fakeDb({ users: [account(11, patch)] });
    await expect(f.service.teamAvailability(11, input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(f.events.some(event => event.table === requestsKey)).toBe(false);
    expectReadOnly(f);
  });
  it.each([
    { staff_role_assignments: [grant({ isActive: false })] },
    { users: [account(11, { role: "agent", portalStatus: "paused" })] },
    { agent_crm_profiles: [{ userId: 11, agentStatus: "cancelled" }] },
    { agent_record_merges: [{ id: 1, sourceUserId: 11 }] },
    { business_staff_memberships: [{ id: 1, staffUserId: 11 }] },
    {
      staff_role_assignments: [grant({ staffRole: "instructor" })],
      staff_instructor_courses: [{ assignmentId: 5, courseId: 3 }],
      academy_courses: [{ id: 3, status: "archived" }],
    },
  ])(
    "denies revoked, archived, business-delegate or inactive grant %j",
    async patch => {
      const f = internalStaff(patch);
      await expect(f.service.teamAvailability(11, input)).rejects.toMatchObject(
        { code: "FORBIDDEN" }
      );
      expect(f.events.some(event => event.table === requestsKey)).toBe(false);
      expectReadOnly(f);
    }
  );
  it.each([0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1, 999])(
    "denies invalid or missing actor %s",
    async actorId => {
      const f = internalStaff();
      await expect(
        f.service.teamAvailability(actorId, input)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expectReadOnly(f);
    }
  );
  it.each(["inactive", "revoked", "business", "archived", "course"])(
    "rechecks final authority after read: %s",
    async change => {
      const f = internalStaff(
        change === "course"
          ? {
              staff_role_assignments: [grant({ staffRole: "instructor" })],
              staff_instructor_courses: [{ assignmentId: 5, courseId: 3 }],
              academy_courses: [{ id: 3, status: "published" }],
            }
          : {}
      );
      f.hook((event, draft) => {
        if (event.table !== requestsKey) return;
        if (change === "inactive") draft.users[0].isActive = false;
        if (change === "revoked")
          draft.staff_role_assignments[0].isActive = false;
        if (change === "business")
          draft.business_staff_memberships.push({ id: 1, staffUserId: 11 });
        if (change === "archived")
          draft.agent_record_merges.push({ id: 1, sourceUserId: 11 });
        if (change === "course") draft.academy_courses[0].status = "archived";
      });
      await expect(f.service.teamAvailability(11, input)).rejects.toMatchObject(
        { code: "FORBIDDEN" }
      );
      expect(f.events.at(-1)?.kind).toBe("rollback");
      expectReadOnly(f);
    }
  );
  it("does not broaden nonadmin calendar, own history or Max-only decisions", async () => {
    const f = internalStaff();
    expect((await f.service.teamAvailability(11, input)).items).toEqual([
      minimalItem,
    ]);
    expect((await f.service.calendar(11, input)).items).toEqual([]);
    await expect(
      f.service.calendar(11, { ...input, staffIds: [22] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await f.service.list(11, { scope: "mine" })).items).toEqual([]);
    await expect(
      f.service.list(11, { scope: "approvals" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.service.decide(11, { id: 1, expectedVersion: 1, decision: "approved" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const nonMaxAdmin = fakeDb();
    await expect(
      nonMaxAdmin.service.decide(22, {
        id: 1,
        expectedVersion: 1,
        decision: "declined",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expectReadOnly(f);
    expectReadOnly(nonMaxAdmin);
  });
});

describe("approved inclusive overlap, bounded SQL and minimal privacy", () => {
  it("includes both boundary days and containing/contained spans, excluding every unapproved state", async () => {
    const spans = [
      ["2026-12-19", input.from],
      [input.to, "2026-12-24"],
      ["2026-12-01", "2027-01-01"],
      ["2026-12-21", "2026-12-21"],
      ["2026-12-18", "2026-12-19"],
      ["2026-12-23", "2026-12-24"],
    ];
    const f = internalStaff({
      [requestsKey]: [
        ...spans.map(([startDate, endDate], index) =>
          request({ id: index + 1, startDate, endDate })
        ),
        ...["pending", "declined", "cancelled"].map((status, index) =>
          request({ id: index + 7, status })
        ),
      ],
    });
    const result = await f.service.teamAvailability(11, input);
    expect(result.items.map(item => [item.startDate, item.endDate])).toEqual(
      spans.slice(0, 4).reverse()
    );
    expect(result.truncated).toBe(false);
    expectReadOnly(f);
  });
  it.each([
    { from: "2026-12-31", to: "2027-01-01" },
    { from: "2024-02-28", to: "2024-03-01" },
    { from: "2026-03-28", to: "2026-03-30" },
    { from: "2026-10-24", to: "2026-10-26" },
  ])("keeps cross-year, leap and DST boundaries date-only: %j", async range => {
    const f = internalStaff({
      [requestsKey]: [request({ startDate: range.from, endDate: range.to })],
    });
    const result = await f.service.teamAvailability(11, range);
    expect(result).toMatchObject({
      ...range,
      items: [{ startDate: range.from, endDate: range.to }],
    });
    expect(result.checkedAt).toBeInstanceOf(Date);
  });
  it("validates stored dates without imposing the incoming 366-day limit on old spans", async () => {
    const f = internalStaff({
      [requestsKey]: [
        request({ startDate: "2023-01-01", endDate: "2027-12-31" }),
      ],
    });
    expect((await f.service.teamAvailability(11, input)).items).toEqual([
      { ...minimalItem, startDate: "2023-01-01", endDate: "2027-12-31" },
    ]);
  });
  it("uses one joined minimal request selector and excludes private fields from SQL projection and DTO", async () => {
    const f = internalStaff();
    const result = await f.service.teamAvailability(11, input);
    expect(Object.keys(result).sort()).toEqual([
      "actorId",
      "checkedAt",
      "from",
      "items",
      "legacyItems",
      "to",
      "truncated",
    ]);
    expect(result.items).toEqual([minimalItem]);
    expect(Object.keys(result.items[0]).sort()).toEqual([
      "endDate",
      "staffId",
      "staffName",
      "startDate",
    ]);
    const reads = f.events.filter(event => event.table === requestsKey);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({
      fields: ["staffId", "staffName", "startDate", "endDate"],
      joins: ["users"],
      limit: 201,
      params: ["approved", input.to, input.from],
    });
    expect(reads[0].sql).toContain("`status` = ?");
    expect(reads[0].sql).toContain("`startDate` <= ?");
    expect(reads[0].sql).toContain("`endDate` >= ?");
    expect(f.events.filter(event => event.table === "users")).toHaveLength(2);
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE|example\.invalid|notification|decisionNote|status|requesterId/
    );
    expectReadOnly(f);
  });
  it("left join preserves approved leave when a name or user is missing", async () => {
    const f = internalStaff({
      users: [account(11, { role: "agent" }), account(22, { name: null })],
      [requestsKey]: [request(), request({ id: 2, requesterId: 999 })],
    });
    expect((await f.service.teamAvailability(11, input)).items).toEqual([
      { ...minimalItem, staffId: 999, staffName: null },
      { ...minimalItem, staffName: null },
    ]);
  });
  it.each([0, 1, 200, 201, 245])(
    "returns truthful bound and truncation for %s matching rows",
    async count => {
      const f = internalStaff({
        [requestsKey]: Array.from({ length: count }, (_, index) =>
          request({ id: index + 1 })
        ),
      });
      const result = await f.service.teamAvailability(11, input);
      expect(result.items).toHaveLength(Math.min(count, 200));
      expect(result.truncated).toBe(count > 200);
      expect(f.events.find(event => event.table === requestsKey)).toMatchObject(
        { limit: 201, returned: Math.min(count, 201) }
      );
      expectReadOnly(f);
    }
  );
  it("filters over 1000 old resolved requests and in-range pending rows BEFORE the limit", async () => {
    const f = internalStaff({
      [requestsKey]: [
        request({ id: 1 }),
        ...Array.from({ length: 1200 }, (_, index) =>
          request({
            id: index + 2,
            status: ["approved", "declined", "cancelled"][index % 3],
            startDate: "2020-01-01",
            endDate: "2020-01-02",
          })
        ),
        ...Array.from({ length: 300 }, (_, index) =>
          request({ id: index + 1202, status: "pending" })
        ),
      ],
    });
    expect(await f.service.teamAvailability(11, input)).toEqual({
      actorId: 11,
      ...input,
      checkedAt: now,
      items: [minimalItem],
      legacyItems: [],
      truncated: false,
    });
    expect(f.events.find(event => event.table === requestsKey)).toMatchObject({
      matched: 1,
      returned: 1,
      limit: 201,
    });
    expectReadOnly(f);
  });
  it("returns confirmed empty rather than treating unrelated lifetime history as incomplete", async () => {
    const f = internalStaff({
      [requestsKey]: Array.from({ length: 1201 }, (_, index) =>
        request({
          id: index + 1,
          startDate: "2020-01-01",
          endDate: "2020-01-02",
        })
      ),
    });
    expect(await f.service.teamAvailability(11, input)).toEqual({
      actorId: 11,
      ...input,
      checkedAt: now,
      items: [],
      legacyItems: [],
      truncated: false,
    });
    expectReadOnly(f);
  });
});

describe("fail-closed team availability reads", () => {
  it.each([
    { staffId: 0 },
    { staffId: -1 },
    { staffId: 1.5 },
    { staffId: "22" },
    { staffId: Number.MAX_SAFE_INTEGER + 1 },
    { staffId: null },
    { staffName: 123 },
    { staffName: {} },
    { staffName: undefined },
    { startDate: "2026-02-29" },
    { endDate: "2026-12-32" },
    { startDate: "2026-12-20T00:00:00Z" },
    { endDate: "2026-12-19" },
    { startDate: "2026-12-23", endDate: "2026-12-24" },
    { startDate: undefined },
    { endDate: null },
    { note: "PRIVATE LEAK" },
  ])(
    "rejects a malformed selected row instead of empty/partial data: %j",
    async patch => {
      const f = internalStaff();
      f.rows(() => [{ ...minimalItem, ...patch }]);
      await expect(f.service.teamAvailability(11, input)).rejects.toMatchObject(
        {
          code: "INTERNAL_SERVER_ERROR",
          message:
            "Holiday requests could not be completed. Reload or contact Max Kelly.",
        }
      );
      expect(f.events.at(-1)?.kind).toBe("rollback");
      expectReadOnly(f);
    }
  );
  it.each([
    null,
    undefined,
    {},
    "PRIVATE DATA",
    [null],
    Array(202).fill(minimalItem),
  ])("rejects malformed result containers %j", async rows => {
    const f = internalStaff();
    f.rows(() => rows);
    await expect(f.service.teamAvailability(11, input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expectReadOnly(f);
  });
  it("validates the 201st lookahead row, not only displayed rows", async () => {
    const f = internalStaff();
    f.rows(() => [
      ...Array(200).fill(minimalItem),
      { ...minimalItem, staffId: 0 },
    ]);
    await expect(f.service.teamAvailability(11, input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expectReadOnly(f);
  });
  it.each([
    request({ requesterId: 0 }),
    request({ startDate: "2026-12-21", endDate: "2026-12-20" }),
    request({ startDate: "2026-02-30" }),
  ])(
    "validates malformed stored rows returned by the real selector %j",
    async row => {
      const f = internalStaff({ [requestsKey]: [row] });
      await expect(f.service.teamAvailability(11, input)).rejects.toMatchObject(
        { code: "INTERNAL_SERVER_ERROR" }
      );
      expectReadOnly(f);
    }
  );
  it.each(["read", "commit"] as const)(
    "sanitizes %s failure and never returns empty success",
    async fault => {
      const f = internalStaff();
      f.faults[fault] = true;
      await expect(f.service.teamAvailability(11, input)).rejects.toMatchObject(
        {
          code: "INTERNAL_SERVER_ERROR",
          message:
            "Holiday requests could not be completed. Reload or contact Max Kelly.",
        }
      );
      expectReadOnly(f);
    }
  );
  it("fails unavailable when the DB is absent", async () => {
    const service = createStaffHolidaysService({ getDb: async () => null });
    await expect(service.teamAvailability(11, input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });
  it("fails unavailable on an invalid check time", async () => {
    const f = internalStaff();
    const service = createStaffHolidaysService({
      getDb: async () => f.db as any,
      sendEmail: f.sendEmail,
      now: () => new Date(NaN),
    });
    await expect(service.teamAvailability(11, input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expectReadOnly(f);
  });
});

describe("legacy calendar holidays in team availability", () => {
  it("shows the reported 15–21 February 2027 assigned and unassigned holidays without inferring identities", async () => {
    const f = internalStaff({
      [requestsKey]: [],
      [legacyKey]: [
        legacyHoliday(),
        legacyHoliday({ id: 2, title: "Team break", assigneeId: 22 }),
        legacyHoliday({ id: 3, title: "Staff <22> Holiday", assigneeId: null }),
        legacyHoliday({
          id: 4,
          title: "Archived colleague holiday",
          assigneeId: 999,
        }),
      ],
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(result).toEqual({
      actorId: 11,
      ...reportedWeek,
      checkedAt: now,
      items: [],
      legacyItems: [
        {
          ...legacyItem,
          eventId: 4,
          title: "Archived colleague holiday",
          staffId: 999,
        },
        { ...legacyItem, eventId: 3, title: "Staff <22> Holiday" },
        {
          ...legacyItem,
          eventId: 2,
          title: "Team break",
          staffId: 22,
          staffName: "Staff <22>",
        },
        legacyItem,
      ],
      truncated: false,
    });
    expectReadOnly(f);
  });

  it("returns approved people and legacy entries separately even when their assignee and dates match", async () => {
    const f = internalStaff({
      [requestsKey]: [
        request({ startDate: reportedWeek.from, endDate: reportedWeek.to }),
      ],
      [legacyKey]: [legacyHoliday({ assigneeId: 22 })],
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(result.items).toEqual([
      {
        ...minimalItem,
        startDate: reportedWeek.from,
        endDate: reportedWeek.to,
      },
    ]);
    expect(result.legacyItems).toEqual([
      { ...legacyItem, staffId: 22, staffName: "Staff <22>" },
    ]);
    expect(result.truncated).toBe(false);
    expect(f.state()[requestsKey][0].status).toBe("approved");
    expectReadOnly(f);
  });

  it("left join keeps an assigned legacy holiday when the user's display name is null", async () => {
    const f = internalStaff({
      users: [account(11, { role: "agent" }), account(22, { name: null })],
      [legacyKey]: [legacyHoliday({ assigneeId: 22 })],
    });
    expect(
      (await f.service.teamAvailability(11, reportedWeek)).legacyItems
    ).toEqual([{ ...legacyItem, staffId: 22 }]);
    expectReadOnly(f);
  });

  it("includes inclusive overlap, containing and contained legacy spans but not adjacent days", async () => {
    const spans = [
      ["2027-02-14T12:00:00Z", "2027-02-15T00:00:00Z"],
      ["2027-02-21T23:59:59.999Z", "2027-02-22T12:00:00Z"],
      ["2027-01-01T00:00:00Z", "2027-03-01T00:00:00Z"],
      ["2027-02-17T09:00:00Z", "2027-02-17T17:00:00Z"],
      ["2027-02-14T00:00:00Z", "2027-02-14T23:59:59.999Z"],
      ["2027-02-22T00:00:00Z", "2027-02-23T00:00:00Z"],
    ];
    const f = internalStaff({
      [legacyKey]: spans.map(([startDate, endDate], index) =>
        legacyHoliday({
          id: index + 1,
          startDate: new Date(startDate),
          endDate: new Date(endDate),
        })
      ),
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(
      result.legacyItems.map(({ eventId, startDate, endDate }) => ({
        eventId,
        startDate,
        endDate,
      }))
    ).toEqual([
      { eventId: 4, startDate: "2027-02-17", endDate: "2027-02-17" },
      { eventId: 3, startDate: "2027-01-01", endDate: "2027-03-01" },
      { eventId: 2, startDate: "2027-02-21", endDate: "2027-02-22" },
      { eventId: 1, startDate: "2027-02-14", endDate: "2027-02-15" },
    ]);
    expect(result.truncated).toBe(false);
    expectReadOnly(f);
  });

  it.each([
    {
      day: "2027-03-28",
      start: "2027-03-28T00:00:00.000Z",
      end: "2027-03-28T22:59:59.999Z",
    },
    {
      day: "2027-06-10",
      start: "2027-06-09T23:00:00.000Z",
      end: "2027-06-10T22:59:59.999Z",
    },
    {
      day: "2027-10-31",
      start: "2027-10-30T23:00:00.000Z",
      end: "2027-10-31T23:59:59.999Z",
    },
  ])(
    "uses exact inclusive Europe/London timestamp edges and local-date projection on $day",
    async ({ day, start, end }) => {
      const from = new Date(start);
      const to = new Date(end);
      const before = new Date(from.getTime() - 1);
      const after = new Date(to.getTime() + 1);
      const f = internalStaff({
        [legacyKey]: [from, to, before, after].map((date, index) =>
          legacyHoliday({
            id: index + 1,
            startDate: date,
            endDate: date,
          })
        ),
      });
      const result = await f.service.teamAvailability(11, {
        from: day,
        to: day,
      });
      expect(result.legacyItems).toEqual([
        { ...legacyItem, eventId: 2, startDate: day, endDate: day },
        { ...legacyItem, startDate: day, endDate: day },
      ]);
      expect(result.truncated).toBe(false);
      const read = f.events.find(event => event.table === legacyKey)!;
      expect(read).toMatchObject({ matched: 2, returned: 2, limit: 201 });
      expectReadOnly(f);
    }
  );

  it.each([
    {
      rule: "daily",
      start: "2027-02-13T10:00:00Z",
      until: "2027-02-17T10:00:00Z",
      dates: ["2027-02-15", "2027-02-16", "2027-02-17"],
    },
    {
      rule: "weekly",
      start: "2027-02-01T10:00:00Z",
      until: "2027-02-15T10:00:00Z",
      dates: ["2027-02-15"],
    },
    {
      rule: "monthly",
      start: "2027-01-20T10:00:00Z",
      until: "2027-03-20T10:00:00Z",
      dates: ["2027-02-20"],
    },
    {
      rule: "yearly",
      start: "2025-02-18T10:00:00Z",
      until: "2028-02-18T10:00:00Z",
      dates: ["2027-02-18"],
    },
  ])(
    "expands actual $rule holiday occurrences and preserves source identity",
    async ({ rule, start, until, dates }) => {
      const startDate = new Date(start);
      const f = internalStaff({
        [legacyKey]: [
          legacyHoliday({
            assigneeId: 22,
            startDate,
            endDate: new Date(startDate.getTime() + 60 * 60 * 1000),
            recurrenceRule: rule,
            recurrenceEndDate: new Date(until),
          }),
        ],
      });
      const result = await f.service.teamAvailability(11, reportedWeek);
      expect(result.legacyItems).toEqual(
        dates.map(date => ({
          ...legacyItem,
          staffId: 22,
          staffName: "Staff <22>",
          startDate: date,
          endDate: date,
        }))
      );
      expect(result.truncated).toBe(false);
      expectReadOnly(f);
    }
  );

  it("includes an occurrence that ends in range even when its final recurring start is before rangeStart", async () => {
    const f = internalStaff({
      [legacyKey]: [
        legacyHoliday({
          startDate: new Date("2027-02-13T10:00:00Z"),
          endDate: new Date("2027-02-16T10:00:00Z"),
          recurrenceRule: "weekly",
          recurrenceEndDate: new Date("2027-02-13T10:00:00Z"),
        }),
      ],
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(result.legacyItems).toEqual([
      { ...legacyItem, startDate: "2027-02-13", endDate: "2027-02-16" },
    ]);
    expect(result.truncated).toBe(false);
    expectReadOnly(f);
  });

  it("expands a null-ended series without requiring a recurrenceEndDate SQL comparison", async () => {
    const f = internalStaff({
      [legacyKey]: [
        legacyHoliday({
          startDate: new Date("2027-02-01T10:00:00Z"),
          endDate: new Date("2027-02-01T11:00:00Z"),
          recurrenceRule: "weekly",
        }),
      ],
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(result.legacyItems).toEqual([
      { ...legacyItem, startDate: "2027-02-15", endDate: "2027-02-15" },
    ]);
    expect(result.truncated).toBe(false);
    expectReadOnly(f);
  });

  it("projects shared UTC-stepped recurrence instants back into London dates across spring DST", async () => {
    const f = internalStaff({
      [legacyKey]: [
        legacyHoliday({
          startDate: new Date("2027-03-27T23:30:00Z"),
          endDate: new Date("2027-03-27T23:45:00Z"),
          recurrenceRule: "daily",
          recurrenceEndDate: new Date("2027-03-28T23:30:00Z"),
        }),
      ],
    });
    const result = await f.service.teamAvailability(11, {
      from: "2027-03-27",
      to: "2027-03-29",
    });
    expect(result.legacyItems).toEqual([
      { ...legacyItem, startDate: "2027-03-27", endDate: "2027-03-27" },
      { ...legacyItem, startDate: "2027-03-29", endDate: "2027-03-29" },
    ]);
    expect(result.truncated).toBe(false);
    expectReadOnly(f);
  });

  it("does not display unrelated event, task or rota rows, future series, or nonoverlapping recurrences", async () => {
    const f = internalStaff({
      [legacyKey]: [
        legacyHoliday(),
        ...["event", "task", "rota"].map((type, index) =>
          legacyHoliday({ id: index + 2, type })
        ),
        legacyHoliday({
          id: 5,
          startDate: new Date("2027-02-22T10:00:00Z"),
          endDate: new Date("2027-02-22T11:00:00Z"),
          recurrenceRule: "daily",
        }),
        legacyHoliday({
          id: 6,
          startDate: new Date("2027-02-14T10:00:00Z"),
          endDate: new Date("2027-02-14T11:00:00Z"),
          recurrenceRule: "weekly",
          recurrenceEndDate: new Date("2027-02-14T10:00:00Z"),
        }),
      ],
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(result.legacyItems).toEqual([legacyItem]);
    expect(result.truncated).toBe(false);
    expectReadOnly(f);
  });

  it("uses one minimal joined legacy selector and keeps both sources between fresh authority checks in one transaction", async () => {
    const f = internalStaff({ [legacyKey]: [legacyHoliday()] });
    const before = structuredClone(f.state());
    const result = await f.service.teamAvailability(11, reportedWeek);
    const reads = f.events.filter(event => event.table === legacyKey);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({
      fields: [
        "eventId",
        "staffId",
        "staffName",
        "title",
        "startDate",
        "endDate",
        "recurrenceRule",
        "recurrenceEndDate",
      ],
      joins: ["users"],
      limit: 201,
      order: ["`calendar_events`.`id` desc"],
    });
    expect(reads[0].sql).toContain("`type` = ?");
    expect(reads[0].sql).toContain("`recurrenceRule` <> ?");
    expect(reads[0].params).toContain("holiday");
    expect(reads[0].fields).not.toEqual(
      expect.arrayContaining(["description"])
    );
    expect(Object.keys(result.legacyItems[0]).sort()).toEqual([
      "endDate",
      "eventId",
      "staffId",
      "staffName",
      "startDate",
      "title",
    ]);
    expect(Object.keys(result).sort()).toEqual([
      "actorId",
      "checkedAt",
      "from",
      "items",
      "legacyItems",
      "to",
      "truncated",
    ]);
    expect(result.checkedAt).toEqual(now);
    expect(result).toMatchObject({ actorId: 11, ...reportedWeek });
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE|example\.invalid|description|createdBy|reminder|notification|decisionNote|recurrenceRule|eventUrl|agentFacing|registrationEnabled/
    );
    expect(f.events.filter(event => event.kind === "begin")).toHaveLength(1);
    expect(f.events.filter(event => event.kind === "commit")).toHaveLength(1);
    const authority = f.events.flatMap((event, index) =>
      event.table === "users" ? [index] : []
    );
    expect(authority).toHaveLength(2);
    for (const key of [requestsKey, legacyKey]) {
      const index = f.events.findIndex(event => event.table === key);
      expect(index).toBeGreaterThan(authority[0]);
      expect(index).toBeLessThan(authority[1]);
    }
    expect(f.events[0].kind).toBe("begin");
    expect(f.events.at(-1)?.kind).toBe("commit");
    expect(f.state()).toEqual(before);
    expectReadOnly(f);
  });
});

describe("bounded legacy source matching and truthful completeness", () => {
  it.each([0, 1, 200, 201, 245])(
    "caps legacy source rows at 201 and output at 200 for %s matches",
    async count => {
      const f = internalStaff({
        [requestsKey]: [],
        [legacyKey]: Array.from({ length: count }, (_, index) =>
          legacyHoliday({ id: index + 1 })
        ),
      });
      const result = await f.service.teamAvailability(11, reportedWeek);
      expect(result.legacyItems).toHaveLength(Math.min(count, 200));
      expect(result.legacyItems.map(item => item.eventId)).toEqual(
        Array.from(
          { length: Math.min(count, 200) },
          (_, index) => count - index
        )
      );
      expect(result.truncated).toBe(count > 200);
      expect(f.events.find(event => event.table === legacyKey)).toMatchObject({
        limit: 201,
        matched: count,
        returned: Math.min(count, 201),
      });
      expectReadOnly(f);
    }
  );

  it("filters over 1000 unrelated and out-of-range higher-id legacy records before the source bound", async () => {
    const f = internalStaff({
      [requestsKey]: [],
      [legacyKey]: [
        legacyHoliday(),
        ...Array.from({ length: 1200 }, (_, index) =>
          legacyHoliday({
            id: index + 2,
            startDate: new Date("2020-01-01T00:00:00Z"),
            endDate: new Date("2020-01-02T00:00:00Z"),
          })
        ),
        ...Array.from({ length: 300 }, (_, index) =>
          legacyHoliday({
            id: index + 1202,
            type: ["event", "task", "rota"][index % 3],
          })
        ),
      ],
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(result.legacyItems).toEqual([legacyItem]);
    expect(result.truncated).toBe(false);
    expect(f.events.find(event => event.table === legacyKey)).toMatchObject({
      limit: 201,
      matched: 1,
      returned: 1,
    });
    expectReadOnly(f);
  });

  it("marks bounded recurring candidate history partial rather than inferring absence from its first 200 rows", async () => {
    const f = internalStaff({
      [requestsKey]: [],
      [legacyKey]: Array.from({ length: 245 }, (_, index) =>
        legacyHoliday({
          id: index + 1,
          startDate: new Date("2020-01-01T10:00:00Z"),
          endDate: new Date("2020-01-01T11:00:00Z"),
          recurrenceRule: "weekly",
          recurrenceEndDate: new Date("2020-01-01T10:00:00Z"),
        })
      ),
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(result.legacyItems).toEqual([]);
    expect(result.truncated).toBe(true);
    expect(f.events.find(event => event.table === legacyKey)).toMatchObject({
      matched: 245,
      returned: 201,
    });
    expectReadOnly(f);
  });

  it.each([200, 201])(
    "caps expanded occurrences independently of source rows at %s occurrences",
    async count => {
      const startDate = new Date("2027-01-01T12:00:00Z");
      const last = new Date(
        startDate.getTime() + (count - 1) * 24 * 60 * 60 * 1000
      );
      const f = internalStaff({
        [requestsKey]: [],
        [legacyKey]: [
          legacyHoliday({
            startDate,
            endDate: new Date("2027-01-01T13:00:00Z"),
            recurrenceRule: "daily",
            recurrenceEndDate: last,
          }),
        ],
      });
      const result = await f.service.teamAvailability(11, {
        from: "2027-01-01",
        to: "2027-12-31",
      });
      expect(result.legacyItems).toHaveLength(200);
      expect(new Set(result.legacyItems.map(item => item.eventId))).toEqual(
        new Set([1])
      );
      expect(new Set(result.legacyItems.map(item => item.startDate)).size).toBe(
        200
      );
      expect(result.truncated).toBe(count > 200);
      expect(f.events.find(event => event.table === legacyKey)).toMatchObject({
        matched: 1,
        returned: 1,
      });
      expectReadOnly(f);
    }
  );

  it("keeps separate 200-approved and 200-legacy output budgets, not a combined cap", async () => {
    const f = internalStaff({
      [requestsKey]: Array.from({ length: 200 }, (_, index) =>
        request({
          id: index + 1,
          startDate: reportedWeek.from,
          endDate: reportedWeek.to,
        })
      ),
      [legacyKey]: Array.from({ length: 200 }, (_, index) =>
        legacyHoliday({ id: index + 1 })
      ),
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(result.items).toHaveLength(200);
    expect(result.legacyItems).toHaveLength(200);
    expect(result.truncated).toBe(false);
    expectReadOnly(f);
  });

  it("marks the shared 500-iteration recurrence safety limit incomplete instead of confirmed empty", async () => {
    const f = internalStaff({
      [requestsKey]: [],
      [legacyKey]: [
        legacyHoliday({
          startDate: new Date("2024-01-01T10:00:00Z"),
          endDate: new Date("2024-01-01T11:00:00Z"),
          recurrenceRule: "daily",
          recurrenceEndDate: new Date("2028-01-01T10:00:00Z"),
        }),
      ],
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(result.legacyItems).toEqual([]);
    expect(result.truncated).toBe(true);
    expectReadOnly(f);
  });

  it("marks a null-ended recurrence beyond the shared three-year horizon incomplete", async () => {
    const f = internalStaff({
      [requestsKey]: [],
      [legacyKey]: [
        legacyHoliday({
          startDate: new Date("2020-02-17T10:00:00Z"),
          endDate: new Date("2020-02-17T11:00:00Z"),
          recurrenceRule: "yearly",
        }),
      ],
    });
    const result = await f.service.teamAvailability(11, reportedWeek);
    expect(result.legacyItems).toEqual([]);
    expect(result.truncated).toBe(true);
    expectReadOnly(f);
  });
});

describe("fail-closed legacy reads and final authority", () => {
  it.each([
    { eventId: 0 },
    { eventId: "1" },
    { eventId: Number.MAX_SAFE_INTEGER + 1 },
    { staffId: 0 },
    { staffId: "22" },
    { staffName: undefined },
    { staffName: 22 },
    { title: null },
    { title: "x".repeat(256) },
    { startDate: new Date(NaN) },
    { startDate: "2027-02-15T00:00:00Z" },
    { startDate: null },
    { endDate: new Date(NaN) },
    { endDate: new Date("2027-02-14T00:00:00Z") },
    { endDate: undefined },
    { recurrenceRule: "fortnightly" },
    { recurrenceRule: null },
    { recurrenceEndDate: new Date(NaN) },
    { recurrenceEndDate: "2028-01-01" },
    { recurrenceEndDate: undefined },
    {
      recurrenceRule: "weekly",
      recurrenceEndDate: new Date("2027-02-14T00:00:00Z"),
    },
    { description: "PRIVATE LEAK" },
  ])(
    "rejects malformed selected legacy fields without returning approved-only success: %j",
    async patch => {
      const f = internalStaff();
      f.legacyRows(() => [selectedLegacyRow(patch)]);
      await expect(f.service.teamAvailability(11, input)).rejects.toMatchObject(
        {
          code: "INTERNAL_SERVER_ERROR",
          message:
            "Holiday requests could not be completed. Reload or contact Max Kelly.",
        }
      );
      expect(f.events.at(-1)?.kind).toBe("rollback");
      expectReadOnly(f);
    }
  );

  it.each([
    null,
    undefined,
    {},
    "PRIVATE DATA",
    [null],
    Array(202).fill(selectedLegacyRow()),
  ])("rejects malformed legacy result containers %j", async rows => {
    const f = internalStaff();
    f.legacyRows(() => rows);
    await expect(
      f.service.teamAvailability(11, reportedWeek)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.events.at(-1)?.kind).toBe("rollback");
    expectReadOnly(f);
  });

  it("validates the 201st legacy source row before declaring a truncated result", async () => {
    const f = internalStaff();
    f.legacyRows(() => [
      ...Array(200).fill(selectedLegacyRow()),
      selectedLegacyRow({ endDate: new Date(NaN) }),
    ]);
    await expect(
      f.service.teamAvailability(11, reportedWeek)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.events.at(-1)?.kind).toBe("rollback");
    expectReadOnly(f);
  });

  it.each([
    { assigneeId: 0 },
    { title: null },
    {
      startDate: new Date("2027-02-19T10:00:00Z"),
      endDate: new Date("2027-02-17T10:00:00Z"),
    },
    { recurrenceRule: "weekly", recurrenceEndDate: new Date(NaN) },
    {
      recurrenceRule: "weekly",
      recurrenceEndDate: new Date("2027-02-14T00:00:00Z"),
    },
  ])(
    "validates malformed legacy data obtained by the actual joined selector: %j",
    async patch => {
      const f = internalStaff({ [legacyKey]: [legacyHoliday(patch)] });
      await expect(
        f.service.teamAvailability(11, reportedWeek)
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      expectReadOnly(f);
    }
  );

  it("sanitizes a failed legacy read rather than returning approved rows or a confirmed empty calendar", async () => {
    const f = internalStaff();
    f.faults.legacyRead = true;
    await expect(f.service.teamAvailability(11, input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Holiday requests could not be completed. Reload or contact Max Kelly.",
    });
    expect(f.events.some(event => event.table === requestsKey)).toBe(true);
    expect(f.events.some(event => event.table === legacyKey)).toBe(true);
    expect(f.events.at(-1)?.kind).toBe("rollback");
    expectReadOnly(f);
  });

  it.each(["inactive", "revoked", "business", "archived", "course"])(
    "rechecks authority after the legacy read and refuses final return when %s",
    async change => {
      const f = internalStaff({
        [legacyKey]: [legacyHoliday()],
        ...(change === "course"
          ? {
              staff_role_assignments: [grant({ staffRole: "instructor" })],
              staff_instructor_courses: [{ assignmentId: 5, courseId: 3 }],
              academy_courses: [{ id: 3, status: "published" }],
            }
          : {}),
      });
      f.hook((event, draft) => {
        if (event.table !== legacyKey) return;
        if (change === "inactive") draft.users[0].isActive = false;
        if (change === "revoked")
          draft.staff_role_assignments[0].isActive = false;
        if (change === "business")
          draft.business_staff_memberships.push({ id: 1, staffUserId: 11 });
        if (change === "archived")
          draft.agent_record_merges.push({ id: 1, sourceUserId: 11 });
        if (change === "course") draft.academy_courses[0].status = "archived";
      });
      await expect(
        f.service.teamAvailability(11, reportedWeek)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(f.events.at(-1)?.kind).toBe("rollback");
      expectReadOnly(f);
    }
  );

  it("never queries the legacy source before initial fresh authority permits team availability", async () => {
    const f = internalStaff({
      staff_role_assignments: [grant({ isActive: false })],
      [legacyKey]: [legacyHoliday()],
    });
    await expect(
      f.service.teamAvailability(11, reportedWeek)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      f.events.some(
        event => event.table === legacyKey || event.table === requestsKey
      )
    ).toBe(false);
    expectReadOnly(f);
  });
});
