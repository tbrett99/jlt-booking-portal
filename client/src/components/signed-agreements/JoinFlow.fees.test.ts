// @vitest-environment happy-dom
/**
 * Mount the actual JoinFlow, including its private PlanStep/PaymentStep.
 * Only the external tRPC transport is synthetic: no page, hook, UI, fee helper,
 * auth, handler or server implementation is mocked. No provider or DB is called.
 * Server amount binding is separately exercised by server/join-fee-binding.test.ts.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { observable } from "@trpc/server/observable";
import { TRPCClientError } from "@trpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trpc } from "@/lib/trpc";
import JoinFlow from "@/pages/JoinFlow";
import {
  getCurrentAgreementFeeSchedule,
  snapshotAgreementFeeSchedule,
  type AgreementFeeSchedule,
} from "@shared/agreement-fee-schedule";

const SESSION_KEY = "jlt_join_session_token";
const baseline = getCurrentAgreementFeeSchedule();
const managed = snapshotAgreementFeeSchedule({
  ...baseline,
  version: "membership-fees-2027-01-01-fixture",
  prices: baseline.prices.map(row => ({
    ...row,
    joiningFeePence: row.joiningFeePence + 30_000,
    businessClassMonthlyPence: row.businessClassMonthlyPence + 2_000,
    firstClassMonthlyPence: row.firstClassMonthlyPence + 2_000,
  })),
});
const later = snapshotAgreementFeeSchedule({
  ...managed,
  version: "membership-fees-2027-01-03-later",
  prices: managed.prices.map(row => ({
    ...row,
    joiningFeePence: row.joiningFeePence + 30_000,
  })),
});

function pricing(schedule: AgreementFeeSchedule = baseline) {
  return {
    feeSchedule: schedule,
    feeScheduleVersion: schedule.version,
    joiningFeePence: schedule.prices[0].joiningFeePence,
    joiningFees: Object.fromEntries(
      schedule.prices.map(row => [row.membershipType, row.joiningFeePence])
    ),
    paymentDays: [1, 7, 14, 21, 28],
    tiers: (["business_class", "first_class"] as const).map(tier => ({
      tier,
      label: tier === "business_class" ? "Business Class" : "First Class",
      types: schedule.prices.map((row, index) => ({
        type: row.membershipType,
        label: row.membershipType,
        memberCount: index + 1,
        joiningFeePence: row.joiningFeePence,
        monthlyPence:
          tier === "business_class"
            ? row.businessClassMonthlyPence
            : row.firstClassMonthlyPence,
      })),
    })),
  };
}
function session(
  schedule: AgreementFeeSchedule = baseline,
  changes: Record<string, unknown> = {}
) {
  return {
    email: "synthetic-join@example.invalid",
    membershipType: "trio",
    membershipTier: "business_class",
    step: "payment",
    contractSignedAt: new Date("2027-01-02T12:00:00Z"),
    billingRequestFlowUrl: null,
    joiningFeePaidAt: null,
    userId: null,
    feeSchedule: schedule,
    joiningFeePence: schedule.prices[2].joiningFeePence,
    monthlyPence: schedule.prices[2].businessClassMonthlyPence,
    discountCode: null,
    discountedFeePence: null,
    ...changes,
  };
}
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

type Call = { path: string; type: string; input: any };
type Response = unknown | Promise<unknown> | Error;
let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let calls: Call[];
let sessions: Map<string, Response[]>;
let currentPricing: Response;
let startResponse: Response;
let discountResponse: Response;
let externalNetwork: ReturnType<typeof vi.fn>;
let unexpected: string[];

function byText(text: string | RegExp, scope: ParentNode = container) {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(
    button =>
      typeof text === "string"
        ? button.textContent?.includes(text)
        : text.test(button.textContent ?? "")
  );
}
function payButton() {
  return byText(/^(Pay\b|Redirecting)/);
}
function summary() {
  return container.querySelector<HTMLElement>(
    '[aria-label="Joining payment summary"]'
  );
}
function assertNoPay() {
  expect(payButton()?.disabled ?? true).toBe(true);
}
function assertNoInventedPayment() {
  assertNoPay();
  const text = summary()?.textContent ?? "";
  expect(text).not.toMatch(/£(?:0(?:\.00)?|1,?497(?:\.00)?)(?![\d.])/);
  expect(calls.filter(call => call.path === "join.initiatePayment")).toEqual(
    []
  );
}
async function settle() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}
async function mount() {
  await act(async () =>
    root.render(
      React.createElement(
        trpc.Provider,
        { client, queryClient } as any,
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(JoinFlow)
        )
      )
    )
  );
  await settle();
}
async function click(button: HTMLButtonElement | undefined) {
  expect(button, "Expected the real page control to be mounted").toBeDefined();
  await act(async () => {
    button!.click();
  });
  await settle();
}
async function input(selector: string, value: string) {
  const element = container.querySelector<HTMLInputElement>(selector)!;
  expect(element, `Expected actual input ${selector}`).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(element, value);
    element.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}
async function navigate(url: string) {
  await act(async () => {
    window.history.pushState(null, "", url);
  });
  await settle();
}
async function resume(
  token = "original-token",
  responses: Response[] = [session(), session()]
) {
  localStorage.setItem(SESSION_KEY, token);
  sessions.set(token, responses);
  await mount();
}
function expectFee(pounds: string) {
  expect(
    summary(),
    "Actual PaymentStep summary must be mounted"
  ).not.toBeNull();
  expect(summary()!.textContent).toContain(`£${pounds}`);
  const button = payButton();
  expect(button?.textContent).toContain(`Pay £${pounds}`);
  expect(button?.disabled).toBe(false);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  externalNetwork = vi.fn(() => {
    throw new Error("External network forbidden in fee regression tests");
  });
  vi.stubGlobal("fetch", externalNetwork);
  window.history.replaceState(null, "", "/join");
  localStorage.clear();
  calls = [];
  unexpected = [];
  sessions = new Map();
  currentPricing = pricing();
  startResponse = { sessionToken: "started-token", step: "payment" };
  discountResponse = { resolvedFeePence: 12345, savingPence: 137355 };
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  client = trpc.createClient({
    links: [
      () =>
        ({ op }) =>
          observable(observer => {
            calls.push({ path: op.path, type: op.type, input: op.input });
            let response: Response;
            if (op.path === "join.getSession") {
              const token = (op.input as any)?.sessionToken;
              const queue = sessions.get(token);
              if (!queue?.length)
                response = new Error(`Synthetic session missing: ${token}`);
              else response = queue.length > 1 ? queue.shift() : queue[0];
            } else if (op.path === "join.getPricing") response = currentPricing;
            else if (op.path === "join.startSession") response = startResponse;
            else if (op.path === "join.applyDiscountCode")
              response = discountResponse;
            else if (op.path === "join.initiatePayment")
              response = {
                authorisationUrl: `${window.location.origin}/synthetic-provider-handoff`,
              };
            else if (op.path === "auth.me") response = null;
            else {
              unexpected.push(op.path);
              response = new Error(
                `Unexpected synthetic transport path: ${op.path}`
              );
            }
            // Deliver through the real tRPC observable; even late responses are not
            // suppressed by a test owner check. Ownership belongs to the actual page.
            Promise.resolve(response).then(
              value => {
                if (value instanceof Error)
                  observer.error(new TRPCClientError(value.message));
                else {
                  observer.next({ result: { data: value } });
                  observer.complete();
                }
              },
              error => observer.error(new TRPCClientError(error.message))
            );
            return () => {};
          }),
    ],
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  expect(externalNetwork).not.toHaveBeenCalled();
  expect(unexpected).toEqual([]);
  vi.unstubAllGlobals();
});

describe("actual mounted JoinFlow original fee/payment binding", () => {
  it("query-loads the original stored application and displays managed Trio £1,797 despite a later current publication", async () => {
    currentPricing = pricing(later);
    await resume("original-token", [session(managed), session(managed)]);
    expect(
      calls
        .filter(call => call.path === "join.getSession")
        .every(call => call.input.sessionToken === "original-token")
    ).toBe(true);
    expect(
      calls.filter(call => call.path === "join.getSession").length
    ).toBeGreaterThanOrEqual(2);
    expectFee("1,797");
    expect(summary()!.textContent).not.toContain("£2,097");
  });

  it("preserves unchanged default Trio joining £1,497 on the actual payment step", async () => {
    await resume();
    expectFee("1,497");
  });

  it("keeps default Trio Business Class £167 and First Class £207 on the actual plan cards", async () => {
    await mount();
    await click(byText("Trio"));
    const selection = container.querySelector(
      '[aria-label="Membership selection"]'
    )!;
    expect(selection.textContent).toContain("£167");
    expect(selection.textContent).toContain("£207");
    expect(container.textContent).toContain("1,497");
  });

  it("sends the reviewed new feeScheduleVersion when starting a new signup", async () => {
    currentPricing = pricing(managed);
    sessions.set("started-token", [session(managed)]);
    await mount();
    await click(byText("Trio"));
    await input("#email", "new@example.invalid");
    await click(byText("Continue to Contract"));
    expect(
      calls.find(call => call.path === "join.startSession")?.input
    ).toEqual({
      email: "new@example.invalid",
      membershipTier: "business_class",
      membershipType: "trio",
      feeScheduleVersion: managed.version,
    });
    expect(localStorage.getItem(SESSION_KEY)).toBe("started-token");
    expectFee("1,797");
  });

  it("loads an explicit URL payment resume instead of falsely showing completed payment", async () => {
    localStorage.setItem(SESSION_KEY, "unrelated-stored-token");
    sessions.set("url-token", [session(managed), session(managed)]);
    window.history.replaceState(null, "", "/join?step=payment&token=url-token");
    await mount();
    expectFee("1,797");
    expect(container.textContent).not.toContain("Welcome to JLT Group!");
    expect(
      calls
        .filter(call => call.path === "join.getSession")
        .every(call => call.input.sessionToken === "url-token")
    ).toBe(true);
  });

  it("retains the separate completion return route rather than reopening payment", async () => {
    sessions.set("complete-token", [
      session(baseline, { step: "complete", joiningFeePaidAt: new Date() }),
    ]);
    window.history.replaceState(
      null,
      "",
      "/join/complete?token=complete-token"
    );
    await mount();
    expect(container.textContent).toContain("Welcome to JLT Group!");
    assertNoPay();
  });

  it("uses fresh saved discount amount £123.45 and code rather than the initial cached amount", async () => {
    await resume("discount-token", [
      session(),
      session(baseline, {
        discountCode: "HONOURED",
        discountedFeePence: 12345,
      }),
    ]);
    expectFee("123.45");
    expect(summary()!.textContent).toContain("HONOURED");
    expect(summary()!.textContent).not.toContain("£123.00");
    expect(
      calls.filter(call => call.path === "join.applyDiscountCode")
    ).toEqual([]);
  });

  it("hands checkout only its original token and API origin, never a client-supplied fee/version", async () => {
    await resume("original-token", [session(managed), session(managed)]);
    expectFee("1,797");
    await click(payButton());
    expect(
      calls
        .filter(call => call.path === "join.initiatePayment")
        .map(call => call.input)
    ).toEqual([
      { sessionToken: "original-token", origin: window.location.origin },
    ]);
  });

  it("checks out a persisted discounted amount without submitting its displayed value", async () => {
    const saved = session(baseline, {
      discountCode: "HONOURED",
      discountedFeePence: 12345,
    });
    await resume("discount-token", [saved, saved]);
    expectFee("123.45");
    await click(payButton());
    expect(
      calls.find(call => call.path === "join.initiatePayment")?.input
    ).toEqual({
      sessionToken: "discount-token",
      origin: window.location.origin,
    });
  });

  it("does not enable Pay from recovery cache while the fresh owner-bound session query is loading", async () => {
    const fresh = deferred();
    await resume("loading-token", [session(), fresh.promise]);
    assertNoInventedPayment();
    await act(async () => fresh.resolve(session(managed)));
    await settle();
    expectFee("1,797");
  });

  it.each([null, new Error("Session expired")])(
    "fails closed when the fresh payment session is unavailable: %s",
    async unavailable => {
      await resume("unavailable-token", [session(), unavailable]);
      assertNoInventedPayment();
      // A DOM click must not bypass any rendered rejection state.
      if (payButton()) await click(payButton());
      expect(
        calls.filter(call => call.path === "join.initiatePayment")
      ).toEqual([]);
    }
  );

  it("does not invent a default fee when the original recovery session is missing", async () => {
    await resume("missing-token", [null]);
    assertNoInventedPayment();
  });

  it("does not enable Pay for a never-resolved original session", async () => {
    const original = deferred();
    await resume("pending-original", [original.promise]);
    assertNoInventedPayment();
    await act(async () => original.resolve(null));
    await settle();
    assertNoInventedPayment();
  });

  it("does not replace a failed pricing request with £297/£0 cards or an enabled Next", async () => {
    currentPricing = new Error("Synthetic pricing registry unavailable");
    await mount();
    expect(container.textContent).not.toMatch(/£(?:297|0)(?![\d.])/);
    expect(byText("Continue to Contract")?.disabled ?? true).toBe(true);
    expect(calls.filter(call => call.path === "join.startSession")).toEqual([]);
  });

  it("does not show invented cards or allow Next when pricing returns no schedule", async () => {
    currentPricing = null;
    await mount();
    expect(container.textContent).not.toMatch(/£(?:297|0)(?![\d.])/);
    expect(byText("Continue to Contract")?.disabled ?? true).toBe(true);
  });

  it("keeps Next disabled while the actual pricing query is pending", async () => {
    const pending = deferred();
    currentPricing = pending.promise;
    await mount();
    expect(byText("Continue to Contract")?.disabled ?? true).toBe(true);
    expect(container.textContent).not.toMatch(/£(?:297|0)(?![\d.])/);
    await act(async () => pending.resolve(pricing()));
    await settle();
    expect(byText("Continue to Contract")).toBeDefined();
  });

  it("ignores a late old-owner fee response while a different signup token's fresh quote is pending", async () => {
    const old = deferred();
    const current = deferred();
    await resume("old-owner", [session(managed), old.promise]);
    assertNoPay();
    // Navigate actual PaymentStep -> signed contract -> plan, then start a
    // different application. Do not reach into React state or call handlers.
    await click(
      container
        .querySelector("h1")
        ?.parentElement?.parentElement?.querySelector<HTMLButtonElement>(
          "button"
        ) ?? undefined
    );
    expect(container.textContent).toContain("Contract already signed");
    await click(byText("Back to Plan"));
    startResponse = { sessionToken: "new-owner", step: "payment" };
    sessions.set("new-owner", [current.promise]);
    await input("#email", "different@example.invalid");
    await click(byText("Continue to Contract"));
    assertNoPay();
    await act(async () =>
      old.resolve(
        session(managed, {
          discountCode: "OLDOWNER",
          discountedFeePence: 12345,
        })
      )
    );
    await settle();
    assertNoPay();
    expect(summary()?.textContent ?? "").not.toContain("OLDOWNER");
    expect(summary()?.textContent ?? "").not.toContain("£123.45");
    await act(async () => current.resolve(session()));
    await settle();
    expectFee("1,497");
    await click(payButton());
    expect(
      calls
        .filter(call => call.path === "join.initiatePayment")
        .map(call => call.input.sessionToken)
    ).toEqual(["new-owner"]);
  });

  it("disables Pay while applying a real-page discount, then displays the authoritative exact amount", async () => {
    const applied = deferred();
    discountResponse = applied.promise;
    await resume("apply-token", [session(), session()]);
    expectFee("1,497");
    await input("#discount-code", "honoured");
    await click(byText(/^Apply$/));
    expect(
      calls.find(call => call.path === "join.applyDiscountCode")?.input
    ).toEqual({ sessionToken: "apply-token", code: "HONOURED" });
    assertNoPay();
    await act(async () =>
      applied.resolve({ resolvedFeePence: 12345, savingPence: 137355 })
    );
    await settle();
    expectFee("123.45");
    expect(summary()!.textContent).toContain("HONOURED");
    await click(payButton());
    expect(
      calls.find(call => call.path === "join.initiatePayment")?.input
    ).toEqual({ sessionToken: "apply-token", origin: window.location.origin });
  });
});
