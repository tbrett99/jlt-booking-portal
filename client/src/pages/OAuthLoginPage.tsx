/**
 * OAuthLoginPage
 *
 * Shown when an unauthenticated user arrives at /oauth2/login?returnTo=...
 * (redirected from /api/oauth2/authorize).
 *
 * Provides:
 *  - A login form for existing JLT portal users (redirects back to OAuth authorize on success)
 *  - A clear "Don't have an account?" panel directing new users to contact JLT
 */

import { useState, useEffect, useRef } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { useSearch } from "wouter";
import {
  Eye,
  EyeOff,
  Loader2,
  CheckCircle2,
  ExternalLink,
  Mail,
  UserPlus,
} from "lucide-react";
import MfaLoginChallenge from "@/components/MfaLoginChallenge";
import { requiresMfa, safeReturnPath } from "@/lib/safeReturnPath";
import { passwordSignInErrorText } from "@/lib/passwordSignInError";

export default function OAuthLoginPage() {
  const search = useSearch();
  const params = new URLSearchParams(search);
  const returnTo = safeReturnPath(params.get("returnTo"));
  const [mfaRequired, setMfaRequired] = useState(params.get("mfa") === "1");

  // If the user is already logged in, send them straight to the OAuth authorize
  // endpoint — no need to show the login form.
  const { user, loading } = useAuth();
  useEffect(() => {
    if (!loading && user && !mfaRequired) {
      window.location.href = returnTo;
    }
  }, [user, loading, returnTo, mfaRequired]);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [loginError, setLoginError] = useState("");
  const alive = useRef(true);
  const locked = useRef(false);
  const owner = useRef(0);
  useEffect(() => {
    alive.current = true;
    setPassword("");
    setShowPassword(false);
    setIsLoading(false);
    setLoginError("");
    locked.current = false;
    if (params.get("mfa") === "1") setMfaRequired(true);
    return () => {
      alive.current = false;
      owner.current += 1;
      locked.current = false;
    };
  }, [search]);

  // Forgot password modal state
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotSent, setForgotSent] = useState(false);

  const utils = trpc.useUtils();
  const forgotMutation = trpc.auth.forgotPassword.useMutation({
    onSuccess: () => setForgotSent(true),
    onError: err => {
      toast.error(err.message || "Something went wrong. Please try again.");
    },
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (locked.current || mfaRequired) return;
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
      // Direct tRPC avoids keeping the password in QueryClient mutation state.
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
      className="min-h-screen flex items-center justify-center p-4"
      style={{
        background: "linear-gradient(135deg, #414141 0%, #2a2a2a 100%)",
      }}
    >
      {/* Background decoration */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div
          className="absolute -top-32 -right-32 w-96 h-96 rounded-full opacity-10"
          style={{ background: "#70FFE8" }}
        />
        <div
          className="absolute -bottom-32 -left-32 w-96 h-96 rounded-full opacity-10"
          style={{ background: "#FFC3BC" }}
        />
      </div>

      <div className="w-full max-w-md relative space-y-4">
        {/* Logo & heading */}
        <div className="text-center mb-6">
          <div
            className="inline-flex items-center justify-center w-16 h-16 rounded-2xl mb-4 font-bold text-xl"
            style={{ background: "#70FFE8", color: "#414141" }}
          >
            JLT
          </div>
          <h1 className="text-2xl font-bold text-white">JLT Group</h1>
          <p className="text-white/60 text-sm mt-1">
            Sign in to access the CRM
          </p>
        </div>

        {/* Context banner */}
        <div
          className="rounded-xl px-4 py-3 text-sm flex items-start gap-3"
          style={{
            background: "rgba(112,255,232,0.12)",
            border: "1px solid rgba(112,255,232,0.25)",
          }}
        >
          <ExternalLink
            size={16}
            className="mt-0.5 shrink-0"
            style={{ color: "#70FFE8" }}
          />
          <p className="text-white/80 leading-snug">
            You're signing in to{" "}
            <strong className="text-white">JLT Dashboard CRM</strong> using your
            JLT Portal account. Sign in below to continue.
          </p>
        </div>

        {/* Login card */}
        <Card className="shadow-2xl border-0">
          <CardContent className="pt-6">
            <h2 className="text-base font-semibold mb-4">
              Sign in to your account
            </h2>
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
                      style={{ color: "#02E6D2" }}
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
                  className="w-full font-semibold"
                  style={{ background: "#70FFE8", color: "#414141" }}
                  disabled={isLoading}
                >
                  {isLoading ? (
                    <>
                      <Loader2 size={16} className="animate-spin mr-2" />
                      Signing in...
                    </>
                  ) : (
                    "Sign In & Continue to CRM"
                  )}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>

        {/* No account panel */}
        <Card
          className="shadow-xl border-0"
          style={{ background: "rgba(255,255,255,0.06)" }}
        >
          <CardContent className="pt-5 pb-5">
            <div className="flex items-start gap-3">
              <div
                className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
                style={{ background: "rgba(255,195,188,0.2)" }}
              >
                <UserPlus size={18} style={{ color: "#FFC3BC" }} />
              </div>
              <div className="space-y-1.5">
                <p className="text-white font-medium text-sm">
                  Don't have a JLT Portal account?
                </p>
                <p className="text-white/60 text-xs leading-relaxed">
                  Access to the JLT Portal and CRM is by invitation only. If
                  you're a JLT agent and haven't received your login details
                  yet, please contact the JLT Memberships team to get set up.
                </p>
                <a
                  href="mailto:memberships@thejltgroup.co.uk?subject=JLT Portal Account Request"
                  className="inline-flex items-center gap-1.5 text-xs font-medium mt-1 hover:underline"
                  style={{ color: "#FFC3BC" }}
                >
                  <Mail size={13} />
                  memberships@thejltgroup.co.uk
                </a>
              </div>
            </div>
          </CardContent>
        </Card>

        <p className="text-center text-white/30 text-xs mt-4">
          © {new Date().getFullYear()} JLT Group. All rights reserved.
        </p>
      </div>

      {/* Forgot Password Dialog */}
      <Dialog
        open={forgotOpen}
        onOpenChange={open => {
          if (!open) handleForgotClose();
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reset your password</DialogTitle>
            <DialogDescription>
              Enter your email address and we'll send you a link to reset your
              password.
            </DialogDescription>
          </DialogHeader>
          {forgotSent ? (
            <div className="flex flex-col items-center gap-4 py-4 text-center">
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
                className="w-full"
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
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="flex-1"
                  onClick={handleForgotClose}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  className="flex-1"
                  style={{ background: "#70FFE8", color: "#414141" }}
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
