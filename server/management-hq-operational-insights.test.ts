import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  hqPortalPeriod,
  readHqPortalOverview,
} from "./management-hq-portal-overview";
import * as workloadService from "./staff-workload-report";
import { addStaffWorkDays } from "../shared/staff-workload-periods";
import type { StaffWorkloadReport } from "../shared/staff-workload";

vi.mock("./db", () => ({ getDb: vi.fn(), getRawDbPool: vi.fn() }));
vi.mock("./staff-calls-reporting", () => ({ getStaffCallReport: vi.fn() }));

// Exercise the real default workload service, not an injected HQ reader. This
// in-memory query fake honors keyset and involved-ID filters, with no DB client.
const dialect = new MySqlDialect();
function fakeDb(fixtures: Record<string, any[]> = {}, missingHistory = false) {
  const reads: Array<{ table: string; projection: string[]; limit: number }> =
    [];
  const db: any = {
    reads,
    transaction: vi.fn(async (work: any) => work(db)),
    select: vi.fn((projection: Record<string, unknown>) => {
      let tableName = "";
      let params: unknown[] = [];
      const q: any = {
        from: (table: any) => {
          tableName = getTableName(table);
          return q;
        },
        where: (condition: any) => {
          params = dialect.sqlToQuery(condition).params;
          return q;
        },
        orderBy: () => q,
        limit: async (limit: number) => {
          reads.push({
            table: tableName,
            projection: Object.keys(projection),
            limit,
          });
          if (missingHistory && tableName === "staff_work_events")
            throw Object.assign(
              new Error("staff_work_events missing PRIVATE"),
              {
                code: "ER_NO_SUCH_TABLE",
              }
            );
          let rows = fixtures[tableName] ?? [];
          if (["users", "bookings"].includes(tableName))
            rows = rows.filter(row => params.includes(row.id));
          else {
            const last = params.at(-1) as number;
            rows = rows.filter(row => row.id > last);
            if (tableName === "staff_work_events")
              rows = rows.filter(row => row.domain === params[0]);
          }
          return rows.slice(0, limit);
        },
      };
      return q;
    }),
  };
  return db;
}
function options(
  fixtures: Record<string, any[]> = {},
  at = "2026-12-01T14:00:00.000Z",
  missingHistory = false
) {
  return {
    db: fakeDb(fixtures, missingHistory),
    actorId: 47,
    guard: vi.fn(async () => undefined),
    academyInsights: vi.fn(),
    now: () => new Date(at),
  };
}
const input = { year: 2026, month: 12, section: "workload" as const };
function amendment(id: number, actorId: number | null) {
  return {
    id,
    bookingId: null,
    createdAt: new Date("2026-12-01T08:00:00Z"),
    status: "actioned",
    pipelineStage: "Actioned",
    actionedAt: new Date("2026-12-01T10:00:00Z"),
    actionedById: actorId,
    clientName: "PRIVATE_CLIENT",
    reference: "PRIVATE_REFERENCE",
    notes: "PRIVATE_NOTE",
  };
}
async function reportFixture() {
  return workloadService.getStaffWorkloadSummary(
    fakeDb(),
    { rangeStart: "2026-12-01", rangeEnd: "2026-12-02" },
    options().now()
  );
}
function assertUnavailable(result: unknown) {
  expect(result).toMatchObject({
    status: "unavailable",
    data: null,
    reason: "SECTION_UNAVAILABLE",
  });
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE|credential|SQL|ZodError/);
}
beforeEach(() => vi.restoreAllMocks());

