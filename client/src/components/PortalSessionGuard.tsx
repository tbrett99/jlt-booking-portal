import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { trpc } from "@/lib/trpc";
import {
  PortalSessionContext,
  registerPortalSessionUnauthorizedBoundary,
  type PortalSessionUser,
} from "@/contexts/PortalSessionContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import MfaLoginChallenge from "@/components/MfaLoginChallenge";
import { requiresMfa } from "@/lib/safeReturnPath";
import { LockKeyhole, ShieldCheck } from "lucide-react";
import { passwordSignInErrorText } from "@/lib/passwordSignInError";

/** The public DTO contains no user or session identifiers. */
export interface PortalSessionStatus {
  controlsEnabled: boolean;
  authenticated: boolean;
  serverNow: Date;
  expiresAt: Date | null;
  idleExpiresAt: Date | null;
  idleMinutes: number | null;
}
export const SESSION_WARNING_MS = 2 * 60 * 1000;
export const SESSION_ACTIVITY_THROTTLE_MS = 60 * 1000;
export const SESSION_STATUS_POLL_MS = 30 * 1000;

export function nearestSessionDeadline(status: PortalSessionStatus) {
  const deadlines = [status.expiresAt, status.idleExpiresAt]
    .filter((date): date is Date => date !== null)
    .map(date => new Date(date).getTime());
  return deadlines.length ? Math.min(...deadlines) : null;
}

/** Deliberately excludes synthetic events, hidden tabs and all background requests. */
export function isTrustedVisibleActivity(event: Event, visibility: string) {
  return (
    event.isTrusted &&
    visibility === "visible" &&
    ["pointerdown", "keydown", "touchstart"].includes(event.type)
  );
}

interface SessionState {
  owner: PortalSessionUser | null;
  status: PortalSessionStatus | null;
  offset: number;
  locked: boolean;
  discarded: boolean;
  epoch: number;
  statusSequence: number;
  lastActivity: number;
  activityPending: boolean;
}

