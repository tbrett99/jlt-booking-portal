import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { users } from "../drizzle/schema";
import { protectedProcedure } from "./_core/trpc";
import { getDb, getRawDbPool } from "./db";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import {
  PrecheckError,
  precheckReadSchema,
  precheckWriteSchema,
} from "../shared/commission-precheck";
import { createCommissionPrecheckStore } from "./commission-precheck-store";

// Only read-only authority lookups may settle after this deadline. A timeout
// permanently closes the guard; no late response can restart a write.
function authorityRead<T>(load: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new PrecheckError("UNAVAILABLE")),
      5_000
    );
    Promise.resolve()
      .then(load)
      .then(
        value => {
          clearTimeout(timer);
          resolve(value);
        },
        error => {
          clearTimeout(timer);
          reject(error);
        }
      );
  });
}
type User = {
  id: number;
  email?: unknown;
  role?: unknown;
  isActive?: unknown;
  mustChangePassword?: unknown;
};
export function precheckRpcError(error: unknown): never {
  if (
    error instanceof TRPCError &&
    ["UNAUTHORIZED", "FORBIDDEN"].includes(error.code)
  )
    throw error;
  const code = error instanceof PrecheckError ? error.code : "UNAVAILABLE";
  throw new TRPCError({
    code:
      code === "AUTH_DENIED"
        ? "FORBIDDEN"
        : code === "INPUT_INVALID"
          ? "BAD_REQUEST"
          : ["SOURCE_CHANGED", "REVISION_CONFLICT", "STAFF_OWNED"].includes(
                code
              )
            ? "CONFLICT"
            : code === "NOT_DUE"
              ? "NOT_FOUND"
              : "PRECONDITION_FAILED",
    message:
      code === "STAFF_OWNED"
        ? "This check belongs to staff. Reset it to Unchecked before bot review."
        : code === "SOURCE_CHANGED"
          ? "File data changed. Reload before saving the check."
          : code === "REVISION_CONFLICT"
            ? "A newer check is saved. Reload before saving."
            : code === "AUTH_DENIED"
              ? "Current active staff authority is required."
              : code === "NOT_DUE"
                ? "This file is no longer in Commission Due."
                : code === "INPUT_INVALID"
                  ? "Check the precheck fields and current PTS observation time."
                  : "Prechecks are unavailable. Existing commission actions are unchanged.",
  });
}

/** The existing Portal session stays read-only for the bot. Its separate API key
 * never authenticates any tRPC or booking/claim/payment mutation. */
async function staffContext(
  user: User | null,
  write: boolean,
  superOnly = false
) {
  if (!user || !Number.isSafeInteger(user.id) || user.id < 1)
    throw new PrecheckError("AUTH_DENIED");
  const binding = process.env.DATABASE_URL;
  const db = await getDb();
  if (!db) throw new PrecheckError("UNAVAILABLE");
  let denied = false;
  let actor = { kind: "staff" as const, id: user.id, name: "Staff" };
  const guard = async () => {
    if (denied) throw new PrecheckError("AUTH_DENIED");
    try {
      if (binding !== process.env.DATABASE_URL) throw new Error("binding");
      const [row] = await authorityRead<any[]>(() =>
        db
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            role: users.role,
            isActive: users.isActive,
            portalStatus: users.portalStatus,
            mustChangePassword: users.mustChangePassword,
          })
          .from(users)
          .where(eq(users.id, user.id))
          .limit(1)
      );
      const bot = !!row && isReadOnlyPortalAccount(row);
      if (
        !row ||
        row.id !== user.id ||
        !row.isActive ||
        row.mustChangePassword ||
        !["admin", "super_admin"].includes(row.role) ||
        (superOnly && row.role !== "super_admin") ||
        (write && bot) ||
        (row.portalStatus !== "active" &&
          !(bot && !write && row.portalStatus === "onboarding"))
      )
        throw new Error("authority");
      actor = {
        kind: "staff",
        id: row.id,
        name: (row.name ?? "Staff").slice(0, 120),
      };
      if (binding !== process.env.DATABASE_URL) throw new Error("binding");
    } catch {
      denied = true;
      throw new PrecheckError("AUTH_DENIED");
    }
  };
  await guard();
  const pool = await getRawDbPool();
  if (!pool) throw new PrecheckError("UNAVAILABLE");
  await guard();
  return { store: createCommissionPrecheckStore(pool, { guard }), actor };
}

export const commissionPrecheckProcedures = {
  prechecks: protectedProcedure
    .input(precheckReadSchema)
    .query(async ({ ctx, input }) => {
      try {
        const { store } = await staffContext(ctx.user, false);
        return {
          ...(await store.read(input.bookingIds)),
          actorId: ctx.user.id,
        };
      } catch (error) {
        precheckRpcError(error);
      }
    }),
  savePrecheck: protectedProcedure
    .input(precheckWriteSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        const { store, actor } = await staffContext(ctx.user, true);
        const [row] = await store.save([input], actor);
        if (!row || row.bookingId !== input.booking_id)
          throw new PrecheckError("UNAVAILABLE");
        return { actorId: ctx.user.id, row };
      } catch (error) {
        precheckRpcError(error);
      }
    }),
  precheckKeyStatus: protectedProcedure.query(async ({ ctx }) => {
    try {
      const { store } = await staffContext(ctx.user, true, true);
      return await store.keyInfo();
    } catch (error) {
      precheckRpcError(error);
    }
  }),
  rotatePrecheckKey: protectedProcedure.mutation(async ({ ctx }) => {
    try {
      const { store, actor } = await staffContext(ctx.user, true, true);
      return await store.rotateKey(actor.id);
    } catch (error) {
      precheckRpcError(error);
    }
  }),
};
