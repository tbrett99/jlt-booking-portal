import { describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
vi.mock("./db", () => ({
  getDb: vi.fn(),
  areNotificationsPaused: vi.fn(async () => false),
}));
vi.mock("./email", () => ({
  sendDirectEmail: vi.fn(),
  sendSupportEmail: vi.fn(),
}));
import {
  createMembershipPaymentService,
  type MembershipAccountSnapshot,
  type MembershipPaymentStore,
  type MembershipPaymentTransaction,
} from "./membership-payment-service";
import {
  createMembershipEnforcementDecisionPersistence,
  parseMembershipEnforcementDecisionRow,
  type MembershipEnforcementDecisionRow,
} from "./membership-payment-enforcement-decision";

const activation = new Date("2026-12-01T00:00:00.000Z");
const clock = new Date("2026-12-17T11:00:00.000Z");
type State = MembershipAccountSnapshot & {
  dataset: MembershipEnforcementDecisionRow | null;
  outbox: { kind?: string; dedupeKey: string }[];
  obligations: Record<string, unknown>[];
  audits: number;
};
function harness() {
  let state: State = {
    account: {
      userId: 7,
      failedAttempts: 0,
      outstandingCount: 0,
      outstandingPence: 0,
      runKey: null,
      lastFailedAt: null,
      lastSyncedAt: null,
      historyReviewRequired: false,
      lastError: null,
    } as State["account"],
    control: {
      id: 1,
      enabled: true,
      activatedAt: activation,
      feePolicyApproved: true,
      feeAmountPence: 2500,
    } as State["control"],
    user: {
      id: 7,
      role: "agent",
      isActive: true,
      portalStatus: "active",
      suspensionReason: null,
    } as State["user"],
    profile: {
      userId: 7,
      agentStatus: "active",
      paymentExempt: false,
      suspensionReason: null,
    } as State["profile"],
    events: [],
    settlements: [],
    fees: [],
    dataset: null,
    outbox: [],
    obligations: [],
    audits: 0,
  };
  let fail: "save" | "commit" | "outbox" | "audit" | "checkpoint" | null = null;
  let declineSuspension = false;
  let mutex = Promise.resolve();
  const trace: { sql: string; params: unknown[] }[] = [];
  const store: MembershipPaymentStore = {
    async recordEvent(value) {
      if (!state.events.some(e => e.eventId === value.eventId))
        state.events.push({
          id: state.events.length + 1,
          createdAt: clock,
          ...value,
        } as State["events"][number]);
    },
    async transaction(memberId, work) {
      expect(memberId).toBe(7);
      let release!: () => void;
      const previous = mutex;
      mutex = new Promise<void>(resolve => {
        release = resolve;
      });
      await previous;
      const draft = structuredClone(state);
      const persistence = createMembershipEnforcementDecisionPersistence(
        {
          async execute(query) {
            const q = new MySqlDialect().sqlToQuery(query);
            trace.push(q);
            if (q.sql.startsWith("SELECT"))
              return [
                draft.dataset ? [structuredClone(draft.dataset)] : [],
                [],
              ];
            if (fail === "save")
              throw new Error("synthetic decision storage failure");
            if (q.sql.startsWith("INSERT"))
              draft.dataset = {
                datasetId: q.params[0],
                mode: "live",
                ownerUserId: 0,
                stateVersion: 1,
                state: q.params[1],
              };
            else
              draft.dataset = {
                ...draft.dataset!,
                stateVersion: q.params[0],
                state: q.params[1],
              };
            return [{ affectedRows: 1 }, []];
          },
        },
        memberId
      );
      const tx: MembershipPaymentTransaction = {
        load: async () => structuredClone(draft),
        loadEnforcementDecision: persistence.load,
        saveEnforcementDecision: persistence.save,
        async saveAccount(value) {
          Object.assign(draft.account, value);
        },
        async saveObligation(value) {
          const found = draft.obligations.find(
            o => o.paymentId === value.paymentId
          );
          if (found) Object.assign(found, value);
          else draft.obligations.push({ ...value });
        },
        async getObligation(paymentId) {
          return (
            (draft.obligations.find(o => o.paymentId === paymentId) as any) ??
            null
          );
        },
        async insertFee(value) {
          if (!draft.fees.some(f => f.runKey === value.runKey))
            draft.fees.push({
              id: draft.fees.length + 1,
              ...value,
            } as State["fees"][number]);
        },
        async insertOutbox(value) {
          if (fail === "outbox") throw new Error("synthetic outbox failure");
          if (!draft.outbox.some(o => o.dedupeKey === value.dedupeKey))
            draft.outbox.push({ ...value });
        },
        async markProcessed(ids, at) {
          if (fail === "checkpoint")
            throw new Error("synthetic checkpoint failure");
          for (const e of draft.events)
            if (ids.includes(e.id))
              Object.assign(e, { status: "processed", processedAt: at });
        },
        async suspend(at) {
          if (declineSuspension) return false;
          if (
            draft.user?.suspensionReason !== null ||
            draft.profile?.suspensionReason !== null
          )
            return false;
          Object.assign(draft.user!, {
            portalStatus: "suspended",
            isActive: false,
            suspensionReason: "non_payment",
            suspendedAt: at,
          });
          Object.assign(draft.profile!, {
            agentStatus: "suspended",
            suspensionReason: "non_payment",
            suspendedAt: at,
          });
          if (fail === "audit") throw new Error("synthetic audit failure");
          draft.audits++;
          return true;
        },
        async mirrorLegacy() {},
        async insertSettlement(value) {
          const s = {
            id: draft.settlements.length + 1,
            ...value,
          } as State["settlements"][number];
          draft.settlements.push(s);
          return s;
        },
        async getOutbox() {
          return null;
        },
        async updateOutbox() {
          return false;
        },
      };
      try {
        const result = await work(tx);
        if (fail === "commit") throw new Error("synthetic commit failure");
        state = draft;
        return result;
      } finally {
        release();
      }
    },
    async pendingUserIds(limit) {
      const decision = parseMembershipEnforcementDecisionRow(state.dataset, 7);
      return state.events.some(e => ["pending", "failed"].includes(e.status)) ||
        decision?.status === "deferred"
        ? [7].slice(0, limit)
        : [];
    },
    async outboxCandidates() {
      return [];
    },
    async health() {},
    async accountError(_, error) {
      state.account.lastError = error;
    },
  };
  const send = vi.fn();
  const api = createMembershipPaymentService({
    store,
    now: () => clock,
    sendAgent: send,
    sendSupport: send,
  });
  async function record(
    n: number,
    override: Partial<State["events"][number]> = {}
  ) {
    await api.recordMembershipPaymentEvent({
      eventId: `EV-${n}`,
      userId: 7,
      paymentId: "PM-7",
      action: "failed",
      occurredAt: new Date(activation.getTime() + n * 60000),
      amountPence: 8700,
      currency: "GBP",
      source: "webhook",
      rawPayload: {},
      ...override,
    });
  }
  return {
    api,
    store,
    record,
    send,
    trace,
    get state() {
      return state;
    },
    get decision() {
      return parseMembershipEnforcementDecisionRow(state.dataset, 7);
    },
    failure(value: typeof fail) {
      fail = value;
    },
    decline(value: boolean) {
      declineSuspension = value;
    },
  };
}
async function three(h: ReturnType<typeof harness>) {
  for (const n of [1, 2, 3]) await h.record(n);
}

describe("durable membership enforcement decisions", () => {
  it("applies exactly at three distinct failures, atomically recording decision/audit/outbox without sending", async () => {
    const h = harness();
    await three(h);
    const result = await h.api.processMembershipPaymentAccount(7);
    expect(result).toMatchObject({
      suspended: true,
      failedAttempts: 3,
      outstandingCount: 1,
      processedEvents: 3,
    });
    expect(h.decision).toMatchObject({
      status: "applied",
      reasonCode: "suspended_non_payment",
      failedAttempts: 3,
      outstandingCount: 1,
      userId: 7,
    });
    expect(h.state.audits).toBe(1);
    expect(h.state.fees).toHaveLength(1);
    expect(
      h.state.outbox.filter(o => o.kind === "suspension_support")
    ).toHaveLength(1);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.trace.some(q => q.sql.includes("FOR UPDATE"))).toBe(true);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.decision?.status).toBe("applied");
    expect(h.state.audits).toBe(1);
  });
  it.each(["user", "profile"] as const)(
    "persists retryable missing %s and enforces without a fourth failure",
    async missing => {
      const h = harness();
      const original = structuredClone(h.state[missing]);
      h.state[missing] = null;
      await three(h);
      await h.api.processMembershipPaymentAccount(7);
      expect(h.decision).toMatchObject({
        status: "deferred",
        reasonCode: "missing_records",
      });
      expect(h.state.events.every(e => e.status === "processed")).toBe(true);
      expect(h.state.audits).toBe(0);
      Object.assign(h.state, { [missing]: original });
      expect(await h.store.pendingUserIds(10)).toEqual([7]);
      await h.api.processPendingMembershipAccounts();
      expect(h.decision?.status).toBe("applied");
      expect(h.state.events).toHaveLength(3);
      expect(h.state.audits).toBe(1);
    }
  );
  it("reconsiders genuinely inconsistent current records, not protected paused status", async () => {
    const h = harness();
    h.state.profile!.agentStatus = null;
    await three(h);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.decision).toMatchObject({
      status: "deferred",
      reasonCode: "inconsistent_records",
    });
    h.state.profile!.agentStatus = "active";
    await h.api.processMembershipPaymentAccount(7);
    expect(h.decision?.status).toBe("applied");
  });
  it("preserves retryable SQL-CAS refusal for a later account pass", async () => {
    const h = harness();
    h.decline(true);
    await three(h);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.decision).toMatchObject({
      status: "deferred",
      reasonCode: "suspension_not_applied",
    });
    h.decline(false);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.decision?.status).toBe("applied");
  });
  it.each([
    ["manual", "existing_suspension_reason"],
    ["empty", "existing_suspension_reason"],
    ["whitespace", "existing_suspension_reason"],
    ["exempt", "payment_exempt"],
    ["paused", "paused"],
    ["cancelled", "cancelled"],
    ["notice", "in_notice"],
    ["onboarding", "onboarding"],
    ["inactive", "inactive"],
    ["role", "role_excluded"],
    ["suspended", "already_suspended"],
  ])(
    "protects %s and does not reconsider a blocked checkpoint",
    async (kind, reasonCode) => {
      const h = harness();
      const user = structuredClone(h.state.user),
        profile = structuredClone(h.state.profile);
      if (kind === "manual") h.state.user!.suspensionReason = "manual";
      if (kind === "empty") h.state.user!.suspensionReason = "";
      if (kind === "whitespace") h.state.profile!.suspensionReason = " ";
      if (kind === "exempt") h.state.profile!.paymentExempt = true;
      if (kind === "paused" || kind === "cancelled" || kind === "suspended")
        h.state.profile!.agentStatus = kind;
      if (kind === "notice") h.state.user!.portalStatus = "in_notice";
      if (kind === "onboarding") h.state.user!.portalStatus = "onboarding";
      if (kind === "inactive") h.state.user!.isActive = false;
      if (kind === "role") h.state.user!.role = "admin";
      const before = structuredClone({
        user: h.state.user,
        profile: h.state.profile,
      });
      await three(h);
      await h.api.processMembershipPaymentAccount(7);
      expect(h.decision).toMatchObject({ status: "blocked", reasonCode });
      expect(h.state.audits).toBe(0);
      expect({ user: h.state.user, profile: h.state.profile }).toEqual(before);
      h.state.user = user;
      h.state.profile = profile;
      await h.api.processMembershipPaymentAccount(7);
      expect(h.state.audits).toBe(0);
      expect(h.decision?.status).toBe("historical_review");
      await h.record(4);
      await h.api.processMembershipPaymentAccount(7);
      expect(h.state.audits).toBe(1);
    }
  );
  it.each(["manual", "paused", "exempt", "role", "inactive"])(
    "does not hide known %s exclusion behind a missing record",
    async kind => {
      const h = harness();
      h.state.profile = null;
      if (kind === "manual") h.state.user!.suspensionReason = "manual";
      if (kind === "paused") h.state.user!.portalStatus = "paused";
      if (kind === "role") h.state.user!.role = "admin";
      if (kind === "inactive") h.state.user!.isActive = false;
      if (kind === "exempt") {
        h.state.profile = {
          userId: 7,
          paymentExempt: true,
        } as State["profile"];
        h.state.user = null;
      }
      await three(h);
      await h.api.processMembershipPaymentAccount(7);
      expect(h.decision?.status).toBe("blocked");
    }
  );
  it("does not use completed legacy live events without a prior deferred decision as catch-up permission", async () => {
    const h = harness();
    await three(h);
    for (const e of h.state.events) e.status = "processed";
    await h.api.processMembershipPaymentAccount(7);
    expect(h.decision).toMatchObject({
      status: "historical_review",
      reasonCode: "no_authorized_live_trigger",
      triggerEventId: null,
    });
    expect(h.state.audits).toBe(0);
  });
  it.each(["preactivation", "bulk_history", "neveractivated", "disabled"])(
    "never catches up %s failures or enables controls",
    async kind => {
      const h = harness();
      await three(h);
      if (kind === "preactivation")
        for (const e of h.state.events)
          e.occurredAt = new Date(activation.getTime() - 60000);
      if (kind === "bulk_history")
        for (const e of h.state.events) e.source = "backfill";
      if (kind === "neveractivated") {
        h.state.control!.enabled = false;
        h.state.control!.activatedAt = null;
      }
      if (kind === "disabled") h.state.control!.enabled = false;
      const control = structuredClone(h.state.control);
      await h.api.processMembershipPaymentAccount(7);
      await h.api.processMembershipPaymentAccount(7);
      expect(h.state.control).toEqual(control);
      expect(h.state.audits).toBe(0);
      expect(h.decision?.status).not.toBe("deferred");
      if (kind === "neveractivated") {
        h.state.control!.enabled = true;
        h.state.control!.activatedAt = clock;
        await h.api.processMembershipPaymentAccount(7);
        expect(h.state.audits).toBe(0);
      }
    }
  );
  it("preserves explicitly deferred authorization across a rules pause but never applies during it", async () => {
    const h = harness();
    const profile = h.state.profile;
    h.state.profile = null;
    await three(h);
    await h.api.processMembershipPaymentAccount(7);
    h.state.profile = profile;
    h.state.control!.enabled = false;
    await h.api.processMembershipPaymentAccount(7);
    expect(h.decision).toMatchObject({
      status: "deferred",
      reasonCode: "rules_disabled",
    });
    expect(h.state.audits).toBe(0);
    h.state.control!.enabled = true;
    await h.api.processMembershipPaymentAccount(7);
    expect(h.decision?.status).toBe("applied");
  });
  it("retains actual applied suspension evidence across repeated rules pauses and resumes without another audit or notice", async () => {
    const h = harness();
    await three(h);
    await h.api.processMembershipPaymentAccount(7);
    const applied = h.decision!;
    const actual = structuredClone({
      user: h.state.user,
      profile: h.state.profile,
    });
    const notices = structuredClone(h.state.outbox);
    for (const enabled of [false, false, true, true, false, true]) {
      h.state.control!.enabled = enabled;
      expect(await h.api.processMembershipPaymentAccount(7)).toMatchObject({
        suspended: false,
        failedAttempts: 3,
        outstandingCount: 1,
      });
      expect(h.decision).toMatchObject({
        status: "applied",
        reasonCode: "suspended_non_payment",
        triggerEventId: applied.triggerEventId,
      });
      expect({ user: h.state.user, profile: h.state.profile }).toEqual(actual);
      expect(h.state.audits).toBe(1);
      expect(h.state.outbox).toEqual(notices);
    }
    expect(h.send).not.toHaveBeenCalled();
  });
  it.each([
    "trigger_missing",
    "trigger_ignored",
    "trigger_history",
    "activation_changed",
    "reason_changed",
    "settled",
    "future_decision",
  ])(
    "does not retain unsubstantiated applied evidence while paused: %s",
    async variation => {
      const h = harness();
      await three(h);
      await h.api.processMembershipPaymentAccount(7);
      const trigger = h.state.events.find(
        e => e.eventId === h.decision!.triggerEventId
      )!;
      h.state.control!.enabled = false;
      if (variation === "trigger_missing")
        h.state.events = h.state.events.filter(e => e !== trigger);
      if (variation === "trigger_ignored") trigger.status = "ignored";
      if (variation === "trigger_history") trigger.source = "bulk_history";
      if (variation === "activation_changed")
        h.state.control!.activatedAt = clock;
      if (variation === "reason_changed")
        h.state.user!.suspensionReason = "manual";
      if (variation === "settled")
        h.state.settlements.push({
          id: 1,
          userId: 7,
          paymentId: "PM-7",
          decisionAt: clock,
          settledAt: clock,
          resolutionKind: "received",
        } as State["settlements"][number]);
      if (variation === "future_decision")
        h.state.dataset!.state = {
          ...h.decision,
          evaluatedAt: "2027-01-01T00:00:00.000Z",
        };
      const actual = structuredClone({
        user: h.state.user,
        profile: h.state.profile,
      });
      await h.api.processMembershipPaymentAccount(7);
      expect(h.decision?.status).not.toBe("applied");
      expect(h.state.audits).toBe(1);
      expect({ user: h.state.user, profile: h.state.profile }).toEqual(actual);
      expect(
        h.state.outbox.filter(o => o.kind === "suspension_support")
      ).toHaveLength(1);
    }
  );
  it("makes a newly protected deferred account blocked, never indefinitely retryable", async () => {
    const h = harness();
    h.state.profile = null;
    await three(h);
    await h.api.processMembershipPaymentAccount(7);
    h.state.user!.suspensionReason = "non_payment";
    await h.api.processMembershipPaymentAccount(7);
    expect(h.decision?.status).toBe("blocked");
    expect(h.state.user!.suspensionReason).toBe("non_payment");
    expect(h.state.audits).toBe(0);
  });
  it("records protected exclusions while rules are paused and does not reconsider them on resume", async () => {
    const h = harness();
    const profile = h.state.profile;
    h.state.profile = null;
    await three(h);
    await h.api.processMembershipPaymentAccount(7);
    h.state.profile = profile;
    h.state.control!.enabled = false;
    h.state.user!.suspensionReason = "manual";
    await h.api.processMembershipPaymentAccount(7);
    expect(h.decision).toMatchObject({
      status: "blocked",
      reasonCode: "existing_suspension_reason",
    });
    h.state.control!.enabled = true;
    h.state.user!.suspensionReason = null;
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.audits).toBe(0);
    expect(h.decision?.status).toBe("historical_review");
  });
  it.each([
    "trigger_missing",
    "trigger_ignored",
    "trigger_history",
    "activation_changed",
    "resolved",
    "future_decision",
  ])("revalidates deferred authorization: %s", async variation => {
    const h = harness();
    const profile = h.state.profile;
    h.state.profile = null;
    await three(h);
    await h.api.processMembershipPaymentAccount(7);
    h.state.profile = profile;
    const trigger = h.state.events.find(
      e => e.eventId === h.decision!.triggerEventId
    )!;
    if (variation === "trigger_missing")
      h.state.events = h.state.events.filter(e => e !== trigger);
    if (variation === "trigger_ignored") trigger.status = "ignored";
    if (variation === "trigger_history") trigger.source = "bulk_history";
    if (variation === "activation_changed")
      h.state.control!.activatedAt = clock;
    if (variation === "resolved")
      h.state.settlements.push({
        id: 1,
        userId: 7,
        paymentId: "PM-7",
        decisionAt: clock,
        settledAt: clock,
        resolutionKind: "received",
      } as State["settlements"][number]);
    if (variation === "future_decision")
      h.state.dataset!.state = {
        ...h.decision,
        evaluatedAt: "2027-01-01T00:00:00.000Z",
      };
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.audits).toBe(0);
    expect(h.decision?.status).not.toBe("applied");
  });
  it.each(["save", "commit", "outbox", "audit", "checkpoint"] as const)(
    "rolls back decision, both statuses, counters, fees, outbox and checkpoint when %s fails",
    async boundary => {
      const h = harness();
      await three(h);
      const before = structuredClone(h.state);
      h.failure(boundary);
      await expect(h.api.processMembershipPaymentAccount(7)).rejects.toThrow(
        "synthetic"
      );
      expect(h.state.dataset).toBeNull();
      expect(h.state.user).toEqual(before.user);
      expect(h.state.profile).toEqual(before.profile);
      expect(h.state.events).toEqual(before.events);
      expect(h.state.outbox).toHaveLength(0);
      expect(h.state.fees).toHaveLength(0);
      expect(h.state.obligations).toHaveLength(0);
      expect(h.state.account.failedAttempts).toBe(0);
      h.failure(null);
      await h.api.processMembershipPaymentAccount(7);
      expect(h.decision?.status).toBe("applied");
    }
  );
  it("serializes concurrent deferred reconsideration and records one suspension", async () => {
    const h = harness();
    const profile = h.state.profile;
    h.state.profile = null;
    await three(h);
    await h.api.processMembershipPaymentAccount(7);
    h.state.profile = profile;
    await Promise.all([
      h.api.processMembershipPaymentAccount(7),
      h.api.processMembershipPaymentAccount(7),
    ]);
    expect(h.state.audits).toBe(1);
    expect(
      h.state.outbox.filter(o => o.kind === "suspension_support")
    ).toHaveLength(1);
    expect(h.decision?.status).toBe("applied");
  });
  it.each(["user", "profile", "event"])(
    "rejects cross-account %s snapshot data",
    async kind => {
      const h = harness();
      await three(h);
      if (kind === "user") h.state.user!.id = 8;
      if (kind === "profile") h.state.profile!.userId = 8;
      if (kind === "event") h.state.events[0].userId = 8;
      await expect(h.api.processMembershipPaymentAccount(7)).rejects.toThrow(
        "another user"
      );
      expect(h.state.dataset).toBeNull();
      expect(h.state.audits).toBe(0);
    }
  );
  it.each(["owner", "mode", "id", "malformed"])(
    "rejects corrupt decision %s before checkpointing or suspension",
    async kind => {
      const h = harness();
      h.state.profile = null;
      await three(h);
      await h.api.processMembershipPaymentAccount(7);
      if (kind === "owner") h.state.dataset!.ownerUserId = 7;
      if (kind === "mode") h.state.dataset!.mode = "sample";
      if (kind === "id")
        h.state.dataset!.datasetId = "membership-enforcement-decision-v1:8";
      if (kind === "malformed") h.state.dataset!.state = "bad json";
      await h.record(4);
      const before = structuredClone(h.state.dataset);
      await expect(h.api.processMembershipPaymentAccount(7)).rejects.toThrow(
        "Invalid enforcement decision metadata"
      );
      expect(h.state.dataset).toEqual(before);
      expect(h.state.events.at(-1)!.status).toBe("pending");
      expect(h.state.audits).toBe(0);
    }
  );
  it("settles explicit arrears without reinstatement or clearing retained nonempty reasons", async () => {
    const h = harness();
    await three(h);
    await h.api.processMembershipPaymentAccount(7);
    await h.api.recordManualMembershipSettlement({
      userId: 7,
      paymentId: "PM-7",
      actorId: 9,
      reference: "Synthetic full receipt",
      notes: "Synthetic confirmed full receipt",
      settledAt: clock,
      amountPence: 8700,
    });
    expect(h.decision).toMatchObject({
      status: "clear",
      reasonCode: "arrears_clear",
    });
    expect(h.state.user!.suspensionReason).toBe("non_payment");
    expect(h.state.profile!.suspensionReason).toBe("non_payment");
    expect(h.state.user!.portalStatus).toBe("suspended");
    expect(h.state.account.outstandingCount).toBe(0);
  });
});
