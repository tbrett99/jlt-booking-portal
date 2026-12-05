import { and, eq } from "drizzle-orm";
import { users } from "../drizzle/schema";
import { getDb } from "./db";

/** Authentication audit only: never create users, promote roles or overwrite the identity. */
export async function updateReadOnlyLastSignIn(
  userId: number,
  openId: string,
  lastSignedIn: Date
) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(users)
    .set({ lastSignedIn })
    .where(and(eq(users.id, userId), eq(users.openId, openId)));
}
