import { describe, it, expect, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { readFileSync } from "node:fs";
import {
  buildHqPeopleDirectory,
  buildHqPeopleMembership,
  buildHqPeopleMovements,
  buildHqPeopleNewMembers,
  buildHqPeopleLearning,
  hqPeopleJoinDate,
  hqPeoplePeriod,
  readHqPortalPeople,
  HQ_PEOPLE_LIMITS,
  hqPortalPeopleInput,
  type HqPeopleDirectoryRow,
  type HqPeopleEnrolmentRow,
  type HqPeopleProgressRow,
} from "./management-hq-portal-people";
const now = new Date("2026-12-04T16:00:00.000Z");
const input = { year: 2026, month: 12 };
const period = hqPeoplePeriod(input, now);
const directoryRow = (
  userId = 1,
  patch: Partial<HqPeopleDirectoryRow> = {}
): HqPeopleDirectoryRow => ({
  userId,
  name: `Person ${userId}`,
  uniqueAgentId: `JLT-${userId}`,
  membershipTier: "Business Class",
  agentStatus: "active",
  portalStatus: "active",
  dateJoined: "2026-12-01",
  teamId: null,
  linkedTeamId: null,
  teamTier: null,
  ...patch,
});
const directory = (rows = [directoryRow()]) => buildHqPeopleDirectory(rows);
const enrolment = (
  id = 1,
  patch: Partial<HqPeopleEnrolmentRow> = {}
): HqPeopleEnrolmentRow => ({
  id,
  agentId: 1,
  courseId: id,
  title: `Course ${id}`,
  courseStatus: "published",
  status: "in_progress",
  enrolledAt: "2026-10-01T12:00:00Z",
  startedAt: null,
  completedAt: null,
  ...patch,
});
const progress = (
  id = 1,
  patch: Partial<HqPeopleProgressRow> = {}
): HqPeopleProgressRow => ({
  id,
  enrollmentId: 1,
  lessonId: id,
  title: `Lesson ${id}`,
  startedAt: null,
  lastViewedAt: null,
  lastActivityAt: null,
  completedAt: null,
  ...patch,
});
const status = (
  id: number,
  toStatus: string,
  userId = 1,
  createdAt: string | null = "2026-12-02T00:00:00Z"
) => ({ id, userId, fromStatus: "active", toStatus, createdAt });
/** Exercise actual service projections/builders with a Drizzle-shaped, non-network test double. */
function dbWith(results: Array<unknown[] | Error>) {
  let n = 0;
  const calls: Array<{
    selected: Record<string, unknown>;
    limit?: number;
    where?: string;
  }> = [];
  const db = {
    select: vi.fn((selected: Record<string, unknown>) => {
      const result = results[n++];
      const call = { selected } as (typeof calls)[number];
      calls.push(call);
      const q: any = {
        from: () => q,
        innerJoin: () => q,
        leftJoin: () => q,
        orderBy: () => q,
        where: (where: any) => {
          call.where = new MySqlDialect().sqlToQuery(where).sql;
          return q;
        },
        limit: (limit: number) => {
          call.limit = limit;
          return q;
        },
        then: (resolve: any, reject: any) =>
          (result instanceof Error
            ? Promise.reject(result)
            : result === undefined
              ? Promise.reject(new Error("unexpected query"))
              : Promise.resolve(result)
          ).then(resolve, reject),
      };
      return q;
    }),
  };
  return { db, calls };
}
const opts = (db: any, guard = vi.fn(async () => undefined)) => ({
  db,
  guard,
  now: () => now,
});

describe("Portal people period and dates", () => {
  it("validates a strict bounded input", () => {
    expect(hqPortalPeopleInput.parse({ year: 2026 })).toEqual({ year: 2026 });
    for (const value of [
      { year: 1999 },
      { year: 2026, month: 13 },
      { year: 2026, email: "secret" },
      { year: 2026, mode: "day" },
    ])
      expect(() => hqPortalPeopleInput.parse(value)).toThrow();
  });
  it("uses London date boundaries, timestamp cutoff and no fabricated prior comparison", () => {
    expect(period).toMatchObject({
      rangeStart: "2026-12-01",
      rangeEnd: "2026-12-05",
      partial: true,
      cutoffAt: now.toISOString(),
      timezone: "Europe/London",
    });
    const past = hqPeoplePeriod({ year: 2026, month: 6 }, now);
    expect(past).toMatchObject({
      rangeStart: "2026-06-01",
      rangeEnd: "2026-07-01",
      cutoffAt: "2026-06-30T23:00:00.000Z",
      partial: false,
    });
    expect(hqPeoplePeriod({ year: 2026, month: 10 }, now).cutoffAt).toBe(
      "2026-11-01T00:00:00.000Z"
    );
    expect(hqPeoplePeriod({ year: 2026 }, now).rangeStart).toBe("2026-01-01");
  });
  it("week is the current London Monday week only, with partial cutoff", () => {
    expect(hqPeoplePeriod({ year: 2026, mode: "week" }, now)).toMatchObject({
      rangeStart: "2026-11-30",
      rangeEnd: "2026-12-05",
      cutoffAt: now.toISOString(),
    });
    expect(() => hqPeoplePeriod({ year: 2025, mode: "week" }, now)).toThrow();
    expect(() =>
      hqPeoplePeriod({ year: 2026, month: 11, mode: "week" }, now)
    ).toThrow();
  });
  it("only accepts genuine explicit ISO join dates, not missing, locale or impossible dates", () => {
    expect(hqPeopleJoinDate("2024-02-29")).toBe("2024-02-29");
    for (const value of [
      null,
      undefined,
      "",
      "2026-02-29",
      "2026-02-30",
      "04/12/2026",
      "2026-12-01T12:00:00Z",
      "2026-13-01",
    ])
      expect(hqPeopleJoinDate(value)).toBeNull();
  });
});

describe("current person membership and date-recorded movements", () => {
  it("deduplicates the person join projection without inventing an Orbit ID", () => {
    const p = directory([directoryRow(), directoryRow(), directoryRow(2)]);
    expect(buildHqPeopleMembership(p).totalPersons).toBe(2);
    expect(buildHqPeopleNewMembers(p, period).total).toBe(2);
    expect(buildHqPeopleNewMembers(p, period).rows[0]).toMatchObject({
      userId: 1,
      uniqueAgentId: "JLT-1",
      href: "/crm/agents?agent=1",
      name: "Person 1",
    });
    expect(() =>
      directory([directoryRow(), directoryRow(1, { name: "conflict" })])
    ).toThrow();
    expect(() =>
      directory([directoryRow(), directoryRow(2, { uniqueAgentId: "JLT-1" })])
    ).toThrow();
  });
  it("reuses current CRM authority and separates person tiers from linked groups", () => {
    const p = directory([
      directoryRow(1, {
        membershipTier: "First Class",
        teamId: 4,
        linkedTeamId: 4,
        teamTier: "Business Duo",
      }),
      directoryRow(2, {
        membershipTier: " ",
        teamId: 4,
        linkedTeamId: 4,
        teamTier: "Business Duo",
        agentStatus: "in_notice",
      }),
      directoryRow(3, { agentStatus: "cancelled" }),
      directoryRow(4, { agentStatus: "paused" }),
      directoryRow(5, {
        membershipTier: "mystery",
        teamId: 8,
        linkedTeamId: 8,
        teamTier: "First Class Trio",
      }),
      directoryRow(6, { membershipTier: null, teamId: 9 }),
    ]);
    const m = buildHqPeopleMembership(p);
    expect(m).toMatchObject({
      totalPersons: 6,
      linkedGroups: 2,
      ungroupedPersons: 1,
      missingLinkedGroups: 1,
    });
    expect(m.tiers.reduce((n, t) => n + t.count, 0)).toBe(5);
    expect(p[0]).toMatchObject({ tier: "First Class", tierSource: "crm" });
    expect(p[1]).toMatchObject({ tier: "Business Duo", tierSource: "team" });
    expect(p[4]).toMatchObject({ tier: "mystery", tierSource: "crm" });
    expect(p[5]).toMatchObject({ tier: null, tierSource: "unknown" });
    expect(m.groupsByTier).toContainEqual({ tier: "Business Duo", count: 1 });
  });
  it("counts valid distinct joins and separate notice/cancel event throughput, never churn", () => {
    const p = directory([
      directoryRow(),
      directoryRow(2, { dateJoined: null }),
      directoryRow(3, { dateJoined: "2026-11-30" }),
      directoryRow(4, { dateJoined: "2026-12-05" }),
    ]);
    const notice = status(1, "in_notice");
    const result = buildHqPeopleMovements(
      p,
      [
        notice,
        notice,
        status(2, "cancelled"),
        status(3, "cancelled"),
        status(4, "active", 2),
        status(5, "in_notice", 2, "2026-11-30T23:59:59Z"),
        status(6, "cancelled", 2, now.toISOString()),
        { ...status(7, "in_notice"), fromStatus: "in_notice" },
      ],
      period
    );
    expect(result).toMatchObject({
      joinedPersons: 1,
      missingOrInvalidJoinDate: 1,
      noticeEvents: 1,
      noticePersons: 1,
      cancellationEvents: 2,
      cancellationPersons: 1,
      comparison: null,
    });
    expect(result).not.toHaveProperty("churn");
    expect(result).not.toHaveProperty("retention");
  });
  it("never substitutes active transitions for joins or infers missing event dates", () => {
    const p = directory([directoryRow(1, { dateJoined: "not recorded" })]);
    const r = buildHqPeopleMovements(
      p,
      [status(1, "active"), status(2, "cancelled", 1, null)],
      period
    );
    expect(r.joinedPersons).toBe(0);
    expect(r.cancellationEvents).toBe(0);
    expect(r.missingOrInvalidJoinDate).toBe(1);
  });
  it("uses the London DST event boundary, excluding the instant before and cutoff", () => {
    const june = hqPeoplePeriod({ year: 2026, month: 6 }, now);
    const r = buildHqPeopleMovements(
      directory(),
      [
        status(1, "in_notice", 1, "2026-05-31T22:59:59Z"),
        status(2, "in_notice", 1, "2026-05-31T23:00:00Z"),
        status(3, "cancelled", 1, june.cutoffAt),
      ],
      june
    );
    expect(r.noticeEvents).toBe(1);
    expect(r.cancellationEvents).toBe(0);
  });
  it("caps previews at 20 while preserving full unique counts and deterministic order", () => {
    const p = directory(
      Array.from({ length: 23 }, (_, i) => directoryRow(i + 1))
    );
    const r = buildHqPeopleNewMembers(p, period);
    expect(r).toMatchObject({ total: 23, limit: 20, truncated: true });
    expect(r.rows).toHaveLength(20);
    expect(r.rows.map(p => p.userId)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1)
    );
  });
});

