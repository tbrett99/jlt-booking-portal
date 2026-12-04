import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateEmailResponse } from "resend";
import type {
  PaymentFollowupItem,
  PaymentFollowupQueueResult,
} from "../shared/payment-followups";

// Only the real email/service/worker control flow runs. Provider, DB, identity,
// environment, queue and scheduler boundaries are inert, with fetch forbidden.
const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  resend: vi.fn(),
  getDb: vi.fn(),
  insert: vi.fn(),
  values: vi.fn(),
  paused: vi.fn(),
  mergeTarget: vi.fn(),
  resolveRecipient: vi.fn(),
  scheduler: vi.fn(() => {
    throw new Error("Scheduler forbidden");
  }),
}));
vi.mock("resend", () => ({ Resend: mocks.resend }));
vi.mock("./_core/env", () => ({
  ENV: {
    resendApiKey: "inert-transport-test-key",
    forgeApiUrl: "",
    forgeApiKey: "",
  },
}));
vi.mock("./db", () => ({
  getDb: mocks.getDb,
  areNotificationsPaused: mocks.paused,
  getNotificationTemplate: vi.fn(() => {
    throw new Error("Template forbidden");
  }),
  getBookingById: vi.fn(() => {
    throw new Error("Booking lookup forbidden");
  }),
}));
vi.mock("./agent-merge-identity", () => ({
  getAgentMergeTarget: mocks.mergeTarget,
}));
vi.mock("./agent-correspondence", () => ({
  resolveAgentCorrespondence: mocks.resolveRecipient,
}));
vi.mock("./_core/heartbeat", () => ({
  createHeartbeatJob: mocks.scheduler,
  updateHeartbeatJob: mocks.scheduler,
  deleteHeartbeatJob: mocks.scheduler,
}));

let email: typeof import("./email");
let digest: typeof import("./payment-followup-digest");
let worker: typeof import("./payment-followup-digest-worker");
let uid: string;
const now = new Date("2026-12-04T09:00:00Z");
const directParams = {
  toEmail: "staff@example.test",
  toName: "Synthetic administrator",
  subject: "Synthetic summary",
  html: "<p>Counts only</p>",
  idempotencyKey: "inert-transport-key",
};
const denied = { success: false, error: "Email launch is no longer permitted" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network forbidden");
    })
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.resend.mockImplementation(function () {
    return { emails: { send: mocks.send } };
  });
  mocks.send.mockResolvedValue({
    data: { id: "inert-provider-acceptance" },
    error: null,
  });
  mocks.getDb.mockResolvedValue({ insert: mocks.insert });
  mocks.insert.mockReturnValue({ values: mocks.values });
  mocks.values.mockResolvedValue(undefined);
  mocks.paused.mockResolvedValue(false);
  mocks.mergeTarget.mockResolvedValue(null);
  mocks.resolveRecipient.mockResolvedValue({
    email: "resolved@example.test",
    name: "Resolved recipient",
  });
  email = await import("./email");
  digest = await import("./payment-followup-digest");
  worker = await import("./payment-followup-digest-worker");
  uid = (await import("./payment-followup-digest-worker-policy"))
    .PAYMENT_FOLLOWUP_DIGEST_WORKER_UID;
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(mocks.scheduler).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function expectNoLaunchOrLogs() {
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.insert).not.toHaveBeenCalled();
  expect(console.error).not.toHaveBeenCalled();
  expect(console.log).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
}

