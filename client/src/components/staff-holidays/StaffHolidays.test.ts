// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Link, Route, Switch } from "wouter";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  missingSupportContracts,
  supportOperationalContract,
} from "./regression-workspace-ops.ast-test-helper";

const mock = vi.hoisted(() => ({
  user: {} as any,
  authLoading: false,
  data: {} as Record<string, any>,
  errors: {} as Record<string, any>,
  reads: {} as Record<string, ((input: any) => Promise<any>) | undefined>,
  writes: {} as Record<string, ((input: any) => Promise<any>) | undefined>,
  hooks: [] as { path: string; input: any; enabled: boolean }[],
  mutations: [] as { path: string; input: any }[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mock.user, loading: mock.authLoading }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/dialog", () => ({
  useDialogComposition: () => ({
    isComposing: false,
    setComposing: () => undefined,
    markCompositionEnd: () => undefined,
    justEndedComposing: () => false,
  }),
  Dialog: ({ open, children }: any) =>
    open ? React.createElement("div", { role: "dialog" }, children) : null,
  DialogContent: ({ children }: any) =>
    React.createElement("div", null, children),
  DialogHeader: ({ children }: any) =>
    React.createElement("div", null, children),
  DialogTitle: ({ children }: any) => React.createElement("h2", null, children),
  DialogFooter: ({ children }: any) =>
    React.createElement("div", null, children),
}));
vi.mock("@/lib/trpc", async () => {
  const react = await import("react");
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_, property: string) => {
        if (property === "useUtils") return () => ({ client: proxy() });
        if (property === "query")
          return async (input: any) => {
            const path = parts.join(".");
            mock.hooks.push({ path, input, enabled: true });
            if (mock.reads[path]) return mock.reads[path]!(input);
            if (mock.errors[path]) throw mock.errors[path];
            return mock.data[path];
          };
        if (property === "useQuery")
          return (input: any, options: any = {}) => {
            const path = parts.join(".");
            mock.hooks.push({
              path,
              input,
              enabled: options.enabled !== false,
            });
            return {
              data: mock.data[path],
              error: mock.errors[path] ?? null,
              isLoading: false,
              isFetching: false,
              refetch: vi.fn(),
            };
          };
        if (property === "useMutation")
          return (options: any = {}) => {
            const path = parts.join(".");
            const [isPending, pending] = react.useState(false);
            const mutateAsync = async (input: any) => {
              mock.mutations.push({ path, input });
              pending(true);
              try {
                if (mock.errors[path]) throw mock.errors[path];
                const result = mock.writes[path]
                  ? await mock.writes[path]!(input)
                  : {
                      id: input.id ?? 81,
                      status:
                        input.decision ??
                        (path.endsWith("cancel") ? "cancelled" : "pending"),
                      version: (input.expectedVersion ?? 0) + 1,
                      notificationStatus: "sent",
                    };
                options.onSuccess?.(result);
                return result;
              } finally {
                pending(false);
              }
            };
            return {
              isPending,
              mutateAsync,
              mutate: (input: any) => {
                void mutateAsync(input).catch(() => undefined);
              },
            };
          };
        return proxy([...parts, property]);
      },
    });
  return { trpc: proxy() };
});

import StaffHolidays from "@/pages/staff/StaffHolidays";
import StaffWorkspace from "@/pages/staff/StaffWorkspace";
import AdminCalendar from "@/pages/admin/AdminCalendar";
import StaffCalls from "@/pages/staff/StaffCalls";
import { ApprovedLeaveBanner, approvedHolidayEvent } from "./ApprovedHolidays";
import {
  draftPrefix,
  holidayValidation,
  validHolidayDate,
  leaveHelp,
} from "./HolidayUI";

