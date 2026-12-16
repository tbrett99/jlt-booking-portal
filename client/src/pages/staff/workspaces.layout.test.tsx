// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

const mock = vi.hoisted(() => ({
  user: {
    id: 9,
    role: "agent",
    name: "Synthetic Staff",
    isActive: true,
    portalStatus: "active",
    mustChangePassword: false,
  } as any,
  data: {} as Record<string, any>,
  errors: {} as Record<string, any>,
  hooks: [] as { path: string; enabled: boolean; input: any }[],
  mutations: [] as { path: string; input: any }[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mock.user, loading: false, logout: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/trpc", async () => {
  const react = await import("react");
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, property: string) => {
        const path = parts.join(".");
        if (property === "useQuery")
          return (input: any, options: any = {}) => {
            mock.hooks.push({
              path,
              input,
              enabled: options.enabled !== false,
            });
            return {
              data: mock.data[path],
              error: mock.errors[path] ?? null,
              isLoading: false,
              isFetching: false,
              refetch: vi.fn(async () => undefined),
            };
          };
        if (property === "useMutation")
          return (options: any = {}) => {
            const [error, setError] = react.useState<any>(null);
            const mutateAsync = async (input: any) => {
              mock.mutations.push({ path, input });
              const result = { id: 31, success: true, created: 1 };
              await options.onSuccess?.(result);
              return result;
            };
            return {
              isPending: false,
              error,
              reset: () => setError(null),
              mutateAsync,
              mutate: (input: any) => void mutateAsync(input),
            };
          };
        if (property === "useUtils") return () => proxy(["utils"]);
        if (property === "invalidate") return vi.fn(async () => undefined);
        return proxy([...parts, property]);
      },
    });
  return { trpc: proxy() };
});
import StaffWorkspace from "./StaffWorkspace";
import BusinessStaffWorkspace from "../business/BusinessStaffWorkspace";
import AdminStaffAccess from "../admin/AdminStaffAccess";
import AdminBusinessStaff from "../business/AdminBusinessStaff";

let host: HTMLDivElement;
let root: Root;
async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 25));
  });
}
async function render(element: React.ReactNode, path = "/staff") {
  window.history.replaceState(null, "", path);
  await act(async () => {
    root.render(element);
  });
  await flush();
}
function field(label: string) {
  const node = Array.from(host.querySelectorAll("label")).find(
    item => item.querySelector("span")?.textContent === label
  );
  const control = node?.querySelector<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >("input,select,textarea");
  expect(control, label).toBeTruthy();
  return control!;
}
async function change(
  control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string
) {
  const prototype =
    control instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : control instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      control,
      value
    );
    control.dispatchEvent(
      new Event(control instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
    if (!(control instanceof HTMLSelectElement))
      control.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
}
async function click(text: string) {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    item => item.textContent?.trim() === text
  );
  expect(button, text).toBeTruthy();
  await act(async () => {
    button!.click();
  });
  await flush();
}
const region = (label: string) =>
  host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const precedes = (a: Node, b: Node) =>
  !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
