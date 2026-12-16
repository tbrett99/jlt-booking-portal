import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { toast } from "sonner";
import { useLocation } from "wouter";
import { Eye, EyeOff, Loader2, CheckCircle2, AlertCircle } from "lucide-react";

export default function ResetPasswordPage() {
  const [, navigate] = useLocation();
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token") ?? "";

  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [done, setDone] = useState(false);

  const resetMutation = trpc.auth.resetPassword.useMutation({
    onSuccess: () => {
      setDone(true);
    },
    onError: (err) => {
      toast.error(err.message || "Failed to reset password. The link may have expired.");
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      toast.error("Password must be at least 8 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match");
      return;
    }
    if (!token) {
      toast.error("Invalid reset link");
      return;
    }
    resetMutation.mutate({ token, newPassword });
  };

  return (
    <div
      className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center p-4 relative isolate py-6"
      style={{ background: "#F4F7F9" }}
    >
      <div className="w-full max-w-5xl relative grid items-start gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]" data-account-entry>
        <div className="portal-page-header flex-col items-start rounded-2xl bg-[#D9EFEC] p-6 sm:p-8 lg:sticky lg:top-8">
          <div
            className="inline-flex items-center justify-center w-16 h-16 rounded-2xl mb-4 font-bold text-xl"
            style={{ background: "#D9EFEC", color: "#24343D" }}
          >
            JLT
          </div>
          <h1 className="text-2xl font-bold text-[#24343D]">JLT Group</h1>
          <p className="text-[#52636D] text-sm mt-1">Booking Portal</p>
          <p className="mt-6 border-t border-[#B6DDD8] pt-4 text-sm leading-relaxed text-[#52636D]">Choose a new password using your reset link. If the link is invalid, return to sign-in and request another.</p>
        </div>

        <section className="min-w-0 space-y-4" aria-label="Password reset">
        <Card className="portal-panel border shadow-sm">
          <CardHeader className="pb-4">
            <h2 className="text-lg font-semibold text-center">Set a new password</h2>
          </CardHeader>
          <CardContent>
            {!token ? (
              <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex gap-3 py-4 text-center">
                <AlertCircle size={40} className="text-destructive" />
                <p className="text-sm text-muted-foreground">
                  This reset link is invalid or has expired. Please request a new one.
                </p>
                <Button variant="outline" className="w-full max-w-full whitespace-normal" onClick={() => navigate("/login")}>
                  Back to login
                </Button>
              </div>
            ) : done ? (
              <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex gap-4 py-4 text-center">
                <CheckCircle2 size={48} className="text-green-500" />
                <div>
                  <p className="font-semibold">Password updated!</p>
                  <p className="text-sm text-muted-foreground mt-1">
                    Your password has been changed successfully. You can now sign in with your new password.
                  </p>
                </div>
                <Button
                  className="w-full font-semibold max-w-full whitespace-normal"
                  style={{ background: "#25736F", color: "#FFFFFF" }}
                  onClick={() => navigate("/login")}
                >
                  Sign in
                </Button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="new-password">New password</Label>
                  <div className="relative">
                    <Input
                      id="new-password"
                      type={showPassword ? "text" : "password"}
                      placeholder="At least 8 characters"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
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
                  <Label htmlFor="confirm-password">Confirm new password</Label>
                  <Input
                    id="confirm-password"
                    type={showPassword ? "text" : "password"}
                    placeholder="Repeat your new password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    required
                  />
                </div>
                <Button
                  type="submit"
                  className="w-full font-semibold max-w-full whitespace-normal"
                  style={{ background: "#25736F", color: "#FFFFFF" }}
                  disabled={resetMutation.isPending}
                >
                  {resetMutation.isPending ? (
                    <>
                      <Loader2 size={16} className="animate-spin mr-2" />
                      Updating...
                    </>
                  ) : (
                    "Set new password"
                  )}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>

        <p className="text-center text-[#52636D] text-xs mt-6">
          © {new Date().getFullYear()} JLT Group. All rights reserved.
        </p>
        </section>
      </div>
    </div>
  );
}
