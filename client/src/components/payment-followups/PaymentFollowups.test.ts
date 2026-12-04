// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PaymentFollowupDetailResult,
  PaymentFollowupItem,
  PaymentFollowupSaveInput,
} from "@shared/payment-followups";

// This suite must never acquire a real database, even in a configured shell.
const DB_ENV = [
  "DATABASE_URL",
  "DRIZZLE_DATABASE_URL",
  "MYSQL_URL",
  "DB_HOST",
  "TEST_DATABASE_URL",
];
for (const key of DB_ENV) delete process.env[key];

const mocks = vi.hoisted(() => ({
  user: { id: 7, role: "admin" } as { id: number; role: string } | null,
  detailResult: {} as any,
  queueResult: {} as any,
  ownersResult: {} as any,
  listeners: new Set<() => void>(),
  detail: vi.fn(),
  queue: vi.fn(),
  owners: vi.fn(),
  mutation: vi.fn(),
  transport: vi.fn(),
  detailRefetch: vi.fn(),
  queueRefetch: vi.fn(),
  invalidate: vi.fn(),
  invalidateSummaries: vi.fn(),
  lifecycle: [] as string[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mocks.user }),
}));
vi.mock("@/lib/trpc", async () => {
  const React = await import("react");
  const subscribe = (callback: () => void) => {
    mocks.listeners.add(callback);
    return () => {
      mocks.listeners.delete(callback);
    };
  };
  function query(
    kind: "detail" | "queue" | "owners",
    input: unknown,
    options: unknown
  ) {
    mocks[kind](input, options);
    return React.useSyncExternalStore(subscribe, () => mocks[`${kind}Result`]);
  }
  return {
    trpc: {
      useUtils: () => ({
        membershipPayments: {
          followupQueue: { invalidate: mocks.invalidate },
          followupSummaries: { invalidate: mocks.invalidateSummaries },
        },
      }),
      membershipPayments: {
        followupDetail: {
          useQuery: (input: unknown, options: unknown) =>
            query("detail", input, options),
        },
        followupQueue: {
          useQuery: (input: unknown, options: unknown) =>
            query("queue", input, options),
        },
        followupOwners: {
          useQuery: (input: unknown, options: unknown) =>
            query("owners", input, options),
        },
        saveFollowup: {
          useMutation: (options: any) => {
            mocks.mutation(options);
            const [isPending, setPending] = React.useState(false);
            const alive = React.useRef(true);
            React.useEffect(() => {
              alive.current = true;
              return () => {
                alive.current = false;
              };
            }, []);
            return {
              isPending,
              mutateAsync: async (
                input: PaymentFollowupSaveInput,
                callbacks?: any
              ) => {
                // Mirror React Query: hook options fire even for mutateAsync; errors still reject.
                setPending(true);
                let context: unknown;
                let data: unknown;
                let failure: unknown = null;
                try {
                  mocks.lifecycle.push("mutate");
                  context = await options.onMutate?.(input);
                  data = await mocks.transport(input);
                  await options.onSuccess?.(data, input, context, {});
                  await callbacks?.onSuccess?.(data, input, context, {});
                  mocks.lifecycle.push("success");
                  return data;
                } catch (error) {
                  failure = error;
                  await options.onError?.(error, input, context, {});
                  await callbacks?.onError?.(error, input, context, {});
                  mocks.lifecycle.push("error");
                  throw error;
                } finally {
                  await options.onSettled?.(data, failure, input, context, {});
                  await callbacks?.onSettled?.(
                    data,
                    failure,
                    input,
                    context,
                    {}
                  );
                  mocks.lifecycle.push("settled");
                  if (alive.current) setPending(false);
                }
              },
            };
          },
        },
      },
    },
  };
});

import {
  PaymentFollowupPanel,
  PaymentFollowupRowAction,
  PaymentFollowupsQueue,
} from "./PaymentFollowups";

const item: PaymentFollowupItem = {
  userId: 100,
  name: "Agent Example",
  email: "agent@example.test",
  uniqueAgentId: "AG-EXAMPLE",
  outstandingCount: 2,
  outstandingPence: 12000,
  ddIssue: true,
  onboardingDd: false,
  reviewIssue: false,
  lastSyncedAt: "2026-12-04T09:00:00Z",
  version: 2,
  ownerId: 11,
  ownerName: "Chelsea Crosby",
  status: "needs_contact",
  nextAction: "Call about Direct Debit",
  nextFollowUpDate: "2026-12-03",
  promisedDate: null,
  noResponseCount: 0,
  contactCount: 1,
  lastContactAt: "2026-12-02T10:00:00Z",
  lastSummary: "Previous staff note",
  closedAt: null,
  isVirtual: false,
  needsReopen: false,
  isOverdue: true,
  isDueToday: false,
  isEscalated: false,
  canClose: false,
  crmHref: "/crm/agents/100",
};
const owners = [
  { id: 11, name: "Chelsea Crosby", email: "chelsea@example.test" },
  { id: 12, name: "Other Admin", email: "admin@example.test" },
];
function detail(
  overrides: Partial<PaymentFollowupItem> = {}
): PaymentFollowupDetailResult {
  return {
    item: { ...item, ...overrides },
    history: [],
    historyTruncated: false,
    owners: [...owners],
    defaultOwnerId: 11,
    today: "2026-12-04",
  };
}
function result(data: unknown, refetch = mocks.detailRefetch) {
  return { data, isError: false, isFetching: false, isLoading: false, refetch };
}
function updateDetail(data: PaymentFollowupDetailResult) {
  mocks.detailResult = result(data);
  for (const listener of mocks.listeners) listener();
}
function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (failure: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
let root: Root;
let container: HTMLDivElement;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const text = () => document.body.textContent ?? "";
async function render(
  component = React.createElement(PaymentFollowupPanel, { userId: 100 })
) {
  await act(async () => {
    root.render(component);
    await flush();
  });
}
function button(label: string) {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find(element => element.textContent?.trim() === label);
  expect(found, `button ${label}`).toBeTruthy();
  return found!;
}
function field(label: string) {
  const found = [...document.querySelectorAll<HTMLLabelElement>("label")].find(
    element => element.textContent?.trim() === label
  );
  expect(found, `field ${label}`).toBeTruthy();
  return document.getElementById(found!.htmlFor) as
    | HTMLInputElement
    | HTMLTextAreaElement
    | HTMLSelectElement;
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
      element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value
    );
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
    await flush();
  });
}
async function ready() {
  await render();
  await change(
    "Note (internal, required)",
    "Called agent; asked for an update."
  );
  await change("Contact time (your local time)", "2020-01-02T10:30");
}

