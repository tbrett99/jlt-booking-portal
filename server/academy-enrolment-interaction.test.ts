// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "wouter";

// Render the real page, navigation, learner manager and UI controls. Only tRPC
// transport/cache and toast side effects are synthetic; no app/server is started.
const coursesPath = "academy.admin.courses";
const agentsPath = "academy.admin.enrolmentAgents";
const enrolPath = "academy.admin.enroll";
const mock = vi.hoisted(() => ({
  data: {} as Record<string, any>,
  queryState: {} as Record<string, any>,
  queries: [] as { path: string; input: any }[],
  refetches: [] as string[],
  retry: {} as Record<string, { data: any; state: any }>,
  calls: [] as { path: string; input: any }[],
  invalidations: [] as string[],
  waitFor: {} as Record<string, Promise<void>>,
  reject: {} as Record<string, string>,
  fetch: vi.fn(), error: vi.fn(), success: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: mock.success, error: mock.error } }));
vi.mock("@/lib/trpc", async () => {
  const react = await import("react");
  const node = (path = ""): any => new Proxy({}, {
    get: (_target, key: string) => {
      if (key === "useUtils") return () => node("utils");
      if (key === "invalidate") return async () => { mock.invalidations.push(path); };
      if (key === "useQuery") return (input: any) => {
        const [, setRevision] = react.useState(0);
        mock.queries.push({ path, input });
        return { data: mock.data[path], isLoading: false, isError: false,
          error: null, isFetching: false, ...mock.queryState[path],
          refetch: async () => {
            mock.refetches.push(path);
            if (mock.retry[path]) {
              mock.data[path] = mock.retry[path]!.data;
              mock.queryState[path] = mock.retry[path]!.state;
              setRevision(current => current + 1);
            }
          } };
      };
      if (key === "useMutation") return (options: any = {}) => {
        const [isPending, setPending] = react.useState(false);
        const mutateAsync = async (input: any) => {
          mock.calls.push({ path, input: structuredClone(input) });
          setPending(true);
          try {
            await mock.waitFor[path];
            if (mock.reject[path]) throw new Error(mock.reject[path]);
            const result = { created: true };
            await options.onSuccess?.(result, input);
            return result;
          } catch (failure) {
            options.onError?.(failure);
            throw failure;
          } finally {
            setPending(false);
            options.onSettled?.();
          }
        };
        return { isPending, mutateAsync,
          mutate: (input: any) => { void mutateAsync(input).catch(() => undefined); } };
      };
      return node(path ? `${path}.${key}` : key);
    },
  });
  return { trpc: node() };
});
import AdminAcademyProgressInsights from "../client/src/pages/admin/AdminAcademyProgressInsights";

