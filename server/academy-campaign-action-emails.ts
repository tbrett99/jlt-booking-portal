import { performance } from "node:perf_hooks";
import {
  CAMPAIGN_ELIGIBLE_AGENT_SQL,
  isMissingAcademyCampaignTable,
  type CampaignPool,
  type CampaignSql,
} from "./academy-campaigns";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";
import type { sendDirectEmail } from "./email";

const NAMESPACE = "academy-campaign-action-email-v1:";
const RELEASE_CUTOFF = Date.parse("2026-12-19T09:14:46.000Z");
const DAY = 24 * 60 * 60 * 1000;
const RUN_BUDGET_MS = 30_000;
const MAX_ASSIGNMENTS = 200;
type Kind = "released" | "deadline";
type Status = "accepted" | "skipped" | "review";
type Candidate = {
  assignmentId: number;
  agentId: number;
  planId: number;
  campaignId: number;
  memberId: number;
  title: string;
  campaignTitle: string;
  email: string | null;
  correspondenceEmailKind: string | null;
  jltEmail: string | null;
  personalEmail: string | null;
  businessEmail: string | null;
  availability: string;
  deadline: string;
  joinedAt: string;
  publishAt: string;
  startsAt: string;
  updatedAt: string;
  dueAt: string;
  endsAt: string;
};
export type AcademyCampaignActionEmailCounts = {
  /** Confirmed provider acceptance, not delivery. */
  accepted: number;
  skipped: number;
  /** Includes uncertain transport or persistence; never a retry instruction. */
  review: number;
  /** Durable reservations owned by this invocation. */
  processed: number;
};
export type AcademyCampaignActionEmailOptions = {
  pool?: CampaignPool;
  now?: () => Date;
  sendEmail?: typeof sendDirectEmail;
};

const availability =
  "GREATEST(p.publishAt, c.startsAt, c.updatedAt, m.joinedAt)";
const deadline = "LEAST(p.dueAt, c.endsAt)";
const dateColumn = (column: string, alias: string) =>
  `DATE_FORMAT(${column}, '%Y-%m-%dT%H:%i:%s.000Z') AS ${alias}`;
const columns = `a.id AS assignmentId, a.agentId, a.planId, c.id AS campaignId,
  m.id AS memberId, p.title, c.title AS campaignTitle, u.email,
  rcp.correspondenceEmailKind, rcp.jltEmail, rcp.personalEmail, rcp.businessEmail,
  ${dateColumn(availability, "availability")}, ${dateColumn(deadline, "deadline")},
  ${dateColumn("m.joinedAt", "joinedAt")}, ${dateColumn("p.publishAt", "publishAt")},
  ${dateColumn("c.startsAt", "startsAt")}, ${dateColumn("c.updatedAt", "updatedAt")},
  ${dateColumn("p.dueAt", "dueAt")}, ${dateColumn("c.endsAt", "endsAt")}`;
const joins = `FROM academy_action_assignments a
  INNER JOIN academy_action_plans p ON p.id = a.planId
  INNER JOIN academy_action_campaign_items i ON i.planId = p.id
  INNER JOIN academy_action_campaigns c ON c.id = i.campaignId
  INNER JOIN academy_action_campaign_members m ON m.campaignId = c.id AND m.agentId = a.agentId
  INNER JOIN users u ON u.id = a.agentId
  LEFT JOIN agent_crm_profiles rcp ON rcp.userId = u.id`;
// Explicit unsubscribe clicks suppress this new opt-in email path. Conservatively
// suppress any recorded correspondence address; never create unsubscribe tokens.
const eligible = `c.status = 'published' AND p.status = 'published'
  AND a.status IN ('assigned', 'needs_revision') AND ${CAMPAIGN_ELIGIBLE_AGENT_SQL}
  AND NOT EXISTS (SELECT 1 FROM email_unsubscribes eu WHERE eu.unsubscribedAt IS NOT NULL
    AND LOWER(TRIM(eu.email)) IN (LOWER(TRIM(u.email)), LOWER(TRIM(rcp.jltEmail)),
      LOWER(TRIM(rcp.personalEmail)), LOWER(TRIM(rcp.businessEmail))))`;
const key = (id: number, kind: Kind) => `${NAMESPACE}${id}:${kind}`;
const sqlDate = (ms: number) =>
  new Date(ms).toISOString().slice(0, 23).replace("T", " ");
