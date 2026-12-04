import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
const external = vi.hoisted(() => ({
  db: vi.fn(),
  send: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  authenticate: vi.fn(),
}));
vi.mock("./db", () => ({
  getDb: external.db,
  areNotificationsPaused: vi.fn(async () => false),
}));
vi.mock("./email", () => ({ sendDirectEmail: external.send }));
vi.mock("./_core/env", () => ({ ENV: { forgeApiUrl: "", forgeApiKey: "" } }));
vi.mock("./_core/heartbeat", () => ({
  createHeartbeatJob: external.create,
  updateHeartbeatJob: external.update,
  deleteHeartbeatJob: external.remove,
}));
vi.mock("./_core/sdk", () => ({
  sdk: { authenticateRequest: external.authenticate },
}));
import {
  createPaymentFollowupDigestService,
  createPaymentFollowupDigestRepository,
  buildPaymentFollowupDigestPlans,
  paymentFollowupDigestWindow,
  DIGEST_ERRORS,
  PAYMENT_FOLLOWUP_DIGEST_CRON,
  PAYMENT_FOLLOWUP_DIGEST_PATH,
  type DigestRepository,
  type DigestStaff,
  type PaymentFollowupDigestDependencies,
} from "./payment-followup-digest";
import {
  createPaymentFollowupDigestHandler,
  registerPaymentFollowupDigestRoutes,
} from "./payment-followup-digest-routes";
import type {
  PaymentFollowupItem,
  PaymentFollowupQueueResult,
} from "../shared/payment-followups";
import {
  membershipPaymentFollowupDigestSettings as settingsTable,
  membershipPaymentFollowupDigestDeliveries as deliveriesTable,
  users,
} from "../drizzle/schema";

const item = (
  change: Partial<PaymentFollowupItem> = {}
): PaymentFollowupItem => ({
  userId: 100,
  name: "PRIVATE AGENT",
  email: "private-agent@example.test",
  uniqueAgentId: "PRIVATE-ID",
  outstandingCount: 2,
  outstandingPence: 987654,
  ddIssue: false,
  onboardingDd: false,
  reviewIssue: false,
  lastSyncedAt: null,
  version: 1,
  ownerId: 10,
  ownerName: "Chelsea Crosby",
  status: "needs_contact",
  nextAction: "PRIVATE NEXT ACTION",
  nextFollowUpDate: "2026-12-04",
  promisedDate: null,
  noResponseCount: 0,
  contactCount: 0,
  lastContactAt: null,
  lastSummary: "PRIVATE NOTE",
  closedAt: null,
  isVirtual: false,
  needsReopen: false,
  isOverdue: false,
  isDueToday: true,
  isEscalated: false,
  canClose: false,
  crmHref: "https://evil.example.test",
  ...change,
});
const staff = (id: number, change: Partial<DigestStaff> = {}): DigestStaff => ({
  id,
  name: id === 10 ? "Chelsea Crosby" : "Max Kelly",
  email: `${id}@example.test`,
  role: id === 47 ? "super_admin" : "admin",
  isActive: true,
  ...change,
});
const config = (change: Record<string, unknown> = {}) =>
  ({
    id: 1,
    enabled: true,
    scheduleCronTaskUid: "task-1",
    configuredById: 47,
    configuredAt: new Date("2026-12-03T10:00:00Z"),
    lastRunAt: null,
    lastSuccessAt: null,
    lastError: null,
    updatedAt: new Date(),
    ...change,
  }) as any;
function fixture() {
  let now = new Date("2026-12-04T09:00:00Z");
  let settings = config();
  let items = [item()];
  let afterClaim: (() => void) | undefined;
  let guardResult = true;
  const people = new Map([
    [10, staff(10)],
    [47, staff(47)],
  ]);
  const deliveries = new Map<string, any>();
  const repository: DigestRepository = {
    readSettings: vi.fn(async () => ({ ...settings })),
    staff: vi.fn(async id => people.get(id) ?? null),
    beginConfiguration: vi.fn(async (actorId, date) => {
      const previous = { ...settings };
      settings = {
        ...settings,
        enabled: false,
        configuredById: actorId,
        configuredAt: new Date(Math.max(+date, +settings.configuredAt + 1000)),
      };
      return { previous, current: { ...settings } };
    }),
    enableConfiguration: vi.fn(async (revision, uid) => {
      if (+revision.configuredAt! !== +settings.configuredAt) return false;
      settings.enabled = true;
      settings.scheduleCronTaskUid = uid;
      return true;
    }),
    recordSetupError: vi.fn(async (revision, failure) => {
      if (+revision.configuredAt! === +settings.configuredAt) {
        settings.enabled = false;
        settings.lastError = failure
          ? `${DIGEST_ERRORS.setup} Report code: DIGEST_${failure.phase}_${failure.classification}.`
          : DIGEST_ERRORS.setup;
        return true;
      }
      return false;
    }),
    recordRun: vi.fn(async (revision, date, error, success) => {
      if (+revision.configuredAt! !== +settings.configuredAt) return;
      settings.lastRunAt = date;
      if (error !== undefined) settings.lastError = error;
      if (success) settings.lastSuccessAt = date;
    }),
    deliveryCounts: vi.fn(async () => {
      const counts: Record<string, number> = {};
      for (const value of deliveries.values())
        counts[value.status] = (counts[value.status] ?? 0) + 1;
      return counts;
    }),
    claim: vi.fn(async (revision, date, recipient, time, token) => {
      if (
        !settings.enabled ||
        +revision.configuredAt! !== +settings.configuredAt
      )
        return null;
      const key = `${date}:${recipient.id}:summary`;
      let delivery = deliveries.get(key);
      if (delivery?.status === "sending" && +delivery.lockedUntil <= +time) {
        delivery.status = "review";
        return null;
      }
      if (
        delivery &&
        (!["pending", "failed"].includes(delivery.status) ||
          delivery.attempts >= 3)
      )
        return null;
      delivery = {
        id: delivery?.id ?? deliveries.size + 1,
        date,
        recipientId: recipient.id,
        email: recipient.email!,
        token,
        status: "sending",
        attempts: (delivery?.attempts ?? 0) + 1,
        lockedUntil: new Date(+time + 600_000),
      };
      deliveries.set(key, delivery);
      afterClaim?.();
      return { id: delivery.id, token, email: delivery.email };
    }),
    guard: vi.fn(async (revision, date, claim, id, time) => {
      const person = people.get(id);
      const delivery = [...deliveries.values()].find(
        value => value.id === claim.id
      );
      return (
        guardResult &&
        settings.enabled &&
        +revision.configuredAt! === +settings.configuredAt &&
        !!person?.isActive &&
        ["admin", "super_admin"].includes(person.role) &&
        person.email === claim.email &&
        (id !== 47 || person.role === "super_admin") &&
        delivery.status === "sending" &&
        delivery.date === date &&
        delivery.token === claim.token &&
        +delivery.lockedUntil > +time
      );
    }),
    finish: vi.fn(async (claim, status, date, error) => {
      const delivery = [...deliveries.values()].find(
        value => value.id === claim.id
      );
      if (delivery?.token === claim.token && delivery.status === "sending")
        Object.assign(delivery, { status, error });
    }),
  };
  const send = vi.fn(async () => ({
    success: true,
    providerMessageId: "synthetic-acceptance",
  }));
  const scheduler = {
    create: vi.fn(async () => ({ taskUid: "created-task" })),
    update: vi.fn(async () => ({})),
    remove: vi.fn(async () => {}),
  };
  const loadQueue = vi.fn(
    async input =>
      ({
        items,
        total: items.length,
        page: input.page,
        totalPages: 1,
        counts: {},
        readAt: now,
      }) as PaymentFollowupQueueResult
  );
  const loadOwners = vi.fn(async () => ({
    owners: [...people.values()]
      .filter(p => p.isActive && ["admin", "super_admin"].includes(p.role))
      .map(p => ({ id: p.id, name: p.name!, email: p.email })),
    defaultOwnerId: 10,
  }));
  const deps: PaymentFollowupDigestDependencies = {
    repository,
    loadQueue,
    loadOwners,
    sendEmail: send,
    notificationsPaused: vi.fn(async () => false),
    scheduler,
    setupAvailable: () => true,
    now: () => now,
    token: () => `token-${Math.random()}`,
  };
  const service = createPaymentFollowupDigestService(deps);
  return {
    service,
    repository,
    send,
    scheduler,
    people,
    deliveries,
    loadQueue,
    loadOwners,
    deps,
    get settings() {
      return settings;
    },
    setSettings: (change: any) => {
      settings = { ...settings, ...change };
    },
    setItems: (next: PaymentFollowupItem[]) => {
      items = next;
    },
    afterClaim: (fn: () => void) => {
      afterClaim = fn;
    },
    setNow: (next: string) => {
      now = new Date(next);
    },
    setGuard: (value: boolean) => {
      guardResult = value;
    },
  };
}
beforeEach(() => vi.clearAllMocks());

