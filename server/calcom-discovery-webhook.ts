import type { RequestHandler } from "express";
import type { RecruitmentProspect as StoredProspect } from "../drizzle/schema";

export type DiscoveryCalendarScope = {
  eventTypeIds: number[];
  eventSlugs: string[];
};
type Prospect = Pick<
  StoredProspect,
  | "id"
  | "email"
  | "firstName"
  | "lastName"
  | "phone"
  | "tierInterest"
  | "pipelineStage"
  | "calComEventId"
  | "discoveryCallAt"
> &
  Partial<Pick<StoredProspect, "archivedAt" | "updatedAt">>;
type StageChange = {
  prospectId: number;
  toStage: string;
  changedByName: string;
  note: string;
};
export interface DiscoveryWebhookDependencies {
  getDiscoveryCalendarScope(): Promise<DiscoveryCalendarScope>;
  getAllRecruitmentProspects(options: { limit: number }): Promise<Prospect[]>;
  moveRecruitmentProspectStage(change: StageChange): Promise<unknown>;
  updateRecruitmentProspect(
    id: number,
    data: { calComEventId: string; discoveryCallAt: Date }
  ): Promise<unknown>;
  sendSupportEmail(message: {
    subject: string;
    html: string;
  }): Promise<unknown>;
  enrollProspectInWorkflow(id: number, stage: string): Promise<unknown>;
  processWorkflowEmailsInternal(options: {
    prospectId: number;
  }): Promise<unknown>;
  // Only fixed, non-PII messages are ever passed to the logger.
  logError(message: string): void;
}

// Lazy adapters keep unrelated bookings away from recruitment, email and workflows.
const productionDependencies: DiscoveryWebhookDependencies = {
  getDiscoveryCalendarScope: async () =>
    (await import("./staff-calendar-settings")).getDiscoveryCalendarScope(),
  getAllRecruitmentProspects: async options =>
    (await import("./recruitment-db")).getAllRecruitmentProspects(options),
  moveRecruitmentProspectStage: async change =>
    (await import("./recruitment-db")).moveRecruitmentProspectStage(change),
  updateRecruitmentProspect: async (id, data) =>
    (await import("./recruitment-db")).updateRecruitmentProspect(id, data),
  sendSupportEmail: async message =>
    (await import("./email")).sendSupportEmail(message),
  enrollProspectInWorkflow: async (id, stage) =>
    (await import("./recruitment-workflow-db")).enrollProspectInWorkflow(
      id,
      stage
    ),
  processWorkflowEmailsInternal: async options =>
    (
      await import("./recruitment-workflow-router")
    ).processWorkflowEmailsInternal(options),
  logError: message => console.error(message),
};

const PROSPECT_LIMIT = 5000;
const BOOKABLE_STAGES = new Set([
  "new_enquiry",
  "application_received",
  "ar_approved",
  "discovery_call_booked",
  "rebook_required",
  "did_not_turn_up",
]);
const STAFF_METADATA = new Set([
  "jltNamespace",
  "jltHostUserId",
  "jltCallId",
  "jltParticipantId",
  "jltOperationId",
  "jltAppointmentType",
  "jltSource",
]);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const positiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const slug = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 128 &&
  /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(value);
