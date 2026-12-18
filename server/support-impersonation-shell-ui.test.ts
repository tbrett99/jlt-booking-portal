// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
  user: null as any,
  status: null as any,
  loading: false,
  statusRead: vi.fn(),
  activity: vi.fn(),
  authRead: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  stop: vi.fn(),
  cancelMe: vi.fn(),
  setMe: vi.fn(),
  challengeRead: vi.fn(),
  verifyMfa: vi.fn(),
  cancelMfa: vi.fn(),
  assign: vi.fn(),
  reload: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Network forbidden in support shell tests");
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        auth: {
          me: { query: transport.authRead },
          loginWithPassword: { mutate: transport.login },
          logout: { mutate: transport.logout },
        },
        portalSession: {
          status: { query: transport.statusRead },
          activity: { mutate: transport.activity },
        },
        users: { stopImpersonating: { mutate: transport.stop } },
        mfa: {
          verifyLogin: { mutate: transport.verifyMfa },
          cancelLogin: { mutate: transport.cancelMfa },
        },
      },
      auth: {
        me: {
          cancel: transport.cancelMe,
          setData: transport.setMe,
          invalidate: vi.fn(),
        },
      },
    }),
    auth: {
      me: {
        useQuery: () => ({
          data: transport.user,
          error: null,
          isLoading: transport.loading,
        }),
      },
      logout: {
        useMutation: () => ({
          mutateAsync: transport.logout,
          isPending: false,
          error: null,
        }),
      },
      loginWithPassword: {
        useMutation: () => {
          throw new Error("No password MutationCache");
        },
      },
    },
    mfa: {
      loginChallenge: {
        useQuery: () => {
          transport.challengeRead();
          return {
            data: { pending: true, expiresAt: new Date(Date.now() + 300000) },
            isLoading: false,
            isFetching: false,
            error: null,
            refetch: transport.challengeRead,
          };
        },
      },
      verifyLogin: {
        useMutation: () => {
          throw new Error("No code MutationCache");
        },
      },
    },
  },
}));
import PortalSessionGuard, {
  SESSION_STATUS_POLL_MS,
  type PortalSessionStatus,
} from "../client/src/components/PortalSessionGuard";
import {
  ImpersonationBanner,
  SUPPORT_EXIT_GUIDANCE,
  SUPPORT_SIGN_IN_GUIDANCE,
} from "../client/src/components/ImpersonationBanner";
import { lockPortalSessionOnUnauthorized } from "../client/src/contexts/PortalSessionContext";
import { useAuth } from "../client/src/_core/hooks/useAuth";

