import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import {
  users,
  membershipPaymentFollowupDigestSettings as settingsTable,
  membershipPaymentFollowupDigestDeliveries as deliveriesTable,
} from "../drizzle/schema";
import {
  londonDate,
  type PaymentFollowupItem,
  type PaymentFollowupOwner,
  type PaymentFollowupQueueInput,
  type PaymentFollowupQueueResult,
} from "../shared/payment-followups";
import { getDb, areNotificationsPaused } from "./db";
import { sendDirectEmail, type EmailSendResult } from "./email";
import {
  createHeartbeatJob,
  updateHeartbeatJob,
  deleteHeartbeatJob,
  type HeartbeatJob,
  type HeartbeatJobUpdate,
} from "./_core/heartbeat";
import {
  PAYMENT_FOLLOWUP_DIGEST_WORKER_UID,
  paymentFollowupDigestWorkerReady,
} from "./payment-followup-digest-worker-policy";

/** Global staff digest: project-owned (§4a), never a Portal password JWT.
 * Every operation selects the server project credential with no end-user session
 * before its sole attempt. This is not an authentication-error fallback, and
 * does not change the generic Heartbeat SDK's end-user identity contract.
 */
export const paymentFollowupDigestScheduler = {
  create: (job: HeartbeatJob) => createHeartbeatJob(job, ""),
  update: (uid: string, patch: HeartbeatJobUpdate) =>
    updateHeartbeatJob(uid, patch, ""),
  remove: (uid: string) => deleteHeartbeatJob(uid, ""),
};

export const PAYMENT_FOLLOWUP_DIGEST_PATH = "/api/scheduled/payment-followups";
export const PAYMENT_FOLLOWUP_DIGEST_CRON = "0 0 8-17 * * 1-5";
export const PAYMENT_FOLLOWUP_DIGEST_PORTAL =
  "https://portal.thejltgroup.co.uk/crm/memberships?attention=payment-failures";
export const DIGEST_ERRORS = {
  setup:
    "Digest setup could not be completed. Reminders remain paused; contact Max Kelly.",
  setupUnconfirmed:
    "Digest setup could not be completed. Reminder status could not be confirmed; contact Max Kelly.",
  paused: "Digest authority or settings changed; no email was sent.",
  run: "The digest check could not be completed. Contact Max Kelly.",
  cap: "The digest queue exceeded the safe scan limit; no emails were sent. Contact Max Kelly.",
  review:
    "Email acceptance is uncertain. Review is required; this daily email will not be resent automatically.",
  failed:
    "Email was definitely not sent. A later scheduled check may retry, up to three attempts.",
  recipient:
    "The recipient is no longer an eligible active administrator with a valid email; no email was sent.",
} as const;

const SETUP_PHASES = [
  "BEGIN_CONFIG",
  "CREATE",
  "UPDATE",
  "PAUSE",
  "RECHECK",
  "ENABLE",
  "FINAL_STATUS",
] as const;
const SETUP_CLASSIFICATIONS = [
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "BAD_REQUEST",
  "CONFLICT",
  "TOO_MANY_REQUESTS",
  "PRECONDITION_FAILED",
  "TIMEOUT",
  "INTERNAL_SERVER_ERROR",
  "DB_SCHEMA",
  "DB_COLLATION",
  "DB_ACCESS",
  "DB_CONFLICT",
  "DB_TIMEOUT",
  "UNKNOWN",
] as const;
type SetupPhase = (typeof SETUP_PHASES)[number];
type SetupClassification = (typeof SETUP_CLASSIFICATIONS)[number];
type SetupFailure = { phase: SetupPhase; classification: SetupClassification };
const DATABASE_SETUP_CLASSIFICATIONS: Readonly<
  Record<string, SetupClassification>