describe("HQ operational insights from the same real workload snapshot", () => {
  it("returns a validated full daily calendar and exact pre-clipping staff count in service order", async () => {
    const named = Array.from({ length: 24 }, (_, i) => ({
      id: i + 1,
      // Reverse ID order to prove the preview follows existing name ordering.
      name: `Staff ${String(24 - i).padStart(2, "0")}`,
      email: "PRIVATE_EMAIL",
    }));
    const o = options({
      amendments: [
        ...named.map(row => amendment(row.id, row.id)),
        amendment(25, null),
      ],
      users: named,
    });
    const service = vi.spyOn(workloadService, "getStaffWorkloadSummary");
    const result = await readHqPortalOverview(input, o);
    expect(result.status).toBe("available");
    expect(service).toHaveBeenCalledOnce();
    expect(service).toHaveBeenCalledWith(o.db, result.period, o.now());
    expect(o.db.transaction).toHaveBeenCalledOnce();
    expect(o.db.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "repeatable read",
    });
    expect(result.data?.daily).toEqual([
      { date: "2026-12-01", received: 25, completed: 25, reprocessed: 0 },
    ]);
    expect(result.data?.staffTotal).toBe(25);
    expect(result.data?.staff).toHaveLength(20);
    expect(result.data?.staff?.map(row => row.actorName)).toEqual(
      Array.from(
        { length: 20 },
        (_, i) => `Staff ${String(i + 1).padStart(2, "0")}`
      )
    );
    expect(result.data?.staff?.[0]).toEqual({
      actorId: 24,
      actorName: "Staff 01",
      amendmentsCompleted: 1,
      flightsCompleted: 0,
      reimbursementsProcessed: 0,
      reprocessed: 0,
      touched: 1,
      recordedPaid: 0,
    });
    expect(result.data?.staff?.some(row => row.actorId === null)).toBe(false);
    expect(result.data?.coverage[0].unknownCompletionActor).toBe(1);
    expect(o.guard).toHaveBeenCalledTimes(3);
    expect(o.academyInsights).not.toHaveBeenCalled();
    expect(o.db.reads.map((r: any) => r.table)).toEqual([
      "amendments",
      "flight_requests",
      "reimbursement_items",
      "staff_work_events",
      "staff_work_events",
      "staff_work_events",
      "flight_request_actions",
      "reimbursement_audit_logs",
      "users",
    ]);
    expect(o.db.reads.find((r: any) => r.table === "users").projection).toEqual(
      ["id", "name"]
    );
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE|clientName|reference|notes|email|bookingId|requestId/
    );
    expect(
      Buffer.byteLength(JSON.stringify(result.data), "utf8")
    ).toBeLessThanOrEqual(65_536);
  });

  it("preserves a zero calendar and unknown-actor staff row when it fits the preview", async () => {
    const empty = await readHqPortalOverview(input, options());
    expect(empty.data).toMatchObject({
      daily: [
        { date: "2026-12-01", received: 0, completed: 0, reprocessed: 0 },
      ],
      staff: [],
      staffTotal: 0,
    });
    const unknown = await readHqPortalOverview(
      input,
      options({ amendments: [amendment(1, null)] })
    );
    expect(unknown.data?.staff).toMatchObject([
      { actorId: null, actorName: "Unknown actor", amendmentsCompleted: 1 },
    ]);
    expect(unknown.data?.staffTotal).toBe(1);
  });

  it("projects real distinct completion/reprocessing activity across all three domains", async () => {
    const o = options({
      amendments: [amendment(1, 1)],
      flight_requests: [
        {
          id: 1,
          bookingId: null,
          createdAt: new Date("2026-12-01T08:00:00Z"),
          status: "completed",
        },
      ],
      flight_request_actions: [
        {
          id: 1,
          requestId: 1,
          bookingId: null,
          eventType: "completed",
          beforeStatus: "pending",
          afterStatus: "completed",
          actorId: 2,
          occurredAt: new Date("2026-12-01T09:00:00Z"),
        },
        {
          id: 2,
          requestId: 1,
          bookingId: null,
          eventType: "reopened",
          beforeStatus: "completed",
          afterStatus: "pending",
          actorId: 2,
          occurredAt: new Date("2026-12-01T10:00:00Z"),
        },
        {
          id: 3,
          requestId: 1,
          bookingId: null,
          eventType: "completed",
          beforeStatus: "pending",
          afterStatus: "completed",
          actorId: 2,
          occurredAt: new Date("2026-12-01T11:00:00Z"),
        },
      ],
      reimbursement_items: [
        {
          id: 1,
          bookingId: null,
          createdAt: new Date("2026-12-01T08:00:00Z"),
          status: "paid",
          scheduledAt: new Date("2026-12-01T10:00:00Z"),
          paidAt: new Date("2026-12-01T11:00:00Z"),
          paidById: 2,
        },
      ],
      users: [
        { id: 1, name: "Amendment staff" },
        { id: 2, name: "Flight staff" },
      ],
    });
    const result = await readHqPortalOverview(input, o);
    expect(result.status).toBe("available");
    expect(result.data?.daily).toEqual([
      { date: "2026-12-01", received: 3, completed: 3, reprocessed: 1 },
    ]);
    for (const metric of ["received", "completed", "reprocessed"] as const) {
      expect(result.data?.daily?.reduce((n, row) => n + row[metric], 0)).toBe(
        result.data?.summaries.reduce((n, row) => n + row[metric], 0)
      );
    }
    expect(result.data?.staffTotal).toBe(3);
    expect(result.data?.staff?.find(row => row.actorId === 2)).toMatchObject({
      flightsCompleted: 1,
      reprocessed: 1,
      touched: 2,
      recordedPaid: 1,
    });
    expect(result.data?.staff?.at(-1)).toMatchObject({
      actorId: null,
      actorName: "Unknown actor",
      reimbursementsProcessed: 1,
    });
    expect(result.data?.warnings.join(" ")).toContain(
      "No productivity ranking or score"
    );
  });

  it.each([
    {
      year: 2024,
      month: undefined,
      start: "2024-01-01",
      end: "2025-01-01",
      length: 366,
      at: "2026-12-01T14:00:00Z",
    },
    {
      year: 2026,
      month: undefined,
      start: "2026-01-01",
      end: "2026-12-02",
      length: 335,
      at: "2026-12-01T14:00:00Z",
    },
    {
      year: 2026,
      month: 8,
      start: "2026-08-01",
      end: "2026-08-02",
      length: 1,
      at: "2026-07-31T23:30:00Z",
    },
    {
      year: 2026,
      month: 3,
      start: "2026-03-01",
      end: "2026-03-31",
      length: 30,
      at: "2026-03-29T23:30:00Z",
    },
  ])(
    "preserves the complete elapsed London calendar $start to $end",
    async ({ year, month, start, end, length, at }) => {
      const result = await readHqPortalOverview(
        { year, ...(month ? { month } : {}), section: "workload" },
        options({}, at)
      );
      expect(result.status).toBe("available");
      expect(result.period).toMatchObject({ rangeStart: start, rangeEnd: end });
      expect(result.data?.daily?.map(row => row.date)).toEqual(
        Array.from({ length }, (_, i) => addStaffWorkDays(start, i))
      );
      expect(result.data?.daily).toHaveLength(length);
    }
  );

  it("retains queue/history definitions, warnings and legacy coverage without reconstructing backlog", async () => {
    const o = options(
      {
        amendments: [
          {
            ...amendment(1, null),
            createdAt: new Date("2025-01-01T09:00:00Z"),
            status: "pending",
            pipelineStage: "To Do",
            actionedAt: null,
          },
          {
            ...amendment(2, null),
            createdAt: new Date("2025-01-01T09:00:00Z"),
          },
        ],
      },
      undefined,
      true
    );
    const service = vi.spyOn(workloadService, "getStaffWorkloadSummary");
    const result = await readHqPortalOverview(input, o);
    const full = await service.mock.results[0].value;
    expect(result.status).toBe("available");
    expect(result.data?.summaries).toEqual(full.summaries);
    expect(result.data?.coverage).toEqual(full.coverage);
    expect(result.data?.warnings).toEqual(full.warnings);
    expect(result.data?.historyTrackingReady).toBe(false);
    expect(result.data?.daily).toEqual([
      { date: "2026-12-01", received: 0, completed: 1, reprocessed: 0 },
    ]);
    expect(result.data?.summaries[0]).toMatchObject({
      outstanding: 1,
      received: 0,
      completed: 1,
    });
    expect(result.data?.coverage[0].warnings.join(" ")).toContain(
      "not historical opening or closing backlog"
    );
    expect(JSON.stringify(result.data)).not.toMatch(
      /backlogHistory|netBacklog|activityGap/
    );
  });

  it("keeps the existing one-extra-row source cap and returns no partial daily/staff totals", async () => {
    const o = options({
      amendments: Array.from(
        { length: workloadService.STAFF_WORK_SOURCE_LIMIT + 1 },
        (_, i) => ({
          id: i + 1,
          bookingId: null,
          status: "pending",
          pipelineStage: "To Do",
          createdAt: new Date("2026-12-01T08:00:00Z"),
        })
      ),
    });
    const result = await readHqPortalOverview(input, o);
    assertUnavailable(result);
    expect(o.db.transaction).toHaveBeenCalledOnce();
    expect(o.db.reads).toHaveLength(26);
    expect(o.db.reads.at(-1)).toMatchObject({ table: "amendments", limit: 1 });
    expect(o.db.reads.every((row: any) => row.table === "amendments")).toBe(
      true
    );
    expect(o.guard).toHaveBeenCalledTimes(2);
  });
});

