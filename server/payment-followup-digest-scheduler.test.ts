import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const external = vi.hoisted(() => ({
  db: vi.fn(() => {
    throw new Error("Real DB access forbidden");
  }),
  send: vi.fn(() => {
    throw new Error("Real email forbidden");
  }),
}));
vi.mock("./db", () => ({
  getDb: external.db,
  areNotificationsPaused: vi.fn(async () => false),
}));
vi.mock("./email", () => ({ sendDirectEmail: external.send }));
vi.mock("./_core/env", () => ({
  ENV: {
    forgeApiUrl: "https://digest-heartbeat.invalid/",
    forgeApiKey: "inert-digest-project-credential",
  },
}));
// Deliberately NOT mocking ./_core/heartbeat: these tests inspect its HTTP boundary.
import {
  createHeartbeatJob,
  updateHeartbeatJob,
  deleteHeartbeatJob,
  listHeartbeatJobs,
} from "./_core/heartbeat";
import {
  createPaymentFollowupDigestService,
  paymentFollowupDigestScheduler,
  paymentFollowupDigestService,
  PAYMENT_FOLLOWUP_DIGEST_CRON,
  PAYMENT_FOLLOWUP_DIGEST_PATH,
  DIGEST_ERRORS,
  type DigestRepository,
  type DigestStaff,
} from "./payment-followup-digest";
import { router } from "./_core/trpc";
import { paymentFollowupDigestProcedures } from "./payment-followup-digest-procedures";

const localJwt = "portal-password-local.JWT.not-a-Manus-session";
const now = new Date("2026-12-04T09:00:00Z");
const actor: DigestStaff = {
  id: 47,
  name: "Staff",
  email: "staff@example.test",
  role: "super_admin",
  isActive: true,
};
type Settings = NonNullable<
  Awaited<ReturnType<DigestRepository["readSettings"]>>
>;
const api = router(paymentFollowupDigestProcedures);
const caller = () =>
  api.createCaller({
    user: actor,
    req: {
      headers: { cookie: `app_session_id=${localJwt}; other=private-cookie` },
    },
    res: {},
  } as any);

