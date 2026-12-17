import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { getDb } from "./db";
import {
  gcMandates,
  gcSubscriptions,
  membershipPaymentInbox,
  membershipPaymentControl,
  membershipPaymentFees,
  users,
} from "../drizzle/schema";
import {
  recordMembershipPaymentEvent,
  processMembershipPaymentAccount,
  processMembershipPaymentOutbox,
} from "./membership-payment-service";
import { createPaymentEvent } from "./gocardless-db";
import { parseGoCardlessMandateStatus } from "../shared/gocardless-mandate-status";
import { withGoCardlessEmailLinkLock } from "./gocardless-email-link-lock";
import { assertAgentNotMerged } from "./agent-merge-identity";
import {
  resolveMembershipPaymentOwner,
  validateMembershipPaymentIdentity,
} from "./membership-payment-owner";
import {
  MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX,
  parseMembershipEnforcementDecisionRow,
} from "./membership-payment-enforcement-decision";

export type MembershipProviderEvent = {
  id: string;
  action: string;
  resource_type: string;
  created_at: string;
  links: { payment?: string; mandate?: string; subscription?: string };
  details?: {
    description?: string;
    cause?: string;
    will_attempt_retry?: boolean;
  };
};
type ProviderPayment = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  links?: { subscription?: string; mandate?: string };
  metadata?: Record<string, string>;
};
const paymentActions = new Set([
  "failed",
  "charged_back",
  "confirmed",
  "paid_out",
  "submitted",
  "resubmission_requested",
  "cancelled",
  "pending_submission",
]);
const providerBudget = new AsyncLocalStorage<{
  deadline: number;
  canRun: () => boolean;
}>();
function requireProcessingPermitted() {
  const budget = providerBudget.getStore();
  if (budget && (Date.now() >= budget.deadline || !budget.canRun()))
    throw new Error(
      "Membership reconciliation stopped or phase budget exhausted"
    );
}

