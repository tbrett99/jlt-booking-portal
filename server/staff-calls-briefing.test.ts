import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, isNotNull, type SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { academyLessonProgress } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

const mocks = vi.hoisted(() => ({ database: vi.fn() }));
vi.mock("./db", () => ({ getDb: mocks.database }));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: vi.fn(async () => null),
  assertBusinessStaffRouteAllowed: vi.fn(async () => undefined),
}));
import {
  createStaffCallBriefing,
  staffCallParticipantBriefingInput,
} from "./staff-calls-briefing";
import { staffCallsRouter } from "./staff-calls-router";

const dialect = new MySqlDialect();
const now = new Date("2026-12-03T12:00:00Z");
const earlier = new Date("2026-11-01T12:00:00Z");
const input = { callId: 31, participantId: 51 };
const sentinel = "PRIVATE-FIELDS-MUST-NOT-ESCAPE";
type Row = Record<string, any>;
type Context = Record<string, Row | null>;
type Query = {
  table: string;
  columns: string[];
  sql: string;
  params: unknown[];
  joinSql: string;
  joinParams: unknown[];
  order: string;
  limit?: number;
};
let tables: Record<string, Row[]>;
let queries: Query[];
let db: ReturnType<typeof fakeDb>;
let afterRead: ((query: Query) => void) | undefined;
let network: ReturnType<typeof vi.fn>;

