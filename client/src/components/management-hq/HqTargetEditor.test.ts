// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HqTargetEditor,
  HQ_TARGET_LABELS,
  parseHqTargetFields,
  type HqTargetEditorProps,
} from "./HqTargetEditor";
import {
  HQ_TARGET_METRICS,
  hqTargetMonthlyStatus,
} from "@shared/management-hq-targets";
import { HqDom, testPlan } from "./hq-test-support";
let dom: HqDom;
let props: HqTargetEditorProps;
async function render(patch: Partial<HqTargetEditorProps> = {}) {
  props = { ...props, ...patch };
  await dom.render(React.createElement(HqTargetEditor, props));
}
async function dirty(value = "100") {
  await dom.field(HQ_TARGET_LABELS.grossSales, value);
  await dom.field("Reason for change", "Owner reviewed planning update");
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
    plan: testPlan(),
    actorId: 47,
    onSave: vi.fn(async input => ({
      ...testPlan(input.year),
      annual: input.annual,
      months: input.months,
      revision: (input.expectedRevision ?? 0) + 1,
      updatedAt: "2026-11-28T18:00:00.000Z",
      updatedBy: 47,
      monthlyStatus: hqTargetMonthlyStatus(input.annual, input.months),
    })),
    onReload: vi.fn(async () => testPlan()),
    onHistory: vi.fn(),
  };
});
afterEach(async () => {
  await dom.destroy();
});
describe("manual target editor", () => {
  it("shows seven fields instead of a 91-field wall", async () => {
    await render();
    // The seven original metrics remain, plus the optional additive income field.
    expect(document.querySelectorAll("input").length).toBe(8);
    expect(document.querySelectorAll("select option").length).toBe(13);
  });
  it("starts with no autosave and blank values", async () => {
    await render();
    expect(props.onSave).not.toHaveBeenCalled();
    expect(dom.button("Save targets").disabled).toBe(true);
    expect(
      [...document.querySelectorAll("input")].every(node => node.value === "")
    ).toBe(true);
  });
  it("requires a changed draft even with a reason", async () => {
    await render();
    await dom.field("Reason for change", "Owner review");
    expect(dom.button("Save targets").disabled).toBe(true);
  });
  it("requires a reason with changed targets", async () => {
    await render();
    await dom.field(HQ_TARGET_LABELS.grossSales, "100");
    expect(dom.button("Save targets").disabled).toBe(true);
  });
  it("normalizes entered money exactly", async () => {
    await render();
    await dirty("100.5");
    await dom.click("Save targets");
    expect(props.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        annual: expect.objectContaining({ grossSales: "100.50" }),
      })
    );
  });
  it("blank remains null while zero is saved explicitly", async () => {
    await render();
    await dirty("0");
    await dom.click("Save targets");
    const input = vi.mocked(props.onSave).mock.calls[0][0];
    expect(input.annual.grossSales).toBe("0.00");
    expect(input.annual.grossProfit).toBeNull();
    expect(input.annual.bookingCount).toBeNull();
  });
  it("sends expected null revision for a new plan", async () => {
    await render();
    await dirty();
    await dom.click("Save targets");
    expect(props.onSave).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRevision: null, year: 2026 })
    );
  });
  it("sends saved revision without supplying actorId to RPC", async () => {
    props.plan.revision = 9;
    await render();
    await dirty();
    await dom.click("Save targets");
    const input = vi.mocked(props.onSave).mock.calls[0][0];
    expect(input.expectedRevision).toBe(9);
    expect(input).not.toHaveProperty("actorId");
  });
  it("does not divide annual targets into months", async () => {
    await render();
    await dirty("12000");
    await dom.field("Edit target period", "0");
    expect(
      (
        document.querySelector(
          `input[aria-label="${HQ_TARGET_LABELS.grossSales}"]`
        ) as HTMLInputElement
      ).value
    ).toBe("");
    await dom.click("Save targets");
    expect(
      vi
        .mocked(props.onSave)
        .mock.calls[0][0].months.every(month => month.grossSales === null)
    ).toBe(true);
  });
  it("retains separate manually entered monthly values", async () => {
    await render();
    await dirty("1000");
    await dom.field("Edit target period", "0");
    await dom.field(HQ_TARGET_LABELS.grossSales, "20");
    await dom.field("Edit target period", "1");
    await dom.field(HQ_TARGET_LABELS.grossSales, "30");
    await dom.field("Edit target period", "0");
    expect(
      (
        document.querySelector(
          `input[aria-label="${HQ_TARGET_LABELS.grossSales}"]`
        ) as HTMLInputElement
      ).value
    ).toBe("20");
    await dom.click("Save targets");
    const input = vi.mocked(props.onSave).mock.calls[0][0];
    expect(input.months[0].grossSales).toBe("20.00");
    expect(input.months[1].grossSales).toBe("30.00");
    expect(input.months[2].grossSales).toBeNull();
  });
  it("rejects monthly additive totals above annual", async () => {
    await render();
    await dirty("10");
    await dom.field("Edit target period", "0");
    await dom.field(HQ_TARGET_LABELS.grossSales, "11");
    expect(dom.button("Save targets").disabled).toBe(true);
  });
  it("rejects fully specified monthly totals that do not reconcile", async () => {
    props.plan.annual.grossSales = "100.00";
    props.plan.months.forEach(month => {
      month.grossSales = "0.00";
    });
    await render();
    await dirty("101");
    expect(dom.button("Save targets").disabled).toBe(true);
  });
  it("allows partial monthly plan without annual inference", async () => {
    await render();
    await dirty("100");
    await dom.field("Edit target period", "0");
    await dom.field(HQ_TARGET_LABELS.grossSales, "10");
    expect(dom.button("Save targets").disabled).toBe(false);
    expect(dom.text()).toContain("1/12 months specified");
  });
  it("does not sum monthly agent counts", async () => {
    await render();
    await dirty("100");
    await dom.field(HQ_TARGET_LABELS.bookingAgents, "1");
    await dom.field("Edit target period", "0");
    await dom.field(HQ_TARGET_LABELS.bookingAgents, "100");
    expect(dom.button("Save targets").disabled).toBe(false);
  });
  it.each(["-1", "1.001", "1e2", "NaN", "01", "1000000000000000.00"])(
    "rejects invalid money %s",
    async value => {
      await render();
      await dirty(value);
      expect(dom.button("Save targets").disabled).toBe(true);
    }
  );
  it.each(["-1", "1.5", "9007199254740992"])(
    "rejects invalid count %s",
    async value => {
      await render();
      await dirty();
      await dom.field(HQ_TARGET_LABELS.bookingCount, value);
      expect(dom.button("Save targets").disabled).toBe(true);
    }
  );
  it.each(["100.01", "-0.01", "101", "1.234"])(
    "rejects invalid percentage %s",
    async value => {
      await render();
      await dirty();
      await dom.field(HQ_TARGET_LABELS.grossMarginPct, value);
      expect(dom.button("Save targets").disabled).toBe(true);
    }
  );
  it.each(["0", "9.5", "100"])("accepts percentage %s", async value => {
    await render();
    await dirty();
    await dom.field(HQ_TARGET_LABELS.grossMarginPct, value);
    expect(dom.button("Save targets").disabled).toBe(false);
  });
  it("rejects unsafe reason control characters", async () => {
    await render();
    await dirty();
    await dom.field("Reason for change", "unsafe\nreason");
    expect(dom.button("Save targets").disabled).toBe(true);
  });
  it("enforces a conservative 280-character reason limit", async () => {
    await render();
    await dirty();
    await dom.field("Reason for change", "x".repeat(281));
    expect(dom.button("Save targets").disabled).toBe(true);
  });
  it("shows suggestions only for 2027 and never autosaves", async () => {
    await render({ plan: testPlan(2027) });
    await dom.click("Use unsaved 2027 planning suggestions");
    expect(props.onSave).not.toHaveBeenCalled();
    expect(dom.text()).toContain("Approximate 2027 planning suggestions");
    expect(dom.button("Save targets").disabled).toBe(true);
  });
  it("does not show suggestions for another year", async () => {
    await render();
    expect(dom.text()).not.toContain("Use unsaved 2027 planning suggestions");
  });
  it("retains draft on network failure", async () => {
    await render({
      onSave: vi.fn(async () => {
        throw new Error("SECRET NETWORK TOKEN");
      }),
    });
    await dirty("250");
    await dom.click("Save targets");
    expect(dom.text()).toContain("Your draft is retained");
    expect(dom.text()).not.toContain("SECRET NETWORK TOKEN");
    expect(
      (
        document.querySelector(
          `input[aria-label="${HQ_TARGET_LABELS.grossSales}"]`
        ) as HTMLInputElement
      ).value
    ).toBe("250");
    expect(dom.button("Save targets").disabled).toBe(false);
  });
  it("blocks overwrite after revision conflict", async () => {
    await render({
      onSave: vi.fn(async () => {
        throw { code: "REVISION_CONFLICT" };
      }),
    });
    await dirty();
    await dom.click("Save targets");
    expect(dom.text()).toContain("Your draft has not overwritten it");
    expect(dom.button("Save targets").disabled).toBe(true);
    expect(dom.text()).toContain("Reload saved targets");
  });
  it("reload explicitly discards conflict draft and adopts revision", async () => {
    const latest = { ...testPlan(), revision: 5 };
    latest.annual.grossSales = "200.00";
    await render({
      onSave: vi.fn(async () => {
        throw { code: "REVISION_CONFLICT" };
      }),
      onReload: vi.fn(async () => latest),
    });
    await dirty();
    await dom.click("Save targets");
    await dom.click("Reload saved targets (discard draft)");
    expect(dom.text()).toContain("Saved revision 5");
    expect(
      (
        document.querySelector(
          `input[aria-label="${HQ_TARGET_LABELS.grossSales}"]`
        ) as HTMLInputElement
      ).value
    ).toBe("200.00");
    expect(dom.button("Save targets").disabled).toBe(true);
  });
  it("retains draft if reload fails", async () => {
    await render({
      onReload: vi.fn(async () => {
        throw new Error("SECRET");
      }),
    });
    await dirty("300");
    await dom.click("Reload saved targets (discard draft)");
    expect(dom.text()).toContain("Your draft is retained");
    expect(dom.text()).not.toContain("SECRET");
  });
  it("double submit results in one mutation", async () => {
    const wait = deferred<any>();
    await render({ onSave: vi.fn(() => wait.promise) });
    await dirty();
    await act(async () => {
      dom.button("Save targets").click();
      dom.button("Save targets").click();
    });
    expect(props.onSave).toHaveBeenCalledOnce();
    await act(async () => wait.reject(new Error()));
  });
  it("a successful save resets dirty state and adopts returned revision", async () => {
    await render();
    await dirty();
    await dom.click("Save targets");
    expect(dom.text()).toContain("Targets saved as revision 1");
    expect(dom.button("Save targets").disabled).toBe(true);
    await dom.field(HQ_TARGET_LABELS.grossSales, "200");
    await dom.field("Reason for change", "Second review");
    await dom.click("Save targets");
    expect(vi.mocked(props.onSave).mock.calls[1][0].expectedRevision).toBe(1);
  });
  it("does not overwrite a dirty draft when plan props refetch", async () => {
    await render();
    await dirty("400");
    const changed = { ...testPlan(), revision: 7 };
    changed.annual.grossSales = "900.00";
    await render({ plan: changed });
    expect(
      (
        document.querySelector(
          `input[aria-label="${HQ_TARGET_LABELS.grossSales}"]`
        ) as HTMLInputElement
      ).value
    ).toBe("400");
  });
  it("loads history only on explicit action using one-based paging", async () => {
    await render();
    expect(props.onHistory).not.toHaveBeenCalled();
    await dom.click("Show saved revision history");
    expect(props.onHistory).toHaveBeenCalledWith(1);
  });
  it("shows revision reason, actor ID and date without people records", async () => {
    const history = {
      year: 2026,
      page: 1,
      pageSize: 25 as const,
      hasMore: true,
      entries: [
        {
          ...testPlan(),
          revision: 3,
          reason: "Owner approved",
          updatedBy: 47,
          updatedAt: "2026-11-28T18:00:00.000Z",
          actorName: "PRIVATE PERSON",
        },
      ],
    };
    await render({ history });
    await dom.click("Show saved revision history");
    expect(dom.text()).toContain("Revision 3 · Actor ID 47");
    expect(dom.text()).toContain("Owner approved");
    expect(dom.text()).not.toContain("PRIVATE PERSON");
    expect(dom.button("Previous revisions").disabled).toBe(true);
    await dom.click("Older revisions");
    expect(props.onHistory).toHaveBeenLastCalledWith(2);
  });
  it("isolates unavailable history without losing draft", async () => {
    await render({ historyError: true });
    await dirty();
    await dom.click("Show saved revision history");
    expect(dom.text()).toContain("Revision history is unavailable");
    expect(dom.button("Save targets").disabled).toBe(false);
  });
  it("shows history-specific loading", async () => {
    await render({ historyLoading: true });
    await dom.click("Show saved revision history");
    expect(dom.text()).toContain("Loading revision history");
  });
  it("editor selection can be keyboard-focused", async () => {
    await render();
    const select = document.querySelector("select")!;
    select.focus();
    expect(document.activeElement).toBe(select);
    expect(select.options[12].text).toBe("December");
  });
  it("parser keeps nullable metrics and zero distinct", () => {
    const fields = Object.fromEntries(
      HQ_TARGET_METRICS.map(metric => [metric, ""])
    ) as any;
    fields.grossSales = "0";
    fields.bookingCount = "0";
    expect(parseHqTargetFields(fields)).toEqual(
      expect.objectContaining({
        grossSales: "0.00",
        bookingCount: 0,
        grossProfit: null,
      })
    );
  });
});

