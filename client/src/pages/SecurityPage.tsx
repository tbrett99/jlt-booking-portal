import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import PasskeysPanel from "@/components/passkeys/PasskeysPanel";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { useLocation, useSearch } from "wouter";
import {
  Download,
  KeyRound,
  Loader2,
  ShieldCheck,
  Smartphone,
} from "lucide-react";

type Status = {
  configured: boolean;
  enabled: boolean;
  canEnrol: boolean;
  adminEnrolmentAvailable: boolean;
  adminEnrolmentReminder: boolean;
  mandatory: false;
  recoveryCodesRemaining: number;
  enabledAt: Date | null;
};
type Enrolment = {
  enrolmentId: string;
  secret: string;
  otpauthUri: string;
  expiresAt: Date;
};
type Action = "setup" | "regenerate" | "disable" | null;

export default function SecurityPage() {
  const session = usePortalSessionLock();
  const [location] = useLocation();
  const search = useSearch();
  // No credential state is tied to QueryClient. An account change remounts the
  // credential panel; logout removes it, invalidating all in-flight ownership.
  const account = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: true,
  });
  if (account.isLoading)
    return (
      <div className="p-6" role="status">
        Loading account security…
      </div>
    );
  if (account.error)
    return (
      <div className="p-6" role="alert">
        Your account could not be verified. Sign in again before managing
        security.
      </div>
    );
  if (!account.data)
    return (
      <div className="p-6" role="status">
        Sign in to manage your account security.
      </div>
    );
  const user = account.data;
  const passkeysEligible =
    !session.locked &&
    (user.role === "admin" || user.role === "super_admin" || user.role === "agent") &&
    user.isActive === true &&
    user.portalStatus === "active" &&
    user.mustChangePassword === false &&
    user.loginMethod === "password" &&
    !(user as { readOnly?: boolean }).readOnly &&
    !(user as { merged?: boolean }).merged &&
    (user as { impersonatedBy?: number }).impersonatedBy === undefined &&
    !(user as { supportImpersonation?: boolean }).supportImpersonation;
  return (
    <SecurityPanel
      key={user.id}
      passkeysEligible={passkeysEligible}
      agentAccount={user.role === "agent"}
      passkeysScope={`${location}?${search}`}
    />
  );
}

