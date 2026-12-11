// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { staffCallOutcomesInput, type StaffCallOutcomeRow, type StaffCallOutcomesResult } from "@shared/staff-call-outcomes";
import { addStaffWorkDays, createStaffWorkPeriod } from "@shared/staff-workload-periods";

const mock = vi.hoisted(() => ({
  user: { id: 9, role: "admin", isActive: true, mustChangePassword: false } as any,
  authLoading: false,
  hooks: [] as { path: string; input: any; actorId: number; actorRole: string }[],
  mutations: [] as string[],
  errors: {} as Record<string, any>,
  report: {} as any,
  detail: {} as any,
  echo: undefined as any,
  actorId: 9,
  loadReport: undefined as undefined | ((input: any) => Promise<any>),
  loadDetail: undefined as undefined | ((input: any) => Promise<any>),
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: mock.user, loading: mock.authLoading }) }));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any => new Proxy(() => undefined, {
    get: (_target, property: string) => {
      const path = parts.join(".");
      if (property === "useUtils") return () => ({ client: proxy() });
      if (property === "query") return async (input: any) => {
        mock.hooks.push({ path, input, actorId: mock.user.id, actorRole: mock.user.role });
        if (mock.errors[path]) throw mock.errors[path];
        if (path === "staffCalls.outcomes") {
          if (mock.loadReport) return mock.loadReport(input);
          return { ...mock.report, actorId: mock.actorId, selection: mock.echo ?? input };
        }
        if (path === "staffCalls.outcomeDetail") {
          if (mock.loadDetail) return mock.loadDetail(input);
          return mock.detail;
        }
        throw new Error(`Unexpected report RPC: ${path}`);
      };
      if (property === "useMutation") return () => { mock.mutations.push(path); throw new Error("Report must not mount mutations"); };
      if (property === "useQuery") return () => { throw new Error("Reports must use the real owned-query lifecycle, not shared hook caches"); };
      return proxy([...parts, property]);
    },
  });
  return { trpc: proxy() };
});
import StaffCallReports from "@/pages/admin/StaffCallReports";

