import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  agentCrmNotes,
  agentCrmProfiles,
  gcMandateReplacements,
  gcMandates,
  gcSubscriptions,
  joinSessions,
  users,
} from "../drizzle/schema";
import {
  getMonthlyAmount,
  MEMBERSHIP_TIERS,
  MEMBERSHIP_TYPES,
  TIER_LABELS,
  type MembershipTier,
  type MembershipType,
} from "../shared/membership";
import * as gc from "./gocardless";
import { assertAgentNotMerged } from "./agent-merge-identity";
import { withGoCardlessEmailLinkLock } from "./gocardless-email-link-lock";
import { hasManualJoiningFeeReceipt } from "./join-manual-receipt";
import {
  joinSubscriptionIdempotencyKey,
  joinSubscriptionStartDate,
  reconcileJoinDirectDebit,
  resolveJoinMonthlyAmount,
  type JoinDdSession,
  type JoinDirectDebitInput,
  type JoinDirectDebitResult,
} from "./join-direct-debit";

export type AdminMembershipDirectDebitInput = {
  userId: number;
  preferredPaymentDay: number;
  mandateId?: string;
};
export type AdminMembershipDirectDebitResult = JoinDirectDebitResult & {
  created?: boolean;
  startDate?: string;
  amount?: number;
  agentName?: string | null;
  agentEmail?: string | null;
};
type Agent = {
  id: number;
  role: string;
  isActive: boolean;
  portalStatus: string;
  name: string | null;
  email: string | null;
};
type Profile = {
  userId: number;
  membershipTier: string | null;
  agentStatus: string | null;
  paymentExempt: boolean;
};
type Mandate = typeof gcMandates.$inferSelect;
type Subscription = typeof gcSubscriptions.$inferSelect;
type LinkEvidence = {
  notes: Array<{ authorId: number; content: string }>;
  replacements: Array<{
    userId: number;
    replacementMandateId: string | null;
    status: string;
    completedAt: Date | null;
    initiatedById: number;
  }>;
};
type Snapshot = {
  user: Agent;
  profile: Profile;
  sessions: JoinDdSession[];
  mandates: Mandate[];
  subscriptions: Subscription[];
  evidence: LinkEvidence;
  mandateIds: string[];
  billingRequestIds: string[];
  subscriptionIds: string[];
  current: Mandate;
};
export interface AdminMembershipDirectDebitStore {
  getUser(id: number): Promise<Agent | undefined>;
  getProfile(id: number): Promise<Profile | undefined>;
  assertNotMerged(id: number): Promise<void>;
  getSessions(id: number, brq: string | null): Promise<JoinDdSession[]>;
  getMandates(
    id: number,
    mandateIds?: string[],
    billingRequestIds?: string[]
  ): Promise<Mandate[]>;
  getSubscriptions(
    id: number,
    mandateIds: string[],
    subscriptionIds: string[]
  ): Promise<Subscription[]>;
  getLinkEvidence(id: number, mandateId: string): Promise<LinkEvidence>;
  /** Recheck the entire local snapshot under SQL row locks, and await commit. No provider calls. */
  persist(
    snapshot: Snapshot,
    subscription: gc.GcSubscription,
    day: number
  ): Promise<void>;
  /** Production-only reader reuses the existing admission's database connection. */
  resolveMonthlyAmount?(
    session: JoinDdSession,
    profile: Profile
  ): Promise<number>;
}
export type AdminMembershipDirectDebitDependencies = {
  /** Production uses the existing bounded, cross-process identity admission, before SQL checkout. */
  withStore<T>(
    work: (store: AdminMembershipDirectDebitStore) => Promise<T>
  ): Promise<T>;
  provider: Pick<
    typeof gc,
    | "getMandate"
    | "getCustomerBankAccount"
    | "getSubscription"
    | "listSubscriptionsForCustomer"
    | "createSubscription"
  >;
  reconcileJoin(input: JoinDirectDebitInput): Promise<JoinDirectDebitResult>;
  today(): string;
  resolveMonthlyAmount?(
    session: JoinDdSession,
    profile: Profile
  ): Promise<number>;
};
const validId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id === id.trim();
const dateOnly = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const endedMandate = (status: string) =>
  ["cancelled", "failed", "expired", "consumed"].includes(status);