beforeEach(async () => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network forbidden in workspaces layout tests");
    })
  );
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {
    throw new Error("XHR forbidden in workspaces layout tests");
  });
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  );
  mock.user = {
    id: 9,
    role: "agent",
    name: "Synthetic Staff",
    isActive: true,
    portalStatus: "active",
    mustChangePassword: false,
  };
  mock.data = {
    "staffAccess.mine": {
      instructor: true,
      engagement: true,
      courseIds: [7],
      schemaAvailable: true,
    },
    "academy.admin.courses": [
      { id: 7, title: "Assigned safety course", status: "draft" },
    ],
    "agentDevelopment.admin.staffLearners": [
      { id: 3, name: "Synthetic Learner" },
    ],
    "agentDevelopment.admin.actionPlans": [],
  };
  mock.errors = {};
  mock.hooks = [];
  mock.mutations = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await Promise.all([import("./StaffInstructor"), import("./StaffEngagement")]);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("purposeful restricted workspace composition", () => {
  it("places permitted staff responsibility panels before leave/access context without personal reads", async () => {
    await render(<StaffWorkspace />);
    const work = host.querySelector(
      '[aria-labelledby="assigned-work-heading"]'
    )!;
    const context = region("Staff workspace context");
    expect(work.querySelector('a[href="/staff/instructor"]')).toBeTruthy();
    expect(work.querySelector('a[href="/staff/engagement"]')).toBeTruthy();
    expect(context.querySelector('a[href="/staff/holidays"]')).toBeTruthy();
    expect(precedes(work, context)).toBe(true);
    expect(host.querySelectorAll("h1")).toHaveLength(1);
    expect(
      mock.hooks.filter(hook => hook.enabled).map(hook => hook.path)
    ).toEqual(["staffAccess.mine"]);
    expect(mock.mutations).toEqual([]);
  });
  it("keeps assigned business tasks primary, owner-only commission text and Orbit uncertainty visible", async () => {
    mock.data["businessStaff.mine"] = {
      managed: true,
      active: true,
      owner: { name: "Synthetic Owner" },
      membership: {
        permissions: {
          viewBookings: true,
          manageBookings: false,
          resourceAccess: true,
          academyAccess: true,
        },
        orbitRequested: true,
      },
    };
    await render(<BusinessStaffWorkspace />, "/business-staff");
    const tasks = region("Portal shortcuts");
    const context = region("Business assignment context");
    expect(precedes(tasks, context)).toBe(true);
    expect(tasks.querySelector('a[href="/my-bookings"]')).toBeTruthy();
    expect(tasks.querySelector('a[href="/academy"]')).toBeTruthy();
    expect(context.textContent).toContain(
      "single sign-on for business staff is currently unavailable"
    );
    expect(context.textContent).toContain("pending the Orbit team");
    expect(host.textContent).toContain("(read-only)");
    expect(host.textContent).toContain(
      "Commission claims remain with the business owner"
    );
    expect(mock.hooks.map(hook => hook.path)).toEqual(["businessStaff.mine"]);
  });
  it("groups course/task controls before a real lesson content and requirements workspace", async () => {
    mock.data["academy.admin.editor"] = {
      course: {
        id: 7,
        title: "Assigned safety course",
        summary: "Practical safety",
        coverImageUrl: "",
        estimatedMinutes: 20,
        status: "draft",
        isCoreAcademy: false,
        isAcceleratorJourney: false,
      },
      modules: [
        {
          id: 10,
          title: "Safety module",
          summary: "",
          lessons: [
            {
              id: 11,
              title: "Safety lesson",
              summary: "",
              contentHtml: "<p>Safety content</p>",
              estimatedMinutes: 5,
              requiresAssessment: false,
              questions: [],
            },
          ],
        },
      ],
    };
    await render(<StaffWorkspace />, "/staff/instructor");
    expect(
      region("Course and instructor task").contains(field("Assigned course"))
    ).toBe(true);
    expect(
      mock.hooks.filter(hook => hook.enabled).map(hook => hook.path)
    ).not.toContain("academy.admin.editor");
    await change(field("Assigned course"), "7");
    expect(region("Course outline").textContent).toContain(
      "Assigned safety course"
    );
    expect(region("Course identity").contains(field("Course title"))).toBe(
      true
    );
    expect(
      region("Course presentation").contains(field("Cover image HTTPS URL"))
    ).toBe(true);
    await click("Safety lesson");
    expect(
      region("Lesson teaching content").contains(field("Lesson title"))
    ).toBe(true);
    expect(
      region("Lesson requirements and resources").contains(
        field("Estimated minutes")
      )
    ).toBe(true);
    expect(
      region("Lesson requirements and resources").contains(
        field("Lesson resource (up to 10 MB)")
      )
    ).toBe(true);
    expect(host.textContent).toContain(
      "incompatible assessment changes are rejected"
    );
    expect(host.querySelectorAll("form")).toHaveLength(1);
    expect(mock.mutations).toEqual([]);
  });
  it("opens one live Action draft beside the saved queue and retains explicit assignment confirmation", async () => {
    mock.data["agentDevelopment.admin.actionPlans"] = [
      {
        id: 44,
        title: "Saved follow-up",
        instructions: "Practice follow-up",
        status: "draft",
        dueAt: null,
        counts: { assigned: 1, completed: 0, awaitingReview: 0 },
      },
    ];
    await render(<StaffWorkspace />, "/staff/engagement");
    await click("New Action");
    const queue = region("Saved Academy Actions");
    const draft = region("Action draft and assignment");
    expect(precedes(queue, draft)).toBe(true);
    expect(draft.contains(field("Action title"))).toBe(true);
    expect(host.querySelectorAll("form")).toHaveLength(1);
    await change(field("Action title"), "Retained draft");
    await click("Assign Action");
    expect(draft.textContent).toContain("does not enrol anyone in a course");
    expect(field("Action title").value).toBe("Retained draft");
    expect(mock.mutations).toEqual([]);
    await click("Confirm assignment");
    expect(mock.mutations).toEqual([
      {
        path: "agentDevelopment.admin.publishActionPlan",
        input: { planId: 44, publishNow: false },
      },
    ]);
  });
  it("keeps check-in status with its queue and recent contact before the retained recording form", async () => {
    mock.data["agentDevelopment.admin.engagementCases"] = [
      {
        case: {
          id: 22,
          status: "active",
          riskReason: "Recent learning follow-up",
          nextFollowUpAt: null,
        },
        agent: { id: 3, name: "Synthetic Learner" },
      },
    ];
    mock.data["agentDevelopment.admin.getEngagementCase"] = {
      case: {
        id: 22,
        status: "active",
        riskReason: "Recent learning follow-up",
        nextFollowUpAt: null,
        lastContactAt: null,
        outcome: null,
      },
      agent: { id: 3, name: "Synthetic Learner" },
      interactions: [
        {
          interaction: {
            id: 1,
            occurredAt: "2026-12-14T10:00:00Z",
            channel: "call",
            summary: "Discussed Academy progress",
            outcome: "Plan agreed",
          },
          staff: { name: "Synthetic Staff" },
        },
      ],
    };
    await render(<StaffWorkspace />, "/staff/engagement");
    await click("Check-ins");
    expect(region("Check-in queue").contains(field("Check-in status"))).toBe(
      true
    );
    expect(host.textContent).toContain("Choose a check-in to continue");
    const row = Array.from(region("Check-in queue").querySelectorAll<HTMLButtonElement>("button")).find(button =>
      button.textContent?.includes("Recent learning follow-up")
    )!;
    await act(async () => row.click());
    await flush();
    const history = region("Recent contact context");
    expect(history.textContent).toContain("Discussed Academy progress");
    expect(history.nextElementSibling?.tagName).toBe("FORM");
    expect(history.nextElementSibling?.contains(field("Contact channel"))).toBe(true);
    expect(host.textContent).toContain(
      "Selecting email does not send an email"
    );
    expect(host.querySelectorAll("form")).toHaveLength(1);
    expect(mock.mutations).toEqual([]);
  });
  it("keeps document download uncertainty beside secure documents and scores in the decision area", async () => {
    mock.data["academy.admin.documentMarkingQueue"] = [
      {
        attempt: {
          id: 55,
          takenAt: "2026-12-14T10:00:00Z",
          submissionFileName: "Synthetic.pdf",
        },
        agent: { id: 3, name: "Synthetic Learner" },
        course: { id: 7, title: "Assigned safety course" },
        lesson: { id: 11, title: "Safety lesson", assessmentPassMark: 90 },
        submissionDownloadUrl:
          "/api/academy/assessment-document/synthetic-token",
        templateDownloadUrl: null,
      },
    ];
    await render(<StaffWorkspace />, "/staff/instructor");
    await click("Document marking");
    const documents = region("Assessment documents");
    expect(
      documents.querySelector('a[href*="/api/academy/assessment-document/"]')
    ).toBeTruthy();
    expect(documents.textContent).toContain("short-lived, authenticated links");
    expect(documents.contains(field("Document score (%)"))).toBe(false);
    const release = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(button =>
      button.textContent?.includes("Record mark and release feedback")
    )!;
    expect(release.disabled).toBe(true);
    expect(host.textContent).toContain("You cannot mark your own work");
    expect(mock.mutations).toEqual([]);
  });
  it("keeps the existing-course warning beside audited staff assignment controls", async () => {
    mock.user.role = "super_admin";
    mock.data["staffAccess.adminOptions"] = { agents: [], courses: [] };
    mock.data["staffAccess.adminList"] = [];
    await render(<AdminStaffAccess />, "/admin/staff-access");
    const configuration = region("Assignment configuration");
    expect(configuration.textContent).toContain("First Class is not built yet");
    expect(
      region("Assignment identity and permissions").contains(
        field("Existing agent")
      )
    ).toBe(true);
    expect(
      region("Audited assignment change").contains(field("Audit reason"))
    ).toBe(true);
    expect(precedes(region("Existing staff assignments"), configuration)).toBe(
      true
    );
    expect(mock.mutations).toEqual([]);
  });
  it("keeps business-owner selection explicit before mounting staff management", async () => {
    mock.user.role = "super_admin";
    await render(<AdminBusinessStaff />, "/admin/business-staff");
    expect(
      region("Business owner selection").contains(
        field("Search business owners")
      )
    ).toBe(true);
    expect(region("Owner selection context").textContent).toContain(
      "existing history remain separate"
    );
    expect(mock.hooks.filter(hook => hook.enabled)).toEqual([]);
    expect(region("Staff account method")).toBeNull();
    expect(mock.mutations).toEqual([]);
  });
});

