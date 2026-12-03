// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CallCard, callStatusLabel } from "./CallUI";
import { STAFF_CALL_REASONS, type StaffCallSummary } from "@shared/staff-calls";

const call: StaffCallSummary = {
  id: 1,
  hostUserId: 649,
  hostName: "Synthetic Host",
  reasonKey: "onboarding",
  reasonExplanation: null,
  format: "one_to_one",
  appointmentType: "support",
  startAt: new Date("2026-12-03T16:30:00Z"),
  endAt: new Date("2026-12-03T16:45:00Z"),
  status: "booked",
  version: 3,
  participantCount: 1,
  meetingUrl: null,
};
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as any).React = React;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function render(
  overrides: Partial<StaffCallSummary> = {},
  participants?: {
    agentId: number;
    name: string | null;
    status: "active" | "cancelled";
  }[]
) {
  const open = vi.fn();
  await act(async () => {
    root.render(
      React.createElement(CallCard, {
        call: { ...call, ...overrides },
        reasons: STAFF_CALL_REASONS,
        open,
        participants,
      })
    );
  });
  return open;
}

describe("agent-first call cards", () => {
  it("uses the invited agent as the main heading, with the reason below", async () => {
    await render({}, [
      { agentId: 42, name: "Synthetic Agent", status: "active" },
    ]);
    expect(container.querySelector("h3")?.textContent).toBe("Synthetic Agent");
    expect(container.textContent).toContain("Onboarding");
    expect(container.textContent).toContain("Synthetic Host");
    expect(container.querySelector("h3")?.nextElementSibling?.textContent).toBe(
      "Onboarding"
    );
  });
  it("shows a bounded group heading without dropping the invitation count", async () => {
    await render({ format: "group", participantCount: 4 }, [
      { agentId: 42, name: "Agent One", status: "active" },
      { agentId: 43, name: "Agent Two", status: "active" },
      { agentId: 44, name: "Agent Three", status: "active" },
      { agentId: 45, name: "Agent Four", status: "active" },
    ]);
    expect(container.querySelector("h3")?.textContent).toBe(
      "Agent One & Agent Two + 2 more"
    );
    expect(container.textContent).toContain("4 invitations");
  });
  it("uses an honest reason fallback before the private participant read settles", async () => {
    await render();
    expect(container.querySelector("h3")?.textContent).toBe("Onboarding");
    expect(container.textContent).not.toContain("undefined");
  });
  it("uses the numeric record fallback only when the name is actually missing", async () => {
    await render({}, [{ agentId: 42, name: null, status: "active" }]);
    expect(container.querySelector("h3")?.textContent).toBe("Agent #42");
  });
  it("renders a failed creation differently without changing its stored status or opening a booking", async () => {
    const failed = {
      ...call,
      status: "cancelled" as const,
      bookingIssue: "creation_failed" as const,
    };
    const open = await render(failed);
    expect(container.textContent).toContain("Booking not completed");
    expect(container.textContent).not.toContain("Cancelled");
    expect(failed.status).toBe("cancelled");
    expect(open).not.toHaveBeenCalled();
    await act(async () =>
      container.querySelector<HTMLButtonElement>("button")!.click()
    );
    expect(open).toHaveBeenCalledOnce();
  });
  it.each([
    ["booked", "Booked"],
    ["pending", "Booking pending"],
    ["needs_recovery", "Checking booking"],
    ["cancelled", "Cancelled"],
  ] as const)("keeps %s distinct from a failed creation", (status, label) => {
    expect(callStatusLabel({ status })).toBe(label);
  });
  it("does not let a stale failure hint override a currently booked call", () => {
    expect(
      callStatusLabel({ status: "booked", bookingIssue: "creation_failed" })
    ).toBe("Booked");
  });
});
