import type { User } from "../drizzle/schema";
import { getOwnAgentOwnerIds } from "./own-agent-identity";

/** Own-agent reads only. The authenticated actor and every stored owner stay intact. */
export async function readOwnAgentRows<T>(user: User, read: (ownerId: number) => Promise<T[]>): Promise<T[]> {
  const ownerIds = await getOwnAgentOwnerIds(user);
  const groups = await Promise.all(ownerIds.map(read));
  return groups.reduce<T[]>((rows, group) => rows.concat(group), []);
}

/** Booking endpoints retain their original createdAt DESC ordering across owners. */
export function ownBookingsNewestFirst<T extends { createdAt: Date }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}
