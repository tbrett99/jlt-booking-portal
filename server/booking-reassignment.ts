import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  agentCrmProfiles,
  agentRecordMerges,
  amendments,
  bookings,
  businessStaffMemberships,
  cancellations,
  commissionClaims,
  flightRequests,
  fnfVoucherUses,
  inAppNotifications,
  notes,
  refunds,
  reimbursementItems,
  remittanceLines,
  staffRoleAssignments,
  staffWorkEvents,
  users,
} from "../drizzle/schema";
import { getDb } from "./db";
import { eligibleBusinessBookingAccount } from "./business-staff-bookings";

type Actor = { id: number; role: string; name?: string | null };
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const transferInput = z
  .object({
    bookingId: id,
    newAgentId: id,
    expectedAgentId: id,
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
const unavailable =
  "Booking reassignment is temporarily unavailable. No booking was changed.";
export const BOOKING_REASSIGNMENT_FINANCIAL_BLOCK =
  "This booking cannot be reassigned because it has commission, reimbursement, remittance or Friends & Family voucher history. Continue the existing financial workflow; reassignment has no override.";
async function safe<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    if (error instanceof z.ZodError)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Invalid booking reassignment input.",
      });
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: unavailable,
    });
  }
}
async function database() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: unavailable,
    });
  return db;
}
function assertAdmin(account: any): void {
  if (
    !account ||
    account.isActive !== true ||
    !["admin", "super_admin"].includes(account.role)
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "An active administrator is required to reassign bookings.",
    });
  }
}
async function freshAdmin(tx: any, actor: Actor, lockedAccount?: any) {
  if (!Number.isSafeInteger(actor?.id) || actor.id < 1) assertAdmin(null);
  const account =
    lockedAccount ??
    (
      await tx
        .select({
          id: users.id,
          name: users.name,
          role: users.role,
          isActive: users.isActive,
        })
        .from(users)
        .where(eq(users.id, actor.id))
        .limit(1)
        .for("update")
    )[0];
  assertAdmin(account);
  const merges = await tx
    .select({ id: agentRecordMerges.id })
    .from(agentRecordMerges)
    .where(eq(agentRecordMerges.sourceUserId, actor.id))
    .for("update");
  if (merges.length)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "An active administrator is required to reassign bookings.",
    });
  return account;
}

/** Bounded, projected independent-agent lookup; retained staff roles/memberships never qualify. */
export async function searchBookingReassignmentAgents(
  input: { query: string },
  actor: Actor
) {
  return safe(async () => {
    const { query } = z
      .object({ query: z.string().trim().min(2).max(100) })
      .strict()
      .parse(input);
    const pattern = `%${query.replace(/[!%_]/g, character => `!${character}`)}%`;
    const db = await database();
    return db.transaction(async tx => {
      await freshAdmin(tx, actor);
      const rows = await tx
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(
          and(
            eq(users.role, "agent"),
            eq(users.isActive, true),
            eq(users.portalStatus, "active"),
            sql`(SELECT COUNT(*) FROM ${agentCrmProfiles} WHERE ${agentCrmProfiles.userId} = ${users.id}) = 1`,
            sql`EXISTS (SELECT 1 FROM ${agentCrmProfiles} WHERE ${agentCrmProfiles.userId} = ${users.id} AND ${agentCrmProfiles.agentStatus} = ${"active"})`,
            sql`NOT EXISTS (SELECT 1 FROM ${agentRecordMerges} WHERE ${agentRecordMerges.sourceUserId} = ${users.id})`,
            sql`NOT EXISTS (SELECT 1 FROM ${businessStaffMemberships} WHERE ${businessStaffMemberships.staffUserId} = ${users.id})`,
            sql`NOT EXISTS (SELECT 1 FROM ${staffRoleAssignments} WHERE ${staffRoleAssignments.userId} = ${users.id})`,
            query
              ? or(
                  sql`${users.name} LIKE ${pattern} ESCAPE '!'`,
                  sql`${users.email} LIKE ${pattern} ESCAPE '!'`
                )
              : undefined
          )
        )
        .orderBy(asc(users.name), asc(users.id))
        .limit(21);
      await freshAdmin(tx, actor);
      return {
        agents: rows.slice(0, 20).map(row => ({
          id: row.id,
          name: row.name ?? `Agent #${row.id}`,
          email: row.email,
        })),
        hasMore: rows.length > 20,
      };
    });
  });
}

