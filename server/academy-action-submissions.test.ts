import { describe, expect, it, vi } from "vitest";

// Import the real submission module and campaign helper, without provider startup.
vi.mock("./db", () => ({
  getRawDbPool: vi.fn(() => {
    throw new Error("Uninjected database/provider forbidden");
  }),
}));
import {
  academyActionSubmissionsInput,
  type AcademyActionSubmissionsInput,
} from "../shared/academy-action-submissions";
import {
  getAcademyActionSubmissions,
  type AcademyActionSubmissionsActor,
} from "./academy-action-submissions";
import type { CampaignSql } from "./academy-campaigns";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

const actor: AcademyActionSubmissionsActor = {
  id: 900,
  openId: "human-admin-900",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  email: "admin@example.test",
};
type Assignment = {
  id: number;
  planId: number;
  agentId: number;
  status: string;
  submittedAt: string | null;
  completedAt: string | null;
  completionNote: string | null;
  evidenceUrl: string | null;
  evidenceFileUrl: string | null;
  evidenceFileName: string | null;
  reviewerFeedback: string | null;
  evidenceFileKey: string;
  reviewedById: number;
};
type Agent = {
  id: number;
  name: string | null;
  email: string;
  phone: string;
  tempPassword: string;
  role: string;
  isActive: boolean;
  portalStatus: string;
};
type Plan = { id: number; title: string; instructions: string; status: string };
type Campaign = { id: number; title: string; status: string };
const assignment = (
  id: number,
  patch: Partial<Assignment> = {}
): Assignment => ({
  id,
  planId: id,
  agentId: 1,
  status: "submitted",
  submittedAt: "2026-10-25 01:30:00",
  completedAt: null,
  completionNote: `Submission ${id}: first line\nsecond line`,
  evidenceUrl: `https://evidence.example.test/${id}`,
  evidenceFileUrl: `https://files.example.test/${id}`,
  evidenceFileName: `${id}.pdf`,
  reviewerFeedback: "Please add detail",
  evidenceFileKey: `private-storage-key-${id}`,
  reviewedById: 800,
  ...patch,
});
const agent = (id: number, patch: Partial<Agent> = {}): Agent => ({
  id,
  name: "Alice Agent",
  email: `private-${id}@example.test`,
  phone: "private-phone",
  tempPassword: "private-password-hash",
  role: "agent",
  isActive: true,
  portalStatus: "active",
  ...patch,
});
const utc = (value: string | null): string | null =>
  value == null ? null : `${value.replace(" ", "T")}.000Z`;
const timestamp = (value: string) => Date.parse(`${value.replace(" ", "T")}Z`);

/** SQL LIKE model for the explicit non-backslash escape; not regex search. */
function matchesLike(value: string | null, pattern: string): boolean {
  if (value == null) return false;
  const literal = (character: string) =>
    character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let expression = "^";
  for (let i = 0; i < pattern.length; i++) {
    const character = pattern[i];
    if (character === "!") expression += literal(pattern[++i]);
    else if (character === "%") expression += "[\\s\\S]*";
    else if (character === "_") expression += "[\\s\\S]";
    else expression += literal(character);
  }
  return new RegExp(`${expression}$`, "i").test(value);
}

/** Persistent synthetic tables interpret the actual parameterized module SQL.
 * Any unrecognized statement or write fails; assignments are never replaced by
 * canned query results. This double has no sockets, globals, or schema setup.
 */
class SubmissionSql implements CampaignSql {
  account: Record<string, unknown> | null = { ...actor };
  agents: Agent[] = [agent(1), agent(2, { name: "Bob Agent" })];
  plans: Plan[] = [];
  assignments: Assignment[] = [];
  campaigns: Campaign[] = [
    { id: 10, title: "Archived campaign", status: "archived" },
    { id: 20, title: "Current campaign", status: "published" },
  ];
  campaignItems: { campaignId: number; planId: number }[] = [];
  calls: { sql: string; values: unknown[] }[] = [];
  missingTable: string | null = null;
  dataError: unknown = null;
  fallbackError: unknown = null;
  guardError: unknown = null;
  onData: ((db: SubmissionSql, attempt: number) => void) | null = null;
  dataAttempts = 0;
  extraDriverFields = false;

