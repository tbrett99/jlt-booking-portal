// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HqBookingDrilldown,
  HqMoneyCoverage,
  HqReport,
  HqReportTotals,
} from "@shared/management-hq-report";

// Only auth/tRPC are mocked: the page, React DOM, tables, selects and Buttons are real.
const mock = vi.hoisted(() => ({
  user: {
    id: 47,
    role: "super_admin",
    isActive: true,
    portalStatus: "active",
  } as any,
  loading: false,
  authError: null as any,
  data: {} as Record<string, any>,
  errors: {} as Record<string, any>,
  fetching: {} as Record<string, boolean>,
  queryWait: {} as Record<string, Promise<void>>,
  mutationWait: undefined as Promise<void> | undefined,
  mutationError: null as any,
  connectionResult: undefined as any,
  autoFilters: true,
  hooks: [] as { path: string; input: any; options: any }[],
  mutations: [] as any[],
  mutationCalls: [] as { path: string; actorId: number; input: any }[],
  mutationResets: [] as { path: string; actorId: number }[],
  connectionMutateAsync: vi.fn(),
  importMutateAsync: vi.fn(),
  validationMutateAsync: vi.fn(),
  finishMutateAsync: vi.fn(),
  repairMutateAsync: vi.fn(),
  refetch: vi.fn(),
  cancel: vi.fn(),
  csv: vi.fn(),
  network: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mock.user,
    loading: mock.loading,
    error: mock.authError,
  }),
}));
vi.mock("@/lib/trpc", async () => {
  const react = await import("react");
  const read = (path: string, input?: any) =>
    path === "auth.me"
      ? (mock.data[path] ?? mock.user)
      : path === "managementHq.report" && mock.autoFilters && mock.data[path]
        ? {
            ...mock.data[path],
            filters: { year: input.year, month: input.month ?? null },
          }
        : mock.data[path];
  const nodes = new Map<string, any>();
  const node = (path = ""): any => {
    if (nodes.has(path)) return nodes.get(path);
    const proxy = new Proxy(
      {},
      {
        get: (_target, key: string) => {
          if (key === "useUtils") return () => node("utils");
          if (key === "cancel") return (input: any) => mock.cancel(path, input);
          if (key === "fetch")
            return () => {
              throw new Error("Shared export query cache must never be used");
            };
          if (key === "query" && path === "utils.client.managementHq.exportCsv")
            return (input: any) => mock.csv(input);
          if (key === "useQuery")
            return (input: any, options: any = {}) => {
              mock.hooks.push({ path, input, options });
              const [fresh, setFresh] = react.useState(false);
              react.useEffect(() => {
                if (options.enabled === false) return;
                let mounted = true;
                void Promise.resolve(mock.queryWait[path]).then(() => {
                  if (mounted) setFresh(true);
                });
                return () => {
                  mounted = false;
                };
              }, [options.enabled]);
              return {
                data: read(path, input),
                error: mock.errors[path] ?? null,
                isLoading: false,
                isFetching: !!mock.fetching[path],
                isFetchedAfterMount: fresh,
                refetch: async (options: any) => {
                  const override = await mock.refetch(path, options);
                  return (
                    override ?? {
                      data: read(path, input),
                      error: mock.errors[path] ?? null,
                    }
                  );
                },
              };
            };
          if (key === "useMutation")
            return () => {
              const [isPending, setPending] = react.useState(false);
              const actorId = react.useRef(mock.user.id).current;
              const reset = react.useRef(() => {
                mock.mutationResets.push({ path, actorId });
                setPending(false);
              }).current;
              return {
                isPending,
                mutateAsync: async (input?: any) => {
                  mock.mutationCalls.push({ path, actorId, input });
                  mock.mutations.push(
                    input === undefined ? undefined : structuredClone(input)
                  );
                  setPending(true);
                  try {
                    if (path === "managementHq.checkConnection")
                      return await mock.connectionMutateAsync(input);
                    if (path === "managementHq.importInitialBatch")
                      return await mock.importMutateAsync(input);
                    if (path === "managementHq.validateInitialImport")
                      return await mock.validationMutateAsync(input);
                    if (path === "managementHq.finishInitialImportBatch")
                      return await mock.finishMutateAsync(input);
                    if (path === "managementHq.repairInitialImportCapacity")
                      return await mock.repairMutateAsync(input);
                    await mock.mutationWait;
                    if (mock.mutationError) throw mock.mutationError;
                    if (input === undefined) return mock.connectionResult;
                    mock.data["managementHq.status"] = {
                      ...mock.data["managementHq.status"],
                      hasSample: true,
                      stateVersion: (input.expectedVersion ?? 0) + 1,
                    };
                    return { stateVersion: (input.expectedVersion ?? 0) + 1 };
                  } finally {
                    setPending(false);
                  }
                },
                reset,
              };
            };
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
    nodes.set(path, proxy);
    return proxy;
  };
  return { trpc: node() };
});
import { LegacyManagementHq as ManagementHq, formatHqMoney } from "./ManagementHq";

function coverage(
  sum: string | null,
  overrides: Partial<HqMoneyCoverage> = {}
): HqMoneyCoverage {
  return {
    knownSum: sum,
    coveredCount: sum === null ? 0 : 1,
    eligibleCount: 2,
    missingCount: sum === null ? 2 : 1,
    actualRecordedCount: 0,
    estimatedCount: 0,
    ...overrides,
  };
}
function totals(): HqReportTotals {
  return {
    bookingCount: 2,
    passengerCount: 4,
    unknownPassengerCount: 1,
    grossSales: coverage("6000.00"),
    supplierNetCost: coverage(null),
    knownSupplierNetSubtotal: coverage("3000.00"),
    grossProfit: coverage("2000.00"),
    weightedMargin: {
      fraction: "0.333333",
      coveredCount: 1,
      coveredGross: "6000.00",
      coveredProfit: "2000.00",
    },
    applicableVat: coverage(null),
    ptsFees: coverage("12.50", { estimatedCount: 1 }),
    actualCardFees: coverage(null),
    estimatedCardFees: coverage("18.00", { estimatedCount: 1 }),
    baselineAgentCommission: coverage("1600.00"),
    baselineJltRetainedCommission: coverage("400.00"),
    completeAgentCommission: coverage(null),
    completeJltRetainedCommission: coverage(null),
    settledJltIncome: coverage(null),
  };
}
const seller = {
  userId: 101,
  uniqueAgentId: "JLT101",
  name: "Synthetic Seller One",
  role: "agent",
};
const processor = {
  userId: 47,
  uniqueAgentId: null,
  name: "Synthetic Admin Processor",
  role: "super_admin",
};
function booking(
  index = 1,
  status: HqBookingDrilldown["status"] = "confirmed"
): HqBookingDrilldown {
  return {
    id: `sample-file-${index}`,
    bookingRef: `SAMPLE-${index}`,
    revision: "r2",
    status,
    reportingDate: "2026-01-15",
    dateSource: "portal_registered_at",
    cohort: status === "cancelled" ? "cancelled" : "headline",
    business: {
      name: "Synthetic business",
      orbitTenantId: "NEVER-RENDER-BUSINESS-TENANT",
      portalBusinessId: "NEVER-RENDER-BUSINESS-ID",
      mappingStatus: "verified",
    },
    seller: index === 2 ? null : seller,
    sellerReason: index === 2 ? "Selling identity unmatched" : null,
    processor,
    passengerCount: 2,
    currency: "GBP",
    currencyBasis: "validated_GBP",
    financials: {
      gross: "6000.00",
      supplierNet: null,
      knownSupplierNetSubtotal: "3000.00",
      grossProfit: "2000.00",
      applicableVat: null,
      ptsFees: "12.50",
      actualCardFees: null,
      estimatedCardFees: "18.00",
      baselineAgentCommission: "1600.00",
      baselineJltRetainedCommission: "400.00",
      completeAgentCommission: null,
      completeJltRetainedCommission: null,
      settledJltIncome: null,
      cancellationCharges: status === "cancelled" ? "25.00" : null,
      cancellationRetainedCommission: null,
      baselineComplete: true,
      policyComplete: false,
      grossMargin: {
        fraction: "0.333333",
        state: "calculated",
        denominator: "gross_booking_value",
      },
      baseline: {
        basis: "orbit_baseline",
        complete: true,
        netDistributableCommission: "2000.00",
        agentCommission: "1600.00",
        jltRetainedCommission: "400.00",
        cardProcessingFeesIncluded: false,
        vatIncluded: false,
        ptsIncluded: false,
        terms: { agentFraction: "0.8", jltFraction: "0.2", state: "verified" },
        roundingBasis: "source",
        roundingResidual: "0.00",
        limitations: ["Baseline excludes deductions"],
      },
      policy: {
        basis: "policy_complete",
        complete: false,
        netDistributableCommission: null,
        agentCommission: null,
        jltRetainedCommission: null,
        cardProcessingFeesIncluded: false,
        vatIncluded: false,
        ptsIncluded: false,
        terms: { agentFraction: "0.8", jltFraction: "0.2", state: "verified" },
        roundingBasis: "source",
        roundingResidual: null,
        limitations: ["Missing approved deductions"],
      },
      otherDeductions: null,
      policyVersion: "synthetic-policy",
      ptsFeeBasis: "source estimate",
      ptsAssumptions: ["Synthetic PTS estimate"],
      completeGrossAndCost: false,
      completeApprovedDeductions: false,
      warnings: [],
      amountStates: {
        gross: { state: "source_recorded", currency: "GBP", reason: null },
      },
    },
    qualityIssues: ["No recorded settlement evidence"],
  };
}
function report(): HqReport {
  return {
    status: "available",
    unavailableReason: null,
    liveReady: false,
    sourceMode: "sample",
    scopeId: "sample-only",
    watermark: "sample-watermark",
    snapshotId: "sample-r2",
    filters: { year: 2026, month: null },
    currency: "GBP",
    totals: totals(),
    cohorts: {
      pendingCount: 1,
      cancelledCount: 1,
      exceptionCount: 1,
      undatedCount: 1,
      unmatchedBusinessCount: 1,
      unattributedCount: 1,
      excludedDemoCount: 1,
      tombstoneCount: 0,
      unsupportedCurrencyCount: 1,
    },
    monthly: [
      {
        month: 1,
        totals: totals(),
        pendingCount: 1,
        cancelledCount: 1,
        exceptionCount: 0,
      },
      {
        month: 4,
        totals: {
          ...totals(),
          bookingCount: 0,
          grossSales: coverage(null, { eligibleCount: 0, missingCount: 0 }),
        },
        pendingCount: 0,
        cancelledCount: 0,
        exceptionCount: 0,
      },
    ],
    agents: [
      { agent: seller, totals: totals(), pendingCount: 0, cancelledCount: 1 },
    ],
    bookings: [booking(), booking(2, "cancelled")],
    undatedExceptions: [
      {
        ...booking(3),
        reportingDate: null,
        dateSource: "none",
        cohort: "exception",
      },
    ],
    exportComplete: true,
    limitations: ["Synthetic sample only; settlement evidence incomplete"],
  };
}
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
let container: HTMLDivElement;
let root: Root;
let downloads: { filename: string; href: string }[];
let createUrl: ReturnType<typeof vi.spyOn>;
let revokeUrl: ReturnType<typeof vi.spyOn>;
async function render() {
  await act(async () => {
    root.render(React.createElement(ManagementHq));
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
function button(text: string) {
  const found = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].filter(item => item.textContent?.trim() === text);
  expect(found, text).toHaveLength(1);
  return found[0]!;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
  });
}
async function change(label: string, value: string) {
  const control = container.querySelector<HTMLSelectElement>(
    `select[aria-label="${label}"]`
  )!;
  expect(control).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value"
    )!.set!.call(control, value);
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function currentReport() {
  return container.querySelector('[aria-label="Current Management HQ report"]');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", mock.network);
  mock.network.mockImplementation(() => {
    throw new Error("Real network prohibited in offline HQ tests");
  });
  mock.user = {
    id: 47,
    role: "super_admin",
    isActive: true,
    portalStatus: "active",
  };
  mock.loading = false;
  mock.authError = null;
  mock.errors = {};
  mock.fetching = {};
  mock.queryWait = {};
  mock.hooks = [];
  mock.mutations = [];
  mock.mutationCalls = [];
  mock.mutationResets = [];
  mock.mutationWait = undefined;
  mock.mutationError = null;
  mock.connectionMutateAsync.mockReset();
  mock.importMutateAsync.mockReset();
  mock.validationMutateAsync.mockReset();
  mock.finishMutateAsync.mockReset();
  mock.repairMutateAsync.mockReset();
  mock.connectionMutateAsync.mockImplementation(async () => {
    await mock.mutationWait;
    if (mock.mutationError) throw mock.mutationError;
    return mock.connectionResult;
  });
  mock.connectionResult = {
    outcome: "ready",
    message:
      "Portal can connect to Orbit. No bookings have been imported or HQ switched on.",
    checkedAt: "2026-11-24T12:00:00.000Z",
    generationId: 12,
    sourcePublishedAt: null,
    sourceObservationAt: null,
  };
  mock.autoFilters = true;
  mock.data = {
    "managementHq.status": {
      sampleEnabled: true,
      liveConfigured: false,
      hasSample: true,
      stateVersion: 4,
      updatedAt: new Date("2026-04-01"),
    },
    "managementHq.report": report(),
  };
  mock.cancel.mockResolvedValue(undefined);
  mock.refetch.mockResolvedValue(undefined);
  mock.csv.mockResolvedValue({
    csv: "Booking,Status\nSAMPLE-1,confirmed\n",
    filename: "management-hq-SAMPLE-2026.csv",
  });
  downloads = [];
  createUrl = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:synthetic-hq");
  revokeUrl = vi
    .spyOn(URL, "revokeObjectURL")
    .mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    downloads.push({ filename: this.download, href: this.href });
  });
  window.history.replaceState({}, "", "/admin/management-hq");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(mock.network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Management HQ on actual DOM", () => {
  it.each([
    { role: "admin" },
    { role: "agent" },
    { isActive: false },
    { portalStatus: "suspended" },
    { portalStatus: "pending" },
  ])("denies changed current authority %j before querying HQ", async patch => {
    Object.assign(mock.user, patch);
    await render();
    expect(container.textContent).toContain("Access denied");
    expect(currentReport()).toBeNull();
    expect(
      mock.hooks.filter(hook => hook.path.startsWith("managementHq."))
    ).toHaveLength(0);
  });
  it("withholds cached data until fresh auth finishes and rejects disagreement with useAuth", async () => {
    const pending = deferred();
    mock.queryWait["auth.me"] = pending.promise;
    await render();
    expect(currentReport()).toBeNull();
    expect(container.textContent).toContain("Checking current");
    mock.data["auth.me"] = { ...mock.user, id: 48 };
    await act(async () => pending.resolve());
    expect(currentReport()).toBeNull();
    expect(container.textContent).toContain("Access denied");
  });
  it("shows all three views, separate coverage and monthly restatement without private IDs", async () => {
    mock.data["managementHq.report"].totals.applicableVat = coverage(null, {
      eligibleCount: 0,
      missingCount: 0,
      notApplicableCount: 2,
    });
    await render();
    expect(container.querySelector("h1")?.textContent).toBe("Management HQ");
    expect(container.textContent).toContain("Sample data — not live Orbit");
    expect(
      container.querySelector('[aria-label="Executive KPIs"]')
    ).toBeTruthy();
    expect(container.textContent).toContain(
      "January booking changes from £10,000 to £11,000"
    );
    expect(container.textContent).toContain("January 2026");
    expect(container.textContent).toContain("April 2026");
    await click("Financial Performance");
    expect(
      container.querySelector('[aria-label="Financial performance"]')
    ).toBeTruthy();
    expect(container.querySelector('[aria-label="Executive KPIs"]')).toBeNull();
    expect(container.textContent).toContain("2 not applicable");
    for (const text of [
      "Actual card fees",
      "Estimated card fees",
      "PTS fees",
      "Baseline agent commission",
      "Policy-complete agent commission",
      "Settled JLT income",
      "Incomplete · 2 missing",
      "0/2 covered",
    ])
      expect(container.textContent).toContain(text);
    const financialRows = [
      ...container.querySelectorAll(
        '[aria-label="Financial performance"] tbody tr'
      ),
    ];
    expect(
      financialRows.find(row => row.textContent?.includes("Settled JLT income"))
        ?.textContent
    ).toContain("Missing");
    expect(
      financialRows
        .find(row => row.textContent?.includes("Settled JLT income"))
        ?.querySelector("strong")?.textContent
    ).toBe("Missing");
    await click("Agent Activity");
    const agents = container.querySelector('[aria-label="Agent activity"]')!;
    expect(agents.textContent).toContain("Synthetic Seller One");
    expect(agents.textContent).toContain("#101 · JLT101");
    expect(agents.textContent).toContain(
      "Unattributed sellers: 1. Business-link verification not provided: 1 booking records."
    );
    expect(agents.textContent).not.toContain("Synthetic Admin Processor");
    expect(container.textContent).not.toContain("NEVER-RENDER");
    expect(container.querySelector('a[href="/super-admin"]')).toBeTruthy();
    expect(
      container.querySelector("input[type=file], textarea, form")
    ).toBeNull();
  });
  it("keeps provisional current owner and assigned staff separate from null seller and admin processor", async () => {
    const owner = { ...seller, name: "Synthetic Current Owner" };
    const staff = {
      userId: 102,
      uniqueAgentId: "JLT102",
      name: "Synthetic Assigned Staff",
      role: "staff",
    };
    const file = {
      ...booking(),
      seller: null,
      sellerReason: "Current ownership does not establish original seller",
      currentOwner: owner,
      assignedStaff: staff,
      attributionState: "provisional_current_owner",
    };
    mock.data["managementHq.report"].bookings = [file];
    mock.data["managementHq.report"].undatedExceptions = [];
    mock.data["managementHq.report"].agents = [
      {
        agent: owner,
        attributionState: "provisional_current_owner",
        totals: totals(),
        pendingCount: 0,
        cancelledCount: 0,
      },
    ];
    mock.data["managementHq.report"].watermark = "NEVER-RENDER-OPAQUE-CURSOR";
    mock.data["managementHq.report"].snapshotId = "NEVER-RENDER-GENERATION-KEY";
    await render();
    const table = container.querySelector(
      '[aria-label="Booking drilldown"] table'
    )!;
    const headers = [...table.querySelectorAll("thead th")].map(
      item => item.textContent
    );
    const cells = [...table.querySelectorAll("tbody tr:first-child > *")];
    expect(cells[headers.indexOf("Seller")]?.textContent).toContain(
      "Unattributed"
    );
    expect(cells[headers.indexOf("Seller")]?.textContent).not.toContain(
      owner.name
    );
    expect(cells[headers.indexOf("Current owner")]?.textContent).toContain(
      owner.name
    );
    expect(cells[headers.indexOf("Current owner")]?.textContent).toContain(
      "Provisional current owner · not original seller"
    );
    expect(cells[headers.indexOf("Assigned staff")]?.textContent).toContain(
      staff.name
    );
    expect(cells[headers.indexOf("Admin processor")]?.textContent).toContain(
      processor.name
    );
    expect(
      cells[headers.indexOf("Admin processor")]?.textContent
    ).not.toContain(staff.name);
    await click("Agent Activity");
    const activity = container.querySelector('[aria-label="Agent activity"]')!;
    expect(activity.textContent).toContain(
      "Provisional current owner · not original seller"
    );
    expect(activity.textContent).not.toContain(staff.name);
    expect(activity.textContent).not.toContain(processor.name);
    await click("Source values for SAMPLE-1");
    const attribution = container.querySelector(
      '[aria-label="Booking attribution"]'
    )!;
    expect(attribution.textContent).toContain("Current owner");
    expect(attribution.textContent).toContain("Assigned staff");
    expect(attribution.textContent).toContain("SellerUnattributed");
    expect(container.textContent).not.toContain("NEVER-RENDER");
  });
  it.each(["initial", "amended", "cancelled", "registered"] as const)(
    "renders the actual implemented %s scenario without inventing a verified seller",
    async scenario => {
      const {
        runHqImplementedSampleScenario,
        createHqImplementedSampleDirectory,
      } = await import("../../../../server/management-hq-implemented-fixtures");
      const { getHqReport } = await import(
        "../../../../server/management-hq-engine"
      );
      const state = await runHqImplementedSampleScenario(scenario);
      mock.data["managementHq.report"] = await getHqReport(
        state,
        createHqImplementedSampleDirectory(),
        { year: 2026 }
      );
      mock.data["managementHq.report"].sourceMode = "sample";
      await render();
      const table = container.querySelector(
        '[aria-label="Booking drilldown"]'
      )!;
      expect(table.textContent).toContain("SYN-HQ-1");
      expect(table.textContent).toContain(
        scenario === "initial" ? "£10,000.00" : "£11,000.00"
      );
      expect(table.textContent).toContain(
        scenario === "registered" ? "2026-02-03" : "2026-01-10"
      );
      expect(table.textContent).toContain(
        "Original seller unavailable; current owner provisional"
      );
      expect(table.textContent).toContain("Synthetic Assigned Staff");
      expect(table.textContent).not.toContain("Synthetic Admin Processor");
      const cancelled = scenario === "cancelled" || scenario === "registered";
      const kpis = container.querySelector('[aria-label="Executive KPIs"]')!;
      const bookings = [...kpis.querySelectorAll("div")].find(
        item => item.querySelector("h2")?.textContent === "Active bookings"
      );
      expect(bookings?.querySelector("strong")?.textContent).toBe(
        cancelled ? "0" : "1"
      );
      if (!cancelled)
        expect(kpis.textContent).toContain(
          scenario === "initial" ? "£1,500.00" : "£2,500.00"
        );
      await click("Agent Activity");
      expect(
        container.querySelector('[aria-label="Agent activity"]')?.textContent
      ).toContain("Provisional current owner · not original seller");
      expect(container.textContent).not.toContain(state.resumeCursor);
    }
  );
  it("preserves cancelled records, reporting dates, processing-only attribution and sourced drilldown", async () => {
    await render();
    const table = container.querySelector('[aria-label="Booking drilldown"]')!;
    expect(table.textContent).toContain("cancelled");
    expect(table.textContent).toContain("2026-01-15");
    expect(table.textContent).toContain("Admin processor");
    expect(table.textContent).toContain("Processing only");
    await click("Source values for SAMPLE-2");
    const detail = container.querySelector("#hq-source-detail")!;
    expect(detail.textContent).toContain(
      "cancelled · reporting date 2026-01-15"
    );
    expect(detail.textContent).toContain("Source cancellation charges£25.00");
    expect(detail.textContent).toContain("policy complete: no");
    expect(detail.textContent).toContain("Actual card feesMissing");
    expect(detail.textContent).toContain("No recorded settlement evidence");
    await click("Close source detail");
    expect(container.querySelector("#hq-source-detail")).toBeNull();
  });
  it.each(["managementHq.status", "managementHq.report", "auth.me"])(
    "withholds last successful data after %s fails",
    async path => {
      await render();
      expect(currentReport()).toBeTruthy();
      mock.errors[path] = {
        data: { code: "FORBIDDEN" },
        message: "Synthetic authority changed",
      };
      await render();
      expect(currentReport()).toBeNull();
      expect(container.textContent).not.toContain("Synthetic Seller One");
      expect(container.textContent).not.toContain("SAMPLE-1");
      expect(mock.csv).not.toHaveBeenCalled();
    }
  );
  it("withholds cached report during pending refresh and does not refetch on focus", async () => {
    await render();
    for (const path of [
      "auth.me",
      "managementHq.status",
      "managementHq.report",
    ]) {
      const hook = mock.hooks.filter(item => item.path === path).at(-1)!;
      expect(hook.options).toMatchObject({
        refetchOnWindowFocus: false,
        refetchOnMount: "always",
        staleTime: 0,
        gcTime: 0,
      });
      expect(hook.options).not.toHaveProperty("placeholderData");
    }
    mock.fetching["managementHq.report"] = true;
    await render();
    expect(currentReport()).toBeNull();
    expect(button("Refresh").disabled).toBe(true);
    mock.fetching["managementHq.report"] = false;
    await render();
    const pending = deferred<any>();
    mock.refetch.mockImplementation(() => pending.promise);
    await click("Refresh");
    expect(currentReport()).toBeNull();
    expect(button("Refresh").disabled).toBe(true);
    expect(button("Replay value amendment").disabled).toBe(true);
    await act(async () =>
      pending.resolve({ data: mock.data["managementHq.status"], error: null })
    );
    expect(currentReport()).toBeTruthy();
    expect(mock.refetch).toHaveBeenCalledWith("managementHq.status", {
      cancelRefetch: true,
    });
    expect(mock.cancel).toHaveBeenCalledWith(
      "utils.managementHq.report",
      undefined
    );
    expect(mock.mutations).toHaveLength(0);
  });
  it("does not show a previous identity's cached report until its own fresh observer succeeds", async () => {
    await render();
    const pending = deferred();
    mock.queryWait["managementHq.report"] = pending.promise;
    mock.user = { ...mock.user, id: 48 };
    await render();
    expect(currentReport()).toBeNull();
    expect(container.textContent).not.toContain("Synthetic Seller One");
    await act(async () => pending.resolve());
    expect(currentReport()?.getAttribute("data-actor")).toBe("48");
  });
  it("shows disabled and absent samples as unavailable, never fake zero/live data", async () => {
    mock.data["managementHq.status"].sampleEnabled = false;
    await render();
    expect(currentReport()).toBeNull();
    expect(container.textContent).toContain("Sample reporting is disabled");
    expect(button("Load initial sample").disabled).toBe(true);
    mock.data["managementHq.status"].sampleEnabled = true;
    mock.data["managementHq.status"].hasSample = false;
    mock.data["managementHq.status"].stateVersion = null;
    await render();
    expect(container.textContent).toContain("No sample loaded");
    expect(button("Load initial sample").disabled).toBe(false);
    expect(button("Replay value amendment").disabled).toBe(true);
    await click("Load initial sample");
    expect(mock.mutations).toEqual([
      { scenario: "initial", expectedVersion: null },
    ]);
    expect(currentReport()).toBeTruthy();
  });
  it("sends only scenario/CAS payloads and prevents repeated actions while pending", async () => {
    await render();
    const pending = deferred();
    mock.mutationWait = pending.promise;
    await click("Replay value amendment");
    expect(mock.mutations).toEqual([
      { scenario: "amended", expectedVersion: 4 },
    ]);
    expect(currentReport()).toBeNull();
    for (const text of [
      "Load initial sample",
      "Replay value amendment",
      "Replay sample cancellation",
      "Replay later registration",
      "Refresh",
    ])
      expect(button(text).disabled).toBe(true);
    await click("Replay sample cancellation");
    expect(mock.mutations).toHaveLength(1);
    await act(async () => pending.resolve());
    await click("Replay sample cancellation");
    expect(mock.mutations[1]).toEqual({
      scenario: "cancelled",
      expectedVersion: 5,
    });
    expect(container.textContent).toContain("State version: 6");
  });
  it("withholds values on CAS conflict and requires refresh before another replay", async () => {
    await render();
    mock.mutationError = { data: { code: "CONFLICT" } };
    await click("Replay value amendment");
    expect(currentReport()).toBeNull();
    expect(container.textContent).toContain("Refresh before replaying");
    expect(button("Replay value amendment").disabled).toBe(true);
    mock.mutationError = null;
    await click("Refresh");
    expect(currentReport()).toBeTruthy();
    await click("Replay value amendment");
    expect(mock.mutations.at(-1)).toEqual({
      scenario: "amended",
      expectedVersion: 4,
    });
  });
  it("uses exact annual/monthly filters, withholds mismatched data and exports only on click", async () => {
    await render();
    expect(
      mock.hooks.filter(hook => hook.path === "managementHq.report").at(-1)
        ?.input
    ).toEqual({ year: 2026 });
    expect(mock.csv).not.toHaveBeenCalled();
    await change("Reporting month", "4");
    await change("Reporting year", "2027");
    expect(
      mock.hooks.filter(hook => hook.path === "managementHq.report").at(-1)
        ?.input
    ).toEqual({ year: 2027, month: 4 });
    await click("Export all filtered records");
    expect(mock.csv).toHaveBeenCalledWith({ year: 2027, month: 4 });
    mock.autoFilters = false;
    await render();
    expect(currentReport()).toBeNull();
  });
  it("paginates retained records at 25 and exports all filtered records with URL/anchor cleanup", async () => {
    mock.data["managementHq.report"].bookings = Array.from(
      { length: 28 },
      (_, index) => booking(index + 1)
    );
    mock.data["managementHq.report"].undatedExceptions = [];
    await render();
    const table = container.querySelector(
      '[aria-label="Booking drilldown"] table'
    )!;
    expect(table.querySelectorAll("tbody tr")).toHaveLength(25);
    expect(button("Source values for SAMPLE-25")).toBeTruthy();
    await click("Next bookings");
    expect(table.querySelectorAll("tbody tr")).toHaveLength(3);
    await click("Export all filtered records");
    expect(mock.csv.mock.calls[0][0]).toEqual({ year: 2026 });
    expect(downloads).toEqual([
      { filename: "management-hq-SAMPLE-2026.csv", href: "blob:synthetic-hq" },
    ]);
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(revokeUrl).toHaveBeenCalledWith("blob:synthetic-hq");
    expect(document.querySelector("a[download]")).toBeNull();
  });
  it("prevents exporting a server-incomplete report", async () => {
    mock.data["managementHq.report"].exportComplete = false;
    await render();
    expect(button("Export all filtered records").disabled).toBe(true);
    expect(container.textContent).toContain("not a complete file");
    await click("Export all filtered records");
    expect(mock.csv).not.toHaveBeenCalled();
  });
  it.each([
    "actor",
    "revoked",
    "filter",
    "route",
    "cancel",
    "register",
    "refresh",
    "query-error",
    "unmount",
  ])("discards a late export after %s changes", async changeType => {
    await render();
    const pending = deferred<any>();
    mock.csv.mockReturnValue(pending.promise);
    await click("Export all filtered records");
    expect(button("Preparing CSV…").disabled).toBe(true);
    if (changeType === "actor") {
      mock.user = { ...mock.user, id: 48 };
      await render();
    }
    if (changeType === "revoked") {
      mock.user = { ...mock.user, isActive: false };
      await render();
    }
    if (changeType === "filter") await change("Reporting month", "4");
    if (changeType === "route")
      await act(async () =>
        window.history.replaceState({}, "", "/super-admin")
      );
    if (changeType === "cancel") await click("Replay sample cancellation");
    if (changeType === "register") await click("Replay later registration");
    if (changeType === "refresh") await click("Refresh");
    if (changeType === "query-error") {
      mock.errors["managementHq.report"] = { data: { code: "FORBIDDEN" } };
      await render();
    }
    if (changeType === "unmount") await act(async () => root.render(null));
    await act(async () =>
      pending.resolve({ csv: "Must never download", filename: "stale.csv" })
    );
    expect(downloads).toHaveLength(0);
    expect(createUrl).not.toHaveBeenCalled();
  });
  it("makes two separate uncached requests when actor B exports actor A's pending period", async () => {
    const actorA = deferred<any>();
    const actorB = deferred<any>();
    mock.csv
      .mockImplementationOnce(() => actorA.promise)
      .mockImplementationOnce(() => actorB.promise);
    await render();
    await click("Export all filtered records");
    mock.user = { ...mock.user, id: 48 };
    await render();
    await click("Export all filtered records");
    expect(mock.csv).toHaveBeenCalledTimes(2);
    expect(mock.csv.mock.calls).toEqual([[{ year: 2026 }], [{ year: 2026 }]]);
    await act(async () =>
      actorA.resolve({ csv: "ACTOR-A", filename: "actor-A.csv" })
    );
    expect(downloads).toHaveLength(0);
    await act(async () =>
      actorB.resolve({ csv: "ACTOR-B", filename: "actor-B.csv" })
    );
    expect(downloads.map(download => download.filename)).toEqual([
      "actor-B.csv",
    ]);
    const blob = createUrl.mock.calls[0][0] as Blob;
    expect(await blob.text()).toBe("ACTOR-B");
  });
  it("withholds the report after a current export access error rather than preserving stale totals", async () => {
    await render();
    mock.csv.mockRejectedValue({ data: { code: "FORBIDDEN" } });
    await click("Export all filtered records");
    expect(currentReport()).toBeNull();
    expect(container.textContent).toContain("Report or export access failed");
    expect(downloads).toHaveLength(0);
  });
  it("checks Orbit only after a click, sends no input, and renders a safe ready result", async () => {
    await render();
    expect(mock.mutations).toHaveLength(0);
    expect(button("Check Orbit connection").disabled).toBe(false);
    await click("Check Orbit connection");
    expect(mock.mutations).toEqual([undefined]);
    expect(container.textContent).toContain("Portal can connect to Orbit.");
    expect(container.textContent).not.toContain("source health only");
    expect(container.textContent).not.toContain("HQ_ORBIT");
    expect(container.textContent).not.toContain("https://");
    expect(currentReport()).toBeTruthy();
  });
  it("locks duplicate connection clicks and shows plain missing-key failure", async () => {
    const pending = deferred<any>();
    mock.mutationWait = pending.promise;
    await render();
    await click("Check Orbit connection");
    expect(mock.mutations).toEqual([undefined]);
    expect(button("Checking…").disabled).toBe(true);
    await click("Checking…");
    expect(mock.mutations).toHaveLength(1);
    mock.mutationWait = undefined;
    mock.connectionResult = {
      outcome: "missing_key",
      message: "Orbit connection is not configured on the server.",
      checkedAt: "2026-11-24T12:01:00.000Z",
      generationId: null,
      sourcePublishedAt: null,
      sourceObservationAt: null,
    };
    await act(async () => pending.resolve());
    expect(container.textContent).toContain(
      "Orbit connection is not configured"
    );
    expect(container.textContent).not.toContain("secret");
    expect(container.textContent).not.toContain("https://");
  });
  it("renders huge and precise source money strings without Number coercion", () => {
    expect(formatHqMoney("900719925474099312345678.12")).toBe(
      "£900,719,925,474,099,312,345,678.12"
    );
    expect(formatHqMoney("1234.5678")).toBe("£1,234.5678");
    expect(formatHqMoney("-12.5")).toBe("-£12.50");
    expect(formatHqMoney("0")).toBe("£0.00");
    expect(formatHqMoney(null)).toBe("Missing");
    expect(formatHqMoney("Infinity")).toBe("Unavailable");
  });
});

function liveFixture(patch: Record<string, any> = {}) {
  const live = {
    syncEnabled: true,
    readEnabled: true,
    configured: true,
    configurationCode: null,
    intervalSeconds: 300,
    freshnessSeconds: 900,
    freshnessTargetSeconds: 900,
    health: "ready",
    hasPublished: true,
    stateVersion: 8,
    generationId: 12,
    lastAttemptAt: "2026-11-24T12:01:00Z",
    lastSuccessfulCheckAt: "2026-11-24T12:00:00Z",
    lastPublishedAt: "2026-11-24T11:00:00Z",
    nextDueAt: "2026-11-24T12:05:00Z",
    lastErrorCode: null,
    recoveryGuidance: null,
    stageStatus: "applied",
    progress: null,
    sourceObservationAt: "2026-11-24T11:59:50Z",
    sourcePublishedAt: "2026-11-24T11:59:51Z",
    sourceAgeSeconds: 10,
    isStale: false,
    ...patch,
  };
  mock.data["managementHq.status"] = {
    sampleEnabled: false,
    liveConfigured: live.configured,
    hasSample: false,
    stateVersion: live.stateVersion,
    updatedAt: live.lastPublishedAt,
    reportMode: "live",
    live,
  };
  const data = report();
  data.sourceMode = "live";
  data.stateVersion = live.stateVersion;
  data.stale = live.isStale;
  data.sourceAgeSeconds = live.sourceAgeSeconds;
  data.limitations = [
    "Orbit reporting import; semantic acceptance not yet verified",
  ];
  data.bookings = [
    {
      ...booking(),
      bookingRef: "OFFLINE-LIVE-FIXTURE",
      seller: null,
      processor: null,
      attributionState: "provisional_current_owner",
    },
  ];
  data.undatedExceptions = [];
  data.agents = [];
  mock.data["managementHq.report"] = data;
  mock.csv.mockResolvedValue({
    csv: "Reference,Status\nOFFLINE-LIVE-FIXTURE,confirmed\n",
    filename: "management-hq-LIVE-2026.csv",
  });
  return live;
}
function assertNoSampleControls() {
  expect(
    container.querySelector('[aria-label="Sample data warning"]')
  ).toBeNull();
  expect(container.querySelector('[aria-label="Sample scenarios"]')).toBeNull();
  expect(container.textContent).not.toContain("Load initial sample");
  expect(container.textContent).not.toContain("Replay value amendment");
  expect(mock.mutations).toHaveLength(0);
}
describe("Management HQ production wiring on actual DOM", () => {
  it.each([
    {
      configured: false,
      health: "needs_attention",
      hasPublished: false,
      configurationCode: "CONFIG_INCOMPLETE",
    },
    {
      configured: false,
      health: "needs_attention",
      hasPublished: false,
      configurationCode: "CONFIG_INVALID",
    },
    {
      hasPublished: false,
      health: "no_data",
      generationId: null,
      stateVersion: null,
      sourceAgeSeconds: null,
    },
    { readEnabled: false, hasPublished: false, health: "progress" },
  ])(
    "awaiting connection/import/read approval is unavailable, never zero %j",
    async patch => {
      liveFixture(patch);
      await render();
      assertNoSampleControls();
      expect(currentReport()).toBeNull();
      expect(container.textContent).toContain("unavailable, not zero");
      expect(
        container.querySelector('[aria-label="Executive KPIs"]')
      ).toBeNull();
      expect(mock.csv).not.toHaveBeenCalled();
    }
  );
  it("disabled production hides sample controls and cached financial values", async () => {
    mock.data["managementHq.status"] = {
      reportMode: "disabled",
      sampleEnabled: false,
      hasSample: false,
      stateVersion: null,
      liveConfigured: false,
    };
    await render();
    assertNoSampleControls();
    expect(container.textContent).toContain(
      "disabled pending connection and acceptance"
    );
    expect(currentReport()).toBeNull();
  });
  it("partial import without publication shows progress, not a zero report", async () => {
    liveFixture({
      health: "progress",
      hasPublished: false,
      progress: {
        kind: "backfill",
        phase: "business",
        pages: 3,
        recordsRead: 210,
      },
    });
    await render();
    assertNoSampleControls();
    expect(container.textContent).toContain("3 pages · 210 records read");
    expect(container.textContent).toContain(
      "Partial records are not published"
    );
    expect(currentReport()).toBeNull();
  });
  it.each(["progress", "backoff", "stale", "needs_attention"])(
    "last-good %s remains clearly qualified and source errors use safe staff wording",
    async health => {
      liveFixture({
        health,
        isStale: true,
        sourceAgeSeconds: 1800,
        lastErrorCode:
          health === "needs_attention"
            ? "AUTH_DENIED"
            : health === "backoff"
              ? "TIMEOUT"
              : null,
        progress:
          health === "progress"
            ? { kind: "catchup", phase: "changes", pages: 2, recordsRead: 60 }
            : null,
      });
      await render();
      assertNoSampleControls();
      expect(currentReport()).toBeTruthy();
      expect(container.textContent).toContain("last-good complete publication");
      expect(container.textContent).toContain("Stale source warning");
      expect(container.textContent).not.toContain("AUTH_DENIED");
      expect(container.textContent).not.toContain("TIMEOUT");
      expect(container.textContent).toContain("Last successful check");
      expect(container.textContent).toContain("Portal report publication");
      expect(container.textContent).toContain("1800 seconds");
      expect(container.textContent).not.toContain("Latest restated sample");
      if (health === "backoff")
        expect(container.textContent).toContain("Bounded retry");
      if (health === "needs_attention")
        expect(container.textContent).toContain("protected investigation");
    }
  );
  it.each([
    "STORE_UNAVAILABLE",
    "INVALID_PERSISTED_STATE",
    "SOURCE_BINDING_CHANGED",
    "CONFIG_INVALID",
    "SOURCE_OR_STORE_UNAVAILABLE",
  ])("%s suppresses all cached report and exportability", async code => {
    liveFixture();
    await render();
    expect(currentReport()).toBeTruthy();
    mock.data["managementHq.status"].live.lastErrorCode = code;
    mock.data["managementHq.status"].live.health = "needs_attention";
    await render();
    assertNoSampleControls();
    expect(currentReport()).toBeNull();
    expect(container.textContent).not.toContain("OFFLINE-LIVE-FIXTURE");
    expect(container.textContent).not.toContain(code);
    expect(mock.csv).not.toHaveBeenCalled();
  });
  it("all three views remain available in live mode without source writes", async () => {
    liveFixture();
    await render();
    assertNoSampleControls();
    expect(
      container.querySelector('[aria-label="Executive KPIs"]')
    ).toBeTruthy();
    await click("Financial Performance");
    expect(
      container.querySelector('[aria-label="Financial performance"]')
    ).toBeTruthy();
    await click("Agent Activity");
    expect(
      container.querySelector('[aria-label="Agent activity"]')
    ).toBeTruthy();
    expect(container.textContent).toContain(
      "not evidence of the original seller"
    );
    await click("Refresh");
    expect(mock.refetch).toHaveBeenCalledWith("managementHq.status", {
      cancelRefetch: true,
    });
    expect(mock.mutations).toHaveLength(0);
    expect(mock.hooks.some(hook => hook.options?.refetchInterval)).toBe(false);
  });
  it("live UI refuses cached sample report and sample UI refuses cached live report", async () => {
    const sample = report();
    liveFixture();
    mock.data["managementHq.report"] = sample;
    await render();
    assertNoSampleControls();
    expect(currentReport()).toBeNull();
    const live = { ...report(), sourceMode: "live", stateVersion: 8 };
    mock.data["managementHq.status"] = {
      reportMode: "sample",
      sampleEnabled: true,
      hasSample: true,
      stateVersion: 8,
    };
    mock.data["managementHq.report"] = live;
    await render();
    expect(currentReport()).toBeNull();
    expect(container.textContent).not.toContain("£6,000.00");
  });
  it("mode/state-version remount blocks previous generation until matching fresh report", async () => {
    liveFixture();
    await render();
    expect(currentReport()).toBeTruthy();
    mock.data["managementHq.status"].stateVersion = 9;
    await render();
    expect(currentReport()).toBeNull();
    mock.data["managementHq.report"].stateVersion = 9;
    await render();
    expect(currentReport()).toBeTruthy();
  });
  it("LIVE CSV download is click-only and labelled LIVE", async () => {
    liveFixture();
    await render();
    expect(mock.csv).not.toHaveBeenCalled();
    await click("Export all filtered records");
    expect(downloads.map(download => download.filename)).toEqual([
      "management-hq-LIVE-2026.csv",
    ]);
    expect(mock.csv.mock.calls).toEqual([[{ year: 2026 }]]);
  });
  it("live CSV result with SAMPLE filename is rejected and clears report", async () => {
    liveFixture();
    mock.csv.mockResolvedValue({
      csv: "wrong mode",
      filename: "management-hq-SAMPLE-2026.csv",
    });
    await render();
    await click("Export all filtered records");
    expect(downloads).toHaveLength(0);
    expect(currentReport()).toBeNull();
  });
  it.each([
    "actor",
    "route",
    "filter",
    "mode",
    "status-error",
    "read-off",
    "generation",
  ])("late LIVE CSV cannot download after %s changes", async changeType => {
    liveFixture();
    await render();
    const pending = deferred<any>();
    mock.csv.mockReturnValue(pending.promise);
    await click("Export all filtered records");
    if (changeType === "actor") {
      mock.user = { ...mock.user, id: 48 };
      await render();
    }
    if (changeType === "route")
      await act(async () =>
        window.history.replaceState({}, "", "/super-admin")
      );
    if (changeType === "filter") await change("Reporting month", "2");
    if (changeType === "mode") {
      mock.data["managementHq.status"].reportMode = "sample";
      mock.data["managementHq.status"].sampleEnabled = true;
      mock.data["managementHq.status"].hasSample = true;
      await render();
    }
    if (changeType === "status-error") {
      mock.errors["managementHq.status"] = { message: "secret source error" };
      await render();
    }
    if (changeType === "read-off") {
      mock.data["managementHq.status"].live.readEnabled = false;
      await render();
    }
    if (changeType === "generation") {
      mock.data["managementHq.status"].stateVersion = 9;
      await render();
    }
    await act(async () =>
      pending.resolve({
        csv: "stale private result",
        filename: "management-hq-LIVE-2026.csv",
      })
    );
    expect(downloads).toHaveLength(0);
    expect(createUrl).not.toHaveBeenCalled();
  });
  it("current UTC year defaults dynamically with a broad history selector", async () => {
    liveFixture();
    await render();
    const select = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Reporting year"]'
    )!;
    expect(select.value).toBe(String(new Date().getUTCFullYear()));
    expect([...select.options].map(option => option.value)).toContain("2000");
    expect([...select.options].map(option => option.value)).toContain("2100");
  });
});

