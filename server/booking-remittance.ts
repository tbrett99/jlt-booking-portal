import { TRPCError } from "@trpc/server";
import { and, desc, eq, lt } from "drizzle-orm";
import { z } from "zod";
import { bookings, remittanceBatches, remittanceLines } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { buildBookingRemittancePdf } from "./booking-remittance-pdf";

const positiveId = z.number().int().positive().safe();
export const bookingCopiesInput = z.object({
  bookingId: positiveId,
  cursor: positiveId.optional(),
}).strict();
export const bookingCopyDownloadInput = z.object({
  bookingId: positiveId,
  lineId: positiveId,
}).strict();
const PAGE_SIZE = 10;

const copyFields = {
  id: remittanceLines.id,
  batchName: remittanceBatches.name,
  weekOf: remittanceBatches.weekOf,
  ptsRef: remittanceLines.ptsRef,
  clientName: remittanceLines.clientName,
  agentName: remittanceLines.agentName,
  remit80: remittanceLines.remit80,
  currency: remittanceLines.currency,
  pushedToAgent: remittanceLines.pushedToAgent,
  pushedAt: remittanceLines.pushedAt,
};

async function verifyAdmin(ctx: TrpcContext) {
  ctx.res.setHeader("Cache-Control", "private, no-store, max-age=0");
  if (!ctx.user) throw new TRPCError({ code: "FORBIDDEN" });
  // Lazy loading keeps the existing remittance handlers independent of agreement I/O.
  const { assertAgreementAdmin } = await import("./signed-agreements");
  await assertAgreementAdmin({ req: ctx.req, user: ctx.user });
}

async function bookingDatabase(bookingId: number) {
  const db = await getDb();
  if (!db) throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Remittance details are temporarily unavailable.",
  });
  const rows = await db.select({ id: bookings.id }).from(bookings)
    .where(eq(bookings.id, bookingId)).limit(1);
  if (!rows.length) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
  return db;
}

/** Saved exact booking links only; never searches references, owners or a whole batch. */
export async function getBookingCopies(ctx: TrpcContext, supplied: z.infer<typeof bookingCopiesInput>) {
  const input = bookingCopiesInput.parse(supplied);
  await verifyAdmin(ctx);
  const db = await bookingDatabase(input.bookingId);
  const rows = await db.select(copyFields).from(remittanceLines)
    .innerJoin(remittanceBatches, eq(remittanceBatches.id, remittanceLines.batchId))
    .where(and(eq(remittanceLines.bookingId, input.bookingId),
      input.cursor === undefined ? undefined : lt(remittanceLines.id, input.cursor)))
    .orderBy(desc(remittanceLines.id)).limit(PAGE_SIZE + 1);
  await verifyAdmin(ctx);
  const items = rows.slice(0, PAGE_SIZE).map(row => ({
    id: row.id,
    batchName: row.batchName,
    weekOf: row.weekOf,
    ptsRef: row.ptsRef,
    clientName: row.clientName,
    agentName: row.agentName,
    remit80: row.remit80,
    currency: row.currency,
    pushedToAgent: row.pushedToAgent,
    pushedAt: row.pushedToAgent ? row.pushedAt : null,
  }));
  return { items, nextCursor: rows.length > PAGE_SIZE ? items[items.length - 1].id : null };
}

/** Re-read the current selected saved line; produce bytes in memory without persistence. */
export async function downloadBookingCopy(ctx: TrpcContext, supplied: z.infer<typeof bookingCopyDownloadInput>) {
  const input = bookingCopyDownloadInput.parse(supplied);
  await verifyAdmin(ctx);
  const db = await bookingDatabase(input.bookingId);
  const rows = await db.select({
    ...copyFields,
    batchId: remittanceLines.batchId,
    returnDate: remittanceLines.returnDate,
    pax: remittanceLines.pax,
    totalIn: remittanceLines.totalIn,
    totalOut: remittanceLines.totalOut,
    sfi: remittanceLines.sfi,
    safi: remittanceLines.safi,
    ptrc: remittanceLines.ptrc,
    pts: remittanceLines.pts,
    vatFromPts: remittanceLines.vatFromPts,
    remittance: remittanceLines.remittance,
    vatFromPortal: remittanceLines.vatFromPortal,
    jlt20: remittanceLines.jlt20,
  }).from(remittanceLines)
    .innerJoin(remittanceBatches, eq(remittanceBatches.id, remittanceLines.batchId))
    .where(and(eq(remittanceLines.bookingId, input.bookingId), eq(remittanceLines.id, input.lineId)))
    .limit(1);
  await verifyAdmin(ctx);
  if (!rows.length) throw new TRPCError({
    code: "NOT_FOUND", message: "Remittance entry not found for this booking.",
  });
  const pdf = await buildBookingRemittancePdf({ bookingId: input.bookingId, ...rows[0] });
  // Rendering yields to font loading/serialization. Captured authority is not sufficient.
  await verifyAdmin(ctx);
  return {
    fileName: `jlt-remittance-booking-${input.bookingId}-line-${input.lineId}.pdf`,
    pdfBase64: pdf.toString("base64"),
  };
}
