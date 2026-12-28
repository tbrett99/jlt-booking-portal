import { afterEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  PtsFileIncomeError,
  ptsFileIncomeReadSchema,
  ptsFileIncomeMonthBounds,
  buildPtsFileIncomeReport,
  combinePtsFileIncome,
} from "../shared/pts-file-income";
import {
  readPtsFileIncomeReport,
  selectPtsClaimEvidence,
  PTS_CLAIM_EVIDENCE_LIMIT,
  PTS_CLAIM_READ_DEADLINE_MS,
  PTS_CLAIM_NOTE_PREFIX,
  PTS_CLAIM_NOTE_SUFFIX,
  type PtsClaimEvidence,
} from "./pts-file-income";

const zero = { eligibleFileCount: 0, grossMinor: 0, netMinor: 0 };
const unknown = { eligibleFileCount: null, grossMinor: null, netMinor: null };
const pure = (
  counts: (number | null)[],
  at = "2027-12-31T23:59:59.999Z",
  year = 2027
) => buildPtsFileIncomeReport({ year, counts }, new Date(at));
const evidence = (
  bookingId: number,
  at: string,
  id = bookingId
): PtsClaimEvidence => ({
  bookingId,
  id,
  createdAt: new Date(at),
});
const read = (
  items: PtsClaimEvidence[],
  at = "2027-12-31T23:59:59.999Z",
  year = 2027
) =>
  readPtsFileIncomeReport(
    { year },
    {
      db: null,
      guard: async () => {},
      now: () => new Date(at),
      reader: async () => items,
    }
  );

afterEach(() => vi.useRealTimers());