describe("payment followup digest service", () => {
  it.each([
    "2026-01-05T08:00:00Z",
    "2026-03-27T08:00:00Z",
    "2026-10-26T08:00:00Z",
    "2026-12-05T09:00:00Z",
    "2026-12-06T09:00:00Z",
  ])("does not send outside London weekday window %s", async date => {
    const f = fixture();
    f.setNow(date);
    expect((await f.service.run("task-1")).ok).toBe(true);
    expect(f.send).not.toHaveBeenCalled();
  });
  it.each([
    "2026-01-05T09:00:00Z",
    "2026-03-30T08:00:00Z",
    "2026-10-23T08:00:00Z",
    "2026-10-26T09:00:00Z",
  ])("handles winter/summer London morning %s", date =>
    expect(paymentFollowupDigestWindow(new Date(date)).eligible).toBe(true)
  );
  it("uses London local dates across UTC midnight", () =>
    expect(
      paymentFollowupDigestWindow(new Date("2026-06-01T23:30:00Z")).date
    ).toBe("2026-06-02"));
  it.each([
    { enabled: false },
    { scheduleCronTaskUid: "different" },
    { configuredById: null },
  ])("denies paused/orphan callbacks %j", async change => {
    const f = fixture();
    f.setSettings(change);
    await f.service.run("task-1");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.loadQueue).not.toHaveBeenCalled();
  });
  it("freshly rejects inactive/non-superadmin configuring actors", async () => {
    const f = fixture();
    f.people.set(47, staff(47, { role: "admin" }));
    await f.service.run("task-1");
    expect(f.send).not.toHaveBeenCalled();
  });
  it("sends counts only to current staff email, omits userId and untrusted data", async () => {
    const f = fixture();
    f.people.set(10, staff(10, { email: "current@example.test" }));
    const result = await f.service.run("task-1");
    expect(result).toMatchObject({ ok: true, accepted: 1 });
    const payload = f.send.mock.calls[0][0] as any;
    expect(payload.toEmail).toBe("current@example.test");
    expect(payload).not.toHaveProperty("userId");
    expect(payload.html).toContain(
      "https://portal.thejltgroup.co.uk/crm/memberships?attention=payment-failures"
    );
    expect(JSON.stringify(payload)).not.toMatch(
      /PRIVATE|987654|evil\.example|private-agent/
    );
    expect(f.settings.lastSuccessAt).toBeInstanceOf(Date);
    expect([...f.deliveries.values()][0].status).toBe("accepted");
  });
  it("dedupes concurrent and later hourly callbacks for one daily recipient", async () => {
    const f = fixture();
    await Promise.all([f.service.run("task-1"), f.service.run("task-1")]);
    await f.service.run("task-1");
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.deliveries.size).toBe(1);
  });
  it("allows a fresh daily recipient claim on the next working date", async () => {
    const f = fixture();
    await f.service.run("task-1");
    f.setNow("2026-12-07T09:00:00Z");
    f.setItems([item({ nextFollowUpDate: "2026-12-07" })]);
    await f.service.run("task-1");
    expect(f.send).toHaveBeenCalledTimes(2);
  });
  it("merges Max's own assigned work and exceptions into one summary", async () => {
    const f = fixture();
    f.setItems([
      item({ ownerId: 47, nextFollowUpDate: "2026-12-03", isOverdue: true }),
      item({ userId: 101, ownerId: null }),
    ]);
    await f.service.run("task-1");
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.send.mock.calls[0][0]).toMatchObject({
      toEmail: "47@example.test",
    });
  });
  it("does not guess an owner from ambiguous Chelsea names", async () => {
    const f = fixture();
    f.people.set(11, staff(11, { name: "Chelsea Crosby" }));
    f.setItems([item({ ownerId: null })]);
    await f.service.run("task-1");
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.send.mock.calls[0][0]).toMatchObject({
      toEmail: "47@example.test",
    });
  });
  it.each([
    { isActive: false },
    { role: "agent" },
    { email: null },
    { email: "invalid" },
    { email: "evil@example.test\r\nBcc: stolen@test.invalid" },
  ])("never emails ineligible owner %j", async change => {
    const f = fixture();
    f.people.set(10, staff(10, change));
    await f.service.run("task-1");
    expect(
      f.send.mock.calls.every(
        call => (call[0] as any).toEmail === "47@example.test"
      )
    ).toBe(true);
  });
  it("requires exact active super_admin 47 for exception summaries", async () => {
    const f = fixture();
    f.people.set(47, staff(47, { role: "admin" }));
    f.setSettings({ configuredById: 90 });
    f.people.set(90, staff(90, { role: "super_admin" }));
    f.setItems([item({ ownerId: null })]);
    await f.service.run("task-1");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.settings.lastError).toBe(DIGEST_ERRORS.recipient);
  });
  it("suppresses closed and reconciliation-only saved cases", async () => {
    const f = fixture();
    f.setItems([
      item({ status: "closed" }),
      item({ userId: 101, outstandingCount: 0, reviewIssue: true }),
    ]);
    await f.service.run("task-1");
    expect(f.send).not.toHaveBeenCalled();
  });
  it("includes a closed case only when new actionable concern requires reopening", () => {
    expect(
      buildPaymentFollowupDigestPlans(
        [item({ status: "closed", needsReopen: true })],
        [{ id: 10, name: "Chelsea", email: null }],
        "2026-12-04"
      )[0].recipientId
    ).toBe(10);
  });
  it("missed promised date creates a Max exception but not future promise", () => {
    const future = item({
      status: "payment_promised",
      promisedDate: "2026-12-05",
      nextFollowUpDate: "2026-12-05",
      contactCount: 1,
    });
    expect(
      buildPaymentFollowupDigestPlans(
        [future],
        [{ id: 10, name: "Chelsea", email: null }],
        "2026-12-04"
      )
    ).toEqual([]);
    expect(
      buildPaymentFollowupDigestPlans(
        [{ ...future, promisedDate: "2026-12-03" }],
        [{ id: 10, name: "Chelsea", email: null }],
        "2026-12-04"
      )[0].counts.escalated
    ).toBe(1);
  });
  it.each([
    "pause",
    "deactivate",
    "email",
    "role",
    "close",
    "reassign",
    "revision",
    "expiry",
    "date",
  ])("rechecks %s after committed claim", async mode => {
    const f = fixture();
    f.afterClaim(() => {
      if (mode === "pause") f.setSettings({ enabled: false });
      if (mode === "deactivate")
        f.people.set(10, staff(10, { isActive: false }));
      if (mode === "email")
        f.people.set(10, staff(10, { email: "changed@example.test" }));
      if (mode === "role") f.people.set(10, staff(10, { role: "agent" }));
      if (mode === "close") f.setItems([item({ status: "closed" })]);
      if (mode === "reassign") f.setItems([item({ ownerId: 47 })]);
      if (mode === "revision")
        f.setSettings({ configuredAt: new Date("2026-12-04T09:00:01Z") });
      if (mode === "expiry") f.setNow("2026-12-04T09:11:00Z");
      if (mode === "date") f.setNow("2026-12-07T09:00:00Z");
    });
    await f.service.run("task-1");
    expect(f.send).not.toHaveBeenCalled();
    expect([...f.deliveries.values()][0].status).toBe("skipped");
  });
  it.each(["reject", "false", "missing-id"])(
    "does not retry uncertain provider result %s",
    async mode => {
      const f = fixture();
      if (mode === "reject")
        f.send.mockRejectedValue(new Error("PRIVATE PROVIDER SECRET"));
      else if (mode === "false")
        f.send.mockResolvedValue({
          success: false,
          error: "PRIVATE PROVIDER SECRET",
        } as any);
      else f.send.mockResolvedValue({ success: true } as any);
      await f.service.run("task-1");
      await f.service.run("task-1");
      expect(f.send).toHaveBeenCalledTimes(1);
      expect([...f.deliveries.values()][0].status).toBe("review");
      expect(f.settings.lastError).toBe(DIGEST_ERRORS.review);
    }
  );
  it("retries only definite pre-send global pause at most 3 times", async () => {
    const f = fixture();
    f.deps.notificationsPaused = vi.fn(async () => true);
    for (let i = 0; i < 5; i++) await f.service.run("task-1");
    expect(f.send).not.toHaveBeenCalled();
    expect([...f.deliveries.values()][0].attempts).toBe(3);
  });
  it("never treats provider text as a definite-not-sent classification", async () => {
    const f = fixture();
    f.send.mockResolvedValue({
      success: false,
      error: "Notifications are currently paused",
    } as any);
    await f.service.run("task-1");
    await f.service.run("task-1");
    expect(f.send).toHaveBeenCalledTimes(1);
    expect([...f.deliveries.values()][0].status).toBe("review");
  });
  it("does not resend if recording provider acceptance fails", async () => {
    const f = fixture();
    vi.mocked(f.repository.finish).mockRejectedValueOnce(
      new Error("PRIVATE SQL")
    );
    await f.service.run("task-1");
    f.setNow("2026-12-04T10:00:00Z");
    await f.service.run("task-1");
    expect(f.send).toHaveBeenCalledTimes(1);
    expect([...f.deliveries.values()][0].status).toBe("review");
  });
  it("visibly fails queue cap before any mail", async () => {
    const f = fixture();
    f.loadQueue.mockResolvedValue({
      items: [],
      total: 10001,
      totalPages: 101,
      page: 1,
      counts: {},
      readAt: new Date(),
    } as any);
    expect(await f.service.run("task-1")).toMatchObject({
      ok: false,
      error: DIGEST_ERRORS.cap,
    });
    expect(f.send).not.toHaveBeenCalled();
  });
  it("reads all pages with full all scope before counts", async () => {
    const f = fixture();
    f.loadQueue.mockImplementation(
      async input =>
        ({
          items: [item({ userId: input.page === 1 ? 100 : 101 })],
          total: 2,
          page: input.page,
          totalPages: 2,
          counts: {},
          readAt: new Date(),
        }) as any
    );
    await f.service.run("task-1");
    expect(f.loadQueue).toHaveBeenCalledWith(
      { view: "all", search: "", page: 2, pageSize: 100 },
      47
    );
    expect(f.send.mock.calls[0][0].html).toContain(
      "Assigned actionable cases: 2"
    );
  });
  it("fails incomplete or drifting pagination instead of silently skipping", async () => {
    const f = fixture();
    f.loadQueue.mockResolvedValue({
      items: [],
      total: 1,
      totalPages: 1,
      page: 1,
    } as any);
    await f.service.run("task-1");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.settings.lastError).toBe(DIGEST_ERRORS.run);
  });
  it("status reads never provision, create cases or send", async () => {
    const f = fixture();
    await f.service.status(10);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.loadQueue).not.toHaveBeenCalled();
    expect(f.scheduler.create).not.toHaveBeenCalled();
  });
  it.each([{ role: "admin" }, { role: "agent" }, { isActive: false }])(
    "superadmin setup rejects fresh unauthorized account %j",
    async change => {
      const f = fixture();
      f.people.set(47, staff(47, change));
      await expect(
        f.service.configure(47, true, "decoded")
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(f.scheduler.create).not.toHaveBeenCalled();
    }
  );
  it("user action configures exact durable cron and decoded session; pause persists first", async () => {
    const f = fixture();
    f.setSettings({ enabled: false, scheduleCronTaskUid: null });
    await f.service.configure(47, true, "decoded cookie");
    expect(f.scheduler.create).toHaveBeenCalledWith(
      expect.objectContaining({
        cron: PAYMENT_FOLLOWUP_DIGEST_CRON,
        path: PAYMENT_FOLLOWUP_DIGEST_PATH,
        method: "POST",
      }),
      "decoded cookie"
    );
    f.scheduler.update.mockImplementation(async () => {
      expect(f.settings.enabled).toBe(false);
      return {};
    });
    await f.service.configure(47, false, "decoded cookie");
    expect(f.settings.enabled).toBe(false);
    expect(f.send).not.toHaveBeenCalled();
  });
  it("setup unavailable does not invoke SDK", async () => {
    const f = fixture();
    f.deps.setupAvailable = () => false;
    await expect(f.service.configure(47, true, "")).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(f.scheduler.update).not.toHaveBeenCalled();
  });
  it("orphan created schedule is denied and best-effort removed after persistence failure", async () => {
    const f = fixture();
    f.setSettings({ enabled: false, scheduleCronTaskUid: null });
    vi.mocked(f.repository.enableConfiguration).mockRejectedValue(
      new Error("PRIVATE SQL SECRET")
    );
    await expect(
      f.service.configure(47, true, "decoded")
    ).rejects.toMatchObject({
      message: `${DIGEST_ERRORS.setup} Report code: DIGEST_ENABLE_UNKNOWN.`,
    });
    expect(f.scheduler.remove).toHaveBeenCalledWith("created-task", "decoded");
    await f.service.run("created-task");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.settings.lastError).toBe(
      `${DIGEST_ERRORS.setup} Report code: DIGEST_ENABLE_UNKNOWN.`
    );
  });
});

