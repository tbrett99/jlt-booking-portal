import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ScheduledJob = {
  expression: string;
  callback: () => void | Promise<void>;
  options: { timezone: string };
};

// Keep these spies outside per-test resets: even an accidental eager import
// during scheduler module evaluation must remain visible to every assertion.
const watchdog = vi.hoisted(() => ({
  load: vi.fn(() => {
    throw new Error("Paused membership watchdog must not be loaded");
  }),
  run: vi.fn(() => {
    throw new Error("Paused membership watchdog must not be invoked");
  }),
}));

const mocks = vi.hoisted(() => {
  const forbidden = (boundary: string) =>
    vi.fn(() => {
      throw new Error(
        `Unexpected ${boundary}: scheduler test forbids real effects`
      );
    });
  return {
    jobs: [] as ScheduledJob[],
    schedule: vi.fn(),
    getDb: forbidden("DB access"),
    getRawDbPool: forbidden("raw DB pool access"),
    getTasksDueForReminder: forbidden("task reminder query"),
    markCalendarReminderSent: forbidden("task reminder write"),
    getImapConfig: forbidden("IMAP config query"),
    getAgentEventsTodayForReminder: forbidden("agent event query"),
    markAgentEventReminderSent: forbidden("agent event write"),
    importInbox: forbidden("IMAP import"),
    decryptPassword: forbidden("IMAP credential decryption"),
    notifyOwner: forbidden("owner notification"),
    createTransport: forbidden("SMTP transport creation"),
    archive: forbidden("archive creation"),
    sendDirectEmail: forbidden("direct email"),
    resend: forbidden("Resend client creation"),
    fetch: forbidden("network fetch"),
    getAllRecruitmentProspects: forbidden("recruitment query"),
    hasRecruitmentEmailBeenSent: forbidden("recruitment delivery query"),
    logRecruitmentEmail: forbidden("recruitment delivery write"),
    updateRecruitmentProspect: forbidden("recruitment prospect write"),
    extractApplicationToken: forbidden("recruitment token extraction"),
    encodeApplicationToken: forbidden("recruitment token encoding"),
    nanoid: forbidden("recruitment token generation"),
    recordConfirmationReminder: forbidden("confirmation reminder write"),
    commissionQueue: vi.fn(),
    topUpReminders: vi.fn(),
    workflowEmails: vi.fn(),
    dripEmails: vi.fn(),
    campaignQueue: vi.fn(),
    campaignAlerts: vi.fn(),
    publishAcademy: vi.fn(),
    releaseJourney: vi.fn(),
    overdueJourneyAlerts: vi.fn(),
    confirmationReminders: vi.fn(),
    campaignActionEmails: vi.fn(),
  };
});

vi.mock("node-cron", () => ({ default: { schedule: mocks.schedule } }));
vi.mock("nodemailer", () => ({
  default: { createTransport: mocks.createTransport },
}));
vi.mock("archiver", () => ({ default: mocks.archive }));
vi.mock("./db", () => ({
  getDb: mocks.getDb,
  getRawDbPool: mocks.getRawDbPool,
  getTasksDueForReminder: mocks.getTasksDueForReminder,
  markCalendarReminderSent: mocks.markCalendarReminderSent,
  getImapConfig: mocks.getImapConfig,
  getAgentEventsTodayForReminder: mocks.getAgentEventsTodayForReminder,
  markAgentEventReminderSent: mocks.markAgentEventReminderSent,
}));
vi.mock("./imap", () => ({
  importInbox: mocks.importInbox,
  decryptPassword: mocks.decryptPassword,
}));
vi.mock("./_core/notification", () => ({ notifyOwner: mocks.notifyOwner }));
vi.mock("./email", () => ({ sendDirectEmail: mocks.sendDirectEmail }));
vi.mock("./commission-topup-reminders", () => ({
  sendOutstandingTopUpReminders: mocks.topUpReminders,
}));
vi.mock("./commission-review-queue", () => ({
  queueDueBookingsForCommissionReview: mocks.commissionQueue,
}));
vi.mock("./membership-payment-worker-watchdog", () => {
  watchdog.load();
  return { runMembershipPaymentWorkerWatchdog: watchdog.run };
});
vi.mock("./recruitment-workflow-router", () => ({
  processWorkflowEmailsInternal: mocks.workflowEmails,
}));
vi.mock("./crm-db", () => ({
  processDripEmailsInternal: mocks.dripEmails,
}));
vi.mock("./resend-email", () => ({
  processCampaignQueue: mocks.campaignQueue,
  PROSPECT_FROM: "sender@example.test",
  PROSPECT_REPLY_TO: "reply@example.test",
}));
vi.mock("./campaign-failure-alerts", () => ({
  runCampaignFailureAlerts: mocks.campaignAlerts,
}));
vi.mock("./agent-development-router", () => ({
  publishScheduledAcademyActionPlans: mocks.publishAcademy,
  releaseAvailableJourneyActions: mocks.releaseJourney,
  sendOverdueJourneyActionAlerts: mocks.overdueJourneyAlerts,
}));
vi.mock("./academy-campaign-action-emails", () => ({
  processAcademyCampaignActionEmails: mocks.campaignActionEmails,
}));
vi.mock("./community-db", () => ({
  getAgentsNeedingConfirmationReminder: mocks.confirmationReminders,
  recordConfirmationReminder: mocks.recordConfirmationReminder,
}));
vi.mock("./recruitment-db", () => ({
  getAllRecruitmentProspects: mocks.getAllRecruitmentProspects,
  hasRecruitmentEmailBeenSent: mocks.hasRecruitmentEmailBeenSent,
  logRecruitmentEmail: mocks.logRecruitmentEmail,
  updateRecruitmentProspect: mocks.updateRecruitmentProspect,
  extractApplicationToken: mocks.extractApplicationToken,
  encodeApplicationToken: mocks.encodeApplicationToken,
}));
vi.mock("./_core/env", () => ({ ENV: { resendApiKey: "" } }));
vi.mock("resend", () => ({ Resend: mocks.resend }));
vi.mock("nanoid", () => ({ nanoid: mocks.nanoid }));