let container: HTMLDivElement;
let root: Root;
const own = (extra: Record<string, any> = {}) => ({
  id: 61,
  requesterId: 9,
  requesterName: "Staff Nine",
  startDate: "2026-12-10",
  endDate: "2026-12-12",
  note: "Private own note",
  status: "pending",
  version: 4,
  decisionNote: null,
  decidedByName: null,
  decidedAt: null,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  notificationStatus: "sent",
  ...extra,
});
function max() {
  mock.user = { ...mock.user, id: 47, role: "super_admin" };
  mock.data["staffHolidays.context"] = {
    actorId: 47,
    canRequest: true,
    canApprove: true,
    approverName: "Max Kelly",
  };
  mock.reads["staffHolidays.list"] = async input => ({
    actorId: 47,
    items: input.scope === "mine" ? [own({ requesterId: 47 })] : [own()],
    nextCursor: null,
  });
}
async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
async function render(
  element: React.ReactNode = React.createElement(StaffHolidays)
) {
  await act(async () => {
    root.render(element);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await flush();
}
async function click(text: string) {
  const element = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(item => item.textContent?.trim() === text);
  expect(element, text).toBeTruthy();
  await act(async () => {
    element!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await flush();
}
function button(text: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    item => item.textContent?.trim() === text
  )!;
}
function field(label: string) {
  const result = [...container.querySelectorAll("label")]
    .find(item => item.querySelector("span")?.textContent === label)
    ?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input,textarea");
  expect(result, label).toBeTruthy();
  return result!;
}
async function change(label: string, value: string) {
  const element = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype,
      "value"
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function draft() {
  await change("Start date", "2026-12-10");
  await change("End date (inclusive)", "2026-12-12");
  await change("Private note (optional)", "Private retained draft");
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}
beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mock.user = {
    id: 9,
    role: "admin",
    isActive: true,
    portalStatus: "active",
    mustChangePassword: false,
  };
  mock.authLoading = false;
  mock.data = {
    "staffHolidays.context": {
      actorId: 9,
      canRequest: true,
      canApprove: false,
      approverName: "Max Kelly",
    },
    "staffHolidays.list": { actorId: 9, items: [own()], nextCursor: null },
    "staffHolidays.calendar": { actorId: 9, items: [], truncated: false },
    "calendar.list": [],
    "users.listAdmins": [],
    "staffAccess.mine": {
      instructor: true,
      engagement: false,
      courseIds: [1],
      schemaAvailable: true,
    },
  };
  mock.errors = {};
  mock.reads = {};
  mock.writes = {};
  mock.hooks = [];
  mock.mutations = [];
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("No real network allowed");
    })
  );
  window.history.replaceState(null, "", "/admin/staff-holidays");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("holiday request form and durable UUID replay", () => {
  it("requires inclusive valid dates and blocks reverse or overlong ranges", async () => {
    await render();
    expect(button("Request leave").disabled).toBe(true);
    await change("Start date", "2026-12-12");
    await change("End date (inclusive)", "2026-12-10");
    expect(container.textContent).toContain("End date must be on or after");
    expect(button("Request leave").disabled).toBe(true);
    await change("End date (inclusive)", "2028-12-10");
    expect(container.textContent).toContain("at most 366");
    expect(mock.mutations).toEqual([]);
  });
  it.each([
    "2026-02-29",
    "2024-02-30",
    "1999-12-31",
    "2101-01-01",
    "2026-2-01",
  ])("rejects exact invalid date %s without rollover", value => {
    expect(validHolidayDate(value)).toBe(false);
  });
  it("accepts leap day, cross-month and exactly 366 inclusive days without allowance assumptions", () => {
    expect(validHolidayDate("2024-02-29")).toBe(true);
    expect(holidayValidation("2024-01-01", "2024-12-31", "")).toBeNull();
    expect(holidayValidation("2026-12-31", "2027-01-01", "")).toBeNull();
    expect(
      holidayValidation("2026-01-01", "2026-01-01", "x".repeat(1001))
    ).toContain("1,000");
  });
  it("submits only exact self-request inputs and explains the external-calendar limitation once", async () => {
    await render();
    await draft();
    await click("Request leave");
    expect(mock.mutations).toHaveLength(1);
    const payload = mock.mutations[0].input;
    expect(mock.mutations[0].path).toBe("staffHolidays.create");
    expect(Object.keys(payload).sort()).toEqual([
      "clientRequestId",
      "endDate",
      "note",
      "startDate",
    ]);
    expect(payload).toMatchObject({
      startDate: "2026-12-10",
      endDate: "2026-12-12",
      note: "Private retained draft",
    });
    expect(payload.clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(container.textContent?.split(leaveHelp)).toHaveLength(2);
    expect(field("Start date").value).toBe("");
  });
  it("omits an empty optional private note", async () => {
    await render();
    await change("Start date", "2026-12-10");
    await change("End date (inclusive)", "2026-12-10");
    await click("Request leave");
    expect(mock.mutations[0].input).not.toHaveProperty("note");
  });
  it("retains and freezes the exact payload across uncertain response, remount and manual retry", async () => {
    mock.errors["staffHolidays.create"] = new Error("Lost response");
    await render();
    await draft();
    await click("Request leave");
    const first = mock.mutations[0].input;
    expect(container.textContent).toContain("response could not be confirmed");
    expect(field("Start date").closest("fieldset")?.disabled).toBe(true);
    expect(sessionStorage.getItem(`${draftPrefix}9`)).toContain(
      first.clientRequestId
    );
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(field("Private note (optional)").value).toBe(
      "Private retained draft"
    );
    await click("Retry this request");
    expect(mock.mutations[1].input).toEqual(first);
    await flush();
    expect(mock.mutations).toHaveLength(2);
  });
  it.each(["BAD_REQUEST", "CONFLICT"])(
    "allows amending a definitive %s rejection without freezing the draft",
    async code => {
      mock.errors["staffHolidays.create"] = {
        data: { code },
        message: "Safe rejected input",
      };
      await render();
      await draft();
      await click("Request leave");
      const first = mock.mutations[0].input;
      expect(field("Start date").closest("fieldset")?.disabled).toBe(false);
      expect(field("Private note (optional)").value).toBe(
        "Private retained draft"
      );
      expect(button("Retry this request")).toBeUndefined();
      if (code === "CONFLICT")
        expect(container.textContent).toContain("may overlap");
      await change("Start date", "2026-12-13");
      await change("End date (inclusive)", "2026-12-14");
      delete mock.errors["staffHolidays.create"];
      await click("Request leave");
      expect(mock.mutations[1].input.startDate).toBe("2026-12-13");
      expect(mock.mutations[1].input.clientRequestId).not.toBe(
        first.clientRequestId
      );
    }
  );
  it("allocates a fresh UUID only after a known save and clears successful drafts", async () => {
    await render();
    await draft();
    await click("Request leave");
    expect(sessionStorage.getItem(`${draftPrefix}9`)).toBeNull();
    await draft();
    await click("Request leave");
    expect(mock.mutations[1].input.clientRequestId).not.toBe(
      mock.mutations[0].input.clientRequestId
    );
  });
  it("truthfully treats a failed email as a saved request rather than a failed create", async () => {
    mock.writes["staffHolidays.create"] = async () => ({
      id: 81,
      status: "pending",
      version: 1,
      notificationStatus: "failed",
    });
    await render();
    await draft();
    await click("Request leave");
    expect(container.textContent).toContain(
      "Dates saved. Awaiting Max’s approval."
    );
    expect(container.textContent).toContain("notification email failed");
    expect(container.textContent).not.toContain(
      "response could not be confirmed"
    );
    expect(button("Retry this request")).toBeUndefined();
    expect(sessionStorage.getItem(`${draftPrefix}9`)).toBeNull();
  });
  it.each(["pending", "sending", "unavailable"])(
    "does not claim delivery when notification is %s",
    async notificationStatus => {
      mock.writes["staffHolidays.create"] = async () => ({
        id: 81,
        status: "pending",
        version: 1,
        notificationStatus,
      });
      mock.data["staffHolidays.list"].items = [];
      await render();
      await draft();
      await click("Request leave");
      expect(container.textContent).toContain("Dates saved.");
      expect(container.textContent).not.toContain("Email accepted");
    }
  );
  it("disables duplicate submission while a single request is in flight", async () => {
    const pending = deferred<any>();
    mock.writes["staffHolidays.create"] = () => pending.promise;
    await render();
    await draft();
    await click("Request leave");
    expect(button("Saving request…").disabled).toBe(true);
    expect(mock.mutations).toHaveLength(1);
    await act(async () =>
      pending.resolve({
        id: 81,
        status: "pending",
        version: 1,
        notificationStatus: "sent",
      })
    );
  });
  it("fails closed when durable session storage cannot save the replay payload", async () => {
    await render();
    await draft();
    const storage = vi
      .spyOn(sessionStorage, "setItem")
      .mockImplementation(() => {
        throw new Error("Storage disabled");
      });
    await click("Request leave");
    expect(mock.mutations).toEqual([]);
    expect(container.textContent).toContain("No request was sent");
    storage.mockRestore();
  });
});

describe("own requests and verified Max approval controls", () => {
  it("opens Max’s pending queue before the new request form and uses plain visible labels", async () => {
    max();
    await render();
    expect(
      mock.hooks.filter(h => h.path === "staffHolidays.list")[0].input
    ).toMatchObject({ scope: "approvals", status: "pending" });
    const headings = Array.from(container.querySelectorAll("h2")).map(
      item => item.textContent
    );
    expect(headings.indexOf("Requests & history")).toBeLessThan(
      headings.indexOf("Request leave")
    );
    expect(container.textContent).not.toMatch(
      /version 4|Request #61|authority|overlay|workspace/i
    );
  });
  it("shows staff only their own requests and never derives approval from admin role", async () => {
    mock.data["staffHolidays.list"].items.push(
      own({ id: 62, requesterId: 10, note: "OTHER SECRET" })
    );
    await render();
    expect(container.textContent).toContain("Private own note");
    expect(container.textContent).not.toContain("OTHER SECRET");
    expect(button("Approve")).toBeUndefined();
    expect(button("Awaiting approval")).toBeUndefined();
    expect(button("Withdraw request")).toBeTruthy();
  });
  it("uses approval scope plus pending status for Max queue, and removes the status for all history", async () => {
    max();
    await render();
    await click("Awaiting approval");
    expect(
      mock.hooks.filter(h => h.path === "staffHolidays.list").at(-1)?.input
    ).toEqual({
      scope: "approvals",
      status: "pending",
      limit: 25,
      cursor: undefined,
    });
    await click("All requests");
    expect(
      mock.hooks.filter(h => h.path === "staffHolidays.list").at(-1)?.input
    ).toEqual({ scope: "approvals", limit: 25, cursor: undefined });
  });
  it.each(["Approve", "Decline"])(
    "sends exact versioned %s input with optional decision note",
    async label => {
      max();
      await render();
      await click("Awaiting approval");
      await change("Decision note (optional)", "Private decision");
      await click(label);
      expect(mock.mutations).toEqual([
        {
          path: "staffHolidays.decide",
          input: {
            id: 61,
            expectedVersion: 4,
            decision: label === "Approve" ? "approved" : "declined",
            decisionNote: "Private decision",
          },
        },
      ]);
    }
  );
  it("does not automatically approve Max’s own request", async () => {
    max();
    await render();
    await click("My requests");
    expect(button("Approve")).toBeTruthy();
    expect(mock.mutations).toEqual([]);
  });
  it("withdraws own pending request with only id and expectedVersion", async () => {
    await render();
    await click("Withdraw request");
    expect(mock.mutations).toEqual([
      { path: "staffHolidays.cancel", input: { id: 61, expectedVersion: 4 } },
    ]);
  });
  it("does not offer staff cancellation of approved requests", async () => {
    mock.data["staffHolidays.list"].items = [own({ status: "approved" })];
    await render();
    expect(button("Withdraw request")).toBeUndefined();
    expect(button("Cancel approved leave")).toBeUndefined();
  });
  it("requires explicit Max confirmation before cancelling approved leave", async () => {
    max();
    mock.reads["staffHolidays.list"] = async () => ({
      actorId: 47,
      items: [own({ status: "approved", requesterId: 47 })],
      nextCursor: null,
    });
    await render();
    await click("Cancel approved leave");
    expect(mock.mutations).toEqual([]);
    await click("Confirm cancel approved leave");
    expect(mock.mutations[0]).toEqual({
      path: "staffHolidays.cancel",
      input: { id: 61, expectedVersion: 4 },
    });
  });
  it("retains a failed decision note and hides stale records after a failed refresh", async () => {
    max();
    mock.errors["staffHolidays.decide"] = new Error("Version changed");
    await render();
    await click("Awaiting approval");
    await change("Decision note (optional)", "Retained reason");
    await click("Decline");
    expect(field("Decision note (optional)").value).toBe("Retained reason");
    expect(container.textContent).toContain("change was not confirmed");
    mock.reads["staffHolidays.list"] = async () => {
      throw new Error("Access revoked");
    };
    await click("Refresh requests");
    expect(container.textContent).not.toContain("Private own note");
    expect(container.textContent).toContain(
      "Previously loaded records are not shown"
    );
  });
  it("retries only the saved notification by request id without recipient or kind", async () => {
    mock.data["staffHolidays.list"].items = [
      own({ notificationStatus: "failed" }),
    ];
    mock.writes["staffHolidays.retryNotification"] = async () => {
      mock.data["staffHolidays.list"].items[0].notificationStatus = "sent";
      return { notificationStatus: "sent" };
    };
    await render();
    const reads = mock.hooks.filter(
      h => h.path === "staffHolidays.list"
    ).length;
    await click("Retry notification email");
    expect(mock.mutations).toEqual([
      { path: "staffHolidays.retryNotification", input: { id: 61 } },
    ]);
    expect(
      mock.hooks.filter(h => h.path === "staffHolidays.list").length
    ).toBeGreaterThan(reads);
    expect(container.textContent).toContain("delivery is not confirmed");
    expect(container.textContent).not.toContain("notification email failed");
    expect(button("Retry notification email")).toBeUndefined();
  });
  it("shows safe manual retry failure and leaves the saved request unchanged", async () => {
    mock.data["staffHolidays.list"].items = [
      own({ notificationStatus: "failed" }),
    ];
    mock.errors["staffHolidays.retryNotification"] = new Error(
      "Old notification window"
    );
    await render();
    await click("Retry notification email");
    expect(container.textContent).toContain("saved request is unchanged");
    expect(container.textContent).toContain("Private own note");
  });
  it("uses the server cursor and does not invent request history pages", async () => {
    mock.data["staffHolidays.list"].nextCursor = 60;
    await render();
    await click("Next request page");
    expect(
      mock.hooks.filter(h => h.path === "staffHolidays.list").at(-1)?.input
        .cursor
    ).toBe(60);
  });
});

describe("fresh authority, loading, account switches and revocation", () => {
  it("does not read private data before context resolves", async () => {
    const pending = deferred<any>();
    mock.reads["staffHolidays.context"] = () => pending.promise;
    await render();
    expect(mock.hooks.map(h => h.path)).toEqual(["staffHolidays.context"]);
    expect(container.querySelector("form")).toBeNull();
    await act(async () => pending.resolve(mock.data["staffHolidays.context"]));
  });
  it("does not trust a context response for another actor", async () => {
    mock.data["staffHolidays.context"].actorId = 99;
    await render();
    expect(container.textContent).toContain("not been verified");
    expect(mock.hooks.map(h => h.path)).not.toContain("staffHolidays.list");
  });
  it("withholds private data and drafts immediately during authentication loading", async () => {
    await render();
    await draft();
    mock.authLoading = true;
    await render();
    expect(container.textContent).not.toContain("Private own note");
    expect(container.querySelector("textarea")).toBeNull();
    expect(sessionStorage.getItem(`${draftPrefix}9`)).toBeNull();
  });
  it("discards the previous actor’s private draft and ignores its late context response", async () => {
    await render();
    await draft();
    const pending = deferred<any>();
    mock.reads["staffHolidays.context"] = () => pending.promise;
    mock.user = { ...mock.user, id: 10 };
    await render();
    expect(container.textContent).not.toContain("Private own note");
    expect(container.querySelector("textarea")).toBeNull();
    expect(sessionStorage.getItem(`${draftPrefix}9`)).toBeNull();
    await act(async () =>
      pending.resolve({
        actorId: 9,
        canRequest: true,
        canApprove: false,
        approverName: "Max Kelly",
      })
    );
    expect(container.querySelector("form")).toBeNull();
  });
  it("removes authority, request notes and drafts after focus revalidation is denied", async () => {
    await render();
    await draft();
    mock.errors["staffHolidays.context"] = new Error("Revoked");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(container.textContent).toContain("requests unavailable");
    expect(container.textContent).not.toContain("Private own note");
    expect(sessionStorage.getItem(`${draftPrefix}9`)).toBeNull();
  });
  it("denies an ordinary agent even when its browser session appears active", async () => {
    mock.user.role = "agent";
    mock.errors["staffHolidays.context"] = new Error("No staff assignment");
    await render();
    expect(container.textContent).toContain("requests unavailable");
    expect(mock.hooks.map(h => h.path)).toEqual(["staffHolidays.context"]);
  });
  it.each(["inactive", "password", "business"])(
    "never mounts private reads for ineligible %s account",
    async kind => {
      if (kind === "inactive") mock.user.isActive = false;
      if (kind === "password") mock.user.mustChangePassword = true;
      if (kind === "business") mock.user.role = "business_staff";
      await render();
      expect(mock.hooks).toEqual([]);
      expect(container.querySelector("form")).toBeNull();
    }
  );
  it("does not render a foreign or failed list response despite matching cached items", async () => {
    mock.data["staffHolidays.list"].actorId = 10;
    await render();
    expect(container.textContent).not.toContain("Private own note");
    expect(container.textContent).toContain("No cached records are shown");
  });
});

describe("public projections and independent legacy overlay", () => {
  function projection(extra: Record<string, any> = {}) {
    return {
      id: 61,
      staffId: 9,
      staffName: "Staff Nine",
      startDate: "2026-12-10",
      endDate: "2026-12-12",
      ...extra,
    };
  }
  it("copies only public calendar fields into a negative read-only virtual event", () => {
    const result = approvedHolidayEvent(
      projection({
        note: "SECRET",
        email: "private@example.test",
        decisionNote: "SECRET2",
      })
    );
    expect(result).toMatchObject({
      id: -61,
      title: "Approved holiday",
      description: null,
      type: "holiday",
      allDay: true,
      recurrenceRule: "none",
      agentFacing: false,
    });
    expect(JSON.stringify(result)).not.toMatch(/SECRET|private@example/);
    expect(result.startDate.getHours()).toBe(0);
    expect(result.endDate.getHours()).toBe(23);
  });
  it("queries selected diary dates and hosts independently and leaks no notes or emails", async () => {
    mock.data["staffHolidays.calendar"].items = [
      projection({
        note: "CAL SECRET",
        decisionNote: "DEC SECRET",
        email: "secret@example.test",
      }),
      projection({ id: 62, staffId: 10, staffName: "Not selected" }),
    ];
    await render(
      React.createElement(ApprovedLeaveBanner, {
        actorId: 9,
        from: "2026-12-10",
        to: "2026-12-16",
        staffIds: [9],
      })
    );
    expect(
      mock.hooks.find(h => h.path === "staffHolidays.calendar")?.input
    ).toEqual({ from: "2026-12-10", to: "2026-12-16", staffIds: [9] });
    expect(container.textContent).toContain("Staff Nine");
    expect(container.textContent).not.toMatch(
      /CAL SECRET|DEC SECRET|secret@example|Not selected/
    );
    expect(mock.mutations).toEqual([]);
  });
  it("limits delegated staff to their own projection even if a response contains another person", async () => {
    mock.user.role = "agent";
    mock.data["staffHolidays.calendar"].items = [
      projection(),
      projection({ id: 62, staffId: 10, staffName: "Foreign staff" }),
    ];
    await render(
      React.createElement(ApprovedLeaveBanner, {
        actorId: 9,
        from: "2026-12-10",
        to: "2026-12-16",
        staffIds: [9],
      })
    );
    expect(container.textContent).toContain("Staff Nine");
    expect(container.textContent).not.toContain("Foreign staff");
  });
  it("does not present projection failures as an empty absence list", async () => {
    mock.errors["staffHolidays.calendar"] = new Error("Projection unavailable");
    await render(
      React.createElement(ApprovedLeaveBanner, {
        actorId: 9,
        from: "2026-12-10",
        to: "2026-12-16",
      })
    );
    expect(container.textContent).toContain(
      "not confirmation that nobody is away"
    );
    expect(container.textContent).not.toContain(
      "No approved leave requests found"
    );
  });
  it("withholds stale projection on changed host selection and ignores the late old response", async () => {
    mock.data["staffHolidays.calendar"].items = [projection()];
    await render(
      React.createElement(ApprovedLeaveBanner, {
        actorId: 9,
        from: "2026-12-10",
        to: "2026-12-16",
        staffIds: [9],
      })
    );
    const pending = deferred<any>();
    mock.reads["staffHolidays.calendar"] = () => pending.promise;
    await render(
      React.createElement(ApprovedLeaveBanner, {
        actorId: 9,
        from: "2026-12-10",
        to: "2026-12-16",
        staffIds: [10],
      })
    );
    expect(container.textContent).not.toContain("Staff Nine");
    expect(container.textContent).toContain("Checking approved leave");
    await act(async () =>
      pending.resolve({ actorId: 9, items: [projection()], truncated: false })
    );
    expect(container.textContent).not.toContain("Staff Nine");
  });
  it("warns when the approved leave projection is truncated", async () => {
    mock.data["staffHolidays.calendar"].truncated = true;
    await render(
      React.createElement(ApprovedLeaveBanner, {
        actorId: 9,
        from: "2026-12-10",
        to: "2026-12-16",
      })
    );
    expect(container.textContent).toContain("first 200");
  });
  async function calendar(holidayFailure = false) {
    mock.reads["staffHolidays.calendar"] = async input => {
      if (holidayFailure) throw new Error("Unavailable");
      return {
        actorId: 9,
        items: [
          projection({
            startDate: input.from,
            endDate: input.from,
            note: "PRIVATE OVERLAY",
            email: "overlay@example.test",
          }),
        ],
        truncated: false,
      };
    };
    const today = new Date();
    mock.data["calendar.list"] = [
      {
        ...approvedHolidayEvent(projection()),
        id: 71,
        title: "Manual legacy holiday",
        startDate: new Date(today.getFullYear(), today.getMonth(), 2),
        endDate: new Date(today.getFullYear(), today.getMonth(), 2, 23, 59, 59),
      },
    ];
    await render(React.createElement(AdminCalendar));
  }
  it("renders a read-only request link with no Edit, Delete or generic cancel for virtual overlay", async () => {
    await calendar();
    const overlay = [...container.querySelectorAll("span")].find(
      item => item.textContent?.trim() === "Staff: Approved holiday"
    );
    expect(overlay).toBeTruthy();
    await act(async () => overlay!.click());
    const detail = container.querySelector('[role="dialog"]')!;
    expect(detail.textContent).toContain("Approved holiday request");
    expect(
      detail.querySelector('a[href="/admin/staff-holidays?requestId=61"]')
    ).toBeTruthy();
    expect(detail.textContent).not.toMatch(
      /Edit|Delete|Cancel Event|PRIVATE OVERLAY|overlay@example/
    );
    expect(mock.mutations).toEqual([]);
    expect(
      mock.hooks.filter(h => h.path === "calendar.attendees" && h.enabled)
    ).toEqual([]);
  });
  // Intentional policy change: legacy calendar entries are not approved requests.
  // Ordinary staff must not edit/delete them or bypass approval through New Event.
  it("keeps legacy manual holidays visible but read-only for ordinary staff", async () => {
    await calendar();
    const manual = [...container.querySelectorAll("span")].find(
      item =>
        item.textContent?.trim() === "Staff: Manual legacy holiday · Legacy"
    );
    expect(manual).toBeTruthy();
    await act(async () => manual!.click());
    expect(button("Edit")).toBeUndefined();
    expect(button("Delete")).toBeUndefined();
    expect(button("Remove legacy entry")).toBeUndefined();
    expect(button("Cancel Event & Notify Agents")).toBeUndefined();
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      "not an approved leave request"
    );
    expect(mock.mutations).toEqual([]);
  });
  it("keeps the normal calendar usable while independently warning about projection failure", async () => {
    await calendar(true);
    expect(container.textContent).toContain("Manual legacy holiday");
    expect(button("New event")).toBeTruthy();
    expect(container.textContent).toContain(
      "Approved leave could not be checked"
    );
    expect(container.textContent).not.toContain("Approved holiday request");
  });
  it("removes approved calendar detail when a fresh projection no longer includes cancelled leave", async () => {
    await calendar();
    const overlay = [...container.querySelectorAll("span")].find(
      item => item.textContent?.trim() === "Staff: Approved holiday"
    );
    await act(async () => overlay!.click());
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    mock.reads["staffHolidays.calendar"] = async () => ({
      actorId: 9,
      items: [],
      truncated: false,
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).not.toContain("Approved holiday request");
    expect(mock.mutations).toEqual([]);
  });
  it.each(["team", "own"])(
    "scopes the real StaffCalls approved-leave banner to %s host selection without a booking mutation",
    async scope => {
      if (scope === "own") mock.user.role = "agent";
      mock.data["staffCalls.context"] = {
        actorId: 9,
        canManage: true,
        canViewTeam: scope === "team",
        reasons: [],
        provider: { connected: true, message: "Connected" },
      };
      mock.data["staffCalls.hosts"] = [
        { id: 9, name: "Host Nine" },
        { id: 10, name: "Host Ten" },
      ];
      mock.data["staffCalls.diary"] = { items: [], nextCursor: null };
      await render(React.createElement(StaffCalls));
      const first = mock.hooks
        .filter(h => h.path === "staffHolidays.calendar")
        .at(-1)!.input;
      expect(first.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(first.to).toBe(first.from);
      if (scope === "own") expect(first.staffIds).toEqual([9]);
      else {
        expect(first.staffIds).toBeUndefined();
        const selected = [...container.querySelectorAll("label")]
          .find(item => item.textContent?.trim() === "Host Ten")!
          .querySelector<HTMLInputElement>("input")!;
        await act(async () => selected.click());
        await flush();
        expect(
          mock.hooks.filter(h => h.path === "staffHolidays.calendar").at(-1)!
            .input.staffIds
        ).toEqual([10]);
      }
      expect(
        container.querySelector(
          `a[href="${scope === "team" ? "/admin" : "/staff"}/holidays"]`
        ) || container.querySelector('a[href="/admin/staff-holidays"]')
      ).toBeTruthy();
      expect(mock.mutations).toEqual([]);
    }
  );
});

function CalendarRoutes() {
  return React.createElement(
    React.Fragment,
    null,
    React.createElement(Link, { href: "/admin/calendar" }, "Team calendar"),
    React.createElement(
      Switch,
      null,
      React.createElement(Route, {
        path: "/admin/calendar",
        component: AdminCalendar,
      }),
      React.createElement(Route, {
        path: "/admin/staff-holidays",
        component: StaffHolidays,
      })
    )
  );
}

async function followLink(label: string) {
  const link = [...container.querySelectorAll<HTMLAnchorElement>("a")].find(
    item => item.textContent?.trim() === label
  );
  expect(link, label).toBeTruthy();
  await act(async () => link!.click());
  await flush();
  await flush();
}

function calendarFixture(extra: Record<string, any> = {}) {
  const today = new Date();
  return {
    ...approvedHolidayEvent({
      id: 61,
      staffId: 9,
      staffName: "Staff Nine",
      startDate: "2026-12-10",
      endDate: "2026-12-12",
    }),
    id: 71,
    title: "Legacy time off",
    startDate: new Date(today.getFullYear(), today.getMonth(), today.getDate()),
    endDate: new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
      23,
      59,
      59
    ),
    ...extra,
  };
}

async function openCalendarItem(title: string) {
  const item = [...container.querySelectorAll("span")].find(
    element => element.textContent?.trim() === title
  );
  expect(item, title).toBeTruthy();
  await act(async () => item!.click());
  await flush();
}

async function expectNoManualLeaveType() {
  const trigger =
    container.querySelector<HTMLButtonElement>('[role="combobox"]');
  expect(trigger).toBeTruthy();
  await act(async () => {
    trigger!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
  });
  await flush();
  const options = [...document.querySelectorAll('[role="option"]')].map(item =>
    item.textContent?.trim()
  );
  expect(options).toEqual(["Company Event", "Task", "Rota"]);
  expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain(
    "Holiday / Leave"
  );
}

describe("calendar leave toolbar and direct request navigation", () => {
  it.each(["staff", "Max"])(
    "groups a primary Request leave beside secondary New event and opens %s's own form",
    async actor => {
      if (actor === "Max") max();
      window.history.replaceState(null, "", "/admin/calendar");
      await render(React.createElement(CalendarRoutes));
      const toolbar = container.querySelector('[role="toolbar"]')!;
      expect(toolbar.getAttribute("aria-label")).toBe("Calendar actions");
      const actions = [...toolbar.querySelectorAll('[data-slot="button"]')];
      expect(actions.map(item => item.textContent?.trim())).toEqual(
        actor === "Max"
          ? ["Request leave", "New event", "Manage leave"]
          : ["Request leave", "New event"]
      );
      expect(actions[0].getAttribute("href")).toBe(
        "/admin/staff-holidays?request=1#request-leave"
      );
      expect(actions[0].className).toContain("bg-primary");
      expect(actions[0].className).not.toContain("underline");
      expect(actions[1].className).toContain("bg-transparent");
      expect(actions[0].parentElement).toBe(actions[1].parentElement);
      expect(toolbar.parentElement?.children).toHaveLength(2);

      await followLink("Request leave");
      expect(window.location.pathname).toBe("/admin/staff-holidays");
      expect(window.location.search).toBe("?request=1");
      expect(container.querySelector("h1")?.textContent).toBe("Request leave");
      expect(container.querySelectorAll("form")).toHaveLength(1);
      const headings = [...container.querySelectorAll("h2")].map(
        item => item.textContent
      );
      expect(headings.indexOf("Request leave")).toBeLessThan(
        headings.indexOf("Requests & history")
      );
      expect(container.querySelector("#request-leave form")).toBeTruthy();
      expect(document.activeElement).toBe(field("Start date"));
      expect(
        mock.hooks.filter(h => h.path === "staffHolidays.list").at(-1)?.input
      ).toMatchObject({ scope: "mine" });
      await draft();
      await click("Request leave");
      expect(Object.keys(mock.mutations[0].input).sort()).toEqual([
        "clientRequestId",
        "endDate",
        "note",
        "startDate",
      ]);
      expect(mock.mutations[0].path).toBe("staffHolidays.create");
      expect(container.textContent).toContain(
        "Once approved, leave appears on the team calendar automatically; do not add it manually."
      );
      expect(mock.mutations.some(item => item.path === "calendar.create")).toBe(
        false
      );
    }
  );

  it("opens Max's default pending queue through Manage leave rather than the request form", async () => {
    max();
    window.history.replaceState(null, "", "/admin/calendar");
    await render(React.createElement(CalendarRoutes));
    await followLink("Manage leave");
    expect(window.location.search).toBe("");
    expect(
      mock.hooks.filter(h => h.path === "staffHolidays.list").at(-1)?.input
    ).toMatchObject({ scope: "approvals", status: "pending" });
    const headings = [...container.querySelectorAll("h2")].map(
      item => item.textContent
    );
    expect(headings.indexOf("Requests & history")).toBeLessThan(
      headings.indexOf("Request leave")
    );
    expect(container.textContent).not.toMatch(
      /authority|projection|version 4/i
    );
  });

  it("does not expose Manage leave from a super-admin role or unresolved context", async () => {
    max();
    const pending = deferred<any>();
    mock.reads["staffHolidays.context"] = () => pending.promise;
    await render(React.createElement(AdminCalendar));
    expect(
      container.querySelector('[role="toolbar"]')?.textContent
    ).not.toContain("Manage leave");
    await act(async () =>
      pending.resolve({
        ...mock.data["staffHolidays.context"],
        canApprove: false,
      })
    );
    await flush();
    expect(
      container.querySelector('[role="toolbar"]')?.textContent
    ).not.toContain("Manage leave");
  });
});

describe("delegated holiday route remains inside the staff workspace", () => {
  it.each(["instructor", "engagement"])(
    "exposes the holiday route to %s without personal-agent navigation",
    async assignment => {
      mock.user.role = "agent";
      mock.data["staffAccess.mine"] = {
        instructor: assignment === "instructor",
        engagement: assignment === "engagement",
        courseIds: assignment === "instructor" ? [1] : [],
        schemaAvailable: true,
      };
      window.history.replaceState(null, "", "/staff/holidays");
      await render(React.createElement(StaffWorkspace));
      expect(container.querySelector('a[href="/staff/holidays"]')).toBeTruthy();
      expect(container.querySelector("form")).toBeTruthy();
      expect(container.querySelector('a[href="/my-bookings"]')).toBeNull();
    }
  );
  it("does not expose holiday navigation or mount the page for a normal unassigned agent", async () => {
    mock.user.role = "agent";
    mock.data["staffAccess.mine"] = {
      instructor: false,
      engagement: false,
      courseIds: [],
      schemaAvailable: true,
    };
    window.history.replaceState(null, "", "/staff/holidays");
    await render(React.createElement(StaffWorkspace));
    expect(container.querySelector('a[href="/staff/holidays"]')).toBeNull();
    expect(container.querySelector("form")).toBeNull();
    expect(mock.hooks.map(h => h.path)).not.toContain("staffHolidays.context");
  });
});

describe("legacy leave actions and ordinary calendar events", () => {
  it("lets freshly verified Max remove legacy leave but never edit or notify cancellation", async () => {
    max();
    mock.data["staffHolidays.calendar"].actorId = 47;
    mock.data["calendar.list"] = [
      calendarFixture({ agentFacing: true, registrationEnabled: true }),
    ];
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    await render(React.createElement(AdminCalendar));
    await openCalendarItem("Staff: Legacy time off · Legacy");
    expect(button("Edit")).toBeUndefined();
    expect(button("Delete")).toBeUndefined();
    expect(button("Cancel Event & Notify Agents")).toBeUndefined();
    expect(button("Remove legacy entry")).toBeTruthy();
    expect(
      mock.hooks.filter(
        item => item.path === "calendar.attendees" && item.enabled
      )
    ).toEqual([]);
    await click("Remove legacy entry");
    expect(confirm).toHaveBeenCalledWith('Delete "Legacy time off · Legacy"?');
    expect(mock.mutations).toEqual([
      { path: "calendar.delete", input: { id: 71 } },
    ]);
  });

  it("hides Max legacy removal while focus authority is unresolved, then after revocation", async () => {
    max();
    mock.data["staffHolidays.calendar"].actorId = 47;
    mock.data["calendar.list"] = [calendarFixture()];
    await render(React.createElement(AdminCalendar));
    await openCalendarItem("Staff: Legacy time off · Legacy");
    expect(button("Remove legacy entry")).toBeTruthy();
    const pending = deferred<any>();
    mock.reads["staffHolidays.context"] = () => pending.promise;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(button("Remove legacy entry")).toBeUndefined();
    expect(
      container.querySelector('[role="toolbar"]')?.textContent
    ).not.toContain("Manage leave");
    await act(async () =>
      pending.resolve({
        ...mock.data["staffHolidays.context"],
        canApprove: false,
      })
    );
    await flush();
    expect(button("Remove legacy entry")).toBeUndefined();
    expect(button("Edit")).toBeUndefined();
    expect(container.textContent).toContain("Legacy time off");
    expect(mock.mutations).toEqual([]);
  });

  it.each(["event", "task", "rota"])(
    "retains Edit/Delete for nonholiday %s and agent notifications for company events",
    async type => {
      mock.data["calendar.list"] = [
        calendarFixture({
          title: "Ordinary calendar item",
          type,
          agentFacing: type === "event",
        }),
      ];
      await render(React.createElement(AdminCalendar));
      await openCalendarItem("Ordinary calendar item");
      expect(button("Edit")).toBeTruthy();
      expect(button("Delete")).toBeTruthy();
      expect(!!button("Cancel Event & Notify Agents")).toBe(type === "event");
      expect(button("Remove legacy entry")).toBeUndefined();
      await click("Edit");
      expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
        "Edit Event"
      );
      expect(button("Save Changes")).toBeTruthy();
      await expectNoManualLeaveType();
    }
  );

  it.each(["staff", "Max"])(
    "does not offer holiday creation through %s's calendar day shortcut",
    async actor => {
      if (actor === "Max") max();
      await render(React.createElement(AdminCalendar));
      const day = container.querySelector('[class*="min-h-[90px]"]');
      expect(day).toBeTruthy();
      await act(async () => (day as HTMLElement).click());
      expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
        "New Event"
      );
      await expectNoManualLeaveType();
      expect(mock.mutations).toEqual([]);
    }
  );
});

