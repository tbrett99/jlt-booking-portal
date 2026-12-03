import { drizzle } from "drizzle-orm/mysql2";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentEmails } from "../drizzle/schema";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
// No live database module or mail integration is loaded by these query tests.
vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./imap", () => ({
  encryptPassword: vi.fn(),
  decryptPassword: vi.fn(),
}));
import { getAgentEmailLog } from "./crm-db";

type Query = { sql: string; params: unknown[] };

function syntheticDb() {
  const builder = drizzle.mock();
  const reads: Query[] = [];
  const rows: (typeof agentEmails.$inferSelect)[] = [];
  const forbidden = vi.fn(() => {
    throw new Error("Email-log queries must only read");
  });
  const db = {
    insert: forbidden,
    update: forbidden,
    delete: forbidden,
    execute: forbidden,
    transaction: forbidden,
    select: vi.fn((fields?: Record<string, unknown>) => {
      let query: any = fields
        ? builder.select(fields as any)
        : builder.select();
      const chain: Record<string, any> = {};
      for (const method of ["from", "where", "orderBy", "limit", "offset"]) {
        chain[method] = (...args: unknown[]) => {
          query = query[method](...args);
          return chain;
        };
      }
      chain.then = (
        resolve: (result: unknown) => unknown,
        reject: (error: unknown) => unknown
      ) => {
        reads.push(query.toSQL());
        return Promise.resolve(fields ? [{ count: "61" }] : rows).then(
          resolve,
          reject
        );
      };
      return chain;
    }),
  };
  mocks.getDb.mockResolvedValue(db);
  return { reads, rows, forbidden };
}

function where(query: Query) {
  return query.sql.split(" where ")[1]?.split(" order by ")[0];
}

const failureWhere =
  "(`agent_emails`.`triggerKey` = ? or left(`agent_emails`.`triggerKey`, ?) = ? or (`agent_emails`.`triggerKey` = ? and (`agent_emails`.`subject` like ? or `agent_emails`.`subject` like ?)))";
const failureBindings = [
  "gc_payment_failed",
  "gc_payment_failed_strike_".length,
  "gc_payment_failed_strike_",
  "membership_payment_outbox",
  "Membership Payment Failed — Attempt %",
  "Membership Payment Charged Back — Attempt %",
];

beforeEach(() => vi.resetAllMocks());

describe("getAgentEmailLog Payment Failed filter (compiled SQL, no database)", () => {
  it("matches legacy keys and literal strike prefixes, gating canonical failures by key AND known subject prefixes", async () => {
    const mock = syntheticDb();
    const result = await getAgentEmailLog({ triggerKey: "gc_payment_failed" });
    expect(mock.reads).toHaveLength(2);
    for (const query of mock.reads) expect(where(query)).toBe(failureWhere);
    expect(mock.reads[0].params).toEqual(failureBindings);
    expect(mock.reads[1].params).toEqual([...failureBindings, 50]);
    expect(mock.reads[1].sql).toContain(
      "order by `agent_emails`.`sentAt` desc limit ?"
    );
    expect(result).toEqual({ rows: mock.rows, total: 61 });
    expect(mock.forbidden).not.toHaveBeenCalled();
  });

  it("does not broaden canonical matching to receipts, arbitrary subject text, or resend keys", async () => {
    const mock = syntheticDb();
    await getAgentEmailLog({ triggerKey: "gc_payment_failed" });
    // The exact predicate guards both subject alternatives behind canonical-key equality.
    // Prefixes are anchored (not %contains%); the receipt subject cannot match either.
    expect(where(mock.reads[0])).toBe(failureWhere);
    expect(mock.reads[0].params).toEqual(failureBindings);
    expect(mock.reads[0].params).not.toContain(
      "JLT Group — Membership Payment Confirmed"
    );
    expect(mock.reads[0].params).not.toContain("membership_payment_outbox%");
    expect(mock.reads[0].params).not.toContain("gc_payment_failed_strike_%");
    expect(mock.reads[0].params).not.toContain("resend:gc_payment_failed");
  });

  it("ANDs search and user restrictions outside the grouped failures and preserves pagination", async () => {
    const mock = syntheticDb();
    const search = "O'Hara' OR 1=1 --";
    await getAgentEmailLog({
      triggerKey: "gc_payment_failed",
      search,
      userId: 42,
      limit: 7,
      offset: 14,
    });
    const searchWhere =
      "(`agent_emails`.`toEmail` like ? or `agent_emails`.`toName` like ? or `agent_emails`.`subject` like ?)";
    const expectedWhere = `(${searchWhere} and ${failureWhere} and \`agent_emails\`.\`userId\` = ?)`;
    for (const query of mock.reads) {
      expect(where(query)).toBe(expectedWhere);
      expect(query.sql).not.toContain(search);
    }
    const expected = [
      `%${search}%`,
      `%${search}%`,
      `%${search}%`,
      ...failureBindings,
      42,
    ];
    expect(mock.reads[0].params).toEqual(expected);
    expect(mock.reads[1].params).toEqual([...expected, 7, 14]);
    expect(mock.reads[1].sql).toMatch(
      /order by `agent_emails`\.`sentAt` desc limit \? offset \?$/
    );
  });

  it("keeps All types unfiltered, including dates/order and default pagination", async () => {
    const mock = syntheticDb();
    await getAgentEmailLog({});
    expect(mock.reads[0].sql).not.toContain(" where ");
    expect(mock.reads[1].sql).not.toContain(" where ");
    expect(mock.reads[0].params).toEqual([]);
    expect(mock.reads[1].params).toEqual([50]);
    expect(mock.reads[1].sql).toContain(
      "order by `agent_emails`.`sentAt` desc"
    );
  });

  it.each([
    ["campaign", "like", "campaign%"],
    ["gc_receipt", "like", "gc_receipt%"],
    ["membership_payment_outbox", "=", "membership_payment_outbox"],
    ["direct", "=", "direct"],
    ["x' OR 1=1 --", "=", "x' OR 1=1 --"],
  ])(
    "preserves the existing %s category behavior and bound values",
    async (triggerKey, operator, binding) => {
      const mock = syntheticDb();
      await getAgentEmailLog({ triggerKey });
      expect(where(mock.reads[0])).toBe(
        `\`agent_emails\`.\`triggerKey\` ${operator} ?`
      );
      expect(mock.reads[0].params).toEqual([binding]);
      expect(mock.reads[0].sql).not.toContain(binding);
      expect(mock.reads[1].params).toEqual([binding, 50]);
    }
  );

  it("returns an empty result when the database is unavailable", async () => {
    mocks.getDb.mockResolvedValue(null);
    expect(await getAgentEmailLog({ triggerKey: "gc_payment_failed" })).toEqual(
      { rows: [], total: 0 }
    );
  });
});
