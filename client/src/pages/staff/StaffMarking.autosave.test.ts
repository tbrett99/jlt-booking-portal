// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  user: null as any,
  locked: false,
  authLoading: false,
  authError: null as any,
  access: {
    instructor: true,
    engagement: false,
    courseIds: [7],
    schemaAvailable: true,
  },
  data: {} as Record<string, any>,
  errors: {} as Record<string, any>,
  hooks: [] as { path: string; enabled: boolean }[],
  mutations: [] as { path: string; input: any }[],
  reject: {} as Record<string, string>,
  handlers: {} as Record<string, (input: any) => any>,
  network: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mock.user,
    loading: mock.authLoading,
    error: mock.authError,
  }),
}));
vi.mock("@/contexts/PortalSessionContext", () => ({
  usePortalSessionLock: () => ({
    locked: mock.locked,
    retainedUser: mock.user,
  }),
}));
vi.mock("./StaffWorkspace", async importOriginal => ({
  ...(await importOriginal<typeof import("./StaffWorkspace")>()),
  useStaffAuthority: () => mock.access,
}));
vi.mock("@/lib/trpc", async () => {
  const react = await import("react");
  const proxy = (parts: string[] = []): any =>
    new Proxy(
      {},
      {
        get: (_target, property: string) => {
          if (property === "useQuery")
            return (_input: unknown, options: { enabled?: boolean } = {}) => {
              const path = parts.join(".");
              mock.hooks.push({ path, enabled: options.enabled !== false });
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
              const path = parts.join(".");
              const [error, setError] = react.useState<any>(null);
              const [isPending, setPending] = react.useState(false);
              const latest = react.useRef(options);
              latest.current = options;
              const mutateAsync = async (input: any) => {
                mock.mutations.push({ path, input: structuredClone(input) });
                setPending(true);
                const context = await latest.current.onMutate?.(input);
                try {
                  if (mock.reject[path]) throw new Error(mock.reject[path]);
                  const result = await (mock.handlers[path]?.(input) ?? {
                    success: true,
                  });
                  await latest.current.onSuccess?.(result, input, context);
                  return result;
                } catch (failure) {
                  setError(failure);
                  latest.current.onError?.(failure, input, context);
                  throw failure;
                } finally {
                  setPending(false);
                }
              };
              return {
                error,
                isPending,
                mutateAsync,
                mutate: (input: any) =>
                  void mutateAsync(input).catch(() => undefined),
              };
            };
          return proxy([...parts, property]);
        },
      }
    );
  return { trpc: proxy() };
});

import { markingDraftBindings } from "@/hooks/useAcademyMarkingDrafts";
import StaffMarking from "./StaffMarking";