const endedSubscription = (status: string) =>
  ["cancelled", "finished"].includes(status);
const review = (reason: string): AdminMembershipDirectDebitResult => ({
  status: "review",
  reason,
});
const latest = (rows: Mandate[], id: number) =>
  rows
    .filter(row => row.userId === id)
    .sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id
    )[0];
function auditedLink(
  evidence: LinkEvidence,
  userId: number,
  mandateId: string,
  customer: string
) {
  if (
    evidence.replacements.some(
      row => row.userId !== userId || row.replacementMandateId !== mandateId
    )
  )
    return false;
  return (
    evidence.replacements.some(
      row =>
        ["active", "linked"].includes(row.status) &&
        row.completedAt instanceof Date &&
        Number.isFinite(row.completedAt.getTime()) &&
        row.initiatedById > 0
    ) ||
    evidence.notes.some(
      note =>
        note.authorId > 0 &&
        note.content.startsWith("GoCardless email link reviewed by staff: ") &&
        note.content.includes(
          `. Customer ${customer}; mandate ${mandateId} (`
        ) &&
        note.content.endsWith(
          "Existing provider references mirrored only; no new collection, subscription, notification or membership-status change was requested."
        )
    )
  );
}

/** Explicit staff action only. Automatic join completion continues to use its stricter reconciler. */
export function createAdminMembershipDirectDebit(
  deps: AdminMembershipDirectDebitDependencies
) {
  return async (
    input: AdminMembershipDirectDebitInput
  ): Promise<AdminMembershipDirectDebitResult> => {
    const prepared = await deps.withStore(
      async (
        store
      ): Promise<
        AdminMembershipDirectDebitResult | { join: JoinDirectDebitInput }
      > => {
        const { provider } = deps;
        if (
          !Number.isSafeInteger(input.userId) ||
          input.userId <= 0 ||
          !Number.isInteger(input.preferredPaymentDay) ||
          input.preferredPaymentDay < 1 ||
          input.preferredPaymentDay > 28 ||
          (input.mandateId !== undefined && !validId(input.mandateId))
        )
          return review("admin_subscription_input_invalid");
        const user = await store.getUser(input.userId);
        if (!user || user.id !== input.userId || user.role !== "agent")
          return review("existing_agent_required");
        await store.assertNotMerged(user.id);
        const profile = await store.getProfile(user.id);
        if (!profile || profile.userId !== user.id)
          return review("current_membership_missing");
        if (
          !user.isActive ||
          !["active", "onboarding"].includes(user.portalStatus) ||
          (profile.agentStatus && profile.agentStatus !== "active")
        )
          return review("membership_not_collectible");
        if (profile.paymentExempt)
          return { status: "exempt", reason: "membership_payment_exempt" };
        const initial = await store.getMandates(user.id);
        const current = latest(initial, user.id);
        if (
          !current ||
          (input.mandateId && input.mandateId !== current.mandateId)
        )
          return review("current_linked_mandate_required");
        const sessions = await store.getSessions(
          user.id,
          current.billingRequestId
        );
        if (sessions.some(session => session.userId !== user.id))
          return review("join_session_ownership_ambiguous");
        let manualReceipt = false;
        try {
          for (const session of sessions)
            manualReceipt =
              hasManualJoiningFeeReceipt(session) || manualReceipt;
        } catch {
          return review("manual_joining_fee_evidence_invalid");
        }
        const evidence = validId(current.mandateId)
          ? await store.getLinkEvidence(user.id, current.mandateId)
          : { notes: [], replacements: [] };
        const replacement = evidence.replacements.some(
          row =>
            row.userId === user.id &&
            row.replacementMandateId === current.mandateId &&
            ["active", "linked"].includes(row.status) &&
            row.completedAt instanceof Date &&
            Number.isFinite(row.completedAt.getTime()) &&
            row.initiatedById > 0
        );
        // A current ordinary join cannot bypass pending Bacs, fee or BRQ/user binding.
        // Release this admission before entering the join service's own admission.
        if (
          !manualReceipt &&
          !replacement &&
          validId(current.billingRequestId) &&
          sessions.some(
            session => session.billingRequestId === current.billingRequestId
          )
        ) {
          return {
            join: {
              userId: user.id,
              billingRequestId: current.billingRequestId,
              preferredPaymentDay: input.preferredPaymentDay,
            },
          };
        }
        if (!validId(current.mandateId) || current.status !== "active")
          return review("current_active_linked_bacs_required");
        const live = await provider.getMandate(current.mandateId);
        if (
          live.id !== current.mandateId ||
          live.scheme !== "bacs" ||
          live.status !== "active"
        )
          return review("current_live_active_bacs_required");
        let customer = live.links?.customer;
        if (live.links?.customer_bank_account) {
          if (!validId(live.links.customer_bank_account))
            return review("provider_customer_binding_mismatch");
          const bank = await provider.getCustomerBankAccount(
            live.links.customer_bank_account
          );
          if (
            bank.id !== live.links.customer_bank_account ||
            !validId(bank.links?.customer) ||
            (customer && customer !== bank.links.customer)
          )
            return review("provider_customer_binding_mismatch");
          customer = bank.links.customer;
        }
        if (!validId(customer))
          return review("provider_customer_binding_mismatch");
        if (!auditedLink(evidence, user.id, current.mandateId, customer))
          return review("audited_current_mandate_link_required");
        if (
          sessions.length > 1 ||
          sessions.some(
            session =>
              session.membershipTier !== profile.membershipTier ||
              !MEMBERSHIP_TYPES.includes(
                session.membershipType as MembershipType
              )
          )
        )
          return review("membership_policy_ambiguous");
        if (
          !MEMBERSHIP_TIERS.includes(profile.membershipTier as MembershipTier)
        )
          return review("membership_policy_ambiguous");
        // Legacy members without a join application have always used solo pricing.
        const type = (sessions[0]?.membershipType ?? "solo") as MembershipType;
        const resolveAmount =
          deps.resolveMonthlyAmount ?? store.resolveMonthlyAmount;
        const amount =
          sessions[0] && resolveAmount
            ? await resolveAmount(sessions[0], profile)
            : getMonthlyAmount(profile.membershipTier as MembershipTier, type);
        if (!Number.isSafeInteger(amount) || amount < 0)
          return review("membership_fee_amount_invalid");
        let inventory: gc.GcSubscription[];
        try {
          inventory = await provider.listSubscriptionsForCustomer(customer);
        } catch {
          return review("provider_subscription_inventory_unavailable");
        }
        if (
          !Array.isArray(inventory) ||
          inventory.some(
            sub =>
              !validId(sub.id) ||
              !validId(sub.links?.mandate) ||
              (sub.links?.customer && sub.links.customer !== customer)
          ) ||
          new Set(inventory.map(sub => sub.id)).size !== inventory.length
        )
          return review("provider_subscription_inventory_ambiguous");
        const firstSubscriptions = await store.getSubscriptions(
          user.id,
          [current.mandateId, ...inventory.map(sub => sub.links!.mandate!)],
          inventory.map(sub => sub.id)
        );
        const subscriptionIds = Array.from(
          new Set([
            ...inventory.map(sub => sub.id),
            ...firstSubscriptions
              .map(sub => sub.subscriptionId)
              .filter(validId),
          ])
        );
        const mandateIds = Array.from(
          new Set([
            current.mandateId,
            ...initial.map(row => row.mandateId).filter(validId),
            ...inventory.map(sub => sub.links!.mandate!),
            ...firstSubscriptions.map(sub => sub.mandateId),
          ])
        );
        const subscriptions = await store.getSubscriptions(
          user.id,
          mandateIds,
          subscriptionIds
        );
        const billingRequestIds = Array.from(
          new Set(
            [
              current.billingRequestId,
              ...sessions.map(session => session.billingRequestId),
            ].filter(validId)
          )
        );
        const mandates = await store.getMandates(
          user.id,
          mandateIds,
          billingRequestIds
        );
        if (
          latest(mandates, user.id)?.id !== current.id ||
          mandates.some(row => row.userId !== user.id) ||
          mandates.filter(row => row.mandateId === current.mandateId).length !==
            1 ||
          mandates.some(
            row => row.id !== current.id && !endedMandate(row.status)
          )
        )
          return review("local_mandate_ownership_or_history_conflict");
        const savedIds = subscriptions.map(sub => sub.subscriptionId);
        if (
          subscriptions.some(
            sub => sub.userId !== user.id || !validId(sub.subscriptionId)
          ) ||
          new Set(savedIds).size !== savedIds.length
        )
          return review("local_subscription_ownership_or_identity_conflict");
        for (const saved of subscriptions) {
          if (
            !["active", "paused", "cancelled", "finished"].includes(
              saved.status
            )
          )
            return review("local_subscription_status_unknown");
          let sub: gc.GcSubscription;
          try {
            sub = await provider.getSubscription(saved.subscriptionId!);
          } catch {
            return review("saved_provider_subscription_unavailable");
          }
          if (
            sub.id !== saved.subscriptionId ||
            sub.links?.mandate !== saved.mandateId ||
            (sub.links?.customer && sub.links.customer !== customer) ||
            sub.status !== saved.status
          )
            return review("saved_provider_subscription_conflict");
          if (
            !endedSubscription(sub.status) &&
            (saved.mandateId !== current.mandateId ||
              !inventory.some(item => item.id === sub.id))
          )
            return review("saved_live_subscription_requires_review");
        }
        const ongoing = inventory.filter(sub => !endedSubscription(sub.status));
        if (ongoing.length > 1)
          return review("multiple_provider_subscriptions");
        const snapshot: Snapshot = {
          user,
          profile,
          sessions,
          mandates,
          subscriptions,
          evidence,
          mandateIds,
          billingRequestIds,
          subscriptionIds,
          current,
        };
        const exact = (sub: gc.GcSubscription) =>
          sub.status === "active" &&
          sub.links?.mandate === current.mandateId &&
          sub.amount === amount &&
          sub.currency === "GBP" &&
          sub.interval_unit === "monthly" &&
          sub.interval === 1 &&
          dateOnly(sub.start_date);
        if (ongoing.length) {
          const sub = ongoing[0];
          if (!exact(sub))
            return review("existing_subscription_requires_review");
          const alreadySaved = subscriptions.some(
            saved => saved.subscriptionId === sub.id
          );
          await store.persist(snapshot, sub, input.preferredPaymentDay);
          return {
            status: "ready",
            reason: alreadySaved
              ? "verified_existing_subscription"
              : "adopted_provider_subscription",
            subscriptionId: sub.id,
            mandateId: current.mandateId,
            startDate: sub.start_date,
            amount: sub.amount,
            created: false,
          };
        }
        if (subscriptions.some(sub => !endedSubscription(sub.status)))
          return review("saved_live_subscription_requires_review");
        if (!dateOnly(live.next_possible_charge_date))
          return {
            status: "pending",
            reason: "provider_charge_date_unavailable",
          };
        const feeDate = manualReceipt
          ? sessions[0].joiningFeePaidAt
          : current.joiningFeePaidAt;
        const startDate = joinSubscriptionStartDate(
          feeDate ?? new Date(`${deps.today()}T00:00:00Z`),
          input.preferredPaymentDay,
          deps.today(),
          live.next_possible_charge_date
        );
        let sub: gc.GcSubscription;
        try {
          sub = await provider.createSubscription({
            mandateId: current.mandateId,
            amountPence: amount,
            name: `JLT ${TIER_LABELS[profile.membershipTier as MembershipTier]} Membership`,
            startDate,
            dayOfMonth: input.preferredPaymentDay,
            idempotencyKey: joinSubscriptionIdempotencyKey(
              user.id,
              current.mandateId
            ),
          });
        } catch {
          return {
            status: "pending",
            reason: "provider_create_unconfirmed_retry_same_identity",
          };
        }
        if (
          !validId(sub.id) ||
          !exact(sub) ||
          (sub.links?.customer && sub.links.customer !== customer) ||
          sub.start_date !== startDate ||
          sub.day_of_month !== input.preferredPaymentDay
        )
          return review("created_subscription_response_mismatch");
        await store.persist(snapshot, sub, input.preferredPaymentDay);
        return {
          status: "ready",
          reason: "created_verified_subscription",
          subscriptionId: sub.id,
          mandateId: current.mandateId,
          startDate,
          amount,
          created: true,
          agentName: user.name,
          agentEmail: user.email,
        };
      }
    );
    if (!("join" in prepared)) return prepared;
    const joined = await deps.reconcileJoin(prepared.join);
    if (
      joined.status !== "ready" ||
      joined.reason !== "created_verified_subscription" ||
      !joined.subscriptionId ||
      !joined.mandateId
    )
      return { ...joined, created: false };
    // The join service has committed. Read the exact persisted row, not a possibly older current subscription.
    return deps.withStore(async store => {
      const user = await store.getUser(input.userId);
      const rows = await store.getSubscriptions(
        input.userId,
        [joined.mandateId!],
        [joined.subscriptionId!]
      );
      const saved = rows.filter(
        row => row.subscriptionId === joined.subscriptionId
      );
      if (
        saved.length !== 1 ||
        saved[0].userId !== input.userId ||
        saved[0].mandateId !== joined.mandateId ||
        saved[0].status !== "active"
      )
        return review("created_subscription_persistence_unconfirmed");
      return {
        ...joined,
        created: true,
        startDate: saved[0].startDate,
        amount: saved[0].amount,
        agentName: user?.name,
        agentEmail: user?.email,
      };
    });
  };
}