> = {
  ER_NO_SUCH_TABLE: "DB_SCHEMA",
  1146: "DB_SCHEMA",
  ER_BAD_FIELD_ERROR: "DB_SCHEMA",
  1054: "DB_SCHEMA",
  ER_BAD_DB_ERROR: "DB_SCHEMA",
  1049: "DB_SCHEMA",
  ER_CANT_AGGREGATE_2COLLATIONS: "DB_COLLATION",
  1267: "DB_COLLATION",
  ER_COLLATION_CHARSET_MISMATCH: "DB_COLLATION",
  1253: "DB_COLLATION",
  ER_CANT_AGGREGATE_NCOLLATIONS: "DB_COLLATION",
  1271: "DB_COLLATION",
  ER_DBACCESS_DENIED_ERROR: "DB_ACCESS",
  1044: "DB_ACCESS",
  ER_ACCESS_DENIED_ERROR: "DB_ACCESS",
  1045: "DB_ACCESS",
  ER_TABLEACCESS_DENIED_ERROR: "DB_ACCESS",
  1142: "DB_ACCESS",
  ER_COLUMNACCESS_DENIED_ERROR: "DB_ACCESS",
  1143: "DB_ACCESS",
  ER_DUP_ENTRY: "DB_CONFLICT",
  1062: "DB_CONFLICT",
  ER_LOCK_DEADLOCK: "DB_CONFLICT",
  1213: "DB_CONFLICT",
  ER_LOCK_WAIT_TIMEOUT: "DB_TIMEOUT",
  1205: "DB_TIMEOUT",
};
/** Only typed RPC codes and private DB codes are diagnostic authority, never messages/bodies. */
function classifySetupFailure(
  error: unknown,
  phase: SetupPhase
): SetupClassification {
  const databasePhase = [
    "BEGIN_CONFIG",
    "RECHECK",
    "ENABLE",
    "FINAL_STATUS",
  ].includes(phase);
  const seen = new Set<object>();
  let fallback: SetupClassification = "UNKNOWN";
  try {
    for (
      let depth = 0;
      depth < 5 && error && typeof error === "object";
      depth++
    ) {
      if (seen.has(error)) break;
      seen.add(error);
      if (error instanceof TRPCError) {
        switch (error.code) {
          case "UNAUTHORIZED":
            return "UNAUTHORIZED";
          case "FORBIDDEN":
            return "FORBIDDEN";
          case "NOT_FOUND":
            return "NOT_FOUND";
          case "BAD_REQUEST":
            return "BAD_REQUEST";
          case "CONFLICT":
            return "CONFLICT";
          case "TOO_MANY_REQUESTS":
            return "TOO_MANY_REQUESTS";
          case "PRECONDITION_FAILED":
            return "PRECONDITION_FAILED";
          case "TIMEOUT":
            return "TIMEOUT";
          case "INTERNAL_SERVER_ERROR":
            fallback = "INTERNAL_SERVER_ERROR";
        }
      }
      const privateError = error as {
        code?: unknown;
        errno?: unknown;
        cause?: unknown;
      };
      if (databasePhase) {
        for (const code of [privateError.code, privateError.errno]) {
          if (
            (typeof code === "string" || typeof code === "number") &&
            Object.prototype.hasOwnProperty.call(
              DATABASE_SETUP_CLASSIFICATIONS,
              code
            )
          )
            return DATABASE_SETUP_CLASSIFICATIONS[code];
        }
      }
      error = privateError.cause;
    }
  } catch {
    // Malformed/cyclic causes and throwing accessors must not replace the original failure.
  }
  return fallback;
}
function setupFailureNotice(failure?: SetupFailure, paused = true): string {
  const notice = paused ? DIGEST_ERRORS.setup : DIGEST_ERRORS.setupUnconfirmed;
  if (
    !failure ||
    !SETUP_PHASES.includes(failure.phase) ||
    !SETUP_CLASSIFICATIONS.includes(failure.classification)
  )
    return notice;
  return `${notice} Report code: DIGEST_${failure.phase}_${failure.classification}.`;
}

