import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { createHmac } from "node:crypto";
import { COOKIE_NAME } from "../shared/const";
import { router } from "./_core/trpc";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";
import type { TrpcContext } from "./_core/context";

const state = vi.hoisted(() => ({
  db: null as any,
  fixture: null as any,
  raw: vi.fn(),
  email: vi.fn(),
  upload: vi.fn(),
  notify: vi.fn(),
}));
// Only persistence and delivery boundaries are faked. Router, global policy,
// content guard, community persistence, Momentum and reply dispatcher are real.
// This inert fixture signing secret is never installed in process.env or config.
vi.mock("./_core/env", () => ({ ENV: { appId: "community-offline-test", cookieSecret: "synthetic-community-test-only-signing-secret-12345", oAuthServerUrl: "https://auth.invalid", isProduction: true } }));
vi.mock("./db", () => ({
  getDb: async () => state.db,
  getRawDbPool: async () => ({ execute: state.raw }),
  getUserById: async (id: number) => state.fixture.tables.users.find((u: any) => u.id === id),
  getUpcomingAgentEvents: async () => [],
  createInAppNotification: state.notify,
}));
vi.mock("./email", () => ({ sendDirectEmail: state.email }));
vi.mock("./storage", () => ({ storagePut: state.upload }));

import { communityRouter } from "./community-router";
const routes = router({ community: communityRouter });
const BOT = 7001, HUMAN = 8001, AGENT = 8002;
const date = new Date("2026-12-22T12:00:00Z");
const account = (id = BOT, changes: Record<string, any> = {}) => ({
  id, openId: `agent_offline_${id}`, name: id === BOT ? "Stored Grok author" : "Human author",
  email: id === BOT ? READ_ONLY_PORTAL_EMAIL : `${id}@example.test`, role: "super_admin",
  isActive: true, portalStatus: "active", suspensionReason: null,
  createdAt: date, updatedAt: date, lastSignedIn: date, ...changes,
});
function signedSession(openId: string, claims: Record<string, any> = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ appId: "community-offline-test", name: "Fixture", openId, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, ...claims })).toString("base64url");
  const signature = createHmac("sha256", "synthetic-community-test-only-signing-secret-12345").update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}
function caller(changes: Record<string, any> = {}, id = BOT, claims: Record<string, any> = {}, cookie?: string) {
  const user = account(id, changes);
  return routes.createCaller({
    user, req: { headers: { cookie: cookie ?? `${COOKIE_NAME}=${signedSession(user.openId, claims)}` } }, res: {},
  } as unknown as TrpcContext).community;
}
const content = (changes: Record<string, any> = {}) => ({
  category: "news_announcements" as const, title: "Ordinary content", bodyHtml: "<p>Published normally.</p>", ...changes,
});
const storedPost = (changes: Record<string, any> = {}) => ({
  id: 55, authorId: BOT, authorName: "Stored Grok author", category: "news_announcements",
  title: "Original", bodyHtml: "<p>Original</p>", imageUrls: null, attachmentUrls: null,
  isPinned: false, isHidden: false, isDraft: false, requiresConfirmation: false,
  expiresAt: null, viewCount: 0, createdAt: date, updatedAt: date, ...changes,
});

/** Evaluate real Drizzle predicates, never canned authorization results. Locks
 * are available only inside a transaction; external writes wait until commit. */