describe("approved requests appear automatically in every calendar view", () => {
  function dateToday() {
    const date = new Date();
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
    ].join("-");
  }

  function liveRequests() {
    max();
    const today = dateToday();
    const requests = [
      own({
        id: 61,
        startDate: today,
        endDate: today,
        requesterName: "Approved Person",
        note: "PRIVATE APPROVAL NOTE",
        status: "pending",
      }),
      own({
        id: 62,
        requesterId: 10,
        requesterName: "Pending Person",
        startDate: today,
        endDate: today,
        status: "pending",
      }),
      own({
        id: 63,
        requesterId: 11,
        requesterName: "Declined Person",
        startDate: today,
        endDate: today,
        status: "declined",
      }),
      own({
        id: 64,
        requesterId: 12,
        requesterName: "Cancelled Person",
        startDate: today,
        endDate: today,
        status: "cancelled",
      }),
    ];
    mock.reads["staffHolidays.list"] = async input => ({
      actorId: 47,
      items: requests.filter(
        request =>
          (input.scope === "approvals" || request.requesterId === 47) &&
          (!input.status || request.status === input.status)
      ),
      nextCursor: null,
    });
    // This mirrors the public approved-only endpoint; no UI status inference or
    // manual calendar write is involved in the request lifecycle.
    mock.reads["staffHolidays.calendar"] = async input => ({
      actorId: 47,
      items: requests
        .filter(
          request =>
            request.status === "approved" &&
            request.startDate <= input.to &&
            request.endDate >= input.from
        )
        .map(request => ({
          id: request.id,
          staffId: request.requesterId,
          staffName: request.requesterName,
          startDate: request.startDate,
          endDate: request.endDate,
        })),
      truncated: false,
    });
    mock.writes["staffHolidays.decide"] = async input => {
      const request = requests.find(request => request.id === input.id)!;
      request.status = input.decision;
      request.version += 1;
      return { ...request, notificationStatus: "sent" };
    };
    mock.writes["staffHolidays.cancel"] = async input => {
      const request = requests.find(request => request.id === input.id)!;
      request.status = "cancelled";
      request.version += 1;
      return { ...request, notificationStatus: "sent" };
    };
    return requests;
  }

  async function selectView(view: string) {
    if (view !== "month") await click(view);
  }

  function expectOtherStatusesAbsent() {
    expect(container.textContent).not.toMatch(
      /Pending Person|Declined Person|Cancelled Person|PRIVATE APPROVAL NOTE/
    );
  }

  it.each(["month", "week", "agenda"])(
    "automatically loads newly approved leave on return to %s, then removes cancelled leave without a calendar mutation",
    async view => {
      liveRequests();
      window.history.replaceState(null, "", "/admin/calendar");
      await render(React.createElement(CalendarRoutes));
      await selectView(view);
      expect(container.textContent).not.toContain("Approved holiday");
      expect(container.textContent).not.toContain("Away today:");
      expectOtherStatusesAbsent();

      await followLink("Manage leave");
      const request = container.querySelector(
        '[aria-label="Holiday request #61"]'
      )!;
      const approve = [
        ...request.querySelectorAll<HTMLButtonElement>("button"),
      ].find(item => item.textContent === "Approve")!;
      await act(async () => approve.click());
      await flush();
      const readsBeforeReturn = mock.hooks.filter(
        item => item.path === "staffHolidays.calendar"
      ).length;
      await followLink("Team calendar");
      await selectView(view);
      expect(
        mock.hooks.filter(item => item.path === "staffHolidays.calendar").length
      ).toBeGreaterThan(readsBeforeReturn);
      expect(container.textContent).toContain("Approved holiday");
      expect(container.textContent).toContain("Away today:");
      expect(container.textContent).toContain("Approved Person");
      expectOtherStatusesAbsent();

      if (view === "agenda") {
        const title = [...container.querySelectorAll("p")].find(
          item => item.textContent?.trim() === "Approved holiday"
        )!;
        await act(async () => title.click());
      } else {
        await openCalendarItem("Approved: Approved holiday");
      }
      expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
        "Approved holiday request"
      );
      expect(button("Edit")).toBeUndefined();
      expect(button("Delete")).toBeUndefined();
      expect(button("Remove legacy entry")).toBeUndefined();
      expect(button("Cancel Event & Notify Agents")).toBeUndefined();

      await followLink("Manage leave");
      await click("All requests");
      await click("Cancel approved leave");
      await click("Confirm cancel approved leave");
      await followLink("Team calendar");
      await selectView(view);
      expect(container.textContent).not.toContain("Approved holiday");
      expect(container.textContent).not.toContain("Approved Person");
      expect(container.textContent).not.toContain("Away today:");
      expectOtherStatusesAbsent();
      expect(mock.mutations.map(item => item.path)).toEqual([
        "staffHolidays.decide",
        "staffHolidays.cancel",
      ]);
    }
  );

  it.each(["month", "week", "agenda"])(
    "rechecks current approvals after focus in %s and removes declined or cancelled projections",
    async view => {
      const requests = liveRequests();
      await render(React.createElement(AdminCalendar));
      await selectView(view);
      expect(container.textContent).not.toContain("Approved holiday");
      requests[0].status = "approved";
      await act(async () => window.dispatchEvent(new Event("focus")));
      await flush();
      expect(container.textContent).toContain("Approved holiday");
      expect(container.textContent).toContain("Approved Person");
      expectOtherStatusesAbsent();
      requests[0].status = "cancelled";
      await act(async () => window.dispatchEvent(new Event("focus")));
      await flush();
      expect(container.textContent).not.toContain("Approved holiday");
      expect(container.textContent).not.toContain("Away today:");
      expect(mock.mutations).toEqual([]);
    }
  );
});