const READY_CONNECTION_TEXT =
  "Portal can connect to Orbit. No bookings have been imported or HQ switched on.";
function connectionPanel() {
  return container.querySelector('[aria-label="Orbit connection check"]')!;
}
function connectionChecks() {
  return mock.mutationCalls.filter(
    call => call.path === "managementHq.checkConnection"
  );
}
function sampleMutations() {
  return mock.mutationCalls.filter(call => call.path === "managementHq.sample");
}
function connectionPayload(patch: Record<string, unknown> = {}) {
  return {
    outcome: "ready",
    message: READY_CONNECTION_TEXT,
    checkedAt: "2026-11-24T12:01:00.000Z",
    generationId: 12,
    sourcePublishedAt: "2026-11-24T12:00:00.000Z",
    sourceObservationAt: "2026-11-24T11:59:00.000Z",
    ...patch,
  };
}
async function connectionBoundaryChange(changeType: string) {
  if (changeType === "actor") mock.user = { ...mock.user, id: 48 };
  if (changeType === "revoked") mock.user = { ...mock.user, isActive: false };
  if (changeType === "auth-pending") mock.fetching["auth.me"] = true;
  if (changeType === "mode")
    mock.data["managementHq.status"].reportMode = "disabled";
  if (changeType === "status-error")
    mock.errors["managementHq.status"] = {
      data: { code: "INTERNAL_SERVER_ERROR" },
      message: "NEVER-RENDER raw SQL bearer https://private.invalid",
    };
  if (changeType === "status-pending")
    mock.fetching["managementHq.status"] = true;
  if (changeType === "generation")
    mock.data["managementHq.status"].stateVersion++;
  if (changeType === "read-off")
    mock.data["managementHq.status"].live.readEnabled = false;
  if (changeType === "settings")
    mock.data["managementHq.status"].live.intervalSeconds = 600;
  if (changeType === "freshness-settings")
    mock.data["managementHq.status"].live.freshnessSeconds = 1800;
  if (changeType === "sync-settings")
    mock.data["managementHq.status"].live.syncEnabled = false;
  if (changeType === "configuration-error")
    mock.data["managementHq.status"].live.configurationCode = "CONFIG_INVALID";
  if (changeType === "live-configured")
    mock.data["managementHq.status"].liveConfigured = false;
  if (changeType === "unmount") {
    await act(async () => root.render(null));
    return;
  }
  if (changeType === "route") {
    await act(async () => window.history.replaceState({}, "", "/super-admin"));
    return;
  }
  // A queued change event can arrive after the controls have been disabled.
  // Dispatch the real DOM event to exercise request-period invalidation too.
  if (changeType === "month") {
    await change("Reporting month", "2");
    return;
  }
  if (changeType === "year") {
    await change("Reporting year", "2027");
    return;
  }
  await render();
}

