// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HqDom } from "./hq-test-support";
import {
  HqHistoricalBaseline,
  HQ_HISTORY_LABELS,
  type HqHistoricalBaselineProps,
} from "./HqHistoricalBaseline";
import {
  emptyHqHistoricalBaseline,
  HQ_HISTORY_METRICS,
  type HqHistoricalBaseline as Baseline,
} from "@shared/management-hq-history";
let dom: HqDom, props: HqHistoricalBaselineProps;
async function render(patch: Partial<HqHistoricalBaselineProps> = {}) {
  props = { ...props, ...patch };
  await dom.render(React.createElement(HqHistoricalBaseline, props));
}
async function dirty(value = "100") {
  await dom.field(HQ_HISTORY_LABELS.grossSales, value);
  await dom.field(
    "Month source reference",
    "Legacy sales report, January sheet"
  );
  await dom.field(
    "Baseline reason for change",
    "Reviewed original monthly source"
  );
}
const field = (label: string) =>
  document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
function saved(
  input: Parameters<HqHistoricalBaselineProps["onSave"]>[0]
): Baseline {
  const b = emptyHqHistoricalBaseline();
  Object.assign(b, {
    revision: (input.expectedRevision ?? 0) + 1,
    reason: input.reason,
    updatedAt: "2026-12-01T19:00:00.000Z",
    updatedBy: 47,
  });
  b.months = input.months.map(month => ({
    ...month,
    ...Object.fromEntries(
      HQ_HISTORY_METRICS.map(metric => [
        metric,
        {
          ...month[metric],
          changedRevision: b.revision,
          updatedAt: b.updatedAt,
          updatedBy: 47,
        },
      ])
    ),
  })) as Baseline["months"];
  return b;
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  dom = new HqDom();
  props = {
    baseline: emptyHqHistoricalBaseline(),
    actorId: 47,
    onSave: vi.fn(async input => saved(input)),
    onReload: vi.fn(async () => emptyHqHistoricalBaseline()),
    onHistory: vi.fn(),
  };
});
afterEach(async () => {
  await dom.destroy();
});
describe("succinct manual historical baseline editor", () => {
  it("starts empty without autosave; one selected month and 3 visible value fields", async () => {
    await render();
    expect(props.onSave).not.toHaveBeenCalled();
    expect(dom.button("Save manual baseline").disabled).toBe(true);
    for (const metric of HQ_HISTORY_METRICS)
      expect(field(HQ_HISTORY_LABELS[metric]).value).toBe("");
    expect(
      document
        .querySelector('select[aria-label="Edit baseline month"]')
        ?.querySelectorAll("option")
    ).toHaveLength(12);
    expect(document.querySelectorAll("details")[0].open).toBe(false);
    expect(dom.text()).toContain("not Orbit verified");
    expect(dom.text()).toContain("Booking gross profit is not company income");
  });
  it("requires source reference and mandatory reason; exact money normalization without provenance payload", async () => {
    await render();
    await dom.field(HQ_HISTORY_LABELS.grossSales, "100.5");
    expect(dom.button("Save manual baseline").disabled).toBe(true);
    await dom.field("Month source reference", "Legacy January");
    expect(dom.button("Save manual baseline").disabled).toBe(true);
    await dom.field("Baseline reason for change", "Reviewed source");
    await dom.click("Save manual baseline");
    const input = vi.mocked(props.onSave).mock.calls[0][0];
    expect(input).toMatchObject({ year: 2026, expectedRevision: null });
    expect(input.months[0]).toMatchObject({
      month: 1,
      grossSales: {
        value: "100.50",
        status: "provisional",
        coverage: "unknown",
      },
    });
    expect(input).not.toHaveProperty("actorId");
    expect(input.months[0].grossSales).not.toHaveProperty("updatedBy");
  });
  it("preserves explicit zero and signed profit without changing blank count to zero", async () => {
    await render();
    await dirty("0");
    await dom.field(HQ_HISTORY_LABELS.grossProfit, "-12.5");
    await dom.click("Save manual baseline");
    const m = vi.mocked(props.onSave).mock.calls[0][0].months[0];
    expect(m.grossSales.value).toBe("0.00");
    expect(m.grossProfit.value).toBe("-12.50");
    expect(m.bookingCount.value).toBeNull();
  });
  it.each(["-1", "1.001", "1e2", "NaN", "01", "1000000000000000"])(
    "invalid sales never enables save: %s",
    async value => {
      await render();
      await dirty(value);
      expect(dom.button("Save manual baseline").disabled).toBe(true);
    }
  );
  it.each(["-1", "0.1", "9007199254740992"])(
    "invalid whole count: %s",
    async value => {
      await render();
      await dirty();
      await dom.field(HQ_HISTORY_LABELS.bookingCount, value);
      expect(dom.button("Save manual baseline").disabled).toBe(true);
    }
  );
  it("shared month settings apply to entered values only, with separate missing metrics", async () => {
    await render();
    await dirty();
    await dom.field("Month confirmation", "user_confirmed");
    await dom.field("Month coverage", "full_month");
    await dom.field("Month definition basis", "match");
    await dom.click("Save manual baseline");
    const m = vi.mocked(props.onSave).mock.calls[0][0].months[0];
    expect(m.grossSales).toMatchObject({
      status: "user_confirmed",
      coverage: "full_month",
      definitionVersion: "active-gbp-gross-sales-v1",
    });
    expect(m.grossProfit).toMatchObject({
      value: null,
      status: "missing",
      coverage: "missing",
      definitionVersion: "basis_unknown",
    });
  });
  it("per-metric exceptions preserve independent coverage and known date validation", async () => {
    await render();
    await dirty();
    await dom.field(HQ_HISTORY_LABELS.grossProfit, "-10");
    await dom.field("Month coverage", "full_month");
    await dom.field("grossProfit coverage", "partial_month");
    await dom.field("grossProfit covered from", "2026-01-03");
    expect(dom.button("Save manual baseline").disabled).toBe(true);
    await dom.field("grossProfit covered to exclusive", "2026-01-20");
    await dom.click("Save manual baseline");
    const m = vi.mocked(props.onSave).mock.calls[0][0].months[0];
    expect(m.grossSales.coverage).toBe("full_month");
    expect(m.grossProfit.coverage).toBe("partial_month");
  });
  it("month navigation retains each draft without fabricating other months", async () => {
    await render();
    await dirty("100");
    await dom.field("Edit baseline month", "1");
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("");
    await dom.field(HQ_HISTORY_LABELS.grossSales, "200");
    await dom.field("Month source reference", "February report");
    await dom.field("Edit baseline month", "0");
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("100");
    await dom.click("Save manual baseline");
    const months = vi.mocked(props.onSave).mock.calls[0][0].months;
    expect(months[0].grossSales.value).toBe("100.00");
    expect(months[1].grossSales.value).toBe("200.00");
    expect(months[2].grossSales.value).toBeNull();
  });
  it("clearing saved amount creates a withdrawal, keeping audit reference", async () => {
    const initial = saved({
      year: 2026,
      expectedRevision: null,
      months: emptyHqHistoricalBaseline().months.map(m => {
        const {
          changedRevision: _r,
          updatedAt: _a,
          updatedBy: _b,
          ...sales
        } = m.grossSales;
        return {
          month: m.month,
          grossSales: sales,
          bookingCount: { ...m.bookingCount },
          grossProfit: { ...m.grossProfit },
        };
      }) as never,
      reason: "First source",
    });
    Object.assign(initial.months[0].grossSales, {
      value: "100.00",
      status: "provisional",
      coverage: "unknown",
      sourceReference: "January legacy",
    });
    await render({ baseline: initial });
    await dom.field(HQ_HISTORY_LABELS.grossSales, "");
    await dom.field("Baseline reason for change", "Withdraw mistaken figure");
    await dom.click("Save manual baseline");
    expect(
      vi.mocked(props.onSave).mock.calls[0][0].months[0].grossSales
    ).toMatchObject({
      value: null,
      status: "withdrawn",
      coverage: "missing",
      sourceReference: "January legacy",
    });
  });
  it("retains draft and sanitizes save/reload failure messages", async () => {
    await render({
      onSave: vi.fn(async () => {
        throw Error("SECRET");
      }),
      onReload: vi.fn(async () => {
        throw Error("SECRET");
      }),
    });
    await dirty("250");
    await dom.click("Save manual baseline");
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("250");
    expect(dom.text()).toContain("Your draft is retained");
    expect(dom.text()).not.toContain("SECRET");
    await dom.click("Reload saved baseline (discard draft)");
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("250");
  });
  it.each(["REVISION_CONFLICT", "CONFLICT"])(
    "conflict %s blocks overwrite until explicit reload",
    async code => {
      const latest = emptyHqHistoricalBaseline();
      Object.assign(latest, {
        revision: 5,
        updatedBy: 47,
        updatedAt: "2026-12-01T19:00:00.000Z",
        reason: "Existing source revision",
      });
      await render({
        onSave: vi.fn(async () => {
          throw { code };
        }),
        onReload: vi.fn(async () => latest),
      });
      await dirty();
      await dom.click("Save manual baseline");
      expect(dom.button("Save manual baseline").disabled).toBe(true);
      expect(dom.text()).toContain(
        "Your draft is retained and has not overwritten it"
      );
      expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("100");
      await dom.click("Reload saved baseline (discard draft)");
      expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("");
      expect(dom.text()).toContain("Saved revision 5");
    }
  );
  it("props/comparison refetch does not reset draft; actor or authority transition resets and ignores old response", async () => {
    const hold = deferred<Baseline>();
    await render({ onSave: vi.fn(() => hold.promise) });
    await dirty("400");
    await render({ baseline: { ...emptyHqHistoricalBaseline(), revision: 7 } });
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("400");
    await dom.click("Save manual baseline");
    await render({ actorId: 48, baseline: emptyHqHistoricalBaseline() });
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("");
    await act(async () =>
      hold.resolve({ ...emptyHqHistoricalBaseline(), revision: 8 })
    );
    expect(dom.text()).not.toContain("revision 8");
    await dirty("100");
    await render({ authorityKey: "new-access" });
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("");
  });
  it("single in-flight save, success adopts revision and clears dirty state", async () => {
    const hold = deferred<Baseline>();
    await render({ onSave: vi.fn(() => hold.promise) });
    await dirty();
    await act(async () => {
      dom.button("Save manual baseline").click();
      dom.button("Save manual baseline").click();
    });
    expect(props.onSave).toHaveBeenCalledOnce();
    const input = vi.mocked(props.onSave).mock.calls[0][0];
    await act(async () => hold.resolve(saved(input)));
    expect(dom.button("Save manual baseline").disabled).toBe(true);
    expect(dom.text()).toContain("Manual baseline saved as revision 1");
  });
  it("separate per-metric subtotals never claim annual complete with missing/partial months", async () => {
    await render();
    expect(dom.text()).toContain("Entered-month subtotal: 0 of 12 months");
    expect(dom.text()).not.toContain("Full-year user-attested");
  });
  it("history is explicitly loaded; its failures never destroy the draft", async () => {
    await render({ historyError: true });
    await dirty();
    expect(props.onHistory).not.toHaveBeenCalled();
    await dom.click("Show baseline revision history");
    expect(props.onHistory).toHaveBeenCalledWith(1);
    expect(dom.text()).toContain("Baseline history is unavailable");
    expect(dom.button("Save manual baseline").disabled).toBe(false);
  });
});
