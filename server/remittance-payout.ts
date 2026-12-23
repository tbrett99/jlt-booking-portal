import { TRPCError } from "@trpc/server";
import { eq, inArray } from "drizzle-orm";
import { agentCrmProfiles, bookings, commissionClaims, gcPaymentFailures, notes, remittanceBatches, remittanceLines, users } from "../drizzle/schema";
import { createInAppNotification, updateBookingStage } from "./db";
import { sendDirectEmail } from "./email";
import { pushClaimStatusToOrbit } from "./orbit-sync";
import { canReceiveRemittanceEmail, resolveRemittanceEmailAddress } from "./remittance-email-recipient";
import { renderRemittanceAgentEmail } from "./remittance-agent-email";
import { buildRemittanceBookingList, readRemittanceOrbitReferences } from "./remittance-email-reference";

type Claim = typeof commissionClaims.$inferSelect;
type Line = typeof remittanceLines.$inferSelect;
type Booking = typeof bookings.$inferSelect;
export type RemittancePayoutSkipReason = "already_pushed" | "unmatched" | "missing_booking" | "missing_claim" | "missing_payee" | "payee_mismatch" | "duplicate_remittance" | "unsupported_currency" | "invalid_linkage" | "ineligible_claim" | "contract_departure_hold" | "membership_arrears";
export type RemittancePayoutResult = {
  pushed: number;
  paidCount: number;
  alreadyPaidCount: number;
  skippedCount: number;
  skipped: { lineId: number; bookingId: number | null; reason: RemittancePayoutSkipReason }[];
};

export function isRemittanceClaimSettled(claim: Partial<Claim> | undefined) {
  return !!claim && (claim.status === "paid" || claim.agentPaymentReceivedAt != null || claim.agentPaymentReceivedById != null);
}

/** Same calendar-date rule as commissionClaims.markPaid; today's departure is not passed. */
export function hasBookingDeparturePassed(departureDate: Date | string | null | undefined): boolean {
  if (!departureDate) return false;
  const departure = new Date(departureDate);
  if (Number.isNaN(departure.getTime())) return false;
  departure.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return departure < today;
}

/** Awaiting claims have already passed processing; processing claims must not bypass its controls. */
export async function processingRemittanceHold(tx: any, claim: Partial<Claim>, booking: Partial<Booking>): Promise<RemittancePayoutSkipReason | null> {
  if (claim.status !== "processing") return null;
  const profiles = await tx.select({ inContract: agentCrmProfiles.inContract }).from(agentCrmProfiles)
    .where(eq(agentCrmProfiles.userId, claim.agentId!));
  if (profiles.some((profile: any) => profile.inContract) && !hasBookingDeparturePassed(booking.departureDate)) return "contract_departure_hold";
  const failures = await tx.select({ consecutiveFailures: gcPaymentFailures.consecutiveFailures }).from(gcPaymentFailures)
    .where(eq(gcPaymentFailures.userId, claim.agentId!));
  return failures.some((failure: any) => failure.consecutiveFailures > 0) ? "membership_arrears" : null;
}

/** Legacy preparation may have left a stale pointer. Only an unpaid claim may replace it,
 * and never when the previous line has publication/payment evidence or another review claim. */
export function unpaidRemittanceLinkIsSafe(claim: Partial<Claim>, lineId: number, previous: Partial<Line> | undefined): boolean {
  if (isRemittanceClaimSettled(claim)) return false;
  if (claim.remittanceLineId == null || claim.remittanceLineId === lineId || !previous) return true;
  return (previous.bookingId == null || previous.bookingId === claim.bookingId)
    && !previous.pushedToAgent && previous.pushedAt == null
    && (previous.processingClaimId == null || previous.processingClaimId === claim.id);
}

