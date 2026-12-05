import { describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import {
  READ_ONLY_MESSAGE,
  assertReadOnlyPortalOperationAllowed,
  isReadOnlyPortalAccount,
  sanitizeReadOnlyResult,
} from "./read-only-account";

describe("read-only portal account", () => {
  const restricted = { email: "  1T0PBSH3@MAIL.GROKBOT.COM " };

  it("matches normalized exact email only, independent of role", () => {
    expect(isReadOnlyPortalAccount(restricted)).toBe(true);
    expect(
      isReadOnlyPortalAccount({ email: "1t0pbsh3@mail.grokbot.com.evil" })
    ).toBe(false);
    expect(isReadOnlyPortalAccount({ email: "other@example.com" })).toBe(false);
    expect(isReadOnlyPortalAccount({ email: 123 })).toBe(false);
    expect(isReadOnlyPortalAccount(null)).toBe(false);
    expect(isReadOnlyPortalAccount(undefined)).toBe(false);
  });

  it("fails closed for queries, mutations, and subscriptions", () => {
    expect(() =>
      assertReadOnlyPortalOperationAllowed(
        restricted,
        "auth.logout",
        "mutation"
      )
    ).not.toThrow();
    expect(() =>
      assertReadOnlyPortalOperationAllowed(
        restricted,
        "auth.changePassword",
        "mutation"
      )
    ).not.toThrow();
    expect(() =>
      assertReadOnlyPortalOperationAllowed(restricted, "booking.list", "query")
    ).toThrowError(
      expect.objectContaining({ code: "FORBIDDEN", message: READ_ONLY_MESSAGE })
    );
    expect(() =>
      assertReadOnlyPortalOperationAllowed(
        restricted,
        "auth.logout",
        "subscription"
      )
    ).toThrow(TRPCError);
    expect(() =>
      assertReadOnlyPortalOperationAllowed(
        { email: "other@example.com" },
        "anything",
        "mutation"
      )
    ).not.toThrow();
  });

  it("allows only explicit query paths", () => {
    const allowlist = new Set(["portal.snapshot"]);
    expect(() =>
      assertReadOnlyPortalOperationAllowed(
        restricted,
        "portal.snapshot",
        "query",
        allowlist
      )
    ).not.toThrow();
    expect(() =>
      assertReadOnlyPortalOperationAllowed(
        restricted,
        "portal.unknown",
        "query",
        allowlist
      )
    ).toThrow(TRPCError);
  });

  it("sanitizes nested credential properties without mutating, losing cycles, or invoking raw getter errors", () => {
    const source: Record<string, unknown> = {
      keep: "value",
      password: "hash",
      nested: { token: "secret", keep: 3 },
      when: new Date("2026-01-01T00:00:00.000Z"),
    };
    source.self = source;
    Object.defineProperty(source, "hostile", {
      enumerable: true,
      get() {
        throw new Error("raw getter");
      },
    });
    const sanitized = sanitizeReadOnlyResult(source) as Record<string, any>;
    if (sanitized === source)
      throw new Error("sanitizer returned the original object");
    expect(sanitized.keep).toBe("value");
    expect(sanitized.password).toBeUndefined();
    expect(sanitized.nested).toEqual({ keep: 3 });
    expect(sanitized.when).toEqual(source.when);
    expect(sanitized.when).not.toBe(source.when);
    expect(sanitized.self).toBe(sanitized);
    expect(Object.prototype.hasOwnProperty.call(sanitized, "hostile")).toBe(
      false
    );
    expect(source.password).toBe("hash");
  });

  it("does not invoke toJSON/accessors and removes credential-shaped Map/Set members", () => {
    let invoked = false;
    const source: any = { nested: [{ keep: true, resetToken: "secret" }] };
    Object.defineProperty(source, "toJSON", {
      enumerable: true,
      get() {
        invoked = true;
        throw new Error("toJSON");
      },
    });
    source.map = new Map([
      ["password", "hash"],
      ["safe", { sharedSecret: "x", value: 2 }],
    ]);
    source.set = new Set([{ clientSecret: "x", value: 3 }]);
    const output: any = sanitizeReadOnlyResult(source);
    expect(invoked).toBe(false);
    expect(output.nested[0]).toEqual({ keep: true });
    expect(output.map.has("password")).toBe(false);
    expect(output.map.get("safe")).toEqual({ value: 2 });
    expect([...output.set]).toEqual([{ value: 3 }]);
  });

  it("preserves normal dates and fails closed for revoked proxies and prototype pollution keys", () => {
    const date = new Date("2026-02-03T04:05:06.000Z");
    const clean: any = {
      date,
      __proto__: { polluted: true },
      constructor: "bad",
      prototype: "bad",
      value: 1,
    };
    const output: any = sanitizeReadOnlyResult(clean);
    expect(output.date).toEqual(date);
    expect(output.date).not.toBe(date);
    expect(Object.prototype.hasOwnProperty.call(output, "__proto__")).toBe(
      false
    );
    expect(Object.prototype.hasOwnProperty.call(output, "constructor")).toBe(
      false
    );
    expect(Object.prototype.hasOwnProperty.call(output, "prototype")).toBe(
      false
    );
    const revocable = Proxy.revocable({ value: 1 }, {});
    revocable.revoke();
    expect(() => sanitizeReadOnlyResult(revocable.proxy)).toThrowError(
      expect.objectContaining({
        code: "FORBIDDEN",
        message: "Read-only response could not be returned safely.",
      })
    );
  });
});
