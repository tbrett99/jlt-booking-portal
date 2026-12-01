import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import {
  readHqPortalOverview,
  hqPortalPeriod,
} from "./management-hq-portal-overview";
import { getStaffWorkloadSummary } from "./staff-workload-report";
import { validateStaffWorkRange } from "../shared/staff-workload-periods";
import { HQ_PORTAL_SECTIONS } from "../shared/management-hq-portal-overview";

vi.mock("./db", () => ({ getDb: vi.fn(), getRawDbPool: vi.fn() }));
vi.mock("./staff-calls-reporting", () => ({ getStaffCallReport: vi.fn() }));
// Do not mock staff-workload-report or its date validator: this regression was
// hidden by a successful stub in the original adapter tests.
function emptyDb(fixtures: Record<string, any[]> = {}) {
  const reads: string[] = [];
  const db: any = {
    reads,
    transaction: vi.fn(async (work: any) => work(db)),
    select: vi.fn(() => {
      let tableName = "";
      const q: any = {
        from: (table: any) => {
          tableName = getTableName(table);
          reads.push(tableName);
          return q;
        },
        where: () => q,
        orderBy: () => q,
        limit: async (limit: number) =>
          (fixtures[tableName] ?? []).slice(0, limit),
      };
      return q;
    }),
  };
  return db;
}
function options(at = "2026-12-01T14:00:00.000Z") {
  return {
    db: emptyDb(),
    actorId: 47,
    guard: vi.fn(async () => undefined),
    academyInsights: vi.fn(),
    now: () => new Date(at),
  };
}
beforeEach(() => vi.clearAllMocks());