describe("Orbit connection check dedicated lifecycle DOM regressions", () => {
  it("never checks on mount, rerender, focus, Refresh, period change, polling time or storage", async () => {
    const storageGet = vi.spyOn(Storage.prototype, "getItem");
    const storageSet = vi.spyOn(Storage.prototype, "setItem");
    const storageRemove = vi.spyOn(Storage.prototype, "removeItem");
    await render();
    await render();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await click("Refresh");
    await change("Reporting month", "2");
    vi.useFakeTimers();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(connectionChecks()).toHaveLength(0);
    expect(mock.connectionMutateAsync).not.toHaveBeenCalled();
    expect(
      mock.hooks.some(hook => hook.path === "managementHq.checkConnection")
    ).toBe(false);
    expect(mock.hooks.some(hook => hook.options?.refetchInterval)).toBe(false);
    expect(storageGet).not.toHaveBeenCalled();
    expect(storageSet).not.toHaveBeenCalled();
    expect(storageRemove).not.toHaveBeenCalled();
  });

  it("is usable with HQ disabled, and a ready result enables neither report reads nor sample imports", async () => {
    mock.data["managementHq.status"] = {
      reportMode: "disabled",
      sampleEnabled: false,
      hasSample: false,
      stateVersion: null,
      liveConfigured: false,
    };
    await render();
    expect(button("Check Orbit connection").disabled).toBe(false);
    const before = structuredClone(mock.data["managementHq.status"]);
    await click("Check Orbit connection");
    expect(connectionChecks()).toEqual([
      { path: "managementHq.checkConnection", actorId: 47, input: undefined },
    ]);
    expect(mock.data["managementHq.status"]).toEqual(before);
    expect(connectionPanel().textContent).toContain(READY_CONNECTION_TEXT);
    expect(currentReport()).toBeNull();
    expect(
      container.querySelector('[aria-label="Sample scenarios"]')
    ).toBeNull();
    expect(mock.hooks.some(hook => hook.path === "managementHq.report")).toBe(
      false
    );
    expect(sampleMutations()).toHaveLength(0);
    expect(mock.refetch).not.toHaveBeenCalled();
    expect(mock.csv).not.toHaveBeenCalled();
  });

  it.each([
    { readEnabled: false },
    { hasPublished: false },
    { configured: false },
  ])(
    "a ready health result does not override live approval/publication/configuration %j",
    async patch => {
      liveFixture(patch);
      await render();
      await click("Check Orbit connection");
      expect(connectionPanel().textContent).toContain(READY_CONNECTION_TEXT);
      expect(currentReport()).toBeNull();
      expect(mock.hooks.some(hook => hook.path === "managementHq.report")).toBe(
        false
      );
      expect(sampleMutations()).toHaveLength(0);
      expect(mock.refetch).not.toHaveBeenCalled();
    }
  );

  it("locks same-tick duplicate clicks plus Refresh, every sample action and both period controls during its flight", async () => {
    const pending = deferred<any>();
    mock.connectionMutateAsync.mockReturnValue(pending.promise);
    await render();
    const check = button("Check Orbit connection");
    await act(async () => {
      check.click();
      check.click();
    });
    expect(connectionChecks()).toHaveLength(1);
    expect(mock.connectionMutateAsync.mock.calls).toEqual([[undefined]]);
    for (const label of [
      "Checking…",
      "Refresh",
      "Load initial sample",
      "Replay value amendment",
      "Replay sample cancellation",
      "Replay later registration",
    ]) {
      expect(button(label).disabled).toBe(true);
      await click(label);
    }
    for (const label of ["Reporting year", "Reporting month"])
      expect(
        container.querySelector<HTMLSelectElement>(
          `select[aria-label="${label}"]`
        )!.disabled
      ).toBe(true);
    expect(sampleMutations()).toHaveLength(0);
    expect(mock.refetch).not.toHaveBeenCalled();
    await act(async () => pending.resolve(connectionPayload()));
    expect(button("Check Orbit connection").disabled).toBe(false);
    expect(button("Refresh").disabled).toBe(false);
    expect(button("Replay value amendment").disabled).toBe(false);
    expect(
      container.querySelector<HTMLSelectElement>(
        'select[aria-label="Reporting month"]'
      )!.disabled
    ).toBe(false);
  });

  it("clears its prior result immediately on a new attempt and leaves existing sample authority unchanged", async () => {
    await render();
    await click("Check Orbit connection");
    expect(connectionPanel().textContent).toContain(READY_CONNECTION_TEXT);
    const before = structuredClone(mock.data["managementHq.status"]);
    const pending = deferred<any>();
    mock.connectionMutateAsync.mockReturnValue(pending.promise);
    await click("Check Orbit connection");
    expect(connectionPanel().textContent).not.toContain(READY_CONNECTION_TEXT);
    expect(connectionPanel().textContent).not.toContain("Checked ");
    expect(connectionPanel().textContent).toContain(
      "Checking the Orbit connection…"
    );
    await act(async () =>
      pending.resolve(connectionPayload({ outcome: "missing_key" }))
    );
    expect(connectionPanel().textContent).toContain(
      "Orbit connection is not configured on the server."
    );
    expect(connectionPanel().textContent).not.toContain(READY_CONNECTION_TEXT);
    expect(mock.data["managementHq.status"]).toEqual(before);
    expect(currentReport()).toBeTruthy();
    expect(sampleMutations()).toHaveLength(0);
    expect(mock.refetch).not.toHaveBeenCalled();
  });

  it.each([
    ["ready", READY_CONNECTION_TEXT],
    [
      "stale",
      "Orbit is connected, but its latest reporting data is out of date.",
    ],
    ["not_ready", "Orbit’s reporting data is not ready yet."],
    ["missing_key", "Orbit connection is not configured on the server."],
    ["invalid_settings", "Orbit connection settings are invalid."],
    ["key_rejected", "Orbit reporting key was rejected."],
    ["unavailable", "Portal could not complete the Orbit connection check."],
  ])(
    "renders only fixed staff wording for %s, never response messages or source payload",
    async (outcome, expected) => {
      mock.connectionMutateAsync.mockResolvedValue(
        connectionPayload({
          outcome,
          message:
            "NEVER-RENDER SQL secret Bearer https://private.invalid HQ_ORBIT_REPORTING_API_KEY",
          generationId: "NEVER-RENDER generation",
          sourcePublishedAt: "NEVER-RENDER timestamp",
          sourceObservationAt: "NEVER-RENDER observation",
          checkedAt: "NEVER-RENDER bad date",
          source: { customer: "NEVER-RENDER", apiKey: "NEVER-RENDER" },
        })
      );
      await render();
      await click("Check Orbit connection");
      expect(connectionPanel().textContent).toContain(expected);
      expect(
        connectionPanel().querySelector(
          outcome === "ready" ? '[role="status"]' : '[role="alert"]'
        )
      ).toBeTruthy();
      expect(connectionPanel().textContent).toContain("Checked ");
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(container.textContent).not.toContain("Invalid Date");
      expect(container.textContent).not.toContain("HQ_ORBIT");
      expect(currentReport()).toBeTruthy();
      expect(sampleMutations()).toHaveLength(0);
    }
  );

  it.each([
    null,
    undefined,
    {},
    { outcome: "__proto__", message: "NEVER-RENDER" },
  ])(
    "handles a malformed result safely without invented readiness %j",
    async payload => {
      mock.connectionMutateAsync.mockResolvedValue(payload);
      await render();
      await click("Check Orbit connection");
      expect(connectionPanel().textContent).toContain(
        "Portal could not complete the Orbit connection check."
      );
      expect(connectionPanel().textContent).not.toContain(
        READY_CONNECTION_TEXT
      );
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(button("Check Orbit connection").disabled).toBe(false);
    }
  );

  it.each([
    new Error("NEVER-RENDER SQL Bearer https://private.invalid"),
    {
      data: { code: "INTERNAL_SERVER_ERROR" },
      message: "NEVER-RENDER SQL credentials",
    },
    { code: "TIMEOUT", message: "NEVER-RENDER provider detail" },
  ])(
    "sanitizes ordinary rejected promises without changing existing mutation guards %j",
    async error => {
      mock.connectionMutateAsync.mockRejectedValue(error);
      await render();
      await click("Check Orbit connection");
      expect(connectionPanel().textContent).toContain(
        "Portal could not complete the Orbit connection check."
      );
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(currentReport()).toBeTruthy();
      expect(button("Replay value amendment").disabled).toBe(false);
      expect(sampleMutations()).toHaveLength(0);
      expect(button("Check Orbit connection").disabled).toBe(false);
    }
  );

  it.each([
    "actor",
    "revoked",
    "auth-pending",
    "unmount",
    "route",
    "month",
    "year",
    "mode",
    "status-error",
    "status-pending",
    "generation",
    "read-off",
    "settings",
  ])(
    "withholds a late ready result after %s, and settles its own flight despite display invalidation",
    async changeType => {
      liveFixture();
      const pending = deferred<any>();
      mock.connectionMutateAsync.mockReturnValue(pending.promise);
      await render();
      await click("Check Orbit connection");
      await connectionBoundaryChange(changeType);
      await act(async () => pending.resolve(connectionPayload()));
      expect(container.textContent).not.toContain(READY_CONNECTION_TEXT);
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(container.textContent).not.toContain(
        "Checking the Orbit connection…"
      );
      expect(
        container.querySelector(
          '[aria-label="Orbit connection check"] [role="alert"]'
        )
      ).toBeNull();
      if (changeType === "status-pending") {
        expect(button("Refresh").disabled).toBe(true);
        mock.fetching["managementHq.status"] = false;
        await render();
      }
      if (!["revoked", "auth-pending", "unmount"].includes(changeType)) {
        expect(button("Refresh").disabled).toBe(false);
        expect(button("Check Orbit connection").disabled).toBe(false);
        mock.connectionMutateAsync.mockResolvedValue(connectionPayload());
        await click("Check Orbit connection");
        expect(connectionChecks()).toHaveLength(2);
        expect(connectionPanel().textContent).toContain(READY_CONNECTION_TEXT);
      }
    }
  );

  it.each(["route", "mode", "status-error", "month"])(
    "withholds even a late authorization rejection after %s instead of revoking a different boundary",
    async changeType => {
      const pending = deferred<any>();
      mock.connectionMutateAsync.mockReturnValue(pending.promise);
      await render();
      await click("Check Orbit connection");
      await connectionBoundaryChange(changeType);
      await act(async () =>
        pending.reject({
          data: { code: "FORBIDDEN" },
          message: "NEVER-RENDER stale actor",
        })
      );
      expect(container.textContent).not.toContain(
        "Management HQ access could not be verified."
      );
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(button("Refresh").disabled).toBe(false);
    }
  );

  it.each([
    "actor",
    "revoked",
    "auth-pending",
    "mode",
    "status-error",
    "status-pending",
    "generation",
    "read-off",
    "settings",
    "freshness-settings",
    "sync-settings",
    "configuration-error",
    "live-configured",
    "month",
    "year",
  ])(
    "clears a stored result when the %s authority/mode/settings/status/period boundary changes",
    async changeType => {
      liveFixture();
      await render();
      await click("Check Orbit connection");
      expect(connectionPanel().textContent).toContain(READY_CONNECTION_TEXT);
      await connectionBoundaryChange(changeType);
      expect(container.textContent).not.toContain(READY_CONNECTION_TEXT);
      expect(container.textContent).not.toContain("NEVER-RENDER");
    }
  );

  it("clears stored health evidence on Refresh and on a sample state mutation", async () => {
    await render();
    await click("Check Orbit connection");
    await click("Refresh");
    expect(connectionPanel().textContent).not.toContain(READY_CONNECTION_TEXT);
    await click("Check Orbit connection");
    await click("Replay value amendment");
    expect(connectionPanel().textContent).not.toContain(READY_CONNECTION_TEXT);
    expect(sampleMutations()).toHaveLength(1);
  });

  it.each([
    { data: { code: "FORBIDDEN" }, message: "NEVER-RENDER revoked actor" },
    { data: { code: "UNAUTHORIZED" }, message: "NEVER-RENDER expired session" },
    { code: "UNAUTHENTICATED", message: "NEVER-RENDER expired cookie" },
    {
      data: { code: "PRECONDITION_FAILED" },
      message: "Management HQ access could not be verified.",
    },
    {
      data: { code: "PRECONDITION_FAILED" },
      message:
        "Management HQ data or access could not be verified. Values are unavailable, not zero. No partial totals have been returned.",
    },
    {
      data: { code: "PRECONDITION_FAILED" },
      message: "NEVER-RENDER arbitrary provider/SQL message",
    },
    {
      data: { code: "INTERNAL_SERVER_ERROR" },
      message: "Management HQ access could not be verified.",
    },
  ])(
    "revokes cached report/export permission on a current access-gate rejection until a fresh successful Refresh %j",
    async error => {
      liveFixture();
      const csv = deferred<any>();
      const check = deferred<any>();
      mock.csv.mockReturnValue(csv.promise);
      mock.connectionMutateAsync.mockReturnValue(check.promise);
      await render();
      await click("Check Orbit connection");
      // The CSV starts in this check's epoch, so discarding it proves revoked
      // report permission, rather than just check-start epoch invalidation.
      await click("Export all filtered records");
      await act(async () => check.reject(error));
      expect(container.textContent).toContain(
        "Management HQ access could not be verified."
      );
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(currentReport()).toBeNull();
      expect(container.textContent).not.toContain("OFFLINE-LIVE-FIXTURE");
      expect(
        container.querySelector('[aria-label="Live reporting connection"]')
      ).toBeNull();
      expect(connectionPanel().textContent).not.toContain(
        "Portal could not complete"
      );
      expect(button("Check Orbit connection").disabled).toBe(true);
      await act(async () =>
        csv.resolve({
          csv: "Must not download",
          filename: "management-hq-LIVE-2026.csv",
        })
      );
      expect(downloads).toHaveLength(0);
      expect(createUrl).not.toHaveBeenCalled();
      await render();
      expect(currentReport()).toBeNull();
      expect(button("Check Orbit connection").disabled).toBe(true);
      const fresh = deferred<any>();
      mock.refetch.mockReturnValue(fresh.promise);
      await click("Refresh");
      expect(currentReport()).toBeNull();
      await act(async () =>
        fresh.resolve({ data: mock.data["managementHq.status"], error: null })
      );
      expect(currentReport()).toBeTruthy();
      expect(button("Check Orbit connection").disabled).toBe(false);
      expect(sampleMutations()).toHaveLength(0);
    }
  );

  it.each(["FORBIDDEN", "UNAUTHORIZED"])(
    "a %s status denial keeps health checks and existing sample mutations locked until Refresh",
    async code => {
      await render();
      mock.errors["managementHq.status"] = {
        data: { code },
        message: "NEVER-RENDER raw",
      };
      await render();
      expect(currentReport()).toBeNull();
      expect(button("Check Orbit connection").disabled).toBe(true);
      expect(
        container.querySelector('[aria-label="Sample scenarios"]')
      ).toBeNull();
      mock.errors["managementHq.status"] = null;
      await render();
      expect(currentReport()).toBeNull();
      expect(button("Check Orbit connection").disabled).toBe(true);
      expect(button("Replay value amendment").disabled).toBe(true);
      await click("Check Orbit connection");
      await click("Replay value amendment");
      expect(mock.mutations).toHaveLength(0);
      await click("Refresh");
      expect(currentReport()).toBeTruthy();
      expect(button("Check Orbit connection").disabled).toBe(false);
      expect(button("Replay value amendment").disabled).toBe(false);
    }
  );

  it("a failed Refresh does not clear a connection access revocation", async () => {
    await render();
    mock.connectionMutateAsync.mockRejectedValue({
      data: { code: "FORBIDDEN" },
    });
    await click("Check Orbit connection");
    mock.refetch.mockResolvedValue({
      data: undefined,
      error: { data: { code: "UNAUTHORIZED" } },
    });
    await click("Refresh");
    expect(currentReport()).toBeNull();
    expect(button("Check Orbit connection").disabled).toBe(true);
    expect(button("Replay value amendment").disabled).toBe(true);
    expect(sampleMutations()).toHaveLength(0);
  });

  it.each(["resolve", "reject"])(
    "actor A's late %s cannot reset actor B's hook or unlock B's independent in-flight operation",
    async settlement => {
      const actorA = deferred<any>();
      const actorB = deferred<any>();
      mock.connectionMutateAsync
        .mockImplementationOnce(() => actorA.promise)
        .mockImplementationOnce(() => actorB.promise);
      await render();
      await click("Check Orbit connection");
      mock.user = { ...mock.user, id: 48 };
      await render();
      await click("Check Orbit connection");
      const resetsBefore = mock.mutationResets.filter(
        reset => reset.actorId === 48
      ).length;
      expect(connectionChecks().map(call => call.actorId)).toEqual([47, 48]);
      await act(async () => {
        if (settlement === "resolve") actorA.resolve(connectionPayload());
        else
          actorA.reject({
            data: { code: "FORBIDDEN" },
            message: "NEVER-RENDER old actor",
          });
      });
      expect(
        mock.mutationResets.filter(reset => reset.actorId === 48)
      ).toHaveLength(resetsBefore);
      expect(connectionPanel().textContent).not.toContain(
        READY_CONNECTION_TEXT
      );
      expect(container.textContent).not.toContain(
        "Management HQ access could not be verified."
      );
      expect(button("Checking…").disabled).toBe(true);
      expect(button("Refresh").disabled).toBe(true);
      expect(button("Replay value amendment").disabled).toBe(true);
      await click("Checking…");
      await click("Refresh");
      await click("Replay value amendment");
      expect(connectionChecks()).toHaveLength(2);
      expect(mock.refetch).not.toHaveBeenCalled();
      expect(sampleMutations()).toHaveLength(0);
      await act(async () =>
        actorB.resolve(connectionPayload({ outcome: "missing_key" }))
      );
      expect(connectionPanel().textContent).toContain(
        "Orbit connection is not configured on the server."
      );
      expect(button("Check Orbit connection").disabled).toBe(false);
      expect(button("Refresh").disabled).toBe(false);
      expect(currentReport()?.getAttribute("data-actor")).toBe("48");
    }
  );
});

