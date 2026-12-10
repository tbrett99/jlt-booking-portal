import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ user: { id: 9 } as { id: number } | null, agentView: false,
  course: null as any, queryError: null as any, calls: [] as { path: string; input: any }[],
  updatedAt: 1, fetching: false,
  handlers: {} as Record<string, (input: any) => any>, invalidate: vi.fn(), refetch: vi.fn(), network: vi.fn() }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: mock.user }) }));
vi.mock("@/contexts/ViewModeContext", () => ({ useViewMode: () => ({ isAgentView: mock.agentView }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/trpc", async () => {
  const React = await import("react");
  const node = (path = ""): any => new Proxy({}, { get: (_, key: string) => {
    if (key === "useUtils") return () => node("utils");
    if (key === "invalidate") return (input: any) => mock.invalidate(path, input);
    if (key === "useQuery") return () => ({ data: mock.course, error: mock.queryError, isLoading: false, isFetching: mock.fetching,
      dataUpdatedAt: mock.updatedAt, isSuccess: !mock.queryError, refetch: mock.refetch });
    if (key === "useMutation") return (options: any = {}) => {
      const [isPending, setPending] = React.useState(false);
      const mutateAsync = async (input: any) => {
        mock.calls.push({ path, input: structuredClone(input) }); setPending(true);
        try { const result = await (mock.handlers[path]?.(input) ?? { success: true }); await options.onSuccess?.(result, input); return result; }
        catch (error) { options.onError?.(error, input); throw error; }
        finally { setPending(false); }
      };
      return { mutateAsync, mutate: (input: any) => void mutateAsync(input).catch(() => undefined), isPending };
    };
    return node(path ? `${path}.${key}` : key);
  } });
  return { trpc: node() };
});
import { useAcademyAssessmentDraft, type AcademyAssessmentDraft, type AcademyDraftQueryState } from "@/hooks/useAcademyAssessmentDraft";
import AcademyCourse from "./AcademyCourse";
import { toast } from "sonner";

const savePath = "academy.agent.saveAssessmentDraft", submitPath = "academy.agent.submitAssessment", startPath = "academy.agent.startAssessment";
const a = (text: string) => [{ questionId: 31, responseText: text }];
const dto = (revision = 0, text = "", draftId = "draft-one"): AcademyAssessmentDraft => ({ draftId, lessonId: 11, revision,
  answers: text ? a(text) : [], startedAt: new Date("2026-12-01T00:00:00Z"), savedAt: new Date("2026-12-01T00:00:00Z") });
function deferred<T = any>() { let resolve!: (v: T) => void, reject!: (v: any) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
let root: Root, container: HTMLDivElement, hook: ReturnType<typeof useAcademyAssessmentDraft>;
let server: AcademyAssessmentDraft | null | undefined, enabled: boolean, writable: boolean;
let queryState: AcademyDraftQueryState | undefined;
const localKey = (id = 9) => `academy-assessment-draft:${id}:20:draft-one`;
function Harness() {
  hook = useAcademyAssessmentDraft(20, server, enabled, writable, undefined, queryState);
  return <div><textarea aria-label="Live answer" value={hook.answers[0]?.responseText ?? ""} disabled={hook.frozen} onChange={event => hook.setAnswers(a(event.target.value))} />
    <output>{hook.status}</output><p role="alert">{hook.storageWarning}</p><span data-dirty={hook.hasUnsaved} />
    <button onClick={() => void hook.flush()}>Flush</button><button onClick={() => void hook.retry()}>Retry</button>
    <button onClick={hook.applyRecovery}>Restore local</button><button onClick={hook.clearRecovery}>Keep server</button></div>;
}
async function render(element: React.ReactNode = <Harness />) { await act(async () => root.render(element)); }
async function tick(ms = 700) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function settle(action: () => any) { await act(async () => { action(); await Promise.resolve(); }); }
async function change(text: string, control = container.querySelector<HTMLTextAreaElement>("textarea")!) {
  expect(control).toBeTruthy();
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(control, text); control.dispatchEvent(new Event("input", { bubbles: true })); });
}
function button(text: string) { const found = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.trim() === text); expect(found, text).toBeTruthy(); return found!; }
async function click(text: string) { await act(async () => button(text).click()); }
const saves = () => mock.calls.filter(call => call.path === savePath);
const submits = () => mock.calls.filter(call => call.path === submitPath);
function local(text: string, baseRevision = 0, id = 9) { window.localStorage.setItem(localKey(id), JSON.stringify({ accountId: id, enrollmentId: 20, draftId: "draft-one", baseRevision, answers: a(text), savedAt: new Date().toISOString() })); }
function question(type = "free_text") { return { id: 31, prompt: "Private written question", questionType: type, answerOptions: ["First answer", "Second answer"], maxWords: 100, allowPaste: false,
  resit: { passed: false, attemptCount: 0, supportRequired: false } }; }
function lesson(id = 11, options: any = {}) { return { id, title: `Lesson ${id}`, summary: null, contentHtml: `<p>Private material ${id}</p>`, videoUrl: "https://www.youtube.com/watch?v=abcdefghijk",
  attachmentUrl: "https://example.test/resource.pdf", attachmentName: "Lesson resource", questions: [question()], attempts: [], progress: null, isRequired: true, locked: false,
  requiresAcknowledgement: false, requiresAssessment: true, assessmentMode: "quiz", assessmentPassMark: 70, hasWrittenAssessment: true, writtenAssessmentQuestionCount: 1, ...options }; }
