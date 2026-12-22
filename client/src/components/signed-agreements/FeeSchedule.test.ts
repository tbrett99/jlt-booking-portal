// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE,
  AGREEMENT_FEE_SCHEDULE_VAT_NOTICE,
  getCurrentAgreementFeeSchedule,
} from "@shared/agreement-fee-schedule";
import {
  FeeSchedule,
  isCurrentAgreementFeeSchedule,
  readAgreementFeeSchedule,
} from "./FeeSchedule";

let root: Root;
let container: HTMLDivElement;
const render = (node: React.ReactNode) => act(async () => root.render(node));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("FeeSchedule (actual mounted read-only table)", () => {
  it("renders all approved joining and monthly totals with VAT and separate discount/legacy scope", async () => {
    await render(
      React.createElement(FeeSchedule, {
        schedule: getCurrentAgreementFeeSchedule(),
      })
    );
    const rows = Array.from(container.querySelectorAll("tbody tr"));
    expect(
      rows.map(row => Array.from(row.children, cell => cell.textContent))
    ).toEqual([
      ["solo", "£697.00", "£87.00", "£127.00"],
      ["duo", "£997.00", "£127.00", "£167.00"],
      ["trio", "£1,347.00", "£167.00", "£207.00"],
    ]);
    expect(container.textContent).toContain(AGREEMENT_FEE_SCHEDULE_VAT_NOTICE);
    expect(container.textContent).toContain(
      AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE
    );
    expect(container.textContent).toContain(
      "Duo +£300.00 joining and +£40.00 monthly"
    );
    expect(container.textContent).toContain(
      "Trio +£650.00 joining and +£80.00 monthly"
    );
    expect(container.textContent).toContain(
      "already included in the totals above, not additional charges"
    );
    expect(
      container.querySelectorAll("input, select, textarea, button, a")
    ).toHaveLength(0);
  });
  it("contains a keyboard-scrollable accessible table inside the bounded pale-teal card", async () => {
    await render(
      React.createElement(FeeSchedule, {
        schedule: getCurrentAgreementFeeSchedule(),
      })
    );
    const card = container.querySelector("section")!;
    const heading = container.querySelector("h3")!;
    expect(card.getAttribute("aria-labelledby")).toBe(heading.id);
    expect(card.className).toContain("min-w-0 max-w-full");
    expect(card.className).toContain("bg-[#D9EFEC]/20");
    const region = container.querySelector('[role="region"]')!;
    expect(region.getAttribute("aria-label")).toBe("Membership fee table");
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(region.className).toContain("max-w-full overflow-x-auto");
    expect(container.querySelector("caption")!.textContent).toContain(
      "GBP, including VAT"
    );
    expect(container.querySelectorAll('th[scope="col"]')).toHaveLength(4);
    expect(container.querySelectorAll('th[scope="row"]')).toHaveLength(3);
    const noticeId = container
      .querySelector("table")!
      .getAttribute("aria-describedby")!;
    expect(document.getElementById(noticeId)!.textContent).toBe(
      AGREEMENT_FEE_SCHEDULE_VAT_NOTICE
    );
  });
  it("renders the supplied snapshot, not a locally substituted current schedule", async () => {
    const current = getCurrentAgreementFeeSchedule();
    const schedule = {
      ...current,
      prices: [
        { ...current.prices[0], joiningFeePence: 70123 },
        current.prices[1],
        current.prices[2],
      ],
    };
    const validated = readAgreementFeeSchedule(schedule);
    expect(validated).not.toBeNull();
    await render(React.createElement(FeeSchedule, { schedule: validated }));
    expect(container.querySelector("tbody td")!.textContent).toBe("£701.23");
  });
  it.each([
    undefined,
    null,
    {},
    { ...getCurrentAgreementFeeSchedule(), vatIncluded: false },
    { ...getCurrentAgreementFeeSchedule(), currency: "USD" },
    { ...getCurrentAgreementFeeSchedule(), unexpected: true },
  ])(
    "rejects missing or invalid data without injecting current prices (%j)",
    async value => {
      const schedule = readAgreementFeeSchedule(value);
      expect(schedule).toBeNull();
      expect(isCurrentAgreementFeeSchedule(schedule)).toBe(false);
      await render(React.createElement(FeeSchedule, { schedule }));
      expect(container.querySelector("table")).toBeNull();
      expect(container.querySelector('[role="alert"]')!.textContent).toContain(
        "unavailable. Signing is disabled"
      );
      expect(container.textContent).not.toContain("£697");
    }
  );
  it("keeps stale evidence visible but clearly forbids signing without fabricating current fees", async () => {
    const schedule = {
      ...getCurrentAgreementFeeSchedule(),
      version: "historical-fees",
    };
    expect(isCurrentAgreementFeeSchedule(schedule)).toBe(false);
    await render(React.createElement(FeeSchedule, { schedule }));
    expect(container.querySelector("table")).not.toBeNull();
    expect(container.textContent).toContain(
      "Fee schedule version: historical-fees"
    );
    expect(container.querySelector('[role="alert"]')!.textContent).toContain(
      "no longer current. Signing is disabled"
    );
  });
});
