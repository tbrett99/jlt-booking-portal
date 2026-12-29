import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type TrainingUnlock = {
  unlocked: boolean;
  unlockedAt: Date | string | null;
};
type Props = {
  enrollmentId: number;
  status: string;
  trainingUnlock: TrainingUnlock;
};
const UNCERTAIN =
  "Unlock could not be confirmed. Refresh this learner review before retrying";
const terminal = (status: string) => ["completed", "waived"].includes(status);
const active = (status: string) => ["assigned", "in_progress"].includes(status);

function readUnlock(value: unknown): TrainingUnlock | null {
  if (
    !value ||
    typeof value !== "object" ||
    !("unlocked" in value) ||
    typeof value.unlocked !== "boolean" ||
    !("unlockedAt" in value) ||
    !(
      value.unlockedAt === null ||
      value.unlockedAt instanceof Date ||
      typeof value.unlockedAt === "string"
    )
  )
    return null;
  return { unlocked: value.unlocked, unlockedAt: value.unlockedAt };
}

/** Frontend denial supplements the server's fresh full-human-admin check. */
export function AcademyTrainingUnlock(props: Props) {
  const { user, loading, error } = useAuth();
  const { locked } = usePortalSessionLock();
  const impersonating =
    typeof document !== "undefined" &&
    document.cookie
      .split(";")
      .some(cookie => /^is_impersonating=(1|true)$/.test(cookie.trim()));
  const allowed =
    !!user &&
    !loading &&
    !error &&
    !locked &&
    !impersonating &&
    ["admin", "super_admin"].includes(user.role) &&
    Number.isSafeInteger(user.id) &&
    user.id > 0 &&
    user.isActive === true &&
    !user.readOnly &&
    !user.mustChangePassword &&
    !["cancelled", "paused", "suspended"].includes(user.portalStatus ?? "") &&
    !("supportImpersonation" in user && user.supportImpersonation) &&
    !("impersonatedBy" in user && user.impersonatedBy != null) &&
    !("businessStaffOnly" in user && user.businessStaffOnly) &&
    !("isBot" in user && user.isBot);
  const owner = allowed
    ? `${user.id}:${user.role}:${props.enrollmentId}:${props.status}`
    : "";
  // Update during render: even a callback arriving before effect cleanup is stale.
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  if (
    !allowed ||
    !Number.isSafeInteger(props.enrollmentId) ||
    props.enrollmentId < 1 ||
    (!active(props.status) && !terminal(props.status))
  )
    return null;
  return (
    <OwnedTrainingUnlock
      key={owner}
      {...props}
      isCurrent={() => currentOwner.current === owner}
    />
  );
}

