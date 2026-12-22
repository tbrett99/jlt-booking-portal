import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import type { User } from "../../drizzle/schema";
import { sdk } from "./sdk";
import type { BusinessStaffAuthority } from "../business-staff-access";
import { HttpError } from "@shared/_core/errors";
import { TRPCError } from "@trpc/server";

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  user: User | null;
  /** True only when authentication failed for an unknown/infrastructure reason. */
  authenticationUnavailable?: boolean;
  /** Set only by server middleware, never from procedure input or session roles. */
  businessStaffAuthority?: BusinessStaffAuthority | null;
};

// Portal statuses that block all access
const BLOCKED_PORTAL_STATUSES = ['cancelled', 'paused', 'suspended'];

export async function createContext(
  opts: CreateExpressContextOptions
): Promise<TrpcContext> {
  let user: User | null = null;
  let authenticationUnavailable = false;

  try {
    user = await sdk.authenticateRequest(opts.req);
    // Deactivation is authoritative for every role, including already-issued admin sessions.
    // SDK-verified synthetic cron identities (id -1) are not database accounts.
    // Existing cancelled/paused/suspended restrictions remain unchanged.
    if (user && ((user.id > 0 && user.isActive !== true) || BLOCKED_PORTAL_STATUSES.includes((user as any).portalStatus))) {
      user = null;
    }
  } catch (error) {
    // Authentication is optional for public procedures.
    user = null;
    const isExplicitAuthDenial =
      (error instanceof HttpError && [401, 403].includes(error.statusCode)) ||
      (error instanceof TRPCError &&
        ["UNAUTHORIZED", "FORBIDDEN"].includes(error.code));
    authenticationUnavailable = !isExplicitAuthDenial;
  }

  return {
    req: opts.req,
    res: opts.res,
    user,
    ...(authenticationUnavailable ? { authenticationUnavailable: true } : {}),
  };
}
