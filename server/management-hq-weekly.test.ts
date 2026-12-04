import { beforeAll, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { readHqWeeklyScorecard } from "./management-hq-weekly";
import {
  hqWeeklyPeriods,
  hqWeeklyScorecardSchema,
} from "../shared/management-hq-weekly";
import { staffWorkLondonMidnight } from "../shared/staff-workload-periods";
import { STAFF_WORK_SOURCE_LIMIT } from "./staff-workload-report";

beforeAll(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(process.env[key], `${key} must be absent`).toBeUndefined();
});
const now = new Date("2026-12-04T12:00:00.000Z");
const dialect = new MySqlDialect();
// All source evidence is synthetic; no database, provider, credentials or network.
function fixtures() {
  const event = (
    id: number,
    domain: string,
    requestId: number,
    occurredAt: string,
    beforeStatus: string,
    afterStatus: string,
    extra = {}
  ) => ({
    id,
    domain,
    requestId,
    bookingId: null,
    eventType: "status_changed",
    beforeStatus,
    afterStatus,
    actorId: null,
    actorRole: "admin",
    actorName: null,
    occurredAt: new Date(occurredAt),
    recordedAt: new Date(occurredAt),
    eventKey: `synthetic:${id}`,
    ...extra,
  });
  return {
    amendments: [
      {
        id: 1,
        bookingId: 50,
        createdAt: new Date("2026-11-23T00:00:00Z"),
        status: "pending",
        pipelineStage: "To Do",
        isReimbursementDoc: false,
      },
      {
        id: 2,
        bookingId: null,
        createdAt: new Date("2026-11-16T00:00:00Z"),
        status: "actioned",
        pipelineStage: "Actioned",
        actionedAt: new Date("2026-11-17T10:00:00Z"),
      },
      {
        id: 3,
        bookingId: null,
        createdAt: null,
        status: "actioned",
        pipelineStage: "Actioned",
      },
      {
        id: 4,
        bookingId: null,
        createdAt: new Date("2026-11-25T12:00:00Z"),
        status: "pending",
        pipelineStage: "To Do",
        isReimbursementDoc: true,
      },
      {
        id: 5,
        bookingId: null,
        createdAt: new Date("2026-11-30T00:00:00Z"),
        status: "pending",
        pipelineStage: "To Do",
      },
    ],
    bookings: [{ id: 50, departureDate: new Date("2026-12-05T12:00:00Z") }],
    flight_requests: [
      {
        id: 1,
        bookingId: null,
        createdAt: new Date("2026-11-24T10:00:00Z"),
        status: "pending",
        requestType: "both",
        ticketingDeadline: new Date("2026-12-04T18:00:00Z"),
      },
      {
        id: 2,
        bookingId: null,
        createdAt: new Date("2026-11-16T10:00:00Z"),
        status: "completed",
        requestType: "ticketing",
      },
    ],
    reimbursement_items: [
      {
        id: 1,
        bookingId: null,
        createdAt: new Date("2026-11-24T10:00:00Z"),
        status: "paid",
        scheduledAt: new Date("2026-11-25T10:00:00Z"),
        paidAt: new Date("2026-11-26T10:00:00Z"),
      },
      {
        id: 2,
        bookingId: null,
        createdAt: new Date("2026-11-17T10:00:00Z"),
        status: "paid",
        paidAt: new Date("2026-11-25T10:00:00Z"),
      },
      {
        id: 3,
        bookingId: null,
        createdAt: null,
        status: "awaiting_agent",
        nextFollowUpAt: new Date("2026-12-01T10:00:00Z"),
      },
    ],
    staff_work_events: [
      event(1, "amendment", 1, "2026-11-24T10:00:00Z", "pending", "Actioned"),
      event(2, "amendment", 1, "2026-11-25T10:00:00Z", "Actioned", "To Do", {
        eventType: "reopened",
      }),
      event(3, "amendment", 1, "2026-11-26T10:00:00Z", "To Do", "Actioned"),
      event(4, "amendment", 1, "2026-11-26T10:00:00Z", "To Do", "Actioned", {
        eventKey: "synthetic:3",
      }),
      event(5, "flight", 1, "2026-11-24T10:00:00Z", "pending", "completed", {
        sourceEventId: 10,
      }),
      event(6, "flight", 1, "2026-11-25T10:00:00Z", "completed", "pending", {
        eventType: "reopened",
      }),
      event(7, "flight", 1, "2026-11-26T10:00:00Z", "pending", "completed"),
      event(8, "flight", 2, "2026-11-17T10:00:00Z", "pending", "completed"),
      event(9, "amendment", 5, "2026-11-30T00:00:00Z", "pending", "Actioned"),
    ],
    flight_request_actions: [
      {
        id: 10,
        flightRequestId: 1,
        bookingId: null,
        action: "completed",
        previousStatus: "pending",
        newStatus: "completed",
        performedById: null,
        createdAt: new Date("2026-11-24T10:00:00Z"),
      },
    ],
    reimbursement_audit_logs: [],
  } as Record<string, any[]>;
}
function fakeDb(
  data: Record<string, any[]> = fixtures(),
  settings: {
    error?: (table: string) => unknown;
    corrupt?: (table: string, rows: any[]) => any[];
    onSql?: (table: string) => Promise<void>;
  } = {}
) {
  const log: string[] = [];
  const queries: any[] = [];
  const transactions: any[] = [];
  const db: any = {
    transaction: async (work: any, config: unknown) => {
      log.push("transaction:start");
      transactions.push(config);
      try {
        return await work(db);
      } finally {
        log.push("transaction:end");
      }
    },
    select: (projection: any) => {
      let table = "";
      let condition: any;
      const chain: any = {
        from(value: any) {
          table = getTableName(value);
          return chain;
        },
        where(value: any) {
          condition = value;
          return chain;
        },
        orderBy() {
          return chain;
        },
        async limit(limit: number) {
          log.push(`sql:${table}:start`);
          try {
            const compiled = dialect.sqlToQuery(condition);
            queries.push({
              table,
              keys: Object.keys(projection),
              limit,
              ...compiled,
            });
            await settings.onSql?.(table);
            const error = settings.error?.(table);
            if (error) throw error;
            let rows = data[table] ?? [];
            if (compiled.sql.includes(" > ?"))
              rows = rows
                .filter(row => row.id > Number(compiled.params.at(-1)))
                .sort((a, b) => a.id - b.id);
            if (table === "staff_work_events")
              rows = rows.filter(row => compiled.params.includes(row.domain));
            if (["bookings", "users"].includes(table))
              rows = rows.filter(row => compiled.params.includes(row.id));
            rows = rows
              .slice(0, limit)
              .map(row =>
                Object.fromEntries(
                  Object.entries(projection).map(
                    ([key, field]: [string, any]) => [
                      key,
                      field?.name
                        ? (row[field.name] ?? null)
                        : (row[key] ?? null),
                    ]
                  )
                )
              );
            // Drizzle boolean columns return booleans; optional missing projection in fixture becomes false.
            if (table === "amendments")
              rows.forEach(row => (row.isReimbursementDoc ??= false));
            return settings.corrupt?.(table, rows) ?? rows;
          } finally {
            log.push(`sql:${table}:end`);
          }
        },
      };
      return chain;
    },
  };
  return { db, log, queries, transactions };
}
const read = (db: any, guard: () => Promise<void> = async () => {}) =>
  readHqWeeklyScorecard({ db, guard, now: () => now });

