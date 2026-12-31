import { and, desc, eq, gte, inArray, like, lte, not, or, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { observeDatabasePool } from "./database-pool-diagnostics";
import {
  InsertUser,
  adminTasks,
  amendments,
  bookings,
  calendarEvents,
  eventRegistrations,
  cancellations,
  commissionClaims,
  inAppNotifications,
  notificationTemplates,
  notes,
  orbitFinancialSnapshots,
  orbitFinancialSyncEvents,
  passwordResetTokens,
  pipelineHistory,
  refundSuppliers,
  refunds,
  reimbursementDocs,
  reimbursementItemDocs,
  reimbursementItems,
  users,
  systemSettings,
  communityPosts,
  communityConfirmations,
} from "../drizzle/schema";
import { ENV } from "./_core/env";
import { COMMISSION_REVIEW_ELIGIBLE_STAGES, isBookingReadyForCommissionReview } from "./commission-workflow-utils";
import { canReconcileHistoricalCommissionClaim } from "./historical-commission-utils";
import { appendStaffWorkEvent, appendRawStaffWorkEvent, withWorkTransaction, lockWorkRequest, preserveAmendmentCompletion, preserveAmendmentRejection, preserveReimbursementTimestamps, amendmentWorkStatus, insertedAuditId, type WorkActor, type WorkMetadata } from "./staff-work-ledger";
import { assertAgentNotMerged, getArchivedAgentMergeIds } from "./agent-merge-identity";
import { assertNewAdminTaskAssignee } from "./admin-task-identity";
import { writableAgentUser } from "./agent-merge-user-write";
import { assertCalendarNonHoliday, calendarWriteId } from "./calendar-leave-policy";
import type { OrbitFinancialSnapshotPayload } from "./orbit-financial-snapshot";
import { assertBookingReferencesAvailable, normaliseBookingReference, withBookingReferenceLock } from "./booking-reference-guard";
import {
  buildOrbitBookingFinancialFields,
  decideOrbitFinancialSync,
  hasOrbitBookingFinancialChange,
} from "./orbit-financial-sync";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _db: any | null = null;
let _pool: mysql.Pool | null = null;

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      // Use a connection pool to handle long-running background jobs
      _pool = mysql.createPool({
        uri: process.env.DATABASE_URL,
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        enableKeepAlive: true,
        keepAliveInitialDelay: 0,
      });
      observeDatabasePool(_pool);
      _db = drizzle(_pool);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db as ReturnType<typeof drizzle> | null;
}

/**
 * Used only for parameterised compatibility writes where production TiDB rejects
 * Drizzle's all-column DEFAULT projection.
 */
export async function getRawDbPool() {
  await getDb();
  if (!_pool) throw new Error("Database unavailable");
  return _pool;
}

// ─── Users ────────────────────────────────────────────────────────────────────

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDb();
  if (!db) return;
  const existing = await getUserByOpenId(user.openId);
  if (existing) await assertAgentNotMerged(existing.id);

  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};

  const textFields = ["name", "email", "loginMethod"] as const;
  for (const field of textFields) {
    const value = user[field];
    if (value === undefined) continue;
    const normalized = value ?? null;
    values[field] = normalized;
    updateSet[field] = normalized;
  }

  if (user.lastSignedIn !== undefined) {
    values.lastSignedIn = user.lastSignedIn;
    updateSet.lastSignedIn = user.lastSignedIn;
  }
  if (user.role !== undefined) {
    values.role = user.role;
    updateSet.role = user.role;
  } else if (user.openId === ENV.ownerOpenId) {
    values.role = "super_admin";
    updateSet.role = "super_admin";
  }

  if (!values.lastSignedIn) values.lastSignedIn = new Date();
  if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();

  await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result[0];
}

export async function getUserById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return result[0];
}

export async function getAllUsers() {
  const db = await getDb();
  if (!db) return [];
  const archived = new Set(await getArchivedAgentMergeIds());
  const rows = await db.select().from(users).orderBy(desc(users.createdAt));
  return rows.filter((user) => !archived.has(user.id));
}

export async function createAgentUser(data: {
  name: string;
  email: string;
  hashedPassword: string;
  phone?: string;
}) {
  const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
    throw new Error("A valid email address is required.");
  }
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  return db.transaction(async (tx) => {
    // No role/active filter or LIMIT: the normalized full scan takes InnoDB
    // range locks until commit, including when no matching user exists.
    const existing = await tx.select({ id: users.id }).from(users)
      .where(sql`LOWER(TRIM(${users.email})) = ${email}`).for("update");
    if (existing.length > 0) {
      throw new Error("An account already exists for this email. No duplicate account was created.");
    }
    const openId = `agent_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    await tx.insert(users).values({
      openId,
      name: data.name,
      email,
      loginMethod: "password",
      role: "agent",
      tempPassword: data.hashedPassword,
      mustChangePassword: true,
      isActive: true,
      phone: data.phone ?? null,
      lastSignedIn: new Date(),
    });
    const result = await tx.select().from(users).where(eq(users.openId, openId)).limit(1);
    if (!result[0]) {
      throw new Error("Account creation could not be verified. No account was created.");
    }
    return result[0];
  }, { isolationLevel: "serializable" });
}

export async function bulkCreateAgentUsers(agents: Array<{
  name: string;
  email: string;
  hashedPassword: string;
  phone?: string;
}>) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const results: Array<{ email: string; success: boolean; error?: string; userId?: number }> = [];
  for (const agent of agents) {
    try {
      // Skip if email already exists
      const existing = await getUserByEmail(agent.email);
      if (existing) {
        results.push({ email: agent.email, success: false, error: "already_exists", userId: existing.id });
        continue;
      }
      const openId = `agent_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      await db.insert(users).values({
        openId,
        name: agent.name,
        email: agent.email,
        loginMethod: "password",
        role: "agent",
        tempPassword: agent.hashedPassword,
        mustChangePassword: true,
        isActive: true,
        phone: agent.phone ?? null,
        lastSignedIn: new Date(),
      } as any);
      const created = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
      results.push({ email: agent.email, success: true, userId: created[0]?.id });
    } catch (err: any) {
      results.push({ email: agent.email, success: false, error: err?.message ?? "unknown" });
    }
  }
  return results;
}

export async function markCredentialsSent(userId: number) {
  await assertAgentNotMerged(userId);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.update(users).set({ credentialsSentAt: new Date() } as any).where(writableAgentUser(userId));
}

export async function updateUserRole(userId: number, role: "super_admin" | "admin" | "agent") {
  await assertAgentNotMerged(userId);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.transaction(async tx => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1).for("update");
    const { businessStaffMemberships } = await import("../drizzle/schema");
    const { or } = await import("drizzle-orm");
    const links = await tx.select({ id: businessStaffMemberships.id }).from(businessStaffMemberships).where(or(eq(businessStaffMemberships.staffUserId, userId), eq(businessStaffMemberships.ownerUserId, userId))).limit(1).for("update");
    if (links.length && role !== "agent") {
      const { TRPCError } = await import("@trpc/server");
      throw new TRPCError({ code: "CONFLICT", message: "This account has retained business-staff relationships. Its role cannot be promoted through the ordinary user editor." });
    }
    await tx.update(users).set({ role }).where(writableAgentUser(userId));
  });
}

export async function toggleUserActive(userId: number, isActive: boolean) {
  await assertAgentNotMerged(userId);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.update(users).set({ isActive }).where(writableAgentUser(userId));
}

export async function deleteUser(userId: number) {
  await assertAgentNotMerged(userId);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.delete(users).where(writableAgentUser(userId));
}

export async function activatePortalAccess(userId: number) {
  await assertAgentNotMerged(userId);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.update(users).set({ portalStatus: "active" }).where(writableAgentUser(userId));
  // Mark all existing business update posts as seen so the new agent isn't
  // bombarded with historical updates that predate their joining.
  try {
    await markAllBusinessUpdatesSeenForUser(userId);
  } catch {
    // Non-blocking — don't fail activation if this errors
  }
}

/**
 * Pre-seed community_confirmations for all existing business_update posts
 * so a newly activated agent only sees updates posted after they joined.
 */
export async function markAllBusinessUpdatesSeenForUser(userId: number) {
  const db = await getDb();
  if (!db) return;
  // Get all published, non-hidden business update posts that require confirmation
  const posts = await db
    .select({ id: communityPosts.id })
    .from(communityPosts)
    .where(
      and(
        eq(communityPosts.category, "business_update"),
        eq(communityPosts.isDraft, false),
        eq(communityPosts.isHidden, false),
        eq(communityPosts.requiresConfirmation, true)
      )
    );
  if (!posts.length) return;
  const postIds = posts.map((p) => p.id);
  // Find which ones already have a confirmation for this user
  const existing = await db
    .select({ postId: communityConfirmations.postId })
    .from(communityConfirmations)
    .where(and(inArray(communityConfirmations.postId, postIds), eq(communityConfirmations.userId, userId)));
  const existingSet = new Set(existing.map((c) => c.postId));
  const toInsert = postIds
    .filter((id) => !existingSet.has(id))
    .map((postId) => ({ postId, userId }));
  if (!toInsert.length) return;
  await db.insert(communityConfirmations).values(toInsert);
}

export async function getUserByEmail(email: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return result[0];
}

/** Auth only: archives must not shadow a same-email primary, nor grant alias login. */
export async function getUserForLoginByEmail(email: string) {
  const db = await getDb();
  if (!db) return undefined;
  const archived = new Set(await getArchivedAgentMergeIds());
  const rows = await db.select().from(users).where(eq(users.email, email));
  const candidates = rows.filter((user) => !archived.has(user.id));
  // Ambiguous non-archive identities are not safe to authenticate, even if only
  // one has a matching password. Registration keeps getUserByEmail semantics.
  return candidates.length === 1 ? candidates[0] : undefined;
}

export async function updateUserPassword(userId: number, hashedPassword: string) {
  await assertAgentNotMerged(userId);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  if (process.env.PORTAL_MFA_ENABLED === "true") {
    const { updateMfaPassword } = await import("./mfa-service");
    return updateMfaPassword(userId, hashedPassword, false);
  }
  await db
    .update(users)
    .set({ tempPassword: hashedPassword, mustChangePassword: false })
    .where(writableAgentUser(userId));
}

export type BookingWriter = Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select" | "insert" | "update" | "delete">;

// ─── Bookings ─────────────────────────────────────────────────────────────────

export async function createBooking(data: {
  agentId: number;
  clientName: string;
  departureDate: Date;
  bookedDate?: Date;
  topdogRef?: string;
  ptsRef?: string;
  reimbursementsRequired: boolean;
  reimbursementDocUrl?: string;
  expectedCommission?: number;
  grossCost?: number;
  destination?: string;
  passengers?: number;
  numberOfNights?: number;
  isPersonalBooking?: boolean;
  crmRef?: string;
  orbitMarginPct?: number;
}, connection?: BookingWriter) {
  const db = connection ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  // Personal bookings: payment date = departure date automatically
  const finalSupplierPaymentDate = data.isPersonalBooking ? data.departureDate : undefined;
  const insert = async (writer: any) => {
    const references = await assertBookingReferencesAvailable(writer, data);
    const result = await writer.insert(bookings).values({
    agentId: data.agentId,
    clientName: data.clientName,
    departureDate: data.departureDate,
    bookedDate: data.bookedDate,
    topdogRef: data.topdogRef,
    reimbursementsRequired: data.reimbursementsRequired,
    reimbursementDocUrl: data.reimbursementDocUrl,
    reimbursementDocUploadedAt: data.reimbursementDocUrl ? new Date() : undefined,
    expectedCommission: data.expectedCommission != null ? String(data.expectedCommission) : undefined,
    grossCost: data.grossCost != null ? String(data.grossCost) : undefined,
    destination: data.destination,
    passengers: data.passengers,
    numberOfNights: data.numberOfNights,
    isPersonalBooking: data.isPersonalBooking ?? false,
    ...references,
    orbitMarginPct: data.orbitMarginPct != null ? String(data.orbitMarginPct) : null,
    finalSupplierPaymentDate,
    currentStage: "New Booking",
  } as any);
    return (result as any)[0]?.insertId ?? (result as any).insertId;
  };
  const hasReference = data.crmRef !== undefined || data.ptsRef !== undefined;
  const id = connection ? await insert(connection) : hasReference
    ? await withBookingReferenceLock((locked) => locked.transaction(insert))
    : await insert(db);
  return getBookingById(id, connection);
}

export async function getBookingById(id: number, writer?: BookingWriter) {
  const db = writer ?? await getDb();
  if (!db) return undefined;
  const result = await db.select().from(bookings).where(eq(bookings.id, id)).limit(1);
  return result[0];
}

export async function getBookingWithAgent(id: number, writer?: BookingWriter) {
  const db = writer ?? await getDb();
  if (!db) return undefined;
  const result = await db
    .select({
      booking: bookings,
      agentName: users.name,
      agentEmail: users.email,
    })
    .from(bookings)
    .leftJoin(users, eq(bookings.agentId, users.id))
    .where(eq(bookings.id, id))
    .limit(1);
  if (!result[0]) return undefined;
  const { booking, agentName, agentEmail } = result[0];
  return {
    ...booking,
    agentName: agentName ?? null,
    agentEmail: agentEmail ?? null,
  };
}

export async function getBookingsByAgent(agentId: number, writer?: BookingWriter, nonPersonal = false) {
  const db = writer ?? await getDb();
  if (!db) return [];
  return db
    .select()
    .from(bookings)
    .where(nonPersonal ? and(eq(bookings.agentId, agentId), eq(bookings.isPersonalBooking, false)) : eq(bookings.agentId, agentId))
    .orderBy(desc(bookings.createdAt));
}

export async function getAllBookings(filters?: {
  agentId?: number;
  fromDate?: Date;
  toDate?: Date;
  stages?: string[];
}) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (filters?.agentId) conditions.push(eq(bookings.agentId, filters.agentId));
  if (filters?.fromDate) conditions.push(gte(bookings.departureDate, filters.fromDate));
  if (filters?.toDate) conditions.push(lte(bookings.departureDate, filters.toDate));
  if (filters?.stages && filters.stages.length > 0) {
    conditions.push(inArray(bookings.currentStage, filters.stages));
  }
  const query =
    conditions.length > 0
      ? db
          .select()
          .from(bookings)
          .where(and(...conditions))
          .orderBy(bookings.createdAt)
      : db.select().from(bookings).orderBy(bookings.createdAt);
  const rows = await query;
  if (rows.length === 0) return rows;

  const bookingIds = rows.map((booking) => booking.id);
  const historyRows = await db
    .select({
      bookingId: pipelineHistory.bookingId,
      toStage: pipelineHistory.toStage,
      movedAt: pipelineHistory.movedAt,
    })
    .from(pipelineHistory)
    .where(inArray(pipelineHistory.bookingId, bookingIds))
    .orderBy(desc(pipelineHistory.movedAt));

  const stageEnteredAtByBooking = new Map<number, Date>();
  for (const history of historyRows) {
    const booking = rows.find((row) => row.id === history.bookingId);
    if (booking && history.toStage === booking.currentStage && !stageEnteredAtByBooking.has(history.bookingId)) {
      stageEnteredAtByBooking.set(history.bookingId, history.movedAt);
    }
  }

  return rows.map((booking) => ({
    ...booking,
    currentStageEnteredAt: stageEnteredAtByBooking.get(booking.id) ?? booking.createdAt,
  }));
}

export async function updateBookingStage(
  bookingId: number,
  toStage: string,
  movedById: number,
  writer?: BookingWriter
) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  const booking = await getBookingById(bookingId, writer);
  if (!booking) throw new Error("Booking not found");

  await db.insert(pipelineHistory).values({
    bookingId,
    fromStage: booking.currentStage,
    toStage,
    movedById,
  });

  await db.update(bookings).set({ currentStage: toStage }).where(eq(bookings.id, bookingId));
  return getBookingById(bookingId, writer);
}

export async function updateBookingAdminFields(
  bookingId: number,
  data: {
    reimbursementDocUrl?: string;
    reimbursementDocUploadedAt?: Date;
    reimbursementDocLateUpload?: boolean;
    ptsRef?: string;
    topdogRef?: string;
    destination?: string;
    finalSupplierPaymentDate?: Date | null;
    expectedCommission?: number;
    grossCost?: number;
    grossCostLockedAt?: Date;
    passengers?: number;
    numberOfNights?: number;
    clientName?: string;
    clientEmail?: string | null;
    departureDate?: Date;
    bookedDate?: Date | null;
    isPersonalBooking?: boolean;
    commissionVat?: number | null;
    crmRef?: string | null;
  },
  writer?: BookingWriter
) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  // Only include fields that were explicitly provided (not undefined).
  // This prevents unintended overwrites when only a subset of fields are being saved.
  const safeData: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) safeData[key] = value;
  }
  if (Object.keys(safeData).length === 0) return getBookingById(bookingId, writer);
  const hasReference = safeData.ptsRef !== undefined || safeData.crmRef !== undefined;
  if (hasReference && writer) {
    const [current] = await writer.select({ id: bookings.id, ptsRef: bookings.ptsRef, crmRef: bookings.crmRef })
      .from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
    if (!current) throw new Error("Booking not found");
    const references = await assertBookingReferencesAvailable(writer, data, current);
    await writer.update(bookings).set({ ...safeData, ...references } as any).where(eq(bookings.id, bookingId));
  } else if (hasReference) {
    await withBookingReferenceLock((locked) => locked.transaction(async (tx: any) => {
      const [current] = await tx.select({ id: bookings.id, ptsRef: bookings.ptsRef, crmRef: bookings.crmRef })
        .from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
      if (!current) throw new Error("Booking not found");
      const references = await assertBookingReferencesAvailable(tx, data, current);
      await tx.update(bookings).set({ ...safeData, ...references }).where(eq(bookings.id, bookingId));
    }));
  } else {
    await db.update(bookings).set(safeData as any).where(eq(bookings.id, bookingId));
  }
  return getBookingById(bookingId, writer);
}

