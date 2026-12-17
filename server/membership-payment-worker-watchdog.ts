import { createHash } from "node:crypto";
import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import { getRawDbPool } from "./db";
import { sendDirectEmail } from "./email";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import {
  parseMembershipPaymentWorkerRecord,
  type MembershipPaymentWorkerRecord,
} from "./membership-payment-enforcement-worker";

const WORKER_KEY = "membership-payment-worker-v1";
const ALERT_KEY = "membership-payment-worker-alert-v1";
const TARGET = "max@thejltgroup.co.uk";
const LINK = "/crm/memberships";
const MAX_AGE = 15 * 60 * 1000;

type WorkerState = MembershipPaymentWorkerRecord & { lastStartedAt: string };
type Incident = {
  schemaVersion: 1;
  incidentKey: string;
  status: "active" | "resolved";
  notificationId: number | null;
  recipientId: number | null;
  attempts: 0 | 1;
  emailState: "pending" | "accepted" | "failed" | "uncertain";
  providerMessageId: string | null;
};
function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function validId(value: unknown): value is number {
  return count(value) && value > 0;
}

export function parseMembershipWorkerHeartbeat(row: {
  datasetId: unknown;
  mode: unknown;
  ownerUserId: unknown;
  stateVersion: unknown;
  state: unknown;
}): WorkerState {
  const s = parseMembershipPaymentWorkerRecord(row.state);
  if (
    row.datasetId !== WORKER_KEY ||
    row.mode !== "live" ||
    row.ownerUserId !== 0 ||
    !validId(row.stateVersion) ||
    row.stateVersion > 2147483647 ||
    !s?.lastStartedAt
  )
    throw new Error("WORKER_HEARTBEAT_INVALID");
  return { ...s, lastStartedAt: s.lastStartedAt };
}

export function membershipWorkerIncident(
  state: WorkerState | null,
  now: number
):
  | "not_started"
  | "in_progress"
  | "healthy"
  | "stale"
  | "review_required"
  | "failed" {
  if (!Number.isFinite(now) || now <= 0)
    throw new Error("WORKER_CLOCK_INVALID");
  if (!state) return "not_started";
  const started = Date.parse(state.lastStartedAt);
  const finished = state.lastFinishedAt
    ? Date.parse(state.lastFinishedAt)
    : null;
  if (started > now || (finished !== null && finished > now))
    throw new Error("WORKER_CLOCK_INVALID");
  if (now - Math.max(started, finished ?? started) > MAX_AGE) return "stale";
  if (state.status === "failed" || state.status === "stopped") return "failed";
  if (state.status === "review_required" || state.failedEvents > 0)
    return "review_required";
  if (state.status === "running") return "in_progress";
  if (
    !state.lastSuccessfulAt ||
    now - Date.parse(state.lastSuccessfulAt) > MAX_AGE
  )
    return "stale";
  return "healthy";
}

