import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { z } from "zod";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";

const ROUTE = "/crm/agents/security-rollout";
const LIMIT = 25;
const resultSchema = z
  .object({
    agents: z
      .array(
        z
          .object({
            id: z.number().int().positive().safe(),
            name: z.string().nullable(),
            email: z.string().nullable(),
            authenticatorEnabled: z.boolean(),
            recoveryPending: z.boolean(),
            passkeyCount: z.number().int().nonnegative().safe(),
          })
          .strict()
      )
      .max(LIMIT),
    nextCursor: z.number().int().positive().safe().nullable(),
  })
  .strict();
type Status = z.infer<typeof resultSchema>;
const impersonating = () =>
  document.cookie
    .split(";")
    .some(cookie => cookie.trim().startsWith("is_impersonating="));
const browserRoute = () => window.location.pathname + window.location.search;

/** UI gating only; the server verifies the owning persisted session and current MFA proof. */
export default function AgentSecurityRollout() {
  const { user, loading, error } = useAuth();
  const session = usePortalSessionLock();
  const [location] = useLocation();
  const search = useSearch();
  const supportSession = !!(
    user &&
    "supportImpersonation" in user &&
    user.supportImpersonation
  );
  const syntheticActor = !!(user && "isCron" in user && user.isCron);
  const owner = JSON.stringify([
    user?.id,
    user?.openId,
    user?.email,
    user?.role,
    user?.isActive,
    user?.portalStatus,
    user?.mustChangePassword,
    user?.readOnly,
    supportSession,
    syntheticActor,
    loading,
    !!error,
    session.locked,
    location,
    search,
  ]);
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  const eligible =
    !loading &&
    !error &&
    !session.locked &&
    !impersonating() &&
    user &&
    Number.isSafeInteger(user.id) &&
    user.id > 0 &&
    !supportSession &&
    !syntheticActor &&
    user.isActive === true &&
    user.portalStatus === "active" &&
    user.mustChangePassword === false &&
    user.readOnly !== true &&
    ["admin", "super_admin"].includes(user.role) &&
    location === ROUTE &&
    window.location.pathname === ROUTE;
  return (
    <main className="portal-page mx-auto w-full max-w-6xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-[#D9EFEC] bg-[#E6F4F1] p-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.15em] text-[#25736F]">
            Agent CRM
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            Agent security rollout
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-700">
            Authenticator setup for active agents, with optional passkeys.
            Read-only progress; open an agent’s Security section for individual
            support.
          </p>
        </div>
        <Link
          href="/crm/agents"
          className="rounded-lg border border-[#B8DAD4] bg-white px-3 py-2 text-sm font-medium text-[#25736F] focus-visible:outline focus-visible:outline-2"
        >
          Back to agents
        </Link>
      </header>
      {loading ? (
        <p role="status">Checking security access…</p>
      ) : !eligible ? (
        <p
          role="status"
          className="rounded-xl border border-[#D9EFEC] bg-white p-4 text-sm"
        >
          Sign in to your own active, unlocked administrator account to view
          progress. Read-only and impersonated sessions are not permitted.
        </p>
      ) : (
        <OwnedProgress
          key={owner}
          isOwner={() => currentOwner.current === owner}
        />
      )}
    </main>
  );
}

