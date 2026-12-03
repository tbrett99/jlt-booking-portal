// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: { id: 7, role: "admin" } as { id: number; role: string },
  auth: vi.fn(),
  agents: vi.fn(),
  mutation: vi.fn(),
  mutateAsync: vi.fn(),
  refetch: vi.fn(),
  byId: vi.fn(),
  all: vi.fn(),
  myBookings: vi.fn(),
  notes: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => {
    mocks.auth();
    return { user: mocks.user };
  },
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      bookings: {
        byId: { invalidate: mocks.byId },
        all: { invalidate: mocks.all },
        myBookings: { invalidate: mocks.myBookings },
      },
      notes: { list: { invalidate: mocks.notes } },
    }),
    bookings: {
      reassignmentAgents: { useQuery: mocks.agents },
      reassignAgent: { useMutation: mocks.mutation },
    },
  },
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.success, warning: mocks.warning },
}));

import {
  BookingAgentReassignment,
  type BookingAgentReassignmentProps,
} from "./BookingAgentReassignment";

const current = {
  id: 12,
  name: "Current Agent",
  email: "current@example.test",
};
const target = { id: 34, name: "New Agent", email: "new@example.test" };
const another = {
  id: 56,
  name: "Another Agent",
  email: "another@example.test",
};
const initialProps: BookingAgentReassignmentProps = {
  bookingId: 101,
  currentAgentId: current.id,
  currentAgentName: current.name,
  isAdmin: true,
};
const response = {
  success: true as const,
  bookingId: 101,
  previousAgentId: 12,
  agentId: 34,
};

