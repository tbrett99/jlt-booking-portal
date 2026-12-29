// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ review: null as any, error: null as any, props: [] as any[] }));
vi.mock("@/lib/trpc", () => ({ trpc: { academy: { admin: { learnerReview: { useQuery: () => ({ data: state.review, error: state.error, isLoading: false, refetch: vi.fn() }) } } } } }));
vi.mock("@/components/AcademyDraftSupport", () => ({ AcademyDraftSupport: () => null }));
vi.mock("@/components/AcademyTrainingUnlock", () => ({ AcademyTrainingUnlock: (props: any) => { state.props.push(props); return React.createElement("div", { "data-testid": "training-unlock" }, "Unlock training"); } }));
vi.mock("@/components/RichEmailEditor", () => ({ RichEmailEditor: () => null, lessonHtmlToPlainText: (s: string) => s, plainTextToLessonHtml: (s: string) => s }));
vi.mock("@/components/AcademyQuestionRichTextEditor", () => ({ AcademyQuestionRichTextEditor: () => null }));
import { LearnerManager } from "./AdminAcademy";

let container: HTMLDivElement;
let root: Root;
function fixture() {
  return { enrollment: { id: 496, status: "in_progress" }, agent: { id: 60248, name: "Synthetic learner", email: "learner@example.test", trainingStage: "Training" }, course: { id: 4, title: "First Class Coaching" }, completion: { percentage: 95, completedRequiredLessons: 52, requiredLessons: 55 }, currentRequiredLesson: { id: 500, title: "Google Ads Prep" }, accreditation: { eligible: false }, modules: [], audit: [], trainingUnlock: { unlocked: false, unlockedAt: null } };
}
async function render(enrollmentId = 496) {
  await act(async () => root.render(<LearnerManager reviewEnrollmentId={enrollmentId} setReviewEnrollmentId={vi.fn()} onAccredit={vi.fn()} onOverride={vi.fn()} onRecordMigrationCompletion={vi.fn()} onResetModuleOriginalTrainingCompletion={vi.fn()} />));
}
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  state.review = fixture(); state.error = null; state.props = [];
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.clearAllMocks(); });

describe("First Class unlock in the actual learner review", () => {
  it("mounts the exact enrollment-owned control while retaining 52/55 in-progress learning", async () => {
    await render();
    expect(container.querySelector('[data-testid="training-unlock"]')).not.toBeNull();
    expect(state.props.at(-1)).toMatchObject({ enrollmentId: 496, status: "in_progress", trainingUnlock: { unlocked: false, unlockedAt: null } });
    expect(container.textContent).toContain("52 / 55");
    expect(container.textContent).toContain("in progress");
    expect(container.textContent).toContain("Mark course complete");
  });
  it("does not offer the control for another course", async () => {
    state.review.course = { id: 3, title: "Social Media Academy" }; state.review.trainingUnlock = null;
    await render(); expect(state.props).toEqual([]);
  });
  it("does not show an old enrollment's unlock control for a new selected learner", async () => {
    await render(999); expect(state.props).toEqual([]);
  });
  it("does not offer an unlock when the review read failed", async () => {
    state.error = new Error("Unavailable"); await render();
    expect(state.props).toEqual([]); expect(container.textContent).toContain("could not be loaded");
  });
  it("passes confirmed saved unlock state without replacing progress", async () => {
    state.review.trainingUnlock = { unlocked: true, unlockedAt: new Date("2026-12-29T12:00:00Z") };
    await render(); expect(state.props.at(-1).trainingUnlock.unlocked).toBe(true); expect(container.textContent).toContain("52 / 55");
  });
});