describe("direct email synchronous server-only launch permission", () => {
  it("keeps callers without a guard unchanged", async () => {
    expect(await email.sendDirectEmail(directParams)).toEqual({
      success: true,
      providerMessageId: "inert-provider-acceptance",
    });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "Synthetic administrator <staff@example.test>",
        subject: directParams.subject,
      }),
      { idempotencyKey: directParams.idempotencyKey }
    );
    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({ status: "sent" })
    );
  });

  it("checks once after all async prework and does not put the callback in provider payload/options", async () => {
    const order: string[] = [];
    mocks.mergeTarget.mockImplementationOnce(async () => {
      order.push("archive");
      return null;
    });
    mocks.resolveRecipient.mockImplementationOnce(async () => {
      order.push("recipient");
      return { email: "resolved@example.test", name: "Resolved recipient" };
    });
    mocks.paused.mockImplementationOnce(async () => {
      order.push("pause");
      return false;
    });
    const guard = vi.fn(() => {
      order.push("guard");
      return true;
    });
    mocks.send.mockImplementationOnce(async () => {
      order.push("provider");
      return { data: { id: "accepted" }, error: null };
    });
    expect(
      await email.sendDirectEmail({ ...directParams, userId: 10 }, guard)
    ).toMatchObject({ success: true });
    expect(order).toEqual([
      "archive",
      "recipient",
      "pause",
      "guard",
      "provider",
    ]);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0]).not.toHaveProperty("canLaunch");
    expect(mocks.send.mock.calls[0][1]).toEqual({
      idempotencyKey: directParams.idempotencyKey,
    });
  });

  it.each(["false", "throw"])(
    "fails closed on guard %s without a provider request, audit or raw logs",
    async mode => {
      const guard = vi.fn(() => {
        if (mode === "throw")
          throw new Error("PRIVATE guard secret staff@example.test");
        return false;
      });
      expect(await email.sendDirectEmail(directParams, guard)).toEqual(denied);
      expect(guard).toHaveBeenCalledTimes(1);
      expectNoLaunchOrLogs();
    }
  );

  it.each(["archive", "recipient", "notification pause"])(
    "honours stop during deferred %s prework",
    async stage => {
      let running = true;
      const entered = deferred<void>();
      const release = deferred<void>();
      const wait = async () => {
        entered.resolve();
        await release.promise;
      };
      if (stage === "archive")
        mocks.mergeTarget.mockImplementationOnce(async () => {
          await wait();
          return null;
        });
      if (stage === "recipient")
        mocks.resolveRecipient.mockImplementationOnce(async () => {
          await wait();
          return { email: "resolved@example.test", name: "Resolved recipient" };
        });
      if (stage === "notification pause")
        mocks.paused.mockImplementationOnce(async () => {
          await wait();
          return false;
        });
      const guard = vi.fn(() => running);
      const pending = email.sendDirectEmail(
        { ...directParams, userId: 10 },
        guard
      );
      await entered.promise;
      expect(guard).not.toHaveBeenCalled();
      running = false;
      release.resolve();
      expect(await pending).toEqual(denied);
      expect(guard).toHaveBeenCalledTimes(1);
      expectNoLaunchOrLogs();
    }
  );

  it("checks after synchronous provider construction too", async () => {
    let running = true;
    mocks.resend.mockImplementationOnce(function () {
      running = false;
      return { emails: { send: mocks.send } };
    });
    expect(await email.sendDirectEmail(directParams, () => running)).toEqual(
      denied
    );
    expectNoLaunchOrLogs();
  });
});

type DigestRepository = import("./payment-followup-digest").DigestRepository;
type DigestStaff = import("./payment-followup-digest").DigestStaff;
type Settings = NonNullable<
  Awaited<ReturnType<DigestRepository["readSettings"]>>