const row = (extra: Partial<StaffCallOutcomeRow> = {}): StaffCallOutcomeRow => ({
  callId: 41, participantId: 101, agentId: 3, agentName: "Exact Agent", hostUserId: 9, hostName: "Host Nine",
  reasonKey: "business_review", reasonExplanation: null, format: "group",
  startAt: new Date("2026-07-01T10:00:00Z"), endAt: new Date("2026-07-01T10:30:00Z"), callStatus: "booked", participantStatus: "active",
  attendance: "attended", outcome: "follow_up_required", notesPreview: "Private assessment preview", summaryPreview: "Agreed next steps", sharedAt: null, missingReport: false,
  actions: [{ planId: 87, title: "Practice follow-up", instructions: "Full instructions: write a reflection and review it with your host.", planStatus: "draft", assignmentStatus: null, dueAt: new Date("2026-07-03T09:00:00Z"), overdue: false }],
  ...extra,
});
function detailFor(item: StaffCallOutcomeRow) {
  return {
    actorId: 9, asOf: new Date("2026-07-02T12:05:00Z"),
    call: { id: item.callId, hostUserId: item.hostUserId, hostName: item.hostName, reasonKey: item.reasonKey, reasonExplanation: item.reasonExplanation, startAt: item.startAt, endAt: item.endAt, status: item.callStatus },
    participant: { id: item.participantId, agentId: item.agentId, name: item.agentName, attendance: item.attendance, outcome: item.outcome, privateNotes: "FULL PRIVATE NOTES <script>secret()</script>", sharedSummary: "UNSHARED RECAP", sharedAt: null, status: item.participantStatus },
    history: [
      { id: 4, callId: item.callId, participantId: item.participantId, action: "private_record_saved", createdAt: new Date("2026-07-01T11:00:00Z"), beforeState: "BEFORE PRIVATE JSON", afterState: "AFTER PRIVATE JSON" },
      { id: 3, callId: item.callId, participantId: 102, action: "other_person_secret_action", createdAt: new Date(), beforeState: "OTHER BEFORE SECRET", afterState: "OTHER AFTER SECRET" },
      { id: 2, callId: item.callId, participantId: null, action: "rescheduled", createdAt: new Date("2026-06-30T11:00:00Z"), beforeState: "CALL BEFORE PRIVATE", afterState: { roster: "OTHER PRIVATE ROSTER" } },
      { id: 1, callId: 999, participantId: null, action: "OTHER_CALL_SECRET", createdAt: new Date(), beforeState: null, afterState: {} },
    ], historyTruncated: false,
  };
}
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function reportFor(input: any, actorId = mock.actorId, extra: any = {}) {
  return { ...mock.report, actorId, selection: input, ...extra };
}
let container: HTMLDivElement;
let root: Root;
async function settle(action: () => void = () => {}) { await act(async () => { action(); await new Promise(resolve => setTimeout(resolve, 0)); }); }
async function render() { await settle(() => root.render(React.createElement(StaffCallReports))); }
function buttons(text: string) { return Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(item => item.textContent?.trim() === text); }
function button(text: string) { const found = buttons(text)[0]; expect(found, text).toBeTruthy(); return found!; }
async function click(text: string, index = 0) { const found = buttons(text)[index]; expect(found, text).toBeTruthy(); await settle(() => found!.click()); }
function field(label: string) {
  const found = Array.from(container.querySelectorAll("label")).find(item => item.querySelector("span")?.textContent === label)?.querySelector<HTMLInputElement | HTMLSelectElement>("input,select");
  expect(found, label).toBeTruthy(); return found!;
}
async function change(label: string, value: string) {
  const element = field(label);
  await settle(() => {
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    if (!(element instanceof HTMLSelectElement)) element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function reportReads() { return mock.hooks.filter(item => item.path === "staffCalls.outcomes"); }
function detailReads() { return mock.hooks.filter(item => item.path === "staffCalls.outcomeDetail"); }
function lastInput() { return reportReads().at(-1)!.input; }
function drawer() { return document.querySelector<HTMLElement>('[role="dialog"]'); }
function text() { return document.body.textContent || ""; }
function assertReadOnly() {
  expect(mock.mutations).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
  expect(mock.hooks.every(item => ["staffCalls.outcomes", "staffCalls.outcomeDetail"].includes(item.path))).toBe(true);
}

beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mock.user = { id: 9, role: "admin", isActive: true, mustChangePassword: false };
  mock.actorId = 9; mock.authLoading = false; mock.hooks = []; mock.mutations = []; mock.errors = {}; mock.echo = undefined; mock.loadReport = undefined; mock.loadDetail = undefined;
  mock.report = {
    asOf: new Date("2026-07-02T12:00:00Z"), timezone: "Europe/London", staffChoices: [{ id: 9, name: "Host Nine" }, { id: 10, name: "Other Host" }],
    counts: { participants: 81, attended: 60, completed: 31, followUpRequired: 12, missingReports: 20, noShows: 8 }, total: 81, items: [row()], nextPage: 1,
  } satisfies Omit<StaffCallOutcomesResult, "actorId" | "selection">;
  mock.detail = detailFor(row());
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected live network request"); }));
  window.history.replaceState(null, "", "/admin/staff-call-reports");
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { assertReadOnly(); await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("authorization and owned private request boundaries", () => {
  it.each(["agent", "staff", "user", null])("does not mount private RPC reads for role %s", async role => {
    mock.user = role === null ? null : { ...mock.user, role };
    await render(); expect(mock.hooks).toEqual([]); expect(text()).toContain("Administrator reporting access required"); expect(text()).not.toContain("Private assessment");
  });
  it.each(["isActive", "mustChangePassword", "loading"])("withholds RPC reads when %s prevents authority", async condition => {
    if (condition === "loading") mock.authLoading = true;
    else mock.user[condition] = condition === "mustChangePassword";
    await render(); expect(mock.hooks).toEqual([]); expect(drawer()).toBeNull();
  });
  it("starts an independent B request for identical filters while A is pending and ignores late A", async () => {
    const a = deferred(); const b = deferred();
    mock.loadReport = () => mock.user.id === 9 ? a.promise : b.promise;
    await render(); const input = lastInput(); expect(reportReads()).toHaveLength(1); expect(text()).not.toContain("Private assessment");
    mock.user = { ...mock.user, id: 10 }; await render();
    expect(reportReads()).toHaveLength(2); expect(lastInput()).toEqual(input); expect(reportReads().map(item => item.actorId)).toEqual([9, 10]);
    await settle(() => a.resolve(reportFor(input, 9, { items: [row({ agentName: "A SECRET", notesPreview: "A PRIVATE" })] })));
    expect(text()).not.toMatch(/A SECRET|A PRIVATE|Private assessment/); expect(text()).toContain("Refreshing report");
    await settle(() => b.resolve(reportFor(input, 10, { items: [row({ agentName: "B Agent", notesPreview: "B private assessment" })], staffChoices: [{ id: 10, name: "B Host" }] })));
    expect(text()).toContain("B Agent"); expect(text()).toContain("B private assessment"); expect(text()).not.toContain("A SECRET"); expect(text()).not.toContain("Refreshing report");
  });
  it("starts a fresh same-ID role remount request and cannot accept a pre-role response", async () => {
    const before = deferred(); const after = deferred();
    mock.loadReport = () => mock.user.role === "admin" ? before.promise : after.promise;
    await render(); const input = lastInput();
    mock.user = { ...mock.user, role: "super_admin" }; await render();
    expect(reportReads()).toHaveLength(2); expect(lastInput()).toEqual(input); expect(reportReads().map(item => item.actorRole)).toEqual(["admin", "super_admin"]);
    await settle(() => after.resolve(reportFor(input, 9, { items: [row({ notesPreview: "POST ROLE PRIVATE" })] })));
    expect(text()).toContain("POST ROLE PRIVATE");
    await settle(() => before.resolve(reportFor(input, 9, { items: [row({ notesPreview: "PRE ROLE SECRET" })] })));
    expect(text()).toContain("POST ROLE PRIVATE"); expect(text()).not.toContain("PRE ROLE SECRET");
  });
  it("keys filters and drawers by actor/role and clears all private DOM on loss of authority", async () => {
    await render(); await change("Agent name", "Exact"); await click("View report"); expect(text()).toContain("FULL PRIVATE NOTES");
    const pending = deferred(); mock.loadReport = () => pending.promise;
    mock.user = { ...mock.user, role: "super_admin" }; await render();
    expect(drawer()).toBeNull(); expect(field("Agent name").value).toBe(""); expect(text()).not.toContain("Private assessment"); expect(text()).not.toContain("FULL PRIVATE NOTES"); expect(text()).not.toContain("Host Nine");
    await settle(() => pending.resolve(reportFor(lastInput()))); expect(text()).toContain("Exact Agent");
    mock.user = { ...mock.user, role: "agent" }; await render(); expect(text()).not.toContain("Exact Agent"); expect(drawer()).toBeNull();
  });
  it("shows a retryable verification error for a wrong actor echo", async () => {
    mock.actorId = 10; await render(); expect(text()).not.toContain("Private assessment"); expect(text()).not.toContain("Host Nine");
    expect(text()).toContain("could not be verified for this account and selection"); expect(container.querySelector('[role="alert"]')).toBeTruthy(); expect(text()).not.toContain("Refreshing report");
    mock.actorId = 9; await click("Retry report"); expect(reportReads()).toHaveLength(2); expect(text()).toContain("Private assessment");
  });
  it("strictly reparses every echoed selection key and retries mismatches without spinning", async () => {
    await render(); const input = lastInput();
    for (const patch of [{ page: 1 }, { search: "someone else" }, { agentId: 99 }, { attendance: "no_show" }, { hostUserId: 10 }, { reasonKey: "other" }, { focus: "missing" }, { limit: 50 }, { basis: "booked" }, { format: "group" }, { outcome: "completed" }, { rangeStart: "2026-01-01" }, { unknown: true }]) {
      mock.echo = { ...input, ...patch }; await click("Refresh report");
      expect(text(), JSON.stringify(patch)).not.toContain("Private assessment"); expect(text()).toContain("could not be verified"); expect(text()).not.toContain("Refreshing report");
      mock.echo = undefined; await click("Retry report"); expect(text()).toContain("Private assessment");
    }
    mock.echo = { rangeStart: input.rangeStart, rangeEnd: input.rangeEnd, basis: input.basis };
    await click("Refresh report"); expect(text()).toContain("Private assessment");
  });
});

describe("outcome-first list and whole-selection metrics", () => {
  it("defaults to a bounded London week RPC and shows server totals rather than page counts", async () => {
    await render(); const period = createStaffWorkPeriod("week");
    expect(lastInput()).toEqual(staffCallOutcomesInput.parse({ ...period, basis: "scheduled" }));
    expect(field("Through (London)").value).toBe(addStaffWorkDays(period.rangeEnd, -1));
    expect(text()).toContain("Call outcomes"); expect(text()).toContain("See what happened, what was discussed and what needs attention.");
    const totals = container.querySelector('[aria-label="Whole-selection totals"]')!;
    expect(totals.textContent).toContain("Participants81"); expect(totals.textContent).toContain("Completed31"); expect(totals.textContent).toContain("Follow-up required12"); expect(totals.textContent).toContain("Missing reports20"); expect(totals.textContent).toContain("No-shows8");
    expect(text()).toContain("81 selected participant records"); expect(container.querySelectorAll("tbody tr")).toHaveLength(1); expect(text()).toContain("before the quick-view filter"); expect(text()).toContain("Participants are not sessions or unique agents");
    expect(mock.hooks.map(item => item.path)).toEqual(["staffCalls.outcomes"]); expect(detailReads()).toEqual([]); expect(container.querySelector('a[href="/admin/staff-calls"]')).toBeTruthy();
    expect(container.querySelector('[role="region"][tabindex="0"] table')).toBeTruthy();
    expect(container.querySelectorAll('thead th[scope="col"]')).toHaveLength(8); expect(container.querySelector('tbody th[scope="row"]')).toBeTruthy();
    expect(text()).toContain("1 Jul 2026, 11:00"); expect(text()).toContain("Private notes");
  });
  it("uses fresh historical staff choices and never offers old names while a new selection is pending", async () => {
    mock.report.staffChoices.push({ id: 77, name: "Retained Historical Host" });
    await render(); expect(field("Staff member").textContent).toContain("Retained Historical Host");
    const pending = deferred(); mock.loadReport = () => pending.promise;
    await change("Staff member", "77"); const input = lastInput();
    expect(input.hostUserId).toBe(77); expect(field("Staff member").value).toBe("77"); expect(field("Staff member").textContent).toContain("Selected staff #77");
    expect(text()).not.toMatch(/Retained Historical Host|Host Nine|Other Host|Private assessment/);
    await settle(() => pending.resolve(reportFor(input, 9, { staffChoices: [{ id: 77, name: "Fresh Retained Host" }] })));
    expect(field("Staff member").textContent).toContain("Fresh Retained Host"); expect(field("Staff member").textContent).not.toContain("Selected staff"); expect(field("Staff member").value).toBe("77");
    expect(mock.hooks.every(item => item.path === "staffCalls.outcomes")).toBe(true);
  });
  it("keeps group participants separate and missing outcomes honest across cancellation and pending bookings", async () => {
    mock.report.items = [row({ outcome: null, attendance: "awaiting", missingReport: true, callStatus: "cancelled", actions: [], notesPreview: null, participantStatus: "cancelled" }), row({ participantId: 102, agentId: 4, agentName: "Second Agent", outcome: null, attendance: "awaiting", callStatus: "pending", actions: [], notesPreview: null })];
    await render(); const rows = Array.from(container.querySelectorAll("tbody tr"));
    expect(rows).toHaveLength(2); expect(rows.every(item => item.textContent?.includes("Group call #41"))).toBe(true);
    expect(rows[0].textContent).toContain("Call cancelled"); expect(rows[0].textContent).toContain("Invitation cancelled"); expect(rows[0].textContent).toContain("Missing report");
    expect(rows[1].textContent).toContain("Booking pending"); expect(rows.every(item => item.textContent?.includes("Not recorded"))).toBe(true);
    expect(rows.every(item => !item.textContent?.includes("Completed"))).toBe(true); expect(rows.every(item => item.textContent?.includes("No linked follow-up"))).toBe(true); expect(rows.every(item => !item.textContent?.includes("Private notes"))).toBe(true);
  });
  it("uses shared action labels without conflating drafts, plans, assignments and completed work", async () => {
    const action = row().actions[0];
    mock.report.items = [row({ actions: [action, { ...action, planId: 88, planStatus: "scheduled", title: "Scheduled task" }, { ...action, planId: 89, planStatus: "published", assignmentStatus: "review", title: "Review task" }, { ...action, planId: 90, planStatus: "published", assignmentStatus: "completed", title: "Done task" }, { ...action, planId: 91, planStatus: "published", assignmentStatus: null, title: "Unassigned published task" }] })];
    await render(); const list = container.querySelector("tbody")!.textContent!;
    expect(list).toContain("Draft · not assigned"); expect(list).toContain("Scheduled plan"); expect(list).toContain("In review"); expect(list).toContain("Completed"); expect(list).toContain("Published · no assignment recorded"); expect(list).toContain("Deadline 3 Jul 2026, 10:00");
  });
  it("escapes private previews and names as React text", async () => {
    mock.report.items = [row({ agentName: '<img src=x onerror="alert(1)">', notesPreview: "<script>preview()</script>", actions: [{ ...row().actions[0], title: "<svg onload=alert(1)>" }] })];
    await render(); expect(text()).toContain("<script>preview()</script>"); expect(container.querySelector("script,img,svg")).toBeNull();
  });
  it("hides rows, staff names and selected detail during refresh and after a failed refresh, then retries", async () => {
    await render(); await click("View report"); expect(text()).toContain("FULL PRIVATE NOTES");
    const pending = deferred(); mock.loadReport = () => pending.promise;
    await click("Refresh report"); expect(drawer()).toBeNull(); expect(text()).not.toMatch(/Private assessment|FULL PRIVATE NOTES|Host Nine|Participants81/); expect(text()).toContain("Refreshing report");
    await settle(() => pending.reject(new Error("INTERNAL secret")));
    expect(text()).not.toMatch(/Private assessment|FULL PRIVATE NOTES|Host Nine|INTERNAL secret/); expect(text()).toContain("Previously loaded data is not shown"); expect(drawer()).toBeNull();
    mock.loadReport = undefined; mock.report = { ...mock.report, items: [], total: 0, nextPage: null };
    await click("Retry report"); expect(reportReads()).toHaveLength(3); expect(text()).toContain("No call outcomes match this selection"); expect(button("Next page").disabled).toBe(true);
  });
  it("shows a safe initial RPC error and does not leak diagnostics", async () => {
    mock.errors["staffCalls.outcomes"] = new Error("PRIVATE INTERNAL diagnostic");
    await render(); expect(text()).toContain("Call outcomes unavailable"); expect(text()).not.toMatch(/PRIVATE INTERNAL|Private assessment|Host Nine/);
    mock.errors = {}; await click("Retry report"); expect(text()).toContain("Private assessment");
  });
});

describe("server focus, filters and pagination", () => {
  it("changes server focus, resets pages and keeps selection totals independent", async () => {
    await render(); await click("Next page"); expect(lastInput().page).toBe(1); expect(button("Previous page").disabled).toBe(false);
    await click("Previous page"); expect(lastInput().page).toBe(0);
    for (const [label, focus] of [["Follow-up required", "follow_up"], ["Missing reports", "missing"], ["No-shows", "no_show"], ["All", "all"]]) {
      await click("Next page"); await click(label); expect(lastInput()).toMatchObject({ focus, page: 0, limit: 25 }); expect(button(label).getAttribute("aria-pressed")).toBe("true"); expect(text()).toContain("Participants81");
    }
  });
  it("resets pagination for every full filter and sends only parsed server filters", async () => {
    await render();
    // Keep custom dates within the currently selected range before widening it.
    const start = addStaffWorkDays(field("From (London)").value, -1);
    for (const [label, value, expected] of [["Staff member", "10", { hostUserId: 10 }], ["Agent name", "  Exact  ", { search: "Exact" }], ["Recorded outcome", "completed", { outcome: "completed" }], ["Attendance", "no_show", { attendance: "no_show" }], ["Call reason", "other", { reasonKey: "other" }], ["From (London)", start, { rangeStart: start }], ["Through (London)", start, { rangeEnd: addStaffWorkDays(start, 1) }]] as const) {
      await click("Next page"); await change(label, value); expect(lastInput()).toMatchObject({ page: 0, ...expected });
    }
    await click("Next page"); await click("This month"); expect(lastInput()).toMatchObject({ ...createStaffWorkPeriod("month"), page: 0 });
    await click("Next page"); await click("This week"); expect(lastInput()).toMatchObject({ ...createStaffWorkPeriod("week"), page: 0 });
    await click("Next page"); await click("Custom dates"); expect(lastInput().page).toBe(0);
  });
  it("invalid dates start no RPC, hide rows and remove the selected drawer", async () => {
    await render(); await click("View report"); expect(drawer()).toBeTruthy(); const before = reportReads().length;
    await change("Through (London)", "2020-01-01");
    expect(reportReads()).toHaveLength(before); expect(drawer()).toBeNull(); expect(text()).not.toContain("FULL PRIVATE NOTES"); expect(text()).not.toContain("Private assessment"); expect(text()).toContain("Choose valid From and Through dates");
  });
  it("discards a pending earlier selection after filters change", async () => {
    const first = deferred(); const second = deferred();
    mock.loadReport = input => input.search ? second.promise : first.promise;
    await render(); const oldInput = lastInput(); await change("Agent name", "New"); const newInput = lastInput();
    await settle(() => second.resolve(reportFor(newInput, 9, { items: [row({ agentName: "New Agent" })] })));
    await settle(() => first.resolve(reportFor(oldInput, 9, { items: [row({ agentName: "OLD FILTER SECRET" })] })));
    expect(text()).toContain("New Agent"); expect(text()).not.toContain("OLD FILTER SECRET"); expect(reportReads()).toHaveLength(2);
  });
});

describe("one selected accessible read-only report", () => {
  it("reads only one selected tuple once and renders its participant and safe retained history", async () => {
    await render(); expect(detailReads()).toEqual([]); await click("View report");
    expect(detailReads().map(({ path, input }) => ({ path, input }))).toEqual([{ path: "staffCalls.outcomeDetail", input: { callId: 41, participantId: 101, agentId: 3 } }]);
    expect(drawer()).toBeTruthy(); expect(drawer()!.getAttribute("aria-labelledby")).toBeTruthy(); expect(drawer()!.contains(document.activeElement)).toBe(true);
    expect(drawer()!.textContent).toContain("FULL PRIVATE NOTES <script>secret()</script>"); expect(drawer()!.querySelector("script")).toBeNull(); expect(text()).not.toMatch(/other person secret action|BEFORE PRIVATE JSON|AFTER PRIVATE JSON|OTHER BEFORE SECRET|OTHER AFTER SECRET|CALL BEFORE PRIVATE|OTHER PRIVATE ROSTER|OTHER_CALL_SECRET/);
    expect(text()).toContain("private record saved"); expect(text()).toContain("rescheduled"); expect(text()).toContain("Not shared with this agent"); expect(text()).toContain("Unshared draft recap");
    expect(text()).toContain(row().actions[0].instructions); expect(text()).toContain("Draft · not assigned"); expect(text()).toContain("status as of 2 Jul 2026, 13:00"); expect(drawer()!.querySelector('a[href="/admin/staff-calls?callId=41"]')).toBeTruthy(); expect(drawer()!.querySelector("input,textarea,select")).toBeNull();
    await render(); expect(detailReads()).toHaveLength(1); expect(reportReads()).toHaveLength(1);
  });
  it("closing preserves filters and page, removes private DOM and returns focus; Escape also closes", async () => {
    await render(); await change("Agent name", "Exact"); await click("Next page"); const trigger = button("View report"); trigger.focus(); await click("View report"); await click("Close report");
    await settle(); // Radix restores focus in its close-autofocus timer after the portal unmounts.
    expect(drawer()).toBeNull(); expect(text()).not.toContain("FULL PRIVATE NOTES"); expect(field("Agent name").value).toBe("Exact"); expect(lastInput().page).toBe(1); expect(document.activeElement).toBe(trigger);
    await click("View report"); expect(detailReads()).toHaveLength(2);
    await settle(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(drawer()).toBeNull(); expect(field("Agent name").value).toBe("Exact"); expect(lastInput().page).toBe(1);
  });
  it("supports missing notes, explicitly shared recap and absent follow-up without assumptions", async () => {
    mock.report.items = [row({ outcome: null, actions: [] })]; mock.detail = detailFor(mock.report.items[0]); Object.assign(mock.detail.participant, { privateNotes: null, sharedSummary: "Explicitly shared recap", sharedAt: new Date("2026-07-01T12:00:00Z") });
    await render(); await click("View report"); expect(drawer()!.textContent).toContain("No internal notes recorded"); expect(drawer()!.textContent).toContain("Not recorded"); expect(drawer()!.textContent).toContain("No linked follow-up"); expect(drawer()!.textContent).toContain("Shared with this agent on 1 Jul 2026, 13:00"); expect(drawer()!.textContent).not.toContain("Unshared draft recap");
  });
  it("reports truncated matching history honestly and does not claim truncation for complete history", async () => {
    mock.detail.historyTruncated = true; await render(); await click("View report");
    expect(drawer()!.textContent).toContain("Only the latest 100 matching retained events are shown"); expect(drawer()!.textContent).toContain("Earlier matching history is not included");
    await click("Close report"); mock.detail.historyTruncated = false; mock.detail.history = []; await click("View report");
    expect(drawer()!.textContent).not.toContain("latest 100"); expect(drawer()!.textContent).toContain("No retained history is available");
  });
  it.each(["wrong actor", "wrong call", "wrong participant", "wrong agent", "error"])("withholds all private detail for %s and retry works", async mismatch => {
    if (mismatch === "wrong actor") mock.detail.actorId = 999;
    if (mismatch === "wrong call") mock.detail.call.id = 999;
    if (mismatch === "wrong participant") mock.detail.participant.id = 999;
    if (mismatch === "wrong agent") mock.detail.participant.agentId = 999;
    if (mismatch === "error") mock.errors["staffCalls.outcomeDetail"] = new Error("secret diagnostic");
    await render(); await click("View report"); expect(drawer()).toBeTruthy(); expect(drawer()!.textContent).not.toMatch(/FULL PRIVATE NOTES|UNSHARED RECAP|Practice follow-up|Host Nine|secret diagnostic/); expect(drawer()!.querySelector('[role="alert"]')).toBeTruthy(); expect(detailReads()).toHaveLength(1);
    mock.errors = {}; mock.detail = detailFor(row()); await click("Retry call report"); expect(drawer()!.textContent).toContain("FULL PRIVATE NOTES"); expect(detailReads()).toHaveLength(2);
  });
  it.each(["filter", "error", "refreshing", "lost", "echo"])("removes the drawer on report %s", async state => {
    await render(); await click("View report"); expect(text()).toContain("FULL PRIVATE NOTES");
    if (state === "filter") await change("Agent name", "Different");
    if (state === "error") { mock.errors["staffCalls.outcomes"] = new Error("revoked"); await click("Refresh report"); }
    if (state === "refreshing") { mock.loadReport = () => deferred().promise; await click("Refresh report"); }
    if (state === "lost") { mock.report = { ...mock.report, items: [] }; await click("Refresh report"); }
    if (state === "echo") { mock.echo = { ...lastInput(), agentId: 999 }; await click("Refresh report"); }
    expect(drawer()).toBeNull(); expect(text()).not.toContain("FULL PRIVATE NOTES");
  });
  it("discards a pending detail response after close and never paints it under a new tuple", async () => {
    const first = deferred(); const second = deferred(); mock.loadDetail = input => input.callId === 41 ? first.promise : second.promise;
    await render(); await click("View report"); expect(drawer()!.textContent).toContain("Loading the selected call report"); expect(text()).not.toContain("FULL PRIVATE NOTES");
    await click("Close report");
    const newRow = row({ callId: 42, participantId: 103, agentId: 5, agentName: "New agent" }); mock.report = { ...mock.report, items: [newRow] };
    await click("Refresh report"); await click("View report"); expect(drawer()!.textContent).toContain("Loading the selected call report");
    await settle(() => first.resolve(mock.detail)); expect(text()).not.toContain("FULL PRIVATE NOTES"); expect(drawer()!.textContent).toContain("Loading the selected call report");
    const newDetail = detailFor(newRow); newDetail.participant.privateNotes = "NEW TUPLE PRIVATE";
    await settle(() => second.resolve(newDetail)); expect(drawer()!.textContent).toContain("NEW TUPLE PRIVATE"); expect(text()).not.toContain("FULL PRIVATE NOTES");
    expect(detailReads().map(item => item.input)).toEqual([{ callId: 41, participantId: 101, agentId: 3 }, { callId: 42, participantId: 103, agentId: 5 }]);
  });
});
