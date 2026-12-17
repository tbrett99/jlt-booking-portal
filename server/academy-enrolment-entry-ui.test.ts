// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Route, Switch } from "wouter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Real manager, wouter routing, UI controls and TipTap lesson editor. Only
// external tRPC/cache, auth/view mode, storage and file/network boundaries mock.
const mock = vi.hoisted(() => ({
  data: {} as Record<string, any>, editors: {} as Record<number, any>,
  calls: [] as { path: string; input: any }[], queries: [] as { path: string; input: any }[],
  fetch: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 9, name: "Fictional instructor", role: "admin", isActive: true, portalStatus: "active", mustChangePassword: false }, loading: false, logout: vi.fn() }) }));
vi.mock("@/contexts/ViewModeContext", () => ({ useViewMode: () => ({ setViewMode: vi.fn(), isAdminView: true }) }));
vi.mock("sonner", () => ({ toast: { error: mock.error, success: mock.success, warning: mock.warning, info: mock.info } }));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any => new Proxy({}, { get: (_target, key: string) => {
    if (key === "useUtils") return () => node("utils");
    if (key === "invalidate") return async () => undefined;
    if (key === "useQuery") return (input: any) => {
      mock.queries.push({ path, input });
      return { data: path === "academy.admin.editor" ? mock.editors[input?.courseId] : mock.data[path], isLoading: false, isFetching: false, isRefetching: false, dataUpdatedAt: 1, error: null, refetch: vi.fn() };
    };
    if (key === "useMutation") return () => ({ isPending: false, error: null, reset: vi.fn(), mutate: (input: any) => { mock.calls.push({ path, input }); }, mutateAsync: async (input: any) => { mock.calls.push({ path, input }); return { id: 80 }; } });
    return node(path ? `${path}.${key}` : key);
  } });
  return { trpc: node() };
});
import AdminAcademy from "../client/src/pages/admin/AdminAcademy";

function courses() { return [
  { id: 7, title: "Fictional Social Media Academy", status: "published", completionCount: 0, enrolmentCount: 1 },
  { id: 8, title: "Fictional second course", status: "published", completionCount: 0, enrolmentCount: 0 },
]; }
function editor(id: number, status = "published") { return {
  course: { id, title: id === 7 ? "Fictional Social Media Academy" : "Fictional second course", summary: "Fictional course summary", status, estimatedMinutes: 20, coverImageUrl: null, isCoreAcademy: false, isAcceleratorJourney: false, isFirstClassTraining: false, updatedAt: new Date("2026-11-01T12:00:00Z") },
  modules: [{ id: 9, courseId: id, title: "Fictional preparation module", summary: "", releaseWeek: 0, lessons: [{ id: 14, moduleId: 9, title: "Fictional lesson", summary: "Fictional summary", contentHtml: "<p>Fictional lesson content.</p>", videoUrl: null, videoTranscript: null, attachmentKey: null, attachmentUrl: null, attachmentName: null, archivedAt: null, estimatedMinutes: 10, isRequired: true, requiresAcknowledgement: false, requiresAssessment: false, assessmentMode: "quiz", assessmentPassMark: 80, questions: [] }] }],
}; }
let root: Root; let container: HTMLDivElement; let confirm: ReturnType<typeof vi.spyOn>; let iframeSetting: boolean;
async function flush() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); }
async function render() { await act(async () => root.render(React.createElement(Switch, null,
  React.createElement(Route, { path: "/admin/academy", component: AdminAcademy }),
  React.createElement(Route, { path: "/admin/academy/insights" }, React.createElement("h1", { "data-testid": "destination" }, "Fictional insights destination")),
))); await flush(); }
function button(text: string, scope: ParentNode = container) { const items = [...scope.querySelectorAll<HTMLButtonElement>("button")].filter(item => item.textContent?.trim() === text); expect(items, text).toHaveLength(1); return items[0]!; }
function entry() { return button("Enrol agent", container.querySelector("header")!); }
async function click(item: HTMLButtonElement) { await act(async () => item.click()); await flush(); }
async function change(input: HTMLInputElement, value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }); await flush(); }
function courseButton(id: number) { const title = id === 7 ? "Fictional Social Media Academy" : "Fictional second course"; const item = [...container.querySelectorAll<HTMLButtonElement>("aside button")].find(item => item.querySelector(".font-semibold")?.textContent?.trim() === title); expect(item).toBeTruthy(); return item!; }
async function draft(kind: "lesson" | "course") {
  if (kind === "lesson") {
    await click(container.querySelector<HTMLButtonElement>('#academy-module-9 button[title="Edit lesson name and content"]')!);
    await change(container.querySelector<HTMLInputElement>('#academy-module-9-lesson-editor input[placeholder="e.g. How the JLT booking workflow works"]')!, "Unsaved fictional lesson");
  } else {
    await change(container.querySelector<HTMLInputElement>('input[placeholder="e.g. JLT Academy"]')!, "Unsaved fictional course");
  }
}
function assertNoWrites() { expect(mock.calls).toEqual([]); }

beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("fetch", mock.fetch);
  mock.fetch.mockImplementation(() => { throw new Error("Network forbidden in offline enrolment entry tests"); });
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined); confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  iframeSetting = (window as any).happyDOM.settings.disableIframePageLoading; (window as any).happyDOM.settings.disableIframePageLoading = true;
  mock.calls = []; mock.queries = []; mock.editors = { 7: editor(7), 8: editor(8) };
  mock.data = { "academy.admin.courses": courses(), "academy.admin.emailAlerts": [], "academy.admin.emailAlertActivity": [] };
  window.history.replaceState(null, "", "/admin/academy");
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); assertNoWrites(); expect(mock.fetch).not.toHaveBeenCalled(); (window as any).happyDOM.settings.disableIframePageLoading = iframeSetting; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("real Academy enrolment header entry", () => {
  it("shows an enabled header action for a published course and routes to its exact enrolment preset", async () => {
    await render(); expect(entry().disabled).toBe(false); await click(entry());
    expect(window.location.pathname + window.location.search).toBe("/admin/academy/insights?enrolCourseId=7");
    expect(container.querySelector('[data-testid="destination"]')).not.toBeNull(); expect(confirm).not.toHaveBeenCalled(); assertNoWrites();
  });
  it.each(["draft", "archived", "noCourse"])("keeps the visible header action disabled for %s", async status => {
    mock.data["academy.admin.courses"] = status === "noCourse" ? [] : [{ ...courses()[0], status }];
    mock.editors[7] = status === "noCourse" ? undefined : editor(7, status);
    await render(); expect(entry().disabled).toBe(true); await click(entry());
    expect(window.location.pathname + window.location.search).toBe("/admin/academy"); expect(confirm).not.toHaveBeenCalled(); assertNoWrites();
  });
  it("routes using the newly selected published course rather than a stale previous selection", async () => {
    await render(); await click(courseButton(8)); expect(entry().disabled).toBe(false); await click(entry());
    expect(window.location.pathname + window.location.search).toBe("/admin/academy/insights?enrolCourseId=8"); assertNoWrites();
  });
  it.each(["draft", "archived", "removed"])("guards the entry when the selected published course becomes %s", async status => {
    await render(); mock.data["academy.admin.courses"] = status === "removed" ? [courses()[1]] : courses().map(item => item.id === 7 ? { ...item, status } : item);
    await render(); expect(entry().disabled).toBe(true); await click(entry()); expect(window.location.pathname).toBe("/admin/academy"); assertNoWrites();
  });
  it("disables enrolment after selecting Create course, even with other published courses", async () => {
    await render(); await click(button("Create course")); expect(entry().disabled).toBe(true); await click(entry()); expect(window.location.pathname).toBe("/admin/academy"); assertNoWrites();
  });
  it.each(["lesson", "course"] as const)("preserves the unsaved %s draft and route when discard is declined", async kind => {
    await render(); await draft(kind); confirm.mockReturnValue(false); await click(entry());
    expect(confirm).toHaveBeenCalledWith("You have an unsaved Academy draft open. Leave this area and discard those unsaved changes?");
    expect(window.location.pathname + window.location.search).toBe("/admin/academy");
    const selector = kind === "lesson" ? '#academy-module-9-lesson-editor input[placeholder="e.g. How the JLT booking workflow works"]' : 'input[placeholder="e.g. JLT Academy"]';
    expect(container.querySelector<HTMLInputElement>(selector)!.value).toBe(`Unsaved fictional ${kind}`); assertNoWrites();
  });
  it.each(["lesson", "course"] as const)("navigates after approving discard of an unsaved %s without saving or enrolling", async kind => {
    await render(); await draft(kind); confirm.mockReturnValue(true); await click(entry());
    expect(confirm).toHaveBeenCalledTimes(1); expect(window.location.pathname + window.location.search).toBe("/admin/academy/insights?enrolCourseId=7");
    expect(container.querySelector('[data-testid="destination"]')).not.toBeNull(); assertNoWrites();
  });
});