function memoryDb() {
  const tables: Record<string, any[]> = {
    users: [account(), account(HUMAN), account(AGENT, { role: "agent" })],
    agent_record_merges: [], community_posts: [storedPost()],
    community_post_views: [], community_comments: [], community_reactions: [],
    community_confirmations: [], agent_crm_profiles: [], business_staff_memberships: [],
  };
  const writes: any[] = [], reads: any[] = [], locks: string[] = [], conditions: any[] = [];
  let active = false;
  const pending: Array<() => void> = [];
  const hooks = { transaction: null as null | (() => void), postLock: null as null | (() => void), update: null as null | (() => void) };
  const column = (v: any) => !!v?.table && typeof v.name === "string";
  const value = (v: any, table: string, row: any): any => {
    if (column(v)) return getTableName(v.table) === table ? row[v.name] : undefined;
    if (Array.isArray(v)) return v.map(x => value(x, table, row));
    if (v && "encoder" in v) return v.value;
    return v;
  };
  function matches(predicate: any, table: string, row: any): boolean {
    if (!predicate) return true;
    const chunks = predicate.queryChunks ?? [];
    const at = chunks.findIndex(column);
    if (at !== -1) {
      const op = chunks[at + 1]?.value?.join("").trim();
      const a = value(chunks[at], table, row), b = value(chunks[at + 2], table, row);
      if (op === "=") return a === b;
      if (op === "<>") return a !== b;
      if (op === "in") return b.includes(a);
      if (op === "is null") return a == null;
      if (op === "is not null") return a != null;
      if (op === ">") return a > b;
      if (op === ">=") return a >= b;
      if (op === "<=") return a <= b;
      if (op === "<") return a < b;
      throw new Error(`Unsupported offline SQL operator: ${op}`);
    }
    const nested = chunks.filter((v: any) => v?.queryChunks);
    const text = chunks.filter((v: any) => v?.value).flatMap((v: any) => v.value).join("");
    if (text.includes("not ")) return !matches(nested[0], table, row);
    if (text.includes(" or ")) return nested.some((v: any) => matches(v, table, row));
    if (nested.length) return nested.every((v: any) => matches(v, table, row));
    throw new Error("Unsupported offline predicate");
  }
  const db: any = {
    select(projection?: any) {
      let table = "", condition: any, limit = Infinity, offset = 0, group: any;
      const q: any = {
        from(t: any) { table = getTableName(t); reads.push(table); return q; },
        where(p: any) { condition = p; return q; },
        limit(n: number) { limit = n; return q; }, offset(n: number) { offset = n; return q; },
        orderBy() { return q; }, groupBy(c: any) { group = c; return q; },
        for(mode: string) {
          if (!active || mode !== "update") throw new Error("Lock escaped transaction");
          if (table === "community_posts") hooks.postLock?.();
          locks.push(table); return q;
        },
        then(resolve: any, reject: any) {
          return Promise.resolve().then(() => {
            const rows = (tables[table] ?? []).filter(row => matches(condition, table, row)).slice(offset, offset + limit);
            if (!projection) return rows.map(row => ({ ...row }));
            const count = Object.values(projection).some((v: any) => v?.queryChunks);
            if (count && !group) return [Object.fromEntries(Object.keys(projection).map(key => [key, rows.length]))];
            return rows.map(row => Object.fromEntries(Object.entries(projection).map(([key, v]) => [key, column(v) ? value(v, table, row) : 1])));
          }).then(resolve, reject);
        },
      };
      return q;
    },
    insert(t: any) {
      const table = getTableName(t);
      return { async values(data: any) {
        const rows = tables[table] ??= [];
        const id = Math.max(0, ...rows.map(row => row.id ?? 0)) + 1;
        const defaults = table === "community_posts" ? { isPinned: false, isHidden: false, isDraft: false, requiresConfirmation: false, expiresAt: null, viewCount: 0, createdAt: date, updatedAt: date } : {};
        rows.push({ ...defaults, id, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) });
        writes.push({ table, operation: "insert", data, active });
        return [{ insertId: id, affectedRows: 1 }];
      } };
    },
    update(t: any) {
      const table = getTableName(t);
      return { set(data: any) { return { async where(condition: any) {
        hooks.update?.(); conditions.push(condition);
        const rows = (tables[table] ?? []).filter(row => matches(condition, table, row));
        rows.forEach(row => {
          const values = { ...data };
          if (data.viewCount?.queryChunks) values.viewCount = row.viewCount + 1;
          Object.assign(row, values);
        });
        writes.push({ table, operation: "update", data, affectedRows: rows.length, active });
        return [{ affectedRows: rows.length }];
      } }; } };
    },
    delete(t: any) { return { async where(p: any) {
      const table = getTableName(t);
      tables[table] = tables[table].filter(row => !matches(p, table, row));
      writes.push({ table, operation: "delete" });
    } }; },
    async transaction(fn: any) {
      hooks.transaction?.();
      const before = structuredClone(tables), length = writes.length;
      if (active) throw new Error("Unexpected nested transaction");
      active = true;
      try { return await fn(db); }
      catch (error) { Object.assign(tables, before); writes.splice(length); throw error; }
      finally { active = false; pending.splice(0).forEach(fn => fn()); }
    },
  };
  const fixture = { db, tables, writes, reads, locks, conditions, hooks,
    externalUpdate(fn: () => void) { if (active) pending.push(fn); else fn(); },
  };
  state.fixture = fixture; state.db = db;
  return fixture;
}
function noProviderEffects() {
  expect(state.email).not.toHaveBeenCalled();
  expect(state.upload).not.toHaveBeenCalled();
  expect(state.notify).not.toHaveBeenCalled();
}
beforeEach(() => {
  vi.clearAllMocks(); memoryDb();
  state.email.mockResolvedValue({ success: true });
  state.upload.mockImplementation(() => { throw new Error("Offline upload forbidden"); });
  state.raw.mockImplementation(async (sql: string, params: any[] = []) => {
    if (sql === "SELECT sourceUserId, primaryUserId FROM agent_record_merges") return [state.fixture.tables.agent_record_merges];
    if (sql === "SELECT role, isActive, portalStatus FROM users WHERE id = ? LIMIT 1") return [state.fixture.tables.users.filter((u: any) => u.id === params[0])];
    if (sql === "SELECT * FROM momentum_rules WHERE ruleKey = ? LIMIT 1") return [[{ enabled: 1, points: 5, weeklyCap: 0, minimumTextLength: 0 }]];
    if (sql.includes("INSERT IGNORE INTO momentum_ledger")) return [{ affectedRows: 1 }];
    if (sql.includes("UPDATE momentum_ledger")) return [{ affectedRows: 1 }];
    if (/^SELECT/.test(sql)) return [[]];
    throw new Error(`Unexpected offline raw SQL: ${sql}`);
  });
});

