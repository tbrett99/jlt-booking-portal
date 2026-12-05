import { TRPCError } from "@trpc/server";
import {
  readonlyQueryPaths,
  readOnlyMutationPaths,
} from "./read-only-query-paths";
import { isReadOnlyPortalAccount } from "./read-only-identity";

export {
  READ_ONLY_PORTAL_EMAIL,
  isReadOnlyPortalAccount,
} from "./read-only-identity";
export const READ_ONLY_MESSAGE = "This account is read-only.";
export const READONLY_MESSAGE = READ_ONLY_MESSAGE;

const SAFE_RESPONSE_MESSAGE =
  "Read-only response could not be returned safely.";
const blockedCredentialKeys = new Set([
  "password",
  "temppassword",
  "passwordhash",
  "secret",
  "apikey",
  "token",
  "accesstoken",
  "refreshtoken",
  "clientsecret",
  "secrethash",
  "keyhash",
  "credential",
  "credentials",
  "encrypted",
  "encryptedpassword",
  "passwordencrypted",
  "hash",
  "resettoken",
  "codeverifier",
  "privatekey",
  "sharedsecret",
  "rawkey",
  "rawsecret",
  "keyprefix",
  "username",
  "loginusername",
  "adminusername",
  "aviateusername",
  "agencyid",
  "loginurl",
  "signingurl",
  "ssourl",
  "resumeurl",
  "billingrequestflowurl",
  "authorizationurl",
  "authorisationurl",
  "eventurl",
  "meetingurl",
  "providerbookinguid",
  "providerseatuid",
]);
const MAX_DEPTH = 64;
const MAX_NODES = 100_000;

export type ReadOnlyOperationType = "query" | "mutation" | "subscription";

export function assertReadOnlyPortalOperationAllowed(
  user: { email?: unknown } | null | undefined,
  path: string,
  type: ReadOnlyOperationType,
  queryAllowlist: ReadonlySet<string> = readonlyQueryPaths
): void {
  if (!isReadOnlyPortalAccount(user)) return;
  if (type === "query" && queryAllowlist.has(path)) return;
  if (
    type === "mutation" &&
    (path === "auth.logout" || path === "auth.changePassword")
  )
    return;
  if (type === "mutation" && readOnlyMutationPaths.has(path)) return;
  throw new TRPCError({ code: "FORBIDDEN", message: READ_ONLY_MESSAGE });
}

function credentialKey(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
  if (normalized === "mustchangepassword") return false;
  return (
    blockedCredentialKeys.has(normalized) ||
    /password|secret|token$|tokenprefix$|tokenhash$/.test(normalized)
  );
}

function safeResponseError(
  code: "FORBIDDEN" | "INTERNAL_SERVER_ERROR" = "FORBIDDEN"
): TRPCError {
  return new TRPCError({ code, message: SAFE_RESPONSE_MESSAGE });
}

export function readonlySafeResponseError(
  code: string = "INTERNAL_SERVER_ERROR"
): TRPCError {
  const safeCode = code === "FORBIDDEN" ? "FORBIDDEN" : "INTERNAL_SERVER_ERROR";
  return safeResponseError(safeCode);
}

function isObjectLike(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** Clone response data without invoking getters/toJSON, omitting credential-shaped own keys. */
export function sanitizeReadOnlyResult<T>(value: T): T {
  const seen = new WeakMap<object, unknown>();
  let nodes = 0;
  const clone = (input: unknown, depth: number): unknown => {
    if (typeof input === "string") {
      // Known application-token notes are displayable after removing their bearer prefix.
      const text = input.replace(/^APP_TOKEN:[^\n]+\n?/gm, "");
      // Do not transfer known payment, sign-in, reset or signing capabilities in HTML/text.
      return text.replace(
        /(?:https?:\/\/[^\s<>"']+)?(?:\/api\/pay\/|\/api\/auth\/jlt\/magic\?|\/reset-password\?|\/sign-contract\?|\/join\?)[^\s<>"']*/gi,
        "[restricted link]"
      );
    }
    if (!isObjectLike(input)) return input;
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw safeResponseError();
    const prior = seen.get(input);
    if (prior !== undefined) return prior;
    if (input instanceof Date) return new Date(input.getTime());
    if (input instanceof RegExp) return new RegExp(input.source, input.flags);
    if (input instanceof Map) {
      const output = new Map<unknown, unknown>();
      seen.set(input, output);
      input.forEach((item, key) => {
        if (typeof key === "string" && credentialKey(key)) return;
        output.set(clone(key, depth + 1), clone(item, depth + 1));
      });
      return output;
    }
    if (input instanceof Set) {
      const output = new Set<unknown>();
      seen.set(input, output);
      input.forEach(item => output.add(clone(item, depth + 1)));
      return output;
    }
    if (ArrayBuffer.isView(input)) {
      if (input instanceof DataView) return new DataView(input.buffer.slice(0));
      return new (input.constructor as any)(input as any);
    }
    if (input instanceof ArrayBuffer) return input.slice(0);

    let keys: (string | symbol)[];
    try {
      keys = Reflect.ownKeys(input);
    } catch {
      throw safeResponseError();
    }
    const output: any = Array.isArray(input)
      ? []
      : Object.create(
          Object.getPrototypeOf(input) === null ? null : Object.prototype
        );
    seen.set(input, output);
    for (const key of keys) {
      if (Array.isArray(input) && key === "length") continue;
      if (
        typeof key === "string" &&
        (credentialKey(key) ||
          key === "__proto__" ||
          key === "constructor" ||
          key === "prototype")
      )
        continue;
      let descriptor: PropertyDescriptor | undefined;
      try {
        descriptor = Object.getOwnPropertyDescriptor(input, key);
      } catch {
        throw safeResponseError();
      }
      if (!descriptor || !("value" in descriptor)) continue;
      try {
        Object.defineProperty(output, key, {
          value: clone(descriptor.value, depth + 1),
          enumerable: descriptor.enumerable,
          configurable: true,
          writable: true,
        });
      } catch {
        throw safeResponseError();
      }
    }
    return output;
  };
  try {
    return clone(value, 0) as T;
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw safeResponseError();
  }
}

export { SAFE_RESPONSE_MESSAGE };
