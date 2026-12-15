import { randomUUID } from "node:crypto";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getRawDbPool } from "./db";
import { getCampaignDeliverySummaries } from "./crm-db";
import { sendDirectEmail, type EmailSendResult } from "./email";
import { isReadOnlyPortalAccount } from "./read-only-identity";

const PREFIX = "campaign-failure-alert-v1:";
const TARGET = "max@thejltgroup.co.uk";
const LINK = "/crm/email-marketing";
const LEASE_MS = 10 * 60 * 1000;
const BATCH_SIZE = 200;

export type CampaignFailureAlertView = {
  inAppCreated: boolean;
  emailState: "pending" | "accepted" | "failed" | "uncertain";
  emailError?: string;
  acceptedAt: string | null;
};

type Snapshot = {
  total: number; queued: number; accepted: number; delivered: number;
  opened: number; clicked: number; failed: number; bounced: number;
  complained: number; issues: number;
  failureReasons: Array<{ reason: string; count: number }>;
};
type AlertState = CampaignFailureAlertView & {
  schemaVersion: 1;
  campaignId: number;
  subject: string;
  counts: Snapshot;
  notificationId: number | null;
  recipientUserId: number | null;
  attempts: 0 | 1;
  requestKey: string;
  owner: string | null;
  leaseUntilMs: number | null;
  providerMessageId: string | null;
};
type Stored = { version: number; state: AlertState };

const READ_SQL = "SELECT datasetId,mode,ownerUserId,stateVersion,state FROM management_hq_datasets WHERE datasetId = ?";
const INSERT_SQL = "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt) VALUES (?, 'live', 0, 1, ?, UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE datasetId = datasetId";
const UPDATE_SQL = "UPDATE management_hq_datasets SET stateVersion = ?, state = ?, updatedAt = UTC_TIMESTAMP(3) WHERE datasetId = ? AND mode = 'live' AND ownerUserId = 0 AND stateVersion = ?";
const NOW_SQL = "SELECT ROUND(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000) AS nowMs";
// No recipient fields or campaign HTML are selected. Unseen incidents take precedence
// over previously alerted campaigns, so the bounded scan does not starve older incidents.
const SCAN_SQL = `SELECT s.campaignId, MAX(s.createdAt) AS lastFailureAt
FROM email_sends s LEFT JOIN management_hq_datasets d ON d.datasetId = CONCAT('${PREFIX}', s.campaignId)
WHERE s.campaignId IS NOT NULL AND s.status IN ('failed','bounced','complained')
AND s.createdAt >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)
GROUP BY s.campaignId, d.datasetId
ORDER BY CASE WHEN d.datasetId IS NULL THEN 0 ELSE 1 END, lastFailureAt DESC, s.campaignId DESC LIMIT ${BATCH_SIZE}`;
// Recover abandoned sends even if the campaign has aged out of the recent window.
const RECOVER_SQL = `SELECT datasetId FROM management_hq_datasets WHERE datasetId LIKE '${PREFIX}%'
AND mode = 'live' AND ownerUserId = 0 AND JSON_UNQUOTE(JSON_EXTRACT(state, '$.emailState')) = 'pending'
AND JSON_EXTRACT(state, '$.attempts') = 1 ORDER BY updatedAt LIMIT ${BATCH_SIZE}`;