const scope = JSON.parse(
  readFileSync(
    "/home/ubuntu/portal-layout-correction-20261215/workspaces-scope.json",
    "utf8"
  )
) as { paths: string[] };
const baseline =
  "/home/ubuntu/portal-layout-correction-20261215/workspaces-before";
const parse = (file: string, before = false) =>
  ts.createSourceFile(
    file,
    readFileSync(resolve(before ? baseline : process.cwd(), file), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
const printer = ts.createPrinter({ removeComments: true });
function tokens(node: ts.Node, file: ts.SourceFile) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    printer.printNode(ts.EmitHint.Unspecified, node, file)
  );
  const list: [number, string][] = [];
  for (
    let token = scanner.scan();
    token !== ts.SyntaxKind.EndOfFileToken;
    token = scanner.scan()
  )
    list.push([token, scanner.getTokenText()]);
  return JSON.stringify(
    list.filter(
      ([token], index) =>
        !(
          token === ts.SyntaxKind.CommaToken &&
          [
            ts.SyntaxKind.CloseBraceToken,
            ts.SyntaxKind.CloseParenToken,
          ].includes(list[index + 1]?.[0])
        )
    )
  );
}
function collect(file: ts.SourceFile, predicate: (node: ts.Node) => boolean) {
  const result: string[] = [];
  function visit(node: ts.Node) {
    if (predicate(node)) result.push(tokens(node, file));
    ts.forEachChild(node, visit);
  }
  visit(file);
  return result.sort();
}
const protectedCall = (node: ts.Node) =>
  ts.isCallExpression(node) &&
  /(?:\.(?:useQuery|useMutation|useUtils|invalidate|mutate|mutateAsync)|^(?:fileBase64|safeEvidenceUrl|safeAssessmentDownload|privateSetupUrl|readBusinessStaffPermissions)|(?:window\.confirm|navigator\.clipboard\.writeText))$/.test(
    node.expression.getText()
  );
