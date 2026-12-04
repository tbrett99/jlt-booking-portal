import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as growthAnalysis from "../shared/management-hq-membership-growth";
import {
  readHqPortalPeople,
  HQ_PEOPLE_LIMITS,
  type HqPeopleDirectoryRow,
} from "./management-hq-portal-people";
import { readFileSync } from "node:fs";

const now = new Date("2026-12-04T16:00:00.000Z");
const row = (
  userId: number,
  dateJoined: string | null
): HqPeopleDirectoryRow => ({
  userId,
  dateJoined,
  uniqueAgentId: `SYN-${userId}`,
  name: `Synthetic person ${userId}`,
  membershipTier: "Business Class",
  agentStatus: "active",
  portalStatus: "active",
  teamId: null,
  linkedTeamId: null,
  teamTier: null,
});
const input = { year: 2026, month: 12 };
function dbWith(results: Array<unknown[] | Error | "hung">) {
  let n = 0;
  const calls: Array<{
    selected: Record<string, unknown>;
    limit?: number;
    where?: string;
    params?: unknown[];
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
        where: (clause: any) => {
          const sql = new MySqlDialect().sqlToQuery(clause);
          call.where = sql.sql;
          call.params = sql.params;
          return q;
        },
        limit: (limit: number) => {
          call.limit = limit;
          return q;
        },
        then: (resolve: any, reject: any) =>
          (result === "hung"
            ? new Promise(() => {})
            : result instanceof Error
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
const options = (db: any, guard = vi.fn(async () => {})) => ({
  db,
  guard,
  now: () => now,
});
beforeAll(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(process.env[key]).toBeUndefined();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("real bounded people reader → strict optional growth DTO", () => {
  it("reuses the one directory, keeps selected status-event definitions/range and emits a valid DTO", async () => {
    const { db, calls } = dbWith([
      [
        row(1, "2026-12-04"),
        row(2, "2026-11-04"),
        row(3, "2026-11-30"),
        row(4, null),
      ],
      [
        {
          id: 1,
          userId: 1,
          fromStatus: "active",
          toStatus: "cancelled",
          createdAt: "2026-12-02T00:00:00Z",
        },
      ],
      [],
    ]);
    const value = await readHqPortalPeople(input, options(db));
    expect(value.growth?.status).toBe("available");
    expect(
      growthAnalysis.hqMembershipGrowthSchema.safeParse(value.growth?.data)
        .success
    ).toBe(true);
    expect(value.growth?.data?.joined).toMatchObject({
      current: 1,
      previous: 1,
      change: 0,
      previousToExclusive: "2026-11-05",
    });
    expect(value.growth?.data?.joined.current).toBe(
      value.movements.data?.joinedPersons
    );
    expect(value.movements.data).toMatchObject({
      cancellationEvents: 1,
      cancellationPersons: 1,
      comparison: null,
    });
    expect(calls.map(c => c.limit)).toEqual([5001, 10001, 10001]);
    expect(db.select).toHaveBeenCalledTimes(3);
    expect(calls[1].where).toContain("('in_notice','cancelled')");
    expect(calls[1].params).toContain("2026-12-01 00:00:00.000");
    expect(calls[1].params).toContain("2026-12-04 16:00:00.000");
    expect(
      calls.every(
        c =>
          c.where?.includes("agent_record_merges") &&
          c.where.includes("merged_into:%")
      )
    ).toBe(true);
    expect(calls[0].params).toContain("agent");
    for (const c of calls)
      expect(Object.keys(c.selected).join(" ")).not.toMatch(
        /email|notes|answers|password|payment|metadata/i
      );
  });
  it("keeps growth joins available if status events fail or exceed their existing cap", async () => {
    for (const events of [
      new Error("synthetic event failure"),
      Array.from({ length: HQ_PEOPLE_LIMITS.events + 1 }, () => ({})),
    ]) {
      const { db } = dbWith([[row(1, "2026-12-04")], events, []]);
      const value = await readHqPortalPeople(input, options(db));
      expect(value.movements.status).toBe("unavailable");
      expect(value.growth?.data?.joined.current).toBe(1);
      expect(value.membership.status).toBe("available");
      expect(value.learning.status).toBe("available");
      expect(db.select).toHaveBeenCalledTimes(3);
    }
  });
  it("preserves base sources on pure optional growth failures and does not leak internal errors", async () => {
    vi.spyOn(growthAnalysis, "buildHqMembershipGrowth").mockImplementation(
      () => {
        throw new Error("synthetic private analysis detail");
      }
    );
    const { db } = dbWith([[row(1, "2026-12-04")], [], []]);
    const value = await readHqPortalPeople(input, options(db));
    expect(value.growth).toEqual({
      status: "unavailable",
      data: null,
      reason: "SOURCE_UNAVAILABLE",
    });
    expect(value.membership.status).toBe("available");
    expect(value.movements.data?.joinedPersons).toBe(1);
    expect(value.newMembers.data?.total).toBe(1);
    expect(value.learning.status).toBe("available");
    expect(JSON.stringify(value)).not.toContain("private analysis detail");
    expect(db.select).toHaveBeenCalledTimes(3);
  });
  it("drops only optional analysis if it would breach the existing response byte ceiling", async () => {
    // Fault injection proves the last response guard protects base sections even
    // if a future analysis implementation accidentally returns oversized data.
    vi.spyOn(growthAnalysis, "buildHqMembershipGrowth").mockReturnValue({
      warnings: ["x".repeat(65537)],
    } as any);
    const { db } = dbWith([[row(1, "2026-12-04")], [], []]);
    const value = await readHqPortalPeople(input, options(db));
    expect(value).not.toHaveProperty("growth");
    expect(value.membership.status).toBe("available");
    expect(value.movements.data?.joinedPersons).toBe(1);
    expect(Buffer.byteLength(JSON.stringify(value))).toBeLessThanOrEqual(65536);
  });
  it("future selection keeps current mix but no future recorded joins, comparison or extra event query", async () => {
    const { db } = dbWith([[row(1, "2027-01-02"), row(2, null)], []]);
    const value = await readHqPortalPeople(
      { year: 2027, month: 1 },
      options(db)
    );
    expect(value.growth?.data?.joined).toMatchObject({
      current: 0,
      previous: null,
      change: null,
      basis: "unavailable",
    });
    expect(value.growth?.data?.mix).toEqual([
      { tier: "Business Class", count: 2 },
    ]);
    expect(value.movements.reason).toBe("PERIOD_NOT_STARTED");
    expect(db.select).toHaveBeenCalledTimes(2);
  });
  it("directory failure/cap withholds growth, never sampled zeroes, and makes no further queries", async () => {
    for (const directory of [
      new Error("synthetic unavailable"),
      Array.from({ length: 5001 }, (_, i) => row(i + 1, null)),
    ]) {
      const { db } = dbWith([directory]);
      const value = await readHqPortalPeople(input, options(db));
      expect(value.growth).toEqual(value.membership);
      expect(value.growth?.data).toBeNull();
      expect(db.select).toHaveBeenCalledOnce();
    }
  });
  it("preserves source read deadline, does not retry a hung directory or create comparison queries", async () => {
    vi.useFakeTimers();
    const { db } = dbWith(["hung"]);
    const promise = readHqPortalPeople(input, options(db));
    await vi.advanceTimersByTimeAsync(10001);
    const value = await promise;
    expect(value.growth).toEqual({
      status: "unavailable",
      data: null,
      reason: "SOURCE_UNAVAILABLE",
    });
    expect(value.membership.status).toBe("unavailable");
    expect(db.select).toHaveBeenCalledOnce();
  });
  it("rejects a latched growth-stage authorization loss rather than downgrading it to optional unavailable", async () => {
    const build = growthAnalysis.buildHqMembershipGrowth;
    let revoked = false;
    vi.spyOn(growthAnalysis, "buildHqMembershipGrowth").mockImplementation(
      (...args) => {
        const value = build(...args);
        revoked = true;
        return value;
      }
    );
    const error = new Error("REVOKED");
    const { db } = dbWith([[row(1, "2026-12-04")], [], []]);
    let callsAfterLoss = 0;
    await expect(
      readHqPortalPeople(
        input,
        options(
          db,
          vi.fn(async () => {
            if (revoked && ++callsAfterLoss === 1) throw error;
          })
        )
      )
    ).rejects.toBe(error);
    expect(callsAfterLoss).toBe(2); // guard remains denied even if the next callback succeeds
    expect(db.select).toHaveBeenCalledTimes(3);
  });
  it("keeps joins/mix analysis pure and the original read deadline, guard and byte checks in place", () => {
    const source = readFileSync(
      new URL("../shared/management-hq-membership-growth.ts", import.meta.url),
      "utf8"
    );
    expect(source).not.toMatch(
      /fetch\(|axios|\.select\(|\.insert\(|\.update\(|getDb\(|gocardless|from ["'].*server/
    );
    const reader = readFileSync(
      new URL("./management-hq-portal-people.ts", import.meta.url),
      "utf8"
    );
    expect(reader).toContain("hqReadDeadline<T[]>");
    expect(reader).toContain("if (denied) throw denied.error");
    expect(reader).toContain(
      'Buffer.byteLength(JSON.stringify(result), "utf8") > 65536'
    );
  });
});