function validId(id: unknown): id is number {
  return Number.isSafeInteger(id) && Number(id) > 0;
}
function key(id: number) { return `${PREFIX}${id}`; }
function requestKey(id: number) { return `campaign-failure-alert-v1/${id}`; }
function cleanText(value: unknown, max = 500): string {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);
}
function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
// Provider failure strings can contain recipient addresses, request bodies or URLs.
// Persist/render aggregate categories only, never raw per-recipient provider text.
function reasonCategory(value: unknown): string {
  const text = String(value ?? "");
  if (/campaign not found/i.test(text)) return "Portal campaign lookup failed before sending";
  if (/accepted by provider.*persist|persist.*accepted by provider|accepted.*persistence/i.test(text)) return "Email accepted by provider but Portal recording failed; manual review required, do not resend";
  if (/personali[sz](?:ation|ing|e|ed)|template (?:render|compil)|render(?:ing)? (?:the )?(?:campaign|email|template)/i.test(text)) return "Portal email personalization/rendering failed before sending";
  if (/paused/i.test(text)) return "Notifications are currently paused";
  if (/not configured|missing.*(api|key)|api.?key|unauthori[sz]ed|authentication/i.test(text)) return "Email provider configuration or authentication failure";
  if (/domain|sender|verif/i.test(text)) return "Email sender/domain verification failure";
  if (/rate.?limit|too many requests/i.test(text)) return "Email provider rate limit";
  if (!text.trim() || /timeout|timed out|socket|network|fetch failed|ECONN|abort|message ID|Email provider request failed|internal.server|service.unavailable|bad.gateway|gateway|\b50[0234]\b/i.test(text)) return "Email provider outcome is uncertain; manual review required";
  if (/bounc/i.test(text)) return "Delivery bounced";
  if (/complain|spam/i.test(text)) return "Delivery complaint";
  return "Email provider rejected or failed the request; review Portal/provider logs";
}
function snapshot(input: Snapshot): Snapshot {
  const output = {} as Snapshot;
  for (const name of ["total", "queued", "accepted", "delivered", "opened", "clicked", "failed", "bounced", "complained", "issues"] as const) {
    const n = input[name];
    if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid campaign delivery summary");
    output[name] = n;
  }
  const reasons = new Map<string, number>();
  for (const entry of (input.failureReasons ?? []).slice(0, 50)) {
    if (!Number.isSafeInteger(entry.count) || entry.count < 0) throw new Error("Invalid campaign failure count");
    const reason = reasonCategory(entry.reason);
    reasons.set(reason, (reasons.get(reason) ?? 0) + entry.count);
  }
  output.failureReasons = Array.from(reasons, ([reason, count]) => ({ reason, count }));
  return output;
}
function parse(row: RowDataPacket, id: number): Stored {
  const s = typeof row.state === "string" ? JSON.parse(row.state) : row.state;
  if (row.datasetId !== key(id) || row.mode !== "live" || Number(row.ownerUserId) !== 0 ||
      !Number.isSafeInteger(row.stateVersion) || row.stateVersion < 1 ||
      !s || s.schemaVersion !== 1 || s.campaignId !== id || s.requestKey !== requestKey(id) ||
      !["pending", "accepted", "failed", "uncertain"].includes(s.emailState) ||
      typeof s.inAppCreated !== "boolean" || typeof s.subject !== "string" || s.subject.length > 500 ||
      ![0, 1].includes(s.attempts) ||
      !(s.notificationId === null || validId(s.notificationId)) ||
      !(s.recipientUserId === null || validId(s.recipientUserId)) ||
      s.inAppCreated !== (s.notificationId !== null) ||
      !(s.owner === null || typeof s.owner === "string") ||
      !(s.leaseUntilMs === null || Number.isSafeInteger(s.leaseUntilMs)) ||
      !(s.emailError === undefined || typeof s.emailError === "string") ||
      !(s.providerMessageId === null || typeof s.providerMessageId === "string") ||
      !(s.acceptedAt === null || (typeof s.acceptedAt === "string" && Number.isFinite(Date.parse(s.acceptedAt)))) ||
      (s.attempts === 1 && (!s.owner || !s.leaseUntilMs)) ||
      (s.emailState === "accepted" && (!s.providerMessageId || !s.acceptedAt || s.attempts !== 1))) {
    throw new Error("Invalid persisted campaign failure alert state");
  }
  snapshot(s.counts); // Validate, but do not rewrite an immutable first-observation snapshot.
  return { version: row.stateVersion, state: s as AlertState };
}
async function now(c: PoolConnection) {
  const [rows] = await c.execute<RowDataPacket[]>(NOW_SQL);
  const n = Number(rows[0]?.nowMs);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error("Campaign alert database clock unavailable");
  return n;
}
async function load(c: PoolConnection, id: number): Promise<Stored> {
  const [rows] = await c.execute<RowDataPacket[]>(READ_SQL + " FOR UPDATE", [key(id)]);
  if (rows.length !== 1) throw new Error("Campaign alert state unavailable");
  return parse(rows[0], id);
}
async function save(c: PoolConnection, stored: Stored) {
  const [result] = await c.execute<ResultSetHeader>(UPDATE_SQL,
    [stored.version + 1, JSON.stringify(stored.state), key(stored.state.campaignId), stored.version]);
  if (result.affectedRows !== 1) throw new Error("Campaign alert compare-and-swap failed");
  stored.version += 1;
}
async function transaction<T>(pool: Pool, operation: (c: PoolConnection) => Promise<T>): Promise<T> {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const result = await operation(c);
    await c.commit();
    return result;
  } catch (error) {
    // A commit whose result is unknown must fail closed: no email launches.
    try { await c.rollback(); } catch { /* retain the original storage failure */ }
    throw error;
  } finally { c.release(); }
}
function eligibleTarget(rows: RowDataPacket[]) {
  if (rows.length !== 1) return null;
  const u = rows[0];
  if (!validId(u.id) || typeof u.email !== "string" || u.email.trim().toLowerCase() !== TARGET ||
      u.role !== "super_admin" || !(u.isActive === true || u.isActive === 1) || isReadOnlyPortalAccount({ email: u.email }) ||
      /(?:^|[^a-z])(bot|system|service|automation|automated)(?:$|[^a-z])/i.test([u.openId, u.loginMethod, u.name].join(" "))) return null;
  return u;
}
function bellMessage(s: AlertState) {
  const email = s.emailState === "accepted" ? "Alert email accepted by provider (not confirmed delivered)." :
    s.emailState === "pending" ? "Alert email pending; acceptance and delivery are not confirmed." :
    `Alert email ${s.emailState}: ${s.emailError ?? "manual review required"}. Portal warning remains active.`;
  return `Urgent: campaign #${s.campaignId} \u201c${s.subject}\u201d has delivery issues. Current snapshot: ${s.counts.failed} failed, ${s.counts.bounced} bounced, ${s.counts.complained} complained; ${s.counts.queued} queued, ${s.counts.accepted} provider-accepted. Counts may still change. ${email} No automatic campaign retry.`;
}
function initial(id: number, subject: string, counts: Snapshot): AlertState {
  return { schemaVersion: 1, campaignId: id, subject: cleanText(subject), counts: snapshot(counts),
    inAppCreated: false, notificationId: null, recipientUserId: null, emailState: "pending",
    acceptedAt: null, attempts: 0, requestKey: requestKey(id), owner: null, leaseUntilMs: null, providerMessageId: null };
}
async function claim(pool: Pool, id: number, seed?: AlertState): Promise<AlertState | null> {
  return transaction(pool, async c => {
    // Unique PK + no-op upsert serializes first creation before SELECT FOR UPDATE.
    // Bell insertion and state mutation commit together, including concurrent workers.
    if (seed) await c.execute(INSERT_SQL, [key(id), JSON.stringify(seed)]);
    const stored = await load(c, id);
    const s = stored.state;
    const time = await now(c);
    if (s.attempts === 1) {
      if (s.emailState === "pending" && time >= s.leaseUntilMs!) {
        s.emailState = "uncertain";
        s.emailError = "Alert email send lease expired; no automatic resend. Manual review required";
        await updateBell(c, s);
        await save(c, stored);
      }
      return null; // Never replay an attempted request, even outside provider idempotency retention.
    }
    const [settings] = await c.execute<RowDataPacket[]>("SELECT value FROM system_settings WHERE `key` = ? FOR UPDATE", ["notifications_paused"]);
    const paused = settings[0]?.value === "true";
    const [users] = await c.execute<RowDataPacket[]>("SELECT id,email,name,role,isActive,openId,loginMethod FROM users WHERE LOWER(TRIM(email)) = ? ORDER BY id FOR UPDATE", [TARGET]);
    const target = eligibleTarget(users);
    if (paused || !target) {
      s.emailState = "failed";
      s.emailError = paused ? "Notifications are currently paused; alert not sent" : "Exact active human super admin target unavailable; no fallback recipient";
      await save(c, stored);
      return null;
    }
    s.recipientUserId = target.id;
    s.emailState = "pending";
    delete s.emailError;
    s.attempts = 1;
    s.owner = randomUUID();
    s.leaseUntilMs = time + LEASE_MS;
    if (!s.inAppCreated) {
      const [notification] = await c.execute<ResultSetHeader>("INSERT INTO in_app_notifications (userId,message,linkUrl,isRead,isUrgent) VALUES (?, ?, ?, false, true)", [target.id, bellMessage(s), LINK]);
      if (!validId(notification.insertId)) throw new Error("Campaign alert notification insert failed");
      s.notificationId = notification.insertId;
      s.inAppCreated = true;
    }
    await save(c, stored);
    return s;
  });
}
async function updateBell(c: PoolConnection, s: AlertState) {
  if (s.inAppCreated) await c.execute("UPDATE in_app_notifications SET message = ? WHERE id = ? AND userId = ?", [bellMessage(s), s.notificationId, s.recipientUserId]);
}
function emailPayload(s: AlertState) {
  const n = s.counts;
  return {
    toEmail: TARGET, toName: "Max", auditUserId: s.recipientUserId!,
    // Deliberately no userId: that path can select a CRM correspondence alias.
    triggerKey: "campaign_failure_alert", idempotencyKey: s.requestKey,
    subject: `Urgent: campaign #${s.campaignId} delivery failure`,
    html: `<h2>Campaign delivery issue</h2><p>Campaign #${s.campaignId}: ${escapeHtml(s.subject)}</p>
<p>Current first-observation snapshot (may still be in progress; these are not final counts):</p>
<ul><li>${n.total} total; ${n.queued} queued; ${n.accepted} provider-accepted</li>
<li>${n.delivered} delivered; ${n.opened} opened; ${n.clicked} clicked</li>
<li>${n.failed} failed; ${n.bounced} bounced; ${n.complained} complained</li></ul>
${n.failureReasons.map(r => `<p>${escapeHtml(r.reason)}: ${r.count}</p>`).join("")}
<p>Provider acceptance is not confirmed delivery. This is one operational incident alert for the campaign, not one per recipient. No automatic campaign retry has been requested.</p>
<p><a href="https://portal.thejltgroup.co.uk${LINK}">Review campaign delivery in the Portal</a>. The Portal warning remains available if this alert email cannot be delivered.</p>`,
  };
}
async function complete(pool: Pool, claimed: AlertState, result: EmailSendResult | null) {
  await transaction(pool, async c => {
    const stored = await load(c, claimed.campaignId);
    const s = stored.state;
    if (s.owner !== claimed.owner || s.attempts !== 1 || s.emailState === "accepted") throw new Error("Campaign alert ownership lost");
    // A late acceptance may resolve this same owner's expired lease, but can never resend.
    if (result?.success && result.providerMessageId?.trim()) {
      s.emailState = "accepted";
      s.providerMessageId = result.providerMessageId;
      s.acceptedAt = new Date(await now(c)).toISOString();
      delete s.emailError;
    } else {
      const category = result?.success ? "Email provider outcome is uncertain; manual review required" : reasonCategory(result?.error);
      s.emailState = !result || result.success || /uncertain/i.test(category) ? "uncertain" : "failed";
      s.emailError = !result ? "Alert email outcome is uncertain; no automatic resend. Manual review required" : category;
    }
    await updateBell(c, s);
    await save(c, stored);
  });
}

