import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatAgentReadyDate,
  getAgentReadyDateDay,
  getLondonToday,
  matchesAgentReadyDeparture,
  sortAgentReadyRows,
  type AgentReadyDepartureFilter,
  type AgentReadySort,
} from "./agent-ready-list-utils";

type DateValue = Parameters<typeof getAgentReadyDateDay>[0];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const londonInstants = [
  ["2026-12-18T23:30:00Z", "2026-12-18"], // GMT
  ["2026-12-19T00:00:00Z", "2026-12-19"],
  ["2026-06-18T22:59:59.999Z", "2026-06-18"],
  ["2026-06-18T23:00:00Z", "2026-06-19"], // BST midnight
  ["2026-06-30T23:30:00Z", "2026-07-01"],
  ["2026-12-31T23:30:00Z", "2026-12-31"],
  ["2026-03-29T00:30:00Z", "2026-03-29"], // Spring clock change
  ["2026-03-29T01:30:00Z", "2026-03-29"],
  ["2026-10-25T00:30:00Z", "2026-10-25"], // Repeated autumn hour
  ["2026-10-25T01:30:00Z", "2026-10-25"],
  ["2026-06-19T00:30:00+02:00", "2026-06-18"],
  ["2026-06-18T20:30:00-04:00", "2026-06-19"],
  ["2026-12-19T00:30:00+01:00", "2026-12-18"],
  ["2026-12-18T23:30:00-01:00", "2026-12-19"],
];

describe("London calendar days", () => {
  it.each(londonInstants)(
    "getLondonToday converts %s to %s",
    (instant, day) => {
      expect(getLondonToday(new Date(instant))).toBe(day);
    }
  );

  it.each(londonInstants)("parses the ISO instant %s as %s", (instant, day) => {
    expect(getAgentReadyDateDay(instant)).toBe(day);
  });

  it.each(londonInstants)("handles a DB Date for %s as %s", (instant, day) => {
    const date = new Date(instant);
    const time = date.getTime();
    expect(getAgentReadyDateDay(date)).toBe(day);
    expect(date.getTime()).toBe(time);
  });

  it("defaults today to the actual current instant in London", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-18T23:30:00Z"));
    expect(getLondonToday()).toBe("2026-06-19");
  });

  it("fails explicitly for an invalid supplied today Date", () => {
    expect(() => getLondonToday(new Date(NaN))).toThrow(RangeError);
  });

  it.each([
    ["2024-02-29", "2024-02-29"],
    ["2000-02-29", "2000-02-29"],
    ["0001-01-01", "0001-01-01"],
    ["0099-02-28", "0099-02-28"],
    ["2026-06-18 23:59:59", "2026-06-18"],
    ["2026-06-18 23:59:59.123456", "2026-06-18"],
    ["2026-06-18T23:59:59.999999999", "2026-06-18"],
    ["2026-06-18T23:59", "2026-06-18"],
    ["2026-03-29 01:30:00", "2026-03-29"],
    ["2026-10-25 01:30:00", "2026-10-25"],
    [" 2026-12-18 ", "2026-12-18"],
    ["2026-06-18T23:30:00.000Z", "2026-06-19"],
    ["2026-06-18 23:30:00+0000", "2026-06-19"],
    ["2026-06-19t00:30:00+0200", "2026-06-18"],
    ["2026-06-18T23:30z", "2026-06-19"],
    ["0099-02-28T12:00:00Z", "0099-02-28"],
  ])("validates supported calendar/ISO value %s", (value, day) => {
    expect(getAgentReadyDateDay(value)).toBe(day);
  });

  it.each(["UTC", "America/Los_Angeles", "Pacific/Kiritimati", "Asia/Tokyo"])(
    "does not depend on the runtime timezone %s",
    timezone => {
      vi.stubEnv("TZ", timezone);
      expect(getLondonToday(new Date("2026-06-18T23:30:00Z"))).toBe(
        "2026-06-19"
      );
      expect(getAgentReadyDateDay("2026-06-18")).toBe("2026-06-18");
      expect(getAgentReadyDateDay("2026-06-18 23:30:00.123456")).toBe(
        "2026-06-18"
      );
      expect(getAgentReadyDateDay("2026-06-18T23:30:00")).toBe("2026-06-18");
      expect(getAgentReadyDateDay("2026-06-18T23:30:00Z")).toBe("2026-06-19");
      expect(formatAgentReadyDate("2026-06-18 23:30:00")).toBe("18/06/2026");
    }
  );
});