let root: Root;
let container: HTMLDivElement;
let props: BookingAgentReassignmentProps;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const text = () => document.body.textContent ?? "";
const dialog = () => document.querySelector('[role="dialog"]');
function button(label: string) {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find(
    item =>
      item.textContent?.trim() === label ||
      item.getAttribute("aria-label") === label
  );
  expect(found, `button: ${label}`).toBeTruthy();
  return found!;
}
function field(label: string) {
  const found = [...document.querySelectorAll<HTMLLabelElement>("label")].find(
    item => item.textContent?.trim() === label
  );
  expect(found, `field: ${label}`).toBeTruthy();
  return document.getElementById(found!.htmlFor) as
    | HTMLInputElement
    | HTMLTextAreaElement;
}
async function render(overrides: Partial<BookingAgentReassignmentProps> = {}) {
  props = { ...props, ...overrides };
  await act(async () => {
    root.render(React.createElement(BookingAgentReassignment, props));
    await flush();
  });
}
async function click(label: string) {
  await act(async () => {
    button(label).click();
    await flush();
  });
}
async function change(label: string, value: string) {
  const element = field(label);
  await act(async () => {
    const prototype =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
  });
}
async function select(agent = target) {
  const candidate = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Matching agents"] button'
    ),
  ].find(item => item.textContent?.includes(`#${agent.id}`));
  expect(candidate).toBeTruthy();
  await act(async () => {
    candidate!.click();
    await flush();
  });
}
async function open() {
  await render();
  await click("Change agent");
}
async function ready(reason = "  Requested handover  ") {
  await open();
  await change("Find a new agent by name or email", "  New  ");
  await select();
  await change("Reason for change (required)", reason);
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function queryResult(overrides: Record<string, unknown> = {}) {
  return {
    data: { agents: [current, target, another], hasMore: false },
    isError: false,
    isFetching: false,
    isLoading: false,
    refetch: mocks.refetch,
    ...overrides,
  };
}
function expectNoInvalidation() {
  expect(mocks.byId).not.toHaveBeenCalled();
  expect(mocks.all).not.toHaveBeenCalled();
  expect(mocks.myBookings).not.toHaveBeenCalled();
  expect(mocks.notes).not.toHaveBeenCalled();
}

beforeEach(() => {
  (globalThis as typeof globalThis & { React: typeof React }).React = React;
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  mocks.user = { id: 7, role: "admin" };
  mocks.agents.mockReturnValue(queryResult());
  mocks.mutation.mockReturnValue({
    isPending: false,
    mutateAsync: mocks.mutateAsync,
  });
  mocks.mutateAsync.mockResolvedValue(response);
  for (const invalidate of [
    mocks.byId,
    mocks.all,
    mocks.myBookings,
    mocks.notes,
  ]) {
    invalidate.mockResolvedValue(undefined);
  }
  mocks.refetch.mockResolvedValue(queryResult());
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected real network request");
    })
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  props = { ...initialProps };
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await flush();
  });
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("booking agent reassignment access and search", () => {
  it.each(["admin", "super_admin"])(
    "renders a compact action for %s via isAdmin",
    async role => {
      mocks.user.role = role;
      await render({ isAdmin: true });
      expect(button("Change agent").className).toContain("h-7");
      expect(dialog()).toBeNull();
      expect(mocks.agents).toHaveBeenLastCalledWith(
        { query: "" },
        expect.objectContaining({ enabled: false, retry: false })
      );
      expect(mocks.mutateAsync).not.toHaveBeenCalled();
    }
  );

  it("does not mount auth, queries, or mutation for an agent and safely handles a role change", async () => {
    mocks.user.role = "agent";
    await render({ isAdmin: false });
    expect(container.textContent).toBe("");
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.agents).not.toHaveBeenCalled();
    expect(mocks.mutation).not.toHaveBeenCalled();
    mocks.user.role = "admin";
    await render({ isAdmin: true });
    await click("Change agent");
    await render({ isAdmin: false });
    expect(dialog()).toBeNull();
    await render({ isAdmin: true });
    expect(dialog()).toBeNull();
  });

  it("enables only open searches with 2–100 trimmed characters and never acts on search or selection", async () => {
    await open();
    expect(mocks.agents).toHaveBeenLastCalledWith(
      { query: "" },
      expect.objectContaining({ enabled: false })
    );
    await change("Find a new agent by name or email", " x ");
    expect(mocks.agents).toHaveBeenLastCalledWith(
      { query: "x" },
      expect.objectContaining({ enabled: false })
    );
    await change("Find a new agent by name or email", "  New  ");
    expect(mocks.agents).toHaveBeenLastCalledWith(
      { query: "New" },
      expect.objectContaining({ enabled: true, placeholderData: undefined })
    );
    await select();
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
    await change("Find a new agent by name or email", "x".repeat(101));
    expect(mocks.agents).toHaveBeenLastCalledWith(
      { query: "x".repeat(101) },
      expect.objectContaining({ enabled: false })
    );
    await change("Find a new agent by name or email", "x".repeat(100));
    expect(mocks.agents).toHaveBeenLastCalledWith(
      { query: "x".repeat(100) },
      expect.objectContaining({ enabled: true })
    );
    await click("Cancel");
    expect(mocks.agents).toHaveBeenLastCalledWith(
      { query: "" },
      expect.objectContaining({ enabled: false })
    );
  });

  it("renders the privacy, financial, Portal-only and required audit reason wording", async () => {
    await open();
    expect(text()).toContain("Change booking agent");
    expect(text()).toContain("Current agent: Current Agent (#12)");
    expect(text()).toContain(
      "The new agent will see this booking’s details, documents and shared messages. The previous agent will lose access. Internal notes remain staff-only."
    );
    expect(text()).toContain(
      "The booking and any unpaid commission will move to the new agent. Completed payments, reimbursement payees and Friends & Family voucher history will not be changed. Existing commission pre-authorisation will be cleared."
    );
    expect(text()).toContain(
      "This changes the booking in Portal only—not Orbit or PTS."
    );
    expect(field("Reason for change (required)").required).toBe(true);
    expect(field("Reason for change (required)").maxLength).toBe(500);
  });

  it("excludes the current agent and requires a verified selection rather than free text", async () => {
    await open();
    await change("Find a new agent by name or email", "New Agent");
    const resultText = document.querySelector(
      '[aria-label="Matching agents"]'
    )!.textContent;
    expect(resultText).not.toContain("#12");
    expect(resultText).toContain("New Agent · #34");
    expect(resultText).toContain("new@example.test");
    await change("Reason for change (required)", "Requested handover");
    expect(button("Reassign booking").disabled).toBe(true);
    await select();
    expect(
      document.querySelector('[aria-label="Selected new agent"]')!.textContent
    ).toContain("#34");
    expect(button("Reassign booking").disabled).toBe(false);
    await select(another);
    expect(
      document.querySelectorAll('[aria-label="Selected new agent"]')
    ).toHaveLength(1);
    expect(
      document.querySelector('[aria-label="Selected new agent"]')!.textContent
    ).toContain("#56");
    expect(
      document.querySelectorAll('button[aria-pressed="true"]')
    ).toHaveLength(1);
    await click("Clear selection");
    expect(button("Reassign booking").disabled).toBe(true);
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
  });

  it.each(["", "   ", " ab ", "x".repeat(501)])(
    "disables invalid trimmed reason (%s)",
    async reason => {
      await ready(reason);
      expect(button("Reassign booking").disabled).toBe(true);
      await click("Reassign booking");
      expect(mocks.mutateAsync).not.toHaveBeenCalled();
    }
  );

  it("renders loading, empty and has-more results without starting any reassignment", async () => {
    await open();
    mocks.agents.mockReturnValue(queryResult({ isFetching: true }));
    await change("Find a new agent by name or email", "New");
    expect(text()).toContain("Searching agents…");
    expect(document.querySelector('[aria-label="Matching agents"]')).toBeNull();
    mocks.agents.mockReturnValue(
      queryResult({ data: { agents: [current], hasMore: false } })
    );
    await render();
    expect(text()).toContain("No other matching agents");
    mocks.agents.mockReturnValue(
      queryResult({ data: { agents: [target], hasMore: true } })
    );
    await render();
    expect(text()).toContain("More agents match. Narrow your search");
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
  });

  it("renders fixed safe search errors, retains an actual selection, and blocks confirmation until recovered", async () => {
    await ready();
    mocks.agents.mockReturnValue(
      queryResult({
        isError: true,
        error: { message: "SQL password=secret stack at private/server.ts" },
      })
    );
    await render();
    expect(text()).toContain("Unable to search agents. Try again");
    expect(text()).not.toContain("password=secret");
    expect(text()).not.toContain("private/server.ts");
    expect(button("Reassign booking").disabled).toBe(true);
    expect(
      document.querySelector('[aria-label="Selected new agent"]')
    ).not.toBeNull();
    await click("Retry agent search");
    expect(mocks.refetch).toHaveBeenCalledOnce();
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
    mocks.agents.mockReturnValue(queryResult());
    await render();
    expect(button("Reassign booking").disabled).toBe(false);
  });
});