const base = Date.parse("2026-12-18T09:00:00Z");
const agent = {
  id: 47,
  name: "Agent Ada",
  email: "ada@example.test",
  role: "agent",
  supportImpersonation: {
    mode: "staff_support_v1",
    actorId: 12,
    targetId: 47,
    targetName: "Agent Ada",
  },
};
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
let writes: ReturnType<typeof vi.spyOn>;
function status(
  overrides: Partial<PortalSessionStatus> = {}
): PortalSessionStatus {
  return {
    controlsEnabled: true,
    authenticated: true,
    serverNow: new Date(Date.now()),
    expiresAt: new Date(base + 12 * 3600000),
    idleExpiresAt: new Date(base + 60 * 60000),
    idleMinutes: 60,
    supportImpersonation: true,
    ...overrides,
  };
}
function Page() {
  const { user } = useAuth({ redirectOnUnauthenticated: true });
  return React.createElement(
    "div",
    { "data-owner": user?.id },
    React.createElement(ImpersonationBanner), // Existing dead DashboardLayout mount must be suppressed.
    React.createElement("input", {
      id: "draft",
      defaultValue: "Unsaved target draft",
    }),
    React.createElement("button", null, "Target action")
  );
}
async function render() {
  await act(async () =>
    root.render(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(PortalSessionGuard, {
          children: React.createElement(Page),
        })
      )
    )
  );
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function button(label: string) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button")
  ).find(node => node.textContent?.trim() === label);
}
async function click(label: string) {
  expect(button(label), label).toBeTruthy();
  await act(async () => button(label)!.click());
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}
async function expire() {
  transport.status = status({ idleExpiresAt: new Date(base + 1000) });
  await render();
  await advance(1000);
  expect(container.querySelector('[role="dialog"]')).toBeTruthy();
}
function expectSupportLock() {
  expect(container.querySelector('[role="dialog"]')).toBeTruthy();
  expect(container.querySelector("#portal-session-password")).toBeNull();
  expect(container.querySelector("#mfa-login-code")).toBeNull();
  expect(transport.challengeRead).not.toHaveBeenCalled();
  expect(transport.login).not.toHaveBeenCalled();
  expect(button("Return to staff account")).toBeTruthy();
  const content = container.querySelector<HTMLElement>(
    "[data-portal-session-content]"
  )!;
  expect(content.hasAttribute("inert")).toBe(true);
  expect(content.getAttribute("aria-hidden")).toBe("true");
  expect(content.style.visibility).toBe("hidden");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(base);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", transport.network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        transport.network();
      }
    }
  );
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        transport.network();
      }
    }
  );
  vi.spyOn(window.location, "assign").mockImplementation(transport.assign);
  vi.spyOn(window.location, "reload").mockImplementation(transport.reload);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  window.history.replaceState(null, "", "/bookings/new");
  document.cookie = "is_impersonating=; Max-Age=0; Path=/";
  localStorage.clear();
  sessionStorage.clear();
  writes = vi.spyOn(Storage.prototype, "setItem");
  transport.user = {
    ...agent,
    supportImpersonation: { ...agent.supportImpersonation },
  };
  transport.loading = false;
  transport.status = status();
  transport.statusRead.mockImplementation(async () => ({
    ...transport.status,
    serverNow: new Date(Date.now()),
  }));
  transport.authRead.mockImplementation(async () => transport.user);
  transport.activity.mockImplementation(async () => status());
  transport.login.mockResolvedValue({ success: true });
  transport.logout.mockResolvedValue({ success: true });
  transport.stop.mockResolvedValue({ success: true });
  transport.cancelMe.mockResolvedValue(undefined);
  transport.setMe.mockImplementation((_input, user) => {
    transport.user = user;
  });
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  expect(transport.network).not.toHaveBeenCalled();
  expect(sessionStorage.length).toBe(0);
  expect(JSON.stringify(writes.mock.calls)).not.toContain(
    "Unsaved target draft"
  );
  document.cookie = "is_impersonating=; Max-Age=0; Path=/";
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("mounted shared staff support shell", () => {
  it("renders one visible server-validated support banner in the current guard shell", async () => {
    await render();
    const banners = container.querySelectorAll("[data-impersonation-banner]");
    expect(banners).toHaveLength(1);
    expect(banners[0].getAttribute("aria-label")).toBe("Staff support session");
    expect(banners[0].textContent).toContain("Viewing as Agent Ada");
    expect(banners[0].textContent).toContain(
      "Account security and Orbit/SSO are unavailable"
    );
    expect(banners[0].closest("[data-portal-session-content]")).toBeNull();
    expect(banners[0].getAttribute("aria-hidden")).toBeNull();
    expect(banners[0].textContent).not.toContain("actorId");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(button("Return to staff account")).toBeTruthy();
    expect(transport.statusRead).toHaveBeenCalledOnce();
  });

  it("does not treat a forged editable flag as support metadata, even for an agent", async () => {
    transport.user = {
      id: 47,
      name: "Agent Ada",
      email: agent.email,
      role: "agent",
    };
    transport.status = status({ supportImpersonation: false });
    document.cookie = "is_impersonating=1; Path=/";
    await render();
    expect(
      container.querySelector('[aria-label="Staff support session"]')
    ).toBeNull();
    expect(
      container.querySelector(
        '[aria-label="Unverified impersonation indicator"]'
      )
    ).toBeTruthy();
    expect(button("Return to staff account")).toBeUndefined();
    await advance(60 * 60000);
    expect(container.querySelector("#portal-session-password")).toBeTruthy();
  });

  it("does not probe ordinary anonymous public login without a discovery hint", async () => {
    transport.user = null;
    await render();
    await advance(2 * SESSION_STATUS_POLL_MS);
    expect(transport.statusRead).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("[data-impersonation-banner]")).toBeNull();
  });

  it("uses a forged anonymous hint for one status check only, not ownership or a lock", async () => {
    transport.user = null;
    transport.status = status({
      authenticated: false,
      controlsEnabled: false,
      supportImpersonation: false,
    });
    document.cookie = "is_impersonating=1; Path=/";
    await render();
    await advance(2 * SESSION_STATUS_POLL_MS);
    expect(transport.statusRead).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("[data-impersonation-banner]")).toBeNull();
    expect(transport.activity).not.toHaveBeenCalled();
  });

  it("locks support expiry without a target password, MFA or passkey challenge", async () => {
    await expire();
    expectSupportLock();
    expect(container.querySelector("[data-impersonation-banner]")).toBeNull();
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      "Staff support session"
    );
    expect(container.querySelector("#draft")).toBeTruthy();
    await click("Retry session check");
    expectSupportLock();
    expect(transport.authRead).toHaveBeenCalledOnce();
    expect(transport.activity).not.toHaveBeenCalled();
  });

  it("exits through users.stopImpersonating and full canonical staff navigation, never agent login", async () => {
    await render();
    client.setQueryData(["target-private"], { secret: "target private data" });
    client.getMutationCache().build(client, { mutationKey: ["target-draft"] });
    transport.stop.mockResolvedValueOnce({
      success: true,
      returnUrl: "https://evil.example/",
    });
    await click("Return to staff account");
    expect(transport.stop).toHaveBeenCalledOnce();
    expect(transport.stop).toHaveBeenCalledWith();
    expect(transport.assign).toHaveBeenCalledWith("/users");
    expect(transport.login).not.toHaveBeenCalled();
    expect(transport.authRead).not.toHaveBeenCalled();
    expect(container.querySelector("#draft")).toBeNull();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  });

  it("retains validated metadata and return control when the target later loses auth", async () => {
    await render();
    const draft = container.querySelector("#draft");
    transport.user = null;
    transport.status = status({
      authenticated: false,
      supportImpersonation: false,
    });
    await render();
    expectSupportLock();
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      "Viewing as Agent Ada"
    );
    expect(container.querySelector("#draft")).toBe(draft);
    await click("Return to staff account");
    expect(transport.stop).toHaveBeenCalledOnce();
    expect(transport.assign).toHaveBeenCalledWith("/users");
  });

  it("discovers signed support mode after reload with an expired target and no auth.me owner", async () => {
    transport.user = null;
    transport.status = status({
      controlsEnabled: false,
      authenticated: false,
      expiresAt: null,
      idleExpiresAt: null,
    });
    document.cookie = "is_impersonating=1; Path=/";
    await render();
    expectSupportLock();
    expect(window.location.pathname).toBe("/bookings/new");
    expect(transport.statusRead).toHaveBeenCalled();
    await act(async () => expect(lockPortalSessionOnUnauthorized()).toBe(true));
    await click("Return to staff account");
    expect(transport.stop).toHaveBeenCalledOnce();
    expect(transport.assign).toHaveBeenCalledWith("/users");
    expect(transport.login).not.toHaveBeenCalled();
  });

  it.each(["false", "throw"])(
    "leaves support locked with static guidance on unknown exit (%s)",
    async kind => {
      await render();
      if (kind === "false")
        transport.stop.mockResolvedValueOnce({ success: false });
      else
        transport.stop.mockRejectedValueOnce(
          new Error("PRIVATE cookie-cleared session-id")
        );
      await click("Return to staff account");
      expectSupportLock();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        SUPPORT_EXIT_GUIDANCE
      );
      expect(container.textContent).not.toContain("PRIVATE");
      expect(transport.assign).not.toHaveBeenCalled();
      expect(transport.reload).not.toHaveBeenCalled();
    }
  );

  it("discards drafts and cached target data but invents no login redirect when staff sign-in is required", async () => {
    await render();
    client.setQueryData(["target-private"], "private target data");
    transport.stop.mockResolvedValueOnce({
      success: false,
      signInRequired: true,
    });
    await click("Return to staff account");
    expectSupportLock();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      SUPPORT_SIGN_IN_GUIDANCE
    );
    expect(container.querySelector("#draft")).toBeNull();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(transport.assign).not.toHaveBeenCalled();
    expect(transport.login).not.toHaveBeenCalled();
    await click("Retry session check");
    expectSupportLock();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      SUPPORT_SIGN_IN_GUIDANCE
    );
    expect(transport.authRead).not.toHaveBeenCalled();
  });

  it("offers support sign-out and discards all caches only on confirmed logout", async () => {
    await expire();
    client.setQueryData(["target-private"], "private target data");
    await click("Sign out & discard drafts");
    expect(transport.logout).toHaveBeenCalledOnce();
    expect(transport.reload).toHaveBeenCalledOnce();
    expect(transport.stop).not.toHaveBeenCalled();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(container.querySelector("#draft")).toBeNull();
  });

  it("keeps the same-account ordinary lock password flow available", async () => {
    transport.user = {
      id: 47,
      name: "Ordinary admin",
      email: agent.email,
      role: "admin",
    };
    transport.status = status({
      supportImpersonation: false,
      idleExpiresAt: new Date(base + 1000),
    });
    await render();
    await advance(1000);
    const password = container.querySelector<HTMLInputElement>(
      "#portal-session-password"
    )!;
    expect(password).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(password, "PRIVATE-PASSWORD");
      password.dispatchEvent(new Event("input", { bubbles: true }));
    });
    transport.status = status({ supportImpersonation: false });
    await act(async () =>
      password
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    );
    expect(transport.login).toHaveBeenCalledWith({
      email: agent.email,
      password: "PRIVATE-PASSWORD",
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(JSON.stringify(client.getQueryCache().getAll())).not.toContain(
      "PRIVATE-PASSWORD"
    );
  });

  it("still mounts the real ordinary MFA challenge after ordinary password sign-in requires it", async () => {
    transport.user = {
      id: 47,
      name: "Ordinary admin",
      email: agent.email,
      role: "admin",
    };
    transport.status = status({
      supportImpersonation: false,
      idleExpiresAt: new Date(base + 1000),
    });
    await render();
    await advance(1000);
    const password = container.querySelector<HTMLInputElement>(
      "#portal-session-password"
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(password, "PRIVATE-PASSWORD");
      password.dispatchEvent(new Event("input", { bubbles: true }));
    });
    transport.login.mockResolvedValueOnce({
      success: false,
      mfaRequired: true,
    });
    await act(async () =>
      password
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    );
    expect(container.querySelector("#portal-session-password")).toBeNull();
    expect(container.querySelector("#mfa-login-code")).toBeTruthy();
    expect(transport.challengeRead).toHaveBeenCalled();
    expect(transport.verifyMfa).not.toHaveBeenCalled();
  });

  it("clears old target caches on a late staff actor change, even for the same target id", async () => {
    await expire();
    client.setQueryData(["target-private"], "private target data");
    const late = deferred<any>();
    transport.authRead.mockReturnValueOnce(late.promise);
    await click("Retry session check");
    await act(async () =>
      late.resolve({
        ...agent,
        supportImpersonation: { ...agent.supportImpersonation, actorId: 99 },
      })
    );
    expect(transport.reload).toHaveBeenCalledOnce();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(container.querySelector("#draft")).toBeNull();
    expect(transport.login).not.toHaveBeenCalled();
  });

  it("discards on an observed same-target staff actor switch before showing new content", async () => {
    await render();
    client.setQueryData(["target-private"], "private target data");
    transport.user = {
      ...agent,
      supportImpersonation: { ...agent.supportImpersonation, actorId: 99 },
    };
    await render();
    expect(transport.reload).toHaveBeenCalledOnce();
    expect(container.querySelector("#draft")).toBeNull();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
  });

  it("ignores a late support exit response after an observed staff actor switch cleared target caches", async () => {
    await render();
    client.setQueryData(["target-private"], "private target data");
    const late = deferred<any>();
    transport.stop.mockReturnValueOnce(late.promise);
    await click("Return to staff account");
    transport.user = {
      ...agent,
      supportImpersonation: { ...agent.supportImpersonation, actorId: 99 },
    };
    await render();
    await act(async () => late.resolve({ success: true }));
    expect(transport.reload).toHaveBeenCalledOnce();
    expect(transport.assign).not.toHaveBeenCalled();
    expect(container.querySelector("#draft")).toBeNull();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
  });

  it("status polling, visibility and explicit retry do not renew support activity", async () => {
    await render();
    await advance(2 * SESSION_STATUS_POLL_MS);
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange"))
    );
    expect(transport.statusRead.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(transport.activity).not.toHaveBeenCalled();
    await act(async () => expect(lockPortalSessionOnUnauthorized()).toBe(true));
    await click("Retry session check");
    expect(transport.activity).not.toHaveBeenCalled();
    expect(transport.login).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
});
