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
      /`[^`]+`|<=|>=|<>|!=|=|<|>|\?|\(|\)|,|\.|\b(?:and|or|in)\b/gi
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
    if (op === "=") return left === right;
    if (op === "<>" || op === "!=") return left !== right;
    if (op === "<=") return left <= right;
    if (op === ">=") return left >= right;
    if (op === "<") return left < right;
    if (op === ">") return left > right;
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
    staff_holiday_notifications: [],
    ...patch,
  });
  const events: Event[] = [];
  let hook: ((event: Event, draft: State) => void) | undefined;
  let overrideRows: (() => unknown) | undefined;
  const faults = { read: false, commit: false };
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
                  ...(condition ? dialect.sqlToQuery(condition) : {}),
                };
                events.push(event);
                hook?.(event, draft);
                if (table === requestsKey && faults.read)
                  throw new Error(
                    "PRIVATE SQL failed: private-request@example.invalid"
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
