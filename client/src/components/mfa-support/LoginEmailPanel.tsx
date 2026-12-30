import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { trpc } from "@/lib/trpc";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  agentLoginEmailAddress,
  agentLoginEmailChangeInput,
  agentLoginEmailChangeResultSchema,
  agentLoginEmailStatusSchema,
  type AgentLoginEmailStatus,
} from "@shared/agent-login-email";
import { canManageMfaRecovery, type MfaSupportActor } from "./MfaSupportPanel";
import type { AgentSecurityTarget } from "./AgentSecurityTab";

type Props = {
  actor: MfaSupportActor | null;
  target: AgentSecurityTarget;
  disabled?: boolean;
  onSaveStart?: () => boolean;
  onSaveEnd?: (uncertain: boolean) => void;
  onCurrentEmail?: (email: string) => void;
  onLoginEmailChanged?: (email: string) => void;
};

/** Private reads and drafts belong only to this selected, unlocked session owner. */
export default function LoginEmailPanel(props: Props) {
  const session = usePortalSessionLock();
  const [location] = useLocation();
  const search = useSearch();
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
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (
    props.target.role !== "agent" ||
    !Number.isSafeInteger(props.target.id) ||
    props.target.id <= 0 ||
    props.target.isActive !== true ||
    props.target.portalStatus !== "active" ||
    !canManageMfaRecovery(props.actor, props.target.id, "agent", session.locked)
  )
    return null;
  return (
    <SelectedLoginEmail
      key={owner}
      {...props}
      actor={props.actor!}
      isOwner={() => mounted.current && currentOwner.current === owner}
    />
  );
}