// Retention deliberately outlives unmounts. Give independent tests independent
// actors without exporting a production-only cache reset API.
let actorId = 1000;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.listeners.clear();
  mocks.lifecycle = [];
  mocks.user = { id: ++actorId, role: "admin" };
  for (const key of DB_ENV) vi.stubEnv(key, undefined);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected network access");
    })
  );
  mocks.detailResult = result(detail());
  mocks.ownersResult = result({ owners, defaultOwnerId: 11 });
  mocks.queueResult = result(
    {
      items: [item],
      total: 30,
      page: 1,
      totalPages: 2,
      counts: {
        all: 30,
        mine: 9,
        today: 2,
        overdue: 10,
        never_contacted: 8,
        escalated: 3,
        closed: 4,
      },
      readAt: new Date(),
    },
    mocks.queueRefetch
  );
  mocks.transport.mockResolvedValue({
    success: true,
    version: 3,
    replayed: false,
  });
  mocks.detailRefetch.mockImplementation(async () => {
    const data = mocks.detailResult.data;
    const next = {
      ...data,
      item: { ...data.item, version: data.item.version + 1 },
    };
    updateDetail(next);
    return mocks.detailResult;
  });
  mocks.invalidate.mockResolvedValue(undefined);
  mocks.invalidateSummaries.mockResolvedValue(undefined);
  mocks.queueRefetch.mockResolvedValue(mocks.queueResult);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await flush();
  });
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  for (const key of DB_ENV) expect(process.env[key]).toBeUndefined();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("payment follow-up case access and drafts", () => {
  it.each(["agent", "staff", "finance", "user"])(
    "does not mount queries for unsupported role %s",
    async role => {
      mocks.user = { id: 7, role };
      await render();
      await render(React.createElement(PaymentFollowupsQueue));
      expect(mocks.detail).not.toHaveBeenCalled();
      expect(mocks.queue).not.toHaveBeenCalled();
    }
  );
  it("handles a missing or malformed detail response without crashing", async () => {
    mocks.detailResult = result({ success: true });
    await render();
    expect(text()).toContain("could not be loaded");
    expect(mocks.transport).not.toHaveBeenCalled();
  });
  it("shows a neutral empty CRM state when there is no actionable case or saved history", async () => {
    mocks.detailResult = {
      ...result(undefined),
      isError: true,
      error: { data: { code: "NOT_FOUND" } },
    };
    await render();
    expect(text()).toContain(
      "No current payment follow-up or previous chase history"
    );
    expect(text()).not.toContain("could not be loaded");
    expect(document.querySelector("form")).toBeNull();
    expect(mocks.transport).not.toHaveBeenCalled();
  });
  it("never describes failed reads or denied access as a clear account", async () => {
    mocks.detailResult = {
      ...result(undefined),
      isError: true,
      error: { data: { code: "FORBIDDEN" } },
    };
    await render();
    expect(text()).toContain("could not be loaded");
    expect(text()).not.toContain("No current payment follow-up");
    expect(mocks.transport).not.toHaveBeenCalled();
  });
  it("shows prominent status, last chase, concerns, owner and internal-only notices", async () => {
    await render();
    expect(text()).toContain("Overdue");
    expect(text()).toContain("£120.00");
    expect(text()).toContain("Direct Debit issue");
    expect(text()).toContain("Last chased");
    expect(text()).toContain("Chelsea Crosby");
    expect(text()).toContain("never agent emails or messages");
    expect(button("Close follow-up").disabled).toBe(true);
    expect(text()).not.toContain("requestId");
  });
  it.each(["matching", "missing", "ambiguous", "partial", "mismatched-id"])(
    "uses only an exact unique confirmed Chelsea default: %s",
    async scenario => {
      const data = detail({
        isVirtual: true,
        version: 0,
        ownerId: null,
        ownerName: null,
      });
      if (scenario === "missing") {
        data.owners = [owners[1]];
        data.defaultOwnerId = null;
      }
      if (scenario === "ambiguous")
        data.owners.push({ id: 15, name: " Chelsea   Crosby ", email: null });
      if (scenario === "partial")
        data.owners = [{ id: 11, name: "Chelsea Crosby Junior", email: null }];
      if (scenario === "mismatched-id") data.defaultOwnerId = 12;
      mocks.detailResult = result(data);
      await render();
      expect(field("Follow-up owner").value).toBe(
        scenario === "matching" ? "11" : ""
      );
      if (scenario !== "matching") expect(text()).toContain("unassigned");
    }
  );
  it("suggests a fresh working date only inside an unsaved editor and never labels it historically overdue", async () => {
    mocks.detailResult = result(
      detail({
        isVirtual: true,
        version: 0,
        nextFollowUpDate: "2001-01-01",
        isOverdue: true,
        isEscalated: true,
      })
    );
    await render();
    expect(text()).not.toContain("Overdue");
    expect(text()).not.toContain("Escalation needed");
    expect(field("Next follow-up date (London, required)").value).toBe(
      "2026-12-07"
    );
    const currentDate = [...document.querySelectorAll("dt")].find(
      node => node.textContent === "Next follow-up"
    )?.nextElementSibling;
    expect(currentDate?.textContent).toBe("Not set");
    expect(mocks.transport).not.toHaveBeenCalled();
  });
  it("suggests working dates on status/promise changes but not when notes change", async () => {
    await render();
    await change("Outcome / status", "awaiting_response");
    expect(field("Next follow-up date (London, required)").value).toBe(
      "2026-12-08"
    );
    await change("Next follow-up date (London, required)", "2026-12-10");
    await change(
      "Note (internal, required)",
      "A note does not reset my selected date"
    );
    expect(field("Next follow-up date (London, required)").value).toBe(
      "2026-12-10"
    );
    await change("Outcome / status", "payment_promised");
    await change("Promised payment date (required)", "2026-12-12");
    expect(field("Next follow-up date (London, required)").value).toBe(
      "2026-12-14"
    );
  });
  it("keeps drafts and expected version on a background detail refresh", async () => {
    await ready();
    await act(async () => {
      updateDetail(
        detail({ version: 9, nextAction: "Another staff member's action" })
      );
      await flush();
    });
    expect(field("Note (internal, required)").value).toContain("Called agent");
    expect(field("Next action (required)").value).toBe(
      "Call about Direct Debit"
    );
    await click("Save contact");
    expect(mocks.transport.mock.calls[0][0].expectedVersion).toBe(2);
  });
  it("renders immutable history with explicit truncation and without internal identifiers", async () => {
    const data = detail();
    data.historyTruncated = true;
    data.history = [
      {
        id: 987,
        userId: 100,
        requestId: "hidden-request-id",
        version: 2,
        actorId: 765,
        actorName: "Staff Person",
        kind: "contact",
        channel: "phone",
        occurredAt: "2026-12-01T10:00:00Z",
        note: "Internal history note",
        status: "awaiting_response",
        ownerId: 99,
        nextAction: "Call again",
        nextFollowUpDate: "2026-12-03",
        promisedDate: null,
        createdAt: "2026-12-01T11:00:00Z",
      },
    ];
    mocks.detailResult = result(data);
    await render();
    expect(text()).toContain("latest 100 entries only");
    expect(text()).toContain("Staff Person");
    expect(text()).toContain("Internal history note");
    expect(text()).toContain("Previous staff owner");
    expect(text()).not.toContain("hidden-request-id");
    expect(
      document.querySelector(
        '[aria-label="Internal follow-up timeline"] textarea'
      )
    ).toBeNull();
  });
});

