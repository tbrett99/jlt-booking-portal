// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Mount the actual profile component, replacing only sibling components and RPC I/O.
const source = readFileSync(`${process.cwd()}/client/src/pages/crm/AgentCrm.tsx`, "utf8");
const actual = source.slice(source.indexOf("export function AgentCrmSheet("), source.indexOf("// ─── Scrollable Tabs Bar"));
const compiled = ts.transpileModule(actual.replace("export function", "function"), { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
let root: Root;
let container: HTMLDivElement;
let Ui: React.ComponentType<any>;
let props: any;
let savedProps: any;
let changed: ReturnType<typeof vi.fn>;
let refetch: ReturnType<typeof vi.fn>;
let mutation: ReturnType<typeof vi.fn>;
const wrap = ({ children }: any) => React.createElement("div", null, children);
const hidden = () => null;
const agent = { id: 42, name: "Synthetic Agent", email: "old@example.test", isActive: true, portalStatus: "active", tags: [], crmProfile: { businessEmail: "contact@example.test", correspondenceEmailKind: "business", agentStatus: "active" } };
async function render() { await act(async () => root.render(React.createElement(Ui, props))); }
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden"); }));
  changed = vi.fn(); refetch = vi.fn(); mutation = vi.fn(); savedProps = null;
  const symbols: Record<string, any> = {
    React, useState: React.useState, useEffect: React.useEffect,
    useAuth: () => ({ user: { id: 7, role: "admin" }, loading: false, error: null }),
    trpc: {
      crm: { agentCrm: { get: { useQuery: () => ({ data: { profile: agent.crmProfile, tags: [] }, refetch, isLoading: false, isError: false }) }, deleteRecord: { useMutation: () => ({ mutate: mutation }) }, toggleOrbitAccess: { useMutation: () => ({ mutate: mutation }) } } },
      users: { activatePortalAccess: { useMutation: () => ({ mutate: mutation }) } },
    },
    toast: { success: vi.fn(), error: vi.fn() }, loadedCrmTags: () => [], canManageTrailblazer: () => false,
    AgentSecurityTab: (p: any) => { savedProps = p; return React.createElement("div", { "data-testid": "security" }, p.target.email); },
    AgentOverviewTab: hidden, AgentRecordNavigation: hidden, StatusBadge: hidden, TrailblazerBadge: hidden,
    Sheet: wrap, SheetContent: wrap, SheetTitle: wrap, Badge: wrap, Button: ({ children, onClick, disabled }: any) => React.createElement("button", { onClick, disabled }, children), Switch: hidden,
    Dialog: hidden, DialogContent: wrap, DialogHeader: wrap, DialogTitle: wrap, DialogDescription: wrap, DialogFooter: wrap,
    X: hidden, UserCheck: hidden, Zap: hidden, ShieldOff: hidden, FileSignature: hidden, Trash2: hidden,
  };
  Ui = new Function(...Object.keys(symbols), `${compiled}\nreturn AgentCrmSheet;`)(...Object.values(symbols));
  props = { agent, open: true, onClose: vi.fn(), onRefresh: vi.fn(), onLoginEmailChanged: changed, initialSection: "security" };
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it("wires confirmed changes to the exact target and rereads detail without writing correspondence", async () => {
  await render();
  expect(savedProps.target).toMatchObject({ id: 42, email: "old@example.test" });
  await act(async () => savedProps.onLoginEmailChanged("new@example.test"));
  expect(changed).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenCalledWith(42, "new@example.test");
  expect(refetch).toHaveBeenCalledOnce(); expect(mutation).not.toHaveBeenCalled();
  expect(agent.crmProfile.businessEmail).toBe("contact@example.test");
  expect(agent.crmProfile.correspondenceEmailKind).toBe("business");
});
it("renders the refreshed login in the profile header and Security target", async () => {
  await render(); props = { ...props, agent: { ...agent, email: "new@example.test" } }; await render();
  expect(container.textContent).toContain("new@example.test");
  expect(container.textContent).not.toContain("old@example.test");
  expect(savedProps.target.email).toBe("new@example.test");
  expect(mutation).not.toHaveBeenCalled();
});
it("does not refresh or mutate simply by opening the Security tab", async () => {
  await render(); expect(changed).not.toHaveBeenCalled(); expect(refetch).not.toHaveBeenCalled(); expect(mutation).not.toHaveBeenCalled();
});
it("destroys the mounted security view when the profile closes", async () => {
  await render(); expect(container.querySelector('[data-testid="security"]')).not.toBeNull();
  props = { ...props, open: false }; await render();
  expect(container.querySelector('[data-testid="security"]')).toBeNull();
  expect(mutation).not.toHaveBeenCalled();
});
