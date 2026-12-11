import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { MySqlDialect, QueryBuilder } from "drizzle-orm/mysql-core";
import { staffCallParticipants, staffCalls } from "../drizzle/schema";
import { staffCallOutcomeDetailInput, staffCallOutcomesInput } from "../shared/staff-call-outcomes";

const f = vi.hoisted(() => ({ db: null as any, getDb: vi.fn(), authorize: vi.fn() }));
vi.mock("./db", () => ({ getDb: f.getDb }));
vi.mock("./staff-calls-service", () => ({
  requireStaffCallActor: (...args: any[]) => f.authorize(...args),
  staffCallsService: {},
}));
// Keep the real procedure/middleware while avoiding unrelated reader dependency trees.
vi.mock("./staff-calls-reporting", () => ({ getStaffCallReport: vi.fn() }));
vi.mock("./staff-calls-briefing", async () => {
  const { z } = await import("zod");
  return { getStaffCallParticipantBriefing: vi.fn(), staffCallParticipantBriefingInput: z.object({}) };
});
import { getStaffCallOutcomeDetail, getStaffCallOutcomes } from "./staff-call-outcomes";
import { staffCallsRouter } from "./staff-calls-router";

const dialect = new MySqlDialect();
const input = { rangeStart: "2026-11-16", rangeEnd: "2026-11-23" };
const now = new Date("2026-11-23T12:00:00.000Z");
const row = {
  callId: 7, participantId: 11, agentId: 21, agentName: "Synthetic agent",
  hostUserId: 9, hostName: "Synthetic host", reasonKey: "onboarding",
  reasonExplanation: null, format: "group", startAt: new Date("2026-11-20T12:00:00Z"),
  endAt: new Date("2026-11-20T12:30:00Z"), callStatus: "booked",
  participantStatus: "active", attendance: "attended", outcome: "completed",
  notesPreview: "Private preview", summaryPreview: "Unshared summary", sharedAt: null,
  missingReport: 0,
};
const totals = {
  participants: 120, attended: 100, completed: 90, followUpRequired: 12,
  missingReports: 5, noShows: 8, total: 120,
};
type Read = {
  columns: Record<string, any>; from?: any; joins: { kind: string; condition: any }[];
  where?: any; order: any[]; group: any[]; limit?: number; offset?: number; sql?: string; params?: unknown[];
};
const choices = [{ id: 9, name: "Synthetic host" }];
function fixture(
  responses: (unknown[] | ((read: Read) => unknown[]))[] = [[totals], [row], []],
  staffChoices: unknown[] = choices
) {
  const reads: Read[] = [];
  const tx: any = {
    select: vi.fn((columns: Record<string, any>) => {
      const read: Read = { columns, joins: [], order: [], group: [] };
      reads.push(read);
      let builder: any = new QueryBuilder().select(columns);
      const query: any = {};
      for (const method of ["from", "innerJoin", "leftJoin", "where", "groupBy", "orderBy", "limit", "offset"]) {
        query[method] = (...args: any[]) => {
          if (method === "from") read.from = args[0];
          else if (method.endsWith("Join")) read.joins.push({ kind: method, condition: args[1] });
          else if (method === "where") read.where = args[0];
          else if (method === "groupBy") read.group = args;
          else if (method === "orderBy") read.order = args;
          else (read as any)[method] = args[0];
          builder = builder[method](...args);
          return query;
        };
      }
      query.then = (resolve: any, reject: any) => {
        const generated = builder.toSQL();
        read.sql = generated.sql;
        read.params = generated.params;
        const response = read.from === staffCalls && Object.keys(columns).join(",") === "id,name"
          ? staffChoices : responses.shift() ?? [];
        return Promise.resolve(typeof response === "function" ? response(read) : response).then(resolve, reject);
      };
      return query;
    }),
  };
  const db: any = { transaction: vi.fn(async (work: any) => work(tx)) };
  f.db = db;
  return { reads, db, tx };
}
function compiled(value: any) { return dialect.sqlToQuery(value); }
function sqlWhere(read: Read) { return compiled(read.where); }

/** Tiny evaluator for generated predicate SQL, only over synthetic values.
 * It intentionally does not run SQL, use a connection, or evaluate source files.
 * Failing on an unsupported token makes predicate regressions visible.
 */
