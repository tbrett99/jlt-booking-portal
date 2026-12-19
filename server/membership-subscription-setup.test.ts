import { describe, expect, it, vi } from "vitest";
import {
  assessMembershipSubscriptionSetup as assess,
  hasCurrentLocalMembershipSubscription,
  verifyMembershipSubscriptionSetup,
} from "../shared/membership-subscription-setup";
const mandate = { userId: 42, mandateId: "MD_CURRENT", status: "active" };
const subscription = {
  userId: 42,
  mandateId: "MD_CURRENT",
  subscriptionId: "SB_CURRENT",
  status: "active",
};
const liveMandate = { id: "MD_CURRENT", scheme: "bacs", status: "active" };
const liveSubscription = {
  id: "SB_CURRENT",
  status: "active",
  interval_unit: "monthly",
  links: { mandate: "MD_CURRENT" },
};
const valid = {
  userId: 42,
  mandate,
  subscription,
  liveMandate,
  liveSubscription,
  mandateVerified: true,
  subscriptionVerified: true,
};
describe("current recurring membership subscription setup policy", () => {
  it("requires current active Bacs and subscription evidence, not a saved tick", () => {
    expect(assess(valid)).toMatchObject({
      status: "ready",
      complete: true,
      canCreate: false,
    });
    expect(
      assess({ ...valid, subscription: null, liveSubscription: null })
    ).toMatchObject({ status: "review", complete: false, canCreate: true });
    expect(assess({ ...valid, mandate: null })).toMatchObject({
      status: "review",
      complete: false,
      canCreate: false,
    });
  });
  it("rejects non-API month cadence without allowing creation or completion", () => {
    expect(
      assess({
        ...valid,
        liveSubscription: { ...liveSubscription, interval_unit: "month" },
      })
    ).toMatchObject({ status: "review", complete: false, canCreate: false });
  });
  it.each(["paused", "cancelled", "finished"])(
    "does not accept historical %s subscription",
    status => {
      const current = { ...subscription, status };
      expect(
        assess({
          ...valid,
          subscription: current,
          liveSubscription: { ...liveSubscription, status },
        }).complete
      ).toBe(false);
      expect(
        hasCurrentLocalMembershipSubscription({
          mandate,
          subscription: current,
        })
      ).toBe(false);
    }
  );
  it.each(["cancelled", "finished"])(
    "permits explicit reconciliation, never completion, for exactly verified %s history on either mandate",
    status => {
      for (const mandateId of ["MD_CURRENT", "MD_OLD"]) {
        expect(
          assess({
            ...valid,
            subscription: { ...subscription, mandateId, status },
            liveSubscription: {
              ...liveSubscription,
              status,
              links: { mandate: mandateId },
            },
          })
        ).toMatchObject({
          status: "review",
          complete: false,
          canCreate: true,
          verificationAvailable: true,
        });
      }
    }
  );
  it.each(["active", "paused", "unknown", "canceled", "finished"])(
    "blocks cancelled local history when live status is %s",
    status => {
      expect(
        assess({
          ...valid,
          subscription: { ...subscription, status: "cancelled" },
          liveSubscription: { ...liveSubscription, status },
        })
      ).toMatchObject({ status: "review", complete: false, canCreate: false });
    }
  );
  it.each([
    { ...liveSubscription, id: "SB_OTHER", status: "cancelled" },
    {
      ...liveSubscription,
      status: "cancelled",
      links: { mandate: "MD_OTHER" },
    },
    { ...liveSubscription, status: "cancelled", links: undefined },
  ])("blocks ended provider identity/mandate mismatches", liveSubscription => {
    expect(
      assess({
        ...valid,
        subscription: {
          ...subscription,
          status: "cancelled",
          mandateId: "MD_OLD",
        },
        liveSubscription,
      })
    ).toMatchObject({ status: "review", complete: false, canCreate: false });
  });
  it.each([null, 9, undefined])(
    "blocks %s owner even for verified ended history",
    userId => {
      expect(
        assess({
          ...valid,
          subscription: { ...subscription, userId, status: "cancelled" },
          liveSubscription: { ...liveSubscription, status: "cancelled" },
        })
      ).toMatchObject({ complete: false, canCreate: false });
    }
  );
  it.each([
    "submitted",
    "pending_submission",
    "pending_customer_approval",
    "cancelled",
  ])(
    "blocks ended-history reconciliation without active live Bacs (%s)",
    status => {
      expect(
        assess({
          ...valid,
          subscription: { ...subscription, status: "finished" },
          liveSubscription: { ...liveSubscription, status: "finished" },
          liveMandate: { ...liveMandate, status },
        })
      ).toMatchObject({ complete: false, canCreate: false });
    }
  );
  it("requires active owned local Bacs and available verification before ended-history reconciliation", () => {
    const ended = {
      ...valid,
      subscription: { ...subscription, status: "cancelled" },
      liveSubscription: { ...liveSubscription, status: "cancelled" },
    };
    for (const patch of [
      { mandate: { ...mandate, userId: null } },
      { mandate: { ...mandate, status: "cancelled" } },
      { liveMandate: { ...liveMandate, id: "MD_OTHER" } },
      { liveMandate: { ...liveMandate, scheme: "faster_payments" } },
      { mandateVerified: false },
      { subscriptionVerified: false },
      { liveSubscription: null },
    ]) {
      expect(assess({ ...ended, ...patch })).toMatchObject({
        status: "review",
        complete: false,
        canCreate: false,
      });
    }
  });
  it.each([
    { ...subscription, mandateId: "MD_OLD" },
    { ...subscription, userId: 9 },
    { ...subscription, subscriptionId: null },
  ])("rejects wrong mandate/owner/missing recurring ID", subscription => {
    expect(assess({ ...valid, subscription })).toMatchObject({
      status: "review",
      complete: false,
      canCreate: false,
    });
  });
  it.each([
    { ...liveSubscription, links: { mandate: "MD_OLD" } },
    { ...liveSubscription, id: "SB_OTHER" },
    { ...liveSubscription, interval_unit: "yearly" },
    { ...liveSubscription, interval: 2 },
    { ...liveSubscription, links: undefined },
  ])("rejects inconsistent provider subscription", liveSubscription => {
    expect(assess({ ...valid, liveSubscription })).toMatchObject({
      status: "review",
      complete: false,
      canCreate: false,
    });
  });
  it.each(["faster_payments", "sepa_core", ""])(
    "blocks non-Bacs %s creation and completion",
    scheme => {
      expect(
        assess({ ...valid, liveMandate: { ...liveMandate, scheme } })
      ).toMatchObject({ complete: false, canCreate: false });
    }
  );
  it.each([
    "consumed",
    "cancelled",
    "failed",
    "blocked",
    "expired",
    "suspended_by_payer",
  ])("does not revive live %s from local active", status => {
    expect(
      assess({ ...valid, liveMandate: { ...liveMandate, status } })
    ).toMatchObject({ complete: false, canCreate: false });
  });
  it.each(["submitted", "pending_submission", "pending_customer_approval"])(
    "honestly awaits legitimate Bacs %s",
    status => {
      expect(
        assess({ ...valid, liveMandate: { ...liveMandate, status } })
      ).toMatchObject({ status: "pending", complete: false, canCreate: false });
    }
  );
  it("retains exemptions without asserting that a subscription was created", () => {
    expect(
      assess({
        ...valid,
        paymentExempt: true,
        mandate: null,
        subscription: null,
      })
    ).toMatchObject({ status: "exempt", complete: false, canCreate: false });
  });
  it("makes GET failure explicit, performs no create/write, and reads each reference once", async () => {
    const getMandate = vi.fn(async () => {
      throw new Error("provider down");
    });
    const getSubscription = vi.fn(async () => liveSubscription);
    const result = await verifyMembershipSubscriptionSetup(
      { userId: 42, mandate, subscription },
      { getMandate, getSubscription }
    );
    expect(result.setup).toMatchObject({
      status: "review",
      verificationAvailable: false,
      complete: false,
      canCreate: false,
    });
    expect(getMandate).toHaveBeenCalledTimes(1);
    expect(getMandate).toHaveBeenCalledWith("MD_CURRENT");
    expect(getSubscription).toHaveBeenCalledTimes(1);
    expect(getSubscription).toHaveBeenCalledWith("SB_CURRENT");
  });
});
