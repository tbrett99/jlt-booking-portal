import { describe, expect, it, vi } from "vitest";
// Importing these modules must never initialize a database or contact Resend.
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
  type MembershipPaymentStore,
  type MembershipPaymentTransaction,
  type MembershipAccountSnapshot,
  type RecordMembershipPaymentEventInput,
  type FrozenMembershipEmail,
} from "./membership-payment-service";

type Outbox = NonNullable<
  Awaited<ReturnType<MembershipPaymentTransaction["getOutbox"]>>
>;
type State = MembershipAccountSnapshot & {
  outbox: Outbox[];
  obligations: Record<string, unknown>[];
  legacy: unknown[];
};
const activation = new Date("2026-10-01T00:00:00Z");
function makeState(): State {
  return {
    account: {
      userId: 7,
      failedAttempts: 0,
      outstandingPence: 0,
      outstandingCount: 0,
      runKey: null,
      lastFailedAt: null,
      lastSyncedAt: null,
      lastError: null,
      historyReviewRequired: false,
      updatedAt: activation,
    },
    control: {
      id: 1,
      enabled: true,
      activatedAt: activation,
      feeAmountPence: 2500,
      feePolicyApproved: true,
      feeCollectionMode: "staff_approval",
      lastEventSyncAt: null,
      lastSuccessAt: null,
      lastError: null,
      updatedAt: activation,
    } as State["control"],
    user: {
      id: 7,
      name: "Ava <Agent>",
      email: "login@example.com",
      role: "agent",
      isActive: true,
      portalStatus: "active",
      suspendedAt: null,
      suspensionReason: null,
    } as State["user"],
    profile: {
      userId: 7,
      agentStatus: "active",
      paymentExempt: false,
      suspensionReason: null,
      correspondenceEmailKind: "business",
      businessEmail: "operational@example.com",
      jltEmail: "jlt@example.com",
    } as State["profile"],
    events: [],
    settlements: [],
    fees: [],
    outbox: [],
    obligations: [],
    legacy: [],
  };
}
function harness() {
  let state = makeState();
  let clock = new Date("2026-11-01T12:00:00Z");
  let failCommit = false;
  let pause = false;
  let tokenNumber = 0;
  const health = vi.fn();
  let mutex = Promise.resolve();
  const store: MembershipPaymentStore = {
    async recordEvent(value) {
      const existing = state.events.find(e => e.eventId === value.eventId);
      if (existing) {
        if (existing.userId === null)
          Object.assign(existing, value, { status: "pending" });
        else if (
          existing.userId !== value.userId ||
          existing.paymentId !== value.paymentId ||
          existing.action !== value.action
        )
          throw new Error("Conflicting mapped membership event ID");
        return;
      }
      state.events.push({
        id: state.events.length + 1,
        createdAt: clock,
        processedAt: null,
        lastError: null,
        ...value,
      } as State["events"][number]);
    },
    async transaction(memberId, work) {
      if (memberId === 99) throw new Error("broken account");
      let release!: () => void;
      const previous = mutex;
      mutex = new Promise<void>(resolve => {
        release = resolve;
      });
      await previous;
      const draft = structuredClone(state);
      const tx: MembershipPaymentTransaction = {
        async load() {
          return structuredClone(draft);
        },
        async saveAccount(value) {
          Object.assign(draft.account, value);
        },
        async saveObligation(value) {
          const existing = draft.obligations.find(
            p => p.paymentId === value.paymentId
          );
          if (existing) Object.assign(existing, value);
          else draft.obligations.push({ ...value });
        },
        async getObligation(paymentId) {
          return structuredClone(
            draft.obligations.find(p => p.paymentId === paymentId) ?? null
          ) as Awaited<
            ReturnType<MembershipPaymentTransaction["getObligation"]>
          >;
        },
        async insertFee(value) {
          if (!draft.fees.some(f => f.runKey === value.runKey))
            draft.fees.push({
              id: draft.fees.length + 1,
              createdAt: clock,
              updatedAt: clock,
              paymentId: null,
              approvedById: null,
              settledById: null,
              lastError: null,
              ...value,
            } as State["fees"][number]);
        },
        async insertOutbox(value) {
          if (!draft.outbox.some(o => o.dedupeKey === value.dedupeKey))
            draft.outbox.push({
              id: draft.outbox.length + 1,
              status: "pending",
              attempts: 0,
              firstAttemptAt: null,
              nextAttemptAt: null,
              lockedUntil: null,
              lockToken: null,
              providerMessageId: null,
              recipientEmail: null,
              lastError: null,
              createdAt: clock,
              updatedAt: clock,
              ...value,
            } as Outbox);
        },
        async markProcessed(ids, at) {
          for (const event of draft.events)
            if (ids.includes(event.id))
              Object.assign(event, {
                status: "processed",
                processedAt: at,
                lastError: null,
              });
        },
        async suspend(at) {
          if (
            draft.user?.portalStatus !== "active" ||
            draft.profile?.agentStatus !== "active"
          )
            return false;
          Object.assign(draft.user, {
            portalStatus: "suspended",
            isActive: false,
            suspendedAt: at,
            suspensionReason: "non_payment",
          });
          Object.assign(draft.profile, {
            agentStatus: "suspended",
            suspendedAt: at,
            suspensionReason: "non_payment",
          });
          return true;
        },
        async mirrorLegacy(result, at) {
          draft.legacy.push({ result, at });
        },
        async insertSettlement(value) {
          const row = {
            id: draft.settlements.length + 1,
            createdAt: clock,
            ...value,
          } as State["settlements"][number];
          draft.settlements.push(row);
          return structuredClone(row);
        },
        async getOutbox(id) {
          return structuredClone(draft.outbox.find(o => o.id === id) ?? null);
        },
        async updateOutbox(id, value, expectedToken) {
          const row = draft.outbox.find(o => o.id === id);
          if (
            !row ||
            (expectedToken !== undefined && row.lockToken !== expectedToken)
          )
            return false;
          Object.assign(row, value);
          return true;
        },
      };
      try {
        const result = await work(tx);
        if (failCommit) {
          failCommit = false;
          throw new Error("crash before transaction commit");
        }
        state = draft;
        return result;
      } finally {
        release();
      }
    },
    async pendingUserIds(limit) {
      return Array.from(
        new Set(
          state.events
            .filter(e => ["pending", "failed"].includes(e.status))
            .map(e => e.userId!)
        )
      ).slice(0, limit);
    },
    async outboxCandidates(at, limit) {
      return state.outbox
        .filter(
          o =>
            ["pending", "failed", "sending"].includes(o.status) &&
            (!o.nextAttemptAt || o.nextAttemptAt <= at) &&
            (!o.lockedUntil || o.lockedUntil <= at)
        )
        .slice(0, limit);
    },
    health,
    async accountError(_, error) {
      state.account.lastError = error;
    },
  };
  const sends: (FrozenMembershipEmail & { idempotencyKey: string })[] = [];
  const sendAgent = vi.fn(
    async (mail: FrozenMembershipEmail & { idempotencyKey: string }) => {
      sends.push(structuredClone(mail));
      return { success: true, providerMessageId: `accepted-${sends.length}` };
    }
  );
  const sendSupport = vi.fn(
    async (mail: FrozenMembershipEmail & { idempotencyKey: string }) => {
      sends.push(structuredClone(mail));
      return { success: true, providerMessageId: `support-${sends.length}` };
    }
  );
  const api = createMembershipPaymentService({
    store,
    now: () => clock,
    token: () => `lease-${++tokenNumber}`,
    notificationsPaused: async () => pause,
    sendAgent,
    sendSupport,
  });
  async function record(
    eventId: string,
    offset: number,
    overrides: Partial<RecordMembershipPaymentEventInput> = {}
  ) {
    const input = {
      eventId,
      userId: 7,
      paymentId: "PM-old",
      subscriptionId: "SB-verified",
      action: "failed",
      occurredAt: new Date(activation.getTime() + offset * 60_000),
      amountPence: 8700,
      currency: "GBP",
      source: "webhook",
      rawPayload: "{}",
      ...overrides,
    };
    await api.recordMembershipPaymentEvent(input);
  }
  return {
    api,
    store,
    record,
    sendAgent,
    sendSupport,
    sends,
    health,
    get state() {
      return state;
    },
    tick(ms: number) {
      clock = new Date(clock.getTime() + ms);
    },
    crashCommit() {
      failCommit = true;
    },
    paused(value: boolean) {
      pause = value;
    },
  };
}

