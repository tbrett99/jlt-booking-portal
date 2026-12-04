import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  incomeHistoryFloor,
  londonMidnight,
} from "../shared/gocardless-income-report";
import type { IncomeEvent, IncomePayment } from "./gocardless-income-policy";

const forbidden = vi.hoisted(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    delete process.env[key];
  return {
    db: vi.fn(() => {
      throw new Error("Database forbidden in offline reader tests");
    }),
    provider: vi.fn(() => {
      throw new Error("Existing provider transport forbidden");
    }),
  };
});
vi.mock("./db", () => ({ getDb: forbidden.db }));
vi.mock("./membership-payment-sync", () => ({
  membershipProviderGet: forbidden.provider,
}));

const NOW = new Date("2026-12-04T12:34:56.789Z");
const FROM = new Date("2026-11-01T00:00:00.000Z");
const TO = new Date("2026-12-01T00:00:00.000Z");
const ranges = () => [{ from: new Date(FROM), to: new Date(TO) }];
let read: typeof import("./management-hq-gocardless").readHqGoCardlessPayments;
let fetchMock: ReturnType<typeof vi.fn>;
let guard: ReturnType<typeof vi.fn>;
const event = (
  id = "PM_ONE",
  patch: Partial<IncomeEvent> = {}
): IncomeEvent => ({
  id: `EV_${id}`,
  resource_type: "payments",
  action: "paid_out",
  created_at: "2026-11-12T10:00:00Z",
  links: { payment: id, payout: "PO_ONE" },
  ...patch,
});
const payment = (
  id = "PM_ONE",
  patch: Partial<IncomePayment> = {}
): IncomePayment => ({
  id,
  amount: 12345,
  currency: "GBP",
  status: "paid_out",
  links: { payout: "PO_ONE" },
  ...patch,
});
const page = (
  events: unknown[] = [event()],
  payments: unknown[] = [payment()],
  after: string | null = null
) => ({
  events,
  linked: { payments },
  meta: { cursors: { after } },
});
const fixture =
  (fn: (path: string) => unknown | Promise<unknown>) =>
  <T>(path: string): Promise<T> =>
    Promise.resolve(fn(path)) as Promise<T>;
const response = (body: unknown, ok = true) =>
  ({ ok, json: vi.fn(async () => body) }) as unknown as Response;
