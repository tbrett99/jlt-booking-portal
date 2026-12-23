import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE,
  AGREEMENT_FEE_SCHEDULE_VAT_NOTICE,
} from "@shared/agreement-fee-schedule";
import {
  ApprovedDocuments,
  LiveDocuments,
  UpdateChecklist,
} from "@/components/terms-fees/DocumentsAndChecklist";
import { FeeEditor } from "@/components/terms-fees/FeeEditor";
import { FeeHistory, FeeTable } from "@/components/terms-fees/FeeTables";
import { useTermsFees } from "@/components/terms-fees/useTermsFees";

/** PortalLayout is supplied by the parent route, just like other admin pages. */
export default function AdminTermsFees() {
  const state = useTermsFees();
  const [reconciledRead, setReconciledRead] = useState<string | null>(null);
  const freshness = `${state.owner}:${state.data?.fees.revision}`;
  const refresh = async () => {
    setReconciledRead(null);
    const data = await state.refresh();
    if (data && state.uncertain)
      setReconciledRead(`${state.owner}:${data.fees.revision}`);
  };
  return (
    <div className="portal-page min-w-0 space-y-6">
      <header className="portal-page-header">
        <div className="min-w-0 space-y-2">
          <h1 className="text-2xl font-extrabold">Terms &amp; Fees</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Keep approved documents, live versions and future membership fees in
            one place. Preview fee changes before publishing; document updates
            remain separate.
          </p>
        </div>
        {state.actor.fullAdmin && (
          <Button
            type="button"
            variant="outline"
            className="h-auto min-h-10 whitespace-normal"
            disabled={state.loading || state.pending}
            onClick={() => void refresh()}
          >
            {state.loading
              ? "Checking current status…"
              : state.uncertain
                ? "Refresh and reconcile"
                : "Refresh current status"}
          </Button>
        )}
      </header>
      {!state.actor.fullAdmin ? (
        <section role="alert" className="portal-panel p-6 text-sm">
          A current, genuine full administrator session is required to view or
          publish fees. Locked, read-only, bot and impersonated sessions cannot
          use this page. No further changes can be submitted from this view. If
          you clicked publish before the session changed, sign back in and
          refresh the version history to check the outcome before trying again.
        </section>
      ) : (
        <>
          <ApprovedDocuments />
          {state.loading && (
            <p role="status" className="text-sm text-muted-foreground">
              Checking the current administrator session, documents and fee
              revision…
            </p>
          )}
          {state.error && (
            <p role="alert" className="rounded-xl border p-4 text-sm">
              {state.error}
            </p>
          )}
          {state.notice && (
            <p
              role="status"
              className="rounded-xl border border-[#B6DDD8] bg-[#D9EFEC]/30 p-4 text-sm"
            >
              {state.notice}
            </p>
          )}
          {state.publishError && (
            <section
              className="rounded-xl border p-4 space-y-3 text-sm"
              aria-label="Publication reconciliation"
            >
              <p role="alert">{state.publishError}</p>
              {reconciledRead === freshness &&
                !state.loading &&
                !state.error && (
                  <>
                    <p>
                      The overview has been refreshed. If this publication is
                      already in history, do not publish it again. If it is
                      missing or unclear, reconcile with another administrator
                      before trying again.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        state.clearReconciled();
                        setReconciledRead(null);
                      }}
                    >
                      I have checked and reconciled the refreshed history
                    </Button>
                  </>
                )}
            </section>
          )}
          {state.data && (
            <>
              {state.verified && !state.error && (
                <LiveDocuments data={state.data} />
              )}
              <section
                className="portal-panel space-y-3 p-4 sm:p-6"
                aria-labelledby="current-fees-title"
              >
                <h2 id="current-fees-title" className="text-lg font-semibold">
                  Current membership fees
                </h2>
                <p className="text-sm break-all">
                  Version {state.data.fees.current.version} · Revision{" "}
                  {state.data.fees.revision}
                  {state.loading || state.error
                    ? " · Last successfully checked snapshot; refresh required"
                    : ""}
                </p>
                <p className="text-sm">
                  {AGREEMENT_FEE_SCHEDULE_VAT_NOTICE} Currency: GBP.
                </p>
                <FeeTable
                  schedule={state.data.fees.current}
                  caption="Current membership fee schedule"
                />
                <p className="text-sm text-muted-foreground">
                  {AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE}
                </p>
              </section>
              <FeeEditor
                key={state.owner}
                owner={state.owner}
                fees={state.data.fees}
                disabled={state.loading || !!state.error || !state.verified}
                pending={state.pending}
                uncertain={state.uncertain}
                publish={state.publish}
              />
              <FeeHistory fees={state.data.fees} />
            </>
          )}
          <UpdateChecklist />
        </>
      )}
    </div>
  );
}
