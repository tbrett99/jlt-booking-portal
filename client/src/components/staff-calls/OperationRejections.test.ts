// @vitest-environment happy-dom
// New rejection integration cases using the existing OperationDiagnostics DOM harness.
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const calls = vi.hoisted(() => ({ reconcile: vi.fn(), mutate: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    staffCalls: {
      reconcile: { useMutation: () => ({ mutateAsync: calls.reconcile }) },
    },
  },
}));
vi.mock("./CallUI", () => ({ callTime: () => "4 Dec 2026, 15:15" }));
import { OperationStatus, useCallOperation } from "./useCallOperation";
import {
  STAFF_CALL_REJECTION_CODES,
  staffCallErrorMessage,
  staffCallErrorReference,
} from "@shared/staff-call-errors";
const requestId = "19755d00-39c6-4eec-9d95-61fab1e1141c";
const create400 = { stage: "create", reason: "http_error", httpStatus: 400 };
const privateData =
  "PRIVATE_PROVIDER_BODY private@example.test Bearer private-token https://private.example.test";
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    delete process.env[key];
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("Unexpected live network request");
    })
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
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
      payload: {
        requestId,
        startAt: new Date("2026-12-04T15:15:00Z"),
        privateAgenda: privateData,
        attendee: { email: "private@example.test" },
        providerUrl: "https://private.example.test",
      },
      result: {
        requestId,
        callId: 4,
        state: options.state ?? "failed",
        status: "cancelled",
        message: options.message ?? "Invalid staff-call request.",
        diagnostic,
        rawBody: privateData,
        headers: { authorization: privateData },
        providerDetails: { secret: privateData },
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
function expectNoPrivateContent() {
  expect(container.innerHTML).not.toMatch(
    /PRIVATE_PROVIDER_BODY|private@example|private-token|private\.example|privateAgenda|rawBody|authorization|providerDetails/
  );
  expect(container.querySelectorAll("a,script,iframe,img")).toHaveLength(0);
}
function expectNoDispatch(operation: {
  run: unknown;
  recover: unknown;
  clear: unknown;
}) {
  expect(operation.run).not.toHaveBeenCalled();
  expect(operation.recover).not.toHaveBeenCalled();
  expect(operation.clear).not.toHaveBeenCalled();
  expect(calls.mutate).not.toHaveBeenCalled();
  expect(calls.reconcile).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
}
describe("new rejection codes in the real status DOM", () => {
  it.each(STAFF_CALL_REJECTION_CODES)(
    "renders fixed %s wording and its support-only reference without dispatching",
    async rejectionCode => {
      const diagnostic = { ...create400, rejectionCode };
      const operation = await render(
        {
          ...diagnostic,
          rawBody: privateData,
          message: privateData,
          customFieldSlug: "PRIVATE_PROVIDER_BODY",
          state: "succeeded",
          attendee: { email: "private@example.test" },
        },
        { message: privateData }
      );
      expect(container.textContent).toContain(
        staffCallErrorMessage(diagnostic)
      );
      expect(container.textContent).not.toContain(
        staffCallErrorMessage(create400)
      );
      const details = container.querySelector("details")!;
      expect(details.open).toBe(false);
      expect(details.querySelectorAll("code")).toHaveLength(2);
      expect(
        Array.from(details.querySelectorAll("code")).map(
          code => code.textContent
        )
      ).toEqual([
        requestId,
        `CAL_CREATE_HTTP_ERROR_400_${rejectionCode.toUpperCase()}`,
      ]);
      expect(container.textContent).toContain(
        "Requested time: 4 Dec 2026, 15:15"
      );
      expect(buttons().map(button => button.textContent)).toEqual(["Continue"]);
      expectNoPrivateContent();
      expectNoDispatch(operation);
      await act(async () => {
        details.open = true;
        details.dispatchEvent(new Event("toggle"));
      });
      expectNoDispatch(operation);
      await act(async () => buttons()[0].click());
      expect(operation.clear).toHaveBeenCalledTimes(1);
      expect(operation.run).not.toHaveBeenCalled();
      expect(operation.recover).not.toHaveBeenCalled();
    }
  );

  it("shows the fixed meeting-topic wording rather than provider instructions or raw title", async () => {
    const operation = await render(
      {
        ...create400,
        rejectionCode: "required_title",
        message: "Retry automatically PRIVATE_PROVIDER_BODY",
        title: privateData,
      },
      { message: privateData }
    );
    expect(container.textContent).toContain(
      "Cal.com requires a meeting topic that was not accepted in this request. Contact support with the booking reference and support code."
    );
    expect(container.textContent).not.toContain("Retry automatically");
    expectNoPrivateContent();
    expectNoDispatch(operation);
  });

  it.each(
    [
      undefined,
      null,
      false,
      400,
      [],
      ["required_email"],
      {},
      { code: "required_email" },
      "",
      "PRIVATE_PROVIDER_BODY",
      "REQUIRED_EMAIL",
      "required_email ",
      "toString",
      "__proto__",
    ].map((rejectionCode, index) => ({ rejectionCode, index }))
  )(
    "ignores unknown/malformed rejection $index but still renders the base HTTP 400 and its old controls",
    async ({ rejectionCode }) => {
      const operation = await render(
        { ...create400, rejectionCode, rawBody: privateData },
        { message: privateData }
      );
      expect(container.textContent).toContain(
        "Cal.com rejected the booking request. Contact support with the booking reference and support code."
      );
      expect(
        Array.from(container.querySelectorAll("details code")).map(
          code => code.textContent
        )
      ).toEqual([requestId, "CAL_CREATE_HTTP_ERROR_400"]);
      expect(buttons().map(button => button.textContent)).toEqual(["Continue"]);
      expectNoPrivateContent();
      expectNoDispatch(operation);
    }
  );

  it.each([
    { stage: "account", reason: "http_error", httpStatus: 400 },
    { stage: "event_type", reason: "http_error", httpStatus: 400 },
    { stage: "create", reason: "http_error", httpStatus: 422 },
    { stage: "create", reason: "http_error", httpStatus: 503 },
    { stage: "create", reason: "timeout" },
  ])(
    "does not render rejection-specific wording for an inconsistent stage/status: %j",
    async base => {
      const operation = await render(
        { ...base, rejectionCode: "required_email", rawBody: privateData },
        { message: privateData }
      );
      expect(container.textContent).toContain(staffCallErrorMessage(base));
      expect(
        Array.from(container.querySelectorAll("details code")).map(
          code => code.textContent
        )
      ).toEqual([requestId, staffCallErrorReference(base)]);
      expect(container.textContent).not.toContain("_REQUIRED_EMAIL");
      expect(container.textContent).not.toContain("requires an attendee email");
      expectNoPrivateContent();
      expectNoDispatch(operation);
    }
  );

  it("does not repair an invalid base diagnostic merely because its rejection code is known", async () => {
    const operation = await render({
      stage: "create",
      reason: "http_error",
      httpStatus: "400",
      rejectionCode: "required_email",
      rawBody: privateData,
    });
    expect(container.textContent).toContain("Invalid staff-call request.");
    expect(container.textContent).toContain(
      "Detailed failure information was not saved"
    );
    expect(container.textContent).not.toContain("Support code:");
    expectNoPrivateContent();
    expectNoDispatch(operation);
  });

  it.each([undefined, null])(
    "does not invent rejection details on legacy terminal requests (%s)",
    async diagnostic => {
      const operation = await render(diagnostic);
      expect(container.textContent).toContain("Invalid staff-call request.");
      expect(container.textContent).toContain(
        "Detailed failure information was not saved"
      );
      expect(container.textContent).not.toContain("Support code:");
      expect(buttons().map(button => button.textContent)).toEqual(["Continue"]);
      expectNoPrivateContent();
      expectNoDispatch(operation);
    }
  );

  it.each(["succeeded", "pending"])(
    "does not display a stale rejection marker on %s results",
    async state => {
      const operation = await render(
        { ...create400, rejectionCode: "invalid_email", rawBody: privateData },
        {
          state,
          message:
            state === "succeeded"
              ? "Booking confirmed"
              : "Awaiting a definitive calendar result.",
        }
      );
      expect(container.textContent).not.toContain("Support code:");
      expect(container.textContent).not.toContain("Cal.com did not accept");
      expect(buttons().map(button => button.textContent)).toEqual(
        state === "succeeded"
          ? ["Continue"]
          : ["Check booking status", "Retry this booking request"]
      );
      expectNoPrivateContent();
      expectNoDispatch(operation);
    }
  );

  it("retains existing recovery and exact-request retry buttons without automatically invoking either", async () => {
    const diagnostic = { ...create400, rejectionCode: "slot_unavailable" };
    const operation = await render(diagnostic, { state: "needs_recovery" });
    expect(container.textContent).toContain(staffCallErrorMessage(diagnostic));
    expect(container.textContent).toContain("Do not create another booking.");
    expect(buttons().map(button => button.textContent)).toEqual([
      "Check booking status",
      "Retry this booking request",
    ]);
    expectNoDispatch(operation);
    await act(async () => buttons()[0].click());
    expect(operation.recover).toHaveBeenCalledTimes(1);
    expect(operation.run).not.toHaveBeenCalled();
    await act(async () => buttons()[1].click());
    expect(operation.run).toHaveBeenCalledTimes(1);
    expect(operation.run).toHaveBeenCalledWith();
    expect(operation.clear).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps recovery-only self-booking status controls, with no retry offered for a new rejection code", async () => {
    const operation = await render(
      { ...create400, rejectionCode: "verification_required" },
      { state: "needs_recovery", recoveryOnly: true }
    );
    expect(buttons().map(button => button.textContent)).toEqual([
      "Check booking status",
    ]);
    expectNoDispatch(operation);
    await act(async () => buttons()[0].click());
    expect(operation.recover).toHaveBeenCalledTimes(1);
    expect(operation.run).not.toHaveBeenCalled();
  });

  it.each(["failed", "needs_recovery"])(
    "keeps %s controls disabled while pending, even with rejection facts",
    async state => {
      const operation = await render(
        { ...create400, rejectionCode: "booking_limit" },
        { state, pending: true }
      );
      expect(buttons().length).toBeGreaterThan(0);
      expect(buttons().every(button => button.disabled)).toBe(true);
      await act(async () => buttons().forEach(button => button.click()));
      expectNoDispatch(operation);
    }
  );
});

describe("saved rejection results mounted through the real operation hook", () => {
  it.each([
    { state: "failed", recoveryOnly: false },
    { state: "needs_recovery", recoveryOnly: false },
    { state: "needs_recovery", recoveryOnly: true },
  ])(
    "does not auto dispatch, check status, or retry restored $state (recoveryOnly=$recoveryOnly)",
    async ({ state, recoveryOnly }) => {
      const key = "test-rejection:actor12";
      const stored = JSON.stringify({
        payload: {
          requestId,
          startAt: "2026-12-04T15:15:00Z",
          privateAgenda: privateData,
        },
        result: {
          requestId,
          callId: 4,
          state,
          status: state === "failed" ? "cancelled" : "needs_recovery",
          message: privateData,
          diagnostic: {
            ...create400,
            rejectionCode: "required_custom_field",
            rawBody: privateData,
          },
          rawBody: privateData,
        },
      });
      const storage = recoveryOnly ? sessionStorage : localStorage;
      storage.setItem(key, stored);
      function SavedOperation() {
        const operation = useCallOperation(key, calls.mutate, undefined, {
          sessionOnly: recoveryOnly,
          recoveryOnly,
          reconcile: calls.reconcile,
        });
        return React.createElement(OperationStatus, { operation });
      }
      await act(async () => root.render(React.createElement(SavedOperation)));
      expect(container.textContent).toContain(
        "Cal.com requires an additional answer for this appointment type."
      );
      expect(container.textContent).toContain(
        "CAL_CREATE_HTTP_ERROR_400_REQUIRED_CUSTOM_FIELD"
      );
      expect(buttons().map(button => button.textContent)).toEqual(
        state === "failed"
          ? ["Continue"]
          : recoveryOnly
            ? ["Check booking status"]
            : ["Check booking status", "Retry this booking request"]
      );
      expect(calls.mutate).not.toHaveBeenCalled();
      expect(calls.reconcile).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(storage.getItem(key)).toBe(stored);
      expectNoPrivateContent();
    }
  );
});