type Settings = typeof settingsTable.$inferSelect;
type Delivery = typeof deliveriesTable.$inferSelect;
export type DigestStaff = {
  id: number;
  name: string | null;
  email: string | null;
  role: string;
  isActive: boolean;
};
export type DigestCounts = {
  assigned: number;
  dueToday: number;
  overdue: number;
  neverContacted: number;
  exceptions: number;
  escalated: number;
  unassigned: number;
};
type Plan = { recipientId: number; counts: DigestCounts };
type Claim = { id: number; token: string; email: string };
export type DigestStatus = {
  enabled: boolean;
  setupAvailable: boolean;
  executionMode?: "railway_worker";
  canConfigure: boolean;
  lastRunAt: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
  deliveryCounts: Record<string, number>;
};
export type DigestRepository = {
  readSettings(): Promise<Settings | null>;
  staff(id: number): Promise<DigestStaff | null>;
  beginConfiguration(
    actorId: number,
    now: Date
  ): Promise<{ previous: Settings; current: Settings }>;
  enableConfiguration(config: Settings, uid: string): Promise<boolean>;
  recordRun(
    config: Settings,
    now: Date,
    error?: string | null,
    success?: boolean
  ): Promise<void>;
  recordSetupError(config: Settings, failure?: SetupFailure): Promise<boolean>;
  deliveryCounts(): Promise<Record<string, number>>;
  claim(
    config: Settings,
    date: string,
    recipient: DigestStaff,
    now: Date,
    token: string
  ): Promise<Claim | null>;
  guard(
    config: Settings,
    date: string,
    claim: Claim,
    recipientId: number,
    now: Date
  ): Promise<boolean>;
  finish(
    claim: Claim,
    status: "accepted" | "review" | "failed" | "skipped",
    now: Date,
    error: string | null
  ): Promise<void>;
};
export type PaymentFollowupDigestDependencies = {
  repository: DigestRepository;
  loadQueue(
    input: PaymentFollowupQueueInput,
    actorId: number
  ): Promise<PaymentFollowupQueueResult>;
  loadOwners(): Promise<{
    owners: PaymentFollowupOwner[];
    defaultOwnerId: number | null;
  }>;
  sendEmail: typeof sendDirectEmail;
  notificationsPaused(): Promise<boolean>;
  scheduler: typeof paymentFollowupDigestScheduler;
  setupAvailable(): boolean;
  now(): Date;
  token(): string;
  executionMode?: "railway_worker";
  /** Cooperative stop only: never abort an in-flight provider request. */
  canRun?: () => boolean;
};
const activeAdmin = (person: DigestStaff | null): person is DigestStaff =>
  !!person &&
  person.isActive === true &&
  ["admin", "super_admin"].includes(person.role);
const eligibleEmail = (person: DigestStaff | null): person is DigestStaff =>
  activeAdmin(person) &&
  typeof person.email === "string" &&
  /^[^\s<>@,;\r\n]+@[^\s<>@,;\r\n]+\.[^\s<>@,;\r\n]+$/.test(person.email) &&
  person.email.length <= 320;
const emptyCounts = (): DigestCounts => ({
  assigned: 0,
  dueToday: 0,
  overdue: 0,
  neverContacted: 0,
  exceptions: 0,
  escalated: 0,
  unassigned: 0,
});
/** Local London weekday gate; UTC heartbeat includes both winter and summer morning. */
export function paymentFollowupDigestWindow(now: Date): {
  date: string;
  eligible: boolean;
} {
  const date = londonDate(now);
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now)
  );
  return {
    date,
    eligible: weekday >= 1 && weekday <= 5 && hour >= 9 && hour < 19,
  };
}
const openActionable = (item: PaymentFollowupItem) =>
  (item.status !== "closed" || item.needsReopen) &&
  (item.outstandingCount > 0 || item.ddIssue || item.onboardingDd);
/** No fallback to a name match: only current actual assignments receive owner mail. */
export function buildPaymentFollowupDigestPlans(
  items: PaymentFollowupItem[],
  owners: PaymentFollowupOwner[],
  today: string
): Plan[] {
  const ownerIds = new Set(owners.map(owner => owner.id));
  const plans = new Map<number, Plan>();
  const plan = (id: number) => {
    if (!plans.has(id))
      plans.set(id, { recipientId: id, counts: emptyCounts() });
    return plans.get(id)!;
  };
  for (const item of items) {
    if (!openActionable(item)) continue;
    const overdue = !!item.nextFollowUpDate && item.nextFollowUpDate < today;
    const due = item.nextFollowUpDate === today;
    const never = item.contactCount === 0;
    const escalated =
      item.isEscalated ||
      item.status === "escalated" ||
      (item.status === "payment_promised" &&
        !!item.promisedDate &&
        item.promisedDate < today);
    const assigned = item.ownerId != null && ownerIds.has(item.ownerId);
    if (assigned && (due || overdue || never)) {
      const counts = plan(item.ownerId!).counts;
      counts.assigned++;
      if (due) counts.dueToday++;
      if (overdue) counts.overdue++;
      if (never) counts.neverContacted++;
    }
    if (overdue || escalated || !assigned) {
      const counts = plan(47).counts;
      counts.exceptions++;
      if (escalated) counts.escalated++;
      if (!assigned) counts.unassigned++;
      // An exception-only overdue count must not double-count Max's own work.
      if (overdue && !(item.ownerId === 47 && assigned)) counts.overdue++;
    }
  }
  return Array.from(plans.values());
}
export function paymentFollowupDigestHtml(counts: DigestCounts): string {
  return `<h2>Payment follow-up work summary</h2><p>Assigned actionable cases: ${counts.assigned}. Due today: ${counts.dueToday}. Overdue: ${counts.overdue}. Never contacted: ${counts.neverContacted}.</p><p>Exception cases: ${counts.exceptions}. Escalated: ${counts.escalated}. Unassigned or unavailable owner: ${counts.unassigned}.</p><p>Counts can overlap. Review current details securely in the Portal.</p><p><a href="${PAYMENT_FOLLOWUP_DIGEST_PORTAL}">Open the Portal</a></p>`;
}

