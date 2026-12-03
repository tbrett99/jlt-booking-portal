import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { adminProcedure } from "./_core/trpc";
import { getDb } from "./db";
import { membershipPaymentControl, systemSettings } from "../drizzle/schema";
import {
  MEMBERSHIP_FAILURE_NOTIFICATIONS_KEY,
  parseMembershipFailureNotificationControl,
} from "./membership-payment-notification-control";

/** Email-only activation deliberately does not run recovery or enable financial effects. */
export const membershipPaymentNotificationProcedures = {
  setFailureNotifications: adminProcedure
    .input(z.object({ enabled: z.boolean() }).strict())
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.role !== "super_admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only a Super Admin can change failed-payment emails.",
        });
      }
      const db = await getDb();
      if (!db) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database unavailable",
        });
      }
      return db.transaction(async tx => {
        // The existing singleton serializes concurrent first activation. It is never changed here.
        const [control] = await tx
          .select()
          .from(membershipPaymentControl)
          .where(eq(membershipPaymentControl.id, 1))
          .for("update");
        if (!control) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Payment records are not initialised. Contact support.",
          });
        }
        const [setting] = await tx
          .select()
          .from(systemSettings)
          .where(eq(systemSettings.key, MEMBERSHIP_FAILURE_NOTIFICATIONS_KEY));
        const previous = parseMembershipFailureNotificationControl(
          setting?.value
        );
        const at = new Date();
        const activatedAt =
          previous?.activatedAt ?? (input.enabled ? at : null);
        const value = JSON.stringify({
          version: 1,
          enabled: input.enabled,
          activatedAt: activatedAt?.toISOString() ?? null,
          updatedById: ctx.user.id,
          updatedAt: at.toISOString(),
        });
        await tx
          .insert(systemSettings)
          .values({ key: MEMBERSHIP_FAILURE_NOTIFICATIONS_KEY, value })
          .onDuplicateKeyUpdate({ set: { value } });
        return {
          enabled: input.enabled,
          activatedAt,
          source: "independent" as const,
        };
      });
    }),
};