function fixture(uid: string | null = "persisted-foreign-uid") {
  let settings = {
    id: 1,
    enabled: !!uid,
    scheduleCronTaskUid: uid,
    configuredById: 47,
    configuredAt: new Date("2026-12-03T09:00:00Z"),
    lastRunAt: null,
    lastSuccessAt: null,
    lastError: null,
    updatedAt: now,
  } as Settings;
  const repository: DigestRepository = {
    readSettings: vi.fn(async () => ({ ...settings })),
    staff: vi.fn(async () => ({ ...actor })),
    beginConfiguration: vi.fn(async actorId => {
      const previous = { ...settings };
      settings = {
        ...settings,
        enabled: false,
        configuredById: actorId,
        configuredAt: new Date(+settings.configuredAt! + 1000),
      };
      return { previous, current: { ...settings } };
    }),
    enableConfiguration: vi.fn(async (revision, taskUid) => {
      if (+revision.configuredAt! !== +settings.configuredAt!) return false;
      settings = { ...settings, enabled: true, scheduleCronTaskUid: taskUid };
      return true;
    }),
    recordSetupError: vi.fn(async (revision, failure) => {
      if (+revision.configuredAt! !== +settings.configuredAt!) return false;
      settings = {
        ...settings,
        enabled: false,
        lastError: failure
          ? `${DIGEST_ERRORS.setup} Report code: DIGEST_${failure.phase}_${failure.classification}.`
          : DIGEST_ERRORS.setup,
      };
      return true;
    }),
    recordRun: vi.fn(async () => {}),
    deliveryCounts: vi.fn(async () => ({})),
    claim: vi.fn(async () => null),
    guard: vi.fn(async () => false),
    finish: vi.fn(async () => {}),
  };
  const sendEmail = vi.fn(async () => ({
    success: true,
    providerMessageId: "inert",
  }));
  const loadQueue = vi.fn(async () => {
    throw new Error("Queue scan not expected");
  });
  const service = createPaymentFollowupDigestService({
    repository,
    sendEmail,
    loadQueue,
    loadOwners: vi.fn(async () => ({ owners: [], defaultOwnerId: null })),
    notificationsPaused: vi.fn(async () => false),
    scheduler: paymentFollowupDigestScheduler,
    setupAvailable: () => true,
    now: () => now,
    token: () => "inert-token",
  });
  return {
    service,
    repository,
    sendEmail,
    loadQueue,
    get settings() {
      return settings;
    },
  };
}
const fetchMock = vi.fn<typeof fetch>();
function requests() {
  return fetchMock.mock.calls.map(([url, init]) => ({
    rpc: String(url).split("/").pop(),
    body: JSON.parse(String(init?.body)),
    init,
  }));
}
function expectProjectIdentity() {
  for (const [url, init] of fetchMock.mock.calls) {
    expect(String(url)).toMatch(/^https:\/\/digest-heartbeat\.invalid\//);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      accept: "application/json",
      authorization: "Bearer inert-digest-project-credential",
      "content-type": "application/json",
      "connect-protocol-version": "1",
    });
    expect(JSON.stringify([url, init])).not.toMatch(
      /portal-password|private-cookie|x-manus-user-session/i
    );
  }
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => {
  expect(external.db).not.toHaveBeenCalled();
  expect(external.send).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("project-owned digest real Heartbeat HTTP boundary", () => {
  it("RPC create/update/pause use only the project Bearer credential, never the local Portal JWT", async () => {
    const f = fixture(null);
    const configure = vi
      .spyOn(paymentFollowupDigestService, "configure")
      .mockImplementation(f.service.configure);
    fetchMock.mockImplementation(async () => {
      expect(f.settings.enabled).toBe(false); // Durable pause precedes every remote attempt.
      return new Response(JSON.stringify({ taskUid: "new-project-uid" }), {
        status: 200,
      });
    });
    await caller().setFollowupDigest({ enabled: true });
    expect(f.settings.enabled).toBe(true);
    await caller().setFollowupDigest({ enabled: true });
    await caller().setFollowupDigest({ enabled: false });
    expect(configure.mock.calls).toEqual([
      [47, true],
      [47, true],
      [47, false],
    ]);
    expect(requests().map(({ rpc, body }) => ({ rpc, body }))).toEqual([
      {
        rpc: "CreateHeartbeatJob",
        body: {
          name: "membership-payment-followup-digest",
          cronExpression: PAYMENT_FOLLOWUP_DIGEST_CRON,
          callbackPath: PAYMENT_FOLLOWUP_DIGEST_PATH,
          callbackMethod: "POST",
          callbackPayload: "{}",
          description:
            "Staff-only counts digest; London weekday morning; application-owned daily dedupe.",
        },
      },
      {
        rpc: "UpdateHeartbeatJob",
        body: {
          taskUid: "new-project-uid",
          cronExpression: PAYMENT_FOLLOWUP_DIGEST_CRON,
          callbackPath: PAYMENT_FOLLOWUP_DIGEST_PATH,
          callbackMethod: "POST",
          description:
            "Staff-only counts digest; London weekday morning; application-owned daily dedupe.",
          enable: true,
        },
      },
      {
        rpc: "UpdateHeartbeatJob",
        body: { taskUid: "new-project-uid", enable: false },
      },
    ]);
    expectProjectIdentity();
    expect(f.settings.enabled).toBe(false);
    expect(f.sendEmail).not.toHaveBeenCalled();
  });

  it("RPC persistence failure cleans up only the known newly created UID with project identity", async () => {
    const f = fixture(null);
    vi.spyOn(paymentFollowupDigestService, "configure").mockImplementation(
      f.service.configure
    );
    vi.mocked(f.repository.enableConfiguration).mockResolvedValueOnce(false);
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ taskUid: "known-new-uid" }))
      )
      .mockResolvedValueOnce(new Response("{}"));
    await expect(
      caller().setFollowupDigest({ enabled: true })
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: DIGEST_ERRORS.run,
    });
    expect(requests().map(({ rpc, body }) => ({ rpc, body }))).toEqual([
      {
        rpc: "CreateHeartbeatJob",
        body: expect.objectContaining({
          name: "membership-payment-followup-digest",
        }),
      },
      { rpc: "DeleteHeartbeatJob", body: { taskUid: "known-new-uid" } },
    ]);
    expectProjectIdentity();
    expect(f.settings.enabled).toBe(false);
    await f.service.run("known-new-uid");
    expect(f.loadQueue).not.toHaveBeenCalled();
    expect(f.sendEmail).not.toHaveBeenCalled();
  });

  const failures = [
    ["401", 401, "UNAUTHORIZED"],
    ["403", 403, "FORBIDDEN"],
    ["404", 404, "NOT_FOUND"],
    ["conflict", 409, "CONFLICT"],
    ["network", 0, "INTERNAL_SERVER_ERROR"],
  ] as const;
  for (const phase of ["CREATE", "UPDATE", "PAUSE"] as const) {
    it.each(failures)(
      `${phase} HTTP %s is single-attempt project identity: no fallback, replacement, enable, or send`,
      async (_label, status, classification) => {
        const f = fixture(phase === "CREATE" ? null : "persisted-foreign-uid");
        fetchMock.mockImplementation(async () => {
          expect(f.settings.enabled).toBe(false);
          if (!status) throw new Error(`PRIVATE network ${localJwt}`);
          return new Response(`PRIVATE provider ${localJwt}`, { status });
        });
        await expect(
          f.service.configure(47, phase !== "PAUSE")
        ).rejects.toMatchObject({
          code: "INTERNAL_SERVER_ERROR",
          message: `${DIGEST_ERRORS.setup} Report code: DIGEST_${phase}_${classification}.`,
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(requests()[0].rpc).toBe(
          phase === "CREATE" ? "CreateHeartbeatJob" : "UpdateHeartbeatJob"
        );
        if (phase !== "CREATE") {
          expect(requests()[0].body.taskUid).toBe("persisted-foreign-uid");
          expect(requests()[0].body).not.toHaveProperty("name");
        }
        expectProjectIdentity();
        expect(f.repository.enableConfiguration).not.toHaveBeenCalled();
        expect(f.settings.enabled).toBe(false);
        expect(f.settings.scheduleCronTaskUid).toBe(
          phase === "CREATE" ? null : "persisted-foreign-uid"
        );
        expect(f.settings.lastError).not.toMatch(/PRIVATE|portal-password/);
        await f.service.run("persisted-foreign-uid");
        await f.service.run("unknown-new-uid");
        expect(f.loadQueue).not.toHaveBeenCalled();
        expect(f.sendEmail).not.toHaveBeenCalled();
      }
    );
  }

  it.each(failures)(
    "cleanup HTTP %s is not retried and cannot replace the original guarded-enable failure",
    async (_label, status) => {
      const f = fixture(null);
      vi.mocked(f.repository.enableConfiguration).mockResolvedValueOnce(false);
      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ taskUid: "known-new-uid" }))
        )
        .mockImplementationOnce(async () => {
          if (!status) throw new Error("PRIVATE network");
          return new Response("PRIVATE cleanup", { status });
        });
      await expect(f.service.configure(47, true)).rejects.toMatchObject({
        message: `${DIGEST_ERRORS.setup} Report code: DIGEST_ENABLE_UNKNOWN.`,
      });
      expect(requests().map(({ rpc }) => rpc)).toEqual([
        "CreateHeartbeatJob",
        "DeleteHeartbeatJob",
      ]);
      expect(requests()[1].body).toEqual({ taskUid: "known-new-uid" });
      expectProjectIdentity();
      expect(f.settings.enabled).toBe(false);
      await f.service.run("known-new-uid");
      expect(f.loadQueue).not.toHaveBeenCalled();
      expect(f.sendEmail).not.toHaveBeenCalled();
    }
  );

  it("generic Heartbeat callers still forward an explicitly supplied Manus end-user session on every operation", async () => {
    const session = "explicit-Manus-end-user-session";
    fetchMock.mockImplementation(async () => new Response("{}"));
    await createHeartbeatJob(
      {
        name: "unrelated-user-job",
        cron: "0 0 9 * * *",
        path: "/api/scheduled/unrelated",
      },
      session
    );
    await updateHeartbeatJob("user-owned-uid", { enable: false }, session);
    await deleteHeartbeatJob("user-owned-uid", session);
    await listHeartbeatJobs(session);
    expect(requests().map(({ rpc }) => rpc)).toEqual([
      "CreateHeartbeatJob",
      "UpdateHeartbeatJob",
      "DeleteHeartbeatJob",
      "ListHeartbeatJobs",
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.headers).toMatchObject({
        authorization: "Bearer inert-digest-project-credential",
        "x-manus-user-session": session,
      });
      expect(JSON.stringify(init)).not.toContain(localJwt);
    }
  });
});