function firstImportFixture(patch: Record<string, any> = {}) {
  return liveFixture({
    readEnabled: false,
    hasPublished: false,
    health: "no_data",
    progress: null,
    generationId: null,
    stateVersion: null,
    nextDueAt: null,
    ...patch,
  });
}
function importPayload(patch: Record<string, unknown> = {}) {
  return {
    status: "progress",
    message: "NEVER-RENDER secret message",
    nextDueAt: null,
    hasPublished: false,
    progress: { pages: 1, recordsRead: 25 },
    errorCode: null,
    ...patch,
  };
}
function validationPayload(patch: Record<string, unknown> = {}) {
  return {
    status: "checks_ready",
    message: "NEVER-RENDER message",
    generationId: 12,
    checkedAt: "2026-11-24T12:01:00.000Z",
    sourcePublishedAt: "2026-11-24T12:00:00.000Z",
    isStale: false,
    manualChecksPending: true,
    limitations: ["NEVER-RENDER private URL"],
    years: [
      {
        year: 2026,
        activeBookings: 4,
        grossSales: "900719925474099312345678.1234",
        grossSalesMissing: 2,
        grossProfit: null,
        grossProfitMissing: 4,
        cancelledBookings: 2,
        pendingBookings: 1,
        undatedBookings: 3,
        unattributedBookings: 4,
      },
    ],
    ...patch,
  };
}
function firstPanel() {
  return container.querySelector(
    '[aria-label="First Orbit import and checks"]'
  );
}
function initialCalls(kind: "importInitialBatch" | "validateInitialImport") {
  return mock.mutationCalls.filter(
    call => call.path === `managementHq.${kind}`
  );
}
function assertNoDashboardActivation() {
  expect(currentReport()).toBeNull();
  expect(mock.hooks.some(hook => hook.path === "managementHq.report")).toBe(
    false
  );
  expect(mock.csv).not.toHaveBeenCalled();
  expect(sampleMutations()).toHaveLength(0);
  expect(mock.data["managementHq.status"].sampleEnabled).toBe(false);
  expect(mock.data["managementHq.status"].live.readEnabled).toBe(false);
}

