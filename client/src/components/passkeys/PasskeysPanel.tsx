import { useEffect, useRef, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { KeyRound } from "lucide-react";
import { registrationResponseSchema } from "@shared/passkeys";
import {
  cancelNativePasskey,
  isPasskeyCancellation,
  passkeyAvailabilityMessage,
} from "./browser";

type Credential = {
  id: string;
  label: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  deviceType: "singleDevice" | "multiDevice";
  backedUp: boolean;
};
type Status = {
  available: boolean;
  canEnrol: boolean;
  credentials: Credential[];
};
type Action =
  | { kind: "add" }
  | { kind: "remove"; credential: Credential }
  | null;

export default function PasskeysPanel({
  agentSetupReady = true,
}: {
  agentSetupReady?: boolean;
}) {
  const utils = trpc.useUtils();
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(true);
  const [action, setAction] = useState<Action>(null);
  const [label, setLabel] = useState("");
  const [password, setPassword] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [nativeActive, setNativeActive] = useState(false);
  const alive = useRef(true);
  const generation = useRef(0);
  const locked = useRef(false);
  const nativePending = useRef(false);
  const unavailable = passkeyAvailabilityMessage();
  const current = (id: number) => alive.current && generation.current === id;

  function wipe() {
    setPassword("");
    setLabel("");
    setConfirmed(false);
    setAction(null);
  }
  async function readStatus(id: number) {
    const next = await utils.client.passkeys.status.query();
    if (current(id)) setStatus(next);
  }
  async function refresh() {
    if (locked.current) return;
    const id = ++generation.current;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await readStatus(id);
    } catch {
      if (current(id)) {
        setStatus(null);
        setError(
          "Passkey status is unavailable. Your existing login and authenticator are unchanged. Retry status before making changes."
        );
      }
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
      if (nativePending.current) cancelNativePasskey();
      nativePending.current = false;
      // All credential form state is local to this account/route-scoped mount.
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function choose(next: Action) {
    if (locked.current) return;
    wipe();
    setAction(next);
    setError("");
    setMessage("");
  }
  function cancel() {
    // Only pre-confirmation/native work is cancellable; an uncertain server
    // completion must finish its fresh status check before another action.
    if (locked.current && !nativePending.current) return;
    generation.current += 1;
    if (nativePending.current) cancelNativePasskey();
    nativePending.current = false;
    locked.current = false;
    setNativeActive(false);
    setBusy(false);
    wipe();
    setMessage("Passkey setup cancelled. Your existing login stays available.");
    setError("");
  }
  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (locked.current || !status?.available || !action || !password) return;
    if (
      action.kind === "add" &&
      (!agentSetupReady ||
        !status.canEnrol ||
        unavailable ||
        !label.trim() ||
        label.trim().length > 80)
    )
      return;
    if (action.kind === "remove" && !confirmed) return;
    const id = ++generation.current;
    const operation = action;
    const submittedPassword = password;
    const submittedLabel = label.trim();
    locked.current = true;
    setBusy(true);
    setPassword("");
    setError("");
    setMessage("");
    let serverConfirmationPending = false;
    try {
      if (operation.kind === "add") {
        const begin = await utils.client.passkeys.beginRegistration.mutate({
          password: submittedPassword,
          label: submittedLabel,
        });
        if (!current(id)) return;
        if (new Date(begin.expiresAt).getTime() <= Date.now())
          throw new Error("Expired passkey setup");
        nativePending.current = true;
        setNativeActive(true);
        const response = await startRegistration({
          optionsJSON: begin.options,
        });
        if (!current(id)) return;
        nativePending.current = false;
        setNativeActive(false);
        serverConfirmationPending = true;
        const result = await utils.client.passkeys.finishRegistration.mutate({
          response: registrationResponseSchema.parse(response),
        });
        if (!current(id)) return;
        if (result.success !== true)
          throw new Error("Unconfirmed passkey setup");
        setMessage(
          "Passkey added. Your existing password and authenticator remain available."
        );
      } else {
        serverConfirmationPending = true;
        const result = await utils.client.passkeys.removeCredential.mutate({
          credentialId: operation.credential.id,
          password: submittedPassword,
        });
        if (!current(id)) return;
        if (result.success !== true)
          throw new Error("Unconfirmed passkey removal");
        setMessage(
          "Portal passkey registration removed. Other sessions have been signed out. Your password and authenticator remain available."
        );
        void utils.auth.me.invalidate().catch(() => {});
      }
      wipe();
      setStatus(null);
      try {
        await readStatus(id);
      } catch {
        if (current(id))
          setError(
            "Your change was confirmed, but passkey status could not be refreshed. Retry status before making another change."
          );
      }
    } catch (failure) {
      if (!current(id)) return;
      nativePending.current = false;
      wipe();
      if (!serverConfirmationPending && isPasskeyCancellation(failure)) {
        setMessage(
          "Passkey setup cancelled or not approved. Your existing login stays available."
        );
      } else {
        setStatus(null);
        setError(
          "The request was not confirmed. Checking fresh passkey status…"
        );
        try {
          await readStatus(id);
          if (current(id))
            setError(
              "The request was not confirmed. Review the refreshed list before starting a new action. Your existing login stays available."
            );
        } catch {
          if (current(id))
            setError(
              "The outcome is unknown. Retry passkey status before making another change. Your existing login stays available."
            );
        }
      }
    } finally {
      if (current(id)) {
        nativePending.current = false;
        locked.current = false;
        setNativeActive(false);
        setBusy(false);
      }
    }
  }

  return (
    <Card
      aria-labelledby="passkeys-heading"
      className="overflow-hidden shadow-sm"
    >
      <CardHeader className="border-b border-border bg-muted/30">
        <div className="flex items-center gap-3">
          <KeyRound size={24} aria-hidden="true" />
          <div>
            <h2 id="passkeys-heading" className="font-semibold">
              Passkeys
            </h2>
            <p className="text-sm text-muted-foreground">
              Optional sign-in method
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 pt-5">
        <p className="text-sm text-muted-foreground">
          Touch ID, Face ID or device PIN replaces your password and
          authenticator code when you use a passkey. Your existing login stays
          available.
        </p>
        <p className="text-sm text-muted-foreground">
          You can add multiple passkeys. Keep a backup on another trusted device
          and keep your authenticator and recovery codes safe.
        </p>
        {unavailable && (
          <p role="status" className="rounded-lg bg-muted/50 p-3 text-sm">
            {unavailable}
          </p>
        )}
        {busy && (
          <p role="status" className="text-sm">
            Updating passkeys…
          </p>
        )}
        {message && (
          <p role="status" className="rounded-lg bg-primary/15 p-3 text-sm">
            {message}
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-lg bg-destructive/5 p-3 text-sm text-destructive"
          >
            {error}
          </p>
        )}
        {status && !status.available && (
          <p role="status" className="text-sm text-muted-foreground">
            Passkeys are temporarily unavailable. Your existing login and
            authenticator are unchanged.
          </p>
        )}
        {status && status.credentials.length > 0 && (
          <ul
            className="divide-y rounded-lg border border-border px-3"
            aria-label="Your passkeys"
          >
            {status.credentials.map(credential => (
              <li
                key={credential.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0">
                  <p className="break-words font-medium">{credential.label}</p>
                  <p className="text-xs text-muted-foreground">
                    Created {new Date(credential.createdAt).toLocaleString()} ·
                    Last used{" "}
                    {credential.lastUsedAt
                      ? new Date(credential.lastUsedAt).toLocaleString()
                      : "Never"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {credential.backedUp
                      ? "Backed up by your passkey provider"
                      : credential.deviceType === "multiDevice"
                        ? "Sync-capable passkey"
                        : "Device-bound passkey"}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || !status.available || !!action}
                  onClick={() => choose({ kind: "remove", credential })}
                  aria-label={`Remove ${credential.label}`}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        {status?.available && !status.credentials.length && !busy && (
          <p className="text-sm text-muted-foreground">
            No passkeys registered yet.
          </p>
        )}
        {action ? (
          <form
            onSubmit={run}
            className="space-y-4 rounded-lg border border-border p-4"
            aria-label={
              action.kind === "add" ? "Add a passkey" : "Remove a passkey"
            }
          >
            <h3 className="font-semibold">
              {action.kind === "add"
                ? "Add a passkey"
                : `Remove ${action.credential.label}?`}
            </h3>
            {action.kind === "add" ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Confirm your current password, then approve the device prompt
                  with Touch ID, Face ID or your device PIN.
                </p>
                <div className="space-y-2">
                  <Label htmlFor="passkey-label">
                    Passkey label (for this device)
                  </Label>
                  <Input
                    id="passkey-label"
                    value={label}
                    onChange={e => setLabel(e.target.value)}
                    minLength={1}
                    maxLength={80}
                    placeholder="e.g. Work laptop"
                    autoComplete="off"
                    required
                    disabled={busy}
                  />
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  This removes only this Portal registration, not the key saved
                  on your device or passkey provider. Other sessions will be
                  signed out. Your password and authenticator remain available.
                </p>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={e => setConfirmed(e.target.checked)}
                    disabled={busy}
                  />
                  I confirm I want to remove this Portal passkey registration.
                </label>
              </>
            )}
            <div className="space-y-2">
              <Label htmlFor="passkey-password">Current password</Label>
              <Input
                id="passkey-password"
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                autoComplete="current-password"
                required
                disabled={busy}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                variant={action.kind === "remove" ? "destructive" : "default"}
                disabled={
                  busy ||
                  !password ||
                  (action.kind === "add"
                    ? !agentSetupReady ||
                      !status?.canEnrol ||
                      !label.trim() ||
                      !!unavailable
                    : !confirmed)
                }
              >
                {action.kind === "add"
                  ? "Continue to device verification"
                  : "Confirm removal"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy && !nativeActive}
                onClick={cancel}
              >
                Cancel passkey change
              </Button>
            </div>
          </form>
        ) : status?.available && status.canEnrol && agentSetupReady ? (
          <Button
            type="button"
            disabled={busy || !!unavailable}
            onClick={() => choose({ kind: "add" })}
          >
            Add passkey
          </Button>
        ) : status?.available ? (
          <p className="text-sm text-muted-foreground">
            {agentSetupReady
              ? "New passkey setup is not available for this account. Your existing login stays available."
              : "Enable your Authenticator app and save your recovery codes before adding a passkey. Any saved passkeys and your existing login stay available."}
          </p>
        ) : null}
        {!action && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={refresh}
          >
            {status ? "Refresh passkey status" : "Retry passkey status"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
