// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Call = {
  kind: "top_up" | "claim";
  input: Record<string, unknown>;
  callbacks: {
    onSuccess: () => void;
    onError: (error: Error) => void;
    onSettled: () => void;
  };
  setPending: (value: boolean) => void;
};
const model = vi.hoisted(() => ({
  calls: [] as Call[],
  lagPending: false,
  hookOptions: [] as unknown[],
  all: vi.fn(),
  unclaimed: vi.fn(),
  list: vi.fn(),
  booking: vi.fn(),
  notes: vi.fn(),
  history: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/lib/trpc", async () => {
  const React = await import("react");
  const mutation = (kind: Call["kind"]) => ({
    useMutation: (options: unknown) => {
      model.hookOptions.push(options);
      const [isPending, setPending] = React.useState(false);
      return {
        isPending,
        mutate: (input: Record<string, unknown>, callbacks: Call["callbacks"]) => {
          model.calls.push({ kind, input: structuredClone(input), callbacks, setPending });
          if (!model.lagPending) setPending(true);
        },
      };
    },
  });
  return {
    trpc: {
      useUtils: () => ({
        commissionClaims: { all: { invalidate: model.all } },
        commissionDue: {
          agentReadyUnclaimed: { invalidate: model.unclaimed },
          list: { invalidate: model.list },
        },
        bookings: {
          byId: { invalidate: model.booking },
          pipelineHistory: { invalidate: model.history },
        },
        notes: { list: { invalidate: model.notes } },
      }),
      commissionDue: {
        requestTopUp: mutation("top_up"),
        adminClaimAgentReady: mutation("claim"),
      },
    },
  };
});
vi.mock("sonner", () => ({ toast: { success: model.success, error: model.error } }));
import { AgentReadyActionsDialog, type AgentReadyActionTarget } from "./AgentReadyActionsDialog";

const base: AgentReadyActionTarget = {
  mode: "top_up",
  id: 431,
  agentId: 27,
  agentName: "Selected agent",
  clientName: "Selected client",
  ptsRef: "PTS-431",
  topdogRef: "TD-431",
  expectedCommission: "321.09",
  commissionVat: null,
};
let container: HTMLDivElement;
let root: Root;
let onClose: ReturnType<typeof vi.fn>;
let network: ReturnType<typeof vi.fn>;
const invalidators = () => [model.all, model.unclaimed, model.list, model.booking, model.notes, model.history];

async function render(target: AgentReadyActionTarget = base) {
  await act(async () => {
    root.render(<AgentReadyActionsDialog key={`${target.mode}:${target.id}:${target.agentId}`} target={target} onClose={onClose} />);
  });
}
function control<T extends HTMLElement>(label: string): T {
  const explicit = document.querySelector<T>(`[aria-label="${label}"]`);
  if (explicit) return explicit;
  const element = Array.from(document.querySelectorAll("label")).find(item => item.textContent === label);
  if (!element?.htmlFor) throw new Error(`Missing labelled real control: ${label}`);
  return document.getElementById(element.htmlFor) as T;
}
function button(text: string): HTMLButtonElement {
  const element = Array.from(document.querySelectorAll("button")).find(item => item.textContent === text);
  if (!element) throw new Error(`Missing real button: ${text}`);
  return element;
}
async function enter(label: string, value: string) {
  const input = control<HTMLInputElement | HTMLTextAreaElement>(label);
  await act(async () => {
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function select(value: string) {
  await act(async () => {
    const input = control<HTMLSelectElement>("Key transfer suppliers on this file");
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const COMPLETE = "I have reviewed this file and confirm it is complete and ready to claim.";
async function review(supplier = "no") {
  await act(async () => control<HTMLButtonElement>(COMPLETE).click());
  await select(supplier);
}
async function click(text: string) {
  await act(async () => button(text).click());
}
async function finish(result: "success" | "error", call = model.calls[0]) {
  await act(async () => {
    if (result === "success") call.callbacks.onSuccess();
    else call.callbacks.onError(new Error("This booking is no longer owned by the selected agent. Refresh the queue."));
    call.callbacks.onSettled();
    call.setPending(false);
  });
}
async function escape() {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}
async function outside() {
  // Radix installs its actual outside-pointer listener on a zero-delay timer.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  await act(async () => {
    document.querySelector('[data-slot="dialog-overlay"]')!.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true,
      pointerType: "mouse",
      button: 0,
    }));
  });
}
function expectReconciled(history: boolean, bookingId = base.id) {
  expect(model.all).toHaveBeenCalledOnce();
  expect(model.unclaimed).toHaveBeenCalledOnce();
  expect(model.list).toHaveBeenCalledOnce();
  expect(model.booking).toHaveBeenCalledOnce();
  expect(model.booking).toHaveBeenCalledWith({ id: bookingId });
  if (history) {
    expect(model.notes).toHaveBeenCalledOnce();
    expect(model.notes).toHaveBeenCalledWith({ bookingId });
    expect(model.history).toHaveBeenCalledOnce();
    expect(model.history).toHaveBeenCalledWith({ bookingId });
  } else {
    expect(model.notes).not.toHaveBeenCalled();
    expect(model.history).not.toHaveBeenCalled();
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  model.calls = [];
  model.hookOptions = [];
  model.lagPending = false;
  invalidators().forEach(invalidate => invalidate.mockResolvedValue(undefined));
  onClose = vi.fn();
  network = vi.fn(() => { throw new Error("Network is prohibited in dialog tests"); });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("XMLHttpRequest", network);
  vi.stubGlobal("WebSocket", network);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("Agent-ready action dialogs with real controls", () => {
  it.each(["top_up", "claim"] as const)("opens %s without a mutation or cache refresh", async mode => {
    await render({ ...base, mode });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="dialog-title"]')?.textContent).toBe(mode === "top_up" ? "Request top-up" : "Claim commission on behalf of agent");
    expect(document.body.textContent).toContain("Selected agent (#27)");
    expect(document.body.textContent).toContain("PTS-431");
    expect(document.body.textContent).toContain("TD-431");
    expect(model.calls).toEqual([]);
    invalidators().forEach(invalidate => expect(invalidate).not.toHaveBeenCalled());
    expect(model.hookOptions.every((options: any) => options.retry === false)).toBe(true);
  });

  it("starts top-up amount and note empty and uses decimal text input", async () => {
    await render();
    const amount = control<HTMLInputElement>("Top-up amount (£)");
    expect(amount.type).toBe("text");
    expect(amount.inputMode).toBe("decimal");
    expect(amount.required).toBe(true);
    expect(amount.value).toBe("");
    expect(control<HTMLTextAreaElement>("Note to agent").value).toBe("");
    expect(control<HTMLTextAreaElement>("Note to agent").maxLength).toBe(2000);
    expect(button("Send top-up request").disabled).toBe(true);
    expect(document.body.textContent).toContain("actual shortfall shown in PTS");
    expect(document.body.textContent).toContain("Only Send top-up request");
  });

  it.each(["", " ", "0", "0.00", "-1", "1x", "1.20GBP", "1e2", "1E2", "0x10", "1,000", "£1", "1.234", "21474836.48", "999999999999999999999", ".", "1.", "+1"])("rejects invalid top-up %j without sending", async value => {
    await render();
    await enter("Top-up amount (£)", value);
    expect(button("Send top-up request").disabled).toBe(true);
    await click("Send top-up request");
    expect(model.calls).toEqual([]);
  });

  it.each([
    ["0.01", 1], ["0.29", 29], ["1.1", 110], ["10", 1000],
    ["21474836.47", 2147483647], [" 00012.34 ", 1234],
  ])("sends exact positive pence for %s and selected agent only on explicit click", async (value, pence) => {
    await render();
    await enter("Top-up amount (£)", value as string);
    await enter("Note to agent", "  Please review the PTS shortfall.  ");
    expect(model.calls).toEqual([]);
    expect(button("Send top-up request").disabled).toBe(false);
    await click("Send top-up request");
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0].kind).toBe("top_up");
    expect(model.calls[0].input).toEqual({ bookingId: 431, expectedAgentId: 27, agentReadyUnclaimedOnly: true, amountPence: pence, note: "Please review the PTS shortfall." });
  });

  it("omits a blank optional note and does not round pence", async () => {
    await render();
    await enter("Top-up amount (£)", "2.55");
    await enter("Note to agent", "  \n ");
    await click("Send top-up request");
    expect(model.calls[0].input).toEqual({ bookingId: 431, expectedAgentId: 27, agentReadyUnclaimedOnly: true, amountPence: 255, note: undefined });
  });

  it("accepts 2000 note characters but guards a programmatic oversized draft", async () => {
    await render();
    await enter("Top-up amount (£)", "1");
    await enter("Note to agent", "a".repeat(2000));
    expect(button("Send top-up request").disabled).toBe(false);
    await enter("Note to agent", "a".repeat(2001));
    expect(button("Send top-up request").disabled).toBe(true);
    await click("Send top-up request");
    expect(model.calls).toEqual([]);
  });

  it("requires independent admin review and a native yes/no supplier selection", async () => {
    await render({ ...base, mode: "claim" });
    const suppliers = control<HTMLSelectElement>("Key transfer suppliers on this file");
    expect(suppliers.tagName).toBe("SELECT");
    expect(suppliers.required).toBe(true);
    expect(Array.from(suppliers.options).map(option => option.value)).toEqual(["", "yes", "no"]);
    expect(suppliers.textContent).toContain("Suntransfers / Transferz / HolidayExtras");
    expect(suppliers.value).toBe("");
    expect(control<HTMLElement>(COMPLETE).getAttribute("data-state")).toBe("unchecked");
    expect(button("Confirm admin claim").disabled).toBe(true);
    await select("yes");
    expect(button("Confirm admin claim").disabled).toBe(true);
    await act(async () => control<HTMLButtonElement>(COMPLETE).click());
    expect(button("Confirm admin claim").disabled).toBe(false);
    await select("");
    expect(button("Confirm admin claim").disabled).toBe(true);
    expect(model.calls).toEqual([]);
    expect(document.body.textContent).toContain("never Paid");
    expect(document.body.textContent).toContain("Existing payment holds still apply");
    expect(document.body.textContent).toContain("not on behalf of an agent confirmation");
    expect(document.body.textContent).toContain("does not mark the commission Paid or send a claim notification email");
  });

  it.each([
    ["", null, "no", false], [" ", null, "yes", true], ["0", 0, "yes", true],
    ["0.00", 0, "no", false], ["0.29", 0.29, "yes", true],
    ["99999999.99", 99999999.99, "no", false], ["12.3", 12.3, "yes", true],
  ])("sends exact claim VAT %j and supplier %s with selected ownership", async (value, expectedVat, supplier, hasSupplier) => {
    await render({ ...base, mode: "claim", id: 642, agentId: 38 });
    await enter("VAT amount (£)", value as string);
    await review(supplier as string);
    expect(model.calls).toEqual([]);
    await click("Confirm admin claim");
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0].kind).toBe("claim");
    expect(model.calls[0].input).toEqual({ bookingId: 642, expectedAgentId: 38, vatAmount: expectedVat, bookingCompleteConfirmed: true, hasKeyTransferSupplier: hasSupplier, confirmOutstandingActions: true });
  });

  it.each(["-1", "1x", "1e2", "0x20", "1,000", "1.234", "100000000", "99999999.999", "£2", "1.", "+1"])("rejects invalid VAT %j even after review", async value => {
    await render({ ...base, mode: "claim" });
    await review();
    await enter("VAT amount (£)", value);
    expect(button("Confirm admin claim").disabled).toBe(true);
    await click("Confirm admin claim");
    expect(model.calls).toEqual([]);
  });

  it.each([["12.30", "12.30"], [0, "0.00"], [0.29, "0.29"], ["99999999.99", "99999999.99"]])("prefills valid saved VAT %j without sending", async (saved, expected) => {
    await render({ ...base, mode: "claim", commissionVat: saved });
    expect(control<HTMLInputElement>("VAT amount (£)").value).toBe(expected);
    expect(control<HTMLInputElement>("VAT amount (£)").type).toBe("text");
    expect(control<HTMLInputElement>("VAT amount (£)").inputMode).toBe("decimal");
    expect(model.calls).toEqual([]);
  });

  it.each(["bad VAT", "", "-2", "1.234", "1e2", "100000000", Number.NaN, Infinity])("blocks malformed saved VAT %j rather than clearing it in a claim", async saved => {
    await render({ ...base, mode: "claim", commissionVat: saved });
    await review();
    expect(control<HTMLInputElement>("VAT amount (£)").disabled).toBe(true);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Saved VAT is invalid");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("refresh the queue");
    expect(button("Confirm admin claim").disabled).toBe(true);
    await click("Confirm admin claim");
    expect(model.calls).toEqual([]);
  });

  it("lets an admin deliberately clear valid saved VAT to null", async () => {
    await render({ ...base, mode: "claim", commissionVat: "8.25" });
    await enter("VAT amount (£)", "");
    await review();
    await click("Confirm admin claim");
    expect(model.calls[0].input.vatAmount).toBeNull();
  });

  it("uses saved gross commission read-only rather than an editable claim amount", async () => {
    await render({ ...base, mode: "claim" });
    const gross = control<HTMLInputElement>("Gross commission (£)");
    expect(gross.value).toBe("321.09");
    expect(gross.readOnly).toBe(true);
    await review();
    await click("Confirm admin claim");
    expect(model.calls[0].input).not.toHaveProperty("grossAmount");
    expect(model.calls[0].input).not.toHaveProperty("expectedCommission");
    expect(model.calls[0].input).not.toHaveProperty("agentId");
  });

  it.each([
    [null, null, ""],
    [undefined, 0, "0.00"],
    ["", null, ""],
    ["   ", 0, "0.00"],
  ] as const)("shows unknown gross %j as read-only Not recorded and claims without a gross override", async (expectedCommission, savedVat, expectedVat) => {
    await render({
      ...base,
      mode: "claim",
      expectedCommission: expectedCommission as AgentReadyActionTarget["expectedCommission"],
      commissionVat: savedVat,
    });
    const gross = control<HTMLInputElement>("Gross commission (£)");
    expect(gross.value).toBe("Not recorded");
    expect(gross.readOnly).toBe(true);
    expect(document.body.textContent).toContain("An amount is not required to move to Processing; a blank amount remains not recorded.");
    expect(model.calls).toEqual([]);
    invalidators().forEach(invalidate => expect(invalidate).not.toHaveBeenCalled());
    expect(control<HTMLInputElement>("VAT amount (£)").value).toBe(expectedVat);

    await review("no");
    await click("Confirm admin claim");
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0].input).toEqual({
      bookingId: 431,
      expectedAgentId: 27,
      vatAmount: savedVat === null ? null : 0,
      bookingCompleteConfirmed: true,
      hasKeyTransferSupplier: false,
      confirmOutstandingActions: true,
    });
    expect(model.calls[0].input).not.toHaveProperty("grossAmount");
    expect(model.calls[0].input).not.toHaveProperty("expectedCommission");
  });

  it.each([0, "0.00"] as const)("displays saved zero gross %j as 0.00 rather than Not recorded", async expectedCommission => {
    await render({ ...base, mode: "claim", expectedCommission });
    const gross = control<HTMLInputElement>("Gross commission (£)");
    expect(gross.value).toBe("0.00");
    expect(gross.readOnly).toBe(true);
    expect(gross.value).not.toBe("Not recorded");
    expect(model.calls).toEqual([]);
  });

  it.each(["top_up", "claim"] as const)("refreshes all six caches and closes %s on success with an honest toast", async mode => {
    await render({ ...base, mode });
    if (mode === "top_up") await enter("Top-up amount (£)", "5.15");
    else await review();
    await click(mode === "top_up" ? "Send top-up request" : "Confirm admin claim");
    expect(onClose).not.toHaveBeenCalled();
    await finish("success");
    expect(onClose).toHaveBeenCalledOnce();
    expectReconciled(true);
    expect(model.success).toHaveBeenCalledOnce();
    expect(model.success).toHaveBeenCalledWith(mode === "top_up"
      ? "Top-up request recorded. Check Top-Up Required for email status."
      : "Commission claimed for the agent — moved to Processing.");
    expect(model.error).not.toHaveBeenCalled();
  });

  it("does not misreport a committed success when a cache refresh rejects", async () => {
    model.all.mockRejectedValue(new Error("Refresh unavailable"));
    await render();
    await enter("Top-up amount (£)", "2");
    await click("Send top-up request");
    await finish("success");
    expect(onClose).toHaveBeenCalledOnce();
    expect(model.success).toHaveBeenCalledOnce();
    expect(model.error).not.toHaveBeenCalled();
  });

  it.each(["top_up", "claim"] as const)("retains %s draft after uncertain partial-commit errors, reconciles and never retries automatically", async mode => {
    await render({ ...base, mode });
    if (mode === "top_up") {
      await enter("Top-up amount (£)", "55.29");
      await enter("Note to agent", " Keep this draft ");
    } else {
      await enter("VAT amount (£)", "8.29");
      await review("yes");
    }
    const send = mode === "top_up" ? "Send top-up request" : "Confirm admin claim";
    await click(send);
    await finish("error");
    expect(onClose).not.toHaveBeenCalled();
    expect(model.calls).toHaveLength(1);
    expect(model.success).not.toHaveBeenCalled();
    expect(model.error).toHaveBeenCalledOnce();
    expectReconciled(false);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("This booking is no longer owned by the selected agent.");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Refresh the queue before retrying if the request may already have been recorded.");
    expect(model.error).toHaveBeenCalledWith(expect.stringContaining("This booking is no longer owned by the selected agent."));
    expect(button(send).disabled).toBe(false);
    if (mode === "top_up") {
      expect(control<HTMLInputElement>("Top-up amount (£)").value).toBe("55.29");
      expect(control<HTMLTextAreaElement>("Note to agent").value).toBe(" Keep this draft ");
    } else {
      expect(control<HTMLInputElement>("VAT amount (£)").value).toBe("8.29");
      expect(control<HTMLElement>(COMPLETE).getAttribute("data-state")).toBe("checked");
      expect(control<HTMLSelectElement>("Key transfer suppliers on this file").value).toBe("yes");
    }
    // Only a new deliberate click may retry after reconciliation.
    await click(send);
    expect(model.calls).toHaveLength(2);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([
    "An existing historical claim already exists for this booking.",
    "This file is blocked by an existing commission hold.",
    "",
  ])("retains actionable server reason %j beside the uncertain-commit reminder", async message => {
    await render({ ...base, mode: "claim" });
    await review();
    await click("Confirm admin claim");
    await act(async () => {
      model.calls[0].callbacks.onError(new Error(message));
      model.calls[0].callbacks.onSettled();
      model.calls[0].setPending(false);
    });
    const alert = document.querySelector('[role="alert"]')?.textContent;
    expect(alert).toContain("Refresh the queue before retrying if the request may already have been recorded.");
    if (message) expect(alert).toContain(message);
    expect(model.error).toHaveBeenCalledWith(alert);
    expect(onClose).not.toHaveBeenCalled();
    expect(control<HTMLElement>(COMPLETE).getAttribute("data-state")).toBe("checked");
    expect(model.calls).toHaveLength(1);
    expectReconciled(false);
  });

  it.each(["top_up", "claim"] as const)("protects %s double-click synchronously even before mutation pending updates", async mode => {
    model.lagPending = true;
    await render({ ...base, mode });
    if (mode === "top_up") await enter("Top-up amount (£)", "2.29");
    else await review();
    const send = mode === "top_up" ? "Send top-up request" : "Confirm admin claim";
    await act(async () => {
      button(send).click();
      button(send).click();
      button("Cancel").click();
      button("Close").click();
    });
    expect(model.calls).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(button(send).disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    await escape();
    await outside();
    expect(onClose).not.toHaveBeenCalled();
    if (mode === "top_up") {
      expect(control<HTMLInputElement>("Top-up amount (£)").disabled).toBe(true);
      expect(control<HTMLTextAreaElement>("Note to agent").disabled).toBe(true);
    } else {
      expect(control<HTMLInputElement>("VAT amount (£)").disabled).toBe(true);
      expect(control<HTMLButtonElement>(COMPLETE).disabled).toBe(true);
      expect(control<HTMLSelectElement>("Key transfer suppliers on this file").disabled).toBe(true);
    }
  });

  it("also locks close and send while the actual mutation reports pending", async () => {
    await render();
    await enter("Top-up amount (£)", "3");
    await click("Send top-up request");
    // Successful callbacks ordinarily unmount via the parent. Keep it mounted
    // here to verify external isPending still prevents close after our latch clears.
    await act(async () => model.calls[0].callbacks.onSettled());
    await click("Cancel");
    await escape();
    expect(onClose).not.toHaveBeenCalled();
    expect(button("Send top-up request").disabled).toBe(true);
    expect(model.calls).toHaveLength(1);
  });

  it.each(["Cancel", "Close", "Escape", "Outside"])("%s closes a nonpending draft without sending or invalidating", async action => {
    await render();
    await enter("Top-up amount (£)", "4.50");
    await enter("Note to agent", "Draft only");
    if (action === "Escape") await escape();
    else if (action === "Outside") await outside();
    else await click(action);
    expect(onClose).toHaveBeenCalledOnce();
    expect(model.calls).toEqual([]);
    invalidators().forEach(invalidate => expect(invalidate).not.toHaveBeenCalled());
  });

  it("does not send on Enter in a draft input", async () => {
    await render();
    await enter("Top-up amount (£)", "1.29");
    await act(async () => control<HTMLInputElement>("Top-up amount (£)").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(model.calls).toEqual([]);
  });

  it.each(["mode", "booking", "agent"])("keyed %s remount resets drafts and review without invoking either mutation", async changed => {
    await render({ ...base, mode: "claim", commissionVat: "5.55" });
    await enter("VAT amount (£)", "9.99");
    await review("yes");
    const target: AgentReadyActionTarget = { ...base, commissionVat: "2.22",
      mode: changed === "mode" ? "top_up" : "claim",
      ...(changed === "booking" ? { id: 432 } : changed === "agent" ? { agentId: 28 } : {}),
    };
    await render(target);
    if (changed === "mode") {
      expect(control<HTMLInputElement>("Top-up amount (£)").value).toBe("");
      expect(control<HTMLTextAreaElement>("Note to agent").value).toBe("");
    } else {
      expect(control<HTMLInputElement>("VAT amount (£)").value).toBe("2.22");
      expect(control<HTMLElement>(COMPLETE).getAttribute("data-state")).toBe("unchecked");
      expect(control<HTMLSelectElement>("Key transfer suppliers on this file").value).toBe("");
    }
    expect(model.calls).toEqual([]);
  });

  it("keyed top-up remount discards the previous amount and note", async () => {
    await render();
    await enter("Top-up amount (£)", "99");
    await enter("Note to agent", "Old agent draft");
    await render({ ...base, agentId: 99 });
    expect(control<HTMLInputElement>("Top-up amount (£)").value).toBe("");
    expect(control<HTMLTextAreaElement>("Note to agent").value).toBe("");
    expect(button("Send top-up request").disabled).toBe(true);
    expect(model.calls).toEqual([]);
  });

  it.each(["success", "error"] as const)("ignores stale %s and settled callbacks from an old booking/agent after remount", async outcome => {
    await render();
    await enter("Top-up amount (£)", "1");
    await click("Send top-up request");
    const oldCall = model.calls[0];
    const next = { ...base, mode: "claim" as const, id: 555, agentId: 88, commissionVat: "4.44" };
    await render(next);
    await review("no");
    await click("Confirm admin claim");
    await finish(outcome, oldCall);
    expect(onClose).not.toHaveBeenCalled();
    expect(model.success).not.toHaveBeenCalled();
    expect(model.error).not.toHaveBeenCalled();
    invalidators().forEach(invalidate => expect(invalidate).not.toHaveBeenCalled());
    expect(control<HTMLInputElement>("VAT amount (£)").value).toBe("4.44");
    expect(button("Confirm admin claim").disabled).toBe(true);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await finish("success", model.calls[1]);
    expect(onClose).toHaveBeenCalledOnce();
    expectReconciled(true, 555);
  });

  it("ignores callbacks after closing/unmounting with no replacement target", async () => {
    await render();
    await enter("Top-up amount (£)", "1");
    await click("Send top-up request");
    await act(async () => root.render(null));
    await finish("success");
    expect(onClose).not.toHaveBeenCalled();
    expect(model.success).not.toHaveBeenCalled();
    expect(model.error).not.toHaveBeenCalled();
    invalidators().forEach(invalidate => expect(invalidate).not.toHaveBeenCalled());
  });

  it("survives StrictMode effect cleanup without blocking an explicit action", async () => {
    await act(async () => root.render(<React.StrictMode><AgentReadyActionsDialog target={base} onClose={onClose} /></React.StrictMode>));
    await enter("Top-up amount (£)", "1.11");
    await click("Send top-up request");
    expect(model.calls).toHaveLength(1);
    await finish("success");
    expect(onClose).toHaveBeenCalledOnce();
  });
});
