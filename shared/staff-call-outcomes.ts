import { z } from "zod";
import { staffCallReportRange } from "./staff-call-reporting";

export const staffCallOutcomeLabels = {
  completed: "Completed",
  follow_up_required: "Follow-up required",
  no_contact: "No contact",
  not_held: "Not held",
} as const;
export const staffCallAttendanceLabels = {
  awaiting: "Not recorded",
  attended: "Attended",
  no_show: "No-show",
  excused: "Excused",
  notheld: "Not held",
} as const;
export const staffCallOutcomesInput = z.object({
  rangeStart: z.string(),
  rangeEnd: z.string(),
  basis: z.enum(["scheduled", "booked"]).default("scheduled"),
  hostUserId: z.number().int().positive().safe().optional(),
  agentId: z.number().int().positive().safe().optional(),
  reasonKey: z.string().max(64).optional(),
  format: z.enum(["one_to_one", "group"]).optional(),
  outcome: z.enum(["completed", "follow_up_required", "no_contact", "not_held"]).optional(),
  attendance: z.enum(["awaiting", "attended", "no_show", "excused", "notheld"]).optional(),
  search: z.string().trim().max(100).optional(),
  focus: z.enum(["all", "follow_up", "missing", "no_show"]).default("all"),
  page: z.number().int().min(0).max(10000).default(0),
  limit: z.number().int().min(1).max(50).default(25),
}).strict().superRefine((input, ctx) => {
  try { staffCallReportRange(input); }
  catch { ctx.addIssue({ code: "custom", message: "Choose valid London dates spanning 1–366 days.", path: ["rangeStart"] }); }
});
export type StaffCallOutcomesInput = z.infer<typeof staffCallOutcomesInput>;
export interface StaffCallOutcomeAction {
  planId: number;
  title: string;
  instructions: string;
  planStatus: "draft" | "scheduled" | "published" | "archived";
  assignmentStatus: "assigned" | "submitted" | "review" | "completed" | "needs_revision" | null;
  dueAt: Date | null;
  overdue: boolean;
}
export interface StaffCallOutcomeRow {
  callId: number;
  participantId: number;
  agentId: number;
  agentName: string;
  hostUserId: number;
  hostName: string;
  reasonKey: string;
  reasonExplanation: string | null;
  format: "one_to_one" | "group";
  startAt: Date;
  endAt: Date;
  callStatus: "pending" | "booked" | "needs_recovery" | "cancelled";
  participantStatus: "active" | "cancelled";
  attendance: keyof typeof staffCallAttendanceLabels;
  outcome: keyof typeof staffCallOutcomeLabels | null;
  notesPreview: string | null;
  summaryPreview: string | null;
  sharedAt: Date | null;
  missingReport: boolean;
  actions: StaffCallOutcomeAction[];
}
export interface StaffCallOutcomesResult {
  actorId: number;
  selection: StaffCallOutcomesInput;
  asOf: Date;
  timezone: "Europe/London";
  staffChoices: { id: number; name: string }[];
  counts: {
    participants: number;
    attended: number;
    completed: number;
    followUpRequired: number;
    missingReports: number;
    noShows: number;
  };
  total: number;
  items: StaffCallOutcomeRow[];
  nextPage: number | null;
}

export const staffCallOutcomeDetailInput = z.object({
  callId: z.number().int().positive().safe(),
  participantId: z.number().int().positive().safe(),
  agentId: z.number().int().positive().safe(),
}).strict();
export interface StaffCallOutcomeDetail {
  actorId: number;
  asOf: Date;
  call: {
    id: number; hostUserId: number; hostName: string; reasonKey: string;
    reasonExplanation: string | null; startAt: Date; endAt: Date;
    status: StaffCallOutcomeRow["callStatus"];
  };
  participant: {
    id: number; agentId: number; name: string;
    attendance: StaffCallOutcomeRow["attendance"];
    outcome: StaffCallOutcomeRow["outcome"];
    privateNotes: string | null; sharedSummary: string | null;
    sharedAt: Date | null; status: StaffCallOutcomeRow["participantStatus"];
  };
  history: { id: number; callId: number; participantId: number | null; action: string; createdAt: Date }[];
  historyTruncated: boolean;
}

export function staffCallActionLabel(action: StaffCallOutcomeAction): string {
  if (action.planStatus === "draft") return "Draft · not assigned";
  if (action.planStatus === "scheduled") return "Scheduled plan";
  if (action.planStatus === "archived") return "Archived plan";
  if (!action.assignmentStatus) return "Published · no assignment recorded";
  return ({
    assigned: "Assigned", submitted: "Submitted", review: "In review",
    completed: "Completed", needs_revision: "Needs revision",
  } as const)[action.assignmentStatus];
}
