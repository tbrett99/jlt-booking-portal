// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Only authentication and transports are synthetic. Memberships, payment queue,
// enforcement panel, reminders, controls, tabs and dialogs are real components.
const auth = vi.hoisted(() => ({
  user: {
    id: 9001,
    role: "super_admin",
    name: "Morgan Example",
    isActive: true,
    mustChangePassword: false,
  },
  loading: false,
  error: null,
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => auth }));
import { trpc } from "@/lib/trpc";
import Memberships from "./Memberships";
const at = new Date("2026-12-17T11:00:00Z");
const account = {
  userId: 8101,
  name: "Existing Queue Agent",
  email: "queue@example.invalid",
  uniqueAgentId: "TEST-8101",
  agentStatus: "active",
  portalStatus: "active",
  isActive: true,
  accountPresent: true,
  outstandingCount: 2,
  outstandingPence: 17400,
  failedAttempts: 3,
  amountUnknown: false,
  paymentExempt: false,
  ddIssue: false,
  onboardingDd: false,
  mandateStatus: "active",
  mandateId: "MD_SYNTHETIC",
  subscriptionStatus: "active",
  subscriptionId: "SB_SYNTHETIC",
  pendingFeeCount: 0,
  deliveryIssueCount: 0,
  mailPendingCount: 0,
  mailAcceptedCount: 0,
  historyReviewRequired: true,
  reviewIssue: true,
  lastSyncedAt: at,
  lastError: null,
  suspensionReason: null,
  crmHref: "/crm/agents?agent=8101&tab=dd",
};
const summary = {
  userId: 8101,
  hasFollowup: true,
  version: 1,
  ownerId: 9001,
  ownerName: "Morgan Example",
  status: "needs_contact",
  nextAction: "Preserved existing staff chase",
  nextFollowUpDate: "2026-12-17",
  promisedDate: null,
  contactCount: 1,
  lastContactAt: at.toISOString(),
  lastSummary: "Existing contact evidence",
  isOverdue: false,
  isDueToday: true,
  isEscalated: false,
};
function buildFixtures(): Record<string, unknown> {
  return {
    "crm.agentCrm.getMembershipsOverview": {
      stats: {
        total: 1,
        active: 1,
        paused: 0,
        in_notice: 0,
        suspended: 0,
        cancelled: 0,
      },
      tierCounts: { "Existing Gold Tier": 1 },
      inNotice: [],
      paused: [],
      suspended: [],
      cancelledPendingOffboarding: [],
      checklistItems: [],
    },
    "crm.agentCrm.getNewSignUps": [],
    "membershipPayments.overview": {
      readAt: at,
      counts: {
        historicalReviewRequiredAgents: 1,
        outstandingPayments: 2,
        arrearsAgents: 1,
        knownOutstandingPence: 17400,
        unknownAmountAgents: 0,
        ddAgents: 0,
        onboardingDdAgents: 0,
        pendingFeeCount: 0,
        deliveryAgents: 0,
        mailAcceptedCount: 0,
      },
      health: {
        enabled: false,
        activatedAt: null,
        controlPresent: true,
        feePolicyApproved: false,
        feeAmountPence: null,
        feeCollectionMode: "staff_approval",
        stale: true,
        lastSuccessAt: null,
        lastEventSyncAt: at,
        pendingEvents: 0,
        failedEvents: 134,
        recoveryState: "review_required",
        lastError: null,
        failureNotifications: {
          enabled: true,
          activatedAt: at,
          source: "independent",
          pausedGlobally: false,
        },
      },
    },
    "membershipPayments.listIssues": {
      items: [account],
      total: 1,
      page: 1,
      totalPages: 1,
    },
    "membershipPayments.followupSummaries": { items: [summary], readAt: at },
    "membershipPayments.followupDigestStatus": {
      enabled: false,
      canConfigure: true,
      setupAvailable: true,
      executionMode: "railway_worker",
      lastRunAt: null,
      lastSuccessAt: null,
      lastError: null,
      deliveryCounts: { review: 0, sending: 0, failed: 0 },
    },
    "membershipPayments.enforcementStatus": {
      actorId: 9001,
      readAt: at.toISOString(),
      controlPresent: true,
      enabled: false,
      activatedAt: null,
      lastSuccessAt: null,
      providerVerified: false,
      pendingEvents: 0,
      failedEvents: 134,
      worker: { state: "not_started", record: null, stale: true },
      decisions: {
        total: 1,
        shown: 1,
        limit: 100,
        truncated: false,
        counts: { historical_review: 1 },
      },
      catchupApprovalRequired: true,
    },
    "membershipPayments.catchupReview": {
      actorId: 9001,
      readAt: at.toISOString(),
      total: 1,
      limit: 100,
      truncated: false,
      approvalRequired: true,
      providerVerified: false,
      items: [
        {
          userId: 8101,
          name: "Catch-up Fictional Agent",
          uniqueAgentId: "TEST-8101",
          portalStatus: "active",
          failedAttempts: 3,
          outstandingCount: 2,
          outstandingPence: 17400,
          reasonFlag: true,
          manualReason: false,
          userReason: "non_payment",
          crmReason: null,
          historyReviewRequired: true,
          lastSyncedAt: at.toISOString(),
          decision: { state: "missing", record: null },
          processingBlocked: true,
          blockers: [
            "Retained non_payment reason — separate approval required",
            "Current provider evidence unverified",
          ],
          approvalRequired: true,
        },
      ],
    },
    "membershipPayments.accountDetail": {
      account,
      payments: [
        {
          id: 1,
          paymentId: "PM_SYNTHETIC",
          amountPence: 17400,
          currency: "GBP",
          status: "outstanding",
          lastEventAt: at,
        },
      ],
      fees: [],
      mail: [],
      truncated: { payments: false, fees: false, mail: false },
    },
  };
}
let fixtures: Record<string, unknown>;
let root: Root;
let host: HTMLDivElement;
let queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let requests: { path: string; input: unknown; method: string }[];
let escaped: ReturnType<typeof vi.fn>;
async function settle() {
  for (let i = 0; i < 10; i++)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
}
async function click(text: string) {
  const node = Array.from(document.querySelectorAll("button")).find(
    button =>
      button.textContent?.trim() === text ||
      button.getAttribute("aria-label") === text
  );
  expect(node, text).toBeDefined();
  await act(async () => node!.click());
  await settle();
}
async function mount() {
  await act(async () =>
    root.render(
      <trpc.Provider client={client} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <Memberships />
        </QueryClientProvider>
      </trpc.Provider>
    )
  );
  await settle();
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "GOCARDLESS_ACCESS_TOKEN",
    "RESEND_API_KEY",
  ])
    vi.stubEnv(key, undefined);
  window.history.replaceState(
    null,
    "",
    "/crm/memberships?attention=payment-failures"
  );
  fixtures = buildFixtures();
  requests = [];
  escaped = vi.fn(() => {
    throw new Error("External network forbidden");
  });
  vi.stubGlobal("fetch", escaped);
  const syntheticFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (
      url.origin !== "http://membership-enforcement.test" ||
      (init?.method ?? "GET") !== "GET"
    )
      throw new Error("Only read-only synthetic transport allowed");
    const raw = JSON.parse(url.searchParams.get("input") ?? "{}");
    const results = url.pathname
      .split("/api/trpc/")[1]
      .split(",")
      .map((path, index) => {
        const input = superjson.deserialize(
          url.searchParams.has("batch") ? raw[index] : raw
        );
        requests.push({ path, input, method: init?.method ?? "GET" });
        if (!Object.hasOwn(fixtures, path))
          throw new Error(`Unexpected read ${path}`);
        return { result: { data: superjson.serialize(fixtures[path]) } };
      });
    return new Response(
      JSON.stringify(url.searchParams.has("batch") ? results : results[0]),
      { headers: { "content-type": "application/json" } }
    );
  };
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client = trpc.createClient({
    links: [
      httpBatchLink({
        url: "http://membership-enforcement.test/api/trpc",
        transformer: superjson,
        fetch: syntheticFetch,
      }),
    ],
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  host.remove();
  expect(escaped).not.toHaveBeenCalled();
  expect(
    requests.every(
      request =>
        request.method === "GET" && Object.hasOwn(fixtures, request.path)
    )
  ).toBe(true);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe("existing Memberships page enforcement mount", () => {
  it("mounts exactly one secondary enforcement panel without squeezing or replacing the existing working queue", async () => {
    await mount();
    const queue = host.querySelector(
      '[aria-label="Current payment issue queue"]'
    )!;
    const secondary = host.querySelector(
      '[aria-label="Payment health and staff reminders"]'
    )!;
    expect(
      host.querySelectorAll(
        '[aria-label="Membership payment enforcement evidence"]'
      )
    ).toHaveLength(1);
    expect(
      secondary.contains(
        host.querySelector(
          '[aria-label="Membership payment enforcement evidence"]'
        )
      )
    ).toBe(true);
    expect(queue.nextElementSibling).toBe(secondary);
    expect(queue.parentElement?.className).toContain(
      "portal-v2-workspace-single"
    );
    expect(host.querySelectorAll(".portal-v2-rail")).toHaveLength(0);
    expect(queue.textContent).toContain("Existing Queue Agent");
    expect(queue.textContent).toContain("£174.00");
    expect(queue.textContent).toContain("Preserved existing staff chase");
    expect(secondary.textContent).toContain("Staff follow-up digest");
    expect(secondary.textContent).toContain("Payment automation health");
    expect(host.textContent).toContain("Existing Gold Tier");
    expect(secondary.textContent).toContain("Not started / not configured");
    expect(secondary.textContent).toContain("Disabled / paused");
    expect(secondary.textContent).toContain("134 failed events");
    expect(
      requests.find(request => request.path === "membershipPayments.listIssues")
        ?.input
    ).toEqual({ search: "", filter: "all", page: 1, pageSize: 25 });
    expect(
      requests.find(
        request => request.path === "membershipPayments.followupSummaries"
      )?.input
    ).toEqual({ userIds: [8101] });
    expect(
      requests
        .filter(request =>
          [
            "membershipPayments.enforcementStatus",
            "membershipPayments.catchupReview",
          ].includes(request.path)
        )
        .every(request => request.input === undefined)
    ).toBe(true);
  });
  it("preserves existing manual review and policy/reminder controls while new disclosure remains read-only", async () => {
    await mount();
    for (const label of [
      "Enable future payment rules",
      "Approve admin fee policy",
      "Run provider reconciliation",
      "Enable staff reminders",
      "Refresh view",
    ])
      expect(
        Array.from(host.querySelectorAll("button")).some(
          node => node.textContent?.trim() === label
        )
      ).toBe(true);
    await click("Show read-only catch-up review");
    await click("Review evidence for agent 8101");
    expect(
      host.querySelector(
        '[aria-label="Selected enforcement evidence for agent 8101"]'
      )
    ).not.toBeNull();
    expect(host.textContent).toContain("Retained non_payment");
    const existingReview = Array.from(host.querySelectorAll("button")).find(
      node => node.textContent?.trim() === "Review refs"
    );
    expect(existingReview).toBeDefined();
    await act(async () => existingReview!.click());
    await settle();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Existing Queue Agent");
    expect(dialog?.textContent).toContain("Record payment received");
    expect(dialog?.textContent).toContain("Ignore outstanding payment");
    expect(
      requests.some(
        request => request.path === "membershipPayments.accountDetail"
      )
    ).toBe(true);
  });
  it("keeps private catch-up closed after the existing page Refresh view rereads", async () => {
    await mount();
    await click("Show read-only catch-up review");
    expect(host.textContent).toContain("Catch-up Fictional Agent");
    await click("Refresh view");
    expect(host.textContent).not.toContain("Catch-up Fictional Agent");
    expect(host.textContent).toContain("Show read-only catch-up review");
    expect(
      requests.filter(
        request => request.path === "membershipPayments.enforcementStatus"
      ).length
    ).toBeGreaterThan(1);
  });
});