async function twoFailures(h: ReturnType<typeof harness>) {
  await h.record("EV-1", 1);
  await h.record("EV-2", 2);
  await h.api.processMembershipPaymentAccount(7);
}

describe("durable membership account processing", () => {
  it("receipt/enrichment is durable inbox only; a crash before processing leaves resumable work", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    expect(h.state.account.failedAttempts).toBe(0);
    expect(h.state.events[0].status).toBe("pending");
    expect(h.state.outbox).toHaveLength(0);
    expect(h.sendAgent).not.toHaveBeenCalled();
    const result = await h.api.processPendingMembershipAccounts();
    expect(result.processed).toBe(1);
    expect(h.state.account.failedAttempts).toBe(1);
    expect(h.state.events[0].status).toBe("processed");
    expect(h.state.outbox.map(o => o.kind)).toEqual([
      "failure",
      "failure_support",
    ]);
  });

  it("enriches an unmapped receipt and does not reopen a processed exact replay", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    h.state.events[0].userId = null;
    await h.record("EV-1", 1);
    expect(h.state.events).toHaveLength(1);
    expect(h.state.events[0].userId).toBe(7);
    await h.api.processMembershipPaymentAccount(7);
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.account.failedAttempts).toBe(1);
    expect(h.state.outbox).toHaveLength(2);
    expect(h.state.events[0].status).toBe("processed");
  });

  it("rolls back counters, obligations and intents together before the processed checkpoint", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    h.crashCommit();
    await expect(h.api.processMembershipPaymentAccount(7)).rejects.toThrow(
      "crash"
    );
    expect(h.state.events[0].status).toBe("pending");
    expect(h.state.outbox).toHaveLength(0);
    expect(h.state.obligations).toHaveLength(0);
    expect(h.state.account.failedAttempts).toBe(0);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.outbox).toHaveLength(2);
    expect(h.state.account.lastError).toBeNull();
  });

  it("counts distinct attempts on one payment, assesses one configured fee and suspends once", async () => {
    const h = harness();
    h.state.control!.feeAmountPence = 3100;
    for (let n = 1; n <= 4; n++) {
      await h.record(`EV-${n}`, n);
      await h.api.processMembershipPaymentAccount(7);
    }
    expect(h.state.account.failedAttempts).toBe(4);
    expect(h.state.account.outstandingCount).toBe(1);
    expect(h.state.account.outstandingPence).toBe(8700);
    expect(h.state.fees).toHaveLength(1);
    expect(h.state.fees[0]).toMatchObject({
      amountPence: 3100,
      status: "assessed",
    });
    expect(h.state.user!.portalStatus).toBe("suspended");
    expect(h.state.outbox.filter(o => o.kind === "failure")).toHaveLength(4);
    expect(
      h.state.outbox.filter(o => o.kind === "failure_support")
    ).toHaveLength(4);
    expect(
      h.state.outbox.filter(o => o.kind === "suspension_support")
    ).toHaveLength(1);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.fees).toHaveLength(1);
  });

  it.each(["paused", "cancelled", "in_notice", "suspended"] as const)(
    "never overwrites manual %s status",
    async status => {
      const h = harness();
      h.state.user!.portalStatus = status;
      h.state.user!.suspensionReason = "manual";
      h.state.profile!.agentStatus = status;
      h.state.profile!.suspensionReason = "manual";
      for (let n = 1; n <= 3; n++) await h.record(`EV-${n}`, n);
      await h.api.processMembershipPaymentAccount(7);
      expect(h.state.user!.portalStatus).toBe(status);
      expect(h.state.user!.suspensionReason).toBe("manual");
      expect(h.state.outbox.some(o => o.kind === "suspension_support")).toBe(
        false
      );
    }
  );

  it("requires role, nonexemption and both active status records for automatic suspension", async () => {
    for (const variation of [
      "admin",
      "exempt",
      "crmPaused",
      "inactive",
    ] as const) {
      const h = harness();
      if (variation === "admin") h.state.user!.role = "admin";
      if (variation === "exempt") h.state.profile!.paymentExempt = true;
      if (variation === "crmPaused") h.state.profile!.agentStatus = "paused";
      if (variation === "inactive") h.state.user!.isActive = false;
      for (let n = 1; n <= 3; n++) await h.record(`EV-${n}`, n);
      await h.api.processMembershipPaymentAccount(7);
      expect(h.state.user!.portalStatus).toBe("active");
      expect(h.state.outbox.some(o => o.kind === "suspension_support")).toBe(
        false
      );
      if (["admin", "exempt", "inactive"].includes(variation))
        expect(h.state.outbox).toHaveLength(0);
    }
  });

  it("holds unresolved historical failures for review without catch-up mail, assessed fees or suspension", async () => {
    const h = harness();
    for (let n = 1; n <= 4; n++) await h.record(`OLD-${n}`, -10 + n);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.account.failedAttempts).toBe(4);
    expect(h.state.account.historyReviewRequired).toBe(true);
    expect(h.state.outbox).toHaveLength(0);
    expect(h.state.fees.map(f => f.status)).toEqual(["review"]);
    expect(h.state.user!.portalStatus).toBe("active");
    await h.record("UNRELATED-SUCCESS", 1, {
      paymentId: "PM-next",
      action: "confirmed",
    });
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.user!.portalStatus).toBe("active");
    expect(h.state.account.outstandingCount).toBe(1);
    await h.record("OLD-RECOVERED", 2, { action: "confirmed" });
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.account.historyReviewRequired).toBe(false);
    expect(h.state.account.outstandingCount).toBe(0);
  });

  it("keeps paused future events pending and finishes each effect only on resume", async () => {
    const h = harness();
    h.state.control!.enabled = false;
    await h.record("EV-1", 1);
    await h.record("EV-2", 2);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.events.map(e => e.status)).toEqual(["pending", "pending"]);
    expect(h.state.fees).toHaveLength(0);
    expect(h.state.outbox).toHaveLength(0);
    h.state.control!.enabled = true;
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.outbox).toHaveLength(4);
    expect(h.state.fees).toHaveLength(1);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.outbox).toHaveLength(4);
  });

  it("bulk history remains audit-only even when its timestamps are after activation", async () => {
    const h = harness();
    for (let n = 1; n <= 3; n++)
      await h.record(`H-${n}`, n, { source: "backfill" });
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.outbox).toHaveLength(0);
    expect(h.state.user!.portalStatus).toBe("active");
    expect(h.state.fees[0].status).toBe("review");
    expect(h.state.account.historyReviewRequired).toBe(true);
  });

  it("assesses the processed second attempt when a live earlier failure arrives, without replay duplicates", async () => {
    const h = harness();
    await h.record("T2", 2);
    await h.api.processMembershipPaymentAccount(7);
    const runKey = h.state.account.runKey;
    expect(h.state.account.failedAttempts).toBe(1);
    expect(h.state.fees).toHaveLength(0);
    expect(h.state.events[0].status).toBe("processed");

    await h.record("T1", 1);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.account.failedAttempts).toBe(2);
    expect(h.state.account.runKey).toBe(runKey);
    expect(h.state.fees).toHaveLength(1);
    expect(h.state.fees[0]).toMatchObject({
      runKey,
      triggerEventId: "T2",
      amountPence: 2500,
      status: "assessed",
    });
    expect(h.state.outbox.filter(o => o.kind === "failure")).toHaveLength(2);
    expect(
      h.state.outbox.filter(o => o.kind === "failure_support")
    ).toHaveLength(2);
    expect(h.state.user!.portalStatus).toBe("active");
    const fee = structuredClone(h.state.fees[0]);
    const outbox = structuredClone(h.state.outbox);

    await h.record("T1", 1);
    await h.record("T2", 2);
    await h.api.processMembershipPaymentAccount(7);
    // Recovered/retried pending work must also keep the existing effect identities.
    h.state.events.forEach(e => {
      e.status = "failed";
    });
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.fees).toEqual([fee]);
    expect(h.state.outbox).toEqual(outbox);
    expect(h.sendAgent).not.toHaveBeenCalled();
    expect(h.sendSupport).not.toHaveBeenCalled();
  });

  it.each(["pre_activation", "backfill"] as const)(
    "does not assess a processed live second attempt from only newly recovered %s work",
    async source => {
      const h = harness();
      await h.record("T2", 2);
      await h.api.processMembershipPaymentAccount(7);
      await h.record("T1", source === "pre_activation" ? -1 : 1, {
        source: source === "backfill" ? "backfill" : "reconciliation",
      });
      await h.api.processMembershipPaymentAccount(7);
      expect(h.state.account.failedAttempts).toBe(2);
      expect(h.state.account.historyReviewRequired).toBe(true);
      expect(h.state.fees).toHaveLength(0);
      expect(h.state.outbox).toHaveLength(2);
      expect(h.state.events.every(e => e.status === "processed")).toBe(true);
    }
  );

  it.each(["failed", "confirmed"] as const)(
    "does not use an unrelated live %s event to assess another run's missing fee",
    async action => {
      const h = harness();
      await h.record("OLD-T2", 2);
      await h.api.processMembershipPaymentAccount(7);
      if (action === "failed") {
        await h.record("OLD-RECOVERY", 3, { action: "confirmed" });
        await h.api.processMembershipPaymentAccount(7);
      }
      await h.record("OLD-T1", 1, { source: "backfill" });
      await h.record("NEW-EVENT", 4, { paymentId: "PM-new", action });
      await h.api.processMembershipPaymentAccount(7);
      expect(h.state.fees).toHaveLength(0);
      expect(h.state.user!.portalStatus).toBe("active");
      expect(h.state.outbox.some(o => o.eventId === "OLD-T1")).toBe(false);
    }
  );

  it("keeps a historical second-attempt source review-only even with a live pending failure in its run", async () => {
    const h = harness();
    await h.record("H-T2", 2, { source: "backfill" });
    await h.api.processMembershipPaymentAccount(7);
    await h.record("LIVE-T1", 1);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.account.failedAttempts).toBe(2);
    expect(h.state.fees).toHaveLength(1);
    expect(h.state.fees[0]).toMatchObject({
      triggerEventId: "H-T2",
      status: "review",
    });
    await h.record("LIVE-T3", 3);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.fees).toHaveLength(1);
    expect(h.state.fees[0].status).toBe("review");
  });

  it.each(["exempt", "cancelled"] as const)(
    "requires correspondence eligibility for the late-arriving fee when %s",
    async status => {
      const h = harness();
      await h.record("T2", 2);
      await h.api.processMembershipPaymentAccount(7);
      if (status === "exempt") h.state.profile!.paymentExempt = true;
      else h.state.user!.portalStatus = "cancelled";
      await h.record("T1", 1);
      await h.api.processMembershipPaymentAccount(7);
      expect(h.state.account.failedAttempts).toBe(2);
      expect(h.state.fees).toHaveLength(0);
      expect(h.state.outbox).toHaveLength(2);
    }
  );

  it("keeps a late-arrival fee unapproved and never retroactively promotes it", async () => {
    const h = harness();
    h.state.control!.feePolicyApproved = false;
    await h.record("T2", 2);
    await h.api.processMembershipPaymentAccount(7);
    await h.record("T1", 1);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.fees).toHaveLength(1);
    expect(h.state.fees[0]).toMatchObject({
      triggerEventId: "T2",
      status: "review",
    });
    const fee = structuredClone(h.state.fees[0]);
    h.state.control!.feePolicyApproved = true;
    await h.api.processMembershipPaymentAccount(7);
    await h.record("T3", 3);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.fees).toEqual([fee]);
    expect(h.sendAgent).not.toHaveBeenCalled();
    expect(h.sendSupport).not.toHaveBeenCalled();
  });

  it("deduplicates fees when an earlier late failure changes the reducer run key", async () => {
    const h = harness();
    await twoFailures(h);
    const key = h.state.fees[0].runKey;
    await h.record("EV-earlier", 0.5);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.account.failedAttempts).toBe(3);
    expect(h.state.fees).toHaveLength(1);
    expect(h.state.fees[0].runKey).toBe(key);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.fees).toHaveLength(1);
  });

  it("does not promote a historical review fee when a future retry reaches three", async () => {
    const h = harness();
    await h.record("H-1", -2);
    await h.record("H-2", -1);
    await h.api.processMembershipPaymentAccount(7);
    await h.record("F-3", 1);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.fees).toHaveLength(1);
    expect(h.state.fees[0].status).toBe("review");
    expect(h.state.user!.portalStatus).toBe("suspended");
    await h.api.processMembershipPaymentOutbox();
    expect(h.sends.every(s => !s.html.includes("fee of"))).toBe(true);
  });

  it("unapproved fee policy creates review only and never claims an assessed fee", async () => {
    const h = harness();
    h.state.control!.feePolicyApproved = false;
    await twoFailures(h);
    expect(h.state.fees).toHaveLength(1);
    expect(h.state.fees[0].status).toBe("review");
    await h.api.processMembershipPaymentOutbox(50);
    expect(
      h.sends.every(
        s => !s.html.includes("fee of") && !s.html.includes("has been assessed")
      )
    ).toBe(true);
    h.state.control!.feePolicyApproved = true;
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.fees[0].status).toBe("review");
  });

  it("assesses one new fee after genuine full recovery starts a separate unresolved run", async () => {
    const h = harness();
    await twoFailures(h);
    await h.record("C-old", 3, { action: "confirmed" });
    await h.record("N-1", 4, { paymentId: "PM-new" });
    await h.record("N-2", 5, { paymentId: "PM-new" });
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.fees).toHaveLength(2);
    expect(h.state.fees[0].runKey).not.toBe(h.state.fees[1].runKey);
  });

  it("a new late failure triggers suspension when complete rebuilt future attempts reach three", async () => {
    const h = harness();
    await twoFailures(h);
    await h.record("EV-late-earlier", 0.5);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.user!.portalStatus).toBe("suspended");
    expect(
      h.state.outbox.filter(o => o.kind === "suspension_support")
    ).toHaveLength(1);
  });

  it("later month's confirmed/paid_out does not clear older arrears; confirmed yields one receipt", async () => {
    const h = harness();
    await h.record("F-old", 1);
    await h.record("F-next", 2, { paymentId: "PM-next", amountPence: 12700 });
    await h.api.processMembershipPaymentAccount(7);
    await h.record("C-next", 3, {
      paymentId: "PM-next",
      action: "confirmed",
      amountPence: 12700,
    });
    await h.record("P-next", 4, {
      paymentId: "PM-next",
      action: "paid_out",
      amountPence: 12700,
    });
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.account.failedAttempts).toBe(2);
    expect(h.state.account.outstandingPence).toBe(8700);
    expect(h.state.outbox.filter(o => o.kind === "receipt")).toHaveLength(1);
    expect(
      h.state.obligations.find(p => p.paymentId === "PM-old")!.status
    ).toBe("outstanding");
    await h.record("C-old", 5, { action: "confirmed" });
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.account.outstandingCount).toBe(0);
    expect(h.state.account.failedAttempts).toBe(0);
    await h.api.processMembershipPaymentOutbox();
    expect(
      h.sends.filter(s => s.subject.includes("Confirmed"))[0].html
    ).toContain("£127.00");
    expect(
      h.sends.every(
        s => !s.html.includes("VAT") && !s.html.includes("Business Class")
      )
    ).toBe(true);
  });

  it("records immutable full manual settlement and does not fabricate success or reinstate", async () => {
    const h = harness();
    for (let n = 1; n <= 3; n++) await h.record(`EV-${n}`, n);
    await h.api.processMembershipPaymentAccount(7);
    const count = h.state.events.length;
    const result = await h.api.recordManualMembershipSettlement({
      userId: 7,
      paymentId: "PM-old",
      actorId: 11,
      reference: "BANK-123",
      notes: "Full transfer verified",
      settledAt: "2026-10-02T00:00:00Z",
      amountPence: 8700,
    });
    expect(result.account.outstandingCount).toBe(0);
    expect(result.settlement).toMatchObject({
      recordedById: 11,
      reference: "BANK-123",
    });
    expect(result.settlement.notes).toContain("8700 GBP minor units");
    expect(h.state.events).toHaveLength(count);
    expect(h.state.user!.portalStatus).toBe("suspended");
    expect(h.state.obligations[0].status).toBe("settled");
    await expect(
      h.api.recordManualMembershipSettlement({
        userId: 7,
        paymentId: "PM-old",
        actorId: 11,
        reference: "DOUBLE",
        notes: "Duplicate",
        settledAt: "2026-10-02T00:00:00Z",
      })
    ).rejects.toThrow("outstanding");
  });

  it("rejects unknown, partial, future and unaudited manual settlements", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    const valid = {
      userId: 7,
      paymentId: "PM-old",
      actorId: 11,
      reference: "BANK",
      notes: "Checked",
      settledAt: "2026-10-02T00:00:00Z",
    };
    for (const change of [
      { paymentId: "PM-unknown" },
      { amountPence: 5 },
      { notes: " " },
      { reference: " " },
      { settledAt: "2027-01-01T00:00:00Z" },
      { settledAt: "invalid-date" },
    ]) {
      await expect(
        h.api.recordManualMembershipSettlement({ ...valid, ...change })
      ).rejects.toThrow();
    }
    expect(h.state.settlements).toHaveLength(0);
    expect(h.state.account.outstandingPence).toBe(8700);
  });

  it("keeps the real earlier bank date but resolves retries at the locked staff decision, including later recovery", async () => {
    const h = harness();
    await h.record("EARLY", 1);
    await h.record("RETRY", 2, { occurredAt: "2026-10-15T12:00:00.123Z" });
    await h.api.processMembershipPaymentAccount(7);
    const result = await h.api.recordManualMembershipSettlement({ userId: 7, actorId: 11, paymentId: "PM-old", amountPence: 8700, reference: "BANK-REAL", notes: "Full cleared transfer verified", settledAt: "2026-10-02T10:30:00.123Z" });
    expect(result.settlement.settledAt).toEqual(new Date("2026-10-02T10:30:00.123Z"));
    expect(result.settlement.decisionAt).toEqual(new Date("2026-11-01T12:00:00Z"));
    expect(result.account.outstandingCount).toBe(0);
    const intents = h.state.outbox.length;
    await h.record("LATE-DELIVERY", 3, { occurredAt: "2026-10-28T12:00:00Z" });
    await h.record("LATER-RETRY", 4, { occurredAt: "2026-11-01T12:01:00Z" });
    h.tick(120_000);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.account.outstandingCount).toBe(0);
    expect(h.state.obligations[0].status).toBe("settled");
    expect(h.state.outbox).toHaveLength(intents);
    await h.api.processMembershipPaymentOutbox();
    expect(h.sends).toHaveLength(0);
    expect(h.state.events).toHaveLength(4);
  });

  it("writes off only the selected full instalment, retains reason/actor, and blocks replayed chasers without forgery", async () => {
    const h = harness();
    await h.record("OLD", 1);
    await h.record("OTHER", 2, { paymentId: "PM-second" });
    await h.api.processMembershipPaymentAccount(7);
    const feeHistory = structuredClone(h.state.fees);
    const access = structuredClone(h.state.user);
    const beforeEvents = h.state.events.length;
    const result = await h.api.ignoreMembershipPayment({ userId: 7, actorId: 11, paymentId: "PM-old", amountPence: 8700, reason: "Owner agrees not to pursue this instalment" });
    expect(result.resolution).toMatchObject({ resolutionKind: "ignored", recordedById: 11, paymentId: "PM-old" });
    expect(result.resolution.notes).toContain("no money received");
    expect(result.resolution.notes).toContain("Owner agrees not to pursue");
    expect(result.account.outstandingCount).toBe(1);
    expect(h.state.obligations.find(p => p.paymentId === "PM-old")!.status).toBe("ignored");
    expect(h.state.obligations.find(p => p.paymentId === "PM-second")!.status).toBe("outstanding");
    expect(h.state.events).toHaveLength(beforeEvents);
    expect(h.state.user).toEqual(access);
    expect(h.state.fees).toEqual(feeHistory);
    await h.record("REPLAY-RETRY", 3, { occurredAt: "2026-11-01T12:01:00Z" });
    h.tick(120_000);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.obligations.find(p => p.paymentId === "PM-old")!.status).toBe("ignored");
    expect(h.state.account.outstandingCount).toBe(1);
    await h.api.processMembershipPaymentOutbox();
    expect(h.state.outbox.filter(o => o.eventId === "OLD").every(o => o.status === "cancelled")).toBe(true);
    expect(h.sends.some(m => m.html.includes("OLD</"))).toBe(false);
    await expect(h.api.ignoreMembershipPayment({ userId: 7, actorId: 11, paymentId: "PM-old", amountPence: 8700, reason: "Duplicate" })).rejects.toThrow("outstanding");
  });

  it("rejects stale, partial, unknown and reasonless ignores and rolls back a failed commit", async () => {
    const h = harness();
    await h.record("FAILED", 1);
    await h.api.processMembershipPaymentAccount(7);
    const input = { userId: 7, actorId: 11, paymentId: "PM-old", amountPence: 8700, reason: "Approved write-off" };
    for (const change of [{ amountPence: 8600 }, { paymentId: "PM-wrong" }, { reason: " " }, { amountPence: 0 }])
      await expect(h.api.ignoreMembershipPayment({ ...input, ...change })).rejects.toThrow();
    h.crashCommit();
    await expect(h.api.ignoreMembershipPayment(input)).rejects.toThrow("crash");
    expect(h.state.settlements).toHaveLength(0);
    expect(h.state.account.outstandingPence).toBe(8700);
    expect(h.state.obligations[0].status).toBe("outstanding");
  });

  it("does not consume unrelated pending failure notifications during a manual write-off", async () => {
    const h = harness();
    await h.record("OLD", 1);
    await h.api.processMembershipPaymentAccount(7);
    await h.record("NEW-MONTH", 2, { paymentId: "PM-second" });
    await h.api.ignoreMembershipPayment({ userId: 7, actorId: 11, paymentId: "PM-old", amountPence: 8700, reason: "Approved local write-off" });
    expect(h.state.events.find(e => e.eventId === "NEW-MONTH")!.status).toBe("pending");
    expect(h.state.outbox.some(o => o.eventId === "NEW-MONTH")).toBe(false);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.events.find(e => e.eventId === "NEW-MONTH")!.status).toBe("processed");
    expect(h.state.outbox.filter(o => o.eventId === "NEW-MONTH").map(o => o.kind).sort()).toEqual(["failure", "failure_support"]);
    expect(h.state.obligations.find(p => p.paymentId === "PM-old")!.status).toBe("ignored");
  });

  it("rolls back an insert that cannot read back the separate staff decision time", async () => {
    const h = harness();
    await h.record("FAILED", 1);
    await h.api.processMembershipPaymentAccount(7);
    const transaction = h.store.transaction.bind(h.store);
    h.store.transaction = (memberId, work) => transaction(memberId, tx => work({
      ...tx,
      insertSettlement: async value => ({ ...await tx.insertSettlement(value), decisionAt: null }),
    }));
    await expect(h.api.recordManualMembershipSettlement({ userId: 7, actorId: 11, paymentId: "PM-old", amountPence: 8700, reference: "BANK", notes: "Verified whole receipt", settledAt: "2026-10-02T12:00:00Z" })).rejects.toThrow("verified in storage");
    expect(h.state.settlements).toHaveLength(0);
    expect(h.state.account.outstandingPence).toBe(8700);
    expect(h.state.obligations[0].status).toBe("outstanding");
  });

  it("only clears the explicitly settled payment, never the other outstanding obligation", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.record("EV-2", 2, { paymentId: "PM-second" });
    await h.api.processMembershipPaymentAccount(7);
    await h.api.recordManualMembershipSettlement({
      userId: 7,
      paymentId: "PM-old",
      actorId: 11,
      reference: "BANK",
      notes: "Whole older payment",
      settledAt: "2026-10-02T00:00:00Z",
    });
    expect(h.state.account.outstandingCount).toBe(1);
    expect(h.state.account.failedAttempts).toBe(2);
  });

  it("does not settle a raw inbox failure before a persisted outstanding obligation exists", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await expect(
      h.api.recordManualMembershipSettlement({
        userId: 7,
        paymentId: "PM-old",
        actorId: 11,
        reference: "BANK",
        notes: "Needs prior processing",
        settledAt: "2026-10-02T00:00:00Z",
      })
    ).rejects.toThrow("persisted outstanding");
    expect(h.state.settlements).toHaveLength(0);
  });

  it("does not mix currencies or display unknown amounts as zero", async () => {
    const h = harness();
    await h.record("EV-1", 1, { amountPence: null, currency: null });
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.account.outstandingPence).toBeNull();
    const other = harness();
    await other.record("USD", 1, { currency: "USD" });
    await other.api.processMembershipPaymentAccount(7);
    expect(other.state.account.outstandingPence).toBeNull();
  });

  it("captures failures per user and records unhealthy status without skipping later users", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    h.store.pendingUserIds = async () => [99, 7, 7];
    const result = await h.api.processPendingMembershipAccounts(50);
    expect(result).toMatchObject({ processed: 1, errors: 1 });
    expect(h.health).toHaveBeenCalledWith(
      expect.objectContaining({ lastError: expect.stringContaining("User 99") })
    );
    expect(h.state.account.failedAttempts).toBe(1);
  });
});

