export type AgentReadyDepartureFilter =
  | "all"
  | "passed"
  | "upcoming"
  | "unknown";

export type AgentReadySort =
  | "departure-oldest"
  | "departure-newest"
  | "supplier-oldest"
  | "supplier-newest"
  | "agent-az"
  | "client-az"
  | "commission-highest"
  | "commission-lowest";

type DateValue = Date | string | null | undefined;

type AgentReadyRow = {
  departureDate: Date | string | null;
  finalSupplierPaymentDate: Date | string | null;
  agentName: string;
  clientName: string;
  expectedCommission: number | string | null;
};

const londonDayFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  calendar: "gregory",
  numberingSystem: "latn",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  era: "short",
});

function londonDay(date: Date): string | null {
  if (!Number.isFinite(date.getTime())) return null;
  let year = "";
  let month = "";
  let day = "";
  let era = "";
  londonDayFormatter.formatToParts(date).forEach(part => {
    if (part.type === "year") year = part.value;
    if (part.type === "month") month = part.value;
    if (part.type === "day") day = part.value;
    if (part.type === "era") era = part.value;
  });
  if (era !== "AD" || Number(year) > 9999) return null;
  return `${year.padStart(4, "0")}-${month}-${day}`;
}

/** The current calendar day in London, independent of the browser's timezone. */
export function getLondonToday(now: Date = new Date()): string {
  const day = londonDay(now);
  if (day === null) throw new RangeError("Invalid London calendar date");
  return day;
}

/**
 * Date objects and offset-bearing timestamps represent instants in London.
 * Date-only and timezone-less SQL/ISO values represent calendar days, not
 * browser-local instants. Validate every component before accepting either.
 */
export function getAgentReadyDateDay(value: DateValue): string | null {
  if (value instanceof Date) return londonDay(value);
  if (typeof value !== "string") return null;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?([Zz]|[+-]\d{2}:?\d{2})?)?$/.exec(
      value.trim()
    );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > monthDays[month - 1]
  ) {
    return null;
  }

  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const zone = match[8];
  if (!zone) return `${match[1]}-${match[2]}-${match[3]}`;

  let offsetMinutes = 0;
  if (zone.toUpperCase() !== "Z") {
    const offset = zone.slice(1).replace(":", "");
    const offsetHour = Number(offset.slice(0, 2));
    const offsetMinute = Number(offset.slice(2, 4));
    if (offsetHour > 23 || offsetMinute > 59) return null;
    offsetMinutes =
      (offsetHour * 60 + offsetMinute) * (zone[0] === "+" ? 1 : -1);
  }
  // setUTCFullYear avoids Date.UTC's special treatment of years 00–99.
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  instant.setUTCHours(
    hour,
    minute,
    second,
    Number(((match[7] ?? "") + "000").slice(0, 3))
  );
  return londonDay(new Date(instant.getTime() - offsetMinutes * 60_000));
}

export function formatAgentReadyDate(value: DateValue): string {
  const day = getAgentReadyDateDay(value);
  return day === null
    ? "—"
    : `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
}

export function matchesAgentReadyDeparture(
  value: DateValue,
  filter: AgentReadyDepartureFilter,
  today: string
): boolean {
  if (filter === "all") return true;
  const day = getAgentReadyDateDay(value);
  if (filter === "unknown") return day === null;
  if (day === null) return false;
  return filter === "passed" ? day < today : day >= today;
}

function commissionNumber(value: number | string | null): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  // Reject blank strings, currency labels and JS-only numeric literals.
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed))
    return null;
  const number = Number(trimmed);
  return Number.isFinite(number) ? number : null;
}

/** Returns a new array; unknown dates/amounts are last in both directions. */
export function sortAgentReadyRows<T extends AgentReadyRow>(
  rows: readonly T[],
  sort: AgentReadySort
): T[] {
  const descending =
    sort === "departure-newest" ||
    sort === "supplier-newest" ||
    sort === "commission-highest";
  const nameSort = sort === "agent-az" || sort === "client-az";
  const keyedRows = rows.map((row, index) => {
    let key: string | number | null;
    switch (sort) {
      case "departure-oldest":
      case "departure-newest":
        key = getAgentReadyDateDay(row.departureDate);
        break;
      case "supplier-oldest":
      case "supplier-newest":
        key = getAgentReadyDateDay(row.finalSupplierPaymentDate);
        break;
      case "agent-az":
        key = row.agentName;
        break;
      case "client-az":
        key = row.clientName;
        break;
      case "commission-highest":
      case "commission-lowest":
        key = commissionNumber(row.expectedCommission);
        break;
    }
    return { row, index, key };
  });

  keyedRows.sort((a, b) => {
    if (a.key === null) return b.key === null ? a.index - b.index : 1;
    if (b.key === null) return -1;
    let comparison: number;
    if (typeof a.key === "number" && typeof b.key === "number") {
      comparison = a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    } else if (nameSort) {
      comparison = String(a.key).localeCompare(String(b.key), "en-GB", {
        sensitivity: "base",
      });
    } else {
      comparison = a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    }
    return (descending ? -comparison : comparison) || a.index - b.index;
  });
  return keyedRows.map(({ row }) => row);
}
