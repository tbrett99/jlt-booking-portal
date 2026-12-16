import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { useLocation, useSearch } from "wouter";
import MfaLoginChallenge from "@/components/MfaLoginChallenge";
import { requiresMfa, safeReturnPath } from "@/lib/safeReturnPath";
import { Eye, EyeOff, Loader2, CheckCircle2 } from "lucide-react";
import { passwordSignInErrorText } from "@/lib/passwordSignInError";
import { startAuthentication } from "@simplewebauthn/browser";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { authenticationResponseSchema } from "@shared/passkeys";
import {
  cancelNativePasskey,
  isPasskeyCancellation,
  passkeyAvailabilityMessage,
  PASSKEY_FALLBACK,
} from "@/components/passkeys/browser";

export default function LoginPage() {
  const session = usePortalSessionLock();
  const [location] = useLocation();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const ownCallsLink =
    window.location.pathname === "/my-calls"
      ? `/my-calls${window.location.search}`
      : "/";
  const returnTo = safeReturnPath(
    params.get("returnTo"),
    safeReturnPath(ownCallsLink)
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [mfaRequired, setMfaRequired] = useState(params.get("mfa") === "1");
  const alive = useRef(true);
  const locked = useRef(false);
  const owner = useRef(0);
  const nativePending = useRef(false);
  const [passkeyPending, setPasskeyPending] = useState(false);
  const [passkeyMessage, setPasskeyMessage] = useState("");
  const [passkeyNeedsCheck, setPasskeyNeedsCheck] = useState(false);
  const [confirmedSession, setConfirmedSession] = useState(false);
  const passkeyUnavailable = passkeyAvailabilityMessage();
  useEffect(() => {
    alive.current = !session.locked;
    setPassword("");
    setShowPassword(false);
    setIsLoading(false);
    setLoginError("");
    setPasskeyPending(false);
    setPasskeyMessage("");
    setPasskeyNeedsCheck(false);
    setConfirmedSession(false);
    locked.current = false;
    if (params.get("mfa") === "1") setMfaRequired(true);
    return () => {
      alive.current = false;
      owner.current += 1;
      locked.current = false;
      if (nativePending.current) cancelNativePasskey();
      nativePending.current = false;
    };
  }, [search, location, session.locked, session.retainedUser?.id]);

  // Forgot password modal state
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotSent, setForgotSent] = useState(false);

  const utils = trpc.useUtils();
  const forgotMutation = trpc.auth.forgotPassword.useMutation({
    onSuccess: () => {
      setForgotSent(true);
    },
    onError: err => {
      toast.error(err.message || "Something went wrong. Please try again.");
    },
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !alive.current ||
      locked.current ||
      mfaRequired ||
      passkeyNeedsCheck ||
      confirmedSession
    )
      return;
    if (!email || !password) {
      toast.error("Please enter your email and password");
      return;
    }
    locked.current = true;
    const id = ++owner.current;
    const submittedPassword = password;
    setPassword("");
    setShowPassword(false);
    setIsLoading(true);
    setLoginError("");
    try {
      // Do not put passwords in QueryClient's MutationCache, even while pending.
      const data = await utils.client.auth.loginWithPassword.mutate({
        email,
        password: submittedPassword,
      });
      if (!alive.current || owner.current !== id) return;
      if (requiresMfa(data)) {
        setMfaRequired(true);
        return;
      }
      if (!data.success) {
        const text =
          "Sign-in was not completed. Please try again. Support code: SIGN_IN_UNCONFIRMED";
        setLoginError(text);
        toast.error(text);
        return;
      }
      // Hard reload reinitialises auth with the new cookie; own-call and local
      // OAuth authorize return paths retain their query parameters.
      window.location.href = returnTo;
    } catch (error) {
      if (alive.current && owner.current === id) {
        const text = passwordSignInErrorText(error);
        setLoginError(text);
        toast.error(text);
      }
    } finally {
      if (alive.current && owner.current === id) {
        locked.current = false;
        setIsLoading(false);
      }
    }
  };

  const handlePasskey = async () => {
    if (
      !alive.current ||
      locked.current ||
      mfaRequired ||
      passkeyNeedsCheck ||
      confirmedSession ||
      passkeyUnavailable
    )
      return;
    locked.current = true;
    const id = ++owner.current;
    const current = () => alive.current && owner.current === id;
    setPassword("");
    setShowPassword(false);
    setIsLoading(true);
    setPasskeyPending(true);
    setLoginError("");
    setPasskeyMessage(
      "Approve the device prompt with Touch ID, Face ID or your device PIN."
    );
    let finishing = false;
    try {
      // Challenge bindings and sessions stay in HttpOnly cookies. Neither the
      // native response nor credentials enter QueryClient's mutation cache.
      const begin = await utils.client.passkeys.beginAuthentication.mutate();
      if (!current()) return;
      if (new Date(begin.expiresAt).getTime() <= Date.now())
        throw new Error("Expired passkey challenge");
      nativePending.current = true;
      const response = await startAuthentication({
        optionsJSON: begin.options,
      });
      if (!current()) return;
      nativePending.current = false;
      finishing = true;
      const result = await utils.client.passkeys.finishAuthentication.mutate({
        response: authenticationResponseSchema.parse(response),
      });
      if (!current()) return;
      if (result.success !== true || result.mustChangePassword !== false)
        throw new Error("Unconfirmed passkey sign-in");
      window.location.href = returnTo;
    } catch (error) {
      if (!current()) return;
      if (finishing) {
        setPasskeyNeedsCheck(true);
        setPasskeyMessage(
          "Sign-in was not confirmed. Check sign-in status before trying again. No new device prompt will start automatically."
        );
      } else {
        setPasskeyMessage(
          isPasskeyCancellation(error)
            ? `Passkey sign-in cancelled or not approved. ${PASSKEY_FALLBACK}`
            : `Passkey sign-in is not available or was not completed. ${PASSKEY_FALLBACK}`
        );
      }
    } finally {
      if (current()) {
        nativePending.current = false;
        locked.current = false;
        setIsLoading(false);
        setPasskeyPending(false);
      }
    }
  };

  const checkPasskeySignIn = async () => {
    if (!alive.current || locked.current || !passkeyNeedsCheck) return;
    const id = ++owner.current;
    locked.current = true;
    setIsLoading(true);
    setPassword("");
    try {
      const identity = await utils.client.auth.me.query();
      if (!alive.current || owner.current !== id) return;
      if (identity) {
        setConfirmedSession(true);
        setPasskeyMessage(
          "A signed-in session was confirmed. Continue to the Portal to check your account."
        );
      } else {
        setPasskeyMessage(
          `No signed-in session was confirmed. ${PASSKEY_FALLBACK}`
        );
      }
      setPasskeyNeedsCheck(false);
    } catch {
      if (alive.current && owner.current === id)
        setPasskeyMessage(
          "Sign-in status could not be checked. Please retry the status check before signing in again."
        );
    } finally {
      if (alive.current && owner.current === id) {
        locked.current = false;
        setIsLoading(false);
      }
    }
  };

  const handleForgotSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotEmail) return;
    forgotMutation.mutate({
      email: forgotEmail,
      origin: window.location.origin,
    });
  };

  const handleForgotClose = () => {
    setForgotOpen(false);
    setForgotEmail("");
    setForgotSent(false);
  };

  return (
    <div
      className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center p-4 relative isolate py-6"
      style={{
        background: "#F4F7F9",
      }}
    >
      {/* Account context and sign-in workspace */}
      <div className="w-full max-w-5xl relative grid items-start gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]" data-account-entry>
        {/* Logo */}
        <div className="portal-page-header flex-col items-start rounded-2xl bg-[#D9EFEC] p-6 sm:p-8 lg:sticky lg:top-8">
          <div
            className="inline-flex items-center justify-center w-16 h-16 rounded-2xl mb-4 font-bold text-xl"
            style={{ background: "#D9EFEC", color: "#24343D" }}
          >
            JLT
          </div>
          <h1 className="text-2xl font-bold text-[#24343D]">JLT Group</h1>
          <p className="text-[#52636D] text-sm mt-1">Booking Portal</p>
          <div className="mt-6 border-t border-[#B6DDD8] pt-4 space-y-2 text-sm leading-relaxed text-[#52636D]">
            <p>Use your Portal account to access your JLT workspace.</p>
            <p>Password, two-step verification and eligible staff passkey options are kept together here.</p>
          </div>
        </div>

        <section className="min-w-0 space-y-4" aria-label="Portal sign-in">
        <Card className="portal-panel border shadow-sm">
          <CardHeader className="pb-4">
            <h2 className="text-lg font-semibold text-center">
              Sign in to your account
            </h2>
          </CardHeader>
          <CardContent>
            {mfaRequired ? (
              <MfaLoginChallenge
                returnTo={returnTo}
                onCancel={() => {
                  setPassword("");
                  setShowPassword(false);
                  setMfaRequired(false);
                  setIsLoading(false);
                  locked.current = false;
                  const clean = new URL(window.location.href);
                  clean.searchParams.delete("mfa");
                  window.history.replaceState(
                    null,
                    "",
                    clean.pathname + clean.search + clean.hash
                  );
                }}
              />
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="email">Email address</Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    autoComplete="email"
                    disabled={isLoading}
                    required
                  />
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password">Password</Label>
                    <button
                      type="button"
                      onClick={() => setForgotOpen(true)}
                      className="text-xs font-medium hover:underline"
                      style={{ color: "#25736F" }}
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      placeholder="Enter your password"
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      autoComplete="current-password"
                      disabled={isLoading}
                      required
                      className="pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
                {loginError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive"
                  >
                    {loginError}
                  </p>
                )}
                <Button
                  type="submit"
                  className="w-full font-semibold max-w-full whitespace-normal"
                  style={{ background: "#25736F", color: "#FFFFFF" }}
                  disabled={
                    isLoading ||
                    session.locked ||
                    passkeyNeedsCheck ||
                    confirmedSession
                  }
                >
                  {isLoading ? (
                    <>
                      <Loader2 size={16} className="animate-spin mr-2" />
                      Signing in...
                    </>
                  ) : (
                    "Sign In"
                  )}
                </Button>
                <div className="space-y-2 border-t pt-3">
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full text-sm max-w-full whitespace-normal"
                    onClick={handlePasskey}
                    disabled={
                      isLoading ||
                      session.locked ||
                      !!passkeyUnavailable ||
                      passkeyNeedsCheck ||
                      confirmedSession
                    }
                  >
                    {passkeyPending
                      ? "Waiting for passkey…"
                      : "Staff: sign in with a passkey"}
                  </Button>
                  {passkeyUnavailable && (
                    <p role="status" className="text-xs text-muted-foreground">
                      {passkeyUnavailable}
                    </p>
                  )}
                  {passkeyMessage && (
                    <p role="status" className="text-sm text-muted-foreground">
                      {passkeyMessage}
                    </p>
                  )}
                  {passkeyNeedsCheck && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isLoading || session.locked}
                      onClick={checkPasskeySignIn}
                    >
                      Check sign-in status
                    </Button>
                  )}
                  {confirmedSession && (
                    <a className="block text-sm underline" href={returnTo}>
                      Continue to Portal
                    </a>
                  )}
                </div>
              </form>
            )}
          </CardContent>
        </Card>

        <p className="text-center text-[#52636D] text-xs mt-6">
          © {new Date().getFullYear()} JLT Group. All rights reserved.
        </p>
        </section>
      </div>

      {/* Forgot Password Dialog */}
      <Dialog
        open={forgotOpen}
        onOpenChange={open => {
          if (!open) handleForgotClose();
        }}
      >
        <DialogContent className="portal-panel max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reset your password</DialogTitle>
            <DialogDescription>
              Enter your email address and we'll send you a link to reset your
              password.
            </DialogDescription>
          </DialogHeader>
          {forgotSent ? (
            <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex gap-4 py-4 text-center">
              <CheckCircle2 size={48} className="text-green-500" />
              <div>
                <p className="font-semibold">Check your inbox</p>
                <p className="text-sm text-muted-foreground mt-1">
                  Your request has been received. If{" "}
                  <strong>{forgotEmail}</strong> has an eligible password-login
                  account, check your inbox and junk folder for a reset link.
                  Links expire in 1 hour. If nothing arrives, contact
                  support@thejltgroup.co.uk.
                </p>
              </div>
              <Button
                variant="outline"
                onClick={handleForgotClose}
                className="w-full max-w-full whitespace-normal"
              >
                Back to login
              </Button>
            </div>
          ) : (
            <form onSubmit={handleForgotSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="forgot-email">Email address</Label>
                <Input
                  id="forgot-email"
                  type="email"
                  placeholder="you@example.com"
                  value={forgotEmail}
                  onChange={e => setForgotEmail(e.target.value)}
                  autoComplete="email"
                  required
                />
              </div>
              <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="flex-1 max-w-full whitespace-normal"
                  onClick={handleForgotClose}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  className="flex-1 max-w-full whitespace-normal"
                  style={{ background: "#25736F", color: "#FFFFFF" }}
                  disabled={forgotMutation.isPending}
                >
                  {forgotMutation.isPending ? (
                    <>
                      <Loader2 size={14} className="animate-spin mr-2" />
                      Sending...
                    </>
                  ) : (
                    "Send reset link"
                  )}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