describe("PTS pure confirmed-file reporting contract", () => {
  it("requires a strict integer year 2000..2100 and safely sanitizes errors", () => {
    for (const year of [2000, 2026, 2027, 2100])
      expect(ptsFileIncomeReadSchema.safeParse({ year }).success).toBe(true);
    for (const year of [1999, 2101, 2027.1, "2027", NaN])
      expect(ptsFileIncomeReadSchema.safeParse({ year }).success).toBe(false);
    expect(
      ptsFileIncomeReadSchema.safeParse({ year: 2027, actorId: 1 }).success
    ).toBe(false);
    expect(
      new PtsFileIncomeError("raw database password" as never)
    ).toMatchObject({
      name: "PtsFileIncomeError",
      code: "STORE_UNAVAILABLE",
      message: "STORE_UNAVAILABLE",
    });
  });
  it("returns January-November 2026 before-start zeros and December not_started, with portal source and explicit rates", () => {
    const result = pure(Array(12).fill(999), "2026-01-01T00:00:00.000Z", 2026);
    expect(result).toMatchObject({
      year: 2026,
      source: "portal_confirmed_pts_claims",
      asOf: "2026-01-01T00:00:00.000Z",
      effectiveFrom: "2026-12-01",
      grossRateMinor: 500,
      netRateMinor: 417,
    });
    expect(result.months).toHaveLength(12);
    for (const month of result.months.slice(0, 11))
      expect(month).toMatchObject({
        status: "before_start",
        ...zero,
        yearToDate: zero,
      });
    expect(result.months[11]).toMatchObject({
      status: "not_started",
      ...unknown,
      yearToDate: unknown,
    });
  });
  it("distinguishes 2027 future/not_started from actual zero, available MTD and unavailable source", () => {
    const before = pure(Array(12).fill(1), "2026-12-31T23:59:59.999Z");
    for (const month of before.months)
      expect(month).toMatchObject({
        status: "not_started",
        ...unknown,
        yearToDate: unknown,
      });
    const start = pure(
      [2, ...Array(11).fill(null)],
      "2027-01-01T00:00:00.000Z"
    );
    expect(start.months[0]).toEqual({
      month: 1,
      status: "available",
      eligibleFileCount: 2,
      grossMinor: 1000,
      netMinor: 834,
      invoiceYear: 2027,
      invoiceMonth: 2,
      yearToDate: { eligibleFileCount: 2, grossMinor: 1000, netMinor: 834 },
    });
    expect(start.months[1]).toMatchObject({
      status: "not_started",
      ...unknown,
      yearToDate: unknown,
    });
    const result = pure(
      [0, null, 3, 0, ...Array(8).fill(null)],
      "2027-04-20T00:00:00.000Z"
    );
    expect(result.months[0]).toMatchObject({
      status: "available",
      ...zero,
      yearToDate: zero,
    });
    expect(result.months[1]).toMatchObject({
      status: "unavailable",
      ...unknown,
      yearToDate: unknown,
    });
    expect(result.months[2]).toMatchObject({
      status: "available",
      netMinor: 1251,
      yearToDate: unknown,
    });
    expect(result.months[3]).toMatchObject({
      status: "available",
      ...zero,
      yearToDate: unknown,
    });
  });
  it("suppresses future malformed counts without using them in income/YTD", () => {
    const counts = [1, "malformed future", ...Array(10).fill(999)] as (
      | number
      | null
    )[];
    const result = pure(counts, "2027-01-10T00:00:00.000Z");
    expect(result.months[0].yearToDate.netMinor).toBe(417);
    for (const month of result.months.slice(1))
      expect(month).toMatchObject({
        status: "not_started",
        ...unknown,
        yearToDate: unknown,
      });
  });
  it("pays exactly 417 net per FILE, not gross aggregate divided by VAT, and safely sums cap counts", () => {
    const result = pure([3, 1_000_000, ...Array(10).fill(0)]);
    expect(result.months[0].netMinor).toBe(1251);
    expect(result.months[1]).toMatchObject({
      grossMinor: 500_000_000,
      netMinor: 417_000_000,
    });
    expect(result.months[11].yearToDate).toEqual({
      eligibleFileCount: 1_000_003,
      grossMinor: 500_001_500,
      netMinor: 417_001_251,
    });
    expect(pure(Array(12).fill(1_000_000)).months[11].yearToDate).toEqual({
      eligibleFileCount: 12_000_000,
      grossMinor: 6_000_000_000,
      netMinor: 5_004_000_000,
    });
  });
  it("invoices following calendar month with December 2027 invoice in January 2028", () => {
    const result = pure(Array(12).fill(1));
    expect(
      result.months.map(month => [month.invoiceYear, month.invoiceMonth])
    ).toEqual([
      [2027, 2],
      [2027, 3],
      [2027, 4],
      [2027, 5],
      [2027, 6],
      [2027, 7],
      [2027, 8],
      [2027, 9],
      [2027, 10],
      [2027, 11],
      [2027, 12],
      [2028, 1],
    ]);
    expect(
      pure([0, ...Array(11).fill(null)], "2028-01-01T00:00:00.000Z", 2028)
        .months[0].yearToDate
    ).toEqual(zero);
    expect(
      pure(Array(12).fill(1), "2028-01-01T00:00:00.000Z").months[11].yearToDate
        .netMinor
    ).toBe(5004);
  });
  it("uses half-open London month boundaries across BST, GMT, year rollover and leap years", () => {
    const april = ptsFileIncomeMonthBounds(2027, 4);
    expect(april.start.toISOString()).toBe("2027-03-31T23:00:00.000Z");
    expect(april.end.toISOString()).toBe("2027-04-30T23:00:00.000Z");
    expect(ptsFileIncomeMonthBounds(2027, 10).end.toISOString()).toBe(
      "2027-11-01T00:00:00.000Z"
    );
    expect(ptsFileIncomeMonthBounds(2027, 12).end.toISOString()).toBe(
      "2028-01-01T00:00:00.000Z"
    );
    expect(ptsFileIncomeMonthBounds(2028, 2).end.toISOString()).toBe(
      "2028-03-01T00:00:00.000Z"
    );
    const counts = Array(12).fill(1);
    expect(pure(counts, "2027-03-31T22:59:59.999Z").months[3].status).toBe(
      "not_started"
    );
    expect(
      pure(counts, "2027-03-31T23:00:00.000Z").months[3].yearToDate.netMinor
    ).toBe(1668);
    for (const [year, month] of [
      [1999, 1],
      [2101, 1],
      [2027, 0],
      [2027, 13],
      [2027, 1.1],
    ])
      expect(() => ptsFileIncomeMonthBounds(year, month)).toThrow(
        "INPUT_INVALID"
      );
  });
  it.each([-1, 1.5, 1_000_001, NaN, Infinity, "1", "", undefined, {}, []])(
    "rejects invalid elapsed count %s",
    value => {
      expect(() => pure([value, ...Array(11).fill(0)] as never)).toThrow(
        "INPUT_INVALID"
      );
    }
  );
  it("is pure, owns output totals, and rejects malformed shape/date", () => {
    const input = { year: 2027, counts: Array(12).fill(0) },
      before = structuredClone(input);
    const result = buildPtsFileIncomeReport(
      input,
      new Date("2027-12-31T00:00:00.000Z")
    );
    result.months[0].yearToDate.netMinor = 99;
    expect(result.months[1].yearToDate.netMinor).toBe(0);
    expect(input).toEqual(before);
    for (const invalid of [
      { ...input, counts: [] },
      { ...input, extra: true },
      { ...input, year: "2027" },
    ])
      expect(() =>
        buildPtsFileIncomeReport(invalid as never, new Date())
      ).toThrow("INPUT_INVALID");
    expect(() => buildPtsFileIncomeReport(input, new Date(NaN))).toThrow(
      "INPUT_INVALID"
    );
  });
});