const protectedAttribute = (node: ts.Node) =>
  ts.isJsxAttribute(node) &&
  /^(?:value|checked|disabled|required|min|max|minLength|maxLength|accept|type|name|onSubmit|onClick|onChange|onCheckedChange|onFocus|onUploaded|onSaved|onRefresh|retry)$/.test(
    node.name.getText()
  );
describe("workspace operational preservation against task-start baseline", () => {
  it.each(scope.paths)(
    "keeps calls, payloads, validation and control callbacks exact in %s",
    file => {
      const before = parse(file, true),
        after = parse(file);
      expect((after as any).parseDiagnostics).toHaveLength(0);
      expect(collect(after, protectedCall)).toEqual(
        collect(before, protectedCall)
      );
      expect(collect(after, protectedAttribute)).toEqual(
        collect(before, protectedAttribute)
      );
    }
  );
  it("keeps the exact six staff Route declarations and does not touch the restricted shell", () => {
    const path = "client/src/pages/staff/StaffWorkspace.tsx";
    const route = (node: ts.Node) =>
      ts.isJsxSelfClosingElement(node) && node.tagName.getText() === "Route";
    expect(collect(parse(path), route)).toHaveLength(6);
    expect(collect(parse(path), route)).toEqual(
      collect(parse(path, true), route)
    );
    const before = readFileSync(resolve(baseline, path), "utf8"),
      after = readFileSync(path, "utf8");
    expect(
      after.slice(after.indexOf("export default function StaffWorkspace()"))
    ).toBe(
      before.slice(before.indexOf("export default function StaffWorkspace()"))
    );
  });
});