const uid = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,254}$/.test(value);
function staffMarked(value: unknown): boolean {
  // Presence, not truthiness, matters: an empty/malformed staff marker is not discovery proof.
  return (
    object(value) && Object.keys(value).some(key => STAFF_METADATA.has(key))
  );
}
function scoped(
  payload: Record<string, unknown>,
  scope: DiscoveryCalendarScope
): boolean {
  if (
    !object(scope) ||
    !Array.isArray(scope.eventTypeIds) ||
    !Array.isArray(scope.eventSlugs) ||
    !scope.eventTypeIds.every(positiveId) ||
    !scope.eventSlugs.every(slug)
  )
    return false;
  const hasId = payload.eventTypeId !== undefined;
  const hasSlug = payload.type !== undefined;
  if (
    (hasId && !positiveId(payload.eventTypeId)) ||
    (hasSlug && !slug(payload.type))
  )
    return false;
  const slugs = new Set(scope.eventSlugs);
  // A supplied slug must agree even when an ID is verified. When IDs have been
  // configured, a supplied ID must agree too. With no verified IDs yet, the
  // configured exact slugs remain usable; an unknown ID alone never authorizes a call.
  if (hasSlug && !slugs.has(payload.type as string)) return false;
  if (
    hasId &&
    scope.eventTypeIds.length &&
    !scope.eventTypeIds.includes(payload.eventTypeId as number)
  )
    return false;
  return (
    (hasSlug && slugs.has(payload.type as string)) ||
    (hasId && scope.eventTypeIds.includes(payload.eventTypeId as number))
  );
}
function date(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parts =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(
      value
    );
  if (!parts) return null;
  const [, year, month, day, hour, minute, second] = parts.map(Number);
  if (
    year < 1970 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return null;
  const result = new Date(value);
  return Number.isFinite(result.getTime()) ? result : null;
}
function storedTime(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const time =
    value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}
function escapeHtml(value: unknown): string {
  return String(value ?? "—").replace(
    /[&<>"']/g,
    character =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]!
  );
}
function supportMessage(
  prospect: Prospect,
  start: Date
): { subject: string; html: string } {
  const name = `${prospect.firstName} ${prospect.lastName}`;
  const callDate = start.toLocaleString("en-GB", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: "Europe/London",
  });
  const rows = [
    ["Name", name],
    ["Email", prospect.email],
    ["Phone", prospect.phone],
    ["Call Date & Time", callDate],
    ["Tier Interest", prospect.tierInterest],
    ["Pipeline Stage", "Discovery Call Booked"],
  ];
  return {
    subject: `Discovery Call Booked — ${name.replace(/[\r\n]/g, " ")}`,
    html: `<div style="font-family:'Poppins',Arial,sans-serif;max-width:600px;margin:0 auto;background:#FFF6ED;padding:32px;border-radius:16px;">
      <h2 style="color:#414141;margin:0 0 16px;">Discovery Call Booked</h2>
      <table style="width:100%;border-collapse:collapse;">${rows
        .map(
          ([label, value]) =>
            `<tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">${escapeHtml(label)}</td><td style="padding:6px 0;color:#414141;font-weight:600;">${escapeHtml(value)}</td></tr>`
        )
        .join("")}</table>
      <p style="margin:20px 0 0;"><a href="https://portal.thejltgroup.co.uk/crm/recruitment" style="display:inline-block;background:#02E6D2;color:#1a1a1a;font-weight:600;padding:12px 28px;border-radius:8px;text-decoration:none;">View in Agent Recruitment</a></p>
      <p style="margin:8px 0 0;color:#9ca3af;font-size:.8rem;">JLT Group Booking Portal — automated notification</p></div>`,
  };
}

/** The parsed-JSON recruitment route; does not bootstrap the server or alter Cal.com. */
export function createDiscoveryWebhookHandler(
  deps: DiscoveryWebhookDependencies = productionDependencies
): RequestHandler {
  async function workflow(id: number, stage: string): Promise<void> {
    try {
      await deps.enrollProspectInWorkflow(id, stage);
      await deps.processWorkflowEmailsInternal({ prospectId: id });
    } catch {
      deps.logError("[Cal.com Discovery] Workflow processing failed");
    }
  }
  const handle: RequestHandler = async (req, res) => {
    const skipped = () => res.status(200).json({ ok: true, skipped: true });
    try {
      const body: unknown = req.body;
      if (!object(body) || !object(body.payload)) return void skipped();
      const payload = body.payload;
      const trigger = body.triggerEvent;
      if (
        trigger !== "BOOKING_CREATED" &&
        trigger !== "BOOKING_RESCHEDULED" &&
        trigger !== "BOOKING_CANCELLED"
      )
        return void skipped();
      if (
        staffMarked(body.metadata) ||
        staffMarked(payload.metadata) ||
        (object(payload.eventType) && staffMarked(payload.eventType.metadata))
      )
        return void skipped();
      const attendees = payload.attendees;
      if (
        !Array.isArray(attendees) ||
        !attendees.length ||
        attendees.length > 100 ||
        attendees.some(
          attendee =>
            !object(attendee) ||
            staffMarked(attendee.metadata) ||
            typeof attendee.email !== "string" ||
            attendee.email.length > 254 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(attendee.email.trim())
        )
      )
        return void skipped();
      if (!uid(payload.uid)) return void skipped();
      const start = date(payload.startTime);
      const end =
        payload.endTime === undefined ? undefined : date(payload.endTime);
      const occurredAt =
        body.createdAt === undefined ? undefined : date(body.createdAt);
      if (
        !start ||
        end === null ||
        (end && end <= start) ||
        occurredAt === null
      )
        return void skipped();
      // No recruitment lookup, writes, mail or workflow can precede this proof.
      let scope: DiscoveryCalendarScope;
      try {
        scope = await deps.getDiscoveryCalendarScope();
      } catch {
        deps.logError("[Cal.com Discovery] Calendar scope unavailable");
        return void skipped();
      }
      if (!scoped(payload, scope)) return void skipped();
      const previous = payload.rescheduleUid ?? payload.rescheduledFromUid;
      if (
        previous !== undefined &&
        (!uid(previous) ||
          (payload.rescheduleUid !== undefined &&
            payload.rescheduledFromUid !== undefined &&
            payload.rescheduleUid !== payload.rescheduledFromUid))
      )
        return void skipped();
      const emails = new Set(
        attendees.map(attendee => attendee.email.trim().toLowerCase())
      );
      // One bounded legacy lookup for the entire webhook, never one per attendee.
      const prospects = await deps.getAllRecruitmentProspects({
        limit: PROSPECT_LIMIT,
      });
      const matches = new Map<string, Prospect | null>();
      for (const prospect of prospects.slice(0, PROSPECT_LIMIT)) {
        const email = prospect.email.trim().toLowerCase();
        if (emails.has(email))
          matches.set(email, matches.has(email) ? null : prospect);
      }
      let changed = false;
      for (const prospect of Array.from(matches.values())) {
        if (
          !prospect ||
          prospect.archivedAt ||
          !BOOKABLE_STAGES.has(prospect.pipelineStage)
        )
          continue;
        const savedUid = prospect.calComEventId;
        const savedStart = storedTime(prospect.discoveryCallAt);
        const updatedAt = storedTime(prospect.updatedAt);
        // Where Cal supplies its event timestamp, reject delayed deliveries after
        // a newer persisted change. Never compare call dates to infer event order:
        // a genuine reschedule can move either forwards or backwards in time.
        if (
          occurredAt &&
          updatedAt !== null &&
          occurredAt.getTime() < updatedAt
        )
          continue;
        if (trigger === "BOOKING_CANCELLED") {
          if (
            prospect.pipelineStage !== "discovery_call_booked" ||
            savedUid !== payload.uid ||
            (savedStart !== null && savedStart !== start.getTime())
          )
            continue;
          await deps.moveRecruitmentProspectStage({
            prospectId: prospect.id,
            toStage: "rebook_required",
            changedByName: "Cal.com (auto)",
            note: "Prospect cancelled their discovery call via Cal.com — rebook required",
          });
          await workflow(prospect.id, "rebook_required");
          changed = true;
          continue;
        }
        if (
          prospect.pipelineStage === "discovery_call_booked" &&
          savedUid === payload.uid &&
          savedStart === start.getTime()
        )
          continue;
        if (
          trigger === "BOOKING_CREATED" &&
          savedUid &&
          (savedUid === payload.uid ||
            prospect.pipelineStage === "discovery_call_booked")
        )
          continue;
        if (trigger === "BOOKING_RESCHEDULED" && savedUid) {
          if (savedUid !== payload.uid && previous !== savedUid) continue;
          if (
            previous !== undefined &&
            previous !== savedUid &&
            savedUid !== payload.uid
          )
            continue;
          if (
            savedUid === payload.uid &&
            prospect.pipelineStage === "rebook_required"
          )
            continue;
        }
        if (prospect.pipelineStage !== "discovery_call_booked") {
          await deps.moveRecruitmentProspectStage({
            prospectId: prospect.id,
            toStage: "discovery_call_booked",
            changedByName: "Cal.com (auto)",
            note: `Discovery call booked via Cal.com (event: ${payload.uid})`,
          });
        }
        await deps.updateRecruitmentProspect(prospect.id, {
          calComEventId: payload.uid,
          discoveryCallAt: start,
        });
        try {
          await deps.sendSupportEmail(supportMessage(prospect, start));
        } catch {
          deps.logError("[Cal.com Discovery] Support notification failed");
        }
        await workflow(prospect.id, "discovery_call_booked");
        changed = true;
      }
      if (!changed) return void skipped();
      res.status(200).json({ ok: true });
    } catch {
      deps.logError("[Cal.com Discovery] Processing failed");
      res.status(500).json({ error: "Internal error" });
    }
  };
  // Serialize this handler's deliveries so simultaneous retries cannot both read
  // the same pre-update state. Cross-process atomic delivery requires DB support.
  let pending: Promise<unknown> = Promise.resolve();
  return async (req, res, next) => {
    const task = pending.then(() => handle(req, res, next));
    pending = task.catch(() => undefined);
    await task;
  };
}
