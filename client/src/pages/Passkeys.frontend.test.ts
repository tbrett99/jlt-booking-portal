// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  account: null as any,
  authError: null as Error | null,
  status: { available: true, canEnrol: true, credentials: [] as any[] },
  statusRead: vi.fn(),
  beginRegistration: vi.fn(),
  finishRegistration: vi.fn(),
  remove: vi.fn(),
  beginAuthentication: vi.fn(),
  finishAuthentication: vi.fn(),
  authRead: vi.fn(),
  invalidateAuth: vi.fn(),
  login: vi.fn(),
  mfaStatus: vi.fn(),
  mfaBegin: vi.fn(),
  mfaConfirm: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  toast: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Network forbidden in offline passkey DOM tests");
  }),
}));
vi.mock("sonner", () => ({ toast: { error: mock.toast } }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        passkeys: {
          status: { query: mock.statusRead },
          beginRegistration: { mutate: mock.beginRegistration },
          finishRegistration: { mutate: mock.finishRegistration },
          removeCredential: { mutate: mock.remove },
          beginAuthentication: { mutate: mock.beginAuthentication },
          finishAuthentication: { mutate: mock.finishAuthentication },
        },
        auth: {
          me: { query: mock.authRead },
          loginWithPassword: { mutate: mock.login },
        },
        mfa: {
          status: { query: mock.mfaStatus },
          beginEnrolment: { mutate: mock.mfaBegin },
          confirmEnrolment: { mutate: mock.mfaConfirm },
        },
      },
      auth: { me: { invalidate: mock.invalidateAuth } },
    }),
    auth: {
      me: {
        useQuery: () => ({
          data: mock.account,
          isLoading: false,
          error: mock.authError,
        }),
      },
      forgotPassword: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
      loginWithPassword: {
        useMutation: () => {
          throw new Error("Password must not enter MutationCache");
        },
      },
    },
    passkeys: new Proxy(
      {},
      {
        get: () => {
          throw new Error("Passkey credentials must not enter MutationCache");
        },
      }
    ),
    mfa: {
      loginChallenge: {
        useQuery: () => ({
          data: { pending: true, expiresAt: new Date(Date.now() + 300000) },
          isLoading: false,
          error: null,
        }),
      },
    },
  },
}));

import LoginPage from "./LoginPage";
import SecurityPage from "./SecurityPage";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";

