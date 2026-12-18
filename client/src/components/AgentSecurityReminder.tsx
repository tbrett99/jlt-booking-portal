import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ShieldCheck } from "lucide-react";

const DAY = 24 * 60 * 60 * 1000;
const fallback = new Map<string, number>();
type Mode = "authenticator" | "passkey";
const reminderKey = (id: number, mode: Mode) =>
  `portal-agent-security-invitation-v1:${id}:${mode}`;

// These timestamps only quiet invitations. They never affect server authority,
// factor status, session expiry, recovery, or access to Portal.
function recentlyShown(key: string): boolean {
  let value = fallback.get(key);
  try {
    const stored = window.localStorage.getItem(key);
    if (stored !== null) value = Number(stored);
  } catch {
    // Storage can be unavailable in private browsers. In-memory quieting remains.
  }
  const now = Date.now();
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= now &&
    now - value < DAY
  );
}
function remember(key: string): void {
  const now = Date.now();
  fallback.set(key, now);
  try {
    window.localStorage.setItem(key, String(now));
  } catch {
    // No credential, account details or security proof is stored here.
  }
}

/** Optional invitation only. The current application stays mounted underneath. */
export default function AgentSecurityReminder() {
  const account = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const lock = usePortalSessionLock();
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
    lock.locked ||
    !user ||
    !Number.isSafeInteger(user.id) ||
    user.id <= 0 ||
    user.role !== "agent" ||
    user.isActive !== true ||
    user.portalStatus !== "active" ||
    user.mustChangePassword !== false ||
    user.loginMethod !== "password" ||
    user.readOnly === true ||
    user.email?.trim().toLowerCase() === "1t0pbsh3@mail.grokbot.com" ||
    ("supportImpersonation" in user && user.supportImpersonation) ||
    impersonated ||
    location === "/security" ||
    location === "/login" ||
    location === "/reset-password" ||
    location === "/change-password" ||
    location.startsWith("/join") ||
    location.startsWith("/oauth")
  )
    return null;
  return (
    <OwnAgentInvitation
      key={`${user.id}:${user.role}:${user.openId}`}
      userId={user.id}
      location={location}
    />
  );
}

function OwnAgentInvitation({
  userId,
  location,
}: {
  userId: number;
  location: string;
}) {
  const utils = trpc.useUtils();
  const [mode, setMode] = useState<Mode | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let current = true;
    setMode(null);
    setOpen(false);
    // Direct read: no status or credential material is added to QueryClient.
    void utils.client.mfa.status
      .query()
      .then(async status => {
        if (
          !current ||
          status.configured !== true ||
          status.canEnrol !== true ||
          status.agentEnrolmentAvailable !== true ||
          status.agentRolloutReminderEnabled !== true
        )
          return;
        if (status.enabled === false) {
          if (status.agentEnrolmentReminder !== true) return;
          setMode("authenticator");
          // Only the landing screen opens a popup. A deep-linked booking or
          // assessment gets the quiet banner, never an interruption mid-work.
          const key = reminderKey(userId, "authenticator");
          if (
            (location === "/" || location === "/dashboard") &&
            !recentlyShown(key)
          ) {
            remember(key);
            setOpen(true);
          }
          return;
        }
        if (status.enabled !== true) return;
        const key = reminderKey(userId, "passkey");
        if (recentlyShown(key)) return;
        const passkeys = await utils.client.passkeys.status.query();
        if (
          current &&
          passkeys.available === true &&
          passkeys.canEnrol === true &&
          passkeys.credentials.length === 0
        )
          setMode("passkey");
      })
      .catch(() => {
        if (current) {
          setMode(null);
          setOpen(false);
        }
      });
    return () => {
      current = false;
    };
  }, [utils.client, userId, location]);

  if (!mode) return null;
  const dismissPopup = () => {
    remember(reminderKey(userId, "authenticator"));
    setOpen(false);
  };
  return (
    <>
      <aside
        aria-label="Agent account protection"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-primary/5 px-4 py-2 text-sm"
      >
        <p>
          {mode === "authenticator"
            ? "Protect your Portal account with an Authenticator app. Setup is available now."
            : "Your Authenticator is set up. Add an optional passkey for easier sign-in."}
        </p>
        <div className="flex shrink-0 items-center gap-3">
          <Link
            href="/security"
            className="font-medium underline underline-offset-4"
          >
            {mode === "authenticator"
              ? "Set up account security"
              : "Add a passkey"}
          </Link>
          {mode === "passkey" && (
            <button
              type="button"
              className="text-muted-foreground underline underline-offset-4"
              onClick={() => {
                remember(reminderKey(userId, "passkey"));
                setMode(null);
              }}
            >
              Not now
            </button>
          )}
        </div>
      </aside>
      <Dialog open={open} onOpenChange={next => !next && dismissPopup()}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <ShieldCheck
              className="mb-1 h-9 w-9 text-primary"
              aria-hidden="true"
            />
            <DialogTitle>Protect your Portal account</DialogTitle>
            <DialogDescription>
              Two-step sign-in and optional passkeys are now available to
              agents.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p>
              First, connect an Authenticator app and save your recovery codes.
              Then you can add a passkey to sign in with your fingerprint, Face
              ID or device PIN without entering a separate Authenticator code.
            </p>
            <p className="text-muted-foreground">
              You can continue using Portal today. If you need help, contact
              support@thejltgroup.co.uk. Never share your password, setup key or
              recovery codes with anyone.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={dismissPopup}>
              Remind me tomorrow
            </Button>
            <Button asChild>
              <Link href="/security" onClick={dismissPopup}>
                Set up now
              </Link>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