import { startScheduler } from "./scheduler";

const PAUSED_MESSAGE =
  "[MembershipPaymentWorkerWatchdog] PAUSED while the checker is disabled; no monitoring checks scheduled.";

// All 13 original non-watchdog schedules remain, plus the authorised campaign
// action email check. Disabled watchdog/export/IMAP/backup remain disabled.
const EXPECTED_SCHEDULES = [
  ["0 * * * *", { timezone: "UTC" }],
  ["0 9 * * *", { timezone: "UTC" }],
  ["*/15 * * * *", { timezone: "UTC" }],
  ["*/15 * * * *", { timezone: "UTC" }],
  ["*/5 * * * *", { timezone: "UTC" }],
  ["*/15 * * * *", { timezone: "UTC" }],
  ["0 9 * * 1", { timezone: "Europe/London" }],
  ["5 8 * * 1", { timezone: "Europe/London" }],
  ["*/5 * * * *", { timezone: "Europe/London" }],
  ["0 9 * * 5", { timezone: "Europe/London" }],
  ["10 8 * * 1-5", { timezone: "Europe/London" }],
  ["0 8 * * *", { timezone: "UTC" }],
  ["0 7 * * *", { timezone: "UTC" }],
  ["0 8 * * 5", { timezone: "UTC" }],
];

function expectWatchdogUntouched() {
  expect(watchdog.load).not.toHaveBeenCalled();
  expect(watchdog.run).not.toHaveBeenCalled();
  expect(mocks.getRawDbPool).not.toHaveBeenCalled();
}

function campaignCallback() {
  const jobs = mocks.jobs.filter(
    job => job.expression === "*/5 * * * *" && job.options.timezone === "UTC"
  );
  expect(jobs).toHaveLength(1);
  return jobs[0].callback;
}

