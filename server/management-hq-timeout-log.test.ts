import { describe, expect, it, vi } from "vitest";
import { formatHqTimeoutDiagnostic } from "./management-hq-timeout-log";

const diagnostic = () => ({
  version: 1,
  origin: "provider_request",
  endpoint: "changes",
  requestPhase: "body",
  elapsedMs: 14000,
  requestElapsedMs: 10000,
  sourceMethodsStarted: 3,
  pagesBefore: 683,
  pagesAfter: 683,
});

describe("content-free HQ timeout log", () => {
  it("prints only fixed enums and bounded scalars, not financial or booking data", () => {
    expect(formatHqTimeoutDiagnostic(diagnostic())).toBe(
      "[HQ timeout diagnostic] v1; origin: provider_request; endpoint: changes; phase: body; elapsed_ms: 14000; request_ms: 10000; methods_started: 3; pages_before: 683; pages_after: 683."
    );
  });
  it("distinguishes a pre-GET budget expiry without claiming a provider request started", () => {
    const row = {
      ...diagnostic(),
      origin: "pre_get_budget",
      requestPhase: null,
      requestElapsedMs: null,
      sourceMethodsStarted: 2,
    };
    expect(formatHqTimeoutDiagnostic(row)).toContain(
      "origin: pre_get_budget; endpoint: changes; phase: not_applicable"
    );
    expect(formatHqTimeoutDiagnostic(row)).toContain(
      "request_ms: unknown; methods_started: 2"
    );
  });
  it("keeps unknown provenance and unknown page counters explicit", () => {
    const row = {
      ...diagnostic(),
      origin: "unclassified",
      endpoint: null,
      requestPhase: null,
      requestElapsedMs: null,
      pagesBefore: null,
      pagesAfter: null,
    };
    expect(formatHqTimeoutDiagnostic(row)).toContain(
      "origin: unclassified; endpoint: unknown"
    );
    expect(formatHqTimeoutDiagnostic(row)).toContain(
      "pages_before: unknown; pages_after: unknown"
    );
  });
  it.each([
    "version",
    "origin",
    "endpoint",
    "requestPhase",
    "elapsedMs",
    "requestElapsedMs",
    "sourceMethodsStarted",
    "pagesBefore",
    "pagesAfter",
  ])("rejects a missing %s field", key => {
    const row: Record<string, unknown> = diagnostic();
    delete row[key];
    expect(formatHqTimeoutDiagnostic(row)).toBeNull();
  });
  it.each([
    { version: 2 },
    { origin: "https://private.invalid?key=private" },
    { endpoint: "changes?cursor=private" },
    { requestPhase: "private-body" },
    { elapsedMs: -1 },
    { elapsedMs: Infinity },
    { elapsedMs: 0.5 },
    { elapsedMs: 2147483648 },
    { requestElapsedMs: NaN },
    { sourceMethodsStarted: 26 },
    { sourceMethodsStarted: -1 },
    { pagesBefore: 1001 },
    { pagesAfter: "683" },
    { origin: "pre_get_budget" },
    { endpoint: null },
    { requestPhase: null },
    { requestElapsedMs: null },
  ])("rejects invalid or inconsistent fields %j", override => {
    expect(
      formatHqTimeoutDiagnostic({ ...diagnostic(), ...override })
    ).toBeNull();
  });
  it.each([null, undefined, "private message", [], new Error("secret")])(
    "rejects non-record diagnostic input %j",
    value => {
      expect(formatHqTimeoutDiagnostic(value)).toBeNull();
    }
  );
  it("rejects extra credential fields without invoking toJSON or a property getter", () => {
    const getter = vi.fn(() => {
      throw new Error("private-key");
    });
    const row = diagnostic();
    Object.defineProperty(row, "url", { get: getter });
    expect(formatHqTimeoutDiagnostic(row)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    const toJSON = vi.fn(() => {
      throw new Error("private-key");
    });
    expect(formatHqTimeoutDiagnostic({ ...diagnostic(), toJSON })).toBeNull();
    expect(toJSON).not.toHaveBeenCalled();
  });
  it("rejects a getter for a required field without executing it", () => {
    const getter = vi.fn(() => "private-key");
    const row = diagnostic();
    Object.defineProperty(row, "origin", { get: getter });
    expect(formatHqTimeoutDiagnostic(row)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
  });
  it("contains a hostile Proxy failure without exposing its exception", () => {
    const row = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("mysql://private-key@secret");
        },
      }
    );
    expect(formatHqTimeoutDiagnostic(row)).toBeNull();
  });
  it("does not invoke a toString on a malicious enum or numeric field", () => {
    const toString = vi.fn(() => "private-key");
    expect(
      formatHqTimeoutDiagnostic({ ...diagnostic(), origin: { toString } })
    ).toBeNull();
    expect(
      formatHqTimeoutDiagnostic({ ...diagnostic(), pagesBefore: { toString } })
    ).toBeNull();
    expect(toString).not.toHaveBeenCalled();
  });
});
