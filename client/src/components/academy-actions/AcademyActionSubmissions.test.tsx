// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient } from "@tanstack/react-query";
import { observable } from "@trpc/server/observable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AcademyActionSubmission,
  AcademyActionSubmissionsOutput,
} from "@shared/academy-action-submissions";

const auth = vi.hoisted(() => ({
  user: null as any,
  loading: false,
  error: null as Error | null,
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => auth }));

import { trpc } from "@/lib/trpc";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import { AcademyActionSubmissions } from "./AcademyActionSubmissions";

const submissionsPath = "agentDevelopment.admin.actionSubmissions";
const campaignsPath = "academyCampaigns.listAdmin";
const actor = (id = 1, role = "admin") => ({
  id,
  openId: `actor-${id}`,
  role,
  isActive: true,
  portalStatus: "active",
  readOnly: false,
  mustChangePassword: false,
});
function submission(
  id = 101,
  status: AcademyActionSubmission["assignment"]["status"] = "review"
): AcademyActionSubmission {
  return {
    assignment: {
      id,
      status,
      submittedAt: "2026-07-14T23:30:00.000Z",
      completedAt: status === "completed" ? "2026-07-16T09:00:00.000Z" : null,
      completionNote: `Note ${id}: <img src=x onerror=alert(1)>\nSecond line`,
      evidenceUrl: `https://evidence.example.test/${id}`,
      evidenceFileUrl: `https://files.example.test/${id}.pdf`,
      evidenceFileName: `Proof ${id}.pdf`,
      reviewerFeedback: `Feedback ${id}: Please keep this recorded.`,
    },
    plan: {
      id: id + 200,
      title: `Action ${id}`,
      instructions: `Full action brief ${id}.\n${"Detailed guidance. ".repeat(40)}`,
      status: "published",
    },
    agent: { id: id + 300, name: id === 101 ? "Alex Agent" : `Agent ${id}` },
    campaign:
      id === 101
        ? { id: 7, title: "Winter learning", status: "archived" }
        : null,
  };
}
function page(
  items = [submission()],
  nextCursor: AcademyActionSubmissionsOutput["nextCursor"] = null
): AcademyActionSubmissionsOutput {
  return { items, nextCursor };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
type Call = { path: string; type: string; input: any; actor: number | null };
let calls: Call[];
let handlers: Record<string, (input: any, call: Call) => unknown>;
let root: Root, container: HTMLDivElement, queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let locked = false;
let network: ReturnType<typeof vi.fn>;

async function settle(work: () => void = () => {}) {
  await act(async () => {
    work();
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 15));
  });
}
async function render() {
  await settle(() =>
    root.render(
      <trpc.Provider client={client} queryClient={queryClient}>
        <PortalSessionContext.Provider
          value={{ locked, retainedUser: auth.user }}
        >
          <AcademyActionSubmissions />
        </PortalSessionContext.Provider>
      </trpc.Provider>
    )
  );
}
function buttons(text: string) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button")
  ).filter(button => button.textContent?.trim() === text);
}
function button(text: string, index = 0) {
  const found = buttons(text)[index];
  expect(found, text).toBeTruthy();
  return found!;
}
async function click(text: string, index = 0) {
  await settle(() => button(text, index).click());
}
async function change(suffix: string, value: string) {
  const input = container.querySelector<HTMLInputElement | HTMLSelectElement>(
    `[id$="-${suffix}"]`
  )!;
  expect(input).toBeTruthy();
  await settle(() => {
    const prototype =
      input instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const reads = () => calls.filter(call => call.path === submissionsPath);
const listItems = () =>
  Array.from(
    container.querySelectorAll(
      'ul[aria-label="Action submissions across all agents"] > li'
    )
  );
const details = () =>
  container.querySelectorAll('section[aria-label^="Submission by"]');

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  auth.user = actor();
  auth.loading = false;
  auth.error = null;
  locked = false;
  calls = [];
  handlers = {
    [submissionsPath]: () =>
      page([
        submission(),
        submission(102, "completed"),
        submission(103, "needs_revision"),
        submission(104, "submitted"),
      ]),
    [campaignsPath]: () => [
      { id: 7, title: "Winter learning", status: "archived" },
      { id: 8, title: "Spring learning", status: "published" },
    ],
  };
  network = vi.fn(() => {
    throw new Error("No network permitted");
  });
  vi.stubGlobal("fetch", network);
  document.cookie = "is_impersonating=; Max-Age=0";
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client = trpc.createClient({
    links: [
      () =>
        ({ op }) =>
          observable(observer => {
            const call: Call = {
              path: op.path,
              type: op.type,
              input: structuredClone(op.input),
              actor: auth.user?.id ?? null,
            };
            calls.push(call);
            // The actual hooks/client/cache are deliberately not mocked. Only this
            // transport is substituted; delayed completions exercise real ownership.
            Promise.resolve()
              .then(() => {
                if (op.type !== "query")
                  throw new Error(`Unexpected mutation ${op.path}`);
                const handler = handlers[op.path];
                if (!handler)
                  throw new Error(
                    `Unexpected per-agent/detail request ${op.path}`
                  );
                return handler(op.input, call);
              })
              .then(
                data => {
                  observer.next({ result: { data } });
                  observer.complete();
                },
                cause => observer.error(cause)
              );
            return () => {};
          }),
    ],
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  expect(network).not.toHaveBeenCalled();
  expect(
    calls.every(
      call =>
        call.type === "query" &&
        [submissionsPath, campaignsPath].includes(call.path)
    )
  ).toBe(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AcademyActionSubmissions mounted central list", () => {
  it("shows all agents in server order with actual statuses, campaign/standalone and UK submission date", async () => {
    await render();
    expect(container.querySelector("h2")?.textContent).toBe("Submissions");
    expect(listItems()).toHaveLength(4);
    expect(
      listItems().map(item => item.querySelector("h3")?.textContent)
    ).toEqual(["Action 101", "Action 102", "Action 103", "Action 104"]);
    expect(container.textContent).toContain("Alex Agent");
    expect(container.textContent).toContain("Agent 102");
    expect(listItems()[0].textContent).toContain("Winter learning");
    expect(listItems()[1].textContent).toContain("Standalone action");
    expect(listItems()[0].textContent).toContain("Awaiting review");
    expect(listItems()[1].textContent).toContain("Completed");
    expect(listItems()[2].textContent).toContain("Changes requested");
    expect(listItems()[3].textContent).toContain("Submitted");
    expect(listItems()[0].textContent).toContain("15 Jul 2026, 00:30 (UK)");
    expect(reads()).toHaveLength(1);
    expect(reads()[0].input).toEqual({
      query: undefined,
      campaignId: undefined,
      status: undefined,
      cursor: undefined,
      limit: 25,
    });
    expect(container.querySelector("a")).toBeNull();
    expect(buttons("View submission")).toHaveLength(4);
  });
  it("expands only one submission in place with full plain text, safe link/file and feedback; never asks for details or mutates", async () => {
    await render();
    const before = calls.length;
    await click("View submission");
    expect(details()).toHaveLength(1);
    expect(details()[0].textContent).toContain(submission().plan.instructions);
    expect(details()[0].textContent).toContain(
      submission().assignment.completionNote
    );
    expect(details()[0].textContent).toContain(
      submission().assignment.reviewerFeedback
    );
    expect(container.querySelector("img,script,iframe")).toBeNull();
    const links = Array.from(details()[0].querySelectorAll("a"));
    expect(links.map(link => link.href)).toEqual([
      "https://evidence.example.test/101",
      "https://files.example.test/101.pdf",
    ]);
    expect(links[1].textContent).toContain("Proof 101.pdf");
    for (const link of links) {
      expect(link.target).toBe("_blank");
      expect(link.rel.split(" ")).toEqual(
        expect.arrayContaining(["noopener", "noreferrer"])
      );
      expect(link.textContent).toContain("opens in a new tab");
    }
    const toggle = button("Hide submission");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      document.getElementById(toggle.getAttribute("aria-controls")!)!
    ).toBe(details()[0]);
    await click("View submission", 0);
    expect(details()).toHaveLength(1);
    expect(details()[0].textContent).toContain("Full action brief 102");
    expect(details()[0].textContent).not.toContain("Note 101");
    expect(details()[0].textContent).toContain("Completion recorded:");
    await click("Hide submission");
    expect(details()).toHaveLength(0);
    expect(calls).toHaveLength(before);
  });
  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<h1>unsafe</h1>",
    "blob:https://example.test/id",
    "file:///etc/passwd",
    "/relative.pdf",
    "//example.test/file",
    "https://",
    "https://user:password@example.test/file",
    "https://example.test/\nfile",
  ])(
    "rejects unsafe evidence URL %s without making it clickable",
    async url => {
      const item = submission();
      item.assignment.evidenceUrl = url;
      item.assignment.evidenceFileUrl = url;
      handlers[submissionsPath] = () => page([item]);
      await render();
      await click("View submission");
      expect(container.querySelector("a")).toBeNull();
      expect(details()[0].textContent).toContain("not a safe HTTP(S) link");
      expect(reads()).toHaveLength(1);
    }
  );
  it("allows HTTP evidence and gives honest absent-note/evidence/feedback fallback", async () => {
    const item = submission();
    item.assignment.completionNote = null;
    item.assignment.reviewerFeedback = null;
    item.assignment.evidenceUrl = "http://example.test/evidence";
    item.assignment.evidenceFileUrl = null;
    handlers[submissionsPath] = () => page([item]);
    await render();
    await click("View submission");
    expect(container.querySelector("a")?.href).toBe(
      "http://example.test/evidence"
    );
    expect(container.textContent).toContain("No submission note recorded.");
    expect(container.textContent).toContain("No reviewer feedback recorded.");
  });
  it("does not invent a status or submission date for unexpected historical data", async () => {
    const item = submission();
    item.assignment.status = "historic_status" as any;
    item.assignment.submittedAt = "invalid";
    item.agent.name = null;
    item.assignment.evidenceUrl = null;
    item.assignment.evidenceFileUrl = null;
    handlers[submissionsPath] = () => page([item]);
    await render();
    expect(listItems()[0].textContent).toContain("historic status");
    expect(listItems()[0].textContent).toContain("Date unavailable");
    expect(container.textContent).toContain("Unnamed agent");
    await click("View submission");
    expect(container.textContent).toContain(
      "No evidence link or file recorded."
    );
  });
  it.each(["review", "completed", "needs_revision", "submitted", "all"])(
    "sends exact %s status filter and clears expanded evidence",
    async status => {
      await render();
      await click("View submission");
      const gate = deferred<AcademyActionSubmissionsOutput>();
      handlers[submissionsPath] = () => gate.promise;
      await change("status", status);
      if (status === "all") {
        await change("status", "review");
        await change("status", "all");
      }
      expect(reads().at(-1)?.input.status).toBe(
        status === "all" ? undefined : status
      );
      expect(reads().at(-1)?.input.cursor).toBeUndefined();
      expect(details()).toHaveLength(0);
      expect(listItems()).toHaveLength(0);
      await settle(() => gate.resolve(page()));
    }
  );
  it("labels native filters, sends search/campaign, and Clear filters resets every field and cursor", async () => {
    await render();
    const selectors = ["search", "campaign", "status"];
    for (const suffix of selectors) {
      const field = container.querySelector(`[id$="-${suffix}"]`)!;
      expect(container.querySelector(`label[for="${field.id}"]`)).toBeTruthy();
    }
    expect(container.querySelectorAll("select")).toHaveLength(2);
    expect(
      container.querySelector('[id$="-search"]')?.getAttribute("maxlength")
    ).toBe("160");
    await change("search", "  Alex  ");
    expect(reads().at(-1)?.input.query).toBe("Alex");
    await change("campaign", "7");
    expect(reads().at(-1)?.input.campaignId).toBe(7);
    await change("status", "needs_revision");
    expect(reads().at(-1)?.input.status).toBe("needs_revision");
    await click("View submission");
    await click("Clear filters");
    expect(reads().at(-1)?.input).toEqual({
      query: undefined,
      campaignId: undefined,
      status: undefined,
      cursor: undefined,
      limit: 25,
    });
    expect(
      (container.querySelector('[id$="-search"]') as HTMLInputElement).value
    ).toBe("");
    expect(
      (container.querySelector('[id$="-campaign"]') as HTMLSelectElement).value
    ).toBe("");
    expect(
      (container.querySelector('[id$="-status"]') as HTMLSelectElement).value
    ).toBe("all");
    expect(details()).toHaveLength(0);
  });
  it("loads next page only on a click, appends server order and deduplicates without a profile/detail call", async () => {
    const cursor = { submittedAt: "2026-07-14T23:30:00.000Z", id: 101 };
    const gate = deferred<AcademyActionSubmissionsOutput>();
    handlers[submissionsPath] = input =>
      input.cursor ? gate.promise : page([submission()], cursor);
    await render();
    expect(reads()).toHaveLength(1);
    await click("Load more");
    expect(reads()).toHaveLength(2);
    expect(reads()[1].input.cursor).toEqual(cursor);
    expect(button("Loading more…").disabled).toBe(true);
    expect(listItems()).toHaveLength(1);
    await click("Loading more…");
    expect(reads()).toHaveLength(2);
    await settle(() =>
      gate.resolve(page([submission(), submission(99, "submitted")]))
    );
    expect(
      listItems().map(item => item.querySelector("h3")?.textContent)
    ).toEqual(["Action 101", "Action 99"]);
    expect(buttons("Load more")).toHaveLength(0);
    await click("View submission", 1);
    expect(reads()).toHaveLength(2);
  });
  it.each(["search", "campaign", "status"])(
    "resets pagination on a %s filter change",
    async suffix => {
      const cursor = { submittedAt: "2026-07-14T23:30:00.000Z", id: 101 };
      handlers[submissionsPath] = input =>
        input.cursor ? page([submission(99)]) : page([submission()], cursor);
      await render();
      await click("Load more");
      expect(listItems()).toHaveLength(2);
      await change(
        suffix,
        suffix === "search" ? "next" : suffix === "campaign" ? "8" : "completed"
      );
      expect(reads().at(-1)?.input.cursor).toBeUndefined();
      expect(listItems()).toHaveLength(1);
    }
  );
  it("explicit refresh clears pages/evidence immediately, keeps filters, and reads both lists once", async () => {
    const cursor = { submittedAt: "2026-07-14T23:30:00.000Z", id: 101 };
    handlers[submissionsPath] = input =>
      input.cursor ? page([submission(99)]) : page([submission()], cursor);
    await render();
    await change("search", "Alex");
    await change("campaign", "7");
    await click("Load more");
    await click("View submission");
    const gate = deferred<AcademyActionSubmissionsOutput>();
    const before = calls.length;
    handlers[submissionsPath] = () => gate.promise;
    await click("Refresh");
    expect(calls).toHaveLength(before + 2);
    expect(reads().at(-1)?.input).toMatchObject({
      query: "Alex",
      campaignId: 7,
      cursor: undefined,
      limit: 25,
    });
    expect(listItems()).toHaveLength(0);
    expect(details()).toHaveLength(0);
    expect(container.textContent).toContain("Loading submissions");
    await settle(() => gate.resolve(page([submission(105)])));
    expect(listItems()).toHaveLength(1);
    expect(container.textContent).not.toContain("Action 99");
  });
  it("shows genuine loading then genuine empty; does not impose a timed skeleton", async () => {
    const gate = deferred<AcademyActionSubmissionsOutput>();
    handlers[submissionsPath] = () => gate.promise;
    await render();
    expect(container.textContent).toContain("Loading submissions");
    expect(container.textContent).not.toContain("No submissions match");
    await settle(() => gate.resolve(page([])));
    expect(container.textContent).toContain(
      "No submissions match these filters."
    );
    expect(container.textContent).not.toContain("Loading submissions");
  });
  it("shows read failure, never empty or cached evidence, and manual refresh retries once", async () => {
    await render();
    await click("View submission");
    handlers[submissionsPath] = () => {
      throw new Error("Read failed <script>unsafe</script>");
    };
    await click("Refresh");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Read failed"
    );
    expect(container.textContent).not.toContain("No submissions match");
    expect(container.textContent).not.toContain("Note 101");
    expect(container.querySelector("script")).toBeNull();
    const before = reads().length;
    await settle();
    expect(reads()).toHaveLength(before);
    handlers[submissionsPath] = () => page();
    await click("Refresh");
    expect(reads()).toHaveLength(before + 1);
    expect(listItems()).toHaveLength(1);
    expect(details()).toHaveLength(0);
  });
  it("hides all prior rows and expanded evidence on a failed next page read", async () => {
    const cursor = { submittedAt: "2026-07-14T23:30:00.000Z", id: 101 };
    handlers[submissionsPath] = input => {
      if (input.cursor) throw new Error("Page unavailable");
      return page([submission()], cursor);
    };
    await render();
    await click("View submission");
    await click("Load more");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Page unavailable"
    );
    expect(listItems()).toHaveLength(0);
    expect(details()).toHaveLength(0);
    expect(container.textContent).not.toContain("No submissions match");
  });
  it("handles campaign loading/error independently without treating the submissions read as empty", async () => {
    const gate = deferred<unknown>();
    handlers[campaignsPath] = () => gate.promise;
    await render();
    expect(
      (container.querySelector('[id$="-campaign"]') as HTMLSelectElement)
        .disabled
    ).toBe(true);
    expect(container.textContent).toContain("Loading campaign filter");
    expect(listItems()).toHaveLength(4);
    await settle(() => gate.reject(new Error("Campaigns unavailable")));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Campaign filter could not be loaded"
    );
    expect(listItems()).toHaveLength(4);
  });
  it.each(["search", "campaign", "status"])(
    "suppresses late %s-filter responses, even if the old request ignores abort",
    async suffix => {
      const old = deferred<AcademyActionSubmissionsOutput>();
      const next = deferred<AcademyActionSubmissionsOutput>();
      let count = 0;
      handlers[submissionsPath] = () =>
        ++count === 1 ? old.promise : next.promise;
      await render();
      await change(
        suffix,
        suffix === "search" ? "New" : suffix === "campaign" ? "8" : "completed"
      );
      await settle(() => next.resolve(page([submission(111)])));
      expect(container.textContent).toContain("Action 111");
      await settle(() => old.resolve(page([submission(999)])));
      expect(container.textContent).not.toContain("Action 999");
      expect(listItems()).toHaveLength(1);
    }
  );
  it("never reuses cached old-filter data when returning to a previous filter", async () => {
    await render();
    await click("View submission");
    await change("search", "New");
    const gate = deferred<AcademyActionSubmissionsOutput>();
    handlers[submissionsPath] = () => gate.promise;
    await change("search", "");
    expect(listItems()).toHaveLength(0);
    expect(details()).toHaveLength(0);
    expect(container.textContent).not.toContain("Alex Agent");
    await settle(() => gate.resolve(page([submission(112)])));
    expect(container.textContent).toContain("Action 112");
    expect(container.textContent).not.toContain("Action 101");
  });
  it("ignores stale refresh and pagination completions", async () => {
    const cursor = { submittedAt: "2026-07-14T23:30:00.000Z", id: 101 };
    const old = deferred<AcademyActionSubmissionsOutput>();
    handlers[submissionsPath] = input =>
      input.cursor ? old.promise : page([submission()], cursor);
    await render();
    await click("Load more");
    handlers[submissionsPath] = () => page([submission(120)]);
    await click("Refresh");
    await settle(() => old.resolve(page([submission(999)])));
    expect(container.textContent).toContain("Action 120");
    expect(container.textContent).not.toContain("Action 999");
    const firstRefresh = deferred<AcademyActionSubmissionsOutput>();
    handlers[submissionsPath] = () => firstRefresh.promise;
    await click("Refresh");
    handlers[submissionsPath] = () => page([submission(121)]);
    await click("Refresh");
    await settle(() => firstRefresh.resolve(page([submission(998)])));
    expect(container.textContent).toContain("Action 121");
    expect(container.textContent).not.toContain("Action 998");
  });
  it("switches actor without showing former actor rows, filter state, campaign options or late responses", async () => {
    await render();
    await change("search", "Alex");
    await click("View submission");
    const old = deferred<AcademyActionSubmissionsOutput>();
    handlers[submissionsPath] = () => old.promise;
    await click("Refresh");
    const next = deferred<AcademyActionSubmissionsOutput>();
    const campaigns = deferred<unknown>();
    handlers[submissionsPath] = () => next.promise;
    handlers[campaignsPath] = () => campaigns.promise;
    auth.user = actor(2, "super_admin");
    await render();
    expect(listItems()).toHaveLength(0);
    expect(details()).toHaveLength(0);
    expect(container.textContent).not.toContain("Winter learning");
    expect(
      (container.querySelector('[id$="-search"]') as HTMLInputElement).value
    ).toBe("");
    expect(reads().at(-1)?.actor).toBe(2);
    expect(reads().at(-1)?.input.query).toBeUndefined();
    await settle(() => old.resolve(page([submission(999)])));
    expect(container.textContent).not.toContain("Action 999");
    await settle(() => {
      next.resolve(page([submission(122)]));
      campaigns.resolve([]);
    });
    expect(container.textContent).toContain("Action 122");
  });
  it.each([
    ["logout", null],
    ["agent", actor(1, "agent")],
    ["limited role", actor(1, "staff")],
    ["inactive", { ...actor(), isActive: false }],
    ["paused", { ...actor(), portalStatus: "paused" }],
    ["read-only", { ...actor(), readOnly: true }],
    ["password reset", { ...actor(), mustChangePassword: true }],
    ["business staff", { ...actor(), businessStaffOnly: true }],
    ["support impersonation", { ...actor(), supportImpersonation: { id: 3 } }],
    ["impersonated", { ...actor(), impersonatedBy: 3 }],
    ["invalid actor", { ...actor(), id: -1 }],
  ])(
    "denies %s immediately and makes no list request",
    async (_reason, user) => {
      auth.user = user;
      await render();
      expect(container.textContent).toContain("own active full admin");
      expect(container.querySelector("input,select,a")).toBeNull();
      expect(calls).toHaveLength(0);
    }
  );
  it.each([
    "logout",
    "lock",
    "loading",
    "auth error",
    "read-only",
    "impersonation cookie",
  ])(
    "removes mounted evidence on %s and ignores late response after restored access",
    async denial => {
      await render();
      await click("View submission");
      const old = deferred<AcademyActionSubmissionsOutput>();
      handlers[submissionsPath] = () => old.promise;
      await click("Refresh");
      if (denial === "logout") auth.user = null;
      if (denial === "lock") locked = true;
      if (denial === "loading") auth.loading = true;
      if (denial === "auth error") auth.error = new Error("Session expired");
      if (denial === "read-only") auth.user = { ...actor(), readOnly: true };
      if (denial === "impersonation cookie")
        document.cookie = "is_impersonating=1";
      const before = calls.length;
      await render();
      expect(details()).toHaveLength(0);
      expect(listItems()).toHaveLength(0);
      expect(container.querySelector("input,select,a")).toBeNull();
      expect(calls).toHaveLength(before);
      handlers[submissionsPath] = () => page([submission(123)]);
      auth.user = actor();
      auth.loading = false;
      auth.error = null;
      locked = false;
      document.cookie = "is_impersonating=; Max-Age=0";
      await render();
      await settle(() => old.resolve(page([submission(999)])));
      expect(container.textContent).toContain("Action 123");
      expect(container.textContent).not.toContain("Action 999");
      expect(details()).toHaveLength(0);
    }
  );
  it("does not poll or refetch on focus, reconnect, or ordinary rerender", async () => {
    await render();
    const before = calls.length;
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    await render();
    await settle();
    expect(calls).toHaveLength(before);
    const options = queryClient
      .getQueryCache()
      .getAll()
      .map(query => query.options as any);
    expect(options.length).toBeGreaterThan(0);
    expect(
      options.every(
        option =>
          option.retry === false &&
          option.refetchInterval === false &&
          option.refetchOnWindowFocus === false &&
          option.refetchOnReconnect === false &&
          option.refetchOnMount === false
      )
    ).toBe(true);
  });
  it("constrains long content at mobile width with full-width panel, shrinkable columns, wrapping and no table/profile links", async () => {
    const item = submission();
    item.agent.name = "A".repeat(300);
    item.plan.title = "Title".repeat(100);
    item.assignment.evidenceFileName = "File".repeat(100);
    handlers[submissionsPath] = () => page([item]);
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 320,
    });
    container.style.width = "320px";
    await render();
    await click("View submission");
    const panel = container.querySelector(
      "section[aria-labelledby]"
    ) as HTMLElement;
    expect(panel.classList.contains("w-full")).toBe(true);
    expect(panel.classList.contains("min-w-0")).toBe(true);
    expect(panel.classList.contains("max-w-full")).toBe(true);
    expect(panel.style.backgroundColor).toBe("#eef8f6");
    const grid = container.querySelector(".grid")!;
    expect(grid.classList.contains("grid-cols-1")).toBe(true);
    expect(grid.className).toContain("minmax(0,");
    for (const field of Array.from(
      container.querySelectorAll("input,select")
    )) {
      expect(field.classList.contains("w-full")).toBe(true);
      expect(field.classList.contains("min-w-0")).toBe(true);
    }
    expect(listItems()[0].className).toContain("[overflow-wrap:anywhere]");
    expect(container.querySelector(".flex-col.sm\\:flex-row")).toBeTruthy();
    for (const element of Array.from(container.querySelectorAll("button,a"))) {
      expect(element.classList.contains("max-w-full")).toBe(true);
      expect(element.classList.contains("whitespace-normal")).toBe(true);
    }
    expect(container.querySelector("table")).toBeNull();
    expect(
      Array.from(container.querySelectorAll("a")).every(link =>
        link.href.startsWith("http")
      )
    ).toBe(true);
    expect(container.innerHTML).not.toMatch(
      /min-w-\[|w-\[\d+px\]|overflow-x-scroll/
    );
  });
});
