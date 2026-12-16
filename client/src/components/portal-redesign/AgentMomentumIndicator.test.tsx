// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { observable } from "@trpc/server/observable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trpc } from "@/lib/trpc";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";

const auth = vi.hoisted(() => ({ user: null as any }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: auth.user }) }));
// This tests the personal component without importing the ordinary shell graph.
vi.mock("@/pages/business/BusinessStaffPortalLayout", () => ({ useBusinessStaffPortalAuthority: () => null }));
import { AgentMomentumIndicator } from "./AgentMomentumIndicator";

const activeAgent = (id = 47) => ({ id, role: "agent", isActive: true, portalStatus: "active", readOnly: false });
const profile = { agentStatus: "active" };
let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let reads: Array<{ path: string; input: unknown; actor: number }>;
let response: any;
let fail: boolean;
let pending: boolean;
let unsubscribed: number;
let resolvers: Array<() => void>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("External fetch forbidden"); }));
  auth.user = activeAgent();
  reads = [];
  response = { monthPoints: 22, totalPoints: 61, recent: [{ points: 99 }] };
  fail = false; pending = false; unsubscribed = 0; resolvers = [];
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  client = trpc.createClient({ links: [() => ({ op }) => observable(observer => {
    reads.push({ path: op.path, input: op.input, actor: auth.user.id });
    op.signal?.addEventListener("abort", () => { unsubscribed++; });
    const result = response;
    const finish = () => {
      if (fail) observer.error(new Error("Read unavailable") as any);
      else { observer.next({ result: { data: result } }); observer.complete(); }
    };
    if (pending) resolvers.push(finish); else finish();
    return () => { unsubscribed++; };
  })] });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); await queryClient.cancelQueries(); queryClient.clear(); });
  container.remove(); focusManager.setFocused(undefined);
  expect(fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals();
});
async function render(options: { profile?: any; user?: any; readOnly?: boolean; locked?: boolean; show?: boolean } = {}) {
  await act(async () => root.render(<trpc.Provider client={client} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <PortalSessionContext.Provider value={{ locked: options.locked ?? false, retainedUser: null }}>
        {options.show !== false && <AgentMomentumIndicator user={options.user} profile={options.profile === undefined ? profile : options.profile} readOnly={options.readOnly} />}
      </PortalSessionContext.Provider>
    </QueryClientProvider>
  </trpc.Provider>));
  await flush();
}
async function flush() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); }); }
function labels() { return Array.from(container.querySelectorAll(".portal-momentum")).map(node => node.textContent); }
const key = () => getQueryKey(trpc.momentum.mine, undefined, "query");