async function rows<T>(
  db: CampaignSql,
  sql: string,
  values: any[] = []
): Promise<T[]> {
  const [result] = await db.execute(sql, values);
  if (!Array.isArray(result))
    throw new Error("Invalid campaign email SQL result");
  return result as T[];
}
async function paused(db: CampaignSql, lock = false): Promise<boolean> {
  const found = await rows<{ value: string }>(
    db,
    `SELECT value FROM system_settings WHERE \`key\` = ? LIMIT 1${lock ? " FOR UPDATE" : ""}`,
    ["notifications_paused"]
  );
  return found[0]?.value === "true";
}
function due(row: Candidate, kind: Kind, ms: number): boolean {
  const available = Date.parse(row.availability),
    end = Date.parse(row.deadline);
  if (
    !Number.isFinite(ms) ||
    !Number.isFinite(available) ||
    !Number.isFinite(end) ||
    ms < available ||
    ms > end + 999
  )
    return false;
  return kind === "released"
    ? available >= RELEASE_CUTOFF
    : available < end - DAY && ms >= end - DAY && ms < end;
}
function sameAssignment(a: Candidate, b: Candidate): boolean {
  return [
    "assignmentId",
    "agentId",
    "planId",
    "campaignId",
    "memberId",
    "availability",
    "deadline",
    "joinedAt",
    "publishAt",
    "startsAt",
    "updatedAt",
    "dueAt",
    "endsAt",
    "title",
    "campaignTitle",
    "email",
    "correspondenceEmailKind",
    "jltEmail",
    "personalEmail",
    "businessEmail",
  ].every(
    field =>
      String(a[field as keyof Candidate]) ===
      String(b[field as keyof Candidate])
  );
}
function validId(id: number): boolean {
  return Number.isSafeInteger(Number(id)) && Number(id) > 0;
}
function validAddress(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length <= 254 &&
    !/[\x00-\x1f\x7f]/.test(value) &&
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(
      value.trim()
    )
  );
}
function recipientUsable(row: Candidate): boolean {
  const selected =
    row.correspondenceEmailKind === "jlt"
      ? row.jltEmail
      : row.correspondenceEmailKind === "personal"
        ? row.personalEmail
        : row.correspondenceEmailKind === "business"
          ? row.businessEmail
          : null;
  // Match sendDirectEmail's existing resolver's selection, but validate more
  // strictly. Pass userId, not a frozen-recipient/audit-only override.
  const selectedUsable =
    typeof selected === "string" &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(selected.trim());
  return (
    validAddress(selectedUsable ? selected : row.email) &&
    (selectedUsable ? selected : row.email)!.trim().toLowerCase() !==
      READ_ONLY_PORTAL_EMAIL
  );
}
function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    c =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!
  );
}
function content(row: Candidate, kind: Kind) {
  const title = String(row.title).slice(0, 255),
    campaign = String(row.campaignTitle).slice(0, 255);
  const subjectTitle = title.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, " ");
  const ukDeadline = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).format(new Date(row.deadline));
  return {
    subject: `Academy ${kind === "released" ? "action released" : "deadline reminder"}: ${subjectTitle}`,
    html: `<p>${kind === "released" ? "A new campaign action is available." : "Your campaign action deadline is approaching."}</p>
<p><strong>${escapeHtml(title)}</strong></p><p>Campaign: ${escapeHtml(campaign)}</p>
<p>Deadline: <strong>${escapeHtml(ukDeadline)}</strong> (UK time).</p>
<p><a href="https://portal.thejltgroup.co.uk/academy/actions" style="display:inline-block;padding:12px 24px;background:#02E6D2;color:#1a1a2e;text-decoration:none;font-weight:bold;border-radius:6px">View Academy actions</a></p>`,
  };
}
async function fresh(
  db: CampaignSql,
  candidate: Candidate
): Promise<Candidate | undefined> {
  const found = await rows<Candidate>(
    db,
    `SELECT ${columns} ${joins}
    WHERE a.id = ? AND a.agentId = ? AND ${eligible} LIMIT 1 FOR UPDATE`,
    [candidate.assignmentId, candidate.agentId, READ_ONLY_PORTAL_EMAIL]
  );
  return found[0];
}
function state(kind: Kind, status: Status, reason: string): string {
  const json = JSON.stringify({ kind, status, reason });
  if (Buffer.byteLength(json, "utf8") > 512)
    throw new Error("Campaign email state too large");
  return json;
}
async function finalize(
  pool: CampaignPool,
  row: Candidate,
  kind: Kind,
  status: Status,
  reason: string
): Promise<boolean> {
  try {
    const [result] = await pool.execute(
      `UPDATE management_hq_datasets
      SET state = ?, updatedAt = UTC_TIMESTAMP(3)
      WHERE datasetId = ? AND mode = 'live' AND ownerUserId = ? AND stateVersion = 1
      AND JSON_UNQUOTE(JSON_EXTRACT(state, '$.reason')) = 'reserved'`,
      [state(kind, status, reason), key(row.assignmentId, kind), row.agentId]
    );
    return Number(result.affectedRows) === 1;
  } catch {
    // The committed review/reserved tombstone is deliberately never removed.
    return false;
  }
}