describe("HQ operational projection fails closed on malformed service output", () => {
  it.each([
    [
      "missing",
      (r: any) => {
        delete r.daily;
      },
    ],
    [
      "empty",
      (r: any) => {
        r.daily = [];
      },
    ],
    [
      "oversized",
      (r: any) => {
        r.daily = Array.from({ length: 367 }, () => r.daily[0]);
      },
    ],
    [
      "duplicate",
      (r: any) => {
        r.daily.push({ ...r.daily[0] });
      },
    ],
    [
      "invalid calendar date",
      (r: any) => {
        r.daily[0].date = "2026-02-30";
      },
    ],
    [
      "outside period",
      (r: any) => {
        r.daily[0].date = "2026-12-02";
      },
    ],
    [
      "negative",
      (r: any) => {
        r.daily[0].received = -1;
      },
    ],
    [
      "fraction",
      (r: any) => {
        r.daily[0].completed = 0.5;
      },
    ],
    [
      "numeric string",
      (r: any) => {
        r.daily[0].completed = "0";
      },
    ],
    [
      "nonfinite",
      (r: any) => {
        r.daily[0].reprocessed = Infinity;
      },
    ],
    [
      "received mismatch",
      (r: any) => {
        r.daily[0].received = 1;
      },
    ],
    [
      "completed mismatch",
      (r: any) => {
        r.daily[0].completed = 1;
      },
    ],
    [
      "reprocessed mismatch",
      (r: any) => {
        r.daily[0].reprocessed = 1;
      },
    ],
    [
      "duplicate domain",
      (r: any) => {
        r.summaries[1].domain = r.summaries[0].domain;
      },
    ],
    [
      "invalid summary",
      (r: any) => {
        r.summaries[0].urgent = -1;
      },
    ],
    [
      "invalid turnaround",
      (r: any) => {
        r.summaries[0].medianTurnaroundHours = Infinity;
      },
    ],
    [
      "invalid coverage",
      (r: any) => {
        r.coverage[0].earliestRecordedAction = "PRIVATE";
      },
    ],
    [
      "wrong report date",
      (r: any) => {
        r.rangeEnd = "2026-12-03";
      },
    ],
    [
      "wrong snapshot",
      (r: any) => {
        r.asOf = "2026-12-01T13:00:00.000Z";
      },
    ],
    [
      "warning length",
      (r: any) => {
        r.warnings.push("x".repeat(2049));
      },
    ],
  ] as const)(
    "withholds %s instead of truncating or zeroing",
    async (_label, corrupt) => {
      const report = await reportFixture();
      corrupt(report);
      vi.spyOn(workloadService, "getStaffWorkloadSummary").mockResolvedValue(
        report
      );
      const o = options();
      assertUnavailable(await readHqPortalOverview(input, o));
      expect(o.guard).toHaveBeenCalledTimes(2);
      expect(o.db.select).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      "negative metric",
      (r: any) => {
        r.staff[20].touched = -1;
      },
    ],
    [
      "long name",
      (r: any) => {
        r.staff[20].actorName = "x".repeat(256);
      },
    ],
    [
      "control in name",
      (r: any) => {
        r.staff[20].actorName = "PRIVATE\u0000";
      },
    ],
    [
      "invalid ID",
      (r: any) => {
        r.staff[20].actorId = Number.MAX_SAFE_INTEGER + 1;
      },
    ],
    [
      "duplicate ID",
      (r: any) => {
        r.staff[20].actorId = 1;
      },
    ],
    [
      "oversized source",
      (r: any) => {
        r.staff = Array.from(
          { length: workloadService.STAFF_WORK_HISTORY_LIMIT + 2 },
          () => r.staff[0]
        );
      },
    ],
  ] as const)(
    "validates %s before clipping staff rows",
    async (_label, corrupt) => {
      const report = await reportFixture();
      report.staff = Array.from({ length: 21 }, (_, i) => ({
        actorId: i + 1,
        actorName: `Staff ${i + 1}`,
        amendmentsCompleted: 0,
        flightsCompleted: 0,
        reimbursementsProcessed: 0,
        reprocessed: 0,
        touched: 0,
        recordedPaid: 0,
      }));
      corrupt(report);
      vi.spyOn(workloadService, "getStaffWorkloadSummary").mockResolvedValue(
        report
      );
      assertUnavailable(await readHqPortalOverview(input, options()));
    }
  );

  it("strips incidental private fields at every projected level", async () => {
    const report: any = await reportFixture();
    report.staff = [
      {
        actorId: 1,
        actorName: "Staff",
        amendmentsCompleted: 0,
        flightsCompleted: 0,
        reimbursementsProcessed: 0,
        reprocessed: 0,
        touched: 0,
        recordedPaid: 0,
        email: "PRIVATE",
      },
    ];
    report.privateNotes = "PRIVATE";
    report.summaries[0].clientName = "PRIVATE";
    report.coverage[0].reference = "PRIVATE";
    report.daily[0].requestId = "PRIVATE";
    vi.spyOn(workloadService, "getStaffWorkloadSummary").mockResolvedValue(
      report
    );
    const result = await readHqPortalOverview(input, options());
    expect(result.status).toBe("available");
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE|privateNotes|clientName|reference|requestId|email/
    );
  });

  it("retains the 65,536-byte output cap even when individual rows are valid", async () => {
    const report = await reportFixture();
    report.warnings = Array.from({ length: 20 }, () => "x".repeat(2048));
    for (const coverage of report.coverage)
      coverage.warnings = Array.from({ length: 20 }, () => "y".repeat(2048));
    vi.spyOn(workloadService, "getStaffWorkloadSummary").mockResolvedValue(
      report
    );
    const o = options();
    assertUnavailable(await readHqPortalOverview(input, o));
    expect(o.guard).toHaveBeenCalledTimes(3);
  });

  it("permits legacy injected readers to omit all new optional fields", async () => {
    const legacy = {
      summaries: [],
      coverage: [],
      historyTrackingReady: true,
      warnings: [],
    };
    const result = await readHqPortalOverview(input, {
      ...options(),
      readers: { workload: async () => legacy },
    });
    expect(result.status).toBe("available");
    expect(result.data).toEqual(legacy);
    expect(result.data).not.toHaveProperty("daily");
    expect(result.data).not.toHaveProperty("staff");
    expect(result.data).not.toHaveProperty("staffTotal");
  });
});

