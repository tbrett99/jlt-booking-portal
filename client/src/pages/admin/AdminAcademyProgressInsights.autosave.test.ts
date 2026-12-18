// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "wouter";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";

// Real owner page, queue forms and persistence hook; only external transport and toasts are synthetic.
const writtenPath = "academy.admin.markWrittenAssessment";
const documentPath = "academy.admin.markDocumentAssessment";
const mock = vi.hoisted(() => ({
  data: {} as Record<string, any>,
  errors: {} as Record<string, boolean>,
  calls: [] as Array<{ path: string; input: any }>,
  reject: {} as Record<string, string>,
  waiting: {} as Record<string, Promise<void>>,
  locked: false,
  fetch: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: mock.success, error: mock.error },
}));
vi.mock("@/lib/trpc", async () => {
  const react = await import("react");
  const node = (path = ""): any =>
    new Proxy(
      {},
      {
        get: (_target, key: string) => {
          if (key === "useUtils") return () => node("utils");
          if (key === "invalidate") return async () => undefined;
          if (key === "useQuery")
            return () => ({
              data: mock.data[path],
              isLoading: false,
              isError: !!mock.errors[path],
              error: mock.errors[path] ? new Error("Access unavailable") : null,
              refetch: async () => undefined,
            });
          if (key === "useMutation")
            return (options: any = {}) => {
              const [isPending, setPending] = react.useState(false);
              const latest = react.useRef(options);
              latest.current = options;
              const mutateAsync = async (input: any) => {
                mock.calls.push({ path, input: structuredClone(input) });
                setPending(true);
                const context = await options.onMutate?.(input);
                try {
                  await mock.waiting[path];
                  if (mock.reject[path]) throw new Error(mock.reject[path]);
                  await latest.current.onSuccess?.(
                    { success: true },
                    input,
                    context
                  );
                } catch (failure) {
                  latest.current.onError?.(failure);
                } finally {
                  setPending(false);
                }
              };
              return {
                isPending,
                mutateAsync,
                mutate: (input: any) => {
                  void mutateAsync(input);
                },
              };
            };
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
  return { trpc: node() };
});
import AdminAcademyProgressInsights from "./AdminAcademyProgressInsights";

function submission(attemptId = 101, document = false) {
  return {
    attempt: {
      id: attemptId,
      status: "awaiting_marking",
      takenAt: "2026-12-18T12:00:00Z",
      submissionFileName: "synthetic.pdf",
    },
    enrollment: { id: 201 },
    course: { id: 1, title: "Synthetic Academy" },
    lesson: {
      id: document ? 11 : 10,
      title: document ? "Document lesson" : "Written lesson",
      assessmentPassMark: 80,
    },
    agent: {
      id: 99,
      name: `Synthetic learner ${attemptId}`,
      email: "learner@example.test",
    },
    responses: document
      ? []
      : [1, 2].map(questionId => ({
          questionId,
          prompt: `Question ${questionId}`,
          explanation: "PRIVATE GUIDE NEVER STORED",
          responseText: "LEARNER ANSWER NEVER STORED",
        })),
    submissionDownloadUrl: "https://files.example.test/safe-issued-url",
    templateDownloadUrl: null,
  };
}
function identity(id = 660) {
  return { id, role: "admin", isActive: true, mustChangePassword: false };
}
function insights() {
  return {
    metrics: {
      enrolments: {
        total: 0,
        uniqueLearners: 0,
        assigned: 0,
        inProgress: 0,
        completed: 0,
        waived: 0,
      },
      due: { overdue: 0, dueSoon: 0, dueSoonDays: 7 },
      inactivity: {
        inactive7Plus: 0,
        inactive14Plus: 0,
        inactive30Plus: 0,
        noRecordedActivity: 0,
      },
      assessments: { awaitingMarking: 2, feedbackPending: 0, supportLocks: 0 },
      activeTime: {
        totalSeconds: 0,
        averageSecondsPerRecordedLearner: 0,
        recordedLearners: 0,
      },
    },
    learners: [],
    curriculum: { lessons: [], questions: [] },
  };
}
let root: Root;
let container: HTMLDivElement;
async function render() {
  await act(async () =>
    root.render(
      React.createElement(
        PortalSessionContext.Provider,
        {
          value: { locked: mock.locked, retainedUser: null },
        },
        React.createElement(Route, {
          path: "/admin/academy/insights",
          component: AdminAcademyProgressInsights,
        })
      )
    )
  );
}
async function remount() {
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
}
async function click(control: HTMLButtonElement) {
  await act(async () => control.click());
}
function buttonContaining(text: string, scope: ParentNode = container) {
  const control = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    item => item.textContent?.includes(text)
  );
  expect(control, text).toBeTruthy();
  return control!;
}
async function openWritten() {
  const section = [...container.querySelectorAll("section")].find(
    item =>
      item.querySelector("h2")?.textContent === "Written assessment reviews"
  )!;
  const assessment =
    section.querySelector<HTMLButtonElement>("article > button")!;
  if (assessment.getAttribute("aria-expanded") !== "true")
    await click(assessment);
  for (const control of [
    ...section.querySelectorAll<HTMLButtonElement>("button"),
  ].filter(item => /Written question [12]/.test(item.textContent || ""))) {
    if (control.getAttribute("aria-expanded") !== "true") await click(control);
  }
  return section;
}
async function openDocument() {
  const section = [...container.querySelectorAll("section")].find(
    item =>
      item.querySelector("h2")?.textContent === "Document assessment reviews"
  )!;
  const control = section.querySelector<HTMLButtonElement>("article > button")!;
  if (control.getAttribute("aria-expanded") !== "true") await click(control);
  return section;
}
async function type(
  control: HTMLInputElement | HTMLTextAreaElement,
  value: string
) {
  expect(control).toBeTruthy();
  await act(async () => {
    const prototype =
      control instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      control,
      value
    );
    control.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function storageText() {
  return Array.from(
    { length: localStorage.length },
    (_, i) => localStorage.getItem(localStorage.key(i)!) || ""
  ).join("\n");
}
async function fillWritten() {
  const section = await openWritten();
  const scores = [
    ...section.querySelectorAll<HTMLInputElement>('input[type="number"]'),
  ];
  const feedback = [
    ...section.querySelectorAll<HTMLTextAreaElement>("textarea"),
  ];
  await type(scores[0]!, "0");
  await type(feedback[0]!, "Question one feedback");
  await type(scores[1]!, "90");
  await type(feedback[1]!, "Question two feedback");
  await type(feedback[2]!, "Overall feedback");
  return section;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", mock.fetch);
  mock.fetch.mockImplementation(() => {
    throw new Error("Network forbidden");
  });
  localStorage.clear();
  mock.locked = false;
  mock.errors = {};
  mock.calls = [];
  mock.reject = {};
  mock.waiting = {};
  mock.data = {
    "auth.me": identity(),
    "academy.admin.courses": [],
    "academy.admin.enrolmentAgents": [],
    "academy.admin.insights": insights(),
    "academy.admin.markingQueue": [submission()],
    "academy.admin.documentMarkingQueue": [submission(102, true)],
    "academy.admin.supportQueue": [],
  };
  window.history.replaceState(
    null,
    "",
    "/admin/academy/insights?attention=marking"
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(mock.fetch).not.toHaveBeenCalled();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("actual admin marking browser recovery", () => {
  it("autosaves partial written scores and feedback immediately and restores after logout and remount", async () => {
    await render();
    const section = await openWritten();
    await type(
      section.querySelector<HTMLInputElement>('input[type="number"]')!,
      "0"
    );
    await type(
      section.querySelector<HTMLTextAreaElement>("textarea")!,
      "Last character Z"
    );
    expect(storageText()).toContain("Last character Z");
    expect(mock.calls).toEqual([]);
    mock.data["auth.me"] = null;
    await render();
    expect(
      container.querySelector<HTMLTextAreaElement>("textarea")?.value || ""
    ).not.toContain("Last character Z");
    await remount();
    mock.data["auth.me"] = identity();
    await render();
    const restored = await openWritten();
    expect(
      restored.querySelector<HTMLInputElement>('input[type="number"]')!.value
    ).toBe("0");
    expect(restored.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(
      "Last character Z"
    );
    expect(
      buttonContaining("Save grade and send feedback", restored).disabled
    ).toBe(true);
    expect(storageText()).not.toMatch(
      /PRIVATE GUIDE|LEARNER ANSWER|learner@example|safe-issued-url/
    );
  });
  it("restores the document draft independently with a blank score and partial feedback", async () => {
    await render();
    const section = await openDocument();
    await type(
      section.querySelector<HTMLTextAreaElement>("textarea")!,
      "Unfinished document review"
    );
    await remount();
    const restored = await openDocument();
    expect(restored.querySelector<HTMLInputElement>("input")!.value).toBe("");
    expect(restored.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(
      "Unfinished document review"
    );
    expect(mock.calls).toEqual([]);
  });
  it("does not restore another staff account's marking or reveal it while locked", async () => {
    await render();
    await fillWritten();
    mock.locked = true;
    await render();
    expect(container.textContent).not.toContain("Question one feedback");
    mock.locked = false;
    mock.data["auth.me"] = identity(661);
    await render();
    const other = await openWritten();
    expect(other.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(
      ""
    );
    mock.data["auth.me"] = identity();
    await render();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("Question one feedback");
    expect(mock.calls).toEqual([]);
  });
  it("retains written marking after a rejected final submission and uses the exact original payload", async () => {
    await render();
    const section = await fillWritten();
    mock.reject[writtenPath] = "Submission already marked";
    await click(buttonContaining("Save grade and send feedback", section));
    expect(mock.calls).toEqual([
      {
        path: writtenPath,
        input: {
          attemptId: 101,
          feedback: "Overall feedback",
          responses: [
            { questionId: 1, score: 0, feedback: "Question one feedback" },
            { questionId: 2, score: 90, feedback: "Question two feedback" },
          ],
        },
      },
    ]);
    await remount();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("Question one feedback");
    expect(mock.error).toHaveBeenCalledWith("Submission already marked");
  });
  it("clears only the confirmed written attempt and retains another document's draft", async () => {
    await render();
    const written = await fillWritten();
    const document = await openDocument();
    await type(
      document.querySelector<HTMLTextAreaElement>("textarea")!,
      "Document still in progress"
    );
    await click(buttonContaining("Save grade and send feedback", written));
    await remount();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("");
    expect(
      (await openDocument()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("Document still in progress");
  });
  it("clears document marking only after its explicit successful submission", async () => {
    await render();
    const document = await openDocument();
    await type(document.querySelector<HTMLInputElement>("input")!, "85");
    await type(
      document.querySelector<HTMLTextAreaElement>("textarea")!,
      "Practical document feedback"
    );
    expect(mock.calls).toEqual([]);
    await click(buttonContaining("Save grade and send feedback", document));
    expect(mock.calls).toEqual([
      {
        path: documentPath,
        input: {
          attemptId: 102,
          score: 85,
          feedback: "Practical document feedback",
        },
      },
    ]);
    await remount();
    expect(
      (await openDocument()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("");
  });
  it("warns honestly on storage failure, retains current input and never auto-submits", async () => {
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("Quota exceeded");
    });
    await render();
    const section = await openWritten();
    await type(
      section.querySelector<HTMLTextAreaElement>("textarea")!,
      "Copy me if storage fails"
    );
    expect(section.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(
      "Copy me if storage fails"
    );
    expect(container.textContent).toMatch(
      /unavailable|could not|cannot|failed/i
    );
    expect(mock.calls).toEqual([]);
  });
  it("does not let an old submission callback clear a new account's draft", async () => {
    await render();
    const section = await fillWritten();
    let resolve!: () => void;
    mock.waiting[writtenPath] = new Promise<void>(done => {
      resolve = done;
    });
    await click(buttonContaining("Save grade and send feedback", section));
    mock.data["auth.me"] = identity(661);
    await render();
    const other = await openWritten();
    await type(
      other.querySelector<HTMLTextAreaElement>("textarea")!,
      "Other staff draft"
    );
    await act(async () => resolve());
    await remount();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("Other staff draft");
  });
  it("does not restore a saved draft when current queue access fails", async () => {
    await render();
    await fillWritten();
    mock.errors["academy.admin.markingQueue"] = true;
    await render();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("");
    mock.errors["academy.admin.markingQueue"] = false;
    await render();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("Question one feedback");
  });
  it("persists AI suggestions only when staff explicitly adopt them, without generating or releasing feedback", async () => {
    mock.data["academy.admin.markingQueue"][0].aiReview = {
      generatedAt: "2026-12-18T12:00:00Z",
      model: "Synthetic review",
      suggestions: [1, 2].map(questionId => ({
        questionId,
        suggestedScore: 85,
        suggestedFeedback: `Adopted suggestion ${questionId}`,
        confidence: "high",
        staffAttention: "review",
        staffSummary: "Synthetic summary",
        strengths: [],
        missingOrIncorrect: [],
      })),
    };
    await render();
    const section = await openWritten();
    expect(storageText()).not.toContain("Adopted suggestion");
    expect(mock.calls).toEqual([]);
    await click(buttonContaining("Use suggestions as editable draft", section));
    expect(storageText()).toContain("Adopted suggestion 1");
    expect(mock.calls).toEqual([]);
    await remount();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("Adopted suggestion 1");
    expect(mock.calls).toEqual([]);
  });
  it("does not restore old marking against a changed lesson or question relationship", async () => {
    await render();
    await fillWritten();
    await act(async () => root.unmount());
    mock.data["academy.admin.markingQueue"][0].lesson.id = 12;
    mock.data["academy.admin.markingQueue"][0].responses[0].questionId = 3;
    root = createRoot(container);
    await render();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("");
    expect(mock.calls).toEqual([]);
  });
  it("retains a newer edit when an earlier written submission is confirmed", async () => {
    await render();
    const section = await fillWritten();
    let resolve!: () => void;
    mock.waiting[writtenPath] = new Promise<void>(done => {
      resolve = done;
    });
    await click(buttonContaining("Save grade and send feedback", section));
    await type(
      section.querySelector<HTMLTextAreaElement>("textarea")!,
      "Newer unsent written marking"
    );
    await act(async () => resolve());
    await remount();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("Newer unsent written marking");
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]!.input.responses[0].feedback).toBe(
      "Question one feedback"
    );
  });
  it("retains a newer document edit when an earlier document submission is confirmed", async () => {
    await render();
    const section = await openDocument();
    await type(section.querySelector<HTMLInputElement>("input")!, "85");
    await type(
      section.querySelector<HTMLTextAreaElement>("textarea")!,
      "Submitted document marking"
    );
    let resolve!: () => void;
    mock.waiting[documentPath] = new Promise<void>(done => {
      resolve = done;
    });
    await click(buttonContaining("Save grade and send feedback", section));
    await type(
      section.querySelector<HTMLTextAreaElement>("textarea")!,
      "Newer unsent document marking"
    );
    await act(async () => resolve());
    await remount();
    expect(
      (await openDocument()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("Newer unsent document marking");
    expect(mock.calls).toHaveLength(1);
  });
  it("does not let a same-account old submission clear a changed assessment binding", async () => {
    await render();
    const section = await fillWritten();
    let resolve!: () => void;
    mock.waiting[writtenPath] = new Promise<void>(done => {
      resolve = done;
    });
    await click(buttonContaining("Save grade and send feedback", section));
    mock.data["academy.admin.markingQueue"][0].lesson.id = 12;
    await render();
    await type(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!,
      "New binding draft"
    );
    await act(async () => resolve());
    await remount();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("New binding draft");
  });
  it("does not let a same-account old submission clear marking after lock and return", async () => {
    await render();
    const section = await fillWritten();
    let resolve!: () => void;
    mock.waiting[writtenPath] = new Promise<void>(done => {
      resolve = done;
    });
    await click(buttonContaining("Save grade and send feedback", section));
    mock.locked = true;
    await render();
    mock.locked = false;
    await render();
    await type(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!,
      "Draft after signing back in"
    );
    await act(async () => resolve());
    await remount();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("Draft after signing back in");
  });
  it("rejects valid-envelope document-shaped data in a written editor without crashing or deleting it", async () => {
    const key = "academy-marking-draft:v1:660:admin-written:101";
    const raw = JSON.stringify({
      v: 1,
      signature: JSON.stringify([101, 201, 10, [1, 2]]),
      updatedAt: Date.now(),
      data: { score: 80, feedback: "Wrong editor shape" },
    });
    localStorage.setItem(key, raw);
    await render();
    expect(
      (await openWritten()).querySelector<HTMLTextAreaElement>("textarea")!
        .value
    ).toBe("");
    expect(container.textContent).toMatch(/Autosave unavailable/);
    expect(localStorage.getItem(key)).toBe(raw);
    expect(mock.calls).toEqual([]);
  });
});
