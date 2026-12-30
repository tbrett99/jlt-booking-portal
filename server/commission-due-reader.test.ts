import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { bookings, type Booking } from "../drizzle/schema";
import { isBookingReadyForCommissionReview } from "./commission-workflow-utils";

const external = vi.hoisted(() => ({
  query: vi.fn(),
  createPool: vi.fn(),
  connect: vi.fn(),
}));

// Only external transport entrypoints are mocked. The connector delegates to
// actual Drizzle, retaining its query builder, SQL expressions and row mapping.
vi.mock("mysql2/promise", () => ({
  default: { createPool: external.createPool },
}));
vi.mock("drizzle-orm/mysql2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm/mysql2")>();
  external.connect.mockImplementation((pool) => actual.drizzle(pool));
  return { ...actual, drizzle: external.connect };
});

type Read = { sql: string; params: unknown[]; returnedIds: number[] };
const now = new Date("2026-12-30T08:00:00.000Z");
let getCommissionDueBookings: typeof import("./db").getCommissionDueBookings;
let data: Booking[];
let claims: number[];
let reads: Read[];
let bypassBookingPrefilter: boolean;
let failTable: "bookings" | "commission_claims" | undefined;
const readFailure = new Error("Synthetic database read unavailable");

function booking(id: number, overrides: Partial<Booking> = {}): Booking {
  return {
    ...Object.fromEntries(Object.keys(getTableColumns(bookings)).map((key) => [key, null])),
    id,
    agentId: 400 + id,
    clientName: `Synthetic file ${id}`,
    clientEmail: `fixture-${id}@example.invalid`,
    departureDate: new Date("2026-12-01T20:00:00.000Z"),
    bookedDate: new Date("2026-11-01T12:00:00.000Z"),
    finalSupplierPaymentDate: new Date("2026-12-29T00:00:00.000Z"),
    currentStage: "Added to PTS",
    isPersonalBooking: false,
    commissionPreAuthorised: false,
    reimbursementsRequired: false,
    reimbursementDocLateUpload: false,
    suppliersAndDocsAddedToPts: true,
    finalSupplierPaymentNotified: true,
    paymentDateDismissed: false,
    reducedMarginApproved: false,
    fnfVoucherUsed: false,
    ptsRef: `000${id}`,
    topdogRef: `TD-${id}`,
    crmRef: `CRM-${id}`,
    destination: "Synthetic destination",
    passengers: 2,
    numberOfNights: 7,
    grossCost: "1234.50",
    expectedCommission: "0.00",
    commissionVat: "0.00",
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-29T12:00:00.000Z"),
    ...overrides,
  } as Booking;
}

function date(value: string) { return new Date(value); }
function normalizedSql(value: string) {
  return value.replace(/`(?:bookings|commission_claims)`\./g, "").replaceAll("`", "");
}
function placeholderIndex(sql: string, matchIndex: number) {
  return (sql.slice(0, matchIndex).match(/\?/g) ?? []).length;
}
function rawValue(value: unknown) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "0000-00-00 00:00:00" : value.toISOString().slice(0, -1).replace("T", " ");
  }
  return typeof value === "boolean" ? Number(value) : value;
}