describe("leased membership notification outbox", () => {
  it.each([true, false, null])(
    "warns on the first failure about funds, suspension and fees without inventing a retry date (%s)",
    async willAttemptRetry => {
      const h = harness();
      h.state.control!.feePolicyApproved = false;
      await h.record("FIRST-WARNING", 1, { willAttemptRetry });
      await h.api.processMembershipPaymentAccount(7);
      await h.api.processMembershipPaymentOutbox();
      const notice = h.sendAgent.mock.calls[0][0];
      expect(notice.html).toContain("sufficient funds");
      expect(notice.html).toContain("next payment attempt");
      expect(notice.html).toContain("confirm the collection arrangements");
      expect(notice.html).toContain("suspension of portal access");
      expect(notice.html).toContain("administration fee");
      expect(notice.html).not.toContain("has been assessed");
      expect(notice.html).not.toContain("will be retried automatically");
      expect(notice.html).not.toContain("£25.00");
      expect(h.state.fees).toHaveLength(0);
      expect(h.state.user!.portalStatus).toBe("active");
    }
  );

  it("does not request retry funds or threaten a fee when that payment's arrears are already clear", async () => {
    const h = harness();
    await h.record("FAILURE-NOW-CLEAR", 1, { willAttemptRetry: true });
    await h.record("PAYMENT-RECOVERED", 2, { action: "confirmed" });
    await h.api.processMembershipPaymentAccount(7);
    await h.api.processMembershipPaymentOutbox();
    const notice = h.sendAgent.mock.calls.find(([mail]) => mail.subject.includes("Failed"))![0];
    expect(notice.html).toContain("arrears recorded on your account are now clear");
    expect(notice.html).not.toContain("sufficient funds");
    expect(notice.html).not.toContain("administration fee");
    expect(h.state.user!.portalStatus).toBe("active");
    expect(h.state.fees).toHaveLength(0);
  });

  it("initial recovery remains email-free before and after first activation, including historic confirmations", async () => {
    const h = harness();
    h.state.control!.enabled = false;
    h.state.control!.activatedAt = null;
    for (let n = 1; n <= 3; n++) await h.record(`HISTORY-${n}`, -10 + n, { source: "reconciliation" });
    await h.record("HISTORY-CONFIRMED", -5, { action: "confirmed", source: "reconciliation" });
    await h.api.processMembershipPaymentAccount(7);
    await h.api.processMembershipPaymentOutbox();
    expect(h.state.outbox).toHaveLength(0);
    expect(h.state.events.every(e => e.status === "processed")).toBe(true);
    h.state.control!.enabled = true;
    h.state.control!.activatedAt = new Date("2026-11-01T11:00:00Z");
    await h.api.processMembershipPaymentAccount(7);
    await h.api.processMembershipPaymentOutbox();
    expect(h.sendAgent).not.toHaveBeenCalled();
    expect(h.sendSupport).not.toHaveBeenCalled();
    expect(h.state.outbox).toHaveLength(0);
    expect(h.state.user!.portalStatus).toBe("active");
  });

  it.each(["pre_activation", "bulk_history", "excluded"] as const)(
    "holds an accidentally seeded %s email intent even when automation is enabled",
    async kind => {
      const h = harness();
      await h.record("SEED-FAILURE", 1);
      await h.api.processMembershipPaymentAccount(7);
      if (kind === "pre_activation") h.state.control!.activatedAt = new Date("2026-11-01T11:00:00Z");
      if (kind === "bulk_history") h.state.events[0].source = "backfill";
      if (kind === "excluded") h.state.events[0].status = "ignored";
      await h.api.processMembershipPaymentOutbox();
      expect(h.sendAgent).not.toHaveBeenCalled();
      expect(h.sendSupport).not.toHaveBeenCalled();
      expect(h.state.outbox.every(o => o.status === "review" && o.firstAttemptAt === null)).toBe(true);
    }
  );

  it("renders every failure's frozen count using current suspension, not stale first/second threats", async () => {
    const h = harness();
    for (let n = 1; n <= 4; n++) await h.record(`EV-${n}`, n);
    await h.api.processMembershipPaymentAccount(7);
    await h.api.processMembershipPaymentOutbox(50);
    const notices = h.sends.filter(
      s => s.toEmail === "operational@example.com"
    );
    expect(notices).toHaveLength(4);
    expect(notices[0].html).toContain("<strong>1</strong>");
    expect(notices[3].html).toContain("<strong>4</strong>");
    expect(notices.every(s => s.html.includes("currently suspended"))).toBe(
      true
    );
    expect(
      notices.every(s => !s.html.includes("will be retried automatically"))
    ).toBe(true);
    expect(notices[0].html).not.toContain("has been assessed");
    expect(notices[1].html).toContain("£25.00");
    expect(
      h.sends.filter(s => s.toEmail === "support@thejltgroup.co.uk")
    ).toHaveLength(5);
    expect(
      h.state.outbox.every(o => o.providerMessageId && o.status === "accepted")
    ).toBe(true);
  });

  it("retries send failures with the same payload, operational recipient and idempotency key", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    h.sendAgent.mockImplementationOnce(async mail => {
      h.sends.push(structuredClone(mail));
      return { success: false, error: "network timeout" };
    });
    await h.api.processMembershipPaymentOutbox(1);
    const first = h.sends[0];
    expect(h.state.outbox[0]).toMatchObject({
      status: "failed",
      attempts: 1,
      providerMessageId: null,
    });
    expect(h.state.outbox[0].firstAttemptAt).not.toBeNull();
    expect(first.auditUserId).toBe(7);
    expect(first.html).toContain("<!DOCTYPE html>");
    h.state.profile!.businessEmail = "changed@example.com";
    h.state.user!.portalStatus = "suspended";
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sendAgent).toHaveBeenCalledTimes(1);
    h.tick(60_000);
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sendAgent.mock.calls[1][0]).toEqual(first);
    expect(h.state.outbox[0].status).toBe("accepted");
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sendAgent).toHaveBeenCalledTimes(2);
  });

  it("does not equate a success boolean without accepted provider ID to sent", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    h.sendAgent.mockResolvedValueOnce({ success: true, providerMessageId: "" });
    expect(await h.api.processMembershipPaymentOutbox(1)).toMatchObject({
      accepted: 0,
      failed: 1,
    });
    expect(h.state.outbox[0].status).toBe("failed");
  });

  it("does not send or mark success while notifications or automation are paused", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    h.paused(true);
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sendAgent).not.toHaveBeenCalled();
    expect(h.state.outbox[0].status).toBe("pending");
    h.paused(false);
    h.state.control!.enabled = false;
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sendAgent).not.toHaveBeenCalled();
    expect(h.state.outbox[0].firstAttemptAt).toBeNull();
  });

  it("does not send before another lease expires and safely reclaims it with a fresh token", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    const row = h.state.outbox[0];
    row.status = "sending";
    row.lockToken = "stale-worker";
    row.lockedUntil = new Date("2026-11-01T12:05:00Z");
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sendAgent).not.toHaveBeenCalled();
    h.tick(5 * 60_000);
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sendAgent).toHaveBeenCalledTimes(1);
    expect(h.state.outbox[0].status).toBe("accepted");
    expect(h.state.outbox[0].lockToken).toBeNull();
  });

  it("concurrent workers acquire a compare-and-set lease and send the same intent only once", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    let resolve!: (value: {
      success: boolean;
      providerMessageId: string;
    }) => void;
    const pendingSend = new Promise<{
      success: boolean;
      providerMessageId: string;
    }>(r => {
      resolve = r;
    });
    h.sendAgent.mockImplementationOnce(async () => pendingSend);
    const first = h.api.processMembershipPaymentOutbox(1);
    await vi.waitFor(() => expect(h.sendAgent).toHaveBeenCalledTimes(1));
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sendAgent).toHaveBeenCalledTimes(1);
    resolve({ success: true, providerMessageId: "accepted-one" });
    await first;
    expect(h.state.outbox[0].providerMessageId).toBe("accepted-one");
  });

  it("a crash after provider acceptance resumes within dedupe retention with frozen email", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    h.sendAgent.mockImplementationOnce(async mail => {
      h.sends.push(structuredClone(mail));
      h.crashCommit();
      return { success: true, providerMessageId: "provider-accepted" };
    });
    await expect(h.api.processMembershipPaymentOutbox(1)).rejects.toThrow(
      "crash"
    );
    expect(h.state.outbox[0].status).toBe("sending");
    expect(h.state.outbox[0].providerMessageId).toBeNull();
    h.state.profile!.businessEmail = "new@example.com";
    h.tick(5 * 60_000);
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sends[1]).toEqual(h.sends[0]);
    expect(h.state.outbox[0].status).toBe("accepted");
  });

  it("a crash beyond provider dedupe retention becomes ambiguous manual review, never a duplicate send", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    h.sendAgent.mockImplementationOnce(async () => {
      h.crashCommit();
      return { success: true, providerMessageId: "accepted" };
    });
    await expect(h.api.processMembershipPaymentOutbox(1)).rejects.toThrow(
      "crash"
    );
    h.tick(24 * 60 * 60_000);
    expect(await h.api.processMembershipPaymentOutbox(1)).toMatchObject({
      ambiguous: 1,
      accepted: 0,
    });
    expect(h.sendAgent).toHaveBeenCalledTimes(1);
    expect(h.state.outbox[0].status).toBe("ambiguous");
  });

  it("holds newly departed/exempt recipient notices and retains corporate support intent", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    h.state.profile!.paymentExempt = true;
    await h.api.processMembershipPaymentOutbox(50);
    expect(h.sendAgent).not.toHaveBeenCalled();
    expect(h.sendSupport).toHaveBeenCalledTimes(1);
    expect(h.state.outbox[0].status).toBe("review");
    expect(h.state.outbox[1].status).toBe("accepted");
  });

  it("positive rejection evidence allows retry after retention without acceptance ambiguity", async () => {
    const h = harness();
    await h.record("EV-1", 1);
    await h.api.processMembershipPaymentAccount(7);
    h.sendAgent.mockImplementationOnce(async () => ({
      success: false,
      providerMessageId: "",
      error: "Provider explicitly rejected",
      definitivelyRejected: true,
    }));
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.state.outbox[0].firstAttemptAt).toBeNull();
    h.tick(25 * 60 * 60_000);
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.state.outbox[0].status).toBe("accepted");
  });

  it("rejects invalid timestamps, currencies and negative amounts before durable recording", async () => {
    const h = harness();
    await expect(
      h.record("X", 1, { occurredAt: "not a date" })
    ).rejects.toThrow();
    await expect(
      h.record("X", 1, { currency: "BAD-CURRENCY" })
    ).rejects.toThrow();
    await expect(h.record("X", 1, { amountPence: -1 })).rejects.toThrow();
    await expect(
      h.record("X", 1, { resource_type: "mandates" })
    ).rejects.toThrow();
    expect(h.state.events).toHaveLength(0);
  });
});

