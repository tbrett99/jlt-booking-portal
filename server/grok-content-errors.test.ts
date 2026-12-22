import { describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { COOKIE_NAME } from "../shared/const";
import type { TrpcContext } from "./_core/context";
import { protectedProcedure, router } from "./_core/trpc";
import {
  grokContentError,
  safeGrokContentResponseError,
  type GrokContentErrorReason,
} from "./grok-content-errors";
import {
  assertReadOnlyPortalOperationAllowed,
  READ_ONLY_MESSAGE,
  SAFE_RESPONSE_MESSAGE,
} from "./read-only-account";
import { grokContentMutationPaths } from "./read-only-query-paths";

type ErrorCode = TRPCError["code"];
const paths = [
  "crm.campaigns.create",
  "crm.campaigns.update",
  "community.create",
  "community.update",
] as const;
const reviewed: Array<{
  reason: GrokContentErrorReason;
  code: ErrorCode;
  status: number;
  message: string;
}> = [
  { reason: "session", code: "FORBIDDEN", status: 403, message: "Use your own signed Portal session without impersonation to save content." },
  { reason: "account", code: "FORBIDDEN", status: 403, message: "Saving content requires your current enabled, unmerged Portal account with an eligible status." },
  { reason: "role", code: "FORBIDDEN", status: 403, message: "Saving email drafts requires your existing admin or super_admin role." },
  { reason: "draft", code: "FORBIDDEN", status: 403, message: "Only your own unsent email drafts with no send attempts can be edited." },
  { reason: "moderation", code: "FORBIDDEN", status: 403, message: "Only your own Community posts can be edited; pinning, hiding, and required confirmations are not allowed." },
  { reason: "category", code: "FORBIDDEN", status: 403, message: "This Community category is unavailable to your existing account role." },
  { reason: "not_found", code: "NOT_FOUND", status: 404, message: "This Community post is unavailable." },
  { reason: "input", code: "BAD_REQUEST", status: 400, message: "Check the email draft or Community post content fields." },
  { reason: "filters", code: "BAD_REQUEST", status: 400, message: "Invalid campaign segment filters." },
  { reason: "urls", code: "BAD_REQUEST", status: 400, message: "Community links must use HTTP or HTTPS." },
  { reason: "storage", code: "INTERNAL_SERVER_ERROR", status: 500, message: "Content could not be saved. Check the current state before retrying." },
];
const inputMessage = reviewed.find(item => item.reason === "input")!.message;
const storageMessage = reviewed.find(item => item.reason === "storage")!.message;
const permissionMessage = "Your current content permissions do not allow this change.";
const unavailableMessage = "The requested content is unavailable.";
const secret = "PRIVATE_PROVIDER_TOKEN_sql_user_content_9b914";
const fallbackCases: Array<{
  inputCode: ErrorCode;
  outputCode: ErrorCode;
  status: number;
  message: string;
}> = [
  { inputCode: "BAD_REQUEST", outputCode: "BAD_REQUEST", status: 400, message: inputMessage },
  { inputCode: "FORBIDDEN", outputCode: "FORBIDDEN", status: 403, message: permissionMessage },
  { inputCode: "NOT_FOUND", outputCode: "NOT_FOUND", status: 404, message: unavailableMessage },
  ...([
    "INTERNAL_SERVER_ERROR", "UNAUTHORIZED", "CONFLICT", "TIMEOUT", "PARSE_ERROR",
    "METHOD_NOT_SUPPORTED", "TOO_MANY_REQUESTS", "BAD_GATEWAY", "SERVICE_UNAVAILABLE",
    "PRECONDITION_FAILED", "UNPROCESSABLE_CONTENT", "PAYLOAD_TOO_LARGE", "NOT_IMPLEMENTED",
    "GATEWAY_TIMEOUT", "CLIENT_CLOSED_REQUEST",
  ] as ErrorCode[]).map(inputCode => ({
    inputCode, outputCode: "INTERNAL_SERVER_ERROR" as const, status: 500, message: storageMessage,
  })),
];

function assertSafeError(error: TRPCError | undefined, code: ErrorCode, message: string) {
  expect(error).toBeInstanceOf(TRPCError);
  expect(error).toMatchObject({ code, message });
  expect(error!.cause).toBeUndefined();
  expect(error!.stack).toBeUndefined();
  expect(Object.getOwnPropertyDescriptor(error!, "data")).toBeUndefined();
  expect(JSON.stringify(error)).not.toContain(secret);
}

function providerError(code: ErrorCode): TRPCError {
  const error = new TRPCError({ code, message: secret, cause: new Error(secret) });
  Object.assign(error, { data: { token: secret }, reason: "session" });
  return error;
}

describe("fixed server-only Grok content errors", () => {
  it("uses precisely the existing four content mutation paths", () => {
    expect(Array.from(grokContentMutationPaths)).toEqual(paths);
  });

  it.each(reviewed)("creates reviewed $reason errors without causes or debug data", ({ reason, code, message }) => {
    assertSafeError(grokContentError(reason), code, message);
  });

  it.each(paths)("projects every marked reason from the fixed mapping on %s", path => {
    for (const { reason, code, message } of reviewed) {
      const source = grokContentError(reason);
      source.message = secret;
      source.code = "TIMEOUT";
      Object.assign(source, { cause: new Error(secret), data: { token: secret }, reason: "urls", stack: secret });
      const safe = safeGrokContentResponseError(path, source);
      expect(safe).not.toBe(source);
      assertSafeError(safe, code, message);
    }
  });

  it.each(fallbackCases)("maps unmarked $inputCode to a fixed $outputCode response", ({ inputCode, outputCode, message }) => {
    for (const path of paths) {
      assertSafeError(safeGrokContentResponseError(path, providerError(inputCode)), outputCode, message);
    }
  });

  it("does not trust copied marks, prototypes, messages, symbols, data, or causes", () => {
    const marked = grokContentError("session");
    const copied = new TRPCError({ code: "FORBIDDEN", message: marked.message, cause: marked });
    Object.assign(copied, marked, { reason: "session", grokContentReason: "session", data: marked });
    Object.defineProperty(copied, Symbol.for("grokContentReason"), { value: "session" });
    assertSafeError(safeGrokContentResponseError(paths[0], copied), "FORBIDDEN", permissionMessage);
    const inherited = Object.create(marked) as TRPCError;
    assertSafeError(safeGrokContentResponseError(paths[0], inherited), "INTERNAL_SERVER_ERROR", storageMessage);
  });

  it("does not read message, cause, data, stack, serialization, or reflection getters", () => {
    const read = vi.fn(() => { throw new Error(secret); });
    const error = providerError("FORBIDDEN");
    // V8 can materialize a lazy stack while redefining other Error properties;
    // remove it before installing the deliberately hostile message accessor.
    delete error.stack;
    for (const key of ["message", "cause", "data", "stack", "toJSON", "reason", "grokContentReason"]) {
      Object.defineProperty(error, key, { configurable: true, get: read });
    }
    assertSafeError(safeGrokContentResponseError(paths[1], error), "FORBIDDEN", permissionMessage);
    expect(read).not.toHaveBeenCalled();
    Object.defineProperty(error, "code", { configurable: true, get: read });
    assertSafeError(safeGrokContentResponseError(paths[1], error), "INTERNAL_SERVER_ERROR", storageMessage);
    expect(read).not.toHaveBeenCalled();
  });

  it("uses only the private association even when a marked error has hostile getters", () => {
    const error = grokContentError("draft");
    const read = vi.fn(() => { throw new Error(secret); });
    for (const key of ["message", "cause", "data", "code", "stack"]) {
      Object.defineProperty(error, key, { configurable: true, get: read });
    }
    assertSafeError(safeGrokContentResponseError(paths[2], error), "FORBIDDEN", reviewed[3].message);
    expect(read).not.toHaveBeenCalled();
  });

  it("fails closed for thrown reflection traps without reading other properties", () => {
    const get = vi.fn(() => { throw new Error(secret); });
    const reflect = vi.fn(() => { throw new Error(secret); });
    const proxy = new Proxy(providerError("BAD_REQUEST"), {
      get,
      ownKeys: reflect,
      getOwnPropertyDescriptor: reflect,
    });
    assertSafeError(safeGrokContentResponseError(paths[3], proxy), "INTERNAL_SERVER_ERROR", storageMessage);
    expect(get).not.toHaveBeenCalled();
    expect(reflect).toHaveBeenCalledTimes(1);
  });

  it.each(["__proto__", "constructor", "toString", secret, undefined, null, {}])("fails closed for an invalid runtime reason %s", reason => {
    assertSafeError(grokContentError(reason as GrokContentErrorReason), "INTERNAL_SERVER_ERROR", storageMessage);
  });

  it.each([
    "crm.campaigns.send", "crm.campaigns.delete", "community.delete", "community.addComment",
    "community.createPost", "community.updatePost", "crm.campaigns.create.extra",
    "community.update.extra", "community.create/", "community.create?x=1",
    "Community.create", " community.create", "community.create ", "bookings.create", "auth.me", "",
  ])("does not project or inspect errors outside the exact paths: %s", path => {
    const inspect = vi.fn(() => { throw new Error(secret); });
    const error = new Proxy(grokContentError("session"), {
      get: inspect, ownKeys: inspect, getOwnPropertyDescriptor: inspect,
    });
    expect(safeGrokContentResponseError(path, error)).toBeUndefined();
    expect(inspect).not.toHaveBeenCalled();
  });
});

const bot = {
  id: 7001, openId: "synthetic_content_bot", email: "1t0pbsh3@mail.grokbot.com",
  role: "super_admin", name: "Synthetic content bot", isActive: true, portalStatus: "active",
};
const human = { ...bot, id: 7002, openId: "synthetic_human", email: "human@example.test" };

function syntheticContext(user = bot): TrpcContext {
  return {
    user,
    // Deliberately inert and never verified: these tests exercise real middleware
    // and HTTP transport, not session auth, actual services, or the database.
    req: { headers: { cookie: `${COOKIE_NAME}=inert.synthetic.cookie` }, protocol: "https" },
    res: { cookie() {}, clearCookie() {}, setHeader() {} },
  } as unknown as TrpcContext;
}

function syntheticRouter(makeError: () => TRPCError) {
  const resolver = vi.fn((): never => { throw makeError(); });
  const mutation = () => protectedProcedure.mutation(resolver);
  const testRouter = router({
    crm: router({ campaigns: router({ create: mutation(), update: mutation(), send: mutation() }) }),
    community: router({ create: mutation(), update: mutation(), delete: mutation() }),
    bookings: router({ create: mutation() }),
    // An allowed read whose failure must still use the global generic projection.
    auth: router({ me: protectedProcedure.query(resolver) }),
  });
  return { testRouter, resolver };
}

async function httpError(
  testRouter: ReturnType<typeof syntheticRouter>["testRouter"],
  path: string,
  user = bot,
  method: "GET" | "POST" = "POST"
) {
  // fetchRequestHandler handles an in-memory Request directly: no listener,
  // network fetch, app router, provider, SDK authentication, or DB is involved.
  const response = await fetchRequestHandler({
    endpoint: "/api/trpc",
    router: testRouter,
    createContext: () => syntheticContext(user),
    req: new Request(`https://portal.example.test/api/trpc/${path}`, {
      method,
      ...(method === "POST" ? {
        headers: { "content-type": "application/json", cookie: `${COOKIE_NAME}=inert.synthetic.cookie` },
        body: JSON.stringify({ json: {} }),
      } : {}),
    }),
  });
  const text = await response.text();
  return { status: response.status, text, error: JSON.parse(text).error.json };
}

describe("real protectedProcedure readOnlyBoundary and HTTP content diagnostics", () => {
  it.each(reviewed)("returns reviewed $reason diagnostics through each real route with HTTP $status", async ({ reason, code, status, message }) => {
    const { testRouter, resolver } = syntheticRouter(() => grokContentError(reason));
    for (const path of paths) {
      const result = await httpError(testRouter, path);
      expect(result.status).toBe(status);
      expect(result.error).toMatchObject({ message, data: { code, httpStatus: status, path } });
      expect(result.error.data.stack).toBeUndefined();
      expect(result.text).not.toContain(secret);
      expect(result.error.cause).toBeUndefined();
    }
    expect(resolver).toHaveBeenCalledTimes(4);
  });

  it.each(fallbackCases)("safely projects hostile unmarked $inputCode errors through the HTTP boundary", async ({ inputCode, outputCode, status, message }) => {
    const { testRouter } = syntheticRouter(() => providerError(inputCode));
    for (const path of paths) {
      const result = await httpError(testRouter, path);
      expect(result.status).toBe(status);
      expect(result.error).toMatchObject({ message, data: { code: outputCode, httpStatus: status } });
      expect(result.error.data.stack).toBeUndefined();
      expect(result.text).not.toContain(secret);
      expect(result.error.cause).toBeUndefined();
    }
  });

  it("never reads hostile error payload getters through the actual HTTP adapter", async () => {
    const read = vi.fn(() => { throw new Error(secret); });
    const { testRouter } = syntheticRouter(() => {
      const error = providerError("BAD_REQUEST");
      delete error.stack;
      for (const key of ["message", "cause", "data", "stack", "toJSON"]) {
        Object.defineProperty(error, key, { configurable: true, get: read });
      }
      return error;
    });
    const result = await httpError(testRouter, paths[0]);
    expect(result.status).toBe(400);
    expect(result.error.message).toBe(inputMessage);
    expect(result.text).not.toContain(secret);
    expect(read).not.toHaveBeenCalled();
  });

  it.each(paths)("leaves human errors unchanged for %s", async path => {
    const original = providerError("CONFLICT");
    const { testRouter } = syntheticRouter(() => original);
    const result = await httpError(testRouter, path, human);
    expect(result.status).toBe(409);
    expect(result.error).toMatchObject({ message: secret, data: { code: "CONFLICT" } });
  });

  it("preserves original error identity for a human caller", async () => {
    const original = providerError("FORBIDDEN");
    const { testRouter } = syntheticRouter(() => original);
    await expect(testRouter.createCaller(syntheticContext(human)).community.update()).rejects.toBe(original);
  });

  it.each(["crm.campaigns.send", "community.delete", "bookings.create"])("keeps unrelated bot mutations globally denied before the resolver: %s", async path => {
    const { testRouter, resolver } = syntheticRouter(() => grokContentError("session"));
    const result = await httpError(testRouter, path);
    expect(result.status).toBe(403);
    expect(result.error).toMatchObject({ message: READ_ONLY_MESSAGE, data: { code: "FORBIDDEN" } });
    expect(resolver).not.toHaveBeenCalled();
  });

  it.each(["FORBIDDEN", "BAD_REQUEST", "NOT_FOUND", "INTERNAL_SERVER_ERROR"] as ErrorCode[])("keeps failures on unrelated allowed bot reads generic: %s", async code => {
    const { testRouter, resolver } = syntheticRouter(() => providerError(code));
    const result = await httpError(testRouter, "auth.me", bot, "GET");
    expect(result.status).toBe(code === "FORBIDDEN" ? 403 : 500);
    expect(result.error.message).toBe(SAFE_RESPONSE_MESSAGE);
    expect(result.text).not.toContain(secret);
    expect(resolver).toHaveBeenCalledOnce();
  });

  it("does not expand the global bot write policy or allow content routes as queries", () => {
    for (const path of paths) {
      expect(() => assertReadOnlyPortalOperationAllowed(bot, path, "mutation")).not.toThrow();
      for (const type of ["query", "subscription"] as const) {
        expect(() => assertReadOnlyPortalOperationAllowed(bot, path, type)).toThrowError(
          expect.objectContaining({ code: "FORBIDDEN", message: READ_ONLY_MESSAGE })
        );
      }
    }
    for (const path of ["community.create.extra", "crm.campaigns.send", "community.delete", "bookings.create"]) {
      expect(() => assertReadOnlyPortalOperationAllowed(bot, path, "mutation")).toThrowError(
        expect.objectContaining({ code: "FORBIDDEN", message: READ_ONLY_MESSAGE })
      );
    }
  });
});
