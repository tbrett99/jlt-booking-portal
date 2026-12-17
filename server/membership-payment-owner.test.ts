import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MembershipOwnerReviewError,
  resolveMembershipPaymentOwner,
  type MembershipOwnerProviderSubscription,
  type MembershipOwnerReviewCode,
  type MembershipOwnerSubscription,
  type MembershipPaymentOwnerDeps,
  type MembershipPaymentOwnerInput,
} from "./membership-payment-owner";

const payment = {
  id: "PM_HISTORY",
  links: { subscription: "SB_HISTORY", mandate: "MD_HISTORY" },
};
const member = {
  kind: "membership",
  userId: 42,
  subscriptionId: "SB_HISTORY",
  mandateId: "MD_HISTORY",
};
function provider(
  overrides: Partial<MembershipOwnerProviderSubscription> = {}
) {
  return {
    id: "SB_HISTORY",
    name: "JLT Gold Membership",
    interval_unit: "monthly",
    interval: 1,
    links: { mandate: "MD_HISTORY" },
    ...overrides,
  };
}
function local(
  overrides: Partial<MembershipOwnerSubscription> = {}
): MembershipOwnerSubscription {
  return {
    subscriptionId: "SB_HISTORY",
    mandateId: "MD_HISTORY",
    userId: 42,
    ...overrides,
  };
}
function input(
  overrides: Partial<MembershipPaymentOwnerInput> = {}
): MembershipPaymentOwnerInput {
  return { payment, subscriptions: [], ...overrides };
}
function dependencies() {
  return {
    getSubscription: vi
      .fn<MembershipPaymentOwnerDeps["getSubscription"]>()
      .mockResolvedValue(provider()),
    getMandates: vi
      .fn<MembershipPaymentOwnerDeps["getMandates"]>()
      .mockResolvedValue([{ mandateId: "MD_HISTORY", userId: 42 }]),
    getUser: vi
      .fn<MembershipPaymentOwnerDeps["getUser"]>()
      .mockResolvedValue({ id: 42, role: "agent" }),
    assertNotMerged: vi
      .fn<MembershipPaymentOwnerDeps["assertNotMerged"]>()
      .mockResolvedValue(undefined),
    getSubscriptions: vi
      .fn<NonNullable<MembershipPaymentOwnerDeps["getSubscriptions"]>>()
      .mockResolvedValue([]),
  };
}
async function expectReview(
  work: Promise<unknown>,
  code: MembershipOwnerReviewCode
) {
  const error = await work.then(
    () => {
      throw new Error("Expected a mapping review failure");
    },
    error => error
  );
  expect(error).toBeInstanceOf(MembershipOwnerReviewError);
  expect(error).toMatchObject({ name: "MembershipOwnerReviewError", code });
  expect(error.message).toBe(
    `Membership subscription owner is missing or ambiguous; held for mapping review: ${code}`
  );
  expect(error.message).not.toContain("private@example.test");
  expect(error.message).not.toContain("secret-transport-token");
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network forbidden in owner unit tests");
    })
  );
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("mandate-first historical membership resolution", () => {
  it("resolves a missing local subscription mirror from verified provider identity and exact mandate", async () => {
    const deps = dependencies();
    expect(await resolveMembershipPaymentOwner(input(), deps)).toEqual(member);
    expect(deps.getSubscription.mock.calls).toEqual([["SB_HISTORY"]]);
    expect(deps.getMandates.mock.calls).toEqual([["MD_HISTORY"]]);
    expect(deps.getUser.mock.calls).toEqual([[42]]);
    expect(deps.assertNotMerged.mock.calls).toEqual([[42]]);
    expect(deps.getSubscriptions).not.toHaveBeenCalled();
  });
  it("permits a null-owned local mirror without inventing or writing an owner", async () => {
    const deps = dependencies();
    const row = Object.freeze(local({ userId: null }));
    expect(
      await resolveMembershipPaymentOwner(
        input({ subscriptions: Object.freeze([row]) }),
        deps
      )
    ).toEqual(member);
    expect(row.userId).toBeNull();
  });
  it("permits matching and null-owned duplicate local mirrors in either order", async () => {
    for (const subscriptions of [
      [local(), local({ userId: null })],
      [local({ userId: null }), local()],
    ]) {
      expect(
        await resolveMembershipPaymentOwner(
          input({ subscriptions }),
          dependencies()
        )
      ).toEqual(member);
    }
  });
  it("accepts duplicate exact mandate rows only when every row has the same positive owner", async () => {
    const deps = dependencies();
    deps.getMandates.mockResolvedValue([
      { mandateId: "MD_HISTORY", userId: 42 },
      { mandateId: "MD_HISTORY", userId: 42 },
    ]);
    expect(await resolveMembershipPaymentOwner(input(), deps)).toEqual(member);
  });
  it("ignores unrelated subscription and mandate rows rather than selecting their owners", async () => {
    const deps = dependencies();
    deps.getMandates.mockResolvedValue([
      { mandateId: "MD_OTHER", userId: 43 },
      { mandateId: "MD_HISTORY", userId: 42 },
      { mandateId: null, userId: null },
      { mandateId: "MD_UNRELATED", userId: null },
    ]);
    expect(
      await resolveMembershipPaymentOwner(
        input({
          subscriptions: [
            local({
              subscriptionId: "SB_OTHER",
              mandateId: "MD_OTHER",
              userId: 43,
            }),
          ],
        }),
        deps
      )
    ).toEqual(member);
  });
  it("can load all local subscription rows through the injected read", async () => {
    const deps = dependencies();
    deps.getSubscriptions.mockResolvedValue([local({ userId: null })]);
    expect(await resolveMembershipPaymentOwner({ payment }, deps)).toEqual(
      member
    );
    expect(deps.getSubscriptions.mock.calls).toEqual([["SB_HISTORY"]]);
  });
  it("does not fall back to a loader when the supplied local subscription list is empty", async () => {
    const deps = dependencies();
    deps.getSubscriptions.mockResolvedValue([local({ userId: 43 })]);
    expect(await resolveMembershipPaymentOwner(input(), deps)).toEqual(member);
    expect(deps.getSubscriptions).not.toHaveBeenCalled();
  });
  it("uses verified event subscription identity when the payment has no subscription link", async () => {
    expect(
      await resolveMembershipPaymentOwner(
        input({
          payment: { id: payment.id, links: { mandate: "MD_HISTORY" } },
          eventLinks: {
            subscription: "SB_HISTORY",
            mandate: "MD_HISTORY",
            payment: payment.id,
          },
        }),
        dependencies()
      )
    ).toEqual(member);
  });
  it.each([
    {
      links: { subscription: "SB_HISTORY" },
      eventLinks: { mandate: "MD_HISTORY" },
    },
    { links: { subscription: "SB_HISTORY" }, eventLinks: undefined },
    { links: undefined, eventLinks: { subscription: "SB_HISTORY" } },
  ])(
    "uses the actual provider mandate when optional payment/event links are absent: %j",
    async ({ links, eventLinks }) => {
      expect(
        await resolveMembershipPaymentOwner(
          input({ payment: { id: payment.id, links }, eventLinks }),
          dependencies()
        )
      ).toEqual(member);
    }
  );
  it("does not require active user, portal, payment, mandate, or subscription status for historical identity", async () => {
    const deps = dependencies();
    const inactiveUser = {
      id: 42,
      role: "agent",
      isActive: false,
      portalStatus: "cancelled",
    };
    const historicalSubscription = {
      ...provider(),
      status: "finished",
      amount: 0,
    };
    const historicalMandate = {
      mandateId: "MD_HISTORY",
      userId: 42,
      status: "cancelled",
    };
    deps.getUser.mockResolvedValue(inactiveUser);
    deps.getSubscription.mockResolvedValue(historicalSubscription);
    deps.getMandates.mockResolvedValue([historicalMandate]);
    expect(await resolveMembershipPaymentOwner(input(), deps)).toEqual(member);
    expect(deps.assertNotMerged.mock.calls).toEqual([[42]]);
  });
  it("does not mutate supplied payment, links, local rows, or provider records", async () => {
    const deps = dependencies();
    const frozenPayment = Object.freeze({
      id: payment.id,
      links: Object.freeze({ ...payment.links }),
    });
    const frozenProvider = Object.freeze({
      ...provider(),
      links: Object.freeze({ mandate: "MD_HISTORY" }),
    });
    deps.getSubscription.mockResolvedValue(frozenProvider);
    const supplied = Object.freeze({
      payment: frozenPayment,
      subscriptions: Object.freeze([Object.freeze(local())]),
    });
    expect(await resolveMembershipPaymentOwner(supplied, deps)).toEqual(member);
    expect(frozenProvider).toEqual(provider());
    expect(frozenPayment).toEqual(payment);
  });
});

