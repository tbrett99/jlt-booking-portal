import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { toast } from "sonner";
import { Eye, EyeOff, Loader2, CheckCircle2, ArrowLeft } from "lucide-react";
import { Link, useLocation, useSearch } from "wouter";

export default function RegisterPage() {
  const [, navigate] = useLocation();
  const search = useSearch();
  const returnTo = new URLSearchParams(search).get("returnTo");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [done, setDone] = useState(false);

  const utils = trpc.useUtils();

  const registerMutation = trpc.auth.selfRegister.useMutation({
    onSuccess: async () => {
      await utils.auth.me.invalidate();
      setDone(true);
      // If a returnTo param is present (e.g. from a team invite link), redirect there after a short delay
      setTimeout(() => { window.location.href = returnTo ?? "/onboarding"; }, 1500);
    },
    onError: (err) => {
      toast.error(err.message || "Registration failed. Please try again.");
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { toast.error("Please enter your full name"); return; }
    if (!email.trim()) { toast.error("Please enter your email address"); return; }
    if (password.length < 8) { toast.error("Password must be at least 8 characters"); return; }
    if (password !== confirmPassword) { toast.error("Passwords do not match"); return; }
    registerMutation.mutate({ name: name.trim(), email: email.trim(), password });
  };

  return (
    <div
      className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center p-4 relative isolate py-6"
      style={{ background: "#F4F7F9" }}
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
          <p className="text-[#52636D] text-sm mt-1">Create your portal account</p>
          <p className="mt-6 border-t border-[#B6DDD8] pt-4 text-sm leading-relaxed text-[#52636D]">Create your sign-in details, then continue to your onboarding profile. Your existing invitation destination will be retained.</p>
        </div>

        <section className="min-w-0 space-y-4" aria-label="Account registration">
        {done ? (
          <Card className="portal-panel border shadow-sm">
            <CardContent className="pt-8 pb-8 flex flex-col items-center gap-4 text-center">
              <CheckCircle2 size={48} className="text-green-500" />
              <div>
                <p className="font-semibold text-lg">Account created!</p>
                <p className="text-sm text-muted-foreground mt-1">{returnTo ? "Taking you back to your invite…" : "Taking you to your onboarding profile…"}</p>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Card className="portal-panel border shadow-sm">
            <CardHeader className="pb-4">
              <h2 className="text-lg font-semibold text-center">Create your account</h2>
              <p className="text-sm text-muted-foreground text-center">This is your JLT Group booking portal login</p>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-5">
                <fieldset className="space-y-4">
                  <legend className="mb-3 text-sm font-semibold">Your identity</legend>
                <div className="space-y-2">
                  <Label htmlFor="name">Full name</Label>
                  <Input
                    id="name"
                    type="text"
                    placeholder="Your full name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="name"
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="email">Email address</Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                    required
                  />
                </div>
                </fieldset>
                <fieldset className="space-y-4 border-t pt-4">
                  <legend className="text-sm font-semibold">Secure your account</legend>
                <div className="space-y-2">
                  <Label htmlFor="password">Password</Label>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      placeholder="At least 8 characters"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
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
                <div className="space-y-2">
                  <Label htmlFor="confirm-password">Confirm password</Label>
                  <div className="relative">
                    <Input
                      id="confirm-password"
                      type={showConfirm ? "text" : "password"}
                      placeholder="Repeat your password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      autoComplete="new-password"
                      required
                      className="pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirm(!showConfirm)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      {showConfirm ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                </fieldset>
                <Button
                  type="submit"
                  className="w-full font-semibold max-w-full whitespace-normal"
                  style={{ background: "#25736F", color: "#FFFFFF" }}
                  disabled={registerMutation.isPending}
                >
                  {registerMutation.isPending ? (
                    <><Loader2 size={16} className="animate-spin mr-2" />Creating account…</>
                  ) : (
                    "Create Account"
                  )}
                </Button>
              </form>

              <div className="mt-4 text-center">
                <p className="text-sm text-muted-foreground">
                  Already have an account?{" "}
                  <Link href="/" className="font-medium hover:underline" style={{ color: "#25736F" }}>
                    Sign in here
                  </Link>
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        <div className="mt-4 text-center">
          <Link href="/membership" className="inline-flex items-center gap-1 text-[#52636D] text-xs hover:text-[#52636D]">
            <ArrowLeft size={12} />
            Back to membership selection
          </Link>
        </div>

        <p className="text-center text-[#52636D] text-xs mt-4">
          © {new Date().getFullYear()} JLT Group. All rights reserved.
        </p>
        </section>
      </div>
    </div>
  );
}
