// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  user: null as any,
  loading: false,
  error: null as any,
  query: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mock.user,
    loading: mock.loading,
    error: mock.error,
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: { mfaSupport: { rolloutStatus: { query: mock.query } } },
    }),
  },
}));
import AgentSecurityRollout from "../client/src/pages/crm/AgentSecurityRollout";
import { PortalSessionContext } from "../client/src/contexts/PortalSessionContext";
const ADMIN = {
  id: 901,
  openId: "staff",
  email: "staff@example.test",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  readOnly: false,
};
const agent = (id = 2, patch = {}) => ({
  id,
  name: `Agent ${id}`,
  email: `agent${id}@example.test`,
  authenticatorEnabled: false,
  recoveryPending: false,
  passkeyCount: 0,
  ...patch,
});
let host: HTMLDivElement;
let root: Root;
function deferred() {
  let resolve!: (value: any) => void;
  let reject!: (value: any) => void;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function render(locked = false) {
  await act(async () => {
    root.render(
      React.createElement(
        PortalSessionContext.Provider,
        { value: { locked, retainedUser: mock.user } },
        React.createElement(AgentSecurityRollout)
      )
    );
  });
}
async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find(
    b => b.textContent === label
  )!;
  expect(button).toBeDefined();
  await act(async () => button.click());
}
const text = () => host.textContent!;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.fetch.mockImplementation(() => {
    throw new Error("Network forbidden");
  });
  vi.stubGlobal("fetch", mock.fetch);
  mock.user = { ...ADMIN };
  mock.loading = false;
  mock.error = null;
  mock.query.mockResolvedValue({ agents: [agent()], nextCursor: null });
  (window as any).happyDOM.setURL(
    "https://portal.example.test/crm/agents/security-rollout"
  );
  window.history.replaceState(null, "", "/crm/agents/security-rollout");
  document.cookie =
    "is_impersonating=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("actual AgentSecurityRollout DOM and private-read ownership", () => {
  it("renders real bounded progress, recovery priority, optional passkeys and selected CRM links", async () => {
    mock.query.mockResolvedValue({
      agents: [
        agent(2, { authenticatorEnabled: true }),
        agent(3, {
          authenticatorEnabled: true,
          recoveryPending: true,
          passkeyCount: 2,
        }),
        agent(4),
      ],
      nextCursor: null,
    });
    await render();
    expect(mock.query).toHaveBeenCalledTimes(1);
    expect(mock.query).toHaveBeenCalledWith({ afterId: undefined, limit: 25 });
    expect(host.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(text()).toContain("Enabled");
    expect(text()).toContain("Recovery pending");
    expect(text()).toContain("Not set up");
    expect(text()).toContain("Set up");
    expect(
      host.querySelector('a[href="/crm/agents?agent=3&tab=security"]')
    ).not.toBeNull();
    expect(mock.fetch).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mock.query).toHaveBeenCalledTimes(1);
  });
  it("navigates Next/Previous using bounded cursors and refresh never retains old rows", async () => {
    mock.query
      .mockResolvedValueOnce({ agents: [agent(2)], nextCursor: 2 })
      .mockResolvedValueOnce({ agents: [agent(3)], nextCursor: null })
      .mockResolvedValueOnce({ agents: [agent(2)], nextCursor: 2 });
    await render();
    await click("Next");
    expect(mock.query).toHaveBeenLastCalledWith({ afterId: 2, limit: 25 });
    expect(text()).toContain("Agent 3");
    expect(text()).not.toContain("Agent 2");
    await click("Previous");
    expect(mock.query).toHaveBeenLastCalledWith({
      afterId: undefined,
      limit: 25,
    });
    const waiting = deferred();
    mock.query.mockReturnValueOnce(waiting.promise);
    await click("Refresh");
    expect(text()).toContain("Loading agent security progress");
    expect(host.querySelector("tbody")).toBeNull();
    await act(async () =>
      waiting.resolve({ agents: [agent(5)], nextCursor: null })
    );
    expect(text()).toContain("Agent 5");
  });
  it("shows Loading/error/Retry, clears old rows and never automatically retries", async () => {
    const waiting = deferred();
    mock.query.mockReturnValueOnce(waiting.promise);
    await render();
    expect(text()).toContain("Loading agent security progress");
    await act(async () => waiting.reject(new Error("PRIVATE SESSION TOKEN")));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(text()).not.toContain("PRIVATE");
    expect(mock.query).toHaveBeenCalledTimes(1);
    await click("Retry");
    expect(mock.query).toHaveBeenCalledTimes(2);
    expect(text()).toContain("Agent 2");
    mock.query.mockRejectedValueOnce(new Error("offline"));
    await click("Refresh");
    expect(host.querySelector("tbody")).toBeNull();
  });
  it("shows successful empty page distinctly from error", async () => {
    mock.query.mockResolvedValue({ agents: [], nextCursor: null });
    await render();
    expect(text()).toContain("No eligible active agents");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
  it.each([
    { isActive: false },
    { portalStatus: "onboarding" },
    { mustChangePassword: true },
    { readOnly: true },
    { role: "agent" },
    { supportImpersonation: true },
    { isCron: true },
    { id: -1 },
  ])("denies ineligible actor %j without reads", async patch => {
    mock.user = { ...ADMIN, ...patch };
    await render();
    expect(mock.query).not.toHaveBeenCalled();
    expect(host.querySelector("tbody")).toBeNull();
  });
  it.each([
    "locked",
    "logout",
    "authLoading",
    "authError",
    "impersonation",
    "role",
    "inactive",
    "route",
  ])("removes rows synchronously on %s lifecycle change", async change => {
    await render();
    expect(text()).toContain("Agent 2");
    if (change === "logout") mock.user = null;
    if (change === "authLoading") mock.loading = true;
    if (change === "authError") mock.error = new Error("expired");
    if (change === "impersonation")
      document.cookie = "is_impersonating=1; path=/";
    if (change === "role") mock.user = { ...ADMIN, role: "agent" };
    if (change === "inactive") mock.user = { ...ADMIN, isActive: false };
    if (change === "route")
      await act(async () => {
        window.history.pushState(null, "", "/crm/agents");
      });
    await render(change === "locked");
    expect(host.querySelector("tbody")).toBeNull();
    expect(mock.query).toHaveBeenCalledTimes(1);
  });
  it("rejects late old-account rows and only displays the fresh keyed actor result", async () => {
    const old = deferred();
    const fresh = deferred();
    mock.query
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(fresh.promise);
    await render();
    mock.user = { ...ADMIN, id: 902, openId: "second-staff" };
    await render();
    await act(async () =>
      old.resolve({ agents: [agent(99)], nextCursor: null })
    );
    expect(text()).not.toContain("Agent 99");
    await act(async () =>
      fresh.resolve({ agents: [agent(3)], nextCursor: null })
    );
    expect(text()).toContain("Agent 3");
  });
  it.each(["lock", "logout", "impersonation", "route"])(
    "ignores deferred read after %s",
    async change => {
      const pending = deferred();
      mock.query.mockReturnValueOnce(pending.promise);
      await render();
      if (change === "logout") mock.user = null;
      if (change === "impersonation")
        document.cookie = "is_impersonating=1; path=/";
      if (change === "route")
        await act(async () => {
          window.history.pushState(null, "", "/crm/agents");
          window.dispatchEvent(new PopStateEvent("popstate"));
        });
      await render(change === "lock");
      await act(async () =>
        pending.resolve({ agents: [agent(99)], nextCursor: null })
      );
      expect(text()).not.toContain("Agent 99");
    }
  );
  it("drops visible rows on an impersonation focus event without any new fetch", async () => {
    await render();
    document.cookie = "is_impersonating=1; path=/";
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(host.querySelector("tbody")).toBeNull();
    expect(mock.query).toHaveBeenCalledTimes(1);
  });
  it.each([
    { agents: [agent(2), agent(2)], nextCursor: null },
    { agents: [agent(3), agent(2)], nextCursor: null },
    {
      agents: Array.from({ length: 26 }, (_, i) => agent(i + 2)),
      nextCursor: null,
    },
    { agents: [agent(2, { recoveryPending: true })], nextCursor: null },
    { agents: [agent(2)], nextCursor: 1 },
    { agents: [agent(2, { secret: "PRIVATE" })], nextCursor: null },
  ])("fails closed on malformed/beyond-boundary RPC page %#", async result => {
    mock.query.mockResolvedValue(result);
    await render();
    expect(host.querySelector("tbody")).toBeNull();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });
});