describe("booking agent reassignment submission and races", () => {
  it("awaits the exact ID/expected-owner/trimmed-reason payload without optimistic ownership changes", async () => {
    const request = deferred<typeof response>();
    mocks.mutateAsync.mockReturnValue(request.promise);
    await ready();
    await click("Reassign booking");
    expect(mocks.mutateAsync).toHaveBeenCalledOnce();
    expect(mocks.mutateAsync).toHaveBeenCalledWith({
      bookingId: 101,
      newAgentId: 34,
      expectedAgentId: 12,
      reason: "Requested handover",
    });
    expect(mocks.mutation).toHaveBeenCalledWith({ retry: false });
    expect(text()).toContain("Current agent: Current Agent (#12)");
    expect(mocks.success).not.toHaveBeenCalled();
    expectNoInvalidation();
    await act(async () => {
      request.resolve(response);
      await flush();
    });
    expect(mocks.success).toHaveBeenCalledOnce();
  });

  it("locks duplicate same-render clicks, cancel, escape, outside dismiss and draft edits until mutation settles", async () => {
    const request = deferred<typeof response>();
    mocks.mutateAsync.mockReturnValue(request.promise);
    await ready();
    const confirm = button("Reassign booking");
    await act(async () => {
      confirm.click();
      confirm.click();
      await flush();
    });
    expect(mocks.mutateAsync).toHaveBeenCalledOnce();
    expect(confirm.disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    expect(button("Change agent").disabled).toBe(true);
    expect(field("Reason for change (required)").disabled).toBe(true);
    expect(field("Find a new agent by name or email").disabled).toBe(true);
    expect(
      [...document.querySelectorAll("button")].some(
        item => item.textContent === "Close"
      )
    ).toBe(false);
    await act(async () => {
      button("Cancel").click();
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      document.body.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerType: "mouse",
          button: 0,
        })
      );
      await flush();
    });
    expect(dialog()).not.toBeNull();
    expect(text()).toContain("Current agent: Current Agent (#12)");
    expectNoInvalidation();
    await act(async () => {
      request.reject(new Error("sensitive server stack"));
      await flush();
    });
    expect(button("Cancel").disabled).toBe(false);
    expect(dialog()).not.toBeNull();
  });

  it("keeps a failed draft, shows only fixed safe text, and never automatically retries", async () => {
    mocks.mutateAsync.mockRejectedValue(
      new Error("SQL password=secret stack trace")
    );
    await ready();
    await click("Reassign booking");
    expect(dialog()).not.toBeNull();
    expect(field("Reason for change (required)").value).toBe(
      "  Requested handover  "
    );
    expect(field("Find a new agent by name or email").value).toBe("  New  ");
    expect(text()).toContain("Selected new agent: New Agent · #34");
    expect(text()).toContain(
      "This booking could not be reassigned. Refresh the booking"
    );
    expect(text()).not.toContain("password=secret");
    expect(text()).not.toContain("stack trace");
    expect(button("Reassign booking").disabled).toBe(true);
    expect(mocks.success).not.toHaveBeenCalled();
    expectNoInvalidation();
    await render();
    expect(mocks.mutateAsync).toHaveBeenCalledOnce();
    await change("Reason for change (required)", "Reviewed after error");
    expect(button("Reassign booking").disabled).toBe(false);
    expect(mocks.mutateAsync).toHaveBeenCalledOnce();
  });

  it("successfully reassigns with unpaid commission handover wording and no extra approval controls", async () => {
    await ready();
    expect(text()).toContain(
      "The booking and any unpaid commission will move to the new agent. Completed payments, reimbursement payees and Friends & Family voucher history will not be changed. Existing commission pre-authorisation will be cleared."
    );
    expect(
      document.querySelector('[role="checkbox"], input[type="checkbox"]')
    ).toBeNull();
    expect(button("Reassign booking").disabled).toBe(false);
    await click("Reassign booking");
    expect(mocks.mutateAsync).toHaveBeenCalledOnce();
    expect(mocks.mutateAsync).toHaveBeenCalledWith({
      bookingId: 101,
      newAgentId: 34,
      expectedAgentId: 12,
      reason: "Requested handover",
    });
    expect(mocks.byId).toHaveBeenCalledWith({ id: 101 });
    expect(mocks.all).toHaveBeenCalledOnce();
    expect(mocks.myBookings).toHaveBeenCalledOnce();
    expect(mocks.notes).toHaveBeenCalledWith({ bookingId: 101 });
    expect(dialog()).toBeNull();
    expect(mocks.success).toHaveBeenCalledWith("Booking agent reassigned.");
    expect(mocks.warning).not.toHaveBeenCalled();
  });

  it("refreshes every required cache before closing/resetting and showing success", async () => {
    const refresh = deferred<void>();
    mocks.byId.mockReturnValue(refresh.promise);
    await ready();
    await click("Reassign booking");
    expect(mocks.byId).toHaveBeenCalledOnce();
    expect(mocks.byId).toHaveBeenCalledWith({ id: 101 });
    expect(mocks.all).toHaveBeenCalledOnce();
    expect(mocks.all).toHaveBeenCalledWith();
    expect(mocks.myBookings).toHaveBeenCalledOnce();
    expect(mocks.myBookings).toHaveBeenCalledWith();
    expect(mocks.notes).toHaveBeenCalledOnce();
    expect(mocks.notes).toHaveBeenCalledWith({ bookingId: 101 });
    expect(dialog()).not.toBeNull();
    expect(button("Cancel").disabled).toBe(true);
    expect(mocks.success).not.toHaveBeenCalled();
    await act(async () => {
      refresh.resolve();
      await flush();
    });
    expect(dialog()).toBeNull();
    expect(mocks.success).toHaveBeenCalledOnce();
    expect(mocks.success).toHaveBeenCalledWith("Booking agent reassigned.");
    await click("Change agent");
    expect(field("Reason for change (required)").value).toBe("");
    expect(field("Find a new agent by name or email").value).toBe("");
    expect(
      document.querySelector('[aria-label="Selected new agent"]')
    ).toBeNull();
    expect(button("Reassign booking").disabled).toBe(true);
  });

  it("does not present a completed mutation as failed if a cache refresh fails", async () => {
    mocks.byId.mockRejectedValue(new Error("private refresh error"));
    await ready();
    await click("Reassign booking");
    expect(dialog()).toBeNull();
    expect(mocks.success).toHaveBeenCalledOnce();
    expect(mocks.warning).toHaveBeenCalledOnce();
    expect(mocks.warning).toHaveBeenCalledWith(
      "Reassignment completed, but some views could not refresh. Reload the booking before making further changes."
    );
    expect(mocks.mutateAsync).toHaveBeenCalledOnce();
  });

  it.each([
    { bookingId: 202 },
    { currentAgentId: 56, currentAgentName: "Another Agent" },
  ])(
    "resets a changed booking/owner draft and suppresses late success effects: %j",
    async overrides => {
      const request = deferred<typeof response>();
      mocks.mutateAsync.mockReturnValue(request.promise);
      await ready();
      await click("Reassign booking");
      await render(overrides);
      expect(dialog()).toBeNull();
      expect(button("Change agent").disabled).toBe(true);
      // Returning to the old context must not revive an old operation's approval.
      await render(initialProps);
      await act(async () => {
        request.resolve(response);
        await flush();
      });
      expectNoInvalidation();
      expect(mocks.success).not.toHaveBeenCalled();
      expect(button("Change agent").disabled).toBe(false);
      await click("Change agent");
      expect(field("Reason for change (required)").value).toBe("");
      expect(field("Find a new agent by name or email").value).toBe("");
      expect(button("Reassign booking").disabled).toBe(true);
    }
  );

  it("resets an idle draft when ownership changes and rejects a selection that is now the current owner", async () => {
    await ready();
    await render({ currentAgentId: 34, currentAgentName: "New Agent" });
    expect(dialog()).toBeNull();
    await click("Change agent");
    expect(text()).toContain("Current agent: New Agent (#34)");
    expect(field("Reason for change (required)").value).toBe("");
    expect(
      document.querySelector('[aria-label="Selected new agent"]')
    ).toBeNull();
    await change("Find a new agent by name or email", "New");
    expect(
      document.querySelector('[aria-label="Matching agents"]')!.textContent
    ).not.toContain("#34");
    expect(button("Reassign booking").disabled).toBe(true);
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
  });

  it.each(["actor", "role", "unmount"])(
    "suppresses late success after %s changes independently",
    async contextChange => {
      const request = deferred<typeof response>();
      mocks.mutateAsync.mockReturnValue(request.promise);
      await ready();
      await click("Reassign booking");
      if (contextChange === "actor") {
        mocks.user = { id: 9, role: "super_admin" };
        await render();
      } else if (contextChange === "role") {
        await render({ isAdmin: false });
      } else {
        await act(async () => {
          root.render(null);
          await flush();
        });
      }
      expect(dialog()).toBeNull();
      await act(async () => {
        request.resolve(response);
        await flush();
      });
      expectNoInvalidation();
      expect(mocks.success).not.toHaveBeenCalled();
      if (contextChange === "actor") {
        await click("Change agent");
        expect(field("Reason for change (required)").value).toBe("");
        expect(
          document.querySelector('[aria-label="Selected new agent"]')
        ).toBeNull();
      } else {
        expect(container.textContent).toBe("");
      }
    }
  );

  it("does not show a late success toast or reopen a different booking during cache refresh", async () => {
    const refresh = deferred<void>();
    mocks.byId.mockReturnValue(refresh.promise);
    await ready();
    await click("Reassign booking");
    expect(mocks.byId).toHaveBeenCalledWith({ id: 101 });
    await render({ bookingId: 202 });
    expect(dialog()).toBeNull();
    expect(button("Change agent").disabled).toBe(true);
    await act(async () => {
      refresh.resolve();
      await flush();
    });
    expect(mocks.byId).not.toHaveBeenCalledWith({ id: 202 });
    expect(mocks.success).not.toHaveBeenCalled();
    expect(button("Change agent").disabled).toBe(false);
    await click("Change agent");
    expect(field("Reason for change (required)").value).toBe("");
    expect(button("Reassign booking").disabled).toBe(true);
  });

  it("suppresses a late error after navigation rather than polluting the new booking's draft", async () => {
    const request = deferred<typeof response>();
    mocks.mutateAsync.mockReturnValue(request.promise);
    await ready();
    await click("Reassign booking");
    await render({ bookingId: 202 });
    await act(async () => {
      request.reject(new Error("stale failure"));
      await flush();
    });
    await click("Change agent");
    expect(text()).not.toContain("This booking could not be reassigned");
    expect(field("Reason for change (required)").value).toBe("");
    expectNoInvalidation();
    expect(mocks.success).not.toHaveBeenCalled();
  });
});
