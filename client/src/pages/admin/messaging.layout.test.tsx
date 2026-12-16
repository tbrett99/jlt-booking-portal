// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  canManage: true,
  records: {} as Record<string, unknown>,
  calls: [] as { path: string; args: unknown[] }[],
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  forbiddenNetwork: vi.fn(() => { throw new Error("Network forbidden in messaging layout tests"); }),
}));
vi.mock("@/lib/trpc", () => {
  const proxy = (path: string): any => new Proxy(() => {}, {
    get: (_, key) => {
      const next = path ? `${path}.${String(key)}` : String(key);
      if (key === "useQuery") return (...args: unknown[]) => {
        state.calls.push({ path, args });
        return { data: state.records[path], isLoading: false, isFetching: false, refetch: vi.fn() };
      };
      if (key === "useMutation") return () => ({
        mutate: state.mutations[path] ??= vi.fn(),
        mutateAsync: state.mutations[path] ??= vi.fn(),
        isPending: false,
      });
      return proxy(next);
    },
    apply: () => proxy(path),
  });
  return { trpc: proxy("") };
});
vi.mock("@/pages/business/BusinessStaffPortalLayout", () => ({
  useBusinessStaffBookingAccess: () => ({ canManage: state.canManage }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import AdminMessages from "./AdminMessages";
import AgentMessages from "../agent/AgentMessages";
import AgentNotifications from "../agent/AgentNotifications";
import AdminApiKeys from "./AdminApiKeys";
import AdminOAuthClients from "./AdminOAuthClients";
import AdminInboxConfig from "./AdminInboxConfig";
import AdminInboxAudit from "./AdminInboxAudit";
import AdminNotifPrefs from "./AdminNotifPrefs";
import AdminImport from "./AdminImport";
import AgentEmailLog from "./AgentEmailLog";
import NotificationTemplates from "./NotificationTemplates";
import SystemWorkflows from "./SystemWorkflows";

let root: Root;
let container: HTMLDivElement;
const thread = (bookingId: number, clientName: string, extra = {}) => ({
  bookingId, clientName, agentName: `Agent ${bookingId}`, latestAuthorName: "JLT Support",
  latestAuthorRole: "admin", latestMessage: `Booking update for ${clientName}`,
  latestMessageAt: new Date("2026-12-10T10:00:00Z"), ptsRef: `PTS-${bookingId}`,
  topdogRef: null, unreadCount: 1, totalMessages: 3, tag: null, ...extra,
});
async function activateTab(text: string) {
  const tab = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find((node) => node.textContent?.includes(text));
  expect(tab).toBeTruthy();
  await act(async () => tab!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
}
const area = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
async function mount(Page: React.ComponentType) {
  await act(async () => root.render(<Page />));
  expect(container.querySelectorAll("h1")).toHaveLength(1);
}
async function click(text: string, within: ParentNode = document, exact = true) {
  const button = Array.from(within.querySelectorAll<HTMLButtonElement>("button"))
    .find((node) => exact ? node.textContent?.trim() === text : node.textContent?.includes(text));
  expect(button, `button ${text}`).toBeTruthy();
  await act(async () => button!.click());
}
async function fill(id: string, text: string) {
  const input = document.getElementById(id) as HTMLInputElement;
  expect(input, id).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", state.forbiddenNetwork);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { state.forbiddenNetwork(); } });
  vi.stubGlobal("WebSocket", class { constructor() { state.forbiddenNetwork(); } });
  state.calls = [];
  state.mutations = {};
  state.canManage = true;
  state.records = {
    "notes.allThreads": [thread(11, "Morgan Party"), thread(12, "Casey Party", { latestAuthorRole: "agent", unreadCount: 0, tag: "Support" })],
    "notes.myUnansweredThreads": [thread(11, "Morgan Party"), thread(12, "Casey Party")],
    "notes.myAllThreads": [thread(11, "Morgan Party"), thread(12, "Casey Party")],
    "notifications.myNotifications": [{ id: 1, message: "Booking received", createdAt: "2026-12-10T10:00:00Z", isRead: false, bookingId: 11 }],
    "apiKeys.list": [{ id: 1, name: "Synthetic integration", keyPrefix: "jlt_test", isActive: true, createdAt: "2026-12-01" }],
    "oauthClients.list": [{ id: 1, name: "Synthetic app", clientId: "client-test", clientSecretPrefix: "test", redirectUri: "https://example.test/callback", isActive: true, createdAt: "2026-12-01" }],
    "inbox.getConfig": { isConfigured: true, host: "imap.example.test", port: 993, email: "inbox@example.test", useSsl: true, agentAccessEnabled: true },
    "inbox.importStatus": { cachedEmailCount: 12 },
    "inbox.auditLogs": [],
    "notifPrefs.list": [],
    "users.listAgents": [{ id: 1, name: "Synthetic Agent", email: "agent@example.test", credentialsSentAt: null }],
    "crm.agentEmailLog.list": { rows: [{ id: 1, subject: "Synthetic email", toName: "Synthetic Agent", toEmail: "agent@example.test", triggerKey: "direct", status: "sent", sentAt: "2026-12-01" }], total: 1 },
    "notifications.templates.list": [{ id: 1, triggerKey: "booking_created", label: "Booking created", subject: "Booking received", bodyHtml: "<p>Hello {{agentName}}</p>", recipientType: "agent" }],
  };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  clearTimeout((window as any).__emailLogSearchTimer);
  container.remove();
  expect(state.forbiddenNetwork).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("messaging queue and detail workspaces", () => {
  it("selects agent queue entries while retaining booking links and read payloads", async () => {
    await mount(AgentMessages);
    expect(area("Conversation inbox").compareDocumentPosition(area("Selected conversation")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(area("Selected conversation").textContent).toContain("Morgan Party");
    await click("Casey Party", area("Conversation inbox"), false);
    expect(area("Selected conversation").textContent).toContain("Casey Party");
    expect(area("Selected conversation").querySelector("a")?.getAttribute("href")).toBe("/bookings/12#messages");
    await click("Mark read", area("Selected conversation"));
    expect(state.mutations["notes.markThreadRead"]).toHaveBeenCalledWith({ bookingId: 12 });
    expect(state.calls.find((call) => call.path === "notes.myAllThreads")?.args).toEqual([undefined, { enabled: false }]);
    await click("All Conversations", area("Conversation inbox"));
    expect(state.calls.filter((call) => call.path === "notes.myAllThreads").at(-1)?.args).toEqual([undefined, { enabled: true }]);
  });

  it("keeps the business-staff read-only restriction in the selected agent thread", async () => {
    state.canManage = false;
    await mount(AgentMessages);
    expect(area("Selected conversation").textContent).not.toContain("Mark read");
    expect(area("Selected conversation").querySelector("a")).toBeTruthy();
  });

  it("retains admin read, restore-unread, department tagging and targeted read-thread search", async () => {
    await mount(AdminMessages);
    await click("Mark read", area("Selected booking conversation"));
    expect(state.mutations["notes.markBookingNotesRead"]).toHaveBeenCalledWith({ bookingId: 11 });
    await click("Mark all as read");
    expect(state.mutations["notes.markAllRead"]).toHaveBeenCalledWith();
    await fill("admin-message-search", "Casey");
    expect(area("Booking message queue").textContent).toContain("Casey Party");
    expect(area("Selected booking conversation").querySelector("a")?.getAttribute("href")).toBe("/bookings/12");
    await click("Mark unread", area("Selected booking conversation"));
    expect(state.mutations["notes.markLatestAgentNoteUnread"]).toHaveBeenCalledWith({ bookingId: 12 });
    const tag = area("Selected booking conversation").querySelector<HTMLButtonElement>('button[title="Set department tag"]')!;
    await act(async () => tag.click());
    await click("Refunds", area("Selected booking conversation"));
    expect(state.mutations["notes.setThreadTag"]).toHaveBeenCalledWith({ bookingId: 12, tag: "Refunds" });
  });

  it("keeps notification activity links and the attention action in separate surfaces", async () => {
    await mount(AgentNotifications);
    expect(area("Notification activity").querySelector("a")?.getAttribute("href")).toBe("/bookings/11");
    await click("Mark all read", area("Notification attention summary"));
    expect(state.mutations["notifications.markRead"]).toHaveBeenCalledWith();
  });
});

describe("purpose-grouped system administration", () => {
  it("keeps key security beside generation and preserves revoke confirmation", async () => {
    await mount(AdminApiKeys);
    expect(area("Integration key inventory").textContent).toContain("Synthetic integration");
    expect(area("Key creation and security").textContent).toContain("Keep API keys secure");
    await click("Revoke", area("Integration key inventory"));
    expect(document.body.textContent).toContain("This action cannot be undone");
    await click("Cancel");
    expect(state.mutations["apiKeys.revoke"]).not.toHaveBeenCalled();
    await click("Generate Key", area("Key creation and security"));
    expect(document.getElementById("key-name")).toBeTruthy();
    expect(document.getElementById("key-agency")).toBeTruthy();
  });

  it("keeps OAuth registration separate from inventory and retains session-expiry warning", async () => {
    await mount(AdminOAuthClients);
    expect(area("Application registration and security").textContent).toContain("Client secrets are shown only once");
    await click("Revoke", area("Registered application inventory"));
    expect(document.body.textContent).toContain("until their session expires");
    await click("Cancel");
    expect(state.mutations["oauthClients.revoke"]).not.toHaveBeenCalled();
  });

  it("groups IMAP fields without changing blank-password retention, guards or access warnings", async () => {
    await mount(AdminInboxConfig);
    expect(area("Inbox availability and cache").textContent).toContain("Email Cache");
    expect(area("Inbox availability and cache").textContent).toContain("Make sure the IMAP connection is stable");
    await click("Edit Configuration", area("Connection settings"));
    expect(Array.from(container.querySelectorAll("legend")).map((node) => node.textContent)).toEqual(["Server and mailbox credentials", "Availability after configuration"]);
    expect(document.getElementById("password")?.getAttribute("type")).toBe("password");
    expect(container.textContent).toContain("leave blank to keep existing");
    await click("Save Configuration", area("Connection settings"));
    expect(state.mutations["inbox.saveConfig"]).toHaveBeenCalledWith({ host: "imap.example.test", port: 993, email: "inbox@example.test", password: undefined, useSsl: true, agentAccessEnabled: true });
    expect(state.mutations["inbox.testConnection"]).not.toHaveBeenCalled();
    expect(state.mutations["inbox.triggerImport"]).not.toHaveBeenCalled();
  });

  it("puts audit filtering with the log and leaves aggregate expressions in the rail", async () => {
    await mount(AdminInboxAudit);
    expect(area("Search history workspace").querySelector("#inbox-audit-filter")).toBeTruthy();
    expect(area("Search activity summary").textContent).toContain("No Results");
    expect(state.calls.find((call) => call.path === "inbox.auditLogs")?.args).toEqual([{ limit: 200, offset: 0 }, { refetchOnWindowFocus: false }]);
  });

  it("retains applicable preference switches and in-app-only tasks with immediate-effect context", async () => {
    await mount(AdminNotifPrefs);
    expect(area("Notification delivery context").textContent).toContain("Changes take effect immediately");
    expect(area("Email delivery settings").querySelectorAll('[role="switch"]')).toHaveLength(9);
    expect(area("Email delivery settings").textContent).toContain("In-app only");
    const control = area("Email delivery settings").querySelector<HTMLButtonElement>('[aria-label="Toggle email for Agent sends a message on a booking"]')!;
    await act(async () => control.click());
    expect(state.mutations["notifPrefs.update"]).toHaveBeenCalledWith({ triggerKey: "agent_message", emailEnabled: false });
  });

  it("keeps the import stages, silent-creation statement and existing account metrics together", async () => {
    await mount(AdminImport);
    expect(area("Setup stages and account readiness").querySelectorAll('[role="tab"]')).toHaveLength(3);
    expect(area("Setup stages and account readiness").textContent).toContain("Awaiting Credentials");
    expect(area("Import setup workspace").textContent).toContain("Accounts are created silently");
    expect(area("Agent CSV upload")).toBeTruthy();
    expect(area("Agent CSV review and results")).toBeNull();
    expect(state.mutations["users.bulkCreate"]).not.toHaveBeenCalled();
    expect(state.mutations["users.bulkSendCredentials"]).not.toHaveBeenCalled();
  });

  it("retains email queue filters, sandboxed previews and explicit resend recipient selection", async () => {
    await mount(AgentEmailLog);
    expect(area("Outbound email queue").querySelector("#email-log-search")).toBeTruthy();
    expect(area("Email review and resend context")).toBeTruthy();
    expect(area("Email review and resend context").textContent).toContain("Synthetic email");
    await click("Resend", area("Email review and resend context"));
    expect(document.querySelector('[aria-label="Recipient directory"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="Selected resend recipients"]')?.textContent).toContain("Only selected agents");
    const send = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((node) => node.textContent?.includes("Send to selected agents"))!;
    expect(send.disabled).toBe(true);
    expect(state.mutations["crm.agentEmailLog.resend"]).not.toHaveBeenCalled();
  });

  it("reviews the selected email and preserves the original sandboxed body preview", async () => {
    const second = { id: 2, subject: "Second email", toName: "Other Agent", toEmail: "other@example.test", triggerKey: "direct", status: "sent", sentAt: "2026-12-02" };
    (state.records["crm.agentEmailLog.list"] as any).rows.push(second);
    state.records["crm.agentEmailLog.getBody"] = { ...second, bodyHtml: "<p>Stored synthetic email body</p>" };
    await mount(AgentEmailLog);
    const reviews = area("Outbound email queue").querySelectorAll<HTMLButtonElement>('tbody button');
    await act(async () => reviews[1].click());
    expect(area("Email review and resend context").textContent).toContain("Second email");
    await click("Preview", area("Email review and resend context"));
    const frame = document.querySelector('iframe[title="Email preview"]');
    expect(frame?.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(frame?.getAttribute("srcdoc")).toBe("<p>Stored synthetic email body</p>");
    expect(state.calls.filter((call) => call.path === "crm.agentEmailLog.getBody").some((call) => JSON.stringify(call.args) === JSON.stringify([{ id: 2 }, { enabled: true }]))).toBe(true);
  });

  it("sends only the explicitly selected email recipients through the unchanged resend payload", async () => {
    await mount(AgentEmailLog);
    await click("Resend", area("Email review and resend context"));
    const directory = document.querySelector('[aria-label="Recipient directory"]')!;
    await click("Synthetic Agent", directory, false);
    expect(document.querySelector('[aria-label="Selected resend recipients"]')?.textContent).toContain("1 selected");
    await click("Send to 1 agent");
    expect(state.mutations["crm.agentEmailLog.resend"]).toHaveBeenCalledWith({ sourceEmailId: 1, recipientUserIds: [1] });
  });

  it("retains disabled inbox import and agent availability before connection setup", async () => {
    state.records["inbox.getConfig"] = { isConfigured: false };
    await mount(AdminInboxConfig);
    expect(area("Connection settings").textContent).toContain("Not Configured");
    const importButton = Array.from(area("Inbox availability and cache").querySelectorAll<HTMLButtonElement>("button")).find((node) => node.textContent?.includes("Run Full Import Now"))!;
    expect(importButton.disabled).toBe(true);
    expect(area("Inbox availability and cache").querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
    expect(area("Inbox availability and cache").textContent).toContain("Configure IMAP connection first");
    expect(state.mutations["inbox.triggerImport"]).not.toHaveBeenCalled();
  });

  it("preserves booking import preparation warnings and credential send controls in their setup stages", async () => {
    state.records["users.listAgents"] = [];
    await mount(AdminImport);
    await activateTab("Import Bookings");
    expect(area("Booking import preparation").textContent).toContain("No agent accounts exist yet");
    expect(area("Booking assignments and import results")).toBeNull();
    state.records["users.listAgents"] = [{ id: 1, name: "Synthetic Agent", email: "agent@example.test", credentialsSentAt: null }];
    await mount(AdminImport);
    await activateTab("Send Credentials");
    expect(area("Agent credentials directory").querySelector("#import-agent-search")).toBeTruthy();
    expect(area("Credentials activation action").textContent).toContain("agents have never received login credentials");
    expect(area("Credentials activation action").textContent).toContain("Send to All 1");
    expect(state.mutations["users.bulkSendCredentials"]).not.toHaveBeenCalled();
  });

  it("preserves template subject, editor, preview and placeholder restrictions in editor/reference groups", async () => {
    await mount(NotificationTemplates);
    expect(area("Email template catalogue").textContent).toContain("Booking received");
    await click("Edit", area("Email template catalogue"));
    expect(document.querySelector('[aria-label="Template content"] #notification-template-subject')).toBeTruthy();
    expect(document.querySelector('[aria-label="Template placeholders"]')?.textContent).toContain("PPS card links only");
    expect(document.querySelector('[title="Bold"]')).toBeTruthy();
    await click("Preview", document.querySelector('[aria-label="Template content"]')!);
    expect(document.body.textContent).toContain("Email preview (approximate rendering)");
    expect(state.mutations["notifications.templates.update"]).not.toHaveBeenCalled();
  });

  it("indexes every existing workflow without hiding the manual-access safeguards", async () => {
    await mount(SystemWorkflows);
    const links = area("Workflow navigation and access reference").querySelectorAll("nav a");
    expect(links).toHaveLength(6);
    for (const link of Array.from(links)) expect(container.querySelector(link.getAttribute("href")!)).toBeTruthy();
    expect(area("Workflow rules").textContent).toContain("Portal access NOT automatically reinstated");
    expect(area("Workflow rules").textContent).toContain("Irreversible from the portal UI");
    expect(area("Workflow navigation and access reference").textContent).toContain("In Notice");
  });
});
