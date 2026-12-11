import { createHash, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, gte, inArray, lt, lte, ne, or } from "drizzle-orm";
import { z } from "zod";
import {
  users,
  calendarEvents,
  agentCrmProfiles,
  agentRecordMerges,
  businessStaffMemberships,
  staffRoleAssignments,
  staffInstructorCourses,
  academyCourses,
  staffHolidayRequests as requests,
  staffHolidayNotifications as notifications,
  type StaffHolidayRequest,
  type StaffHolidayNotification,
} from "../drizzle/schema";
import {
  holidayCreateInput,
  holidayListInput,
  holidayDecideInput,
  holidayCancelInput,
  holidayCalendarInput,
  holidayDate,
  holidayTeamAvailabilityInput,
  holidayRetryInput,
  type HolidayContextDto,
  type HolidayMutationResult,
  type HolidayRequestDto,
  type HolidayNotificationStatus,
  type HolidayCalendarDto,
  type HolidayTeamAvailabilityDto,
  type HolidayListDto,
} from "../shared/staff-holidays";
import { staffAccountEligible } from "../shared/staff-access";
import {
  calendarDayWindow,
  expandCalendarOccurrences,
} from "../shared/calendar-occurrences";
import { getDb } from "./db";
import { sendDirectEmail } from "./email";

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type StaffHolidayDb = Pick<Database, "select" | "insert" | "update">;
export type StaffHolidaysDependencies = {
  getDb: () => Promise<Database | null>;
  sendEmail: typeof sendDirectEmail;
  now: () => Date;
  claimToken: () => string;
  sendTimeoutMs: number;
};
type Actor = {
  id: number;
  name: string | null;
  email: string | null;
  isAdmin: boolean;
  canApprove: boolean;
};
type FrozenEmail = {
  toEmail: string;
  toName: string;
  subject: string;
  html: string;
  auditUserId: number;
  triggerKey: string;
  preRenderedHtml: true;
};
const MAX_ID = 47;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const PORTAL = "https://portal.thejltgroup.co.uk";
const teamAvailabilityRows = z
  .array(
    z
      .object({
        staffId: z.number().int().positive().safe(),
        staffName: z.string().nullable(),
        startDate: holidayDate,
        endDate: holidayDate,
      })
      .strict()
      .refine(row => row.endDate >= row.startDate)
  )
  .max(201);
const legacyAvailabilityRows = z
  .array(
    z
      .object({
        eventId: z.number().int().positive().safe(),
        staffId: z.number().int().positive().safe().nullable(),
        staffName: z.string().nullable(),
        title: z.string().max(255),
        startDate: z.date(),
        endDate: z.date(),
        recurrenceRule: z.enum([
          "none",
          "daily",
          "weekly",
          "monthly",
          "yearly",
        ]),
        recurrenceEndDate: z.date().nullable(),
      })
      .strict()
      .refine(
        row =>
          row.endDate >= row.startDate &&
          (row.recurrenceRule === "none" ||
            !row.recurrenceEndDate ||
            row.recurrenceEndDate >= row.startDate)
      )
  )
  .max(201);
const londonDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
function legacyHolidayDate(date: Date): string {
  const parts = londonDateFormat.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(p => p.type === type)?.value;
  return holidayDate.parse(`${part("year")}-${part("month")}-${part("day")}`);
}
function fail(
  code:
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "BAD_REQUEST"
    | "PRECONDITION_FAILED"
    | "INTERNAL_SERVER_ERROR",
  message: string
): never {
  throw new TRPCError({ code, message });
}
function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    fail("BAD_REQUEST", "Check the holiday request input and date range");
  return parsed.data;
}
const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    char =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!
  );
// FrozenEmail contains only primitive values. Include every field, in stable
// key order, because native MySQL JSON does not preserve member insertion order.
const hash = (value: FrozenEmail) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        Object.entries(value).sort(([left], [right]) =>
          left < right ? -1 : left > right ? 1 : 0
        )
      )
    )
    .digest("hex");
function changed(result: unknown): boolean {
  return (
    Number(
      (Array.isArray(result) ? result[0] : (result as any))?.affectedRows
    ) === 1
  );
}