const invalidDates: DateValue[] = [
  null,
  undefined,
  new Date(NaN),
  "",
  "   ",
  "not a date",
  "18/12/2026",
  "2026-1-01",
  "2026-01-1",
  "2026-00-01",
  "2026-13-01",
  "2026-01-00",
  "2026-01-32",
  "2026-04-31",
  "2026-02-29",
  "1900-02-29",
  "2100-02-29",
  "2024-02-30",
  "0000-01-01",
  "2026-02-30T12:00:00Z",
  "2026-04-31T00:00:00+01:00",
  "2026-06-18T24:00:00Z",
  "2026-06-18 24:00:00",
  "2026-06-18T23:60:00Z",
  "2026-06-18T23:59:60Z",
  "2026-06-18 23:59:60",
  "2026-06-18T-1:00:00Z",
  "2026-06-18T1:00:00Z",
  "2026-06-18T12:0:00Z",
  "2026-06-18T12",
  "2026-06-18T",
  "2026-06-18Z",
  "2026-06-18T12:00:00.Z",
  "2026-06-18T12:00:00.1234567890Z",
  "2026-06-18T12:00:00+24:00",
  "2026-06-18T12:00:00+01:60",
  "2026-06-18T12:00:00+01",
  "2026-06-18T12:00:00+1:00",
  "2026-06-18T12:00:00Zjunk",
  "2026-06-18 noon",
  "2026-06-18T12:00:00 GMT",
];

describe("unknown and malformed dates", () => {
  it.each(invalidDates.map(value => [value] as const))(
    "rejects invalid date %#",
    value => {
      expect(getAgentReadyDateDay(value)).toBeNull();
      expect(formatAgentReadyDate(value)).toBe("—");
      expect(matchesAgentReadyDeparture(value, "passed", "2026-06-19")).toBe(
        false
      );
      expect(matchesAgentReadyDeparture(value, "upcoming", "2026-06-19")).toBe(
        false
      );
      expect(matchesAgentReadyDeparture(value, "unknown", "2026-06-19")).toBe(
        true
      );
      expect(matchesAgentReadyDeparture(value, "all", "2026-06-19")).toBe(true);
    }
  );

  it.each([
    ["2024-02-29", "29/02/2024"],
    ["0001-01-01", "01/01/0001"],
    ["2026-06-18 23:30:00", "18/06/2026"],
    ["2026-06-18T23:30:00Z", "19/06/2026"],
    [new Date("2026-06-18T23:30:00Z"), "19/06/2026"],
    ["2026-12-18T23:30:00Z", "18/12/2026"],
  ] as const)("formats a known date %# as dd/MM/yyyy", (value, expected) => {
    expect(formatAgentReadyDate(value)).toBe(expected);
  });
});