describe("verified legacy and external membership classification", () => {
  it.each([
    { name: "Historic Gold plan", interval_unit: "yearly", interval: 12 },
    { name: undefined, interval_unit: undefined, interval: undefined },
    { name: "JLT Joining Fee", interval_unit: "weekly", interval: 2 },
  ])(
    "keeps an exact saved legacy membership classified without relying on new naming: %j",
    async overrides => {
      const deps = dependencies();
      deps.getSubscription.mockResolvedValue(provider(overrides));
      expect(
        await resolveMembershipPaymentOwner(
          input({ subscriptions: [local({ userId: null })] }),
          deps
        )
      ).toEqual(member);
      expect(deps.getSubscription.mock.calls).toEqual([["SB_HISTORY"]]);
    }
  );
  it.each([
    "JLT Gold Membership",
    "jlt silver membership",
    "  JLT Bronze Membership  ",
    "JLT Gold Plus Membership",
  ])("verifies an external monthly membership named %s", async name => {
    const deps = dependencies();
    deps.getSubscription.mockResolvedValue(provider({ name }));
    expect(await resolveMembershipPaymentOwner(input(), deps)).toEqual(member);
  });
  it.each([
    { name: "Joining Fee" },
    { name: "JLT Membership" },
    { name: "Other Gold Membership" },
    { name: "JLT Gold Membership extra" },
    { name: "JLT Gold Membership", interval_unit: "weekly" },
    { interval_unit: "yearly" },
    { interval: 2 },
  ])(
    "returns verified nonmembership without mandate-owner or user selection: %j",
    async overrides => {
      const deps = dependencies();
      deps.getSubscription.mockResolvedValue(provider(overrides));
      deps.getMandates.mockRejectedValue(new Error("Should not query owners"));
      expect(await resolveMembershipPaymentOwner(input(), deps)).toEqual({
        kind: "non_membership",
      });
      expect(deps.getMandates).not.toHaveBeenCalled();
      expect(deps.getUser).not.toHaveBeenCalled();
      expect(deps.assertNotMerged).not.toHaveBeenCalled();
    }
  );
  it.each([
    { name: undefined },
    { name: "" },
    { name: "   " },
    { interval_unit: undefined },
    { interval_unit: "" },
    { interval: undefined },
    { interval: 0 },
    { interval: -1 },
    { interval: Number.NaN },
    { interval: 1.5 },
  ])(
    "holds missing/unknown external classification rather than silently excluding: %j",
    async overrides => {
      const deps = dependencies();
      deps.getSubscription.mockResolvedValue(provider(overrides));
      await expectReview(
        resolveMembershipPaymentOwner(input(), deps),
        "PROVIDER_SUBSCRIPTION_CLASSIFICATION_UNKNOWN"
      );
      expect(deps.getMandates).not.toHaveBeenCalled();
    }
  );
  it("holds incomplete provider metadata even when its name suggests nonmembership", async () => {
    const deps = dependencies();
    deps.getSubscription.mockResolvedValue(
      provider({ name: "Joining Fee", interval: undefined })
    );
    await expectReview(
      resolveMembershipPaymentOwner(input(), deps),
      "PROVIDER_SUBSCRIPTION_CLASSIFICATION_UNKNOWN"
    );
  });
});