describe("payment follow-up guarded mutation lifecycle", () => {
  it("validates required notes, actions and contact time before transport", async () => {
    await render();
    await click("Save contact");
    expect(mocks.transport).not.toHaveBeenCalled();
    await change("Note (internal, required)", "Test note");
    await change("Contact time (your local time)", "2099-01-01T12:00");
    await click("Save contact");
    expect(text()).toContain("not in the future");
    expect(mocks.transport).not.toHaveBeenCalled();
    await change("Contact time (your local time)", "2020-01-02T10:30");
    await change("Next action (required)", "");
    await click("Save contact");
    expect(mocks.transport).not.toHaveBeenCalled();
  });
  it("persists the exact contact contract and visible success after callbacks settle", async () => {
    await ready();
    await click("Save contact");
    const payload = mocks.transport.mock.calls[0][0];
    expect(payload).toMatchObject({
      userId: 100,
      expectedVersion: 2,
      kind: "contact",
      status: "needs_contact",
      ownerId: 11,
      channel: "phone",
      note: "Called agent; asked for an update.",
      nextAction: "Call about Direct Debit",
      nextFollowUpDate: "2026-12-03",
      promisedDate: null,
    });
    expect(payload.requestId).toMatch(/^[a-f0-9-]{36}$/);
    expect(new Date(payload.occurredAt).getFullYear()).toBe(2020);
    expect(mocks.mutation).toHaveBeenCalledWith({ retry: false });
    expect(mocks.lifecycle).toEqual(["mutate", "success", "settled"]);
    expect(mocks.invalidate).toHaveBeenCalledOnce();
    expect(mocks.invalidateSummaries).toHaveBeenCalledOnce();
    expect(text()).toContain("Follow-up saved");
    expect(field("Note (internal, required)").value).toBe("");
    expect(text()).not.toContain(payload.requestId);
  });
  it("blocks duplicate submits in the same turn and while pending", async () => {
    const pending = deferred();
    mocks.transport.mockReturnValue(pending.promise);
    await ready();
    await act(async () => {
      const form = field("Note (internal, required)").closest("form")!;
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      await flush();
    });
    expect(mocks.transport).toHaveBeenCalledOnce();
    expect(
      field("Note (internal, required)").closest("fieldset")!.disabled
    ).toBe(true);
    await act(async () => {
      pending.resolve({ success: true, version: 3, replayed: false });
      await flush();
    });
    expect(mocks.lifecycle).toEqual(["mutate", "success", "settled"]);
  });
  it("retains drafts after uncertain errors and retries an identical frozen request", async () => {
    mocks.transport.mockRejectedValueOnce(
      new Error("socket closed with private backend detail")
    );
    await ready();
    await click("Save contact");
    expect(mocks.lifecycle).toEqual(["mutate", "error", "settled"]);
    expect(text()).toContain("could not be confirmed");
    expect(text()).not.toContain("private backend detail");
    expect(field("Note (internal, required)").value).toContain("Called agent");
    expect(
      field("Note (internal, required)").closest("fieldset")!.disabled
    ).toBe(true);
    const first = structuredClone(mocks.transport.mock.calls[0][0]);
    await click("Retry same save");
    expect(mocks.transport).toHaveBeenCalledTimes(2);
    expect(mocks.transport.mock.calls[1][0]).toEqual(first);
    expect(text()).toContain("Follow-up saved");
  });
  it("allows correcting a definitively rejected draft without replaying rejected payloads", async () => {
    mocks.transport.mockRejectedValueOnce({
      data: { code: "BAD_REQUEST" },
      message: "private SQL information",
    });
    await ready();
    await click("Save contact");
    expect(text()).toContain("server rejected");
    expect(text()).not.toContain("private SQL");
    expect(
      field("Note (internal, required)").closest("fieldset")!.disabled
    ).toBe(false);
    const first = mocks.transport.mock.calls[0][0];
    await change("Note (internal, required)", "Corrected note");
    await click("Save contact");
    expect(mocks.transport.mock.calls[1][0].requestId).not.toBe(
      first.requestId
    );
    expect(mocks.transport.mock.calls[1][0].note).toBe("Corrected note");
  });
  it("refreshes version conflicts without overwriting drafts, requires explicit adoption, then uses a new request", async () => {
    mocks.transport.mockRejectedValueOnce({ data: { code: "CONFLICT" } });
    mocks.detailRefetch.mockImplementation(async () => {
      updateDetail(detail({ version: 8, nextAction: "New server plan" }));
      return mocks.detailResult;
    });
    await ready();
    await change("Next action (required)", "My unsaved plan");
    await click("Save contact");
    expect(mocks.detailRefetch).toHaveBeenCalledOnce();
    expect(field("Next action (required)").value).toBe("My unsaved plan");
    expect(field("Note (internal, required)").value).toContain("Called agent");
    await click("Save contact");
    expect(mocks.transport).toHaveBeenCalledOnce();
    await click("Use latest version and keep draft");
    expect(field("Next action (required)").value).toBe("My unsaved plan");
    await click("Save contact");
    expect(mocks.transport.mock.calls[1][0]).toMatchObject({
      expectedVersion: 8,
      nextAction: "My unsaved plan",
    });
    expect(mocks.transport.mock.calls[1][0].requestId).not.toBe(
      mocks.transport.mock.calls[0][0].requestId
    );
  });
  it("keeps a conflict locked when the latest detail cannot load", async () => {
    mocks.transport.mockRejectedValueOnce({ data: { code: "CONFLICT" } });
    mocks.detailRefetch.mockRejectedValue(new Error("offline"));
    await ready();
    await click("Save contact");
    await click("Use latest version and keep draft");
    expect(text()).toContain("could not be loaded");
    expect(mocks.transport).toHaveBeenCalledOnce();
    expect(field("Note (internal, required)").value).toContain("Called agent");
    expect(
      field("Note (internal, required)").closest("fieldset")!.disabled
    ).toBe(true);
  });
  it("distinguishes a committed save from refresh failure and prevents resubmission", async () => {
    mocks.detailRefetch.mockRejectedValue(new Error("offline"));
    await ready();
    await click("Save contact");
    expect(text()).toContain("Follow-up saved");
    expect(text()).toContain("Do not repeat the saved entry");
    expect(text()).not.toContain("Retry same save");
    expect(mocks.transport).toHaveBeenCalledOnce();
    expect(field("Note (internal, required)").value).toBe("");
    await click("Save contact");
    expect(mocks.transport).toHaveBeenCalledOnce();
  });
  it("does not turn confirmed saves into retryable entries when summary invalidation fails", async () => {
    mocks.invalidateSummaries.mockRejectedValue(
      new Error("private metadata failure")
    );
    await ready();
    await click("Save contact");
    expect(mocks.transport).toHaveBeenCalledOnce();
    expect(mocks.invalidate).toHaveBeenCalledOnce();
    expect(mocks.invalidateSummaries).toHaveBeenCalledOnce();
    expect(text()).toContain("Follow-up saved");
    expect(text()).toContain("do not repeat the saved entry");
    expect(text()).not.toContain("Retry same save");
    expect(text()).not.toContain("private metadata failure");
    expect(field("Note (internal, required)").value).toBe("");
  });
  it("rejects detail for a different account rather than showing or saving its history", async () => {
    mocks.detailResult = result(detail({ userId: 999, name: "Wrong account" }));
    await render();
    expect(text()).toContain("could not be loaded");
    expect(text()).not.toContain("Wrong account");
    expect(document.querySelector("form")).toBeNull();
    expect(mocks.transport).not.toHaveBeenCalled();
  });
  it("uses separate required closure reason and never includes contact metadata on closure", async () => {
    mocks.detailResult = result(
      detail({
        canClose: true,
        ddIssue: false,
        outstandingCount: 0,
        outstandingPence: 0,
      })
    );
    await ready();
    await click("Close follow-up");
    await click("Confirm close follow-up");
    expect(mocks.transport).not.toHaveBeenCalled();
    await change(
      "Close reason (internal, required)",
      "Ledger confirmed clear; no Direct Debit concerns."
    );
    await click("Confirm close follow-up");
    expect(mocks.transport.mock.calls[0][0]).toMatchObject({
      kind: "close",
      status: "closed",
      nextAction: "",
      nextFollowUpDate: null,
      promisedDate: null,
      note: "Ledger confirmed clear; no Direct Debit concerns.",
    });
    expect(mocks.transport.mock.calls[0][0]).not.toHaveProperty("channel");
    expect(mocks.transport.mock.calls[0][0]).not.toHaveProperty("occurredAt");
  });
  it("requires explicit reopen when fresh concerns exist, retaining historic context", async () => {
    mocks.detailResult = result(
      detail({ needsReopen: true, status: "needs_contact" })
    );
    await render();
    expect(text()).toContain("New payment concerns");
    expect(document.querySelector("form")).toBeNull();
    await click("Reopen follow-up");
    await change(
      "Reopening note (internal, required)",
      "New Direct Debit issue requires follow-up."
    );
    await click("Save reopened follow-up");
    expect(mocks.transport.mock.calls[0][0]).toMatchObject({
      kind: "reopen",
      status: "needs_contact",
      expectedVersion: 2,
    });
  });
  it("updates a plan without inventing a contact", async () => {
    await ready();
    await click("Update plan only");
    await click("Save plan update");
    expect(mocks.transport.mock.calls[0][0].kind).toBe("update");
    expect(mocks.transport.mock.calls[0][0]).not.toHaveProperty("channel");
    expect(mocks.transport.mock.calls[0][0]).not.toHaveProperty("occurredAt");
  });
  it("isolates drafts and ignores a previous case completion after switching agents", async () => {
    const pending = deferred();
    mocks.transport.mockReturnValue(pending.promise);
    await ready();
    await click("Save contact");
    mocks.detailResult = result(
      detail({ userId: 200, name: "Different Agent", version: 1 })
    );
    await render(React.createElement(PaymentFollowupPanel, { userId: 200 }));
    expect(text()).toContain("Different Agent");
    expect(field("Note (internal, required)").value).toBe("");
    await act(async () => {
      pending.resolve({ success: true, version: 3, replayed: false });
      await flush();
    });
    expect(text()).not.toContain("Follow-up saved");
    expect(mocks.detailRefetch).not.toHaveBeenCalled();
    expect(mocks.invalidate).toHaveBeenCalledOnce();
    expect(mocks.invalidateSummaries).toHaveBeenCalledOnce();
  });
});

