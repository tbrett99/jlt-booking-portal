import { TRPCError } from "@trpc/server";
import { grokContentMutationPaths } from "./read-only-query-paths";

const reviewedErrors = {
  session: {
    code: "FORBIDDEN",
    message: "Use your own signed Portal session without impersonation to save content.",
  },
  account: {
    code: "FORBIDDEN",
    message: "Saving content requires your current enabled, unmerged Portal account with an eligible status.",
  },
  role: {
    code: "FORBIDDEN",
    message: "Saving email drafts requires your existing admin or super_admin role.",
  },
  draft: {
    code: "FORBIDDEN",
    message: "Only your own unsent email drafts with no send attempts can be edited.",
  },
  moderation: {
    code: "FORBIDDEN",
    message: "Only your own Community posts can be edited; pinning, hiding, and required confirmations are not allowed.",
  },
  category: {
    code: "FORBIDDEN",
    message: "This Community category is unavailable to your existing account role.",
  },
  not_found: {
    code: "NOT_FOUND",
    message: "This Community post is unavailable.",
  },
  input: {
    code: "BAD_REQUEST",
    message: "Check the email draft or Community post content fields.",
  },
  filters: {
    code: "BAD_REQUEST",
    message: "Invalid campaign segment filters.",
  },
  urls: {
    code: "BAD_REQUEST",
    message: "Community links must use HTTP or HTTPS.",
  },
  storage: {
    code: "INTERNAL_SERVER_ERROR",
    message: "Content could not be saved. Check the current state before retrying.",
  },
} as const;

export type GrokContentErrorReason = keyof typeof reviewedErrors;

// Only object identity created here is trusted, never a property, symbol, cause,
// copied error, or a client-supplied reason. Keep the association server-only.
const markedReasons = new WeakMap<TRPCError, GrokContentErrorReason>();

function fixedError(options: {
  code: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "INTERNAL_SERVER_ERROR";
  message: string;
}): TRPCError {
  const error = new TRPCError(options);
  // The default tRPC development formatter must not add server debug frames.
  error.stack = undefined;
  return error;
}

export function grokContentError(reason: GrokContentErrorReason): TRPCError {
  // Fail closed even if an untyped caller supplies an invalid reason at runtime.
  const safeReason =
    typeof reason === "string" && Object.hasOwn(reviewedErrors, reason)
      ? reason
      : "storage";
  const error = fixedError(reviewedErrors[safeReason]);
  markedReasons.set(error, safeReason);
  return error;
}

/** Only called for bot failures by the existing read-only boundary. This does
 * not authorize a route, change identity, or alter errors for human accounts. */
export function safeGrokContentResponseError(
  path: string,
  error: TRPCError
): TRPCError | undefined {
  if (!grokContentMutationPaths.has(path)) return undefined;

  const reason = markedReasons.get(error);
  if (reason !== undefined) return grokContentError(reason);

  // Read only a plain own code value. Do not invoke accessors or reflect over
  // arbitrary error fields; hostile proxies fail closed to the fixed fallback.
  let code: unknown;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, "code");
    if (descriptor && "value" in descriptor) code = descriptor.value;
  } catch {
    // No error details, including reflection failures, leave this boundary.
  }
  switch (code) {
    case "BAD_REQUEST":
      return grokContentError("input");
    case "FORBIDDEN":
      return fixedError({
        code: "FORBIDDEN",
        message: "Your current content permissions do not allow this change.",
      });
    case "NOT_FOUND":
      return fixedError({
        code: "NOT_FOUND",
        message: "The requested content is unavailable.",
      });
    default:
      return grokContentError("storage");
  }
}