describe("weekly completed London calendar windows", () => {
  it.each([
    ["2026-12-04T12:00:00Z", "2026-11-23", "2026-11-30", "2026-11-16"],
    ["2026-11-30T00:00:00Z", "2026-11-23", "2026-11-30", "2026-11-16"],
    ["2026-11-29T23:59:59.999Z", "2026-11-16", "2026-11-23", "2026-11-09"],
    ["2027-01-01T12:00:00Z", "2026-12-21", "2026-12-28", "2026-12-14"],
    ["2027-01-04T00:00:00Z", "2026-12-28", "2027-01-04", "2026-12-21"],
    ["2026-03-30T00:00:00Z", "2026-03-23", "2026-03-30", "2026-03-16"],
    ["2026-10-26T00:00:00Z", "2026-10-19", "2026-10-26", "2026-10-12"],
    ["2026-06-28T23:00:00Z", "2026-06-22", "2026-06-29", "2026-06-15"],
  ])(
    "%s uses only the last completed Monday week",
    (at, start, end, previous) => {
      expect(hqWeeklyPeriods(new Date(at))).toEqual({
        period: { rangeStart: start, rangeEnd: end },
        previous: { rangeStart: previous, rangeEnd: start },
      });
    }
  );
  it.each([
    ["2026-03-30T00:00:00Z", 167],
    ["2026-10-26T00:00:00Z", 169],
  ])("preserves DST calendar days for %s", (at, hours) => {
    const { period } = hqWeeklyPeriods(new Date(at));
    expect(
      (+staffWorkLondonMidnight(period.rangeEnd) -
        +staffWorkLondonMidnight(period.rangeStart)) /
        3_600_000
    ).toBe(hours);
  });
});

