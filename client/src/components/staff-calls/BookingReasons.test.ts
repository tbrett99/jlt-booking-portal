// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";

const mock = vi.hoisted(() => ({
  user: {
    id: 3,
    role: "agent",
    isActive: true,
    mustChangePassword: false,
    portalStatus: "active",
  } as any,
  reads: [] as { path: string; input: any }[],
  mutations: [] as { path: string; input: any }[],
  mutate: undefined as undefined | ((path: string, input: any) => Promise<any>),
  agents: { items: [{ id: 3, name: "Exact Agent" }], nextCursor: null },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mock.user, loading: false }),
}));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, property: string) => {
        const path = parts.join(".");
        if (property === "useUtils") return () => ({ client: proxy() });
        if (property === "useQuery")
          return () => ({
            data: mock.agents,
            error: null,
            isFetching: false,
            isLoading: false,
            refetch: vi.fn(),
          });
        if (property === "query")
          return async (input: any) => {
            mock.reads.push({ path, input });
            if (path === "staffCalls.selfBookingHosts")
              return [{ id: 9, name: "Host Nine" }];
            if (path === "staffCalls.mine")
              return { actorId: 3, items: [], nextCursor: null };
            if (
              path !== "staffCalls.availability" &&
              path !== "staffCalls.selfAvailability"
            )
              throw new Error(`Unexpected read: ${path}`);
            const startAt = new Date("2026-12-10T10:00:00Z");
            const minutes = input.appointmentType === "orbit_support" ? 30 : 15;
            return {
              connected: true,
              slots: [
                {
                  startAt,
                  endAt: new Date(+startAt + minutes * 60_000),
                  capacity: 1,
                },
              ],
            };
          };
        if (property === "useMutation")
          return () => ({
            mutateAsync: async (input: any) => {
              mock.mutations.push({ path, input });
              if (mock.mutate) return mock.mutate(path, input);
              return {
                requestId: input.requestId,
                callId: 41,
                state: "succeeded",
                status: "booked",
                message: "Synthetic confirmation",
              };
            },
          });
        return proxy([...parts, property]);
      },
    });
  return { trpc: proxy() };
});

import BookCall from "./BookCall";
import SelfBookCall from "./SelfBookCall";
import AgentCalls from "@/pages/agent/AgentCalls";

type Mode = "staff" | "self";
const hosts = [{ id: 9, name: "Host Nine" }];
const context = {
  actorId: 9,
  canManage: true,
  canViewTeam: true,
  reasons: [...STAFF_CALL_REASONS],
  provider: { connected: true, message: "Synthetic availability" },
};
const helpLabel = "What would you like help with?";
let container: HTMLDivElement;
let root: Root;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const onBooked = vi.fn();
function view(mode: Mode, overrides: Record<string, any> = {}) {
  return mode === "staff"
    ? React.createElement(BookCall, {
        context,
        hosts,
        close: vi.fn(),
        onBooked,
        ...overrides,
      } as any)
    : React.createElement(SelfBookCall, {
        actorId: 3,
        hosts,
        hostRevision: 1,
        close: vi.fn(),
        onBooked,
        ...overrides,
      });
}
async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(node);
    await flush();
  });
}
function field(label: string) {
  const element = [...container.querySelectorAll("label")]
    .find(item => item.querySelector("span")?.textContent === label)
    ?.querySelector<HTMLSelectElement | HTMLTextAreaElement>("select,textarea");
  expect(element, label).toBeTruthy();
  return element!;
}
async function change(label: string, value: string) {
  const element = field(label);
  const prototype =
    element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value
    );
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
    if (!(element instanceof HTMLSelectElement))
      element.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
  });
}
function button(text: string) {
  const element = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(item => item.textContent?.trim() === text);
  expect(element, text).toBeTruthy();
  return element!;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
    await flush();
  });
}
const reviewButton = (mode: Mode) =>
  mode === "staff" ? "Review booking" : "Review my booking";
const confirmButton = (mode: Mode) =>
  mode === "staff" ? "Confirm booking" : "Confirm my booking";
const reasonField = (mode: Mode) =>
  mode === "staff" ? "Required call reason" : "Call reason";
const review = (mode: Mode) =>
  container.querySelector(`[aria-label="${reviewButton(mode)}"]`);
