// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  login: vi.fn(),
  verify: vi.fn(),
  cancelMfa: vi.fn(),
  challengeRead: vi.fn(),
  challenge: null as any,
  toastError: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Network forbidden in password sign-in DOM tests");
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        auth: { loginWithPassword: { mutate: mock.login } },
        mfa: {
          verifyLogin: { mutate: mock.verify },
          cancelLogin: { mutate: mock.cancelMfa },
        },
      },
    }),
    auth: {
      forgotPassword: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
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
          data: mock.challenge,
          isLoading: false,
          isFetching: false,
          error: null,
          refetch: mock.challengeRead,
        }),
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { error: mock.toastError } }));

import LoginPage from "./LoginPage";
import OAuthLoginPage from "./OAuthLoginPage";

let container: HTMLDivElement;
let root: Root;
const email = "agent@example.test";
const password = "PRIVATE-SUBMITTED-PASSWORD";
const rawMessage = "PRIVATE-ARBITRARY-ERROR";
const cookie = "PRIVATE-COOKIE-VALUE";
const seed = "PRIVATE-MFA-SEED";
const credentialText =
  "Your email or password was not accepted. Enter your latest password and check your email address. Support code: SIGN_IN_CREDENTIALS";
const mfaUnavailableText =
  "Portal could not start or confirm two-factor sign-in. Contact support; resetting your password will not fix this error. Support code: SIGN_IN_MFA_UNAVAILABLE";
const limitedText =
  "Too many sign-in or verification attempts. Wait 15 minutes before trying again; another password reset will not clear this limit. Support code: SIGN_IN_LIMITED";
const serviceText =
  "Portal's sign-in service could not complete the request. Contact support with the code below. Support code: SIGN_IN_SERVICE_UNAVAILABLE";
const unconfirmedText =
  "Sign-in could not be completed. Please try again; if it continues, contact support with the code below. Support code: SIGN_IN_UNCONFIRMED";

