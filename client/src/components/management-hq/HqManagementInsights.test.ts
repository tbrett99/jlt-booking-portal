// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HqDom } from "./hq-test-support";
import {
  emptyHqHistoricalBaseline,
  editableHqHistoryMonths,
  HQ_HISTORY_DEFINITIONS,
  type HqHistoricalBaseline,
  type HqHistoricalBaselineSave,
} from "@shared/management-hq-history";
import {
  createHqComparisonCalendar,
  type HqComparisons,
} from "@shared/management-hq-comparisons";

const mock = vi.hoisted(() => ({
  calls: [] as Array<{ name: string; input: unknown; options: any }>,
  reads: {} as Record<string, any>,
  mutate: vi.fn(),
  cancelBaseline: vi.fn(),
  cacheBaseline: vi.fn(),
  comparisonProps: null as any,
  editorProps: null as any,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      managementHq: {
        historicalBaseline: {
          cancel: mock.cancelBaseline,
          setData: mock.cacheBaseline,
        },
      },
    }),
    managementHq: {
      comparisons: {
        useQuery: (input: unknown, options: unknown) => {
          mock.calls.push({ name: "comparisons", input, options });
          return mock.reads.comparisons;
        },
      },
      historicalBaseline: {
        useQuery: (input: unknown, options: unknown) => {
          mock.calls.push({ name: "baseline", input, options });
          return mock.reads.baseline;
        },
      },
      historicalBaselineHistory: {
        useQuery: (input: unknown, options: unknown) => {
          mock.calls.push({ name: "audit", input, options });
          return mock.reads.audit;
        },
      },
      saveHistoricalBaseline: {
        useMutation: () => ({ isPending: false, mutateAsync: mock.mutate }),
      },
    },
  },
}));
vi.mock("./HqComparisons", () => ({
  HqComparisons: (props: any) => {
    mock.comparisonProps = props;
    return React.createElement(
      "div",
      { "data-comparisons": true },
      props.data ? "Admitted comparisons" : "No admitted comparisons"
    );
  },
  hqComparisonMoney: (v: string | null) =>
    v === null ? "Unavailable" : `£${v}`,
}));
vi.mock("./HqHistoricalBaseline", () => ({
  HqHistoricalBaseline: (props: any) => {
    mock.editorProps = props;
    return React.createElement(
      "div",
      { "data-history-editor": true },
      `Manual revision ${props.baseline.revision ?? "none"}`
    );
  },
}));
import {
  HqManagementInsights,
  manualHqComparison,
} from "./HqManagementInsights";

let dom: HqDom;
let allowed: boolean;
const read = (data?: unknown) => ({
  data,
  error: undefined as unknown,
  isLoading: false,
  isFetching: false,
  isFetchedAfterMount: true,
  refetch: vi.fn(async () => ({ data })),
});
const props = () => ({
  actorId: 47,
  authorityKey: "authority-one",
  isCurrent: () => allowed,
  year: 2026,
  month: 11,
  published: true,
  onAccessError: vi.fn(),
});
const render = (
  overrides: Partial<React.ComponentProps<typeof HqManagementInsights>> = {}
) =>
  dom.render(
    React.createElement(HqManagementInsights, { ...props(), ...overrides })
  );