export async function uploadReimbursementDoc(
  bookingId: number,
  docUrl: string,
  isLate: boolean,
  writer?: BookingWriter
) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  await db
    .update(bookings)
    .set({
      reimbursementDocUrl: docUrl,
      reimbursementDocUploadedAt: new Date(),
      reimbursementDocLateUpload: isLate,
    })
    .where(eq(bookings.id, bookingId));
  return getBookingById(bookingId, writer);
}

export async function getPipelineHistory(bookingId: number) {
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select()
    .from(pipelineHistory)
    .where(eq(pipelineHistory.bookingId, bookingId))
    .orderBy(desc(pipelineHistory.movedAt));
  // Enrich with mover name
  const moverIds = Array.from(new Set(rows.map((r) => r.movedById)));
  const moverRows = moverIds.length > 0
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, moverIds))
    : [];
  const moverMap = new Map(moverRows.map((u) => [u.id, u.name]));
  return rows.map((r) => ({ ...r, movedByName: moverMap.get(r.movedById) ?? null }));
}

// ─── Notes ────────────────────────────────────────────────────────────────────

export async function createNote(data: {
  bookingId: number;
  amendmentId?: number | null;
  authorId: number;
  content: string;
  isInternal: boolean;
}, writer?: BookingWriter) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  const result = await db.insert(notes).values(data);
  const id = (result as any)[0]?.insertId ?? (result as any).insertId;
  const rows = await db.select().from(notes).where(eq(notes.id, id)).limit(1);
  return rows[0];
}

export async function getNotesByBooking(bookingId: number, includeInternal: boolean) {
  const db = await getDb();
  if (!db) return [];
  const condition = includeInternal
    ? eq(notes.bookingId, bookingId)
    : and(eq(notes.bookingId, bookingId), eq(notes.isInternal, false));
  // Single JOIN query — fetch notes with author name/role in one round-trip
  const rows = await db
    .select({
      id: notes.id,
      bookingId: notes.bookingId,
      amendmentId: notes.amendmentId,
      authorId: notes.authorId,
      content: notes.content,
      isInternal: notes.isInternal,
      isReadByAdmin: notes.isReadByAdmin,
      createdAt: notes.createdAt,
    })
    .from(notes)
    .where(condition)
    .orderBy(notes.createdAt);
  return rows;
}

export async function getNotesByAmendment(amendmentId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select({
      id: notes.id,
      bookingId: notes.bookingId,
      amendmentId: notes.amendmentId,
      authorId: notes.authorId,
      content: notes.content,
      isInternal: notes.isInternal,
      isReadByAgent: notes.isReadByAgent,
      createdAt: notes.createdAt,
    })
    .from(notes)
    .where(and(eq(notes.amendmentId, amendmentId), eq(notes.isInternal, false)))
    .orderBy(notes.createdAt);
}

// Mark all agent notes on a booking as read by admin
export async function markNotesReadByAdmin(bookingId: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(notes)
    .set({ isReadByAdmin: true })
    .where(and(eq(notes.bookingId, bookingId), eq(notes.isReadByAdmin, false)));
}

/**
 * Restore only the newest shared agent message in a booking thread to unread.
 * This deliberately refuses to reopen a thread whose newest shared message is
 * staff-authored, so a later staff reply is never presented as new agent work.
 */
export async function markLatestAgentNoteUnreadByAdmin(bookingId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;

  const [latest] = await db
    .select({ noteId: notes.id, authorRole: users.role })
    .from(notes)
    .innerJoin(users, eq(notes.authorId, users.id))
    .where(and(
      eq(notes.bookingId, bookingId),
      eq(notes.isInternal, false),
      not(like(notes.content, '[System]%')),
    ))
    .orderBy(desc(notes.createdAt), desc(notes.id))
    .limit(1);

  if (!latest || latest.authorRole !== 'agent') return false;

  await db
    .update(notes)
    .set({ isReadByAdmin: false })
    .where(eq(notes.id, latest.noteId));

  return true;
}

// Get bookings that have unread agent notes (for admin dashboard panel)
export async function getBookingsWithUnreadAgentNotes() {
  const db = await getDb();
  if (!db) return [];
  // Single query: join notes → users (author) → bookings, filter to unread agent notes
  const rows = await db
    .select({
      bookingId: notes.bookingId,
      noteId: notes.id,
      content: notes.content,
      createdAt: notes.createdAt,
      authorRole: users.role,
      authorName: users.name,
      clientName: bookings.clientName,
      agentId: bookings.agentId,
    })
    .from(notes)
    .innerJoin(users, eq(notes.authorId, users.id))
    .innerJoin(bookings, eq(notes.bookingId, bookings.id))
    .where(and(eq(notes.isInternal, false), eq(notes.isReadByAdmin, false)))
    .orderBy(desc(notes.createdAt));

  // Keep only agent-authored notes; deduplicate to latest per booking
  const seen = new Map<number, typeof rows[0]>();
  for (const row of rows) {
    if (row.authorRole !== 'agent') continue;
    if (!seen.has(row.bookingId)) seen.set(row.bookingId, row);
  }
  return Array.from(seen.values()).map((r) => ({
    bookingId: r.bookingId,
    clientName: r.clientName,
    agentId: r.agentId,
    latestMessage: r.content,
    latestMessageAt: r.createdAt,
    authorName: r.authorName ?? 'Agent',
  }));
}

// Get ALL bookings that have at least one shared note — for the Messages page
// Returns threads sorted by latest message date, with unread count per thread
export async function getAllMessageThreads() {
  const db = await getDb();
  if (!db) return [];

  // Query 1: all shared non-system notes joined with author and booking in one shot
  const allRows = await db
    .select({
      noteId: notes.id,
      bookingId: notes.bookingId,
      content: notes.content,
      createdAt: notes.createdAt,
      isReadByAdmin: notes.isReadByAdmin,
      authorId: notes.authorId,
      authorName: users.name,
      authorRole: users.role,
      tag: notes.tag,
      clientName: bookings.clientName,
      agentId: bookings.agentId,
      ptsRef: bookings.ptsRef,
      topdogRef: bookings.topdogRef,
    })
    .from(notes)
    .innerJoin(users, eq(notes.authorId, users.id))
    .innerJoin(bookings, eq(notes.bookingId, bookings.id))
    .where(and(eq(notes.isInternal, false), not(like(notes.content, '[System]%'))))
    .orderBy(desc(notes.createdAt));

  if (allRows.length === 0) return [];

  // Query 2: get agent names for bookings (agentId → user name)
  const agentIds = Array.from(new Set(allRows.map((r) => r.agentId)));
  const agentRows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, agentIds));
  const agentMap = new Map(agentRows.map((u) => [u.id, u.name ?? 'Agent']));

  // Group by bookingId in memory
  const threadMap = new Map<number, {
    bookingId: number; clientName: string; agentId: number;
    ptsRef: string | null; topdogRef: string | null;
    latestNote: typeof allRows[0] | null; unreadCount: number;
    tag: string | null; lastAdminName: string | null; lastNoteId: number | null;
  }>();

  for (const row of allRows) {
    let thread = threadMap.get(row.bookingId);
    if (!thread) {
      thread = { bookingId: row.bookingId, clientName: row.clientName, agentId: row.agentId,
        ptsRef: row.ptsRef ?? null, topdogRef: row.topdogRef ?? null, latestNote: null, unreadCount: 0,
        tag: null, lastAdminName: null, lastNoteId: null };
      threadMap.set(row.bookingId, thread);
    }
    // First row per booking (ordered desc) = latest note
    if (!thread.latestNote) thread.latestNote = row;
    // Track the most recent tag set on any note in this thread
    if (thread.tag === null && row.tag) thread.tag = row.tag;
    // Track last note ID for tag updates
    if (thread.lastNoteId === null) thread.lastNoteId = row.noteId;
    // Track the most recent admin who replied
    if (thread.lastAdminName === null && (row.authorRole === 'admin' || row.authorRole === 'super_admin')) {
      thread.lastAdminName = row.authorName ?? null;
    }
    // Count unread agent notes
    if (!row.isReadByAdmin && row.authorRole === 'agent') thread.unreadCount++;
  }

  const result = Array.from(threadMap.values())
    .filter((t) => t.latestNote !== null)
    .map((t) => ({
      bookingId: t.bookingId,
      clientName: t.clientName,
      agentId: t.agentId,
      agentName: agentMap.get(t.agentId) ?? 'Agent',
      ptsRef: t.ptsRef,
      topdogRef: t.topdogRef,
      latestMessage: t.latestNote!.content,
      latestMessageAt: t.latestNote!.createdAt,
      latestAuthorName: t.latestNote!.authorName ?? 'Unknown',
      latestAuthorRole: t.latestNote!.authorRole ?? 'agent',
      unreadCount: t.unreadCount,
      tag: t.tag ?? null,
      lastAdminName: t.lastAdminName ?? null,
      latestNoteId: t.lastNoteId ?? null,
    }));

  // Sort by latest message date descending
  result.sort((a, b) => new Date(b.latestMessageAt).getTime() - new Date(a.latestMessageAt).getTime());
  return result;
}

// Count of unread agent notes for a specific booking (for booking detail page indicator)
export async function getUnreadAgentNoteCountForBooking(bookingId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows = await db
    .select({ noteId: notes.id })
    .from(notes)
    .innerJoin(users, eq(notes.authorId, users.id))
    .where(and(
      eq(notes.bookingId, bookingId),
      eq(notes.isInternal, false),
      eq(notes.isReadByAdmin, false),
      not(like(notes.content, '[System]%')),
      eq(users.role, 'agent'),
    ));
  return rows.length;
}

// Count of bookings with unread agent notes (for sidebar badge)
export async function getTotalUnreadMessageCount(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  // Single JOIN query: count distinct bookings with at least one unread agent note
  const rows = await db
    .select({ bookingId: notes.bookingId })
    .from(notes)
    .innerJoin(users, eq(notes.authorId, users.id))
    .where(and(
      eq(notes.isInternal, false),
      eq(notes.isReadByAdmin, false),
      not(like(notes.content, '[System]%')),
      eq(users.role, 'agent'),
    ))
    .groupBy(notes.bookingId);
  return rows.length;
}

// Mark all unread agent notes as read by admin (for "Mark all as read" button)
export async function markAllAgentNotesAsRead(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db
    .update(notes)
    .set({ isReadByAdmin: true })
    .where(and(eq(notes.isInternal, false), eq(notes.isReadByAdmin, false)));
}

// Get the last admin/super_admin who sent a shared (non-internal) note on a booking
// Used to route reply emails back to the specific admin who last messaged, not all admins
export async function getLastAdminNoteAuthor(bookingId: number): Promise<{ id: number; name: string | null; email: string | null } | null> {
  const db = await getDb();
  if (!db) return null;
  // Find the most recent shared note on this booking authored by an admin
  const rows = await db
    .select({ authorId: notes.authorId })
    .from(notes)
    .where(and(eq(notes.bookingId, bookingId), eq(notes.isInternal, false)))
    .orderBy(desc(notes.createdAt))
    .limit(20); // look back up to 20 notes
  for (const row of rows) {
    const user = await getUserById(row.authorId);
    if (user && (user.role === 'admin' || user.role === 'super_admin')) {
      return { id: user.id, name: user.name ?? null, email: user.email ?? null };
    }
  }
  return null;
}

// ─── Amendments ───────────────────────────────────────────────────────────────

// Reuse the caller's transaction: a child must not retain an owner read before a transfer.
async function lockBookingCreationOwner(tx: any, bookingId: number, expectedAgentId: number) {
  const [booking] = await tx.select({ id: bookings.id, agentId: bookings.agentId })
    .from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
  if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
  if (booking.agentId !== expectedAgentId) {
    throw new TRPCError({ code: "CONFLICT", message: "The booking agent has changed. Refresh and try again." });
  }
  return booking;
}

export async function createAmendment(data: {
  bookingId: number;
  agentId: number;
  details: string;
  isReimbursementDoc?: boolean;
  lineItems?: Array<{
    type: "add_supplier" | "remove_supplier" | "change_cost" | "other";
    supplierName?: string | null;
    cost?: string | null;
    oldCost?: string | null;
    notes?: string | null;
  }>;
}, writer?: any, actor?: WorkActor) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  return withWorkTransaction(db, writer, async (tx) => {
  await lockBookingCreationOwner(tx, data.bookingId, data.agentId);
  const receivedAt = new Date();
  const [result] = await tx.insert(amendments).values({
    bookingId: data.bookingId,
    agentId: data.agentId,
    details: data.details,
    isReimbursementDoc: data.isReimbursementDoc ?? false,
    createdAt: receivedAt,
  });
  const amendmentId = (result as any).insertId as number;
  if (data.lineItems && data.lineItems.length > 0) {
    const { amendmentLineItems } = await import("../drizzle/schema");
    await tx.insert(amendmentLineItems).values(
      data.lineItems.map((item) => ({
        amendmentId,
        type: item.type,
        supplierName: item.supplierName ?? null,
        cost: item.cost ?? null,
        oldCost: item.oldCost ?? null,
        notes: item.notes ?? null,
      }))
    );
  }
  await appendStaffWorkEvent(tx, { domain: "amendment", requestId: amendmentId, bookingId: data.bookingId,
    eventType: "created", afterStatus: "To Do", actor, receivedAt, occurredAt: receivedAt,
    requestType: data.isReimbursementDoc ? "reimbursement_doc" : null,
    eventKey: `amendment:${amendmentId}:created` });
  return amendmentId;
  });
}

export async function getLineItemsByAmendment(amendmentId: number) {
  const db = await getDb();
  if (!db) return [];
  const { amendmentLineItems } = await import("../drizzle/schema");
  return db
    .select()
    .from(amendmentLineItems)
    .where(eq(amendmentLineItems.amendmentId, amendmentId))
    .orderBy(amendmentLineItems.id);
}

export async function getLineItemsByAmendments(amendmentIds: number[]) {
  if (amendmentIds.length === 0) return [];
  const db = await getDb();
  if (!db) return [];
  const { amendmentLineItems } = await import("../drizzle/schema");
  return db
    .select()
    .from(amendmentLineItems)
    .where(inArray(amendmentLineItems.amendmentId, amendmentIds))
    .orderBy(amendmentLineItems.amendmentId, amendmentLineItems.id);
}

export async function getAmendmentsByBooking(bookingId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(amendments)
    .where(eq(amendments.bookingId, bookingId))
    .orderBy(desc(amendments.createdAt));
}

export async function getAllAmendments() {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select().from(amendments).orderBy(desc(amendments.createdAt));
  // Enrich with booking context and assignee name in bounded batches. The
  // amendment pipeline needs the booking owner and departure date visible so
  // staff can prioritise work without opening each booking.
  const bookingIds = Array.from(new Set(rows.map((a) => a.bookingId)));
  const assigneeIds = Array.from(new Set(rows.map((a) => a.assignedToId).filter(Boolean) as number[]));
  const bookingRows = bookingIds.length > 0
    ? await db.select({
        id: bookings.id,
        agentId: bookings.agentId,
        clientName: bookings.clientName,
        ptsRef: bookings.ptsRef,
        topdogRef: bookings.topdogRef,
        crmRef: bookings.crmRef,
        departureDate: bookings.departureDate,
      }).from(bookings).where(inArray(bookings.id, bookingIds))
    : [];
  const bookingAgentIds = Array.from(new Set(bookingRows.map((booking) => booking.agentId)));
  const assigneeRows = assigneeIds.length > 0
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, assigneeIds))
    : [];
  const bookingAgentRows = bookingAgentIds.length > 0
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, bookingAgentIds))
    : [];
  const bookingMap = new Map(bookingRows.map((b) => [b.id, b]));
  const assigneeMap = new Map(assigneeRows.map((u) => [u.id, u.name]));
  const bookingAgentMap = new Map(bookingAgentRows.map((user) => [user.id, user.name]));
  return rows.map((a) => ({
    ...a,
    clientName: bookingMap.get(a.bookingId)?.clientName ?? null,
    ptsRef: bookingMap.get(a.bookingId)?.ptsRef ?? null,
    topdogRef: bookingMap.get(a.bookingId)?.topdogRef ?? null,
    crmRef: bookingMap.get(a.bookingId)?.crmRef ?? null,
    bookingAgentId: bookingMap.get(a.bookingId)?.agentId ?? null,
    agentName: bookingAgentMap.get(bookingMap.get(a.bookingId)?.agentId ?? 0) ?? null,
    departureDate: bookingMap.get(a.bookingId)?.departureDate ?? null,
    assignedToName: a.assignedToId ? (assigneeMap.get(a.assignedToId) ?? null) : null,
  }));
}