describe("Manual first Orbit import and validation on actual DOM", () => {
  it.each([
    ["HQ_ORBIT_REPORTING_BASE_URL"],
    ["HQ_ORBIT_REPORTING_API_KEY"],
    ["HQ_PORTAL_SYNC_TOKEN"],
    [
      "HQ_ORBIT_REPORTING_BASE_URL",
      "HQ_ORBIT_REPORTING_API_KEY",
      "HQ_PORTAL_SYNC_TOKEN",
    ],
  ])(
    "shows only exact missing setting names in safe setup guidance %j",
    (...missingSettings) => {
      return (async () => {
        firstImportFixture({
          configured: false,
          configurationCode: "CONFIG_INCOMPLETE",
          missingSettings,
        });
        await render();
        const connection = container.querySelector(
          '[aria-label="Live reporting connection"]'
        );
        expect(connection?.textContent).toContain(
          "Portal cannot see a value for:"
        );
        for (const name of missingSettings)
          expect(connection?.textContent).toContain(name);
        expect(connection?.textContent).toContain(
          "Do not share the values here."
        );
        expect(firstPanel()?.querySelector("button")).toBeNull();
        expect(mock.mutationCalls).toHaveLength(0);
        assertNoDashboardActivation();
      })();
    }
  );
  it.each([
    { missingSettings: undefined },
    { missingSettings: null },
    { missingSettings: "private-secret" },
    { missingSettings: ["private-secret", "https://private.test?key=secret"] },
    {
      missingSettings: [
        "HQ_PORTAL_SYNC_TOKEN",
        "private-secret",
        "HQ_PORTAL_SYNC_TOKEN",
      ],
    },
  ])(
    "missing-setting diagnostic never renders arbitrary values or duplicate names %j",
    async ({ missingSettings }) => {
      firstImportFixture({
        configured: false,
        configurationCode: "CONFIG_INCOMPLETE",
        missingSettings,
      });
      await render();
      expect(container.textContent).not.toMatch(/private-secret|private\.test/);
      const connection = container.querySelector(
        '[aria-label="Live reporting connection"]'
      );
      expect(
        (connection?.textContent?.match(/HQ_PORTAL_SYNC_TOKEN/g) ?? []).length
      ).toBe(
        Array.isArray(missingSettings) &&
          missingSettings.includes("HQ_PORTAL_SYNC_TOKEN")
          ? 1
          : 0
      );
      expect(mock.mutationCalls).toHaveLength(0);
      assertNoDashboardActivation();
    }
  );
  it.each([
    { configured: false, configurationCode: "CONFIG_INCOMPLETE" },
    { configurationCode: "CONFIG_INCOMPLETE" },
    { lastErrorCode: "CONFIG_INCOMPLETE" },
    { syncEnabled: false },
    { readEnabled: true },
  ])(
    "shows setup guidance without actions unless approved live sync-only setup is present %j",
    async patch => {
      firstImportFixture(patch);
      await render();
      expect(firstPanel()?.textContent).toContain(
        "Awaiting approved server setup"
      );
      expect(firstPanel()?.querySelector("button")).toBeNull();
      expect(container.querySelector("input, textarea, form")).toBeNull();
      expect(initialCalls("importInitialBatch")).toHaveLength(0);
      expect(initialCalls("validateInitialImport")).toHaveLength(0);
    }
  );

  it("disabled production shows plain setup guidance without assuming Railway approval", async () => {
    mock.data["managementHq.status"] = {
      reportMode: "disabled",
      sampleEnabled: false,
      hasSample: false,
      liveConfigured: false,
      stateVersion: null,
    };
    await render();
    expect(firstPanel()?.textContent).toContain(
      "Awaiting approved server setup"
    );
    expect(firstPanel()?.querySelector("button")).toBeNull();
    expect(mock.mutationCalls).toHaveLength(0);
  });

  it("never imports or validates on mount, rerender, focus, Refresh, filter changes, elapsed time or browser storage", async () => {
    firstImportFixture();
    const get = vi.spyOn(Storage.prototype, "getItem");
    const set = vi.spyOn(Storage.prototype, "setItem");
    const remove = vi.spyOn(Storage.prototype, "removeItem");
    await render();
    await render();
    await act(async () => window.dispatchEvent(new Event("focus")));
    await click("Refresh");
    await change("Reporting month", "2");
    vi.useFakeTimers();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(900_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(mock.mutationCalls).toHaveLength(0);
    expect(mock.hooks.some(hook => hook.options?.refetchInterval)).toBe(false);
    expect(
      mock.hooks.some(hook =>
        /importInitialBatch|validateInitialImport/.test(hook.path)
      )
    ).toBe(false);
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    assertNoDashboardActivation();
  });

  it("same-tick double click runs exactly one void batch, locks competing controls and refreshes status once", async () => {
    firstImportFixture();
    const pending = deferred<any>();
    mock.importMutateAsync.mockReturnValue(pending.promise);
    await render();
    const start = button("Import Orbit figures");
    await act(async () => {
      start.click();
      start.click();
    });
    expect(initialCalls("importInitialBatch")).toEqual([
      {
        path: "managementHq.importInitialBatch",
        actorId: 47,
        input: undefined,
      },
    ]);
    for (const label of [
      "Importing…",
      "Refresh",
      "Check Orbit connection",
      "Executive Dashboard",
      "Financial Performance",
      "Agent Activity",
    ])
      expect(button(label).disabled).toBe(true);
    for (const label of ["Reporting year", "Reporting month"])
      expect(
        container.querySelector<HTMLSelectElement>(
          `select[aria-label="${label}"]`
        )!.disabled
      ).toBe(true);
    await click("Importing…");
    await click("Refresh");
    await click("Check Orbit connection");
    expect(mock.mutationCalls).toHaveLength(1);
    await act(async () => pending.resolve(importPayload()));
    expect(firstPanel()?.textContent).toContain("One import step completed");
    expect(firstPanel()?.textContent).toContain("1 pages · 25 records read");
    expect(button("Continue first import").disabled).toBe(false);
    expect(mock.refetch.mock.calls).toEqual([
      ["managementHq.status", { cancelRefetch: true }],
    ]);
    expect(initialCalls("validateInitialImport")).toHaveLength(0);
    expect(container.textContent).not.toContain("NEVER-RENDER");
    assertNoDashboardActivation();
  });

  it("continues only once per explicit click and never guesses completion after 25 records", async () => {
    firstImportFixture();
    mock.importMutateAsync.mockResolvedValue(importPayload());
    await render();
    await click("Import Orbit figures");
    await render();
    expect(initialCalls("importInitialBatch")).toHaveLength(1);
    expect(button("Continue first import").disabled).toBe(false);
    await click("Continue first import");
    expect(initialCalls("importInitialBatch")).toHaveLength(2);
    expect(initialCalls("validateInitialImport")).toHaveLength(0);
    expect(firstPanel()?.textContent).not.toContain("First import complete");
    assertNoDashboardActivation();
  });

  it("notdue shows a local wait and elapsed time never auto-continues", async () => {
    firstImportFixture();
    const due = new Date(Date.now() + 60_000).toISOString();
    mock.importMutateAsync.mockResolvedValue(
      importPayload({ status: "notdue", nextDueAt: due, progress: null })
    );
    await render();
    await click("Import Orbit figures");
    expect(firstPanel()?.textContent).toContain(
      `Wait until ${new Date(due).toLocaleString()}, then continue`
    );
    expect(button("Continue first import").disabled).toBe(true);
    await click("Continue first import");
    vi.useFakeTimers();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(initialCalls("importInitialBatch")).toHaveLength(1);
    expect(initialCalls("validateInitialImport")).toHaveLength(0);
    assertNoDashboardActivation();
  });

  it.each(["applied", "already_complete"])(
    "%s disables first import, handles its own published version refresh and checks only on explicit click",
    async status => {
      firstImportFixture();
      mock.importMutateAsync.mockResolvedValue(
        importPayload({ status, hasPublished: true, progress: null })
      );
      mock.refetch.mockImplementation(async () => {
        mock.data["managementHq.status"].stateVersion = 9;
        Object.assign(mock.data["managementHq.status"].live, {
          stateVersion: 9,
          generationId: 12,
          hasPublished: true,
          health: "ready",
          sourcePublishedAt: "2026-11-24T12:00:00Z",
        });
        return { data: mock.data["managementHq.status"], error: null };
      });
      mock.validationMutateAsync.mockResolvedValue(validationPayload());
      await render();
      await click("Import Orbit figures");
      expect(firstPanel()?.textContent).toContain("First import complete");
      expect(firstPanel()?.textContent).not.toContain("Continue first import");
      expect(button("Check imported figures").disabled).toBe(false);
      expect(initialCalls("validateInitialImport")).toHaveLength(0);
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      await click("Check imported figures");
      expect(initialCalls("validateInitialImport")).toEqual([
        {
          path: "managementHq.validateInitialImport",
          actorId: 47,
          input: undefined,
        },
      ]);
      const summary = firstPanel()?.querySelector(
        '[aria-label="Imported figures summary"]'
      );
      expect(summary?.textContent).toContain(
        "£900,719,925,474,099,312,345,678.1234"
      );
      expect(summary?.textContent).toContain(
        "2 missing · known source sum only"
      );
      expect(summary?.textContent).toContain("Missing4 missing");
      expect(firstPanel()?.textContent).toContain(
        "Manual amendment checks and cancellation financial checks remain pending"
      );
      expect(firstPanel()?.textContent).toContain(
        "This is not passed live acceptance"
      );
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      assertNoDashboardActivation();
    }
  );

  it("validation double clicks lock once, remove previous private summary immediately, and never automatically reread", async () => {
    firstImportFixture({ hasPublished: true });
    mock.validationMutateAsync.mockResolvedValue(validationPayload());
    await render();
    await click("Check imported figures");
    expect(
      firstPanel()?.querySelector('[aria-label="Imported figures summary"]')
    ).toBeTruthy();
    const pending = deferred<any>();
    mock.validationMutateAsync.mockReturnValue(pending.promise);
    const check = button("Check imported figures");
    await act(async () => {
      check.click();
      check.click();
    });
    expect(initialCalls("validateInitialImport")).toHaveLength(2);
    expect(
      firstPanel()?.querySelector('[aria-label="Imported figures summary"]')
    ).toBeNull();
    expect(button("Checking imported figures…").disabled).toBe(true);
    expect(button("Refresh").disabled).toBe(true);
    await act(async () =>
      pending.resolve(validationPayload({ isStale: true }))
    );
    expect(firstPanel()?.textContent).toContain("Stale source warning");
    expect(mock.refetch).not.toHaveBeenCalled();
    assertNoDashboardActivation();
  });

  it.each(["disabled", "busy", "needs_attention"])(
    "%s import result has fixed staff text, not source messages",
    async status => {
      firstImportFixture();
      mock.importMutateAsync.mockResolvedValue(importPayload({ status }));
      await render();
      await click("Import Orbit figures");
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(initialCalls("importInitialBatch")).toHaveLength(1);
      expect(initialCalls("validateInitialImport")).toHaveLength(0);
      assertNoDashboardActivation();
    }
  );

  it.each([
    null,
    undefined,
    {},
    { status: "__proto__" },
    importPayload({ progress: { pages: "NEVER-RENDER", recordsRead: -1 } }),
    importPayload({ status: "applied", hasPublished: false }),
    importPayload({ nextDueAt: "NEVER-RENDER" }),
  ])(
    "malformed import DTO never invents completion or displays raw fields %j",
    async payload => {
      firstImportFixture();
      mock.importMutateAsync.mockResolvedValue(payload);
      await render();
      await click("Import Orbit figures");
      expect(firstPanel()?.textContent).toContain(
        "first import needs attention"
      );
      expect(firstPanel()?.textContent).not.toContain("First import complete");
      expect(container.textContent).not.toContain("NEVER-RENDER");
      assertNoDashboardActivation();
    }
  );

  it.each([
    null,
    undefined,
    {},
    validationPayload({ checkedAt: "NEVER-RENDER" }),
    validationPayload({ manualChecksPending: false }),
    validationPayload({ years: "NEVER-RENDER" }),
    validationPayload({
      years: [{ ...validationPayload().years[0], activeBookings: -1 }],
    }),
    validationPayload({
      years: [{ ...validationPayload().years[0], grossSales: "NEVER-RENDER" }],
    }),
    validationPayload({ isStale: "NEVER-RENDER" }),
  ])(
    "malformed validation DTO safely withholds the entire summary %j",
    async payload => {
      firstImportFixture({ hasPublished: true });
      mock.validationMutateAsync.mockResolvedValue(payload);
      await render();
      await click("Check imported figures");
      expect(firstPanel()?.textContent).toContain(
        "could not be checked safely"
      );
      expect(
        firstPanel()?.querySelector('[aria-label="Imported yearly figures"]')
      ).toBeNull();
      expect(container.textContent).not.toContain("NEVER-RENDER");
      assertNoDashboardActivation();
    }
  );

  it.each(["awaiting_import", "needs_attention"])(
    "%s validation never displays partial money rows",
    async status => {
      firstImportFixture({ hasPublished: true });
      mock.validationMutateAsync.mockResolvedValue(
        validationPayload({ status })
      );
      await render();
      await click("Check imported figures");
      expect(
        firstPanel()?.querySelector('[aria-label="Imported yearly figures"]')
      ).toBeNull();
      expect(firstPanel()?.textContent).not.toContain("900,719");
      assertNoDashboardActivation();
    }
  );
});

describe("First import and checks dedicated lifecycle DOM regressions", () => {
  it.each(["import", "check"] as const)(
    "%s stays unavailable until both fresh authority and status observers succeed",
    async kind => {
      firstImportFixture({ hasPublished: kind === "check" });
      const pending = deferred();
      mock.queryWait["managementHq.status"] = pending.promise;
      await render();
      expect(firstPanel()).toBeNull();
      expect(mock.mutationCalls).toHaveLength(0);
      await act(async () => pending.resolve());
      expect(
        button(
          kind === "import" ? "Import Orbit figures" : "Check imported figures"
        ).disabled
      ).toBe(false);
    }
  );

  it.each(["import", "check"] as const)(
    "%s cannot start with denied cached current authority",
    async kind => {
      firstImportFixture({ hasPublished: kind === "check" });
      mock.data["auth.me"] = { ...mock.user, role: "admin" };
      await render();
      expect(firstPanel()).toBeNull();
      expect(mock.mutationCalls).toHaveLength(0);
    }
  );

  for (const kind of ["import", "check"] as const) {
    it.each([
      "actor",
      "revoked",
      "auth-pending",
      "unmount",
      "route",
      "month",
      "year",
      "mode",
      "status-error",
      "status-pending",
      "generation",
      "settings",
      "freshness-settings",
      "sync-settings",
      "configuration-error",
      "live-configured",
      "source",
    ])(
      `late ${kind} result is withheld after %s and cannot automatically refresh or check`,
      async changeType => {
        firstImportFixture({ hasPublished: kind === "check" });
        const pending = deferred<any>();
        (kind === "import"
          ? mock.importMutateAsync
          : mock.validationMutateAsync
        ).mockReturnValue(pending.promise);
        await render();
        await click(
          kind === "import" ? "Import Orbit figures" : "Check imported figures"
        );
        if (changeType === "source") {
          mock.data["managementHq.status"].live.sourcePublishedAt =
            "2026-11-24T12:02:00Z";
          await render();
        } else await connectionBoundaryChange(changeType);
        await act(async () =>
          pending.resolve(
            kind === "import" ? importPayload() : validationPayload()
          )
        );
        expect(container.textContent).not.toContain(
          "One import step completed"
        );
        expect(container.textContent).not.toContain(
          "Imported yearly figures are ready"
        );
        expect(container.textContent).not.toContain("NEVER-RENDER");
        expect(mock.refetch).not.toHaveBeenCalled();
        expect(initialCalls("importInitialBatch")).toHaveLength(
          kind === "import" ? 1 : 0
        );
        expect(initialCalls("validateInitialImport")).toHaveLength(
          kind === "check" ? 1 : 0
        );
        if (
          !["revoked", "auth-pending", "unmount", "status-pending"].includes(
            changeType
          )
        )
          expect(button("Refresh").disabled).toBe(false);
      }
    );

    it.each(["route", "mode", "month", "settings"])(
      `late ${kind} access rejection after %s does not revoke a different boundary`,
      async changeType => {
        firstImportFixture({ hasPublished: kind === "check" });
        const pending = deferred<any>();
        (kind === "import"
          ? mock.importMutateAsync
          : mock.validationMutateAsync
        ).mockReturnValue(pending.promise);
        await render();
        await click(
          kind === "import" ? "Import Orbit figures" : "Check imported figures"
        );
        await connectionBoundaryChange(changeType);
        await act(async () =>
          pending.reject({
            data: { code: "FORBIDDEN" },
            message: "NEVER-RENDER",
          })
        );
        expect(container.textContent).not.toContain(
          "Management HQ access could not be verified."
        );
        expect(button("Refresh").disabled).toBe(false);
        expect(mock.refetch).not.toHaveBeenCalled();
      }
    );

    it.each([
      "FORBIDDEN",
      "UNAUTHORIZED",
      "UNAUTHENTICATED",
      "PRECONDITION_FAILED",
    ])(
      `current ${kind} %s rejection suppresses all HQ actions until fresh successful Refresh`,
      async code => {
        firstImportFixture({ hasPublished: kind === "check" });
        (kind === "import"
          ? mock.importMutateAsync
          : mock.validationMutateAsync
        ).mockRejectedValue({ data: { code }, message: "NEVER-RENDER" });
        await render();
        await click(
          kind === "import" ? "Import Orbit figures" : "Check imported figures"
        );
        expect(firstPanel()).toBeNull();
        expect(container.textContent).toContain(
          "Management HQ access could not be verified."
        );
        expect(
          container.querySelector('[aria-label="Live reporting connection"]')
        ).toBeNull();
        expect(button("Check Orbit connection").disabled).toBe(true);
        expect(container.textContent).not.toContain("NEVER-RENDER");
        mock.refetch.mockResolvedValueOnce({
          data: undefined,
          error: { data: { code: "FORBIDDEN" } },
        });
        await click("Refresh");
        expect(firstPanel()).toBeNull();
        await click("Refresh");
        expect(firstPanel()).toBeTruthy();
        expect(button("Check Orbit connection").disabled).toBe(false);
        assertNoDashboardActivation();
      }
    );

    it.each(["resolve", "reject"])(
      `actor A's late ${kind} %s never resets or unlocks B's pending action`,
      async settlement => {
        firstImportFixture({ hasPublished: kind === "check" });
        const actorA = deferred<any>();
        const actorB = deferred<any>();
        (kind === "import"
          ? mock.importMutateAsync
          : mock.validationMutateAsync
        )
          .mockImplementationOnce(() => actorA.promise)
          .mockImplementationOnce(() => actorB.promise);
        await render();
        await click(
          kind === "import" ? "Import Orbit figures" : "Check imported figures"
        );
        mock.user = { ...mock.user, id: 48 };
        await render();
        await click(
          kind === "import" ? "Import Orbit figures" : "Check imported figures"
        );
        const before = mock.mutationResets.filter(
          reset => reset.actorId === 48
        ).length;
        await act(async () =>
          settlement === "resolve"
            ? actorA.resolve(
                kind === "import" ? importPayload() : validationPayload()
              )
            : actorA.reject({
                data: { code: "FORBIDDEN" },
                message: "NEVER-RENDER",
              })
        );
        expect(
          mock.mutationResets.filter(reset => reset.actorId === 48)
        ).toHaveLength(before);
        expect(button("Refresh").disabled).toBe(true);
        expect(
          button(
            kind === "import" ? "Importing…" : "Checking imported figures…"
          ).disabled
        ).toBe(true);
        expect(container.textContent).not.toContain(
          "Management HQ access could not be verified."
        );
        expect(mock.refetch).not.toHaveBeenCalled();
        await act(async () =>
          actorB.resolve(
            kind === "import" ? importPayload() : validationPayload()
          )
        );
        expect(button("Refresh").disabled).toBe(false);
        expect(
          initialCalls(
            kind === "import" ? "importInitialBatch" : "validateInitialImport"
          ).map(call => call.actorId)
        ).toEqual([47, 48]);
      }
    );
  }

  it.each([
    "actor",
    "revoked",
    "auth-pending",
    "mode",
    "status-error",
    "status-pending",
    "generation",
    "settings",
    "freshness-settings",
    "sync-settings",
    "configuration-error",
    "live-configured",
    "month",
    "year",
    "source",
    "refresh",
    "health-check",
    "view",
  ])(
    "stored validation summary is invalidated on %s rather than becoming read/export authority",
    async changeType => {
      firstImportFixture({ hasPublished: true });
      mock.validationMutateAsync.mockResolvedValue(validationPayload());
      await render();
      await click("Check imported figures");
      expect(
        firstPanel()?.querySelector('[aria-label="Imported yearly figures"]')
      ).toBeTruthy();
      if (changeType === "source") {
        mock.data["managementHq.status"].live.sourceObservationAt =
          "2026-11-24T12:02:00Z";
        await render();
      } else if (changeType === "refresh") await click("Refresh");
      else if (changeType === "health-check")
        await click("Check Orbit connection");
      else if (changeType === "view") await click("Financial Performance");
      else await connectionBoundaryChange(changeType);
      expect(
        firstPanel()?.querySelector('[aria-label="Imported yearly figures"]') ??
          null
      ).toBeNull();
      expect(container.textContent).not.toContain("900,719");
      expect(mock.csv).not.toHaveBeenCalled();
    }
  );

  it.each(["import", "check"] as const)(
    "settings invalidation clears %s UI busy before settlement, and old flight cannot unlock the next action",
    async kind => {
      firstImportFixture({ hasPublished: kind === "check" });
      const old = deferred<any>();
      const next = deferred<any>();
      (kind === "import"
        ? mock.importMutateAsync
        : mock.validationMutateAsync
      ).mockReturnValue(old.promise);
      await render();
      await click(
        kind === "import" ? "Import Orbit figures" : "Check imported figures"
      );
      await connectionBoundaryChange("settings");
      expect(button("Refresh").disabled).toBe(false);
      mock.connectionMutateAsync.mockReturnValue(next.promise);
      await click("Check Orbit connection");
      expect(button("Refresh").disabled).toBe(true);
      await act(async () =>
        old.resolve(kind === "import" ? importPayload() : validationPayload())
      );
      expect(button("Refresh").disabled).toBe(true);
      expect(button("Checking…").disabled).toBe(true);
      expect(mock.refetch).not.toHaveBeenCalled();
      await act(async () => next.resolve(connectionPayload()));
      expect(button("Refresh").disabled).toBe(false);
    }
  );

  it("a failed status refresh after an import exposes no guessed totals and no second batch", async () => {
    firstImportFixture();
    mock.importMutateAsync.mockResolvedValue(importPayload());
    mock.refetch.mockResolvedValue({
      data: undefined,
      error: {
        data: { code: "INTERNAL_SERVER_ERROR" },
        message: "NEVER-RENDER",
      },
    });
    await render();
    await click("Import Orbit figures");
    expect(firstPanel()?.textContent).toContain("first import needs attention");
    expect(initialCalls("importInitialBatch")).toHaveLength(1);
    expect(initialCalls("validateInitialImport")).toHaveLength(0);
    expect(mock.refetch).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("NEVER-RENDER");
    assertNoDashboardActivation();
  });
});

describe("First import final manual-only boundary checks", () => {
  it("a wait can be continued after its due time only by another manual click", async () => {
    firstImportFixture();
    const start = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    const due = new Date(start + 60_000).toISOString();
    mock.importMutateAsync
      .mockResolvedValueOnce(
        importPayload({ status: "notdue", nextDueAt: due, progress: null })
      )
      .mockResolvedValueOnce(
        importPayload({ progress: { pages: 2, recordsRead: 50 } })
      );
    await render();
    await click("Import Orbit figures");
    expect(button("Continue first import").disabled).toBe(true);
    now.mockReturnValue(start + 60_001);
    await render();
    expect(initialCalls("importInitialBatch")).toHaveLength(1);
    expect(button("Continue first import").disabled).toBe(false);
    await click("Continue first import");
    expect(initialCalls("importInitialBatch")).toHaveLength(2);
    expect(firstPanel()?.textContent).toContain("2 pages · 50 records read");
    assertNoDashboardActivation();
  });

  it("a stored validation summary disappears when the route changes and renders again", async () => {
    firstImportFixture({ hasPublished: true });
    mock.validationMutateAsync.mockResolvedValue(validationPayload());
    await render();
    await click("Check imported figures");
    expect(
      firstPanel()?.querySelector('[aria-label="Imported yearly figures"]')
    ).toBeTruthy();
    await act(async () => window.history.replaceState({}, "", "/super-admin"));
    await render();
    expect(
      firstPanel()?.querySelector('[aria-label="Imported yearly figures"]') ??
        null
    ).toBeNull();
    expect(container.textContent).not.toContain("900,719");
    expect(mock.csv).not.toHaveBeenCalled();
  });

  it("own status fetch may temporarily become pending and publish a new version without losing fixed completed-import copy", async () => {
    firstImportFixture();
    mock.importMutateAsync.mockResolvedValue(
      importPayload({ status: "applied", hasPublished: true, progress: null })
    );
    const statusRead = deferred<any>();
    mock.refetch.mockReturnValue(statusRead.promise);
    await render();
    await click("Import Orbit figures");
    mock.fetching["managementHq.status"] = true;
    await render();
    expect(firstPanel()).toBeNull();
    expect(button("Refresh").disabled).toBe(true);
    mock.fetching["managementHq.status"] = false;
    Object.assign(mock.data["managementHq.status"], { stateVersion: 9 });
    Object.assign(mock.data["managementHq.status"].live, {
      hasPublished: true,
      stateVersion: 9,
      generationId: 12,
    });
    await render();
    await act(async () =>
      statusRead.resolve({
        data: mock.data["managementHq.status"],
        error: null,
      })
    );
    expect(firstPanel()?.textContent).toContain("First import complete");
    expect(button("Check imported figures").disabled).toBe(false);
    expect(mock.refetch).toHaveBeenCalledTimes(1);
    expect(initialCalls("validateInitialImport")).toHaveLength(0);
    assertNoDashboardActivation();
  });

  it("a settings change during the owned post-import status fetch clears busy and suppresses late completion", async () => {
    firstImportFixture();
    mock.importMutateAsync.mockResolvedValue(importPayload());
    const statusRead = deferred<any>();
    mock.refetch.mockReturnValue(statusRead.promise);
    await render();
    await click("Import Orbit figures");
    await connectionBoundaryChange("sync-settings");
    expect(button("Refresh").disabled).toBe(false);
    expect(firstPanel()?.textContent).toContain(
      "Awaiting approved server setup"
    );
    await act(async () =>
      statusRead.resolve({
        data: mock.data["managementHq.status"],
        error: null,
      })
    );
    expect(firstPanel()?.textContent).not.toContain(
      "One import step completed"
    );
    expect(initialCalls("importInitialBatch")).toHaveLength(1);
    expect(initialCalls("validateInitialImport")).toHaveLength(0);
    expect(button("Refresh").disabled).toBe(false);
  });
});

describe("Owned post-import status refresh access failures", () => {
  it.each(["FORBIDDEN", "PRECONDITION_FAILED"])(
    "fresh %s status rejection suppresses first-import/check panel until successful Refresh",
    async code => {
      firstImportFixture();
      mock.importMutateAsync.mockResolvedValue(importPayload());
      mock.refetch.mockResolvedValueOnce({
        data: undefined,
        error: { data: { code }, message: "NEVER-RENDER" },
      });
      await render();
      await click("Import Orbit figures");
      expect(firstPanel()).toBeNull();
      expect(button("Check Orbit connection").disabled).toBe(true);
      expect(container.textContent).toContain(
        "Management HQ access could not be verified."
      );
      expect(container.textContent).not.toContain("NEVER-RENDER");
      await click("Refresh");
      expect(firstPanel()).toBeTruthy();
      assertNoDashboardActivation();
    }
  );
});

describe("Manual import cooldown expiry without an external redraw", () => {
  it("re-enables at the due time, updates the wait copy and starts nothing until another explicit click", async () => {
    firstImportFixture();
    await render();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-25T12:42:00.000Z"));
      const due = new Date(Date.now() + 60_000).toISOString();
      mock.importMutateAsync
        .mockResolvedValueOnce(
          importPayload({ status: "notdue", nextDueAt: due })
        )
        .mockResolvedValueOnce(
          importPayload({ progress: { pages: 43, recordsRead: 4300 } })
        );
      await click("Import Orbit figures");
      expect(button("Continue first import").disabled).toBe(true);
      const reads = mock.refetch.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(59_999));
      expect(button("Continue first import").disabled).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(button("Continue first import").disabled).toBe(false);
      expect(firstPanel()?.textContent).toContain("Waiting time has ended");
      expect(mock.refetch).toHaveBeenCalledTimes(reads);
      expect(initialCalls("importInitialBatch")).toHaveLength(1);
      expect(initialCalls("validateInitialImport")).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
      await click("Continue first import");
      expect(initialCalls("importInitialBatch")).toHaveLength(2);
      expect(firstPanel()?.textContent).toContain(
        "43 pages · 4300 records read"
      );
      assertNoDashboardActivation();
    } finally {
      vi.useRealTimers();
    }
  });

  it("manual Refresh cancels the old wait and a replaced deadline is not enabled by its old timer", async () => {
    firstImportFixture();
    await render();
    vi.useFakeTimers();
    try {
      const start = Date.now();
      mock.importMutateAsync
        .mockResolvedValueOnce(
          importPayload({
            status: "notdue",
            nextDueAt: new Date(start + 60_000).toISOString(),
          })
        )
        .mockResolvedValueOnce(
          importPayload({
            status: "notdue",
            nextDueAt: new Date(start + 180_000).toISOString(),
          })
        );
      await click("Import Orbit figures");
      expect(vi.getTimerCount()).toBe(1);
      await click("Refresh");
      expect(vi.getTimerCount()).toBe(0);
      expect(initialCalls("importInitialBatch")).toHaveLength(1);
      await click("Import Orbit figures");
      const reads = mock.refetch.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(button("Continue first import").disabled).toBe(true);
      expect(vi.getTimerCount()).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(120_000));
      expect(button("Continue first import").disabled).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(mock.refetch).toHaveBeenCalledTimes(reads);
      expect(initialCalls("importInitialBatch")).toHaveLength(2);
      expect(initialCalls("validateInitialImport")).toHaveLength(0);
      assertNoDashboardActivation();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clamps a long display timeout without treating its early wake as due", async () => {
    firstImportFixture();
    await render();
    vi.useFakeTimers();
    try {
      const limit = 2147483647;
      const due = new Date(Date.now() + limit + 60_000).toISOString();
      mock.importMutateAsync.mockResolvedValue(
        importPayload({ status: "notdue", nextDueAt: due })
      );
      await click("Import Orbit figures");
      const reads = mock.refetch.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(limit));
      expect(button("Continue first import").disabled).toBe(true);
      expect(vi.getTimerCount()).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(button("Continue first import").disabled).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(mock.refetch).toHaveBeenCalledTimes(reads);
      expect(initialCalls("importInitialBatch")).toHaveLength(1);
      assertNoDashboardActivation();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rearms after a backward clock change and keeps the button disabled until the actual due time", async () => {
    firstImportFixture();
    await render();
    vi.useFakeTimers();
    try {
      const start = Date.now();
      const due = new Date(start + 60_000).toISOString();
      mock.importMutateAsync.mockResolvedValue(
        importPayload({ status: "notdue", nextDueAt: due })
      );
      await click("Import Orbit figures");
      const reads = mock.refetch.mock.calls.length;
      vi.setSystemTime(start - 30_000);
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(button("Continue first import").disabled).toBe(true);
      expect(vi.getTimerCount()).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(button("Continue first import").disabled).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(mock.refetch).toHaveBeenCalledTimes(reads);
      expect(initialCalls("importInitialBatch")).toHaveLength(1);
      assertNoDashboardActivation();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["actor", "settings", "unmount"])(
    "cancels a settled cooldown on %s invalidation without fetching or importing",
    async changeType => {
      firstImportFixture();
      await render();
      vi.useFakeTimers();
      try {
        const due = new Date(Date.now() + 60_000).toISOString();
        mock.importMutateAsync.mockResolvedValue(
          importPayload({ status: "notdue", nextDueAt: due })
        );
        await click("Import Orbit figures");
        expect(vi.getTimerCount()).toBe(1);
        if (changeType === "actor") mock.user = { ...mock.user, id: 48 };
        if (changeType === "settings")
          mock.data["managementHq.status"].live.syncEnabled = false;
        await act(async () => {
          if (changeType === "unmount") root.unmount();
          else root.render(React.createElement(ManagementHq));
        });
        expect(vi.getTimerCount()).toBe(0);
        const reads = mock.refetch.mock.calls.length;
        await act(async () => vi.advanceTimersByTimeAsync(120_000));
        expect(mock.refetch).toHaveBeenCalledTimes(reads);
        expect(initialCalls("importInitialBatch")).toHaveLength(1);
        expect(initialCalls("validateInitialImport")).toHaveLength(0);
        expect(mock.csv).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("a cancelled cooldown cannot unlock a newer pending connection action", async () => {
    firstImportFixture();
    await render();
    const pending = deferred<any>();
    vi.useFakeTimers();
    try {
      const due = new Date(Date.now() + 60_000).toISOString();
      mock.importMutateAsync.mockResolvedValue(
        importPayload({ status: "notdue", nextDueAt: due })
      );
      await click("Import Orbit figures");
      mock.connectionMutateAsync.mockReturnValue(pending.promise);
      await click("Check Orbit connection");
      expect(vi.getTimerCount()).toBe(0);
      const reads = mock.refetch.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(120_000));
      expect(button("Checking…").disabled).toBe(true);
      expect(button("Refresh").disabled).toBe(true);
      expect(mock.refetch).toHaveBeenCalledTimes(reads);
      expect(initialCalls("importInitialBatch")).toHaveLength(1);
      expect(mock.connectionMutateAsync).toHaveBeenCalledTimes(1);
      assertNoDashboardActivation();
    } finally {
      await act(async () => pending.resolve(mock.connectionResult));
      vi.useRealTimers();
    }
  });
});

describe("Observational import progress is not validated reporting", () => {
  it("labels retained 4000-record progress without claiming a current worker or starting anything", async () => {
    firstImportFixture({
      payloadIntegrity: "unchecked",
      health: "progress",
      stateVersion: 40,
      stageStatus: "progress",
      progress: {
        kind: "backfill",
        phase: "bookings",
        pages: 40,
        recordsRead: 4000,
      },
    });
    await render();
    expect(container.textContent).toContain("Saved import progress only.");
    expect(container.textContent).toContain(
      "This does not confirm an import is running now"
    );
    expect(container.textContent).toContain("4000 records");
    expect(mock.mutationCalls).toHaveLength(0);
    assertNoDashboardActivation();
  });
  it("a saved unchecked publication is offered for checks, not shown as a last-good report", async () => {
    firstImportFixture({
      payloadIntegrity: "unchecked",
      health: "progress",
      hasPublished: true,
    });
    await render();
    expect(container.textContent).toContain("A saved publication was found.");
    expect(container.textContent).toContain(
      "Imported totals checks must still validate it"
    );
    expect(container.textContent).not.toContain(
      "Showing only the last-good complete publication"
    );
    expect(button("Check imported figures").disabled).toBe(false);
    expect(mock.mutationCalls).toHaveLength(0);
    assertNoDashboardActivation();
  });
  it("keeps validated read-enabled monitoring copy unchanged", async () => {
    liveFixture({
      payloadIntegrity: "validated",
      health: "ready",
      hasPublished: true,
    });
    await render();
    expect(container.textContent).not.toContain("Saved import progress only.");
    expect(container.textContent).toContain(
      "Showing only the last-good complete publication"
    );
  });
});

function finishRunPanel() {
  return container.querySelector('[aria-label="Finish first Orbit import"]');
}
function finishCalls() {
  return mock.mutationCalls.filter(
    call => call.path === "managementHq.finishInitialImportBatch"
  );
}
function savedRunProgress(pages: number, recordsRead = pages * 100) {
  return { kind: "backfill", phase: "bookings", pages, recordsRead };
}
async function redrawRunPage() {
  await act(async () => {
    root.render(React.createElement(ManagementHq));
  });
  await act(async () => {
    await Promise.resolve();
  });
}
function assertRunOnly() {
  expect(initialCalls("importInitialBatch")).toHaveLength(0);
  expect(initialCalls("validateInitialImport")).toHaveLength(0);
  expect(mock.connectionMutateAsync).not.toHaveBeenCalled();
  expect(mock.hooks.some(hook => hook.options?.refetchInterval)).toBe(false);
  assertNoDashboardActivation();
}

describe("Explicit bounded first-import run on actual DOM", () => {
  afterEach(() => vi.useRealTimers());

  it("starts zero mutations or status refetches before an explicit start, including redraw/focus/time/filter changes", async () => {
    firstImportFixture({
      health: "progress",
      progress: savedRunProgress(40, 4000),
    });
    const get = vi.spyOn(Storage.prototype, "getItem");
    const set = vi.spyOn(Storage.prototype, "setItem");
    await render();
    expect(finishRunPanel()?.textContent).toContain(
      "No run starts automatically"
    );
    await render();
    await act(async () => window.dispatchEvent(new Event("focus")));
    await change("Reporting month", "2");
    vi.useFakeTimers();
    await act(async () => vi.advanceTimersByTimeAsync(900_000));
    expect(mock.mutationCalls).toHaveLength(0);
    expect(mock.refetch).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    assertRunOnly();
    await click("Refresh");
    expect(mock.refetch).toHaveBeenCalledTimes(1);
    expect(mock.mutationCalls).toHaveLength(0);
  });

  it("one same-tick explicit start runs two advancing pages, fresh matching checks and completion, but no financial check/old manual calls", async () => {
    firstImportFixture({
      health: "progress",
      progress: savedRunProgress(40, 4000),
    });
    await render();
    vi.useFakeTimers();
    const startTime = Date.now();
    const firstDue = new Date(startTime + 1000).toISOString();
    const secondDue = new Date(startTime + 2000).toISOString();
    mock.finishMutateAsync
      .mockImplementationOnce(async () => {
        mock.data["managementHq.status"].live.progress = savedRunProgress(
          41,
          4100
        );
        mock.data["managementHq.status"].live.nextDueAt = firstDue;
        return importPayload({
          progress: { pages: 41, recordsRead: 4100 },
          nextDueAt: firstDue,
        });
      })
      .mockImplementationOnce(async () => {
        mock.data["managementHq.status"].live.progress = savedRunProgress(
          42,
          4200
        );
        mock.data["managementHq.status"].live.nextDueAt = secondDue;
        return importPayload({
          progress: { pages: 42, recordsRead: 4200 },
          nextDueAt: secondDue,
        });
      })
      .mockImplementationOnce(async () => {
        Object.assign(mock.data["managementHq.status"].live, {
          hasPublished: true,
          health: "ready",
          progress: null,
          nextDueAt: null,
        });
        return importPayload({
          status: "applied",
          hasPublished: true,
          progress: null,
        });
      });
    const start = button("Finish first import");
    await act(async () => {
      start.click();
      start.click();
    });
    expect(finishCalls()).toHaveLength(1);
    expect(finishRunPanel()?.textContent).toContain(
      "41 pages · 4100 records read"
    );
    expect(finishRunPanel()?.textContent).not.toContain(
      "First import complete"
    );
    expect(button("Continue first import").disabled).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(finishCalls()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(finishCalls()).toHaveLength(2);
    expect(finishRunPanel()?.textContent).toContain(
      "42 pages · 4200 records read"
    );
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(finishCalls()).toEqual(
      Array.from({ length: 3 }, () => ({
        path: "managementHq.finishInitialImportBatch",
        actorId: 47,
        input: undefined,
      }))
    );
    expect(mock.refetch.mock.calls).toEqual(
      Array.from({ length: 4 }, () => [
        "managementHq.status",
        { cancelRefetch: true },
      ])
    );
    expect(finishRunPanel()?.textContent).toContain("First import complete");
    expect(finishRunPanel()?.textContent).toContain(
      "42 pages · 4200 records read"
    );
    expect(button("Check imported figures").disabled).toBe(false);
    expect(container.textContent).not.toContain("NEVER-RENDER");
    assertRunOnly();
    const reads = mock.refetch.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(900_000));
    expect(finishCalls()).toHaveLength(3);
    expect(mock.refetch).toHaveBeenCalledTimes(reads);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("requires fresh progress matching the returned page before permitting the next mutation", async () => {
    firstImportFixture({
      health: "progress",
      progress: savedRunProgress(40, 4000),
    });
    mock.finishMutateAsync.mockResolvedValue(
      importPayload({ progress: { pages: 41, recordsRead: 4100 } })
    );
    await render();
    await click("Finish first import");
    expect(finishCalls()).toHaveLength(1);
    expect(mock.refetch).toHaveBeenCalledTimes(2);
    expect(finishRunPanel()?.textContent).toContain(
      "progress did not advance consistently"
    );
    expect(finishRunPanel()?.textContent).not.toContain(
      "First import complete"
    );
    assertRunOnly();
  });

  it.each(["resolve", "reject"])(
    "stop during flight prevents another page and holds every competing action lock until actual %s",
    async settlement => {
      firstImportFixture({
        health: "progress",
        progress: savedRunProgress(40, 4000),
      });
      const pending = deferred<any>();
      mock.finishMutateAsync.mockReturnValue(pending.promise);
      await render();
      await click("Finish first import");
      expect(finishCalls()).toHaveLength(1);
      await click("Stop after current batch");
      expect(finishRunPanel()?.textContent).toContain("Run stopped");
      for (const label of [
        "Finish first import",
        "Continue first import",
        "Refresh",
        "Check Orbit connection",
        "Executive Dashboard",
        "Financial Performance",
        "Agent Activity",
      ])
        expect(button(label).disabled, label).toBe(true);
      for (const label of ["Reporting year", "Reporting month"])
        expect(
          container.querySelector<HTMLSelectElement>(
            `select[aria-label="${label}"]`
          )!.disabled
        ).toBe(true);
      await click("Finish first import");
      await click("Continue first import");
      await click("Refresh");
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      expect(mock.mutationCalls).toHaveLength(1);
      vi.useFakeTimers();
      await act(async () => vi.advanceTimersByTimeAsync(180_001));
      expect(button("Finish first import").disabled).toBe(true);
      await act(async () => {
        if (settlement === "resolve")
          pending.resolve(
            importPayload({ progress: { pages: 41, recordsRead: 4100 } })
          );
        else pending.reject(new Error("NEVER-RENDER late rejection"));
      });
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(button("Finish first import").disabled).toBe(false);
      expect(button("Refresh").disabled).toBe(false);
      expect(finishCalls()).toHaveLength(1);
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      expect(finishRunPanel()?.textContent).not.toContain("41 pages");
      expect(container.textContent).not.toContain("NEVER-RENDER");
      assertRunOnly();
    }
  );

  it.each(["stop", "timeout"])(
    "a %s cannot restart an unresolved mutation after same-actor page unmount/remount and observes actual settlement",
    async mode => {
      firstImportFixture({
        health: "progress",
        progress: savedRunProgress(40, 4000),
      });
      const pending = deferred<any>();
      mock.finishMutateAsync.mockReturnValue(pending.promise);
      await render();
      vi.useFakeTimers();
      await click("Finish first import");
      if (mode === "stop") await click("Stop after current batch");
      else await act(async () => vi.advanceTimersByTimeAsync(180_000));
      expect(button("Finish first import").disabled).toBe(true);
      expect(finishRunPanel()?.textContent).toContain(
        mode === "stop" ? "Run stopped" : "request deadline"
      );
      await act(async () => root.render(null));
      await redrawRunPage();
      expect(finishRunPanel()).toBeTruthy();
      expect(button("Finish first import").disabled).toBe(true);
      expect(button("Refresh").disabled).toBe(true);
      expect(button("Continue first import").disabled).toBe(true);
      await click("Finish first import");
      expect(finishCalls()).toHaveLength(1);
      const reads = mock.refetch.mock.calls.length;
      await act(async () =>
        pending.resolve(
          importPayload({ progress: { pages: 41, recordsRead: 4100 } })
        )
      );
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(button("Finish first import").disabled).toBe(false);
      expect(button("Refresh").disabled).toBe(false);
      expect(finishCalls()).toHaveLength(1);
      expect(mock.refetch).toHaveBeenCalledTimes(reads);
      expect(finishRunPanel()?.textContent).not.toContain(
        "First import complete"
      );
      assertRunOnly();
    }
  );

  it("a pending initial status fetch preserves the owned panel and lock without admitting a duplicate mutation", async () => {
    firstImportFixture({
      health: "progress",
      progress: savedRunProgress(40, 4000),
    });
    await render();
    const statusRead = deferred<any>();
    const mutation = deferred<any>();
    mock.refetch.mockReturnValueOnce(statusRead.promise);
    mock.finishMutateAsync.mockReturnValue(mutation.promise);
    await click("Finish first import");
    const panel = finishRunPanel();
    expect(finishCalls()).toHaveLength(0);
    mock.fetching["managementHq.status"] = true;
    await render();
    expect(finishRunPanel()).toBe(panel);
    expect(finishRunPanel()?.textContent).toContain("Import running");
    expect(button("Stop after current batch")).toBeTruthy();
    expect(button("Refresh").disabled).toBe(true);
    await act(async () =>
      statusRead.resolve({
        data: mock.data["managementHq.status"],
        error: null,
      })
    );
    expect(finishCalls()).toHaveLength(1);
    mock.fetching["managementHq.status"] = false;
    await render();
    expect(finishRunPanel()).toBe(panel);
    await click("Stop after current batch");
    await act(async () => mutation.resolve(importPayload()));
    expect(finishCalls()).toHaveLength(1);
    assertRunOnly();
  });

  it("pending post-page status retains historical progress, never unmounts the panel and admits no extra page", async () => {
    firstImportFixture({
      health: "progress",
      progress: savedRunProgress(40, 4000),
    });
    await render();
    const confirmed = deferred<any>();
    mock.refetch
      .mockResolvedValueOnce({
        data: mock.data["managementHq.status"],
        error: null,
      })
      .mockReturnValueOnce(confirmed.promise);
    mock.finishMutateAsync.mockResolvedValue(
      importPayload({ progress: { pages: 41, recordsRead: 4100 } })
    );
    await click("Finish first import");
    const panel = finishRunPanel();
    expect(panel?.textContent).toContain("40 pages · 4000 records read");
    mock.fetching["managementHq.status"] = true;
    await render();
    expect(finishRunPanel()).toBe(panel);
    expect(panel?.textContent).toContain("40 pages · 4000 records read");
    expect(finishCalls()).toHaveLength(1);
    await click("Stop after current batch");
    await act(async () =>
      confirmed.resolve({ data: mock.data["managementHq.status"], error: null })
    );
    mock.fetching["managementHq.status"] = false;
    await render();
    expect(finishCalls()).toHaveLength(1);
    expect(mock.refetch).toHaveBeenCalledTimes(2);
    assertRunOnly();
  });

  it.each(["settings", "actor", "unmount"])(
    "%s invalidation cancels a future scheduled wait without any import or status callback",
    async changeType => {
      firstImportFixture({
        health: "progress",
        progress: savedRunProgress(40, 4000),
      });
      await render();
      vi.useFakeTimers();
      mock.data["managementHq.status"].live.nextDueAt = new Date(
        Date.now() + 60_000
      ).toISOString();
      await click("Finish first import");
      expect(finishRunPanel()?.textContent).toContain("Waiting until");
      expect(finishCalls()).toHaveLength(0);
      if (changeType === "settings")
        mock.data["managementHq.status"].live.syncEnabled = false;
      if (changeType === "actor") mock.user = { ...mock.user, id: 48 };
      if (changeType === "unmount") await act(async () => root.render(null));
      else await redrawRunPage();
      const reads = mock.refetch.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(120_000));
      expect(finishCalls()).toHaveLength(0);
      expect(mock.refetch).toHaveBeenCalledTimes(reads);
      expect(vi.getTimerCount()).toBe(0);
      expect(finishRunPanel()?.textContent ?? "").not.toContain(
        "4000 records read"
      );
      assertRunOnly();
    }
  );

  it.each(["settings", "actor", "unmount"])(
    "%s invalidation ignores a late batch callback and never schedules its next page",
    async changeType => {
      firstImportFixture({
        health: "progress",
        progress: savedRunProgress(40, 4000),
      });
      const pending = deferred<any>();
      mock.finishMutateAsync.mockReturnValue(pending.promise);
      await render();
      await click("Finish first import");
      if (changeType === "settings")
        mock.data["managementHq.status"].live.syncEnabled = false;
      if (changeType === "actor") mock.user = { ...mock.user, id: 48 };
      if (changeType === "unmount") await act(async () => root.render(null));
      else await redrawRunPage();
      const reads = mock.refetch.mock.calls.length;
      await act(async () =>
        pending.resolve(
          importPayload({ progress: { pages: 41, recordsRead: 4100 } })
        )
      );
      expect(finishCalls()).toHaveLength(1);
      expect(mock.refetch).toHaveBeenCalledTimes(reads);
      expect(container.textContent).not.toContain("41 pages");
      expect(container.textContent).not.toContain("First import complete");
      assertRunOnly();
    }
  );

  it.each(["backoff", "source-error"])(
    "fresh %s status with existing progress halts immediately, rather than hiding the failure behind progress",
    async fault => {
      firstImportFixture({
        health: "progress",
        progress: savedRunProgress(40, 4000),
      });
      mock.refetch.mockImplementation(async () => ({
        data: {
          ...mock.data["managementHq.status"],
          live: {
            ...mock.data["managementHq.status"].live,
            ...(fault === "backoff"
              ? {
                  health: "backoff",
                  nextDueAt: new Date(Date.now() + 60_000).toISOString(),
                }
              : { lastErrorCode: "NEVER-RENDER secret source error" }),
          },
        },
        error: null,
      }));
      await render();
      vi.useFakeTimers();
      await click("Finish first import");
      expect(finishRunPanel()?.querySelector('[role="alert"]')).toBeTruthy();
      expect(finishCalls()).toHaveLength(0);
      await act(async () => vi.advanceTimersByTimeAsync(120_000));
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      expect(finishCalls()).toHaveLength(0);
      expect(container.textContent).not.toContain("NEVER-RENDER");
      assertRunOnly();
    }
  );

  it.each(["failure", "deadline"])(
    "a post-page current-status %s halts and cannot publish or continue even when status later resolves",
    async fault => {
      firstImportFixture({
        health: "progress",
        progress: savedRunProgress(40, 4000),
      });
      await render();
      vi.useFakeTimers();
      const statusRead = deferred<any>();
      mock.refetch.mockResolvedValueOnce({
        data: mock.data["managementHq.status"],
        error: null,
      });
      if (fault === "failure")
        mock.refetch.mockRejectedValueOnce(
          new Error("NEVER-RENDER private request error")
        );
      else mock.refetch.mockReturnValueOnce(statusRead.promise);
      mock.finishMutateAsync.mockResolvedValue(
        importPayload({ progress: { pages: 41, recordsRead: 4100 } })
      );
      await click("Finish first import");
      if (fault === "deadline") {
        expect(finishRunPanel()?.textContent).toContain("Import running");
        await act(async () => vi.advanceTimersByTimeAsync(15_000));
      }
      expect(finishRunPanel()?.textContent).toContain(
        fault === "failure"
          ? "current status could not be verified"
          : "current-status request deadline"
      );
      expect(finishRunPanel()?.textContent).not.toContain(
        "First import complete"
      );
      expect(button("Refresh").disabled).toBe(false);
      await act(async () =>
        statusRead.resolve({
          data: {
            ...mock.data["managementHq.status"],
            live: {
              ...mock.data["managementHq.status"].live,
              hasPublished: true,
              health: "ready",
              progress: null,
            },
          },
          error: null,
        })
      );
      await act(async () => vi.advanceTimersByTimeAsync(120_000));
      expect(finishCalls()).toHaveLength(1);
      expect(mock.refetch).toHaveBeenCalledTimes(2);
      expect(finishRunPanel()?.textContent).not.toContain(
        "First import complete"
      );
      expect(container.textContent).not.toContain("NEVER-RENDER");
      assertRunOnly();
    }
  );
});

describe("Explicit run admission and slow-status read-only controls", () => {
  afterEach(() => vi.useRealTimers());
  it.each(["Import Orbit figures", "Check Orbit connection", "Refresh"])(
    "explicit start synchronously excludes a same-tick %s action",
    async competing => {
      firstImportFixture();
      await render();
      const firstStatus = deferred<any>();
      const batch = deferred<any>();
      mock.refetch.mockReturnValueOnce(firstStatus.promise);
      mock.finishMutateAsync.mockReturnValue(batch.promise);
      mock.importMutateAsync.mockResolvedValue(importPayload());
      const start = button("Finish first import");
      const other = button(competing);
      try {
        await act(async () => {
          start.click();
          other.click();
        });
        expect(mock.refetch).toHaveBeenCalledTimes(1);
        expect(initialCalls("importInitialBatch")).toHaveLength(0);
        expect(mock.connectionMutateAsync).not.toHaveBeenCalled();
        await act(async () =>
          firstStatus.resolve({
            data: mock.data["managementHq.status"],
            error: null,
          })
        );
        expect(finishCalls()).toHaveLength(1);
        assertRunOnly();
      } finally {
        await act(async () =>
          firstStatus.resolve({
            data: mock.data["managementHq.status"],
            error: null,
          })
        );
        const stop = [
          ...container.querySelectorAll<HTMLButtonElement>("button"),
        ].find(item => item.textContent?.trim() === "Stop after current batch");
        if (stop) await act(async () => stop.click());
        await act(async () => batch.resolve(importPayload()));
      }
    }
  );
  it("a slow ordinary status fetch exposes a working explicit read-only Refresh after 15 seconds without any automatic refetch/import", async () => {
    firstImportFixture();
    await render();
    vi.useFakeTimers();
    mock.fetching["managementHq.status"] = true;
    await redrawRunPage();
    expect(button("Refresh").disabled).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(14_999));
    expect(button("Refresh").disabled).toBe(true);
    expect(mock.refetch).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(container.textContent).toContain(
      "status check is taking longer than expected"
    );
    expect(button("Refresh").disabled).toBe(false);
    expect(mock.refetch).not.toHaveBeenCalled();
    await click("Refresh");
    expect(mock.refetch.mock.calls).toEqual([
      ["managementHq.status", { cancelRefetch: true }],
    ]);
    expect(mock.mutationCalls).toHaveLength(0);
    mock.fetching["managementHq.status"] = false;
    await redrawRunPage();
    assertRunOnly();
  });
});

// Capacity-repair coverage is appended: all preceding actual-DOM cases remain intact.
function capacityRepairFixture(patch: Record<string, any> = {}) {
  firstImportFixture({
    payloadIntegrity: "unchecked",
    health: "needs_attention",
    lastErrorCode: "INVALID_PERSISTED_STATE",
    stageStatus: "progress",
    stateVersion: 66,
    progress: savedRunProgress(66, 6600),
    ...patch,
  });
  mock.data["managementHq.status"].stateVersion = 66;
}
function capacityRepairPayload(patch: Record<string, unknown> = {}) {
  return {
    status: "repaired",
    checkedAt: "2026-11-26T15:00:00.000Z",
    message:
      "NEVER-RENDER raw source message https://private.invalid Bearer private",
    errorCode: null,
    ...patch,
  };
}
function capacityRepairCalls() {
  return mock.mutationCalls.filter(
    call => call.path === "managementHq.repairInitialImportCapacity"
  );
}
function assertNoRepairSourceAction() {
  expect(finishCalls()).toHaveLength(0);
  expect(initialCalls("importInitialBatch")).toHaveLength(0);
  expect(initialCalls("validateInitialImport")).toHaveLength(0);
  expect(mock.connectionMutateAsync).not.toHaveBeenCalled();
  expect(mock.hooks.some(hook => hook.options?.refetchInterval)).toBe(false);
  expect(container.textContent).not.toContain("NEVER-RENDER");
  assertNoDashboardActivation();
}

describe("Saved import capacity repair on actual HQ DOM", () => {
  it.each([
    [
      "INVALID_PERSISTED_STATE",
      "Portal could not validate the saved import.",
      "it will not reset or discard records",
    ],
    [
      "STATE_BYTE_CAP_EXCEEDED",
      "The import reached its storage limit.",
      "check all saved progress before allowing it to continue",
    ],
  ])(
    "shows precise fixed %s attention guidance without importing or inventing damaged records",
    async (code, copy, qualifier) => {
      capacityRepairFixture({ lastErrorCode: code });
      await render();
      expect(firstPanel()?.textContent).toContain(copy);
      expect(firstPanel()?.textContent).toContain(qualifier);
      expect(firstPanel()?.textContent).toContain(
        "does not restart the import, discard records or activate HQ dashboards"
      );
      expect(button("Repair saved import").disabled).toBe(false);
      expect(button("Continue first import").disabled).toBe(true);
      expect(container.textContent).toContain("66 pages · 6600 records");
      expect(mock.refetch).not.toHaveBeenCalled();
      expect(capacityRepairCalls()).toHaveLength(0);
      assertNoRepairSourceAction();
    }
  );

  it.each(["INVALID_PERSISTED_STATE", "STATE_BYTE_CAP_EXCEEDED"])(
    "Finish forwards verified %s attention to the controller server-error path before any source mutation",
    async code => {
      capacityRepairFixture({ lastErrorCode: code });
      await render();
      await click("Finish first import");
      expect(finishRunPanel()?.textContent).toContain(
        "server reported an error"
      );
      expect(finishRunPanel()?.textContent).not.toContain(
        "current status could not be verified"
      );
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      expect(button("Repair saved import").disabled).toBe(false);
      assertNoRepairSourceAction();
    }
  );

  it.each([
    { health: "progress" },
    { hasPublished: true },
    { lastErrorCode: "SOURCE_BINDING_CHANGED" },
    { lastErrorCode: null },
    { readEnabled: true },
    { syncEnabled: false },
    { configured: false },
    { configurationCode: "CONFIG_INVALID" },
  ])(
    "does not offer repair outside the approved initial attention boundary %j",
    async patch => {
      capacityRepairFixture(patch);
      await render();
      expect(
        container.querySelector('[aria-label="Saved import repair"]')
      ).toBeNull();
      expect(capacityRepairCalls()).toHaveLength(0);
      expect(mock.mutationCalls).toHaveLength(0);
      expect(mock.refetch).not.toHaveBeenCalled();
    }
  );

  it("success rereads status once, preserves 66/6600 saved progress and still requires a manual Finish", async () => {
    capacityRepairFixture();
    const before = structuredClone(
      mock.data["managementHq.status"].live.progress
    );
    mock.repairMutateAsync.mockResolvedValue(
      capacityRepairPayload({ source: { bookings: "NEVER-RENDER" } })
    );
    mock.refetch.mockImplementationOnce(async () => {
      Object.assign(mock.data["managementHq.status"].live, {
        health: "progress",
        lastErrorCode: null,
        stateVersion: 67,
      });
      mock.data["managementHq.status"].stateVersion = 67;
      return { data: mock.data["managementHq.status"], error: null };
    });
    await render();
    await click("Repair saved import");
    expect(capacityRepairCalls()).toEqual([
      {
        path: "managementHq.repairInitialImportCapacity",
        actorId: 47,
        input: undefined,
      },
    ]);
    expect(mock.refetch.mock.calls).toEqual([
      ["managementHq.status", { cancelRefetch: true }],
    ]);
    expect(firstPanel()?.textContent).toContain(
      "Saved import validated and ready to continue"
    );
    expect(firstPanel()?.textContent).toContain("No import batch was started");
    expect(firstPanel()?.textContent).toContain(
      "finishing the import still requires an explicit click"
    );
    expect(mock.data["managementHq.status"].live.progress).toEqual(before);
    expect(container.textContent).toContain("66 pages · 6600 records");
    expect(button("Finish first import").disabled).toBe(false);
    expect(
      container.querySelector('[aria-label="Saved import repair"]')
    ).toBeNull();
    expect(button("Continue first import").disabled).toBe(false);
    await render();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(mock.refetch).toHaveBeenCalledTimes(1);
    assertNoRepairSourceAction();
    await click("Refresh");
    expect(firstPanel()?.textContent).not.toContain(
      "Saved import validated and ready to continue"
    );
  });

  it.each([
    ["notdue", "not due for repair yet"],
    ["busy", "A reporting request is still running"],
    ["not_repairable", "not eligible for the one-use capacity repair"],
    ["invalid_settings", "Repair requires valid first-import settings"],
    ["needs_attention", "could not be fully validated for repair"],
  ])(
    "renders only fixed %s copy with no refetch or automatic retry",
    async (status, expected) => {
      capacityRepairFixture();
      mock.repairMutateAsync.mockResolvedValue(
        capacityRepairPayload({
          status,
          errorCode: "NEVER-RENDER arbitrary error code",
          customer: "NEVER-RENDER customer",
        })
      );
      await render();
      const before = structuredClone(mock.data["managementHq.status"]);
      await click("Repair saved import");
      expect(firstPanel()?.textContent).toContain(expected);
      expect(firstPanel()?.querySelector('[role="alert"]')).toBeTruthy();
      expect(firstPanel()?.textContent).not.toContain(
        "Saved import validated and ready to continue"
      );
      expect(mock.data["managementHq.status"]).toEqual(before);
      expect(mock.refetch).not.toHaveBeenCalled();
      expect(capacityRepairCalls()).toHaveLength(1);
      expect(button("Repair saved import").disabled).toBe(false);
      assertNoRepairSourceAction();
    }
  );

  it.each([
    null,
    undefined,
    {},
    capacityRepairPayload({ status: "__proto__" }),
    capacityRepairPayload({ status: "constructor" }),
    capacityRepairPayload({ status: "applied" }),
    capacityRepairPayload({ checkedAt: "NEVER-RENDER not a timestamp" }),
    capacityRepairPayload({ message: {} }),
    capacityRepairPayload({ errorCode: {} }),
    capacityRepairPayload({ errorCode: "STATE_BYTE_CAP_EXCEEDED" }),
  ])(
    "ignores malformed repair DTO %j without readiness, progress or further action",
    async payload => {
      capacityRepairFixture();
      mock.repairMutateAsync.mockResolvedValue(payload);
      await render();
      await click("Repair saved import");
      expect(firstPanel()?.textContent).toContain(
        "Saved import repair could not be verified"
      );
      expect(firstPanel()?.textContent).not.toContain(
        "Saved import validated and ready to continue"
      );
      expect(container.textContent).not.toContain("Invalid Date");
      expect(mock.refetch).not.toHaveBeenCalled();
      expect(capacityRepairCalls()).toHaveLength(1);
      assertNoRepairSourceAction();
    }
  );

  it.each([
    new Error("NEVER-RENDER SQL provider secret"),
    {
      data: { code: "INTERNAL_SERVER_ERROR" },
      message: "NEVER-RENDER provider detail",
    },
  ])(
    "ordinary rejected repair uses fixed unknown-outcome wording %j",
    async error => {
      capacityRepairFixture();
      mock.repairMutateAsync.mockRejectedValue(error);
      await render();
      await click("Repair saved import");
      expect(firstPanel()?.textContent).toContain(
        "Saved import repair could not be verified"
      );
      expect(firstPanel()?.textContent).toContain(
        "No automatic retry is performed"
      );
      expect(button("Repair saved import").disabled).toBe(false);
      expect(mock.refetch).not.toHaveBeenCalled();
      assertNoRepairSourceAction();
    }
  );

  it.each(["FORBIDDEN", "UNAUTHORIZED", "PRECONDITION_FAILED"])(
    "current %s repair rejection permanently denies actions until successful manual Refresh",
    async code => {
      capacityRepairFixture();
      mock.repairMutateAsync.mockRejectedValue({
        data: { code },
        message: "NEVER-RENDER raw denial",
      });
      await render();
      await click("Repair saved import");
      expect(firstPanel()).toBeNull();
      expect(button("Check Orbit connection").disabled).toBe(true);
      expect(finishRunPanel()).toBeNull();
      expect(container.textContent).toContain(
        "Management HQ access could not be verified."
      );
      await render();
      expect(firstPanel()).toBeNull();
      expect(mock.refetch).not.toHaveBeenCalled();
      await click("Refresh");
      expect(button("Repair saved import").disabled).toBe(false);
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      assertNoRepairSourceAction();
    }
  );

  it.each([
    "actor",
    "revoked",
    "auth-pending",
    "settings",
    "sync-settings",
    "mode",
    "generation",
    "status-error",
    "status-pending",
    "route",
    "unmount",
  ])(
    "suppresses a late repaired result across %s invalidation without starting a status read",
    async changeType => {
      capacityRepairFixture();
      const pending = deferred<any>();
      mock.repairMutateAsync.mockReturnValue(pending.promise);
      await render();
      await click("Repair saved import");
      await connectionBoundaryChange(changeType);
      await act(async () => pending.resolve(capacityRepairPayload()));
      expect(container.textContent).not.toContain(
        "Saved import validated and ready to continue"
      );
      expect(container.textContent).not.toContain(
        "Management HQ access could not be verified."
      );
      expect(mock.refetch).not.toHaveBeenCalled();
      expect(capacityRepairCalls()).toHaveLength(1);
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(finishCalls()).toHaveLength(0);
    }
  );

  it.each(["actor", "settings", "route", "unmount"])(
    "stale %s denial cannot revoke the next actor or boundary",
    async changeType => {
      capacityRepairFixture();
      const pending = deferred<any>();
      mock.repairMutateAsync.mockReturnValue(pending.promise);
      await render();
      await click("Repair saved import");
      await connectionBoundaryChange(changeType);
      await act(async () =>
        pending.reject({ data: { code: "FORBIDDEN" }, message: "NEVER-RENDER" })
      );
      expect(container.textContent).not.toContain(
        "Management HQ access could not be verified."
      );
      expect(container.textContent).not.toContain(
        "Saved import repair could not be verified"
      );
      expect(mock.refetch).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain("NEVER-RENDER");
    }
  );

  it.each([
    "Refresh",
    "Check Orbit connection",
    "Continue first import",
    "Finish first import",
  ])(
    "repair synchronously excludes a same-tick second repair and %s action",
    async competing => {
      capacityRepairFixture();
      const pending = deferred<any>();
      mock.repairMutateAsync.mockReturnValue(pending.promise);
      await render();
      const repair = button("Repair saved import");
      const other = button(competing);
      try {
        await act(async () => {
          repair.click();
          repair.click();
          other.click();
        });
        expect(capacityRepairCalls()).toHaveLength(1);
        expect(button("Repair saved import").disabled).toBe(true);
        expect(button("Refresh").disabled).toBe(true);
        expect(button("Finish first import").disabled).toBe(true);
        expect(mock.refetch).not.toHaveBeenCalled();
        assertNoRepairSourceAction();
      } finally {
        await act(async () =>
          pending.resolve(capacityRepairPayload({ status: "busy" }))
        );
      }
    }
  );

  it.each(["Refresh", "Check Orbit connection"])(
    "existing %s operation synchronously prevents repair admission",
    async competing => {
      capacityRepairFixture();
      const pending = deferred<any>();
      if (competing === "Refresh")
        mock.refetch.mockReturnValueOnce(pending.promise);
      else mock.connectionMutateAsync.mockReturnValueOnce(pending.promise);
      await render();
      const repair = button("Repair saved import");
      const other = button(competing);
      try {
        await act(async () => {
          other.click();
          repair.click();
        });
        expect(capacityRepairCalls()).toHaveLength(0);
      } finally {
        await act(async () =>
          pending.resolve(
            competing === "Refresh"
              ? { data: mock.data["managementHq.status"], error: null }
              : connectionPayload()
          )
        );
      }
    }
  );

  it("a prior Finish mutation remains owned after server attention appears and Stop is clicked", async () => {
    firstImportFixture({
      health: "progress",
      progress: savedRunProgress(65, 6500),
    });
    const batch = deferred<any>();
    mock.finishMutateAsync.mockReturnValue(batch.promise);
    await render();
    await click("Finish first import");
    expect(finishCalls()).toHaveLength(1);
    Object.assign(mock.data["managementHq.status"].live, {
      health: "needs_attention",
      lastErrorCode: "INVALID_PERSISTED_STATE",
      progress: savedRunProgress(66, 6600),
    });
    await render();
    await click("Stop after current batch");
    expect(button("Repair saved import").disabled).toBe(true);
    await click("Repair saved import");
    expect(capacityRepairCalls()).toHaveLength(0);
    await act(async () =>
      batch.resolve(
        importPayload({
          status: "needs_attention",
          progress: { pages: 66, recordsRead: 6600 },
        })
      )
    );
    expect(button("Repair saved import").disabled).toBe(false);
    expect(capacityRepairCalls()).toHaveLength(0);
    expect(finishCalls()).toHaveLength(1);
    assertNoDashboardActivation();
  });

  it.each(["resolve", "reject"])(
    "pending repair survives same-actor unmount/remount until actual %s, suppresses old outcome and locks Finish",
    async settlement => {
      capacityRepairFixture();
      const pending = deferred<any>();
      mock.repairMutateAsync.mockReturnValueOnce(pending.promise);
      await render();
      await click("Repair saved import");
      await act(async () => root.render(null));
      await render();
      expect(button("Repair saved import").disabled).toBe(true);
      expect(button("Refresh").disabled).toBe(true);
      expect(button("Finish first import").disabled).toBe(true);
      expect(button("Check Orbit connection").disabled).toBe(true);
      expect(firstPanel()?.textContent).toContain(
        "saved import repair is pending"
      );
      await click("Repair saved import");
      await click("Finish first import");
      expect(capacityRepairCalls()).toHaveLength(1);
      expect(mock.refetch).not.toHaveBeenCalled();
      await act(async () => {
        if (settlement === "resolve") pending.resolve(capacityRepairPayload());
        else
          pending.reject({
            data: { code: "FORBIDDEN" },
            message: "NEVER-RENDER old denial",
          });
      });
      expect(button("Repair saved import").disabled).toBe(false);
      expect(button("Refresh").disabled).toBe(false);
      expect(button("Finish first import").disabled).toBe(false);
      expect(firstPanel()?.textContent).not.toContain(
        "Saved import validated and ready to continue"
      );
      expect(container.textContent).not.toContain(
        "Management HQ access could not be verified."
      );
      expect(mock.refetch).not.toHaveBeenCalled();
      assertNoRepairSourceAction();
    }
  );

  it("locks through the single owned repair status refetch, including a pending redraw and changed control version", async () => {
    capacityRepairFixture();
    mock.repairMutateAsync.mockResolvedValue(capacityRepairPayload());
    const statusRead = deferred<any>();
    mock.refetch.mockReturnValueOnce(statusRead.promise);
    await render();
    await click("Repair saved import");
    mock.fetching["managementHq.status"] = true;
    await render();
    expect(button("Refresh").disabled).toBe(true);
    expect(button("Finish first import").disabled).toBe(true);
    mock.fetching["managementHq.status"] = false;
    Object.assign(mock.data["managementHq.status"], { stateVersion: 67 });
    Object.assign(mock.data["managementHq.status"].live, {
      stateVersion: 67,
      health: "progress",
      lastErrorCode: null,
    });
    await render();
    expect(button("Finish first import").disabled).toBe(true);
    await act(async () =>
      statusRead.resolve({
        data: mock.data["managementHq.status"],
        error: null,
      })
    );
    expect(firstPanel()?.textContent).toContain(
      "Saved import validated and ready to continue"
    );
    expect(button("Finish first import").disabled).toBe(false);
    expect(mock.refetch).toHaveBeenCalledTimes(1);
    assertNoRepairSourceAction();
  });

  it.each(["settings", "route", "actor", "unmount", "status-error"])(
    "suppresses success across %s changes during the owned repair status reread",
    async changeType => {
      capacityRepairFixture();
      mock.repairMutateAsync.mockResolvedValue(capacityRepairPayload());
      const statusRead = deferred<any>();
      mock.refetch.mockReturnValueOnce(statusRead.promise);
      await render();
      await click("Repair saved import");
      await connectionBoundaryChange(changeType);
      await act(async () =>
        statusRead.resolve({
          data: mock.data["managementHq.status"],
          error: null,
        })
      );
      expect(container.textContent).not.toContain(
        "Saved import validated and ready to continue"
      );
      expect(capacityRepairCalls()).toHaveLength(1);
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      expect(finishCalls()).toHaveLength(0);
      expect(container.textContent).not.toContain("NEVER-RENDER");
    }
  );

  it.each(["FORBIDDEN", "PRECONDITION_FAILED", "INTERNAL_SERVER_ERROR"])(
    "fresh repair status %s failure never displays repair success or starts another control action",
    async code => {
      capacityRepairFixture();
      mock.repairMutateAsync.mockResolvedValue(capacityRepairPayload());
      mock.refetch.mockResolvedValueOnce({
        data: undefined,
        error: { data: { code }, message: "NEVER-RENDER raw status" },
      });
      await render();
      await click("Repair saved import");
      expect(container.textContent).not.toContain(
        "Saved import validated and ready to continue"
      );
      if (code === "INTERNAL_SERVER_ERROR") {
        expect(firstPanel()?.textContent).toContain(
          "Saved import repair could not be verified"
        );
      } else {
        expect(firstPanel()).toBeNull();
        expect(finishRunPanel()).toBeNull();
        expect(container.textContent).toContain(
          "Management HQ access could not be verified."
        );
      }
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      assertNoRepairSourceAction();
    }
  );
});

describe("Repair control ownership additional actual-DOM boundaries", () => {
  it("an unresolved legacy import still blocks repair after settings invalidation clears its existing busy display", async () => {
    firstImportFixture();
    const pending = deferred<any>();
    mock.importMutateAsync.mockReturnValue(pending.promise);
    await render();
    await click("Import Orbit figures");
    Object.assign(mock.data["managementHq.status"].live, {
      intervalSeconds: 600,
      health: "needs_attention",
      lastErrorCode: "INVALID_PERSISTED_STATE",
      progress: savedRunProgress(66, 6600),
    });
    await render();
    expect(button("Refresh").disabled).toBe(false);
    expect(button("Repair saved import").disabled).toBe(true);
    await click("Repair saved import");
    expect(capacityRepairCalls()).toHaveLength(0);
    await act(async () => pending.resolve(importPayload()));
    expect(button("Repair saved import").disabled).toBe(false);
    expect(mock.refetch).not.toHaveBeenCalled();
    assertNoDashboardActivation();
  });

  it("actor A settlement cannot unlock actor B's independent repair or display A's denied outcome", async () => {
    capacityRepairFixture();
    const actorA = deferred<any>();
    const actorB = deferred<any>();
    mock.repairMutateAsync
      .mockReturnValueOnce(actorA.promise)
      .mockReturnValueOnce(actorB.promise);
    await render();
    await click("Repair saved import");
    mock.user = { ...mock.user, id: 48 };
    await render();
    expect(button("Repair saved import").disabled).toBe(false);
    await click("Repair saved import");
    await act(async () =>
      actorA.reject({ data: { code: "FORBIDDEN" }, message: "NEVER-RENDER" })
    );
    expect(button("Repair saved import").disabled).toBe(true);
    expect(button("Finish first import").disabled).toBe(true);
    expect(button("Refresh").disabled).toBe(true);
    expect(container.textContent).not.toContain(
      "Management HQ access could not be verified."
    );
    expect(mock.refetch).not.toHaveBeenCalled();
    await act(async () =>
      actorB.resolve(capacityRepairPayload({ status: "busy" }))
    );
    expect(button("Repair saved import").disabled).toBe(false);
    expect(capacityRepairCalls().map(call => call.actorId)).toEqual([47, 48]);
    assertNoRepairSourceAction();
  });

  it("a route/settings change and return during repair's owned refetch remains invalidated", async () => {
    capacityRepairFixture();
    mock.repairMutateAsync.mockResolvedValue(capacityRepairPayload());
    const statusRead = deferred<any>();
    mock.refetch.mockReturnValueOnce(statusRead.promise);
    await render();
    await click("Repair saved import");
    const interval = mock.data["managementHq.status"].live.intervalSeconds;
    mock.data["managementHq.status"].live.intervalSeconds = 600;
    await act(async () => window.history.replaceState({}, "", "/super-admin"));
    await render();
    mock.data["managementHq.status"].live.intervalSeconds = interval;
    await act(async () =>
      window.history.replaceState({}, "", "/admin/management-hq")
    );
    await render();
    expect(button("Refresh").disabled).toBe(true);
    await act(async () =>
      statusRead.resolve({
        data: mock.data["managementHq.status"],
        error: null,
      })
    );
    expect(firstPanel()?.textContent).not.toContain(
      "Saved import validated and ready to continue"
    );
    expect(button("Refresh").disabled).toBe(false);
    expect(mock.refetch).toHaveBeenCalledTimes(1);
    assertNoRepairSourceAction();
  });

  it("a calendar-invalid repair timestamp cannot claim successful validation", async () => {
    capacityRepairFixture();
    mock.repairMutateAsync.mockResolvedValue(
      capacityRepairPayload({ checkedAt: "2026-02-30T15:00:00.000Z" })
    );
    await render();
    await click("Repair saved import");
    expect(firstPanel()?.textContent).toContain(
      "Saved import repair could not be verified"
    );
    expect(mock.refetch).not.toHaveBeenCalled();
    assertNoRepairSourceAction();
  });

  it.each([
    [
      "fresh attention with an error",
      { health: "needs_attention", lastErrorCode: "INVALID_PERSISTED_STATE" },
    ],
    [
      "fresh publication",
      { health: "progress", lastErrorCode: null, hasPublished: true },
    ],
  ])(
    "repaired response is not success when fresh status reports %s",
    async (_label, freshPatch) => {
      capacityRepairFixture();
      mock.repairMutateAsync.mockResolvedValue(capacityRepairPayload());
      mock.refetch.mockImplementationOnce(async () => {
        Object.assign(mock.data["managementHq.status"].live, {
          ...freshPatch,
          stageStatus: freshPatch.health,
          stateVersion: 67,
        });
        mock.data["managementHq.status"].stateVersion = 67;
        return { data: mock.data["managementHq.status"], error: null };
      });
      await render();
      await click("Repair saved import");
      expect(firstPanel()?.textContent).toContain(
        "Saved import repair could not be verified"
      );
      expect(firstPanel()?.textContent).not.toContain(
        "Saved import validated and ready to continue"
      );
      expect(capacityRepairCalls()).toHaveLength(1);
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      expect(finishCalls()).toHaveLength(0);
      assertNoRepairSourceAction();
    }
  );
});

describe("Management HQ saved dashboard comes before import setup", () => {
  function savedDashboard(patch: Record<string, any> = {}) {
    liveFixture({
      syncEnabled: false,
      readEnabled: true,
      health: "progress",
      stageStatus: "running",
      progress: null,
      payloadIntegrity: "validated",
      hasPublished: true,
      stateVersion: 177,
      generationId: 192,
      isStale: true,
      sourceObservationAt: "2026-11-24T19:46:54.368Z",
      sourcePublishedAt: "2026-11-24T19:46:54.436Z",
      lastPublishedAt: "2026-11-28T12:22:15.269Z",
      ...patch,
    });
    const data = mock.data["managementHq.report"];
    data.totals.bookingCount = 5598;
    data.totals.passengerCount = 12898;
    data.totals.grossSales = coverage("13939555.12", {
      coveredCount: 3606,
      eligibleCount: 5598,
      missingCount: 1992,
    });
    data.totals.grossProfit = coverage("1054724.93", {
      coveredCount: 3213,
      eligibleCount: 5469,
      missingCount: 2256,
    });
    return data;
  }

  it("shows the actual saved-data figures with setup collapsed and no first-import instructions", async () => {
    savedDashboard();
    await render();
    expect(currentReport()).toBeTruthy();
    expect(
      container.querySelector('[aria-label="Executive KPIs"]')?.textContent
    ).toContain("5598");
    expect(container.textContent).toContain("£13,939,555.12");
    const details = container.querySelector("details")!;
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toContain(
      "Connection and import details"
    );
    expect(
      container.querySelector('[aria-label="First Orbit import and checks"]')
    ).toBeNull();
    expect(container.textContent).not.toContain(
      "Awaiting approved server setup for the first import"
    );
    expect(container.textContent).not.toContain("Import in progress.");
    const banner = container.querySelector(
      '[aria-label="Saved Orbit dashboard status"]'
    )!;
    expect(banner.textContent).toContain("not current");
    expect(banner.textContent).toContain("Automatic updates are off");
    expect(banner.textContent).toContain("Source data:");
    expect(banner.textContent).toContain("Imported:");
    expect(banner.closest("details")).toBeNull();
    expect(currentReport()!.closest("details")).toBeNull();
    expect(
      container
        .querySelector('[aria-label="Management HQ views"]')!
        .closest("details")
    ).toBeNull();
    expect(mock.network).not.toHaveBeenCalled();
    expect(mock.mutationCalls).toHaveLength(0);
  });

  it("retains financial and agent views and period filters outside collapsed setup", async () => {
    savedDashboard();
    await render();
    await click("Financial Performance");
    expect(
      container.querySelector('[aria-label="Financial performance"]')
    ).toBeTruthy();
    await click("Agent Activity");
    expect(currentReport()).toBeTruthy();
    await change("Reporting month", "11");
    expect(currentReport()).toBeTruthy();
    expect(
      mock.hooks.some(
        h => h.path === "managementHq.report" && h.input?.month === 11
      )
    ).toBe(true);
    await change("Reporting month", "all");
    await click("Executive Dashboard");
    expect(
      container.querySelector('[aria-label="Executive KPIs"]')
    ).toBeTruthy();
    expect(mock.mutationCalls).toHaveLength(0);
    expect(mock.network).not.toHaveBeenCalled();
  });

  it("opening connection details is display-only and does not load or start an import", async () => {
    savedDashboard();
    await render();
    const details = container.querySelector("details")!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(details.open).toBe(true);
    expect(currentReport()).toBeTruthy();
    expect(mock.mutationCalls).toHaveLength(0);
    expect(mock.network).not.toHaveBeenCalled();
  });

  it("keeps setup expanded before a publication exists and never substitutes cached totals", async () => {
    savedDashboard({ hasPublished: false, health: "no_data" });
    await render();
    expect(container.querySelector("details")!.open).toBe(true);
    expect(currentReport()).toBeNull();
    expect(
      container.querySelector('[aria-label="Saved Orbit dashboard status"]')
    ).toBeNull();
    expect(container.querySelector('[aria-label="Executive KPIs"]')).toBeNull();
  });

  it("keeps approved import-only setup expanded when ordinary report reading is off", async () => {
    savedDashboard({ syncEnabled: true, readEnabled: false });
    await render();
    expect(container.querySelector("details")!.open).toBe(true);
    expect(
      container.querySelector('[aria-label="First Orbit import and checks"]')
    ).toBeTruthy();
    expect(currentReport()).toBeNull();
    expect(mock.mutationCalls).toHaveLength(0);
  });

  it.each([
    "STORE_UNAVAILABLE",
    "INVALID_PERSISTED_STATE",
    "SOURCE_BINDING_CHANGED",
  ])("still withholds saved totals on %s", async code => {
    savedDashboard({ lastErrorCode: code, health: "needs_attention" });
    await render();
    expect(currentReport()).toBeNull();
    expect(container.querySelector('[aria-label="Executive KPIs"]')).toBeNull();
    expect(mock.csv).not.toHaveBeenCalled();
  });

  it("does not claim updates are off when the server has synchronization configured", async () => {
    savedDashboard({
      syncEnabled: true,
      health: "stale",
      stageStatus: "applied",
    });
    await render();
    expect(currentReport()).toBeTruthy();
    const banner = container.querySelector(
      '[aria-label="Saved Orbit dashboard status"]'
    )!;
    expect(banner.textContent).toContain("Updates are configured separately");
    expect(banner.textContent).not.toContain("Automatic updates are off");
  });
});