/** Upload/match only prepare an existing eligible awaiting claim; they do not settle it. */
export async function prepareRemittanceClaim(tx: any, claim: Partial<Claim> | undefined, bookingId: number, lineId: number, actorId: number): Promise<boolean> {
  if (!claim || claim.status !== "awaiting_payment" || isRemittanceClaimSettled(claim)) return false;
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  if (!booking || booking.currentStage === "Commission Paid") return false;
  const [previous] = claim.remittanceLineId != null && claim.remittanceLineId !== lineId
    ? await tx.select().from(remittanceLines).where(eq(remittanceLines.id, claim.remittanceLineId)).limit(1) : [];
  if (!unpaidRemittanceLinkIsSafe(claim, lineId, previous)) return false;
  await tx.update(commissionClaims).set({ remittanceLineId: lineId, ...(claim.paidAt == null ? { paidAt: new Date() } : {}) })
    .where(eq(commissionClaims.id, claim.id!));
  if (booking.currentStage !== "Commission Due for Payment") await updateBookingStage(bookingId, "Commission Due for Payment", actorId, tx);
  return true;
}

/** The staff push confirms actual payout. Flags, claim, stage and audit commit together.
 * A batch mutex precedes the same booking-before-financial-row lock order used by handover.
 * Already-published historical lines are deliberately not reconciled. */
