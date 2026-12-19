import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { processAcademyCampaignActionEmails as processEmails } from "./academy-campaign-action-emails";
import type { CampaignPool, CampaignConnection } from "./academy-campaigns";
import type { sendDirectEmail } from "./email";

const NS = "academy-campaign-action-email-v1:";
const CUT = "2026-12-19T09:14:46.000Z";
const DUE = "2026-12-21T12:00:00.000Z";
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
type Fixture = ReturnType<typeof fixture>;
function fixture(id = 1) {
  return {
    assignmentId: id,
    agentId: id + 10,
    planId: id + 100,
    campaignId: 9,
    memberId: id + 300,
    title: "Call your customers",
    campaignTitle: "Winter campaign",
    email: "agent@example.test" as string | null,
    correspondenceEmailKind: null as string | null,
    jltEmail: null as string | null,
    personalEmail: null as string | null,
    businessEmail: null as string | null,
    publishAt: CUT,
    startsAt: "2026-12-01T00:00:00.000Z",
    updatedAt: CUT,
    joinedAt: CUT,
    dueAt: DUE,
    endsAt: DUE,
    assignmentDueAt: DUE,
    campaignStatus: "published",
    planStatus: "published",
    status: "assigned",
    joined: true,
    role: "agent",
    isActive: true,
    portalStatus: "active",
    password: false,
    crmStatus: "active",
    merged: false,
    business: false,
    staff: false,
    unsubscribed: false,
  };
}
type RecordState = {
  mode: string;
  ownerUserId: number;
  stateVersion: number;
  state: { kind: string; status: string; reason: string };
};
/** SQL-boundary double, not a dispatcher mock. It enforces query predicates,
 * atomic INSERT IGNORE and commit durability, including connection serialization.
 * No real DB, backend, provider, environment secrets or network are used.
 */