function OwnedTrainingUnlock({
  enrollmentId,
  status,
  trainingUnlock,
  isCurrent,
}: Props & { isCurrent: () => boolean }) {
  const utils = trpc.useUtils();
  const mutation = trpc.academy.admin.unlockTraining.useMutation({
    retry: false,
    gcTime: 0,
  });
  const initial = readUnlock(trainingUnlock);
  const [confirmed, setConfirmed] = useState(initial);
  const [reviewStatus, setReviewStatus] = useState(status);
  const [expanded, setExpanded] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(!initial);
  const [message, setMessage] = useState<string | null>(
    initial
      ? null
      : "Training unlock state is unavailable. Refresh this learner review."
  );
  const alive = useRef(true);
  const inFlight = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const owned = () => alive.current && isCurrent();
  // An ordinary parent query refresh can confirm an unlock, but cannot clear an
  // uncertain save's retry barrier; only the explicit fresh read below does that.
  useEffect(() => {
    const next = readUnlock(trainingUnlock);
    if (!inFlight.current && !needsRefresh && next?.unlocked)
      setConfirmed(next);
  }, [trainingUnlock.unlocked, trainingUnlock.unlockedAt]);

  const refreshRead = async (expectUnlocked = false) => {
    const review = await utils.academy.admin.learnerReview.fetch(
      { enrollmentId },
      { staleTime: 0, retry: false }
    );
    if (!owned()) return;
    const unlock = readUnlock(review.trainingUnlock);
    if (
      review.enrollment.id !== enrollmentId ||
      !unlock ||
      (!active(review.enrollment.status) &&
        !terminal(review.enrollment.status)) ||
      (expectUnlocked && !unlock.unlocked)
    ) {
      throw new Error("Unconfirmed learner review");
    }
    setConfirmed(unlock);
    setReviewStatus(review.enrollment.status);
    setNeedsRefresh(false);
    setMessage(null);
    if (unlock.unlocked || terminal(review.enrollment.status)) {
      setReason("");
      setExpanded(false);
    }
  };
  const refresh = async () => {
    if (!owned() || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await refreshRead();
    } catch {
      if (owned()) {
        setNeedsRefresh(true);
        setMessage(UNCERTAIN);
      }
    } finally {
      if (owned()) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  };
  const unlock = async () => {
    const auditReason = reason.trim();
    if (
      !owned() ||
      inFlight.current ||
      needsRefresh ||
      confirmed?.unlocked ||
      !active(reviewStatus) ||
      auditReason.length < 3 ||
      auditReason.length > 2000
    )
      return;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const result = await mutation.mutateAsync({
        enrollmentId,
        reason: auditReason,
      });
      if (!owned()) return;
      if (
        result.enrollmentId !== enrollmentId ||
        result.unlocked !== true ||
        !readUnlock(result)
      ) {
        throw new Error("Unconfirmed unlock result");
      }
      // Schedule cache refresh only for the current actor and exact enrolment.
      void utils.academy.admin.learnerReview
        .invalidate({ enrollmentId })
        .catch(() => undefined);
      void utils.academy.agent.home.invalidate().catch(() => undefined);
      void utils.academy.agent.course
        .invalidate({ enrollmentId })
        .catch(() => undefined);
      await refreshRead(true);
    } catch {
      if (owned()) {
        setNeedsRefresh(true);
        setMessage(UNCERTAIN);
      }
    } finally {
      if (owned()) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <div className="mt-3 min-w-0 rounded-xl border border-primary/20 bg-primary/5 p-3 text-sm">
      {terminal(reviewStatus) ? (
        <p className="font-semibold">Training already complete · read-only</p>
      ) : confirmed?.unlocked && !needsRefresh ? (
        <p role="status" className="font-semibold text-primary">
          Training unlocked
        </p>
      ) : (
        <>
          {!expanded && !needsRefresh && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setExpanded(true)}
            >
              Unlock training
            </Button>
          )}
          <p className="mt-1 text-xs text-muted-foreground">
            Unlock all weeks without changing lesson completion
          </p>
          {expanded && (
            <>
              <label
                className="mt-2 block font-medium"
                htmlFor={`academy-training-unlock-${enrollmentId}`}
              >
                Reason for unlocking training
              </label>
              <Textarea
                id={`academy-training-unlock-${enrollmentId}`}
                value={reason}
                onChange={event => setReason(event.target.value)}
                maxLength={2000}
                disabled={busy || needsRefresh}
                className="mt-1 min-h-16"
                aria-describedby={`academy-training-unlock-help-${enrollmentId}`}
              />
              <p
                id={`academy-training-unlock-help-${enrollmentId}`}
                className="mt-1 text-xs text-muted-foreground"
              >
                Enter 3–2,000 characters. Confirming keeps the learner’s
                progress, grades and prerequisites unchanged.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={
                    busy ||
                    needsRefresh ||
                    reason.trim().length < 3 ||
                    reason.trim().length > 2000
                  }
                  onClick={() => void unlock()}
                >
                  Unlock training
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy || needsRefresh}
                  onClick={() => {
                    setExpanded(false);
                    setReason("");
                  }}
                >
                  Cancel
                </Button>
              </div>
            </>
          )}
          {busy && (
            <p role="status" className="mt-2 text-xs text-muted-foreground">
              {needsRefresh
                ? "Refreshing learner review…"
                : "Confirming training unlock…"}
            </p>
          )}
          {message && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {message}
            </p>
          )}
          {needsRefresh && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              disabled={busy}
              onClick={() => void refresh()}
            >
              Refresh learner review
            </Button>
          )}
        </>
      )}
    </div>
  );
}
