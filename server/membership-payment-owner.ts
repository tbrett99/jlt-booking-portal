export interface MembershipOwnerLinks {
  subscription?: string;
  mandate?: string;
}

export interface MembershipOwnerSubscription {
  subscriptionId: string | null;
  mandateId: string | null;
  userId: number | null;
}

export interface MembershipOwnerMandate {
  mandateId: string | null;
  userId: number | null;
}

export interface MembershipOwnerProviderSubscription {
  id: string;
  name?: string;
  interval_unit?: string;
  interval?: number;
  links?: { mandate?: string };
}

export interface MembershipPaymentOwnerInput {
  payment: { id: string; links?: MembershipOwnerLinks };
  eventLinks?: MembershipOwnerLinks & { payment?: string };
  /** All saved rows, not a first-row/positive-owner-only projection. */
  subscriptions?: readonly MembershipOwnerSubscription[];
}

export interface MembershipPaymentOwnerDeps {
  getSubscription: (
    subscriptionId: string
  ) => Promise<MembershipOwnerProviderSubscription | null | undefined>;
  /** Must read all exact-mandate rows, including null/zero-owned placeholders. */
  getMandates: (
    mandateId: string
  ) => Promise<readonly MembershipOwnerMandate[]>;
  getUser: (
    userId: number
  ) => Promise<{ id: number; role: string } | null | undefined>;
  /** Reject archives and fail closed if merge history cannot be verified. */
  assertNotMerged: (userId: number) => Promise<void>;
  /** Optional when the caller supplies the subscription rows in the input. */
  getSubscriptions?: (
    subscriptionId: string
  ) => Promise<readonly MembershipOwnerSubscription[]>;
}

export type MembershipPaymentOwnerResult =
  | {
      kind: "membership";
      userId: number;
      subscriptionId: string;
      mandateId: string;
    }
  | { kind: "non_membership" };

export type MembershipOwnerReviewCode =
  | "PAYMENT_IDENTITY_MISSING"
  | "PAYMENT_IDENTITY_MISMATCH"
  | "SUBSCRIPTION_IDENTITY_INVALID"
  | "SUBSCRIPTION_IDENTITY_CONFLICT"
  | "MANDATE_IDENTITY_INVALID"
  | "MANDATE_IDENTITY_CONFLICT"
  | "PROVIDER_SUBSCRIPTION_UNAVAILABLE"
  | "PROVIDER_SUBSCRIPTION_IDENTITY_MISMATCH"
  | "PROVIDER_SUBSCRIPTION_MANDATE_MISSING"
  | "PROVIDER_SUBSCRIPTION_CLASSIFICATION_UNKNOWN"
  | "LOCAL_SUBSCRIPTIONS_UNAVAILABLE"
  | "LOCAL_SUBSCRIPTION_MANDATE_CONFLICT"
  | "LOCAL_SUBSCRIPTION_OWNER_CONFLICT"
  | "MANDATES_UNAVAILABLE"
  | "MANDATE_OWNER_MISSING"
  | "MANDATE_OWNER_AMBIGUOUS"
  | "USER_UNAVAILABLE"
  | "MANDATE_OWNER_NOT_FOUND"
  | "USER_IDENTITY_MISMATCH"
  | "MANDATE_OWNER_NOT_AGENT";

/** Safe to persist as a mapping-review error: no names, emails, or transport secrets. */
export class MembershipOwnerReviewError extends Error {
  constructor(public readonly code: MembershipOwnerReviewCode) {
    super(
      `Membership subscription owner is missing or ambiguous; held for mapping review: ${code}`
    );
    this.name = "MembershipOwnerReviewError";
  }
}

