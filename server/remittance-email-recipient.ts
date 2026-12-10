import { eq } from "drizzle-orm";
import { agentCrmProfiles, users } from "../drizzle/schema";
import type { getDb } from "./db";

/** Email-only eligibility: preserve publication and payment-run behavior even
 * when cancellation or an unverifiable current recipient suppresses email. */
export async function canReceiveRemittanceEmail(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  agentId: number,
): Promise<boolean> {
  if (!Number.isSafeInteger(agentId) || agentId < 1) return false;
  try {
    const [current] = await db
      .select({ portalStatus: users.portalStatus, agentStatus: agentCrmProfiles.agentStatus })
      .from(users)
      .leftJoin(agentCrmProfiles, eq(agentCrmProfiles.userId, users.id))
      .where(eq(users.id, agentId))
      .limit(1);
    return !!current
      && current.portalStatus != null
      && current.portalStatus !== "cancelled"
      && current.agentStatus?.trim().toLowerCase() !== "cancelled";
  } catch (_) {
    // A failed current-state lookup must not send to a potentially cancelled payee.
    return false;
  }
}