/** Mount once inside the tRPC / QueryClient providers, directly around the Router. */
export default function PortalSessionGuard({
  children,
}: {
  children: ReactNode;
}) {
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const me = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const state = useRef<SessionState>({
    owner: null,
    status: null,
    offset: 0,
    locked: false,
    discarded: false,
    epoch: 0,
    statusSequence: 0,
    lastActivity: -Infinity,
    activityPending: false,
  });
  const alive = useRef(false);
  const actions = useRef({ read: async () => {}, activity: async () => {} });
  const [, redraw] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [password, setPassword] = useState("");
  const [mfa, setMfa] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const operationPending = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const session = state.current;
  // Capture only a real auth.me identity, not login response data or browser storage.
  // Keeping this synchronous prevents Router from losing its owner in the auth-loss render.
  if (!session.owner && me.data && !session.discarded) session.owner = me.data;
  const bot =
    (session.owner as (PortalSessionUser & { readOnly?: boolean }) | null)
      ?.readOnly === true;
  const accountChanged = Boolean(
    session.owner && me.data && me.data.id !== session.owner.id
  );
  const authLost = Boolean(
    session.owner &&
      session.status?.controlsEnabled &&
      !me.isLoading &&
      (!me.data || me.error)
  );
  const deadline = session.status
    ? nearestSessionDeadline(session.status)
    : null;
  const expired = Boolean(
    session.status?.controlsEnabled &&
      deadline !== null &&
      now + session.offset >= deadline
  );
  const locked =
    !bot &&
    !session.discarded &&
    Boolean(session.owner) &&
    (session.locked || authLost || expired || accountChanged);
  const warning =
    !locked &&
    !bot &&
    session.status?.controlsEnabled &&
    deadline !== null &&
    deadline - (now + session.offset) <= SESSION_WARNING_MS;
  const ownerId = session.owner?.id;
  const update = () => {
    if (alive.current) redraw(value => value + 1);
  };
  const owns = (epoch: number) =>
    alive.current && !state.current.discarded && state.current.epoch === epoch;

  function lock(
    text = "Your session has ended. Sign in to the same account to continue."
  ) {
    if (!state.current.owner || bot || state.current.discarded) return;
    if (!state.current.locked) {
      state.current.locked = true;
      state.current.epoch += 1;
      state.current.activityPending = false;
      setPassword("");
    }
    setMessage(text);
    update();
  }

  function discardAndReload() {
    if (state.current.discarded) return;
    state.current.discarded = true;
    state.current.locked = true;
    state.current.epoch += 1;
    setPassword("");
    setMfa(false);
    // Hide old account DOM before clearing the cache or initiating navigation.
    update();
    void queryClient.cancelQueries();
    queryClient.clear();
    window.location.reload();
  }

  function applyStatus(status: PortalSessionStatus, receivedAt: number) {
    state.current.status = status;
    // Server wall time is the authority; the browser clock only schedules UI updates.
    state.current.offset = new Date(status.serverNow).getTime() - receivedAt;
    setNow(receivedAt);
    const nextDeadline = nearestSessionDeadline(status);
    if (
      status.controlsEnabled &&
      (!status.authenticated ||
        nextDeadline === null ||
        receivedAt + state.current.offset >= nextDeadline)
    )
      lock();
    update();
  }

  async function readStatus() {
    if (
      !state.current.owner ||
      bot ||
      state.current.discarded ||
      state.current.activityPending ||
      operationPending.current
    )
      return;
    const epoch = state.current.epoch;
    const sequence = ++state.current.statusSequence;
    try {
      const status = await utils.client.portalSession.status.query();
      if (!owns(epoch) || sequence !== state.current.statusSequence) return;
      setStatusUnavailable(false);
      applyStatus(status, Date.now());
      // Polling may confirm expiry, but must NEVER unlock or silently log back in.
    } catch {
      if (owns(epoch) && sequence === state.current.statusSequence) {
        if (state.current.status?.controlsEnabled)
          lock(
            "We could not confirm your session. Your page is locked until its status can be checked."
          );
        else setStatusUnavailable(true);
      }
    }
  }

  async function activity() {
    const current = state.current;
    if (
      !current.owner ||
      bot ||
      current.discarded ||
      current.locked ||
      locked ||
      !current.status?.controlsEnabled ||
      document.visibilityState !== "visible" ||
      current.activityPending ||
      operationPending.current
    )
      return;
    const at = Date.now();
    const limit = nearestSessionDeadline(current.status);
    if (limit === null || at + current.offset >= limit) {
      lock();
      return;
    }
    if (at - current.lastActivity < SESSION_ACTIVITY_THROTTLE_MS) return;
    current.lastActivity = at;
    current.activityPending = true;
    const epoch = current.epoch;
    // Invalidate any older read; a stale status must not overwrite this renewal.
    const sequence = ++current.statusSequence;
    try {
      const status = await utils.client.portalSession.activity.mutate();
      if (owns(epoch) && sequence === state.current.statusSequence)
        applyStatus(status, Date.now());
    } catch {
      if (owns(epoch))
        lock(
          "We could not confirm activity. Check your session before continuing."
        );
    } finally {
      if (owns(epoch)) current.activityPending = false;
    }
  }
  actions.current = { read: readStatus, activity };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      state.current.epoch += 1;
      state.current.activityPending = false;
      operationPending.current = false;
    };
  }, []);

  useLayoutEffect(
    () =>
      registerPortalSessionUnauthorizedBoundary(() => {
        const current = state.current;
        if (
          !current.owner ||
          bot ||
          current.discarded ||
          (!current.status?.controlsEnabled && !current.locked)
        )
          return false;
        lock(
          "Your session could not authorize this request. Sign in to the same account to continue."
        );
        return true;
      }),
    [ownerId, bot]
  );

  useLayoutEffect(() => {
    if (accountChanged) {
      discardAndReload();
      return;
    }
    if (authLost || expired) lock();
  }, [accountChanged, authLost, expired]);

  useEffect(() => {
    if (!ownerId || bot || session.discarded) return;
    void actions.current.read();
    const poll = window.setInterval(() => {
      void actions.current.read();
    }, SESSION_STATUS_POLL_MS);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    const onVisible = () => {
      setNow(Date.now());
      if (document.visibilityState === "visible") void actions.current.read();
    };
    const onActivity = (event: Event) => {
      if (isTrustedVisibleActivity(event, document.visibilityState))
        void actions.current.activity();
    };
    document.addEventListener("visibilitychange", onVisible);
    for (const type of ["pointerdown", "keydown", "touchstart"])
      document.addEventListener(type, onActivity, {
        capture: true,
        passive: true,
      });
    return () => {
      window.clearInterval(poll);
      window.clearInterval(clock);
      document.removeEventListener("visibilitychange", onVisible);
      for (const type of ["pointerdown", "keydown", "touchstart"])
        document.removeEventListener(type, onActivity, true);
    };
  }, [ownerId, bot, session.discarded]);

  useLayoutEffect(() => {
    if (!locked) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.current?.focus();
    const containFocus = (event: FocusEvent) => {
      if (
        event.target instanceof Node &&
        !dialog.current?.contains(event.target)
      )
        dialog.current?.focus();
    };
    document.addEventListener("focusin", containFocus);
    return () => {
      document.body.style.overflow = oldOverflow;
      document.removeEventListener("focusin", containFocus);
      if (previousFocus.current?.isConnected) previousFocus.current.focus();
    };
  }, [locked]);

  async function verifyAndUnlock(epoch: number) {
    // Direct reads bypass potentially stale auth.me cache and never use login response identity.
    const fresh = await utils.client.auth.me.query();
    if (!owns(epoch)) return;
    if (fresh && fresh.id !== state.current.owner?.id) {
      discardAndReload();
      return;
    }
    const status = await utils.client.portalSession.status.query();
    if (!owns(epoch)) return;
    if (!fresh || !status.authenticated) {
      setMessage(
        "Sign in to the same account to continue. Your session is not yet confirmed."
      );
      return;
    }
    const at = Date.now();
    const limit = nearestSessionDeadline(status);
    if (
      status.controlsEnabled &&
      (limit === null || new Date(status.serverNow).getTime() >= limit)
    ) {
      setMessage("This session has ended. Please sign in again.");
      return;
    }
    // Cancel old auth polling first; it must not overwrite the verified new identity.
    await utils.auth.me.cancel();
    if (!owns(epoch)) return;
    utils.auth.me.setData(undefined, fresh);
    state.current.owner = fresh;
    state.current.status = status;
    state.current.offset = new Date(status.serverNow).getTime() - at;
    state.current.statusSequence += 1;
    state.current.locked = false;
    state.current.epoch += 1;
    state.current.lastActivity = -Infinity;
    setPassword("");
    setMfa(false);
    setMessage("");
    setNow(at);
    update();
    // Preserve the mounted page/drafts, but revalidate protected data with the server.
    void queryClient.invalidateQueries({
      predicate: query =>
        JSON.stringify(query.queryKey) !==
        JSON.stringify([["auth", "me"], { type: "query" }]),
    });
  }

  async function confirmSession() {
    if (operationPending.current || state.current.discarded) return;
    operationPending.current = true;
    setBusy(true);
    setPassword("");
    const epoch = ++state.current.epoch;
    try {
      await verifyAndUnlock(epoch);
    } catch {
      if (owns(epoch))
        setMessage(
          "We could not confirm your session. You are still locked. Please retry."
        );
    } finally {
      if (alive.current) {
        operationPending.current = false;
        setBusy(false);
      }
    }
  }

  async function reauthenticate(event: React.FormEvent) {
    event.preventDefault();
    if (
      operationPending.current ||
      !password ||
      !session.owner?.email ||
      session.discarded
    )
      return;
    operationPending.current = true;
    const epoch = ++session.epoch;
    const secret = password;
    setPassword("");
    setBusy(true);
    setMessage("");
    let primaryCompleted = false;
    try {
      // Credentials never enter MutationCache, storage, query keys, or error messages.
      const result = await utils.client.auth.loginWithPassword.mutate({
        email: session.owner.email,
        password: secret,
      });
      if (!owns(epoch)) return;
      if (requiresMfa(result)) {
        setMfa(true);
        return;
      }
      if (!result.success) {
        setMessage("Sign-in was not completed. Please try again.");
        return;
      }
      primaryCompleted = true;
      await verifyAndUnlock(epoch);
    } catch (error) {
      if (owns(epoch))
        setMessage(
          primaryCompleted
            ? "Sign-in could not be confirmed. Retry checking your session or sign in again. Support code: SESSION_CONFIRMATION"
            : passwordSignInErrorText(error)
        );
    } finally {
      if (alive.current) {
        operationPending.current = false;
        setBusy(false);
      }
    }
  }

  async function signOut() {
    if (operationPending.current || session.discarded) return;
    operationPending.current = true;
    const epoch = ++session.epoch;
    setPassword("");
    setBusy(true);
    try {
      await utils.client.auth.logout.mutate();
      if (owns(epoch)) discardAndReload();
    } catch {
      if (owns(epoch))
        setMessage(
          "Sign-out could not be confirmed. Your page remains locked. Please retry."
        );
    } finally {
      if (alive.current) {
        operationPending.current = false;
        setBusy(false);
      }
    }
  }

  function trapTab(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      return;
    }
    if (event.key !== "Tab") return;
    const nodes = Array.from(
      dialog.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]'
      ) ?? []
    );
    if (!nodes.length) {
      event.preventDefault();
      dialog.current?.focus();
      return;
    }
    const first = nodes[0],
      last = nodes[nodes.length - 1];
    if (
      event.shiftKey &&
      (document.activeElement === first ||
        document.activeElement === dialog.current)
    ) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (document.activeElement === last ||
        document.activeElement === dialog.current)
    ) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <PortalSessionContext.Provider
      value={{ locked, retainedUser: locked ? session.owner : null }}
    >
      <div
        ref={content}
        data-portal-session-content=""
        inert={locked || session.discarded || accountChanged}
        aria-hidden={
          locked || session.discarded || accountChanged ? true : undefined
        }
        style={
          locked || session.discarded || accountChanged
            ? { visibility: "hidden", pointerEvents: "none" }
            : undefined
        }
      >
        {!session.discarded && !accountChanged ? children : null}
      </div>
      {statusUnavailable && !locked && !bot && !session.discarded && (
        <aside
          role="status"
          aria-label="Session status unavailable"
          className="fixed bottom-4 left-4 right-4 z-[90] mx-auto flex max-w-xl flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-3 shadow-lg"
        >
          <p className="text-sm text-muted-foreground">
            Session status could not be checked. Server access checks still
            apply.
          </p>
          <Button size="sm" variant="outline" onClick={() => void readStatus()}>
            Retry status
          </Button>
        </aside>
      )}
      {warning && (
        <aside
          role="status"
          aria-label="Session ending soon"
          className="fixed bottom-4 left-4 right-4 z-[90] mx-auto flex max-w-xl flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-4 shadow-lg"
        >
          <div className="flex-1 text-sm">
            <strong>Your session ends soon.</strong>
            <p className="text-muted-foreground">
              Keep working extends inactivity only. The 12-hour limit still
              applies.
            </p>
          </div>
          <Button size="sm" onClick={() => void activity()}>
            Keep working
          </Button>
        </aside>
      )}
      {locked && !session.discarded && !accountChanged && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-background p-4 sm:p-6">
          <DialogPrimitive.Root open modal>
            <DialogPrimitive.Content
              ref={dialog}
              tabIndex={-1}
              onKeyDown={trapTab}
              onEscapeKeyDown={event => event.preventDefault()}
              onInteractOutside={event => event.preventDefault()}
              onOpenAutoFocus={event => {
                event.preventDefault();
                dialog.current?.focus();
              }}
              onCloseAutoFocus={event => event.preventDefault()}
              className="pointer-events-auto my-auto w-full max-w-md rounded-2xl border bg-card p-5 text-card-foreground shadow-lg outline-none sm:p-6"
            >
              <div className="mb-4 flex items-center gap-3">
                <span className="rounded-xl bg-primary/10 p-2 text-primary">
                  <LockKeyhole size={22} aria-hidden="true" />
                </span>
                <DialogPrimitive.Title className="text-xl font-semibold">
                  Session locked
                </DialogPrimitive.Title>
              </div>
              <DialogPrimitive.Description className="mb-4 text-sm text-muted-foreground">
                Your page stays open behind this lock. Sign in as{" "}
                {session.owner?.email || "the same account"} to continue. Drafts
                are not saved by this lock. Reloading, navigating or signing out
                may discard them.
              </DialogPrimitive.Description>
              {mfa ? (
                <MfaLoginChallenge
                  onSuccess={confirmSession}
                  onCancel={() => {
                    setMfa(false);
                    setPassword("");
                  }}
                />
              ) : (
                <form onSubmit={reauthenticate} className="space-y-3">
                  <Label htmlFor="portal-session-password">Password</Label>
                  <Input
                    id="portal-session-password"
                    type="password"
                    value={password}
                    autoComplete="current-password"
                    disabled={busy || !session.owner?.email}
                    required
                    onChange={event => setPassword(event.target.value)}
                  />
                  <Button
                    type="submit"
                    className="w-full"
                    disabled={busy || !password || !session.owner?.email}
                  >
                    <ShieldCheck size={16} aria-hidden="true" />
                    {busy ? "Checking…" : "Sign in & continue"}
                  </Button>
                </form>
              )}
              {message && (
                <p role="alert" className="mt-3 text-sm text-muted-foreground">
                  {message}
                </p>
              )}
              <div className="mt-4 flex flex-wrap gap-2 border-t pt-4">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void confirmSession()}
                >
                  Retry session check
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void signOut()}
                >
                  Sign out & discard drafts
                </Button>
              </div>
            </DialogPrimitive.Content>
          </DialogPrimitive.Root>
        </div>
      )}
      {(session.discarded || accountChanged) && (
        <div
          role="status"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-background p-6"
        >
          Reloading for a different session…
        </div>
      )}
    </PortalSessionContext.Provider>
  );
}