describe("departure filters", () => {
  const cases: {
    label: string;
    value: DateValue;
    passed: boolean;
    upcoming: boolean;
    unknown: boolean;
  }[] = [
    {
      label: "past",
      value: "2026-06-18",
      passed: true,
      upcoming: false,
      unknown: false,
    },
    {
      label: "today",
      value: "2026-06-19",
      passed: false,
      upcoming: true,
      unknown: false,
    },
    {
      label: "future",
      value: "2026-06-20",
      passed: false,
      upcoming: true,
      unknown: false,
    },
    {
      label: "BST London midnight",
      value: "2026-06-18T23:00:00Z",
      passed: false,
      upcoming: true,
      unknown: false,
    },
    {
      label: "before BST London midnight",
      value: "2026-06-18T22:59:59.999Z",
      passed: true,
      upcoming: false,
      unknown: false,
    },
    {
      label: "DB Date on today",
      value: new Date("2026-06-18T23:30:00Z"),
      passed: false,
      upcoming: true,
      unknown: false,
    },
    {
      label: "today late SQL time",
      value: "2026-06-19 23:59:59",
      passed: false,
      upcoming: true,
      unknown: false,
    },
    {
      label: "missing",
      value: null,
      passed: false,
      upcoming: false,
      unknown: true,
    },
    {
      label: "invalid",
      value: "2026-02-30",
      passed: false,
      upcoming: false,
      unknown: true,
    },
  ];
  const filters: AgentReadyDepartureFilter[] = [
    "all",
    "passed",
    "upcoming",
    "unknown",
  ];
  filters.forEach(filter => {
    it.each(cases)(`${filter}: $label`, testCase => {
      const expected = filter === "all" ? true : testCase[filter];
      expect(
        matchesAgentReadyDeparture(testCase.value, filter, "2026-06-19")
      ).toBe(expected);
    });
  });

  it("uses calendar, not time-of-day, for GMT today", () => {
    expect(
      matchesAgentReadyDeparture("2026-12-18T00:00:00Z", "passed", "2026-12-18")
    ).toBe(false);
    expect(
      matchesAgentReadyDeparture(
        "2026-12-18T23:59:59Z",
        "upcoming",
        "2026-12-18"
      )
    ).toBe(true);
  });
});

type Row = {
  id: string;
  departureDate: Date | string | null;
  finalSupplierPaymentDate: Date | string | null;
  agentName: string;
  clientName: string;
  expectedCommission: number | string | null;
};

function row(id: string, overrides: Partial<Row> = {}): Row {
  return {
    id,
    departureDate: "2026-06-19",
    finalSupplierPaymentDate: "2026-06-19",
    agentName: "Alice",
    clientName: "Amy",
    expectedCommission: 10,
    ...overrides,
  };
}

function ids(rows: readonly Row[]): string[] {
  return rows.map(({ id }) => id);
}

const allSorts: AgentReadySort[] = [
  "departure-oldest",
  "departure-newest",
  "supplier-oldest",
  "supplier-newest",
  "agent-az",
  "client-az",
  "commission-highest",
  "commission-lowest",
];

