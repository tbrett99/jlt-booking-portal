// @vitest-environment happy-dom
import React, { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Real component, learner page and UI. Only transport/cache and view mode are synthetic.
const preparePath = "academy.agent.prepareSocialMediaAccess";
const homePath = "academy.agent.home";
const actionPath = "agentDevelopment.actions.mine";
const mock = vi.hoisted(() => ({
  data: {} as Record<string, any>, states: {} as Record<string, any>,
  queries: [] as { path: string; input: any; options: any }[],
  calls: [] as { path: string; input: any }[], invalidations: [] as { path: string; args: any[] }[],
  outcomes: [] as { wait?: Promise<void>; result?: any; error?: string }[],
  refreshWait: null as Promise<void> | null, refreshError: false,
  refreshedHome: null as any, notify: new Set<() => void>(), isAgentView: false,
  fetch: vi.fn(),
}));
vi.mock("@/contexts/ViewModeContext", () => ({ useViewMode: () => ({ isAgentView: mock.isAgentView }) }));
vi.mock("@/lib/trpc", async () => {
  const react = await import("react");
  const node = (path = ""): any => new Proxy({}, { get: (_target, key: string) => {
    if (key === "useUtils") return () => node("utils");
    if (key === "invalidate") return async (...args: any[]) => {
      mock.invalidations.push({ path, args });
      const wait = mock.refreshWait; const failure = mock.refreshError;
      await wait;
      if (failure) throw new Error("Synthetic refresh failure");
      if (mock.refreshedHome) mock.data[homePath] = mock.refreshedHome;
      mock.notify.forEach(notify => notify());
    };
    if (key === "useQuery") return (input: any, options: any) => {
      const [, revision] = react.useState(0);
      react.useEffect(() => { const notify = () => revision(value => value + 1); mock.notify.add(notify); return () => { mock.notify.delete(notify); }; }, []);
      mock.queries.push({ path, input, options });
      return { data: mock.data[path], isLoading: false, error: null, ...mock.states[path] };
    };
    if (key === "useMutation") return () => {
      const [isPending, setPending] = react.useState(false);
      return { isPending, mutateAsync: async (input: any) => {
        mock.calls.push({ path, input });
        const outcome = mock.outcomes.shift() ?? {};
        setPending(true);
        try { await outcome.wait; if (outcome.error) throw new Error(outcome.error); return outcome.result ?? { available: true }; }
        finally { setPending(false); }
      } };
    };
    return node(path ? `${path}.${key}` : key);
  } });
  return { trpc: node() };
});
import { AcademySocialMediaAccessPreparation } from "../client/src/components/AcademySocialMediaAccessPreparation";
import AcademyHome from "../client/src/pages/academy/AcademyHome";

let root: Root; let container: HTMLDivElement;
function deferred() { let resolve!: () => void; const wait = new Promise<void>(done => { resolve = done; }); return { wait, resolve }; }
async function flush() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); }
async function render(agentId = 42, strict = false, home = false) {
  const content = home ? React.createElement(AcademyHome) : React.createElement(AcademySocialMediaAccessPreparation, { agentId });
  await act(async () => root.render(strict ? React.createElement(StrictMode, null, content) : content)); await flush();
}
function panel() { return container.querySelector('[aria-label="Social Media Academy access preparation"]'); }
function retry() { const item = [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Retry Social Media access"); expect(item).toBeTruthy(); return item!; }
async function clickRetry() { await act(async () => retry().click()); await flush(); }
function prepared() { return mock.calls.filter(call => call.path === preparePath); }
function enrollment(id = 700, title = "Fictional Social Media course") { return { id, status: "assigned", course: { id: 7, title, summary: "Fictional learning", status: "published" }, progress: { requiredLessons: 2, completedRequiredLessons: 0, percentage: 0 }, dueDate: null, nextLesson: null, isOverdue: false }; }
function homeData(overrides: Record<string, any> = {}) { return { learnerId: 42, hasAccess: false, hasSocialMediaAccess: true, needsSocialMediaEnrollment: true, enrolments: [], upcomingSessions: [], firstClassCourses: [], ...overrides }; }

beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("fetch", mock.fetch);
  mock.fetch.mockImplementation(() => { throw new Error("Network forbidden in offline Social Media preparation tests"); });
  mock.data = { [homePath]: homeData(), "academy.agent.previewHome": homeData(), [actionPath]: [] };
  mock.states = {}; mock.queries = []; mock.calls = []; mock.invalidations = []; mock.outcomes = [];
  mock.refreshWait = null; mock.refreshError = false; mock.refreshedHome = null; mock.notify.clear(); mock.isAgentView = false;
  window.history.replaceState(null, "", "/academy");
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); expect(mock.fetch).not.toHaveBeenCalled(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("rendered Social Media access preparation", () => {
  it("calls the protected mutation without input and awaits home invalidation before showing ready", async () => {
    const refresh = deferred(); mock.refreshWait = refresh.wait;
    await render(); expect(prepared()).toEqual([{ path: preparePath, input: undefined }]);
    expect(mock.invalidations).toEqual([{ path: `utils.${homePath}`, args: [undefined, undefined, { throwOnError: true }] }]);
    expect(panel()!.textContent).toContain("Preparing your Social Media Academy access…");
    expect(panel()!.textContent).not.toContain("access is ready");
    expect(container.querySelector<HTMLButtonElement>("button")!.disabled).toBe(true);
    await act(async () => refresh.resolve()); await flush();
    expect(panel()!.textContent).toContain("Your Social Media Academy access is ready.");
  });
  it("issues only one initial request under StrictMode and repeated renders while pending", async () => {
    const request = deferred(); mock.outcomes = [{ wait: request.wait }];
    await render(42, true); await render(42, true); await render(42, true);
    expect(prepared()).toHaveLength(1); expect(mock.invalidations).toHaveLength(0);
    await act(async () => request.resolve()); await flush(); expect(mock.invalidations).toHaveLength(1);
  });
  it("does not retry automatically after failure or same-actor rerenders", async () => {
    mock.outcomes = [{ error: "Synthetic preparation failure" }]; await render(); await render(); await flush();
    expect(prepared()).toHaveLength(1); expect(mock.invalidations).toHaveLength(0);
    expect(panel()!.querySelector('[role="alert"]')!.textContent).toContain("could not be prepared"); expect(retry().disabled).toBe(false);
  });
  it("allows one deliberate retry and prevents same-tick or pending duplicate retries", async () => {
    mock.outcomes = [{ error: "Synthetic preparation failure" }]; await render(42, true);
    const request = deferred(); mock.outcomes = [{ wait: request.wait }]; const control = retry();
    await act(async () => { control.click(); control.click(); control.click(); }); await flush();
    expect(prepared()).toHaveLength(2); expect(container.querySelector<HTMLButtonElement>("button")!.disabled).toBe(true);
    await render(42, true); expect(prepared()).toHaveLength(2);
    await act(async () => request.resolve()); await flush(); expect(panel()!.textContent).toContain("access is ready");
  });
  it("refreshes unavailable responses but never reports successful access", async () => {
    mock.outcomes = [{ result: { available: false } }]; await render();
    expect(mock.invalidations).toHaveLength(1); expect(panel()!.textContent).toContain("not ready for you yet");
    expect(panel()!.textContent).not.toContain("access is ready"); expect(container.querySelector("button")).toBeNull();
    await render(); expect(prepared()).toHaveLength(1);
  });
  it.each([true, false])("offers a truthful refresh-only retry after invalidation fails with available=%s", async available => {
    mock.refreshError = true; mock.outcomes = [{ result: { available } }]; await render();
    expect(panel()!.textContent).toContain("learning view could not refresh"); expect(panel()!.textContent).not.toContain("access is ready");
    await render(); expect(mock.invalidations).toHaveLength(1); expect(prepared()).toHaveLength(1);
    mock.refreshError = false; const refresh = deferred(); mock.refreshWait = refresh.wait; const control = retry();
    await act(async () => { control.click(); control.click(); }); await flush();
    expect(mock.invalidations).toHaveLength(2); expect(prepared()).toHaveLength(1);
    await act(async () => refresh.resolve()); await flush();
    expect(panel()!.textContent).toContain(available ? "access is ready" : "not ready for you yet");
  });
  it.each(["success", "failure"])("ignores an old actor's delayed %s and keeps the new actor pending", async outcome => {
    const old = deferred(); const current = deferred();
    mock.outcomes = [{ wait: old.wait, ...(outcome === "failure" ? { error: "Old actor failure" } : {}) }, { wait: current.wait }];
    await render(42); await render(43); expect(prepared()).toHaveLength(2);
    await act(async () => old.resolve()); await flush();
    expect(panel()!.textContent).toContain("Preparing your Social Media Academy access…");
    expect(panel()!.querySelector('[role="alert"]')).toBeNull(); expect(mock.invalidations).toHaveLength(0);
    await act(async () => current.resolve()); await flush(); expect(mock.invalidations).toHaveLength(1);
  });
  it("ignores an old actor's failed cache refresh after changing actor", async () => {
    const oldRefresh = deferred(); mock.refreshWait = oldRefresh.wait; mock.refreshError = true; await render(42);
    const current = deferred(); mock.outcomes = [{ wait: current.wait }]; mock.refreshWait = null; mock.refreshError = false;
    await render(43); await act(async () => oldRefresh.resolve()); await flush();
    expect(panel()!.textContent).toContain("Preparing your Social Media Academy access…"); expect(panel()!.querySelector('[role="alert"]')).toBeNull();
    await act(async () => current.resolve()); await flush(); expect(panel()!.textContent).toContain("access is ready");
  });
  it("does not invalidate or set component state when its pending request finishes after unmount", async () => {
    const request = deferred(); mock.outcomes = [{ wait: request.wait }]; await render();
    await act(async () => root.render(null)); await act(async () => request.resolve()); await flush();
    expect(mock.invalidations).toHaveLength(0); expect(container.textContent).toBe("");
  });
});

describe("real AcademyHome Social Media preparation gates", () => {
  it.each(["preview", "alreadyEnrolled", "ineligible", "error", "loading"])("does not mount preparation for %s", async mode => {
    if (mode === "preview") mock.isAgentView = true;
    if (mode === "alreadyEnrolled") mock.data[homePath] = homeData({ needsSocialMediaEnrollment: false, enrolments: [enrollment()] });
    if (mode === "ineligible") mock.data[homePath] = homeData({ hasSocialMediaAccess: false, needsSocialMediaEnrollment: false });
    if (mode === "error") mock.states[homePath] = { error: new Error("Synthetic read failure") };
    if (mode === "loading") mock.states[homePath] = { isLoading: true };
    await render(42, false, true); expect(panel()).toBeNull(); expect(prepared()).toHaveLength(0);
  });
  it("uses the learner identity returned by home, not the caller prop, and renders the enrolled course after refresh", async () => {
    mock.data[homePath] = homeData({ learnerId: 83 });
    mock.refreshedHome = homeData({ learnerId: 83, needsSocialMediaEnrollment: false, enrolments: [enrollment()] });
    await render(999, true, true); expect(prepared()).toHaveLength(1); expect(prepared()[0]!.input).toBeUndefined();
    expect(panel()).toBeNull(); expect(container.querySelector('a[href="/academy/course/700"]')).not.toBeNull();
    expect(container.textContent).toContain("Fictional Social Media course");
    expect(container.textContent).not.toContain("Academy Actions");
    expect(mock.queries.filter(query => query.path === actionPath).every(query => query.options.enabled === false)).toBe(true);
  });
  it("removes an unavailable preparation panel after the server refresh withdraws eligibility", async () => {
    mock.outcomes = [{ result: { available: false } }];
    mock.refreshedHome = homeData({ hasSocialMediaAccess: false, needsSocialMediaEnrollment: false });
    await render(42, false, true); expect(panel()).toBeNull(); expect(container.textContent).toContain("Your learning space is almost ready");
    expect(container.textContent).not.toContain("access is ready"); expect(prepared()).toHaveLength(1);
  });
  it("keeps SMA-only enrolled courses visible without enabling general Academy Actions", async () => {
    mock.data[homePath] = homeData({ needsSocialMediaEnrollment: false, enrolments: [enrollment()] });
    await render(42, false, true); expect(container.querySelector('a[href="/academy/course/700"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Academy Actions");
    expect(mock.queries.filter(query => query.path === actionPath).every(query => query.options.enabled === false)).toBe(true);
  });
  it("preserves existing core courses and Academy Actions when preparation fails", async () => {
    mock.data[homePath] = homeData({ hasAccess: true, enrolments: [enrollment(701, "Fictional Core Academy")] });
    mock.outcomes = [{ error: "Synthetic preparation failure" }]; await render(42, false, true);
    expect(panel()!.textContent).toContain("could not be prepared"); expect(container.querySelector('a[href="/academy/course/701"]')).not.toBeNull();
    expect(container.textContent).toContain("Fictional Core Academy"); expect(container.textContent).toContain("Academy Actions");
    expect(mock.queries.filter(query => query.path === actionPath).every(query => query.options.enabled === true)).toBe(true);
  });
  it("remounts once for a server learner change and ignores old learner completion", async () => {
    const old = deferred(); const current = deferred(); mock.outcomes = [{ wait: old.wait }, { wait: current.wait }];
    await render(42, false, true); mock.data[homePath] = homeData({ learnerId: 43 }); await render(42, false, true);
    await act(async () => old.resolve()); await flush(); expect(mock.invalidations).toHaveLength(0); expect(panel()!.textContent).toContain("Preparing your");
    mock.refreshedHome = homeData({ learnerId: 43, needsSocialMediaEnrollment: false, enrolments: [enrollment(702)] });
    await act(async () => current.resolve()); await flush(); expect(panel()).toBeNull(); expect(container.querySelector('a[href="/academy/course/702"]')).not.toBeNull();
  });
});
