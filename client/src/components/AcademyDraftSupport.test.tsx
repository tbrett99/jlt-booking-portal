import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const model = vi.hoisted(() => ({
  data: null as any,
  calls: [] as any[],
  result: null as any,
  refetch: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/lib/trpc", async () => {
  const React = await import("react");
  return {
    trpc: {
      useUtils: () => ({
        academy: { admin: { learnerReview: { invalidate: model.invalidate } } },
      }),
      academy: {
        admin: {
          assessmentDraftForSupport: {
            useQuery: () => ({ data: model.data, refetch: model.refetch }),
          },
          releaseAssessmentDraft: {
            useMutation: (options: any) => {
              const [isPending, setPending] = React.useState(false),
                [error, setError] = React.useState<any>(null);
              return {
                isPending,
                error,
                mutate: (input: any) => {
                  model.calls.push(structuredClone(input));
                  setPending(true);
                  setError(null);
                  void Promise.resolve()
                    .then(() => model.result)
                    .then(async result => {
                      await options.onSuccess?.(result);
                    })
                    .catch(setError)
                    .finally(() => setPending(false));
                },
              };
            },
          },
        },
      },
    },
  };
});
import { AcademyDraftSupport } from "./AcademyDraftSupport";
let container: HTMLDivElement, root: Root;
const draft = (id = "draft-one") => ({
  draftId: id,
  lessonId: 11,
  status: "active",
  revision: 2,
  startedAt: new Date("2026-12-10T10:00:00Z"),
  savedAt: new Date("2026-12-10T11:00:00Z"),
});
async function render(enrollmentId = 20) {
  await act(async () =>
    root.render(<AcademyDraftSupport enrollmentId={enrollmentId} />)
  );
}
const releaseButton = () =>
  container.querySelector<HTMLButtonElement>("button")!;
async function reason(text = "Agreed staff support") {
  const input = container.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function confirm() {
  await act(async () =>
    container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()
  );
}
async function release() {
  await act(async () => releaseButton().click());
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  model.data = { ready: true, draft: draft() };
  model.calls = [];
  model.result = { success: true };
  model.refetch.mockResolvedValue({});
  model.invalidate.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("mounted staff assessment release control", () => {
  it("stays hidden without an active assessment", async () => {
    model.data = { ready: true, draft: null };
    await render();
    expect(container.textContent).toBe("");
    expect(model.calls).toEqual([]);
  });
  it("requires both an adequate reason and deliberate acknowledgement", async () => {
    await render();
    expect(releaseButton().disabled).toBe(true);
    await reason("  ");
    await confirm();
    expect(releaseButton().disabled).toBe(true);
    await reason("Staff support");
    expect(releaseButton().disabled).toBe(false);
    await confirm();
    expect(releaseButton().disabled).toBe(true);
    expect(model.calls).toEqual([]);
  });
  it("sends the selected enrollment and exact active draft identifier once", async () => {
    await render();
    await reason();
    await confirm();
    await release();
    expect(model.calls).toEqual([
      {
        enrollmentId: 20,
        draftId: "draft-one",
        reason: "Agreed staff support",
      },
    ]);
  });
  it("clears confirmation and refreshes only the learner review after success", async () => {
    await render();
    await reason();
    await confirm();
    await release();
    expect(
      container.querySelector<HTMLTextAreaElement>("textarea")!.value
    ).toBe("");
    expect(container.querySelector<HTMLInputElement>("input")!.checked).toBe(
      false
    );
    expect(model.refetch).toHaveBeenCalledOnce();
    expect(model.invalidate).toHaveBeenCalledWith({ enrollmentId: 20 });
    expect(releaseButton().disabled).toBe(true);
  });
  it("does not carry a release confirmation to another learner", async () => {
    await render();
    await reason();
    await confirm();
    await render(30);
    expect(
      container.querySelector<HTMLTextAreaElement>("textarea")!.value
    ).toBe("");
    expect(container.querySelector<HTMLInputElement>("input")!.checked).toBe(
      false
    );
    expect(releaseButton().disabled).toBe(true);
    expect(model.calls).toEqual([]);
  });
  it("does not carry a release confirmation to a replacement draft", async () => {
    await render();
    await reason();
    await confirm();
    model.data = { ready: true, draft: draft("replacement") };
    await render();
    expect(releaseButton().disabled).toBe(true);
    expect(
      container.querySelector<HTMLTextAreaElement>("textarea")!.value
    ).toBe("");
    expect(model.calls).toEqual([]);
  });
  it("locks controls while release confirmation is outstanding", async () => {
    let resolve!: (v: any) => void;
    model.result = new Promise(yes => {
      resolve = yes;
    });
    await render();
    await reason();
    await confirm();
    await release();
    expect(releaseButton().disabled).toBe(true);
    expect(
      container.querySelector<HTMLTextAreaElement>("textarea")!.disabled
    ).toBe(true);
    expect(container.querySelector<HTMLInputElement>("input")!.disabled).toBe(
      true
    );
    await release();
    expect(model.calls).toHaveLength(1);
    await act(async () => resolve({ success: true }));
  });
  it("preserves the reason on a failure and shows no arbitrary server error", async () => {
    model.result = Promise.reject(new Error("PRIVATE DATABASE ERROR"));
    model.result.catch(() => undefined);
    await render();
    await reason();
    await confirm();
    await release();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "The restriction was not released"
    );
    expect(container.textContent).not.toContain("PRIVATE DATABASE ERROR");
    expect(
      container.querySelector<HTMLTextAreaElement>("textarea")!.value
    ).toBe("Agreed staff support");
    expect(model.refetch).not.toHaveBeenCalled();
    expect(model.invalidate).not.toHaveBeenCalled();
  });
  it("states that release retains saved work without resetting grades or attempts", async () => {
    await render();
    expect(container.textContent).toContain("saved answers");
    expect(container.textContent).toContain(
      "does not change grades or reset assessment attempts"
    );
    expect(model.calls).toEqual([]);
  });
});
