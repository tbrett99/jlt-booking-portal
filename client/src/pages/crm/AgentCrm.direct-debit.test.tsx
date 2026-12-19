// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOwnedCallQuery } from "../../components/staff-calls/useOwnedCallQuery";
const source = readFileSync(`${process.cwd()}/client/src/pages/crm/AgentCrm.tsx`, "utf8");
const actual = source.slice(source.indexOf("const ONBOARDING_STEPS ="), source.indexOf("// ─── Agent CRM Notes Tab"));
const compiled = ts.transpileModule(actual, { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const saved = { academyAccessApproved: true, jltEmailSetup: false, idDocsReviewed: false, contractReviewed: false, portalAccessApproved: false, ddSubscriptionCreated: true };
const mandate = { mandateId: "MD_CURRENT", status: "active", scheme: "bacs", preferredPaymentDay: 1 };
const unresolved = { mandate, subscription: null, setup: { status: "review", complete: false, canCreate: true, verificationAvailable: true, reason: "No current active recurring subscription is linked in the Portal." } };
const ready = { mandate, subscription: { subscriptionId: "SB_CURRENT", amount: 8700, status: "active", dayOfMonth: 1 }, setup: { status: "ready", complete: true, canCreate: false, verificationAvailable: true, reason: "Current Bacs mandate and active recurring subscription verified with GoCardless." } };
let actor = { id: 7, role: "admin" };
let status: any;
let checklist: any;
let root: Root;
let container: HTMLDivElement;
let readStatus: ReturnType<typeof vi.fn>;
let readChecklist: ReturnType<typeof vi.fn>;
let update: ReturnType<typeof vi.fn>;
let create: ReturnType<typeof vi.fn>;
let activate: ReturnType<typeof vi.fn>;
let refresh: ReturnType<typeof vi.fn>;
let Ui: React.ComponentType<any>;
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; }
const element = (tag: string) => ({ children, onValueChange: _onValueChange, ...props }: any) => React.createElement(tag, props, children);
function render(userId = 42, paymentExempt = false) {
  return act(async () => { root.render(<Ui userId={userId} agentName={`Agent ${userId}`} agentEmail={`agent${userId}@example.test`} paymentExempt={paymentExempt} open onRefresh={refresh} />); });
}
function ddCheckbox() { return container.querySelector<HTMLInputElement>("#checklist-ddSubscriptionCreated")!; }
function button(label: string) { return Array.from(container.querySelectorAll("button")).find(node => node.textContent?.trim() === label)!; }
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden"); }));
  actor = { id: 7, role: "admin" }; status = unresolved; checklist = saved;
  readStatus = vi.fn(async () => status); readChecklist = vi.fn(async () => checklist);
  update = vi.fn(async () => ({ success: true })); create = vi.fn(async () => ({ status: "ready", success: true })); activate = vi.fn(async () => ({ success: true })); refresh = vi.fn();
  const invalidate = vi.fn();
  const trpc = {
    useUtils: () => ({ client: { crm: { agentCrm: { getOnboardingChecklist: { query: readChecklist } } }, gocardless: { adminGetDdStatus: { query: readStatus } } }, crm: { agentCrm: { getOnboardingChecklist: { invalidate } } }, membershipPayments: { invalidate }, join: { adminGetPendingInviteForAgent: { invalidate } } }),
    crm: { agentCrm: { updateOnboardingChecklist: { useMutation: () => ({ mutateAsync: update, isPending: false }) } } },
    users: { activatePortalAccess: { useMutation: () => ({ mutateAsync: activate, isPending: false }) } },
    gocardless: { adminCreateSubscription: { useMutation: () => ({ mutateAsync: create, isPending: false }) } },
    join: { adminGetPendingInviteForAgent: { useQuery: () => ({ data: null }) }, adminResendTeamInvite: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) } },
  };
  const symbols = { React, useState: React.useState, useRef: React.useRef, useEffect: React.useEffect, useAuth: () => ({ user: actor }), useOwnedCallQuery, trpc, toast: { success: vi.fn(), error: vi.fn() }, Button: element("button"), Checkbox: ({ checked, onCheckedChange, ...props }: any) => <input type="checkbox" checked={checked} onChange={e => onCheckedChange(e.target.checked)} {...props} />, Select: element("div"), SelectTrigger: element("div"), SelectValue: element("span"), SelectContent: element("div"), SelectItem: element("div"), CheckCircle2: () => null, Clock: () => null, Mail: () => null, Plus: () => null };
  Ui = new Function(...Object.keys(symbols), `${compiled}\nreturn AdminOnboardingChecklistTab;`)(...Object.values(symbols));
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
describe("actual admin onboarding checklist DOM", () => {
  it("keeps warning visible and DD disabled with saved true but no current subscription; reads do not tick or create", async () => {
    await render();
    expect(ddCheckbox().checked).toBe(false); expect(ddCheckbox().disabled).toBe(true);
    expect(container.textContent).toContain(unresolved.setup.reason);
    expect(container.textContent).not.toContain("All onboarding steps complete");
    expect(update).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
    expect(readStatus).toHaveBeenCalledWith({ userId: 42 });
  });
  it.each(["provider unavailable", "faster_payments consumed", "wrong current mandate", "paused historical subscription"])("shows %s review without a create action or green completion", async reason => {
    status = { ...unresolved, setup: { ...unresolved.setup, reason, canCreate: false }, subscription: { status: "paused", amount: 8700 } };
    await render(); expect(container.textContent).toContain(reason); expect(ddCheckbox().checked).toBe(false);
    expect(button("Create Subscription")).toBeUndefined(); expect(create).not.toHaveBeenCalled();
  });
  it("derives completion only from valid server evidence, and resets it on a fresh failed read", async () => {
    status = ready; await render(); expect(ddCheckbox().checked).toBe(true); expect(update).not.toHaveBeenCalled();
    readStatus.mockRejectedValueOnce(new Error("provider down"));
    await act(async () => button("Refresh setup status").click());
    expect(ddCheckbox().checked).toBe(false); expect(container.textContent).toContain("provider down");
    expect(create).not.toHaveBeenCalled();
  });
  it("preserves exemption/team secondary opt-out", async () => {
    await render(42, true); expect(ddCheckbox()).toBeNull(); expect(create).not.toHaveBeenCalled();
  });
  it("rolls back optimistic ordinary ticks on mutation failure and does not activate portal access", async () => {
    const pending = deferred<any>(); update.mockReturnValueOnce(pending.promise); await render();
    const box = container.querySelector<HTMLInputElement>("#checklist-jltEmailSetup")!;
    await act(async () => box.click()); expect(box.checked).toBe(true);
    await act(async () => pending.reject(new Error("update failed"))); expect(box.checked).toBe(false);
    expect(activate).not.toHaveBeenCalled();
  });
  it("requires successful server-backed fresh verification before the manual success callback persists DD completion", async () => {
    await render(); await act(async () => button("Create Subscription").click());
    create.mockImplementationOnce(async () => { status = ready; return { success: true, status: "ready" }; });
    await act(async () => button("Confirm").click());
    expect(create).toHaveBeenCalledWith({ userId: 42, dayOfMonth: 1 });
    expect(update).toHaveBeenCalledWith({ userId: 42, ddSubscriptionCreated: true });
    expect(ddCheckbox().checked).toBe(true);
  });
  it.each(["target", "actor"])("ignores stale %s response after identity changes", async kind => {
    const pending = deferred<any>(); readStatus.mockReturnValueOnce(pending.promise); await render();
    status = unresolved;
    if (kind === "actor") actor = { id: 8, role: "admin" };
    await render(kind === "target" ? 43 : 42);
    await act(async () => pending.resolve(ready));
    expect(ddCheckbox().checked).toBe(false); expect(container.textContent).toContain(unresolved.setup.reason);
    expect(update).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  });
});
