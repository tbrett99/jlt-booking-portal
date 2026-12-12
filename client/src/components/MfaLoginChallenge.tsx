import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, ShieldCheck } from "lucide-react";
import { safeReturnPath } from "@/lib/safeReturnPath";
import MfaRecoverySetup from "@/components/mfa-support/MfaRecoverySetup";

export interface MfaLoginChallengeProps {
  returnTo?: string;
  onCancel: () => void;
  /** Reauthentication callers verify fresh identity themselves, without navigation. */
  onSuccess?: () => void | Promise<void>;
}

export default function MfaLoginChallenge({
  returnTo = "/",
  onCancel,
  onSuccess,
}: MfaLoginChallengeProps) {
  const utils = trpc.useUtils();
  const challenge = trpc.mfa.loginChallenge.useQuery(undefined, {
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [recoveryChallengeExpiry, setRecoveryChallengeExpiry] = useState<number | null>(null);
  const owner = useRef(0);
  const alive = useRef(true);
  const locked = useRef(false);
  useEffect(() => {
    alive.current = true;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      alive.current = false;
      owner.current += 1;
      window.clearInterval(timer);
    };
  }, []);
  const expires = challenge.data?.expiresAt
    ? new Date(challenge.data.expiresAt).getTime()
    : 0;
  const pending = Boolean(challenge.data?.pending && expires > now);
  const recoveryRequired = Boolean(challenge.data && "recoveryRequired" in challenge.data && challenge.data.recoveryRequired === true);
  useEffect(() => {
    if (!pending || !recoveryRequired || challenge.error || recoveryChallengeExpiry !== null) return;
    owner.current += 1;
    locked.current = false;
    setBusy(false);
    setCode("");
    setRecoveryChallengeExpiry(expires);
  }, [pending, recoveryRequired, challenge.error, recoveryChallengeExpiry, expires]);
  useEffect(() => {
    if (!pending) setCode("");
  }, [pending]);
  const current = (id: number) => alive.current && owner.current === id;
  const go = async () => {
    setCode("");
    setMessage("");
    if (onSuccess) await onSuccess();
    else window.location.href = safeReturnPath(returnTo);
  };

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (
      locked.current ||
      !pending ||
      recoveryRequired ||
      uncertain ||
      challenge.error ||
      challenge.isFetching
    )
      return;
    const submitted = code.trim();
    if (!recovery && !/^\d{6}$/.test(submitted)) {
      setMessage("Enter the six-digit code from your authenticator app.");
      return;
    }
    if (recovery && !submitted) return;
    const id = ++owner.current;
    locked.current = true;
    setBusy(true);
    setMessage("");
    setCode("");
    try {
      // Direct tRPC calls deliberately avoid MutationCache retaining factor values.
      const result = await utils.client.mfa.verifyLogin.mutate({
        code: submitted,
      });
      if (!current(id)) return;
      if (result.success === true) await go();
      else
        setMessage(
          "Verification was not completed. Check your code and try again."
        );
    } catch {
      if (!current(id)) return;
      setMessage(
        "We could not confirm verification. Checking your sign-in status…"
      );
      try {
        const refreshed = await challenge.refetch();
        if (!current(id)) return;
        if (refreshed.error) throw refreshed.error;
        if (!refreshed.data?.pending) {
          const user = await utils.client.auth.me.query();
          if (!current(id)) return;
          if (user) {
            await go();
            return;
          }
        }
        setMessage(
          refreshed.data?.pending
            ? "Verification was not completed. Try a current authenticator code or an unused recovery code."
            : "This sign-in has expired or was used. Go back and sign in again."
        );
      } catch {
        if (current(id)) {
          setUncertain(true);
          setMessage(
            "Your sign-in status could not be checked. Check the status before trying again."
          );
        }
      }
    } finally {
      if (current(id)) {
        locked.current = false;
        setBusy(false);
      }
    }
  }

  async function cancel(propagateFailure = false) {
    if (locked.current) return;
    const id = ++owner.current;
    locked.current = true;
    setBusy(true);
    setCode("");
    setMessage("");
    try {
      await utils.client.mfa.cancelLogin.mutate();
      if (current(id)) onCancel();
    } catch (failure) {
      if (current(id))
        setMessage(
          "We could not cancel this sign-in. Please try Back to sign in again."
        );
      if (propagateFailure) throw failure;
    } finally {
      if (current(id)) {
        locked.current = false;
        setBusy(false);
      }
    }
  }

  // Latch the recovery owner until explicit cancellation/Continue. A consumed
  // cookie or expiry refresh must not discard once-only codes after success.
  if (recoveryChallengeExpiry !== null) {
    return <MfaRecoverySetup
      challengeValid={pending && recoveryRequired && !challenge.error && expires === recoveryChallengeExpiry}
      challengeExpiresAt={recoveryChallengeExpiry}
      onCancel={() => cancel(true)}
      onSuccess={go}
      onConfirmed={() => { setCode(""); setMessage(""); }}
    />;
  }

  return (
    <section className="space-y-4" aria-label="Two-step sign-in">
      <div className="flex items-start gap-3">
        <div className="rounded-xl bg-primary/20 p-2 text-foreground">
          <ShieldCheck size={22} aria-hidden="true" />
        </div>
        <div>
          <h2 className="text-lg font-semibold">Verify your sign-in</h2>
          <p className="text-sm text-muted-foreground">
            One more step to keep your JLT account secure.
          </p>
        </div>
      </div>
      {challenge.isLoading || challenge.isFetching ? (
        <p role="status" className="flex items-center gap-2 text-sm">
          <Loader2 size={16} className="animate-spin" />
          Checking sign-in…
        </p>
      ) : challenge.error ? (
        <p role="alert" className="text-sm text-destructive">
          We could not check your sign-in. Please retry.
        </p>
      ) : !pending ? (
        <p role="status" className="text-sm text-muted-foreground">
          This sign-in has expired or was used. Go back and sign in again.
        </p>
      ) : (
        <form onSubmit={verify} className="space-y-3">
          <div className="space-y-2">
            <Label htmlFor="mfa-login-code">
              {recovery ? "Recovery code" : "Authenticator code"}
            </Label>
            <Input
              id="mfa-login-code"
              type="text"
              value={code}
              onChange={e =>
                setCode(
                  recovery
                    ? e.target.value
                    : e.target.value.replace(/\D/g, "").slice(0, 6)
                )
              }
              autoComplete="one-time-code"
              inputMode={recovery ? "text" : "numeric"}
              maxLength={recovery ? 100 : 6}
              disabled={busy}
              placeholder={
                recovery ? "Enter an unused recovery code" : "000000"
              }
              required
              className={
                recovery ? "font-mono" : "font-mono text-lg tracking-[0.3em]"
              }
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {recovery
              ? "Each recovery code can be used once. Keep the others safe."
              : "Use the current six-digit code from your authenticator app. If you just used it, wait for the next code."}
          </p>
          <Button
            type="submit"
            className="w-full"
            disabled={
              busy ||
              uncertain ||
              (!recovery && code.length !== 6) ||
              !code.trim()
            }
          >
            {busy ? "Verifying…" : "Verify & sign in"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            disabled={busy}
            onClick={() => {
              setRecovery(!recovery);
              setCode("");
              setMessage("");
            }}
          >
            {recovery ? "Use authenticator app" : "Use a recovery code"}
          </Button>
        </form>
      )}
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => void cancel()}
          disabled={busy}
        >
          Back to sign in
        </Button>
        {(challenge.error || message || uncertain) && (
          <Button
            type="button"
            variant="ghost"
            disabled={busy || challenge.isFetching}
            onClick={async () => {
              if (locked.current) return;
              const id = ++owner.current;
              locked.current = true;
              setBusy(true);
              setCode("");
              try {
                const refreshed = await challenge.refetch();
                if (refreshed.error) throw refreshed.error;
                if (current(id)) {
                  setUncertain(false);
                  setMessage("");
                }
              } catch {
                if (current(id)) {
                  setUncertain(true);
                  setMessage(
                    "Your sign-in status could not be checked. Please retry."
                  );
                }
              } finally {
                if (current(id)) {
                  locked.current = false;
                  setBusy(false);
                }
              }
            }}
          >
            Check sign-in status
          </Button>
        )}
      </div>
    </section>
  );
}