export function createPaymentFollowupDigestService(
  deps: PaymentFollowupDigestDependencies
) {
  const repo = deps.repository;
  const native = deps.executionMode === "railway_worker";
  let stopped = false;
  function canRun(): boolean {
    if (stopped) return false;
    try {
      if (deps.canRun && !deps.canRun()) stopped = true;
      return !stopped && (!native || deps.setupAvailable());
    } catch {
      stopped = true;
      return false;
    }
  }
  function requireRunning() {
    if (!canRun()) throw new Error(DIGEST_ERRORS.paused);
  }
  async function requireAdmin(actorId: number, superOnly = false) {
    const actor = await repo.staff(actorId);
    if (!activeAdmin(actor) || (superOnly && actor.role !== "super_admin"))
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Fresh active administrator access is required.",
      });
    return actor;
  }
  async function current(config: Settings, uid: string) {
    if (!canRun() || (native && uid !== PAYMENT_FOLLOWUP_DIGEST_WORKER_UID))
      return false;
    const fresh = await repo.readSettings();
    if (
      !fresh?.enabled ||
      !uid ||
      fresh.scheduleCronTaskUid !== uid ||
      !sameConfiguration(fresh, config) ||
      fresh.configuredById == null
    )
      return false;
    const actor = await repo.staff(fresh.configuredById);
    return canRun() && activeAdmin(actor) && actor.role === "super_admin";
  }
  async function scan(actorId: number) {
    const byId = new Map<number, PaymentFollowupItem>();
    let expectedTotal: number | undefined;
    for (let page = 1; page <= 100; page++) {
      requireRunning();
      const result = await deps.loadQueue(
        { view: "all", search: "", page, pageSize: 100 },
        actorId
      );
      requireRunning();
      if (result.total > 10_000 || result.totalPages > 100)
        throw new Error(DIGEST_ERRORS.cap);
      if (
        result.page !== page ||
        (expectedTotal !== undefined && result.total !== expectedTotal)
      )
        throw new Error("Queue changed during scan");
      expectedTotal = result.total;
      for (const item of result.items) byId.set(item.userId, item);
      if (page >= result.totalPages) {
        if (byId.size !== result.total)
          throw new Error("Incomplete queue scan");
        return Array.from(byId.values());
      }
    }
    throw new Error(DIGEST_ERRORS.cap);
  }
  async function readStatus(actor: DigestStaff): Promise<DigestStatus> {
    const config = await repo.readSettings();
    const bound =
      !native ||
      config?.scheduleCronTaskUid === PAYMENT_FOLLOWUP_DIGEST_WORKER_UID;
    return {
      enabled: bound && (config?.enabled ?? false),
      setupAvailable: deps.setupAvailable(),
      ...(native ? { executionMode: "railway_worker" as const } : {}),
      canConfigure: actor.role === "super_admin",
      lastRunAt: bound ? (config?.lastRunAt ?? null) : null,
      lastSuccessAt: bound ? (config?.lastSuccessAt ?? null) : null,
      lastError: config?.lastError ?? null,
      deliveryCounts: await repo.deliveryCounts(),
    };
  }
  async function status(actorId: number): Promise<DigestStatus> {
    const actor = await requireAdmin(actorId);
    try {
      return await readStatus(actor);
    } catch {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: DIGEST_ERRORS.run,
      });
    }
  }
  async function configure(actorId: number, enabled: boolean) {
    await requireAdmin(actorId, true);
    if (enabled && !deps.setupAvailable())
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "Digest scheduling setup is unavailable; reminders remain paused.",
      });
    let config: Settings | undefined;
    let createdUid: string | undefined;
    let phase: SetupPhase = "BEGIN_CONFIG";
    try {
      const begun = await repo.beginConfiguration(actorId, deps.now()); // Durably paused before any remote change.
      config = begun.current;
      const previousUid = begun.previous.scheduleCronTaskUid;
      if (!enabled) {
        if (!native && previousUid) {
          phase = "PAUSE";
          await deps.scheduler.update(previousUid, { enable: false });
        }
        phase = "FINAL_STATUS";
        return await readStatus(await requireAdmin(actorId));
      }
      const job = {
        name: "membership-payment-followup-digest",
        cron: PAYMENT_FOLLOWUP_DIGEST_CRON,
        path: PAYMENT_FOLLOWUP_DIGEST_PATH,
        method: "POST" as const,
        description:
          "Staff-only counts digest; London weekday morning; application-owned daily dedupe.",
      };
      let uid = native ? PAYMENT_FOLLOWUP_DIGEST_WORKER_UID : previousUid;
      if (!native && uid) {
        phase = "UPDATE";
        await deps.scheduler.update(uid, { ...job, enable: true });
      } else if (!native) {
        phase = "CREATE";
        const created = await deps.scheduler.create(job);
        uid = created.taskUid;
        createdUid = uid;
      }
      if (!uid || uid.length > 65) throw new Error("Invalid schedule identity");
      phase = "RECHECK";
      await requireAdmin(actorId, true);
      if (native && !deps.setupAvailable())
        throw new Error("Worker readiness changed");
      phase = "ENABLE";
      if (!(await repo.enableConfiguration(config, uid)))
        throw new Error("Configuration changed");
      phase = "FINAL_STATUS";
      return await readStatus(await requireAdmin(actorId));
    } catch (error) {
      const failure: SetupFailure = {
        phase,
        classification: classifySetupFailure(error, phase),
      };
      if (createdUid) {
        try {
          await deps.scheduler.remove(createdUid);
        } catch {
          /* Orphan callbacks have no matching enabled setting. */
        }
      }
      let paused = false;
      if (config) {
        try {
          paused = await repo.recordSetupError(config, failure);
        } catch {
          /* Never expose raw persistence/provider errors. */
        }
      }
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: setupFailureNotice(failure, paused),
      });
    }
  }
  async function run(uid: string) {
    let config: Settings | null = null;
    let sent = 0;
    let skipped = 0;
    let failure: string | null = null;
    try {
      // A legacy callback is never native execution authority, even before explicit migration.
      if ((native && uid !== PAYMENT_FOLLOWUP_DIGEST_WORKER_UID) || !canRun())
        return { ok: true, skipped: "paused_or_unrecognised_schedule" };
      config = await repo.readSettings();
      if (!config || !(await current(config, uid)))
        return { ok: true, skipped: "paused_or_unrecognised_schedule" };
      const now = deps.now();
      await repo.recordRun(config, now);
      const window = paymentFollowupDigestWindow(now);
      if (!window.eligible)
        return { ok: true, skipped: "outside_london_weekday_window" };
      const initial = buildPaymentFollowupDigestPlans(
        await scan(config.configuredById!),
        (await deps.loadOwners()).owners,
        window.date
      );
      for (const candidate of initial) {
        if (!(await current(config, uid))) {
          failure = DIGEST_ERRORS.paused;
          break;
        }
        // Re-select current scope before every send: closed/reassigned cases are not frozen mail authority.
        const refreshed = buildPaymentFollowupDigestPlans(
          await scan(config.configuredById!),
          (await deps.loadOwners()).owners,
          window.date
        ).find(plan => plan.recipientId === candidate.recipientId);
        if (!refreshed) {
          skipped++;
          continue;
        }
        const recipient = await repo.staff(candidate.recipientId);
        if (
          !eligibleEmail(recipient) ||
          (candidate.recipientId === 47 && recipient.role !== "super_admin")
        ) {
          failure = DIGEST_ERRORS.recipient;
          skipped++;
          continue;
        }
        requireRunning(); // Recipient and queue reads above may have yielded to a stop signal.
        const claim = await repo.claim(
          config,
          window.date,
          recipient,
          deps.now(),
          deps.token()
        );
        if (!claim) {
          skipped++;
          continue;
        }
        if (!canRun()) {
          await repo.finish(claim, "skipped", deps.now(), DIGEST_ERRORS.paused);
          failure = DIGEST_ERRORS.paused;
          skipped++;
          break;
        }
        const finalPlan = buildPaymentFollowupDigestPlans(
          await scan(config.configuredById!),
          (await deps.loadOwners()).owners,
          window.date
        ).find(plan => plan.recipientId === recipient.id);
        const notificationsPaused = await deps.notificationsPaused();
        const checkTime = deps.now();
        if (
          !finalPlan ||
          londonDate(checkTime) !== window.date ||
          !paymentFollowupDigestWindow(checkTime).eligible ||
          !(await current(config, uid)) ||
          !(await repo.guard(
            config,
            window.date,
            claim,
            recipient.id,
            checkTime
          )) ||
          !canRun()
        ) {
          await repo.finish(claim, "skipped", deps.now(), DIGEST_ERRORS.paused);
          failure = DIGEST_ERRORS.paused;
          skipped++;
          continue;
        }
        if (notificationsPaused) {
          // Definitely not sent: the transport has not been invoked. Never classify arbitrary provider text as definitive.
          await repo.finish(claim, "failed", deps.now(), DIGEST_ERRORS.failed);
          failure = DIGEST_ERRORS.failed;
          continue;
        }
        // Last synchronous check AFTER every asynchronous authority/claim guard.
        if (!canRun()) {
          await repo.finish(claim, "skipped", deps.now(), DIGEST_ERRORS.paused);
          failure = DIGEST_ERRORS.paused;
          skipped++;
          break;
        }
        // Guard committed claim immediately before external effect. No userId: staff mail must not be routed through agent correspondence.
        let result: EmailSendResult | undefined;
        try {
          result = await deps.sendEmail(
            {
              toEmail: claim.email,
              toName: "JLT administrator",
              subject: `Payment follow-up summary — ${window.date}`,
              html: paymentFollowupDigestHtml(finalPlan.counts),
              triggerKey: "payment_followup_digest",
              idempotencyKey: `payment-followup-${window.date}-${recipient.id}-summary`,
            },
            canRun
          );
        } catch {
          /* Rejected transport may already have been accepted. Never retry. */
        }
        if (
          result?.success === true &&
          typeof result.providerMessageId === "string" &&
          !!result.providerMessageId.trim()
        ) {
          await repo.finish(claim, "accepted", deps.now(), null);
          sent++;
        } else {
          // EmailSendResult does not carry definitive non-acceptance authority. All unsuccessful transport results require review.
          await repo.finish(claim, "review", deps.now(), DIGEST_ERRORS.review);
          failure = DIGEST_ERRORS.review;
        }
      }
      // Existing review/failed claims remain visible, even on later deduped successful checks.
      const unresolved = await repo.deliveryCounts();
      if (
        !failure &&
        (unresolved.review ?? 0) +
          (unresolved.sending ?? 0) +
          (unresolved.failed ?? 0) >
          0
      )
        failure = DIGEST_ERRORS.review;
      await repo.recordRun(config, deps.now(), failure, !failure);
      return { ok: !failure, accepted: sent, skipped, error: failure };
    } catch (error) {
      const message =
        error instanceof Error && error.message === DIGEST_ERRORS.cap
          ? DIGEST_ERRORS.cap
          : error instanceof Error && error.message === DIGEST_ERRORS.paused
            ? DIGEST_ERRORS.paused
            : DIGEST_ERRORS.run;
      if (config) {
        try {
          await repo.recordRun(config, deps.now(), message);
        } catch {
          /* Durable sending claims remain non-retryable. */
        }
      }
      return { ok: false, accepted: sent, skipped, error: message };
    }
  }
  return { status, configure, run };
}