describe("exact payment/subscription/mandate verification", () => {
  it.each(["", " PM_HISTORY "])(
    "rejects invalid payment identity %j before reads",
    async id => {
      const deps = dependencies();
      await expectReview(
        resolveMembershipPaymentOwner(input({ payment: { id } }), deps),
        "PAYMENT_IDENTITY_MISSING"
      );
      expect(deps.getSubscription).not.toHaveBeenCalled();
    }
  );
  it("rejects a payment that does not match the optional event payment", async () => {
    const deps = dependencies();
    await expectReview(
      resolveMembershipPaymentOwner(
        input({ eventLinks: { payment: "PM_OTHER" } }),
        deps
      ),
      "PAYMENT_IDENTITY_MISMATCH"
    );
    expect(deps.getSubscription).not.toHaveBeenCalled();
  });
  it("rejects conflicting payment/event subscription identities before reads", async () => {
    const deps = dependencies();
    await expectReview(
      resolveMembershipPaymentOwner(
        input({ eventLinks: { subscription: "SB_OTHER" } }),
        deps
      ),
      "SUBSCRIPTION_IDENTITY_CONFLICT"
    );
    expect(deps.getSubscription).not.toHaveBeenCalled();
  });
  it.each(["", " SB_HISTORY "])(
    "does not trim or treat malformed subscription identity %j as a one-off",
    async subscription => {
      await expectReview(
        resolveMembershipPaymentOwner(
          input({ payment: { id: payment.id, links: { subscription } } }),
          dependencies()
        ),
        "SUBSCRIPTION_IDENTITY_INVALID"
      );
      await expectReview(
        resolveMembershipPaymentOwner(
          input({ eventLinks: { subscription } }),
          dependencies()
        ),
        "SUBSCRIPTION_IDENTITY_INVALID"
      );
    }
  );
  it("rejects conflicting payment/event mandate identities before reads", async () => {
    const deps = dependencies();
    await expectReview(
      resolveMembershipPaymentOwner(
        input({ eventLinks: { mandate: "MD_OTHER" } }),
        deps
      ),
      "MANDATE_IDENTITY_CONFLICT"
    );
    expect(deps.getSubscription).not.toHaveBeenCalled();
  });
  it.each(["", " MD_HISTORY "])(
    "does not normalize malformed mandate identity %j",
    async mandate => {
      await expectReview(
        resolveMembershipPaymentOwner(
          input({
            payment: {
              id: payment.id,
              links: { subscription: "SB_HISTORY", mandate },
            },
          }),
          dependencies()
        ),
        "MANDATE_IDENTITY_INVALID"
      );
      await expectReview(
        resolveMembershipPaymentOwner(
          input({ eventLinks: { mandate } }),
          dependencies()
        ),
        "MANDATE_IDENTITY_INVALID"
      );
    }
  );
  it.each([{ subscriptions: [] }, { subscriptions: [local()] }])(
    "verifies exact actual provider subscription ID with or without a known mirror: %j",
    async ({ subscriptions }) => {
      const deps = dependencies();
      deps.getSubscription.mockResolvedValue(provider({ id: "SB_OTHER" }));
      await expectReview(
        resolveMembershipPaymentOwner(input({ subscriptions }), deps),
        "PROVIDER_SUBSCRIPTION_IDENTITY_MISMATCH"
      );
      expect(deps.getMandates).not.toHaveBeenCalled();
    }
  );
  it.each([{ subscriptions: [] }, { subscriptions: [local()] }])(
    "rejects payment/provider mandate mismatch even for legacy mirrors: %j",
    async ({ subscriptions }) => {
      const deps = dependencies();
      deps.getSubscription.mockResolvedValue(
        provider({ links: { mandate: "MD_OTHER" } })
      );
      await expectReview(
        resolveMembershipPaymentOwner(input({ subscriptions }), deps),
        "MANDATE_IDENTITY_CONFLICT"
      );
      expect(deps.getUser).not.toHaveBeenCalled();
    }
  );
  it("checks the event mandate against the actual provider when the payment has no mandate", async () => {
    await expectReview(
      resolveMembershipPaymentOwner(
        input({
          payment: { id: payment.id, links: { subscription: "SB_HISTORY" } },
          eventLinks: { mandate: "MD_OTHER" },
        }),
        dependencies()
      ),
      "MANDATE_IDENTITY_CONFLICT"
    );
  });
  it.each([undefined, {}, { mandate: "" }, { mandate: " MD_HISTORY " }])(
    "holds missing/malformed actual provider mandate despite a known local mirror: %j",
    async links => {
      const deps = dependencies();
      deps.getSubscription.mockResolvedValue(provider({ links }));
      await expectReview(
        resolveMembershipPaymentOwner(
          input({ subscriptions: [local()] }),
          deps
        ),
        "PROVIDER_SUBSCRIPTION_MANDATE_MISSING"
      );
    }
  );
  it.each([null, undefined])(
    "holds a missing provider subscription response %j",
    async resource => {
      const deps = dependencies();
      deps.getSubscription.mockResolvedValue(resource);
      await expectReview(
        resolveMembershipPaymentOwner(
          input({ subscriptions: [local()] }),
          deps
        ),
        "PROVIDER_SUBSCRIPTION_UNAVAILABLE"
      );
    }
  );
  it("does not exclude apparent nonmembership before verifying its actual mandate", async () => {
    const deps = dependencies();
    deps.getSubscription.mockResolvedValue(
      provider({ name: "Joining Fee", links: { mandate: "MD_OTHER" } })
    );
    await expectReview(
      resolveMembershipPaymentOwner(input(), deps),
      "MANDATE_IDENTITY_CONFLICT"
    );
  });
});

