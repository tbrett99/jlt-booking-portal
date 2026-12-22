// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CampaignDeliverySummary } from "@shared/campaign-delivery";

const state = vi.hoisted(() => ({
  campaigns: [] as any[], recipients: [] as any[], stats: undefined as any,
  loading: false, refreshing: false,
  error: null as Error | null, recipientError: null as Error | null, statsError: null as Error | null,
  refetch: vi.fn(), recipientRefetch: vi.fn(), statsRefetch: vi.fn(),
  invalidateRecipients: vi.fn(), invalidateStats: vi.fn(),
  listQuery: vi.fn(), recipientsQuery: vi.fn(), statsQuery: vi.fn(),
  mutation: vi.fn(), callbacks: {} as Record<string, any>,
  success: vi.fn(), warning: vi.fn(), info: vi.fn(), toastError: vi.fn(),
  network: vi.fn(() => { throw new Error("Network is forbidden in email issue UI tests"); }),
}));

// Only external RPC, notifications and the unrelated branding workspace are
// isolated. The actual page, Radix controls and HTML/visual email editor mount.
vi.mock("@/lib/trpc", () => {
  const mutation = (name: string) => ({ useMutation: (options: any) => {
    state.callbacks[name] = options;
    return { mutate: (input: unknown) => state.mutation(name, input),
      mutateAsync: () => { throw new Error("Uploads are forbidden in email issue UI tests"); }, isPending: false };
  } });
  const emptyQuery = { useQuery: () => ({ data: [], refetch: state.refetch, isLoading: false }) };
  return { trpc: {
    useUtils: () => ({ crm: { campaigns: {
      recipients: { invalidate: state.invalidateRecipients }, stats: { invalidate: state.invalidateStats },
    } } }),
    crm: {
      campaigns: {
        list: { useQuery: (input: unknown, options: unknown) => {
          state.listQuery(input, options);
          return { data: state.campaigns, isLoading: state.loading, isFetching: state.refreshing,
            error: state.error, refetch: state.refetch, dataUpdatedAt: Date.UTC(2026, 11, 22, 14) };
        } },
        recipients: { useQuery: (input: unknown, options: any) => {
          state.recipientsQuery(input, options);
          return { data: options?.enabled === false ? undefined : state.recipients,
            isLoading: false, isFetching: false, error: state.recipientError, refetch: state.recipientRefetch };
        } },
        stats: { useQuery: (input: unknown, options: any) => {
          state.statsQuery(input, options);
          return { data: options?.enabled === false ? undefined : state.stats,
            isLoading: false, isFetching: false, error: state.statsError, refetch: state.statsRefetch };
        } },
        create: mutation("create"), update: mutation("update"), send: mutation("send"),
        resendOne: mutation("resendOne"), resendUnopenedAll: mutation("resendUnopenedAll"),
      },
      emailTemplates: { list: emptyQuery, create: mutation("templateCreate"), update: mutation("templateUpdate"), delete: mutation("templateDelete") },
      dripWorkflows: { list: emptyQuery, create: mutation("workflowCreate"), delete: mutation("workflowDelete") },
      agentCrm: { listTags: emptyQuery },
      emailBranding: { get: { useQuery: () => ({ data: undefined }) }, uploadImage: mutation("uploadImage") },
    },
  } };
});
vi.mock("sonner", () => ({ toast: {
  success: state.success, warning: state.warning, info: state.info, error: state.toastError,
} }));
vi.mock("./EmailBrandingEditor", () => ({ default: () => React.createElement("div", null, "Email branding editor") }));

import EmailMarketing from "./EmailMarketing";

