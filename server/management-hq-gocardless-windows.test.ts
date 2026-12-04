import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  incomeHistoryFloor,
  londonMidnight,
} from "../shared/gocardless-income-report";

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
      throw new Error("Database forbidden in offline coordinator tests");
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
const range = (from: string, to: string) => ({
  from: new Date(from),
  to: new Date(to),
});
const november = () => range("2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z");
const quarter = () =>
  range("2026-10-01T00:00:00+01:00", "2027-01-01T00:00:00Z");
let read: typeof import("./management-hq-gocardless-windows").readHqGoCardlessWindows;
let provider: typeof import("./management-hq-gocardless").readHqGoCardlessPayments;
let guard: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;
const options = () => ({ guard, now: () => NOW });
const page = (
  events: unknown[] = [],
  payments: unknown[] = [],
  after: string | null = null
) => ({
  events,
  linked: { payments },
  meta: { cursors: { after } },
});
const response = (body: unknown, ok = true) =>
  ({ ok, json: async () => body }) as Response;
const query = (url: string) => new URL(url).searchParams;
const fetchedRange = (url: string) => ({
  from: new Date(query(url).get("created_at[gte]")!),
  to: new Date(query(url).get("created_at[lt]")!),
});
const evidence = (
  url: string,
  count = 1,
  idPrefix?: string,
  amount: unknown = 12345,
  after: string | null = null
) => {
  const from = query(url).get("created_at[gte]")!;
  const prefix = idPrefix ?? from.replace(/[^0-9]/g, "");
  const ids = Array.from({ length: count }, (_, i) => `PM_${prefix}_${i}`);
  return page(
    ids.map(id => ({
      id: `EV_${id}`,
      resource_type: "payments",
      action: "paid_out",
      created_at: new Date(Date.parse(from) + 1000).toISOString(),
      links: { payment: id, payout: "PO_SAFE" },
    })),
    ids.map(id => ({
      id,
      amount,
      currency: "GBP",
      status: "paid_out",
      links: { payout: "PO_SAFE" },
      description: "private payer",
      metadata: { identity: "private" },
    })),
    after
  );
};
const fakeTime = () => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
  });
  vi.setSystemTime(NOW);
};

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
  vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", "offline-synthetic-token");
  vi.stubEnv("GOCARDLESS_ENVIRONMENT", "live");
  guard = vi.fn(async () => {});
  fetchMock = vi.fn(async () => {
    throw new Error("Unexpected offline mocked fetch");
  });
  vi.stubGlobal("fetch", fetchMock);
  provider = (await import("./management-hq-gocardless"))
    .readHqGoCardlessPayments;
  read = (await import("./management-hq-gocardless-windows"))
    .readHqGoCardlessWindows;
  // Load the existing adapter before fake clocks, without using its transport
  // or populating the production cache.
  await provider([november()], {
    ...options(),
    get: async <T>() => page() as T,
  });
  guard.mockClear();
});
afterEach(() => {
  expect(forbidden.db).not.toHaveBeenCalled();
  expect(forbidden.provider).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("exact London calendar windows", () => {
  it("withholds every historical-payout conflict owner on cold and completed-cache reads", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const { from, to } = fetchedRange(url);
      const events = [
        ["EV_NOV", "2026-11-01T00:00:01Z", "PO_FIRST"],
        ["EV_DEC", "2026-12-01T00:00:01Z", "PO_DIFFERENT"],
      ]
        .filter(([, at]) => new Date(at) >= from && new Date(at) < to)
        .map(([id, created_at, payout]) => ({
          id,
          created_at,
          resource_type: "payments",
          action: "paid_out",
          links: { payment: "PM_SAME", payout },
        }));
      return response(
        page(events, [
          {
            id: "PM_SAME",
            amount: 12345,
            currency: "GBP",
            status: "paid_out",
            links: {},
          },
        ])
      );
    });
    const ranges = [range("2026-11-01T00:00:00Z", "2026-12-04T00:00:00Z")];
    const original = await provider(ranges, options());
    expect(original.payments[0].amount).toBeNull();
    const split = await read(ranges, options());
    expect(split.payments).toEqual([]);
    expect(split.unavailableRanges).toHaveLength(2);
    expect(
      split.unavailableRanges.every(
        value => value.reason === "invalid_payout_evidence"
      )
    ).toBe(true);
    const count = fetchMock.mock.calls.length;
    const cached = await read(ranges, options());
    expect(cached).toEqual(split);
    expect(fetchMock).toHaveBeenCalledTimes(count);
    expect(JSON.stringify(cached)).not.toMatch(/PO_FIRST|PO_DIFFERENT/);
  });

  it.each(["same", "missing", "blank", "one-missing"] as const)(
    "preserves %s historical-payout evidence and cache parity without current payment payout links",
    async mode => {
      fetchMock.mockImplementation(async (url: string) => {
        const { from } = fetchedRange(url);
        const payout =
          mode === "same" ||
          (mode === "one-missing" && from.getUTCMonth() === 11)
            ? "PO_SAME"
            : mode === "blank"
              ? " "
              : undefined;
        return response(
          page(
            [
              {
                id: `EV_${from.getUTCMonth()}`,
                resource_type: "payments",
                action: "paid_out",
                created_at: new Date(from.getTime() + 1000).toISOString(),
                links: {
                  payment: "PM_SAME",
                  ...(payout === undefined ? {} : { payout }),
                },
              },
            ],
            [
              {
                id: "PM_SAME",
                amount: 12345,
                currency: "GBP",
                status: "paid_out",
                links: {},
              },
            ]
          )
        );
      });
      const ranges = [range("2026-11-01T00:00:00Z", "2026-12-04T00:00:00Z")];
      const result = await read(ranges, options());
      if (mode === "one-missing") {
        expect(result.payments).toEqual([]);
        expect(result.unavailableRanges).toHaveLength(2);
        expect(
          result.unavailableRanges.every(
            value => value.reason === "invalid_payout_evidence"
          )
        ).toBe(true);
      } else {
        expect(result.unavailableRanges).toEqual([]);
        expect(result.payments).toHaveLength(1);
        expect(result.payments[0].amount).toBe(mode === "same" ? 12345 : null);
        expect(result.payments[0].occurredAt).toBe("2026-11-01T00:00:01.000Z");
        expect(Reflect.ownKeys(result.payments[0]).sort()).toEqual([
          "amount",
          "currency",
          "occurredAt",
          "paymentId",
        ]);
      }
      const count = fetchMock.mock.calls.length;
      expect(await read(ranges, options())).toEqual(result);
      expect(fetchMock).toHaveBeenCalledTimes(count);
      expect(JSON.stringify(result)).not.toMatch(
        /PO_SAME|fingerprint|payoutId/
      );
    }
  );

  it("normalizes overlapping union, retains comparison fragment ends, and reads newest first", async () => {
    fetchMock.mockResolvedValue(response(page()));
    const result = await read(
      [
        range("2026-03-15T10:12:13.456Z", "2026-05-01T00:00:00+01:00"),
        range("2026-03-15T10:12:13.456Z", "2026-04-12T10:12:13.456Z"),
        range("2026-04-01T00:00:00+01:00", "2026-04-12T10:12:13.456Z"),
      ],
      options()
    );
    expect(result).toEqual({ payments: [], unavailableRanges: [] });
    expect(fetchMock.mock.calls.map(([url]) => fetchedRange(url))).toEqual([
      range("2026-04-12T10:12:13.456Z", "2026-04-30T23:00:00Z"),
      range("2026-03-31T23:00:00Z", "2026-04-12T10:12:13.456Z"),
      range("2026-03-15T10:12:13.456Z", "2026-03-31T23:00:00Z"),
    ]);
  });

  it("uses exact BST spring/autumn month boundaries rather than fixed UTC durations", async () => {
    fetchMock.mockResolvedValue(response(page()));
    await read(
      [
        range("2026-03-01T00:00:00Z", "2026-05-01T00:00:00+01:00"),
        range("2026-09-01T00:00:00+01:00", "2026-11-01T00:00:00Z"),
      ],
      options()
    );
    expect(fetchMock.mock.calls.map(([url]) => fetchedRange(url))).toEqual([
      range("2026-09-30T23:00:00Z", "2026-11-01T00:00:00Z"),
      range("2026-08-31T23:00:00Z", "2026-09-30T23:00:00Z"),
      range("2026-03-31T23:00:00Z", "2026-04-30T23:00:00Z"),
      range("2026-03-01T00:00:00Z", "2026-03-31T23:00:00Z"),
    ]);
  });

  it("does not bridge disjoint comparison fragments", async () => {
    fetchMock.mockResolvedValue(response(page()));
    const fragments = [
      range("2026-11-01T00:00:00Z", "2026-11-04T12:00:00Z"),
      range("2026-11-10T00:00:00Z", "2026-11-15T00:00:00Z"),
    ];
    await read(fragments, options());
    expect(fetchMock.mock.calls.map(([url]) => fetchedRange(url))).toEqual(
      [...fragments].reverse()
    );
  });

  it("does not fetch archived evidence or fabricate a successful zero", async () => {
    const archived = range("2020-01-01T00:00:00Z", "2021-01-01T00:00:00Z");
    const result = await read([archived], options());
    expect(result).toEqual({
      payments: [],
      unavailableRanges: [{ ...archived, reason: "history_unavailable" }],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("splits the archive floor at its exact London BST midnight", async () => {
    fetchMock.mockResolvedValue(response(page()));
    const floor = londonMidnight(incomeHistoryFloor(NOW));
    expect(floor.toISOString()).toBe("2025-06-04T23:00:00.000Z");
    const from = new Date(floor.getTime() - 1000);
    const to = new Date(floor.getTime() + 1000);
    const result = await read([{ from, to }], options());
    expect(result.unavailableRanges).toEqual([
      { from, to: floor, reason: "history_unavailable" },
    ]);
    expect(fetchedRange(fetchMock.mock.calls[0][0])).toEqual({
      from: floor,
      to,
    });
  });

  it("validates ranges before fetching and still performs the final authority check", async () => {
    await expect(
      read([range("invalid", "2026-12-01")], options())
    ).rejects.toThrow(/^invalid_payout_evidence$/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(guard.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("bounded complete-window reads", () => {
  it("replaces the old annual twelve-second timeout with parallel month success inside twenty seconds", async () => {
    fakeTime();
    let annualCursor = 0;
    fetchMock.mockImplementation(
      (url: string) =>
        new Promise<Response>(resolve => {
          const { from, to } = fetchedRange(url);
          const annual = to.getTime() - from.getTime() > 32 * 86400_000;
          const cursor = annual ? ++annualCursor : 0;
          setTimeout(
            () =>
              resolve(
                response(
                  evidence(
                    url,
                    1,
                    annual ? `ANNUAL_${cursor}` : undefined,
                    12345,
                    annual ? `NEXT_${cursor}` : null
                  )
                )
              ),
            3500
          );
        })
    );
    const annual = [range("2025-12-01T00:00:00Z", "2027-01-01T00:00:00Z")];
    const old = expect(provider(annual, options())).rejects.toThrow(
      /^provider_timeout$/
    );
    await vi.advanceTimersByTimeAsync(12_000);
    await old;
    fetchMock.mockClear();
    const start = performance.now();
    const pending = read(annual, options());
    await vi.advanceTimersByTimeAsync(17_500);
    const result = await pending;
    expect(result.unavailableRanges).toEqual([]);
    expect(result.payments).toHaveLength(13);
    expect(performance.now() - start).toBe(17_500);
    expect(fetchMock).toHaveBeenCalledTimes(13);
  });

  it("never launches more than three concurrent windows", async () => {
    fakeTime();
    let active = 0,
      maximum = 0;
    fetchMock.mockImplementation(
      (url: string) =>
        new Promise<Response>(resolve => {
          maximum = Math.max(maximum, ++active);
          setTimeout(() => {
            active--;
            resolve(response(evidence(url)));
          }, 100);
        })
    );
    const pending = read(
      [range("2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z")],
      options()
    );
    await vi.advanceTimersByTimeAsync(400);
    expect((await pending).unavailableRanges).toEqual([]);
    expect(maximum).toBe(3);
    expect(active).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(12);
  });

  it("one timed-out month does not hide complete neighboring months or leak partial pages", async () => {
    fakeTime();
    fetchMock.mockImplementation(async (url: string) => {
      if (query(url).get("created_at[gte]") === "2026-11-01T00:00:00.000Z") {
        if (query(url).has("after")) return new Promise(() => {});
        return response(evidence(url, 1, "PARTIAL", 99999, "NEXT"));
      }
      return response(evidence(url));
    });
    const pending = read([quarter()], options());
    await vi.advanceTimersByTimeAsync(8000);
    const result = await pending;
    expect(result.payments).toHaveLength(2);
    expect(result.payments.some(p => p.paymentId.includes("PARTIAL"))).toBe(
      false
    );
    expect(result.unavailableRanges).toEqual([
      { ...november(), reason: "provider_timeout" },
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /private|offline-synthetic-token|metadata|description/
    );
  });

  it.each([
    ["http", "provider_unavailable"],
    ["malformed", "invalid_payout_evidence"],
    ["transport", "provider_unavailable"],
  ])(
    "maps %s to a safe reason without erasing another month",
    async (mode, expected) => {
      fetchMock.mockImplementation(async (url: string) => {
        if (query(url).get("created_at[gte]")!.startsWith("2026-11")) {
          if (mode === "http")
            return response({ credential: "private" }, false);
          if (mode === "malformed") return response({ events: "private" });
          throw new Error(
            "Bearer offline-synthetic-token private identity mysql://private"
          );
        }
        return response(evidence(url));
      });
      const result = await read([quarter()], options());
      expect(result.payments).toHaveLength(2);
      expect(result.unavailableRanges).toEqual([
        { ...november(), reason: expected },
      ]);
      expect(JSON.stringify(result)).not.toMatch(
        /private|Bearer|mysql|offline-synthetic-token/
      );
    }
  );

  it("marks unconfigured provider windows unavailable rather than successful empty totals", async () => {
    vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", undefined);
    const result = await read([november()], options());
    expect(result).toEqual({
      payments: [],
      unavailableRanges: [{ ...november(), reason: "provider_not_configured" }],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not turn missing monetary evidence into zero", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      response(evidence(url, 1, undefined, null))
    );
    const result = await read([november()], options());
    expect(result.unavailableRanges).toEqual([]);
    expect(result.payments[0].amount).toBeNull();
  });

  it("applies the 20,000 aggregate cap to complete windows without truncating one", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const cursor = Number(query(url).get("after") ?? 0);
      const month = query(url)
        .get("created_at[gte]")!
        .replace(/[^0-9]/g, "");
      return response(
        evidence(
          url,
          500,
          `${month}_${cursor}`,
          1,
          cursor < 20 ? String(cursor + 1) : null
        )
      );
    });
    const result = await read(
      [range("2026-11-01T00:00:00Z", "2027-01-01T00:00:00Z")],
      options()
    );
    expect(result.payments).toHaveLength(10_500);
    expect(result.unavailableRanges).toEqual([
      { ...november(), reason: "too_many_events" },
    ]);
    expect(result.payments.every(p => p.occurredAt.startsWith("2026-12"))).toBe(
      true
    );
  });

  it("accepts exactly 20,000 aggregate payments", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const cursor = Number(query(url).get("after") ?? 0);
      const month = query(url)
        .get("created_at[gte]")!
        .replace(/[^0-9]/g, "");
      return response(
        evidence(
          url,
          500,
          `${month}_${cursor}`,
          1,
          cursor < 19 ? String(cursor + 1) : null
        )
      );
    });
    const result = await read(
      [range("2026-11-01T00:00:00Z", "2027-01-01T00:00:00Z")],
      options()
    );
    expect(result.payments).toHaveLength(20_000);
    expect(result.unavailableRanges).toEqual([]);
  });

  it("deduplicates identical payments across months using their earliest event", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      response(evidence(url, 1, "SAME"))
    );
    const result = await read([quarter()], options());
    expect(result.payments).toHaveLength(1);
    expect(result.payments[0].occurredAt).toBe("2026-09-30T23:00:01.000Z");
    expect(result.unavailableRanges).toEqual([]);
  });

  it("withholds every owner window of conflicting cross-month copies", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      response(
        evidence(
          url,
          1,
          "SAME",
          query(url).get("created_at[gte]")!.startsWith("2026-11") ? 99 : 1
        )
      )
    );
    const result = await read([quarter()], options());
    expect(result.payments).toEqual([]);
    expect(result.unavailableRanges).toHaveLength(3);
    expect(
      result.unavailableRanges.every(
        r => r.reason === "invalid_payout_evidence"
      )
    ).toBe(true);
  });
});

describe("twenty-second monotonic scheduling deadline", () => {
  it("caps late launched readers to remaining time and never fetches queued or next pages after twenty seconds", async () => {
    fakeTime();
    const starts: number[] = [];
    fetchMock.mockImplementation(
      (url: string) =>
        new Promise<Response>(resolve => {
          starts.push(performance.now());
          setTimeout(
            () =>
              resolve(
                response(
                  evidence(
                    url,
                    1,
                    `AT_${performance.now()}_${starts.length}`,
                    1,
                    `NEXT_${starts.length}`
                  )
                )
              ),
            7000
          );
        })
    );
    const pending = read(
      [range("2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z")],
      options()
    );
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await pending;
    expect(performance.now()).toBe(20_000);
    expect(starts).toEqual([0, 0, 0, 7000, 7000, 7000, 12000, 12000, 12000]);
    expect(result.payments).toEqual([]);
    expect(result.unavailableRanges).toHaveLength(12);
    expect(
      result.unavailableRanges.every(r => r.reason === "provider_timeout")
    ).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toHaveLength(9);
  });

  it("retains a completed month with asynchronous guard I/O while other windows exhaust provider time", async () => {
    fakeTime();
    const starts: number[] = [];
    guard.mockImplementation(
      () => new Promise<void>(resolve => setTimeout(resolve, 5))
    );
    fetchMock.mockImplementation((url: string) => {
      starts.push(performance.now());
      if (fetchedRange(url).from.toISOString().startsWith("2026-12"))
        return Promise.resolve(response(evidence(url)));
      return new Promise<Response>(resolve =>
        setTimeout(
          () =>
            resolve(
              response(
                evidence(
                  url,
                  1,
                  `PM_${starts.length}_${performance.now()}`,
                  1,
                  `NEXT_${starts.length}`
                )
              )
            ),
          7000
        )
      );
    });
    let finishedAt = Infinity;
    const pending = read([range("2026-01-01", "2027-01-01")], options()).then(
      result => {
        finishedAt = performance.now();
        return result;
      }
    );
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await pending;
    expect(result.payments).toHaveLength(1);
    expect(result.payments[0].occurredAt).toMatch(/^2026-12/);
    expect(result.unavailableRanges).toHaveLength(11);
    expect(
      result.unavailableRanges.every(r => r.reason === "provider_timeout")
    ).toBe(true);
    expect(finishedAt).toBeLessThanOrEqual(20_000);
    expect(starts.every(time => time < 19_000)).toBe(true);
    const count = starts.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(starts).toHaveLength(count);
  });

  it("wall clock rollback cannot extend scheduling or launched read deadlines", async () => {
    fakeTime();
    fetchMock.mockImplementation(
      (url: string) =>
        new Promise<Response>(resolve => {
          setTimeout(() => {
            vi.setSystemTime(new Date("2020-01-01T00:00:00Z"));
            resolve(
              response(
                evidence(
                  url,
                  1,
                  `${performance.now()}_${fetchMock.mock.calls.length}`,
                  1,
                  `NEXT_${fetchMock.mock.calls.length}`
                )
              )
            );
          }, 7000);
        })
    );
    const pending = read(
      [range("2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z")],
      options()
    );
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await pending).unavailableRanges).toHaveLength(12);
    expect(performance.now()).toBe(20_000);
    expect(fetchMock).toHaveBeenCalledTimes(9);
  });

  it("does not start a read if the pre-window guard consumes the whole budget", async () => {
    fakeTime();
    guard
      .mockImplementationOnce(async () => {})
      .mockImplementation(
        () => new Promise<void>(resolve => setTimeout(resolve, 20_000))
      );
    const assertion = expect(read([quarter()], options())).rejects.toThrow(
      /^provider_timeout$/
    );
    await vi.advanceTimersByTimeAsync(20_000);
    await assertion;
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("bounds a hanging initial guard by twenty seconds", async () => {
    fakeTime();
    guard.mockImplementation(() => new Promise(() => {}));
    const assertion = expect(read([november()], options())).rejects.toThrow(
      /^provider_timeout$/
    );
    await vi.advanceTimersByTimeAsync(20_000);
    await assertion;
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("authority latching and complete-only private cache reuse", () => {
  it.each([
    "GOCARDLESS_ACCESS_TOKEN",
    "GOCARDLESS_ENVIRONMENT",
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])(
    "rejects the whole coordinator on %s rotation between windows even after restoration",
    async key => {
      const original = process.env[key];
      let completed = 0;
      let rotated = false;
      let sawDenial = false;
      guard.mockImplementation(async () => {
        // Three initial windows complete. Rotation occurs on the next
        // coordinator guard, before a queued month can capture new bindings.
        if (completed >= 3 && !rotated) {
          rotated = true;
          vi.stubEnv(key, "rotated-private-binding");
        }
      });
      fetchMock.mockImplementation(async (url: string) => {
        completed++;
        return response(evidence(url));
      });
      const pending = read([range("2026-01-01", "2027-01-01")], options());
      await expect(
        pending.catch(error => {
          sawDenial = true;
          vi.stubEnv(key, original);
          throw error;
        })
      ).rejects.toThrow(/^provider_not_configured$/);
      expect(sawDenial).toBe(true);
      expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(3);
      await Promise.resolve();
      expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(3);
    }
  );

  it("rejects the whole coordinator even if a guard error looks like a safe provider reason", async () => {
    guard.mockRejectedValue(new Error("provider_unavailable"));
    await expect(read([quarter()], options())).rejects.toThrow(
      /^provider_unavailable$/
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("latches one denial across workers and prevents queued fetches after restoration", async () => {
    let rejectOnce = false;
    let observed = false;
    const denied = new Error("provider_timeout");
    guard.mockImplementation(async () => {
      if (rejectOnce && !observed) {
        observed = true;
        rejectOnce = false;
        throw denied;
      }
    });
    fetchMock.mockImplementation(async (url: string) => {
      rejectOnce = true;
      return response(evidence(url));
    });
    await expect(
      read([range("2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z")], options())
    ).rejects.toBe(denied);
    expect(observed).toBe(true);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(3);
    await Promise.resolve();
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it("rechecks final authority on an all-archive result", async () => {
    const denied = new Error("final_authority_denied");
    guard.mockResolvedValueOnce(undefined).mockRejectedValue(denied);
    await expect(
      read([range("2020-01-01", "2021-01-01")], options())
    ).rejects.toBe(denied);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reuses all thirteen complete full months across repeated annual-plus-comparison reads", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      response(evidence(url))
    );
    const annual = [range("2025-12-01", "2027-01-01")];
    const first = await read(annual, options());
    first.payments[0].amount = 0;
    first.payments.length = 0;
    const before = guard.mock.calls.length;
    const second = await read(annual, options());
    expect(second.payments).toHaveLength(13);
    expect(second.payments.every(p => p.amount === 12345)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(13);
    expect(guard.mock.calls.length).toBeGreaterThan(before);
  });

  it("recovers only October after a thirteen-window annual comparison read", async () => {
    const october = range("2026-10-01T00:00:00+01:00", "2026-11-01T00:00:00Z");
    let failOctober = true;
    fetchMock.mockImplementation(async (url: string) => {
      if (
        failOctober &&
        fetchedRange(url).from.getTime() === october.from.getTime()
      )
        return response({}, false);
      return response(evidence(url));
    });
    const annual = [range("2025-12-01", "2027-01-01")];
    const first = await read(annual, options());
    expect(first.payments).toHaveLength(12);
    expect(first.unavailableRanges).toEqual([
      { ...october, reason: "provider_unavailable" },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(13);
    failOctober = false;
    const second = await read(annual, options());
    expect(second.payments).toHaveLength(13);
    expect(second.unavailableRanges).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(14);
    expect(fetchedRange(fetchMock.mock.calls[13][0])).toEqual(october);
  });

  it("retries only the previously failed month while retaining successful exact-range cache", async () => {
    let failNovember = true;
    fetchMock.mockImplementation(async (url: string) => {
      if (
        failNovember &&
        query(url).get("created_at[gte]")!.startsWith("2026-11")
      )
        return response({}, false);
      return response(evidence(url));
    });
    expect((await read([quarter()], options())).payments).toHaveLength(2);
    failNovember = false;
    expect((await read([quarter()], options())).payments).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchedRange(fetchMock.mock.calls[3][0])).toEqual(november());
  });

  it("does not share in-flight provider promises across independent callers", async () => {
    fakeTime();
    fetchMock.mockImplementation(
      (url: string) =>
        new Promise<Response>(resolve =>
          setTimeout(() => resolve(response(evidence(url))), 100)
        )
    );
    const first = read([november()], options());
    const second = read([november()], options());
    await vi.advanceTimersByTimeAsync(100);
    expect((await first).payments).toHaveLength(1);
    expect((await second).payments).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await read([november()], options());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("denied authority cannot consume completed monthly cache", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      response(evidence(url))
    );
    await read([november()], options());
    guard.mockRejectedValue(new Error("revoked"));
    await expect(read([november()], options())).rejects.toThrow(/^revoked$/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