const notificationActivation = new Date("2026-11-01T11:00:00Z");
function independentWarnings(h: ReturnType<typeof harness>, enabled = true) {
  h.state.failureNotifications = { version: 1, enabled, activatedAt: notificationActivation };
}
async function newFailure(h: ReturnType<typeof harness>, eventId = "NEW-FAILURE") {
  await h.record(eventId, 1, { occurredAt: notificationActivation });
}
function afterClaim(h: ReturnType<typeof harness>, change: () => void) {
  const transaction = h.store.transaction.bind(h.store);
  let changed = false;
  h.store.transaction = async (memberId, work) => {
    const result = await transaction(memberId, work);
    if (!changed && h.state.outbox.some(row => row.lockToken && !row.firstAttemptAt)) {
      changed = true;
      change();
    }
    return result;
  };
}

describe("independent future failed-payment warnings", () => {
  it("sends new failure warnings with never-activated enforcement disabled, without financial activation", async () => {
    const h = harness();
    h.state.control!.enabled = false;
    h.state.control!.activatedAt = null;
    independentWarnings(h);
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.outbox.map(row => row.kind)).toEqual(["failure", "failure_support"]);
    expect(h.state.events[0].status).toBe("processed"); // Original never-activated checkpoint.
    expect(h.state.fees).toHaveLength(0);
    expect(h.state.user!.portalStatus).toBe("active");
    expect(await h.api.processMembershipPaymentOutbox()).toMatchObject({ accepted: 2 });
    expect(h.sendAgent).toHaveBeenCalledTimes(1);
    expect(h.sendSupport).toHaveBeenCalledTimes(1);
    expect(h.state.control).toMatchObject({ enabled: false, activatedAt: null });
    expect(h.state.fees).toHaveLength(0);
    await h.api.processMembershipPaymentAccount(7);
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    await h.api.processMembershipPaymentOutbox();
    expect(h.state.outbox).toHaveLength(2);
    expect(h.sendAgent).toHaveBeenCalledTimes(1);
    expect(h.sendSupport).toHaveBeenCalledTimes(1);
  });

  it("retains original historical review-only fees and no suspension across repeated independent warnings", async () => {
    const h = harness();
    h.state.control!.enabled = false;
    h.state.control!.activatedAt = null;
    independentWarnings(h);
    for (let n = 1; n <= 3; n++) {
      await h.record(`NEW-${n}`, n, { occurredAt: new Date(notificationActivation.getTime() + n) });
      await h.api.processMembershipPaymentAccount(7);
    }
    expect(h.state.outbox.filter(row => row.kind === "failure")).toHaveLength(3);
    expect(h.state.fees.map(fee => fee.status)).toEqual(["review"]);
    expect(h.state.user!.portalStatus).toBe("active");
    expect(h.state.outbox.some(row => row.kind === "suspension_support")).toBe(false);
    expect(h.state.account.historyReviewRequired).toBe(true);
  });

  it("enqueues once while enforcement is paused without consuming its future pending checkpoint", async () => {
    const h = harness();
    h.state.control!.enabled = false;
    independentWarnings(h);
    for (let n = 1; n <= 3; n++) await h.record(`PAUSED-${n}`, n, { occurredAt: new Date(notificationActivation.getTime() + n) });
    await h.api.processMembershipPaymentAccount(7);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.events.every(event => event.status === "pending")).toBe(true);
    expect(h.state.outbox).toHaveLength(6);
    expect(h.state.fees).toHaveLength(0);
    expect(h.state.user!.portalStatus).toBe("active");
    await h.api.processMembershipPaymentOutbox();
    h.state.control!.enabled = true;
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.events.every(event => event.status === "processed")).toBe(true);
    expect(h.state.outbox.filter(row => row.kind === "failure")).toHaveLength(3);
    expect(h.state.fees.map(fee => fee.status)).toEqual(["assessed"]);
    expect(h.state.user!.portalStatus).toBe("suspended");
    await h.api.processMembershipPaymentOutbox();
    expect(h.sendAgent).toHaveBeenCalledTimes(3);
  });

  it.each(["old_occurrence", "preexisting_receipt", "processed", "ignored", "history", "historical", "backfill", "bulk_history"] as const)(
    "never creates a catch-up failure intent from %s", async variation => {
      const h = harness();
      h.state.control!.enabled = false;
      h.state.control!.activatedAt = null;
      independentWarnings(h);
      await newFailure(h);
      const event = h.state.events[0];
      if (variation === "old_occurrence") event.occurredAt = new Date(notificationActivation.getTime() - 1);
      else if (variation === "preexisting_receipt") event.createdAt = new Date(notificationActivation.getTime() - 1);
      else if (["processed", "ignored"].includes(variation)) event.status = variation;
      else event.source = variation;
      await h.api.processMembershipPaymentAccount(7);
      await h.api.processMembershipPaymentOutbox();
      expect(h.state.outbox).toHaveLength(0);
      expect(h.sends).toHaveLength(0);
      expect(h.state.user!.portalStatus).toBe("active");
    }
  );

  it("requires both timestamps at the cutoff, with an inclusive boundary", async () => {
    const h = harness();
    h.state.control!.enabled = false;
    h.state.control!.activatedAt = null;
    independentWarnings(h);
    await newFailure(h);
    h.state.events[0].createdAt = notificationActivation;
    await h.api.processMembershipPaymentAccount(7);
    expect(await h.api.processMembershipPaymentOutbox()).toMatchObject({ accepted: 2 });
  });

  it.each(["absent", "null"] as const)("preserves exact legacy occurrence-only semantics when independent is %s", async missing => {
    const h = harness();
    if (missing === "null") h.state.failureNotifications = null;
    await h.record("LEGACY", 1);
    h.state.events[0].createdAt = new Date(activation.getTime() - 1);
    await h.api.processMembershipPaymentAccount(7);
    expect(await h.api.processMembershipPaymentOutbox()).toMatchObject({ accepted: 2 });
  });

  it("an explicit independent pause overrides legacy enabled for failure notices, not receipts or enforcement", async () => {
    const h = harness();
    independentWarnings(h, false);
    for (let n = 1; n <= 3; n++) await h.record(`FAIL-${n}`, n);
    await h.record("SUCCESS", 4, { paymentId: "PM-other", action: "confirmed" });
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.outbox.map(row => row.kind).sort()).toEqual(["receipt", "suspension_support"]);
    expect(h.state.fees[0].status).toBe("assessed");
    expect(h.state.user!.portalStatus).toBe("suspended");
    expect(await h.api.processMembershipPaymentOutbox()).toMatchObject({ accepted: 2 });
  });

  it("independent enable does not enable receipt creation or dispatch", async () => {
    const h = harness();
    await h.record("ORIGINAL-RECEIPT", 1, { action: "confirmed" });
    await h.api.processMembershipPaymentAccount(7);
    h.state.control!.enabled = false;
    h.state.control!.activatedAt = null;
    independentWarnings(h);
    await h.record("NEW-RECEIPT", 1, { action: "confirmed", paymentId: "PM-other", occurredAt: notificationActivation });
    await h.api.processMembershipPaymentAccount(7);
    await h.api.processMembershipPaymentOutbox();
    expect(h.state.outbox).toHaveLength(1);
    expect(h.state.outbox[0]).toMatchObject({ kind: "receipt", status: "pending", firstAttemptAt: null });
    expect(h.sends).toHaveLength(0);
  });

  it.each(["admin", "exempt", "cancelled", "departed", "inactive"] as const)("requires notification eligibility at enqueue: %s", async variation => {
    const h = harness();
    independentWarnings(h);
    if (variation === "admin") h.state.user!.role = "admin";
    if (variation === "exempt") h.state.profile!.paymentExempt = true;
    if (variation === "cancelled") h.state.user!.portalStatus = "cancelled";
    if (variation === "departed") h.state.profile!.agentStatus = "departed";
    if (variation === "inactive") h.state.user!.isActive = false;
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    expect(h.state.outbox).toHaveLength(0);
  });

  it("global pause wins over independently enabled failure warnings", async () => {
    const h = harness();
    independentWarnings(h);
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    h.paused(true);
    await h.api.processMembershipPaymentOutbox();
    expect(h.sends).toHaveLength(0);
    expect(h.state.outbox.every(row => row.firstAttemptAt === null)).toBe(true);
  });

  it("current independent pause blocks previously enqueued legacy notices at claim", async () => {
    const h = harness();
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    independentWarnings(h, false);
    await h.api.processMembershipPaymentOutbox();
    expect(h.sends).toHaveLength(0);
    expect(h.state.outbox.every(row => row.firstAttemptAt === null)).toBe(true);
  });

  it.each(["old_occurrence", "preexisting_receipt", "backfill", "ignored"] as const)("rechecks independent source/cutoff at claim: %s", async variation => {
    const h = harness();
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    independentWarnings(h);
    if (variation === "old_occurrence") h.state.failureNotifications!.activatedAt = new Date(notificationActivation.getTime() + 1);
    if (variation === "preexisting_receipt") h.state.events[0].createdAt = new Date(notificationActivation.getTime() - 1);
    if (variation === "backfill") h.state.events[0].source = "backfill";
    if (variation === "ignored") h.state.events[0].status = "ignored";
    await h.api.processMembershipPaymentOutbox();
    expect(h.sends).toHaveLength(0);
    expect(h.state.outbox.every(row => row.status === "review")).toBe(true);
  });

  it.each(["pause", "cutoff", "createdAt", "backfill", "ignored"] as const)("freshly rechecks independent policy/source after claim before provider: %s", async variation => {
    const h = harness();
    independentWarnings(h);
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    afterClaim(h, () => {
      if (variation === "pause") h.state.failureNotifications!.enabled = false;
      if (variation === "cutoff") h.state.failureNotifications!.activatedAt = new Date(notificationActivation.getTime() + 1);
      if (variation === "createdAt") h.state.events[0].createdAt = new Date(notificationActivation.getTime() - 1);
      if (variation === "backfill") h.state.events[0].source = "backfill";
      if (variation === "ignored") h.state.events[0].status = "ignored";
    });
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sends).toHaveLength(0);
    expect(h.state.outbox[0].firstAttemptAt).toBeNull();
    expect(h.state.outbox[0].lockToken).toBeNull();
    expect(h.state.outbox[0].status).toBe(variation === "pause" ? "pending" : "review");
  });

  it.each(["received", "ignored"] as const)("staff %s resolution suppresses queued and later independent chasers", async resolutionKind => {
    const h = harness();
    h.state.control!.enabled = false;
    h.state.control!.activatedAt = null;
    independentWarnings(h);
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    if (resolutionKind === "received") {
      await h.api.recordManualMembershipSettlement({ userId: 7, actorId: 11, paymentId: "PM-old", amountPence: 8700, reference: "BANK", notes: "Full receipt verified", settledAt: notificationActivation });
    } else {
      await h.api.ignoreMembershipPayment({ userId: 7, actorId: 11, paymentId: "PM-old", amountPence: 8700, reason: "Staff approved full write-off" });
    }
    await h.record("LATER-FAILURE", 1, { occurredAt: new Date("2026-11-01T12:01:00Z") });
    h.tick(120_000);
    await h.api.processMembershipPaymentAccount(7);
    await h.api.processMembershipPaymentOutbox();
    expect(h.state.outbox).toHaveLength(2);
    expect(h.state.outbox.every(row => row.status === "cancelled")).toBe(true);
    expect(h.sends).toHaveLength(0);
    expect(h.state.fees).toHaveLength(0);
  });

  it("staff resolution committed after claim suppresses independent provider send", async () => {
    const h = harness();
    independentWarnings(h);
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    afterClaim(h, () => {
      h.state.settlements.push({ id: 1, userId: 7, paymentId: "PM-old", settledAt: notificationActivation, decisionAt: notificationActivation, resolutionKind: "ignored" } as State["settlements"][number]);
    });
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sends).toHaveLength(0);
    expect(h.state.outbox[0]).toMatchObject({ status: "cancelled", firstAttemptAt: null, lockToken: null });
  });
});