async function transaction<T>(
  pool: Pool,
  work: (c: PoolConnection) => Promise<T>
): Promise<T> {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const result = await work(c);
    await c.commit();
    return result;
  } catch (error) {
    try {
      await c.rollback();
    } catch {
      /* Never dispatch after uncertain storage. */
    }
    throw error;
  } finally {
    c.release();
  }
}
async function dbNow(c: PoolConnection): Promise<number> {
  const [rows] = await c.execute<RowDataPacket[]>(
    "SELECT ROUND(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000) AS nowMs"
  );
  const now = Number(rows[0]?.nowMs);
  if (!Number.isSafeInteger(now) || now <= 0)
    throw new Error("WORKER_CLOCK_INVALID");
  return now;
}
function parseIncident(row: RowDataPacket): Incident {
  const value =
    typeof row.state === "string" ? JSON.parse(row.state) : row.state;
  if (
    row.datasetId !== ALERT_KEY ||
    row.mode !== "live" ||
    Number(row.ownerUserId) !== 0 ||
    !Number.isSafeInteger(row.stateVersion) ||
    row.stateVersion < 1 ||
    !value ||
    value.schemaVersion !== 1 ||
    typeof value.incidentKey !== "string" ||
    !/^[a-f0-9]{40}$/.test(value.incidentKey) ||
    !["active", "resolved"].includes(value.status) ||
    ![0, 1].includes(value.attempts) ||
    !["pending", "accepted", "failed", "uncertain"].includes(
      value.emailState
    ) ||
    !(value.notificationId === null || validId(value.notificationId)) ||
    !(value.recipientId === null || validId(value.recipientId)) ||
    !(
      value.providerMessageId === null ||
      typeof value.providerMessageId === "string"
    ) ||
    (value.notificationId === null) !== (value.recipientId === null) ||
    (value.emailState === "accepted" &&
      (!value.providerMessageId || value.attempts !== 1))
  ) {
    throw new Error("WORKER_ALERT_INVALID");
  }
  return value;
}
async function save(c: PoolConnection, row: RowDataPacket, s: Incident) {
  const [changed] = await c.execute<ResultSetHeader>(
    "UPDATE management_hq_datasets SET stateVersion = ?, state = ?, updatedAt = UTC_TIMESTAMP(3) WHERE datasetId = ? AND mode = 'live' AND ownerUserId = 0 AND stateVersion = ?",
    [
      Number(row.stateVersion) + 1,
      JSON.stringify(s),
      ALERT_KEY,
      row.stateVersion,
    ]
  );
  if (changed.affectedRows !== 1) throw new Error("WORKER_ALERT_CONFLICT");
}
function message(outcome: string, s: Incident): string {
  const email =
    s.emailState === "accepted"
      ? "Alert email accepted by provider; delivery is not confirmed."
      : s.attempts
        ? "Alert email outcome requires review; no automatic resend."
        : "Alert email has not been sent.";
  return `Membership payment checker ${outcome.replaceAll("_", " ")}. Review Payment & Direct Debit Issues and the Railway payment worker. Automatic suspension and collection settings have not been changed. ${email}`;
}
function eligibleTarget(rows: RowDataPacket[]): RowDataPacket | null {
  if (rows.length !== 1) return null;
  const u = rows[0];
  if (
    !validId(u.id) ||
    typeof u.email !== "string" ||
    u.email.trim().toLowerCase() !== TARGET ||
    u.role !== "super_admin" ||
    !(u.isActive === true || u.isActive === 1) ||
    u.portalStatus !== "active" ||
    isReadOnlyPortalAccount({ email: u.email }) ||
    /(?:^|[^a-z])(bot|system|service|automation|automated)(?:$|[^a-z])/i.test(
      [u.openId, u.loginMethod, u.name].join(" ")
    )
  )
    return null;
  return u;
}

/** Independent of the payment worker: called only by the existing Portal scheduler.
 * No heartbeat means not started, not a running deployment and not an email incident.
 * One committed dispatch attempt per unresolved incident; never resend uncertainty.
 */