const writtenPath = "academy.admin.markingQueue";
const documentPath = "academy.admin.documentMarkingQueue";
const markWritten = "academy.admin.markWrittenAssessment";
const markDocument = "academy.admin.markDocumentAssessment";
const actor = (id = 9) => ({
  id,
  role: "agent",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
});
function writtenRow(attemptId = 12) {
  return {
    attempt: { id: attemptId, takenAt: new Date("2026-12-01T00:00:00Z") },
    enrollment: { id: 5, agentId: 3, courseId: 7 },
    course: { id: 7, title: "Assigned course" },
    lesson: {
      id: 14,
      title: `Written lesson ${attemptId}`,
      assessmentPassMark: 90,
    },
    agent: { id: 3, name: "Synthetic learner", email: "learner@example.test" },
    responses: [
      {
        questionId: 11,
        prompt: "Explain the approach",
        responseText: "Private learner answer one",
        explanation: "Private marking guide one",
      },
      {
        questionId: 22,
        prompt: "Explain the checks",
        responseText: "Private learner answer two",
        explanation: "Private marking guide two",
      },
    ],
  };
}
function documentRow(attemptId = 31) {
  return {
    ...writtenRow(attemptId),
    responses: undefined,
    lesson: {
      id: 18,
      title: `Document lesson ${attemptId}`,
      assessmentPassMark: 90,
    },
    attempt: {
      id: attemptId,
      takenAt: new Date("2026-12-01T00:00:00Z"),
      submissionFileName: "Assessment.pdf",
    },
    submissionDownloadUrl: "/api/academy/assessment-document/signed.submission",
    templateDownloadUrl:
      "https://portal.thejltgroup.co.uk/api/academy/assessment-document/signed.template",
  };
}
let container: HTMLDivElement, root: Root;
let kind: "written" | "documents";
async function render() {
  await act(async () =>
    root.render(React.createElement(StaffMarking, { kind, courseId: null }))
  );
}
async function remount() {
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
}
function field(label: string, scope: ParentNode = container) {
  const item = [...scope.querySelectorAll("label")].find(
    entry => entry.querySelector("span")?.textContent === label
  );
  const control = item?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    "input,textarea"
  );
  expect(control, label).toBeTruthy();
  return control!;
}
async function change(
  label: string,
  value: string,
  scope: ParentNode = container
) {
  const control = field(label, scope);
  const prototype =
    control instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      control,
      value
    );
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function button(text: string, scope: ParentNode = container) {
  const control = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    item => item.textContent?.trim() === text
  );
  expect(control, text).toBeTruthy();
  return control!;
}
async function click(text: string, scope: ParentNode = container) {
  await act(async () => button(text, scope).click());
}
function stored() {
  return Array.from(
    { length: window.localStorage.length },
    (_, index) =>
      window.localStorage.getItem(window.localStorage.key(index)!) ?? ""
  ).join("\n");
}
function deferred() {
  let resolve!: (value: any) => void;
  const promise = new Promise<any>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}