describe("read-only stable sorting", () => {
  const rows = [
    row("unknown-first", {
      departureDate: null,
      finalSupplierPaymentDate: null,
      expectedCommission: null,
      agentName: "Zulu",
      clientName: "Zulu",
    }),
    row("middle-first", {
      departureDate: "2026-06-18T23:30:00Z",
      finalSupplierPaymentDate: "2026-06-18 23:30:00",
      agentName: "alice",
      clientName: "amy",
      expectedCommission: "10.00",
    }),
    row("late", {
      departureDate: "2026-06-20",
      finalSupplierPaymentDate: "2026-06-20",
      agentName: "Bob",
      clientName: "Bea",
      expectedCommission: "25.5",
    }),
    row("early", {
      departureDate: "2026-06-18 23:59:59",
      finalSupplierPaymentDate: "2026-06-18T22:00:00Z",
      agentName: "Aaron",
      clientName: "Abby",
      expectedCommission: -5,
    }),
    row("middle-second", {
      departureDate: new Date("2026-06-19T12:30:00Z"),
      finalSupplierPaymentDate: "2026-06-18T21:00:00Z",
      expectedCommission: 10,
    }),
    row("unknown-second", {
      departureDate: "2026-02-30",
      finalSupplierPaymentDate: "bad",
      expectedCommission: "invalid",
      agentName: "ZULU",
      clientName: "ZULU",
    }),
  ];

  const expected: Record<AgentReadySort, string[]> = {
    "departure-oldest": [
      "early",
      "middle-first",
      "middle-second",
      "late",
      "unknown-first",
      "unknown-second",
    ],
    "departure-newest": [
      "late",
      "middle-first",
      "middle-second",
      "early",
      "unknown-first",
      "unknown-second",
    ],
    "supplier-oldest": [
      "middle-first",
      "early",
      "middle-second",
      "late",
      "unknown-first",
      "unknown-second",
    ],
    "supplier-newest": [
      "late",
      "middle-first",
      "early",
      "middle-second",
      "unknown-first",
      "unknown-second",
    ],
    "agent-az": [
      "early",
      "middle-first",
      "middle-second",
      "late",
      "unknown-first",
      "unknown-second",
    ],
    "client-az": [
      "early",
      "middle-first",
      "middle-second",
      "late",
      "unknown-first",
      "unknown-second",
    ],
    "commission-highest": [
      "late",
      "middle-first",
      "middle-second",
      "early",
      "unknown-first",
      "unknown-second",
    ],
    "commission-lowest": [
      "early",
      "middle-first",
      "middle-second",
      "late",
      "unknown-first",
      "unknown-second",
    ],
  };

  it.each(allSorts)("sorts %s without altering source rows", sort => {
    const input: readonly Row[] = Object.freeze(
      rows.map(value => Object.freeze({ ...value }))
    );
    const before = ids(input);
    const output = sortAgentReadyRows(input, sort);
    expect(ids(output)).toEqual(expected[sort]);
    expect(ids(input)).toEqual(before);
    expect(output).not.toBe(input);
    output.forEach(value =>
      expect(input.some(original => original === value)).toBe(true)
    );
  });

  it.each(allSorts)(
    "retains original ordering for equal keys with %s",
    sort => {
      const input = [row("second"), row("first"), row("third")];
      expect(ids(sortAgentReadyRows(input, sort))).toEqual([
        "second",
        "first",
        "third",
      ]);
    }
  );

  it.each(allSorts)("returns a new empty array with %s", sort => {
    const input: readonly Row[] = Object.freeze([]);
    const output = sortAgentReadyRows(input, sort);
    expect(output).toEqual([]);
    expect(output).not.toBe(input);
  });

  it.each(allSorts)(
    "returns a new single-row array preserving the row for %s",
    sort => {
      const input = [row("only")];
      const output = sortAgentReadyRows(input, sort);
      expect(output).toEqual(input);
      expect(output).not.toBe(input);
      expect(output[0]).toBe(input[0]);
    }
  );

  it.each(["agent-az", "client-az"] as const)(
    "uses English case-insensitive name collation for %s",
    sort => {
      const input = [
        row("z", { agentName: "Zulu", clientName: "Zulu" }),
        row("accent", { agentName: "Élodie", clientName: "Élodie" }),
        row("b", { agentName: "bob", clientName: "bob" }),
        row("case-tie", { agentName: "BOB", clientName: "BOB" }),
        row("a", { agentName: "Alice", clientName: "Alice" }),
      ];
      expect(ids(sortAgentReadyRows(input, sort))).toEqual([
        "a",
        "b",
        "case-tie",
        "accent",
        "z",
      ]);
    }
  );

  it.each([
    "departure-oldest",
    "departure-newest",
    "supplier-oldest",
    "supplier-newest",
  ] as const)(
    "keeps missing, invalid and rollover dates last and stable with %s",
    sort => {
      const input = [
        row("null", { departureDate: null, finalSupplierPaymentDate: null }),
        row("invalid-date", {
          departureDate: new Date(NaN),
          finalSupplierPaymentDate: new Date(NaN),
        }),
        row("rollover", {
          departureDate: "2026-02-30",
          finalSupplierPaymentDate: "2026-02-30",
        }),
        row("bad-time", {
          departureDate: "2026-06-19 24:00:00",
          finalSupplierPaymentDate: "2026-06-19 24:00:00",
        }),
        row("known"),
      ];
      expect(ids(sortAgentReadyRows(input, sort))).toEqual([
        "known",
        "null",
        "invalid-date",
        "rollover",
        "bad-time",
      ]);
    }
  );

  it("preserves caller-specific row fields through generic sorting", () => {
    const input = [{ ...row("first"), extra: { retained: true } }];
    expect(sortAgentReadyRows(input, "agent-az")[0].extra).toBe(input[0].extra);
  });
});