export async function actionAmendment(amendmentId: number, adminId: number, expectedBookingId?: number, actor?: WorkActor, writer?: any) {
  return updateAmendmentPipeline(amendmentId, { pipelineStage: "Actioned", actionedById: adminId }, actor, expectedBookingId, writer);
}

export async function updateAmendmentPipeline(amendmentId: number, data: {
  pipelineStage?: "To Do" | "In Progress" | "Actioned";
  assignedToId?: number | null;
  actionedById?: number | null;
}, actor?: WorkActor, expectedBookingId?: number, writer?: any) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  return withWorkTransaction(db, writer, async tx => {
    const row = await lockWorkRequest(tx, amendments, amendmentId, expectedBookingId);
    const beforeStatus = amendmentWorkStatus(row);
    const now = new Date();
    const updateData: Record<string, unknown> = {};
    const performer = actor ?? (data.actionedById != null ? { id: data.actionedById } : undefined);
    if (data.pipelineStage !== undefined) {
      const afterStatus = data.pipelineStage;
      if (beforeStatus !== afterStatus) {
        await preserveAmendmentCompletion(tx, row);
        updateData.pipelineStage = afterStatus;
        updateData.status = afterStatus === "Actioned" ? "actioned" : "pending";
        updateData.actionedAt = afterStatus === "Actioned" ? now : null;
        updateData.actionedById = afterStatus === "Actioned" ? performer?.id ?? null : null;
        await appendStaffWorkEvent(tx, { domain: "amendment", requestId: row.id, bookingId: row.bookingId,
          eventType: beforeStatus === "Actioned" ? "reopened" : "status_changed", beforeStatus, afterStatus,
          requestType: row.isReimbursementDoc ? "reimbursement_doc" : null,
          actor: performer, occurredAt: now, receivedAt: row.createdAt });
      } else if (row.pipelineStage !== afterStatus) {
        // Reconcile an old action route's legacy stage without re-crediting or rewriting completion.
        updateData.pipelineStage = afterStatus;
      }
    }
    if (data.assignedToId !== undefined && data.assignedToId !== row.assignedToId) {
      updateData.assignedToId = data.assignedToId;
      await appendStaffWorkEvent(tx, { domain: "amendment", requestId: row.id, bookingId: row.bookingId,
        eventType: "assigned", beforeStatus, afterStatus: data.pipelineStage ?? beforeStatus,
        requestType: row.isReimbursementDoc ? "reimbursement_doc" : null,
        actor: performer, occurredAt: now, receivedAt: row.createdAt,
        metadata: { beforeAssigneeId: row.assignedToId, afterAssigneeId: data.assignedToId } });
    }
    if (Object.keys(updateData).length) await tx.update(amendments).set(updateData).where(eq(amendments.id, amendmentId));
    return { ...row, ...updateData };
  });
}

export async function rejectAmendment(amendmentId: number, adminId: number, reason: string, expectedBookingId?: number, actor?: WorkActor, writer?: any) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  return withWorkTransaction(db, writer, async tx => {
    const row = await lockWorkRequest(tx, amendments, amendmentId, expectedBookingId);
    if (row.status === "rejected") return row;
    await preserveAmendmentCompletion(tx, row);
    await preserveAmendmentRejection(tx, row);
    const now = new Date();
    await tx.update(amendments).set({ status: "rejected", rejectionReason: reason, rejectedAt: now, rejectedById: adminId }).where(eq(amendments.id, amendmentId));
    await appendStaffWorkEvent(tx, { domain: "amendment", requestId: row.id, bookingId: row.bookingId,
      eventType: "status_changed", beforeStatus: amendmentWorkStatus(row), afterStatus: "rejected",
      requestType: row.isReimbursementDoc ? "reimbursement_doc" : null,
      actor: actor ?? { id: adminId }, occurredAt: now, receivedAt: row.createdAt });
    return { ...row, status: "rejected" };
  });
}

// ─── Cancellations ────────────────────────────────────────────────────────────

export async function createCancellation(data: { bookingId: number; agentId: number }, writer?: any) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  return withWorkTransaction(db, writer, async tx => {
    await lockBookingCreationOwner(tx, data.bookingId, data.agentId);
    const result = await tx.insert(cancellations).values(data);
    return Number(result[0]?.insertId ?? result.insertId);
  });
}

export async function getAllCancellations() {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select().from(cancellations).orderBy(desc(cancellations.confirmedAt));
  // Enrich with booking info
  const bookingIds = Array.from(new Set(rows.map((c) => c.bookingId)));
  const bookingRows = bookingIds.length > 0
    ? await db.select({ id: bookings.id, clientName: bookings.clientName, ptsRef: bookings.ptsRef, topdogRef: bookings.topdogRef, agentId: bookings.agentId, departureDate: bookings.departureDate }).from(bookings).where(inArray(bookings.id, bookingIds))
    : [];
  const bookingMap = new Map(bookingRows.map((b) => [b.id, b]));
  // Enrich with agent names
  const agentIds = Array.from(new Set(bookingRows.map((b) => b.agentId).filter(Boolean)));
  const agentRows = agentIds.length > 0
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, agentIds))
    : [];
  const agentMap = new Map(agentRows.map((a) => [a.id, a.name]));
  return rows.map((c) => ({
    ...c,
    clientName: bookingMap.get(c.bookingId)?.clientName ?? null,
    ptsRef: bookingMap.get(c.bookingId)?.ptsRef ?? null,
    topdogRef: bookingMap.get(c.bookingId)?.topdogRef ?? null,
    agentName: agentMap.get(bookingMap.get(c.bookingId)?.agentId ?? 0) ?? null,
    departureDate: bookingMap.get(c.bookingId)?.departureDate ?? null,
    processed: !!c.processedById,
  }));
}

// ─── Refunds ──────────────────────────────────────────────────────────────────

export async function createRefund(data: {
  bookingId: number;
  agentId: number;
  refundType: "supplier" | "customer" | "both";
  supplierCount: number;
  amountToClient?: number;
  refundReason: string;
  clientBankName?: string; // already encrypted
  clientSortCode?: string; // already encrypted
  clientAccountNumber?: string; // already encrypted
  stepsTaken: string;
  suppliers: { supplierName: string; amountDue: number }[];
}, writer?: any) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  return withWorkTransaction(db, writer, async tx => {
  await lockBookingCreationOwner(tx, data.bookingId, data.agentId);
  const { suppliers, ...refundData } = data;
  const result = await tx.insert(refunds).values(refundData as any);
  const refundId = (result as any)[0]?.insertId ?? (result as any).insertId;
  if (suppliers.length > 0) {
    await tx.insert(refundSuppliers).values(
      suppliers.map((s) => ({ refundId, supplierName: s.supplierName, amountDue: String(s.amountDue) }))
    );
  }
  return refundId;
  });
}

export async function getRefundsByBooking(bookingId: number) {
  const db = await getDb();
  if (!db) return [];
  const refundRows = await db
    .select()
    .from(refunds)
    .where(eq(refunds.bookingId, bookingId))
    .orderBy(desc(refunds.createdAt));
  const result = [];
  for (const r of refundRows) {
    const suppliers = await db
      .select()
      .from(refundSuppliers)
      .where(eq(refundSuppliers.refundId, r.id));
    result.push({ ...r, suppliers });
  }
  return result;
}

type RefundPipelineListItem = {
  id: number;
  bookingId: number;
  refundType: "supplier" | "customer" | "both";
  amountToClient: string | number | null;
  refundReason: string;
  pipelineStage: "New Refund Request" | "Query" | "Acknowledged by Supplier" | "Refund Sent to PTS" | "Refund Received in JLT" | "Refund Processed";
  assignedToId: number | null;
  expectedRefundDate: Date | null;
  status: "pending" | "processing" | "completed";
  createdAt: Date;
  updatedAt: Date;
  clientName: string | null;
  ptsRef: string | null;
  topdogRef: string | null;
  assignedToName: string | null;
  suppliers: { supplierName: string; amountDue: number }[];
};

export async function getAllRefunds() {
  // Run the board read as one native, read-only MySQL query. This bypasses the
  // production ORM path that was hanging while resolving the complete refund
  // history. It deliberately carries only operational board fields; encrypted
  // bank details remain in the admin detail query for an individual booking.
  await getDb();
  if (!_pool) return [];

  const [rows] = await _pool.query<mysql.RowDataPacket[]>(`
    SELECT
      r.id,
      r.bookingId,
      r.refundType,
      r.amountToClient,
      r.refundReason,
      r.pipelineStage,
      r.assignedToId,
      r.expectedRefundDate,
      r.status,
      r.createdAt,
      r.updatedAt,
      b.clientName,
      b.ptsRef,
      b.topdogRef,
      assignee.name AS assignedToName,
      supplier.supplierName,
      supplier.amountDue
    FROM refunds AS r
    LEFT JOIN bookings AS b ON b.id = r.bookingId
    LEFT JOIN users AS assignee ON assignee.id = r.assignedToId
    LEFT JOIN refund_suppliers AS supplier ON supplier.refundId = r.id
    ORDER BY r.createdAt DESC, supplier.id ASC
  `);

  const refundsById = new Map<number, RefundPipelineListItem>();
  for (const row of rows) {
    const refundId = Number(row.id);
    let refund = refundsById.get(refundId);
    if (!refund) {
      refund = {
        id: refundId,
        bookingId: Number(row.bookingId),
        refundType: row.refundType as RefundPipelineListItem["refundType"],
        amountToClient: row.amountToClient == null ? null : (row.amountToClient as string | number),
        refundReason: String(row.refundReason),
        pipelineStage: row.pipelineStage as RefundPipelineListItem["pipelineStage"],
        assignedToId: row.assignedToId === null ? null : Number(row.assignedToId),
        expectedRefundDate: row.expectedRefundDate == null ? null : new Date(row.expectedRefundDate as string | Date),
        status: row.status as RefundPipelineListItem["status"],
        createdAt: new Date(row.createdAt as string | Date),
        updatedAt: new Date(row.updatedAt as string | Date),
        clientName: row.clientName == null ? null : String(row.clientName),
        ptsRef: row.ptsRef == null ? null : String(row.ptsRef),
        topdogRef: row.topdogRef == null ? null : String(row.topdogRef),
        assignedToName: row.assignedToName == null ? null : String(row.assignedToName),
        suppliers: [],
      };
      refundsById.set(refundId, refund);
    }
    if (row.supplierName !== null && row.supplierName !== undefined) {
      refund.suppliers.push({ supplierName: String(row.supplierName), amountDue: Number(row.amountDue) });
    }
  }
  return Array.from(refundsById.values());
}

export async function updateRefundPipeline(refundId: number, data: {
  pipelineStage?: "New Refund Request" | "Query" | "Acknowledged by Supplier" | "Refund Sent to PTS" | "Refund Received in JLT" | "Refund Processed";
  assignedToId?: number | null;
  expectedRefundDate?: Date | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const updateData: Record<string, unknown> = {};
  if (data.pipelineStage !== undefined) updateData.pipelineStage = data.pipelineStage;
  if (data.assignedToId !== undefined) updateData.assignedToId = data.assignedToId;
  if (data.expectedRefundDate !== undefined) updateData.expectedRefundDate = data.expectedRefundDate;
  if (data.pipelineStage === "Refund Processed") updateData.expectedRefundDate = null;
  await db.update(refunds).set(updateData as any).where(eq(refunds.id, refundId));
  const result = await db.select().from(refunds).where(eq(refunds.id, refundId)).limit(1);
  return result[0];
}

export async function deleteRefundById(refundId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.delete(refunds).where(eq(refunds.id, refundId));
}

// ─── Commission Due ───────────────────────────────────────────────────────────

export async function getCommissionDueBookings() {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const now = new Date();
  const nextUtcDay = new Date(Date.UTC(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1,
  ));
  // The review queue contains only final-supplier-payment hand-off files. It
  // never reopens an already agent-ready booking or one with a claim record.
  // Timestamp columns use UTC calendar days. Keep the whole current day, not
  // just dates before the current time; the shared predicate remains authority.
  const rows = await db.select().from(bookings).where(and(
    inArray(bookings.currentStage, Array.from(COMMISSION_REVIEW_ELIGIBLE_STAGES)),
    not(gte(bookings.finalSupplierPaymentDate, nextUtcDay)),
  )).orderBy(desc(bookings.finalSupplierPaymentDate));
  const candidates = rows.filter((booking) => isBookingReadyForCommissionReview(booking, now));
  const bookingIds = candidates.map((booking) => booking.id);
  if (bookingIds.length === 0) return [];

  const claimedBookingIds = new Set((await db
    .select({ bookingId: commissionClaims.bookingId })
    .from(commissionClaims)
    .where(inArray(commissionClaims.bookingId, bookingIds)))
    .map((claim) => claim.bookingId));

  return candidates.filter((booking) => !claimedBookingIds.has(booking.id));
}

/**
 * Staff-approved bookings for which the agent has not yet submitted a claim.
 * This is deliberately separate from Commission Due: these records have
 * already passed review and must never be presented as new review work.
 */
export async function getAgentReadyUnclaimedBookings() {
  const db = await getDb();
  if (!db) return [];

  const rows = await db
    .select()
    .from(bookings)
    .where(eq(bookings.currentStage, "Commission Claimable"))
    .orderBy(desc(bookings.finalSupplierPaymentDate));
  const bookingIds = rows.map((booking) => booking.id);
  if (bookingIds.length === 0) return [];

  const claimedBookingIds = new Set((await db
    .select({ bookingId: commissionClaims.bookingId })
    .from(commissionClaims)
    .where(inArray(commissionClaims.bookingId, bookingIds)))
    .map((claim) => claim.bookingId));

  return rows.filter((booking) => !claimedBookingIds.has(booking.id));
}

// ─── Notification Templates ───────────────────────────────────────────────────

export async function getNotificationTemplates() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(notificationTemplates).orderBy(notificationTemplates.triggerKey);
}

export async function getNotificationTemplate(triggerKey: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(notificationTemplates)
    .where(eq(notificationTemplates.triggerKey, triggerKey))
    .limit(1);
  return result[0];
}

export async function upsertNotificationTemplate(data: {
  triggerKey: string;
  label: string;
  subject: string;
  bodyHtml: string;
  recipientType: "agent" | "admin" | "both";
  updatedById: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db
    .insert(notificationTemplates)
    .values(data)
    .onDuplicateKeyUpdate({
      set: {
        label: data.label,
        subject: data.subject,
        bodyHtml: data.bodyHtml,
        recipientType: data.recipientType,
        updatedById: data.updatedById,
      },
    });
}

// ─── System Settings ─────────────────────────────────────────────────────────

export async function getSystemSetting(key: string): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(systemSettings).where(eq(systemSettings.key, key)).limit(1);
  return rows[0]?.value ?? null;
}

export async function setSystemSetting(key: string, value: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db
    .insert(systemSettings)
    .values({ key, value })
    .onDuplicateKeyUpdate({ set: { value } });
}

export async function areNotificationsPaused(): Promise<boolean> {
  const val = await getSystemSetting("notifications_paused");
  return val === "true";
}

// ─── In-App Notifications ─────────────────────────────────────────────────────

export async function createInAppNotification(data: {
  userId: number;
  bookingId?: number;
  message: string;
  linkUrl?: string;
  isUrgent?: boolean;
}) {
  // Respect global notifications kill-switch
  if (await areNotificationsPaused()) {
    console.log("[Notifications] Paused — skipping in-app notification:", data.message.slice(0, 60));
    return;
  }
  const db = await getDb();
  if (!db) return;
  await db.insert(inAppNotifications).values(data);
}

export async function getInAppNotifications(userId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(inAppNotifications)
    .where(eq(inAppNotifications.userId, userId))
    .orderBy(desc(inAppNotifications.createdAt))
    .limit(50);
}

export async function markNotificationsRead(userId: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(inAppNotifications)
    .set({ isRead: true })
    .where(and(eq(inAppNotifications.userId, userId), eq(inAppNotifications.isRead, false)));
}

export async function getUnreadNotificationCount(userId: number) {
  const db = await getDb();
  if (!db) return 0;
  const result = await db
    .select({ count: sql<number>`count(*)` })
    .from(inAppNotifications)
    .where(and(eq(inAppNotifications.userId, userId), eq(inAppNotifications.isRead, false)));
  return Number(result[0]?.count ?? 0);
}

// ─── Commission Claims ────────────────────────────────────────────────────────