>;
function serviceFixture(canRun: () => boolean) {
  const config: Settings = {
    id: 1,
    enabled: true,
    scheduleCronTaskUid: uid,
    configuredById: 47,
    configuredAt: new Date("2026-12-03T09:00:00Z"),
    lastRunAt: null,
    lastSuccessAt: null,
    lastError: null,
    updatedAt: now,
  };
  const people = [10, 11, 47].map(
    (id): DigestStaff => ({
      id,
      name: "Synthetic administrator",
      email: `${id}@example.test`,
      role: id === 47 ? "super_admin" : "admin",
      isActive: true,
    })
  );
  const item = (ownerId: number): PaymentFollowupItem => ({
    userId: ownerId + 100,
    ownerId,
    name: "PRIVATE",
    email: "private@example.test",
    uniqueAgentId: "PRIVATE",
    outstandingCount: 1,
    outstandingPence: 12345,
    ddIssue: false,
    onboardingDd: false,
    reviewIssue: false,
    lastSyncedAt: null,
    version: 1,
    ownerName: "Synthetic administrator",
    status: "needs_contact",
    nextAction: "PRIVATE",
    nextFollowUpDate: "2026-12-04",
    promisedDate: null,
    noResponseCount: 0,
    contactCount: 0,
    lastContactAt: null,
    lastSummary: "PRIVATE",
    closedAt: null,
    isVirtual: false,
    needsReopen: false,
    isOverdue: false,
    isDueToday: true,
    isEscalated: false,
    canClose: false,
    crmHref: "/private",
  });
  const rows = new Map<
    number,
    { id: number; token: string; email: string; status: string }
  >();
  const repository: DigestRepository = {
    readSettings: vi.fn(async () => ({ ...config })),
    staff: vi.fn(async id => people.find(person => person.id === id) ?? null),
    beginConfiguration: vi.fn(async () => {
      throw new Error("Configuration forbidden");
    }),
    enableConfiguration: vi.fn(async () => {
      throw new Error("Configuration forbidden");
    }),
    recordSetupError: vi.fn(async () => {
      throw new Error("Configuration forbidden");
    }),
    recordRun: vi.fn(async () => {}),
    deliveryCounts: vi.fn(async () => {
      const counts: Record<string, number> = {};
      for (const row of rows.values())
        counts[row.status] = (counts[row.status] ?? 0) + 1;
      return counts;
    }),
    claim: vi.fn(async (_config, _date, recipient, _now, token) => {
      if (rows.has(recipient.id)) return null;
      const row = {
        id: recipient.id,
        token,
        email: recipient.email!,
        status: "sending",
      };
      rows.set(recipient.id, row);
      return row;
    }),
    guard: vi.fn(async () => true),
    finish: vi.fn(async (claim, status) => {
      const row = rows.get(claim.id);
      if (!row || row.status !== "sending" || row.token !== claim.token)
        throw new Error("Lost claim");
      row.status = status;
    }),
  };
  const sendEmail = vi.fn(email.sendDirectEmail);
  const service = digest.createPaymentFollowupDigestService({
    repository,
    sendEmail,
    canRun,
    executionMode: "railway_worker",
    loadQueue: vi.fn(
      async input =>
        ({
          items: [item(10), item(11)],
          total: 2,
          page: input.page,
          totalPages: 1,
          counts: {},
          readAt: now,
        }) as PaymentFollowupQueueResult
    ),
    loadOwners: vi.fn(async () => ({
      owners: people.map(person => ({
        id: person.id,
        name: person.name!,
        email: person.email,
      })),
      defaultOwnerId: 10,
    })),
    notificationsPaused: vi.fn(async () => false),
    setupAvailable: () => true,
    scheduler: {
      create: mocks.scheduler,
      update: mocks.scheduler,
      remove: mocks.scheduler,
    },
    now: () => now,
    token: () => "inert-claim-token",
  });
  return { service, repository, rows, sendEmail };
}

