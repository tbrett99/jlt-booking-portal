import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { Secret, TOTP } from "otpauth";

export type MfaSeedPurpose = "pending" | "active";
export interface MfaCrypto {
  randomToken(): string;
  hash(value: string): string;
  newSecret(): string;
  encrypt(seed: string, userId: number, purpose: MfaSeedPurpose): string;
  decrypt(ciphertext: string, userId: number, purpose: MfaSeedPurpose): string;
  uri(secret: string, label: string): string;
  acceptedStep(
    secret: string,
    code: string,
    now: Date,
    lastStep: number | null
  ): number | null;
  recoveryCodes(): string[];
  recoveryHash(code: string): string | null;
}

export function validMfaKey(value: string | undefined): value is string {
  return typeof value === "string" && /^[a-fA-F0-9]{64}$/.test(value);
}

/** The seed key is deliberately unrelated to session/JWT/application encryption keys. */
export function createMfaCrypto(keyHex: string): MfaCrypto {
  if (!validMfaKey(keyHex)) throw new Error("MFA cryptography unavailable.");
  const key = Buffer.from(keyHex, "hex");
  const aad = (userId: number, purpose: MfaSeedPurpose) => {
    if (!Number.isSafeInteger(userId) || userId <= 0)
      throw new Error("MFA cryptography unavailable.");
    return Buffer.from(`portal:mfa:seed:v1:${userId}:${purpose}`, "utf8");
  };
  const hash = (value: string) =>
    createHash("sha256").update(value, "utf8").digest("hex");
  const totp = (secret: string, label = "Portal") =>
    new TOTP({
      issuer: "JLT Portal",
      label,
      algorithm: "SHA1",
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(secret),
    });
  return {
    randomToken: () => randomBytes(32).toString("base64url"),
    hash,
    newSecret: () => new Secret({ size: 20 }).base32,
    encrypt(seed, userId, purpose) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(aad(userId, purpose));
      const ciphertext = Buffer.concat([
        cipher.update(seed, "utf8"),
        cipher.final(),
      ]);
      return [
        "v1",
        iv.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
    },
    decrypt(envelope, userId, purpose) {
      try {
        const parts = envelope.split(".");
        if (
          parts.length !== 4 ||
          parts[0] !== "v1" ||
          parts.slice(1).some(p => !/^[A-Za-z0-9_-]+$/.test(p))
        )
          throw new Error();
        const [, iv, tag, ciphertext] = parts.map((p, i) =>
          i ? Buffer.from(p, "base64url") : Buffer.alloc(0)
        );
        if (
          iv.length !== 12 ||
          tag.length !== 16 ||
          ciphertext.length > 128 ||
          ciphertext.length === 0
        )
          throw new Error();
        const decipher = createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAAD(aad(userId, purpose));
        decipher.setAuthTag(tag);
        const seed = Buffer.concat([
          decipher.update(ciphertext),
          decipher.final(),
        ]).toString("utf8");
        if (!/^[A-Z2-7]{32}$/.test(seed)) throw new Error();
        return seed;
      } catch {
        throw new Error("MFA cryptography unavailable.");
      }
    },
    uri: (secret, label) => totp(secret, label).toString(),
    acceptedStep(secret, code, now, lastStep) {
      if (!/^[0-9]{6}$/.test(code)) return null;
      const current = Math.floor(now.getTime() / 30_000);
      // Explicit current/previous enumeration: a symmetric library window would accept future codes.
      for (const step of [current, current - 1]) {
        if (step < 0 || (lastStep !== null && step <= lastStep)) continue;
        const expected = totp(secret).generate({ timestamp: step * 30_000 });
        if (timingSafeEqual(Buffer.from(expected), Buffer.from(code)))
          return step;
      }
      return null;
    },
    recoveryCodes: () =>
      Array.from({ length: 10 }, () =>
        randomBytes(20).toString("hex").toUpperCase().match(/.{8}/g)!.join("-")
      ),
    recoveryHash(code) {
      if (
        typeof code !== "string" ||
        code.length > 64 ||
        !/^[A-Fa-f0-9 -]+$/.test(code)
      )
        return null;
      const normalized = code.replace(/[ -]/g, "").toUpperCase();
      return /^[A-F0-9]{40}$/.test(normalized)
        ? hash(`portal:mfa:recovery:v1:${normalized}`)
        : null;
    },
  };
}
