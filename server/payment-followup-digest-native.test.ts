import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const external = vi.hoisted(() => ({
  db: vi.fn(() => {
    throw new Error("Real DB forbidden");
  }),
  send: vi.fn(() => {
    throw new Error("Real mail forbidden");
  }),
  create: vi.fn(() => {
    throw new Error("Forge forbidden");
  }),
  update: vi.fn(() => {
    throw new Error("Forge forbidden");
  }),
  remove: vi.fn(() => {
    throw new Error("Forge forbidden");
  }),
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
import {
  createPaymentFollowupDigestService,
  createPaymentFollowupDigestRepository,
  createPaymentFollowupDigestRuntime,
  paymentFollowupDigestService,
  DIGEST_ERRORS,
  type DigestRepository,
  type DigestStaff,
  type PaymentFollowupDigestDependencies,
} from "./payment-followup-digest";
import {
  PAYMENT_FOLLOWUP_DIGEST_WORKER_UID as UID,
  paymentFollowupDigestWorkerEnabled,
  paymentFollowupDigestWorkerReady,
} from "./payment-followup-digest-worker-policy";
import type {
  PaymentFollowupItem,
  PaymentFollowupQueueResult,
} from "../shared/payment-followups";

type Settings = NonNullable<
  Awaited<ReturnType<DigestRepository["readSettings"]>>
>;
const now = new Date("2026-12-04T09:00:00Z");
const readyEnv = () => ({
  PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED: "true",
  DATABASE_URL: "inert-db",
  RESEND_API_KEY: "inert-email",
});
const staff = (id: number): DigestStaff => ({
  id,
  name: "Administrator",
  email: `${id}@example.test`,
  role: id === 47 ? "super_admin" : "admin",
  isActive: true,
});
const settings = (uid: string | null = UID): Settings => ({
  id: 1,
  enabled: true,
  scheduleCronTaskUid: uid,
  configuredById: 47,
  configuredAt: new Date("2026-12-03T09:00:00Z"),
  lastRunAt: null,
  lastSuccessAt: null,
  lastError: null,
  updatedAt: now,
});
const item = (ownerId = 10, userId = 100): PaymentFollowupItem => ({
  userId,
  ownerId,
  name: "PRIVATE",
  email: "private@example.test",
  uniqueAgentId: "PRIVATE",
  outstandingCount: 2,
  outstandingPence: 987654,
  ddIssue: false,
  onboardingDd: false,
  reviewIssue: false,
  lastSyncedAt: null,
  version: 1,
  ownerName: "Administrator",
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
function fixture(
  options: {
    uid?: string | null;
    canRun?: () => boolean;
    legacy?: boolean;
  } = {}
) {
  let config = settings(options.uid === undefined ? UID : options.uid);
  let items = [item()];
  const env: Record<string, string | undefined> = readyEnv();
  const people = new Map([10, 11, 47].map(id => [id, staff(id)]));
  const deliveries = new Map<
    string,
    {
      id: number;
      token: string;
      email: string;
      status: string;
      attempts: number;
      lockedUntil: number;
    }
  >();
  const repository: DigestRepository = {
    readSettings: vi.fn(async () => ({ ...config })),
    staff: vi.fn(async id => people.get(id) ?? null),
    beginConfiguration: vi.fn(async actorId => {
      const previous = { ...config };
      config = {
        ...config,
        enabled: false,
        configuredById: actorId,
        configuredAt: new Date(+config.configuredAt! + 1000),
      };
      return { previous, current: { ...config } };
    }),
    enableConfiguration: vi.fn(async (revision, uid) => {
      if (
        +revision.configuredAt! !== +config.configuredAt! ||
        people.get(47)?.role !== "super_admin" ||
        !people.get(47)?.isActive
      )
        return false;
      config = {
        ...config,
        enabled: true,
        scheduleCronTaskUid: uid,
        ...(uid === UID && config.scheduleCronTaskUid !== uid
          ? { lastRunAt: null, lastSuccessAt: null }
          : {}),
      };
      return true;
    }),
    recordSetupError: vi.fn(async revision => {
      if (+revision.configuredAt! !== +config.configuredAt!) return false;
      config.enabled = false;
      return true;
    }),
    recordRun: vi.fn(async (revision, time, error, success) => {
      if (+revision.configuredAt! !== +config.configuredAt!) return;
      config.lastRunAt = time;
      if (error !== undefined) config.lastError = error;
      if (success) config.lastSuccessAt = time;
    }),
    deliveryCounts: vi.fn(async () => {
      const counts: Record<string, number> = {};
      for (const row of deliveries.values())
        counts[row.status] = (counts[row.status] ?? 0) + 1;
      return counts;
    }),
    claim: vi.fn(async (revision, date, recipient, time, token) => {
      if (!config.enabled || +revision.configuredAt! !== +config.configuredAt!)
        return null;
      const key = `${date}:${recipient.id}:summary`;
      const old = deliveries.get(key);
      if (old?.status === "sending" && old.lockedUntil <= +time) {
        old.status = "review";
        return null;
      }
      if (
        old &&
        (!["pending", "failed"].includes(old.status) || old.attempts >= 3)
      )
        return null;
      const row = {
        id: old?.id ?? deliveries.size + 1,
        token,
        email: recipient.email!,
        status: "sending",
        attempts: (old?.attempts ?? 0) + 1,
        lockedUntil: +time + 600000,
      };
      deliveries.set(key, row);
      return { id: row.id, token, email: row.email };
    }),
    guard: vi.fn(
      async (revision, _date, claim, id) =>
        config.enabled &&
        +revision.configuredAt! === +config.configuredAt! &&
        people.get(id)?.isActive === true &&
        ["admin", "super_admin"].includes(people.get(id)!.role) &&
        people.get(id)?.email === claim.email
    ),
    finish: vi.fn(async (claim, status) => {
      const row = [...deliveries.values()].find(value => value.id === claim.id);
      if (row?.status !== "sending" || row.token !== claim.token)
        throw new Error("Lost claim");
      row.status = status;
    }),
  };
  const send = vi.fn<PaymentFollowupDigestDependencies["sendEmail"]>(
    async () => ({ success: true, providerMessageId: "inert-acceptance" })
  );
  const scheduler = {
    create: vi.fn(async () => ({ taskUid: "legacy-created" })),
    update: vi.fn(async () => ({})),
    remove: vi.fn(async () => {}),
  };
  const deps: PaymentFollowupDigestDependencies = {
    repository,
    sendEmail: send,
    scheduler,
    loadQueue: vi.fn(
      async input =>
        ({
          items,
          total: items.length,
          page: input.page,
          totalPages: 1,
          counts: {},
          readAt: now,
        }) as PaymentFollowupQueueResult
    ),
    loadOwners: vi.fn(async () => ({
      owners: [...people.values()]
        .filter(p => p.isActive)
        .map(p => ({ id: p.id, name: p.name!, email: p.email })),
      defaultOwnerId: 10,
    })),
    notificationsPaused: vi.fn(async () => false),
    setupAvailable: () => paymentFollowupDigestWorkerReady(env),
    now: () => now,
    token: () => "inert-token",
    ...(options.legacy ? {} : { executionMode: "railway_worker" as const }),
    canRun: options.canRun,
  };
  return {
    service: createPaymentFollowupDigestService(deps),
    repository,
    send,
    scheduler,
    deps,
    env,
    people,
    deliveries,
    get config() {
      return config;
    },
    setConfig(patch: Partial<Settings>) {
      config = { ...config, ...patch };
    },
    setItems(next: PaymentFollowupItem[]) {
      items = next;
    },
  };
}
function expectNoScheduler(f: ReturnType<typeof fixture>) {
  expect(f.scheduler.create).not.toHaveBeenCalled();
  expect(f.scheduler.update).not.toHaveBeenCalled();
  expect(f.scheduler.remove).not.toHaveBeenCalled();
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED", "false");
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("RESEND_API_KEY", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("pure worker policy", () => {
  it("exports the exact stable private execution binding", () =>
    expect(UID).toBe("railway:membership-payment-followup-digest:v1"));
  it.each([undefined, "", "false", "TRUE", "1", " true", "true "])(
    "defaults disabled and rejects non-exact flag %s",
    flag => {
      const env = {
        ...readyEnv(),
        PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED: flag,
      };
      expect(paymentFollowupDigestWorkerEnabled(env)).toBe(false);
      expect(paymentFollowupDigestWorkerReady(env)).toBe(false);
    }
  );
  it.each(["DATABASE_URL", "RESEND_API_KEY"])(
    "requires nonempty trimmed %s",
    key => {
      for (const value of [undefined, "", " \n\t"])
        expect(
          paymentFollowupDigestWorkerReady({ ...readyEnv(), [key]: value })
        ).toBe(false);
    }
  );
  it("needs no Forge, JWT or scheduler credentials", () =>
    expect(paymentFollowupDigestWorkerReady(readyEnv())).toBe(true));
});

describe("native explicit configuration and migration", () => {
  it("status reports native mode but does not provision or scan", async () => {
    const f = fixture();
    expect(await f.service.status(47)).toMatchObject({
      executionMode: "railway_worker",
      enabled: true,
      setupAvailable: true,
    });
    expectNoScheduler(f);
    expect(f.deps.loadQueue).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it("default-off blocks enable and run without Forge fallback", async () => {
    const f = fixture();
    f.env.PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED = "false";
    await expect(f.service.configure(47, true)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(await f.service.run(UID)).toMatchObject({
      skipped: "paused_or_unrecognised_schedule",
    });
    expect(f.repository.beginConfiguration).not.toHaveBeenCalled();
    expect(f.deps.loadQueue).not.toHaveBeenCalled();
    expectNoScheduler(f);
  });
  it.each(["DATABASE_URL", "RESEND_API_KEY"])(
    "missing %s blocks native enable and run",
    async key => {
      const f = fixture();
      f.env[key] = " ";
      await expect(f.service.configure(47, true)).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      await f.service.run(UID);
      expect(f.deps.loadQueue).not.toHaveBeenCalled();
      expectNoScheduler(f);
    }
  );
  it.each([UID, "old-manus-uid"])(
    "pause commits even default-off without mutating remote job %s",
    async uid => {
      const f = fixture({ uid });
      f.env.PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED = "false";
      expect(await f.service.configure(47, false)).toMatchObject({
        enabled: false,
        setupAvailable: false,
      });
      expect(f.config.enabled).toBe(false);
      expect(f.config.scheduleCronTaskUid).toBe(uid);
      expect(f.repository.beginConfiguration).toHaveBeenCalledTimes(1);
      expectNoScheduler(f);
    }
  );
  it("legacy enabled binding and history are not presented as native worker activity", async () => {
    const f = fixture({ uid: "old-manus-uid" });
    f.setConfig({ lastRunAt: now, lastSuccessAt: now });
    expect(await f.service.status(47)).toMatchObject({
      enabled: false,
      lastRunAt: null,
      lastSuccessAt: null,
      executionMode: "railway_worker",
    });
    await f.service.run(UID);
    await f.service.run("old-manus-uid");
    expect(f.config.scheduleCronTaskUid).toBe("old-manus-uid");
    expect(f.send).not.toHaveBeenCalled();
    expectNoScheduler(f);
  });
  it("explicit enable commits pause first then binds only native UID by CAS, never touches old job", async () => {
    const f = fixture({ uid: "old-manus-uid" });
    f.setConfig({ lastRunAt: now, lastSuccessAt: now });
    vi.mocked(f.repository.enableConfiguration).mockImplementationOnce(
      async (revision, uid) => {
        expect(f.config.enabled).toBe(false);
        expect(uid).toBe(UID);
        expect(+revision.configuredAt!).toBe(+f.config.configuredAt!);
        f.setConfig({
          enabled: true,
          scheduleCronTaskUid: uid,
          lastRunAt: null,
          lastSuccessAt: null,
        });
        return true;
      }
    );
    expect(await f.service.configure(47, true)).toMatchObject({
      enabled: true,
      lastRunAt: null,
      lastSuccessAt: null,
    });
    expectNoScheduler(f);
    expect(f.send).not.toHaveBeenCalled();
    await f.service.run("old-manus-uid");
    expect(f.deps.loadQueue).not.toHaveBeenCalled();
    expect(await f.service.run(UID)).toMatchObject({ accepted: 1 });
  });
  it.each([{ isActive: false }, { role: "admin" }])(
    "fresh SuperAdmin required before configuration %j",
    async patch => {
      const f = fixture();
      Object.assign(f.people.get(47)!, patch);
      await expect(f.service.configure(47, true)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(f.repository.beginConfiguration).not.toHaveBeenCalled();
      expectNoScheduler(f);
    }
  );
  it("rechecks authority after committed pause before enable", async () => {
    const f = fixture();
    vi.mocked(f.repository.beginConfiguration).mockImplementationOnce(
      async actorId => {
        const previous = { ...f.config };
        f.setConfig({
          enabled: false,
          configuredById: actorId,
          configuredAt: new Date(+f.config.configuredAt! + 1000),
        });
        f.people.get(47)!.isActive = false;
        return { previous, current: { ...f.config } };
      }
    );
    await expect(f.service.configure(47, true)).rejects.toMatchObject({
      message: expect.stringContaining("DIGEST_RECHECK_FORBIDDEN"),
    });
    expect(f.config.enabled).toBe(false);
    expect(f.repository.enableConfiguration).not.toHaveBeenCalled();
    expectNoScheduler(f);
  });
  it("readiness revoked after pause cannot activate", async () => {
    const f = fixture();
    vi.mocked(f.repository.staff).mockImplementation(async id => {
      if (!f.config.enabled) f.env.RESEND_API_KEY = "";
      return f.people.get(id) ?? null;
    });
    await expect(f.service.configure(47, true)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(f.config.enabled).toBe(false);
    expect(f.repository.enableConfiguration).not.toHaveBeenCalled();
    expectNoScheduler(f);
  });
  it("CAS conflict never enables or overwrites a newer paused revision", async () => {
    const f = fixture();
    vi.mocked(f.repository.enableConfiguration).mockImplementationOnce(
      async () => {
        f.setConfig({
          configuredAt: new Date(+f.config.configuredAt! + 1000),
          enabled: false,
        });
        return false;
      }
    );
    await expect(f.service.configure(47, true)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(f.config.enabled).toBe(false);
    expectNoScheduler(f);
  });
  it("production builder is native/default-off and does not access DB for a disabled run or old callback", async () => {
    await createPaymentFollowupDigestRuntime().run(UID);
    await paymentFollowupDigestService.run("old-manus-uid");
    expect(external.db).not.toHaveBeenCalled();
    expect(external.send).not.toHaveBeenCalled();
    expect(external.create).not.toHaveBeenCalled();
    expect(external.update).not.toHaveBeenCalled();
    expect(external.remove).not.toHaveBeenCalled();
  });
});

describe("native cooperative stop and retained delivery safety", () => {
  it.each(["false", "throw"])(
    "latches canRun %s before any work, including later run calls",
    async mode => {
      let stopped = true;
      const f = fixture({
        canRun: () => {
          if (stopped && mode === "throw") throw new Error("PRIVATE");
          return !stopped;
        },
      });
      await f.service.run(UID);
      stopped = false;
      await f.service.run(UID);
      expect(f.repository.readSettings).not.toHaveBeenCalled();
      expect(f.deps.loadQueue).not.toHaveBeenCalled();
      expect(f.send).not.toHaveBeenCalled();
    }
  );
  it("allows legacy factory callers to omit canRun", async () => {
    const f = fixture({ legacy: true, uid: "legacy" });
    expect(await f.service.run("legacy")).toMatchObject({ accepted: 1 });
  });
  it("stops inside pagination before another page, claims or mail", async () => {
    let running = true;
    const f = fixture({ canRun: () => running });
    vi.mocked(f.deps.loadQueue).mockImplementationOnce(async () => {
      running = false;
      return {
        items: [item()],
        total: 2,
        page: 1,
        totalPages: 2,
      } as PaymentFollowupQueueResult;
    });
    await f.service.run(UID);
    running = true;
    await f.service.run(UID);
    expect(f.deps.loadQueue).toHaveBeenCalledTimes(1);
    expect(f.repository.claim).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it("checks after asynchronous recipient lookup immediately before claim", async () => {
    let running = true;
    const f = fixture({ canRun: () => running });
    vi.mocked(f.repository.staff).mockImplementation(async id => {
      if (id === 10) running = false;
      return f.people.get(id) ?? null;
    });
    await f.service.run(UID);
    expect(f.repository.claim).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it.each(["false", "throw"])(
    "rechecks canRun %s after final async guard immediately before email",
    async mode => {
      let stopped = false;
      const f = fixture({
        canRun: () => {
          if (stopped && mode === "throw") throw new Error("PRIVATE");
          return !stopped;
        },
      });
      vi.mocked(f.repository.guard).mockImplementationOnce(async () => {
        stopped = true;
        return true;
      });
      await f.service.run(UID);
      stopped = false;
      await f.service.run(UID);
      expect(f.repository.guard).toHaveBeenCalledTimes(1);
      expect(f.send).not.toHaveBeenCalled();
      expect([...f.deliveries.values()][0].status).toBe("skipped");
    }
  );
  it("stops after committed claim before final scan without sending", async () => {
    let running = true;
    const f = fixture({ canRun: () => running });
    const claim = vi.mocked(f.repository.claim).getMockImplementation()!;
    vi.mocked(f.repository.claim).mockImplementationOnce(async (...args) => {
      const result = await claim(...args);
      running = false;
      return result;
    });
    await f.service.run(UID);
    expect(f.send).not.toHaveBeenCalled();
    expect([...f.deliveries.values()][0].status).toBe("skipped");
  });
  it.each(["pause", "authority", "revision", "recipient"])(
    "freshly rechecks %s after claim",
    async mode => {
      const f = fixture();
      const claim = vi.mocked(f.repository.claim).getMockImplementation()!;
      vi.mocked(f.repository.claim).mockImplementationOnce(async (...args) => {
        const result = await claim(...args);
        if (mode === "pause") f.setConfig({ enabled: false });
        if (mode === "authority") f.people.get(47)!.isActive = false;
        if (mode === "revision")
          f.setConfig({
            configuredAt: new Date(+f.config.configuredAt! + 1000),
          });
        if (mode === "recipient") f.people.get(10)!.isActive = false;
        return result;
      });
      await f.service.run(UID);
      expect(f.send).not.toHaveBeenCalled();
      expect([...f.deliveries.values()][0].status).toBe("skipped");
    }
  );
  it("daily unique claims dedupe simultaneous and later native runs", async () => {
    const f = fixture();
    await Promise.all([f.service.run(UID), f.service.run(UID)]);
    await f.service.run(UID);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.deliveries.size).toBe(1);
    expect([...f.deliveries.values()][0].status).toBe("accepted");
    const payload = vi.mocked(f.send).mock.calls[0][0];
    expect(payload).not.toHaveProperty("userId");
    expect(JSON.stringify(payload)).not.toMatch(/PRIVATE|987654/);
  });
  it.each(["reject", "false", "missing-id"])(
    "uncertain acceptance %s becomes review and never resends",
    async mode => {
      const f = fixture();
      if (mode === "reject")
        f.send.mockRejectedValueOnce(new Error("PRIVATE provider"));
      else
        f.send.mockResolvedValueOnce(
          mode === "false"
            ? { success: false, error: "PRIVATE" }
            : { success: true }
        );
      await f.service.run(UID);
      await f.service.run(UID);
      expect(f.send).toHaveBeenCalledTimes(1);
      expect([...f.deliveries.values()][0].status).toBe("review");
      expect(f.config.lastError).toBe(DIGEST_ERRORS.review);
    }
  );
  it("global pause remains a definite pre-send failure with a three-attempt cap", async () => {
    const f = fixture();
    vi.mocked(f.deps.notificationsPaused).mockResolvedValue(true);
    for (let attempt = 0; attempt < 5; attempt++) await f.service.run(UID);
    expect(f.send).not.toHaveBeenCalled();
    expect([...f.deliveries.values()][0]).toMatchObject({
      status: "failed",
      attempts: 3,
    });
  });
  it.each(["accepted", "uncertain"])(
    "does not cancel in-flight mail on stop; records %s and prevents future recipient sends",
    async mode => {
      let running = true;
      const f = fixture({ canRun: () => running });
      f.setItems([item(), item(11, 101)]);
      f.send.mockImplementationOnce(async () => {
        running = false;
        await Promise.resolve();
        if (mode === "uncertain") throw new Error("PRIVATE");
        return { success: true, providerMessageId: "inert" };
      });
      await f.service.run(UID);
      running = true;
      await f.service.run(UID);
      expect(f.send).toHaveBeenCalledTimes(1);
      expect(f.repository.claim).toHaveBeenCalledTimes(1);
      expect([...f.deliveries.values()][0].status).toBe(
        mode === "accepted" ? "accepted" : "review"
      );
    }
  );
});

describe("native repository rebind history and CAS", () => {
  function database(results: unknown[][]) {
    const writes: Record<string, unknown>[] = [];
    const tx: any = {
      select: vi.fn(() => {
        const result = results.shift() ?? [];
        const query: any = {};
        for (const key of ["from", "where", "limit", "for"])
          query[key] = () => query;
        query.then = (resolve: any) => Promise.resolve(result).then(resolve);
        return query;
      }),
      update: vi.fn(() => ({
        set: (value: Record<string, unknown>) => {
          writes.push(value);
          return { where: async () => [{ affectedRows: 1 }] };
        },
      })),
      transaction: vi.fn(async (work: any) => work(tx)),
    };
    external.db.mockReturnValue(tx);
    return { writes, tx };
  }
  it.each(["old-manus-uid", null])(
    "clears only stale worker-proof timestamps on explicit old binding %s rebind",
    async oldUid => {
      const config = settings(oldUid);
      config.lastRunAt = now;
      config.lastSuccessAt = now;
      const f = database([[config], [staff(47)]]);
      expect(
        await createPaymentFollowupDigestRepository().enableConfiguration(
          config,
          UID
        )
      ).toBe(true);
      expect(f.writes[0]).toMatchObject({
        enabled: true,
        scheduleCronTaskUid: UID,
        lastRunAt: null,
        lastSuccessAt: null,
      });
    }
  );
  it.each([UID, "legacy-target"])(
    "preserves same-native or legacy factory history when target is %s",
    async uid => {
      const config = settings(uid === UID ? UID : "legacy-old");
      const f = database([[config], [staff(47)]]);
      await createPaymentFollowupDigestRepository().enableConfiguration(
        config,
        uid
      );
      expect(f.writes[0]).not.toHaveProperty("lastRunAt");
      expect(f.writes[0]).not.toHaveProperty("lastSuccessAt");
    }
  );
  it("actual repository CAS refuses newer revision without write", async () => {
    const config = settings();
    const f = database([
      [{ ...config, configuredAt: new Date(+config.configuredAt! + 1000) }],
    ]);
    expect(
      await createPaymentFollowupDigestRepository().enableConfiguration(
        config,
        UID
      )
    ).toBe(false);
    expect(f.writes).toEqual([]);
  });
  it.each([{ isActive: false }, { role: "admin" }])(
    "actual repository enable rechecks fresh authority %j",
    async patch => {
      const config = settings();
      const f = database([[config], [{ ...staff(47), ...patch }]]);
      expect(
        await createPaymentFollowupDigestRepository().enableConfiguration(
          config,
          UID
        )
      ).toBe(false);
      expect(f.writes).toEqual([]);
    }
  );
});
