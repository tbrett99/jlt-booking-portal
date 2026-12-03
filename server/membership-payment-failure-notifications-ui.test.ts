// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  role: "super_admin" as string,
  health: null as any,
  overviewError: null as Error | null,
  overviewFetching: false,
  overviewLoading: false,
  issueError: null as Error | null,
  mutations: vi.fn(),
  invalidate: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { role: mocks.role } }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.success, error: mocks.error },
}));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): unknown =>
    new Proxy(
      {},
      {
        get: (_target, key: string) => {
          if (key === "useUtils") return () => node();
          if (key === "invalidate")
            return (...args: unknown[]) => mocks.invalidate(path, ...args);
          if (key === "useMutation")
            return function useMockMutation(options: any = {}) {
              const [isPending, setPending] = React.useState(false);
              const [error, setError] = React.useState<Error | null>(null);
              return {
                isPending,
                error,
                reset: () => setError(null),
                mutate: (input: unknown) => {
                  setPending(true);
                  setError(null);
                  void (async () => {
                    try {
                      const result = await mocks.mutations(path, input);
                      await options.onSuccess?.(result);
                    } catch (cause) {
                      setError(cause as Error);
                      await options.onError?.(cause);
                    } finally {
                      setPending(false);
                    }
                  })();
                },
              };
            };
          if (key === "useQuery")
            return () =>
              path === "membershipPayments.overview"
                ? {
                    data: {
                      health: mocks.health,
                      counts: {},
                      readAt: new Date("2026-12-03T17:20:00Z"),
                    },
                    isLoading: mocks.overviewLoading,
                    isFetching: mocks.overviewFetching,
                    error: mocks.overviewError,
                    refetch: vi.fn(),
                  }
                : {
                    data: { items: [], total: 0, page: 1, totalPages: 1 },
                    isLoading: false,
                    isFetching: false,
                    error: mocks.issueError,
                    refetch: vi.fn(),
                  };
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
  return { trpc: node() };
});
import MembershipPaymentIssues from "../client/src/pages/crm/MembershipPaymentIssues";

let root: Root;
let container: HTMLDivElement;
const activation = new Date("2026-12-03T17:25:00Z");
const guardrail =
  "New failures only. Does not enable fees or automatic suspension. Historical events stay under review.";
function section() {
  return container.querySelector<HTMLElement>(
    'section[aria-label="Failed-payment emails"]'
  )!;
}
function button() {
  const result = section().querySelector<HTMLButtonElement>("button");
  expect(result).not.toBeNull();
  return result!;
}
async function render() {
  await act(async () => {
    root.render(React.createElement(MembershipPaymentIssues));
  });
}
async function click() {
  await act(async () => {
    button().click();
  });
}
function deferred() {
  let resolve!: (value?: unknown) => void;
  const promise = new Promise(resolvePromise => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
function expectEmailOnlyRequest(enabled: boolean) {
  expect(mocks.mutations.mock.calls).toEqual([
    ["membershipPayments.setFailureNotifications", { enabled }],
  ]);
  expect(mocks.invalidate.mock.calls).toEqual([
    ["membershipPayments.overview"],
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.role = "super_admin";
  mocks.overviewError = null;
  mocks.issueError = null;
  mocks.overviewFetching = false;
  mocks.overviewLoading = false;
  mocks.health = {
    enabled: false,
    activatedAt: null,
    controlPresent: true,
    feePolicyApproved: false,
    feeAmountPence: 2500,
    feeCollectionMode: "staff_approval",
    stale: true,
    lastSuccessAt: null,
    lastEventSyncAt: new Date("2026-12-03T00:05:59Z"),
    pendingEvents: 5,
    failedEvents: 118,
    recoveryState: "review_required",
    lastError: "118 provider events require review",
    failureNotifications: {
      enabled: false,
      activatedAt: null,
      source: "independent",
    },
  };
  mocks.mutations.mockImplementation(async (_path, input) => {
    const result = {
      enabled: input.enabled,
      activatedAt: activation,
      source: "independent",
    };
    mocks.health.failureNotifications = {
      ...mocks.health.failureNotifications,
      ...result,
    };
    return result;
  });
  mocks.invalidate.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("independent failed-payment emails (actual DOM, synthetic health, mocked mutations only)", () => {
  it("allows email-only enable despite stale health, 118 failed events, no completed scan and unapproved fees", async () => {
    await render();
    expect(container.textContent).toContain("Provider recovery needs review");
    expect(container.textContent).toContain("118");
    expect(section().textContent).toContain("Paused");
    expect(section().textContent).toContain(guardrail);
    expect(button().textContent).toBe("Enable");
    expect(button().getAttribute("aria-label")).toBe(
      "Enable failed-payment emails"
    );
    expect(button().disabled).toBe(false);
    expect(mocks.mutations).not.toHaveBeenCalled();
    await click();
    expectEmailOnlyRequest(true);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(section().querySelector("input")).toBeNull();
    expect(section().textContent).toContain("Enabled");
    expect(button().textContent).toBe("Pause");
    expect(mocks.success).toHaveBeenCalledWith(
      expect.stringContaining("new failures only")
    );
    expect(mocks.success).toHaveBeenCalledWith(
      expect.stringContaining("Fees and automatic suspension unchanged")
    );
    expect(mocks.mutations.mock.calls.map(([name]) => name)).toEqual([
      "membershipPayments.setFailureNotifications",
    ]);
    expect(mocks.health.enabled).toBe(false);
    expect(mocks.health.activatedAt).toBeNull();
    expect(mocks.health.feePolicyApproved).toBe(false);
    expect(container.textContent).toContain("Enable future payment rules");
    expect(container.textContent).toContain("Approve admin fee policy");
    expect(container.textContent).toContain("Run provider reconciliation");
  });

  it("pauses only emails even when payment rules remain enabled", async () => {
    mocks.health.enabled = true;
    mocks.health.activatedAt = activation;
    mocks.health.failureNotifications = {
      enabled: true,
      activatedAt: activation,
      source: "independent",
    };
    await render();
    expect(button().textContent).toBe("Pause");
    await click();
    expectEmailOnlyRequest(false);
    expect(section().textContent).toContain("Paused");
    expect(mocks.health.enabled).toBe(true);
    expect(container.textContent).toContain("Pause payment rules");
    expect(mocks.success).toHaveBeenCalledWith(
      "Failed-payment emails paused. Payment rules unchanged."
    );
  });

  it.each(["admin", "agent"])(
    "does not let %s enable email notifications",
    async role => {
      mocks.role = role;
      await render();
      expect(
        container.querySelector(
          'button[aria-label="Enable failed-payment emails"]'
        )
      ).toBeNull();
      expect(
        container.querySelector(
          'button[aria-label="Pause failed-payment emails"]'
        )
      ).toBeNull();
      if (role === "admin") expect(section().textContent).toContain("Paused");
      else
        expect(container.textContent).toContain(
          "restricted to authorised staff"
        );
      expect(mocks.mutations).not.toHaveBeenCalled();
    }
  );

  it("locks duplicate clicks through mutation and overview invalidation", async () => {
    const mutation = deferred();
    const refresh = deferred();
    mocks.mutations.mockReturnValue(mutation.promise);
    mocks.invalidate.mockReturnValue(refresh.promise);
    await render();
    await click();
    expect(button().disabled).toBe(true);
    expect(button().textContent).toBe("Saving…");
    await click();
    expect(mocks.mutations).toHaveBeenCalledTimes(1);
    await act(async () => {
      mutation.resolve({
        enabled: true,
        activatedAt: activation,
        source: "independent",
      });
    });
    expect(button().disabled).toBe(true);
    expect(mocks.invalidate).toHaveBeenCalledWith(
      "membershipPayments.overview"
    );
    await act(async () => {
      refresh.resolve();
    });
    expect(button().disabled).toBe(false);
    expect(mocks.mutations).toHaveBeenCalledTimes(1);
  });

  it("reports rejection without implying successful enable, and permits retry", async () => {
    mocks.mutations.mockRejectedValue(new Error("Setting unavailable"));
    await render();
    await click();
    expect(mocks.error).toHaveBeenCalledWith(
      "Failed-payment email setting not confirmed: Setting unavailable"
    );
    expect(mocks.success).not.toHaveBeenCalled();
    expect(mocks.invalidate).not.toHaveBeenCalled();
    expect(section().textContent).toContain("Paused");
    expect(button().disabled).toBe(false);
    expect(mocks.mutations.mock.calls).toEqual([
      ["membershipPayments.setFailureNotifications", { enabled: true }],
    ]);
  });

  it.each([true, false])(
    "falls back to old payment-rule notification state enabled=%s without automatic changes",
    async enabled => {
      delete mocks.health.failureNotifications;
      mocks.health.enabled = enabled;
      mocks.health.activatedAt = enabled ? activation : null;
      await render();
      expect(button().textContent).toBe(enabled ? "Pause" : "Enable");
      expect(section().textContent).toContain(enabled ? "Enabled" : "Paused");
      expect(section().querySelector("[title]")?.getAttribute("title")).toBe(
        `Activated: ${enabled ? activation.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "Not recorded"}`
      );
      expect(mocks.mutations).not.toHaveBeenCalled();
      await click();
      expectEmailOnlyRequest(!enabled);
    }
  );

  it("keeps explicit independent pause authoritative even when legacy rules are enabled", async () => {
    mocks.health.enabled = true;
    mocks.health.activatedAt = activation;
    await render();
    expect(section().textContent).toContain("Paused");
    expect(button().textContent).toBe("Enable");
    expect(mocks.mutations).not.toHaveBeenCalled();
  });

  it("shows global pause, allows independent activation, and never unpauses global notifications", async () => {
    mocks.health.failureNotifications.pausedGlobally = true;
    await render();
    expect(section().textContent).toContain(
      "All notification emails are paused"
    );
    expect(button().disabled).toBe(false);
    await click();
    expectEmailOnlyRequest(true);
    expect(section().textContent).toContain(
      "All notification emails are paused"
    );
    expect(mocks.health.failureNotifications.pausedGlobally).toBe(true);
    expect(mocks.success).toHaveBeenCalledWith(
      expect.stringContaining("All notification emails are paused")
    );
  });

  it.each([
    "fetching",
    "loading",
    "read error",
    "missing control",
    "missing health",
  ])(
    "locks unavailable setting during %s without hiding known paused state",
    async state => {
      if (state === "fetching") mocks.overviewFetching = true;
      if (state === "loading") mocks.overviewLoading = true;
      if (state === "read error")
        mocks.overviewError = new Error("Stored overview unavailable");
      if (state === "missing control") mocks.health.controlPresent = false;
      if (state === "missing health") mocks.health = undefined;
      await render();
      expect(section().textContent).toContain(
        state === "missing health" ? "Unavailable" : "Paused"
      );
      expect(button().disabled).toBe(true);
      await click();
      expect(mocks.mutations).not.toHaveBeenCalled();
    }
  );

  it("does not couple email-only enable to an unrelated issue-list read error", async () => {
    mocks.issueError = new Error("Issue list unavailable");
    await render();
    expect(button().disabled).toBe(false);
    await click();
    expectEmailOnlyRequest(true);
  });
});
