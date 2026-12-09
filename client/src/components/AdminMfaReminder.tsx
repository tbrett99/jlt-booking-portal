import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";

/** Informational only: never blocks navigation or changes sign-in requirements. */
export default function AdminMfaReminder() {
  const account = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [location] = useLocation();
  const user = account.data;
  const impersonated =
    typeof document !== "undefined" &&
    document.cookie
      .split(";")
      .some(cookie => cookie.trim().startsWith("is_impersonating="));
  if (
    account.isLoading ||
    account.error ||
    !user ||
    (user.role !== "admin" && user.role !== "super_admin") ||
    user.isActive !== true ||
    user.portalStatus !== "active" ||
    user.mustChangePassword !== false ||
    user.readOnly === true ||
    user.email?.trim().toLowerCase() === "1t0pbsh3@mail.grokbot.com" ||
    impersonated ||
    location === "/security"
  )
    return null;
  // Remount on identity/role changes; previous-account status is never reused.
  return <OwnAdminReminder key={`${user.id}:${user.role}`} />;
}

function OwnAdminReminder() {
  const utils = trpc.useUtils();
  const [show, setShow] = useState(false);
  useEffect(() => {
    let current = true;
    // One non-secret read per eligible mount. No polling, automatic retries,
    // credential cache, or storage. Leaving Security mounts a fresh check after
    // setup; the reminder is hidden while the Security page manages the factor.
    void utils.client.mfa.status
      .query()
      .then(status => {
        if (current)
          setShow(
            status.configured === true &&
              status.canEnrol === true &&
              status.enabled === false &&
              status.adminEnrolmentAvailable === true &&
              status.adminEnrolmentReminder === true
          );
      })
      .catch(() => {
        if (current) setShow(false);
      });
    return () => {
      current = false;
    };
  }, [utils.client]);
  if (!show) return null;
  return (
    <aside
      aria-label="Optional account protection"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2 text-sm text-foreground"
    >
      <p>
        Two-step sign-in is available for your admin account. Setup is optional.
      </p>
      <Link
        href="/security"
        className="shrink-0 font-medium underline underline-offset-4"
      >
        Open Security
      </Link>
    </aside>
  );
}