export async function createCommissionClaim(bookingId: number, agentId: number, bookingType: "lapland" | "cruise" | "disney" | "other" = "other", grossAmount?: number, initialStatus?: "pending" | "processing" | "awaiting_payment", extraFields?: {
  paidAt?: Date;
  paidById?: number;
  bookingCompleteConfirmed?: boolean;
  bookingCompleteConfirmedAt?: Date;
  hasKeyTransferSupplier?: boolean;
  keyTransferSupplierDeclaredAt?: Date;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const outcome = await db.transaction(async tx => {
    // VAT and owner must come from the same locked parent as the child write.
    const [booking] = await tx
      .select({ commissionVat: bookings.commissionVat, agentId: bookings.agentId })
      .from(bookings)
      .where(eq(bookings.id, bookingId))
      .limit(1)
      .for("update");
    if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
    if (booking.agentId !== agentId) {
      throw new TRPCError({ code: "CONFLICT", message: "The booking agent has changed. Refresh and try again." });
    }
    // Prevent duplicate claims, but never return an inconsistent legacy owner.
    const existing = await tx
      .select()
      .from(commissionClaims)
      .where(eq(commissionClaims.bookingId, bookingId))
      .limit(1);
    if (existing.length > 0) {
      if (existing[0].agentId !== booking.agentId) {
        throw new TRPCError({ code: "CONFLICT", message: "The claim does not match the booking agent. Refresh and try again." });
      }
      return { claim: existing[0], notify: false };
    }
    // VAT is entered at the Commission Due stage and stored against the booking.
    // Every claim-creation path must inherit it so Commission Management and
    // remittance processing use the same VAT figure.
    try {
      await tx.insert(commissionClaims).values({
        bookingId,
        agentId,
        bookingType,
        grossAmount: grossAmount?.toString() ?? null,
        vatAmount: booking?.commissionVat ?? null,
        ...(initialStatus ? { status: initialStatus } : {}),
        ...(extraFields ?? {}),
      });
    } catch (error: any) {
      // Retain the database unique constraint as the final duplicate safeguard.
      if (error?.code !== "ER_DUP_ENTRY" && error?.cause?.code !== "ER_DUP_ENTRY") throw error;
    }
    const result = await tx
      .select()
      .from(commissionClaims)
      .where(eq(commissionClaims.bookingId, bookingId))
      .limit(1);
    if (result[0] && result[0].agentId !== booking.agentId) {
      throw new TRPCError({ code: "CONFLICT", message: "The claim does not match the booking agent. Refresh and try again." });
    }
    return { claim: result[0], notify: true };
  });
  // Notify Orbit only after successful commit; existing claims have no new event.
  if (outcome.notify) {
    import("./orbit-sync").then(({ pushClaimStatusToOrbit }) => pushClaimStatusToOrbit(bookingId)).catch(() => {});
  }
  return outcome.claim;
}

export async function getCommissionClaimsByAgent(agentId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(commissionClaims)
    .where(eq(commissionClaims.agentId, agentId))
    .orderBy(desc(commissionClaims.claimedAt));
}

export async function getAllCommissionClaims() {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(commissionClaims)
    .orderBy(desc(commissionClaims.claimedAt));
}

export async function markCommissionPaid(claimIds: number[], paidById: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const now = new Date();
  for (const id of claimIds) {
    const claimRows = await db
      .select({ bookingId: commissionClaims.bookingId })
      .from(commissionClaims)
      .where(eq(commissionClaims.id, id))
      .limit(1);
    const bookingId = claimRows[0]?.bookingId;
    await db
      .update(commissionClaims)
      .set({ status: "awaiting_payment", paidAt: now, paidById })
      .where(eq(commissionClaims.id, id));
    // Processing in PTS is not the same as paying the agent. Keep the booking
    // in the dedicated payment-run stage until its remittance confirms payment.
    if (bookingId) {
      await updateBookingStage(bookingId, "Commission Due for Payment", paidById);
    }
    // Notify Orbit (fire-and-forget) — fetch bookingId for this claim
    if (bookingId) {
      import("./orbit-sync").then(({ pushClaimStatusToOrbit }) => pushClaimStatusToOrbit(bookingId)).catch(() => {});
    }
  }
}

// Receiving owners are server-verified separately from the authenticated audit actor.
export async function markCommissionAgentPaid(claimIds: number[], movedById: number, receivingAgentIds: readonly number[] = [movedById]) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const ids = Array.from(new Set(claimIds)).sort((a, b) => a - b);
  if (ids.length === 0) return;
  // Discovery is not authorization: handover may commit before these locks.
  const claimRows = await db
    .select({ id: commissionClaims.id, bookingId: commissionClaims.bookingId })
    .from(commissionClaims)
    .where(inArray(commissionClaims.id, ids));
  if (claimRows.length !== ids.length) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Commission claim not found." });
  }
  const bookingIds = Array.from(new Set(claimRows.map(claim => claim.bookingId))).sort((a, b) => a - b);
  const settledBookingIds = await db.transaction(async tx => {
    // Match handover's parent-before-financial-row order, including batch calls.
    for (const bookingId of bookingIds) {
      const [booking] = await tx.select({ id: bookings.id })
        .from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
    }
    const lockedClaims = [];
    for (const id of ids) {
      const [claim] = await tx.select().from(commissionClaims)
        .where(eq(commissionClaims.id, id)).limit(1).for("update");
      if (!claim) throw new TRPCError({ code: "NOT_FOUND", message: "Commission claim not found." });
      if (claim.bookingId !== claimRows.find(row => row.id === id)?.bookingId
        || !receivingAgentIds.includes(claim.agentId)
        || (claim.status !== "awaiting_payment" && claim.status !== "paid")) {
        throw new TRPCError({ code: "CONFLICT", message: "The commission claim has changed. Refresh and try again." });
      }
      if (claim.agentPaymentReceivedAt != null || claim.agentPaymentReceivedById != null) {
        // Only a complete receipt on a settled claim by this same authenticated
        // actor can replay. Partial evidence and other actors remain conflicts.
        if (claim.status === "paid" && claim.agentPaymentReceivedAt != null
          && claim.agentPaymentReceivedById === movedById) continue;
        throw new TRPCError({ code: "CONFLICT", message: "The commission claim has changed. Refresh and try again." });
      }
      lockedClaims.push(claim);
    }
    const receivedAt = new Date();
    const settledBookingIds: number[] = [];
    for (const claim of lockedClaims) {
      const bookingId = claim.bookingId;
      await tx.update(commissionClaims).set({
        ...(claim.status === "awaiting_payment" ? { status: "paid" as const } : {}),
        agentPaymentReceivedAt: receivedAt,
        agentPaymentReceivedById: movedById,
      }).where(eq(commissionClaims.id, claim.id));
      // Remittance settlement is already final; its optional receipt must never
      // move the booking, duplicate settlement history or rewrite processing data.
      if (claim.status === "awaiting_payment") {
        await updateBookingStage(bookingId, "Commission Paid", movedById, tx);
        settledBookingIds.push(bookingId);
      }
      await createNote({
        bookingId,
        authorId: movedById,
        content: "[System] Agent confirmed that their commission payment has been received.",
        isInternal: true,
      }, tx);
    }
    return Array.from(new Set(settledBookingIds)).sort((a, b) => a - b);
  });
  // Only legacy settlement changes the payment status sent to Orbit, after commit.
  for (const bookingId of settledBookingIds) {
    import("./orbit-sync").then(({ pushClaimStatusToOrbit }) => pushClaimStatusToOrbit(bookingId)).catch(() => {});
  }
}

/**
 * Record a commission that was already paid outside the Portal's normal claim
 * workflow. This is deliberately a single transaction so the claim ledger,
 * booking stage, stage history and internal audit note can never drift apart.
 * It must only be used for legacy/historical records where no Portal claim
 * exists; it does not send an agent notification or create a payment run.
 */
export async function recordHistoricalCommissionPaid(data: {
  bookingId: number;
  agentId: number;
  grossAmount: number;
  vatAmount: number | null;
  paidAt: Date;
  recordedById: number;
  auditNote: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");

  return db.transaction(async (tx) => {
    const bookingRows = await tx
      .select({ id: bookings.id, agentId: bookings.agentId, currentStage: bookings.currentStage })
      .from(bookings)
      .where(eq(bookings.id, data.bookingId))
      .limit(1)
      .for("update");
    const booking = bookingRows[0];
    if (!booking) throw new Error("Booking not found");
    if (booking.agentId !== data.agentId) throw new Error("Booking agent does not match the historical commission record.");

    const existingClaims = await tx
      .select()
      .from(commissionClaims)
      .where(eq(commissionClaims.bookingId, data.bookingId))
      .limit(1);

    const existingClaim = existingClaims[0];
    if (existingClaim && !canReconcileHistoricalCommissionClaim(existingClaim)) {
      throw new Error("A commission claim already exists for this booking.");
    }

    const grossAmount = data.grossAmount.toFixed(2);
    const vatAmount = data.vatAmount === null ? null : data.vatAmount.toFixed(2);
    if (existingClaim) {
      // Some imported files have an old top-up marker but never entered the
      // financial claim workflow. Reconcile that non-financial marker rather
      // than creating a second claim for the same booking.
      await tx.update(commissionClaims).set({
        status: "paid",
        grossAmount,
        vatAmount,
        paidAt: data.paidAt,
        paidById: data.recordedById,
        topUpAmountPence: null,
        topUpNote: null,
        topUpRequestedAt: null,
        topUpRequestedById: null,
        topUpNotifiedAt: null,
        topUpResolvedAt: null,
      }).where(eq(commissionClaims.id, existingClaim.id));
    } else {
      await tx.insert(commissionClaims).values({
        bookingId: data.bookingId,
        agentId: data.agentId,
        bookingType: "other",
        claimedAt: data.paidAt,
        status: "paid",
        grossAmount,
        vatAmount,
        paidAt: data.paidAt,
        paidById: data.recordedById,
      });
    }
    await tx.update(bookings).set({
      expectedCommission: grossAmount,
      commissionVat: vatAmount,
      currentStage: "Commission Paid",
    }).where(eq(bookings.id, data.bookingId));
    await tx.insert(pipelineHistory).values({
      bookingId: data.bookingId,
      fromStage: booking.currentStage,
      toStage: "Commission Paid",
      movedById: data.recordedById,
      movedAt: new Date(),
    });
    await tx.insert(notes).values({
      bookingId: data.bookingId,
      authorId: data.recordedById,
      content: data.auditNote,
      isInternal: true,
      isReadByAdmin: true,
    });

    const claims = await tx
      .select()
      .from(commissionClaims)
      .where(eq(commissionClaims.bookingId, data.bookingId))
      .limit(1);
    return claims[0];
  });
}

export async function getCommissionClaimByBooking(bookingId: number, writer?: BookingWriter) {
  const db = writer ?? await getDb();
  if (!db) return undefined;
  const query = db.select().from(commissionClaims).where(eq(commissionClaims.bookingId, bookingId)).limit(1);
  const result = await (writer ? query.for("update") : query);
  return result[0];
}

export async function deleteCommissionClaim(claimId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.delete(commissionClaims).where(eq(commissionClaims.id, claimId));
}

export async function updateCommissionVat(claimId: number, vatAmount: number | null) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.update(commissionClaims).set({ vatAmount: vatAmount !== null ? String(vatAmount) : null }).where(eq(commissionClaims.id, claimId));
}

// ─── Orbit Financial Snapshots ───────────────────────────────────────────────

export async function getOrbitFinancialSnapshotByBooking(bookingId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(orbitFinancialSnapshots)
    .where(eq(orbitFinancialSnapshots.bookingId, bookingId))
    .limit(1);
  return result[0];
}

export async function createOrbitFinancialSnapshot(data: typeof orbitFinancialSnapshots.$inferInsert) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const [result] = await db.insert(orbitFinancialSnapshots).values(data);
  const id = Number((result as any).insertId);
  const stored = await db.select().from(orbitFinancialSnapshots).where(eq(orbitFinancialSnapshots.id, id)).limit(1);
  return stored[0];
}

export async function updateOrbitFinancialSnapshot(
  snapshotId: number,
  data: Partial<typeof orbitFinancialSnapshots.$inferInsert>
) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.update(orbitFinancialSnapshots).set(data).where(eq(orbitFinancialSnapshots.id, snapshotId));
  const stored = await db.select().from(orbitFinancialSnapshots).where(eq(orbitFinancialSnapshots.id, snapshotId)).limit(1);
  return stored[0];
}

/**
 * Accept one newer, complete Orbit financial snapshot. The Portal mirrors
 * Orbit's live gross price, margin percentage and expected commission only
 * before the financial claim lifecycle begins. A later update is retained as a
 * snapshot and logged as a review exception rather than silently changing a
 * claim, remittance or agent payment record.
 */
export async function applyOrbitFinancialSnapshot(data: {
  bookingId: number;
  snapshot: OrbitFinancialSnapshotPayload;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");

  const snapshotAt = new Date(data.snapshot.financialSnapshotAt);
  const incomingRevision = data.snapshot.financialRevision.toLowerCase();
  const snapshotValues = {
    bookingId: data.bookingId,
    crmRef: data.snapshot.crmRef,
    currency: data.snapshot.currency,
    grossBookingValue: data.snapshot.grossBookingValue === null ? null : String(data.snapshot.grossBookingValue),
    totalNetCost: data.snapshot.totalNetCost === null ? null : String(data.snapshot.totalNetCost),
    netCostSubtotal: data.snapshot.netCostSubtotal === null ? null : String(data.snapshot.netCostSubtotal),
    netCostStatus: data.snapshot.netCostStatus,
    missingNetCostProducts: data.snapshot.missingNetCostProducts,
    grossMargin: data.snapshot.grossMargin === null ? null : String(data.snapshot.grossMargin),
    marginPct: data.snapshot.marginPct === null ? null : String(data.snapshot.marginPct),
    expectedCommission: data.snapshot.expectedCommission === null ? null : String(data.snapshot.expectedCommission),
    financialRevision: incomingRevision,
    financialSnapshotAt: snapshotAt,
    receivedAt: new Date(),
  } as const;

  const apply = async (tx: any) => {
    const bookingRows = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.id, data.bookingId))
      .limit(1).for("update");
    const booking = bookingRows[0];
    if (!booking) throw new Error("Booking not found");
    if (normaliseBookingReference(booking.crmRef) && normaliseBookingReference(booking.crmRef) !== normaliseBookingReference(data.snapshot.crmRef)) {
      throw new Error("The supplied Orbit booking reference does not match this Portal booking.");
    }

    const existingSnapshots = await tx
      .select()
      .from(orbitFinancialSnapshots)
      .where(eq(orbitFinancialSnapshots.bookingId, data.bookingId))
      .limit(1);
    const existingSnapshot = existingSnapshots[0];
    if (existingSnapshot?.financialRevision === incomingRevision) {
      return {
        bookingId: data.bookingId,
        financialRevision: incomingRevision,
        idempotent: true as const,
        stale: false as const,
        outcome: null,
        valuesChanged: false,
      };
    }
    if (existingSnapshot && snapshotAt.getTime() < new Date(existingSnapshot.financialSnapshotAt).getTime()) {
      return {
        bookingId: data.bookingId,
        financialRevision: existingSnapshot.financialRevision,
        idempotent: false as const,
        stale: true as const,
        outcome: null,
        valuesChanged: false,
      };
    }

    const references = await assertBookingReferencesAvailable(tx, { crmRef: data.snapshot.crmRef }, booking);

    if (existingSnapshot) {
      await tx
        .update(orbitFinancialSnapshots)
        .set(snapshotValues)
        .where(eq(orbitFinancialSnapshots.id, existingSnapshot.id));
    } else {
      await tx.insert(orbitFinancialSnapshots).values(snapshotValues);
    }

    const claims = await tx
      .select({ id: commissionClaims.id })
      .from(commissionClaims)
      .where(eq(commissionClaims.bookingId, data.bookingId))
      .limit(1);
    const decision = decideOrbitFinancialSync({
      currentStage: booking.currentStage,
      hasCommissionClaim: Boolean(claims[0]),
    });

    const nextBookingFields = buildOrbitBookingFinancialFields(data.snapshot);
    const valuesChanged = decision.outcome === "applied"
      && hasOrbitBookingFinancialChange(booking, nextBookingFields);

    if (valuesChanged) {
      await tx
        .update(bookings)
        .set(nextBookingFields)
        .where(eq(bookings.id, data.bookingId));
    }
    if (!normaliseBookingReference(booking.crmRef)) {
      await tx
        .update(bookings)
        .set({ crmRef: references.crmRef })
        .where(eq(bookings.id, data.bookingId));
    }

    await tx.insert(orbitFinancialSyncEvents).values({
      bookingId: data.bookingId,
      financialRevision: incomingRevision,
      outcome: decision.outcome,
      reason: decision.reason,
      grossBookingValue: snapshotValues.grossBookingValue,
      marginPct: snapshotValues.marginPct,
      expectedCommission: snapshotValues.expectedCommission,
      snapshotAt,
    });

    return {
      bookingId: data.bookingId,
      financialRevision: incomingRevision,
      idempotent: false as const,
      stale: false as const,
      outcome: decision.outcome,
      reason: decision.reason,
      valuesChanged,
    };
  };
  return withBookingReferenceLock<Awaited<ReturnType<typeof apply>>>((locked) => locked.transaction(apply));
}

export async function getOrbitFinancialSyncStatus(bookingId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const [snapshotRows, eventRows, claimRows] = await Promise.all([
    db.select().from(orbitFinancialSnapshots).where(eq(orbitFinancialSnapshots.bookingId, bookingId)).limit(1),
    db.select().from(orbitFinancialSyncEvents)
      .where(eq(orbitFinancialSyncEvents.bookingId, bookingId))
      .orderBy(desc(orbitFinancialSyncEvents.receivedAt))
      .limit(8),
    db.select({ id: commissionClaims.id, status: commissionClaims.status })
      .from(commissionClaims)
      .where(eq(commissionClaims.bookingId, bookingId))
      .limit(1),
  ]);
  return {
    snapshot: snapshotRows[0] ?? null,
    events: eventRows,
    commissionClaim: claimRows[0] ?? null,
  };
}