describe("sanitized digest setup diagnostics", () => {
  const privateDetail =
    "PRIVATE person@example.test user-123 SELECT secret FROM users https://private.test/?token=SECRET provider-body";
  const notice = (code: string, paused = true) =>
    `${paused ? DIGEST_ERRORS.setup : DIGEST_ERRORS.setupUnconfirmed} Report code: DIGEST_${code}.`;
  const remoteCases = [
    [
      "401",
      "UNAUTHORIZED",
      () => new TRPCError({ code: "UNAUTHORIZED", message: privateDetail }),
    ],
    [
      "403",
      "FORBIDDEN",
      () => new TRPCError({ code: "FORBIDDEN", message: privateDetail }),
    ],
    [
      "404",
      "NOT_FOUND",
      () => new TRPCError({ code: "NOT_FOUND", message: privateDetail }),
    ],
    [
      "400",
      "BAD_REQUEST",
      () => new TRPCError({ code: "BAD_REQUEST", message: privateDetail }),
    ],
    [
      "409",
      "CONFLICT",
      () => new TRPCError({ code: "CONFLICT", message: privateDetail }),
    ],
    [
      "429",
      "TOO_MANY_REQUESTS",
      () =>
        new TRPCError({ code: "TOO_MANY_REQUESTS", message: privateDetail }),
    ],
    // The heartbeat adapter exposes network errors only as INTERNAL_SERVER_ERROR.
    [
      "network",
      "INTERNAL_SERVER_ERROR",
      () =>
        new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `network error ${privateDetail}`,
        }),
    ],
    ["unknown", "UNKNOWN", () => new Error(privateDetail)],
  ] as const;
  for (const phase of ["CREATE", "UPDATE", "PAUSE"] as const) {
    it.each(remoteCases)(
      `${phase} classifies remote %s without exposing private details`,
      async (_http, classification, error) => {
        const f = fixture();
        if (phase === "CREATE") {
          f.setSettings({ enabled: false, scheduleCronTaskUid: null });
          f.scheduler.create.mockRejectedValueOnce(error());
        } else f.scheduler.update.mockRejectedValueOnce(error());
        await expect(
          f.service.configure(47, phase !== "PAUSE", "original decoded/session")
        ).rejects.toMatchObject({
          code: "INTERNAL_SERVER_ERROR",
          message: notice(`${phase}_${classification}`),
        });
        const status = await f.service.status(47);
        expect(status).toMatchObject({
          enabled: false,
          lastError: notice(`${phase}_${classification}`),
        });
        expect(status.lastError).not.toMatch(
          /PRIVATE|person@|user-123|SELECT|https:|SECRET|provider-body/
        );
        expect(f.repository.recordSetupError).toHaveBeenCalledWith(
          expect.any(Object),
          { phase, classification }
        );
        if (phase === "CREATE") {
          expect(f.scheduler.create).toHaveBeenCalledTimes(1);
          expect(f.scheduler.create).toHaveBeenCalledWith(
            expect.any(Object),
            "original decoded/session"
          );
          expect(f.scheduler.update).not.toHaveBeenCalled();
        } else {
          expect(f.scheduler.update).toHaveBeenCalledTimes(1);
          expect(f.scheduler.update).toHaveBeenCalledWith(
            "task-1",
            expect.objectContaining({ enable: phase !== "PAUSE" }),
            "original decoded/session"
          );
          expect(f.scheduler.create).not.toHaveBeenCalled(); // In particular, NOT_FOUND is not authority to create another job.
        }
        expect(f.repository.enableConfiguration).not.toHaveBeenCalled();
        await f.service.run("task-1");
        await f.service.run("created-task");
        expect(f.loadQueue).not.toHaveBeenCalled();
        expect(f.send).not.toHaveBeenCalled();
      }
    );
  }
  it.each([
    [{ code: "ER_NO_SUCH_TABLE" }, "DB_SCHEMA"],
    [{ errno: 1054 }, "DB_SCHEMA"],
    [{ code: "ER_BAD_DB_ERROR" }, "DB_SCHEMA"],
    [{ code: "ER_CANT_AGGREGATE_2COLLATIONS" }, "DB_COLLATION"],
    [{ errno: 1253 }, "DB_COLLATION"],
    [{ errno: 1271 }, "DB_COLLATION"],
    [{ errno: 1045 }, "DB_ACCESS"],
    [{ code: "ER_TABLEACCESS_DENIED_ERROR" }, "DB_ACCESS"],
    [{ code: "ER_COLUMNACCESS_DENIED_ERROR" }, "DB_ACCESS"],
    [{ code: "ER_DBACCESS_DENIED_ERROR" }, "DB_ACCESS"],
    [{ code: "ER_DUP_ENTRY" }, "DB_CONFLICT"],
    [{ errno: 1213 }, "DB_CONFLICT"],
    [{ errno: 1205 }, "DB_TIMEOUT"],
    [{ code: "ER_PRIVATE_TABLE_PERSON_SECRET" }, "UNKNOWN"],
    [{ errno: 999999 }, "UNKNOWN"],
    [{ code: "FORBIDDEN" }, "UNKNOWN"], // A plain object's RPC-looking code is not a TRPCError.
    [{ status: 401, response: { status: 403 } }, "UNKNOWN"],
    [{ code: "__proto__" }, "UNKNOWN"],
    [{ code: "constructor" }, "UNKNOWN"],
  ])(
    "classifies private DB codes through causes only: %j",
    async (fields, classification) => {
      const f = fixture();
      const error = Object.assign(new Error(privateDetail), fields, {
        sql: privateDetail,
        parameters: [privateDetail],
      });
      vi.mocked(f.repository.enableConfiguration).mockRejectedValueOnce({
        message: privateDetail,
        cause: error,
      });
      await expect(
        f.service.configure(47, true, "decoded")
      ).rejects.toMatchObject({ message: notice(`ENABLE_${classification}`) });
      expect(f.settings.lastError).toBe(notice(`ENABLE_${classification}`));
      expect(f.settings.enabled).toBe(false);
      expect(f.settings.lastError).not.toMatch(
        /PRIVATE|person@|SELECT|https:|SECRET|provider-body/
      );
      expect(f.scheduler.update).toHaveBeenCalledTimes(1);
      expect(f.scheduler.create).not.toHaveBeenCalled();
    }
  );
  it("does not interpret raw provider text, response statuses, or provider DB-looking codes", async () => {
    const f = fixture();
    f.scheduler.update.mockRejectedValueOnce({
      code: "ER_NO_SUCH_TABLE",
      errno: 1146,
      status: 401,
      message: `401 UNAUTHORIZED forbidden not found network ER_NO_SUCH_TABLE ${privateDetail}`,
      response: { status: 403, body: privateDetail },
    });
    await expect(
      f.service.configure(47, true, "decoded")
    ).rejects.toMatchObject({ message: notice("UPDATE_UNKNOWN") });
    expect(f.settings.lastError).toBe(notice("UPDATE_UNKNOWN"));
  });
  it("recognizes a typed RPC error in a bounded cause chain", async () => {
    const f = fixture();
    f.scheduler.update.mockRejectedValueOnce({
      cause: {
        cause: new TRPCError({ code: "FORBIDDEN", message: privateDetail }),
      },
    });
    await expect(
      f.service.configure(47, true, "decoded")
    ).rejects.toMatchObject({ message: notice("UPDATE_FORBIDDEN") });
  });
  it.each(["boundary", "too-deep", "cycle", "accessor"])(
    "bounds malformed and deep causes: %s",
    async mode => {
      const f = fixture();
      let error: any = { errno: 1146, message: privateDetail };
      if (mode === "boundary" || mode === "too-deep")
        for (let i = 0; i < (mode === "boundary" ? 4 : 5); i++)
          error = { cause: error };
      if (mode === "cycle") {
        error = { message: privateDetail };
        error.cause = error;
      }
      if (mode === "accessor")
        error = Object.defineProperty({}, "code", {
          get() {
            throw new Error(privateDetail);
          },
        });
      vi.mocked(f.repository.enableConfiguration).mockRejectedValueOnce(error);
      const classification = mode === "boundary" ? "DB_SCHEMA" : "UNKNOWN";
      await expect(
        f.service.configure(47, true, "decoded")
      ).rejects.toMatchObject({ message: notice(`ENABLE_${classification}`) });
      expect(f.settings.lastError).toBe(notice(`ENABLE_${classification}`));
    }
  );
  it("reports BEGIN_CONFIG without claiming a failed transaction paused an existing active configuration", async () => {
    const f = fixture();
    vi.mocked(f.repository.beginConfiguration).mockRejectedValueOnce({
      cause: { errno: 1146, message: privateDetail },
    });
    await expect(
      f.service.configure(47, true, "decoded")
    ).rejects.toMatchObject({
      message: notice("BEGIN_CONFIG_DB_SCHEMA", false),
    });
    expect(f.settings.enabled).toBe(true);
    expect(f.repository.recordSetupError).not.toHaveBeenCalled(); // No safely owned revision exists.
    expect(f.scheduler.update).not.toHaveBeenCalled();
    expect(f.scheduler.create).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it("reports RECHECK_FORBIDDEN and never enables after fresh super-admin authority is lost", async () => {
    const f = fixture();
    f.scheduler.update.mockImplementationOnce(async () => {
      f.people.set(47, staff(47, { role: "admin" }));
      return {};
    });
    await expect(
      f.service.configure(47, true, "decoded")
    ).rejects.toMatchObject({ message: notice("RECHECK_FORBIDDEN") });
    expect(f.settings.lastError).toBe(notice("RECHECK_FORBIDDEN"));
    expect(f.repository.enableConfiguration).not.toHaveBeenCalled();
    expect(f.settings.enabled).toBe(false);
    await f.service.run("task-1");
    expect(f.send).not.toHaveBeenCalled();
  });
  it("reports RECHECK private DB failure without activating", async () => {
    const f = fixture();
    vi.mocked(f.repository.staff)
      .mockResolvedValueOnce(staff(47))
      .mockRejectedValueOnce({ errno: 1142, message: privateDetail });
    await expect(
      f.service.configure(47, true, "decoded")
    ).rejects.toMatchObject({ message: notice("RECHECK_DB_ACCESS") });
    expect(f.settings.lastError).toBe(notice("RECHECK_DB_ACCESS"));
    expect(f.repository.enableConfiguration).not.toHaveBeenCalled();
  });
  it("keeps an unsuccessful guarded enable paused, without retry or replacement create", async () => {
    const f = fixture();
    vi.mocked(f.repository.enableConfiguration).mockResolvedValueOnce(false);
    await expect(
      f.service.configure(47, true, "decoded")
    ).rejects.toMatchObject({ message: notice("ENABLE_UNKNOWN") });
    expect(f.settings.enabled).toBe(false);
    expect(f.repository.enableConfiguration).toHaveBeenCalledTimes(1);
    expect(f.scheduler.create).not.toHaveBeenCalled();
  });
  it.each(["read-settings", "counts", "authority", "pause-status"])(
    "catches FINAL_STATUS failure and durably pauses the same revision: %s",
    async mode => {
      const f = fixture();
      const dbError = { cause: { errno: 1146, message: privateDetail } };
      if (mode === "read-settings")
        vi.mocked(f.repository.readSettings).mockRejectedValueOnce(dbError);
      if (mode === "counts" || mode === "pause-status")
        vi.mocked(f.repository.deliveryCounts).mockRejectedValueOnce(dbError);
      if (mode === "authority")
        vi.mocked(f.repository.staff)
          .mockResolvedValueOnce(staff(47))
          .mockResolvedValueOnce(staff(47))
          .mockResolvedValueOnce(null);
      await expect(
        f.service.configure(47, mode !== "pause-status", "decoded")
      ).rejects.toMatchObject({
        message: notice(
          `FINAL_STATUS_${mode === "authority" ? "FORBIDDEN" : "DB_SCHEMA"}`
        ),
      });
      expect(f.settings.enabled).toBe(false);
      expect(f.settings.lastError).toBe(
        notice(
          `FINAL_STATUS_${mode === "authority" ? "FORBIDDEN" : "DB_SCHEMA"}`
        )
      );
      expect(f.repository.recordSetupError).toHaveBeenCalledTimes(1);
      await f.service.run("task-1");
      expect(f.send).not.toHaveBeenCalled();
      expect(f.scheduler.create).not.toHaveBeenCalled();
    }
  );
  it.each(["write-rejected", "revision-changed"])(
    "never claims paused when error persistence cannot confirm it: %s",
    async mode => {
      const f = fixture();
      vi.mocked(f.repository.deliveryCounts).mockRejectedValueOnce({
        errno: 1146,
        message: privateDetail,
      });
      if (mode === "write-rejected")
        vi.mocked(f.repository.recordSetupError).mockRejectedValueOnce(
          new Error(privateDetail)
        );
      else
        vi.mocked(f.repository.recordSetupError).mockImplementationOnce(
          async () => {
            f.setSettings({ configuredAt: new Date("2026-12-04T09:00:01Z") });
            return false;
          }
        );
      await expect(
        f.service.configure(47, true, "decoded")
      ).rejects.toMatchObject({
        message: notice("FINAL_STATUS_DB_SCHEMA", false),
      });
      expect(f.settings.enabled).toBe(true);
      expect(f.repository.enableConfiguration).toHaveBeenCalledTimes(1);
      expect(f.scheduler.update).toHaveBeenCalledTimes(1);
      expect(f.send).not.toHaveBeenCalled();
    }
  );
  it("cleanup failure never replaces the original stage/classification or permits orphan callbacks", async () => {
    const f = fixture();
    f.setSettings({ enabled: false, scheduleCronTaskUid: null });
    vi.mocked(f.repository.enableConfiguration).mockRejectedValueOnce({
      cause: { code: "ER_NO_SUCH_TABLE", message: privateDetail },
    });
    f.scheduler.remove.mockRejectedValueOnce(
      new TRPCError({ code: "UNAUTHORIZED", message: privateDetail })
    );
    await expect(
      f.service.configure(47, true, "original decoded/session")
    ).rejects.toMatchObject({ message: notice("ENABLE_DB_SCHEMA") });
    expect(f.settings.lastError).toBe(notice("ENABLE_DB_SCHEMA"));
    expect(f.scheduler.remove).toHaveBeenCalledTimes(1);
    expect(f.scheduler.remove).toHaveBeenCalledWith(
      "created-task",
      "original decoded/session"
    );
    expect(f.scheduler.create).toHaveBeenCalledTimes(1);
    await f.service.run("created-task");
    await f.service.run("task-1");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.loadQueue).not.toHaveBeenCalled();
  });
  it("removes a newly created job after final-status failure, without enabling a replacement", async () => {
    const f = fixture();
    f.setSettings({ enabled: false, scheduleCronTaskUid: null });
    vi.mocked(f.repository.deliveryCounts).mockRejectedValueOnce(
      new Error(privateDetail)
    );
    await expect(
      f.service.configure(47, true, "decoded")
    ).rejects.toMatchObject({ message: notice("FINAL_STATUS_UNKNOWN") });
    expect(f.scheduler.remove).toHaveBeenCalledWith("created-task", "decoded");
    expect(f.settings.enabled).toBe(false);
    expect(f.scheduler.create).toHaveBeenCalledTimes(1);
    await f.service.run("created-task");
    expect(f.send).not.toHaveBeenCalled();
  });
});