function seedPageDraft(reviewKind: "written" | "documents", data: unknown) {
  const row =
    mock.data[reviewKind === "written" ? writtenPath : documentPath][0];
  const [binding] = markingDraftBindings([row]);
  const key = `academy-marking-draft:v1:${mock.user.id}:staff-${reviewKind}:${binding.attemptId}`;
  const raw = JSON.stringify({
    v: 1,
    signature: binding.signature,
    updatedAt: Date.now(),
    data,
  });
  window.localStorage.setItem(key, raw);
  return { key, raw };
}
async function fillWritten(scope: ParentNode = container, suffix = "") {
  await change("Response 1 score (%)", "85", scope);
  await change(
    "Response 1 feedback to learner",
    `Add safety detail${suffix}`,
    scope
  );
  await change("Response 2 score (%)", "76", scope);
  await change(
    "Response 2 feedback to learner",
    `Explain the checks${suffix}`,
    scope
  );
  await change(
    "Overall feedback to learner",
    `Good work, review the detail${suffix}`,
    scope
  );
}
async function fillDocument() {
  await change("Document score (%)", "81");
  await change(
    "Document feedback to learner",
    "Document needs a clearer conclusion"
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", mock.network);
  mock.network.mockImplementation(() => {
    throw new Error("Network is forbidden in this isolated test");
  });
  (window as any).happyDOM.settings.disableIframePageLoading = true;
  (window as any).happyDOM.settings.enableFileSystemHttpRequests = false;
  window.localStorage.clear();
  mock.user = actor();
  mock.locked = false;
  mock.authLoading = false;
  mock.authError = null;
  mock.access = {
    instructor: true,
    engagement: false,
    courseIds: [7],
    schemaAvailable: true,
  };
  mock.data = {
    [writtenPath]: [writtenRow()],
    [documentPath]: [documentRow()],
  };
  mock.errors = {};
  mock.hooks = [];
  mock.mutations = [];
  mock.reject = {};
  mock.handlers = {};
  kind = "written";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(mock.network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("actual staff marking same-browser autosave", () => {
  it("writes each partial edit immediately and recovers after an actual unmount/remount without releasing it", async () => {
    await render();
    await change("Overall feedback to learner", "pa");
    expect(stored()).toContain("pa");
    expect(mock.mutations).toEqual([]);
    await remount();
    expect(field("Overall feedback to learner").value).toBe("pa");
    expect(button("Record marks and release feedback").disabled).toBe(true);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "only in this browser"
    );
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "not released"
    );
    expect(mock.mutations).toEqual([]);
  });

  it("hides draft state on logout and restores it only when the same actor returns", async () => {
    await render();
    await fillWritten();
    mock.user = null;
    await render();
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.textContent).not.toContain("Good work, review the detail");
    expect(
      mock.hooks
        .filter(hook => hook.enabled)
        .slice(-2)
        .some(hook => hook.path === documentPath)
    ).toBe(false);
    expect(stored()).toContain("Good work, review the detail");
    mock.user = actor();
    await render();
    expect(field("Overall feedback to learner").value).toBe(
      "Good work, review the detail"
    );
    expect(field("Response 1 score (%)").value).toBe("85");
    expect(mock.mutations).toEqual([]);
  });

  it("hides retained-auth drafts while session locked and recovers after unlock without storage access", async () => {
    await render();
    await fillWritten();
    const reads = vi.spyOn(window.localStorage, "getItem");
    const writes = vi.spyOn(window.localStorage, "setItem");
    mock.locked = true;
    mock.hooks = [];
    await render();
    expect(mock.user.id).toBe(9);
    expect(container.querySelector("textarea")).toBeNull();
    expect(mock.hooks.some(hook => hook.enabled)).toBe(false);
    expect(reads).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    reads.mockRestore();
    writes.mockRestore();
    mock.locked = false;
    await render();
    expect(field("Overall feedback to learner").value).toBe(
      "Good work, review the detail"
    );
    expect(mock.mutations).toEqual([]);
  });

  it.each(["written", "documents"] as const)(
    "ignores late %s success after changing actors, retaining the new actor's draft",
    async reviewKind => {
      kind = reviewKind;
      const gate = deferred();
      mock.handlers[kind === "written" ? markWritten : markDocument] = () =>
        gate.promise;
      await render();
      if (kind === "written") await fillWritten();
      else await fillDocument();
      await click(
        kind === "written"
          ? "Record marks and release feedback"
          : "Record mark and release feedback"
      );
      mock.user = actor(10);
      await render();
      const label =
        kind === "written"
          ? "Overall feedback to learner"
          : "Document feedback to learner";
      await change(label, "New actor's draft must remain");
      await act(async () => {
        gate.resolve({ success: true });
        await Promise.resolve();
      });
      expect(field(label).value).toBe("New actor's draft must remain");
      expect(stored()).toContain("New actor's draft must remain");
      expect(container.textContent).not.toContain(
        kind === "written" ? "Feedback recorded" : "Document feedback recorded"
      );
      await remount();
      expect(field(label).value).toBe("New actor's draft must remain");
    }
  );

  it("never shows one actor's feedback to a different actor on the same mounted page", async () => {
    await render();
    await fillWritten();
    mock.user = actor(10);
    await render();
    expect(field("Overall feedback to learner").value).toBe("");
    expect(field("Response 1 score (%)").value).toBe("");
    await change("Overall feedback to learner", "Second actor's draft");
    await remount();
    expect(field("Overall feedback to learner").value).toBe(
      "Second actor's draft"
    );
    mock.user = actor();
    await render();
    expect(field("Overall feedback to learner").value).toBe(
      "Good work, review the detail"
    );
    expect(mock.mutations).toEqual([]);
  });

  it("retains every per-question field, overall feedback, and document fields across queue switches and reloads", async () => {
    await render();
    await fillWritten();
    kind = "documents";
    await render();
    await fillDocument();
    await remount();
    expect(field("Document score (%)").value).toBe("81");
    expect(field("Document feedback to learner").value).toBe(
      "Document needs a clearer conclusion"
    );
    kind = "written";
    await render();
    await remount();
    expect(field("Response 1 score (%)").value).toBe("85");
    expect(field("Response 1 feedback to learner").value).toBe(
      "Add safety detail"
    );
    expect(field("Response 2 score (%)").value).toBe("76");
    expect(field("Response 2 feedback to learner").value).toBe(
      "Explain the checks"
    );
    expect(field("Overall feedback to learner").value).toBe(
      "Good work, review the detail"
    );
    expect(stored()).not.toContain("Private learner answer");
    expect(stored()).not.toContain("Private marking guide");
    expect(stored()).not.toContain("signed.submission");
    expect(mock.mutations).toEqual([]);
  });

  it("calls the unchanged written mark mutation only for explicit valid submission", async () => {
    await render();
    await change("Response 1 score (%)", "85");
    await change("Response 1 feedback to learner", "Add safety detail");
    await change("Overall feedback to learner", "Good work, review the detail");
    expect(button("Record marks and release feedback").disabled).toBe(true);
    await fillWritten();
    expect(mock.mutations).toEqual([]);
    await click("Record marks and release feedback");
    expect(mock.mutations).toEqual([
      {
        path: markWritten,
        input: {
          attemptId: 12,
          feedback: "Good work, review the detail",
          responses: [
            { questionId: 11, score: 85, feedback: "Add safety detail" },
            { questionId: 22, score: 76, feedback: "Explain the checks" },
          ],
        },
      },
    ]);
    expect(container.textContent).toContain("Feedback recorded");
    expect(container.textContent).toContain(
      "The learner must read and acknowledge the feedback"
    );
    await remount();
    expect(field("Overall feedback to learner").value).toBe("");
  });

  it.each(["written", "documents"] as const)(
    "keeps %s drafts on rejected submission and across remounts",
    async reviewKind => {
      kind = reviewKind;
      const path = kind === "written" ? markWritten : markDocument;
      mock.reject[path] = "Staff permission revoked";
      await render();
      if (kind === "written") await fillWritten();
      else await fillDocument();
      const feedbackLabel =
        kind === "written"
          ? "Overall feedback to learner"
          : "Document feedback to learner";
      const retained = field(feedbackLabel).value;
      await click(
        kind === "written"
          ? "Record marks and release feedback"
          : "Record mark and release feedback"
      );
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Staff permission revoked"
      );
      expect(container.textContent).not.toContain(
        kind === "written" ? "Feedback recorded" : "Document feedback recorded"
      );
      expect(field(feedbackLabel).value).toBe(retained);
      expect(stored()).toContain(retained);
      await remount();
      expect(field(feedbackLabel).value).toBe(retained);
      expect(mock.mutations).toHaveLength(1);
    }
  );

  it("successful written submission clears only that attempt, leaving another written and document draft intact", async () => {
    mock.data[writtenPath] = [writtenRow(12), writtenRow(13)];
    await render();
    let forms = container.querySelectorAll("form");
    await fillWritten(forms[0], " first");
    await fillWritten(forms[1], " second");
    kind = "documents";
    await render();
    await fillDocument();
    kind = "written";
    await render();
    forms = container.querySelectorAll("form");
    await click("Record marks and release feedback", forms[0]);
    expect(mock.mutations).toHaveLength(1);
    expect(stored()).not.toContain("Good work, review the detail first");
    expect(stored()).toContain("Good work, review the detail second");
    expect(stored()).toContain("Document needs a clearer conclusion");
    await remount();
    forms = container.querySelectorAll("form");
    expect(field("Overall feedback to learner", forms[0]).value).toBe("");
    expect(field("Overall feedback to learner", forms[1]).value).toBe(
      "Good work, review the detail second"
    );
  });

  it("submits the unchanged document payload only explicitly and clears that successful document draft", async () => {
    await render();
    await change("Overall feedback to learner", "Keep this written draft");
    kind = "documents";
    await render();
    await fillDocument();
    expect(mock.mutations).toEqual([]);
    expect(
      container.querySelector('a[href*="signed.submission"]')
    ).not.toBeNull();
    expect(
      container.querySelector('a[href*="signed.template"]')
    ).not.toBeNull();
    await click("Record mark and release feedback");
    expect(mock.mutations).toEqual([
      {
        path: markDocument,
        input: {
          attemptId: 31,
          score: 81,
          feedback: "Document needs a clearer conclusion",
        },
      },
    ]);
    expect(container.textContent).toContain("Document feedback recorded");
    expect(stored()).not.toContain("Document needs a clearer conclusion");
    expect(stored()).toContain("Keep this written draft");
    await remount();
    expect(field("Document score (%)").value).toBe("");
  });

  it("warns visibly when storage quota prevents autosave without claiming the draft was saved", async () => {
    await render();
    const writes = vi
      .spyOn(window.localStorage, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      });
    await change(
      "Overall feedback to learner",
      "Still editable after quota error"
    );
    expect(writes).toHaveBeenCalled();
    expect(field("Overall feedback to learner").value).toBe(
      "Still editable after quota error"
    );
    const status =
      container.querySelector('[role="status"]')?.textContent ?? "";
    expect(status).toMatch(
      /unavailable|unable|could not|not saved|failed|warning|may be lost/i
    );
    expect(status).not.toMatch(/saved to (the )?server|server saved/i);
    expect(stored()).not.toContain("Still editable after quota error");
    expect(mock.mutations).toEqual([]);
  });

  it.each([
    "query-error",
    "permission-disabled",
    "schema-disabled",
    "account-disabled",
    "auth-error",
    "auth-loading",
  ])("does not read or rewrite cached drafts while %s", async boundary => {
    await render();
    await fillWritten();
    const before = stored();
    const reads = vi.spyOn(window.localStorage, "getItem");
    const writes = vi.spyOn(window.localStorage, "setItem");
    if (boundary === "query-error")
      mock.errors[writtenPath] = { message: "Queue access unavailable" };
    if (boundary === "permission-disabled") mock.access.instructor = false;
    if (boundary === "schema-disabled") mock.access.schemaAvailable = false;
    if (boundary === "account-disabled") mock.user.isActive = false;
    if (boundary === "auth-error")
      mock.authError = new Error("Fresh authentication unavailable");
    if (boundary === "auth-loading") mock.authLoading = true;
    await render();
    expect(container.querySelector("textarea")).toBeNull();
    expect(reads).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(mock.mutations).toEqual([]);
    reads.mockRestore();
    writes.mockRestore();
    expect(stored()).toBe(before);
    mock.errors = {};
    mock.access.instructor = true;
    mock.access.schemaAvailable = true;
    mock.user.isActive = true;
    mock.authError = null;
    mock.authLoading = false;
    await render();
    expect(field("Overall feedback to learner").value).toBe(
      "Good work, review the detail"
    );
  });

  it("does not restore a draft for changed question bindings on the same attempt", async () => {
    await render();
    await fillWritten();
    mock.data[writtenPath] = [
      {
        ...writtenRow(),
        responses: [{ ...writtenRow().responses[0], questionId: 99 }],
      },
    ];
    await render();
    expect(field("Overall feedback to learner").value).toBe("");
    expect(field("Response 1 feedback to learner").value).toBe("");
    expect(mock.mutations).toEqual([]);
  });

  it.each([
    {
      name: "staff-written document-shaped data",
      reviewKind: "written" as const,
      data: {
        score: "80",
        feedback: "Rejected document-shaped cached feedback",
      },
    },
    {
      name: "staff-written responses instead of grades",
      reviewKind: "written" as const,
      data: {
        feedback: "Rejected responses-shaped cached feedback",
        responses: {
          11: { score: "85", feedback: "Rejected cached response feedback" },
          22: { score: "76", feedback: "Rejected second cached response" },
        },
      },
    },
    {
      name: "staff-documents numeric instead of string score",
      reviewKind: "documents" as const,
      data: { score: 80, feedback: "Rejected numeric-score cached feedback" },
    },
    {
      name: "staff-documents written grades map",
      reviewKind: "documents" as const,
      data: {
        feedback: "Rejected written-map cached feedback",
        grades: {
          11: { score: "85", feedback: "Rejected cached grade feedback" },
        },
      },
    },
  ])(
    "safely rejects $name in a valid envelope with the real page key and signature",
    async ({ reviewKind, data }) => {
      kind = reviewKind;
      const { key, raw } = seedPageDraft(kind, data);
      const writes = vi.spyOn(window.localStorage, "setItem");
      const removals = vi.spyOn(window.localStorage, "removeItem");
      const assertRejected = () => {
        const labels =
          kind === "written"
            ? [
                "Response 1 score (%)",
                "Response 1 feedback to learner",
                "Response 2 score (%)",
                "Response 2 feedback to learner",
                "Overall feedback to learner",
              ]
            : ["Document score (%)", "Document feedback to learner"];
        for (const label of labels) expect(field(label).value).toBe("");
        const status = container.querySelector('[role="status"]')?.textContent;
        expect(status).toContain("Autosave unavailable");
        expect(status).not.toContain("Saved draft restored");
        expect(container.textContent).not.toContain(data.feedback);
        expect(
          button(
            kind === "written"
              ? "Record marks and release feedback"
              : "Record mark and release feedback"
          ).disabled
        ).toBe(true);
        expect(window.localStorage.getItem(key)).toBe(raw);
        expect(window.localStorage.length).toBe(1);
        expect(writes).not.toHaveBeenCalled();
        expect(removals).not.toHaveBeenCalled();
        expect(mock.mutations).toEqual([]);
      };
      await expect(render()).resolves.toBeUndefined();
      assertRejected();
      await expect(remount()).resolves.toBeUndefined();
      assertRejected();
    }
  );

  it("retains a same-actor draft with a new lesson binding when the old mounted request succeeds after reload", async () => {
    const gate = deferred();
    mock.handlers[markWritten] = () => gate.promise;
    await render();
    await fillWritten(container, " old binding");
    await click("Record marks and release feedback");
    expect(mock.mutations).toHaveLength(1);
    expect(mock.mutations[0].input).toEqual({
      attemptId: 12,
      feedback: "Good work, review the detail old binding",
      responses: [
        {
          questionId: 11,
          score: 85,
          feedback: "Add safety detail old binding",
        },
        {
          questionId: 22,
          score: 76,
          feedback: "Explain the checks old binding",
        },
      ],
    });
    expect(container.querySelector("fieldset")?.disabled).toBe(true);
    const previousRow = mock.data[writtenPath][0];
    mock.data[writtenPath] = [
      { ...previousRow, lesson: { ...previousRow.lesson, id: 114 } },
    ];
    await render();
    expect(mock.user.id).toBe(9);
    expect(field("Overall feedback to learner").value).toBe("");
    expect(field("Response 1 score (%)").value).toBe("");
    expect(container.querySelector("fieldset")?.disabled).toBe(true);
    // A real reload creates an editable form without changing the actor. Do not
    // manufacture input events on the old request's disabled fieldset.
    await remount();
    expect(container.querySelector("fieldset")?.disabled).toBe(false);
    await fillWritten(container, " new binding");
    const key = "academy-marking-draft:v1:9:staff-written:12";
    const newRaw = window.localStorage.getItem(key);
    expect(newRaw).not.toBeNull();
    const newEnvelope = JSON.parse(newRaw!);
    expect(newEnvelope.signature).toBe(
      markingDraftBindings(mock.data[writtenPath])[0].signature
    );
    expect(newEnvelope.signature).not.toBe(
      markingDraftBindings([previousRow])[0].signature
    );
    expect(newEnvelope.data).toEqual({
      feedback: "Good work, review the detail new binding",
      grades: {
        11: { score: "85", feedback: "Add safety detail new binding" },
        22: { score: "76", feedback: "Explain the checks new binding" },
      },
    });
    const removals = vi.spyOn(window.localStorage, "removeItem");
    await act(async () => {
      gate.resolve({ success: true });
      await gate.promise;
      await Promise.resolve();
    });
    expect(removals).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(key)).toBe(newRaw);
    expect(field("Overall feedback to learner").value).toBe(
      "Good work, review the detail new binding"
    );
    expect(container.textContent).not.toContain("Feedback recorded");
    await remount();
    expect(field("Overall feedback to learner").value).toBe(
      "Good work, review the detail new binding"
    );
    expect(field("Response 1 score (%)").value).toBe("85");
    expect(field("Response 1 feedback to learner").value).toBe(
      "Add safety detail new binding"
    );
    expect(field("Response 2 score (%)").value).toBe("76");
    expect(field("Response 2 feedback to learner").value).toBe(
      "Explain the checks new binding"
    );
    expect(window.localStorage.getItem(key)).toBe(newRaw);
    expect(mock.mutations).toHaveLength(1);
  });
});