// ─── Password Reset Tokens ────────────────────────────────────────────────────
export async function createPasswordResetToken(userId: number, token: string, expiresAt: Date) {
  await assertAgentNotMerged(userId);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  // Invalidate any existing unused tokens for this user
  await db
    .delete(passwordResetTokens)
    .where(and(eq(passwordResetTokens.userId, userId)));
  await db.insert(passwordResetTokens).values({ userId, token, expiresAt });
}

export async function getPasswordResetToken(token: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(passwordResetTokens)
    .where(eq(passwordResetTokens.token, token))
    .limit(1);
  return result[0];
}

export async function markPasswordResetTokenUsed(tokenId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db
    .update(passwordResetTokens)
    .set({ usedAt: new Date() })
    .where(eq(passwordResetTokens.id, tokenId));
}

// ─── User Profile ─────────────────────────────────────────────────────────────

export async function updateUserProfile(
  userId: number,
  data: { name?: string; email?: string; phone?: string; crmEmail?: string | null }
) {
  await assertAgentNotMerged(userId);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const updateSet: Record<string, unknown> = {};
  if (data.name !== undefined) updateSet.name = data.name;
  if (data.email !== undefined) updateSet.email = data.email;
  if (data.phone !== undefined) updateSet.phone = data.phone;
  if (data.crmEmail !== undefined) updateSet.crmEmail = data.crmEmail || null;
  if (Object.keys(updateSet).length === 0) return;
  await db.update(users).set(updateSet as any).where(writableAgentUser(userId));
}

export async function getPtsMissingPaymentDate() {
  const db = await getDb();
  if (!db) return [];
  // Bookings in "Added to PTS" stage with no finalSupplierPaymentDate, not dismissed, joined with agent name
  const result = await db
    .select({
      booking: bookings,
      agentName: users.name,
      agentEmail: users.email,
    })
    .from(bookings)
    .leftJoin(users, eq(bookings.agentId, users.id))
    .where(
      and(
        eq(bookings.currentStage, "Added to PTS"),
        sql`${bookings.finalSupplierPaymentDate} IS NULL`,
        eq(bookings.paymentDateDismissed, false),
        not(eq(bookings.currentStage, "Cancelled"))
      )
    )
    .orderBy(bookings.createdAt);
  return result.map(({ booking, agentName, agentEmail }) => ({
    ...booking,
     agentName: agentName ?? null,
    agentEmail: agentEmail ?? null,
  }));
}

export async function getCommissionClaimableMissingPaymentDate() {
  const db = await getDb();
  if (!db) return [];
  const result = await db
    .select({
      booking: bookings,
      agentName: users.name,
      agentEmail: users.email,
    })
    .from(bookings)
    .leftJoin(users, eq(bookings.agentId, users.id))
    .where(
      and(
        eq(bookings.currentStage, "Commission Claimable"),
        sql`${bookings.finalSupplierPaymentDate} IS NULL`,
        eq(bookings.paymentDateDismissed, false)
      )
    )
    .orderBy(bookings.createdAt);
  return result.map(({ booking, agentName, agentEmail }) => ({
    ...booking,
    agentName: agentName ?? null,
    agentEmail: agentEmail ?? null,
  }));
}

// ─── Reimbursement Documents ──────────────────────────────────────────────────

export async function getReimbursementDocs(bookingId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select({
      id: reimbursementDocs.id,
      bookingId: reimbursementDocs.bookingId,
      fileUrl: reimbursementDocs.fileUrl,
      fileName: reimbursementDocs.fileName,
      mimeType: reimbursementDocs.mimeType,
      uploadedAt: reimbursementDocs.uploadedAt,
      uploaderName: users.name,
    })
    .from(reimbursementDocs)
    .leftJoin(users, eq(reimbursementDocs.uploadedById, users.id))
    .where(eq(reimbursementDocs.bookingId, bookingId))
    .orderBy(reimbursementDocs.uploadedAt);
}

export async function addReimbursementDoc(params: {
  bookingId: number;
  uploadedById: number;
  fileUrl: string;
  fileName: string;
  mimeType?: string;
}, writer?: BookingWriter) {
  const db = writer ?? await getDb();
  if (!db) return;
  await db.insert(reimbursementDocs).values({
    bookingId: params.bookingId,
    uploadedById: params.uploadedById,
    fileUrl: params.fileUrl,
    fileName: params.fileName,
    mimeType: params.mimeType ?? null,
  });
}

// Get all booking IDs that have at least one unread agent message (for Kanban badges)
export async function getUnreadBookingIds(): Promise<number[]> {
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select({ bookingId: notes.bookingId, authorId: notes.authorId })
    .from(notes)
    .where(and(eq(notes.isInternal, false), eq(notes.isReadByAdmin, false), not(like(notes.content, '[System]%'))));
  // Only include notes authored by agents
  const result = new Set<number>();
  for (const row of rows) {
    const author = await getUserById(row.authorId);
    if (author?.role === 'agent') result.add(row.bookingId);
  }
  return Array.from(result);
}

// ─── Admin Notification Preferences ──────────────────────────────────────────

export async function getAdminNotifPrefs(userId: number) {
  const db = await getDb();
  if (!db) return [];
  const { adminNotificationPrefs } = await import("../drizzle/schema");
  return db.select().from(adminNotificationPrefs).where(eq(adminNotificationPrefs.userId, userId));
}

export async function upsertAdminNotifPref(userId: number, triggerKey: string, emailEnabled: boolean) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const { adminNotificationPrefs } = await import("../drizzle/schema");
  // Check if row exists
  const existing = await db
    .select()
    .from(adminNotificationPrefs)
    .where(and(eq(adminNotificationPrefs.userId, userId), eq(adminNotificationPrefs.triggerKey, triggerKey)))
    .limit(1);
  if (existing[0]) {
    await db
      .update(adminNotificationPrefs)
      .set({ emailEnabled })
      .where(and(eq(adminNotificationPrefs.userId, userId), eq(adminNotificationPrefs.triggerKey, triggerKey)));
  } else {
    await db.insert(adminNotificationPrefs).values({ userId, triggerKey, emailEnabled });
  }
}

// Check if a specific admin has email enabled for a trigger key (default: true if no row)
export async function isAdminEmailEnabledForTrigger(userId: number, triggerKey: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return true;
  const { adminNotificationPrefs } = await import("../drizzle/schema");
  const rows = await db
    .select()
    .from(adminNotificationPrefs)
    .where(and(eq(adminNotificationPrefs.userId, userId), eq(adminNotificationPrefs.triggerKey, triggerKey)))
    .limit(1);
  if (!rows[0]) return true; // default: enabled
  return rows[0].emailEnabled;
}

// ─── Admin Tasks ──────────────────────────────────────────────────────────────

export async function createAdminTask(data: {
  title: string;
  description?: string;
  priority?: "low" | "medium" | "high" | "urgent";
  assigneeId?: number;
  createdById: number;
  dueDate?: Date;
  linkedType?: "booking" | "amendment" | "refund" | "cancellation" | "none";
  linkedId?: number;
  sourceNoteId?: number;
  createdFrom?: "manual" | "booking_mention";
  recurrenceRule?: "none" | "daily" | "weekly" | "fortnightly" | "monthly";
  recurrenceInterval?: number;
}) {
  await assertNewAdminTaskAssignee(data.assigneeId);
  const db = await getDb();
  if (!db || !_pool) throw new Error("DB unavailable");
  // The live table accepts this exact prepared statement through mysql2. Do not
  // route task lifecycle writes through Drizzle's raw execute path: it has
  // incorrectly rejected valid Date values/parameters in this environment.
  try {
    const [result] = await _pool.execute(
      `INSERT INTO admin_tasks (
        title, description, priority, assigneeId, createdById, dueDate,
        linkedType, linkedId, sourceNoteId, createdFrom,
        recurrenceRule, recurrenceInterval
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.title,
        data.description ?? null,
        data.priority ?? "medium",
        data.assigneeId ?? null,
        data.createdById,
        data.dueDate ?? null,
        data.linkedType ?? "none",
        data.linkedId ?? null,
        data.sourceNoteId ?? null,
        data.createdFrom ?? "manual",
        data.recurrenceRule ?? "none",
        data.recurrenceInterval ?? 1,
      ],
    );
    return getAdminTaskById(Number((result as any).insertId));
  } catch (error: any) {
    if (error?.code !== "ER_BAD_FIELD_ERROR") throw error;

    const requestedRecurrence = data.recurrenceRule ?? "none";
    if (requestedRecurrence !== "none") {
      throw new Error("Recurring tasks need the admin_tasks recurrence migration. Please apply migration 0146 before creating a repeating task.");
    }

    // Keep one-off tasks available on a live database awaiting migration 0146.
    const [legacyResult] = await _pool.execute(
      `INSERT INTO admin_tasks (
        title, description, priority, assigneeId, createdById, dueDate,
        linkedType, linkedId, sourceNoteId, createdFrom
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.title,
        data.description ?? null,
        data.priority ?? "medium",
        data.assigneeId ?? null,
        data.createdById,
        data.dueDate ?? null,
        data.linkedType ?? "none",
        data.linkedId ?? null,
        data.sourceNoteId ?? null,
        data.createdFrom ?? "manual",
      ],
    );
    return getAdminTaskById(Number((legacyResult as any).insertId));
  }
}

export async function getAllAdminTasks() {
  const db = await getDb();
  if (!db) return [];
  try {
    return await db.select().from(adminTasks).orderBy(desc(adminTasks.createdAt));
  } catch (error) {
    // Recurrence was introduced after the task workbench was already live. Keep
    // the whole team task list usable if a production database has not yet been
    // given those optional columns; the values simply fall back to non-recurring.
    console.error("[Tasks] Falling back to legacy-compatible task list", error);
    const [rows] = await db.execute(sql`
      SELECT
        id, title, description, status, priority, assigneeId, createdById,
        dueDate, linkedType, linkedId,
        NULL AS sourceNoteId,
        'manual' AS createdFrom,
        NULL AS acknowledgedAt,
        NULL AS acknowledgedById,
        NULL AS completedAt,
        NULL AS completedById,
        'none' AS recurrenceRule,
        1 AS recurrenceInterval,
        createdAt, updatedAt
      FROM admin_tasks
      ORDER BY createdAt DESC
    `);
    return rows as unknown as typeof adminTasks.$inferSelect[];
  }
}

export async function getAdminTasksByBooking(bookingId: number) {
  const db = await getDb();
  if (!db) return [];
  const { adminTasks } = await import("../drizzle/schema");
  return db
    .select()
    .from(adminTasks)
    .where(and(eq(adminTasks.linkedType, "booking"), eq(adminTasks.linkedId, bookingId)))
    .orderBy(desc(adminTasks.updatedAt), desc(adminTasks.createdAt));
}

export async function getAdminTaskBySourceNoteAndAssignee(sourceNoteId: number, assigneeId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const { adminTasks } = await import("../drizzle/schema");
  const rows = await db
    .select()
    .from(adminTasks)
    .where(and(eq(adminTasks.sourceNoteId, sourceNoteId), eq(adminTasks.assigneeId, assigneeId)))
    .limit(1);
  return rows[0];
}

export async function getAdminTaskById(id: number) {
  const db = await getDb();
  if (!db || !_pool) return undefined;
  try {
    const [rows] = await _pool.execute(
      `SELECT
        id, title, description, status, priority, assigneeId, createdById,
        dueDate, linkedType, linkedId, sourceNoteId, createdFrom,
        acknowledgedAt, acknowledgedById, completedAt, completedById,
        recurrenceRule, recurrenceInterval, createdAt, updatedAt
      FROM admin_tasks
      WHERE id = ?
      LIMIT 1`,
      [id],
    );
    return (rows as typeof adminTasks.$inferSelect[])[0];
  } catch (error: any) {
    if (error?.code !== "ER_BAD_FIELD_ERROR") throw error;
    const [rows] = await _pool.execute(
      `SELECT
        id, title, description, status, priority, assigneeId, createdById,
        dueDate, linkedType, linkedId, sourceNoteId, createdFrom,
        acknowledgedAt, acknowledgedById, completedAt, completedById,
        'none' AS recurrenceRule, 1 AS recurrenceInterval, createdAt, updatedAt
      FROM admin_tasks
      WHERE id = ?
      LIMIT 1`,
      [id],
    );
    return (rows as typeof adminTasks.$inferSelect[])[0];
  }
}

export async function updateAdminTask(id: number, data: {
  title?: string;
  description?: string;
  status?: "open" | "in_progress" | "done";
  priority?: "low" | "medium" | "high" | "urgent";
  assigneeId?: number | null;
  dueDate?: Date | null;
  linkedType?: "booking" | "amendment" | "refund" | "cancellation" | "none";
  linkedId?: number | null;
  acknowledgedAt?: Date | null;
  acknowledgedById?: number | null;
  completedAt?: Date | null;
  completedById?: number | null;
  recurrenceRule?: "none" | "daily" | "weekly" | "fortnightly" | "monthly";
  recurrenceInterval?: number;
}) {
  if (data.assigneeId !== undefined && data.assigneeId !== null) {
    const existing = await getAdminTaskById(id);
    if (data.assigneeId !== existing?.assigneeId) await assertNewAdminTaskAssignee(data.assigneeId);
  }
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.update(adminTasks).set(data as any).where(eq(adminTasks.id, id));
  return getAdminTaskById(id);
}

export async function deleteAdminTask(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const { adminTasks, adminTaskComments } = await import("../drizzle/schema");
  await db.delete(adminTaskComments).where(eq(adminTaskComments.taskId, id));
  await db.delete(adminTasks).where(eq(adminTasks.id, id));
}

export async function getAdminTaskComments(taskId: number) {
  const db = await getDb();
  if (!db) return [];
  const { adminTaskComments } = await import("../drizzle/schema");
  return db.select().from(adminTaskComments).where(eq(adminTaskComments.taskId, taskId)).orderBy(adminTaskComments.createdAt);
}

export async function addAdminTaskComment(data: {
  taskId: number;
  authorId: number;
  content: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const { adminTaskComments } = await import("../drizzle/schema");
  await db.insert(adminTaskComments).values(data);
}

// ─── Delete Booking (cascade) ─────────────────────────────────────────────────
export async function deleteBooking(bookingId: number, actor?: WorkActor) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const { adminTasks } = await import("../drizzle/schema");
  return db.transaction(async (tx: any) => {
    // Lock the actual booking and only the amendment evidence needed for retention.
    const [booking] = await tx.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
    if (!booking) {
      const { TRPCError } = await import("@trpc/server");
      throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
    }
    const amendmentRows = await tx.select({ id: amendments.id, bookingId: amendments.bookingId,
      status: amendments.status, pipelineStage: amendments.pipelineStage, isReimbursementDoc: amendments.isReimbursementDoc,
      actionedAt: amendments.actionedAt, actionedById: amendments.actionedById,
      rejectedAt: amendments.rejectedAt, rejectedById: amendments.rejectedById, createdAt: amendments.createdAt,
    }).from(amendments).where(eq(amendments.bookingId, bookingId)).orderBy(amendments.id).for("update");
    // Cascade delete in the existing dependency order, with all retention in this same transaction.
    await tx.delete(pipelineHistory).where(eq(pipelineHistory.bookingId, bookingId));
    await tx.delete(notes).where(eq(notes.bookingId, bookingId));
    await tx.delete(reimbursementDocs).where(eq(reimbursementDocs.bookingId, bookingId));
    await tx.delete(commissionClaims).where(eq(commissionClaims.bookingId, bookingId));
    for (const row of amendmentRows) {
      await preserveAmendmentCompletion(tx, row);
      await preserveAmendmentRejection(tx, row);
      await appendStaffWorkEvent(tx, { domain: "amendment", requestId: row.id, bookingId: row.bookingId,
        eventType: "deleted", beforeStatus: amendmentWorkStatus(row), actor, receivedAt: row.createdAt,
        requestType: row.isReimbursementDoc ? "reimbursement_doc" : null });
    }
    await tx.delete(amendments).where(eq(amendments.bookingId, bookingId));
    await tx.delete(cancellations).where(eq(cancellations.bookingId, bookingId));
    await tx.delete(refunds).where(eq(refunds.bookingId, bookingId));
    // Unlink admin tasks (don't delete tasks, just clear the link)
    await tx.update(adminTasks)
      .set({ linkedType: "none", linkedId: null } as any)
      .where(and(eq(adminTasks.linkedType, "booking"), eq(adminTasks.linkedId, bookingId)));
    // Finally delete the booking itself
    await tx.delete(bookings).where(eq(bookings.id, bookingId));
  });
}

