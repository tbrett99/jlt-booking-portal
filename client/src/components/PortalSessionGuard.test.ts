// @vitest-environment happy-dom
import React, { act, StrictMode, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  user: null as any,
  error: null as Error | null,
  loading: false,
  status: null as any,
  statusRead: vi.fn(),
  activity: vi.fn(),
  authRead: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  cancelMe: vi.fn(),
  setMe: vi.fn(),
  invalidateMe: vi.fn(),
  verify: vi.fn(),
  cancelMfa: vi.fn(),
  challengeRead: vi.fn(),
  reload: vi.fn(),
  mounts: vi.fn(),
  unmounts: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Network forbidden in session DOM tests");
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        portalSession: {
          status: { query: mock.statusRead },
          activity: { mutate: mock.activity },
        },
        auth: {
          me: { query: mock.authRead },
          loginWithPassword: { mutate: mock.login },
          logout: { mutate: mock.logout },
        },
        mfa: {
          verifyLogin: { mutate: mock.verify },
          cancelLogin: { mutate: mock.cancelMfa },
        },
      },
      auth: {
        me: {
          cancel: mock.cancelMe,
          setData: mock.setMe,
          invalidate: mock.invalidateMe,
        },
      },
    }),
    auth: {
      me: {
        useQuery: () => ({
          data: mock.user,
          error: mock.error,
          isLoading: mock.loading,
          refetch: mock.authRead,
        }),
      },
      logout: {
        useMutation: () => ({
          mutateAsync: mock.logout,
          isPending: false,
          error: null,
        }),
      },
      loginWithPassword: {
        useMutation: () => {
          throw new Error("Passwords must not enter MutationCache");
        },
      },
    },
    mfa: {
      loginChallenge: {
        useQuery: () => ({
          data: { pending: true, expiresAt: new Date(Date.now() + 300000) },
          isLoading: false,
          isFetching: false,
          error: null,
          refetch: mock.challengeRead,
        }),
      },
      verifyLogin: {
        useMutation: () => {
          throw new Error("Codes must not enter MutationCache");
        },
      },
    },
  },
}));
import PortalSessionGuard, {
  isTrustedVisibleActivity,
  nearestSessionDeadline,
  SESSION_ACTIVITY_THROTTLE_MS,
  SESSION_STATUS_POLL_MS,
  type PortalSessionStatus,
} from "./PortalSessionGuard";
import MfaLoginChallenge from "./MfaLoginChallenge";
import { useAuth } from "@/_core/hooks/useAuth";
import { lockPortalSessionOnUnauthorized } from "@/contexts/PortalSessionContext";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let localWrites: ReturnType<typeof vi.spyOn>;
const baseTime = new Date("2026-12-09T12:00:00Z").getTime();
const identity = {
  id: 47,
  email: "same@example.test",
  name: "Same account",
  role: "admin",
};
function status(
  overrides: Partial<PortalSessionStatus> = {}
): PortalSessionStatus {
  return {
    controlsEnabled: true,
    authenticated: true,
    serverNow: new Date(Date.now()),
    expiresAt: new Date(baseTime + 12 * 60 * 60 * 1000),
    idleExpiresAt: new Date(baseTime + 15 * 60 * 1000),
    idleMinutes: 15,
    ...overrides,
  };
}
function OwnerForm() {
  const { user } = useAuth({ redirectOnUnauthenticated: true });
  const [draft, setDraft] = useState("");
  useEffect(() => {
    mock.mounts();
    return () => {
      mock.unmounts();
    };
  }, []);
  return user
    ? React.createElement(
        "form",
        { "data-page-owner": user.id },
        React.createElement("label", { htmlFor: "draft" }, "Unsaved draft"),
        React.createElement("input", {
          id: "draft",
          value: draft,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
            setDraft(event.target.value),
        }),
        React.createElement("button", { type: "button" }, "Page action")
      )
    : React.createElement("p", null, "No account");
}
async function render(
  children: React.ReactNode = React.createElement(OwnerForm),
  strict = false
) {
  const guard = React.createElement(PortalSessionGuard, { children });
  await act(async () =>
    root.render(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        strict ? React.createElement(StrictMode, null, guard) : guard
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
async function input(id: string, value: string) {
  const node = container.querySelector<HTMLInputElement>(`#${id}`)!;
  expect(node, id).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit(id: string) {
  await act(async () =>
    container
      .querySelector(`#${id}`)!
      .closest("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function trusted(type = "pointerdown", visible = "visible") {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(
    visible as DocumentVisibilityState
  );
  // happy-dom cannot manufacture a real trusted event. Dispatch through the actual
  // installed DOM listener with only that read-only browser bit supplied by the fixture.
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "isTrusted", { value: true });
  await act(async () => document.dispatchEvent(event));
}
async function expire() {
  mock.status = status({ idleExpiresAt: new Date(Date.now() + 1000) });
  await render();
  await advance(1000);
  expect(container.querySelector('[role="dialog"]')).toBeTruthy();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(baseTime);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", mock.network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        mock.network();
      }
    }
  );
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        mock.network();
      }
    }
  );
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(window.location, "reload").mockImplementation(mock.reload);
  window.history.replaceState(null, "", "/bookings/new");
  localStorage.clear();
  sessionStorage.clear();
  localWrites = vi.spyOn(Storage.prototype, "setItem");
  mock.user = { ...identity };
  mock.error = null;
  mock.loading = false;
  mock.status = status();
  mock.statusRead.mockImplementation(async () => ({
    ...mock.status,
    serverNow: new Date(Date.now()),
  }));
  mock.activity.mockImplementation(async () =>
    status({ idleExpiresAt: new Date(Date.now() + 15 * 60000) })
  );
  mock.authRead.mockImplementation(async () => mock.user);
  mock.login.mockResolvedValue({ success: true });
  mock.logout.mockResolvedValue({ success: true });
  mock.cancelMe.mockResolvedValue(undefined);
  mock.setMe.mockImplementation((_input: unknown, user: unknown) => {
    mock.user = user;
  });
  mock.invalidateMe.mockResolvedValue(undefined);
  mock.verify.mockResolvedValue({ success: true });
  mock.cancelMfa.mockResolvedValue({ success: true });
  mock.challengeRead.mockResolvedValue({
    data: { pending: true, expiresAt: new Date(baseTime + 300000) },
  });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  expect(mock.network).not.toHaveBeenCalled();
  expect(sessionStorage.length).toBe(0);
  expect(
    Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.key(index)
    )
  ).toEqual(localStorage.length ? ["manus-runtime-user-info"] : []);
  expect(JSON.stringify(queryClient.getMutationCache().getAll())).not.toMatch(
    /PRIVATE|123456/
  );
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PortalSessionGuard actual DOM and session clock", () => {
  it("does not lock or call session APIs for public anonymous visitors or the read-only bot", async () => {
    mock.user = null;
    await render(React.createElement("p", null, "Public login"));
    await advance(60000);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(mock.statusRead).not.toHaveBeenCalled();
    mock.user = { ...identity, readOnly: true };
    await render();
    await advance(60000);
    expect(mock.statusRead).not.toHaveBeenCalled();
    expect(mock.activity).not.toHaveBeenCalled();
  });
  it("leaves opt-out sessions unchanged and never sends keepalive", async () => {
    mock.status = status({
      controlsEnabled: false,
      expiresAt: null,
      idleExpiresAt: null,
      idleMinutes: null,
    });
    await render();
    await advance(120000);
    await trusted();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(
      container.querySelector('[aria-label="Session ending soon"]')
    ).toBeNull();
    expect(mock.activity).not.toHaveBeenCalled();
  });
  it("polls status without counting timers, background requests or visibility as activity", async () => {
    await render();
    await advance(3 * SESSION_STATUS_POLL_MS);
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange"))
    );
    expect(mock.statusRead.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(mock.activity).not.toHaveBeenCalled();
    await trusted("pointerdown", "hidden");
    expect(mock.activity).not.toHaveBeenCalled();
  });
  it("rejects synthetic events and throttles trusted pointer, key and touch activity while visible", async () => {
    await render();
    await act(async () =>
      document.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    );
    expect(mock.activity).not.toHaveBeenCalled();
    await trusted();
    await trusted("keydown");
    await trusted("touchstart");
    expect(mock.activity).toHaveBeenCalledTimes(1);
    await advance(SESSION_ACTIVITY_THROTTLE_MS - 1);
    await trusted("keydown");
    expect(mock.activity).toHaveBeenCalledTimes(1);
    await advance(1);
    await trusted("touchstart");
    expect(mock.activity).toHaveBeenCalledTimes(2);
  });
  it("warns two minutes before the nearest deadline, and deliberate activity extends only idle", async () => {
    mock.status = status({
      expiresAt: new Date(baseTime + 5 * 60000),
      idleExpiresAt: new Date(baseTime + 10 * 60000),
    });
    mock.activity.mockImplementation(async () =>
      status({
        expiresAt: new Date(baseTime + 5 * 60000),
        idleExpiresAt: new Date(Date.now() + 15 * 60000),
      })
    );
    await render();
    await advance(179000);
    expect(
      container.querySelector('[aria-label="Session ending soon"]')
    ).toBeNull();
    await advance(1000);
    expect(
      container.querySelector('[aria-label="Session ending soon"]')
    ).toBeTruthy();
    await click("Keep working");
    expect(mock.activity).toHaveBeenCalledWith();
    await advance(2 * 60000);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(window.location.pathname).toBe("/bookings/new");
    expect(mock.reload).not.toHaveBeenCalled();
  });
  it("uses the server clock offset instead of the browser's wall time", async () => {
    mock.statusRead.mockImplementation(async () =>
      status({
        serverNow: new Date(Date.now() + 10 * 60000),
        idleExpiresAt: new Date(baseTime + 11 * 60000),
      })
    );
    await render();
    expect(
      container.querySelector('[aria-label="Session ending soon"]')
    ).toBeTruthy();
    await advance(60000);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
  });
  it("keeps the same actual form mounted and inert when expiry polling loses auth", async () => {
    await render();
    await input("draft", "UNSAVED private draft");
    const original = container.querySelector("#draft");
    const mounts = mock.mounts.mock.calls.length;
    mock.user = null;
    mock.status = status({
      authenticated: false,
      expiresAt: null,
      idleExpiresAt: null,
    });
    localWrites.mockClear();
    await render();
    await advance(SESSION_STATUS_POLL_MS);
    expect(container.querySelector("#draft")).toBe(original);
    expect((original as HTMLInputElement).value).toBe("UNSAVED private draft");
    expect(container.querySelector('[data-page-owner="47"]')).toBeTruthy();
    expect(mock.mounts).toHaveBeenCalledTimes(mounts);
    expect(mock.unmounts).not.toHaveBeenCalled();
    expect(
      container
        .querySelector("[data-portal-session-content]")
        ?.getAttribute("aria-hidden")
    ).toBe("true");
    expect(
      container
        .querySelector("[data-portal-session-content]")
        ?.hasAttribute("inert")
    ).toBe(true);
    expect(
      (container.querySelector("[data-portal-session-content]") as HTMLElement)
        .style.visibility
    ).toBe("hidden");
    expect(localWrites).not.toHaveBeenCalled();
    expect(localStorage.getItem("manus-runtime-user-info")).not.toContain(
      "UNSAVED"
    );
    expect(window.location.pathname).toBe("/bookings/new");
    expect(mock.login).not.toHaveBeenCalled();
  });
  it("keeps first-read and default-off status errors nonblocking with a manual retry", async () => {
    mock.statusRead.mockRejectedValueOnce(new Error("PRIVATE-initial"));
    await render();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(
      container.querySelector('[aria-label="Session status unavailable"]')
    ).toBeTruthy();
    expect(container.querySelector("#draft")).toBeTruthy();
    expect(container.textContent).not.toContain("PRIVATE-initial");
    mock.status = status({
      controlsEnabled: false,
      expiresAt: null,
      idleExpiresAt: null,
    });
    await click("Retry status");
    expect(
      container.querySelector('[aria-label="Session status unavailable"]')
    ).toBeNull();
    mock.statusRead.mockRejectedValueOnce(new Error("PRIVATE-off"));
    await advance(SESSION_STATUS_POLL_MS);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(
      container.querySelector('[aria-label="Session status unavailable"]')
    ).toBeTruthy();
  });
  it("locks uncertain network errors until an explicit successful fresh same-account retry", async () => {
    await render();
    mock.statusRead.mockRejectedValueOnce(new Error("PRIVATE-server-error"));
    await advance(SESSION_STATUS_POLL_MS);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(container.textContent).not.toContain("PRIVATE-server-error");
    await advance(SESSION_STATUS_POLL_MS);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.authRead).not.toHaveBeenCalled();
    await click("Retry session check");
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(mock.login).not.toHaveBeenCalled();
  });
  it("does not unlock a still-expired or anonymous status even if fresh auth.me exists", async () => {
    await expire();
    await click("Retry session check");
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    mock.status = status({ authenticated: false });
    await click("Retry session check");
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
  });
  it("clears the password immediately, verifies fresh auth and status, and unlocks without navigation or draft loss", async () => {
    await expire();
    await input("draft", "Draft retained");
    const original = container.querySelector("#draft");
    const late = deferred<any>();
    mock.login.mockReturnValueOnce(late.promise);
    await input("portal-session-password", "PRIVATE-PASSWORD");
    await submit("portal-session-password");
    expect(
      (container.querySelector("#portal-session-password") as HTMLInputElement)
        .value
    ).toBe("");
    expect(mock.login).toHaveBeenCalledWith({
      email: identity.email,
      password: "PRIVATE-PASSWORD",
    });
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(JSON.stringify(queryClient.getQueryCache().getAll())).not.toContain(
      "PRIVATE-PASSWORD"
    );
    mock.status = status({ idleExpiresAt: new Date(Date.now() + 15 * 60000) });
    await act(async () => late.resolve({ success: true, user: { id: 999 } }));
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(mock.cancelMe).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("#draft")).toBe(original);
    expect((original as HTMLInputElement).value).toBe("Draft retained");
    expect(window.location.pathname).toBe("/bookings/new");
    expect(mock.reload).not.toHaveBeenCalled();
    expect(localStorage.getItem("manus-runtime-user-info")).not.toContain(
      "PRIVATE-PASSWORD"
    );
  });
  it("shares the real MFA challenge and its optional completion callback without redirect", async () => {
    await expire();
    mock.login.mockResolvedValueOnce({ success: false, mfaRequired: true });
    await input("portal-session-password", "PRIVATE-PASSWORD");
    await submit("portal-session-password");
    expect(container.querySelector("#portal-session-password")).toBeNull();
    await input("mfa-login-code", "123456");
    mock.status = status({ idleExpiresAt: new Date(Date.now() + 15 * 60000) });
    await submit("mfa-login-code");
    expect(mock.verify).toHaveBeenCalledWith({ code: "123456" });
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(window.location.pathname).toBe("/bookings/new");
    expect(mock.reload).not.toHaveBeenCalled();
  });
  it("hides old content, clears ALL cached query and mutation data and reloads on a different fresh identity", async () => {
    await expire();
    queryClient.setQueryData(["old-account"], { private: "PRIVATE-ACCOUNT" });
    queryClient
      .getMutationCache()
      .build(queryClient, { mutationKey: ["old-work"] });
    mock.authRead.mockResolvedValueOnce({ ...identity, id: 999 });
    await click("Retry session check");
    expect(mock.reload).toHaveBeenCalledOnce();
    expect(container.querySelector("#draft")).toBeNull();
    expect(container.textContent).not.toContain("PRIVATE-ACCOUNT");
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  });
  it("also discards cached data on an observed cross-tab auth.me account switch before revealing a new page", async () => {
    await render();
    queryClient.setQueryData(["old-account"], "old secrets");
    mock.user = { ...identity, id: 999 };
    await render();
    expect(mock.reload).toHaveBeenCalledOnce();
    expect(container.querySelector("#draft")).toBeNull();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });
  it("does not accept late activity as an unlock after auth loss", async () => {
    const late = deferred<any>();
    mock.activity.mockReturnValueOnce(late.promise);
    await render();
    await trusted();
    mock.user = null;
    await render();
    await act(async () => late.resolve(status()));
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.login).not.toHaveBeenCalled();
  });
  it("suppresses status polls throughout renewal and rejects a pre-renewal stale read", async () => {
    await render();
    const stale = deferred<any>();
    mock.statusRead.mockReturnValueOnce(stale.promise);
    await advance(SESSION_STATUS_POLL_MS);
    const renewal = deferred<any>();
    mock.activity.mockReturnValueOnce(renewal.promise);
    await trusted();
    const reads = mock.statusRead.mock.calls.length;
    await advance(SESSION_STATUS_POLL_MS * 2);
    expect(mock.statusRead).toHaveBeenCalledTimes(reads);
    await act(async () =>
      stale.resolve(
        status({ authenticated: false, expiresAt: null, idleExpiresAt: null })
      )
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await act(async () =>
      renewal.resolve(
        status({ idleExpiresAt: new Date(Date.now() + 15 * 60000) })
      )
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await advance(SESSION_STATUS_POLL_MS);
    expect(mock.statusRead).toHaveBeenCalledTimes(reads + 1);
  });
  it("ignores a stale older status response after a newer explicit status check", async () => {
    await expire();
    const late = deferred<any>();
    mock.statusRead.mockReturnValueOnce(late.promise);
    await advance(SESSION_STATUS_POLL_MS);
    mock.status = status({ idleExpiresAt: new Date(Date.now() + 15 * 60000) });
    await click("Retry session check");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await act(async () =>
      late.resolve(
        status({ authenticated: false, expiresAt: null, idleExpiresAt: null })
      )
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
  it("allows deliberate sign-out, discards drafts only on success, and stays locked on uncertain sign-out", async () => {
    await expire();
    mock.logout.mockRejectedValueOnce(new Error("PRIVATE-logout"));
    await click("Sign out & discard drafts");
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.reload).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("PRIVATE-logout");
    await click("Sign out & discard drafts");
    expect(mock.reload).toHaveBeenCalledOnce();
    expect(container.querySelector("#draft")).toBeNull();
  });
  it("locks synchronously for the global unauthorized handler only for a mounted known-enabled owner", async () => {
    expect(lockPortalSessionOnUnauthorized()).toBe(false);
    await render();
    await act(async () => expect(lockPortalSessionOnUnauthorized()).toBe(true));
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    await act(async () =>
      root.render(React.createElement("p", null, "Unmounted"))
    );
    expect(lockPortalSessionOnUnauthorized()).toBe(false);
  });
  it("does not intercept the global unauthorized redirect for default-off sessions", async () => {
    mock.status = status({
      controlsEnabled: false,
      expiresAt: null,
      idleExpiresAt: null,
    });
    await render();
    expect(lockPortalSessionOnUnauthorized()).toBe(false);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
  it("preserves a mounted modal draft while the lock takes over its focus scope", async () => {
    const modal = React.createElement(
      DialogPrimitive.Root,
      { open: true },
      React.createElement(
        DialogPrimitive.Portal,
        null,
        React.createElement(
          DialogPrimitive.Content,
          null,
          React.createElement(DialogPrimitive.Title, null, "Booking draft"),
          React.createElement(
            DialogPrimitive.Description,
            null,
            "Unsaved edit"
          ),
          React.createElement("input", {
            id: "modal-draft",
            defaultValue: "UNSAVED MODAL",
          })
        )
      )
    );
    await render(modal);
    const original = document.querySelector<HTMLInputElement>("#modal-draft")!;
    original.focus();
    mock.user = null;
    await render(modal);
    const lockedDialog =
      container.querySelector<HTMLDivElement>('[role="dialog"]')!;
    expect(document.querySelector("#modal-draft")).toBe(original);
    expect(original.value).toBe("UNSAVED MODAL");
    await act(async () => original.focus());
    expect(document.activeElement).toBe(lockedDialog);
    expect(
      original.closest('[role="dialog"]')?.getAttribute("aria-hidden")
    ).toBe("true");
    mock.authRead.mockResolvedValueOnce(identity);
    await click("Retry session check");
    expect(document.querySelector("#modal-draft")).toBe(original);
    expect(document.activeElement).toBe(original);
  });
  it("contains focus and Escape in the modal and restores focus when explicitly unlocked", async () => {
    await render();
    const original = container.querySelector<HTMLInputElement>("#draft")!;
    original.focus();
    mock.user = null;
    await render();
    const dialog = container.querySelector<HTMLDivElement>('[role="dialog"]')!;
    expect(document.activeElement).toBe(dialog);
    await act(async () => original.focus());
    expect(document.activeElement).toBe(dialog);
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => dialog.dispatchEvent(escape));
    expect(escape.defaultPrevented).toBe(true);
    expect(container.querySelector('[role="dialog"]')).toBe(dialog);
    mock.authRead.mockResolvedValueOnce(identity);
    await click("Retry session check");
    expect(document.activeElement).toBe(original);
    expect(document.body.style.overflow).toBe("");
  });
  it("cleans timers/listeners and rejects a late password response after unmount", async () => {
    await expire();
    const late = deferred<any>();
    mock.login.mockReturnValueOnce(late.promise);
    await input("portal-session-password", "PRIVATE-PASSWORD");
    await submit("portal-session-password");
    await act(async () =>
      root.render(React.createElement("p", null, "Unmounted"))
    );
    const reads = mock.statusRead.mock.calls.length;
    await advance(SESSION_STATUS_POLL_MS * 2);
    await trusted();
    await act(async () => late.resolve({ success: true }));
    expect(mock.statusRead).toHaveBeenCalledTimes(reads);
    expect(mock.authRead).not.toHaveBeenCalled();
    expect(mock.activity).not.toHaveBeenCalled();
    expect(mock.reload).not.toHaveBeenCalled();
    expect(document.body.style.overflow).toBe("");
  });
  it("survives StrictMode setup/cleanup without duplicate activity listeners or polling timers", async () => {
    await render(React.createElement(OwnerForm), true);
    const reads = mock.statusRead.mock.calls.length;
    await advance(SESSION_STATUS_POLL_MS);
    expect(mock.statusRead).toHaveBeenCalledTimes(reads + 1);
    await trusted();
    expect(mock.activity).toHaveBeenCalledOnce();
    await act(async () =>
      root.render(React.createElement("p", null, "Unmounted"))
    );
    const stopped = mock.statusRead.mock.calls.length;
    await advance(60000);
    await trusted();
    expect(mock.statusRead).toHaveBeenCalledTimes(stopped);
    expect(mock.activity).toHaveBeenCalledOnce();
  });
});

describe("narrow lock helpers and shared MFA completion", () => {
  it("calculates the minimum idle/absolute deadline and validates browser activity", () => {
    expect(nearestSessionDeadline(status())).toBe(baseTime + 15 * 60000);
    expect(
      nearestSessionDeadline(status({ expiresAt: null, idleExpiresAt: null }))
    ).toBeNull();
    expect(
      isTrustedVisibleActivity(
        { type: "keydown", isTrusted: true } as Event,
        "visible"
      )
    ).toBe(true);
    expect(
      isTrustedVisibleActivity(
        { type: "timer", isTrusted: true } as Event,
        "visible"
      )
    ).toBe(false);
    expect(
      isTrustedVisibleActivity(
        { type: "pointerdown", isTrusted: false } as Event,
        "visible"
      )
    ).toBe(false);
  });
  it("MFA onSuccess clears code before completion and never navigates, even for recovery codes", async () => {
    const complete = vi.fn();
    await act(async () =>
      root.render(
        React.createElement(MfaLoginChallenge, {
          returnTo: "/must-not-navigate",
          onSuccess: complete,
          onCancel: vi.fn(),
        })
      )
    );
    await click("Use a recovery code");
    await input("mfa-login-code", "PRIVATE-RECOVERY");
    await submit("mfa-login-code");
    expect(mock.verify).toHaveBeenCalledWith({ code: "PRIVATE-RECOVERY" });
    expect(complete).toHaveBeenCalledOnce();
    expect(
      (container.querySelector("#mfa-login-code") as HTMLInputElement).value
    ).toBe("");
    expect(window.location.pathname).toBe("/bookings/new");
  });
  it("MFA completion ownership rejects a late response after unmount", async () => {
    const late = deferred<any>();
    const complete = vi.fn();
    mock.verify.mockReturnValueOnce(late.promise);
    await act(async () =>
      root.render(
        React.createElement(MfaLoginChallenge, {
          onSuccess: complete,
          onCancel: vi.fn(),
        })
      )
    );
    await input("mfa-login-code", "123456");
    await submit("mfa-login-code");
    await act(async () =>
      root.render(React.createElement("p", null, "Unmounted"))
    );
    await act(async () => late.resolve({ success: true }));
    expect(complete).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/bookings/new");
  });
  it("ordinary useAuth without a guard retains its existing unauthenticated redirect", async () => {
    mock.user = null;
    await act(async () => root.render(React.createElement(OwnerForm)));
    expect(window.location.pathname).toBe("/login");
  });
});

describe("PortalSessionGuard shared password sign-in error mapping", () => {
  const password = "PRIVATE-REAUTH-PASSWORD";
  const rawMessage = "PRIVATE-REAUTH-ERROR";
  const cookie = "PRIVATE-REAUTH-COOKIE";
  const seed = "PRIVATE-REAUTH-SEED";
  const credentialText =
    "Your email or password was not accepted. Enter your latest password and check your email address. Support code: SIGN_IN_CREDENTIALS";
  const mfaUnavailableText =
    "Portal could not start or confirm two-factor sign-in. Contact support; resetting your password will not fix this error. Support code: SIGN_IN_MFA_UNAVAILABLE";
  const limitedText =
    "Too many sign-in or verification attempts. Wait 15 minutes before trying again; another password reset will not clear this limit. Support code: SIGN_IN_LIMITED";

  it.each([
    {
      name: "credentials",
      code: "UNAUTHORIZED",
      message: rawMessage,
      text: credentialText,
    },
    {
      name: "MFA unavailable",
      code: "INTERNAL_SERVER_ERROR",
      message: "MFA is temporarily unavailable. Try again later.",
      text: mfaUnavailableText,
    },
    {
      name: "limited",
      code: "TOO_MANY_REQUESTS",
      message: rawMessage,
      text: limitedText,
    },
  ])(
    "keeps a persistent static $name alert, cleared password, locked owner and unchanged draft",
    async ({ code, message, text }) => {
      await render();
      await input("draft", "UNSAVED error-mapping draft");
      const original = container.querySelector<HTMLInputElement>("#draft")!;
      const mounts = mock.mounts.mock.calls.length;
      mock.user = null;
      await render();
      expect(container.querySelector('[role="dialog"]')).toBeTruthy();
      const pending = deferred<any>();
      mock.login.mockReturnValueOnce(pending.promise);
      await input("portal-session-password", password);
      await submit("portal-session-password");
      // Even a second real DOM submit cannot duplicate a pending direct-client call.
      await submit("portal-session-password");
      expect(mock.login).toHaveBeenCalledTimes(1);
      expect(mock.login).toHaveBeenCalledWith({
        email: identity.email,
        password,
      });
      expect(
        container.querySelector<HTMLInputElement>("#portal-session-password")!
          .value
      ).toBe("");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      await act(async () =>
        pending.reject(
          Object.assign(new Error(message), {
            data: { code, password, cookie, seed },
            password,
            cookie,
            seed,
          })
        )
      );
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(text);
      expect(container.textContent).not.toContain(message);
      expect(
        container.querySelector<HTMLInputElement>("#portal-session-password")!
          .value
      ).toBe("");
      expect(button("Sign in & continue")).toBeTruthy();
      await advance(6000);
      await render();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(text);
      expect(container.querySelector('[role="dialog"]')).toBeTruthy();
      expect(container.querySelector('[data-page-owner="47"]')).toBeTruthy();
      expect(container.querySelector("#draft")).toBe(original);
      expect(original.value).toBe("UNSAVED error-mapping draft");
      expect(mock.mounts).toHaveBeenCalledTimes(mounts);
      expect(mock.unmounts).not.toHaveBeenCalled();
      const lockedContent = container.querySelector<HTMLElement>(
        "[data-portal-session-content]"
      )!;
      expect(lockedContent.hasAttribute("inert")).toBe(true);
      expect(lockedContent.getAttribute("aria-hidden")).toBe("true");
      expect(lockedContent.style.visibility).toBe("hidden");
      expect(window.location.pathname).toBe("/bookings/new");
      expect(mock.reload).not.toHaveBeenCalled();
      expect(mock.authRead).not.toHaveBeenCalled();
      expect(mock.setMe).not.toHaveBeenCalled();
      expect(mock.login).toHaveBeenCalledTimes(1);
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
      for (const secret of [rawMessage, password, cookie, seed]) {
        expect(container.textContent).not.toContain(secret);
        expect(container.innerHTML).not.toContain(secret);
        expect(
          JSON.stringify(queryClient.getQueryCache().getAll())
        ).not.toContain(secret);
        expect(JSON.stringify(localWrites.mock.calls)).not.toContain(secret);
      }
    }
  );

  it("keeps post-password UNAUTHORIZED session reads as SESSION_CONFIRMATION, never rejected credentials", async () => {
    await expire();
    await input("draft", "UNSAVED confirmation draft");
    const original = container.querySelector<HTMLInputElement>("#draft")!;
    const mounts = mock.mounts.mock.calls.length;
    mock.login.mockResolvedValueOnce({ success: true });
    mock.statusRead.mockRejectedValueOnce(
      Object.assign(new Error(`${rawMessage} ${password} ${cookie} ${seed}`), {
        data: { code: "UNAUTHORIZED", password, cookie, seed },
      })
    );
    await input("portal-session-password", password);
    await submit("portal-session-password");
    expect(mock.login).toHaveBeenCalledTimes(1);
    expect(mock.login).toHaveBeenCalledWith({
      email: identity.email,
      password,
    });
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Sign-in could not be confirmed. Retry checking your session or sign in again. Support code: SESSION_CONFIRMATION"
    );
    expect(
      container.querySelector('[role="alert"]')?.textContent
    ).not.toContain("SIGN_IN_CREDENTIALS");
    expect(
      container.querySelector<HTMLInputElement>("#portal-session-password")!
        .value
    ).toBe("");
    await advance(6000);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Support code: SESSION_CONFIRMATION"
    );
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(container.querySelector('[data-page-owner="47"]')).toBeTruthy();
    expect(container.querySelector("#draft")).toBe(original);
    expect(original.value).toBe("UNSAVED confirmation draft");
    expect(mock.mounts).toHaveBeenCalledTimes(mounts);
    expect(mock.unmounts).not.toHaveBeenCalled();
    expect(
      container
        .querySelector("[data-portal-session-content]")!
        .hasAttribute("inert")
    ).toBe(true);
    expect(mock.setMe).not.toHaveBeenCalled();
    expect(mock.reload).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/bookings/new");
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    for (const secret of [rawMessage, password, cookie, seed]) {
      expect(container.textContent).not.toContain(secret);
      expect(container.innerHTML).not.toContain(secret);
      expect(
        JSON.stringify(queryClient.getQueryCache().getAll())
      ).not.toContain(secret);
      expect(JSON.stringify(localWrites.mock.calls)).not.toContain(secret);
    }
  });
});