function SelectedLoginEmail({
  actor,
  target,
  disabled,
  onSaveStart,
  onSaveEnd,
  onCurrentEmail,
  onLoginEmailChanged,
  isOwner,
}: Props & { actor: MfaSupportActor; isOwner: () => boolean }) {
  const utils = trpc.useUtils();
  const [status, setStatus] = useState<AgentLoginEmailStatus | null>(null);
  const [phase, setPhase] = useState<
    "idle" | "loading" | "ready" | "saving" | "error" | "unknown"
  >("idle");
  const [editing, setEditing] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const alive = useRef(false);
  const flight = useRef(false);
  const uncertain = useRef(false);
  const generation = useRef(0);
  const route = useRef(window.location.pathname + window.location.search);
  const callbacks = useRef({
    onSaveStart,
    onSaveEnd,
    onCurrentEmail,
    onLoginEmailChanged,
  });
  callbacks.current = {
    onSaveStart,
    onSaveEnd,
    onCurrentEmail,
    onLoginEmailChanged,
  };
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const allowed = () =>
    alive.current &&
    isOwner() &&
    route.current === window.location.pathname + window.location.search &&
    canManageMfaRecovery(actor, target.id, target.role);
  const current = (id: number) => allowed() && generation.current === id;
  const normalized = agentLoginEmailAddress.safeParse(newEmail);

  function wipe() {
    setEditing(false);
    setNewEmail("");
    setReason("");
    setConfirmed(false);
  }
  async function refresh(editAfter = false) {
    if (flight.current || !allowed()) return;
    flight.current = true;
    const id = ++generation.current;
    setPhase("loading");
    setStatus(null);
    setError("");
    wipe();
    try {
      // Intentionally no useQuery/useMutation: no private identity in shared caches.
      const next = agentLoginEmailStatusSchema.parse(
        await utils.client.mfaSupport.loginEmailStatus.query({
          targetId: target.id,
        })
      );
      if (next.actorId !== actor.id || next.targetId !== target.id)
        throw new Error("Unverified login identity");
      if (!current(id)) return;
      setStatus(next);
      setPhase("ready");
      setEditing(editAfter);
      if (uncertain.current) {
        setMessage(
          "Current login email refreshed. The earlier change outcome was not confirmed; review this address before any new action. No change was retried."
        );
      }
      uncertain.current = false;
      callbacks.current.onCurrentEmail?.(next.email);
    } catch {
      if (current(id)) {
        setPhase(uncertain.current ? "unknown" : "error");
        setError(
          uncertain.current
            ? "The earlier change outcome is still unknown. Current login email could not be verified. Refresh current email before any new change; no automatic retry was made."
            : "Current login email could not be verified. Refresh current email before making a change."
        );
      }
    } finally {
      if (current(id)) flight.current = false;
    }
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current += 1;
      flight.current = false;
    };
    // Ownership changes destroy this component, including all drafts and results.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (
      !allowed() ||
      disabledRef.current ||
      flight.current ||
      uncertain.current ||
      phase !== "ready" ||
      !status ||
      !editing ||
      !confirmed
    )
      return;
    const candidate = agentLoginEmailChangeInput.safeParse({
      targetId: target.id,
      expectedEmail: status.email,
      newEmail,
      reason,
      identityConfirmed: true,
      requestId: "00000000-0000-4000-8000-000000000000",
    });
    if (!candidate.success) {
      setError(
        "Enter a different valid email and a single-line administrative reason of 10–500 characters, then confirm the exact identity and addresses."
      );
      return;
    }
    if (callbacks.current.onSaveStart?.() === false) return;
    const input = { ...candidate.data, requestId: crypto.randomUUID() };
    flight.current = true;
    const id = ++generation.current;
    setPhase("saving");
    setMessage("");
    setError("");
    wipe();
    let verified = false;
    try {
      const result = agentLoginEmailChangeResultSchema.parse(
        await utils.client.mfaSupport.changeLoginEmail.mutate(input)
      );
      if (
        result.actorId !== actor.id ||
        result.targetId !== target.id ||
        result.requestId !== input.requestId ||
        result.previousEmail !== input.expectedEmail ||
        result.email !== input.newEmail
      )
        throw new Error("Unverified change result");
      if (!current(id)) return;
      verified = true;
      uncertain.current = false;
      setStatus(null);
      setMessage(
        "Login email changed. No emails were sent. Password, authenticator/2FA and saved CRM correspondence settings are unchanged."
      );
    } catch {
      if (!current(id)) return;
      uncertain.current = true;
      setStatus(null);
      setPhase("unknown");
      setError(
        "The login email change outcome is unknown. Do not repeat it until you explicitly refresh current email and review the saved address. No automatic retry was made."
      );
    } finally {
      if (current(id)) {
        flight.current = false;
        callbacks.current.onSaveEnd?.(!verified);
      }
    }
    if (!current(id) || !verified) return;
    // Start a new private read, never a replay of the write. Parent refreshes can
    // remount this owner; the verified success receipt is also kept by Security.
    void refresh();
    callbacks.current.onLoginEmailChanged?.(input.newEmail);
  }

  return (
    <section
      aria-labelledby="agent-login-email-heading"
      className="space-y-3 rounded-xl border bg-white p-4"
    >
      <h3
        id="agent-login-email-heading"
        className="font-semibold text-[#25736F]"
      >
        Change login email
      </h3>
      <p className="text-sm">
        Changes only this account’s login and password-reset address. Password,
        authenticator/2FA, passkeys and saved CRM correspondence settings stay
        unchanged. Emails using the login address as a fallback will follow the
        new address. No emails are sent by this change.
      </p>
      {phase === "idle" && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            if (!disabledRef.current) void refresh(true);
          }}
        >
          Change login email
        </Button>
      )}
      {phase === "loading" && (
        <p role="status" className="text-sm">
          Checking current login email…
        </p>
      )}
      {phase === "saving" && (
        <p role="status" className="text-sm">
          Saving login email… Do not repeat this request.
        </p>
      )}
      {status && (
        <p className="break-all text-sm">
          Current login email: <strong>{status.email}</strong>
        </p>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-amber-900">
          {error}
        </p>
      )}
      {phase === "ready" && status && !editing && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            if (
              disabledRef.current ||
              !allowed() ||
              flight.current ||
              uncertain.current
            )
              return;
            setMessage("");
            void refresh(true);
          }}
        >
          Change login email
        </Button>
      )}
      {phase === "ready" && status && editing && (
        <form
          aria-label="Change login email"
          onSubmit={submit}
          className="space-y-3"
          noValidate
        >
          <div className="space-y-1">
            <Label htmlFor="agent-login-new-email">New login email</Label>
            <Input
              id="agent-login-new-email"
              type="email"
              autoComplete="off"
              maxLength={320}
              value={newEmail}
              disabled={disabled}
              onChange={event => {
                setNewEmail(event.target.value);
                setConfirmed(false);
                setError("");
              }}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="agent-login-email-reason">
              Administrative reason
            </Label>
            <Input
              id="agent-login-email-reason"
              autoComplete="off"
              minLength={10}
              maxLength={500}
              value={reason}
              disabled={disabled}
              onChange={event => {
                setReason(event.target.value);
                setConfirmed(false);
                setError("");
              }}
            />
            <p className="text-xs text-slate-600">
              10–500 characters, on one line. Do not include passwords or
              security codes.
            </p>
          </div>
          <label
            className="flex items-start gap-2 break-words text-sm"
            htmlFor="agent-login-email-confirm"
          >
            <input
              id="agent-login-email-confirm"
              type="checkbox"
              checked={confirmed}
              disabled={disabled || !normalized.success}
              onChange={event => setConfirmed(event.target.checked)}
            />
            <span>
              I have confirmed the identity of {status.name || "Unnamed agent"}{" "}
              (account #{status.targetId}) and the change from{" "}
              <strong className="break-all">{status.email}</strong> to{" "}
              <strong className="break-all">
                {normalized.success
                  ? normalized.data
                  : "a valid new login email"}
              </strong>
              .
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={disabled || !confirmed}>
              Confirm change login email
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                wipe();
                setError("");
              }}
            >
              Cancel email change
            </Button>
          </div>
        </form>
      )}
      {phase !== "idle" && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={phase === "loading" || phase === "saving" || disabled}
          onClick={() => void refresh()}
        >
          {phase === "error"
            ? "Retry current email check"
            : "Refresh current email"}
        </Button>
      )}
    </section>
  );
}