async function pickSlot() {
  const slot = container.querySelector<HTMLButtonElement>(
    '[aria-label="Available appointment times"] button[aria-pressed]'
  );
  expect(slot).toBeTruthy();
  await act(async () => {
    slot!.click();
    await flush();
  });
}
async function ready(mode: Mode, reason = "onboarding") {
  await render(view(mode));
  if (mode === "staff") {
    const agent = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"]'
    );
    expect(agent).toBeTruthy();
    await act(async () => {
      agent!.click();
      await flush();
    });
  }
  await pickSlot();
  await change(reasonField(mode), reason);
}
async function submit() {
  await act(async () => {
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
  });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("No real network permitted");
    })
  );
  mock.user = {
    id: 3,
    role: "agent",
    isActive: true,
    mustChangePassword: false,
    portalStatus: "active",
  };
  mock.reads = [];
  mock.mutations = [];
  mock.mutate = undefined;
  onBooked.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/my-calls?book=1");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe.each(["staff", "self"] as const)(
  "%s call reason and free-text UI",
  mode => {
    it("shows one plainly labelled textarea before a reason is chosen and flows all options from shared/context", async () => {
      await render(view(mode));
      expect(container.querySelectorAll("textarea")).toHaveLength(1);
      const textarea = field(helpLabel) as HTMLTextAreaElement;
      expect(textarea.required).toBe(false);
      expect(textarea.maxLength).toBe(1000);
      const options = [
        ...(field(reasonField(mode)) as HTMLSelectElement).options,
      ].slice(1);
      expect(
        options.map(item => ({ key: item.value, label: item.textContent }))
      ).toEqual([...STAFF_CALL_REASONS]);
      expect(options.map(item => item.value)).toEqual(
        expect.arrayContaining([
          "booking_support",
          "orbit_help",
          "academy_help",
          "membership_support",
          "sales_marketing",
          "technical_support",
          "onboarding",
          "accelerator_support",
          "business_review",
          "welfare_check_in",
          "training_follow_up",
          "other",
        ])
      );
      expect(mock.mutations).toEqual([]);
      expect(mock.reads.map(item => item.path)).toEqual(
        mode === "staff" ? [] : ["staffCalls.selfAvailability"]
      );
    });

    it.each(STAFF_CALL_REASONS)(
      "reviews and submits trimmed free text for $key without changing call identity or duration",
      async reason => {
        await ready(mode, reason.key);
        await change(helpLabel, "  Please help with the next steps.  ");
        expect(container.querySelectorAll("textarea")).toHaveLength(1);
        expect((field(helpLabel) as HTMLTextAreaElement).required).toBe(
          reason.key === "other"
        );
        await click(reviewButton(mode));
        expect(review(mode)?.textContent).toContain(reason.label);
        expect(review(mode)?.textContent).toContain(
          "Please help with the next steps."
        );
        expect(mock.mutations).toEqual([]);
        await click(confirmButton(mode));
        expect(mock.mutations).toHaveLength(1);
        const { path, input } = mock.mutations[0];
        expect(path).toBe(
          mode === "staff" ? "staffCalls.book" : "staffCalls.selfBook"
        );
        expect(input).toMatchObject({
          hostUserId: 9,
          reasonKey: reason.key,
          reasonExplanation: "Please help with the next steps.",
          appointmentType: "support",
          requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        });
        expect(+input.endAt - +input.startAt).toBe(15 * 60_000);
        if (mode === "staff")
          expect(input).toMatchObject({ agentIds: [3], format: "one_to_one" });
        else {
          expect(input).not.toHaveProperty("agentIds");
          expect(input).not.toHaveProperty("actorId");
          expect(input).not.toHaveProperty("email");
        }
        expect(onBooked).toHaveBeenCalledTimes(1);
      }
    );

    it.each(["", "   "])(
      "omits an optional blank explanation (%j) from the confirmed payload",
      async value => {
        await ready(mode, "booking_support");
        await change(helpLabel, value);
        expect(button(reviewButton(mode)).disabled).toBe(false);
        await click(reviewButton(mode));
        await click(confirmButton(mode));
        expect(mock.mutations).toHaveLength(1);
        expect(mock.mutations[0].input).not.toHaveProperty("reasonExplanation");
      }
    );

    it.each(["", "   ", "ab", "  ab  "])(
      "requires at least three trimmed characters for Other (%j), even on direct submit",
      async value => {
        await ready(mode, "other");
        await change(helpLabel, value);
        const textarea = field(helpLabel) as HTMLTextAreaElement;
        expect(textarea.required).toBe(true);
        expect(textarea.minLength).toBe(3);
        expect(textarea.maxLength).toBe(1000);
        expect(textarea.getAttribute("aria-label")).toBe(
          "Explain Other reason"
        );
        expect(button(reviewButton(mode)).disabled).toBe(true);
        await submit();
        expect(review(mode)).toBeNull();
        expect(mock.mutations).toEqual([]);
        await change(helpLabel, "  abc  ");
        expect(button(reviewButton(mode)).disabled).toBe(false);
      }
    );

    it("accepts 1000 characters but blocks an over-limit programmatic value as well as normal native input", async () => {
      await ready(mode, "technical_support");
      await change(helpLabel, "a".repeat(1000));
      expect(button(reviewButton(mode)).disabled).toBe(false);
      await change(helpLabel, "a".repeat(1001));
      expect(button(reviewButton(mode)).disabled).toBe(true);
      await submit();
      expect(mock.mutations).toEqual([]);
    });

    it.each(["booking_support", "other"])(
      "revokes the exact %s review on text edits, including edit-and-revert, with no automatic submit",
      async reason => {
        await ready(mode, reason);
        await change(helpLabel, "Original details");
        await click(reviewButton(mode));
        expect(review(mode)).toBeTruthy();
        await change(helpLabel, "Changed details");
        expect(review(mode)).toBeNull();
        await change(helpLabel, "Original details");
        expect(review(mode)).toBeNull();
        expect(mock.mutations).toEqual([]);
        await submit();
        expect(mock.mutations).toEqual([]);
        if (mode === "staff") await click(reviewButton(mode));
        expect(review(mode)?.textContent).toContain("Original details");
        await click(confirmButton(mode));
        expect(mock.mutations).toHaveLength(1);
        expect(mock.mutations[0].input.reasonExplanation).toBe(
          "Original details"
        );
      }
    );

    it("retains free text when switching category but still requires a new review", async () => {
      await ready(mode, "booking_support");
      await change(helpLabel, "Keep these details");
      await click(reviewButton(mode));
      await change(reasonField(mode), "other");
      expect(field(helpLabel).value).toBe("Keep these details");
      expect(review(mode)).toBeNull();
      await click(reviewButton(mode));
      await change(reasonField(mode), "academy_help");
      expect(review(mode)).toBeNull();
      expect((field(helpLabel) as HTMLTextAreaElement).required).toBe(false);
      await click(reviewButton(mode));
      await click(confirmButton(mode));
      expect(mock.mutations[0].input).toMatchObject({
        reasonKey: "academy_help",
        reasonExplanation: "Keep these details",
      });
    });

    it("revokes review and slot verification on an explicit availability refresh without booking", async () => {
      await ready(mode, "membership_support");
      await change(helpLabel, "A membership question");
      await click(reviewButton(mode));
      await click("Re-check availability");
      expect(review(mode)).toBeNull();
      expect(button(reviewButton(mode)).disabled).toBe(true);
      await submit();
      expect(mock.mutations).toEqual([]);
      await pickSlot();
      expect(review(mode)).toBeNull();
      await click(reviewButton(mode));
      expect(review(mode)?.textContent).toContain("A membership question");
      expect(mock.mutations).toEqual([]);
    });

    it("locks an uncertain operation with its exact UUID and explanation and never auto-replays it", async () => {
      mock.mutate = async () => {
        throw new Error("Synthetic response lost");
      };
      await ready(mode, "sales_marketing");
      await change(helpLabel, "  Private help details  ");
      await click(reviewButton(mode));
      await click(confirmButton(mode));
      const original = mock.mutations[0].input;
      expect(original.reasonExplanation).toBe("Private help details");
      expect(field(helpLabel).closest("fieldset")?.disabled).toBe(true);
      expect(container.textContent).toContain("Do not create another booking");
      await submit();
      await render(view(mode));
      expect(mock.mutations).toHaveLength(1);
      await act(async () => root.unmount());
      root = createRoot(container);
      await render(view(mode));
      expect(field(helpLabel).closest("fieldset")?.disabled).toBe(true);
      expect(mock.mutations).toHaveLength(1);
      if (mode === "staff") {
        await click("Retry this booking request");
        expect(mock.mutations[1].input).toEqual(original);
        expect(mock.mutations[1].input.requestId).toBe(original.requestId);
      } else {
        expect(container.textContent).not.toContain(
          "Retry this booking request"
        );
        expect(sessionStorage.getItem("jlt-self-call-book:3")).toContain(
          original.requestId
        );
        expect(sessionStorage.getItem("jlt-self-call-book:3")).not.toContain(
          "Private help details"
        );
        await click("Check booking status");
        expect(mock.mutations[1]).toEqual({
          path: "staffCalls.selfReconcile",
          input: { requestId: original.requestId },
        });
      }
    });
  }
);

it("uses staff reason labels and order from returned context, not a second hardcoded UI list", async () => {
  const reasons = [...STAFF_CALL_REASONS]
    .reverse()
    .map(item => ({ ...item, label: `Context: ${item.label}` }));
  await render(view("staff", { context: { ...context, reasons } }));
  expect(
    [...(field("Required call reason") as HTMLSelectElement).options]
      .slice(1)
      .map(item => ({ key: item.value, label: item.textContent }))
  ).toEqual(reasons);
});

it.each([
  { role: "admin" },
  { role: "super_admin" },
  { isActive: false },
  { mustChangePassword: true },
  { portalStatus: "onboarding" },
  { portalStatus: "suspended" },
])(
  "does not mount self-booking queries or forms for an ineligible account (%j)",
  async overrides => {
    Object.assign(mock.user, overrides);
    await render(React.createElement(AgentCalls));
    expect(container.querySelector("form")).toBeNull();
    expect(mock.reads).toEqual([]);
    expect(mock.mutations).toEqual([]);
  }
);
