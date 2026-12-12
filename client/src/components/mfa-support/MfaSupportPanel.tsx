import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { trpc } from "@/lib/trpc";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  mfaSupportResetResultSchema,
  mfaSupportStatusSchema,
  type MfaSupportStatus as Status,
  type MfaSupportNotificationStatus as NotificationStatus,
} from "@shared/mfa-support";

export type MfaSupportActor = {
  id: number;
  role: string;
  isActive: boolean;
  portalStatus: string;
  mustChangePassword: boolean;
  readOnly?: boolean;
};
type Props = {
  actor: MfaSupportActor | null;
  targetId: number;
  targetRole: string;
  onClose: () => void;
};

/** Presentation gating only: the server freshly verifies both accounts/session. */
export function canManageMfaRecovery(
  actor: MfaSupportActor | null | undefined,
  targetId: number,
  targetRole: string,
  locked = false
) {
  const impersonating = document.cookie
    .split(";")
    .some(cookie => cookie.trim().startsWith("is_impersonating="));
  return Boolean(
    !locked &&
      !impersonating &&
      actor &&
      actor.isActive === true &&
      actor.portalStatus === "active" &&
      actor.mustChangePassword === false &&
      actor.readOnly !== true &&
      actor.id !== targetId &&
      (actor.role === "admin" || actor.role === "super_admin") &&
      (targetRole === "agent" ||
        (actor.role === "super_admin" &&
          (targetRole === "admin" || targetRole === "super_admin")))
  );
}

export default function MfaSupportPanel(props: Props) {
  const session = usePortalSessionLock();
  const [location] = useLocation();
  const search = useSearch();
  if (
    !canManageMfaRecovery(
      props.actor,
      props.targetId,
      props.targetRole,
      session.locked
    )
  )
    return null;
  // A changed actor, selected account, route or lock destroys the entire secret
  // owner. No account/security requests are issued for unselected table rows.
  const scope = `${props.actor!.id}:${props.actor!.role}:${props.targetId}:${props.targetRole}:${location}?${search}`;
  return <SelectedMfaSupport key={scope} {...props} actor={props.actor!} />;
}

function notificationText(status: NotificationStatus) {
  if (status === "failed")
    return "The reset is committed, but the security notification email failed. Follow up through the approved support process; do not reset again to resend it.";
  if (status === "accepted")
    return "The security notification was accepted for sending. This is not confirmation of delivery.";
  return "The security notification is pending. The committed reset is not rolled back by a notification problem.";
}

