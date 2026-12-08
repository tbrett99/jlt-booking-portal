import { describe, expect, it } from "vitest";
import { Secret, TOTP } from "otpauth";
import { createMfaCrypto, validMfaKey } from "./mfa-crypto";

const KEY = "ab".repeat(32);
const SEED = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
describe("dedicated MFA cryptography", () => {
  it("validates exactly a 256-bit hex key; never falls back to a shared secret", () => {
    expect(validMfaKey(KEY)).toBe(true);
    for (const value of [undefined, "", "a".repeat(63), "g".repeat(64)])
      expect(validMfaKey(value)).toBe(false);
    expect(() => createMfaCrypto("shared-jwt-secret")).toThrow(
      "MFA cryptography unavailable."
    );
  });
  it("AES-GCM uses independent nonces and user/purpose/version AAD", () => {
    const c = createMfaCrypto(KEY);
    const first = c.encrypt(SEED, 47, "pending"),
      second = c.encrypt(SEED, 47, "pending");
    expect(first).not.toBe(second);
    expect(first).not.toContain(SEED);
    expect(c.decrypt(first, 47, "pending")).toBe(SEED);
    expect(() => c.decrypt(first, 48, "pending")).toThrow(
      "MFA cryptography unavailable."
    );
    expect(() => c.decrypt(first, 47, "active")).toThrow(
      "MFA cryptography unavailable."
    );
    expect(() =>
      createMfaCrypto("cd".repeat(32)).decrypt(first, 47, "pending")
    ).toThrow("MFA cryptography unavailable.");
    const pieces = first.split(".");
    pieces[3] = (pieces[3][0] === "A" ? "B" : "A") + pieces[3].slice(1);
    expect(() => c.decrypt(pieces.join("."), 47, "pending")).toThrow(
      "MFA cryptography unavailable."
    );
    for (const malformed of ["v2.a.b.c", "v1.a.b.c", "", first + ".extra"])
      expect(() => c.decrypt(malformed, 47, "pending")).toThrow(
        "MFA cryptography unavailable."
      );
  });
  it("generates 256-bit opaque tokens, 160-bit TOTP seeds and ten 160-bit recovery codes", () => {
    const c = createMfaCrypto(KEY);
    const tokens = Array.from({ length: 100 }, () => c.randomToken());
    expect(new Set(tokens).size).toBe(100);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(c.newSecret()).toMatch(/^[A-Z2-7]{32}$/);
    const codes = c.recoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[A-F0-9]{8}(-[A-F0-9]{8}){4}$/);
      expect(c.recoveryHash(code)).toMatch(/^[a-f0-9]{64}$/);
      expect(c.recoveryHash(code)).toBe(
        c.recoveryHash(code.toLowerCase().replaceAll("-", " "))
      );
    }
    for (const invalid of [
      "123456",
      "A".repeat(39),
      "A".repeat(41),
      "A".repeat(40) + "!",
      "A".repeat(100),
      "x".repeat(40),
    ])
      expect(c.recoveryHash(invalid)).toBeNull();
  });
  it("TOTP never accepts future, too-old, already accepted or older steps", () => {
    const c = createMfaCrypto(KEY),
      time = new Date("2026-12-08T12:00:00Z"),
      current = Math.floor(time.getTime() / 30_000);
    const otp = new TOTP({
      secret: Secret.fromBase32(SEED),
      period: 30,
      digits: 6,
      algorithm: "SHA1",
    });
    const code = (step: number) => otp.generate({ timestamp: step * 30_000 });
    expect(c.acceptedStep(SEED, code(current), time, null)).toBe(current);
    expect(c.acceptedStep(SEED, code(current - 1), time, null)).toBe(
      current - 1
    );
    expect(c.acceptedStep(SEED, code(current + 1), time, null)).toBeNull();
    expect(c.acceptedStep(SEED, code(current - 2), time, null)).toBeNull();
    expect(c.acceptedStep(SEED, code(current), time, current)).toBeNull();
    expect(c.acceptedStep(SEED, code(current - 1), time, current)).toBeNull();
    expect(c.acceptedStep(SEED, " 123456", time, null)).toBeNull();
  });
  it("uses an otpauth URI rendered locally, not an external QR service", () => {
    const uri = createMfaCrypto(KEY).uri(SEED, "pilot@example.test");
    expect(uri.startsWith("otpauth://totp/")).toBe(true);
    expect(uri).toContain("period=30");
    expect(uri).toContain("digits=6");
    expect(uri).toContain("secret=" + SEED);
    expect(new URL(uri).searchParams.get("issuer")).toBe("JLT Portal");
    expect(uri).not.toContain("https://");
  });
});