const origin = "https://portal.thejltgroup.co.uk";
const admin = {
  id: 47,
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  loginMethod: "password",
};
const credential = {
  id: "OWN-CREDENTIAL",
  label: "Work laptop",
  createdAt: new Date("2026-01-01T10:00:00Z"),
  lastUsedAt: null,
  deviceType: "multiDevice",
  backedUp: true,
};
const registrationOptions = {
  challenge: "AQID",
  rp: { id: "portal.thejltgroup.co.uk", name: "JLT" },
  user: { id: "BAUG", name: "synthetic-admin", displayName: "Synthetic admin" },
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  authenticatorSelection: {
    residentKey: "required",
    userVerification: "required",
  },
  timeout: 300000,
  attestation: "none",
  excludeCredentials: [],
};
const authenticationOptions = {
  challenge: "AQID",
  rpId: "portal.thejltgroup.co.uk",
  userVerification: "required",
  timeout: 300000,
  allowCredentials: [],
};
const bytes = () => new Uint8Array([1, 2, 3]).buffer;
function nativeCredential(kind: "registration" | "authentication") {
  return {
    id: "AQID",
    rawId: bytes(),
    type: "public-key",
    authenticatorAttachment: "platform",
    getClientExtensionResults: () => ({}),
    response:
      kind === "registration"
        ? {
            attestationObject: bytes(),
            clientDataJSON: bytes(),
            getTransports: () => ["internal"],
          }
        : {
            authenticatorData: bytes(),
            clientDataJSON: bytes(),
            signature: bytes(),
            userHandle: bytes(),
          },
  };
}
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
  vi.stubGlobal("PublicKeyCredential", class {});
  Object.defineProperty(navigator, "credentials", {
    configurable: true,
    value: { create: mock.create, get: mock.get },
  });
  window.localStorage.clear();
  window.sessionStorage.clear();
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(`${origin}/login`);
  window.history.replaceState(null, "", `${origin}/login`);
  mock.account = { ...admin };
  mock.authError = null;
  mock.status = { available: true, canEnrol: true, credentials: [] };
  mock.statusRead.mockImplementation(async () => ({
    ...mock.status,
    credentials: [...mock.status.credentials],
  }));
  mock.beginRegistration.mockResolvedValue({
    options: registrationOptions,
    expiresAt: new Date(Date.now() + 300000),
  });
  mock.finishRegistration.mockResolvedValue({ success: true });
  mock.remove.mockResolvedValue({ success: true });
  mock.beginAuthentication.mockResolvedValue({
    options: authenticationOptions,
    expiresAt: new Date(Date.now() + 300000),
  });
  mock.finishAuthentication.mockResolvedValue({
    success: true,
    mustChangePassword: false,
    user: { ...admin },
  });
  mock.authRead.mockResolvedValue(null);
  mock.invalidateAuth.mockResolvedValue(undefined);
  mock.login.mockResolvedValue({ success: true });
  mock.mfaStatus.mockResolvedValue({
    configured: true,
    enabled: false,
    canEnrol: true,
    mandatory: false,
    recoveryCodesRemaining: 0,
    enabledAt: null,
  });
  mock.create.mockImplementation(async () => nativeCredential("registration"));
  mock.get.mockImplementation(async () => nativeCredential("authentication"));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(mock.network).not.toHaveBeenCalled();
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);
  for (const secret of [
    "PRIVATE-PASSWORD",
    "PRIVATE-SERVER-ERROR",
    "PRIVATE-COOKIE",
  ]) {
    expect(document.body.innerHTML).not.toContain(secret);
    expect(JSON.stringify(mock.toast.mock.calls)).not.toContain(secret);
  }
  vi.unstubAllGlobals();
});
async function render(Page: React.ComponentType, locked = false) {
  await act(async () =>
    root.render(
      React.createElement(
        PortalSessionContext.Provider,
        { value: { locked, retainedUser: null } },
        React.createElement(Page)
      )
    )
  );
}
function button(text: string) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button")
  ).find(node => node.textContent?.trim() === text);
}
async function click(text: string) {
  expect(button(text), text).toBeTruthy();
  await act(async () => button(text)!.click());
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
      .querySelector(`#${id}`)!
      .closest("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );
}
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { resolve, reject, promise };
}
async function addForm() {
  await render(SecurityPage);
  await click("Add passkey");
  await input("passkey-label", " Work laptop ");
  await input("passkey-password", "PRIVATE-PASSWORD");
}
function expectNoNative() {
  expect(mock.create).not.toHaveBeenCalled();
  expect(mock.get).not.toHaveBeenCalled();
}

