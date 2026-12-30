// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AppRouter } from "../../../../server/routers";
import { sanitizeReadOnlyResult } from "../../../../server/read-only-account";
import { trpc } from "@/lib/trpc";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import {
  PRECHECK_FRESH_MS,
  precheckDisplay,
  type PrecheckView,
  type PrecheckWrite,
} from "@shared/commission-precheck";
import {
  CommissionPrecheck,
  CommissionPrecheckFilters,
  precheckMatchesFilter,
  useCommissionPrechecks,
  type PrecheckFilter,
} from "./CommissionPrecheck";
import CommissionDue from "@/pages/admin/CommissionDue";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = "2026-12-11T12:00:00.000Z";
const TOKEN = "a".repeat(64);
const actor = {
  id: 9,
  role: "admin",
  isActive: true,
  mustChangePassword: false,
  readOnly: false,
  name: "Reviewer Nine",
  portalStatus: "active",
};
function row(
  id = 41,
  status: PrecheckWrite["precheck_status"] = "ready",
  extra: Partial<PrecheckView> = {}
): PrecheckView {
  const record = {
    bookingId: id,
    revision: 1,
    status,
    note: `Note for ${id}`,
    ptsSummary: "Net total reviewed",
    checkedAt: NOW,
    ptsObservedAt: status === "ready" ? NOW : null,
    receivedAt: NOW,
    checkedBy: "Reviewer Nine",
    actorKind: "staff" as const,
    sourceFingerprint: TOKEN,
  };
  return {
    bookingId: id,
    revision: 1,
    sourceFingerprint: TOKEN,
    orbitRevision: "orbit-1",
    ptsRef: "PTS41",
    orbitRef: "ORB41",
    record,
    ...precheckDisplay(record, TOKEN, new Date(NOW)),
    ...extra,
  };
}
function missing(id = 41): PrecheckView {
  return row(id, "unchecked", {
    revision: 0,
    record: null,
    displayStatus: "unchecked",
  });
}
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (failure: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { resolve, reject, promise };
}
function transport() {
  const t = {
    actor: { ...actor } as any,
    rows: [row()],
    responseActor: undefined as number | undefined,
    calls: [] as { path: string; type: string; input: any; actorId: number }[],
    readers: {} as Record<
      string,
      ((input: any, owner: number) => unknown | Promise<unknown>) | undefined
    >,
    error: {} as Record<string, string>,
    key: { configured: false, createdAt: null, prefix: null } as any,
    secret: {
      apiKey: "PRIVATE-ONE-TIME-KEY",
      createdAt: NOW,
      prefix: "precheck_test",
    },
    bookings: [
      {
        id: 41,
        clientName: "Existing Booking",
        agentName: "Existing Agent",
        currentStage: "Commission Due",
        departureDate: new Date("2026-12-01"),
        finalSupplierPaymentDate: new Date("2026-12-02"),
        createdAt: new Date("2026-11-01"),
        expectedCommission: "80",
        topdogRef: "ORB41",
        ptsRef: "PTS41",
        inContract: true,
        inContractHold: true,
        commissionPreAuthorised: true,
        hasOutstandingRefund: true,
        hasOutstandingAmendment: true,
        hasOutstandingReimbursement: true,
      },
    ],
  };
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        const owner = t.actor?.id;
        t.calls.push({
          path: op.path,
          type: op.type,
          input: op.input,
          actorId: owner,
        });
        const value = async () => {
          if (t.readers[op.path]) return t.readers[op.path]!(op.input, owner);
          if (t.error[op.path])
            throw TRPCClientError.from({
              error: {
                code: -32009,
                message: t.error[op.path],
                data: {
                  code:
                    t.error[op.path] === "REVISION_CONFLICT"
                      ? "CONFLICT"
                      : "INTERNAL_SERVER_ERROR",
                  httpStatus: 409,
                },
              },
            });
          if (op.path === "auth.me") return t.actor;
          if (op.path === "commissionDue.list") return t.bookings;
          if (op.path === "commissionDue.prechecks")
            return {
              actorId: t.responseActor ?? owner,
              asOf: NOW,
              rows: t.rows,
            };
          if (op.path === "commissionDue.precheckKeyStatus") return t.key;
          if (op.path === "commissionDue.rotatePrecheckKey") return t.secret;
          if (op.path === "commissionDue.savePrecheck") {
            const write = op.input as PrecheckWrite;
            const before = t.rows.find(
              item => item.bookingId === write.booking_id
            )!;
            const record = {
              bookingId: before.bookingId,
              revision: before.revision + 1,
              status: write.precheck_status,
              note: write.precheck_note,
              ptsSummary: write.precheck_pts_summary ?? null,
              checkedAt: write.precheck_checked_at,
              ptsObservedAt: write.precheck_pts_observed_at ?? null,
              receivedAt: NOW,
              checkedBy: "Reviewer Nine",
              actorKind: "staff" as const,
              sourceFingerprint: write.source_token,
            };
            const saved = {
              ...before,
              revision: record.revision,
              record,
              ...precheckDisplay(
                record,
                before.sourceFingerprint,
                new Date(NOW)
              ),
            };
            t.rows = t.rows.map(item =>
              item.bookingId === saved.bookingId ? saved : item
            );
            return { actorId: owner, row: saved };
          }
          throw new Error(`Unexpected RPC: ${op.path}`);
        };
        Promise.resolve()
          .then(value)
          .then(
            data => {
              observer.next({ result: { data } });
              observer.complete();
            },
            error => observer.error(TRPCClientError.from(error))
          );
        return () => {};
      });
  return Object.assign(t, { client: trpc.createClient({ links: [link] }) });
}
function Queue({ ids }: { ids: number[] }) {
  const checks = useCommissionPrechecks(ids);
  const [filter, setFilter] = React.useState<PrecheckFilter>("all");
  return React.createElement(
    React.Fragment,
    null,
    React.createElement(CommissionPrecheckFilters, {
      checks,
      bookingIds: ids,
      value: filter,
      onChange: setFilter,
    }),
    React.createElement(
      "button",
      { onClick: () => void checks.refresh() },
      "Refresh metadata"
    ),
    ...Array.from(new Set(ids))
      .filter(id => precheckMatchesFilter(checks.byId.get(id), filter))
      .map(id =>
        React.createElement(CommissionPrecheck, {
          key: id,
          checks,
          bookingId: id,
        })
      )
  );
}
let root: Root;
let host: HTMLElement;
let query: QueryClient;
let t: ReturnType<typeof transport>;
let locked: boolean;
let ids: number[];
let page: boolean;
let allowedFinancialMutations: string[];
const network = vi.fn(() => {
  throw new Error("Live network forbidden");
});
function tree() {
  return React.createElement(
    trpc.Provider,
    { client: t.client, queryClient: query },
    React.createElement(
      QueryClientProvider,
      { client: query },
      React.createElement(
        PortalSessionContext.Provider,
        { value: { locked, retainedUser: locked ? t.actor : null } },
        page
          ? React.createElement(CommissionDue)
          : React.createElement(Queue, { ids })
      )
    )
  );
}
async function flush(action: () => void = () => {}) {
  await act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 12));
  });
}
async function render() {
  await flush(() => root.render(tree()));
  await flush();
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 40 && !condition(); i++) await flush();
  expect(condition()).toBe(true);
}
function text() {
  return document.body.textContent ?? "";
}
function button(label: string, scope: ParentNode = document) {
  const found = Array.from(
    scope.querySelectorAll<HTMLButtonElement>("button")
  ).find(node => node.textContent?.trim() === label);
  expect(found, label).toBeTruthy();
  return found!;
}
async function click(label: string, scope: ParentNode = document) {
  await flush(() => button(label, scope).click());
}
async function input(node: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await flush(() => {
    const prototype = node instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function booking(id: number, clientName: string, patch: Partial<typeof t.bookings[number]> = {}) {
  return {
    ...t.bookings[0],
    id,
    clientName,
    topdogRef: `ORB${id}`,
    ptsRef: `PTS${id}`,
    commissionPreAuthorised: false,
    inContractHold: false,
    ...patch,
  };
}
function shownIds() {
  return Array.from(host.querySelectorAll('a[href^="/bookings/"]'))
    .map(node => Number(node.getAttribute("href")!.split("/").pop()));
}
function readyFilter() {
  const scope = host.querySelector('[aria-label="Commission precheck filters"]')!;
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find(node => /^Ready\s+\d+$/.test(node.textContent?.trim() ?? ""));
  expect(found).toBeTruthy();
  return found!;
}
function expectReadySelected() {
  expect(readyFilter().getAttribute("aria-pressed")).toBe("true");
}
async function confirmMove(id = 41, vat = "") {
  const card = host.querySelector(`a[href="/bookings/${id}"]`)!.closest(".portal-panel")!;
  await click("Mark Claimable", card);
  const dialog = document.querySelector('[role="dialog"]')!;
  // Preserve the real outstanding-item protection before permitting the synthetic write.
  await click("Confirm & Mark Claimable", dialog);
  expect(mutations()).toEqual([]);
  expect(dialog.textContent).toContain("Outstanding items on this booking");
  await input(dialog.querySelector<HTMLInputElement>('input[type="number"]')!, vat);
  await flush(() => dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await click("Confirm & Mark Claimable", dialog);
}
function field(label: string) {
  const node = Array.from(host.querySelectorAll("label"))
    .find(node => node.textContent?.startsWith(label))
    ?.querySelector<HTMLInputElement | HTMLSelectElement>("input,select");
  expect(node, label).toBeTruthy();
  return node!;
}
async function change(label: string, value: string) {
  const node = field(label);
  await flush(() => {
    const prototype =
      node instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(
      new Event(node instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
  });
}
async function identity(next: any) {
  t.actor = next;
  await flush(() =>
    query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), next)
  );
}
function reads() {
  return t.calls.filter(call => call.path === "commissionDue.prechecks");
}
function saves() {
  return t.calls.filter(call => call.path === "commissionDue.savePrecheck");
}
function mutations() {
  return t.calls.filter(call => call.type === "mutation");
}
function check(id = 41) {
  return host.querySelector<HTMLElement>(
    `[aria-label="Commission precheck for booking ${id}"]`
  );
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  vi.stubGlobal("fetch", network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        throw new Error("Live XHR forbidden");
      }
    }
  );
  t = transport();
  ids = [41];
  page = false;
  locked = false;
  allowedFinancialMutations = [];
  query = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: Infinity,
      },
      mutations: { retry: false },
    },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  query.clear();
  host.remove();
  expect(network).not.toHaveBeenCalled();
  expect(
    mutations().every(call =>
      [
        "commissionDue.savePrecheck",
        "commissionDue.rotatePrecheckKey",
        ...allowedFinancialMutations,
      ].includes(call.path)
    )
  ).toBe(true);
  expect(
    query
      .getQueryCache()
      .getAll()
      .some(item => JSON.stringify(item.queryKey).includes("precheck"))
  ).toBe(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("private commission advice UI", () => {
  it("keeps the responsive review page, labelled editor and bounded key confirmation presentation-only", async () => {
    page = true;
    t.actor = { ...actor, role: "super_admin" };
    await render();
    expect(host.querySelector(".portal-page")).not.toBeNull();
    expect(host.querySelector(".portal-page-header")).not.toBeNull();
    expect(host.querySelector(".portal-filters")).not.toBeNull();
    expect(host.querySelector('label[for="commission-due-search"]')?.textContent).toContain("Search commission files");
    expect(check()!.classList.contains("portal-panel")).toBe(true);
    expect(button("Auto-Claim").disabled).toBe(true);
    await click("Edit precheck");
    expect(check()!.querySelector(".portal-form-grid")).not.toBeNull();
    expect(check()!.querySelector(".portal-action-row")).not.toBeNull();
    expect(field("Status").classList.contains("h-10")).toBe(true);
    expect(field("Note").getAttribute("maxLength")).toBe("240");
    expect(field("PTS summary").getAttribute("maxLength")).toBe("240");
    await click("Bot connection");
    await click("Create bot key");
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.classList.contains("max-h-[calc(100dvh-2rem)]")).toBe(true);
    expect(dialog?.classList.contains("overflow-y-auto")).toBe(true);
    expect(dialog?.querySelector(".portal-action-row")).not.toBeNull();
    expect(mutations()).toEqual([]);
    expect(text()).toContain("Prechecks are advice only. Review PTS before claiming.");
    expect(text()).toContain("Outstanding Reimbursement");
  });

  it("renders all pills, succinct notes, staff ownership and UK time; stale Ready is never green", async () => {
    ids = [41, 42, 43, 44, 45];
    t.rows = [
      row(),
      row(42, "top_up_required"),
      row(43, "hold"),
      missing(44),
      row(45, "ready", { displayStatus: "stale", staleReason: "File changed" }),
    ];
    await render();
    expect(check()!.textContent).toContain("Ready for review");
    expect(check()!.textContent).toContain("Staff-owned · Reviewer Nine");
    expect(check()!.textContent).toContain("11 Dec 2026, 12:00 GMT");
    expect(check()!.textContent).toContain("PTS: Net total reviewed");
    expect(check(45)!.textContent).toContain("Unchecked");
    expect(check(45)!.textContent).toContain("Stale — recheck required");
    expect(check(45)!.querySelector(".bg-emerald-50")).toBeNull();
    expect(text().match(/Prechecks are advice only/g)).toHaveLength(1);
    expect(
      text().match(
        /PTS-only changes not yet received by Portal cannot be detected\./g
      )
    ).toHaveLength(1);
    expect(reads()).toHaveLength(1);
    expect(mutations()).toEqual([]);
    for (const [label, expected] of [
      ["Ready 1", 1],
      ["Top up required 1", 1],
      ["Hold 1", 1],
      ["Unchecked 2", 2],
      ["All 5", 5],
    ] as const) {
      await click(label);
      expect(
        host.querySelectorAll('[aria-label^="Commission precheck for booking"]')
      ).toHaveLength(expected);
    }
    expect(reads()).toHaveLength(1);
  });
  it("expires a Ready row after 24 hours even without another RPC", async () => {
    await render();
    expect(check()!.textContent).toContain("Ready for review");
    vi.setSystemTime(new Date(Date.parse(NOW) + PRECHECK_FRESH_MS + 1));
    await render();
    expect(check()!.textContent).toContain("Stale — recheck required");
    expect(check()!.textContent).not.toContain("Ready for review");
    expect(reads()).toHaveLength(1);
  });
  it.each([
    "error",
    "wrong actor",
    "missing row",
    "duplicate row",
    "foreign row",
  ])("fails closed on %s with no private error text", async reason => {
    if (reason === "error")
      t.error["commissionDue.prechecks"] = "RAW PRIVATE ERROR";
    if (reason === "wrong actor") t.responseActor = 999;
    if (reason === "missing row") t.rows = [];
    if (reason === "duplicate row") {
      ids = [41, 42];
      t.rows = [row(), row()];
    }
    if (reason === "foreign row") t.rows = [row(999)];
    await render();
    expect(text()).toContain("Prechecks unavailable");
    expect(text()).not.toContain("Ready for review");
    expect(text()).not.toMatch(/Note for|RAW PRIVATE ERROR/);
  });
  it("deduplicates and sorts IDs; rejects over-limit queues without truncating or reading", async () => {
    ids = [42, 41, 42];
    t.rows = [row(), missing(42)];
    await render();
    expect(reads()[0].input).toEqual({ bookingIds: [41, 42] });
    ids = Array.from({ length: 2001 }, (_, index) => index + 1);
    await render();
    expect(reads()).toHaveLength(1);
    expect(text()).toContain("queue exceeds the 2,000-booking limit");
    expect(text()).toContain("No IDs were truncated");
  });
  it.each(["agent", "inactive", "password", "lock", "read-only"])(
    "enforces %s authority and clears drafts",
    async state => {
      await render();
      await click("Edit precheck");
      await change("Note", "PRIVATE DRAFT");
      if (state === "lock") {
        locked = true;
        await render();
      } else
        await identity({
          ...actor,
          ...(state === "agent"
            ? { role: "agent" }
            : state === "inactive"
              ? { isActive: false }
              : state === "password"
                ? { mustChangePassword: true }
                : { readOnly: true }),
        });
      expect(text()).not.toContain("Edit precheck");
      expect(host.querySelector("select,input")).toBeNull();
      expect(mutations()).toEqual([]);
      if (state === "read-only") expect(text()).toContain("Ready for review");
      else expect(text()).not.toContain("Note for");
      if (state === "lock") {
        locked = false;
        await render();
      } else await identity(actor);
      await until(() => !!check());
      await click("Edit precheck");
      expect(field("Note").value).toBe("Note for 41");
    }
  );
  it("starts fresh identical-ID reads for actor and role changes and ignores late old responses", async () => {
    const a = deferred();
    const b = deferred();
    t.readers["commissionDue.prechecks"] = (_input, owner) =>
      owner === 9 ? a.promise : b.promise;
    await render();
    await identity({ ...actor, id: 10 });
    expect(reads().map(call => call.actorId)).toEqual([9, 10]);
    await flush(() =>
      a.resolve({
        actorId: 9,
        asOf: NOW,
        rows: [
          row(41, "hold", {
            record: { ...row().record!, note: "OLD ACTOR PRIVATE" },
          }),
        ],
      })
    );
    expect(text()).not.toContain("OLD ACTOR PRIVATE");
    await flush(() => b.resolve({ actorId: 10, asOf: NOW, rows: [row()] }));
    expect(text()).toContain("Ready for review");
    t.readers["commissionDue.prechecks"] = undefined;
    await identity({ ...actor, id: 10, role: "super_admin" });
    expect(reads()).toHaveLength(3);
    expect(text()).toContain("Bot connection");
  });
  it("requires an explicit current PTS checkbox and sends only exact precheck fields", async () => {
    t.rows = [missing()];
    await render();
    await click("Edit precheck");
    await change("Status", "ready");
    expect(button("Save precheck").disabled).toBe(true);
    await click("Save precheck");
    expect(saves()).toEqual([]);
    await change("Note", "  Reviewed net costs  ");
    await change("PTS summary", "  Current PTS total  ");
    await flush(() => field("I checked current PTS details").click());
    await click("Save precheck");
    expect(saves()[0].input).toEqual({
      booking_id: 41,
      precheck_status: "ready",
      precheck_note: "Reviewed net costs",
      precheck_pts_summary: "Current PTS total",
      precheck_checked_at: NOW,
      precheck_pts_observed_at: NOW,
      source_token: TOKEN,
      expected_revision: 0,
    });
    expect(text()).toContain("Ready for review");
    expect(text()).toContain("Reviewed net costs");
    expect(host.querySelector("select")).toBeNull();
    expect(mutations().map(call => call.path)).toEqual([
      "commissionDue.savePrecheck",
    ]);
  });
  it("does not fabricate PTS observation for Hold, and staff reset releases ownership", async () => {
    await render();
    await click("Edit precheck");
    await change("Status", "hold");
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    await click("Save precheck");
    expect(saves()[0].input.precheck_pts_observed_at).toBeNull();
    expect(saves()[0].input.expected_revision).toBe(1);
    await click("Edit precheck");
    await click("Reset to Unchecked");
    expect(saves()[1].input).toMatchObject({
      precheck_status: "unchecked",
      precheck_note: "",
      precheck_pts_summary: null,
      precheck_pts_observed_at: null,
      expected_revision: 2,
    });
    expect(check()!.textContent).not.toContain("Staff-owned");
    expect(check()!.textContent).toContain("Unchecked");
  });
  it("retains a conflicting draft with explicit reload/retry and never automatically retries", async () => {
    t.error["commissionDue.savePrecheck"] = "REVISION_CONFLICT";
    await render();
    await click("Edit precheck");
    await change("Status", "hold");
    await change("Note", "Conflicting draft");
    await click("Save precheck");
    expect(field("Note").value).toBe("Conflicting draft");
    expect(text()).toContain("This precheck changed");
    expect(saves()).toHaveLength(1);
    await flush();
    expect(saves()).toHaveLength(1);
    await click("Retry precheck");
    expect(saves()).toHaveLength(2);
    t.error = {};
    t.rows = [
      row(41, "hold", {
        revision: 2,
        record: {
          ...row().record!,
          revision: 2,
          status: "hold",
          note: "Latest server check",
        },
      }),
    ];
    await click("Reload current check");
    expect(field("Note").value).toBe("Conflicting draft");
    expect(check()!.textContent).toContain("Latest server check");
    await click("Save precheck");
    expect(saves()[2].input.expected_revision).toBe(2);
    expect(text()).toContain("Conflicting draft");
  });
  it.each(["wrong actor", "wrong booking", "wrong source", "wrong revision"])(
    "does not accept a save with %s",
    async mismatch => {
      const bad = row(41, "hold", {
        revision: 2,
        record: {
          ...row().record!,
          revision: 2,
          status: "hold",
          note: "Private draft",
        },
      });
      if (mismatch === "wrong booking") {
        bad.bookingId = 999;
        bad.record!.bookingId = 999;
      }
      if (mismatch === "wrong source") bad.sourceFingerprint = "b".repeat(64);
      if (mismatch === "wrong revision") {
        bad.revision = 3;
        bad.record!.revision = 3;
      }
      t.readers["commissionDue.savePrecheck"] = () => ({
        actorId: mismatch === "wrong actor" ? 999 : 9,
        row: bad,
      });
      await render();
      await click("Edit precheck");
      await change("Status", "hold");
      await change("Note", "Private draft");
      await click("Save precheck");
      expect(text()).toContain("Precheck could not be saved");
      expect(field("Note").value).toBe("Private draft");
      expect(check()!.textContent).toContain("Ready for review");
    }
  );
  it("clears source/revision/ID drafts and ignores an in-flight save under a new owner", async () => {
    const save = deferred();
    t.readers["commissionDue.savePrecheck"] = () => save.promise;
    await render();
    await click("Edit precheck");
    await change("Status", "hold");
    await change("Note", "OLD SAVE PRIVATE");
    await click("Save precheck");
    await identity({ ...actor, id: 10 });
    expect(host.querySelector("select")).toBeNull();
    await flush(() =>
      save.resolve({
        actorId: 9,
        row: row(41, "hold", {
          revision: 2,
          record: {
            ...row().record!,
            revision: 2,
            status: "hold",
            note: "OLD SAVE PRIVATE",
          },
        }),
      })
    );
    expect(text()).not.toContain("OLD SAVE PRIVATE");
    await click("Edit precheck");
    expect(field("Note").value).toBe("Note for 41");
    await change("Note", "SOURCE DRAFT");
    t.rows = [row(41, "hold", { sourceFingerprint: "b".repeat(64) })];
    await click("Refresh metadata");
    await click("Edit precheck");
    expect(field("Note").value).not.toBe("SOURCE DRAFT");
    await change("Note", "REVISION DRAFT");
    t.rows = [
      row(41, "hold", {
        sourceFingerprint: "b".repeat(64),
        revision: 2,
        record: { ...row().record!, revision: 2 },
      }),
    ];
    await click("Refresh metadata");
    await click("Edit precheck");
    expect(field("Note").value).not.toBe("REVISION DRAFT");
    ids = [42];
    t.rows = [missing(42)];
    await render();
    expect(text()).not.toContain("Note for 41");
    expect(host.querySelector("select")).toBeNull();
  });
  it("preserves existing booking and claim safeguards when metadata fails and never calls claim actions", async () => {
    page = true;
    t.error["commissionDue.prechecks"] = "PRIVATE DATABASE ERROR";
    await render();
    expect(text()).toContain("Existing Booking");
    expect(text()).toContain("Prechecks unavailable");
    expect(text()).toContain("Outstanding Refund");
    expect(text()).toContain("Outstanding Amendment");
    expect(text()).toContain("Outstanding Reimbursement");
    expect(text()).toContain("In Contract — commission hold");
    expect(button("Auto-Claim").disabled).toBe(true);
    expect(text()).toContain("Orbit financials awaiting snapshot");
    expect(mutations()).toEqual([]);
    expect(text()).not.toContain("PRIVATE DATABASE ERROR");
  });
});

describe("Commission Due background refresh", () => {
  it.each(["ready", "hold"] as const)(
    "keeps remaining files visible after real optimistic move while Ready is uncertain, then applies %s metadata",
    async remainingStatus => {
      page = true;
      allowedFinancialMutations = ["bookings.moveStage"];
      t.bookings = [booking(41, "Processed file"), booking(42, "Remaining ready"), booking(43, "Remaining held")];
      t.rows = [row(), row(42), row(43, "hold")];
      await render();
      await click("Ready 2");
      expect(shownIds()).toEqual([41, 42]);
      const metadata = deferred();
      const list = deferred();
      const move = deferred();
      t.readers["commissionDue.prechecks"] = () => metadata.promise;
      t.readers["commissionDue.list"] = () => list.promise;
      t.readers["bookings.moveStage"] = () => move.promise;
      await confirmMove(41, "12.50");
      expect(mutations().map(call => ({ path: call.path, input: call.input }))).toEqual([{
        path: "bookings.moveStage",
        input: { bookingId: 41, toStage: "Commission Claimable", vatAmount: 12.5, confirmOutstandingActions: true },
      }]);
      await until(() => reads().length === 2);
      expect(reads()[1].input).toEqual({ bookingIds: [42, 43] });
      expect(shownIds()).toEqual([42, 43]);
      expectReadySelected();
      expect(text()).toContain("Updating prechecks — showing files while your selected filter is checked.");
      expect(text()).not.toContain("All clear");
      expect(text()).not.toContain("Ready for review");
      expect(host.querySelector('[aria-label^="Commission precheck for booking"] .bg-emerald-50')).toBeNull();
      expect(text()).not.toContain("Note for");
      await flush(() => move.resolve({ success: true }));
      await until(() => t.calls.filter(call => call.path === "commissionDue.list").length === 2);
      expect(text()).toContain("Updating files…");
      expect(shownIds()).toEqual([42, 43]);
      expectReadySelected();
      expect(text()).not.toContain("All clear");
      await flush(() => list.resolve(t.bookings.slice(1)));
      expect(shownIds()).toEqual([42, 43]);
      expect(text()).not.toContain("Updating files…");
      expect(text()).not.toContain("Ready for review");
      expectReadySelected();
      await flush(() => metadata.resolve({ actorId: 9, asOf: NOW, rows: [row(42, remainingStatus), row(43, "hold")] }));
      expectReadySelected();
      expect(text()).not.toContain("Updating prechecks —");
      expect(text()).not.toContain("All clear");
      if (remainingStatus === "ready") {
        expect(shownIds()).toEqual([42]);
        expect(check(42)!.textContent).toContain("Ready for review");
      } else {
        expect(shownIds()).toEqual([]);
        expect(text()).toContain("No matching files");
        expect(text()).not.toContain("Ready for review");
      }
      expect(mutations()).toHaveLength(1);
    }
  );

  it("keeps the Ready filter and remaining files through a real top-up callback and failed metadata, then retries explicitly", async () => {
    page = true;
    allowedFinancialMutations = ["commissionDue.requestTopUp"];
    t.bookings = [booking(41, "Top-up file"), booking(42, "Remaining file")];
    t.rows = [row(), row(42)];
    await render();
    await click("Ready 2");
    const metadata = deferred();
    const list = deferred();
    const topUp = deferred();
    t.readers["commissionDue.prechecks"] = () => metadata.promise;
    t.readers["commissionDue.list"] = () => list.promise;
    t.readers["commissionDue.requestTopUp"] = () => topUp.promise;
    const card = host.querySelector('a[href="/bookings/41"]')!.closest(".portal-panel")!;
    await click("Minus", card);
    const dialog = document.querySelector('[role="dialog"]')!;
    await input(dialog.querySelector<HTMLInputElement>('input[type="number"]')!, "20.35");
    await input(dialog.querySelector<HTMLTextAreaElement>("textarea")!, "  Current PTS difference  ");
    await click("Send Top-Up Request", dialog);
    expect(mutations().map(call => ({ path: call.path, input: call.input }))).toEqual([{
      path: "commissionDue.requestTopUp",
      input: { bookingId: 41, amountPence: 2035, note: "Current PTS difference" },
    }]);
    expect(shownIds()).toEqual([42]);
    expectReadySelected();
    expect(text()).not.toContain("Ready for review");
    expect(text()).not.toContain("All clear");
    await flush(() => topUp.resolve({ success: true }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(text()).toContain("Updating files…");
    await flush(() => metadata.reject(new Error("PRIVATE TOP-UP METADATA ERROR")));
    expect(shownIds()).toEqual([42]);
    expectReadySelected();
    expect(text()).toContain("Prechecks unavailable — showing files without the selected precheck filter.");
    expect(text()).not.toContain("PRIVATE TOP-UP METADATA ERROR");
    expect(text()).not.toContain("Ready for review");
    expect(text()).not.toContain("All clear");
    await flush(() => list.resolve(t.bookings.slice(1)));
    expect(shownIds()).toEqual([42]);
    expect(reads()).toHaveLength(2);
    t.readers["commissionDue.prechecks"] = undefined;
    t.rows = [row(42, "hold")];
    await click("Reload prechecks");
    expect(reads()).toHaveLength(3);
    expectReadySelected();
    expect(shownIds()).toEqual([]);
    expect(text()).toContain("No matching files");
    expect(text()).not.toContain("All clear");
    expect(mutations()).toHaveLength(1);
  });

  it("continues search, departure filtering and sort while the selected advice filter cannot be evaluated", async () => {
    page = true;
    t.bookings = [
      booking(41, "Other file"),
      booking(42, "Match older", { finalSupplierPaymentDate: new Date("2026-12-02") }),
      booking(43, "Match future", { departureDate: new Date("2027-01-01") }),
      booking(44, "Match newer", { finalSupplierPaymentDate: new Date("2026-12-03") }),
    ];
    t.error["commissionDue.prechecks"] = "PRIVATE SEARCH ERROR";
    await render();
    await input(host.querySelector<HTMLInputElement>("#commission-due-search")!, "Match");
    await click("Past departure only");
    await change("Order", "newest");
    await click("Ready 0");
    expect(shownIds()).toEqual([44, 42]);
    expectReadySelected();
    expect(text()).toContain("Prechecks unavailable — showing files without the selected precheck filter.");
    expect(text()).not.toContain("PRIVATE SEARCH ERROR");
    const metadata = deferred();
    t.readers["commissionDue.prechecks"] = () => metadata.promise;
    await click("Reload prechecks");
    expect(shownIds()).toEqual([44, 42]);
    expect(text()).toContain("Updating prechecks — showing files while your selected filter is checked.");
    expectReadySelected();
    expect(text()).not.toContain("Ready for review");
    expect(text()).not.toContain("All clear");
    await flush(() => metadata.resolve({ actorId: 9, asOf: NOW, rows: [missing(), row(42), missing(43), row(44, "hold")] }));
    expect(shownIds()).toEqual([42]);
    expectReadySelected();
    expect(field("Order").value).toBe("newest");
    expect(host.querySelector<HTMLInputElement>("#commission-due-search")!.value).toBe("Match");
    expect(mutations()).toEqual([]);
  });

  it("never claims All clear for an optimistically emptied queue until the real mutation and list reread complete", async () => {
    page = true;
    allowedFinancialMutations = ["bookings.moveStage"];
    t.bookings = [booking(41, "Last file")];
    await render();
    const move = deferred();
    const list = deferred();
    t.readers["bookings.moveStage"] = () => move.promise;
    t.readers["commissionDue.list"] = () => list.promise;
    await confirmMove();
    expect(shownIds()).toEqual([]);
    expect(text()).toContain("Updating files");
    expect(text()).not.toContain("All clear");
    expect(mutations()[0].input).toEqual({ bookingId: 41, toStage: "Commission Claimable", vatAmount: null, confirmOutstandingActions: true });
    await flush(() => move.resolve({ success: true }));
    expect(text()).toContain("Updating files");
    expect(text()).not.toContain("All clear");
    await flush(() => list.resolve([]));
    expect(text()).toContain("All clear");
    expect(text()).not.toContain("Updating files");
    expect(reads()).toHaveLength(1);
  });

  it("reports initial file-read failure without raw errors or false absence and reloads only on Retry files", async () => {
    page = true;
    t.error["commissionDue.list"] = "PRIVATE LIST DATABASE ERROR";
    await render();
    expect(text()).toContain("Files could not be loaded.");
    expect(text()).not.toContain("PRIVATE LIST DATABASE ERROR");
    expect(text()).not.toContain("All clear");
    expect(text()).not.toContain("No matching files");
    expect(reads()).toEqual([]);
    expect(t.calls.filter(call => call.path === "commissionDue.list")).toHaveLength(1);
    await flush();
    expect(t.calls.filter(call => call.path === "commissionDue.list")).toHaveLength(1);
    t.error = {};
    await click("Retry files");
    await until(() => !!check());
    expect(t.calls.filter(call => call.path === "commissionDue.list")).toHaveLength(2);
    expect(shownIds()).toEqual([41]);
    expect(text()).not.toContain("Files could not be loaded.");
    expect(mutations()).toEqual([]);
  });

  it("retains cached files during background fetching and failure, then explicitly retries the files", async () => {
    page = true;
    await render();
    const list = deferred();
    t.readers["commissionDue.list"] = () => list.promise;
    await flush(() => { void query.invalidateQueries({ queryKey: getQueryKey(trpc.commissionDue.list, undefined, "query") }); });
    expect(shownIds()).toEqual([41]);
    expect(text()).toContain("Updating files…");
    expect(text()).not.toContain("All clear");
    await flush(() => list.reject(new Error("PRIVATE CACHED LIST ERROR")));
    await until(() => text().includes("Files could not be refreshed."));
    expect(text()).toContain("Files could not be refreshed. The last loaded list is still shown.");
    expect(shownIds()).toEqual([41]);
    expect(text()).not.toContain("PRIVATE CACHED LIST ERROR");
    expect(text()).not.toContain("Files could not be loaded.");
    expect(text()).not.toContain("Updating files…");
    expect(t.calls.filter(call => call.path === "commissionDue.list")).toHaveLength(2);
    expect(reads()).toHaveLength(1);
    t.readers["commissionDue.list"] = undefined;
    await click("Retry files");
    expect(shownIds()).toEqual([41]);
    expect(text()).not.toContain("Files could not be refreshed.");
    expect(t.calls.filter(call => call.path === "commissionDue.list")).toHaveLength(3);
    expect(mutations()).toEqual([]);
  });

  it("shows Updating files instead of All clear for an empty cached list during reread, and keeps failure distinct", async () => {
    page = true;
    t.bookings = [];
    t.rows = [];
    await render();
    expect(text()).toContain("All clear");
    const list = deferred();
    t.readers["commissionDue.list"] = () => list.promise;
    await flush(() => { void query.invalidateQueries({ queryKey: getQueryKey(trpc.commissionDue.list, undefined, "query") }); });
    expect(text()).toContain("Updating files");
    expect(text()).not.toContain("All clear");
    await flush(() => list.reject(new Error("PRIVATE EMPTY CACHE ERROR")));
    await until(() => text().includes("Files could not be refreshed."));
    expect(text()).not.toContain("All clear");
    expect(text()).not.toContain("PRIVATE EMPTY CACHE ERROR");
    expect(text()).toContain("Files could not be refreshed. The last loaded list is still shown.");
    expect(button("Retry files")).toBeTruthy();
    expect(reads()).toEqual([]);
    expect(mutations()).toEqual([]);
  });

  it("does not describe a delayed initial list as empty or All clear", async () => {
    page = true;
    const list = deferred();
    t.readers["commissionDue.list"] = () => list.promise;
    await render();
    expect(text()).not.toContain("All clear");
    expect(text()).not.toContain("No matching files");
    expect(reads()).toEqual([]);
    await flush(() => list.resolve(t.bookings));
    await until(() => !!check());
    expect(shownIds()).toEqual([41]);
    expect(mutations()).toEqual([]);
  });

  it("distinguishes a genuine zero-Ready view from the still-populated whole queue", async () => {
    page = true;
    t.rows = [row(41, "hold")];
    await render();
    await click("Ready 0");
    expectReadySelected();
    expect(shownIds()).toEqual([]);
    expect(text()).toContain("No matching files");
    expect(text()).not.toContain("All clear");
    await click("All 1");
    expect(shownIds()).toEqual([41]);
    expect(check()!.textContent).toContain("Hold");
    expect(mutations()).toEqual([]);
  });

  it.each(["none", "search", "departure", "Ready"])(
    "calls a verified whole empty queue All clear only with no active filter (%s)",
    async filter => {
      page = true;
      t.bookings = [];
      t.rows = [];
      await render();
      if (filter === "search") await input(host.querySelector<HTMLInputElement>("#commission-due-search")!, "No such client");
      if (filter === "departure") await click("Past departure only");
      if (filter === "Ready") await click("Ready 0");
      expect(text()).toContain(filter === "none" ? "All clear" : "No matching files");
      expect(text()).not.toContain(filter === "none" ? "No matching files" : "All clear");
      expect(reads()).toEqual([]);
      expect(mutations()).toEqual([]);
    }
  );

  it.each(["actor", "lock"])(
    "ignores old private metadata and clears editor drafts when %s changes during a delayed refresh",
    async transition => {
      page = true;
      await render();
      await click("Ready 1");
      t.error["commissionDue.savePrecheck"] = "REVISION_CONFLICT";
      await click("Edit precheck");
      await change("Status", "hold");
      await change("Note", "OLD OWNER PRIVATE DRAFT");
      await click("Save precheck");
      expect(field("Note").value).toBe("OLD OWNER PRIVATE DRAFT");
      const old = deferred();
      const fresh = deferred();
      let refreshes = 0;
      t.readers["commissionDue.prechecks"] = () => ++refreshes === 1 ? old.promise : fresh.promise;
      await click("Reload current check");
      expect(text()).not.toContain("OLD OWNER PRIVATE DRAFT");
      expect(shownIds()).toEqual([41]);
      expectReadySelected();
      expect(text()).toContain("Updating prechecks — showing files while your selected filter is checked.");
      if (transition === "actor") await identity({ ...actor, id: 10 });
      else {
        locked = true;
        await render();
        expect(text()).not.toContain("Note for 41");
        locked = false;
        await render();
      }
      await until(() => refreshes === 2);
      await flush(() => old.resolve({ actorId: 9, asOf: NOW, rows: [row(41, "ready", { record: { ...row().record!, note: "OLD RESPONSE PRIVATE" } })] }));
      expect(text()).not.toContain("OLD RESPONSE PRIVATE");
      expect(text()).not.toContain("Ready for review");
      expect(shownIds()).toEqual([41]);
      expectReadySelected();
      expect(text()).not.toContain("All clear");
      await flush(() => fresh.resolve({ actorId: t.actor.id, asOf: NOW, rows: [row()] }));
      await click("Edit precheck");
      expect(field("Note").value).toBe("Note for 41");
      expect(text()).not.toContain("OLD OWNER PRIVATE DRAFT");
      expect(text()).not.toContain("OLD RESPONSE PRIVATE");
      expect(saves()).toHaveLength(1);
      expect(mutations().map(call => call.path)).toEqual(["commissionDue.savePrecheck"]);
    }
  );

  it.each(["wrong actor", "foreign row", "duplicate row", "missing row"])(
    "shows ordinary files without exposing private advice when selected Ready receives %s",
    async mismatch => {
      page = true;
      await render();
      await click("Ready 1");
      // Trigger the real hook's private reload without placing metadata in React Query.
      t.error["commissionDue.savePrecheck"] = "REVISION_CONFLICT";
      await click("Edit precheck");
      await change("Status", "hold");
      await click("Save precheck");
      const metadata = deferred();
      t.readers["commissionDue.prechecks"] = () => metadata.promise;
      await click("Reload current check");
      const privateRow = row(mismatch === "foreign row" ? 999 : 41, "ready", {
        record: { ...row().record!, bookingId: mismatch === "foreign row" ? 999 : 41, note: "FOREIGN PRIVATE ADVICE" },
      });
      await flush(() => metadata.resolve({
        actorId: mismatch === "wrong actor" ? 999 : 9,
        asOf: NOW,
        rows: mismatch === "missing row" ? [] : mismatch === "duplicate row" ? [privateRow, privateRow] : [privateRow],
      }));
      expect(shownIds()).toEqual([41]);
      expectReadySelected();
      expect(text()).toContain("Prechecks unavailable — showing files without the selected precheck filter.");
      expect(text()).not.toContain("FOREIGN PRIVATE ADVICE");
      expect(text()).not.toContain("Ready for review");
      expect(text()).not.toContain("Note for 41");
      expect(text()).not.toContain("All clear");
      expect(saves()).toHaveLength(1);
      expect(mutations().map(call => call.path)).toEqual(["commissionDue.savePrecheck"]);
    }
  );
});

describe("one-time private bot key", () => {
  it("has no hidden key reads and admits only human super admins", async () => {
    await render();
    expect(text()).not.toContain("Bot connection");
    expect(t.calls.some(call => call.path.includes("Key"))).toBe(false);
    await identity({ ...actor, role: "super_admin", readOnly: true });
    expect(text()).not.toContain("Bot connection");
    await identity({ ...actor, role: "super_admin" });
    expect(text()).toContain("Bot connection");
    expect(t.calls.some(call => call.path.includes("Key"))).toBe(false);
  });
  it.each(["close", "actor", "lock", "unmount"])(
    "clears key on %s and never stores or logs it",
    async reason => {
      t.actor = { ...actor, role: "super_admin" };
      const clipboard = vi.fn(async () => {});
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: clipboard },
        configurable: true,
      });
      const storage = vi.spyOn(Storage.prototype, "setItem");
      const log = vi.spyOn(console, "log");
      await render();
      await click("Bot connection");
      expect(
        t.calls.filter(call => call.path === "commissionDue.precheckKeyStatus")
      ).toHaveLength(1);
      await click("Create bot key");
      expect(text()).toContain("immediately invalidates any old key");
      expect(mutations()).toEqual([]);
      await click("Confirm new key");
      expect(text()).toContain(t.secret.apiKey);
      await click("Copy key");
      expect(clipboard).toHaveBeenCalledWith(t.secret.apiKey);
      expect(storage.mock.calls.flat().join(" ")).not.toContain(
        t.secret.apiKey
      );
      expect(log.mock.calls.flat().join(" ")).not.toContain(t.secret.apiKey);
      if (reason === "close") {
        await click("Close connection");
        await click("Bot connection");
      }
      if (reason === "actor")
        await identity({ ...actor, role: "super_admin", id: 10 });
      if (reason === "lock") {
        locked = true;
        await render();
        locked = false;
        await render();
      }
      if (reason === "unmount") {
        await flush(() => root.render(null));
        await render();
      }
      expect(text()).not.toContain(t.secret.apiKey);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    }
  );
  it("discards an old pending rotation after closing without leaking raw errors", async () => {
    t.actor = { ...actor, role: "super_admin" };
    const pending = deferred();
    t.readers["commissionDue.rotatePrecheckKey"] = () => pending.promise;
    await render();
    await click("Bot connection");
    await click("Create bot key");
    await click("Confirm new key");
    await click("Close connection");
    await flush(() => pending.resolve(t.secret));
    await click("Bot connection");
    expect(text()).not.toContain(t.secret.apiKey);
    t.readers["commissionDue.rotatePrecheckKey"] = undefined;
    t.error["commissionDue.rotatePrecheckKey"] = "PRIVATE KEY STORE ERROR";
    await click("Create bot key");
    await click("Confirm new key");
    expect(text()).toContain("Bot connection could not be updated");
    expect(text()).not.toContain("PRIVATE KEY STORE ERROR");
  });
});

describe("read-only sanitized precheck display", () => {
  it("accepts safe source fingerprints and displays bot advice without write controls", async () => {
    t.actor = { ...actor, role: "super_admin", readOnly: true };
    const current = row();
    t.rows = sanitizeReadOnlyResult([
      {
        ...current,
        sourceToken: "private-token",
        record: { ...current.record!, accessToken: "private-token" },
      },
    ]);
    await render();
    expect(check()!.textContent).toContain("Ready for review");
    expect(text()).not.toContain("Prechecks unavailable");
    expect(text()).not.toContain("Edit precheck");
    expect(text()).not.toContain("Bot connection");
    expect(text()).not.toContain("private-token");
    expect(reads()).toHaveLength(1);
    expect(mutations()).toHaveLength(0);
  });
});
