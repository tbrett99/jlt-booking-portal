// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";

type Actor = {
  id: number;
  role: string;
  isActive?: boolean;
  readOnly?: boolean;
  mustChangePassword?: boolean;
  portalStatus?: string;
  supportImpersonation?: object;
  businessStaffOnly?: boolean;
  impersonatedBy?: number;
  isBot?: boolean;
};
type UnlockResult = {
  enrollmentId: number;
  unlocked: boolean;
  unlockedAt: Date;
};
const model = vi.hoisted(() => ({
  user: null as Actor | null,
  loading: false,
  error: null as Error | null,
  mutate:
    vi.fn<
      (input: { enrollmentId: number; reason: string }) => Promise<unknown>
    >(),
  options: vi.fn(),
  fetch:
    vi.fn<
      (input: { enrollmentId: number }, options: unknown) => Promise<unknown>
    >(),
  invalidate: vi.fn(),
  home: vi.fn(),
  course: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: model.user,
    loading: model.loading,
    error: model.error,
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      academy: {
        admin: {
          learnerReview: { fetch: model.fetch, invalidate: model.invalidate },
        },
        agent: {
          home: { invalidate: model.home },
          course: { invalidate: model.course },
        },
      },
    }),
    academy: {
      admin: {
        unlockTraining: {
          useMutation: (options: unknown) => {
            model.options(options);
            return { mutateAsync: model.mutate };
          },
        },
      },
    },
  },
}));
import { AcademyTrainingUnlock } from "./AcademyTrainingUnlock";