function predicate(expression: any, values: Record<string, unknown>): boolean {
  const generated = compiled(expression);
  let parameter = 0;
  const tokens = generated.sql.match(/`[^`]+`\.`[^`]+`|'(?:''|[^'])*'|\?|>=|<=|<>|!=|=|>|<|\(|\)|,|\b[a-z_]+\b|\d+/gi) ?? [];
  let index = 0;
  const peek = () => tokens[index]?.toLowerCase();
  const eat = (token: string) => {
    if (peek() !== token) throw new Error(`Expected ${token}, got ${peek()} in ${generated.sql}`);
    index++;
  };
  const atom = (): any => {
    const token = tokens[index++];
    if (token === "(") { const result = disjunction(); eat(")"); return result; }
    if (token === "?") return generated.params[parameter++];
    if (token?.startsWith("`")) {
      const key = token.replace(/`/g, "");
      if (!(key in values)) throw new Error(`Missing synthetic value ${key}`);
      return values[key];
    }
    if (token?.startsWith("'")) return token.slice(1, -1).replace(/''/g, "'");
    if (token?.toLowerCase() === "null") return null;
    if (/^\d+$/.test(token ?? "")) return Number(token);
    if (["trim", "coalesce"].includes(token?.toLowerCase())) {
      eat("("); const args = [disjunction()];
      while (peek() === ",") { index++; args.push(disjunction()); }
      eat(")");
      return token.toLowerCase() === "trim" ? String(args[0]).trim() : args.find(value => value != null) ?? null;
    }
    throw new Error(`Unsupported synthetic SQL atom ${token}`);
  };
  const comparison = (): any => {
    const left = atom(); const operator = peek();
    if (operator === "is") {
      index++; const not = peek() === "not"; if (not) index++; eat("null");
      return not ? left !== null : left === null;
    }
    if (["=", "<", ">", ">=", "<=", "<>", "!="].includes(operator ?? "")) {
      index++; const right = atom();
      const normalized = (value: any) => value instanceof Date ? value.toISOString().slice(0, -1).replace("T", " ") : value;
      const a = normalized(left); const b = normalized(right);
      if (a === null || b === null) return false;
      return operator === "=" ? a === b : operator === "<" ? a < b : operator === ">" ? a > b :
        operator === ">=" ? a >= b : operator === "<=" ? a <= b : a !== b;
    }
    return left;
  };
  const conjunction = (): any => {
    let value = comparison();
    while (peek() === "and") { index++; const right = comparison(); value = Boolean(value) && Boolean(right); }
    return value;
  };
  const disjunction = (): any => {
    let value = conjunction();
    while (peek() === "or") { index++; const right = conjunction(); value = Boolean(value) || Boolean(right); }
    return value;
  };
  const result = disjunction();
  if (index !== tokens.length) throw new Error(`Unconsumed generated SQL ${tokens.slice(index).join(" ")}`);
  return Boolean(result);
}
function values(overrides: Record<string, unknown> = {}) {
  return {
    "staff_calls.startAt": row.startAt, "staff_calls.bookedAt": new Date("2026-11-19T09:00:00Z"),
    "staff_calls.endAt": row.endAt, "staff_calls.status": "booked", "staff_calls.hostUserId": 9,
    "staff_calls.reasonKey": "onboarding", "staff_calls.format": "group",
    "staff_call_participants.agentId": 21, "staff_call_participants.status": "active",
    "staff_call_participants.bookedAt": new Date("2026-11-19T09:00:00Z"),
    "staff_call_participants.attendance": "attended", "staff_call_participants.outcome": "completed",
    "staff_call_participants.privateNotes": "Recorded notes", ...overrides,
  };
}
function missingPredicate(read: Read) {
  // Test the exact SQL fragment used by both aggregation and page projection.
  const sql = compiled(read.columns.missingReport);
  const match = sql.sql.match(/^case when (.*) then 1 else 0 end$/s);
  if (!match) throw new Error("Missing SQL CASE projection");
  // A SQL wrapper preserving generated positional parameters, without any DB.
  return { toQuery: () => ({ ...sql, sql: match[1] }) };
}
function caller(authenticated = true) {
  return staffCallsRouter.createCaller({
    user: authenticated ? { id: 47, role: "admin", isActive: true, mustChangePassword: false } : null,
    req: {}, res: {},
  } as any);
}

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(now);
  f.db = null; f.getDb.mockReset(); f.getDb.mockImplementation(async () => f.db);
  f.authorize.mockReset(); f.authorize.mockResolvedValue({ id: 47, isAdmin: true });
});
afterEach(() => vi.useRealTimers());

describe("staff call outcomes authorized snapshot", () => {
  it("checks active administrator authority before, inside, and independently after repeatable read", async () => {
    const x = fixture(); const result = await getStaffCallOutcomes(47, input);
    expect(f.authorize.mock.calls).toEqual([
      [x.db, 47, { manage: true, admin: true }], [x.tx, 47, { manage: true, admin: true }],
      [x.db, 47, { manage: true, admin: true }],
    ]);
    expect(x.db.transaction.mock.calls[0][1]).toEqual({ isolationLevel: "repeatable read" });
    expect(result).toMatchObject({ actorId: 47, asOf: now, timezone: "Europe/London", selection: staffCallOutcomesInput.parse(input) });
    expect(result.staffChoices).toEqual(choices);
    expect(x.reads).toHaveLength(4);
  });
  it.each([0, 1, 2])("withholds all results on authorization denial at check %i", async denial => {
    const x = fixture();
    for (let i = 0; i < denial; i++) f.authorize.mockResolvedValueOnce({});
    f.authorize.mockRejectedValueOnce(new TRPCError({ code: "FORBIDDEN", message: "Revoked" }));
    await expect(getStaffCallOutcomes(47, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    if (denial === 0) expect(x.db.transaction).not.toHaveBeenCalled();
    if (denial < 2) expect(x.tx.select).not.toHaveBeenCalled();
  });
  it.each([
    { rangeStart: "2026-02-30" }, { rangeEnd: "2026-11-16" }, { rangeEnd: "2028-01-01" },
    { agentId: 0 }, { hostUserId: Number.MAX_SAFE_INTEGER + 1 }, { limit: 51 }, { page: -1 },
    { focus: "secret" }, { attendance: "inferred" }, { outcome: "inferred" }, { search: "x".repeat(101) },
    { actorId: 1 }, { privateNotes: "search" },
  ])("validates direct service input before any DB read: %j", async invalid => {
    await expect(getStaffCallOutcomes(47, { ...input, ...invalid })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.getDb).not.toHaveBeenCalled(); expect(f.authorize).not.toHaveBeenCalled();
  });
  it("fails closed when storage is unavailable", async () => {
    await expect(getStaffCallOutcomes(47, input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.authorize).not.toHaveBeenCalled();
  });
  it("never substitutes a partial or malformed aggregate", async () => {
    fixture([[]]);
    await expect(getStaffCallOutcomes(47, input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    fixture([[{ ...totals, completed: null }]]);
    await expect(getStaffCallOutcomes(47, input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});

describe("outcomes server filtering and complete metrics", () => {
  it("uses aggregate SQL for whole-selection counts and proper stable limit/offset pagination", async () => {
    const x = fixture([[Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, String(value)]))], [row], []]);
    const result = await getStaffCallOutcomes(47, { ...input, page: 2, limit: 5 });
    expect(result.counts).toEqual({ participants: 120, attended: 100, completed: 90, followUpRequired: 12, missingReports: 5, noShows: 8 });
    expect(result.total).toBe(120); expect(result.items).toHaveLength(1); expect(result.nextPage).toBe(3);
    expect(x.reads[0].sql).toMatch(/count\(\*\)/); expect(x.reads[0].sql).toMatch(/coalesce\(sum\(case when/);
    expect(x.reads[0].limit).toBeUndefined(); expect(x.reads[0].offset).toBeUndefined();
    expect(x.reads[1].sql).toMatch(/order by `staff_calls`\.`startAt` desc, `staff_calls`\.`id` desc, `staff_call_participants`\.`id` desc limit \? offset \?/);
    expect(x.reads[1].params?.slice(-2)).toEqual([5, 10]);
  });
  it.each([
    ["attended", "attendance", "attended"], ["completed", "outcome", "completed"],
    ["followUpRequired", "outcome", "follow_up_required"], ["noShows", "attendance", "no_show"],
  ])("counts only explicit recorded %s evidence, retaining it after cancellation", async (metric, field, recorded) => {
    const x = fixture(); await getStaffCallOutcomes(47, input);
    const generated = compiled(x.reads[0].columns[metric]);
    expect(generated.params).toEqual([recorded]);
    expect(generated.sql).toBe(`coalesce(sum(case when \`staff_call_participants\`.\`${field}\` = ? then 1 else 0 end), 0)`);
    expect(generated.sql).not.toMatch(/bookedAt|endAt|status/);
    // No elapsed-time, confirmation or cancellation condition can invent or erase these records.
    expect(sqlWhere(x.reads[0]).sql).not.toMatch(/endAt|status|bookedAt/);
  });
  it.each([
    ["2026-03-29", "2026-03-30", "2026-03-29 00:00:00.000", "2026-03-29 23:00:00.000"],
    ["2026-10-25", "2026-10-26", "2026-10-24 23:00:00.000", "2026-10-26 00:00:00.000"],
  ])("uses exclusive London calendar boundaries through DST %s", async (rangeStart, rangeEnd, start, end) => {
    const x = fixture(); await getStaffCallOutcomes(47, { rangeStart, rangeEnd });
    expect(sqlWhere(x.reads[0]).params).toEqual([start, end]);
    const startDate = new Date(start.replace(" ", "T") + "Z");
    const endDate = new Date(end.replace(" ", "T") + "Z");
    expect(predicate(x.reads[1].where, values({ "staff_calls.startAt": startDate }))).toBe(true);
    expect(predicate(x.reads[1].where, values({ "staff_calls.startAt": endDate }))).toBe(false);
  });
  it("booked basis filters only the confirmed call bookedAt and excludes null booking dates", async () => {
    const x = fixture(); await getStaffCallOutcomes(47, { ...input, basis: "booked" });
    expect(sqlWhere(x.reads[0]).sql).toContain("`staff_calls`.`bookedAt`");
    expect(sqlWhere(x.reads[0]).sql).not.toContain("startAt");
    expect(predicate(x.reads[1].where, values({ "staff_calls.bookedAt": null }))).toBe(false);
    expect(predicate(x.reads[1].where, values({ "staff_calls.startAt": new Date("2030-01-01" ) }))).toBe(true);
  });
  it("applies host, participant agent, reason, format, attendance and outcome server-side in both reads", async () => {
    const x = fixture(); await getStaffCallOutcomes(47, { ...input, hostUserId: 9, agentId: 21, reasonKey: "onboarding", format: "group", attendance: "attended", outcome: "completed" });
    expect(sqlWhere(x.reads[0])).toEqual(sqlWhere(x.reads[1]));
    expect(predicate(x.reads[1].where, values())).toBe(true);
    for (const [key, value] of Object.entries({
      "staff_calls.hostUserId": 10, "staff_call_participants.agentId": 22, "staff_calls.reasonKey": "coaching",
      "staff_calls.format": "one_to_one", "staff_call_participants.attendance": "no_show", "staff_call_participants.outcome": null,
    })) expect(predicate(x.reads[1].where, values({ [key]: value }))).toBe(false);
  });
  it.each(["all", "follow_up", "missing", "no_show"] as const)("focus %s does not change base metric selection", async focus => {
    const x = fixture([[{ ...totals, total: 4 }], [row], []]);
    const result = await getStaffCallOutcomes(47, { ...input, focus, limit: 2 });
    expect(result.counts.participants).toBe(120); expect(result.total).toBe(4); expect(result.nextPage).toBe(1);
    expect(sqlWhere(x.reads[0]).params).toHaveLength(2);
    const projection = compiled(x.reads[0].columns.total);
    expect(projection.sql).toContain(focus === "all" ? "count(*)" : "sum(case when");
    expect(predicate(x.reads[1].where, values())).toBe(focus === "all");
    if (focus === "follow_up") {
      expect(projection.params).toContain("follow_up_required");
      expect(predicate(x.reads[1].where, values({ "staff_call_participants.outcome": "follow_up_required" }))).toBe(true);
    }
    if (focus === "no_show") {
      expect(projection.params).toContain("no_show");
      expect(predicate(x.reads[1].where, values({ "staff_call_participants.attendance": "no_show" }))).toBe(true);
    }
    if (focus === "missing") {
      expect(projection.sql).toContain("`staff_calls`.`status`");
      expect(predicate(x.reads[1].where, values({ "staff_call_participants.outcome": null }))).toBe(true);
    }
  });
  it.each([
    ["awaiting", "completed", "Recorded", true], ["attended", null, "Recorded", true],
    ["attended", "completed", "   ", true], ["attended", "completed", null, true],
    ["attended", "completed", "Recorded", false], ["no_show", "not_held", "Recorded", false],
  ])("missing is exactly incomplete manual evidence (%s/%s/%s)", async (attendance, outcome, privateNotes, expected) => {
    const x = fixture(); await getStaffCallOutcomes(47, input);
    expect(predicate(missingPredicate(x.reads[1]), values({
      "staff_call_participants.attendance": attendance, "staff_call_participants.outcome": outcome,
      "staff_call_participants.privateNotes": privateNotes,
    }))).toBe(expected);
  });
  it.each([
    ["staff_calls.status", "pending"], ["staff_calls.status", "needs_recovery"], ["staff_calls.status", "cancelled"],
    ["staff_call_participants.status", "cancelled"], ["staff_calls.bookedAt", null],
    ["staff_call_participants.bookedAt", null], ["staff_calls.endAt", new Date("2026-11-23T12:00:00.001Z")],
  ])("never flags future/unconfirmed/cancelled missing reports: %s=%s", async (key, value) => {
    const x = fixture(); await getStaffCallOutcomes(47, input);
    expect(predicate(missingPredicate(x.reads[1]), values({ [key]: value, "staff_call_participants.outcome": null }))).toBe(false);
  });
  it("includes ended-at-asOf in missing checks and uses exactly one snapshot clock", async () => {
    const x = fixture(); const result = await getStaffCallOutcomes(47, { ...input, focus: "missing" });
    expect(predicate(missingPredicate(x.reads[1]), values({ "staff_calls.endAt": now, "staff_call_participants.outcome": null }))).toBe(true);
    const stamp = "2026-11-23 12:00:00.000";
    expect(compiled(x.reads[0].columns.missingReports).params).toContain(stamp);
    expect(compiled(x.reads[0].columns.total).params).toContain(stamp);
    expect(sqlWhere(x.reads[1]).params).toContain(stamp);
    expect(result.asOf).toEqual(now);
  });
  it("searches only literal agent names, safely parameterizing LIKE metacharacters and quotes", async () => {
    const search = " O'Neil!_%\\ "; const x = fixture();
    const result = await getStaffCallOutcomes(47, { ...input, search });
    const generated = sqlWhere(x.reads[0]);
    expect(generated.sql).toContain("`outcomes_agent`.`name` like ? escape '!'");
    expect(generated.sql).not.toContain("`outcomes_host`.`name`");
    expect(generated.params.slice(-1)).toEqual(["%O'Neil!!!_!%\\%"]);
    expect(generated.params).toHaveLength(3);
    expect(generated.sql).not.toContain("O'Neil"); expect(generated.sql).not.toMatch(/privateNotes|sharedSummary|email/);
    expect(sqlWhere(x.reads[1])).toEqual(generated); expect(result.selection.search).toBe(search.trim());
  });
  it("preserves separate group participants, explicit statuses/outcomes and unshared recap state", async () => {
    const x = fixture([[{ ...totals, total: 2 }], [
      { ...row, callStatus: "cancelled", participantStatus: "cancelled" },
      { ...row, participantId: 10, agentId: 22, attendance: "awaiting", outcome: null, missingReport: 0 },
    ], []]);
    const result = await getStaffCallOutcomes(47, input);
    expect(result.items.map(item => item.participantId)).toEqual([11, 10]);
    expect(result.items[0]).toMatchObject({ callId: 7, callStatus: "cancelled", participantStatus: "cancelled", outcome: "completed", attendance: "attended", sharedAt: null, summaryPreview: "Unshared summary" });
    expect(result.items[1]).toMatchObject({ callId: 7, outcome: null, attendance: "awaiting", missingReport: false });
    expect(sqlWhere(x.reads[1]).sql).not.toContain("status");
  });
  it("selects only bounded SQL previews, no full private notes or provider/meeting/user secrets", async () => {
    const x = fixture(); await getStaffCallOutcomes(47, input);
    expect(Object.values(x.reads[1].columns)).not.toContain(staffCallParticipants.privateNotes);
    expect(compiled(x.reads[1].columns.notesPreview).sql).toBe("substring(`staff_call_participants`.`privateNotes`, 1, 280)");
    expect(compiled(x.reads[1].columns.summaryPreview).sql).toBe("substring(`staff_call_participants`.`sharedSummary`, 1, 280)");
    for (const read of x.reads) expect(read.sql).not.toMatch(/providerBooking|providerSeat|meetingUrl|apiKey|email|password|evidence|completionNote/);
    expect(Object.keys(x.reads[1].columns)).toEqual([
      "callId", "participantId", "agentId", "agentName", "hostUserId", "hostName", "reasonKey", "reasonExplanation",
      "format", "startAt", "endAt", "callStatus", "participantStatus", "attendance", "outcome", "notesPreview", "summaryPreview", "sharedAt", "missingReport",
    ]);
  });
  it("keeps unavailable attribution explicit", async () => {
    fixture([[totals], [{ ...row, agentName: null, hostName: null }], []]);
    expect((await getStaffCallOutcomes(47, input)).items[0]).toMatchObject({ agentName: "Former or unavailable agent", hostName: "Former or unavailable host" });
  });
  it.each([
    [{ ...totals, participants: 0, total: 0 }, 0], [{ ...totals, total: 25 }, 1],
  ])("empty or out-of-range pages are bounded and perform no link query", async (aggregate, page) => {
    const x = fixture([[aggregate]]);
    const result = await getStaffCallOutcomes(47, { ...input, page });
    expect(result.items).toEqual([]); expect(result.nextPage).toBeNull(); expect(x.reads).toHaveLength(2);
    expect(result.staffChoices).toEqual(choices);
  });
  it("does not query links for a returned empty page", async () => {
    const x = fixture([[totals], []]); await getStaffCallOutcomes(47, input);
    expect(x.reads).toHaveLength(3);
  });
  it("returns null nextPage at the exact end of the selected total", async () => {
    fixture([[{ ...totals, total: 50 }], [row], []]);
    expect((await getStaffCallOutcomes(47, { ...input, page: 1 })).nextPage).toBeNull();
  });
});

