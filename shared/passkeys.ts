import { z } from "zod";

export const PASSKEY_RP_ID = "portal.thejltgroup.co.uk";
export const PASSKEY_ORIGIN = "https://portal.thejltgroup.co.uk";
export const PASSKEY_RP_NAME = "JLT Portal";
export const PASSKEY_MAX_CREDENTIALS = 8;

// Canonical unpadded base64url, including zero unused bits. Browser-safe: no Node dependencies.
export function isCanonicalBase64url(value: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return false;
  const last =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".indexOf(
      value.at(-1)!
    );
  return value.length % 4 === 2
    ? last % 16 === 0
    : value.length % 4 === 3
      ? last % 4 === 0
      : true;
}
const encoded = (max: number) =>
  z.string().min(1).max(max).refine(isCanonicalBase64url, "Invalid encoding");
export const passkeyCredentialIdSchema = encoded(1024);
export const passkeyLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine(v => !/[\x00-\x1f\x7f-\x9f]/.test(v), "Invalid label");
const password = z
  .string()
  .min(1)
  .max(72)
  .refine(v => new TextEncoder().encode(v).length <= 72, "Password too long");
const transports = z
  .array(
    z.enum(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"])
  )
  .max(7);
const extensions = z
  .object({
    appid: z.boolean().optional(),
    credProps: z.object({ rk: z.boolean().optional() }).strict().optional(),
    hmacCreateSecret: z.boolean().optional(),
    minPinLength: z.number().int().min(0).max(1024).optional(),
  })
  .strict();
const attachment = z.enum(["platform", "cross-platform"]).optional();
export const registrationResponseSchema = z
  .object({
    id: passkeyCredentialIdSchema,
    rawId: passkeyCredentialIdSchema,
    type: z.literal("public-key"),
    authenticatorAttachment: attachment,
    response: z
      .object({
        clientDataJSON: encoded(8192),
        attestationObject: encoded(65536),
        transports: transports.optional(),
        publicKey: encoded(16384).optional(),
        publicKeyAlgorithm: z.number().int().min(-65536).max(65536).optional(),
        authenticatorData: encoded(8192).optional(),
      })
      .strict(),
    clientExtensionResults: extensions,
  })
  .strict()
  .refine(v => v.id === v.rawId, "Credential identifiers differ");
export const authenticationResponseSchema = z
  .object({
    id: passkeyCredentialIdSchema,
    rawId: passkeyCredentialIdSchema,
    type: z.literal("public-key"),
    authenticatorAttachment: attachment,
    response: z
      .object({
        clientDataJSON: encoded(8192),
        authenticatorData: encoded(8192),
        signature: encoded(2048),
        userHandle: encoded(128),
      })
      .strict(),
    clientExtensionResults: extensions,
  })
  .strict()
  .refine(v => v.id === v.rawId, "Credential identifiers differ");
export const beginRegistrationInput = z
  .object({ password, label: passkeyLabelSchema })
  .strict();
export const finishRegistrationInput = z
  .object({ response: registrationResponseSchema })
  .strict();
export const removePasskeyInput = z
  .object({ credentialId: passkeyCredentialIdSchema, password })
  .strict();
export const finishAuthenticationInput = z
  .object({ response: authenticationResponseSchema })
  .strict();
export type PasskeyStatus = {
  available: boolean;
  canEnrol: boolean;
  credentials: {
    id: string;
    label: string;
    createdAt: Date;
    lastUsedAt: Date | null;
    deviceType: "singleDevice" | "multiDevice";
    backedUp: boolean;
  }[];
};
