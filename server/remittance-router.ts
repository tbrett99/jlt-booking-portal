import { approveRemittanceProcessingClaim, completeRemittancePayout, isRemittanceClaimSettled, prepareRemittanceClaim } from "./remittance-payout";
import { getOwnAgentOwnerIds } from "./own-agent-identity";
import { TRPCError } from "@trpc/server";
import { adminProcedure, protectedProcedure, router } from "./_core/trpc";
import { bookingCopiesInput, bookingCopyDownloadInput, downloadBookingCopy, getBookingCopies } from "./booking-remittance";
import { z } from "zod";
import { getDb, updateBookingStage } from "./db";
import {
  remittanceBatches,
  remittanceLines,
  bookings,
  users,
  commissionClaims,
} from "../drizzle/schema";
import { eq, and, desc, inArray, isNotNull, like, or, sql } from "drizzle-orm";
import { pushClaimStatusToOrbit } from "./orbit-sync";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function parseNum(v: string | undefined | null): number {
  if (!v) return 0;
  const n = parseFloat(String(v).replace(/,/g, "").trim());
  return isNaN(n) ? 0 : n;
}

function toDecimalStr(n: number): string {
  return n.toFixed(2);
}

// Call only after locking the parent booking. Operational ownership can change
// without changing a settled claim's financial payee.
async function resolveRemittancePayee(writer: any, booking: { id: number; agentId: number }) {
  const claims = await writer
    .select({
      id: commissionClaims.id,
      bookingId: commissionClaims.bookingId,
      agentId: commissionClaims.agentId,
      status: commissionClaims.status,
      vatAmount: commissionClaims.vatAmount,
      paidAt: commissionClaims.paidAt,
      paidById: commissionClaims.paidById,
      remittanceLineId: commissionClaims.remittanceLineId,
      agentPaymentReceivedById: commissionClaims.agentPaymentReceivedById,
      agentPaymentReceivedAt: commissionClaims.agentPaymentReceivedAt,
    })
    .from(commissionClaims)
    .where(eq(commissionClaims.bookingId, booking.id))
    .for("update");
  const claim = claims.find((c: any) => c.status === "awaiting_payment")
    ?? claims.find((c: any) => c.status === "processing")
    ?? claims.find((c: any) => c.status === "paid")
    ?? claims.find((c: any) => c.agentPaymentReceivedAt != null)
    ?? claims[0];
  const agentId = claim ? claim.agentId : booking.agentId;
  const agentRows = await writer
    .select({ name: users.name, email: users.email, commissionRatePct: users.commissionRatePct })
    .from(users)
    .where(eq(users.id, agentId))
    .limit(1);
  return {
    claim,
    agentId,
    agent: agentRows[0] ?? { name: null, email: null, commissionRatePct: 80 },
    settled: isRemittanceClaimSettled(claim),
    hasSettledClaim: claims.some((c: any) => isRemittanceClaimSettled(c)),
  };
}

type CsvRow = Record<string, string>;

// ─── Router ───────────────────────────────────────────────────────────────────