class SqlDouble implements CampaignPool {
  items: Fixture[] = [fixture()];
  records = new Map<string, RecordState>();
  calls: { sql: string; values: any[]; locked: boolean }[] = [];
  pause = false;
  connections = 0;
  releases = 0;
  active = 0;
  afterScan?: () => void;
  afterClaim?: () => void;
  beforeTransport?: () => void;
  failScan?: unknown;
  failFresh = false;
  failFinalize = false;
  failCommit = false;
  crashAfterCommit = false;
  malformedCap = false;
  private tail = Promise.resolve();
  private row(item: Fixture) {
    return {
      ...item,
      availability: iso(
        Math.max(
          ...[item.publishAt, item.startsAt, item.updatedAt, item.joinedAt].map(
            Date.parse
          )
        )
      ),
      deadline: iso(Math.min(Date.parse(item.dueAt), Date.parse(item.endsAt))),
    };
  }
  private eligible(item: Fixture) {
    return (
      item.joined &&
      item.agentId > 0 &&
      item.role === "agent" &&
      item.isActive &&
      item.portalStatus === "active" &&
      !item.password &&
      !item.merged &&
      !item.business &&
      !item.staff &&
      !item.unsubscribed &&
      (!item.email ||
        item.email.trim().toLowerCase() !== "1t0pbsh3@mail.grokbot.com") &&
      (!item.crmStatus.trim() ||
        item.crmStatus.trim().toLowerCase() === "active") &&
      item.campaignStatus === "published" &&
      item.planStatus === "published" &&
      ["assigned", "needs_revision"].includes(item.status)
    );
  }
  private assertEligibilitySQL(sql: string) {
    for (const clause of [
      "INNER JOIN academy_action_campaign_members",
      "m.agentId = a.agentId",
      "u.role = 'agent'",
      "u.isActive = 1",
      "u.portalStatus = 'active'",
      "u.mustChangePassword = 0",
      "agent_record_merges",
      "business_staff_memberships",
      "staff_role_assignments",
      "agent_crm_profiles cp",
      "email_unsubscribes",
      "eu.unsubscribedAt IS NOT NULL",
      "c.status = 'published'",
      "p.status = 'published'",
      "a.status IN ('assigned', 'needs_revision')",
      "DATE_FORMAT(GREATEST(p.publishAt, c.startsAt, c.updatedAt, m.joinedAt)",
      "DATE_FORMAT(LEAST(p.dueAt, c.endsAt)",
      "'%Y-%m-%dT%H:%i:%s.000Z'",
    ])
      expect(sql).toContain(clause);
  }
  async execute(sql: string, values: any[] = []): Promise<any> {
    return this.query(sql, values, false);
  }
  private async query(
    sql: string,
    values: any[],
    locked: boolean,
    pending?: Map<string, RecordState>
  ): Promise<any> {
    this.calls.push({ sql, values, locked });
    if (sql.startsWith("SELECT value FROM system_settings")) {
      expect(values).toEqual(["notifications_paused"]);
      return [this.pause ? [{ value: "true" }] : []];
    }
    if (sql.includes("FROM academy_action_assignments a")) {
      this.assertEligibilitySQL(sql);
      if (!locked) {
        if (this.failScan) throw this.failScan;
        expect(sql).toContain("ORDER BY a.id ASC LIMIT 200");
        expect(sql).toContain(
          `released.datasetId = CONCAT('${NS}', a.id, ':released')`
        );
        expect(sql).toContain("released.datasetId IS NULL");
        expect(sql).toContain("reminder.datasetId IS NULL");
        expect(sql).toContain(
          "DATE_SUB(LEAST(p.dueAt, c.endsAt), INTERVAL 24 HOUR)"
        );
        expect(sql).toContain("INTERVAL 999000 MICROSECOND");
        const ms = Date.parse(values[1].replace(" ", "T") + "Z");
        expect(Date.parse(values[3].replace(" ", "T") + "Z")).toBe(
          Date.parse(CUT)
        );
        const found = this.items
          .filter(item => {
            if (!this.eligible(item)) return false;
            const row = this.row(item),
              available = Date.parse(row.availability),
              end = Date.parse(row.deadline);
            return (
              available <= ms &&
              ms <= end + 999 &&
              ((!this.records.has(`${NS}${item.assignmentId}:released`) &&
                available >= Date.parse(CUT)) ||
                (!this.records.has(`${NS}${item.assignmentId}:deadline`) &&
                  available < end - DAY &&
                  ms >= end - DAY &&
                  ms < end))
            );
          })
          .sort((a, b) => a.assignmentId - b.assignmentId)
          .slice(0, this.malformedCap ? 201 : 200)
          .map(i => this.row(i));
        this.afterScan?.();
        return [found];
      }
      if (this.failFresh) throw new Error("private SQL failure");
      expect(sql).toContain("WHERE a.id = ? AND a.agentId = ?");
      expect(sql).toContain("LIMIT 1 FOR UPDATE");
      return [
        this.items
          .filter(
            i =>
              i.assignmentId === values[0] &&
              i.agentId === values[1] &&
              this.eligible(i)
          )
          .slice(0, 1)
          .map(i => this.row(i)),
      ];
    }
    if (sql.startsWith("INSERT IGNORE INTO management_hq_datasets")) {
      expect(locked).toBe(true);
      expect(pending).toBeDefined();
      expect(sql).toContain("VALUES (?, 'live', ?, 1, ?, UTC_TIMESTAMP(3))");
      const [id, owner, json] = values;
      expect(id.length).toBeLessThanOrEqual(120);
      expect(id.startsWith(NS)).toBe(true);
      expect(Buffer.byteLength(json)).toBeLessThanOrEqual(512);
      expect(json).not.toMatch(/@|Call your|Winter|email|name|evidence/i);
      if (this.records.has(id) || pending!.has(id))
        return [{ affectedRows: 0 }];
      pending!.set(id, {
        mode: "live",
        ownerUserId: owner,
        stateVersion: 1,
        state: JSON.parse(json),
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith("SELECT mode, ownerUserId")) {
      expect(locked).toBe(true);
      const record = this.records.get(values[0]);
      return [record ? [{ ...record, reason: record.state.reason }] : []];
    }
    if (sql.startsWith("UPDATE management_hq_datasets")) {
      expect(locked).toBe(false);
      expect(this.active).toBe(0);
      expect(sql).toContain(
        "mode = 'live' AND ownerUserId = ? AND stateVersion = 1"
      );
      expect(sql).toContain("= 'reserved'");
      if (this.failFinalize) throw new Error("private persistence failure");
      const [json, id, owner] = values,
        record = this.records.get(id);
      if (
        !record ||
        record.mode !== "live" ||
        record.ownerUserId !== owner ||
        record.stateVersion !== 1 ||
        record.state.reason !== "reserved"
      )
        return [{ affectedRows: 0 }];
      record.state = JSON.parse(json);
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }
  async getConnection(): Promise<CampaignConnection> {
    this.connections++;
    const previous = this.tail;
    let unlock!: () => void;
    this.tail = new Promise<void>(resolve => {
      unlock = resolve;
    });
    const pending = new Map<string, RecordState>();
    let acquired = false,
      released = false,
      claimed = false,
      validated = false;
    return {
      beginTransaction: async () => {
        await previous;
        acquired = true;
        this.active++;
      },
      execute: async (sql, values = []) => {
        if (sql.startsWith("SELECT mode, ownerUserId")) validated = true;
        return this.query(sql, values, true, pending);
      },
      commit: async () => {
        for (const [id, record] of pending) {
          this.records.set(id, record);
          claimed = true;
        }
        pending.clear();
        if (claimed && (this.failCommit || this.crashAfterCommit))
          throw new Error("commit outcome uncertain");
      },
      rollback: async () => {
        pending.clear();
      },
      release: () => {
        if (released) throw new Error("double release");
        released = true;
        this.releases++;
        if (acquired) this.active--;
        if (claimed) this.afterClaim?.();
        if (validated) this.beforeTransport?.();
        unlock();
      },
    };
  }
}
function harness(pool = new SqlDouble(), instant = "2026-12-19T10:00:00.000Z") {
  let ms = Date.parse(instant);
  const send = vi.fn<typeof sendDirectEmail>(async (_params, canLaunch) => {
    expect(pool.active).toBe(0);
    expect(pool.connections).toBe(pool.releases);
    return canLaunch?.() === false
      ? { success: false, error: "launch stopped" }
      : { success: true, providerMessageId: "provider-accepted-id" };
  });
  const run = () =>
    processEmails({ pool, now: () => new Date(ms), sendEmail: send });
  return {
    pool,
    send,
    run,
    setTime: (instant: string) => {
      ms = Date.parse(instant);
    },
  };
}
const empty = { accepted: 0, skipped: 0, review: 0, processed: 0 };
const accepted = { accepted: 1, skipped: 0, review: 0, processed: 1 };
function reserve(
  pool: SqlDouble,
  kind: "released" | "deadline",
  status = "accepted"
) {
  pool.records.set(`${NS}1:${kind}`, {
    mode: "live",
    ownerUserId: 11,
    stateVersion: 1,
    state: { kind, status, reason: "terminal" },
  });
}

describe("production campaign action email dispatcher / external SQL double", () => {
  it("sends one new release, then one reminder; repeat and fresh invocation cannot resend", async () => {
    const h = harness();
    expect(await h.run()).toEqual(accepted);
    expect(await h.run()).toEqual(empty);
    h.setTime("2026-12-20T12:00:00.000Z");
    expect(await h.run()).toEqual(accepted);
    expect(await harness(h.pool, "2026-12-20T13:00:00.000Z").run()).toEqual(
      empty
    );
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.send.mock.calls.map(c => c[0].idempotencyKey)).toEqual([
      `${NS}1:released`,
      `${NS}1:deadline`,
    ]);
    expect(
      [...h.pool.records.values()].every(r => r.state.status === "accepted")
    ).toBe(true);
  });
  it("enforces cutoff exactly and never sweeps historical releases, but reminds outstanding old actions", async () => {
    const h = harness();
    h.pool.items[0].updatedAt = "2026-01-01T00:00:00Z";
    h.pool.items[0].publishAt = h.pool.items[0].joinedAt = iso(
      Date.parse(CUT) - 1_000
    );
    expect(await h.run()).toEqual(empty);
    h.setTime("2026-12-20T12:00:00.000Z");
    expect(await h.run()).toEqual(accepted);
    expect(h.send.mock.calls[0][0].idempotencyKey).toBe(`${NS}1:deadline`);
    const exact = harness(undefined, CUT);
    expect(await exact.run()).toEqual(accepted);
  });
  it.each([
    [-1, 0],
    [0, 1],
    [1, 1],
  ])(
    "reminder elapsed UTC threshold offset %i milliseconds",
    async (offset, expected) => {
      const h = harness(undefined, iso(Date.parse(DUE) - DAY + offset));
      reserve(h.pool, "released");
      expect((await h.run()).accepted).toBe(expected);
      expect(h.send).toHaveBeenCalledTimes(expected);
    }
  );
  it.each(["publishAt", "startsAt", "updatedAt", "joinedAt"] as const)(
    "availability uses maximum including %s and never sends early",
    async field => {
      const h = harness();
      h.pool.items[0][field] = "2026-12-19T11:00:00.000Z";
      expect(await h.run()).toEqual(empty);
      h.setTime("2026-12-19T11:00:00.000Z");
      expect(await h.run()).toEqual(accepted);
    }
  );
  it.each([-1, 0, 1])(
    "late availability threshold %i never bursts a release and reminder",
    async offset => {
      const h = harness(undefined, "2026-12-20T12:00:00.000Z");
      h.pool.items[0].joinedAt = iso(Date.parse(DUE) - DAY + offset);
      const result = await h.run();
      expect(result.accepted).toBe(offset <= 0 ? 1 : 0);
      if (offset < 0) {
        expect(result).toMatchObject({ skipped: 1, processed: 2 });
        expect(h.pool.records.get(`${NS}1:released`)?.state.reason).toBe(
          "superseded_by_deadline"
        );
        expect(h.send.mock.calls[0][0].idempotencyKey).toBe(`${NS}1:deadline`);
        expect(await h.run()).toEqual(empty);
      }
      if (offset === 0)
        expect([...h.pool.records.keys()]).toEqual([`${NS}1:released`]);
      if (offset > 0) {
        h.setTime("2026-12-20T12:00:00.001Z");
        expect(await h.run()).toEqual(accepted);
      }
    }
  );
  it.each([
    [0, 1],
    [999, 1],
    [1000, 0],
  ])(
    "inclusive release expiry plus %i milliseconds",
    async (offset, expected) => {
      const h = harness(undefined, iso(Date.parse(DUE) + offset));
      expect((await h.run()).accepted).toBe(expected);
      expect(
        h.send.mock.calls.every(c => c[0].idempotencyKey?.endsWith(":released"))
      ).toBe(true);
    }
  );
  it("uses effective campaign end, ignoring assignment deadline overrides", async () => {
    const h = harness(undefined, "2026-12-20T12:00:00.000Z");
    reserve(h.pool, "released");
    h.pool.items[0].dueAt = "2026-12-25T12:00:00.000Z";
    h.pool.items[0].assignmentDueAt = "2027-01-01T12:00:00.000Z";
    expect(await h.run()).toEqual(accepted);
    expect(h.send.mock.calls[0][0].html).toContain(
      "21 December 2026 at 12:00:00 GMT"
    );
  });
  it.each([
    [
      "2027-03-28T22:59:59.000Z",
      "2027-03-27T22:59:59.000Z",
      "28 March 2027 at 23:59:59 BST",
    ],
    [
      "2027-10-31T23:59:59.000Z",
      "2027-10-30T23:59:59.000Z",
      "31 October 2027 at 23:59:59 GMT",
    ],
  ])(
    "24-hour reminders span UK DST for deadline %s",
    async (deadline, threshold, rendered) => {
      const h = harness(undefined, iso(Date.parse(threshold) - 1));
      reserve(h.pool, "released");
      h.pool.items[0].dueAt = h.pool.items[0].endsAt = deadline;
      expect(await h.run()).toEqual(empty);
      h.setTime(threshold);
      expect(await h.run()).toEqual(accepted);
      expect(h.send.mock.calls[0][0].html).toContain(rendered);
      h.setTime(deadline);
      expect(await h.run()).toEqual(empty);
    }
  );
  const exclusions: [string, Partial<Fixture>][] = [
    ["unjoined", { joined: false }],
    ["inactive", { isActive: false }],
    ["synthetic", { agentId: -1 }],
    ["non-agent", { role: "admin" }],
    ["cancelled", { portalStatus: "cancelled" }],
    ["suspended", { portalStatus: "suspended" }],
    ["in_notice", { portalStatus: "in_notice" }],
    ["onboarding", { portalStatus: "onboarding" }],
    ["password", { password: true }],
    ["CRM suspended", { crmStatus: "suspended" }],
    ["merged", { merged: true }],
    ["business staff (including revoked)", { business: true }],
    ["staff", { staff: true }],
    ["read-only", { email: "  1T0PBSH3@mail.grokbot.com  " }],
    ["unsubscribed", { unsubscribed: true }],
    ["archived campaign", { campaignStatus: "archived" }],
    ["draft campaign", { campaignStatus: "draft" }],
    ["archived plan", { planStatus: "archived" }],
    ["draft plan", { planStatus: "draft" }],
    ["completed", { status: "completed" }],
    ["submitted", { status: "submitted" }],
    ["review", { status: "review" }],
  ];
  it.each(exclusions)(
    "no scan claim or send for %s",
    async (_label, mutation) => {
      const h = harness();
      Object.assign(h.pool.items[0], mutation);
      expect(await h.run()).toEqual(empty);
      expect(h.send).not.toHaveBeenCalled();
      expect(h.pool.records.size).toBe(0);
    }
  );
  it("needs_revision remains eligible, and token preparation alone is not unsubscribe", async () => {
    const h = harness();
    h.pool.items[0].status = "needs_revision";
    expect(await h.run()).toEqual(accepted);
  });
  it.each(exclusions)(
    "fresh %s change between scan and reservation prevents claim",
    async (_label, mutation) => {
      const h = harness();
      h.pool.afterScan = () => Object.assign(h.pool.items[0], mutation);
      expect((await h.run()).accepted).toBe(0);
      expect(h.send).not.toHaveBeenCalled();
      expect(h.pool.records.size).toBe(0);
    }
  );
  it.each(exclusions)(
    "fresh %s change after reservation is a terminal skip",
    async (_label, mutation) => {
      const h = harness();
      h.pool.afterClaim = () => Object.assign(h.pool.items[0], mutation);
      expect(await h.run()).toEqual({ ...empty, skipped: 1, processed: 1 });
      expect(h.send).not.toHaveBeenCalled();
      expect(h.pool.records.get(`${NS}1:released`)?.state.status).toBe(
        "skipped"
      );
      Object.assign(h.pool.items[0], fixture());
      h.pool.afterClaim = undefined;
      expect(await h.run()).toEqual(empty);
    }
  );
  it.each(["agentId", "planId", "campaignId", "memberId"] as const)(
    "stale %s ownership cannot dispatch",
    async field => {
      const h = harness();
      h.pool.afterClaim = () => {
        h.pool.items[0][field]++;
      };
      expect((await h.run()).skipped).toBe(1);
      expect(h.send).not.toHaveBeenCalled();
    }
  );
  it.each(["publishAt", "updatedAt", "joinedAt", "dueAt", "endsAt"] as const)(
    "changed %s after claim is stale",
    async field => {
      const h = harness();
      h.pool.afterClaim = () => {
        h.pool.items[0][field] = iso(Date.parse(h.pool.items[0][field]) + 1000);
      };
      expect((await h.run()).skipped).toBe(1);
      expect(h.send).not.toHaveBeenCalled();
    }
  );
  it("paused before scan or after scan never claims; paused after claim is terminal", async () => {
    for (const stage of ["initial", "scan", "claim"]) {
      const h = harness();
      if (stage === "initial") h.pool.pause = true;
      if (stage === "scan")
        h.pool.afterScan = () => {
          h.pool.pause = true;
        };
      if (stage === "claim")
        h.pool.afterClaim = () => {
          h.pool.pause = true;
        };
      expect((await h.run()).accepted).toBe(0);
      expect(h.send).not.toHaveBeenCalled();
      expect(h.pool.records.size).toBe(stage === "claim" ? 1 : 0);
    }
  });
  it("fresh reservation owner/mode/version change prevents transport", async () => {
    const h = harness();
    h.pool.afterClaim = () => {
      h.pool.records.get(`${NS}1:released`)!.ownerUserId = 99;
    };
    expect(await h.run()).toMatchObject({ accepted: 0, skipped: 1, review: 1 });
    expect(h.send).not.toHaveBeenCalled();
  });
  it("clock is fresh after locks release and inside sender launch guard", async () => {
    const h = harness(undefined, DUE);
    h.pool.beforeTransport = () => h.setTime(iso(Date.parse(DUE) + 1000));
    expect((await h.run()).skipped).toBe(1);
    expect(h.send).not.toHaveBeenCalled();
    const guard = harness(undefined, DUE);
    guard.send.mockImplementation(async (_params, canLaunch) => {
      guard.setTime(iso(Date.parse(DUE) + 1000));
      expect(canLaunch?.()).toBe(false);
      return { success: false, error: "launch stopped" };
    });
    expect((await guard.run()).review).toBe(1);
  });
  it("simultaneous invocations atomically own at most one reservation per kind", async () => {
    const h = harness();
    const results = await Promise.all(Array.from({ length: 8 }, () => h.run()));
    expect(results.reduce((n, result) => n + result.accepted, 0)).toBe(1);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.pool.records.size).toBe(1);
    expect(h.pool.connections).toBe(h.pool.releases);
  });
  it.each([
    "failed",
    "thrown",
    "uncertain",
    "success without id",
    "contradictory acceptance",
    "accepted then finalize failed",
  ])("%s cannot resend after repeat/restart", async scenario => {
    const h = harness();
    if (scenario === "failed")
      h.send.mockResolvedValue({
        success: false,
        error: "private recipient/provider error",
      });
    if (scenario === "thrown")
      h.send.mockRejectedValue(new Error("private address@example.test"));
    if (scenario === "uncertain") h.send.mockResolvedValue(undefined as any);
    if (scenario === "success without id")
      h.send.mockResolvedValue({ success: true });
    if (scenario === "contradictory acceptance")
      h.send.mockResolvedValue({
        success: true,
        providerMessageId: "id",
        error: "rejected",
      });
    if (scenario === "accepted then finalize failed")
      h.pool.failFinalize = true;
    const result = await h.run();
    expect(result.review).toBe(1);
    expect(result.accepted).toBe(
      scenario === "accepted then finalize failed" ? 1 : 0
    );
    expect(JSON.stringify(result)).not.toContain("private");
    h.pool.failFinalize = false;
    expect(await h.run()).toEqual(empty);
    expect(await harness(h.pool).run()).toEqual(empty);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.pool.records.get(`${NS}1:released`)?.state.status).toBe("review");
  });
  it("bounds a hanging provider wait to the run budget and never resends even after late acceptance", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const h = harness();
      let settle!: (value: {
        success: boolean;
        providerMessageId: string;
      }) => void;
      h.send.mockImplementation(
        () =>
          new Promise(resolve => {
            settle = resolve;
          })
      );
      const pending = h.run();
      for (let i = 0; i < 100 && !h.send.mock.calls.length; i++)
        await Promise.resolve();
      expect(h.send).toHaveBeenCalledTimes(1);
      expect(h.pool.active).toBe(0);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await pending).toEqual({ ...empty, review: 1, processed: 1 });
      settle({ success: true, providerMessageId: "late-acceptance" });
      await Promise.resolve();
      expect(await h.run()).toEqual(empty);
      expect(h.send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("uncertain provider plus failed finalization is one review event and still terminal", async () => {
    const h = harness();
    h.send.mockResolvedValue(undefined as any);
    h.pool.failFinalize = true;
    expect(await h.run()).toEqual({ ...empty, review: 1, processed: 1 });
    expect(await h.run()).toEqual(empty);
    expect(h.send).toHaveBeenCalledTimes(1);
  });
  it("after a paused release window, only one catch-up deadline notice is sent", async () => {
    const h = harness();
    h.pool.pause = true;
    expect(await h.run()).toEqual(empty);
    h.pool.pause = false;
    h.setTime("2026-12-20T12:30:00.000Z");
    expect(await h.run()).toEqual({
      accepted: 1,
      skipped: 1,
      review: 0,
      processed: 2,
    });
    expect(h.send.mock.calls[0][0].idempotencyKey).toBe(`${NS}1:deadline`);
    expect(h.pool.records.get(`${NS}1:released`)?.state.status).toBe("skipped");
    expect(await h.run()).toEqual(empty);
    expect(h.send).toHaveBeenCalledTimes(1);
  });
  it.each([
    "title",
    "campaignTitle",
    "email",
    "correspondenceEmailKind",
    "personalEmail",
  ] as const)("fresh %s change fails closed before transport", async field => {
    const h = harness();
    h.pool.afterClaim = () => {
      h.pool.items[0][field] = "changed";
    };
    expect((await h.run()).skipped).toBe(1);
    expect(h.send).not.toHaveBeenCalled();
  });
  it("crash/uncertain commit after durable claim never launches or replays", async () => {
    const h = harness();
    h.pool.crashAfterCommit = true;
    await expect(h.run()).rejects.toThrow("reservation failed");
    expect(h.send).not.toHaveBeenCalled();
    h.pool.crashAfterCommit = false;
    expect(await harness(h.pool).run()).toEqual(empty);
    expect(h.pool.records.get(`${NS}1:released`)?.state).toMatchObject({
      status: "review",
      reason: "reserved",
    });
  });
  it("fresh SQL failure fails closed and leaves review tombstone", async () => {
    const h = harness();
    h.pool.afterClaim = () => {
      h.pool.failFresh = true;
    };
    await expect(h.run()).rejects.toThrow("fresh validation failed");
    expect(h.send).not.toHaveBeenCalled();
    expect(h.pool.records.get(`${NS}1:released`)?.state.status).toBe("review");
    h.pool.failFresh = false;
    h.pool.afterClaim = undefined;
    expect(await h.run()).toEqual(empty);
  });
  it.each([
    "academy_action_campaigns",
    "academy_action_campaign_items",
    "academy_action_campaign_members",
  ])("only exact missing %s table safely no-ops", async table => {
    const h = harness();
    h.pool.failScan = {
      errno: 1146,
      sqlMessage: `Table 'portal.${table}' doesn't exist`,
    };
    expect(await h.run()).toEqual(empty);
    expect(h.send).not.toHaveBeenCalled();
  });
  it.each([
    "management_hq_datasets",
    "users",
    "email_unsubscribes",
    "academy_action_assignments",
  ])("unrelated missing %s table fails closed", async table => {
    const h = harness();
    h.pool.failScan = {
      errno: 1146,
      sqlMessage: `Table 'portal.${table}' doesn't exist`,
    };
    await expect(h.run()).rejects.toThrow("candidate query failed");
    expect(h.pool.records.size).toBe(0);
    expect(h.send).not.toHaveBeenCalled();
  });
  it("unrelated SQL permissions and pause read failures fail closed", async () => {
    const h = harness();
    h.pool.failScan = { errno: 1142, sqlMessage: "private permissions denied" };
    await expect(h.run()).rejects.toThrow("candidate query failed");
    expect(h.send).not.toHaveBeenCalled();
    const pool = new SqlDouble();
    pool.execute = async () => {
      throw new Error("pause read failed");
    };
    await expect(harness(pool).run()).rejects.toThrow("pause read failed");
    expect(pool.records.size).toBe(0);
  });
  it("large queues progress 200 then remaining; malformed 201-row return has no writes/sends", async () => {
    const h = harness();
    h.pool.items = Array.from({ length: 392 }, (_, i) => fixture(i + 1));
    expect((await h.run()).accepted).toBe(200);
    expect((await h.run()).accepted).toBe(192);
    expect(await h.run()).toEqual(empty);
    const bad = harness();
    bad.pool.items = Array.from({ length: 201 }, (_, i) => fixture(i + 1));
    bad.pool.malformedCap = true;
    expect(await bad.run()).toEqual({ ...empty, review: 1 });
    expect(bad.pool.records.size).toBe(0);
    expect(bad.send).not.toHaveBeenCalled();
  });
  it.each([
    null,
    "",
    "  ",
    "bad",
    "agent@localhost",
    "agent@example.test\r\nBcc:x@y.test",
    "a\u0000@example.test",
  ])(
    "invalid fallback email %s is a durable skipped reservation",
    async email => {
      const h = harness();
      h.pool.items[0].email = email;
      expect(await h.run()).toEqual({ ...empty, skipped: 1, processed: 1 });
      expect(h.send).not.toHaveBeenCalled();
      expect(await h.run()).toEqual(empty);
    }
  );
  it("valid selected correspondence address uses userId resolution; unsafe selected address is skipped", async () => {
    const h = harness();
    h.pool.items[0].correspondenceEmailKind = "personal";
    h.pool.items[0].personalEmail = " person@example.test ";
    h.pool.items[0].email = null;
    expect(await h.run()).toEqual(accepted);
    expect(h.send.mock.calls[0][0]).toMatchObject({
      userId: 11,
      toEmail: "",
      toName: "Agent",
    });
    const unsafe = harness();
    unsafe.pool.items[0].correspondenceEmailKind = "personal";
    unsafe.pool.items[0].personalEmail = "a\u0000@example.test";
    expect((await unsafe.run()).skipped).toBe(1);
    expect(unsafe.send).not.toHaveBeenCalled();
  });
  it("escapes titles/campaign, emits exact UK deadline and fixed button; no overrides/private durable content", async () => {
    const h = harness();
    h.pool.items[0].title = `<script>"A" & 'B'</script>\r\nInjected: value`;
    h.pool.items[0].campaignTitle = `<img src=x> & "Campaign"`;
    expect(await h.run()).toEqual(accepted);
    const params = h.send.mock.calls[0][0];
    expect(params.html).toContain(
      "&lt;script&gt;&quot;A&quot; &amp; &#39;B&#39;&lt;/script&gt;"
    );
    expect(params.html).toContain(
      "&lt;img src=x&gt; &amp; &quot;Campaign&quot;"
    );
    expect(params.html).toContain("21 December 2026 at 12:00:00 GMT");
    expect(params.html).toContain(
      'href="https://portal.thejltgroup.co.uk/academy/actions"'
    );
    expect(params.subject).not.toMatch(/[\r\n]/);
    expect(params.subject.length).toBeLessThan(320);
    expect(params).not.toHaveProperty("auditUserId");
    expect(params).not.toHaveProperty("preRenderedHtml");
    expect(params).not.toHaveProperty("overrideSubject");
    const writes = h.pool.calls.filter(c =>
      /^(INSERT|UPDATE|DELETE|CREATE|ALTER|REPLACE)/.test(c.sql)
    );
    expect(writes.length).toBe(2);
    expect(writes.every(c => c.sql.includes("management_hq_datasets"))).toBe(
      true
    );
    expect(JSON.stringify([...h.pool.records.values()])).not.toMatch(
      /@|script|Campaign|evidence/
    );
  });
  it("implementation is additive and contains no runtime DDL, operational writes, scheduler or in-memory dedupe", () => {
    const source = readFileSync(
      new URL("./academy-campaign-action-emails.ts", import.meta.url),
      "utf8"
    );
    expect(source).not.toMatch(
      /\b(?:CREATE TABLE|ALTER TABLE|DELETE FROM|setInterval|node-cron|new Set|new Map)\b/
    );
    expect(source).not.toMatch(
      /(?:INSERT(?: IGNORE)? INTO|UPDATE) (?:academy_|momentum_|in_app|email_unsubscribes)/
    );
    expect(source).toContain("import type { sendDirectEmail }");
    expect(source).toContain('await import("./email")');
    expect(source).toContain('await import("./db")');
  });
});