function failure(
  code: string,
  message = `${rawMessage} ${password} ${cookie} ${seed}`
) {
  return Object.assign(new Error(message), {
    data: { code, password, cookie, seed },
    password,
    cookie,
    seed,
  });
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
async function submit() {
  await act(async () => {
    const form = container.querySelector("#password")!.closest("form")!;
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    // A second DOM submission while the first is pending must not send credentials twice.
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
  });
}
function expectNoSecrets() {
  for (const value of [rawMessage, password, cookie, seed]) {
    expect(container.textContent).not.toContain(value);
    expect(container.innerHTML).not.toContain(value);
    expect(JSON.stringify(mock.toastError.mock.calls)).not.toContain(value);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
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
  mock.challenge = { pending: true, expiresAt: new Date(Date.now() + 300000) };
  mock.challengeRead.mockResolvedValue({ data: mock.challenge });
  mock.cancelMfa.mockResolvedValue({ success: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(mock.network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pages = [
  {
    name: "LoginPage",
    Page: LoginPage,
    url: "/login?returnTo=%2Fmy-calls%3FhostId%3D10%26book%3D1",
    returnTo: "/my-calls?hostId=10&book=1",
  },
  {
    name: "OAuthLoginPage",
    Page: OAuthLoginPage,
    url: "/oauth2/login?returnTo=%2Fapi%2Foauth2%2Fauthorize%3Fclient_id%3Dlocal-test%26state%3Dsafe-test-state",
    returnTo:
      "/api/oauth2/authorize?client_id=local-test&state=safe-test-state",
  },
];

describe.each(pages)(
  "$name actual DOM password sign-in errors",
  ({ Page, url, returnTo }) => {
    async function renderPage(at = url) {
      window.history.replaceState(null, "", at);
      await act(async () => root.render(React.createElement(Page)));
      expect(container.querySelector('input[type="email"]')).toBeTruthy();
    }

    it.each([
      {
        name: "credential rejection",
        error: failure("UNAUTHORIZED"),
        text: credentialText,
      },
      {
        name: "MFA unavailable INTERNAL_SERVER_ERROR",
        error: failure(
          "INTERNAL_SERVER_ERROR",
          "MFA is temporarily unavailable. Try again later."
        ),
        text: mfaUnavailableText,
      },
      {
        name: "TOO_MANY_REQUESTS limit",
        error: failure("TOO_MANY_REQUESTS"),
        text: limitedText,
      },
      {
        name: "unrelated INTERNAL_SERVER_ERROR",
        error: failure("INTERNAL_SERVER_ERROR"),
        text: serviceText,
      },
      {
        name: "unknown error with raw secrets",
        error: failure("UNKNOWN"),
        text: unconfirmedText,
      },
      {
        name: "untyped raw string rejection",
        error: `${rawMessage} ${password} ${cookie} ${seed}`,
        text: unconfirmedText,
      },
    ])(
      "keeps a static persistent alert for $name, submits once and clears the password",
      async ({ error, text }) => {
        const pending = deferred<any>();
        mock.login.mockReturnValueOnce(pending.promise);
        await renderPage();
        await input("email", email);
        await input("password", password);
        await submit();
        expect(mock.login).toHaveBeenCalledTimes(1);
        expect(mock.login).toHaveBeenCalledWith({ email, password });
        expect(
          container.querySelector<HTMLInputElement>("#password")!.value
        ).toBe("");
        expect(container.querySelector('[role="alert"]')).toBeNull();
        await act(async () => pending.reject(error));
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(
          text
        );
        expect(
          container.querySelector<HTMLInputElement>("#password")!.value
        ).toBe("");
        expect(
          container.querySelector<HTMLButtonElement>('button[type="submit"]')!
            .disabled
        ).toBe(false);
        expectNoSecrets();
        if (error instanceof Error)
          expect(container.textContent).not.toContain(error.message);
        // Alert is in the real page, not merely a transient toast, and survives idle time/rerender.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(6000);
          root.render(React.createElement(Page));
        });
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(
          text
        );
        expect(window.location.pathname + window.location.search).toBe(url);
        expect(mock.login).toHaveBeenCalledTimes(1);
        expectNoSecrets();
      }
    );

    it("shows the real MFA challenge without an error after MFA-required success", async () => {
      const pending = deferred<any>();
      mock.login.mockReturnValueOnce(pending.promise);
      await renderPage();
      await input("email", email);
      await input("password", password);
      await submit();
      const clearedPassword =
        container.querySelector<HTMLInputElement>("#password")!;
      expect(clearedPassword.value).toBe("");
      expect(mock.login).toHaveBeenCalledTimes(1);
      expect(mock.login).toHaveBeenCalledWith({ email, password });
      await act(async () =>
        pending.resolve({ success: false, mfaRequired: true })
      );
      expect(
        container.querySelector('[aria-label="Two-step sign-in"]')
      ).toBeTruthy();
      expect(container.querySelector("#mfa-login-code")).toBeTruthy();
      expect(container.querySelector("#password")).toBeNull();
      expect(clearedPassword.value).toBe("");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(mock.toastError).not.toHaveBeenCalled();
      expect(mock.verify).not.toHaveBeenCalled();
      expect(window.location.pathname + window.location.search).toBe(url);
      expectNoSecrets();
    });

    it("clears the previous credential alert on retry and shows MFA without a stale error", async () => {
      mock.login.mockRejectedValueOnce(failure("UNAUTHORIZED"));
      await renderPage();
      await input("email", email);
      await input("password", password);
      await submit();
      expect(mock.login).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        credentialText
      );
      const pending = deferred<any>();
      mock.login.mockReturnValueOnce(pending.promise);
      await input("password", password);
      await submit();
      expect(mock.login).toHaveBeenCalledTimes(2);
      expect(
        container.querySelector<HTMLInputElement>("#password")!.value
      ).toBe("");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      await act(async () =>
        pending.resolve({ success: false, mfaRequired: true })
      );
      expect(
        container.querySelector('[aria-label="Two-step sign-in"]')
      ).toBeTruthy();
      expect(container.querySelector("#mfa-login-code")).toBeTruthy();
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(mock.login).toHaveBeenCalledTimes(2);
      expectNoSecrets();
    });

    it("retains the safe local return path and query parameters after password success", async () => {
      const pending = deferred<any>();
      mock.login.mockReturnValueOnce(pending.promise);
      await renderPage();
      await input("email", email);
      await input("password", password);
      await submit();
      expect(
        container.querySelector<HTMLInputElement>("#password")!.value
      ).toBe("");
      await act(async () => pending.resolve({ success: true }));
      expect(mock.login).toHaveBeenCalledTimes(1);
      expect(window.location.pathname + window.location.search).toBe(returnTo);
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expectNoSecrets();
    });

    it("falls back to a local path for an unsafe protocol-relative returnTo", async () => {
      const pending = deferred<any>();
      mock.login.mockReturnValueOnce(pending.promise);
      await renderPage(
        `${url.split("?")[0]}?returnTo=%2F%2Foutside.invalid%2Fprivate`
      );
      const origin = window.location.origin;
      await input("email", email);
      await input("password", password);
      await submit();
      expect(
        container.querySelector<HTMLInputElement>("#password")!.value
      ).toBe("");
      await act(async () => pending.resolve({ success: true }));
      expect(mock.login).toHaveBeenCalledTimes(1);
      expect(window.location.origin).toBe(origin);
      expect(window.location.pathname + window.location.search).toBe("/");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expectNoSecrets();
    });
  }
);
