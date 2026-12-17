// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({
  user: {
    id: 7,
    role: "admin",
    isActive: true,
    mustChangePassword: false,
  } as any,
  loading: false,
  error: null as unknown,
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => auth }));
import { trpc } from "@/lib/trpc";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import { PaymentEnforcementStatus } from "./PaymentEnforcementStatus";
const at = "2026-12-17T11:00:00.000Z";
function row(id: number, override = {}) {
  return {
    userId: id,
    name: `Private Fictional Agent ${id}`,
    uniqueAgentId: `TEST-${id}`,
    portalStatus: "active",
    failedAttempts: 3,
    outstandingCount: 2,
    outstandingPence: 17400,
    reasonFlag: false,
    manualReason: false,
    userReason: null,
    crmReason: null,
    historyReviewRequired: false,
    lastSyncedAt: at,
    decision: { state: "missing", record: null },
    processingBlocked: true,
    blockers: ["Future rules are disabled", "Decision evidence is missing"],
    approvalRequired: true,
    ...override,
  };
}
function status(id = 7) {
  return {
    actorId: id,
    readAt: at,
    controlPresent: true,
    enabled: false,
    activatedAt: null,
    lastSuccessAt: null,
    providerVerified: false,
    pendingEvents: 2,
    failedEvents: 134,
    worker: { state: "not_started", record: null, stale: true },
    decisions: {
      total: 0,
      shown: 0,
      limit: 100,
      truncated: false,
      counts: { applied: 0, deferred: 0, stale: 0, unknown: 0 },
    },
    catchupApprovalRequired: true,
  };
}
function review(id = 7) {
  return {
    actorId: id,
    readAt: at,
    total: 2,
    limit: 100,
    truncated: false,
    items: [
      row(42, {
        reasonFlag: true,
        userReason: "non_payment",
        historyReviewRequired: true,
      }),
      row(43, {
        reasonFlag: true,
        manualReason: true,
        crmReason: "",
        outstandingPence: null,
      }),
    ],
    approvalRequired: true,
    providerVerified: false,
  };
}
let fixtures: Record<string, any>;
let host: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let requests: { path: string; input: unknown; method: string }[];
let failure: boolean;
let gate: Promise<void> | undefined;
let escaped: ReturnType<typeof vi.fn>;
let properties: { refreshKey?: string; unavailable?: boolean };
async function settle() {
  for (let i = 0; i < 8; i++)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
}
async function render(locked = false) {
  await act(async () =>
    root.render(
      <PortalSessionContext.Provider
        value={{ locked, retainedUser: locked ? auth.user : null }}
      >
        <trpc.Provider client={client} queryClient={queryClient}>
          <QueryClientProvider client={queryClient}>
            <PaymentEnforcementStatus {...properties} />
          </QueryClientProvider>
        </trpc.Provider>
      </PortalSessionContext.Provider>
    )
  );
  await settle();
}
async function click(text: string) {
  const button = Array.from(host.querySelectorAll("button")).find(
    node => node.textContent?.trim() === text
  );
  expect(button, text).toBeDefined();
  await act(async () => button!.click());
  await settle();
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of [
    "DATABASE_URL",
    "GOCARDLESS_ACCESS_TOKEN",
    "RESEND_API_KEY",
  ])
    vi.stubEnv(key, undefined);
  auth.user = {
    id: 7,
    role: "admin",
    isActive: true,
    mustChangePassword: false,
  };
  auth.loading = false;
  auth.error = null;
  fixtures = {
    "membershipPayments.enforcementStatus": status(),
    "membershipPayments.catchupReview": review(),
  };
  requests = [];
  failure = false;
  gate = undefined;
  properties = {};
  escaped = vi.fn(() => {
    throw new Error("Real network forbidden");
  });
  vi.stubGlobal("fetch", escaped);
  const syntheticFetch: typeof fetch = async (urlInput, init) => {
    const url = new URL(String(urlInput));
    if (
      url.origin !== "http://enforcement-ui.test" ||
      (init?.method ?? "GET") !== "GET"
    )
      throw new Error("Only isolated reads allowed");
    const paths = url.pathname.split("/api/trpc/")[1].split(",");
    const raw = JSON.parse(url.searchParams.get("input") ?? "{}");
    const result = paths.map((path, index) => {
      const input = superjson.deserialize(
        url.searchParams.has("batch") ? raw[index] : raw
      );
      requests.push({ path, input, method: init?.method ?? "GET" });
      if (!Object.hasOwn(fixtures, path))
        throw new Error(`Unexpected read ${path}`);
      return failure
        ? {
            error: superjson.serialize({
              message: "SECRET private server error",
              code: -32603,
              data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
            }),
          }
        : { result: { data: superjson.serialize(fixtures[path]) } };
    });
    if (gate) await gate;
    return new Response(
      JSON.stringify(url.searchParams.has("batch") ? result : result[0]),
      { headers: { "content-type": "application/json" } }
    );
  };
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client = trpc.createClient({
    links: [
      httpBatchLink({
        url: "http://enforcement-ui.test/api/trpc",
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
        request.method === "GET" &&
        Object.hasOwn(fixtures, request.path) &&
        request.input === undefined
    )
  ).toBe(true);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe("actual mounted enforcement status with real tRPC transport", () => {
  it("shows never-started worker and disabled rules, not healthy or activated", async () => {
    await render();
    expect(host.textContent).toContain("Not started / not configured");
    expect(host.textContent).toContain("Disabled / paused");
    expect(host.textContent).toContain("134 failed events");
    expect(host.textContent).toContain("Separately approved catch-up required");
    expect(host.textContent).not.toContain("Private Fictional Agent");
    expect(requests.map(request => request.path).sort()).toEqual([
      "membershipPayments.catchupReview",
      "membershipPayments.enforcementStatus",
    ]);
  });
  it("opens read-only threshold list and only one selected evidence disclosure without more reads", async () => {
    await render();
    await click("Show read-only catch-up review");
    expect(host.textContent).toContain("Private Fictional Agent 42");
    expect(host.textContent).toContain("3 failed attempts");
    expect(host.textContent).toContain("£174.00");
    expect(host.textContent).toContain("Debt amount unknown");
    expect(host.textContent).toContain("Manual/other: Yes — protected");
    await click("Review evidence for agent 42");
    expect(
      host.querySelector(
        '[aria-label="Selected enforcement evidence for agent 42"]'
      )
    ).not.toBeNull();
    expect(host.textContent).toContain("Retained non_payment");
    await click("Review evidence for agent 43");
    expect(
      host.querySelector(
        '[aria-label="Selected enforcement evidence for agent 42"]'
      )
    ).toBeNull();
    expect(
      host.querySelector(
        '[aria-label="Selected enforcement evidence for agent 43"]'
      )
    ).not.toBeNull();
    expect(host.textContent).toContain("Empty string retained — not absent");
    await click("Close selected evidence");
    expect(
      host.querySelector('[aria-label^="Selected enforcement evidence"]')
    ).toBeNull();
    expect(requests).toHaveLength(2);
  });
  it("shows exact whole selection and explicit truncation instead of a false complete total", async () => {
    fixtures["membershipPayments.catchupReview"].total = 105;
    fixtures["membershipPayments.catchupReview"].truncated = true;
    fixtures["membershipPayments.enforcementStatus"].decisions = {
      total: 110,
      shown: 100,
      limit: 100,
      truncated: true,
      counts: { deferred: 90, stale: 10 },
    };
    await render();
    await click("Show read-only catch-up review");
    expect(host.textContent).toContain(
      "105 accounts in the whole selection; showing 2"
    );
    expect(host.textContent).toContain("Truncated: additional accounts");
    expect(host.textContent).toContain("remaining records were not inspected");
  });
  it("successful empty review is distinct from unavailable", async () => {
    fixtures["membershipPayments.catchupReview"] = {
      ...review(),
      total: 0,
      items: [],
    };
    await render();
    await click("Show read-only catch-up review");
    expect(host.textContent).toContain(
      "No matching accounts were returned by this successful stored read"
    );
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
  it("hides private results at refresh start and truthfully rejects late response errors", async () => {
    await render();
    await click("Show read-only catch-up review");
    await click("Review evidence for agent 42");
    let release!: () => void;
    gate = new Promise(resolve => {
      release = resolve;
    });
    failure = true;
    await click("Refresh enforcement evidence");
    expect(host.textContent).toContain("Loading enforcement evidence");
    expect(host.textContent).not.toContain("Private Fictional Agent");
    expect(host.textContent).not.toContain("134 failed events");
    await act(async () => release());
    gate = undefined;
    await settle();
    expect(host.textContent).toContain("could not be verified");
    expect(host.textContent).not.toContain("SECRET");
    expect(host.textContent).not.toContain("Private Fictional Agent");
    failure = false;
    await click("Retry enforcement evidence");
    expect(host.textContent).toContain("Not started / not configured");
    expect(host.textContent).not.toContain("Private Fictional Agent");
  });
  it("clears private evidence on actor change and rejects actor-mismatched results", async () => {
    await render();
    await click("Show read-only catch-up review");
    auth.user = { ...auth.user, id: 8 };
    await render();
    expect(host.textContent).not.toContain("Private Fictional Agent");
    expect(host.textContent).not.toContain("134 failed events");
    expect(host.textContent).toContain("could not be verified");
    fixtures["membershipPayments.enforcementStatus"] = status(8);
    fixtures["membershipPayments.catchupReview"] = review(8);
    await click("Retry enforcement evidence");
    expect(host.textContent).toContain("134 failed events");
  });
  it.each([
    "lock",
    "auth-error",
    "auth-loading",
    "no-actor",
    "inactive",
    "password",
    "agent",
    "parent-error",
  ])(
    "clears private result on %s and suppresses unauthorized reads",
    async mode => {
      await render();
      await click("Show read-only catch-up review");
      const before = requests.length;
      if (mode === "auth-error") auth.error = new Error("SECRET");
      if (mode === "auth-loading") auth.loading = true;
      if (mode === "no-actor") auth.user = null;
      if (mode === "inactive") auth.user.isActive = false;
      if (mode === "password") auth.user.mustChangePassword = true;
      if (mode === "agent") auth.user.role = "agent";
      if (mode === "parent-error") properties.unavailable = true;
      await render(mode === "lock");
      expect(host.textContent).not.toContain("Private Fictional Agent");
      expect(host.textContent).not.toContain("134 failed events");
      expect(host.textContent).toContain("unavailable while");
      expect(requests).toHaveLength(before);
    }
  );
  it("ignores a response for an old actor that completes after the new actor read", async () => {
    let release!: () => void;
    gate = new Promise(resolve => {
      release = resolve;
    });
    await render();
    auth.user = { ...auth.user, id: 8 };
    fixtures["membershipPayments.enforcementStatus"] = status(8);
    fixtures["membershipPayments.catchupReview"] = review(8);
    gate = undefined;
    await render();
    await click("Show read-only catch-up review");
    expect(host.textContent).toContain("Private Fictional Agent 42");
    await act(async () => release());
    await settle();
    expect(host.textContent).toContain("Private Fictional Agent 42");
    expect(host.textContent).not.toContain("could not be verified");
  });
  it("parent refresh changes invalidate private disclosure before new evidence returns", async () => {
    await render();
    await click("Show read-only catch-up review");
    let release!: () => void;
    gate = new Promise(resolve => {
      release = resolve;
    });
    properties.refreshKey = "new";
    await render();
    expect(host.textContent).not.toContain("Private Fictional Agent");
    expect(host.textContent).toContain("Loading enforcement evidence");
    await act(async () => release());
    gate = undefined;
    await settle();
    expect(host.textContent).not.toContain("Private Fictional Agent");
  });
  it.each([
    "wrong-actor",
    "missing-approval",
    "unknown-worker",
    "bad-count",
    "duplicate-id",
    "bad-row",
  ])("does not display malformed %s responses", async mode => {
    if (mode === "wrong-actor")
      fixtures["membershipPayments.catchupReview"].actorId = 8;
    if (mode === "missing-approval")
      delete fixtures["membershipPayments.catchupReview"].approvalRequired;
    if (mode === "unknown-worker")
      fixtures["membershipPayments.enforcementStatus"].worker.state = "healthy";
    if (mode === "bad-count")
      fixtures["membershipPayments.catchupReview"].total = "2";
    if (mode === "duplicate-id")
      fixtures["membershipPayments.catchupReview"].items[1].userId = 42;
    if (mode === "bad-row")
      delete fixtures["membershipPayments.catchupReview"].items[0].manualReason;
    await render();
    expect(host.textContent).toContain("could not be verified");
    expect(host.textContent).not.toContain("Private Fictional Agent");
    expect(host.textContent).not.toContain("134 failed events");
  });
  it("labels stale/unknown worker evidence honestly without claiming readiness", async () => {
    fixtures["membershipPayments.enforcementStatus"].worker.state = "stale";
    await render();
    expect(host.textContent).toContain("Stale — review required");
    await click("Show read-only catch-up review");
    expect(host.textContent).not.toContain("Ready to execute");
  });
});