/** Portal ownership only: no identity merge, financial payee changes, provider writes or emails. */
export async function reassignBookingAgent(
  input: {
    bookingId: number;
    newAgentId: number;
    expectedAgentId: number;
    reason: string;
  },
  actor: Actor
) {
  return safe(async () => {
    const data = transferInput.parse(input);
    const db = await database();
    return db.transaction(
      async tx => {
        // Match delegated writer lock order: ascending account IDs, then the booking.
        const accounts = new Map<number, any>();
        if (!Number.isSafeInteger(actor?.id) || actor.id < 1) assertAdmin(null);
        for (const userId of Array.from(
          new Set([actor.id, data.newAgentId])
        ).sort((a, b) => a - b)) {
          const [account] = await tx
            .select({
              id: users.id,
              name: users.name,
              role: users.role,
              isActive: users.isActive,
              portalStatus: users.portalStatus,
              mustChangePassword: users.mustChangePassword,
            })
            .from(users)
            .where(eq(users.id, userId))
            .limit(1)
            .for("update");
          accounts.set(userId, account);
        }
        const administrator = await freshAdmin(
          tx,
          actor,
          accounts.get(actor.id)
        );
        try {
          await eligibleBusinessBookingAccount(
            tx,
            data.newAgentId,
            "owner",
            true,
            accounts.get(data.newAgentId)
          );
        } catch (error) {
          if (error instanceof TRPCError && error.code === "FORBIDDEN")
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "Choose an active independent agent with an active CRM profile.",
            });
          throw error;
        }
        const [booking] = await tx
          .select({
            id: bookings.id,
            agentId: bookings.agentId,
            currentStage: bookings.currentStage,
            fnfVoucherUsed: bookings.fnfVoucherUsed,
          })
          .from(bookings)
          .where(eq(bookings.id, data.bookingId))
          .limit(1)
          .for("update");
        if (!booking)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Booking not found.",
          });
        if (booking.agentId !== data.expectedAgentId)
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "The booking agent has changed. Refresh the booking before trying again.",
          });
        if (booking.agentId === data.newAgentId)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Choose a different agent.",
          });
        // Every rowset (including removed vouchers and closed financial records) is locked.
        let financialHistory = false;
        for (const table of [
          commissionClaims,
          reimbursementItems,
          remittanceLines,
          fnfVoucherUses,
        ]) {
          const rows = await tx
            .select({ id: table.id })
            .from(table)
            .where(eq(table.bookingId, booking.id))
            .for("update");
          financialHistory ||= rows.length > 0;
        }
        if (
          financialHistory ||
          booking.fnfVoucherUsed ||
          [
            "Commission Claimed",
            "Commission Due for Payment",
            "Commission Paid",
          ].includes(booking.currentStage)
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: BOOKING_REASSIGNMENT_FINANCIAL_BLOCK,
          });
        }
        const children = [
          amendments,
          cancellations,
          refunds,
          flightRequests,
        ] as const;
        for (const table of children) {
          const rows = await tx
            .select({ id: table.id, agentId: table.agentId })
            .from(table)
            .where(eq(table.bookingId, booking.id))
            .for("update");
          if (rows.some(row => row.agentId !== booking.agentId))
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "This booking has inconsistent request ownership. Resolve it before reassignment.",
            });
        }
        const [previous] = await tx
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(eq(users.id, booking.agentId))
          .limit(1);
        const target = accounts.get(data.newAgentId);
        const changed = await tx
          .update(bookings)
          .set({ agentId: data.newAgentId, commissionPreAuthorised: false })
          .where(
            and(
              eq(bookings.id, booking.id),
              eq(bookings.agentId, data.expectedAgentId)
            )
          );
        const affected = Number(
          (changed as any)?.[0]?.affectedRows ?? (changed as any)?.affectedRows
        );
        if (affected !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "The booking agent has changed. Refresh the booking before trying again.",
          });
        for (const table of children)
          await tx
            .update(table)
            .set({ agentId: data.newAgentId })
            .where(
              and(
                eq(table.bookingId, booking.id),
                eq(table.agentId, booking.agentId)
              )
            );
        const occurredAt = new Date();
        await tx.insert(staffWorkEvents).values({
          eventKey: `booking:${booking.id}:agent_reassigned:${randomUUID()}`,
          domain: "booking",
          eventType: "agent_reassigned",
          requestId: booking.id,
          bookingId: booking.id,
          actorId: administrator.id,
          actorName: administrator.name?.slice(0, 255) ?? null,
          actorRole: administrator.role,
          occurredAt,
          metadata: {
            previousAgentId: booking.agentId,
            newAgentId: data.newAgentId,
            reason: data.reason,
          },
        });
        await tx.insert(notes).values({
          bookingId: booking.id,
          authorId: administrator.id,
          isInternal: true,
          content: `[System] Booking agent reassigned from ${previous?.name ?? "Agent"} (#${booking.agentId}) to ${target.name ?? "Agent"} (#${data.newAgentId}) by ${administrator.name ?? "Admin"} (#${administrator.id}). Reason: ${data.reason}. Previous owner's commission pre-authorisation cleared. No financial payee or historical record changed.`,
        });
        await tx.insert(inAppNotifications).values({
          userId: data.newAgentId,
          bookingId: booking.id,
          message:
            "A booking has been assigned to you. Please review it in your booking workspace.",
          linkUrl: `/bookings/${booking.id}`,
        });
        await freshAdmin(tx, actor);
        return {
          success: true as const,
          bookingId: booking.id,
          previousAgentId: booking.agentId,
          agentId: data.newAgentId,
        };
      },
      { isolationLevel: "serializable" }
    );
  });
}