describe("own-active-agent monthly Momentum", () => {
  it("makes one no-input personal read for both responsive header displays, using monthPoints only", async () => {
    await render();
    expect(reads).toEqual([{ path: "momentum.mine", input: undefined, actor: 47 }]);
    expect(container.querySelector(".portal-momentum-desktop")).toBeTruthy();
    expect(container.querySelector(".portal-momentum-mobile")).toBeTruthy();
    expect(labels()).toEqual(["22 Momentum this month", "22 Momentum this month"]);
    expect(container.querySelectorAll('a[href="/community"]')).toHaveLength(2);
    const query = queryClient.getQueryCache().find({ queryKey: key(), exact: true })!;
    expect(query.getObserversCount()).toBe(1);
    expect(query.options).toMatchObject({ staleTime: 60_000, refetchOnWindowFocus: true, retry: false });
  });
  it("accepts the actual getMyProfile DTO without inventing top-level profile fields", async () => {
    await render({ profile: { profile, tags: ["trailblazer"], suppliers: [] } });
    expect(reads).toEqual([{ path: "momentum.mine", input: undefined, actor: 47 }]);
    expect(labels()).toEqual(["22 Momentum this month", "22 Momentum this month"]);
  });
  it.each([null, { agentStatus: "paused" }, { agentStatus: "in_notice" }])("requires the active nested profile in the actual DTO %j", async nested => {
    await render({ profile: { profile: nested, agentStatus: "active", tags: [] } });
    expect(reads).toHaveLength(0);
    expect(labels()).toHaveLength(0);
  });
  it("preserves a successful zero rather than using lifetime or recent points", async () => {
    response = { monthPoints: 0, totalPoints: 61, recent: [{ points: 99 }] };
    await render(); expect(labels()).toEqual(["0 Momentum this month", "0 Momentum this month"]);
  });
  it.each([undefined, null, "22", NaN, Infinity, -1])("shows unavailable for malformed monthPoints %s", async points => {
    response = { monthPoints: points, totalPoints: 61, recent: [] };
    await render(); expect(labels()).toEqual(["Momentum unavailable", "Momentum unavailable"]);
  });
  it("distinguishes pending and unavailable from zero and never retries a failed personal read", async () => {
    pending = true; await render(); expect(labels()).toEqual(["Momentum loading…", "Momentum loading…"]);
    fail = true; await act(async () => resolvers[0]()); await flush();
    expect(labels()).toEqual(["Momentum unavailable", "Momentum unavailable"]); expect(reads).toHaveLength(1);
  });
  it("retains read-only balance with no Community link", async () => {
    auth.user.readOnly = true; await render(); expect(labels()).toHaveLength(2); expect(container.querySelector("a")).toBeNull();
  });
  it("cannot override the actual actor's read-only balance with a writable presentation prop", async () => {
    auth.user.readOnly = true; await render({ readOnly: false }); expect(labels()).toHaveLength(2); expect(container.querySelector("a")).toBeNull();
  });
  it.each([
    { role: "admin" }, { role: "super_admin" }, { role: "staff" }, { isActive: false },
    { portalStatus: "onboarding" }, { portalStatus: "paused" }, { portalStatus: undefined },
  ])("does not read for an ineligible actual actor %j", async patch => {
    auth.user = { ...activeAgent(), ...patch }; await render(); expect(reads).toHaveLength(0); expect(labels()).toHaveLength(0);
  });
  it.each([null, {}, { agentStatus: "paused" }, { agentStatus: "in_notice" }])("requires the existing active CRM profile %j", async value => {
    await render({ profile: value }); expect(reads).toHaveLength(0); expect(labels()).toHaveLength(0);
  });
  it("never substitutes a supplied agent for an actual admin My Agent View identity", async () => {
    auth.user = { ...activeAgent(1), role: "admin" }; await render({ user: activeAgent(47) });
    expect(reads).toHaveLength(0); expect(labels()).toHaveLength(0);
  });
  it("does not enable the new personal read behind a retained session lock", async () => {
    await render({ locked: true }); expect(reads).toHaveLength(0); expect(labels()).toHaveLength(0);
  });
  it("resets unowned pre-populated personal data before first read and leaves other cache keys alone", async () => {
    queryClient.setQueryData(key(), { monthPoints: 777, totalPoints: 777, recent: [] });
    const unrelated = ["retained-existing-query"]; queryClient.setQueryData(unrelated, "untouched");
    pending = true; await render(); expect(container.textContent).not.toContain("777");
    expect(labels()).toEqual(["Momentum loading…", "Momentum loading…"]);
    expect(queryClient.getQueryData(unrelated)).toBe("untouched");
    await act(async () => resolvers[0]()); await flush(); expect(labels()[0]).toBe("22 Momentum this month");
  });
  it("cancels and resets the exact query on actor change and never flashes the previous balance", async () => {
    pending = true; await render();
    const cancel = vi.spyOn(queryClient, "cancelQueries"); const reset = vi.spyOn(queryClient, "resetQueries");
    response = { monthPoints: 7, totalPoints: 8, recent: [] }; auth.user = activeAgent(48); await render();
    expect(labels()).toEqual(["Momentum loading…", "Momentum loading…"]);
    expect(cancel).toHaveBeenCalledWith({ queryKey: key(), exact: true }); expect(reset).toHaveBeenCalledWith({ queryKey: key(), exact: true });
    expect(unsubscribed).toBeGreaterThan(0);
    await act(async () => resolvers.forEach(resolve => resolve())); await flush();
    expect(labels()).toEqual(["7 Momentum this month", "7 Momentum this month"]);
    expect(reads.map(read => read.actor)).toEqual([47, 48]);
  });
  it("hides and resets an owned balance on eligibility loss", async () => {
    await render(); auth.user.isActive = false; await render();
    expect(labels()).toHaveLength(0); expect(queryClient.getQueryData(key())).toBeUndefined();
  });
  it("never flashes a previous successful actor's balance during a new actor's pending read", async () => {
    await render(); expect(labels()[0]).toBe("22 Momentum this month");
    auth.user = activeAgent(48); pending = true; response = { monthPoints: 7, totalPoints: 8, recent: [] }; await render();
    expect(labels()).toEqual(["Momentum loading…", "Momentum loading…"]); expect(container.textContent).not.toContain("22");
    await act(async () => resolvers[0]()); await flush(); expect(labels()[0]).toBe("7 Momentum this month");
  });
  it("hides and resets only the exact personal balance when an existing session becomes locked", async () => {
    await render(); queryClient.setQueryData(["other"], "retained"); await render({ locked: true });
    expect(labels()).toHaveLength(0); expect(queryClient.getQueryData(key())).toBeUndefined(); expect(queryClient.getQueryData(["other"])).toBe("retained");
  });
  it("reuses the same actor's cached read across route unmount within 60 seconds", async () => {
    await render(); await render({ show: false }); await render(); expect(reads).toHaveLength(1);
  });
  it("refreshes on window focus after the 60-second cache becomes stale", async () => {
    await render(); queryClient.setQueryData(key(), response, { updatedAt: Date.now() - 61_000 });
    response = { monthPoints: 23, totalPoints: 62, recent: [] };
    await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); }); await flush();
    expect(reads).toHaveLength(2); expect(labels()[0]).toBe("23 Momentum this month");
  });
});
