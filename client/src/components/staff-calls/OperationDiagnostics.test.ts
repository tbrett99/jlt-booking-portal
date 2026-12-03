// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/trpc", () => ({ trpc: {} }));
vi.mock("./CallUI", () => ({ callTime: () => "4 Dec 2026, 15:15" }));
import { OperationStatus } from "./useCallOperation";
import {
  staffCallErrorDiagnostic,
  staffCallErrorMessage,
  staffCallErrorReference,
} from "@shared/staff-call-errors";
const requestId = "19755d00-39c6-4eec-9d95-61fab1e1141c";
const create400 = { stage: "create", reason: "http_error", httpStatus: 400 };
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});
async function render(
  diagnostic: unknown,
  options: {
    state?: string;
    message?: string;
    recoveryOnly?: boolean;
    pending?: boolean;
  } = {}
) {
  const operation = {
    frozen: {
      payload: { requestId, startAt: new Date("2026-12-04T15:15:00Z") },
      result: {
        requestId,
        callId: 4,
        state: options.state ?? "failed",
        status: "cancelled",
        message: options.message ?? "Invalid staff-call request.",
        diagnostic,
      },
    },
    pending: options.pending ?? false,
    storageError: null,
    recoveryOnly: options.recoveryOnly ?? false,
    run: vi.fn(),
    recover: vi.fn(),
    clear: vi.fn(),
  };
  await act(async () =>
    root.render(
      React.createElement(OperationStatus, { operation: operation as never })
    )
  );
  return operation;
}
function buttons() {
  return Array.from(container.querySelectorAll("button"));
}
describe("allowlisted booking failure facts", () => {
  it("reconstructs only fixed stage, reason and numeric status, ignoring all surplus private keys", () => {
    const input = {
      ...create400,
      body: "PRIVATE BODY",
      email: "private@example.test",
      url: "https://secret.example",
      diagnostic: { secret: "cal_PRIVATE" },
    };
    const safe = staffCallErrorDiagnostic(input);
    expect(safe).toEqual(create400);
    expect(safe).not.toBe(input);
    expect(staffCallErrorReference(input)).toBe("CAL_CREATE_HTTP_ERROR_400");
    expect(JSON.stringify(safe)).not.toMatch(
      /PRIVATE|private|secret|email|body|url/
    );
  });
  it.each([
    null,
    undefined,
    [],
    "PRIVATE",
    400,
    {},
    { stage: "PRIVATE", reason: "http_error", httpStatus: 400 },
    { stage: "create", reason: "PRIVATE", httpStatus: 400 },
    { ...create400, httpStatus: "400" },
    { ...create400, httpStatus: 99 },
    { ...create400, httpStatus: 600 },
    { ...create400, httpStatus: 400.5 },
    { ...create400, httpStatus: NaN },
    { ...create400, httpStatus: 200 },
    { ...create400, httpStatus: 299 },
    { stage: "create", reason: "http_error" },
    { stage: "local_validation", reason: "http_error", httpStatus: 400 },
    { stage: "create", reason: "invalid_request" },
    { stage: "create", reason: "invalid_title" },
    { stage: "create", reason: "participant_unverified" },
    { stage: "account", reason: "authorization_missing" },
    { stage: "local_validation", reason: "timeout" },
    { stage: "create", reason: "network_error", httpStatus: 503 },
  ])("abstains on malformed or inconsistent diagnostic %j", value => {
    expect(staffCallErrorDiagnostic(value)).toBeNull();
    expect(staffCallErrorMessage(value)).toBeNull();
    expect(staffCallErrorReference(value)).toBeNull();
  });
  it.each(["account", "event_type"] as const)(
    "distinguishes the %s preflight from a sent booking",
    stage => {
      const d = { stage, reason: "http_error", httpStatus: 400 };
      expect(staffCallErrorMessage(d)).toContain(
        "No booking request was sent."
      );
      expect(staffCallErrorReference(d)).toContain(stage.toUpperCase());
    }
  );
  it.each([
    "invalid_request",
    "invalid_title",
    "authorization_missing",
  ] as const)(
    "gives plain local %s wording without provider rejection claims",
    reason => {
      expect(
        staffCallErrorMessage({ stage: "local_validation", reason })
      ).toContain("No booking request was sent.");
    }
  );
  it("never claims a create timeout or unknown response proves no remote booking exists", () => {
    for (const reason of [
      "timeout",
      "network_error",
      "response_unverified",
      "group_unverified",
    ] as const) {
      const text = staffCallErrorMessage({ stage: "create", reason })!;
      expect(text).toContain("could not be confirmed");
      expect(text).not.toMatch(/No booking request|cancelled|does not exist/);
    }
  });
  it.each([100, 302, 408, 500, 503, 599])(
    "retains uncertainty in HTTP %s wording",
    httpStatus => {
      expect(staffCallErrorMessage({ ...create400, httpStatus })).toContain(
        "did not confirm"
      );
    }
  );
  it.each([400, 422])(
    "does not invent which field caused HTTP %s",
    httpStatus => {
      expect(staffCallErrorMessage({ ...create400, httpStatus })).toBe(
        "Cal.com rejected the booking request. Contact support with the booking reference and support code."
      );
    }
  );
});
describe("booking failure diagnostics in the real status DOM", () => {
  it("shows plain fixed wording and a support-only code without dispatching any operation", async () => {
    const operation = await render(
      { ...create400, rawBody: "PRIVATE SECRET" },
      { message: "PRIVATE PROVIDER MESSAGE" }
    );
    expect(container.textContent).toContain(
      "Cal.com rejected the booking request."
    );
    expect(container.textContent).not.toMatch(/PRIVATE|SECRET/);
    const details = container.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain(requestId);
    expect(details.textContent).toContain("CAL_CREATE_HTTP_ERROR_400");
    expect(buttons().map(b => b.textContent)).toEqual(["Continue"]);
    expect(operation.run).not.toHaveBeenCalled();
    expect(operation.recover).not.toHaveBeenCalled();
    expect(operation.clear).not.toHaveBeenCalled();
    await act(async () => buttons()[0].click());
    expect(operation.clear).toHaveBeenCalledTimes(1);
    expect(operation.run).not.toHaveBeenCalled();
  });
  it("does not invent diagnostics for the old terminal request or call recovery on mount", async () => {
    const operation = await render(undefined);
    expect(container.textContent).toContain("Invalid staff-call request.");
    expect(container.textContent).toContain(
      "Detailed failure information was not saved"
    );
    expect(container.textContent).not.toContain("Support code:");
    expect(operation.recover).not.toHaveBeenCalled();
  });
  it("ignores malformed diagnostic fields instead of rendering them", async () => {
    await render({
      stage: "PRIVATE STAGE",
      reason: "PRIVATE REASON",
      httpStatus: "PRIVATE STATUS",
    });
    expect(container.textContent).not.toContain("PRIVATE");
    expect(container.textContent).not.toContain("Support code:");
  });
  it("does not present a stale failure diagnostic on success", async () => {
    await render(create400, {
      state: "succeeded",
      message: "Booking confirmed",
    });
    expect(container.textContent).toContain("Booking update confirmed");
    expect(container.textContent).not.toContain("Support code:");
    expect(container.textContent).not.toContain("Cal.com rejected");
  });
  it("retains same-request recovery controls for unresolved staff operations", async () => {
    const operation = await render(
      { stage: "create", reason: "timeout" },
      { state: "needs_recovery" }
    );
    expect(buttons().map(b => b.textContent)).toEqual([
      "Check booking status",
      "Retry this booking request",
    ]);
    expect(container.textContent).toContain("Do not create another booking.");
    expect(operation.run).not.toHaveBeenCalled();
    await act(async () => buttons()[0].click());
    expect(operation.recover).toHaveBeenCalledTimes(1);
    expect(operation.run).not.toHaveBeenCalled();
  });
  it("keeps recovery-only self-booking from displaying a retry action", async () => {
    await render(
      { stage: "create", reason: "timeout" },
      { state: "needs_recovery", recoveryOnly: true }
    );
    expect(buttons().map(b => b.textContent)).toEqual(["Check booking status"]);
  });
  it("keeps controls disabled while the exact operation is pending", async () => {
    await render(create400, { state: "needs_recovery", pending: true });
    expect(buttons().every(b => b.disabled)).toBe(true);
  });
});