function coursesFixture() {
  return [
    { id: 7, title: "Social Media Academy", status: "published" },
    { id: 8, title: "Private draft", status: "draft" },
    { id: 9, title: "Archived training", status: "archived" },
    { id: 10, title: "Another published course", status: "published" },
  ];
}
function agentsFixture() {
  // Existing client eligibility is role-only. Do not invent lifecycle fields.
  return [
    { id: 42, name: "Existing synthetic agent", email: "existing@example.test", role: "agent" },
    { id: 43, name: "New synthetic agent", email: "new@example.test", role: "agent" },
    { id: 44, name: "Synthetic administrator", email: "admin@example.test", role: "admin" },
  ];
}
function insightsFixture() {
  return { metrics: {
    enrolments: { total: 0, uniqueLearners: 0, assigned: 0, inProgress: 0, completed: 0, waived: 0 },
    due: { overdue: 0, dueSoon: 0, dueSoonDays: 7 },
    inactivity: { inactive7Plus: 0, inactive14Plus: 0, inactive30Plus: 0, noRecordedActivity: 0 },
    assessments: { awaitingMarking: 0, feedbackPending: 0, supportLocks: 0 },
    activeTime: { totalSeconds: 0, averageSecondsPerRecordedLearner: 0, recordedLearners: 0 },
  }, learners: [], curriculum: { lessons: [], questions: [] } };
}
let root: Root;
let container: HTMLDivElement;
async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
}
async function render() {
  await act(async () => root.render(React.createElement(Route, {
    path: "/admin/academy/insights", component: AdminAcademyProgressInsights,
  })));
  await flush();
}
function button(text: string, scope: ParentNode = container) {
  const matches = [...scope.querySelectorAll<HTMLButtonElement>("button")]
    .filter(item => item.textContent?.trim() === text);
  expect(matches, text).toHaveLength(1);
  return matches[0]!;
}
function panel() {
  const heading = [...container.querySelectorAll("h2")].find(item => item.textContent === "Enrol an agent");
  expect(heading).toBeTruthy();
  return heading!.closest("section")!;
}
function select(id: string) {
  const control = container.querySelector<HTMLSelectElement>(`#${id}`);
  expect(control, id).not.toBeNull();
  return control!;
}
async function click(control: HTMLButtonElement) {
  await act(async () => control.click()); await flush();
}
async function change(control: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const prototype = control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(control, value);
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  await flush();
}
async function open() { await render(); await click(button("Learners0")); }
async function choose(agentId = "42", courseId = "7") {
  await change(select("academy-enrol-course"), courseId);
  await change(select("academy-enrol-agent"), agentId);
}
function enrolCalls() { return mock.calls.filter(item => item.path === enrolPath); }
function waitForEnrolment() {
  let resolve!: () => void;
  mock.waitFor[enrolPath] = new Promise<void>(done => { resolve = done; });
  return async () => { await act(async () => resolve()); await flush(); };
}
async function injectSelection(control: HTMLSelectElement, value: string) {
  const option = document.createElement("option"); option.value = value; option.textContent = "Synthetic stale option";
  control.appendChild(option);
  await change(control, value);
  option.remove();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", mock.fetch);
  mock.fetch.mockImplementation(() => { throw new Error("Network forbidden in offline enrolment interaction tests"); });
  mock.data = { [coursesPath]: coursesFixture(), [agentsPath]: agentsFixture(),
    "academy.admin.insights": insightsFixture(), "academy.admin.markingQueue": [],
    "academy.admin.documentMarkingQueue": [], "academy.admin.supportQueue": [] };
  mock.queryState = {}; mock.queries = []; mock.refetches = []; mock.retry = {};
  mock.calls = []; mock.invalidations = []; mock.waitFor = {}; mock.reject = {};
  window.history.replaceState(null, "", "/admin/academy/insights");
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  expect(mock.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("real Academy enrolment interaction", () => {
  it("keeps enrolment disabled without selections and offers only published courses and agent roles", async () => {
    await open();
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    expect(select("academy-enrol-course").value).toBe("");
    expect([...select("academy-enrol-course").options].map(item => item.value)).toEqual(["", "7", "10"]);
    expect([...select("academy-enrol-agent").options].map(item => item.value)).toEqual(["", "42", "43"]);
    expect(panel().className).toContain("bg-secondary");
    expect(panel().querySelector(".grid")!.className).toContain("min-w-0");
    await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]);
  });

  it("requires both a valid published course and an agent", async () => {
    await open(); await change(select("academy-enrol-course"), "7");
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    await change(select("academy-enrol-course"), ""); await change(select("academy-enrol-agent"), "42");
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]);
  });

  it.each(["42", "43"])("submits numeric IDs and a null optional date for valid agent %s", async agentId => {
    await open(); await choose(agentId);
    expect(button("Enrol agent", panel()).disabled).toBe(false);
    await click(button("Enrol agent", panel()));
    expect(enrolCalls()).toEqual([{ path: enrolPath, input: { agentId: Number(agentId), courseId: 7, dueDate: null } }]);
    expect(mock.success).toHaveBeenCalledWith("Agent enrolled");
    expect(mock.invalidations).toContain("utils.academy.admin.insights");
    expect(select("academy-insights-course").value).toBe("");
  });

  it("submits the deliberate optional completion date without changing analytics selection", async () => {
    await open(); await change(select("academy-insights-course"), "8"); await choose();
    await change(container.querySelector<HTMLInputElement>("#academy-enrol-due-date")!, "2027-01-20");
    await click(button("Enrol agent", panel()));
    expect(enrolCalls()[0]!.input).toEqual({ agentId: 42, courseId: 7, dueDate: new Date("2027-01-20T12:00:00") });
    expect(select("academy-insights-course").value).toBe("8");
    expect(mock.queries).toContainEqual({ path: "academy.admin.insights", input: { courseId: 8 } });
  });

  it.each(["8", "9", "7"])("global analytics course %s cannot enable a blank enrolment selector", async courseId => {
    await open(); await change(select("academy-insights-course"), courseId);
    await change(select("academy-enrol-agent"), "42");
    expect(select("academy-enrol-course").value).toBe("");
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]);
    expect(mock.queries).toContainEqual({ path: "academy.admin.insights", input: { courseId: Number(courseId) } });
  });

  it("keeps an explicit published enrolment selection independent of a later draft analytics filter", async () => {
    await open(); await choose(); await change(select("academy-insights-course"), "8");
    expect(select("academy-enrol-course").value).toBe("7");
    expect(panel().querySelector("p .font-semibold")?.textContent).toBe("Social Media Academy");
    expect(button("Enrol agent", panel()).disabled).toBe(false);
    await click(button("Enrol agent", panel())); expect(enrolCalls()[0]!.input.courseId).toBe(7);
  });

  it.each(["draft", "archived", "removed"])("blanks and guards a selected published course when it becomes %s", async status => {
    await open(); await choose();
    mock.data[coursesPath] = status === "removed" ? coursesFixture().filter(item => item.id !== 7)
      : coursesFixture().map(item => item.id === 7 ? { ...item, status } : item);
    await render();
    expect(select("academy-enrol-course").value).toBe("");
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    expect(panel().querySelector("p .font-semibold")).toBeNull();
    await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]);
  });

  it.each(["8", "9", "999", "NaN", "0"])("rejects a stale or forged enrolment course option %s", async courseId => {
    await open(); await change(select("academy-enrol-agent"), "42");
    await injectSelection(select("academy-enrol-course"), courseId);
    expect(select("academy-enrol-course").value).toBe("");
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]);
  });

  it.each(["44", "999", "NaN"])("rejects an agent ID %s outside the current agent-role options", async agentId => {
    await open(); await change(select("academy-enrol-course"), "7");
    await injectSelection(select("academy-enrol-agent"), agentId);
    expect(select("academy-enrol-agent").value).toBe("");
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]);
  });

  it("guards a selected agent removed from the latest options", async () => {
    await open(); await choose(); mock.data[agentsPath] = agentsFixture().filter(item => item.id !== 42);
    await render(); expect(select("academy-enrol-agent").value).toBe("");
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]);
  });

  it("prevents same-tick and pending duplicate submissions and freezes enrolment controls", async () => {
    await open(); await choose(); const release = waitForEnrolment(); const submit = button("Enrol agent", panel());
    await act(async () => { submit.click(); submit.click(); }); await flush();
    expect(enrolCalls()).toHaveLength(1);
    expect(button("Enrolling…", panel()).disabled).toBe(true);
    expect(select("academy-enrol-course").disabled).toBe(true);
    expect(select("academy-enrol-agent").disabled).toBe(true);
    expect(container.querySelector<HTMLInputElement>("#academy-enrol-due-date")!.disabled).toBe(true);
    await click(button("Enrolling…", panel())); expect(enrolCalls()).toHaveLength(1);
    await release(); expect(button("Enrol agent", panel()).disabled).toBe(false);
  });

  it("surfaces mutation failure and allows a deliberate retry after settlement", async () => {
    await open(); await choose(); mock.reject[enrolPath] = "Synthetic enrolment rejected";
    await click(button("Enrol agent", panel())); expect(mock.error).toHaveBeenCalledWith("Synthetic enrolment rejected");
    expect(mock.success).not.toHaveBeenCalled(); expect(button("Enrol agent", panel()).disabled).toBe(false);
    delete mock.reject[enrolPath]; await click(button("Enrol agent", panel()));
    expect(enrolCalls()).toHaveLength(2); expect(mock.success).toHaveBeenCalledWith("Agent enrolled");
  });
});