// ─── Merge Bookings ───────────────────────────────────────────────────────────
export async function mergeBookings(sourceId: number, targetId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  // Move all related records from source to target
  await db.update(pipelineHistory).set({ bookingId: targetId } as any).where(eq(pipelineHistory.bookingId, sourceId));
  await db.update(notes).set({ bookingId: targetId } as any).where(eq(notes.bookingId, sourceId));
  await db.update(reimbursementDocs).set({ bookingId: targetId } as any).where(eq(reimbursementDocs.bookingId, sourceId));
  await db.update(commissionClaims).set({ bookingId: targetId } as any).where(eq(commissionClaims.bookingId, sourceId));
  await db.update(amendments).set({ bookingId: targetId } as any).where(eq(amendments.bookingId, sourceId));
  await db.update(cancellations).set({ bookingId: targetId } as any).where(eq(cancellations.bookingId, sourceId));
  await db.update(refunds).set({ bookingId: targetId } as any).where(eq(refunds.bookingId, sourceId));
  // Re-link admin tasks
  await db.update(adminTasks)
    .set({ linkedId: targetId } as any)
    .where(and(eq(adminTasks.linkedType, "booking"), eq(adminTasks.linkedId, sourceId)));
  // Delete the source booking (now orphaned)
  await db.delete(bookings).where(eq(bookings.id, sourceId));
}

// ─── Calendar Events ─────────────────────────────────────────────────────────

export async function getCalendarEventById(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const [event] = await db.select().from(calendarEvents).where(eq(calendarEvents.id, id)).limit(1);
  return event;
}

export async function getCalendarEvents(from: Date, to: Date) {
  const db = await getDb();
  if (!db) return [];
  // Fetch base events that start within range OR are recurring (need expansion)
  const rows = await db
    .select({
      id: calendarEvents.id,
      title: calendarEvents.title,
      description: calendarEvents.description,
      type: calendarEvents.type,
      startDate: calendarEvents.startDate,
      endDate: calendarEvents.endDate,
      allDay: calendarEvents.allDay,
      assigneeId: calendarEvents.assigneeId,
      createdById: calendarEvents.createdById,
      createdAt: calendarEvents.createdAt,
      assigneeName: users.name,
      recurrenceRule: calendarEvents.recurrenceRule,
      recurrenceEndDate: calendarEvents.recurrenceEndDate,
      dueDate: calendarEvents.dueDate,
      reminderSentAt: calendarEvents.reminderSentAt,
      // Agent-facing fields
      agentFacing: calendarEvents.agentFacing,
      eventUrl: calendarEvents.eventUrl,
      eventCategory: calendarEvents.eventCategory,
      duration: calendarEvents.duration,
      registrationEnabled: calendarEvents.registrationEnabled,
    })
    .from(calendarEvents)
    .leftJoin(users, eq(calendarEvents.assigneeId, users.id))
    .where(
      or(
        // Non-recurring: overlap with range
        and(
          eq(calendarEvents.recurrenceRule, "none"),
          lte(calendarEvents.startDate, to),
          gte(calendarEvents.endDate, from)
        ),
        // Recurring: started before range end (and not ended before range start)
        and(
          not(eq(calendarEvents.recurrenceRule, "none")),
          lte(calendarEvents.startDate, to),
          or(
            sql`${calendarEvents.recurrenceEndDate} IS NULL`,
            gte(calendarEvents.recurrenceEndDate, from)
          )
        )
      )
    )
    .orderBy(calendarEvents.startDate);
  return rows;
}

export async function createCalendarEvent(data: {
  title: string;
  description?: string;
  type: "holiday" | "event" | "task" | "rota";
  startDate: Date;
  endDate: Date;
  allDay: boolean;
  assigneeId?: number | null;
  createdById: number;
  recurrenceRule?: "none" | "daily" | "weekly" | "monthly" | "yearly";
  recurrenceEndDate?: Date | null;
  dueDate?: Date | null;
  // Agent-facing fields
  agentFacing?: boolean;
  eventUrl?: string | null;
  eventCategory?: "training" | "webinar" | "supplier_event" | null;
  duration?: number | null;
  registrationEnabled?: boolean;
}) {
  assertCalendarNonHoliday(data.type);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const [result] = await db.insert(calendarEvents).values({
    title: data.title,
    description: data.description ?? null,
    type: data.type,
    startDate: data.startDate,
    endDate: data.endDate,
    allDay: data.allDay,
    assigneeId: data.assigneeId ?? null,
    createdById: data.createdById,
    recurrenceRule: data.recurrenceRule ?? "none",
    recurrenceEndDate: data.recurrenceEndDate ?? null,
    dueDate: data.dueDate ?? null,
    agentFacing: data.agentFacing ?? false,
    eventUrl: data.eventUrl ?? null,
    eventCategory: data.eventCategory ?? null,
    duration: data.duration ?? 60,
    registrationEnabled: data.registrationEnabled ?? false,
  } as any);
  return result;
}

export async function updateCalendarEvent(
  id: number,
  data: Partial<{
    title: string;
    description: string | null;
    type: "holiday" | "event" | "task" | "rota";
    startDate: Date;
    endDate: Date;
    allDay: boolean;
    assigneeId: number | null;
    recurrenceRule: "none" | "daily" | "weekly" | "monthly" | "yearly";
    recurrenceEndDate: Date | null;
    dueDate: Date | null;
    // Agent-facing fields
    agentFacing: boolean;
    eventUrl: string | null;
    eventCategory: "training" | "webinar" | "supplier_event" | null;
    duration: number | null;
    registrationEnabled: boolean;
  }>
) {
  calendarWriteId.parse(id);
  assertCalendarNonHoliday(data.type);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  // Recheck the stored type atomically: a legacy row cannot be edited or
  // converted even if its type changed after the router's initial read.
  const [result] = await db.update(calendarEvents).set(data as any).where(and(
    eq(calendarEvents.id, id),
    not(eq(calendarEvents.type, "holiday"))
  ));
  if (Number(result.affectedRows) === 0) {
    const current = await getCalendarEventById(id);
    if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Event not found" });
    assertCalendarNonHoliday(current.type);
  }
}

// Returns tasks whose dueDate is tomorrow and reminderSentAt is null
export async function getTasksDueForReminder() {
  const db = await getDb();
  if (!db) return [];
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStart = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 0, 0, 0);
  const tomorrowEnd   = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 23, 59, 59);
  const rows = await db
    .select({
      id: calendarEvents.id,
      title: calendarEvents.title,
      dueDate: calendarEvents.dueDate,
      assigneeId: calendarEvents.assigneeId,
      assigneeName: users.name,
    })
    .from(calendarEvents)
    .leftJoin(users, eq(calendarEvents.assigneeId, users.id))
    .where(
      and(
        eq(calendarEvents.type, "task"),
        gte(calendarEvents.dueDate, tomorrowStart),
        lte(calendarEvents.dueDate, tomorrowEnd),
        sql`${calendarEvents.reminderSentAt} IS NULL`
      )
    );
  return rows;
}

export async function markCalendarReminderSent(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(calendarEvents).set({ reminderSentAt: new Date() }).where(eq(calendarEvents.id, id));
}

export async function deleteCalendarEvent(id: number, options?: { allowLegacyHoliday: true }) {
  calendarWriteId.parse(id);
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  // Only calendar.delete supplies this opt-in after fresh Max authorization.
  // Default deletion (including cancelAndNotify) must never delete a holiday.
  const [result] = await db.delete(calendarEvents).where(and(
    eq(calendarEvents.id, id),
    options?.allowLegacyHoliday === true
      ? eq(calendarEvents.type, "holiday")
      : not(eq(calendarEvents.type, "holiday"))
  ));
  if (Number(result.affectedRows) !== 1)
    throw new TRPCError({ code: "CONFLICT", message: "Calendar item changed or was removed. Reload before trying again." });
}

// ─── Agent Calendar Events ───────────────────────────────────────────────────

/** Return all agent-facing events in a date range, with registration counts. */
export async function getAgentCalendarEvents(from: Date, to: Date, userId?: number) {
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select({
      id: calendarEvents.id,
      title: calendarEvents.title,
      description: calendarEvents.description,
      type: calendarEvents.type,
      startDate: calendarEvents.startDate,
      endDate: calendarEvents.endDate,
      allDay: calendarEvents.allDay,
      createdById: calendarEvents.createdById,
      createdAt: calendarEvents.createdAt,
      recurrenceRule: calendarEvents.recurrenceRule,
      recurrenceEndDate: calendarEvents.recurrenceEndDate,
      agentFacing: calendarEvents.agentFacing,
      eventUrl: calendarEvents.eventUrl,
      eventCategory: calendarEvents.eventCategory,
      duration: calendarEvents.duration,
      registrationEnabled: calendarEvents.registrationEnabled,
    })
    .from(calendarEvents)
    .where(
      and(
        eq(calendarEvents.agentFacing, true),
        or(
          and(
            eq(calendarEvents.recurrenceRule, "none"),
            lte(calendarEvents.startDate, to),
            gte(calendarEvents.endDate, from)
          ),
          and(
            not(eq(calendarEvents.recurrenceRule, "none")),
            lte(calendarEvents.startDate, to),
            or(
              sql`${calendarEvents.recurrenceEndDate} IS NULL`,
              gte(calendarEvents.recurrenceEndDate, from)
            )
          )
        )
      )
    )
    .orderBy(calendarEvents.startDate);

  // Enrich with registration counts and isRegistered flag
  const enriched = await Promise.all(
    rows.map(async (ev) => {
      const [countRow] = await db
        .select({ count: sql<number>`COUNT(*)` })
        .from(eventRegistrations)
        .where(eq(eventRegistrations.eventId, ev.id));
      const registrationCount = Number(countRow?.count ?? 0);

      let isRegistered = false;
      if (userId) {
        const [reg] = await db
          .select({ id: eventRegistrations.id })
          .from(eventRegistrations)
          .where(
            and(
              eq(eventRegistrations.eventId, ev.id),
              eq(eventRegistrations.userId, userId)
            )
          );
        isRegistered = !!reg;
      }
      return { ...ev, registrationCount, isRegistered };
    })
  );
  return enriched;
}

/** Register a user for an agent-facing event. Idempotent. */
export async function registerForEvent(eventId: number, userId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  // Check already registered
  const [existing] = await db
    .select({ id: eventRegistrations.id })
    .from(eventRegistrations)
    .where(and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.userId, userId)));
  if (existing) return { alreadyRegistered: true };
  await db.insert(eventRegistrations).values({ eventId, userId });
  return { alreadyRegistered: false };
}

/** Unregister a user from an agent-facing event. */
export async function unregisterFromEvent(eventId: number, userId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db
    .delete(eventRegistrations)
    .where(and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.userId, userId)));
}

/** Get the full attendee list for an event (admin-only). */
export async function getEventAttendees(eventId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select({
      userId: eventRegistrations.userId,
      registeredAt: eventRegistrations.registeredAt,
      name: users.name,
      email: users.email,
    })
    .from(eventRegistrations)
    .leftJoin(users, eq(eventRegistrations.userId, users.id))
    .where(eq(eventRegistrations.eventId, eventId))
    .orderBy(eventRegistrations.registeredAt);
}

/** Return agent-facing events happening today (for day-of reminder job). */
export async function getAgentEventsTodayForReminder() {
  const db = await getDb();
  if (!db) return [];
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);
  return db
    .select({
      id: calendarEvents.id,
      title: calendarEvents.title,
      description: calendarEvents.description,
      startDate: calendarEvents.startDate,
      endDate: calendarEvents.endDate,
      allDay: calendarEvents.allDay,
      eventUrl: calendarEvents.eventUrl,
      eventCategory: calendarEvents.eventCategory,
      duration: calendarEvents.duration,
      agentReminderSentAt: calendarEvents.agentReminderSentAt,
    })
    .from(calendarEvents)
    .where(
      and(
        eq(calendarEvents.agentFacing, true),
        gte(calendarEvents.startDate, todayStart),
        lte(calendarEvents.startDate, todayEnd),
        sql`${calendarEvents.agentReminderSentAt} IS NULL`
      )
    );
}

/** Mark the day-of agent reminder as sent for an event. */
export async function markAgentEventReminderSent(eventId: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(calendarEvents)
    .set({ agentReminderSentAt: new Date() })
    .where(eq(calendarEvents.id, eventId));
}

/** Return upcoming agent-facing events in the next N days (for digest). */
export async function getUpcomingAgentEvents(days = 14) {
  const db = await getDb();
  if (!db) return [];
  const now = new Date();
  const future = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  return db
    .select({
      id: calendarEvents.id,
      title: calendarEvents.title,
      startDate: calendarEvents.startDate,
      endDate: calendarEvents.endDate,
      eventUrl: calendarEvents.eventUrl,
      eventCategory: calendarEvents.eventCategory,
      duration: calendarEvents.duration,
      description: calendarEvents.description,
    })
    .from(calendarEvents)
    .where(
      and(
        eq(calendarEvents.agentFacing, true),
        gte(calendarEvents.startDate, now),
        lte(calendarEvents.startDate, future)
      )
    )
    .orderBy(calendarEvents.startDate);
}

// ─── Delete Reimbursement Doc ─────────────────────────────────────────────────
export async function deleteReimbursementDoc(docId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const rows = await db.select().from(reimbursementDocs).where(eq(reimbursementDocs.id, docId)).limit(1);
  if (!rows[0]) return null;
  await db.delete(reimbursementDocs).where(eq(reimbursementDocs.id, docId));
  return rows[0];
}

// ─── Reimbursement Items ──────────────────────────────────────────────────────

