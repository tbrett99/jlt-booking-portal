import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { SQL } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { SignJWT } from "jose";
import { users, emailCampaigns, emailSends, agentRecordMerges } from "../drizzle/schema";
import { COOKIE_NAME } from "../shared/const";

const boundary = vi.hoisted(() => ({ getDb: vi.fn(), provider: vi.fn(() => { throw new Error("Provider forbidden"); }) }));
vi.mock("./db", async original => ({ ...(await original<any>()), getDb: boundary.getDb }));
vi.mock("./_core/env", () => ({ ENV: { appId: "draft-test", cookieSecret: "synthetic-draft-only-signing-secret-123456789", oAuthServerUrl: "https://auth.invalid", isProduction: true } }));
vi.mock("resend", () => ({ Resend: class { constructor() { boundary.provider(); } } }));
vi.mock("nodemailer", () => ({ default: { createTransport: boundary.provider }, createTransport: boundary.provider }));
vi.mock("./email", async original => ({
  ...(await original<any>()), sendDirectEmail: boundary.provider,
  sendSupportEmail: boundary.provider, sendNotificationEmail: boundary.provider,
  sendPasswordResetEmail: boundary.provider, sendCredentialsEmail: boundary.provider,
}));
vi.mock("./resend-email", async original => ({
  ...(await original<any>()), sendMarketingEmail: boundary.provider,
  sendCampaignBatch: boundary.provider, enqueueCampaignRecipients: boundary.provider,
  processCampaignQueue: boundary.provider,
}));

// No service, procedure, identity, JWT verification or human helper is mocked.
import { createGrokCampaignDraft, updateGrokCampaignDraft } from "./grok-campaign-drafts";
import { crmRouter } from "./crm-router";
import { router } from "./_core/trpc";
import { sdk } from "./_core/sdk";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const tables = [users, emailCampaigns, emailSends, agentRecordMerges];
const bot = {
  id: 41, openId: "grok-owned", email: "1t0pbsh3@mail.grokbot.com", name: "Synthetic Grok",
  role: "super_admin", isActive: true, portalStatus: "active", suspensionReason: null,
};
const human = { ...bot, id: 42, openId: "human-owned", email: "human@example.test", role: "admin" };
const body = '<!DOCTYPE html>\n<html><body style="color:#123"><p>  exact &amp; custom HTML {{firstName}} </p></body></html>\n';
const input = { name: "Draft", subject: "Subject", bodyHtml: body, audienceType: "prospect" as const };
const root = router({ crm: crmRouter });
const quote = (s: string) => "`" + s.replaceAll("`", "``") + "`";
let sqlite: import("node:sqlite").DatabaseSync;
let queries: string[];
let beforeWrite: (() => void) | undefined;
let badHeader: any;
let db: ReturnType<typeof drizzle>;
let fetchGuard: ReturnType<typeof vi.fn>;

