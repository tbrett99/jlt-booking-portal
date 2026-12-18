import { createContext, useContext } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";

export type PortalSessionUser = NonNullable<
  inferRouterOutputs<AppRouter>["auth"]["me"]
>;

export interface PortalSessionLock {
  /** Only the guard's opaque, inert lock may suppress ordinary auth redirects. */
  locked: boolean;
  /** In-memory identity of the page owner; never an authority for server actions. */
  retainedUser: PortalSessionUser | null;
  /** Prevents the legacy DashboardLayout from mounting a duplicate banner/query. */
  managesImpersonationBanner?: boolean;
}

export const PortalSessionContext = createContext<PortalSessionLock>({
  locked: false,
  retainedUser: null,
});

export function usePortalSessionLock() {
  return useContext(PortalSessionContext);
}

// The global QueryCache error subscriber runs before React effects. Its existing
// redirect must ask this mounted guard first, or polling can discard drafts before
// useAuth gets a chance to render the opaque lock. No guard / opt-out => no bypass.
let unauthorizedBoundary: (() => boolean) | null = null;

export function registerPortalSessionUnauthorizedBoundary(
  boundary: () => boolean
) {
  unauthorizedBoundary = boundary;
  return () => {
    if (unauthorizedBoundary === boundary) unauthorizedBoundary = null;
  };
}

/** True only when a mounted, known-enabled session owner has been locked. */
export function lockPortalSessionOnUnauthorized() {
  return unauthorizedBoundary?.() === true;
}
