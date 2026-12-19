import { desc, eq, inArray, or } from "drizzle-orm";
import { gcMandates, gcSubscriptions } from "../drizzle/schema";
import {
  isEndedMembershipSubscriptionStatus,
  verifyMembershipSubscriptionSetup,
  type ProviderSetupSubscription,
} from "../shared/membership-subscription-setup";
import { getDb } from "./db";
import { getAgentCrmProfile } from "./agent-crm-db";
import { getGcMandateByUserId } from "./gocardless-db";
import { getMandate, getSubscription } from "./gocardless";

// Fetch one extra row so truncation never becomes absence/uniqueness evidence.
const LOCAL_SCAN_LIMIT = 100;
const validId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id === id.trim();

/** At most two provider GETs for this target. Never reconciles, creates or updates records/settings. */
export async function getVerifiedMembershipSubscriptionStatus(userId: number) {
  const db = await getDb();
  if (!db)
    throw new Error(
      "Membership setup status is unavailable: database not configured."
    );
  const [localMandate, profile] = await Promise.all([
    getGcMandateByUserId(userId),
    getAgentCrmProfile(userId),
  ]);
  // Inspect the user/current-mandate set, not just the newest instruction. Older
  // ended rows remain display history; they cannot conceal a current live row.
  const localRows = await db
    .select()
    .from(gcSubscriptions)
    .where(
      or(
        eq(gcSubscriptions.userId, userId),
        ...(localMandate?.mandateId
          ? [eq(gcSubscriptions.mandateId, localMandate.mandateId)]
          : [])
      )
    )
    .orderBy(desc(gcSubscriptions.createdAt), desc(gcSubscriptions.id))
    .limit(LOCAL_SCAN_LIMIT + 1);
  const ownRows = localRows.filter(row => row.userId === userId);
  const currentRows = ownRows.filter(
    row => row.mandateId === localMandate?.mandateId
  );
  const localSubscription =
    currentRows.find(row => !isEndedMembershipSubscriptionStatus(row.status)) ??
    currentRows[0] ??
    ownRows[0] ??
    null;
  const preferredPaymentDay =
    localMandate?.preferredPaymentDay ?? profile?.preferredPaymentDay ?? null;
  const verified = await verifyMembershipSubscriptionSetup(
    {
      userId,
      paymentExempt: profile?.paymentExempt ?? false,
      mandate: localMandate,
      subscription: localSubscription,
    },
    {
      getMandate,
      getSubscription: async id =>
        (await getSubscription(id)) as ProviderSetupSubscription,
    }
  );
  let setup = verified.setup;
  if (!profile?.paymentExempt && localMandate?.mandateId) {
    // Preserve current mandate owner checks. Expand subscription evidence to all
    // relevant IDs/mandates, including duplicate rows with foreign or null owners.
    const mandateOwners = await db
      .select({ userId: gcMandates.userId })
      .from(gcMandates)
      .where(eq(gcMandates.mandateId, localMandate.mandateId));
    const subscriptionIds = Array.from(
      new Set(localRows.map(row => row.subscriptionId).filter(validId))
    );
    const mandateIds = Array.from(
      new Set([
        localMandate.mandateId,
        ...localRows.map(row => row.mandateId).filter(validId),
      ])
    );
    const subscriptionEvidence = await db
      .select({
        subscriptionId: gcSubscriptions.subscriptionId,
        userId: gcSubscriptions.userId,
        mandateId: gcSubscriptions.mandateId,
        status: gcSubscriptions.status,
      })
      .from(gcSubscriptions)
      .where(
        or(
          eq(gcSubscriptions.userId, userId),
          inArray(gcSubscriptions.mandateId, mandateIds),
          ...(subscriptionIds.length
            ? [inArray(gcSubscriptions.subscriptionId, subscriptionIds)]
            : [])
        )
      )
      .limit(LOCAL_SCAN_LIMIT + 1);
    const ids = subscriptionEvidence.map(row => row.subscriptionId);
    const ongoing = subscriptionEvidence.filter(
      row => !isEndedMembershipSubscriptionStatus(row.status)
    );
    if (
      localRows.length > LOCAL_SCAN_LIMIT ||
      subscriptionEvidence.length > LOCAL_SCAN_LIMIT ||
      mandateOwners.some(row => row.userId !== userId) ||
      subscriptionEvidence.some(
        row =>
          row.userId !== userId ||
          !validId(row.subscriptionId) ||
          !validId(row.mandateId)
      ) ||
      new Set(ids).size !== ids.length ||
      ongoing.length > 1 ||
      (localSubscription
        ? !subscriptionEvidence.some(
            row =>
              row.subscriptionId === localSubscription.subscriptionId &&
              row.userId === localSubscription.userId &&
              row.mandateId === localSubscription.mandateId &&
              row.status === localSubscription.status
          )
        : subscriptionEvidence.length !== 0) ||
      ongoing.some(
        row =>
          row.mandateId !== localMandate.mandateId ||
          row.status !== "active" ||
          row.subscriptionId !== localSubscription?.subscriptionId ||
          localSubscription?.status !== "active"
      )
    ) {
      setup = {
        ...setup,
        status: "review",
        complete: false,
        canCreate: false,
        reason:
          "Current mandate or subscription has conflicting local ownership, identity or status evidence. Staff review required.",
      };
    }
  }
  return {
    ...setup,
    subscriptionId: setup.complete
      ? (localSubscription?.subscriptionId ?? undefined)
      : undefined,
    setup,
    mandateVerificationAvailable: verified.mandateVerified,
    subscriptionVerificationAvailable: verified.subscriptionVerified,
    mandate: localMandate
      ? {
          ...localMandate,
          preferredPaymentDay,
          localStatus: localMandate.status,
          status:
            verified.mandateVerified && verified.liveMandate
              ? verified.liveMandate.status
              : "unknown",
          scheme: verified.liveMandate?.scheme ?? null,
        }
      : null,
    // Ended target history is still displayed, never returned as completion ID.
    subscription: localSubscription
      ? {
          ...localSubscription,
          localStatus: localSubscription.status,
          status:
            verified.subscriptionVerified && verified.liveSubscription
              ? verified.liveSubscription.status
              : "unknown",
        }
      : null,
  };
}