describe("HQ operational insight guards remain fresh before every return", () => {
  it("opening rejection prevents any workload read", async () => {
    const o = options();
    const denied = new Error("denied");
    o.guard.mockRejectedValue(denied);
    await expect(readHqPortalOverview(input, o)).rejects.toBe(denied);
    expect(o.db.transaction).not.toHaveBeenCalled();
  });

  it.each([2, 3])(
    "latches authority rejection at check %s and never returns the projection",
    async check => {
      const o = options();
      const denied = new Error("revoked");
      let calls = 0;
      o.guard.mockImplementation(async () => {
        if (++calls === check) throw denied;
      });
      await expect(readHqPortalOverview(input, o)).rejects.toBe(denied);
      expect(o.db.transaction).toHaveBeenCalledOnce();
    }
  );

  it("does not mask failure-return authority rejection with SECTION_UNAVAILABLE", async () => {
    const o = options();
    const denied = new Error("revoked after failure");
    o.db.select.mockImplementation(() => {
      throw new Error("PRIVATE_SQL_credential");
    });
    o.guard.mockResolvedValueOnce(undefined).mockRejectedValueOnce(denied);
    await expect(readHqPortalOverview(input, o)).rejects.toBe(denied);
    expect(o.guard).toHaveBeenCalledTimes(2);
  });

  it("future periods stay unavailable with no service call, database read, or fabricated trends", async () => {
    const o = options();
    const service = vi.spyOn(workloadService, "getStaffWorkloadSummary");
    const result = await readHqPortalOverview(
      { year: 2027, section: "workload" },
      o
    );
    expect(result).toMatchObject({
      period: hqPortalPeriod({ year: 2027 }),
      status: "unavailable",
      data: null,
      reason: "PERIOD_NOT_STARTED",
    });
    expect(service).not.toHaveBeenCalled();
    expect(o.db.select).not.toHaveBeenCalled();
    expect(o.guard).toHaveBeenCalledTimes(2);
  });
});