function course(draft: AcademyAssessmentDraft | null = dto(), options: any = {}) { return { course: { id: 7, title: "Synthetic course", summary: "Course summary", isFirstClassTraining: false }, enrollment: { id: 20, status: "in_progress" },
  progress: { percentage: 0, completedRequiredLessons: 0, requiredLessons: 2, isComplete: false }, assessmentDraft: draft, assessmentDraftsReady: true,
  modules: [{ id: 9, title: "Module", lessons: [lesson(), lesson(12, { requiresAssessment: false, questions: [], hasWrittenAssessment: false })] }], ...options }; }
const page = () => <AcademyCourse enrollmentId="20" />;
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("React", React); vi.stubGlobal("fetch", mock.network);
  mock.network.mockImplementation(() => { throw new Error("No actual network allowed"); });
  (window as any).happyDOM.settings.disableIframePageLoading = true;
  (window as any).happyDOM.settings.enableFileSystemHttpRequests = false;
  vi.spyOn(console, "error").mockImplementation((...args) => { if (!String(args[0]).includes("Iframe page loading is disabled")) process.stderr.write(args.map(String).join(" ") + "\n"); });
  mock.user = { id: 9 }; mock.agentView = false; mock.queryError = null; mock.calls = []; mock.handlers = {}; mock.updatedAt = 1; mock.fetching = false; queryState = undefined;
  mock.invalidate.mockResolvedValue(undefined); mock.refetch.mockImplementation(async () => ({ isSuccess: true, error: null, data: mock.course }));
  mock.handlers[savePath] = input => ({ ...dto(input.expectedRevision + 1), answers: input.answers });
  mock.handlers[startPath] = () => dto(); mock.handlers[submitPath] = () => ({ status: "awaiting_marking", passed: false });
  server = dto(); enabled = true; writable = true; mock.course = course(); window.localStorage.clear();
  vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); expect(mock.network).not.toHaveBeenCalled(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("mounted assessment draft hook", () => {
  it("debounces edits for 700ms and writes every edit locally immediately", async () => {
    await render(); await change("first"); expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(a("first")); await tick(699); expect(saves()).toHaveLength(0);
    await change("latest"); await tick(699); expect(saves()).toHaveLength(0); await tick(1); expect(saves()).toHaveLength(1); expect(saves()[0].input.answers).toEqual(a("latest")); expect(hook.status).toBe("saved");
  });
  it("does not claim saved or permit silent unload when an edit reverts during an in-flight save", async () => {
    server = dto(0, "base"); const gate = deferred(); mock.handlers[savePath] = input => input.expectedRevision === 0 ? gate.promise : ({ ...dto(2), answers: input.answers });
    await render(); await change("sent"); await tick(); await change("base"); expect(hook.status).toBe("saving"); expect(hook.hasUnsaved).toBe(true);
    const unload = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(unload); expect(unload.defaultPrevented).toBe(true);
    await settle(() => gate.resolve(dto(1, "sent"))); expect(saves()).toHaveLength(2); expect(saves()[1].input).toMatchObject({ expectedRevision: 1, answers: a("base") }); expect(hook.status).toBe("saved");
  });
  it("does not duplicate a successful debounced snapshot", async () => { await render(); await change("one"); await tick(); await tick(5000); await settle(() => hook.flush()); expect(saves()).toHaveLength(1); expect(hook.draft?.revision).toBe(1); });
  it("warns on unload immediately before the debounce and stops after confirmation", async () => {
    await render(); await change("unsent"); const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
    await tick(); const clean = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(clean); expect(clean.defaultPrevented).toBe(false);
  });
  it("serializes typing during an in-flight save against the synchronously confirmed revision", async () => {
    const gate = deferred(); mock.handlers[savePath] = input => input.expectedRevision === 0 ? gate.promise : ({ ...dto(2), answers: input.answers });
    await render(); await change("first"); await tick(); await change("second"); await tick(); expect(saves()).toHaveLength(1); expect(hook.hasUnsaved).toBe(true);
    await settle(() => gate.resolve(dto(1, "first"))); expect(saves()).toHaveLength(2); expect(saves()[1].input).toMatchObject({ expectedRevision: 1, answers: a("second") }); expect(hook.answers).toEqual(a("second")); expect(hook.status).toBe("saved");
  });
  it("two simultaneous flushes wait for the existing drain and the latest dirty snapshot", async () => {
    const first = deferred(), second = deferred(); mock.handlers[savePath] = input => input.expectedRevision === 0 ? first.promise : second.promise;
    await render(); await change("first"); await tick(); await change("latest"); let one: any, two: any;
    await settle(() => { void hook.flush().then(v => one = v); void hook.flush().then(v => two = v); }); expect(one).toBeUndefined(); expect(two).toBeUndefined();
    await settle(() => first.resolve(dto(1, "first"))); expect(saves()).toHaveLength(2); expect(one).toBeUndefined(); expect(hook.status).toBe("saving");
    await settle(() => second.resolve(dto(2, "latest"))); expect(one).toMatchObject({ revision: 2, answers: a("latest") }); expect(two).toEqual(one); expect(saves()).toHaveLength(2);
  });
  it("stops a failed queue until an explicit retry and preserves typing", async () => {
    mock.handlers[savePath] = () => { throw new Error("Offline"); }; await render(); await change("first"); await tick(); expect(hook.status).toBe("error");
    await change("still local"); await tick(5000); expect(saves()).toHaveLength(1); expect(hook.status).toBe("error");
    mock.handlers[savePath] = input => ({ ...dto(1), answers: input.answers }); await click("Retry"); expect(saves()).toHaveLength(2); expect(saves()[1].input.answers).toEqual(a("still local")); expect(hook.status).toBe("saved");
  });
  it("a mutation revision conflict stops flush and preserves local edits until a fresh manual server choice", async () => { mock.handlers[savePath] = () => Promise.reject(Object.assign(new Error("Revision conflict"), { data: { code: "CONFLICT" } })); await render(); await change("text"); let result: any; await settle(() => void hook.flush().then(v => result = v)); expect(result).toBeNull(); expect(hook.status).toBe("conflict"); expect(hook.answers).toEqual(a("text")); await click("Flush"); await click("Retry"); expect(saves()).toHaveLength(1); await settle(() => hook.reloadServer(dto(2, "fresh server"))); expect(hook.status).toBe("recovery"); expect(hook.answers).toEqual(a("fresh server")); });
  it("preserves dirty local answers on equal/lower periodic refetches", async () => {
    server = dto(2, "server"); await render(); await change("local"); server = dto(2, "different stale"); await render(); expect(hook.answers).toEqual(a("local")); server = dto(1, "older"); await render(); expect(hook.answers).toEqual(a("local")); expect(hook.draft?.revision).toBe(2);
  });
  it("adopts a newer periodic server revision only when clean", async () => { await render(); server = dto(3, "fresh"); await render(); expect(hook.answers).toEqual(a("fresh")); expect(hook.draft?.revision).toBe(3); });
  it("a newer server revision causes explicit conflict without overwriting local edits", async () => {
    await render(); await change("local"); server = dto(3, "other browser"); await render(); expect(hook.status).toBe("conflict"); expect(hook.answers).toEqual(a("local")); await tick(3000); expect(saves()).toHaveLength(0);
    await settle(() => hook.retry()); expect(saves()).toHaveLength(0); expect(JSON.parse(localStorage.getItem(localKey())!).baseRevision).toBe(0);
  });
  it("requires manual server reload before restoring conflict-local answers against the fresh base", async () => {
    await render(); await change("local"); server = dto(3, "server newer"); await render(); await settle(() => hook.reloadServer()); expect(hook.answers).toEqual(a("server newer")); expect(hook.status).toBe("recovery");
    await click("Restore local"); expect(hook.answers).toEqual(a("local")); await tick(); expect(saves()[0].input.expectedRevision).toBe(3);
  });
  it("can discard the preserved conflict-local copy only after the manual choice", async () => { await render(); await change("local"); server = dto(2, "server"); await render(); await settle(() => hook.reloadServer()); await click("Keep server"); expect(hook.recovery).toBeNull(); expect(hook.answers).toEqual(a("server")); expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(a("server")); });
  it("recovers unsent local edits with the same base revision only after user action", async () => { local("unsent", 0); await render(); expect(hook.status).toBe("recovery"); expect(hook.answers).toEqual([]); await tick(); expect(saves()).toHaveLength(0); await click("Restore local"); await tick(); expect(saves()[0].input.answers).toEqual(a("unsent")); });
  it("recovers an older-base local copy and rebases it only on explicit restoration", async () => { local("older local", 0); server = dto(4, "fresh"); await render(); expect(hook.recovery).toBeTruthy(); server = dto(5, "periodic fresh"); await render(); expect(hook.status).toBe("conflict"); expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(a("older local")); await settle(() => hook.reloadServer()); await click("Restore local"); expect(JSON.parse(localStorage.getItem(localKey())!).baseRevision).toBe(5); await tick(); expect(saves()[0].input.expectedRevision).toBe(5); });
  it("survives actual unmount/reload without sending the unsent local backup automatically", async () => {
    await render(); await change("reload me"); await act(async () => root.unmount()); root = createRoot(container); await render(); expect(hook.status).toBe("recovery"); await tick(); expect(saves()).toHaveLength(0); await click("Restore local"); expect(container.querySelector("textarea")!.value).toBe("reload me");
  });
  it("shows an honest local-storage warning instead of claiming a backup exists", async () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("blocked"); }); await render(); await change("unprotected"); expect(container.querySelector('[role="alert"]')?.textContent).toContain("may be lost"); expect(hook.hasUnsaved).toBe(true); await tick(); expect(hook.status).toBe("saved"); expect(hook.storageWarning).toContain("unavailable");
  });
  it("does not read, write, or send preview/read-only backups", async () => { writable = false; local("foreign"); const writes = vi.spyOn(Storage.prototype, "setItem"), reads = vi.spyOn(Storage.prototype, "getItem"); await render(); await settle(() => hook.setAnswers(a("no"))); await tick(); expect(writes).not.toHaveBeenCalled(); expect(reads).not.toHaveBeenCalled(); expect(hook.draft).toBeNull(); expect(saves()).toHaveLength(0); });
  it("rejects a foreign envelope even when placed under the current account key", async () => { local("foreign"); const value = JSON.parse(localStorage.getItem(localKey())!); value.accountId = 88; localStorage.setItem(localKey(), JSON.stringify(value)); await render(); expect(hook.recovery).toBeNull(); });
  it("ignores late account-A save results and never echoes them into account-B storage", async () => {
    const gate = deferred(); mock.handlers[savePath] = () => gate.promise; await render(); await change("account A"); await tick(); mock.user = { id: 10 }; await render(); expect(hook.draft).toBeNull(); server = dto(0, "account B", "draft-account-B"); await render();
    await settle(() => gate.resolve(dto(1, "account A"))); expect(hook.answers).toEqual(a("account B")); expect(localStorage.getItem(localKey(10))).toBeNull(); expect(saves()).toHaveLength(1);
  });
  it("clears local state on logout and ignores the pending response", async () => { const gate = deferred(); mock.handlers[savePath] = () => gate.promise; await render(); await change("secret"); await tick(); mock.user = null; await render(); await settle(() => gate.resolve(dto(1, "secret"))); expect(hook.draft).toBeNull(); expect(hook.answers).toEqual([]); });
  it("pauses network on a transient query failure without discarding the draft", async () => { await render(); await change("paused"); enabled = false; server = undefined; await render(); await tick(); expect(saves()).toHaveLength(0); expect(hook.answers).toEqual(a("paused")); expect(hook.draft?.draftId).toBe("draft-one"); let value: any; await settle(() => void hook.flush().then(v => value = v)); expect(value).toBeNull(); enabled = true; server = dto(); await render(); await tick(); expect(saves()).toHaveLength(1); });
  it("does not drain newer edits after access pauses during an in-flight save", async () => { const gate = deferred(); mock.handlers[savePath] = () => gate.promise; await render(); await change("one"); await tick(); await change("two"); enabled = false; await render(); await settle(() => gate.resolve(dto(1, "one"))); await tick(); expect(saves()).toHaveLength(1); expect(hook.answers).toEqual(a("two")); expect(hook.hasUnsaved).toBe(true); expect(hook.status).not.toBe("saved"); });
  it("resets mounted ownership under real StrictMode effect replay", async () => { await render(<React.StrictMode><Harness /></React.StrictMode>); await change("strict edit"); await tick(); expect(saves()).toHaveLength(1); expect(hook.status).toBe("saved"); });
  it("suppresses old cached active drafts and clears backup only after confirmed completion", async () => { await render(); await change("final"); await settle(() => hook.flush()); expect(localStorage.getItem(localKey())).not.toBeNull(); await settle(() => hook.complete()); expect(hook.draft).toBeNull(); expect(localStorage.getItem(localKey())).toBeNull(); server = dto(1, "final"); await render(); await tick(); expect(hook.draft).toBeNull(); expect(saves()).toHaveLength(1); });
});

