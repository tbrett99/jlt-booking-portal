import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import type { PortalSessionUser } from "@/contexts/PortalSessionContext";
import { useBusinessStaffPortalAuthority } from "@/pages/business/BusinessStaffPortalLayout";
import { readBusinessStaffPermissions } from "@shared/business-staff";

export function isFullAdmin(
  user: PortalSessionUser | null | undefined
): boolean {
  return (
    !!user &&
    Number.isSafeInteger(user.id) &&
    user.id > 0 &&
    user.isActive === true &&
    ["admin", "super_admin"].includes(user.role) &&
    user.portalStatus === "active" &&
    !user.readOnly &&
    !user.mustChangePassword &&
    !("isBot" in user && user.isBot) &&
    !("isCron" in user && user.isCron) &&
    !("businessStaffOnly" in user && user.businessStaffOnly) &&
    !("supportImpersonation" in user && user.supportImpersonation) &&
    !("impersonatedBy" in user && user.impersonatedBy != null)
  );
}
export function sameAdmin(
  fresh: PortalSessionUser | null,
  original: PortalSessionUser | null
): boolean {
  return (
    isFullAdmin(fresh) &&
    !!original &&
    fresh!.id === original.id &&
    fresh!.openId === original.openId &&
    fresh!.role === original.role
  );
}
export function useOfferActor() {
  const { user, loading, error } = useAuth();
  const { locked } = usePortalSessionLock();
  const staff = useBusinessStaffPortalAuthority();
  const resourceAllowed =
    staff === null ||
    (staff.managed === true &&
      staff.active === true &&
      !!staff.membership &&
      readBusinessStaffPermissions(staff.membership.permissions)
        .resourceAccess);
  const impersonating =
    typeof document !== "undefined" &&
    document.cookie
      .split(";")
      .some(value => /^is_impersonating=(1|true)$/.test(value.trim()));
  const ready =
    resourceAllowed &&
    !loading &&
    !error &&
    !locked &&
    !!user &&
    Number.isSafeInteger(user.id) &&
    user.id > 0 &&
    user.isActive === true &&
    ["active", "onboarding", "in_notice"].includes(String(user.portalStatus)) &&
    !user.mustChangePassword &&
    !("isBot" in user && user.isBot) &&
    !("isCron" in user && user.isCron);
  const fullAdmin =
    ready && staff === null && !impersonating && isFullAdmin(user);
  const key = `${user?.id ?? "anonymous"}:${user?.openId ?? ""}:${user?.role ?? ""}:${user?.portalStatus ?? ""}:${ready}:${fullAdmin}:${impersonating}:${!!user?.readOnly}:${!!(user && "businessStaffOnly" in user && user.businessStaffOnly)}:${staff?.owner?.id ?? ""}:${staff?.membership?.id ?? ""}:${resourceAllowed}`;
  return { user, loading, ready, fullAdmin, key };
}

/** Imperative tRPC query, never a cross-account cached response. Cleanup and the
 * render-time owner check reject late actor/filter/selection results. No retry. */
export function useOwnedQuery<T>(
  owner: string,
  enabled: boolean,
  query: () => Promise<T>,
  errorText: string
) {
  const transport = useRef(query);
  transport.current = query;
  const mounted = useRef(false);
  const sequence = useRef(0);
  const live = useRef({ owner, enabled });
  live.current = { owner, enabled };
  const [state, setState] = useState<{
    owner: string;
    data?: T;
    loading: boolean;
    error?: string;
  }>();
  const refresh = useCallback(async (): Promise<T | null> => {
    if (!live.current.enabled) return null;
    const mine = owner;
    const request = ++sequence.current;
    const owns = () =>
      mounted.current &&
      sequence.current === request &&
      live.current.owner === mine &&
      live.current.enabled;
    setState(previous => ({
      owner: mine,
      data: previous?.owner === mine ? previous.data : undefined,
      loading: true,
    }));
    try {
      const data = await transport.current();
      if (!owns()) return null;
      setState({ owner: mine, data, loading: false });
      return data;
    } catch {
      if (owns())
        setState(previous => ({
          owner: mine,
          data: previous?.owner === mine ? previous.data : undefined,
          loading: false,
          error: errorText,
        }));
      return null;
    }
  }, [owner, errorText]);
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;
  useEffect(() => {
    mounted.current = true;
    if (enabled) void latestRefresh.current();
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, [owner, enabled]);
  const current = enabled && state?.owner === owner ? state : undefined;
  return {
    data: current?.data,
    loading: enabled && (!current || current.loading),
    error: current?.error,
    refresh,
  };
}
