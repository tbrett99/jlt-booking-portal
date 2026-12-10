import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const app = readFileSync(resolve(process.cwd(), "client/src/App.tsx"), "utf8");
const navigation = readFileSync(resolve(process.cwd(), "client/src/components/PortalLayout.tsx"), "utf8");
const agentHome = readFileSync(resolve(process.cwd(), "client/src/pages/academy/AcademyHome.tsx"), "utf8");
const agentCourse = readFileSync(resolve(process.cwd(), "client/src/pages/academy/AcademyCourse.tsx"), "utf8");
const manager = readFileSync(resolve(process.cwd(), "client/src/pages/admin/AdminAcademy.tsx"), "utf8");
const learnerOperations = readFileSync(resolve(process.cwd(), "client/src/pages/admin/AdminAcademyProgressInsights.tsx"), "utf8");
const academyRouter = readFileSync(resolve(process.cwd(), "server/academy-router.ts"), "utf8");
const richEditor = readFileSync(resolve(process.cwd(), "client/src/components/RichEmailEditor.tsx"), "utf8");

describe("JLT Academy interface wiring", () => {
  it("exposes Academy for agents and the manager for admins", () => {
    expect(app).toContain('<Route path="/academy" component={AcademyHome} />');
    expect(app).toContain('<Route path="/admin/academy" component={AdminAcademy} />');
    expect(agentHome).toContain("JLT Academy");
    expect(navigation).toContain('{ label: "Academy Manager", href: "/admin/academy"');
  });

  it("keeps the Academy content-ready instead of pre-populating a course", () => {
    expect(agentHome).toContain("Your learning space is almost ready");
    expect(manager).toMatch(/Create your first course to start building a content-ready\s+Academy/);
    expect(manager).toMatch(/Nothing appears to\s+agents until the course is published/);
  });

  it("keeps the blank new-course editor open instead of immediately reselecting an existing course", () => {
    expect(manager).toContain("const [isCreatingCourse, setIsCreatingCourse] = useState(false)");
    expect(manager).toContain("!courseId && !isCreatingCourse && courses.length");
    expect(manager).toContain("setIsCreatingCourse(true)");
    expect(manager).toContain("setIsCreatingCourse(false)");
  });

  it("provides staff controls for resources, quizzes, learner enrolment and accreditation in their respective Academy workspaces", () => {
    expect(manager).toContain("Downloadable resource");
    expect(manager).toContain("Knowledge-check questions");
    expect(learnerOperations).toContain("Enrol an agent");
    expect(manager).toContain("Accredit");
  });

  it("lets staff amend module and lesson names with an audit trail", () => {
    expect(manager).toContain("Edit module name or summary");
    expect(manager).toContain("Module updated");
    expect(manager).toContain("Edit lesson name and content");
    expect(academyRouter).toContain('action: "module_updated"');
    expect(academyRouter).toContain('action: "lesson_updated"');
  });

  it("keeps Academy Manager focused on one expandable module at a time", () => {
    expect(manager).toContain("const [openModuleId, setOpenModuleId]");
    expect(manager).toContain("aria-expanded={isOpen}");
    expect(manager).toContain("aria-controls={`academy-module-${module.id}`}");
    expect(manager).toContain("current === module.id ? null : module.id");
    expect(manager).toContain("setOpenModuleId(module.id)");
  });

  it("never submits quiz questions with an invalid lesson ID", () => {
    expect(manager).toContain("const lessonId = Number(result.id)");
    expect(manager).toContain("Number.isSafeInteger(lessonId)");
    expect(manager).toMatch(/lessonId,\s+questions: snapshot\.questions/);
  });

  it("does not re-submit unchanged assessment questions when saving an existing lesson's content", () => {
    expect(manager).toContain("originalQuestionSignature");
    expect(manager).toContain("academyQuestionDraftSignature");
    expect(manager).toContain("const shouldReplaceQuestions");
    expect(manager).toContain("lessonIdBeforeSave === null");
    expect(manager).toContain("Saving lesson wording, resources or layout does not update these questions.");
    expect(manager).toContain("you can revise question wording and private marking guides");
  });

  it("provides a template-led, additive CSV import for multiple-choice quizzes", () => {
    expect(manager).toContain("Download CSV template");
    expect(manager).toContain("Import CSV");
    expect(manager).toContain("academyQuizCsvTemplate");
    expect(manager).toContain("importMultipleChoiceQuestions");
    expect(manager).toContain("questions already shown here");
    expect(academyRouter).toContain("parseMultipleChoiceQuizCsv");
    expect(academyRouter).toContain('action: "assessment_questions_imported"');
  });

  it("supports a substantial final exam consistently across authoring, submission and marking", () => {
    expect(manager).toContain("MAX_ACADEMY_ASSESSMENT_QUESTIONS");
    expect(manager).toContain("draft.questions.length >= MAX_ACADEMY_ASSESSMENT_QUESTIONS");
    expect(academyRouter).toContain("MAX_ACADEMY_ASSESSMENT_QUESTIONS");
    expect(academyRouter.match(/\.max\(MAX_ACADEMY_ASSESSMENT_QUESTIONS\)/g)).toHaveLength(4);
    for (const [procedure, array] of [
      ["replaceQuestions", "questions"], ["submitAssessment", "answers"],
      ["markWrittenAssessment", "responses"], ["saveAssessmentDraft", "answers"],
    ]) {
      const start = academyRouter.indexOf(`    ${procedure}:`);
      expect(start, `${procedure} input is present`).toBeGreaterThan(-1);
      const input = academyRouter.slice(start, academyRouter.indexOf(".mutation(", start));
      expect(input, `${procedure} bounds its ${array} array`).toContain(`${array}: z.array(`);
      expect(input.match(/\.max\(MAX_ACADEMY_ASSESSMENT_QUESTIONS\)/g), `${procedure} assessment size bound`).toHaveLength(1);
    }
    expect(academyRouter).toContain("existing.length + questions.length > MAX_ACADEMY_ASSESSMENT_QUESTIONS");
  });

  it("keeps useful Academy paste formatting while filtering unsafe clipboard markup", () => {
    expect(manager).toContain("preserveClipboardFormatting");
    expect(manager).toContain("Smart format pasted text");
    expect(richEditor).toContain("TableKit.configure");
    expect(richEditor).toContain("transformPastedHTML: normaliseClipboardHtml");
    expect(richEditor).toContain("plainTextToLessonHtml");
    expect(richEditor).toContain("handlePaste: (view, event)");
    expect(richEditor).toContain("insertLessonHtmlIntoView");
    expect(richEditor).toContain("[&_.ProseMirror_ul]:list-disc");
    expect(richEditor).toContain("[&_.ProseMirror_ol]:list-decimal");
    expect(richEditor).toContain("script, style, iframe, object, embed, form");
    expect(manager).toContain("Formatted ${headings} heading");
    expect(manager).toContain("preview below has been updated");
    expect(agentCourse).toContain("normaliseAcademyLessonContent");
    expect(agentCourse).toContain("academy-lesson-content");
  });
});