export async function completeRemittancePayout(db: any, batchId: number, actorId: number): Promise<RemittancePayoutResult> {
  const completion = await db.transaction(async (tx: any) => {
    const [batch] = await tx.select().from(remittanceBatches).where(eq(remittanceBatches.id, batchId)).limit(1).for("update");
    if (!batch) throw new TRPCError({ code: "NOT_FOUND", message: "Remittance batch not found." });
    const discovered: Line[] = await tx.select().from(remittanceLines).where(eq(remittanceLines.batchId, batchId));
    const bookingIds = Array.from(new Set(discovered.filter(line => !line.pushedToAgent && line.pushedAt == null && line.bookingId != null).map(line => line.bookingId!))).sort((a, b) => a - b);
    const lockedBookings = new Map<number, Booking>();
    for (const bookingId of bookingIds) {
      const [booking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
      if (booking) lockedBookings.set(bookingId, booking);
    }
    const claimsByBooking = new Map<number, Claim[]>();
    for (const bookingId of bookingIds) {
      if (!lockedBookings.has(bookingId)) continue;
      const claims = await tx.select().from(commissionClaims).where(eq(commissionClaims.bookingId, bookingId)).orderBy(commissionClaims.id).for("update");
      claimsByBooking.set(bookingId, claims);
    }
    // Discover stale pointers without authorizing them. A pointer into another
    // booking is invalid; do not lock or modify that unrelated financial ledger.
    const related: Line[] = bookingIds.length ? await tx.select().from(remittanceLines).where(inArray(remittanceLines.bookingId, bookingIds)) : [];
    const pointerIds = Array.from(new Set(Array.from(claimsByBooking.values()).flat().flatMap(claim => claim.remittanceLineId == null ? [] : [claim.remittanceLineId]))).sort((a, b) => a - b);
    const invalidPointerIds = new Set<number>();
    const pointerLines: Line[] = [];
    for (const id of pointerIds) {
      const [previous] = await tx.select().from(remittanceLines).where(eq(remittanceLines.id, id)).limit(1);
      if (previous?.bookingId != null && !lockedBookings.has(previous.bookingId)) invalidPointerIds.add(id);
      else if (previous) pointerLines.push(previous);
    }
    const lineIds = Array.from(new Set([...discovered.map(line => line.id), ...related.map(line => line.id), ...pointerLines.map(line => line.id)])).sort((a, b) => a - b);
    const lockedLines = new Map<number, Line>();
    for (const lineId of lineIds) {
      const [line] = await tx.select().from(remittanceLines).where(eq(remittanceLines.id, lineId)).limit(1).for("update");
      if (line) lockedLines.set(lineId, line);
    }
    const result: RemittancePayoutResult = { pushed: 0, paidCount: 0, alreadyPaidCount: 0, skippedCount: 0, skipped: [] };
    const published: Line[] = [];
    const usedBookings = new Set<number>();
    const skip = (line: Line, reason: RemittancePayoutSkipReason) => {
      result.skipped.push({ lineId: line.id, bookingId: line.bookingId, reason });
      result.skippedCount++;
    };
    const now = new Date();
    for (const discovery of [...discovered].sort((a, b) => a.id - b.id)) {
      const line = lockedLines.get(discovery.id);
      if (!line || line.batchId !== batchId || line.bookingId !== discovery.bookingId) { skip(discovery, "invalid_linkage"); continue; }
      if (line.pushedToAgent || line.pushedAt != null) { skip(line, "already_pushed"); continue; }
      if (!line.isMatched || line.bookingId == null) { skip(line, "unmatched"); continue; }
      const booking = lockedBookings.get(line.bookingId);
      if (!booking) { skip(line, "missing_booking"); continue; }
      const claims = claimsByBooking.get(booking.id) ?? [];
      if (claims.length > 1) { skip(line, "invalid_linkage"); continue; }
      const claim = claims[0];
      if ((claim && claim.bookingId !== booking.id) || (line.processingClaimId != null && line.processingClaimId !== claim?.id)) { skip(line, "invalid_linkage"); continue; }
      // An existing financial record owns the payee after booking handover. Without
      // one, only the locked booking's actual owner may receive the new record.
      const payeeId = claim ? claim.agentId : booking.agentId;
      if (!Number.isSafeInteger(line.agentId) || line.agentId! < 1 || !Number.isSafeInteger(payeeId) || payeeId! < 1) { skip(line, "missing_payee"); continue; }
      if (line.agentId !== payeeId) { skip(line, "payee_mismatch"); continue; }
      if ((line.currency ?? "GBP").trim().toUpperCase() !== "GBP") { skip(line, "unsupported_currency"); continue; }
      if (usedBookings.has(booking.id)) { skip(line, "duplicate_remittance"); continue; }
      const alreadyPaid = claim?.status === "paid";
      if (claim && isRemittanceClaimSettled(claim)) {
        if (!alreadyPaid) { skip(line, "invalid_linkage"); continue; }
        if (claim.remittanceLineId != null && claim.remittanceLineId !== line.id) { skip(line, "duplicate_remittance"); continue; }
      } else if (claim) {
        if (claim.remittanceLineId != null && invalidPointerIds.has(claim.remittanceLineId)) { skip(line, "invalid_linkage"); continue; }
        const previous = claim.remittanceLineId == null ? undefined : lockedLines.get(claim.remittanceLineId);
        if (!unpaidRemittanceLinkIsSafe(claim, line.id, previous)) { skip(line, previous?.bookingId === booking.id ? "duplicate_remittance" : "invalid_linkage"); continue; }
      }
      if (Array.from(lockedLines.values()).some(other => other.id !== line.id && other.bookingId === booking.id && (other.pushedToAgent || other.pushedAt != null))) { skip(line, "duplicate_remittance"); continue; }
      const [payee] = await tx.select({ id: users.id }).from(users).where(eq(users.id, payeeId!)).limit(1);
      if (!payee) { skip(line, "missing_payee"); continue; }
      // Explicit staff confirmation, not upload/match or ordinary processing,
      // authorizes settlement regardless of pipeline, unpaid status or holds.
      if (!claim) {
        await tx.insert(commissionClaims).values({ bookingId: booking.id, agentId: payeeId!, status: "paid", remittanceLineId: line.id,
          claimedAt: now, createdAt: now, bookingCompleteConfirmed: false, bookingCompleteConfirmedAt: null,
          hasKeyTransferSupplier: false, keyTransferSupplierDeclaredAt: null, grossAmount: null, vatAmount: null,
          paidAt: now, paidById: actorId });
      } else if (!alreadyPaid) {
        await tx.update(commissionClaims).set({ status: "paid", remittanceLineId: line.id,
          ...(claim.paidAt == null ? { paidAt: now } : {}), ...(claim.paidById == null ? { paidById: actorId } : {}) })
          .where(eq(commissionClaims.id, claim.id));
      } else if (claim.remittanceLineId == null) {
        await tx.update(commissionClaims).set({ remittanceLineId: line.id }).where(eq(commissionClaims.id, claim.id));
      }
      const stageChanged = booking.currentStage !== "Commission Paid";
      if (stageChanged) await updateBookingStage(booking.id, "Commission Paid", actorId, tx);
      const evidence = !claim
        ? " Remittance-backed Paid record created by staff; no agent claim or receipt was submitted. claimedAt records ledger creation time, not a historical agent claim."
        : alreadyPaid ? " Existing Paid settlement preserved; verified line published for the first time." : "";
      await tx.insert(notes).values({ bookingId: booking.id, authorId: actorId, isInternal: true,
        content: `[System] Staff confirmed commission payout via remittance batch ${batchId}, line ${line.id}; ${stageChanged ? "booking moved to" : "booking remains"} Commission Paid.${evidence}` });
      await tx.update(remittanceLines).set({ pushedToAgent: true, pushedAt: now, processingClaimId: null }).where(eq(remittanceLines.id, line.id));
      published.push({ ...line, pushedToAgent: true, pushedAt: now, processingClaimId: null });
      usedBookings.add(booking.id);
      if (alreadyPaid) result.alreadyPaidCount++;
      else result.paidCount++;
      result.pushed++;
    }
    if (published.length && batch.pushedToAgentsAt == null) await tx.update(remittanceBatches).set({ pushedToAgentsAt: now }).where(eq(remittanceBatches.id, batchId));
    return { result, published, batch };
  });
  // Publication is intentionally at-most-once, not a promise of provider delivery.
  // No effect can cause the committed settlement to be retried or rolled back.
  for (const line of completion.published) {
    try { void pushClaimStatusToOrbit(line.bookingId!).catch(() => {}); } catch (_) {}
  }
  let references = new Map<string, string | null>();
  try { references = await readRemittanceOrbitReferences(db, completion.published); } catch (_) {}
  const groups = new Map<number, Line[]>();
  for (const line of completion.published) groups.set(line.agentId!, [...(groups.get(line.agentId!) ?? []), line]);
  for (const [agentId, lines] of Array.from(groups.entries())) {
    try {
      const total = lines.reduce((sum, line) => sum + parseFloat(line.remit80 ?? "0"), 0);
      const content = `Your commission payment for ${completion.batch.name ?? "this week"} has been made.\n\nTotal: £${total.toFixed(2)}\n\n${buildRemittanceBookingList(lines, references)}\n\nIf you have any questions, please contact commissions@thejltgroup.co.uk.`;
      try { await createInAppNotification({ userId: agentId, message: content }); } catch (_) {}
      const email = await resolveRemittanceEmailAddress(db, agentId, lines[0].agentEmail);
      if (email && await canReceiveRemittanceEmail(db, agentId)) {
        try { await sendDirectEmail({ toEmail: email, toName: lines[0].agentName ?? "Agent",
          subject: `JLT Group — Commission Payment ${completion.batch.name ?? ""}`, html: renderRemittanceAgentEmail(lines[0].agentName ?? "Agent", content) }); } catch (_) {}
      }
    } catch (_) { /* Post-commit lookup/render failures cannot report a financial failure. */ }
  }
  return completion.result;
}

export async function approveRemittanceProcessingClaim(db: any, lineId: number, actorId: number) {
  const [discovery] = await db.select().from(remittanceLines).where(eq(remittanceLines.id, lineId)).limit(1);
  if (!discovery) throw new TRPCError({ code: "NOT_FOUND", message: "Line not found." });
  const changed = await db.transaction(async (tx: any) => {
    const [batch] = await tx.select().from(remittanceBatches).where(eq(remittanceBatches.id, discovery.batchId)).limit(1).for("update");
    if (!batch || discovery.bookingId == null) throw new TRPCError({ code: "CONFLICT", message: "Line linkage could not be verified." });
    const [booking] = await tx.select().from(bookings).where(eq(bookings.id, discovery.bookingId)).limit(1).for("update");
    if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
    const claims: Claim[] = await tx.select().from(commissionClaims).where(eq(commissionClaims.bookingId, booking.id)).orderBy(commissionClaims.id).for("update");
    const pointerIds = Array.from(new Set(claims.flatMap(claim => claim.remittanceLineId == null ? [] : [claim.remittanceLineId])));
    const invalidPointerIds = new Set<number>();
    for (const id of pointerIds) {
      const [previous] = await tx.select().from(remittanceLines).where(eq(remittanceLines.id, id)).limit(1);
      if (previous?.bookingId != null && previous.bookingId !== booking.id) invalidPointerIds.add(id);
    }
    const reviewLineIds = Array.from(new Set([lineId, ...pointerIds.filter(id => !invalidPointerIds.has(id))])).sort((a, b) => a - b);
    const reviewLines = new Map<number, Line>();
    for (const id of reviewLineIds) {
      const [locked] = await tx.select().from(remittanceLines).where(eq(remittanceLines.id, id)).limit(1).for("update");
      if (locked) reviewLines.set(id, locked);
    }
    const line = reviewLines.get(lineId);
    if (!line || line.batchId !== discovery.batchId || line.bookingId !== booking.id || !line.isMatched) throw new TRPCError({ code: "CONFLICT", message: "Line linkage has changed." });
    if (claims.length !== 1 || claims[0].agentId !== line.agentId || (line.processingClaimId != null && line.processingClaimId !== claims[0].id)) throw new TRPCError({ code: "CONFLICT", message: "The current claim or payee has changed." });
    const claim = claims[0];
    if (line.processingClaimId == null) return false;
    if (isRemittanceClaimSettled(claim)) {
      await tx.update(remittanceLines).set({ processingClaimId: null }).where(eq(remittanceLines.id, lineId));
      return false;
    }
    if (line.pushedToAgent || line.pushedAt != null || booking.currentStage === "Commission Paid" || !["processing", "awaiting_payment"].includes(claim.status)) throw new TRPCError({ code: "CONFLICT", message: "This claim cannot be prepared for payment." });
    if ((line.currency ?? "GBP").trim().toUpperCase() !== "GBP") throw new TRPCError({ code: "BAD_REQUEST", message: "Unsupported remittance currency." });
    const hold = await processingRemittanceHold(tx, claim, booking);
    if (hold) throw new TRPCError({ code: "BAD_REQUEST", message: `Commission processing is on hold: ${hold}.` });
    if (claim.remittanceLineId != null && invalidPointerIds.has(claim.remittanceLineId)) throw new TRPCError({ code: "CONFLICT", message: "The claim points to another booking's remittance." });
    const previous = claim.remittanceLineId == null ? undefined : reviewLines.get(claim.remittanceLineId);
    if (!unpaidRemittanceLinkIsSafe(claim, lineId, previous)) throw new TRPCError({ code: "CONFLICT", message: "The claim has another published remittance." });
    await tx.update(commissionClaims).set({ status: "awaiting_payment", remittanceLineId: lineId,
      ...(claim.paidAt == null ? { paidAt: new Date() } : {}), ...(claim.paidById == null ? { paidById: actorId } : {}) }).where(eq(commissionClaims.id, claim.id));
    if (booking.currentStage !== "Commission Due for Payment") await updateBookingStage(booking.id, "Commission Due for Payment", actorId, tx);
    await tx.update(remittanceLines).set({ processingClaimId: null }).where(eq(remittanceLines.id, lineId));
    return true;
  });
  if (changed) { try { void pushClaimStatusToOrbit(discovery.bookingId).catch(() => {}); } catch (_) {} }
  return { ok: true };
}
