// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Clear these before importing the page. No router/server, bootstrap or real DB
// is loaded: trpc.ts and the transport import AppRouter as a type only.
const auth = vi.hoisted(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ]) {
    delete process.env[key];
  }
  return {
    user: { id: 47, role: "super_admin", isActive: true } as {
      id: number;
      role: string;
      isActive: boolean;
    } | null,
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: auth.user }),
}));

import { trpc } from "@/lib/trpc";
import { paymentReadIsolationLink } from "@/lib/payment-read-transport";
import MembershipPaymentIssues from "./MembershipPaymentIssues";

const DB_ENV = [
  "DATABASE_URL",
  "DRIZZLE_DATABASE_URL",
  "MYSQL_URL",
  "DB_HOST",
  "TEST_DATABASE_URL",
];
const URL_BASE = "http://payment-loading.test/api/trpc";
const READS = [
  "membershipPayments.overview",
  "membershipPayments.listIssues",
  "membershipPayments.followupQueue",
  "membershipPayments.followupOwners",
  "membershipPayments.followupDigestStatus",
] as const;
type ReadPath = (typeof READS)[number];

function overview() {
  return {
    readAt: new Date("2026-12-04T09:00:00Z"),
    health: {
      enabled: false,
      activatedAt: null,
      controlPresent: true,
      feePolicyApproved: false,
      feeAmountPence: null,
      feeCollectionMode: "staff_approval",
      stale: true,
      lastSuccessAt: null,
      lastEventSyncAt: null,
      pendingEvents: 0,
      failedEvents: 0,
      recoveryState: "waiting",
      lastError: null,
      failureNotifications: {
        enabled: false,
        activatedAt: null,
        source: "independent",
      },
    },
    counts: {
      historicalReviewRequiredAgents: 0,
      outstandingPayments: 2,
      arrearsAgents: 1,
      knownOutstandingPence: 12000,
      unknownAmountAgents: 0,
      ddAgents: 1,
      onboardingDdAgents: 0,
      pendingFeeCount: 0,
      deliveryAgents: 0,
      mailAcceptedCount: 0,
    },
  };
}
function issues(name = "Fast parent-list agent") {
  return {
    items: [
      {
        userId: 100,
        name,
        email: "agent@example.test",
        uniqueAgentId: "AG-SYNTHETIC",
        agentStatus: "active",
        isActive: true,
        accountPresent: true,
        outstandingCount: 2,
        outstandingPence: 12000,
        amountUnknown: false,
        failedAttempts: 1,
        paymentExempt: false,
        ddIssue: true,
        onboardingDd: false,
        mandateStatus: "cancelled",
        mandateId: null,
        subscriptionStatus: "active",
        subscriptionId: null,
        pendingFeeCount: 0,
        deliveryIssueCount: 0,
        mailPendingCount: 0,
        mailAcceptedCount: 0,
        historyReviewRequired: false,
        reviewIssue: false,
        lastSyncedAt: "2026-12-04T09:00:00Z",
        lastError: null,
        suspensionReason: null,
        crmHref: "/crm/agents/100",
      },
    ],
    total: 1,
    page: 1,
    totalPages: 1,
  };
}
function queue() {
  return {
    items: [
      {
        userId: 101,
        name: "Independently loaded follow-up agent",
        email: "followup@example.test",
        uniqueAgentId: "AG-FOLLOWUP",
        outstandingCount: 2,
        outstandingPence: 12000,
        ddIssue: true,
        onboardingDd: false,
        reviewIssue: false,
        lastSyncedAt: "2026-12-04T09:00:00Z",
        version: 1,
        ownerId: 11,
        ownerName: "Chelsea Crosby",
        status: "needs_contact",
        nextAction: "Call about the stored payment issue",
        nextFollowUpDate: "2026-12-04",
        promisedDate: null,
        noResponseCount: 0,
        contactCount: 0,
        lastContactAt: null,
        lastSummary: null,
        closedAt: null,
        isVirtual: false,
        needsReopen: false,
        isOverdue: false,
        isDueToday: true,
        isEscalated: false,
        canClose: false,
        crmHref: "/crm/agents/101",
      },
    ],
    total: 1,
    page: 1,
    totalPages: 1,
    counts: {
      all: 1,
      mine: 0,
      today: 1,
      overdue: 0,
      never_contacted: 1,
      escalated: 0,
      closed: 0,
    },
    readAt: new Date("2026-12-04T09:00:00Z"),
  };
}
function owners() {
  return {
    owners: [{ id: 11, name: "Chelsea Crosby", email: "chelsea@example.test" }],
    defaultOwnerId: 11,
  };
}
function digest() {
  return {
    enabled: false,
    canConfigure: true,
    setupAvailable: true,
    lastRunAt: null,
    lastSuccessAt: null,
    lastError: null,
    deliveryCounts: { review: 0, sending: 0, failed: 0 },
  };
}
const fixtures: Record<ReadPath, () => unknown> = {
  "membershipPayments.overview": overview,
  "membershipPayments.listIssues": issues,
  "membershipPayments.followupQueue": queue,
  "membershipPayments.followupOwners": owners,
  "membershipPayments.followupDigestStatus": digest,
};
function response(value: unknown) {
  return new Response(
    JSON.stringify({ result: { data: superjson.serialize(value) } }),
    { headers: { "content-type": "application/json" } }
  );
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}

