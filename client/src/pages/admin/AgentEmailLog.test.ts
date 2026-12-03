// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rows: [] as any[],
  total: 101,
  list: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    crm: {
      agentEmailLog: {
        list: {
          useQuery: (input: unknown) => {
            mocks.list(input);
            return {
              data: { rows: mocks.rows, total: mocks.total },
              isLoading: false,
            };
          },
        },
        getBody: { useQuery: () => ({ data: undefined }) },
        resend: {
          useMutation: () => ({ mutate: mocks.mutate, isPending: false }),
        },
      },
    },
    users: { listAgents: { useQuery: () => ({ data: [] }) } },
  },
}));
import AgentEmailLog from "./AgentEmailLog";

let container: HTMLDivElement;
let root: Root;
function row(
  id: number,
  triggerKey: string | null,
  subject = "Synthetic email"
) {
  return {
    id,
    triggerKey,
    subject,
    toName: "Synthetic agent",
    toEmail: "agent@example.test",
    status: "sent",
    sentAt: "2026-10-09T12:34:00Z",
  };
}
async function render() {
  await act(async () => root.render(React.createElement(AgentEmailLog)));
}
async function nextPage() {
  const button = container
    .querySelector(".lucide-chevron-right")!
    .closest("button")!;
  await act(async () => button.click());
}
async function selectType(label: string) {
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[role="combobox"]')!.click()
  );
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find(item => item.textContent === label);
  expect(option, label).toBeTruthy();
  await act(async () => option!.click());
}
function lastInput() {
  return mocks.list.mock.calls.at(-1)![0];
}

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.rows = [row(1, "gc_payment_failed")];
  mocks.total = 101;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  clearTimeout((window as any).__emailLogSearchTimer);
  container.remove();
  vi.useRealTimers();
  expect(mocks.mutate).not.toHaveBeenCalled();
});

describe("Agent Email Log payment type display", () => {
  it("normalizes strike badges without mislabeling canonical receipts as failures", async () => {
    mocks.rows = [
      row(1, "gc_payment_failed"),
      row(2, "gc_payment_failed_strike_1"),
      row(3, "gc_payment_failed_strike_2"),
      row(4, "gc_payment_failed_strike_3"),
      row(
        5,
        "membership_payment_outbox",
        "JLT Group — Membership Payment Confirmed"
      ),
      row(
        6,
        "membership_payment_outbox",
        "Membership Payment Failed — Attempt 1"
      ),
      row(
        7,
        "membership_payment_outbox",
        "Membership Payment Charged Back — Attempt 2"
      ),
      row(8, "gc_receipt_PM_SYNTHETIC"),
      row(9, "campaign:123"),
      row(10, "gc_payment_failed_other"),
      row(11, "resend:gc_payment_failed_strike_1"),
      row(12, null),
    ];
    await render();
    const cells = [...container.querySelectorAll("tbody tr")].map(
      item => item.querySelectorAll("td")[2]
    );
    expect(cells.map(item => item.textContent?.trim())).toEqual([
      "Payment Failed",
      "Payment Failed",
      "Payment Failed",
      "Payment Failed",
      "Membership Notifications",
      "Membership Notifications",
      "Membership Notifications",
      "Membership Receipt",
      "Email Campaign",
      "gc_payment_failed_other",
      "resend:gc_payment_failed_strike_1",
      "—",
    ]);
    for (const cell of cells.slice(0, 4))
      expect(cell.querySelector("span")!.className).toContain("bg-red-100");
    for (const cell of cells.slice(4, 7))
      expect(cell.querySelector("span")!.className).not.toContain("bg-red-100");
    expect(lastInput()).toEqual({
      search: undefined,
      triggerKey: undefined,
      limit: 50,
      offset: 0,
    });
    expect(
      container.querySelectorAll("tbody tr")[0].querySelectorAll("td")[4]
        .textContent
    ).toMatch(/09 Oct 2026/);
  });

  it("offers Payment Failed and generic Membership Notifications, resetting page while preserving All types", async () => {
    await render();
    await nextPage();
    expect(lastInput().offset).toBe(50);
    await selectType("Payment Failed");
    expect(lastInput()).toEqual({
      search: undefined,
      triggerKey: "gc_payment_failed",
      limit: 50,
      offset: 0,
    });
    await nextPage();
    await selectType("Membership Notifications");
    expect(lastInput()).toEqual({
      search: undefined,
      triggerKey: "membership_payment_outbox",
      limit: 50,
      offset: 0,
    });
    await selectType("All types");
    expect(lastInput()).toEqual({
      search: undefined,
      triggerKey: undefined,
      limit: 50,
      offset: 0,
    });
  });

  it("keeps debounced search and pagination bound to the selected failure filter", async () => {
    await render();
    await selectType("Payment Failed");
    await nextPage();
    vi.useFakeTimers();
    const input = container.querySelector<HTMLInputElement>(
      'input[placeholder="Search by email, name or subject..."]'
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(input, "Synthetic");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(lastInput().offset).toBe(50);
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(lastInput()).toEqual({
      search: "Synthetic",
      triggerKey: "gc_payment_failed",
      limit: 50,
      offset: 0,
    });
    await nextPage();
    expect(lastInput()).toEqual({
      search: "Synthetic",
      triggerKey: "gc_payment_failed",
      limit: 50,
      offset: 50,
    });
  });
});