describe("named learning priorities from retained evidence", () => {
  it("counts enrolments/progress/assessment attempts and supplies latest titles/activity", () => {
    const r = buildHqPeopleLearning(
      directory(),
      [
        enrolment(),
        enrolment(2, {
          status: "completed",
          completedAt: "2026-10-15T00:00:00Z",
        }),
      ],
      [
        progress(1, {
          lastActivityAt: "2026-11-01T10:00:00Z",
          completedAt: "2026-11-01T11:00:00Z",
        }),
        progress(2, { enrollmentId: 2, completedAt: "2026-10-14T00:00:00Z" }),
      ],
      [
        {
          id: 1,
          enrollmentId: 1,
          status: "awaiting_marking",
          takenAt: "2026-11-05T09:00:00Z",
        },
        {
          id: 2,
          enrollmentId: 1,
          status: "feedback_pending",
          takenAt: "2026-11-06T09:00:00Z",
        },
      ],
      now
    );
    expect(r.enrolments).toEqual({
      total: 2,
      uniqueLearners: 1,
      assigned: 0,
      inProgress: 1,
      completed: 1,
      waived: 0,
    });
    expect(r.progress).toEqual({ records: 2, completedLessons: 2 });
    expect(r.assessments).toEqual({
      attempts: 2,
      awaitingMarkingAttempts: 1,
      feedbackPendingAttempts: 1,
    });
    expect(r.stalledLearners.total).toBe(1);
    expect(r.stalledLearners.rows[0]).toMatchObject({
      name: "Person 1",
      lastActivityAt: "2026-11-06T09:00:00.000Z",
      latestCompletedLesson: {
        id: 1,
        title: "Lesson 1",
        completedAt: "2026-11-01T11:00:00.000Z",
      },
      latestCompletedCourse: { id: 2, title: "Course 2" },
      completionEvidence: "recorded_may_include_migration_or_staff_credit",
      href: "/crm/agents?agent=1&tab=academy",
    });
  });
  it("does not infer a late enrolment is stalled from an old join date or pre-enrolment activity", () => {
    const p = directory([directoryRow(1, { dateJoined: "2020-01-01" })]);
    const r = buildHqPeopleLearning(
      p,
      [enrolment(1, { enrolledAt: "2026-12-02T00:00:00Z" })],
      [progress(1, { lastActivityAt: "2026-10-01T00:00:00Z" })],
      [],
      now
    );
    expect(r.stalledLearners.total).toBe(0);
  });
  it("uses enrolment age for no-activity stalls, not course completion or join date", () => {
    const r = buildHqPeopleLearning(
      directory(),
      [
        enrolment(1, {
          enrolledAt: "2026-11-01T00:00:00Z",
          status: "assigned",
        }),
      ],
      [],
      [],
      now
    );
    expect(r.stalledLearners.rows[0]).toMatchObject({
      lastActivityAt: null,
      inactiveDays: 33,
      latestCompletedCourse: null,
      latestCompletedLesson: null,
    });
  });
  it("skips missing/future enrolment dates, completed/waived or unpublished courses, inactive people", () => {
    for (const patch of [
      { enrolledAt: null },
      { enrolledAt: "2026-12-10T00:00:00Z" },
      { status: "completed" },
      { status: "waived" },
      { courseStatus: "archived" },
    ]) {
      expect(
        buildHqPeopleLearning(directory(), [enrolment(1, patch)], [], [], now)
          .stalledLearners.total
      ).toBe(0);
    }
    for (const status of ["paused", "cancelled", "suspended"])
      expect(
        buildHqPeopleLearning(
          directory([directoryRow(1, { agentStatus: status })]),
          [enrolment()],
          [],
          [],
          now
        ).stalledLearners.total
      ).toBe(0);
  });
  it("recent assessment activity clears a priority; future activity does not", () => {
    expect(
      buildHqPeopleLearning(
        directory(),
        [enrolment()],
        [],
        [
          {
            id: 1,
            enrollmentId: 1,
            status: "auto_graded",
            takenAt: "2026-12-03T00:00:00Z",
          },
        ],
        now
      ).stalledLearners.total
    ).toBe(0);
    expect(
      buildHqPeopleLearning(
        directory(),
        [enrolment()],
        [progress(1, { lastActivityAt: "2027-01-01T00:00:00Z" })],
        [],
        now
      ).stalledLearners.total
    ).toBe(1);
  });
  it("counts people once across courses and explicitly truncates the priority preview", () => {
    const p = directory(
      Array.from({ length: 25 }, (_, i) => directoryRow(i + 1))
    );
    const e = Array.from({ length: 25 }, (_, i) =>
      enrolment(i + 1, { agentId: i + 1 })
    );
    e.push(enrolment(26));
    const r = buildHqPeopleLearning(p, e, [], [], now);
    expect(r.enrolments.uniqueLearners).toBe(25);
    expect(r.stalledLearners).toMatchObject({
      total: 25,
      limit: 20,
      truncated: true,
    });
    expect(r.stalledLearners.rows).toHaveLength(20);
    expect(r.stalledLearners.rows[0].openEnrolments).toBe(2);
  });
  it("rejects duplicate enrollment/lesson evidence rather than inflating counts", () => {
    expect(() =>
      buildHqPeopleLearning(
        directory(),
        [enrolment(), enrolment()],
        [],
        [],
        now
      )
    ).toThrow();
    expect(() =>
      buildHqPeopleLearning(
        directory(),
        [enrolment()],
        [progress(), progress(2, { lessonId: 1 })],
        [],
        now
      )
    ).toThrow();
  });
});