function sameConfiguration(left: Settings, right: Settings): boolean {
  return (
    left.configuredById === right.configuredById &&
    left.configuredAt?.getTime() === right.configuredAt?.getTime()
  );
}
function changed(result: unknown): boolean {
  return (
    Number(
      (Array.isArray(result) ? result[0] : (result as any))?.affectedRows ?? 0
    ) > 0
  );
}
/** Production adapter: all claims commit before mail, unique key is the final concurrency guard. */
export function createPaymentFollowupDigestRepository(): DigestRepository {
  async function db() {
    const database = await getDb();
    if (!database) throw new Error("Database unavailable");
    return database;
  }
  async function transaction<T>(work: (tx: any) => Promise<T>): Promise<T> {
    return (await db()).transaction(work, { isolationLevel: "read committed" });
  }
  async function row(tx: any, lock = false): Promise<Settings | null> {
    const query = tx
      .select()
      .from(settingsTable)
      .where(eq(settingsTable.id, 1))
      .limit(1);
    const result = await (lock ? query.for("update") : query);
    return result[0] ?? null;
  }
  const configWhere = (config: Settings) =>
    and(
      eq(settingsTable.id, 1),
      eq(settingsTable.configuredById, config.configuredById!),
      eq(settingsTable.configuredAt, config.configuredAt!)
    );
  const active = async (tx: any, config: Settings) => {
    const fresh = await row(tx, true);
    if (
      !fresh?.enabled ||
      fresh.scheduleCronTaskUid !== config.scheduleCronTaskUid ||
      !sameConfiguration(fresh, config)
    )
      return false;
    const [actor] = await tx
      .select()
      .from(users)
      .where(eq(users.id, config.configuredById!))
      .limit(1)
      .for("update");
    return activeAdmin(actor) && actor.role === "super_admin";
  };
  return {
    readSettings: async () => row(await db()),
    staff: async id => {
      const [person] = await (
        await db()
      )
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          role: users.role,
          isActive: users.isActive,
        })
        .from(users)
        .where(eq(users.id, id))
        .limit(1);
      return person ?? null;
    },
    beginConfiguration: (actorId, now) =>
      transaction(async tx => {
        await tx
          .insert(settingsTable)
          .values({ id: 1, enabled: false })
          .onDuplicateKeyUpdate({ set: { id: 1 } });
        const previous = (await row(tx, true))!;
        const [actor] = await tx
          .select()
          .from(users)
          .where(eq(users.id, actorId))
          .limit(1)
          .for("update");
        if (!activeAdmin(actor) || actor.role !== "super_admin")
          throw new Error("Authority changed");
        // SQL timestamp precision is seconds; monotonic revision prevents pause/re-enable ABA races.
        const configuredAt = new Date(
          Math.max(
            Math.floor(now.getTime() / 1000) * 1000,
            (previous.configuredAt?.getTime() ?? 0) + 1000
          )
        );
        await tx
          .update(settingsTable)
          .set({
            enabled: false,
            configuredById: actorId,
            configuredAt,
            lastError: null,
          })
          .where(eq(settingsTable.id, 1));
        return {
          previous,
          current: {
            ...previous,
            enabled: false,
            configuredById: actorId,
            configuredAt,
            lastError: null,
          },
        };
      }),
    enableConfiguration: (config, uid) =>
      transaction(async tx => {
        const fresh = await row(tx, true);
        if (!fresh || !sameConfiguration(fresh, config)) return false;
        const [actor] = await tx
          .select()
          .from(users)
          .where(eq(users.id, config.configuredById!))
          .limit(1)
          .for("update");
        if (!activeAdmin(actor) || actor.role !== "super_admin") return false;
        return changed(
          await tx
            .update(settingsTable)
            .set({
              enabled: true,
              scheduleCronTaskUid: uid,
              lastError: null,
              ...(uid === PAYMENT_FOLLOWUP_DIGEST_WORKER_UID &&
              fresh.scheduleCronTaskUid !== uid
                ? { lastRunAt: null, lastSuccessAt: null }
                : {}),
            })
            .where(configWhere(config))
        );
      }),
    recordSetupError: async (config, failure) => {
      return changed(
        await (
          await db()
        )
          .update(settingsTable)
          .set({ enabled: false, lastError: setupFailureNotice(failure) })
          .where(configWhere(config))
      );
    },
    recordRun: async (config, now, error, success) => {
      await (
        await db()
      )
        .update(settingsTable)
        .set({
          lastRunAt: now,
          ...(error !== undefined ? { lastError: error } : {}),
          ...(success ? { lastSuccessAt: now } : {}),
        })
        .where(configWhere(config));
    },
    deliveryCounts: async () => {
      const result = await (
        await db()
      )
        .select({
          status: deliveriesTable.status,
          count: sql<number>`count(*)`,
        })
        .from(deliveriesTable)
        .where(
          sql`${deliveriesTable.status} IN ('sending', 'review', 'failed') OR ${deliveriesTable.digestDate} = ${londonDate(new Date())}`
        )
        .groupBy(deliveriesTable.status);
      return Object.fromEntries(
        result.map(item => [item.status, Number(item.count)])
      );
    },
    claim: (config, date, recipient, now, token) =>
      transaction(async tx => {
        if (!(await active(tx, config))) return null;
        const [person] = await tx
          .select()
          .from(users)
          .where(eq(users.id, recipient.id))
          .limit(1)
          .for("update");
        if (
          !eligibleEmail(person) ||
          person.email !== recipient.email ||
          (person.id === 47 && person.role !== "super_admin")
        )
          return null;
        await tx
          .insert(deliveriesTable)
          .values({
            digestDate: date,
            recipientId: person.id,
            recipientEmail: person.email!,
            kind: "summary",
            status: "pending",
            attempts: 0,
          })
          .onDuplicateKeyUpdate({ set: { kind: "summary" } });
        const [delivery]: Delivery[] = await tx
          .select()
          .from(deliveriesTable)
          .where(
            and(
              eq(deliveriesTable.digestDate, date),
              eq(deliveriesTable.recipientId, person.id),
              eq(deliveriesTable.kind, "summary")
            )
          )
          .limit(1)
          .for("update");
        if (!delivery) throw new Error("Claim unavailable");
        if (
          delivery.status === "sending" &&
          delivery.lockedUntil &&
          delivery.lockedUntil.getTime() <= now.getTime()
        ) {
          await tx
            .update(deliveriesTable)
            .set({ status: "review", lastError: DIGEST_ERRORS.review })
            .where(eq(deliveriesTable.id, delivery.id));
          return null; // Expiry is review, NEVER a reclaim.
        }
        if (
          !["pending", "failed"].includes(delivery.status) ||
          delivery.attempts >= 3
        )
          return null;
        const claimed = await tx
          .update(deliveriesTable)
          .set({
            status: "sending",
            attempts: delivery.attempts + 1,
            lockToken: token,
            lockedUntil: new Date(now.getTime() + 10 * 60_000),
            recipientEmail: person.email,
            lastError: null,
          })
          .where(
            and(
              eq(deliveriesTable.id, delivery.id),
              eq(deliveriesTable.status, delivery.status)
            )
          );
        if (!changed(claimed)) return null;
        return { id: delivery.id, token, email: person.email! };
      }),
    guard: (config, date, claim, recipientId, now) =>
      transaction(async tx => {
        if (!(await active(tx, config))) return false;
        const [person] = await tx
          .select()
          .from(users)
          .where(eq(users.id, recipientId))
          .limit(1)
          .for("update");
        const [delivery]: Delivery[] = await tx
          .select()
          .from(deliveriesTable)
          .where(eq(deliveriesTable.id, claim.id))
          .limit(1)
          .for("update");
        return (
          eligibleEmail(person) &&
          person.email === claim.email &&
          (recipientId !== 47 || person.role === "super_admin") &&
          delivery?.digestDate === date &&
          delivery.recipientId === recipientId &&
          delivery.kind === "summary" &&
          delivery.status === "sending" &&
          delivery.lockToken === claim.token &&
          !!delivery.lockedUntil &&
          delivery.lockedUntil.getTime() > now.getTime()
        );
      }),
    finish: async (claim, status, now, error) => {
      const result = await (
        await db()
      )
        .update(deliveriesTable)
        .set({
          status,
          lastError: error,
          acceptedAt: status === "accepted" ? now : null,
          lockedUntil: null,
        })
        .where(
          and(
            eq(deliveriesTable.id, claim.id),
            eq(deliveriesTable.status, "sending"),
            eq(deliveriesTable.lockToken, claim.token)
          )
        );
      if (!changed(result)) throw new Error("Claim result unavailable");
    },
  };
}

// Contract exports confirmed in payment-followups.ts. Lazy wiring avoids procedure import cycles.
export function createPaymentFollowupDigestRuntime(
  options: { canRun?: () => boolean } = {}
) {
  return createPaymentFollowupDigestService({
    repository: createPaymentFollowupDigestRepository(),
    loadQueue: async (input, actorId) =>
      (await import("./payment-followups")).loadPaymentFollowupQueue(
        input,
        actorId
      ),
    loadOwners: async () =>
      (await import("./payment-followups")).loadPaymentFollowupOwners(),
    sendEmail: sendDirectEmail,
    notificationsPaused: areNotificationsPaused,
    scheduler: paymentFollowupDigestScheduler, // Legacy adapter is never invoked in native mode.
    setupAvailable: paymentFollowupDigestWorkerReady,
    executionMode: "railway_worker",
    canRun: options.canRun,
    now: () => new Date(),
    token: randomUUID,
  });
}
export const paymentFollowupDigestService =
  createPaymentFollowupDigestRuntime();