describe("real Academy enrolment query states", () => {
  it("shows course loading rather than a false empty published-course list", async () => {
    delete mock.data[coursesPath]; mock.queryState[coursesPath] = { isLoading: true };
    await open();
    expect(panel().textContent).toContain("Loading published Academy courses…");
    expect(panel().textContent).not.toContain("No published Academy courses are ready for enrolment.");
    expect(panel().textContent).not.toContain("0 published courses available");
    expect(panel().querySelector("#academy-enrol-course")).toBeNull();
    expect(select("academy-insights-course").disabled).toBe(true); expect(enrolCalls()).toEqual([]);
  });

  it("shows a course error with a working retry instead of a false empty list", async () => {
    delete mock.data[coursesPath]; mock.queryState[coursesPath] = { isError: true, error: new Error("Synthetic course failure") };
    await open();
    expect(panel().querySelector('[role="alert"]')!.textContent).toContain("Academy courses could not be loaded.");
    expect(panel().textContent).not.toContain("No published Academy courses are ready for enrolment.");
    mock.retry[coursesPath] = { data: coursesFixture(), state: {} };
    await click(button("Retry courses", panel()));
    expect(mock.refetches).toEqual([coursesPath]);
    expect(panel().querySelector('[role="alert"]')).toBeNull();
    expect(select("academy-enrol-course").value).toBe("");
    await choose(); await click(button("Enrol agent", panel())); expect(enrolCalls()).toHaveLength(1);
  });

  it.each([{ courses: [] }, { courses: [{ id: 8, title: "Private draft", status: "draft" }] }])("explains a genuinely empty published-course list %#", async ({ courses }) => {
    mock.data[coursesPath] = courses; await open();
    expect(panel().textContent).toContain("No published Academy courses are ready for enrolment.");
    expect(panel().textContent).toContain("Draft courses remain private and cannot be assigned.");
    expect(panel().querySelector('[role="alert"]')).toBeNull();
    expect(panel().querySelector('[role="status"]')).toBeNull();
    expect(panel().querySelector("#academy-enrol-course")).toBeNull(); expect(enrolCalls()).toEqual([]);
  });

  it("shows agent loading and disables enrolment rather than claiming no agents exist", async () => {
    delete mock.data[agentsPath]; mock.queryState[agentsPath] = { isLoading: true }; await open();
    await change(select("academy-enrol-course"), "7");
    expect(panel().textContent).toContain("Loading agents for enrolment…");
    expect(panel().textContent).not.toContain("No agents are available for enrolment.");
    expect(select("academy-enrol-agent").disabled).toBe(true);
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]);
  });

  it("shows an agent error with a working retry rather than claiming no agents exist", async () => {
    delete mock.data[agentsPath]; mock.queryState[agentsPath] = { isError: true, error: new Error("Synthetic agent failure") };
    await open(); await change(select("academy-enrol-course"), "7");
    expect(panel().querySelector('[role="alert"]')!.textContent).toContain("Agents could not be loaded.");
    expect(panel().textContent).not.toContain("No agents are available for enrolment.");
    expect(select("academy-enrol-agent").disabled).toBe(true);
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    mock.retry[agentsPath] = { data: agentsFixture(), state: {} };
    await click(button("Retry agents", panel())); expect(mock.refetches).toEqual([agentsPath]);
    expect(panel().querySelector('[role="alert"]')).toBeNull(); expect(select("academy-enrol-agent").disabled).toBe(false);
    await change(select("academy-enrol-agent"), "43"); await click(button("Enrol agent", panel()));
    expect(enrolCalls()[0]!.input).toEqual({ agentId: 43, courseId: 7, dueDate: null });
  });

  it("distinguishes a successful empty agent-role list from loading and error", async () => {
    mock.data[agentsPath] = agentsFixture().filter(item => item.role !== "agent"); await open();
    expect(panel().textContent).toContain("No agents are available for enrolment.");
    expect(panel().querySelector('[role="status"]')).toBeNull(); expect(panel().querySelector('[role="alert"]')).toBeNull();
    expect([...select("academy-enrol-agent").options].map(item => item.value)).toEqual([""]);
    expect(button("Enrol agent", panel()).disabled).toBe(true); expect(enrolCalls()).toEqual([]);
  });

  it.each([coursesPath, agentsPath])("blocks stale selected data on an error in %s", async path => {
    await open(); await choose(); mock.queryState[path] = { isError: true, error: new Error("Synthetic stale-query failure") };
    await render();
    expect(panel().querySelector('[role="alert"]')).not.toBeNull();
    const submit = [...panel().querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === "Enrol agent");
    if (submit) { expect(submit.disabled).toBe(true); await click(submit); }
    expect(enrolCalls()).toEqual([]);
  });
});


