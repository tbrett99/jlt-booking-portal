import { httpLink, splitLink, type TRPCLink } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../../../server/routers";

export interface PortalSessionTransportOptions {
  url: string;
  fetch?: typeof globalThis.fetch;
}

export function isIndependentPortalSessionOperation(op: {
  type: string;
  path: string;
}): boolean {
  return (
    (op.type === "query" && op.path === "portalSession.status") ||
    (op.type === "mutation" && op.path === "portalSession.activity")
  );
}

/** Only the session check and trusted-activity renewal bypass general batches.
 * Everything else retains the supplied links, including auth.me isolation.
 * No deadlines, retries, or fallback requests are added to session operations.
 */
export function portalSessionIsolationLink(
  fallback: TRPCLink<AppRouter>,
  options: PortalSessionTransportOptions
): TRPCLink<AppRouter> {
  const fetcher =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return splitLink({
    condition: isIndependentPortalSessionOperation,
    true: httpLink({
      url: options.url,
      transformer: superjson,
      fetch(input, init) {
        return fetcher(input, { ...(init ?? {}), credentials: "include" });
      },
    }),
    false: fallback,
  });
}
