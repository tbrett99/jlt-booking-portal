import { testSigningInput } from "./terms-test-signing";
import {
  businessIdentitySchema,
  businessIdentityEqual,
} from "../shared/agreement-business-identity";
import { readMembershipFeeSchedule } from "./membership-fee-registry";
import { termsFeesRouter } from "./terms-fees-router";
import { supplierIncentivesRouter } from "./supplier-incentives-router";
import { parse as parseSupportCookies } from "cookie";
import { assertMfaMutationOrigin } from "./mfa-login";
import {
  clearImpersonationCookies,
  finishSupportFromCookie,
  newSupportClaim,
  supportImpersonationService,
  supportNoStore,
} from "./support-impersonation-service";
import { sharedReimbursementAttachmentUrl } from "./booking-document-download-routes";
import { commissionPrecheckProcedures } from "./commission-precheck-router";
import { ptsReferenceImportProcedures } from "./pts-reference-import-router";
import {
  normaliseBookingReference,
  staffBookingReferenceError,
} from "./booking-reference-guard";
import {
  bookingOrbitReference,
  orbitReferenceEmailParagraph,
  normaliseBookingReferenceTemplate,
} from "../shared/booking-email-reference";
import { getOwnAgentIdentity, getOwnAgentOwnerIds } from "./own-agent-identity";
import { ownBookingsNewestFirst, readOwnAgentRows } from "./own-agent-data";
import { writableAgentUser } from "./agent-merge-user-write";
import { businessStaffRouter } from "./business-staff-management-router";
import { businessStaffBookingsRouter } from "./business-staff-bookings";
import { publicAuthIdentity } from "./public-auth-identity";
import {
  isReadOnlyPortalAccount,
  READ_ONLY_MESSAGE,
} from "./read-only-account";
import {
  assertSharedBookingAttachmentReferences,
  bookingDocumentDownloadUrl,
  canonicalBookingDocumentProvider,
  isEncryptedBookingDocument,
  isSharedMessageReceipt,
  sharedBookingNoteAttachments,
  SHARED_BOOKING_DOCUMENT_PREFIX,
  SHARED_BOOKING_MESSAGE_PREFIX,
} from "./booking-document-download-routes";
import { mfaRouter } from "./mfa-router";
import { passkeyRouter } from "./passkey-router";
import { mfaSupportRouter } from "./mfa-support-router";
import { beginPortalLogin } from "./mfa-login";
import { readMfaState } from "./mfa-service";
import { createPortalHandoffToken } from "./mfa-handoff";
import { portalSessionRouter } from "./portal-session-router";
import { revokeCurrentPortalSession } from "./portal-session-service";
import { getBusinessStaffAuthority } from "./business-staff-access";
import {
  getBookingActorScope as formalRequestScope,
  assertBookingActorAccess as assertFormalBookingAccess,
  withBookingActorWrite as withFormalBookingWrite,
} from "./business-staff-booking-scope";
import {
  assertBookingActorAccess,
  getBookingActorScope,
  withBookingActorWrite,
  withoutStaffClaimFields,
} from "./business-staff-booking-scope";
import { TRPCError } from "@trpc/server";
import { COOKIE_NAME } from "@shared/const";
import {
  assertNewAdminTaskAssignee,
  getEquivalentAdminTaskOwnerIds,
  listActiveAdminTaskOwners,
} from "./admin-task-identity";
import {
  nextRecurringTaskDate,
  TASK_RECURRENCE_RULES,
} from "@shared/task-recurrence";
import {
  canLinkGoCardlessMandate,
  parseGoCardlessMandateStatus,
} from "@shared/gocardless-mandate-status";
import { pushClaimStatusToOrbit } from "./orbit-sync";
import { canReconcileHistoricalCommissionClaim } from "./historical-commission-utils";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { assertAgentNotMerged } from "./agent-merge-identity";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { z } from "zod";
import { sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { sdk } from "./_core/sdk";
import {
  getAllUsers,
  getUserByEmail,
  getUserForLoginByEmail,
  getUserById,
  createAgentUser,
  updateUserRole,
  toggleUserActive,
  deleteUser,
  updateUserPassword,
  createBooking,
  getBookingById,
  getBookingWithAgent,
  getPtsMissingPaymentDate,
  getCommissionClaimableMissingPaymentDate,
  getBookingsByAgent,
  getAllBookings,
  updateBookingStage,
  updateBookingAdminFields,
  uploadReimbursementDoc,
  getPipelineHistory,
  createNote,
  getNotesByBooking,
  createAmendment,
  getAmendmentsByBooking,
  getAllAmendments,
  actionAmendment,
  updateAmendmentPipeline,
  createCancellation,
  getAllCancellations,
  getCancellationsByBooking,
  createRefund,
  getRefundsByBooking,
  deleteRefundById,
  getAllRefunds,
  updateRefundPipeline,
  getCommissionDueBookings,
  getAgentReadyUnclaimedBookings,
  createCommissionClaim,
  getCommissionClaimsByAgent,
  getAllCommissionClaims,
  markCommissionPaid,
  recordHistoricalCommissionPaid,
  getCommissionClaimByBooking,
  getOrbitFinancialSyncStatus,
  deleteCommissionClaim,
  updateCommissionVat,
  getNotificationTemplates,
  getNotificationTemplate,
  upsertNotificationTemplate,
  createInAppNotification,
  getInAppNotifications,
  markNotificationsRead,
  getUnreadNotificationCount,
  upsertUser,
  bulkCreateAgentUsers,
  markCredentialsSent,
  createPasswordResetToken,
  getPasswordResetToken,
  markPasswordResetTokenUsed,
  updateUserProfile,
  areNotificationsPaused,
  setSystemSetting,
  markNotesReadByAdmin,
  markLatestAgentNoteUnreadByAdmin,
  getBookingsWithUnreadAgentNotes,
  getReimbursementDocs,
  addReimbursementDoc,
  getLastAdminNoteAuthor,
  getAllMessageThreads,
  getTotalUnreadMessageCount,
  markAllAgentNotesAsRead,
  getUnreadBookingIds,
  getUnreadAgentNoteCountForBooking,
  getAdminNotifPrefs,
  upsertAdminNotifPref,
  isAdminEmailEnabledForTrigger,
  createAdminTask,
  getAllAdminTasks,
  getAdminTasksByBooking,
  getAdminTaskBySourceNoteAndAssignee,
  getAdminTaskById,
  updateAdminTask,
  deleteAdminTask,
  getAdminTaskComments,
  addAdminTaskComment,
  deleteBooking,
  mergeBookings,
  deleteReimbursementDoc,
  getCalendarEvents,
  getCalendarEventById,
  createCalendarEvent,
  updateCalendarEvent,
  getTasksDueForReminder,
  markCalendarReminderSent,
  deleteCalendarEvent,
  getAgentCalendarEvents,
  registerForEvent,
  unregisterFromEvent,
  getEventAttendees,
  getAgentEventsTodayForReminder,
  markAgentEventReminderSent,
  getUpcomingAgentEvents,
  createReimbursementItems,
  getReimbursementsByBooking,
  getReimbursementsAdmin,
  updateReimbursementStatus,
  setReimbursementAwaitingAgent,
  scheduleReimbursementsForBooking,
  getReimbursementDashboardStats,
  getReimbursementAuditLog,
  getImapConfig,
  upsertImapConfig,
  getCachedEmailCount,
  getLastImportTime,
  createInboxAuditLog,
  listInboxAuditLogs,
  linkEmailToBooking,
  unlinkEmailFromBooking,
  getLinkedEmailsForBooking,
  getCachedEmailByUid,
  activatePortalAccess,
} from "./db";
import { encryptOptional, decryptOptional } from "./encryption";
import {
  searchCachedEmails,
  importInbox,
  encryptPassword,
  decryptPassword,
} from "./imap";
import {
  sendNotificationEmail,
  sendCredentialsEmail,
  sendPasswordResetEmail,
  sendDirectEmail,
} from "./email";
import { isPreAuthorisedCommissionEligibleAfterDeparture } from "./commission-readiness-utils";
import { sendOutstandingTopUpReminders } from "./commission-topup-reminders";
import {
  isEligibleCommissionReminderAgent,
  sendAgentReadyCommissionReminders,
} from "./commission-agent-ready-reminders";
import { queueBookingForCommissionReview } from "./commission-review-queue";
import {
  COMMISSION_REVIEW_STAGE,
  outstandingCommissionReviewLabels,
} from "./commission-workflow-utils";
import { storagePut } from "./storage";
import { nanoid } from "nanoid";
import { ENV } from "./_core/env";
import {
  buildPtsBookingCsv,
  canExportPtsBooking,
  PTS_EXPORT_ELIGIBLE_STAGES,
  type PtsBookingExportSource,
} from "./pts-booking-export-utils";
import { crmRouter } from "./crm-router";
import { remittanceRouter } from "./remittance-router";
import { flightRequestsRouter } from "./flight-requests-router";
import { paymentsRouter } from "./payments-router";
import { joinRouter } from "./join-router";
import { recruitmentRouter } from "./recruitment-router";
import { recruitmentWorkflowRouter } from "./recruitment-workflow-router";
import { dashboardRouter } from "./dashboard-router";
import { suppliersRouter } from "./suppliers-router";
import { communityRouter } from "./community-router";
import { momentumRouter } from "./momentum-router";
import { superAdminRouter } from "./super-admin-router";
import { roadmapRouter } from "./roadmap-router";
import { fnfRouter } from "./fnf-router";
import { competitionsRouter } from "./competitions-router";
import { consumerSiteRouter } from "./consumer-site-router";
import { academyRouter } from "./academy-router";
import { agentDevelopmentRouter } from "./agent-development-router";
import { academyCampaignsRouter } from "./academy-campaigns-router";
import { libraryRouter } from "./library-router";
import { staffHandbookRouter } from "./staff-handbook-router";
import { staffCallsRouter } from "./staff-calls-router";
import { staffCalendarSettingsRouter } from "./staff-calendar-settings-router";
import { staffHolidaysRouter } from "./staff-holidays-router";
import {
  assertCalendarNonHoliday,
  calendarWriteId,
  requireLegacyHolidayCleanup,
} from "./calendar-leave-policy";
import { managementHqRouter } from "./management-hq-router";
import { agentSupportRouter } from "./agent-support-router";
import { membershipPaymentsRouter } from "./membership-payment-issues-router";
import { agentMergeRouter } from "./agent-merge-router";
import { staffAccessRouter } from "./staff-access-router";
import { myAgreementsRouter } from "./my-agreements-router";
import { termsReviewRouter } from "./terms-review-router";
import {
  createBillingRequest,
  createBillingRequestFlow,
  calcSubscriptionStartDate,
  createSubscription,
  getMandate as getGcMandate,
  getSubscription as getGcSubscription,
  listPaymentsForSubscription,
} from "./gocardless";
import {
  createGcMandate,
  createGcSubscription,
  getGcMandateByUserId,
  getGcSubscriptionByUserId,
  getAllGcMandates,
  getPaymentEventsByUserId,
  getRecentFailedPayments,
  createGcMandateReplacement,
  getGcMandateReplacementHistoryStateByUserId,
  getOpenGcMandateReplacementByUserId,
  updateGcMandate,
} from "./gocardless-db";

import { getCommissionWorkloadForecast } from "./commission-workload-forecast-service";
import { parseForecastCalendarDate } from "../shared/commission-workload-forecast";

// ─── Role middleware ──────────────────────────────────────────────────────────

const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin" && ctx.user.role !== "super_admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Admin access required",
    });
  }
  return next({ ctx });
});

const superAdminProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== "super_admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Super admin access required",
    });
  }
  return next({ ctx });
});

function buildMentionTaskTitle(content: string, mentionedNames: string[]) {
  let withoutMentions = content;
  for (const name of mentionedNames.filter(Boolean)) {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    withoutMentions = withoutMentions.replace(
      new RegExp(`@${escapedName}(?=\\s|$)`, "gi"),
      ""
    );
  }
  const firstMeaningfulLine = withoutMentions
    .split(/\r?\n/)
    .map(line =>
      line
        .replace(/@[A-Za-z][A-Za-z0-9_-]*/g, "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .find(Boolean);
  const title = firstMeaningfulLine || "Action requested from booking note";
  return title.length > 180 ? `${title.slice(0, 177)}...` : title;
}

const COMMISSION_PROCESSING_STAGES = new Set([
  "Commission Claimable",
  "Commission Claimed",
  "Commission Due for Payment",
  "Commission Paid",
]);

/** A departure is complete only after its recorded calendar date has passed. */
function hasBookingDeparturePassed(
  departureDate: Date | string | null | undefined
): boolean {
  if (!departureDate) return false;
  const departure = new Date(departureDate);
  if (Number.isNaN(departure.getTime())) return false;
  departure.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return departure < today;
}

/**
 * An active In Contract hold is a payment-control flag, so the safeguard lives
 * server-side rather than relying on a disabled button in a specific page. The
 * hold releases for a booking once its recorded departure date has passed.
 */
async function assertAgentCanProgressCommission(
  agentId: number,
  departureDate: Date | string | null | undefined
) {
  const { getDb } = await import("./db");
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Unable to verify the agent’s In Contract status.",
    });
  const { agentCrmProfiles } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const profile = await db
    .select({ inContract: agentCrmProfiles.inContract })
    .from(agentCrmProfiles)
    .where(eq(agentCrmProfiles.userId, agentId))
    .limit(1);
  if (profile[0]?.inContract && !hasBookingDeparturePassed(departureDate)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This agent is marked In Contract and this booking has not yet departed. Commission cannot be progressed until the booking's departure date has passed.",
    });
  }
}

async function getOutstandingCommissionReviewActions(bookingId: number) {
  const { getDb } = await import("./db");
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Unable to check outstanding booking actions.",
    });
  const { amendments, refunds, reimbursementItems } = await import(
    "../drizzle/schema"
  );
  const { and, eq, inArray, ne } = await import("drizzle-orm");

  const [refund, amendment, reimbursement] = await Promise.all([
    db
      .select({ id: refunds.id })
      .from(refunds)
      .where(
        and(eq(refunds.bookingId, bookingId), ne(refunds.status, "completed"))
      )
      .limit(1),
    db
      .select({ id: amendments.id })
      .from(amendments)
      .where(
        and(
          eq(amendments.bookingId, bookingId),
          ne(amendments.status, "actioned"),
          ne(amendments.status, "rejected")
        )
      )
      .limit(1),
    db
      .select({ id: reimbursementItems.id })
      .from(reimbursementItems)
      .where(
        and(
          eq(reimbursementItems.bookingId, bookingId),
          inArray(reimbursementItems.status, ["pending", "awaiting_agent"])
        )
      )
      .limit(1),
  ]);

  return outstandingCommissionReviewLabels({
    hasOutstandingRefund: refund.length > 0,
    hasOutstandingAmendment: amendment.length > 0,
    hasOutstandingReimbursement: reimbursement.length > 0,
  });
}

async function requireOutstandingActionsConfirmation(
  bookingId: number,
  confirmed: boolean | undefined
) {
  const outstandingActions =
    await getOutstandingCommissionReviewActions(bookingId);
  if (outstandingActions.length > 0 && !confirmed) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `This booking has outstanding ${outstandingActions.join(", ")} action${outstandingActions.length === 1 ? "" : "s"}. Review the file and confirm that you wish to proceed before making commission claimable.`,
    });
  }
  return outstandingActions;
}

// ─── Default notification templates seed ─────────────────────────────────────

const DEFAULT_TEMPLATES = [
  {
    triggerKey: "not_on_topdog",
    label: "Incomplete Booking",
    subject: "Action Required: Add Booking to Topdog",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Your booking for <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) has not yet been added to Topdog. Please add it within 24 hours.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "query",
    label: "Query",
    subject: "Query on Your Booking",
    bodyHtml: `<p>Hi {{agentName}},</p><p>We have a query regarding your booking for <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}). Please check the notes on your booking in the portal.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "reimb_docs_missing",
    label: "Reimbursement Docs Missing",
    subject: "Action Required: Upload Reimbursement Documents",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Reimbursement documents for booking <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) have not been uploaded. Please do this as soon as possible via the portal.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "added_to_pts",
    label: "Added to PTS",
    subject: "Booking Added to PTS — Orbit reference: {{orbitRef}}",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Great news — your booking for <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) has been added to PTS.</p><p><strong>Your Orbit reference is: {{orbitRef}}</strong></p><p>Please use the correct reference for each payment method:</p><ul><li><strong>Bank transfer payments:</strong> If your client is paying by bank transfer, they should use <strong>{{orbitRef}}</strong> as the payment reference so the funds are matched correctly.</li><li><strong>PPS payment links:</strong> If you are generating a payment link via PPS, please enter <strong>{{ptsRef}}</strong> in the <em>Order Description</em> field when creating the link.</li></ul><p>If you have any questions, please don't hesitate to get in touch.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "commission_claimable",
    label: "Commission Claimable",
    subject: "Your Commission is Ready to Claim",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Your commission for booking <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) is now ready to claim. Please log in to the portal to submit your claim.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "commission_claimed",
    label: "Commission Claimed",
    subject: "Commission Marked as Claimed",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Your commission for booking <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) has been marked as claimed.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "commission_due_for_payment",
    label: "Commission Due for Payment",
    subject: "Your Commission Is Due for Payment",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Your commission for booking <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) has been processed and is due in the next payment run.</p><p>Please note, claims processed after Wednesday may fall into the following week's payment run.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "cancelled",
    label: "Booking Cancelled",
    subject: "Booking Cancelled",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Your booking for <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) has been cancelled.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "amendment_actioned",
    label: "Amendment Actioned",
    subject: "Your Amendment Has Been Processed",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Your amendment request for booking <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) has been processed.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "supplier_payment_due",
    label: "Final Supplier Payment Due (Admin)",
    subject: "Final Supplier Payment Due – Review Commission",
    bodyHtml: `<p>Hi Admin,</p><p>The final supplier payment date has been reached for booking <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}). Please review the file and move to Commission Claimable when ready.</p>`,
    recipientType: "admin" as const,
  },
  {
    triggerKey: "late_reimb_doc",
    label: "Late Reimbursement Document Upload (Admin)",
    subject: "Reimbursement Document Uploaded Late",
    bodyHtml: `<p>Hi Admin,</p><p>Agent <strong>{{agentName}}</strong> has uploaded a reimbursement document for booking <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) after the initial submission.</p>`,
    recipientType: "admin" as const,
  },
  {
    triggerKey: "creating_own_pts_file",
    label: "Creating Own PTS File",
    subject: "Action Required: Add PTS Reference & Payment Date",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Your booking for <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) has been moved to <strong>Creating own PTS file</strong>.</p><p>Please log in to the portal and update the following details on your booking as soon as possible:</p><ul><li><strong>PTS Reference</strong></li><li><strong>Final Supplier Payment Date</strong></li></ul><p>Once these are added, the JLT team will move your booking to Added to PTS and it will continue through the normal process.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "reimbursement_scheduled",
    label: "Reimbursement Scheduled",
    subject: "Your Reimbursement Has Been Scheduled",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Your reimbursement for <strong>{{supplierName}}</strong> (amount: {{amount}}) on booking <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) has been scheduled for payment.</p><p>You will be notified once it has been processed.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "commission_paid",
    label: "Commission Paid",
    subject: "Your Commission Has Been Paid",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Great news — your commission for booking <strong>{{clientName}}</strong> (Booking ID: {{bookingId}}) has been marked as paid.</p><p>Please log in to the portal to view your commission history.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "gc_receipt",
    label: "Membership Payment Receipt (GoCardless)",
    subject: "Membership Payment Receipt \u2014 {{amount}}",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Your JLT Group membership payment of <strong>{{amount}}</strong> has been successfully collected.</p><p><strong>Membership:</strong> {{membershipTier}}<br/><strong>Date:</strong> {{date}}<br/><strong>Reference:</strong> {{paymentId}}</p><p>For queries contact <a href="mailto:memberships@thejltgroup.co.uk">memberships@thejltgroup.co.uk</a>.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "gc_payment_failed",
    label: "Membership Payment Failed (GoCardless)",
    subject: "Action Required: Membership Payment Failed",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Your JLT Group membership Direct Debit payment was <strong>unsuccessful</strong>.</p><p>This is failure <strong>{{failureCount}} of 3</strong>. If 3 consecutive payments fail, your portal access will be temporarily suspended.</p><p>Please contact us to resolve this: <a href="mailto:memberships@thejltgroup.co.uk">memberships@thejltgroup.co.uk</a>.</p><p>The JLT Group Team</p>`,
    recipientType: "agent" as const,
  },
  {
    triggerKey: "portal_access_approved",
    label: "Portal Access Approved",
    subject: "Your JLT Group Portal Access is Now Live! 🌟",
    bodyHtml: `<p>Hi {{agentName}},</p><p>Great news — your JLT Group Booking Portal access has been approved and is now live! 🎉</p><p>You now have full access to all the features of the portal, including:</p><ul><li><strong>Booking management</strong> — create, track and manage your client bookings</li><li><strong>Commission claims</strong> — submit and track your commission</li><li><strong>Reimbursements</strong> — submit expense claims and track payouts</li><li><strong>Community Hub</strong> — stay up to date with announcements and connect with the team</li><li><strong>Supplier Database</strong> — browse our full directory of travel suppliers, complete with contact details and trade portal links</li></ul><p>💡 <strong>Supplier Trade Portals &amp; Passwords</strong><br/>You'll find the Supplier Database in the left-hand sidebar of the portal. Please note that passwords for some suppliers' trade portals will not be visible until you have been signed off from your training. Once your training is complete, these will unlock automatically.</p><p><a href="https://portal.thejltgroup.co.uk" style="display:inline-block;background:#70FFE8;color:#0d1a26;font-weight:700;padding:12px 28px;border-radius:8px;text-decoration:none;">Go to My Portal</a></p><p>If you have any questions or need help getting started, don't hesitate to reach out via the WhatsApp group or reply to this email.</p><p>Welcome aboard — we're excited to have you with us!</p><p>The JLT Team</p>`,
    recipientType: "agent" as const,
  },
];

// ─── Recruitment pipeline helper ─────────────────────────────────────────────
/** Account creation alone never creates a Won enquiry or an automatic duplicate. */
async function ensureProspectWon(
  _email: string,
  _name: string,
  userId: number
): Promise<void> {
  try {
    const { syncRecruitmentCompletedSignup } = await import(
      "./recruitment-signup-conversion"
    );
    await syncRecruitmentCompletedSignup(userId);
  } catch {
    console.error(
      "[Recruitment] Account created; completed signup conversion held for staff review."
    );
  }
}

// ─── App Router ───────────────────────────────────────────────────────────────

export const appRouter = router({
  system: systemRouter,
  agentDevelopment: agentDevelopmentRouter,
  academyCampaigns: academyCampaignsRouter,
  library: libraryRouter,
  mfa: mfaRouter,
  passkeys: passkeyRouter,
  mfaSupport: mfaSupportRouter,
  portalSession: portalSessionRouter,
  managementHq: managementHqRouter,
  staffHandbook: staffHandbookRouter,
  staffCalls: staffCallsRouter,
  staffCalendarSettings: staffCalendarSettingsRouter,
  staffHolidays: staffHolidaysRouter,
  agentSupport: agentSupportRouter,
  membershipPayments: membershipPaymentsRouter,
  agentMerge: agentMergeRouter,
  staffAccess: staffAccessRouter,
  businessStaff: businessStaffRouter,
  businessBookings: businessStaffBookingsRouter,
  myAgreements: myAgreementsRouter,
  termsReview: termsReviewRouter,

  // ── Auth ──────────────────────────────────────────────────────────────────
  auth: router({
    me: publicProcedure.query(async ({ ctx }) => {
      const session = await sdk.verifySession(
        parseSupportCookies(ctx.req.headers.cookie ?? "")[COOKIE_NAME],
        { allowExpiredForLifecycle: true }
      );
      if (session?.supportImpersonation) supportNoStore(ctx.res);
      if (!ctx.user) return null;
      const authority = await getBusinessStaffAuthority(ctx.user);
      const identity = publicAuthIdentity(ctx.user, authority.managed);
      if (session?.supportImpersonation) {
        supportNoStore(ctx.res);
        try {
          const fresh = await sdk.authenticateRequest(ctx.req);
          if (fresh.id !== ctx.user.id) return null;
          return {
            ...identity,
            supportImpersonation: await supportImpersonationService.validate(
              fresh.id,
              session
            ),
          };
        } catch {
          return null;
        }
      }
      return identity;
    }),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      supportNoStore(ctx.res);
      assertMfaMutationOrigin(ctx.req);
      try {
        await revokeCurrentPortalSession(ctx.req);
      } finally {
        clearImpersonationCookies(ctx.req, ctx.res);
      }
      return { success: true } as const;
    }),
    // Self-registration for new agents (post-GoCardless onboarding flow)
    selfRegister: publicProcedure
      .input(
        z.object({
          name: z.string().min(1).max(255),
          email: z.string().email(),
          password: z.string().min(8, "Password must be at least 8 characters"),
        })
      )
      .mutation(async ({ input, ctx }) => {
        if (isReadOnlyPortalAccount(input))
          throw new TRPCError({
            code: "FORBIDDEN",
            message: READ_ONLY_MESSAGE,
          });
        // Check if email already exists
        const existing = await getUserByEmail(input.email);
        if (existing) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "An account with this email already exists. Please sign in instead.",
          });
        }
        const hashed = await bcrypt.hash(input.password, 12);
        const newUser = await createAgentUser({
          name: input.name,
          email: input.email,
          hashedPassword: hashed,
        });
        // Ensure recruitment pipeline is updated to 'won'
        await ensureProspectWon(input.email, input.name, newUser.id);
        // Immediately log them in
        const login = await beginPortalLogin(newUser, ctx.req, ctx.res);
        if (login.mfaRequired)
          return { success: false as const, mfaRequired: true as const };
        return { success: true };
      }),

    // Password login for agents (created by admin, no OAuth)
    loginWithPassword: publicProcedure
      .input(z.object({ email: z.string().email(), password: z.string() }))
      .mutation(async ({ input, ctx }) => {
        const user = await getUserForLoginByEmail(input.email);
        const blockedStatuses = ["cancelled", "paused", "suspended"];
        if (
          !user ||
          !user.tempPassword ||
          !user.isActive ||
          blockedStatuses.includes((user as any).portalStatus)
        ) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "Invalid credentials",
          });
        }
        const valid = await bcrypt.compare(input.password, user.tempPassword);
        if (!valid) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "Invalid email or password",
          });
        }
        const authority = await getBusinessStaffAuthority(user);
        // Issue JWT session cookie using the SDK so the token format matches verifySession
        const login = await beginPortalLogin(user, ctx.req, ctx.res);
        if (login.mfaRequired)
          return { success: false as const, mfaRequired: true as const };
        return {
          success: true as const,
          mustChangePassword: user.mustChangePassword,
          user: publicAuthIdentity(user, authority.managed),
        };
      }),
    changePassword: protectedProcedure
      .input(z.object({ newPassword: z.string().min(8) }))
      .mutation(async ({ input, ctx }) => {
        const hashed = await bcrypt.hash(input.newPassword, 12);
        await updateUserPassword(ctx.user.id, hashed);
        return { success: true };
      }),
    seedTemplates: adminProcedure.mutation(async () => {
      for (const t of DEFAULT_TEMPLATES) {
        await upsertNotificationTemplate({ ...t, updatedById: 1 });
      }
      return { success: true };
    }),
    // Forgot password — sends a reset link to the agent's email
    forgotPassword: publicProcedure
      .input(z.object({ email: z.string().email(), origin: z.string().url() }))
      .mutation(async ({ input }) => {
        // Always return success to avoid user enumeration
        const user = await getUserForLoginByEmail(input.email);
        if (isReadOnlyPortalAccount(user)) return { success: true };
        if (!user || !user.isActive || user.loginMethod !== "password") {
          return { success: true };
        }
        const token = nanoid(48);
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
        await createPasswordResetToken(user.id, token, expiresAt);
        const resetUrl = `${input.origin}/reset-password?token=${token}`;
        await sendPasswordResetEmail({
          toEmail: user.email!,
          toName: user.name ?? user.email!,
          resetUrl,
          userId: user.id,
        });
        return { success: true };
      }),
    // Reset password — validates token and sets new password
    resetPassword: publicProcedure
      .input(z.object({ token: z.string(), newPassword: z.string().min(8) }))
      .mutation(async ({ input }) => {
        const record = await getPasswordResetToken(input.token);
        if (!record)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Invalid or expired reset link",
          });
        if (record.usedAt)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This reset link has already been used",
          });
        if (new Date() > record.expiresAt)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This reset link has expired",
          });
        const resetUser = await getUserById(record.userId);
        if (isReadOnlyPortalAccount(resetUser))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Invalid or expired reset link",
          });
        const hashed = await bcrypt.hash(input.newPassword, 12);
        await updateUserPassword(record.userId, hashed);
        await markPasswordResetTokenUsed(record.id);
        return { success: true };
      }),
    // Update own profile (name, email, phone)
    updateProfile: protectedProcedure
      .input(
        z.object({
          name: z.string().min(1).optional(),
          email: z.string().email().optional(),
          phone: z.string().optional(),
          crmEmail: z.string().email().nullable().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        await updateUserProfile(ctx.user.id, input);
        return { success: true };
      }),
  }),

  // ── Users ─────────────────────────────────────────────────────────────────
  users: router({
    list: adminProcedure
      .input(
        z
          .object({
            search: z.string().optional(),
            role: z.enum(["super_admin", "admin", "agent"]).optional(),
            page: z.number().min(1).default(1),
            pageSize: z.number().min(1).max(200).default(50),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const all = await getAllUsers();
        let filtered = all;
        if (input?.role) filtered = filtered.filter(u => u.role === input.role);
        if (input?.search) {
          const q = input.search.toLowerCase();
          filtered = filtered.filter(
            u =>
              (u.name ?? "").toLowerCase().includes(q) ||
              (u.email ?? "").toLowerCase().includes(q)
          );
        }
        const page = input?.page ?? 1;
        const pageSize = input?.pageSize ?? 50;
        const total = filtered.length;
        const items = filtered.slice((page - 1) * pageSize, page * pageSize);
        return {
          items: items.map(u => ({ ...u, tempPassword: undefined })),
          total,
          page,
          pageSize,
          totalPages: Math.ceil(total / pageSize),
        };
      }),
    // Lightweight list of all bookable users for dropdowns/matching (agents + admins + super_admins)
    listAgents: adminProcedure.query(async () => {
      const all = await getAllUsers();
      const { getRetainedBusinessStaffIds } = await import(
        "./business-staff-identity-protection"
      );
      const staffIds = await getRetainedBusinessStaffIds();
      // Include all roles that can register bookings: agent, admin, super_admin
      return all
        .filter(
          u =>
            !staffIds.has(u.id) &&
            (u.role === "agent" ||
              u.role === "admin" ||
              u.role === "super_admin")
        )
        .map(u => ({
          id: u.id,
          name: u.name ?? "",
          email: u.email ?? "",
          role: u.role,
          phone: (u as any).phone ?? "",
          credentialsSentAt: (u as any).credentialsSentAt ?? null,
        }));
    }),
    listAdmins: protectedProcedure.query(() => listActiveAdminTaskOwners()),
    create: adminProcedure
      .input(
        z.object({
          name: z.string().min(1),
          email: z.string().email(),
        })
      )
      .mutation(async ({ input }) => {
        // Generate a random temp password
        const tempPassword = nanoid(12);
        const hashed = await bcrypt.hash(tempPassword, 12);
        const user = await createAgentUser({
          name: input.name,
          email: input.email,
          hashedPassword: hashed,
        });
        // Ensure recruitment pipeline is updated to 'won'
        if (user?.id) await ensureProspectWon(input.email, input.name, user.id);
        // Send credentials email
        await sendCredentialsEmail({
          toEmail: input.email,
          toName: input.name,
          tempPassword,
          userId: user?.id,
        });
        return { success: true, userId: user?.id };
      }),
    updateRole: superAdminProcedure
      .input(
        z.object({
          userId: z.number(),
          role: z.enum(["super_admin", "admin", "agent"]),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const target = await getUserById(input.userId);
        if (!target)
          throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
        if (target.id === ctx.user.id) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "A Super Admin cannot change their own role",
          });
        }
        if (target.role === "super_admin" && input.role !== "super_admin") {
          const superAdminCount = (await getAllUsers()).filter(
            user => user.role === "super_admin"
          ).length;
          if (superAdminCount <= 1) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "At least one Super Admin must remain",
            });
          }
        }
        await updateUserRole(input.userId, input.role);
        return { success: true };
      }),
    toggleActive: adminProcedure
      .input(z.object({ userId: z.number(), isActive: z.boolean() }))
      .mutation(async ({ input }) => {
        await toggleUserActive(input.userId, input.isActive);
        return { success: true };
      }),
    toggleCrmAccess: adminProcedure
      .input(z.object({ userId: z.number(), crmAccess: z.boolean() }))
      .mutation(async ({ input }) => {
        await assertAgentNotMerged(input.userId);
        const db = await import("./db").then(m => m.getDb());
        if (!db)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "DB unavailable",
          });
        const { users: usersTable } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        await db
          .update(usersTable)
          .set({ crmAccess: input.crmAccess } as any)
          .where(writableAgentUser(input.userId));
        return { success: true };
      }),
    setPortalStatus: adminProcedure
      .input(
        z.object({
          userId: z.number(),
          status: z.enum(["onboarding", "active", "cancelled"]),
        })
      )
      .mutation(async ({ input }) => {
        await assertAgentNotMerged(input.userId);
        const db = await import("./db").then(m => m.getDb());
        if (!db)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "DB unavailable",
          });
        const { users: usersTable } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        await db
          .update(usersTable)
          .set({ portalStatus: input.status } as any)
          .where(writableAgentUser(input.userId));
        return { success: true };
      }),

    delete: superAdminProcedure
      .input(z.object({ userId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        // Prevent deleting yourself
        if (input.userId === ctx.user.id) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "You cannot delete your own account",
          });
        }
        await assertAgentNotMerged(input.userId);
        // Look up the target user before deleting to log and guard
        const db = await import("./db").then(m => m.getDb());
        if (!db)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "DB unavailable",
          });
        const { users: usersTable, userDeletions } = await import(
          "../drizzle/schema"
        );
        const { eq } = await import("drizzle-orm");
        const [target] = await db
          .select()
          .from(usersTable)
          .where(eq(usersTable.id, input.userId))
          .limit(1);
        if (!target)
          throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
        // Only super admins can delete admin or super_admin accounts
        if (
          (target.role === "admin" || target.role === "super_admin") &&
          ctx.user.role !== "super_admin"
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only super admins can delete admin accounts",
          });
        }
        // Log the deletion before deleting
        await db.insert(userDeletions).values({
          deletedUserId: target.id,
          deletedUserEmail: target.email ?? "",
          deletedUserName: target.name ?? undefined,
          deletedUserRole: target.role,
          deletedByUserId: ctx.user.id,
          deletedByEmail: ctx.user.email ?? undefined,
          deletedByName: ctx.user.name ?? undefined,
          deletedFrom: "users.delete",
        } as any);
        await deleteUser(input.userId);
        return { success: true };
      }),

    // Bulk create agent accounts silently (no credentials email)
    bulkCreate: adminProcedure
      .input(
        z.array(
          z.object({
            name: z.string().min(1),
            email: z.string().email(),
            phone: z.string().optional(),
          })
        )
      )
      .mutation(async ({ input }) => {
        const agentsWithPasswords = await Promise.all(
          input.map(async agent => {
            const tempPassword = nanoid(12);
            const hashed = await bcrypt.hash(tempPassword, 12);
            return {
              name: agent.name,
              email: agent.email,
              phone: agent.phone,
              hashedPassword: hashed,
              tempPassword,
            };
          })
        );
        const results = await bulkCreateAgentUsers(
          agentsWithPasswords.map(({ name, email, phone, hashedPassword }) => ({
            name,
            email,
            phone,
            hashedPassword,
          }))
        );
        return { results };
      }),

    // Send login credentials to a specific agent
    sendCredentials: adminProcedure
      .input(z.object({ userId: z.number() }))
      .mutation(async ({ input }) => {
        const user = await getUserById(input.userId);
        if (!user) throw new TRPCError({ code: "NOT_FOUND" });
        if (!user.email)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "User has no email",
          });
        // Generate a fresh temp password and re-hash
        const tempPassword = nanoid(12);
        const hashed = await bcrypt.hash(tempPassword, 12);
        // updateUserPassword sets mustChangePassword=false, so we set it back manually
        await updateUserPassword(user.id, hashed);
        await sendCredentialsEmail({
          toEmail: user.email,
          toName: user.name ?? user.email,
          tempPassword,
          userId: user.id,
        });
        await markCredentialsSent(user.id);
        return { success: true };
      }),

    // Bulk send credentials to all agents who haven't received them yet
    bulkSendCredentials: adminProcedure
      .input(z.object({ userIds: z.array(z.number()) }))
      .mutation(async ({ input }) => {
        const results: Array<{
          userId: number;
          success: boolean;
          error?: string;
        }> = [];
        // Batch size 50 — large enough to be fast, small enough not to overwhelm SMTP
        const BATCH_SIZE = 50;

        for (let i = 0; i < input.userIds.length; i += BATCH_SIZE) {
          const batch = input.userIds.slice(i, i + BATCH_SIZE);
          const batchResults = await Promise.all(
            batch.map(async userId => {
              try {
                const user = await getUserById(userId);
                if (!user || !user.email) {
                  return { userId, success: false, error: "no_email" };
                }
                // Skip users who already received credentials in a previous send
                if ((user as any).credentialsSentAt) {
                  return { userId, success: true };
                }
                const tempPassword = nanoid(12);
                // bcrypt cost 8: ~60ms per hash (vs 400ms at cost 12) — still secure for temp passwords
                const hashed = await bcrypt.hash(tempPassword, 8);
                await updateUserPassword(user.id, hashed);
                await sendCredentialsEmail({
                  toEmail: user.email,
                  toName: user.name ?? user.email,
                  tempPassword,
                  userId: user.id,
                });
                await markCredentialsSent(user.id);
                return { userId, success: true };
              } catch (err: any) {
                return {
                  userId,
                  success: false,
                  error: err?.message ?? "unknown",
                };
              }
            })
          );
          results.push(...batchResults);
        }
        return { results };
      }),

    // Impersonate an agent — super admin only
    impersonate: superAdminProcedure
      .input(z.object({ userId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        supportNoStore(ctx.res);
        assertMfaMutationOrigin(ctx.req);
        const originalToken = parseSupportCookies(ctx.req.headers.cookie ?? "")[
          COOKIE_NAME
        ];
        const original = await sdk.verifySession(originalToken);
        if (
          !original ||
          original.impersonatedBy !== undefined ||
          original.supportImpersonation !== undefined
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Sign in as yourself before starting support.",
          });
        const actor = await sdk.authenticateRequest(ctx.req);
        if (
          actor.id !== ctx.user.id ||
          actor.role !== "super_admin" ||
          !actor.isActive ||
          actor.mustChangePassword ||
          isReadOnlyPortalAccount(actor)
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Administrator session unavailable.",
          });
        const target = await getUserById(input.userId);
        if (!target)
          throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
        if (target.id === actor.id || target.role === "super_admin")
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Cannot impersonate this administrator",
          });
        const targetMfa = await readMfaState(target.id);
        const adminMfa = await readMfaState(actor.id);
        if (
          targetMfa.recoveryRequired ||
          (target.role !== "agent" && targetMfa.enabled)
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Authenticator-protected accounts cannot be impersonated.",
          });
        const support =
          target.role === "agent" ? newSupportClaim(original) : undefined;
        const impersonationToken = await sdk.createSessionToken(target.openId, {
          name: target.name ?? "",
          expiresInMs: 4 * 60 * 60_000,
          mfaVersion: targetMfa.version,
          mfaVerified: false,
          impersonatedBy: actor.id,
          impersonatorMfaVersion: adminMfa.version,
          ...(support
            ? { supportImpersonation: support, supportParentSession: original }
            : {}),
        });
        const child = await sdk.verifySession(impersonationToken);
        if (!child?.exp)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Support issuance unavailable.",
          });
        const maxAge = Math.max(0, child.exp * 1000 - Date.now());
        const cookieOpts = getSessionCookieOptions(ctx.req);
        ctx.res.cookie(COOKIE_NAME, impersonationToken, {
          ...cookieOpts,
          maxAge,
        });
        ctx.res.cookie("app_session_admin_backup", originalToken, {
          ...cookieOpts,
          maxAge,
        });
        ctx.res.cookie("is_impersonating", "1", {
          ...cookieOpts,
          httpOnly: false,
          maxAge,
        });
        return { success: true, targetName: target.name ?? target.email };
      }),

    // Activate portal access for an agent (admin only)
    activatePortalAccess: adminProcedure
      .input(z.object({ userId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        await activatePortalAccess(input.userId);
        // Auto-assign 2 F&F vouchers if the agent doesn't already have an allocation
        try {
          const { getDb } = await import("./db");
          const db = await getDb();
          if (db) {
            const { fnfVoucherAllocations } = await import("../drizzle/schema");
            const { eq } = await import("drizzle-orm");
            const existing = await db
              .select({ id: fnfVoucherAllocations.id })
              .from(fnfVoucherAllocations)
              .where(eq(fnfVoucherAllocations.agentId, input.userId))
              .limit(1);
            if (existing.length === 0) {
              // Renewal date = 1 year from today
              const renewsAt = new Date();
              renewsAt.setFullYear(renewsAt.getFullYear() + 1);
              await db.insert(fnfVoucherAllocations).values({
                agentId: input.userId,
                totalGranted: 2,
                renewsAt,
                createdById: ctx.user.id,
                note: "Auto-assigned on portal activation",
              });
            }
          }
        } catch (fnfErr: any) {
          console.error(
            "[activatePortalAccess] F&F voucher auto-assign failed:",
            fnfErr?.message
          );
        }
        // Send portal access welcome email via editable notification template
        try {
          const agent = await getUserById(input.userId);
          if (agent?.email) {
            void sendNotificationEmail({
              triggerKey: "portal_access_approved",
              toEmail: agent.email,
              toName: agent.name ?? "Agent",
              variables: {},
            });
          }
        } catch (emailErr) {
          // Non-blocking: log but don't fail the activation
          console.error(
            "[activatePortalAccess] Failed to send welcome email:",
            emailErr
          );
        }
        return { success: true };
      }),

    stopImpersonating: publicProcedure.mutation(async ({ ctx }) => {
      supportNoStore(ctx.res);
      assertMfaMutationOrigin(ctx.req);
      let restoredToken: string | null = null;
      let expiresAt: number | undefined;
      try {
        const result = await finishSupportFromCookie(ctx.req, "exited");
        if (result.support) {
          if (result.restore) {
            restoredToken = result.token;
            expiresAt = result.expiresAt;
          }
        } else {
          const cookies = parseSupportCookies(ctx.req.headers.cookie ?? "");
          const current = await sdk.verifySession(cookies[COOKIE_NAME], {
            allowExpiredForLifecycle: true,
          });
          const backup = await sdk.verifySession(
            cookies.app_session_admin_backup
          );
          if (
            current?.impersonatedBy &&
            !current.supportImpersonation &&
            backup &&
            !backup.impersonatedBy &&
            !backup.supportImpersonation &&
            backup.exp &&
            backup.mfaVersion === current.impersonatorMfaVersion
          ) {
            const restored = await sdk.authenticateRequest({
              ...ctx.req,
              headers: {
                ...ctx.req.headers,
                cookie: `${COOKIE_NAME}=${cookies.app_session_admin_backup}`,
              },
            } as any);
            if (
              restored.id === current.impersonatedBy &&
              restored.role === "super_admin" &&
              !restored.mustChangePassword &&
              !isReadOnlyPortalAccount(restored)
            ) {
              restoredToken = cookies.app_session_admin_backup;
              expiresAt = backup.exp;
              const { portalSessionService } = await import(
                "./portal-session-service"
              );
              await portalSessionService.revoke(current);
            }
          }
        }
      } catch {
        // Clear all credentials first. Invalid/mismatched/dead parents require own sign-in.
        restoredToken = null;
      }
      clearImpersonationCookies(ctx.req, ctx.res);
      if (!restoredToken || !expiresAt || expiresAt * 1000 <= Date.now())
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Administrator session unavailable. Sign in again.",
        });
      ctx.res.cookie(COOKIE_NAME, restoredToken, {
        ...getSessionCookieOptions(ctx.req),
        maxAge: expiresAt * 1000 - Date.now(),
      });
      return { success: true };
    }),
  }),

  // ── Bookings ──────────────────────────────────────────────────────────────
  bookings: router({
    myBookings: protectedProcedure.query(async ({ ctx }) => {
      const scope = await getBookingActorScope(ctx);
      const rows = scope.managed
        ? await getBookingsByAgent(scope.ownerUserId, undefined, scope.managed)
        : ownBookingsNewestFirst(
            await readOwnAgentRows(ctx.user, ownerId =>
              getBookingsByAgent(ownerId)
            )
          );
      return scope.managed ? rows.map(withoutStaffClaimFields) : rows;
    }),
    reassignmentAgents: adminProcedure
      .input(z.object({ query: z.string().trim().min(2).max(100) }).strict())
      .query(async ({ input, ctx }) => {
        const { searchBookingReassignmentAgents } = await import(
          "./booking-reassignment"
        );
        return searchBookingReassignmentAgents(input, ctx.user);
      }),
    reassignmentHistory: adminProcedure
      .input(
        z
          .object({
            bookingId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
          })
          .strict()
      )
      .query(async ({ input, ctx }) => {
        const { getBookingReassignmentHistory } = await import(
          "./booking-reassignment"
        );
        return getBookingReassignmentHistory(input.bookingId, ctx.user);
      }),
    reassignAgent: adminProcedure
      .input(
        z
          .object({
            bookingId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
            newAgentId: z
              .number()
              .int()
              .positive()
              .max(Number.MAX_SAFE_INTEGER),
            expectedAgentId: z
              .number()
              .int()
              .positive()
              .max(Number.MAX_SAFE_INTEGER),
            reason: z.string().trim().min(3).max(500),
          })
          .strict()
      )
      .mutation(async ({ input, ctx }) => {
        const { reassignBookingAgent } = await import("./booking-reassignment");
        return reassignBookingAgent(input, ctx.user);
      }),
    all: adminProcedure
      .input(
        z
          .object({
            agentId: z.number().optional(),
            fromDate: z.date().optional(),
            toDate: z.date().optional(),
            stages: z.array(z.string()).optional(),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const rows = await getAllBookings(input);
        const allUsers = await getAllUsers();
        const userMap = new Map(allUsers.map(u => [u.id, u]));
        return (rows as any[]).map(b => ({
          ...b,
          agentName: userMap.get(b.agentId)?.name ?? null,
        }));
      }),
    ptsMissingPaymentDate: adminProcedure.query(async () => {
      return getPtsMissingPaymentDate();
    }),
    commissionClaimableMissingPaymentDate: adminProcedure.query(async () => {
      return getCommissionClaimableMissingPaymentDate();
    }),
    quickSearch: protectedProcedure
      .input(z.object({ query: z.string().min(1).max(100) }))
      .query(async ({ input, ctx }) => {
        const scope = await getBookingActorScope(ctx);
        const all =
          ctx.user.role === "agent"
            ? await getBookingsByAgent(
                scope.ownerUserId,
                undefined,
                scope.managed
              )
            : await getAllBookings();
        const q = input.query.toLowerCase();
        const results = (all as any[]).filter(
          b =>
            (b.clientName ?? "").toLowerCase().includes(q) ||
            (b.ptsRef ?? "").toLowerCase().includes(q) ||
            (b.topdogRef ?? "").toLowerCase().includes(q) ||
            String(b.id).includes(q)
        );
        return scope.managed
          ? results.slice(0, 10).map(withoutStaffClaimFields)
          : results.slice(0, 10);
      }),
    byId: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input, ctx }) => {
        const booking = await getBookingWithAgent(input.id);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const scope = await assertBookingActorAccess(ctx, booking);
        return scope.managed ? withoutStaffClaimFields(booking) : booking;
      }),
    orbitFinancialSyncStatus: adminProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        return getOrbitFinancialSyncStatus(input.bookingId);
      }),
    create: protectedProcedure
      .input(
        z.object({
          clientName: z.string().min(1),
          departureDate: z.date(),
          bookedDate: z.date().optional(),
          topdogRef: z.string().optional(),
          reimbursementsRequired: z.boolean(),
          reimbursementDocUrl: z.string().optional(),
          expectedCommission: z.number().min(0).optional(),
          grossCost: z.number().min(0.01, "Gross cost is required"),
          destination: z.string().optional(),
          passengers: z
            .number()
            .int()
            .min(1, "At least 1 passenger is required"),
          numberOfNights: z
            .number()
            .int()
            .min(0, "Number of nights is required"),
          isPersonalBooking: z.boolean().optional(),
          isHistoricBooking: z.boolean().optional(),
          reimbursementItems: z
            .array(
              z.object({
                supplierName: z.string().min(1),
                amount: z.number().positive(),
                jltCompanyCard: z.boolean().optional().default(false),
              })
            )
            .optional(),
          useFnfVoucher: z.boolean().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const actorScope = await getBookingActorScope(ctx, "operate");
        if (actorScope.managed && input.isPersonalBooking)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Business staff cannot register a personal booking.",
          });
        if (actorScope.managed && input.useFnfVoucher)
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Register the business booking first before applying an authorised voucher.",
          });
        const booking = await withBookingActorWrite(
          ctx,
          null,
          async (writer, scope) => {
            // The business owner, not the submitting employee, is the durable owner.
            const recentBookings = await getBookingsByAgent(
              scope.ownerUserId,
              writer,
              scope.managed
            );
            const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
            const inputDeparture = input.departureDate
              .toISOString()
              .slice(0, 10);
            const duplicate = recentBookings.find(b => {
              const bDeparture = b.departureDate
                ? new Date(b.departureDate).toISOString().slice(0, 10)
                : null;
              const bCreated = b.createdAt
                ? new Date(b.createdAt as any)
                : null;
              return (
                b.clientName?.trim().toLowerCase() ===
                  input.clientName.trim().toLowerCase() &&
                bDeparture === inputDeparture &&
                bCreated !== null &&
                bCreated > tenMinutesAgo
              );
            });
            if (duplicate) {
              const minsAgo = Math.round(
                (Date.now() - new Date(duplicate.createdAt as any).getTime()) /
                  60000
              );
              throw new TRPCError({
                code: "CONFLICT",
                message: `A booking for "${input.clientName}" with that departure date was already submitted ${minsAgo} minute(s) ago (Booking #${duplicate.id}). If this is a different booking, please wait a few minutes before resubmitting.`,
              });
            }
            const created = await createBooking(
              { ...input, agentId: scope.ownerUserId },
              writer
            );
            if (scope.managed && !created?.id)
              throw new TRPCError({
                code: "INTERNAL_SERVER_ERROR",
                message: "The booking could not be verified.",
              });
            if (created?.id && input.reimbursementItems?.length) {
              await createReimbursementItems(
                input.reimbursementItems.map(item => ({
                  bookingId: created.id,
                  agentId: scope.ownerUserId,
                  supplierName: item.supplierName,
                  amount: item.amount,
                  isLate: false,
                  jltCompanyCard: item.jltCompanyCard ?? false,
                })),
                writer,
                ctx.user
              );
            }
            if (input.isHistoricBooking && created?.id) {
              await updateBookingStage(
                created.id,
                "Added to PTS",
                ctx.user.id,
                writer
              );
              await createNote(
                {
                  bookingId: created.id,
                  authorId: ctx.user.id,
                  content: `[System] Historic booking — automatically moved to "Added to PTS" by ${ctx.user.name ?? "Agent"}.`,
                  isInternal: false,
                },
                writer
              );
            }
            if (created?.id)
              await createNote(
                {
                  bookingId: created.id,
                  authorId: ctx.user.id,
                  content: `[System] Booking created by ${ctx.user.name ?? "Agent"}${scope.managed ? " on behalf of the business owner" : ""}.`,
                  isInternal: false,
                },
                writer
              );
            return created;
          },
          "operate",
          { operation: "booking_created" }
        );
        // Notifications happen only after a successfully committed registration.
        const allUsers = await getAllUsers();
        const admins = allUsers.filter(
          u => u.role === "admin" || u.role === "super_admin"
        );
        for (const admin of admins)
          await createInAppNotification({
            userId: admin.id,
            bookingId: booking?.id,
            message: `New booking registered by ${ctx.user.name}: ${input.clientName}`,
            linkUrl: `/bookings/${booking?.id}`,
          });
        if (input.useFnfVoucher && booking?.id && !input.isPersonalBooking) {
          try {
            const { applyFnfVoucherToBooking } = await import("./fnf-router");
            await applyFnfVoucherToBooking(
              booking.id,
              ctx.user.id,
              ctx.user.name ?? "Agent",
              booking.agentId
            );
          } catch (fnfErr: any) {
            console.error(
              "[create booking] F&F voucher apply failed:",
              fnfErr?.message
            );
          }
        }
        return actorScope.managed && booking
          ? withoutStaffClaimFields(booking)
          : booking;
      }),
    uploadReimbDoc: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          fileBase64: z.string(),
          fileName: z.string(),
          mimeType: z.string(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { isAllowedMimeType, ALLOWED_TYPES_LABEL } = await import(
          "../shared/uploadValidation"
        );
        if (!isAllowedMimeType(input.mimeType, input.fileName)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Only ${ALLOWED_TYPES_LABEL} files are allowed.`,
          });
        }
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const scope = await assertBookingActorAccess(ctx, booking, "operate");
        let url: string;
        if (scope.managed) {
          const { uploadPrivateStaffBookingDocument } = await import(
            "./booking-document-download-routes"
          );
          const result = await uploadPrivateStaffBookingDocument(
            ctx,
            input,
            async (writer, doc) => {
              await addReimbursementDoc(
                {
                  bookingId: input.bookingId,
                  uploadedById: ctx.user.id,
                  fileUrl: doc.url,
                  fileName: input.fileName,
                  mimeType: input.mimeType,
                },
                writer
              );
              await uploadReimbursementDoc(
                input.bookingId,
                doc.url,
                false,
                writer
              );
              await createNote(
                {
                  bookingId: input.bookingId,
                  authorId: ctx.user.id,
                  content: `[System] Reimbursement document uploaded by ${ctx.user.name ?? "Agent"}: ${input.fileName}.`,
                  isInternal: false,
                },
                writer
              );
              return doc;
            }
          );
          url = result.url;
        } else {
          // Upload to S3 and store in reimbursement_docs table (multi-doc support)
          const buffer = Buffer.from(input.fileBase64, "base64");
          const key = `reimb-docs/${input.bookingId}-${nanoid(8)}-${input.fileName}`;
          try {
            ({ url } = await storagePut(key, buffer, input.mimeType));
          } catch (storageErr: any) {
            console.error(
              "[uploadReimbDoc] storagePut failed:",
              storageErr?.message
            );
            throw new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message:
                storageErr?.message ??
                "Failed to upload document — please try again or contact support",
            });
          }
          await addReimbursementDoc({
            bookingId: input.bookingId,
            uploadedById: ctx.user.id,
            fileUrl: url,
            fileName: input.fileName,
            mimeType: input.mimeType,
          });
          // Also update the legacy reimbursementDocUrl field for backwards compatibility
          await uploadReimbursementDoc(input.bookingId, url, false);

          // Create a system audit note for the doc upload (no amendment record — docs are tracked in reimbursement_docs table)
          await createNote({
            bookingId: input.bookingId,
            authorId: ctx.user.id,
            content: `[System] Reimbursement document uploaded by ${ctx.user.name ?? "Agent"}: ${input.fileName}.`,
            isInternal: false,
          });
        }

        // Notify all admins in-app about the doc upload
        const allUsers = await getAllUsers();
        const admins = allUsers.filter(
          u => u.role === "admin" || u.role === "super_admin"
        );
        for (const admin of admins) {
          await createInAppNotification({
            userId: admin.id,
            bookingId: input.bookingId,
            message: `📎 Reimbursement docs uploaded for booking #${input.bookingId} (${booking.clientName}) by ${ctx.user.name ?? "Agent"} — please set up reimbursement ASAP`,
            linkUrl: `/bookings/${input.bookingId}`,
          });
        }
        await sendDirectEmail({
          toEmail: "support@thejltgroup.co.uk",
          toName: "JLT Support",
          subject: `Reimbursement docs uploaded — ${booking.clientName} (Booking #${input.bookingId})`,
          html: `<p>Hi team,</p>
<p><strong>${ctx.user.name ?? "An agent"}</strong> has uploaded reimbursement documents for booking <strong>#${input.bookingId} — ${booking.clientName}</strong>.</p>
<p>Please set up the reimbursement as soon as possible.</p>
<p><a href="https://portal.thejltgroup.co.uk/bookings/${input.bookingId}" style="background:#70FFE8;color:#414141;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold;display:inline-block;margin-top:8px;">View Booking &rarr;</a></p>`,
        });
        return { success: true };
      }),
    listReimbDocs: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertBookingActorAccess(ctx, booking, "read");
        return getReimbursementDocs(input.bookingId);
      }),
    moveStage: adminProcedure
      .input(
        z.object({
          bookingId: z.number(),
          toStage: z.string(),
          queryMessage: z.string().optional(),
          vatAmount: z.number().nullable().optional(),
          confirmOutstandingActions: z.boolean().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });

        if (input.toStage === COMMISSION_REVIEW_STAGE) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Commission Ready for Review is set automatically when the final supplier payment date is due.",
          });
        }
        if (
          [
            "Commission Claimed",
            "Commission Due for Payment",
            "Commission Paid",
          ].includes(input.toStage)
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Use the dedicated Commission Management payment actions for this financial stage so the booking and commission claim stay aligned.",
          });
        }

        // Guardrail: final supplier payment date required for "Added to PTS" and all later stages
        const STAGES_REQUIRING_PAYMENT_DATE = [
          "Added to PTS",
          "Commission Claimable",
          "Commission Claimed",
          "Commission Due for Payment",
          "Commission Paid",
          "Holding Accounts",
        ];
        if (
          STAGES_REQUIRING_PAYMENT_DATE.includes(input.toStage) &&
          !booking.finalSupplierPaymentDate
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              'A Final Supplier Payment Date must be set on this booking before it can be moved to "' +
              input.toStage +
              '". Please open the booking, add the date, then try again.',
          });
        }

        if (COMMISSION_PROCESSING_STAGES.has(input.toStage)) {
          await assertAgentCanProgressCommission(
            booking.agentId,
            booking.departureDate
          );
        }

        if (input.toStage === "Commission Claimable") {
          await requireOutstandingActionsConfirmation(
            input.bookingId,
            input.confirmOutstandingActions
          );
        }

        if (
          ["Commission Claimable", "Commission Claimed"].includes(
            input.toStage
          ) &&
          (booking as any).commissionPreAuthorised &&
          !isPreAuthorisedCommissionEligibleAfterDeparture(
            (booking as any).departureDate,
            new Date()
          )
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "This booking is pre-authorised for commission. It can only enter the commission workflow seven full days after the departure date.",
          });
        }

        // Persist VAT before changing the pipeline stage. Previously the stage was
        // updated first, so a VAT write failure could leave the booking/claim in a
        // later stage without its entered VAT amount. Re-read and verify the value
        // so the admin receives an error instead of a silent data loss.
        if (
          input.toStage === "Commission Claimable" &&
          input.vatAmount !== undefined
        ) {
          await updateBookingAdminFields(input.bookingId, {
            commissionVat: input.vatAmount,
          });
          const vatVerifiedBooking = await getBookingById(input.bookingId);
          const savedVat = (vatVerifiedBooking as any)?.commissionVat;
          const vatSavedCorrectly =
            input.vatAmount === null
              ? savedVat === null
              : Number(savedVat) === Number(input.vatAmount);
          if (!vatSavedCorrectly) {
            throw new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message:
                "The VAT figure could not be saved. The booking has not been moved — please try again or contact support.",
            });
          }
          await createNote({
            bookingId: input.bookingId,
            authorId: ctx.user.id,
            content:
              input.vatAmount === null
                ? `[System] No VAT recorded when commission was marked claimable by ${ctx.user.name ?? "Admin"}.`
                : `[System] VAT of £${Number(input.vatAmount).toFixed(2)} recorded when commission was marked claimable by ${ctx.user.name ?? "Admin"}.`,
            isInternal: true,
          });
        }

        // Pre-auth auto-claim: if moving to Commission Claimable and the agent has pre-authorised,
        // skip agent action, create the processed claim, then move it into the payment-run queue.
        // Guards:
        //  1. finalSupplierPaymentDate must be set AND on/before today
        //  2. Departure must be at least seven complete days ago
        //  3. No commission claim already exists for this booking
        //  4. Booking is not already in Commission Claimed
        const paymentDatePassed = (() => {
          const d = (booking as any).finalSupplierPaymentDate;
          if (!d) return false;
          const payDate = new Date(d);
          payDate.setHours(0, 0, 0, 0);
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          return payDate <= today;
        })();
        const existingClaim = await getCommissionClaimByBooking(booking.id);
        const alreadyClaimed = booking.currentStage === "Commission Claimed";

        // Guard: prevent reverting to Commission Claimable if a paid or awaiting-payment claim already exists.
        // This stops admins from accidentally re-opening a booking whose commission has already been processed.
        if (
          input.toStage === "Commission Claimable" &&
          existingClaim &&
          (existingClaim.status === "paid" ||
            existingClaim.status === "awaiting_payment")
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This booking already has a commission claim that has been ${existingClaim.status === "paid" ? "paid" : "processed and is awaiting payment"}. It cannot be moved back to Commission Claimable. If you need to reverse this, please delete the commission claim first.`,
          });
        }
        if (
          input.toStage === "Commission Claimable" &&
          (booking as any).commissionPreAuthorised &&
          paymentDatePassed &&
          isPreAuthorisedCommissionEligibleAfterDeparture(
            (booking as any).departureDate,
            new Date()
          ) &&
          !existingClaim &&
          !alreadyClaimed
        ) {
          // Auto-create the commission claim as processed and due for the next payment run.
          const grossAmount = (booking as any).expectedCommission
            ? parseFloat((booking as any).expectedCommission)
            : undefined;
          const claimNow = new Date();
          const claim = await createCommissionClaim(
            booking.id,
            booking.agentId,
            "other",
            grossAmount,
            "awaiting_payment",
            { paidAt: claimNow, paidById: ctx.user.id }
          );
          if (
            claim &&
            input.vatAmount !== undefined &&
            input.vatAmount !== null
          ) {
            await updateCommissionVat(claim.id, input.vatAmount);
          }
          // The internal claim is processed, but the booking remains visible until payment is confirmed.
          const updated = await updateBookingStage(
            input.bookingId,
            "Commission Due for Payment",
            ctx.user.id
          );
          // Notify agent that commission has entered the payment run.
          const agent = await getUserById(booking.agentId);
          if (agent?.email) {
            await sendNotificationEmail({
              triggerKey: "commission_due_for_payment",
              toEmail: agent.email,
              toName: agent.name ?? "Agent",
              variables: {
                clientName: booking.clientName,
                ptsRef: (booking as any).ptsRef ?? "",
                bookingId: String(booking.id),
              },
              bookingId: booking.id,
            });
            await createInAppNotification({
              userId: booking.agentId,
              bookingId: booking.id,
              message: `Your commission for "${booking.clientName}" has been automatically processed via pre-authorisation and is due for payment in the next payment run.`,
              linkUrl: `/bookings/${booking.id}`,
            });
          }
          await createNote({
            bookingId: booking.id,
            authorId: ctx.user.id,
            content: `[System] Commission auto-processed via pre-authorisation by ${ctx.user.name ?? "Admin"}; booking moved to Commission Due for Payment.`,
            isInternal: true,
          });
          return updated;
        }

        const updated = await updateBookingStage(
          input.bookingId,
          input.toStage,
          ctx.user.id
        );

        // Trigger notifications based on stage
        const agent = await getUserById(booking.agentId);
        const stageToTrigger: Record<string, string> = {
          "Incomplete Booking": "not_on_topdog",
          Query: "query",
          "Reimb Docs Missing": "reimb_docs_missing",
          "Creating own PTS file": "creating_own_pts_file",
          "Added to PTS": "added_to_pts",
          "Commission Claimable": "commission_claimable",
          "Commission Claimed": "commission_claimed",
          "Commission Due for Payment": "commission_due_for_payment",
          Cancelled: "cancelled",
        };
        const triggerKey = stageToTrigger[input.toStage];
        if (triggerKey && agent?.email) {
          await sendNotificationEmail({
            triggerKey,
            toEmail: agent.email,
            toName: agent.name ?? "Agent",
            variables: {
              clientName: booking.clientName,
              ptsRef: (booking as any).ptsRef ?? "",
            },
            bookingId: booking.id,
          });
          await createInAppNotification({
            userId: booking.agentId,
            bookingId: booking.id,
            message: `Your booking "${booking.clientName}" has moved to: ${input.toStage}`,
            linkUrl: `/bookings/${booking.id}`,
          });
        }
        // If moving to Query and a message was provided, post it as a shared note visible to the agent
        if (input.toStage === "Query" && input.queryMessage?.trim()) {
          await createNote({
            bookingId: booking.id,
            authorId: ctx.user.id,
            content: input.queryMessage.trim(),
            isInternal: false,
          });
        }

        // System audit note for stage change
        await createNote({
          bookingId: booking.id,
          authorId: ctx.user.id,
          content: `[System] Booking stage moved from "${booking.currentStage}" to "${input.toStage}" by ${ctx.user.name ?? "Admin"}.`,
          isInternal: true,
        });
        // Push updated commission status to Orbit whenever a booking enters or leaves the commission lifecycle.
        if (
          COMMISSION_PROCESSING_STAGES.has(input.toStage) ||
          COMMISSION_PROCESSING_STAGES.has(booking.currentStage)
        ) {
          void pushClaimStatusToOrbit(booking.id);
        }
        return updated;
      }),
    restoreCommissionReview: adminProcedure
      .input(z.object({ bookingId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        if (booking.currentStage !== "Commission Due for Payment") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Only a booking currently marked Commission Due for Payment can be returned to review.",
          });
        }

        const claim = await getCommissionClaimByBooking(input.bookingId);
        if (claim) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "This booking already has a commission claim. Use Commission Management to continue the existing financial workflow.",
          });
        }

        const updated = await updateBookingStage(
          input.bookingId,
          COMMISSION_REVIEW_STAGE,
          ctx.user.id
        );
        await createNote({
          bookingId: input.bookingId,
          authorId: ctx.user.id,
          content: `[System] Restored to Commission Ready for Review by ${ctx.user.name ?? "Admin"} because the booking was marked Commission Due for Payment without a commission claim record. No commission claim, payment or agent notification was created.`,
          isInternal: true,
        });
        void pushClaimStatusToOrbit(booking.id);
        return updated;
      }),
    togglePreAuth: protectedProcedure
      .input(z.object({ bookingId: z.number(), preAuthorised: z.boolean() }))
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        if (ctx.user.role === "agent" && booking.agentId !== ctx.user.id) {
          throw new TRPCError({ code: "FORBIDDEN" });
        }
        const db = await import("./db").then(m => m.getDb());
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { bookings: bookingsTable } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const { withCurrentBookingOwner } = await import(
          "./booking-owner-write-guard"
        );
        await withCurrentBookingOwner(
          db,
          booking.id,
          booking.agentId,
          async writer => {
            await writer
              .update(bookingsTable)
              .set({ commissionPreAuthorised: input.preAuthorised })
              .where(eq(bookingsTable.id, input.bookingId));
            await createNote(
              {
                bookingId: input.bookingId,
                authorId: ctx.user.id,
                content: `[System] Commission pre-authorisation ${input.preAuthorised ? "enabled" : "disabled"} by ${ctx.user.name ?? "Agent"}.`,
                isInternal: false,
              },
              writer
            );
          }
        );
        return { success: true };
      }),
    updateCommission: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          expectedCommission: z.number().min(0),
        })
      )
      .mutation(async ({ input, ctx }) => {
        return withBookingActorWrite(
          ctx,
          input.bookingId,
          async (writer, scope) => {
            const booking = await getBookingById(input.bookingId, writer);
            if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
            await assertBookingActorAccess(ctx, booking, "operate");
            await updateBookingAdminFields(
              input.bookingId,
              { expectedCommission: input.expectedCommission },
              writer
            );
            await createNote(
              {
                bookingId: input.bookingId,
                authorId: ctx.user.id,
                content: `[System] Expected commission set to £${input.expectedCommission.toFixed(2)} by ${ctx.user.name ?? "Agent"}.`,
                isInternal: false,
              },
              writer
            );
            return { success: true };
          },
          "operate",
          { operation: "booking_figures_updated" }
        );
      }),
    toggleSuppliersAndDocs: adminProcedure
      .input(z.object({ bookingId: z.number(), value: z.boolean() }))
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const db = await import("./db").then(m => m.getDb());
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { bookings: bookingsTable } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        await db
          .update(bookingsTable)
          .set({ suppliersAndDocsAddedToPts: input.value } as any)
          .where(eq(bookingsTable.id, input.bookingId));
        await createNote({
          bookingId: input.bookingId,
          authorId: ctx.user.id,
          content: `[System] "Suppliers & Docs Added to PTS" ${input.value ? "marked complete" : "unmarked"} by ${ctx.user.name ?? "Admin"}.`,
          isInternal: true,
        });
        return { success: true };
      }),
    updateAdminFields: adminProcedure
      .input(
        z.object({
          bookingId: z.number(),
          ptsRef: z.string().optional(),
          topdogRef: z.string().optional(),
          crmRef: z.string().optional(),
          destination: z.string().optional(),
          finalSupplierPaymentDate: z.date().nullable().optional(),
          expectedCommission: z.number().optional(),
          grossCost: z.number().optional(),
          passengers: z.number().int().min(1).optional(),
          numberOfNights: z.number().int().min(0).optional(),
          clientName: z.string().min(1).optional(),
          clientEmail: z.string().email().nullable().optional(),
          departureDate: z.date().optional(),
          bookedDate: z.date().nullable().optional(),
          isPersonalBooking: z.boolean().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { bookingId, ...data } = input;
        // If admin is setting grossCost for the first time, also set grossCostLockedAt
        if (input.grossCost !== undefined) {
          const existingBooking = await getBookingById(bookingId);
          if (existingBooking && existingBooking.grossCostLockedAt == null) {
            (data as any).grossCostLockedAt = new Date();
          }
        }
        let result;
        try {
          result = await updateBookingAdminFields(bookingId, data as any);
        } catch (error) {
          staffBookingReferenceError(error);
        }
        const booking = await getBookingById(bookingId);
        if (booking) {
          // Auto-move from "Creating own PTS file" to "Added to PTS" when ptsRef is set
          if (
            input.ptsRef &&
            booking.currentStage === "Creating own PTS file"
          ) {
            await updateBookingStage(bookingId, "Added to PTS", ctx.user.id);
          }
          const changes: string[] = [];
          if (input.ptsRef !== undefined)
            changes.push(`PTS Ref set to "${input.ptsRef}"`);
          if (input.topdogRef !== undefined)
            changes.push(`Topdog Ref set to "${input.topdogRef}"`);
          if (input.crmRef !== undefined)
            changes.push(`Orbit Ref set to "${input.crmRef}"`);
          if (input.finalSupplierPaymentDate !== undefined) {
            const dateStr = input.finalSupplierPaymentDate
              ? input.finalSupplierPaymentDate.toLocaleDateString("en-GB")
              : "cleared";
            changes.push(`Final Supplier Payment Date set to ${dateStr}`);
            if (input.finalSupplierPaymentDate) {
              await createInAppNotification({
                userId: ctx.user.id,
                bookingId,
                message: `Reminder: Final supplier payment date set to ${dateStr} for booking "${booking.clientName}"`,
              });
            }
          }
          if (input.destination !== undefined)
            changes.push(`Destination set to "${input.destination}"`);
          if (input.expectedCommission !== undefined)
            changes.push(
              `Expected Commission set to £${input.expectedCommission}`
            );
          if (input.grossCost !== undefined)
            changes.push(`Gross Cost set to £${input.grossCost}`);
          if (input.clientName !== undefined)
            changes.push(`Client Name updated to "${input.clientName}"`);
          if (input.departureDate !== undefined)
            changes.push(
              `Departure Date updated to ${input.departureDate.toLocaleDateString("en-GB")}`
            );
          if (input.bookedDate !== undefined)
            changes.push(
              `Booked Date updated to ${input.bookedDate ? input.bookedDate.toLocaleDateString("en-GB") : "cleared"}`
            );
          if (changes.length > 0) {
            await createNote({
              bookingId,
              authorId: ctx.user.id,
              content: `[System] Admin updated booking details: ${changes.join("; ")}.`,
              isInternal: true,
            });
          }
        }
        if (input.finalSupplierPaymentDate) {
          // A past or current payment date creates a staff review task only;
          // it never makes the booking claimable without a human review.
          result =
            (await queueBookingForCommissionReview(bookingId, ctx.user.id)) ??
            result;
        }
        return result;
      }),
    pipelineHistory: adminProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input }) => {
        return getPipelineHistory(input.bookingId);
      }),

    // Agent-only: update PTS ref and final supplier payment date
    // Only allowed when booking is in "Creating own PTS file" stage
    updatePtsDetails: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          ptsRef: z.string().min(1).optional(),
          finalSupplierPaymentDate: z.date().nullable().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const result = await withBookingActorWrite(
          ctx,
          input.bookingId,
          async (writer, scope) => {
            const booking = await getBookingById(input.bookingId, writer);
            if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
            // Agents can only update their own bookings
            await assertBookingActorAccess(ctx, booking, "operate");
            // Allowed in "Creating own PTS file" stage, OR when ptsRef has not been set yet (e.g. historic imports)
            const ptsRefMissing = !booking.ptsRef;
            if (
              booking.currentStage !== "Creating own PTS file" &&
              !ptsRefMissing
            ) {
              throw new TRPCError({
                code: "FORBIDDEN",
                message:
                  'PTS details can only be edited when the booking is in "Creating own PTS file" stage.',
              });
            }
            try {
              await updateBookingAdminFields(
                input.bookingId,
                {
                  ...(input.ptsRef !== undefined
                    ? { ptsRef: input.ptsRef }
                    : {}),
                  ...(input.finalSupplierPaymentDate !== undefined
                    ? {
                        finalSupplierPaymentDate:
                          input.finalSupplierPaymentDate,
                      }
                    : {}),
                },
                writer
              );
            } catch (error) {
              if (ctx.user.role !== "agent") staffBookingReferenceError(error);
              throw error;
            }
            // Auto-move from "Creating own PTS file" to "Added to PTS" when ptsRef is provided
            if (
              input.ptsRef &&
              booking.currentStage === "Creating own PTS file"
            ) {
              await updateBookingStage(
                input.bookingId,
                "Added to PTS",
                ctx.user.id,
                writer
              );
            }
            const changes: string[] = [];
            if (input.ptsRef) changes.push(`PTS Ref set to "${input.ptsRef}"`);
            if (input.finalSupplierPaymentDate)
              changes.push(
                `Final Supplier Payment Date set to ${input.finalSupplierPaymentDate.toLocaleDateString("en-GB")}`
              );
            if (changes.length > 0) {
              await createNote(
                {
                  bookingId: input.bookingId,
                  authorId: ctx.user.id,
                  content: `[System] Agent updated PTS details: ${changes.join("; ")}.`,
                  isInternal: false,
                },
                writer
              );
            }
            return { success: true };
          },
          "operate",
          { operation: "booking_pts_updated", referenceLock: true }
        );
        if (input.finalSupplierPaymentDate)
          await queueBookingForCommissionReview(input.bookingId, ctx.user.id);
        return result;
      }),

    // Agent: set Topdog ref (only allowed once — when topdogRef is currently blank)
    setTopdogRef: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          topdogRef: z.string().min(1, "TD reference cannot be empty").max(100),
        })
      )
      .mutation(async ({ input, ctx }) => {
        return withBookingActorWrite(
          ctx,
          input.bookingId,
          async (writer, scope) => {
            const booking = await getBookingById(input.bookingId, writer);
            if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
            // Agents can only update their own bookings
            await assertBookingActorAccess(ctx, booking, "operate");
            // Only allow setting if currently blank — once set, must go via admin amendment
            if ((booking as any).topdogRef) {
              throw new TRPCError({
                code: "FORBIDDEN",
                message:
                  "TD reference is already set. Please contact an admin to amend it.",
              });
            }
            await updateBookingAdminFields(
              input.bookingId,
              { topdogRef: input.topdogRef },
              writer
            );
            await createNote(
              {
                bookingId: input.bookingId,
                authorId: ctx.user.id,
                content: `[System] Agent set Topdog reference to "${input.topdogRef}".`,
                isInternal: false,
              },
              writer
            );
            return { success: true };
          },
          "operate",
          { operation: "booking_td_ref_updated" }
        );
      }),

    setCrmRef: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          crmRef: z.string().min(1, "Orbit reference cannot be empty").max(100),
        })
      )
      .mutation(async ({ input, ctx }) => {
        return withBookingActorWrite(
          ctx,
          input.bookingId,
          async (writer, scope) => {
            const booking = await getBookingById(input.bookingId, writer);
            if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
            // Agents can only update their own bookings
            await assertBookingActorAccess(ctx, booking, "operate");
            try {
              await updateBookingAdminFields(
                input.bookingId,
                { crmRef: input.crmRef },
                writer
              );
            } catch (error) {
              if (ctx.user.role !== "agent") staffBookingReferenceError(error);
              throw error;
            }
            await createNote(
              {
                bookingId: input.bookingId,
                authorId: ctx.user.id,
                content: `[System] ${ctx.user.role === "agent" ? "Agent" : "Admin"} set Orbit reference to "${input.crmRef}".`,
                isInternal: false,
              },
              writer
            );
            return { success: true };
          },
          "operate",
          { operation: "booking_orbit_ref_updated", referenceLock: true }
        );
      }),

    // Bulk import bookings from CSV (admin only)
    bulkImport: adminProcedure
      .input(
        z.array(
          z.object({
            agentId: z.number(),
            clientName: z.string().min(1),
            departureDate: z.date(),
            topdogRef: z.string().optional(),
            ptsRef: z.string().optional(),
            currentStage: z.string().optional(),
            reimbursementsRequired: z.boolean().default(false),
            expectedCommission: z.number().optional(),
            grossCost: z.number().optional(),
            finalSupplierPaymentDate: z.date().optional(),
          })
        )
      )
      .mutation(async ({ input, ctx }) => {
        const results: Array<{
          clientName: string;
          success: boolean;
          bookingId?: number;
          error?: string;
          skipped?: boolean;
        }> = [];
        // Load all existing bookings once for deduplication
        const existingBookings = await getAllBookings({});
        const existingTopdogRefs = new Set(
          existingBookings.map(b => b.topdogRef).filter(Boolean)
        );
        const existingPtsRefs = new Set(
          existingBookings
            .map(b => normaliseBookingReference(b.ptsRef))
            .filter(Boolean)
        );
        for (const row of input) {
          try {
            // Deduplication: skip if topdogRef or ptsRef already exists
            if (row.topdogRef && existingTopdogRefs.has(row.topdogRef)) {
              results.push({
                clientName: row.clientName,
                success: true,
                skipped: true,
                error: `duplicate_topdog_ref:${row.topdogRef}`,
              });
              continue;
            }
            if (
              row.ptsRef &&
              existingPtsRefs.has(normaliseBookingReference(row.ptsRef))
            ) {
              results.push({
                clientName: row.clientName,
                success: true,
                skipped: true,
                error: `duplicate_pts_ref:${row.ptsRef}`,
              });
              continue;
            }
            // Security: validate agentId is a real agent account
            const agentUser = await getUserById(row.agentId);
            if (!agentUser || agentUser.role !== "agent") {
              results.push({
                clientName: row.clientName,
                success: false,
                error: "invalid_agent_id",
              });
              continue;
            }
            const booking = await createBooking({
              agentId: row.agentId,
              clientName: row.clientName,
              departureDate: row.departureDate,
              topdogRef: row.topdogRef,
              ptsRef: row.ptsRef,
              reimbursementsRequired: row.reimbursementsRequired,
            });
            if (!booking?.id) throw new Error("Insert failed");
            // Track new refs for within-batch deduplication
            if (row.topdogRef) existingTopdogRefs.add(row.topdogRef);
            if (row.ptsRef)
              existingPtsRefs.add(normaliseBookingReference(row.ptsRef));
            // Apply extra fields (stage, ptsRef, commission, gross cost, payment date)
            const adminUpdates: Record<string, unknown> = {};
            // PTS reference is validated and inserted atomically by createBooking.
            if (row.expectedCommission !== undefined)
              adminUpdates.expectedCommission = row.expectedCommission;
            if (row.grossCost !== undefined)
              adminUpdates.grossCost = row.grossCost;
            if (row.finalSupplierPaymentDate)
              adminUpdates.finalSupplierPaymentDate =
                row.finalSupplierPaymentDate;
            if (Object.keys(adminUpdates).length > 0) {
              await updateBookingAdminFields(booking.id, adminUpdates as any);
            }
            // Set stage if not default
            const stage = row.currentStage ?? "New Booking";
            if (stage !== "New Booking") {
              await updateBookingStage(booking.id, stage, ctx.user.id);
            }
            // System note
            await createNote({
              bookingId: booking.id,
              authorId: ctx.user.id,
              content: `[System] Booking imported from CSV by ${ctx.user.name ?? "Admin"}.`,
              isInternal: true,
            });
            results.push({
              clientName: row.clientName,
              success: true,
              bookingId: booking.id,
            });
          } catch (err: any) {
            results.push({
              clientName: row.clientName,
              success: false,
              error: err?.message ?? "unknown",
            });
          }
        }
        return {
          results,
          total: input.length,
          succeeded: results.filter(r => r.success).length,
        };
      }),

    // Bulk move multiple bookings to a given stage (admin only)
    bulkMoveStage: adminProcedure
      .input(
        z.object({
          bookingIds: z.array(z.number()).min(1),
          toStage: z.string(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        if (
          [
            COMMISSION_REVIEW_STAGE,
            "Commission Claimable",
            "Commission Claimed",
            "Commission Due for Payment",
            "Commission Paid",
          ].includes(input.toStage)
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Commission stages must be progressed through the individual Commission Due and Commission Management actions so each file is reviewed and audited.",
          });
        }
        const STAGES_REQUIRING_PAYMENT_DATE = [
          "Added to PTS",
          "Commission Claimable",
          "Commission Claimed",
          "Holding Accounts",
        ];
        const results: Array<{
          bookingId: number;
          success: boolean;
          error?: string;
        }> = [];
        for (const bookingId of input.bookingIds) {
          try {
            const booking = await getBookingById(bookingId);
            if (!booking) {
              results.push({ bookingId, success: false, error: "not_found" });
              continue;
            }
            if (COMMISSION_PROCESSING_STAGES.has(input.toStage)) {
              try {
                await assertAgentCanProgressCommission(
                  booking.agentId,
                  booking.departureDate
                );
              } catch (error) {
                const message =
                  error instanceof TRPCError ? error.message : "in_contract";
                results.push({ bookingId, success: false, error: message });
                continue;
              }
            }
            if (
              STAGES_REQUIRING_PAYMENT_DATE.includes(input.toStage) &&
              !booking.finalSupplierPaymentDate
            ) {
              results.push({
                bookingId,
                success: false,
                error: "missing_payment_date",
              });
              continue;
            }
            await updateBookingStage(bookingId, input.toStage, ctx.user.id);
            await createNote({
              bookingId,
              authorId: ctx.user.id,
              content: `[System] Booking stage bulk-moved from "${booking.currentStage}" to "${input.toStage}" by ${ctx.user.name ?? "Admin"}.`,
              isInternal: true,
            });
            // Notify agent
            const stageToTrigger: Record<string, string> = {
              "Commission Claimable": "commission_claimable",
              "Commission Claimed": "commission_claimed",
            };
            const triggerKey = stageToTrigger[input.toStage];
            const agent = await getUserById(booking.agentId);
            if (triggerKey && agent?.email) {
              await sendNotificationEmail({
                triggerKey,
                toEmail: agent.email,
                toName: agent.name ?? "Agent",
                variables: {
                  clientName: booking.clientName,
                  ptsRef: (booking as any).ptsRef ?? "",
                },
                bookingId: booking.id,
              });
              await createInAppNotification({
                userId: booking.agentId,
                bookingId: booking.id,
                message: `Your booking "${booking.clientName}" has moved to: ${input.toStage}`,
                linkUrl: `/bookings/${booking.id}`,
              });
            }
            results.push({ bookingId, success: true });
          } catch (err: any) {
            results.push({
              bookingId,
              success: false,
              error: err?.message ?? "unknown",
            });
          }
        }
        const succeeded = results.filter(r => r.success).length;
        return { results, total: input.bookingIds.length, succeeded };
      }),
    // Admin: toggle reduced margin approval on a booking
    setReducedMarginApproved: adminProcedure
      .input(
        z.object({
          bookingId: z.number(),
          approved: z.boolean(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const { bookings: bookingsTable } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        await db
          .update(bookingsTable)
          .set({
            reducedMarginApproved: input.approved,
            reducedMarginApprovedAt: input.approved ? new Date() : null,
            reducedMarginApprovedById: input.approved ? ctx.user.id : null,
          } as any)
          .where(eq(bookingsTable.id, input.bookingId));
        await createNote({
          bookingId: input.bookingId,
          authorId: ctx.user.id,
          content: input.approved
            ? `[System] Reduced margin approved by ${ctx.user.name ?? "Admin"}.`
            : `[System] Reduced margin approval removed by ${ctx.user.name ?? "Admin"}.`,
          isInternal: true,
        });
        return { success: true };
      }),

    // Admin: upload evidence for a reduced margin approval
    uploadReducedMarginEvidence: adminProcedure
      .input(
        z.object({
          bookingId: z.number(),
          fileBase64: z.string(),
          fileName: z.string(),
          mimeType: z.string(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { isAllowedMimeType, ALLOWED_TYPES_LABEL } = await import(
          "../shared/uploadValidation"
        );
        if (!isAllowedMimeType(input.mimeType, input.fileName)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Only ${ALLOWED_TYPES_LABEL} files are allowed.`,
          });
        }
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const buffer = Buffer.from(input.fileBase64, "base64");
        const key = `reduced-margin-evidence/${input.bookingId}-${nanoid(8)}-${input.fileName}`;
        let url: string;
        try {
          ({ url } = await storagePut(key, buffer, input.mimeType));
        } catch (storageErr: any) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message:
              storageErr?.message ??
              "Failed to upload evidence — please try again",
          });
        }
        const { bookings: bookingsTable } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        await db
          .update(bookingsTable)
          .set({ reducedMarginEvidenceUrl: url } as any)
          .where(eq(bookingsTable.id, input.bookingId));
        await createNote({
          bookingId: input.bookingId,
          authorId: ctx.user.id,
          content: `[System] Reduced margin evidence uploaded by ${ctx.user.name ?? "Admin"}: ${input.fileName}.`,
          isInternal: true,
        });
        return { success: true, url };
      }),

    // Admin: hard delete a booking and all related records
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.id);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await deleteBooking(input.id, ctx.user);
        return {
          success: true,
          deletedId: input.id,
          clientName: booking.clientName,
        };
      }),
    // Admin: merge source booking into target booking
    merge: adminProcedure
      .input(z.object({ sourceId: z.number(), targetId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        if (input.sourceId === input.targetId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Source and target must be different bookings",
          });
        }
        const source = await getBookingById(input.sourceId);
        const target = await getBookingById(input.targetId);
        if (!source)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Source booking not found",
          });
        if (!target)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Target booking not found",
          });
        await mergeBookings(input.sourceId, input.targetId);
        // Add audit note to target booking
        await createNote({
          bookingId: input.targetId,
          authorId: ctx.user.id,
          content: `[System] Booking #${input.sourceId} (${source.clientName}) was merged into this booking by ${ctx.user.name ?? "Super Admin"}. All documents, notes, amendments, refunds, and cancellations have been moved here.`,
          isInternal: true,
        });
        return {
          success: true,
          mergedId: input.sourceId,
          targetId: input.targetId,
        };
      }),
    // Delete a single reimbursement document
    deleteReimbDoc: protectedProcedure
      .input(z.object({ docId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        // deleteReimbursementDoc returns the row or null
        const doc = await deleteReimbursementDoc(input.docId);
        if (!doc) throw new TRPCError({ code: "NOT_FOUND" });
        // Agents can only delete their own uploads; admins/super_admins can delete any
        if (ctx.user.role === "agent" && doc.uploadedById !== ctx.user.id) {
          throw new TRPCError({ code: "FORBIDDEN" });
        }
        return { success: true, docId: input.docId };
      }),
    // Agent/Admin: upload a document to attach to a message (not a reimbursement doc)
    uploadMessageDoc: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          fileBase64: z.string(),
          fileName: z.string(),
          mimeType: z.string(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { isAllowedMimeType, ALLOWED_TYPES_LABEL } = await import(
          "../shared/uploadValidation"
        );
        if (!isAllowedMimeType(input.mimeType, input.fileName)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Only ${ALLOWED_TYPES_LABEL} files are allowed.`,
          });
        }
        await getBookingActorScope(ctx, "operate");
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const scope = await assertBookingActorAccess(ctx, booking, "operate");
        const buffer = Buffer.from(input.fileBase64, "base64");
        if (buffer.length > 20 * 1024 * 1024 || !buffer.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Attachment must contain 1 byte to 20 MB.",
          });
        if (scope.managed) {
          const { storagePutEncrypted } = await import("./storage");
          const { bookingDocuments } = await import("../drizzle/schema");
          const { eq } = await import("drizzle-orm");
          const { getDb } = await import("./db");
          const key = `${SHARED_BOOKING_MESSAGE_PREFIX}/${input.bookingId}/${nanoid(24)}.enc`;
          await storagePutEncrypted(key, buffer);
          return withBookingActorWrite(ctx, input.bookingId, async writer => {
            const lockedBooking = await getBookingById(input.bookingId, writer);
            if (!lockedBooking) throw new TRPCError({ code: "NOT_FOUND" });
            await assertBookingActorAccess(ctx, lockedBooking, "operate");
            const db = writer ?? (await getDb());
            if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
            const result = await db
              .insert(bookingDocuments)
              .values({
                bookingId: input.bookingId,
                uploadedById: ctx.user.id,
                uploadedByName: ctx.user.name ?? null,
                docType: "other",
                displayName: input.fileName.slice(0, 255),
                fileKey: key,
                fileUrl: "",
                mimeType: input.mimeType,
                fileSize: buffer.length,
              });
            const id = Number(
              (result as any)[0]?.insertId ?? (result as any).insertId
            );
            if (!Number.isSafeInteger(id) || id < 1)
              throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
            const url = bookingDocumentDownloadUrl(id);
            await db
              .update(bookingDocuments)
              .set({ fileUrl: url })
              .where(eq(bookingDocuments.id, id));
            await createNote(
              {
                bookingId: input.bookingId,
                authorId: ctx.user.id,
                content: `[System] ${ctx.user.name ?? "User"} uploaded message attachment "${input.fileName}".`,
                isInternal: false,
              },
              writer
            );
            return { url, fileName: input.fileName };
          });
        }
        const key = `msg-attachments/${input.bookingId}-${nanoid(8)}-${input.fileName}`;
        let url: string;
        try {
          ({ url } = await storagePut(key, buffer, input.mimeType));
        } catch (storageErr: any) {
          console.error(
            "[uploadMessageDoc] storagePut failed:",
            storageErr?.message
          );
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message:
              storageErr?.message ??
              "Failed to upload attachment — please try again or contact support",
          });
        }
        return { url, fileName: input.fileName };
      }),
    // Agent: set gross selling price + expected commission (only if not yet locked)
    updateGrossData: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          grossCost: z.number().positive(),
          expectedCommission: z.number().min(0),
        })
      )
      .mutation(async ({ input, ctx }) => {
        return withBookingActorWrite(
          ctx,
          input.bookingId,
          async (writer, scope) => {
            const booking = await getBookingById(input.bookingId, writer);
            if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
            await assertBookingActorAccess(ctx, booking, "operate");
            if (
              ctx.user.role === "agent" &&
              booking.grossCostLockedAt != null
            ) {
              throw new TRPCError({
                code: "FORBIDDEN",
                message:
                  "Gross selling price is locked. Contact an admin to make changes.",
              });
            }
            const { getDb } = await import("./db");
            const { bookings: bookingsTable } = await import(
              "../drizzle/schema"
            );
            const { eq } = await import("drizzle-orm");
            const db = writer ?? (await getDb());
            if (!db)
              throw new TRPCError({
                code: "INTERNAL_SERVER_ERROR",
                message: "DB unavailable",
              });
            const now = new Date();
            await db
              .update(bookingsTable)
              .set({
                grossCost: String(input.grossCost),
                expectedCommission: String(input.expectedCommission),
                grossCostLockedAt: booking.grossCostLockedAt ?? now,
              })
              .where(eq(bookingsTable.id, input.bookingId));
            const updated = await getBookingById(input.bookingId, writer);
            return scope.managed && updated
              ? withoutStaffClaimFields(updated)
              : updated;
          },
          "operate",
          { operation: "booking_gross_updated" }
        );
      }),
    // Admin: override gross selling price + expected commission (bypasses lock)
    adminUpdateGrossData: adminProcedure
      .input(
        z.object({
          bookingId: z.number(),
          grossCost: z.number().positive().nullable(),
          expectedCommission: z.number().min(0).nullable(),
        })
      )
      .mutation(async ({ input }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const { getDb } = await import("./db");
        const { bookings: bookingsTable } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        if (!db)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "DB unavailable",
          });
        const updates: Record<string, unknown> = {};
        if (input.grossCost !== undefined)
          updates.grossCost =
            input.grossCost !== null ? String(input.grossCost) : null;
        if (input.expectedCommission !== undefined)
          updates.expectedCommission =
            input.expectedCommission !== null
              ? String(input.expectedCommission)
              : null;
        if (input.grossCost === null && input.expectedCommission === null) {
          updates.grossCostLockedAt = null;
        } else if (booking.grossCostLockedAt == null) {
          updates.grossCostLockedAt = new Date();
        }
        await db
          .update(bookingsTable)
          .set(updates as any)
          .where(eq(bookingsTable.id, input.bookingId));
        return getBookingById(input.bookingId);
      }),
    // Agent: count own bookings missing gross selling price (for dashboard alert)
    countMissingGrossData: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import("./db");
      const { bookings: bookingsTable } = await import("../drizzle/schema");
      const { inArray, isNull, and, ne } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return { count: 0 };
      const ownerIds = await getOwnAgentOwnerIds(ctx.user);
      const rows = await db
        .select({ id: bookingsTable.id })
        .from(bookingsTable)
        .where(
          and(
            inArray(bookingsTable.agentId, ownerIds),
            isNull(bookingsTable.grossCost),
            ne(bookingsTable.currentStage, "Cancelled")
          )
        );
      return { count: rows.length };
    }),
    ...ptsReferenceImportProcedures,
    // Admin: count bookings not yet represented in any PTS import export.
    ptsExportPendingCount: adminProcedure.query(async () => {
      const db = await (await import("./db")).getDb();
      if (!db) return { count: 0 };
      const { sql } = await import("drizzle-orm");
      const [rows] = await db.execute(sql`
        SELECT COUNT(*) AS count
        FROM bookings b
        LEFT JOIN pts_booking_export_items i ON i.bookingId = b.id
        WHERE b.currentStage IN (${sql.join(
          PTS_EXPORT_ELIGIBLE_STAGES.map(stage => sql`${stage}`),
          sql`, `
        )})
          AND i.bookingId IS NULL
          AND (b.ptsRef IS NULL OR TRIM(b.ptsRef) = '')
      `);
      return { count: Number((rows as unknown as any[])[0]?.count ?? 0) };
    }),
    // Admin: create one immutable CSV batch. Row locks plus the unique bookingId
    // ledger entry ensure concurrent or repeated exports cannot duplicate a booking.
    exportNewPtsBookings: adminProcedure.mutation(async ({ ctx }) => {
      const db = await (await import("./db")).getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database unavailable",
        });
      const { sql } = await import("drizzle-orm");
      const { ptsBookingExportBatches, ptsBookingExportItems } = await import(
        "../drizzle/schema"
      );

      const batch = await db.transaction(async tx => {
        const [rows] = await tx.execute(sql`
          SELECT
            b.id AS bookingId,
            b.clientName,
            b.destination AS country,
            b.departureDate,
            b.passengers,
            b.numberOfNights,
            b.crmRef AS orbitRef,
            b.ptsRef,
            u.name AS agentName,
            u.email AS agentEmail
          FROM bookings b
          LEFT JOIN users u ON u.id = b.agentId
          LEFT JOIN pts_booking_export_items i ON i.bookingId = b.id
          WHERE b.currentStage IN (${sql.join(
            PTS_EXPORT_ELIGIBLE_STAGES.map(stage => sql`${stage}`),
            sql`, `
          )})
            AND i.bookingId IS NULL
            AND (b.ptsRef IS NULL OR TRIM(b.ptsRef) = '')
          ORDER BY b.createdAt ASC, b.id ASC
          FOR UPDATE
        `);
        const candidates = (rows as unknown as PtsBookingExportSource[]).filter(
          canExportPtsBooking
        );
        if (!candidates.length) return null;

        const csvContent = buildPtsBookingCsv(candidates);
        const inserted = await tx.insert(ptsBookingExportBatches).values({
          exportedById: ctx.user.id,
          rowCount: candidates.length,
          csvContent,
        });
        const batchId = Number(
          (inserted as any)[0]?.insertId ?? (inserted as any).insertId
        );
        if (!batchId)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Could not create PTS export batch",
          });

        const recorded: PtsBookingExportSource[] = [];
        for (const candidate of candidates) {
          const [result] = await tx.execute(sql`
            INSERT IGNORE INTO pts_booking_export_items (exportBatchId, bookingId)
            VALUES (${batchId}, ${candidate.bookingId})
          `);
          if (Number((result as any)?.affectedRows ?? 0) === 1)
            recorded.push(candidate);
        }

        if (!recorded.length) {
          await tx.execute(
            sql`DELETE FROM pts_booking_export_batches WHERE id = ${batchId}`
          );
          return null;
        }

        const finalCsv =
          recorded.length === candidates.length
            ? csvContent
            : buildPtsBookingCsv(recorded);
        if (recorded.length !== candidates.length) {
          await tx
            .update(ptsBookingExportBatches)
            .set({ rowCount: recorded.length, csvContent: finalCsv })
            .where(sql`${ptsBookingExportBatches.id} = ${batchId}`);
        }
        return { id: batchId, rowCount: recorded.length, csvContent: finalCsv };
      });

      return batch ?? { id: null, rowCount: 0, csvContent: null };
    }),
    // Admin: view and re-download immutable prior batches without exporting again.
    ptsExportHistory: adminProcedure.query(async () => {
      const db = await (await import("./db")).getDb();
      if (!db) return [];
      const { ptsBookingExportBatches, users: usersTable } = await import(
        "../drizzle/schema"
      );
      const { desc, eq } = await import("drizzle-orm");
      return db
        .select({
          id: ptsBookingExportBatches.id,
          rowCount: ptsBookingExportBatches.rowCount,
          createdAt: ptsBookingExportBatches.createdAt,
          exportedByName: usersTable.name,
        })
        .from(ptsBookingExportBatches)
        .leftJoin(
          usersTable,
          eq(ptsBookingExportBatches.exportedById, usersTable.id)
        )
        .orderBy(desc(ptsBookingExportBatches.createdAt))
        .limit(12);
    }),
    ptsExportDownload: adminProcedure
      .input(z.object({ batchId: z.number().int().positive() }))
      .mutation(async ({ input }) => {
        const db = await (await import("./db")).getDb();
        if (!db)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Database unavailable",
          });
        const { ptsBookingExportBatches } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const batch = (
          await db
            .select({
              id: ptsBookingExportBatches.id,
              rowCount: ptsBookingExportBatches.rowCount,
              csvContent: ptsBookingExportBatches.csvContent,
              createdAt: ptsBookingExportBatches.createdAt,
            })
            .from(ptsBookingExportBatches)
            .where(eq(ptsBookingExportBatches.id, input.batchId))
            .limit(1)
        )[0];
        if (!batch)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "PTS export batch not found",
          });
        return batch;
      }),
  }),
  // ── Notes ─────────────────────────────────────────────────────────────────
  notes: router({
    // Agent: get threads on my bookings where the latest shared note came from admin (unanswered)
    myUnansweredThreads: protectedProcedure.query(async ({ ctx }) => {
      const scope = await getBookingActorScope(ctx, "read");
      const db = await (await import("./db")).getDb();
      if (!db) return [];
      const {
        notes: notesTable,
        users: usersTable,
        bookings: bookingsTable,
      } = await import("../drizzle/schema");
      const { eq, and, not, like, desc } = await import("drizzle-orm");
      const allRows = await db
        .select({
          noteId: notesTable.id,
          bookingId: notesTable.bookingId,
          content: notesTable.content,
          createdAt: notesTable.createdAt,
          isReadByAgent: notesTable.isReadByAgent,
          authorId: notesTable.authorId,
          authorRole: usersTable.role,
          authorName: usersTable.name,
          clientName: bookingsTable.clientName,
          agentId: bookingsTable.agentId,
          topdogRef: bookingsTable.topdogRef,
          ptsRef: bookingsTable.ptsRef,
        })
        .from(notesTable)
        .innerJoin(usersTable, eq(notesTable.authorId, usersTable.id))
        .innerJoin(bookingsTable, eq(notesTable.bookingId, bookingsTable.id))
        .where(
          and(
            eq(notesTable.isInternal, false),
            eq(bookingsTable.agentId, scope.ownerUserId),
            scope.managed
              ? eq(bookingsTable.isPersonalBooking, false)
              : undefined,
            not(like(notesTable.content, "[System]%"))
          )
        )
        .orderBy(desc(notesTable.createdAt));
      // Group by bookingId, keep only threads where latest note is from admin/super_admin
      const threadMap = new Map<
        number,
        {
          bookingId: number;
          clientName: string;
          topdogRef: string | null;
          ptsRef: string | null;
          latestMessage: string;
          latestMessageAt: Date;
          latestAuthorName: string;
          latestAuthorRole: string;
          latestAuthorId: number;
          totalMessages: number;
          isReadByAgent: boolean;
        }
      >();
      for (const row of allRows) {
        if (!threadMap.has(row.bookingId)) {
          threadMap.set(row.bookingId, {
            bookingId: row.bookingId,
            clientName: row.clientName,
            topdogRef: row.topdogRef ?? null,
            ptsRef: row.ptsRef ?? null,
            latestMessage: row.content,
            latestMessageAt: row.createdAt,
            latestAuthorId: row.authorId,
            latestAuthorName: row.authorName ?? "JLT Team",
            latestAuthorRole: row.authorRole ?? "agent",
            totalMessages: 1,
            isReadByAgent: row.isReadByAgent,
          });
        } else {
          threadMap.get(row.bookingId)!.totalMessages++;
          // If any note is unread, the thread is unread
          if (!row.isReadByAgent)
            threadMap.get(row.bookingId)!.isReadByAgent = false;
        }
      }
      // Only return threads where the latest message came from admin/super_admin AND is not yet read by agent
      return Array.from(threadMap.values())
        .filter(
          t =>
            (t.latestAuthorRole === "admin" ||
              t.latestAuthorRole === "super_admin") &&
            !t.isReadByAgent
        )
        .sort(
          (a, b) =>
            new Date(b.latestMessageAt).getTime() -
            new Date(a.latestMessageAt).getTime()
        );
    }),
    // Agent: get ALL message threads on my bookings (for the full messages page)
    myAllThreads: protectedProcedure.query(async ({ ctx }) => {
      const scope = await getBookingActorScope(ctx, "read");
      const db = await (await import("./db")).getDb();
      if (!db) return [];
      const {
        notes: notesTable,
        users: usersTable,
        bookings: bookingsTable,
      } = await import("../drizzle/schema");
      const { eq, and, not, like, desc } = await import("drizzle-orm");
      const allRows = await db
        .select({
          noteId: notesTable.id,
          bookingId: notesTable.bookingId,
          content: notesTable.content,
          createdAt: notesTable.createdAt,
          authorId: notesTable.authorId,
          authorRole: usersTable.role,
          authorName: usersTable.name,
          clientName: bookingsTable.clientName,
          agentId: bookingsTable.agentId,
          topdogRef: bookingsTable.topdogRef,
          ptsRef: bookingsTable.ptsRef,
        })
        .from(notesTable)
        .innerJoin(usersTable, eq(notesTable.authorId, usersTable.id))
        .innerJoin(bookingsTable, eq(notesTable.bookingId, bookingsTable.id))
        .where(
          and(
            eq(notesTable.isInternal, false),
            eq(bookingsTable.agentId, scope.ownerUserId),
            scope.managed
              ? eq(bookingsTable.isPersonalBooking, false)
              : undefined,
            not(like(notesTable.content, "[System]%"))
          )
        )
        .orderBy(desc(notesTable.createdAt));
      const threadMap = new Map<
        number,
        {
          bookingId: number;
          clientName: string;
          topdogRef: string | null;
          ptsRef: string | null;
          latestMessage: string;
          latestMessageAt: Date;
          latestAuthorName: string;
          latestAuthorRole: string;
          latestAuthorId: number;
          totalMessages: number;
        }
      >();
      for (const row of allRows) {
        if (!threadMap.has(row.bookingId)) {
          threadMap.set(row.bookingId, {
            bookingId: row.bookingId,
            clientName: row.clientName,
            topdogRef: row.topdogRef ?? null,
            ptsRef: row.ptsRef ?? null,
            latestMessage: row.content,
            latestMessageAt: row.createdAt,
            latestAuthorId: row.authorId,
            latestAuthorName: row.authorName ?? "JLT Team",
            latestAuthorRole: row.authorRole ?? "agent",
            totalMessages: 1,
          });
        } else {
          threadMap.get(row.bookingId)!.totalMessages++;
        }
      }
      return Array.from(threadMap.values()).sort(
        (a, b) =>
          new Date(b.latestMessageAt).getTime() -
          new Date(a.latestMessageAt).getTime()
      );
    }),
    // Agent: mark all admin notes on a booking thread as read (removes from "Needs Reply" tab)
    markThreadRead: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        await getBookingActorScope(ctx, "read");
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertBookingActorAccess(ctx, booking, "read");
        const { notes: notesTable } = await import("../drizzle/schema");
        const { eq, and } = await import("drizzle-orm");
        await withBookingActorWrite(
          ctx,
          input.bookingId,
          async writer => {
            const lockedBooking = await getBookingById(input.bookingId, writer);
            if (!lockedBooking) throw new TRPCError({ code: "NOT_FOUND" });
            await assertBookingActorAccess(ctx, lockedBooking, "read");
            const db = writer ?? (await (await import("./db")).getDb());
            if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
            await db
              .update(notesTable)
              .set({ isReadByAgent: true })
              .where(
                and(
                  eq(notesTable.bookingId, input.bookingId),
                  eq(notesTable.isInternal, false)
                )
              );
          },
          "read"
        );
        return { success: true };
      }),

    // Admin: get all bookings with unread agent messages
    unreadAgentMessages: adminProcedure.query(async () => {
      return getBookingsWithUnreadAgentNotes();
    }),
    // Admin: get booking IDs with unread agent messages (lightweight, for Kanban badges)
    unreadBookingIds: adminProcedure.query(async () => {
      return getUnreadBookingIds();
    }),
    // Admin: all message threads (for Messages page)
    allThreads: adminProcedure.query(async () => {
      return getAllMessageThreads();
    }),
    // Admin: total count of bookings with unread agent messages (for sidebar badge)
    totalUnreadCount: adminProcedure.query(async () => {
      return getTotalUnreadMessageCount();
    }),
    // Admin: set department tag on a booking thread (latest note in thread)
    setThreadTag: adminProcedure
      .input(
        z.object({
          bookingId: z.number(),
          tag: z
            .enum([
              "Commissions",
              "Refunds",
              "Amendments",
              "Reimbursements",
              "New Booking",
              "Support",
            ])
            .nullable(),
        })
      )
      .mutation(async ({ input }) => {
        const db = await (await import("./db")).getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { notes: notesTable } = await import("../drizzle/schema");
        const { eq, and, not, like } = await import("drizzle-orm");
        // Update ALL notes on this booking thread with the new tag
        await db
          .update(notesTable)
          .set({ tag: input.tag as any })
          .where(
            and(
              eq(notesTable.bookingId, input.bookingId),
              not(like(notesTable.content, "[System]%"))
            )
          );
        return { success: true };
      }),

    // Admin: mark ALL unread agent notes as read ("Mark all as read" button on Messages page)
    markAllRead: adminProcedure.mutation(async () => {
      await markAllAgentNotesAsRead();
      return { success: true };
    }),
    // Admin: get unread agent note count for a specific booking (for booking detail page indicator)
    getUnreadCountForBooking: adminProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input }) => {
        const count = await getUnreadAgentNoteCountForBooking(input.bookingId);
        return { count };
      }),
    // Admin: mark all notes on a booking as read
    markBookingNotesRead: adminProcedure
      .input(z.object({ bookingId: z.number() }))
      .mutation(async ({ input }) => {
        await markNotesReadByAdmin(input.bookingId);
        return { success: true };
      }),
    // Admin: restore the newest shared agent message in a thread to unread.
    // This is intentionally limited to one latest agent message rather than
    // reopening every historic note in a booking conversation.
    markLatestAgentNoteUnread: adminProcedure
      .input(z.object({ bookingId: z.number() }))
      .mutation(async ({ input }) => {
        const restored = await markLatestAgentNoteUnreadByAdmin(
          input.bookingId
        );
        if (!restored) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Only a thread whose newest shared message is from an agent can be restored to unread.",
          });
        }
        return { success: true };
      }),
    list: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        await getBookingActorScope(ctx, "read");
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const scope = await assertBookingActorAccess(ctx, booking, "read");
        const includeInternal = !scope.managed && ctx.user.role !== "agent";
        const rawNotes = await getNotesByBooking(
          input.bookingId,
          includeInternal
        );
        const noteRows = scope.managed
          ? await sharedBookingNoteAttachments(
              rawNotes.filter(note => !note.isInternal),
              input.bookingId
            )
          : rawNotes;
        // Enrich with author info
        const enriched = await Promise.all(
          noteRows.map(async n => {
            const author = await getUserById(n.authorId);
            return {
              ...n,
              authorName: author?.name ?? "Unknown",
              authorRole: author?.role ?? "agent",
            };
          })
        );
        return enriched;
      }),
    byAmendment: protectedProcedure
      .input(z.object({ amendmentId: z.number() }))
      .query(async ({ input, ctx }) => {
        await getBookingActorScope(ctx, "read");
        const db = await (await import("./db")).getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { amendments: amendmentsTable } = await import(
          "../drizzle/schema"
        );
        const { eq } = await import("drizzle-orm");
        const rows = await db
          .select()
          .from(amendmentsTable)
          .where(eq(amendmentsTable.id, input.amendmentId))
          .limit(1);
        const amendment = rows[0];
        if (!amendment)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Amendment not found",
          });
        const booking = await getBookingById(amendment.bookingId);
        if (!booking)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Booking not found",
          });
        const scope = await assertBookingActorAccess(ctx, booking, "read");
        const { getNotesByAmendment } = await import("./db");
        const rawNotes = (await getNotesByAmendment(input.amendmentId)).filter(
          note => !note.isInternal && note.bookingId === booking.id
        );
        const noteRows = scope.managed
          ? await sharedBookingNoteAttachments(rawNotes, booking.id)
          : rawNotes;
        return Promise.all(
          noteRows.map(async note => {
            const author = await getUserById(note.authorId);
            return {
              ...note,
              authorName: author?.name ?? "JLT Team",
              authorRole: author?.role ?? "admin",
            };
          })
        );
      }),
    add: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          amendmentId: z.number().optional(),
          content: z.string().min(1),
          isInternal: z.boolean().default(false),
          mentionUserIds: z
            .array(z.number().int().positive())
            .max(20)
            .optional(),
          createActionTasks: z.boolean().default(false),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const actorScope = await getBookingActorScope(ctx, "operate");
        if (
          actorScope.managed &&
          (input.isInternal ||
            input.amendmentId !== undefined ||
            input.createActionTasks ||
            (input.mentionUserIds?.length ?? 0) > 0)
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Business staff can send shared booking messages only.",
          });
        }
        // Agents cannot post internal notes
        if (input.isInternal && ctx.user.role === "agent") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Agents cannot post internal notes",
          });
        }
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertBookingActorAccess(ctx, booking, "operate");
        if (input.amendmentId) {
          if (ctx.user.role === "agent") {
            throw new TRPCError({
              code: "FORBIDDEN",
              message:
                "Only admins can send a message directly from an amendment",
            });
          }
          const linkedAmendments = await getAmendmentsByBooking(
            input.bookingId
          );
          if (
            !linkedAmendments.some(
              amendment => amendment.id === input.amendmentId
            )
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "This amendment does not belong to the selected booking",
            });
          }
        }
        if (input.isInternal && input.createActionTasks) {
          // Stale action-task mention selections must fail before the note or any notification is written.
          const names = Array.from(
            input.content.matchAll(
              /@([A-Za-z][A-Za-z0-9 ]*?)(?=\s+[a-z]|\s*$|[^A-Za-z0-9 ])/g
            )
          ).map(match => match[1].trim().toLowerCase());
          const recipientIds = input.mentionUserIds?.length
            ? input.mentionUserIds
            : (await listActiveAdminTaskOwners())
                .filter(owner => names.includes(owner.name.toLowerCase()))
                .map(owner => owner.id);
          for (const recipientId of recipientIds) {
            if (recipientId !== ctx.user.id)
              await assertNewAdminTaskAssignee(recipientId);
          }
        }
        const createdNote = await withBookingActorWrite(
          ctx,
          input.bookingId,
          async (writer, scope) => {
            const lockedBooking = await getBookingById(input.bookingId, writer);
            if (!lockedBooking) throw new TRPCError({ code: "NOT_FOUND" });
            await assertBookingActorAccess(ctx, lockedBooking, "operate");
            if (scope.managed)
              await assertSharedBookingAttachmentReferences(
                input.content,
                input.bookingId,
                writer
              );
            return createNote(
              {
                bookingId: input.bookingId,
                amendmentId: input.amendmentId,
                authorId: ctx.user.id,
                content: input.content,
                isInternal: input.isInternal,
              },
              writer
            );
          }
        );

        // Selected mention recipients are passed as IDs by the internal-note
        // composer and always verified server-side. The legacy name parser stays
        // as a fallback for callers that only send the note text.
        const createdActionTaskIds: number[] = [];
        if (input.isInternal) {
          const mentionRegex =
            /@([A-Za-z][A-Za-z0-9 ]*?)(?=\s+[a-z]|\s*$|[^A-Za-z0-9 ])/g;
          const mentionedNames = Array.from(
            input.content.matchAll(mentionRegex)
          ).map(m => m[1].trim());
          const allUsers = await getAllUsers();
          const admins = input.createActionTasks
            ? input.mentionUserIds?.length
              ? allUsers.filter(
                  u =>
                    (u.role === "admin" || u.role === "super_admin") &&
                    u.isActive
                )
              : await listActiveAdminTaskOwners()
            : allUsers.filter(
                u => u.role === "admin" || u.role === "super_admin"
              );
          const recipients = (
            input.mentionUserIds?.length
              ? admins.filter(candidate =>
                  input.mentionUserIds!.includes(candidate.id)
                )
              : admins.filter(candidate =>
                  mentionedNames.some(
                    name =>
                      (candidate.name ?? "").toLowerCase() ===
                      name.toLowerCase()
                  )
                )
          ).filter(
            (candidate, index, all) =>
              candidate.id !== ctx.user.id &&
              all.findIndex(other => other.id === candidate.id) === index
          );

          const requestedRecipientIds = new Set(
            (input.mentionUserIds ?? []).filter(id => id !== ctx.user.id)
          );
          if (
            requestedRecipientIds.size > 0 &&
            recipients.length !== requestedRecipientIds.size
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "One or more selected colleagues are no longer available for task assignment.",
            });
          }

          for (const mentioned of recipients) {
            const isActionTask = input.createActionTasks;
            if (isActionTask && createdNote?.id) {
              const existingTask = await getAdminTaskBySourceNoteAndAssignee(
                createdNote.id,
                mentioned.id
              );
              if (!existingTask) {
                const task = await createAdminTask({
                  title: buildMentionTaskTitle(
                    input.content,
                    recipients.map(recipient => recipient.name ?? "")
                  ),
                  description: input.content,
                  priority: "medium",
                  assigneeId: mentioned.id,
                  createdById: ctx.user.id,
                  linkedType: "booking",
                  linkedId: input.bookingId,
                  sourceNoteId: createdNote.id,
                  createdFrom: "booking_mention",
                });
                if (task?.id) createdActionTaskIds.push(task.id);
              }
            }

            const mentionerName = ctx.user.name ?? "An admin";
            const notePreview =
              input.content.length > 300
                ? `${input.content.slice(0, 300)}...`
                : input.content;
            const notificationLabel = isActionTask
              ? "assigned you an action task"
              : "mentioned you in a note";
            await createInAppNotification({
              userId: mentioned.id,
              bookingId: input.bookingId,
              message: `${mentionerName} ${notificationLabel} on booking "${booking.clientName}"`,
              linkUrl: isActionTask
                ? "/admin/tasks"
                : `/bookings/${input.bookingId}`,
            });
            if (mentioned.email) {
              const heading = isActionTask
                ? "New action task from a booking note"
                : "You were mentioned in a note";
              const intro = isActionTask
                ? `<strong>${mentionerName}</strong> has assigned you an action task from an internal note on booking <strong>${booking.clientName}</strong>.`
                : `<strong>${mentionerName}</strong> mentioned you in an internal note on booking <strong>${booking.clientName}</strong>.`;
              const destination = isActionTask
                ? "Open My Tasks"
                : "View Booking";
              const destinationUrl = isActionTask
                ? "https://portal.thejltgroup.co.uk/admin/tasks"
                : `https://portal.thejltgroup.co.uk/bookings/${input.bookingId}`;
              void sendDirectEmail({
                toEmail: mentioned.email,
                toName: mentioned.name ?? mentioned.email,
                subject: `${isActionTask ? "Action task assigned" : "You were mentioned in a note"} — ${booking.clientName}`,
                html: `
                  <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;">
                    <div style="background:#1a1a2e;padding:20px;border-radius:8px 8px 0 0;">
                      <h2 style="color:#70FFE8;margin:0;font-size:18px;">${heading}</h2>
                    </div>
                    <div style="background:#f9f9f9;padding:20px;border:1px solid #e0e0e0;">
                      <p style="margin:0 0 12px;">${intro}</p>
                      <div style="background:#fff;border-left:4px solid #70FFE8;padding:12px 16px;border-radius:4px;margin:12px 0;font-style:italic;color:#333;">
                        ${notePreview.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br/>")}
                      </div>
                      <p style="margin-top:16px;">
                        <a href="${destinationUrl}" style="display:inline-block;background:#70FFE8;color:#1a1a2e;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold;">${destination} &rarr;</a>
                      </p>
                    </div>
                    <div style="background:#e8e8e8;padding:12px 20px;border-radius:0 0 8px 8px;font-size:12px;color:#666;">
                      JLT Group Booking Portal &bull; Internal notification
                    </div>
                  </div>`,
              });
            }
          }
        }

        // Notify the other party for shared notes
        if (!input.isInternal) {
          if (ctx.user.role === "agent") {
            // Agent sent a message — notify all admins in-app, but only email the last admin who replied
            const allUsers = await getAllUsers();
            const admins = allUsers.filter(
              u => u.role === "admin" || u.role === "super_admin"
            );
            for (const admin of admins) {
              await createInAppNotification({
                userId: admin.id,
                bookingId: input.bookingId,
                message: `${ctx.user.name} left a note on booking "${booking.clientName}"`,
                linkUrl: `/bookings/${input.bookingId}`,
              });
            }
            // Email only the last admin who replied on this booking (or support@ as fallback) — fire-and-forget
            const lastAdminReply = await getLastAdminNoteAuthor(
              input.bookingId
            );
            const replyToEmail =
              lastAdminReply?.email ?? "support@thejltgroup.co.uk";
            const replyToName = lastAdminReply?.name ?? "JLT Support";
            void sendDirectEmail({
              toEmail: replyToEmail,
              toName: replyToName,
              subject: `New message from ${ctx.user.name} — Booking: ${booking.clientName}`,
              html: `
                <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;">
                  <h2 style="color:#1a1a2e;">New Agent Message</h2>
                  <p><strong>${ctx.user.name}</strong> has left a message on booking <strong>${booking.clientName}</strong> (Booking #${input.bookingId}).</p>
                  <div style="background:#f5f5f5;border-left:4px solid #70FFE8;padding:12px 16px;margin:16px 0;border-radius:4px;">
                    <p style="margin:0;color:#333;">${input.content.replace(/\n/g, "<br>")}</p>
                  </div>
                  <a href="https://portal.thejltgroup.co.uk/bookings/${input.bookingId}" style="display:inline-block;background:#70FFE8;color:#1a1a2e;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold;margin-top:8px;">View Booking &amp; Reply</a>
                  <p style="color:#888;font-size:12px;margin-top:24px;">JLT Group Booking Portal</p>
                </div>
              `,
            });
          } else {
            // Admin sent a message — notify the agent (in-app + email)
            await createInAppNotification({
              userId: booking.agentId,
              bookingId: input.bookingId,
              message: `Admin left a note on your booking "${booking.clientName}"`,
              linkUrl: `/bookings/${input.bookingId}`,
            });
            // Email the agent (fire-and-forget)
            const agent = await getUserById(booking.agentId);
            if (agent?.email) {
              void sendDirectEmail({
                toEmail: agent.email,
                toName: agent.name ?? "Agent",
                userId: booking.agentId,
                subject: `New message on your booking: ${booking.clientName}`,
                injectPortalFooter: true,
                bookingId: input.bookingId,
                html: `
                  <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;">
                    <h2 style="color:#1a1a2e;">New Message from JLT Group</h2>
                    <p>There is a new message on your booking for <strong>${booking.clientName}</strong> (Booking #${input.bookingId}).</p>
                    <div style="background:#f5f5f5;border-left:4px solid #70FFE8;padding:12px 16px;margin:16px 0;border-radius:4px;">
                      <p style="margin:0;color:#333;">${input.content.replace(/\n/g, "<br>")}</p>
                    </div>
                  </div>
                `,
              });
            }
            // Mark existing unread agent notes as read (fire-and-forget)
            void markNotesReadByAdmin(input.bookingId);
          }
        }
        return {
          success: true,
          noteId: createdNote?.id ?? null,
          actionTaskIds: createdActionTaskIds,
        };
      }),
  }),

  // ── Amendments ────────────────────────────────────────────────────────────
  amendments: router({
    submit: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          details: z.string().min(1),
          lineItems: z
            .array(
              z.object({
                type: z.enum([
                  "add_supplier",
                  "remove_supplier",
                  "change_cost",
                  "other",
                ]),
                supplierName: z.string().optional().nullable(),
                cost: z.string().optional().nullable(),
                oldCost: z.string().optional().nullable(),
                notes: z.string().optional().nullable(),
              })
            )
            .optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertFormalBookingAccess(ctx, booking, "operate");
        // System audit note — show structured summary if line items present
        const summaryLines = (input.lineItems ?? []).map(li => {
          const typeLabel =
            li.type === "add_supplier"
              ? "Add"
              : li.type === "remove_supplier"
                ? "Remove"
                : li.type === "change_cost"
                  ? "Change Cost"
                  : "Other";
          const parts = [typeLabel];
          if (li.supplierName) parts.push(li.supplierName);
          if (li.cost) parts.push(`£${li.cost}`);
          return parts.join(": ");
        });
        const auditContent =
          summaryLines.length > 0
            ? `[System] Amendment submitted by ${ctx.user.name ?? "Agent"}: ${summaryLines.join(" | ")}.`
            : `[System] Amendment submitted by ${ctx.user.name ?? "Agent"}: ${input.details.slice(0, 120)}.`;
        const amendmentId = await withFormalBookingWrite(
          ctx,
          input.bookingId,
          async (writer, scope) => {
            const current = await getBookingById(input.bookingId, writer);
            if (!current) throw new TRPCError({ code: "NOT_FOUND" });
            await assertFormalBookingAccess(ctx, current, "operate");
            const requestId = await createAmendment(
              {
                ...input,
                agentId: current.agentId,
                lineItems: input.lineItems,
              },
              writer,
              ctx.user
            );
            await createNote(
              {
                bookingId: input.bookingId,
                authorId: ctx.user.id,
                content: `${auditContent} Amendment #${requestId}.`,
                isInternal: false,
              },
              writer
            );
            return requestId;
          }
        );
        // Notify admins in-app + email support@ for workflow events
        const allUsers = await getAllUsers();
        const admins = allUsers.filter(
          u => u.role === "admin" || u.role === "super_admin"
        );
        for (const admin of admins) {
          await createInAppNotification({
            userId: admin.id,
            bookingId: input.bookingId,
            message: `Amendment submitted for booking "${booking.clientName}" by ${ctx.user.name}`,
            linkUrl: `/bookings/${input.bookingId}`,
          });
        }
        // Admin email notification disabled — admins use dashboard + in-app notifications
        return { success: true, amendmentId };
      }),
    byBooking: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        // Agents can only see amendments for their own bookings
        await assertFormalBookingAccess(ctx, booking);
        const amendments = await getAmendmentsByBooking(input.bookingId);
        // Enrich with assignee name
        const allUsers = await getAllUsers();
        const userMap = new Map(allUsers.map(u => [u.id, u]));
        return amendments.map(a => ({
          ...a,
          assignedToName: a.assignedToId
            ? (userMap.get(a.assignedToId)?.name ?? null)
            : null,
        }));
      }),
    getLineItems: protectedProcedure
      .input(z.object({ amendmentId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getLineItemsByAmendment, getDb } = await import("./db");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { amendments } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const [amendment] = await db
          .select()
          .from(amendments)
          .where(eq(amendments.id, input.amendmentId))
          .limit(1);
        if (!amendment) throw new TRPCError({ code: "NOT_FOUND" });
        const booking = await getBookingById(amendment.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertFormalBookingAccess(ctx, booking);
        if (amendment.agentId !== booking.agentId)
          throw new TRPCError({ code: "FORBIDDEN" });
        return getLineItemsByAmendment(input.amendmentId);
      }),
    all: adminProcedure.query(async () => {
      return getAllAmendments();
    }),
    action: adminProcedure
      .input(z.object({ amendmentId: z.number(), bookingId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        await actionAmendment(
          input.amendmentId,
          ctx.user.id,
          input.bookingId,
          ctx.user
        );
        const booking = await getBookingById(input.bookingId);
        if (booking) {
          const agent = await getUserById(booking.agentId);
          if (agent?.email) {
            await sendNotificationEmail({
              triggerKey: "amendment_actioned",
              toEmail: agent.email,
              toName: agent.name ?? "Agent",
              variables: { clientName: booking.clientName },
              bookingId: booking.id,
            });
          }
          await createInAppNotification({
            userId: booking.agentId,
            bookingId: booking.id,
            message: `Your amendment for booking "${booking.clientName}" has been actioned`,
            linkUrl: `/bookings/${booking.id}`,
          });
          // System audit note
          await createNote({
            bookingId: booking.id,
            authorId: ctx.user.id,
            content: `[System] Amendment actioned by ${ctx.user.name ?? "Admin"}.`,
            isInternal: true,
          });
        }
        return { success: true };
      }),
    reject: adminProcedure
      .input(
        z.object({
          amendmentId: z.number(),
          bookingId: z.number(),
          reason: z.string().min(1, "Rejection reason is required"),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { rejectAmendment } = await import("./db");
        await rejectAmendment(
          input.amendmentId,
          ctx.user.id,
          input.reason,
          input.bookingId,
          ctx.user
        );
        const booking = await getBookingById(input.bookingId);
        if (booking) {
          const agent = await getUserById(booking.agentId);
          if (agent?.email) {
            await sendNotificationEmail({
              triggerKey: "amendment_actioned",
              toEmail: agent.email,
              toName: agent.name ?? "Agent",
              variables: {
                clientName: booking.clientName,
                rejectionReason: input.reason,
                subject: `Amendment Rejected — ${booking.clientName}`,
              },
              bookingId: booking.id,
              overrideSubject: `Amendment Rejected — ${booking.clientName}`,
              overrideBody: `Hi ${agent.name ?? "there"},\n\nYour amendment request for booking <strong>${booking.clientName}</strong> (Booking #${booking.id}) has been <strong>rejected</strong>.\n\n<strong>Reason:</strong>\n${input.reason}\n\nPlease review the reason above and resubmit your amendment with the correct information.\n\nIf you have any questions, please contact the admin team.`,
            });
          }
          // In-app notification to agent
          await createInAppNotification({
            userId: booking.agentId,
            bookingId: booking.id,
            message: `Your amendment for "${booking.clientName}" has been rejected. Reason: ${input.reason.slice(0, 100)}${input.reason.length > 100 ? "..." : ""}`,
            linkUrl: `/bookings/${booking.id}`,
          });
          // Audit note
          await createNote({
            bookingId: booking.id,
            authorId: ctx.user.id,
            content: `[System] Amendment rejected by ${ctx.user.name ?? "Admin"}. Reason: ${input.reason}`,
            isInternal: true,
          });
        }
        return { success: true };
      }),

    updatePipeline: adminProcedure
      .input(
        z.object({
          amendmentId: z.number(),
          bookingId: z.number().optional(),
          pipelineStage: z
            .enum(["To Do", "In Progress", "Actioned"])
            .optional(),
          assignedToId: z.number().nullable().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { amendmentId, bookingId: bId, ...data } = input;
        const updated = await updateAmendmentPipeline(
          amendmentId,
          { ...data, actionedById: ctx.user.id },
          ctx.user,
          bId
        );
        // Notify agent when assigned or actioned
        const resolvedBookingId = bId ?? updated?.bookingId;
        if (resolvedBookingId) {
          const booking = await getBookingById(resolvedBookingId);
          if (booking) {
            if (data.assignedToId) {
              const assignee = await getUserById(data.assignedToId);
              await createInAppNotification({
                userId: booking.agentId,
                bookingId: booking.id,
                message: `Your amendment for "${booking.clientName}" has been assigned to ${assignee?.name ?? "an admin"} and is being reviewed`,
                linkUrl: `/bookings/${booking.id}`,
              });
            }
            if (data.pipelineStage === "Actioned") {
              await createInAppNotification({
                userId: booking.agentId,
                bookingId: booking.id,
                message: `Your amendment for "${booking.clientName}" has been actioned by ${ctx.user.name ?? "Admin"}`,
                linkUrl: `/bookings/${booking.id}`,
              });
            }
          }
        }
        return updated;
      }),
  }),

  // ── Cancellations ─────────────────────────────────────────────────────────
  cancellations: router({
    submit: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          reason: z.string().optional(),
          supplierCancellationConfirmed: z.boolean().refine(value => value, {
            message:
              "You must confirm that you have cancelled directly with the supplier before submitting this request.",
          }),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertFormalBookingAccess(ctx, booking, "operate");
        // System audit note
        const reasonText = input.reason ? ` Reason: ${input.reason}` : "";
        const cancellationId = await withFormalBookingWrite(
          ctx,
          input.bookingId,
          async (writer, scope) => {
            const current = await getBookingById(input.bookingId, writer);
            if (!current) throw new TRPCError({ code: "NOT_FOUND" });
            await assertFormalBookingAccess(ctx, current, "operate");
            const requestId = await createCancellation(
              { bookingId: input.bookingId, agentId: current.agentId },
              writer
            );
            await updateBookingStage(
              input.bookingId,
              "Cancellation Requested",
              ctx.user.id,
              writer
            );
            await createNote(
              {
                bookingId: input.bookingId,
                authorId: ctx.user.id,
                content: `[System] Cancellation #${requestId} requested by ${ctx.user.name ?? "Agent"}. Agent confirmed they have cancelled directly with the supplier.${reasonText} Booking moved to "Cancellation Requested" stage pending admin review so JLT can update PTS and cancel any pending supplier payments.`,
                isInternal: false,
              },
              writer
            );
            return requestId;
          }
        );
        // Notify all admins in-app
        const allUsers = await getAllUsers();
        const admins = allUsers.filter(
          u => u.role === "admin" || u.role === "super_admin"
        );
        for (const admin of admins) {
          await createInAppNotification({
            userId: admin.id,
            bookingId: input.bookingId,
            message: `Cancellation requested for booking "${booking.clientName}" by ${ctx.user.name}`,
            linkUrl: `/bookings/${input.bookingId}`,
          });
        }
        // Send a single email to the support inbox
        try {
          await sendNotificationEmail({
            triggerKey: "cancellation_request",
            toEmail: "support@thejltgroup.co.uk",
            toName: "JLT Support",
            variables: {
              clientName: booking.clientName,
              agentName: ctx.user.name ?? "Agent",
              reason: input.reason ?? "No reason provided",
              bookingId: String(input.bookingId),
            },
            bookingId: input.bookingId,
          });
        } catch (_) {
          // Non-fatal — in-app notifications already sent
        }
        return { success: true, cancellationId };
      }),
    all: adminProcedure.query(async () => getAllCancellations()),
    byBooking: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertFormalBookingAccess(ctx, booking);
        return getCancellationsByBooking(input.bookingId);
      }),
    markActioned: adminProcedure
      .input(
        z.object({
          cancellationId: z.number(),
          moveToCancelled: z.boolean().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const db = await import("./db").then(m => m.getDb());
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { cancellations: cancellationsTable } = await import(
          "../drizzle/schema"
        );
        const { eq } = await import("drizzle-orm");
        // Fetch the cancellation to get bookingId
        const [cancellation] = await db
          .select()
          .from(cancellationsTable)
          .where(eq(cancellationsTable.id, input.cancellationId));
        if (!cancellation) throw new TRPCError({ code: "NOT_FOUND" });
        await db
          .update(cancellationsTable)
          .set({
            status: "actioned",
            processedById: ctx.user.id,
            processedAt: new Date(),
          })
          .where(eq(cancellationsTable.id, input.cancellationId));
        // Optionally move the booking to the Cancelled stage
        if (input.moveToCancelled) {
          await updateBookingStage(
            cancellation.bookingId,
            "Cancelled",
            ctx.user.id
          );
          // Notify the agent
          const booking = await getBookingById(cancellation.bookingId);
          if (booking) {
            const agent = await getUserById(booking.agentId);
            if (agent?.email) {
              await sendNotificationEmail({
                triggerKey: "cancelled",
                toEmail: agent.email,
                toName: agent.name ?? "Agent",
                variables: { clientName: booking.clientName },
                bookingId: booking.id,
              });
            }
            await createInAppNotification({
              userId: booking.agentId,
              bookingId: booking.id,
              message: `Your booking "${booking.clientName}" has been marked as Cancelled.`,
              linkUrl: `/bookings/${booking.id}`,
            });
            await createNote({
              bookingId: booking.id,
              authorId: ctx.user.id,
              content: `[System] Booking moved to Cancelled stage by ${ctx.user.name ?? "Admin"} after cancellation request was actioned.`,
              isInternal: true,
            });
          }
        }
        return { success: true };
      }),
  }),

  // ── Refunds ───────────────────────────────────────────────────────────────
  refunds: router({
    submit: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          refundType: z.enum(["supplier", "customer", "both"]),
          supplierCount: z.number().min(0),
          amountToClient: z.number().optional(),
          refundReason: z.string().min(1),
          clientBankName: z.string().optional(),
          clientSortCode: z.string().optional(),
          clientAccountNumber: z.string().optional(),
          stepsTaken: z.string().min(1),
          suppliers: z.array(
            z.object({ supplierName: z.string(), amountDue: z.number() })
          ),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertFormalBookingAccess(ctx, booking, "operate");
        const refundId = await withFormalBookingWrite(
          ctx,
          input.bookingId,
          async (writer, scope) => {
            const current = await getBookingById(input.bookingId, writer);
            if (!current) throw new TRPCError({ code: "NOT_FOUND" });
            await assertFormalBookingAccess(ctx, current, "operate");
            const requestId = await createRefund(
              {
                ...input,
                agentId: current.agentId,
                clientBankName:
                  encryptOptional(input.clientBankName) ?? undefined,
                clientSortCode:
                  encryptOptional(input.clientSortCode) ?? undefined,
                clientAccountNumber:
                  encryptOptional(input.clientAccountNumber) ?? undefined,
              },
              writer
            );
            await createNote(
              {
                bookingId: input.bookingId,
                authorId: ctx.user.id,
                content: `[System] Refund request #${requestId} submitted by ${ctx.user.name ?? "Agent"} (type: ${input.refundType}, reason: ${input.refundReason.slice(0, 80)}).`,
                isInternal: false,
              },
              writer
            );
            return requestId;
          }
        );
        // Notify admins in-app + email support@ for workflow events
        const allUsers = await getAllUsers();
        const admins = allUsers.filter(
          u => u.role === "admin" || u.role === "super_admin"
        );
        for (const admin of admins) {
          await createInAppNotification({
            userId: admin.id,
            bookingId: input.bookingId,
            message: `Refund request submitted for booking "${booking.clientName}" by ${ctx.user.name}`,
          });
        }
        // Send confirmation email to the agent with refund process information
        try {
          const supplierList =
            input.suppliers.length > 0
              ? input.suppliers
                  .map(
                    s =>
                      `<li><strong>${s.supplierName}</strong> — £${Number(s.amountDue).toFixed(2)}</li>`
                  )
                  .join("")
              : "";
          const supplierSection = supplierList
            ? `<p><strong>Suppliers to contact for refund:</strong></p><ul>${supplierList}</ul>`
            : "";
          // Load the editable notification template (falls back to hardcoded default)
          const refundTemplate = await getNotificationTemplate(
            "refund_confirmation"
          );
          const defaultSubject = `Refund Request Submitted — ${booking.clientName} (Booking #${input.bookingId})`;
          const defaultBody = `
              <p>Hi ${ctx.user.name ?? "there"},</p>
              <p>Your refund request for <strong>${booking.clientName}</strong> (Booking #${input.bookingId}) has been successfully submitted. Here's what happens next:</p>
              <hr style="margin:16px 0;border:none;border-top:1px solid #e5e7eb;" />
              <h3 style="margin:0 0 8px;">Your Responsibilities</h3>
              <ul>
                <li><strong>You must initiate the refund directly with the supplier</strong> (where applicable). JLT cannot do this on your behalf.</li>
                <li>You are responsible for chasing the supplier until the refund is received.</li>
                <li>Keep a record of all correspondence with the supplier — you may need to provide this to JLT.</li>
              </ul>
              ${supplierSection}
              <hr style="margin:16px 0;border:none;border-top:1px solid #e5e7eb;" />
              <h3 style="margin:0 0 8px;">Timelines</h3>
              <ul>
                <li>Supplier refunds typically take <strong>4–12 weeks</strong> depending on the supplier's own processes.</li>
                <li>Once the supplier refund is confirmed, JLT will process the client refund within <strong>5 working days</strong>.</li>
                <li>Bank transfers to clients are processed on Tuesdays and Thursdays.</li>
              </ul>
              <hr style="margin:16px 0;border:none;border-top:1px solid #e5e7eb;" />
              <h3 style="margin:0 0 8px;">What JLT Will Do</h3>
              <ul>
                <li>Your refund request has been added to our pipeline and will be reviewed by the team.</li>
                <li>We will support you throughout the process and keep you updated on progress.</li>
                <li>If we need any further information from you, we will be in touch.</li>
              </ul>
              <p style="margin-top:16px;">If you have any questions, please contact the JLT support team.</p>
            `;
          await sendDirectEmail({
            toEmail: ctx.user.email ?? "",
            toName: ctx.user.name ?? "Agent",
            subject: refundTemplate
              ? refundTemplate.subject
                  .replace("{{clientName}}", booking.clientName ?? "")
                  .replace("{{bookingId}}", String(input.bookingId))
              : defaultSubject,
            userId: ctx.user.id,
            triggerKey: `refund_confirmation_${refundId}`,
            injectPortalFooter: true,
            bookingId: input.bookingId,
            html: refundTemplate
              ? refundTemplate.bodyHtml
                  .replace("{{agentName}}", ctx.user.name ?? "there")
                  .replace("{{clientName}}", booking.clientName ?? "")
                  .replace("{{bookingId}}", String(input.bookingId))
                  .replace("{{supplierSection}}", supplierSection)
              : defaultBody,
          });
        } catch (emailErr) {
          console.error(
            "[Refund] Failed to send confirmation email to agent:",
            emailErr
          );
          // Non-fatal — refund was still created successfully
        }
        return { success: true, refundId };
      }),
    byBooking: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertFormalBookingAccess(ctx, booking);
        const refundRows = await getRefundsByBooking(input.bookingId);
        const allUsers = await getAllUsers();
        const userMap = new Map(allUsers.map(u => [u.id, u]));
        return refundRows.map(r => ({
          // Only expose bank details to admins
          ...r,
          clientBankName:
            ctx.user.role !== "agent"
              ? decryptOptional(r.clientBankName)
              : undefined,
          clientSortCode:
            ctx.user.role !== "agent"
              ? decryptOptional(r.clientSortCode)
              : undefined,
          clientAccountNumber:
            ctx.user.role !== "agent"
              ? decryptOptional(r.clientAccountNumber)
              : undefined,
          expectedRefundDate:
            ctx.user.role !== "agent" ? r.expectedRefundDate : undefined,
          assignedToName: r.assignedToId
            ? (userMap.get(r.assignedToId)?.name ?? null)
            : null,
        }));
      }),
    byBookingAdmin: adminProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input }) => {
        const refundRows = await getRefundsByBooking(input.bookingId);
        // Decrypt bank details for admin
        return refundRows.map(r => ({
          ...r,
          clientBankName: decryptOptional(r.clientBankName),
          clientSortCode: decryptOptional(r.clientSortCode),
          clientAccountNumber: decryptOptional(r.clientAccountNumber),
        }));
      }),
    all: adminProcedure.query(async () => {
      const refunds = await getAllRefunds();
      // getAllRefunds already retrieves booking information in a single batch.
      // Re-reading every booking here makes the board slow enough to time out on
      // a larger refund history, which then looks like an empty pipeline client-side.
      // Bank details are unnecessary for the list and decrypting every stored
      // value adds several seconds to the request. They remain available to an
      // admin through byBookingAdmin when viewing an individual refund.
      return refunds;
    }),
    updatePipeline: adminProcedure
      .input(
        z.object({
          refundId: z.number(),
          pipelineStage: z
            .enum([
              "New Refund Request",
              "Query",
              "Acknowledged by Supplier",
              "Refund Sent to PTS",
              "Refund Received in JLT",
              "Refund Processed",
            ])
            .optional(),
          assignedToId: z.number().nullable().optional(),
          expectedRefundDate: z.date().nullable().optional(),
          queryMessage: z.string().optional(), // message to send to agent when moving to Query
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { refundId, queryMessage, ...data } = input;
        const updated = await updateRefundPipeline(refundId, data as any);
        // System audit note if stage changed
        if (data.pipelineStage && updated?.bookingId) {
          await createNote({
            bookingId: updated.bookingId,
            authorId: ctx.user.id,
            content: `[System] Refund stage moved to "${data.pipelineStage}" by ${ctx.user.name ?? "Admin"}.`,
            isInternal: true,
          });
          // Notify agent
          const booking = await getBookingById(updated.bookingId);
          if (booking) {
            if (data.pipelineStage === "Query" && queryMessage) {
              // Send query message to agent via in-app notification and email
              await createInAppNotification({
                userId: booking.agentId,
                bookingId: booking.id,
                message: `Query on your refund for "${booking.clientName}": ${queryMessage}`,
                linkUrl: `/bookings/${booking.id}`,
              });
              // Also send email to agent
              const agent = await getUserById(booking.agentId);
              if (agent?.email) {
                await sendNotificationEmail({
                  triggerKey: "refund_query",
                  toEmail: agent.email,
                  toName: agent.name ?? "Agent",
                  bookingId: booking.id,
                  variables: {
                    clientName: booking.clientName ?? "your client",
                    ptsRef: booking.ptsRef ?? "",
                    queryMessage,
                    adminName: ctx.user.name ?? "Admin",
                    bookingUrl: `/bookings/${booking.id}`,
                  },
                });
              }
              // Add the query message as a shared note on the booking (visible to agent in Messages tab)
              await createNote({
                bookingId: booking.id,
                authorId: ctx.user.id,
                content: `[Refund Query] ${queryMessage}`,
                isInternal: false,
              });
            } else {
              const stageMessages: Record<string, string> = {
                "Acknowledged by Supplier": `Your refund request for "${booking.clientName}" has been acknowledged by the supplier`,
                "Refund Sent to PTS": `Your refund for "${booking.clientName}" has been sent to PTS`,
                "Refund Received in JLT": `Your refund for "${booking.clientName}" has been received by JLT`,
                "Refund Processed": `Your refund for "${booking.clientName}" has been fully processed`,
              };
              const msg = stageMessages[data.pipelineStage];
              if (msg) {
                await createInAppNotification({
                  userId: booking.agentId,
                  bookingId: booking.id,
                  message: msg,
                  linkUrl: `/bookings/${booking.id}`,
                });
              }
            }
          }
        }
        if (data.expectedRefundDate !== undefined && updated?.bookingId) {
          const expectedDateLabel = data.expectedRefundDate
            ? new Intl.DateTimeFormat("en-GB", {
                timeZone: "Europe/London",
                day: "numeric",
                month: "long",
                year: "numeric",
              }).format(data.expectedRefundDate)
            : "cleared";
          await createNote({
            bookingId: updated.bookingId,
            authorId: ctx.user.id,
            content: `[System] Expected refund date ${data.expectedRefundDate ? `set to ${expectedDateLabel}` : expectedDateLabel} by ${ctx.user.name ?? "Admin"}.`,
            isInternal: true,
          });
        }
        if (data.assignedToId && updated?.bookingId) {
          const booking = await getBookingById(updated.bookingId);
          if (booking) {
            const assignee = await getUserById(data.assignedToId);
            await createInAppNotification({
              userId: booking.agentId,
              bookingId: booking.id,
              message: `Your refund request for "${booking.clientName}" has been assigned to ${assignee?.name ?? "an admin"} and is being reviewed`,
              linkUrl: `/bookings/${booking.id}`,
            });
          }
        }
        return updated;
      }),
    delete: adminProcedure
      .input(z.object({ refundId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        // Fetch refund first so we can log which booking it belonged to
        const allRefunds = await getAllRefunds();
        const refund = allRefunds.find((r: any) => r.id === input.refundId);
        if (!refund)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Refund not found",
          });
        await deleteRefundById(input.refundId);
        // Audit note on the booking
        if (refund.bookingId) {
          await createNote({
            bookingId: refund.bookingId,
            authorId: ctx.user.id,
            content: `[System] Refund deleted by ${ctx.user.name ?? "Admin"}.`,
            isInternal: true,
          });
        }
        return { success: true };
      }),
  }),
  // ── Commission Due ────────────────────────────────────────────────────────
  commissionDue: router({
    ...commissionPrecheckProcedures,
    forecast: adminProcedure
      .input(
        z
          .object({
            startDate: z
              .string()
              .refine(
                value => Boolean(parseForecastCalendarDate(value)),
                "Choose a valid start date"
              ),
            endDate: z
              .string()
              .refine(
                value => Boolean(parseForecastCalendarDate(value)),
                "Choose a valid end date"
              ),
            groupBy: z.enum(["week", "month"]),
          })
          .refine(value => {
            const start = parseForecastCalendarDate(value.startDate);
            const end = parseForecastCalendarDate(value.endDate);
            return Boolean(
              start &&
                end &&
                end >= start &&
                end.getTime() - start.getTime() < 730 * 86400000
            );
          }, "Choose an ordered date range of up to 730 days")
      )
      .query(async ({ input }) => {
        try {
          return await getCommissionWorkloadForecast(input);
        } catch {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message:
              "Commission forecast could not be loaded. No complete forecast is shown; please retry.",
          });
        }
      }),
    list: adminProcedure.query(async () => {
      const dueBookings = await getCommissionDueBookings();
      const allUsers = await getAllUsers();
      const userMap = new Map(allUsers.map(u => [u.id, u]));

      // Fetch outstanding refunds and amendments for these bookings
      const bookingIds = dueBookings.map(b => b.id);
      const dueAgentIds = Array.from(new Set(dueBookings.map(b => b.agentId)));
      const outstandingRefundBookingIds = new Set<number>();
      const outstandingAmendmentBookingIds = new Set<number>();
      const outstandingReimbursementBookingIds = new Set<number>();
      const inContractAgentIds = new Set<number>();
      const commissionClaimByBookingId = new Map<number, any>();
      const orbitFinancialSnapshotByBookingId = new Map<number, any>();
      if (dueAgentIds.length > 0) {
        const { getDb } = await import("./db");
        const db = await getDb();
        if (db) {
          const { agentCrmProfiles } = await import("../drizzle/schema");
          const { and, eq, inArray } = await import("drizzle-orm");
          const inContractProfiles = await db
            .select({ userId: agentCrmProfiles.userId })
            .from(agentCrmProfiles)
            .where(
              and(
                inArray(agentCrmProfiles.userId, dueAgentIds),
                eq(agentCrmProfiles.inContract, true)
              )
            );
          for (const profile of inContractProfiles)
            inContractAgentIds.add(profile.userId);
        }
      }
      if (bookingIds.length > 0) {
        const { getDb } = await import("./db");
        const db = await getDb();
        if (db) {
          const {
            refunds: refundsTable,
            amendments: amendmentsTable,
            reimbursementItems,
            commissionClaims,
            orbitFinancialSnapshots,
          } = await import("../drizzle/schema");
          const { inArray, and, ne } = await import("drizzle-orm");
          const outstandingRefunds = await db
            .select({ bookingId: refundsTable.bookingId })
            .from(refundsTable)
            .where(
              and(
                inArray(refundsTable.bookingId, bookingIds),
                ne(refundsTable.status, "completed")
              )
            );
          for (const r of outstandingRefunds)
            outstandingRefundBookingIds.add(r.bookingId);
          const outstandingAmendments = await db
            .select({ bookingId: amendmentsTable.bookingId })
            .from(amendmentsTable)
            .where(
              and(
                inArray(amendmentsTable.bookingId, bookingIds),
                ne(amendmentsTable.status, "actioned"),
                ne(amendmentsTable.status, "rejected")
              )
            );
          for (const a of outstandingAmendments)
            outstandingAmendmentBookingIds.add(a.bookingId);
          const outstandingReimbursements = await db
            .select({ bookingId: reimbursementItems.bookingId })
            .from(reimbursementItems)
            .where(
              and(
                inArray(reimbursementItems.bookingId, bookingIds),
                inArray(reimbursementItems.status, [
                  "pending",
                  "awaiting_agent",
                ])
              )
            );
          for (const reimbursement of outstandingReimbursements)
            outstandingReimbursementBookingIds.add(reimbursement.bookingId);
          const commissionClaimsForDueBookings = await db
            .select()
            .from(commissionClaims)
            .where(inArray(commissionClaims.bookingId, bookingIds));
          for (const claim of commissionClaimsForDueBookings) {
            commissionClaimByBookingId.set(claim.bookingId, claim);
          }
          const orbitFinancialSnapshotsForDueBookings = await db
            .select()
            .from(orbitFinancialSnapshots)
            .where(inArray(orbitFinancialSnapshots.bookingId, bookingIds));
          for (const snapshot of orbitFinancialSnapshotsForDueBookings) {
            orbitFinancialSnapshotByBookingId.set(snapshot.bookingId, snapshot);
          }
        }
      }

      return dueBookings.map(b => ({
        ...b,
        agentName: userMap.get(b.agentId)?.name ?? "Unknown",
        agentEmail: userMap.get(b.agentId)?.email ?? "",
        inContract: inContractAgentIds.has(b.agentId),
        inContractHold:
          inContractAgentIds.has(b.agentId) &&
          !hasBookingDeparturePassed(b.departureDate),
        hasOutstandingRefund: outstandingRefundBookingIds.has(b.id),
        hasOutstandingAmendment: outstandingAmendmentBookingIds.has(b.id),
        hasOutstandingReimbursement: outstandingReimbursementBookingIds.has(
          b.id
        ),
        commissionClaim: commissionClaimByBookingId.get(b.id) ?? null,
        orbitFinancialSnapshot:
          orbitFinancialSnapshotByBookingId.get(b.id) ?? null,
      }));
    }),
    // Previously approved files are monitored separately from action-required
    // Commission Due review work. This endpoint is strictly read-only.
    agentReadyUnclaimed: adminProcedure.query(async () => {
      const bookings = await getAgentReadyUnclaimedBookings();
      const allUsers = await getAllUsers();
      const userMap = new Map(allUsers.map(user => [user.id, user]));
      return bookings.map(booking => {
        const agent = userMap.get(booking.agentId);
        return {
          ...booking,
          agentName: agent?.name ?? "Unknown",
          agentEmail: agent?.email ?? "",
          agentPortalStatus: agent?.portalStatus ?? null,
          agentCanReceiveReminder: isEligibleCommissionReminderAgent(agent),
        };
      });
    }),
    // Each agent receives one consolidated email for every currently unclaimed
    // booking. The helper re-reads the live list rather than accepting booking
    // IDs from the browser, so claims submitted in the meantime are never chased.
    sendAgentReadyUnclaimedReminders: adminProcedure.mutation(async () => {
      return sendAgentReadyCommissionReminders();
    }),
    requestTopUp: adminProcedure
      .input(
        z
          .object({
            bookingId: z.number(),
            amountPence: z.number().int().positive(),
            note: z.string().optional(),
            agentReadyUnclaimedOnly: z.literal(true).optional(),
            expectedAgentId: z.number().int().positive().optional(),
          })
          .refine(
            input =>
              !input.agentReadyUnclaimedOnly ||
              input.expectedAgentId !== undefined,
            {
              message: "Refresh the file before requesting a top-up.",
            }
          )
      )
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const allUsers = await getAllUsers();
        const agent = allUsers.find(u => u.id === booking.agentId);
        if (!agent)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Agent not found",
          });
        const amountFormatted = `£${(input.amountPence / 100).toFixed(2)}`;
        // Find or create a commission claim for this booking
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { commissionClaims: claimsTable } = await import(
          "../drizzle/schema"
        );
        const { eq } = await import("drizzle-orm");
        let claim: Awaited<ReturnType<typeof getCommissionClaimByBooking>>;
        if (input.agentReadyUnclaimedOnly) {
          const { createAgentReadyTopUp } = await import(
            "./commission-agent-ready-actions"
          );
          claim = await createAgentReadyTopUp({
            bookingId: input.bookingId,
            expectedAgentId: input.expectedAgentId!,
            actorId: ctx.user.id,
            amountPence: input.amountPence,
            note: input.note,
          });
        } else {
          const allClaims = await getAllCommissionClaims();
          claim = allClaims.find(
            c => c.bookingId === input.bookingId && c.status !== "paid"
          );
          if (!claim) {
            // Create a new claim — status will be set to top_up_required immediately after
            const { createCommissionClaim } = await import("./db");
            await createCommissionClaim(
              input.bookingId,
              booking.agentId,
              "other"
            );
            const freshClaims = await getAllCommissionClaims();
            claim =
              freshClaims.find(
                c => c.bookingId === input.bookingId && c.status !== "paid"
              ) ?? undefined;
          }
        }
        if (!claim)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Could not create claim",
          });
        // Move directly to the distinct Top-Up Required queue. This deliberately
        // does not change finalSupplierPaymentDate: a file in minus must not be
        // artificially deferred in the normal payment-date workflow.
        const now = new Date();
        if (!input.agentReadyUnclaimedOnly) {
          await db
            .update(claimsTable)
            .set({
              status: "top_up_required",
              topUpAmountPence: input.amountPence,
              topUpNote: input.note?.trim() || null,
              topUpRequestedAt: now,
              topUpRequestedById: ctx.user.id,
              topUpNotifiedAt: null,
            })
            .where(eq(claimsTable.id, (claim as any).id));
        }
        // Add visible note on booking
        const noteContent = input.note
          ? `[System] Top-up of ${amountFormatted} requested by ${ctx.user.name ?? "Admin"}. Note: ${input.note}`
          : `[System] Top-up of ${amountFormatted} requested by ${ctx.user.name ?? "Admin"}. File is in minus — agent needs to top up their account.`;
        await createNote({
          bookingId: input.bookingId,
          authorId: ctx.user.id,
          content: noteContent,
          isInternal: false,
        });
        // In-app notification to agent
        await createInAppNotification({
          userId: agent.id,
          bookingId: input.bookingId,
          message: `Action required: Your file for booking "${booking.clientName}" is in minus. Please top up your account by ${amountFormatted} and notify us when done.`,
          linkUrl: `/my-files-in-minus`,
        });
        // Email to agent
        const topUpEmailText = (value: string) =>
          input.agentReadyUnclaimedOnly
            ? value
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;")
                .replace(/'/g, "&#39;")
            : value;
        if (
          agent.email &&
          (!input.agentReadyUnclaimedOnly ||
            isEligibleCommissionReminderAgent(agent))
        ) {
          const emailResult = await sendDirectEmail({
            toEmail: agent.email,
            toName: agent.name ?? "Agent",
            subject: `Action Required — File in Minus: ${booking.clientName} (Orbit ref: ${bookingOrbitReference(booking) ?? "not recorded"}; Booking #${booking.id})`,
            html: `<p>Hi ${topUpEmailText(agent.name ?? "there")},</p>
<p>Your commission file for booking <strong>${topUpEmailText(booking.clientName)} (#${booking.id})</strong> is currently in minus.</p>
<p>Please top up your account by <strong>${amountFormatted}</strong> and then notify us via your portal dashboard once done.</p>
${orbitReferenceEmailParagraph(booking, true)}
${input.note ? `<p><strong>Note from JLT:</strong> ${topUpEmailText(input.note).replace(/\n/g, "<br/>")}</p>` : ""}
<p style="margin-top:20px;padding:14px 18px;background:#f0fffe;border-top:3px solid #02E6D2;border-radius:6px;"><a href="https://portal.thejltgroup.co.uk/my-files-in-minus" style="display:inline-block;background:#02E6D2;color:#1a1a2e;padding:10px 22px;border-radius:6px;text-decoration:none;font-weight:700;">View My Files in Minus &rarr;</a></p>`,
            userId: agent.id,
            triggerKey: "commission_top_up_initial",
          });
          if (emailResult.success) {
            await db
              .update(claimsTable)
              .set({ topUpNotifiedAt: now })
              .where(eq(claimsTable.id, (claim as any).id));
          }
        }
        return { success: true };
      }),

    adminClaimAgentReady: adminProcedure
      .input(
        z.object({
          bookingId: z.number().int().positive(),
          expectedAgentId: z.number().int().positive(),
          vatAmount: z
            .number()
            .finite()
            .min(0)
            .max(99999999.99)
            .refine(
              value => Number(value.toFixed(2)) === value,
              "Enter VAT with at most two decimal places."
            )
            .nullable(),
          bookingCompleteConfirmed: z.literal(true),
          hasKeyTransferSupplier: z.boolean(),
          confirmOutstandingActions: z.literal(true),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Booking not found.",
          });
        if (
          booking.agentId !== input.expectedAgentId ||
          booking.currentStage !== "Commission Claimable"
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "The file or agent has changed. Refresh the queue before claiming.",
          });
        }
        await assertAgentCanProgressCommission(
          booking.agentId,
          booking.departureDate
        );
        await requireOutstandingActionsConfirmation(
          booking.id,
          input.confirmOutstandingActions
        );
        const { createAgentReadyAdminClaim } = await import(
          "./commission-agent-ready-actions"
        );
        const claim = await createAgentReadyAdminClaim({
          bookingId: booking.id,
          expectedAgentId: input.expectedAgentId,
          actorId: ctx.user.id,
          vatAmount: input.vatAmount,
          hasKeyTransferSupplier: input.hasKeyTransferSupplier,
          bookingCompleteConfirmed: true,
        });
        // Existing Orbit status sync only; this is not payment processing or email.
        void import("./orbit-sync")
          .then(({ pushClaimStatusToOrbit }) =>
            pushClaimStatusToOrbit(booking.id)
          )
          .catch(() => {});
        return claim;
      }),

    sendShortFundsMessage: adminProcedure
      .input(
        z.object({
          bookingId: z.number(),
          message: z.string().min(1),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const allUsers = await getAllUsers();
        const agent = allUsers.find(u => u.id === booking.agentId);
        if (!agent)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Agent not found",
          });
        // Post as a visible note on the booking (agent can see it)
        await createNote({
          bookingId: input.bookingId,
          authorId: ctx.user.id,
          content: input.message,
          isInternal: false,
        });
        // Send in-app notification to the agent
        await createInAppNotification({
          userId: agent.id,
          bookingId: input.bookingId,
          message: `Action required on booking #${input.bookingId} (${booking.clientName}): ${input.message.slice(0, 120)}${input.message.length > 120 ? "..." : ""}`,
          linkUrl: `/bookings/${input.bookingId}`,
        });
        // Send email to agent
        if (agent.email) {
          await sendDirectEmail({
            toEmail: agent.email,
            toName: agent.name ?? "Agent",
            userId: agent.id,
            subject: `Action required — Booking #${input.bookingId} (${booking.clientName})`,
            html: `<p>Hi ${agent.name ?? "there"},</p>
<p>${input.message.replace(/\n/g, "<br/>")}</p>
<p style="margin-top:20px;padding:14px 18px;background:#f0fffe;border-top:3px solid #02E6D2;border-radius:6px;"><strong>&#128274; Please reply in the portal — not by email.</strong><br/>All communication should be kept inside the portal so nothing gets missed.<br/><a href="https://portal.thejltgroup.co.uk/bookings/${input.bookingId}" style="display:inline-block;margin-top:10px;background:#02E6D2;color:#1a1a2e;padding:10px 22px;border-radius:6px;text-decoration:none;font-weight:700;">Open in Portal &rarr;</a></p>`,
          });
        }
        return { success: true };
      }),
  }),

  // ── Notifications ─────────────────────────────────────────────────────────
  notifications: router({
    myNotifications: protectedProcedure.query(async ({ ctx }) => {
      return getInAppNotifications(ctx.user.id);
    }),
    unreadCount: protectedProcedure.query(async ({ ctx }) => {
      return getUnreadNotificationCount(ctx.user.id);
    }),
    markRead: protectedProcedure.mutation(async ({ ctx }) => {
      await markNotificationsRead(ctx.user.id);
      return { success: true };
    }),
    templates: router({
      list: adminProcedure.query(async () =>
        (await getNotificationTemplates()).map(
          normaliseBookingReferenceTemplate
        )
      ),
      update: superAdminProcedure
        .input(
          z.object({
            triggerKey: z.string(),
            label: z.string(),
            subject: z.string(),
            bodyHtml: z.string(),
            recipientType: z.enum(["agent", "admin", "both"]),
          })
        )
        .mutation(async ({ input, ctx }) => {
          await upsertNotificationTemplate({
            ...normaliseBookingReferenceTemplate(input),
            updatedById: ctx.user.id,
          });
          return { success: true };
        }),
    }),
  }),

  // ── Commission Claims ──────────────────────────────────────────────────────
  commissionClaims: router({
    // Agent: claim commission on a claimable booking
    claim: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          bookingType: z
            .enum(["lapland", "cruise", "disney", "other"])
            .default("other"),
          grossAmount: z
            .number()
            .min(0, {
              message:
                "Enter the expected gross commission amount, or £0 where no commission is due",
            }),
          bookingCompleteConfirmed: z.boolean().refine(value => value, {
            message:
              "Confirm that the booking is complete before claiming commission",
          }),
          hasKeyTransferSupplier: z.boolean(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const ownIdentity = await getOwnAgentIdentity(ctx.user);
        if (
          ownIdentity.linkedOwner &&
          !ownIdentity.ownerIds.includes(booking.agentId)
        ) {
          throw new TRPCError({ code: "FORBIDDEN" });
        }
        if (ctx.user.role === "agent" && booking.agentId !== ctx.user.id) {
          throw new TRPCError({ code: "FORBIDDEN" });
        }
        if (booking.currentStage !== "Commission Claimable") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Booking is not in Commission Claimable stage",
          });
        }

        if (
          (booking as any).commissionPreAuthorised &&
          !isPreAuthorisedCommissionEligibleAfterDeparture(
            (booking as any).departureDate,
            new Date()
          )
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Pre-authorised commission can only be claimed seven full days after the departure date.",
          });
        }

        // ── 12-week departure rule ──────────────────────────────────────────────
        // Agents cannot claim commission if departure is more than 12 weeks away.
        const TWELVE_WEEKS_MS = 12 * 7 * 24 * 60 * 60 * 1000;
        const depDate = booking.departureDate
          ? new Date(booking.departureDate)
          : null;
        if (depDate && depDate.getTime() - Date.now() > TWELVE_WEEKS_MS) {
          const weeksLeft = Math.ceil(
            (depDate.getTime() - Date.now()) / (7 * 24 * 60 * 60 * 1000)
          );
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Commission cannot be claimed more than 12 weeks before departure. This booking departs in approximately ${weeksLeft} weeks (${depDate.toLocaleDateString("en-GB")}). Please try again closer to the departure date.`,
          });
        }

        // ── Notice-period routing ───────────────────────────────────────────────
        // Claims from agents in notice are held separately — they cannot receive
        // commission until after their clients have departed.
        const claimOwner =
          ownIdentity.linkedOwner &&
          booking.agentId === ownIdentity.linkedOwner.id
            ? ownIdentity.linkedOwner
            : ctx.user;
        const agentInNotice = claimOwner.portalStatus === "in_notice";
        const claimStatus = agentInNotice ? "notice_hold" : "processing";

        const claimNow = new Date();
        const claimAgentId = ownIdentity.linkedOwner
          ? booking.agentId
          : ctx.user.id;
        const { createUnclaimedAgentCommissionClaim } = await import(
          "./commission-agent-ready-actions"
        );
        const claim = await createUnclaimedAgentCommissionClaim({
          bookingId: input.bookingId,
          expectedAgentId: claimAgentId,
          bookingType: input.bookingType,
          grossAmount: input.grossAmount,
          initialStatus: claimStatus,
          bookingCompleteConfirmedAt: claimNow,
          hasKeyTransferSupplier: input.hasKeyTransferSupplier,
        });
        // A competing claim rejects before this continuation; VAT is inherited
        // from the helper's freshly locked booking, never the preflight snapshot.
        import("./orbit-sync")
          .then(({ pushClaimStatusToOrbit }) =>
            pushClaimStatusToOrbit(booking.id)
          )
          .catch(() => {});
        // Sync the booking's expectedCommission with the gross amount the agent declared
        await updateBookingAdminFields(input.bookingId, {
          expectedCommission: input.grossAmount,
        });
        // Move booking to Commission Claimed
        await updateBookingStage(
          input.bookingId,
          "Commission Claimed",
          ctx.user.id
        );
        // System audit note
        await createNote({
          bookingId: input.bookingId,
          authorId: ctx.user.id,
          content: `[System] Commission claimed by ${ctx.user.name ?? "Agent"}.`,
          isInternal: false,
        });
        await createNote({
          bookingId: input.bookingId,
          authorId: ctx.user.id,
          content: `[Commission claim audit] ${ctx.user.name ?? "Agent"} confirmed the booking is complete with no further amendments, reimbursements, or refunds due. Suntransfers, Transferz, or Holiday Extras: ${input.hasKeyTransferSupplier ? "Yes — confirm the relevant suppliers are on PTS and paid where required." : "No"}.`,
          isInternal: true,
        });
        // Notify admins
        const allUsers = await getAllUsers();
        const admins = allUsers.filter(
          u => u.role === "admin" || u.role === "super_admin"
        );
        for (const admin of admins) {
          await createInAppNotification({
            userId: admin.id,
            bookingId: input.bookingId,
            message: `Commission claimed by ${ctx.user.name} for booking "${booking.clientName}"`,
            linkUrl: `/bookings/${input.bookingId}`,
          });
        }
        return claim;
      }),

    byBooking: adminProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(
        async ({ input }) =>
          getCommissionClaimByBooking(input.bookingId) ?? null
      ),

    // Admin: backfill a legacy commission which was paid before the Portal had
    // a commission claim record. This is separate from the normal payment-run
    // flow and deliberately does not contact the agent.
    recordHistoricalPaid: adminProcedure
      .input(
        z.object({
          bookingId: z.number(),
          grossAmount: z.number().finite().min(0).max(1_000_000),
          vatAmount: z.number().finite().min(0).max(1_000_000).nullable(),
          paidAt: z.coerce.date(),
          sourceNote: z.string().trim().min(3).max(1_000),
        })
      )
      .mutation(async ({ input, ctx }) => {
        if (input.paidAt.getTime() > Date.now()) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "The historical payment date cannot be in the future.",
          });
        }
        const booking = await getBookingById(input.bookingId);
        if (!booking)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Booking not found",
          });
        const existingClaim = await getCommissionClaimByBooking(
          input.bookingId
        );
        if (
          existingClaim &&
          !canReconcileHistoricalCommissionClaim(existingClaim)
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "This booking already has a commission claim. Use Commission Management for its existing financial history.",
          });
        }

        const paymentDateLabel = input.paidAt.toLocaleDateString("en-GB", {
          day: "2-digit",
          month: "short",
          year: "numeric",
          timeZone: "UTC",
        });
        const auditNote = `[Historical commission payment] ${ctx.user.name ?? "Admin"} recorded £${input.grossAmount.toFixed(2)} as paid outside the Portal on ${paymentDateLabel}.${input.vatAmount === null ? " No VAT amount recorded." : ` VAT recorded: £${input.vatAmount.toFixed(2)}.`} Source / note: ${input.sourceNote}`;
        let claim;
        try {
          claim = await recordHistoricalCommissionPaid({
            bookingId: booking.id,
            agentId: booking.agentId,
            grossAmount: input.grossAmount,
            vatAmount: input.vatAmount,
            paidAt: input.paidAt,
            recordedById: ctx.user.id,
            auditNote,
          });
        } catch (error: any) {
          if (
            error?.code === "ER_DUP_ENTRY" ||
            /commission claim already exists/i.test(error?.message ?? "")
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "This booking already has a financial commission claim. Refresh the booking before making another change.",
            });
          }
          throw error;
        }
        void pushClaimStatusToOrbit(booking.id);
        return claim;
      }),

    // Agent: get own commission claims with booking info
    myCommissions: protectedProcedure.query(async ({ ctx }) => {
      const ownerIds = await getOwnAgentOwnerIds(ctx.user);
      const agentBookings = ownBookingsNewestFirst(
        (await Promise.all(ownerIds.map(id => getBookingsByAgent(id)))).flat()
      );
      const claims = (
        await Promise.all(ownerIds.map(id => getCommissionClaimsByAgent(id)))
      ).flat();
      const claimMap = new Map(claims.map(c => [c.bookingId, c]));
      return agentBookings.map(b => ({
        ...b,
        claim: claimMap.get(b.id) ?? null,
      }));
    }),
    // Agent: earnings summary for dashboard
    myEarningsSummary: protectedProcedure.query(async ({ ctx }) => {
      const ownerIds = await getOwnAgentOwnerIds(ctx.user);
      const claims = (
        await Promise.all(ownerIds.map(id => getCommissionClaimsByAgent(id)))
      ).flat();
      const agentBookings = (
        await Promise.all(ownerIds.map(id => getBookingsByAgent(id)))
      ).flat();
      const bookingMap = new Map(agentBookings.map(b => [b.id, b]));
      let paidTotal = 0;
      let awaitingPaymentTotal = 0;
      let processingTotal = 0;
      let claimableTotal = 0;
      let pendingTotal = 0;
      const claimedBookingIds = new Set(claims.map(c => c.bookingId));
      for (const claim of claims) {
        const booking = bookingMap.get(claim.bookingId);
        const amount = Number(booking?.expectedCommission ?? 0);
        if (claim.status === "paid") {
          paidTotal += amount;
        } else if (claim.status === "awaiting_payment") {
          awaitingPaymentTotal += amount;
        } else if (claim.status === "processing") {
          processingTotal += amount;
        }
      }
      // Bookings with no claim record
      for (const b of agentBookings) {
        if (claimedBookingIds.has(b.id) || b.currentStage === "Cancelled")
          continue;
        const amount = Number(b.expectedCommission ?? 0);
        if (!amount) continue;
        if (b.currentStage === "Commission Claimable") {
          claimableTotal += amount;
        } else if (b.currentStage === "Commission Claimed") {
          // Claimed stage but no claim record — treat as paid/processed
          paidTotal += amount;
        } else {
          pendingTotal += amount;
        }
      }
      const grandTotal =
        paidTotal +
        awaitingPaymentTotal +
        processingTotal +
        claimableTotal +
        pendingTotal;
      return {
        paidTotal,
        awaitingPaymentTotal,
        processingTotal,
        claimableTotal,
        pendingTotal,
        grandTotal,
      };
    }),

    // Admin: get all commission claims with booking and agent info
    all: adminProcedure.query(async () => {
      const claims = await getAllCommissionClaims();
      if (claims.length === 0) return [];

      // Scope all supporting reads to the displayed claims. The former use of
      // getAllBookings() also loaded pipeline history for every booking in the
      // portal, which could leave Commission Management loading indefinitely.
      const bookingIds = Array.from(
        new Set(claims.map(claim => claim.bookingId))
      );
      const uniqueAgentIds = Array.from(new Set(claims.map(c => c.agentId)));
      const referencedUserIds = Array.from(
        new Set([
          ...uniqueAgentIds,
          ...claims
            .flatMap(claim => [
              claim.paidById,
              (claim as any).agentPaymentReceivedById,
            ])
            .filter((id): id is number => typeof id === "number"),
        ])
      );
      const bankDetailsMap = new Map<
        number,
        {
          bankAccountName: string | null;
          bankSortCode: string | null;
          bankAccountNumber: string | null;
        }
      >();
      const inContractAgentIds = new Set<number>();
      const membershipArrearsByAgentId = new Map<
        number,
        { consecutiveFailures: number; lastFailedAt: Date | null }
      >();
      const outstandingRefundBookingIds = new Set<number>();
      const outstandingAmendmentBookingIds = new Set<number>();
      const outstandingReimbursementBookingIds = new Set<number>();
      const orbitFinancialSnapshotByBookingId = new Map<number, any>();
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database unavailable",
        });
      const {
        agentCrmProfiles,
        amendments: amendmentsTable,
        bookings: bookingsTable,
        gcPaymentFailures,
        orbitFinancialSnapshots,
        reimbursementItems,
        refunds: refundsTable,
        users: usersTable,
      } = await import("../drizzle/schema");
      const { and, eq, inArray, ne } = await import("drizzle-orm");

      const [
        claimBookings,
        claimUsers,
        profiles,
        membershipFailures,
        outstandingRefunds,
        outstandingAmendments,
        outstandingReimbursements,
        orbitFinancialSnapshotsForClaims,
      ] = await Promise.all([
        db
          .select()
          .from(bookingsTable)
          .where(inArray(bookingsTable.id, bookingIds)),
        referencedUserIds.length > 0
          ? db
              .select()
              .from(usersTable)
              .where(inArray(usersTable.id, referencedUserIds))
          : Promise.resolve([]),
        uniqueAgentIds.length > 0
          ? db
              .select({
                userId: agentCrmProfiles.userId,
                inContract: agentCrmProfiles.inContract,
                bankAccountName: agentCrmProfiles.bankAccountName,
                bankSortCode: agentCrmProfiles.bankSortCode,
                bankAccountNumber: agentCrmProfiles.bankAccountNumber,
              })
              .from(agentCrmProfiles)
              .where(inArray(agentCrmProfiles.userId, uniqueAgentIds))
          : Promise.resolve([]),
        uniqueAgentIds.length > 0
          ? db
              .select({
                userId: gcPaymentFailures.userId,
                consecutiveFailures: gcPaymentFailures.consecutiveFailures,
                lastFailedAt: gcPaymentFailures.lastFailedAt,
              })
              .from(gcPaymentFailures)
              .where(inArray(gcPaymentFailures.userId, uniqueAgentIds))
          : Promise.resolve([]),
        db
          .select({ bookingId: refundsTable.bookingId })
          .from(refundsTable)
          .where(
            and(
              inArray(refundsTable.bookingId, bookingIds),
              ne(refundsTable.status, "completed")
            )
          ),
        db
          .select({ bookingId: amendmentsTable.bookingId })
          .from(amendmentsTable)
          .where(
            and(
              inArray(amendmentsTable.bookingId, bookingIds),
              ne(amendmentsTable.status, "actioned"),
              ne(amendmentsTable.status, "rejected")
            )
          ),
        db
          .select({ bookingId: reimbursementItems.bookingId })
          .from(reimbursementItems)
          .where(
            and(
              inArray(reimbursementItems.bookingId, bookingIds),
              inArray(reimbursementItems.status, ["pending", "awaiting_agent"])
            )
          ),
        db
          .select()
          .from(orbitFinancialSnapshots)
          .where(inArray(orbitFinancialSnapshots.bookingId, bookingIds)),
      ]);

      const bookingMap = new Map(
        claimBookings.map(booking => [booking.id, booking])
      );
      const userMap = new Map(claimUsers.map(user => [user.id, user]));
      const { decryptAgentBankDetails } = await import("./agent-crm-db");
      const decryptedProfiles = await Promise.all(
        profiles.map(async profile => ({
          profile,
          decrypted: await decryptAgentBankDetails(profile as any),
        }))
      );
      for (const { profile, decrypted } of decryptedProfiles) {
        if (profile.inContract) inContractAgentIds.add(profile.userId);
        bankDetailsMap.set(profile.userId, {
          bankAccountName: decrypted.bankAccountName ?? null,
          bankSortCode: decrypted.bankSortCode ?? null,
          bankAccountNumber: decrypted.bankAccountNumber ?? null,
        });
      }
      for (const failure of membershipFailures) {
        if (failure.consecutiveFailures > 0) {
          membershipArrearsByAgentId.set(failure.userId, {
            consecutiveFailures: failure.consecutiveFailures,
            lastFailedAt: failure.lastFailedAt,
          });
        }
      }
      for (const refund of outstandingRefunds)
        outstandingRefundBookingIds.add(refund.bookingId);
      for (const amendment of outstandingAmendments)
        outstandingAmendmentBookingIds.add(amendment.bookingId);
      for (const reimbursement of outstandingReimbursements)
        outstandingReimbursementBookingIds.add(reimbursement.bookingId);
      for (const snapshot of orbitFinancialSnapshotsForClaims) {
        orbitFinancialSnapshotByBookingId.set(snapshot.bookingId, snapshot);
      }

      return claims.map(c => {
        const baseBooking = bookingMap.get(c.bookingId) ?? null;
        const booking = baseBooking
          ? {
              ...baseBooking,
              orbitFinancialSnapshot:
                orbitFinancialSnapshotByBookingId.get(c.bookingId) ?? null,
            }
          : null;
        return {
          ...c,
          // A claim must display only its own recorded VAT. Booking-level VAT is
          // a pre-claim review value and can be edited later, so using it as a
          // fallback made historical claim figures appear incorrectly changed.
          vatAmount: (c as any).vatAmount ?? null,
          agentName: userMap.get(c.agentId)?.name ?? "Unknown",
          agentEmail: userMap.get(c.agentId)?.email ?? "",
          agentPortalStatus:
            (userMap.get(c.agentId) as any)?.portalStatus ?? null,
          inContract: inContractAgentIds.has(c.agentId),
          inContractHold:
            inContractAgentIds.has(c.agentId) &&
            !hasBookingDeparturePassed(booking?.departureDate),
          membershipArrearsHold: membershipArrearsByAgentId.has(c.agentId),
          membershipFailureCount:
            membershipArrearsByAgentId.get(c.agentId)?.consecutiveFailures ?? 0,
          membershipLastFailedAt:
            membershipArrearsByAgentId.get(c.agentId)?.lastFailedAt ?? null,
          booking,
          paidByName: c.paidById
            ? (userMap.get(c.paidById)?.name ?? "Admin")
            : null,
          agentPaymentReceivedByName: (c as any).agentPaymentReceivedById
            ? (userMap.get((c as any).agentPaymentReceivedById)?.name ??
              "Agent")
            : null,
          bankAccountName:
            bankDetailsMap.get(c.agentId)?.bankAccountName ?? null,
          bankSortCode: bankDetailsMap.get(c.agentId)?.bankSortCode ?? null,
          bankAccountNumber:
            bankDetailsMap.get(c.agentId)?.bankAccountNumber ?? null,
          hasOutstandingRefund: outstandingRefundBookingIds.has(c.bookingId),
          hasOutstandingAmendment: outstandingAmendmentBookingIds.has(
            c.bookingId
          ),
          hasOutstandingReimbursement: outstandingReimbursementBookingIds.has(
            c.bookingId
          ),
        };
      });
    }),

    // Admin: release a notice-period hold claim to processing
    releaseNoticeClaim: adminProcedure
      .input(z.object({ claimId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import("./db");
        const dbInst = await getDb();
        if (!dbInst) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { agentCrmProfiles, commissionClaims: claimsTable } =
          await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const claim = (await getAllCommissionClaims()).find(
          c => c.id === input.claimId
        );
        if (!claim)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Commission claim not found",
          });
        const booking = await getBookingById(claim.bookingId);
        const inContractProfile = await dbInst
          .select({
            userId: agentCrmProfiles.userId,
            inContract: agentCrmProfiles.inContract,
          })
          .from(agentCrmProfiles)
          .where(eq(agentCrmProfiles.userId, claim.agentId))
          .limit(1);
        if (
          inContractProfile[0]?.inContract &&
          !hasBookingDeparturePassed(booking?.departureDate)
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "This agent is marked In Contract and this booking has not yet departed. Keep the commission on hold until the booking's departure date has passed.",
          });
        }
        await dbInst
          .update(claimsTable)
          .set({ status: "processing" })
          .where(eq(claimsTable.id, input.claimId));
        await createNote({
          bookingId: claim.bookingId,
          authorId: ctx.user.id,
          content: `[System] Notice period hold released — claim moved to Processing by ${ctx.user.name ?? "Admin"}.`,
          isInternal: true,
        });
        return { success: true };
      }),

    // Admin: delete a commission claim (e.g. test claims or holding accounts)
    deleteClaim: adminProcedure
      .input(z.object({ claimId: z.number() }))
      .mutation(async ({ input }) => {
        // Also revert the booking back to Commission Claimable so the agent can re-claim if needed
        const allClaims = await getAllCommissionClaims();
        const claim = allClaims.find(c => c.id === input.claimId);
        if (claim) {
          await updateBookingStage(claim.bookingId, "Commission Claimable", 0);
        }
        await deleteCommissionClaim(input.claimId);
        return { success: true };
      }),

    // Admin: update VAT amount on a claim
    updateVat: adminProcedure
      .input(
        z.object({
          claimId: z.number(),
          vatAmount: z.number().nonnegative().nullable(),
        })
      )
      .mutation(async ({ input }) => {
        await updateCommissionVat(input.claimId, input.vatAmount);
        return { success: true };
      }),

    // Admin: mark one or more claims as paid
    markPaid: adminProcedure
      .input(z.object({ claimIds: z.array(z.number()).min(1) }))
      .mutation(async ({ input, ctx }) => {
        const allClaims = await getAllCommissionClaims();
        const selectedClaims = allClaims.filter(claim =>
          input.claimIds.includes(claim.id)
        );
        if (selectedClaims.length !== input.claimIds.length) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "One or more commission claims could not be found.",
          });
        }
        if (selectedClaims.some(claim => claim.status !== "processing")) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Only claims in Processing can be marked as processed in PTS and moved to the payment run.",
          });
        }
        const selectedAgentIds = Array.from(
          new Set(selectedClaims.map(claim => claim.agentId))
        );
        if (selectedAgentIds.length > 0) {
          const { getDb } = await import("./db");
          const dbInst = await getDb();
          if (!dbInst) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
          const {
            agentCrmProfiles,
            bookings: bookingsTable,
            gcPaymentFailures,
          } = await import("../drizzle/schema");
          const { and, eq, inArray } = await import("drizzle-orm");
          const [inContractProfiles, selectedBookings, membershipFailures] =
            await Promise.all([
              dbInst
                .select({ userId: agentCrmProfiles.userId })
                .from(agentCrmProfiles)
                .where(
                  and(
                    inArray(agentCrmProfiles.userId, selectedAgentIds),
                    eq(agentCrmProfiles.inContract, true)
                  )
                ),
              dbInst
                .select({
                  id: bookingsTable.id,
                  departureDate: bookingsTable.departureDate,
                })
                .from(bookingsTable)
                .where(
                  inArray(
                    bookingsTable.id,
                    selectedClaims.map(claim => claim.bookingId)
                  )
                ),
              dbInst
                .select({
                  userId: gcPaymentFailures.userId,
                  consecutiveFailures: gcPaymentFailures.consecutiveFailures,
                })
                .from(gcPaymentFailures)
                .where(
                  and(
                    inArray(gcPaymentFailures.userId, selectedAgentIds),
                    sql`${gcPaymentFailures.consecutiveFailures} > 0`
                  )
                ),
            ]);
          const inContractAgentIds = new Set(
            inContractProfiles.map(profile => profile.userId)
          );
          const departureByBookingId = new Map(
            selectedBookings.map(booking => [booking.id, booking.departureDate])
          );
          const heldClaimExists = selectedClaims.some(
            claim =>
              inContractAgentIds.has(claim.agentId) &&
              !hasBookingDeparturePassed(
                departureByBookingId.get(claim.bookingId)
              )
          );
          if (heldClaimExists) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "One or more selected claims belong to an In Contract agent whose booking has not yet departed. Only claims with a passed departure date can be processed.",
            });
          }
          if (membershipFailures.length > 0) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "Commission processing is on hold because one or more selected agents have outstanding monthly membership arrears. Resolve the Direct Debit failure in the agent CRM record before processing their commission.",
            });
          }
        }
        await markCommissionPaid(input.claimIds, ctx.user.id);
        // Notify each affected agent
        for (const claimId of input.claimIds) {
          const claim = allClaims.find(c => c.id === claimId);
          if (!claim) continue;
          const booking = await getBookingById(claim.bookingId);
          if (!booking) continue;
          const agent = await getUserById(claim.agentId);
          // In-app notification
          await createInAppNotification({
            userId: claim.agentId,
            bookingId: claim.bookingId,
            message: `Your commission for booking "${booking.clientName}" has been processed and is due for payment in the next payment run. Please note, claims processed after Wednesday may fall into next week's payment run.`,
            linkUrl: `/commissions`,
          });
          // Email notification
          if (agent?.email) {
            await sendNotificationEmail({
              triggerKey: "commission_due_for_payment",
              toEmail: agent.email,
              toName: agent.name ?? "Agent",
              userId: claim.agentId,
              variables: { clientName: booking.clientName },
              bookingId: booking.id,
            });
          }
          // System audit note
          await createNote({
            bookingId: claim.bookingId,
            authorId: ctx.user.id,
            content: `[System] Commission processed in PTS by ${ctx.user.name ?? "Admin"}; booking moved to Commission Due for Payment.`,
            isInternal: false,
          });
        }
        return { success: true };
      }),

    // Admin: preview VAT backfill from a CSV (match by topdogRef/ptsRef → booking → claim)
    previewVatFromCsv: adminProcedure
      .input(
        z.object({
          rows: z.array(
            z.object({
              ref: z.string(),
              clientName: z.string(),
              vat: z.number(),
            })
          ),
        })
      )
      .query(async ({ input }) => {
        const { getDb } = await import("./db");
        const { bookings: bookingsTable, commissionClaims: claimsTable } =
          await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) return [];
        const results: Array<{
          ref: string;
          csvClient: string;
          vat: number;
          status: "matched" | "no_booking" | "no_claim";
          claimId: number | null;
          claimStatus: string | null;
          currentVat: number | null;
          bookingClient: string | null;
        }> = [];
        for (const row of input.rows) {
          const ref = row.ref.trim();
          if (!ref) continue;
          // Match booking by topdogRef first, then ptsRef
          let bookingRows = await db
            .select({
              id: bookingsTable.id,
              clientName: bookingsTable.clientName,
            })
            .from(bookingsTable)
            .where(eq(bookingsTable.topdogRef, ref))
            .limit(1);
          if (bookingRows.length === 0) {
            bookingRows = await db
              .select({
                id: bookingsTable.id,
                clientName: bookingsTable.clientName,
              })
              .from(bookingsTable)
              .where(eq(bookingsTable.ptsRef, ref))
              .limit(1);
          }
          if (bookingRows.length === 0) {
            results.push({
              ref,
              csvClient: row.clientName,
              vat: row.vat,
              status: "no_booking",
              claimId: null,
              claimStatus: null,
              currentVat: null,
              bookingClient: null,
            });
            continue;
          }
          const booking = bookingRows[0];
          const claimRows = await db
            .select({
              id: claimsTable.id,
              vatAmount: claimsTable.vatAmount,
              status: claimsTable.status,
            })
            .from(claimsTable)
            .where(eq(claimsTable.bookingId, booking.id))
            .orderBy(claimsTable.createdAt)
            .limit(1);
          if (claimRows.length === 0) {
            results.push({
              ref,
              csvClient: row.clientName,
              vat: row.vat,
              status: "no_claim",
              claimId: null,
              claimStatus: null,
              currentVat: null,
              bookingClient: booking.clientName,
            });
            continue;
          }
          const claim = claimRows[0];
          const currentVat =
            claim.vatAmount !== null
              ? parseFloat(String(claim.vatAmount))
              : null;
          results.push({
            ref,
            csvClient: row.clientName,
            vat: row.vat,
            status: "matched",
            claimId: claim.id,
            claimStatus: claim.status,
            currentVat,
            bookingClient: booking.clientName,
          });
        }
        return results;
      }),

    // Admin: apply VAT figures from CSV to matched commission claims
    applyVatFromCsv: adminProcedure
      .input(
        z.object({
          updates: z.array(
            z.object({
              claimId: z.number(),
              vat: z.number(),
            })
          ),
        })
      )
      .mutation(async ({ input }) => {
        const { getDb } = await import("./db");
        const { commissionClaims: claimsTable } = await import(
          "../drizzle/schema"
        );
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        let updated = 0;
        for (const u of input.updates) {
          await db
            .update(claimsTable)
            .set({ vatAmount: u.vat.toFixed(2) })
            .where(eq(claimsTable.id, u.claimId));
          updated++;
        }
        return { updated };
      }),

    // Admin: mark a pending claim as claimable (moves it to processing)
    markClaimable: adminProcedure
      .input(
        z.object({
          claimId: z.number(),
          confirmOutstandingActions: z.boolean().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { agentCrmProfiles, commissionClaims: claimsTable } =
          await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const allClaims = await getAllCommissionClaims();
        const claim = allClaims.find(c => c.id === input.claimId);
        if (!claim) throw new TRPCError({ code: "NOT_FOUND" });
        if (claim.status !== "pending")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Claim is not in pending status",
          });
        const booking = await getBookingById(claim.bookingId);
        await requireOutstandingActionsConfirmation(
          claim.bookingId,
          input.confirmOutstandingActions
        );
        const inContractProfile = await db
          .select({
            userId: agentCrmProfiles.userId,
            inContract: agentCrmProfiles.inContract,
          })
          .from(agentCrmProfiles)
          .where(eq(agentCrmProfiles.userId, claim.agentId))
          .limit(1);
        if (
          inContractProfile[0]?.inContract &&
          !hasBookingDeparturePassed(booking?.departureDate)
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "This agent is marked In Contract and this booking has not yet departed. Commission cannot be progressed until the booking's departure date has passed.",
          });
        }
        await db
          .update(claimsTable)
          .set({ status: "processing" })
          .where(eq(claimsTable.id, input.claimId));
        // Add audit note to the booking
        await createNote({
          bookingId: claim.bookingId,
          authorId: ctx.user.id,
          content: `[System] Commission claim marked as claimable and moved to processing by ${ctx.user.name ?? "Admin"}.`,
          isInternal: true,
        });
        return { success: true };
      }),

    // Admin: request a top-up from the agent (file in minus)
    requestTopUp: adminProcedure
      .input(
        z.object({
          claimId: z.number(),
          amountPence: z.number().int().positive(),
          note: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { commissionClaims: claimsTable } = await import(
          "../drizzle/schema"
        );
        const { eq } = await import("drizzle-orm");
        const allClaims = await getAllCommissionClaims();
        const claim = allClaims.find(c => c.id === input.claimId);
        if (!claim) throw new TRPCError({ code: "NOT_FOUND" });
        const booking = await getBookingById(claim.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const agent = await getUserById(claim.agentId);
        if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
        const now = new Date();
        const amountFormatted = `£${(input.amountPence / 100).toFixed(2)}`;
        // Move directly to the distinct Top-Up Required queue. This deliberately
        // does not change finalSupplierPaymentDate: a file in minus must not be
        // artificially deferred in the normal payment-date workflow.
        await db
          .update(claimsTable)
          .set({
            status: "top_up_required",
            topUpAmountPence: input.amountPence,
            topUpNote: input.note?.trim() || null,
            topUpRequestedAt: now,
            topUpRequestedById: ctx.user.id,
            topUpNotifiedAt: null,
          })
          .where(eq(claimsTable.id, input.claimId));
        // Add note to booking
        const noteContent = input.note
          ? `[System] Top-up of ${amountFormatted} requested by ${ctx.user.name ?? "Admin"}. Note: ${input.note}`
          : `[System] Top-up of ${amountFormatted} requested by ${ctx.user.name ?? "Admin"}. File is in minus — agent needs to top up their account.`;
        await createNote({
          bookingId: claim.bookingId,
          authorId: ctx.user.id,
          content: noteContent,
          isInternal: false,
        });
        // In-app notification to agent
        await createInAppNotification({
          userId: agent.id,
          bookingId: claim.bookingId,
          message: `Action required: Your file for booking "${booking.clientName}" is in minus. Please top up your account by ${amountFormatted} and notify us when done.`,
          linkUrl: `/my-files-in-minus`,
        });
        // Email to agent
        if (agent.email) {
          const emailResult = await sendDirectEmail({
            toEmail: agent.email,
            toName: agent.name ?? "Agent",
            subject: `Action Required — File in Minus: ${booking.clientName} (Orbit ref: ${bookingOrbitReference(booking) ?? "not recorded"}; Booking #${booking.id})`,
            html: `<p>Hi ${agent.name ?? "there"},</p>
<p>Your commission file for booking <strong>${booking.clientName} (#${booking.id})</strong> is currently in minus.</p>
<p>Please top up your account by <strong>${amountFormatted}</strong> and then notify us via your portal dashboard once done.</p>
${orbitReferenceEmailParagraph(booking, true)}
${input.note ? `<p><strong>Note from JLT:</strong> ${input.note.replace(/\n/g, "<br/>")}</p>` : ""}
<p style="margin-top:20px;padding:14px 18px;background:#f0fffe;border-top:3px solid #02E6D2;border-radius:6px;"><a href="https://portal.thejltgroup.co.uk/my-files-in-minus" style="display:inline-block;background:#02E6D2;color:#1a1a2e;padding:10px 22px;border-radius:6px;text-decoration:none;font-weight:700;">View My Files in Minus &rarr;</a></p>`,
            userId: agent.id,
            triggerKey: "commission_top_up_initial",
          });
          if (emailResult.success) {
            await db
              .update(claimsTable)
              .set({ topUpNotifiedAt: now })
              .where(eq(claimsTable.id, input.claimId));
          }
        }
        return { success: true };
      }),

    // Admin: send one consolidated reminder to each agent with outstanding files
    // in minus. The delivery helper groups all their files into a single email.
    sendTopUpReminders: adminProcedure.mutation(async () => {
      const result = await sendOutstandingTopUpReminders("manual");
      return result;
    }),

    // Agent: notify JLT that they have topped up their file
    agentNotifyTopUpComplete: protectedProcedure
      .input(z.object({ claimId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { commissionClaims: claimsTable } = await import(
          "../drizzle/schema"
        );
        const { eq } = await import("drizzle-orm");
        const allClaims = await getAllCommissionClaims();
        const claim = allClaims.find(c => c.id === input.claimId);
        if (!claim) throw new TRPCError({ code: "NOT_FOUND" });
        const ownIdentity = await getOwnAgentIdentity(ctx.user);
        if (
          ownIdentity.linkedOwner &&
          !ownIdentity.ownerIds.includes(claim.agentId)
        )
          throw new TRPCError({ code: "FORBIDDEN" });
        if (ctx.user.role === "agent" && claim.agentId !== ctx.user.id)
          throw new TRPCError({ code: "FORBIDDEN" });
        if (claim.status !== "top_up_required")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "No top-up is pending for this claim",
          });
        const booking = await getBookingById(claim.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        // Move back to pending — booking stays in Commission Due for admin to re-review and mark claimable
        await db
          .update(claimsTable)
          .set({
            status: "pending",
            topUpResolvedAt: new Date(),
          })
          .where(eq(claimsTable.id, input.claimId));
        // Add note to booking
        await createNote({
          bookingId: claim.bookingId,
          authorId: ctx.user.id,
          content: `[System] Agent ${ctx.user.name ?? "Agent"} has confirmed their file has been topped up. Claim returned to Commission Due for review.`,
          isInternal: false,
        });
        // Notify admins
        const allUsers = await getAllUsers();
        const admins = allUsers.filter(
          u => u.role === "admin" || u.role === "super_admin"
        );
        for (const admin of admins) {
          await createInAppNotification({
            userId: admin.id,
            bookingId: claim.bookingId,
            message: `${ctx.user.name ?? "Agent"} has confirmed top-up for booking "${booking.clientName}" — claim is back in Commission Due.`,
            linkUrl: `/commissions/due`,
          });
        }
        return { success: true };
      }),

    // Agent: get own open top-up requests
    myTopUpRequests: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { commissionClaims: claimsTable } = await import(
        "../drizzle/schema"
      );
      const { eq, and, inArray } = await import("drizzle-orm");
      const ownerIds = await getOwnAgentOwnerIds(ctx.user);
      const claims = await db
        .select()
        .from(claimsTable)
        .where(
          and(
            inArray(claimsTable.agentId, ownerIds),
            eq(claimsTable.status, "top_up_required")
          )
        );
      // Enrich with booking info
      const enriched = [];
      for (const claim of claims) {
        const booking = await getBookingById(claim.bookingId);
        enriched.push({ ...claim, booking: booking ?? null });
      }
      return enriched;
    }),

    // Agent: commission timeline — bookings with finalSupplierPaymentDate set that haven't been paid yet
    myTimeline: protectedProcedure.query(async ({ ctx }) => {
      const ownerIds = await getOwnAgentOwnerIds(ctx.user);
      const allBookings = await getAllBookings();
      const allUsers = await getAllUsers();
      const allClaims = await getAllCommissionClaims();
      // Filter to this agent's bookings that have a finalSupplierPaymentDate and are not terminal
      const terminalStages = [
        "Commission Claimed",
        "Commission Due for Payment",
        "Commission Paid",
        "Cancelled",
        "Paid",
      ];
      const agentBookings = allBookings.filter(
        b =>
          ownerIds.includes(b.agentId) &&
          (b as any).finalSupplierPaymentDate &&
          !terminalStages.includes(b.currentStage)
      );
      return agentBookings
        .map(b => {
          const claim = allClaims.find(
            c => c.bookingId === b.id && c.status !== "paid"
          );
          return {
            id: b.id,
            clientName: b.clientName,
            currentStage: b.currentStage,
            departureDate: b.departureDate,
            finalSupplierPaymentDate: (b as any)
              .finalSupplierPaymentDate as Date,
            expectedCommission: (b as any).expectedCommission ?? null,
            ptsRef: (b as any).ptsRef ?? null,
            topdogRef: (b as any).topdogRef ?? null,
            claimStatus: claim?.status ?? null,
          };
        })
        .sort(
          (a, b) =>
            new Date(a.finalSupplierPaymentDate).getTime() -
            new Date(b.finalSupplierPaymentDate).getTime()
        );
    }),

    // Receiving payee: optional receipt acknowledgement, including settled commissions.
    markAgentPaid: protectedProcedure
      .input(z.object({ claimIds: z.array(z.number()).min(1) }))
      .mutation(async ({ input, ctx }) => {
        const ownIdentity = await getOwnAgentIdentity(ctx.user);
        if (ctx.user.role !== "agent" && !ownIdentity.linkedOwner) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Only the receiving agent can confirm commission payment receipt.",
          });
        }
        const { markCommissionAgentPaid } = await import("./db");
        const allClaims = await getAllCommissionClaims();
        for (const claimId of input.claimIds) {
          const claim = allClaims.find(c => c.id === claimId);
          if (!claim)
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Commission claim not found.",
            });
          // Staff privilege and booking ownership never grant another payee's receipt rights.
          if (!ownIdentity.ownerIds.includes(claim.agentId)) {
            throw new TRPCError({ code: "FORBIDDEN" });
          }
          if (claim.status !== "awaiting_payment" && claim.status !== "paid") {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Claim is not paid or awaiting payment",
            });
          }
        }
        await markCommissionAgentPaid(
          input.claimIds,
          ctx.user.id,
          ownIdentity.ownerIds
        );
        return { success: true };
      }),
  }),

  // ── Reporting ─────────────────────────────────────────────────────────────
  reports: router({
    bookings: adminProcedure
      .input(
        z
          .object({
            agentId: z.number().optional(),
            fromDate: z.date().optional(),
            toDate: z.date().optional(),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const allBookings = await getAllBookings(input);
        const allUsers = await getAllUsers();
        const userMap = new Map(allUsers.map(u => [u.id, u]));
        return allBookings.map(b => ({
          ...b,
          agentName: userMap.get(b.agentId)?.name ?? "Unknown",
          agentEmail: userMap.get(b.agentId)?.email ?? "",
        }));
      }),

    // ── Commission Margin Report (admin) ──────────────────────────────────
    commissionMargin: adminProcedure
      .input(
        z
          .object({
            agentId: z.number().optional(),
            fromDate: z.date().optional(),
            toDate: z.date().optional(),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const allBookings = await getAllBookings({
          agentId: input?.agentId,
          fromDate: input?.fromDate,
          toDate: input?.toDate,
        });
        const allUsers = await getAllUsers();
        const userMap = new Map(allUsers.map(u => [u.id, u]));

        const enriched = allBookings
          .filter(b => !b.isPersonalBooking)
          .map(b => {
            const gross =
              b.grossCost != null ? parseFloat(String(b.grossCost)) : null;
            const commission =
              b.expectedCommission != null
                ? parseFloat(String(b.expectedCommission))
                : null;
            const hasData =
              gross != null &&
              gross > 0 &&
              commission != null &&
              commission >= 0;
            // Use Orbit-supplied margin directly — no portal-side recalculation
            const orbitMargin =
              (b as any).orbitMarginPct != null
                ? parseFloat(String((b as any).orbitMarginPct))
                : null;
            const marginPct = orbitMargin;
            return {
              id: b.id,
              agentId: b.agentId,
              agentName: userMap.get(b.agentId)?.name ?? "Unknown",
              clientName: b.clientName,
              destination: b.destination ?? null,
              departureDate: b.departureDate,
              currentStage: b.currentStage,
              grossCost: gross,
              expectedCommission: commission,
              marginPct,
              orbitMarginPct: orbitMargin,
              meetsThreshold: marginPct != null ? marginPct >= 6 : null,
              hasData,
            };
          });

        // Per-agent summaries (always over all bookings, not filtered)
        const agentMap = new Map<
          number,
          { agentId: number; agentName: string; bookings: typeof enriched }
        >();
        for (const b of enriched) {
          if (!agentMap.has(b.agentId))
            agentMap.set(b.agentId, {
              agentId: b.agentId,
              agentName: b.agentName,
              bookings: [],
            });
          agentMap.get(b.agentId)!.bookings.push(b);
        }
        const agentSummaries = Array.from(agentMap.values())
          .map(a => {
            const withData = a.bookings.filter(b => b.hasData);
            const avgMargin =
              withData.length > 0
                ? withData.reduce((sum, b) => sum + b.marginPct!, 0) /
                  withData.length
                : null;
            return {
              agentId: a.agentId,
              agentName: a.agentName,
              totalBookings: a.bookings.length,
              bookingsWithData: withData.length,
              bookingsMissingData: a.bookings.length - withData.length,
              avgMarginPct: avgMargin,
              belowThresholdCount: withData.filter(b => !b.meetsThreshold)
                .length,
            };
          })
          .sort((a, b) => (b.avgMarginPct ?? -1) - (a.avgMarginPct ?? -1));

        const allAgents = allUsers
          .filter(u => u.role === "agent")
          .map(u => ({ id: u.id, name: u.name }));

        return { bookings: enriched, agentSummaries, allAgents };
      }),

    // ── Agent own commission margin report (protected) ───────────────────
    myCommissionMargin: protectedProcedure
      .input(
        z
          .object({
            fromDate: z.date().optional(),
            toDate: z.date().optional(),
          })
          .optional()
      )
      .query(async ({ ctx, input }) => {
        const myBookings = ownBookingsNewestFirst(
          await readOwnAgentRows(ctx.user, ownerId =>
            getBookingsByAgent(ownerId)
          )
        );
        const filtered = myBookings
          .filter(b => !b.isPersonalBooking)
          .filter(b => {
            if (input?.fromDate && b.departureDate < input.fromDate)
              return false;
            if (input?.toDate && b.departureDate > input.toDate) return false;
            return true;
          });

        const enriched = filtered.map(b => {
          const gross =
            b.grossCost != null ? parseFloat(String(b.grossCost)) : null;
          const commission =
            b.expectedCommission != null
              ? parseFloat(String(b.expectedCommission))
              : null;
          const hasData =
            gross != null && gross > 0 && commission != null && commission >= 0;
          // Use Orbit-supplied margin directly — no portal-side recalculation
          const orbitMargin =
            (b as any).orbitMarginPct != null
              ? parseFloat(String((b as any).orbitMarginPct))
              : null;
          const marginPct = orbitMargin;
          return {
            id: b.id,
            clientName: b.clientName,
            destination: b.destination ?? null,
            departureDate: b.departureDate,
            currentStage: b.currentStage,
            grossCost: gross,
            expectedCommission: commission,
            marginPct,
            orbitMarginPct: orbitMargin,
            meetsThreshold: marginPct != null ? marginPct >= 6 : null,
            hasData,
          };
        });

        const withData = enriched.filter(b => b.hasData);
        const avgMarginPct =
          withData.length > 0
            ? withData.reduce((sum, b) => sum + b.marginPct!, 0) /
              withData.length
            : null;

        return {
          bookings: enriched,
          avgMarginPct,
          missingDataCount: enriched.filter(b => !b.hasData).length,
          belowThresholdCount: withData.filter(b => !b.meetsThreshold).length,
        };
      }),
  }),

  // ── System Settings ────────────────────────────────────────────────────────────────────────────────────────
  settings: router({
    getNotificationsPaused: adminProcedure.query(async () => {
      return { paused: await areNotificationsPaused() };
    }),
    setNotificationsPaused: adminProcedure
      .input(z.object({ paused: z.boolean() }))
      .mutation(async ({ input }) => {
        await setSystemSetting(
          "notifications_paused",
          input.paused ? "true" : "false"
        );
        return { paused: input.paused };
      }),
  }),
  // ── Admin Notification Preferences ─────────────────────────────────────────────────────────────────────────
  notifPrefs: router({
    // Get own notification preferences
    list: adminProcedure.query(async ({ ctx }) => {
      return getAdminNotifPrefs(ctx.user.id);
    }),
    // Toggle a specific trigger key on/off
    update: adminProcedure
      .input(z.object({ triggerKey: z.string(), emailEnabled: z.boolean() }))
      .mutation(async ({ input, ctx }) => {
        await upsertAdminNotifPref(
          ctx.user.id,
          input.triggerKey,
          input.emailEnabled
        );
        return { success: true };
      }),
  }),
  // ── Admin Tasks ─────────────────────────────────────────────────────────────────────────────────────────────
  tasks: router({
    list: adminProcedure.query(async () => {
      const tasks = await getAllAdminTasks();
      const usersById = new Map(
        (await getAllUsers()).map(user => [user.id, user])
      );

      // A task must remain visible even if an old linked booking can no longer be
      // read. Resolve those optional display names separately and fail safely.
      const bookingTasks = tasks.filter(
        task => task.linkedType === "booking" && task.linkedId
      );
      const bookingResults = await Promise.allSettled(
        bookingTasks.map(task => getBookingById(task.linkedId!))
      );
      const bookingNameByTaskId = new Map<number, string | null>();
      bookingResults.forEach((result, index) => {
        const task = bookingTasks[index];
        if (result.status === "fulfilled") {
          bookingNameByTaskId.set(task.id, result.value?.clientName ?? null);
          return;
        }
        console.error("[Tasks] Linked booking enrichment failed", {
          taskId: task.id,
          bookingId: task.linkedId,
          error:
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason),
        });
        bookingNameByTaskId.set(task.id, null);
      });

      return tasks.map(t => {
        const assignee = t.assigneeId ? usersById.get(t.assigneeId) : null;
        const creator = usersById.get(t.createdById);
        const acknowledgedBy = t.acknowledgedById
          ? usersById.get(t.acknowledgedById)
          : null;
        const completedBy = t.completedById
          ? usersById.get(t.completedById)
          : null;
        return {
          ...t,
          assigneeName: assignee?.name ?? null,
          creatorName: creator?.name ?? null,
          acknowledgedByName: acknowledgedBy?.name ?? null,
          completedByName: completedBy?.name ?? null,
          linkedBookingClientName: bookingNameByTaskId.get(t.id) ?? null,
        };
      });
    }),
    byBooking: adminProcedure
      .input(z.object({ bookingId: z.number().int().positive() }))
      .query(async ({ input }) => {
        const tasks = await getAdminTasksByBooking(input.bookingId);
        const enriched = await Promise.all(
          tasks.map(async task => {
            const [assignee, creator, acknowledgedBy, completedBy] =
              await Promise.all([
                task.assigneeId ? getUserById(task.assigneeId) : null,
                getUserById(task.createdById),
                task.acknowledgedById
                  ? getUserById(task.acknowledgedById)
                  : null,
                task.completedById ? getUserById(task.completedById) : null,
              ]);
            return {
              ...task,
              assigneeName: assignee?.name ?? null,
              creatorName: creator?.name ?? null,
              acknowledgedByName: acknowledgedBy?.name ?? null,
              completedByName: completedBy?.name ?? null,
            };
          })
        );
        return enriched;
      }),
    create: adminProcedure
      .input(
        z
          .object({
            title: z.string().min(1),
            description: z.string().optional(),
            priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
            assigneeId: z.number().optional(),
            dueDate: z.date().optional(),
            recurrenceRule: z.enum(TASK_RECURRENCE_RULES).optional(),
            recurrenceInterval: z.number().int().min(1).max(12).optional(),
            linkedType: z
              .enum(["booking", "amendment", "refund", "cancellation", "none"])
              .optional(),
            linkedId: z.number().optional(),
          })
          .superRefine((input, context) => {
            if (
              input.recurrenceRule &&
              input.recurrenceRule !== "none" &&
              !input.dueDate
            ) {
              context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["dueDate"],
                message: "Recurring tasks need a due date.",
              });
            }
          })
      )
      .mutation(async ({ input, ctx }) => {
        const assigneeId = input.assigneeId ?? ctx.user.id;
        const task = await createAdminTask({
          ...input,
          assigneeId,
          createdById: ctx.user.id,
        });
        // Notify assignee if different from creator
        if (assigneeId !== ctx.user.id) {
          await createInAppNotification({
            userId: assigneeId,
            message: `You have been assigned a new task: "${input.title}" by ${ctx.user.name ?? "Admin"}`,
            linkUrl: `/admin/tasks`,
          });
        }
        return task;
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          title: z.string().min(1).optional(),
          description: z.string().optional(),
          status: z.enum(["open", "in_progress", "done"]).optional(),
          priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
          assigneeId: z.number().nullable().optional(),
          dueDate: z.date().nullable().optional(),
          recurrenceRule: z.enum(TASK_RECURRENCE_RULES).optional(),
          recurrenceInterval: z.number().int().min(1).max(12).optional(),
          linkedType: z
            .enum(["booking", "amendment", "refund", "cancellation", "none"])
            .optional(),
          linkedId: z.number().nullable().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { id, ...data } = input;
        const existing = await getAdminTaskById(id);
        if (!existing)
          throw new TRPCError({ code: "NOT_FOUND", message: "Task not found" });
        // Before recurrence inserts or notifications; unchanged historical owners remain editable.
        if (
          data.assigneeId !== undefined &&
          data.assigneeId !== null &&
          data.assigneeId !== existing.assigneeId
        ) {
          await assertNewAdminTaskAssignee(data.assigneeId);
        }
        const effectiveRecurrenceRule =
          data.recurrenceRule ?? existing.recurrenceRule;
        const effectiveDueDate =
          data.dueDate === undefined ? existing.dueDate : data.dueDate;
        if (effectiveRecurrenceRule !== "none" && !effectiveDueDate) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Recurring tasks need a due date.",
          });
        }
        const now = new Date();
        const lifecycleData: Record<string, unknown> = {};
        if (
          data.status === "in_progress" &&
          existing.status === "open" &&
          !existing.acknowledgedAt
        ) {
          lifecycleData.acknowledgedAt = now;
          lifecycleData.acknowledgedById = ctx.user.id;
        }
        if (data.status === "done" && existing.status !== "done") {
          lifecycleData.completedAt = now;
          lifecycleData.completedById = ctx.user.id;
          if (!existing.acknowledgedAt) {
            lifecycleData.acknowledgedAt = now;
            lifecycleData.acknowledgedById = ctx.user.id;
          }
          if (existing.recurrenceRule !== "none" && existing.dueDate) {
            const nextDueDate = nextRecurringTaskDate(
              existing.dueDate,
              existing.recurrenceRule as Exclude<
                typeof existing.recurrenceRule,
                "none"
              >,
              existing.recurrenceInterval ?? 1
            );
            await createAdminTask({
              title: existing.title,
              description: existing.description ?? undefined,
              priority: existing.priority,
              assigneeId: existing.assigneeId ?? undefined,
              createdById: existing.createdById,
              dueDate: nextDueDate,
              linkedType: existing.linkedType,
              linkedId: existing.linkedId ?? undefined,
              createdFrom: existing.createdFrom,
              recurrenceRule: existing.recurrenceRule,
              recurrenceInterval: existing.recurrenceInterval ?? 1,
            });
          }
        }
        if (data.status === "open" && existing.status === "done") {
          lifecycleData.completedAt = null;
          lifecycleData.completedById = null;
        }
        const updated = await updateAdminTask(id, {
          ...data,
          ...lifecycleData,
        } as any);
        // Notify new assignee if changed
        if (
          data.assigneeId &&
          data.assigneeId !== existing?.assigneeId &&
          data.assigneeId !== ctx.user.id
        ) {
          await createInAppNotification({
            userId: data.assigneeId,
            message: `You have been assigned task: "${updated?.title ?? input.title}" by ${ctx.user.name ?? "Admin"}`,
            linkUrl: `/admin/tasks`,
          });
        }
        return updated;
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteAdminTask(input.id);
        return { success: true };
      }),
    getComments: adminProcedure
      .input(z.object({ taskId: z.number() }))
      .query(async ({ input }) => {
        const comments = await getAdminTaskComments(input.taskId);
        const enriched = await Promise.all(
          comments.map(async c => {
            const author = await getUserById(c.authorId);
            return { ...c, authorName: author?.name ?? "Admin" };
          })
        );
        return enriched;
      }),
    addComment: adminProcedure
      .input(z.object({ taskId: z.number(), content: z.string().min(1) }))
      .mutation(async ({ input, ctx }) => {
        const task = await getAdminTaskById(input.taskId);
        if (!task) throw new TRPCError({ code: "NOT_FOUND" });
        await addAdminTaskComment({
          taskId: input.taskId,
          authorId: ctx.user.id,
          content: input.content,
        });
        // Auto-mirror to booking notes if task is linked to a booking
        if (task.linkedType === "booking" && task.linkedId) {
          await createNote({
            bookingId: task.linkedId,
            authorId: ctx.user.id,
            content: `[Task: ${task.title}] ${ctx.user.name ?? "Admin"}: ${input.content}`,
            isInternal: true,
          });
        }
        // Notify assignee of new comment (if not the commenter)
        if (task.assigneeId && task.assigneeId !== ctx.user.id) {
          await createInAppNotification({
            userId: task.assigneeId,
            message: `New comment on task "${task.title}" by ${ctx.user.name ?? "Admin"}`,
            linkUrl: `/admin/tasks`,
          });
        }
        // Notify creator of new comment (if not the commenter and not the assignee)
        if (
          task.createdById !== ctx.user.id &&
          task.createdById !== task.assigneeId
        ) {
          await createInAppNotification({
            userId: task.createdById,
            message: `New comment on your task "${task.title}" by ${ctx.user.name ?? "Admin"}`,
            linkUrl: `/admin/tasks`,
          });
        }
        return { success: true };
      }),
    // Count of open tasks assigned to the current user (for sidebar badge)
    myOpenCount: adminProcedure.query(async ({ ctx }) => {
      const tasks = await getAllAdminTasks();
      const equivalentIds = new Set(
        await getEquivalentAdminTaskOwnerIds(ctx.user)
      );
      return tasks.filter(
        task =>
          equivalentIds.has(task.assigneeId ?? -1) && task.status !== "done"
      ).length;
    }),
  }),
  // ─── Calendar ──────────────────────────────────────────────────────────────
  calendar: router({
    list: adminProcedure
      .input(
        z.object({
          from: z.date(),
          to: z.date(),
        })
      )
      .query(async ({ input }) => {
        return getCalendarEvents(input.from, input.to);
      }),

    create: adminProcedure
      .input(
        z.object({
          title: z.string().min(1),
          description: z.string().optional(),
          type: z.enum(["holiday", "event", "task", "rota"]),
          startDate: z.date(),
          endDate: z.date(),
          allDay: z.boolean().default(true),
          assigneeId: calendarWriteId.nullable().optional(),
          recurrenceRule: z
            .enum(["none", "daily", "weekly", "monthly", "yearly"])
            .default("none"),
          recurrenceEndDate: z.date().nullable().optional(),
          dueDate: z.date().nullable().optional(),
          // Agent-facing fields
          agentFacing: z.boolean().default(false).optional(),
          eventUrl: z.string().url().nullable().optional(),
          eventCategory: z
            .enum(["training", "webinar", "supplier_event"])
            .nullable()
            .optional(),
          duration: z.number().int().min(1).nullable().optional(),
          registrationEnabled: z.boolean().default(false).optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        assertCalendarNonHoliday(input.type);
        const event = await createCalendarEvent({
          ...input,
          createdById: ctx.user.id,
        });
        // Auto-create a community post when the event is agent-facing
        if (input.agentFacing && input.type === "event") {
          try {
            const { createCommunityPost } = await import("./community-db");
            const categoryMap: Record<string, string> = {
              training: "training_webinars",
              webinar: "training_webinars",
              supplier_event: "events",
            };
            const communityCategory = input.eventCategory
              ? (categoryMap[input.eventCategory] ?? "events")
              : "events";
            const dateStr = input.allDay
              ? new Date(input.startDate).toLocaleDateString("en-GB", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                })
              : new Date(input.startDate).toLocaleString("en-GB", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: "Europe/London",
                });
            const durationStr = input.duration
              ? ` (${input.duration} min)`
              : "";
            const urlLine = input.eventUrl
              ? `\n\n<a href="${input.eventUrl}">Join / Register here</a>`
              : "";
            const bodyHtml = `<p><strong>${input.title}</strong></p><p>📅 ${dateStr}${durationStr}</p>${input.description ? `<p>${input.description}</p>` : ""}${urlLine}`;
            await createCommunityPost({
              authorId: ctx.user.id,
              authorName: ctx.user.name ?? "JLT Group",
              category: communityCategory as any,
              title: input.title,
              bodyHtml,
              imageUrls: [],
              isPinned: false,
              requiresConfirmation: false,
            });
          } catch (e: any) {
            console.error(
              "[Calendar] Failed to auto-create community post:",
              e?.message
            );
          }
        }
        return event;
      }),

    update: adminProcedure
      .input(
        z.object({
          id: calendarWriteId,
          title: z.string().min(1).optional(),
          description: z.string().nullable().optional(),
          type: z.enum(["holiday", "event", "task", "rota"]).optional(),
          startDate: z.date().optional(),
          endDate: z.date().optional(),
          allDay: z.boolean().optional(),
          assigneeId: calendarWriteId.nullable().optional(),
          recurrenceRule: z
            .enum(["none", "daily", "weekly", "monthly", "yearly"])
            .optional(),
          recurrenceEndDate: z.date().nullable().optional(),
          dueDate: z.date().nullable().optional(),
          // Agent-facing fields
          agentFacing: z.boolean().optional(),
          eventUrl: z.string().url().nullable().optional(),
          eventCategory: z
            .enum(["training", "webinar", "supplier_event"])
            .nullable()
            .optional(),
          duration: z.number().int().min(1).nullable().optional(),
          registrationEnabled: z.boolean().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        assertCalendarNonHoliday(data.type);
        const existing = await getCalendarEventById(id);
        if (!existing)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Event not found",
          });
        assertCalendarNonHoliday(existing.type);
        await updateCalendarEvent(id, data);
        return { success: true };
      }),

    delete: adminProcedure
      .input(z.object({ id: calendarWriteId }))
      .mutation(async ({ input, ctx }) => {
        const existing = await getCalendarEventById(input.id);
        if (!existing)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Event not found",
          });
        if (existing.type === "holiday") {
          await requireLegacyHolidayCleanup(ctx.user.id);
          await deleteCalendarEvent(input.id, { allowLegacyHoliday: true });
        } else {
          await deleteCalendarEvent(input.id);
        }
        return { success: true };
      }),

    // Cancel an agent-facing event, delete it, and email all active agents
    cancelAndNotify: adminProcedure
      .input(z.object({ id: calendarWriteId }))
      .mutation(async ({ input }) => {
        const db = await (await import("./db")).getDb();
        if (!db)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "DB unavailable",
          });
        const { calendarEvents: calEventsTable, users: usersTable } =
          await import("../drizzle/schema");
        const { eq, and } = await import("drizzle-orm");
        // Fetch event details before deletion
        const [ev] = await db
          .select()
          .from(calEventsTable)
          .where(eq(calEventsTable.id, input.id))
          .limit(1);
        if (!ev)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Event not found",
          });
        assertCalendarNonHoliday(ev.type);
        // Delete the event
        await deleteCalendarEvent(input.id);
        // Only notify if it was agent-facing
        let notified = 0;
        if (ev.agentFacing) {
          const agents = await db
            .select({
              id: usersTable.id,
              name: usersTable.name,
              email: usersTable.email,
            })
            .from(usersTable)
            .where(
              and(eq(usersTable.role, "agent"), eq(usersTable.isActive, true))
            );
          const eventDateStr = ev.startDate
            ? new Date(ev.startDate).toLocaleDateString("en-GB", {
                weekday: "long",
                day: "numeric",
                month: "long",
                year: "numeric",
              })
            : "";
          const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/></head><body style="margin:0;padding:0;background:#f5f5f5;font-family:'Poppins',Arial,sans-serif;"><div style="max-width:600px;margin:20px auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);"><div style="background:#70FFE8;padding:24px 40px;text-align:center;"><span style="font-size:22px;font-weight:700;color:#414141;">JLT Group</span></div><div style="padding:32px 40px;color:#414141;font-size:15px;line-height:1.7;"><p>Hi there,</p><p>We wanted to let you know that the following event has been <strong>cancelled</strong>:</p><p style="background:#FFF3CD;border-left:4px solid #FFC107;padding:12px 16px;border-radius:4px;margin:16px 0;"><strong>${ev.title}</strong>${eventDateStr ? `<br/><span style="font-size:13px;color:#666;">${eventDateStr}</span>` : ""}</p><p>We apologise for any inconvenience. Please check the Events Calendar for upcoming events.</p><p style="text-align:center;margin:28px 0;"><a href="${process.env.PORTAL_BASE_URL ?? "https://portal.thejltgroup.co.uk"}/events" style="background:#70FFE8;color:#414141;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">View Events Calendar</a></p></div><div style="padding:20px 40px;text-align:center;background:#fafafa;font-size:12px;color:#888;">&copy; ${new Date().getFullYear()} JLT Group. All rights reserved.</div></div></body></html>`;
          for (const agent of agents) {
            if (!agent.email) continue;
            try {
              await sendDirectEmail({
                toEmail: agent.email,
                toName: agent.name ?? "Agent",
                subject: `Event Cancelled: ${ev.title}`,
                html,
              });
              notified++;
            } catch {
              /* continue */
            }
          }
        }
        return { success: true, notified };
      }),

    // Called by a scheduled job (or manually) to send due-date reminders for tasks due tomorrow
    sendTaskReminders: adminProcedure.mutation(async () => {
      const tasks = await getTasksDueForReminder();
      let sent = 0;
      for (const task of tasks) {
        if (task.assigneeId) {
          const dueDateStr = task.dueDate
            ? new Date(task.dueDate).toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
                year: "numeric",
              })
            : "tomorrow";
          await createInAppNotification({
            userId: task.assigneeId,
            message: `Reminder: Task "${task.title}" is due ${dueDateStr}.`,
            linkUrl: `/admin/calendar`,
          });
          await markCalendarReminderSent(task.id);
          sent++;
        }
      }
      return { sent };
    }),

    // ─── Agent-facing event procedures ───────────────────────────────────────

    // Agent: list agent-facing events in a date range
    listAgentEvents: protectedProcedure
      .input(z.object({ from: z.date(), to: z.date() }))
      .query(async ({ input, ctx }) => {
        return getAgentCalendarEvents(input.from, input.to, ctx.user.id);
      }),

    // Agent: RSVP to an event
    register: protectedProcedure
      .input(z.object({ eventId: calendarWriteId }))
      .mutation(async ({ input, ctx }) => {
        return registerForEvent(input.eventId, ctx.user.id);
      }),

    // Agent: cancel RSVP
    unregister: protectedProcedure
      .input(z.object({ eventId: calendarWriteId }))
      .mutation(async ({ input, ctx }) => {
        await unregisterFromEvent(input.eventId, ctx.user.id);
        return { success: true };
      }),

    // Admin: get full attendee list for an event
    attendees: adminProcedure
      .input(z.object({ eventId: z.number() }))
      .query(async ({ input }) => {
        return getEventAttendees(input.eventId);
      }),

    // Any authenticated user: generate .ics content for an event
    generateIcs: protectedProcedure
      .input(z.object({ eventId: z.number() }))
      .query(async ({ input }) => {
        const db = await import("./db").then(m => m.getDb());
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { calendarEvents: ce } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const [ev] = await db.select().from(ce).where(eq(ce.id, input.eventId));
        if (!ev) throw new TRPCError({ code: "NOT_FOUND" });

        const dtFormat = (d: Date) =>
          d
            .toISOString()
            .replace(/[-:]/g, "")
            .replace(/\.\d{3}/, "");

        const start = new Date(ev.startDate);
        const end = ev.duration
          ? new Date(start.getTime() + ev.duration * 60 * 1000)
          : new Date(ev.endDate);

        const uid = `event-${ev.id}@thejltgroup.co.uk`;
        const location = ev.eventUrl ?? "";
        const description = [
          ev.description ?? "",
          ev.eventUrl ? `Join: ${ev.eventUrl}` : "",
        ]
          .filter(Boolean)
          .join("\n");

        const ics = [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//JLT Group//Agent Portal//EN",
          "CALSCALE:GREGORIAN",
          "METHOD:PUBLISH",
          "BEGIN:VEVENT",
          `UID:${uid}`,
          `DTSTAMP:${dtFormat(new Date())}Z`,
          `DTSTART:${dtFormat(start)}Z`,
          `DTEND:${dtFormat(end)}Z`,
          `SUMMARY:${ev.title}`,
          description ? `DESCRIPTION:${description.replace(/\n/g, "\\n")}` : "",
          location ? `LOCATION:${location}` : "",
          "END:VEVENT",
          "END:VCALENDAR",
        ]
          .filter(Boolean)
          .join("\r\n");

        return { ics, filename: `${ev.title.replace(/[^a-z0-9]/gi, "_")}.ics` };
      }),

    // Admin: send day-of reminders for today's agent events (also called by scheduler)
    sendAgentEventReminders: adminProcedure.mutation(async () => {
      const events = await getAgentEventsTodayForReminder();
      const db = await import("./db").then(m => m.getDb());
      if (!db) return { sent: 0 };
      const { users: usersTable } = await import("../drizzle/schema");
      const { eq, and } = await import("drizzle-orm");
      const agents = await db
        .select({
          id: usersTable.id,
          name: usersTable.name,
          email: usersTable.email,
        })
        .from(usersTable)
        .where(
          and(eq(usersTable.role, "agent"), eq(usersTable.isActive, true))
        );

      let sent = 0;
      for (const ev of events) {
        const timeStr = new Date(ev.startDate).toLocaleTimeString("en-GB", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Europe/London",
        });
        const durationStr = ev.duration ? ` (${ev.duration} min)` : "";
        const urlLine = ev.eventUrl
          ? `<p><strong>Join link:</strong> <a href="${ev.eventUrl}">${ev.eventUrl}</a></p>`
          : "";
        const html = `
          <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;">
            <h2 style="color:#414141;">Reminder: ${ev.title} is today</h2>
            <p><strong>Time:</strong> ${timeStr}${durationStr}</p>
            ${ev.description ? `<p>${ev.description}</p>` : ""}
            ${urlLine}
            <p style="color:#6b7280;font-size:12px;margin-top:24px;">JLT Group Agent Portal</p>
          </div>
        `;
        for (const agent of agents) {
          if (!agent.email) continue;
          try {
            await sendDirectEmail({
              toEmail: agent.email,
              toName: agent.name ?? "Agent",
              subject: `Today: ${ev.title}`,
              html,
            });
            sent++;
          } catch {
            /* continue */
          }
        }
        await markAgentEventReminderSent(ev.id);
      }
      return { sent };
    }),
  }),

  reimbursements: router({
    // Agent: get reimbursements for their own booking
    getByBooking: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertFormalBookingAccess(ctx, booking);
        // Historical reimbursement payees do not change with booking ownership.
        // Admins retain the full workspace; agents see only the current payee's
        // items, with documents filtered before any download URLs are created.
        const isAdmin =
          ctx.user.role === "admin" || ctx.user.role === "super_admin";
        return getReimbursementsByBooking(
          input.bookingId,
          isAdmin ? undefined : booking.agentId
        );
      }),

    // Admin: list all reimbursements with optional status filter
    list: adminProcedure
      .input(
        z.object({
          status: z
            .enum(["pending", "awaiting_agent", "scheduled", "paid"])
            .optional(),
        })
      )
      .query(async ({ input }) => {
        return getReimbursementsAdmin(input);
      }),

    // Admin: dashboard stats
    dashboardStats: adminProcedure.query(async () => {
      return getReimbursementDashboardStats();
    }),

    // Admin: update status (pending→scheduled or scheduled→paid)
    updateStatus: adminProcedure
      .input(
        z.object({
          id: z.number(),
          status: z.enum(["pending", "scheduled", "paid"]),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const item = await updateReimbursementStatus(
          input.id,
          input.status,
          ctx.user.id,
          ctx.user
        );
        // If a late reimbursement is moved to scheduled, notify the agent
        if (item && item.isLate && input.status === "scheduled") {
          await createInAppNotification({
            userId: item.agentId,
            message: `Your reimbursement for "${item.supplierName}" has been scheduled for payment.`,
            linkUrl: `/agent/bookings/${item.bookingId}`,
          });
          // Also send email notification
          try {
            const agent = await getUserById(item.agentId);
            const { getBookingById: _getBookingForEmail } = await import(
              "./db"
            );
            const bookingForEmail = await _getBookingForEmail(item.bookingId);
            if (agent?.email) {
              await sendNotificationEmail({
                triggerKey: "reimbursement_scheduled",
                toEmail: agent.email,
                toName: agent.name ?? "Agent",
                bookingId: item.bookingId,
                variables: {
                  supplierName: item.supplierName,
                  amount: `£${Number(item.amount).toFixed(2)}`,
                  clientName: bookingForEmail?.clientName ?? "your client",
                },
              });
            }
          } catch {
            /* email failure is non-fatal */
          }
        }
        return { success: true };
      }),

    // Admin: record a request for information or evidence from the agent.
    awaitAgent: adminProcedure
      .input(
        z.object({
          id: z.number(),
          note: z.string().trim().min(3).max(3000),
          nextFollowUpAt: z.date(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        if (input.nextFollowUpAt.getTime() < Date.now() - 60_000) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "The follow-up date must be today or later.",
          });
        }
        const item = await setReimbursementAwaitingAgent(
          input.id,
          ctx.user.id,
          input.note,
          input.nextFollowUpAt,
          ctx.user
        );
        if (!item) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Reimbursement item not found",
          });
        }
        const booking = await getBookingById(item.bookingId);
        if (!booking) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Booking not found",
          });
        }
        const messageContent = [
          `Reimbursement information needed — ${item.supplierName}`,
          `Client: ${booking.clientName}`,
          "",
          input.note,
          "",
          "Please reply to this message once the information has been provided, and upload any requested evidence to the reimbursement on your booking.",
        ].join("\n");
        // One action deliberately records both the staff-only operational audit and
        // the agent-visible message in the established booking conversation.
        await createNote({
          bookingId: booking.id,
          authorId: ctx.user.id,
          content: messageContent,
          isInternal: false,
        });
        await createInAppNotification({
          userId: item.agentId,
          bookingId: booking.id,
          message: `Reimbursement information is needed for ${item.supplierName} on booking "${booking.clientName}".`,
          linkUrl: `/bookings/${booking.id}`,
        });
        const agent = await getUserById(item.agentId);
        if (agent?.email) {
          const safeMessage = messageContent
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/\n/g, "<br>");
          void sendDirectEmail({
            toEmail: agent.email,
            toName: agent.name ?? "Agent",
            userId: item.agentId,
            subject: `Reimbursement information needed: ${booking.clientName}`,
            injectPortalFooter: true,
            bookingId: booking.id,
            html: `
              <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;">
                <h2 style="color:#1a1a2e;">Reimbursement information needed</h2>
                <p>JLT has sent you a message about a reimbursement on your booking for <strong>${booking.clientName}</strong>.</p>
                <div style="background:#f5f5f5;border-left:4px solid #70FFE8;padding:12px 16px;margin:16px 0;border-radius:4px;color:#333;">${safeMessage}</div>
              </div>`,
          });
        }
        return { success: true, item };
      }),

    // Agent: add late reimbursement items to an existing booking
    addLate: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          items: z
            .array(
              z.object({
                supplierName: z.string().min(1),
                amount: z.number().positive(),
                jltCompanyCard: z.boolean().optional().default(false),
              })
            )
            .min(1),
        })
      )
      .mutation(async ({ input, ctx }) => {
        // Verify booking belongs to this agent
        const { getBookingById: getBooking } = await import("./db");
        const booking = await getBooking(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertFormalBookingAccess(ctx, booking, "operate");
        // Determine if this is late (booking already at Added to PTS or later)
        const lateStages = [
          "Added to PTS",
          "Commission Claimable",
          "Commission Claimed",
          "Commission Due for Payment",
          "Commission Paid",
          "Cancelled",
          "Holding Accounts",
        ];
        const { created, isLate } = await withFormalBookingWrite(
          ctx,
          input.bookingId,
          async writer => {
            const current = await getBooking(input.bookingId, writer);
            if (!current) throw new TRPCError({ code: "NOT_FOUND" });
            await assertFormalBookingAccess(ctx, current, "operate");
            const isLate = lateStages.includes(current.currentStage);
            const created = await createReimbursementItems(
              input.items.map(item => ({
                bookingId: input.bookingId,
                agentId: current.agentId,
                supplierName: item.supplierName,
                amount: item.amount,
                isLate,
                jltCompanyCard: item.jltCompanyCard ?? false,
              })),
              writer,
              ctx.user
            );
            await createNote(
              {
                bookingId: input.bookingId,
                authorId: ctx.user.id,
                content: `[System] Reimbursement items ${created.map(item => `#${item.id}`).join(", ")} added by ${ctx.user.name ?? "Agent"}.`,
                isInternal: false,
              },
              writer
            );
            return { created, isLate };
          }
        );
        // Notify admins of late reimbursement
        if (isLate) {
          const admins = (await getAllUsers()).filter(
            u => u.role === "admin" || u.role === "super_admin"
          );
          for (const admin of admins) {
            await createInAppNotification({
              userId: admin.id,
              message: `Late reimbursement added to booking #${input.bookingId} (${booking.clientName}) by ${ctx.user.name ?? "agent"}.`,
              linkUrl: `/bookings/${input.bookingId}`,
            });
          }
        }
        return created;
      }),

    // Agent/Admin: upload a document for a specific reimbursement item
    uploadItemDoc: protectedProcedure
      .input(
        z.object({
          reimbursementItemId: z.number(),
          bookingId: z.number(),
          // Accept either a full URL (already uploaded) or a base64 data URL
          fileUrl: z.string().min(1),
          fileKey: z.string(),
          fileName: z.string(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { addReimbursementItemDoc, getReimbursementItemById } =
          await import("./db");
        // Resolve the actual item and booking before reading docs or touching storage.
        const item = await getReimbursementItemById(input.reimbursementItemId);
        if (!item) throw new TRPCError({ code: "NOT_FOUND" });
        if (item.bookingId !== input.bookingId)
          throw new TRPCError({ code: "FORBIDDEN" });
        const booking = await getBookingById(item.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const scope = await assertFormalBookingAccess(ctx, booking, "operate");
        const isAdmin =
          ctx.user.role === "admin" || ctx.user.role === "super_admin";
        if (!isAdmin && item.agentId !== booking.agentId)
          throw new TRPCError({ code: "FORBIDDEN" });
        if (scope.managed) {
          const match = /^data:([^;]+);base64,(.+)$/.exec(input.fileUrl);
          if (!match)
            throw new TRPCError({
              code: "FORBIDDEN",
              message:
                "Business staff must upload the document itself, not an existing file URL or storage key.",
            });
          const { uploadPrivateStaffBookingDocument } = await import(
            "./booking-document-download-routes"
          );
          const privateDocs = await uploadPrivateStaffBookingDocument(
            ctx,
            {
              bookingId: input.bookingId,
              fileName: input.fileName,
              mimeType: match[1],
              fileBase64: match[2],
            },
            async (writer, doc) => {
              const currentItem = await getReimbursementItemById(
                input.reimbursementItemId,
                writer,
                true
              );
              if (
                !currentItem ||
                currentItem.bookingId !== input.bookingId ||
                currentItem.agentId !== scope.ownerUserId
              )
                throw new TRPCError({
                  code: "FORBIDDEN",
                  message: "Reimbursement item has changed.",
                });
              const docs = await addReimbursementItemDoc(
                {
                  reimbursementItemId: currentItem.id,
                  bookingId: currentItem.bookingId,
                  fileUrl: doc.url,
                  fileKey: doc.fileKey,
                  fileName: input.fileName,
                  uploadedById: ctx.user.id,
                },
                writer
              );
              await uploadReimbursementDoc(
                currentItem.bookingId,
                doc.url,
                false,
                writer
              );
              await createNote(
                {
                  bookingId: currentItem.bookingId,
                  authorId: ctx.user.id,
                  content: `[System] Document uploaded for reimbursement #${currentItem.id} by ${ctx.user.name ?? "Agent"}.`,
                  isInternal: false,
                },
                writer
              );
              return docs;
            }
          );
          const admins = (await getAllUsers()).filter(
            user => user.role === "admin" || user.role === "super_admin"
          );
          for (const admin of admins)
            await createInAppNotification({
              userId: admin.id,
              message: `Document uploaded for reimbursement "${item.supplierName}" on booking #${input.bookingId}.`,
              linkUrl: `/bookings/${input.bookingId}`,
            });
          return privateDocs;
        }
        // If the client sent a base64 data URL, upload it to S3 first
        let finalUrl = input.fileUrl;
        if (input.fileUrl.startsWith("data:")) {
          const { storagePut } = await import("./storage");
          const { isAllowedMimeType, ALLOWED_TYPES_LABEL } = await import(
            "../shared/uploadValidation"
          );
          const matches = input.fileUrl.match(/^data:([^;]+);base64,(.+)$/);
          if (!matches)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Invalid file data",
            });
          const [, mimeType, b64] = matches;
          if (!isAllowedMimeType(mimeType, input.fileName)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Only ${ALLOWED_TYPES_LABEL} files are allowed.`,
            });
          }
          const buffer = Buffer.from(b64, "base64");
          try {
            const { url } = await storagePut(input.fileKey, buffer, mimeType);
            finalUrl = url;
          } catch (storageErr: any) {
            console.error(
              "[uploadItemDoc] storagePut failed:",
              storageErr?.message
            );
            throw new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message:
                storageErr?.message ??
                "Failed to upload document — please try again or contact support",
            });
          }
        }
        // Storage can await external I/O: recheck current authority, booking and
        // locked item before registration, never rely on the pre-upload snapshot.
        const docs = await withFormalBookingWrite(
          ctx,
          item.bookingId,
          async writer => {
            const currentBooking = await getBookingById(item.bookingId, writer);
            if (!currentBooking) throw new TRPCError({ code: "NOT_FOUND" });
            await assertFormalBookingAccess(ctx, currentBooking, "operate");
            const currentItem = await getReimbursementItemById(
              input.reimbursementItemId,
              writer,
              !!writer
            );
            if (
              !currentItem ||
              currentItem.bookingId !== input.bookingId ||
              (!isAdmin && currentItem.agentId !== currentBooking.agentId)
            ) {
              throw new TRPCError({
                code: "FORBIDDEN",
                message: "Reimbursement item has changed.",
              });
            }
            const docs = await addReimbursementItemDoc(
              {
                reimbursementItemId: currentItem.id,
                bookingId: currentItem.bookingId,
                fileUrl: finalUrl,
                fileKey: input.fileKey,
                fileName: input.fileName,
                uploadedById: ctx.user.id,
              },
              writer
            );
            // Keep legacy badges in sync on the same writer, not the global DB.
            if (writer) {
              await updateBookingAdminFields(
                currentItem.bookingId,
                {
                  reimbursementDocUrl: finalUrl,
                  reimbursementDocUploadedAt: new Date(),
                  reimbursementDocLateUpload: false,
                },
                writer
              );
            } else {
              await uploadReimbursementDoc(
                currentItem.bookingId,
                finalUrl,
                false
              );
            }
            await createNote(
              {
                bookingId: currentItem.bookingId,
                authorId: ctx.user.id,
                content: `[System] Document uploaded for reimbursement #${currentItem.id} by ${ctx.user.name ?? "Agent"}.`,
                isInternal: false,
              },
              writer
            );
            return docs;
          }
        );
        // Notify admins when an agent uploads a doc
        if (ctx.user.role === "agent") {
          const admins = (await getAllUsers()).filter(
            u => u.role === "admin" || u.role === "super_admin"
          );
          for (const admin of admins) {
            await createInAppNotification({
              userId: admin.id,
              message: `Document uploaded for reimbursement "${item.supplierName}" on booking #${input.bookingId}.`,
              linkUrl: `/bookings/${input.bookingId}`,
            });
          }
        }
        return docs;
      }),

    // Agent/Admin: get docs for a specific reimbursement item
    getItemDocs: protectedProcedure
      .input(
        z.object({ reimbursementItemId: z.number(), bookingId: z.number() })
      )
      .query(async ({ input, ctx }) => {
        const { getReimbursementItemDocs, getReimbursementItemById } =
          await import("./db");
        const item = await getReimbursementItemById(input.reimbursementItemId);
        if (!item || item.bookingId !== input.bookingId)
          throw new TRPCError({ code: "FORBIDDEN" });
        const booking = await getBookingById(item.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const scope = await assertFormalBookingAccess(ctx, booking);
        const isAdmin =
          ctx.user.role === "admin" || ctx.user.role === "super_admin";
        if (!isAdmin && item.agentId !== booking.agentId)
          throw new TRPCError({ code: "FORBIDDEN" });
        const docs = await getReimbursementItemDocs(item.id, item.bookingId);
        return scope.managed
          ? docs.map(doc => ({
              ...doc,
              fileUrl: sharedReimbursementAttachmentUrl(doc),
            }))
          : docs;
      }),
    // Admin: correct a document linked to the wrong reimbursement item on the
    // same booking. This preserves the file and creates activity on both items.
    moveItemDoc: adminProcedure
      .input(
        z.object({
          documentId: z.number().int().positive(),
          bookingId: z.number().int().positive(),
          fromReimbursementItemId: z.number().int().positive(),
          toReimbursementItemId: z.number().int().positive(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { moveReimbursementItemDoc } = await import("./db");
        try {
          return await moveReimbursementItemDoc({
            ...input,
            actedById: ctx.user.id,
          });
        } catch (error) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              error instanceof Error
                ? error.message
                : "The document could not be reassigned safely",
          });
        }
      }),

    // Admin/Agent: get audit log for a booking's reimbursements
    auditLog: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        // Agents can only see their own bookings
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        await assertFormalBookingAccess(ctx, booking);
        if (ctx.user.role === "agent") {
          // Chase notes and staff follow-up dates are internal. Agents see only the
          // established payment-status history for their own reimbursements.
          return (await getReimbursementAuditLog(input.bookingId))
            .filter(entry => entry.action === "status_changed")
            .map(({ note: _note, ...entry }) => entry);
        }
        return getReimbursementAuditLog(input.bookingId);
      }),

    // Admin: assign a reimbursement item to an admin user
    assign: adminProcedure
      .input(z.object({ id: z.number(), assignedToId: z.number().nullable() }))
      .mutation(async ({ input, ctx }) => {
        const { updateReimbursementAssignee } = await import("./db");
        await updateReimbursementAssignee(
          input.id,
          input.assignedToId,
          ctx.user
        );
        return { success: true };
      }),

    // Admin: mark a late reimbursement as actioned
    markActioned: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { markReimbursementActioned } = await import("./db");
        await markReimbursementActioned(input.id, ctx.user);
        return { success: true };
      }),

    // Admin: get all admin users for assignee dropdown
    listAdminsForAssign: adminProcedure.query(async () => {
      const owners = await listActiveAdminTaskOwners();
      return owners.map(owner => ({
        id: owner.id,
        name: owner.name || owner.email,
      }));
    }),

    // Agent: get bookings that have at least one reimbursement item with no docs
    // Agent: comprehensive outstanding items summary for the dashboard
    agentOutstandingSummary: protectedProcedure.query(async ({ ctx }) => {
      const scope = await formalRequestScope(ctx);
      const ownerIds = scope.managed
        ? [scope.ownerUserId]
        : await getOwnAgentOwnerIds(ctx.user);
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db)
        return {
          reimbursements: [],
          amendments: [],
          refunds: [],
          flightRequests: [],
          cancellations: [],
        };

      const {
        reimbursementItems,
        amendments,
        refunds,
        flightRequests,
        cancellations,
        bookings,
      } = await import("../drizzle/schema");
      const { and, desc, eq, ne, inArray } = await import("drizzle-orm");

      // 1. Reimbursement items that are pending or scheduled (not yet paid) for this agent's bookings
      const agentBookingRows = await db
        .select({
          id: bookings.id,
          clientName: bookings.clientName,
          topdogRef: bookings.topdogRef,
          ptsRef: bookings.ptsRef,
        })
        .from(bookings)
        .where(
          and(
            inArray(bookings.agentId, ownerIds),
            scope.managed ? eq(bookings.isPersonalBooking, false) : undefined
          )
        );
      const agentBookingIds = agentBookingRows.map(b => b.id);
      const bookingNameMap = new Map(
        agentBookingRows.map(b => [b.id, b.clientName])
      );
      const bookingReferenceMap = new Map(
        agentBookingRows.map(b => [b.id, b.ptsRef ?? b.topdogRef ?? null])
      );

      const reimbRows =
        agentBookingIds.length > 0
          ? await db
              .select()
              .from(reimbursementItems)
              .where(
                and(
                  inArray(reimbursementItems.bookingId, agentBookingIds),
                  inArray(reimbursementItems.agentId, ownerIds),
                  ne(reimbursementItems.status, "paid")
                )
              )
          : [];

      // 2. Pending amendments for this agent's bookings
      const amendmentRows =
        agentBookingIds.length > 0
          ? await db
              .select()
              .from(amendments)
              .where(
                and(
                  inArray(amendments.bookingId, agentBookingIds),
                  inArray(amendments.agentId, ownerIds),
                  ne(amendments.pipelineStage, "Actioned"),
                  ne(amendments.status, "actioned"),
                  ne(amendments.status, "rejected")
                )
              )
          : [];

      // 3. Active refunds (not yet processed) for this agent's bookings
      const refundRows =
        agentBookingIds.length > 0
          ? await db
              .select()
              .from(refunds)
              .where(
                and(
                  inArray(refunds.bookingId, agentBookingIds),
                  inArray(refunds.agentId, ownerIds),
                  ne(refunds.pipelineStage, "Refund Processed")
                )
              )
          : [];

      // 4. Active flight requests (not ticketed/cancelled) for this agent
      const flightRows = await db
        .select({
          id: flightRequests.id,
          bookingId: flightRequests.bookingId,
          requestType: flightRequests.requestType,
          supplier: flightRequests.supplier,
          status: flightRequests.status,
          queryMessage: flightRequests.queryMessage,
          ticketingDeadline: flightRequests.ticketingDeadline,
          createdAt: flightRequests.createdAt,
        })
        .from(flightRequests)
        .innerJoin(bookings, eq(flightRequests.bookingId, bookings.id))
        .where(
          and(
            inArray(flightRequests.agentId, ownerIds),
            inArray(bookings.agentId, ownerIds),
            scope.managed ? eq(bookings.isPersonalBooking, false) : undefined,
            ne(flightRequests.status, "ticketed"),
            ne(flightRequests.status, "cancelled")
          )
        );

      // Keep cancellation requests visible until JLT has actioned them, even if
      // a booking stage has changed while the operational request is open.
      const cancellationRows = await db
        .select({
          id: cancellations.id,
          bookingId: cancellations.bookingId,
          confirmedAt: cancellations.confirmedAt,
          status: cancellations.status,
        })
        .from(cancellations)
        .innerJoin(bookings, eq(cancellations.bookingId, bookings.id))
        .where(
          and(
            inArray(cancellations.agentId, ownerIds),
            inArray(bookings.agentId, ownerIds),
            scope.managed ? eq(bookings.isPersonalBooking, false) : undefined,
            eq(cancellations.status, "pending")
          )
        )
        .orderBy(desc(cancellations.confirmedAt));

      return {
        reimbursements: reimbRows.map(r => ({
          id: r.id,
          bookingId: r.bookingId,
          clientName: bookingNameMap.get(r.bookingId) ?? null,
          bookingReference: bookingReferenceMap.get(r.bookingId) ?? null,
          supplierName: r.supplierName,
          amount: r.amount,
          status: r.status,
          isLate: r.isLate,
          createdAt: r.createdAt,
        })),
        amendments: amendmentRows.map(a => ({
          id: a.id,
          bookingId: a.bookingId,
          clientName: bookingNameMap.get(a.bookingId) ?? null,
          bookingReference: bookingReferenceMap.get(a.bookingId) ?? null,
          pipelineStage: a.pipelineStage,
          createdAt: a.createdAt,
        })),
        refunds: refundRows.map(r => ({
          id: r.id,
          bookingId: r.bookingId,
          clientName: bookingNameMap.get(r.bookingId) ?? null,
          bookingReference: bookingReferenceMap.get(r.bookingId) ?? null,
          pipelineStage: r.pipelineStage,
          createdAt: r.createdAt,
        })),
        flightRequests: flightRows.map(r => ({
          id: r.id,
          bookingId: r.bookingId,
          clientName: bookingNameMap.get(r.bookingId) ?? null,
          bookingReference: bookingReferenceMap.get(r.bookingId) ?? null,
          requestType: r.requestType,
          supplier: r.supplier,
          status: r.status,
          queryMessage: r.queryMessage,
          ticketingDeadline: r.ticketingDeadline,
          createdAt: r.createdAt,
        })),
        cancellations: cancellationRows.map(r => ({
          id: r.id,
          bookingId: r.bookingId,
          clientName: bookingNameMap.get(r.bookingId) ?? null,
          bookingReference: bookingReferenceMap.get(r.bookingId) ?? null,
          confirmedAt: r.confirmedAt,
          status: r.status,
        })),
      };
    }),

    myBookingsWithMissingDocs: protectedProcedure.query(async ({ ctx }) => {
      const { getReimbItemsWithMissingDocsByAgent } = await import("./db");
      const scope = await formalRequestScope(ctx);
      return scope.managed
        ? getReimbItemsWithMissingDocsByAgent(scope.ownerUserId, scope.managed)
        : readOwnAgentRows(ctx.user, ownerId =>
            getReimbItemsWithMissingDocsByAgent(ownerId, false)
          );
    }),

    // Admin: count of outstanding reimbursements (pending, not yet scheduled)
    outstandingCount: adminProcedure.query(async () => {
      const { getOutstandingReimbursementsCount } = await import("./db");
      return getOutstandingReimbursementsCount();
    }),

    // Admin: count of late reimbursements that are unactioned (isLate=true, not scheduled/paid)
    lateUnactionedCount: adminProcedure.query(async () => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return 0;
      const { reimbursementItems } = await import("../drizzle/schema");
      const { and, eq, ne } = await import("drizzle-orm");
      const rows = await db
        .select({ id: reimbursementItems.id })
        .from(reimbursementItems)
        .where(
          and(
            eq(reimbursementItems.isLate, true),
            ne(reimbursementItems.status, "scheduled"),
            ne(reimbursementItems.status, "paid")
          )
        );
      return rows.length;
    }),

    // Admin: delete a reimbursement item and all its associated docs
    deleteItem: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { deleteReimbursementItem } = await import("./db");
        await deleteReimbursementItem(input.id, ctx.user);
        return { success: true };
      }),
  }),

  // ─── Inbox / Booking Documents ───────────────────────────────────────────────
  crm: crmRouter,
  remittance: remittanceRouter,
  flightRequests: flightRequestsRouter,
  payments: paymentsRouter,
  join: joinRouter,
  recruitment: recruitmentRouter,
  recruitmentWorkflow: recruitmentWorkflowRouter,
  dashboard: dashboardRouter,
  suppliers: suppliersRouter,
  supplierIncentives: supplierIncentivesRouter,
  community: communityRouter,
  momentum: momentumRouter,
  academy: academyRouter,
  superAdmin: superAdminRouter,
  roadmap: roadmapRouter,
  fnf: fnfRouter,
  competitions: competitionsRouter,
  consumerSite: consumerSiteRouter,
  // ─── GoCardless Direct Debitt ───────────────────────────────────────────────
  gocardless: router({
    /**
     * Initiate DD setup: creates a GoCardless Billing Request + Flow and returns
     * the authorisation URL to redirect the agent to.
     */
    initDdSetup: protectedProcedure
      .input(
        z.object({
          preferredPaymentDay: z.number().int().min(1).max(28),
          origin: z.string().url(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const user = ctx.user;
        // Build name parts from full name
        const nameParts = (user.name ?? "").trim().split(/\s+/);
        const givenName = nameParts[0] ?? "";
        const familyName = nameParts.slice(1).join(" ") || undefined;

        // Create GoCardless billing request
        const brq = await createBillingRequest({
          givenName,
          familyName,
          email: user.email ?? undefined,
        });

        // Create the hosted flow
        const flow = await createBillingRequestFlow({
          billingRequestId: brq.id,
          redirectUri: `${input.origin}/dd-complete`,
          exitUri: `${input.origin}/dd-setup`,
          prefilledCustomer: {
            givenName,
            familyName,
            email: user.email ?? undefined,
          },
        });

        // Store locally
        await createGcMandate({
          userId: user.id,
          billingRequestId: brq.id,
          billingRequestFlowId: flow.id,
          preferredPaymentDay: input.preferredPaymentDay,
          joiningFeePaidAt: new Date(), // treat now as joining fee date
        });

        return { authorisationUrl: flow.authorisation_url };
      }),

    /**
     * Get the current agent's mandate + subscription status.
     */
    getMyDdStatus: protectedProcedure.query(async ({ ctx }) => {
      const mandate = await getGcMandateByUserId(ctx.user.id);
      const subscription = await getGcSubscriptionByUserId(ctx.user.id);
      return { mandate, subscription };
    }),

    /**
     * Admin: list all mandates.
     */
    adminListMandates: adminProcedure.query(async () => {
      return getAllGcMandates();
    }),

    /**
     * Admin: get payment events for a specific agent.
     */
    adminGetPaymentEvents: adminProcedure
      .input(z.object({ userId: z.number().int() }))
      .query(async ({ input }) => {
        return getPaymentEventsByUserId(input.userId);
      }),

    /**
     * Admin: get all recent failed payments across all agents.
     */
    adminGetRecentFailedPayments: adminProcedure.query(async () => {
      return getRecentFailedPayments(50);
    }),

    adminGetCurrentPaymentIssues: adminProcedure.query(async () => {
      const { getCurrentMembershipPaymentIssues } = await import(
        "./membership-payment-health"
      );
      return getCurrentMembershipPaymentIssues();
    }),

    /**
     * Admin: get mandate + subscription status for a specific agent.
     */
    adminGetDdStatus: adminProcedure
      .input(z.object({ userId: z.number().int() }))
      .query(async ({ input }) => {
        await assertAgentNotMerged(input.userId);
        const { getVerifiedMembershipSubscriptionStatus } = await import(
          "./membership-subscription-status"
        );
        const status = await getVerifiedMembershipSubscriptionStatus(
          input.userId
        );
        const { replacements, replacementHistoryAvailable } =
          await getGcMandateReplacementHistoryStateByUserId(input.userId);
        return { ...status, replacements, replacementHistoryAvailable };
      }),

    /**
     * Admin: ask an existing agent to authorise a replacement Bacs Direct Debit
     * mandate. The Billing Request contains no payment request and therefore
     * cannot collect money or create a subscription on its own.
     */
    adminRequestMandateReplacement: adminProcedure
      .input(
        z.object({
          userId: z.number().int(),
          preferredPaymentDay: z.number().int().min(1).max(28),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const agent = await getUserById(input.userId);
        if (!agent?.email)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "This agent has no portal email address.",
          });
        const openReplacement = await getOpenGcMandateReplacementByUserId(
          input.userId
        );
        if (openReplacement) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "A replacement Direct Debit request is already awaiting this agent.",
          });
        }

        const [givenName, ...familyNameParts] = (agent.name ?? "")
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        const billingRequest = await createBillingRequest({
          givenName,
          familyName: familyNameParts.join(" ") || undefined,
          email: agent.email,
        });
        const flow = await createBillingRequestFlow({
          billingRequestId: billingRequest.id,
          redirectUri:
            "https://portal.thejltgroup.co.uk/dashboard?directDebitUpdated=1",
          exitUri: "https://portal.thejltgroup.co.uk/dashboard",
          prefilledCustomer: {
            givenName,
            familyName: familyNameParts.join(" ") || undefined,
            email: agent.email,
          },
        });
        const currentMandate = await getGcMandateByUserId(input.userId);
        if (!currentMandate) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message:
              "No existing Portal Direct Debit record was found for this agent. Use the standard Direct Debit setup flow instead.",
          });
        }
        await createGcMandateReplacement({
          userId: input.userId,
          previousMandateId: currentMandate.mandateId ?? null,
          billingRequestId: billingRequest.id,
          billingRequestFlowId: flow.id,
          initiationMethod: "hosted_flow",
          status: "pending",
          preferredPaymentDay: input.preferredPaymentDay,
          initiatedById: ctx.user.id,
        });
        // Retain the old provider mandate ID in the immutable replacement audit row
        // above, then track the new hosted request on the current operational row.
        // This lets the authoritative GoCardless webhook associate the active
        // replacement with the correct agent without ever rewriting payments.
        await updateGcMandate(currentMandate.id, {
          billingRequestId: billingRequest.id,
          billingRequestFlowId: flow.id,
          status: "pending",
          preferredPaymentDay: input.preferredPaymentDay,
        });

        await sendDirectEmail({
          toEmail: agent.email,
          toName: agent.name ?? "Agent",
          subject: "Action required: update your Direct Debit details",
          html: `<p>Hi ${agent.name ?? "there"},</p><p>We need you to update the bank details used for your JLT Direct Debit.</p><p><a href="${flow.authorisation_url}">Update my Direct Debit details</a></p><p>This secure GoCardless form only authorises your new Direct Debit mandate. It does not take a payment and will not change your Portal login or commission/reimbursement bank details.</p><p>Thank you,<br>The JLT Group</p>`,
          userId: input.userId,
          triggerKey: "direct_debit_mandate_replacement",
        });

        return { success: true, authorisationUrl: flow.authorisation_url };
      }),

    /** Admin: link a mandate that an agent has already completed in GoCardless. */
    adminLinkReplacementMandate: adminProcedure
      .input(
        z.object({
          userId: z.number().int(),
          mandateId: z
            .string()
            .trim()
            .regex(/^MD/i, "Enter a GoCardless mandate ID beginning MD"),
          preferredPaymentDay: z.number().int().min(1).max(28),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const agent = await getUserById(input.userId);
        if (!agent)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Agent not found.",
          });
        const gcMandate = await getGcMandate(input.mandateId.trim());
        if (!canLinkGoCardlessMandate(gcMandate.status)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This GoCardless mandate is ${gcMandate.status} and cannot be linked.`,
          });
        }
        const currentMandate = await getGcMandateByUserId(input.userId);
        if (!currentMandate)
          throw new TRPCError({
            code: "NOT_FOUND",
            message:
              "No existing Portal Direct Debit record was found for this agent.",
          });
        if (currentMandate.mandateId === gcMandate.id)
          throw new TRPCError({
            code: "CONFLICT",
            message: "This mandate is already linked to the agent.",
          });
        await updateGcMandate(currentMandate.id, {
          mandateId: gcMandate.id,
          status: parseGoCardlessMandateStatus(gcMandate.status),
          preferredPaymentDay: input.preferredPaymentDay,
        });
        await createGcMandateReplacement({
          userId: input.userId,
          previousMandateId: currentMandate.mandateId ?? null,
          replacementMandateId: gcMandate.id,
          initiationMethod: "manual_link",
          status: gcMandate.status === "active" ? "linked" : "submitted",
          preferredPaymentDay: input.preferredPaymentDay,
          initiatedById: ctx.user.id,
          completedAt: gcMandate.status === "active" ? new Date() : null,
        });
        return { success: true, status: gcMandate.status };
      }),

    /**
     * Admin: live GoCardless collection dates for the Direct Debit CRM tab.
     * This intentionally does not predict retries: it only returns dates that
     * GoCardless has actually scheduled in its subscription/payment timeline.
     */
    adminGetPaymentSchedule: adminProcedure
      .input(z.object({ userId: z.number().int() }))
      .query(async ({ input }) => {
        const subscription = await getGcSubscriptionByUserId(input.userId);
        if (!subscription?.subscriptionId) {
          return {
            subscriptionId: null,
            items: [] as Array<{
              chargeDate: string;
              amount: number;
              currency: string;
              source: "payment_timeline" | "subscription_schedule";
              paymentId: string | null;
              followsFailure: boolean;
            }>,
            latestFailureAt: null as Date | null,
            unavailableReason:
              "No active GoCardless subscription is linked to this agent.",
          };
        }

        try {
          const [liveSubscription, paymentTimeline, paymentEvents] =
            await Promise.all([
              getGcSubscription(subscription.subscriptionId),
              listPaymentsForSubscription(subscription.subscriptionId),
              getPaymentEventsByUserId(input.userId),
            ]);

          const londonDate = (date: Date) => {
            const parts = new Intl.DateTimeFormat("en-GB", {
              timeZone: "Europe/London",
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
            }).formatToParts(date);
            const part = (type: Intl.DateTimeFormatPartTypes) =>
              parts.find(entry => entry.type === type)?.value ?? "";
            return `${part("year")}-${part("month")}-${part("day")}`;
          };
          const today = londonDate(new Date());
          const latestFailure = paymentEvents
            .filter(
              event =>
                event.eventType.includes("failed") ||
                event.eventType.includes("charged_back")
            )
            .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0];
          const latestFailureDate = latestFailure
            ? londonDate(latestFailure.occurredAt)
            : null;
          const futureStatuses = new Set([
            "pending_submission",
            "submitted",
            "confirmed",
            "pending_customer_approval",
          ]);
          const itemsByDateAndAmount = new Map<
            string,
            {
              chargeDate: string;
              amount: number;
              currency: string;
              source: "payment_timeline" | "subscription_schedule";
              paymentId: string | null;
              followsFailure: boolean;
            }
          >();

          for (const payment of paymentTimeline) {
            if (
              payment.charge_date < today ||
              !futureStatuses.has(payment.status)
            )
              continue;
            const key = `${payment.charge_date}:${payment.amount}:${payment.currency}`;
            itemsByDateAndAmount.set(key, {
              chargeDate: payment.charge_date,
              amount: payment.amount,
              currency: payment.currency || "GBP",
              source: "payment_timeline",
              paymentId: payment.id,
              followsFailure:
                !!latestFailureDate && payment.charge_date >= latestFailureDate,
            });
          }
          for (const upcoming of liveSubscription.upcoming_payments ?? []) {
            if (upcoming.charge_date < today) continue;
            const key = `${upcoming.charge_date}:${upcoming.amount}:${liveSubscription.currency || "GBP"}`;
            if (!itemsByDateAndAmount.has(key)) {
              itemsByDateAndAmount.set(key, {
                chargeDate: upcoming.charge_date,
                amount: upcoming.amount,
                currency: liveSubscription.currency || "GBP",
                source: "subscription_schedule",
                paymentId: null,
                followsFailure:
                  !!latestFailureDate &&
                  upcoming.charge_date >= latestFailureDate,
              });
            }
          }

          return {
            subscriptionId: subscription.subscriptionId,
            items: Array.from(itemsByDateAndAmount.values()).sort((a, b) =>
              a.chargeDate.localeCompare(b.chargeDate)
            ),
            latestFailureAt: latestFailure?.occurredAt ?? null,
            unavailableReason: null as string | null,
          };
        } catch (error) {
          console.warn(
            `[adminGetPaymentSchedule] Failed for user ${input.userId}:`,
            error instanceof Error ? error.message : error
          );
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message:
              "Could not read the live GoCardless payment schedule. Please retry or check GoCardless directly.",
          });
        }
      }),

    /**
     * Admin: manually create a GoCardless subscription for an agent.
     * Used when the automatic subscription creation failed or was skipped.
     */
    adminCreateSubscription: adminProcedure
      .input(
        z.object({
          userId: z.number().int(),
          dayOfMonth: z.number().int().min(1).max(28),
          mandateId: z.string().optional(), // confirmation of current linked ownership only
        })
      )
      .mutation(async ({ input, ctx }) => {
        await assertAgentNotMerged(input.userId);
        const mandate = await getGcMandateByUserId(input.userId);
        // An arbitrary provider ID is not ownership evidence. Use the existing
        // linking workflow first; overrides may only confirm the current owned ID.
        if (input.mandateId && input.mandateId !== mandate?.mandateId) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Link and verify this Bacs mandate to the agent before creating a subscription. A manual ID cannot override current ownership.",
          });
        }
        const { getVerifiedMembershipSubscriptionStatus } = await import(
          "./membership-subscription-status"
        );
        const current = await getVerifiedMembershipSubscriptionStatus(
          input.userId
        );
        if (current.status === "ready" || current.status === "exempt")
          return { ...current, success: true };
        if (!current.canCreate)
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: current.reason,
          });
        // Ordinary joins retain their strict reconciler; audited legacy/manual
        // links and replacements use the explicit duplicate-safe staff path.
        const { createAdminMembershipSubscription } = await import(
          "./admin-membership-direct-debit"
        );
        const result = await createAdminMembershipSubscription({
          userId: input.userId,
          preferredPaymentDay: input.dayOfMonth,
          ...(input.mandateId !== undefined
            ? { mandateId: input.mandateId }
            : {}),
        });
        if (result.status !== "ready" && result.status !== "exempt") {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: result.reason,
          });
        }
        // Do not notify on reads, adoption, replay or an uncertain provider/SQL outcome.
        if (
          result.status === "ready" &&
          result.created &&
          result.subscriptionId &&
          result.startDate &&
          result.amount !== undefined
        ) {
          const { sendSupportEmail } = await import("./email");
          const escape = (value: unknown) =>
            String(value ?? "").replace(
              /[&<>"']/g,
              char =>
                ({
                  "&": "&amp;",
                  "<": "&lt;",
                  ">": "&gt;",
                  '"': "&quot;",
                  "'": "&#39;",
                })[char]!
            );
          await sendSupportEmail({
            subject: `DD Subscription Created — ${result.agentName ?? input.userId}`,
            html: `<p>Admin <strong>${escape(ctx.user.name)}</strong> manually created a GoCardless subscription for agent <strong>${escape(result.agentName)}</strong> (${escape(result.agentEmail)}).</p><p>Subscription ID: <code>${escape(result.subscriptionId)}</code> | Amount: £${(result.amount / 100).toFixed(2)}/mo | Start: ${escape(result.startDate)} | Day: ${input.dayOfMonth}</p>`,
          });
        }
        return { ...result, success: true };
      }),

    /**
     * Admin: find expected current members with incomplete local DD setup.
     * Used by the dashboard alert to surface missed subscriptions.
     */
    adminGetMissedSubscriptions: adminProcedure.query(async () => {
      const { getDb } = await import("./db");
      const {
        currentMembershipSetupJoins,
        currentMembershipSetupExpected,
        currentMembershipSetupIncomplete,
        currentMembershipSetupProjection,
      } = await import("../shared/membership-subscription-setup-sql");
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message:
            "Direct Debit setup list is unavailable: database not configured.",
        });
      const result =
        await db.execute(sql`SELECT ${currentMembershipSetupProjection}
        ${currentMembershipSetupJoins}
        WHERE ${currentMembershipSetupExpected} AND ${currentMembershipSetupIncomplete}
        ORDER BY u.name ASC, u.id ASC LIMIT 100`);
      return result[0] as unknown as {
        userId: number;
        userName: string | null;
        userEmail: string | null;
        mandateId: string | null;
        mandateStatus: string | null;
        preferredPaymentDay: number | null;
        joiningFeePaidAt: Date | null;
        membershipTier: string | null;
        subscriptionId: string | null;
        subscriptionStatus: string | null;
        providerVerification: "unknown";
      }[];
    }),

    /**
     * Admin: refresh mandate status from GoCardless API and update DB row.
     * Useful when the mandates.active webhook was delayed or missed.
     */
    adminRefreshMandateStatus: adminProcedure
      .input(z.object({ userId: z.number().int() }))
      .mutation(async ({ input }) => {
        const mandate = await getGcMandateByUserId(input.userId);
        if (!mandate)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "No mandate row found for this agent",
          });
        const { getMandate, getBillingRequest } = await import("./gocardless");
        const { getDb } = await import("./db");
        const { gcMandates: gcMandatesTable } = await import(
          "../drizzle/schema"
        );
        const { eq: eqFn } = await import("drizzle-orm");
        const dbInst = await getDb();
        if (!dbInst)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "DB unavailable",
          });
        // If mandateId is missing, try to resolve it from the billing request
        let resolvedMandateId = mandate.mandateId;
        if (!resolvedMandateId && mandate.billingRequestId) {
          try {
            const brq = await getBillingRequest(mandate.billingRequestId);
            resolvedMandateId =
              brq?.links?.mandate_request_mandate ??
              brq?.links?.mandate ??
              null;
            if (resolvedMandateId) {
              // Persist the resolved mandateId so future lookups work
              await dbInst
                .update(gcMandatesTable)
                .set({ mandateId: resolvedMandateId, updatedAt: new Date() })
                .where(eqFn(gcMandatesTable.id, mandate.id));
            }
          } catch (brqErr: any) {
            console.warn(
              "[adminRefreshMandateStatus] Could not fetch billing request:",
              brqErr.message
            );
          }
        }
        if (!resolvedMandateId) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message:
              "No GoCardless mandate ID found. The billing request may not have been fulfilled yet.",
          });
        }
        const gcMandate = await getMandate(resolvedMandateId);
        const newStatus = parseGoCardlessMandateStatus(gcMandate.status);
        await dbInst
          .update(gcMandatesTable)
          .set({
            status: newStatus,
            mandateId: resolvedMandateId,
            updatedAt: new Date(),
          })
          .where(eqFn(gcMandatesTable.id, mandate.id));

        // Full re-sync by email: find the active mandate + subscription for this agent in GC,
        // regardless of whether the mandate ID has changed (e.g. reinstated subscription on new mandate)
        let subscriptionStatus: string | null = null;
        let subscriptionId: string | null = null;
        try {
          const { gcSubscriptions: gcSubsTable, users: usersTableResync } =
            await import("../drizzle/schema");
          const gcToken2 = process.env.GOCARDLESS_ACCESS_TOKEN!;
          const gcEnv2 = (
            process.env.GOCARDLESS_ENVIRONMENT || "live"
          ).toUpperCase();
          const gcBase2 =
            gcEnv2 === "LIVE"
              ? "https://api.gocardless.com"
              : "https://api-sandbox.gocardless.com";
          const gcHeaders2 = {
            Authorization: `Bearer ${gcToken2}`,
            "GoCardless-Version": "2015-07-06",
            Accept: "application/json",
          };

          // Step 1: find the GC customer by email
          const agentForResync = await dbInst
            .select({ email: usersTableResync.email })
            .from(usersTableResync)
            .where(eqFn(usersTableResync.id, input.userId))
            .limit(1)
            .then(r => r[0]);
          if (agentForResync?.email) {
            const email = agentForResync.email.toLowerCase().trim();
            // Fetch all customers, mandates, subscriptions
            const gcGetAll2 = async (resource: string) => {
              const items: any[] = [];
              let after: string | null = null;
              do {
                const url = `${gcBase2}/${resource}?limit=500${after ? `&after=${after}` : ""}`;
                const res = await fetch(url, { headers: gcHeaders2 });
                if (!res.ok) break;
                const data = (await res.json()) as any;
                items.push(...(data[resource] ?? []));
                after = data.meta?.cursors?.after ?? null;
              } while (after);
              return items;
            };
            const [allCustomers, allMandates, allSubs] = await Promise.all([
              gcGetAll2("customers"),
              gcGetAll2("mandates"),
              gcGetAll2("subscriptions"),
            ]);
            const gcCustomer = allCustomers.find(
              (c: any) => (c.email ?? "").toLowerCase().trim() === email
            );
            if (gcCustomer) {
              // Find all mandates for this customer
              const customerMandates = allMandates.filter(
                (m: any) => m.links?.customer === gcCustomer.id
              );
              // Find the best mandate: prefer active, then pending, then most recent
              const bestMandate =
                customerMandates.find((m: any) => m.status === "active") ??
                customerMandates.find((m: any) =>
                  ["pending_submission", "submitted", "pending"].includes(
                    m.status
                  )
                ) ??
                customerMandates[0];
              if (bestMandate) {
                // Update the portal mandate row with the best mandate's ID and status
                const bestMandateStatus = parseGoCardlessMandateStatus(
                  bestMandate.status
                );
                await dbInst
                  .update(gcMandatesTable)
                  .set({
                    mandateId: bestMandate.id,
                    status: bestMandateStatus,
                    updatedAt: new Date(),
                  })
                  .where(eqFn(gcMandatesTable.id, mandate.id));
                // Find the active subscription across ALL mandates for this customer
                const customerMandateIds = new Set(
                  customerMandates.map((m: any) => m.id)
                );
                const customerSubs = allSubs.filter((s: any) =>
                  customerMandateIds.has(s.links?.mandate)
                );
                const activeSub =
                  customerSubs.find((s: any) => s.status === "active") ??
                  customerSubs[0];
                if (activeSub) {
                  subscriptionStatus = activeSub.status;
                  subscriptionId = activeSub.id;
                  // Check if we have a row for this subscription ID
                  const existingSubs = await dbInst
                    .select()
                    .from(gcSubsTable)
                    .where(eqFn(gcSubsTable.subscriptionId, activeSub.id));
                  if (existingSubs.length > 0) {
                    await dbInst
                      .update(gcSubsTable)
                      .set({
                        status: activeSub.status,
                        mandateId:
                          activeSub.links?.mandate ?? resolvedMandateId,
                        nextChargeDate:
                          activeSub.upcoming_payments?.[0]?.charge_date ?? null,
                        updatedAt: new Date(),
                      })
                      .where(eqFn(gcSubsTable.subscriptionId, activeSub.id));
                  } else {
                    // Check if there's an existing sub row for this userId — update it rather than inserting a duplicate
                    const existingUserSubs = await dbInst
                      .select()
                      .from(gcSubsTable)
                      .where(eqFn(gcSubsTable.userId, input.userId));
                    if (existingUserSubs.length > 0) {
                      await dbInst
                        .update(gcSubsTable)
                        .set({
                          subscriptionId: activeSub.id,
                          status: activeSub.status,
                          mandateId:
                            activeSub.links?.mandate ?? resolvedMandateId,
                          nextChargeDate:
                            activeSub.upcoming_payments?.[0]?.charge_date ??
                            null,
                          updatedAt: new Date(),
                        })
                        .where(eqFn(gcSubsTable.userId, input.userId));
                    } else {
                      await dbInst.insert(gcSubsTable).values({
                        userId: input.userId,
                        mandateId:
                          activeSub.links?.mandate ?? resolvedMandateId,
                        subscriptionId: activeSub.id,
                        status: activeSub.status,
                        amount: activeSub.amount,
                        currency: activeSub.currency ?? "GBP",
                        startDate:
                          activeSub.start_date ??
                          new Date().toISOString().slice(0, 10),
                        dayOfMonth: activeSub.day_of_month ?? null,
                        nextChargeDate:
                          activeSub.upcoming_payments?.[0]?.charge_date ?? null,
                      });
                    }
                  }
                }
              }
            }
          }
        } catch (subErr: any) {
          console.warn(
            "[adminRefreshMandateStatus] Could not refresh subscription:",
            subErr.message
          );
        }

        return {
          status: gcMandate.status,
          mandateId: resolvedMandateId,
          subscriptionStatus,
          subscriptionId,
        };
      }),

    /**
     * ADMIN — Sync all GoCardless subscriptions and mandate statuses into the portal DB.
     */
    syncSubscriptions: adminProcedure.mutation(async () => {
      const gcToken = process.env.GOCARDLESS_ACCESS_TOKEN;
      if (!gcToken)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "GoCardless token not configured",
        });
      const gcEnv = (
        process.env.GOCARDLESS_ENVIRONMENT || "live"
      ).toUpperCase();
      const gcBase =
        gcEnv === "LIVE"
          ? "https://api.gocardless.com"
          : "https://api-sandbox.gocardless.com";

      const gcHeaders = () => ({
        Authorization: `Bearer ${gcToken}`,
        "GoCardless-Version": "2015-07-06",
        Accept: "application/json",
      });

      async function gcGetAll(resource: string) {
        const all: any[] = [];
        let after: string | null = null;
        while (true) {
          const qs = after ? `?after=${after}&limit=200` : "?limit=200";
          const res = await fetch(`${gcBase}/${resource}${qs}`, {
            headers: gcHeaders(),
          });
          if (!res.ok)
            throw new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message: `GoCardless API error ${res.status}`,
            });
          const data = (await res.json()) as any;
          all.push(...(data[resource] ?? []));
          if (data.meta?.cursors?.after) after = data.meta.cursors.after;
          else break;
        }
        return all;
      }

      const [gcSubs, gcMandatesList] = await Promise.all([
        gcGetAll("subscriptions"),
        gcGetAll("mandates"),
      ]);

      const { getDb } = await import("./db");
      const dbInst = await getDb();
      if (!dbInst)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database not available",
        });

      const { gcMandates: gcMandatesTable, gcSubscriptions: gcSubsTable } =
        await import("../drizzle/schema");
      const { eq: eqFn } = await import("drizzle-orm");

      // Build lookup maps
      const portalMandates = await dbInst.select().from(gcMandatesTable);
      const mandateByGcId: Record<string, (typeof portalMandates)[0]> = {};
      for (const m of portalMandates) {
        if (m.mandateId) mandateByGcId[m.mandateId] = m;
      }

      const portalSubsList = await dbInst.select().from(gcSubsTable);
      const subByGcId: Record<string, (typeof portalSubsList)[0]> = {};
      for (const s of portalSubsList) {
        if (s.subscriptionId) subByGcId[s.subscriptionId] = s;
      }

      let created = 0,
        updated = 0,
        mandatesUpdated = 0;
      const validSubStatuses = [
        "active",
        "paused",
        "cancelled",
        "finished",
      ] as const;
      type SubStatus = (typeof validSubStatuses)[number];

      for (const gcSub of gcSubs) {
        const mandateGcId = gcSub.links?.mandate;
        const portalMandate = mandateByGcId[mandateGcId];
        if (!portalMandate) continue;
        const status: SubStatus = validSubStatuses.includes(gcSub.status)
          ? gcSub.status
          : "cancelled";
        const nextChargeDate =
          gcSub.upcoming_payments?.[0]?.charge_date ?? null;
        const existing = subByGcId[gcSub.id];
        if (!existing) {
          await dbInst.insert(gcSubsTable).values({
            userId: portalMandate.userId,
            mandateId: portalMandate.mandateId ?? mandateGcId,
            subscriptionId: gcSub.id,
            amount: gcSub.amount,
            currency: "GBP",
            startDate:
              gcSub.start_date ?? new Date().toISOString().slice(0, 10),
            dayOfMonth: gcSub.day_of_month ?? null,
            nextChargeDate,
            status,
          });
          created++;
        } else if (
          existing.status !== status ||
          existing.nextChargeDate !== nextChargeDate ||
          existing.amount !== gcSub.amount
        ) {
          await dbInst
            .update(gcSubsTable)
            .set({
              status,
              nextChargeDate,
              amount: gcSub.amount,
              updatedAt: new Date(),
            })
            .where(eqFn(gcSubsTable.id, existing.id));
          updated++;
        }
      }

      // Update mandate statuses
      for (const gcM of gcMandatesList) {
        const portalMandate = mandateByGcId[gcM.id];
        if (!portalMandate) continue;
        const newStatus = parseGoCardlessMandateStatus(gcM.status);
        if (portalMandate.status !== newStatus) {
          await dbInst
            .update(gcMandatesTable)
            .set({ status: newStatus, updatedAt: new Date() })
            .where(eqFn(gcMandatesTable.id, portalMandate.id));
          mandatesUpdated++;
        }
      }

      return {
        totalGcSubscriptions: gcSubs.length,
        activeSubscriptions: gcSubs.filter((s: any) => s.status === "active")
          .length,
        subscriptionsCreated: created,
        subscriptionsUpdated: updated,
        mandatesUpdated,
      };
    }),

    /**
     * ADMIN — Reconcile unlinked GoCardless subscriptions.
     * Finds active agents with no gc_subscription row, looks them up in GoCardless
     * by email, and auto-links any active subscription found.
     */
    reconcileUnlinked: adminProcedure.mutation(async ({ ctx }) => {
      const gcToken = process.env.GOCARDLESS_ACCESS_TOKEN;
      if (!gcToken)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "GoCardless token not configured",
        });
      const gcEnv = (
        process.env.GOCARDLESS_ENVIRONMENT || "live"
      ).toUpperCase();
      const gcBase =
        gcEnv === "LIVE"
          ? "https://api.gocardless.com"
          : "https://api-sandbox.gocardless.com";
      const gcHeaders = () => ({
        Authorization: `Bearer ${gcToken}`,
        "GoCardless-Version": "2015-07-06",
        Accept: "application/json",
      });

      const { listGoCardlessEmailLinkResources } = await import(
        "./gocardless-email-link"
      );
      const readDeadline = Date.now() + 90_000;
      async function gcGetAll(
        resource: "customers" | "mandates" | "subscriptions"
      ) {
        return listGoCardlessEmailLinkResources(resource, async path => {
          if (Date.now() >= readDeadline)
            throw new Error(
              "GoCardless bulk lookup was incomplete; no links have been changed."
            );
          const res = await fetch(`${gcBase}${path}`, {
            method: "GET",
            headers: gcHeaders(),
            signal: AbortSignal.timeout(
              Math.min(25_000, Math.max(1, readDeadline - Date.now()))
            ),
          });
          if (!res.ok)
            throw new Error(
              `GoCardless lookup failed (HTTP ${res.status}); no links have been changed.`
            );
          return res.json();
        });
      }

      const { getDb } = await import("./db");
      const dbInst = await getDb();
      if (!dbInst)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database not available",
        });

      const {
        users: usersTable,
        agentCrmProfiles,
        gcMandates: gcMandatesTable,
        gcSubscriptions: gcSubsTable,
      } = await import("../drizzle/schema");
      const { eq: eqFn } = await import("drizzle-orm");

      // Find active agents with no active gc_subscription
      // Include all portal users regardless of agentStatus so agents not yet
      // marked 'active' but with an existing GC subscription still get linked
      const allAgents = await dbInst
        .select({
          id: usersTable.id,
          name: usersTable.name,
          email: usersTable.email,
          role: usersTable.role,
        })
        .from(usersTable)
        .innerJoin(
          agentCrmProfiles,
          eqFn(agentCrmProfiles.userId, usersTable.id)
        )
        .where(eqFn(usersTable.role, "agent"));

      const agentsWithActiveSub = await dbInst
        .select({ userId: gcSubsTable.userId })
        .from(gcSubsTable)
        .where(eqFn(gcSubsTable.status, "active"));

      const linkedUserIds = new Set(agentsWithActiveSub.map(r => r.userId));
      const unlinkedAgents = allAgents.filter(a => !linkedUserIds.has(a.id));

      if (unlinkedAgents.length === 0) {
        return {
          totalChecked: 0,
          linked: 0,
          notFound: 0,
          errors: 0,
          results: [],
        };
      }

      // Bulk fetch all GC customers, mandates, subscriptions
      const [gcCustomers, gcMandatesList, gcSubsList] = await Promise.all([
        gcGetAll("customers"),
        gcGetAll("mandates"),
        gcGetAll("subscriptions"),
      ]);

      const { selectGoCardlessEmailLink } = await import(
        "./gocardless-email-link"
      );
      const { mirrorGoCardlessEmailLink } = await import(
        "./gocardless-email-link-store"
      );
      const results: Array<{
        name: string;
        email: string;
        status: "linked" | "not_found" | "error";
        subscriptionId?: string;
        error?: string;
      }> = [];
      for (const agent of unlinkedAgents) {
        try {
          const email = (agent.email ?? "").toLowerCase().trim();
          const matchingCustomers = gcCustomers.filter(
            (customer: any) =>
              (customer.email ?? "").toLowerCase().trim() === email
          );
          if (!email || !matchingCustomers.length) {
            results.push({
              name: agent.name ?? "",
              email: agent.email ?? "",
              status: "not_found",
            });
            continue;
          }
          const customerIds = new Set(
            matchingCustomers.map((customer: any) => customer.id)
          );
          const matchingMandates = gcMandatesList.filter((mandate: any) =>
            customerIds.has(mandate.links?.customer)
          );
          const mandateIds = new Set(
            matchingMandates.map((mandate: any) => mandate.id)
          );
          const matchingSubscriptions = gcSubsList.filter((subscription: any) =>
            mandateIds.has(subscription.links?.mandate)
          );
          const selection = selectGoCardlessEmailLink(
            email,
            matchingCustomers,
            matchingMandates,
            matchingSubscriptions
          );
          if (!selection.subscription) {
            results.push({
              name: agent.name ?? "",
              email: agent.email ?? "",
              status: "not_found",
            });
            continue;
          }
          await mirrorGoCardlessEmailLink(agent, selection, {
            id: ctx.user.id,
            name: ctx.user.name ?? null,
          });
          results.push({
            name: agent.name ?? "",
            email: agent.email ?? "",
            status: "linked",
            subscriptionId: selection.subscription.id,
          });
        } catch (err: any) {
          results.push({
            name: agent.name ?? "",
            email: agent.email ?? "",
            status: "error",
            error: err.message,
          });
        }
      }

      return {
        totalChecked: unlinkedAgents.length,
        linked: results.filter(r => r.status === "linked").length,
        notFound: results.filter(r => r.status === "not_found").length,
        errors: results.filter(r => r.status === "error").length,
        results,
      };
    }),

    /**
     * ADMIN — Manually link a specific agent's GoCardless subscription by their email.
     * Looks up the agent's email in GoCardless, finds their active mandate + subscription,
     * and inserts the rows into gc_mandates and gc_subscriptions.
     */
    linkByEmail: adminProcedure
      .input(
        z.object({
          userId: z.number().int().positive(),
          overrideEmail: z.string().trim().email().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const gcToken = process.env.GOCARDLESS_ACCESS_TOKEN;
        if (!gcToken)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "GoCardless token not configured",
          });
        const gcEnv = (
          process.env.GOCARDLESS_ENVIRONMENT || "live"
        ).toUpperCase();
        const gcBase =
          gcEnv === "LIVE"
            ? "https://api.gocardless.com"
            : "https://api-sandbox.gocardless.com";
        const { getDb } = await import("./db");
        const dbInst = await getDb();
        if (!dbInst)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Database not available",
          });
        const { users: usersTable } = await import("../drizzle/schema");
        const { eq: eqFn } = await import("drizzle-orm");
        const [agent] = await dbInst
          .select({
            id: usersTable.id,
            email: usersTable.email,
            name: usersTable.name,
            role: usersTable.role,
          })
          .from(usersTable)
          .where(eqFn(usersTable.id, input.userId));
        if (!agent || agent.role !== "agent")
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Agent account not found",
          });
        const email = (input.overrideEmail ?? agent.email ?? "")
          .toLowerCase()
          .trim();
        if (!email)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Enter the exact email used by this agent in GoCardless.",
          });
        const { lookupGoCardlessEmailLink } = await import(
          "./gocardless-email-link"
        );
        const { mirrorGoCardlessEmailLink } = await import(
          "./gocardless-email-link-store"
        );
        const deadline = Date.now() + 90_000;
        let selection;
        try {
          selection = await lookupGoCardlessEmailLink(email, async path => {
            if (Date.now() >= deadline)
              throw new Error(
                "GoCardless email lookup timed out before it was complete. No records have been linked; try again."
              );
            const response = await fetch(`${gcBase}${path}`, {
              method: "GET",
              headers: {
                Authorization: `Bearer ${gcToken}`,
                "GoCardless-Version": "2015-07-06",
                Accept: "application/json",
              },
              signal: AbortSignal.timeout(
                Math.min(25_000, Math.max(1, deadline - Date.now()))
              ),
            });
            if (!response.ok)
              throw new Error(
                `GoCardless lookup failed (HTTP ${response.status}). No records have been linked; try again.`
              );
            return response.json();
          });
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              error instanceof Error
                ? error.message
                : "GoCardless lookup was incomplete. No records have been linked.",
          });
        }
        const result = await mirrorGoCardlessEmailLink(
          agent,
          selection,
          { id: ctx.user.id, name: ctx.user.name ?? null },
          { usesLoginEmail: input.overrideEmail === undefined }
        );
        return {
          ...result,
          matchingCustomerCount: selection.matchingCustomerCount,
        };
      }),

    /**
     * Send a single backdated receipt for a specific payment that was never sent.
     * Used by admins to manually trigger a receipt email for a known payment ID.
     */
    sendReceipt: adminProcedure
      .input(
        z.object({
          paymentId: z.string(),
          userId: z.number().int(),
          amountPence: z.number().int(),
          paymentDate: z.string(), // e.g. "29 June 2026"
        })
      )
      .mutation(async ({ input }) => {
        const { ENV } = await import("./_core/env");
        const token = ENV.exportTriggerToken;
        if (!token)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Export trigger token not configured",
          });
        const baseUrl =
          process.env.PORTAL_BASE_URL ?? "https://portal.thejltgroup.co.uk";
        const url = `${baseUrl}/api/dd/send-receipt?paymentId=${encodeURIComponent(input.paymentId)}&userId=${input.userId}&amount=${input.amountPence}&date=${encodeURIComponent(input.paymentDate)}`;
        const resp = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = (await resp.json()) as {
          ok: boolean;
          message?: string;
          error?: string;
        };
        if (!resp.ok || !json.ok) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: json.error ?? json.message ?? "Failed to send receipt",
          });
        }
        return { success: true, message: json.message ?? "Receipt sent" };
      }),

    /**
     * Admin: payment gap report — active/in_notice agents with no GC mandate or Stripe subscription,
     * excluding payment-exempt agents (Duo/Trio secondary members).
     */
    paymentGapReport: adminProcedure.query(async () => {
      const { getDb } = await import("./db");
      const {
        users: usersTable,
        agentCrmProfiles: crmTable,
        gcMandates: gcMandatesTable,
        gcSubscriptions: gcSubsTable,
      } = await import("../drizzle/schema");
      const { eq: eqFn, inArray, isNotNull } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];

      // All active/in_notice agents with their CRM profile
      const agents = await db
        .select({
          id: usersTable.id,
          name: usersTable.name,
          email: usersTable.email,
          portalStatus: usersTable.portalStatus,
          membershipTier: crmTable.membershipTier,
          monthlySub: crmTable.monthlySub,
          paymentExempt: crmTable.paymentExempt,
          paymentExemptReason: crmTable.paymentExemptReason,
          dateJoined: crmTable.dateJoined,
        })
        .from(usersTable)
        .leftJoin(crmTable, eqFn(crmTable.userId, usersTable.id))
        .where(inArray(usersTable.portalStatus, ["active", "in_notice"]))
        .orderBy(usersTable.name);

      const agentIds = agents.map(a => a.id);
      if (!agentIds.length) return [];

      // Agents with an active GC mandate
      const gcMandates = await db
        .select({ userId: gcMandatesTable.userId })
        .from(gcMandatesTable)
        .where(
          inArray(gcMandatesTable.status, [
            "active",
            "submitted",
            "pending_submission",
          ])
        )
        .then(rows => new Set(rows.map(r => r.userId)));

      // Agents with an active GC subscription
      const gcSubs = await db
        .select({ userId: gcSubsTable.userId })
        .from(gcSubsTable)
        .where(eqFn(gcSubsTable.status, "active"))
        .then(rows => new Set(rows.map(r => r.userId)));

      return agents
        .filter(a => !a.paymentExempt)
        .map(a => ({
          ...a,
          hasGcMandate: gcMandates.has(a.id),
          hasGcSubscription: gcSubs.has(a.id),
          hasPayment: gcMandates.has(a.id) || gcSubs.has(a.id),
        }))
        .filter(a => !a.hasPayment);
    }),
  }),
  inbox: router({
    // Admin: get IMAP config (password masked)
    getConfig: adminProcedure.query(async () => {
      const config = await getImapConfig();
      if (!config) return null;
      return {
        host: config.host,
        port: config.port,
        email: config.email,
        useSsl: config.useSsl,
        agentAccessEnabled: config.agentAccessEnabled,
        isConfigured: !!config.host,
        updatedAt: config.updatedAt,
      };
    }),

    // Admin: save IMAP config (encrypts password)
    saveConfig: adminProcedure
      .input(
        z.object({
          host: z.string().min(1),
          port: z.number().int().min(1).max(65535),
          email: z.string().email(),
          password: z.string().optional(),
          useSsl: z.boolean(),
          agentAccessEnabled: z.boolean().optional(),
        })
      )
      .mutation(async ({ input }) => {
        let passwordEncrypted = "";
        if (input.password && input.password.length > 0) {
          passwordEncrypted = encryptPassword(input.password);
        } else {
          const existing = await getImapConfig();
          passwordEncrypted = existing?.passwordEncrypted ?? "";
        }
        await upsertImapConfig({
          host: input.host,
          port: input.port,
          email: input.email,
          passwordEncrypted,
          useSsl: input.useSsl,
          agentAccessEnabled: input.agentAccessEnabled ?? false,
        });
        return { success: true };
      }),

    // Admin: test IMAP connection
    testConnection: adminProcedure
      .input(
        z.object({
          host: z.string().min(1),
          port: z.number().int(),
          email: z.string().email(),
          password: z.string().optional(),
          useSsl: z.boolean(),
        })
      )
      .mutation(async ({ input }) => {
        let password = input.password ?? "";
        if (!password) {
          const existing = await getImapConfig();
          password = existing
            ? decryptPassword(existing.passwordEncrypted)
            : "";
        }
        const imapsLib = await import("imap-simple");
        try {
          const conn = await imapsLib.connect({
            imap: {
              user: input.email,
              password,
              host: input.host,
              port: input.port,
              tls: input.useSsl,
              tlsOptions: { rejectUnauthorized: false },
              authTimeout: 8000,
              connTimeout: 10000,
            },
          });
          conn.end();
          return { success: true, message: "Connection successful" };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          return { success: false, message: `Connection failed: ${msg}` };
        }
      }),

    // Admin: import status
    importStatus: adminProcedure.query(async () => {
      const [count, lastImport] = await Promise.all([
        getCachedEmailCount(),
        getLastImportTime(),
      ]);
      return {
        cachedEmailCount: count,
        lastImportedAt: lastImport,
      };
    }),

    // Admin: trigger manual full import (fire-and-forget to avoid Cloud Run 180s timeout)
    triggerImport: adminProcedure.mutation(async () => {
      const config = await getImapConfig();
      if (!config || !config.host) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "IMAP is not configured. Please configure it first.",
        });
      }
      const password = decryptPassword(config.passwordEncrypted);
      const imapConn = {
        host: config.host,
        port: config.port,
        email: config.email,
        password,
        useSsl: config.useSsl,
      };
      // Fire-and-forget: respond immediately, import runs in background
      // This avoids the 180s Cloud Run request timeout on large mailboxes
      setImmediate(async () => {
        try {
          const stats = await importInbox(imapConn, undefined, undefined);
          console.log(
            `[InboxImport] Manual full import done — ${stats.imported} new, ${stats.skipped} skipped, ${stats.errors} errors`
          );
        } catch (err: unknown) {
          console.error("[InboxImport] Manual full import failed:", err);
        }
      });
      return {
        success: true,
        message: "Import started in background. Check back in a few minutes.",
      };
    }),

    // Admin: list audit logs
    auditLogs: adminProcedure
      .input(
        z.object({
          limit: z.number().default(100),
          offset: z.number().default(0),
        })
      )
      .query(async ({ input }) => {
        return listInboxAuditLogs(input.limit, input.offset);
      }),

    // Agent/Admin: search booking documents
    // Agents can only access if agentAccessEnabled is true
    search: protectedProcedure
      .input(
        z.object({
          guestName: z.string().min(2),
          departureDate: z.string().min(1),
          bookingReference: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        // Check feature flag for agents
        if (ctx.user.role === "agent") {
          const config = await getImapConfig();
          if (!config?.agentAccessEnabled) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message:
                "Booking Documents search is not yet available. Please contact an administrator.",
            });
          }
        }

        const cachedCount = await getCachedEmailCount();
        if (cachedCount === 0) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "No emails have been imported yet. Please ask an administrator to run an import.",
          });
        }

        const results = await searchCachedEmails({
          guestName: input.guestName,
          departureDate: input.departureDate,
          bookingReference: input.bookingReference,
        });

        // Audit log
        await createInboxAuditLog({
          userId: ctx.user.id,
          guestName: input.guestName,
          departureDate: input.departureDate,
          bookingReference: input.bookingReference ?? null,
          resultsCount: results.length,
        });

        return results.map(r => ({
          uid: r.uid,
          subject: r.subject,
          from: r.from,
          date: r.date,
          snippet: r.snippet,
          bodyText: r.bodyText,
          bodyHtml: r.bodyHtml,
          attachments: r.attachments,
          matchReasons: r.matchReasons,
          score: r.score,
        }));
      }),

    // Agent/Admin: check if inbox search is available
    // Auto-enabled for all users if IMAP is configured (no manual toggle needed)
    isAvailable: protectedProcedure.query(async ({ ctx }) => {
      if (ctx.user.role === "admin" || ctx.user.role === "super_admin")
        return true;
      const config = await getImapConfig();
      // Auto-enable for agents if IMAP is configured (host + email present)
      if (config?.host && config?.email) return true;
      return config?.agentAccessEnabled ?? false;
    }),

    // Agent/Admin: list the agent's own bookings for the search dropdown
    // Agents see only their own bookings; admins see all bookings
    listAgentBookings: protectedProcedure.query(async ({ ctx }) => {
      const { bookings: bookingsTable, users: usersTable } = await import(
        "../drizzle/schema"
      );
      const { desc: drizzleDesc, eq: drizzleEq } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) return [];
      const isAdmin =
        ctx.user.role === "admin" || ctx.user.role === "super_admin";
      const rows = isAdmin
        ? await db
            .select({
              id: bookingsTable.id,
              clientName: bookingsTable.clientName,
              departureDate: bookingsTable.departureDate,
              destination: bookingsTable.destination,
              topdogRef: bookingsTable.topdogRef,
              crmRef: bookingsTable.crmRef,
              agentName: usersTable.name,
            })
            .from(bookingsTable)
            .leftJoin(
              usersTable,
              drizzleEq(bookingsTable.agentId, usersTable.id)
            )
            .orderBy(drizzleDesc(bookingsTable.departureDate))
            .limit(500)
        : await db
            .select({
              id: bookingsTable.id,
              clientName: bookingsTable.clientName,
              departureDate: bookingsTable.departureDate,
              destination: bookingsTable.destination,
              topdogRef: bookingsTable.topdogRef,
              crmRef: bookingsTable.crmRef,
              agentName: usersTable.name,
            })
            .from(bookingsTable)
            .leftJoin(
              usersTable,
              drizzleEq(bookingsTable.agentId, usersTable.id)
            )
            .where(drizzleEq(bookingsTable.agentId, ctx.user.id))
            .orderBy(drizzleDesc(bookingsTable.departureDate))
            .limit(500);
      return rows.map(r => ({
        id: r.id,
        clientName: r.clientName,
        departureDate: r.departureDate
          ? new Date(r.departureDate).toISOString().slice(0, 10)
          : null,
        destination: r.destination ?? null,
        topdogRef: r.topdogRef ?? null,
        crmRef: r.crmRef ?? null,
        agentName: r.agentName ?? null,
      }));
    }),

    // Agent/Admin: search inbox scoped to a specific booking
    // Agents can only search their own bookings; admins can search any booking
    searchForBooking: protectedProcedure
      .input(
        z.object({
          bookingId: z.number().int(),
          extraRef: z.string().optional(), // optional extra supplier reference
        })
      )
      .mutation(async ({ input, ctx }) => {
        // Resolve the booking and verify ownership
        const booking = await getBookingById(input.bookingId);
        if (!booking)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Booking not found.",
          });
        const isAdmin =
          ctx.user.role === "admin" || ctx.user.role === "super_admin";
        if (!isAdmin && booking.agentId !== ctx.user.id) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You can only search documents for your own bookings.",
          });
        }

        // Check IMAP is configured
        const config = await getImapConfig();
        if (!config?.host) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Email inbox is not configured. Please contact an administrator.",
          });
        }

        const cachedCount = await getCachedEmailCount();
        if (cachedCount === 0) {
          // Return empty results rather than throwing — more user-friendly
          return { results: [], cachedCount: 0, bookingId: input.bookingId };
        }

        const departureDate = booking.departureDate
          ? new Date(booking.departureDate).toISOString().slice(0, 10)
          : undefined;

        const results = await searchCachedEmails({
          guestName: booking.clientName,
          departureDate: departureDate ?? "",
          bookingReference:
            input.extraRef ?? booking.topdogRef ?? booking.crmRef ?? undefined,
        });

        // Audit log
        await createInboxAuditLog({
          userId: ctx.user.id,
          guestName: booking.clientName,
          departureDate: departureDate ?? "",
          bookingReference:
            input.extraRef ?? booking.topdogRef ?? booking.crmRef ?? null,
          resultsCount: results.length,
        });

        return {
          results: results.map(r => ({
            uid: r.uid,
            subject: r.subject,
            from: r.from,
            date: r.date,
            snippet: r.snippet,
            bodyText: r.bodyText,
            bodyHtml: r.bodyHtml,
            attachments: r.attachments,
            matchReasons: r.matchReasons,
            score: r.score,
          })),
          cachedCount,
          bookingId: input.bookingId,
        };
      }),

    // Agent/Admin: link a cached email to a booking
    linkEmail: protectedProcedure
      .input(
        z.object({
          bookingId: z.number().int(),
          emailUid: z.string().min(1),
          note: z.string().max(500).optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const email = await getCachedEmailByUid(input.emailUid);
        if (!email)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Email not found in cache.",
          });
        const link = await linkEmailToBooking({
          bookingId: input.bookingId,
          cachedEmailId: email.id,
          linkedBy: ctx.user.id,
          note: input.note,
        });
        return { success: true, linkId: link?.id };
      }),

    // Agent/Admin: unlink a cached email from a booking
    unlinkEmail: protectedProcedure
      .input(z.object({ linkId: z.number().int() }))
      .mutation(async ({ input, ctx }) => {
        await unlinkEmailFromBooking(input.linkId, ctx.user.id);
        return { success: true };
      }),

    // Agent/Admin: get all emails linked to a booking
    getLinkedEmails: protectedProcedure
      .input(z.object({ bookingId: z.number().int() }))
      .query(async ({ input }) => {
        const rows = await getLinkedEmailsForBooking(input.bookingId);
        return rows.map(r => ({
          linkId: r.linkId,
          note: r.note,
          linkedAt: r.linkedAt,
          linkedByName: r.linkedByName,
          emailId: r.emailId,
          uid: r.uid,
          subject: r.subject,
          fromAddress: r.fromAddress,
          fromName: r.fromName,
          emailDate: r.emailDate,
          snippet: r.snippet,
          bodyHtml: r.bodyHtml ?? "",
          hasAttachments: r.hasAttachments,
          attachmentNames: r.attachmentNames
            ? (JSON.parse(r.attachmentNames) as string[])
            : [],
          s3Keys: r.s3Keys
            ? (JSON.parse(r.s3Keys) as Array<{
                filename: string;
                contentType: string;
                s3Key: string;
                s3Url: string;
                size: number;
              }>)
            : [],
        }));
      }),

    // Agent/Admin: get a signed download URL for an attachment by s3Key
    getAttachmentUrl: protectedProcedure
      .input(z.object({ emailUid: z.string(), s3Key: z.string() }))
      .query(async ({ input }) => {
        const email = await getCachedEmailByUid(input.emailUid);
        if (!email)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Email not found.",
          });
        const s3Keys: Array<{
          filename: string;
          contentType: string;
          s3Key: string;
          s3Url: string;
          size: number;
        }> = email.s3Keys ? JSON.parse(email.s3Keys) : [];
        const att = s3Keys.find(a => a.s3Key === input.s3Key);
        if (!att)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Attachment not found.",
          });
        // S3 bucket is public — return the direct URL
        return {
          url: att.s3Url,
          filename: att.filename,
          contentType: att.contentType,
        };
      }),

    // Agent/Admin: get the full email body for download as .eml-style text
    getEmailBody: protectedProcedure
      .input(z.object({ emailUid: z.string() }))
      .query(async ({ input }) => {
        const email = await getCachedEmailByUid(input.emailUid);
        if (!email)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Email not found.",
          });
        return {
          subject: email.subject,
          fromName: email.fromName,
          fromAddress: email.fromAddress,
          emailDate: email.emailDate,
          bodyText: email.bodyText ?? "",
          bodyHtml: email.bodyHtml ?? "",
          attachmentNames: email.attachmentNames
            ? (JSON.parse(email.attachmentNames) as string[])
            : [],
          s3Keys: email.s3Keys
            ? (JSON.parse(email.s3Keys) as Array<{
                filename: string;
                contentType: string;
                s3Key: string;
                s3Url: string;
                size: number;
              }>)
            : [],
        };
      }),
  }),

  // ── Booking Documents ────────────────────────────────────────────────────────
  bookingDocs: router({
    // Agent/Admin: list documents for a booking
    list: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        await getBookingActorScope(ctx, "read");
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const scope = await assertBookingActorAccess(ctx, booking, "read");
        const { bookingDocuments } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db) return [];
        const docs = await db
          .select()
          .from(bookingDocuments)
          .where(eq(bookingDocuments.bookingId, input.bookingId))
          .orderBy(bookingDocuments.createdAt);
        // Never manufacture an R2 URL for an original CloudFront object.
        // Receipts belong to Messages, not the standalone document list.
        return docs
          .filter(doc => !isSharedMessageReceipt(doc))
          .map(doc => ({
            ...doc,
            fileUrl:
              scope.managed || isEncryptedBookingDocument(doc)
                ? bookingDocumentDownloadUrl(doc.id)
                : (canonicalBookingDocumentProvider(doc)?.url ?? doc.fileUrl),
          }));
      }),

    // Agent/Admin: upload a document to a booking
    upload: protectedProcedure
      .input(
        z.object({
          bookingId: z.number(),
          docType: z.enum(["invoice", "atol", "other"]),
          displayName: z.string().min(1).max(255),
          fileBase64: z.string(),
          filename: z.string(),
          mimeType: z.string().default("application/octet-stream"),
          fileSize: z.number().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { isAllowedMimeType, ALLOWED_TYPES_LABEL } = await import(
          "../shared/uploadValidation"
        );
        if (!isAllowedMimeType(input.mimeType, input.filename)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Only ${ALLOWED_TYPES_LABEL} files are allowed.`,
          });
        }
        await getBookingActorScope(ctx, "operate");
        const { bookingDocuments } = await import("../drizzle/schema");
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const booking = await getBookingById(input.bookingId);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
        const scope = await assertBookingActorAccess(ctx, booking, "operate");
        const buffer = Buffer.from(input.fileBase64, "base64");
        if (buffer.length > 20 * 1024 * 1024 || !buffer.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Document must contain 1 byte to 20 MB.",
          });
        if (scope.managed) {
          const { storagePutEncrypted } = await import("./storage");
          const { eq } = await import("drizzle-orm");
          const key = `${SHARED_BOOKING_DOCUMENT_PREFIX}/${input.bookingId}/${nanoid(24)}.enc`;
          await storagePutEncrypted(key, buffer);
          return withBookingActorWrite(ctx, input.bookingId, async writer => {
            const lockedBooking = await getBookingById(input.bookingId, writer);
            if (!lockedBooking) throw new TRPCError({ code: "NOT_FOUND" });
            await assertBookingActorAccess(ctx, lockedBooking, "operate");
            const connection = writer ?? db;
            const result = await connection
              .insert(bookingDocuments)
              .values({
                bookingId: input.bookingId,
                uploadedById: ctx.user.id,
                uploadedByName: ctx.user.name ?? null,
                docType: input.docType,
                displayName: input.displayName,
                fileKey: key,
                fileUrl: "",
                mimeType: input.mimeType,
                fileSize: buffer.length,
              });
            const id = Number(
              (result as any)[0]?.insertId ?? (result as any).insertId
            );
            if (!Number.isSafeInteger(id) || id < 1)
              throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
            const url = bookingDocumentDownloadUrl(id);
            await connection
              .update(bookingDocuments)
              .set({ fileUrl: url })
              .where(eq(bookingDocuments.id, id));
            await createNote(
              {
                bookingId: input.bookingId,
                authorId: ctx.user.id,
                content: `[Document] ${ctx.user.name ?? "User"} uploaded "${input.displayName}" (${input.docType}).`,
                isInternal: false,
              },
              writer
            );
            return { success: true, url, docId: id };
          });
        }
        const ext = input.filename.split(".").pop() ?? "bin";
        const fileKey = `booking-docs/${input.bookingId}/${nanoid(12)}-${Date.now()}.${ext}`;
        let url: string;
        try {
          ({ url } = await storagePut(fileKey, buffer, input.mimeType));
        } catch (storageErr: any) {
          console.error(
            "[uploadBookingDoc] storagePut failed:",
            storageErr?.message
          );
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message:
              storageErr?.message ??
              "Failed to upload document — please try again or contact support",
          });
        }
        await db.insert(bookingDocuments).values({
          bookingId: input.bookingId,
          uploadedById: ctx.user.id,
          uploadedByName: ctx.user.name ?? null,
          docType: input.docType,
          displayName: input.displayName,
          fileUrl: url,
          fileKey,
          mimeType: input.mimeType,
          fileSize: input.fileSize ?? buffer.length,
        });
        // Audit note on the booking
        await createNote({
          bookingId: input.bookingId,
          authorId: ctx.user.id,
          content: `[Document] ${ctx.user.name ?? "User"} uploaded "${input.displayName}" (${input.docType}).`,
          isInternal: false,
        });
        return { success: true, url, docId: null };
      }),

    // Admin only: rename a document
    rename: protectedProcedure
      .input(
        z.object({ docId: z.number(), displayName: z.string().min(1).max(255) })
      )
      .mutation(async ({ input, ctx }) => {
        if (!["admin", "super_admin"].includes(ctx.user.role))
          throw new TRPCError({ code: "FORBIDDEN" });
        const { bookingDocuments } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        await db
          .update(bookingDocuments)
          .set({ displayName: input.displayName })
          .where(eq(bookingDocuments.id, input.docId));
        return { success: true };
      }),

    // Admin only: delete a document
    delete: protectedProcedure
      .input(z.object({ docId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        if (!["admin", "super_admin"].includes(ctx.user.role))
          throw new TRPCError({ code: "FORBIDDEN" });
        const { bookingDocuments } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        await db
          .delete(bookingDocuments)
          .where(eq(bookingDocuments.id, input.docId));
        return { success: true };
      }),
  }),

  // ─── API Keys (CRM Integration) ─────────────────────────────────────────────
  apiKeys: router({
    // List all API keys (admin only)
    list: protectedProcedure.query(async ({ ctx }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role))
        throw new TRPCError({ code: "FORBIDDEN" });
      const { apiKeys } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return db.select().from(apiKeys).orderBy(desc(apiKeys.createdAt));
    }),

    // Generate a new API key (admin only)
    create: protectedProcedure
      .input(
        z.object({ name: z.string().min(1), agencyName: z.string().optional() })
      )
      .mutation(async ({ input, ctx }) => {
        if (!["admin", "super_admin"].includes(ctx.user.role))
          throw new TRPCError({ code: "FORBIDDEN" });
        const { apiKeys } = await import("../drizzle/schema");
        const { getDb } = await import("./db");
        const crypto = await import("crypto");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        // Generate a secure random key: jlt_ prefix + 40 hex chars
        const rawKey = "jlt_" + crypto.randomBytes(20).toString("hex");
        const keyHash = crypto
          .createHash("sha256")
          .update(rawKey)
          .digest("hex");
        const keyPrefix = rawKey.slice(0, 8);
        await db.insert(apiKeys).values({
          name: input.name,
          agencyName: input.agencyName ?? null,
          keyHash,
          keyPrefix,
          createdById: ctx.user.id,
          isActive: true,
        } as any);
        // Return the raw key ONCE — never stored in plaintext
        return { rawKey };
      }),

    // Revoke an API key (admin only)
    revoke: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        if (!["admin", "super_admin"].includes(ctx.user.role))
          throw new TRPCError({ code: "FORBIDDEN" });
        const { apiKeys } = await import("../drizzle/schema");
        const { getDb } = await import("./db");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        await db
          .update(apiKeys)
          .set({ isActive: false })
          .where(eq(apiKeys.id, input.id));
        return { success: true };
      }),
  }),

  // ─── OAuth Clients ─────────────────────────────────────────────────────────
  oauthClients: router({
    // List all registered OAuth clients (admin only)
    list: protectedProcedure.query(async ({ ctx }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role))
        throw new TRPCError({ code: "FORBIDDEN" });
      const { oauthClients } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return db.select().from(oauthClients).orderBy(oauthClients.createdAt);
    }),

    // Register a new OAuth client (admin only)
    create: protectedProcedure
      .input(
        z.object({
          name: z.string().min(1).max(100),
          redirectUri: z.string().url(),
          logoUrl: z.string().url().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        if (!["admin", "super_admin"].includes(ctx.user.role))
          throw new TRPCError({ code: "FORBIDDEN" });
        const { oauthClients } = await import("../drizzle/schema");
        const { getDb } = await import("./db");
        const cryptoMod = await import("crypto");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const clientId =
          "jlt_cid_" + cryptoMod.default.randomBytes(16).toString("hex");
        const rawSecret =
          "jlt_cs_" + cryptoMod.default.randomBytes(24).toString("hex");
        const secretHash = cryptoMod.default
          .createHash("sha256")
          .update(rawSecret)
          .digest("hex");
        const secretPrefix = rawSecret.slice(0, 10);
        await db.insert(oauthClients).values({
          name: input.name,
          clientId,
          clientSecretHash: secretHash,
          clientSecretPrefix: secretPrefix,
          redirectUri: input.redirectUri,
          logoUrl: input.logoUrl ?? null,
          isActive: true,
          createdById: ctx.user.id,
        } as any);
        return { clientId, rawSecret };
      }),

    // Revoke (deactivate) an OAuth client (admin only)
    revoke: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        if (!["admin", "super_admin"].includes(ctx.user.role))
          throw new TRPCError({ code: "FORBIDDEN" });
        const { oauthClients } = await import("../drizzle/schema");
        const { getDb } = await import("./db");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        await db
          .update(oauthClients)
          .set({ isActive: false })
          .where(eq(oauthClients.id, input.id));
        return { success: true };
      }),
  }),

  // ─── SSO ──────────────────────────────────────────────────────────────────────
  sso: router({
    // Generate a short-lived magic link token for the current user to SSO into Tom's CRM
    generateToken: protectedProcedure.mutation(async ({ ctx }) => {
      await assertAgentNotMerged(ctx.user.id);
      const { ssoTokens } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const crypto = await import("node:crypto");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Only agents/admins with crmAccess OR orbitEnabled (or admins/super_admins) can generate SSO tokens
      const user = ctx.user as any;
      const isAdminRole = ["admin", "super_admin"].includes(user.role);
      if (!isAdminRole) {
        // Check either legacy crmAccess flag or the new orbitEnabled flag on the CRM profile
        const { getAgentCrmProfile } = await import("./agent-crm-db");
        const profile = await getAgentCrmProfile(user.id);
        const canAccess =
          user.crmAccess === true || profile?.orbitEnabled === true;
        if (!canAccess)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Orbit access not enabled for this account",
          });
      }

      const token = await createPortalHandoffToken(
        "orbit-sso",
        user.id,
        ctx.req
      ); // Existing 96-char opaque hex format
      const expiresAt = new Date(Date.now() + 90_000); // 90 seconds

      await db.insert(ssoTokens).values({ token, userId: user.id, expiresAt });

      const crmBase = "https://orbit.thejltgroup.co.uk";
      const ssoUrl = `${crmBase}/api/auth/jlt/magic?token=${token}`;
      return { ssoUrl };
    }),
  }),

  // ─── Terms & Contract Signing ─────────────────────────────────────────────
  termsFees: termsFeesRouter,
  terms: router({
    // Get the active terms version and whether the current user has signed it
    getStatus: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "DB unavailable",
        });
      const { termsVersions, termsSignings } = await import(
        "../drizzle/schema"
      );
      const { eq, and } = await import("drizzle-orm");

      const [active] = await db
        .select()
        .from(termsVersions)
        .where(eq(termsVersions.isActive, true))
        .limit(1);

      if (!active)
        return {
          hasActiveTerm: false,
          hasSigned: false,
          activeVersion: null,
          signedAt: null,
        };
      const { getFrozenTermsVersion, termsOriginalUrl } = await import(
        "./signed-agreements"
      );
      const frozen = await getFrozenTermsVersion(active.id);

      // Agents who joined on or after the terms were sent don't need to sign —
      // they agreed to current terms as part of their onboarding.
      const { users } = await import("../drizzle/schema");
      const [agentRow] = await db
        .select({ createdAt: users.createdAt })
        .from(users)
        .where(eq(users.id, ctx.user.id))
        .limit(1);
      const sentAt = active.sentAt ? new Date(active.sentAt) : null;
      if (
        !frozen &&
        agentRow?.createdAt &&
        sentAt &&
        new Date(agentRow.createdAt) >= sentAt
      ) {
        return {
          hasActiveTerm: false,
          hasSigned: true,
          activeVersion: null,
          signedAt: null,
        };
      }

      const [signing] = await db
        .select()
        .from(termsSignings)
        .where(
          and(
            eq(termsSignings.termsVersionId, active.id),
            eq(termsSignings.userId, ctx.user.id)
          )
        )
        .limit(1);

      return {
        hasActiveTerm: true,
        hasSigned: !!signing,
        signedAt: signing?.signedAt ?? null,
        activeVersion: {
          id: active.id,
          versionLabel: active.versionLabel,
          description: active.description,
          deadline: active.deadline,
          sentAt: active.sentAt,
          documentSha256: frozen?.documentSha256 ?? null,
          documentUrl: frozen ? termsOriginalUrl(active.id) : null,
          ...(frozen
            ? { feeSchedule: await readMembershipFeeSchedule(new Date(), db) }
            : {}),
        },
      };
    }),

    // Acceptance is bound to the exact PDF reviewed, never just the active label.
    sign: protectedProcedure
      .input(
        z.object({
          signedName: z.string().trim().min(2).max(200),
          signatureImage: z.string().max(350000).optional(),
          signingUserAgent: z.string().max(500).optional(),
          termsVersionId: z.number().int().positive().optional(),
          documentSha256: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
          consentConfirmed: z.boolean().optional(),
          businessIdentity: businessIdentitySchema.optional(),
          feeScheduleVersion: z
            .string()
            .min(1)
            .max(64)
            .regex(/^[A-Za-z0-9._-]+$/)
            .optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const evidence = await import("./signed-agreements");
        const actor = await evidence.assertAgreementReader(ctx.req, ctx.user);
        if (actor.role !== "agent") throw new TRPCError({ code: "FORBIDDEN" });
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "DB unavailable",
          });
        const { termsVersions, termsSignings, users } = await import(
          "../drizzle/schema"
        );
        const { eq, and } = await import("drizzle-orm");
        const [active] = await db
          .select()
          .from(termsVersions)
          .where(eq(termsVersions.isActive, true))
          .limit(1);
        if (!active)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "No active terms version found",
          });
        const frozen = await evidence.getFrozenTermsVersion(active.id);
        if (
          frozen &&
          (input.termsVersionId !== active.id ||
            input.documentSha256 !== frozen.documentSha256)
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "The terms changed. Review the refreshed document before signing.",
          });
        }
        if (frozen && !input.businessIdentity)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Complete the business details and confirm your authority to sign.",
          });
        if (frozen && !input.feeScheduleVersion)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Review the fee schedule before signing this agreement.",
          });
        if (!frozen && (input.businessIdentity || input.feeScheduleVersion))
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "This older terms version does not support new signed-document details. Its original acceptance is unchanged.",
          });
        const replay = async (signing: { id: number }, writer: any = db) => {
          if (frozen) {
            const saved = await evidence.getPreparedTermsEvidence(
              signing.id,
              writer
            );
            if (saved && saved.userId !== actor.id)
              throw new TRPCError({ code: "FORBIDDEN" });
            if (
              saved?.metadata.businessIdentity &&
              !businessIdentityEqual(
                saved.metadata.businessIdentity,
                input.businessIdentity
              )
            ) {
              throw new TRPCError({
                code: "CONFLICT",
                message:
                  "This agreement was already signed with different business details. The saved agreement has not changed.",
              });
            }
            if (
              saved?.metadata.feeSchedule &&
              saved.metadata.feeSchedule.version !== input.feeScheduleVersion
            ) {
              throw new TRPCError({
                code: "CONFLICT",
                message:
                  "This agreement was already signed with a different fee schedule. The saved agreement has not changed.",
              });
            }
          }
          return { success: true, alreadySigned: true };
        };
        const [existing] = await db
          .select()
          .from(termsSignings)
          .where(
            and(
              eq(termsSignings.termsVersionId, active.id),
              eq(termsSignings.userId, actor.id)
            )
          )
          .limit(1);
        if (existing) return replay(existing);
        const signedAt = new Date();
        signedAt.setMilliseconds(0);
        const ipAddress = ctx.req.ip ?? ctx.req.socket?.remoteAddress ?? null;
        const reviewedFees = frozen
          ? await readMembershipFeeSchedule(signedAt, db)
          : undefined;
        const prepared = frozen
          ? await evidence.prepareTermsEvidence(
              {
                termsVersionId: active.id,
                documentSha256: input.documentSha256!,
                userId: actor.id,
                signerName: input.signedName,
                signerEmail: actor.email ?? "",
                signatureImage: input.signatureImage ?? "",
                consentConfirmed: input.consentConfirmed === true,
                businessIdentity: input.businessIdentity,
                signedAt,
                ipAddress,
                feeScheduleVersion: input.feeScheduleVersion,
                userAgent:
                  ctx.req.headers["user-agent"]?.slice(0, 500) ??
                  input.signingUserAgent ??
                  null,
              },
              reviewedFees
            )
          : null;
        await evidence.assertAgreementReader(ctx.req, actor);
        return db.transaction(async tx => {
          const [current] = await tx
            .select()
            .from(termsVersions)
            .where(eq(termsVersions.id, active.id))
            .limit(1)
            .for("update");
          const [currentActor] = await tx
            .select()
            .from(users)
            .where(eq(users.id, actor.id))
            .limit(1)
            .for("update");
          if (
            !currentActor ||
            currentActor.role !== "agent" ||
            currentActor.isActive !== true ||
            ["cancelled", "paused", "suspended"].includes(
              String(currentActor.portalStatus)
            )
          )
            throw new TRPCError({ code: "FORBIDDEN" });
          if (!current || current.isActive !== true)
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "The terms changed. Review the refreshed document before signing.",
            });
          const currentFrozen = await evidence.getFrozenTermsVersion(
            active.id,
            tx
          );
          if (
            (frozen?.documentSha256 ?? null) !==
            (currentFrozen?.documentSha256 ?? null)
          )
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "The terms changed. Review the refreshed document before signing.",
            });
          const [winner] = await tx
            .select()
            .from(termsSignings)
            .where(
              and(
                eq(termsSignings.termsVersionId, active.id),
                eq(termsSignings.userId, actor.id)
              )
            )
            .limit(1);
          if (winner) return replay(winner, tx);
          if (
            prepared?.metadata.feeSchedule &&
            (await readMembershipFeeSchedule(new Date(), tx)).version !==
              prepared.metadata.feeSchedule.version
          )
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "The membership fee schedule changed. Refresh and review the agreement before signing.",
            });
          const [result] = await tx
            .insert(termsSignings)
            .values({
              termsVersionId: active.id,
              userId: actor.id,
              signedName: input.signedName,
              signatureImage: input.signatureImage ?? null,
              ipAddress,
              userAgent:
                ctx.req.headers["user-agent"]?.slice(0, 500) ??
                input.signingUserAgent ??
                null,
              signedAt,
            });
          const signingId = Number(result.insertId);
          if (!Number.isSafeInteger(signingId) || signingId < 1)
            throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
          if (prepared)
            await evidence.savePreparedEvidence(tx, prepared, signingId);
          return { success: true, alreadySigned: false };
        });
      }),

    // Private rendering only: does not activate terms or save an agreement.
    testSigning: protectedProcedure
      .input(testSigningInput)
      .mutation(async ({ ctx, input }) => {
        const { generateTestSigning } = await import("./terms-test-signing");
        return generateTestSigning(ctx, input);
      }),

    // New publications require the original PDF; this does not republish old versions.
    sendVersion: protectedProcedure
      .input(
        z.object({
          versionLabel: z.string().trim().min(1).max(50),
          description: z.string().max(2000).optional(),
          deadline: z.date().optional(),
          documentUrl: z.string().optional(),
          documentKey: z.string().optional(),
          pdfBase64: z.string().max(14000000).optional(),
          fileName: z.string().max(200).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const evidence = await import("./signed-agreements");
        const actor = await evidence.assertAgreementAdmin(ctx);
        if (!input.pdfBase64 || !input.fileName?.toLowerCase().endsWith(".pdf"))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Upload the exact PDF agents will sign before activating a new version.",
          });
        const prepared = await evidence.prepareTermsVersion(input.pdfBase64);
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "DB unavailable",
          });
        const { termsVersions, users } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        await evidence.assertAgreementAdmin(ctx);
        return db.transaction(async tx => {
          const [currentActor] = await tx
            .select()
            .from(users)
            .where(eq(users.id, actor.id))
            .limit(1)
            .for("update");
          if (
            !currentActor ||
            !["admin", "super_admin"].includes(currentActor.role) ||
            currentActor.isActive !== true ||
            ["cancelled", "paused", "suspended"].includes(
              String(currentActor.portalStatus)
            )
          )
            throw new TRPCError({ code: "FORBIDDEN" });
          await tx
            .update(termsVersions)
            .set({ isActive: false })
            .where(eq(termsVersions.isActive, true));
          const [result] = await tx
            .insert(termsVersions)
            .values({
              versionLabel: input.versionLabel,
              description: input.description ?? null,
              isActive: true,
              sentAt: new Date(),
              sentById: actor.id,
              deadline: input.deadline ?? null,
              documentUrl: null,
              documentKey: null,
            });
          const versionId = Number(result.insertId);
          if (!Number.isSafeInteger(versionId) || versionId < 1)
            throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
          await evidence.saveFrozenTermsVersion(tx, {
            termsVersionId: versionId,
            versionLabel: input.versionLabel,
            publishedById: actor.id,
            ...prepared,
          });
          return { success: true, versionId };
        });
      }),

    getAgreementEvidence: protectedProcedure
      .input(
        z.object({ userId: z.number().int().positive().optional() }).optional()
      )
      .query(async ({ ctx, input }) => {
        const evidence = await import("./signed-agreements");
        const actor = await evidence.assertAgreementReader(ctx.req, ctx.user);
        const userId = input?.userId ?? actor.id;
        if (
          userId !== actor.id &&
          !["admin", "super_admin"].includes(actor.role)
        )
          throw new TRPCError({ code: "FORBIDDEN" });
        const records = await evidence.getAgreementEvidenceList(userId);
        const fresh = await evidence.assertAgreementReader(ctx.req, actor);
        if (fresh.role !== actor.role)
          throw new TRPCError({ code: "FORBIDDEN" });
        return records;
      }),

    // Admin: deactivate the current active terms version (hides banner for all agents)
    deactivateVersion: protectedProcedure.mutation(async ({ ctx }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "DB unavailable",
        });
      const { termsVersions } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      await db
        .update(termsVersions)
        .set({ isActive: false })
        .where(eq(termsVersions.isActive, true));
      return { success: true };
    }),

    // Admin: get signing tracker — all agents and whether they've signed
    getSigningTracker: protectedProcedure.query(async ({ ctx }) => {
      if (!["admin", "super_admin"].includes(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "DB unavailable",
        });
      const { termsVersions, termsSignings, users } = await import(
        "../drizzle/schema"
      );
      const { eq, and } = await import("drizzle-orm");

      const [active] = await db
        .select()
        .from(termsVersions)
        .where(eq(termsVersions.isActive, true))
        .limit(1);

      if (!active)
        return {
          activeVersion: null,
          agents: [],
          signedCount: 0,
          totalCount: 0,
        };

      const { getFrozenTermsVersion, termsOriginalUrl } = await import(
        "./signed-agreements"
      );
      const frozen = await getFrozenTermsVersion(active.id);
      const agents = await db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(and(eq(users.role, "agent"), eq(users.isActive, true)));

      const signings = await db
        .select()
        .from(termsSignings)
        .where(eq(termsSignings.termsVersionId, active.id));

      const signingMap = new Map(signings.map(s => [s.userId, s]));

      const agentRows = agents.map(a => {
        const signing = signingMap.get(a.id);
        return {
          id: a.id,
          name: a.name,
          email: a.email,
          hasSigned: !!signing,
          signedAt: signing?.signedAt ?? null,
          signedName: signing?.signedName ?? null,
          ipAddress: signing?.ipAddress ?? null,
          userAgent: signing?.userAgent ?? null,
          signingId: signing?.id ?? null,
          termsVersionId: active.id,
        };
      });

      return {
        activeVersion: {
          id: active.id,
          versionLabel: active.versionLabel,
          sentAt: active.sentAt,
          deadline: active.deadline,
          documentUrl: frozen ? termsOriginalUrl(active.id) : null,
        },
        agents: agentRows,
        signedCount: agentRows.filter(a => a.hasSigned).length,
        totalCount: agentRows.length,
      };
    }),

    // Admin: get signing history for a specific agent (for their profile view)
    getAgentSigningHistory: protectedProcedure
      .input(z.object({ userId: z.number() }))
      .query(async ({ ctx, input }) => {
        if (!["admin", "super_admin"].includes(ctx.user.role)) {
          throw new TRPCError({ code: "FORBIDDEN" });
        }
        const { getDb } = await import("./db");
        const db = await getDb();
        if (!db)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "DB unavailable",
          });
        const { termsVersions, termsSignings } = await import(
          "../drizzle/schema"
        );
        const { eq, desc } = await import("drizzle-orm");

        const signings = await db
          .select({
            id: termsSignings.id,
            termsVersionId: termsVersions.id,
            signedName: termsSignings.signedName,
            signatureImage: termsSignings.signatureImage,
            ipAddress: termsSignings.ipAddress,
            userAgent: termsSignings.userAgent,
            signedAt: termsSignings.signedAt,
            versionLabel: termsVersions.versionLabel,
            description: termsVersions.description,
          })
          .from(termsSignings)
          .innerJoin(
            termsVersions,
            eq(termsSignings.termsVersionId, termsVersions.id)
          )
          .where(eq(termsSignings.userId, input.userId))
          .orderBy(desc(termsSignings.signedAt));

        return signings;
      }),
  }),
});
export type AppRouter = typeof appRouter;