describe("payment follow-up saves across CRM section navigation", () => {
  async function leavePanel() {
    await render(React.createElement("p", null, "Other CRM section"));
    expect(
      document.querySelector('[aria-label="Payment follow-up case"]')
    ).toBeNull();
  }
  async function forceSubmit() {
    await act(async () => {
      field("Note (internal, required)")
        .closest("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
      await flush();
    });
  }
  function expectLockedDraft(note = "Called agent; asked for an update.") {
    expect(field("Note (internal, required)").value).toBe(note);
    expect(
      field("Note (internal, required)").closest("fieldset")!.disabled
    ).toBe(true);
  }

  it("restores a pending draft on remount, blocks parallel saves and adopts the original success", async () => {
    const pending = deferred();
    mocks.transport.mockReturnValueOnce(pending.promise);
    await ready();
    await change("Next action (required)", "Retained next action");
    await click("Save contact");
    await leavePanel();
    // A fresh read may have advanced, but must not replace the pending draft.
    mocks.detailResult = result(
      detail({ version: 7, nextAction: "Server action" })
    );
    await render();
    expectLockedDraft();
    expect(field("Next action (required)").value).toBe("Retained next action");
    expect(field("Contact time (your local time)").value).toBe(
      "2020-01-02T10:30"
    );
    expect(text()).toContain("Saving…");
    expect(text()).not.toContain("Retry same save");
    await forceSubmit();
    expect(mocks.transport).toHaveBeenCalledOnce();
    expect(text()).not.toContain("Follow-up saved");
    await act(async () => {
      pending.resolve({ success: true, version: 3, replayed: false });
      await flush();
    });
    expect(text()).toContain("Follow-up saved");
    expect(field("Note (internal, required)").value).toBe("");
    expect(
      field("Note (internal, required)").closest("fieldset")!.disabled
    ).toBe(false);
    expect(mocks.detailRefetch).toHaveBeenCalledOnce();
    expect(mocks.invalidate).toHaveBeenCalledOnce();
    expect(mocks.transport).toHaveBeenCalledOnce();
  });

  it("settles an unmounted original promise as uncertain and retries the identical UUID and complete payload", async () => {
    const pending = deferred();
    mocks.transport.mockReturnValueOnce(pending.promise);
    await ready();
    await change("Contact method", "whatsapp");
    await change("Outcome / status", "payment_promised");
    await change("Promised payment date (required)", "2026-12-14");
    await change("Follow-up owner", "12");
    await change("Next action (required)", "  Review the promised payment  ");
    await change(
      "Note (internal, required)",
      "  Exact original draft with whitespace  "
    );
    await click("Save contact");
    const first = structuredClone(mocks.transport.mock.calls[0][0]);
    await leavePanel();
    await act(async () => {
      pending.reject(new Error("private transport details"));
      await flush();
    });
    mocks.detailResult = result(
      detail({ version: 8, nextAction: "Newer server plan" })
    );
    await render();
    expectLockedDraft("  Exact original draft with whitespace  ");
    expect(field("Next action (required)").value).toBe(
      "  Review the promised payment  "
    );
    expect(field("Contact method").value).toBe("whatsapp");
    expect(field("Follow-up owner").value).toBe("12");
    expect(field("Outcome / status").value).toBe("payment_promised");
    expect(field("Promised payment date (required)").value).toBe("2026-12-14");
    expect(text()).toContain("could not be confirmed");
    expect(text()).not.toContain("private transport details");
    expect(text()).not.toContain("Follow-up saved");
    await forceSubmit();
    expect(mocks.transport).toHaveBeenCalledOnce();
    await click("Retry same save");
    expect(mocks.transport).toHaveBeenCalledTimes(2);
    expect(mocks.transport.mock.calls[1][0]).toEqual(first);
    expect(first.expectedVersion).toBe(2);
    expect(text()).toContain("Follow-up saved");
  });

  it("keeps an already-uncertain close reason and entry type across unmounts and retries only that close", async () => {
    mocks.detailResult = result(
      detail({
        canClose: true,
        ddIssue: false,
        outstandingCount: 0,
        outstandingPence: 0,
      })
    );
    mocks.transport.mockRejectedValueOnce(new Error("offline"));
    await render();
    await click("Close follow-up");
    await change(
      "Close reason (internal, required)",
      "Confirmed clear; close internal case."
    );
    await click("Confirm close follow-up");
    const first = structuredClone(mocks.transport.mock.calls[0][0]);
    await leavePanel();
    await render();
    expect(field("Close reason (internal, required)").value).toBe(
      "Confirmed clear; close internal case."
    );
    expect(
      field("Close reason (internal, required)").closest("fieldset")!.disabled
    ).toBe(true);
    expect(text()).toContain("could not be confirmed");
    const retry = deferred();
    mocks.transport.mockReturnValueOnce(retry.promise);
    await click("Retry same save");
    await leavePanel();
    await render();
    expect(text()).toContain("Saving…");
    expect(text()).not.toContain("Retry same save");
    expect(mocks.transport).toHaveBeenCalledTimes(2);
    expect(mocks.transport.mock.calls[1][0]).toEqual(first);
    await act(async () => {
      retry.resolve({ success: true, version: 3, replayed: true });
      await flush();
    });
    expect(text()).toContain("Follow-up saved");
    expect(text()).not.toContain("Retry same save");
  });

  it("records original uncertainty after remount without inventing success from a newer detail read", async () => {
    const pending = deferred();
    mocks.transport.mockReturnValueOnce(pending.promise);
    await ready();
    await click("Save contact");
    const first = structuredClone(mocks.transport.mock.calls[0][0]);
    await leavePanel();
    mocks.detailResult = result(
      detail({ version: 3, lastSummary: first.note, contactCount: 2 })
    );
    await render();
    expectLockedDraft();
    await act(async () => {
      pending.reject(new Error("connection lost after send"));
      await flush();
    });
    expect(text()).toContain("could not be confirmed");
    expect(text()).not.toContain("Follow-up saved");
    expectLockedDraft();
    await click("Retry same save");
    expect(mocks.transport.mock.calls[1][0]).toEqual(first);
    expect(text()).toContain("Follow-up saved");
  });

  it("clears the committed note when the original request succeeds while unmounted", async () => {
    const pending = deferred();
    mocks.transport.mockReturnValueOnce(pending.promise);
    await ready();
    await click("Save contact");
    await leavePanel();
    await act(async () => {
      pending.resolve({ success: true, version: 3, replayed: false });
      await flush();
    });
    expect(mocks.detailRefetch).not.toHaveBeenCalled();
    await render();
    expect(field("Note (internal, required)").value).toBe("");
    expect(text()).not.toContain("Retry same save");
    await forceSubmit();
    expect(mocks.transport).toHaveBeenCalledOnce();
  });

  it("keeps a conflict draft after unmounted rejection until latest-version adoption, then creates a new request", async () => {
    const pending = deferred();
    mocks.transport.mockReturnValueOnce(pending.promise);
    await ready();
    await change("Next action (required)", "Keep my conflict plan");
    await click("Save contact");
    const first = mocks.transport.mock.calls[0][0];
    await leavePanel();
    await act(async () => {
      pending.reject({ data: { code: "CONFLICT" } });
      await flush();
    });
    mocks.detailResult = result(
      detail({ version: 8, nextAction: "Different plan" })
    );
    await render();
    expectLockedDraft();
    expect(field("Next action (required)").value).toBe("Keep my conflict plan");
    expect(text()).not.toContain("Retry same save");
    await forceSubmit();
    expect(mocks.transport).toHaveBeenCalledOnce();
    await click("Use latest version and keep draft");
    await click("Save contact");
    expect(mocks.transport.mock.calls[1][0]).toMatchObject({
      expectedVersion: 9,
      nextAction: "Keep my conflict plan",
      note: first.note,
    });
    expect(mocks.transport.mock.calls[1][0].requestId).not.toBe(
      first.requestId
    );
  });

  it("unlocks and keeps the remounted draft only after a definitive original rejection", async () => {
    const pending = deferred();
    mocks.transport.mockReturnValueOnce(pending.promise);
    await ready();
    await click("Save contact");
    const first = mocks.transport.mock.calls[0][0];
    await leavePanel();
    await render();
    expectLockedDraft();
    await act(async () => {
      pending.reject({ data: { code: "BAD_REQUEST" } });
      await flush();
    });
    expect(text()).toContain("server rejected");
    expect(text()).not.toContain("Retry same save");
    expect(field("Note (internal, required)").value).toBe(first.note);
    expect(
      field("Note (internal, required)").closest("fieldset")!.disabled
    ).toBe(false);
    await change(
      "Note (internal, required)",
      "Corrected after original rejection"
    );
    await click("Save contact");
    expect(mocks.transport.mock.calls[1][0].requestId).not.toBe(
      first.requestId
    );
  });

  it.each(["another actor", "another role", "logged out"])(
    "does not expose a retained note to %s or apply its original completion there",
    async boundary => {
      const originalActor = { ...mocks.user! };
      const pending = deferred();
      mocks.transport.mockReturnValueOnce(pending.promise);
      await ready();
      await change("Note (internal, required)", "Private original actor draft");
      await click("Save contact");
      await leavePanel();
      mocks.user =
        boundary === "logged out"
          ? null
          : boundary === "another role"
            ? { ...originalActor, role: "super_admin" }
            : { id: originalActor.id + 10000, role: "admin" };
      await render();
      expect(text()).not.toContain("Private original actor draft");
      expect(text()).not.toContain("Saving…");
      if (boundary !== "logged out")
        expect(field("Note (internal, required)").value).toBe("");
      await act(async () => {
        pending.reject(new Error("connection lost"));
        await flush();
      });
      expect(text()).not.toContain("could not be confirmed");
      expect(text()).not.toContain("Private original actor draft");
      expect(mocks.detailRefetch).not.toHaveBeenCalled();
      mocks.user = originalActor;
      await render();
      expectLockedDraft("Private original actor draft");
      await click("Retry same save");
      expect(mocks.transport.mock.calls[1][0]).toEqual(
        mocks.transport.mock.calls[0][0]
      );
    }
  );

  it("shares an uncertain save between the queue and CRM without browser storage", async () => {
    const localWrite = vi.spyOn(window.localStorage, "setItem");
    const sessionWrite = vi.spyOn(window.sessionStorage, "setItem");
    try {
      mocks.transport.mockRejectedValueOnce(new Error("connection lost"));
      await render(React.createElement(PaymentFollowupsQueue));
      await click("Log contact");
      await change("Note (internal, required)", "Queue draft retained in CRM");
      await change("Contact time (your local time)", "2020-01-02T10:30");
      await click("Save contact");
      const first = structuredClone(mocks.transport.mock.calls[0][0]);
      await leavePanel();
      await render();
      expectLockedDraft("Queue draft retained in CRM");
      expect(text()).toContain("could not be confirmed");
      await click("Retry same save");
      expect(mocks.transport.mock.calls[1][0]).toEqual(first);
      expect(localWrite).not.toHaveBeenCalled();
      expect(sessionWrite).not.toHaveBeenCalled();
    } finally {
      localWrite.mockRestore();
      sessionWrite.mockRestore();
    }
  });
});

describe("original issue row action reuses the retained CRM editor", () => {
  const row = () =>
    React.createElement(PaymentFollowupRowAction, {
      userId: 100,
      name: "Agent Example",
    });
  it("loads no case until Log chase and omits only the duplicate inline financial summary", async () => {
    await render(row());
    expect(mocks.detail).not.toHaveBeenCalled();
    expect(mocks.queue).not.toHaveBeenCalled();
    await click("Log chase");
    expect(mocks.detail.mock.lastCall?.[0]).toEqual({ userId: 100 });
    expect(text()).toContain("Previous staff note");
    expect(text()).not.toContain("£120.00");
    await click("Close panel");
    await render();
    expect(text()).toContain("£120.00");
  });
  it("keeps inline NOT_FOUND neutral without claiming no history while retaining the CRM empty state", async () => {
    mocks.detailResult = {
      ...result(undefined),
      isError: true,
      error: { data: { code: "NOT_FOUND" } },
    };
    await render(row());
    await click("Log chase");
    expect(text()).toContain("Payment follow-up could not be loaded");
    expect(text()).not.toContain(
      "No current payment follow-up or previous chase history"
    );
    expect(button("Retry loading case")).toBeDefined();
  });
  it("keeps pending/uncertain dialog dismissal locked and replays the exact UUID after row unmount via CRM", async () => {
    const pending = deferred();
    mocks.transport.mockReturnValueOnce(pending.promise);
    await render(row());
    await click("Log chase");
    await change("Note (internal, required)", "Inline draft retained in CRM");
    await change("Contact time (your local time)", "2020-01-02T10:30");
    await click("Save contact");
    expect(button("Close panel").disabled).toBe(true);
    const original = structuredClone(mocks.transport.mock.calls[0][0]);
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await flush();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await render(React.createElement("p", null, "Page changed"));
    await act(async () => {
      pending.reject(new Error("offline"));
      await flush();
    });
    await render(row());
    await click("Log chase");
    expect(button("Close panel").disabled).toBe(true);
    expect(text()).toContain("could not be confirmed");
    await render();
    expect(field("Note (internal, required)").value).toBe(
      "Inline draft retained in CRM"
    );
    await click("Retry same save");
    expect(mocks.transport.mock.calls[1][0]).toEqual(original);
    expect(mocks.queue).not.toHaveBeenCalled();
  });
});

describe("server-backed payment follow-up queue", () => {
  it("uses server totals and passes view/search/owner/page filters rather than filtering current rows", async () => {
    await render(React.createElement(PaymentFollowupsQueue));
    expect(text()).toContain("All open (30)");
    expect(text()).toContain("Overdue (10)");
    expect(text()).toContain("Page 1 of 2");
    await click("Next page");
    expect(mocks.queue.mock.lastCall?.[0].page).toBe(2);
    await click("Overdue (10)");
    expect(mocks.queue.mock.lastCall?.[0]).toMatchObject({
      view: "overdue",
      page: 1,
    });
    await change("Filter by owner", "12");
    expect(mocks.queue.mock.lastCall?.[0].ownerId).toBe(12);
    await change("Find an agent", "  Example  ");
    await click("Search");
    expect(mocks.queue.mock.lastCall?.[0]).toMatchObject({
      search: "Example",
      ownerId: 12,
      page: 1,
      pageSize: 25,
    });
    expect(text()).toContain("Agent Example");
  });
  it("opens the inline panel in a dialog and guards dismissal while a save is uncertain", async () => {
    mocks.transport.mockRejectedValue(new Error("connection lost"));
    await render(React.createElement(PaymentFollowupsQueue));
    await click("Log contact");
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    await change("Note (internal, required)", "Called via queue");
    await change("Contact time (your local time)", "2020-01-02T10:30");
    await click("Save contact");
    expect(button("Close panel").disabled).toBe(true);
    expect(text()).toContain("Retry same save");
  });
  it("handles unavailable, loading and empty results without exposing raw errors", async () => {
    mocks.queueResult = result({ success: true });
    await render(React.createElement(PaymentFollowupsQueue));
    expect(text()).toContain("queue is unavailable");
    await act(async () => {
      mocks.queueResult = {
        ...mocks.queueResult,
        data: undefined,
        isLoading: true,
      };
      for (const listener of mocks.listeners) listener();
      await flush();
    });
    expect(text()).toContain("Loading follow-ups");
    await act(async () => {
      mocks.queueResult = result(
        { items: [], total: 0, page: 1, totalPages: 0, counts: {} },
        mocks.queueRefetch
      );
      for (const listener of mocks.listeners) listener();
      await flush();
    });
    expect(text()).toContain("No follow-ups match");
    expect(button("Next page").disabled).toBe(true);
  });
});

describe("payment follow-up queue support diagnostics", () => {
  it.each(["COLLATION", "SCHEMA", "QUERY_SYNTAX", "CONNECTION", "UNKNOWN"])(
    "shows only the allowlisted %s code, never surrounding server details",
    async suffix => {
      mocks.queueResult = {
        ...mocks.queueResult,
        isError: true,
        error: {
          message: `private SQL token secret@example.test PF_QUEUE_${suffix} internal query`,
        },
      };
      await render(React.createElement(PaymentFollowupsQueue));
      expect(text()).toContain(`Support code: PF_QUEUE_${suffix}`);
      expect(text()).toContain("Any displayed results may be out of date");
      expect(text()).not.toContain("private SQL");
      expect(text()).not.toContain("secret@example.test");
      expect(text()).not.toContain("internal query");
      expect(mocks.transport).not.toHaveBeenCalled();
    }
  );
  it.each([
    "PF_QUEUE_SECRET",
    "PF_QUEUE_COLLATION_PRIVATE",
    "sql://private-host/token",
  ])("does not display unrecognised error text %s", async message => {
    mocks.queueResult = {
      ...mocks.queueResult,
      isError: true,
      error: { message },
    };
    await render(React.createElement(PaymentFollowupsQueue));
    expect(text()).not.toContain("Support code:");
    expect(text()).not.toContain(message);
  });
  it("does not show a historical error code after a successful read", async () => {
    mocks.queueResult = {
      ...mocks.queueResult,
      error: { message: "PF_QUEUE_COLLATION" },
    };
    await render(React.createElement(PaymentFollowupsQueue));
    expect(text()).not.toContain("Support code:");
    expect(text()).toContain("Agent Example");
  });
});