const fixtureOptions = (get = fixture(() => page())) => ({
  guard,
  now: () => NOW,
  get,
});
const productionOptions = () => ({ guard, now: () => NOW });

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    vi.stubEnv(key, undefined);
  vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", "synthetic-secret-never-a-real-token");
  vi.stubEnv("GOCARDLESS_ENVIRONMENT", "live");
  guard = vi.fn(async () => {});
  // A replacement is installed before importing the subject; native fetch is
  // never available to any executed reader test.
  fetchMock = vi.fn(async () => {
    throw new Error("Unexpected mocked fetch call");
  });
  vi.stubGlobal("fetch", fetchMock);
  read = (await import("./management-hq-gocardless")).readHqGoCardlessPayments;
});
afterEach(() => {
  expect(forbidden.db).not.toHaveBeenCalled();
  expect(forbidden.provider).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("HQ provider-paid-out evidence", () => {
  it("returns minor amounts and only four sanitized fields without identity enrichment", async () => {
    const result = await read(
      ranges(),
      fixtureOptions(
        fixture(() =>
          page(
            [event()],
            [
              payment("PM_ONE", {
                description: "Synthetic private payer",
                metadata: { name: "Private identity" },
                links: {
                  payout: "PO_ONE",
                  mandate: "MD_PRIVATE",
                  subscription: "SB_PRIVATE",
                },
              }),
            ]
          )
        )
      )
    );
    expect(result).toEqual({
      payments: [
        {
          paymentId: "PM_ONE",
          amount: 12345,
          currency: "GBP",
          occurredAt: "2026-11-12T10:00:00.000Z",
        },
      ],
      unavailableRanges: [],
    });
    expect(JSON.stringify(result)).not.toMatch(
      /Private|MD_PRIVATE|SB_PRIVATE|name|description/
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(guard.mock.calls.length).toBeGreaterThanOrEqual(5);
  });

  it("fixture GET neither requires nor reads credential configuration", async () => {
    vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", undefined);
    const result = await read(ranges(), fixtureOptions());
    expect(result.payments).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["absent amount", undefined],
    ["null amount", null],
    ["string amount", "12345"],
    ["negative amount", -1],
    ["fractional amount", 1.5],
    ["non-finite amount", Infinity],
    ["unsafe amount", Number.MAX_SAFE_INTEGER + 1],
  ])("keeps %s unavailable, never zero", async (_label, amount) => {
    const result = await read(
      ranges(),
      fixtureOptions(fixture(() => page([event()], [{ ...payment(), amount }])))
    );
    expect(result.payments[0].amount).toBeNull();
  });

  it("retains a genuine zero amount", async () => {
    const result = await read(
      ranges(),
      fixtureOptions(
        fixture(() => page([event()], [payment("PM_ONE", { amount: 0 })]))
      )
    );
    expect(result.payments[0].amount).toBe(0);
  });

  it.each([undefined, null, "gbp", "", "GB", 123, ["GBP"]])(
    "does not invent invalid currency %j",
    async currency => {
      const result = await read(
        ranges(),
        fixtureOptions(
          fixture(() => page([event()], [{ ...payment(), currency }]))
        )
      );
      expect(result.payments[0].currency).toBeNull();
    }
  );

  it("preserves distinct currencies without conversion", async () => {
    const result = await read(
      ranges(),
      fixtureOptions(
        fixture(() =>
          page(
            [event("PM_GBP"), event("PM_EUR"), event("PM_USD")],
            [
              payment("PM_GBP"),
              payment("PM_EUR", { currency: "EUR" }),
              payment("PM_USD", { currency: "USD" }),
            ]
          )
        )
      )
    );
    expect(result.payments.map(p => p.currency).sort()).toEqual([
      "EUR",
      "GBP",
      "USD",
    ]);
  });

  it("missing historical payout is null even when the current payment has a payout", async () => {
    const result = await read(
      ranges(),
      fixtureOptions(
        fixture(() => page([event("PM_ONE", { links: { payment: "PM_ONE" } })]))
      )
    );
    expect(result.payments[0].amount).toBeNull();
  });

  it.each(["", "   "])(
    "empty historical payout %j remains null instead of zero",
    async payout => {
      const result = await read(
        ranges(),
        fixtureOptions(
          fixture(() =>
            page([event("PM_ONE", { links: { payment: "PM_ONE", payout } })])
          )
        )
      );
      expect(result.payments[0].amount).toBeNull();
    }
  );

  it("conflicting event payout references withhold the payment amount", async () => {
    const result = await read(
      ranges(),
      fixtureOptions(
        fixture(() =>
          page([
            event(),
            event("PM_ONE", {
              id: "EV_TWO",
              links: { payment: "PM_ONE", payout: "PO_TWO" },
            }),
          ])
        )
      )
    );
    expect(result.payments).toHaveLength(1);
    expect(result.payments[0].amount).toBeNull();
  });

  it("a current payment payout conflicting with historical evidence withholds amount", async () => {
    const result = await read(
      ranges(),
      fixtureOptions(
        fixture(() =>
          page(
            [event()],
            [payment("PM_ONE", { links: { payout: "PO_DIFFERENT" } })]
          )
        )
      )
    );
    expect(result.payments[0].amount).toBeNull();
  });

  it("deduplicates repeated events/payments and chooses earliest paid-out event", async () => {
    const result = await read(
      ranges(),
      fixtureOptions(
        fixture(() =>
          page(
            [
              event(),
              event(),
              event("PM_ONE", {
                id: "EV_EARLY",
                created_at: "2026-11-02T00:00:00Z",
              }),
            ],
            [payment(), payment()]
          )
        )
      )
    );
    expect(result.payments).toEqual([
      {
        paymentId: "PM_ONE",
        amount: 12345,
        currency: "GBP",
        occurredAt: "2026-11-02T00:00:00.000Z",
      },
    ]);
  });

  it("aggregates evidence across disjoint ranges before policy deduplication", async () => {
    const split = [
      { from: FROM, to: new Date("2026-11-10T00:00:00Z") },
      { from: new Date("2026-11-11T00:00:00Z"), to: TO },
    ];
    const result = await read(
      split,
      fixtureOptions(
        fixture(path => {
          const early =
            new URLSearchParams(path.split("?")[1]).get("created_at[gte]") ===
            FROM.toISOString();
          return page([
            event("PM_ONE", {
              id: early ? "EV_EARLY" : "EV_LATE",
              created_at: early
                ? "2026-11-02T00:00:00Z"
                : "2026-11-12T00:00:00Z",
            }),
          ]);
        })
      )
    );
    expect(result.payments).toHaveLength(1);
    expect(result.payments[0].occurredAt).toBe("2026-11-02T00:00:00.000Z");
  });

  it("rejects conflicting payment copies across ranges", async () => {
    let count = 0;
    await expect(
      read(
        [
          { from: FROM, to: new Date("2026-11-10T00:00:00Z") },
          { from: new Date("2026-11-11T00:00:00Z"), to: TO },
        ],
        fixtureOptions(
          fixture(() => {
            count++;
            return page(
              [
                event("PM_ONE", {
                  id: `EV_${count}`,
                  created_at:
                    count === 1
                      ? "2026-11-02T00:00:00Z"
                      : "2026-11-12T00:00:00Z",
                }),
              ],
              [payment("PM_ONE", { amount: count })]
            );
          })
        )
      )
    ).rejects.toThrow(/^invalid_payout_evidence$/);
  });

  it("walks all cursor pages and requests missing payment only on allowlisted detail GET", async () => {
    const paths: string[] = [];
    const result = await read(
      ranges(),
      fixtureOptions(
        fixture(path => {
          paths.push(path);
          if (path === "/payments/PM_TWO")
            return { payments: payment("PM_TWO", { amount: 200 }) };
          const query = new URLSearchParams(path.split("?")[1]);
          expect(query.get("include")).toBe("payment");
          expect(query.get("limit")).toBe("500");
          return query.has("after")
            ? page([event("PM_TWO")], [])
            : page([event()], [payment()], "CURSOR_ONE");
        })
      )
    );
    expect(paths).toHaveLength(3);
    expect(paths[1]).toContain("after=CURSOR_ONE");
    expect(paths[2]).toBe("/payments/PM_TWO");
    expect(result.payments).toHaveLength(2);
  });

  it("supports a complete annual 20,000-row report without truncating totals", async () => {
    let cursor = 0;
    const result = await read(
      [{ from: new Date("2026-01-01T00:00:00Z"), to: TO }],
      fixtureOptions(
        fixture(() => {
          const ids = Array.from(
            { length: 500 },
            (_, i) => `PM_${cursor * 500 + i}`
          );
          cursor++;
          return page(
            ids.map(id => event(id)),
            ids.map(id => payment(id, { amount: 1 })),
            cursor === 40 ? null : `CURSOR_${cursor}`
          );
        })
      )
    );
    expect(cursor).toBe(40);
    expect(result.payments).toHaveLength(20_000);
    expect(result.payments.reduce((sum, row) => sum + row.amount!, 0)).toBe(
      20_000
    );
  });

  it("rejects over 20,000 events rather than showing partial totals", async () => {
    let count = 0;
    await expect(
      read(
        ranges(),
        fixtureOptions(
          fixture(() => {
            const ids = Array.from(
              { length: 500 },
              (_, i) => `PM_${count * 500 + i}`
            );
            count++;
            return page(
              ids.map(id => event(id)),
              ids.map(id => payment(id)),
              `CURSOR_${count}`
            );
          })
        )
      )
    ).rejects.toThrow(/^too_many_events$/);
    expect(count).toBe(41);
  });

  it.each([
    ["missing events", { meta: { cursors: { after: null } } }],
    ["missing terminal cursor", { events: [] }],
    ["invalid cursor", page([], [], 42 as unknown as string)],
    ["invalid linked collection", { ...page(), linked: { payments: {} } }],
    ["invalid event", page([{ ...event(), action: "confirmed" }])],
    [
      "out of range event",
      page([event("PM_ONE", { created_at: "2026-10-01T00:00:00Z" })]),
    ],
    [
      "normalized calendar timestamp",
      page([event("PM_ONE", { created_at: "2026-11-31T00:00:00Z" })]),
    ],
    [
      "naive timestamp",
      page([event("PM_ONE", { created_at: "2026-11-12T10:00:00" })]),
    ],
    ["missing payment identity", page([event()], [{ amount: 100 }])],
    ["malformed payment", page([event()], [{ ...payment(), description: {} }])],
  ])("rejects %s as invalid evidence", async (_label, body) => {
    await expect(
      read(ranges(), fixtureOptions(fixture(() => body)))
    ).rejects.toThrow(/^invalid_payout_evidence$/);
  });

  it("rejects non-advancing cursor pages", async () => {
    await expect(
      read(
        ranges(),
        fixtureOptions(fixture(() => page([event()], [payment()], "REPEATED")))
      )
    ).rejects.toThrow(/^invalid_payout_evidence$/);
  });

  it("rejects conflicting copies of the same event", async () => {
    await expect(
      read(
        ranges(),
        fixtureOptions(
          fixture(() =>
            page([
              event(),
              event("PM_ONE", { created_at: "2026-11-13T00:00:00Z" }),
            ])
          )
        )
      )
    ).rejects.toThrow(/^invalid_payout_evidence$/);
  });

  it("does not return adapter partial data when a detail fetch failed", async () => {
    const get = fixture(path => {
      if (path.startsWith("/payments/"))
        throw new Error("private transport details");
      return page([event(), event("PM_MISSING")], [payment()]);
    });
    await expect(read(ranges(), fixtureOptions(get))).rejects.toThrow(
      /^provider_unavailable$/
    );
  });

  it("rejects missing-detail identity mismatch", async () => {
    await expect(
      read(
        ranges(),
        fixtureOptions(
          fixture(path =>
            path.startsWith("/payments/")
              ? { payments: payment("PM_WRONG") }
              : page([event()], [])
          )
        )
      )
    ).rejects.toThrow(/^invalid_payout_evidence$/);
  });
});

describe("history availability", () => {
  it("splits at the shared London history floor and never requests archived periods", async () => {
    const floor = londonMidnight(incomeHistoryFloor(NOW));
    const from = new Date(floor.getTime() - 86400_000);
    const to = new Date(floor.getTime() + 86400_000);
    const paths: string[] = [];
    const result = await read(
      [{ from, to }],
      fixtureOptions(
        fixture(path => {
          paths.push(path);
          return page([], []);
        })
      )
    );
    expect(result.unavailableRanges).toEqual([
      { from, to: floor, reason: "history_unavailable" },
    ]);
    expect(
      new URLSearchParams(paths[0].split("?")[1]).get("created_at[gte]")
    ).toBe(floor.toISOString());
  });

  it("returns unavailable for fully archived ranges with no provider calls", async () => {
    const get = vi.fn(fixture(() => page()));
    const result = await read(
      [
        {
          from: new Date("2020-01-01T00:00:00Z"),
          to: new Date("2021-01-01T00:00:00Z"),
        },
      ],
      fixtureOptions(get)
    );
    expect(result.payments).toEqual([]);
    expect(result.unavailableRanges).toHaveLength(1);
    expect(get).not.toHaveBeenCalled();
  });

  it("uses the history floor's BST-aware London midnight", async () => {
    const summer = new Date("2026-12-04T12:00:00Z");
    const floor = londonMidnight(incomeHistoryFloor(summer));
    expect(floor.toISOString()).toBe("2025-06-04T23:00:00.000Z");
    const get = vi.fn(fixture(() => page([], [])));
    await read([{ from: floor, to: new Date(floor.getTime() + 1000) }], {
      ...fixtureOptions(get),
      now: () => summer,
    });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("merges overlapping ranges without repeated provider requests", async () => {
    const get = vi.fn(fixture(() => page()));
    await read([...ranges(), ...ranges()], fixtureOptions(get));
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe("fixed production GET transport and configuration scope", () => {
  it.each([
    [undefined, "https://api.gocardless.com"],
    ["LIVE", "https://api.gocardless.com"],
    ["sandbox", "https://api-sandbox.gocardless.com"],
    ["other", "https://api-sandbox.gocardless.com"],
  ])(
    "uses existing environment semantics for %s with GET, fixed headers and bounded signal",
    async (environment, origin) => {
      vi.stubEnv("GOCARDLESS_ENVIRONMENT", environment);
      fetchMock.mockResolvedValue(response(page()));
      const result = await read(ranges(), productionOptions());
      expect(result.payments).toHaveLength(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [
        string,
        RequestInit,
      ];
      expect(url.startsWith(origin + "/events?")).toBe(true);
      expect(init.method).toBe("GET");
      expect(init.redirect).toBe("error");
      expect(init.headers).toEqual({
        Authorization: "Bearer synthetic-secret-never-a-real-token",
        "GoCardless-Version": "2015-07-06",
        Accept: "application/json",
      });
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.body).toBeUndefined();
    }
  );

  it.each([undefined, "", "   "])(
    "fails closed without a configured token %j",
    async token => {
      vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", token);
      await expect(read(ranges(), productionOptions())).rejects.toThrow(
        /^provider_not_configured$/
      );
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("sanitizes HTTP and transport failures, with no stdout or secrets", async () => {
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    fetchMock.mockRejectedValue(
      new Error("Bearer synthetic-secret-never-a-real-token mysql://private")
    );
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^provider_unavailable$/
    );
    fetchMock.mockResolvedValue(response({ secret: "private" }, false));
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^provider_unavailable$/
    );
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("maps malformed JSON to invalid evidence", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => {
        throw new SyntaxError("private body");
      },
    });
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^invalid_payout_evidence$/
    );
  });

  it("prevents any call when initial authority is denied", async () => {
    guard.mockRejectedValue(new Error("authority_denied"));
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^authority_denied$/
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rechecks authority after a successful request before returning/caching", async () => {
    let revoked = false;
    guard.mockImplementation(async () => {
      if (revoked) throw new Error("authority_revoked");
    });
    fetchMock.mockImplementation(async () => {
      revoked = true;
      return response(page());
    });
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^authority_revoked$/
    );
    revoked = false;
    fetchMock.mockResolvedValue(response(page()));
    await read(ranges(), productionOptions());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("authority revocation outranks request errors even for swallowed detail failures", async () => {
    let revoked = false;
    guard.mockImplementation(async () => {
      if (revoked) throw new Error("authority_revoked");
    });
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/payments/")) {
        revoked = true;
        throw new Error("private failure");
      }
      return response(page([event()], []));
    });
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^authority_revoked$/
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    "GOCARDLESS_ACCESS_TOKEN",
    "GOCARDLESS_ENVIRONMENT",
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])("detects in-flight %s binding rotation", async key => {
    fetchMock.mockImplementation(async () => {
      vi.stubEnv(key, "rotated-offline-binding");
      return response(page());
    });
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^provider_not_configured$/
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("latches a one-time authority denial so adapter workers cannot resume after restoration", async () => {
    let denied = false;
    let observedDenial = false;
    guard.mockImplementation(async () => {
      if (denied && !observedDenial) {
        observedDenial = true;
        denied = false;
        throw new Error("authority_revoked_once");
      }
    });
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/events?"))
        return response(
          page(
            [
              event("PM_A"),
              event("PM_B"),
              event("PM_C"),
              event("PM_D"),
              event("PM_E"),
            ],
            []
          )
        );
      denied = true;
      return response({ payments: payment(url.split("/").at(-1)!) });
    });
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^authority_revoked_once$/
    );
    expect(observedDenial).toBe(true);
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith("PM_E"))
    ).toBe(false);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(5);
  });
});

describe("process-private completed evidence cache", () => {
  beforeEach(() => {
    fetchMock.mockResolvedValue(response(page()));
  });

  it("returns owned clones and checks guard on cache hits", async () => {
    const first = await read(ranges(), productionOptions());
    first.payments[0].amount = 0;
    first.payments.length = 0;
    const before = guard.mock.calls.length;
    const second = await read(ranges(), productionOptions());
    expect(second.payments[0].amount).toBe(12345);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(guard.mock.calls.length).toBeGreaterThan(before);
  });

  it("rejects revoked authority on a warm cache", async () => {
    await read(ranges(), productionOptions());
    guard.mockRejectedValue(new Error("authority_revoked"));
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^authority_revoked$/
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    "GOCARDLESS_ACCESS_TOKEN",
    "GOCARDLESS_ENVIRONMENT",
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])("separates cache on exact %s binding", async key => {
    await read(ranges(), productionOptions());
    vi.stubEnv(key, "changed-offline-binding");
    await read(ranges(), productionOptions());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("revoked token cannot consume a warm cache", async () => {
    await read(ranges(), productionOptions());
    vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", undefined);
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^provider_not_configured$/
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("separates exact range ends rather than rounding injected clocks/ranges", async () => {
    await read(ranges(), productionOptions());
    await read(
      [{ from: FROM, to: new Date(TO.getTime() + 1) }],
      productionOptions()
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("expires after five minutes of monotonic elapsed time", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    vi.setSystemTime(NOW);
    await read(ranges(), productionOptions());
    await vi.advanceTimersByTimeAsync(300_000);
    await read(ranges(), productionOptions());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("has at most twenty-four completed entries", async () => {
    fetchMock.mockResolvedValue(response(page([], [])));
    const window = (offset: number) => [
      { from: FROM, to: new Date(TO.getTime() + offset) },
    ];
    for (let i = 0; i < 25; i++) await read(window(i), productionOptions());
    await read(window(0), productionOptions());
    expect(fetchMock).toHaveBeenCalledTimes(26);
  });

  it("does not cache partial pagination or failures", async () => {
    fetchMock
      .mockResolvedValueOnce(response(page([event()], [payment()], "NEXT")))
      .mockRejectedValueOnce(new Error("private failure"));
    await expect(read(ranges(), productionOptions())).rejects.toThrow(
      /^provider_unavailable$/
    );
    await read(ranges(), productionOptions());
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not cache or share injected fixture evidence", async () => {
    const get = vi.fn(fixture(() => page()));
    await read(ranges(), fixtureOptions(get));
    await read(ranges(), fixtureOptions(get));
    expect(get).toHaveBeenCalledTimes(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("bounded deadlines", () => {
  it("system clock rollback cannot extend the total request budget", async () => {
    await read(ranges(), fixtureOptions(fixture(() => page([], []))));
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    vi.setSystemTime(NOW);
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>(resolve => {
          const number = fetchMock.mock.calls.length;
          setTimeout(() => {
            vi.setSystemTime(new Date(NOW.getTime() - 86_400_000));
            resolve(
              response(
                page(
                  [event(`PM_${number}`)],
                  [payment(`PM_${number}`)],
                  `CURSOR_${number}`
                )
              )
            );
          }, 7000);
        })
    );
    const assertion = expect(
      read(ranges(), productionOptions())
    ).rejects.toThrow(/^provider_timeout$/);
    await vi.advanceTimersByTimeAsync(12000);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("includes a hanging initial guard in the twelve-second total budget", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    vi.setSystemTime(NOW);
    guard.mockImplementation(() => new Promise(() => {}));
    const assertion = expect(
      read(ranges(), productionOptions())
    ).rejects.toThrow(/^provider_timeout$/);
    await vi.advanceTimersByTimeAsync(12000);
    await assertion;
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("includes a hanging post-request guard in the twelve-second total budget", async () => {
    await read(ranges(), fixtureOptions(fixture(() => page([], []))));
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    vi.setSystemTime(NOW);
    let fetched = false;
    fetchMock.mockImplementation(async () => {
      fetched = true;
      return response(page());
    });
    guard.mockImplementation(() =>
      fetched ? new Promise(() => {}) : Promise.resolve()
    );
    const assertion = expect(
      read(ranges(), productionOptions())
    ).rejects.toThrow(/^provider_timeout$/);
    await vi.advanceTimersByTimeAsync(12000);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("bounds injected fixture requests as well as the production transport", async () => {
    await read(ranges(), fixtureOptions(fixture(() => page([], []))));
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    vi.setSystemTime(NOW);
    const assertion = expect(
      read(ranges(), fixtureOptions(fixture(() => new Promise(() => {}))))
    ).rejects.toThrow(/^provider_timeout$/);
    await vi.advanceTimersByTimeAsync(8000);
    await assertion;
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("times out one request after eight seconds and never caches abandoned work", async () => {
    // Warm module loading before fake time/deferred request.
    await read(ranges(), fixtureOptions(fixture(() => page([], []))));
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    vi.setSystemTime(NOW);
    let resolve: (value: Response) => void = () => {};
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>(done => {
          resolve = done;
        })
    );
    const pending = read(ranges(), productionOptions());
    const assertion = expect(pending).rejects.toThrow(/^provider_timeout$/);
    await vi.advanceTimersByTimeAsync(8000);
    await assertion;
    resolve(response(page()));
    await vi.advanceTimersByTimeAsync(0);
    fetchMock.mockResolvedValue(response(page()));
    await read(ranges(), productionOptions());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("enforces a twelve-second total across pages, not per-page budgets", async () => {
    await read(ranges(), fixtureOptions(fixture(() => page([], []))));
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    vi.setSystemTime(NOW);
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>(resolve => {
          const number = fetchMock.mock.calls.length;
          setTimeout(
            () =>
              resolve(
                response(
                  page(
                    [event(`PM_${number}`)],
                    [payment(`PM_${number}`)],
                    `CURSOR_${number}`
                  )
                )
              ),
            7000
          );
        })
    );
    const assertion = expect(
      read(ranges(), productionOptions())
    ).rejects.toThrow(/^provider_timeout$/);
    await vi.advanceTimersByTimeAsync(12000);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("still checks authority after a timeout", async () => {
    await read(ranges(), fixtureOptions(fixture(() => page([], []))));
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    vi.setSystemTime(NOW);
    guard.mockImplementation(async () => {
      if (Date.now() >= NOW.getTime() + 8000)
        throw new Error("authority_revoked");
    });
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const assertion = expect(
      read(ranges(), productionOptions())
    ).rejects.toThrow(/^authority_revoked$/);
    await vi.advanceTimersByTimeAsync(8000);
    await assertion;
  });
});

describe("server-owned reduced total budget", () => {
  it.each([0, -1, NaN, Infinity, -Infinity, "1000", null])(
    "rejects invalid budget %j before any provider read",
    async budgetMs => {
      await expect(
        read(ranges(), {
          ...productionOptions(),
          budgetMs: budgetMs as number,
        })
      ).rejects.toThrow(/^invalid_payout_evidence$/);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(guard).toHaveBeenCalled();
    }
  );

  it("does not let invalid budgets bypass a denied guard", async () => {
    guard.mockRejectedValue(new Error("authority_denied"));
    await expect(
      read(ranges(), { ...productionOptions(), budgetMs: NaN })
    ).rejects.toThrow(/^authority_denied$/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caps an oversized budget at the original twelve-second maximum", async () => {
    await read(ranges(), fixtureOptions(fixture(() => page([], []))));
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>(resolve => {
          const count = fetchMock.mock.calls.length;
          setTimeout(
            () =>
              resolve(
                response(
                  page(
                    [event(`PM_${count}`)],
                    [payment(`PM_${count}`)],
                    `NEXT_${count}`
                  )
                )
              ),
            7000
          );
        })
    );
    const assertion = expect(
      read(ranges(), { ...productionOptions(), budgetMs: 60_000 })
    ).rejects.toThrow(/^provider_timeout$/);
    await vi.advanceTimersByTimeAsync(12_000);
    await assertion;
    expect(performance.now()).toBe(12_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("bounds each request and a hanging initial guard by the reduced budget", async () => {
    await read(ranges(), fixtureOptions(fixture(() => page([], []))));
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const assertion = expect(
      read(ranges(), { ...productionOptions(), budgetMs: 750 })
    ).rejects.toThrow(/^provider_timeout$/);
    await vi.advanceTimersByTimeAsync(750);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    guard.mockImplementation(() => new Promise(() => {}));
    const guardAssertion = expect(
      read(ranges(), { ...productionOptions(), budgetMs: 250 })
    ).rejects.toThrow(/^provider_timeout$/);
    await vi.advanceTimersByTimeAsync(250);
    await guardAssertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not start another cursor page after a reduced budget expires", async () => {
    await read(ranges(), fixtureOptions(fixture(() => page([], []))));
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
    });
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>(resolve => {
          setTimeout(
            () => resolve(response(page([event()], [payment()], "NEXT"))),
            2000
          );
        })
    );
    const assertion = expect(
      read(ranges(), { ...productionOptions(), budgetMs: 1000 })
    ).rejects.toThrow(/^provider_timeout$/);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reuses complete exact-range cache irrespective of the next caller's budget", async () => {
    fetchMock.mockResolvedValue(response(page()));
    await read(ranges(), { ...productionOptions(), budgetMs: 2000 });
    await read(ranges(), { ...productionOptions(), budgetMs: 1000 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
