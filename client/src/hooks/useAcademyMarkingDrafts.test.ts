// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  markingDraftBindings,
  useAcademyMarkingDrafts,
} from "./useAcademyMarkingDrafts";

type Draft = {
  feedback: string;
  score?: number | string;
  responses?: Record<number, { score: number | string; feedback: string }>;
  grades?: Record<number, { score: number | string; feedback: string }>;
};
type Options = Parameters<typeof useAcademyMarkingDrafts<Draft>>[0];
type Result = ReturnType<typeof useAcademyMarkingDrafts<Draft>>;
const binding = (id = 11, signature = `submission-${id}`) => ({
  attemptId: id,
  signature,
});
const defaults = (): Options => ({
  actorId: 7,
  enabled: true,
  kind: "written",
  format: "admin-written",
  bindings: [binding()],
});
const key = (actor = 7, kind = "written", id = 11) =>
  `academy-marking-draft:v1:${actor}:${encodeURIComponent(kind)}:${id}`;
const draft = (feedback = "Last character!"): Draft => ({
  feedback,
  responses: { 23: { score: -1, feedback: "" } },
});
function seed(
  data: unknown = draft(),
  opts: {
    actor?: number;
    kind?: string;
    id?: number;
    signature?: string;
    updatedAt?: number;
    v?: number;
  } = {}
) {
  const raw = JSON.stringify({
    v: opts.v ?? 1,
    signature: opts.signature ?? `submission-${opts.id ?? 11}`,
    updatedAt: opts.updatedAt ?? Date.now(),
    data,
  });
  localStorage.setItem(key(opts.actor, opts.kind, opts.id), raw);
  return raw;
}
function stored(actor = 7, kind = "written", id = 11) {
  const raw = localStorage.getItem(key(actor, kind, id));
  return raw === null ? null : JSON.parse(raw);
}
const storageRestores: Array<() => void> = [];
function failStorage(method: "getItem" | "setItem" | "removeItem") {
  // happy-dom binds Storage methods on each instance; prototype spies miss them.
  const storage = window.localStorage;
  const original = storage[method];
  Object.defineProperty(storage, method, {
    configurable: true,
    writable: true,
    value: () => {
      throw new DOMException("Storage unavailable", "QuotaExceededError");
    },
  });
  const restore = () =>
    Object.defineProperty(storage, method, {
      configurable: true,
      writable: true,
      value: original,
    });
  storageRestores.push(restore);
  return { mockRestore: restore };
}
const mounted: Array<{ root: Root; host: HTMLDivElement; unmounted: boolean }> =
  [];