/** Finite, sequential pass; the native scheduler owns cadence. No startup sweep.
 * A committed reservation is terminal for deduplication, including crashes and
 * ambiguous provider results. No transaction is held while waiting on email.
 */
export async function processAcademyCampaignActionEmails(
  options: AcademyCampaignActionEmailOptions = {}
): Promise<AcademyCampaignActionEmailCounts> {
  const counts = { accepted: 0, skipped: 0, review: 0, processed: 0 };
  const stopAt = performance.now() + RUN_BUDGET_MS;
  const now = options.now ?? (() => new Date());
  const pool =
    options.pool ?? (await import("./db").then(db => db.getRawDbPool()));
  if (!pool) throw new Error("Campaign action email database unavailable");
  if (await paused(pool)) return counts;
  const scanTime = now().getTime();
  if (!Number.isFinite(scanTime))
    throw new Error("Invalid campaign email clock");
  let candidates: Candidate[];
  try {
    candidates = await rows<Candidate>(
      pool,
      `SELECT ${columns} ${joins}
      LEFT JOIN management_hq_datasets released ON released.datasetId = CONCAT('${NAMESPACE}', a.id, ':released')
      LEFT JOIN management_hq_datasets reminder ON reminder.datasetId = CONCAT('${NAMESPACE}', a.id, ':deadline')
      WHERE ${eligible} AND ${availability} <= ?
      AND ? <= DATE_ADD(${deadline}, INTERVAL 999000 MICROSECOND)
      AND ((released.datasetId IS NULL AND ${availability} >= ?)
        OR (reminder.datasetId IS NULL AND ${availability} < DATE_SUB(${deadline}, INTERVAL 24 HOUR)
          AND DATE_SUB(${deadline}, INTERVAL 24 HOUR) <= ? AND ? < ${deadline}))
      ORDER BY a.id ASC LIMIT 200`,
      [
        READ_ONLY_PORTAL_EMAIL,
        sqlDate(scanTime),
        sqlDate(scanTime),
        sqlDate(RELEASE_CUTOFF),
        sqlDate(scanTime),
        sqlDate(scanTime),
      ]
    );
  } catch (error) {
    if (isMissingAcademyCampaignTable(error)) return counts;
    throw new Error("Campaign action email candidate query failed");
  }
  // Large queues advance across ticks via the anti-joins. An adapter returning
  // more than the requested boundary must fail closed before any writes/sends.
  if (candidates.length > MAX_ASSIGNMENTS) return { ...counts, review: 1 };
  if (!candidates.length) return counts;
  const sendEmail =
    options.sendEmail ??
    (await import("./email").then(email => email.sendDirectEmail));
  if (!sendEmail) throw new Error("Campaign action email sender unavailable");
  for (const candidate of candidates) {
    if (!validId(candidate.assignmentId) || !validId(candidate.agentId)) {
      counts.skipped++;
      continue;
    }
    for (const kind of ["released", "deadline"] as const) {
      if (performance.now() >= stopAt) return counts;
      if (!due(candidate, kind, now().getTime())) continue;
      const db = await pool.getConnection();
      let owned = false;
      let superseded = false;
      try {
        await db.beginTransaction();
        const current = await fresh(db, candidate);
        if (
          !current ||
          !sameAssignment(candidate, current) ||
          !due(current, kind, now().getTime()) ||
          performance.now() >= stopAt ||
          (await paused(db, true))
        ) {
          await db.rollback();
          counts.skipped++;
          continue;
        }
        // After an outage, the deadline notice conveys both availability and
        // the exact deadline. Tombstone the late release to avoid a two-mail burst.
        superseded =
          kind === "released" && due(current, "deadline", now().getTime());
        const [insert] = await db.execute(
          `INSERT IGNORE INTO management_hq_datasets
          (datasetId, mode, ownerUserId, stateVersion, state, updatedAt)
          VALUES (?, 'live', ?, 1, ?, UTC_TIMESTAMP(3))`,
          [
            key(candidate.assignmentId, kind),
            candidate.agentId,
            state(kind, "review", "reserved"),
          ]
        );
        owned = Number(insert.affectedRows) === 1;
        await db.commit();
      } catch {
        await db.rollback().catch(() => undefined);
        // Commit uncertainty cannot authorize transport. Any surviving tombstone
        // also prevents a restarted worker from launching this event.
        throw new Error("Campaign action email reservation failed");
      } finally {
        db.release();
      }
      if (!owned) continue;
      counts.processed++;
      if (superseded) {
        counts.skipped++;
        if (
          !(await finalize(
            pool,
            candidate,
            kind,
            "skipped",
            "superseded_by_deadline"
          ))
        )
          counts.review++;
        continue;
      }

      let current: Candidate | undefined;
      let permitted = false;
      const check = await pool.getConnection();
      try {
        await check.beginTransaction();
        current = await fresh(check, candidate);
        const reservation = await rows<{
          mode: string;
          ownerUserId: number;
          stateVersion: number;
          reason: string;
        }>(
          check,
          `SELECT mode, ownerUserId, stateVersion, JSON_UNQUOTE(JSON_EXTRACT(state, '$.reason')) AS reason
          FROM management_hq_datasets WHERE datasetId = ? LIMIT 1 FOR UPDATE`,
          [key(candidate.assignmentId, kind)]
        );
        const authority = reservation[0];
        permitted =
          !!current &&
          sameAssignment(candidate, current) &&
          recipientUsable(current) &&
          authority?.mode === "live" &&
          Number(authority.ownerUserId) === Number(candidate.agentId) &&
          Number(authority.stateVersion) === 1 &&
          authority.reason === "reserved" &&
          due(current, kind, now().getTime()) &&
          !(await paused(check, true));
        await check.commit();
      } catch {
        await check.rollback().catch(() => undefined);
        // The already committed review/reserved state is honest and terminal.
        // Do not open another SQL operation while releasing this connection.
        throw new Error("Campaign action email fresh validation failed");
      } finally {
        check.release();
      }
      if (
        !permitted ||
        !current ||
        !due(current, kind, now().getTime()) ||
        performance.now() >= stopAt
      ) {
        counts.skipped++;
        if (
          !(await finalize(
            pool,
            candidate,
            kind,
            "skipped",
            "no_longer_eligible"
          ))
        )
          counts.review++;
        continue;
      }
      // A synchronous guard is re-run by the real sender after its own recipient
      // and pause reads. It covers elapsed deadline/budget without holding locks.
      const canLaunch = () =>
        performance.now() < stopAt && due(current!, kind, now().getTime());
      let status: Status = "review",
        reason = "provider_uncertain";
      let timer: number | NodeJS.Timeout | undefined;
      try {
        const result = await Promise.race([
          sendEmail(
            {
              toEmail: current.email?.trim() ?? "",
              toName: "Agent",
              userId: Number(current.agentId),
              triggerKey: `academy_campaign_action_${kind}`,
              idempotencyKey: key(candidate.assignmentId, kind),
              ...content(current, kind),
            },
            canLaunch
          ),
          new Promise<undefined>(resolve => {
            timer = setTimeout(
              resolve,
              Math.max(0, stopAt - performance.now())
            );
          }),
        ]);
        if (
          result?.success === true &&
          !result.error &&
          typeof result.providerMessageId === "string" &&
          result.providerMessageId.trim()
        ) {
          status = "accepted";
          reason = "provider_accepted";
        } else if (result?.success === false) reason = "provider_not_accepted";
      } catch {
        reason = "provider_threw";
      } finally {
        if (timer) clearTimeout(timer);
      }
      counts[status]++;
      if (
        !(await finalize(pool, candidate, kind, status, reason)) &&
        status !== "review"
      )
        counts.review++;
    }
  }
  return counts;
}