describe("actual HTTP handler boundary", () => {
  function response() {
    const res = { status: vi.fn(), json: vi.fn() };
    res.status.mockReturnValue(res);
    res.json.mockReturnValue(res);
    return res as any;
  }
  it.each([{ isCron: false, taskUid: "task-1" }, { isCron: true }, {}])(
    "does not accept noncron/missing identity %j",
    async identity => {
      const run = vi.fn();
      const handler = createPaymentFollowupDigestHandler({
        authenticate: async () => identity,
        run,
      });
      const res = response();
      await handler(
        { body: { isCron: true, taskUid: "task-1" }, headers: {} } as any,
        res
      );
      expect(res.status).toHaveBeenCalledWith(403);
      expect(run).not.toHaveBeenCalled();
    }
  );
  it("denies failed SDK auth even with forged body and query", async () => {
    const run = vi.fn();
    const handler = createPaymentFollowupDigestHandler({
      authenticate: async () => {
        throw new Error("private");
      },
      run,
    });
    const res = response();
    await handler(
      { body: { isCron: true }, query: { taskUid: "task-1" } } as any,
      res
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(run).not.toHaveBeenCalled();
  });
  it("uses verified SDK taskUid only and actual service denies orphan", async () => {
    const f = fixture();
    const handler = createPaymentFollowupDigestHandler({
      authenticate: async () => ({ isCron: true, taskUid: "orphan" }),
      run: f.service.run,
    });
    const res = response();
    await handler({ body: { taskUid: "task-1" } } as any, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(f.send).not.toHaveBeenCalled();
  });
  it("returns sanitized 500 on private dependency error", async () => {
    const handler = createPaymentFollowupDigestHandler({
      authenticate: async () => ({ isCron: true, taskUid: "task-1" }),
      run: async () => {
        throw new Error("PRIVATE SQL SECRET");
      },
    });
    const res = response();
    await handler({} as any, res);
    expect(res.json).toHaveBeenCalledWith({
      ok: false,
      error: DIGEST_ERRORS.run,
    });
  });
  it("mounts only POST at the fixed scheduled path", () => {
    const post = vi.fn();
    registerPaymentFollowupDigestRoutes({ post } as any);
    expect(post).toHaveBeenCalledWith(
      PAYMENT_FOLLOWUP_DIGEST_PATH,
      expect.any(Function)
    );
  });
});

/** Adapter-level tests exercise actual claim/guard writes with a DB-free fluent stub. */
describe("production durable repository adapter", () => {
  function database(results: any[][]) {
    const written: any[] = [];
    const queries: any[] = [];
    const tx: any = {
      select: vi.fn(() => {
        const value = results.shift() ?? [];
        const query: any = {};
        for (const key of ["from", "where", "limit", "for", "groupBy"])
          query[key] = vi.fn(() => query);
        query.then = (resolve: any) => Promise.resolve(value).then(resolve);
        queries.push(query);
        return query;
      }),
      insert: vi.fn((table: any) => {
        const query: any = {
          values: vi.fn((value: any) => {
            written.push({ table, value });
            return query;
          }),
          onDuplicateKeyUpdate: vi.fn(async () => [{ affectedRows: 1 }]),
        };
        return query;
      }),
      update: vi.fn((table: any) => ({
        set: (value: any) => {
          written.push({ table, value });
          return { where: vi.fn(async () => [{ affectedRows: 1 }]) };
        },
      })),
      transaction: vi.fn(async (work: any) => work(tx)),
    };
    external.db.mockResolvedValue(tx);
    return { tx, written, queries };
  }
  it("expired sending is review-only and never reclaimed after lock expiry", async () => {
    const settings = config();
    const f = database([
      [settings],
      [staff(47)],
      [staff(10)],
      [
        {
          id: 1,
          digestDate: "2026-12-04",
          recipientId: 10,
          kind: "summary",
          status: "sending",
          lockedUntil: new Date("2026-12-04T08:50:00Z"),
          attempts: 1,
        },
      ],
    ]);
    const result = await createPaymentFollowupDigestRepository().claim(
      settings,
      "2026-12-04",
      staff(10),
      new Date("2026-12-04T09:00:00Z"),
      "new-token"
    );
    expect(result).toBeNull();
    expect(
      f.written.find(write => write.value.status === "review")?.value.lastError
    ).toBe(DIGEST_ERRORS.review);
    expect(f.written.some(write => write.value.status === "sending")).toBe(
      false
    );
  });
  it.each(["accepted", "review", "skipped"])(
    "cannot reclaim %s daily record",
    async status => {
      const settings = config();
      const f = database([
        [settings],
        [staff(47)],
        [staff(10)],
        [{ id: 1, status, attempts: 1 }],
      ]);
      expect(
        await createPaymentFollowupDigestRepository().claim(
          settings,
          "2026-12-04",
          staff(10),
          new Date(),
          "token"
        )
      ).toBeNull();
      expect(f.written.some(write => write.value.status === "sending")).toBe(
        false
      );
    }
  );
  it("records sending and attempts before the external send can run", async () => {
    const settings = config();
    const f = database([
      [settings],
      [staff(47)],
      [staff(10)],
      [{ id: 1, status: "pending", attempts: 0 }],
    ]);
    const claim = await createPaymentFollowupDigestRepository().claim(
      settings,
      "2026-12-04",
      staff(10),
      new Date("2026-12-04T09:00:00Z"),
      "token"
    );
    expect(claim).toEqual({ id: 1, token: "token", email: "10@example.test" });
    expect(
      f.written.find(write => write.value.status === "sending")?.value
    ).toMatchObject({ attempts: 1, lockToken: "token" });
    expect(f.tx.transaction).toHaveBeenCalled();
    expect(
      f.queries.every(query =>
        query.for.mock.calls.some((call: any[]) => call[0] === "update")
      )
    ).toBe(true);
    expect(external.send).not.toHaveBeenCalled();
  });
  it("guard rejects paused settings before checking recipient", async () => {
    const settings = config();
    database([[{ ...settings, enabled: false }]]);
    expect(
      await createPaymentFollowupDigestRepository().guard(
        settings,
        "2026-12-04",
        { id: 1, token: "token", email: "10@example.test" },
        10,
        new Date()
      )
    ).toBe(false);
  });
  it("attempt cap prohibits a fourth definite-not-sent attempt", async () => {
    const settings = config();
    const f = database([
      [settings],
      [staff(47)],
      [staff(10)],
      [{ id: 1, status: "failed", attempts: 3 }],
    ]);
    expect(
      await createPaymentFollowupDigestRepository().claim(
        settings,
        "2026-12-04",
        staff(10),
        new Date(),
        "token"
      )
    ).toBeNull();
    expect(f.written.some(write => write.value.status === "sending")).toBe(
      false
    );
  });
  it("only digest settings/delivery tables are ever writable", async () => {
    const f = database([]);
    await createPaymentFollowupDigestRepository().finish(
      { id: 1, token: "token", email: "10@example.test" },
      "accepted",
      new Date(),
      null
    );
    expect(f.written[0].table).toBe(deliveriesTable);
    expect(f.written.some(write => write.table === users)).toBe(false);
    expect(f.written[0].value).toMatchObject({
      status: "accepted",
      lastError: null,
    });
    expect(settingsTable).toBeDefined();
  });
  it.each([
    { isActive: false },
    { role: "agent" },
    { email: "changed@example.test" },
  ])("claim freshly rejects changed recipient %j", async change => {
    const settings = config();
    const f = database([[settings], [staff(47)], [staff(10, change)]]);
    expect(
      await createPaymentFollowupDigestRepository().claim(
        settings,
        "2026-12-04",
        staff(10),
        new Date(),
        "token"
      )
    ).toBeNull();
    expect(f.tx.insert).not.toHaveBeenCalled();
  });
  it.each([
    "token",
    "expiry",
    "date",
    "status",
    "email",
    "inactive",
    "actor",
    "revision",
  ])("actual guard rejects changed %s", async mode => {
    const settings = config();
    const time = new Date("2026-12-04T09:00:00Z");
    const delivery = {
      id: 1,
      digestDate: "2026-12-04",
      recipientId: 10,
      kind: "summary",
      status: "sending",
      lockToken: "token",
      lockedUntil: new Date("2026-12-04T09:10:00Z"),
    };
    if (mode === "token") delivery.lockToken = "other";
    if (mode === "expiry") delivery.lockedUntil = time;
    if (mode === "date") delivery.digestDate = "2026-12-03";
    if (mode === "status") delivery.status = "accepted";
    const fresh =
      mode === "revision"
        ? { ...settings, configuredAt: new Date("2026-12-04T08:00:00Z") }
        : settings;
    database([
      [fresh],
      [staff(47, mode === "actor" ? { isActive: false } : {})],
      [
        staff(
          10,
          mode === "email"
            ? { email: "changed@example.test" }
            : mode === "inactive"
              ? { isActive: false }
              : {}
        ),
      ],
      [delivery],
    ]);
    expect(
      await createPaymentFollowupDigestRepository().guard(
        settings,
        "2026-12-04",
        { id: 1, token: "token", email: "10@example.test" },
        10,
        time
      )
    ).toBe(false);
  });
  it("actual guard authorizes only current unexpired committed claim", async () => {
    const settings = config();
    database([
      [settings],
      [staff(47)],
      [staff(10)],
      [
        {
          id: 1,
          digestDate: "2026-12-04",
          recipientId: 10,
          kind: "summary",
          status: "sending",
          lockToken: "token",
          lockedUntil: new Date("2026-12-04T09:10:00Z"),
        },
      ],
    ]);
    expect(
      await createPaymentFollowupDigestRepository().guard(
        settings,
        "2026-12-04",
        { id: 1, token: "token", email: "10@example.test" },
        10,
        new Date("2026-12-04T09:00:00Z")
      )
    ).toBe(true);
  });
  it("actual finalization refuses a lost claim instead of claiming acceptance", async () => {
    const f = database([]);
    f.tx.update.mockReturnValue({
      set: () => ({ where: async () => [{ affectedRows: 0 }] }),
    });
    await expect(
      createPaymentFollowupDigestRepository().finish(
        { id: 1, token: "old", email: "10@example.test" },
        "accepted",
        new Date(),
        null
      )
    ).rejects.toThrow("Claim result unavailable");
  });
  it("actual finalization persists review rather than acceptance for uncertain mail", async () => {
    const f = database([]);
    await createPaymentFollowupDigestRepository().finish(
      { id: 1, token: "token", email: "10@example.test" },
      "review",
      new Date(),
      DIGEST_ERRORS.review
    );
    expect(f.written[0].value).toMatchObject({
      status: "review",
      acceptedAt: null,
      lockedUntil: null,
      lastError: DIGEST_ERRORS.review,
    });
  });
  it("configuration revision advances despite same-second pause/re-enable", async () => {
    const settings = config({ configuredAt: new Date("2026-12-04T09:00:00Z") });
    const f = database([[settings], [staff(47)]]);
    const begun =
      await createPaymentFollowupDigestRepository().beginConfiguration(
        47,
        new Date("2026-12-04T09:00:00Z")
      );
    expect(+begun.current.configuredAt!).toBe(+settings.configuredAt + 1000);
    expect(
      f.written.find(write => write.value.configuredById === 47)?.value.enabled
    ).toBe(false);
  });
  it("actual enable rejects revision changed by concurrent pause", async () => {
    const settings = config();
    const f = database([
      [{ ...settings, configuredAt: new Date("2026-12-04T09:00:00Z") }],
    ]);
    expect(
      await createPaymentFollowupDigestRepository().enableConfiguration(
        settings,
        "new-uid"
      )
    ).toBe(false);
    expect(f.tx.update).not.toHaveBeenCalled();
  });
  it("persists the allowlisted setup diagnostic and pause in one guarded settings update", async () => {
    const f = database([]);
    expect(
      await createPaymentFollowupDigestRepository().recordSetupError(config(), {
        phase: "UPDATE",
        classification: "FORBIDDEN",
      })
    ).toBe(true);
    expect(f.written).toEqual([
      {
        table: settingsTable,
        value: {
          enabled: false,
          lastError: `${DIGEST_ERRORS.setup} Report code: DIGEST_UPDATE_FORBIDDEN.`,
        },
      },
    ]);
  });
  it("retains the existing generic setup notice when no diagnostic is supplied", async () => {
    const f = database([]);
    await createPaymentFollowupDigestRepository().recordSetupError(config());
    expect(f.written[0].value).toEqual({
      enabled: false,
      lastError: DIGEST_ERRORS.setup,
    });
  });
  it.each([
    {
      phase: "PRIVATE person@example.test https://secret",
      classification: "FORBIDDEN",
    },
    { phase: "CREATE", classification: "PRIVATE SELECT token" },
  ])(
    "rejects unallowlisted diagnostic values at the persistence boundary: %j",
    async failure => {
      const f = database([]);
      await createPaymentFollowupDigestRepository().recordSetupError(
        config(),
        failure as any
      );
      expect(f.written[0].value).toEqual({
        enabled: false,
        lastError: DIGEST_ERRORS.setup,
      });
    }
  );
  it("does not confirm a pause when its guarded error update affects no row", async () => {
    const f = database([]);
    f.tx.update.mockReturnValue({
      set: () => ({ where: async () => [{ affectedRows: 0 }] }),
    });
    expect(
      await createPaymentFollowupDigestRepository().recordSetupError(config(), {
        phase: "ENABLE",
        classification: "UNKNOWN",
      })
    ).toBe(false);
  });
});