describe("Grok community content exception (real router and persistence)", () => {
  const categories = ["business_update", "supplier_news_deals", "news_announcements", "agent_win", "jlt_stay_story", "events", "training_webinars", "mindset", "first_class_lounge"];
  it.each(categories)("creates an ordinary published %s post using fresh stored identity", async category => {
    const result = await caller({ name: "Stale session name", role: "agent", email: `  ${READ_ONLY_PORTAL_EMAIL.toUpperCase()}  ` }).create(content({ category, authorId: HUMAN, authorName: "Forged name", isPinned: false, requiresConfirmation: false }) as any);
    const post = state.fixture.tables.community_posts.find((p: any) => p.id === result.postId);
    expect(post).toMatchObject({ category, authorId: BOT, authorName: "Stored Grok author", isDraft: false, isPinned: false, requiresConfirmation: false });
    expect(state.fixture.writes.map((w: any) => w.table)).toEqual(["community_posts"]);
    expect(state.raw).not.toHaveBeenCalled(); noProviderEffects();
  });
  it.each(categories)("creates an ordinary %s draft without a review queue or provider delivery", async category => {
    const { postId } = await caller().create(content({ category, isDraft: true }));
    const post = state.fixture.tables.community_posts.find((p: any) => p.id === postId);
    expect(post).toMatchObject({ category, isDraft: true, authorId: BOT, authorName: "Stored Grok author", requiresConfirmation: false });
    expect(state.fixture.writes.map((w: any) => w.table)).toEqual(["community_posts"]);
    expect(state.raw).not.toHaveBeenCalled(); noProviderEffects();
  });
  it("accepts existing HTTP(S) hosted links and can clear an optional Loom URL", async () => {
    const { postId } = await caller().create(content({ loomUrl: "https://www.loom.com/share/abc", imageUrls: ["http://example.test/image.png"], attachmentUrls: [{ name: "Hosted document", url: "https://example.test/document.pdf", key: "existing-object" }] }));
    expect(state.fixture.tables.community_posts.at(-1)).toMatchObject({ loomUrl: "https://www.loom.com/share/abc", imageUrls: '["http://example.test/image.png"]' });
    await caller().update({ postId, loomUrl: null });
    expect(state.fixture.tables.community_posts.at(-1).loomUrl).toBeNull(); noProviderEffects();
  });
  it("sanitizes active bot HTML on create and update while preserving rich editor formatting", async () => {
    const bodyHtml = '<h2>Heading</h2><p><strong>Bold</strong> <em>Italic</em> <u>Underline</u></p><ul><li>List</li></ul><blockquote>Quote</blockquote><script>alert(1)</script><p onclick="alert(1)">Safe text</p><img src="https://example.test/image.png" onerror="alert(1)"><a href="javascript:alert(1)">Unsafe link</a><a href="https://example.test/read" target="_blank">Hosted link</a><iframe src="https://evil.example.test"></iframe><svg onload="alert(1)"></svg>';
    const { postId } = await caller().create(content({ bodyHtml }));
    const post = state.fixture.tables.community_posts.find((p: any) => p.id === postId);
    expect(post.bodyHtml).toContain('<h2>Heading</h2>');
    expect(post.bodyHtml).toContain('<strong>Bold</strong>');
    expect(post.bodyHtml).toContain('<em>Italic</em>');
    expect(post.bodyHtml).toContain('<u>Underline</u>');
    expect(post.bodyHtml).toContain('<ul><li>List</li></ul>');
    expect(post.bodyHtml).toContain('href="https://example.test/read"');
    expect(post.bodyHtml).toContain('src="https://example.test/image.png"');
    expect(post.bodyHtml).toContain('rel="noopener noreferrer"');
    expect(post.bodyHtml).not.toMatch(/script|onclick|onerror|javascript|iframe|svg|alert\(1\)/i);
    await caller().update({ postId, bodyHtml: '<p onmouseover="x()">Updated</p><a href="data:text/html,active">data</a><img src="file:///tmp/private"><iframe src="https://www.loom.com/embed/abc"></iframe>' });
    expect(post.bodyHtml).toContain('<p>Updated</p>');
    expect(post.bodyHtml).not.toMatch(/onmouseover|data:|file:|iframe/i);
    noProviderEffects();
  });
  it.each(["javascript:alert(1)", "data:text/html,active", "file:///tmp/private", "//example.test/path"])("rejects unsafe bot hosted URL %s without writing", async url => {
    for (const field of [{ loomUrl: url }, { imageUrls: [url] }, { attachmentUrls: [{ name: "file", url, key: "existing" }] }]) {
      // Scoped content errors expose only a reviewed fixed validation message.
      await expect(caller().create(content(field))).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(caller().update({ postId: 55, ...field })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(state.fixture.writes).toEqual([]); noProviderEffects();
  });
  it("does not change existing human HTML or URL processing", async () => {
    const bodyHtml = '<p onclick="legacy()">Existing human content</p>';
    const { postId } = await caller({}, HUMAN).create(content({ bodyHtml, loomUrl: "file:///tmp/legacy" }));
    expect(state.fixture.tables.community_posts.at(-1)).toMatchObject({ bodyHtml, loomUrl: "file:///tmp/legacy" });
    await caller({}, HUMAN).update({ postId, bodyHtml, loomUrl: "javascript:legacy()" });
    expect(state.fixture.tables.community_posts.at(-1)).toMatchObject({ bodyHtml, loomUrl: "javascript:legacy()" });
  });
  it("creates business-update drafts and publishes them through the existing update flow", async () => {
    const { postId } = await caller().create(content({ category: "business_update", isDraft: true }));
    expect(state.fixture.tables.community_posts.at(-1)).toMatchObject({ isDraft: true, requiresConfirmation: false });
    await caller().update({ postId, title: "Published", isDraft: false, imageUrls: ["https://example.test/image.png"], attachmentUrls: [{ name: "reference", url: "https://example.test/file.pdf", key: "already-existing" }] });
    expect(state.fixture.tables.community_posts.at(-1)).toMatchObject({ isDraft: false, title: "Published", requiresConfirmation: false, imageUrls: '["https://example.test/image.png"]', attachmentUrls: '[{"name":"reference","url":"https://example.test/file.pdf","key":"already-existing"}]' });
    expect(state.fixture.locks).toEqual(["users", "agent_record_merges", "users", "agent_record_merges", "community_posts"]); noProviderEffects();
  });
  it("updates only its own content despite its stored super-admin role", async () => {
    await expect(caller().update({ postId: 55, bodyHtml: "<p>New body</p>", authorId: HUMAN } as any)).resolves.toEqual({ success: true });
    expect(state.fixture.tables.community_posts[0]).toMatchObject({ authorId: BOT, bodyHtml: "<p>New body</p>" });
    state.fixture.tables.community_posts[0].authorId = HUMAN;
    const before = structuredClone(state.fixture.tables.community_posts);
    await expect(caller().update({ postId: 55, title: "Takeover" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.tables.community_posts).toEqual(before); noProviderEffects();
  });
  it("does not create a post when updating a missing own post", async () => {
    await expect(caller().update({ postId: 999, title: "Missing" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(state.fixture.writes).toEqual([]); noProviderEffects();
  });
  it.each(["isPinned", "requiresConfirmation"])("rejects bot create %s=true without a write", async flag => {
    await expect(caller().create(content({ [flag]: true }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]); noProviderEffects();
  });
  it.each(["isPinned", "isHidden", "requiresConfirmation"])("rejects bot update %s=true without a write", async flag => {
    await expect(caller().update({ postId: 55, [flag]: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]); noProviderEffects();
  });
  it("ignores false composer admin defaults without changing staff-controlled flags", async () => {
    Object.assign(state.fixture.tables.community_posts[0], { isPinned: true, isHidden: true, requiresConfirmation: true });
    await caller().update({ postId: 55, title: "Content only", isPinned: false, isHidden: false, requiresConfirmation: false });
    expect(state.fixture.tables.community_posts[0]).toMatchObject({ title: "Content only", isPinned: true, isHidden: true, requiresConfirmation: true });
    expect(state.fixture.writes[0].data).toEqual({ title: "Content only" });
    await caller().update({ postId: 55, isPinned: false, isHidden: false, requiresConfirmation: false });
    expect(state.fixture.writes).toHaveLength(1); noProviderEffects();
  });
  it.each(["admin", "super_admin"])("allows the existing onboarding %s bot to publish and edit only its own posts", async role => {
    Object.assign(state.fixture.tables.users[0], { role, portalStatus: "onboarding", crmAccess: false });
    const api = caller({ role, portalStatus: "onboarding", crmAccess: false });
    const { postId } = await api.create(content());
    await expect(api.update({ postId, title: "Onboarding author" })).resolves.toEqual({ success: true });
    expect(state.fixture.tables.community_posts.at(-1)).toMatchObject({ id: postId, authorId: BOT, title: "Onboarding author", isPinned: false, requiresConfirmation: false });
    expect(state.fixture.tables.users[0].portalStatus).toBe("onboarding");
    await expect(api.create(content({ isPinned: true }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.update({ postId, requiresConfirmation: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    state.fixture.tables.community_posts[0].authorId = HUMAN;
    await expect(api.update({ postId: 55, title: "Other author" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    noProviderEffects();
  });
  it.each([
    ["inactive", { isActive: false }], ["paused", { portalStatus: "paused" }],
    ["suspended", { portalStatus: "suspended" }], ["cancelled", { portalStatus: "cancelled" }],
    ["unknown status", { portalStatus: "unknown" }],
    ["wrong role", { role: "owner" }], ["changed email", { email: "human@example.test" }],
    ["lookalike email", { email: `${READ_ONLY_PORTAL_EMAIL}.evil` }],
    ["changed open ID", { openId: "replacement_identity" }],
    ["merge marker", { suspensionReason: "merged_into:8001" }],
    ["normalized merge marker", { suspensionReason: "  MERGED_INTO:8001  " }],
  ])("rejects fresh %s identity for both create and update", async (_reason, changes) => {
    Object.assign(state.fixture.tables.users[0], changes);
    await expect(caller().create(content())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller().update({ postId: 55, title: "Denied" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]); noProviderEffects();
  });
  it("does not transfer merged bot authority to the primary account", async () => {
    state.fixture.tables.agent_record_merges.push({ id: 1, sourceUserId: BOT, primaryUserId: HUMAN });
    await expect(caller().create(content())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller().update({ postId: 55, title: "Denied" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]);
  });
  it("rejects missing or synthetic stored identity and unavailable storage", async () => {
    state.fixture.tables.users = state.fixture.tables.users.filter((u: any) => u.id !== BOT);
    await expect(caller().create(content())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller({ email: READ_ONLY_PORTAL_EMAIL }, -1).create(content())).rejects.toMatchObject({ code: "FORBIDDEN" });
    state.db = null;
    await expect(caller().create(content())).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(state.fixture.writes).toEqual([]);
  });
  it("fails closed if fresh merge-history storage cannot be read", async () => {
    const select = state.db.select;
    state.db.select = (...args: any[]) => {
      const q = select(...args), from = q.from;
      q.from = (table: any) => { if (getTableName(table) === "agent_record_merges") throw new Error("Offline unavailable history"); return from(table); };
      return q;
    };
    await expect(caller().create(content())).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(state.fixture.writes).toEqual([]);
  });
  it("uses fresh stored role, preserving category access after a downgrade", async () => {
    state.fixture.tables.users[0].role = "agent";
    await expect(caller().create(content())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await caller().create(content({ category: "agent_win" }));
    expect(state.fixture.tables.community_posts.at(-1)).toMatchObject({ category: "agent_win", authorId: BOT });
    expect(state.raw).not.toHaveBeenCalled(); noProviderEffects();
  });
  it("rechecks identity under lock after a stale authenticated context", async () => {
    state.fixture.hooks.transaction = () => { state.fixture.tables.users[0].isActive = false; };
    await expect(caller().update({ postId: 55, title: "Denied" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]); noProviderEffects();
  });
  it.each([
    ["missing", {}, ""], ["invalid signature", {}, `${COOKIE_NAME}=invalid.jwt.signature`],
    ["expired", { exp: 1 }, undefined], ["different open ID", { openId: "different-owner" }, undefined],
    ["impersonated", { impersonatedBy: HUMAN }, undefined],
    ["support impersonation", { supportImpersonation: {} }, undefined],
  ])("rejects %s signed session for both bot mutations", async (_reason, claims, cookie) => {
    await expect(caller({}, BOT, claims as Record<string, any>, cookie as string | undefined).create(content())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller({}, BOT, claims as Record<string, any>, cookie as string | undefined).update({ postId: 55, title: "Denied" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]); noProviderEffects();
  });
  it.each(["impersonatedBy", "supportImpersonation"])("rejects context %s metadata even with a valid own-session cookie", async flag => {
    await expect(caller({ [flag]: HUMAN }).create(content())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller({ [flag]: HUMAN }).update({ postId: 55, title: "Denied" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]); noProviderEffects();
  });
  it.each([false, true])("rejects a genuinely verified impersonation session (support=%s)", async support => {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      purpose: "portal_session", iss: "jlt-portal-session", aud: "community-offline-test", mfaVersion: 0, mfaVerified: false,
      impersonatedBy: HUMAN, impersonatorMfaVersion: 0,
      ...(support ? { sessionId: "A".repeat(43), supportImpersonation: {
        mode: "staff_support_v1", requestId: "00000000-0000-4000-8000-000000000001", parentSessionId: "B".repeat(43),
        parentMfaVerified: true, parentMfaVerifiedAt: now - 10, parentExpiresAt: now + 3600,
      } } : {}),
    };
    const { sdk } = await import("./_core/sdk");
    const verified = await sdk.verifySession(signedSession(account().openId, claims));
    expect(verified).toMatchObject({ impersonatedBy: HUMAN });
    if (support) expect(verified?.supportImpersonation?.mode).toBe("staff_support_v1");
    await expect(caller({}, BOT, claims).create(content())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller({}, BOT, claims).update({ postId: 55, title: "Denied" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]); noProviderEffects();
  });
  it("rejects a create after role or activity changes before the identity lock", async () => {
    state.fixture.hooks.transaction = () => { state.fixture.tables.users[0].role = "agent"; };
    await expect(caller().create(content())).rejects.toMatchObject({ code: "FORBIDDEN" });
    state.fixture.hooks.transaction = () => { state.fixture.tables.users[0].isActive = false; };
    await expect(caller().create(content({ category: "agent_win" }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]); noProviderEffects();
  });
  it("locks fresh identity through bot creation and inserts the fresh server author", async () => {
    state.fixture.hooks.transaction = () => { state.fixture.tables.users[0].name = "Freshly renamed author"; };
    const { postId } = await caller({ name: "Stale name" }).create(content());
    expect(state.fixture.locks).toEqual(["users", "agent_record_merges"]);
    expect(state.fixture.writes[0]).toMatchObject({ active: true, table: "community_posts", data: { authorId: BOT, authorName: "Freshly renamed author" } });
    expect(state.fixture.tables.community_posts.at(-1).id).toBe(postId); noProviderEffects();
  });
  it("rejects an ownership transfer that wins before the locked post read", async () => {
    state.fixture.hooks.postLock = () => { state.fixture.tables.community_posts[0].authorId = HUMAN; };
    await expect(caller().update({ postId: 55, title: "Denied" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]);
  });
  it("holds the row lock through update and never overwrites concurrent staff flags", async () => {
    state.fixture.hooks.update = () => state.fixture.externalUpdate(() => Object.assign(state.fixture.tables.community_posts[0], { authorId: HUMAN, isPinned: true, requiresConfirmation: true }));
    await caller().update({ postId: 55, title: "Bot content", isPinned: false, requiresConfirmation: false });
    expect(state.fixture.writes[0]).toMatchObject({ active: true, affectedRows: 1, data: { title: "Bot content" } });
    expect(state.fixture.tables.community_posts[0]).toMatchObject({ authorId: HUMAN, title: "Bot content", isPinned: true, requiresConfirmation: true });
  });
  it("also applies an atomic author predicate at the write boundary", async () => {
    state.fixture.hooks.update = () => { state.fixture.tables.community_posts[0].authorId = HUMAN; };
    await caller().update({ postId: 55, title: "Must not change" });
    expect(state.fixture.writes[0].affectedRows).toBe(0);
    expect(state.fixture.tables.community_posts[0].title).toBe("Original");
  });
  it("keeps bot reads effect-free after the content exception", async () => {
    const before = structuredClone(state.fixture.tables);
    const bot = caller();
    await bot.get({ postId: 55 }); await bot.list({}); await bot.listComments({ postId: 55 });
    await bot.confirmationStatus({ postId: 55 }); await bot.unconfirmedUpdates();
    expect(state.fixture.writes).toEqual([]); expect(state.fixture.tables).toEqual(before);
    expect(state.raw).not.toHaveBeenCalled(); noProviderEffects();
  });
  it("continues blocking every other community mutation before any effect", async () => {
    const bot = caller();
    const attempts = [
      () => bot.markViewed({ postId: 55 }), () => bot.react({ postId: 55, emoji: "heart" }),
      () => bot.addComment({ postId: 55, content: "Denied" }), () => bot.confirm({ postId: 55 }),
      () => bot.delete({ postId: 55, hide: false }), () => bot.delete({ postId: 55, hide: true }),
      () => bot.deleteComment({ commentId: 1 }), () => bot.uploadAttachment({ fileName: "x", mimeType: "text/plain", base64Data: "eA==" }),
      () => bot.sendConfirmationReminders(), () => bot.digest.getOrCreateDraft({ periodStart: date, digestType: "weekly" }),
      () => bot.digest.update({ digestId: 1, introText: "Denied" }),
      () => bot.digest.send({ digestId: 1, origin: "https://example.test" }),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.writes).toEqual([]); expect(state.raw).not.toHaveBeenCalled(); noProviderEffects();
  });
  it.each(["admin", "super_admin"])("keeps human %s create, mandatory business updates and editing other owners unchanged", async role => {
    const staff = caller({ role }, HUMAN);
    await staff.create(content({ category: "business_update", isPinned: true }));
    expect(state.fixture.tables.community_posts.at(-1)).toMatchObject({ authorId: HUMAN, isPinned: true, requiresConfirmation: true });
    await staff.update({ postId: 55, title: "Staff edit", isHidden: true, isPinned: true, requiresConfirmation: true });
    expect(state.fixture.tables.community_posts[0]).toMatchObject({ title: "Staff edit", isHidden: true, isPinned: true, requiresConfirmation: true });
    expect(state.fixture.locks).toEqual([]); noProviderEffects();
  });
  it("keeps human agent category, ownership and admin-flag rules unchanged", async () => {
    const agent = caller({ role: "agent" }, AGENT);
    await expect(agent.create(content())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(agent.create(content({ category: "agent_win", isPinned: true }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(agent.update({ postId: 55, title: "Other owner" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const { postId } = await agent.create(content({ category: "jlt_stay_story", isDraft: true }));
    await agent.update({ postId, title: "Own post" });
    await expect(agent.update({ postId, isPinned: false })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.fixture.tables.community_posts.at(-1)).toMatchObject({ authorId: AGENT, title: "Own post", isDraft: true }); noProviderEffects();
  });
  it("preserves human agent-win Momentum and support notifications on immediate publication only", async () => {
    const agent = caller({ role: "agent" }, AGENT);
    await agent.create(content({ category: "agent_win", isDraft: true }));
    expect(state.email).not.toHaveBeenCalled(); expect(state.raw).not.toHaveBeenCalled();
    const { postId } = await agent.create(content({ category: "agent_win" }));
    expect(state.raw.mock.calls.some(([sql]) => sql.includes("INSERT IGNORE INTO momentum_ledger"))).toBe(true);
    expect(state.email).toHaveBeenCalledOnce();
    expect(state.email.mock.calls[0][0]).toMatchObject({ toEmail: "support@thejltgroup.co.uk" });
    expect(state.fixture.tables.community_posts.at(-1)).toMatchObject({ id: postId, authorId: AGENT, isDraft: false });
  });
  it("preserves human get view tracking, replies, Momentum and staff moderation", async () => {
    const agent = caller({ role: "agent" }, AGENT);
    await agent.get({ postId: 55 });
    expect(state.fixture.tables.community_post_views).toHaveLength(1);
    expect(state.fixture.tables.community_posts[0].viewCount).toBe(1);
    const result = await agent.addComment({ postId: 55, content: "Useful ordinary reply" });
    expect(state.fixture.tables.community_comments[0]).toMatchObject({ id: result.commentId, authorId: AGENT });
    // Dispatcher is best-effort/fire-and-forget; drain its delivery microtasks.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(state.email.mock.calls.some(([input]) => input.triggerKey === "community_reply_to_staff_post")).toBe(true);
    expect(state.raw.mock.calls.some(([sql]) => sql.includes("INSERT IGNORE INTO momentum_ledger"))).toBe(true);
    await caller({}, HUMAN).delete({ postId: 55, hide: true });
    expect(state.fixture.tables.community_posts[0].isHidden).toBe(true);
    await caller({}, HUMAN).delete({ postId: 55, hide: false });
    expect(state.fixture.tables.community_posts.some((p: any) => p.id === 55)).toBe(false);
    expect(state.raw.mock.calls.some(([sql]) => sql.includes("UPDATE momentum_ledger"))).toBe(true);
    expect(state.upload).not.toHaveBeenCalled();
  });
});