describe("HQ workload uses the real workload service with elapsed London dates", () => {
  it.each([
    {
      label: "current annual view",
      input: { year: 2026 },
      at: "2026-12-01T14:00:00Z",
      start: "2026-01-01",
      end: "2026-12-02",
    },
    {
      label: "current month",
      input: { year: 2026, month: 12 },
      at: "2026-12-01T14:00:00Z",
      start: "2026-12-01",
      end: "2026-12-02",
    },
    {
      label: "historical month",
      input: { year: 2026, month: 11 },
      at: "2026-12-01T14:00:00Z",
      start: "2026-11-01",
      end: "2026-12-01",
    },
    {
      label: "historical year",
      input: { year: 2025 },
      at: "2026-12-01T14:00:00Z",
      start: "2025-01-01",
      end: "2026-01-01",
    },
    {
      label: "historical leap year",
      input: { year: 2024 },
      at: "2026-12-01T14:00:00Z",
      start: "2024-01-01",
      end: "2025-01-01",
    },
    {
      label: "current leap February",
      input: { year: 2028, month: 2 },
      at: "2028-02-29T12:00:00Z",
      start: "2028-02-01",
      end: "2028-03-01",
    },
    {
      label: "last day of the year",
      input: { year: 2026 },
      at: "2026-12-31T12:00:00Z",
      start: "2026-01-01",
      end: "2027-01-01",
    },
    {
      label: "London day already changed during BST",
      input: { year: 2026, month: 7 },
      at: "2026-07-01T23:30:00Z",
      start: "2026-07-01",
      end: "2026-07-03",
    },
    {
      label: "London new month before UTC midnight",
      input: { year: 2026, month: 8 },
      at: "2026-07-31T23:30:00Z",
      start: "2026-08-01",
      end: "2026-08-02",
    },
    {
      label: "spring clock change",
      input: { year: 2026, month: 3 },
      at: "2026-03-29T23:30:00Z",
      start: "2026-03-01",
      end: "2026-03-31",
    },
    {
      label: "autumn clock change",
      input: { year: 2026, month: 10 },
      at: "2026-10-25T23:30:00Z",
      start: "2026-10-01",
      end: "2026-10-26",
    },
  ])("$label", async ({ input, at, start, end }) => {
    const o = options(at);
    const result = await readHqPortalOverview(
      { ...input, section: "workload" },
      o
    );
    expect(result.status).toBe("available");
    expect(result.period).toEqual({
      ...hqPortalPeriod(input),
      rangeStart: start,
      rangeEnd: end,
    });
    expect(result.data?.summaries).toHaveLength(3);
    expect(
      result.data?.summaries.every(
        row =>
          row.received === 0 && row.completed === 0 && row.outstanding === 0
      )
    ).toBe(true);
    expect(o.db.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "repeatable read",
    });
    expect(o.db.reads).toContain("amendments");
    expect(o.db.reads).toContain("flight_requests");
    expect(o.db.reads).toContain("reimbursement_items");
    expect(o.guard).toHaveBeenCalledTimes(3);
    expect(result.asOf).toBe(new Date(at).toISOString());
  });
  it("keeps current backlog separate from selected-period activity and excludes future evidence", async () => {
    const o = options();
    o.db = emptyDb({
      amendments: [
        {
          id: 1,
          bookingId: null,
          createdAt: new Date("2025-06-01T09:00:00Z"),
          status: "pending",
          pipelineStage: "To Do",
        },
        {
          id: 2,
          bookingId: null,
          createdAt: new Date("2026-11-01T09:00:00Z"),
          status: "actioned",
          pipelineStage: "Actioned",
          actionedAt: new Date("2026-12-01T10:00:00Z"),
        },
        {
          id: 3,
          bookingId: null,
          createdAt: new Date("2026-12-03T09:00:00Z"),
          status: "pending",
          pipelineStage: "To Do",
        },
      ],
    });
    const result = await readHqPortalOverview(
      { year: 2026, month: 12, section: "workload" },
      o
    );
    expect(result.status).toBe("available");
    expect(
      result.data?.summaries.find(row => row.domain === "amendment")
    ).toMatchObject({ received: 0, completed: 1, outstanding: 1 });
    expect(result.period).toMatchObject({
      rangeStart: "2026-12-01",
      rangeEnd: "2026-12-02",
    });
  });
  it.each([{ year: 2027 }, { year: 2026, month: 12 }])(
    "future period %j has a distinct state, no fabricated zero and no database reads",
    async input => {
      const o = options("2026-11-28T12:00:00Z");
      const read = vi.fn();
      const result = await readHqPortalOverview(
        { ...input, section: "workload" },
        { ...o, readers: { workload: read } }
      );
      expect(result).toMatchObject({
        section: "workload",
        status: "unavailable",
        data: null,
        reason: "PERIOD_NOT_STARTED",
        period: hqPortalPeriod(input),
      });
      expect(o.db.select).not.toHaveBeenCalled();
      expect(o.db.transaction).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(o.guard).toHaveBeenCalledTimes(2);
    }
  );
  it.each(HQ_PORTAL_SECTIONS.filter(s => s !== "workload"))(
    "does not cap %s or change its selected-calendar-period semantics",
    async section => {
      const o = options();
      const read = vi.fn(async () => ({ sentinel: true }));
      const input = { year: 2027, month: 2, section };
      const result = await readHqPortalOverview(input, {
        ...o,
        readers: { [section]: read } as any,
      });
      expect(result.status).toBe("available");
      expect(result.period).toEqual(hqPortalPeriod({ year: 2027, month: 2 }));
      expect(read).toHaveBeenCalledWith(
        hqPortalPeriod({ year: 2027, month: 2 }),
        o.now()
      );
    }
  );
  it("passes the actual elapsed dates to injected test readers as well", async () => {
    const o = options();
    const read = vi.fn(async () => ({
      summaries: [],
      coverage: [],
      historyTrackingReady: true,
      warnings: [],
    }));
    const result = await readHqPortalOverview(
      { year: 2026, section: "workload" },
      { ...o, readers: { workload: read } }
    );
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        rangeStart: "2026-01-01",
        rangeEnd: "2026-12-02",
      }),
      o.now()
    );
    expect(result.period.rangeEnd).toBe("2026-12-02");
  });
  it("does not relax the underlying operational range validator", async () => {
    const o = options();
    await expect(
      getStaffWorkloadSummary(o.db, hqPortalPeriod({ year: 2026 }), o.now())
    ).rejects.toThrow("cannot be later than tomorrow");
    expect(() =>
      validateStaffWorkRange(
        { rangeStart: "2024-01-01", rangeEnd: "2026-01-01" },
        o.now()
      )
    ).toThrow("1 to 366");
    expect(o.db.transaction).not.toHaveBeenCalled();
  });
  it.each([{ year: 2026 }, { year: 2027 }])(
    "opening access denial still prevents both real data and future-period output %j",
    async input => {
      const o = options();
      const denied = new Error("revoked");
      o.guard.mockRejectedValue(denied);
      await expect(
        readHqPortalOverview({ ...input, section: "workload" }, o)
      ).rejects.toBe(denied);
      expect(o.db.transaction).not.toHaveBeenCalled();
    }
  );
  it("a real query failure stays unavailable, never a zero summary", async () => {
    const o = options();
    o.db.select.mockImplementation(() => {
      throw new Error("PRIVATE SQL credential");
    });
    const result = await readHqPortalOverview(
      { year: 2026, section: "workload" },
      o
    );
    expect(result).toMatchObject({
      status: "unavailable",
      data: null,
      reason: "SECTION_UNAVAILABLE",
    });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|credential|SQL/);
    expect(o.guard).toHaveBeenCalledTimes(2);
  });
  it("post-read access denial remains latched and cannot be recast as a harmless missing section", async () => {
    const o = options();
    const denied = new Error("revoked after read");
    o.guard
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(denied)
      .mockResolvedValue(undefined);
    await expect(
      readHqPortalOverview({ year: 2026, section: "workload" }, o)
    ).rejects.toBe(denied);
    expect(o.db.transaction).toHaveBeenCalledOnce();
  });
});
