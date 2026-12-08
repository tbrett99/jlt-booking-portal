// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  account: { id: 47 } as { id: number } | null,
  status: {
    configured: true,
    enabled: false,
    canEnrol: true,
    mandatory: false,
    recoveryCodesRemaining: 0,
    enabledAt: null as Date | null,
  },
  challenge: { pending: true, expiresAt: null as Date | null },
  challengeError: null as Error | null,
  challengeLoading: false,
  qr: vi.fn(),
  statusRead: vi.fn(),
  begin: vi.fn(),
  confirm: vi.fn(),
  regenerate: vi.fn(),
  disable: vi.fn(),
  verify: vi.fn(),
  cancel: vi.fn(),
  challengeRead: vi.fn(),
  authRead: vi.fn(),
  login: vi.fn(),
  forgot: vi.fn(),
  invalidateAuth: vi.fn(),
  loginResult: { success: true } as unknown,
  network: vi.fn(() => {
    throw new Error("Network forbidden in offline MFA component tests");
  }),
  toast: vi.fn(),
}));
vi.mock("qrcode", () => ({ default: { toDataURL: mock.qr } }));
vi.mock("sonner", () => ({
  toast: { error: mock.toast, success: mock.toast },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mock.account, loading: false }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        mfa: {
          status: { query: mock.statusRead },
          beginEnrolment: { mutate: mock.begin },
          confirmEnrolment: { mutate: mock.confirm },
          regenerateRecoveryCodes: { mutate: mock.regenerate },
          disable: { mutate: mock.disable },
          verifyLogin: { mutate: mock.verify },
          cancelLogin: { mutate: mock.cancel },
        },
        auth: {
          me: { query: mock.authRead },
          loginWithPassword: { mutate: mock.login },
        },
      },
      auth: { me: { invalidate: mock.invalidateAuth } },
    }),
    auth: {
      me: { useQuery: () => ({ data: mock.account, isLoading: false }) },
      loginWithPassword: {
        useMutation: () => {
          throw new Error("Password must not enter MutationCache");
        },
      },
      forgotPassword: {
        useMutation: (options: any) => ({
          isPending: false,
          mutate: (input: unknown) => {
            mock.forgot(input);
            options.onSuccess();
          },
        }),
      },
    },
    mfa: {
      loginChallenge: {
        useQuery: () => ({
          data: mock.challenge,
          isLoading: mock.challengeLoading,
          isFetching: false,
          error: mock.challengeError,
          refetch: mock.challengeRead,
        }),
      },
    },
  },
}));

