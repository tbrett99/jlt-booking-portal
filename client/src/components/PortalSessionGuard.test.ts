// @vitest-environment happy-dom
import React, { act, StrictMode, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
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
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";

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
    mock.error = null;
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

describe("PortalSessionGuard bounded verification recovery", () => {
  const temporary = (code = "INTERNAL_SERVER_ERROR") =>
    Object.assign(new Error("PRIVATE-temporary"), { data: { code } });

  it.each([
    new Error("This reporting read took too long. Please retry."),
    ...[429, 500, 502, 503, 504].flatMap(status => [
      Object.assign(new Error("PRIVATE non-JSON"), {
        meta: { response: { status } },
      }),
      Object.assign(new Error("PRIVATE non-JSON"), { response: { status } }),
    ]),
  ])(
    "recovers actual isolated auth-read temporary errors without lock or draft loss: %#",
    async error => {
      await render();
      await input("draft", "UNSAVED isolated auth draft");
      const original = container.querySelector<HTMLInputElement>("#draft")!;
      mock.authRead.mockRejectedValueOnce(error);
      mock.error = error;
      await render();
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      expect(mock.authRead).toHaveBeenCalledOnce();
      expect(mock.setMe).not.toHaveBeenCalled();
      await advance(750);
      expect(mock.authRead).toHaveBeenCalledTimes(2);
      expect(mock.setMe).toHaveBeenCalledWith(undefined, identity);
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      expect(container.querySelector("#draft")).toBe(original);
      expect(original.value).toBe("UNSAVED isolated auth draft");
      expect(mock.login).not.toHaveBeenCalled();
      expect(mock.unmounts).not.toHaveBeenCalled();
      expect(mock.reload).not.toHaveBeenCalled();
    }
  );

  it("locks an ambiguous statusless isolated auth-read error immediately without verification retries", async () => {
    await render();
    await input("draft", "UNSAVED uncertain auth draft");
    const original = container.querySelector<HTMLInputElement>("#draft")!;
    mock.error = new Error(
      "Reporting is temporarily unavailable. Please retry."
    );
    await render();
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    await advance(2000);
    expect(mock.authRead).not.toHaveBeenCalled();
    expect(mock.setMe).not.toHaveBeenCalled();
    expect(container.querySelector("#draft")).toBe(original);
    expect(original.value).toBe("UNSAVED uncertain auth draft");
    expect(mock.login).not.toHaveBeenCalled();
    expect(mock.reload).not.toHaveBeenCalled();
  });

  it("bounds persistent sanitized isolated auth-read failures at three calls", async () => {
    await render();
    const error = new Error("This reporting read took too long. Please retry.");
    mock.authRead.mockRejectedValue(error);
    mock.error = error;
    await render();
    await advance(1750);
    expect(mock.authRead).toHaveBeenCalledTimes(3);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.setMe).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain(error.message);
  });

  it("recovers a transient status read without locking, navigation or draft loss", async () => {
    await render();
    await input("draft", "UNSAVED transient status draft");
    const original = container.querySelector<HTMLInputElement>("#draft")!;
    mock.statusRead.mockRejectedValueOnce(temporary());
    await advance(SESSION_STATUS_POLL_MS);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await advance(749);
    expect(mock.statusRead).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(mock.statusRead).toHaveBeenCalledTimes(3);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("#draft")).toBe(original);
    expect(original.value).toBe("UNSAVED transient status draft");
    expect(mock.unmounts).not.toHaveBeenCalled();
    expect(mock.authRead).not.toHaveBeenCalled();
    expect(mock.login).not.toHaveBeenCalled();
    expect(mock.reload).not.toHaveBeenCalled();
  });

  it("locks persistent temporary status failures after exactly three attempts, never unlocks from polling", async () => {
    await render();
    mock.statusRead.mockRejectedValue(temporary());
    await advance(SESSION_STATUS_POLL_MS);
    await advance(750);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await advance(999);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await advance(1);
    expect(mock.statusRead).toHaveBeenCalledTimes(4);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(container.textContent).not.toContain("PRIVATE-temporary");
    mock.statusRead.mockImplementation(async () => status());
    await advance(SESSION_STATUS_POLL_MS);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.authRead).not.toHaveBeenCalled();
    expect(mock.login).not.toHaveBeenCalled();
  });

  it("retries only the existing explicit heartbeat and preserves the draft without optimistic renewal", async () => {
    mock.status = status({ idleExpiresAt: new Date(baseTime + 90000) });
    await render();
    await input("draft", "UNSAVED heartbeat draft");
    const original = container.querySelector<HTMLInputElement>("#draft")!;
    mock.activity.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await click("Keep working");
    expect(mock.activity).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector('[aria-label="Session ending soon"]')
    ).toBeTruthy();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await advance(750);
    expect(mock.activity).toHaveBeenCalledTimes(2);
    expect(mock.activity.mock.calls).toEqual([[], []]);
    expect(
      container.querySelector('[aria-label="Session ending soon"]')
    ).toBeNull();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("#draft")).toBe(original);
    expect(original.value).toBe("UNSAVED heartbeat draft");
    expect(mock.unmounts).not.toHaveBeenCalled();
    expect(mock.login).not.toHaveBeenCalled();
  });

  it("locks persistent heartbeat failures after exactly three attempts", async () => {
    await render();
    mock.activity.mockRejectedValue(temporary("TIMEOUT"));
    await trusted();
    await advance(1749);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await advance(1);
    expect(mock.activity).toHaveBeenCalledTimes(3);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    await trusted();
    await advance(2000);
    expect(mock.activity).toHaveBeenCalledTimes(3);
    expect(container.textContent).not.toContain("PRIVATE-temporary");
  });

  it.each(["status", "activity"])(
    "never retries definitive denials or expired %s results",
    async kind => {
      await render();
      const operation = kind === "status" ? mock.statusRead : mock.activity;
      operation.mockRejectedValueOnce(temporary("UNAUTHORIZED"));
      const before = operation.mock.calls.length;
      if (kind === "status") await advance(SESSION_STATUS_POLL_MS);
      else await trusted();
      expect(container.querySelector('[role="dialog"]')).toBeTruthy();
      await advance(2000);
      expect(operation).toHaveBeenCalledTimes(before + 1);
      expect(mock.login).not.toHaveBeenCalled();
    }
  );

  it.each(["status", "activity"])(
    "locks authenticated:false %s immediately without retry",
    async kind => {
      await render();
      const operation = kind === "status" ? mock.statusRead : mock.activity;
      operation.mockResolvedValueOnce(status({ authenticated: false }));
      const before = operation.mock.calls.length;
      if (kind === "status") await advance(SESSION_STATUS_POLL_MS);
      else await trusted();
      expect(container.querySelector('[role="dialog"]')).toBeTruthy();
      await advance(2000);
      expect(operation).toHaveBeenCalledTimes(before + 1);
    }
  );

  it.each(["idleExpiresAt", "expiresAt"] as const)(
    "never retries or revives a heartbeat past the known %s",
    async key => {
      mock.status = status({ [key]: new Date(baseTime + 500) });
      await render();
      mock.activity.mockRejectedValueOnce(temporary());
      await trusted();
      await advance(750);
      expect(mock.activity).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    }
  );

  it("ignores a delayed successful heartbeat past the known deadline", async () => {
    mock.status = status({ idleExpiresAt: new Date(baseTime + 500) });
    await render();
    const late = deferred<any>();
    mock.activity.mockReturnValueOnce(late.promise);
    await trusted();
    await advance(500);
    await act(async () => late.resolve(status()));
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.activity).toHaveBeenCalledOnce();
  });

  it("drops a scheduled retry when a newer activity owns the status sequence", async () => {
    await render();
    mock.statusRead.mockRejectedValueOnce(temporary());
    await advance(SESSION_STATUS_POLL_MS);
    await trusted();
    await advance(750);
    expect(mock.statusRead).toHaveBeenCalledTimes(2);
    expect(mock.activity).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each(["status", "activity", "auth"])(
    "ignores scheduled %s retries after unmount",
    async kind => {
      await render();
      const operation =
        kind === "status"
          ? mock.statusRead
          : kind === "activity"
            ? mock.activity
            : mock.authRead;
      operation.mockRejectedValue(temporary());
      if (kind === "status") await advance(SESSION_STATUS_POLL_MS);
      else if (kind === "activity") await trusted();
      else {
        mock.error = temporary();
        await render();
      }
      const before = operation.mock.calls.length;
      await act(async () =>
        root.render(React.createElement("p", null, "Unmounted"))
      );
      await advance(2000);
      expect(operation).toHaveBeenCalledTimes(before);
      expect(mock.setMe).not.toHaveBeenCalled();
      expect(mock.reload).not.toHaveBeenCalled();
    }
  );

  it("freshly verifies same-account auth plus status before publishing cache after a temporary auth refresh error", async () => {
    await render();
    await input("draft", "UNSAVED auth refresh draft");
    const original = container.querySelector<HTMLInputElement>("#draft")!;
    const statusCheck = deferred<any>();
    mock.authRead.mockRejectedValueOnce(temporary());
    mock.statusRead.mockReturnValueOnce(statusCheck.promise);
    mock.error = temporary();
    await render();
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await advance(750);
    expect(mock.authRead).toHaveBeenCalledTimes(2);
    expect(mock.statusRead).toHaveBeenCalledTimes(2);
    expect(mock.setMe).not.toHaveBeenCalled();
    await act(async () => statusCheck.resolve(status()));
    expect(mock.setMe).toHaveBeenCalledWith(undefined, identity);
    expect(mock.cancelMe).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("#draft")).toBe(original);
    expect(original.value).toBe("UNSAVED auth refresh draft");
    expect(mock.unmounts).not.toHaveBeenCalled();
    expect(mock.login).not.toHaveBeenCalled();
    expect(mock.reload).not.toHaveBeenCalled();
  });

  it("locks persistent fresh-auth failure after three calls and never automatically restarts recovery", async () => {
    await render();
    mock.authRead.mockRejectedValue(temporary());
    mock.error = temporary();
    await render();
    await advance(1749);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await advance(1);
    expect(mock.authRead).toHaveBeenCalledTimes(3);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    mock.authRead.mockResolvedValue(identity);
    await advance(SESSION_STATUS_POLL_MS);
    expect(mock.authRead).toHaveBeenCalledTimes(3);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.setMe).not.toHaveBeenCalled();
    expect(mock.login).not.toHaveBeenCalled();
  });

  it("retries temporary status during fresh-auth recovery without publishing unconfirmed auth", async () => {
    await render();
    mock.statusRead.mockRejectedValueOnce(temporary("TIMEOUT"));
    mock.error = temporary();
    await render();
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(mock.setMe).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await advance(750);
    expect(mock.statusRead).toHaveBeenCalledTimes(3);
    expect(mock.setMe).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("locks persistent status failure after fresh-auth verification without caching identity", async () => {
    await render();
    mock.statusRead.mockRejectedValue(temporary("SERVICE_UNAVAILABLE"));
    mock.error = temporary();
    await render();
    await advance(1750);
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(mock.statusRead).toHaveBeenCalledTimes(4);
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.setMe).not.toHaveBeenCalled();
  });

  it.each(["UNAUTHORIZED", "anonymous", "expired"])(
    "locks %s status immediately during fresh-auth recovery",
    async kind => {
      await render();
      if (kind === "UNAUTHORIZED")
        mock.statusRead.mockRejectedValueOnce(temporary(kind));
      else
        mock.statusRead.mockResolvedValueOnce(
          status(
            kind === "anonymous"
              ? { authenticated: false }
              : { idleExpiresAt: new Date(Date.now()) }
          )
        );
      mock.error = temporary();
      await render();
      expect(container.querySelector('[role="dialog"]')).toBeTruthy();
      await advance(2000);
      expect(mock.authRead).toHaveBeenCalledOnce();
      expect(mock.statusRead).toHaveBeenCalledTimes(2);
      expect(mock.setMe).not.toHaveBeenCalled();
    }
  );

  it("locks at the existing deadline while fresh-auth retry is delayed", async () => {
    mock.status = status({ idleExpiresAt: new Date(baseTime + 500) });
    await render();
    mock.authRead.mockRejectedValueOnce(temporary());
    mock.error = temporary();
    await render();
    await advance(750);
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.setMe).not.toHaveBeenCalled();
  });

  it.each(["UNAUTHORIZED", "FORBIDDEN", "AbortError", "origin403", "null"])(
    "locks %s auth loss immediately without fresh-auth retry",
    async kind => {
      await render();
      mock.error =
        kind === "null"
          ? null
          : kind === "AbortError"
            ? Object.assign(new Error("Failed to fetch"), {
                name: "AbortError",
              })
            : kind === "origin403"
              ? Object.assign(temporary(), {
                  meta: { response: { status: 403 } },
                })
              : temporary(kind);
      if (kind === "null") mock.user = null;
      await render();
      expect(container.querySelector('[role="dialog"]')).toBeTruthy();
      await advance(2000);
      expect(mock.authRead).not.toHaveBeenCalled();
      expect(mock.setMe).not.toHaveBeenCalled();
    }
  );

  it("locks a fresh null identity immediately during temporary-error recovery", async () => {
    await render();
    mock.authRead.mockResolvedValueOnce(null);
    mock.error = temporary();
    await render();
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(mock.statusRead).toHaveBeenCalledOnce();
    expect(mock.setMe).not.toHaveBeenCalled();
  });

  it("discards a changed fresh identity without retry or cache publication", async () => {
    await render();
    mock.authRead.mockResolvedValueOnce({ ...identity, id: 999 });
    mock.error = temporary();
    await render();
    expect(mock.reload).toHaveBeenCalledOnce();
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(mock.statusRead).toHaveBeenCalledOnce();
    expect(mock.setMe).not.toHaveBeenCalled();
    expect(container.querySelector("#draft")).toBeNull();
  });

  it("discards a newly changed support actor even when the fresh target id is the same", async () => {
    await render();
    mock.authRead.mockResolvedValueOnce({
      ...identity,
      supportImpersonation: {
        mode: "staff_support_v1",
        actorId: 123,
        targetId: identity.id,
        targetName: "Same account",
      },
    });
    mock.error = temporary();
    await render();
    expect(mock.reload).toHaveBeenCalledOnce();
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(mock.setMe).not.toHaveBeenCalled();
  });

  it.each(["same", "actor", "target", "removed"])(
    "requires the same support metadata during fresh-auth recovery: %s",
    async kind => {
      const metadata = {
        mode: "staff_support_v1",
        actorId: 123,
        targetId: identity.id,
        targetName: "Same account",
      };
      mock.user = { ...identity, supportImpersonation: metadata };
      mock.status = status({ supportImpersonation: true });
      await render();
      const fresh = {
        ...identity,
        ...(kind === "removed"
          ? {}
          : {
              supportImpersonation: {
                ...metadata,
                ...(kind === "actor"
                  ? { actorId: 124 }
                  : kind === "target"
                    ? { targetId: 999 }
                    : {}),
              },
            }),
      };
      mock.authRead.mockResolvedValueOnce(fresh);
      mock.error = temporary();
      await render();
      expect(mock.authRead).toHaveBeenCalledOnce();
      if (kind === "same") {
        expect(mock.reload).not.toHaveBeenCalled();
        expect(mock.setMe).toHaveBeenCalledWith(undefined, fresh);
        expect(container.querySelector('[role="dialog"]')).toBeNull();
      } else {
        expect(mock.reload).toHaveBeenCalledOnce();
        expect(mock.setMe).not.toHaveBeenCalled();
        expect(container.querySelector("#draft")).toBeNull();
      }
    }
  );

  it("drops late fresh-auth recovery after an immediate unauthorized lock", async () => {
    await render();
    const late = deferred<any>();
    mock.authRead.mockReturnValueOnce(late.promise);
    mock.error = temporary();
    await render();
    await act(async () => expect(lockPortalSessionOnUnauthorized()).toBe(true));
    await act(async () => late.resolve(identity));
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    expect(mock.setMe).not.toHaveBeenCalled();
    expect(mock.statusRead).toHaveBeenCalledOnce();
  });

  it("ignores a late successful fresh-auth status response after unmount", async () => {
    await render();
    const late = deferred<any>();
    mock.statusRead.mockReturnValueOnce(late.promise);
    mock.error = temporary();
    await render();
    expect(mock.authRead).toHaveBeenCalledOnce();
    await act(async () =>
      root.render(React.createElement("p", null, "Unmounted"))
    );
    await act(async () => late.resolve(status()));
    expect(mock.setMe).not.toHaveBeenCalled();
    expect(mock.cancelMe).not.toHaveBeenCalled();
    expect(mock.reload).not.toHaveBeenCalled();
  });

  it("never retries a real financial mutation mounted beneath a transient verification retry", async () => {
    const financial = vi.fn().mockRejectedValue(temporary());
    function FinancialPage() {
      const mutation = useMutation({ mutationFn: financial });
      return React.createElement(
        "button",
        { onClick: () => mutation.mutate() },
        "Financial action"
      );
    }
    await render(React.createElement(FinancialPage));
    mock.statusRead.mockRejectedValueOnce(temporary());
    await advance(SESSION_STATUS_POLL_MS);
    await click("Financial action");
    await advance(2000);
    expect(financial).toHaveBeenCalledOnce();
    expect(mock.statusRead).toHaveBeenCalledTimes(3);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("never retries an MFA mutation after a temporary verification error", async () => {
    await expire();
    mock.login.mockResolvedValueOnce({ success: false, mfaRequired: true });
    await input("portal-session-password", "PRIVATE-PASSWORD");
    await submit("portal-session-password");
    mock.verify.mockRejectedValueOnce(temporary());
    await input("mfa-login-code", "123456");
    await submit("mfa-login-code");
    await advance(2000);
    expect(mock.verify).toHaveBeenCalledOnce();
    expect(mock.login).toHaveBeenCalledOnce();
    expect(mock.authRead).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
  });

  it("retries manual fresh verification only while live, but never retries login, MFA or logout mutations", async () => {
    await render();
    await act(async () => expect(lockPortalSessionOnUnauthorized()).toBe(true));
    mock.authRead.mockRejectedValueOnce(temporary());
    await click("Retry session check");
    await advance(750);
    expect(mock.authRead).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => expect(lockPortalSessionOnUnauthorized()).toBe(true));
    mock.login.mockRejectedValueOnce(temporary());
    await input("portal-session-password", "PRIVATE-PASSWORD");
    await submit("portal-session-password");
    await advance(2000);
    expect(mock.login).toHaveBeenCalledOnce();
    mock.logout.mockRejectedValueOnce(temporary());
    await click("Sign out & discard drafts");
    await advance(2000);
    expect(mock.logout).toHaveBeenCalledOnce();
    expect(mock.verify).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
  });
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

describe("PortalSessionGuard context consumer render counts", () => {
  function consumers() {
    const lockRenders = vi.fn();
    const authRenders = vi.fn();
    // Real memoized consumers separate context propagation from parent renders.
    const LockConsumer = React.memo(function LockConsumer() {
      const value = usePortalSessionLock();
      lockRenders(value);
      return React.createElement("output", {
        "data-consumer-locked": String(value.locked),
        "data-retained-owner": value.retainedUser?.id ?? "none",
        "data-manages-banner": String(value.managesImpersonationBanner),
      });
    });
    const AuthConsumer = React.memo(function AuthConsumer() {
      const value = useAuth({ redirectOnUnauthenticated: true });
      authRenders(value);
      return React.createElement("output", {
        "data-auth-owner": value.user?.id ?? "none",
      });
    });
    const children = React.createElement(
      React.Fragment,
      null,
      React.createElement(LockConsumer),
      React.createElement(AuthConsumer),
      React.createElement("input", {
        id: "retained-consumer-draft",
        defaultValue: "UNSAVED consumer draft",
      })
    );
    return { children, lockRenders, authRenders };
  }

  it("does not rerender lock or auth consumers for clock, warning, status or activity updates with unchanged context", async () => {
    mock.status = status({ idleExpiresAt: new Date(baseTime + 3 * 60000) });
    const t = consumers();
    await render(t.children);
    expect(t.lockRenders).toHaveBeenCalledTimes(1);
    expect(t.authRenders).toHaveBeenCalledTimes(1);
    const originalValue = t.lockRenders.mock.calls[0][0];
    await advance(1000);
    expect(t.lockRenders).toHaveBeenCalledTimes(1);
    expect(t.authRenders).toHaveBeenCalledTimes(1);
    await advance(59000);
    expect(mock.statusRead).toHaveBeenCalledTimes(3);
    expect(
      container.querySelector('[aria-label="Session ending soon"]')
    ).toBeTruthy();
    expect(t.lockRenders).toHaveBeenCalledTimes(1);
    expect(t.authRenders).toHaveBeenCalledTimes(1);
    await click("Keep working");
    expect(mock.activity).toHaveBeenCalledOnce();
    expect(
      container.querySelector('[aria-label="Session ending soon"]')
    ).toBeNull();
    await advance(1000);
    expect(t.lockRenders).toHaveBeenCalledTimes(1);
    expect(t.authRenders).toHaveBeenCalledTimes(1);
    expect(originalValue).toEqual({
      locked: false,
      retainedUser: null,
      managesImpersonationBanner: true,
    });
  });

  it("updates both consumers immediately on lock and verified unlock, retains owner/draft, and stays stable during locked ticks and polls", async () => {
    const t = consumers();
    await render(t.children);
    const original = container.querySelector<HTMLInputElement>(
      "#retained-consumer-draft"
    )!;
    mock.user = null;
    await act(async () => expect(lockPortalSessionOnUnauthorized()).toBe(true));
    expect(t.lockRenders).toHaveBeenCalledTimes(2);
    expect(t.authRenders).toHaveBeenCalledTimes(2);
    expect(t.lockRenders.mock.calls[1][0]).toEqual({
      locked: true,
      retainedUser: identity,
      managesImpersonationBanner: true,
    });
    expect(t.authRenders.mock.calls[1][0].user).toEqual(identity);
    expect(
      container.querySelector('[data-consumer-locked="true"]')
    ).toBeTruthy();
    expect(container.querySelector('[data-auth-owner="47"]')).toBeTruthy();
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    await advance(1000);
    await advance(SESSION_STATUS_POLL_MS);
    expect(mock.statusRead).toHaveBeenCalledTimes(2);
    expect(t.lockRenders).toHaveBeenCalledTimes(2);
    expect(t.authRenders).toHaveBeenCalledTimes(2);
    mock.authRead.mockResolvedValueOnce({ ...identity });
    await click("Retry session check");
    expect(t.lockRenders).toHaveBeenCalledTimes(3);
    expect(t.authRenders).toHaveBeenCalledTimes(3);
    expect(t.lockRenders.mock.calls[2][0]).toEqual({
      locked: false,
      retainedUser: null,
      managesImpersonationBanner: true,
    });
    expect(t.authRenders.mock.calls[2][0].user).toEqual(identity);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("#retained-consumer-draft")).toBe(original);
    expect(original.value).toBe("UNSAVED consumer draft");
    expect(window.location.pathname).toBe("/bookings/new");
    expect(mock.reload).not.toHaveBeenCalled();
    await advance(1000);
    expect(t.lockRenders).toHaveBeenCalledTimes(3);
    expect(t.authRenders).toHaveBeenCalledTimes(3);
  });
});
