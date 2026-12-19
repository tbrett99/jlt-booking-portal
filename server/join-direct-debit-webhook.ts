import type { GcBillingRequest, GcMandate } from "./gocardless";
import type { JoinDirectDebitInput, JoinDirectDebitResult, JoinDdMandate, JoinDdSession } from "./join-direct-debit";

export type JoinMandateEvent = { resource_type: string; action: string; links: Record<string, string> };
export type JoinMandateWebhookDependencies = {
  getMandate(id: string): Promise<GcMandate>;
  getBillingRequest(id: string): Promise<GcBillingRequest>;
  getLocalMandates(id: string): Promise<JoinDdMandate[]>;
  getSessions(brqId: string): Promise<JoinDdSession[]>;
  reconcile(input: JoinDirectDebitInput): Promise<JoinDirectDebitResult>;
};

/** Returns handled for all fee mandates, and for join events even before an account exists. */
export async function reconcileJoinMandateEvent(event: JoinMandateEvent, deps: JoinMandateWebhookDependencies): Promise<{ handled: boolean; result?: JoinDirectDebitResult }> {
  if (event.resource_type !== "mandates") return { handled: false };
  const id = event.links.mandate;
  if (!id) return { handled: true, result: { status: "review", reason: "event_mandate_missing" } };
  const live = await deps.getMandate(id);
  if (live.id !== id) return { handled: true, result: { status: "review", reason: "event_mandate_identity_mismatch" } };
  if (live.scheme === "faster_payments") return { handled: true };
  if (live.scheme !== "bacs") return { handled: true, result: { status: "review", reason: "event_mandate_scheme_unknown" } };
  const local = await deps.getLocalMandates(id);
  if (local.length > 1 || local.some(r => !r.userId)) return { handled: true, result: { status: "review", reason: "event_mandate_mapping_ambiguous" } };
  const explicitBrq = event.links.billing_request ?? live.links?.billing_request;
  if (explicitBrq && local.some(r => r.billingRequestId !== explicitBrq)) return { handled: true, result: { status: "review", reason: "event_billing_request_conflict" } };
  const brqId = explicitBrq ?? local[0]?.billingRequestId;
  if (!brqId && local.length === 1) return { handled: false };
  if (!brqId) return { handled: true, result: { status: "pending", reason: "event_bacs_mapping_not_yet_available" } };
  const sessions = await deps.getSessions(brqId);
  if (!sessions.length) return { handled: false };
  if (sessions.length !== 1 || (local[0] && sessions[0].userId !== local[0].userId)) return { handled: true, result: { status: "review", reason: "event_join_owner_ambiguous" } };
  const session = sessions[0];
  const brq = await deps.getBillingRequest(brqId);
  const nested = brq.mandate_request?.links?.mandate;
  const linked = brq.links?.mandate_request_mandate;
  if (brq.id !== brqId || brq.mandate_request?.scheme !== "bacs" || (nested && linked && nested !== linked) || (nested ?? linked) !== id) return { handled: true, result: { status: "review", reason: "event_bacs_billing_request_mismatch" } };
  if (!session.userId) return { handled: true, result: { status: "pending", reason: "event_join_account_not_yet_created" } };
  // Reconciler re-fetches BRQ and live BACS: event.action is not recurring authority.
  return { handled: true, result: await deps.reconcile({ userId: session.userId, billingRequestId: brqId }) };
}
