import { z } from "zod";

export const PAYMENT_FOLLOWUP_STATUSES = [
  "needs_contact",
  "awaiting_response",
  "payment_promised",
  "escalated",
  "closed",
] as const;
export const PAYMENT_FOLLOWUP_VIEWS = [
  "all",
  "mine",
  "today",
  "overdue",
  "never_contacted",
  "escalated",
  "closed",
] as const;
export const PAYMENT_FOLLOWUP_CHANNELS = [
  "phone",
  "email",
  "whatsapp",
  "other",
] as const;
export const PAYMENT_FOLLOWUP_KINDS = [
  "contact",
  "update",
  "close",
  "reopen",
] as const;
export type PaymentFollowupStatus = (typeof PAYMENT_FOLLOWUP_STATUSES)[number];
export type PaymentFollowupView = (typeof PAYMENT_FOLLOWUP_VIEWS)[number];
export type PaymentFollowupChannel = (typeof PAYMENT_FOLLOWUP_CHANNELS)[number];
export type PaymentFollowupKind = (typeof PAYMENT_FOLLOWUP_KINDS)[number];
export const PAYMENT_FOLLOWUP_STATUS_LABELS: Record<
  PaymentFollowupStatus,
  string
> = {
  needs_contact: "Needs contact",
  awaiting_response: "Awaiting response",
  payment_promised: "Payment promised",
  escalated: "Escalated",
  closed: "Closed",
};

export function isFollowupDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T12:00:00Z");
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}
export function londonDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (part: string) => parts.find(item => item.type === part)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
/** Monday–Friday working dates; this is not a bank-holiday calendar. */
export function addWorkingDays(value: string, count: number): string {
  if (
    !isFollowupDate(value) ||
    !Number.isInteger(count) ||
    count < 0 ||
    count > 365
  )
    throw new Error("Choose a valid working date.");
  const date = new Date(value + "T12:00:00Z");
  let remaining = count;
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) remaining--;
  }
  if (count === 0)
    while (date.getUTCDay() === 0 || date.getUTCDay() === 6)
      date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
export function suggestedFollowupDate(
  status: PaymentFollowupStatus,
  today: string = londonDate(),
  promisedDate?: string | null
): string {
  if (
    status === "payment_promised" &&
    promisedDate &&
    isFollowupDate(promisedDate)
  )
    return addWorkingDays(promisedDate, 0);
  return addWorkingDays(today, status === "awaiting_response" ? 2 : 1);
}
const positiveId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const followupDate = z.string().refine(isFollowupDate, "Choose a valid date.");
export const paymentFollowupQueueSchema = z.object({
  view: z.enum(PAYMENT_FOLLOWUP_VIEWS).default("all"),
  search: z.string().trim().max(200).default(""),
  ownerId: positiveId.optional(),
  page: positiveId.default(1),
  pageSize: z.number().int().min(1).max(100).default(25),
});
export const paymentFollowupSaveSchema = z
  .object({
    userId: positiveId,
    expectedVersion: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    requestId: z.string().uuid(),
    kind: z.enum(PAYMENT_FOLLOWUP_KINDS),
    status: z.enum(PAYMENT_FOLLOWUP_STATUSES),
    ownerId: positiveId.nullable(),
    nextAction: z.string().trim().max(500),
    nextFollowUpDate: followupDate.nullable(),
    promisedDate: followupDate.nullable(),
    note: z.string().trim().min(1, "Add a contact note or reason.").max(3000),
    channel: z.enum(PAYMENT_FOLLOWUP_CHANNELS).optional(),
    occurredAt: z.string().datetime({ offset: true }).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.status !== "closed" && !value.nextAction)
      ctx.addIssue({
        code: "custom",
        path: ["nextAction"],
        message: "Add the next action.",
      });
    if (value.status !== "closed" && !value.nextFollowUpDate)
      ctx.addIssue({
        code: "custom",
        path: ["nextFollowUpDate"],
        message: "Choose the next follow-up date.",
      });
    if (value.status === "payment_promised" && !value.promisedDate)
      ctx.addIssue({
        code: "custom",
        path: ["promisedDate"],
        message: "Choose the promised payment date.",
      });
    if (value.kind === "contact" && (!value.channel || !value.occurredAt))
      ctx.addIssue({
        code: "custom",
        path: ["channel"],
        message: "Choose a contact method and time.",
      });
    if ((value.kind === "close") !== (value.status === "closed"))
      ctx.addIssue({
        code: "custom",
        path: ["status"],
        message: "Use Close follow-up to close a case.",
      });
  });
export type PaymentFollowupSaveInput = z.infer<
  typeof paymentFollowupSaveSchema
>;
export type PaymentFollowupQueueInput = z.infer<
  typeof paymentFollowupQueueSchema
>;
export type PaymentFollowupOwner = {
  id: number;
  name: string;
  email: string | null;
};
/** Saved chase metadata for an existing payment-issues row, never a financial list. */
export type PaymentFollowupSummary = {
  userId: number;
  hasFollowup: boolean;
  version: number;
  ownerId: number | null;
  ownerName: string | null;
  status: PaymentFollowupStatus | null;
  nextAction: string | null;
  nextFollowUpDate: string | null;
  promisedDate: string | null;
  contactCount: number;
  lastContactAt: Date | string | null;
  lastSummary: string | null;
  isOverdue: boolean;
  isDueToday: boolean;
  isEscalated: boolean;
};
export type PaymentFollowupItem = {
  userId: number;
  name: string | null;
  email: string | null;
  uniqueAgentId: string | null;
  outstandingCount: number;
  outstandingPence: number | null;
  ddIssue: boolean;
  onboardingDd: boolean;
  reviewIssue: boolean;
  lastSyncedAt: Date | string | null;
  version: number;
  ownerId: number | null;
  ownerName: string | null;
  status: PaymentFollowupStatus;
  nextAction: string | null;
  nextFollowUpDate: string | null;
  promisedDate: string | null;
  noResponseCount: number;
  contactCount: number;
  lastContactAt: Date | string | null;
  lastSummary: string | null;
  closedAt: Date | string | null;
  isVirtual: boolean;
  needsReopen: boolean;
  isOverdue: boolean;
  isDueToday: boolean;
  isEscalated: boolean;
  canClose: boolean;
  crmHref: string;
};
export type PaymentFollowupHistoryEntry = {
  id: number;
  userId: number;
  requestId: string;
  version: number;
  actorId: number;
  actorName: string;
  kind: PaymentFollowupKind;
  channel: PaymentFollowupChannel | null;
  occurredAt: Date | string | null;
  note: string;
  status: PaymentFollowupStatus;
  ownerId: number | null;
  nextAction: string | null;
  nextFollowUpDate: string | null;
  promisedDate: string | null;
  createdAt: Date | string;
};
export type PaymentFollowupQueueResult = {
  items: PaymentFollowupItem[];
  total: number;
  page: number;
  totalPages: number;
  counts: Record<PaymentFollowupView, number>;
  readAt: Date;
};
export type PaymentFollowupDetailResult = {
  item: PaymentFollowupItem;
  history: PaymentFollowupHistoryEntry[];
  historyTruncated: boolean;
  owners: PaymentFollowupOwner[];
  defaultOwnerId: number | null;
  today: string;
};