function defaults(column: any) {
  if (column.default instanceof SQL) return "CURRENT_TIMESTAMP";
  if (column.default === undefined) return "NULL";
  if (typeof column.default === "boolean") return String(Number(column.default));
  if (typeof column.default === "number") return String(column.default);
  return "'" + String(column.default).replaceAll("'", "''") + "'";
}
function localSql(sql: string) {
  // SQLite does not implement row locks. We assert their production presence,
  // stripping only that clause for local execution of the real MySQL predicates.
  sql = sql.replace(/\s+for update\s*$/i, "");
  const insert = sql.match(/^insert into `([^`]+)` \(([^)]+)\) values \((.+)\)$/i);
  if (insert) {
    const columns = insert[2].split(",").map(s => s.trim().replaceAll("`", ""));
    const config = getTableConfig(tables.find(t => getTableConfig(t).name === insert[1])!);
    const values = insert[3].split(",").map((value, i) => value.trim() === "default" ? defaults(config.columns.find(c => c.name === columns[i])) : value.trim());
    sql = `insert into ${quote(insert[1])} (${insert[2]}) values (${values.join(", ")})`;
  }
  return sql;
}
function fixture() {
  sqlite = new DatabaseSync(":memory:");
  for (const table of tables) {
    const config = getTableConfig(table);
    sqlite.exec(`CREATE TABLE ${quote(config.name)} (${config.columns.map(c => {
      const integer = /^int|tinyint|boolean/.test(c.getSQLType());
      return `${quote(c.name)} ${integer ? "INTEGER" : "TEXT"}${c.primary ? " PRIMARY KEY" : ""}${(c as any).autoIncrement ? " AUTOINCREMENT" : ""}${c.notNull && !c.primary ? " NOT NULL" : ""}${c.default !== undefined ? " DEFAULT " + defaults(c) : ""}`;
    }).join(", ")})`);
  }
  const client = {
    query: async (query: { sql: string; rowsAsArray?: boolean }, parameters: any[] = []) => {
      const text = query.sql;
      queries.push(text);
      if (/^(begin|commit|rollback)$/i.test(text.trim())) {
        sqlite.exec(text);
        return [{ affectedRows: 0 }, []];
      }
      if (/^\s*(insert|update)/i.test(text)) {
        const hook = beforeWrite; beforeWrite = undefined; hook?.();
        const result = sqlite.prepare(localSql(text)).run(...parameters);
        return [badHeader ?? { affectedRows: Number(result.changes), insertId: Number(result.lastInsertRowid) }, []];
      }
      const statement = sqlite.prepare(localSql(text));
      const records = statement.all(...parameters);
      return [query.rowsAsArray ? records.map(row => Object.values(row)) : records, []];
    },
  };
  db = drizzle(client as any);
  boundary.getDb.mockResolvedValue(db);
  seedUser(bot); seedUser(human);
}
function seedUser(user: typeof bot) {
  const keys = Object.keys(user);
  sqlite.prepare(`INSERT INTO users (${keys.map(quote).join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...Object.values(user).map(v => typeof v === "boolean" ? Number(v) : v));
}
function seedDraft(patch: Record<string, any> = {}) {
  const data = { ...input, createdById: bot.id, ...patch };
  const keys = Object.keys(data);
  const result = sqlite.prepare(`INSERT INTO email_campaigns (${keys.map(quote).join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...Object.values(data));
  return Number(result.lastInsertRowid);
}
function ledger(id: number, status = "queued") {
  sqlite.prepare("INSERT INTO email_sends (campaignId,recipientEmail,recipientType,subject,status) VALUES (?, 'synthetic@example.test', 'prospect', 'Test', ?)").run(id, status);
}
const campaign = (id: number) => sqlite.prepare("SELECT * FROM email_campaigns WHERE id = ?").get(id) as any;
async function context(user: any = bot, claims: Record<string, any> = {}) {
  const token = await new SignJWT({ appId: "draft-test", name: user?.name ?? "", openId: user?.openId ?? "none", ...claims })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("5m")
    .sign(new TextEncoder().encode("synthetic-draft-only-signing-secret-123456789"));
  return { user, req: { headers: { cookie: `${COOKIE_NAME}=${token}` } }, res: { setHeader: vi.fn() } } as any;
}
async function caller(user: any = bot, claims: Record<string, any> = {}) {
  return root.createCaller(await context(user, claims)).crm.campaigns;
}

beforeEach(() => {
  vi.clearAllMocks(); queries = []; beforeWrite = undefined; badHeader = undefined;
  fetchGuard = vi.fn(() => { throw new Error("Network forbidden"); });
  vi.stubGlobal("fetch", fetchGuard);
  fixture();
});
afterEach(() => {
  expect(boundary.provider).not.toHaveBeenCalled();
  expect(fetchGuard).not.toHaveBeenCalled();
  vi.unstubAllGlobals(); sqlite.close();
});

describe("real Grok draft service with real MySqlDialect SQL on isolated SQLite", () => {
  it("creates with server author/default draft and stores exact editor body/metadata", async () => {
    const segmentFilters = ' {"stages":["new_enquiry"],"stageLogic":"any","discoveryCallUrl":"https://booking.example.test/"} ';
    const { id } = await createGrokCampaignDraft(await context(), { ...input, segmentFilters, bodyText: "Exact text", templateId: 7 });
    expect(campaign(id)).toMatchObject({ createdById: bot.id, status: "draft", totalRecipients: 0, sentAt: null, sentById: null, sentByName: null, bodyHtml: body, segmentFilters, bodyText: "Exact text", templateId: 7 });
    expect(sqlite.prepare("SELECT count(*) n FROM email_sends").get()).toMatchObject({ n: 0 });
    expect(queries.filter(q => /FOR UPDATE/i.test(q)).length).toBeGreaterThanOrEqual(2);
    expect(queries.find(q => /INSERT INTO email_campaigns/i.test(q))).toMatch(/NOT EXISTS.*agent_record_merges/s);
    expect(queries.at(-1)).toMatch(/commit/i);
  });
  it("updates only editable fields of its own untouched draft, including exact HTML and nullable template", async () => {
    const id = seedDraft({ templateId: 9 });
    const replacement = body + "<!-- exact -->";
    await expect(updateGrokCampaignDraft(await context(), { id, bodyHtml: replacement, name: "Changed", templateId: null })).resolves.toEqual({ success: true });
    expect(campaign(id)).toMatchObject({ bodyHtml: replacement, name: "Changed", templateId: null, createdById: bot.id, status: "draft", totalRecipients: 0, sentAt: null });
    const write = queries.find(q => /UPDATE email_campaigns AS c/i.test(q))!;
    expect(write).toMatch(/NOT EXISTS.*email_sends.*EXISTS.*users.*agent_record_merges/s);
    expect(queries.filter(q => /email_campaigns c.*FOR UPDATE/s.test(q))).toHaveLength(2);
  });
  it("accepts an identical-content save and verifies eligibility even for an empty patch", async () => {
    const id = seedDraft();
    await expect(updateGrokCampaignDraft(await context(), { id, bodyHtml: body })).resolves.toEqual({ success: true });
    await expect(updateGrokCampaignDraft(await context(), { id })).resolves.toEqual({ success: true });
    ledger(id);
    await expect(updateGrokCampaignDraft(await context(), { id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each([
    { createdById: human.id }, { status: "sending" }, { status: "sent" }, { status: "failed" },
    { sentAt: "2026-12-22 01:00:00" }, { sentById: human.id }, { sentByName: "Human" },
    { totalRecipients: 1 }, { totalRecipients: null },
  ])("rejects other-owner/non-draft/delivery history %j", async patch => {
    const id = seedDraft(patch);
    await expect(updateGrokCampaignDraft(await context(), { id, bodyHtml: "changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(campaign(id).bodyHtml).toBe(body);
    expect(queries.some(q => /UPDATE email_campaigns/i.test(q))).toBe(false);
  });
  it.each(["queued", "failed", "sent", "bounced", "complained", "delivered", "opened", "clicked"])("rejects any retained ledger record including %s", async status => {
    const id = seedDraft(); ledger(id, status);
    await expect(updateGrokCampaignDraft(await context(), { id, subject: "changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(campaign(id).subject).toBe(input.subject);
  });
  it.each([
    ["isActive", 0], ["role", "agent"], ["portalStatus", "paused"],
    ["portalStatus", "suspended"], ["portalStatus", "cancelled"], ["portalStatus", "unknown"],
    ["email", "other@mail.grokbot.com"], ["email", "prefix1t0pbsh3@mail.grokbot.com"],
    ["openId", "changed-identity"], ["suspensionReason", "merged_into:42"],
  ])("fresh stored %s=%j overrides stale active super-admin context", async (key, value) => {
    const id = seedDraft();
    sqlite.prepare(`UPDATE users SET ${quote(key)} = ? WHERE id = ?`).run(value, bot.id);
    await expect(createGrokCampaignDraft(await context(), input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateGrokCampaignDraft(await context(), { id, subject: "changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(campaign(id).subject).toBe(input.subject);
    expect(sqlite.prepare("SELECT count(*) n FROM email_campaigns").get()).toMatchObject({ n: 1 });
  });
  it.each(["admin", "super_admin"])("permits the existing %s role through real router, signed session and final SQL", async role => {
    sqlite.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, bot.id);
    const api = await caller({ ...bot, role });
    const { id } = await api.create(input);
    await expect(api.update({ id, subject: "Own permitted draft" })).resolves.toEqual({ success: true });
    expect(campaign(id)).toMatchObject({ createdById: bot.id, status: "draft", subject: "Own permitted draft", bodyHtml: body });
    expect(queries.find(q => /INSERT INTO email_campaigns/i.test(q))).toMatch(/u.role IN \('admin', 'super_admin'\)/);
    expect(queries.find(q => /UPDATE email_campaigns AS c/i.test(q))).toMatch(/u.role IN \('admin', 'super_admin'\)/);
    await expect(api.send({ campaignId: id, baseUrl: "https://example.test" })).rejects.toMatchObject({ code: "FORBIDDEN", message: "This account is read-only." });
    const foreign = seedDraft({ createdById: human.id });
    await expect(api.update({ id: foreign, name: "Not mine" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    ledger(id);
    await expect(api.update({ id, name: "Already attempted" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("uses a fresh eligible admin role instead of requiring a stale super-admin context", async () => {
    sqlite.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(bot.id);
    const { id } = await createGrokCampaignDraft(await context(), input);
    await expect(updateGrokCampaignDraft(await context(), { id, subject: "Fresh role" })).resolves.toEqual({ success: true });
    expect(campaign(id).subject).toBe("Fresh role");
  });
  it.each(["admin", "super_admin"])("allows the existing onboarding %s bot to create and edit only its own untouched draft", async role => {
    sqlite.prepare("UPDATE users SET role = ?, portalStatus = 'onboarding' WHERE id = ?").run(role, bot.id);
    const api = await caller({ ...bot, name: "JLT Grok Bot", role, portalStatus: "onboarding", crmAccess: false });
    const { id } = await api.create(input);
    await expect(api.update({ id, subject: "Onboarding content author" })).resolves.toEqual({ success: true });
    expect(campaign(id)).toMatchObject({ createdById: bot.id, status: "draft", subject: "Onboarding content author", totalRecipients: 0 });
    expect(queries.find(q => /INSERT INTO email_campaigns/i.test(q))).toMatch(/u.portalStatus IN \('active', 'onboarding'\)/);
    expect(queries.find(q => /UPDATE email_campaigns AS c/i.test(q))).toMatch(/u.portalStatus IN \('active', 'onboarding'\)/);
    expect(sqlite.prepare("SELECT portalStatus FROM users WHERE id = ?").get(bot.id)).toMatchObject({ portalStatus: "onboarding" });
    const foreign = seedDraft({ createdById: human.id });
    await expect(api.update({ id: foreign, name: "Other author" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.send({ campaignId: id, baseUrl: "https://example.test" })).rejects.toMatchObject({ code: "FORBIDDEN", message: "This account is read-only." });
    ledger(id, "failed");
    await expect(api.update({ id, subject: "Attempted" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("rejects a deleted actor and merged mapping without silently transferring ownership", async () => {
    const id = seedDraft();
    sqlite.prepare("INSERT INTO agent_record_merges (sourceUserId,primaryUserId,actorId,reason,previewDigest,manifestJson) VALUES (?, ?, ?, 'synthetic', 'digest', '{}')").run(bot.id, human.id, human.id);
    await expect(updateGrokCampaignDraft(await context(), { id, name: "changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    sqlite.prepare("DELETE FROM users WHERE id = ?").run(bot.id);
    await expect(createGrokCampaignDraft(await context(), input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("normalizes only the exact identity, never names or substrings", async () => {
    sqlite.prepare("UPDATE users SET email = ? WHERE id = ?").run("  1T0PBSH3@MAIL.GROKBOT.COM  ", bot.id);
    await expect(createGrokCampaignDraft(await context({ ...bot, email: "  1T0PBSH3@MAIL.GROKBOT.COM  " }), input)).resolves.toHaveProperty("id");
    for (const email of ["another@example.test", "1t0pbsh3@mail.grokbot.com.evil", "prefix1t0pbsh3@mail.grokbot.com"]) {
      await expect(createGrokCampaignDraft(await context({ ...bot, name: "Grok", email }), input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });
  it.each([{ openId: "different" }, { impersonatedBy: human.id }, { impersonatedBy: human.id, supportImpersonation: { mode: "staff_support_v1", actorId: human.id, targetId: bot.id } }])("rejects wrong/impersonated signed authority %j", async claims => {
    await expect(createGrokCampaignDraft(await context(bot, claims), input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(boundary.getDb).not.toHaveBeenCalled();
  });
  it("rejects invalid cookie and context impersonation", async () => {
    const ctx = await context(); ctx.req.headers.cookie = `${COOKIE_NAME}=invalid`;
    await expect(createGrokCampaignDraft(ctx, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createGrokCampaignDraft(await context({ ...bot, impersonatedBy: human.id }), input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each(["{", "null", "[]", '{"stages":true}', '{"tags":[1]}', '{"hasActiveMandate":"yes"}', '{"discoveryCallUrl":"http://example.test"}', '{"provider":"resend"}', '{"status":"sent"}'])("rejects malformed/foreign metadata %s honestly", async segmentFilters => {
    await expect(createGrokCampaignDraft(await context(), { ...input, segmentFilters })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(queries.some(q => /INSERT INTO email_campaigns/i.test(q))).toBe(false);
  });
  it.each([{ createdById: human.id }, { status: "draft" }, { totalRecipients: 0 }, { provider: "resend" }])("rejects service fields outside draft editing %j", async extra => {
    await expect(createGrokCampaignDraft(await context(), { ...input, ...extra })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(updateGrokCampaignDraft(await context(), { id: seedDraft(), ...extra })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it.each(["ledger", "owner", "status", "actor", "merge"])("final guarded update detects a %s change after locking reads", async kind => {
    const id = seedDraft();
    beforeWrite = () => {
      if (kind === "ledger") ledger(id, "failed");
      if (kind === "owner") sqlite.prepare("UPDATE email_campaigns SET createdById = ? WHERE id = ?").run(human.id, id);
      if (kind === "status") sqlite.prepare("UPDATE email_campaigns SET status = 'sending' WHERE id = ?").run(id);
      if (kind === "actor") sqlite.prepare("UPDATE users SET role = 'agent' WHERE id = ?").run(bot.id);
      if (kind === "merge") sqlite.prepare("INSERT INTO agent_record_merges (sourceUserId,primaryUserId,actorId,reason,previewDigest,manifestJson) VALUES (?, ?, ?, 'synthetic', 'digest', '{}')").run(bot.id, human.id, human.id);
    };
    await expect(updateGrokCampaignDraft(await context(), { id, bodyHtml: "changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(campaign(id).bodyHtml).toBe(body);
    expect(queries.at(-1)).toMatch(/rollback/i);
  });
  it("guards create against identity changes between locked read and write", async () => {
    beforeWrite = () => sqlite.prepare("UPDATE users SET isActive = 0 WHERE id = ?").run(bot.id);
    await expect(createGrokCampaignDraft(await context(), input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(sqlite.prepare("SELECT count(*) n FROM email_campaigns").get()).toMatchObject({ n: 0 });
  });
  it.each([{}, { affectedRows: 0, insertId: 99 }, { affectedRows: 1, insertId: 0 }])("does not report success for malformed/failed insert headers %j", async header => {
    badHeader = header;
    await expect(createGrokCampaignDraft(await context(), input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(sqlite.prepare("SELECT count(*) n FROM email_campaigns").get()).toMatchObject({ n: 0 });
  });
  it.each([{}, { affectedRows: 0 }, { affectedRows: 2 }])("rolls back when guarded update result is not one affected row %j", async header => {
    const id = seedDraft(); badHeader = header;
    await expect(updateGrokCampaignDraft(await context(), { id, subject: "changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(campaign(id).subject).toBe(input.subject);
    expect(queries.at(-1)).toMatch(/rollback/i);
  });
  it("fails honestly for unavailable database or required merge schema and missing campaign", async () => {
    boundary.getDb.mockResolvedValueOnce(null);
    await expect(createGrokCampaignDraft(await context(), input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    await expect(updateGrokCampaignDraft(await context(), { id: 999, name: "changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    sqlite.exec("DROP TABLE agent_record_merges");
    await expect(createGrokCampaignDraft(await context(), input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});

describe("actual existing crm.campaigns router and human persistence helpers", () => {
  it("creates and updates exact bot-owned draft through existing UI fields", async () => {
    const api = await caller();
    const { id } = await api.create({ ...input, stages: [], stageLogic: "any", membershipTiers: [], trainingStages: [], agentTags: [], agentStatus: [], hasActiveMandate: null, discoveryCallUrl: "" } as any);
    await expect(api.update({ id, bodyHtml: body + "<!--router-->" })).resolves.toEqual({ success: true });
    expect(campaign(id)).toMatchObject({ bodyHtml: body + "<!--router-->", createdById: bot.id, status: "draft" });
  });
  it.each([{ status: "sending" }, { createdById: human.id }, { sentById: human.id }, { totalRecipients: 1 }, { provider: "resend" }, { resendMessageId: "synthetic" }])("rejects raw bot escalation fields rather than silently stripping %j", async extra => {
    const api = await caller();
    await expect(api.create({ ...input, ...extra } as any)).rejects.toBeInstanceOf(Error);
    const id = seedDraft();
    await expect(api.update({ id, subject: "changed", ...extra } as any)).rejects.toBeInstanceOf(Error);
    expect(campaign(id).subject).toBe(input.subject);
    expect(queries.some(q => /UPDATE email_campaigns/i.test(q))).toBe(false);
  });
  it("router rejects stale stored authority and other-owned/failed/attempted drafts", async () => {
    const api = await caller();
    const id = seedDraft({ createdById: human.id });
    await expect(api.update({ id, name: "changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const failed = seedDraft({ status: "failed" });
    await expect(api.update({ id: failed, name: "changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const attempted = seedDraft(); ledger(attempted, "failed");
    await expect(api.update({ id: attempted, name: "changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    sqlite.prepare("UPDATE users SET role = 'agent' WHERE id = ?").run(bot.id);
    await expect(api.create(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("router fails honestly for malformed metadata, unavailable database and impersonated authority", async () => {
    const api = await caller();
    await expect(api.create({ ...input, segmentFilters: "{" })).rejects.toBeInstanceOf(Error);
    boundary.getDb.mockResolvedValueOnce(null);
    await expect(api.create(input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    const impersonated = await caller(bot, { impersonatedBy: human.id });
    await expect(impersonated.create(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(sqlite.prepare("SELECT count(*) n FROM email_campaigns").get()).toMatchObject({ n: 0 });
  });
  it("preserves bot send and resend mutation prohibitions", async () => {
    const api = await caller();
    await expect(api.send({ campaignId: 1, baseUrl: "https://example.test" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.resendUnopenedAll({ campaignId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(boundary.getDb).not.toHaveBeenCalled();
  });
  it("human create/update remain unchanged: old parser strips unknown fields, author is context, no bot locks/session check", async () => {
    const api = await caller(human);
    const verify = vi.spyOn(sdk, "verifySession");
    const { id } = await api.create({ ...input, createdById: 999, status: "sent", segmentFilters: "legacy unchecked metadata" } as any);
    expect(campaign(id)).toMatchObject({ createdById: human.id, status: "draft", bodyHtml: body, segmentFilters: "legacy unchecked metadata" });
    sqlite.prepare("UPDATE email_campaigns SET status = 'sent', createdById = ? WHERE id = ?").run(bot.id, id); ledger(id);
    await expect(api.update({ id, bodyHtml: "Human unchanged update behavior", status: "draft", provider: "ignored" } as any)).resolves.toEqual({ success: true });
    expect(campaign(id)).toMatchObject({ bodyHtml: "Human unchanged update behavior", status: "sent", createdById: bot.id });
    expect(queries.some(q => /FOR UPDATE/i.test(q))).toBe(false);
    expect(verify).not.toHaveBeenCalled(); verify.mockRestore();
  });
});