describe("actual course assessment DOM", () => {
  it("conceals written questions until starting and gives the no-timer locking notice", async () => { mock.course = course(null); await render(page()); expect(container.querySelector("textarea")).toBeNull(); expect(container.textContent).not.toContain("Private written question"); expect(container.textContent).toContain("There is no timer"); expect(container.textContent).toContain("Private material 11"); await click("Start written assessment"); expect(container.querySelector("textarea")).toBeTruthy(); expect(container.textContent).not.toContain("Private material 11"); });
  it("adopts start success immediately without waiting for invalidation", async () => { mock.course = course(null); const gate = deferred(); mock.invalidate.mockReturnValue(gate.promise); await render(page()); await click("Start written assessment"); expect(container.querySelector("textarea")).toBeTruthy(); await settle(() => gate.resolve(undefined)); });
  it("disables start when the draft table is unavailable without falling back to direct written submission", async () => { mock.course = course(null, { assessmentDraftsReady: false }); await render(page()); expect(button("Start written assessment").disabled).toBe(true); expect(container.textContent).toContain("temporarily unavailable"); expect(container.querySelector("textarea")).toBeNull(); await click("Start written assessment"); expect(mock.calls.some(call => call.path === startPath)).toBe(false); });
  it("hides all content, resources and videos during the active assessment and disables every other lesson", async () => { await render(page()); expect(container.querySelector("iframe")).toBeNull(); expect(container.querySelector('a[href="https://example.test/resource.pdf"]')).toBeNull(); expect(container.textContent).not.toContain("Private material"); const other = Array.from(container.querySelectorAll<HTMLButtonElement>("#academy-course-module-9 button")).find(b => b.textContent?.includes("Lesson 12"))!; expect(other.disabled).toBe(true); await act(async () => other.click()); expect(container.querySelector("h2")!.textContent).toBe("Lesson 11"); });
  it("freezes final submission, waits for save, and submits precisely the confirmed latest snapshot", async () => {
    const save = deferred(), final = deferred(); mock.handlers[savePath] = () => save.promise; mock.handlers[submitPath] = () => final.promise;
    await render(page()); await change("exact final answer"); await click("Submit outstanding answers for marking"); expect(container.querySelector("textarea")!.disabled).toBe(true); expect(submits()).toHaveLength(0); expect(saves()).toHaveLength(1);
    await click("Submitting..."); expect(saves()).toHaveLength(1); await settle(() => save.resolve(dto(1, "exact final answer"))); expect(submits()[0].input).toMatchObject({ draftId: "draft-one", expectedRevision: 1, answers: a("exact final answer") }); expect(localStorage.getItem(localKey())).not.toBeNull();
    await settle(() => final.resolve({ status: "awaiting_marking", passed: false })); expect(localStorage.getItem(localKey())).toBeNull(); expect(container.querySelector("textarea")).toBeNull(); expect(container.textContent).toContain("Written response submitted for marking"); await tick(2000); expect(saves()).toHaveLength(1);
  });
  it("retains the backup and unfreezes when final submission fails", async () => { mock.handlers[submitPath] = () => Promise.reject(new Error("Temporary final error")); await render(page()); await change("keep me"); await click("Submit outstanding answers for marking"); expect(localStorage.getItem(localKey())).not.toBeNull(); expect(container.querySelector("textarea")!.value).toBe("keep me"); expect(container.querySelector("textarea")!.disabled).toBe(false); expect(toast.error).toHaveBeenCalledWith("Temporary final error"); });
  it("keeps Save & exit failures on the page and allows a deliberate retry", async () => { mock.handlers[savePath] = () => Promise.reject(new Error("Offline save")); await render(page()); await change("stay here"); await click("Save & exit"); expect(window.location.assign).not.toHaveBeenCalled(); expect(container.querySelector("textarea")!.value).toBe("stay here"); expect(container.textContent).toContain("Draft not saved"); mock.handlers[savePath] = input => ({ ...dto(1), answers: input.answers }); await click("Retry draft save"); await click("Save & exit"); expect(window.location.assign).toHaveBeenCalledWith("/academy"); });
  it("Save & exit freezes typing and only navigates after confirmed save", async () => { const gate = deferred(); mock.handlers[savePath] = () => gate.promise; await render(page()); await change("exit snapshot"); await click("Save & exit"); expect(container.querySelector("textarea")!.disabled).toBe(true); expect(window.location.assign).not.toHaveBeenCalled(); await settle(() => gate.resolve(dto(1, "exit snapshot"))); expect(window.location.assign).toHaveBeenCalledWith("/academy"); });
  it("offers server reload followed by a separate local-restore choice for conflicts", async () => { await render(page()); await change("mine"); mock.course = course(dto(3, "theirs")); await render(page()); expect(container.querySelector("textarea")!.value).toBe("mine"); await click("Reload server draft"); expect(container.querySelector("textarea")!.value).toBe("theirs"); await click("Restore local answers"); expect(container.querySelector("textarea")!.value).toBe("mine"); await tick(); expect(saves()[0].input.expectedRevision).toBe(3); });
  it("preserves the active draft across hidden access errors and sends nothing until access is restored", async () => { await render(page()); await change("paused answer"); mock.queryError = { message: "Access lost", data: { code: "FORBIDDEN" } }; await render(page()); await tick(); expect(container.querySelector("main")).toBeNull(); expect(saves()).toHaveLength(0); mock.queryError = null; await render(page()); expect(container.querySelector("textarea")!.value).toBe("paused answer"); await tick(); expect(saves()).toHaveLength(1); });
  it("keeps MCQ submission working without starting a written draft", async () => { mock.course = course(null); mock.course.modules[0].lessons[0] = lesson(11, { hasWrittenAssessment: false, questions: [question("multiple_choice")] }); await render(page()); expect(container.textContent).not.toContain("Start written assessment"); await act(async () => container.querySelector<HTMLInputElement>('input[type="radio"]')!.click()); await click("Submit outstanding questions"); expect(submits()[0].input).toMatchObject({ answers: [{ questionId: 31, selectedIndex: 0 }] }); expect(submits()[0].input.draftId).toBeUndefined(); });
  it("keeps document assessment upload controls outside the written-start flow", async () => { mock.course = course(null); mock.course.modules[0].lessons[0] = lesson(11, { assessmentMode: "document_upload", hasAssessmentTemplate: false }); await render(page()); expect(container.querySelector('input[type="file"]')).toBeTruthy(); expect(container.textContent).not.toContain("Start written assessment"); expect(container.querySelector("textarea")).toBeNull(); });
  it("keeps preview questions usable with no draft storage or learner network writes", async () => { mock.agentView = true; mock.course = course(null); await render(<AcademyCourse previewCourseId="7" />); await change("preview only"); await click("Preview submission (not recorded)"); await tick(); expect(mock.calls).toHaveLength(0); expect(localStorage.length).toBe(0); });
  it("keeps completed review and read-only recap material visible with no live answer controls", async () => { mock.course = course(null); mock.course.course.isFirstClassTraining = true; mock.course.enrollment.status = "waived"; mock.course.modules[0].lessons[0].progress = { completedAt: new Date() }; await render(page()); await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("#academy-course-module-9 button")).find(b => b.textContent?.includes("Lesson 11"))!.click()); expect(container.querySelector('[aria-label="Completed assessment review"]')).toBeTruthy(); expect(container.textContent).toContain("Private material 11"); expect(container.querySelector("textarea")).toBeNull(); expect(mock.calls).toHaveLength(0); });
  it("shows pending feedback and submitted-for-marking review without a new start action", async () => { mock.course = course(null); mock.course.modules[0].lessons[0].attempts = [{ id: 80, status: "awaiting_marking", passed: false, responses: [] }]; await render(page()); expect(container.textContent).toContain("Written response submitted for marking"); expect(container.querySelector("textarea")).toBeNull(); expect(container.textContent).not.toContain("Start written assessment"); });
});