import SecurityPage from "./SecurityPage";
import MfaLoginChallenge from "@/components/MfaLoginChallenge";
import LoginPage from "./LoginPage";
import OAuthLoginPage from "./OAuthLoginPage";
import { requiresMfa, safeReturnPath } from "@/lib/safeReturnPath";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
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
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/login");
  mock.account = { id: 47 };
  mock.status = {
    configured: true,
    enabled: false,
    canEnrol: true,
    mandatory: false,
    recoveryCodesRemaining: 0,
    enabledAt: null,
  };
  mock.challenge = { pending: true, expiresAt: new Date(Date.now() + 300000) };
  mock.challengeError = null;
  mock.challengeLoading = false;
  mock.loginResult = { success: true };
  mock.statusRead.mockImplementation(async () => ({ ...mock.status }));
  mock.begin.mockResolvedValue({
    enrolmentId: "pending-enrolment",
    secret: "PRIVATE-SEED",
    otpauthUri: "otpauth://totp/JLT?secret=PRIVATE-SEED",
    expiresAt: new Date(Date.now() + 300000),
  });
  mock.confirm.mockResolvedValue({
    success: true,
    recoveryCodes: ["RECOVERY-ONE", "RECOVERY-TWO"],
  });
  mock.regenerate.mockResolvedValue({
    success: true,
    recoveryCodes: ["NEW-RECOVERY"],
  });
  mock.disable.mockResolvedValue({ success: true });
  mock.verify.mockResolvedValue({ success: true });
  mock.cancel.mockResolvedValue({ success: true });
  mock.authRead.mockResolvedValue(null);
  mock.login.mockImplementation(async () => mock.loginResult);
  mock.invalidateAuth.mockResolvedValue(undefined);
  mock.challengeRead.mockImplementation(async () => ({
    data: { ...mock.challenge },
  }));
  mock.qr.mockResolvedValue("data:image/png;base64,LOCAL-QR");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  expect(mock.network).not.toHaveBeenCalled();
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);
  vi.unstubAllGlobals();
});
async function render(element: React.ReactElement) {
  await act(async () => root.render(element));
}
function button(text: string) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button")
  ).find(node => node.textContent?.trim() === text);
}
async function click(text: string) {
  const node = button(text);
  expect(node, text).toBeTruthy();
  await act(async () => node!.click());
}
async function input(id: string, value: string) {
  const node = container.querySelector<HTMLInputElement>(`#${id}`);
  expect(node, id).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(node, value);
    node!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit(id: string) {
  await act(async () =>
    container
      .querySelector<HTMLInputElement>(`#${id}`)!
      .closest("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );
}
async function beginSetup() {
  await render(React.createElement(SecurityPage));
  await click("Set up authenticator");
  await input("security-password", "fresh-password");
  await submit("security-password");
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("safe local sign-in destination", () => {
  it.each([
    "https://evil.test/x",
    "//evil.test",
    "/\\evil.test",
    "/%5cevil.test",
    "/%2fevil.test",
    "/%252fevil.test",
    "/x\nLocation:x",
    "/x%00",
    " /local",
    "javascript:alert(1)",
    "/bad%ZZ",
  ])("rejects %s", value => expect(safeReturnPath(value)).toBe("/"));
  it("preserves local OAuth authorize state and own-call query", () => {
    expect(
      safeReturnPath(
        "/api/oauth2/authorize?client_id=crm&redirect_uri=https%3A%2F%2Fcrm.test%2Fcallback&state=opaque"
      )
    ).toContain("/api/oauth2/authorize?");
    expect(safeReturnPath("/my-calls?hostId=9&book=1")).toBe(
      "/my-calls?hostId=9&book=1"
    );
    expect(
      safeReturnPath("/api/oauth2/authorize?scope=openid%20profile%20email")
    ).toBe("/api/oauth2/authorize?scope=openid%20profile%20email");
  });
  it("requires the explicit false-success MFA response", () => {
    expect(requiresMfa({ success: false, mfaRequired: true })).toBe(true);
    [
      undefined,
      null,
      true,
      { mfaRequired: true },
      { success: true, mfaRequired: true },
      { success: false, mfaRequired: "true" },
    ].forEach(value => expect(requiresMfa(value)).toBe(false));
  });
});

describe("actual Security page", () => {
  it("fresh-password setup generates QR locally, reveals manual key only on click, confirms six digits, and shows codes once", async () => {
    await beginSetup();
    expect(mock.begin).toHaveBeenCalledWith({ password: "fresh-password" });
    expect(mock.qr).toHaveBeenCalledWith(
      "otpauth://totp/JLT?secret=PRIVATE-SEED",
      expect.any(Object)
    );
    expect(container.querySelector("img")?.getAttribute("src")).toMatch(
      /^data:image/
    );
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    expect(container.querySelector("#security-password")).toBeNull();
    await click("Show manual setup key");
    expect(container.textContent).toContain("PRIVATE-SEED");
    await input("security-confirm-code", "12345");
    expect(button("Confirm & enable")!.disabled).toBe(true);
    await input("security-confirm-code", "123456");
    mock.status.enabled = true;
    mock.status.recoveryCodesRemaining = 2;
    await submit("security-confirm-code");
    expect(mock.confirm).toHaveBeenCalledWith({
      enrolmentId: "pending-enrolment",
      code: "123456",
    });
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    expect(container.textContent).toContain("RECOVERY-ONE");
    expect(button("Done — hide codes")!.disabled).toBe(true);
    expect(mock.invalidateAuth).toHaveBeenCalledOnce();
    expect(container.querySelector("a[download]")).toBeNull();
    await act(async () =>
      container
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!
        .click()
    );
    await click("Done — hide codes");
    expect(container.textContent).not.toContain("RECOVERY-ONE");
    await click("Refresh security status");
    expect(container.textContent).not.toContain("RECOVERY-ONE");
  });
  it("downloads recovery codes only by explicit click and revokes the local Blob URL", async () => {
    const create = vi.fn(() => "blob:private-download");
    const revoke = vi.fn();
    vi.spyOn(URL, "createObjectURL").mockImplementation(create);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoke);
    const anchor = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    await beginSetup();
    await input("security-confirm-code", "123456");
    await submit("security-confirm-code");
    expect(create).not.toHaveBeenCalled();
    await click("Download recovery codes");
    expect(create).toHaveBeenCalledTimes(1);
    expect(anchor).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:private-download");
    create.mockClear();
    anchor.mockRestore();
    vi.restoreAllMocks();
  });
  it.each([
    { configured: false, canEnrol: false },
    { configured: true, canEnrol: false },
  ])("keeps rollout optional with no setup control for %j", async config => {
    Object.assign(mock.status, config);
    await render(React.createElement(SecurityPage));
    expect(button("Set up authenticator")).toBeUndefined();
    expect(container.textContent).toContain("existing sign-in is unchanged");
    expect(container.textContent).not.toContain("mandatory");
  });
  it("wipes pending secrets on cancel, account change and logout", async () => {
    await beginSetup();
    await click("Show manual setup key");
    await click("Cancel setup");
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    await click("Set up authenticator");
    await input("security-password", "pass");
    await submit("security-password");
    await click("Show manual setup key");
    mock.account = { id: 48 };
    await render(React.createElement(SecurityPage));
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    mock.account = null;
    await render(React.createElement(SecurityPage));
    expect(container.textContent).toContain("Sign in to manage");
  });
  it("expires a pending enrollment and removes QR and manual key", async () => {
    vi.useFakeTimers();
    await beginSetup();
    await click("Show manual setup key");
    await act(async () => vi.advanceTimersByTime(300001));
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    expect(container.textContent).toContain("setup has expired");
  });
  it("ignores a late setup response owned by the previous account", async () => {
    const late = deferred<any>();
    mock.begin.mockReturnValueOnce(late.promise);
    await render(React.createElement(SecurityPage));
    await click("Set up authenticator");
    await input("security-password", "pass");
    await submit("security-password");
    mock.account = { id: 48 };
    await render(React.createElement(SecurityPage));
    await act(async () =>
      late.resolve({
        enrolmentId: "old",
        secret: "OLD-PRIVATE",
        otpauthUri: "otpauth://old",
        expiresAt: new Date(Date.now() + 300000),
      })
    );
    expect(container.querySelector("img")).toBeNull();
    expect(mock.qr).not.toHaveBeenCalled();
  });
  it("refetches status for a failed uncertain confirmation and never exposes prior setup secrets", async () => {
    await beginSetup();
    mock.confirm.mockRejectedValueOnce(new Error("PRIVATE-SEED must not leak"));
    mock.status.enabled = true;
    await input("security-confirm-code", "123456");
    await submit("security-confirm-code");
    expect(mock.statusRead).toHaveBeenCalledTimes(3);
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    expect(container.textContent).toContain("Two-step sign-in is enabled");
    expect(button("Generate new recovery codes")).toBeTruthy();
  });
  it("blocks operations when uncertain status cannot be refetched", async () => {
    await beginSetup();
    mock.confirm.mockRejectedValueOnce(new Error("failed"));
    mock.statusRead.mockRejectedValueOnce(new Error("status failed"));
    await input("security-confirm-code", "123456");
    await submit("security-confirm-code");
    expect(button("Set up authenticator")).toBeUndefined();
    expect(button("Retry security status")).toBeTruthy();
    expect(container.textContent).toContain("outcome is unknown");
    await click("Retry security status");
    expect(button("Set up authenticator")).toBeTruthy();
  });
  it("retains once-only recovery codes if the completed operation's status refresh fails", async () => {
    await beginSetup();
    mock.statusRead.mockRejectedValueOnce(new Error("offline"));
    await input("security-confirm-code", "123456");
    await submit("security-confirm-code");
    expect(container.textContent).toContain("RECOVERY-ONE");
    expect(container.textContent).toContain("change completed");
  });
  it("regenerates codes with fresh password plus TOTP and wipes both fields", async () => {
    mock.status.enabled = true;
    await render(React.createElement(SecurityPage));
    await click("Generate new recovery codes");
    await input("security-password", "fresh");
    await input("security-factor", "654321");
    await submit("security-password");
    expect(mock.regenerate).toHaveBeenCalledWith({
      password: "fresh",
      code: "654321",
    });
    expect(container.querySelector("#security-password")).toBeNull();
    expect(container.textContent).toContain("NEW-RECOVERY");
    expect(container.textContent).toContain("previous codes no longer work");
  });
  it("disables only with fresh password and factor, explicitly supporting lost-phone recovery", async () => {
    mock.status.enabled = true;
    await render(React.createElement(SecurityPage));
    await click("Disable two-step sign-in");
    expect(container.textContent).toContain(
      "recovery code if you lost your phone"
    );
    await input("security-password", "fresh");
    await input("security-factor", "RECOVERY-ONE");
    mock.status.enabled = false;
    await submit("security-password");
    expect(mock.disable).toHaveBeenCalledWith({
      password: "fresh",
      code: "RECOVERY-ONE",
    });
    expect(container.querySelector("#security-password")).toBeNull();
  });
});

describe("actual cookie-backed MFA login challenge", () => {
  it("verifies TOTP and preserves the safe local OAuth authorize destination", async () => {
    await render(
      React.createElement(MfaLoginChallenge, {
        returnTo: "/api/oauth2/authorize?client_id=crm",
        onCancel: vi.fn(),
      })
    );
    await input("mfa-login-code", "123456");
    await submit("mfa-login-code");
    expect(mock.verify).toHaveBeenCalledWith({ code: "123456" });
    expect(window.location.pathname).toBe("/api/oauth2/authorize");
    expect(
      container.querySelector<HTMLInputElement>("#mfa-login-code")!.value
    ).toBe("");
  });
  it("accepts an unused recovery code without requiring six digits", async () => {
    await render(React.createElement(MfaLoginChallenge, { onCancel: vi.fn() }));
    await click("Use a recovery code");
    await input("mfa-login-code", "RECOVERY-ONE");
    await submit("mfa-login-code");
    expect(mock.verify).toHaveBeenCalledWith({ code: "RECOVERY-ONE" });
  });
  it("shows expiry, clears the factor, and consumes the cookie on Back", async () => {
    mock.challenge.expiresAt = new Date(Date.now() - 1);
    const cancel = vi.fn();
    await render(React.createElement(MfaLoginChallenge, { onCancel: cancel }));
    expect(container.querySelector("#mfa-login-code")).toBeNull();
    await click("Back to sign in");
    expect(mock.cancel).toHaveBeenCalledWith();
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("stays in challenge after cancellation failure and does not expose server errors", async () => {
    mock.cancel.mockRejectedValueOnce(new Error("private-cookie"));
    const cancel = vi.fn();
    await render(React.createElement(MfaLoginChallenge, { onCancel: cancel }));
    await click("Back to sign in");
    expect(cancel).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("private-cookie");
    expect(container.textContent).toContain("could not cancel");
  });
  it("handles uncertain verification by re-reading challenge and established auth", async () => {
    mock.verify.mockRejectedValueOnce(new Error("private-code"));
    mock.challengeRead.mockResolvedValueOnce({
      data: { pending: false, expiresAt: null },
    });
    mock.authRead.mockResolvedValueOnce({ id: 47 });
    await render(
      React.createElement(MfaLoginChallenge, {
        returnTo: "/my-calls?book=1",
        onCancel: vi.fn(),
      })
    );
    await input("mfa-login-code", "123456");
    await submit("mfa-login-code");
    expect(mock.challengeRead).toHaveBeenCalledOnce();
    expect(mock.authRead).toHaveBeenCalledOnce();
    expect(window.location.pathname).toBe("/my-calls");
    expect(container.textContent).not.toContain("private-code");
  });
  it("requires a successful status recheck before repeating an uncertain verification", async () => {
    mock.verify.mockRejectedValueOnce(new Error("failed"));
    mock.challengeRead.mockRejectedValueOnce(new Error("offline"));
    await render(React.createElement(MfaLoginChallenge, { onCancel: vi.fn() }));
    await input("mfa-login-code", "123456");
    await submit("mfa-login-code");
    await input("mfa-login-code", "654321");
    expect(button("Verify & sign in")!.disabled).toBe(true);
    await submit("mfa-login-code");
    expect(mock.verify).toHaveBeenCalledTimes(1);
    await click("Check sign-in status");
    await input("mfa-login-code", "654321");
    expect(button("Verify & sign in")!.disabled).toBe(false);
  });
  it("ignores a successful verification response after unmount", async () => {
    const late = deferred<any>();
    mock.verify.mockReturnValueOnce(late.promise);
    await render(
      React.createElement(MfaLoginChallenge, {
        returnTo: "/my-calls",
        onCancel: vi.fn(),
      })
    );
    await input("mfa-login-code", "123456");
    await submit("mfa-login-code");
    await render(React.createElement("div", null, "Signed out"));
    await act(async () => late.resolve({ success: true }));
    expect(window.location.pathname).toBe("/login");
  });
  it("renders challenge loading and failed query states without a code form", async () => {
    mock.challengeLoading = true;
    await render(React.createElement(MfaLoginChallenge, { onCancel: vi.fn() }));
    expect(container.textContent).toContain("Checking sign-in");
    mock.challengeLoading = false;
    mock.challengeError = new Error("offline");
    await render(React.createElement(MfaLoginChallenge, { onCancel: vi.fn() }));
    expect(container.querySelector("#mfa-login-code")).toBeNull();
    expect(button("Check sign-in status")).toBeTruthy();
  });
});

describe("actual main and OAuth password pages", () => {
  it.each([LoginPage, OAuthLoginPage])(
    "clears password while pending and ignores a late success after unmount for %s",
    async Page => {
      mock.account = null;
      const late = deferred<any>();
      mock.login.mockReturnValueOnce(late.promise);
      await render(React.createElement(Page));
      await input("email", "pilot@example.test");
      await input("password", "private-password");
      await submit("password");
      expect(
        container.querySelector<HTMLInputElement>("#password")!.value
      ).toBe("");
      await render(React.createElement("div", null, "Signed out"));
      await act(async () => late.resolve({ success: true }));
      expect(window.location.pathname).toBe("/login");
    }
  );
  it("keeps the existing signed-out own-call URL after ordinary login", async () => {
    mock.account = null;
    window.history.replaceState(null, "", "/my-calls?hostId=9&book=1");
    await render(React.createElement(LoginPage));
    await input("email", "pilot@example.test");
    await input("password", "private-password");
    await submit("password");
    expect(window.location.pathname + window.location.search).toBe(
      "/my-calls?hostId=9&book=1"
    );
  });
  it.each([LoginPage, OAuthLoginPage])(
    "keeps the local OAuth authorize destination after ordinary login for %s",
    async Page => {
      mock.account = null;
      window.history.replaceState(
        null,
        "",
        "/login?returnTo=%2Fapi%2Foauth2%2Fauthorize%3Fclient_id%3Dcrm"
      );
      await render(React.createElement(Page));
      await input("email", "pilot@example.test");
      await input("password", "private-password");
      await submit("password");
      expect(window.location.pathname + window.location.search).toBe(
        "/api/oauth2/authorize?client_id=crm"
      );
    }
  );
  it.each([LoginPage, OAuthLoginPage])(
    "branches the enrolled response before redirect and removes password UI for %s",
    async Page => {
      mock.account = null;
      mock.loginResult = { success: false, mfaRequired: true };
      window.history.replaceState(
        null,
        "",
        "/login?returnTo=%2Fmy-calls%3Fbook%3D1"
      );
      await render(React.createElement(Page));
      await input("email", "pilot@example.test");
      await input("password", "private-password");
      await submit("password");
      expect(mock.login).toHaveBeenCalledWith({
        email: "pilot@example.test",
        password: "private-password",
      });
      expect(container.querySelector("#password")).toBeNull();
      expect(container.textContent).toContain("Verify your sign-in");
      expect(window.location.pathname).toBe("/login");
    }
  );
  it.each([LoginPage, OAuthLoginPage])(
    "restores the challenge after reload from mfa=1 for %s",
    async Page => {
      mock.account = null;
      window.history.replaceState(
        null,
        "",
        "/login?mfa=1&returnTo=%2Fapi%2Foauth2%2Fauthorize%3Fclient_id%3Dcrm"
      );
      await render(React.createElement(Page));
      expect(container.querySelector("#password")).toBeNull();
      expect(mock.login).not.toHaveBeenCalled();
      await click("Back to sign in");
      expect(mock.cancel).toHaveBeenCalledOnce();
      expect(container.querySelector("#password")).toBeTruthy();
      expect(window.location.search).not.toContain("mfa=");
    }
  );
  it.each([LoginPage, OAuthLoginPage])(
    "preserves unenrolled success and rejects an external returnTo for %s",
    async Page => {
      mock.account = null;
      window.history.replaceState(
        null,
        "",
        "/login?returnTo=https%3A%2F%2Fevil.test"
      );
      await render(React.createElement(Page));
      await input("email", "user@example.test");
      await input("password", "private-password");
      await submit("password");
      expect(window.location.pathname).toBe("/");
      expect(
        container.querySelector<HTMLInputElement>("#password")?.value
      ).toBe("");
    }
  );
  it.each([LoginPage, OAuthLoginPage])(
    "retains the forgotten-password text and mutation for %s",
    async Page => {
      mock.account = null;
      await render(React.createElement(Page));
      await click("Forgot password?");
      const node = document.querySelector<HTMLInputElement>("#forgot-email")!;
      expect(node).toBeTruthy();
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )!.set!.call(node, "user@example.test");
        node.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () =>
        node
          .closest("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true })
          )
      );
      expect(mock.forgot).toHaveBeenCalledWith({
        email: "user@example.test",
        origin: window.location.origin,
      });
      expect(document.body.textContent).toContain("Links expire in 1 hour");
      expect(document.body.textContent).toContain("support@thejltgroup.co.uk");
    }
  );
});
