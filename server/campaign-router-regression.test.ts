import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { businessStaffMemberships, emailSends } from "../drizzle/schema";
import { buildCampaignDeliverySummary } from "../shared/campaign-delivery";

const mocks = vi.hoisted(() => {
  const functions = new Map<string, ReturnType<typeof vi.fn>>();
  const fn = (module: string, name: string) => {
    const key = `${module}:${name}`;
    if (!functions.has(key)) {
      functions.set(
        key,
        vi.fn(async () => {
          throw new Error(`Unconfigured offline boundary: ${key}`);
        })
      );
    }
    return functions.get(key)!;
  };
  const exportsFor = (source: string, module: string) =>
    Object.fromEntries(
      Array.from(
        source.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g),
        match => [match[1], fn(module, match[1])]
      )
    );
  const driver = vi.fn(() => {
    throw new Error("Real DB forbidden");
  });
  const provider = vi.fn(() => {
    throw new Error("Real email provider forbidden");
  });
  const email = vi.fn(() => {
    throw new Error("Direct email forbidden");
  });
  const storage = vi.fn(() => {
    throw new Error("Real storage forbidden");
  });
  const academy = vi.fn(() => {
    throw new Error("Academy side effect forbidden");
  });
  const network = vi.fn(() => {
    throw new Error("Network forbidden");
  });
  // Install before the real router is imported, not merely before each test.
  vi.stubGlobal("fetch", network);
  return {
    functions,
    fn,
    exportsFor,
    driver,
    provider,
    email,
    storage,
    academy,
    network,
  };
});

// Export-shaped factories avoid loading database/provider implementations or the
// application router. New unrelated DB exports do not break this isolated suite.
vi.mock("./db", async () => {
  const { readFileSync } = await import("node:fs");
  return mocks.exportsFor(
    readFileSync(new URL("./db.ts", import.meta.url), "utf8"),
    "db"
  );
});
vi.mock("./crm-db", async () => {
  const { readFileSync } = await import("node:fs");
  return mocks.exportsFor(
    readFileSync(new URL("./crm-db.ts", import.meta.url), "utf8"),
    "crm-db"
  );
});
vi.mock("./recruitment-db", async () => {
  const { readFileSync } = await import("node:fs");
  return mocks.exportsFor(
    readFileSync(new URL("./recruitment-db.ts", import.meta.url), "utf8"),
    "recruitment-db"
  );
});
vi.mock("./agent-crm-db", async () => {
  const { readFileSync } = await import("node:fs");
  return mocks.exportsFor(
    readFileSync(new URL("./agent-crm-db.ts", import.meta.url), "utf8"),
    "agent-crm-db"
  );
});
vi.mock("./resend-email", async importOriginal => {
  const { readFileSync } = await import("node:fs");
  const { EmailAcceptedPersistenceError } = await importOriginal<typeof import("./resend-email")>();
  return {
    ...mocks.exportsFor(
      readFileSync(new URL("./resend-email.ts", import.meta.url), "utf8"),
      "resend-email"
    ),
    EmailAcceptedPersistenceError,
    PROSPECT_FROM: "Synthetic <prospect@example.invalid>",
    AGENT_FROM: "Synthetic <agent@example.invalid>",
    PROSPECT_REPLY_TO: "prospect@example.invalid",
    AGENT_REPLY_TO: "agent@example.invalid",
  };
});
vi.mock("mysql2/promise", () => ({
  default: { createPool: mocks.driver, createConnection: mocks.driver },
  createPool: mocks.driver,
  createConnection: mocks.driver,
}));
vi.mock("mysql2", () => ({
  default: { createPool: mocks.driver, createConnection: mocks.driver },
  createPool: mocks.driver,
  createConnection: mocks.driver,
}));
vi.mock("resend", () => ({ Resend: mocks.provider }));
vi.mock("./email", () => ({
  sendDirectEmail: mocks.email,
  sendNotificationEmail: mocks.email,
  sendCredentialsEmail: mocks.email,
  sendPasswordResetEmail: mocks.email,
}));
vi.mock("./storage", () => ({
  storagePut: mocks.storage,
  storageGet: mocks.storage,
}));
vi.mock("./academy-router", () => ({
  enrolAgentInAcceleratorJourneys: mocks.academy,
  grantAcademyAccess: mocks.academy,
}));
vi.mock("./campaign-failure-alerts", () => ({
  getCampaignFailureAlertStates: mocks.fn("campaign-alerts", "getCampaignFailureAlertStates"),
}));

