import { TRPCError } from "@trpc/server";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import {
  agentCrmProfiles,
  bookings,
  commissionClaims,
  notes,
  orbitFinancialSyncEvents,
  pipelineHistory,
  remittanceLines,
  users,
  type Booking,
  type CommissionClaim,
  type InsertCommissionClaim,
} from "../drizzle/schema";
import { getDb, updateBookingStage } from "./db";
import { isPreAuthorisedCommissionEligibleAfterDeparture } from "./commission-readiness-utils";

type ActionIdentity = { bookingId: number; expectedAgentId: number; actorId: number };
type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
const FINANCIAL_STAGES = ["Commission Claimed", "Commission Due for Payment", "Commission Paid"];
const TWELVE_WEEKS_MS = 12 * 7 * 24 * 60 * 60 * 1000;

function badRequest(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

function conflict(message: string): never {
  throw new TRPCError({ code: "CONFLICT", message });
}

function validateIdentity(input: ActionIdentity) {
  for (const value of [input.bookingId, input.expectedAgentId, input.actorId]) {
    if (!Number.isInteger(value) || value <= 0 || value > 2147483647) {
      badRequest("Booking, agent and administrator IDs must be positive integers.");
    }
  }
}

/** Do not round away invalid precision or coerce missing saved commission to zero. */
function decimalAmount(value: unknown, label: string): string {
  if ((typeof value !== "string" && typeof value !== "number")
    || !/^\d{1,8}(?:\.\d{1,2})?$/.test(String(value))
    || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 99999999.99) {
    badRequest(`${label} must be a non-negative amount with at most two decimal places, up to £99,999,999.99.`);
  }
  return Number(value).toFixed(2);
}

/** The ordinary agent resolver uses strict creation, rather than continuing
 * writes after the legacy generic helper returns somebody else's saved claim. */
async function lockUnclaimedBooking(tx: Transaction, input: Pick<ActionIdentity, "bookingId" | "expectedAgentId">): Promise<Booking> {
  const [booking] = await tx.select().from(bookings)
    .where(eq(bookings.id, input.bookingId)).limit(1).for("update");
  if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
  if (booking.agentId !== input.expectedAgentId) {
    conflict("The booking agent has changed. Refresh and try again.");
  }
  if (booking.currentStage !== "Commission Claimable") {
    conflict("Booking is no longer in Commission Claimable stage. Refresh and try again.");
  }
  const existing = await tx.select({ id: commissionClaims.id }).from(commissionClaims)
    .where(eq(commissionClaims.bookingId, booking.id)).limit(1).for("update");
  if (existing.length) conflict("This booking already has a commission claim. Use its existing claim in Commission Management.");
  return booking;
}

/** Same parent row and lock order as db.ts createCommissionClaim and handovers.
 * Staff guards are current locking reads, including finance left by legacy reopens. */
async function lockUnclaimedAgentReadyBooking(tx: Transaction, input: ActionIdentity, action: "claim" | "top_up" = "claim"): Promise<Booking> {
  const booking = await lockUnclaimedBooking(tx, input);
  // PTS is the remittance's authoritative external identifier; never guess from
  // client name, agent, Orbit CRM ref or legacy TopDog ref. Imports can store
  // several comma-separated PTS references on a booking; retain leading zeroes.
  const ptsRefs = Array.from(new Set((booking.ptsRef ?? "").split(",")
    .map(reference => reference.trim().toUpperCase()).filter(Boolean)));
  const remittance = await tx.select({ id: remittanceLines.id }).from(remittanceLines)
    .where(or(eq(remittanceLines.bookingId, booking.id),
      ...(ptsRefs.length ? [inArray(sql`UPPER(TRIM(${remittanceLines.ptsRef}))`, ptsRefs)] : [])))
    .limit(1).for("update");
  // Even an unpublished linked/imported line is financial history. This also
  // rejects published lines whose deleted claim can no longer be joined.
  if (remittance.length) conflict("This booking already has remittance history. Review its existing financial records.");
  // A past unpaid stage alone must not prevent asking an agent to cover a shortfall.
  // Top-ups still cannot reopen paid work; admin claims keep all historical guards.
  const protectedStages = action === "top_up" ? ["Commission Paid"] : FINANCIAL_STAGES;
  const history = await tx.select({ id: pipelineHistory.id }).from(pipelineHistory)
    .where(and(eq(pipelineHistory.bookingId, booking.id),
      or(inArray(pipelineHistory.toStage, protectedStages), inArray(pipelineHistory.fromStage, protectedStages))))
    .limit(1).for("update");
  if (history.length) conflict(action === "top_up"
    ? "This booking has previously been marked Commission Paid. Review its financial history before requesting a top-up."
    : "This booking has already entered the commission workflow. Review its financial history.");
  // Applied quote snapshots are not payments and must not block a first claim;
  // a held revision is durable evidence that a financial lifecycle existed.
  const heldRevision = await tx.select({ id: orbitFinancialSyncEvents.id }).from(orbitFinancialSyncEvents)
    .where(and(eq(orbitFinancialSyncEvents.bookingId, booking.id), eq(orbitFinancialSyncEvents.outcome, "held_for_claim_review")))
    .limit(1).for("update");
  if (heldRevision.length) conflict("This booking has protected financial history. Review its existing commission records.");
  return booking;
}

async function insertClaim(tx: Transaction, values: InsertCommissionClaim): Promise<CommissionClaim> {
  try {
    await tx.insert(commissionClaims).values(values);
  } catch (error: any) {
    if (error?.code === "ER_DUP_ENTRY" || error?.cause?.code === "ER_DUP_ENTRY") {
      conflict("This booking already has a commission claim. Refresh and try again.");
    }
    throw error;
  }
  const [claim] = await tx.select().from(commissionClaims)
    .where(eq(commissionClaims.bookingId, values.bookingId)).limit(1);
  if (!claim || claim.agentId !== values.agentId || claim.status !== values.status) {
    conflict("The commission claim has changed. No changes have been saved.");
  }
  return claim;
}

/** Retain ordinary agent claim fields and routing, but reject a winning claim
 * under the shared parent lock before the caller performs any continuation.
 * The caller retains its existing stage/audit/notification behavior and performs
 * Orbit synchronization only after this transaction commits successfully. */
export async function createUnclaimedAgentCommissionClaim(input: {
  bookingId: number;
  expectedAgentId: number;
  bookingType: "lapland" | "cruise" | "disney" | "other";
  grossAmount: number;
  initialStatus: "processing" | "notice_hold";
  bookingCompleteConfirmedAt: Date;
  hasKeyTransferSupplier: boolean;
}): Promise<CommissionClaim> {
  for (const value of [input.bookingId, input.expectedAgentId]) {
    if (!Number.isInteger(value) || value <= 0 || value > 2147483647) {
      badRequest("Booking and agent IDs must be positive integers.");
    }
  }
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  return db.transaction(async tx => {
    const booking = await lockUnclaimedBooking(tx, input);
    return insertClaim(tx, {
      bookingId: booking.id,
      agentId: booking.agentId,
      bookingType: input.bookingType,
      grossAmount: input.grossAmount.toString(),
      vatAmount: booking.commissionVat ?? null,
      status: input.initialStatus,
      bookingCompleteConfirmed: true,
      bookingCompleteConfirmedAt: input.bookingCompleteConfirmedAt,
      hasKeyTransferSupplier: input.hasKeyTransferSupplier,
      keyTransferSupplierDeclaredAt: input.bookingCompleteConfirmedAt,
    });
  });
}

/** Creates only a top-up request. Notification and its common visible note are
 * the caller's post-commit responsibility; no booking/Orbit/payment writes here. */
export async function createAgentReadyTopUp(input: {
  bookingId: number;
  expectedAgentId: number;
  actorId: number;
  amountPence: number;
  note?: string;
}): Promise<CommissionClaim> {
  validateIdentity(input);
  if (!Number.isInteger(input.amountPence) || input.amountPence <= 0 || input.amountPence > 2147483647) {
    badRequest("Top-up amount must be a positive integer number of pence, up to 2147483647.");
  }
  if (input.note !== undefined && (typeof input.note !== "string" || input.note.length > 2000)) {
    badRequest("Top-up note must be 2000 characters or fewer.");
  }
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  return db.transaction(async tx => {
    const booking = await lockUnclaimedAgentReadyBooking(tx, input, "top_up");
    return insertClaim(tx, {
      bookingId: booking.id,
      agentId: booking.agentId,
      bookingType: "other",
      status: "top_up_required",
      vatAmount: booking.commissionVat,
      topUpAmountPence: input.amountPence,
      topUpNote: input.note ?? null,
      topUpRequestedById: input.actorId,
      topUpRequestedAt: new Date(),
    });
  });
}

/** Staff claim on behalf of the saved owner: Processing is NEVER a payment.
 * Router authorization and outstanding-action confirmations remain required;
 * In Contract and date/pre-authorisation checks use fresh locked saved records. */
export async function createAgentReadyAdminClaim(input: {
  bookingId: number;
  expectedAgentId: number;
  actorId: number;
  vatAmount: number | null;
  hasKeyTransferSupplier: boolean;
  bookingCompleteConfirmed: true;
}): Promise<CommissionClaim> {
  validateIdentity(input);
  if (input.bookingCompleteConfirmed !== true) badRequest("Confirm that the booking is complete before claiming commission.");
  if (typeof input.hasKeyTransferSupplier !== "boolean") badRequest("Declare whether the booking has a key transfer supplier.");
  if (input.vatAmount !== null && typeof input.vatAmount !== "number") badRequest("Enter an explicit VAT amount or null.");
  const vatAmount = input.vatAmount === null ? null : decimalAmount(input.vatAmount, "VAT");
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  return db.transaction(async tx => {
    const booking = await lockUnclaimedAgentReadyBooking(tx, input);
    const now = new Date();
    const departure = booking.departureDate ? new Date(booking.departureDate) : null;
    if (!departure || !Number.isFinite(departure.getTime())) badRequest("A valid saved departure date is required before claiming commission.");
    const [profile] = await tx.select({ inContract: agentCrmProfiles.inContract }).from(agentCrmProfiles)
      .where(eq(agentCrmProfiles.userId, booking.agentId)).limit(1).for("update");
    // Match the existing safeguard exactly: the departure's calendar date must
    // have passed. A current locking read prevents preflight/profile races.
    const departureDay = new Date(departure);
    const today = new Date(now);
    departureDay.setHours(0, 0, 0, 0);
    today.setHours(0, 0, 0, 0);
    if (profile?.inContract && !(departureDay < today)) {
      badRequest("This agent is marked In Contract and this booking has not yet departed. Commission cannot be progressed until the booking's departure date has passed.");
    }
    if (booking.commissionPreAuthorised && !isPreAuthorisedCommissionEligibleAfterDeparture(booking.departureDate, now)) {
      badRequest("Pre-authorised commission can only be claimed seven full days after the departure date.");
    }
    if (departure.getTime() - now.getTime() > TWELVE_WEEKS_MS) {
      badRequest("Commission cannot be claimed more than 12 weeks before departure.");
    }
    // A missing estimate is not £0 and is not required merely to enter Processing.
    // Preserve the saved booking value; still reject malformed recorded amounts.
    const missingGross = booking.expectedCommission == null
      || (typeof booking.expectedCommission === "string" && booking.expectedCommission.trim() === "");
    const grossAmount = missingGross ? null : decimalAmount(booking.expectedCommission, "Saved expected commission");
    const [actor] = await tx.select({ id: users.id, name: users.name }).from(users)
      .where(eq(users.id, input.actorId)).limit(1);
    if (!actor) throw new TRPCError({ code: "NOT_FOUND", message: "Administrator not found." });
    const claim = await insertClaim(tx, {
      bookingId: booking.id,
      agentId: booking.agentId,
      bookingType: "other",
      status: "processing",
      grossAmount,
      vatAmount,
      claimedAt: now,
      bookingCompleteConfirmed: true,
      bookingCompleteConfirmedAt: now,
      hasKeyTransferSupplier: input.hasKeyTransferSupplier,
      keyTransferSupplierDeclaredAt: now,
    });
    await tx.update(bookings).set({ commissionVat: vatAmount }).where(eq(bookings.id, booking.id));
    await updateBookingStage(booking.id, "Commission Claimed", input.actorId, tx);
    await tx.insert(notes).values({
      bookingId: booking.id,
      authorId: input.actorId,
      isInternal: false,
      tag: "Commissions",
      content: `[Commission claim audit] Admin ${actor.name ?? "Admin"} (#${input.actorId}) claimed commission on behalf of the booked agent (#${booking.agentId}), ${grossAmount === null ? "expected commission not recorded; amount to be confirmed during Processing." : `using saved expected commission £${grossAmount}.`} ${vatAmount === null ? "VAT: not recorded." : `VAT: £${vatAmount}.`} The administrator confirmed the booking is complete with no further amendments, reimbursements, or refunds due. Suntransfers, Transferz, or Holiday Extras: ${input.hasKeyTransferSupplier ? "Yes — confirm the relevant suppliers are on PTS and paid where required." : "No"}. Status: Processing; no payment recorded.`,
    });
    return claim;
  });
}