type ReadHandler = () => Response | Promise<Response>;
let handlers: Partial<Record<ReadPath, ReadHandler>>;
let calls: { paths: string[]; init?: RequestInit; url: URL }[];
let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let escapedNetwork: ReturnType<typeof vi.fn>;

const text = () => container.textContent ?? "";
const section = (label: string) => {
  const result = container.querySelector<HTMLElement>(
    `section[aria-label="${label}"]`
  );
  expect(result, `actual ${label} component`).not.toBeNull();
  return result!;
};
function button(label: string) {
  const result = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(
    element =>
      element.textContent?.trim() === label ||
      element.getAttribute("aria-label") === label
  );
  expect(result, `button ${label}`).toBeDefined();
  return result!;
}
// React Query batches observer notifications via zero-delay tasks. Drain those
// tasks without advancing the transport's real production 30-second deadline.
async function settle() {
  for (let turn = 0; turn < 6; turn++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}
async function render() {
  await act(async () => {
    root.render(
      React.createElement(
        trpc.Provider,
        { client, queryClient },
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(MembershipPaymentIssues)
        )
      )
    );
  });
  await settle();
}
async function click(label: string) {
  await act(async () => {
    button(label).click();
  });
  await settle();
}
function expectInitialReads() {
  expect(calls.map(call => call.paths[0]).sort()).toEqual([...READS].sort());
  expect(calls.every(call => call.paths.length === 1)).toBe(true);
  expect(calls.every(call => !call.url.searchParams.has("batch"))).toBe(true);
  expect(calls.every(call => call.init?.credentials === "include")).toBe(true);
}
function expectNoAutomaticWrites() {
  expect(calls.every(call => (call.init?.method ?? "GET") === "GET")).toBe(
    true
  );
  expect(calls.every(call => READS.includes(call.paths[0] as ReadPath))).toBe(
    true
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
}
function expectMoneyControlsDisabled() {
  for (const label of [
    "Run provider reconciliation",
    "Enable future payment rules",
    "Approve admin fee policy",
  ]) {
    expect(button(label).disabled, label).toBe(true);
  }
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
  });
  vi.setSystemTime(new Date("2026-12-04T09:00:00Z"));
  for (const key of DB_ENV) vi.stubEnv(key, undefined);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  auth.user = { id: 47, role: "super_admin", isActive: true };
  calls = [];
  handlers = {};
  escapedNetwork = vi.fn(() => {
    throw new Error("Unexpected real network access");
  });
  vi.stubGlobal("fetch", escapedNetwork);
  const syntheticFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const paths = url.pathname.split("/api/trpc/")[1]?.split(",") ?? [];
    calls.push({ paths, init, url });
    if (
      url.origin !== new URL(URL_BASE).origin ||
      paths.length !== 1 ||
      !READS.includes(paths[0] as ReadPath) ||
      (init?.method ?? "GET") !== "GET"
    ) {
      throw new Error(
        "Unexpected request: only synthetic payment reads allowed"
      );
    }
    const path = paths[0] as ReadPath;
    return handlers[path]?.() ?? response(fixtures[path]());
  };
  queryClient = new QueryClient({
    // Do not override the page's retry/refetch options: test those real options.
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  client = trpc.createClient({
    links: [
      paymentReadIsolationLink(
        httpBatchLink({
          url: URL_BASE,
          transformer: superjson,
          fetch: syntheticFetch,
        }),
        // Deliberately omit timeoutMs: exercise the production 30,000ms default.
        { url: URL_BASE, fetch: syntheticFetch }
      ),
    ],
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  queryClient.clear();
  container.remove();
  expect(escapedNetwork).not.toHaveBeenCalled();
  expectNoAutomaticWrites();
  for (const key of DB_ENV) expect(process.env[key]).toBeUndefined();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("MembershipPaymentIssues actual DOM + isolated tRPC transport", () => {
  it("does not hold fast parent records behind a stalled queue; owners and digest settle independently", async () => {
    const heldQueue = deferred<Response>();
    const heldOwners = deferred<Response>();
    const heldDigest = deferred<Response>();
    handlers["membershipPayments.followupQueue"] = () => heldQueue.promise;
    handlers["membershipPayments.followupOwners"] = () => heldOwners.promise;
    handlers["membershipPayments.followupDigestStatus"] = () =>
      heldDigest.promise;
    await render();

    expectInitialReads();
    expect(text()).toContain("Fast parent-list agent");
    expect(text()).toContain("£120.00");
    expect(text()).toContain("Automation paused");
    expect(text()).not.toContain(
      "Checking current mandate and payment records"
    );
    expect(text()).not.toContain("Checking health");
    expect(button("Refresh view").disabled).toBe(false);
    expect(section("Payment follow-up queue").textContent).toContain(
      "Loading follow-ups…"
    );
    expect(button("Refresh queue").disabled).toBe(true);
    expect(section("Payment follow-up staff reminders").textContent).toContain(
      "Loading reminder status…"
    );

    heldOwners.resolve(response(owners()));
    await settle();
    expect(
      section("Payment follow-up queue").querySelector("select")?.textContent
    ).toContain("Chelsea Crosby");
    expect(section("Payment follow-up staff reminders").textContent).toContain(
      "Loading reminder status…"
    );
    expect(section("Payment follow-up queue").textContent).toContain(
      "Loading follow-ups…"
    );

    heldDigest.resolve(response(digest()));
    await settle();
    expect(section("Payment follow-up staff reminders").textContent).toContain(
      "Paused"
    );
    expect(button("Enable staff reminders").disabled).toBe(false);
    expect(section("Payment follow-up queue").textContent).toContain(
      "Loading follow-ups…"
    );
    expect(text()).toContain("Fast parent-list agent");

    heldQueue.resolve(response(queue()));
    await settle();
    expect(section("Payment follow-up queue").textContent).toContain(
      "Independently loaded follow-up agent"
    );
    expect(text()).not.toContain("Loading follow-ups…");
    await advance(120_000);
    expectInitialReads();
  });

  it("ends a non-cooperative queue read at 30 seconds with a neutral error, never empty-success, auto-send or polling", async () => {
    // Ignore AbortSignal on purpose: the link, not fetch cooperation, owns timeout.
    const held = deferred<Response>();
    handlers["membershipPayments.followupQueue"] = () => held.promise;
    await render();
    expectInitialReads();
    await advance(29_999);
    expect(section("Payment follow-up queue").textContent).toContain(
      "Loading follow-ups…"
    );
    expect(text()).toContain("Fast parent-list agent");
    await advance(1);
    expect(
      calls.find(call => call.paths[0] === "membershipPayments.followupQueue")
        ?.init?.signal?.aborted
    ).toBe(true);
    // Fake timers schedule tasks created inside a timer at the next millisecond.
    // The transport has aborted at 30,000; allow its observer render at 30,001.
    await advance(1);

    const queueSection = section("Payment follow-up queue");
    expect(queueSection.querySelector('[role="alert"]')?.textContent).toContain(
      "The follow-up queue could not refresh"
    );
    expect(queueSection.textContent).not.toContain("Loading follow-ups…");
    expect(queueSection.textContent).not.toContain(
      "No follow-ups match this view"
    );
    expect(queueSection.textContent).not.toContain("0 follow-up(s)");
    expect(button("Refresh queue").disabled).toBe(false);
    expect(text()).toContain("Fast parent-list agent");
    expect(text()).not.toContain(
      "Checking current mandate and payment records"
    );
    expect(section("Payment follow-up staff reminders").textContent).toContain(
      "Paused"
    );
    expect(section("Failed-payment emails").textContent).toContain("Paused");
    expect(text()).toContain("Automation paused");
    expect(
      calls.find(call => call.paths[0] === "membershipPayments.followupQueue")
        ?.init?.signal?.aborted
    ).toBe(true);

    await advance(300_000);
    expectInitialReads();
    // A late success must not replace the timeout with a misleading clear queue.
    held.resolve(response({ ...queue(), items: [], total: 0 }));
    await settle();
    expect(queueSection.querySelector('[role="alert"]')).not.toBeNull();
    expect(queueSection.textContent).not.toContain(
      "No follow-ups match this view"
    );
    expectInitialReads();
  });

  it.each(["overview", "listIssues"] as const)(
    "bounds stalled %s with cached rows withheld and payment/activation controls disabled on error",
    async read => {
      queryClient.setQueryData(
        getQueryKey(trpc.membershipPayments.overview, {}, "query"),
        overview()
      );
      queryClient.setQueryData(
        getQueryKey(
          trpc.membershipPayments.listIssues,
          { search: "", filter: "all", page: 1, pageSize: 25 },
          "query"
        ),
        issues("Cached row must not be trusted")
      );
      handlers[`membershipPayments.${read}`] = () =>
        new Promise<Response>(() => {});
      await render();
      expectInitialReads();
      expect(text()).not.toContain("Cached row must not be trusted");
      expect(text()).toContain("Checking current mandate and payment records");
      expect(section("Payment follow-up queue").textContent).toContain(
        "Independently loaded follow-up agent"
      );

      await advance(30_000);
      await advance(1);
      expect(text()).toContain("Payment issues unavailable");
      expect(text()).toContain("This payment records read took too long");
      expect(text()).toContain(
        "Do not interpret unavailable or cached data as no issues"
      );
      expect(text()).toContain("Issue list unavailable");
      expect(text()).not.toContain(
        "Checking current mandate and payment records"
      );
      expect(text()).not.toContain("Cached row must not be trusted");
      expect(text()).not.toContain("Fast parent-list agent");
      expect(text()).not.toContain("No records match this filter");
      expect(button("Refresh view").disabled).toBe(false);
      expectMoneyControlsDisabled();
      if (read === "overview") {
        expect(button("Enable failed-payment emails").disabled).toBe(true);
      }
      await advance(300_000);
      expectInitialReads();
    }
  );

  it("makes exactly one new queue read on manual Refresh after an error, then renders success without mutations", async () => {
    handlers["membershipPayments.followupQueue"] = () =>
      new Response("PRIVATE GATEWAY DETAILS", {
        status: 502,
        headers: { "content-type": "text/plain" },
      });
    await render();
    expectInitialReads();
    expect(section("Payment follow-up queue").textContent).toContain(
      "The follow-up queue could not refresh"
    );
    expect(text()).not.toContain("PRIVATE GATEWAY DETAILS");
    await advance(60_000);
    expectInitialReads();

    delete handlers["membershipPayments.followupQueue"];
    await click("Refresh queue");
    expect(calls).toHaveLength(READS.length + 1);
    expect(calls.at(-1)?.paths).toEqual(["membershipPayments.followupQueue"]);
    const queueSection = section("Payment follow-up queue");
    expect(queueSection.textContent).toContain(
      "Independently loaded follow-up agent"
    );
    expect(queueSection.querySelector('[role="alert"]')).toBeNull();
    expect(queueSection.textContent).not.toContain("Loading follow-ups…");
    expect(button("Refresh queue").disabled).toBe(false);
    expect(text()).toContain("Fast parent-list agent");
    await advance(300_000);
    expect(calls).toHaveLength(READS.length + 1);
  });

  it.each(["agent", "staff", "signed out"])(
    "does not mount payment, queue or digest reads for %s",
    async role => {
      auth.user =
        role === "signed out" ? null : { id: 47, role, isActive: true };
      await render();
      expect(text()).toContain("restricted to authorised staff");
      expect(container.querySelector("section")).toBeNull();
      expect(container.querySelector("button")).toBeNull();
      await advance(300_000);
      expect(calls).toEqual([]);
    }
  );
});
