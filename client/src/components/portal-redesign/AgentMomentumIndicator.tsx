import { useContext, useLayoutEffect, useState } from "react";
import { QueryClientContext, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { Sparkles } from "lucide-react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { useBusinessStaffPortalAuthority } from "@/pages/business/BusinessStaffPortalLayout";
import { trpc } from "@/lib/trpc";

type MomentumActor = { id: number; role: string; isActive?: boolean; portalStatus?: string; readOnly?: boolean };
type AgentProfile = { agentStatus?: string | null };
type MomentumProfile = AgentProfile | { profile?: AgentProfile | null } | null | undefined;
export interface AgentMomentumIndicatorProps {
  user?: MomentumActor | null;
  profile?: MomentumProfile;
  readOnly?: boolean;
}

// The endpoint intentionally has no actor input. Never inherit another actor's
// personal balance from a QueryClient reused across an authentication change.
const owners = new WeakMap<QueryClient, number>();
const boundaries = new WeakMap<QueryClient, { actorId: number; token: object; ready: Promise<void> }>();
const personalKey = () => getQueryKey(trpc.momentum.mine, undefined, "query");

export function isMomentumEligible(user: MomentumActor | null | undefined, profile: MomentumProfile) {
  const ownProfile = profile && "profile" in profile ? profile.profile : profile as AgentProfile | null | undefined;
  return !!user && user.role === "agent" && user.isActive === true &&
    user.portalStatus === "active" && ownProfile?.agentStatus === "active";
}

export function AgentMomentumIndicator({ user: suppliedUser, profile, readOnly }: AgentMomentumIndicatorProps = {}) {
  const { user: authenticatedUser } = useAuth();
  const lock = usePortalSessionLock();
  const businessAuthority = useBusinessStaffPortalAuthority();
  const user = suppliedUser === undefined || suppliedUser?.id === authenticatedUser?.id
    ? authenticatedUser : null;
  const queryClient = useContext(QueryClientContext);
  const eligible = !lock.locked && businessAuthority === null && isMomentumEligible(user, profile);
  useLayoutEffect(() => {
    if (eligible || !queryClient || (!owners.has(queryClient) && !boundaries.has(queryClient))) return;
    owners.delete(queryClient);
    boundaries.delete(queryClient);
    void queryClient.cancelQueries({ queryKey: personalKey(), exact: true }).then(() => {
      if (!boundaries.has(queryClient)) void queryClient.resetQueries({ queryKey: personalKey(), exact: true });
    });
  }, [eligible, queryClient]);
  if (!eligible) return null;
  return <OwnedAgentMomentum key={user!.id} actorId={user!.id} readOnly={readOnly === true || user!.readOnly === true} />;
}

function OwnedAgentMomentum({ actorId, readOnly }: { actorId: number; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const [ready, setReady] = useState(false);
  const owned = ready && owners.get(queryClient) === actorId;

  useLayoutEffect(() => {
    let live = true;
    let boundary = boundaries.get(queryClient);
    if (owners.get(queryClient) !== actorId && boundary?.actorId !== actorId) {
      owners.delete(queryClient);
      const token = {};
      const ready = queryClient.cancelQueries({ queryKey: personalKey(), exact: true }).then(async () => {
        if (boundaries.get(queryClient)?.token !== token) return;
        await queryClient.resetQueries({ queryKey: personalKey(), exact: true });
        if (boundaries.get(queryClient)?.token === token) owners.set(queryClient, actorId);
      });
      boundary = { actorId, token, ready };
      boundaries.set(queryClient, boundary);
    }
    const finish = () => { if (live && owners.get(queryClient) === actorId) setReady(true); };
    if (owners.get(queryClient) === actorId) finish();
    else void boundary?.ready.then(finish);
    // Keep the same actor's 60-second cache across route unmounts. The next
    // different actor must cross cancellation/reset before enabling this read.
    return () => { live = false; };
  }, [actorId, queryClient]);

  const query = trpc.momentum.mine.useQuery(undefined, {
    enabled: owned,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
    trpc: { abortOnUnmount: true },
  });
  // Do not paint even a loading placeholder until this client belongs to actor.
  if (!owned) return null;
  const points = query.data?.monthPoints;
  const valid = query.isSuccess && !query.isError && typeof points === "number" && Number.isFinite(points) && points >= 0;
  const loading = query.isPending && !query.isError;
  const label = valid ? `${points} Momentum this month` : loading ? "Momentum loading…" : "Momentum unavailable";
  const className = `portal-momentum${valid ? "" : " portal-momentum-unavailable"}`;
  const content = <><Sparkles size={15} aria-hidden="true" /><span>{label}</span></>;
  const indicator = () => readOnly
    ? <span className={className} aria-live="polite" aria-busy={loading}>{content}</span>
    : <Link href="/community" className={className} aria-live="polite" aria-busy={loading}>{content}</Link>;
  return <>
    <div className="portal-momentum-desktop">{indicator()}</div>
    <div className="portal-momentum-mobile">{indicator()}</div>
  </>;
}

export default AgentMomentumIndicator;