describe("real wouter Academy insights enrolment presets", () => {
  async function route(search: string) {
    await act(async () => window.history.pushState(null, "", `/admin/academy/insights${search}`));
    await render();
  }
  function analyticsUnfiltered() {
    expect(select("academy-insights-course").value).toBe("");
    expect(mock.queries.filter(query => query.path === "academy.admin.insights").every(query => query.input === undefined)).toBe(true);
  }
  function riskControl() {
    const item = [...container.querySelectorAll<HTMLSelectElement>("select")].find(control => [...control.options].some(option => option.text === "Inactive / no activity"));
    expect(item).toBeTruthy(); return item!;
  }
  it("opens Learners and preselects only the published enrolment course without narrowing analytics", async () => {
    await route("?enrolCourseId=7");
    expect(panel()).toBeTruthy(); expect(button("Learners0").className).toContain("bg-primary");
    expect(select("academy-enrol-course").value).toBe("7"); analyticsUnfiltered();
    expect(button("Enrol agent", panel()).disabled).toBe(true);
    expect(mock.queries.some(query => query.path === agentsPath)).toBe(true);
    expect(mock.queries.some(query => query.path === "users.listAgents")).toBe(false);
    await change(select("academy-enrol-agent"), "42"); await click(button("Enrol agent", panel()));
    expect(enrolCalls()).toEqual([{ path: enrolPath, input: { agentId: 42, courseId: 7, dueDate: null } }]); analyticsUnfiltered();
  });
  it.each(["", "0", "-7", "7.0", "7e0", "07", "NaN", "Infinity", "7abc", " 7", "9007199254740992"])("does not accept malformed/nonpositive preset %j", async value => {
    await route(`?enrolCourseId=${encodeURIComponent(value)}`);
    expect(container.querySelector("#academy-enrol-course")).toBeNull(); await click(button("Learners0"));
    expect(select("academy-enrol-course").value).toBe(""); await change(select("academy-enrol-agent"), "42");
    expect(button("Enrol agent", panel()).disabled).toBe(true); await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]); analyticsUnfiltered();
  });
  it.each(["8", "9", "999"])("opens Learners but rejects draft, archived or missing course preset %s", async courseId => {
    await route(`?enrolCourseId=${courseId}`); expect(panel()).toBeTruthy();
    expect(select("academy-enrol-course").value).toBe(""); await change(select("academy-enrol-agent"), "42");
    expect(button("Enrol agent", panel()).disabled).toBe(true); await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]); analyticsUnfiltered();
  });
  it.each(["draft", "archived", "removed"])("clears a route-preselected course if refreshed data makes it %s", async status => {
    await route("?enrolCourseId=7"); await change(select("academy-enrol-agent"), "42");
    mock.data[coursesPath] = status === "removed" ? coursesFixture().filter(course => course.id !== 7) : coursesFixture().map(course => course.id === 7 ? { ...course, status } : course);
    await render(); expect(select("academy-enrol-course").value).toBe(""); expect(button("Enrol agent", panel()).disabled).toBe(true);
    await click(button("Enrol agent", panel())); expect(enrolCalls()).toEqual([]); analyticsUnfiltered();
  });
  it("responds to real route changes and cannot retain a prior course preset", async () => {
    await route("?enrolCourseId=7"); expect(select("academy-enrol-course").value).toBe("7");
    await route("?enrolCourseId=10"); expect(select("academy-enrol-course").value).toBe("10");
    await route("?enrolCourseId=8"); expect(select("academy-enrol-course").value).toBe("");
    await route(""); expect(container.querySelector("#academy-enrol-course")).toBeNull(); analyticsUnfiltered();
  });
  it.each(["inactive", "overdue"])("preserves the HQ %s filter alongside an enrolment preset without changing query parameters", async attention => {
    await route(`?attention=${attention}&enrolCourseId=7&origin=fictionalHQ`);
    expect(select("academy-enrol-course").value).toBe("7"); expect(riskControl().value).toBe(attention);
    expect(window.location.search).toBe(`?attention=${attention}&enrolCourseId=7&origin=fictionalHQ`); analyticsUnfiltered();
  });
  it("preserves the existing HQ marking assessment destination when there is no enrolment preset", async () => {
    await route("?attention=marking&origin=fictionalHQ");
    expect(button("Assessments & support0").className).toContain("bg-primary"); expect(container.querySelector("#academy-enrol-course")).toBeNull();
    expect(window.location.search).toBe("?attention=marking&origin=fictionalHQ"); analyticsUnfiltered();
  });
  it("prioritizes explicit enrolment entry over marking while retaining the HQ URL", async () => {
    await route("?attention=marking&enrolCourseId=7"); expect(panel()).toBeTruthy(); expect(select("academy-enrol-course").value).toBe("7");
    expect(riskControl().value).toBe("all"); expect(window.location.search).toBe("?attention=marking&enrolCourseId=7"); analyticsUnfiltered();
  });
});