describe("independent recorded and PTS income combination", () => {
  it.each([
    [0, 0, 0],
    [1000, 834, 1834],
    [-1000, 834, -166],
    [Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER],
    [Number.MIN_SAFE_INTEGER, 0, Number.MIN_SAFE_INTEGER],
    [Number.MAX_SAFE_INTEGER, 1, null],
    [Number.MIN_SAFE_INTEGER, -1, null],
    [Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, 0],
    [null, 417, null],
    [1000, null, null],
    [null, null, null],
  ])("combines %s and %s exactly as %s", (recorded, pts, result) => {
    expect(combinePtsFileIncome(recorded, pts)).toBe(result);
  });
  it.each([
    undefined,
    "0",
    "417",
    NaN,
    Infinity,
    0.1,
    Number.MAX_SAFE_INTEGER + 1,
    {},
    [],
  ])("withholds total for either invalid/unavailable component %s", value => {
    expect(combinePtsFileIncome(value, 417)).toBeNull();
    expect(combinePtsFileIncome(1000, value)).toBeNull();
  });
});

describe("bounded immutable portal confirmation source", () => {
  it("reads only exact binary system marker with parameterized escaped LIKE, grouping all-history files", async () => {
    const calls: Record<string, any> = {};
    const chain: any = {
      from: (table: any) => {
        calls.table = getTableName(table);
        return chain;
      },
      where: (where: any) => {
        calls.where = new MySqlDialect().sqlToQuery(where);
        return chain;
      },
      groupBy: (...values: any[]) => {
        calls.group = values;
        return chain;
      },
      orderBy: (...values: any[]) => {
        calls.order = values;
        return chain;
      },
      limit: (limit: number) => {
        calls.limit = limit;
        return Promise.resolve([]);
      },
    };
    const db = {
      select: vi.fn((projection: any) => {
        calls.projection = projection;
        return chain;
      }),
    };
    expect(await selectPtsClaimEvidence(db)).toEqual([]);
    expect(calls.table).toBe("notes");
    expect(Object.keys(calls.projection)).toEqual([
      "bookingId",
      "id",
      "createdAt",
    ]);
    expect(calls.where.sql).toMatch(/BINARY .*content.* LIKE \? ESCAPE '='/);
    expect(calls.where.params).toEqual([
      `${PTS_CLAIM_NOTE_PREFIX}%${PTS_CLAIM_NOTE_SUFFIX}`,
    ]);
    expect(calls.where.sql).not.toMatch(/createdAt|paidAt|status|2027/);
    expect(calls.group).toHaveLength(1);
    expect(calls.group[0].name).toBe("bookingId");
    expect(calls.limit).toBe(20_001);
    expect(
      new MySqlDialect().sqlToQuery(calls.projection.createdAt).sql
    ).toMatch(/MIN\(.*createdAt.*\)/);
    await expect(selectPtsClaimEvidence(null)).rejects.toMatchObject({
      code: "STORE_UNAVAILABLE",
    });
  });
  it("generic notes and near-match manual text generate no fees through the exact source predicate", async () => {
    const contents = [
      "Commission paid",
      "[System] Commission processed in PTS",
      "PTS claimed file",
      `${PTS_CLAIM_NOTE_PREFIX}Admin`,
      `[system] Commission processed in PTS by Admin${PTS_CLAIM_NOTE_SUFFIX}`,
      `${PTS_CLAIM_NOTE_PREFIX}Admin${PTS_CLAIM_NOTE_SUFFIX} extra`,
    ];
    const pattern = new RegExp(
      `^${PTS_CLAIM_NOTE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*${PTS_CLAIM_NOTE_SUFFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`
    );
    expect(contents.filter(content => pattern.test(content))).toEqual([]);
    expect(
      pattern.test(`${PTS_CLAIM_NOTE_PREFIX}Admin${PTS_CLAIM_NOTE_SUFFIX}`)
    ).toBe(true);
    const result = await read([]);
    expect(
      result.months.every(
        month => month.status === "available" && month.netMinor === 0
      )
    ).toBe(true);
  });
  it("counts one file per booking, deduplicating same/cross-month confirmations and reimports", async () => {
    const result = await read([
      evidence(1, "2027-01-03T00:00:00.000Z", 11),
      evidence(1, "2027-02-03T00:00:00.000Z", 12),
      evidence(1, "2027-01-03T00:00:00.000Z", 13),
      evidence(2, "2027-02-05T00:00:00.000Z", 14),
      evidence(3, "2027-03-05T00:00:00.000Z", 15),
    ]);
    expect(
      result.months.slice(0, 3).map(month => month.eligibleFileCount)
    ).toEqual([1, 1, 1]);
    expect(result.months[11].yearToDate).toEqual({
      eligibleFileCount: 3,
      grossMinor: 1500,
      netMinor: 1251,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /bookingId|createdAt|authorId|content|"id":/
    );
  });
  it("uses earliest ALL-history confirmation before the December 2026 cutoff and reporting-year filter, so old files never earn a new fee", async () => {
    const result = await read([
      evidence(1, "2027-02-01T00:00:00.000Z", 11),
      evidence(1, "2026-11-30T23:59:59.999Z", 12),
      evidence(2, "2027-01-01T00:00:00.000Z", 13),
      evidence(3, "2025-01-01T00:00:00.000Z", 14),
      evidence(3, "2027-12-31T00:00:00.000Z", 15),
    ]);
    expect(result.months[0].eligibleFileCount).toBe(1);
    expect(result.months[1].eligibleFileCount).toBe(0);
    expect(result.months[11].yearToDate.netMinor).toBe(417);
  });
  it("honours exact last-ms/start-ms London months and captures current MTD without future events", async () => {
    const items = [
      evidence(1, "2027-03-31T22:59:59.999Z"),
      evidence(2, "2027-03-31T23:00:00.000Z"),
      evidence(3, "2027-04-30T22:59:59.999Z"),
      evidence(4, "2027-04-30T23:00:00.000Z"),
      evidence(5, "2027-10-31T23:59:59.999Z"),
      evidence(6, "2027-11-01T00:00:00.000Z"),
      evidence(7, "2027-12-31T23:59:59.999Z"),
      evidence(8, "2028-01-01T00:00:00.000Z"),
    ];
    const full = await read(items);
    expect(full.months.map(month => month.eligibleFileCount)).toEqual([
      0, 0, 1, 2, 1, 0, 0, 0, 0, 1, 1, 1,
    ]);
    const mtd = await read(items, "2027-03-31T23:00:00.000Z");
    expect(mtd.months[3].eligibleFileCount).toBe(1);
    expect(mtd.months[3].yearToDate.netMinor).toBe(834);
    expect(mtd.months[4]).toMatchObject({ status: "not_started", ...unknown });
    expect(
      (await read(items, "2028-01-01T00:00:00.000Z", 2028)).months[0]
        .eligibleFileCount
    ).toBe(1);
  });
  it("accepts canonical UTC ISO evidence and never consults current status, payment or cancellation", async () => {
    const result = await read([
      {
        id: 1,
        bookingId: 1,
        createdAt: "2027-02-01T00:00:00.000Z",
        status: "cancelled",
        paidAt: new Date("2028-01-01"),
      } as PtsClaimEvidence,
    ]);
    expect(result.months[1].netMinor).toBe(417);
  });
  it.each([
    { id: 0 },
    { id: "1" },
    { bookingId: 0 },
    { bookingId: "1" },
    { createdAt: new Date(NaN) },
    { createdAt: "2027-02-29T00:00:00.000Z" },
    { createdAt: "2027-01-01" },
    { createdAt: null },
  ])(
    "corrupt evidence %s makes all elapsed amounts unavailable, not partial or zero",
    async patch => {
      const result = await read([
        evidence(1, "2027-01-01T00:00:00.000Z"),
        {
          ...evidence(2, "2027-02-01T00:00:00.000Z"),
          ...patch,
        } as PtsClaimEvidence,
      ]);
      for (const month of result.months)
        expect(month).toMatchObject({
          status: "unavailable",
          ...unknown,
          yearToDate: unknown,
        });
    }
  );
  it("rejects partial source/cardinality, duplicate evidence IDs and over-cap evidence without salvage", async () => {
    for (const items of [
      null,
      { rows: [] },
      [
        evidence(1, "2027-01-01T00:00:00.000Z"),
        evidence(2, "2027-02-01T00:00:00.000Z", 1),
      ],
      Array(PTS_CLAIM_EVIDENCE_LIMIT + 1).fill(
        evidence(1, "2027-01-01T00:00:00.000Z")
      ),
    ]) {
      const result = await read(items as never);
      expect(result.months[0]).toMatchObject({
        status: "unavailable",
        ...unknown,
      });
    }
  });
  it("maps source rejection safely to unavailable; guards still run before and after failed reads", async () => {
    const guard = vi.fn(async () => {}),
      reader = vi.fn(async () => {
        throw Error("database secret");
      });
    const result = await readPtsFileIncomeReport(
      { year: 2027 },
      { db: null, guard, reader, now: () => new Date("2027-02-01") }
    );
    expect(result.months[0]).toMatchObject({
      status: "unavailable",
      ...unknown,
      yearToDate: unknown,
    });
    expect(result.months[2].status).toBe("not_started");
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(guard).toHaveBeenCalledTimes(2);
    expect(reader).toHaveBeenCalledTimes(1);
  });
  it("denies before source acquisition and checks both sides of every read", async () => {
    const reader = vi.fn(async () => []),
      events: string[] = [];
    await expect(
      readPtsFileIncomeReport(
        { year: 2027 },
        {
          db: null,
          reader,
          guard: async () => {
            throw Error("permission secret");
          },
        }
      )
    ).rejects.toEqual(new PtsFileIncomeError("AUTH_DENIED"));
    expect(reader).not.toHaveBeenCalled();
    await readPtsFileIncomeReport(
      { year: 2027 },
      {
        db: null,
        guard: async () => {
          events.push("guard");
        },
        reader: async () => {
          events.push("read");
          return [];
        },
      }
    );
    expect(events).toEqual(["guard", "read", "guard"]);
  });
  it.each([false, true])(
    "revocation during successful/failed read (failure=%s) withholds data",
    async failure => {
      let allowed = true;
      await expect(
        readPtsFileIncomeReport(
          { year: 2027 },
          {
            db: null,
            guard: async () => {
              if (!allowed) throw Error("revoked secret");
            },
            reader: async () => {
              allowed = false;
              if (failure) throw Error("database secret");
              return [evidence(1, "2027-01-01T00:00:00.000Z")];
            },
          }
        )
      ).rejects.toEqual(new PtsFileIncomeError("AUTH_DENIED"));
    }
  );
  it("source AUTH_DENIED is latched and cannot be salvaged as unavailable income", async () => {
    const guard = vi.fn(async () => {});
    await expect(
      readPtsFileIncomeReport(
        { year: 2027 },
        {
          db: null,
          guard,
          reader: async () => {
            throw new PtsFileIncomeError("AUTH_DENIED");
          },
        }
      )
    ).rejects.toEqual(new PtsFileIncomeError("AUTH_DENIED"));
    expect(guard).toHaveBeenCalledTimes(1);
  });
  it("finishes after the strict 8-second deadline, no retries, and late source cannot mutate result", async () => {
    vi.useFakeTimers();
    let resolve!: (items: PtsClaimEvidence[]) => void;
    const reader = vi.fn(
      () =>
        new Promise<PtsClaimEvidence[]>(r => {
          resolve = r;
        })
    );
    const guard = vi.fn(async () => {});
    const pending = readPtsFileIncomeReport(
      { year: 2027 },
      {
        db: null,
        guard,
        reader,
        now: () => new Date("2027-02-01T00:00:00.000Z"),
      }
    );
    await vi.advanceTimersByTimeAsync(PTS_CLAIM_READ_DEADLINE_MS - 1);
    let done = false;
    void pending.then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending,
      before = structuredClone(result);
    expect(result.months[0]).toMatchObject({
      status: "unavailable",
      ...unknown,
    });
    expect(reader).toHaveBeenCalledTimes(1);
    resolve([evidence(1, "2027-01-01T00:00:00.000Z")]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(result).toEqual(before);
    expect(guard).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("times out a hanging authority gate without reading the source", async () => {
    vi.useFakeTimers();
    const reader = vi.fn(async () => []);
    const pending = readPtsFileIncomeReport(
      { year: 2027 },
      {
        db: null,
        reader,
        guard: () => new Promise<void>(() => {}),
        now: () => new Date("2027-01-01T00:00:00.000Z"),
      }
    );
    await vi.advanceTimersByTimeAsync(8000);
    expect((await pending).months[0].status).toBe("unavailable");
    expect(reader).not.toHaveBeenCalled();
  });
  it("validates input/config before source and snapshots server time against mutation", async () => {
    const reader = vi.fn(async () => []),
      guard = vi.fn(async () => {});
    for (const raw of [
      { year: 1999 },
      { year: "2027" },
      { year: 2027, extra: true },
    ])
      await expect(
        readPtsFileIncomeReport(raw as never, { db: null, guard, reader })
      ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    for (const options of [
      null,
      { db: null },
      { db: null, guard: 1 },
      { db: null, guard, now: () => new Date(NaN) },
      { db: null, guard, reader: 1 },
    ])
      await expect(
        readPtsFileIncomeReport({ year: 2027 }, options as never)
      ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(reader).not.toHaveBeenCalled();
    expect(guard).not.toHaveBeenCalled();
    const at = new Date("2027-02-01T00:00:00.000Z");
    const result = await readPtsFileIncomeReport(
      { year: 2027 },
      {
        db: null,
        guard,
        now: () => at,
        reader: async () => {
          at.setUTCFullYear(2028);
          return [];
        },
      }
    );
    expect(result.asOf).toBe("2027-02-01T00:00:00.000Z");
    expect(result.months[2].status).toBe("not_started");
  });
});
