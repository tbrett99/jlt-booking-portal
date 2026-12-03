import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, eq, desc, asc, count, inArray } from "drizzle-orm";
import { FLIGHT_REQUEST_SUPPLIERS } from "../shared/flight-request-suppliers";
import { router, protectedProcedure, adminProcedure } from "./_core/trpc";
import { getDb, getBookingById } from "./db";
import { flightRequests, flightRequestActions, bookings, users } from "../drizzle/schema";
import { createInAppNotification, createNote } from "./db";
import { sendNotificationEmail } from "./email";
import { getBookingActorScope, assertBookingActorAccess, withBookingActorWrite } from "./business-staff-booking-scope";
import { appendStaffWorkEvent, withWorkTransaction, lockWorkRequest, insertedAuditId, flightAuditAction, flightWorkEventType, type WorkActor, type WorkMetadata } from "./staff-work-ledger";

async function logFlightRequestAction(
  db: any,
  data: {
    flightRequestId: number;
    bookingId: number;
    action: string;
    previousStatus?: string | null;
    newStatus?: string | null;
    performedById?: number | null;
    details?: string | null;
    actor: WorkActor;
    metadata?: WorkMetadata;
  },
) {
  const row = await lockWorkRequest(db, flightRequests, data.flightRequestId, data.bookingId);
  const now = new Date();
  const sourceEventId = insertedAuditId(await db.insert(flightRequestActions).values({
    flightRequestId: data.flightRequestId,
    bookingId: data.bookingId,
    action: data.action,
    previousStatus: data.previousStatus ?? null,
    newStatus: data.newStatus ?? null,
    performedById: data.performedById ?? null,
    details: data.details ?? null,
    createdAt: now,
  }));
  await appendStaffWorkEvent(db, { domain: "flight", requestId: data.flightRequestId, bookingId: data.bookingId,
    eventType: flightWorkEventType(data.action), beforeStatus: data.previousStatus, afterStatus: data.newStatus,
    actor: data.actor, occurredAt: now, receivedAt: row.createdAt, requestType: row.requestType,
    sourceEventId, metadata: data.metadata });
}