/** All authority comes from the supplied transaction, including the final checks. */
export async function requireStaffHolidayActor(
  db: StaffHolidayDb,
  actorId: number
): Promise<Actor> {
  if (!Number.isSafeInteger(actorId) || actorId < 1)
    fail("FORBIDDEN", "Active internal staff access is required");
  const [row] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      isActive: users.isActive,
      portalStatus: users.portalStatus,
      mustChangePassword: users.mustChangePassword,
      crmStatus: agentCrmProfiles.agentStatus,
      archiveId: agentRecordMerges.id,
      businessId: businessStaffMemberships.id,
    })
    .from(users)
    .leftJoin(agentCrmProfiles, eq(agentCrmProfiles.userId, users.id))
    .leftJoin(agentRecordMerges, eq(agentRecordMerges.sourceUserId, users.id))
    .leftJoin(
      businessStaffMemberships,
      eq(businessStaffMemberships.staffUserId, users.id)
    )
    .where(eq(users.id, actorId))
    .limit(1)
    .for("update");
  if (
    !row ||
    row.isActive !== true ||
    row.mustChangePassword !== false ||
    row.archiveId != null ||
    row.businessId != null
  )
    fail("FORBIDDEN", "Active internal staff access is required");
  const isAdmin = row.role === "admin" || row.role === "super_admin";
  if (!isAdmin) {
    if (!staffAccountEligible({ ...row, archived: row.archiveId != null }))
      fail("FORBIDDEN", "Active internal staff access is required");
    const grants = await db
      .select({
        id: staffRoleAssignments.id,
        staffRole: staffRoleAssignments.staffRole,
      })
      .from(staffRoleAssignments)
      .where(
        and(
          eq(staffRoleAssignments.userId, actorId),
          eq(staffRoleAssignments.isActive, true)
        )
      )
      .for("update");
    let eligible = grants.some(grant => grant.staffRole === "agent_engagement");
    for (const grant of grants.filter(
      grant => grant.staffRole === "instructor"
    )) {
      const courses = await db
        .select({ courseId: staffInstructorCourses.courseId })
        .from(staffInstructorCourses)
        .innerJoin(
          academyCourses,
          eq(academyCourses.id, staffInstructorCourses.courseId)
        )
        .where(
          and(
            eq(staffInstructorCourses.assignmentId, grant.id),
            ne(academyCourses.status, "archived")
          )
        )
        .limit(1)
        .for("update");
      eligible ||= courses.length > 0;
    }
    if (!eligible)
      fail("FORBIDDEN", "Active internal staff access is required");
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    isAdmin,
    canApprove: row.id === MAX_ID && row.role === "super_admin",
  };
}
function requireMax(actor: Actor) {
  if (!actor.canApprove)
    fail("FORBIDDEN", "Only Max Kelly can approve or decline requests");
}
async function requestFor(db: StaffHolidayDb, actor: Actor, id: number) {
  const [row] = await db
    .select()
    .from(requests)
    .where(
      and(
        eq(requests.id, id),
        actor.canApprove ? undefined : eq(requests.requesterId, actor.id)
      )
    )
    .limit(1)
    .for("update");
  if (!row) fail("NOT_FOUND", "Holiday request not found");
  return row;
}
async function latestNotification(
  db: StaffHolidayDb,
  row: StaffHolidayRequest
) {
  const [notification] = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.requestId, row.id),
        eq(notifications.version, row.version)
      )
    )
    .orderBy(desc(notifications.id))
    .limit(1)
    .for("update");
  return notification;
}
async function resultFor(
  db: StaffHolidayDb,
  row: StaffHolidayRequest
): Promise<HolidayMutationResult> {
  return {
    id: row.id,
    status: row.status,
    version: row.version,
    notificationStatus:
      (await latestNotification(db, row))?.state ?? "unavailable",
  };
}