describe("all exact mandate rows establish one existing agent owner", () => {
  it.each([
    { rows: [] },
    { rows: [{ mandateId: "MD_OTHER", userId: 42 }] },
    { rows: [{ mandateId: null, userId: 42 }] },
    { rows: [{ mandateId: "MD_HISTORY", userId: null }] },
    { rows: [{ mandateId: "MD_HISTORY", userId: 0 }] },
    { rows: [{ mandateId: "MD_HISTORY", userId: -1 }] },
    { rows: [{ mandateId: "MD_HISTORY", userId: 1.5 }] },
  ])(
    "holds missing/non-positive exact mandate owner rather than falling back to local ownership: %j",
    async ({ rows }) => {
      const deps = dependencies();
      deps.getMandates.mockResolvedValue(rows);
      await expectReview(
        resolveMembershipPaymentOwner(
          input({ subscriptions: [local()] }),
          deps
        ),
        "MANDATE_OWNER_MISSING"
      );
      expect(deps.getUser).not.toHaveBeenCalled();
    }
  );
  it.each([43, null, 0, -1, 1.5, Number.NaN])(
    "holds a second conflicting or unowned exact mandate row %j in either row order",
    async userId => {
      for (const rows of [
        [
          { mandateId: "MD_HISTORY", userId: 42 },
          { mandateId: "MD_HISTORY", userId },
        ],
        [
          { mandateId: "MD_HISTORY", userId },
          { mandateId: "MD_HISTORY", userId: 42 },
        ],
      ]) {
        const deps = dependencies();
        deps.getMandates.mockResolvedValue(rows);
        await expectReview(
          resolveMembershipPaymentOwner(input(), deps),
          "MANDATE_OWNER_AMBIGUOUS"
        );
        expect(deps.getUser).not.toHaveBeenCalled();
        expect(deps.assertNotMerged).not.toHaveBeenCalled();
      }
    }
  );
  it.each([undefined, null])(
    "holds a deleted/nonexistent saved mandate owner %j",
    async user => {
      const deps = dependencies();
      deps.getUser.mockResolvedValue(user);
      await expectReview(
        resolveMembershipPaymentOwner(input(), deps),
        "MANDATE_OWNER_NOT_FOUND"
      );
      expect(deps.assertNotMerged).not.toHaveBeenCalled();
    }
  );
  it.each(["admin", "super_admin", "Agent", "", "customer"])(
    "requires the exact existing agent role, not %j",
    async role => {
      const deps = dependencies();
      deps.getUser.mockResolvedValue({ id: 42, role });
      await expectReview(
        resolveMembershipPaymentOwner(input(), deps),
        "MANDATE_OWNER_NOT_AGENT"
      );
      expect(deps.assertNotMerged).not.toHaveBeenCalled();
    }
  );
  it("does not accept a different user returned by an injected identity lookup", async () => {
    const deps = dependencies();
    deps.getUser.mockResolvedValue({ id: 43, role: "agent" });
    await expectReview(
      resolveMembershipPaymentOwner(input(), deps),
      "USER_IDENTITY_MISMATCH"
    );
  });
  it("holds a merged/archived owner and never redirects it to a merge target", async () => {
    const deps = dependencies();
    const error = new Error(
      "This agent record is a merged archive and cannot be used or modified."
    );
    deps.assertNotMerged.mockRejectedValue(error);
    await expect(resolveMembershipPaymentOwner(input(), deps)).rejects.toBe(
      error
    );
    expect(deps.getUser.mock.calls).toEqual([[42]]);
    expect(deps.assertNotMerged.mock.calls).toEqual([[42]]);
  });
});