const qualified = /`([^`]+)`\.`([^`]+)`/;
function valueAt(context: Context, expression: string) {
  const [, table, key] = qualified.exec(expression)!;
  return context[table]?.[key] ?? null;
}
function predicateMatches(context: Context, predicate?: SQL): boolean {
  if (!predicate) return true;
  const { sql, params } = dialect.sqlToQuery(predicate);
  const pattern =
    /`([^`]+)`\.`([^`]+)`\s*(?:(is\s+(?:not\s+)?null)|(=|<>|>=|<=|>|<|in)\s*(\?|`[^`]+`\.`[^`]+`|\([^)]*\)))/gi;
  for (const match of sql.matchAll(pattern)) {
    const [, table, column, nullOperator, operator, right] = match;
    const left = context[table]?.[column];
    if (nullOperator) {
      const isNull = left == null;
      if (nullOperator.toLowerCase().includes("not") ? isNull : !isNull)
        return false;
      continue;
    }
    const parameterIndex = (sql.slice(0, match.index).match(/\?/g) ?? [])
      .length;
    let target =
      right === "?"
        ? params[parameterIndex]
        : right.startsWith("`")
          ? valueAt(context, right)
          : undefined;
    if (left instanceof Date && typeof target === "string")
      target = new Date(
        target.replace(" ", "T") + (target.endsWith("Z") ? "" : "Z")
      );
    if (typeof left === "boolean" && typeof target === "number")
      target = Boolean(target);
    if (operator.toLowerCase() === "in") {
      const values = params.slice(
        parameterIndex,
        parameterIndex + (right.match(/\?/g) ?? []).length
      );
      if (!values.includes(left)) return false;
    } else if (operator === "=" && left !== target) return false;
    else if (operator === "<>" && left === target) return false;
    else if (operator === "<" && !(left < target!)) return false;
    else if (operator === ">" && !(left > target!)) return false;
    else if (operator === "<=" && !(left <= target!)) return false;
    else if (operator === ">=" && !(left >= target!)) return false;
  }
  if (sql.includes("sc_merge")) {
    const user = context.users;
    if (
      !user ||
      tables.agent_record_merges.some(row => row.sourceUserId === user.id) ||
      tables.business_staff_memberships.some(
        row => row.staffUserId === user.id
      ) ||
      tables.agent_crm_profiles.some(
        row =>
          row.userId === user.id &&
          row.agentStatus != null &&
          row.agentStatus !== "active"
      )
    )
      return false;
  }
  return true;
}

/** A relational SELECT fake: joins, filters, ordering and bounds run before projections. */
function fakeDb() {
  return {
    select: vi.fn((selection: Row) => {
      if (!selection)
        throw new Error("Briefing must use minimal explicit projections");
      let table = "";
      let predicate: SQL | undefined;
      let limit: number | undefined;
      let ordering: SQL[] = [];
      const joins: { table: string; predicate: SQL; left: boolean }[] = [];
      const builder: any = {
        from(target: any) {
          table = getTableName(target);
          return builder;
        },
        leftJoin(target: any, on: SQL) {
          joins.push({
            table: getTableName(target),
            predicate: on,
            left: true,
          });
          return builder;
        },
        innerJoin(target: any, on: SQL) {
          joins.push({
            table: getTableName(target),
            predicate: on,
            left: false,
          });
          return builder;
        },
        where(value: SQL) {
          predicate = value;
          return builder;
        },
        orderBy(...value: SQL[]) {
          ordering = value;
          return builder;
        },
        limit(value: number) {
          limit = value;
          return builder;
        },
        then(resolve: any, reject: any) {
          try {
            const where = predicate
              ? dialect.sqlToQuery(predicate)
              : { sql: "", params: [] };
            const joinQueries = joins.map(join =>
              dialect.sqlToQuery(join.predicate)
            );
            const query: Query = {
              table,
              columns: Object.keys(selection),
              sql: where.sql,
              params: where.params,
              joinSql: joinQueries.map(item => item.sql).join(" "),
              joinParams: joinQueries.flatMap(item => item.params),
              order: ordering
                .map(item => dialect.sqlToQuery(item).sql)
                .join(", "),
              limit,
            };
            queries.push(query);
            let contexts: Context[] = (tables[table] ?? []).map(row => ({
              [table]: row,
            }));
            for (const join of joins) {
              contexts = contexts.flatMap(context => {
                const matches = (tables[join.table] ?? [])
                  .map(row => ({ ...context, [join.table]: row }))
                  .filter(candidate =>
                    predicateMatches(candidate, join.predicate)
                  );
                return matches.length
                  ? matches
                  : join.left
                    ? [{ ...context, [join.table]: null }]
                    : [];
              });
            }
            contexts = contexts.filter(context =>
              predicateMatches(context, predicate)
            );
            contexts.sort((a, b) => {
              for (const order of ordering) {
                const sql = dialect.sqlToQuery(order).sql;
                const x = valueAt(a, sql),
                  y = valueAt(b, sql);
                if (x < y) return sql.includes("desc") ? 1 : -1;
                if (x > y) return sql.includes("desc") ? -1 : 1;
              }
              return 0;
            });
            const rows =
              selection.total && !selection.total.name
                ? [{ total: contexts.length }]
                : contexts.slice(0, limit).map(context =>
                    Object.fromEntries(
                      Object.entries(selection).map(([key, column]) => {
                        if (!column?.name || !column.table)
                          throw new Error(`Unexpected projection ${key}`);
                        return [
                          key,
                          context[getTableName(column.table)]?.[column.name] ??
                            null,
                        ];
                      })
                    )
                  );
            const result = structuredClone(rows);
            afterRead?.(query);
            return Promise.resolve(result).then(resolve, reject);
          } catch (error) {
            return Promise.reject(error).then(resolve, reject);
          }
        },
      };
      return builder;
    }),
    insert: vi.fn(() => {
      throw new Error("No briefing insert");
    }),
    update: vi.fn(() => {
      throw new Error("No briefing update");
    }),
    delete: vi.fn(() => {
      throw new Error("No briefing delete");
    }),
    execute: vi.fn(() => {
      throw new Error("No raw database operations");
    }),
    transaction: vi.fn(() => {
      throw new Error("No briefing transaction");
    }),
  };
}
function user(id: number, role = "agent"): Row {
  return {
    id,
    name: `Person ${id}`,
    role,
    isActive: true,
    portalStatus: "active",
    mustChangePassword: false,
    lastSignedIn: earlier,
    email: sentinel,
    commissionRatePct: 99,
  };
}
function profile(userId: number): Row {
  return {
    id: userId + 100,
    userId,
    membershipTier: "First Class",
    agentStatus: "active",
    teamId: 4,
    uniqueAgentId: "JLT-0042",
    businessName: "Agent business",
    dateJoined: "2020-02-03",
    trainingStage: "Accredited",
    bankAccountNumber: sentinel,
    adminNotes: sentinel,
    paymentExemptReason: sentinel,
  };
}
function call(id: number, hostUserId = 7, startAt = earlier): Row {
  return {
    id,
    hostUserId,
    startAt,
    reasonKey: "business_review",
    status: "booked",
    meetingUrl: sentinel,
    providerBookingUid: sentinel,
  };
}
function participant(id: number, callId: number, agentId = 12): Row {
  return {
    id,
    callId,
    agentId,
    attendance: "awaiting",
    outcome: "follow_up_required",
    privateNotes: `Person ${agentId} only for call ${callId}`,
    sharedSummary: sentinel,
    providerSeatUid: sentinel,
  };
}
function lesson(id: number, moduleId: number, title: string): Row {
  return {
    id,
    moduleId,
    title,
    sortOrder: id,
    archivedAt: null,
    summary: sentinel,
    contentHtml: sentinel,
    videoUrl: sentinel,
    videoTranscript: sentinel,
    attachmentUrl: sentinel,
    attachmentKey: sentinel,
    assessmentTemplateKey: sentinel,
    assessmentTemplateName: sentinel,
  };
}
function progress(
  id: number,
  enrollmentId: number,
  lessonId: number,
  completedAt: Date | null = earlier
): Row {
  return {
    id,
    enrollmentId,
    lessonId,
    startedAt: earlier,
    lastViewedAt: now,
    acknowledgedAt: now,
    completedAt,
    updatedAt: now,
    completionNote: sentinel,
    evidenceUrl: sentinel,
  };
}
function completedLesson(
  lessonId = 101,
  lessonTitle = "Current lesson",
  moduleTitle = "Current module",
  courseTitle = "Current learning",
  completedAt = earlier
) {
  return { lessonId, lessonTitle, moduleTitle, courseTitle, completedAt };
}
function caller(id: number | null = 7, role = "agent") {
  return staffCallsRouter.createCaller({
    user: id === null ? null : { id, role },
    req: {},
    res: {},
  } as TrpcContext);
}
function read(actorId = 7, raw = input) {
  return createStaffCallBriefing({ database: () => db as any, now: () => now })(
    actorId,
    raw
  );
}
function findUser(id: number) {
  return tables.users.find(row => row.id === id)!;
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ]) {
    expect(process.env[key]).toBeUndefined();
  }
  network = vi.fn(() => {
    throw new Error("No outbound briefing network");
  });
  vi.stubGlobal("fetch", network);
  tables = {
    users: [
      user(7),
      user(8),
      user(9, "admin"),
      user(10, "super_admin"),
      user(12),
      user(13),
      user(14),
    ],
    agent_crm_profiles: [profile(12)],
    agent_teams: [
      { id: 4, membershipTier: "Business Class", ownerId: 8, notes: sentinel },
      { id: 5, membershipTier: "First Class Duo" },
    ],
    agent_record_merges: [],
    business_staff_memberships: [],
    staff_role_assignments: [
      { id: 1, userId: 7, staffRole: "agent_engagement", isActive: true },
      { id: 2, userId: 8, staffRole: "agent_engagement", isActive: true },
      { id: 3, userId: 14, staffRole: "academy_instructor", isActive: true },
    ],
    staff_calls: [
      call(31, 7, new Date("2026-12-03T14:00:00Z")),
      ...Array.from({ length: 8 }, (_, i) => call(20 + i)),
      call(29, 8),
      call(30, 7, new Date("2027-01-01T12:00:00Z")),
      call(40, 7, now),
      call(41, 7, new Date("2026-12-03T13:00:00Z")),
    ],
    staff_call_participants: [
      participant(51, 31),
      ...Array.from({ length: 8 }, (_, i) => participant(70 + i, 20 + i)),
      participant(79, 29),
      participant(80, 30),
      participant(81, 40),
      participant(82, 41),
      participant(52, 31, 13),
      participant(99, 29, 13),
    ],
    agent_engagement_interactions: Array.from({ length: 8 }, (_, i) => ({
      id: i + 1,
      agentId: 12,
      channel: "call",
      summary: `Interaction ${i + 1}`,
      outcome: null,
      occurredAt: earlier,
      caseId: 100 + i,
      createdById: 7,
    })),
    academy_courses: [
      {
        id: 1,
        title: "Current learning",
        status: "published",
        summary: sentinel,
      },
      { id: 2, title: "Archived learning", status: "archived" },
    ],
    academy_enrollments: Array.from({ length: 7 }, (_, i) => ({
      id: i + 1,
      agentId: 12,
      courseId: 1,
      status: "assigned",
      enrolledAt: earlier,
    })).concat([
      {
        id: 99,
        agentId: 12,
        courseId: 2,
        status: "completed",
        enrolledAt: now,
      },
    ]),
    academy_modules: [
      { id: 11, courseId: 1, title: "Current module", sortOrder: 99 },
      { id: 21, courseId: 2, title: "Archived module", sortOrder: 1 },
    ],
    academy_lessons: [
      lesson(101, 11, "Current lesson"),
      lesson(102, 11, "Another current lesson"),
      lesson(201, 21, "Archived lesson"),
    ],
    academy_lesson_progress: [],
    academy_action_plans: [
      {
        id: 1,
        title: "Current action",
        status: "published",
        instructions: sentinel,
      },
      { id: 2, title: "Archived action", status: "archived" },
    ],
    academy_action_assignments: Array.from({ length: 7 }, (_, i) => ({
      id: i + 1,
      agentId: 12,
      planId: 1,
      status: "assigned",
      dueAt: now,
      createdAt: earlier,
      evidenceUrl: sentinel,
      reviewerFeedback: sentinel,
    })).concat([
      {
        id: 99,
        agentId: 12,
        planId: 2,
        status: "completed",
        dueAt: now,
        createdAt: now,
      },
    ]),
    bookings: Array.from({ length: 207 }, (_, i) => ({
      id: i + 1,
      agentId: 12,
      createdAt: earlier,
      departureDate: now,
      destination: "France",
      currentStage: "New Booking",
      topdogRef: i === 206 ? "TOP-EXACT" : null,
      ptsRef: `PTS-${i + 1}`,
      clientName: sentinel,
      clientEmail: sentinel,
      grossCost: sentinel,
      expectedCommission: sentinel,
      reimbursementDocUrl: sentinel,
    })),
    agent_emails: Array.from({ length: 7 }, (_, i) => ({
      id: i + 1,
      userId: 12,
      subject: `Subject ${i + 1}`,
      status: i === 6 ? "failed" : "sent",
      sentAt: earlier,
      bodyHtml: sentinel,
      toEmail: sentinel,
    })),
  };
  // Other agents' newer records must not displace this participant's bounded rows.
  for (const table of [
    "agent_engagement_interactions",
    "academy_enrollments",
    "academy_action_assignments",
    "bookings",
    "agent_emails",
  ]) {
    const row = {
      ...tables[table][0],
      id: 500,
      agentId: 13,
      userId: 13,
      createdAt: now,
      enrolledAt: now,
      sentAt: now,
      occurredAt: now,
    };
    tables[table].push(row);
  }
  tables.agent_emails.push({
    id: 600,
    userId: 12,
    status: "queued",
    subject: "Not a send result",
    sentAt: now,
  });
  afterRead = undefined;
  queries = [];
  db = fakeDb();
  mocks.database.mockResolvedValue(db);
});
afterEach(() => {
  expect(db.insert).not.toHaveBeenCalled();
  expect(db.update).not.toHaveBeenCalled();
  expect(db.delete).not.toHaveBeenCalled();
  expect(db.execute).not.toHaveBeenCalled();
  expect(db.transaction).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("participant briefing authorization using real requireStaffCallActor", () => {
  it.each([12, 14])(
    "denies ordinary agents and instructor-only users (%s)",
    async actorId => {
      await expect(read(actorId)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(
        queries.every(query =>
          ["users", "staff_role_assignments"].includes(query.table)
        )
      ).toBe(true);
    }
  );
  it("does not trust stale browser admin role", async () => {
    await expect(
      caller(12, "admin").participantBriefing(input)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each([
    [
      "inactive",
      (u: Row) => {
        u.isActive = false;
      },
    ],
    [
      "password reset",
      (u: Row) => {
        u.mustChangePassword = true;
      },
    ],
    [
      "paused portal",
      (u: Row) => {
        u.portalStatus = "paused";
      },
    ],
    [
      "archived",
      (u: Row) => {
        tables.agent_record_merges.push({ id: 4, sourceUserId: u.id });
      },
    ],
    [
      "business staff",
      (u: Row) => {
        tables.business_staff_memberships.push({ id: 4, staffUserId: u.id });
      },
    ],
    [
      "CRM paused",
      (u: Row) => {
        tables.agent_crm_profiles.push({
          ...profile(u.id),
          agentStatus: "paused",
        });
      },
    ],
  ] as const)("denies a fresh %s engagement actor", async (_label, change) => {
    change(findUser(7));
    await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("denies another engagement host", async () => {
    await expect(read(8)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("requires the exact participant and call pair, not a caller-selected agent", async () => {
    await expect(
      read(7, { callId: 29, participantId: 51 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      queries.some(
        query =>
          query.table === "staff_calls" &&
          query.params.includes(29) &&
          query.params.includes(51)
      )
    ).toBe(true);
  });
  it("derives the target from the exact selected group participant", async () => {
    const result = await read(9, { callId: 31, participantId: 52 });
    expect(result.agentId).toBe(13);
    expect(result.previousCalls.map(row => row.id)).toEqual([29]);
    expect(result.bookings?.total).toBe(1);
  });
  it.each(["role", "active", "portal", "merged", "business", "CRM"])(
    "requires current eligible engagement target: %s",
    async scenario => {
      if (scenario === "role") findUser(12).role = "admin";
      if (scenario === "active") findUser(12).isActive = false;
      if (scenario === "portal") findUser(12).portalStatus = "paused";
      if (scenario === "merged")
        tables.agent_record_merges.push({ id: 1, sourceUserId: 12 });
      if (scenario === "business")
        tables.business_staff_memberships.push({ id: 1, staffUserId: 12 });
      if (scenario === "CRM")
        tables.agent_crm_profiles[0].agentStatus = "paused";
      await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  );
  it.each([9, 10])(
    "allows fresh administrator %s across hosts and historical target scopes",
    async actorId => {
      findUser(12).isActive = false;
      tables.agent_record_merges.push({ id: 1, sourceUserId: 12 });
      const result = await read(actorId);
      expect(result.access).toBe("admin");
      expect(result.previousCalls.map(row => row.id)).toEqual([
        29, 27, 26, 25, 24,
      ]);
      expect(result.agent.uniqueAgentId).toBe("JLT-0042");
      expect(result.agent.businessName).toBe("Agent business");
      expect(result.membership).toMatchObject({
        value: "first_class",
        source: "crm",
        trainingStage: "Accredited",
        dateJoined: new Date("2020-02-03T00:00:00Z"),
      });
      expect(result.bookings?.total).toBe(207);
      expect(result.bookings?.recent.map(row => row.id)).toEqual([
        207, 206, 205, 204, 203,
      ]);
      expect(result.bookings?.recent[0].reference).toBe("TOP-EXACT");
      expect(result.bookings?.recent[1].reference).toBe("PTS-206");
      expect(result.communications.emails?.map(row => row.id)).toEqual([
        7, 6, 5, 4, 3,
      ]);
      expect(result.communications.emails?.[0].status).toBe("failed");
      expect(JSON.stringify(result)).not.toContain(sentinel);
    }
  );
});

describe("read-only bounded scopes and allowlisted DTO", () => {
  it("returns restricted explicit nulls, own-host history and exact bounded permitted summaries", async () => {
    tables.staff_calls.find(row => row.id === 27)!.status = "needs_recovery";
    const result = await read();
    expect(Object.keys(result).sort()).toEqual(
      [
        "actorId",
        "callId",
        "participantId",
        "agentId",
        "access",
        "agent",
        "membership",
        "previousCalls",
        "bookings",
        "communications",
        "academy",
      ].sort()
    );
    expect(result.agent).toEqual({
      name: "Person 12",
      lastSignedIn: earlier,
      uniqueAgentId: null,
      businessName: null,
    });
    expect(result.access).toBe("engagement");
    expect(result.membership).toBeNull();
    expect(result.bookings).toBeNull();
    expect(result.communications.emails).toBeNull();
    expect(result.previousCalls.map(row => row.id)).toEqual([
      27, 26, 25, 24, 23,
    ]);
    expect(result.previousCalls[0]).toEqual({
      id: 27,
      startAt: earlier,
      reasonKey: "business_review",
      status: "needs_recovery",
      attendance: "awaiting",
      outcome: "follow_up_required",
      privateNotes: "Person 12 only for call 27",
      hostName: "Person 7",
    });
    expect(result.communications.engagement.map(row => row.id)).toEqual([
      8, 7, 6, 5, 4,
    ]);
    expect(result.academy.enrollments.map(row => row.id)).toEqual([
      7, 6, 5, 4, 3,
    ]);
    expect(result.academy.lastCompletedLesson).toBeNull();
    expect(result.academy.actions.map(row => row.id)).toEqual([7, 6, 5, 4, 3]);
    expect(
      queries.some(query =>
        ["bookings", "agent_emails", "agent_teams"].includes(query.table)
      )
    ).toBe(false);
    // Authorization may join only the lifecycle fields, never the CRM briefing projection.
    expect(
      queries.some(query => query.columns.includes("membershipTier"))
    ).toBe(false);
    expect(JSON.stringify(result)).not.toContain(sentinel);
  });
  it("uses exact SQL agent predicates, deterministic bounds and SQL COUNT instead of a capped list", async () => {
    await read(9);
    const history = queries.find(query =>
      query.columns.includes("privateNotes")
    )!;
    expect(history.sql).toContain("`staff_calls`.`id` <> ?");
    expect(history.sql).toContain("`staff_calls`.`startAt` < ?");
    expect(history.params).toContain(31);
    expect(history.joinSql).toContain(
      "`staff_call_participants`.`agentId` = ?"
    );
    expect(history.joinParams).toContain(12);
    expect(history.order).toBe(
      "`staff_calls`.`startAt` desc, `staff_calls`.`id` desc"
    );
    expect(history.limit).toBe(5);
    expect(history.sql).not.toContain("hostUserId");
    const countQuery = queries.find(
      query => query.table === "bookings" && query.columns.includes("total")
    )!;
    expect(countQuery.limit).toBeUndefined();
    for (const table of [
      "bookings",
      "agent_emails",
      "agent_engagement_interactions",
      "academy_enrollments",
      "academy_action_assignments",
    ]) {
      const rows = queries.filter(query => query.table === table);
      for (const query of rows) {
        expect(query.sql).toContain(
          `\`${table}\`.\`${table === "agent_emails" ? "userId" : "agentId"}\` = ?`
        );
        expect(query.params).toContain(12);
        if (!query.columns.includes("total")) {
          expect(query.limit).toBe(5);
          expect(query.order).toContain("desc");
          expect(query.order).toContain(`\`${table}\`.\`id\` desc`);
        }
      }
    }
    expect(
      queries.find(query => query.table === "academy_action_assignments")?.sql
    ).toContain("`academy_action_plans`.`status` <> ?");
    expect(
      queries.find(query => query.table === "academy_enrollments")?.sql
    ).toContain("`academy_courses`.`status` <> ?");
    const allowedTables = new Set([
      "users",
      "staff_role_assignments",
      "staff_calls",
      "agent_engagement_interactions",
      "academy_enrollments",
      "academy_lesson_progress",
      "academy_action_assignments",
      "agent_teams",
      "bookings",
      "agent_emails",
    ]);
    expect(queries.every(query => allowedTables.has(query.table))).toBe(true);
    const forbiddenColumns = [
      "bodyHtml",
      "toEmail",
      "clientName",
      "clientEmail",
      "bankAccountNumber",
      "grossCost",
      "expectedCommission",
      "evidenceUrl",
      "completionNote",
      "instructions",
      "meetingUrl",
      "providerBookingUid",
      "sharedSummary",
      "email",
      "adminNotes",
      "contentHtml",
      "videoUrl",
      "videoTranscript",
      "attachmentUrl",
      "attachmentKey",
      "assessmentTemplateKey",
      "assessmentTemplateName",
      "answers",
      "answerOptions",
      "correctAnswerIndex",
    ];
    expect(
      queries
        .flatMap(query => query.columns)
        .filter(column => forbiddenColumns.includes(column))
    ).toEqual([]);
  });
  it("adds the exact own-host predicate to restricted previous calls", async () => {
    await read();
    const query = queries.find(row => row.columns.includes("privateNotes"))!;
    expect(query.sql).toContain("`staff_calls`.`hostUserId` = ?");
    expect(query.params).toContain(7);
  });
  it("returns no synthetic history when there is no earlier call", async () => {
    tables.staff_calls = [tables.staff_calls[0]];
    expect((await read()).previousCalls).toEqual([]);
  });
});

describe("last truly completed Academy lesson", () => {
  it.each([null, undefined, earlier])(
    "executes SQL IS NOT NULL for completion value %s",
    completedAt => {
      expect(
        predicateMatches(
          { academy_lesson_progress: { completedAt } },
          isNotNull(academyLessonProgress.completedAt)
        )
      ).toBe(completedAt != null);
    }
  );

  it.each([
    "empty",
    "started",
    "viewed",
    "acknowledged",
    "course-completed",
    "waived",
  ])(
    "returns required null for %s without a lesson completion",
    async scenario => {
      if (scenario !== "empty") {
        tables.academy_lesson_progress = [
          {
            id: 1,
            enrollmentId: 7,
            lessonId: 101,
            completedAt: null,
            startedAt: earlier,
            lastViewedAt: scenario === "viewed" ? now : null,
            acknowledgedAt: scenario === "acknowledged" ? now : null,
            updatedAt: now,
          },
        ];
      }
      if (scenario === "course-completed" || scenario === "waived") {
        Object.assign(tables.academy_enrollments.find(row => row.id === 7)!, {
          status: scenario === "waived" ? "waived" : "completed",
          completedAt: now,
        });
      }
      const result = await read();
      expect(result.academy).toHaveProperty("lastCompletedLesson", null);
    }
  );

  it.each([7, 9])(
    "returns exact completed title metadata to permitted actor %s without widening other scopes",
    async actorId => {
      tables.academy_lesson_progress = [progress(1, 7, 101)];
      const result = await read(actorId);
      expect(result.academy.lastCompletedLesson).toEqual(completedLesson());
      expect(result.academy.enrollments.map(row => row.id)).toEqual([
        7, 6, 5, 4, 3,
      ]);
      expect(result.academy.actions.map(row => row.id)).toEqual([
        7, 6, 5, 4, 3,
      ]);
      expect(result.bookings === null).toBe(actorId === 7);
      expect(result.communications.emails === null).toBe(actorId === 7);
      expect(result.membership === null).toBe(actorId === 7);
    }
  );

  it("uses latest completion timestamp across courses, not curriculum order, progress ID or recent activity", async () => {
    tables.academy_courses.push({
      id: 3,
      title: "Other course",
      status: "published",
    });
    tables.academy_modules.push({
      id: 31,
      courseId: 3,
      title: "Earlier module",
      sortOrder: 0,
    });
    tables.academy_lessons.push({
      ...lesson(301, 31, "Latest completion"),
      sortOrder: 0,
      updatedAt: earlier,
    });
    tables.academy_enrollments.push({
      id: 300,
      agentId: 12,
      courseId: 3,
      status: "in_progress",
      enrolledAt: earlier,
    });
    tables.academy_lesson_progress = [
      progress(900, 7, 101),
      {
        ...progress(1, 300, 301, new Date("2026-11-15T12:00:00Z")),
        lastViewedAt: earlier,
        updatedAt: earlier,
      },
      progress(999, 7, 102, null),
    ];
    expect((await read()).academy.lastCompletedLesson).toEqual(
      completedLesson(
        301,
        "Latest completion",
        "Earlier module",
        "Other course",
        new Date("2026-11-15T12:00:00Z")
      )
    );
  });

  it("breaks equal completion timestamps by descending progress ID, not lesson ID or input order", async () => {
    tables.academy_lesson_progress = [progress(7, 7, 102), progress(9, 7, 101)];
    expect((await read()).academy.lastCompletedLesson).toEqual(
      completedLesson()
    );
  });

  it("finds a completion in an enrollment older than the five displayed enrollments", async () => {
    tables.academy_lesson_progress = [progress(1, 1, 101)];
    const result = await read();
    expect(result.academy.enrollments.map(row => row.id)).toEqual([
      7, 6, 5, 4, 3,
    ]);
    expect(result.academy.enrollments.some(row => row.id === 1)).toBe(false);
    expect(result.academy.lastCompletedLesson).toEqual(completedLesson());
  });

  it("excludes another agent's newer completion and follows the exact selected group participant", async () => {
    tables.academy_lesson_progress = [
      progress(1, 7, 101),
      progress(500, 500, 102, now),
    ];
    expect((await read()).academy.lastCompletedLesson).toEqual(
      completedLesson()
    );
    expect(
      (await read(9, { callId: 31, participantId: 52 })).academy
        .lastCompletedLesson
    ).toEqual(
      completedLesson(
        102,
        "Another current lesson",
        "Current module",
        "Current learning",
        now
      )
    );
  });

  it("rejects a newer malformed enrollment-to-lesson cross-course binding", async () => {
    tables.academy_lesson_progress = [
      progress(1, 7, 101),
      progress(999, 7, 201, now),
    ];
    expect((await read()).academy.lastCompletedLesson).toEqual(
      completedLesson()
    );
  });

  it.each(["enrollment", "lesson", "module", "course"])(
    "excludes orphaned completion with missing %s metadata",
    async missing => {
      tables.academy_lesson_progress = [
        progress(1, 7, 101),
        progress(999, 99, 201, now),
      ];
      if (missing === "enrollment")
        tables.academy_enrollments = tables.academy_enrollments.filter(
          row => row.id !== 99
        );
      if (missing === "lesson")
        tables.academy_lessons = tables.academy_lessons.filter(
          row => row.id !== 201
        );
      if (missing === "module")
        tables.academy_modules = tables.academy_modules.filter(
          row => row.id !== 21
        );
      if (missing === "course")
        tables.academy_courses = tables.academy_courses.filter(
          row => row.id !== 2
        );
      expect((await read()).academy.lastCompletedLesson).toEqual(
        completedLesson()
      );
    }
  );

  it.each(["course", "lesson", "both"])(
    "retains historical completion when %s was subsequently archived",
    async archived => {
      if (archived === "lesson")
        tables.academy_courses.find(row => row.id === 2)!.status = "published";
      if (archived !== "course")
        tables.academy_lessons.find(row => row.id === 201)!.archivedAt = now;
      tables.academy_lesson_progress = [
        progress(1, 7, 101),
        progress(9, 99, 201, now),
      ];
      const result = await read();
      expect(result.academy.lastCompletedLesson).toEqual(
        completedLesson(
          201,
          "Archived lesson",
          "Archived module",
          "Archived learning",
          now
        )
      );
      if (archived !== "lesson")
        expect(result.academy.enrollments.some(row => row.id === 99)).toBe(
          false
        );
      expect(JSON.stringify(result)).not.toContain(sentinel);
    }
  );

  it("selects exactly five safe fields with all relational bindings, an actual completion predicate and deterministic LIMIT 1", async () => {
    tables.academy_lesson_progress = [progress(1, 7, 101), progress(2, 7, 102)];
    const result = await read(9);
    expect(Object.keys(result.academy).sort()).toEqual([
      "actions",
      "enrollments",
      "lastCompletedLesson",
    ]);
    expect(result.academy.lastCompletedLesson).toEqual(
      completedLesson(102, "Another current lesson")
    );
    const learning = queries.filter(
      query => query.table === "academy_lesson_progress"
    );
    expect(learning).toHaveLength(1);
    expect(learning[0].columns).toEqual([
      "lessonId",
      "lessonTitle",
      "moduleTitle",
      "courseTitle",
      "completedAt",
    ]);
    expect(learning[0].sql).toBe(
      "(`academy_enrollments`.`agentId` = ? and `academy_lesson_progress`.`completedAt` is not null)"
    );
    expect(learning[0].params).toEqual([12]);
    expect(learning[0].joinSql).toBe(
      "`academy_lesson_progress`.`enrollmentId` = `academy_enrollments`.`id` `academy_lesson_progress`.`lessonId` = `academy_lessons`.`id` (`academy_lessons`.`moduleId` = `academy_modules`.`id` and `academy_modules`.`courseId` = `academy_enrollments`.`courseId`) `academy_courses`.`id` = `academy_enrollments`.`courseId`"
    );
    expect(learning[0].joinParams).toEqual([]);
    expect(learning[0].order).toBe(
      "`academy_lesson_progress`.`completedAt` desc, `academy_lesson_progress`.`id` desc"
    );
    expect(learning[0].limit).toBe(1);
    expect(JSON.stringify(result)).not.toContain(sentinel);
  });

  it.each([
    "actor",
    "grant",
    "host",
    "participant",
    "participant-agent",
    "target",
    "admin-downgrade",
  ])(
    "denies final %s revocation immediately after the learning read",
    async scenario => {
      const actorId = scenario === "admin-downgrade" ? 9 : 7;
      tables.academy_lesson_progress = [progress(1, 7, 101)];
      afterRead = query => {
        if (query.table !== "academy_lesson_progress") return;
        afterRead = undefined;
        if (scenario === "actor") findUser(7).isActive = false;
        if (scenario === "grant") tables.staff_role_assignments = [];
        if (scenario === "host")
          tables.staff_calls.find(row => row.id === 31)!.hostUserId = 8;
        if (scenario === "participant")
          tables.staff_call_participants =
            tables.staff_call_participants.filter(row => row.id !== 51);
        if (scenario === "participant-agent")
          tables.staff_call_participants.find(row => row.id === 51)!.agentId =
            13;
        if (scenario === "target") findUser(12).isActive = false;
        if (scenario === "admin-downgrade") {
          findUser(9).role = "agent";
          tables.staff_role_assignments.push({
            id: 9,
            userId: 9,
            staffRole: "agent_engagement",
            isActive: true,
          });
          tables.staff_calls.find(row => row.id === 31)!.hostUserId = 9;
        }
      };
      await expect(read(actorId)).rejects.toMatchObject({
        code: scenario === "participant" ? "NOT_FOUND" : "FORBIDDEN",
      });
      expect(
        queries.some(query => query.table === "academy_lesson_progress")
      ).toBe(true);
    }
  );
});

describe("fresh final authority and exact call binding", () => {
  it.each([
    "actor",
    "grant",
    "host",
    "participant",
    "participant-agent",
    "target",
    "admin-downgrade",
  ])("blocks final %s revocation after content reads", async scenario => {
    const actorId = scenario === "admin-downgrade" ? 9 : 7;
    afterRead = query => {
      if (
        query.table !==
        (actorId === 9 ? "agent_emails" : "academy_action_assignments")
      )
        return;
      afterRead = undefined;
      if (scenario === "actor") findUser(7).isActive = false;
      if (scenario === "grant") tables.staff_role_assignments = [];
      if (scenario === "host")
        tables.staff_calls.find(row => row.id === 31)!.hostUserId = 8;
      if (scenario === "participant")
        tables.staff_call_participants = tables.staff_call_participants.filter(
          row => row.id !== 51
        );
      if (scenario === "participant-agent")
        tables.staff_call_participants.find(row => row.id === 51)!.agentId = 13;
      if (scenario === "target") findUser(12).isActive = false;
      if (scenario === "admin-downgrade") {
        findUser(9).role = "agent";
        tables.staff_role_assignments.push({
          id: 9,
          userId: 9,
          staffRole: "agent_engagement",
          isActive: true,
        });
        tables.staff_calls.find(row => row.id === 31)!.hostUserId = 9;
      }
    };
    await expect(read(actorId)).rejects.toMatchObject({
      code: scenario === "participant" ? "NOT_FOUND" : "FORBIDDEN",
    });
  });
  it("denies changed host even to an administrator with otherwise valid authority", async () => {
    afterRead = query => {
      if (query.table === "agent_emails") {
        afterRead = undefined;
        tables.staff_calls.find(row => row.id === 31)!.hostUserId = 8;
      }
    };
    await expect(read(9)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("denies admin downgrade even when the same host keeps an engagement grant", async () => {
    tables.staff_calls.find(row => row.id === 31)!.hostUserId = 9;
    tables.staff_role_assignments.push({
      id: 9,
      userId: 9,
      staffRole: "agent_engagement",
      isActive: true,
    });
    afterRead = query => {
      if (query.table === "agent_emails") {
        afterRead = undefined;
        findUser(9).role = "agent";
      }
    };
    await expect(read(9)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("authoritative current saved CRM membership", () => {
  it.each([
    ["First Class", 4, "first_class", "First Class", "crm"],
    ["Business Class", 5, "business_class", "Business Class", "crm"],
    ["Custom legacy tier", 4, "unknown", "Custom legacy tier", "crm"],
    ["unknown", 4, "unknown", "unknown", "crm"],
    ["  ", 4, "business_class", "Business Class", "team"],
    [null, 5, "first_class_duo", "First Class Duo", "team"],
    [null, 999, "unset", "Not set", "crm"],
    [null, null, "unset", "Not set", "crm"],
  ])(
    "resolves saved %s with linked team %s without inferring history",
    async (saved, teamId, value, label, source) => {
      Object.assign(tables.agent_crm_profiles[0], {
        membershipTier: saved,
        teamId,
      });
      const result = await read(9);
      expect(result.membership).toMatchObject({
        value,
        label,
        source,
        status: "active",
      });
      const teamQueries = queries.filter(
        query => query.table === "agent_teams"
      );
      if (source === "team" || (teamId === 999 && !saved)) {
        expect(teamQueries).toHaveLength(1);
        expect(teamQueries[0].params).toEqual([teamId]);
        expect(teamQueries[0].limit).toBe(1);
      } else expect(teamQueries).toEqual([]);
    }
  );
  it("does not use a previously linked or unrelated team when the current profile link is cleared", async () => {
    Object.assign(tables.agent_crm_profiles[0], {
      membershipTier: null,
      teamId: null,
    });
    expect((await read(9)).membership?.value).toBe("unset");
    expect(queries.filter(query => query.table === "agent_teams")).toEqual([]);
  });
  it("handles missing profile without inferring from teams, enrollment or booking history", async () => {
    tables.agent_crm_profiles = [];
    findUser(12).portalStatus = "onboarding";
    expect((await read(9)).membership).toEqual({
      value: "unset",
      label: "Not set",
      source: "crm",
      status: "active",
      trainingStage: null,
      dateJoined: null,
    });
  });
  it("uses current CRM status ahead of portal status and safely handles a non-date joined string", async () => {
    Object.assign(tables.agent_crm_profiles[0], {
      agentStatus: "In Notice",
      dateJoined: "not a date",
    });
    expect((await read(9)).membership).toMatchObject({
      status: "in_notice",
      dateJoined: null,
    });
  });
});

describe("staffCalls.participantBriefing actual router", () => {
  it("is a protected query, never an appointment mutation", () => {
    expect(staffCallsRouter._def.procedures.participantBriefing._def.type).toBe(
      "query"
    );
  });
  it("denies anonymous calls before database reads", async () => {
    await expect(caller(null).participantBriefing(input)).rejects.toMatchObject(
      { code: "UNAUTHORIZED" }
    );
    expect(mocks.database).not.toHaveBeenCalled();
  });
  it.each([
    { callId: 0, participantId: 51 },
    { callId: 31, participantId: -1 },
    { callId: 31.5, participantId: 51 },
    { callId: 31, participantId: Number.MAX_SAFE_INTEGER + 1 },
    { callId: "31", participantId: 51 },
    { callId: 31 },
    { ...input, agentId: 13 },
    { ...input, role: "admin" },
    { ...input, sections: ["bookings"] },
  ])("rejects invalid IDs or arbitrary browser scope %#", async raw => {
    expect(staffCallParticipantBriefingInput.safeParse(raw).success).toBe(
      false
    );
    await expect(
      caller().participantBriefing(raw as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.database).not.toHaveBeenCalled();
  });
  it("uses the default reader and server-derived identity", async () => {
    const result = await caller().participantBriefing(input);
    expect(result).toMatchObject({
      actorId: 7,
      callId: 31,
      participantId: 51,
      agentId: 12,
      access: "engagement",
    });
    expect(mocks.database).toHaveBeenCalledTimes(1);
  });
  it("sanitizes database errors using the existing private-operation envelope", async () => {
    mocks.database.mockRejectedValueOnce(new Error(sentinel));
    const error = await caller()
      .participantBriefing(input)
      .catch(error => error);
    expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(error.message).not.toContain(sentinel);
  });
  it("fails closed when storage is unavailable", async () => {
    await expect(
      createStaffCallBriefing({ database: () => null })(7, input)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});
