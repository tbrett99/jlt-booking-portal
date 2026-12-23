import { and, eq, inArray, or } from "drizzle-orm";
import {
  agentCrmProfiles,
  gcMandates,
  gcSubscriptions,
  joinSessions,
  users,
} from "../drizzle/schema";
import {
  getMonthlyAmount,
  MEMBERSHIP_TIERS,
  MEMBERSHIP_TYPES,
  type MembershipTier,
  type MembershipType,
} from "../shared/membership";
import * as gc from "./gocardless";
import {
  hasManualJoiningFeeReceipt,
  type ManualJoiningFeeSession,
} from "./join-manual-receipt";
import { withGoCardlessEmailLinkLock } from "./gocardless-email-link-lock";
import { assertAgentNotMerged } from "./agent-merge-identity";
import { readMembershipFeeSchedule } from "./membership-fee-registry";
import {
  agreementFeeScheduleEqual,
  CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
  type AgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";

export type JoinDirectDebitInput = {
  userId: number;
  billingRequestId?: string;
  preferredPaymentDay?: number;
};
export type JoinDirectDebitResult = {
  status: "ready" | "pending" | "review" | "exempt";
  reason: string;
  subscriptionId?: string;
  mandateId?: string;
  changed?: boolean;
};
type User = {
  id: number;
  role: string;
  isActive: boolean;
  portalStatus: string;
};
type Profile = {
  userId: number;
  membershipTier: string | null;
  agentStatus: string | null;
  paymentExempt: boolean;
  preferredPaymentDay: number | null;
};
export type JoinDdSession = ManualJoiningFeeSession & {
  membershipTier: string | null;
  membershipType: string | null;
  mandateId: string | null;
  createdAt?: Date;
  signatureDataUrl?: string | null;
  signerName?: string | null;
  signerAddress?: string | null;
  contractTextSnapshot?: string | null;
};
export type JoinDdMandate = {
  id: number;
  userId: number | null;
  billingRequestId: string | null;
  mandateId: string | null;
  status: string;
  preferredPaymentDay: number | null;
};
export type JoinDdSubscription = {
  id: number;
  userId: number | null;
  mandateId: string;
  subscriptionId: string | null;
  status: string;
};
export interface JoinDirectDebitStore {
  getUser(id: number): Promise<User | undefined>;
  getProfile(id: number): Promise<Profile | undefined>;
  assertNotMerged(id: number): Promise<void>;
  getSessions(
    userId: number,
    billingRequestId?: string
  ): Promise<JoinDdSession[]>;
  getMandates(
    userId: number,
    billingRequestId: string,
    mandateIds?: string[]
  ): Promise<JoinDdMandate[]>;
  getSubscriptions(
    userId: number,
    mandateIds: string[],
    subscriptionIds: string[]
  ): Promise<JoinDdSubscription[]>;
  saveMandate(
    session: JoinDdSession,
    row: JoinDdMandate | undefined,
    mandateId: string | null,
    status: string,
    day: number
  ): Promise<void>;
  saveSubscription(
    userId: number,
    mandateId: string,
    subscription: gc.GcSubscription
  ): Promise<void>;
}
export type JoinDirectDebitProvider = Pick<
  typeof gc,
  | "getBillingRequest"
  | "getMandate"
  | "getCustomerBankAccount"
  | "getSubscription"
  | "listSubscriptionsForCustomer"
  | "createSubscription"
>;
export type JoinDirectDebitDependencies = {
  store: JoinDirectDebitStore;
  provider: JoinDirectDebitProvider;
  /** Must serialize the entire read/check/create/persist sequence, before SQL checkout. */
  serialize<T>(work: () => Promise<T>): Promise<T>;
  today(): string;
  /** Optional for pure callers: omitted preserves the existing constants and performs no registry/database I/O. */
  resolveMonthlyAmount?(
    session: JoinDdSession,
    profile: Pick<Profile, "membershipTier">
  ): Promise<number>;
};
const result = (
  status: JoinDirectDebitResult["status"],
  reason: string
): JoinDirectDebitResult => ({ status, reason });
const validId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id === id.trim();
const dateOnly = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** Original application time is the only registry anchor; signing/payment/resume never advance it. */
export async function resolveJoinSessionFeeSchedule(
  session: JoinDdSession,
  writer?: any
): Promise<AgreementFeeSchedule> {
  if (
    !(session.createdAt instanceof Date) ||
    !Number.isFinite(session.createdAt.getTime())
  )
    throw new Error(
      "Original signup fee date is unavailable; manual review required"
    );
  const resolved = await readMembershipFeeSchedule(session.createdAt, writer);
  if (!session.contractSignedAt && !session.signatureDataUrl) return resolved;
  const { getPreparedEvidenceBySource } = await import("./signed-agreements");
  const saved = await getPreparedEvidenceBySource("join", session.id, writer);
  if (
    saved &&
    (saved.source !== "join" ||
      saved.sourceId !== session.id ||
      (saved.userId !== null && saved.userId !== session.userId) ||
      saved.metadata.signerEmail !== session.email ||
      !(session.contractSignedAt instanceof Date) ||
      saved.metadata.signedAt !== session.contractSignedAt.toISOString() ||
      (session.signerName != null &&
        saved.metadata.signerName !== session.signerName) ||
      (session.signerAddress != null &&
        saved.metadata.signerAddress !== session.signerAddress))
  )
    throw new Error(
      "Signed signup fee evidence ownership could not be verified"
    );
  if (saved && session.signatureDataUrl) {
    const { createHash } = await import("node:crypto");
    const signatureHash = createHash("sha256")
      .update(
        Buffer.from(
          session.signatureDataUrl.replace(/^data:image\/png;base64,/, ""),
          "base64"
        )
      )
      .digest("hex");
    if (saved.metadata.signatureSha256 !== signatureHash)
      throw new Error("Signed signup signature could not be verified");
  }
  const managed = resolved.version !== CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION;
  // Historic v1/v2 agreements retain the actual existing billing constants, not their old display typo.
  // Managed future versions must match the immutable signed schedule exactly, never today's schedule.
  if (
    managed &&
    (!saved?.metadata.feeSchedule ||
      !agreementFeeScheduleEqual(saved.metadata.feeSchedule, resolved))
  )
    throw new Error(
      "Signed signup fee schedule does not match its original application version"
    );
  if (
    saved?.metadata.feeSchedule?.version === resolved.version &&
    !agreementFeeScheduleEqual(saved.metadata.feeSchedule, resolved)
  )
    throw new Error("Signed signup fee schedule could not be verified");
  return managed ? saved!.metadata.feeSchedule! : resolved;
}

/** Only managed future signup versions can depart from existing billing policy. No existing subscription is updated. */
export async function resolveJoinMonthlyAmount(
  session: JoinDdSession,
  profile: { membershipTier: string | null },
  writer?: any
): Promise<number> {
  if (
    !MEMBERSHIP_TIERS.includes(profile.membershipTier as MembershipTier) ||
    session.membershipTier !== profile.membershipTier ||
    !MEMBERSHIP_TYPES.includes(session.membershipType as MembershipType)
  )
    throw new Error("Membership fee policy is ambiguous");
  if (
    !(session.createdAt instanceof Date) ||
    !Number.isFinite(session.createdAt.getTime())
  )
    throw new Error(
      "Original signup fee date is unavailable; manual review required"
    );
  const original = await readMembershipFeeSchedule(session.createdAt, writer);
  // Historical evidence (including a v1 display typo) is not retroactively subjected to new billing checks.
  if (original.version === CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION)
    return getMonthlyAmount(
      profile.membershipTier as MembershipTier,
      session.membershipType as MembershipType
    );
  const schedule = await resolveJoinSessionFeeSchedule(session, writer);
  const price = schedule.prices.find(
    row => row.membershipType === session.membershipType
  )!;
  return profile.membershipTier === "first_class"
    ? price.firstClassMonthlyPence
    : price.businessClassMonthlyPence;
}

/** UTC calendar calculation: never backdate or precede provider readiness / the 28-day joining-fee period. */
export function joinSubscriptionStartDate(
  feeDate: Date,
  day: number,
  today: string,
  nextPossible: string
): string {
  if (
    !(feeDate instanceof Date) ||
    !Number.isFinite(feeDate.getTime()) ||
    !dateOnly(today) ||
    !dateOnly(nextPossible) ||
    !Number.isInteger(day) ||
    day < 1 ||
    day > 28
  )
    throw new Error("Invalid collection date policy");
  const fee = new Date(`${feeDate.toISOString().slice(0, 10)}T00:00:00Z`);
  fee.setUTCDate(fee.getUTCDate() + 28);
  const earliest = [fee.toISOString().slice(0, 10), today, nextPossible]
    .sort()
    .at(-1)!;
  const lower = new Date(`${earliest}T00:00:00Z`);
  let candidate = new Date(
    Date.UTC(lower.getUTCFullYear(), lower.getUTCMonth(), day)
  );
  if (candidate.toISOString().slice(0, 10) < earliest)
    candidate = new Date(
      Date.UTC(lower.getUTCFullYear(), lower.getUTCMonth() + 1, day)
    );
  return candidate.toISOString().slice(0, 10);
}
export const joinSubscriptionIdempotencyKey = (
  userId: number,
  mandateId: string
) => `jlt-join-dd-v1-${userId}-${mandateId}`;

async function mandateCustomer(
  provider: JoinDirectDebitProvider,
  mandate: gc.GcMandate
): Promise<string | undefined> {
  let customer = mandate.links?.customer;
  if (mandate.links?.customer_bank_account) {
    const bank = await provider.getCustomerBankAccount(
      mandate.links.customer_bank_account
    );
    if (
      bank.id !== mandate.links.customer_bank_account ||
      !validId(bank.links?.customer)
    )
      return undefined;
    if (customer && customer !== bank.links.customer) return undefined;
    customer = bank.links.customer;
  }
  return validId(customer) ? customer : undefined;
}

/** The implementation is exercised with injected external I/O; no helper-under-test mocking is needed. */
export function createJoinDirectDebitReconciler(
  deps: JoinDirectDebitDependencies
) {
  return async (input: JoinDirectDebitInput): Promise<JoinDirectDebitResult> =>
    deps.serialize(async () => {
      const { store, provider } = deps;
      if (
        !Number.isSafeInteger(input.userId) ||
        input.userId <= 0 ||
        (input.billingRequestId !== undefined &&
          !validId(input.billingRequestId))
      )
        return result("review", "join_identity_invalid");
      const user = await store.getUser(input.userId);
      if (!user || user.id !== input.userId || user.role !== "agent")
        return result("review", "existing_agent_required");
      await store.assertNotMerged(user.id);
      const profile = await store.getProfile(user.id);
      if (!profile || profile.userId !== user.id)
        return result("review", "current_membership_missing");
      if (
        !user.isActive ||
        !["active", "onboarding"].includes(user.portalStatus) ||
        (profile.agentStatus && profile.agentStatus !== "active")
      )
        return result("review", "membership_not_collectible");
      if (profile.paymentExempt)
        return result("exempt", "membership_payment_exempt");
      const sessions = await store.getSessions(user.id, input.billingRequestId);
      const candidates = sessions.filter(s =>
        input.billingRequestId
          ? s.billingRequestId === input.billingRequestId
          : s.userId === user.id && validId(s.billingRequestId)
      );
      if (candidates.length !== 1 || candidates[0].userId !== user.id)
        return result("review", "join_session_ownership_ambiguous");
      const session = candidates[0];
      // An explicit stale delivery must not restart an old join while a newer or
      // second application for this same current member is pending/completed.
      if (sessions.some(s => s.userId === user.id && s.id !== session.id))
        return result("review", "multiple_current_join_applications");
      // Presence, including malformed evidence, blocks automated creation; validation remains strict.
      if (hasManualJoiningFeeReceipt(session))
        return result("review", "manual_joining_fee_manual_link_only");
      if (
        !validId(session.billingRequestId) ||
        !(session.joiningFeePaidAt instanceof Date) ||
        !Number.isFinite(session.joiningFeePaidAt.getTime())
      )
        return result("pending", "joining_fee_not_confirmed");
      if (
        !MEMBERSHIP_TIERS.includes(profile.membershipTier as MembershipTier) ||
        session.membershipTier !== profile.membershipTier ||
        !MEMBERSHIP_TYPES.includes(session.membershipType as MembershipType)
      )
        return result("review", "membership_policy_ambiguous");
      const brqId = session.billingRequestId;
      const rows = await store.getMandates(user.id, brqId);
      const exact = rows.filter(r => r.billingRequestId === brqId);
      if (
        exact.length > 1 ||
        exact.some(r => r.userId !== null && r.userId !== user.id)
      )
        return result("review", "billing_request_owner_conflict");
      const row = exact[0];
      const day =
        input.preferredPaymentDay ??
        profile.preferredPaymentDay ??
        row?.preferredPaymentDay ??
        1;
      if (!Number.isInteger(day) || day < 1 || day > 28)
        return result("review", "payment_day_invalid");
      const brq = await provider.getBillingRequest(brqId);
      if (brq.id !== brqId || brq.mandate_request?.scheme !== "bacs")
        return result("review", "billing_request_identity_or_scheme_mismatch");
      if (["cancelled", "failed", "expired"].includes(brq.status))
        return result("review", "billing_request_not_collectible");
      const nestedId = brq.mandate_request.links?.mandate;
      const linkedId = brq.links?.mandate_request_mandate;
      if (nestedId && linkedId && nestedId !== linkedId)
        return result("review", "billing_request_mandate_id_conflict");
      // Never use links.mandate: it may be the consumed Faster Payments joining-fee mandate.
      const bacsId = nestedId ?? linkedId;
      let customer = brq.links?.customer;
      let live: gc.GcMandate | undefined;
      if (bacsId) {
        if (!validId(bacsId)) return result("review", "bacs_identity_invalid");
        live = await provider.getMandate(bacsId);
        if (live.id !== bacsId || live.scheme !== "bacs")
          return result("review", "live_bacs_identity_or_scheme_mismatch");
        const boundCustomer = await mandateCustomer(provider, live);
        if (!boundCustomer || (customer && customer !== boundCustomer))
          return result("review", "provider_customer_binding_mismatch");
        customer = boundCustomer;
        if (live.links?.billing_request && live.links.billing_request !== brqId)
          return result("review", "provider_billing_request_binding_mismatch");
      }
      // Repair old fee-mandate contamination only on exact verified provider/customer ownership.
      for (const oldId of Array.from(
        new Set(
          [row?.mandateId, session.mandateId].filter(
            (id): id is string => !!id && id !== bacsId
          )
        )
      )) {
        const old = await provider.getMandate(oldId);
        if (
          old.id !== oldId ||
          old.scheme !== "faster_payments" ||
          !validId(customer) ||
          (await mandateCustomer(provider, old)) !== customer
        )
          return result("review", "existing_mandate_conflict");
        const oldSubs = await store.getSubscriptions(user.id, [oldId], []);
        if (oldSubs.some(s => s.mandateId === oldId))
          return result("review", "fee_mandate_has_saved_subscription");
      }
      if (!bacsId || !live) {
        await store.saveMandate(session, row, null, "pending", day);
        return result("pending", "bacs_authorisation_pending");
      }
      const owners = await store.getMandates(user.id, brqId, [bacsId]);
      if (
        owners.some(
          r =>
            r.mandateId === bacsId &&
            (r.userId !== user.id ||
              (r.billingRequestId && r.billingRequestId !== brqId))
        ) ||
        owners.some(
          r =>
            r.userId === user.id &&
            r.billingRequestId !== brqId &&
            r.mandateId &&
            r.mandateId !== bacsId &&
            !["cancelled", "failed", "expired", "consumed"].includes(r.status)
        )
      )
        return result("review", "bacs_mapping_owner_conflict");
      const statuses = [
        "pending_submission",
        "submitted",
        "active",
        "cancelled",
        "failed",
        "expired",
        "consumed",
        "blocked",
        "pending_customer_approval",
        "suspended_by_payer",
      ];
      if (!statuses.includes(live.status))
        return result("review", "live_bacs_status_unknown");
      await store.saveMandate(session, row, bacsId, live.status, day);
      if (live.status !== "active")
        return {
          ...result(
            [
              "cancelled",
              "failed",
              "expired",
              "consumed",
              "blocked",
              "suspended_by_payer",
            ].includes(live.status)
              ? "review"
              : "pending",
            "bacs_not_active"
          ),
          mandateId: bacsId,
        };
      const inventory = await provider.listSubscriptionsForCustomer(customer!);
      if (
        inventory.some(
          s =>
            !validId(s.id) ||
            !validId(s.links?.mandate) ||
            (s.links?.customer && s.links.customer !== customer)
        ) ||
        new Set(inventory.map(s => s.id)).size !== inventory.length
      )
        return result("review", "provider_subscription_inventory_ambiguous");
      const local = await store.getSubscriptions(
        user.id,
        [bacsId, ...inventory.map(s => s.links!.mandate!)],
        inventory.map(s => s.id)
      );
      const savedIds = local
        .map(s => s.subscriptionId)
        .filter((id): id is string => !!id);
      if (new Set(savedIds).size !== savedIds.length)
        return result("review", "duplicate_saved_subscription_identity");
      for (const saved of local) {
        if (saved.userId !== user.id)
          return result("review", "saved_subscription_owner_conflict");
        if (!saved.subscriptionId)
          return result("review", "saved_subscription_identity_missing");
        const sub = await provider.getSubscription(saved.subscriptionId);
        if (
          sub.id !== saved.subscriptionId ||
          sub.links?.mandate !== saved.mandateId
        )
          return result("review", "saved_provider_subscription_mismatch");
        if (
          !["cancelled", "finished"].includes(sub.status) &&
          (saved.mandateId !== bacsId || !inventory.some(s => s.id === sub.id))
        )
          return result("review", "existing_subscription_conflict");
      }
      const current = inventory.filter(
        s => !["cancelled", "finished"].includes(s.status)
      );
      if (current.length > 1)
        return result("review", "multiple_provider_subscriptions");
      const amount = deps.resolveMonthlyAmount
        ? await deps.resolveMonthlyAmount(session, profile)
        : getMonthlyAmount(
            profile.membershipTier as MembershipTier,
            session.membershipType as MembershipType
          );
      if (!Number.isSafeInteger(amount) || amount < 0)
        return result("review", "membership_fee_amount_invalid");
      if (current.length) {
        const sub = current[0];
        if (
          sub.status !== "active" ||
          sub.links?.mandate !== bacsId ||
          sub.amount !== amount ||
          sub.currency !== "GBP" ||
          sub.interval_unit !== "monthly" ||
          (sub.interval !== undefined && sub.interval !== 1) ||
          !dateOnly(sub.start_date)
        )
          return result("review", "existing_subscription_requires_review");
        const match = local.find(s => s.subscriptionId === sub.id);
        if (match && match.status !== "active")
          return result("review", "saved_subscription_status_requires_review");
        if (!match) await store.saveSubscription(user.id, bacsId, sub);
        return {
          status: "ready",
          reason: match
            ? "verified_existing_subscription"
            : "adopted_provider_subscription",
          subscriptionId: sub.id,
          mandateId: bacsId,
          changed: !match,
        };
      }
      if (local.some(s => ["active", "paused"].includes(s.status)))
        return result("review", "saved_live_subscription_requires_review");
      if (!dateOnly(live.next_possible_charge_date))
        return result("pending", "provider_charge_date_unavailable");
      const startDate = joinSubscriptionStartDate(
        session.joiningFeePaidAt,
        day,
        deps.today(),
        live.next_possible_charge_date
      );
      // A lost POST or SQL persistence response is never reported ready. A retry checks the full
      // provider inventory first and uses the SAME key for this user/BACS, never a fresh request.
      let sub: gc.GcSubscription;
      try {
        sub = await provider.createSubscription({
          mandateId: bacsId,
          amountPence: amount,
          name: "JLT Monthly Membership",
          startDate,
          dayOfMonth: day,
          idempotencyKey: joinSubscriptionIdempotencyKey(user.id, bacsId),
        });
      } catch {
        return {
          ...result(
            "pending",
            "provider_create_unconfirmed_retry_same_identity"
          ),
          mandateId: bacsId,
        };
      }
      if (
        !validId(sub.id) ||
        sub.links?.mandate !== bacsId ||
        (sub.links?.customer && sub.links.customer !== customer) ||
        sub.status !== "active" ||
        sub.amount !== amount ||
        sub.currency !== "GBP" ||
        sub.start_date !== startDate ||
        sub.day_of_month !== day ||
        sub.interval_unit !== "monthly" ||
        (sub.interval !== undefined && sub.interval !== 1)
      )
        return result("review", "created_subscription_response_mismatch");
      await store.saveSubscription(user.id, bacsId, sub);
      return {
        status: "ready",
        reason: "created_verified_subscription",
        subscriptionId: sub.id,
        mandateId: bacsId,
        changed: true,
      };
    });
}

function databaseStore(db: any): JoinDirectDebitStore {
  return {
    getUser: async id =>
      (await db.select().from(users).where(eq(users.id, id)))[0],
    getProfile: async id =>
      (
        await db
          .select()
          .from(agentCrmProfiles)
          .where(eq(agentCrmProfiles.userId, id))
      )[0],
    assertNotMerged: id => assertAgentNotMerged(id, true),
    getSessions: (id, brq) =>
      db
        .select()
        .from(joinSessions)
        .where(
          brq
            ? or(
                eq(joinSessions.userId, id),
                eq(joinSessions.billingRequestId, brq)
              )
            : eq(joinSessions.userId, id)
        ),
    getMandates: (id, brq, ids = []) =>
      db
        .select()
        .from(gcMandates)
        .where(
          or(
            eq(gcMandates.userId, id),
            eq(gcMandates.billingRequestId, brq),
            ...(ids.length ? [inArray(gcMandates.mandateId, ids)] : [])
          )
        ),
    getSubscriptions: (id, mandates, ids) =>
      db
        .select()
        .from(gcSubscriptions)
        .where(
          or(
            eq(gcSubscriptions.userId, id),
            ...(mandates.length
              ? [inArray(gcSubscriptions.mandateId, mandates)]
              : []),
            ...(ids.length
              ? [inArray(gcSubscriptions.subscriptionId, ids)]
              : [])
          )
        ),
    async saveMandate(session, row, mandateId, status, day) {
      // Short SQL-only transaction. No provider wait occurs inside it.
      await db.transaction(async (tx: any) => {
        const [current] = await tx
          .select()
          .from(joinSessions)
          .where(eq(joinSessions.id, session.id))
          .for("update");
        if (
          !current ||
          current.userId !== session.userId ||
          current.billingRequestId !== session.billingRequestId ||
          current.joiningFeeManualReceipt != null
        )
          throw new Error("Join ownership changed before persistence");
        const existing = await tx
          .select()
          .from(gcMandates)
          .where(eq(gcMandates.billingRequestId, session.billingRequestId!))
          .for("update");
        if (
          existing.length > 1 ||
          (row
            ? existing.length !== 1 ||
              existing[0].id !== row.id ||
              existing[0].userId !== row.userId ||
              existing[0].mandateId !== row.mandateId
            : existing.length !== 0)
        )
          throw new Error("Mandate ownership changed before persistence");
        const values = {
          userId: session.userId,
          mandateId,
          status,
          preferredPaymentDay: day,
          joiningFeePaidAt:
            existing[0]?.joiningFeePaidAt ?? session.joiningFeePaidAt,
        };
        if (row)
          await tx
            .update(gcMandates)
            .set(values)
            .where(
              and(
                eq(gcMandates.id, row.id),
                eq(gcMandates.billingRequestId, session.billingRequestId!)
              )
            );
        else
          await tx
            .insert(gcMandates)
            .values({
              ...values,
              billingRequestId: session.billingRequestId,
              billingRequestFlowId: session.billingRequestId,
            });
        await tx
          .update(joinSessions)
          .set({ mandateId })
          .where(eq(joinSessions.id, session.id));
      });
    },
    async saveSubscription(userId, mandateId, sub) {
      await db.transaction(async (tx: any) => {
        const saved = await tx
          .select()
          .from(gcSubscriptions)
          .where(eq(gcSubscriptions.subscriptionId, sub.id))
          .for("update");
        if (saved.length) {
          if (
            saved.length !== 1 ||
            saved[0].userId !== userId ||
            saved[0].mandateId !== mandateId
          )
            throw new Error("Subscription owner changed before persistence");
          if (saved[0].status !== "active")
            throw new Error(
              "Saved subscription status requires review before setup can be ready"
            );
          return;
        }
        await tx
          .insert(gcSubscriptions)
          .values({
            userId,
            mandateId,
            subscriptionId: sub.id,
            amount: sub.amount,
            currency: sub.currency,
            status: "active",
            startDate: sub.start_date,
            dayOfMonth: sub.day_of_month,
            nextChargeDate: sub.upcoming_payments?.[0]?.charge_date,
          });
      });
    },
  };
}

/** Production entry point for both the webhook and CRM self-onboarding. */
export async function reconcileJoinDirectDebit(
  input: JoinDirectDebitInput
): Promise<JoinDirectDebitResult> {
  // Existing global admission admits one caller BEFORE taking a single pooled lock
  // connection. It excludes staff identity changes across processes and bounds waiters;
  // no SQL transaction is held during GoCardless calls and login pool cannot be saturated.
  return withGoCardlessEmailLinkLock(db =>
    createJoinDirectDebitReconciler({
      store: databaseStore(db),
      provider: gc,
      serialize: work => work(),
      today: () => new Date().toISOString().slice(0, 10),
      resolveMonthlyAmount: (session, profile) =>
        resolveJoinMonthlyAmount(session, profile, db),
    })(input)
  );
}