async function click(text: string) {
  const button = [...dom.container.querySelectorAll("button")].find(
    node => node.textContent === text
  );
  expect(button).toBeTruthy();
  await React.act(async () => (button as HTMLButtonElement).click());
}
function input(): HqHistoricalBaselineSave {
  const baseline = emptyHqHistoricalBaseline();
  const months = editableHqHistoryMonths(baseline.months);
  months[0].grossSales = {
    ...months[0].grossSales,
    value: "1000.00",
    status: "user_confirmed",
    coverage: "full_month",
    definitionVersion: HQ_HISTORY_DEFINITIONS.grossSales,
    sourceReference: "Manually entered 2026 figures",
  };
  return {
    year: 2026,
    expectedRevision: null,
    months,
    reason: "Updated manual 2026 monthly figures",
  };
}
function saved(value = input(), actor = 47): HqHistoricalBaseline {
  const timestamp = "2026-12-01T20:00:00.000Z";
  return {
    year: 2026,
    scope: "company",
    currency: "GBP",
    revision: 1,
    updatedAt: timestamp,
    updatedBy: actor,
    reason: value.reason,
    months: value.months.map((month, index) => ({
      ...month,
      grossSales: {
        ...month.grossSales,
        changedRevision: index === 0 ? 1 : null,
        updatedAt: index === 0 ? timestamp : null,
        updatedBy: index === 0 ? actor : null,
      },
      bookingCount: {
        ...month.bookingCount,
        changedRevision: null,
        updatedAt: null,
        updatedBy: null,
      },
      grossProfit: {
        ...month.grossProfit,
        changedRevision: null,
        updatedAt: null,
        updatedBy: null,
      },
    })),
  };
}
function comparisons(year = 2026, month = 11): HqComparisons {
  const calendar = createHqComparisonCalendar(
    { year, month },
    new Date("2028-01-01T12:00:00Z")
  );
  const money = {
    knownSum: "1500.00",
    coveredCount: 1,
    eligibleCount: 1,
    missingCount: 0,
    estimatedCount: 0,
    actualRecordedCount: 1,
  };
  return {
    status: "available",
    reason: null,
    input: { year, month },
    calculatedAt: "2028-01-01T12:00:00Z",
    source: {
      publishedVersion: 177,
      generationId: 192,
      observedFrom: "2028-01-01T10:00:00Z",
      observedTo: "2028-01-01T10:01:00Z",
      publishedAt: "2028-01-01T10:02:00Z",
      sourceAgeSeconds: 1,
      freshnessTargetSeconds: 900,
      stale: false,
      updateState: "idle",
    },
    periods: calendar.periods.map(p => ({
      ...p,
      status: "available",
      reason: null,
      totals: {
        bookingCount: 1,
        grossSales: { ...money },
        grossProfit: { ...money },
      },
      diagnostics: {
        undatedSourceCount: 0,
        cancelledCount: 0,
        pendingCount: 0,
        unsupportedCurrencyCount: 0,
        grossSalesExclusionCount: 0,
        excludedDemoSourceCount: 0,
        tombstoneSourceCount: 0,
      },
      observation: "reaches_period_end",
      historyCoverage: "unknown",
      warnings: [],
    })),
    comparisons: calendar.pairs.map(pair => ({
      ...pair,
      metrics: Object.fromEntries(
        ["grossSales", "grossProfit", "bookingCount"].map(metric => [
          metric,
          { delta: null, percent: null, status: "not_comparable", reasons: [] },
        ])
      ) as any,
    })),
    warnings: [],
  };
}
beforeEach(() => {
  dom = new HqDom();
  allowed = true;
  mock.calls = [];
  mock.comparisonProps = null;
  mock.editorProps = null;
  mock.mutate.mockReset();
  mock.cancelBaseline.mockReset();
  mock.cancelBaseline.mockResolvedValue(undefined);
  mock.cacheBaseline.mockReset();
  mock.reads = {
    comparisons: read(comparisons()),
    baseline: read(emptyHqHistoricalBaseline()),
    audit: read(),
  };
});
afterEach(async () => {
  await dom.destroy();
});

