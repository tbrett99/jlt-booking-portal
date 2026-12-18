import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

type Binding = { attemptId: number; signature: string };
type Row = {
  attempt: { id: number };
  enrollment?: { id: number };
  lesson?: { id: number };
  responses?: Array<{ questionId: number }>;
};
type Format =
  | "admin-written"
  | "admin-documents"
  | "staff-written"
  | "staff-documents";
type Options = {
  actorId: number | null;
  enabled: boolean;
  kind: string;
  format: Format;
  bindings: Binding[];
};
type Envelope = { v: 1; signature: string; updatedAt: number; data: unknown };
type Runtime<T> = {
  identity: string;
  active: boolean;
  generation: number;
  bindingsKey: string;
  bindings: Map<number, string>;
  drafts: Record<number, T>;
  expected: Map<number, string | null>;
  warnings: Map<number, string>;
  status: string;
};

const NEUTRAL =
  "Marking drafts are saved in this browser; feedback is not released";
const SAVED = "Draft autosaved in this browser";
const RESTORED = "Saved draft restored";
const WARNING =
  "Autosave unavailable — keep this page open and copy your marking before leaving";
const CONFLICT =
  "Autosave unavailable — another tab changed this draft; keep this page open and copy your marking before leaving";
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const numericKey = (key: string) =>
  /^[1-9]\d*$/.test(key) && validId(Number(key));
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);
const score = (value: unknown, format: Format) =>
  format === "admin-written" || format === "admin-documents"
    ? typeof value === "number" && Number.isFinite(value)
    : typeof value === "string";

// Deliberately reject, rather than persist or silently strip, unexpected fields.
// Incomplete marking (including -1 scores and empty feedback) remains recoverable.
function grade(value: unknown, format: Format): boolean {
  return (
    record(value) &&
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, "feedback") &&
    Object.hasOwn(value, "score") &&
    typeof value.feedback === "string" &&
    score(value.score, format)
  );
}
function questionMap(value: unknown, format: Format): boolean {
  return (
    record(value) &&
    Object.entries(value).every(
      ([key, item]) => numericKey(key) && grade(item, format)
    )
  );
}
function markingData(value: unknown, format: Format): boolean {
  if (
    !record(value) ||
    Object.keys(value).length !== 2 ||
    !Object.hasOwn(value, "feedback") ||
    typeof value.feedback !== "string"
  )
    return false;
  switch (format) {
    case "admin-written":
      return (
        Object.hasOwn(value, "responses") &&
        questionMap(value.responses, format)
      );
    case "staff-written":
      return (
        Object.hasOwn(value, "grades") && questionMap(value.grades, format)
      );
    case "admin-documents":
    case "staff-documents":
      return Object.hasOwn(value, "score") && score(value.score, format);
    default:
      return false;
  }
}
function warningFor(error: unknown) {
  return error instanceof Error &&
    error.message === "Draft changed in another tab"
    ? CONFLICT
    : WARNING;
}
function warningStatus(warnings: Map<number, string>) {
  return Array.from(warnings.values()).includes(CONFLICT) ? CONFLICT : WARNING;
}
function storageKey(actorId: number, kind: string, attemptId: number) {
  return `academy-marking-draft:v1:${actorId}:${encodeURIComponent(kind)}:${attemptId}`;
}
function envelope(raw: string, format: Format): Envelope {
  // localStorage stores UTF-16: bound the entire serialized entry, without truncation.
  if (raw.length * 2 > MAX_BYTES) throw new Error("Draft too large");
  const value: unknown = JSON.parse(raw);
  if (
    !record(value) ||
    Object.keys(value).some(
      key => !["v", "signature", "updatedAt", "data"].includes(key)
    ) ||
    value.v !== 1 ||
    typeof value.signature !== "string" ||
    typeof value.updatedAt !== "number" ||
    !Number.isFinite(value.updatedAt) ||
    value.updatedAt < 0 ||
    value.updatedAt > Date.now() + 5 * 60 * 1000 ||
    !markingData(value.data, format)
  )
    throw new Error("Invalid marking draft");
  return value as Envelope;
}