export const flightRequestsRouter = router({
  // ─── Agent: create a new flight request ──────────────────────────────────
  create: protectedProcedure
    .input(
      z.object({
        bookingId: z.number(),
        requestType: z.enum(["ticketing", "cancellation", "both"]),
        supplier: z.enum(FLIGHT_REQUEST_SUPPLIERS),
        // Ticketing fields (also used as the primary set for single-type requests)
        pnr: z.string().min(1).max(50),
        departureDate: z.date(),
        ticketingDeadline: z.date(),
        // Flight cost fields
        flightCost: z.number().min(0).optional(),
        // Cancellation-specific fields (required when requestType = 'both')
        cancellationPnr: z.string().max(50).optional(),
        cancellationDepartureDate: z.date().optional(),
        cancellationTicketingDeadline: z.date().optional(),
        cancellationFlightCost: z.number().min(0).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Verify the booking belongs to this agent (or user is admin)
      const [booking] = await db
        .select()
        .from(bookings)
        .where(eq(bookings.id, input.bookingId));
      if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
      await assertBookingActorAccess(ctx, booking, "operate");
      if (input.requestType === "both") {
        if (!input.cancellationPnr || !input.cancellationDepartureDate || !input.cancellationTicketingDeadline) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Cancellation PNR, departure date and ticketing deadline are required when request type is Both." });
        }
      }
      return withBookingActorWrite(ctx, input.bookingId, async (writer) => {
      return withWorkTransaction(db, writer, async connection => {
      const [current] = await connection.select().from(bookings)
        .where(eq(bookings.id, input.bookingId)).limit(1).for("update");
      if (!current) throw new TRPCError({ code: "NOT_FOUND" });
      await assertBookingActorAccess(ctx, current, "operate");
      const result = await connection.insert(flightRequests).values({
        bookingId: input.bookingId,
        agentId: current.agentId,
        requestType: input.requestType,
        supplier: input.supplier,
        pnr: input.pnr,
        departureDate: input.departureDate,
        ticketingDeadline: input.ticketingDeadline,
        flightCost: input.flightCost != null ? String(input.flightCost) : null,
        cancellationPnr: input.cancellationPnr ?? null,
        cancellationDepartureDate: input.cancellationDepartureDate ?? null,
        cancellationTicketingDeadline: input.cancellationTicketingDeadline ?? null,
        cancellationFlightCost: input.cancellationFlightCost != null ? String(input.cancellationFlightCost) : null,
        status: "pending",
        invoiceAddedToPts: false,
      });
      const insertId = (result as any)[0]?.insertId ?? (result as any).insertId;
      await logFlightRequestAction(connection, {
        flightRequestId: Number(insertId),
        bookingId: input.bookingId,
        action: "submitted",
        newStatus: "pending",
        performedById: ctx.user.id,
        actor: ctx.user,
        details: `Flight ${input.requestType} request submitted.`,
      });
      const [created] = await connection
        .select()
        .from(flightRequests)
        .where(eq(flightRequests.id, insertId));
      return created;
      });
      }, "operate", { operation: "flight_request_create" });
    }),

  // ─── Agent: list their own flight requests ───────────────────────────────
  myRequests: protectedProcedure.query(async ({ ctx }) => {
    const scope = await getBookingActorScope(ctx);
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const rows = await db
      .select({
        id: flightRequests.id,
        bookingId: flightRequests.bookingId,
        requestType: flightRequests.requestType,
        supplier: flightRequests.supplier,
        pnr: flightRequests.pnr,
        departureDate: flightRequests.departureDate,
        ticketingDeadline: flightRequests.ticketingDeadline,
        cancellationPnr: flightRequests.cancellationPnr,
        cancellationDepartureDate: flightRequests.cancellationDepartureDate,
        cancellationTicketingDeadline: flightRequests.cancellationTicketingDeadline,
        status: flightRequests.status,
        cancellationStatus: flightRequests.cancellationStatus,
        invoiceAddedToPts: flightRequests.invoiceAddedToPts,
        queryMessage: flightRequests.queryMessage,
        flightCost: flightRequests.flightCost,
        priceIncreaseAmount: flightRequests.priceIncreaseAmount,
        priceIncreaseNote: flightRequests.priceIncreaseNote,
        priceIncreaseNotifiedAt: flightRequests.priceIncreaseNotifiedAt,
        priceIncreaseAcceptedAt: flightRequests.priceIncreaseAcceptedAt,
        priceIncreaseDeclinedAt: flightRequests.priceIncreaseDeclinedAt,
        createdAt: flightRequests.createdAt,
        updatedAt: flightRequests.updatedAt,
        clientName: bookings.clientName,
        ptsRef: bookings.ptsRef,
        topdogRef: bookings.topdogRef,
        currentStage: bookings.currentStage,
      })
      .from(flightRequests)
      .innerJoin(bookings, eq(flightRequests.bookingId, bookings.id))
      .where(and(eq(flightRequests.agentId, scope.ownerUserId), eq(bookings.agentId, scope.ownerUserId), scope.managed ? eq(bookings.isPersonalBooking, false) : undefined))
      .orderBy(desc(flightRequests.createdAt));
    return rows;
  }),

  // ─── Agent: list requests for a specific booking ─────────────────────────
  byBooking: protectedProcedure
    .input(z.object({ bookingId: z.number() }))
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [booking] = await db
        .select()
        .from(bookings)
        .where(eq(bookings.id, input.bookingId));
      if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
      await assertBookingActorAccess(ctx, booking);
      return db
        .select()
        .from(flightRequests)
        .where(and(eq(flightRequests.bookingId, input.bookingId), eq(flightRequests.agentId, booking.agentId)))
        .orderBy(desc(flightRequests.createdAt));
    }),

  // ─── Admin: list all flight requests ────────────────────────────────────
  adminList: adminProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const agentAlias = users;
    const rows = await db
      .select({
        id: flightRequests.id,
        bookingId: flightRequests.bookingId,
        requestType: flightRequests.requestType,
        supplier: flightRequests.supplier,
        pnr: flightRequests.pnr,
        departureDate: flightRequests.departureDate,
        ticketingDeadline: flightRequests.ticketingDeadline,
        flightCost: flightRequests.flightCost,
        cancellationPnr: flightRequests.cancellationPnr,
        cancellationDepartureDate: flightRequests.cancellationDepartureDate,
        cancellationTicketingDeadline: flightRequests.cancellationTicketingDeadline,
        cancellationFlightCost: flightRequests.cancellationFlightCost,
        status: flightRequests.status,
        cancellationStatus: flightRequests.cancellationStatus,
        invoiceAddedToPts: flightRequests.invoiceAddedToPts,
        queryMessage: flightRequests.queryMessage,
        createdAt: flightRequests.createdAt,
        updatedAt: flightRequests.updatedAt,
        clientName: bookings.clientName,
        ptsRef: bookings.ptsRef,
        topdogRef: bookings.topdogRef,
        currentStage: bookings.currentStage,
        agentId: flightRequests.agentId,
        agentName: agentAlias.name,
        agentEmail: agentAlias.email,
      })
      .from(flightRequests)
      .innerJoin(bookings, eq(flightRequests.bookingId, bookings.id))
      .innerJoin(agentAlias, eq(flightRequests.agentId, agentAlias.id))
      .orderBy(asc(flightRequests.createdAt)); // oldest first
    if (rows.length === 0) return rows;

    const requestIds = rows.map((row) => row.id);
    const auditRows = await db
      .select({
        id: flightRequestActions.id,
        flightRequestId: flightRequestActions.flightRequestId,
        action: flightRequestActions.action,
        previousStatus: flightRequestActions.previousStatus,
        newStatus: flightRequestActions.newStatus,
        performedById: flightRequestActions.performedById,
        details: flightRequestActions.details,
        createdAt: flightRequestActions.createdAt,
      })
      .from(flightRequestActions)
      .where(inArray(flightRequestActions.flightRequestId, requestIds))
      .orderBy(desc(flightRequestActions.createdAt));
    const performerIds = Array.from(new Set(auditRows.map((row) => row.performedById).filter((id): id is number => id != null)));
    const performers = performerIds.length > 0
      ? await db.select({ id: users.id, name: users.name, email: users.email, role: users.role }).from(users).where(inArray(users.id, performerIds))
      : [];
    const performerById = new Map(performers.map((user) => [user.id, user]));
    const actionsByRequest = new Map<number, Array<typeof auditRows[number] & { performedByName: string | null; performedByEmail: string | null; performedByRole: string | null }>>();
    for (const action of auditRows) {
      const list = actionsByRequest.get(action.flightRequestId) ?? [];
      const performer = action.performedById ? performerById.get(action.performedById) : null;
      list.push({
        ...action,
        performedByName: performer?.name ?? null,
        performedByEmail: performer?.email ?? null,
        performedByRole: performer?.role ?? null,
      });
      actionsByRequest.set(action.flightRequestId, list);
    }
    return rows.map((row) => ({ ...row, actionHistory: actionsByRequest.get(row.id) ?? [] }));
  }),

  // ─── Admin: count pending flight requests (for dashboard) ───────────────
  pendingCount: adminProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [row] = await db
      .select({ count: count() })
      .from(flightRequests)
      .where(eq(flightRequests.status, "pending"));
    return (row?.count as number) ?? 0;
  }),

  // ─── Admin: update status ────────────────────────────────────────────────
  updateStatus: adminProcedure
    .input(
      z.object({
        id: z.number(),
        // For 'both' requests, 'status' = ticketing status, 'cancellationStatus' = cancellation status
        status: z.enum(["pending", "ticketed", "cancelled", "query", "completed"]).optional(),
        cancellationStatus: z.enum(["pending", "cancelled"]).optional(),
        queryMessage: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [req] = await db
        .select({
          id: flightRequests.id,
          agentId: flightRequests.agentId,
          bookingId: flightRequests.bookingId,
          pnr: flightRequests.pnr,
          cancellationPnr: flightRequests.cancellationPnr,
          requestType: flightRequests.requestType,
          status: flightRequests.status,
          cancellationStatus: flightRequests.cancellationStatus,
          clientName: bookings.clientName,
          agentName: users.name,
          agentEmail: users.email,
        })
        .from(flightRequests)
        .innerJoin(bookings, eq(flightRequests.bookingId, bookings.id))
        .innerJoin(users, eq(flightRequests.agentId, users.id))
        .where(eq(flightRequests.id, input.id));
      if (!req) throw new TRPCError({ code: "NOT_FOUND" });

      if (input.status === "query" && !input.queryMessage?.trim()) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "A message is required when setting status to Query." });
      }

      await db.transaction(async tx => {
      const current = await lockWorkRequest(tx, flightRequests, input.id, req.bookingId);
      const statusChanged = input.status !== undefined && input.status !== current.status;
      // Query sends intentionally notify/write a booking message even when text repeats.
      const queryPerformed = input.status === "query";
      const cancellationChanged = input.cancellationStatus !== undefined && input.cancellationStatus !== current.cancellationStatus;
      // Build the update object — only update fields that were provided
      const updateFields: Record<string, unknown> = {};
      if (statusChanged || queryPerformed) {
        updateFields.status = input.status;
        if (input.status === "query") {
          updateFields.queryMessage = input.queryMessage?.trim();
        } else {
          updateFields.queryMessage = null;
        }
      }
      if (cancellationChanged) {
        updateFields.cancellationStatus = input.cancellationStatus;
      }

      if (Object.keys(updateFields).length > 0) {
        await tx
          .update(flightRequests)
          .set(updateFields)
          .where(eq(flightRequests.id, input.id));
      }

      if ((statusChanged || queryPerformed) && input.status !== undefined) {
        const action = flightAuditAction(current.status, input.status);
        await logFlightRequestAction(tx, {
          flightRequestId: req.id,
          bookingId: req.bookingId,
          action,
          previousStatus: current.status,
          newStatus: input.status,
          performedById: ctx.user.id,
          actor: ctx.user,
          // This is the whole request's status, including cancellation-only Mark Complete.
          // Only the separate cancellationStatus branch is a secondary component action.
          details: input.status === "query" ? input.queryMessage?.trim() ?? null : null,
        });
      }
      if (cancellationChanged) {
        await logFlightRequestAction(tx, {
          flightRequestId: req.id,
          bookingId: req.bookingId,
          action: input.cancellationStatus === "cancelled" ? "cancellation_completed" : "cancellation_reopened",
          previousStatus: current.cancellationStatus,
          newStatus: input.cancellationStatus,
          performedById: ctx.user.id,
          actor: ctx.user,
          metadata: { component: "cancellation" },
        });
      }
      });

      // Notify agent based on what changed
      const notifications: string[] = [];
      if (input.status === "ticketed") {
        notifications.push(`Your ticketing request for "${req.clientName}" (PNR: ${req.pnr}) has been ticketed.`);
      } else if (input.status === "cancelled" && req.requestType !== "both") {
        notifications.push(`Your cancellation request for "${req.clientName}" (PNR: ${req.pnr}) has been cancelled.`);
      } else if (input.status === "query") {
        notifications.push(`Admin has a query on your flight request for "${req.clientName}" (PNR: ${req.pnr}): ${input.queryMessage}`);
      }
      if (input.cancellationStatus === "cancelled" && req.requestType === "both") {
        const cancelPnr = req.cancellationPnr ?? req.pnr;
        notifications.push(`Your cancellation request for "${req.clientName}" (PNR: ${cancelPnr}) has been cancelled.`);
      }

      for (const notifMessage of notifications) {
        await createInAppNotification({
          userId: req.agentId,
          bookingId: req.bookingId,
          message: notifMessage,
          linkUrl: `/bookings/${req.bookingId}`,
        });
        if (req.agentEmail) {
          await sendNotificationEmail({
            triggerKey: "flight_request_update",
            toEmail: req.agentEmail,
            toName: req.agentName ?? "Agent",
            userId: req.agentId,
            variables: {
              clientName: req.clientName,
              pnr: req.pnr,
              requestType: req.requestType === "both" ? "Ticketing & Cancellation" : req.requestType,
              status: input.status ?? input.cancellationStatus ?? "",
              message: input.queryMessage ?? "",
            },
            bookingId: req.bookingId,
          });
        }
      }

      // If this is a query, write the message as a shared note on the booking (visible in Messages tab)
      if (input.status === "query" && input.queryMessage?.trim() && req.bookingId) {
        await createNote({
          bookingId: req.bookingId,
          authorId: ctx.user.id,
          content: `[Flight Query] ${input.queryMessage.trim()}`,
          isInternal: false,
        });
      }

      const [updated] = await db
        .select()
        .from(flightRequests)
        .where(eq(flightRequests.id, input.id));
      return updated;
    }),

  // ─── Admin: notify agent of a price increase ──────────────────────────────
  notifyPriceIncrease: adminProcedure
    .input(
      z.object({
        id: z.number(),
        newPrice: z.number().min(0),        // new total flight cost quoted by supplier
        note: z.string().optional(),        // optional context note for the agent
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [req] = await db
        .select({
          id: flightRequests.id,
          agentId: flightRequests.agentId,
          bookingId: flightRequests.bookingId,
          pnr: flightRequests.pnr,
          flightCost: flightRequests.flightCost,
          status: flightRequests.status,
          clientName: bookings.clientName,
          agentName: users.name,
          agentEmail: users.email,
        })
        .from(flightRequests)
        .innerJoin(bookings, eq(flightRequests.bookingId, bookings.id))
        .innerJoin(users, eq(flightRequests.agentId, users.id))
        .where(eq(flightRequests.id, input.id));
      if (!req) throw new TRPCError({ code: "NOT_FOUND" });

      const originalPrice = Number(req.flightCost ?? 0);
      const increase = input.newPrice - originalPrice;

      await db.transaction(async tx => {
      const current = await lockWorkRequest(tx, flightRequests, input.id, req.bookingId);
      // Update the flight request with price increase details and set status to price_increase_pending
      await tx
        .update(flightRequests)
        .set({
          priceIncreaseAmount: String(input.newPrice),
          priceIncreaseNote: input.note ?? null,
          priceIncreaseNotifiedAt: new Date(),
          priceIncreaseAcceptedAt: null,
          priceIncreaseAcceptedBy: null,
          priceIncreaseDeclinedAt: null,
          status: "price_increase_pending",
        } as any)
        .where(eq(flightRequests.id, input.id));

      await logFlightRequestAction(tx, {
        flightRequestId: req.id,
        bookingId: req.bookingId,
        action: "price_increase_notified",
        previousStatus: current.status,
        newStatus: "price_increase_pending",
        performedById: ctx.user.id,
        actor: ctx.user,
        details: `New price £${input.newPrice.toFixed(2)}. ${input.note?.trim() ?? ""}`.trim(),
      });
      });

      // Send urgent in-app notification to agent
      const increaseFormatted = `£${increase.toFixed(2)}`;
      const newPriceFormatted = `£${input.newPrice.toFixed(2)}`;
      const notifMessage = `⚠️ Price increase on your flight request for "${req.clientName}" (PNR: ${req.pnr}). The price has increased by ${increaseFormatted} to ${newPriceFormatted}. Please review and accept or decline.`;

      await createInAppNotification({
        userId: req.agentId,
        bookingId: req.bookingId,
        message: notifMessage,
        linkUrl: `/bookings/${req.bookingId}`,
        isUrgent: true,
      });

      // Also send email notification
      if (req.agentEmail) {
        await sendNotificationEmail({
          triggerKey: "flight_price_increase",
          toEmail: req.agentEmail,
          toName: req.agentName ?? "Agent",
          userId: req.agentId,
          variables: {
            clientName: req.clientName,
            pnr: req.pnr,
            originalPrice: `£${originalPrice.toFixed(2)}`,
            newPrice: newPriceFormatted,
            increase: increaseFormatted,
            note: input.note ?? "",
          },
          bookingId: req.bookingId,
        });
      }

      // Log as a shared note on the booking
      await createNote({
        bookingId: req.bookingId,
        authorId: ctx.user.id,
        content: `[Flight Price Increase] Price for PNR ${req.pnr} has increased from £${originalPrice.toFixed(2)} to ${newPriceFormatted} (+${increaseFormatted}). Agent notified and awaiting acceptance.${input.note ? ` Note: ${input.note}` : ""}`,
        isInternal: false,
      });

      const [updated] = await db.select().from(flightRequests).where(eq(flightRequests.id, input.id));
      return updated;
    }),

  // ─── Agent: accept a price increase ─────────────────────────────────────────
  acceptPriceIncrease: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [initial] = await db.select().from(flightRequests).where(eq(flightRequests.id, input.id)).limit(1);
      if (!initial) throw new TRPCError({ code: "NOT_FOUND" });
      const booking = await getBookingById(initial.bookingId);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
      await assertBookingActorAccess(ctx, booking, "operate");
      if (initial.agentId !== booking.agentId) throw new TRPCError({ code: "FORBIDDEN" });

      return withBookingActorWrite(ctx, initial.bookingId, async (writer) => {
      return withWorkTransaction(db, writer, async connection => {
      const currentBooking = await getBookingById(initial.bookingId, connection);
      if (!currentBooking) throw new TRPCError({ code: "NOT_FOUND" });
      await assertBookingActorAccess(ctx, currentBooking, "operate");
      const query = connection.select().from(flightRequests).where(eq(flightRequests.id, input.id)).limit(1);
      const [req] = await query.for("update");
      if (!req || req.bookingId !== initial.bookingId || req.agentId !== currentBooking.agentId) throw new TRPCError({ code: "FORBIDDEN", message: "Flight request has changed." });
      if (req.status !== "price_increase_pending") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "No pending price increase on this request." });
      }

      const now = new Date();
      // Accept: update flightCost to the new price, clear increase fields, revert to pending
      await connection
        .update(flightRequests)
        .set({
          flightCost: req.priceIncreaseAmount,  // update the agreed price
          priceIncreaseAcceptedAt: now,
          priceIncreaseAcceptedBy: ctx.user.id,
          priceIncreaseDeclinedAt: null,
          status: "pending",  // back to pending so admin can proceed with ticketing
        } as any)
        .where(eq(flightRequests.id, input.id));

      await logFlightRequestAction(connection, {
        flightRequestId: req.id,
        bookingId: req.bookingId,
        action: "price_increase_accepted",
        previousStatus: "price_increase_pending",
        newStatus: "pending",
        performedById: ctx.user.id,
        actor: ctx.user,
        details: `New agreed price £${Number(req.priceIncreaseAmount ?? 0).toFixed(2)}.`,
      });

      // Log acceptance as a note
      await createNote({
        bookingId: req.bookingId,
        authorId: ctx.user.id,
        content: `[Flight Price Increase Accepted] ${ctx.user.name ?? "Agent"} accepted the price increase for request #${req.id}, PNR ${req.pnr}. New agreed price: £${Number(req.priceIncreaseAmount ?? 0).toFixed(2)}.`,
        isInternal: false,
      }, connection);

      const [updated] = await connection.select().from(flightRequests).where(eq(flightRequests.id, input.id));
      return updated;
      });
      }, "operate", { operation: "flight_price_accept" });
    }),

  // ─── Agent: decline a price increase ────────────────────────────────────────
  declinePriceIncrease: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [initial] = await db.select().from(flightRequests).where(eq(flightRequests.id, input.id)).limit(1);
      if (!initial) throw new TRPCError({ code: "NOT_FOUND" });
      const booking = await getBookingById(initial.bookingId);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
      await assertBookingActorAccess(ctx, booking, "operate");
      if (initial.agentId !== booking.agentId) throw new TRPCError({ code: "FORBIDDEN" });

      return withBookingActorWrite(ctx, initial.bookingId, async (writer) => {
      return withWorkTransaction(db, writer, async connection => {
      const currentBooking = await getBookingById(initial.bookingId, connection);
      if (!currentBooking) throw new TRPCError({ code: "NOT_FOUND" });
      await assertBookingActorAccess(ctx, currentBooking, "operate");
      const query = connection.select().from(flightRequests).where(eq(flightRequests.id, input.id)).limit(1);
      const [req] = await query.for("update");
      if (!req || req.bookingId !== initial.bookingId || req.agentId !== currentBooking.agentId) throw new TRPCError({ code: "FORBIDDEN", message: "Flight request has changed." });
      if (req.status !== "price_increase_pending") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "No pending price increase on this request." });
      }

      const now = new Date();
      await connection
        .update(flightRequests)
        .set({
          priceIncreaseDeclinedAt: now,
          priceIncreaseAcceptedAt: null,
          status: "query",  // move to query so admin is alerted
          queryMessage: `Agent declined the price increase for PNR ${req.pnr}.`,
        } as any)
        .where(eq(flightRequests.id, input.id));

      await logFlightRequestAction(connection, {
        flightRequestId: req.id,
        bookingId: req.bookingId,
        action: "price_increase_declined",
        previousStatus: "price_increase_pending",
        newStatus: "query",
        performedById: ctx.user.id,
        actor: ctx.user,
      });

      // Log decline as a note
      await createNote({
        bookingId: req.bookingId,
        authorId: ctx.user.id,
        content: `[Flight Price Increase Declined] ${ctx.user.name ?? "Agent"} declined the price increase for request #${req.id}, PNR ${req.pnr}. Please contact the agent to discuss next steps.`,
        isInternal: false,
      }, connection);

      const [updated] = await connection.select().from(flightRequests).where(eq(flightRequests.id, input.id));
      return updated;
      });
      }, "operate", { operation: "flight_price_decline" });
    }),

  // ─── Admin: delete a flight request ──────────────────────────────────────
  delete: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return db.transaction(async tx => {
      const req = await lockWorkRequest(tx, flightRequests, input.id);
      await logFlightRequestAction(tx, {
        flightRequestId: req.id,
        bookingId: req.bookingId,
        action: "deleted",
        previousStatus: req.status,
        performedById: ctx.user.id,
        actor: ctx.user,
      });
      await tx.delete(flightRequests).where(eq(flightRequests.id, input.id));
      return { success: true };
      });
    }),

  // ─── Admin: toggle invoice checkbox ─────────────────────────────────────
  toggleInvoice: adminProcedure
    .input(z.object({ id: z.number(), invoiceAddedToPts: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return db.transaction(async tx => {
      const req = await lockWorkRequest(tx, flightRequests, input.id);
      if (req.invoiceAddedToPts === input.invoiceAddedToPts) return { success: true };
      await tx
        .update(flightRequests)
        .set({ invoiceAddedToPts: input.invoiceAddedToPts })
        .where(eq(flightRequests.id, input.id));
      await logFlightRequestAction(tx, {
        flightRequestId: req.id,
        bookingId: req.bookingId,
        action: input.invoiceAddedToPts ? "invoice_marked_added" : "invoice_marked_not_added",
        previousStatus: req.status,
        newStatus: req.status,
        performedById: ctx.user.id,
        actor: ctx.user,
        metadata: { beforeInvoiceAdded: req.invoiceAddedToPts, afterInvoiceAdded: input.invoiceAddedToPts },
      });
      return { success: true };
      });
    }),
});