export function createStaffHolidaysService(
  overrides: Partial<StaffHolidaysDependencies> = {}
) {
  const deps: StaffHolidaysDependencies = {
    getDb,
    sendEmail: sendDirectEmail,
    now: () => new Date(),
    claimToken: randomUUID,
    sendTimeoutMs: 10_000,
    ...overrides,
  };
  async function database() {
    const db = await deps.getDb();
    if (!db)
      fail(
        "INTERNAL_SERVER_ERROR",
        "Holiday requests are temporarily unavailable"
      );
    return db;
  }
  async function transaction<T>(
    run: (tx: StaffHolidayDb) => Promise<T>
  ): Promise<T> {
    return (await database()).transaction(run, {
      isolationLevel: "read committed",
    });
  }
  // No SQL text, private parameters, provider response or raw errors escape this module.
  function safe<Args extends unknown[], Result>(
    fn: (...args: Args) => Promise<Result>
  ) {
    return async (...args: Args): Promise<Result> => {
      try {
        return await fn(...args);
      } catch (error) {
        if (
          error instanceof TRPCError &&
          error.code !== "INTERNAL_SERVER_ERROR"
        )
          throw error;
        if ((error as { code?: string })?.code === "ER_DUP_ENTRY")
          fail(
            "CONFLICT",
            "This request identity has already been used; reload before continuing"
          );
        fail(
          "INTERNAL_SERVER_ERROR",
          "Holiday requests could not be completed. Reload or contact Max Kelly."
        );
      }
    };
  }
  async function queue(
    tx: StaffHolidayDb,
    row: StaffHolidayRequest,
    kind: StaffHolidayNotification["kind"],
    recipientId: number
  ) {
    const [person] = await tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, row.requesterId))
      .limit(1);
    // The link is rendered at claim time from the fresh recipient's role. No private comments.
    const name = person?.name ?? "Staff member";
    const subject = `Holiday request: ${row.status}`;
    const bodyHtml = `<p>${escape(name)}: ${escape(row.startDate)} to ${escape(row.endDate)} (inclusive).</p><p>Status: ${escape(row.status)}.</p>`;
    const now = deps.now();
    await tx.insert(notifications).values({
      requestId: row.id,
      version: row.version,
      kind,
      recipientId,
      state: "pending",
      subject,
      bodyHtml,
      createdAt: now,
      updatedAt: now,
    });
  }

  /** Claim commits before email. A stuck/ambiguous 'sending' is never automatically retried. */
  async function dispatch(
    actorId: number,
    id: number,
    manual: boolean
  ): Promise<HolidayNotificationStatus> {
    const claimed = await transaction(async tx => {
      const actor = await requireStaffHolidayActor(tx, actorId);
      const row = await requestFor(tx, actor, id);
      const notification = await latestNotification(tx, row);
      if (!notification) return { state: "unavailable" as const };
      if (
        notification.state === "sent" ||
        notification.state === "sending" ||
        notification.state === "unavailable"
      )
        return { state: notification.state };
      const now = deps.now();
      if (
        notification.firstAttemptAt &&
        (now.getTime() < notification.firstAttemptAt.getTime() ||
          now.getTime() - notification.firstAttemptAt.getTime() >= WINDOW_MS)
      ) {
        if (manual)
          fail(
            "PRECONDITION_FAILED",
            "The safe email retry window has expired. Contact Max Kelly."
          );
        return { state: "failed" as const };
      }
      let recipient: Actor;
      try {
        recipient = await requireStaffHolidayActor(
          tx,
          notification.recipientId
        );
        if (
          (notification.kind === "request" ||
            notification.kind === "withdrawal") &&
          !recipient.canApprove
        )
          fail("FORBIDDEN", "Approver is unavailable");
        if (!z.string().email().max(320).safeParse(recipient.email).success)
          fail("FORBIDDEN", "Recipient is unavailable");
      } catch (error) {
        if (!(error instanceof TRPCError) || error.code !== "FORBIDDEN")
          throw error;
        await tx
          .update(notifications)
          .set({ state: "unavailable", updatedAt: now })
          .where(
            and(
              eq(notifications.id, notification.id),
              eq(notifications.state, notification.state)
            )
          );
        await requireStaffHolidayActor(tx, actorId);
        return { state: "unavailable" as const };
      }
      const frozen = notification.payload as FrozenEmail | null;
      // Frozen payload cannot silently change after a previous provider attempt.
      if (
        frozen &&
        (frozen.toEmail !== recipient.email ||
          frozen.toName !== (recipient.name ?? "Staff member") ||
          notification.payloadHash !== hash(frozen))
      ) {
        await tx
          .update(notifications)
          .set({ state: "unavailable", updatedAt: now })
          .where(
            and(
              eq(notifications.id, notification.id),
              eq(notifications.state, notification.state)
            )
          );
        await requireStaffHolidayActor(tx, actorId);
        return { state: "unavailable" as const };
      }
      const link = `${PORTAL}${recipient.isAdmin ? "/admin/staff-holidays" : "/staff/holidays"}`;
      const payload: FrozenEmail = frozen ?? {
        toEmail: recipient.email!,
        toName: recipient.name ?? "Staff member",
        subject: notification.subject,
        html: `${notification.bodyHtml}<p><a href="${link}">Open holidays in the Portal</a></p>`,
        preRenderedHtml: true,
        auditUserId: recipient.id,
        triggerKey: "staff_holiday",
      };
      const token = deps.claimToken();
      const updated = await tx
        .update(notifications)
        .set({
          state: "sending",
          claimToken: token,
          payload,
          payloadHash: hash(payload),
          firstAttemptAt: notification.firstAttemptAt ?? now,
          updatedAt: now,
        })
        .where(
          and(
            eq(notifications.id, notification.id),
            eq(notifications.state, notification.state),
            eq(notifications.version, row.version)
          )
        );
      if (!changed(updated)) return { state: "sending" as const };
      const finalActor = await requireStaffHolidayActor(tx, actorId);
      if (row.requesterId !== finalActor.id && !finalActor.canApprove)
        fail("NOT_FOUND", "Holiday request not found");
      const finalRecipient = await requireStaffHolidayActor(
        tx,
        notification.recipientId
      );
      if (
        finalRecipient.email !== recipient.email ||
        finalRecipient.name !== recipient.name ||
        ((notification.kind === "request" ||
          notification.kind === "withdrawal") &&
          !finalRecipient.canApprove)
      )
        fail(
          "FORBIDDEN",
          "Notification authority changed; reload before continuing"
        );
      return { state: "sending" as const, notification, token, payload };
    });
    if (!claimed.payload || !claimed.notification || !claimed.token)
      return claimed.state;
    const { payload, notification, token } = claimed;
    // A new read-committed transaction guards the committed claim immediately before
    // the external side effect. External email cannot be atomic with a DB commit.
    try {
      await transaction(async tx => {
        const actor = await requireStaffHolidayActor(tx, actorId);
        const row = await requestFor(tx, actor, id);
        const current = await latestNotification(tx, row);
        const recipient = await requireStaffHolidayActor(
          tx,
          notification.recipientId
        );
        if (
          row.version !== notification.version ||
          current?.id !== notification.id ||
          current.state !== "sending" ||
          current.claimToken !== token ||
          current.payloadHash !== hash(payload) ||
          recipient.email !== payload.toEmail ||
          (recipient.name ?? "Staff member") !== payload.toName ||
          ((notification.kind === "request" ||
            notification.kind === "withdrawal") &&
            !recipient.canApprove)
        )
          fail(
            "PRECONDITION_FAILED",
            "Notification authority changed; reload before continuing"
          );
        await requireStaffHolidayActor(tx, actorId);
      });
    } catch {
      try {
        await transaction(async tx => {
          await tx
            .update(notifications)
            .set({ state: "unavailable", updatedAt: deps.now() })
            .where(
              and(
                eq(notifications.id, notification.id),
                eq(notifications.state, "sending"),
                eq(notifications.claimToken, token)
              )
            );
        });
      } catch {
        return "sending";
      }
      return "unavailable";
    }
    let accepted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race([
        deps.sendEmail({
          ...payload,
          idempotencyKey: `staff-holiday-${notification.id}`,
        }),
        new Promise<null>(resolve => {
          timer = setTimeout(() => resolve(null), deps.sendTimeoutMs);
        }),
      ]);
      // The provider call may still complete: leave its durable claim ambiguous,
      // never retry it and never label a timeout as a confirmed failure/success.
      if (outcome === null) return "sending";
      accepted =
        outcome.success === true &&
        typeof outcome.providerMessageId === "string" &&
        outcome.providerMessageId.length > 0;
    } catch {
      return "sending";
    } finally {
      // Unknown acceptance is not a definite failure.
      if (timer) clearTimeout(timer);
    }
    try {
      const completed = await transaction(async tx => {
        const updated = await tx
          .update(notifications)
          .set({
            state: accepted ? "sent" : "failed",
            sentAt: accepted ? deps.now() : null,
            updatedAt: deps.now(),
          })
          .where(
            and(
              eq(notifications.id, notification.id),
              eq(notifications.state, "sending"),
              eq(notifications.claimToken, token)
            )
          );
        return changed(updated);
      });
      if (!completed) return "sending";
    } catch {
      return "sending";
    } // Provider may have accepted; never claim a definite outcome.
    return accepted ? "sent" : "failed";
  }
  // A committed request must survive even a failed post-commit claim/result write.
  async function afterCommit(
    actorId: number,
    row: StaffHolidayRequest,
    attempt: boolean
  ): Promise<HolidayMutationResult> {
    let notificationStatus: HolidayNotificationStatus = "pending";
    try {
      if (attempt) notificationStatus = await dispatch(actorId, row.id, false);
      return await transaction(async tx => {
        const actor = await requireStaffHolidayActor(tx, actorId);
        const current = await requestFor(tx, actor, row.id);
        const result = await resultFor(tx, current);
        const finalActor = await requireStaffHolidayActor(tx, actorId);
        if (current.requesterId !== finalActor.id && !finalActor.canApprove)
          fail("NOT_FOUND", "Holiday request not found");
        return result;
      });
    } catch {
      notificationStatus = "unavailable";
    }
    return {
      id: row.id,
      status: row.status,
      version: row.version,
      notificationStatus,
    };
  }

  return {
    context: safe(
      async (actorId: number): Promise<HolidayContextDto> =>
        transaction(async tx => {
          await requireStaffHolidayActor(tx, actorId);
          const actor = await requireStaffHolidayActor(tx, actorId);
          return {
            actorId: actor.id,
            canRequest: true,
            canApprove: actor.canApprove,
            approverName: "Max Kelly",
          };
        })
    ),
    list: safe(
      async (
        actorId: number,
        value: z.input<typeof holidayListInput>
      ): Promise<HolidayListDto> => {
        const input = parse(holidayListInput, value);
        return transaction(async tx => {
          const actor = await requireStaffHolidayActor(tx, actorId);
          if (input.scope === "approvals") requireMax(actor);
          const rows = await tx
            .select()
            .from(requests)
            .where(
              and(
                input.scope === "mine"
                  ? eq(requests.requesterId, actor.id)
                  : undefined,
                input.status ? eq(requests.status, input.status) : undefined,
                input.cursor ? lt(requests.id, input.cursor) : undefined
              )
            )
            .orderBy(desc(requests.id))
            .limit(input.limit + 1);
          const items: HolidayRequestDto[] = [];
          for (const row of rows.slice(0, input.limit)) {
            const [requester] = await tx
              .select({ name: users.name })
              .from(users)
              .where(eq(users.id, row.requesterId))
              .limit(1);
            const [decider] = row.decidedById
              ? await tx
                  .select({ name: users.name })
                  .from(users)
                  .where(eq(users.id, row.decidedById))
                  .limit(1)
              : [];
            items.push({
              id: row.id,
              requesterId: row.requesterId,
              requesterName: requester?.name ?? null,
              startDate: row.startDate,
              endDate: row.endDate,
              note: row.note,
              status: row.status,
              version: row.version,
              decisionNote: row.decisionNote,
              decidedByName: decider?.name ?? null,
              decidedAt: row.decidedAt,
              createdAt: row.createdAt,
              notificationStatus:
                (await latestNotification(tx, row))?.state ?? "unavailable",
            });
          }
          const finalActor = await requireStaffHolidayActor(tx, actorId);
          if (input.scope === "approvals") requireMax(finalActor);
          return {
            actorId: finalActor.id,
            items,
            nextCursor:
              rows.length > input.limit ? items[items.length - 1]!.id : null,
          };
        });
      }
    ),
    create: safe(
      async (
        actorId: number,
        value: z.input<typeof holidayCreateInput>
      ): Promise<HolidayMutationResult> => {
        const input = parse(holidayCreateInput, value);
        const saved = await transaction(async tx => {
          // This user FOR UPDATE lock also serializes empty overlap ranges and UUID replays.
          const actor = await requireStaffHolidayActor(tx, actorId);
          const [existing] = await tx
            .select()
            .from(requests)
            .where(
              eq(requests.clientRequestId, input.clientRequestId.toLowerCase())
            )
            .limit(1)
            .for("update");
          if (existing) {
            if (
              existing.requesterId !== actor.id ||
              existing.startDate !== input.startDate ||
              existing.endDate !== input.endDate ||
              existing.note !== (input.note ?? null)
            )
              fail(
                "CONFLICT",
                "This request identity has already been used with different details"
              );
            await requireStaffHolidayActor(tx, actorId);
            return { row: existing, attempt: false };
          }
          const overlap = await tx
            .select({ id: requests.id })
            .from(requests)
            .where(
              and(
                eq(requests.requesterId, actor.id),
                inArray(requests.status, ["pending", "approved"]),
                lte(requests.startDate, input.endDate),
                gte(requests.endDate, input.startDate)
              )
            )
            .limit(1)
            .for("update");
          if (overlap.length)
            fail(
              "CONFLICT",
              "These dates overlap an existing pending or approved request"
            );
          const now = deps.now();
          await tx.insert(requests).values({
            clientRequestId: input.clientRequestId.toLowerCase(),
            requesterId: actor.id,
            startDate: input.startDate,
            endDate: input.endDate,
            note: input.note ?? null,
            status: "pending",
            version: 1,
            createdAt: now,
            updatedAt: now,
          });
          const [row] = await tx
            .select()
            .from(requests)
            .where(
              eq(requests.clientRequestId, input.clientRequestId.toLowerCase())
            )
            .limit(1)
            .for("update");
          if (!row)
            fail("INTERNAL_SERVER_ERROR", "Request could not be verified");
          await queue(tx, row, "request", MAX_ID);
          await requireStaffHolidayActor(tx, actorId);
          return { row, attempt: true };
        });
        return afterCommit(actorId, saved.row, saved.attempt);
      }
    ),
    decide: safe(
      async (
        actorId: number,
        value: z.input<typeof holidayDecideInput>
      ): Promise<HolidayMutationResult> => {
        const input = parse(holidayDecideInput, value);
        const row = await transaction(async tx => {
          const actor = await requireStaffHolidayActor(tx, actorId);
          requireMax(actor);
          const current = await requestFor(tx, actor, input.id);
          if (
            current.status !== "pending" ||
            current.version !== input.expectedVersion
          )
            fail(
              "CONFLICT",
              "This holiday request changed; reload before continuing"
            );
          if (input.decision === "approved")
            await requireStaffHolidayActor(tx, current.requesterId);
          const now = deps.now();
          const updated = await tx
            .update(requests)
            .set({
              status: input.decision,
              version: current.version + 1,
              decidedById: actor.id,
              decidedAt: now,
              decisionNote: input.decisionNote ?? null,
              updatedAt: now,
            })
            .where(
              and(
                eq(requests.id, current.id),
                eq(requests.requesterId, current.requesterId),
                eq(requests.version, input.expectedVersion),
                eq(requests.status, "pending")
              )
            );
          if (!changed(updated))
            fail(
              "CONFLICT",
              "This holiday request changed; reload before continuing"
            );
          const saved = await requestFor(tx, actor, current.id);
          if (
            saved.version !== current.version + 1 ||
            saved.status !== input.decision
          )
            fail("CONFLICT", "Request changed; reload before continuing");
          await queue(tx, saved, "decision", saved.requesterId);
          if (input.decision === "approved")
            await requireStaffHolidayActor(tx, current.requesterId);
          requireMax(await requireStaffHolidayActor(tx, actorId));
          return saved;
        });
        return afterCommit(actorId, row, true);
      }
    ),
    cancel: safe(
      async (
        actorId: number,
        value: z.input<typeof holidayCancelInput>
      ): Promise<HolidayMutationResult> => {
        const input = parse(holidayCancelInput, value);
        const row = await transaction(async tx => {
          const actor = await requireStaffHolidayActor(tx, actorId);
          const current = await requestFor(tx, actor, input.id);
          const maxAction = actor.canApprove;
          if (
            (!maxAction && current.status !== "pending") ||
            !["pending", "approved"].includes(current.status) ||
            current.version !== input.expectedVersion
          )
            fail(
              "CONFLICT",
              "This holiday request changed or cannot be withdrawn; reload before continuing"
            );
          const now = deps.now();
          // Original decision fields remain intact on approved cancellation.
          const updated = await tx
            .update(requests)
            .set({
              status: "cancelled",
              version: current.version + 1,
              cancelledById: actor.id,
              cancelledAt: now,
              updatedAt: now,
            })
            .where(
              and(
                eq(requests.id, current.id),
                eq(requests.requesterId, current.requesterId),
                eq(requests.version, input.expectedVersion),
                eq(requests.status, current.status)
              )
            );
          if (!changed(updated))
            fail(
              "CONFLICT",
              "This holiday request changed; reload before continuing"
            );
          const saved = await requestFor(tx, actor, current.id);
          if (
            saved.version !== current.version + 1 ||
            saved.status !== "cancelled"
          )
            fail("CONFLICT", "Request changed; reload before continuing");
          const withdrawal = !maxAction && current.status === "pending";
          await queue(
            tx,
            saved,
            withdrawal ? "withdrawal" : "cancellation",
            withdrawal ? MAX_ID : saved.requesterId
          );
          const finalActor = await requireStaffHolidayActor(tx, actorId);
          if (maxAction) requireMax(finalActor);
          else if (saved.requesterId !== finalActor.id)
            fail("NOT_FOUND", "Holiday request not found");
          return saved;
        });
        return afterCommit(actorId, row, true);
      }
    ),
    calendar: safe(
      async (
        actorId: number,
        value: z.input<typeof holidayCalendarInput>
      ): Promise<HolidayCalendarDto> => {
        const input = parse(holidayCalendarInput, value);
        return transaction(async tx => {
          const actor = await requireStaffHolidayActor(tx, actorId);
          if (!actor.isAdmin && input.staffIds?.some(id => id !== actor.id))
            fail("FORBIDDEN", "Only your own approved holidays are available");
          const staffIds = actor.isAdmin ? input.staffIds : [actor.id];
          const rows =
            staffIds?.length === 0
              ? []
              : await tx
                  .select({
                    id: requests.id,
                    staffId: requests.requesterId,
                    staffName: users.name,
                    startDate: requests.startDate,
                    endDate: requests.endDate,
                  })
                  .from(requests)
                  .leftJoin(users, eq(users.id, requests.requesterId))
                  .where(
                    and(
                      eq(requests.status, "approved"),
                      lte(requests.startDate, input.to),
                      gte(requests.endDate, input.from),
                      staffIds
                        ? inArray(requests.requesterId, staffIds)
                        : undefined
                    )
                  )
                  .orderBy(desc(requests.id))
                  .limit(201);
          const finalActor = await requireStaffHolidayActor(tx, actorId);
          if (actor.isAdmin && !finalActor.isAdmin)
            fail(
              "FORBIDDEN",
              "Calendar access changed; reload before continuing"
            );
          return {
            actorId: finalActor.id,
            items: rows.slice(0, 200).map(row => ({
              id: row.id,
              staffId: row.staffId,
              staffName: row.staffName,
              startDate: row.startDate,
              endDate: row.endDate,
            })),
            truncated: rows.length > 200,
          };
        });
      }
    ),
    teamAvailability: safe(
      async (
        actorId: number,
        value: z.input<typeof holidayTeamAvailabilityInput>
      ): Promise<HolidayTeamAvailabilityDto> => {
        const input = parse(holidayTeamAvailabilityInput, value);
        return transaction(async tx => {
          await requireStaffHolidayActor(tx, actorId);
          const rows = await tx
            .select({
              staffId: requests.requesterId,
              staffName: users.name,
              startDate: requests.startDate,
              endDate: requests.endDate,
            })
            .from(requests)
            .leftJoin(users, eq(users.id, requests.requesterId))
            .where(
              and(
                eq(requests.status, "approved"),
                lte(requests.startDate, input.to),
                gte(requests.endDate, input.from)
              )
            )
            .orderBy(desc(requests.id))
            .limit(201);
          // Validate the look-ahead row too: malformed reads are unavailable,
          // not a partial or deceptively empty team result. Stored spans need
          // valid dates, but only the incoming window has the 366-day limit.
          const parsed = teamAvailabilityRows.safeParse(rows);
          if (
            !parsed.success ||
            parsed.data.some(
              row => row.startDate > input.to || row.endDate < input.from
            )
          )
            fail("INTERNAL_SERVER_ERROR", "Team leave could not be verified");
          // Older holidays live in calendar_events, not approved requests. Read
          // their minimal calendar context separately; never convert or approve
          // them, infer a person from a title, or expose descriptions/notes.
          const rangeStart = calendarDayWindow(
            new Date(`${input.from}T12:00:00Z`)
          ).start;
          const rangeEnd = calendarDayWindow(
            new Date(`${input.to}T12:00:00Z`)
          ).end;
          const legacyRows = await tx
            .select({
              eventId: calendarEvents.id,
              staffId: calendarEvents.assigneeId,
              staffName: users.name,
              title: calendarEvents.title,
              startDate: calendarEvents.startDate,
              endDate: calendarEvents.endDate,
              recurrenceRule: calendarEvents.recurrenceRule,
              recurrenceEndDate: calendarEvents.recurrenceEndDate,
            })
            .from(calendarEvents)
            .leftJoin(users, eq(users.id, calendarEvents.assigneeId))
            .where(
              and(
                eq(calendarEvents.type, "holiday"),
                or(
                  and(
                    eq(calendarEvents.recurrenceRule, "none"),
                    lte(calendarEvents.startDate, rangeEnd),
                    gte(calendarEvents.endDate, rangeStart)
                  ),
                  and(
                    ne(calendarEvents.recurrenceRule, "none"),
                    lte(calendarEvents.startDate, rangeEnd)
                  )
                )
              )
            )
            .orderBy(desc(calendarEvents.id))
            .limit(201);
          const legacy = legacyAvailabilityRows.safeParse(legacyRows);
          if (!legacy.success)
            fail("INTERNAL_SERVER_ERROR", "Team leave could not be verified");
          const legacyItems: HolidayTeamAvailabilityDto["legacyItems"] = [];
          let incompleteRecurrence = false;
          for (const row of legacy.data.slice(0, 200)) {
            // The shared calendar helper has an existing three-year horizon
            // for null-ended series and 500-iteration safety limit. Do not
            // alter the calendar globally or claim complete absence past them.
            const horizon = new Date(row.startDate);
            horizon.setUTCFullYear(horizon.getUTCFullYear() + 3);
            if (
              row.recurrenceRule !== "none" &&
              !row.recurrenceEndDate &&
              rangeEnd > horizon
            )
              incompleteRecurrence = true;
            for (const occurrence of expandCalendarOccurrences(
              { ...row, id: row.eventId },
              rangeStart,
              rangeEnd,
              () => {
                incompleteRecurrence = true;
              }
            )) {
              legacyItems.push({
                eventId: row.eventId,
                staffId: row.staffId,
                staffName: row.staffName,
                title: row.title,
                startDate: legacyHolidayDate(occurrence.occurrenceStart),
                endDate: legacyHolidayDate(occurrence.occurrenceEnd),
              });
              if (legacyItems.length > 200) break;
            }
            if (legacyItems.length > 200) break;
          }
          const actor = await requireStaffHolidayActor(tx, actorId);
          const checkedAt = deps.now();
          if (!z.date().safeParse(checkedAt).success)
            fail("INTERNAL_SERVER_ERROR", "Team leave could not be verified");
          return {
            actorId: actor.id,
            from: input.from,
            to: input.to,
            checkedAt,
            items: parsed.data.slice(0, 200).map(row => ({
              staffId: row.staffId,
              staffName: row.staffName,
              startDate: row.startDate,
              endDate: row.endDate,
            })),
            legacyItems: legacyItems.slice(0, 200),
            truncated:
              parsed.data.length > 200 ||
              legacy.data.length > 200 ||
              legacyItems.length > 200 ||
              incompleteRecurrence,
          };
        });
      }
    ),
    retryNotification: safe(
      async (actorId: number, value: z.input<typeof holidayRetryInput>) => {
        const input = parse(holidayRetryInput, value);
        return { notificationStatus: await dispatch(actorId, input.id, true) };
      }
    ),
  };
}

export const staffHolidaysService = createStaffHolidaysService();