function academyEmailCallback() {
  const jobs = mocks.jobs.filter(
    job =>
      job.expression === "*/5 * * * *" &&
      job.options.timezone === "Europe/London"
  );
  expect(jobs).toHaveLength(1);
  return jobs[0].callback;
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (vi.isMockFunction(mock)) mock.mockClear();
  }
  mocks.jobs.length = 0;
  mocks.getDb.mockImplementation(() => {
    throw new Error(
      "DB access forbidden during startup and campaign callbacks"
    );
  });
  mocks.schedule.mockImplementation((expression, callback, options) => {
    // Capture only: do not call the real cron library or create any timers.
    mocks.jobs.push({ expression, callback, options });
    return { start: vi.fn(), stop: vi.fn(), destroy: vi.fn() };
  });
  mocks.commissionQueue.mockResolvedValue({ moved: 0, reviewed: 0 });
  mocks.topUpReminders.mockResolvedValue({
    emailsSent: 0,
    claimsIncluded: 0,
    failures: [],
  });
  mocks.workflowEmails.mockResolvedValue({ processed: 0, sent: 0, errors: 0 });
  mocks.dripEmails.mockResolvedValue({ processed: 0, sent: 0, errors: 0 });
  mocks.campaignQueue.mockResolvedValue({ sent: 0, failed: 0, skipped: 0 });
  mocks.campaignAlerts.mockResolvedValue(undefined);
  mocks.publishAcademy.mockResolvedValue({ published: 0, assignments: 0 });
  mocks.releaseJourney.mockResolvedValue({ assignments: 0, alerts: 0 });
  mocks.overdueJourneyAlerts.mockResolvedValue({ alerts: 0 });
  mocks.confirmationReminders.mockResolvedValue([]);
  mocks.campaignActionEmails.mockResolvedValue({
    accepted: 0,
    skipped: 0,
    review: 0,
    processed: 0,
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  try {
    expectWatchdogUntouched();
    for (const boundary of [
      mocks.getTasksDueForReminder,
      mocks.markCalendarReminderSent,
      mocks.getImapConfig,
      mocks.getAgentEventsTodayForReminder,
      mocks.markAgentEventReminderSent,
      mocks.importInbox,
      mocks.decryptPassword,
      mocks.notifyOwner,
      mocks.createTransport,
      mocks.archive,
      mocks.sendDirectEmail,
      mocks.resend,
      mocks.fetch,
      mocks.getAllRecruitmentProspects,
      mocks.hasRecruitmentEmailBeenSent,
      mocks.logRecruitmentEmail,
      mocks.updateRecruitmentProspect,
      mocks.extractApplicationToken,
      mocks.encodeApplicationToken,
      mocks.nanoid,
      mocks.recordConfirmationReminder,
    ]) {
      expect(boundary).not.toHaveBeenCalled();
    }
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe("scheduler with the membership checker watchdog paused", () => {
  it("preserves all 13 unrelated schedules and registers only the authorised campaign email check", async () => {
    startScheduler();
    await Promise.resolve();

    expect(mocks.schedule).toHaveBeenCalledTimes(14);
    expect(
      mocks.schedule.mock.calls.map(([expression, callback, options]) => {
        expect(callback).toEqual(expect.any(Function));
        return [expression, options];
      })
    ).toEqual(EXPECTED_SCHEDULES);
    expect(
      mocks.jobs.filter(job => job.expression === "*/5 * * * *")
    ).toHaveLength(2);
    expect(console.log).toHaveBeenCalledWith(PAUSED_MESSAGE);
    expect(mocks.commissionQueue.mock.calls).toEqual([[]]);
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.campaignQueue).not.toHaveBeenCalled();
    expect(mocks.campaignAlerts).not.toHaveBeenCalled();
    expect(mocks.campaignActionEmails).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("startup and repeated five-minute campaign ticks never load the watchdog or access DB", async () => {
    startScheduler();
    await Promise.resolve();
    expect(mocks.getDb).not.toHaveBeenCalled();
    expectWatchdogUntouched();

    const tick = campaignCallback();
    for (let run = 1; run <= 3; run++) {
      await tick();
      expect(mocks.campaignQueue).toHaveBeenCalledTimes(run);
      expect(mocks.campaignQueue).toHaveBeenLastCalledWith(200);
      expect(mocks.campaignAlerts).toHaveBeenCalledTimes(run);
      expect(mocks.getDb).not.toHaveBeenCalled();
      expectWatchdogUntouched();
    }
    expect(mocks.commissionQueue.mock.calls).toEqual([[]]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("keeps campaign failure alerts running after a failed queue tick without invoking the watchdog", async () => {
    mocks.campaignQueue.mockRejectedValueOnce(
      new Error("inert campaign queue failure")
    );
    startScheduler();
    await Promise.resolve();
    const tick = campaignCallback();

    await tick();
    await tick();

    expect(mocks.campaignQueue.mock.calls).toEqual([[200], [200]]);
    expect(mocks.campaignAlerts.mock.calls).toEqual([[], []]);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[CampaignQueue] Error:", "inert campaign queue failure"],
    ]);
    expect(mocks.getDb).not.toHaveBeenCalled();
    expectWatchdogUntouched();
  });

  it("safely invokes every surviving callback and preserves startup plus periodic commission review", async () => {
    // These three existing reminder callbacks intentionally request their mocked
    // DB handle. Returning null exercises their safe early exits, not a real DB.
    mocks.getDb.mockResolvedValue(null as never);
    startScheduler();
    await Promise.resolve();
    expect(mocks.commissionQueue.mock.calls).toEqual([[]]);
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.jobs).toHaveLength(14);

    for (const job of mocks.jobs) await job.callback();

    expect(mocks.getDb).toHaveBeenCalledTimes(3);
    expect(mocks.workflowEmails.mock.calls).toEqual([[]]);
    expect(mocks.dripEmails.mock.calls).toEqual([[]]);
    expect(mocks.campaignQueue.mock.calls).toEqual([[200]]);
    expect(mocks.campaignAlerts.mock.calls).toEqual([[]]);
    expect(mocks.commissionQueue.mock.calls).toEqual([[], []]);
    expect(mocks.topUpReminders.mock.calls).toEqual([["weekly"]]);
    expect(mocks.publishAcademy.mock.calls).toEqual([[]]);
    expect(mocks.releaseJourney.mock.calls).toEqual([[]]);
    expect(mocks.overdueJourneyAlerts.mock.calls).toEqual([[]]);
    expect(mocks.confirmationReminders.mock.calls).toEqual([[]]);
    expect(mocks.campaignActionEmails.mock.calls).toEqual([[]]);
    expect(console.log).toHaveBeenCalledWith(
      "[RecruitmentFollowUp] RESEND_API_KEY not set — skipping"
    );
    expect(console.error).not.toHaveBeenCalled();

    // The commission queue follows the campaign entry in the original order.
    const commissionJob = mocks.jobs[5];
    expect(commissionJob.expression).toBe("*/15 * * * *");
    expect(commissionJob.options).toEqual({ timezone: "UTC" });
    await commissionJob.callback();
    expect(mocks.commissionQueue.mock.calls).toEqual([[], [], []]);
    expect(mocks.getDb).toHaveBeenCalledTimes(3);
    expectWatchdogUntouched();
  });
});

describe("native Academy campaign action email callback", () => {
  it("does not check or send campaign action email during scheduler startup", async () => {
    startScheduler();
    await Promise.resolve();
    expect(mocks.campaignActionEmails).not.toHaveBeenCalled();
    await academyEmailCallback()();
    expect(mocks.campaignActionEmails.mock.calls).toEqual([[]]);
    expect(mocks.campaignQueue).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("suppresses overlapping callbacks and allows the next finished tick", async () => {
    let finish!: (value: {
      accepted: number;
      skipped: number;
      review: number;
      processed: number;
    }) => void;
    mocks.campaignActionEmails.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    startScheduler();
    const tick = academyEmailCallback();
    const first = tick();
    await vi.waitFor(() =>
      expect(mocks.campaignActionEmails).toHaveBeenCalledTimes(1)
    );
    await tick();
    expect(mocks.campaignActionEmails).toHaveBeenCalledTimes(1);
    finish({ accepted: 0, skipped: 0, review: 0, processed: 0 });
    await first;
    await tick();
    expect(mocks.campaignActionEmails).toHaveBeenCalledTimes(2);
  });

  it("contains a dispatcher failure, releases its latch and never logs private details", async () => {
    mocks.campaignActionEmails.mockRejectedValueOnce(
      new Error("PRIVATE email/evidence")
    );
    startScheduler();
    const tick = academyEmailCallback();
    await expect(tick()).resolves.toBeUndefined();
    await tick();
    expect(mocks.campaignActionEmails).toHaveBeenCalledTimes(2);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      [
        "[AcademyCampaignActionEmails] Scheduled email check failed; inspect email logs.",
      ],
    ]);
  });

  it("reports counts only for nonempty work and leaves all other scheduled jobs untouched", async () => {
    mocks.campaignActionEmails.mockResolvedValue({
      accepted: 1,
      skipped: 2,
      review: 1,
      processed: 4,
    });
    startScheduler();
    const tick = academyEmailCallback();
    await tick();
    expect(console.log).toHaveBeenCalledWith(
      "[AcademyCampaignActionEmails] 1 accepted; 2 skipped; 1 require review"
    );
    expect(mocks.campaignQueue).not.toHaveBeenCalled();
    expect(mocks.workflowEmails).not.toHaveBeenCalled();
    expect(mocks.publishAcademy).not.toHaveBeenCalled();
    expect(mocks.releaseJourney).not.toHaveBeenCalled();
    expect(mocks.overdueJourneyAlerts).not.toHaveBeenCalled();
  });
});
