// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRouter } from "../../../../server/routers";
import { trpc } from "@/lib/trpc";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import OnboardingDashboard from "./OnboardingDashboard";

const notices = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
vi.mock("sonner", () => ({ toast: notices }));
const STATUS = "crm.agentCrm.getMyOnboardingDirectDebitStatus";
const SAVE = "crm.agentCrm.saveOnboardingProfile";
const actor = (id = 21, patch: Record<string, unknown> = {}) => ({
  id, name: "Synthetic Agent", email: `agent-${id}@example.test`, role: "agent",
  isActive: true, portalStatus: "onboarding", ...patch,
});
const profile = () => ({
  userId: 21, personalEmail: "personal@example.test", mobile: "07000000000",
  addressLine1: "1 Test Street", city: "London", postcode: "SW1A 1AA", ukRegion: "London",
  bankAccountName: "Synthetic Agent", bankSortCode: "encrypted", bankAccountNumber: "encrypted",
  emergencyContactName: "Synthetic Contact", emergencyContactPhone: "07000000001",
  idDocUrl: "https://example.test/id", proofOfAddressUrl: "https://example.test/poa",
  preferredPaymentDay: 15, jltEmailPreference: "synthetic.agent@thejltgroup.co.uk",
});
const setup = (status: string, userId = 21) => ({ userId, status, reason: `Synthetic ${status}`, complete: status === "ready", subscriptionId: status === "ready" ? "SB-test" : undefined });
const error = () => TRPCClientError.from({ error: { code: -32603, message: "Synthetic status unavailable", data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } } });
type Call = { path: string; type: string; input: any };
type Reply = { resolve(value: unknown): void; reject(): void };
let container: HTMLDivElement;
let root: Root;
let query: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let currentActor: ReturnType<typeof actor> | null;
let currentStatus: ReturnType<typeof setup>;
let savedProfile: ReturnType<typeof profile>;
let saveOutcome: ReturnType<typeof setup>;
let calls: Call[];
let holdAuth: boolean;
let holdStatus: boolean;
let holdSave: boolean;
let denyStatus: boolean;
let locked: boolean;
let pendingAuth: Reply[];
let pendingStatus: Reply[];
let pendingSave: Reply[];
const network = vi.fn(() => { throw new Error("Real network forbidden"); });
const text = (node: Node | null = container) => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
function button(label: string, scope: ParentNode = container) {
  const node = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(item => text(item) === label);
  expect(node, `Actual page button: ${label}`).toBeTruthy();
  return node!;
}
function section(title: string) {
  const titleNode = Array.from(container.querySelectorAll("span")).find(node => text(node) === title);
  expect(titleNode, `Actual section: ${title}`).toBeTruthy();
  return titleNode!.closest<HTMLElement>('[data-slot="card"]')!;
}
const statusPanel = () => container.querySelector<HTMLElement>('[aria-label="Monthly Direct Debit status"]')!;
const count = (path: string) => calls.filter(call => call.path === path).length;
const noWrites = () => expect(calls.filter(call => call.type === "mutation")).toEqual([]);
async function settle() {
  for (let pass = 0; pass < 3; pass++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
}
async function render() {
  if (!holdAuth) query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), currentActor);
  await act(async () => root.render(
    <trpc.Provider client={client} queryClient={query}>
      <QueryClientProvider client={query}>
        <PortalSessionContext.Provider value={{ locked, retainedUser: locked ? currentActor as any : null }}>
          <OnboardingDashboard />
        </PortalSessionContext.Provider>
      </QueryClientProvider>
    </trpc.Provider>
  ));
  await settle();
}
async function click(node: HTMLElement) { await act(async () => node.click()); await settle(); }
async function open(title: string) {
  await click(section(title).querySelector<HTMLElement>('[data-slot="card-header"]')!);
}
async function changeActor(value: ReturnType<typeof actor> | null) {
  currentActor = value;
  await act(async () => query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), value));
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { network(); } });
  window.history.replaceState(null, "", "/onboarding");
  localStorage.clear();
  currentActor = actor(); currentStatus = setup("pending"); savedProfile = profile(); saveOutcome = setup("pending");
  calls = []; holdAuth = false; holdStatus = false; holdSave = false; denyStatus = false; locked = false; pendingAuth = []; pendingStatus = []; pendingSave = [];
  query = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
  // Mount with an already available saved profile, as when returning to onboarding.
  // Do not alter the page's unrelated legacy initialisation behaviour.
  query.setQueryData(getQueryKey(trpc.crm.agentCrm.getMyProfile, undefined, "query"), { profile: savedProfile });
  const link: TRPCLink<AppRouter> = () => ({ op }) => observable(observer => {
    calls.push({ path: op.path, type: op.type, input: op.input });
    const reply: Reply = {
      resolve(value) { observer.next({ result: { data: value } }); observer.complete(); },
      reject() { observer.error(error()); },
    };
    if (op.path === STATUS) {
      if (holdStatus) pendingStatus.push(reply);
      else if (denyStatus) reply.reject();
      else reply.resolve(currentStatus);
    } else if (op.path === SAVE) {
      if (holdSave) pendingSave.push(reply);
      else reply.resolve({ success: true, directDebitSetup: saveOutcome });
    } else if (op.path === "auth.me") {
      if (holdAuth) pendingAuth.push(reply);
      else reply.resolve(currentActor);
    }
    else if (op.path === "crm.agentCrm.getMyProfile") reply.resolve({ profile: savedProfile });
    else if (op.path === "join.getMyTeamInviteStatus") reply.resolve({ isTeam: false });
    else throw new Error(`Unexpected actual page operation: ${op.path}`);
    return () => {};
  });
  client = trpc.createClient({ links: [link] });
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); query.clear(); container.remove();
  expect(network).not.toHaveBeenCalled(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe("mounted existing OnboardingDashboard — own-agent verified Direct Debit", () => {
  it.each(["pending", "review"])("a saved day does not complete %s setup and the amber notice persists with the section closed", async status => {
    currentStatus = setup(status); await render();
    expect(text(section("Monthly Payment Date"))).not.toContain("Complete");
    expect(text()).not.toContain("6/6 complete");
    expect(text()).not.toContain("Profile Complete!");
    expect(text(statusPanel())).toContain("Payment day saved: 15");
    expect(text(statusPanel())).toContain(status === "review" ? "needs review" : "pending");
    expect(statusPanel().className).toContain("bg-amber-50");
    expect(count(STATUS)).toBe(1); noWrites();
    await open("Monthly Payment Date"); await open("Monthly Payment Date");
    expect(text(statusPanel())).toContain("Do not submit another payment");
    expect(count(STATUS)).toBe(1); noWrites();
  });

  it.each(["ready", "exempt"])("only own verified %s status completes the payment section", async status => {
    currentStatus = setup(status); await render();
    expect(text(section("Monthly Payment Date"))).toContain("Complete");
    expect(text()).toContain("6/6 complete");
    expect(text(statusPanel())).toContain(status === "exempt" ? "no individual subscription required" : "setup verified");
    noWrites();
  });

  it("labels the chosen day as a preference without promising to change an existing subscription schedule", async () => {
    currentStatus = setup("ready");
    await render();
    await open("Monthly Payment Date");
    expect(text()).toContain("Your saved payment preference is the 15th");
    expect(text()).toContain("An existing subscription keeps its GoCardless collection schedule");
    expect(text()).toContain("saving this preference does not change or backdate payments");
    expect(text()).not.toContain("payments use your preferred");
    noWrites();
  });

  it("refresh is one GET with no POST and hides cached ready while fetching and after failure", async () => {
    currentStatus = setup("ready"); await render(); holdStatus = true;
    await click(button("Refresh Direct Debit status"));
    expect(count(STATUS)).toBe(2); expect(pendingStatus).toHaveLength(1);
    expect(text(section("Monthly Payment Date"))).not.toContain("Complete");
    expect(text(statusPanel())).toContain("Checking Direct Debit status");
    expect(text(statusPanel())).not.toContain("setup verified"); noWrites();
    await act(async () => pendingStatus.shift()!.reject()); await settle();
    expect(text(section("Monthly Payment Date"))).not.toContain("Complete");
    expect(text(statusPanel())).toContain("status unavailable"); noWrites();
  });

  it("an initially loading or failed read never uses saved-day completion", async () => {
    holdStatus = true; await render();
    expect(text(section("Monthly Payment Date"))).not.toContain("Complete");
    await act(async () => pendingStatus.shift()!.reject()); await settle();
    expect(text(statusPanel())).toContain("status unavailable");
    expect(count(STATUS)).toBe(1); noWrites();
  });

  it("old-owner ready and a late read cannot verify the current owner; actor transition makes one fresh bounded read", async () => {
    currentStatus = setup("ready"); await render(); holdStatus = true;
    await changeActor(actor(22));
    expect(count(STATUS)).toBe(2);
    expect(text(section("Monthly Payment Date"))).not.toContain("Complete");
    await act(async () => pendingStatus.shift()!.resolve(setup("ready", 21))); await settle();
    expect(text(statusPanel())).toContain("status unavailable");
    expect(text(section("Monthly Payment Date"))).not.toContain("Complete");
    noWrites();
  });

  it.each([
    { label: "admin", patch: { role: "admin" } },
    { label: "read-only", patch: { readOnly: true } },
    { label: "support", patch: { supportImpersonation: { actorId: 99 } } },
    { label: "inactive", patch: { isActive: false } },
    { label: "cancelled", patch: { portalStatus: "cancelled" } },
  ])("does not enable an own-agent status read for $label", async ({ patch }) => {
    currentActor = actor(21, patch); await render();
    expect(count(STATUS)).toBe(0); expect(button("Refresh Direct Debit status").disabled).toBe(true);
    expect(text(section("Monthly Payment Date"))).not.toContain("Complete"); noWrites();
  });

  it("a retained locked actor cannot authorize the read or expose old ready", async () => {
    currentStatus = setup("ready"); await render(); locked = true; await render();
    expect(text(section("Monthly Payment Date"))).not.toContain("Complete");
    expect(button("Refresh Direct Debit status").disabled).toBe(true);
    expect(count(STATUS)).toBe(1); noWrites();
  });

  it.each(["pending", "review"])("an explicit day save reports saved details but %s financial setup without another automatic save", async status => {
    saveOutcome = setup(status); await render(); await open("Monthly Payment Date");
    await click(button("28thof month", section("Monthly Payment Date")));
    await click(button("Save & Continue", section("Monthly Payment Date")));
    expect(calls.filter(call => call.path === SAVE)).toEqual([{ path: SAVE, type: "mutation", input: { name: "Synthetic Agent", preferredPaymentDay: 28, notifyOnComplete: false } }]);
    expect(notices.success).not.toHaveBeenCalled();
    expect(notices.message).toHaveBeenCalledWith(expect.stringContaining(status === "review" ? "needs review" : "pending"));
    expect(text(statusPanel())).toContain("Payment day saved — Direct Debit setup");
    expect(count(STATUS)).toBe(2); expect(count(SAVE)).toBe(1);
  });

  it.each(["pending", "review", "ready", "exempt"])("final email save uses returned %s outcome, sends the saved-day final notification and never resubmits", async status => {
    saveOutcome = setup(status); await render(); await open("JLT Email Address");
    await click(button("Save Email Preference", section("JLT Email Address")));
    expect(calls.filter(call => call.path === SAVE)).toEqual([{ path: SAVE, type: "mutation", input: { name: "Synthetic Agent", jltEmailPreference: "synthetic.agent@thejltgroup.co.uk", notifyOnComplete: true } }]);
    if (status === "ready" || status === "exempt") expect(notices.success).toHaveBeenCalledWith(expect.stringContaining("Onboarding complete!"));
    else {
      expect(notices.success).not.toHaveBeenCalled();
      expect(notices.message).toHaveBeenCalledWith(expect.stringContaining("Onboarding is not complete"));
      expect(text(statusPanel())).toContain("JLT email preference saved");
    }
    expect(count(SAVE)).toBe(1); expect(count(STATUS)).toBe(2);
  });

  it("actor changes clear new saved-day notices and ignore late save completion", async () => {
    await render(); await open("Monthly Payment Date"); await click(button("Save & Continue", section("Monthly Payment Date")));
    expect(text(statusPanel())).toContain("Payment day saved — Direct Debit setup pending");
    currentStatus = setup("pending", 22); await changeActor(actor(22));
    expect(text(statusPanel())).not.toContain("Payment day saved — Direct Debit setup pending");
    holdSave = true; await open("Monthly Payment Date");
    await click(button("Save & Continue", section("Monthly Payment Date")));
    expect(pendingSave).toHaveLength(1); notices.success.mockClear(); notices.message.mockClear();
    currentStatus = setup("pending", 23); await changeActor(actor(23)); const readsBeforeLateSave = count(STATUS);
    await act(async () => pendingSave.shift()!.resolve({ success: true, directDebitSetup: setup("ready", 22) })); await settle();
    expect(notices.success).not.toHaveBeenCalled(); expect(notices.message).not.toHaveBeenCalled();
    expect(count(STATUS)).toBe(readsBeforeLateSave);
    expect(text(statusPanel())).not.toContain("Payment day saved — Direct Debit setup");
  });

  it("focus, reconnect, elapsed time and ordinary profile reads never poll or create subscriptions", async () => {
    await render();
    await act(async () => { window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("online")); });
    await settle(); expect(count(STATUS)).toBe(1); noWrites();
    const state = query.getQueryCache().find({ queryKey: getQueryKey(trpc.crm.agentCrm.getMyOnboardingDirectDebitStatus, undefined, "query") });
    expect(state?.options.gcTime).toBe(0); expect((state?.options as any).staleTime).toBe(0);
    expect((state?.options as any).refetchInterval).toBe(false);
    expect(text(section("Bank Details for Commission"))).toContain("Complete");
    expect(text(section("Emergency Contact"))).toContain("Complete");
  });

  it("an unknown status is unavailable and never accidentally labeled verified", async () => {
    currentStatus = setup("unknown"); await render();
    expect(text(statusPanel())).toContain("status unavailable");
    expect(text(statusPanel())).not.toContain("setup verified");
    expect(text(section("Monthly Payment Date"))).not.toContain("Complete"); noWrites();
  });

  it("genuine auth loading disables the own-agent status request", async () => {
    holdAuth = true;
    await render();
    expect(pendingAuth).toHaveLength(1);
    expect(count(STATUS)).toBe(0); expect(text()).not.toContain("Monthly Payment Date"); noWrites();
    await act(async () => pendingAuth.shift()!.resolve(currentActor)); await settle();
    expect(count(STATUS)).toBe(1); noWrites();
  });

  it("a later verified manual refresh replaces old pending save feedback without another POST", async () => {
    await render(); await open("Monthly Payment Date");
    await click(button("Save & Continue", section("Monthly Payment Date")));
    expect(text(statusPanel())).toContain("Payment day saved — Direct Debit setup pending");
    currentStatus = setup("ready"); await click(button("Refresh Direct Debit status"));
    expect(text(statusPanel())).toContain("Direct Debit setup verified");
    expect(text(statusPanel())).not.toContain("Payment day saved — Direct Debit setup pending");
    expect(count(SAVE)).toBe(1); expect(count(STATUS)).toBe(3);
  });
});