describe("New/Edit event types cannot bypass leave approval", () => {
  it.each([
    ["staff", "new"],
    ["staff", "edit"],
    ["Max", "new"],
    ["Max", "edit"],
  ])(
    "offers only ordinary event types to %s in %s mode",
    async (actor, mode) => {
      if (actor === "Max") max();
      mock.data["calendar.list"] = [
        calendarFixture({ type: "event", title: "Company meeting" }),
      ];
      await render(React.createElement(AdminCalendar));
      if (mode === "new") await click("New event");
      else {
        await openCalendarItem("Company meeting");
        await click("Edit");
      }
      await expectNoManualLeaveType();
      expect(mock.mutations).toEqual([]);
    }
  );
});

describe("restored support pale-teal presentation safeguards", () => {
  it("stacks inclusive leave dates while retaining labels, controls and approval actions", async () => {
    max();
    await render();
    expect(container.querySelector(".portal-page")).toBeTruthy();
    expect(container.querySelector(".portal-page-header")).toBeTruthy();
    expect(container.querySelector(".portal-panel")).toBeTruthy();
    const start = field("Start date");
    expect(start.closest(".portal-form-grid")?.className).toContain("sm:grid-cols-2");
    expect(start.className).toContain("max-w-full");
    expect(field("End date (inclusive)")).toBeTruthy();
    expect(button("Approve")).toBeTruthy();
    expect(button("Decline")).toBeTruthy();
    expect(mock.mutations).toEqual([]);
  });
  it("keeps month and week as keyboard-focusable local overflow panels without hiding calendar modes", async () => {
    await render(React.createElement(AdminCalendar));
    let calendar = container.querySelector<HTMLElement>('[aria-label="Scrollable team calendar"]')!;
    expect(calendar.className).toContain("portal-table-scroll");
    expect(calendar.tabIndex).toBe(0);
    expect(calendar.querySelector('[class*="min-w-[720px]"]')).toBeTruthy();
    await click("week");
    calendar = container.querySelector<HTMLElement>('[aria-label="Scrollable team calendar"]')!;
    expect(calendar.className).toContain("overflow-x-auto");
    expect(calendar.querySelector('[class*="min-w-[720px]"]')).toBeTruthy();
    expect(button("month")).toBeTruthy();
    expect(button("agenda")).toBeTruthy();
    expect(container.querySelector('a[href="/admin/staff-holidays?request=1#request-leave"]')).toBeTruthy();
    expect(button("New event")).toBeTruthy();
    expect(mock.mutations).toEqual([]);
  });
  it("parses all 27 support sources and matches the untouched original outside presentation attributes/constants", () => {
    const candidate = path.resolve(import.meta.dirname, "../../../..");
    // Exercise the audit itself: layout changes are permitted, changing access,
    // disabled inheritance, payload, callback or hook order must be detected.
    const fixture = `function Example() {
      const first = api.first.useQuery({ id: actorId }, { enabled: allowed });
      const second = api.second.useMutation();
      return <section>{allowed && <form onSubmit={submit}><fieldset disabled={busy}>
        <input value={draft} onChange={change} />{privateRecord.name}
      </fieldset></form>}</section>;
    }`;
    const contract = supportOperationalContract(fixture, "audit-fixture.tsx");
    expect(supportOperationalContract(fixture.replace("<section>", '<aside className="layout">').replace("</section>", "</aside>"), "audit-fixture.tsx")).toEqual(contract);
    for (const changed of [
      fixture.replace("{allowed &&", "{true &&"),
      fixture.replace("disabled={busy}", "disabled={false}"),
      fixture.replace("onChange={change}", "onChange={ignore}"),
      fixture.replace("{privateRecord.name}", "{otherRecord.name}"),
    ]) {
      const altered = supportOperationalContract(changed, "audit-fixture.tsx");
      expect([
        ...missingSupportContracts(contract.guardedAttributes, altered.guardedAttributes),
        ...missingSupportContracts(contract.outputs, altered.outputs),
      ].length).toBeGreaterThan(0);
    }
    expect(supportOperationalContract(fixture.replace("{ id: actorId }", "{ id: anotherId }"), "audit-fixture.tsx").calls).not.toEqual(contract.calls);
    expect(supportOperationalContract(fixture.replace(
      "const first = api.first.useQuery({ id: actorId }, { enabled: allowed });\n      const second = api.second.useMutation();",
      "const second = api.second.useMutation();\n      const first = api.first.useQuery({ id: actorId }, { enabled: allowed });"
    ), "audit-fixture.tsx").calls).toEqual([...contract.calls].reverse());
    const record = JSON.parse(readFileSync("/home/ubuntu/portal-redesign-recovery/families.json", "utf8"))
      .find((item: { id: string }) => item.id === "support");
    const files = record.changed_files.filter((file: string) => file.endsWith(".tsx"));
    expect(files).toHaveLength(27);
    for (const file of files) {
      const restored = readFileSync(path.join(candidate, file), "utf8");
      const actual = supportOperationalContract(restored, file);
      expect(actual.parseErrors, file).toEqual([]);
      // Keep the untouched-original safeguard and also compare the exact frozen
      // pre-correction source. Presentation regrouping may move a control, but
      // may not change its guards, fieldset/form scope, handler or output.
      for (const baseline of [
        "/home/ubuntu/jlt-booking-portal",
        "/home/ubuntu/portal-layout-correction-20261215/pre-correction-source",
      ]) {
        const original = supportOperationalContract(readFileSync(path.join(baseline, file), "utf8"), file);
        const label = `${file} against ${baseline}`;
        expect(original.parseErrors, label).toEqual([]);
        expect(actual.calls, `${label}: ordered query/mutation calls`).toEqual(original.calls);
        expect(actual.code, `${label}: non-JSX operational logic`).toEqual(original.code);
        expect(missingSupportContracts(original.guardedAttributes, actual.guardedAttributes), `${label}: guarded properties/handlers`).toEqual([]);
        expect(missingSupportContracts(original.outputs, actual.outputs), `${label}: guarded output expressions`).toEqual([]);
        expect(actual.mounts, `${label}: control/component instances and guards`).toEqual(original.mounts);
        expect(actual.stepNumbers, `${label}: presentation step ordinal inventory`).toEqual(original.stepNumbers);
        expect(missingSupportContracts(original.textContent, actual.textContent), `${label}: original warning/output text`).toEqual([]);
      }
    }
  });
});