// A bounded, read-only synthetic mysql2 transport. It evaluates only the emitted
// stage/date and claim-ID predicates, independently of the shared final helper.
// Unexpected queries (including writes) fail instead of reaching any database.
function installPool() {
  const pool = { query: external.query };
  external.createPool.mockReturnValue(pool);
  external.query.mockImplementation(async (query: { sql: string; rowsAsArray: boolean }, params: unknown[]) => {
    expect(query.rowsAsArray).toBe(true);
    const sql = normalizedSql(query.sql);
    const table = sql.match(/ from (bookings|commission_claims)(?: |$)/)?.[1];
    if (!sql.startsWith("select ") || !table) throw new Error(`Unexpected external SQL: ${sql}`);
    const read: Read = { sql: query.sql, params: [...params], returnedIds: [] };
    reads.push(read);
    if (table === failTable) throw readFailure;
    let rows: Record<string, unknown>[];
    if (table === "bookings") {
      const stages = sql.match(/currentStage in \(([^)]+)\)/);
      const cutoff = sql.match(/not (?:\()?finalSupplierPaymentDate >= \?/);
      if (!stages || stages.index === undefined || !cutoff || cutoff.index === undefined) {
        throw new Error(`Missing bounded booking predicates: ${sql}`);
      }
      const count = (stages[1].match(/\?/g) ?? []).length;
      const index = placeholderIndex(sql, stages.index);
      const stageParams = params.slice(index, index + count);
      const boundary = new Date(`${params[placeholderIndex(sql, cutoff.index)]}`.replace(" ", "T") + "Z");
      rows = data.filter((row) => bypassBookingPrefilter || (
        stageParams.includes(row.currentStage)
        && row.finalSupplierPaymentDate !== null
        && row.finalSupplierPaymentDate.getTime() < boundary.getTime()
      ));
      if (!sql.endsWith("order by finalSupplierPaymentDate desc")) throw new Error("Unexpected booking order");
      rows.sort((a, b) => Number(b.finalSupplierPaymentDate) - Number(a.finalSupplierPaymentDate));
      read.returnedIds = rows.map((row) => Number(row.id));
    } else {
      const ids = sql.match(/bookingId in \(([^)]+)\)$/);
      if (!ids || ids.index === undefined) throw new Error("Unbounded claim lookup");
      const requested = params.slice(placeholderIndex(sql, ids.index));
      rows = claims.filter((id) => requested.includes(id)).map((bookingId) => ({ bookingId }));
      read.returnedIds = rows.map((row) => Number(row.bookingId));
    }
    const projection = sql.slice("select ".length, sql.indexOf(" from ")).split(", ");
    return [rows.map((row) => projection.map((key) => {
      if (!(key in row)) throw new Error(`Unexpected projected column: ${key}`);
      return rawValue(row[key]);
    })), []];
  });
  return pool;
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  external.createPool.mockReset();
  external.query.mockReset();
  data = [];
  claims = [];
  reads = [];
  bypassBookingPrefilter = false;
  failTable = undefined;
  vi.useFakeTimers();
  vi.setSystemTime(now);
  installPool();
  // Both external mocks are installed before a fake DB URL or db.ts import.
  vi.stubEnv("DATABASE_URL", "mysql://synthetic-only.example.invalid/never-connect");
  ({ getCommissionDueBookings } = await import("./db"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("getCommissionDueBookings (real reader and Drizzle, external SQL only)", () => {
  it("matches authoritative eligibility across stages, dates, personal, pre-authorised and claimed files", async () => {
    data = [
      booking(1),
      booking(2, { currentStage: "Commission Ready for Review", finalSupplierPaymentDate: date("2026-12-30T23:59:59.999Z") }),
      booking(3, { isPersonalBooking: true, expectedCommission: "0.00" }),
      booking(4, { commissionPreAuthorised: true, departureDate: date("2026-12-23T23:59:59.999Z") }),
      booking(5, { commissionPreAuthorised: true, departureDate: date("2026-12-24T00:00:00.000Z") }),
      booking(6, { finalSupplierPaymentDate: date("2026-12-31T00:00:00.000Z") }),
      booking(7, { finalSupplierPaymentDate: null }),
      booking(8, { currentStage: "Commission Claimable" }),
      booking(9, { currentStage: "Cancelled" }),
      booking(10, { currentStage: "Commission Claimed" }),
      booking(11, { currentStage: "Commission Due for Payment" }),
      booking(12, { currentStage: "Commission Paid" }),
      booking(13, { currentStage: "New Booking" }),
      booking(14, { currentStage: "Query" }),
      booking(15),
      booking(16, { commissionPreAuthorised: true, departureDate: null as unknown as Date }),
    ];
    claims = [15, 8, 12, 999];
    const expected = data.filter((row) => isBookingReadyForCommissionReview(row, now) && !claims.includes(row.id))
      .sort((a, b) => Number(b.finalSupplierPaymentDate) - Number(a.finalSupplierPaymentDate));
    const result = await getCommissionDueBookings();
    expect(result).toEqual(expected);
    expect(result.map((row) => row.id)).toEqual([2, 1, 3, 4]);
    expect(reads).toHaveLength(2);
    expect(reads[0].returnedIds).toEqual([2, 1, 3, 4, 5, 15, 16]);
    expect(reads[1].params).toEqual([2, 1, 3, 4, 15]);
    expect(reads[1].returnedIds).toEqual([15]);
  });

  it("emits parameterized exact stages and next-UTC-day cutoff, full fields and original descending order", async () => {
    data = [booking(20, { finalSupplierPaymentDate: date("2026-12-28T20:00:00.000Z") }), booking(21)];
    const result = await getCommissionDueBookings();
    expect(result).toEqual([data[1], data[0]]);
    expect(Object.keys(result[0]).sort()).toEqual(Object.keys(getTableColumns(bookings)).sort());
    expect(reads[0].params).toEqual(["Added to PTS", "Commission Ready for Review", "2026-12-31 00:00:00.000"]);
    expect(normalizedSql(reads[0].sql)).toMatch(/where \(currentStage in \(\?, \?\) and not finalSupplierPaymentDate >= \?\) order by finalSupplierPaymentDate desc$/);
    expect(normalizedSql(reads[1].sql)).toBe("select bookingId from commission_claims where bookingId in (?, ?)");
    expect(reads[1].params).toEqual([21, 20]);
    expect(external.connect).toHaveBeenCalledWith(external.createPool.mock.results[0].value);
    expect(external.createPool).toHaveBeenCalledWith(expect.objectContaining({ uri: "mysql://synthetic-only.example.invalid/never-connect" }));
  });

  it("retains the final shared predicate even if the external candidate read is over-inclusive", async () => {
    bypassBookingPrefilter = true;
    data = [
      booking(30),
      booking(31, { currentStage: "Commission Claimable" }),
      booking(32, { finalSupplierPaymentDate: date("2026-12-31T00:00:00.000Z") }),
      booking(33, { finalSupplierPaymentDate: null }),
      booking(34, { finalSupplierPaymentDate: new Date("invalid") }),
      booking(35, { commissionPreAuthorised: true, departureDate: new Date("invalid") }),
      booking(36, { commissionPreAuthorised: true, departureDate: date("2026-12-24T00:00:00.000Z") }),
    ];
    expect(await getCommissionDueBookings()).toEqual([data[0]]);
    expect(reads[1].params).toEqual([30]);
  });

  it.each([
    "2026-12-29T23:59:59.999Z",
    "2026-12-30T00:00:00.000Z",
    "2026-12-30T23:59:59.999Z",
  ])("preserves UTC final-payment and seven-day departure eligibility at %s", async (clock) => {
    const asOf = date(clock);
    vi.setSystemTime(asOf);
    data = [
      booking(40, { finalSupplierPaymentDate: date("2026-12-30T23:59:59.999Z") }),
      booking(41, { commissionPreAuthorised: true, departureDate: date("2026-12-23T23:59:59.999Z") }),
      booking(42, { commissionPreAuthorised: true, departureDate: date("2026-12-24T00:00:00.000Z") }),
      booking(43, { finalSupplierPaymentDate: date("2026-12-31T00:00:00.000Z") }),
    ];
    const result = await getCommissionDueBookings();
    expect(result).toEqual(data.filter((row) => isBookingReadyForCommissionReview(row, asOf)));
    expect(result.map((row) => row.id)).toEqual(clock.startsWith("2026-12-29") ? [] : [40, 41]);
    expect(reads[0].params[2]).toBe(clock.startsWith("2026-12-29") ? "2026-12-30 00:00:00.000" : "2026-12-31 00:00:00.000");
  });

  it("uses UTC rather than an offset-local date for final payment and departure", async () => {
    vi.setSystemTime(date("2026-12-30T00:05:00.000Z"));
    data = [
      booking(50, { finalSupplierPaymentDate: date("2026-12-30T23:30:00-02:00") }),
      booking(51, { finalSupplierPaymentDate: date("2026-12-31T00:30:00+02:00") }),
      booking(52, { commissionPreAuthorised: true, departureDate: date("2026-12-23T23:30:00-02:00") }),
      booking(53, { commissionPreAuthorised: true, departureDate: date("2026-12-24T00:30:00+02:00") }),
    ];
    expect((await getCommissionDueBookings()).map((row) => row.id)).toEqual([51, 53]);
    expect(reads[1].params).toEqual([51, 53]);
  });

  it.each([false, true])("skips the claims read when no eligible candidates remain (held preauthorisation: %s)", async (held) => {
    data = held ? [booking(60, { commissionPreAuthorised: true, departureDate: date("2026-12-24T00:00:00.000Z") })] : [];
    expect(await getCommissionDueBookings()).toEqual([]);
    expect(external.query).toHaveBeenCalledTimes(1);
    expect(reads).toHaveLength(1);
  });

  it("reduces synthetic booking materialization and claim IDs without changing queue results", async () => {
    data = Array.from({ length: 1000 }, (_, index) => booking(1000 + index, { currentStage: "Commission Paid" }));
    data.push(booking(70), booking(71), booking(72, { commissionPreAuthorised: true, departureDate: date("2026-12-24T00:00:00.000Z") }));
    claims = [71, ...data.slice(0, 1000).map((row) => row.id)];
    expect((await getCommissionDueBookings()).map((row) => row.id)).toEqual([70]);
    expect(data).toHaveLength(1003);
    expect(reads[0].returnedIds).toEqual([70, 71, 72]);
    expect(reads[1].params).toEqual([70, 71]);
    expect(reads[1].returnedIds).toEqual([71]);
  });

  it.each(["bookings", "commission_claims"] as const)("propagates a %s read failure instead of reporting an empty queue", async (table) => {
    data = [booking(80)];
    failTable = table;
    await expect(getCommissionDueBookings()).rejects.toMatchObject({ cause: readFailure });
    expect(reads).toHaveLength(table === "bookings" ? 1 : 2);
  });

  it("reports an unavailable database when configuration is absent", async () => {
    vi.stubEnv("DATABASE_URL", "");
    await expect(getCommissionDueBookings()).rejects.toThrow("Database unavailable");
    expect(external.createPool).not.toHaveBeenCalled();
    expect(external.query).not.toHaveBeenCalled();
  });

  it("reports pool initialization failure instead of a genuine empty queue", async () => {
    external.createPool.mockImplementation(() => { throw new Error("Synthetic pool unavailable"); });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(getCommissionDueBookings()).rejects.toThrow("Database unavailable");
      expect(external.query).not.toHaveBeenCalled();
      expect(warning).toHaveBeenCalledOnce();
    } finally {
      warning.mockRestore();
    }
  });
});