describe("bounded real people service orchestration", () => {
  it("runs 5 bounded projection queries, exact builder counts and no N+1/private data", async () => {
    const { db, calls } = dbWith([
      [directoryRow()],
      [status(1, "in_notice"), status(2, "cancelled")],
      [enrolment()],
      [progress(1, { lastActivityAt: "2026-10-20T00:00:00Z" })],
      [],
    ]);
    const result = await readHqPortalPeople(input, opts(db));
    expect(result.membership.data?.totalPersons).toBe(1);
    expect(result.newMembers.data?.total).toBe(1);
    expect(result.movements.data).toMatchObject({
      joinedPersons: 1,
      noticeEvents: 1,
      cancellationEvents: 1,
    });
    expect(result.learning.data?.stalledLearners.total).toBe(1);
    expect(calls.map(c => c.limit)).toEqual([5001, 10001, 10001, 50001, 50001]);
    expect(
      calls.every(
        c =>
          c.where?.includes("agent_record_merges") &&
          c.where.includes("merged_into:%")
      )
    ).toBe(true);
    for (const c of calls)
      expect(Object.keys(c.selected).join(" ")).not.toMatch(
        /email|notes|answers|password|metadata|submission/i
      );
    expect(JSON.stringify(result)).not.toMatch(/email|password|answers/);
    expect(db.select).toHaveBeenCalledTimes(5);
  });
  it("returns source failures per section as null, never manufactured zeros or leaked errors", async () => {
    const { db } = dbWith([
      [directoryRow()],
      new Error("SQL private credentials"),
      [enrolment()],
      new Error("provider secret"),
    ]);
    const r = await readHqPortalPeople(input, opts(db));
    expect(r.membership.status).toBe("available");
    expect(r.newMembers.data?.total).toBe(1);
    expect(r.movements).toEqual({
      status: "unavailable",
      data: null,
      reason: "SOURCE_UNAVAILABLE",
    });
    expect(r.learning).toEqual({
      status: "unavailable",
      data: null,
      reason: "SOURCE_UNAVAILABLE",
    });
    expect(JSON.stringify(r)).not.toMatch(/credentials|provider secret/);
    expect(db.select).toHaveBeenCalledTimes(4);
  });
  it("still returns movements and membership if learning fails", async () => {
    const { db } = dbWith([
      [directoryRow()],
      [],
      new Error("missing academy table"),
    ]);
    const r = await readHqPortalPeople(input, opts(db));
    expect(r.movements.data?.joinedPersons).toBe(1);
    expect(r.learning.data).toBeNull();
    expect(r.membership.status).toBe("available");
  });
  it("directory failure nulls dependent sections and stops all remaining source queries", async () => {
    const { db } = dbWith([new Error("DB unavailable")]);
    const r = await readHqPortalPeople(input, opts(db));
    for (const key of [
      "membership",
      "movements",
      "newMembers",
      "learning",
    ] as const)
      expect(r[key]).toEqual({
        status: "unavailable",
        data: null,
        reason: "SOURCE_UNAVAILABLE",
      });
    expect(db.select).toHaveBeenCalledOnce();
  });
  it("allows known empty datasets as zero with no pointless progress/assessment reads", async () => {
    const { db } = dbWith([[], [], []]);
    const r = await readHqPortalPeople(input, opts(db));
    expect(r.membership.data?.totalPersons).toBe(0);
    expect(r.learning.data?.enrolments.total).toBe(0);
    expect(r.learning.data?.stalledLearners.truncated).toBe(false);
    expect(db.select).toHaveBeenCalledTimes(3);
  });
  it("historical selection never back-projects current membership or named learning", async () => {
    const { db } = dbWith([[directoryRow()], [], [enrolment()], [], []]);
    const r = await readHqPortalPeople({ year: 2020, month: 1 }, opts(db));
    expect(r.membership.data?.totalPersons).toBe(1);
    expect(r.membership.data?.basis).toBe("current_crm_persons");
    expect(r.newMembers.data?.total).toBe(0);
    expect(r.learning.data?.stalledLearners.total).toBe(1);
    expect(r.learning.data?.basis).toBe("current_recorded_learning");
    expect(r.movements.data?.comparison).toBeNull();
  });
  it("future period has unavailable event/new-member sections but current stocks remain available", async () => {
    const { db } = dbWith([[directoryRow()], []]);
    const r = await readHqPortalPeople({ year: 2027, month: 1 }, opts(db));
    expect(r.newMembers.reason).toBe("PERIOD_NOT_STARTED");
    expect(r.movements.reason).toBe("PERIOD_NOT_STARTED");
    expect(r.membership.status).toBe("available");
    expect(r.learning.status).toBe("available");
    expect(db.select).toHaveBeenCalledTimes(2);
  });
  it("denies before any query", async () => {
    const { db } = dbWith([]),
      error = new Error("FORBIDDEN");
    await expect(
      readHqPortalPeople(
        input,
        opts(
          db,
          vi.fn(async () => {
            throw error;
          })
        )
      )
    ).rejects.toBe(error);
    expect(db.select).not.toHaveBeenCalled();
  });
  it("latches a transient authorization failure after source work and prevents later queries", async () => {
    const { db } = dbWith([[directoryRow()]]),
      error = new Error("REVOKED");
    let calls = 0;
    const guard = vi.fn(async () => {
      if (++calls === 3) throw error;
    });
    await expect(readHqPortalPeople(input, opts(db, guard))).rejects.toBe(
      error
    );
    expect(db.select).toHaveBeenCalledOnce();
  });
  it("does not downgrade final authorization loss into an unavailable section", async () => {
    const first = dbWith([[], [], []]);
    const guard = vi.fn(async () => undefined);
    await readHqPortalPeople(input, opts(first.db, guard));
    const count = guard.mock.calls.length;
    const error = new Error("FINAL_REVOKED"),
      second = dbWith([[], [], []]);
    let n = 0;
    await expect(
      readHqPortalPeople(
        input,
        opts(
          second.db,
          vi.fn(async () => {
            if (++n === count) throw error;
          })
        )
      )
    ).rejects.toBe(error);
  });
  it("returns ROW_LIMIT and no sampled exact counts when the directory cap is exceeded", async () => {
    const { db } = dbWith([
      Array.from({ length: HQ_PEOPLE_LIMITS.persons + 1 }, (_, i) =>
        directoryRow(i + 1)
      ),
    ]);
    const r = await readHqPortalPeople(input, opts(db));
    expect(r.membership.reason).toBe("ROW_LIMIT");
    expect(r.newMembers.data).toBeNull();
    expect(db.select).toHaveBeenCalledOnce();
  });
  it("events over cap fail only movements, not current membership or learning", async () => {
    const { db } = dbWith([
      [directoryRow()],
      Array.from({ length: HQ_PEOPLE_LIMITS.events + 1 }, (_, i) =>
        status(i + 1, "in_notice")
      ),
      [],
    ]);
    const r = await readHqPortalPeople(input, opts(db));
    expect(r.movements.reason).toBe("ROW_LIMIT");
    expect(r.membership.status).toBe("available");
    expect(r.learning.status).toBe("available");
  });
  it("progress over cap fails learning without pretending a partial full count", async () => {
    const { db } = dbWith([
      [directoryRow()],
      [],
      [enrolment()],
      Array.from({ length: HQ_PEOPLE_LIMITS.progress + 1 }, (_, i) =>
        progress(i + 1)
      ),
    ]);
    const r = await readHqPortalPeople(input, opts(db));
    expect(r.learning).toEqual({
      status: "unavailable",
      data: null,
      reason: "ROW_LIMIT",
    });
    expect(db.select).toHaveBeenCalledTimes(4);
  });
  it("handles the exact progress cap without engine argument overflow", () => {
    const p = Array.from({ length: HQ_PEOPLE_LIMITS.progress }, (_, i) =>
      progress(i + 1, {
        startedAt: "2026-10-01T00:00:00Z",
        lastViewedAt: "2026-10-02T00:00:00Z",
        lastActivityAt: "2026-10-03T00:00:00Z",
      })
    );
    const r = buildHqPeopleLearning(directory(), [enrolment()], p, [], now);
    expect(r.progress.records).toBe(50000);
    expect(r.stalledLearners.total).toBe(1);
    expect(r.stalledLearners.rows[0].lastActivityAt).toBe(
      "2026-10-03T00:00:00.000Z"
    );
  });
  it.each(["enrolments", "attempts"] as const)(
    "fails learning when %s exceed the cap",
    async kind => {
      const results: Array<unknown[] | Error> = [[directoryRow()], []];
      if (kind === "enrolments")
        results.push(
          Array.from({ length: HQ_PEOPLE_LIMITS.enrolments + 1 }, (_, i) =>
            enrolment(i + 1)
          )
        );
      else
        results.push(
          [enrolment()],
          [],
          Array.from({ length: HQ_PEOPLE_LIMITS.attempts + 1 }, (_, i) => ({
            id: i + 1,
            enrollmentId: 1,
            status: "awaiting_marking",
            takenAt: null,
          }))
        );
      const { db } = dbWith(results);
      const r = await readHqPortalPeople(input, opts(db));
      expect(r.learning).toEqual({
        status: "unavailable",
        data: null,
        reason: "ROW_LIMIT",
      });
      expect(r.membership.status).toBe("available");
    }
  );
  it("does not import workflow routers, global DB, network providers or write APIs", () => {
    const source = readFileSync(
      new URL("./management-hq-portal-people.ts", import.meta.url),
      "utf8"
    );
    expect(source).not.toMatch(
      /from ["']\.\/academy-router|from ["']\.\/db["']|getDb\(|\.insert\(|\.update\(|\.delete\(|fetch\(|axios|gocardless/
    );
  });
});
