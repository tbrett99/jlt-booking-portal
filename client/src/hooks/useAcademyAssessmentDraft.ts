import { useCallback, useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { sameAcademyDraftAnswers, normalizeAcademyDraftAnswers, type AcademyAssessmentDraftAnswer as DraftAnswer, type AcademyAssessmentDraft } from "@shared/academy-assessment-drafts";

export type { AcademyAssessmentDraft } from "@shared/academy-assessment-drafts";
type LocalEnvelope = { accountId: number | string; enrollmentId: number; draftId: string; baseRevision: number; answers: DraftAnswer[]; savedAt: string };
type DraftStatus = "idle" | "saving" | "saved" | "error" | "conflict" | "recovery";
export type AcademyDraftQueryState = {
  dataUpdatedAt: number; isSuccess: boolean; isFetching: boolean; submissionInFlight?: boolean;
  submittedLessonIds?: readonly number[];
  submissionVersionsByLesson?: Readonly<Record<number, string>>;
  questionIdsByLesson?: Readonly<Record<number, readonly number[]>>;
};
type Runtime = {
  owner: string; accountId: number | string | undefined; enrollmentId: number; writable: boolean;
  mounted: boolean; generation: number; ready: boolean; draft: AcademyAssessmentDraft | null;
  foreignDraftId?: string; submittedLessonId: number | null; freshest: AcademyAssessmentDraft | null; answers: DraftAnswer[]; recovery: LocalEnvelope | null;
  draftQueryAt: number; submittedQueryAt: number; frozenQueryAt: number; questionIds?: readonly number[];
  submittedVersion?: string; frozenVersion?: string; draftSubmissionVersion?: string;
  closedDraft: LocalEnvelope | null; closure: "released" | "submitted" | null;
  status: DraftStatus; error: string | null; storageWarning: string | null;
  blocked: boolean; frozen: boolean; finalized: Set<string>; timer: number | null;
  promise: Promise<AcademyAssessmentDraft | null> | null;
};
const sameAnswers = sameAcademyDraftAnswers;
const copy = (answers: DraftAnswer[]) => answers.map(answer => ({ ...answer }));
function key(r: Runtime, id = r.draft?.draftId) { return `academy-assessment-draft:${r.accountId}:${r.enrollmentId}:${id}`; }
function dirty(r: Runtime) { return !!r.draft && !sameAnswers(r.answers, r.draft.answers); }
function stopTimer(r: Runtime) { if (r.timer !== null) window.clearTimeout(r.timer); r.timer = null; }
const storageMessage = "Local backup is unavailable in this browser. Unsaved answers may be lost if you close or reload this page.";
function obsolete(r: Runtime) {
  return r.questionIds === undefined ? [] : [...r.answers, ...(r.recovery?.answers ?? [])]
    .filter((answer, index, all) => !r.questionIds!.includes(answer.questionId) && all.findIndex(item => item.questionId === answer.questionId) === index);
}

/** Mutable ownership and confirmed revisions are updated before any React commit.
 * A single drain owns all saves; edits only replace the live snapshot, never enqueue requests. */
export function useAcademyAssessmentDraft(enrollmentId: number, serverDraft: AcademyAssessmentDraft | null | undefined, enabled = true, writable = true, onAccessError?: (error: { message: string; data?: { code?: string } }) => unknown, query?: AcademyDraftQueryState) {
  const { user } = useAuth();
  const accountId = user?.id;
  const owner = `${accountId ?? "anonymous"}:${enrollmentId}:${writable}`;
  const ref = useRef<Runtime | null>(null);
  const [renderVersion, redraw] = useState(0);
  const queryRef = useRef(query);
  queryRef.current = query;
  if (!ref.current || ref.current.owner !== owner) {
    const foreignDraftId = ref.current?.draft?.draftId;
    if (ref.current) { stopTimer(ref.current); ref.current.mounted = false; ref.current.generation++; }
    ref.current = { owner, accountId, enrollmentId, writable, mounted: true, generation: 0, ready: false,
      foreignDraftId, submittedLessonId: null, draft: null, freshest: null, answers: [], recovery: null, status: "idle", error: null,
      draftQueryAt: 0, submittedQueryAt: 0, frozenQueryAt: 0, closedDraft: null, closure: null,
      storageWarning: null, blocked: false, frozen: false, finalized: new Set(), timer: null, promise: null };
  }
  const r = ref.current;
  r.ready = enabled && writable && accountId != null && Number.isInteger(enrollmentId) && enrollmentId > 0;
  // An untouched resumed draft still needs validation against its current question list.
  if (r.ready && serverDraft && serverDraft.draftId === r.draft?.draftId && query?.isSuccess && !query.isFetching) {
    r.questionIds = query.questionIdsByLesson?.[serverDraft.lessonId];
    if (obsolete(r).length) stopTimer(r);
  }
  const saveMutation = trpc.academy.agent.saveAssessmentDraft.useMutation();
  const accessError = useRef(onAccessError);
  accessError.current = onAccessError;
  const mutation = useRef(saveMutation.mutateAsync);
  mutation.current = saveMutation.mutateAsync;
  const owns = useCallback((generation = r.generation) => ref.current === r && r.mounted && r.generation === generation, [r]);
  const notify = useCallback(() => { if (owns()) redraw(value => value + 1); }, [owns]);
  const backup = useCallback(() => {
    if (!owns() || !r.writable || r.accountId == null || !r.draft) return;
    try {
      window.localStorage.setItem(key(r), JSON.stringify({ accountId: r.accountId, enrollmentId: r.enrollmentId,
        draftId: r.draft.draftId, baseRevision: r.draft.revision, answers: copy(r.answers), savedAt: new Date().toISOString() } satisfies LocalEnvelope));
      r.storageWarning = null;
    } catch { r.storageWarning = storageMessage; }
  }, [notify, owns, r]);
  const readBackup = useCallback(() => {
    if (!r.writable || r.accountId == null || !r.draft) return null;
    try {
      const raw = window.localStorage.getItem(key(r));
      if (!raw) return null;
      const value = JSON.parse(raw) as LocalEnvelope;
      if (value.accountId !== r.accountId || value.enrollmentId !== enrollmentId || value.draftId !== r.draft.draftId
        || !Number.isInteger(value.baseRevision) || value.baseRevision < 0) return null;
      return { ...value, answers: normalizeAcademyDraftAnswers(value.answers) };
    } catch { r.storageWarning = storageMessage; return null; }
  }, [r, enrollmentId]);

  const drain = useCallback((): Promise<AcademyAssessmentDraft | null> => {
    if (r.promise) return r.promise;
    if (!owns() || !r.ready || !r.draft || r.blocked || obsolete(r).length) return Promise.resolve(null);
    const generation = r.generation;
    const work = Promise.resolve().then(async () => {
      while (owns(generation) && r.ready && r.draft && !r.blocked && !obsolete(r).length) {
        if (!dirty(r)) { r.status = "saved"; notify(); return r.draft; }
        const base = r.draft;
        const snapshot = copy(r.answers);
        r.status = "saving"; r.error = null; notify();
        try {
          const result = await mutation.current({ enrollmentId: r.enrollmentId, lessonId: base.lessonId,
            draftId: base.draftId, expectedRevision: base.revision, answers: snapshot });
          if (!owns(generation) || r.finalized.has(base.draftId)) return null;
          const updated = result as AcademyAssessmentDraft;
          // A periodic fetch may have detected a newer server edit while this request was running.
          if (r.blocked || (r.freshest && r.freshest.revision > updated.revision)) return null;
          r.draft = updated;
          r.freshest = updated;
          if (sameAnswers(r.answers, snapshot)) r.answers = copy(updated.answers);
          backup();
          r.status = dirty(r) ? "saving" : "saved"; notify();
        } catch (caught) {
          if (!owns(generation) || r.finalized.has(base.draftId)) return null;
          const failure = caught as { message?: string; data?: { code?: string } };
          const message = failure.message ?? "Draft could not be saved";
          if (["FORBIDDEN", "UNAUTHORIZED"].includes(failure.data?.code ?? "")) accessError.current?.({ ...failure, message });
          r.blocked = true; r.error = message;
          r.status = failure.data?.code === "CONFLICT" || /revision|conflict|newer/i.test(message) ? "conflict" : "error";
          stopTimer(r); notify(); return null;
        }
      }
      return null;
    });
    r.promise = work;
    void work.finally(() => { if (r.promise === work) { r.promise = null; notify(); } });
    return work;
  }, [r, owns, notify, backup]);
  const schedule = useCallback(() => {
    stopTimer(r);
    if (!owns() || !r.ready || !r.draft || r.blocked || obsolete(r).length || !dirty(r)) return;
    r.timer = window.setTimeout(() => { r.timer = null; void drain(); }, 700);
  }, [r, owns, drain]);

  useEffect(() => {
    r.mounted = true;
    if (dirty(r)) schedule();
    return () => { r.mounted = false; r.generation++; stopTimer(r); };
  }, [r, schedule]);
  useEffect(() => { if (!r.ready) stopTimer(r); else if (dirty(r)) schedule(); }, [r, enabled, writable, schedule]);
  useEffect(() => {
    if (!owns() || !r.ready || serverDraft === undefined || (query && (!query.isSuccess || query.isFetching))) return;
    const updatedAt = query?.dataUpdatedAt ?? 0;
    if (r.submittedLessonId !== null && query && updatedAt > r.submittedQueryAt
      && query.submittedLessonIds?.includes(r.submittedLessonId) && !query.submissionInFlight
      && (!query.submissionVersionsByLesson || query.submissionVersionsByLesson[r.submittedLessonId] !== r.submittedVersion)) {
      r.submittedLessonId = null; notify();
    }
    if (serverDraft === null) {
      // Cached absence during Start/Submit is not a new server lifecycle decision.
      if (!r.draft || query?.submissionInFlight || (query && updatedAt <= r.draftQueryAt)) return;
      if (!r.recovery || dirty(r)) backup();
      r.closedDraft = !dirty(r) && r.recovery ? r.recovery : { accountId: r.accountId!, enrollmentId, draftId: r.draft.draftId,
        baseRevision: r.draft.revision, answers: copy(r.answers), savedAt: new Date().toISOString() };
      const submitted = query?.submittedLessonIds?.includes(r.draft.lessonId)
        && (!query.submissionVersionsByLesson || query.submissionVersionsByLesson[r.draft.lessonId] !== r.draftSubmissionVersion);
      r.closure = submitted ? "submitted" : "released";
      stopTimer(r); r.generation++; r.finalized.add(r.draft.draftId);
      r.draft = null; r.freshest = null; r.answers = []; r.recovery = null; r.promise = null; r.questionIds = undefined;
      r.blocked = false; r.status = "idle"; r.error = null; notify(); return;
    }
    if (serverDraft.draftId === r.foreignDraftId || r.finalized.has(serverDraft.draftId)) return;
    if (r.blocked && r.freshest === serverDraft) return;
    if (!r.draft) {
      r.draft = serverDraft; r.freshest = serverDraft; r.answers = copy(serverDraft.answers); r.status = "saved";
      r.draftQueryAt = updatedAt; r.questionIds = query?.questionIdsByLesson?.[serverDraft.lessonId]; r.submittedLessonId = null;
      r.draftSubmissionVersion = query?.submissionVersionsByLesson?.[serverDraft.lessonId];
      const local = readBackup();
      if (local && !sameAnswers(local.answers, serverDraft.answers)) { r.recovery = local; r.blocked = true; r.status = "recovery"; }
      notify(); return;
    }
    if (serverDraft.draftId !== r.draft.draftId || serverDraft.revision > r.draft.revision) {
      r.freshest = serverDraft;
      if (dirty(r) || r.recovery || r.promise) {
        if (!r.recovery || dirty(r)) backup(); r.blocked = true; r.status = "conflict";
        r.error = "A newer server draft is available. Your local answers have been kept. Choose which copy to use.";
        stopTimer(r);
      } else {
        if (serverDraft.draftId !== r.draft.draftId) {
          r.finalized.add(r.draft.draftId); r.draftSubmissionVersion = query?.submissionVersionsByLesson?.[serverDraft.lessonId];
        }
        r.draft = serverDraft; r.answers = copy(serverDraft.answers); r.status = "saved";
        r.draftQueryAt = updatedAt; r.questionIds = query?.questionIdsByLesson?.[serverDraft.lessonId];
      }
      notify();
    }
    // Equal/lower revisions are stale query snapshots, not permission to reset live answers.
  }, [serverDraft, query?.dataUpdatedAt, query?.isSuccess, query?.isFetching, query?.submissionInFlight, query?.submittedLessonIds, renderVersion, r, owns, readBackup, backup, notify, enrollmentId]);

  const setAnswers = useCallback((next: DraftAnswer[] | ((current: DraftAnswer[]) => DraftAnswer[])) => {
    if (!owns() || !r.writable || !r.draft || r.frozen || r.status === "recovery") return;
    const value = copy(typeof next === "function" ? next(copy(r.answers)) : next);
    r.answers = value;
    if (!r.blocked) r.status = r.promise ? "saving" : dirty(r) ? "idle" : "saved";
    backup(); schedule(); notify();
  }, [r, owns, backup, schedule, notify]);
  const flush = useCallback(async () => {
    stopTimer(r);
    if (!owns() || !r.ready || r.blocked || !r.draft || obsolete(r).length) return null;
    const saved = await drain();
    if (!owns() || !r.ready || r.blocked || !saved || obsolete(r).length) return null;
    return dirty(r) ? await drain() : r.draft;
  }, [r, owns, drain]);
  const retry = useCallback(() => {
    if (!owns() || r.status === "conflict" || r.status === "recovery") return Promise.resolve(null);
    r.blocked = false; r.error = null; return flush();
  }, [r, owns, flush]);
  const adopt = useCallback((next: AcademyAssessmentDraft) => {
    if (!owns() || !r.ready || (r.finalized.has(next.draftId) || next.draftId === r.foreignDraftId)) return false;
    stopTimer(r); r.generation++; r.promise = null;
    r.draft = next; r.freshest = next; r.answers = copy(next.answers); r.recovery = null;
    r.draftQueryAt = queryRef.current?.dataUpdatedAt ?? 0; r.questionIds = undefined; r.submittedLessonId = null;
    r.draftSubmissionVersion = queryRef.current?.submissionVersionsByLesson?.[next.lessonId];
    r.blocked = false; r.status = "saved"; r.error = null;
    const local = readBackup();
    if (local && !sameAnswers(local.answers, next.answers)) { r.recovery = local; r.blocked = true; r.status = "recovery"; }
    notify(); return true;
  }, [r, owns, readBackup, notify]);
  const reloadServer = useCallback((fresh?: AcademyAssessmentDraft | null) => {
    if (!owns() || !r.ready || !r.draft || r.promise) return false;
    const next = fresh ?? r.freshest;
    if (!next || (next.draftId === r.draft.draftId && (next.revision < r.draft.revision
      || (r.status === "conflict" && !fresh && next.revision <= r.draft.revision)))) return false;
    stopTimer(r);
    if (dirty(r)) { backup(); r.recovery = { accountId: r.accountId!, enrollmentId, draftId: r.draft.draftId,
      baseRevision: r.draft.revision, answers: copy(r.answers), savedAt: new Date().toISOString() }; }
    if (next.draftId !== r.draft.draftId) {
      r.finalized.add(r.draft.draftId); r.draftSubmissionVersion = queryRef.current?.submissionVersionsByLesson?.[next.lessonId];
    }
    r.generation++; r.promise = null; r.draft = next; r.freshest = next; r.answers = copy(next.answers);
    r.draftQueryAt = queryRef.current?.dataUpdatedAt ?? 0; r.questionIds = queryRef.current?.questionIdsByLesson?.[next.lessonId];
    r.error = null; r.blocked = !!r.recovery; r.status = r.recovery ? "recovery" : "saved"; notify(); return true;
  }, [r, enrollmentId, owns, backup, notify]);
  const applyRecovery = useCallback(() => {
    if (!owns() || !r.ready || !r.recovery || r.status !== "recovery" || !r.draft) return;
    const answers = copy(r.recovery.answers); r.recovery = null; r.blocked = false; r.error = null; r.status = "idle";
    setAnswers(answers);
  }, [r, owns, setAnswers]);
  const clearRecovery = useCallback(() => {
    if (!owns() || r.status !== "recovery") return;
    r.recovery = null; r.blocked = false; r.status = dirty(r) ? "idle" : "saved"; backup(); notify();
  }, [r, owns, backup, notify]);
  const removeObsoleteQuestions = useCallback(() => {
    if (!owns() || !r.ready || !r.draft || r.frozen || r.recovery || r.questionIds === undefined) return;
    r.answers = r.answers.filter(answer => r.questionIds!.includes(answer.questionId));
    if (r.status === "error") { r.blocked = false; r.error = null; }
    if (!r.blocked) r.status = dirty(r) ? "idle" : "saved";
    backup(); schedule(); notify();
  }, [r, owns, backup, schedule, notify]);
  const setFrozen = useCallback((value: boolean) => { if (owns()) {
    if (value && !r.frozen) {
      r.frozenQueryAt = queryRef.current?.dataUpdatedAt ?? 0;
      r.frozenVersion = r.draft ? queryRef.current?.submissionVersionsByLesson?.[r.draft.lessonId] : undefined;
    }
    r.frozen = value; notify();
  } }, [r, owns, notify]);
  const complete = useCallback(() => {
    if (!owns() || !r.draft) return;
    stopTimer(r); r.generation++; r.finalized.add(r.draft.draftId); r.submittedLessonId = r.draft.lessonId;
    r.submittedQueryAt = r.frozen ? r.frozenQueryAt : queryRef.current?.dataUpdatedAt ?? 0;
    r.submittedVersion = r.frozen ? r.frozenVersion : queryRef.current?.submissionVersionsByLesson?.[r.draft.lessonId];
    try { window.localStorage.removeItem(key(r)); } catch { r.storageWarning = storageMessage; }
    r.draft = null; r.freshest = null; r.answers = []; r.recovery = null; r.promise = null;
    r.questionIds = undefined;
    r.blocked = false; r.frozen = false; r.status = "idle"; r.error = null; notify();
  }, [r, owns, notify]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (ref.current === r && r.writable && (dirty(r) || r.recovery || r.promise)) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [r]);
  return { draft: r.draft, answers: r.answers, setAnswers, flush, retry, adopt, complete, setFrozen, frozen: r.frozen,
    status: r.status, error: r.error, recovery: r.recovery, storageWarning: r.storageWarning,
    closedDraft: r.closedDraft, closure: r.closure, obsoleteAnswers: obsolete(r), removeObsoleteQuestions,
    applyRecovery, clearRecovery, reloadServer, submittedLessonId: r.submittedLessonId, hasUnsaved: dirty(r) || !!r.recovery || !!r.promise };
}