describe("local identity conflicts remain held with no reassignment", () => {
  it.each([43, 0, -1])(
    "holds non-null local subscription owner %j that differs from the mandate owner",
    async userId => {
      const deps = dependencies();
      await expectReview(
        resolveMembershipPaymentOwner(
          input({ subscriptions: [local({ userId })] }),
          deps
        ),
        "LOCAL_SUBSCRIPTION_OWNER_CONFLICT"
      );
      expect(deps.getUser).not.toHaveBeenCalled();
      expect(deps.assertNotMerged).not.toHaveBeenCalled();
    }
  );
  it("checks every duplicate subscription owner, not just the first row", async () => {
    for (const subscriptions of [
      [local(), local({ userId: 43 })],
      [local({ userId: null }), local({ userId: 43 })],
    ]) {
      await expectReview(
        resolveMembershipPaymentOwner(input({ subscriptions }), dependencies()),
        "LOCAL_SUBSCRIPTION_OWNER_CONFLICT"
      );
    }
  });
  it.each([42, null])(
    "holds a saved subscription mandate mismatch even with local owner %j",
    async userId => {
      const deps = dependencies();
      await expectReview(
        resolveMembershipPaymentOwner(
          input({ subscriptions: [local({ userId, mandateId: "MD_STALE" })] }),
          deps
        ),
        "LOCAL_SUBSCRIPTION_MANDATE_CONFLICT"
      );
      expect(deps.getMandates).not.toHaveBeenCalled();
    }
  );
  it("checks all duplicate local mandate identities", async () => {
    await expectReview(
      resolveMembershipPaymentOwner(
        input({ subscriptions: [local(), local({ mandateId: "MD_STALE" })] }),
        dependencies()
      ),
      "LOCAL_SUBSCRIPTION_MANDATE_CONFLICT"
    );
  });
});

