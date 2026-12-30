// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { observable } from "@trpc/server/observable";
import { TRPCClientError } from "@trpc/client";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trpc } from "@/lib/trpc";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import LoginEmailPanel from "./LoginEmailPanel";
import AgentSecurityTab, { type AgentSecurityTarget } from "./AgentSecurityTab";
import type { MfaSupportActor } from "./MfaSupportPanel";
import type { AgentLoginEmailChangeInput } from "@shared/agent-login-email";

// Actual components, Wouter, React Query and tRPC client. Only the external link
// is synthetic; HTTP, fetch, XHR and sockets are forbidden in every test.
const admin: MfaSupportActor = {
  id: 901,
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  readOnly: false,
};
const target: AgentSecurityTarget = {
  id: 72,
  name: "Synthetic Agent",
  email: "stale-crm@example.test",
  role: "agent",
  isActive: true,
  portalStatus: "active",
};
const OLD_EMAIL = "Saved.Agent@example.test";
const NEW_EMAIL = "new.agent@example.test";
const REASON = "Identity verified through approved support checks";
const READ = "mfaSupport.loginEmailStatus";
const CHANGE = "mfaSupport.changeLoginEmail";
type Call = { path: string; type: string; input: any };
let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let calls: Call[];
let unexpected: string[];
let savedEmail: string;
let currentActor: MfaSupportActor;
let currentTarget: AgentSecurityTarget;
let read: ReturnType<typeof vi.fn>;
let change: ReturnType<typeof vi.fn>;
let network: ReturnType<typeof vi.fn>;
let changed: ReturnType<typeof vi.fn>;
let observed: ReturnType<typeof vi.fn>;
const writes = () => calls.filter(call => call.type === "mutation");
const reads = () => calls.filter(call => call.path === READ);
const status = (overrides = {}) => ({
  actorId: currentActor.id,
  targetId: currentTarget.id,
  name: "Synthetic Agent",
  email: savedEmail,
  ...overrides,
});
const result = (input: AgentLoginEmailChangeInput, overrides = {}) => ({
  ...status(),
  email: input.newEmail,
  previousEmail: input.expectedEmail,
  requestId: input.requestId,
  changedAt: "2026-12-30T15:00:00.000Z",
  ...overrides,
});
function deferred<T = any>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function button(text: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    node => node.textContent?.trim() === text
  );
}
async function click(text: string) {
  expect(button(text), `${text}: ${container.textContent}`).toBeTruthy();
  await act(async () => button(text)!.click());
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
async function check() {
  await act(async () =>
    container
      .querySelector<HTMLInputElement>("#agent-login-email-confirm")!
      .click()
  );
}
async function submit(times = 1) {
  await act(async () => {
    const form = container.querySelector(
      'form[aria-label="Change login email"]'
    )!;
    for (let index = 0; index < times; index++)
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
  });
}
async function mount(
  options: {
    security?: boolean;
    actor?: MfaSupportActor | null;
    target?: AgentSecurityTarget;
    locked?: boolean;
    retainedUser?: any;
    empty?: boolean;
    callback?: (email: string) => void;
  } = {}
) {
  if (options.actor !== undefined && options.actor !== null)
    currentActor = options.actor;
  if (options.target) currentTarget = options.target;
  const element = options.empty
    ? React.createElement("div")
    : options.security
      ? React.createElement(AgentSecurityTab, {
          actor: options.actor === null ? null : currentActor,
          target: currentTarget,
          onClose: vi.fn(),
          onLoginEmailChanged: options.callback ?? changed,
        })
      : React.createElement(LoginEmailPanel, {
          actor: options.actor === null ? null : currentActor,
          target: currentTarget,
          onCurrentEmail: observed,
          onLoginEmailChanged: options.callback ?? changed,
        });
  await act(async () =>
    root.render(
      React.createElement(
        trpc.Provider,
        { client, queryClient } as any,
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            PortalSessionContext.Provider,
            {
              value: {
                locked: options.locked ?? false,
                retainedUser: options.retainedUser ?? null,
              },
            },
            element
          )
        )
      )
    )
  );
}
async function form(options: Parameters<typeof mount>[0] = {}) {
  await mount(options);
  await click("Change login email");
  await input("agent-login-new-email", "  NEW.Agent@Example.test  ");
  await input("agent-login-email-reason", `  ${REASON}  `);
  await check();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  network = vi.fn(() => {
    throw new Error("Network forbidden");
  });
  vi.stubGlobal("fetch", network);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(network);
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        network();
      }
    }
  );
  vi.spyOn(http, "request").mockImplementation(network);
  vi.spyOn(http, "get").mockImplementation(network);
  vi.spyOn(https, "request").mockImplementation(network);
  vi.spyOn(https, "get").mockImplementation(network);
  vi.spyOn(net, "connect").mockImplementation(network);
  vi.spyOn(net, "createConnection").mockImplementation(network);
  vi.spyOn(net.Socket.prototype, "connect").mockImplementation(network);
  (window as any).happyDOM.setURL("https://portal.example.test/crm/agents");
  window.history.replaceState(null, "", "/crm/agents");
  document.cookie =
    "is_impersonating=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  window.localStorage.clear();
  window.sessionStorage.clear();
  currentActor = { ...admin };
  currentTarget = { ...target };
  savedEmail = OLD_EMAIL;
  calls = [];
  unexpected = [];
  changed = vi.fn();
  observed = vi.fn();
  read = vi.fn(async () => status());
  change = vi.fn(async (input: AgentLoginEmailChangeInput) => {
    savedEmail = input.newEmail;
    return result(input);
  });
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  client = trpc.createClient({
    links: [
      () =>
        ({ op }) =>
          observable(observer => {
            calls.push({ path: op.path, type: op.type, input: op.input });
            let response: unknown;
            try {
              if (op.path === READ && op.type === "query")
                response = read(op.input);
              else if (op.path === CHANGE && op.type === "mutation")
                response = change(op.input);
              else if (op.path === "mfaSupport.status" && op.type === "query")
                response = {
                  target: {
                    id: currentTarget.id,
                    name: currentTarget.name,
                    role: currentTarget.role,
                    email: savedEmail,
                  },
                  enabled: true,
                  version: 9,
                  recoveryRequired: false,
                  canReset: true,
                  history: [],
                };
              else if (
                op.path === "mfaSupport.sendPasswordReset" &&
                op.type === "mutation"
              )
                response = {
                  success: true,
                  notificationStatus: "accepted",
                };
              else {
                unexpected.push(`${op.type}:${op.path}`);
                throw new Error("Unexpected synthetic transport path");
              }
              Promise.resolve(response).then(
                value => {
                  observer.next({ result: { data: value } });
                  observer.complete();
                },
                error => observer.error(new TRPCClientError(error.message))
              );
            } catch (error) {
              observer.error(new TRPCClientError((error as Error).message));
            }
            return () => {};
          }),
    ],
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  try {
    expect(network).not.toHaveBeenCalled();
    expect(unexpected).toEqual([]);
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
    expect(queryClient.getMutationCache().getAll()).toEqual([]);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  } finally {
    queryClient.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe("real private login-email control", () => {
  it("opens explicitly, reads only the selected account and confirms exact fresh old/new identity", async () => {
    await mount();
    expect(reads()).toEqual([]);
    expect(container.querySelector("form")).toBeNull();
    expect(container.textContent).toContain("No emails are sent");
    await click("Change login email");
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith({ targetId: 72 });
    expect(container.textContent).toContain(OLD_EMAIL);
    expect(container.textContent).not.toContain(target.email);
    await input("agent-login-new-email", " NEW.Agent@Example.test ");
    const label = container.querySelector(
      'label[for="agent-login-email-confirm"]'
    )!;
    expect(label.textContent).toContain("Synthetic Agent (account #72)");
    expect(label.textContent).toContain(OLD_EMAIL);
    expect(label.textContent).toContain(NEW_EMAIL);
    expect(writes()).toEqual([]);
  });
  it("distinguishes pending read from failed read and permits explicit read retry only", async () => {
    const pending = deferred();
    read.mockReturnValueOnce(pending.promise);
    await mount();
    await click("Change login email");
    expect(container.textContent).toContain("Checking current login email");
    expect(container.querySelector("form")).toBeNull();
    await act(async () => pending.reject(new Error("PRIVATE-SERVER-ERROR")));
    expect(container.textContent).toContain("could not be verified");
    expect(container.textContent).not.toContain("PRIVATE-SERVER-ERROR");
    expect(read).toHaveBeenCalledOnce();
    await click("Retry current email check");
    expect(read).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain(OLD_EMAIL);
    expect(writes()).toEqual([]);
  });
  it.each([
    { actorId: 999 },
    { targetId: 999 },
    { email: "invalid" },
    { privateFactor: "DO-NOT-RENDER" },
    { actorId: "901" },
  ])("fails closed on unbound or malformed status %j", async fields => {
    read.mockResolvedValueOnce(status(fields));
    await mount();
    await click("Change login email");
    expect(container.textContent).toContain("could not be verified");
    expect(container.textContent).not.toContain(OLD_EMAIL);
    expect(container.textContent).not.toContain("DO-NOT-RENDER");
    expect(container.querySelector("form")).toBeNull();
  });
  it.each([
    { role: "agent" },
    { role: "bot" },
    { readOnly: true },
    { isActive: false },
    { portalStatus: "paused" },
    { mustChangePassword: true },
    { id: 72 },
  ])("does not read for ineligible actor %j", async fields => {
    await mount({ actor: { ...admin, ...fields } });
    expect(container.textContent).toBe("");
    expect(calls).toEqual([]);
  });
  it.each([
    { role: "admin" },
    { isActive: false },
    { isActive: undefined },
    { portalStatus: "cancelled" },
    { id: -1 },
  ])("does not read for ineligible target %j", async fields => {
    await mount({ target: { ...target, ...fields } });
    expect(container.textContent).toBe("");
    expect(calls).toEqual([]);
  });
  it.each(["absent", "lock", "impersonation"])(
    "blocks %s session",
    async kind => {
      if (kind === "impersonation")
        document.cookie = "is_impersonating=1; path=/";
      await mount({
        actor: kind === "absent" ? null : admin,
        locked: kind === "lock",
      });
      expect(container.textContent).toBe("");
      expect(calls).toEqual([]);
    }
  );
  it("requires an explicit checkbox before sending and closes without writing", async () => {
    await mount();
    await click("Change login email");
    await input("agent-login-new-email", NEW_EMAIL);
    await input("agent-login-email-reason", REASON);
    await submit();
    expect(writes()).toEqual([]);
    await click("Cancel email change");
    expect(container.querySelector("form")).toBeNull();
    expect(writes()).toEqual([]);
  });
  it("rereads the current address on every explicit reopening instead of reusing a stale snapshot", async () => {
    await form();
    await click("Cancel email change");
    savedEmail = "externally-changed@example.test";
    await click("Change login email");
    expect(read).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain(savedEmail);
    expect(container.textContent).not.toContain(OLD_EMAIL);
    expect(
      container.querySelector<HTMLInputElement>("#agent-login-new-email")!.value
    ).toBe("");
    expect(writes()).toEqual([]);
  });
  it("keeps verified success distinct from a failed follow-up status read without repeating the write", async () => {
    await form();
    read.mockRejectedValueOnce(new Error("Synthetic follow-up unavailable"));
    await submit();
    expect(changed).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Login email changed");
    expect(container.textContent).toContain("could not be verified");
    expect(container.textContent).not.toContain("outcome is unknown");
    expect(container.querySelector("form")).toBeNull();
    expect(change).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(2);
    await click("Retry current email check");
    expect(change).toHaveBeenCalledOnce();
    expect(container.textContent).toContain(NEW_EMAIL);
  });
  it.each([
    ["invalid", REASON],
    [OLD_EMAIL.toLowerCase(), REASON],
    [NEW_EMAIL, "too short"],
    [NEW_EMAIL, "x".repeat(501)],
    [NEW_EMAIL, "bad\u0000reason text"],
    [NEW_EMAIL, "bad\u007freason text"],
  ])(
    "rejects invalid new email/reason without mutation (%s)",
    async (email, reason) => {
      await mount();
      await click("Change login email");
      await input("agent-login-new-email", email);
      await input("agent-login-email-reason", reason);
      await check();
      await submit();
      expect(writes()).toEqual([]);
    }
  );
  it.each(["email", "reason"])(
    "changing %s clears the exact-payload confirmation",
    async kind => {
      await form();
      await input(
        kind === "email" ? "agent-login-new-email" : "agent-login-email-reason",
        kind === "email"
          ? "different@example.test"
          : "Different verified administrative reason"
      );
      expect(
        container.querySelector<HTMLInputElement>("#agent-login-email-confirm")!
          .checked
      ).toBe(false);
      await submit();
      expect(writes()).toEqual([]);
    }
  );
  it("sends one strict normalized payload and one UUID even on duplicate submission", async () => {
    const pending = deferred();
    change.mockReturnValueOnce(pending.promise);
    const uuid = vi.spyOn(crypto, "randomUUID");
    await form();
    await submit(2);
    expect(change).toHaveBeenCalledOnce();
    expect(uuid).toHaveBeenCalledOnce();
    const payload = writes()[0]!.input;
    expect(payload).toEqual({
      targetId: 72,
      expectedEmail: OLD_EMAIL,
      newEmail: NEW_EMAIL,
      reason: REASON,
      identityConfirmed: true,
      requestId: expect.stringMatching(
        /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/
      ),
    });
    expect(container.querySelector("form")).toBeNull();
    expect(container.textContent).toContain("Saving login email");
    expect(changed).not.toHaveBeenCalled();
    savedEmail = NEW_EMAIL;
    await act(async () => pending.resolve(result(payload)));
    expect(changed).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledWith(NEW_EMAIL);
    expect(read).toHaveBeenCalledTimes(2);
    expect(writes().map(call => call.path)).toEqual([CHANGE]);
  });
  it("unknown save blocks repeat until explicit successful status refresh and never claims saved", async () => {
    change.mockRejectedValueOnce(new Error("PRIVATE-SERVER-ERROR"));
    await form();
    await submit();
    expect(container.textContent).toContain("outcome is unknown");
    expect(container.textContent).not.toContain("Login email changed");
    expect(container.textContent).not.toContain("PRIVATE-SERVER-ERROR");
    expect(button("Change login email")).toBeUndefined();
    expect(read).toHaveBeenCalledOnce();
    expect(change).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
    read.mockRejectedValueOnce(new Error("Synthetic offline"));
    await click("Refresh current email");
    expect(container.querySelector("form")).toBeNull();
    expect(button("Change login email")).toBeUndefined();
    savedEmail = NEW_EMAIL; // May have committed despite a lost response.
    await click("Refresh current email");
    expect(container.textContent).toContain(NEW_EMAIL);
    expect(container.textContent).toContain(
      "earlier change outcome was not confirmed"
    );
    expect(container.textContent).not.toContain("Login email changed");
    expect(change).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
    await click("Change login email");
    await input("agent-login-new-email", "third@example.test");
    await input("agent-login-email-reason", REASON);
    await check();
    await submit();
    expect(change).toHaveBeenCalledTimes(2);
    expect(writes()[1]!.input.expectedEmail).toBe(NEW_EMAIL);
    expect(writes()[1]!.input.requestId).not.toBe(writes()[0]!.input.requestId);
  });
  it.each([
    { actorId: 999 },
    { targetId: 999 },
    { requestId: "00000000-0000-4000-8000-000000000001" },
    { previousEmail: OLD_EMAIL.toLowerCase() },
    { email: "different@example.test" },
    { changedAt: "not-a-date" },
    { extra: "PRIVATE-SERVER-ERROR" },
  ])("treats unbound or malformed write result as unknown %j", async fields => {
    change.mockImplementationOnce(async (input: AgentLoginEmailChangeInput) =>
      result(input, fields)
    );
    await form();
    await submit();
    expect(container.textContent).toContain("outcome is unknown");
    expect(container.textContent).not.toContain("Login email changed");
    expect(changed).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledOnce();
    expect(change).toHaveBeenCalledOnce();
  });
  it.each([
    "actor",
    "target",
    "role",
    "readOnly",
    "lock",
    "route",
    "search",
    "session",
    "impersonation",
    "unmount",
  ])(
    "destroys draft ownership and ignores a late status read after %s",
    async kind => {
      const pending = deferred();
      read.mockReturnValueOnce(pending.promise);
      await mount();
      await click("Change login email");
      await transition(kind);
      await act(async () =>
        pending.resolve(
          status({
            name: "OLD PRIVATE OWNER",
            email: "private-owner@example.test",
          })
        )
      );
      expect(container.textContent).not.toContain("private-owner@example.test");
      expect(container.textContent).not.toContain("OLD PRIVATE OWNER");
      expect(container.querySelector("form")).toBeNull();
      expect(observed).not.toHaveBeenCalled();
    }
  );
  it.each([
    "actor",
    "target",
    "role",
    "readOnly",
    "lock",
    "route",
    "search",
    "session",
    "impersonation",
    "unmount",
  ])(
    "ignores a late mutation and callback after %s ownership changes",
    async kind => {
      const pending = deferred();
      change.mockReturnValueOnce(pending.promise);
      await form();
      await submit();
      const response = result(writes()[0]!.input);
      await transition(kind);
      await act(async () => pending.resolve(response));
      expect(changed).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain("Login email changed");
      expect(container.querySelector("form")).toBeNull();
      expect(change).toHaveBeenCalledOnce();
    }
  );
  it("destroys existing drafts rather than restoring them when a lock is released", async () => {
    await form();
    await mount({ locked: true });
    await mount();
    expect(container.querySelector("form")).toBeNull();
    await click("Change login email");
    expect(
      container.querySelector<HTMLInputElement>("#agent-login-new-email")!.value
    ).toBe("");
    expect(
      container.querySelector<HTMLInputElement>("#agent-login-email-reason")!
        .value
    ).toBe("");
    expect(writes()).toEqual([]);
  });
});

async function transition(kind: string) {
  if (kind === "actor") await mount({ actor: { ...admin, id: 902 } });
  if (kind === "target") await mount({ target: { ...target, id: 73 } });
  if (kind === "role")
    await mount({ actor: { ...admin, role: "super_admin" } });
  if (kind === "readOnly") await mount({ actor: { ...admin, readOnly: true } });
  if (kind === "lock") await mount({ locked: true });
  if (kind === "route")
    await act(async () => window.history.pushState(null, "", "/other"));
  if (kind === "search")
    await act(async () =>
      window.history.pushState(null, "", "/crm/agents?tab=other")
    );
  if (kind === "session")
    await mount({
      retainedUser: { ...admin, syntheticSession: "replacement" },
    });
  if (kind === "impersonation") {
    document.cookie = "is_impersonating=1; path=/";
    await mount();
  }
  if (kind === "unmount") await mount({ empty: true });
}

describe("actual Security integration", () => {
  it("refreshes status and visible reset identity, closes stale confirmation, and performs no factor/password mutation", async () => {
    await form({ security: true });
    await click("Send password reset email");
    expect(
      container.querySelector('form[aria-label="Confirm password reset email"]')
    ).toBeTruthy();
    const securityReadCount = calls.filter(
      call => call.path === "mfaSupport.status"
    ).length;
    await submit();
    expect(changed).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledWith(NEW_EMAIL);
    expect(container.textContent).toContain(
      `Login email changed to ${NEW_EMAIL}`
    );
    expect(
      container.querySelector(
        'section[aria-labelledby="agent-password-heading"]'
      )!.textContent
    ).toContain(`Saved account email: ${NEW_EMAIL}`);
    expect(
      container.querySelector('form[aria-label="Confirm password reset email"]')
    ).toBeNull();
    expect(
      calls.filter(call => call.path === "mfaSupport.status").length
    ).toBeGreaterThan(securityReadCount);
    expect(writes().map(call => call.path)).toEqual([CHANGE]);
    expect(button("Send password reset email")!.disabled).toBe(false);
    expect(button("Reset authenticator")).toBeTruthy();
    await click("Send password reset email");
    const confirmation = container.querySelector(
      'form[aria-label="Confirm password reset email"]'
    )!;
    expect(confirmation.textContent).toContain(NEW_EMAIL);
    expect(confirmation.textContent).not.toContain(OLD_EMAIL);
  });
  it("blocks password/view concurrency during save and unknown address, leaving explicit refresh available", async () => {
    currentActor = { ...admin, role: "super_admin" };
    const pending = deferred();
    change.mockReturnValueOnce(pending.promise);
    await form({ security: true });
    await submit();
    expect(button("Send password reset email")!.disabled).toBe(true);
    expect(button("View as agent")!.disabled).toBe(true);
    expect(button("Reset authenticator")).toBeUndefined();
    await act(async () =>
      pending.reject(new Error("Synthetic unknown outcome"))
    );
    expect(button("Send password reset email")!.disabled).toBe(true);
    expect(button("View as agent")!.disabled).toBe(true);
    await click("Refresh current email");
    expect(button("Send password reset email")!.disabled).toBe(false);
    expect(button("View as agent")!.disabled).toBe(false);
    expect(writes().map(call => call.path)).toEqual([CHANGE]);
  });
  it("retains a verified receipt through same-account parent email refresh but not cross-selection", async () => {
    await form({
      security: true,
      callback: email => {
        changed(email);
        currentTarget = { ...target, email };
        void mount({ security: true });
      },
    });
    await submit();
    expect(changed).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledWith(NEW_EMAIL);
    expect(container.textContent).toContain(
      `Login email changed to ${NEW_EMAIL}`
    );
    expect(
      container.querySelector(
        'section[aria-labelledby="agent-password-heading"]'
      )!.textContent
    ).toContain(NEW_EMAIL);
    savedEmail = "second@example.test";
    await mount({
      security: true,
      target: { ...target, id: 73, email: "second@example.test" },
    });
    expect(container.textContent).not.toContain("Login email changed");
    expect(container.textContent).not.toContain(NEW_EMAIL);
    await mount({ security: true, target });
    expect(container.textContent).not.toContain("Login email changed");
  });
});

it("explains preserved CRM settings and existing login-address fallback without changing either", async () => {
  await mount();
  expect(container.textContent).toContain("saved CRM correspondence settings stay unchanged");
  expect(container.textContent).toContain("Emails using the login address as a fallback will follow the new address");
  expect(reads()).toEqual([]);
  expect(writes()).toEqual([]);
});
