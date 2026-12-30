import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { trpc } from "@/lib/trpc";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { Button } from "@/components/ui/button";
import LoginEmailPanel from "./LoginEmailPanel";
import {
  mfaSupportStatusSchema,
  type MfaSupportStatus,
} from "@shared/mfa-support";
import MfaSupportPanel, {
  canManageMfaRecovery,
  type MfaSupportActor,
} from "./MfaSupportPanel";

export type AgentSecurityTarget = {
  id: number;
  name: string | null;
  email: string | null;
  role: string;
  isActive?: boolean;
  portalStatus: string;
};
type Props = {
  actor: MfaSupportActor | null;
  target: AgentSecurityTarget;
  onClose: () => void;
  onLoginEmailChanged?: (email: string) => void;
};
const sessionGuidance =
  "The viewing request may have changed your session, but this security panel is no longer its owner. Refresh the Portal and verify your own login before continuing. No automatic switch or retry was made.";

/** Presentation checks only; every operation is freshly authorised by the server. */
export default function AgentSecurityTab(props: Props) {
  const session = usePortalSessionLock();
  const [location] = useLocation();
  const search = useSearch();
  const mounted = useRef(true);
  const [guidance, setGuidance] = useState("");
  // Keep a verified receipt across a same-account parent email refresh only.
  const receiptOwner = JSON.stringify([
    props.actor,
    props.target.id,
    props.target.role,
    props.target.isActive,
    props.target.portalStatus,
    session.locked,
    session.retainedUser,
    location,
    search,
  ]);
  const [receipt, setReceipt] = useState<{
    owner: string;
    email: string;
    previousEmail: string | null;
  } | null>(null);
  const visibleReceipt =
    receipt?.owner === receiptOwner &&
    (props.target.email === receipt.previousEmail ||
      props.target.email === receipt.email)
      ? receipt
      : null;
  useEffect(() => {
    setReceipt(previous =>
      previous?.owner === receiptOwner ? previous : null
    );
  }, [receiptOwner]);
  const owner = JSON.stringify([
    props.actor,
    props.target,
    session.locked,
    session.retainedUser,
    location,
    search,
  ]);
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const eligible =
    props.target.role === "agent" &&
    Number.isSafeInteger(props.target.id) &&
    props.target.id > 0 &&
    props.target.isActive === true &&
    props.target.portalStatus === "active" &&
    canManageMfaRecovery(
      props.actor,
      props.target.id,
      props.target.role,
      session.locked
    );
  return (
    <section
      aria-label="Agent security"
      className="space-y-4 rounded-2xl border border-[#D9EFEC] bg-[#E6F4F1] p-4 text-slate-800 sm:p-5"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.15em] text-[#25736F]">
            Agent record
          </p>
          <h2 className="mt-1 text-xl font-bold">Security</h2>
          <p className="mt-1 break-all text-sm">
            {props.target.name || "Unnamed agent"} ·{" "}
            {visibleReceipt?.email || props.target.email || "No email saved"}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onClose}
        >
          Close Security
        </Button>
      </header>
      {guidance && (
        <p
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"
        >
          {guidance}
        </p>
      )}
      {eligible && visibleReceipt && (
        <p role="status" className="rounded-lg bg-white p-3 text-sm">
          Login email changed to {visibleReceipt.email}. No emails were sent.
        </p>
      )}
      {!eligible ? (
        <p role="status" className="text-sm">
          Security actions are unavailable. A fresh, unlocked staff login and a
          different active agent account are required; read-only and
          impersonated sessions cannot make changes.
        </p>
      ) : (
        !guidance && (
          <SelectedSecurity
            key={owner}
            {...props}
            actor={props.actor!}
            onLoginEmailChanged={email => {
              if (!mounted.current || currentOwner.current !== owner) return;
              setReceipt({
                owner: receiptOwner,
                email,
                previousEmail: props.target.email,
              });
              props.onLoginEmailChanged?.(email);
            }}
            isOwner={() => mounted.current && currentOwner.current === owner}
            staleSession={() => {
              if (mounted.current) setGuidance(sessionGuidance);
            }}
          />
        )
      )}
    </section>
  );
}