  add(row: Assignment, planPatch: Partial<Plan> = {}, campaignId?: number) {
    this.assignments.push(row);
    if (!this.plans.some(p => p.id === row.planId))
      this.plans.push({
        id: row.planId,
        title: `Action ${row.planId}`,
        instructions: `Instructions ${row.planId}\nFollow up`,
        status: "published",
        ...planPatch,
      });
    if (campaignId != null)
      this.campaignItems.push({ campaignId, planId: row.planId });
    return this;
  }
  snapshot() {
    return JSON.stringify({
      account: this.account,
      agents: this.agents,
      plans: this.plans,
      assignments: this.assignments,
      campaigns: this.campaigns,
      campaignItems: this.campaignItems,
    });
  }
  async execute(sql: string, values: unknown[] = []): Promise<any> {
    this.calls.push({ sql, values: [...values] });
    if (!/^SELECT\b/i.test(sql.trim()) || /\bFOR UPDATE\b/i.test(sql))
      throw new Error(`Read-only statements required: ${sql}`);
    if (sql.includes("FROM users WHERE id = ?")) {
      expect(sql).toBe(
        "SELECT id, openId, role, isActive, portalStatus, mustChangePassword, email FROM users WHERE id = ? LIMIT 1"
      );
      expect(values).toEqual([actor.id]);
      if (this.guardError) throw this.guardError;
      return [this.account ? [{ ...this.account }] : [], []];
    }
    if (!sql.includes("FROM academy_action_assignments a"))
      throw new Error(`Unexpected SQL: ${sql}`);
    this.dataAttempts++;
    this.onData?.(this, this.dataAttempts);
    const campaignJoin = sql.includes(
      "LEFT JOIN academy_action_campaign_items"
    );
    if (campaignJoin && this.missingTable)
      throw {
        errno: 1146,
        sqlMessage: `Table 'test.${this.missingTable}' doesn't exist`,
      };
    if (this.dataError) throw this.dataError;
    if (!campaignJoin && this.fallbackError) throw this.fallbackError;
    expect(sql).toContain(
      "INNER JOIN academy_action_plans p ON p.id = a.planId"
    );
    expect(sql).toContain("INNER JOIN users u ON u.id = a.agentId");
    expect(sql).toContain("a.submittedAt IS NOT NULL");
    expect(sql).toMatch(/ORDER BY a\.submittedAt DESC, a\.id DESC LIMIT \d+$/);
    expect(sql).not.toMatch(/SELECT\s+\*|\bOFFSET\b/i);
    expect(sql).not.toMatch(
      /p\.status\s*=|c\.status\s*=|u\.role\s*=|u\.isActive\s*=/
    );
    let offset = 0;
    let patterns: unknown[] | null = null;
    if (sql.includes("u.name LIKE ?")) {
      expect(sql).toContain(
        "(u.name LIKE ? ESCAPE '!' OR p.title LIKE ? ESCAPE '!')"
      );
      patterns = [values[offset++], values[offset++]];
    }
    const campaignId = sql.includes("c.id = ?") ? values[offset++] : null;
    const status = sql.includes("a.status = ?") ? values[offset++] : null;
    let cursor: { date: number; id: number } | null = null;
    if (sql.includes("a.submittedAt < ?")) {
      expect(sql).toContain(
        "(a.submittedAt < ? OR (a.submittedAt = ? AND a.id < ?))"
      );
      const date = values[offset++];
      expect(values[offset++]).toBe(date);
      cursor = { date: timestamp(String(date)), id: Number(values[offset++]) };
    }
    const limit = Number(sql.match(/ LIMIT (\d+)$/)?.[1]);
    expect(limit).toBeGreaterThanOrEqual(2);
    expect(limit).toBeLessThanOrEqual(51);
    expect(offset).toBe(values.length);
    const joined = this.assignments.flatMap(a => {
      const p = this.plans.find(p => p.id === a.planId);
      const u = this.agents.find(u => u.id === a.agentId);
      const ci = this.campaignItems.find(ci => ci.planId === a.planId);
      const c = campaignJoin
        ? this.campaigns.find(c => c.id === ci?.campaignId)
        : undefined;
      if (!p || !u || a.submittedAt == null) return [];
      if (campaignId != null && c?.id !== campaignId) return [];
      if (status != null && a.status !== status) return [];
      if (
        patterns &&
        !matchesLike(u.name, String(patterns[0])) &&
        !matchesLike(p.title, String(patterns[1]))
      )
        return [];
      if (
        cursor &&
        !(
          timestamp(a.submittedAt) < cursor.date ||
          (timestamp(a.submittedAt) === cursor.date && a.id < cursor.id)
        )
      )
        return [];
      return [{ a, p, u, c }];
    });
    joined.sort(
      (left, right) =>
        timestamp(right.a.submittedAt!) - timestamp(left.a.submittedAt!) ||
        right.a.id - left.a.id
    );
    return [
      joined.slice(0, limit).map(({ a, p, u, c }) => ({
        assignmentId: a.id,
        assignmentStatus: a.status,
        submittedAt: utc(a.submittedAt),
        completedAt: utc(a.completedAt),
        completionNote: a.completionNote,
        evidenceUrl: a.evidenceUrl,
        evidenceFileUrl: a.evidenceFileUrl,
        evidenceFileName: a.evidenceFileName,
        reviewerFeedback: a.reviewerFeedback,
        planId: p.id,
        planTitle: p.title,
        planInstructions: p.instructions,
        planStatus: p.status,
        agentId: u.id,
        agentName: u.name,
        campaignId: c?.id ?? null,
        campaignTitle: c?.title ?? null,
        campaignStatus: c?.status ?? null,
        ...(this.extraDriverFields
          ? {
              email: u.email,
              tempPassword: u.tempPassword,
              evidenceFileKey: a.evidenceFileKey,
            }
          : {}),
      })),
      [],
    ];
  }
}
const read = (db: SubmissionSql, input: AcademyActionSubmissionsInput = {}) =>
  getAcademyActionSubmissions(db, actor, input);