type Props = React.ComponentProps<typeof AcademyTrainingUnlock>;
const time = new Date("2026-12-29T12:00:00Z");
const human = (id = 7): Actor => ({
  id,
  role: "admin",
  isActive: true,
  readOnly: false,
  portalStatus: "active",
});
const result = (enrollmentId = 20): UnlockResult => ({
  enrollmentId,
  unlocked: true,
  unlockedAt: time,
});
const review = (
  unlocked: boolean,
  enrollmentId = 20,
  status = "in_progress"
) => ({
  enrollment: { id: enrollmentId, status },
  trainingUnlock: { unlocked, unlockedAt: unlocked ? time : null },
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
let container: HTMLDivElement;
let root: Root;
let mounted: boolean;
async function render(props: Partial<Props> = {}, locked = false) {
  await act(async () =>
    root.render(
      <PortalSessionContext.Provider value={{ locked, retainedUser: null }}>
        <AcademyTrainingUnlock
          enrollmentId={20}
          status="in_progress"
          trainingUnlock={{ unlocked: false, unlockedAt: null }}
          {...props}
        />
      </PortalSessionContext.Provider>
    )
  );
}
const button = (text: string) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    item => item.textContent === text
  )!;
async function click(text: string) {
  await act(async () => button(text).click());
}
async function reason(text = "  Agreed fictional learner support  ") {
  const input = container.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function prepare() {
  await render();
  await click("Unlock training");
  await reason();
}
async function unmount() {
  await act(async () => root.unmount());
  mounted = false;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  model.user = human();
  model.loading = false;
  model.error = null;
  model.mutate.mockResolvedValue(result());
  model.fetch.mockResolvedValue(review(true));
  model.invalidate.mockResolvedValue(undefined);
  model.home.mockResolvedValue(undefined);
  model.course.mockResolvedValue(undefined);
  document.cookie = "is_impersonating=; max-age=0; path=/";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mounted = true;
});
afterEach(async () => {
  if (mounted) await unmount();
  container.remove();
  vi.unstubAllGlobals();
  document.cookie = "is_impersonating=; max-age=0; path=/";
});

describe("mounted First Class training unlock", () => {
  it("starts compact, explains progress preservation and expands only on explicit action", async () => {
    await render();
    expect(container.textContent).toContain(
      "Unlock all weeks without changing lesson completion"
    );
    expect(container.querySelector("textarea")).toBeNull();
    expect(model.mutate).not.toHaveBeenCalled();
    expect(model.fetch).not.toHaveBeenCalled();
    await click("Unlock training");
    expect(container.querySelector("label")?.textContent).toBe(
      "Reason for unlocking training"
    );
    expect(container.textContent).toContain(
      "progress, grades and prerequisites unchanged"
    );
    expect(button("Unlock training").disabled).toBe(true);
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  });
  it("validates trimmed 3–2,000 character reasons and cancels without any mutation", async () => {
    await render();
    await click("Unlock training");
    for (const text of ["  ", " ab ", "a".repeat(2001)]) {
      await reason(text);
      expect(button("Unlock training").disabled).toBe(true);
    }
    await reason(" abc ");
    expect(button("Unlock training").disabled).toBe(false);
    await reason("a".repeat(2000));
    expect(button("Unlock training").disabled).toBe(false);
    expect(container.querySelector("textarea")?.maxLength).toBe(2000);
    await click("Cancel");
    await click("Unlock training");
    expect(container.querySelector("textarea")?.value).toBe("");
    expect(model.mutate).not.toHaveBeenCalled();
  });
  it("sends only exact enrolment and trimmed reason, disables retries, and refreshes the appropriate caches", async () => {
    await prepare();
    await click("Unlock training");
    expect(model.mutate).toHaveBeenCalledOnce();
    expect(model.mutate).toHaveBeenCalledWith({
      enrollmentId: 20,
      reason: "Agreed fictional learner support",
    });
    expect(model.options).toHaveBeenCalledWith({ retry: false, gcTime: 0 });
    expect(model.invalidate).toHaveBeenCalledOnce();
    expect(model.invalidate).toHaveBeenCalledWith({ enrollmentId: 20 });
    expect(model.home).toHaveBeenCalledOnce();
    expect(model.course).toHaveBeenCalledOnce();
    expect(model.course).toHaveBeenCalledWith({ enrollmentId: 20 });
    expect(model.fetch).toHaveBeenCalledWith(
      { enrollmentId: 20 },
      { staleTime: 0, retry: false }
    );
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Training unlocked"
    );
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
  });
  it("blocks synchronous double clicks and remains disabled through the fresh confirmation read", async () => {
    const save = deferred<UnlockResult>(),
      read = deferred<unknown>();
    model.mutate.mockReturnValue(save.promise);
    model.fetch.mockReturnValue(read.promise);
    await prepare();
    await act(async () => {
      const control = button("Unlock training");
      control.click();
      control.click();
    });
    expect(model.mutate).toHaveBeenCalledOnce();
    expect(button("Unlock training").disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    expect(container.querySelector("textarea")?.disabled).toBe(true);
    await act(async () => save.resolve(result()));
    expect(button("Unlock training").disabled).toBe(true);
    expect(container.textContent).not.toContain("Training unlocked");
    await act(async () => read.resolve(review(true)));
    expect(container.textContent).toContain("Training unlocked");
  });
  it("shows confirmed initial server unlock without reading or mutating", async () => {
    await render({
      trainingUnlock: { unlocked: true, unlockedAt: time.toISOString() },
    });
    expect(container.textContent).toBe("Training unlocked");
    expect(container.querySelector("button")).toBeNull();
    expect(model.mutate).not.toHaveBeenCalled();
    expect(model.fetch).not.toHaveBeenCalled();
  });
  it("does not invent success after an uncertain failure and requires explicit fresh read before retry", async () => {
    model.mutate.mockRejectedValue(new Error("PRIVATE DATABASE ERROR"));
    await prepare();
    await click("Unlock training");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Unlock could not be confirmed. Refresh this learner review before retrying"
    );
    expect(container.textContent).not.toContain("PRIVATE DATABASE ERROR");
    expect(container.textContent).not.toContain("Training unlocked");
    expect(button("Unlock training").disabled).toBe(true);
    expect(container.querySelector("textarea")?.value).toBe(
      "  Agreed fictional learner support  "
    );
    expect(model.fetch).not.toHaveBeenCalled();
    expect(model.invalidate).not.toHaveBeenCalled();
    await click("Unlock training");
    expect(model.mutate).toHaveBeenCalledOnce();
    model.fetch.mockResolvedValue(review(false));
    await click("Refresh learner review");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(button("Unlock training").disabled).toBe(false);
    expect(model.mutate).toHaveBeenCalledOnce();
    model.mutate.mockResolvedValue(result());
    model.fetch.mockResolvedValue(review(true));
    await click("Unlock training");
    expect(model.mutate).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Training unlocked");
  });
  it("refreshes uncertain saved state to unlocked without resubmitting", async () => {
    model.mutate.mockRejectedValue(new Error("connection lost"));
    await prepare();
    await click("Unlock training");
    await click("Refresh learner review");
    expect(container.textContent).toBe("Training unlocked");
    expect(model.mutate).toHaveBeenCalledOnce();
  });
  it("blocks duplicate refresh reads and resubmissions while explicit refresh is pending", async () => {
    model.mutate.mockRejectedValue(new Error("uncertain"));
    await prepare();
    await click("Unlock training");
    const read = deferred<unknown>();
    model.fetch.mockReturnValue(read.promise);
    await act(async () => {
      const control = button("Refresh learner review");
      control.click();
      control.click();
    });
    expect(model.fetch).toHaveBeenCalledOnce();
    expect(button("Refresh learner review").disabled).toBe(true);
    expect(button("Unlock training").disabled).toBe(true);
    expect(container.querySelector("textarea")?.disabled).toBe(true);
    await act(async () => read.resolve(review(false)));
    expect(button("Unlock training").disabled).toBe(false);
    expect(model.mutate).toHaveBeenCalledOnce();
  });
  it("fails closed for unavailable initial unlock state and permits only an explicit read", async () => {
    await render({
      trainingUnlock: {
        unlocked: undefined,
        unlockedAt: null,
      } as unknown as Props["trainingUnlock"],
    });
    expect(container.textContent).toContain(
      "Training unlock state is unavailable"
    );
    expect(button("Unlock training")).toBeUndefined();
    expect(model.mutate).not.toHaveBeenCalled();
    expect(model.fetch).not.toHaveBeenCalled();
    model.fetch.mockResolvedValue(review(false));
    await click("Refresh learner review");
    expect(button("Unlock training")).toBeDefined();
    expect(model.mutate).not.toHaveBeenCalled();
  });
  it.each([
    ["failed", () => Promise.reject(new Error("read unavailable"))],
    [
      "missing",
      () => Promise.resolve({ enrollment: { id: 20, status: "in_progress" } }),
    ],
    [
      "null",
      () =>
        Promise.resolve({
          enrollment: { id: 20, status: "in_progress" },
          trainingUnlock: null,
        }),
    ],
    [
      "missing flag",
      () =>
        Promise.resolve({
          enrollment: { id: 20, status: "in_progress" },
          trainingUnlock: { unlockedAt: null },
        }),
    ],
    ["wrong enrolment", () => Promise.resolve(review(true, 30))],
  ])(
    "retains the retry barrier for a %s explicit review read",
    async (_name, read) => {
      model.mutate.mockRejectedValue(new Error("uncertain"));
      await prepare();
      await click("Unlock training");
      model.fetch.mockImplementation(read);
      await click("Refresh learner review");
      expect(container.textContent).not.toContain("Training unlocked");
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Unlock could not be confirmed"
      );
      expect(button("Unlock training").disabled).toBe(true);
      expect(model.mutate).toHaveBeenCalledOnce();
    }
  );
  it.each([
    ["wrong mutation enrolment", () => Promise.resolve(result(30)), true],
    [
      "unconfirmed mutation result",
      () =>
        Promise.resolve({
          enrollmentId: 20,
          unlocked: false,
          unlockedAt: time,
        }),
      true,
    ],
    [
      "missing mutation flag",
      () => Promise.resolve({ enrollmentId: 20, unlockedAt: time }),
      true,
    ],
    ["locked fresh state", () => Promise.resolve(result()), false],
  ])("does not claim success for %s", async (_name, save, invalidResult) => {
    model.mutate.mockImplementation(save);
    model.fetch.mockResolvedValue(review(false));
    await prepare();
    await click("Unlock training");
    expect(container.textContent).not.toContain("Training unlocked");
    expect(button("Unlock training").disabled).toBe(true);
    expect(container.textContent).toContain("Unlock could not be confirmed");
    if (invalidResult) expect(model.invalidate).not.toHaveBeenCalled();
  });
  it("does not permit cached parent props to clear the uncertain retry barrier", async () => {
    model.mutate.mockRejectedValue(new Error("uncertain"));
    await prepare();
    await click("Unlock training");
    await render({ trainingUnlock: { unlocked: true, unlockedAt: time } });
    expect(button("Unlock training").disabled).toBe(true);
    expect(container.textContent).not.toContain("Training unlocked");
    await click("Refresh learner review");
    expect(container.textContent).toBe("Training unlocked");
  });
  it.each(["completed", "waived"])(
    "shows %s as read-only without unlock action",
    async status => {
      await render({ status });
      expect(container.textContent).toContain(
        "Training already complete · read-only"
      );
      expect(container.querySelector("button")).toBeNull();
      expect(model.mutate).not.toHaveBeenCalled();
      expect(model.fetch).not.toHaveBeenCalled();
    }
  );
  it("respects a terminal status returned by the fresh review without changing completion", async () => {
    model.mutate.mockRejectedValue(new Error("uncertain"));
    await prepare();
    await click("Unlock training");
    model.fetch.mockResolvedValue(review(false, 20, "completed"));
    await click("Refresh learner review");
    expect(container.textContent).toContain(
      "Training already complete · read-only"
    );
    expect(container.querySelector("button")).toBeNull();
    expect(model.mutate).toHaveBeenCalledOnce();
  });
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "hides invalid enrolment %s",
    async enrollmentId => {
      await render({ enrollmentId });
      expect(container.textContent).toBe("");
      expect(model.mutate).not.toHaveBeenCalled();
    }
  );
  it("hides unknown/nonexistent status without a request", async () => {
    await render({ status: "missing" });
    expect(container.textContent).toBe("");
    expect(model.fetch).not.toHaveBeenCalled();
  });
  it.each([
    ["agent", { role: "agent" }],
    ["instructor", { role: "instructor" }],
    ["staff", { role: "staff" }],
    ["read-only", { readOnly: true }],
    ["inactive", { isActive: false }],
    ["missing active flag", { isActive: undefined }],
    ["bot", { isBot: true }],
    ["cron identity", { id: -1 }],
    ["managed staff", { businessStaffOnly: true }],
    ["impersonation DTO", { supportImpersonation: {} }],
    ["impersonated actor", { impersonatedBy: 9 }],
    ["paused", { portalStatus: "paused" }],
    ["suspended", { portalStatus: "suspended" }],
    ["cancelled", { portalStatus: "cancelled" }],
    ["password change", { mustChangePassword: true }],
  ] satisfies [string, Partial<Actor>][])(
    "hides control for %s",
    async (_name, fields) => {
      model.user = { ...human(), ...fields };
      await render();
      expect(container.textContent).toBe("");
      expect(model.mutate).not.toHaveBeenCalled();
      expect(model.fetch).not.toHaveBeenCalled();
    }
  );
  it.each(["admin", "super_admin"])(
    "allows the full human %s scope",
    async role => {
      model.user = { ...human(), role };
      await render();
      expect(button("Unlock training")).toBeDefined();
    }
  );
  it("hides for unauthenticated, loading, failed auth, locked, and cookie-impersonated sessions", async () => {
    model.user = null;
    await render();
    expect(container.textContent).toBe("");
    model.user = human();
    model.loading = true;
    await render();
    expect(container.textContent).toBe("");
    model.loading = false;
    model.error = new Error("auth unavailable");
    await render();
    expect(container.textContent).toBe("");
    model.error = null;
    await render({}, true);
    expect(container.textContent).toBe("");
    document.cookie = "is_impersonating=1; path=/";
    await render();
    expect(container.textContent).toBe("");
    expect(model.mutate).not.toHaveBeenCalled();
  });
  it.each(["enrolment", "actor"])(
    "discards reason, pending, errors and late mutation success on %s change",
    async change => {
      const save = deferred<UnlockResult>();
      model.mutate.mockReturnValue(save.promise);
      await prepare();
      await click("Unlock training");
      const nextProps = change === "enrolment" ? { enrollmentId: 30 } : {};
      if (change === "actor") model.user = human(8);
      await render(nextProps);
      await click("Unlock training");
      expect(container.querySelector("textarea")?.value).toBe("");
      expect(container.querySelector("textarea")?.disabled).toBe(false);
      expect(container.querySelector('[role="alert"]')).toBeNull();
      await act(async () => save.resolve(result()));
      expect(container.textContent).not.toContain("Training unlocked");
      expect(model.fetch).not.toHaveBeenCalled();
      expect(model.invalidate).not.toHaveBeenCalled();
      expect(model.home).not.toHaveBeenCalled();
      expect(model.course).not.toHaveBeenCalled();
    }
  );
  it.each(["enrolment", "actor", "unmount"])(
    "ignores a late fresh review on %s change",
    async change => {
      const read = deferred<unknown>();
      model.fetch.mockReturnValue(read.promise);
      await prepare();
      await click("Unlock training");
      if (change === "unmount") await unmount();
      else {
        if (change === "actor") model.user = human(8);
        await render(change === "enrolment" ? { enrollmentId: 30 } : {});
      }
      await act(async () => read.resolve(review(true)));
      expect(container.textContent).not.toContain("Training unlocked");
    }
  );
  it("ignores late mutation results after unmount", async () => {
    const save = deferred<UnlockResult>();
    model.mutate.mockReturnValue(save.promise);
    await prepare();
    await click("Unlock training");
    await unmount();
    await act(async () => save.resolve(result()));
    expect(model.fetch).not.toHaveBeenCalled();
    expect(model.invalidate).not.toHaveBeenCalled();
    expect(model.home).not.toHaveBeenCalled();
    expect(model.course).not.toHaveBeenCalled();
  });
  it("clears uncertain error and reason when the enrolment changes", async () => {
    model.mutate.mockRejectedValue(new Error("uncertain"));
    await prepare();
    await click("Unlock training");
    await render({ enrollmentId: 30 });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(button("Refresh learner review")).toBeUndefined();
    await click("Unlock training");
    expect(container.querySelector("textarea")?.value).toBe("");
    expect(container.querySelector("textarea")?.disabled).toBe(false);
  });
  it("discards pending action when the enrolment becomes terminal", async () => {
    const save = deferred<UnlockResult>();
    model.mutate.mockReturnValue(save.promise);
    await prepare();
    await click("Unlock training");
    await render({ status: "completed" });
    await act(async () => save.resolve(result()));
    expect(container.textContent).toContain(
      "Training already complete · read-only"
    );
    expect(container.querySelector("button")).toBeNull();
    expect(model.fetch).not.toHaveBeenCalled();
    expect(model.invalidate).not.toHaveBeenCalled();
  });
  it("discards old errors on actor change and ignores late failures", async () => {
    model.mutate.mockRejectedValueOnce(new Error("uncertain"));
    await prepare();
    await click("Unlock training");
    model.user = human(8);
    await render();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    const save = deferred<UnlockResult>();
    model.mutate.mockReturnValue(save.promise);
    await click("Unlock training");
    await reason();
    await click("Unlock training");
    model.user = human(9);
    await render();
    await act(async () => save.reject(new Error("stale private error")));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector("textarea")).toBeNull();
  });
  it("discards an in-flight action when authority is revoked", async () => {
    const save = deferred<UnlockResult>();
    model.mutate.mockReturnValue(save.promise);
    await prepare();
    await click("Unlock training");
    model.user = { ...human(), readOnly: true };
    await render();
    await act(async () => save.resolve(result()));
    expect(container.textContent).toBe("");
    expect(model.fetch).not.toHaveBeenCalled();
    expect(model.invalidate).not.toHaveBeenCalled();
  });
});