describe("actual Security passkey card", () => {
  it("mounts below the unchanged MFA grid, reads nonsecret status only, and never prompts automatically", async () => {
    await render(SecurityPage);
    expect(mock.statusRead).toHaveBeenCalledOnce();
    expect(mock.mfaStatus).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Authenticator app");
    expect(button("Set up authenticator")).toBeTruthy();
    // Retain this test identity; the approved composition replaces the old grid
    // with one methods work area followed by visible recovery context.
    const methods = container.querySelector(
      'section[aria-label="Sign-in methods"]'
    );
    const recovery = container.querySelector(
      'aside[aria-label="Authenticator and account recovery guidance"]'
    );
    expect(methods).not.toBeNull();
    expect(recovery).not.toBeNull();
    expect(methods!.contains(button("Set up authenticator")!)).toBe(true);
    expect(methods!.querySelectorAll("#passkeys-heading")).toHaveLength(1);
    expect(container.querySelectorAll("#passkeys-heading")).toHaveLength(1);
    expect(methods!.textContent!.indexOf("Passkeys")).toBeGreaterThan(
      methods!.textContent!.indexOf("Authenticator app")
    );
    expect(
      methods!.compareDocumentPosition(recovery!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(recovery!.textContent).toContain("Your phone. Your protection.");
    expect(recovery!.textContent).toContain("Identity checks are required");
    expect(recovery!.textContent).toContain(
      "no self-service bypass or automatic MFA reset"
    );
    expect(recovery!.closest("details, [hidden]")).toBeNull();
    expect(container.textContent).toContain(
      "Your existing login stays available"
    );
    expectNoNative();
    expect(mock.beginRegistration).not.toHaveBeenCalled();
  });
  it.each([
    { portalStatus: "onboarding" },
    { role: "instructor" },
    { readOnly: true },
    { isActive: false },
    { portalStatus: "suspended" },
    { mustChangePassword: true },
    { loginMethod: "oauth" },
  ])(
    "does not mount or read passkeys for ineligible identity %j",
    async fields => {
      mock.account = { ...admin, ...fields };
      await render(SecurityPage);
      expect(container.querySelector("#passkeys-heading")).toBeNull();
      expect(mock.statusRead).not.toHaveBeenCalled();
      expect(button("Set up authenticator")).toBeTruthy();
      expectNoNative();
    }
  );
  it("allows the super-admin UI but never reads for a locked session", async () => {
    mock.account = { ...admin, role: "super_admin" };
    await render(SecurityPage, true);
    expect(mock.statusRead).not.toHaveBeenCalled();
    await render(SecurityPage);
    expect(container.querySelector("#passkeys-heading")).toBeTruthy();
  });
  it("requires label and fresh password, uses required UV through the real adapter, and waits for server confirmation", async () => {
    const pending = deferred();
    mock.finishRegistration.mockReturnValueOnce(pending.promise);
    await addForm();
    expectNoNative();
    await submit("passkey-password");
    expect(mock.beginRegistration).toHaveBeenCalledWith({
      label: "Work laptop",
      password: "PRIVATE-PASSWORD",
    });
    expect(
      container.querySelector<HTMLInputElement>("#passkey-password")!.value
    ).toBe("");
    expect(mock.create).toHaveBeenCalledOnce();
    const options = mock.create.mock.calls[0][0];
    expect(options.publicKey.authenticatorSelection.userVerification).toBe(
      "required"
    );
    expect(options.publicKey.challenge).toBeInstanceOf(ArrayBuffer);
    expect(options.mediation).toBeUndefined();
    expect(mock.finishRegistration).toHaveBeenCalledWith({
      response: expect.objectContaining({
        id: "AQID",
        response: expect.objectContaining({
          attestationObject: "AQID",
          clientDataJSON: "AQID",
        }),
      }),
    });
    expect(container.textContent).not.toContain("Passkey added.");
    mock.status.credentials = [credential];
    await act(async () => pending.resolve({ success: true }));
    expect(container.textContent).toContain("Passkey added.");
    expect(container.textContent).toContain("Work laptop");
    expect(container.textContent).toContain("Last used Never");
    expect(mock.statusRead).toHaveBeenCalledTimes(2);
    expect(container.querySelector("#passkey-password")).toBeNull();
  });
  it("bounds the friendly label to 80 characters and cancels without keeping the password", async () => {
    await addForm();
    expect(
      container.querySelector<HTMLInputElement>("#passkey-label")!.maxLength
    ).toBe(80);
    await click("Cancel passkey change");
    expect(container.querySelector("#passkey-password")).toBeNull();
    expectNoNative();
  });
  it.each(["NotAllowedError", "AbortError"])(
    "handles native %s without revealing errors or changing MFA",
    async name => {
      mock.create.mockRejectedValueOnce(
        new DOMException("PRIVATE-SERVER-ERROR", name)
      );
      await addForm();
      await submit("passkey-password");
      expect(container.textContent).toContain("cancelled or not approved");
      expect(mock.finishRegistration).not.toHaveBeenCalled();
      expect(mock.mfaStatus).toHaveBeenCalledOnce();
      expect(button("Set up authenticator")).toBeTruthy();
    }
  );
  it("blocks duplicate registration submissions while a native prompt is pending, and explicit cancel aborts it", async () => {
    const native = deferred();
    mock.create.mockReturnValueOnce(native.promise);
    await addForm();
    await act(async () => {
      const form = container
        .querySelector("#passkey-password")!
        .closest("form")!;
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(mock.beginRegistration).toHaveBeenCalledOnce();
    expect(mock.create).toHaveBeenCalledOnce();
    const signal = mock.create.mock.calls[0][0].signal;
    await click("Cancel passkey change");
    expect(signal.aborted).toBe(true);
    await act(async () => native.resolve(nativeCredential("registration")));
    expect(mock.finishRegistration).not.toHaveBeenCalled();
    expect(container.querySelector("#passkey-password")).toBeNull();
  });
  it.each(["account", "lock", "route", "logout", "unmount"])(
    "invalidates and aborts native setup on %s change",
    async change => {
      const native = deferred();
      mock.create.mockReturnValueOnce(native.promise);
      await addForm();
      await submit("passkey-password");
      const signal = mock.create.mock.calls[0][0].signal;
      if (change === "account") {
        mock.account = { ...admin, id: 48 };
        await render(SecurityPage);
      }
      if (change === "lock") await render(SecurityPage, true);
      if (change === "route")
        await act(async () =>
          window.history.pushState(null, "", "/settings?tab=other")
        );
      if (change === "logout") {
        mock.account = null;
        await render(SecurityPage);
      }
      if (change === "unmount")
        await act(async () =>
          root.render(React.createElement("div", null, "Other page"))
        );
      expect(signal.aborted).toBe(true);
      await act(async () => native.resolve(nativeCredential("registration")));
      expect(mock.finishRegistration).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain("Passkey added.");
      expect(container.querySelector("#passkey-password")).toBeNull();
    }
  );
  it("ignores a late registration challenge after account change before native starts", async () => {
    const begin = deferred();
    mock.beginRegistration.mockReturnValueOnce(begin.promise);
    await addForm();
    await submit("passkey-password");
    mock.account = { ...admin, id: 48 };
    await render(SecurityPage);
    await act(async () =>
      begin.resolve({
        options: registrationOptions,
        expiresAt: new Date(Date.now() + 300000),
      })
    );
    expectNoNative();
  });
  it("requires a fresh status read after uncertain finish and never automatically repeats a native ceremony", async () => {
    mock.finishRegistration.mockRejectedValueOnce(
      new Error("PRIVATE-SERVER-ERROR")
    );
    await addForm();
    mock.statusRead.mockRejectedValueOnce(new Error("offline"));
    await submit("passkey-password");
    expect(container.textContent).toContain("outcome is unknown");
    expect(button("Add passkey")).toBeUndefined();
    expect(mock.create).toHaveBeenCalledOnce();
    expect(mock.finishRegistration).toHaveBeenCalledOnce();
    mock.status.credentials = [credential];
    await click("Retry passkey status");
    expect(container.textContent).toContain("Work laptop");
    expect(container.textContent).not.toContain("Passkey added.");
    expect(mock.create).toHaveBeenCalledOnce();
  });
  it("rejects an invalid native transport through shared validation before sending any registration response", async () => {
    const native = nativeCredential("registration");
    (native.response as { getTransports: () => string[] }).getTransports =
      () => ["invalid-private-transport"];
    mock.create.mockResolvedValueOnce(native);
    await addForm();
    await submit("passkey-password");
    expect(mock.finishRegistration).not.toHaveBeenCalled();
    expect(mock.statusRead).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("request was not confirmed");
    expect(container.textContent).not.toContain("invalid-private-transport");
    expect(container.textContent).not.toContain("Passkey added.");
    expect(container.querySelector("#passkey-password")).toBeNull();
    expect(mock.create).toHaveBeenCalledOnce();
  });
  it("removes only the explicitly selected own Portal registration with password and confirmation", async () => {
    mock.status.credentials = [
      credential,
      { ...credential, id: "SECOND", label: "Backup phone" },
    ];
    await render(SecurityPage);
    const remove = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove Work laptop"]'
    )!;
    await act(async () => remove.click());
    expect(container.textContent).toContain("not the key saved on your device");
    expect(container.textContent).toContain(
      "Other sessions will be signed out"
    );
    await input("passkey-password", "PRIVATE-PASSWORD");
    expect(button("Confirm removal")!.disabled).toBe(true);
    await submit("passkey-password");
    expect(mock.remove).not.toHaveBeenCalled();
    await act(async () =>
      container
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!
        .click()
    );
    mock.status.credentials = [
      { ...credential, id: "SECOND", label: "Backup phone" },
    ];
    await submit("passkey-password");
    expect(mock.remove).toHaveBeenCalledWith({
      credentialId: "OWN-CREDENTIAL",
      password: "PRIVATE-PASSWORD",
    });
    expect(mock.invalidateAuth).toHaveBeenCalledOnce();
    expect(container.textContent).toContain(
      "Portal passkey registration removed"
    );
    expect(container.textContent).toContain("Backup phone");
    expectNoNative();
  });
  it("fails soft when new storage is unavailable without touching the authenticator", async () => {
    mock.status.available = false;
    mock.status.canEnrol = false;
    await render(SecurityPage);
    expect(container.textContent).toContain(
      "Passkeys are temporarily unavailable"
    );
    expect(button("Add passkey")).toBeUndefined();
    expect(button("Set up authenticator")).toBeTruthy();
    expectNoNative();
  });
  it("unmounts credential UI when auth.me fails even if its cache retained an admin", async () => {
    await addForm();
    mock.authError = new Error("offline");
    await render(SecurityPage);
    expect(container.querySelector("#passkeys-heading")).toBeNull();
    expect(container.querySelector("#passkey-password")).toBeNull();
  });
});

describe("active agent optional passkey setup order", () => {
  beforeEach(() => {
    mock.account = { ...admin, role: "agent" };
  });
  it("preserves one-time QR/recovery-code lifecycle and offers passkeys only after saved-code acknowledgement", async () => {
    mock.mfaBegin.mockResolvedValue({ enrolmentId: "agent-setup", secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/JLT?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", expiresAt: new Date(Date.now() + 300000) });
    mock.mfaConfirm.mockResolvedValue({ recoveryCodes: ["ONCE-AGENT-RECOVERY"] });
    await render(SecurityPage);
    await click("Set up authenticator");
    await input("security-password", "PRIVATE-PASSWORD");
    await submit("security-password");
    expect(container.querySelector("#security-confirm-code")).toBeTruthy();
    expect(button("Add passkey")).toBeUndefined();
    mock.mfaStatus.mockResolvedValue({ configured: true, enabled: true, canEnrol: true, mandatory: false, recoveryCodesRemaining: 1, enabledAt: new Date() });
    await input("security-confirm-code", "123456");
    await submit("security-confirm-code");
    expect(container.querySelector('img[alt="Authenticator setup QR code"]')).toBeNull();
    expect(container.textContent).toContain("ONCE-AGENT-RECOVERY");
    expect(button("Add passkey")).toBeUndefined();
    expect(button("Done — hide codes")!.disabled).toBe(true);
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await click("Done — hide codes");
    expect(container.textContent).not.toContain("ONCE-AGENT-RECOVERY");
    expect(button("Add passkey")).toBeTruthy();
    expect(mock.statusRead).toHaveBeenCalledTimes(2);
    expectNoNative();
  });
  it("reads agent passkeys without automatic setup, but offers add only after Authenticator is enabled", async () => {
    await render(SecurityPage);
    expect(mock.statusRead).toHaveBeenCalledOnce();
    expect(container.textContent).toContain(
      "Setup order: enable your Authenticator app"
    );
    expect(container.textContent).not.toContain("Optional pilot");
    expect(container.textContent).not.toContain("admin staff only");
    expect(button("Add passkey")).toBeUndefined();
    expect(button("Set up authenticator")).toBeTruthy();
    expectNoNative();
    mock.mfaStatus.mockResolvedValue({
      configured: true,
      enabled: true,
      canEnrol: true,
      mandatory: false,
      recoveryCodesRemaining: 8,
      enabledAt: new Date(),
    });
    await click("Refresh security status");
    expect(button("Add passkey")).toBeTruthy();
    await click("Add passkey");
    await input("passkey-label", "Agent laptop");
    await input("passkey-password", "PRIVATE-PASSWORD");
    await submit("passkey-password");
    expect(
      mock.create.mock.calls[0][0].publicKey.authenticatorSelection
        .userVerification
    ).toBe("required");
    expect(mock.finishRegistration).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Passkey added.");
    expect(button("Generate new recovery codes")).toBeTruthy();
  });
  it("keeps saved agent credentials removable when new enrolment is unavailable", async () => {
    mock.status.canEnrol = false;
    mock.status.credentials = [credential];
    await render(SecurityPage);
    expect(container.textContent).toContain("Work laptop");
    expect(button("Add passkey")).toBeUndefined();
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Remove Work laptop"]'
        )!
        .click()
    );
    expect(container.querySelector("#passkey-password")).toBeTruthy();
    expectNoNative();
  });
  it("does not offer new setup when Authenticator status is unavailable", async () => {
    mock.mfaStatus.mockRejectedValue(new Error("Offline"));
    await render(SecurityPage);
    expect(button("Add passkey")).toBeUndefined();
    expect(button("Retry security status")).toBeTruthy();
    expectNoNative();
  });
  it.each([
    { merged: true },
    { impersonatedBy: 99 },
    { readOnly: true },
    { isActive: false },
  ])(
    "never mounts credential management for restricted agent %j",
    async fields => {
      mock.account = { ...mock.account, ...fields };
      await render(SecurityPage);
      expect(mock.statusRead).not.toHaveBeenCalled();
      expectNoNative();
    }
  );
});

describe("actual Login passkey control", () => {
  it("does not probe status, inspect email, or prompt on mount; explicit click signs in without email/password", async () => {
    window.history.replaceState(
      null,
      "",
      `${origin}/login?returnTo=%2Fmy-calls%3Fbook%3D1`
    );
    await render(LoginPage);
    expect(mock.statusRead).not.toHaveBeenCalled();
    expect(mock.beginAuthentication).not.toHaveBeenCalled();
    expectNoNative();
    await click("Staff: sign in with a passkey");
    expect(mock.beginAuthentication.mock.calls[0]).toEqual([]);
    expect(mock.get).toHaveBeenCalledOnce();
    expect(mock.get.mock.calls[0][0].publicKey.userVerification).toBe(
      "required"
    );
    expect(mock.get.mock.calls[0][0].mediation).toBeUndefined();
    expect(mock.finishAuthentication).toHaveBeenCalledWith({
      response: expect.objectContaining({
        response: expect.objectContaining({
          signature: "AQID",
          authenticatorData: "AQID",
        }),
      }),
    });
    expect(mock.login).not.toHaveBeenCalled();
    expect(window.location.pathname + window.location.search).toBe(
      "/my-calls?book=1"
    );
  });
  it.each([
    "https://evil.test",
    "//evil.test",
    "/%252fevil.test",
    "/\\evil.test",
  ])(
    "rejects unsafe returnTo %s after passkey confirmation",
    async returnTo => {
      window.history.replaceState(
        null,
        "",
        `${origin}/login?returnTo=${encodeURIComponent(returnTo)}`
      );
      await render(LoginPage);
      await click("Staff: sign in with a passkey");
      expect(window.location.pathname).toBe("/");
    }
  );
  it("preserves the signed-out own-call calendar link", async () => {
    window.history.replaceState(null, "", `${origin}/my-calls?hostId=9&book=1`);
    await render(LoginPage);
    await click("Staff: sign in with a passkey");
    expect(window.location.pathname + window.location.search).toBe(
      "/my-calls?hostId=9&book=1"
    );
  });
  it.each(["NotAllowedError", "AbortError"])(
    "handles native %s neutrally with no password fallback dispatch",
    async name => {
      mock.get.mockRejectedValueOnce(
        new DOMException("PRIVATE-SERVER-ERROR", name)
      );
      await render(LoginPage);
      await input("password", "PRIVATE-PASSWORD");
      await click("Staff: sign in with a passkey");
      expect(
        container.querySelector<HTMLInputElement>("#password")!.value
      ).toBe("");
      expect(container.textContent).toContain("cancelled or not approved");
      expect(container.textContent).toContain(
        "Use your password and authenticator"
      );
      expect(mock.login).not.toHaveBeenCalled();
      expect(mock.finishAuthentication).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe("/login");
    }
  );
  it("keeps unknown/unenrolled/begin failures neutral and never exposes server details", async () => {
    mock.beginAuthentication.mockRejectedValueOnce(
      new Error("PRIVATE-SERVER-ERROR")
    );
    await render(LoginPage);
    await click("Staff: sign in with a passkey");
    expect(container.textContent).toContain(
      "Use your password and authenticator"
    );
    expectNoNative();
    expect(mock.login).not.toHaveBeenCalled();
  });
  it.each([LoginPage, SecurityPage])(
    "keeps existing login/MFA usable with unsupported WebAuthn for %s",
    async Page => {
      vi.stubGlobal("PublicKeyCredential", undefined);
      await render(Page);
      expect(container.textContent).toContain(
        "This browser does not support passkeys"
      );
      if (Page === LoginPage)
        expect(button("Staff: sign in with a passkey")!.disabled).toBe(true);
      else expect(button("Add passkey")!.disabled).toBe(true);
      expectNoNative();
    }
  );
  it.each([LoginPage, SecurityPage])(
    "does not allow Preview to register/sign in real credentials for %s",
    async Page => {
      (
        window as unknown as { happyDOM: { setURL(url: string): void } }
      ).happyDOM.setURL("https://preview.example.test/login");
      await render(Page);
      expect(container.textContent).toContain("not in Preview");
      expectNoNative();
      expect(mock.beginAuthentication).not.toHaveBeenCalled();
      expect(mock.beginRegistration).not.toHaveBeenCalled();
    }
  );
  it("clears passwords on lock and restores the ordinary password path on locked-to-normal login transition", async () => {
    await render(LoginPage);
    await input("email", "admin@example.test");
    await input("password", "PRIVATE-PASSWORD");
    await render(LoginPage, true);
    expect(container.querySelector<HTMLInputElement>("#password")!.value).toBe(
      ""
    );
    await input("password", "blocked-password");
    await submit("password");
    expect(mock.login).not.toHaveBeenCalled();
    await render(LoginPage, false);
    expect(container.querySelector<HTMLInputElement>("#password")!.value).toBe(
      ""
    );
    await input("password", "fresh-unlocked-password");
    await submit("password");
    expect(mock.login).toHaveBeenCalledWith({
      email: "admin@example.test",
      password: "fresh-unlocked-password",
    });
    expect(window.location.pathname).toBe("/");
    expectNoNative();
  });
  it("shares the existing synchronous lock with password submit and duplicate passkey clicks", async () => {
    const native = deferred();
    mock.get.mockReturnValueOnce(native.promise);
    await render(LoginPage);
    await input("email", "admin@example.test");
    await input("password", "PRIVATE-PASSWORD");
    const passkey = button("Staff: sign in with a passkey")!;
    const form = container.querySelector("form")!;
    await act(async () => {
      passkey.click();
      passkey.click();
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(mock.beginAuthentication).toHaveBeenCalledOnce();
    expect(mock.get).toHaveBeenCalledOnce();
    expect(mock.login).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLInputElement>("#password")!.value).toBe(
      ""
    );
    await act(async () =>
      native.reject(new DOMException("cancel", "NotAllowedError"))
    );
  });
  it("does not start passkeys while an existing password request is pending", async () => {
    const login = deferred();
    mock.login.mockReturnValueOnce(login.promise);
    await render(LoginPage);
    await input("email", "admin@example.test");
    await input("password", "PRIVATE-PASSWORD");
    await submit("password");
    await click("Staff: sign in with a passkey");
    expect(mock.beginAuthentication).not.toHaveBeenCalled();
    await act(async () => login.resolve({ success: false }));
  });
  it.each(["lock", "route", "unmount"])(
    "aborts native authentication and ignores late responses on %s",
    async change => {
      const native = deferred();
      mock.get.mockReturnValueOnce(native.promise);
      await render(LoginPage);
      await click("Staff: sign in with a passkey");
      const signal = mock.get.mock.calls[0][0].signal;
      if (change === "lock") await render(LoginPage, true);
      if (change === "route")
        await act(async () => window.history.pushState(null, "", "/other"));
      if (change === "unmount")
        await act(async () =>
          root.render(React.createElement("div", null, "Other page"))
        );
      expect(signal.aborted).toBe(true);
      const path = window.location.pathname;
      await act(async () => native.resolve(nativeCredential("authentication")));
      expect(mock.finishAuthentication).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe(path);
    }
  );
  it("ignores late successful finish after unmount", async () => {
    const finish = deferred();
    mock.finishAuthentication.mockReturnValueOnce(finish.promise);
    await render(LoginPage);
    await click("Staff: sign in with a passkey");
    await act(async () =>
      root.render(React.createElement("div", null, "Other page"))
    );
    await act(async () =>
      finish.resolve({ success: true, mustChangePassword: false, user: admin })
    );
    expect(window.location.pathname).toBe("/login");
  });
  it("requires a successful fresh sign-in status read after uncertain finish without native retry or redirect", async () => {
    mock.finishAuthentication.mockRejectedValueOnce(
      new Error("PRIVATE-SERVER-ERROR")
    );
    await render(LoginPage);
    await click("Staff: sign in with a passkey");
    expect(container.textContent).toContain("Sign-in was not confirmed");
    expect(button("Staff: sign in with a passkey")!.disabled).toBe(true);
    expect(button("Sign In")!.disabled).toBe(true);
    mock.authRead.mockRejectedValueOnce(new Error("offline"));
    await click("Check sign-in status");
    expect(button("Staff: sign in with a passkey")!.disabled).toBe(true);
    await click("Check sign-in status");
    expect(mock.authRead).toHaveBeenCalledTimes(2);
    expect(button("Staff: sign in with a passkey")!.disabled).toBe(false);
    expect(mock.get).toHaveBeenCalledOnce();
    expect(mock.finishAuthentication).toHaveBeenCalledOnce();
    expect(window.location.pathname).toBe("/login");
  });
  it("does not redirect on an unconfirmed reply, even if a later status read finds a session", async () => {
    mock.finishAuthentication.mockResolvedValueOnce({ success: false });
    mock.authRead.mockResolvedValueOnce(admin);
    await render(LoginPage);
    await click("Staff: sign in with a passkey");
    await click("Check sign-in status");
    expect(window.location.pathname).toBe("/login");
    expect(container.querySelector('a[href="/"]')?.textContent).toBe(
      "Continue to Portal"
    );
    expect(button("Staff: sign in with a passkey")!.disabled).toBe(true);
  });
  it("handles an absent native user handle through shared validation without sending an invalid response or retrying", async () => {
    const native = nativeCredential("authentication");
    delete (native.response as { userHandle?: ArrayBuffer }).userHandle;
    mock.get.mockResolvedValueOnce(native);
    await render(LoginPage);
    await click("Staff: sign in with a passkey");
    expect(mock.finishAuthentication).not.toHaveBeenCalled();
    expect(mock.get).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Sign-in was not confirmed");
    expect(window.location.pathname).toBe("/login");
    await click("Check sign-in status");
    expect(container.textContent).toContain(
      "Use your password and authenticator"
    );
    expect(mock.get).toHaveBeenCalledOnce();
    expect(mock.login).not.toHaveBeenCalled();
  });
  it("keeps the old MFA challenge with no passkey control after password sign-in", async () => {
    mock.login.mockResolvedValueOnce({ success: false, mfaRequired: true });
    await render(LoginPage);
    await input("email", "admin@example.test");
    await input("password", "PRIVATE-PASSWORD");
    await submit("password");
    expect(container.textContent).toContain("Verify your sign-in");
    expect(container.querySelector("#password")).toBeNull();
    expect(button("Staff: sign in with a passkey")).toBeUndefined();
    expectNoNative();
  });
});