function SelectedMfaSupport({
  actor,
  targetId,
  onClose,
}: Props & { actor: MfaSupportActor }) {
  const utils = trpc.useUtils();
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(true);
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [identityConfirmed, setIdentityConfirmed] = useState(false);
  const [consequencesConfirmed, setConsequencesConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [notification, setNotification] = useState<NotificationStatus | null>(
    null
  );
  const alive = useRef(false);
  const generation = useRef(0);
  const locked = useRef(false);
  const unresolved = useRef<string | null>(null);
  const current = (id: number) => alive.current && generation.current === id;

  function wipe() {
    setPassword("");
    setCode("");
    setReason("");
    setIdentityConfirmed(false);
    setConsequencesConfirmed(false);
    setEditing(false);
  }
  async function readStatus(id: number) {
    const next = mfaSupportStatusSchema.parse(
      await utils.client.mfaSupport.status.query({ targetId })
    );
    if (
      next.target.id !== targetId ||
      !canManageMfaRecovery(actor, next.target.id, next.target.role) ||
      !Number.isSafeInteger(next.version) ||
      next.version < 0 ||
      !Array.isArray(next.history) ||
      next.history.length > 10
    )
      throw new Error("Security status unavailable");
    if (current(id)) setStatus(next);
    return next;
  }
  function reconcile(next: Status) {
    if (!unresolved.current) return;
    const record = next.history.find(
      item => item.requestId === unresolved.current
    );
    if (record) {
      unresolved.current = null;
      setMessage(
        "Authenticator reset committed. This account must set up a new authenticator at sign-in."
      );
      setNotification(record.notificationStatus);
      setError("");
    } else {
      setError(
        "The reset was not confirmed by the refreshed history. Review the current state before explicitly starting a new reset. No reset has been retried."
      );
    }
  }
  async function refresh() {
    if (locked.current) return;
    const id = ++generation.current;
    locked.current = true;
    setBusy(true);
    wipe();
    setStatus(null);
    setError("");
    try {
      const next = await readStatus(id);
      if (current(id)) reconcile(next);
    } catch {
      if (current(id))
        setError(
          "Security status could not be checked. Refresh status before making any change. An unconfirmed reset must not be repeated automatically."
        );
    } finally {
      if (current(id)) {
        locked.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
      generation.current += 1;
      locked.current = false;
      unresolved.current = null;
      // Secret state belongs only to this mounted owner; never a query cache.
    };
    // One read for this selected-account/actor/route mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function close() {
    generation.current += 1;
    wipe();
    onClose();
  }
  async function reset(e: React.FormEvent) {
    e.preventDefault();
    const trimmedReason = reason.trim();
    if (
      locked.current ||
      !status?.canReset ||
      !password ||
      !code.trim() ||
      !identityConfirmed ||
      !consequencesConfirmed ||
      trimmedReason.length < 10 ||
      trimmedReason.length > 500
    )
      return;
    const id = ++generation.current;
    const requestId = crypto.randomUUID();
    const expectedVersion = status.version;
    const submittedPassword = password;
    const submittedCode = code.trim();
    locked.current = true;
    unresolved.current = requestId;
    setBusy(true);
    wipe();
    setStatus(null);
    setMessage("");
    setError("");
    setNotification(null);
    let committed = false;
    try {
      // Never use useMutation: passwords and factor values must not be cached.
      const result = await utils.client.mfaSupport.reset.mutate({
        targetId,
        expectedVersion,
        requestId,
        reason: trimmedReason,
        password: submittedPassword,
        code: submittedCode,
        identityConfirmed: true,
      });
      if (!current(id)) return;
      mfaSupportResetResultSchema.parse(result);
      committed = true;
      unresolved.current = null;
      setMessage(
        "Authenticator reset committed. This account must set up a new authenticator at sign-in."
      );
      setNotification(result.notificationStatus);
    } catch {
      if (!current(id)) return;
      setError(
        "The reset outcome is uncertain. Checking fresh security status; no reset will be retried automatically…"
      );
    }
    if (!current(id)) return;
    try {
      const next = await readStatus(id);
      if (!current(id)) return;
      if (!committed) reconcile(next);
    } catch {
      if (current(id))
        setError(
          committed
            ? "The reset is committed, but refreshed security status is unavailable. Refresh status; do not repeat the reset."
            : "The reset outcome is unknown and security status is unavailable. Refresh status before taking any further action. Do not repeat the reset."
        );
    } finally {
      if (current(id)) {
        locked.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <section
      aria-labelledby="mfa-support-heading"
      className="space-y-4 rounded-lg border border-emerald-200 bg-white p-4 text-slate-800"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="mfa-support-heading"
            className="font-semibold text-emerald-950"
          >
            Account security / Reset authenticator
          </h2>
          <p className="text-sm text-slate-600">
            Human identity checks and your own two-step verification are
            required.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={close}>
          Close security panel
        </Button>
      </header>
      {busy && (
        <p role="status" className="text-sm">
          Checking or updating selected account security…
        </p>
      )}
      {message && (
        <p role="status" className="rounded-md bg-emerald-50 p-3 text-sm">
          {message}
        </p>
      )}
      {notification && (
        <p
          role={notification === "failed" ? "alert" : "status"}
          className="text-sm"
        >
          {notificationText(notification)}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-amber-900">
          {error}
        </p>
      )}
      {status && (
        <>
          <div className="rounded-md border border-slate-200 p-3 text-sm">
            <p className="font-semibold">
              {status.target.name || "Unnamed account"}
            </p>
            <p className="break-all">
              {status.target.email || "No email saved"}
            </p>
            <p className="mt-1 text-slate-600">
              {status.target.role === "super_admin"
                ? "Super Admin"
                : status.target.role === "admin"
                  ? "Admin"
                  : "Agent"}{" "}
              ·{" "}
              {status.recoveryRequired
                ? "Authenticator recovery required"
                : status.enabled
                  ? "Authenticator enabled"
                  : "Authenticator not enabled"}
            </p>
          </div>
          <p className="text-sm text-slate-600">
            Resetting signs this account out of existing sessions and
            invalidates its old authenticator and recovery codes. It does not
            disable two-step protection. The account must sign in with its
            primary method and set up a new authenticator before entering the
            Portal. Saved passkeys are not deleted.
          </p>
          {editing ? (
            <form
              onSubmit={reset}
              aria-label="Confirm authenticator reset"
              className="space-y-3"
            >
              <label className="flex items-start gap-2 text-sm">
                <input
                  id="mfa-support-identity"
                  type="checkbox"
                  checked={identityConfirmed}
                  disabled={busy}
                  onChange={e => setIdentityConfirmed(e.target.checked)}
                />
                I have positively verified this person’s identity through the
                approved support process.
              </label>
              <div className="space-y-1">
                <Label htmlFor="mfa-support-reason">
                  Support reason (10–500 characters; no passwords or codes)
                </Label>
                <textarea
                  id="mfa-support-reason"
                  className="w-full rounded-md border border-slate-300 p-2 text-sm"
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  minLength={10}
                  maxLength={500}
                  required
                  disabled={busy}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="mfa-support-password">
                  Your current staff password
                </Label>
                <Input
                  id="mfa-support-password"
                  type="password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                  disabled={busy}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="mfa-support-code">
                  Your authenticator or unused recovery code
                </Label>
                <Input
                  id="mfa-support-code"
                  type="password"
                  value={code}
                  onChange={e => setCode(e.target.value)}
                  autoComplete="one-time-code"
                  maxLength={100}
                  required
                  disabled={busy}
                />
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input
                  id="mfa-support-confirm"
                  type="checkbox"
                  checked={consequencesConfirmed}
                  disabled={busy}
                  onChange={e => setConsequencesConfirmed(e.target.checked)}
                />
                I confirm this reset for the account shown above and understand
                the sign-out and re-enrolment consequences.
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  disabled={
                    busy ||
                    !identityConfirmed ||
                    !consequencesConfirmed ||
                    !password ||
                    !code.trim() ||
                    reason.trim().length < 10 ||
                    reason.trim().length > 500
                  }
                >
                  Confirm authenticator reset
                </Button>
                <Button type="button" variant="outline" onClick={wipe}>
                  Cancel reset
                </Button>
              </div>
            </form>
          ) : status.canReset ? (
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                wipe();
                setEditing(true);
                setMessage("");
                setError("");
                setNotification(null);
              }}
            >
              Reset authenticator
            </Button>
          ) : (
            <p className="text-sm text-slate-600">
              A reset is not available for this account in its current security
              state.
            </p>
          )}
          {status.history.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">
                Recent authenticator support history
              </summary>
              <ul className="mt-2 space-y-3">
                {status.history.map(item => (
                  <li
                    key={item.requestId}
                    className="border-t border-slate-200 pt-2"
                  >
                    <p>
                      {new Date(item.createdAt).toLocaleString("en-GB")} · Staff
                      #{item.actorId}
                    </p>
                    <p className="break-words">{item.reason}</p>
                    <p className="text-slate-600">
                      Notification:{" "}
                      {item.notificationStatus === "accepted"
                        ? "accepted for sending"
                        : item.notificationStatus}
                    </p>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={refresh}
      >
        Refresh security status
      </Button>
    </section>
  );
}
