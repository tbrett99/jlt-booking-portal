// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  user: null as any,
  loading: false,
  authError: null as any,
  data: {} as Record<string, any>,
  errors: {} as Record<string, any>,
  fetching: {} as Record<string, boolean>,
  fresh: {} as Record<string, boolean>,
  hooks: [] as Array<{ path: string; input: any; options: any }>,
  save: vi.fn(),
  regularSave: vi.fn(),
  invalidate: vi.fn(),
  refetch: vi.fn(),
  cacheBaseline: vi.fn(),
  historyListeners: new Set<() => void>(),
  location: "/admin/management-hq",
  autoPeriod: true,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mock.user,
    loading: mock.loading,
    error: mock.authError,
  }),
}));
vi.mock("wouter", async original => ({
  ...(await original<any>()),
  useLocation: () => [mock.location, vi.fn()],
}));
vi.mock("@/lib/trpc", async () => {
  const React = await import("react");
  const nodes = new Map<string, any>();
  function read(path: string, input: any) {
    if (path === "managementHq.report")
      return {
        ...mock.data["managementHq.businessOverview"].report,
        filters: { year: input.year, month: input.month ?? null },
        stateVersion: 1,
      };
    const key =
      path === "managementHq.portalOverview"
        ? `${path}.${input.section}`
        : path;
    let value =
      key === "auth.me"
        ? Object.prototype.hasOwnProperty.call(mock.data, key)
          ? mock.data[key]
          : mock.user
        : mock.data[key];
    if (mock.autoPeriod && value && path === "managementHq.businessOverview")
      value = {
        ...value,
        report: value.report
          ? {
              ...value.report,
              filters: { year: input.year, month: input.month ?? null },
            }
          : null,
      };
    if (mock.autoPeriod && value && path === "managementHq.targets")
      value = { ...value, year: input.year };
    if (mock.autoPeriod && value && path === "managementHq.portalOverview")
      value = {
        ...value,
        period: {
          ...value.period,
          year: input.year,
          month: input.month ?? null,
        },
      };
    return value;
  }
  function node(path = ""): any {
    if (nodes.has(path)) return nodes.get(path);
    const result = new Proxy(
      {},
      {
        get: (_, key: string) => {
          if (key === "useUtils") return () => node("utils");
          if (key === "cancel") return async () => undefined;
          if (key === "invalidate")
            return (input: any) => mock.invalidate(path, input);
          if (key === "setData")
            return (input: any, data: any) => {
              mock.cacheBaseline(path, input, data);
              if (path === "utils.managementHq.historicalBaseline") {
                mock.data["managementHq.historicalBaseline"] = data;
                for (const update of mock.historyListeners) update();
              }
            };
          if (key === "useQuery")
            return (input: any, options: any = {}) => {
              const [, update] = React.useReducer(value => value + 1, 0);
              React.useEffect(() => {
                if (path !== "managementHq.historicalBaseline") return;
                mock.historyListeners.add(update);
                return () => {
                  mock.historyListeners.delete(update);
                };
              }, []);
              mock.hooks.push({ path, input, options });
              const qkey =
                path === "managementHq.portalOverview"
                  ? `${path}.${input.section}`
                  : path;
              return {
                data: read(path, input),
                error: mock.errors[qkey],
                isLoading: false,
                isFetching: !!mock.fetching[qkey],
                isFetchedAfterMount: mock.fresh[qkey] !== false,
                refetch: async () => {
                  const result = await mock.refetch(qkey, input);
                  return (
                    result ?? {
                      data: read(path, input),
                      error: mock.errors[qkey],
                    }
                  );
                },
              };
            };
          if (key === "useMutation")
            return () => ({
              isPending: false,
              reset: vi.fn(),
              mutateAsync: (input: any) =>
                path === "managementHq.saveTargets"
                  ? mock.save(input)
                  : mock.regularSave(path, input),
            });
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
    nodes.set(path, result);
    return result;
  }
  return { trpc: node() };
});
import ManagementHq from "./ManagementHq";
import {
  HqDom,
  testActor,
  testOverview,
  testPlan,
  testPortal,
} from "@/components/management-hq/hq-test-support";
import { HQ_TARGET_LABELS } from "@/components/management-hq/HqTargetEditor";
import { HQ_PORTAL_SECTIONS } from "@shared/management-hq-portal-overview";
import {
  emptyHqHistoricalBaseline,
  HQ_HISTORY_METRICS,
  type HqHistoricalBaseline,
  type HqHistoricalBaselineSave,
} from "@shared/management-hq-history";
import {
  hqHistoryDraft,
  parseHqHistoryDraft,
} from "@/components/management-hq/HqHistoricalBaseline";
import {
  clearManagementHqViewState,
  getManagementHqCurrentPeriod,
  getManagementHqViewState,
  setManagementHqViewState,
} from "@/lib/management-hq-view-state";
let dom: HqDom;
async function render() {
  await dom.render(React.createElement(ManagementHq));
}
function enabled(path: string) {
  return mock.hooks.filter(
    hook => hook.path === path && hook.options.enabled !== false
  );
}
async function openDirty() {
  await render();
  await dom.click("Edit targets");
  await dom.field(HQ_TARGET_LABELS.grossSales, "500");
  await dom.field("Reason for change", "Reviewed owner targets");
}
function wait<T>() {
  let resolve!: (value: T) => void, reject!: (error: any) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  clearManagementHqViewState();
  setManagementHqViewState(47, { year: 2026, month: undefined });
  mock.user = { ...testActor };
  mock.loading = false;
  mock.authError = null;
  mock.errors = {};
  mock.fetching = {};
  mock.fresh = {};
  mock.hooks = [];
  mock.autoPeriod = true;
  mock.location = "/admin/management-hq";
  mock.data = {
    "managementHq.regularUpdatesStatus": {
      enabledByConfiguration: true,
      configured: true,
      revision: null,
      enabled: false,
      actorId: null,
      lastRunAt: null,
      lastOutcome: null,
      requiredSettings: [],
    },
    "managementHq.status": {
      reportMode: "live",
      liveConfigured: true,
      sampleEnabled: false,
      hasSample: false,
      stateVersion: 1,
      live: {
        configured: true,
        readEnabled: true,
        hasPublished: true,
        lastErrorCode: null,
      },
    },
    "managementHq.businessOverview": testOverview(),
    "managementHq.historicalBaseline": emptyHqHistoricalBaseline(),
    "managementHq.targets": testPlan(),
    "managementHq.targetHistory": {
      year: 2026,
      page: 1,
      pageSize: 25,
      entries: [],
      hasMore: false,
    },
    ...Object.fromEntries(
      HQ_PORTAL_SECTIONS.map(section => [
        `managementHq.portalOverview.${section}`,
        testPortal(section),
      ])
    ),
  };
  mock.regularSave.mockReset();
  mock.regularSave.mockImplementation(async (path, input) => ({
    ...mock.data["managementHq.regularUpdatesStatus"],
    enabled: path === "managementHq.startRegularUpdates",
    revision: (input.expectedRevision ?? 0) + 1,
  }));
  mock.save.mockReset();
  mock.invalidate.mockReset();
  mock.refetch.mockReset();
  mock.cacheBaseline.mockReset();
  mock.historyListeners.clear();
  mock.save.mockImplementation(async input => ({
    ...testPlan(input.year),
    annual: input.annual,
    months: input.months,
    revision: (input.expectedRevision ?? 0) + 1,
    updatedAt: "2026-11-28T18:00:00.000Z",
    updatedBy: 47,
  }));
  dom = new HqDom();
});
afterEach(async () => {
  await dom.destroy();
  clearManagementHqViewState();
  document.body.innerHTML = "";
  window.history.replaceState({}, "", "/");
});
describe("manager results-period starting view", () => {
  it("starts in London's current month rather than an annual report at a summer UTC boundary", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-30T23:30:00Z"));
    try {
      clearManagementHqViewState();
      await render();
      expect(enabled("managementHq.businessOverview").at(-1)!.input).toEqual({
        year: 2026,
        month: 7,
      });
      expect(
        (document.querySelector('[aria-label="Month"]') as HTMLSelectElement)
          .value
      ).toBe("7");
      expect(dom.text()).toContain("Results period · London calendar");
      expect(enabled("managementHq.report")).toHaveLength(0);
      expect(mock.regularSave).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("offers only supported month and full-calendar-year shortcuts, including January rollover", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T00:30:00Z"));
    try {
      await render();
      await dom.click("Last month");
      expect(enabled("managementHq.businessOverview").at(-1)!.input).toEqual({
        year: 2026,
        month: 12,
      });
      await dom.click("This month");
      expect(enabled("managementHq.businessOverview").at(-1)!.input).toEqual({
        year: 2027,
        month: 1,
      });
      await dom.click("Full current year");
      expect(enabled("managementHq.businessOverview").at(-1)!.input).toEqual({
        year: 2027,
      });
      expect(
        (document.querySelector('[aria-label="Month"]') as HTMLSelectElement)
          .value
      ).toBe("");
      expect(dom.text()).toContain("Full calendar year");
      expect(dom.text()).not.toContain("Year to date");
      expect(mock.regularSave).not.toHaveBeenCalled();
      expect(mock.save).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
describe("default HQ overview wrapper", () => {
  it("defaults to business overview, never enables legacy report", async () => {
    await render();
    expect(dom.text()).toContain("Commercial performance");
    expect(enabled("managementHq.report")).toHaveLength(0);
    expect(mock.hooks.some(hook => hook.path === "managementHq.report")).toBe(
      false
    );
  });
  it("places business reporting before regular-update configuration", async () => {
    await render();
    const headings = Array.from(document.querySelectorAll("h1,h2")).map(
      node => node.textContent
    );
    expect(headings.indexOf("Business overview")).toBeGreaterThanOrEqual(0);
    expect(headings.indexOf("Regular reporting updates")).toBeGreaterThan(
      headings.indexOf("Business overview")
    );
  });
  it("fetches one commercial period and six independent portal sections", async () => {
    await render();
    expect(enabled("managementHq.businessOverview")).toHaveLength(1);
    expect(
      enabled("managementHq.portalOverview")
        .map(hook => hook.input.section)
        .sort()
    ).toEqual([...HQ_PORTAL_SECTIONS].sort());
  });
  it("fresh auth cached data does not admit reads until after mount", async () => {
    mock.fresh["auth.me"] = false;
    await render();
    expect(dom.text()).toContain("Checking current Management HQ access");
    expect(enabled("managementHq.businessOverview")).toHaveLength(0);
    expect(dom.text()).not.toContain("£1,000");
  });
  it("auth fetching hides cached values", async () => {
    mock.fetching["auth.me"] = true;
    await render();
    expect(dom.text()).toContain("Checking current Management HQ access");
    expect(dom.text()).not.toContain("123");
  });
  it("auth error with cached super-admin data is denied", async () => {
    mock.errors["auth.me"] = new Error("SECRET AUTH");
    await render();
    expect(dom.text()).toContain("Access denied");
    expect(dom.text()).not.toContain("SECRET AUTH");
    expect(enabled("managementHq.targets")).toHaveLength(0);
  });
  it("auth actor mismatch is denied", async () => {
    mock.data["auth.me"] = { ...testActor, id: 48 };
    await render();
    expect(dom.text()).toContain("Access denied");
  });
  it.each([{ role: "admin" }, { isActive: false }, { portalStatus: "paused" }])(
    "rejects stale authority %j",
    async patch => {
      mock.data["auth.me"] = { ...testActor, ...patch };
      await render();
      expect(dom.text()).toContain("Access denied");
    }
  );
  it("requires freshly fetched status before any overview read", async () => {
    mock.fresh["managementHq.status"] = false;
    await render();
    expect(dom.text()).toContain("Checking current Management HQ settings");
    expect(enabled("managementHq.businessOverview")).toHaveLength(0);
    expect(enabled("managementHq.portalOverview")).toHaveLength(0);
    expect(dom.text()).not.toContain("£1,000");
  });
  it("does not show cached sections while status is fetching", async () => {
    mock.fetching["managementHq.status"] = true;
    await render();
    expect(dom.text()).not.toContain("123");
    expect(dom.text()).not.toContain("Commercial performance");
  });
  it("status failure blocks all values without displaying error payload", async () => {
    mock.errors["managementHq.status"] = new Error("SECRET STATUS");
    await render();
    expect(dom.text()).toContain("settings or access could not be verified");
    expect(dom.text()).not.toContain("SECRET STATUS");
    expect(dom.text()).not.toContain("123");
  });
  it("unpublished commercial source is not replaced by fabricated sample availability", async () => {
    mock.data["managementHq.status"].live.hasPublished = false;
    await render();
    expect(enabled("managementHq.businessOverview")).toHaveLength(0);
    expect(dom.text()).toContain(
      "Commercial summary unavailable until a verified live publication"
    );
    expect(dom.text()).not.toContain("£1,000");
  });
  it("changed read settings immediately hide cached commercial data", async () => {
    await render();
    mock.data["managementHq.status"].live.readEnabled = false;
    await render();
    expect(dom.text()).not.toContain("£1,000");
  });
  it("summary cache is hidden until fresh read", async () => {
    mock.fresh["managementHq.businessOverview"] = false;
    await render();
    expect(dom.text()).not.toContain("£1,000");
    expect(dom.text()).toContain("Loading commercial summary");
  });
  it("target cache is hidden until fresh read", async () => {
    mock.data["managementHq.targets"].annual.grossSales = "777.00";
    mock.fresh["managementHq.targets"] = false;
    await render();
    expect(dom.text()).not.toContain("£777");
    expect(dom.button("Edit targets").disabled).toBe(true);
  });
  it("section cache hidden until fresh read does not gate others", async () => {
    mock.fresh["managementHq.portalOverview.academy"] = false;
    await render();
    expect(dom.text()).toContain("Loading academy summary");
    expect(dom.text()).toContain("123");
  });
  it("ordinary section error leaves other cards available", async () => {
    mock.errors["managementHq.portalOverview.academy"] = new Error("SECRET");
    await render();
    expect(dom.text()).toContain(
      "We could not load the academy summary. Refresh overview to retry."
    );
    expect(dom.text()).toContain("123");
    expect(dom.text()).not.toContain("SECRET");
  });
  it("stabilizes period query inputs across unchanged renders", async () => {
    await render();
    const previous = enabled("managementHq.portalOverview").find(
      hook => hook.input.section === "membership"
    )!.input;
    mock.hooks = [];
    await render();
    expect(
      enabled("managementHq.portalOverview").find(
        hook => hook.input.section === "membership"
      )!.input
    ).toBe(previous);
  });
  it("month changes do not change manual target year query", async () => {
    await render();
    const target = enabled("managementHq.targets").at(-1)!.input;
    await dom.field("Month", "2");
    expect(enabled("managementHq.targets").at(-1)!.input).toBe(target);
    expect(enabled("managementHq.businessOverview").at(-1)!.input).toEqual({
      year: 2026,
      month: 2,
    });
  });
  it("retains selected route filters on remount for the same actor", async () => {
    await render();
    await dom.field("Month", "5");
    await dom.destroy();
    dom = new HqDom();
    await render();
    expect(
      (document.querySelector('[aria-label="Month"]') as HTMLSelectElement)
        .value
    ).toBe("5");
  });
  it("clears actor route memory on logout", async () => {
    await render();
    await dom.field("Month", "5");
    mock.user = null;
    mock.data["auth.me"] = null;
    await render();
    expect(dom.text()).toContain("Access denied");
    expect(getManagementHqViewState(47).month).toBe(
      getManagementHqCurrentPeriod().month
    );
  });
  it("switches actor without retaining previous filters or editor", async () => {
    await openDirty();
    mock.user = { ...testActor, id: 48 };
    delete mock.data["auth.me"];
    await render();
    expect(document.querySelector('[aria-label="Target editor"]')).toBeNull();
    expect(
      (document.querySelector('[aria-label="Month"]') as HTMLSelectElement)
        .value
    ).toBe(String(getManagementHqCurrentPeriod().month));
    expect(getManagementHqViewState(47).month).toBe(
      getManagementHqCurrentPeriod().month
    );
  });
  it("remount requires auth freshness even with cached DTOs", async () => {
    await render();
    await dom.destroy();
    dom = new HqDom();
    mock.fresh["auth.me"] = false;
    await render();
    expect(dom.text()).not.toContain("123");
    expect(dom.text()).toContain("Checking current Management HQ access");
  });
  it("does not cold-build a prior year until explicit comparison", async () => {
    await render();
    expect(
      enabled("managementHq.businessOverview").every(
        hook => hook.input.year === 2026
      )
    ).toBe(true);
    await dom.click("Show full 2025 calendar period");
    expect(
      enabled("managementHq.businessOverview").some(
        hook => hook.input.year === 2025
      )
    ).toBe(true);
  });
  it("year selection resets comparison and closes editor", async () => {
    await openDirty();
    await dom.field("Year", "2027");
    expect(document.querySelector('[aria-label="Target editor"]')).toBeNull();
    expect(enabled("managementHq.businessOverview").at(-1)!.input.year).toBe(
      2027
    );
  });
  it("does not load target history until editor requests it", async () => {
    await render();
    expect(enabled("managementHq.targetHistory")).toHaveLength(0);
    await dom.click("Edit targets");
    expect(enabled("managementHq.targetHistory")).toHaveLength(0);
    await dom.click("Show saved revision history");
    expect(enabled("managementHq.targetHistory").at(-1)!.input).toEqual({
      year: 2026,
      page: 1,
    });
  });
  it("only authoritative target save invalidates target and history caches", async () => {
    await openDirty();
    await dom.click("Save targets");
    expect(mock.save).toHaveBeenCalledOnce();
    expect(mock.invalidate.mock.calls).toEqual([
      ["utils.managementHq.targets", { year: 2026 }],
      ["utils.managementHq.targetHistory", { year: 2026 }],
    ]);
    expect(dom.text()).toContain("Targets saved as revision 1");
  });
  it("network failure retains draft and does not invalidate", async () => {
    mock.save.mockRejectedValue(new Error("SECRET NETWORK"));
    await openDirty();
    await dom.click("Save targets");
    expect(mock.invalidate).not.toHaveBeenCalled();
    expect(dom.text()).toContain("Your draft is retained");
    expect(dom.text()).not.toContain("SECRET NETWORK");
  });
  it("revision conflict shows reload without overwrite", async () => {
    mock.save.mockRejectedValue({
      data: { code: "CONFLICT" },
      message: "RAW SECRET",
    });
    await openDirty();
    await dom.click("Save targets");
    expect(dom.text()).toContain("Your draft has not overwritten it");
    expect(dom.button("Save targets").disabled).toBe(true);
    expect(mock.invalidate).not.toHaveBeenCalled();
  });
  it("does not invalidate for malformed successful response", async () => {
    mock.save.mockResolvedValue({ ...testPlan(), revision: 1 });
    await openDirty();
    await dom.click("Save targets");
    expect(mock.invalidate).not.toHaveBeenCalled();
    expect(dom.text()).toContain("Your draft is retained");
  });
  it("ignores late saves after actor change", async () => {
    const pending = wait<any>();
    mock.save.mockImplementation(() => pending.promise);
    await openDirty();
    await dom.click("Save targets");
    const input = mock.save.mock.calls[0][0];
    mock.user = { ...testActor, id: 48 };
    await render();
    await act(async () =>
      pending.resolve({
        ...testPlan(),
        annual: input.annual,
        months: input.months,
        revision: 1,
      })
    );
    expect(mock.invalidate).not.toHaveBeenCalled();
    expect(dom.text()).not.toContain("Targets saved as revision");
  });
  it("ignores late saves after selected year changes", async () => {
    const pending = wait<any>();
    mock.save.mockImplementation(() => pending.promise);
    await openDirty();
    await dom.click("Save targets");
    const input = mock.save.mock.calls[0][0];
    await dom.field("Year", "2027");
    await act(async () =>
      pending.resolve({
        ...testPlan(),
        annual: input.annual,
        months: input.months,
        revision: 1,
      })
    );
    expect(mock.invalidate).not.toHaveBeenCalled();
    expect(dom.text()).not.toContain("Targets saved as revision");
  });
  it("ignores late saves after URL changes", async () => {
    const pending = wait<any>();
    mock.save.mockImplementation(() => pending.promise);
    await openDirty();
    await dom.click("Save targets");
    const input = mock.save.mock.calls[0][0];
    await act(async () => {
      window.history.replaceState({}, "", "/admin/tasks");
    });
    await act(async () =>
      pending.resolve({
        ...testPlan(),
        annual: input.annual,
        months: input.months,
        revision: 1,
      })
    );
    expect(mock.invalidate).not.toHaveBeenCalled();
    expect(dom.text()).not.toContain("Targets saved as revision");
  });
  it("ignores late saves after settings change", async () => {
    const pending = wait<any>();
    mock.save.mockImplementation(() => pending.promise);
    await openDirty();
    await dom.click("Save targets");
    const input = mock.save.mock.calls[0][0];
    mock.data["managementHq.status"].live.readEnabled = false;
    await render();
    await act(async () =>
      pending.resolve({
        ...testPlan(),
        annual: input.annual,
        months: input.months,
        revision: 1,
      })
    );
    expect(mock.invalidate).not.toHaveBeenCalled();
  });
  it("ignores late saves after dialog closes", async () => {
    const pending = wait<any>();
    mock.save.mockImplementation(() => pending.promise);
    await openDirty();
    await dom.click("Save targets");
    const input = mock.save.mock.calls[0][0];
    await dom.click("Close");
    await act(async () =>
      pending.resolve({
        ...testPlan(),
        annual: input.annual,
        months: input.months,
        revision: 1,
      })
    );
    expect(mock.invalidate).not.toHaveBeenCalled();
  });
  it("target refetch does not unmount a dirty editor", async () => {
    await openDirty();
    mock.fetching["managementHq.targets"] = true;
    await render();
    expect(
      document.querySelector('[aria-label="Target editor"]')
    ).not.toBeNull();
    expect(
      (
        document.querySelector(
          `input[aria-label="${HQ_TARGET_LABELS.grossSales}"]`
        ) as HTMLInputElement
      ).value
    ).toBe("500");
  });
  it("all new read queries opt into abort and fresh mount policies", async () => {
    await render();
    for (const hook of enabled("managementHq.portalOverview")) {
      expect(hook.options.trpc.abortOnUnmount).toBe(true);
      expect(hook.options.refetchOnMount).toBe("always");
      expect(hook.options.retry).toBe(false);
    }
  });
  it.each([
    "managementHq.businessOverview",
    "managementHq.targets",
    "managementHq.portalOverview.membership",
  ])("authority denial on %s hides every value", async path => {
    mock.errors[path] = { data: { code: "FORBIDDEN" }, message: "SECRET" };
    await render();
    expect(dom.text()).toContain("No overview values or drafts are shown");
    expect(dom.text()).not.toContain("123");
    expect(dom.text()).not.toContain("SECRET");
  });
  it("ignores a late save after logout", async () => {
    const pending = wait<any>();
    mock.save.mockImplementation(() => pending.promise);
    await openDirty();
    await dom.click("Save targets");
    const input = mock.save.mock.calls[0][0];
    mock.user = null;
    mock.data["auth.me"] = null;
    await render();
    await act(async () =>
      pending.resolve({
        ...testPlan(),
        annual: input.annual,
        months: input.months,
        revision: 1,
      })
    );
    expect(mock.invalidate).not.toHaveBeenCalled();
    expect(dom.text()).not.toContain("Targets saved");
  });
  it("ignores a late save after unmount", async () => {
    const pending = wait<any>();
    mock.save.mockImplementation(() => pending.promise);
    await openDirty();
    await dom.click("Save targets");
    const input = mock.save.mock.calls[0][0];
    await dom.destroy();
    dom = new HqDom();
    await act(async () =>
      pending.resolve({
        ...testPlan(),
        annual: input.annual,
        months: input.months,
        revision: 1,
      })
    );
    expect(mock.invalidate).not.toHaveBeenCalled();
  });
  it("double dirty save never calls the target mutation twice", async () => {
    const pending = wait<any>();
    mock.save.mockImplementation(() => pending.promise);
    await openDirty();
    await act(async () => {
      dom.button("Save targets").click();
      dom.button("Save targets").click();
    });
    expect(mock.save).toHaveBeenCalledOnce();
    await act(async () => pending.reject(new Error()));
  });
  it("regular updates are never started by mounting or refreshing", async () => {
    await render();
    await dom.click("Refresh update status");
    expect(mock.regularSave).not.toHaveBeenCalled();
    expect(mock.refetch).toHaveBeenCalledWith(
      "managementHq.regularUpdatesStatus",
      undefined
    );
  });
  it("new intent Start omits expectedRevision and never invokes imports", async () => {
    await render();
    await dom.click("Start regular updates");
    expect(mock.regularSave).toHaveBeenCalledWith(
      "managementHq.startRegularUpdates",
      {}
    );
    expect(dom.text()).toContain("no worker has been invoked");
    expect(mock.save).not.toHaveBeenCalled();
  });
  it("Pause sends saved revision even with configuration off", async () => {
    mock.data["managementHq.regularUpdatesStatus"] = {
      ...mock.data["managementHq.regularUpdatesStatus"],
      enabled: true,
      revision: 4,
      enabledByConfiguration: false,
    };
    await render();
    await dom.click("Pause regular updates");
    expect(mock.regularSave).toHaveBeenCalledWith(
      "managementHq.pauseRegularUpdates",
      { expectedRevision: 4 }
    );
  });
  it("regular intent network error uses safe fixed wording", async () => {
    mock.regularSave.mockRejectedValue(new Error("RAW SECRET"));
    await render();
    await dom.click("Start regular updates");
    expect(dom.text()).toContain("Refresh saved status before trying again");
    expect(dom.text()).not.toContain("RAW SECRET");
    expect(mock.refetch).not.toHaveBeenCalled();
  });
  it("late regular intent after actor change shows no completion", async () => {
    const pending = wait<any>();
    mock.regularSave.mockImplementation(() => pending.promise);
    await render();
    await dom.click("Start regular updates");
    mock.user = { ...testActor, id: 48 };
    await render();
    await act(async () =>
      pending.resolve({
        ...mock.data["managementHq.regularUpdatesStatus"],
        enabled: true,
        revision: 1,
      })
    );
    expect(dom.text()).not.toContain("Update intent saved");
    expect(mock.refetch).not.toHaveBeenCalled();
  });
  it("double regular Start uses a single flight", async () => {
    const pending = wait<any>();
    mock.regularSave.mockImplementation(() => pending.promise);
    await render();
    await act(async () => {
      dom.button("Start regular updates").click();
      dom.button("Start regular updates").click();
    });
    expect(mock.regularSave).toHaveBeenCalledOnce();
    await act(async () => pending.reject(new Error()));
  });
  it("overview selected period is inherited by opt-in detailed reports without duplicate filters", async () => {
    await render();
    await dom.field("Year", "2027");
    await dom.field("Month", "11");
    await dom.click("Open detailed reports");
    expect(
      (
        document.querySelector(
          '[aria-label="Reporting year"]'
        ) as HTMLSelectElement
      ).value
    ).toBe("2027");
    expect(
      (
        document.querySelector(
          '[aria-label="Reporting month"]'
        ) as HTMLSelectElement
      ).value
    ).toBe("11");
    expect(document.querySelector('[aria-label="Year"]')).toBeNull();
    expect(enabled("managementHq.report").at(-1)!.input).toEqual(
      expect.objectContaining({ year: 2027, month: 11 })
    );
  });
  it("detailed filter changes survive return to overview and genuine route remount", async () => {
    await render();
    await dom.click("Open detailed reports");
    await dom.field("Reporting year", "2028");
    await dom.field("Reporting month", "7");
    await dom.destroy();
    dom = new HqDom();
    await render();
    expect(
      (
        document.querySelector(
          '[aria-label="Reporting year"]'
        ) as HTMLSelectElement
      ).value
    ).toBe("2028");
    expect(
      (
        document.querySelector(
          '[aria-label="Reporting month"]'
        ) as HTMLSelectElement
      ).value
    ).toBe("7");
    await dom.click("Business overview");
    expect(
      (document.querySelector('[aria-label="Year"]') as HTMLSelectElement).value
    ).toBe("2028");
    expect(
      (document.querySelector('[aria-label="Month"]') as HTMLSelectElement)
        .value
    ).toBe("7");
  });
});

describe("HQ attention and operational trends integration", () => {
  function evidence() {
    const work = mock.data["managementHq.portalOverview.workload"];
    work.period.rangeStart = "2026-01-01";
    work.period.rangeEnd = "2026-01-03";
    work.data.daily = [
      { date: "2026-01-01", received: 7, completed: 5, reprocessed: 0 },
      { date: "2026-01-02", received: 0, completed: 0, reprocessed: 0 },
    ];
    work.data.staff = [
      {
        actorId: 91,
        actorName: "Recorded staff example",
        amendmentsCompleted: 5,
        flightsCompleted: 0,
        reimbursementsProcessed: 0,
        reprocessed: 0,
        touched: 5,
        recordedPaid: 0,
      },
    ];
    work.data.staffTotal = 1;
  }
  const attention = () =>
    document.querySelector('[aria-label="Needs attention"]');
  const trends = () =>
    document.querySelector('[aria-label="Operational trends"]');

  it("puts commercial figures before current attention and retains operational detail", async () => {
    evidence();
    await render();
    expect(attention()).not.toBeNull();
    expect(trends()).not.toBeNull();
    const headings = Array.from(document.querySelectorAll("h2,h3")).map(
      n => n.textContent
    );
    expect(headings.indexOf("Needs attention")).toBeGreaterThan(
      headings.indexOf("Commercial performance")
    );
    expect(trends()!.textContent).toContain("Recorded staff example");
    expect(
      document.querySelector('a[href="/super-admin?view=workload"]')
    ).not.toBeNull();
  });
  it("reuses the six section requests and does not save targets, start workers or mutate work", async () => {
    evidence();
    await render();
    expect(enabled("managementHq.portalOverview")).toHaveLength(6);
    expect(enabled("managementHq.report")).toHaveLength(0);
    expect(mock.save).not.toHaveBeenCalled();
    expect(mock.regularSave).not.toHaveBeenCalled();
    expect(mock.refetch).not.toHaveBeenCalled();
    expect(mock.invalidate).not.toHaveBeenCalled();
  });
  it("keeps Portal attention useful when commercial figures are unavailable", async () => {
    evidence();
    mock.errors["managementHq.businessOverview"] = new Error(
      "PRIVATE SOURCE FAILURE"
    );
    await render();
    expect(attention()).not.toBeNull();
    expect(trends()!.textContent).toContain("Recorded staff example");
    expect(dom.text()).not.toContain("PRIVATE SOURCE FAILURE");
  });
  it("withholds cached staff evidence during workload refresh without hiding independent attention", async () => {
    evidence();
    mock.fetching["managementHq.portalOverview.workload"] = true;
    await render();
    expect(attention()).not.toBeNull();
    expect(dom.text()).not.toContain("Recorded staff example");
    expect(dom.text()).toContain("123");
  });
  it("does not render stale workload evidence from another selected year", async () => {
    evidence();
    mock.autoPeriod = false;
    mock.data["managementHq.portalOverview.workload"].period.year = 2025;
    await render();
    expect(dom.text()).not.toContain("Recorded staff example");
    expect(dom.text()).toContain("123");
  });
  it("hides both new panels until the fresh account check succeeds", async () => {
    evidence();
    mock.fresh["auth.me"] = false;
    await render();
    expect(attention()).toBeNull();
    expect(trends()).toBeNull();
    expect(dom.text()).not.toContain("Recorded staff example");
  });
  it("hides every panel on fresh workload authority denial", async () => {
    evidence();
    mock.errors["managementHq.portalOverview.workload"] = {
      data: { code: "FORBIDDEN" },
      message: "PRIVATE AUTHORITY ERROR",
    };
    await render();
    expect(attention()).toBeNull();
    expect(trends()).toBeNull();
    expect(dom.text()).not.toContain("Recorded staff example");
    expect(dom.text()).not.toContain("PRIVATE AUTHORITY ERROR");
  });
  it("removes operational staff evidence immediately on logout", async () => {
    evidence();
    await render();
    expect(trends()!.textContent).toContain("Recorded staff example");
    mock.user = null;
    mock.data["auth.me"] = null;
    await render();
    expect(attention()).toBeNull();
    expect(trends()).toBeNull();
    expect(dom.text()).not.toContain("Recorded staff example");
  });
});

describe("verified publication continuity during automatic updates", () => {
  it.each(["TIMEOUT", "LEASE_LOST", "RATE_LIMITED", "STATE_BYTE_CAP_EXCEEDED"])(
    "allows a freshly verified saved summary with an explicit notice after %s",
    async code => {
      mock.data["managementHq.status"].live.lastErrorCode = code;
      mock.data["managementHq.businessOverview"].updateState = "attention";
      await render();
      expect(enabled("managementHq.businessOverview")).toHaveLength(1);
      expect(dom.text()).toContain("£1,000.00");
      expect(dom.text()).toContain("The latest update needs attention.");
      expect(dom.text()).not.toContain(code);
      expect(mock.regularSave).not.toHaveBeenCalled();
    }
  );
  it.each([
    "STORE_UNAVAILABLE",
    "INVALID_PERSISTED_STATE",
    "SOURCE_BINDING_CHANGED",
    "CONFIG_INVALID",
    "CONFIG_INCOMPLETE",
    "SOURCE_OR_STORE_UNAVAILABLE",
  ])(
    "does not use saved financial values when %s prevents verification",
    async code => {
      mock.data["managementHq.status"].live.lastErrorCode = code;
      mock.data["managementHq.businessOverview"].updateState = "attention";
      await render();
      expect(enabled("managementHq.businessOverview")).toHaveLength(0);
      expect(dom.text()).not.toContain("£1,000.00");
      expect(dom.text()).not.toContain(
        "These figures are from the last complete"
      );
      expect(dom.text()).toContain("123");
    }
  );
  it("shows a preparing-update notice without blocking independent Portal summaries", async () => {
    mock.data["managementHq.status"].live.stageStatus = "running";
    mock.data["managementHq.businessOverview"].updateState = "updating";
    await render();
    expect(dom.text()).toContain("An update is being prepared.");
    expect(dom.text()).toContain("£1,000.00");
    expect(dom.text()).toContain("123");
    expect(enabled("managementHq.portalOverview")).toHaveLength(6);
    expect(mock.regularSave).not.toHaveBeenCalled();
  });
});

function savedManual2026(
  input?: HqHistoricalBaselineSave
): HqHistoricalBaseline {
  const baseline = emptyHqHistoricalBaseline();
  if (!input) {
    const draft = hqHistoryDraft(baseline);
    draft[5].grossSales.value = "2408634.58";
    input = {
      year: 2026,
      expectedRevision: null,
      months: parseHqHistoryDraft(draft, baseline)!,
      reason: "Updated manual 2026 monthly figures",
    };
  }
  const timestamp = "2026-12-01T22:00:00.000Z";
  const revision = (input.expectedRevision ?? 0) + 1;
  return {
    ...baseline,
    revision,
    reason: input.reason,
    updatedBy: 47,
    updatedAt: timestamp,
    months: input.months.map(month => ({
      ...month,
      ...Object.fromEntries(
        HQ_HISTORY_METRICS.map(metric => [
          metric,
          {
            ...month[metric],
            changedRevision:
              month[metric].status === "missing" ? null : revision,
            updatedBy: month[metric].status === "missing" ? null : 47,
            updatedAt: month[metric].status === "missing" ? null : timestamp,
          },
        ])
      ),
    })) as HqHistoricalBaseline["months"],
  };
}
function juneOrbit() {
  const data = testOverview(2026, 6);
  data.report!.totals!.grossSales.knownSum = "1276906.46";
  data.report!.monthly[0].month = 6;
  mock.data["managementHq.businessOverview"] = data;
  setManagementHqViewState(47, { year: 2026, month: 6 });
  return data;
}
describe("saved manual 2026 figures in the main overview", () => {
  it("automatically reads saved 2026 history and displays the entered June figure instead of Orbit's figure", async () => {
    const source = juneOrbit();
    const before = structuredClone(source);
    mock.data["managementHq.historicalBaseline"] = savedManual2026();
    await render();
    expect(enabled("managementHq.historicalBaseline")).toHaveLength(1);
    expect(enabled("managementHq.historicalBaseline")[0].input).toEqual({
      year: 2026,
    });
    expect(dom.text()).toContain("£2,408,634.58");
    expect(dom.text()).not.toContain("£1,276,906.46");
    expect(dom.text()).toContain("Manual 2026");
    expect(source).toEqual(before);
    expect(mock.cacheBaseline).not.toHaveBeenCalled();
    expect(mock.regularSave).not.toHaveBeenCalled();
  });
  it("updates the overview as soon as a canonical save returns and uses the saved baseline on remount", async () => {
    juneOrbit();
    let persisted: HqHistoricalBaseline | undefined;
    mock.regularSave.mockImplementation(async (path, input) => {
      expect(path).toBe("managementHq.saveHistoricalBaseline");
      persisted = savedManual2026(input);
      return persisted;
    });
    await render();
    expect(dom.text()).toContain("£1,276,906.46");
    await dom.click("Enter or review 2026 figures");
    await dom.field("Edit baseline month", "5");
    await dom.field("Gross sales (£)", "2408634.58");
    await dom.click("Save figures");
    const commercial = [...dom.container.querySelectorAll("section")].find(
      section =>
        section.querySelector("h2")?.textContent === "Commercial performance"
    );
    expect(commercial?.textContent).toContain("£2,408,634.58");
    expect(commercial?.textContent).not.toContain("£1,276,906.46");
    expect(mock.cacheBaseline).toHaveBeenCalledWith(
      "utils.managementHq.historicalBaseline",
      { year: 2026 },
      persisted
    );
    expect(mock.regularSave).toHaveBeenCalledOnce();
    await dom.destroy();
    dom = new HqDom();
    mock.data["managementHq.historicalBaseline"] = structuredClone(persisted);
    await render();
    expect(dom.text()).toContain("£2,408,634.58");
    expect(dom.text()).not.toContain("£1,276,906.46");
    expect(mock.regularSave).toHaveBeenCalledOnce();
  });
  it("does not replace the current display optimistically while a save is pending", async () => {
    juneOrbit();
    const pending = wait<HqHistoricalBaseline>();
    mock.regularSave.mockReturnValue(pending.promise);
    await render();
    await dom.click("Enter or review 2026 figures");
    await dom.field("Edit baseline month", "5");
    await dom.field("Gross sales (£)", "2408634.58");
    await dom.click("Save figures");
    expect(mock.cacheBaseline).not.toHaveBeenCalled();
    expect(dom.text()).toContain("£1,276,906.46");
    await act(async () =>
      pending.resolve(savedManual2026(mock.regularSave.mock.calls[0][1]))
    );
    expect(dom.text()).toContain("£2,408,634.58");
  });
  it("can show entered June totals even when no Orbit publication is readable", async () => {
    juneOrbit();
    mock.data["managementHq.status"].live.hasPublished = false;
    mock.data["managementHq.historicalBaseline"] = savedManual2026();
    await render();
    expect(enabled("managementHq.businessOverview")).toHaveLength(0);
    expect(enabled("managementHq.historicalBaseline")).toHaveLength(1);
    expect(dom.text()).toContain("£2,408,634.58");
    expect(dom.text()).toContain("123");
    expect(dom.text()).not.toContain("£1,276,906.46");
  });
  it.each(["fetching", "not-fresh", "failed", "malformed"])(
    "never quietly substitutes conflicting Orbit figures when manual history is %s",
    async kind => {
      juneOrbit();
      mock.data["managementHq.historicalBaseline"] = savedManual2026();
      if (kind === "fetching")
        mock.fetching["managementHq.historicalBaseline"] = true;
      if (kind === "not-fresh")
        mock.fresh["managementHq.historicalBaseline"] = false;
      if (kind === "failed")
        mock.errors["managementHq.historicalBaseline"] = new Error(
          "PRIVATE SAVED VALUES READ ERROR"
        );
      if (kind === "malformed")
        mock.data["managementHq.historicalBaseline"].months = [];
      await render();
      expect(dom.text()).not.toContain("£2,408,634.58");
      expect(dom.text()).not.toContain("£1,276,906.46");
      expect(dom.text()).not.toContain("PRIVATE SAVED VALUES READ ERROR");
      expect(dom.text()).toContain("123");
      expect(mock.cacheBaseline).not.toHaveBeenCalled();
      expect(mock.regularSave).not.toHaveBeenCalled();
    }
  );
  it("treats a manual-history authority denial as a denial for the entire overview", async () => {
    juneOrbit();
    mock.data["managementHq.historicalBaseline"] = savedManual2026();
    mock.errors["managementHq.historicalBaseline"] = {
      data: { code: "FORBIDDEN" },
    };
    await render();
    expect(dom.text()).toContain("Management HQ access could not be verified");
    expect(dom.text()).not.toContain("£2,408,634.58");
    expect(dom.text()).not.toContain("123");
  });
  it("refreshes the saved manual baseline as well as Orbit and does not query manual 2026 automatically for another year", async () => {
    juneOrbit();
    await render();
    await dom.click("Refresh overview");
    expect(mock.refetch).toHaveBeenCalledWith(
      "managementHq.historicalBaseline",
      { year: 2026 }
    );
    mock.hooks = [];
    await dom.field("Year", "2027");
    expect(enabled("managementHq.historicalBaseline")).toHaveLength(0);
    expect(dom.text()).not.toContain("£2,408,634.58");
    expect(dom.text()).toContain("£1,276,906.46");
  });
  it("disables automatic history reads outside overview and never overlays manual values on booking details", async () => {
    juneOrbit();
    mock.data["managementHq.historicalBaseline"] = savedManual2026();
    await render();
    mock.hooks = [];
    await dom.click("Detailed booking reports");
    expect(enabled("managementHq.historicalBaseline")).toHaveLength(0);
    expect(dom.text()).not.toContain("£2,408,634.58");
    expect(mock.cacheBaseline).not.toHaveBeenCalled();
  });
});
