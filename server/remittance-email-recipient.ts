import { eq } from "drizzle-orm";
import { agentCrmProfiles, users } from "../drizzle/schema";
import type { getDb } from "./db";
import { getOwnAgentIdentity } from "./own-agent-identity";

/** Max approved using his JLT address for future personal remittance emails.
 * Reuse the existing verified 47/760 association; never reactivate the retired
 * login, change a financial payee, or infer links from matching names/emails. */
export async function resolveRemittanceEmailAddress(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  agentId: number,
  savedEmail: string | null | undefined,
): Promise<string | null> {
  if (agentId !== 760) return savedEmail || null;
  try {
    const [primary] = await db.select().from(users).where(eq(users.id, 47)).limit(1);
    if (!primary) return null;
    const identity = await getOwnAgentIdentity(primary);
    if (identity.linkedOwner?.id !== agentId || !primary.email) return null;
    if (!await canReceiveRemittanceEmail(db, primary.id)) return null;
    return primary.email;
  } catch (_) {
    // Do not fall back to a stale CSV address when the approved link is unavailable.
    return null;
  }
}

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
