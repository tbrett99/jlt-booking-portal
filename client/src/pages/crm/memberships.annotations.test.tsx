// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Only auth, notifications and the transport boundary are replaced. Both pages,
// their tabs, financial cells, follow-up editor and dialogs are real components.
const auth = vi.hoisted(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    delete process.env[key];
  return {
    user: {
      id: 9001,
      name: "Morgan Example",
      role: "super_admin",
      isActive: true,
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: auth.user }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { trpc } from "@/lib/trpc";
import { paymentReadIsolationLink } from "@/lib/payment-read-transport";
import Memberships from "./Memberships";

const readAt = new Date("2026-12-16T09:00:00Z");
const longNote =
  "Fictional internal note: verify the recorded transfer reference and review the cancelled mandate separately; no provider collection or access change is authorised.";
const accounts = [
  {
    userId: 8101,
    name: "Alex Example — Long Fictional Membership Account",
    email: "alex.long.membership@example.invalid",
    uniqueAgentId: "DEMO-8101",
    agentStatus: "cancelled",
    isActive: false,
    accountPresent: true,
    outstandingCount: 2,
    outstandingPence: 17400,
    amountUnknown: false,
    failedAttempts: 2,
    paymentExempt: false,
    ddIssue: false,
    onboardingDd: false,
    mandateStatus: "cancelled",
    mandateId: "MD_FICTIONAL_CANCELLED_8101",
    subscriptionStatus: "cancelled",
    subscriptionId: "SB_FICTIONAL_8101",
    pendingFeeCount: 1,
    deliveryIssueCount: 1,
    mailPendingCount: 2,
    mailAcceptedCount: 3,
    historyReviewRequired: true,
    reviewIssue: false,
    lastSyncedAt: readAt,
    lastError: longNote,
    suspensionReason: null,
    crmHref: "/crm/agents?agent=8101&tab=direct_debit",
  },
  {
    userId: 8102,
    name: "Jamie Example — Suspended Account",
    email: "jamie.membership@example.invalid",
    uniqueAgentId: "DEMO-8102",
    agentStatus: "suspended",
    isActive: false,
    accountPresent: true,
    outstandingCount: 1,
    outstandingPence: 6500,
    amountUnknown: false,
    failedAttempts: 1,
    paymentExempt: false,
    ddIssue: true,
    onboardingDd: false,
    mandateStatus: "cancelled",
    mandateId: "MD_FICTIONAL_8102",
    subscriptionStatus: "active",
    subscriptionId: "SB_FICTIONAL_8102",
    pendingFeeCount: 0,
    deliveryIssueCount: 0,
    mailPendingCount: 0,
    mailAcceptedCount: 0,
    historyReviewRequired: false,
    reviewIssue: true,
    lastSyncedAt: readAt,
    lastError: null,
    suspensionReason: "Manual review — fictional evidence still being checked",
    crmHref: "/crm/agents?agent=8102&tab=direct_debit",
  },
];
const summary = (userId: number) => ({
  userId,
  hasFollowup: true,
  version: 1,
  ownerId: 9001,
  ownerName: "Morgan Example",
  status: "needs_contact",
  nextAction: longNote,
  nextFollowUpDate: "2026-12-16",
  promisedDate: null,
  contactCount: 1,
  lastContactAt: "2026-12-15T10:00:00Z",
  lastSummary: longNote,
  isOverdue: false,
  isDueToday: true,
  isEscalated: false,
});
const fixtures: Record<string, unknown> = {
  "crm.agentCrm.getMembershipsOverview": {
    stats: {
      total: 6,
      active: 3,
      paused: 1,
      in_notice: 0,
      suspended: 1,
      cancelled: 1,
    },
    tierCounts: { "Gold Fictional Tier": 2, "Silver Fictional Tier": 1 },
    inNotice: [],
    paused: [],
    suspended: [],
    cancelledPendingOffboarding: [],
    checklistItems: [],
  },
  "crm.agentCrm.getNewSignUps": [],
  "membershipPayments.overview": {
    readAt,
    health: {
      enabled: false,
      activatedAt: null,
      controlPresent: true,
      feePolicyApproved: false,
      feeAmountPence: null,
      feeCollectionMode: "staff_approval",
      stale: true,
      lastSuccessAt: null,
      lastEventSyncAt: readAt,
      pendingEvents: 2,
      failedEvents: 0,
      recoveryState: "in_progress",
      lastError: null,
      failureNotifications: {
        enabled: false,
        activatedAt: null,
        source: "independent",
        pausedGlobally: true,
      },
    },
    counts: {
      historicalReviewRequiredAgents: 1,
      outstandingPayments: 3,
      arrearsAgents: 2,
      knownOutstandingPence: 23900,
      unknownAmountAgents: 0,
      ddAgents: 1,
      onboardingDdAgents: 0,
      pendingFeeCount: 1,
      deliveryAgents: 1,
      mailAcceptedCount: 3,
    },
  },
  "membershipPayments.listIssues": {
    items: accounts,
    total: 2,
    page: 1,
    totalPages: 1,
  },
  "membershipPayments.followupSummaries": {
    items: accounts.map(account => summary(account.userId)),
    readAt,
  },
  "membershipPayments.followupDigestStatus": {
    enabled: false,
    canConfigure: true,
    setupAvailable: true,
    executionMode: "railway_worker",
    lastRunAt: null,
    lastSuccessAt: null,
    lastError: null,
    deliveryCounts: { review: 1, sending: 0, failed: 0 },
  },
  "membershipPayments.enforcementStatus": {
    actorId: 9001,
    readAt: readAt.toISOString(),
    controlPresent: true,
    enabled: false,
    activatedAt: null,
    lastSuccessAt: null,
    providerVerified: false,
    pendingEvents: 2,
    failedEvents: 0,
    worker: { state: "not_started", record: null, stale: true },
    decisions: { total: 0, shown: 0, limit: 100, truncated: false, counts: {} },
    catchupApprovalRequired: true,
  },
  "membershipPayments.catchupReview": {
    actorId: 9001,
    readAt: readAt.toISOString(),
    total: 0,
    limit: 100,
    truncated: false,
    items: [],
    approvalRequired: true,
    providerVerified: false,
  },
  "membershipPayments.accountDetail": {
    account: { ...accounts[0], lastFailedAt: "2026-12-15T09:00:00Z" },
    payments: [
      {
        id: 1,
        paymentId: "PM_FICTIONAL_8101",
        amountPence: 17400,
        currency: "GBP",
        status: "outstanding",
        lastEventAt: readAt,
      },
    ],
    fees: [
      {
        id: 81,
        runKey: "FICTIONAL_FEE_RUN",
        triggerEventId: "EV_FICTIONAL",
        amountPence: 2500,
        currency: "GBP",
        status: "assessed",
        paymentId: null,
      },
    ],
    mail: [
      {
        id: 82,
        kind: "payment_failed",
        eventId: "EV_FICTIONAL",
        status: "accepted",
        providerMessageId: "MSG_FICTIONAL",
        attempts: 1,
        lastError: null,
      },
    ],
    truncated: { payments: false, fees: false, mail: false },
  },
};
const URL_BASE = "http://memberships-annotations.test/api/trpc";
let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let requests: { path: string; input: unknown; method: string }[];
let escapedNetwork: ReturnType<typeof vi.fn>;

async function settle() {
  for (let turn = 0; turn < 8; turn++)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
}
async function render() {
  await act(async () => {
    root.render(
      <trpc.Provider client={client} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <Memberships />
        </QueryClientProvider>
      </trpc.Provider>
    );
  });
  await settle();
}
function button(label: string) {
  const found = Array.from(
    document.querySelectorAll<HTMLButtonElement>("button")
  ).find(
    node =>
      node.getAttribute("aria-label") === label ||
      node.textContent?.trim() === label
  );
  expect(found, `actual button ${label}`).toBeDefined();
  return found!;
}
async function click(label: string) {
  await act(async () => {
    button(label).click();
  });
  await settle();
}
function section(label: string) {
  const found = container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  expect(found, label).not.toBeNull();
  return found!;
}
function expectReadOnly() {
  expect(requests.every(request => request.method === "GET")).toBe(true);
  expect(
    requests.every(request =>
      Object.prototype.hasOwnProperty.call(fixtures, request.path)
    )
  ).toBe(true);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    vi.stubEnv(key, undefined);
  window.history.replaceState(
    null,
    "",
    "/crm/memberships?attention=payment-failures"
  );
  requests = [];
  escapedNetwork = vi.fn(() => {
    throw new Error("Real network is forbidden");
  });
  vi.stubGlobal("fetch", escapedNetwork);
  const syntheticFetch: typeof fetch = async (urlInput, init) => {
    const url = new URL(String(urlInput));
    if (
      url.origin !== new URL(URL_BASE).origin ||
      (init?.method ?? "GET") !== "GET"
    )
      throw new Error("Only fictional stored-record reads are allowed");
    const paths = url.pathname.split("/api/trpc/")[1].split(",");
    const raw = JSON.parse(url.searchParams.get("input") ?? "{}");
    const results = paths.map((path, index) => {
      const input = superjson.deserialize(
        url.searchParams.has("batch") ? raw[index] : raw
      );
      requests.push({ path, input, method: init?.method ?? "GET" });
      if (!Object.prototype.hasOwnProperty.call(fixtures, path))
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
      paymentReadIsolationLink(
        httpBatchLink({
          url: URL_BASE,
          transformer: superjson,
          fetch: syntheticFetch,
        }),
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
  expectReadOnly();
  expect(escapedNetwork).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Membership payment working queue annotations — real pages", () => {
  it("uses both single-column workspace contracts and keeps all secondary context below the full queue", async () => {
    await render();
    const outer = section("Membership working queues");
    const queue = section("Current payment issue queue");
    const health = section("Payment health and staff reminders");
    const tier = section("Active membership mix");
    expect(
      outer.parentElement?.classList.contains("portal-v2-workspace-single")
    ).toBe(true);
    expect(
      queue.parentElement?.classList.contains("portal-v2-workspace-single")
    ).toBe(true);
    expect(queue.parentElement).toBe(health.parentElement);
    expect(queue.nextElementSibling).toBe(health);
    expect(outer.nextElementSibling).toBe(tier);
    expect(health.classList.contains("portal-v2-rail")).toBe(false);
    expect(tier.classList.contains("portal-v2-rail")).toBe(false);
    expect(container.querySelectorAll(".portal-v2-rail")).toHaveLength(0);
    expect(tier.textContent).toContain("Gold Fictional Tier");
    expect(health.textContent).toContain("Payment automation health");
    expect(health.textContent).toContain("Staff follow-up digest");
    const search = queue.querySelector<HTMLInputElement>(
      'input[aria-label="Search payment issues by agent, email or ID"]'
    )!;
    expect(search.closest("form")?.classList.contains("w-full")).toBe(true);
    expect(search.closest("form")?.className).not.toContain("max-w-xl");
    const table = queue.querySelector("table")!;
    expect(table.className).toContain("table-fixed");
    expect(table.className).toContain("[&_td]:whitespace-normal");
    expect(table.querySelectorAll("col")).toHaveLength(7);
    expect(table.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(queue.textContent).toContain("£174.00");
    expect(queue.textContent).toContain("£65.00");
    expect(queue.textContent).toContain(
      "Mandate cancelled — expected for a cancelled membership"
    );
    expect(queue.textContent).toContain("1 fee(s) pending / review");
    expect(queue.textContent).toContain("3 accepted — not delivery confirmed");
    expect(queue.textContent).toContain("Historical review required");
    expect(queue.textContent).toContain(
      "Manual review — fictional evidence still being checked"
    );
    expect(queue.textContent).toContain(longNote);
    expect(queue.textContent).toContain(
      "Cancelled memberships can still appear"
    );
    expect(health.textContent).toContain("All notification emails are paused");
    expect(health.textContent).toContain(
      "No amount has been approved; no automatic charge is authorised"
    );
    expect(health.textContent).toContain(
      "not proof of collection or email delivery"
    );
    expect(
      requests.find(request => request.path === "membershipPayments.listIssues")
        ?.input
    ).toEqual({ search: "", filter: "all", page: 1, pageSize: 25 });
    expect(
      requests.find(
        request => request.path === "membershipPayments.followupSummaries"
      )?.input
    ).toEqual({ userIds: [8101, 8102] });
  });

  it("preserves the other membership tabs and restores their original secondary rail", async () => {
    await render();
    const tab = Array.from(
      container.querySelectorAll<HTMLElement>('[role="tab"]')
    ).find(node => node.textContent?.trim() === "In Notice")!;
    await act(async () => {
      tab.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0 })
      );
    });
    await settle();
    expect(
      section("Membership working queues").parentElement?.classList.contains(
        "portal-v2-workspace-single"
      )
    ).toBe(false);
    expect(
      section("Active membership mix").classList.contains("portal-v2-rail")
    ).toBe(true);
    expect(container.textContent).toContain("No agents currently in notice");
    expect(
      container.querySelector('[aria-label="Current payment issue queue"]')
    ).toBeNull();
  });

  it("keeps review, verified receipt, ignore and fee dialogs reachable without submitting financial operations", async () => {
    await render();
    const review = section(
      "Current payment issue queue"
    ).querySelector<HTMLButtonElement>("tbody tr button:nth-of-type(2)")!;
    expect(review.textContent).toBe("Review refs");
    await act(async () => {
      review.click();
    });
    await settle();
    expect(
      requests.find(
        request => request.path === "membershipPayments.accountDetail"
      )?.input
    ).toEqual({ userId: 8101 });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Accepted — not delivery confirmed"
    );
    await click("Record payment received");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Exact full amount: £174.00"
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "It does not cancel GoCardless retries or collections"
    );
    await click("Cancel");
    await click("Ignore outstanding payment");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "No money received. This is not proof of payment"
    );
    await click("Cancel");
    await click("Record fee received");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Only this assessed fee; membership arrears remain separate"
    );
    await click("Cancel");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Payment account review"
    );
    expectReadOnly();
  });

  it("retains pause/enable/reconciliation/reminder actions and confirmation gates below the queue", async () => {
    await render();
    for (const label of [
      "Run provider reconciliation",
      "Enable future payment rules",
      "Approve admin fee policy",
      "Enable failed-payment emails",
      "Enable staff reminders",
    ])
      expect(button(label).disabled, label).toBe(false);
    await click("Enable future payment rules");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "ENABLE FUTURE PAYMENT RULES"
    );
    expect(button("Confirm request").disabled).toBe(true);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "No payments will be collected"
    );
    await click("Cancel");
    await click("Approve admin fee policy");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "APPROVE ADMIN FEE POLICY"
    );
    expect(button("Confirm request").disabled).toBe(true);
    await click("Cancel");
    expectReadOnly();
  });
});
