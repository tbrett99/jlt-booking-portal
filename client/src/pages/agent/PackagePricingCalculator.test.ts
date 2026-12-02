// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PackagePricingCalculator from "./PackagePricingCalculator";

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Pricing calculator tests must stay offline");
    })
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(React.createElement(PackagePricingCalculator))
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

function warning() {
  const element = container.querySelector<HTMLElement>(
    "aside#tui-commission-warning"
  );
  expect(element).not.toBeNull();
  return element!;
}

function input(id: string) {
  const element = container.querySelector<HTMLInputElement>(`input#${id}`);
  expect(element).not.toBeNull();
  return element!;
}

async function enter(id: string, value: string) {
  const element = input(id);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function card(title: string) {
  const heading = [
    ...container.querySelectorAll('[data-slot="card-title"]'),
  ].find(element => element.textContent === title);
  expect(heading).toBeDefined();
  return heading!.closest<HTMLElement>('[data-slot="card"]')!;
}

function amountAfter(scope: HTMLElement, label: string) {
  const element = [...scope.querySelectorAll("span")].find(
    item => item.textContent === label
  );
  expect(element, label).toBeDefined();
  return element!.nextElementSibling?.textContent;
}

describe("package pricing calculator TUI commission warning", () => {
  it("shows the accessible warning above the Step 1 inputs before any values are entered", () => {
    const aside = warning();
    const stepOne = card("Step 1 — Enter the supplier details");
    const content = input("gross").closest('[data-slot="card-content"]')!;
    expect(stepOne.contains(aside)).toBe(true);
    expect(aside.parentElement).toBe(content);
    expect(content.firstElementChild).toBe(aside);
    expect(
      aside.compareDocumentPosition(input("gross")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0);
    expect(aside.closest('[hidden], [aria-hidden="true"], details')).toBeNull();
    expect(aside.getAttribute("aria-labelledby")).toBe(
      "tui-commission-warning-title"
    );
    const heading = aside.querySelector("#tui-commission-warning-title")!;
    expect(heading.tagName).toMatch(/^H[1-6]$/);
    expect(heading.textContent).toBe(
      "TUI holidays — check the actual commission"
    );
    expect(aside.textContent).toContain(
      "TUI advertises 12.5% commission, but some holidays pay less."
    );
    expect(aside.textContent).toContain(
      "Confirm the correct commission amount on TUI’s passenger details screen under “Agent details”."
    );
    expect(aside.textContent).toContain(
      "Do not assume 12.5% applies to every holiday."
    );
    expect(
      input("rate").getAttribute("aria-describedby")?.split(/\s+/)
    ).toContain(aside.id);
    expect(input("gross").value).toBe("");
    expect(input("rate").value).toBe("");
    expect(container.querySelector("#charge")).toBeNull();
    for (const [href, label] of [
      ["https://fees.thejltgroup.co.uk", "PTS fees guide"],
      ["https://fees.thejltgroup.co.uk/card-fees", "Card fees guide"],
    ]) {
      const link = container.querySelector<HTMLAnchorElement>(
        `a[href="${href}"]`
      )!;
      expect(link.textContent).toContain(label);
      expect(link.target).toBe("_blank");
      expect(link.rel.split(/\s+/)).toEqual(
        expect.arrayContaining(["noopener", "noreferrer"])
      );
    }
  });

  it("strongly forbids both real and dummy passenger details on TUI except when explicitly attempting a booking", () => {
    expect(warning().querySelector("strong, .font-bold")?.textContent).toBe(
      "Never enter real or dummy passenger information on TUI’s passenger details screen unless you are explicitly attempting to book a holiday."
    );
  });

  it("keeps the warning visible while entering and clearing values without assuming a 12.5% rate", async () => {
    const aside = warning();
    const originalText = aside.textContent;
    await enter("gross", "2500");
    expect(input("rate").value).toBe("");
    expect(container.querySelector("#charge")).toBeNull();
    await enter("rate", "11");
    await enter("charge", "2400");
    expect(warning()).toBe(aside);
    expect(aside.textContent).toBe(originalText);
    expect(aside.closest('[hidden], [aria-hidden="true"], details')).toBeNull();
    await enter("charge", "");
    await enter("rate", "");
    await enter("gross", "");
    expect(input("gross").value).toBe("");
    expect(input("rate").value).toBe("");
    expect(container.querySelector("#charge")).toBeNull();
    expect(warning()).toBe(aside);
    expect(aside.textContent).toBe(originalText);
    expect(aside.closest('[hidden], [aria-hidden="true"], details')).toBeNull();
  });

  it.each([
    {
      gross: "2500",
      rate: "11",
      charge: "2400",
      grossTotal: "£2,500.00",
      commission: "− £275.00",
      vat: "− £55.00",
      net: "£2,170.00",
      minimum: "£2,300.20",
      markup: "£230.00",
      exVat: "£191.67",
      chargeVat: "− £38.33",
      margin: "10.60",
      meetsThreshold: true,
    },
    {
      gross: "1000",
      rate: "10",
      charge: "900",
      grossTotal: "£1,000.00",
      commission: "− £100.00",
      vat: "− £20.00",
      net: "£880.00",
      minimum: "£932.80",
      markup: "£20.00",
      exVat: "£16.67",
      chargeVat: "− £3.33",
      margin: "2.27",
      meetsThreshold: false,
    },
  ])(
    "preserves the existing calculations for £$gross at $rate% commission and a £$charge charge",
    async scenario => {
      await enter("gross", scenario.gross);
      await enter("rate", scenario.rate);
      await enter("charge", scenario.charge);
      const breakdown = card("Step 2 — Your net rate breakdown");
      expect(amountAfter(breakdown, "Gross Holiday Cost")).toBe(
        scenario.grossTotal
      );
      expect(
        amountAfter(
          breakdown,
          `Commission (${Number(scenario.rate).toFixed(2)}%)`
        )
      ).toBe(scenario.commission);
      expect(amountAfter(breakdown, "VAT on Commission (20%)")).toBe(
        scenario.vat
      );
      expect(
        amountAfter(breakdown, "Net Price (what you pay the supplier)")
      ).toBe(scenario.net);
      expect(breakdown.textContent).toContain(scenario.minimum);
      expect(input("charge").placeholder).toBe(
        scenario.minimum.replace("£", "")
      );
      const custom = card("Step 3 — What do you want to charge your client?");
      expect(amountAfter(custom, "Net Price")).toBe(scenario.net);
      expect(amountAfter(custom, "Mark-up over net")).toBe(scenario.markup);
      expect(amountAfter(custom, "Your gross commission (ex-VAT)")).toBe(
        scenario.exVat
      );
      expect(amountAfter(custom, "VAT on commission (20%)")).toBe(
        scenario.chargeVat
      );
      expect(custom.textContent).toContain(
        `${scenario.margin}% mark-up — ${scenario.meetsThreshold ? "Meets" : "Below"} 6% threshold`
      );
      expect(
        custom.textContent?.includes(
          "To meet the minimum, you need to charge at least"
        )
      ).toBe(!scenario.meetsThreshold);
    }
  );
});