function databaseStore(
  db: any,
  locked = false
): AdminMembershipDirectDebitStore {
  const read = (query: any) => (locked ? query.for("update") : query);
  const store: AdminMembershipDirectDebitStore = {
    getUser: async id =>
      (
        await read(
          db
            .select({
              id: users.id,
              role: users.role,
              isActive: users.isActive,
              portalStatus: users.portalStatus,
              name: users.name,
              email: users.email,
            })
            .from(users)
            .where(eq(users.id, id))
        )
      )[0],
    getProfile: async id =>
      (
        await read(
          db
            .select({
              userId: agentCrmProfiles.userId,
              membershipTier: agentCrmProfiles.membershipTier,
              agentStatus: agentCrmProfiles.agentStatus,
              paymentExempt: agentCrmProfiles.paymentExempt,
            })
            .from(agentCrmProfiles)
            .where(eq(agentCrmProfiles.userId, id))
        )
      )[0],
    resolveMonthlyAmount: (session, profile) =>
      resolveJoinMonthlyAmount(session, profile, db),
    assertNotMerged: id => assertAgentNotMerged(id, true),
    getSessions: (id, brq) =>
      read(
        db
          .select()
          .from(joinSessions)
          .where(
            or(
              eq(joinSessions.userId, id),
              ...(brq ? [eq(joinSessions.billingRequestId, brq)] : [])
            )
          )
          .orderBy(desc(joinSessions.id))
      ),
    getMandates: (id, ids = [], brqs = []) =>
      read(
        db
          .select()
          .from(gcMandates)
          .where(
            or(
              eq(gcMandates.userId, id),
              ...(ids.length ? [inArray(gcMandates.mandateId, ids)] : []),
              ...(brqs.length
                ? [inArray(gcMandates.billingRequestId, brqs)]
                : [])
            )
          )
          .orderBy(desc(gcMandates.createdAt), desc(gcMandates.id))
      ),
    getSubscriptions: (id, mandates, ids) =>
      read(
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
          )
          .orderBy(desc(gcSubscriptions.id))
      ),
    getLinkEvidence: async (id, mandateId) => ({
      notes: await read(
        db
          .select({
            authorId: agentCrmNotes.authorId,
            content: agentCrmNotes.content,
          })
          .from(agentCrmNotes)
          .where(eq(agentCrmNotes.agentUserId, id))
          .orderBy(desc(agentCrmNotes.id))
      ),
      replacements: await read(
        db
          .select({
            userId: gcMandateReplacements.userId,
            replacementMandateId: gcMandateReplacements.replacementMandateId,
            status: gcMandateReplacements.status,
            completedAt: gcMandateReplacements.completedAt,
            initiatedById: gcMandateReplacements.initiatedById,
          })
          .from(gcMandateReplacements)
          .where(eq(gcMandateReplacements.replacementMandateId, mandateId))
          .orderBy(desc(gcMandateReplacements.id))
      ),
    }),
    async persist(snapshot, sub, day) {
      await db.transaction(async (tx: any) => {
        const current = databaseStore(tx, true);
        const id = snapshot.user.id;
        const [archives] = await tx.execute(
          sql`SELECT sourceUserId FROM agent_record_merges WHERE sourceUserId = ${id} FOR UPDATE`
        );
        if (!Array.isArray(archives) || archives.length)
          throw new Error(
            "Merged archive cannot persist membership Direct Debit setup"
          );
        // SQL-only, locked checks include all relevant null/foreign owners and the newest mandate.
        for (const [before, after] of [
          [snapshot.user, await current.getUser(id)],
          [snapshot.profile, await current.getProfile(id)],
          [
            snapshot.sessions,
            await current.getSessions(id, snapshot.current.billingRequestId),
          ],
          [
            snapshot.mandates,
            await current.getMandates(
              id,
              snapshot.mandateIds,
              snapshot.billingRequestIds
            ),
          ],
          [
            snapshot.subscriptions,
            await current.getSubscriptions(
              id,
              snapshot.mandateIds,
              snapshot.subscriptionIds
            ),
          ],
          [
            snapshot.evidence,
            await current.getLinkEvidence(id, snapshot.current.mandateId!),
          ],
        ])
          if (JSON.stringify(before) !== JSON.stringify(after))
            throw new Error(
              "Membership Direct Debit ownership or status changed before persistence"
            );
        const saved = await readForUpdate(tx, sub.id);
        if (
          saved.length &&
          (saved.length !== 1 ||
            saved[0].userId !== id ||
            saved[0].mandateId !== snapshot.current.mandateId ||
            saved[0].status !== "active" ||
            saved[0].amount !== sub.amount ||
            saved[0].currency !== sub.currency ||
            saved[0].startDate !== sub.start_date ||
            saved[0].dayOfMonth !== sub.day_of_month)
        )
          throw new Error(
            "Saved subscription ownership, status or schedule requires review"
          );
        if (!saved.length)
          await tx
            .insert(gcSubscriptions)
            .values({
              userId: id,
              mandateId: snapshot.current.mandateId!,
              subscriptionId: sub.id,
              status: "active",
              amount: sub.amount,
              currency: sub.currency,
              startDate: sub.start_date,
              dayOfMonth: sub.day_of_month,
              nextChargeDate: sub.upcoming_payments?.[0]?.charge_date,
            });
        // Preserve an adopted instruction's original amount, date and collection day.
        await tx
          .update(gcMandates)
          .set({ preferredPaymentDay: sub.day_of_month ?? day })
          .where(
            and(
              eq(gcMandates.id, snapshot.current.id),
              eq(gcMandates.userId, id),
              eq(gcMandates.mandateId, snapshot.current.mandateId!)
            )
          );
      });
    },
  };
  return store;
}
const readForUpdate = (tx: any, subscriptionId: string) =>
  tx
    .select()
    .from(gcSubscriptions)
    .where(eq(gcSubscriptions.subscriptionId, subscriptionId))
    .for("update");

export async function createAdminMembershipSubscription(
  input: AdminMembershipDirectDebitInput
): Promise<AdminMembershipDirectDebitResult> {
  return createAdminMembershipDirectDebit({
    withStore: work =>
      withGoCardlessEmailLinkLock(db => work(databaseStore(db))),
    provider: gc,
    reconcileJoin: reconcileJoinDirectDebit,
    today: () => new Date().toISOString().slice(0, 10),
  })(input);
}