let root: Root, container: HTMLDivElement;
const reason = "Recipient unsubscribed from marketing emails";
const source = '<table role="presentation" style="width:100%;background:#abc"><tr><td style="padding:18px">Hello {{first_name}} &amp; {{email}}</td></tr></table>\n<!-- keep source -->';
function summary(overrides: Partial<CampaignDeliverySummary> = {}): CampaignDeliverySummary {
  return { total: 399, queued: 0, accepted: 0, delivered: 0, opened: 0, clicked: 0,
    failed: 399, bounced: 0, complained: 0, issues: 399,
    failureReasons: [{ reason, count: 399 }], status: "failed", ...overrides };
}
function campaign(id = 1, overrides: Record<string, any> = {}) {
  return { id, name: `Historical campaign ${id}`, subject: "Campaign news", audienceType: "agent",
    status: "sent", totalRecipients: 399, bodyHtml: "<p>News</p>", segmentFilters: null,
    delivery: summary(), ...overrides };
}
function recipient(id: number, status: string, failedReason: string | null = null) {
  return { id, recipientEmail: `attempt${id}@example.test`, recipientName: `Attempt ${id}`,
    recipientType: "agent", status, failedReason, sentAt: null, openedAt: null };
}
async function render() { await act(async () => root.render(React.createElement(EmailMarketing))); }
function text() { return container.textContent ?? ""; }
function panel() {
  const found = container.querySelector<HTMLElement>('[role="alert"][aria-label="Campaign delivery failures"]');
  expect(found).toBeTruthy();
  return found!;
}
function card(id = 1) {
  const found = container.querySelector<HTMLElement>(`[aria-label="Campaign Historical campaign ${id}"]`);
  expect(found).toBeTruthy();
  return found!;
}
function count(label: string, id = 1) {
  return Array.from(card(id).querySelectorAll("dt")).find(node => node.textContent === label)?.nextElementSibling?.textContent;
}
function button(label: string, within: ParentNode = container) {
  const found = Array.from(within.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.trim() === label);
  expect(found, `button ${label}`).toBeTruthy();
  return found!;
}
async function press(node: HTMLElement) {
  await act(async () => {
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); node.click();
  });
}
async function click(label: string, within?: ParentNode) { await press(button(label, within)); }
function neutral(node: Element) {
  for (const element of [node, ...Array.from(node.querySelectorAll("*"))]) {
    expect(element.getAttribute("class") ?? "").not.toMatch(/(?:bg|border|text)-red-|(?:bg|text)-destructive/);
  }
}
async function selectAnalyticsCampaign(id = 1) {
  await click("Analytics");
  await press(container.querySelector<HTMLButtonElement>('[role="combobox"]')!);
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent === `Historical campaign ${id}`);
  expect(option).toBeTruthy();
  await act(async () => { option!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", state.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { state.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { state.network(); } });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ measureText: () => ({ width: 0 }) } as any);
  vi.spyOn(window, "confirm").mockReturnValue(false);
  state.campaigns = [campaign()]; state.recipients = []; state.stats = undefined;
  state.loading = state.refreshing = false;
  state.error = state.recipientError = state.statsError = null; state.callbacks = {};
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  expect(state.network).not.toHaveBeenCalled();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("compact delivery issue history (offline actual-page DOM)", () => {
  it("collapses dozens of historical failures by default without repeated reason text or red surfaces", async () => {
    state.campaigns = Array.from({ length: 36 }, (_, index) => campaign(index + 1));
    await render();
    expect(panel().textContent).toContain("36 campaigns with recorded delivery issues");
    expect(panel().textContent).toContain("Failures, bounces or complaints were recorded.");
    expect(panel().textContent).toContain("Nothing will be retried automatically.");
    expect(panel().getAttribute("aria-live")).toBe("polite");
    const toggle = button("View issue history", panel());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const history = document.getElementById(toggle.getAttribute("aria-controls")!);
    expect(history?.hidden).toBe(true);
    expect(panel().querySelectorAll("li")).toHaveLength(0);
    expect(text()).not.toContain(reason);
    expect(text()).not.toContain("Campaign delivery needs attention");
    expect(panel().className).toContain("bg-teal-50/50");
    neutral(panel());
    for (let id = 1; id <= 36; id++) {
      neutral(card(id));
      expect(card(id).textContent).toContain("Failed");
      expect(count("Failed", id)).toBe("399");
      expect(count("Accepted by email provider", id)).toBe("0");
      expect(count("Confirmed delivery", id)).toBe("0");
    }
    expect(state.recipientsQuery).not.toHaveBeenCalled();
    expect(state.mutation).not.toHaveBeenCalled();
    expect(state.listQuery).toHaveBeenCalledWith(undefined, { refetchInterval: 30_000 });
  });

  it("expands the exact failure, bounce, complaint and unsubscribe reason history and collapses it again", async () => {
    state.campaigns = Array.from({ length: 32 }, (_, index) => campaign(index + 1, { delivery: summary({
      total: 7, failed: 4, bounced: 2, complained: 1, issues: 7,
      failureReasons: [{ reason, count: 4 }, { reason: "Mailbox rejected", count: 2 }, { reason: "Complaint", count: 1 }],
    }) }));
    await render(); await click("View issue history", panel());
    expect(button("Hide issue history", panel()).getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("campaign-delivery-issue-history")?.hidden).toBe(false);
    const rows = panel().querySelectorAll("li");
    expect(rows).toHaveLength(32);
    for (const row of rows) {
      expect(row.textContent).toContain("4 failed · 2 bounced · 1 complaints · 7 total attempts");
      expect(row.textContent).toContain(`${reason} (4) · Mailbox rejected (2) · Complaint (1)`);
    }
    expect(text().split(reason)).toHaveLength(33); // Once per history row, not duplicated on collapsed cards.
    expect(count("Failed")).toBe("4"); expect(count("Bounced")).toBe("2"); expect(count("Complaints")).toBe("1");
    neutral(panel());
    await click("Hide issue history", panel());
    expect(panel().querySelectorAll("li")).toHaveLength(0);
    expect(text()).not.toContain(reason);
    expect(state.recipientsQuery).not.toHaveBeenCalled();
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("inspects the selected campaign recipients and refreshes evidence without sending or retrying anything", async () => {
    state.campaigns = Array.from({ length: 30 }, (_, index) => campaign(index + 1));
    state.recipients = [recipient(1, "failed", reason), recipient(2, "queued")];
    await render(); await click("View issue history", panel());
    await click("Inspect recipients for Historical campaign 30", panel());
    expect(card(30).querySelector('[aria-label="Campaign recipient attempts"]')).toBeTruthy();
    expect(card(1).querySelector('[aria-label="Campaign recipient attempts"]')).toBeNull();
    expect(button("Recipients", card(30)).getAttribute("aria-expanded")).toBe("true");
    expect(state.recipientsQuery).toHaveBeenCalledWith({ campaignId: 30 }, { refetchInterval: 30_000 });
    expect(card(30).textContent).toContain(`Reasons: ${reason} (399)`);
    expect(card(30).textContent).toContain("attempt1@example.test");
    neutral(card(30));
    await click("Refresh recipients", card(30));
    await click("Refresh delivery");
    expect(state.recipientRefetch).toHaveBeenCalledTimes(1);
    expect(state.refetch).toHaveBeenCalledTimes(1);
    expect(state.invalidateRecipients).toHaveBeenCalledTimes(1);
    expect(state.invalidateStats).toHaveBeenCalledTimes(1);
    expect(state.mutation).not.toHaveBeenCalled();
    await click("Hide issue history", panel());
    expect(card(30).querySelector('[aria-label="Campaign recipient attempts"]')).toBeTruthy();
    await click("Recipients", card(30));
    expect(text()).not.toContain(reason);
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("counts only recorded issue campaigns and never turns two queued attempts into sent or delivered", async () => {
    state.campaigns = [campaign(), campaign(2, { delivery: summary({ failed: 0, bounced: 2, issues: 2, status: "partial_failure" }) }),
      campaign(3, { delivery: summary({ total: 2, queued: 2, failed: 0, issues: 0, failureReasons: [], status: "sending" }) }),
      campaign(4, { delivery: summary({ total: 2, queued: 2, failed: 0, issues: 0, failureReasons: [], status: "queued" }) }),
      campaign(5, { status: "failed", delivery: summary({ failed: 0, issues: 0, accepted: 399, delivered: 3, failureReasons: [], status: "complete" }) }),
      campaign(6, { delivery: undefined })];
    await render();
    expect(panel().textContent).toContain("2 campaigns with recorded delivery issues");
    expect(card(3).textContent).toContain("Sending"); expect(card(4).textContent).toContain("Queued");
    for (const id of [3, 4]) {
      expect(count("Queued", id)).toBe("2");
      expect(count("Accepted by email provider", id)).toBe("0"); expect(count("Confirmed delivery", id)).toBe("0");
      expect(card(id).textContent).not.toContain("Processing complete");
    }
    expect(count("Accepted by email provider", 5)).toBe("399"); expect(count("Confirmed delivery", 5)).toBe("3");
    expect(card(6).textContent).toContain("Delivery counts unavailable");
    expect(text()).toContain("Provider acceptance does not confirm delivery");
    expect(text()).not.toMatch(/Sent to\s*399/i);
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("shows the two confirmed merged records as excluded rather than still sending", async () => {
    state.campaigns = [campaign(1, { status: "sending", delivery: summary({ total: 399, accepted: 397,
      delivered: 219, opened: 219, clicked: 88, queued: 0, excluded: 2, failed: 0, issues: 0,
      failureReasons: [], status: "complete" }) })];
    await render();
    expect(card().textContent).toContain("Processing complete");
    expect(card().textContent).not.toContain("Sending");
    expect(count("Queued")).toBe("0"); expect(count("Excluded")).toBe("2");
    expect(count("Accepted by email provider")).toBe("397"); expect(count("Confirmed delivery")).toBe("219");
    expect(count("Failed")).toBe("0"); expect(card().textContent).toContain("Total attempts: 399");
    expect(card().textContent).toContain("2 merged agent records were excluded, not sent");
    expect(container.querySelector('[aria-label="Campaign delivery failures"]')).toBeNull();
    neutral(card()); expect(state.mutation).not.toHaveBeenCalled();
  });

  it("shows both 399-attempt campaigns complete with 397 accepted and two exclusions each", async () => {
    state.campaigns = [150062, 150063].map((id, index) => campaign(id, { status: "sending",
      delivery: summary({ total: 399, accepted: 397, delivered: index === 0 ? 245 : 219,
        queued: 0, excluded: 2, failed: 0, issues: 0, failureReasons: [], status: "complete" }) }));
    await render();
    for (const id of [150062, 150063]) {
      expect(card(id).textContent).toContain("Processing complete");
      expect(card(id).textContent).not.toContain("Sending");
      expect(count("Queued", id)).toBe("0"); expect(count("Excluded", id)).toBe("2");
      expect(count("Accepted by email provider", id)).toBe("397");
      expect(card(id).textContent).toContain("Total attempts: 399");
    }
    expect(count("Confirmed delivery", 150062)).toBe("245");
    expect(count("Confirmed delivery", 150063)).toBe("219");
    expect(text()).not.toMatch(/Sent to\s*399/i); expect(state.mutation).not.toHaveBeenCalled();
  });

  it("completes an excluded-only campaign without claiming any email acceptance or delivery", async () => {
    state.campaigns = [campaign(1, { status: "sending", delivery: summary({ total: 2, accepted: 0,
      delivered: 0, queued: 0, excluded: 2, failed: 0, issues: 0, failureReasons: [], status: "complete" }) })];
    await render();
    expect(card().textContent).toContain("Processing complete");
    expect(count("Excluded")).toBe("2"); expect(count("Queued")).toBe("0");
    expect(count("Accepted by email provider")).toBe("0"); expect(count("Confirmed delivery")).toBe("0");
    expect(card().textContent).toContain("excluded, not sent");
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("retains excluded and provider delivery distinctions in analytics", async () => {
    state.stats = { total: 399, sent: 399, delivery: summary({ total: 399, accepted: 397, delivered: 245,
      opened: 245, clicked: 85, queued: 0, excluded: 2, failed: 0, issues: 0, failureReasons: [], status: "complete" }) };
    await render(); await selectAnalyticsCampaign();
    expect(text()).toContain("Excluded: 2 merged agent records, not sent");
    expect(text()).toContain("397"); expect(text()).toContain("245");
    expect(text()).toContain("Provider acceptance is not confirmed delivery");
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("keeps stale-read warnings and recorded history even when the summary is unavailable", async () => {
    state.error = new Error("Offline refresh failed"); state.campaigns = [campaign(1, { delivery: summary({ status: "unavailable" }) })];
    await render();
    const warning = Array.from(container.querySelectorAll('[role="alert"]')).find(node => node !== panel());
    expect(warning?.textContent).toContain("Could not refresh campaign delivery: Offline refresh failed");
    expect(warning?.textContent).toContain("Showing last loaded counts; they may be out of date");
    neutral(warning!);
    expect(panel().textContent).toContain("1 campaign with recorded delivery issues");
    expect(panel().textContent).toContain("These are the last loaded results");
    expect(card().textContent).toContain("Delivery counts unavailable");
    await click("View issue history", panel());
    expect(panel().textContent).toContain("399 failed"); expect(panel().textContent).toContain(`${reason} (399)`);
    await click("Refresh delivery");
    expect(state.refetch).toHaveBeenCalledTimes(1); expect(state.mutation).not.toHaveBeenCalled();
  });

  it("preserves loading, refresh and unavailable states instead of claiming an empty or successful result", async () => {
    state.campaigns = []; state.loading = state.refreshing = true;
    await render(); expect(text()).toContain("Loading campaign delivery"); expect(text()).not.toContain("No campaigns yet");
    state.campaigns = [campaign()]; state.loading = false;
    await render(); expect(text()).toContain("Refreshing campaign delivery"); expect(text()).toContain("Last loaded:");
    state.campaigns = []; state.refreshing = false; state.error = new Error("Offline");
    await render(); expect(text()).toContain("Delivery status is unavailable"); expect(text()).not.toContain("No campaigns yet");
    expect(container.querySelector('[aria-label="Campaign delivery failures"]')).toBeNull();
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("omits the history panel for campaigns with no actual issues", async () => {
    state.campaigns = [campaign(1, { status: "failed", delivery: summary({ failed: 0, issues: 0, accepted: 399, delivered: 12, failureReasons: [], status: "complete" }) })];
    await render();
    expect(container.querySelector('[aria-label="Campaign delivery failures"]')).toBeNull();
    expect(count("Failed")).toBe("0"); expect(count("Confirmed delivery")).toBe("12");
    expect(text()).not.toContain("Failure alert not yet recorded"); expect(state.mutation).not.toHaveBeenCalled();
  });

  it("preserves every recipient filter and the unopened duplicate warning and cancellation", async () => {
    state.recipients = [recipient(1, "failed", reason), recipient(2, "queued"), recipient(3, "opened"), recipient(4, "clicked"), recipient(5, "sent")];
    await render(); await click("Recipients", card());
    const table = card().querySelector('[aria-label="Recipient attempt details"]')!;
    expect(table.className).toContain("overflow-x-auto");
    expect(table.querySelector("table")?.className).toContain("min-w-");
    for (const [filter, expected] of [["All", 5], ["Opened", 2], ["Unopened", 3], ["Failed", 1], ["Queued", 1]] as const) {
      await click(filter, card());
      expect(button(filter, card()).getAttribute("aria-pressed")).toBe("true");
      expect(table.querySelectorAll("tbody tr")).toHaveLength(expected);
      if (filter === "Failed") expect(table.textContent).toContain(reason);
      if (filter === "Queued") expect(table.textContent).toContain("attempt2@example.test");
    }
    expect(card().textContent).toContain("Each row is a send attempt, not a unique recipient");
    expect(button("Unopened", card()).title).toContain("Includes failed and queued");
    expect(button("Resend to all unopened", card()).title).toContain("may create duplicates");
    await click("Resend to all unopened", card());
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("Resend to all 3 unopened recipient attempts?"));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("may send duplicates"));
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("retains genuine recipient read-error roles, messages and manual refresh without retrying", async () => {
    state.recipientError = new Error("Recipient details offline"); state.recipients = [recipient(1, "failed", reason)];
    await render(); await click("Recipients", card());
    const warning = card().querySelector('[role="alert"]');
    expect(warning?.textContent).toContain("Could not refresh recipients: Recipient details offline");
    expect(warning?.textContent).toContain("Showing last loaded attempts");
    expect(warning?.className).toContain("text-red-700");
    await click("Refresh recipients", card());
    expect(state.recipientRefetch).toHaveBeenCalledTimes(1); expect(state.mutation).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, false, "Failure alert not yet recorded", false],
    [null, true, "Alert status unavailable", false],
    [{ inAppCreated: true, emailState: "pending", acceptedAt: null }, false, "Alert email pending", false],
    [{ inAppCreated: true, emailState: "accepted", acceptedAt: "2026-12-22T14:00:00Z" }, false, "Alert email accepted by provider, not confirmed delivered", false],
    [{ inAppCreated: false, emailState: "failed", emailError: "Alert provider unavailable", acceptedAt: null }, false, "Alert email failed. Alert provider unavailable", true],
    [{ inAppCreated: true, emailState: "uncertain", emailError: "Acceptance timed out", acceptedAt: null }, false, "Alert email outcome uncertain; provider acceptance cannot be confirmed. Acceptance timed out", true],
  ])("keeps failure notification health intact %#", async (failureAlert, failureAlertUnavailable, expected, warning) => {
    state.campaigns = [campaign(1, { failureAlert, failureAlertUnavailable })];
    await render();
    const message = Array.from(card().querySelectorAll("p")).find(node => node.textContent?.includes(expected as string));
    expect(message, String(expected)).toBeTruthy();
    if (warning) { expect(message?.getAttribute("role")).toBe("status"); expect(message?.className).toContain("text-red-700"); }
    expect(message?.className).not.toContain("green");
    expect(button("View issue history", panel()).getAttribute("aria-expanded")).toBe("false");
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("keeps analytics evidence and genuine errors but uses neutral issue badges and reason styling", async () => {
    state.stats = { total: 999, sent: 999, failed: 0, delivery: summary({ total: 10, accepted: 6, delivered: 2, failed: 4, issues: 4, status: "partial_failure" }) };
    state.recipients = [recipient(1, "failed", reason), recipient(2, "bounced", "Mailbox rejected"), recipient(3, "complained", "Complaint")];
    await render(); await selectAnalyticsCampaign();
    const values = Array.from(container.querySelectorAll('[data-slot="card-content"] > p.text-2xl')).map(node => node.textContent);
    expect(values).toEqual(["10", "6", "2", "4"]);
    expect(text()).not.toContain("999"); expect(text()).not.toContain("Total Sent");
    expect(text()).toContain("Provider acceptance is not confirmed delivery");
    expect(text()).toContain(reason); expect(text()).toContain("Bounced: 0 · Complaints: 0");
    const region = container.querySelector('[aria-label="Analytics recipient attempt details"]')!;
    neutral(region);
    expect(Array.from(region.querySelectorAll("th")).map(node => node.textContent)).toContain("Failure reason");
    expect(region.textContent).toContain("Failed"); expect(region.textContent).toContain("Bounced"); expect(region.textContent).toContain("Complaint");
    expect(container.querySelector(".lucide-circle-alert.text-amber-600")).toBeTruthy();
    expect(state.statsQuery).toHaveBeenCalledWith({ campaignId: 1 }, { enabled: true, refetchInterval: 30_000 });
    state.statsError = new Error("Analytics offline"); state.recipientError = new Error("Recipient ledger offline");
    await render();
    expect(text()).toContain("Could not refresh analytics: Analytics offline");
    expect(text()).toContain("Could not refresh recipient details: Recipient ledger offline");
    expect(text()).toContain("Showing last loaded counts; they may be out of date");
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(2);
    await click("Refresh analytics");
    expect(state.statsRefetch).toHaveBeenCalledTimes(1); expect(state.recipientRefetch).toHaveBeenCalledTimes(1);
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("leaves real HTML source, preview and explicit conversion controls unchanged when editing a draft", async () => {
    state.campaigns = [campaign(1, { status: "draft", audienceType: "prospect", bodyHtml: source,
      delivery: summary({ total: 0, failed: 0, issues: 0, failureReasons: [], status: "draft" }) })];
    await render(); await press(card().querySelector<HTMLButtonElement>('button[title="Edit"]')!);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const modes = dialog.querySelector('[role="group"][aria-label="Email body mode"]')!;
    expect(button("HTML", modes).getAttribute("aria-pressed")).toBe("true");
    expect(dialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="Email body HTML"]')?.value).toBe(source);
    await click("Preview", modes);
    const frame = dialog.querySelector<HTMLIFrameElement>('iframe[title="Email body preview"]')!;
    expect(frame.getAttribute("sandbox")).toBe(""); expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.getAttribute("srcdoc")).toContain("{{first_name}}");
    expect(dialog.textContent).toContain("Email preview (approximate rendering)");
    await click("HTML", modes); await click("Edit", modes);
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("may remove or change tables, inline CSS");
    await click("Keep HTML", document.body);
    expect(dialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="Email body HTML"]')?.value).toBe(source);
    expect(dialog.querySelector(".ProseMirror")).toBeNull();
    expect(button("Save Campaign", dialog).disabled).toBe(false);
    await click("Cancel", dialog);
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("retains the real visual editor default and explicit send confirmation without mutating on open", async () => {
    state.campaigns = [campaign(1, { status: "draft", delivery: summary({ total: 0, failed: 0, issues: 0, failureReasons: [], status: "draft" }) })];
    await render(); await click("New Campaign");
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const modes = dialog.querySelector('[role="group"][aria-label="Email body mode"]')!;
    expect(button("Edit", modes).getAttribute("aria-pressed")).toBe("true");
    expect(dialog.querySelector(".ProseMirror")).toBeTruthy();
    expect(dialog.querySelector('[aria-label="Bold"]')).toBeTruthy();
    expect(state.mutation).not.toHaveBeenCalled();
    await click("Cancel", dialog); await click("Send", card());
    expect(document.body.textContent).toContain("Confirm Send");
    expect(document.body.textContent).toContain("This cannot be undone");
    expect(state.mutation).not.toHaveBeenCalled();
    await click("Cancel", document.body); expect(state.mutation).not.toHaveBeenCalled();
    await click("Send", card()); await click("Yes, Send Now", document.body);
    expect(state.mutation).toHaveBeenCalledTimes(1);
    expect(state.mutation).toHaveBeenCalledWith("send", { campaignId: 1, baseUrl: window.location.origin });
  });

  it("keeps explicit resend mutations and truthful queued, failed and mixed-result notifications", async () => {
    state.recipients = [recipient(1, "failed", reason)];
    await render(); await click("Recipients", card()); expect(state.mutation).not.toHaveBeenCalled();
    await click("Resend", card());
    expect(state.mutation).toHaveBeenCalledTimes(1);
    expect(state.mutation).toHaveBeenCalledWith("resendOne", { sendId: 1 });
    await act(async () => state.callbacks.resendOne.onSuccess({ success: false }));
    expect(state.toastError).toHaveBeenCalledWith(expect.stringContaining("Resend failed")); expect(state.success).not.toHaveBeenCalled();
    await act(async () => state.callbacks.send.onSuccess({ recipientCount: 2 }));
    expect(state.success).toHaveBeenCalledWith("Campaign queued: 2 recipients. Provider acceptance and delivery are not yet confirmed.");
    state.success.mockClear();
    await act(async () => state.callbacks.resendUnopenedAll.onSuccess({ success: false, count: 2, failed: 397 }));
    expect(state.warning).toHaveBeenCalledWith(expect.stringContaining("2 accepted by email provider; 397 failed"));
    expect(state.success).not.toHaveBeenCalled();
    await act(async () => state.callbacks.resendOne.onError(new Error("Provider rejected this attempt")));
    expect(state.toastError).toHaveBeenCalledWith("Provider rejected this attempt");
    expect(state.mutation).toHaveBeenCalledTimes(1);
  });
});
