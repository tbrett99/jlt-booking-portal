import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { ShieldAlert } from "lucide-react";

/** Safe auth.me metadata, validated by the server; never session credentials. */
export interface SupportImpersonationMetadata {
  mode: "staff_support_v1";
  actorId: number;
  targetId: number;
  targetName: string;
}

export function supportMetadata(
  user: unknown
): SupportImpersonationMetadata | null {
  const value = (
    user as { supportImpersonation?: SupportImpersonationMetadata } | null
  )?.supportImpersonation;
  return value?.mode === "staff_support_v1" &&
    Number.isSafeInteger(value.actorId) &&
    value.actorId > 0 &&
    Number.isSafeInteger(value.targetId) &&
    value.targetId > 0 &&
    typeof value.targetName === "string"
    ? value
    : null;
}

/** A UI hint only. It can request signed status, but cannot authorize or unlock anything. */
export function hasImpersonationHint() {
  try {
    return document.cookie
      .split(";")
      .some(cookie => cookie.trim() === "is_impersonating=1");
  } catch {
    return false;
  }
}

export const SUPPORT_EXIT_GUIDANCE =
  "Return to staff could not be confirmed. This page remains locked. Retry, or sign out and use your usual staff sign-in if your staff session has ended. Do not enter the agent's credentials.";
export const SUPPORT_SIGN_IN_GUIDANCE =
  "Your staff session could not be restored. Sign in to your staff account using your usual sign-in page. The agent's credentials are not needed. Drafts have been discarded.";

interface BannerProps {
  /** Supplied by the shared guard; no extra auth query is needed. */
  metadata?: SupportImpersonationMetadata | null;
  supportSession?: boolean;
  legacyTargetName?: string | null;
  onExit?: () => void;
  busy?: boolean;
}

function Banner({
  metadata,
  supportSession,
  legacyTargetName,
  onExit,
  busy,
}: BannerProps) {
  if (!supportSession && !legacyTargetName) return null;
  return (
    <aside
      role="status"
      aria-label={
        supportSession
          ? "Staff support session"
          : "Unverified impersonation indicator"
      }
      data-impersonation-banner=""
      className="sticky top-0 z-[90] flex flex-wrap items-center justify-between gap-3 bg-amber-400 px-4 py-3 text-amber-950 shadow-md"
    >
      <div className="flex items-start gap-2 text-sm">
        <ShieldAlert size={18} aria-hidden="true" className="shrink-0" />
        <div>
          <strong>
            Viewing as {metadata?.targetName || legacyTargetName || "agent"}
          </strong>
          {supportSession ? (
            <p>
              Staff support session. Account security and Orbit/SSO are
              unavailable.
            </p>
          ) : (
            <p>
              Unverified impersonation indicator. Server access checks still
              apply.
            </p>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={onExit}
        disabled={busy}
        className="shrink-0 rounded-md bg-amber-950 px-3 py-2 text-xs font-semibold text-amber-50 hover:bg-amber-900 disabled:opacity-60"
      >
        {busy
          ? "Restoring…"
          : supportSession
            ? "Return to staff account"
            : "Stop Impersonating"}
      </button>
    </aside>
  );
}

/** Only the old, standalone DashboardLayout needs its own auth read. */
function StandaloneBanner() {
  const me = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const metadata = supportMetadata(me.data);
  const legacyTargetName =
    !metadata && hasImpersonationHint() && me.data
      ? me.data.name || me.data.email || "account"
      : null;
  async function exit() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await utils.client.users.stopImpersonating.mutate();
      if (result.success === true) {
        await queryClient.cancelQueries();
        queryClient.clear();
        window.location.assign("/users");
      } else {
        setMessage(SUPPORT_EXIT_GUIDANCE);
      }
    } catch {
      setMessage(SUPPORT_EXIT_GUIDANCE);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Banner
        metadata={metadata}
        supportSession={Boolean(metadata)}
        legacyTargetName={legacyTargetName}
        onExit={() => void exit()}
        busy={busy}
      />
      {message && <p role="alert">{message}</p>}
    </>
  );
}

export function ImpersonationBanner(props: BannerProps = {}) {
  const shell = usePortalSessionLock();
  if (props.onExit) return <Banner {...props} />;
  // The current shared shell owns the only banner, even when DashboardLayout mounts.
  if (shell.managesImpersonationBanner) return null;
  return <StandaloneBanner />;
}
