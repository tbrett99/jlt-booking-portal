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
  editableHqHistoryMonths,
  emptyHqHistoricalBaseline,
  hqHistoricalBaselineSchema,
  hqHistoryClientSaveSchema,
  HQ_HISTORY_DEFINITIONS,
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
function legacy() {
  const b = saved({
    year: 2026,
    expectedRevision: null,
    months: editableHqHistoryMonths(emptyHqHistoricalBaseline().months),
    reason: "Previous manual entries",
  });
  Object.assign(b.months[0].grossSales, {
    value: "100.00",
    status: "provisional",
    coverage: "partial_month",
    coveredFrom: "2026-01-03",
    coveredToExclusive: "2026-01-20",
    sourceReference: "January legacy",
    note: "Only part of January is known",
  });
  Object.assign(b.months[0].grossProfit, {
    value: "-5.00",
    status: "provisional",
    coverage: "unknown",
    sourceReference: "Earlier estimate",
    note: "Legacy basis",
  });
  Object.assign(b.months[3].bookingCount, {
    value: 12,
    status: "user_confirmed",
    coverage: "full_month",
    definitionVersion: HQ_HISTORY_DEFINITIONS.bookingCount,
    sourceReference: "Earlier April entry",
    note: "Saved previously",
  });
  expect(hqHistoricalBaselineSchema.safeParse(b).success).toBe(true);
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
describe("simple manual historical figures editor", () => {
  it("just enter one metric and Save figures, with no other fields required", async () => {
    await render();
    await dom.field(HQ_HISTORY_LABELS.grossSales, "100.5");
    expect(dom.button("Save figures").disabled).toBe(false);
    await dom.click("Save figures");
    const input = vi.mocked(props.onSave).mock.calls[0][0];
    expect(input).toMatchObject({
      year: 2026,
      expectedRevision: null,
      reason: "Updated manual 2026 monthly figures",
    });
    expect(input.months[0].grossSales).toMatchObject({
      value: "100.50",
      sourceReference: "Manually entered 2026 figures",
      status: "user_confirmed",
      coverage: "full_month",
      definitionVersion: "active-gbp-gross-sales-v1",
      coveredFrom: null,
      coveredToExclusive: null,
      note: "",
    });
    expect(hqHistoryClientSaveSchema.safeParse(input).success).toBe(true);
    expect(input).not.toHaveProperty("actorId");
    expect(input).not.toHaveProperty("updatedAt");
    for (const month of input.months)
      for (const metric of HQ_HISTORY_METRICS) {
        expect(month[metric]).not.toHaveProperty("updatedBy");
        expect(month[metric]).not.toHaveProperty("updatedAt");
        expect(month[metric]).not.toHaveProperty("changedRevision");
      }
    expect(document.querySelectorAll("input")).toHaveLength(3);
    expect(document.querySelectorAll("textarea")).toHaveLength(0);
    expect(document.querySelectorAll("select")).toHaveLength(1);
    expect(dom.text()).toContain("Your 2026 figures");
    expect(dom.text()).toContain("Figures saved.");
  });
  it("starts empty without autosave; only month and three value controls, no metadata controls even in history", async () => {
    await render();
    expect(props.onSave).not.toHaveBeenCalled();
    expect(dom.button("Save figures").disabled).toBe(true);
    for (const metric of HQ_HISTORY_METRICS)
      expect(field(HQ_HISTORY_LABELS[metric]).value).toBe("");
    expect(
      field("Edit baseline month").querySelectorAll("option")
    ).toHaveLength(12);
    expect(document.querySelectorAll("input")).toHaveLength(3);
    expect(document.querySelectorAll("textarea")).toHaveLength(0);
    expect(document.querySelectorAll("select")).toHaveLength(1);
    expect(dom.button("Change history").getAttribute("aria-expanded")).toBe(
      "false"
    );
    expect(dom.text()).toContain(
      "Enter monthly totals. Leave unknown figures blank. These figures stay separate from Orbit."
    );
    expect(dom.text()).not.toMatch(
      /attest|source reference|definition basis|confirmation|reason for change/i
    );
    await dom.click("Change history");
    expect(document.querySelectorAll("input")).toHaveLength(3);
    expect(document.querySelectorAll("textarea")).toHaveLength(0);
    expect(document.querySelectorAll("select")).toHaveLength(1);
  });
  it.each(HQ_HISTORY_METRICS)(
    "can save just %s with automatic manual metadata",
    async metric => {
      await render();
      await dom.field(
        HQ_HISTORY_LABELS[metric],
        metric === "grossProfit" ? "-10" : "10"
      );
      await dom.click("Save figures");
      const input = vi.mocked(props.onSave).mock.calls[0][0];
      expect(input.months[0][metric]).toMatchObject({
        value:
          metric === "bookingCount"
            ? 10
            : metric === "grossProfit"
              ? "-10.00"
              : "10.00",
        source: "manual_legacy",
        sourceReference: "Manually entered 2026 figures",
        status: "user_confirmed",
        coverage: "full_month",
        definitionVersion: HQ_HISTORY_DEFINITIONS[metric],
      });
      const empty = editableHqHistoryMonths(emptyHqHistoricalBaseline().months);
      for (const other of HQ_HISTORY_METRICS)
        if (other !== metric)
          expect(input.months[0][other]).toEqual(empty[0][other]);
      expect(input.months.slice(1)).toEqual(empty.slice(1));
    }
  );
  it("preserves explicit zero and signed profit without changing blank count to zero", async () => {
    await render();
    await dirty("0");
    await dom.field(HQ_HISTORY_LABELS.grossProfit, "-12.5");
    await dom.click("Save figures");
    const m = vi.mocked(props.onSave).mock.calls[0][0].months[0];
    expect(m.grossSales.value).toBe("0.00");
    expect(m.grossProfit.value).toBe("-12.50");
    expect(m.bookingCount.value).toBeNull();
  });
  it.each([
    "-1",
    "1.001",
    "1e2",
    "NaN",
    "01",
    "1000000000000000",
    "1,23.50",
    "12,34,567",
    "0,123",
    "1,234.567",
    "££12",
    "1 234",
    "1,234,",
  ])(
    "invalid sales never enables save and shows a short field error: %s",
    async value => {
      await render();
      await dirty(value);
      expect(dom.button("Save figures").disabled).toBe(true);
      expect(
        field(HQ_HISTORY_LABELS.grossSales).getAttribute("aria-invalid")
      ).toBe("true");
      expect(dom.text()).toContain(
        "Gross sales: enter a non-negative amount with up to 2 decimals."
      );
      expect(dom.text()).not.toMatch(
        /months ·|sourceReference|definitionVersion|invalid_format/i
      );
      expect(props.onSave).not.toHaveBeenCalled();
    }
  );
  it.each(["-1", "0.1", "9007199254740992", "1,23", "£123", "1e2", "01"])(
    "invalid whole count gets a field-specific error: %s",
    async value => {
      await render();
      await dirty();
      await dom.field(HQ_HISTORY_LABELS.bookingCount, value);
      expect(dom.button("Save figures").disabled).toBe(true);
      expect(dom.text()).toContain(
        "Active bookings: enter a whole non-negative number."
      );
    }
  );
  it.each(["£1,234.50", "1,234.50", " 1234.5 "])(
    "accepts friendly exact money: %s",
    async value => {
      await render();
      await dirty(value);
      await dom.click("Save figures");
      expect(
        vi.mocked(props.onSave).mock.calls[0][0].months[0].grossSales.value
      ).toBe("1234.50");
    }
  );
  it("supports exact maximum bounds, grouped count, signed currency and negative zero", async () => {
    await render();
    await dirty("999,999,999,999,999.99");
    await dom.field(HQ_HISTORY_LABELS.bookingCount, "9,007,199,254,740,991");
    await dom.field(HQ_HISTORY_LABELS.grossProfit, "-£1,234.5");
    await dom.click("Save figures");
    const m = vi.mocked(props.onSave).mock.calls[0][0].months[0];
    expect(m.grossSales.value).toBe("999999999999999.99");
    expect(m.bookingCount.value).toBe(Number.MAX_SAFE_INTEGER);
    expect(m.grossProfit.value).toBe("-1234.50");
    await dom.field(HQ_HISTORY_LABELS.grossProfit, "-0");
    await dom.click("Save figures");
    expect(
      vi.mocked(props.onSave).mock.calls[1][0].months[0].grossProfit.value
    ).toBe("0.00");
  });
  it("preserves exact editable metadata and figures for unchanged cells and every untouched month", async () => {
    const initial = legacy();
    const expected = editableHqHistoryMonths(initial.months);
    await render({ baseline: initial });
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("100.00");
    await dom.field(HQ_HISTORY_LABELS.grossSales, "£100");
    expect(dom.button("Save figures").disabled).toBe(true);
    await dom.field(HQ_HISTORY_LABELS.bookingCount, "0");
    await dom.click("Save figures");
    const input = vi.mocked(props.onSave).mock.calls[0][0];
    expect(input.expectedRevision).toBe(1);
    expect(input.months[0].grossSales).toEqual(expected[0].grossSales);
    expect(input.months[0].grossProfit).toEqual(expected[0].grossProfit);
    expect(input.months.slice(1)).toEqual(expected.slice(1));
    expect(input.months[0].bookingCount.value).toBe(0);
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("100.00");
    await dom.field("Edit baseline month", "3");
    expect(field(HQ_HISTORY_LABELS.bookingCount).value).toBe("12");
  });
  it("only genuinely changed values get manual defaults, clearing legacy partial dates and not claiming a report", async () => {
    await render({ baseline: legacy() });
    await dirty("101");
    await dom.click("Save figures");
    expect(
      vi.mocked(props.onSave).mock.calls[0][0].months[0].grossSales
    ).toMatchObject({
      value: "101.00",
      status: "user_confirmed",
      coverage: "full_month",
      sourceReference: "Manually entered 2026 figures",
      note: "",
      coveredFrom: null,
      coveredToExclusive: null,
      definitionVersion: HQ_HISTORY_DEFINITIONS.grossSales,
    });
  });
  it("reverting an edit does not upgrade metadata when another month is saved", async () => {
    const initial = legacy();
    await render({ baseline: initial });
    await dirty("999");
    await dirty("100.0");
    await dom.field("Edit baseline month", "1");
    await dom.field(HQ_HISTORY_LABELS.bookingCount, "2");
    await dom.click("Save figures");
    expect(vi.mocked(props.onSave).mock.calls[0][0].months[0]).toEqual(
      editableHqHistoryMonths(initial.months)[0]
    );
  });
  it("month navigation retains each draft without fabricating other months", async () => {
    await render();
    await dirty("100");
    await dom.field("Edit baseline month", "1");
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("");
    await dom.field(HQ_HISTORY_LABELS.grossSales, "200");
    await dom.field("Edit baseline month", "0");
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("100");
    await dom.click("Save figures");
    const months = vi.mocked(props.onSave).mock.calls[0][0].months;
    expect(months[0].grossSales.value).toBe("100.00");
    expect(months[1].grossSales.value).toBe("200.00");
    expect(months[2].grossSales.value).toBeNull();
  });
  it("invalid input in another month still prevents saving all drafts", async () => {
    await render();
    await dirty("1,23");
    await dom.field("Edit baseline month", "1");
    await dirty("100");
    expect(dom.button("Save figures").disabled).toBe(true);
    expect(dom.text()).toContain("January: Gross sales:");
    await dom.field("Edit baseline month", "0");
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("1,23");
  });
  it("clearing saved amount creates a withdrawal, keeping useful existing reference and blank cells exact", async () => {
    const initial = legacy();
    Object.assign(initial.months[5].grossSales, {
      status: "withdrawn",
      sourceReference: "Withdrawn earlier",
      note: "Old correction",
    });
    await render({ baseline: initial });
    await dom.field(HQ_HISTORY_LABELS.grossSales, "");
    await dom.click("Save figures");
    const input = vi.mocked(props.onSave).mock.calls[0][0];
    expect(input.months[0].grossSales).toEqual({
      ...editableHqHistoryMonths(initial.months)[0].grossSales,
      value: null,
      status: "withdrawn",
      coverage: "missing",
      coveredFrom: null,
      coveredToExclusive: null,
    });
    expect(input.months[5]).toEqual(editableHqHistoryMonths(initial.months)[5]);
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
    await dom.click("Save figures");
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("250");
    expect(dom.text()).toContain("Your draft is retained");
    expect(dom.text()).not.toContain("SECRET");
    await dom.click("Reload saved figures (discard draft)");
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("250");
    expect(dom.text()).not.toContain("SECRET");
    expect(dom.button("Save figures").disabled).toBe(false);
  });
  it.each([
    { code: "REVISION_CONFLICT" },
    { code: "CONFLICT" },
    { data: { code: "CONFLICT" } },
  ])(
    "conflict %j blocks overwrite until explicit reload and next save uses latest CAS revision",
    async error => {
      const latest = {
        ...emptyHqHistoricalBaseline(),
        revision: 5,
        updatedBy: 47,
        updatedAt: "2026-12-01T19:00:00.000Z",
        reason: "Existing revision",
      };
      const onSave = vi
        .fn<HqHistoricalBaselineProps["onSave"]>()
        .mockRejectedValueOnce(error)
        .mockImplementation(async input => saved(input));
      await render({ onSave, onReload: vi.fn(async () => latest) });
      await dirty();
      await dom.click("Save figures");
      expect(dom.button("Save figures").disabled).toBe(true);
      expect(dom.text()).toContain(
        "Your draft is retained and has not overwritten it"
      );
      expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("100");
      await dirty("200");
      expect(dom.button("Save figures").disabled).toBe(true);
      await dom.click("Reload saved figures (discard draft)");
      expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("");
      await dirty("300");
      await dom.click("Save figures");
      expect(onSave.mock.calls[1][0].expectedRevision).toBe(5);
    }
  );
  it.each(["actor", "authority"])(
    "refetch does not reset draft; %s change remounts and ignores the old save response",
    async kind => {
      const hold = deferred<Baseline>();
      await render({ onSave: vi.fn(() => hold.promise) });
      await dirty("400");
      await render({
        baseline: { ...emptyHqHistoricalBaseline(), revision: 7 },
      });
      expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("400");
      await dom.click("Save figures");
      expect(
        vi.mocked(props.onSave).mock.calls[0][0].expectedRevision
      ).toBeNull();
      await render({
        ...(kind === "actor"
          ? { actorId: 48 }
          : { authorityKey: "new-access" }),
        baseline: emptyHqHistoricalBaseline(),
      });
      expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("");
      await dirty("200");
      await act(async () =>
        hold.resolve(saved(vi.mocked(props.onSave).mock.calls[0][0]))
      );
      expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("200");
      expect(dom.text()).not.toContain("Figures saved.");
      expect(dom.button("Save figures").disabled).toBe(false);
    }
  );
  it("ignores a reload response after authority remount", async () => {
    const hold = deferred<Baseline>();
    await render({ onReload: vi.fn(() => hold.promise) });
    await dirty("300");
    await dom.click("Reload saved figures (discard draft)");
    await render({ authorityKey: "new-access" });
    await dirty("200");
    await act(async () => hold.resolve(legacy()));
    expect(field(HQ_HISTORY_LABELS.grossSales).value).toBe("200");
    expect(dom.text()).not.toContain("previous draft was discarded");
  });
  it("unmount abandons pending save; fresh mount uses persisted baseline instead of stale draft", async () => {
    const hold = deferred<Baseline>();
    await render({ onSave: vi.fn(() => hold.promise) });
    await dirty("100");
    await dom.click("Save figures");
    const input = vi.mocked(props.onSave).mock.calls[0][0];
    await dom.destroy();
    dom = new HqDom();
    await render({ baseline: legacy() });
    await act(async () => hold.resolve(saved(input)));
    expect(field(HQ_HISTORY_LABELS.grossProfit).value).toBe("-5.00");
    expect(dom.text()).not.toContain("Figures saved.");
    expect(dom.button("Save figures").disabled).toBe(true);
  });
  it("single in-flight save blocks double submit and reload, success adopts revision and saved amounts", async () => {
    const hold = deferred<Baseline>();
    await render({ onSave: vi.fn(() => hold.promise) });
    await dirty();
    await act(async () => {
      dom.button("Save figures").click();
      dom.button("Save figures").click();
      dom.button("Reload saved figures (discard draft)").click();
    });
    expect(props.onSave).toHaveBeenCalledOnce();
    expect(props.onReload).not.toHaveBeenCalled();
    const input = vi.mocked(props.onSave).mock.calls[0][0];
    await act(async () => hold.resolve(saved(input)));
    expect(dom.button("Save figures").disabled).toBe(true);
    expect(dom.text()).toContain("Figures saved.");
    expect(dom.text()).toContain("100.00 · 1 of 12 months");
    await dirty("200");
    expect(dom.button("Save figures").disabled).toBe(false);
  });
  it("honours parent saving state without sending a request", async () => {
    await render({ saving: true });
    expect(field(HQ_HISTORY_LABELS.grossSales).disabled).toBe(true);
    expect(dom.button("Save figures").disabled).toBe(true);
    expect(props.onSave).not.toHaveBeenCalled();
  });
  it("separate saved subtotals count only entered months and never invent a full year", async () => {
    await render({ baseline: legacy() });
    expect(dom.text()).toContain("Saved entered-month subtotals");
    expect(dom.text()).toContain("100.00 · 1 of 12 months");
    expect(dom.text()).toContain("-5.00 · 1 of 12 months");
    expect(dom.text()).not.toMatch(/full.year|attest|confirmed full matching/i);
    await dirty("999");
    expect(dom.text()).toContain("100.00 · 1 of 12 months");
  });
  it("history is explicitly loaded; failures never destroy the draft or show raw errors", async () => {
    await render({ historyError: true });
    await dirty();
    expect(props.onHistory).not.toHaveBeenCalled();
    await dom.click("Change history");
    expect(props.onHistory).toHaveBeenCalledWith(1);
    expect(dom.text()).toContain("Change history is unavailable");
    expect(dom.button("Save figures").disabled).toBe(false);
  });
  it("history displays server actor/time and read-only snapshots with explicit pagination", async () => {
    const entry = legacy();
    await render({
      history: {
        year: 2026,
        page: 2,
        pageSize: 25,
        entries: [
          {
            ...entry,
            revision: 1,
            reason: "Previous manual entries",
            updatedBy: 47,
            updatedAt: "2026-12-01T19:00:00.000Z",
          },
        ],
        hasMore: true,
      },
    });
    expect(dom.text()).not.toContain("Actor ID 47");
    await dom.click("Change history");
    expect(dom.text()).toContain("Actor ID 47");
    expect(dom.text()).toContain("2026-12-01T19:00:00.000Z (UTC)");
    expect(dom.text()).toContain("January legacy");
    expect(document.querySelectorAll("input")).toHaveLength(3);
    await dom.click("Older revisions");
    expect(props.onHistory).toHaveBeenLastCalledWith(3);
    await dom.click("Newer revisions");
    expect(props.onHistory).toHaveBeenLastCalledWith(1);
  });
});
