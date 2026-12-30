// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  review: null as any,
  error: null as Error | null,
  loading: false,
  draft: null as any,
  reviewQuery: vi.fn(),
  draftQuery: vi.fn(),
  releaseDraft: vi.fn(),
  invalidateReview: vi.fn(),
  refetchReview: vi.fn(),
  onAccredit: vi.fn(),
  onOverride: vi.fn(),
  onRecordMigrationCompletion: vi.fn(),
  onResetModuleOriginalTrainingCompletion: vi.fn(),
  setReviewEnrollmentId: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      academy: {
        admin: { learnerReview: { invalidate: state.invalidateReview } },
      },
    }),
    academy: {
      admin: {
        learnerReview: {
          useQuery: (input: unknown, options: unknown) => {
            state.reviewQuery(input, options);
            return {
              data: state.review,
              error: state.error,
              isLoading: state.loading,
              refetch: state.refetchReview,
            };
          },
        },
        assessmentDraftForSupport: {
          useQuery: (input: unknown, options: unknown) => {
            state.draftQuery(input, options);
            return { data: { draft: state.draft }, refetch: vi.fn() };
          },
        },
        releaseAssessmentDraft: {
          useMutation: () => ({
            mutate: state.releaseDraft,
            isPending: false,
            error: null,
          }),
        },
      },
    },
  },
}));
import { LearnerManager } from "./AdminAcademy";