function SelectedSecurity({
  actor,
  target,
  onClose,
  onLoginEmailChanged,
  isOwner,
  staleSession,
}: Props & {
  actor: MfaSupportActor;
  isOwner: () => boolean;
  staleSession: () => void;
}) {
  const utils = trpc.useUtils();
  const [status, setStatus] = useState<MfaSupportStatus | null>(null);
  const [statusBusy, setStatusBusy] = useState(true);
  const [statusError, setStatusError] = useState("");
  const [confirmation, setConfirmation] = useState<"password" | "view" | null>(
    null
  );
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState<"password" | "view" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [viewUncertain, setViewUncertain] = useState(false);
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailUncertain, setEmailUncertain] = useState(false);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const accountEmailRef = useRef<string | null>(null);
  const savedEmail =
    accountEmail ?? (status ? status.target.email : target.email);
  const alive = useRef(false);
  const busy = useRef(false);
  const reading = useRef(false);
  const statusGeneration = useRef(0);
  const generation = useRef(0);
  const route = useRef(window.location.pathname + window.location.search);
  const current = (id: number) =>
    alive.current &&
    isOwner() &&
    generation.current === id &&
    route.current === window.location.pathname + window.location.search;
  const allowed = () =>
    alive.current &&
    isOwner() &&
    route.current === window.location.pathname + window.location.search &&
    canManageMfaRecovery(actor, target.id, target.role);

  async function readStatus() {
    const next = mfaSupportStatusSchema.parse(
      await utils.client.mfaSupport.status.query({ targetId: target.id })
    );
    if (next.target.id !== target.id || next.target.role !== "agent")
      throw new Error("Unverified account");
    return next;
  }
  async function refresh() {
    if (busy.current || reading.current || !allowed()) return;
    reading.current = true;
    const id = ++statusGeneration.current;
    const valid = () => allowed() && statusGeneration.current === id;
    setStatusBusy(true);
    setStatus(null);
    setStatusError("");
    setConfirmation(null);
    setConfirmed(false);
    try {
      const next = await readStatus();
      if (valid()) setStatus(next);
    } catch {
      if (valid())
        setStatusError(
          "Authenticator security status could not be verified. Refresh security checks before authenticator or agent-view actions. Password reset email remains a separate action."
        );
    } finally {
      if (valid()) {
        reading.current = false;
        setStatusBusy(false);
      }
    }
  }
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
      generation.current += 1;
      statusGeneration.current += 1;
      reading.current = false;
      busy.current = false;
    };
    // All confirmation and pending state is destroyed with the keyed owner.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function begin(kind: "password" | "view") {
    if (
      busy.current ||
      !allowed() ||
      viewUncertain ||
      emailUncertain ||
      (kind === "password" && !savedEmail) ||
      (kind === "view" &&
        (!status || actor.role !== "super_admin" || status.recoveryRequired))
    )
      return;
    setConfirmation(kind);
    setConfirmed(false);
    setMessage("");
    setError("");
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const kind = confirmation;
    if (
      !kind ||
      !confirmed ||
      busy.current ||
      !allowed() ||
      viewUncertain ||
      emailUncertain ||
      (kind === "password" && !savedEmail) ||
      (kind === "view" &&
        (!status || actor.role !== "super_admin" || status.recoveryRequired))
    )
      return;
    busy.current = true;
    const id = ++generation.current;
    setPending(kind);
    setConfirmation(null);
    setConfirmed(false);
    setMessage("");
    setError("");
    let viewSent = false;
    try {
      if (kind === "password") {
        // Direct client calls keep mutations out of the query/mutation cache.
        const result = await utils.client.mfaSupport.sendPasswordReset.mutate({
          targetId: target.id,
        });
        if (!current(id)) return;
        if (
          result.success !== true ||
          !["accepted", "failed"].includes(result.notificationStatus)
        )
          throw new Error("Unverified result");
        if (result.notificationStatus === "accepted")
          setMessage(
            "The password reset email was accepted for sending to the saved account email. This is not confirmation of delivery. No password was set or returned."
          );
        else
          setError(
            "The password reset email could not be accepted for sending. Check the agent’s email before explicitly trying again; no password was changed and no retry was made."
          );
      } else {
        // Recheck after confirmation: an authenticator reset may have just placed
        // the agent in recovery, without changing the CRM list snapshot.
        const next = await readStatus();
        if (!current(id) || !allowed()) return;
        setStatus(next);
        if (next.recoveryRequired) {
          setError(
            "View as agent is unavailable while authenticator recovery is required. The agent must complete recovery at sign-in first."
          );
          return;
        }
        viewSent = true;
        const result = await utils.client.users.impersonate.mutate({
          userId: target.id,
        });
        if (!current(id)) {
          staleSession();
          return;
        }
        if (result.success !== true || typeof result.targetName !== "string")
          throw new Error("Unverified result");
        // Intentional full reload follows the app's existing session-cookie convention.
        window.location.href = "/";
      }
    } catch {
      if (!current(id)) {
        if (viewSent) staleSession();
        return;
      }
      if (kind === "password")
        setError(
          "The password reset email outcome is unknown. Check the agent’s email before an explicit retry. No request will be retried automatically."
        );
      else if (viewSent) {
        statusGeneration.current += 1;
        setViewUncertain(true);
        setStatus(null);
        setError(
          "The viewing request outcome is unknown and your session may have changed. Refresh the Portal and verify your own login before continuing. No automatic switch or retry was made."
        );
      } else {
        setStatus(null);
        setStatusError(
          "Security status could not be verified. Refresh security checks before taking any action."
        );
      }
    } finally {
      if (current(id)) {
        busy.current = false;
        setPending(null);
      }
    }
  }

  return (
    <div className="space-y-4">
      {statusBusy && (
        <p role="status" className="text-sm">
          Checking selected agent security…
        </p>
      )}
      {statusError && (
        <p role="alert" className="text-sm text-amber-900">
          {statusError}
        </p>
      )}
      {message && (
        <p role="status" className="rounded-lg bg-white p-3 text-sm">
          {message}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
        >
          {error}
        </p>
      )}
      {!viewUncertain && (
        <LoginEmailPanel
          actor={actor}
          target={target}
          disabled={!!pending || statusBusy}
          onSaveStart={() => {
            if (!allowed() || busy.current || reading.current || viewUncertain)
              return false;
            busy.current = true;
            setEmailSaving(true);
            setConfirmation(null);
            setConfirmed(false);
            setMessage("");
            setError("");
            return true;
          }}
          onSaveEnd={uncertain => {
            if (!allowed()) return;
            busy.current = false;
            setEmailSaving(false);
            setEmailUncertain(uncertain);
          }}
          onCurrentEmail={email => {
            if (!allowed()) return;
            if (accountEmailRef.current !== email) {
              setConfirmation(null);
              setConfirmed(false);
            }
            accountEmailRef.current = email;
            setAccountEmail(email);
            setEmailUncertain(false);
          }}
          onLoginEmailChanged={email => {
            if (!allowed()) return;
            accountEmailRef.current = email;
            setAccountEmail(email);
            setConfirmation(null);
            setConfirmed(false);
            void refresh();
            onLoginEmailChanged?.(email);
          }}
        />
      )}
      <section
        aria-labelledby="agent-password-heading"
        className="space-y-3 rounded-xl border bg-white p-4"
      >
        <h3
          id="agent-password-heading"
          className="font-semibold text-[#25736F]"
        >
          Password reset
        </h3>
        <p className="text-sm">
          Send a reset link to the agent’s saved account email, not a CRM
          correspondence address. The agent chooses their own password; support
          does not set or receive it.
        </p>
        <p className="break-all text-sm">
          Saved account email:{" "}
          {emailUncertain
            ? "Not verified — refresh current email before sending a reset link"
            : savedEmail || "No email saved"}
        </p>
        <Button
          type="button"
          size="sm"
          disabled={
            !savedEmail ||
            !!pending ||
            viewUncertain ||
            emailSaving ||
            emailUncertain
          }
          onClick={() => begin("password")}
        >
          {pending === "password"
            ? "Requesting reset email…"
            : "Send password reset email"}
        </Button>
      </section>
      <section
        aria-labelledby="agent-authenticator-heading"
        className="space-y-3 rounded-xl border bg-white p-4"
      >
        <h3
          id="agent-authenticator-heading"
          className="font-semibold text-[#25736F]"
        >
          Authenticator/2FA
        </h3>
        <p className="text-sm">
          {!status
            ? "Authenticator status not verified"
            : status.recoveryRequired
              ? "Authenticator recovery required"
              : status.enabled
                ? "Authenticator enabled"
                : "Authenticator not enabled"}
        </p>
        {status &&
          pending !== "view" &&
          !viewUncertain &&
          !emailSaving &&
          !emailUncertain && (
            <MfaSupportPanel
              actor={actor}
              targetId={target.id}
              targetRole="agent"
              onClose={onClose}
            />
          )}
      </section>
      <section
        aria-labelledby="agent-view-heading"
        className="space-y-3 rounded-xl border bg-white p-4"
      >
        <h3 id="agent-view-heading" className="font-semibold text-[#25736F]">
          View as agent
        </h3>
        <p className="text-sm">
          View the active agent’s Portal for support. This does not disable 2FA
          or allow security setting changes in the viewing session.
        </p>
        {actor.role !== "super_admin" ? (
          <p className="text-sm text-slate-600">
            Super Admin-only. Ask a Super Admin to view as this agent.
          </p>
        ) : (
          <>
            {status?.recoveryRequired && (
              <p className="text-sm text-amber-900">
                Unavailable while authenticator recovery is required. The agent
                must complete recovery at sign-in first.
              </p>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                !status ||
                status.recoveryRequired ||
                !!pending ||
                statusBusy ||
                viewUncertain ||
                emailSaving ||
                emailUncertain
              }
              onClick={() => begin("view")}
            >
              {pending === "view" ? "Starting agent view…" : "View as agent"}
            </Button>
          </>
        )}
      </section>
      {confirmation && (
        <form
          aria-label={
            confirmation === "password"
              ? "Confirm password reset email"
              : "Confirm view as agent"
          }
          onSubmit={submit}
          className="space-y-3 rounded-xl border border-[#25736F]/30 bg-white p-4"
        >
          <p className="text-sm font-semibold">
            {confirmation === "password"
              ? "Confirm sending a password reset link"
              : "Confirm switching to the agent’s Portal"}{" "}
            for {status?.target.name || target.name || "this agent"} (
            {savedEmail || "no email saved"}
            ).
          </p>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={event => setConfirmed(event.target.checked)}
            />
            {confirmation === "password"
              ? "I confirm this agent and the saved account email for the reset link."
              : "I confirm viewing as this active agent and understand this will change my session."}
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={!confirmed || !!pending}>
              {confirmation === "password"
                ? "Confirm send reset email"
                : "Confirm view as agent"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setConfirmation(null);
                setConfirmed(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={statusBusy || !!pending || viewUncertain || emailSaving}
        onClick={refresh}
      >
        Refresh security checks
      </Button>
    </div>
  );
}