// The handlers, input validation, role middleware and read-only guard are real.
import { crmRouter } from "./crm-router";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";
import { EmailAcceptedPersistenceError } from "./resend-email";

type SendRow = {
  id: number;
  campaignId: number;
  recipientEmail: string;
  recipientName: string | null;
  recipientId: number;
  recipientType: "prospect";
  status: string | null;
};
const admin = {
  id: 84001,
  name: "Synthetic campaign admin",
  email: "campaign-admin@example.invalid",
  role: "admin",
  portalStatus: "active",
  isActive: true,
  mustChangePassword: false,
};
const agent = {
  ...admin,
  id: 84002,
  role: "agent",
  email: "campaign-agent@example.invalid",
};
const bot = {
  ...admin,
  id: 84003,
  role: "super_admin",
  email: READ_ONLY_PORTAL_EMAIL,
};
const campaign = {
  id: 85101,
  name: "Synthetic manual campaign",
  subject: "Synthetic campaign subject",
  bodyHtml: "<p>Hi {{first_name}}</p>",
  bodyText: "Hi",
  audienceType: "prospect",
  segmentFilters: null,
  status: "sent",
  delivery: buildCampaignDeliverySummary([{ status: "sent", count: 3 }], "sent"),
};
const stats = { total: 3, sent: 1, failed: 1, opened: 1, clicked: 0 };
const mergeValues = {
  applicationLink: "https://portal.example.invalid/apply/synthetic",
};
const baseUrl = "https://portal.thejltgroup.co.uk";
const dialect = new MySqlDialect();
function recipient(id: number, status: string | null): SendRow {
  return {
    id,
    campaignId: campaign.id,
    recipientEmail: `recipient-${id}@example.invalid`,
    recipientName: `Synthetic recipient ${id}`,
    recipientId: id + 1000,
    recipientType: "prospect",
    status,
  };
}
function caller(user: typeof admin = admin) {
  return crmRouter.createCaller({
    user,
    req: { headers: {}, protocol: "https" },
    res: {},
  } as any);
}

/** Execute only the real router's bounded send-id lookup and the real business
 * staff guard's membership lookup. Any different SQL or any write fails closed. */
function offlineDb() {
  const sends = [recipient(85201, "failed")];
  const reads: {
    table: string;
    sql: string;
    params: unknown[];
    limit: number;
  }[] = [];
  const write = vi.fn(() => {
    throw new Error("Router DB writes forbidden");
  });
  const db = {
    select() {
      let table: any;
      let condition: any;
      const query = {
        from(value: any) {
          table = value;
          return query;
        },
        where(value: any) {
          condition = value;
          return query;
        },
        async limit(limit: number) {
          const name = getTableName(table);
          const compiled = dialect.sqlToQuery(condition);
          reads.push({ table: name, ...compiled, limit });
          if (table === emailSends) {
            expect(compiled.sql).toBe(`\`${name}\`.\`id\` = ?`);
            expect(compiled.params).toHaveLength(1);
            expect(limit).toBe(1);
            return structuredClone(
              sends.filter(row => row.id === compiled.params[0]).slice(0, limit)
            );
          }
          if (table === businessStaffMemberships) {
            expect(compiled.sql).toBe(`\`${name}\`.\`staffUserId\` = ?`);
            expect(compiled.params).toEqual([agent.id]);
            expect(limit).toBe(2);
            return []; // Ordinary agent; real CRM admin guard must still reject.
          }
          throw new Error(`Unapproved offline query: ${name}`);
        },
      };
      return query;
    },
    insert: write,
    update: write,
    delete: write,
    execute: write,
    transaction: write,
  };
  return { db, sends, reads, write };
}
let fixture: ReturnType<typeof offlineDb>;
const crm = (name: string) => mocks.fn("crm-db", name);
const marketing = (name: string) => mocks.fn("resend-email", name);