const ids = (result: Awaited<ReturnType<typeof read>>) =>
  result.items.map(item => item.assignment.id);

const invalidInputs: [string, unknown][] = [
  ["long query", { query: "q".repeat(161) }],
  ["query is not a string", { query: 1 }],
  ["negative campaign", { campaignId: -1 }],
  ["zero campaign", { campaignId: 0 }],
  ["fractional campaign", { campaignId: 1.5 }],
  ["string campaign", { campaignId: "10" }],
  ["infinite campaign", { campaignId: Infinity }],
  ["unknown status", { status: "assigned" }],
  ["null status", { status: null }],
  ["zero limit", { limit: 0 }],
  ["too high limit", { limit: 51 }],
  ["fractional limit", { limit: 2.5 }],
  ["string limit", { limit: "25" }],
  ["null limit", { limit: null }],
  ["NaN limit", { limit: NaN }],
  ["missing cursor id", { cursor: { submittedAt: "2026-01-01T00:00:00Z" } }],
  [
    "zero cursor id",
    { cursor: { submittedAt: "2026-01-01T00:00:00Z", id: 0 } },
  ],
  [
    "fractional cursor id",
    { cursor: { submittedAt: "2026-01-01T00:00:00Z", id: 1.1 } },
  ],
  [
    "cursor local time",
    { cursor: { submittedAt: "2026-01-01T00:00:00", id: 1 } },
  ],
  [
    "cursor offset",
    { cursor: { submittedAt: "2026-01-01T00:00:00+01:00", id: 1 } },
  ],
  [
    "impossible cursor date",
    { cursor: { submittedAt: "2026-02-30T00:00:00Z", id: 1 } },
  ],
  [
    "SQL cursor timestamp",
    { cursor: { submittedAt: "2026-01-01 00:00:00", id: 1 } },
  ],
  [
    "invalid cursor time",
    { cursor: { submittedAt: "2026-01-01T24:00:00Z", id: 1 } },
  ],
  [
    "unknown cursor field",
    { cursor: { submittedAt: "2026-01-01T00:00:00Z", id: 1, agentId: 2 } },
  ],
  ["unknown filter", { agentId: 2 }],
  ["unknown actor field", { actorId: 900 }],
  ["null object", null],
  ["missing object", undefined],
];