/** Called by the existing five-minute scheduler only. Importing this module performs no work.
 * One provider attempt per campaign for life. Paused/missing-target incidents (zero
 * attempts) can resume safely, but rejected/ambiguous sends require manual review.
 * Storage failures reject, including after provider acceptance: never return false-green.
 */
export async function runCampaignFailureAlerts() {
  const pool = await getRawDbPool();
  const [recent] = await pool.execute<RowDataPacket[]>(SCAN_SQL);
  const [recover] = await pool.execute<RowDataPacket[]>(RECOVER_SQL);
  const ids = Array.from(new Set(recent.map(row => Number(row.campaignId)).filter(validId)));
  const summaries = ids.length ? await getCampaignDeliverySummaries(ids) : new Map();
  // Resume expired pending outcomes first, including incidents older than seven days.
  for (const row of recover) {
    const text = String(row.datasetId);
    if (!text.startsWith(PREFIX)) throw new Error("Invalid campaign alert recovery key");
    const id = Number(text.slice(PREFIX.length));
    if (!validId(id) || text !== key(id)) throw new Error("Invalid campaign alert recovery key");
    await claim(pool, id);
  }
  let observed = 0;
  let emailAttempts = 0;
  for (const id of ids) {
    const summary = summaries.get(id);
    if (!summary) throw new Error("Campaign delivery summary unavailable");
    if (summary.issues <= 0) continue;
    const [campaigns] = await pool.execute<RowDataPacket[]>("SELECT id,subject FROM email_campaigns WHERE id = ? LIMIT 1", [id]);
    const subject = campaigns.length === 1 ? campaigns[0].subject : "Campaign metadata unavailable";
    observed++;
    const attempt = await claim(pool, id, initial(id, subject, summary));
    if (!attempt) continue;
    // The claim has committed. No SQL transaction spans a provider call, and
    // later campaigns are not leased until their own send is ready to begin.
    emailAttempts++;
    let result: EmailSendResult | null = null;
    try {
      result = await sendDirectEmail(emailPayload(attempt), () => Date.now() < attempt.leaseUntilMs!);
    } catch { /* Persist ambiguity; never assume a thrown request was not accepted. */ }
    await complete(pool, attempt, result);
  }
  return { observed, emailAttempts };
}