/** Fixed owner-transfer facts only; arbitrary work metadata is never returned. */
export async function getBookingReassignmentHistory(
  bookingId: number,
  actor: Actor
) {
  return safe(async () => {
    id.parse(bookingId);
    const db = await database();
    return db.transaction(async tx => {
      await freshAdmin(tx, actor);
      const rows = await tx
        .select({
          id: staffWorkEvents.id,
          bookingId: staffWorkEvents.bookingId,
          actorId: staffWorkEvents.actorId,
          actorRole: staffWorkEvents.actorRole,
          actorName: staffWorkEvents.actorName,
          occurredAt: staffWorkEvents.occurredAt,
          previousAgentId: sql<number>`CAST(JSON_UNQUOTE(JSON_EXTRACT(${staffWorkEvents.metadata}, '$.previousAgentId')) AS UNSIGNED)`,
          newAgentId: sql<number>`CAST(JSON_UNQUOTE(JSON_EXTRACT(${staffWorkEvents.metadata}, '$.newAgentId')) AS UNSIGNED)`,
          reason: sql<string>`JSON_UNQUOTE(JSON_EXTRACT(${staffWorkEvents.metadata}, '$.reason'))`,
        })
        .from(staffWorkEvents)
        .where(
          and(
            eq(staffWorkEvents.domain, "booking"),
            eq(staffWorkEvents.eventType, "agent_reassigned"),
            eq(staffWorkEvents.bookingId, bookingId)
          )
        )
        .orderBy(desc(staffWorkEvents.occurredAt), desc(staffWorkEvents.id))
        .limit(50);
      await freshAdmin(tx, actor);
      return rows;
    });
  });
}