const guidance = "Completed modules and the next module are available automatically.";
let container: HTMLDivElement;
let root: Root;
function fixture() {
  return {
    enrollment: { id: 496, status: "in_progress" },
    agent: {
      id: 60248,
      name: "Synthetic learner",
      email: "learner@example.test",
      trainingStage: "Training",
    },
    course: { id: 4, title: "First Class Coaching" },
    completion: {
      percentage: 95,
      completedRequiredLessons: 52,
      requiredLessons: 55,
    },
    currentRequiredLesson: { id: 500, title: "Google Ads Prep" },
    accreditation: { eligible: false },
    modules: [],
    audit: [],
    // The protected review supplies this only for First Class courses.
    // Its grant state is not the source of progress-derived availability.
    trainingUnlock: { unlocked: false, unlockedAt: null },
  };
}
function moduleFixture(id = 70, title = "Google Ads") {
  return {
    id,
    title,
    completion: { completedRequiredLessons: 1, requiredLessons: 2 },
    lessons: [
      {
        id: 499,
        title: "Existing completed lesson",
        isRequired: true,
        progress: { completedAt: new Date("2026-12-29T12:00:00Z") },
        staffRecordedCompletion: { reason: "Original training" },
        attempts: [],
      },
      {
        id: 500,
        title: "Google Ads Prep",
        isRequired: true,
        progress: null,
        attempts: [],
      },
    ],
  };
}
async function render(enrollmentId: number | null = 496) {
  await act(async () => root.render(
    <LearnerManager
      reviewEnrollmentId={enrollmentId}
      setReviewEnrollmentId={state.setReviewEnrollmentId}
      onAccredit={state.onAccredit}
      onOverride={state.onOverride}
      onRecordMigrationCompletion={state.onRecordMigrationCompletion}
      onResetModuleOriginalTrainingCompletion={state.onResetModuleOriginalTrainingCompletion}
    />
  ));
}
function button(text: string) {
  const found = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
    .find(item => item.textContent?.trim() === text);
  expect(found, `Expected mounted button: ${text}`).toBeDefined();
  return found!;
}
async function click(text: string) {
  await act(async () => button(text).click());
}
function expectNoUnlockControl() {
  expect(container.textContent).not.toContain("Unlock training");
  expect(container.querySelector('[data-testid="training-unlock"]')).toBeNull();
  expect(Array.from(container.querySelectorAll("button"))
    .some(item => /unlock training/i.test(item.textContent ?? ""))).toBe(false);
}
function expectNoCompletionWrites() {
  expect(state.onAccredit).not.toHaveBeenCalled();
  expect(state.onOverride).not.toHaveBeenCalled();
  expect(state.onRecordMigrationCompletion).not.toHaveBeenCalled();
  expect(state.onResetModuleOriginalTrainingCompletion).not.toHaveBeenCalled();
  expect(state.releaseDraft).not.toHaveBeenCalled();
}
beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network is forbidden in mounted review tests"); }));
  state.review = fixture();
  state.error = null;
  state.loading = false;
  state.draft = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("First Class automatic availability in the actual learner review", () => {
  it("shows one neutral exact-enrollment explanation, no unlock action, and unchanged 52/55 in-progress learning", async () => {
    await render();
    expect(container.textContent?.split(guidance)).toHaveLength(2);
    expect(Array.from(container.querySelectorAll("p"))
      .find(item => item.textContent === guidance)?.querySelector("button")).toBeNull();
    expectNoUnlockControl();
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.textContent).toContain("52 / 55");
    expect(container.textContent).toContain("95% complete");
    expect(container.textContent).toContain("in progress");
    expect(container.textContent).toContain("Google Ads Prep");
    expect(button("Mark course complete")).toBeDefined();
    expect(state.reviewQuery).toHaveBeenLastCalledWith(
      { enrollmentId: 496 }, { enabled: true }
    );
    expect(state.draftQuery).toHaveBeenLastCalledWith(
      { enrollmentId: 496 }, { enabled: true }
    );
    expectNoCompletionWrites();
  });

  it("does not show automatic guidance or an unlock action for another course", async () => {
    state.review.course = { id: 3, title: "Social Media Academy" };
    state.review.trainingUnlock = null;
    await render();
    expect(container.textContent).not.toContain(guidance);
    expect(container.textContent).toContain("Social Media Academy");
    expect(container.textContent).toContain("52 / 55");
    expectNoUnlockControl();
    expectNoCompletionWrites();
  });

  it("suppresses the prior learner's automatic message when a different enrollment is selected", async () => {
    await render();
    expect(container.textContent).toContain(guidance);
    await render(999);
    expect(container.textContent).not.toContain(guidance);
    expectNoUnlockControl();
    expect(state.reviewQuery).toHaveBeenLastCalledWith(
      { enrollmentId: 999 }, { enabled: true }
    );
    expectNoCompletionWrites();
  });

  it("hides retained guidance and completion controls when the review read fails, retaining the existing retry", async () => {
    await render();
    state.error = new Error("Unavailable");
    await render();
    expect(container.textContent).not.toContain(guidance);
    expect(container.textContent).not.toContain("Synthetic learner");
    expect(container.textContent).not.toContain("Mark course complete");
    expect(container.textContent).toContain("could not be loaded");
    expectNoUnlockControl();
    await click("Retry");
    expect(state.refetchReview).toHaveBeenCalledOnce();
    expectNoCompletionWrites();
  });

  it("preserves a prior explicit training grant without adding a button or replacing remaining progress", async () => {
    state.review.trainingUnlock = {
      unlocked: true,
      unlockedAt: new Date("2026-12-29T12:00:00Z"),
    };
    const savedReview = structuredClone(state.review);
    await render();
    expect(container.textContent?.split(guidance)).toHaveLength(2);
    expectNoUnlockControl();
    expect(container.textContent).toContain("52 / 55");
    expect(container.textContent).toContain("in progress");
    expect(container.textContent).toContain("Google Ads Prep");
    expect(button("Mark course complete")).toBeDefined();
    expect(state.review).toEqual(savedReview);
    expectNoCompletionWrites();
  });

  it("keeps the existing module-completion click bound once to the exact enrollment and clicked module", async () => {
    state.review.modules = [moduleFixture(), moduleFixture(71, "Next module")];
    await render();
    const selectedModule = Array.from(container.querySelectorAll("section"))
      .find(section => section.querySelector("h4")?.textContent === "Next module")!;
    const complete = Array.from(selectedModule.querySelectorAll<HTMLButtonElement>("button"))
      .find(item => item.textContent?.trim() === "Record module complete")!;
    expect(complete.disabled).toBe(false);
    await act(async () => complete.click());
    expect(state.onRecordMigrationCompletion).toHaveBeenCalledOnce();
    expect(state.onRecordMigrationCompletion).toHaveBeenCalledWith({
      enrollmentId: 496,
      scope: "module",
      moduleId: 71,
      label: "the required lessons in Next module",
    });
    expect(state.onOverride).not.toHaveBeenCalled();
    expect(state.onResetModuleOriginalTrainingCompletion).not.toHaveBeenCalled();
    expect(state.releaseDraft).not.toHaveBeenCalled();
    // Clicking the existing marking action does not invent completion locally.
    expect(container.textContent).toContain("52 / 55");
    expectNoUnlockControl();
  });

  it("preserves module reset and expanded lesson-completion bindings without another availability step", async () => {
    state.review.modules = [moduleFixture()];
    await render();
    expect(container.querySelector('[id="academy-module-70"]')).toBeNull();
    await click("Reset module completion");
    expect(state.onResetModuleOriginalTrainingCompletion).toHaveBeenCalledOnce();
    expect(state.onResetModuleOriginalTrainingCompletion).toHaveBeenCalledWith({
      enrollmentId: 496, moduleId: 70, label: "Google Ads",
    });
    const expand = container.querySelector<HTMLButtonElement>('[aria-controls="academy-module-70"]')!;
    await act(async () => expand.click());
    expect(expand.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Staff-recorded");
    await click("Record complete");
    expect(state.onRecordMigrationCompletion).toHaveBeenCalledOnce();
    expect(state.onRecordMigrationCompletion).toHaveBeenCalledWith({
      enrollmentId: 496, scope: "lesson", lessonId: 500, label: "Google Ads Prep",
    });
    expect(container.textContent).toContain(guidance);
    expectNoUnlockControl();
  });

  it("keeps completed-module marking disabled while leaving the next unfinished module's control available", async () => {
    const complete = moduleFixture();
    complete.completion.completedRequiredLessons = 2;
    state.review.modules = [complete, moduleFixture(71, "Next module")];
    await render();
    const controls = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .filter(item => item.textContent?.trim() === "Record module complete");
    expect(controls).toHaveLength(2);
    expect(controls[0].disabled).toBe(true);
    expect(controls[1].disabled).toBe(false);
    await act(async () => controls[0].click());
    expectNoCompletionWrites();
    expect(container.textContent).toContain("52 / 55");
    expectNoUnlockControl();
  });

  it("preserves existing mark-course-complete, waive and reopen callbacks", async () => {
    await render();
    await click("Mark course complete");
    await click("Waive course");
    expect(state.onOverride.mock.calls).toEqual([[496, "complete"], [496, "waive"]]);
    state.review.enrollment.status = "completed";
    await render();
    expect(container.textContent).not.toContain("Mark course complete");
    await click("Reopen course");
    expect(state.onOverride.mock.calls).toEqual([
      [496, "complete"], [496, "waive"], [496, "reopen"],
    ]);
    expectNoUnlockControl();
  });

  it("preserves the real exact-enrollment assessment-draft support without automatically releasing it", async () => {
    state.draft = { draftId: "synthetic-draft", savedAt: "2026-12-29T12:00:00Z" };
    await render();
    expect(container.textContent).toContain("Unfinished assessment");
    expect(container.textContent).toContain("must resume this assessment");
    expect(button("Release unfinished assessment").disabled).toBe(true);
    expect(state.draftQuery).toHaveBeenLastCalledWith(
      { enrollmentId: 496 }, { enabled: true }
    );
    expect(container.textContent).toContain(guidance);
    expectNoUnlockControl();
    expectNoCompletionWrites();
  });

  it("does not claim automatic availability while the exact review is loading or no longer selected", async () => {
    await render();
    state.loading = true;
    await render();
    expect(container.textContent).toContain("Loading the");
    expect(container.textContent).not.toContain(guidance);
    expectNoUnlockControl();
    state.loading = false;
    await render(null);
    expect(container.textContent).toBe("");
    expectNoCompletionWrites();
  });
});