function SecurityPanel({
  passkeysEligible,
  agentAccount,
  passkeysScope,
}: {
  passkeysEligible: boolean;
  agentAccount: boolean;
  passkeysScope: string;
}) {
  const utils = trpc.useUtils();
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(true);
  const [action, setAction] = useState<Action>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [qr, setQr] = useState("");
  const [manual, setManual] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const alive = useRef(true);
  const owner = useRef(0);
  const locked = useRef(false);
  const current = (id: number) => alive.current && owner.current === id;
  function wipeCredentials() {
    setPassword("");
    setCode("");
    setEnrolment(null);
    setQr("");
    setManual(false);
    setRecoveryCodes([]);
    setSaved(false);
    setAction(null);
  }
  async function readStatus(id: number) {
    // The non-secret status is read afresh, never reused across accounts.
    const next = await utils.client.mfa.status.query();
    if (current(id)) setStatus(next);
    return next;
  }
  async function refresh() {
    if (locked.current) return;
    const id = ++owner.current;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await readStatus(id);
    } catch {
      if (current(id)) {
        setStatus(null);
        setError(
          "We could not check your security status. Please retry before making changes."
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
      owner.current += 1;
      locked.current = false;
    };
    // One fresh read per account-scoped mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!enrolment) return;
    let cancelled = false;
    setQr("");
    // The authenticator URI never leaves this browser or appears in a URL.
    void QRCode.toDataURL(enrolment.otpauthUri, {
      width: 220,
      margin: 2,
      errorCorrectionLevel: "M",
    })
      .then(image => {
        if (!cancelled && alive.current) setQr(image);
      })
      .catch(() => {
        if (!cancelled && alive.current)
          setError(
            "The QR code could not be generated. Use the manual setup key instead."
          );
      });
    const checkExpiry = () => {
      if (Date.now() >= new Date(enrolment.expiresAt).getTime()) {
        setEnrolment(null);
        setQr("");
        setManual(false);
        setCode("");
        setAction(null);
        setError(
          "This setup has expired. Start again with your password to get a new key."
        );
      }
    };
    checkExpiry();
    const timer = window.setInterval(checkExpiry, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [enrolment]);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (locked.current || !status) return;
    if (enrolment && Date.now() >= new Date(enrolment.expiresAt).getTime()) {
      wipeCredentials();
      setError("This setup has expired. Start again with your password.");
      return;
    }
    if (enrolment && !/^\d{6}$/.test(code)) {
      setError("Enter a six-digit authenticator code.");
      return;
    }
    if (!enrolment && !password) return;
    if (action === "regenerate" && !/^\d{6}$/.test(code)) {
      setError("Enter a six-digit authenticator code.");
      return;
    }
    if (action === "disable" && !code.trim()) return;
    const id = ++owner.current;
    const submittedPassword = password;
    const submittedCode = code.trim();
    const pending = enrolment;
    const operation = action;
    locked.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    setPassword("");
    setCode("");
    try {
      // Imperative tRPC mutations do not put passwords, seeds or recovery codes
      // in MutationCache (including mutation variables and success data).
      if (pending) {
        const result = await utils.client.mfa.confirmEnrolment.mutate({
          enrolmentId: pending.enrolmentId,
          code: submittedCode,
        });
        if (!current(id)) return;
        setEnrolment(null);
        setQr("");
        setManual(false);
        setAction(null);
        setRecoveryCodes(result.recoveryCodes);
        setSaved(false);
        setMessage(
          "Two-step sign-in is now enabled. Save your recovery codes before leaving this page."
        );
      } else if (operation === "setup") {
        const result = await utils.client.mfa.beginEnrolment.mutate({
          password: submittedPassword,
        });
        if (!current(id)) return;
        if (new Date(result.expiresAt).getTime() <= Date.now()) {
          setAction(null);
          setError("This setup has expired. Start again with your password.");
        } else setEnrolment(result);
      } else if (operation === "regenerate") {
        const result = await utils.client.mfa.regenerateRecoveryCodes.mutate({
          password: submittedPassword,
          code: submittedCode,
        });
        if (!current(id)) return;
        setAction(null);
        setRecoveryCodes(result.recoveryCodes);
        setSaved(false);
        setMessage(
          "New recovery codes created. Your previous codes no longer work; other sessions have been signed out."
        );
      } else if (operation === "disable") {
        await utils.client.mfa.disable.mutate({
          password: submittedPassword,
          code: submittedCode,
        });
        if (!current(id)) return;
        wipeCredentials();
        setMessage(
          "Two-step sign-in is disabled. Other sessions have been signed out."
        );
      }
      if (pending || operation === "regenerate" || operation === "disable") {
        // Identity refresh uses the rotated cookie. The account-id key stays
        // stable, so a same-account refresh cannot hide the one-time codes.
        void utils.auth.me.invalidate().catch(() => {});
      }
      try {
        await readStatus(id);
      } catch {
        if (current(id)) {
          setStatus(null);
          setError(
            "Your change completed, but security status could not be refreshed. Keep any recovery codes shown and retry status."
          );
        }
      }
    } catch {
      if (!current(id)) return;
      wipeCredentials();
      setStatus(null);
      setError(
        "We could not confirm the outcome. Checking your security status…"
      );
      try {
        const next = await readStatus(id);
        if (!current(id)) return;
        setError(
          next.enabled
            ? "Two-step sign-in is enabled. If a code-changing request completed but no codes were received, generate new recovery codes with your password and authenticator."
            : "Two-step sign-in is not enabled. The request was not confirmed; check your password and start again."
        );
      } catch {
        if (current(id))
          setError(
            "The outcome is unknown. Retry security status before making another change."
          );
      }
    } finally {
      if (current(id)) {
        locked.current = false;
        setBusy(false);
      }
    }
  }
  function choose(next: Action) {
    if (locked.current) return;
    wipeCredentials();
    setAction(next);
    setError("");
    setMessage("");
  }
  function downloadCodes() {
    if (!recoveryCodes.length) return;
    const blob = new Blob(
      [
        "JLT Portal recovery codes\n\nEach code can be used once. Store privately, away from your device.\n\n" +
          recoveryCodes.join("\n") +
          "\n",
      ],
      { type: "text/plain;charset=utf-8" }
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "jlt-recovery-codes.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    // The local Blob URL contains no credentials and is never a login URL.
    URL.revokeObjectURL(url);
  }

  const passkeySetupReady = !agentAccount || (
    !!status?.configured && status.enabled && !enrolment && recoveryCodes.length === 0
  );

  return (
    <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] mx-auto w-full max-w-7xl portal-v2-page space-y-5 p-4 sm:p-6">
      <header className="portal-page-header flex-col flex flex-wrap items-start justify-between gap-3">
        <div className="portal-page-header flex-col items-start">
          <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
            Your account
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-foreground">
            Security
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            An extra layer of protection for your JLT sign-in.
          </p>
        </div>
        <span className="rounded-full bg-primary/20 px-3 py-1 text-xs font-semibold text-foreground">
          {agentAccount
            ? "Optional protection"
            : status?.adminEnrolmentAvailable
            ? "Optional admin rollout"
            : status?.canEnrol
              ? "Optional pilot"
              : "Optional protection"}
        </span>
      </header>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]" data-account-workspace>
        <section className="min-w-0 space-y-5" aria-label="Sign-in methods">
        {agentAccount && (
          <p className="rounded-lg bg-primary/10 p-3 text-sm">
            Setup order: enable your Authenticator app, save your recovery codes,
            then optionally add a passkey. A verified passkey replaces your password
            and authenticator code for that sign-in; your Authenticator stays available
            as a fallback. There is no setup deadline.
          </p>
        )}
        <Card className="portal-panel overflow-hidden shadow-sm">
          <CardHeader className="border-b border-border bg-muted/30">
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-primary/25 p-2">
                <ShieldCheck size={24} aria-hidden="true" />
              </div>
              <div className="portal-page-header flex-col items-start">
                <h2 className="font-semibold">Authenticator app</h2>
                <p className="text-sm text-muted-foreground">
                  Two-step sign-in
                </p>
              </div>
              <span className="ml-auto rounded-full bg-muted px-2.5 py-1 text-xs font-medium">
                {status
                  ? status.enabled
                    ? "Enabled"
                    : "Not enabled"
                  : "Checking"}
              </span>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 pt-5">
            {busy && (
              <p role="status" className="flex items-center gap-2 text-sm">
                <Loader2
                  size={16}
                  className="animate-spin"
                  aria-hidden="true"
                />
                Updating security…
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
            {!status && !busy && (
              <Button variant="outline" onClick={refresh}>
                Retry security status
              </Button>
            )}
            {recoveryCodes.length > 0 ? (
              <section className="space-y-4" aria-label="Recovery codes">
                <div>
                  <h3 className="font-semibold">Save your recovery codes</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    These are shown only once. Each code lets you sign in once
                    if you lose access to your phone. Store them somewhere
                    private, separate from your authenticator.
                  </p>
                </div>
                <div className="portal-form-grid grid grid-cols-1 gap-2 rounded-lg border border-border bg-muted/40 p-3 sm:grid-cols-2">
                  {recoveryCodes.map(value => (
                    <code key={value} className="break-all font-mono text-xs">
                      {value}
                    </code>
                  ))}
                </div>
                <Button type="button" variant="outline" onClick={downloadCodes}>
                  <Download size={16} className="mr-2" aria-hidden="true" />
                  Download recovery codes
                </Button>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={saved}
                    onChange={e => setSaved(e.target.checked)}
                    className="mt-1 accent-[var(--jlt-dark-turquoise)]"
                  />
                  I have saved these recovery codes somewhere safe.
                </label>
                <Button
                  type="button"
                  disabled={!saved || busy}
                  onClick={() => {
                    wipeCredentials();
                    setMessage("Recovery codes saved. Keep them private.");
                  }}
                >
                  Done — hide codes
                </Button>
              </section>
            ) : enrolment ? (
              <form
                onSubmit={run}
                className="space-y-4"
                aria-label="Confirm authenticator setup"
              >
                <div>
                  <h3 className="font-semibold">Scan & confirm</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Add an account in your authenticator app and scan this QR
                    code. Setup expires at{" "}
                    {new Date(enrolment.expiresAt).toLocaleTimeString()}.
                  </p>
                </div>
                {qr ? (
                  <img
                    src={qr}
                    alt="Authenticator setup QR code"
                    width={220}
                    height={220}
                    className="mx-auto rounded-lg border border-border bg-white"
                  />
                ) : (
                  <p className="text-sm" role="status">
                    Generating QR code on this device…
                  </p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setManual(!manual)}
                  aria-expanded={manual}
                >
                  {manual ? "Hide manual setup key" : "Show manual setup key"}
                </Button>
                {manual && (
                  <div className="rounded-lg border border-border p-3">
                    <p className="mb-1 text-xs text-muted-foreground">
                      Enter this key in your authenticator. Do not share it.
                    </p>
                    <code className="break-all font-mono text-sm">
                      {enrolment.secret}
                    </code>
                  </div>
                )}
                <div className="space-y-2">
                  <Label htmlFor="security-confirm-code">
                    Six-digit authenticator code
                  </Label>
                  <Input
                    id="security-confirm-code"
                    value={code}
                    onChange={e =>
                      setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="000000"
                    disabled={busy}
                    required
                    className="font-mono text-lg tracking-[0.3em]"
                  />
                </div>
                <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex gap-2">
                  <Button type="submit" disabled={busy || code.length !== 6}>
                    Confirm & enable
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => choose(null)}
                  >
                    Cancel setup
                  </Button>
                </div>
              </form>
            ) : action ? (
              <form
                onSubmit={run}
                className="space-y-4"
                aria-label="Confirm security change"
              >
                <div>
                  <h3 className="font-semibold">
                    {action === "setup"
                      ? "Set up your authenticator"
                      : action === "regenerate"
                        ? "Generate new recovery codes"
                        : "Disable two-step sign-in"}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {action === "setup"
                      ? "Confirm your current password to start. You will need an authenticator app on your phone."
                      : action === "regenerate"
                        ? "Your old recovery codes will stop working and other sessions will be signed out. Confirm with your current password and authenticator code."
                        : "Your account will no longer require a second step. Confirm with your current password and authenticator code, or a recovery code if you lost your phone. Other sessions will be signed out."}
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="security-password">Current password</Label>
                  <Input
                    id="security-password"
                    type="password"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    autoComplete="current-password"
                    disabled={busy}
                    required
                  />
                </div>
                {action !== "setup" && (
                  <div className="space-y-2">
                    <Label htmlFor="security-factor">
                      {action === "disable"
                        ? "Authenticator or recovery code"
                        : "Six-digit authenticator code"}
                    </Label>
                    <Input
                      id="security-factor"
                      value={code}
                      onChange={e =>
                        setCode(
                          action === "regenerate"
                            ? e.target.value.replace(/\D/g, "").slice(0, 6)
                            : e.target.value
                        )
                      }
                      inputMode={action === "regenerate" ? "numeric" : "text"}
                      autoComplete="one-time-code"
                      maxLength={action === "regenerate" ? 6 : 100}
                      disabled={busy}
                      required
                      className="font-mono"
                    />
                  </div>
                )}
                <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex gap-2">
                  <Button
                    type="submit"
                    variant={action === "disable" ? "destructive" : "default"}
                    disabled={
                      busy || !password || (action !== "setup" && !code.trim())
                    }
                  >
                    {action === "setup"
                      ? "Continue to setup"
                      : action === "regenerate"
                        ? "Generate new codes"
                        : "Confirm disable"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => choose(null)}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              status && (
                <div className="space-y-4">
                  <p className="text-sm text-muted-foreground">
                    {status.enabled
                      ? "When signing in with your password, you will be asked for an authenticator code. Keep recovery codes safe in case you lose your phone."
                      : status.adminEnrolmentAvailable
                        ? "Use an authenticator app to add a six-digit verification code after your password. Admin setup is optional; there is no enrolment deadline."
                        : status.canEnrol
                          ? agentAccount
                            ? "Use an authenticator app to add a six-digit verification code after your password. Setup is optional; there is no enrolment deadline."
                            : "Use an authenticator app to add a six-digit verification code after your password. This pilot is optional."
                          : "Two-step sign-in adds a six-digit verification code after your password. Enrolment is optional."}
                  </p>
                  {status.enabled ? (
                    <>
                      <div className="rounded-lg border border-border p-3 text-sm">
                        <KeyRound
                          size={16}
                          className="mr-2 inline"
                          aria-hidden="true"
                        />
                        <strong>{status.recoveryCodesRemaining}</strong>{" "}
                        recovery codes remaining
                        {status.enabledAt && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Enabled{" "}
                            {new Date(status.enabledAt).toLocaleDateString()}
                          </p>
                        )}
                      </div>
                      <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex gap-2">
                        <Button
                          variant="outline"
                          disabled={busy || !status.configured}
                          onClick={() => choose("regenerate")}
                        >
                          Generate new recovery codes
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy || !status.configured}
                          onClick={() => choose("disable")}
                        >
                          Disable two-step sign-in
                        </Button>
                      </div>
                      {!status.configured && (
                        <p
                          role="status"
                          className="text-sm text-muted-foreground"
                        >
                          Security changes are temporarily unavailable. Your
                          existing protection remains in place.
                        </p>
                      )}
                    </>
                  ) : status.configured && status.canEnrol ? (
                    <Button disabled={busy} onClick={() => choose("setup")}>
                      Set up authenticator
                    </Button>
                  ) : (
                    <p
                      role="status"
                      className="rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground"
                    >
                      {status.configured
                        ? "Authenticator setup is not available for this account in the current optional rollout. Your existing sign-in is unchanged."
                        : "Authenticator setup is not available yet. Your existing sign-in is unchanged."}
                    </p>
                  )}
                </div>
              )
            )}
            {status && !enrolment && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={refresh}
              >
                Refresh security status
              </Button>
            )}
          </CardContent>
        </Card>
        {passkeysEligible && (
          <PasskeysPanel
            key={`${passkeysScope}:${agentAccount ? passkeySetupReady : "admin"}`}
            agentSetupReady={passkeySetupReady}
          />
        )}
        </section>
        <aside aria-label="Authenticator and account recovery guidance" className="portal-panel space-y-3 rounded-xl bg-[#E6F4F1] p-5 text-[#24343D]">
          <Smartphone
            size={24}
            className="text-[#25736F]"
            aria-hidden="true"
          />
          <h2 className="font-semibold">Your phone. Your protection.</h2>
          <p className="text-sm leading-relaxed text-[#52636D]">
            Use an authenticator such as Google Authenticator, Microsoft
            Authenticator or 1Password. Codes work without a text message.
          </p>
          <p className="text-sm leading-relaxed text-[#52636D]">
            Lost your phone? Sign in with an unused recovery code. Once signed
            in, you can disable two-step sign-in with your current password and
            an unused recovery code, then set up a new authenticator if
            eligible.
          </p>
          <p className="text-sm leading-relaxed text-[#52636D]">
            If you have neither your authenticator nor an unused recovery code,
            contact support@thejltgroup.co.uk for the human account-recovery
            process. Identity checks are required; there is no self-service
            bypass or automatic MFA reset.
          </p>
          <p className="border-t border-[#DCE5E8] pt-3 text-xs leading-relaxed text-[#52636D]">
            Never share your setup key, password or recovery codes. JLT will not
            ask you to send these by email.
          </p>
        </aside>
      </div>
    </div>
  );
}