function review(code: MembershipOwnerReviewCode): never {
  throw new MembershipOwnerReviewError(code);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function identity(value: unknown): value is string {
  // Never normalize provider identities into a match.
  return (
    typeof value === "string" && value.length > 0 && value === value.trim()
  );
}

function positiveOwner(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

async function read<T>(
  operation: () => Promise<T>,
  code: MembershipOwnerReviewCode
): Promise<T> {
  try {
    return await operation();
  } catch {
    // Do not leak provider bodies, SQL errors, email addresses, or credentials.
    return review(code);
  }
}

/**
 * Resolve historical payment identity only. All reads and the merge assertion
 * are injected; this module never fetches, writes, creates payments, selects
 * owners by customer/name/email, or decides current account access.
 */
export function validateMembershipPaymentIdentity(
  input: Pick<MembershipPaymentOwnerInput, "payment" | "eventLinks">
): void {
  if (!identity(input.payment?.id)) review("PAYMENT_IDENTITY_MISSING");
  if (input.payment.links !== undefined && !record(input.payment.links))
    review("SUBSCRIPTION_IDENTITY_INVALID");
  if (input.eventLinks !== undefined && !record(input.eventLinks))
    review("PAYMENT_IDENTITY_MISMATCH");
  if (
    input.eventLinks?.payment !== undefined &&
    input.eventLinks.payment !== input.payment.id
  )
    review("PAYMENT_IDENTITY_MISMATCH");

  const paymentSubscriptionId = input.payment.links?.subscription;
  const eventSubscriptionId = input.eventLinks?.subscription;
  for (const id of [paymentSubscriptionId, eventSubscriptionId]) {
    if (id !== undefined && !identity(id))
      review("SUBSCRIPTION_IDENTITY_INVALID");
  }
  if (
    paymentSubscriptionId !== undefined &&
    eventSubscriptionId !== undefined &&
    paymentSubscriptionId !== eventSubscriptionId
  )
    review("SUBSCRIPTION_IDENTITY_CONFLICT");

  const paymentMandateId = input.payment.links?.mandate;
  const eventMandateId = input.eventLinks?.mandate;
  for (const id of [paymentMandateId, eventMandateId]) {
    if (id !== undefined && !identity(id)) review("MANDATE_IDENTITY_INVALID");
  }
  if (
    paymentMandateId !== undefined &&
    eventMandateId !== undefined &&
    paymentMandateId !== eventMandateId
  )
    review("MANDATE_IDENTITY_CONFLICT");
}

export async function resolveMembershipPaymentOwner(
  input: MembershipPaymentOwnerInput,
  deps: MembershipPaymentOwnerDeps
): Promise<MembershipPaymentOwnerResult> {
  validateMembershipPaymentIdentity(input);
  const paymentSubscriptionId = input.payment.links?.subscription;
  const eventSubscriptionId = input.eventLinks?.subscription;
  const paymentMandateId = input.payment.links?.mandate;
  const eventMandateId = input.eventLinks?.mandate;

  const subscriptionId = paymentSubscriptionId ?? eventSubscriptionId;
  // A mandate alone cannot turn a joining/admin fee or other one-off into
  // a monthly membership obligation. Do not perform owner reads for one-offs.
  if (!subscriptionId) return { kind: "non_membership" };

  const providerSubscription = await read(
    () => deps.getSubscription(subscriptionId),
    "PROVIDER_SUBSCRIPTION_UNAVAILABLE"
  );
  if (!record(providerSubscription))
    review("PROVIDER_SUBSCRIPTION_UNAVAILABLE");
  if (providerSubscription.id !== subscriptionId)
    review("PROVIDER_SUBSCRIPTION_IDENTITY_MISMATCH");
  const mandateId = providerSubscription.links?.mandate;
  if (!identity(mandateId)) review("PROVIDER_SUBSCRIPTION_MANDATE_MISSING");
  if (
    (paymentMandateId !== undefined && paymentMandateId !== mandateId) ||
    (eventMandateId !== undefined && eventMandateId !== mandateId)
  )
    review("MANDATE_IDENTITY_CONFLICT");

  const subscriptions =
    input.subscriptions !== undefined
      ? input.subscriptions
      : deps.getSubscriptions
        ? await read(
            () => deps.getSubscriptions!(subscriptionId),
            "LOCAL_SUBSCRIPTIONS_UNAVAILABLE"
          )
        : review("LOCAL_SUBSCRIPTIONS_UNAVAILABLE");
  if (!Array.isArray(subscriptions) || subscriptions.some(row => !record(row)))
    review("LOCAL_SUBSCRIPTIONS_UNAVAILABLE");
  const exactSubscriptions = subscriptions.filter(
    row => row.subscriptionId === subscriptionId
  );
  for (const subscription of exactSubscriptions) {
    if (subscription.mandateId !== null && subscription.mandateId !== mandateId)
      review("LOCAL_SUBSCRIPTION_MANDATE_CONFLICT");
  }

  // Saved subscription identity establishes legacy membership classification,
  // even for cancelled/finished mirrors, old names, or null-owned mirrors.
  // Without it, use the same JLT monthly classifier as income reporting.
  if (!exactSubscriptions.length) {
    if (
      typeof providerSubscription.name !== "string" ||
      !providerSubscription.name.trim() ||
      typeof providerSubscription.interval_unit !== "string" ||
      !providerSubscription.interval_unit.trim() ||
      !positiveOwner(providerSubscription.interval)
    )
      review("PROVIDER_SUBSCRIPTION_CLASSIFICATION_UNKNOWN");
    if (
      !/^JLT\s.+\sMembership$/i.test(providerSubscription.name.trim()) ||
      providerSubscription.interval_unit !== "monthly" ||
      providerSubscription.interval !== 1
    )
      return { kind: "non_membership" };
  }

  const mandates = await read(
    () => deps.getMandates(mandateId),
    "MANDATES_UNAVAILABLE"
  );
  if (!Array.isArray(mandates) || mandates.some(row => !record(row)))
    review("MANDATES_UNAVAILABLE");
  const exactMandates = mandates.filter(row => row.mandateId === mandateId);
  const owners = new Set(
    exactMandates.map(row => row.userId).filter(positiveOwner)
  );
  if (!owners.size) review("MANDATE_OWNER_MISSING");
  if (
    owners.size !== 1 ||
    exactMandates.some(row => !positiveOwner(row.userId))
  )
    review("MANDATE_OWNER_AMBIGUOUS");
  const userId = owners.values().next().value!;

  // Mandate ownership is authoritative, but never silently reassign a saved
  // subscription whose non-null owner disagrees (including invalid zero IDs).
  if (
    exactSubscriptions.some(row => row.userId !== null && row.userId !== userId)
  )
    review("LOCAL_SUBSCRIPTION_OWNER_CONFLICT");

  const user = await read(() => deps.getUser(userId), "USER_UNAVAILABLE");
  if (user === undefined || user === null) review("MANDATE_OWNER_NOT_FOUND");
  if (!record(user) || user.id !== userId) review("USER_IDENTITY_MISMATCH");
  if (user.role !== "agent") review("MANDATE_OWNER_NOT_AGENT");
  // Deliberately do not require isActive or active portal/provider statuses:
  // the canonical service owns access; cancelled history still needs identity.
  // Preserve the canonical guard's safe review error rather than obscuring its
  // original explanation. Rejection never resolves to a different merge target.
  await deps.assertNotMerged(userId);
  return { kind: "membership", userId, subscriptionId, mandateId };
}