export async function runMembershipPaymentWorkerWatchdog(): Promise<{
  status: string;
  emailAttempted: boolean;
}> {
  const pool = await getRawDbPool();
  const claim = await transaction(pool, async c => {
    const [workers] = await c.execute<RowDataPacket[]>(
      "SELECT datasetId,mode,ownerUserId,stateVersion,CASE WHEN OCTET_LENGTH(CAST(state AS CHAR)) <= 8192 THEN state ELSE NULL END AS state FROM management_hq_datasets WHERE datasetId = ? FOR UPDATE",
      [WORKER_KEY]
    );
    const workerRow = workers[0];
    const worker = workerRow
      ? parseMembershipWorkerHeartbeat({
          datasetId: workerRow.datasetId,
          mode: workerRow.mode,
          ownerUserId: workerRow.ownerUserId,
          stateVersion: workerRow.stateVersion,
          state: workerRow.state,
        })
      : null;
    const outcome = membershipWorkerIncident(worker, await dbNow(c));
    if (outcome === "not_started" || outcome === "in_progress")
      return { status: outcome, send: null };
    const [existing] = await c.execute<RowDataPacket[]>(
      "SELECT datasetId,mode,ownerUserId,stateVersion,state FROM management_hq_datasets WHERE datasetId = ? FOR UPDATE",
      [ALERT_KEY]
    );
    if (outcome === "healthy") {
      if (existing.length) {
        const s = parseIncident(existing[0]);
        if (s.status === "active") {
          s.status = "resolved";
          await save(c, existing[0], s);
        }
      }
      return { status: outcome, send: null };
    }
    const incidentKey = createHash("sha256")
      .update(worker!.lastSuccessfulAt ?? "never_successful")
      .digest("hex")
      .slice(0, 40);
    let row = existing[0];
    let s: Incident;
    if (row) {
      s = parseIncident(row);
      // An ongoing incident survives new failed launches and changing error counts.
      if (s.status === "active" && s.attempts === 1)
        return { status: outcome, send: null };
      if (s.status === "resolved")
        s = {
          schemaVersion: 1,
          incidentKey,
          status: "active",
          notificationId: null,
          recipientId: null,
          attempts: 0,
          emailState: "pending",
          providerMessageId: null,
        };
    } else {
      s = {
        schemaVersion: 1,
        incidentKey,
        status: "active",
        notificationId: null,
        recipientId: null,
        attempts: 0,
        emailState: "pending",
        providerMessageId: null,
      };
      await c.execute(
        "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt) VALUES (?, 'live', 0, 1, ?, UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE datasetId = datasetId",
        [ALERT_KEY, JSON.stringify(s)]
      );
      const [rows] = await c.execute<RowDataPacket[]>(
        "SELECT datasetId,mode,ownerUserId,stateVersion,state FROM management_hq_datasets WHERE datasetId = ? FOR UPDATE",
        [ALERT_KEY]
      );
      row = rows[0];
      if (!row) throw new Error("WORKER_ALERT_MISSING");
      s = parseIncident(row);
    }
    const [targets] = await c.execute<RowDataPacket[]>(
      "SELECT id,email,name,role,isActive,portalStatus,openId,loginMethod FROM users WHERE LOWER(TRIM(email)) = ? FOR UPDATE",
      [TARGET]
    );
    const target = eligibleTarget(targets);
    if (!target) {
      await save(c, row, s);
      return { status: outcome, send: null };
    }
    if (s.recipientId !== null && s.recipientId !== target.id)
      throw new Error("WORKER_ALERT_TARGET_CHANGED");
    if (s.notificationId === null) {
      const [notification] = await c.execute<ResultSetHeader>(
        "INSERT INTO in_app_notifications (userId,message,linkUrl,isRead,isUrgent) VALUES (?, ?, ?, false, true)",
        [target.id, message(outcome, s), LINK]
      );
      if (!validId(notification.insertId))
        throw new Error("WORKER_ALERT_INSERT_FAILED");
      s.notificationId = notification.insertId;
      s.recipientId = target.id;
    }
    const [settings] = await c.execute<RowDataPacket[]>(
      "SELECT value FROM system_settings WHERE `key` = ? FOR UPDATE",
      ["notifications_paused"]
    );
    if (settings[0]?.value === "true") {
      await save(c, row, s);
      return { status: outcome, send: null };
    }
    s.attempts = 1;
    s.emailState = "uncertain";
    await save(c, row, s);
    return {
      status: outcome,
      send: {
        incidentKey: s.incidentKey,
        recipientId: target.id,
        notificationId: s.notificationId,
      },
    };
  });
  if (!claim.send) return { status: claim.status, emailAttempted: false };
  // Storage has committed first. Direct recipient avoids CRM alias rerouting.
  let accepted = false;
  let providerMessageId: string | null = null;
  try {
    const result = await sendDirectEmail({
      toEmail: TARGET,
      toName: "Max",
      auditUserId: claim.send.recipientId,
      triggerKey: "membership_payment_worker_alert",
      idempotencyKey: `membership-worker-alert/${claim.send.incidentKey}`,
      subject: "Membership payment checker needs attention",
      html: `<p>The membership payment checker is ${claim.status.replaceAll("_", " ")}. Review the worker status and outstanding processing issues.</p><p>No payment collection, suspension enablement or catch-up action was performed by this alert.</p><p><a href="https://portal.thejltgroup.co.uk${LINK}">Review membership payments</a></p>`,
    });
    accepted = result.success && !!result.providerMessageId?.trim();
    providerMessageId = accepted ? result.providerMessageId! : null;
  } catch {
    /* A provider timeout is uncertain, never permission to resend. */
  }
  await transaction(pool, async c => {
    const [rows] = await c.execute<RowDataPacket[]>(
      "SELECT datasetId,mode,ownerUserId,stateVersion,state FROM management_hq_datasets WHERE datasetId = ? FOR UPDATE",
      [ALERT_KEY]
    );
    if (!rows[0]) throw new Error("WORKER_ALERT_MISSING");
    const s = parseIncident(rows[0]);
    if (
      s.incidentKey !== claim.send!.incidentKey ||
      s.attempts !== 1 ||
      s.notificationId !== claim.send!.notificationId ||
      s.recipientId !== claim.send!.recipientId
    )
      throw new Error("WORKER_ALERT_OWNERSHIP_LOST");
    s.emailState = accepted ? "accepted" : "uncertain";
    s.providerMessageId = providerMessageId;
    await c.execute(
      "UPDATE in_app_notifications SET message = ? WHERE id = ? AND userId = ?",
      [message(claim.status, s), s.notificationId, s.recipientId]
    );
    await save(c, rows[0], s);
  });
  return { status: claim.status, emailAttempted: true };
}
