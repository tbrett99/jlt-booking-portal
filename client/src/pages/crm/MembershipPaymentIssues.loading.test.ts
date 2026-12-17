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
  "membershipPayments.followupSummaries",
  "membershipPayments.followupDigestStatus",
  "membershipPayments.enforcementStatus",
  "membershipPayments.catchupReview",
] as const;
const ALLOWED_READS = [...READS, "membershipPayments.followupDetail"] as const;
type ReadPath = (typeof ALLOWED_READS)[number];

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
function summaries() {
  return {
    items: [
      {
        userId: 100,
        hasFollowup: true,
        version: 1,
        ownerId: 11,
        ownerName: "Chelsea Crosby",
        status: "needs_contact",
        nextAction: "Call about the stored payment issue",
        nextFollowUpDate: "2026-12-04",
        promisedDate: null,
        contactCount: 1,
        lastContactAt: "2026-12-02T10:00:00Z",
        lastSummary: "Internal saved note",
        isOverdue: false,
        isDueToday: true,
        isEscalated: false,
      },
    ],
    readAt: new Date("2026-12-04T09:00:00Z"),
  };
}
function detail(userId = 100, name = "Fast parent-list agent") {
  return {
    item: {
      ...issues(name).items[0],
      ...summaries().items[0],
      userId,
      name,
      isVirtual: false,
      needsReopen: false,
      canClose: false,
      noResponseCount: 0,
      closedAt: null,
    },
    owners: [{ id: 11, name: "Chelsea Crosby", email: "chelsea@example.test" }],
    defaultOwnerId: 11,
    today: "2026-12-04",
    historyTruncated: false,
    history: [
      {
        id: 1,
        userId,
        requestId: "hidden-request",
        actorId: 47,
        actorName: "Staff Reviewer",
        version: 1,
        kind: "contact",
        channel: "email",
        occurredAt: "2026-12-02T10:00:00Z",
        note: `History for ${name}`,
        status: "needs_contact",
        ownerId: 11,
        nextAction: "Call again",
        nextFollowUpDate: "2026-12-04",
        promisedDate: null,
        createdAt: "2026-12-02T10:01:00Z",
      },
    ],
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
function enforcementStatus() {
  return {
    actorId: 47,
    readAt: "2026-12-04T09:00:00Z",
    controlPresent: true,
    enabled: false,
    activatedAt: null,
    lastSuccessAt: null,
    providerVerified: false,
    pendingEvents: 0,
    failedEvents: 0,
    worker: { state: "not_started", record: null, stale: true },
    decisions: {
      total: 0,
      shown: 0,
      limit: 100,
      truncated: false,
      counts: {},
    },
    catchupApprovalRequired: true,
  };
}
function catchupReview() {
  return {
    actorId: 47,
    readAt: "2026-12-04T09:00:00Z",
    total: 0,
    limit: 100,
    truncated: false,
    items: [],
    approvalRequired: true,
    providerVerified: false,
  };
}
const fixtures: Record<ReadPath, () => unknown> = {
  "membershipPayments.overview": overview,
  "membershipPayments.listIssues": issues,
  "membershipPayments.followupSummaries": summaries,
  "membershipPayments.followupDetail": detail,
  "membershipPayments.followupDigestStatus": digest,
  "membershipPayments.enforcementStatus": enforcementStatus,
  "membershipPayments.catchupReview": catchupReview,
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

type ReadHandler = (input: any) => Response | Promise<Response>;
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
    ...document.querySelectorAll<HTMLButtonElement>("button"),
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
function expectInitialReads(withSummary = true, withEnforcement = true) {
  const expected = READS.filter(
    path =>
      (withSummary || path !== "membershipPayments.followupSummaries") &&
      (withEnforcement ||
        (path !== "membershipPayments.enforcementStatus" &&
          path !== "membershipPayments.catchupReview"))
  );
  expect(calls.map(call => call.paths[0]).sort()).toEqual(expected.sort());
  expect(calls.every(call => call.paths.length === 1)).toBe(true);
  expect(calls.every(call => !call.url.searchParams.has("batch"))).toBe(true);
  expect(calls.every(call => call.init?.credentials === "include")).toBe(true);
}
function expectNoAutomaticWrites() {
  expect(calls.every(call => (call.init?.method ?? "GET") === "GET")).toBe(
    true
  );
  expect(
    calls.every(call => ALLOWED_READS.includes(call.paths[0] as ReadPath))
  ).toBe(true);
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
      !ALLOWED_READS.includes(paths[0] as ReadPath) ||
      (init?.method ?? "GET") !== "GET"
    ) {
      throw new Error(
        "Unexpected request: only synthetic payment reads allowed"
      );
    }
    const path = paths[0] as ReadPath;
    return handlers[path]?.(requestInput(url)) ?? response(fixtures[path]());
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

// Coverage replacement: queue/owners are deliberately no longer page reads.
// The former hung-queue, 30s timeout/late-success, explicit retry and independent
// owner/digest cases now assert hung summaries + independent digest + same rows.
// Both original cached financial-read timeout cases and role/no-write checks stay.
function requestInput(url: URL): any {
  return superjson.deserialize(
    JSON.parse(url.searchParams.get("input") ?? "{}")
  );
}
const pathCalls = (path: ReadPath) =>
  calls.filter(call => call.paths[0] === path);
const metadata = (userId = 100) =>
  container.querySelector(`[data-followup-user-id="${userId}"]`)?.textContent ??
  "";
function financialRows() {
  return [...container.querySelectorAll("tbody tr")].map(row =>
    [...row.querySelectorAll("td")].slice(0, 5).map(cell => cell.textContent)
  );
}
async function inputValue(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}

// Original list fixtures intentionally include cohorts excluded from the legacy
// queue. Summary payloads contain NO financial fields and can never replace them.
function variedIssues() {
  const base = issues().items[0];
  return {
    items: [
      {
        ...base,
        userId: 203,
        name: "Cancelled obligations",
        agentStatus: "cancelled",
        isActive: false,
        outstandingCount: 2,
        outstandingPence: 17400,
        ddIssue: false,
        mandateId: "MD_CANCELLED",
        subscriptionId: "SB_CANCELLED",
        pendingFeeCount: 1,
        deliveryIssueCount: 1,
        mailPendingCount: 2,
        mailAcceptedCount: 3,
        historyReviewRequired: true,
      },
      {
        ...base,
        userId: 105,
        name: "Review only",
        outstandingCount: 0,
        outstandingPence: 0,
        failedAttempts: 0,
        ddIssue: false,
        mandateStatus: "active",
        reviewIssue: true,
      },
      {
        ...base,
        userId: 401,
        name: "Mail only exempt",
        outstandingCount: 0,
        outstandingPence: 0,
        failedAttempts: 0,
        paymentExempt: true,
        ddIssue: false,
        deliveryIssueCount: 2,
        mailPendingCount: 1,
      },
    ],
    total: 3,
    page: 1,
    totalPages: 1,
  };
}

function expectOriginalFinancials() {
  expect(container.querySelectorAll("table")).toHaveLength(1);
  expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
  expect(
    [...container.querySelectorAll("tbody tr")].map(
      row => row.querySelector("td")?.textContent
    )
  ).toEqual(
    expect.arrayContaining([
      expect.stringContaining("Cancelled obligations"),
      expect.stringContaining("Review only"),
      expect.stringContaining("Mail only exempt"),
    ])
  );
  expect(text()).toContain("£174.00");
  expect(text()).toContain("1 fee(s) pending / review");
  expect(text()).toContain("1 mail issue(s) · 2 queued");
  expect(text()).toContain("3 accepted — not delivery confirmed");
  expect(text()).toContain(
    "Mandate cancelled — expected for a cancelled membership"
  );
  expect(text()).toContain("MD_CANCELLED");
  expect(text()).toContain("SB_CANCELLED");
  expect(text()).toContain("Historical review required");
  expect(text()).toContain("Reconciliation review needed");
  expect(text()).toContain("Payment exempt");
  expect(text()).toContain("3 matching agent(s) · Page 1 of 1 · 25 per page");
  expect(
    container.querySelector('[aria-label="Payment follow-up queue"]')
  ).toBeNull();
  expect(calls.some(call => call.paths[0].includes("followupQueue"))).toBe(
    false
  );
  expect(calls.some(call => call.paths[0].includes("followupOwners"))).toBe(
    false
  );
}

describe("MembershipPaymentIssues actual DOM + isolated tRPC transport", () => {
  it("keeps exactly the original rows/figures visible behind hung summaries while digest settles independently", async () => {
    const held = deferred<Response>();
    const heldDigest = deferred<Response>();
    handlers["membershipPayments.listIssues"] = () => response(variedIssues());
    handlers["membershipPayments.followupSummaries"] = () => held.promise;
    handlers["membershipPayments.followupDigestStatus"] = () =>
      heldDigest.promise;
    await render();
    expectInitialReads();
    expectOriginalFinancials();
    const original = financialRows();
    expect(
      requestInput(pathCalls("membershipPayments.followupSummaries")[0].url)
    ).toEqual({ userIds: [203, 105, 401] });
    expect(metadata(203)).toContain("Loading follow-up…");
    expect(metadata(203)).not.toContain("Never contacted");
    expect(text()).toContain("Automation paused");
    expect(text()).not.toContain(
      "Checking current mandate and payment records"
    );
    expect(button("Refresh view").disabled).toBe(false);
    expect(section("Payment follow-up staff reminders").textContent).toContain(
      "Loading reminder status…"
    );
    heldDigest.resolve(response(digest()));
    await settle();
    expect(section("Payment follow-up staff reminders").textContent).toContain(
      "Paused"
    );
    expect(button("Enable staff reminders").disabled).toBe(false);
    expect(metadata(203)).toContain("Loading follow-up…");
    held.resolve(
      response({
        ...summaries(),
        items: [{ ...summaries().items[0], userId: 203 }],
      })
    );
    await settle();
    expect(metadata(203)).toContain("Chelsea Crosby");
    expect(metadata(105)).toContain("Follow-up unavailable");
    expect(metadata(105)).not.toContain("Never contacted");
    expect(financialRows()).toEqual(original);
    expectOriginalFinancials();
    await advance(120_000);
    expectInitialReads();
  });

  it("ends a non-cooperative summary read at 30 seconds without hiding rows or claiming no history; rejects late success", async () => {
    const held = deferred<Response>();
    handlers["membershipPayments.followupSummaries"] = () => held.promise;
    await render();
    expectInitialReads();
    const original = financialRows();
    await advance(29_999);
    expect(metadata()).toContain("Loading follow-up…");
    expect(text()).toContain("Fast parent-list agent");
    await advance(1);
    expect(
      pathCalls("membershipPayments.followupSummaries")[0].init?.signal?.aborted
    ).toBe(true);
    await advance(1);
    expect(metadata()).toContain("Follow-up unavailable");
    expect(metadata()).not.toContain("Never contacted");
    expect(metadata()).not.toContain("Not started");
    expect(text()).toContain(
      "unavailable details do not mean no chase history"
    );
    expect(button("Retry follow-up details").disabled).toBe(false);
    expect(text()).toContain("Fast parent-list agent");
    expect(text()).toContain("£120.00");
    expect(financialRows()).toEqual(original);
    expect(section("Payment follow-up staff reminders").textContent).toContain(
      "Paused"
    );
    expect(section("Failed-payment emails").textContent).toContain("Paused");
    expect(text()).toContain("Automation paused");
    await advance(300_000);
    held.resolve(response({ ...summaries(), items: [] }));
    await settle();
    expect(metadata()).toContain("Follow-up unavailable");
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
      expectInitialReads(false, false);
      expect(text()).not.toContain("Cached row must not be trusted");
      expect(text()).toContain("Checking current mandate and payment records");
      expect(pathCalls("membershipPayments.followupSummaries")).toHaveLength(0);
      expect(
        section("Payment follow-up staff reminders").textContent
      ).toContain("Paused");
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
      if (read === "overview")
        expect(button("Enable failed-payment emails").disabled).toBe(true);
      await advance(300_000);
      expectInitialReads(false, false);
    }
  );

  it("retries only summaries explicitly after error without mutating, polling or changing any original financial row", async () => {
    handlers["membershipPayments.listIssues"] = () => response(variedIssues());
    handlers["membershipPayments.followupSummaries"] = () =>
      new Response("PRIVATE GATEWAY DETAILS", {
        status: 502,
        headers: { "content-type": "text/plain" },
      });
    await render();
    expectInitialReads();
    expectOriginalFinancials();
    const original = financialRows();
    await advance(1);
    expect(metadata(203)).toContain("Follow-up unavailable");
    expect(text()).not.toContain("PRIVATE GATEWAY DETAILS");
    await advance(60_000);
    expectInitialReads();
    handlers["membershipPayments.followupSummaries"] = () =>
      response({
        ...summaries(),
        items: variedIssues().items.map(row => ({
          ...summaries().items[0],
          userId: row.userId,
        })),
      });
    await click("Retry follow-up details");
    expect(calls).toHaveLength(READS.length + 1);
    expect(calls.at(-1)?.paths).toEqual([
      "membershipPayments.followupSummaries",
    ]);
    expect(metadata(203)).toContain("Chelsea Crosby");
    expect(metadata(105)).toContain("Internal saved note");
    expect(text()).not.toContain("Some follow-up details are unavailable");
    expect(financialRows()).toEqual(original);
    expectOriginalFinancials();
    await advance(300_000);
    expect(calls).toHaveLength(READS.length + 1);
  });

  it("conceals cached summary claims when its refetch fails without concealing the current financial row", async () => {
    queryClient.setQueryData(
      getQueryKey(
        trpc.membershipPayments.followupSummaries,
        { userIds: [100] },
        "query"
      ),
      {
        ...summaries(),
        items: [
          {
            ...summaries().items[0],
            ownerName: "Stale owner must not be trusted",
            lastSummary: "Stale note must not be trusted",
          },
        ],
      }
    );
    handlers["membershipPayments.followupSummaries"] = () =>
      new Response("PRIVATE UPSTREAM", {
        status: 502,
        headers: { "content-type": "text/plain" },
      });
    await render();
    await advance(1);
    expect(metadata()).toContain("Follow-up unavailable");
    expect(metadata()).not.toContain("Never contacted");
    expect(metadata()).not.toContain("Not started");
    expect(text()).not.toContain("Stale owner must not be trusted");
    expect(text()).not.toContain("Stale note must not be trusted");
    expect(text()).not.toContain("PRIVATE UPSTREAM");
    expect(text()).toContain("Fast parent-list agent");
    expect(text()).toContain("£120.00");
    expect(button("Refresh view").disabled).toBe(false);
    expectInitialReads();
  });

  it("does not read summaries for an empty original cohort or turn typed search drafts into metadata queries", async () => {
    handlers["membershipPayments.listIssues"] = () =>
      response({ ...issues(), items: [], total: 0 });
    await render();
    expectInitialReads(false);
    expect(text()).toContain("No records match this filter");
    expect(pathCalls("membershipPayments.followupSummaries")).toHaveLength(0);
    await inputValue(
      container.querySelector(
        'input[aria-label="Search payment issues by agent, email or ID"]'
      )!,
      "Not submitted"
    );
    expectInitialReads(false);
    expect(pathCalls("membershipPayments.listIssues")).toHaveLength(1);
    expect(pathCalls("membershipPayments.followupSummaries")).toHaveLength(0);
  });

  it("matches metadata strictly by exact numeric ID, never by result order; rejects foreign/string/duplicate IDs", async () => {
    handlers["membershipPayments.listIssues"] = () => response(variedIssues());
    const base = summaries().items[0];
    handlers["membershipPayments.followupSummaries"] = () =>
      response({
        ...summaries(),
        items: [
          {
            ...base,
            userId: 401,
            ownerName: "Mail owner",
            lastSummary: "Mail note",
          },
          { ...base, userId: 999, ownerName: "Foreign owner" },
          { ...base, userId: "105", ownerName: "String ID owner" },
          {
            ...base,
            userId: 203,
            ownerName: "Cancelled owner",
            lastSummary: "Cancelled note",
          },
        ],
      });
    await render();
    expectOriginalFinancials();
    await advance(1);
    expect(metadata(401)).toContain("Mail owner");
    expect(metadata(401)).not.toContain("Cancelled note");
    expect(metadata(203)).toContain("Cancelled owner");
    expect(metadata(203)).not.toContain("Mail note");
    expect(metadata(105)).toContain("Follow-up unavailable");
    expect(text()).not.toContain("Foreign owner");
    expect(text()).not.toContain("String ID owner");
    handlers["membershipPayments.followupSummaries"] = () =>
      response({
        ...summaries(),
        items: [
          { ...base, userId: 203, ownerName: "Duplicate one" },
          { ...base, userId: 203, ownerName: "Duplicate two" },
        ],
      });
    await click("Retry follow-up details");
    expect(metadata(203)).toContain("Follow-up unavailable");
    expect(text()).not.toContain("Duplicate one");
    expect(text()).not.toContain("Duplicate two");
  });

  it("shows unsaved metadata as Not started without fabricated historical due dates or chase history", async () => {
    handlers["membershipPayments.followupSummaries"] = () =>
      response({
        ...summaries(),
        items: [
          {
            ...summaries().items[0],
            hasFollowup: false,
            status: null,
            version: 0,
            nextFollowUpDate: "2001-01-01",
            nextAction: "Invented old action",
            lastSummary: "Invented old note",
            lastContactAt: "2001-01-01",
            isOverdue: true,
            isEscalated: true,
          },
        ],
      });
    await render();
    await advance(1);
    expect(metadata()).toContain("Not started");
    expect(metadata()).toContain("Never contacted");
    expect(metadata()).toContain("Follow-up date: Not set");
    expect(metadata()).not.toContain("Overdue");
    expect(metadata()).not.toContain("2001");
    expect(metadata()).not.toContain("Invented");
    expect(metadata()).not.toContain("Escalation needed");
    expect(pathCalls("membershipPayments.followupDetail")).toHaveLength(0);
  });

  it.each([
    [105, "Review only"],
    [401, "Mail only exempt"],
  ] as const)(
    "opens Log chase for original review/mail-only account %s with its exact ID/name and history, no duplicate financial summary",
    async (id, name) => {
      handlers["membershipPayments.listIssues"] = () =>
        response(variedIssues());
      handlers["membershipPayments.followupDetail"] = input =>
        response(detail(input.userId, name));
      await render();
      expect(pathCalls("membershipPayments.followupDetail")).toHaveLength(0);
      await click(`Log chase for ${name}`);
      expect(
        requestInput(pathCalls("membershipPayments.followupDetail")[0].url)
      ).toEqual({ userId: id });
      const dialog = document.querySelector('[role="dialog"]');
      expect(dialog?.textContent).toContain(`Payment follow-up · ${name}`);
      expect(dialog?.textContent).toContain(`History for ${name}`);
      expect(dialog?.textContent).toContain("Staff Reviewer");
      expect(dialog?.textContent).not.toContain("£120.00");
      expect(dialog?.textContent).toContain("No message will be sent");
      await click("Close panel");
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expectOriginalFinancials();
    }
  );

  it("preserves exact listIssues search/filter/page inputs, source order and server totals instead of filtering metadata", async () => {
    handlers["membershipPayments.listIssues"] = input =>
      response({
        ...variedIssues(),
        items: variedIssues().items.slice().reverse(),
        total: 51,
        page: input.page,
        totalPages: 3,
      });
    await render();
    expect(
      requestInput(pathCalls("membershipPayments.listIssues")[0].url)
    ).toEqual({ search: "", filter: "all", page: 1, pageSize: 25 });
    expect(
      [...container.querySelectorAll("tbody tr")].map(
        row =>
          row.querySelector("td")?.textContent?.split("agent@example.test")[0]
      )
    ).toEqual(["Mail only exempt", "Review only", "Cancelled obligations"]);
    expect(text()).toContain(
      "51 matching agent(s) · Page 1 of 3 · 25 per page"
    );
    await click("Next page");
    expect(
      requestInput(pathCalls("membershipPayments.listIssues").at(-1)!.url)
    ).toEqual({ search: "", filter: "all", page: 2, pageSize: 25 });
    await inputValue(
      container.querySelector(
        'input[aria-label="Search payment issues by agent, email or ID"]'
      )!,
      "  untouched source  "
    );
    await click("Search");
    expect(
      requestInput(pathCalls("membershipPayments.listIssues").at(-1)!.url)
    ).toEqual({
      search: "untouched source",
      filter: "all",
      page: 1,
      pageSize: 25,
    });
    await act(async () => {
      const trigger = container.querySelector(
        '[aria-label="Filter payment issues"]'
      )!;
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });
    await settle();
    const option = [...document.querySelectorAll('[role="option"]')].find(
      node => node.textContent === "Needs review"
    );
    expect(option).toBeDefined();
    await act(async () => {
      option!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();
    expect(
      requestInput(pathCalls("membershipPayments.listIssues").at(-1)!.url)
    ).toEqual({
      search: "untouched source",
      filter: "review",
      page: 1,
      pageSize: 25,
    });
    expect(
      requestInput(
        pathCalls("membershipPayments.followupSummaries").at(-1)!.url
      )
    ).toEqual({ userIds: [401, 105, 203] });
    expect(container.querySelectorAll("table")).toHaveLength(1);
  });

  it.each(["agent", "staff", "signed out"])(
    "does not mount payment, summary or digest reads for %s",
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
