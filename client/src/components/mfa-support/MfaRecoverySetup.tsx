import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import QRCode from "qrcode";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";

type Props = {
  challengeValid: boolean;
  challengeExpiresAt: number;
  onCancel: () => void | Promise<void>;
  onSuccess: () => void | Promise<void>;
  onConfirmed: () => void;
};
type Enrolment = {
  enrolmentId: string;
  secret: string;
  otpauthUri: string;
  expiresAt: Date;
};
type Phase =
  | "ready"
  | "setup"
  | "uncertain"
  | "restart"
  | "session"
  | "expired"
  | "codes";

export default function MfaRecoverySetup(props: Props) {
  const session = usePortalSessionLock();
  const [location] = useLocation();
  const search = useSearch();
  if (session.locked) return null;
  return <RecoverySetup key={`${location}?${search}`} {...props} />;
}

function RecoverySetup({
  challengeValid,
  challengeExpiresAt,
  onCancel,
  onSuccess,
  onConfirmed,
}: Props) {
  const utils = trpc.useUtils();
  const [phase, setPhase] = useState<Phase>("ready");
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [setupExpiresAt, setSetupExpiresAt] = useState<number | null>(null);
  const [qr, setQr] = useState("");
  const [manual, setManual] = useState(false);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [downloaded, setDownloaded] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(false);
  const generation = useRef(0);
  const locked = useRef(false);
  const completed = useRef(false);
  const cancelling = useRef(false);
  const confirming = useRef(false);
  const initialExpiry = useRef(challengeExpiresAt);
  const current = (id: number) => alive.current && generation.current === id;
  function wipeSetup() {
    setEnrolment(null);
    setQr("");
    setManual(false);
    setCode("");
  }
  function wipeAll() {
    wipeSetup();
    setCodes([]);
    setDownloaded(false);
    setSaved(false);
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current += 1;
      locked.current = false;
    };
  }, []);
  useEffect(() => {
    // Issuing the verified session consumes the challenge. Never let a query
    // refresh remove once-only codes after a confirmed completion.
    if (completed.current) return;
    if (
      initialExpiry.current !== challengeExpiresAt ||
      (!challengeValid && !confirming.current)
    ) {
      generation.current += 1;
      locked.current = false;
      setBusy(false);
      wipeAll();
      setPhase("expired");
      setError(
        "This recovery sign-in is no longer valid. Go back and sign in again."
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challengeValid, challengeExpiresAt]);
  useEffect(() => {
    if (completed.current) return;
    const expiresAt = Math.min(challengeExpiresAt, setupExpiresAt ?? Infinity);
    const expire = () => {
      if (Date.now() < expiresAt || completed.current) return;
      generation.current += 1;
      locked.current = false;
      confirming.current = false;
      setBusy(false);
      wipeAll();
      setPhase("expired");
      setError(
        "This recovery setup has expired. Go back and sign in again for a new setup."
      );
    };
    expire();
    const timer = window.setInterval(expire, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challengeExpiresAt, setupExpiresAt]);
  useEffect(() => {
    if (!enrolment) return;
    let cancelled = false;
    const id = generation.current;
    void QRCode.toDataURL(enrolment.otpauthUri, {
      width: 220,
      margin: 2,
      errorCorrectionLevel: "M",
    })
      .then(image => {
        if (
          !cancelled &&
          current(id) &&
          Date.now() < +new Date(enrolment.expiresAt)
        )
          setQr(image);
      })
      .catch(() => {
        if (!cancelled && current(id))
          setError(
            "The QR code could not be generated on this device. Use the manual setup key instead."
          );
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enrolment]);

  async function begin() {
    if (
      locked.current ||
      completed.current ||
      !challengeValid ||
      challengeExpiresAt <= Date.now() ||
      (phase !== "ready" && phase !== "restart")
    )
      return;
    const id = ++generation.current;
    locked.current = true;
    setBusy(true);
    wipeAll();
    setError("");
    try {
      // All credential RPCs are imperative: no Query/MutationCache secrets.
      const result = await utils.client.mfa.beginRecovery.mutate();
      if (!current(id)) return;
      if (
        !result.enrolmentId ||
        !result.secret ||
        !result.otpauthUri.startsWith("otpauth://") ||
        !Number.isFinite(+new Date(result.expiresAt)) ||
        +new Date(result.expiresAt) <= Date.now() ||
        challengeExpiresAt <= Date.now()
      )
        throw new Error("Expired recovery setup");
      setEnrolment(result);
      setSetupExpiresAt(+new Date(result.expiresAt));
      setPhase("setup");
    } catch {
      if (current(id)) {
        wipeAll();
        setPhase("uncertain");
        setError(
          "Setup was not confirmed. Check fresh sign-in status before explicitly starting a new setup. Nothing will be retried automatically."
        );
      }
    } finally {
      if (current(id)) {
        locked.current = false;
        setBusy(false);
      }
    }
  }
  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (
      locked.current ||
      !enrolment ||
      phase !== "setup" ||
      !challengeValid ||
      !/^\d{6}$/.test(code) ||
      Date.now() >= Math.min(challengeExpiresAt, +new Date(enrolment.expiresAt))
    )
      return;
    const id = ++generation.current;
    const enrolmentId = enrolment.enrolmentId;
    const submittedCode = code;
    locked.current = true;
    confirming.current = true;
    setBusy(true);
    setCode("");
    setError("");
    // The QR/key are no longer needed once confirmation starts.
    wipeSetup();
    try {
      const result = await utils.client.mfa.confirmRecovery.mutate({
        enrolmentId,
        code: submittedCode,
      });
      if (!current(id)) return;
      if (
        result.success !== true ||
        !Array.isArray(result.recoveryCodes) ||
        !result.recoveryCodes.length
      )
        throw new Error("Unconfirmed recovery");
      completed.current = true;
      setCodes(result.recoveryCodes);
      setPhase("codes");
      setDownloaded(false);
      setSaved(false);
      onConfirmed();
      // Do not invalidate auth, navigate or invoke onSuccess until saved.
    } catch {
      if (current(id)) {
        wipeAll();
        setPhase("uncertain");
        setError(
          "Recovery confirmation was not received. The outcome is uncertain; check fresh sign-in status. Do not submit that setup again. Recovery codes cannot be shown again."
        );
      }
    } finally {
      if (current(id)) {
        confirming.current = false;
        locked.current = false;
        setBusy(false);
      }
    }
  }
  async function checkStatus() {
    if (locked.current || completed.current) return;
    const id = ++generation.current;
    locked.current = true;
    setBusy(true);
    wipeAll();
    try {
      const challenge = await utils.client.mfa.loginChallenge.query();
      if (!current(id)) return;
      const recoveryRequired =
        "recoveryRequired" in challenge && challenge.recoveryRequired === true;
      if (
        challenge.pending &&
        recoveryRequired &&
        challenge.expiresAt &&
        +new Date(challenge.expiresAt) > Date.now()
      ) {
        setPhase("restart");
        setSetupExpiresAt(null);
        setError(
          "Recovery is still required. You may explicitly start a new setup with a new key. The previous confirmation will not be repeated."
        );
      } else {
        const user = await utils.client.auth.me.query();
        if (!current(id)) return;
        setPhase(user ? "session" : "expired");
        setError(
          user
            ? "A signed-in session exists, but the once-only recovery codes were not received. Do not repeat recovery. Go back to sign in, then manage new recovery codes in Security with your new authenticator."
            : "This recovery sign-in has expired or was used. Go back and sign in again."
        );
      }
    } catch {
      if (current(id)) {
        setPhase("uncertain");
        setError(
          "Your recovery status is unavailable. Check status again or go back to sign in. No setup or confirmation has been retried."
        );
      }
    } finally {
      if (current(id)) {
        locked.current = false;
        setBusy(false);
      }
    }
  }
  async function cancel() {
    if (cancelling.current) return;
    const id = ++generation.current;
    cancelling.current = true;
    locked.current = true;
    confirming.current = false;
    setBusy(true);
    wipeAll();
    setPhase("expired");
    setError("");
    try {
      await onCancel();
    } catch {
      if (current(id))
        setError(
          "Cancellation could not be confirmed. Use Back to sign in again."
        );
    } finally {
      if (current(id)) {
        cancelling.current = false;
        locked.current = false;
        setBusy(false);
      }
    }
  }
  function download() {
    if (!codes.length) return;
    let url: string | undefined;
    try {
      url = URL.createObjectURL(
        new Blob(
          [
            "JLT Portal recovery codes\n\nEach code can be used once. Keep these private and separate from your authenticator.\n\n" +
              codes.join("\n") +
              "\n",
          ],
          { type: "text/plain;charset=utf-8" }
        )
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "jlt-recovery-codes.txt";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setDownloaded(true);
    } catch {
      setError(
        "The download could not be started. Try downloading again before continuing."
      );
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }
  async function proceed() {
    if (locked.current || !completed.current || !downloaded || !saved) return;
    const id = ++generation.current;
    locked.current = true;
    setBusy(true);
    wipeAll();
    try {
      await onSuccess();
    } catch {
      if (current(id))
        setError(
          "Your recovery completed, but continuing failed. Your saved codes remain valid; go back and sign in again."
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
      aria-label="Recover authenticator"
      className="space-y-4 text-slate-800"
    >
      <div>
        <h2 className="text-lg font-semibold text-emerald-950">
          Set up your replacement authenticator
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Support has reset your authenticator. Two-step protection remains
          required. Add a new authenticator before continuing to the Portal.
        </p>
      </div>
      {busy && (
        <p role="status" className="text-sm">
          Updating recovery…
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-amber-900">
          {error}
        </p>
      )}
      {phase === "codes" ? (
        <section aria-label="New recovery codes" className="space-y-3">
          <h3 className="font-semibold">Save your new recovery codes</h3>
          <p className="text-sm text-slate-600">
            Your new authenticator is confirmed. These codes are shown only
            once; old recovery codes no longer work. Download them and store
            them privately, separate from your authenticator, before continuing.
          </p>
          <div className="grid gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
            {codes.map(value => (
              <code key={value} className="break-all text-xs">
                {value}
              </code>
            ))}
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={busy || !codes.length}
            onClick={download}
          >
            Download recovery codes
          </Button>
          <label className="flex items-start gap-2 text-sm">
            <input
              id="mfa-recovery-saved"
              type="checkbox"
              checked={saved}
              disabled={!downloaded || busy}
              onChange={e => setSaved(e.target.checked)}
            />
            I have saved these recovery codes somewhere safe.
          </label>
          <Button
            type="button"
            disabled={busy || !downloaded || !saved}
            onClick={proceed}
          >
            Continue
          </Button>
        </section>
      ) : phase === "setup" && enrolment ? (
        <form
          onSubmit={confirm}
          aria-label="Confirm replacement authenticator"
          className="space-y-3"
        >
          <p className="text-sm">
            Scan this code in your authenticator app. Setup expires at{" "}
            {new Date(
              Math.min(challengeExpiresAt, +new Date(enrolment.expiresAt))
            ).toLocaleTimeString()}
            .
          </p>
          {qr ? (
            <img
              src={qr}
              alt="Replacement authenticator setup QR code"
              width={220}
              height={220}
              className="mx-auto rounded-md border border-slate-200 bg-white"
            />
          ) : (
            <p role="status" className="text-sm">
              Generating QR code on this device…
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            aria-expanded={manual}
            onClick={() => setManual(!manual)}
          >
            {manual ? "Hide manual setup key" : "Show manual setup key"}
          </Button>
          {manual && (
            <div className="rounded-md border border-slate-200 p-3">
              <p className="text-xs text-slate-600">
                Enter this key in your authenticator app. Never share it with
                staff or by email.
              </p>
              <code className="break-all text-sm">{enrolment.secret}</code>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="mfa-recovery-code">
              New six-digit authenticator code
            </Label>
            <Input
              id="mfa-recovery-code"
              value={code}
              onChange={e =>
                setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
              }
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              disabled={busy}
            />
          </div>
          <Button type="submit" disabled={busy || code.length !== 6}>
            Confirm replacement authenticator
          </Button>
        </form>
      ) : phase === "ready" || phase === "restart" ? (
        <Button
          type="button"
          disabled={busy || !challengeValid || challengeExpiresAt <= Date.now()}
          onClick={begin}
        >
          {phase === "restart"
            ? "Start a new recovery setup"
            : "Set up replacement authenticator"}
        </Button>
      ) : null}
      {(phase === "uncertain" || phase === "restart") && (
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={checkStatus}
        >
          Check recovery sign-in status
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        disabled={cancelling.current}
        onClick={cancel}
      >
        Back to sign in
      </Button>
    </section>
  );
}
