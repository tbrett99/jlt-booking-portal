// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CampaignDeliverySummary } from "@shared/campaign-delivery";

const state = vi.hoisted(() => ({
  campaigns: [] as any[],
  recipients: [] as any[],
  stats: undefined as any,
  loading: false,
  refreshing: false,
  error: null as Error | null,
  recipientError: null as Error | null,
  statsError: null as Error | null,
  refetch: vi.fn(),
  recipientRefetch: vi.fn(),
  statsRefetch: vi.fn(),
  invalidateRecipients: vi.fn(),
  invalidateStats: vi.fn(),
  listQuery: vi.fn(),
  recipientsQuery: vi.fn(),
  statsQuery: vi.fn(),
  mutation: vi.fn(),
  callbacks: {} as Record<string, any>,
  success: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  toastError: vi.fn(),
  network: vi.fn(() => { throw new Error("Network is forbidden in delivery UI tests"); }),
}));

vi.mock("@/lib/trpc", () => {
  const mutation = (name: string) => ({
    useMutation: (options: any) => {
      state.callbacks[name] = options;
      return { mutate: (input: unknown) => state.mutation(name, input), isPending: false };
    },
  });
  const emptyQuery = { useQuery: () => ({ data: [], refetch: state.refetch, isLoading: false }) };
  return {
    trpc: {
      useUtils: () => ({ crm: { campaigns: {
        recipients: { invalidate: state.invalidateRecipients },
        stats: { invalidate: state.invalidateStats },
      } } }),
      crm: {
        campaigns: {
          list: { useQuery: (input: unknown, options: unknown) => {
            state.listQuery(input, options);
            return { data: state.campaigns, isLoading: state.loading, isFetching: state.refreshing,
              error: state.error, refetch: state.refetch, dataUpdatedAt: Date.UTC(2026, 11, 15, 17) };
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
        emailBranding: { get: { useQuery: () => ({ data: undefined }) } },
      },
    },
  };
});
vi.mock("sonner", () => ({ toast: {
  success: state.success, warning: state.warning, info: state.info, error: state.toastError,
} }));
// The page, cards, tabs, dialogs, filters and tables are real. Only the unrelated
// rich editor and branding editor are isolated, alongside the RPC boundary.
vi.mock("@/components/RichEmailEditor", () => ({
  RichEmailEditor: ({ value, onChange }: any) => <textarea aria-label="Email body" value={value} onChange={e => onChange(e.target.value)} />,
}));
vi.mock("./EmailBrandingEditor", () => ({ default: () => <div>Email branding editor</div> }));

import EmailMarketing from "./EmailMarketing";

let root: Root;
let container: HTMLDivElement;
function summary(overrides: Partial<CampaignDeliverySummary> = {}): CampaignDeliverySummary {
  return { total: 399, queued: 0, accepted: 0, delivered: 0, opened: 0, clicked: 0,
    failed: 399, bounced: 0, complained: 0, issues: 399,
    failureReasons: [{ reason: "Email provider API key is not configured", count: 399 }],
    status: "failed", ...overrides };
}
function campaign(overrides: Record<string, any> = {}) {
  return { id: 1, name: "December update", subject: "Our December news", audienceType: "agent",
    status: "sent", totalRecipients: 399, bodyHtml: "<p>News</p>", segmentFilters: null,
    delivery: summary(), ...overrides };
}
function recipient(id: number, status: string, failedReason: string | null = null) {
  return { id, recipientEmail: `attempt${id}@example.test`, recipientName: `Attempt ${id}`,
    recipientType: "agent", status, failedReason, sentAt: null, openedAt: null };
}
async function render() {
  await act(async () => root.render(<EmailMarketing />));
}
function text() { return container.textContent ?? ""; }
async function click(label: string, exact = true) {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(node =>
    exact ? node.textContent?.trim() === label : node.textContent?.includes(label));
  expect(button, `button ${label}`).toBeTruthy();
  await act(async () => {
    button!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    button!.click();
  });
}
async function selectAnalyticsCampaign(name = "December update") {
  await click("Analytics");
  const trigger = container.querySelector<HTMLButtonElement>('[role="combobox"]');
  expect(trigger).toBeTruthy();
  await act(async () => trigger!.click());
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent === name);
  expect(option).toBeTruthy();
  await act(async () => {
    option!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}
function card() {
  const node = container.querySelector('[aria-label="Campaign December update"]');
  expect(node).toBeTruthy();
  return node!;
}
function count(label: string) {
  return Array.from(card().querySelectorAll("dt")).find(node => node.textContent === label)?.nextElementSibling?.textContent;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", state.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { state.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { state.network(); } });
  vi.spyOn(window, "confirm").mockReturnValue(false);
  state.campaigns = [campaign()];
  state.recipients = [];
  state.stats = undefined;
  state.loading = false;
  state.refreshing = false;
  state.error = state.recipientError = state.statsError = null;
  state.callbacks = {};
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(state.network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("campaign delivery visibility (offline real-page DOM)", () => {
  it("prominently exposes all 399 failed attempts even when the DB campaign status is sent", async () => {
    await render();
    const banner = container.querySelector('[role="alert"][aria-label="Campaign delivery failures"]');
    expect(banner).toBeTruthy();
    expect(banner!.className).toContain("bg-teal-50/50");
    expect(banner!.textContent).toContain("1 campaign with recorded delivery issues");
    expect(banner!.textContent).not.toContain("Email provider API key is not configured");
    await click("View issue history");
    expect(banner!.textContent).toContain("399 failed");
    expect(banner!.textContent).toContain("Email provider API key is not configured (399)");
    expect(card().textContent).toContain("Failed");
    expect(count("Failed")).toBe("399");
    expect(count("Accepted by email provider")).toBe("0");
    expect(count("Confirmed delivery")).toBe("0");
    expect(text()).not.toMatch(/Sent to\s*399/i);
    expect(card().querySelector(".lucide-circle-check")).toBeNull();
    expect(state.mutation).not.toHaveBeenCalled();
    expect(state.listQuery).toHaveBeenCalledWith(undefined, { refetchInterval: 30_000 });
  });

  it("keeps provider acceptance distinct from confirmed delivery and does not infer failures from the DB flag", async () => {
    state.campaigns = [campaign({ status: "failed", delivery: summary({ total: 12, failed: 0, issues: 0,
      accepted: 12, delivered: 3, opened: 2, clicked: 1, failureReasons: [], status: "complete" }) })];
    await render();
    expect(count("Accepted by email provider")).toBe("12");
    expect(count("Confirmed delivery")).toBe("3");
    expect(count("Failed")).toBe("0");
    expect(text()).toContain("Provider acceptance does not confirm delivery");
    expect(text()).toContain("Total attempts: 12");
    expect(container.querySelector('[aria-label="Campaign delivery failures"]')).toBeNull();
    expect(text()).not.toContain("Sent to");
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("does not mark merely queued attempts as sent or delivered", async () => {
    state.campaigns = [campaign({ delivery: summary({ total: 399, queued: 399, failed: 0, issues: 0, failureReasons: [], status: "queued" }) })];
    await render();
    expect(count("Queued")).toBe("399");
    expect(count("Accepted by email provider")).toBe("0");
    expect(count("Confirmed delivery")).toBe("0");
    expect(card().textContent).not.toContain("Sent to");
    expect(card().querySelector(".lucide-circle-check")).toBeNull();
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it.each(["failed", "sending"])("allows recipient inspection for %s campaigns and filters failed/queued attempts with reasons", async status => {
    state.campaigns = [campaign({ status })];
    state.recipients = [recipient(1, "failed", "Provider rejected: sender domain not verified"), recipient(2, "queued"), recipient(3, "sent")];
    await render();
    await click("Recipients");
    expect(text()).toContain("Provider rejected: sender domain not verified");
    expect(text()).toContain("Accepted by email provider");
    expect(state.recipientsQuery).toHaveBeenCalledWith({ campaignId: 1 }, { refetchInterval: 30_000 });
    const region = container.querySelector('[aria-label="Recipient attempt details"]')!;
    expect(region.className).toContain("overflow-x-auto");
    expect(region.querySelector("table")!.className).toContain("min-w-");
    await click("Failed");
    expect(region.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(region.textContent).toContain("attempt1@example.test");
    expect(region.textContent).not.toContain("attempt2@example.test");
    expect(region.textContent).toContain("Provider rejected: sender domain not verified");
    await click("Queued");
    expect(region.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(region.textContent).toContain("attempt2@example.test");
    expect(region.textContent).not.toContain("attempt1@example.test");
    expect(text()).toContain("Unopened includes failed and queued attempts");
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("shows campaign loading, refresh-in-progress and stale/read-error states without claiming an empty or successful result", async () => {
    state.campaigns = [];
    state.loading = state.refreshing = true;
    await render();
    expect(text()).toContain("Loading campaign delivery");
    expect(text()).not.toContain("No campaigns yet");
    state.campaigns = [campaign()];
    state.loading = false;
    await render();
    expect(text()).toContain("Refreshing campaign delivery");
    state.refreshing = false;
    state.error = new Error("Offline refresh failed");
    await render();
    expect(text()).toContain("Could not refresh campaign delivery: Offline refresh failed");
    expect(text()).toContain("Showing last loaded counts; they may be out of date");
    await click("View issue history");
    expect(text()).toContain("399 failed");
    await click("Refresh delivery");
    expect(state.refetch).toHaveBeenCalledTimes(1);
    expect(state.invalidateRecipients).toHaveBeenCalledTimes(1);
    expect(state.invalidateStats).toHaveBeenCalledTimes(1);
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("exposes missing summaries as unavailable rather than falling back to stored sent counts", async () => {
    state.campaigns = [campaign({ delivery: undefined })];
    await render();
    expect(card().textContent).toContain("Delivery status unavailable");
    expect(card().textContent).toContain("Delivery counts unavailable");
    expect(text()).not.toContain("Sent to");
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("still banners known failed attempts when an overall summary is unavailable", async () => {
    state.campaigns = [campaign({ delivery: summary({ status: "unavailable" }) })];
    await render();
    await click("View issue history");
    expect(container.querySelector('[aria-label="Campaign delivery failures"]')?.textContent).toContain("399 failed");
    expect(card().textContent).toContain("Delivery counts unavailable");
    expect(text()).not.toContain("Sent to");
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("banners bounces and complaints without relying on failed campaign flags", async () => {
    state.campaigns = [campaign({ delivery: summary({ total: 7, accepted: 4, delivered: 3,
      failed: 0, bounced: 2, complained: 1, issues: 3, status: "partial_failure",
      failureReasons: [{ reason: "Mailbox rejected", count: 2 }, { reason: "Complaint", count: 1 }] }) })];
    await render();
    await click("View issue history");
    await click("Recipients");
    const banner = container.querySelector('[aria-label="Campaign delivery failures"]');
    expect(banner?.textContent).toContain("0 failed · 2 bounced · 1 complaints");
    expect(count("Bounced")).toBe("2");
    expect(count("Complaints")).toBe("1");
    expect(card().textContent).toContain("Mailbox rejected (2)");
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, false, "Failure alert not yet recorded", false],
    [null, true, "Alert status unavailable", false],
    [{ inAppCreated: true, emailState: "pending", acceptedAt: null }, false, "Alert email pending", false],
    [{ inAppCreated: true, emailState: "accepted", acceptedAt: "2026-12-15T17:00:00Z" }, false, "Alert email accepted by provider, not confirmed delivered", false],
    [{ inAppCreated: false, emailState: "failed", emailError: "Alert provider unavailable", acceptedAt: null }, false, "Alert email failed. Alert provider unavailable", true],
    [{ inAppCreated: true, emailState: "uncertain", emailError: "Acceptance timed out", acceptedAt: null }, false, "Alert email outcome uncertain; provider acceptance cannot be confirmed. Acceptance timed out", true],
  ])("honestly renders optional alert health %#", async (failureAlert, failureAlertUnavailable, expected, warning) => {
    state.campaigns = [campaign({ failureAlert, failureAlertUnavailable })];
    await render();
    const message = Array.from(card().querySelectorAll("p")).find(node => node.textContent?.includes(expected as string));
    expect(message, String(expected)).toBeTruthy();
    if (warning) expect(message!.className).toContain("text-red-700");
    expect(message!.className).not.toContain("green");
    expect(container.querySelector('[aria-label="Campaign delivery failures"]')).toBeTruthy();
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("does not show failure-alert health for campaigns with no delivery issues", async () => {
    state.campaigns = [campaign({ delivery: summary({ failed: 0, issues: 0, accepted: 399,
      failureReasons: [], status: "complete" }), failureAlertUnavailable: true })];
    await render();
    expect(text()).not.toContain("Alert status unavailable");
    expect(text()).not.toContain("Failure alert not yet recorded");
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("shows recipient read errors and a read-only manual refresh", async () => {
    state.recipientError = new Error("Recipient details offline");
    await render();
    await click("Recipients");
    expect(text()).toContain("Could not refresh recipients: Recipient details offline");
    expect(text()).not.toContain("No recipients match this filter");
    await click("Refresh recipients");
    expect(state.recipientRefetch).toHaveBeenCalledTimes(1);
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("retains the unopened confirmation and never starts a resend when it is cancelled", async () => {
    state.recipients = [recipient(1, "failed", "Domain rejected"), recipient(2, "queued")];
    await render();
    await click("Recipients");
    const button = Array.from(container.querySelectorAll("button")).find(node => node.textContent?.includes("Resend to all unopened"));
    expect(button?.title).toContain("Unopened includes failed and queued");
    await click("Resend to all unopened");
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("may send duplicates"));
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("only invokes the existing single resend on an explicit click, and guards false success results", async () => {
    state.recipients = [recipient(1, "failed", "Domain rejected")];
    await render();
    expect(state.mutation).not.toHaveBeenCalled();
    await click("Recipients");
    expect(state.mutation).not.toHaveBeenCalled();
    await click("Resend");
    expect(state.mutation).toHaveBeenCalledWith("resendOne", { sendId: 1 });
    await act(async () => state.callbacks.resendOne.onSuccess({ success: false }));
    expect(state.success).not.toHaveBeenCalled();
    expect(state.toastError).toHaveBeenCalledWith(expect.stringContaining("Resend failed"));
  });

  it("reports backend resend rejection as an error and refreshes the ledger without retrying", async () => {
    await render();
    await act(async () => state.callbacks.resendOne.onError(new Error("Provider rejected this attempt")));
    expect(state.toastError).toHaveBeenCalledWith("Provider rejected this attempt");
    expect(state.success).not.toHaveBeenCalled();
    expect(state.refetch).toHaveBeenCalledTimes(1);
    expect(state.invalidateRecipients).toHaveBeenCalledTimes(1);
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("reports queued campaign and actual mixed resend counts, never unconditional sent success", async () => {
    await render();
    await act(async () => state.callbacks.send.onSuccess({ recipientCount: 399 }));
    expect(state.success).toHaveBeenCalledWith(expect.stringContaining("Campaign queued: 399"));
    state.success.mockClear();
    await act(async () => state.callbacks.resendUnopenedAll.onSuccess({ success: false, count: 2, failed: 397 }));
    expect(state.warning).toHaveBeenCalledWith(expect.stringContaining("2 accepted by email provider; 397 failed"));
    expect(state.success).not.toHaveBeenCalled();
    await act(async () => state.callbacks.resendUnopenedAll.onSuccess({ success: true, count: 4, failed: 0 }));
    expect(state.success).toHaveBeenCalledWith("4 resend attempts accepted by email provider. Delivery is not yet confirmed.");
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("uses the new summary in analytics instead of legacy stats.sent and shows per-attempt failure reasons", async () => {
    state.campaigns = [campaign({ status: "sending" })];
    state.stats = { total: 999, sent: 999, failed: 0,
      delivery: summary({ total: 10, accepted: 6, delivered: 2, failed: 4, issues: 4,
        failureReasons: [{ reason: "Domain not verified", count: 4 }], status: "partial_failure" }) };
    state.recipients = [recipient(1, "failed", "Domain not verified")];
    await render();
    await selectAnalyticsCampaign();
    expect(text()).toContain("Total attempts");
    expect(text()).toContain("Accepted by provider");
    expect(text()).toContain("Confirmed delivered");
    expect(text()).not.toContain("Total Sent");
    expect(text()).not.toContain("999");
    expect(text()).toContain("Domain not verified");
    expect(Array.from(container.querySelectorAll("th")).map(node => node.textContent)).toContain("Failure reason");
    expect(state.statsQuery).toHaveBeenCalledWith({ campaignId: 1 }, { enabled: true, refetchInterval: 30_000 });
    const values = Array.from(container.querySelectorAll('[data-slot="card-content"] > p.text-2xl')).map(node => node.textContent);
    expect(values).toEqual(["10", "6", "2", "4"]);
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("exposes analytics refresh errors while retaining clearly marked last loaded evidence", async () => {
    state.stats = { total: 399, sent: 0, failed: 399, delivery: summary() };
    state.statsError = new Error("Analytics offline");
    state.recipientError = new Error("Recipient ledger offline");
    await render();
    await selectAnalyticsCampaign();
    expect(text()).toContain("Could not refresh analytics: Analytics offline");
    expect(text()).toContain("Could not refresh recipient details: Recipient ledger offline");
    expect(text()).toContain("Showing last loaded counts; they may be out of date");
    await click("Refresh analytics");
    expect(state.statsRefetch).toHaveBeenCalledTimes(1);
    expect(state.recipientRefetch).toHaveBeenCalledTimes(1);
    expect(state.mutation).not.toHaveBeenCalled();
  });

  it("keeps draft creation, edit, preview and explicit send confirmation available", async () => {
    state.campaigns = [campaign({ status: "draft", totalRecipients: 0,
      delivery: summary({ total: 0, failed: 0, issues: 0, failureReasons: [], status: "draft" }) })];
    await render();
    expect(Array.from(container.querySelectorAll("button")).some(node => node.textContent?.includes("New Campaign"))).toBe(true);
    expect(container.querySelector('button[title="Edit"]')).toBeTruthy();
    expect(container.querySelector('button[title="Preview"]')).toBeTruthy();
    await click("Send");
    expect(document.body.textContent).toContain("Confirm Send");
    expect(document.body.textContent).toContain("Yes, Send Now");
    expect(state.mutation).not.toHaveBeenCalled();
  });
});