describe("independent warning send-boundary safeguards", () => {
  it("global pause after claim releases the lease without a provider attempt", async () => {
    const h = harness();
    independentWarnings(h);
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    afterClaim(h, () => h.paused(true));
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sends).toHaveLength(0);
    expect(h.state.outbox[0]).toMatchObject({ status: "pending", lockToken: null, firstAttemptAt: null, attempts: 0 });
  });

  it("newly ineligible agent after claim is held without discarding corporate support intent", async () => {
    const h = harness();
    independentWarnings(h);
    await newFailure(h);
    await h.api.processMembershipPaymentAccount(7);
    afterClaim(h, () => { h.state.profile!.paymentExempt = true; });
    await h.api.processMembershipPaymentOutbox(1);
    expect(h.sendAgent).not.toHaveBeenCalled();
    expect(h.state.outbox[0]).toMatchObject({ status: "review", lockToken: null, firstAttemptAt: null });
    await h.api.processMembershipPaymentOutbox();
    expect(h.sendSupport).toHaveBeenCalledTimes(1);
  });

  it("an independent control without a cutoff never enqueues or dispatches despite enabled legacy enforcement", async () => {
    const h = harness();
    await newFailure(h, "ALREADY-QUEUED");
    await h.api.processMembershipPaymentAccount(7);
    h.state.failureNotifications = { version: 1, enabled: true, activatedAt: null };
    await newFailure(h, "AFTER-INVALID-SETTING");
    await h.api.processMembershipPaymentAccount(7);
    await h.api.processMembershipPaymentOutbox();
    expect(h.state.outbox).toHaveLength(2);
    expect(h.sends).toHaveLength(0);
    expect(h.state.outbox.every(row => row.status === "review" && row.firstAttemptAt === null)).toBe(true);
  });
});