function mount(initial: Options = defaults(), strict = false) {
  let value!: Result;
  const host = document.createElement("div");
  document.body.append(host);
  const item = { root: createRoot(host), host, unmounted: false };
  mounted.push(item);
  function Probe({ options }: { options: Options }) {
    value = useAcademyMarkingDrafts<Draft>(options);
    return React.createElement("output", null, JSON.stringify(value.drafts));
  }
  function render(options: Options) {
    act(() =>
      item.root.render(
        strict
          ? React.createElement(
              React.StrictMode,
              null,
              React.createElement(Probe, { options })
            )
          : React.createElement(Probe, { options })
      )
    );
  }
  render(initial);
  return {
    get value() {
      return value;
    },
    render,
    unmount() {
      act(() => item.root.unmount());
      item.unmounted = true;
    },
  };
}
let fetchGuard: ReturnType<typeof vi.fn>;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  fetchGuard = vi.fn(() => {
    throw new Error("Unexpected network request");
  });
  vi.stubGlobal("fetch", fetchGuard);
});
afterEach(() => {
  for (const item of mounted.splice(0)) {
    if (!item.unmounted) act(() => item.root.unmount());
    item.host.remove();
  }
  for (const restore of storageRestores.splice(0).reverse()) restore();
  expect(fetchGuard).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("markingDraftBindings", () => {
  it("binds stable attempt/enrollment/lesson/sorted question IDs, excluding learner or guide content", () => {
    const row = {
      attempt: { id: 11, learnerName: "PRIVATE NAME" },
      enrollment: { id: 4 },
      lesson: { id: 5, privateGuide: "PRIVATE GUIDE" },
      responses: [
        { questionId: 9, answer: "PRIVATE ANSWER" },
        { questionId: 2, answer: "OTHER ANSWER" },
      ],
      providerKey: "PRIVATE KEY",
    };
    const bindings = markingDraftBindings([row, { attempt: { id: 3 } }]);
    expect(bindings).toEqual([
      { attemptId: 3, signature: "[3,null,null,[]]" },
      { attemptId: 11, signature: "[11,4,5,[2,9]]" },
    ]);
    expect(
      markingDraftBindings([
        { ...row, responses: [...row.responses].reverse() },
      ])[0]
    ).toEqual(bindings[1]);
    expect(JSON.stringify(bindings)).not.toContain("PRIVATE");
    expect(
      markingDraftBindings([{ ...row, enrollment: { id: 6 } }])[0]
    ).not.toEqual(bindings[1]);
    expect(
      markingDraftBindings([{ ...row, lesson: { id: 6 } }])[0]
    ).not.toEqual(bindings[1]);
    expect(
      markingDraftBindings([{ ...row, responses: [{ questionId: 7 }] }])[0]
    ).not.toEqual(bindings[1]);
  });
});

describe("same-browser marking draft recovery", () => {
  it("saves inside the setter before any effect, computes each updater once, and recovers the last edit after immediate unmount", () => {
    const hook = mount(defaults(), true);
    const first = vi.fn(() => ({ 11: draft("Last character") }));
    const second = vi.fn((current: Record<number, Draft>) => ({
      ...current,
      11: { ...current[11], feedback: current[11].feedback + "!" },
    }));
    act(() => {
      hook.value.setDrafts(first);
      expect(stored().data.feedback).toBe("Last character");
      hook.value.setDrafts(second);
      expect(stored().data.feedback).toBe("Last character!");
      hook.unmount();
    });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    const restored = mount();
    expect(restored.value.drafts).toEqual({ 11: draft() });
    expect(restored.value.status).toBe("Saved draft restored");
  });

  it("accepts incomplete numeric/string scores, empty feedback, responses, grades, and empty question maps", () => {
    const cases: Array<{ id: number; format: Options["format"]; data: Draft }> =
      [
        {
          id: 11,
          format: "admin-documents",
          data: { score: -1, feedback: "" },
        },
        {
          id: 12,
          format: "staff-written",
          data: { feedback: "", grades: { 5: { score: "", feedback: "" } } },
        },
        {
          id: 13,
          format: "admin-written",
          data: { feedback: "", responses: {} },
        },
      ];
    for (const { id, format, data } of cases) {
      const options = { ...defaults(), format, bindings: [binding(id)] };
      const hook = mount(options);
      act(() => hook.value.setDrafts({ [id]: data }));
      expect(stored(7, "written", id).data).toEqual(data);
      expect(hook.value.status).toBe("Draft autosaved in this browser");
      hook.unmount();
      expect(mount(options).value.drafts).toEqual({ [id]: data });
    }
  });

  it("isolates actor, kind and attempt, restores only current bindings, and preserves other entries", () => {
    seed(draft("actor seven"));
    seed(draft("actor eight"), { actor: 8 });
    seed(draft("document"), { kind: "document" });
    seed(draft("other attempt"), { id: 12 });
    const hook = mount();
    expect(hook.value.drafts).toEqual({ 11: draft("actor seven") });
    hook.render({ ...defaults(), actorId: 8 });
    expect(hook.value.drafts).toEqual({ 11: draft("actor eight") });
    hook.render({ ...defaults(), kind: "document" });
    expect(hook.value.drafts).toEqual({ 11: draft("document") });
    hook.render({ ...defaults(), bindings: [binding(12)] });
    expect(hook.value.drafts).toEqual({ 12: draft("other attempt") });
    expect(localStorage.length).toBe(4);
  });

  it("does not restore a changed signature and clears old RAM immediately when a binding changes", () => {
    const original = seed();
    const hook = mount();
    const staleSetter = hook.value.setDrafts;
    const staleClear = hook.value.clearDraft;
    hook.render({ ...defaults(), bindings: [binding(11, "new-submission")] });
    expect(hook.value.drafts).toEqual({});
    expect(localStorage.getItem(key())).toBe(original);
    act(() => {
      staleSetter({ 11: draft("stale") });
      staleClear(11);
    });
    expect(localStorage.getItem(key())).toBe(original);
    act(() => hook.value.setDrafts({ 11: draft("new marking") }));
    expect(stored().signature).toBe("new-submission");
    expect(stored().data.feedback).toBe("new marking");
  });

  it("keeps multiple attempts through reordered bindings and saves successive edits from the owned ref", () => {
    const options = { ...defaults(), bindings: [binding(11), binding(12)] };
    const hook = mount(options);
    act(() => {
      hook.value.setDrafts({ 11: draft("one") });
      hook.value.setDrafts(current => ({ ...current, 12: draft("two") }));
    });
    hook.render({ ...options, bindings: [...options.bindings].reverse() });
    expect(hook.value.drafts).toEqual({ 11: draft("one"), 12: draft("two") });
    hook.unmount();
    expect(mount(options).value.drafts).toEqual({
      11: draft("one"),
      12: draft("two"),
    });
  });

  it("clears only the current attempt and only when explicitly called after success", () => {
    const options = { ...defaults(), bindings: [binding(11), binding(12)] };
    const foreign = seed(draft("foreign"), { actor: 8 });
    const hook = mount(options);
    act(() => hook.value.setDrafts({ 11: draft("one"), 12: draft("two") }));
    const other = localStorage.getItem(key(7, "written", 12));
    act(() => hook.value.clearDraft(11));
    expect(hook.value.drafts).toEqual({ 12: draft("two") });
    expect(stored()).toBeNull();
    expect(localStorage.getItem(key(7, "written", 12))).toBe(other);
    expect(localStorage.getItem(key(8))).toBe(foreign);
    act(() => hook.value.clearDraft(999));
    expect(localStorage.length).toBe(2);
  });

  it("does not delete recovery storage when a setter drops an attempt from RAM", () => {
    const hook = mount();
    act(() => hook.value.setDrafts({ 11: draft() }));
    const raw = localStorage.getItem(key());
    act(() => hook.value.setDrafts({}));
    expect(hook.value.drafts).toEqual({});
    expect(localStorage.getItem(key())).toBe(raw);
  });

  it("clears RAM on disable and actor changes, ignoring old setters and late clear callbacks", () => {
    const original = seed();
    const hook = mount();
    const old = hook.value;
    hook.render({ ...defaults(), enabled: false });
    expect(hook.value.drafts).toEqual({});
    act(() => {
      old.setDrafts({ 11: draft("late") });
      old.clearDraft(11);
      hook.value.setDrafts({ 11: draft("disabled") });
      hook.value.clearDraft(11);
    });
    expect(localStorage.getItem(key())).toBe(original);
    hook.render(defaults());
    const seven = hook.value;
    hook.render({ ...defaults(), actorId: 8 });
    expect(hook.value.drafts).toEqual({});
    act(() => {
      seven.setDrafts({ 11: draft("late actor") });
      seven.clearDraft(11);
    });
    expect(localStorage.getItem(key())).toBe(original);
    expect(stored(8)).toBeNull();
    act(() => hook.value.setDrafts({ 11: draft("eight") }));
    expect(stored(8).data.feedback).toBe("eight");
  });

  it.each([null, 0, -1, 1.5, NaN])(
    "does not restore or save for invalid actor %s",
    actorId => {
      const original = seed();
      const hook = mount({ ...defaults(), actorId });
      expect(hook.value.drafts).toEqual({});
      act(() => hook.value.setDrafts({ 11: draft("not owned") }));
      expect(localStorage.getItem(key())).toBe(original);
      expect(localStorage.length).toBe(1);
    }
  );

  it("ignores callbacks after unmount and ignores attempts not bound to the current queue", () => {
    const hook = mount();
    act(() => hook.value.setDrafts({ 11: draft(), 99: draft("unknown") }));
    expect(hook.value.drafts).toEqual({ 11: draft() });
    expect(stored(7, "written", 99)).toBeNull();
    const old = hook.value;
    const raw = localStorage.getItem(key());
    hook.unmount();
    act(() => {
      old.setDrafts({ 11: draft("late") });
      old.clearDraft(11);
    });
    expect(localStorage.getItem(key())).toBe(raw);
  });
});

describe("storage safety", () => {
  it.each([
    "{malformed",
    JSON.stringify({
      v: 2,
      signature: "submission-11",
      updatedAt: Date.now(),
      data: draft(),
    }),
    JSON.stringify({
      v: 1,
      signature: "submission-11",
      updatedAt: "today",
      data: draft(),
    }),
    JSON.stringify({
      v: 1,
      signature: "submission-11",
      updatedAt: Date.now(),
      data: { feedback: "", learnerAnswers: "PRIVATE" },
    }),
    JSON.stringify({
      v: 1,
      signature: "submission-11",
      updatedAt: Date.now(),
      data: draft(),
      providerKey: "PRIVATE",
    }),
  ])(
    "rejects malformed, incompatible, or private-field envelopes without throwing",
    raw => {
      localStorage.setItem(key(), raw);
      const hook = mount();
      expect(hook.value.drafts).toEqual({});
      expect(hook.value.status).toContain("Autosave unavailable");
      expect(localStorage.getItem(key())).toBe(raw);
    }
  );

  it.each([
    {},
    { feedback: "" },
    { feedback: "", responses: { 23: {} } },
    { feedback: "", responses: { 23: { feedback: "" } } },
    { feedback: "", grades: { 23: { score: "" } } },
    { 23: { score: 2, feedback: "" } },
    { feedback: "", responses: {}, grades: {} },
    { feedback: "", score: "", extra: "" },
    { feedback: "", responses: { 0: { score: 2, feedback: "" } } },
    { feedback: "", grades: { "01": { score: 2, feedback: "" } } },
  ])(
    "never restores malformed marking data even inside an otherwise valid envelope",
    data => {
      const raw = seed(data);
      const hook = mount();
      expect(hook.value.drafts).toEqual({});
      expect(hook.value.status).toContain("Autosave unavailable");
      expect(localStorage.getItem(key())).toBe(raw);
    }
  );

  it("rejects an unreasonable future timestamp rather than keeping a draft indefinitely", () => {
    const raw = seed(draft(), { updatedAt: Date.now() + 24 * 60 * 60 * 1000 });
    const hook = mount();
    expect(hook.value.drafts).toEqual({});
    expect(hook.value.status).toContain("Autosave unavailable");
    expect(localStorage.getItem(key())).toBe(raw);
  });

  it("ignores and removes only its expired entry, never evicting other drafts", () => {
    seed(draft("expired"), { updatedAt: Date.now() - 7 * 24 * 60 * 60 * 1000 });
    const other = seed(draft("foreign expired"), { actor: 8, updatedAt: 0 });
    const fresh = seed(draft("still fresh"), {
      id: 12,
      updatedAt: Date.now() - 6 * 24 * 60 * 60 * 1000,
    });
    const hook = mount();
    expect(hook.value.drafts).toEqual({});
    expect(stored()).toBeNull();
    expect(localStorage.getItem(key(8))).toBe(other);
    expect(localStorage.getItem(key(7, "written", 12))).toBe(fresh);
  });

  it.each([
    { feedback: "", rawLearnerAnswers: "PRIVATE" },
    { feedback: "", privateGuide: "PRIVATE" },
    { feedback: "", providerKey: "PRIVATE" },
    { feedback: "", learnerName: "PRIVATE" },
    {
      feedback: "",
      responses: { 23: { score: 2, feedback: "", answer: "PRIVATE" } },
    },
    { feedback: "", grades: { name: { score: 2, feedback: "" } } },
    { feedback: "", score: Infinity },
  ])(
    "never persists unexpected data fields and retains the edit in RAM",
    data => {
      const hook = mount();
      act(() => hook.value.setDrafts({ 11: data as Draft }));
      expect(hook.value.drafts[11]).toEqual(data);
      expect(stored()).toBeNull();
      expect(hook.value.status).toContain("Autosave unavailable");
    }
  );

  it("rejects bodies above 2 MiB without truncating or evicting an existing nonexpired draft", () => {
    const original = seed();
    const hook = mount();
    const huge = draft("x".repeat(1024 * 1024));
    act(() => hook.value.setDrafts({ 11: huge }));
    expect(hook.value.drafts[11].feedback).toBe(huge.feedback);
    expect(localStorage.getItem(key())).toBe(original);
    expect(hook.value.status).toContain("Autosave unavailable");
  });

  it("retains memory and warns on quota failure, then saves the complete draft when storage works again", () => {
    const original = seed();
    const hook = mount();
    const failure = failStorage("setItem");
    act(() => hook.value.setDrafts({ 11: draft("new edit") }));
    expect(hook.value.drafts[11].feedback).toBe("new edit");
    expect(hook.value.status).toContain("Autosave unavailable");
    expect(localStorage.getItem(key())).toBe(original);
    failure.mockRestore();
    act(() =>
      hook.value.setDrafts(current => ({ ...current, 11: draft("new edit!") }))
    );
    expect(stored().data.feedback).toBe("new edit!");
    expect(hook.value.status).toBe("Draft autosaved in this browser");
  });

  it("handles read and delete failures without throwing or falsely claiming saved", () => {
    const failure = failStorage("getItem");
    const hook = mount();
    expect(hook.value.status).toContain("Autosave unavailable");
    act(() => hook.value.setDrafts({ 11: draft("memory") }));
    expect(hook.value.drafts[11].feedback).toBe("memory");
    failure.mockRestore();
    // An unknown initial baseline is not permission to overwrite recovery storage.
    act(() => hook.value.setDrafts({ 11: draft("memory!") }));
    expect(stored()).toBeNull();
    hook.unmount();
    const fresh = mount();
    act(() => fresh.value.setDrafts({ 11: draft() }));
    failStorage("removeItem");
    act(() => fresh.value.clearDraft(11));
    expect(fresh.value.drafts).toEqual({ 11: draft() });
    expect(fresh.value.status).toContain("Autosave unavailable");
    expect(stored().data).toEqual(draft());
  });

  it("does not overwrite or clear a newer same-user tab draft, keeping this tab's marking in memory", () => {
    seed(draft("initial"));
    const first = mount();
    const second = mount();
    act(() => second.value.setDrafts({ 11: draft("newer tab") }));
    const newer = localStorage.getItem(key());
    act(() => first.value.setDrafts({ 11: draft("first tab's unsaved edit") }));
    expect(first.value.drafts[11].feedback).toBe("first tab's unsaved edit");
    expect(first.value.status).toContain("Autosave unavailable");
    expect(first.value.status).toContain("another tab changed this draft");
    expect(localStorage.getItem(key())).toBe(newer);
    act(() => first.value.clearDraft(11));
    expect(localStorage.getItem(key())).toBe(newer);
    expect(first.value.drafts[11].feedback).toBe("first tab's unsaved edit");
    act(() => second.value.clearDraft(11));
    expect(stored()).toBeNull();
  });

  it("does not silently overwrite an entry created by another tab after this tab saw absence", () => {
    const hook = mount();
    const foreign = seed(draft("other tab"));
    act(() => hook.value.setDrafts({ 11: draft("local") }));
    expect(localStorage.getItem(key())).toBe(foreign);
    expect(hook.value.drafts[11].feedback).toBe("local");
    expect(hook.value.status).toContain("Autosave unavailable");
  });
});

const formatCases: Array<{
  format: Options["format"];
  data: Draft;
  wrongShape: Draft;
  wrongScore: Draft;
}> = [
  {
    format: "admin-written",
    data: { feedback: "Draft", responses: { 23: { score: 80, feedback: "" } } },
    wrongShape: { feedback: "Draft", score: 80 },
    wrongScore: {
      feedback: "Draft",
      responses: { 23: { score: "80", feedback: "" } },
    },
  },
  {
    format: "admin-documents",
    data: { feedback: "Draft", score: 80 },
    wrongShape: {
      feedback: "Draft",
      responses: { 23: { score: 80, feedback: "" } },
    },
    wrongScore: { feedback: "Draft", score: "80" },
  },
  {
    format: "staff-written",
    data: {
      feedback: "Draft",
      grades: { 23: { score: "85.0", feedback: "" } },
    },
    wrongShape: { feedback: "Draft", score: "85.0" },
    wrongScore: {
      feedback: "Draft",
      grades: { 23: { score: 85, feedback: "" } },
    },
  },
  {
    format: "staff-documents",
    data: { feedback: "Draft", score: "85.0" },
    wrongShape: {
      feedback: "Draft",
      grades: { 23: { score: "85.0", feedback: "" } },
    },
    wrongScore: { feedback: "Draft", score: 85 },
  },
];

describe.each(formatCases)(
  "format-specific validation: $format",
  ({ format, data, wrongShape, wrongScore }) => {
    const options = () => ({ ...defaults(), kind: format, format });

    it("saves and restores only the matching shape without normalizing scores", () => {
      const hook = mount(options());
      act(() => hook.value.setDrafts({ 11: data }));
      expect(stored(7, format).data).toEqual(data);
      hook.unmount();
      expect(mount(options()).value.drafts).toEqual({ 11: data });
    });

    it.each([
      ["wrong union shape", wrongShape],
      ["wrong score type", wrongScore],
    ])(
      "rejects %s during restore even with the correct key and signature",
      (_reason, invalid) => {
        const raw = seed(invalid, { kind: format });
        const hook = mount(options());
        expect(hook.value.drafts).toEqual({});
        expect(hook.value.status).toContain("Autosave unavailable");
        expect(localStorage.getItem(key(7, format))).toBe(raw);
      }
    );

    it.each([
      ["wrong union shape", wrongShape],
      ["wrong score type", wrongScore],
    ])(
      "rejects %s during save without dropping the edit or previous stored draft",
      (_reason, invalid) => {
        const raw = seed(data, { kind: format });
        const hook = mount(options());
        act(() => hook.value.setDrafts({ 11: invalid as Draft }));
        expect(hook.value.drafts).toEqual({ 11: invalid });
        expect(hook.value.status).toContain("Autosave unavailable");
        expect(localStorage.getItem(key(7, format))).toBe(raw);
      }
    );

    it("rejects private fields during restore and save", () => {
      const invalid = { ...data, providerKey: "PRIVATE" };
      const raw = seed(invalid, { kind: format });
      const hook = mount(options());
      expect(hook.value.drafts).toEqual({});
      act(() => hook.value.setDrafts({ 11: invalid }));
      expect(hook.value.drafts).toEqual({ 11: invalid });
      expect(localStorage.getItem(key(7, format))).toBe(raw);
      expect(hook.value.status).toContain("Autosave unavailable");
    });
  }
);

describe("format boundaries", () => {
  it.each<{ format: Options["format"]; data: Draft }>([
    {
      format: "admin-written" as const,
      data: { feedback: "", responses: { 23: { score: -1, feedback: "" } } },
    },
    { format: "staff-written" as const, data: { feedback: "", grades: {} } },
    {
      format: "staff-written" as const,
      data: { feedback: "", grades: { 23: { score: "", feedback: "" } } },
    },
    { format: "staff-documents" as const, data: { feedback: "", score: "" } },
  ])(
    "preserves incomplete $format marking and partial/empty question maps",
    ({ format, data }) => {
      const options = { ...defaults(), format };
      const hook = mount(options);
      act(() => hook.value.setDrafts({ 11: data }));
      expect(stored().data).toEqual(data);
      hook.unmount();
      expect(mount(options).value.drafts).toEqual({ 11: data });
    }
  );

  it.each(["admin-written", "staff-written"] as const)(
    "requires exact grade fields for %s",
    format => {
      const map = format === "admin-written" ? "responses" : "grades";
      const invalid = {
        feedback: "",
        [map]: {
          23: {
            score: format === "admin-written" ? 80 : "80",
            feedback: "",
            answer: "PRIVATE",
          },
        },
      };
      const raw = seed(invalid);
      const hook = mount({ ...defaults(), format });
      expect(hook.value.drafts).toEqual({});
      act(() => hook.value.setDrafts({ 11: invalid }));
      expect(localStorage.getItem(key())).toBe(raw);
      expect(hook.value.status).toContain("Autosave unavailable");
    }
  );

  it.each([NaN, Infinity, -Infinity])(
    "rejects nonfinite admin document score %s",
    score => {
      const options = { ...defaults(), format: "admin-documents" as const };
      const data = { feedback: "", score };
      const raw = seed(data);
      const hook = mount(options);
      expect(hook.value.drafts).toEqual({});
      act(() => hook.value.setDrafts({ 11: data }));
      expect(localStorage.getItem(key())).toBe(raw);
      expect(hook.value.status).toContain("Autosave unavailable");
    }
  );

  it("includes format in runtime identity even when actor, namespace and binding stay unchanged", () => {
    const raw = seed();
    const hook = mount();
    const old = hook.value;
    hook.render({ ...defaults(), format: "admin-documents" });
    expect(hook.value.drafts).toEqual({});
    expect(hook.value.status).toContain("Autosave unavailable");
    act(() => {
      old.setDrafts({ 11: draft("stale") });
      old.clearDraft(11);
    });
    expect(localStorage.getItem(key())).toBe(raw);
    act(() =>
      hook.value.setDrafts({ 11: { feedback: "document", score: -1 } })
    );
    expect(stored().data).toEqual({ feedback: "document", score: -1 });
  });
});

describe("successful submission snapshot cleanup", () => {
  it("captures A synchronously and retains B typed while A's final request is pending", () => {
    const hook = mount();
    const submitted = vi.fn((data: Draft) => data.feedback === "A");
    let cleanup!: () => void;
    act(() => {
      hook.value.setDrafts({ 11: draft("A") });
      cleanup = hook.value.captureDraft(11, submitted);
      expect(submitted).toHaveBeenCalledTimes(1);
      expect(submitted).toHaveBeenCalledWith(draft("A"));
      hook.value.setDrafts({ 11: draft("B") });
    });
    const raw = localStorage.getItem(key());
    act(() => cleanup());
    expect(hook.value.drafts).toEqual({ 11: draft("B") });
    expect(localStorage.getItem(key())).toBe(raw);
    expect(submitted).toHaveBeenCalledTimes(1);
  });

  it("clears only unchanged A, only on explicit success cleanup, and only once", () => {
    const options = { ...defaults(), bindings: [binding(11), binding(12)] };
    const hook = mount(options);
    act(() => hook.value.setDrafts({ 11: draft("A"), 12: draft("other") }));
    const cleanup = hook.value.captureDraft(11, data => data.feedback === "A");
    const other = localStorage.getItem(key(7, "written", 12));
    expect(hook.value.drafts[11]).toEqual(draft("A"));
    expect(stored().data).toEqual(draft("A"));
    act(() => {
      cleanup();
      cleanup();
    });
    expect(hook.value.drafts).toEqual({ 12: draft("other") });
    expect(stored()).toBeNull();
    expect(localStorage.getItem(key(7, "written", 12))).toBe(other);
  });

  it("returns a permanent noop when the draft does not match the original mutation payload", () => {
    const hook = mount();
    act(() => hook.value.setDrafts({ 11: draft("B before onMutate") }));
    const cleanup = hook.value.captureDraft(11, data => data.feedback === "A");
    act(() => hook.value.setDrafts({ 11: draft("A") }));
    const raw = localStorage.getItem(key());
    act(() => cleanup());
    expect(hook.value.drafts).toEqual({ 11: draft("A") });
    expect(localStorage.getItem(key())).toBe(raw);
  });

  it("lets the predicate compare normalized submission scores without changing the typed staff value", () => {
    const hook = mount({ ...defaults(), format: "staff-documents" });
    const data = { feedback: "A", score: "85.0" };
    act(() => hook.value.setDrafts({ 11: data }));
    const predicate = vi.fn(
      (current: Draft) =>
        Number(current.score) === 85 && current.feedback === "A"
    );
    const cleanup = hook.value.captureDraft(11, predicate);
    expect(predicate).toHaveBeenCalledTimes(1);
    expect(predicate).toHaveBeenCalledWith(data);
    expect(hook.value.drafts[11].score).toBe("85.0");
    expect(stored().data.score).toBe("85.0");
    act(() => cleanup());
    expect(stored()).toBeNull();
  });

  it("retains a later typed value with the same normalized submission score", () => {
    const hook = mount({ ...defaults(), format: "staff-documents" });
    act(() => hook.value.setDrafts({ 11: { feedback: "A", score: "85.0" } }));
    const cleanup = hook.value.captureDraft(
      11,
      current => Number(current.score) === 85
    );
    act(() => hook.value.setDrafts({ 11: { feedback: "A", score: "85" } }));
    const raw = localStorage.getItem(key());
    act(() => cleanup());
    expect(hook.value.drafts[11].score).toBe("85");
    expect(localStorage.getItem(key())).toBe(raw);
  });

  it.each([
    {
      change: "binding",
      options: { ...defaults(), bindings: [binding(11, "replacement")] },
    },
    {
      change: "disabled then enabled",
      options: { ...defaults(), enabled: false },
    },
    { change: "actor A to B to A", options: { ...defaults(), actorId: 8 } },
    { change: "namespace", options: { ...defaults(), kind: "document" } },
    {
      change: "format",
      options: { ...defaults(), format: "admin-documents" as const },
    },
  ])(
    "keeps old cleanup and capture callbacks inert after $change even when the original identity returns",
    ({ options }) => {
      seed(draft("A"));
      const hook = mount();
      const oldCapture = hook.value.captureDraft;
      const cleanup = oldCapture(11, () => true);
      hook.render(options);
      hook.render(defaults());
      const raw = localStorage.getItem(key());
      const predicate = vi.fn(() => true);
      act(() => {
        cleanup();
        oldCapture(11, predicate)();
      });
      expect(predicate).not.toHaveBeenCalled();
      expect(hook.value.drafts).toEqual({ 11: draft("A") });
      expect(localStorage.getItem(key())).toBe(raw);
    }
  );

  it("ignores missing, unbound and undefined drafts without calling the predicate", () => {
    const hook = mount();
    const predicate = vi.fn(() => true);
    const missing = hook.value.captureDraft(11, predicate);
    const unbound = hook.value.captureDraft(99, predicate);
    act(() => hook.value.setDrafts({ 11: undefined as unknown as Draft }));
    const undefinedDraft = hook.value.captureDraft(11, predicate);
    act(() => hook.value.setDrafts({ 11: draft("later") }));
    const raw = localStorage.getItem(key());
    act(() => {
      missing();
      unbound();
      undefinedDraft();
    });
    expect(predicate).not.toHaveBeenCalled();
    expect(hook.value.drafts).toEqual({ 11: draft("later") });
    expect(localStorage.getItem(key())).toBe(raw);
  });

  it("does not clear after unmount", () => {
    seed(draft("A"));
    const hook = mount();
    const capture = hook.value.captureDraft;
    const cleanup = capture(11, () => true);
    hook.unmount();
    const predicate = vi.fn(() => true);
    act(() => {
      cleanup();
      capture(11, predicate)();
    });
    expect(predicate).not.toHaveBeenCalled();
    expect(stored().data).toEqual(draft("A"));
  });

  it("retains the draft if the expected serialized envelope changed even when marking data is identical", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const hook = mount();
    act(() => hook.value.setDrafts({ 11: draft("A") }));
    const cleanup = hook.value.captureDraft(11, () => true);
    now.mockReturnValue(1001);
    act(() => hook.value.setDrafts({ 11: draft("A") }));
    const raw = localStorage.getItem(key());
    act(() => cleanup());
    expect(hook.value.drafts).toEqual({ 11: draft("A") });
    expect(localStorage.getItem(key())).toBe(raw);
  });

  it("conservatively retains equal data serialized with a different key order", () => {
    const hook = mount();
    act(() => hook.value.setDrafts({ 11: draft("A") }));
    const cleanup = hook.value.captureDraft(11, () => true);
    const current = hook.value.drafts[11];
    const feedback = current.feedback;
    delete (current as Partial<Draft>).feedback;
    current.feedback = feedback;
    const raw = localStorage.getItem(key());
    act(() => cleanup());
    expect(hook.value.drafts).toEqual({ 11: draft("A") });
    expect(localStorage.getItem(key())).toBe(raw);
  });

  it("delegates to storage CAS and warns without deleting another tab's newer draft", () => {
    seed(draft("A"));
    const hook = mount();
    const cleanup = hook.value.captureDraft(11, () => true);
    const foreign = seed(draft("other tab"));
    act(() => cleanup());
    expect(hook.value.drafts).toEqual({ 11: draft("A") });
    expect(localStorage.getItem(key())).toBe(foreign);
    expect(hook.value.status).toContain("another tab changed this draft");
  });

  it.each(["getItem", "removeItem"] as const)(
    "retains memory and warns when cleanup's %s fails",
    method => {
      seed(draft("A"));
      const hook = mount();
      const raw = localStorage.getItem(key());
      const cleanup = hook.value.captureDraft(11, () => true);
      const failure = failStorage(method);
      act(() => cleanup());
      expect(hook.value.drafts).toEqual({ 11: draft("A") });
      expect(hook.value.status).toContain("Autosave unavailable");
      failure.mockRestore();
      expect(localStorage.getItem(key())).toBe(raw);
    }
  );
});