export async function membershipProviderGet<T>(path: string): Promise<T> {
  const token = process.env.GOCARDLESS_ACCESS_TOKEN;
  if (!token) throw new Error("GoCardless access is not configured");
  const budget = providerBudget.getStore();
  const remaining = budget ? budget.deadline - Date.now() : 25000;
  if (remaining <= 0 || (budget && !budget.canRun()))
    throw new Error(
      "Membership reconciliation stopped or phase budget exhausted"
    );
  const base =
    (process.env.GOCARDLESS_ENVIRONMENT ?? "live").toLowerCase() === "live"
      ? "https://api.gocardless.com"
      : "https://api-sandbox.gocardless.com";
  const response = await fetch(base + path, {
    headers: {
      Authorization: `Bearer ${token}`,
      "GoCardless-Version": "2015-07-06",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(
      Math.max(1, Math.min(25000, Math.ceil(remaining)))
    ),
  });
  if (!response.ok)
    throw new Error(`GoCardless read failed: HTTP ${response.status}`);
  if (budget && (!budget.canRun() || Date.now() >= budget.deadline))
    throw new Error(
      "Membership reconciliation stopped or phase budget exhausted"
    );
  return (await response.json()) as T;
}

/** Persist first. Mapping, counters and notifications are resumable work, not receipt. */
export async function receiveMembershipProviderEvent(
  event: MembershipProviderEvent,
  source: "webhook" | "reconciliation"
) {
  await receiveMembershipProviderEvents([event], source);
}

/** One durable insert per provider page; exact replays never reopen excluded or processed events. */
export async function receiveMembershipProviderEvents(
  events: MembershipProviderEvent[],
  source: "webhook" | "reconciliation"
) {
  if (!events.length) return;
  if (events.length > 500)
    throw new Error("Provider receipt page exceeds the supported batch size");
  const values = events.map(event => {
    if (
      !event.id ||
      !event.created_at ||
      !Number.isFinite(new Date(event.created_at).getTime())
    )
      throw new Error("Provider event ID and timestamp are required");
    return {
      eventId: event.id,
      paymentId: event.links?.payment ?? null,
      mandateId: event.links?.mandate ?? null,
      subscriptionId: event.links?.subscription ?? null,
      action:
        event.resource_type === "payments"
          ? event.action
          : `${event.resource_type}_${event.action}`,
      occurredAt: new Date(event.created_at),
      source,
      rawPayload: JSON.stringify(event),
      status: "pending",
    };
  });
  const db = await getDb();
  if (!db) throw new Error("Payment database unavailable");
  await db
    .insert(membershipPaymentInbox)
    .values(values)
    .onDuplicateKeyUpdate({
      set: { eventId: sql`${membershipPaymentInbox.eventId}` },
    });
}

export async function enrichMembershipProviderEvent(
  event: MembershipProviderEvent,
  source: "webhook" | "reconciliation"
) {
  return withGoCardlessEmailLinkLock(() =>
    enrichMembershipProviderEventLocked(event, source)
  );
}
// Durable receipt is independent; only ownership mapping and processing share
// the staff link/merge lock so a stale owner cannot be persisted during a merge.
async function enrichMembershipProviderEventLocked(
  event: MembershipProviderEvent,
  source: "webhook" | "reconciliation"
) {
  const db = await getDb();
  if (!db) throw new Error("Payment database unavailable");
  requireProcessingPermitted();
  if (event.resource_type === "subscriptions" && event.links?.subscription) {
    const rows = await db
      .select()
      .from(gcSubscriptions)
      .where(eq(gcSubscriptions.subscriptionId, event.links.subscription));
    if (rows.length) {
      const live = await membershipProviderGet<{
        subscriptions: { status: string };
      }>(`/subscriptions/${encodeURIComponent(event.links.subscription)}`);
      requireProcessingPermitted();
      await db
        .update(gcSubscriptions)
        .set({ status: live.subscriptions.status as any })
        .where(eq(gcSubscriptions.subscriptionId, event.links.subscription));
    }
    await db
      .update(membershipPaymentInbox)
      .set({ status: "ignored", processedAt: new Date(), lastError: null })
      .where(eq(membershipPaymentInbox.eventId, event.id));
    return null;
  }
  if (event.resource_type === "mandates" && event.links?.mandate) {
    // Current provider resource wins, not an old cancellation replay for a replacement.
    const rows = await db
      .select()
      .from(gcMandates)
      .where(eq(gcMandates.mandateId, event.links.mandate));
    if (rows.length) {
      const live = await membershipProviderGet<{
        mandates: { status: string };
      }>(`/mandates/${encodeURIComponent(event.links.mandate)}`);
      requireProcessingPermitted();
      const status = parseGoCardlessMandateStatus(live.mandates.status);
      await db
        .update(gcMandates)
        .set({ status })
        .where(eq(gcMandates.mandateId, event.links.mandate));
    }
    await db
      .update(membershipPaymentInbox)
      .set({
        status: "ignored",
        processedAt: new Date(),
        nextProcessingAt: null,
        lastError: null,
      })
      .where(eq(membershipPaymentInbox.eventId, event.id));
    return null;
  }
  if (event.resource_type !== "payments" || !paymentActions.has(event.action)) {
    await db
      .update(membershipPaymentInbox)
      .set({ status: "ignored", processedAt: new Date(), lastError: null })
      .where(eq(membershipPaymentInbox.eventId, event.id));
    return null;
  }
  validateMembershipPaymentIdentity({
    payment: { id: event.links?.payment as string },
    eventLinks: event.links,
  });
  const receipts = await db
    .select()
    .from(membershipPaymentInbox)
    .where(eq(membershipPaymentInbox.eventId, event.id))
    .limit(1);
  const receipt = receipts.find(row => row.eventId === event.id);
  if (receipt?.status === "ignored") return null;
  if (receipt?.status === "processed" && receipt.userId === null)
    throw new Error(
      "Unowned processed membership receipt; held for mapping review"
    );
  requireProcessingPermitted();
  const { payments: payment } = await membershipProviderGet<{
    payments: ProviderPayment;
  }>(`/payments/${encodeURIComponent(event.links.payment!)}`);
  requireProcessingPermitted();
  if (payment.id !== event.links.payment)
    throw new Error("Provider payment identity did not match the event");
  validateMembershipPaymentIdentity({ payment, eventLinks: event.links });
  const subscriptionId =
    payment.links?.subscription ?? event.links?.subscription;
  const assertReceiptIdentity = (mandateId?: string) => {
    if (
      receipt &&
      ((receipt.paymentId !== null && receipt.paymentId !== payment.id) ||
        (receipt.subscriptionId !== null &&
          receipt.subscriptionId !== subscriptionId) ||
        (mandateId &&
          receipt.mandateId !== null &&
          receipt.mandateId !== mandateId))
    )
      throw new Error(
        "Retained membership payment resource identity conflicts; held for mapping review"
      );
  };
  assertReceiptIdentity(payment.links?.mandate ?? event.links?.mandate);
  requireProcessingPermitted();
  // Genuine fee receipts remain excluded, but never reopen/reclassify a frozen membership receipt.
  const [fee] = await db
    .select()
    .from(membershipPaymentFees)
    .where(eq(membershipPaymentFees.paymentId, payment.id))
    .limit(1);
  if (fee || payment.metadata?.jlt_payment_kind === "membership_admin_fee") {
    if (receipt && receipt.userId !== null)
      throw new Error(
        "Mapped membership receipt cannot be reclassified as a fee; held for mapping review"
      );
    if (fee) {
      const state = ["confirmed", "paid_out"].includes(payment.status)
        ? "paid"
        : ["failed", "charged_back", "cancelled"].includes(payment.status)
          ? "failed"
          : "collection_pending";
      await db
        .update(membershipPaymentFees)
        .set({ status: state })
        .where(eq(membershipPaymentFees.id, fee.id));
    }
    await db
      .update(membershipPaymentInbox)
      .set({ status: "ignored", processedAt: new Date(), lastError: null })
      .where(
        and(
          eq(membershipPaymentInbox.eventId, event.id),
          isNull(membershipPaymentInbox.userId),
          or(
            eq(membershipPaymentInbox.status, "pending"),
            eq(membershipPaymentInbox.status, "failed")
          )
        )
      );
    return null;
  }
  // A mandate alone does not prove a payment is a monthly membership payment.
  const subscriptions = subscriptionId
    ? await db
        .select()
        .from(gcSubscriptions)
        .where(eq(gcSubscriptions.subscriptionId, subscriptionId))
    : [];
  requireProcessingPermitted();
  // Retain resource identity only: unresolved mapping never fabricates an owner,
  // amount, processed status, successful reconciliation or cleared error.
  const retainedMandateId = payment.links?.mandate ?? event.links?.mandate;
  if (
    subscriptionId &&
    (!event.links?.subscription ||
      event.links.subscription === subscriptionId) &&
    (!event.links?.mandate ||
      !payment.links?.mandate ||
      event.links.mandate === payment.links.mandate)
  ) {
    await db
      .update(membershipPaymentInbox)
      .set({
        subscriptionId,
        ...(retainedMandateId ? { mandateId: retainedMandateId } : {}),
      })
      .where(
        and(
          eq(membershipPaymentInbox.eventId, event.id),
          eq(membershipPaymentInbox.paymentId, payment.id),
          isNull(membershipPaymentInbox.userId),
          or(
            eq(membershipPaymentInbox.status, "pending"),
            eq(membershipPaymentInbox.status, "failed")
          ),
          or(
            isNull(membershipPaymentInbox.subscriptionId),
            eq(membershipPaymentInbox.subscriptionId, subscriptionId)
          ),
          ...(retainedMandateId
            ? [
                or(
                  isNull(membershipPaymentInbox.mandateId),
                  eq(membershipPaymentInbox.mandateId, retainedMandateId)
                ),
              ]
            : [])
        )
      );
  }
  const owner = await resolveMembershipPaymentOwner(
    { payment, eventLinks: event.links, subscriptions },
    {
      getSubscription: async id => {
        requireProcessingPermitted();
        const response = await membershipProviderGet<{
          subscriptions: {
            id: string;
            name?: string;
            interval_unit?: string;
            interval?: number;
            links?: { mandate?: string };
          };
        }>(`/subscriptions/${encodeURIComponent(id)}`);
        requireProcessingPermitted();
        return response.subscriptions;
      },
      getMandates: async id =>
        db.select().from(gcMandates).where(eq(gcMandates.mandateId, id)),
      getUser: async id => {
        const rows = await db
          .select()
          .from(users)
          .where(eq(users.id, id))
          .limit(1);
        return rows[0];
      },
      assertNotMerged: id => assertAgentNotMerged(id, true),
    }
  );
  requireProcessingPermitted();
  if (owner.kind === "non_membership") {
    await db
      .update(membershipPaymentInbox)
      .set({
        status: "ignored",
        processedAt: new Date(),
        nextProcessingAt: null,
        lastError: null,
      })
      .where(
        and(
          eq(membershipPaymentInbox.eventId, event.id),
          isNull(membershipPaymentInbox.userId),
          or(
            eq(membershipPaymentInbox.status, "pending"),
            eq(membershipPaymentInbox.status, "failed")
          )
        )
      );
    return null;
  }
  const { userId, mandateId, subscriptionId: verifiedSubscriptionId } = owner;
  assertReceiptIdentity(mandateId);
  if (
    receipt &&
    receipt.userId !== null &&
    (receipt.userId !== userId ||
      receipt.action !== event.action ||
      receipt.occurredAt.getTime() !== Date.parse(event.created_at))
  )
    throw new Error("Conflicting mapped membership event ID");
  if (
    ["failed", "charged_back"].includes(event.action) &&
    ["confirmed", "paid_out"].includes(payment.status)
  ) {
    // A delayed failure cannot suspend somebody whose same instalment has
    // already succeeded. Import actual provider evidence, never invent a
    // successful event from a current-status label or clear another month.
    const page = await membershipProviderGet<{
      events: MembershipProviderEvent[];
    }>(`/events?payment=${encodeURIComponent(payment.id)}&limit=500`);
    const recoveries = page.events?.filter(
      e =>
        e.resource_type === "payments" &&
        e.links?.payment === payment.id &&
        ["confirmed", "paid_out"].includes(e.action)
    );
    if (!recoveries?.length)
      throw new Error(
        "Payment is currently recovered but its matching recovery event is unavailable; held for review, no suspension applied"
      );
    requireProcessingPermitted();
    for (const recovered of recoveries)
      await recordMembershipPaymentEvent({
        eventId: recovered.id,
        userId,
        paymentId: payment.id,
        subscriptionId: verifiedSubscriptionId,
        mandateId,
        action: recovered.action,
        occurredAt: new Date(recovered.created_at),
        amountPence: payment.amount,
        currency: payment.currency,
        source,
        rawPayload: JSON.stringify(recovered),
      });
  }
  requireProcessingPermitted();
  await recordMembershipPaymentEvent({
    eventId: event.id,
    userId,
    paymentId: payment.id,
    subscriptionId: verifiedSubscriptionId,
    mandateId,
    action: event.action as any,
    occurredAt: new Date(event.created_at),
    amountPence: payment.amount,
    currency: payment.currency,
    willAttemptRetry: event.details?.will_attempt_retry ?? null,
    reason: event.details?.description ?? event.details?.cause ?? null,
    source,
    rawPayload: JSON.stringify(event),
  });
  // Keep the familiar audit timeline. This is not the processing/replay checkpoint.
  await createPaymentEvent({
    gocardlessEventId: event.id,
    userId,
    paymentId: payment.id,
    mandateId,
    eventType: `payments_${event.action}`,
    status: event.action,
    amount: payment.amount,
    currency: payment.currency,
    occurredAt: new Date(event.created_at),
    failureDescription: event.details?.description,
    failureReason: event.details?.cause,
    rawPayload: JSON.stringify(event),
  });
  requireProcessingPermitted();
  await processMembershipPaymentAccount(userId);
  return userId;
}

export async function recoverPendingMembershipEvents(
  limit = 100,
  deadline = Date.now() + 85000,
  canRun: () => boolean = () => true,
  beforeEvent?: () => Promise<void>
) {
  const db = await getDb();
  if (!db) throw new Error("Payment database unavailable");
  const bounded = Number.isFinite(limit)
    ? Math.max(0, Math.min(Math.floor(limit), 500))
    : 100;
  const rows = await db
    .select()
    .from(membershipPaymentInbox)
    .where(
      and(
        or(
          eq(membershipPaymentInbox.status, "pending"),
          eq(membershipPaymentInbox.status, "failed")
        ),
        or(
          isNull(membershipPaymentInbox.nextProcessingAt),
          lte(membershipPaymentInbox.nextProcessingAt, new Date())
        )
      )
    )
    // New work (NULL) precedes previously attempted work. Paused rows are given a
    // future eligibility time, not a false checkpoint, and cannot monopolise a batch.
    .orderBy(
      membershipPaymentInbox.nextProcessingAt,
      membershipPaymentInbox.occurredAt,
      membershipPaymentInbox.id
    )
    .limit(bounded);
  let completed = 0,
    errors = 0;
  for (const row of rows) {
    if (Date.now() >= deadline || !canRun()) break;
    // Reconciliation checks the DB token before every launch. A standalone
    // recovery caller retains the original signature/account/link locks.
    await beforeEvent?.();
    try {
      const event = JSON.parse(row.rawPayload) as MembershipProviderEvent;
      if (
        event.id !== row.eventId ||
        !event.created_at ||
        !Number.isFinite(Date.parse(event.created_at)) ||
        !["webhook", "reconciliation"].includes(row.source)
      )
        throw new Error(
          "Durable provider event identity, timestamp or source is invalid; held for review"
        );
      const owner = await providerBudget.run({ deadline, canRun }, () =>
        enrichMembershipProviderEvent(
          event,
          row.source as "webhook" | "reconciliation"
        )
      );
      if (owner === null)
        completed++; // Only explicit canonical exclusions return null.
      else {
        const [current] = await db
          .select()
          .from(membershipPaymentInbox)
          .where(eq(membershipPaymentInbox.id, row.id))
          .limit(1);
        if (!current || current.id !== row.id)
          throw new Error(
            "Durable payment processing checkpoint unavailable; held for review"
          );
        if (["processed", "ignored"].includes(current.status)) completed++;
        else {
          // The service deliberately leaves paused future work pending. Do not
          // erase failures, increment attempts, or declare notification completion.
          await db
            .update(membershipPaymentInbox)
            .set({ nextProcessingAt: new Date(Date.now() + 5 * 60 * 1000) })
            .where(
              and(
                eq(membershipPaymentInbox.id, row.id),
                or(
                  eq(membershipPaymentInbox.status, "pending"),
                  eq(membershipPaymentInbox.status, "failed")
                )
              )
            );
        }
      }
    } catch (error) {
      if (!canRun() || Date.now() >= deadline) break; // Interrupted work remains resumable, not a mapping failure.
      errors++;
      await db
        .update(membershipPaymentInbox)
        .set({
          status: "failed",
          processingAttempts: row.processingAttempts + 1,
          nextProcessingAt: new Date(
            Date.now() +
              Math.min(
                3600000,
                60000 * 2 ** Math.min(row.processingAttempts, 6)
              )
          ),
          lastError: String((error as Error).message).slice(0, 2000),
        })
        .where(
          and(
            eq(membershipPaymentInbox.id, row.id),
            or(
              eq(membershipPaymentInbox.status, "pending"),
              eq(membershipPaymentInbox.status, "failed")
            )
          )
        );
    }
  }
  const counts = await membershipRecoveryQueueCounts();
  return { completed, errors, ...counts };
}

export async function membershipRecoveryQueueCounts() {
  const db = await getDb();
  if (!db) throw new Error("Payment database unavailable");
  const [counts] = await db
    .select({
      pending: sql<number>`COALESCE(SUM(CASE WHEN ${membershipPaymentInbox.status} = 'pending' THEN 1 ELSE 0 END), 0)`,
      failed: sql<number>`COALESCE(SUM(CASE WHEN ${membershipPaymentInbox.status} = 'failed' THEN 1 ELSE 0 END), 0)`,
    })
    .from(membershipPaymentInbox)
    .where(
      or(
        eq(membershipPaymentInbox.status, "pending"),
        eq(membershipPaymentInbox.status, "failed")
      )
    );
  const pending = Number(counts?.pending ?? 0),
    failed = Number(counts?.failed ?? 0);
  if (
    !counts ||
    !Number.isSafeInteger(pending) ||
    !Number.isSafeInteger(failed) ||
    pending < 0 ||
    failed < 0 ||
    !Number.isSafeInteger(pending + failed)
  )
    throw new Error("Membership recovery queue counts unavailable");
  return { pending, failed, backlog: pending + failed };
}

export class MembershipRecoveryReviewError extends Error {
  constructor(
    public readonly progress: {
      completed: number;
      errors: number;
      pending: number;
      failed: number;
      backlog: number;
    }
  ) {
    super(
      `${progress.failed} payment events require recovery or mapping review; ${progress.pending} pending events remain. Initial recovery is not complete.`
    );
    this.name = "MembershipRecoveryReviewError";
  }
}

export const MEMBERSHIP_PAYMENT_SCAN_BUDGET_MS = 45000;
export const MEMBERSHIP_PAYMENT_RECOVERY_BUDGET_MS = 85000;
export const MEMBERSHIP_PAYMENT_DEFERRED_BUDGET_MS = 30000;
export const MEMBERSHIP_PAYMENT_OUTBOX_BUDGET_MS = 45000;
export interface MembershipPaymentReconciliationOptions {
  canRun?: () => boolean;
}

/** Railway/HTTP caller owns scheduling. Each phase gets a fresh launch budget;
 * no background timer, control activation, catch-up approval or provider mutation. */
export async function reconcileMembershipPayments(
  options: MembershipPaymentReconciliationOptions = {}
) {
  const db = await getDb();
  if (!db) throw new Error("Payment database unavailable");
  const started = new Date(),
    lockToken = randomUUID();
  const leaseUntil = new Date(started.getTime() + 10 * 60 * 1000);
  const permitted = () =>
    Date.now() < leaseUntil.getTime() && (options.canRun?.() ?? true);
  if (!permitted()) return { skipped: "worker_stopped" };
  await db
    .insert(membershipPaymentControl)
    .values({ id: 1, enabled: false })
    .onDuplicateKeyUpdate({ set: { id: 1 } });
  const lease = await db
    .update(membershipPaymentControl)
    .set({ syncLockToken: lockToken, syncLockedUntil: leaseUntil })
    .where(
      and(
        eq(membershipPaymentControl.id, 1),
        or(
          isNull(membershipPaymentControl.syncLockedUntil),
          lte(membershipPaymentControl.syncLockedUntil, started)
        )
      )
    );
  if (!(lease as any)[0]?.affectedRows)
    return { skipped: "another reconciliation is running" };
  let recovered:
    | Awaited<ReturnType<typeof recoverPendingMembershipEvents>>
    | undefined;
  let eventCount = 0,
    pages = 0;
  let notifications:
    | Awaited<ReturnType<typeof processMembershipPaymentOutbox>>
    | undefined;
  let primaryError: unknown;
  const ownedWhere = () =>
    and(
      eq(membershipPaymentControl.id, 1),
      eq(membershipPaymentControl.syncLockToken, lockToken),
      sql`${membershipPaymentControl.syncLockedUntil} > CURRENT_TIMESTAMP(3)`
    );
  const requireOwned = async () => {
    if (!permitted())
      throw new Error("Membership reconciliation stopped or lease expired");
    const renewed = await db
      .update(membershipPaymentControl)
      .set({ syncLockedUntil: leaseUntil })
      .where(ownedWhere());
    if (!(renewed as any)[0]?.affectedRows)
      throw new Error("Membership reconciliation lease lost");
  };
  try {
    const [control] = await db
      .select()
      .from(membershipPaymentControl)
      .where(eq(membershipPaymentControl.id, 1));
    if (!control) throw new Error("Payment control unavailable");
    const since = control.lastEventSyncAt
      ? new Date(control.lastEventSyncAt.getTime() - 24 * 60 * 60 * 1000)
      : new Date(started);
    if (!control.lastEventSyncAt) since.setUTCMonth(since.getUTCMonth() - 18);
    // A scan error never prevents durable rows/outbox from getting their own turn.
    try {
      const deadline = Date.now() + MEMBERSHIP_PAYMENT_SCAN_BUDGET_MS;
      await providerBudget.run({ deadline, canRun: permitted }, async () => {
        let cursor: string | null = null;
        const cursors = new Set<string>();
        do {
          await requireOwned();
          if (Date.now() >= deadline)
            throw new Error(
              "Incomplete event scan; recovery cursor not advanced"
            );
          const params = new URLSearchParams({
            limit: "500",
            "created_at[gte]": since.toISOString(),
            "created_at[lte]": started.toISOString(),
          });
          if (cursor) params.set("after", cursor);
          const page = await membershipProviderGet<{
            events: MembershipProviderEvent[];
            meta?: { cursors?: { after?: string | null } };
          }>(`/events?${params}`);
          if (!Array.isArray(page.events) || page.events.length > 500)
            throw new Error("Invalid provider event-list response");
          await requireOwned();
          const relevant = page.events.filter(event =>
            ["payments", "mandates", "subscriptions"].includes(
              event.resource_type
            )
          );
          await receiveMembershipProviderEvents(relevant, "reconciliation");
          eventCount += relevant.length;
          cursor = page.meta?.cursors?.after ?? null;
          pages++;
          if (
            cursor &&
            (typeof cursor !== "string" || cursors.has(cursor) || pages >= 100)
          )
            throw new Error(
              "Incomplete event pagination; recovery cursor not advanced"
            );
          if (cursor) cursors.add(cursor);
        } while (cursor);
        await requireOwned();
        if (Date.now() >= deadline)
          throw new Error(
            "Incomplete event scan; recovery cursor not advanced"
          );
        const checkpoint = await db
          .update(membershipPaymentControl)
          .set({ lastEventSyncAt: started })
          .where(ownedWhere());
        if (!(checkpoint as any)[0]?.affectedRows)
          throw new Error(
            "Membership reconciliation lease lost; recovery cursor not advanced"
          );
      });
    } catch (error) {
      primaryError = error;
    }
    try {
      await requireOwned();
      recovered = await recoverPendingMembershipEvents(
        250,
        Date.now() + MEMBERSHIP_PAYMENT_RECOVERY_BUDGET_MS,
        permitted,
        requireOwned
      );
    } catch (error) {
      primaryError ??= error;
    }
    // Already-processed future triggers can remain explicitly deferred. Discover
    // only that namespace/status; the account transaction validates the exact
    // user binding and post-activation trigger again. Never scan historical
    // threshold accounts or call the legacy batch helper that stamps health.
    if (control.enabled && control.activatedAt && recovered) {
      try {
        const deadline = Date.now() + MEMBERSHIP_PAYMENT_DEFERRED_BUDGET_MS;
        await requireOwned();
        // updatedAt is also the durable last queue-attempt time. Every attempted
        // candidate rotates, even malformed/failed work, so neither end can
        // permanently starve the middle of this bounded oldest-first queue.
        const selected = await db.execute(
          sql`SELECT datasetId,mode,ownerUserId,stateVersion,CASE WHEN OCTET_LENGTH(CAST(state AS CHAR)) <= ${8192} THEN state ELSE NULL END AS state FROM management_hq_datasets WHERE datasetId LIKE ${`${MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX}%`} AND mode = ${"live"} AND ownerUserId = ${0} AND JSON_UNQUOTE(JSON_EXTRACT(state,${"$.status"})) = ${"deferred"} ORDER BY updatedAt,datasetId LIMIT ${50}`
        );
        const rows = selected[0] as unknown as Array<{
          datasetId: string;
          mode: string;
          ownerUserId: number;
          stateVersion: number;
          state: unknown;
        }>;
        if (!Array.isArray(rows))
          throw new Error("Deferred enforcement read unavailable");
        for (const row of rows) {
          if (Date.now() >= deadline || !permitted()) break;
          try {
            await requireOwned();
            const memberId = Number(
              row.datasetId.slice(MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX.length)
            );
            if (!parseMembershipEnforcementDecisionRow(row, memberId))
              throw new Error(
                "Invalid deferred enforcement metadata; held for review"
              );
            await processMembershipPaymentAccount(memberId);
          } catch (error) {
            recovered.errors++;
            primaryError ??= error;
          } finally {
            try {
              await requireOwned();
              // Scheduling metadata only: never rewrite decision JSON, revision,
              // trigger, status or any approval/processing/success checkpoint.
              // Canonical service writes already touch updatedAt. A concurrent
              // revision is deliberately skipped, never touched by this attempt.
              const rotated = await db.execute(
                sql`UPDATE management_hq_datasets SET updatedAt = UTC_TIMESTAMP(3) WHERE datasetId = ${row.datasetId} AND mode = ${"live"} AND ownerUserId = ${0} AND stateVersion = ${row.stateVersion} AND EXISTS (SELECT 1 FROM membership_payment_control WHERE id = ${1} AND syncLockToken = ${lockToken} AND syncLockedUntil > CURRENT_TIMESTAMP(3))`
              );
              const affected = Number((rotated[0] as any)?.affectedRows);
              if (
                !Number.isSafeInteger(affected) ||
                affected < 0 ||
                affected > 1
              )
                throw new Error(
                  "Deferred enforcement queue rotation unavailable; held for review"
                );
              // A zero-row CAS can be a newer revision, but lease loss must not
              // be mistaken for successful rotation or healthy reconciliation.
              await requireOwned();
            } catch (error) {
              recovered.errors++;
              primaryError ??= error;
            }
          }
        }
        const remaining = await db.execute(
          sql`SELECT COUNT(*) AS pending FROM management_hq_datasets WHERE datasetId LIKE ${`${MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX}%`} AND mode = ${"live"} AND ownerUserId = ${0} AND JSON_UNQUOTE(JSON_EXTRACT(state,${"$.status"})) = ${"deferred"}`
        );
        const pending = Number(
          (remaining[0] as unknown as Array<{ pending: number }>)[0]?.pending
        );
        if (!Number.isSafeInteger(pending) || pending < 0)
          throw new Error("Deferred enforcement counts unavailable");
        recovered.pending += pending;
        recovered.backlog += pending;
      } catch (error) {
        primaryError ??= error;
      }
    }
    try {
      await requireOwned();
      // One bounded drain only. Existing outbox controls/claims guard dispatch;
      // never repeat uncertain notification attempts after a phase failure.
      if (!options.canRun)
        notifications = await processMembershipPaymentOutbox(50);
      else {
        const deadline = Date.now() + MEMBERSHIP_PAYMENT_OUTBOX_BUDGET_MS;
        notifications = { accepted: 0, failed: 0, ambiguous: 0, skipped: 0 };
        for (
          let attempt = 0;
          attempt < 50 && Date.now() < deadline && permitted();
          attempt++
        ) {
          await requireOwned();
          const drained = await processMembershipPaymentOutbox(1);
          for (const key of [
            "accepted",
            "failed",
            "ambiguous",
            "skipped",
          ] as const)
            notifications[key] += drained[key];
          // No candidate/paused work, or any failed/uncertain dispatch, ends this
          // invocation's drain. Never immediately retry that provider attempt.
          if (
            (!drained.accepted && !drained.failed && !drained.ambiguous) ||
            drained.failed ||
            drained.ambiguous
          )
            break;
        }
      }
      if (notifications.failed || notifications.ambiguous)
        throw new Error(
          "Membership queued notification processing requires review"
        );
    } catch (error) {
      primaryError ??= error;
    }
    await requireOwned();
    if (primaryError) throw primaryError;
    if (!recovered) throw new Error("Membership durable recovery unavailable");
    if (recovered.errors || recovered.failed)
      throw new MembershipRecoveryReviewError(recovered);
    if (recovered.pending) {
      const progress = await db
        .update(membershipPaymentControl)
        .set({ lastError: null })
        .where(ownedWhere());
      if (!(progress as any)[0]?.affectedRows)
        throw new Error("Membership reconciliation lease lost");
      return {
        status: "in_progress" as const,
        eventCount,
        pages,
        recovered,
        notifications,
        automationEnabled: control.enabled,
      };
    }
    const finished = await db
      .update(membershipPaymentControl)
      .set({ lastSuccessAt: new Date(), lastError: null })
      .where(ownedWhere());
    if (!(finished as any)[0]?.affectedRows)
      throw new Error("Membership reconciliation lease lost");
    return {
      status: "complete" as const,
      eventCount,
      pages,
      recovered,
      notifications,
      automationEnabled: control.enabled,
    };
  } catch (error) {
    // Preserve the actual original error, not an outbox replacement or implicit
    // ignored status. A worker may use attached counts without logging payloads.
    if (error instanceof Error && recovered && !("progress" in error))
      Object.defineProperty(error, "progress", { value: recovered });
    await db
      .update(membershipPaymentControl)
      .set({ lastError: String((error as Error).message).slice(0, 2000) })
      .where(ownedWhere());
    throw error;
  } finally {
    await db
      .update(membershipPaymentControl)
      .set({ syncLockToken: null, syncLockedUntil: null })
      .where(
        and(
          eq(membershipPaymentControl.id, 1),
          eq(membershipPaymentControl.syncLockToken, lockToken)
        )
      );
  }
}