describe("one-off and joining/admin payments are not membership obligations", () => {
  it.each([
    { id: "PM_ONE_OFF" },
    { id: "PM_ONE_OFF", links: {} },
    { id: "PM_JOINING", links: { mandate: "MD_HISTORY" } },
  ])(
    "excludes payments with no subscription identity without reading or selecting an owner: %j",
    async oneOff => {
      const deps = dependencies();
      expect(
        await resolveMembershipPaymentOwner(
          input({ payment: oneOff, subscriptions: [local()] }),
          deps
        )
      ).toEqual({ kind: "non_membership" });
      for (const fn of Object.values(deps)) expect(fn).not.toHaveBeenCalled();
    }
  );
  it("does not use an event-only mandate as proof of monthly membership", async () => {
    const deps = dependencies();
    expect(
      await resolveMembershipPaymentOwner(
        input({
          payment: { id: "PM_ADMIN" },
          eventLinks: { mandate: "MD_HISTORY" },
        }),
        deps
      )
    ).toEqual({ kind: "non_membership" });
    expect(deps.getSubscription).not.toHaveBeenCalled();
  });
  it("still holds conflicting one-off payment/event mandate identities", async () => {
    await expectReview(
      resolveMembershipPaymentOwner(
        input({
          payment: { id: "PM_JOINING", links: { mandate: "MD_HISTORY" } },
          eventLinks: { mandate: "MD_OTHER" },
        }),
        dependencies()
      ),
      "MANDATE_IDENTITY_CONFLICT"
    );
  });
});