const unknownCommissions: (number | string | null)[] = [
  null,
  NaN,
  Infinity,
  -Infinity,
  "",
  " ",
  "NaN",
  "Infinity",
  "-Infinity",
  "1e309",
  "£20",
  "20 GBP",
  "1,000.00",
  "12oops",
  "--12",
  "1.2.3",
  "0x10",
  "0b10",
  "1_000",
  "+",
  ".",
];

describe("commission display sorting only", () => {
  it.each(unknownCommissions.map(value => [value] as const))(
    "puts unknown/malformed commission %# last in both directions, never treating it as zero",
    value => {
      const input = [
        row("unknown", { expectedCommission: value }),
        row("zero", { expectedCommission: 0 }),
        row("negative", { expectedCommission: -1 }),
      ];
      expect(ids(sortAgentReadyRows(input, "commission-lowest"))).toEqual([
        "negative",
        "zero",
        "unknown",
      ]);
      expect(ids(sortAgentReadyRows(input, "commission-highest"))).toEqual([
        "zero",
        "negative",
        "unknown",
      ]);
    }
  );

  it.each(["commission-lowest", "commission-highest"] as const)(
    "keeps all unknown commission values stable with %s",
    sort => {
      const input = unknownCommissions.map((value, index) =>
        row(String(index), { expectedCommission: value })
      );
      expect(ids(sortAgentReadyRows(input, sort))).toEqual(ids(input));
    }
  );

  it("sorts numeric strings numerically, including zero, decimals, negative values and exponents", () => {
    const input = [
      row("ten", { expectedCommission: "10" }),
      row("two", { expectedCommission: "2" }),
      row("zero", { expectedCommission: "0" }),
      row("negative", { expectedCommission: "-3.50" }),
      row("decimal", { expectedCommission: " .5 " }),
      row("hundred", { expectedCommission: "1e2" }),
      row("equal-ten", { expectedCommission: 10 }),
      row("plus-two", { expectedCommission: "+2.00" }),
    ];
    expect(ids(sortAgentReadyRows(input, "commission-lowest"))).toEqual([
      "negative",
      "zero",
      "decimal",
      "two",
      "plus-two",
      "ten",
      "equal-ten",
      "hundred",
    ]);
    expect(ids(sortAgentReadyRows(input, "commission-highest"))).toEqual([
      "hundred",
      "ten",
      "equal-ten",
      "two",
      "plus-two",
      "decimal",
      "zero",
      "negative",
    ]);
  });

  it("does not lose stability for equal negative zero or overflow comparing finite values", () => {
    const input = [
      row("minus-zero", { expectedCommission: -0 }),
      row("zero", { expectedCommission: "0.0" }),
      row("maximum", { expectedCommission: Number.MAX_VALUE }),
      row("minimum", { expectedCommission: -Number.MAX_VALUE }),
    ];
    expect(ids(sortAgentReadyRows(input, "commission-lowest"))).toEqual([
      "minimum",
      "minus-zero",
      "zero",
      "maximum",
    ]);
    expect(ids(sortAgentReadyRows(input, "commission-highest"))).toEqual([
      "maximum",
      "minus-zero",
      "zero",
      "minimum",
    ]);
  });
});