describe("actual bounded workload reader → weekly DTO (offline)", () => {
  it("reads one SELECT-only snapshot and projects existing distinct/reopened and scheduled-not-paid rules", async () => {
    const fixture = fakeDb();
    const result = await read(fixture.db, async () => {
      fixture.log.push("guard");
    });
    expect(result.period).toEqual({
      rangeStart: "2026-11-23",
      rangeEnd: "2026-11-30",
    });
    expect(result.previous).toEqual({
      rangeStart: "2026-11-16",
      rangeEnd: "2026-11-23",
    });
    expect(result.domains).toEqual([
      {
        domain: "amendment",
        current: { received: 1, completed: 1 },
        previous: { received: 1, completed: 1 },
        change: { received: 0, completed: 0 },
        currentQueue: { outstanding: 2, urgent: 1, oldestDays: 11 },
      },
      {
        domain: "flight",
        current: { received: 1, completed: 1 },
        previous: { received: 1, completed: 1 },
        change: { received: 0, completed: 0 },
        currentQueue: { outstanding: 1, urgent: 1, oldestDays: 10 },
      },
      {
        domain: "reimbursement",
        current: { received: 1, completed: 1 },
        previous: { received: 1, completed: 0 },
        change: { received: 0, completed: 1 },
        currentQueue: { outstanding: 1, urgent: 1, oldestDays: null },
      },
    ]);
    expect(fixture.transactions).toEqual([
      { isolationLevel: "repeatable read" },
    ]);
    expect(fixture.queries.filter(q => q.table === "amendments")).toHaveLength(
      1
    );
    expect(
      fixture.queries.filter(q => q.table === "staff_work_events")
    ).toHaveLength(3);
    for (const query of fixture.queries) {
      expect(query.limit).toBeLessThanOrEqual(1001);
      expect(query.keys.join(" ")).not.toMatch(
        /amount|price|bank|email|pnr|note/i
      );
    }
    for (const [index, entry] of fixture.log.entries()) {
      if (entry.startsWith("sql:") && entry.endsWith(":start"))
        expect(fixture.log[index - 1]).toBe("guard");
      if (entry.startsWith("sql:") && entry.endsWith(":end"))
        expect(fixture.log[index + 1]).toBe("guard");
    }
    expect(result.warnings.join(" ")).toContain(
      "no reliable recorded operational completion date"
    );
    expect(result.warnings.join(" ")).toContain("lack recorded intake");
    expect(result.warnings.join(" ")).toContain(
      "not paid, cash movement or income"
    );
    expect(result).not.toHaveProperty("finance");
    expect(result.domains[0]).not.toHaveProperty("backlogDelta");
  });
  it("uses half-open DST boundaries in the actual workload analysis", async () => {
    for (const at of ["2026-03-30T12:00:00Z", "2026-10-26T12:00:00Z"]) {
      const { period, previous } = hqWeeklyPeriods(new Date(at));
      const data: Record<string, any[]> = {
        flight_requests: [
          {
            id: 1,
            bookingId: null,
            createdAt: staffWorkLondonMidnight(period.rangeStart),
            status: "pending",
            requestType: "ticketing",
          },
          {
            id: 2,
            bookingId: null,
            createdAt: new Date(+staffWorkLondonMidnight(period.rangeEnd) - 1),
            status: "pending",
            requestType: "ticketing",
          },
          {
            id: 3,
            bookingId: null,
            createdAt: staffWorkLondonMidnight(period.rangeEnd),
            status: "pending",
            requestType: "ticketing",
          },
          {
            id: 4,
            bookingId: null,
            createdAt: staffWorkLondonMidnight(previous.rangeStart),
            status: "pending",
            requestType: "ticketing",
          },
        ],
      };
      const result = await readHqWeeklyScorecard({
        db: fakeDb(data).db,
        guard: async () => {},
        now: () => new Date(at),
      });
      expect(result.domains[1]).toMatchObject({
        current: { received: 2 },
        previous: { received: 1 },
        change: { received: 1 },
      });
    }
  });
  it("denies before starting SQL and never recovers from revocation after SQL", async () => {
    const denied = new Error("REVOKED");
    const first = fakeDb();
    await expect(
      read(first.db, async () => {
        throw denied;
      })
    ).rejects.toBe(denied);
    expect(first.queries).toHaveLength(0);
    expect(first.transactions).toHaveLength(0);
    const next = fakeDb();
    let once = false;
    await expect(
      read(next.db, async () => {
        if (!once && next.queries.length === 1) {
          once = true;
          throw denied;
        }
      })
    ).rejects.toBe(denied);
    expect(next.queries).toHaveLength(1);
  });
  it("brackets rejected SQL, latches guard failure, and does not let missing-table fallback resume", async () => {
    const missing = Object.assign(new Error("staff_work_events missing"), {
      code: "ER_NO_SUCH_TABLE",
      errno: 1146,
    });
    const fixture = fakeDb(fixtures(), {
      error: table => (table === "staff_work_events" ? missing : undefined),
    });
    const denial = new Error("fresh permission denied");
    let revoked = false;
    await expect(
      read(fixture.db, async () => {
        fixture.log.push("guard");
        if (
          !revoked &&
          fixture.queries.some(q => q.table === "staff_work_events")
        ) {
          revoked = true;
          throw denial;
        }
      })
    ).rejects.toBe(denial);
    expect(
      fixture.queries.some(q => q.table === "flight_request_actions")
    ).toBe(false);
    const end = fixture.log.indexOf("sql:staff_work_events:end");
    expect(fixture.log[end + 1]).toBe("guard");
  });
  it("preserves only the established ledger-missing fallback, visibly warning rather than inventing complete history", async () => {
    const missing = Object.assign(new Error("staff_work_events missing"), {
      code: "ER_NO_SUCH_TABLE",
      errno: 1146,
    });
    const result = await read(
      fakeDb(fixtures(), {
        error: table => (table === "staff_work_events" ? missing : undefined),
      }).db
    );
    expect(result.warnings.join(" ")).toContain("Legacy evidence only");
    expect(result.domains[0].current.completed).toBe(0);
    const mandatory = Object.assign(
      new Error("flight_request_actions missing"),
      { code: "ER_NO_SUCH_TABLE", errno: 1146 }
    );
    await expect(
      read(
        fakeDb(fixtures(), {
          error: table =>
            table === "flight_request_actions" ? mandatory : undefined,
        }).db
      )
    ).rejects.toBe(mandatory);
  });
  it("fails closed on outage after partial sources, malformed rows, unsorted rows and original source cap overflow", async () => {
    const fault = new Error("synthetic timeout");
    await expect(
      read(
        fakeDb(fixtures(), {
          error: table => (table === "reimbursement_items" ? fault : undefined),
        }).db
      )
    ).rejects.toBe(fault);
    for (const corrupted of [
      { status: 12 },
      { createdAt: "not-a-date" },
      { id: 0 },
      { bookingId: "50" },
    ]) {
      await expect(
        read(
          fakeDb(fixtures(), {
            corrupt: (table, rows) =>
              table === "amendments"
                ? rows.map((row, i) => (i ? row : { ...row, ...corrupted }))
                : rows,
          }).db
        )
      ).rejects.toThrow();
    }
    await expect(
      read(
        fakeDb(fixtures(), {
          corrupt: (table, rows) =>
            table === "flight_requests" ? rows.reverse() : rows,
        }).db
      )
    ).rejects.toThrow("source order");
    const tooMany = {
      flight_requests: Array.from(
        { length: STAFF_WORK_SOURCE_LIMIT + 1 },
        (_, i) => ({
          id: i + 1,
          bookingId: null,
          createdAt: now,
          status: "pending",
        })
      ),
    };
    const capped = fakeDb(tooMany);
    await expect(read(capped.db)).rejects.toThrow("No partial totals");
    expect(
      capped.queries.filter(q => q.table === "flight_requests").at(-1)?.limit
    ).toBe(1);
  });
  it("one read deadline rejects a hung snapshot and prevents subsequent batches when it settles", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const fixture = fakeDb(fixtures(), {
      onSql: async table => {
        if (table === "amendments") await pending;
      },
    });
    try {
      const outcome = read(fixture.db).catch(error => error);
      await vi.advanceTimersByTimeAsync(10_001);
      expect((await outcome).message).toBe("HQ_READ_DEADLINE");
      expect(fixture.queries).toHaveLength(1);
      release();
      await vi.runAllTimersAsync();
      expect(fixture.queries).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("strictly rejects wrong periods, mismatched previous dates, duplicate domains, implausible counts and extra finance fields", async () => {
    const result = await read(fakeDb().db);
    expect(hqWeeklyScorecardSchema.safeParse(result).success).toBe(true);
    const changes: Array<(value: any) => void> = [
      value => {
        value.previous.rangeEnd = "2026-11-22";
      },
      value => {
        value.period.rangeStart = "2026-11-24";
      },
      value => {
        value.asOf = "2026-12-04T12:00:00Z";
      },
      value => {
        value.asOf = "2026-13-04T12:00:00.000Z";
      },
      value => {
        value.domains[1].domain = "amendment";
      },
      value => {
        value.domains[0].current.received = 125_001;
        value.domains[0].change.received = 125_000;
      },
      value => {
        value.domains[0].change.completed = 9;
      },
      value => {
        value.domains[0].currentQueue.urgent = 25_001;
      },
      value => {
        value.domains[0].currentQueue.oldestDays = -1;
      },
      value => {
        value.finance = {};
      },
      value => {
        value.domains[0].current.paid = 1;
      },
    ];
    for (const change of changes) {
      const value = structuredClone(result);
      change(value);
      expect(hqWeeklyScorecardSchema.safeParse(value).success).toBe(false);
    }
    await expect(
      readHqWeeklyScorecard({
        db: fakeDb().db,
        guard: async () => {},
        now: () => new Date(NaN),
      })
    ).rejects.toThrow();
  });
});