describe("optional JLT income target editor", () => {
  it("labels the net GoCardless plus retained-share basis as income not profit and never autosaves", async () => {
    await render();
    expect(HQ_TARGET_LABELS.jltIncome).toBe(
      "JLT income after GoCardless VAT (£)"
    );
    expect(dom.text()).toContain(
      "GoCardless net of VAT + JLT retained 20% share. Income, not profit."
    );
    await dom.field(HQ_TARGET_LABELS.jltIncome, "12.34");
    expect(props.onSave).not.toHaveBeenCalled();
    expect(dom.button("Save targets").disabled).toBe(true);
  });

  it.each([1, 6, 12])(
    "opens the validated initial month %s without changing values or autosaving",
    async initialMonth => {
      props.plan.months[initialMonth - 1].jltIncome = "12.34";
      await render({ initialMonth });
      expect(document.querySelector("select")!.value).toBe(
        String(initialMonth - 1)
      );
      expect(
        (
          document.querySelector(
            `input[aria-label="${HQ_TARGET_LABELS.jltIncome}"]`
          ) as HTMLInputElement
        ).value
      ).toBe("12.34");
      await dom.field("Reason for change", "Owner review");
      expect(dom.button("Save targets").disabled).toBe(true);
      expect(props.onSave).not.toHaveBeenCalled();
    }
  );

  it.each([undefined, 0, -1, 13, 1.5, NaN, Infinity])(
    "defaults invalid initial month %s to annual",
    async initialMonth => {
      await render({ initialMonth });
      expect(document.querySelector("select")!.value).toBe("annual");
      expect(props.onSave).not.toHaveBeenCalled();
    }
  );

  it("is not dirty for legacy absent income, explicit null, or reordered keys even with a reason", async () => {
    props.plan.annual = { ...props.plan.annual, jltIncome: null };
    props.plan.months[0] = Object.fromEntries(
      Object.entries(props.plan.months[0]).reverse()
    ) as typeof props.plan.annual;
    props.plan.months[1].jltIncome = null;
    await render();
    await dom.field("Reason for change", "Owner review");
    expect(dom.button("Save targets").disabled).toBe(true);
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it("saves monthly-only income exactly without inferring annual or splitting across months and resets dirty state", async () => {
    await render({ initialMonth: 2 });
    await dom.field(HQ_TARGET_LABELS.jltIncome, "123.4");
    await dom.field("Reason for change", "Owner monthly income plan");
    expect(props.onSave).not.toHaveBeenCalled();
    await dom.click("Save targets");
    const saved = vi.mocked(props.onSave).mock.calls[0][0];
    expect(saved.annual.jltIncome).toBeNull();
    expect(saved.months.map(month => month.jltIncome)).toEqual([
      null,
      "123.40",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(saved).not.toHaveProperty("actorId");
    expect(dom.button("Save targets").disabled).toBe(true);
    await dom.field("Reason for change", "Unchanged review");
    expect(dom.button("Save targets").disabled).toBe(true);
  });

  it("preserves saved annual and monthly income while unrelated targets are edited", async () => {
    props.plan.annual.jltIncome = "100.00";
    props.plan.months[0].jltIncome = "25.00";
    await render();
    await dirty();
    await dom.click("Save targets");
    const saved = vi.mocked(props.onSave).mock.calls[0][0];
    expect(saved.annual.jltIncome).toBe("100.00");
    expect(saved.months[0].jltIncome).toBe("25.00");
  });

  it("preserves both saved and drafted income through old 2027 suggestions without changing suggestion amounts or autosaving", async () => {
    props.plan = testPlan(2027);
    props.plan.annual.jltIncome = "1000.00";
    props.plan.months[0].jltIncome = "10.00";
    props.plan.months[1].jltIncome = "0.00";
    await render();
    await dom.field(HQ_TARGET_LABELS.jltIncome, "1001.00");
    await dom.field("Edit target period", "0");
    await dom.field(HQ_TARGET_LABELS.jltIncome, "20.01");
    await dom.click("Use unsaved 2027 planning suggestions");
    expect(props.onSave).not.toHaveBeenCalled();
    expect(dom.text()).toContain("JLT income targets are retained");
    await dom.field("Reason for change", "Owner suggestion review");
    await dom.click("Save targets");
    const saved = vi.mocked(props.onSave).mock.calls[0][0];
    expect(saved.annual).toEqual({
      grossSales: "37500000.00",
      bookingCount: 9869,
      grossProfit: "3375000.00",
      grossMarginPct: "9.00",
      averageBookingValue: "3800.00",
      bookingAgents: null,
      activeAgents: 350,
      jltIncome: "1001.00",
    });
    expect(saved.months.map(month => month.jltIncome)).toEqual([
      "20.01",
      "0.00",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(saved.months.every(month => month.grossSales === null)).toBe(true);
  });

  it.each(["", "0"])(
    "sends an intentional clear or zero income value %s",
    async value => {
      props.plan.annual.jltIncome = "10.00";
      await render();
      await dom.field(HQ_TARGET_LABELS.jltIncome, value);
      await dom.field("Reason for change", "Owner revised income");
      await dom.click("Save targets");
      expect(vi.mocked(props.onSave).mock.calls[0][0].annual.jltIncome).toBe(
        value === "" ? null : "0.00"
      );
    }
  );

  it.each(["-1", "1.001", "01", "1e2", "NaN", "1000000000000000.00"])(
    "rejects invalid explicit income %s without saving",
    async value => {
      await render();
      await dom.field(HQ_TARGET_LABELS.jltIncome, value);
      await dom.field("Reason for change", "Owner review");
      expect(dom.button("Save targets").disabled).toBe(true);
      expect(props.onSave).not.toHaveBeenCalled();
    }
  );

  it("enforces income annual/month reconciliation and permits explicit annual clearing for monthly-only plans", async () => {
    props.plan.annual.jltIncome = "10.00";
    props.plan.months[0].jltIncome = "5.00";
    await render({ initialMonth: 2 });
    await dom.field(HQ_TARGET_LABELS.jltIncome, "5.01");
    await dom.field("Reason for change", "Owner review");
    expect(dom.button("Save targets").disabled).toBe(true);
    await dom.field("Edit target period", "annual");
    await dom.field(HQ_TARGET_LABELS.jltIncome, "");
    expect(dom.button("Save targets").disabled).toBe(false);
    expect(dom.text()).toContain("10.01");
    await dom.click("Save targets");
    expect(
      vi.mocked(props.onSave).mock.calls[0][0].annual.jltIncome
    ).toBeNull();
  });

  it("retains the income draft and original CAS revision on conflict until explicit reload", async () => {
    props.plan.revision = 2;
    props.plan.months[0].jltIncome = "10.00";
    const latest = testPlan();
    latest.revision = 3;
    latest.months[0].jltIncome = "30.00";
    await render({
      initialMonth: 1,
      onSave: vi.fn(async () => {
        throw { code: "REVISION_CONFLICT" };
      }),
      onReload: vi.fn(async () => latest),
    });
    await dom.field(HQ_TARGET_LABELS.jltIncome, "20.00");
    await dom.field("Reason for change", "Owner review");
    await dom.click("Save targets");
    expect(vi.mocked(props.onSave).mock.calls[0][0].expectedRevision).toBe(2);
    expect(
      (
        document.querySelector(
          `input[aria-label="${HQ_TARGET_LABELS.jltIncome}"]`
        ) as HTMLInputElement
      ).value
    ).toBe("20.00");
    expect(dom.button("Save targets").disabled).toBe(true);
    await dom.click("Reload saved targets (discard draft)");
    expect(
      (
        document.querySelector(
          `input[aria-label="${HQ_TARGET_LABELS.jltIncome}"]`
        ) as HTMLInputElement
      ).value
    ).toBe("30.00");
    expect(dom.button("Save targets").disabled).toBe(true);
    expect(props.onSave).toHaveBeenCalledOnce();
  });
});

// Presentation regressions supplement (and do not replace) the existing draft/CAS cases.
describe("pale-teal target editor presentation", () => {
  it("keeps visible field labels in an explicit desktop grid that stacks on phones", async () => {
    await render();
    const form = document.querySelector('form[aria-label="Target editor"]')!;
    expect(form.className).toContain("portal-page");
    expect(form.querySelector("fieldset")!.className).toContain("portal-form-grid");
    expect(form.querySelector("fieldset")!.className).toContain("sm:grid-cols-2");
    for (const metric of HQ_TARGET_METRICS) {
      const input = form.querySelector('input[aria-label="' + HQ_TARGET_LABELS[metric] + '"]')!;
      expect(input.closest("label")?.textContent).toContain(HQ_TARGET_LABELS[metric]);
    }
    expect(props.onSave).not.toHaveBeenCalled();
  });
  it("stacks retained save/reload actions without changing their disabled states", async () => {
    await render();
    const actions = dom.button("Save targets").parentElement!;
    expect(actions.className).toContain("portal-action-row");
    expect(actions.className).toContain("flex-col");
    expect(actions.className).toContain("sm:flex-row");
    expect(dom.button("Save targets").disabled).toBe(true);
    expect(dom.button("Reload saved targets (discard draft)").disabled).toBe(false);
  });
});