function expectNoSend() {
  expect(marketing("sendMarketingEmail")).not.toHaveBeenCalled();
  expect(marketing("getCampaignRecipientMergeValues")).not.toHaveBeenCalled();
}
function expectAttempt(row: SendRow, callIndex = 1) {
  expect(marketing("sendMarketingEmail")).toHaveBeenNthCalledWith(callIndex, {
    to: row.recipientEmail,
    toName: row.recipientName ?? undefined,
    subject: campaign.subject,
    bodyHtml: campaign.bodyHtml,
    audienceType: "prospect",
    campaignId: campaign.id,
    recipientId: row.recipientId,
    recipientType: "prospect",
    baseUrl,
    mergeValues,
  });
  expect(marketing("getCampaignRecipientMergeValues")).toHaveBeenNthCalledWith(
    callIndex,
    {
      audienceType: "prospect",
      subject: campaign.subject,
      bodyHtml: campaign.bodyHtml,
      recipientId: row.recipientId,
      recipientEmail: row.recipientEmail,
      baseUrl,
      discoveryCallLink: undefined,
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const [key, fn] of mocks.functions) {
    fn.mockReset().mockImplementation(async () => {
      throw new Error(`Unconfigured offline boundary: ${key}`);
    });
  }
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  vi.stubGlobal("fetch", mocks.network);
  fixture = offlineDb();
  mocks.fn("db", "getDb").mockResolvedValue(fixture.db);
  crm("getCampaignById").mockImplementation(async (id: number) =>
    id === campaign.id ? structuredClone(campaign) : null
  );
  crm("getAllCampaigns").mockResolvedValue([structuredClone(campaign)]);
  crm("getCampaignStats").mockResolvedValue(structuredClone(stats));
  mocks.fn("campaign-alerts", "getCampaignFailureAlertStates").mockResolvedValue(new Map());
  crm("getCampaignRecipients").mockResolvedValue([
    recipient(85201, "sent"),
    recipient(85202, "failed"),
    recipient(85203, "opened"),
  ]);
  marketing("getCampaignDiscoveryCallLink").mockReturnValue(undefined);
  marketing("getCampaignRecipientMergeValues").mockResolvedValue(mergeValues);
});
afterEach(() => {
  expect(fixture.write).not.toHaveBeenCalled();
  expect(mocks.driver).not.toHaveBeenCalled();
  expect(mocks.provider).not.toHaveBeenCalled();
  expect(mocks.email).not.toHaveBeenCalled();
  expect(mocks.storage).not.toHaveBeenCalled();
  expect(mocks.academy).not.toHaveBeenCalled();
  expect(mocks.network).not.toHaveBeenCalled();
  // Even failed attempts must not queue an automatic retry or mutate the campaign.
  const allowed = new Set([
    "db:getDb",
    "crm-db:getCampaignById",
    "crm-db:getAllCampaigns",
    "crm-db:getCampaignStats",
    "crm-db:getCampaignRecipients",
    "resend-email:getCampaignDiscoveryCallLink",
    "resend-email:getCampaignRecipientMergeValues",
    "resend-email:sendMarketingEmail",
    "campaign-alerts:getCampaignFailureAlertStates",
  ]);
  for (const [key, fn] of mocks.functions) {
    if (!allowed.has(key)) expect(fn, key).not.toHaveBeenCalled();
  }
  expect(vi.getTimerCount()).toBe(0);
  expect(process.env.DATABASE_URL).toBeUndefined();
  expect(process.env.RESEND_API_KEY).toBeUndefined();
  expect(process.env.VITE_OAUTH_PORTAL_URL).toBeUndefined();
  vi.useRealTimers();
});
afterAll(() => vi.unstubAllGlobals());

