import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";

type Phase = "preparing" | "ready" | "unavailable" | "failed" | "refreshFailed";
type Preparation = {
  agentId: number;
  active: boolean;
  started: boolean;
  busy: boolean;
  available: boolean | null;
};

/** Mounted only for the current learner when the server requests preparation. */
export function AcademySocialMediaAccessPreparation({ agentId }: { agentId: number }) {
  const mutation = trpc.academy.agent.prepareSocialMediaAccess.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const transport = useRef({ mutation, utils });
  transport.current = { mutation, utils };
  const operation = useRef<Preparation | null>(null);
  const currentAgentId = useRef(agentId);
  currentAgentId.current = agentId;
  const [state, setState] = useState<{ agentId: number; phase: Phase }>({ agentId, phase: "preparing" });

  async function prepare(target: Preparation) {
    if (!target.active || operation.current !== target || target.busy) return;
    target.busy = true;
    target.started = true;
    setState({ agentId: target.agentId, phase: "preparing" });
    const current = () => target.active && operation.current === target && currentAgentId.current === target.agentId;
    try {
      // No actor ID is sent: the protected endpoint derives it from the session.
      if (target.available === null) {
        const result = await transport.current.mutation.mutateAsync();
        if (!current()) return;
        target.available = result.available === true;
      }
      if (!current()) return;
      try {
        // Query failures must reject rather than falsely report a refreshed home.
        await transport.current.utils.academy.agent.home.invalidate(undefined, undefined, { throwOnError: true });
      } catch {
        if (current()) setState({ agentId: target.agentId, phase: "refreshFailed" });
        return;
      }
      if (current()) setState({ agentId: target.agentId, phase: target.available ? "ready" : "unavailable" });
    } catch {
      if (current()) setState({ agentId: target.agentId, phase: "failed" });
    } finally {
      target.busy = false;
    }
  }

  useEffect(() => {
    let target = operation.current;
    if (!target || target.agentId !== agentId) {
      target = { agentId, active: true, started: false, busy: false, available: null };
      operation.current = target;
    }
    target.active = true;
    // Retain started/busy across StrictMode's setup-cleanup-setup replay.
    if (!target.started) void prepare(target);
    return () => { target.active = false; };
  }, [agentId]);

  const phase = state.agentId === agentId ? state.phase : "preparing";
  const retry = phase === "failed" || phase === "refreshFailed";
  return <section aria-label="Social Media Academy access preparation" className="min-w-0 rounded-2xl border border-border bg-secondary p-4">
    <p role={retry ? "alert" : "status"} className="text-sm font-medium" aria-live="polite">
      {phase === "preparing" ? "Preparing your Social Media Academy access…"
        : phase === "failed" ? "Your Social Media Academy access could not be prepared. Please retry."
          : phase === "refreshFailed" ? "Your Social Media Academy access was checked, but your learning view could not refresh. Please retry the refresh."
            : phase === "unavailable" ? "Social Media Academy is not ready for you yet. Your learning view has been refreshed."
              : "Your Social Media Academy access is ready."}
    </p>
    {(retry || phase === "preparing") && <Button type="button" variant="outline" className="mt-3" disabled={phase === "preparing"}
      onClick={() => { const target = operation.current; if (target?.agentId === agentId) void prepare(target); }}>
      {phase === "preparing" ? "Preparing Social Media access…" : "Retry Social Media access"}
    </Button>}
  </section>;
}