describe("retained date-range staff choices", () => {
  it.each(["scheduled", "booked"] as const)("uses only the %s date selection before every other filter/focus/page", async basis => {
    const x = fixture([[{ ...totals, total: 0 }]]);
    const result = await getStaffCallOutcomes(47, {
      ...input, basis, hostUserId: 999, agentId: 888, reasonKey: "other",
      format: "one_to_one", attendance: "no_show", outcome: "not_held",
      search: "No matching agent", focus: "missing", page: 40, limit: 1,
    });
    const read = x.reads[1];
    expect(result.staffChoices).toEqual(choices);
    expect(result.items).toEqual([]);
    expect(Object.keys(read.columns)).toEqual(["id", "name"]);
    expect(read.from).toBe(staffCalls);
    expect(read.joins).toHaveLength(1);
    expect(read.joins[0].kind).toBe("leftJoin");
    expect(sqlWhere(read).sql).toBe(`(\`staff_calls\`.\`${basis === "booked" ? "bookedAt" : "startAt"}\` >= ? and \`staff_calls\`.\`${basis === "booked" ? "bookedAt" : "startAt"}\` < ?)`);
    expect(sqlWhere(read).params).toEqual(["2026-11-16 00:00:00.000", "2026-11-23 00:00:00.000"]);
    expect(read.sql).toContain("group by `staff_calls`.`hostUserId`, `outcomes_host`.`name`");
    expect(read.sql).toContain("order by `outcomes_host`.`name` asc, `staff_calls`.`hostUserId` asc limit ?");
    expect(read.limit).toBe(1001); expect(read.offset).toBeUndefined();
    expect(read.sql).not.toMatch(/staff_call_participants|isActive|role|calendar|provider|status|email/);
    expect(f.authorize.mock.calls).toEqual([
      [x.db, 47, { manage: true, admin: true }], [x.tx, 47, { manage: true, admin: true }],
      [x.db, 47, { manage: true, admin: true }],
    ]);
  });
  it("includes former, inactive and no-longer-calendar-authorized retained hosts with explicit missing attribution", async () => {
    const retained = [
      { id: 3, name: null }, { id: 4, name: "Former host" },
      { id: 5, name: "Inactive host" }, { id: 6, name: "No calendar access host" },
    ];
    const x = fixture([[{ ...totals, total: 0 }]], retained);
    const result = await getStaffCallOutcomes(47, input);
    expect(result.staffChoices).toEqual([
      { id: 3, name: "Former or unavailable host" }, ...retained.slice(1),
    ]);
    expect(compiled(x.reads[1].joins[0].condition).sql).toBe("`outcomes_host`.`id` = `staff_calls`.`hostUserId`");
    expect(sqlWhere(x.reads[1]).sql).not.toMatch(/hostUserId|isActive|calendar|status/);
  });
  it("returns an empty choice list when no retained calls are in range", async () => {
    fixture([[{ ...totals, total: 0 }]], []);
    expect((await getStaffCallOutcomes(47, input)).staffChoices).toEqual([]);
  });
  it("accepts exactly 1000 choices and fails closed at 1001 without returning partial results", async () => {
    fixture([[{ ...totals, total: 0 }]], Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, name: `Host ${i + 1}` })));
    expect((await getStaffCallOutcomes(47, input)).staffChoices).toHaveLength(1000);
    const x = fixture([[{ ...totals, total: 0 }]], Array.from({ length: 1001 }, (_, i) => ({ id: i + 1, name: `Host ${i + 1}` })));
    await expect(getStaffCallOutcomes(47, input)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(x.reads[1].limit).toBe(1001);
  });
});

