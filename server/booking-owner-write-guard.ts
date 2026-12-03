import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { bookings } from "../drizzle/schema";

/** Hold the real booking owner through a matching write; never persist a stale payee snapshot. */
export async function withCurrentBookingOwner<T>(
  db: any,
  bookingId: number | null | undefined,
  expectedAgentId: number | null | undefined,
  write: (tx: any) => Promise<T>
): Promise<T> {
  if (bookingId == null) return write(db);
  if (
    !Number.isSafeInteger(bookingId) ||
    bookingId < 1 ||
    !Number.isSafeInteger(expectedAgentId) ||
    (expectedAgentId ?? 0) < 1
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Booking ownership could not be verified.",
    });
  }
  return db.transaction(async (tx: any) => {
    const [booking] = await tx
      .select({ id: bookings.id, agentId: bookings.agentId })
      .from(bookings)
      .where(eq(bookings.id, bookingId))
      .limit(1)
      .for("update");
    if (!booking)
      throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
    if (booking.agentId !== expectedAgentId) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "The booking agent has changed. Refresh and try again.",
      });
    }
    return write(tx);
  });
}