describe("actual CRM manual single-recipient resend", () => {
  it.each([
    "Synthetic provider rejection",
    "Email provider did not return a message ID",
  ])("rejects an unsuccessful boundary result: %s", async error => {
    marketing("sendMarketingEmail").mockResolvedValue({
      sendId: 85901,
      success: false,
      error,
    });
    await expect(
      caller().campaigns.resendOne({ sendId: fixture.sends[0].id })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: error });
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(1);
    expectAttempt(fixture.sends[0]);
    expect(crm("getCampaignById")).toHaveBeenCalledWith(campaign.id);
    expect(fixture.reads[0].params).toEqual([fixture.sends[0].id]);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(1);
  });

  it("uses a useful BAD_REQUEST fallback when the failed boundary has no error text", async () => {
    marketing("sendMarketingEmail").mockResolvedValue({
      sendId: 85901,
      success: false,
    });
    await expect(
      caller().campaigns.resendOne({ sendId: fixture.sends[0].id })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("not accepted by the email provider"),
    });
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(1);
  });

  it("returns success only after an accepted attempt, forwarding the existing campaign and recipient", async () => {
    marketing("sendMarketingEmail").mockResolvedValue({
      sendId: 85901,
      success: true,
    });
    await expect(
      caller().campaigns.resendOne({ sendId: fixture.sends[0].id })
    ).resolves.toEqual({ success: true });
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(1);
    expectAttempt(fixture.sends[0]);
  });

  it("does not retry a rejection until the human explicitly invokes another attempt", async () => {
    marketing("sendMarketingEmail")
      .mockResolvedValueOnce({
        sendId: 85901,
        success: false,
        error: "Synthetic rejection",
      })
      .mockResolvedValueOnce({ sendId: 85902, success: true });
    const c = caller();
    await expect(
      c.campaigns.resendOne({ sendId: fixture.sends[0].id })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(1);
    await expect(
      c.campaigns.resendOne({ sendId: fixture.sends[0].id })
    ).resolves.toEqual({ success: true });
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(2);
    expectAttempt(fixture.sends[0], 2);
  });

  it("does not conceal a thrown boundary failure as an accepted resend", async () => {
    marketing("sendMarketingEmail").mockRejectedValue(
      new Error("Synthetic delivery persistence failure")
    );
    await expect(
      caller().campaigns.resendOne({ sendId: fixture.sends[0].id })
    ).rejects.toThrow("Synthetic delivery persistence failure");
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(1);
  });

  it("propagates actual typed provider acceptance uncertainty with manual-review guidance", async () => {
    const failure = new EmailAcceptedPersistenceError(85901, "synthetic-accepted-id", new Error("Synthetic ledger failure"));
    marketing("sendMarketingEmail").mockRejectedValue(failure);
    await expect(
      caller().campaigns.resendOne({ sendId: fixture.sends[0].id })
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.stringContaining("manual review required; do not resend"),
      cause: failure,
    });
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(1);
  });

  it("rejects a missing send record before invoking the email boundary", async () => {
    await expect(
      caller().campaigns.resendOne({ sendId: 999999 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expectNoSend();
    expect(crm("getCampaignById")).not.toHaveBeenCalled();
  });
});

describe("actual CRM manual unopened-recipient resend counts", () => {
  it("counts only the accepted attempt: one accepted, one failed, one opened ignored", async () => {
    const rows = [
      recipient(85201, "sent"),
      recipient(85202, "failed"),
      recipient(85203, "opened"),
    ];
    crm("getCampaignRecipients").mockResolvedValue(rows);
    marketing("sendMarketingEmail")
      .mockResolvedValueOnce({ sendId: 85901, success: true })
      .mockResolvedValueOnce({
        sendId: 85902,
        success: false,
        error: "Synthetic provider rejection",
      });
    await expect(
      caller().campaigns.resendUnopenedAll({ campaignId: campaign.id })
    ).resolves.toEqual({ success: false, count: 1, failed: 1 });
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(2);
    expectAttempt(rows[0], 1);
    expectAttempt(rows[1], 2);
    expect(crm("getCampaignRecipients")).toHaveBeenCalledWith(campaign.id);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(2);
    expect(rows.map(row => row.status)).toEqual(["sent", "failed", "opened"]);
  });

  it("reports success and accepted count when every eligible manual attempt is accepted", async () => {
    const rows = [
      recipient(85201, "sent"),
      recipient(85202, "failed"),
      recipient(85203, "clicked"),
    ];
    crm("getCampaignRecipients").mockResolvedValue(rows);
    marketing("sendMarketingEmail").mockResolvedValue({
      sendId: 85901,
      success: true,
    });
    await expect(
      caller().campaigns.resendUnopenedAll({ campaignId: campaign.id })
    ).resolves.toEqual({ success: true, count: 2, failed: 0 });
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(2);
    expectAttempt(rows[0], 1);
    expectAttempt(rows[1], 2);
  });

  it("reports zero accepted sends when both boundary results reject", async () => {
    crm("getCampaignRecipients").mockResolvedValue([
      recipient(85201, "failed"),
      recipient(85202, "sent"),
    ]);
    marketing("sendMarketingEmail").mockResolvedValue({
      sendId: 85901,
      success: false,
      error: "Synthetic rejection",
    });
    await expect(
      caller().campaigns.resendUnopenedAll({ campaignId: campaign.id })
    ).resolves.toEqual({ success: false, count: 0, failed: 2 });
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(2);
  });

  it("counts a thrown individual failure and continues to the next eligible recipient", async () => {
    const rows = [
      recipient(85201, "failed"),
      recipient(85202, "sent"),
      recipient(85203, "opened"),
    ];
    crm("getCampaignRecipients").mockResolvedValue(rows);
    marketing("sendMarketingEmail")
      .mockRejectedValueOnce(new Error("Synthetic boundary failure"))
      .mockResolvedValueOnce({ sendId: 85902, success: true });
    await expect(
      caller().campaigns.resendUnopenedAll({ campaignId: campaign.id })
    ).resolves.toEqual({ success: false, count: 1, failed: 1 });
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(2);
    expectAttempt(rows[1], 2);
  });

  it("stops bulk resend on actual typed acceptance uncertainty rather than counting rejection or continuing", async () => {
    const rows = [recipient(85201, "failed"), recipient(85202, "sent"), recipient(85203, "failed")];
    crm("getCampaignRecipients").mockResolvedValue(rows);
    const failure = new EmailAcceptedPersistenceError(85902, "synthetic-accepted-id", new Error("Synthetic ledger failure"));
    marketing("sendMarketingEmail")
      .mockResolvedValueOnce({ sendId: 85901, success: true })
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ sendId: 85903, success: true });
    const outcome = caller().campaigns.resendUnopenedAll({ campaignId: campaign.id });
    await expect(outcome).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.stringContaining("Bulk resend stopped for manual review"),
      cause: failure,
    });
    await expect(outcome).rejects.toThrow("accepted by provider (synthetic-accepted-id)");
    await expect(outcome).rejects.toThrow("do not resend");
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(2);
    expectAttempt(rows[1], 2);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(marketing("sendMarketingEmail")).toHaveBeenCalledTimes(2);
  });

  it.each([
    { label: "empty recipient list", rows: [] },
    {
      label: "only opened and clicked recipients",
      rows: [recipient(85201, "opened"), recipient(85202, "clicked")],
    },
  ])("preserves the no-eligible response for $label", async ({ rows }) => {
    crm("getCampaignRecipients").mockResolvedValue(rows);
    await expect(
      caller().campaigns.resendUnopenedAll({ campaignId: campaign.id })
    ).resolves.toEqual({ success: true, count: 0 });
    expectNoSend();
  });

  it("rejects a missing campaign without reading recipients or attempting a send", async () => {
    await expect(
      caller().campaigns.resendUnopenedAll({ campaignId: 999999 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(crm("getCampaignRecipients")).not.toHaveBeenCalled();
    expectNoSend();
  });
});

describe("actual CRM resend authorization and read isolation", () => {
  it.each([
    { label: "ordinary agent", user: agent },
    { label: "read-only bot with super-admin role", user: bot },
  ])(
    "denies both manual resend mutations to $label before campaign/send access",
    async ({ user }) => {
      const c = caller(user);
      await expect(
        c.campaigns.resendOne({ sendId: fixture.sends[0].id })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        c.campaigns.resendUnopenedAll({ campaignId: campaign.id })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expectNoSend();
      expect(crm("getCampaignById")).not.toHaveBeenCalled();
      expect(crm("getCampaignRecipients")).not.toHaveBeenCalled();
      expect(
        fixture.reads.filter(read => read.table === getTableName(emailSends))
      ).toEqual([]);
      if (user === bot) expect(mocks.fn("db", "getDb")).not.toHaveBeenCalled();
    }
  );

  it("lists campaigns without invoking send, merge, queue or write side effects", async () => {
    await expect(caller().campaigns.list()).resolves.toEqual([
      { ...campaign, failureAlert: null, failureAlertUnavailable: false },
    ]);
    expect(crm("getAllCampaigns")).toHaveBeenCalledTimes(1);
    expect(crm("getCampaignById")).not.toHaveBeenCalled();
    expect(mocks.fn("campaign-alerts", "getCampaignFailureAlertStates")).not.toHaveBeenCalled();
    expectNoSend();
    expect(mocks.fn("db", "getDb")).not.toHaveBeenCalled();
  });

  it("reads campaign detail, statistics and recipient history without triggering a manual send", async () => {
    const c = caller();
    await expect(c.campaigns.get({ id: campaign.id })).resolves.toEqual({
      ...campaign,
      stats,
    });
    await expect(
      c.campaigns.stats({ campaignId: campaign.id })
    ).resolves.toEqual(stats);
    await expect(
      c.campaigns.recipients({ campaignId: campaign.id })
    ).resolves.toEqual([
      recipient(85201, "sent"),
      recipient(85202, "failed"),
      recipient(85203, "opened"),
    ]);
    expect(crm("getCampaignById")).toHaveBeenCalledWith(campaign.id);
    expect(crm("getCampaignStats")).toHaveBeenCalledTimes(2);
    expect(crm("getCampaignRecipients")).toHaveBeenCalledWith(campaign.id);
    expectNoSend();
    expect(mocks.fn("db", "getDb")).not.toHaveBeenCalled();
  });
});

describe("actual CRM campaign failure-alert health reads", () => {
  function failingCampaign() {
    return {
      ...campaign,
      delivery: buildCampaignDeliverySummary([
        { status: "failed", count: 399, failedReason: "Campaign not found" },
      ], "sent"),
    };
  }
  it("returns minimal accepted-alert health alongside truthful historical failure counts", async () => {
    const row = failingCampaign();
    const health = { inAppCreated: true, emailState: "accepted", acceptedAt: "2026-12-15T12:00:00Z" };
    crm("getAllCampaigns").mockResolvedValue([row]);
    mocks.fn("campaign-alerts", "getCampaignFailureAlertStates").mockResolvedValue(new Map([[campaign.id, health]]));
    expect(await caller().campaigns.list()).toEqual([
      { ...row, failureAlert: health, failureAlertUnavailable: false },
    ]);
    expect(mocks.fn("campaign-alerts", "getCampaignFailureAlertStates")).toHaveBeenCalledWith([campaign.id]);
    expectNoSend();
  });
  it("keeps 399 failed attempts visible and explicitly flags an unavailable alert store", async () => {
    const row = failingCampaign();
    crm("getAllCampaigns").mockResolvedValue([row]);
    mocks.fn("campaign-alerts", "getCampaignFailureAlertStates").mockRejectedValue(new Error("Synthetic alert store unavailable"));
    expect(await caller().campaigns.list()).toEqual([
      { ...row, failureAlert: null, failureAlertUnavailable: true },
    ]);
    expectNoSend();
  });
  it("returns an unrecorded alert without claiming, sending or pretending it was accepted", async () => {
    const row = failingCampaign();
    crm("getAllCampaigns").mockResolvedValue([row]);
    expect(await caller().campaigns.list()).toEqual([
      { ...row, failureAlert: null, failureAlertUnavailable: false },
    ]);
    expectNoSend();
  });
});
