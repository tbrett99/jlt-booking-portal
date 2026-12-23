// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: { id: 7, role: "agent", isActive: true, portalStatus: "active", name: "Synthetic agent" } as any,
  pending: [] as any[] | undefined,
  posts: [] as any[],
  exact: null as any,
  pendingLoading: false,
  pendingError: false,
  getError: false,
  statusLoading: false,
  statusError: false,
  statusUndefined: false,
  confirmed: false,
  callbacks: {} as Record<string, any>,
  calls: {} as Record<string, ReturnType<typeof vi.fn>>,
  reads: vi.fn(),
  invalidate: vi.fn(),
  momentumInvalidate: vi.fn(),
  refetch: vi.fn(),
  network: vi.fn(() => { throw new Error("Network forbidden in synthetic Community tests"); }),
}));

vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock("wouter", async () => {
  const R = await import("react");
  return {
    useLocation: () => [window.location.pathname + window.location.search, vi.fn()],
    Link: ({ href, children, ...props }: any) => R.createElement("a", { href, ...props }, children),
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/portal-redesign/AgentMomentumIndicator", async () => {
  const R = await import("react");
  return { AgentMomentumIndicator: () => R.createElement("span", { "data-testid": "shared-momentum" }, "Momentum this month") };
});
vi.mock("@/components/RichTextEditor", async () => {
  const R = await import("react");
  return { RichTextEditor: ({ value, onChange }: any) => R.createElement("textarea", { "aria-label": "Post content", value, onChange: (event: any) => onChange(event.target.value) }) };
});
vi.mock("@/components/ui/dropdown-menu", async () => {
  const R = await import("react");
  const wrap = ({ children }: any) => R.createElement("div", null, children);
  return {
    DropdownMenu: wrap, DropdownMenuContent: wrap, DropdownMenuTrigger: wrap,
    DropdownMenuItem: ({ children, onClick }: any) => R.createElement("button", { onClick }, children),
  };
});
vi.mock("@/lib/trpc", () => {
  function branch(parts: string[] = []): any {
    return new Proxy({}, { get(_target, property: string) {
      const key = parts.join(".");
      if (property === "useUtils") return () => branch();
      if (property === "invalidate") return (...args: any[]) => key === "momentum.mine"
        ? state.momentumInvalidate(...args) : state.invalidate(key, ...args);
      if (property === "useMutation") return (options: any = {}) => {
        state.callbacks[key] = options;
        state.calls[key] ??= vi.fn();
        return { mutate: state.calls[key], mutateAsync: state.calls[key], isPending: false };
      };
      if (property === "useQuery") return (input?: any, options?: any) => {
        state.reads(key, input, options);
        const base = { isLoading: false, isFetching: false, isSuccess: true, isError: false, refetch: state.refetch };
        if (key === "community.list") return { ...base, data: { posts: state.posts, total: state.posts.length } };
        if (key === "community.hub") return { ...base, data: { featured: [], latest: [], categories: [], newSinceLastVisit: [] } };
        if (key === "community.unconfirmedUpdates") return { ...base, data: state.pending, isLoading: state.pendingLoading, isError: state.pendingError };
        if (key === "community.get") return { ...base, data: options?.enabled && !state.getError && state.exact?.id === input.postId ? state.exact : undefined, isError: state.getError && options?.enabled };
        if (key === "community.confirmationStatus") return { ...base, data: state.statusUndefined ? undefined : state.confirmed ? { postId: input.postId, userId: state.user.id, confirmedAt: new Date() } : null, isSuccess: !state.statusLoading && !state.statusError, isLoading: state.statusLoading, isFetching: state.statusLoading, isError: state.statusError };
        if (key === "crm.agentCrm.getMyProfile") return { ...base, data: { agentStatus: "active" } };
        return { ...base, data: [] };
      };
      return branch([...parts, property]);
    } });
  }
  return { trpc: branch() };
});

import Community from "./Community";
import { PostComposer } from "./community/PostComposer";

let root: Root;
let container: HTMLDivElement;
function post(id: number, title = `Pending ${id}`) {
  return { id, title, category: "business_update", bodyHtml: `<p>Full update ${id}</p>`, requiresConfirmation: true, authorId: 22, authorName: "JLT team", createdAt: new Date("2026-12-01T12:00:00Z"), imageUrls: [], attachmentUrls: [] };
}
beforeEach(() => {
  vi.clearAllMocks();
  state.user = { id: 7, role: "agent", isActive: true, portalStatus: "active", name: "Synthetic agent" };
  state.pending = [post(101), post(102), post(103), post(94005, "Older required update")];
  state.posts = Array.from({ length: 15 }, (_, i) => ({ ...post(i + 1, `Archive ${i + 1}`), requiresConfirmation: false }));
  state.exact = post(94005, "Older required update");
  state.pendingLoading = state.pendingError = state.getError = state.statusLoading = state.statusError = state.statusUndefined = state.confirmed = false;
  state.callbacks = {};
  state.calls = {};
  window.history.replaceState(null, "", "/community");
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", state.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { state.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { state.network(); } });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(state.network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount() { await act(async () => root.render(React.createElement(Community))); }
function button(label: string, scope: ParentNode = container): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.trim() === label);
  expect(found, `button ${label}`).toBeTruthy();
  return found!;
}
async function click(node: HTMLElement) { await act(async () => node.click()); }
async function openOlder() {
  await mount();
  const tile = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(node => node.querySelector("h4")?.textContent === "Older required update");
  expect(tile).toBeTruthy();
  await click(tile!);
}
function exactArticle() { return Array.from(container.querySelectorAll("article")).find(node => node.querySelector("h2")?.textContent === "Older required update")!; }
async function input(node: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = node.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("approved Community pending updates", () => {
  it("shows every pending update at the top with 1/2/3 responsive columns and no automatic acknowledgement", async () => {
    await mount();
    const group = container.querySelector("section[aria-labelledby='pending-business-updates']")!;
    expect(group.querySelectorAll("button").length).toBe(4);
    const grid = group.querySelector(".grid")!;
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).toContain("md:grid-cols-2");
    expect(grid.className).toContain("xl:grid-cols-3");
    expect(container.querySelector("main > section")?.firstElementChild).toBe(group);
    expect(state.calls["community.confirm"]).not.toHaveBeenCalled();
    expect(state.calls["community.markViewed"]).not.toHaveBeenCalled();
    expect(container.querySelector("[data-testid='shared-momentum']")).toBeTruthy();
  });
  it("opens the exact older update outside the first 15 without mutating confirmation", async () => {
    await openOlder();
    expect(exactArticle()).toBeTruthy();
    expect(exactArticle().textContent).toContain("Full update 94005");
    expect(state.reads.mock.calls.some(([key, data, options]) => key === "community.get" && data.postId === 94005 && options.enabled)).toBe(true);
    expect(state.reads.mock.calls.some(([key, data]) => key === "community.confirmationStatus" && data.postId === 94005)).toBe(true);
    expect(state.calls["community.markViewed"].mock.calls).toEqual([[{ postId: 94005 }]]);
    expect(state.calls["community.confirm"]).not.toHaveBeenCalled();
    expect(button("Confirm", exactArticle()).disabled).toBe(false);
  });
  it("supports /community?postId=94005 independently of pending cards or archive pagination", async () => {
    window.history.replaceState(null, "", "/community?postId=94005");
    state.pending = [];
    state.posts = [];
    await mount();
    expect(exactArticle()).toBeTruthy();
    expect(container.textContent).not.toContain("No posts yet");
    expect(state.calls["community.confirm"]).not.toHaveBeenCalled();
  });
  it("keeps the existing per-post Confirm disabled for loading, failed and undefined status", async () => {
    state.statusLoading = true;
    await openOlder();
    expect(button("Confirm", exactArticle()).disabled).toBe(true);
    state.statusLoading = false;
    state.statusError = true;
    await mount();
    expect(button("Confirm", exactArticle()).disabled).toBe(true);
    expect(exactArticle().textContent).toContain("Confirmation status unavailable");
    state.statusError = false;
    state.statusUndefined = true;
    await mount();
    expect(button("Confirm", exactArticle()).disabled).toBe(true);
    expect(state.calls["community.confirm"]).not.toHaveBeenCalled();
  });
  it("keeps already-confirmed updates disabled and preserves the explicit unchanged confirmation payload", async () => {
    await openOlder();
    await click(button("Confirm", exactArticle()));
    expect(state.calls["community.confirm"].mock.calls).toEqual([[{ postId: 94005 }]]);
    await act(async () => state.callbacks["community.confirm"].onSuccess({ momentumAward: { awarded: false } }));
    expect(state.momentumInvalidate).toHaveBeenCalledTimes(1);
    expect(state.invalidate.mock.calls.some(([key]) => key === "community.confirmationStatus")).toBe(true);
    expect(state.invalidate.mock.calls.some(([key]) => key === "community.unconfirmedUpdates")).toBe(true);
    state.confirmed = true;
    await mount();
    expect(button("Confirmed", exactArticle()).disabled).toBe(true);
  });
  it("distinguishes pending loading/error from a successfully empty source", async () => {
    state.pending = undefined;
    state.pendingLoading = true;
    await mount();
    expect(container.textContent).toContain("Loading business updates");
    state.pendingLoading = false;
    state.pendingError = true;
    await mount();
    expect(container.textContent).toContain("This does not mean there are no updates to read");
    expect(container.textContent).not.toContain("No pending business updates.");
    state.pendingError = false;
    state.pending = [];
    await mount();
    expect(container.textContent).toContain("No pending business updates.");
  });
  it("does not expose a failed exact-post response or offer its Confirm", async () => {
    state.getError = true;
    await openOlder();
    expect(exactArticle()).toBeUndefined();
    expect(container.textContent).toContain("This post is unavailable or you do not have access");
    expect(state.calls["community.confirm"]).not.toHaveBeenCalled();
  });
  it("clears selected old-post presentation on existing category navigation", async () => {
    await openOlder();
    const category = Array.from(container.querySelectorAll<HTMLButtonElement>("aside button")).find(node => node.textContent?.includes("Agent Wins"));
    await click(category!);
    expect(exactArticle()).toBeUndefined();
    expect(state.calls["community.confirm"]).not.toHaveBeenCalled();
  });
  it("refreshes personal Momentum after completed react/comment/delete/hide successes, not merely opening", async () => {
    await openOlder();
    expect(state.momentumInvalidate).not.toHaveBeenCalled();
    const article = exactArticle();
    await click(article.querySelector<HTMLButtonElement>("button[aria-label='React 👍']")!);
    expect(state.calls["community.react"].mock.calls).toEqual([[{ postId: 94005, emoji: "thumbs_up" }]]);
    await input(article.querySelector<HTMLTextAreaElement>("textarea")!, "A useful synthetic comment");
    await click(button("Send", article));
    expect(state.calls["community.addComment"].mock.calls).toEqual([[{ postId: 94005, content: "A useful synthetic comment" }]]);
    await act(async () => {
      state.callbacks["community.react"].onSuccess({ momentumAward: { awarded: false } });
      state.callbacks["community.addComment"].onSuccess({ momentumAward: { awarded: false } });
      state.callbacks["community.delete"].onSuccess();
    });
    expect(state.momentumInvalidate).toHaveBeenCalledTimes(3);
  });
  it("refreshes Momentum only after existing composer create/update completed successes", async () => {
    await act(async () => root.render(React.createElement(PostComposer, { isAdmin: false, onClose: vi.fn(), onSuccess: vi.fn() })));
    expect(state.momentumInvalidate).not.toHaveBeenCalled();
    await act(async () => {
      state.callbacks["community.create"].onSuccess({ postId: 88001 });
      state.callbacks["community.update"].onSuccess({ success: true });
    });
    expect(state.momentumInvalidate).toHaveBeenCalledTimes(2);
    expect(state.calls["community.create"]).not.toHaveBeenCalled();
    expect(state.calls["community.update"]).not.toHaveBeenCalled();
  });
});

const ownedSources = ["AgentCalendar.tsx", "Community.tsx", "Competitions.tsx", "Roadmap.tsx", "admin/AdminCompetitions.tsx", "admin/AdminMomentum.tsx", "admin/AdminRoadmap.tsx", "agent/MyHolidayShowcases.tsx", "community/ComplianceLog.tsx", "community/PostComposer.tsx", "community/WeeklyDigestAdmin.tsx"];
const candidatePages = path.resolve(import.meta.dirname);
const originalPages = "/home/ubuntu/jlt-booking-portal/client/src/pages";
function operationalCalls(source: string, names: string[]) {
  const file = ts.createSourceFile("page.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const printer = ts.createPrinter();
  const found: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && names.includes(node.expression.name.text)) {
      found.push(printer.printNode(ts.EmitHint.Unspecified, node, file).replace(/\s+/g, " "));
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return found.sort();
}
function operationalAttributes(source: string, sourceName: string) {
  // This later permission change adds exactly two bot-only upload gates.
  // Compare the unchanged human controls, not the intentionally superseded
  // source spelling. Real composer tests assert both human and bot behavior.
  const botUploadGate = /disabled=\{\s*contentOnly\s*\|\|\s*/g;
  if (sourceName === "community/PostComposer.tsx" && source.match(botUploadGate)) {
    expect(source.match(botUploadGate)).toHaveLength(2);
    expect(source).toContain("contentOnly = false");
    source = source.replace(botUploadGate, "disabled={");
  }
  if (sourceName === "community/PostComposer.tsx" && source.includes("unconfirmedShare")) {
    // Only the new reviewed-share unknown-outcome guard supersedes this control.
    // Mounted real-composer tests prove it blocks repeats and retains the text.
    const shareGuard = /disabled=\{\s*isPending\s*\|\|\s*uploading\s*\|\|\s*unconfirmedShare\s*\}/g;
    expect(source.match(shareGuard)).toHaveLength(1);
    source = source.replace(shareGuard, "disabled={isPending || uploading}");
  }
  const file = ts.createSourceFile("page.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const printer = ts.createPrinter();
  const found: string[] = [];
  const names = ["value", "defaultValue", "checked", "defaultChecked", "min", "max", "maxLength", "accept", "disabled", "onChange", "onValueChange", "onCheckedChange", "onBlur", "onKeyDown"];
  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && names.includes(node.name.getText(file))) found.push(printer.printNode(ts.EmitHint.Unspecified, node, file).replace(/\s+/g, " "));
    ts.forEachChild(node, visit);
  }
  visit(file);
  return found.sort();
}
describe("community-family scoped source safeguards", () => {
  for (const file of ownedSources) {
    it(`${file}: retains all original mutation payloads and bounded presentation syntax`, () => {
      const original = readFileSync(path.join(originalPages, file), "utf8");
      const candidate = readFileSync(path.join(candidatePages, file), "utf8");
      expect(operationalCalls(candidate, ["mutate", "mutateAsync"])).toEqual(operationalCalls(original, ["mutate", "mutateAsync"]));
      expect(candidate).toContain("portal-page");
      expect(candidate).toContain("portal-panel");
      const result = ts.transpileModule(candidate, { fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true });
      expect(result.diagnostics).toEqual([]);
      if (file !== "Community.tsx") {
        expect(operationalCalls(candidate, ["useQuery"])).toEqual(operationalCalls(original, ["useQuery"]));
        expect(operationalAttributes(candidate, file)).toEqual(operationalAttributes(original, file));
      }
    });
  }
  it("preserves explicit desktop grids, local calendar/table overflow, private drafts and irreversible confirmations", () => {
    const source = (file: string) => readFileSync(path.join(candidatePages, file), "utf8");
    expect(source("AgentCalendar.tsx")).toContain("portal-table-scroll");
    expect(source("AgentCalendar.tsx")).toContain("grid grid-cols-7");
    expect(source("admin/AdminCompetitions.tsx")).toContain("portal-table-scroll");
    expect(source("admin/AdminCompetitions.tsx")).toContain('entry.verifiedStatus === "pending"');
    expect(source("admin/AdminCompetitions.tsx")).toContain('confirm("Delete this entry?")');
    expect(source("Roadmap.tsx")).toContain("md:grid-cols-3");
    expect(source("admin/AdminRoadmap.tsx")).toContain("admin only — never shown to agents");
    expect(source("community/WeeklyDigestAdmin.tsx")).toContain("Regenerate replaces them with fresh live calculations.");
    expect(source("community/WeeklyDigestAdmin.tsx")).toContain("This action cannot be undone.");
    expect(source("community/WeeklyDigestAdmin.tsx")).toContain("introDraftKey in existing");
    expect(source("agent/MyHolidayShowcases.tsx")).toContain("autosaveReadyForId !== editingId");
    expect(source("agent/MyHolidayShowcases.tsx")).toContain("do not include rate codes, product IDs, supplier data or Orbit references");
    expect(source("Community.tsx")).toContain("utils.momentum.mine.invalidate()");
  });
});