describe("action submission request contract and service validation", () => {
  it("defaults only limit and accepts explicit nullable filters and UTC timestamps", () => {
    expect(academyActionSubmissionsInput.parse({})).toEqual({ limit: 25 });
    expect(
      academyActionSubmissionsInput.parse({
        query: "q".repeat(160),
        campaignId: null,
        cursor: null,
        status: "all",
        limit: 50,
      })
    ).toMatchObject({ limit: 50 });
    for (const submittedAt of [
      "2026-01-01T00:00:00Z",
      "2026-01-01T00:00:00.000Z",
    ])
      expect(
        academyActionSubmissionsInput.safeParse({
          cursor: { submittedAt, id: 1 },
        }).success
      ).toBe(true);
  });
  it.each(invalidInputs)(
    "rejects %s without any SQL",
    async (_label, input) => {
      const db = new SubmissionSql();
      expect(academyActionSubmissionsInput.safeParse(input).success).toBe(
        false
      );
      await expect(
        getAcademyActionSubmissions(
          db,
          actor,
          input as AcademyActionSubmissionsInput
        )
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(db.calls).toEqual([]);
    }
  );
});

describe("all-agent persistent submission selection", () => {
  it("includes self-completed, review, returned and archived history; excludes only unsubmitted", async () => {
    const db = new SubmissionSql()
      .add(assignment(1, { status: "assigned", submittedAt: null }))
      .add(
        assignment(2, {
          status: "completed",
          completedAt: "2026-10-26 03:04:05",
        }),
        { status: "archived" },
        10
      )
      .add(assignment(3, { status: "review", agentId: 2 }), {}, 20)
      .add(assignment(4, { status: "needs_revision" }))
      .add(assignment(5))
      .add(assignment(6, { status: "assigned" }));
    const before = db.snapshot();
    const result = await read(db);
    expect(ids(result)).toEqual([6, 5, 4, 3, 2]);
    expect(result.items.find(i => i.assignment.id === 2)).toMatchObject({
      assignment: {
        status: "completed",
        completedAt: "2026-10-26T03:04:05.000Z",
      },
      plan: { status: "archived" },
      campaign: { id: 10, title: "Archived campaign", status: "archived" },
    });
    expect(result.items.find(i => i.assignment.id === 3)?.agent).toEqual({
      id: 2,
      name: "Bob Agent",
    });
    expect(result.items.find(i => i.assignment.id === 5)?.campaign).toBeNull();
    expect(result.nextCursor).toBeNull();
    expect(db.calls).toHaveLength(3);
    expect(db.snapshot()).toBe(before);
  });
  it("does not lose historical submissions when their agent becomes inactive/cancelled", async () => {
    const db = new SubmissionSql().add(assignment(1));
    db.agents[0] = agent(1, {
      isActive: false,
      portalStatus: "cancelled",
      name: null,
    });
    expect((await read(db)).items[0].agent).toEqual({ id: 1, name: null });
  });
  it.each(["submitted", "review", "completed", "needs_revision"] as const)(
    "exact status filter %s",
    async status => {
      const db = new SubmissionSql();
      for (const [index, value] of [
        "submitted",
        "review",
        "completed",
        "needs_revision",
      ].entries())
        db.add(assignment(index + 1, { status: value }));
      const result = await read(db, { status });
      expect(result.items).toHaveLength(1);
      expect(result.items[0].assignment.status).toBe(status);
      expect(ids(await read(db, { status: "all" }))).toEqual([4, 3, 2, 1]);
    }
  );
  it("filters exact campaign id and combines campaign, action/name and status", async () => {
    const db = new SubmissionSql()
      .add(assignment(1, { status: "review" }), { title: "Grow bookings" }, 10)
      .add(
        assignment(2, { status: "completed" }),
        { title: "Grow bookings" },
        10
      )
      .add(assignment(3, { status: "review" }), { title: "Grow bookings" }, 20)
      .add(assignment(4, { status: "review" }), { title: "Grow bookings" });
    expect(
      ids(await read(db, { campaignId: 10, query: "grow", status: "review" }))
    ).toEqual([1]);
    expect(ids(await read(db, { campaignId: 20 }))).toEqual([3]);
    expect(ids(await read(db, { campaignId: null }))).toEqual([4, 3, 2, 1]);
    expect(await read(db, { campaignId: 999 })).toEqual({
      items: [],
      nextCursor: null,
    });
  });
  it("searches agent name OR action title, not notes, campaign title, instructions, email or filenames", async () => {
    const db = new SubmissionSql()
      .add(assignment(1), { title: "Call prospects" }, 10)
      .add(assignment(2, { agentId: 2 }), { title: "ALICE follow-up" })
      .add(
        assignment(3, {
          agentId: 2,
          completionNote: "Alice",
          evidenceFileName: "Alice.pdf",
        }),
        { instructions: "Alice", title: "Unrelated" }
      );
    db.agents[1].email = "Alice@example.test";
    db.campaigns[0].title = "Alice campaign";
    expect(ids(await read(db, { query: " alice " }))).toEqual([2, 1]);
    expect(ids(await read(db, { query: "CALL" }))).toEqual([1]);
    expect(ids(await read(db, { query: "missing" }))).toEqual([]);
    expect(ids(await read(db, { query: "   " }))).toEqual([3, 2, 1]);
  });
  it.each(["%", "_", "!", "\\", "50%_!\\", "' OR 1=1 --"])(
    "escapes literal search %s and parameterizes it",
    async query => {
      const db = new SubmissionSql()
        .add(assignment(1, { agentId: 2 }), {
          title: `Literal ${query} evidence`,
        })
        .add(assignment(2, { agentId: 2 }), { title: "Generic evidence" });
      expect(ids(await read(db, { query }))).toEqual([1]);
      const call = db.calls.find(call =>
        call.sql.includes("FROM academy_action_assignments")
      )!;
      const pattern = `%${query.replace(/[!%_]/g, "!$&")}%`;
      expect(call.values).toEqual([pattern, pattern]);
      expect(call.sql).not.toContain(`Literal ${query}`);
      if (query === "' OR 1=1 --") expect(call.sql).not.toContain(query);
    }
  );
});

describe("UTC timestamp strings and bounded keyset pages", () => {
  it("sorts latest submission first then id descending, never completion time", async () => {
    const db = new SubmissionSql()
      .add(
        assignment(5, {
          submittedAt: "2026-01-02 01:00:00",
          completedAt: "2026-12-01 00:00:00",
        })
      )
      .add(assignment(3, { submittedAt: "2026-01-03 01:00:00" }))
      .add(assignment(7, { submittedAt: "2026-01-03 01:00:00" }))
      .add(assignment(9, { submittedAt: "2026-01-01 01:00:00" }));
    expect(ids(await read(db))).toEqual([7, 3, 5, 9]);
    const page = await read(db, { limit: 2 });
    expect(ids(page)).toEqual([7, 3]);
    expect(page.nextCursor).toEqual({
      submittedAt: "2026-01-03T01:00:00.000Z",
      id: 3,
    });
    expect(ids(await read(db, { limit: 2, cursor: page.nextCursor }))).toEqual([
      5, 9,
    ]);
    expect(
      ids(
        await read(db, {
          cursor: { submittedAt: "2026-01-03T01:00:00Z", id: 7 },
        })
      )
    ).toEqual([3, 5, 9]);
  });
  it("31 persistent submissions produce default 25 + 6 pages without skips/duplicates and request limit+1", async () => {
    const db = new SubmissionSql();
    for (let id = 1; id <= 31; id++) db.add(assignment(id));
    const first = await read(db);
    expect(first.items).toHaveLength(25);
    expect(first.nextCursor).toEqual({
      submittedAt: "2026-10-25T01:30:00.000Z",
      id: 7,
    });
    const second = await read(db, { cursor: first.nextCursor });
    expect(second.items).toHaveLength(6);
    expect(second.nextCursor).toBeNull();
    expect([...ids(first), ...ids(second)]).toEqual(
      Array.from({ length: 31 }, (_, i) => 31 - i)
    );
    expect(
      db.calls
        .filter(call => call.sql.includes("FROM academy_action_assignments"))
        .map(call => Number(call.sql.match(/ LIMIT (\d+)$/)?.[1]))
    ).toEqual([26, 26]);
    const page30 = await read(db, { limit: 30 });
    expect(page30.items).toHaveLength(30);
    expect(page30.nextCursor?.id).toBe(2);
    expect(
      db.calls
        .findLast(call => call.sql.includes("FROM academy_action_assignments"))
        ?.sql.match(/ LIMIT (\d+)$/)?.[1]
    ).toBe("31");
  });
  it("strict keyset pagination with all filters preserves their parameter order", async () => {
    const db = new SubmissionSql();
    for (let id = 1; id <= 4; id++)
      db.add(assignment(id, { status: "review" }), { title: "Growth" }, 10);
    const result = await read(db, {
      query: "Growth",
      campaignId: 10,
      status: "review",
      limit: 1,
      cursor: { submittedAt: "2026-10-25T01:30:00.000Z", id: 3 },
    });
    expect(ids(result)).toEqual([2]);
    expect(result.nextCursor?.id).toBe(2);
    expect(db.calls[1].values).toEqual([
      "%Growth%",
      "%Growth%",
      10,
      "review",
      "2026-10-25 01:30:00.000",
      "2026-10-25 01:30:00.000",
      3,
    ]);
    expect(db.calls[1].sql).toMatch(/ LIMIT 2$/);
  });
  it.each([1, 25, 50])(
    "exactly limit %i rows do not advertise another page",
    async limit => {
      const db = new SubmissionSql();
      for (let id = 1; id <= limit; id++) db.add(assignment(id));
      const result = await read(db, { limit });
      expect(result.items).toHaveLength(limit);
      expect(result.nextCursor).toBeNull();
      expect(db.calls).toHaveLength(3);
    }
  );
  it("preserves raw UTC SQL values across host timezones and SQL NULL", async () => {
    const previous = process.env.TZ;
    try {
      for (const zone of [
        "UTC",
        "Europe/London",
        "America/Los_Angeles",
        "Pacific/Auckland",
      ]) {
        process.env.TZ = zone;
        const db = new SubmissionSql().add(
          assignment(1, { completedAt: "2026-03-29 01:30:00" })
        );
        const result = await read(db);
        expect(result.items[0].assignment).toMatchObject({
          submittedAt: "2026-10-25T01:30:00.000Z",
          completedAt: "2026-03-29T01:30:00.000Z",
        });
        expect(db.calls[1].sql).toContain(
          "DATE_FORMAT(a.submittedAt, '%Y-%m-%dT%H:%i:%s.000Z') AS submittedAt"
        );
        expect(db.calls[1].sql).toContain(
          "DATE_FORMAT(a.completedAt, '%Y-%m-%dT%H:%i:%s.000Z') AS completedAt"
        );
      }
      expect(
        (await read(new SubmissionSql().add(assignment(1)))).items[0].assignment
          .completedAt
      ).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});

const deniedActors: [string, unknown][] = [
  ["unauthenticated", null],
  ["absent actor", undefined],
  ["synthetic bot", { ...actor, id: -1 }],
  ["zero id", { ...actor, id: 0 }],
  ["fractional id", { ...actor, id: 1.5 }],
  ["unsafe id", { ...actor, id: Number.MAX_SAFE_INTEGER + 1 }],
  ["agent", { ...actor, role: "agent" }],
  ["engagement staff", { ...actor, role: "engagement_staff" }],
  ["empty identity", { ...actor, openId: "" }],
  ["inactive", { ...actor, isActive: false }],
  ["onboarding", { ...actor, portalStatus: "onboarding" }],
  ["cancelled", { ...actor, portalStatus: "cancelled" }],
  ["paused", { ...actor, portalStatus: "paused" }],
  ["suspended", { ...actor, portalStatus: "suspended" }],
  ["in notice", { ...actor, portalStatus: "in_notice" }],
  ["password change required", { ...actor, mustChangePassword: true }],
  ["missing password fact", { ...actor, mustChangePassword: undefined }],
  [
    "read-only account",
    { ...actor, email: ` ${READ_ONLY_PORTAL_EMAIL.toUpperCase()} ` },
  ],
  ["legacy support impersonation", { ...actor, impersonatedBy: 1 }],
  ["support delegation", { ...actor, supportImpersonation: {} }],
  ["support parent session", { ...actor, supportParentSession: {} }],
];
const revokedAccounts: [string, Record<string, unknown> | null][] = [
  ["deleted account", null],
  ["agent role", { ...actor, role: "agent" }],
  ["staff role", { ...actor, role: "engagement_staff" }],
  ["inactive", { ...actor, isActive: 0 }],
  ["cancelled", { ...actor, portalStatus: "cancelled" }],
  ["onboarding", { ...actor, portalStatus: "onboarding" }],
  ["must change password", { ...actor, mustChangePassword: 1 }],
  ["null password fact", { ...actor, mustChangePassword: null }],
  ["null activity fact", { ...actor, isActive: null }],
  [
    "read-only bot",
    { ...actor, email: ` ${READ_ONLY_PORTAL_EMAIL.toUpperCase()} ` },
  ],
  ["identity replaced", { ...actor, openId: "different-human" }],
  ["different numeric identity", { ...actor, id: 901 }],
];

describe("full active human admin and fresh account authority", () => {
  it.each(deniedActors)(
    "denies %s context before any SQL",
    async (_label, contextActor) => {
      const db = new SubmissionSql().add(assignment(1));
      await expect(
        getAcademyActionSubmissions(
          db,
          contextActor as AcademyActionSubmissionsActor,
          {}
        )
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(db.calls).toEqual([]);
    }
  );
  it.each(revokedAccounts)(
    "denies freshly revoked %s before submission data",
    async (_label, account) => {
      const db = new SubmissionSql().add(assignment(1));
      db.account = account;
      await expect(read(db)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(db.dataAttempts).toBe(0);
      expect(db.calls).toHaveLength(1);
    }
  );
  it.each(revokedAccounts)(
    "never returns evidence if %s is revoked during data query",
    async (_label, account) => {
      const db = new SubmissionSql().add(assignment(1));
      db.onData = current => {
        current.account = account;
      };
      await expect(read(db)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(db.dataAttempts).toBe(1);
      expect(db.calls).toHaveLength(3);
    }
  );
  it.each(["admin", "super_admin"])(
    "accepts fresh %s account with mysql boolean encodings",
    async role => {
      for (const [isActive, mustChangePassword] of [
        [true, false],
        [1, 0],
        ["1", "0"],
      ]) {
        const db = new SubmissionSql().add(assignment(1));
        db.account = { ...actor, role, isActive, mustChangePassword };
        expect(
          ids(await getAcademyActionSubmissions(db, { ...actor, role }, {}))
        ).toEqual([1]);
      }
    }
  );
  it("does not cache authority across requests", async () => {
    const db = new SubmissionSql().add(assignment(1));
    expect(ids(await read(db))).toEqual([1]);
    db.account = { ...actor, role: "agent" };
    await expect(read(db)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.dataAttempts).toBe(1);
  });
  it("denies context changed while a query is running as well as database revocation", async () => {
    const db = new SubmissionSql().add(assignment(1));
    const local = { ...actor };
    db.onData = () => {
      local.mustChangePassword = true;
    };
    await expect(
      getAcademyActionSubmissions(db, local, {})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("precise new-campaign-table fallback and failure paths", () => {
  it.each([
    "academy_action_campaigns",
    "academy_action_campaign_items",
    "academy_action_campaign_members",
  ])("only missing new %s permits ordinary history fallback", async table => {
    const db = new SubmissionSql()
      .add(assignment(1, { status: "completed" }), { status: "archived" }, 10)
      .add(assignment(2, { status: "review" }));
    db.missingTable = table;
    const before = db.snapshot();
    const result = await read(db, { status: "completed", query: "Alice" });
    expect(ids(result)).toEqual([1]);
    expect(result.items[0].campaign).toBeNull();
    expect(result.items[0].assignment.evidenceFileUrl).toBe(
      "https://files.example.test/1"
    );
    expect(db.dataAttempts).toBe(2);
    expect(db.calls).toHaveLength(5);
    expect(db.calls[3].sql).not.toContain("academy_action_campaign");
    expect(db.calls[3].sql).toContain("NULL AS campaignId");
    expect(db.snapshot()).toBe(before);
  });
  it("fallback retains keyset, limit and literal-search filters", async () => {
    const db = new SubmissionSql();
    for (let id = 1; id <= 5; id++)
      db.add(assignment(id), { title: "50% growth" }, 10);
    db.missingTable = "academy_action_campaigns";
    const result = await read(db, {
      query: "50%",
      limit: 2,
      cursor: { submittedAt: "2026-10-25T01:30:00.000Z", id: 5 },
    });
    expect(ids(result)).toEqual([4, 3]);
    expect(result.nextCursor?.id).toBe(3);
    expect(result.items.every(item => item.campaign === null)).toBe(true);
  });
  it("recognizes a wrapped exact missing table error through the reused helper", async () => {
    const db = new SubmissionSql().add(assignment(1));
    db.onData = (current, attempt) => {
      current.dataError =
        attempt === 1
          ? {
              cause: {
                errno: 1146,
                sqlMessage:
                  "Table 'test.academy_action_campaign_items' doesn't exist",
              },
            }
          : null;
    };
    expect(ids(await read(db))).toEqual([1]);
    expect(db.dataAttempts).toBe(2);
  });
  it("missing tables with requested campaign filter fail visibly, never false empty", async () => {
    const db = new SubmissionSql().add(assignment(1), {}, 10);
    db.missingTable = "academy_action_campaigns";
    await expect(read(db, { campaignId: 10 })).rejects.toMatchObject({
      errno: 1146,
    });
    expect(db.dataAttempts).toBe(1);
    expect(db.calls).toHaveLength(3);
  });
  it.each([
    { errno: 1146, sqlMessage: "Table 'test.users' doesn't exist" },
    {
      errno: 1146,
      sqlMessage: "Table 'test.academy_action_plans' doesn't exist",
    },
    {
      errno: 1146,
      sqlMessage: "Table 'test.academy_action_assignments' doesn't exist",
    },
    {
      errno: 1146,
      sqlMessage: "Table 'test.academy_action_campaigns_backup' doesn't exist",
    },
    { errno: 1054, message: "Unknown column academy_action_campaigns.title" },
    { errno: 1045, message: "Denied academy_action_campaigns" },
    { code: "ER_NO_SUCH_TABLE", message: "academy_action_campaigns" },
    { code: "ECONNRESET", message: "connection lost" },
  ])(
    "does not conceal SQL errors or non-new missing tables: %j",
    async error => {
      const db = new SubmissionSql().add(assignment(1));
      db.dataError = error;
      await expect(read(db)).rejects.toEqual(error);
      expect(db.dataAttempts).toBe(1);
      expect(db.calls).toHaveLength(3);
    }
  );
  it("does not fallback a failing current-account read, even for new-table errors", async () => {
    const db = new SubmissionSql().add(assignment(1));
    db.guardError = {
      errno: 1146,
      sqlMessage: "Table 'test.academy_action_campaigns' doesn't exist",
    };
    await expect(read(db)).rejects.toEqual(db.guardError);
    expect(db.dataAttempts).toBe(0);
  });
  it("rechecks authority before fallback and aborts if revoked during failed join", async () => {
    const db = new SubmissionSql().add(assignment(1));
    db.missingTable = "academy_action_campaign_items";
    db.onData = current => {
      current.account = { ...actor, isActive: false };
    };
    await expect(read(db)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.dataAttempts).toBe(1);
  });
  it("rechecks authority after fallback and withholds result if then revoked", async () => {
    const db = new SubmissionSql().add(assignment(1));
    db.missingTable = "academy_action_campaign_items";
    db.onData = (current, attempt) => {
      if (attempt === 2) current.account = { ...actor, role: "agent" };
    };
    await expect(read(db)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.dataAttempts).toBe(2);
    expect(db.calls).toHaveLength(5);
  });
  it("rechecks after an error and preserves fallback errors for still-authorized actors", async () => {
    const db = new SubmissionSql().add(assignment(1));
    db.missingTable = "academy_action_campaign_items";
    db.fallbackError = new Error("ordinary history read failed");
    await expect(read(db)).rejects.toBe(db.fallbackError);
    expect(db.calls).toHaveLength(5);
  });
});

describe("in-place evidence projection, privacy and no mutation", () => {
  it("returns precisely the central-list contract and omits secret driver fields", async () => {
    const db = new SubmissionSql().add(assignment(1), {}, 10);
    db.extraDriverFields = true;
    const before = db.snapshot();
    expect(await read(db)).toEqual({
      items: [
        {
          assignment: {
            id: 1,
            status: "submitted",
            submittedAt: "2026-10-25T01:30:00.000Z",
            completedAt: null,
            completionNote: "Submission 1: first line\nsecond line",
            evidenceUrl: "https://evidence.example.test/1",
            evidenceFileUrl: "https://files.example.test/1",
            evidenceFileName: "1.pdf",
            reviewerFeedback: "Please add detail",
          },
          plan: {
            id: 1,
            title: "Action 1",
            instructions: "Instructions 1\nFollow up",
            status: "published",
          },
          agent: { id: 1, name: "Alice Agent" },
          campaign: { id: 10, title: "Archived campaign", status: "archived" },
        },
      ],
      nextCursor: null,
    });
    expect(db.calls[1].sql).not.toMatch(
      /evidenceFileKey|reviewedById|tempPassword|\bemail\b|\bphone\b|openId|crm|commission/i
    );
    expect(db.snapshot()).toBe(before);
  });
  it("preserves nullable and empty notes, links, uploads, reviewer feedback and orphan campaign metadata", async () => {
    const db = new SubmissionSql()
      .add(
        assignment(1, {
          completionNote: null,
          evidenceUrl: null,
          evidenceFileUrl: null,
          evidenceFileName: null,
          reviewerFeedback: null,
        }),
        {},
        999
      )
      .add(
        assignment(2, {
          completionNote: "",
          evidenceUrl: "",
          evidenceFileUrl: "",
          evidenceFileName: "",
          reviewerFeedback: "",
        })
      );
    const result = await read(db);
    expect(result.items[0].assignment).toMatchObject({
      completionNote: "",
      evidenceUrl: "",
      evidenceFileUrl: "",
      evidenceFileName: "",
      reviewerFeedback: "",
    });
    expect(result.items[1].assignment).toMatchObject({
      completionNote: null,
      evidenceUrl: null,
      evidenceFileUrl: null,
      evidenceFileName: null,
      reviewerFeedback: null,
    });
    expect(result.items.every(item => item.campaign === null)).toBe(true);
  });
  it("uses one bounded joined read, no per-row/profile/ledger/email/reminder reads or writes", async () => {
    const db = new SubmissionSql();
    for (let id = 1; id <= 75; id++) db.add(assignment(id));
    const before = db.snapshot();
    const result = await read(db, { limit: 50 });
    expect(result.items).toHaveLength(50);
    expect(db.calls).toHaveLength(3);
    expect(db.dataAttempts).toBe(1);
    for (const call of db.calls) {
      expect(call.sql.trim()).toMatch(/^SELECT\b/);
      expect(call.sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE|TRUNCATE|FOR UPDATE)\b/i
      );
      expect(call.sql).not.toMatch(
        /momentum|ledger|email_alert|reminder|notification|agent_crm_profiles|academy_action_campaign_members/
      );
    }
    expect(db.calls[1].sql).toMatch(/ LIMIT 51$/);
    expect(result.nextCursor?.id).toBe(26);
    expect(db.snapshot()).toBe(before);
  });
});