export const remittanceRouter = router({
  getBookingCopies: adminProcedure
    .input(bookingCopiesInput)
    .query(({ ctx, input }) => getBookingCopies(ctx, input)),

  downloadBookingCopy: adminProcedure
    .input(bookingCopyDownloadInput)
    .query(({ ctx, input }) => downloadBookingCopy(ctx, input)),

  // ── Upload a new batch ──────────────────────────────────────────────────────
  uploadBatch: protectedProcedure
    .input(z.object({
      name: z.string().min(1),
      weekOf: z.string(), // ISO date string
      rows: z.array(z.record(z.string(), z.string())), // raw CSV rows as key-value objects
    }))
    .mutation(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      // Normalise column names — support both old PTS format and new JLT commissions format
      // Old: Client, Booking Reference, Return Date, Total IN, Total OUT, VAT, Remittance
      // New: Client Name, Booking Ref, Return Date, Total IN, Total OUT, VAT, Remit 80%
      const normaliseRow = (r: CsvRow): CsvRow => ({
        ...r,
        "Client": r["Client"] ?? r["Client Name"] ?? "",
        "Booking Reference": r["Booking Reference"] ?? r["Booking Ref"] ?? "",
        "Return Date": r["Return Date"] ?? "",
        "Total IN": r["Total IN"] ?? "",
        "Total OUT": r["Total OUT"] ?? "",
        "VAT": r["VAT"] ?? "",
        // New CSV has Remit 80% as the agent payout; old CSV has Remittance as total
        "Remittance": r["Remittance"] ?? r["Remit 80%"] ?? "",
        "Agent": r["Agent"] ?? "",
        "Email": r["Email"] ?? "",
      });

      // Filter out the Totals row and empty rows
      const dataRows = (input.rows as CsvRow[])
        .map(normaliseRow)
        .filter(
          (r) => r["Client"]?.toLowerCase() !== "totals" && r["Booking Reference"]?.trim()
        );

      if (dataRows.length === 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "No valid rows found in CSV" });
      }

      // Create the batch record first
      const [batchResult] = await db.insert(remittanceBatches).values({
        name: input.name,
        weekOf: new Date(input.weekOf),
        uploadedById: ctx.user.id,
        totalRemittance: "0",
        totalLines: 0,
        matchedLines: 0,
        unmatchedLines: 0,
      });
      const batchId = (batchResult as any).insertId as number;

      // Process each row: match to booking, look up agent, calculate splits
      let totalRemittance = 0;
      let matchedCount = 0;
      let unmatchedCount = 0;
      let processingFlagCount = 0;
      const lineValues: (typeof remittanceLines.$inferInsert & { _bookingOwnerId?: number; _rawRemittanceAmount: number; _rawVatAmount: number })[] = [];

      for (const rawRow of dataRows) {
        const ref = (rawRow["Booking Reference"] ?? "").trim();
        const remittanceAmt = parseNum(rawRow["Remittance"]);
        totalRemittance += remittanceAmt;

        // Try to match booking: first by ptsRef, then by topdogRef (for JLT commissions CSV)
        let matchedBookingRows = await db
          .select({ id: bookings.id, agentId: bookings.agentId })
          .from(bookings)
          .where(eq(bookings.ptsRef, ref))
          .limit(1);

        if (matchedBookingRows.length === 0) {
          matchedBookingRows = await db
            .select({ id: bookings.id, agentId: bookings.agentId })
            .from(bookings)
            .where(eq(bookings.topdogRef, ref))
            .limit(1);
        }

        let bookingId: number | null = null;
        let isMatched = false;

        if (matchedBookingRows.length > 0) {
          const booking = matchedBookingRows[0];
          bookingId = booking.id;
          isMatched = true;
          matchedCount++;
        } else {
          unmatchedCount++;
        }

        // Stage the default split; matched payees and claim VAT are resolved
        // under the booking lock immediately before insertion.
        const vatAmt = parseNum(rawRow["VAT"]);
        const effectiveVat = vatAmt > 0 ? vatAmt : 0;
        const netRemittance = Math.max(0, remittanceAmt - effectiveVat);
        const agentRate = 80 / 100;
        const remit80 = parseFloat((netRemittance * agentRate).toFixed(2));
        const jlt20 = parseFloat((netRemittance * (1 - agentRate)).toFixed(2));

        lineValues.push({
          batchId,
          clientName: rawRow["Client"] ?? "",
          ptsRef: ref,
          returnDate: rawRow["Return Date"] ?? null,
          pax: rawRow["PAX"] ? parseInt(rawRow["PAX"]) || null : null,
          currency: rawRow["Currency"] ?? "GBP",
          totalIn: rawRow["Total IN"] ? toDecimalStr(parseNum(rawRow["Total IN"])) : null,
          totalOut: rawRow["Total OUT"] ? toDecimalStr(parseNum(rawRow["Total OUT"])) : null,
          sfi: rawRow["SFI"] ? toDecimalStr(parseNum(rawRow["SFI"])) : null,
          safi: rawRow["SAFI"] ? toDecimalStr(parseNum(rawRow["SAFI"])) : null,
          ptrc: rawRow["PTRC"] ? toDecimalStr(parseNum(rawRow["PTRC"])) : null,
          pts: rawRow["PTS"] ? toDecimalStr(parseNum(rawRow["PTS"])) : null,
          vatFromPts: vatAmt > 0 ? toDecimalStr(vatAmt) : null,
          remittance: toDecimalStr(remittanceAmt),
          vatFromPortal: null,
          remit80: toDecimalStr(remit80),
          jlt20: toDecimalStr(jlt20),
          bookingId,
          agentId: null,
          agentName: rawRow["Agent"]?.trim() || null,
          agentEmail: rawRow["Email"]?.trim() || null,
          isMatched,
          pushedToAgent: false,
          processingClaimId: null,
          _bookingOwnerId: matchedBookingRows[0]?.agentId,
          _rawRemittanceAmount: remittanceAmt,
          _rawVatAmount: vatAmt,
        });
      }

      // Insert all lines one by one to capture insertIds for claim linking
      for (let i = 0; i < lineValues.length; i++) {
        const { _bookingOwnerId, _rawRemittanceAmount, _rawVatAmount, ...lineVal } = lineValues[i];
        const { withCurrentBookingOwner } = await import("./booking-owner-write-guard");
        const advancePaymentRun = await withCurrentBookingOwner(db, lineVal.bookingId, _bookingOwnerId,
          async (writer) => {
            const payee = lineVal.bookingId != null
              ? await resolveRemittancePayee(writer, { id: lineVal.bookingId, agentId: _bookingOwnerId! })
              : null;
            if (payee) {
              const claimVat = payee.claim?.vatAmount;
              const portalVat = claimVat != null ? parseFloat(String(claimVat)) : null;
              const effectiveVat = portalVat !== null ? portalVat : (_rawVatAmount > 0 ? _rawVatAmount : 0);
              const netRemittance = Math.max(0, _rawRemittanceAmount - effectiveVat);
              const agentRate = (payee.agent.commissionRatePct ?? 80) / 100;
              Object.assign(lineVal, {
                agentId: payee.agentId,
                agentName: payee.agent.name ?? lineVal.agentName,
                agentEmail: payee.agent.email ?? lineVal.agentEmail,
                vatFromPortal: portalVat !== null ? toDecimalStr(portalVat) : null,
                remit80: toDecimalStr(netRemittance * agentRate),
                jlt20: toDecimalStr(netRemittance * (1 - agentRate)),
                processingClaimId: payee.claim?.status === "processing" ? payee.claim.id : null,
              });
              if (lineVal.processingClaimId) processingFlagCount++;
            }
            const [lineResult] = await writer.insert(remittanceLines).values(lineVal);
            // Upload prepares only an existing eligible awaiting claim. Preserve
            // recorded processing evidence and VAT; missing/held/settled claims do not advance.
            const advance = !!lineVal.bookingId && !!lineVal.isMatched
              && !lineVal.processingClaimId && !payee?.hasSettledClaim
              && await prepareRemittanceClaim(writer, payee?.claim, lineVal.bookingId!, (lineResult as any).insertId, ctx.user.id);
            return advance;
          });
        if (advancePaymentRun && lineVal.bookingId) {
          // Notify Orbit (fire-and-forget)
          pushClaimStatusToOrbit(lineVal.bookingId).catch(() => {});
        }
      }

      // Update batch summary
      await db
        .update(remittanceBatches)
        .set({
          totalRemittance: toDecimalStr(totalRemittance),
          totalLines: dataRows.length,
          matchedLines: matchedCount,
          unmatchedLines: unmatchedCount,
        })
        .where(eq(remittanceBatches.id, batchId));

      return { batchId, totalLines: dataRows.length, matchedCount, unmatchedCount, processingFlagCount };
    }),

  // ── List all batches ────────────────────────────────────────────────────────
  getBatches: protectedProcedure.query(async ({ ctx }) => {
    if (!["admin", "super_admin"].includes(ctx.user.role)) {
      throw new TRPCError({ code: "FORBIDDEN" });
    }
    const db = await getDb();
    if (!db) return [];
    const batches = await db
      .select()
      .from(remittanceBatches)
      .orderBy(remittanceBatches.weekOf);
    return batches.reverse();
  }),

  // ── Get lines for Janine's View ─────────────────────────────────────────────
  getJaninesView: protectedProcedure
    .input(z.object({ batchId: z.number().optional() }))
    .query(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) return [];

      const lines = input.batchId
        ? await db.select().from(remittanceLines).where(eq(remittanceLines.batchId, input.batchId))
        : await db.select().from(remittanceLines);

      const sortedLines = [...lines].sort((a, b) =>
        (a.agentName ?? "").localeCompare(b.agentName ?? "") ||
        (a.clientName ?? "").localeCompare(b.clientName ?? "")
      );

      // Attach batch names
      const batchIds = Array.from(new Set(sortedLines.map((l) => l.batchId)));
      const batches = batchIds.length > 0
        ? await db.select({ id: remittanceBatches.id, name: remittanceBatches.name, weekOf: remittanceBatches.weekOf })
            .from(remittanceBatches)
            .where(inArray(remittanceBatches.id, batchIds))
        : [];
      const batchMap: Record<number, { name: string; weekOf: Date | null }> = {};
      for (const b of batches) batchMap[b.id] = { name: b.name, weekOf: b.weekOf };

      // Attach bookingType from commission_claims for matched lines
      const matchedBookingIds = sortedLines.filter((l) => l.bookingId).map((l) => l.bookingId as number);
      const claimRows = matchedBookingIds.length > 0
        ? await db
            .select({ bookingId: commissionClaims.bookingId, bookingType: commissionClaims.bookingType, status: commissionClaims.status })
            .from(commissionClaims)
            .where(inArray(commissionClaims.bookingId, matchedBookingIds))
        : [];
      const claimMap: Record<number, { bookingType: string; status: string }> = {};
      for (const c of claimRows) claimMap[c.bookingId] = { bookingType: c.bookingType, status: c.status };

      const result = sortedLines.map((l) => ({
        ...l,
        batchName: batchMap[l.batchId]?.name ?? "",
        weekOf: batchMap[l.batchId]?.weekOf ?? null,
        bookingType: l.bookingId ? (claimMap[l.bookingId]?.bookingType ?? null) : null,
        claimStatus: l.bookingId ? (claimMap[l.bookingId]?.status ?? null) : null,
      }));
      return result;
    }),

  // ── Pushed remittances: paginated and searchable ──────────────────────────
  getPushedLines: protectedProcedure
    .input(z.object({
      batchId: z.number().int().positive().optional(),
      search: z.string().trim().max(100).optional(),
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(10).max(100).default(50),
    }))
    .query(async ({ ctx, input }) => {
      if (!['admin', 'super_admin'].includes(ctx.user.role)) {
        throw new TRPCError({ code: 'FORBIDDEN' });
      }
      const db = await getDb();
      if (!db) return { lines: [], total: 0, page: input.page, pageSize: input.pageSize, totalPages: 1 };

      const filters = [eq(remittanceLines.pushedToAgent, true)];
      if (input.batchId) filters.push(eq(remittanceLines.batchId, input.batchId));
      if (input.search) {
        const pattern = `%${input.search}%`;
        const searchFilter = or(
          like(remittanceLines.ptsRef, pattern),
          like(remittanceLines.clientName, pattern),
        );
        if (searchFilter) filters.push(searchFilter);
      }
      const whereClause = and(...filters);
      const totalRows = await db
        .select({ total: sql<number>`count(*)` })
        .from(remittanceLines)
        .where(whereClause);
      const total = Number(totalRows[0]?.total ?? 0);
      const totalPages = Math.max(1, Math.ceil(total / input.pageSize));
      const page = Math.min(input.page, totalPages);
      const offset = (page - 1) * input.pageSize;
      const lines = await db
        .select({
          id: remittanceLines.id,
          batchId: remittanceLines.batchId,
          batchName: remittanceBatches.name,
          weekOf: remittanceBatches.weekOf,
          clientName: remittanceLines.clientName,
          ptsRef: remittanceLines.ptsRef,
          agentName: remittanceLines.agentName,
          remit80: remittanceLines.remit80,
          pushedAt: remittanceLines.pushedAt,
        })
        .from(remittanceLines)
        .leftJoin(remittanceBatches, eq(remittanceBatches.id, remittanceLines.batchId))
        .where(whereClause)
        .orderBy(desc(remittanceLines.pushedAt), desc(remittanceLines.id))
        .limit(input.pageSize)
        .offset(offset);

      return { lines, total, page, pageSize: input.pageSize, totalPages };
    }),

  // ── Get Agent View (matched lines grouped by agent) ─────────────────────────
  getAgentView: protectedProcedure
    .input(z.object({ batchId: z.number().optional() }))
    .query(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) return [];

      const lines = input.batchId
        ? await db.select().from(remittanceLines).where(
            and(eq(remittanceLines.batchId, input.batchId), eq(remittanceLines.isMatched, true))
          )
        : await db.select().from(remittanceLines).where(eq(remittanceLines.isMatched, true));

      // Attach batch names
      const batchIds = Array.from(new Set(lines.map((l) => l.batchId)));
      const batches = batchIds.length > 0
        ? await db.select({ id: remittanceBatches.id, name: remittanceBatches.name, weekOf: remittanceBatches.weekOf })
            .from(remittanceBatches)
            .where(inArray(remittanceBatches.id, batchIds))
        : [];
      const batchMap: Record<number, { name: string; weekOf: Date | null }> = {};
      for (const b of batches) batchMap[b.id] = { name: b.name, weekOf: b.weekOf };

      // Group by agent
      const agentMap: Record<string, {
        agentId: number | null;
        agentName: string;
        agentEmail: string;
        totalRemit80: number;
        bankAccountName: string | null;
        bankSortCode: string | null;
        bankAccountNumber: string | null;
        lines: Array<typeof lines[0] & { batchName: string; weekOf: Date | null }>;
      }> = {};

      for (const line of lines) {
        const key = line.agentEmail ?? line.agentName ?? "unknown";
        if (!agentMap[key]) {
          agentMap[key] = {
            agentId: line.agentId,
            agentName: line.agentName ?? "Unknown Agent",
            agentEmail: line.agentEmail ?? "",
            totalRemit80: 0,
            bankAccountName: null,
            bankSortCode: null,
            bankAccountNumber: null,
            lines: [],
          };
        }
        agentMap[key].totalRemit80 = parseFloat(
          (agentMap[key].totalRemit80 + parseFloat(line.remit80 ?? "0")).toFixed(2)
        );
        agentMap[key].lines.push({
          ...line,
          batchName: batchMap[line.batchId]?.name ?? "",
          weekOf: batchMap[line.batchId]?.weekOf ?? null,
        });
      }

      // Fetch and decrypt bank details for all matched agents
      const agentEntries = Object.values(agentMap);
      const agentUserIds = agentEntries.map((a) => a.agentId).filter((id): id is number => id !== null);
      if (agentUserIds.length > 0) {
        const { agentCrmProfiles } = await import("../drizzle/schema");
        const { inArray: inArrayOp } = await import("drizzle-orm");
        const { decryptAgentBankDetails } = await import("./agent-crm-db");
        const profiles = await db
          .select({ userId: agentCrmProfiles.userId, bankAccountName: agentCrmProfiles.bankAccountName, bankSortCode: agentCrmProfiles.bankSortCode, bankAccountNumber: agentCrmProfiles.bankAccountNumber })
          .from(agentCrmProfiles)
          .where(inArrayOp(agentCrmProfiles.userId, agentUserIds));
        const bankMap = new Map<number, { bankAccountName: string | null; bankSortCode: string | null; bankAccountNumber: string | null }>();
        for (const p of profiles) {
          const dec = await decryptAgentBankDetails(p as any);
          bankMap.set(p.userId, { bankAccountName: dec.bankAccountName ?? null, bankSortCode: dec.bankSortCode ?? null, bankAccountNumber: dec.bankAccountNumber ?? null });
        }
        for (const agent of agentEntries) {
          if (agent.agentId !== null && bankMap.has(agent.agentId)) {
            const b = bankMap.get(agent.agentId)!;
            agent.bankAccountName = b.bankAccountName;
            agent.bankSortCode = b.bankSortCode;
            agent.bankAccountNumber = b.bankAccountNumber;
          }
        }
      }

      return Object.values(agentMap).sort((a, b) => a.agentName.localeCompare(b.agentName));
    }),

  // ── Get lines flagged as 'Needs Review' (processing claim) ─────────────────
  getNeedsReview: protectedProcedure
    .input(z.object({ batchId: z.number().optional() }))
    .query(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) return [];

      const lines = input.batchId
        ? await db.select().from(remittanceLines).where(
            and(
              eq(remittanceLines.batchId, input.batchId),
              isNotNull(remittanceLines.processingClaimId)
            )
          )
        : await db.select().from(remittanceLines).where(
            isNotNull(remittanceLines.processingClaimId)
          );

      if (lines.length === 0) return [];

      // Attach batch names
      const batchIds = Array.from(new Set(lines.map((l) => l.batchId)));
      const batches = batchIds.length > 0
        ? await db.select({ id: remittanceBatches.id, name: remittanceBatches.name, weekOf: remittanceBatches.weekOf })
            .from(remittanceBatches)
            .where(inArray(remittanceBatches.id, batchIds))
        : [];
      const batchMap: Record<number, { name: string; weekOf: Date | null }> = {};
      for (const b of batches) batchMap[b.id] = { name: b.name, weekOf: b.weekOf };

      // Attach claim details
      const claimIds = lines.map((l) => l.processingClaimId as number);
      const claims = claimIds.length > 0
        ? await db
            .select({
              id: commissionClaims.id,
              bookingId: commissionClaims.bookingId,
              status: commissionClaims.status,
              bookingType: commissionClaims.bookingType,
              claimedAt: commissionClaims.claimedAt,
            })
            .from(commissionClaims)
            .where(inArray(commissionClaims.id, claimIds))
        : [];
      const claimMap: Record<number, typeof claims[0]> = {};
      for (const c of claims) claimMap[c.id] = c;

      return lines.map((l) => ({
        ...l,
        batchName: batchMap[l.batchId]?.name ?? "",
        weekOf: batchMap[l.batchId]?.weekOf ?? null,
        claim: l.processingClaimId ? (claimMap[l.processingClaimId] ?? null) : null,
      }));
    }),

  // ── Approve a processing-flagged line: advance claim into the payment run ──
  approveProcessingClaim: protectedProcedure
    .input(z.object({ lineId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      return approveRemittanceProcessingClaim(db, input.lineId, ctx.user.id);
    }),

  // ── Update admin notes on a line ────────────────────────────────────────────
  updateLineNotes: protectedProcedure
    .input(z.object({ lineId: z.number(), notes: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db
        .update(remittanceLines)
        .set({ adminNotes: input.notes })
        .where(eq(remittanceLines.id, input.lineId));
      return { ok: true };
    }),

  // ── Update VAT on a line and recalculate 80/20 split ─────────────────────────
  updateLineVat: protectedProcedure
    .input(z.object({ lineId: z.number(), vat: z.number().nullable() }))
    .mutation(async ({ ctx, input }) => {
      if (!['admin', 'super_admin'].includes(ctx.user.role)) {
        throw new TRPCError({ code: 'FORBIDDEN' });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });

      const lineRows = await db
        .select({ remittance: remittanceLines.remittance, vatFromPts: remittanceLines.vatFromPts, agentId: remittanceLines.agentId })
        .from(remittanceLines)
        .where(eq(remittanceLines.id, input.lineId))
        .limit(1);
      if (lineRows.length === 0) throw new TRPCError({ code: 'NOT_FOUND' });

      // Look up agent commission rate
      let agentCommissionRate = 80;
      if (lineRows[0].agentId) {
        const agentRateRows = await db
          .select({ commissionRatePct: users.commissionRatePct })
          .from(users)
          .where(eq(users.id, lineRows[0].agentId))
          .limit(1);
        if (agentRateRows.length > 0) agentCommissionRate = agentRateRows[0].commissionRatePct ?? 80;
      }

      const remittanceAmt = parseNum(lineRows[0].remittance);
      const vatPts = lineRows[0].vatFromPts ? parseNum(lineRows[0].vatFromPts) : 0;
      const effectiveVat = input.vat !== null ? input.vat : vatPts;
      const netRemittance = Math.max(0, remittanceAmt - effectiveVat);
      const agentRate = agentCommissionRate / 100;
      const remit80 = (netRemittance * agentRate).toFixed(2);
      const jlt20 = (netRemittance * (1 - agentRate)).toFixed(2);

      await db
        .update(remittanceLines)
        .set({
          vatFromPortal: input.vat !== null ? input.vat.toFixed(2) : null,
          remit80,
          jlt20,
        })
        .where(eq(remittanceLines.id, input.lineId));

      return { ok: true, remit80: parseFloat(remit80), jlt20: parseFloat(jlt20) };
    }),

  // ── Manually match an unmatched line to a booking ───────────────────────────
  matchLine: protectedProcedure
    .input(z.object({ lineId: z.number(), bookingId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const bookingRows = await db
        .select({ id: bookings.id, agentId: bookings.agentId })
        .from(bookings)
        .where(eq(bookings.id, input.bookingId))
        .limit(1);
      if (bookingRows.length === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      }
      const booking = bookingRows[0];
      const { withCurrentBookingOwner } = await import("./booking-owner-write-guard");
      const { processingClaimId, advancePaymentRun, unchanged } = await withCurrentBookingOwner(
        db, booking.id, booking.agentId, async (writer) => {
          const payee = await resolveRemittancePayee(writer, booking);
          const [line] = await writer
            .select()
            .from(remittanceLines)
            .where(eq(remittanceLines.id, input.lineId))
            .limit(1)
            .for("update");
          if (!line) throw new TRPCError({ code: "NOT_FOUND", message: "Line not found" });
          // This endpoint matches unmatched lines, not historical payments to a
          // different booking. Never rewrite a settled line's payee or amounts.
          if (line.bookingId != null && line.bookingId !== booking.id) {
            throw new TRPCError({ code: "CONFLICT", message: "Line is already matched to another booking" });
          }
          if (line.pushedToAgent || line.pushedAt != null
            || (line.bookingId === booking.id && (payee.hasSettledClaim
              || (payee.claim?.status === "awaiting_payment" && payee.claim.remittanceLineId === line.id)
              || (payee.claim?.status === "processing" && line.processingClaimId === payee.claim.id)))) {
            return { processingClaimId: line.processingClaimId, advancePaymentRun: false, unchanged: true };
          }
          const processingClaimId = payee.claim?.status === "processing" ? payee.claim.id : null;
          const claimVat = payee.claim?.vatAmount;
          // Preserve admin-entered VAT if the selected claim has none.
          const vatFromPortal = claimVat != null ? parseFloat(String(claimVat)).toFixed(2) : line.vatFromPortal;
          const remittanceAmt = parseNum(line.remittance);
          const vatPortal = vatFromPortal !== null ? parseFloat(vatFromPortal) : null;
          const vatPts = line.vatFromPts ? parseNum(line.vatFromPts) : 0;
          const effectiveVat = vatPortal !== null ? vatPortal : vatPts;
          const netRemittance = Math.max(0, remittanceAmt - effectiveVat);
          const matchLineAgentRate = (payee.agent.commissionRatePct ?? 80) / 100;
          const recalcRemit80 = netRemittance > 0 ? (netRemittance * matchLineAgentRate).toFixed(2) : undefined;
          const recalcJlt20 = netRemittance > 0 ? (netRemittance * (1 - matchLineAgentRate)).toFixed(2) : undefined;

          await writer
            .update(remittanceLines)
            .set({
              bookingId: booking.id,
              agentId: payee.agentId,
              agentName: payee.agent.name ?? null,
              agentEmail: payee.agent.email ?? null,
              isMatched: true,
              processingClaimId,
              vatFromPortal,
              ...(recalcRemit80 !== undefined ? { remit80: recalcRemit80, jlt20: recalcJlt20 } : {}),
            })
            .where(eq(remittanceLines.id, input.lineId));

          const advancePaymentRun = !processingClaimId && !payee.hasSettledClaim
            && await prepareRemittanceClaim(writer, payee.claim, booking.id, input.lineId, ctx.user.id);
          return { processingClaimId, advancePaymentRun, unchanged: false };
        });
      if (unchanged) return { ok: true, needsReview: processingClaimId != null };

      // Link the remittance without treating it as agent payment receipt.
      if (advancePaymentRun) {
        // Notify Orbit (fire-and-forget)
        pushClaimStatusToOrbit(booking.id).catch(() => {});
      }

      // Update batch counts
      const lineRows = await db
        .select({ batchId: remittanceLines.batchId })
        .from(remittanceLines)
        .where(eq(remittanceLines.id, input.lineId))
        .limit(1);
      if (lineRows.length > 0) {
        const batchId = lineRows[0].batchId;
        const allLines = await db
          .select({ isMatched: remittanceLines.isMatched })
          .from(remittanceLines)
          .where(eq(remittanceLines.batchId, batchId));
        const matched = allLines.filter((l) => l.isMatched).length;
        await db
          .update(remittanceBatches)
          .set({ matchedLines: matched, unmatchedLines: allLines.length - matched })
          .where(eq(remittanceBatches.id, batchId));
      }

      return { ok: true, needsReview: processingClaimId !== null };
    }),

  // ── Push remittances to agents ──────────────────────────────────────────────
  pushToAgents: protectedProcedure
    .input(z.object({ batchId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      return completeRemittancePayout(db, input.batchId, ctx.user.id);
    }),

  // ── Agent: get my remittances ───────────────────────────────────────────────
  getMyRemittances: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    const ownerIds = await getOwnAgentOwnerIds(ctx.user);

    const lines = await db
      .select()
      .from(remittanceLines)
      .where(
        and(
          inArray(remittanceLines.agentId, ownerIds),
          eq(remittanceLines.pushedToAgent, true)
        )
      );

    const sortedLines = [...lines].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    const batchIds = Array.from(new Set(sortedLines.map((l) => l.batchId)));
    const batches = batchIds.length > 0
      ? await db.select({ id: remittanceBatches.id, name: remittanceBatches.name, weekOf: remittanceBatches.weekOf })
          .from(remittanceBatches)
          .where(inArray(remittanceBatches.id, batchIds))
      : [];
    const batchMap: Record<number, { name: string; weekOf: Date | null }> = {};
    for (const b of batches) batchMap[b.id] = { name: b.name, weekOf: b.weekOf };

    return sortedLines.map((l) => ({
      ...l,
      batchName: batchMap[l.batchId]?.name ?? "",
      weekOf: batchMap[l.batchId]?.weekOf ?? null,
    }));
  }),

  // ── Legacy alias: same staff payout completion as Push to agents ───────────
  markBatchPaid: protectedProcedure
    .input(z.object({ batchId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      if (!['admin', 'super_admin'].includes(ctx.user.role)) {
        throw new TRPCError({ code: 'FORBIDDEN' });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });

      const result = await completeRemittancePayout(db, input.batchId, ctx.user.id);
      return { ...result, processedCount: result.paidCount, pushedCount: result.pushed };
    }),

  // ── Delete a batch (super_admin only) ───────────────────────────────────────
  deleteBatch: protectedProcedure
    .input(z.object({ batchId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.role !== "admin" && ctx.user.role !== "super_admin") {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.delete(remittanceLines).where(eq(remittanceLines.batchId, input.batchId));
      await db.delete(remittanceBatches).where(eq(remittanceBatches.id, input.batchId));
      return { ok: true };
    }),
});