function OwnedProgress({ isOwner }: { isOwner: () => boolean }) {
  const utils = trpc.useUtils();
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [invalid, setInvalid] = useState(false);
  // Only cursor history survives page changes, never old rows or RPC cache entries.
  const [cursors, setCursors] = useState<Array<number | undefined>>([
    undefined,
  ]);
  const [page, setPage] = useState(0);
  const alive = useRef(false);
  const reading = useRef(false);
  const generation = useRef(0);
  const route = useRef(browserRoute());
  const allowed = () =>
    alive.current &&
    isOwner() &&
    !impersonating() &&
    route.current === browserRoute();
  const wipeInvalid = () => {
    if (!allowed() && alive.current) {
      generation.current += 1;
      reading.current = false;
      setStatus(null);
      setInvalid(true);
      setBusy(false);
    }
  };
  async function read(
    afterId: number | undefined,
    targetPage: number,
    history: Array<number | undefined>
  ) {
    if (reading.current || !allowed()) {
      wipeInvalid();
      return;
    }
    reading.current = true;
    const id = ++generation.current;
    const current = () => allowed() && generation.current === id;
    setStatus(null);
    setError(false);
    setBusy(true);
    setPage(targetPage);
    setCursors(history);
    try {
      // Direct RPC: no react-query rows, polling, background refetch or automatic retries.
      const next = resultSchema.parse(
        await utils.client.mfaSupport.rolloutStatus.query({
          afterId,
          limit: LIMIT,
        })
      );
      if (
        next.agents.some(
          (agent, index) =>
            agent.id <= (index ? next.agents[index - 1].id : (afterId ?? 0)) ||
            (agent.recoveryPending && !agent.authenticatorEnabled)
        ) ||
        (next.nextCursor !== null &&
          (next.nextCursor <= (afterId ?? 0) ||
            next.agents.some(agent => agent.id > next.nextCursor!)))
      )
        throw new Error("Unverified security page");
      if (current()) setStatus(next);
      else wipeInvalid();
    } catch {
      if (current()) setError(true);
      else wipeInvalid();
    } finally {
      if (current()) {
        reading.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    alive.current = true;
    void read(undefined, 0, [undefined]);
    window.addEventListener("popstate", wipeInvalid);
    window.addEventListener("hashchange", wipeInvalid);
    window.addEventListener("focus", wipeInvalid);
    document.addEventListener("visibilitychange", wipeInvalid);
    return () => {
      alive.current = false;
      generation.current += 1;
      reading.current = false;
      window.removeEventListener("popstate", wipeInvalid);
      window.removeEventListener("hashchange", wipeInvalid);
      window.removeEventListener("focus", wipeInvalid);
      document.removeEventListener("visibilitychange", wipeInvalid);
    };
    // Keyed actor/role/route/session-lock mount owns this single private read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (invalid)
    return (
      <p role="status">
        Security access changed. Reopen this page from your own unlocked
        administrator account.
      </p>
    );
  return (
    <section
      aria-label="Agent security progress"
      className="space-y-4 rounded-2xl border border-[#D9EFEC] bg-white p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Page {page + 1} · up to {LIMIT} active password-login agents per page.
          No whole-team totals or automatic updates.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void read(cursors[page], page, cursors)}
        >
          Refresh
        </Button>
      </div>
      <p className="text-sm text-slate-600">
        Inactive, merged, onboarding, password-change-required and read-only
        accounts are excluded. Recovery pending takes priority over enabled
        status. A saved passkey does not complete authenticator recovery.
      </p>
      {busy && <p role="status">Loading agent security progress…</p>}
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"
        >
          <p>
            Agent security progress could not be verified. No old results are
            shown and no request was automatically retried.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => void read(cursors[page], page, cursors)}
          >
            Retry
          </Button>
        </div>
      )}
      {status &&
        !busy &&
        !error &&
        (status.agents.length === 0 ? (
          <p role="status">No eligible active agents on this page.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">
                Authenticator and optional passkey progress for this page of
                active agents
              </caption>
              <thead className="bg-[#E6F4F1] text-slate-700">
                <tr>
                  <th scope="col" className="p-3">
                    Agent
                  </th>
                  <th scope="col" className="p-3">
                    Authenticator
                  </th>
                  <th scope="col" className="p-3">
                    Optional passkey
                  </th>
                  <th scope="col" className="p-3">
                    Support
                  </th>
                </tr>
              </thead>
              <tbody>
                {status.agents.map(agent => (
                  <tr
                    key={agent.id}
                    className="border-b border-[#E1EEEA] align-top"
                  >
                    <td className="p-3">
                      <p className="font-semibold">
                        {agent.name || "Unnamed agent"}
                      </p>
                      <p className="break-all text-slate-600">
                        {agent.email || "No email saved"}
                      </p>
                    </td>
                    <td className="p-3">
                      <span
                        className={`inline-block rounded-full px-2 py-1 text-xs font-semibold ${agent.recoveryPending ? "bg-amber-100 text-amber-900" : agent.authenticatorEnabled ? "bg-[#DDF2EC] text-[#25736F]" : "bg-slate-100 text-slate-700"}`}
                      >
                        {agent.recoveryPending
                          ? "Recovery pending"
                          : agent.authenticatorEnabled
                            ? "Enabled"
                            : "Not set up"}
                      </span>
                    </td>
                    <td className="p-3">
                      {agent.passkeyCount >= 1 ? "Set up" : "Not set up"}
                    </td>
                    <td className="p-3">
                      <Link
                        href={`/crm/agents?agent=${agent.id}&tab=security`}
                        className="font-medium text-[#25736F] underline underline-offset-2"
                      >
                        Security
                        <span className="sr-only">
                          {" "}
                          for {agent.name || agent.email || `agent ${agent.id}`}
                        </span>
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      <nav
        aria-label="Security progress pages"
        className="flex items-center justify-between gap-3"
      >
        <Button
          type="button"
          variant="outline"
          disabled={busy || page === 0}
          onClick={() => void read(cursors[page - 1], page - 1, cursors)}
        >
          Previous
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy || !status || status.nextCursor === null}
          onClick={() => {
            if (status?.nextCursor != null)
              void read(status.nextCursor, page + 1, [
                ...cursors.slice(0, page + 1),
                status.nextCursor,
              ]);
          }}
        >
          Next
        </Button>
      </nav>
    </section>
  );
}
