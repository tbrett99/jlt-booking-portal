export type MembershipSubscriptionSetupStatus =
  | "ready"
  | "pending"
  | "review"
  | "exempt";
export type SetupMandate = {
  mandateId: string | null;
  status: string;
  userId?: number | null;
};
export type SetupSubscription = {
  subscriptionId: string | null;
  mandateId: string;
  status: string;
  userId?: number | null;
};
export type ProviderSetupMandate = {
  id: string;
  status: string;
  scheme: string;
};
export type ProviderSetupSubscription = {
  id: string;
  status: string;
  interval_unit: string;
  interval?: number;
  links?: { mandate?: string };
};
export type MembershipSubscriptionSetup = {
  status: MembershipSubscriptionSetupStatus;
  complete: boolean;
  canCreate: boolean;
  verificationAvailable: boolean;
  reason: string;
};

/** Only these provider/local statuses establish ended instruction history. */
export function isEndedMembershipSubscriptionStatus(status: string): boolean {
  return status === "cancelled" || status === "finished";
}

/** No saved checklist tick, payment receipt or historical subscription is completion evidence. */
export function assessMembershipSubscriptionSetup(input: {
  userId: number;
  paymentExempt?: boolean;
  mandate: SetupMandate | null;
  subscription: SetupSubscription | null;
  liveMandate: ProviderSetupMandate | null;
  liveSubscription: ProviderSetupSubscription | null;
  mandateVerified: boolean;
  subscriptionVerified: boolean;
}): MembershipSubscriptionSetup {
  const verificationAvailable =
    input.mandateVerified && input.subscriptionVerified;
  const result = (
    status: MembershipSubscriptionSetupStatus,
    reason: string,
    canCreate = false
  ): MembershipSubscriptionSetup => ({
    status,
    reason,
    canCreate,
    complete: status === "ready",
    verificationAvailable,
  });
  if (input.paymentExempt)
    return result(
      "exempt",
      "Payment exempt — no individual subscription required."
    );
  const { mandate, subscription, liveMandate, liveSubscription } = input;
  if (!mandate?.mandateId)
    return result(
      "review",
      "No current mandate ID is linked in the Portal. Review existing GoCardless records before setting up another Direct Debit."
    );
  if (!verificationAvailable || !liveMandate)
    return result(
      "review",
      "Live GoCardless verification is unavailable. Do not create another subscription until current records can be verified."
    );
  if (mandate.userId !== input.userId || liveMandate.id !== mandate.mandateId)
    return result(
      "review",
      "Current mandate identity or ownership does not match. Staff review required."
    );
  if (liveMandate.scheme !== "bacs")
    return result(
      "review",
      "The current mandate is not Bacs recurring authority. Faster Payments authority cannot be used for membership subscriptions."
    );
  if (
    ![
      "active",
      "submitted",
      "pending_submission",
      "pending_customer_approval",
    ].includes(liveMandate.status)
  )
    return result(
      "review",
      `Current Bacs mandate is ${liveMandate.status}; it cannot be reused.`
    );
  if (
    subscription &&
    (subscription.userId !== input.userId ||
      !subscription.subscriptionId ||
      !subscription.mandateId ||
      !liveSubscription ||
      liveSubscription.id !== subscription.subscriptionId ||
      liveSubscription.links?.mandate !== subscription.mandateId)
  )
    return result(
      "review",
      "Subscription identity, ownership or recurring mandate does not match current setup. Staff review required."
    );
  if (subscription && isEndedMembershipSubscriptionStatus(subscription.status))
    return result(
      "review",
      "Historical subscription does not complete setup. Only exactly verified ended instructions permit explicit duplicate-safe reconciliation.",
      liveSubscription?.status === subscription.status &&
        mandate.status === "active" &&
        liveMandate.status === "active"
    );
  if (
    subscription &&
    (subscription.mandateId !== mandate.mandateId ||
      !liveSubscription ||
      liveSubscription.links?.mandate !== mandate.mandateId ||
      liveSubscription.interval_unit !== "monthly" ||
      (liveSubscription.interval !== undefined &&
        liveSubscription.interval !== 1))
  )
    return result(
      "review",
      "Subscription identity, ownership or recurring mandate does not match current setup. Staff review required."
    );
  if (
    subscription &&
    (subscription.status !== "active" || liveSubscription?.status !== "active")
  )
    return result(
      "review",
      `The current subscription is not active (${liveSubscription?.status ?? subscription.status}). Historical or paused subscriptions do not complete setup.`
    );
  if (liveMandate.status !== "active")
    return result(
      "pending",
      "Bacs authorisation is pending. Await provider confirmation; setup is not complete."
    );
  if (!subscription)
    return result(
      "review",
      "No current active recurring subscription is linked in the Portal. Reconcile existing GoCardless subscriptions before creating one.",
      true
    );
  return result(
    "ready",
    "Current Bacs mandate and active recurring subscription verified with GoCardless."
  );
}

export const MEMBERSHIP_SETUP_EXPECTED_STATUSES = [
  "onboarding",
  "active",
  "in_notice",
  "suspended",
  "paused",
] as const;

/** Local list evidence is not live provider verification. Pending setup stays visible, not a payment failure. */
export function hasCurrentLocalMembershipSubscription(input: {
  mandate: SetupMandate | null;
  subscription: SetupSubscription | null;
}): boolean {
  return (
    !!input.mandate?.mandateId &&
    input.mandate.status === "active" &&
    !!input.subscription?.subscriptionId &&
    input.subscription.status === "active" &&
    input.subscription.mandateId === input.mandate.mandateId
  );
}

/** Dependencies are read-only; never call reconcile/create from a status read. */
export async function verifyMembershipSubscriptionSetup(
  input: {
    userId: number;
    paymentExempt?: boolean;
    mandate: SetupMandate | null;
    subscription: SetupSubscription | null;
  },
  reads: {
    getMandate: (id: string) => Promise<ProviderSetupMandate>;
    getSubscription: (id: string) => Promise<ProviderSetupSubscription>;
  }
): Promise<{
  setup: MembershipSubscriptionSetup;
  liveMandate: ProviderSetupMandate | null;
  liveSubscription: ProviderSetupSubscription | null;
  mandateVerified: boolean;
  subscriptionVerified: boolean;
}> {
  let liveMandate: ProviderSetupMandate | null = null;
  let liveSubscription: ProviderSetupSubscription | null = null;
  let mandateVerified = false;
  let subscriptionVerified = !input.subscription;
  await Promise.all([
    input.mandate?.mandateId
      ? reads
          .getMandate(input.mandate.mandateId)
          .then(value => {
            liveMandate = value;
            mandateVerified = true;
          })
          .catch(() => {
            /* explicitly unavailable, never fall back to stored active */
          })
      : undefined,
    input.subscription?.subscriptionId
      ? reads
          .getSubscription(input.subscription.subscriptionId)
          .then(value => {
            liveSubscription = value;
            subscriptionVerified = true;
          })
          .catch(() => {
            /* explicitly unavailable */
          })
      : undefined,
  ]);
  return {
    setup: assessMembershipSubscriptionSetup({
      ...input,
      liveMandate,
      liveSubscription,
      mandateVerified,
      subscriptionVerified,
    }),
    liveMandate,
    liveSubscription,
    mandateVerified,
    subscriptionVerified,
  };
}