/** Read-only, minimal admin UI state; does not claim work, retry, or insert a bell.
 * The caller must enforce existing admin authorization. An expired pending lease
 * is exposed as uncertain even before the next scheduler recovery pass.
 */
export async function getCampaignFailureAlertStates(ids: number[]): Promise<Map<number, CampaignFailureAlertView>> {
  if (ids.length > 1000 || ids.some(id => !validId(id))) throw new Error("Invalid campaign alert IDs");
  const unique = Array.from(new Set(ids));
  const result = new Map<number, CampaignFailureAlertView>();
  if (!unique.length) return result;
  const pool = await getRawDbPool();
  for (let start = 0; start < unique.length; start += BATCH_SIZE) {
    const batch = unique.slice(start, start + BATCH_SIZE);
    const [rows] = await pool.execute<RowDataPacket[]>(`SELECT datasetId,mode,ownerUserId,stateVersion,state FROM management_hq_datasets WHERE datasetId IN (${batch.map(() => "?").join(",")})`, batch.map(key));
    for (const row of rows) {
      const id = Number(String(row.datasetId).slice(PREFIX.length));
      if (!batch.includes(id)) throw new Error("Unexpected campaign alert state");
      const { state: s } = parse(row, id);
      const expired = s.emailState === "pending" && s.attempts === 1 && Date.now() >= s.leaseUntilMs!;
      result.set(id, { inAppCreated: s.inAppCreated, emailState: expired ? "uncertain" : s.emailState,
        ...(s.emailError ? { emailError: s.emailError } : expired ? { emailError: "Alert email send lease expired; manual review required" } : {}), acceptedAt: s.acceptedAt });
    }
  }
  return result;
}