export async function createReimbursementItems(items: Array<{
  bookingId: number;
  agentId: number;
  supplierName: string;
  amount: number;
  isLate?: boolean;
  jltCompanyCard?: boolean;
}>, writer?: any, actor?: WorkActor) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  if (items.length === 0) return [];
  // Delegated operations must use the caller's locked transaction. The ordinary
  // provider-compatible prepared path below intentionally stays unchanged.
  if (writer) {
    for (const bookingId of Array.from(new Set(items.map(item => item.bookingId))).sort((a, b) => a - b)) {
      const bookingItems = items.filter(item => item.bookingId === bookingId);
      const booking = await lockBookingCreationOwner(writer, bookingId, bookingItems[0].agentId);
      if (bookingItems.some(item => item.agentId !== booking.agentId)) {
        throw new TRPCError({ code: "CONFLICT", message: "The booking agent has changed. Refresh and try again." });
      }
    }
    const createdIds: number[] = [];
    for (const item of items) {
      const result = await writer.insert(reimbursementItems).values({
        bookingId: item.bookingId,
        agentId: item.agentId,
        supplierName: item.supplierName,
        amount: String(item.amount),
        status: "pending",
        isLate: item.isLate ?? false,
        jltCompanyCard: item.jltCompanyCard ?? false,
      });
      const id = Number(result[0]?.insertId ?? result.insertId);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error("Reimbursement item insert did not return an ID");
      createdIds.push(id);
    }
    const created = await writer.select().from(reimbursementItems).where(inArray(reimbursementItems.id, createdIds));
    const createdById = new Map<number, any>(created.map((item: any) => [item.id, item]));
    for (const item of created) {
      await writeReimbursementAuditLog({ reimbursementItemId: item.id, bookingId: item.bookingId,
        action: "created", newStatus: "pending", actedById: actor?.id ?? null,
        actor, receivedAt: item.createdAt, occurredAt: item.createdAt }, writer);
    }
    return createdIds.map(id => {
      const item = createdById.get(id);
      if (!item) throw new Error("Created reimbursement items could not be reloaded");
      return item;
    });
  }
  // Callers use the returned rows to attach each uploaded document to its own
  // newly-created reimbursement. Returning every reimbursement on the booking
  // made an older item appear at the front of this response, so later evidence
  // could be attached to the wrong supplier. Insert one item at a time through
  // the provider-compatible prepared path and reload precisely those IDs in the
  // same submitted order.
  const pool = await getRawDbPool();
  const connection = await pool.getConnection();
  const createdIds: number[] = [];
  try {
    await connection.beginTransaction();
    for (const bookingId of Array.from(new Set(items.map(item => item.bookingId))).sort((a, b) => a - b)) {
      const [rows] = await connection.execute<mysql.RowDataPacket[]>(
        "SELECT id, agentId FROM bookings WHERE id = ? FOR UPDATE", [bookingId],
      );
      const booking = rows[0];
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
      if (items.some(item => item.bookingId === bookingId && item.agentId !== booking.agentId)) {
        throw new TRPCError({ code: "CONFLICT", message: "The booking agent has changed. Refresh and try again." });
      }
    }
    for (const item of items) {
      const receivedAt = new Date();
      const [result] = await connection.execute(
        `INSERT INTO reimbursement_items
          (bookingId, agentId, supplierName, amount, status, isLate, jltCompanyCard, createdAt)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
        [
          item.bookingId,
          item.agentId,
          item.supplierName,
          String(item.amount),
          item.isLate ?? false,
          item.jltCompanyCard ?? false,
          receivedAt,
        ],
      );
      const id = Number((result as { insertId?: number }).insertId);
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new Error("Reimbursement item insert did not return an ID");
      }
      createdIds.push(id);
      // Use this exact prepared connection before commit (TiDB compatibility path).
      let sourceEventId: number | null = null;
      if (actor?.id != null) {
        const [audit] = await connection.execute(
          "INSERT INTO reimbursement_audit_logs (reimbursementItemId, bookingId, action, newStatus, actedById, actedAt) VALUES (?, ?, 'created', 'pending', ?, ?)",
          [id, item.bookingId, actor.id, receivedAt],
        );
        sourceEventId = insertedAuditId(audit);
      }
      await appendRawStaffWorkEvent(connection, { domain: "reimbursement", requestId: id, bookingId: item.bookingId,
        eventType: "created", afterStatus: "pending", actor: actor ?? { id: null, role: "system" },
        occurredAt: receivedAt, receivedAt, sourceEventId, eventKey: `reimbursement:${id}:created` });
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  const created = await db
    .select()
    .from(reimbursementItems)
    .where(inArray(reimbursementItems.id, createdIds));
  const createdById = new Map<number, typeof reimbursementItems.$inferSelect>(created.map((item: typeof reimbursementItems.$inferSelect) => [item.id, item]));
  return createdIds.map((id) => {
    const createdItem = createdById.get(id);
    if (!createdItem) throw new Error("Created reimbursement items could not be reloaded");
    return createdItem;
  });
}

/** Resolve the actual parent item without touching its documents or storage. */
export async function getReimbursementItemById(id: number, writer?: any, lock = false) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  const query = db.select().from(reimbursementItems).where(eq(reimbursementItems.id, id)).limit(1);
  const [item] = await (lock ? query.for("update") : query);
  return item;
}

export async function getReimbursementsByBooking(bookingId: number, expectedAgentId?: number) {
  const db = await getDb();
  if (!db) return [];
  const { reimbursementItemDocs } = await import("../drizzle/schema");
  // Fetch items
  const allItems = await db
    .select()
    .from(reimbursementItems)
    .where(eq(reimbursementItems.bookingId, bookingId))
    .orderBy(reimbursementItems.createdAt);
  if (allItems.some((item: any) => item.bookingId !== bookingId)) {
    const { TRPCError } = await import("@trpc/server");
    throw new TRPCError({ code: "FORBIDDEN", message: "Reimbursement does not match its booking." });
  }
  // Booking handover never redirects reimbursement payees. Filter historical
  // payee items before touching documents; undefined is the admin-only caller.
  const items = expectedAgentId === undefined ? allItems : allItems.filter((item: any) => item.agentId === expectedAgentId);
  if (items.length === 0) return [];
  const visibleItemIds = new Set(items.map((item: any) => item.id));
  const allDocs = await db
    .select()
    .from(reimbursementItemDocs)
    .where(eq(reimbursementItemDocs.bookingId, bookingId))
    .orderBy(reimbursementItemDocs.createdAt);
  const docs = allDocs.filter((doc: any) => doc.bookingId === bookingId && visibleItemIds.has(doc.reimbursementItemId));
  // Generate presigned download URLs for each doc
  const { storageGet } = await import("./storage");
  const docsWithUrls = await Promise.all(
    docs.map(async (doc) => {
      if (doc.fileKey.startsWith("booking-private/") && /^\/api\/booking-documents\/[1-9]\d*\/download$/.test(doc.fileUrl)) return doc;
      try {
        const { url } = await storageGet(doc.fileKey);
        return { ...doc, fileUrl: url };
      } catch {
        return doc;
      }
    })
  );
  // Group docs under their item
  return items.map((item) => ({
    ...item,
    docs: docsWithUrls.filter((d) => d.reimbursementItemId === item.id),
  }));
}

export async function updateReimbursementAssignee(id: number, assignedToId: number | null, actor?: WorkActor, writer?: any) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  return withWorkTransaction(db, writer, async tx => {
    const row = await lockWorkRequest(tx, reimbursementItems, id);
    if (row.assignedToId === assignedToId) return row;
    await tx.update(reimbursementItems).set({ assignedToId }).where(eq(reimbursementItems.id, id));
    await writeReimbursementAuditLog({ reimbursementItemId: id, bookingId: row.bookingId,
      action: "assigned", oldStatus: row.status, newStatus: row.status, actedById: actor?.id ?? null,
      actor, receivedAt: row.createdAt, metadata: { beforeAssigneeId: row.assignedToId, afterAssigneeId: assignedToId } }, tx);
    return { ...row, assignedToId };
  });
}

export async function markReimbursementActioned(id: number, actor?: WorkActor, writer?: any) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  return withWorkTransaction(db, writer, async tx => {
    const row = await lockWorkRequest(tx, reimbursementItems, id);
    if (row.actionedAt) return row;
    const now = new Date();
    await tx.update(reimbursementItems).set({ actionedAt: now }).where(eq(reimbursementItems.id, id));
    // This checkbox is not a scheduled/paid status transition and cannot imply either.
    await writeReimbursementAuditLog({ reimbursementItemId: id, bookingId: row.bookingId,
      action: "actioned", oldStatus: row.status, newStatus: row.status, actedById: actor?.id ?? null,
      actor, receivedAt: row.createdAt, occurredAt: now }, tx);
    return { ...row, actionedAt: now };
  });
}

export async function deleteReimbursementItem(id: number, actor?: WorkActor, writer?: any) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  return withWorkTransaction(db, writer, async tx => {
    const row = await lockWorkRequest(tx, reimbursementItems, id);
    await preserveReimbursementTimestamps(tx, row);
    await writeReimbursementAuditLog({ reimbursementItemId: id, bookingId: row.bookingId,
      action: "deleted", oldStatus: row.status, actedById: actor?.id ?? null, actor, receivedAt: row.createdAt }, tx);
    // Preserve audit rows and ledger; only the existing documents/item are deleted.
    await tx.delete(reimbursementItemDocs).where(eq(reimbursementItemDocs.reimbursementItemId, id));
    await tx.delete(reimbursementItems).where(eq(reimbursementItems.id, id));
  });
}

export async function getReimbursementsAdmin(filters?: {
  status?: "pending" | "awaiting_agent" | "scheduled" | "paid";
}) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (filters?.status) conditions.push(eq(reimbursementItems.status, filters.status));
  const rows = await (conditions.length > 0
    ? db
        .select({
          item: reimbursementItems,
          clientName: bookings.clientName,
          ptsRef: bookings.ptsRef,
          departureDate: bookings.departureDate,
          agentName: users.name,
          agentEmail: users.email,
        })
        .from(reimbursementItems)
        .leftJoin(bookings, eq(reimbursementItems.bookingId, bookings.id))
        .leftJoin(users, eq(reimbursementItems.agentId, users.id))
        .where(and(...conditions))
        .orderBy(desc(reimbursementItems.createdAt))
    : db
        .select({
          item: reimbursementItems,
          clientName: bookings.clientName,
          ptsRef: bookings.ptsRef,
          departureDate: bookings.departureDate,
          agentName: users.name,
          agentEmail: users.email,
        })
        .from(reimbursementItems)
        .leftJoin(bookings, eq(reimbursementItems.bookingId, bookings.id))
        .leftJoin(users, eq(reimbursementItems.agentId, users.id))
        .orderBy(desc(reimbursementItems.createdAt)));
  const reimbursementItemIds = rows.map((row) => row.item.id);
  const latestChaseByItemId = new Map<number, {
    note: string | null;
    actedAt: Date;
    actedByName: string | null;
  }>();
  if (reimbursementItemIds.length > 0) {
    try {
      const { reimbursementAuditLogs } = await import("../drizzle/schema");
      const chaseRows = await db
        .select({
          reimbursementItemId: reimbursementAuditLogs.reimbursementItemId,
          note: reimbursementAuditLogs.note,
          actedAt: reimbursementAuditLogs.actedAt,
          actedByName: users.name,
        })
        .from(reimbursementAuditLogs)
        .leftJoin(users, eq(reimbursementAuditLogs.actedById, users.id))
        .where(and(
          inArray(reimbursementAuditLogs.reimbursementItemId, reimbursementItemIds),
          eq(reimbursementAuditLogs.action, "agent_chased"),
        ))
        .orderBy(desc(reimbursementAuditLogs.actedAt));
      for (const chase of chaseRows) {
        if (!latestChaseByItemId.has(chase.reimbursementItemId)) {
          latestChaseByItemId.set(chase.reimbursementItemId, chase);
        }
      }
    } catch (error) {
      // Audit summaries enhance the list but must never hide the reimbursement queue.
      console.error("[Reimbursements] Unable to load latest chase summaries:", error);
    }
  }
  return rows.map((r) => ({
    ...r.item,
    clientName: r.clientName ?? null,
    ptsRef: r.ptsRef ?? null,
    departureDate: r.departureDate ?? null,
    agentName: r.agentName ?? null,
    agentEmail: r.agentEmail ?? null,
    lastChaseNote: latestChaseByItemId.get(r.item.id)?.note ?? null,
    lastChaseAt: latestChaseByItemId.get(r.item.id)?.actedAt ?? null,
    lastChasedByName: latestChaseByItemId.get(r.item.id)?.actedByName ?? null,
  }));
}

export async function writeReimbursementAuditLog(opts: {
  reimbursementItemId: number;
  bookingId: number;
  action: string;
  oldStatus?: string | null;
  newStatus?: string | null;
  actedById: number | null;
  note?: string;
  actor?: WorkActor;
  receivedAt?: Date | null;
  occurredAt?: Date;
  metadata?: WorkMetadata;
}, writer?: any) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  const { reimbursementAuditLogs } = await import("../drizzle/schema");
  return withWorkTransaction(db, writer, async tx => {
    const now = opts.occurredAt ?? new Date();
    // Old audit schema requires an actor ID; system actions have no invented user.
    const sourceEventId = opts.actedById == null ? null : insertedAuditId(await tx.insert(reimbursementAuditLogs).values({
      reimbursementItemId: opts.reimbursementItemId, bookingId: opts.bookingId, action: opts.action,
      oldStatus: opts.oldStatus ?? null, newStatus: opts.newStatus ?? null,
      actedById: opts.actedById, note: opts.note ?? null, actedAt: now,
    }));
    const eventType = opts.action === "agent_chased" ? "queried"
      : opts.action === "created" ? "created" : opts.action === "deleted" ? "deleted"
      : opts.action === "assigned" ? "assigned"
      : (opts.oldStatus === "scheduled" || opts.oldStatus === "paid") && (opts.newStatus === "pending" || opts.newStatus === "awaiting_agent") ? "reopened"
      : "status_changed";
    await appendStaffWorkEvent(tx, { domain: "reimbursement", requestId: opts.reimbursementItemId,
      bookingId: opts.bookingId, eventType, beforeStatus: opts.oldStatus, afterStatus: opts.newStatus,
      actor: opts.actor ?? { id: opts.actedById, role: opts.actedById == null ? "system" : null },
      occurredAt: now, receivedAt: opts.receivedAt, sourceEventId, metadata: opts.metadata });
    return sourceEventId;
  });
}

export async function getReimbursementAuditLog(bookingId: number) {
  const db = await getDb();
  if (!db) return [];
  const { reimbursementAuditLogs } = await import("../drizzle/schema");
  const { users } = await import("../drizzle/schema");
  const rows = await db
    .select({
      id: reimbursementAuditLogs.id,
      reimbursementItemId: reimbursementAuditLogs.reimbursementItemId,
      action: reimbursementAuditLogs.action,
      oldStatus: reimbursementAuditLogs.oldStatus,
      newStatus: reimbursementAuditLogs.newStatus,
      actedAt: reimbursementAuditLogs.actedAt,
      note: reimbursementAuditLogs.note,
      actedByName: users.name,
      actedByEmail: users.email,
    })
    .from(reimbursementAuditLogs)
    .leftJoin(users, eq(reimbursementAuditLogs.actedById, users.id))
    .where(eq(reimbursementAuditLogs.bookingId, bookingId))
    .orderBy(reimbursementAuditLogs.actedAt);
  return rows;
}

export async function updateReimbursementStatus(
  id: number,
  status: "pending" | "scheduled" | "paid",
  actorId: number | null,
  actor?: WorkActor,
  writer?: any,
) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  return withWorkTransaction(db, writer, async tx => {
    const row = await lockWorkRequest(tx, reimbursementItems, id);
    if (row.status === status) return row;
    await preserveReimbursementTimestamps(tx, row);
    const now = new Date();
    const updates: Record<string, unknown> = { status };
    if (status === "pending") updates.nextFollowUpAt = null;
    if (status === "scheduled") { updates.scheduledAt = now; updates.actionedAt = now; updates.nextFollowUpAt = null; }
    if (status === "paid") { updates.paidAt = now; updates.paidById = actorId; updates.actionedAt = now; updates.nextFollowUpAt = null; }
    await tx.update(reimbursementItems).set(updates).where(eq(reimbursementItems.id, id));
    await writeReimbursementAuditLog({
      reimbursementItemId: id, bookingId: row.bookingId, action: "status_changed",
      oldStatus: row.status, newStatus: status, actedById: actorId, actor,
      occurredAt: now, receivedAt: row.createdAt,
      metadata: { beforeFollowUpAt: row.nextFollowUpAt?.toISOString() ?? null, afterFollowUpAt: null },
    }, tx);
    return { ...row, ...updates };
  });
}

export async function setReimbursementAwaitingAgent(
  id: number,
  actorId: number,
  note: string,
  nextFollowUpAt: Date,
  actor?: WorkActor,
  writer?: any,
) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  return withWorkTransaction(db, writer, async tx => {
  const item = await lockWorkRequest(tx, reimbursementItems, id);
  if (item.status === "paid") throw new Error("A paid reimbursement cannot be moved to Awaiting agent");
  const now = new Date();
  await tx.update(reimbursementItems).set({
    status: "awaiting_agent",
    nextFollowUpAt,
    lastChasedAt: now,
    lastChasedById: actorId,
  } as any).where(eq(reimbursementItems.id, id));
  await writeReimbursementAuditLog({
    reimbursementItemId: id,
    bookingId: item.bookingId,
    action: "agent_chased",
    oldStatus: item.status,
    newStatus: "awaiting_agent",
    actedById: actorId,
    note,
    actor, occurredAt: now, receivedAt: item.createdAt,
    metadata: { beforeFollowUpAt: item.nextFollowUpAt?.toISOString() ?? null, afterFollowUpAt: nextFollowUpAt.toISOString() },
  }, tx);
  const updated = await tx.select().from(reimbursementItems).where(eq(reimbursementItems.id, id)).limit(1);
  return updated[0];
  });
}

export async function scheduleReimbursementsForBooking(bookingId: number, actor?: WorkActor, writer?: any) {
  // Called when booking moves to "Added to PTS" — auto-schedule all pending non-late items
  const db = writer ?? await getDb();
  if (!db) return;
  return withWorkTransaction(db, writer, async tx => {
    const rows = await tx.select().from(reimbursementItems).where(and(
      eq(reimbursementItems.bookingId, bookingId), eq(reimbursementItems.status, "pending"), eq(reimbursementItems.isLate, false),
    )).orderBy(reimbursementItems.id).for("update");
    for (const row of rows) await updateReimbursementStatus(row.id, "scheduled", actor?.id ?? null,
      actor ?? { id: null, role: "system" }, tx);
  });
}

export async function getReimbursementDashboardStats() {
  const db = await getDb();
  if (!db) return { pendingCount: 0, pendingTotal: 0, scheduledCount: 0, scheduledTotal: 0 };
  const rows = await db
    .select({
      status: reimbursementItems.status,
      amount: reimbursementItems.amount,
    })
    .from(reimbursementItems)
    .where(not(eq(reimbursementItems.status, "paid")));
  let pendingCount = 0, pendingTotal = 0, scheduledCount = 0, scheduledTotal = 0;
  for (const r of rows) {
    const amt = Number(r.amount);
    if (r.status === "pending") { pendingCount++; pendingTotal += amt; }
    if (r.status === "scheduled") { scheduledCount++; scheduledTotal += amt; }
  }
  return { pendingCount, pendingTotal, scheduledCount, scheduledTotal };
}

export async function getBookingReimbursementFlag(bookingId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const rows = await db.select({ id: reimbursementItems.id }).from(reimbursementItems).where(eq(reimbursementItems.bookingId, bookingId)).limit(1);
  return rows.length > 0;
}

// ─── Reimbursement Item Docs ──────────────────────────────────────────────────

export async function addReimbursementItemDoc(data: {
  reimbursementItemId: number;
  bookingId: number;
  fileUrl: string;
  fileKey: string;
  fileName: string;
  uploadedById: number;
}, writer?: any) {
  const db = writer ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  const { reimbursementItemDocs } = await import("../drizzle/schema");
  await db.insert(reimbursementItemDocs).values(data);
  const rows = await db
    .select()
    .from(reimbursementItemDocs)
    .where(and(eq(reimbursementItemDocs.reimbursementItemId, data.reimbursementItemId), eq(reimbursementItemDocs.bookingId, data.bookingId)))
    .orderBy(desc(reimbursementItemDocs.createdAt));
  // Return presigned URLs so the client can open files immediately after upload
  const { storageGet } = await import("./storage");
  return Promise.all(
    rows.map(async (doc: typeof reimbursementItemDocs.$inferSelect) => {
      if (doc.fileKey.startsWith("booking-private/") && /^\/api\/booking-documents\/[1-9]\d*\/download$/.test(doc.fileUrl)) return doc;
      try {
        const { url } = await storageGet(doc.fileKey);
        return { ...doc, fileUrl: url };
      } catch {
        return doc;
      }
    })
  );
}

export async function getReimbursementItemDocs(reimbursementItemId: number, bookingId?: number) {
  const db = await getDb();
  if (!db) return [];
  const { reimbursementItemDocs } = await import("../drizzle/schema");
  const docs = await db
    .select()
    .from(reimbursementItemDocs)
    .where(and(eq(reimbursementItemDocs.reimbursementItemId, reimbursementItemId), bookingId === undefined ? undefined : eq(reimbursementItemDocs.bookingId, bookingId)))
    .orderBy(reimbursementItemDocs.createdAt);
  const { storageGet } = await import("./storage");
  return Promise.all(
    docs.map(async (doc) => {
      if (doc.fileKey.startsWith("booking-private/") && /^\/api\/booking-documents\/[1-9]\d*\/download$/.test(doc.fileUrl)) return doc;
      try {
        const { url } = await storageGet(doc.fileKey);
        return { ...doc, fileUrl: url };
      } catch {
        return doc;
      }
    })
  );
}

export async function getReimbursementItemDocsByBooking(bookingId: number) {
  const db = await getDb();
  if (!db) return [];
  const { reimbursementItemDocs } = await import("../drizzle/schema");
  return db
    .select()
    .from(reimbursementItemDocs)
    .where(eq(reimbursementItemDocs.bookingId, bookingId))
    .orderBy(reimbursementItemDocs.createdAt);
}

/**
 * Correct a document that was associated with the wrong reimbursement item on
 * the same booking. The document object remains intact; only its parent item is
 * changed and both sides receive immutable activity records.
 */
export async function moveReimbursementItemDoc(params: {
  documentId: number;
  bookingId: number;
  fromReimbursementItemId: number;
  toReimbursementItemId: number;
  actedById: number;
}) {
  if (params.fromReimbursementItemId === params.toReimbursementItemId) {
    throw new Error("Choose a different reimbursement item");
  }

  const pool = await getRawDbPool();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [sourceRows] = await connection.execute(
      `SELECT id, supplierName
       FROM reimbursement_items
       WHERE id = ? AND bookingId = ?
       LIMIT 1 FOR UPDATE`,
      [params.fromReimbursementItemId, params.bookingId],
    );
    const source = (sourceRows as Array<{ id: number; supplierName: string }>)[0];
    if (!source) throw new Error("The original reimbursement item was not found on this booking");

    const [targetRows] = await connection.execute(
      `SELECT id, supplierName
       FROM reimbursement_items
       WHERE id = ? AND bookingId = ?
       LIMIT 1 FOR UPDATE`,
      [params.toReimbursementItemId, params.bookingId],
    );
    const target = (targetRows as Array<{ id: number; supplierName: string }>)[0];
    if (!target) throw new Error("The selected reimbursement item was not found on this booking");

    const [documentRows] = await connection.execute(
      `SELECT id, fileName
       FROM reimbursement_item_docs
       WHERE id = ? AND bookingId = ? AND reimbursementItemId = ?
       LIMIT 1 FOR UPDATE`,
      [params.documentId, params.bookingId, params.fromReimbursementItemId],
    );
    const document = (documentRows as Array<{ id: number; fileName: string }>)[0];
    if (!document) throw new Error("The document is no longer attached to the selected reimbursement item");

    const [updateResult] = await connection.execute(
      `UPDATE reimbursement_item_docs
       SET reimbursementItemId = ?
       WHERE id = ? AND bookingId = ? AND reimbursementItemId = ?`,
      [params.toReimbursementItemId, params.documentId, params.bookingId, params.fromReimbursementItemId],
    );
    if (Number((updateResult as { affectedRows?: number }).affectedRows ?? 0) !== 1) {
      throw new Error("The document could not be reassigned safely");
    }

    const note = `Document "${document.fileName}" reassigned from ${source.supplierName} (#${source.id}) to ${target.supplierName} (#${target.id}).`;
    await connection.execute(
      `INSERT INTO reimbursement_audit_logs
       (reimbursementItemId, bookingId, action, actedById, note)
       VALUES (?, ?, 'document_reassigned_out', ?, ?)`,
      [source.id, params.bookingId, params.actedById, note],
    );
    await connection.execute(
      `INSERT INTO reimbursement_audit_logs
       (reimbursementItemId, bookingId, action, actedById, note)
       VALUES (?, ?, 'document_reassigned_in', ?, ?)`,
      [target.id, params.bookingId, params.actedById, note],
    );
    await connection.commit();
    return { documentId: document.id, fromReimbursementItemId: source.id, toReimbursementItemId: target.id };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// Get bookings for an agent that have at least one reimbursement item with no uploaded docs
export async function getReimbItemsWithMissingDocsByAgent(agentId: number, nonPersonalOnly = false) {
  const db = await getDb();
  if (!db) return [];
  const { reimbursementItems, reimbursementItemDocs, bookings } = await import("../drizzle/schema");
  // Get all reimbursement items for this agent
  const items = await db
    .select({
      id: reimbursementItems.id,
      bookingId: reimbursementItems.bookingId,
      supplierName: reimbursementItems.supplierName,
      amount: reimbursementItems.amount,
      status: reimbursementItems.status,
    })
    .from(reimbursementItems)
    .innerJoin(bookings, eq(reimbursementItems.bookingId, bookings.id))
    .where(and(eq(reimbursementItems.agentId, agentId), eq(bookings.agentId, agentId), nonPersonalOnly ? eq(bookings.isPersonalBooking, false) : undefined))
    .orderBy(reimbursementItems.createdAt);

  if (items.length === 0) return [];

  // For each item, check if it has any docs
  const itemIds = items.map((i) => i.id);
  const docs = await db
    .select({ reimbursementItemId: reimbursementItemDocs.reimbursementItemId })
    .from(reimbursementItemDocs)
    .where(inArray(reimbursementItemDocs.reimbursementItemId, itemIds));

  const docItemIds = new Set(docs.map((d) => d.reimbursementItemId));
  const missingItems = items.filter((i) => !docItemIds.has(i.id));

  if (missingItems.length === 0) return [];

  // Get unique booking IDs and fetch client names
  const bookingIds = Array.from(new Set(missingItems.map((i) => i.bookingId)));
  const bookingRows = await db
    .select({ id: bookings.id, clientName: bookings.clientName, currentStage: bookings.currentStage })
    .from(bookings)
    .where(and(inArray(bookings.id, bookingIds), eq(bookings.agentId, agentId), nonPersonalOnly ? eq(bookings.isPersonalBooking, false) : undefined));

  const bookingMap = new Map(bookingRows.map((b) => [b.id, b]));

  return missingItems.map((i) => ({
    ...i,
    clientName: bookingMap.get(i.bookingId)?.clientName ?? null,
    currentStage: bookingMap.get(i.bookingId)?.currentStage ?? null,
  }));
}

// Count reimbursement items that have not yet received any staff action.
export async function getOutstandingReimbursementsCount() {
  const db = await getDb();
  if (!db) return 0;
  const { reimbursementItems } = await import("../drizzle/schema");
  const rows = await db
    .select({ id: reimbursementItems.id })
    .from(reimbursementItems)
    .where(eq(reimbursementItems.status, "pending"));
  return rows.length;
}

export async function getCancellationsByBooking(bookingId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(cancellations)
    .where(eq(cancellations.bookingId, bookingId))
    .orderBy(desc(cancellations.confirmedAt));
}

// ─── Inbox / IMAP Integration ─────────────────────────────────────────────────

export async function getImapConfig() {
  const db = await getDb();
  if (!db) return null;
  const { imapConfig } = await import("../drizzle/schema");
  const result = await db.select().from(imapConfig).limit(1);
  return result[0] ?? null;
}

export async function upsertImapConfig(data: {
  host: string;
  port: number;
  email: string;
  passwordEncrypted: string;
  useSsl: boolean;
  agentAccessEnabled?: boolean;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const { imapConfig } = await import("../drizzle/schema");
  const existing = await getImapConfig();
  if (existing) {
    await db.update(imapConfig).set(data).where(eq(imapConfig.id, existing.id));
  } else {
    await db.insert(imapConfig).values(data);
  }
}

export async function upsertCachedEmail(data: {
  uid: string;
  subject: string;
  fromAddress: string;
  fromName: string;
  emailDate: Date;
  bodyText?: string | null;
  bodyHtml?: string | null;
  snippet: string;
  hasAttachments: boolean;
  attachmentNames?: string | null;
  s3Keys?: string | null;
  pdfText?: string | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const { cachedEmails } = await import("../drizzle/schema");
  await db
    .insert(cachedEmails)
    .values({ ...data, importedAt: new Date() })
    .onDuplicateKeyUpdate({
      set: {
        subject: data.subject,
        fromAddress: data.fromAddress,
        fromName: data.fromName,
        emailDate: data.emailDate,
        bodyText: data.bodyText ?? null,
        bodyHtml: data.bodyHtml ?? null,
        snippet: data.snippet,
        hasAttachments: data.hasAttachments,
        attachmentNames: data.attachmentNames ?? null,
        s3Keys: data.s3Keys ?? null,
        pdfText: data.pdfText ?? null,
        importedAt: new Date(),
      },
    });
}

export async function getAllCachedEmails() {
  const db = await getDb();
  if (!db) return [];
  const { cachedEmails } = await import("../drizzle/schema");
  return db.select().from(cachedEmails).orderBy(desc(cachedEmails.emailDate));
}

/**
 * Pre-filter cached emails in SQL using LIKE on name tokens and date tokens.
 * Returns only rows that contain at least one name token OR one date token,
 * keeping the in-memory scoring set small.
 */
export async function searchCachedEmailsByKeywords(
  nameTokens: string[],
  dateTokens: string[],
  bookingReference?: string
) {
  const db = await getDb();
  if (!db) return [];
  const { cachedEmails } = await import("../drizzle/schema");
  const { sql, or } = await import("drizzle-orm");

  // Build LIKE conditions for name tokens (check subject, bodyText, bodyHtml, snippet, attachmentNames, pdfText)
  const nameConds = nameTokens
    .filter((t) => t.length >= 3)
    .flatMap((t) => [
      sql`LOWER(${cachedEmails.subject}) LIKE ${`%${t.toLowerCase()}%`}`,
      sql`LOWER(COALESCE(${cachedEmails.bodyText}, '')) LIKE ${`%${t.toLowerCase()}%`}`,
      sql`LOWER(COALESCE(${cachedEmails.bodyHtml}, '')) LIKE ${`%${t.toLowerCase()}%`}`,
      sql`LOWER(COALESCE(${cachedEmails.snippet}, '')) LIKE ${`%${t.toLowerCase()}%`}`,
      sql`LOWER(COALESCE(${cachedEmails.attachmentNames}, '')) LIKE ${`%${t.toLowerCase()}%`}`,
      sql`LOWER(COALESCE(${cachedEmails.pdfText}, '')) LIKE ${`%${t.toLowerCase()}%`}`,
    ]);

  // Build LIKE conditions for date tokens (e.g. "22 jul", "22/07", "2026-07-22", "20 May")
  // Also search subject and bodyHtml so emails with the date only in HTML are caught
  const dateConds = dateTokens
    .filter((t) => t.length >= 4)
    .flatMap((t) => [
      sql`LOWER(${cachedEmails.subject}) LIKE ${`%${t.toLowerCase()}%`}`,
      sql`LOWER(COALESCE(${cachedEmails.bodyText}, '')) LIKE ${`%${t.toLowerCase()}%`}`,
      sql`LOWER(COALESCE(${cachedEmails.bodyHtml}, '')) LIKE ${`%${t.toLowerCase()}%`}`,
      sql`LOWER(COALESCE(${cachedEmails.attachmentNames}, '')) LIKE ${`%${t.toLowerCase()}%`}`,
      sql`LOWER(COALESCE(${cachedEmails.pdfText}, '')) LIKE ${`%${t.toLowerCase()}%`}`,
    ]);

  // Booking reference condition
  const refConds = bookingReference && bookingReference.length >= 3
    ? [
        sql`LOWER(${cachedEmails.subject}) LIKE ${`%${bookingReference.toLowerCase()}%`}`,
        sql`LOWER(COALESCE(${cachedEmails.bodyText}, '')) LIKE ${`%${bookingReference.toLowerCase()}%`}`,
        sql`LOWER(COALESCE(${cachedEmails.bodyHtml}, '')) LIKE ${`%${bookingReference.toLowerCase()}%`}`,
        sql`LOWER(COALESCE(${cachedEmails.attachmentNames}, '')) LIKE ${`%${bookingReference.toLowerCase()}%`}`,
        sql`LOWER(COALESCE(${cachedEmails.pdfText}, '')) LIKE ${`%${bookingReference.toLowerCase()}%`}`,
      ]
    : [];

  const allConds = [...nameConds, ...dateConds, ...refConds];
  if (allConds.length === 0) return [];

  return db
    .select()
    .from(cachedEmails)
    .where(or(...allConds))
    .orderBy(desc(cachedEmails.emailDate));
}

export async function getCachedEmailByUid(uid: string) {
  const db = await getDb();
  if (!db) return null;
  const { cachedEmails } = await import("../drizzle/schema");
  const rows = await db.select().from(cachedEmails).where(eq(cachedEmails.uid, uid)).limit(1);
  return rows[0] ?? null;
}

export async function getCachedEmailCount() {
  const db = await getDb();
  if (!db) return 0;
  const { cachedEmails } = await import("../drizzle/schema");
  const { sql } = await import("drizzle-orm");
  const result = await db.select({ count: sql<number>`COUNT(*)` }).from(cachedEmails);
  return Number(result[0]?.count ?? 0);
}

export async function getLastImportTime() {
  const db = await getDb();
  if (!db) return null;
  const { cachedEmails } = await import("../drizzle/schema");
  const result = await db
    .select({ importedAt: cachedEmails.importedAt })
    .from(cachedEmails)
    .orderBy(desc(cachedEmails.importedAt))
    .limit(1);
  return result[0]?.importedAt ?? null;
}

export async function createInboxAuditLog(data: {
  userId: number;
  guestName: string;
  departureDate: string;
  bookingReference?: string | null;
  resultsCount: number;
}) {
  const db = await getDb();
  if (!db) return;
  const { inboxAuditLogs } = await import("../drizzle/schema");
  await db.insert(inboxAuditLogs).values(data);
}

export async function listInboxAuditLogs(limit = 100, offset = 0) {
  const db = await getDb();
  if (!db) return [];
  const { inboxAuditLogs } = await import("../drizzle/schema");
  const rows = await db
    .select({
      id: inboxAuditLogs.id,
      userId: inboxAuditLogs.userId,
      guestName: inboxAuditLogs.guestName,
      departureDate: inboxAuditLogs.departureDate,
      bookingReference: inboxAuditLogs.bookingReference,
      resultsCount: inboxAuditLogs.resultsCount,
      searchedAt: inboxAuditLogs.searchedAt,
      userName: users.name,
      userEmail: users.email,
    })
    .from(inboxAuditLogs)
    .leftJoin(users, eq(inboxAuditLogs.userId, users.id))
    .orderBy(desc(inboxAuditLogs.searchedAt))
    .limit(limit)
    .offset(offset);
  return rows;
}

// ─── Booking Email Links ──────────────────────────────────────────────────────

export async function linkEmailToBooking(data: {
  bookingId: number;
  cachedEmailId: number;
  linkedBy: number;
  note?: string;
}) {
  const db = await getDb();
  if (!db) return null;
  const { bookingEmailLinks } = await import("../drizzle/schema");
  // Prevent duplicate links
  const existing = await db
    .select({ id: bookingEmailLinks.id })
    .from(bookingEmailLinks)
    .where(
      and(
        eq(bookingEmailLinks.bookingId, data.bookingId),
        eq(bookingEmailLinks.cachedEmailId, data.cachedEmailId)
      )
    )
    .limit(1);
  if (existing.length > 0) return existing[0];
  const result = await db.insert(bookingEmailLinks).values(data);
  return { id: Number(result[0].insertId) };
}

export async function unlinkEmailFromBooking(linkId: number, userId: number) {
  const db = await getDb();
  if (!db) return;
  const { bookingEmailLinks } = await import("../drizzle/schema");
  await db
    .delete(bookingEmailLinks)
    .where(
      and(
        eq(bookingEmailLinks.id, linkId),
        eq(bookingEmailLinks.linkedBy, userId)
      )
    );
}

export async function getLinkedEmailsForBooking(bookingId: number) {
  const db = await getDb();
  if (!db) return [];
  const { bookingEmailLinks, cachedEmails, users } = await import("../drizzle/schema");
  return db
    .select({
      linkId: bookingEmailLinks.id,
      note: bookingEmailLinks.note,
      linkedAt: bookingEmailLinks.linkedAt,
      linkedByName: users.name,
      emailId: cachedEmails.id,
      uid: cachedEmails.uid,
      subject: cachedEmails.subject,
      fromAddress: cachedEmails.fromAddress,
      fromName: cachedEmails.fromName,
      emailDate: cachedEmails.emailDate,
      snippet: cachedEmails.snippet,
      bodyHtml: cachedEmails.bodyHtml,
      hasAttachments: cachedEmails.hasAttachments,
      attachmentNames: cachedEmails.attachmentNames,
      s3Keys: cachedEmails.s3Keys,
    })
    .from(bookingEmailLinks)
    .innerJoin(cachedEmails, eq(bookingEmailLinks.cachedEmailId, cachedEmails.id))
    .leftJoin(users, eq(bookingEmailLinks.linkedBy, users.id))
    .where(eq(bookingEmailLinks.bookingId, bookingId))
    .orderBy(desc(bookingEmailLinks.linkedAt));
}