describe("commercial insight integration", () => {
  it("keeps all feature queries unmounted until requested", async () => {
    await render();
    expect(mock.calls).toHaveLength(0);
    expect(dom.text()).toContain("Compare weeks and months");
    expect(dom.text()).toContain("Enter or review 2026 figures");
  });
  it("admits the matching explicitly requested comparison and independently disables history", async () => {
    await render();
    await click("Compare weeks and months");
    expect(mock.comparisonProps.data?.input).toEqual({ year: 2026, month: 11 });
    expect(
      mock.calls.find(c => c.name === "comparisons")?.options.enabled
    ).toBe(true);
    expect(mock.calls.find(c => c.name === "baseline")?.options.enabled).toBe(
      false
    );
    expect(
      mock.calls.every(
        c => c.options.retry === false && c.options.trpc.abortOnUnmount === true
      )
    ).toBe(true);
  });
  it("loads manual history without Orbit and never seeds an empty replacement", async () => {
    await render({ published: false });
    await click("Enter or review 2026 figures");
    expect(mock.editorProps.baseline.revision).toBeNull();
    expect(mock.calls.find(c => c.name === "baseline")?.options.enabled).toBe(
      true
    );
    expect(
      mock.calls.find(c => c.name === "comparisons")?.options.enabled
    ).toBe(false);
    expect(mock.mutate).not.toHaveBeenCalled();
  });
  it("withholds mismatched or fetching comparison values", async () => {
    mock.reads.comparisons = read(comparisons(2026, 10));
    await render();
    await click("Compare weeks and months");
    expect(mock.comparisonProps.data).toBeUndefined();
    mock.reads.comparisons = { ...read(comparisons()), isFetching: true };
    await render();
    expect(mock.comparisonProps.data).toBeUndefined();
    expect(mock.comparisonProps.loading).toBe(true);
  });
  it("never substitutes empty history for malformed or failed saved data", async () => {
    mock.reads.baseline = {
      ...read({ year: 2026, months: [] }),
      error: new Error("PRIVATE SQL DETAIL"),
    };
    await render();
    await click("Enter or review 2026 figures");
    expect(mock.editorProps).toBeNull();
    expect(dom.text()).toContain("No empty replacement");
    expect(dom.text()).not.toContain("PRIVATE SQL DETAIL");
  });
  it("verifies successful save revision, actor, reason and exact editable values", async () => {
    mock.mutate.mockResolvedValue(saved());
    await render();
    await click("Enter or review 2026 figures");
    let result: unknown;
    await React.act(async () => {
      result = await mock.editorProps.onSave(input());
    });
    expect(result).toEqual(saved());
    expect(mock.editorProps.baseline.revision).toBe(1);
    expect(mock.mutate.mock.calls[0][0]).toEqual(input());
    expect(mock.mutate.mock.calls[0][0]).not.toHaveProperty("actorId");
    expect(mock.cancelBaseline).toHaveBeenCalledWith({ year: 2026 });
    expect(mock.cacheBaseline).toHaveBeenCalledWith({ year: 2026 }, saved());
    expect(mock.cancelBaseline.mock.invocationCallOrder[0]).toBeLessThan(
      mock.cacheBaseline.mock.invocationCallOrder[0]
    );
  });
  it("accepts numbers-only monthly drafts and makes the saved figures usable for 2027 comparisons", async () => {
    const { hqHistoryDraft, parseHqHistoryDraft } = await vi.importActual<
      typeof import("./HqHistoricalBaseline")
    >("./HqHistoricalBaseline");
    const baseline = emptyHqHistoricalBaseline();
    const draft = hqHistoryDraft(baseline);
    draft[0].grossSales.value = "1000";
    draft[0].bookingCount.value = "0";
    draft[0].grossProfit.value = "-40";
    const months = parseHqHistoryDraft(draft, baseline);
    expect(months).not.toBeNull();
    const payload: HqHistoricalBaselineSave = {
      year: 2026,
      expectedRevision: null,
      months: months!,
      reason: input().reason,
    };
    const result = saved(payload);
    for (const metric of [
      "grossSales",
      "bookingCount",
      "grossProfit",
    ] as const) {
      Object.assign(result.months[0][metric], {
        changedRevision: 1,
        updatedAt: result.updatedAt,
        updatedBy: 47,
      });
    }
    mock.mutate.mockResolvedValue(result);
    await render({ published: false });
    await click("Enter or review 2026 figures");
    let accepted: HqHistoricalBaseline | undefined;
    await React.act(async () => {
      accepted = await mock.editorProps.onSave(payload);
    });
    expect(accepted).toEqual(result);
    expect(mock.mutate).toHaveBeenCalledTimes(1);
    expect(mock.mutate.mock.calls[0][0]).not.toHaveProperty("actorId");
    const comparison = manualHqComparison(
      comparisons(2027, 1),
      result,
      2027,
      1
    )!;
    expect(comparison.metrics.grossSales.delta).toBe("500.00");
    expect(comparison.metrics.bookingCount.delta).toBe("1");
    expect(comparison.metrics.grossProfit.delta).toBe("1540.00");
    expect(result.months[1]).toEqual(baseline.months[1]);
  });
  it("rejects a successful transport containing different saved values", async () => {
    const wrong = saved();
    wrong.months[0].grossSales.value = "9999.00";
    mock.mutate.mockResolvedValue(wrong);
    await render();
    await click("Enter or review 2026 figures");
    await expect(mock.editorProps.onSave(input())).rejects.toMatchObject({
      code: "SAVE_UNAVAILABLE",
    });
    expect(mock.editorProps.baseline.revision).toBeNull();
    expect(mock.cacheBaseline).not.toHaveBeenCalled();
    expect(mock.cancelBaseline).not.toHaveBeenCalled();
  });
  it("rejects late saves after actor authority is lost", async () => {
    let finish!: (v: HqHistoricalBaseline) => void;
    mock.mutate.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    await render();
    await click("Enter or review 2026 figures");
    const promise = mock.editorProps.onSave(input());
    const rejection = expect(promise).rejects.toMatchObject({
      code: "SAVE_UNAVAILABLE",
    });
    allowed = false;
    finish(saved());
    await React.act(async () => {
      await rejection;
    });
    expect(mock.editorProps.baseline.revision).toBeNull();
    expect(mock.cacheBaseline).not.toHaveBeenCalled();
    expect(mock.cancelBaseline).not.toHaveBeenCalled();
  });
  it("rechecks authority after cancellation before publishing saved values to the overview", async () => {
    let finish!: () => void;
    mock.cancelBaseline.mockImplementation(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    mock.mutate.mockResolvedValue(saved());
    await render();
    await click("Enter or review 2026 figures");
    const promise = mock.editorProps.onSave(input());
    const rejection = expect(promise).rejects.toMatchObject({
      code: "SAVE_UNAVAILABLE",
    });
    await React.act(async () => {
      await Promise.resolve();
    });
    expect(mock.cancelBaseline).toHaveBeenCalledWith({ year: 2026 });
    expect(mock.cacheBaseline).not.toHaveBeenCalled();
    allowed = false;
    await React.act(async () => {
      finish();
      await rejection;
    });
    expect(mock.cacheBaseline).not.toHaveBeenCalled();
    expect(mock.editorProps.baseline.revision).toBeNull();
  });
  it.each(["actor", "revision", "reason"])(
    "never updates the overview cache from an unverified save %s",
    async kind => {
      const result = saved();
      if (kind === "actor") result.updatedBy = 48;
      if (kind === "revision") result.revision = 2;
      if (kind === "reason") result.reason = "Different saved reason";
      mock.mutate.mockResolvedValue(result);
      await render();
      await click("Enter or review 2026 figures");
      await expect(mock.editorProps.onSave(input())).rejects.toMatchObject({
        code: "SAVE_UNAVAILABLE",
      });
      expect(mock.cacheBaseline).not.toHaveBeenCalled();
      expect(mock.cancelBaseline).not.toHaveBeenCalled();
    }
  );
  it("remounts feature state and abandons in-flight callbacks for a new authority key", async () => {
    let finish!: (v: HqHistoricalBaseline) => void;
    mock.mutate.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    await render();
    await click("Enter or review 2026 figures");
    const promise = mock.editorProps.onSave(input());
    const rejection = expect(promise).rejects.toMatchObject({
      code: "SAVE_UNAVAILABLE",
    });
    await render({ authorityKey: "different-boundary" });
    finish(saved());
    await React.act(async () => {
      await rejection;
    });
    expect(dom.container.querySelector("[data-history-editor]")).toBeNull();
    expect(mock.mutate).toHaveBeenCalledTimes(1);
  });
  it("keeps the fixed 2026 editor while the selected actuals period changes", async () => {
    await render();
    await click("Enter or review 2026 figures");
    const baseline = mock.editorProps.baseline;
    await render({ year: 2027, month: 2 });
    expect(mock.editorProps.baseline).toEqual(baseline);
    expect(
      mock.calls
        .filter(c => c.name === "baseline")
        .every(c => (c.input as any).year === 2026)
    ).toBe(true);
    expect(dom.text()).toContain("Compare with manual 2026 baseline");
  });
  it("retains the initial explicit manual selection without treating it as an Orbit fallback", async () => {
    mock.reads.comparisons = read(comparisons(2027, 1));
    mock.reads.baseline = read(saved());
    await render({ year: 2027, month: 1 });
    await click("Compare with manual 2026 baseline");
    expect(dom.text()).toContain(
      "2027 versus your manually entered 2026 baseline"
    );
    expect(dom.text()).toContain("£500.00");
    expect(dom.text()).toContain("Manual values are never added");
    expect(dom.text()).toContain("No historical value entered");
  });
  it("withholds manual arithmetic for failed baseline refresh and unsupported source scope", async () => {
    const source = comparisons(2027, 1);
    source.periods.forEach(p => {
      if (p.diagnostics) p.diagnostics.unsupportedCurrencyCount = 1;
    });
    const result = manualHqComparison(source, saved(), 2027, 1)!;
    expect(result.metrics.grossSales.delta).toBeNull();
    expect(result.metrics.grossSales.reasons).toContain(
      "basis_or_scope_not_compatible"
    );
    expect(manualHqComparison(source, saved(), 2026, 1)).toBeNull();
    expect(
      manualHqComparison(
        { ...source, input: { year: 2027, month: 2 } },
        saved(),
        2027,
        1
      )
    ).toBeNull();
  });
});
