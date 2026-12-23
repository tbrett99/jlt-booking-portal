import { useCallback, useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useAgreementActor } from "@/components/signed-agreements/AgreementUi";
import type { PortalSessionUser } from "@/contexts/PortalSessionContext";
import type { PublishFeesInput, TermsFeesOverview } from "./model";

function freshAdmin(
  user: PortalSessionUser | null,
  owner: PortalSessionUser | null
): boolean {
  if (!user || !owner) return false;
  return (
    user.id === owner.id &&
    user.openId === owner.openId &&
    user.role === owner.role &&
    ["admin", "super_admin"].includes(user.role) &&
    Number.isSafeInteger(user.id) &&
    user.id! > 0 &&
    user.isActive === true &&
    !user.readOnly &&
    !user.mustChangePassword &&
    !("isBot" in user && user.isBot) &&
    !("isCron" in user && user.isCron) &&
    !("supportImpersonation" in user && user.supportImpersonation) &&
    !("impersonatedBy" in user && user.impersonatedBy != null) &&
    !("businessStaffOnly" in user && user.businessStaffOnly)
  );
}
export function useTermsFees() {
  const actor = useAgreementActor();
  const owner = `${actor.key}:${actor.user?.openId ?? ""}`;
  const utils = trpc.useUtils();
  const mutation = trpc.termsFees.publishFees.useMutation({ retry: false });
  const transport = useRef({ utils, mutation });
  transport.current = { utils, mutation };
  const live = useRef({
    owner,
    allowed: actor.fullAdmin,
    revision: -1,
    epoch: 0,
  });
  if (live.current.owner !== owner) live.current.epoch++;
  live.current.owner = owner;
  live.current.allowed = actor.fullAdmin;
  const mounted = useRef(false);
  const request = useRef(0);
  const publishing = useRef(false);
  const [state, setState] = useState<{
    owner: string;
    data?: TermsFeesOverview;
    loading: boolean;
    error?: string;
    sessionVerified: boolean;
  }>({ owner, loading: true, sessionVerified: false });
  const [pending, setPending] = useState(false);
  const [publishError, setPublishError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const current = state.owner === owner && actor.fullAdmin ? state : undefined;
  live.current.revision = current?.data?.fees.revision ?? -1;

  const refresh = useCallback(async () => {
    if (!actor.fullAdmin) return null;
    const sequence = ++request.current;
    live.current.epoch++;
    const mine = owner;
    setState(previous => ({
      ...(previous.owner === mine
        ? previous
        : { owner: mine, sessionVerified: false }),
      loading: true,
      error: undefined,
    }));
    const owns = () =>
      mounted.current &&
      sequence === request.current &&
      live.current.owner === mine &&
      live.current.allowed;
    try {
      const freshUser = await transport.current.utils.client.auth.me.query();
      if (!owns()) return null;
      if (!freshAdmin(freshUser, actor.user)) {
        setState({
          owner: mine,
          loading: false,
          sessionVerified: false,
          error:
            "Your current session could not be verified as a full administrator. No fee changes are available.",
        });
        return null;
      }
      const data =
        await transport.current.utils.client.termsFees.getOverview.query();
      if (!owns()) return null;
      setState({ owner: mine, data, loading: false, sessionVerified: true });
      return data;
    } catch {
      if (owns())
        setState(previous => ({
          ...previous,
          owner: mine,
          loading: false,
          error:
            "The current documents and fees could not be loaded. This does not mean there are no active documents. Refresh to check before publishing.",
        }));
      return null;
    }
  }, [owner, actor.fullAdmin, actor.user]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    mounted.current = true;
    setPending(publishing.current);
    setPublishError(undefined);
    setNotice(undefined);
    setUncertain(false);
    if (actor.fullAdmin) void refreshRef.current();
    return () => {
      mounted.current = false;
      request.current++;
      live.current.epoch++;
    };
  }, [owner, actor.fullAdmin]);

  const publish = async (input: PublishFeesInput) => {
    if (
      !actor.fullAdmin ||
      !current?.sessionVerified ||
      current.loading ||
      current.error ||
      publishing.current ||
      uncertain ||
      current.data?.fees.revision !== input.expectedRevision
    )
      return;
    const mine = { ...live.current };
    const owns = () =>
      mounted.current &&
      live.current.allowed &&
      live.current.owner === mine.owner &&
      live.current.revision === mine.revision &&
      live.current.epoch === mine.epoch;
    publishing.current = true;
    setPending(true);
    setPublishError(undefined);
    setNotice(undefined);
    let submitted = false;
    try {
      // Authentication is checked again on the deliberate publish click.
      const freshUser = await transport.current.utils.client.auth.me.query();
      if (!owns()) return;
      if (!freshAdmin(freshUser, actor.user)) {
        setState({
          owner,
          loading: false,
          sessionVerified: false,
          error:
            "Your current session could not be verified as a full administrator. No fee changes were submitted.",
        });
        return;
      }
      submitted = true;
      const result = await transport.current.mutation.mutateAsync(input);
      if (!owns()) return;
      const fees = result.fees;
      setState(previous =>
        previous.data
          ? {
              ...previous,
              data: { ...previous.data, fees },
            }
          : previous
      );
      setNotice(
        "Fee schedule published. It applies from the selected London date to future contracts and new signups only. No terms were activated or emailed."
      );
    } catch {
      if (!owns()) return;
      if (!submitted) {
        setState(previous => ({
          ...previous,
          sessionVerified: false,
          error:
            "The current administrator session could not be checked. No fee changes were submitted. Your draft is kept; refresh before publishing.",
        }));
        return;
      }
      setUncertain(true);
      setPublishError(
        "We could not confirm whether the fee publication was saved. Your draft is kept. Do not publish again yet: use Refresh and reconcile, then check the version history for this date, reason and all nine amounts."
      );
    } finally {
      publishing.current = false;
      if (mounted.current) setPending(false);
    }
  };
  return {
    actor,
    owner,
    data: current?.data,
    loading: current?.loading ?? actor.fullAdmin,
    error: current?.error,
    verified: current?.sessionVerified === true,
    pending,
    publishError,
    notice,
    uncertain,
    refresh,
    publish,
    clearReconciled: () => {
      setUncertain(false);
      setPublishError(undefined);
      setNotice(undefined);
    },
  };
}