describe("digest transport-edge guard and finalization", () => {
  it.each(["false", "throw"])(
    "passes its latched guard through real async transport prework (%s)",
    async mode => {
      let stopped = false;
      const f = serviceFixture(() => {
        if (stopped && mode === "throw")
          throw new Error("PRIVATE guard detail");
        return !stopped;
      });
      const entered = deferred<void>();
      const release = deferred<boolean>();
      mocks.paused.mockImplementationOnce(() => {
        entered.resolve();
        return release.promise;
      });
      const run = f.service.run(uid);
      await entered.promise;
      expect(f.repository.guard).toHaveBeenCalledTimes(1);
      expect(f.sendEmail).toHaveBeenCalledTimes(1);
      expect(f.sendEmail.mock.calls[0][0]).not.toHaveProperty("userId");
      const launchGuard = f.sendEmail.mock.calls[0][1]!;
      expect(launchGuard).toBeTypeOf("function");
      stopped = true;
      release.resolve(false);
      expect(await run).toMatchObject({ accepted: 0 });
      expect(f.rows.get(10)?.status).toBe("review");
      expect(f.repository.finish).toHaveBeenCalledWith(
        expect.any(Object),
        "review",
        now,
        digest.DIGEST_ERRORS.review
      );
      stopped = false;
      expect(launchGuard()).toBe(false);
      await f.service.run(uid);
      expect(f.repository.claim).toHaveBeenCalledTimes(1);
      expectNoLaunchOrLogs();
    }
  );

  it.each([
    "SIGTERM",
    "SIGINT",
    "budget",
    "flag binding",
    "database binding",
    "email binding",
  ])(
    "real worker %s revokes launch during deferred transport notification-pause lookup",
    async mode => {
      const env = {
        PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED: "true",
        DATABASE_URL: "inert-test-db-binding",
        RESEND_API_KEY: "inert-test-email-binding",
      };
      let monotonic = 0;
      const signals = new EventEmitter();
      const entered = deferred<void>();
      const release = deferred<boolean>();
      const close = vi.fn(async () => {});
      const log = vi.fn();
      let f!: ReturnType<typeof serviceFixture>;
      mocks.paused.mockImplementationOnce(() => {
        entered.resolve();
        return release.promise;
      });
      const run = worker.runPaymentFollowupDigestWorker({
        env,
        signals,
        monotonic: () => monotonic,
        log,
        loadRuntime: async canRun => {
          f = serviceFixture(canRun);
          return { run: async () => f.service.run(uid), close };
        },
      });
      await entered.promise;
      expect(f.repository.guard).toHaveBeenCalledTimes(1);
      if (mode === "SIGTERM" || mode === "SIGINT") signals.emit(mode);
      if (mode === "budget")
        monotonic = worker.PAYMENT_FOLLOWUP_DIGEST_WORKER_LAUNCH_BUDGET_MS;
      if (mode === "flag binding")
        env.PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED = "false";
      if (mode === "database binding") env.DATABASE_URL += " ";
      if (mode === "email binding") env.RESEND_API_KEY += " ";
      release.resolve(false);
      expect(await run).toMatchObject({ accepted: 0 });
      expect(f.rows.get(10)?.status).toBe("review");
      expect(f.repository.claim).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(1);
      expect(signals.listenerCount("SIGTERM")).toBe(0);
      expect(signals.listenerCount("SIGINT")).toBe(0);
      expectNoLaunchOrLogs();
    }
  );

  it.each(["accepted", "rejected", "missing ID"])(
    "never cancels an in-flight provider request on stop and preserves %s finalization",
    async mode => {
      let running = true;
      const f = serviceFixture(() => running);
      const entered = deferred<void>();
      const response = deferred<CreateEmailResponse>();
      mocks.send.mockImplementationOnce(() => {
        entered.resolve();
        return response.promise;
      });
      const run = f.service.run(uid);
      await entered.promise;
      const launchGuard = f.sendEmail.mock.calls[0][1]!;
      running = false;
      expect(f.rows.get(10)?.status).toBe("sending");
      expect(f.repository.finish).not.toHaveBeenCalled();
      if (mode === "rejected")
        response.reject(new Error("Synthetic provider uncertainty"));
      else
        response.resolve({
          data: mode === "accepted" ? { id: "accepted-in-flight" } : null,
          error: null,
        } as CreateEmailResponse);
      const result = await run;
      const status = mode === "accepted" ? "accepted" : "review";
      expect(result.accepted).toBe(mode === "accepted" ? 1 : 0);
      expect(f.rows.get(10)?.status).toBe(status);
      expect(f.repository.finish).toHaveBeenCalledWith(
        expect.any(Object),
        status,
        now,
        mode === "accepted" ? null : digest.DIGEST_ERRORS.review
      );
      expect(f.repository.claim).toHaveBeenCalledTimes(1);
      expect(mocks.send).toHaveBeenCalledTimes(1);
      expect(mocks.send.mock.calls[0][1]).toEqual({
        idempotencyKey: "payment-followup-2026-12-04-10-summary",
      });
      expect(mocks.send.mock.calls[0][0]).not.toHaveProperty("signal");
      running = true;
      expect(launchGuard()).toBe(false);
      await f.service.run(uid);
      expect(mocks.send).toHaveBeenCalledTimes(1);
      expect(f.repository.claim).toHaveBeenCalledTimes(1);
    }
  );
});