describe("bounded participant-specific action links", () => {
  const link = {
    participantId: 11, planId: 101, title: "Synthetic next step", instructions: "Action instructions",
    planStatus: "published", assignmentStatus: "assigned", dueAt: new Date("2026-11-21T12:00:00Z"),
  };
  it("joins each source to its exact participant AND call, and assignments only to that participant's agent", async () => {
    const x = fixture([[{ ...totals, total: 2 }], [row, { ...row, participantId: 12, agentId: 22 }], [link, { ...link, participantId: 12, planId: 102, assignmentStatus: null }]]);
    const result = await getStaffCallOutcomes(47, input);
    const source = x.reads[2];
    expect(source.limit).toBe(1001); expect(sqlWhere(source).params).toEqual([11, 12]);
    expect(compiled(source.joins[0].condition).sql).toContain("`staff_call_participants`.`id` = `staff_call_action_sources`.`participantId`");
    expect(compiled(source.joins[0].condition).sql).toContain("`staff_call_participants`.`callId` = `staff_call_action_sources`.`callId`");
    expect(compiled(source.joins[2].condition).sql).toContain("`academy_action_assignments`.`agentId` = `staff_call_participants`.`agentId`");
    expect(compiled(source.joins[2].condition).sql).toContain("`academy_action_assignments`.`planId` = `academy_action_plans`.`id`");
    expect(result.items[0].actions.map(action => action.planId)).toEqual([101]);
    expect(result.items[1].actions.map(action => action.planId)).toEqual([102]);
    expect(result.items[1].actions[0].assignmentStatus).toBeNull();
    expect(source.joins[2].kind).toBe("leftJoin");
    expect(x.reads).toHaveLength(4);
    expect(compiled(source.columns.dueAt).sql).toBe("coalesce(`academy_action_assignments`.`dueAt`, `academy_action_plans`.`dueAt`)");
    expect(compiled(source.columns.instructions).sql).toBe("substring(`academy_action_plans`.`instructions`, 1, 20000)");
    expect(source.columns.dueAt.decoder.mapFromDriverValue("2026-11-21 12:00:00")).toEqual(new Date("2026-11-21T12:00:00Z"));
  });
  it.each([
    ["published", "assigned", true], ["published", "needs_revision", true],
    ["published", "submitted", false], ["published", "review", false], ["published", "completed", false],
    ["published", null, false], ["draft", null, false], ["draft", "completed", false],
    ["scheduled", "assigned", false], ["archived", "needs_revision", false],
  ])("overdue is only published active assigned/revision work (%s/%s)", async (planStatus, assignmentStatus, overdue) => {
    fixture([[totals], [row], [{ ...link, planStatus, assignmentStatus }]]);
    const action = (await getStaffCallOutcomes(47, input)).items[0].actions[0];
    const { participantId: _participantId, ...expected } = link;
    expect(action).toStrictEqual({ ...expected, planStatus, assignmentStatus, overdue });
  });
  it.each([null, now, new Date("2026-11-23T12:00:00.001Z")])("null/current/future deadlines are not overdue: %s", async dueAt => {
    fixture([[totals], [row], [{ ...link, dueAt }]]);
    expect((await getStaffCallOutcomes(47, input)).items[0].actions[0].overdue).toBe(false);
  });
  it("reports no linked follow-up without inventing an assignment", async () => {
    fixture(); expect((await getStaffCallOutcomes(47, input)).items[0].actions).toEqual([]);
  });
  it("accepts exactly 1000 links, fails closed at 1001 without returning partial data", async () => {
    fixture([[totals], [row], Array.from({ length: 1000 }, (_, i) => ({ ...link, planId: i + 1 }))]);
    expect((await getStaffCallOutcomes(47, input)).items[0].actions).toHaveLength(1000);
    const x = fixture([[totals], [row], Array.from({ length: 1001 }, (_, i) => ({ ...link, planId: i + 1 }))]);
    await expect(getStaffCallOutcomes(47, input)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(x.reads[2].limit).toBe(1001);
  });
});

describe("staffCalls.outcomes router caller boundary", () => {
  it("passes parsed input and authenticated actor to the actual service", async () => {
    const x = fixture(); const result = await caller().outcomes(input);
    expect(result.actorId).toBe(47); expect(result.selection).toEqual(staffCallOutcomesInput.parse(input));
    expect(f.authorize.mock.calls[0]).toEqual([x.db, 47, { manage: true, admin: true }]);
    expect(staffCallsRouter._def.procedures.outcomes._def.type).toBe("query");
  });
  it("denies anonymous callers without touching storage", async () => {
    await expect(caller(false).outcomes(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(f.getDb).not.toHaveBeenCalled();
  });
  it("rejects malformed/browser-selected authority input without touching storage", async () => {
    await expect(caller().outcomes({ ...input, actorId: 99 } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.getDb).not.toHaveBeenCalled();
  });
  it("sanitizes internal SQL failures, never exposing notes or provider secrets", async () => {
    f.getDb.mockRejectedValueOnce(new Error("SQL notes=synthetic-private credential=synthetic-secret"));
    await expect(caller().outcomes(input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "The private diary operation could not be completed. Please reload or contact an administrator.",
    });
  });
  it("preserves the original report read procedure", () => {
    expect(staffCallsRouter._def.procedures.report._def.type).toBe("query");
  });
});

const detailInput = { callId: 7, participantId: 11, agentId: 21 };
const detailCall = {
  id: 7, hostUserId: 9, hostName: "Synthetic host", reasonKey: "onboarding",
  reasonExplanation: "Private explanation", startAt: row.startAt, endAt: row.endAt, status: "booked",
};
const detailParticipant = {
  id: 11, agentId: 21, name: "Synthetic agent", attendance: "attended", outcome: "completed",
  privateNotes: "Private full notes. ".repeat(100), sharedSummary: "Unshared full recap. ".repeat(100),
  sharedAt: null, status: "active",
};
const detailHistory = { id: 1, callId: 7, participantId: 11, action: "notes_saved", createdAt: row.endAt };
function detailFixture(history: Record<string, any>[] = [detailHistory]) {
  const project = (source: Record<string, any>, read: Read) =>
    Object.fromEntries(Object.keys(read.columns).map(key => [key, source[key]]));
  const participants = [
    { ...detailParticipant, callId: 7 },
    { ...detailParticipant, id: 12, agentId: 22, callId: 7, privateNotes: "Other participant secret" },
    { ...detailParticipant, id: 13, agentId: 23, callId: 8, privateNotes: "Other call secret" },
  ];
  return fixture([
    read => predicate(read.where, { "staff_calls.id": detailCall.id }) ? [project(detailCall, read)] : [],
    read => participants.filter(participant => predicate(read.where, {
      "staff_call_participants.callId": participant.callId,
      "staff_call_participants.id": participant.id,
      "staff_call_participants.agentId": participant.agentId,
    })).map(participant => project(participant, read)),
    read => history.filter(entry => predicate(read.where, {
      "staff_call_history.callId": entry.callId,
      "staff_call_history.participantId": entry.participantId,
    })).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)
      .slice(0, read.limit).map(entry => project(entry, read)),
  ]);
}

describe("private staff call outcome detail snapshot", () => {
  it("checks fresh administrator authority before, inside and independently after repeatable read", async () => {
    const x = detailFixture(); const result = await getStaffCallOutcomeDetail(47, detailInput);
    expect(f.authorize.mock.calls).toEqual([
      [x.db, 47, { manage: true, admin: true }], [x.tx, 47, { manage: true, admin: true }],
      [x.db, 47, { manage: true, admin: true }],
    ]);
    expect(x.db.transaction.mock.calls[0][1]).toEqual({ isolationLevel: "repeatable read" });
    expect(result).toEqual({ actorId: 47, asOf: now, call: detailCall, participant: detailParticipant, history: [detailHistory], historyTruncated: false });
    expect(x.reads).toHaveLength(3);
  });
  it.each([0, 1, 2])("withholds all private details on authorization denial at check %i", async denial => {
    const x = detailFixture();
    for (let i = 0; i < denial; i++) f.authorize.mockResolvedValueOnce({});
    f.authorize.mockRejectedValueOnce(new TRPCError({ code: "FORBIDDEN", message: "Revoked" }));
    await expect(getStaffCallOutcomeDetail(47, detailInput)).rejects.toMatchObject({ code: "FORBIDDEN" });
    if (denial === 0) expect(x.db.transaction).not.toHaveBeenCalled();
    if (denial < 2) expect(x.tx.select).not.toHaveBeenCalled();
    else expect(x.reads).toHaveLength(3);
  });
  it.each([
    { callId: 0 }, { participantId: -1 }, { agentId: Number.MAX_SAFE_INTEGER + 1 },
    { callId: 1.5 }, { participantId: "11" }, { agentId: undefined },
    { actorId: 99 }, { providerBookingId: "private" },
  ])("strictly validates direct detail input before storage: %j", async invalid => {
    await expect(getStaffCallOutcomeDetail(47, { ...detailInput, ...invalid })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.getDb).not.toHaveBeenCalled(); expect(f.authorize).not.toHaveBeenCalled();
  });
  it("fails closed without storage", async () => {
    await expect(getStaffCallOutcomeDetail(47, detailInput)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.authorize).not.toHaveBeenCalled();
  });
  it("reads only the exact selected call/participant/agent tuple and full private notes/recap", async () => {
    const x = detailFixture(); const result = await getStaffCallOutcomeDetail(47, detailInput);
    expect(sqlWhere(x.reads[0]).params).toEqual([7]);
    expect(sqlWhere(x.reads[1]).sql).toBe("(`staff_call_participants`.`callId` = ? and `staff_call_participants`.`id` = ? and `staff_call_participants`.`agentId` = ?)");
    expect(sqlWhere(x.reads[1]).params).toEqual([7, 11, 21]);
    expect(x.reads[0].limit).toBe(1); expect(x.reads[1].limit).toBe(1);
    expect(result.participant.privateNotes).toBe(detailParticipant.privateNotes);
    expect(result.participant.sharedSummary).toBe(detailParticipant.sharedSummary);
    expect(result.participant.privateNotes!.length).toBeGreaterThan(280);
    expect(result.participant.sharedAt).toBeNull();
    expect(Object.values(x.reads[1].columns)).toContain(staffCallParticipants.privateNotes);
    expect(Object.values(x.reads[1].columns)).toContain(staffCallParticipants.sharedSummary);
    expect(Object.keys(x.reads[0].columns)).toEqual(["id", "hostUserId", "hostName", "reasonKey", "reasonExplanation", "startAt", "endAt", "status"]);
    expect(Object.keys(x.reads[1].columns)).toEqual(["id", "agentId", "name", "attendance", "outcome", "privateNotes", "sharedSummary", "sharedAt", "status"]);
    expect(x.reads[1].sql).not.toContain("substring");
    for (const read of x.reads) expect(read.sql).not.toMatch(/provider|meetingUrl|beforeState|afterState|password|email|apiKey/);
    expect(JSON.stringify(result)).not.toContain("Other participant secret");
  });
  it.each([
    [{ callId: 8 }, 1], [{ participantId: 12 }, 2], [{ agentId: 22 }, 2],
    [{ participantId: 13, agentId: 23 }, 2], [{ participantId: 999 }, 2],
  ])("returns NOT_FOUND for a wrong tuple %j without history reads", async (wrong, reads) => {
    const x = detailFixture();
    await expect(getStaffCallOutcomeDetail(47, { ...detailInput, ...wrong })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(x.reads).toHaveLength(reads);
  });
  it("filters selected participant OR call-level history before limit101, excludes siblings and snapshots, returns newest100", async () => {
    const history = [
      ...Array.from({ length: 150 }, (_, i) => ({ ...detailHistory, id: 1000 + i, participantId: 12, createdAt: now, beforeState: { notes: "Sibling before secret" }, afterState: { notes: "Sibling after secret" } })),
      ...Array.from({ length: 101 }, (_, i) => ({ ...detailHistory, id: i + 1, participantId: i % 2 ? null : 11, createdAt: row.endAt, beforeState: { notes: "Before secret" }, afterState: { notes: "After secret" } })),
      { ...detailHistory, id: 9999, callId: 8, createdAt: now },
    ];
    const x = detailFixture(history); const result = await getStaffCallOutcomeDetail(47, detailInput);
    const read = x.reads[2];
    expect(sqlWhere(read).sql).toBe("(`staff_call_history`.`callId` = ? and (`staff_call_history`.`participantId` is null or `staff_call_history`.`participantId` = ?))");
    expect(sqlWhere(read).params).toEqual([7, 11]);
    expect(read.limit).toBe(101); expect(read.offset).toBeUndefined();
    expect(read.sql).toContain("order by `staff_call_history`.`createdAt` desc, `staff_call_history`.`id` desc limit ?");
    expect(read.sql!.indexOf(" where ")).toBeLessThan(read.sql!.indexOf(" limit "));
    expect(Object.keys(read.columns)).toEqual(["id", "callId", "participantId", "action", "createdAt"]);
    expect(read.sql).not.toMatch(/beforeState|afterState|actorId|privateNotes|provider/);
    expect(result.history).toHaveLength(100); expect(result.historyTruncated).toBe(true);
    expect(result.history.map(entry => entry.id)).toEqual(Array.from({ length: 100 }, (_, i) => 101 - i));
    expect(result.history.every(entry => entry.callId === 7 && (entry.participantId === null || entry.participantId === 11))).toBe(true);
    expect(JSON.stringify(result.history)).not.toMatch(/Before secret|After secret|Sibling/);
  });
  it.each([0, 100])("does not mark exactly %i matching history entries as truncated", async length => {
    detailFixture(Array.from({ length }, (_, i) => ({ ...detailHistory, id: i + 1 })));
    const result = await getStaffCallOutcomeDetail(47, detailInput);
    expect(result.history).toHaveLength(length); expect(result.historyTruncated).toBe(false);
  });
  it("retains cancelled private evidence and explicit unavailable names", async () => {
    fixture([[{ ...detailCall, status: "cancelled", hostName: null }], [{ ...detailParticipant, status: "cancelled", name: null }], []]);
    const result = await getStaffCallOutcomeDetail(47, detailInput);
    expect(result.call).toMatchObject({ status: "cancelled", hostName: "Former or unavailable host" });
    expect(result.participant).toMatchObject({ status: "cancelled", name: "Former or unavailable agent", privateNotes: detailParticipant.privateNotes, outcome: "completed" });
  });
});

describe("staffCalls.outcomeDetail router caller boundary", () => {
  it("passes the authenticated actor and strict tuple to the read-only service", async () => {
    const x = detailFixture(); const result = await caller().outcomeDetail(detailInput);
    expect(result.actorId).toBe(47); expect(result.participant.id).toBe(staffCallOutcomeDetailInput.parse(detailInput).participantId);
    expect(f.authorize.mock.calls[0]).toEqual([x.db, 47, { manage: true, admin: true }]);
    expect(staffCallsRouter._def.procedures.outcomeDetail._def.type).toBe("query");
  });
  it("denies anonymous callers before touching storage", async () => {
    await expect(caller(false).outcomeDetail(detailInput)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(f.getDb).not.toHaveBeenCalled();
  });
  it("rejects browser-selected authority or malformed tuples before storage", async () => {
    await expect(caller().outcomeDetail({ ...detailInput, actorId: 99 } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller().outcomeDetail({ ...detailInput, participantId: 0 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.getDb).not.toHaveBeenCalled();
  });
  it("sanitizes internal detail SQL failures", async () => {
    f.getDb.mockRejectedValueOnce(new Error("SQL privateNotes=synthetic-private provider=synthetic-secret"));
    await expect(caller().outcomeDetail(detailInput)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "The private diary operation could not be completed. Please reload or contact an administrator.",
    });
  });
});