describe("fresh draft lifecycle reconciliation", () => {
  const freshQuery = (dataUpdatedAt: number, options: Partial<AcademyDraftQueryState> = {}): AcademyDraftQueryState => ({ dataUpdatedAt, isSuccess: true, isFetching: false, submittedLessonIds: [], ...options });
  const otherLesson = () => Array.from(container.querySelectorAll<HTMLButtonElement>("#academy-course-module-9 button")).find(b => b.textContent?.includes("Lesson 12"))!;
  const removeObsolete = "Keep current answers and remove obsolete questions from this draft";

  it("submits then acknowledges failed fresh feedback and starts a resit on the same mounted page", async () => {
    await render(page()); await change("first final"); await click("Submit outstanding answers for marking");
    expect(container.textContent).toContain("Written response submitted for marking");
    const failed = { id: 81, status: "feedback_pending", passed: false, score: 40, graderFeedback: "Revise this answer", responses: [{ questionId: 31, responseText: "first final", score: 40 }] };
    mock.course = course(null); mock.course.modules[0].lessons[0].attempts = [failed]; mock.updatedAt = 2; await render(page());
    expect(container.textContent).toContain("Your feedback needs acknowledgement");
    mock.handlers["academy.agent.acknowledgeAssessmentFeedback"] = () => ({ passed: false });
    await click("I have read and acknowledge this feedback");
    mock.course = course(null); mock.course.modules[0].lessons[0].attempts = [{ ...failed, status: "failed", feedbackAcknowledgedAt: new Date() }]; mock.updatedAt = 3; await render(page());
    expect(container.textContent).not.toContain("Written response submitted for marking");
    mock.handlers[startPath] = () => dto(0, "", "resit-two"); await click("Start written assessment");
    expect(container.querySelector("textarea")).toBeTruthy(); await change("resit answer"); await tick();
    expect(saves().at(-1)!.input).toMatchObject({ draftId: "resit-two", expectedRevision: 0, answers: a("resit answer") });
  });

  it("does not open a duplicate Start gap on cached absence or fresh historical attempts during final submission", async () => {
    mock.course.modules[0].lessons[0].attempts = [{ id: 79, status: "failed", passed: false, feedbackAcknowledgedAt: new Date(), responses: [] }];
    const final = deferred(); mock.handlers[submitPath] = () => final.promise;
    await render(page()); await change("final"); await click("Submit outstanding answers for marking");
    mock.course = course(null); mock.course.modules[0].lessons[0].attempts = [{ id: 79, status: "failed", passed: false, feedbackAcknowledgedAt: new Date(), responses: [] }]; mock.updatedAt = 2;
    await render(page()); expect(container.textContent).not.toContain("Start written assessment");
    await settle(() => final.resolve({ status: "awaiting_marking", passed: false }));
    expect(container.textContent).toContain("Written response submitted for marking");
    mock.updatedAt = 3; await render(page()); expect(container.textContent).not.toContain("Start written assessment");
    mock.course = course(null); mock.course.modules[0].lessons[0].attempts = [{ id: 80, status: "awaiting_marking", passed: false, responses: [] }]; mock.updatedAt = 4; await render(page());
    expect(container.textContent).toContain("Written response submitted for marking"); expect(mock.calls.filter(c => c.path === startPath)).toHaveLength(0);
  });

  it("clears the temporary submission latch when adopting a genuinely new draft", async () => {
    queryState = freshQuery(1); await render(); await settle(() => hook.complete()); expect(hook.submittedLessonId).toBe(11);
    await settle(() => hook.adopt(dto(0, "resit", "draft-two"))); expect(hook.submittedLessonId).toBeNull(); expect(hook.draft?.draftId).toBe("draft-two");
  });

  it("reconciles a clean staff release and allows other lessons without remount", async () => {
    mock.course = course(dto(2, "saved prior answer")); await render(page()); expect(otherLesson().disabled).toBe(true);
    mock.course = course(null); mock.updatedAt = 2; await render(page());
    expect(container.querySelector('[aria-label="Assessment draft status"]')).toBeNull(); expect(otherLesson().disabled).toBe(false);
    expect(container.querySelector('[aria-label="Preserved closed draft"]')!.textContent).toContain("saved prior answer");
    await act(async () => otherLesson().click()); expect(container.querySelector("h2")!.textContent).toBe("Lesson 12");
    expect(container.textContent).toContain("Private material 12"); await tick(1000); expect(saves()).toHaveLength(0);
  });

  it("reconciles a dirty staff release, cancels old debounce saves, and retains copiable local answers", async () => {
    await render(page()); await change("unsent retained work"); mock.course = course(null); mock.updatedAt = 2; await render(page());
    await tick(2000); expect(saves()).toHaveLength(0); expect(otherLesson().disabled).toBe(false);
    const retained = container.querySelector('[aria-label="Preserved answer for question 31"]')!; expect(retained.textContent).toContain("unsent retained work"); expect(retained.getAttribute("tabindex")).toBe("0");
    expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(a("unsent retained work"));
  });

  it("external final submission invalidates an old in-flight save and preserves newer local work", async () => {
    const pending = deferred(); mock.handlers[savePath] = () => pending.promise; await render(page()); await change("sent elsewhere"); await tick(); await change("latest local work");
    mock.course = course(null); mock.course.modules[0].lessons[0].attempts = [{ id: 90, status: "awaiting_marking", passed: false, responses: [] }]; mock.updatedAt = 2; await render(page());
    expect(container.textContent).toContain("This draft was submitted elsewhere"); expect(container.querySelector('[aria-label="Preserved closed draft"]')!.textContent).toContain("latest local work");
    await settle(() => pending.resolve(dto(1, "sent elsewhere"))); await tick(2000); expect(saves()).toHaveLength(1);
    expect(container.querySelector('[aria-label="Assessment draft status"]')).toBeNull(); expect(container.textContent).toContain("Written response submitted for marking");
    expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(a("latest local work"));
  });

  it("uses confirmed newer absence only, never failed, undefined, cached, or in-flight query data", async () => {
    queryState = freshQuery(1); await render(); await change("retain on failure");
    server = null; queryState = freshQuery(1); await render(); expect(hook.draft).not.toBeNull();
    queryState = freshQuery(2, { isFetching: true }); await render(); expect(hook.draft).not.toBeNull();
    queryState = freshQuery(3, { isSuccess: false }); enabled = false; await render(); await tick(); expect(hook.answers).toEqual(a("retain on failure")); expect(saves()).toHaveLength(0);
    enabled = true; server = undefined; queryState = freshQuery(4); await render(); expect(hook.draft).not.toBeNull();
    server = null; queryState = freshQuery(5); await render(); expect(hook.draft).toBeNull(); expect(hook.closedDraft?.answers).toEqual(a("retain on failure"));
  });

  it("resolves replacement UUID conflict explicitly and rebases preserved local answers only after restoration", async () => {
    await render(page()); await change("my original answers"); mock.course = course(dto(0, "replacement answers", "replacement-uuid")); mock.updatedAt = 2; await render(page());
    expect(container.querySelector("textarea")!.value).toBe("my original answers"); await tick(1000); expect(saves()).toHaveLength(0);
    await click("Reload server draft"); expect(container.querySelector("textarea")!.value).toBe("replacement answers");
    expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(a("my original answers")); await tick(); expect(saves()).toHaveLength(0);
    await click("Restore local answers"); await tick(); expect(saves()).toHaveLength(1); expect(saves()[0].input).toMatchObject({ draftId: "replacement-uuid", expectedRevision: 0, answers: a("my original answers") });
  });

  it("adopts a clean replacement UUID even when its revision is lower and refuses stale old UUID snapshots", async () => {
    server = dto(5, "old"); queryState = freshQuery(1); await render(); server = dto(0, "new", "new-uuid"); queryState = freshQuery(2); await render();
    expect(hook.draft?.draftId).toBe("new-uuid"); expect(hook.answers).toEqual(a("new")); server = dto(6, "stale old"); queryState = freshQuery(3); await render(); expect(hook.draft?.draftId).toBe("new-uuid");
  });

  it("an untouched resumed assessment records knowledge_check on the actual thirty-second and hidden visibility payloads", async () => {
    await render(page()); await tick(30_000); const activity = () => mock.calls.filter(call => call.path === "academy.agent.recordActivity");
    expect(activity()).toHaveLength(1); expect(activity()[0].input).toEqual({ enrollmentId: 20, lessonId: 11, area: "knowledge_check" });
    const descriptor = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    try { await settle(() => document.dispatchEvent(new Event("visibilitychange"))); }
    finally { if (descriptor) Object.defineProperty(document, "hidden", descriptor); else Reflect.deleteProperty(document, "hidden"); }
    expect(activity()).toHaveLength(2); expect(activity()[1].input.area).toBe("knowledge_check"); expect(container.querySelector("textarea")).toBeTruthy();
  });

  it("updates the activity closure from lesson to knowledge_check when starting without touching an answer", async () => {
    mock.course = course(null); await render(page()); await tick(30_000); expect(mock.calls.filter(c => c.path === "academy.agent.recordActivity").at(-1)!.input.area).toBe("lesson");
    await click("Start written assessment"); await tick(30_000); expect(mock.calls.filter(c => c.path === "academy.agent.recordActivity").at(-1)!.input.area).toBe("knowledge_check");
  });

  it("retains obsolete written and choice answers visibly without sending until the explicit remove action", async () => {
    mock.course = course({ ...dto(2, "valid answer"), answers: [...a("valid answer"), { questionId: 99, responseText: "<script>retained old text</script>" }, { questionId: 98, selectedIndex: 1 }] }); await render(page());
    const notice = container.querySelector('[aria-label="Obsolete question recovery"]')!;
    expect(notice.textContent).toContain("<script>retained old text</script>"); expect(notice.textContent).toContain("Selected choice: 2"); expect(notice.querySelector("script")).toBeNull();
    expect(button("Submit outstanding answers for marking").disabled).toBe(true); expect(button("Save & exit").disabled).toBe(true);
    await change("updated valid answer", container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Answer for question 1"]')!); await tick(2000); expect(saves()).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(localKey())!).answers.some((answer: { questionId: number }) => answer.questionId === 99)).toBe(true);
    await click(removeObsolete); expect(container.querySelector('[aria-label="Obsolete question recovery"]')).toBeNull(); await tick();
    expect(saves()).toHaveLength(1); expect(saves()[0].input).toMatchObject({ expectedRevision: 2, answers: a("updated valid answer") });
  });

  it("never displays retained obsolete answers to a switched owner or preview viewer", async () => {
    mock.course = course({ ...dto(), answers: [{ questionId: 99, responseText: "owner-only obsolete" }] }); mock.course.enrollment.agentId = 9; await render(page());
    expect(container.textContent).toContain("owner-only obsolete"); mock.user = { id: 10 }; await render(page()); expect(container.textContent).not.toContain("owner-only obsolete");
    mock.agentView = true; await render(<AcademyCourse previewCourseId="7" />); expect(container.textContent).not.toContain("owner-only obsolete"); expect(saves()).toHaveLength(0);
  });

  it("ignores late access rejection of an old draft after fresh release and adoption of a new UUID", async () => {
    const pending = deferred(); mock.handlers[savePath] = () => pending.promise; await render(page()); await change("old pending"); await tick();
    mock.course = course(null); mock.updatedAt = 2; await render(page()); mock.handlers[startPath] = () => dto(0, "new work", "after-release"); await click("Start written assessment");
    await settle(() => pending.reject(Object.assign(new Error("Old draft is no longer active"), { data: { code: "FORBIDDEN" } })));
    expect(container.querySelector("main")).toBeTruthy(); expect(container.querySelector("textarea")!.value).toBe("new work"); expect(container.textContent).not.toContain("Course access unavailable");
    mock.handlers[savePath] = input => ({ ...dto(1, "", "after-release"), answers: input.answers }); await change("new revision"); await tick(); expect(saves().at(-1)!.input.draftId).toBe("after-release");
  });

  it("release preserves an unchosen local recovery envelope rather than replacing it with server answers", async () => {
    local("unsent recovery", 0); queryState = freshQuery(1); server = dto(4, "server copy"); await render(); expect(hook.status).toBe("recovery");
    server = null; queryState = freshQuery(2); await render(); expect(hook.closedDraft?.answers).toEqual(a("unsent recovery"));
    expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(a("unsent recovery")); expect(hook.draft).toBeNull(); await tick(); expect(saves()).toHaveLength(0);
  });

  it("marks released resit drafts as released even when earlier failed attempts remain in course history", async () => {
    const history = { id: 77, status: "failed", passed: false, feedbackAcknowledgedAt: new Date(), responses: [] };
    mock.course.modules[0].lessons[0].attempts = [history]; await render(page()); await change("resit retained");
    mock.course = course(null); mock.course.modules[0].lessons[0].attempts = [history]; mock.updatedAt = 2; await render(page());
    expect(container.querySelector('[aria-label="Preserved closed draft"]')!.textContent).toContain("released by the JLT team"); expect(otherLesson().disabled).toBe(false); await tick(); expect(saves()).toHaveLength(0);
  });
});

describe("obsolete questions with an unchosen local recovery copy", () => {
  const removeObsolete = "Keep current answers and remove obsolete questions from this draft";
  const freshQuery = (dataUpdatedAt: number, options: Partial<AcademyDraftQueryState> = {}): AcademyDraftQueryState => ({ dataUpdatedAt, isSuccess: true, isFetching: false, submittedLessonIds: [], ...options });
  function retainedLocal() {
    const answers = [...a("valid unsent work"), { questionId: 99, responseText: "obsolete retained work" }];
    localStorage.setItem(localKey(), JSON.stringify({ accountId: 9, enrollmentId: 20, draftId: "draft-one", baseRevision: 0, answers, savedAt: new Date().toISOString() }));
    return answers;
  }
  it("requires choosing the local copy before removal and preserves its valid answer across a reload", async () => {
    const retained = retainedLocal(); mock.course = course(dto(4, "saved server answer")); await render(page());
    expect(button(removeObsolete).disabled).toBe(true); await click(removeObsolete);
    expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(retained); expect(saves()).toHaveLength(0);
    await act(async () => root.unmount()); root = createRoot(container); await render(page());
    expect(container.textContent).toContain("A local copy is available to recover"); expect(button(removeObsolete).disabled).toBe(true);
    expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(retained);
    await click("Restore local answers"); expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Answer for question 1"]')!.value).toBe("valid unsent work");
    expect(button(removeObsolete).disabled).toBe(false); await click(removeObsolete); await tick();
    expect(saves()).toHaveLength(1); expect(saves()[0].input).toMatchObject({ expectedRevision: 4, answers: a("valid unsent work") });
    expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(a("valid unsent work"));
  });
  it("also blocks direct hook removal while recovery selection is outstanding", async () => {
    const retained = retainedLocal(); server = dto(4, "saved server answer"); queryState = freshQuery(1, { questionIdsByLesson: { 11: [31] } }); await render();
    expect(hook.status).toBe("recovery"); await settle(() => hook.removeObsoleteQuestions());
    expect(hook.recovery?.answers).toEqual(retained); expect(JSON.parse(localStorage.getItem(localKey())!).answers).toEqual(retained);
    expect(hook.answers).toEqual(a("saved server answer")); expect(hook.obsoleteAnswers).toHaveLength(1); await tick(); expect(saves()).toHaveLength(0);
  });
});