/** Bind only immutable submission identifiers, never learner content or identities. */
export function markingDraftBindings(rows: Row[]): Binding[] {
  return rows
    .map(row => ({
      attemptId: row.attempt.id,
      signature: JSON.stringify([
        row.attempt.id,
        row.enrollment?.id ?? null,
        row.lesson?.id ?? null,
        Array.from(
          new Set((row.responses ?? []).map(response => response.questionId))
        ).sort((a, b) => a - b),
      ]),
    }))
    .sort((a, b) => a.attemptId - b.attemptId);
}

/** Same-browser recovery only; this hook never submits marks or releases feedback. */
export function useAcademyMarkingDrafts<T>({
  actorId,
  enabled,
  kind,
  format,
  bindings,
}: Options): {
  drafts: Record<number, T>;
  setDrafts: Dispatch<SetStateAction<Record<number, T>>>;
  status: string;
  clearDraft: (attemptId: number) => void;
  captureDraft: (
    attemptId: number,
    matchesSubmitted: (draft: T) => boolean
  ) => () => void;
} {
  const writable =
    enabled && actorId !== null && validId(actorId) && kind.length > 0;
  const identity = JSON.stringify([actorId, enabled, kind, format]);
  const current = useRef<Runtime<T> | null>(null);
  const [, redraw] = useState({});
  if (!current.current || current.current.identity !== identity) {
    if (current.current) current.current.active = false;
    current.current = {
      identity,
      active: true,
      generation: 0,
      bindingsKey: "",
      bindings: new Map(),
      drafts: {},
      expected: new Map(),
      warnings: new Map(),
      status: NEUTRAL,
    };
  }
  const r = current.current;
  const nextBindings = new Map(
    writable
      ? bindings
          .filter(
            binding =>
              validId(binding.attemptId) &&
              typeof binding.signature === "string"
          )
          .map(binding => [binding.attemptId, binding.signature] as const)
      : []
  );
  const bindingsKey = JSON.stringify(
    Array.from(nextBindings).sort(([a], [b]) => a - b)
  );
  if (r.bindingsKey !== bindingsKey) {
    r.generation++;
    r.bindingsKey = bindingsKey;
    const kept: Record<number, T> = {};
    let restored = false;
    for (const [id, signature] of Array.from(nextBindings)) {
      if (r.bindings.get(id) === signature && r.expected.has(id)) {
        if (Object.hasOwn(r.drafts, id)) kept[id] = r.drafts[id];
        continue;
      }
      r.expected.delete(id);
      r.warnings.delete(id);
      try {
        const key = storageKey(actorId!, kind, id);
        const raw = window.localStorage.getItem(key);
        r.expected.set(id, raw);
        if (raw !== null) {
          const value = envelope(raw, format);
          if (Date.now() - value.updatedAt >= MAX_AGE) {
            // Delete only the expired owned entry if it has not changed since reading.
            if (window.localStorage.getItem(key) === raw) {
              window.localStorage.removeItem(key);
              r.expected.set(id, null);
            } else r.warnings.set(id, CONFLICT);
          } else if (value.signature === signature) {
            kept[id] = value.data as T;
            restored = true;
          }
        }
      } catch {
        r.warnings.set(id, WARNING);
      }
    }
    for (const id of Array.from(r.expected.keys()))
      if (!nextBindings.has(id)) r.expected.delete(id);
    for (const id of Array.from(r.warnings.keys()))
      if (!nextBindings.has(id)) r.warnings.delete(id);
    r.bindings = nextBindings;
    r.drafts = kept;
    r.status = r.warnings.size
      ? warningStatus(r.warnings)
      : restored
        ? RESTORED
        : NEUTRAL;
  }
  const generation = r.generation;
  const owns = useCallback(
    () =>
      current.current === r &&
      r.active &&
      writable &&
      r.generation === generation,
    [r, writable, generation]
  );

  useEffect(() => {
    r.active = true;
    return () => {
      r.active = false;
    };
  }, [r]);

  const setDrafts: Dispatch<SetStateAction<Record<number, T>>> = useCallback(
    action => {
      if (!owns()) return;
      // Compute once against our owned snapshot, outside React's replayable state updater.
      const next = typeof action === "function" ? action(r.drafts) : action;
      r.drafts = Object.fromEntries(
        Object.entries(next).filter(
          ([id]) => numericKey(id) && r.bindings.has(Number(id))
        )
      );
      let saved = false;
      for (const [idString, data] of Object.entries(r.drafts)) {
        const id = Number(idString);
        try {
          if (!markingData(data, format))
            throw new Error("Unexpected marking fields");
          const raw = JSON.stringify({
            v: 1,
            signature: r.bindings.get(id)!,
            updatedAt: Date.now(),
            data,
          } satisfies Envelope);
          // Validate the serialized form too (e.g. a custom toJSON must not introduce fields).
          envelope(raw, format);
          const key = storageKey(actorId!, kind, id);
          if (
            !r.expected.has(id) ||
            window.localStorage.getItem(key) !== r.expected.get(id)
          ) {
            throw new Error("Draft changed in another tab");
          }
          window.localStorage.setItem(key, raw);
          r.expected.set(id, raw);
          r.warnings.delete(id);
          saved = true;
        } catch (error) {
          r.warnings.set(id, warningFor(error));
        }
      }
      r.status = r.warnings.size
        ? warningStatus(r.warnings)
        : saved
          ? SAVED
          : NEUTRAL;
      redraw({});
    },
    [r, owns, actorId, kind, format]
  );

  const clearDraft = useCallback(
    (attemptId: number) => {
      if (!owns() || !r.bindings.has(attemptId)) return;
      try {
        const key = storageKey(actorId!, kind, attemptId);
        if (
          !r.expected.has(attemptId) ||
          window.localStorage.getItem(key) !== r.expected.get(attemptId)
        ) {
          throw new Error("Draft changed in another tab");
        }
        window.localStorage.removeItem(key);
        r.expected.set(attemptId, null);
        const next = { ...r.drafts };
        delete next[attemptId];
        r.drafts = next;
        r.warnings.delete(attemptId);
        r.status = r.warnings.size ? warningStatus(r.warnings) : NEUTRAL;
      } catch (error) {
        // Keep this tab's copy rather than delete somebody else's newer recovery draft.
        r.warnings.set(attemptId, warningFor(error));
        r.status = warningStatus(r.warnings);
      }
      redraw({});
    },
    [r, owns, actorId, kind]
  );

  // Capture in onMutate; invoke only on success. Never clear edits made while pending.
  const captureDraft = useCallback(
    (
      attemptId: number,
      matchesSubmitted: (draft: T) => boolean
    ): (() => void) => {
      const noop = () => {};
      if (
        !owns() ||
        !r.bindings.has(attemptId) ||
        !Object.hasOwn(r.drafts, attemptId) ||
        r.drafts[attemptId] === undefined
      )
        return noop;
      const data = r.drafts[attemptId];
      if (!matchesSubmitted(data)) return noop;
      const signature = r.bindings.get(attemptId);
      const raw = r.expected.get(attemptId);
      let snapshot: string | undefined;
      try {
        snapshot = JSON.stringify(data);
      } catch {
        return noop;
      }
      if (snapshot === undefined) return noop;
      return () => {
        if (
          !owns() ||
          r.bindings.get(attemptId) !== signature ||
          !Object.hasOwn(r.drafts, attemptId) ||
          r.expected.get(attemptId) !== raw
        )
          return;
        try {
          if (JSON.stringify(r.drafts[attemptId]) !== snapshot) return;
        } catch {
          return;
        }
        clearDraft(attemptId);
      };
    },
    [r, owns, clearDraft]
  );

  return {
    drafts: r.drafts,
    setDrafts,
    status: r.status,
    clearDraft,
    captureDraft,
  };
}