describe("dependency failure isolation and sanitized persistent review errors", () => {
  it.each([
    ["getSubscription", "PROVIDER_SUBSCRIPTION_UNAVAILABLE"],
    ["getMandates", "MANDATES_UNAVAILABLE"],
    ["getUser", "USER_UNAVAILABLE"],
  ] as const)(
    "fails closed and sanitizes %s failures",
    async (operation, code) => {
      const deps = dependencies();
      deps[operation].mockRejectedValue(
        new Error(
          "private@example.test secret-transport-token SQL provider body"
        )
      );
      await expectReview(resolveMembershipPaymentOwner(input(), deps), code);
    }
  );
  it("preserves an injected canonical merge mapping-review error unchanged", async () => {
    const deps = dependencies();
    const error = new Error("actual mapping review");
    deps.assertNotMerged.mockRejectedValue(error);
    await expect(resolveMembershipPaymentOwner(input(), deps)).rejects.toBe(
      error
    );
  });
  it("holds an unavailable optional local-row loader", async () => {
    const deps = dependencies();
    deps.getSubscriptions.mockRejectedValue(
      new Error("secret-transport-token")
    );
    await expectReview(
      resolveMembershipPaymentOwner({ payment }, deps),
      "LOCAL_SUBSCRIPTIONS_UNAVAILABLE"
    );
  });
  it("does not treat omitted local data without a loader as a known empty mirror", async () => {
    const { getSubscriptions: _unused, ...deps } = dependencies();
    await expectReview(
      resolveMembershipPaymentOwner({ payment }, deps),
      "LOCAL_SUBSCRIPTIONS_UNAVAILABLE"
    );
  });
  it("rejects malformed provider, mandate, and local data instead of silently assigning", async () => {
    const deps = dependencies();
    deps.getSubscription.mockResolvedValue(
      "invalid" as unknown as MembershipOwnerProviderSubscription
    );
    await expectReview(
      resolveMembershipPaymentOwner(input(), deps),
      "PROVIDER_SUBSCRIPTION_UNAVAILABLE"
    );
    deps.getSubscription.mockResolvedValue(provider());
    deps.getMandates.mockResolvedValue(null as unknown as []);
    await expectReview(
      resolveMembershipPaymentOwner(input(), deps),
      "MANDATES_UNAVAILABLE"
    );
    deps.getMandates.mockResolvedValue([null] as unknown as []);
    await expectReview(
      resolveMembershipPaymentOwner(input(), deps),
      "MANDATES_UNAVAILABLE"
    );
    await expectReview(
      resolveMembershipPaymentOwner(
        input({ subscriptions: null as unknown as [] }),
        deps
      ),
      "LOCAL_SUBSCRIPTIONS_UNAVAILABLE"
    );
  });
  it("exports stable typed review errors without raw causes or extra identities", () => {
    const error = new MembershipOwnerReviewError("MANDATE_OWNER_AMBIGUOUS");
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("MANDATE_OWNER_AMBIGUOUS");
    expect(error).not.toHaveProperty("cause");
    expect(error).not.toHaveProperty("userId");
  });
});
