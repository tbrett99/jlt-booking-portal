import { sql } from "drizzle-orm";
import {
  boolean,
  int,
  mysqlEnum,
  mysqlTable,
  mediumtext,
  longtext,
  text,
  timestamp,
  varchar,
  decimal,
  json,
  index,
  uniqueIndex,
  foreignKey,
} from "drizzle-orm/mysql-core";

// ─── Users ───────────────────────────────────────────────────────────────────

export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["super_admin", "admin", "agent"]).default("agent").notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  tempPassword: varchar("tempPassword", { length: 255 }), // hashed temp password for new agents
  mustChangePassword: boolean("mustChangePassword").default(false).notNull(),
  phone: varchar("phone", { length: 30 }), // optional phone number for future SMS alerts
  credentialsSentAt: timestamp("credentialsSentAt"), // when login credentials were last sent
  portalStatus: mysqlEnum("portalStatus", ["onboarding", "active", "paused", "suspended", "in_notice", "cancelled"]).default("onboarding").notNull(),
  crmAccess: boolean("crmAccess").default(false).notNull(), // Whether this agent can access the CRM via Open CRM button
  crmEmail: varchar("crmEmail", { length: 320 }), // Optional CRM email alias (e.g. hello@loupr.com) — used to match bookings from external CRM
  commissionRatePct: int("commissionRatePct").default(80).notNull(), // Agent's commission rate percentage (default 80, can be overridden per-agent)
  suspendedAt: timestamp("suspendedAt"), // Set when agent is suspended
  suspensionReason: varchar("suspensionReason", { length: 255 }), // e.g. 'non_payment', 'manual'
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// ─── Bookings ─────────────────────────────────────────────────────────────────

export const bookings = mysqlTable("bookings", {
  id: int("id").autoincrement().primaryKey(),
  agentId: int("agentId").notNull(), // FK → users.id
  clientName: varchar("clientName", { length: 255 }).notNull(),
  clientEmail: varchar("clientEmail", { length: 320 }), // Customer email for payment confirmations
  departureDate: timestamp("departureDate").notNull(),
  bookedDate: timestamp("bookedDate"), // Date the booking was made (agent-entered)
  topdogRef: varchar("topdogRef", { length: 100 }),
  reimbursementsRequired: boolean("reimbursementsRequired").default(false).notNull(),
  reimbursementDocUrl: text("reimbursementDocUrl"), // S3 URL
  reimbursementDocUploadedAt: timestamp("reimbursementDocUploadedAt"),
  reimbursementDocLateUpload: boolean("reimbursementDocLateUpload").default(false).notNull(),
  suppliersAndDocsAddedToPts: boolean("suppliersAndDocsAddedToPts").default(false).notNull(),
  expectedCommission: decimal("expectedCommission", { precision: 10, scale: 2 }),
  grossCost: decimal("grossCost", { precision: 10, scale: 2 }),
  orbitMarginPct: decimal("orbitMarginPct", { precision: 6, scale: 3 }), // Margin % sent directly from Orbit (gross commission ÷ gross price × 100)
  grossCostLockedAt: timestamp("grossCostLockedAt"), // Set when agent first saves grossCost — after this only admins can edit
  // Admin-managed fields
  ptsRef: varchar("ptsRef", { length: 100 }),
  destination: varchar("destination", { length: 255 }), // Country/destination from PTS
  passengers: int("passengers"), // Number of passengers (excluding infants)
  numberOfNights: int("numberOfNights"), // Duration of trip in nights
  finalSupplierPaymentDate: timestamp("finalSupplierPaymentDate"),
  finalSupplierPaymentNotified: boolean("finalSupplierPaymentNotified").default(false).notNull(),
  paymentDateDismissed: boolean("paymentDateDismissed").default(false).notNull(), // Suppress from missing-payment-date dashboard alert
  isPersonalBooking: boolean("isPersonalBooking").default(false).notNull(), // Agent's own travel — no commission, payment date = departure date
  crmRef: varchar("crmRef", { length: 100 }), // External CRM booking reference (e.g. Tom's CRM ref L71)
  commissionPreAuthorised: boolean("commissionPreAuthorised").default(false).notNull(), // Agent pre-authorises auto-claim when file becomes claimable
  commissionVat: decimal("commissionVat", { precision: 10, scale: 2 }), // VAT amount set by admin when marking claimable
  reducedMarginApproved: boolean("reducedMarginApproved").default(false).notNull(), // Admin-approved reduced margin (below 6%)
  reducedMarginEvidenceUrl: text("reducedMarginEvidenceUrl"), // S3 URL for evidence uploaded by admin
  reducedMarginApprovedAt: timestamp("reducedMarginApprovedAt"), // When the reduced margin was approved
  reducedMarginApprovedById: int("reducedMarginApprovedById"), // FK → users.id (admin who approved)
  // Friends & Family voucher
  fnfVoucherUsed: boolean("fnfVoucherUsed").default(false).notNull(), // Agent used an F&F voucher — bypasses 6% margin check
  // Current pipeline stage
  currentStage: varchar("currentStage", { length: 100 }).default("New Booking").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Booking = typeof bookings.$inferSelect;
export type InsertBooking = typeof bookings.$inferInsert;

// ─── Commission Readiness Reminders ──────────────────────────────────────────

/** One durable record per booking/departure date prevents reminder duplicates. */
export const commissionReadinessReminders = mysqlTable(
  "commission_readiness_reminders",
  {
    id: int("id").autoincrement().primaryKey(),
    bookingId: int("bookingId").notNull(),
    agentId: int("agentId").notNull(),
    departureDate: timestamp("departureDate").notNull(),
    sentAt: timestamp("sentAt").defaultNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("commission_readiness_booking_departure_unique").on(table.bookingId, table.departureDate)]
);

// ─── Pipeline Stage History ───────────────────────────────────────────────────

export const pipelineHistory = mysqlTable("pipeline_history", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull(), // FK → bookings.id
  fromStage: varchar("fromStage", { length: 100 }),
  toStage: varchar("toStage", { length: 100 }).notNull(),
  movedById: int("movedById").notNull(), // FK → users.id
  movedAt: timestamp("movedAt").defaultNow().notNull(),
});

export type PipelineHistory = typeof pipelineHistory.$inferSelect;

// ─── PTS Booking CSV Exports ──────────────────────────────────────────────────
// A booking may appear in one export batch only. This ledger is deliberately
// separate from the PTS pipeline state so staff can safely generate an export
// more than once a day without adding the same booking to the CSV twice.
export const ptsBookingExportBatches = mysqlTable("pts_booking_export_batches", {
  id: int("id").autoincrement().primaryKey(),
  exportedById: int("exportedById").notNull(), // FK → users.id
  rowCount: int("rowCount").notNull(),
  csvContent: longtext("csvContent").notNull(), // Immutable download snapshot
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const ptsBookingExportItems = mysqlTable("pts_booking_export_items", {
  id: int("id").autoincrement().primaryKey(),
  exportBatchId: int("exportBatchId").notNull(), // FK → pts_booking_export_batches.id
  bookingId: int("bookingId").notNull().unique(), // Exactly one PTS CSV export per booking
  exportedAt: timestamp("exportedAt").defaultNow().notNull(),
});

export type PtsBookingExportBatch = typeof ptsBookingExportBatches.$inferSelect;
export type PtsBookingExportItem = typeof ptsBookingExportItems.$inferSelect;

// ─── Amendments ───────────────────────────────────────────────────────────────

export const amendments = mysqlTable("amendments", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull(), // FK → bookings.id
  agentId: int("agentId").notNull(), // FK → users.id
  details: text("details").notNull(),
  isReimbursementDoc: boolean("isReimbursementDoc").default(false).notNull(), // true = created from doc upload
  pipelineStage: mysqlEnum("pipelineStage", ["To Do", "In Progress", "Actioned"]).default("To Do").notNull(),
  assignedToId: int("assignedToId"), // FK → users.id
  status: mysqlEnum("status", ["pending", "actioned", "rejected"]).default("pending").notNull(),
  actionedAt: timestamp("actionedAt"),
  actionedById: int("actionedById"), // FK → users.id
  rejectionReason: text("rejectionReason"), // populated when status = rejected
  rejectedAt: timestamp("rejectedAt"),
  rejectedById: int("rejectedById"), // FK → users.id
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Amendment = typeof amendments.$inferSelect;

// Append-only work history. No foreign keys: request deletion must not erase it.
export const staffWorkEvents = mysqlTable("staff_work_events", {
  id: int("id").autoincrement().primaryKey(),
  eventKey: varchar("eventKey", { length: 255 }).notNull(),
  domain: varchar("domain", { length: 20 }).notNull(),
  requestId: int("requestId").notNull(),
  bookingId: int("bookingId"),
  eventType: varchar("eventType", { length: 50 }).notNull(),
  beforeStatus: varchar("beforeStatus", { length: 50 }),
  afterStatus: varchar("afterStatus", { length: 50 }),
  actorId: int("actorId"),
  actorRole: varchar("actorRole", { length: 32 }),
  actorName: varchar("actorName", { length: 255 }), // Performing staff snapshot only
  occurredAt: timestamp("occurredAt").notNull(),
  recordedAt: timestamp("recordedAt").defaultNow().notNull(),
  requestType: varchar("requestType", { length: 32 }),
  sourceEventId: int("sourceEventId"),
  receivedAt: timestamp("receivedAt"),
  metadata: json("metadata"), // Allowlisted workflow context, never message/PNR/finance
}, (table) => [
  uniqueIndex("staff_work_events_event_key_unique").on(table.eventKey),
  index("staff_work_events_time_idx").on(table.occurredAt),
  index("staff_work_events_domain_time_idx").on(table.domain, table.occurredAt),
  index("staff_work_events_entity_idx").on(table.domain, table.requestId, table.occurredAt),
  index("staff_work_events_booking_idx").on(table.bookingId),
]);
export type StaffWorkEvent = typeof staffWorkEvents.$inferSelect;
export type InsertStaffWorkEvent = typeof staffWorkEvents.$inferInsert;

// ─── Amendment Line Items ─────────────────────────────────────────────────────

export const amendmentLineItems = mysqlTable("amendment_line_items", {
  id: int("id").autoincrement().primaryKey(),
  amendmentId: int("amendmentId").notNull(), // FK → amendments.id
  type: mysqlEnum("type", ["add_supplier", "remove_supplier", "change_cost", "other"]).notNull(),
  supplierName: varchar("supplierName", { length: 255 }),
  cost: decimal("cost", { precision: 10, scale: 2 }),
  oldCost: decimal("oldCost", { precision: 10, scale: 2 }),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type AmendmentLineItem = typeof amendmentLineItems.$inferSelect;

// ─── Cancellations ────────────────────────────────────────────────────────────

export const cancellations = mysqlTable("cancellations", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull(), // FK → bookings.id
  agentId: int("agentId").notNull(), // FK → users.id
  confirmedAt: timestamp("confirmedAt").defaultNow().notNull(),
  processedById: int("processedById"), // FK → users.id
  processedAt: timestamp("processedAt"),
  status: mysqlEnum("status", ["pending", "actioned"]).default("pending").notNull(),
});

export type Cancellation = typeof cancellations.$inferSelect;

// ─── Refunds ──────────────────────────────────────────────────────────────────

export const refunds = mysqlTable("refunds", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull(), // FK → bookings.id
  agentId: int("agentId").notNull(), // FK → users.id
  refundType: mysqlEnum("refundType", ["supplier", "customer", "both"]).notNull(),
  supplierCount: int("supplierCount").notNull(),
  amountToClient: decimal("amountToClient", { precision: 10, scale: 2 }),
  refundReason: text("refundReason").notNull(),
  // AES-256 encrypted fields stored as base64 strings
  clientBankName: text("clientBankName"), // encrypted
  clientSortCode: text("clientSortCode"), // encrypted
  clientAccountNumber: text("clientAccountNumber"), // encrypted
  stepsTaken: text("stepsTaken").notNull(),
  pipelineStage: mysqlEnum("pipelineStage", ["New Refund Request", "Query", "Acknowledged by Supplier", "Refund Sent to PTS", "Refund Received in JLT", "Refund Processed"]).default("New Refund Request").notNull(),
  assignedToId: int("assignedToId"), // FK → users.id
  // Admin-only target date supplied by the refunding supplier. It is used to
  // order active refunds for chasing and is cleared once the refund is processed.
  expectedRefundDate: timestamp("expectedRefundDate"),
  status: mysqlEnum("status", ["pending", "processing", "completed"]).default("pending").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Refund = typeof refunds.$inferSelect;

// ─── Refund Suppliers ─────────────────────────────────────────────────────────

export const refundSuppliers = mysqlTable("refund_suppliers", {
  id: int("id").autoincrement().primaryKey(),
  refundId: int("refundId").notNull(), // FK → refunds.id
  supplierName: varchar("supplierName", { length: 255 }).notNull(),
  amountDue: decimal("amountDue", { precision: 10, scale: 2 }).notNull(),
});

export type RefundSupplier = typeof refundSuppliers.$inferSelect;

// ─── Notes ────────────────────────────────────────────────────────────────────

export const notes = mysqlTable("notes", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull(), // FK → bookings.id
  amendmentId: int("amendmentId"), // set only for messages sent directly from an amendment
  authorId: int("authorId").notNull(), // FK → users.id
  content: text("content").notNull(),
  isInternal: boolean("isInternal").default(false).notNull(), // true = admin-only
  isReadByAdmin: boolean("isReadByAdmin").default(false).notNull(), // true once an admin has seen/replied
  isReadByAgent: boolean("isReadByAgent").default(false).notNull(), // true once the agent has marked the thread as read
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  tag: mysqlEnum("tag", ["Commissions", "Refunds", "Amendments", "Reimbursements", "New Booking", "Support"]),
});

export type Note = typeof notes.$inferSelect;

// ─── Notification Templates ───────────────────────────────────────────────────

export const notificationTemplates = mysqlTable("notification_templates", {
  id: int("id").autoincrement().primaryKey(),
  triggerKey: varchar("triggerKey", { length: 100 }).notNull().unique(),
  label: varchar("label", { length: 255 }).notNull(),
  subject: varchar("subject", { length: 500 }).notNull(),
  bodyHtml: text("bodyHtml").notNull(),
  recipientType: mysqlEnum("recipientType", ["agent", "admin", "both"]).default("agent").notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  updatedById: int("updatedById"), // FK → users.id
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type NotificationTemplate = typeof notificationTemplates.$inferSelect;

// ─── Notification Log ─────────────────────────────────────────────────────────

export const notificationLog = mysqlTable("notification_log", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId"), // FK → bookings.id (nullable for system notifications)
  triggerKey: varchar("triggerKey", { length: 100 }).notNull(),
  sentTo: varchar("sentTo", { length: 320 }).notNull(),
  sentAt: timestamp("sentAt").defaultNow().notNull(),
  success: boolean("success").default(true).notNull(),
  errorMessage: text("errorMessage"),
});

export type NotificationLog = typeof notificationLog.$inferSelect;

// ─── In-App Notifications ─────────────────────────────────────────────────────

export const inAppNotifications = mysqlTable("in_app_notifications", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(), // FK → users.id
  bookingId: int("bookingId"), // FK → bookings.id (optional)
  message: text("message").notNull(),
  linkUrl: varchar("linkUrl", { length: 500 }), // optional deep link
  isRead: boolean("isRead").default(false).notNull(),
  isUrgent: boolean("isUrgent").default(false).notNull(), // urgent notifications shown prominently (e.g. price increases)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type InAppNotification = typeof inAppNotifications.$inferSelect;

// ─── Commission Claims ────────────────────────────────────────────────────────

export const commissionClaims = mysqlTable("commission_claims", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull().unique(), // Exactly one claim per booking
  agentId: int("agentId").notNull(), // FK → users.id
  bookingType: mysqlEnum("bookingType", ["lapland", "cruise", "disney", "other"]).notNull().default("other"),
  claimedAt: timestamp("claimedAt").defaultNow().notNull(),
  bookingCompleteConfirmed: boolean("bookingCompleteConfirmed").notNull().default(false),
  bookingCompleteConfirmedAt: timestamp("bookingCompleteConfirmedAt"),
  hasKeyTransferSupplier: boolean("hasKeyTransferSupplier").notNull().default(false),
  keyTransferSupplierDeclaredAt: timestamp("keyTransferSupplierDeclaredAt"),
  status: mysqlEnum("status", ["pending", "processing", "awaiting_payment", "paid", "top_up_required", "notice_hold"]).default("pending").notNull(),
  topUpAmountPence: int("topUpAmountPence"), // set when admin requests a top-up
  topUpNote: text("topUpNote"), // optional note from admin when requesting top-up
  topUpRequestedAt: timestamp("topUpRequestedAt"), // when the top-up was requested
  topUpRequestedById: int("topUpRequestedById"), // admin who requested the top-up
  topUpNotifiedAt: timestamp("topUpNotifiedAt"), // when the agent was notified
  topUpResolvedAt: timestamp("topUpResolvedAt"), // when the agent confirmed top-up done
  grossAmount: decimal("grossAmount", { precision: 10, scale: 2 }), // Agent's declared gross commission before fees
  vatAmount: decimal("vatAmount", { precision: 10, scale: 2 }), // VAT on the commission
  paidAt: timestamp("paidAt"), // PTS processing / payment-run preparation time
  paidById: int("paidById"), // FK → users.id (admin who processed the PTS claim)
  agentPaymentReceivedAt: timestamp("agentPaymentReceivedAt"), // Agent confirmed receipt of payment
  agentPaymentReceivedById: int("agentPaymentReceivedById"), // FK → users.id (the receiving agent)
  remittanceLineId: int("remittanceLineId"), // FK → remittance_lines.id (set when matched to a PTS remittance)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type CommissionClaim = typeof commissionClaims.$inferSelect;
export type InsertCommissionClaim = typeof commissionClaims.$inferInsert;

// ─── Orbit Financial Snapshots ───────────────────────────────────────────────
// One current, immutable-by-revision financial comparison snapshot per booking.
// This intentionally does not replace the Portal's claim or PTS payment status.
export const orbitFinancialSnapshots = mysqlTable(
  "orbit_financial_snapshots",
  {
    id: int("id").autoincrement().primaryKey(),
    bookingId: int("bookingId").notNull(), // FK → bookings.id
    crmRef: varchar("crmRef", { length: 100 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull().default("GBP"),
    grossBookingValue: decimal("grossBookingValue", { precision: 12, scale: 2 }),
    totalNetCost: decimal("totalNetCost", { precision: 12, scale: 2 }),
    netCostSubtotal: decimal("netCostSubtotal", { precision: 12, scale: 2 }),
    netCostStatus: mysqlEnum("netCostStatus", ["complete", "incomplete", "unavailable"]).notNull(),
    missingNetCostProducts: int("missingNetCostProducts").notNull().default(0),
    grossMargin: decimal("grossMargin", { precision: 12, scale: 2 }),
    marginPct: decimal("marginPct", { precision: 7, scale: 3 }),
    expectedCommission: decimal("expectedCommission", { precision: 12, scale: 2 }),
    financialRevision: varchar("financialRevision", { length: 64 }).notNull(),
    financialSnapshotAt: timestamp("financialSnapshotAt").notNull(),
    receivedAt: timestamp("receivedAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    uniqueIndex("orbit_financial_snapshots_booking_unique").on(table.bookingId),
    index("orbit_financial_snapshots_crm_ref_idx").on(table.crmRef),
  ]
);

export type OrbitFinancialSnapshot = typeof orbitFinancialSnapshots.$inferSelect;
export type InsertOrbitFinancialSnapshot = typeof orbitFinancialSnapshots.$inferInsert;

// ─── Orbit Financial Sync Events ────────────────────────────────────────────
// Every newer Orbit financial revision receives one immutable receipt. This
// makes it clear whether the current live values were mirrored to the booking
// or deliberately held because a claim/payment lifecycle had already started.
export const orbitFinancialSyncEvents = mysqlTable(
  "orbit_financial_sync_events",
  {
    id: int("id").autoincrement().primaryKey(),
    bookingId: int("bookingId").notNull(),
    financialRevision: varchar("financialRevision", { length: 64 }).notNull(),
    outcome: mysqlEnum("outcome", ["applied", "held_for_claim_review"]).notNull(),
    reason: varchar("reason", { length: 500 }),
    grossBookingValue: decimal("grossBookingValue", { precision: 12, scale: 2 }),
    marginPct: decimal("marginPct", { precision: 7, scale: 3 }),
    expectedCommission: decimal("expectedCommission", { precision: 12, scale: 2 }),
    snapshotAt: timestamp("snapshotAt").notNull(),
    receivedAt: timestamp("receivedAt").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("orbit_financial_sync_event_revision_unique").on(table.bookingId, table.financialRevision),
    index("orbit_financial_sync_event_booking_received_idx").on(table.bookingId, table.receivedAt),
  ]
);
export type OrbitFinancialSyncEvent = typeof orbitFinancialSyncEvents.$inferSelect;
export type InsertOrbitFinancialSyncEvent = typeof orbitFinancialSyncEvents.$inferInsert;
// ─── Password Reset Tokens ─────────────────────────────────────────────────────────────────────────────────
export const passwordResetTokens = mysqlTable("password_reset_tokens", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(), // FK → users.id
  token: varchar("token", { length: 128 }).notNull().unique(),
  expiresAt: timestamp("expiresAt").notNull(),
  usedAt: timestamp("usedAt"), // null = not yet used
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;

// ─── Reimbursement Documents ────────────────────────────────────────────────────
// Stores multiple reimbursement docs per booking (replaces single reimbursementDocUrl on bookings)
export const reimbursementDocs = mysqlTable("reimbursement_docs", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull(), // FK → bookings.id
  uploadedById: int("uploadedById").notNull(), // FK → users.id
  fileUrl: text("fileUrl").notNull(), // S3 URL
  fileName: varchar("fileName", { length: 255 }).notNull(),
  mimeType: varchar("mimeType", { length: 100 }),
  uploadedAt: timestamp("uploadedAt").defaultNow().notNull(),
});

export type ReimbursementDoc = typeof reimbursementDocs.$inferSelect;
export type InsertReimbursementDoc = typeof reimbursementDocs.$inferInsert;

// ─── Admin Notification Preferences ─────────────────────────────────────────
// Per-admin, per-trigger-key opt-in/out for email notifications
export const adminNotificationPrefs = mysqlTable("admin_notification_prefs", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  triggerKey: varchar("triggerKey", { length: 100 }).notNull(),
  emailEnabled: boolean("emailEnabled").default(true).notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type AdminNotificationPref = typeof adminNotificationPrefs.$inferSelect;

// ─── Admin Tasks ──────────────────────────────────────────────────────────────
export const adminTasks = mysqlTable("admin_tasks", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 500 }).notNull(),
  description: text("description"),
  status: mysqlEnum("status", ["open", "in_progress", "done"]).default("open").notNull(),
  priority: mysqlEnum("priority", ["low", "medium", "high", "urgent"]).default("medium").notNull(),
  assigneeId: int("assigneeId"),
  createdById: int("createdById").notNull(),
  dueDate: timestamp("dueDate"),
  linkedType: mysqlEnum("linkedType", ["booking", "amendment", "refund", "cancellation", "none"]).default("none").notNull(),
  linkedId: int("linkedId"),
  // Set only for tasks created from an internal booking-note mention. This gives
  // the booking note a durable, one-to-one link to each assignee's action task.
  sourceNoteId: int("sourceNoteId"),
  createdFrom: mysqlEnum("createdFrom", ["manual", "booking_mention"]).default("manual").notNull(),
  acknowledgedAt: timestamp("acknowledgedAt"),
  acknowledgedById: int("acknowledgedById"),
  completedAt: timestamp("completedAt"),
  completedById: int("completedById"),
  // Completing a recurring task creates its next dated occurrence. The
  // completed row remains the audit trail; no background scheduler is needed.
  recurrenceRule: mysqlEnum("recurrenceRule", ["none", "daily", "weekly", "fortnightly", "monthly"]).default("none").notNull(),
  recurrenceInterval: int("recurrenceInterval").default(1).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  uniqueIndex("admin_tasks_source_note_assignee_unique").on(table.sourceNoteId, table.assigneeId),
  index("admin_tasks_assignee_status_due_idx").on(table.assigneeId, table.status, table.dueDate),
  index("admin_tasks_created_from_status_idx").on(table.createdFrom, table.status),
]);
export type AdminTask = typeof adminTasks.$inferSelect;
export type InsertAdminTask = typeof adminTasks.$inferInsert;

// ─── Admin Task Comments ──────────────────────────────────────────────────────
export const adminTaskComments = mysqlTable("admin_task_comments", {
  id: int("id").autoincrement().primaryKey(),
  taskId: int("taskId").notNull(),
  authorId: int("authorId").notNull(),
  content: text("content").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type AdminTaskComment = typeof adminTaskComments.$inferSelect;

// ─── Calendar Events ─────────────────────────────────────────────────────────

export const calendarEvents = mysqlTable("calendar_events", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  type: mysqlEnum("type", ["holiday", "event", "task", "rota"]).notNull().default("event"),
  startDate: timestamp("startDate").notNull(),
  endDate: timestamp("endDate").notNull(),
  allDay: boolean("allDay").default(true).notNull(),
  assigneeId: int("assigneeId"), // FK → users.id (for holiday: who is off; for task: who is assigned)
  createdById: int("createdById").notNull(), // FK → users.id
  // Recurrence
  recurrenceRule: mysqlEnum("recurrenceRule", ["none", "daily", "weekly", "monthly", "yearly"]).default("none").notNull(),
  recurrenceEndDate: timestamp("recurrenceEndDate"), // null = recur indefinitely
  // Task-specific
  dueDate: timestamp("dueDate"), // for tasks: the due date
  reminderSentAt: timestamp("reminderSentAt"), // set when reminder notification was sent
  // Agent-facing event fields
  agentFacing: boolean("agentFacing").default(false).notNull(),
  eventUrl: varchar("eventUrl", { length: 500 }), // Zoom/Teams/Meet link
  eventCategory: mysqlEnum("eventCategory", ["training", "webinar", "supplier_event"]),
  duration: int("duration").default(60), // duration in minutes
  registrationEnabled: boolean("registrationEnabled").default(false).notNull(),
  agentReminderSentAt: timestamp("agentReminderSentAt"), // set when day-of agent reminder was sent
  communityPostId: int("communityPostId"), // FK → community_posts.id (auto-created post)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type CalendarEvent = typeof calendarEvents.$inferSelect;
export type InsertCalendarEvent = typeof calendarEvents.$inferInsert;

// ─── Event Registrations ─────────────────────────────────────────────────────
export const eventRegistrations = mysqlTable("event_registrations", {
  id: int("id").autoincrement().primaryKey(),
  eventId: int("eventId").notNull(), // FK → calendar_events.id
  userId: int("userId").notNull(),   // FK → users.id
  registeredAt: timestamp("registeredAt").defaultNow().notNull(),
});
export type EventRegistration = typeof eventRegistrations.$inferSelect;
export type InsertEventRegistration = typeof eventRegistrations.$inferInsert;

// ─── Reimbursement Items ─────────────────────────────────────────────────────
export const reimbursementItems = mysqlTable("reimbursement_items", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull(),          // FK → bookings.id
  agentId: int("agentId").notNull(),              // FK → users.id
  supplierName: varchar("supplierName", { length: 255 }).notNull(),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  status: mysqlEnum("status", ["pending", "awaiting_agent", "scheduled", "paid"]).default("pending").notNull(),
  isLate: boolean("isLate").default(false).notNull(), // true if added after booking reached Added to PTS
  scheduledAt: timestamp("scheduledAt"),          // when status moved to scheduled
  paidAt: timestamp("paidAt"),                    // when admin marked as paid
  paidById: int("paidById"),                      // FK → users.id (admin who marked paid)
  assignedToId: int("assignedToId"),               // FK → users.id (admin assigned to handle this item)
  actionedAt: timestamp("actionedAt"),             // when admin marked as actioned (for late items)
  jltCompanyCard: boolean("jltCompanyCard").default(false).notNull(), // true = paid with JLT card, funds stay with JLT
  nextFollowUpAt: timestamp("nextFollowUpAt"),     // only set while JLT is awaiting a response from the agent
  lastChasedAt: timestamp("lastChasedAt"),         // most recent request for information/evidence
  lastChasedById: int("lastChasedById"),           // FK → users.id (admin who most recently chased)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("reimbursement_items_status_followup_idx").on(table.status, table.nextFollowUpAt),
]);
export type ReimbursementItem = typeof reimbursementItems.$inferSelect;
export type InsertReimbursementItem = typeof reimbursementItems.$inferInsert;

// ─── Reimbursement Item Docs ─────────────────────────────────────────────────
export const reimbursementItemDocs = mysqlTable("reimbursement_item_docs", {
  id: int("id").autoincrement().primaryKey(),
  reimbursementItemId: int("reimbursementItemId").notNull(), // FK → reimbursement_items.id
  bookingId: int("bookingId").notNull(),                    // FK → bookings.id (for easy querying)
  fileUrl: text("fileUrl").notNull(),
  fileKey: varchar("fileKey", { length: 500 }).notNull(),
  fileName: varchar("fileName", { length: 255 }).notNull(),
  uploadedById: int("uploadedById").notNull(),              // FK → users.id
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type ReimbursementItemDoc = typeof reimbursementItemDocs.$inferSelect;
export type InsertReimbursementItemDoc = typeof reimbursementItemDocs.$inferInsert;

// ─── System Settings ──────────────────────────────────────────────────────────
// Simple key-value store for global system flags (e.g. notifications paused)
export const systemSettings = mysqlTable("system_settings", {
  key: varchar("key", { length: 100 }).primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type SystemSetting = typeof systemSettings.$inferSelect;

// ─── Inbox / IMAP Integration ─────────────────────────────────────────────────

export const imapConfig = mysqlTable("imap_config", {
  id: int("id").autoincrement().primaryKey(),
  host: varchar("host", { length: 255 }).notNull().default(""),
  port: int("port").notNull().default(993),
  email: varchar("email", { length: 320 }).notNull().default(""),
  passwordEncrypted: varchar("passwordEncrypted", { length: 2048 }).notNull().default(""),
  useSsl: boolean("useSsl").notNull().default(true),
  agentAccessEnabled: boolean("agentAccessEnabled").notNull().default(false), // feature flag: hide from agents until tested
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type ImapConfig = typeof imapConfig.$inferSelect;

export const cachedEmails = mysqlTable("cached_emails", {
  id: int("id").autoincrement().primaryKey(),
  uid: varchar("uid", { length: 128 }).notNull().unique(),
  subject: varchar("subject", { length: 1000 }).notNull().default(""),
  fromAddress: varchar("fromAddress", { length: 320 }).notNull().default(""),
  fromName: varchar("fromName", { length: 255 }).notNull().default(""),
  emailDate: timestamp("emailDate").notNull(),
  bodyText: mediumtext("bodyText"),
  bodyHtml: mediumtext("bodyHtml"),
  snippet: varchar("snippet", { length: 500 }).notNull().default(""),
  hasAttachments: boolean("hasAttachments").notNull().default(false),
  attachmentNames: text("attachmentNames"),   // JSON array of filenames
  s3Keys: text("s3Keys"),                     // JSON array of {filename, contentType, s3Key, s3Url, size}
  pdfText: mediumtext("pdfText"),             // Extracted text from all PDF attachments (persisted at import time)
  importedAt: timestamp("importedAt").defaultNow().notNull(),
});
export type CachedEmail = typeof cachedEmails.$inferSelect;

export const inboxAuditLogs = mysqlTable("inbox_audit_logs", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  guestName: varchar("guestName", { length: 255 }).notNull(),
  departureDate: varchar("departureDate", { length: 32 }).notNull(),
  bookingReference: varchar("bookingReference", { length: 128 }),
  resultsCount: int("resultsCount").notNull().default(0),
  searchedAt: timestamp("searchedAt").defaultNow().notNull(),
});
export type InboxAuditLog = typeof inboxAuditLogs.$inferSelect;
export type InsertCachedEmail = typeof cachedEmails.$inferInsert;
export type InsertImapConfig = typeof imapConfig.$inferInsert;
export type InsertInboxAuditLog = typeof inboxAuditLogs.$inferInsert;

// Links a cached inbox email to a booking registration
export const bookingEmailLinks = mysqlTable("booking_email_links", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull(),
  cachedEmailId: int("cachedEmailId").notNull(),
  linkedBy: int("linkedBy").notNull(),           // userId who created the link
  note: varchar("note", { length: 500 }),        // optional agent note
  linkedAt: timestamp("linkedAt").defaultNow().notNull(),
});
export type BookingEmailLink = typeof bookingEmailLinks.$inferSelect;
export type InsertBookingEmailLink = typeof bookingEmailLinks.$inferInsert;

// ─── CRM: Prospects ───────────────────────────────────────────────────────────

export const prospects = mysqlTable("prospects", {
  id: int("id").autoincrement().primaryKey(),
  // Basic contact info (from embeddable enquiry form)
  firstName: varchar("firstName", { length: 100 }).notNull(),
  lastName: varchar("lastName", { length: 100 }).notNull(),
  email: varchar("email", { length: 320 }).notNull(),
  phone: varchar("phone", { length: 30 }),
  marketingConsent: boolean("marketingConsent").default(false).notNull(),
  // Recruitment pipeline stage
  stage: mysqlEnum("stage", [
    "New Enquiry",
    "AR Submitted",
    "AR Approved",
    "Discovery Call Booked",
    "Approved",
    "Rejected",
    "Lost",
    "Won",
  ]).default("New Enquiry").notNull(),
  // Extended CRM profile (filled in over time)
  uniqueAgentId: varchar("uniqueAgentId", { length: 20 }).unique(), // e.g. JLT-0042
  personalEmail: varchar("personalEmail", { length: 320 }),
  jltEmail: varchar("jltEmail", { length: 320 }),
  mobile: varchar("mobile", { length: 30 }),
  addressLine1: varchar("addressLine1", { length: 255 }),
  addressLine2: varchar("addressLine2", { length: 255 }),
  city: varchar("city", { length: 100 }),
  postcode: varchar("postcode", { length: 20 }),
  ukRegion: varchar("ukRegion", { length: 100 }),
  // ID documents (S3 URLs)
  idDocUrl: text("idDocUrl"),
  idDocKey: varchar("idDocKey", { length: 500 }),
  proofOfAddressUrl: text("proofOfAddressUrl"),
  proofOfAddressKey: varchar("proofOfAddressKey", { length: 500 }),
  // Bank details for commission payouts (AES-256 encrypted)
  bankAccountName: varchar("bankAccountName", { length: 255 }),
  bankSortCode: varchar("bankSortCode", { length: 512 }),       // encrypted
  bankAccountNumber: varchar("bankAccountNumber", { length: 512 }), // encrypted
  // Portal access flags (for Won agents)
  wonPortalAccess: boolean("wonPortalAccess").default(false).notNull(),
  fullPortalAccess: boolean("fullPortalAccess").default(false).notNull(),
  linkedUserId: int("linkedUserId"),  // FK → users.id once they have a portal account
  // Admin notes
  adminNotes: text("adminNotes"),
  // Metadata
  source: varchar("source", { length: 100 }).default("enquiry_form"), // enquiry_form, manual, import
  createdById: int("createdById"),  // FK → users.id (null = public form)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type Prospect = typeof prospects.$inferSelect;
export type InsertProspect = typeof prospects.$inferInsert;

// ─── CRM: Prospect Tags ───────────────────────────────────────────────────────

export const prospectTags = mysqlTable("prospect_tags", {
  id: int("id").autoincrement().primaryKey(),
  prospectId: int("prospectId").notNull(),  // FK → prospects.id
  tag: varchar("tag", { length: 100 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type ProspectTag = typeof prospectTags.$inferSelect;

// ─── CRM: Prospect Pipeline History ──────────────────────────────────────────

export const prospectPipelineHistory = mysqlTable("prospect_pipeline_history", {
  id: int("id").autoincrement().primaryKey(),
  prospectId: int("prospectId").notNull(),  // FK → prospects.id
  fromStage: varchar("fromStage", { length: 100 }),
  toStage: varchar("toStage", { length: 100 }).notNull(),
  movedById: int("movedById"),  // FK → users.id (null = system/public)
  note: varchar("note", { length: 500 }),
  movedAt: timestamp("movedAt").defaultNow().notNull(),
});
export type ProspectPipelineHistory = typeof prospectPipelineHistory.$inferSelect;

// ─── CRM: Agent Application (AR) Form Responses ───────────────────────────────

export const prospectArForms = mysqlTable("prospect_ar_forms", {
  id: int("id").autoincrement().primaryKey(),
  prospectId: int("prospectId").notNull(),  // FK → prospects.id
  // Section 1: Background & Experience
  whyInterested: text("whyInterested"),
  isSelfEmployed: varchar("isSelfEmployed", { length: 10 }),  // Yes/No
  hasTravelExperience: varchar("hasTravelExperience", { length: 10 }),  // Yes/No
  travelExperienceDetails: text("travelExperienceDetails"),
  currentJob: varchar("currentJob", { length: 255 }),
  // Section 2: Travel Business Plans
  businessGoal12Months: varchar("businessGoal12Months", { length: 100 }),  // Earn some extra income / Replace my current income / Build a full-time travel business / Not sure yet
  travelSpecialisation: text("travelSpecialisation"),
  weeklyHours: varchar("weeklyHours", { length: 50 }),  // Less than 5 hours / 5-10 hours / 10-20 hours / Full time
  // Section 3: Mindset & Readiness
  hasHomeSupport: varchar("hasHomeSupport", { length: 20 }),  // Yes/No/Not sure yet
  investmentReadiness: varchar("investmentReadiness", { length: 100 }),
  understandsSelfEmployed: varchar("understandsSelfEmployed", { length: 100 }),
  biggestHesitation: text("biggestHesitation"),
  // Section 4: Financial & Tech Readiness
  techConfidence: varchar("techConfidence", { length: 100 }),
  financialReadiness: varchar("financialReadiness", { length: 100 }),
  // Section 5: Long-Term Vision
  twoYearVision: text("twoYearVision"),
  // Section 6: How Did You Hear About Us
  hearAboutUs: varchar("hearAboutUs", { length: 255 }),  // comma-separated: Facebook, Instagram, TikTok, Recommended by someone, Other
  hearAboutUsDetails: varchar("hearAboutUsDetails", { length: 255 }),
  lookingAtOtherAgencies: varchar("lookingAtOtherAgencies", { length: 10 }),  // Yes/No
  otherAgenciesDetails: varchar("otherAgenciesDetails", { length: 255 }),
  confirmationAccepted: boolean("confirmationAccepted").default(false).notNull(),
  // Admin review
  reviewStatus: mysqlEnum("reviewStatus", ["pending", "approved", "rejected"]).default("pending").notNull(),
  reviewNotes: text("reviewNotes"),
  reviewedById: int("reviewedById"),  // FK → users.id
  reviewedAt: timestamp("reviewedAt"),
  submittedAt: timestamp("submittedAt").defaultNow().notNull(),
});
export type ProspectArForm = typeof prospectArForms.$inferSelect;
export type InsertProspectArForm = typeof prospectArForms.$inferInsert;

// ─── CRM: Supplier Logins per Prospect/Agent ─────────────────────────────────

export const prospectSupplierLogins = mysqlTable("prospect_supplier_logins", {
  id: int("id").autoincrement().primaryKey(),
  prospectId: int("prospectId").notNull(),  // FK → prospects.id
  supplierName: varchar("supplierName", { length: 255 }).notNull(),
  username: varchar("username", { length: 255 }),
  passwordEncrypted: varchar("passwordEncrypted", { length: 512 }),  // AES-256 encrypted
  loginUrl: varchar("loginUrl", { length: 500 }),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type ProspectSupplierLogin = typeof prospectSupplierLogins.$inferSelect;

// ─── CRM: Contract Templates ──────────────────────────────────────────────────

export const contractTemplates = mysqlTable("contract_templates", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  pdfUrl: text("pdfUrl").notNull(),
  pdfKey: varchar("pdfKey", { length: 500 }).notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  uploadedById: int("uploadedById").notNull(),  // FK → users.id
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type ContractTemplate = typeof contractTemplates.$inferSelect;

// ─── CRM: Signed Contracts ────────────────────────────────────────────────────

export const prospectContracts = mysqlTable("prospect_contracts", {
  id: int("id").autoincrement().primaryKey(),
  prospectId: int("prospectId").notNull(),  // FK → prospects.id
  templateId: int("templateId"),  // FK → contract_templates.id
  signingToken: varchar("signingToken", { length: 128 }).unique(),  // secure URL token
  signingTokenExpiresAt: timestamp("signingTokenExpiresAt"),
  signerName: varchar("signerName", { length: 255 }),
  signerAddress: text("signerAddress"),
  signatureDataUrl: text("signatureDataUrl"),  // base64 canvas signature image
  signedPdfUrl: text("signedPdfUrl"),  // S3 URL of generated signed PDF
  signedPdfKey: varchar("signedPdfKey", { length: 500 }),
  sentAt: timestamp("sentAt"),
  signedAt: timestamp("signedAt"),
  // ─── Legal evidence fields ───────────────────────────────────────────────────
  signingIp: varchar("signingIp", { length: 64 }),                  // IP address at time of signing
  signingUserAgent: text("signingUserAgent"),                        // Browser/device at time of signing
  consentConfirmed: boolean("consentConfirmed").default(false),      // Explicit "I agree" checkbox
  contractTextSnapshot: longtext("contractTextSnapshot"),            // Full contract HTML at moment of signing
  contractHash: varchar("contractHash", { length: 128 }),           // SHA-256 of (contractText+signature+timestamp)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type ProspectContract = typeof prospectContracts.$inferSelect;

// ─── CRM: Email Campaigns ─────────────────────────────────────────────────────
// Full marketing campaigns (ad-hoc bulk sends to prospects or agents)

export const emailCampaigns = mysqlTable("email_campaigns", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  audienceType: mysqlEnum("audienceType", ["prospect", "agent"]).notNull().default("prospect"),
  segmentFilters: text("segmentFilters"),                           // JSON string: { stages?, tags?, membershipTiers?, trainingStages? }
  subject: varchar("subject", { length: 500 }).notNull(),
  bodyHtml: longtext("bodyHtml").notNull(),
  bodyText: text("bodyText"),
  templateId: int("templateId"),                                    // FK → emailTemplates.id (if based on template)
  status: mysqlEnum("status", ["draft", "sending", "sent", "failed"]).default("draft").notNull(),
  totalRecipients: int("totalRecipients").default(0),
  sentAt: timestamp("sentAt"),
  sentById: int("sentById"),                                        // FK → users.id
  sentByName: varchar("sentByName", { length: 128 }),
  createdById: int("createdById"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type EmailCampaign = typeof emailCampaigns.$inferSelect;
export type InsertEmailCampaign = typeof emailCampaigns.$inferInsert;

// ─── CRM: Email Sends (per-recipient tracking for campaigns and drip steps) ──

export const emailSends = mysqlTable("email_sends", {
  id: int("id").autoincrement().primaryKey(),
  campaignId: int("campaignId"),                                    // FK → emailCampaigns.id (null for drip)
  dripStepId: int("dripStepId"),                                    // FK → emailDripSteps.id (null for campaign)
  enrollmentId: int("enrollmentId"),                                // FK → emailDripEnrollments.id (null for campaign)
  recipientEmail: varchar("recipientEmail", { length: 320 }).notNull(),
  recipientName: varchar("recipientName", { length: 255 }),
  recipientType: mysqlEnum("recipientType", ["prospect", "agent"]).notNull(),
  recipientId: int("recipientId"),                                  // FK → agentCrmProfiles.id or users.id
  subject: varchar("subject", { length: 500 }).notNull(),
  resendMessageId: varchar("resendMessageId", { length: 255 }),     // Resend message ID for webhook matching
  status: mysqlEnum("status", ["queued", "sent", "delivered", "opened", "clicked", "bounced", "complained", "failed"]).default("queued").notNull(),
  sentAt: timestamp("sentAt"),
  deliveredAt: timestamp("deliveredAt"),
  openedAt: timestamp("openedAt"),
  clickedAt: timestamp("clickedAt"),
  bouncedAt: timestamp("bouncedAt"),
  failedReason: varchar("failedReason", { length: 500 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type EmailSend = typeof emailSends.$inferSelect;
export type InsertEmailSend = typeof emailSends.$inferInsert;

// ─── CRM: Commission Remittances (weekly CSV uploads) ────────────────────────

export const commissionRemittances = mysqlTable("commission_remittances", {
  id: int("id").autoincrement().primaryKey(),
  uploadedById: int("uploadedById").notNull(),  // FK → users.id
  filename: varchar("filename", { length: 255 }).notNull(),
  csvUrl: text("csvUrl"),  // S3 URL of original CSV
  csvKey: varchar("csvKey", { length: 500 }),
  periodLabel: varchar("periodLabel", { length: 100 }),  // e.g. "Week ending 14 Apr 2026"
  uploadedAt: timestamp("uploadedAt").defaultNow().notNull(),
});
export type CommissionRemittance = typeof commissionRemittances.$inferSelect;

export const commissionRemittanceItems = mysqlTable("commission_remittance_items", {
  id: int("id").autoincrement().primaryKey(),
  remittanceId: int("remittanceId").notNull(),  // FK → commission_remittances.id
  agentId: int("agentId"),  // FK → users.id (null if not matched)
  agentCode: varchar("agentCode", { length: 50 }),  // from CSV
  agentName: varchar("agentName", { length: 255 }),  // from CSV
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  bookingRef: varchar("bookingRef", { length: 100 }),
  description: varchar("description", { length: 500 }),
  notificationSentAt: timestamp("notificationSentAt"),
});
export type CommissionRemittanceItem = typeof commissionRemittanceItems.$inferSelect;

// ─── CRM: GoCardless / Payment Config ────────────────────────────────────────

export const paymentConfig = mysqlTable("payment_config", {
  id: int("id").autoincrement().primaryKey(),
  stripeJoiningFeeUrl: text("stripeJoiningFeeUrl"),  // Stripe payment link for £297
  // GoCardless mandate links: 2 tiers × 3 payment dates = 6 links
  businessClassDay1Url: text("businessClassDay1Url"),
  businessClassDay15Url: text("businessClassDay15Url"),
  businessClassDay28Url: text("businessClassDay28Url"),
  firstClassDay1Url: text("firstClassDay1Url"),
  firstClassDay15Url: text("firstClassDay15Url"),
  firstClassDay28Url: text("firstClassDay28Url"),
  updatedById: int("updatedById"),  // FK → users.id
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type PaymentConfig = typeof paymentConfig.$inferSelect;

// ─── Agent CRM: Extended Profile ─────────────────────────────────────────────
export const agentCrmProfiles = mysqlTable("agent_crm_profiles", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().unique(), // FK → users.id
  uniqueAgentId: varchar("uniqueAgentId", { length: 20 }).unique(), // e.g. JLT-0042
  jltEmail: varchar("jltEmail", { length: 320 }),
  personalEmail: varchar("personalEmail", { length: 320 }),
  mobile: varchar("mobile", { length: 30 }),
  addressLine1: varchar("addressLine1", { length: 255 }),
  addressLine2: varchar("addressLine2", { length: 255 }),
  city: varchar("city", { length: 100 }),
  postcode: varchar("postcode", { length: 20 }),
  ukRegion: varchar("ukRegion", { length: 100 }),
  idDocUrl: text("idDocUrl"),
  idDocKey: varchar("idDocKey", { length: 500 }),
  proofOfAddressUrl: text("proofOfAddressUrl"),
  proofOfAddressKey: varchar("proofOfAddressKey", { length: 500 }),
  bankAccountName: varchar("bankAccountName", { length: 255 }),
  bankSortCode: varchar("bankSortCode", { length: 512 }),       // AES-256 encrypted
  bankAccountNumber: varchar("bankAccountNumber", { length: 512 }), // AES-256 encrypted
  businessEmail: varchar("businessEmail", { length: 320 }),      // IRS/Topdog login email
  membershipTier: varchar("membershipTier", { length: 100 }),    // Business Class / First Class
  topdogRetailerName: varchar("topdogRetailerName", { length: 255 }),
  topdogRetailerCode: varchar("topdogRetailerCode", { length: 50 }),
  // Structured profile fields
  agentStatus: varchar("agentStatus", { length: 50 }).default("active"),  // active | paused | in_notice | cancelled
  businessName: varchar("businessName", { length: 255 }),                 // trading/business name
  retailerCode: varchar("retailerCode", { length: 50 }),                  // supplier retailer code
  introducedBy: varchar("introducedBy", { length: 255 }),                 // referral source
  dateJoined: varchar("dateJoined", { length: 30 }),                      // ISO date string
  monthlySub: varchar("monthlySub", { length: 50 }),                      // e.g. £87 / £127
  internalNotes: text("internalNotes"),                                   // replaces adminNotes
  adminNotes: text("adminNotes"),                                         // kept for legacy data
  teamId: int("teamId"),                                                    // FK → agent_teams.id (for Duo/Trio groupings)
  // Status-change workflow date fields
  pauseEndsAt: timestamp("pauseEndsAt"),                                    // Date when pause period ends
  noticeEndsAt: timestamp("noticeEndsAt"),                                  // Agent's final date at JLT (in_notice)
  cancelledAt: timestamp("cancelledAt"),                                    // Date agent was cancelled / final date recorded
  suspendedAt: timestamp("suspendedAt"),                                    // Date agent was suspended
  suspensionReason: varchar("suspensionReason", { length: 255 }),             // e.g. 'non_payment', 'manual'
  cancelChecklist: json("cancelChecklist"),                                 // JSON array of ticked offboarding items
  trainingStage: varchar("trainingStage", { length: 50 }),                   // Training | Agent Accelerator | Accredited
  // Academy progression dates make the 8-week Accredited approval gate auditable.
  academyAcceleratorStartedAt: timestamp("academyAcceleratorStartedAt"),
  academyAccreditedAt: timestamp("academyAccreditedAt"),
  // Emergency contact (collected during onboarding)
  emergencyContactName: varchar("emergencyContactName", { length: 255 }),
  emergencyContactPhone: varchar("emergencyContactPhone", { length: 30 }),
  // Preferred monthly payment day: 1, 15, or 28
  preferredPaymentDay: int("preferredPaymentDay"),
  // JLT email address preference (collected during onboarding)
  jltEmailPreference: varchar("jltEmailPreference", { length: 320 }),
  // Staff-selected operational correspondence route. Login and recovery remain users.email.
  correspondenceEmailKind: mysqlEnum("correspondenceEmailKind", ["jlt", "personal", "business"]),
  // Orbit beta access — admin-controlled toggle
  orbitEnabled: boolean("orbitEnabled").default(false).notNull(),
  // Payment exemption — Duo/Trio secondary members covered by lead's subscription
  paymentExempt: boolean("paymentExempt").default(false).notNull(),
  paymentExemptReason: varchar("paymentExemptReason", { length: 255 }), // e.g. "Duo secondary — covered by Jane Smith"
  // Notice-period agents who remain contractually active until their final client has returned
  inContract: boolean("inContract").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type AgentCrmProfile = typeof agentCrmProfiles.$inferSelect;

// ─── Consumer website: published agent profiles ───────────────────────────────
// These records intentionally remain separate from agent_crm_profiles. The CRM
// contains private personal, banking, membership, compliance, and operational data
// which must never be made available to the public website.
export const publicAgentProfiles = mysqlTable("public_agent_profiles", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().unique(),
  displayName: varchar("displayName", { length: 255 }),
  businessName: varchar("businessName", { length: 255 }),
  biography: text("biography"),
  profilePhotoUrl: text("profilePhotoUrl"),
  profilePhotoKey: varchar("profilePhotoKey", { length: 500 }),
  listingTown: varchar("listingTown", { length: 120 }),
  townLatitude: decimal("townLatitude", { precision: 10, scale: 7 }),
  townLongitude: decimal("townLongitude", { precision: 10, scale: 7 }),
  enquiryDeliveryEmail: varchar("enquiryDeliveryEmail", { length: 320 }), // Never returned by a public procedure
  // Draft columns above are never read by public callers. Each publish action
  // copies safe public fields and approved tag IDs into this immutable-at-read
  // snapshot, so subsequent agent edits remain private until re-approved.
  publishedSnapshot: json("publishedSnapshot"),
  publishedTagIds: json("publishedTagIds"),
  publishedEnquiryDeliveryEmail: varchar("publishedEnquiryDeliveryEmail", { length: 320 }), // Private; only used to deliver an approved live form
  websiteUrl: varchar("websiteUrl", { length: 1000 }),
  instagramUrl: varchar("instagramUrl", { length: 1000 }),
  tiktokUrl: varchar("tiktokUrl", { length: 1000 }),
  facebookUrl: varchar("facebookUrl", { length: 1000 }),
  linkedinUrl: varchar("linkedinUrl", { length: 1000 }),
  youtubeUrl: varchar("youtubeUrl", { length: 1000 }),
  pinterestUrl: varchar("pinterestUrl", { length: 1000 }),
  consentConfirmedAt: timestamp("consentConfirmedAt"),
  reviewStatus: mysqlEnum("reviewStatus", ["draft", "in_review", "changes_requested", "published", "hidden"]).default("draft").notNull(),
  isPublished: boolean("isPublished").default(false).notNull(),
  publicSlug: varchar("publicSlug", { length: 180 }).unique(),
  submittedAt: timestamp("submittedAt"),
  reviewedById: int("reviewedById"),
  reviewedAt: timestamp("reviewedAt"),
  reviewNote: text("reviewNote"),
  publishedAt: timestamp("publishedAt"),
  hiddenAt: timestamp("hiddenAt"),
  hiddenReason: varchar("hiddenReason", { length: 100 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("public_agent_profiles_published_idx").on(table.isPublished),
  index("public_agent_profiles_town_idx").on(table.listingTown),
]);
export type PublicAgentProfile = typeof publicAgentProfiles.$inferSelect;

// JLT-managed directory choices. Agents select from these approved tags but never
// create uncontrolled public labels themselves.
export const publicSpecialityTags = mysqlTable("public_speciality_tags", {
  id: int("id").autoincrement().primaryKey(),
  category: mysqlEnum("category", ["destination", "travel_type"]).notNull(),
  label: varchar("label", { length: 120 }).notNull(),
  slug: varchar("slug", { length: 140 }).notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  sortOrder: int("sortOrder").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  uniqueIndex("public_speciality_tags_category_slug_unique").on(table.category, table.slug),
  index("public_speciality_tags_active_idx").on(table.isActive, table.category),
]);
export type PublicSpecialityTag = typeof publicSpecialityTags.$inferSelect;

export const publicAgentProfileTags = mysqlTable("public_agent_profile_tags", {
  id: int("id").autoincrement().primaryKey(),
  profileId: int("profileId").notNull(),
  specialityTagId: int("specialityTagId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("public_agent_profile_tags_profile_tag_unique").on(table.profileId, table.specialityTagId),
  index("public_agent_profile_tags_tag_idx").on(table.specialityTagId),
]);

// Immutable timeline of agent edits, staff decisions, and automatic visibility
// changes made from the authoritative CRM status transition.
export const publicAgentProfileChanges = mysqlTable("public_agent_profile_changes", {
  id: int("id").autoincrement().primaryKey(),
  profileId: int("profileId").notNull(),
  agentId: int("agentId").notNull(),
  action: mysqlEnum("action", ["draft_saved", "submitted", "published", "changes_requested", "hidden_manual", "hidden_status", "reactivation_review"]).notNull(),
  actorUserId: int("actorUserId"),
  note: text("note"),
  snapshot: json("snapshot"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("public_agent_profile_changes_profile_idx").on(table.profileId, table.createdAt),
]);

// Consumer messages are held apart from booking/CRM data. The selected agent's
// private delivery address stays on public_agent_profiles and is never returned to
// a public caller.
export const publicEnquiries = mysqlTable("public_enquiries", {
  id: int("id").autoincrement().primaryKey(),
  profileId: int("profileId").notNull(),
  agentId: int("agentId").notNull(),
  showcaseId: int("showcaseId"), // Optional Portal-owned holiday showcase context
  customerName: varchar("customerName", { length: 255 }).notNull(),
  customerEmail: varchar("customerEmail", { length: 320 }).notNull(),
  customerPhone: varchar("customerPhone", { length: 40 }),
  travelBrief: text("travelBrief").notNull(),
  consentConfirmedAt: timestamp("consentConfirmedAt").notNull(),
  ipHash: varchar("ipHash", { length: 128 }).notNull(),
  deliveryStatus: mysqlEnum("deliveryStatus", ["pending", "sent", "failed"]).default("pending").notNull(),
  deliveryError: varchar("deliveryError", { length: 500 }),
  deliveredAt: timestamp("deliveredAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("public_enquiries_profile_idx").on(table.profileId, table.createdAt),
  index("public_enquiries_showcase_idx").on(table.showcaseId, table.createdAt),
  index("public_enquiries_rate_limit_idx").on(table.ipHash, table.createdAt),
]);

// Site-wide public trust copy is deliberately controlled by staff instead of
// being embedded only in frontend code. This keeps factual figures and wording
// reviewable, auditable and editable without touching individual agent records.
export const publicSiteSettings = mysqlTable("public_site_settings", {
  key: varchar("key", { length: 100 }).primaryKey(),
  value: json("value").notNull(),
  updatedById: int("updatedById"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

// A customer who cannot identify or reach their agent can request help without
// exposing a staff inbox on the public site. These cases stay separate from
// bookings, agent enquiries and private CRM records, and carry their own
// limited audit trail/status for staff routing.
export const consumerSupportCases = mysqlTable("consumer_support_cases", {
  id: int("id").autoincrement().primaryKey(),
  customerName: varchar("customerName", { length: 255 }).notNull(),
  customerEmail: varchar("customerEmail", { length: 320 }).notNull(),
  customerPhone: varchar("customerPhone", { length: 40 }),
  bookingReference: varchar("bookingReference", { length: 120 }),
  agentOrBusinessName: varchar("agentOrBusinessName", { length: 255 }),
  departureDate: timestamp("departureDate"),
  message: text("message").notNull(),
  consentConfirmedAt: timestamp("consentConfirmedAt").notNull(),
  ipHash: varchar("ipHash", { length: 128 }).notNull(),
  status: mysqlEnum("status", ["new", "in_progress", "resolved"]).default("new").notNull(),
  assignedToId: int("assignedToId"),
  resolvedAt: timestamp("resolvedAt"),
  resolvedById: int("resolvedById"),
  internalNote: text("internalNote"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("consumer_support_cases_status_idx").on(table.status, table.createdAt),
  index("consumer_support_cases_ip_rate_limit_idx").on(table.ipHash, table.createdAt),
]);

// Reserved for the later curated public supplier / partner showcase. This remains
// separate from the private supplier directory and contains no credentials or
// internal commercial terms.
export const publicPartnerProfiles = mysqlTable("public_partner_profiles", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  slug: varchar("slug", { length: 180 }).notNull().unique(),
  category: varchar("category", { length: 120 }),
  summary: text("summary"),
  logoUrl: text("logoUrl"),
  websiteUrl: varchar("websiteUrl", { length: 1000 }),
  isPublished: boolean("isPublished").default(false).notNull(),
  sortOrder: int("sortOrder").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

// ─── Consumer website: Portal-owned holiday showcase snapshots ────────────────
// Orbit sends one strict, public-only snapshot. It is never refreshed from Orbit:
// public rendering and all lifecycle management happen solely in this portal.
export const publicHolidayShowcases = mysqlTable("public_holiday_showcases", {
  id: int("id").autoincrement().primaryKey(),
  agentId: int("agentId").notNull(),
  publicProfileId: int("publicProfileId").notNull(),
  externalPublicationId: varchar("externalPublicationId", { length: 100 }).notNull().unique(),
  publicSlug: varchar("publicSlug", { length: 220 }).notNull().unique(),
  title: varchar("title", { length: 255 }).notNull(),
  summary: text("summary").notNull(),
  destination: varchar("destination", { length: 255 }).notNull(),
  travelPeriodLabel: varchar("travelPeriodLabel", { length: 140 }),
  durationNights: int("durationNights"),
  priceMode: mysqlEnum("priceMode", ["from"]).default("from"),
  priceAmount: decimal("priceAmount", { precision: 12, scale: 2 }),
  priceCurrency: varchar("priceCurrency", { length: 3 }),
  pricePerPerson: boolean("pricePerPerson").default(true),
  heroImageUrl: text("heroImageUrl"),
  heroImageSource: mysqlEnum("heroImageSource", ["supplier", "agent_upload"]),
  // Optional public-only gallery for itinerary detail pages. This is separate
  // from the hero image used for profile-card thumbnails.
  itineraryImages: json("itineraryImages"),
  // Optional ordered public story supplied by Orbit. When present, it takes
  // precedence over the legacy day-by-day itinerary for consumer rendering.
  curatedSections: json("curatedSections"),
  // Portal-managed, customer-facing discovery tags. These do not alter the
  // immutable Orbit source snapshot and are reviewed before publication.
  editorialTags: json("editorialTags"),
  itinerary: json("itinerary").notNull(),
  accommodationOptions: json("accommodationOptions").notNull(),
  inclusions: json("inclusions").notNull(),
  practicalNotes: json("practicalNotes").notNull(),
  sourceSnapshot: json("sourceSnapshot").notNull(),
  isPublished: boolean("isPublished").default(true).notNull(),
  sortOrder: int("sortOrder").default(0).notNull(),
  expiresAt: timestamp("expiresAt"),
  unpublishedAt: timestamp("unpublishedAt"),
  unpublishedById: int("unpublishedById"),
  unpublishedReason: varchar("unpublishedReason", { length: 100 }),
  deletedAt: timestamp("deletedAt"),
  deletedById: int("deletedById"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("public_holiday_showcases_profile_visible_idx").on(table.publicProfileId, table.isPublished, table.expiresAt),
  index("public_holiday_showcases_agent_idx").on(table.agentId, table.updatedAt),
]);
export type PublicHolidayShowcase = typeof publicHolidayShowcases.$inferSelect;

// Append-only audit history for external receipt and portal-owned lifecycle events.
export const publicHolidayShowcaseEvents = mysqlTable("public_holiday_showcase_events", {
  id: int("id").autoincrement().primaryKey(),
  showcaseId: int("showcaseId").notNull(),
  agentId: int("agentId").notNull(),
  action: mysqlEnum("action", ["received", "hidden", "unpublished", "reordered", "expiry_set", "expired", "deleted", "edit_submitted", "edit_approved", "edit_rejected"]).notNull(),
  actorUserId: int("actorUserId"),
  note: varchar("note", { length: 500 }),
  metadata: json("metadata"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("public_holiday_showcase_events_showcase_idx").on(table.showcaseId, table.createdAt),
]);

// Agent-authored public-copy changes wait here for staff review. The original
// Orbit source snapshot remains immutable on public_holiday_showcases.
export const publicHolidayShowcaseEditRequests = mysqlTable("public_holiday_showcase_edit_requests", {
  id: int("id").autoincrement().primaryKey(),
  showcaseId: int("showcaseId").notNull(),
  agentId: int("agentId").notNull(),
  status: mysqlEnum("status", ["pending", "approved", "changes_requested", "rejected"]).default("pending").notNull(),
  draft: json("draft").notNull(),
  agentNote: varchar("agentNote", { length: 500 }),
  reviewNote: varchar("reviewNote", { length: 500 }),
  reviewedById: int("reviewedById"),
  reviewedAt: timestamp("reviewedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("public_holiday_showcase_edit_requests_showcase_idx").on(table.showcaseId, table.createdAt),
  index("public_holiday_showcase_edit_requests_status_idx").on(table.status, table.createdAt),
  index("public_holiday_showcase_edit_requests_agent_idx").on(table.agentId, table.createdAt),
]);
export type PublicHolidayShowcaseEditRequest = typeof publicHolidayShowcaseEditRequests.$inferSelect;

// ─── Agent CRM: Tags ──────────────────────────────────────────────────────────
export const agentTags = mysqlTable("agent_tags", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(), // FK → users.id
  tag: varchar("tag", { length: 100 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type AgentTag = typeof agentTags.$inferSelect;

// ─── Agent CRM: Supplier Logins ───────────────────────────────────────────────
export const agentSupplierLogins = mysqlTable("agent_supplier_logins", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(), // FK → users.id
  supplierName: varchar("supplierName", { length: 255 }).notNull(),
  loginUrl: varchar("loginUrl", { length: 1000 }),
  username: varchar("username", { length: 255 }),
  passwordEncrypted: varchar("passwordEncrypted", { length: 512 }), // AES-256 encrypted
  notes: text("notes"),
  welcomeEmailSentAt: timestamp("welcomeEmailSentAt"), // when the Aviate welcome email was sent
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type AgentSupplierLogin = typeof agentSupplierLogins.$inferSelect;

// ─── Agent CRM: Change Requests ───────────────────────────────────────────────
export const agentChangeRequests = mysqlTable("agent_change_requests", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),                                        // FK → users.id (the agent)
  fieldName: varchar("fieldName", { length: 100 }).notNull(),            // e.g. "addressLine1", "bankSortCode"
  fieldLabel: varchar("fieldLabel", { length: 150 }).notNull(),          // human-readable label
  currentValue: text("currentValue"),                                     // current value at time of request
  requestedValue: text("requestedValue").notNull(),                       // what the agent wants it changed to
  reason: text("reason"),                                                 // optional reason from agent
  status: varchar("status", { length: 20 }).notNull().default("pending"), // pending | approved | rejected
  adminNote: text("adminNote"),                                           // admin's note on review
  reviewedById: int("reviewedById"),                                      // FK → users.id (admin who reviewed)
  reviewedAt: timestamp("reviewedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type AgentChangeRequest = typeof agentChangeRequests.$inferSelect;

// ─── Agent CRM: Status Events (audit log) ───────────────────────────────────
export const agentStatusEvents = mysqlTable("agent_status_events", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),                                          // FK → users.id (the agent)
  fromStatus: varchar("fromStatus", { length: 50 }),                       // previous status
  toStatus: varchar("toStatus", { length: 50 }).notNull(),                 // new status
  adminId: int("adminId").notNull(),                                        // FK → users.id (admin who made change)
  notes: text("notes"),                                                     // optional admin notes
  pauseEndsAt: timestamp("pauseEndsAt"),                                    // for paused events
  noticeEndsAt: timestamp("noticeEndsAt"),                                  // for in_notice events
  departureReasons: json("departureReasons"),                               // structured reason keys captured when an agent gives notice
  departureDetails: text("departureDetails"),                               // optional staff context / detail behind the selected reasons
  cancelledAt: timestamp("cancelledAt"),                                    // for cancelled events
  cancelChecklist: json("cancelChecklist"),                                 // JSON array of ticked checklist items
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type AgentStatusEvent = typeof agentStatusEvents.$inferSelect;

// ─── Agent Teams (Duo / Trio groupings) ──────────────────────────────────────
export const agentTeams = mysqlTable("agent_teams", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 200 }).notNull(),                       // e.g. "Smith Travel Duo"
  membershipTier: varchar("membershipTier", { length: 50 }),              // Business Duo / Business Trio / First Class Duo
  monthlySub: varchar("monthlySub", { length: 20 }),                     // shared monthly price e.g. "174"
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type AgentTeam = typeof agentTeams.$inferSelect;

// ─── PTS Remittance Batches ───────────────────────────────────────────────────
export const remittanceBatches = mysqlTable("remittance_batches", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 200 }).notNull(),          // e.g. "Week of 14 Apr 2026"
  weekOf: timestamp("weekOf").notNull(),                      // start of the week this remittance covers
  uploadedById: int("uploadedById").notNull(),                // FK → users.id (admin who uploaded)
  totalRemittance: decimal("totalRemittance", { precision: 12, scale: 2 }).notNull().default("0"),
  totalLines: int("totalLines").notNull().default(0),
  matchedLines: int("matchedLines").notNull().default(0),
  unmatchedLines: int("unmatchedLines").notNull().default(0),
  pushedToAgentsAt: timestamp("pushedToAgentsAt"),            // when Push to Agents was last run
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type RemittanceBatch = typeof remittanceBatches.$inferSelect;

// ─── PTS Remittance Lines ─────────────────────────────────────────────────────
export const remittanceLines = mysqlTable("remittance_lines", {
  id: int("id").autoincrement().primaryKey(),
  batchId: int("batchId").notNull(),                          // FK → remittance_batches.id
  // Raw PTS columns
  clientName: varchar("clientName", { length: 255 }).notNull(),
  ptsRef: varchar("ptsRef", { length: 100 }).notNull(),       // Booking Reference from PTS
  returnDate: varchar("returnDate", { length: 50 }),
  pax: int("pax"),
  currency: varchar("currency", { length: 10 }).default("GBP"),
  totalIn: decimal("totalIn", { precision: 12, scale: 2 }),
  totalOut: decimal("totalOut", { precision: 12, scale: 2 }),
  sfi: decimal("sfi", { precision: 10, scale: 2 }),
  safi: decimal("safi", { precision: 10, scale: 2 }),
  ptrc: decimal("ptrc", { precision: 10, scale: 2 }),
  pts: decimal("pts", { precision: 10, scale: 2 }),
  vatFromPts: decimal("vatFromPts", { precision: 10, scale: 2 }),  // VAT column from PTS CSV
  remittance: decimal("remittance", { precision: 12, scale: 2 }).notNull(),
  // Calculated fields
  vatFromPortal: decimal("vatFromPortal", { precision: 10, scale: 2 }),   // VAT from portal booking record
  remit80: decimal("remit80", { precision: 12, scale: 2 }),               // 80% agent share
  jlt20: decimal("jlt20", { precision: 12, scale: 2 }),                   // 20% JLT share
  // Matched booking / agent
  bookingId: int("bookingId"),                                // FK → bookings.id (null if unmatched)
  agentId: int("agentId"),                                    // FK → users.id (null if unmatched)
  agentName: varchar("agentName", { length: 255 }),
  agentEmail: varchar("agentEmail", { length: 320 }),
  isMatched: boolean("isMatched").default(false).notNull(),
  // Push state
  pushedToAgent: boolean("pushedToAgent").default(false).notNull(),
  pushedAt: timestamp("pushedAt"),
  // Processing flag — set when matched booking has a commission claim still in 'processing' status
  processingClaimId: int("processingClaimId"),               // FK → commission_claims.id (null once resolved)
  // Admin notes
  adminNotes: text("adminNotes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type RemittanceLine = typeof remittanceLines.$inferSelect;

// ─── Nightly Export Run Log ───────────────────────────────────────────────────
export const exportRuns = mysqlTable("export_runs", {
  id: int("id").primaryKey().autoincrement(),
  ranAt: timestamp("ranAt").defaultNow().notNull(),
  success: boolean("success").notNull(),
  rowCount: int("rowCount"),
  errorMessage: text("errorMessage"),
  triggeredBy: varchar("triggeredBy", { length: 50 }).default("cron"), // "cron" | "external" | "manual"
});
export type ExportRun = typeof exportRuns.$inferSelect;

// ─── Flight Requests ──────────────────────────────────────────────────────────
export const flightRequests = mysqlTable("flight_requests", {
  id: int("id").primaryKey().autoincrement(),
  bookingId: int("bookingId").notNull().references(() => bookings.id, { onDelete: "cascade" }),
  agentId: int("agentId").notNull().references(() => users.id),
  requestType: varchar("requestType", { length: 20 }).notNull(), // "ticketing" | "cancellation" | "both"
  supplier: varchar("supplier", { length: 50 }).notNull(), // "Aviate" | "Lime" | "VA Flight Store"
  pnr: varchar("pnr", { length: 50 }).notNull(),
  departureDate: timestamp("departureDate").notNull(),
  ticketingDeadline: timestamp("ticketingDeadline").notNull(),
  flightCost: decimal("flightCost", { precision: 10, scale: 2 }), // Cost of the flight (£) for ticketing request
  // Cancellation-specific fields (used when requestType = 'both')
  cancellationPnr: varchar("cancellationPnr", { length: 50 }),
  cancellationDepartureDate: timestamp("cancellationDepartureDate"),
  cancellationTicketingDeadline: timestamp("cancellationTicketingDeadline"),
  cancellationFlightCost: decimal("cancellationFlightCost", { precision: 10, scale: 2 }), // Cost of the flight (£) for cancellation request
  status: varchar("status", { length: 32 }).notNull().default("pending"), // "pending" | "ticketed" | "cancelled" | "query" | "price_increase_pending"
  cancellationStatus: varchar("cancellationStatus", { length: 20 }).default("pending"), // only used when requestType = 'both': "pending" | "cancelled"
  invoiceAddedToPts: boolean("invoiceAddedToPts").notNull().default(false),
  queryMessage: text("queryMessage"),
  // ── Price increase flow ──────────────────────────────────────────────────
  // Admin sets priceIncreaseAmount when the live price is higher than flightCost.
  // Status moves to 'price_increase_pending' until agent accepts or declines.
  priceIncreaseAmount: decimal("priceIncreaseAmount", { precision: 10, scale: 2 }),   // new total price quoted by supplier
  priceIncreaseNote: text("priceIncreaseNote"),                                         // optional note from admin (e.g. "Price increased by £100")
  priceIncreaseNotifiedAt: timestamp("priceIncreaseNotifiedAt"),                       // when admin sent the notification
  priceIncreaseAcceptedAt: timestamp("priceIncreaseAcceptedAt"),                       // when agent accepted
  priceIncreaseAcceptedBy: int("priceIncreaseAcceptedBy"),                             // FK → users.id (the agent)
  priceIncreaseDeclinedAt: timestamp("priceIncreaseDeclinedAt"),                       // when agent declined
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type FlightRequest = typeof flightRequests.$inferSelect;

// ─── Flight Request Action Audit ──────────────────────────────────────────────
// Append-only record of every action taken on a flight request, including who performed it.
export const flightRequestActions = mysqlTable("flight_request_actions", {
  id: int("id").autoincrement().primaryKey(),
  flightRequestId: int("flightRequestId").notNull(),
  bookingId: int("bookingId").notNull(),
  action: varchar("action", { length: 50 }).notNull(), // e.g. ticketed, cancelled, queried, price_increase_notified
  previousStatus: varchar("previousStatus", { length: 50 }),
  newStatus: varchar("newStatus", { length: 50 }),
  performedById: int("performedById"), // null only for a future system-triggered action
  details: text("details"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type FlightRequestAction = typeof flightRequestActions.$inferSelect;

// ─── PPS Payment Links ────────────────────────────────────────────────────────
export const paymentLinks = mysqlTable("payment_links", {
  id: varchar("id", { length: 36 }).primaryKey(), // UUID token
  bookingId: int("bookingId").notNull().references(() => bookings.id, { onDelete: "cascade" }),
  createdById: int("createdById").notNull().references(() => users.id),
  merchantId: varchar("merchantId", { length: 20 }).notNull(),
  transactionUnique: varchar("transactionUnique", { length: 50 }).notNull(),
  amountPence: int("amountPence").notNull(),
  orderRef: varchar("orderRef", { length: 255 }).notNull(), // PTS reference
  description: varchar("description", { length: 255 }),
  status: varchar("status", { length: 20 }).notNull().default("pending"), // "pending" | "paid" | "failed" | "cancelled"
  redirectUrl: varchar("redirectUrl", { length: 500 }),
  callbackUrl: varchar("callbackUrl", { length: 500 }),
  ppsTransactionId: varchar("ppsTransactionId", { length: 100 }),
  ppsResponseCode: varchar("ppsResponseCode", { length: 10 }),
  ppsResponseMessage: varchar("ppsResponseMessage", { length: 255 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  paidAt: timestamp("paidAt"),
  expiresAt: timestamp("expiresAt"),
});
export type PaymentLink = typeof paymentLinks.$inferSelect;

// ─── GoCardless Mandates ──────────────────────────────────────────────────────

export const gcMandates = mysqlTable("gc_mandates", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId"), // FK → users.id (nullable — placeholder row created before user account exists)
  mandateId: varchar("mandateId", { length: 100 }), // GoCardless mandate ID (MD...)
  billingRequestId: varchar("billingRequestId", { length: 100 }), // BRQ...
  billingRequestFlowId: varchar("billingRequestFlowId", { length: 100 }), // BRF...
  status: mysqlEnum("status", ["pending", "pending_submission", "submitted", "active", "cancelled", "failed", "expired", "consumed", "blocked", "pending_customer_approval", "suspended_by_payer"]).default("pending").notNull(),
  preferredPaymentDay: int("preferredPaymentDay"), // 1–28, agent's chosen day of month
  joiningFeePaidAt: timestamp("joiningFeePaidAt"), // When joining fee was paid
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type GcMandate = typeof gcMandates.$inferSelect;

// ─── GoCardless Mandate Replacements ─────────────────────────────────────────
// One immutable audit row for every attempt to replace an agent's Direct Debit
// mandate. The current record remains in gc_mandates for operational reads;
// this table retains the prior provider identity and who initiated the change.
export const gcMandateReplacements = mysqlTable("gc_mandate_replacements", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  previousMandateId: varchar("previousMandateId", { length: 100 }),
  replacementMandateId: varchar("replacementMandateId", { length: 100 }),
  billingRequestId: varchar("billingRequestId", { length: 100 }),
  billingRequestFlowId: varchar("billingRequestFlowId", { length: 100 }),
  initiationMethod: mysqlEnum("initiationMethod", ["hosted_flow", "manual_link"]).notNull(),
  status: mysqlEnum("status", ["pending", "submitted", "active", "cancelled", "failed", "expired", "linked"]).default("pending").notNull(),
  preferredPaymentDay: int("preferredPaymentDay"),
  initiatedById: int("initiatedById").notNull(),
  completedAt: timestamp("completedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type GcMandateReplacement = typeof gcMandateReplacements.$inferSelect;

// ─── GoCardless Subscriptions ─────────────────────────────────────────────────

export const gcSubscriptions = mysqlTable("gc_subscriptions", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId"), // FK → users.id (nullable — pre-portal agents may not have a matched user)
  mandateId: varchar("mandateId", { length: 100 }).notNull(), // GoCardless mandate ID
  subscriptionId: varchar("subscriptionId", { length: 100 }), // GoCardless subscription ID (SB...)
  status: mysqlEnum("status", ["active", "paused", "cancelled", "finished"]).default("active").notNull(),
  amount: int("amount").notNull(), // in pence
  currency: varchar("currency", { length: 3 }).default("GBP").notNull(),
  startDate: varchar("startDate", { length: 10 }).notNull(), // YYYY-MM-DD
  dayOfMonth: int("dayOfMonth"), // 1–28
  nextChargeDate: varchar("nextChargeDate", { length: 10 }), // YYYY-MM-DD
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type GcSubscription = typeof gcSubscriptions.$inferSelect;

// ─── GoCardless Payment Events ────────────────────────────────────────────────
export const gcPaymentEvents = mysqlTable("gc_payment_events", {
  id: int("id").autoincrement().primaryKey(),
  // GoCardless event IDs are immutable.  Persisting them makes webhook replay
  // idempotent without collapsing distinct collection attempts that happen to
  // refer to the same payment resource.
  gocardlessEventId: varchar("gocardlessEventId", { length: 100 }).unique(),
  userId: int("userId"), // FK → users.id (resolved from mandate lookup)
  mandateId: varchar("mandateId", { length: 100 }), // GoCardless mandate ID
  paymentId: varchar("paymentId", { length: 100 }), // GoCardless payment ID (PM...)
  eventType: varchar("eventType", { length: 60 }).notNull(), // e.g. payments_failed, mandates_cancelled
  status: varchar("status", { length: 40 }), // e.g. failed, charged_back, cancelled
  amount: int("amount"), // in pence (null for mandate events)
  currency: varchar("currency", { length: 3 }).default("GBP"),
  failureReason: varchar("failureReason", { length: 255 }), // GoCardless failure reason code
  failureDescription: varchar("failureDescription", { length: 512 }), // human-readable
  occurredAt: timestamp("occurredAt").notNull(),
  rawPayload: text("rawPayload"), // full JSON for debugging
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type GcPaymentEvent = typeof gcPaymentEvents.$inferSelect;

// ─── Join Flow: Contract Signatures ──────────────────────────────────────────
export const contractSignatures = mysqlTable("contract_signatures", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),                                // FK → users.id
  contractTemplateId: int("contractTemplateId"),                  // FK → contract_templates.id
  signedAt: timestamp("signedAt").defaultNow().notNull(),
  signatureDataUrl: mediumtext("signatureDataUrl"),               // base64 drawn signature image
  signerName: varchar("signerName", { length: 255 }).notNull(),   // typed full name
  signerAddress: text("signerAddress"),                           // typed address
  ipAddress: varchar("ipAddress", { length: 64 }),                // for audit trail
  membershipTier: varchar("membershipTier", { length: 50 }),      // tier at time of signing
  membershipType: varchar("membershipType", { length: 20 }),      // solo/duo/trio at time of signing
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type ContractSignature = typeof contractSignatures.$inferSelect;

// ─── Discount Codes ──────────────────────────────────────────────────────────
// Stores joining-fee discount codes. A code can override the fee for each
// membership type. NULL fee = use LEGACY_JOINING_FEES for that type.
export const discountCodes = mysqlTable("discount_codes", {
  id: int("id").autoincrement().primaryKey(),
  code: varchar("code", { length: 50 }).notNull().unique(),         // e.g. "HONOUR2024"
  description: varchar("description", { length: 255 }),             // internal note
  // Per-type fee overrides in pence. NULL = use LEGACY_JOINING_FEES for that type.
  soloFeePence: int("soloFeePence"),
  duoFeePence: int("duoFeePence"),
  trioFeePence: int("trioFeePence"),
  maxUses: int("maxUses"),             // NULL = unlimited
  usedCount: int("usedCount").default(0).notNull(),
  expiresAt: timestamp("expiresAt"),   // NULL = never expires
  isActive: boolean("isActive").default(true).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  createdByAdminId: int("createdByAdminId"),
});
export type DiscountCode = typeof discountCodes.$inferSelect;

// ─── Join Flow: Team Invites ──────────────────────────────────────────────────
export const teamInvites = mysqlTable("team_invites", {
  id: int("id").autoincrement().primaryKey(),
  teamId: int("teamId").notNull(),                                // FK → agent_teams.id
  leaderId: int("leaderId").notNull(),                            // FK → users.id (team leader)
  invitedEmail: varchar("invitedEmail", { length: 320 }).notNull(),
  token: varchar("token", { length: 128 }).notNull().unique(),    // unique invite token
  status: mysqlEnum("status", ["pending", "accepted", "expired"]).default("pending").notNull(),
  expiresAt: timestamp("expiresAt").notNull(),
  acceptedAt: timestamp("acceptedAt"),
  acceptedByUserId: int("acceptedByUserId"),                      // FK → users.id (team member)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type TeamInvite = typeof teamInvites.$inferSelect;

// ─── Join Flow: Join Sessions (tracks multi-step sign-up progress) ────────────
export const joinSessions = mysqlTable("join_sessions", {
  id: int("id").autoincrement().primaryKey(),
  sessionToken: varchar("sessionToken", { length: 128 }).notNull().unique(),
  email: varchar("email", { length: 320 }).notNull(),
  membershipTier: varchar("membershipTier", { length: 50 }),      // business_class / first_class
  membershipType: varchar("membershipType", { length: 20 }),      // solo / duo / trio
  step: varchar("step", { length: 30 }).default("plan").notNull(), // plan / contract / payment / complete
  contractSignedAt: timestamp("contractSignedAt"),
  signatureDataUrl: mediumtext("signatureDataUrl"),
  signerName: varchar("signerName", { length: 255 }),
  signerAddress: text("signerAddress"),
  billingRequestId: varchar("billingRequestId", { length: 100 }), // GC billing request ID
  billingRequestFlowUrl: text("billingRequestFlowUrl"),           // GC hosted page URL
  joiningFeePaidAt: timestamp("joiningFeePaidAt"),
  // Staff-confirmed external receipt; never represents a GoCardless payment or payout.
  // Identity/evidence-bound marker prevents the original signup request creating another DD.
  joiningFeeManualReceipt: json("joiningFeeManualReceipt"),
  mandateId: varchar("mandateId", { length: 100 }),
  userId: int("userId"),                                           // set once account is created
  ipAddress: varchar("ipAddress", { length: 64 }),
  // ─── Legal evidence fields ───────────────────────────────────────────────────
  signingUserAgent: text("signingUserAgent"),                        // Browser/device at time of signing
  consentConfirmed: boolean("consentConfirmed").default(false),      // Explicit "I agree" checkbox
  contractTextSnapshot: longtext("contractTextSnapshot"),            // Full contract HTML at moment of signing
  contractHash: varchar("contractHash", { length: 128 }),           // SHA-256 of (contractText+signature+timestamp)
  discountCode: varchar("discountCode", { length: 50 }),              // discount code applied (if any)
  discountedFeePence: int("discountedFeePence"),                      // resolved fee after discount (pence)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  expiresAt: timestamp("expiresAt").notNull(),                     // sessions expire after 24h
});
export type JoinSession = typeof joinSessions.$inferSelect;

// ─── Admin Onboarding Checklist ───────────────────────────────────────────────
// Tracks admin tasks for each new agent during onboarding

export const adminOnboardingChecklist = mysqlTable("admin_onboarding_checklist", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),                                  // FK → users.id (the agent)
  trainingHubLogin: boolean("trainingHubLogin").default(false).notNull(),
  // Replaces the former external Training Hub hand-off with a Portal Academy approval.
  academyAccessApproved: boolean("academyAccessApproved").default(false).notNull(),
  jltEmailSetup: boolean("jltEmailSetup").default(false).notNull(),
  idDocsReviewed: boolean("idDocsReviewed").default(false).notNull(),
  contractReviewed: boolean("contractReviewed").default(false).notNull(),
  welcomeEmailSent: boolean("welcomeEmailSent").default(false).notNull(),
  portalAccessApproved: boolean("portalAccessApproved").default(false).notNull(),
  ddSubscriptionCreated: boolean("ddSubscriptionCreated").default(false).notNull(),
  updatedById: int("updatedById"),                                  // FK → users.id (the admin)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type AdminOnboardingChecklist = typeof adminOnboardingChecklist.$inferSelect;

// ─── JLT Academy ────────────────────────────────────────────────────────────
// Learning content, agent access and progress deliberately live independently
// from Community posts and the legacy Training Hub. This keeps course history,
// quiz answer keys and CRM progression private and auditable.

export const academyCourses = mysqlTable("academy_courses", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 255 }).notNull(),
  summary: text("summary"),
  coverImageUrl: text("coverImageUrl"),
  status: mysqlEnum("status", ["draft", "published", "archived"]).default("draft").notNull(),
  // Exactly one course is normally marked as JLT Academy. Completing it moves
  // the agent to Agent Accelerator; ordinary future courses do not change stage.
  isCoreAcademy: boolean("isCoreAcademy").default(false).notNull(),
  // An individual eight-week Accelerator journey begins when an agent enters
  // the Accelerator stage. Its introduction is immediate and later modules
  // release on the learner's own Friday calendar.
  isAcceleratorJourney: boolean("isAcceleratorJourney").default(false).notNull(),
  // First Class modules release weekly from this learner's enrolledAt anchor.
  isFirstClassTraining: boolean("isFirstClassTraining").default(false).notNull(),
  estimatedMinutes: int("estimatedMinutes").default(0).notNull(),
  createdById: int("createdById").notNull(),
  updatedById: int("updatedById").notNull(),
  publishedAt: timestamp("publishedAt"),
  archivedAt: timestamp("archivedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("academy_courses_status_core_idx").on(table.status, table.isCoreAcademy),
  index("academy_courses_accelerator_journey_idx").on(table.status, table.isAcceleratorJourney),
]);
export type AcademyCourse = typeof academyCourses.$inferSelect;

export const academyModules = mysqlTable("academy_modules", {
  id: int("id").autoincrement().primaryKey(),
  courseId: int("courseId").notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  summary: text("summary"),
  // Week 0 is immediately available course orientation. Weeks 1–8 unlock at
  // 09:00 Europe/London on the learner's individual Friday release schedule.
  releaseWeek: int("releaseWeek").default(0).notNull(),
  sortOrder: int("sortOrder").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("academy_modules_course_sort_idx").on(table.courseId, table.sortOrder),
]);
export type AcademyModule = typeof academyModules.$inferSelect;

export const academyLessons = mysqlTable("academy_lessons", {
  id: int("id").autoincrement().primaryKey(),
  moduleId: int("moduleId").notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  summary: text("summary"),
  contentHtml: longtext("contentHtml"),
  videoUrl: varchar("videoUrl", { length: 1200 }),
  // Private source material for future Academy-aware search and chat. This is
  // deliberately never returned by the normal agent course endpoint.
  videoTranscript: longtext("videoTranscript"),
  attachmentUrl: text("attachmentUrl"),
  attachmentKey: varchar("attachmentKey", { length: 600 }),
  attachmentName: varchar("attachmentName", { length: 255 }),
  // Opt-in display of an ordinary PDF teaching attachment inside the lesson.
  embedPdf: boolean("embedPdf").default(false).notNull(),
  estimatedMinutes: int("estimatedMinutes").default(5).notNull(),
  isRequired: boolean("isRequired").default(true).notNull(),
  requiresAcknowledgement: boolean("requiresAcknowledgement").default(false).notNull(),
  requiresAssessment: boolean("requiresAssessment").default(false).notNull(),
  // Quiz assessments retain their existing question/answer workflow. Document
  // assessments instead give the learner a staff-provided template to complete
  // and return for a human marking decision.
  assessmentMode: mysqlEnum("assessmentMode", ["quiz", "document_upload"]).default("quiz").notNull(),
  assessmentTemplateKey: varchar("assessmentTemplateKey", { length: 600 }),
  assessmentTemplateName: varchar("assessmentTemplateName", { length: 255 }),
  assessmentTemplateMimeType: varchar("assessmentTemplateMimeType", { length: 120 }),
  assessmentTemplateSize: int("assessmentTemplateSize"),
  assessmentPassMark: int("assessmentPassMark").default(80).notNull(),
  sortOrder: int("sortOrder").default(0).notNull(),
  // Hidden from current learner curriculum without deleting historic evidence.
  archivedAt: timestamp("archivedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("academy_lessons_module_sort_idx").on(table.moduleId, table.sortOrder),
]);
export type AcademyLesson = typeof academyLessons.$inferSelect;

export const academyQuestions = mysqlTable("academy_questions", {
  id: int("id").autoincrement().primaryKey(),
  lessonId: int("lessonId").notNull(),
  prompt: text("prompt").notNull(),
  // Multiple-choice questions are marked immediately. Written responses are
  // placed in the staff marking queue and deliberately have no stored answer key.
  questionType: mysqlEnum("questionType", ["multiple_choice", "free_text"]).default("multiple_choice").notNull(),
  answerOptions: json("answerOptions").notNull(), // string[]; correct answer never leaves agent APIs
  correctAnswerIndex: int("correctAnswerIndex").notNull(),
  maxWords: int("maxWords").default(250).notNull(),
  allowPaste: boolean("allowPaste").default(false).notNull(),
  explanation: text("explanation"),
  sortOrder: int("sortOrder").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("academy_questions_lesson_sort_idx").on(table.lessonId, table.sortOrder),
]);
export type AcademyQuestion = typeof academyQuestions.$inferSelect;

export const academyAccess = mysqlTable("academy_access", {
  id: int("id").autoincrement().primaryKey(),
  agentId: int("agentId").notNull(),
  status: mysqlEnum("status", ["active", "revoked"]).default("active").notNull(),
  grantedById: int("grantedById").notNull(),
  grantedAt: timestamp("grantedAt").defaultNow().notNull(),
  revokedById: int("revokedById"),
  revokedAt: timestamp("revokedAt"),
  note: text("note"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  uniqueIndex("academy_access_agent_unique").on(table.agentId),
  index("academy_access_status_idx").on(table.status),
]);
export type AcademyAccess = typeof academyAccess.$inferSelect;

export const academyEnrollments = mysqlTable("academy_enrollments", {
  id: int("id").autoincrement().primaryKey(),
  agentId: int("agentId").notNull(),
  courseId: int("courseId").notNull(),
  status: mysqlEnum("status", ["assigned", "in_progress", "completed", "waived"]).default("assigned").notNull(),
  enrolledById: int("enrolledById").notNull(),
  enrolledAt: timestamp("enrolledAt").defaultNow().notNull(),
  // Set only on an individual Accelerator journey and retained for an auditable
  // release schedule even if staff later update course structure.
  journeyStartedAt: timestamp("journeyStartedAt"),
  dueDate: timestamp("dueDate"),
  startedAt: timestamp("startedAt"),
  completedAt: timestamp("completedAt"),
  lastReminderAt: timestamp("lastReminderAt"),
  completionOutcomeAppliedAt: timestamp("completionOutcomeAppliedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  uniqueIndex("academy_enrollments_agent_course_unique").on(table.agentId, table.courseId),
  index("academy_enrollments_agent_status_idx").on(table.agentId, table.status),
  index("academy_enrollments_course_status_due_idx").on(table.courseId, table.status, table.dueDate),
  index("academy_enrollments_journey_schedule_idx").on(table.courseId, table.status, table.journeyStartedAt),
]);
export type AcademyEnrollment = typeof academyEnrollments.$inferSelect;

export const academyLessonProgress = mysqlTable("academy_lesson_progress", {
  id: int("id").autoincrement().primaryKey(),
  enrollmentId: int("enrollmentId").notNull(),
  lessonId: int("lessonId").notNull(),
  startedAt: timestamp("startedAt"),
  lastViewedAt: timestamp("lastViewedAt"),
  // Active visible-portal seconds are recorded in bounded pulses. They are
  // operational insight only, never a learner progression requirement.
  lessonActiveSeconds: int("lessonActiveSeconds").default(0).notNull(),
  assessmentActiveSeconds: int("assessmentActiveSeconds").default(0).notNull(),
  lastActivityAt: timestamp("lastActivityAt"),
  acknowledgedAt: timestamp("acknowledgedAt"),
  completedAt: timestamp("completedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  uniqueIndex("academy_progress_enrollment_lesson_unique").on(table.enrollmentId, table.lessonId),
  index("academy_progress_lesson_idx").on(table.lessonId),
]);
export type AcademyLessonProgress = typeof academyLessonProgress.$inferSelect;

export const academyAssessmentAttempts = mysqlTable("academy_assessment_attempts", {
  id: int("id").autoincrement().primaryKey(),
  enrollmentId: int("enrollmentId").notNull(),
  lessonId: int("lessonId").notNull(),
  // Written assessments are not scored until staff review them. Existing
  // multiple-choice attempts remain fully auto-graded.
  status: mysqlEnum("status", ["auto_graded", "awaiting_marking", "feedback_pending", "feedback_acknowledged"]).default("auto_graded").notNull(),
  score: int("score"),
  passed: boolean("passed"),
  answers: json("answers").notNull(), // submission snapshot for staff audit
  graderFeedback: text("graderFeedback"),
  gradedById: int("gradedById"),
  gradedAt: timestamp("gradedAt"),
  feedbackAcknowledgedAt: timestamp("feedbackAcknowledgedAt"),
  // Document assessment attempts retain an immutable copy of both the template
  // version and the learner submission that staff actually marked. The object
  // keys refer to encrypted storage objects and are never returned to agents.
  assessmentTemplateKey: varchar("assessmentTemplateKey", { length: 600 }),
  assessmentTemplateName: varchar("assessmentTemplateName", { length: 255 }),
  assessmentTemplateMimeType: varchar("assessmentTemplateMimeType", { length: 120 }),
  submissionFileKey: varchar("submissionFileKey", { length: 600 }),
  submissionFileName: varchar("submissionFileName", { length: 255 }),
  submissionMimeType: varchar("submissionMimeType", { length: 120 }),
  submissionFileSize: int("submissionFileSize"),
  takenAt: timestamp("takenAt").defaultNow().notNull(),
}, (table) => [
  index("academy_attempts_enrollment_lesson_idx").on(table.enrollmentId, table.lessonId),
  index("academy_attempts_status_taken_idx").on(table.status, table.takenAt),
]);
export type AcademyAssessmentAttempt = typeof academyAssessmentAttempts.$inferSelect;

// One durable response record per question. This keeps submitted written work,
// marking, and question-level feedback visible in the Academy audit trail.
export const academyAssessmentResponses = mysqlTable("academy_assessment_responses", {
  id: int("id").autoincrement().primaryKey(),
  attemptId: int("attemptId").notNull(),
  questionId: int("questionId").notNull(),
  selectedIndex: int("selectedIndex"),
  responseText: longtext("responseText"),
  score: int("score"),
  feedback: text("feedback"),
  gradedById: int("gradedById"),
  gradedAt: timestamp("gradedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  uniqueIndex("academy_attempt_response_question_unique").on(table.attemptId, table.questionId),
  index("academy_attempt_responses_attempt_idx").on(table.attemptId),
]);
export type AcademyAssessmentResponse = typeof academyAssessmentResponses.$inferSelect;

// An admin reset begins a fresh, three-attempt support cycle for one question.
// Attempts before the reset remain in the immutable Academy audit history.
export const academyAssessmentQuestionResets = mysqlTable("academy_assessment_question_resets", {
  id: int("id").autoincrement().primaryKey(),
  enrollmentId: int("enrollmentId").notNull(),
  lessonId: int("lessonId").notNull(),
  questionId: int("questionId").notNull(),
  resetById: int("resetById").notNull(),
  reason: text("reason").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("academy_question_resets_enrollment_question_idx").on(table.enrollmentId, table.questionId, table.createdAt),
  index("academy_question_resets_lesson_created_idx").on(table.lessonId, table.createdAt),
]);
export type AcademyAssessmentQuestionReset = typeof academyAssessmentQuestionResets.$inferSelect;

export const academyAuditLog = mysqlTable("academy_audit_log", {
  id: int("id").autoincrement().primaryKey(),
  agentId: int("agentId"),
  courseId: int("courseId"),
  enrollmentId: int("enrollmentId"),
  actorId: int("actorId"),
  action: varchar("action", { length: 100 }).notNull(),
  summary: text("summary").notNull(),
  metadata: json("metadata"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("academy_audit_agent_created_idx").on(table.agentId, table.createdAt),
  index("academy_audit_course_created_idx").on(table.courseId, table.createdAt),
]);
export type AcademyAuditLog = typeof academyAuditLog.$inferSelect;

// ─── Academy Actions ─────────────────────────────────────────────────────────
// Practical actions are deliberately separate from course progress. They support
// scheduled Accelerator work, one-off coaching tasks and evidence without making
// an agent's lesson-completion record ambiguous.
export const academyActionPlans = mysqlTable("academy_action_plans", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 255 }).notNull(),
  instructions: text("instructions").notNull(),
  actionType: mysqlEnum("actionType", ["onboarding", "weekly", "ad_hoc"]).notNull(),
  audience: mysqlEnum("audience", ["agent_accelerator", "selected_agents", "all_agents"]).notNull(),
  // Entry actions are assigned once at the point the agent moves into Accelerator;
  // weekly plans are never backfilled to a new Accelerator agent.
  assignmentTrigger: mysqlEnum("assignmentTrigger", ["immediate", "on_accelerator_entry"]).default("immediate").notNull(),
  status: mysqlEnum("status", ["draft", "scheduled", "published", "archived"]).default("draft").notNull(),
  publishAt: timestamp("publishAt"),
  dueAt: timestamp("dueAt"),
  // When present, this Action follows an individual learner's release schedule
  // for the selected Accelerator journey course/week rather than global dates.
  courseId: int("courseId"),
  courseWeek: int("courseWeek"),
  requiresNote: boolean("requiresNote").default(true).notNull(),
  requiresUrl: boolean("requiresUrl").default(false).notNull(),
  requiresUpload: boolean("requiresUpload").default(false).notNull(),
  staffReviewRequired: boolean("staffReviewRequired").default(false).notNull(),
  // The plan author chooses whether completion earns Momentum, and whether that
  // happens after self-declaration or the review already required for this task.
  momentumAwardMode: mysqlEnum("momentumAwardMode", ["off", "self_declared_completion", "reviewed_completion"]).default("off").notNull(),
  momentumPoints: int("momentumPoints").default(0).notNull(),
  createdById: int("createdById").notNull(),
  updatedById: int("updatedById").notNull(),
  publishedById: int("publishedById"),
  publishedAt: timestamp("publishedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("academy_action_plans_status_publish_idx").on(table.status, table.publishAt),
  index("academy_action_plans_audience_trigger_idx").on(table.audience, table.assignmentTrigger),
  index("academy_action_plans_course_week_idx").on(table.courseId, table.courseWeek, table.status),
]);
export type AcademyActionPlan = typeof academyActionPlans.$inferSelect;

export const academyActionPlanTargets = mysqlTable("academy_action_plan_targets", {
  id: int("id").autoincrement().primaryKey(),
  planId: int("planId").notNull(),
  agentId: int("agentId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("academy_action_target_plan_agent_unique").on(table.planId, table.agentId),
  index("academy_action_target_agent_idx").on(table.agentId),
]);
export type AcademyActionPlanTarget = typeof academyActionPlanTargets.$inferSelect;

export const academyActionAssignments = mysqlTable("academy_action_assignments", {
  id: int("id").autoincrement().primaryKey(),
  planId: int("planId").notNull(),
  agentId: int("agentId").notNull(),
  // Journey actions are released on each agent's own calendar, so their
  // deadline belongs to the assignment rather than a global action plan.
  dueAt: timestamp("dueAt"),
  status: mysqlEnum("status", ["assigned", "submitted", "review", "completed", "needs_revision"]).default("assigned").notNull(),
  completionNote: text("completionNote"),
  evidenceUrl: text("evidenceUrl"),
  evidenceFileUrl: text("evidenceFileUrl"),
  evidenceFileKey: varchar("evidenceFileKey", { length: 600 }),
  evidenceFileName: varchar("evidenceFileName", { length: 255 }),
  submittedAt: timestamp("submittedAt"),
  reviewedAt: timestamp("reviewedAt"),
  reviewedById: int("reviewedById"),
  reviewerFeedback: text("reviewerFeedback"),
  completedAt: timestamp("completedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  uniqueIndex("academy_action_assignment_plan_agent_unique").on(table.planId, table.agentId),
  index("academy_action_assignments_agent_status_idx").on(table.agentId, table.status),
  index("academy_action_assignments_plan_status_idx").on(table.planId, table.status),
  index("academy_action_assignments_due_status_idx").on(table.dueAt, table.status),
  index("academy_action_assignments_review_submitted_idx").on(table.status, table.submittedAt, table.id),
]);
export type AcademyActionAssignment = typeof academyActionAssignments.$inferSelect;

// ─── Academy email alerts ────────────────────────────────────────────────────
// Staff can subscribe support or a bespoke address to a lifecycle event for a
// course. Delivery rows keep every alert auditable and retry-safe.
export const academyEmailAlerts = mysqlTable("academy_email_alerts", {
  id: int("id").autoincrement().primaryKey(),
  courseId: int("courseId").notNull(),
  moduleId: int("moduleId"),
  // Only the knowledge-check pass event requires a lesson target. All other
  // established milestones remain course- or module-scoped.
  lessonId: int("lessonId"),
  eventType: mysqlEnum("eventType", ["week_released", "module_started", "module_completed", "action_submitted_for_review", "action_overdue", "course_completed", "written_assessment_ready", "three_attempt_lock", "knowledge_check_passed"]).notNull(),
  recipientType: mysqlEnum("recipientType", ["support", "custom"]).default("support").notNull(),
  recipientEmail: varchar("recipientEmail", { length: 320 }),
  recipientName: varchar("recipientName", { length: 255 }),
  subjectTemplate: varchar("subjectTemplate", { length: 500 }).notNull(),
  bodyHtmlTemplate: longtext("bodyHtmlTemplate").notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  createdById: int("createdById").notNull(),
  updatedById: int("updatedById").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("academy_email_alerts_course_event_active_idx").on(table.courseId, table.eventType, table.isActive),
  index("academy_email_alerts_module_event_active_idx").on(table.moduleId, table.eventType, table.isActive),
  index("academy_email_alerts_lesson_event_active_idx").on(table.lessonId, table.eventType, table.isActive),
]);
export type AcademyEmailAlert = typeof academyEmailAlerts.$inferSelect;

export const academyEmailAlertDeliveries = mysqlTable("academy_email_alert_deliveries", {
  id: int("id").autoincrement().primaryKey(),
  alertId: int("alertId").notNull(),
  enrollmentId: int("enrollmentId").notNull(),
  moduleId: int("moduleId"),
  eventKey: varchar("eventKey", { length: 180 }).notNull(),
  recipientEmail: varchar("recipientEmail", { length: 320 }).notNull(),
  sentAt: timestamp("sentAt").defaultNow().notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("academy_email_alert_delivery_unique").on(table.alertId, table.enrollmentId, table.eventKey),
  index("academy_email_alert_deliveries_enrollment_idx").on(table.enrollmentId, table.sentAt),
]);
export type AcademyEmailAlertDelivery = typeof academyEmailAlertDeliveries.$inferSelect;

// ─── Agent Engagement Hub ────────────────────────────────────────────────────
// The engagement case is the operational workboard. Every logged interaction is
// also mirrored to CRM notes, giving staff a complete profile-level history.
export const agentEngagementCases = mysqlTable("agent_engagement_cases", {
  id: int("id").autoincrement().primaryKey(),
  agentId: int("agentId").notNull(),
  status: mysqlEnum("status", ["active", "waiting", "monitoring", "closed", "one_to_one_required"]).default("active").notNull(),
  riskReason: text("riskReason").notNull(),
  ownerId: int("ownerId"),
  openedById: int("openedById").notNull(),
  openedAt: timestamp("openedAt").defaultNow().notNull(),
  lastContactAt: timestamp("lastContactAt"),
  nextFollowUpAt: timestamp("nextFollowUpAt"),
  outcome: text("outcome"),
  closedAt: timestamp("closedAt"),
  closedById: int("closedById"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("agent_engagement_cases_status_followup_idx").on(table.status, table.nextFollowUpAt),
  index("agent_engagement_cases_agent_opened_idx").on(table.agentId, table.openedAt),
]);
export type AgentEngagementCase = typeof agentEngagementCases.$inferSelect;

export const agentEngagementInteractions = mysqlTable("agent_engagement_interactions", {
  id: int("id").autoincrement().primaryKey(),
  caseId: int("caseId").notNull(),
  agentId: int("agentId").notNull(),
  createdById: int("createdById").notNull(),
  channel: mysqlEnum("channel", ["call", "email", "whatsapp", "meeting", "other"]).notNull(),
  summary: text("summary").notNull(),
  outcome: text("outcome"),
  occurredAt: timestamp("occurredAt").defaultNow().notNull(),
  nextFollowUpAt: timestamp("nextFollowUpAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("agent_engagement_interactions_case_occurred_idx").on(table.caseId, table.occurredAt),
  index("agent_engagement_interactions_agent_occurred_idx").on(table.agentId, table.occurredAt),
]);
export type AgentEngagementInteraction = typeof agentEngagementInteractions.$inferSelect;

// ─── Agent CRM Notes ──────────────────────────────────────────────────────────
// Timestamped contact log / general notes on an agent's CRM profile
export const agentCrmNotes = mysqlTable("agent_crm_notes", {
  id: int("id").autoincrement().primaryKey(),
  agentUserId: int("agentUserId").notNull(),                        // FK → users.id (the agent being noted)
  authorId: int("authorId").notNull(),                              // FK → users.id (the admin who wrote the note)
  authorName: varchar("authorName", { length: 128 }),               // Denormalised for display
  content: text("content").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type AgentCrmNote = typeof agentCrmNotes.$inferSelect;

// ─── Booking Documents ────────────────────────────────────────────────────────
// Files uploaded to a booking (invoices, ATOL certificates, other docs)
export const bookingDocuments = mysqlTable("booking_documents", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull(),                            // FK → bookings.id
  uploadedById: int("uploadedById").notNull(),                      // FK → users.id
  uploadedByName: varchar("uploadedByName", { length: 128 }),       // Denormalised for display
  docType: mysqlEnum("docType", ["invoice", "atol", "other"]).notNull().default("other"),
  displayName: varchar("displayName", { length: 255 }).notNull(),   // Human-readable name (admin can rename)
  fileUrl: text("fileUrl").notNull(),                               // S3 public URL
  fileKey: varchar("fileKey", { length: 512 }).notNull(),           // S3 key for deletion
  mimeType: varchar("mimeType", { length: 128 }),
  fileSize: int("fileSize"),                                        // bytes
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type BookingDocument = typeof bookingDocuments.$inferSelect;
export type InsertBookingDocument = typeof bookingDocuments.$inferInsert;


// ─── Email Templates ──────────────────────────────────────────────────────────
// Reusable email templates for campaigns and drip workflows
export const emailTemplates = mysqlTable("email_templates", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  subject: varchar("subject", { length: 500 }).notNull(),
  bodyHtml: longtext("bodyHtml").notNull(),
  bodyText: text("bodyText"),
  audienceType: mysqlEnum("audienceType", ["prospect", "agent"]).notNull().default("prospect"),
  createdById: int("createdById"),
  createdByName: varchar("createdByName", { length: 128 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type EmailTemplate = typeof emailTemplates.$inferSelect;
export type InsertEmailTemplate = typeof emailTemplates.$inferInsert;

// ─── Email Drip Workflows ─────────────────────────────────────────────────────
export const emailDripWorkflows = mysqlTable("email_drip_workflows", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  audienceType: mysqlEnum("audienceType", ["prospect", "agent"]).notNull().default("prospect"),
  triggerStage: varchar("triggerStage", { length: 100 }),
  isActive: boolean("isActive").notNull().default(true),
  createdById: int("createdById"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type EmailDripWorkflow = typeof emailDripWorkflows.$inferSelect;
export type InsertEmailDripWorkflow = typeof emailDripWorkflows.$inferInsert;

// ─── Email Drip Steps ─────────────────────────────────────────────────────────
export const emailDripSteps = mysqlTable("email_drip_steps", {
  id: int("id").autoincrement().primaryKey(),
  workflowId: int("workflowId").notNull(),
  stepOrder: int("stepOrder").notNull().default(0),
  delayDays: int("delayDays").notNull().default(0),
  subject: varchar("subject", { length: 500 }).notNull(),
  bodyHtml: longtext("bodyHtml").notNull(),
  bodyText: text("bodyText"),
  templateId: int("templateId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type EmailDripStep = typeof emailDripSteps.$inferSelect;
export type InsertEmailDripStep = typeof emailDripSteps.$inferInsert;

// ─── Email Drip Enrollments ───────────────────────────────────────────────────
export const emailDripEnrollments = mysqlTable("email_drip_enrollments", {
  id: int("id").autoincrement().primaryKey(),
  workflowId: int("workflowId").notNull(),
  recipientEmail: varchar("recipientEmail", { length: 320 }).notNull(),
  recipientName: varchar("recipientName", { length: 255 }),
  recipientType: mysqlEnum("recipientType", ["prospect", "agent"]).notNull(),
  recipientId: int("recipientId"),
  currentStep: int("currentStep").notNull().default(0),
  status: mysqlEnum("status", ["active", "completed", "unsubscribed", "failed"]).notNull().default("active"),
  enrolledAt: timestamp("enrolledAt").defaultNow().notNull(),
  nextSendAt: timestamp("nextSendAt"),
  completedAt: timestamp("completedAt"),
});
export type EmailDripEnrollment = typeof emailDripEnrollments.$inferSelect;
export type InsertEmailDripEnrollment = typeof emailDripEnrollments.$inferInsert;

// ── Email Unsubscribes ────────────────────────────────────────────────────────
export const emailUnsubscribes = mysqlTable("email_unsubscribes", {
  id: int("id").primaryKey().autoincrement(),
  email: varchar("email", { length: 255 }).notNull(),
  token: varchar("token", { length: 64 }).notNull().unique(),
  prospectId: int("prospectId"),
  // A token is created when an email is prepared. Only an explicit click on the
  // unsubscribe route sets this timestamp and suppresses future marketing email.
  unsubscribedAt: timestamp("unsubscribedAt"),
});
export type EmailUnsubscribe = typeof emailUnsubscribes.$inferSelect;
export type InsertEmailUnsubscribe = typeof emailUnsubscribes.$inferInsert;

// ── Email Branding Settings ───────────────────────────────────────────────────
export const emailBrandingSettings = mysqlTable("email_branding_settings", {
  id: int("id").primaryKey().autoincrement(),
  logoUrl: text("logoUrl"),                                          // S3 URL for logo image
  headerBgColor: varchar("headerBgColor", { length: 20 }).notNull().default("#70FFE8"),
  headerTextColor: varchar("headerTextColor", { length: 20 }).notNull().default("#414141"),
  bodyBgColor: varchar("bodyBgColor", { length: 20 }).notNull().default("#f5f5f5"),
  cardBgColor: varchar("cardBgColor", { length: 20 }).notNull().default("#ffffff"),
  accentColor: varchar("accentColor", { length: 20 }).notNull().default("#02E6D2"),
  companyName: varchar("companyName", { length: 255 }).notNull().default("JLT Group"),
  tagline: varchar("tagline", { length: 255 }),
  footerText: text("footerText"),
  websiteUrl: varchar("websiteUrl", { length: 500 }),
  facebookUrl: varchar("facebookUrl", { length: 500 }),
  instagramUrl: varchar("instagramUrl", { length: 500 }),
  twitterUrl: varchar("twitterUrl", { length: 500 }),
  linkedinUrl: varchar("linkedinUrl", { length: 500 }),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  updatedBy: int("updatedBy"),                                       // FK → users.id
});
export type EmailBrandingSettings = typeof emailBrandingSettings.$inferSelect;
export type InsertEmailBrandingSettings = typeof emailBrandingSettings.$inferInsert;

// ─── Reimbursement Audit Log ──────────────────────────────────────────────────
export const reimbursementAuditLogs = mysqlTable("reimbursement_audit_logs", {
  id: int("id").autoincrement().primaryKey(),
  reimbursementItemId: int("reimbursementItemId").notNull(), // FK → reimbursement_items.id
  bookingId: int("bookingId").notNull(),                     // FK → bookings.id
  action: varchar("action", { length: 100 }).notNull(),      // e.g. "status_changed", "created", "deleted"
  oldStatus: varchar("oldStatus", { length: 50 }),           // previous status
  newStatus: varchar("newStatus", { length: 50 }),           // new status
  actedById: int("actedById").notNull(),                     // FK → users.id
  actedAt: timestamp("actedAt").defaultNow().notNull(),
  note: text("note"),                                        // optional free-text note
});
export type ReimbursementAuditLog = typeof reimbursementAuditLogs.$inferSelect;

// ─── Agent Email Log ──────────────────────────────────────────────────────────
export const agentEmails = mysqlTable("agent_emails", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId"),                                          // null if sent before account created
  toEmail: varchar("toEmail", { length: 320 }).notNull(),
  toName: varchar("toName", { length: 255 }),
  subject: varchar("subject", { length: 500 }).notNull(),
  triggerKey: varchar("triggerKey", { length: 100 }),             // e.g. gc_receipt, gc_payment_failed, payment_received
  bodyHtml: mediumtext("bodyHtml"),
  status: varchar("status", { length: 30 }).default("sent"),      // sent | failed
  sentAt: timestamp("sentAt").defaultNow().notNull(),
});
export type AgentEmail = typeof agentEmails.$inferSelect;

// ─── GoCardless Consecutive Payment Failures ─────────────────────────────────
export const gcPaymentFailures = mysqlTable("gc_payment_failures", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  consecutiveFailures: int("consecutiveFailures").default(0).notNull(),
  // The highest strike notice actually delivered for the current failure run.
  // This lets the hourly reconciliation repair a missed webhook email without
  // resending notices that have already reached the agent.
  notifiedFailureCount: int("notifiedFailureCount").default(0).notNull(),
  lastFailureNoticeAt: timestamp("lastFailureNoticeAt"),
  // Set whenever staff clear a suspension after taking manual payment, or a
  // collection succeeds. The reconciliation job ignores prior payment history.
  failureRunResetAt: timestamp("failureRunResetAt"),
  lastFailedAt: timestamp("lastFailedAt"),
  lastFailedPaymentId: varchar("lastFailedPaymentId", { length: 64 }),
  autoSuspendedAt: timestamp("autoSuspendedAt"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type GcPaymentFailure = typeof gcPaymentFailures.$inferSelect;

// ─── Recruitment Pipeline ────────────────────────────────────────────────────

export const recruitmentPipelineStageEnum = mysqlEnum("recruitmentPipelineStageEnum", [
  "new_enquiry",
  "application_received",
  "ar_approved",
  "ar_declined",
  "discovery_call_booked",
  "rebook_required",
  "did_not_turn_up",
  "discovery_call_complete",
  "onboarding_approved",
  "onboarding_declined",
  "waitlisted",
  "archived",
]);

export const recruitmentProspects = mysqlTable("recruitment_prospects", {
  id: int("id").primaryKey().autoincrement(),
  firstName: varchar("firstName", { length: 100 }).notNull(),
  lastName: varchar("lastName", { length: 100 }).notNull(),
  email: varchar("email", { length: 255 }).notNull(),
  phone: varchar("phone", { length: 50 }),
  pipelineStage: varchar("pipelineStage", { length: 50 }).notNull().default("new_enquiry"),
  applicationData: json("applicationData"),
  applicationSubmittedAt: timestamp("applicationSubmittedAt"),
  calComEventId: varchar("calComEventId", { length: 255 }),
  discoveryCallAt: timestamp("discoveryCallAt"),
  reviewedById: int("reviewedById"),
  reviewedAt: timestamp("reviewedAt"),
  declineReason: text("declineReason"),
  adminNotes: text("adminNotes"),
  source: varchar("source", { length: 100 }).default("website"),
  referredById: int("referredById"),                                     // FK → users.id (null = no referrer)
  tierInterest: varchar("tierInterest", { length: 50 }),
  howHeard: varchar("howHeard", { length: 255 }),
  prospectusEmailSentAt: timestamp("prospectusEmailSentAt"),
  archivedAt: timestamp("archivedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type RecruitmentProspect = typeof recruitmentProspects.$inferSelect;
export type InsertRecruitmentProspect = typeof recruitmentProspects.$inferInsert;

export const recruitmentEmailsSent = mysqlTable("recruitment_emails_sent", {
  id: int("id").primaryKey().autoincrement(),
  prospectId: int("prospectId").notNull(),
  stage: varchar("stage", { length: 100 }).notNull(),
  emailKey: varchar("emailKey", { length: 100 }).notNull(),
  subject: varchar("subject", { length: 500 }),
  sentAt: timestamp("sentAt").defaultNow().notNull(),
});
export type RecruitmentEmailSent = typeof recruitmentEmailsSent.$inferSelect;

export const recruitmentStageHistory = mysqlTable("recruitment_stage_history", {
  id: int("id").primaryKey().autoincrement(),
  prospectId: int("prospectId").notNull(),
  fromStage: varchar("fromStage", { length: 100 }),
  toStage: varchar("toStage", { length: 100 }).notNull(),
  changedById: int("changedById"),
  changedByName: varchar("changedByName", { length: 200 }),
  note: text("note"),
  changedAt: timestamp("changedAt").defaultNow().notNull(),
});
export type RecruitmentStageHistory = typeof recruitmentStageHistory.$inferSelect;

// Explicit staff-confirmed cross-email identity; never rewrites checkout evidence,
// user emails, provider references or the original enquiry's attribution/history.
export const recruitmentSignupLinks = mysqlTable("recruitment_signup_links", {
  id: int("id").primaryKey().autoincrement(),
  prospectId: int("prospectId").notNull(),
  joinSessionId: int("joinSessionId").notNull(),
  userId: int("userId").notNull(),
  supersededProspectId: int("supersededProspectId"),
  linkedById: int("linkedById").notNull(),
  linkedAt: timestamp("linkedAt").defaultNow().notNull(),
  conversionAt: timestamp("conversionAt").notNull(),
  reason: text("reason").notNull(),
}, (table) => [
  uniqueIndex("recruitment_signup_links_prospect_uq").on(table.prospectId),
  uniqueIndex("recruitment_signup_links_session_uq").on(table.joinSessionId),
  uniqueIndex("recruitment_signup_links_user_uq").on(table.userId),
  uniqueIndex("recruitment_signup_links_superseded_uq").on(table.supersededProspectId),
  foreignKey({ name: "recruitment_signup_links_prospect_fk", columns: [table.prospectId], foreignColumns: [recruitmentProspects.id] }),
  foreignKey({ name: "recruitment_signup_links_session_fk", columns: [table.joinSessionId], foreignColumns: [joinSessions.id] }),
  foreignKey({ name: "recruitment_signup_links_user_fk", columns: [table.userId], foreignColumns: [users.id] }),
  foreignKey({ name: "recruitment_signup_links_superseded_fk", columns: [table.supersededProspectId], foreignColumns: [recruitmentProspects.id] }),
  foreignKey({ name: "recruitment_signup_links_actor_fk", columns: [table.linkedById], foreignColumns: [users.id] }),
]);

// ─── External API Keys ────────────────────────────────────────────────────────

export const apiKeys = mysqlTable("api_keys", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 100 }).notNull(), // Friendly name e.g. "Tom's CRM"
  keyHash: varchar("keyHash", { length: 255 }).notNull(), // SHA-256 hash of the raw key
  keyPrefix: varchar("keyPrefix", { length: 10 }).notNull(), // First 8 chars of raw key for display
  agencyName: varchar("agencyName", { length: 100 }), // Optional agency name
  createdById: int("createdById").notNull(), // FK → users.id
  lastUsedAt: timestamp("lastUsedAt"),
  isActive: boolean("isActive").default(true).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type ApiKey = typeof apiKeys.$inferSelect;
export type InsertApiKey = typeof apiKeys.$inferInsert;

// ─── OAuth 2.0 Identity Provider ─────────────────────────────────────────────

export const oauthClients = mysqlTable("oauth_clients", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 100 }).notNull(), // Friendly name e.g. "Tom's CRM"
  clientId: varchar("clientId", { length: 64 }).notNull().unique(), // Public client identifier
  clientSecretHash: varchar("clientSecretHash", { length: 255 }).notNull(), // SHA-256 hash of secret
  clientSecretPrefix: varchar("clientSecretPrefix", { length: 10 }).notNull(), // First 8 chars for display
  redirectUri: varchar("redirectUri", { length: 500 }).notNull(), // Allowed callback URL
  logoUrl: varchar("logoUrl", { length: 500 }), // Optional logo shown on consent screen
  isActive: boolean("isActive").default(true).notNull(),
  createdById: int("createdById").notNull(), // FK → users.id
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type OAuthClient = typeof oauthClients.$inferSelect;
export type InsertOAuthClient = typeof oauthClients.$inferInsert;

export const oauthCodes = mysqlTable("oauth_codes", {
  id: int("id").autoincrement().primaryKey(),
  code: varchar("code", { length: 128 }).notNull().unique(), // The auth code sent to client
  clientId: varchar("clientId", { length: 64 }).notNull(), // FK → oauth_clients.clientId
  userId: int("userId").notNull(), // FK → users.id (the agent who authorised)
  redirectUri: varchar("redirectUri", { length: 500 }).notNull(),
  expiresAt: timestamp("expiresAt").notNull(), // Short-lived: 10 minutes
  usedAt: timestamp("usedAt"), // Null until exchanged; prevents replay
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type OAuthCode = typeof oauthCodes.$inferSelect;
export type InsertOAuthCode = typeof oauthCodes.$inferInsert;

// ─── Magic Link / SSO Tokens ──────────────────────────────────────────────────
export const ssoTokens = mysqlTable("sso_tokens", {
  id: int("id").autoincrement().primaryKey(),
  token: varchar("token", { length: 128 }).notNull().unique(), // Cryptographically random token
  userId: int("userId").notNull(), // FK → users.id
  expiresAt: timestamp("expiresAt").notNull(), // Short-lived: 90 seconds
  usedAt: timestamp("usedAt"), // Null until consumed; prevents replay
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type SsoToken = typeof ssoTokens.$inferSelect;
export type InsertSsoToken = typeof ssoTokens.$inferInsert;

// ─── Terms & Contract Signing ─────────────────────────────────────────────────

export const termsVersions = mysqlTable("terms_versions", {
  id: int("id").autoincrement().primaryKey(),
  versionLabel: varchar("versionLabel", { length: 50 }).notNull(), // e.g. "May 2026"
  description: text("description"), // Admin notes about what changed
  isActive: boolean("isActive").default(false).notNull(), // Only one active at a time
  sentAt: timestamp("sentAt"), // When admin pushed this version out to agents
  sentById: int("sentById"), // FK → users.id (admin who sent it)
  deadline: timestamp("deadline"), // Optional signing deadline shown to agents
  documentUrl: text("documentUrl"), // S3 URL of the uploaded PDF agreement
  documentKey: text("documentKey"), // S3 key for deletion
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type TermsVersion = typeof termsVersions.$inferSelect;
export type InsertTermsVersion = typeof termsVersions.$inferInsert;

export const termsSignings = mysqlTable("terms_signings", {
  id: int("id").autoincrement().primaryKey(),
  termsVersionId: int("termsVersionId").notNull(), // FK → terms_versions.id
  userId: int("userId").notNull(), // FK → users.id (the agent who signed)
  signedName: varchar("signedName", { length: 200 }).notNull(), // Typed full name
  signatureImage: text("signatureImage"), // Base64 data URL of drawn signature
  ipAddress: varchar("ipAddress", { length: 45 }), // IPv4 or IPv6
  userAgent: varchar("userAgent", { length: 500 }), // Browser info
  signedAt: timestamp("signedAt").defaultNow().notNull(),
});
export type TermsSigning = typeof termsSignings.$inferSelect;
export type InsertTermsSigning = typeof termsSignings.$inferInsert;

// ─── Recruitment Email Workflows ──────────────────────────────────────────────
// One workflow per pipeline stage. Each workflow contains ordered email steps.
// When a prospect enters a stage, they are enrolled in that stage's workflow.
// When they move to a new stage, they are unenrolled from all other workflows.

export const recruitmentWorkflows = mysqlTable("recruitment_workflows", {
  id: int("id").autoincrement().primaryKey(),
  stage: varchar("stage", { length: 100 }).notNull().unique(), // e.g. "new_enquiry"
  name: varchar("name", { length: 255 }).notNull(),            // human-readable label
  isActive: boolean("isActive").default(true).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type RecruitmentWorkflow = typeof recruitmentWorkflows.$inferSelect;
export type InsertRecruitmentWorkflow = typeof recruitmentWorkflows.$inferInsert;

export const recruitmentWorkflowEmails = mysqlTable("recruitment_workflow_emails", {
  id: int("id").autoincrement().primaryKey(),
  workflowId: int("workflowId").notNull(),   // FK → recruitment_workflows.id
  stepOrder: int("stepOrder").notNull(),      // 1-based ordering within workflow
  delayHours: int("delayHours").notNull().default(0), // hours after enrollment before sending
  subject: varchar("subject", { length: 500 }).notNull(),
  bodyHtml: longtext("bodyHtml").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type RecruitmentWorkflowEmail = typeof recruitmentWorkflowEmails.$inferSelect;
export type InsertRecruitmentWorkflowEmail = typeof recruitmentWorkflowEmails.$inferInsert;

export const recruitmentWorkflowEnrollments = mysqlTable("recruitment_workflow_enrollments", {
  id: int("id").autoincrement().primaryKey(),
  prospectId: int("prospectId").notNull(),   // FK → recruitment_prospects.id
  workflowId: int("workflowId").notNull(),   // FK → recruitment_workflows.id
  currentStep: int("currentStep").notNull().default(1), // next step to send
  nextSendAt: timestamp("nextSendAt"),        // when to send the next email (null = done)
  enrolledAt: timestamp("enrolledAt").defaultNow().notNull(),
  cancelledAt: timestamp("cancelledAt"),      // set when prospect moves to a different stage
});
export type RecruitmentWorkflowEnrollment = typeof recruitmentWorkflowEnrollments.$inferSelect;
export type InsertRecruitmentWorkflowEnrollment = typeof recruitmentWorkflowEnrollments.$inferInsert;

// ─── Supplier Directory ───────────────────────────────────────────────────────
// credentialStage: which stage unlocks this supplier's credentials
//   1 = always visible (no credentials shown at stage 1)
//   2 = credentials visible at stage 2+
//   3 = credentials visible at stage 3 only
export const suppliers = mysqlTable("suppliers", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  description: longtext("description"),                          // full HTML description
  shortDescription: text("shortDescription"),
  publicWebsite: varchar("publicWebsite", { length: 1000 }),
  tradeWebsite: varchar("tradeWebsite", { length: 1000 }),       // agent booking portal URL
  additionalWebsite: varchar("additionalWebsite", { length: 1000 }),
  agencyId: text("agencyId"),                                    // agency/ABTA ID (can be long)
  loginUsername: varchar("loginUsername", { length: 500 }),      // trade portal username
  loginPassword: varchar("loginPassword", { length: 500 }),      // trade portal password
  commission: varchar("commission", { length: 500 }),
  facebookUrl: varchar("facebookUrl", { length: 1000 }),
  instagramUrl: varchar("instagramUrl", { length: 1000 }),
  mediaAssetsUrl: varchar("mediaAssetsUrl", { length: 1000 }),    // media kit / brand assets page
  accountManager: varchar("accountManager", { length: 255 }),
  phone: varchar("phone", { length: 500 }),
  email: varchar("email", { length: 320 }),
  // Urgent supplier support details — shown prominently to agents when present.
  outOfHoursContactName: varchar("outOfHoursContactName", { length: 255 }),
  outOfHoursPhone: varchar("outOfHoursPhone", { length: 500 }),
  outOfHoursEmail: varchar("outOfHoursEmail", { length: 320 }),
  outOfHoursNotes: text("outOfHoursNotes"),
  generalNotes: longtext("generalNotes"),                        // free-text notes
  video1: text("video1"),                                        // Loom embed HTML
  video2: text("video2"),
  video3: text("video3"),
  video4: text("video4"),                                        // Loom URL 4
  video5: text("video5"),                                        // Loom URL 5
  categories: text("categories"),                                // semicolon-separated
  locations: text("locations"),                                  // semicolon-separated countries
  travelTypes: text("travelTypes"),                              // optional semicolon-separated editorial tags; existing rows NULL
  imageUrl: text("imageUrl"),                                    // S3 URL for logo/image
  adminUsername: varchar("adminUsername", { length: 500 }),      // admin-only credential
  adminPassword: varchar("adminPassword", { length: 500 }),
  adminNotes: text("adminNotes"),
  credentialStage: int("credentialStage").notNull().default(2),  // 2 = stage 2+, 3 = stage 3 only
  isActive: int("isActive").notNull().default(1),               // soft delete (1=active, 0=inactive)
  sortOrder: int("sortOrder").notNull().default(0),
  // AI enrichment fields
  usp: text("usp"),                                              // Key selling points (AI-generated or manual)
  priceTier: varchar("priceTier", { length: 50 }),               // budget / mid-range / luxury / ultra-luxury
  notSuitableFor: text("notSuitableFor"),                        // e.g. "last-minute bookings, solo travellers"
  preferredContact: varchar("preferredContact", { length: 100 }), // email / phone / portal
  aiSummary: text("aiSummary"),                                  // AI-generated one-paragraph summary for search
  idealClient: text("idealClient"),                              // AI: who this supplier is best for (e.g. couples, families)
  bookingTips: text("bookingTips"),                              // AI: practical tips for agents when booking this supplier
  aiEnrichedAt: timestamp("aiEnrichedAt"),                       // when AI enrichment was last run
  requiresLoginRequest: boolean("requiresLoginRequest").default(false).notNull(), // agent must request a personal login
  loginRequestNotes: text("loginRequestNotes"),                   // admin notes shown when requesting (e.g. "use JLT email")
  isPreferredPartner: boolean("isPreferredPartner").default(false).notNull(), // promoted supplier shown prominently to agents
  preferredPartnerNote: text("preferredPartnerNote"),             // short note explaining why (e.g. "Higher commission — 15%")
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type Supplier = typeof suppliers.$inferSelect;
export type InsertSupplier = typeof suppliers.$inferInsert;

// Supplier login requests — tracks which agents have requested a personal login for a supplier
export const supplierLoginRequests = mysqlTable("supplier_login_requests", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),           // FK → users.id
  supplierId: int("supplierId").notNull(),   // FK → suppliers.id
  status: varchar("status", { length: 50 }).notNull().default("pending"), // pending | fulfilled
  requestedAt: timestamp("requestedAt").defaultNow().notNull(),
  fulfilledAt: timestamp("fulfilledAt"),
});
export type SupplierLoginRequest = typeof supplierLoginRequests.$inferSelect;

// Per-agent supplier stage unlock (1, 2, or 3)
export const agentSupplierStages = mysqlTable("agent_supplier_stages", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),                               // FK → users.id
  stage: int("stage").notNull().default(1),                     // 1, 2, or 3
  unlockedAt: timestamp("unlockedAt").defaultNow().notNull(),
  unlockedById: int("unlockedById"),                            // FK → users.id (admin who unlocked)
});
export type AgentSupplierStage = typeof agentSupplierStages.$inferSelect;
export type InsertAgentSupplierStage = typeof agentSupplierStages.$inferInsert;

// Supplier attachments (PDFs, brochures, rate cards, etc.)
export const supplierAttachments = mysqlTable("supplier_attachments", {
  id: int("id").autoincrement().primaryKey(),
  supplierId: int("supplierId").notNull(),                        // FK → suppliers.id
  fileName: varchar("fileName", { length: 255 }).notNull(),
  fileUrl: text("fileUrl").notNull(),                            // S3 public URL
  fileKey: varchar("fileKey", { length: 500 }).notNull(),        // S3 key for deletion
  fileSize: int("fileSize"),                                     // bytes
  uploadedAt: timestamp("uploadedAt").defaultNow().notNull(),
  uploadedById: int("uploadedById"),                             // FK → users.id
});
export type SupplierAttachment = typeof supplierAttachments.$inferSelect;
export type InsertSupplierAttachment = typeof supplierAttachments.$inferInsert;

// ─── Community Hub ────────────────────────────────────────────────────────────

export const communityPosts = mysqlTable("community_posts", {
  id: int("id").autoincrement().primaryKey(),
  authorId: int("authorId").notNull(),                                    // FK → users.id
  authorName: varchar("authorName", { length: 255 }).notNull(),
  category: mysqlEnum("category", [
    "business_update",
    "supplier_news_deals",
    "news_announcements",
    "agent_win",
    "jlt_stay_story",
    "events",
    "training_webinars",
    "mindset",
    "first_class_lounge",
  ]).notNull(),
  supplierSubCategory: varchar("supplierSubCategory", { length: 100 }),   // cruise|disney|tour_operators|flights|hotels|other (supplier_news_deals only)
  supplierPostType: mysqlEnum("supplierPostType", ["news", "deal"]),       // news or deal (supplier_news_deals only)
  title: varchar("title", { length: 500 }).notNull(),
  bodyHtml: longtext("bodyHtml").notNull(),                                // Rich text HTML (admin) or plain text (agent)
  loomUrl: varchar("loomUrl", { length: 500 }),                           // Loom embed URL (admin only)
  imageUrls: json("imageUrls"),                                            // string[] of S3 URLs
  attachmentUrls: json("attachmentUrls"),                                  // { name, url, key }[] of S3 attachments
  isPinned: boolean("isPinned").default(false).notNull(),
  isHidden: boolean("isHidden").default(false).notNull(),                  // soft-hide by admin
  isDraft: boolean("isDraft").default(false).notNull(),
  requiresConfirmation: boolean("requiresConfirmation").default(false).notNull(), // true for business_update
  expiresAt: timestamp("expiresAt"),                                       // optional auto-hide date
  viewCount: int("viewCount").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type CommunityPost = typeof communityPosts.$inferSelect;
export type InsertCommunityPost = typeof communityPosts.$inferInsert;

// ─── Community: Reactions ─────────────────────────────────────────────────────
export const communityReactions = mysqlTable("community_reactions", {
  id: int("id").autoincrement().primaryKey(),
  postId: int("postId").notNull(),                                         // FK → community_posts.id
  userId: int("userId").notNull(),                                         // FK → users.id
  emoji: mysqlEnum("emoji", ["thumbs_up", "heart", "celebrate", "fire", "plane"]).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type CommunityReaction = typeof communityReactions.$inferSelect;

// ─── Community: Comments ──────────────────────────────────────────────────────
export const communityComments = mysqlTable("community_comments", {
  id: int("id").autoincrement().primaryKey(),
  postId: int("postId").notNull(),                                         // FK → community_posts.id
  authorId: int("authorId").notNull(),                                     // FK → users.id
  authorName: varchar("authorName", { length: 255 }).notNull(),
  content: text("content").notNull(),
  isDeleted: boolean("isDeleted").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type CommunityComment = typeof communityComments.$inferSelect;

// ─── Community: Read Confirmations (Business Updates) ────────────────────────
export const communityConfirmations = mysqlTable("community_confirmations", {
  id: int("id").autoincrement().primaryKey(),
  postId: int("postId").notNull(),                                         // FK → community_posts.id
  userId: int("userId").notNull(),                                         // FK → users.id
  confirmedAt: timestamp("confirmedAt").defaultNow().notNull(),
});
export type CommunityConfirmation = typeof communityConfirmations.$inferSelect;

// ─── Community: Post Views (for "unread" tracking) ────────────────────────────
export const communityPostViews = mysqlTable("community_post_views", {
  id: int("id").autoincrement().primaryKey(),
  postId: int("postId").notNull(),                                         // FK → community_posts.id
  userId: int("userId").notNull(),                                         // FK → users.id
  viewedAt: timestamp("viewedAt").defaultNow().notNull(),
});
export type CommunityPostView = typeof communityPostViews.$inferSelect;

// ─── Community: Confirmation Reminder Log ────────────────────────────────────
// Tracks when automated 14-day reminder emails were sent to prevent re-spamming
export const communityConfirmationReminders = mysqlTable("community_confirmation_reminders", {
  id: int("id").autoincrement().primaryKey(),
  postId: int("postId").notNull(),                                         // FK → community_posts.id
  userId: int("userId").notNull(),                                         // FK → users.id
  sentAt: timestamp("sentAt").defaultNow().notNull(),
});
export type CommunityConfirmationReminder = typeof communityConfirmationReminders.$inferSelect;

// ─── JLT Momentum ────────────────────────────────────────────────────────────
// Rules are configured by staff once and then applied automatically to verified
// Portal activity. The append-only ledger makes each award/reversal auditable.
export const momentumRules = mysqlTable("momentum_rules", {
  id: int("id").autoincrement().primaryKey(),
  ruleKey: varchar("ruleKey", { length: 80 }).notNull().unique(),
  label: varchar("label", { length: 255 }).notNull(),
  description: text("description").notNull(),
  area: varchar("area", { length: 80 }).notNull(),
  enabled: boolean("enabled").default(false).notNull(),
  points: int("points").default(0).notNull(),
  // Zero means there is no rolling Monday–Sunday cap for this rule.
  weeklyCap: int("weeklyCap").default(0).notNull(),
  // Used by free-text Community comments. Other rule types keep this at zero.
  minimumTextLength: int("minimumTextLength").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type MomentumRule = typeof momentumRules.$inferSelect;

export const momentumLedger = mysqlTable("momentum_ledger", {
  id: int("id").autoincrement().primaryKey(),
  agentId: int("agentId").notNull(),
  ruleKey: varchar("ruleKey", { length: 80 }).notNull(),
  sourceType: varchar("sourceType", { length: 80 }).notNull(),
  sourceId: int("sourceId").notNull(),
  sourceLabel: varchar("sourceLabel", { length: 500 }).notNull(),
  points: int("points").notNull(),
  status: mysqlEnum("status", ["awarded", "reversed"]).default("awarded").notNull(),
  awardedAt: timestamp("awardedAt").defaultNow().notNull(),
  reversedAt: timestamp("reversedAt"),
  reversedById: int("reversedById"),
  reversalReason: text("reversalReason"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("momentum_ledger_agent_rule_source_unique").on(table.agentId, table.ruleKey, table.sourceType, table.sourceId),
  index("momentum_ledger_agent_status_awarded_idx").on(table.agentId, table.status, table.awardedAt),
  index("momentum_ledger_source_idx").on(table.sourceType, table.sourceId),
]);
export type MomentumLedgerEntry = typeof momentumLedger.$inferSelect;

// ─── Knowledge Base & Webinar Library ───────────────────────────────────────
// File bytes live in managed object storage; these records retain only safe
// storage references, searchable metadata and an auditable publishing history.
export const knowledgeBaseArticles = mysqlTable("knowledge_base_articles", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 255 }).notNull(),
  summary: text("summary"),
  contentHtml: longtext("contentHtml"),
  category: varchar("category", { length: 120 }).notNull().default("General"),
  tags: json("tags"), // string[] — searchable staff-curated labels
  status: mysqlEnum("status", ["draft", "published", "archived"]).notNull().default("draft"),
  isFeatured: boolean("isFeatured").notNull().default(false),
  publishedAt: timestamp("publishedAt"),
  publishedById: int("publishedById"),
  createdById: int("createdById").notNull(),
  updatedById: int("updatedById"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("knowledge_base_articles_status_published_idx").on(table.status, table.publishedAt),
  index("knowledge_base_articles_category_idx").on(table.category),
]);
export type KnowledgeBaseArticle = typeof knowledgeBaseArticles.$inferSelect;

export const webinarLibraryItems = mysqlTable("webinar_library_items", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 255 }).notNull(),
  summary: text("summary"),
  descriptionHtml: longtext("descriptionHtml"),
  category: varchar("category", { length: 120 }).notNull().default("Business development"),
  tags: json("tags"), // string[] — searchable staff-curated labels
  videoUrl: varchar("videoUrl", { length: 1200 }),
  // Staff-only source for the future JLT assistant. It is never sent in agent
  // list/detail payloads without a later explicit product decision.
  privateTranscript: longtext("privateTranscript"),
  // A transcript is eligible for the assistant only after a staff member has
  // deliberately reviewed and approved this exact saved version. Saving changed
  // transcript text automatically withdraws that approval.
  assistantTranscriptApprovedAt: timestamp("assistantTranscriptApprovedAt"),
  assistantTranscriptApprovedById: int("assistantTranscriptApprovedById"),
  durationMinutes: int("durationMinutes"),
  recordedAt: timestamp("recordedAt"),
  linkedEventId: int("linkedEventId"),
  status: mysqlEnum("status", ["draft", "published", "archived"]).notNull().default("draft"),
  isFeatured: boolean("isFeatured").notNull().default(false),
  publishedAt: timestamp("publishedAt"),
  publishedById: int("publishedById"),
  createdById: int("createdById").notNull(),
  updatedById: int("updatedById"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("webinar_library_items_status_published_idx").on(table.status, table.publishedAt),
  index("webinar_library_items_category_idx").on(table.category),
  index("webinar_library_items_event_idx").on(table.linkedEventId),
]);
export type WebinarLibraryItem = typeof webinarLibraryItems.$inferSelect;

export const libraryResources = mysqlTable("library_resources", {
  id: int("id").autoincrement().primaryKey(),
  contentType: mysqlEnum("contentType", ["article", "webinar"]).notNull(),
  contentId: int("contentId").notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  fileUrl: text("fileUrl").notNull(),
  fileKey: varchar("fileKey", { length: 600 }).notNull(),
  mimeType: varchar("mimeType", { length: 180 }),
  uploadedById: int("uploadedById").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("library_resources_content_idx").on(table.contentType, table.contentId),
]);
export type LibraryResource = typeof libraryResources.$inferSelect;

/** One durable completion record per agent and piece of library content. */
export const libraryContentActivity = mysqlTable("library_content_activity", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  contentType: mysqlEnum("contentType", ["article", "webinar"]).notNull(),
  contentId: int("contentId").notNull(),
  firstViewedAt: timestamp("firstViewedAt").defaultNow().notNull(),
  lastViewedAt: timestamp("lastViewedAt").defaultNow().onUpdateNow().notNull(),
  completedAt: timestamp("completedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  uniqueIndex("library_activity_user_content_unique").on(table.userId, table.contentType, table.contentId),
  index("library_activity_content_completed_idx").on(table.contentType, table.contentId, table.completedAt),
  index("library_activity_user_completed_idx").on(table.userId, table.completedAt),
]);
export type LibraryContentActivity = typeof libraryContentActivity.$inferSelect;

/** Append-only staff trail for published content and resource governance. */
export const libraryAuditLog = mysqlTable("library_audit_log", {
  id: int("id").autoincrement().primaryKey(),
  entityType: mysqlEnum("entityType", ["article", "webinar", "resource"]).notNull(),
  entityId: int("entityId").notNull(),
  action: varchar("action", { length: 100 }).notNull(),
  summary: text("summary").notNull(),
  metadata: json("metadata"),
  actorId: int("actorId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("library_audit_entity_idx").on(table.entityType, table.entityId, table.createdAt),
]);
export type LibraryAuditLogEntry = typeof libraryAuditLog.$inferSelect;

// ─── Agent Support Assistant ────────────────────────────────────────────────
// This stores the minimum auditable question/answer history for quality review.
// It never stores raw retrieved content, booking/customer data, Academy attempts
// or source documents. Source references identify the approved public record used.
export const agentSupportConversations = mysqlTable("agent_support_conversations", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  pilotScope: mysqlEnum("pilotScope", ["admin_only", "agent"]).default("admin_only").notNull(),
  startedAt: timestamp("startedAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  expiresAt: timestamp("expiresAt").notNull(),
}, (table) => [
  index("agent_support_conversations_user_updated_idx").on(table.userId, table.updatedAt),
  index("agent_support_conversations_expiry_idx").on(table.expiresAt),
]);
export type AgentSupportConversation = typeof agentSupportConversations.$inferSelect;

export const agentSupportMessages = mysqlTable("agent_support_messages", {
  id: int("id").autoincrement().primaryKey(),
  conversationId: int("conversationId").notNull(),
  role: mysqlEnum("role", ["user", "assistant"]).notNull(),
  content: longtext("content").notNull(),
  responseStatus: mysqlEnum("responseStatus", ["answered", "insufficient_sources", "failed"]).notNull().default("answered"),
  sourceRefs: json("sourceRefs"), // [{ key, kind, title, href, updatedAt, timestampLabel }]
  model: varchar("model", { length: 100 }),
  promptTokens: int("promptTokens"),
  completionTokens: int("completionTokens"),
  contextSourceCount: int("contextSourceCount").notNull().default(0),
  unresolvedReason: varchar("unresolvedReason", { length: 255 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("agent_support_messages_conversation_created_idx").on(table.conversationId, table.createdAt),
  index("agent_support_messages_status_created_idx").on(table.responseStatus, table.createdAt),
]);
export type AgentSupportMessage = typeof agentSupportMessages.$inferSelect;

export const agentSupportFeedback = mysqlTable("agent_support_feedback", {
  id: int("id").autoincrement().primaryKey(),
  messageId: int("messageId").notNull(),
  userId: int("userId").notNull(),
  rating: mysqlEnum("rating", ["helpful", "not_helpful"]).notNull(),
  note: text("note"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  uniqueIndex("agent_support_feedback_message_user_unique").on(table.messageId, table.userId),
  index("agent_support_feedback_rating_created_idx").on(table.rating, table.createdAt),
]);
export type AgentSupportFeedback = typeof agentSupportFeedback.$inferSelect;

// ─── Community: Weekly Digests ────────────────────────────────────────────────
export const communityDigests = mysqlTable("community_digests", {
  id: int("id").autoincrement().primaryKey(),
  weekStarting: timestamp("weekStarting").notNull(),                       // Start of the covered period; retained for historical weekly records
  digestType: mysqlEnum("digestType", ["weekly", "monthly"]).default("weekly").notNull(),
  periodEnd: timestamp("periodEnd"),                                       // Exclusive end of the covered period
  status: mysqlEnum("status", ["draft", "sent"]).default("draft").notNull(),
  introText: text("introText"),                                            // Optional custom intro from admin
  includedPostIds: json("includedPostIds"),                                 // int[] — curated list of post IDs
  includeBookingHighlights: boolean("includeBookingHighlights").default(true).notNull(),
  bookingHighlightsOverride: json("bookingHighlightsOverride"),            // manual overrides to auto-generated highlights
  statsSnapshot: json("statsSnapshot"),                                    // { bookingsCount, commissionTotal, reimbursementsCount }
  sentAt: timestamp("sentAt"),
  sentById: int("sentById"),                                               // FK → users.id
  recipientCount: int("recipientCount"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type CommunityDigest = typeof communityDigests.$inferSelect;

// ─── Roadmap ──────────────────────────────────────────────────────────────────

export const roadmapItems = mysqlTable("roadmap_items", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  category: mysqlEnum("category", ["Bookings", "Payments", "CRM", "Reports", "Commissions", "Community", "Mobile", "Admin", "Other"]).default("Other").notNull(),
  status: mysqlEnum("status", ["under_consideration", "planned", "in_progress", "released"]).default("planned").notNull(),
  timeframe: varchar("timeframe", { length: 100 }),                          // e.g. "Q3 2026", "Coming Soon", "July 2026"
  progressPct: int("progressPct").default(0).notNull(),                      // 0–100 for In Progress items
  internalNotes: text("internalNotes"),                                      // Admin-only internal notes (not shown to agents)
  effort: mysqlEnum("effort", ["small", "medium", "large", "xl"]),           // Effort estimate
  priorityScore: int("priorityScore").default(0).notNull(),                  // Internal priority (higher = more important)
  fromSuggestionId: int("fromSuggestionId"),                                 // FK → roadmap_suggestions.id if converted
  isVisible: boolean("isVisible").default(true).notNull(),                   // Whether agents can see this item
  sortOrder: int("sortOrder").default(0).notNull(),                          // Manual sort order within status column
  releasedAt: timestamp("releasedAt"),                                       // When it was released (for Recently Released)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type RoadmapItem = typeof roadmapItems.$inferSelect;
export type InsertRoadmapItem = typeof roadmapItems.$inferInsert;

export const roadmapItemNotes = mysqlTable("roadmap_item_notes", {
  id: int("id").autoincrement().primaryKey(),
  itemId: int("itemId").notNull(),                                           // FK → roadmap_items.id
  authorId: int("authorId").notNull(),                                       // FK → users.id
  note: text("note").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type RoadmapItemNote = typeof roadmapItemNotes.$inferSelect;

// ─── Roadmap Suggestions ──────────────────────────────────────────────────────

export const roadmapSuggestions = mysqlTable("roadmap_suggestions", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),                                           // FK → users.id (submitter — kept private from agents)
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  status: mysqlEnum("status", ["open", "under_review", "planned", "declined"]).default("open").notNull(),
  convertedToItemId: int("convertedToItemId"),                               // FK → roadmap_items.id if converted
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type RoadmapSuggestion = typeof roadmapSuggestions.$inferSelect;
export type InsertRoadmapSuggestion = typeof roadmapSuggestions.$inferInsert;

export const roadmapVotes = mysqlTable("roadmap_votes", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),                                           // FK → users.id
  suggestionId: int("suggestionId").notNull(),                               // FK → roadmap_suggestions.id
  value: int("value").notNull(),                                             // +1 or -1
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type RoadmapVote = typeof roadmapVotes.$inferSelect;

// ─── Roadmap Suggestion Replies (admin → public) ─────────────────────────────

export const roadmapSuggestionReplies = mysqlTable("roadmap_suggestion_replies", {
  id: int("id").autoincrement().primaryKey(),
  suggestionId: int("suggestionId").notNull(),                                // FK → roadmap_suggestions.id
  authorId: int("authorId").notNull(),                                        // FK → users.id (admin who replied)
  body: text("body").notNull(),                                               // Reply content (visible to all agents)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type RoadmapSuggestionReply = typeof roadmapSuggestionReplies.$inferSelect;
export type InsertRoadmapSuggestionReply = typeof roadmapSuggestionReplies.$inferInsert;

// ─── Friends & Family Vouchers ────────────────────────────────────────────────
// One row per agent per "year" allocation. Each row tracks how many vouchers
// were granted and when the allocation renews/expires.
export const fnfVoucherAllocations = mysqlTable("fnf_voucher_allocations", {
  id: int("id").autoincrement().primaryKey(),
  agentId: int("agentId").notNull(),            // FK → users.id
  totalGranted: int("totalGranted").default(2).notNull(), // vouchers in this allocation period
  renewsAt: timestamp("renewsAt").notNull(),    // date this allocation expires / renews
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  createdById: int("createdById"),              // FK → users.id (admin who created/topped-up)
  note: varchar("note", { length: 255 }),       // optional admin note (e.g. "bonus voucher")
});
export type FnfVoucherAllocation = typeof fnfVoucherAllocations.$inferSelect;
export type InsertFnfVoucherAllocation = typeof fnfVoucherAllocations.$inferInsert;

// One row per voucher use — links an allocation to a booking.
export const fnfVoucherUses = mysqlTable("fnf_voucher_uses", {
  id: int("id").autoincrement().primaryKey(),
  allocationId: int("allocationId").notNull(), // FK → fnf_voucher_allocations.id
  agentId: int("agentId").notNull(),           // FK → users.id (denormalised for easy queries)
  bookingId: int("bookingId").notNull(),        // FK → bookings.id
  appliedAt: timestamp("appliedAt").defaultNow().notNull(),
  appliedById: int("appliedById").notNull(),   // FK → users.id (who toggled it on)
  removedAt: timestamp("removedAt"),           // set when admin removes the voucher
  removedById: int("removedById"),             // FK → users.id (admin who removed it)
});
export type FnfVoucherUse = typeof fnfVoucherUses.$inferSelect;
export type InsertFnfVoucherUse = typeof fnfVoucherUses.$inferInsert;

// ─── Competitions / Incentive Leaderboard ─────────────────────────────────────

export const competitions = mysqlTable("competitions", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  prizeDescription: varchar("prizeDescription", { length: 255 }).notNull(),
  startDate: timestamp("startDate").notNull(),
  endDate: timestamp("endDate").notNull(),
  status: mysqlEnum("status", ["draft", "active", "closed"]).default("draft").notNull(),
  createdById: int("createdById").notNull(),   // FK → users.id
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Competition = typeof competitions.$inferSelect;
export type InsertCompetition = typeof competitions.$inferInsert;

export const competitionEntries = mysqlTable("competition_entries", {
  id: int("id").autoincrement().primaryKey(),
  competitionId: int("competitionId").notNull(),  // FK → competitions.id
  agentId: int("agentId").notNull(),              // FK → users.id
  bookingReference: varchar("bookingReference", { length: 100 }).notNull(),
  bookingDate: timestamp("bookingDate").notNull(),
  submittedAt: timestamp("submittedAt").defaultNow().notNull(),
  verifiedStatus: mysqlEnum("verifiedStatus", ["pending", "approved", "rejected"]).default("pending").notNull(),
  verifiedById: int("verifiedById"),              // FK → users.id (admin who verified)
  verifiedAt: timestamp("verifiedAt"),
  adminNotes: varchar("adminNotes", { length: 500 }),
});

export type CompetitionEntry = typeof competitionEntries.$inferSelect;
export type InsertCompetitionEntry = typeof competitionEntries.$inferInsert;

// ─── Digest Runs ─────────────────────────────────────────────────────────────
// Tracks each successful weekly digest send so the next run knows where to start.
export const digestRuns = mysqlTable("digest_runs", {
  id: int("id").autoincrement().primaryKey(),
  digestType: varchar("digestType", { length: 64 }).notNull().default("weekly"), // e.g. 'weekly'
  periodFrom: timestamp("periodFrom").notNull(),   // start of the period reported on
  periodTo: timestamp("periodTo").notNull(),       // end of the period reported on (= sentAt)
  sentAt: timestamp("sentAt").defaultNow().notNull(),
});
export type DigestRun = typeof digestRuns.$inferSelect;

// ─── User Deletion Audit Log ─────────────────────────────────────────────────
// Records every user account deletion for audit purposes.
export const userDeletions = mysqlTable("user_deletions", {
  id: int("id").autoincrement().primaryKey(),
  deletedUserId: int("deletedUserId").notNull(),
  deletedUserEmail: varchar("deletedUserEmail", { length: 320 }).notNull(),
  deletedUserName: varchar("deletedUserName", { length: 255 }),
  deletedUserRole: varchar("deletedUserRole", { length: 50 }),
  deletedByUserId: int("deletedByUserId"),
  deletedByEmail: varchar("deletedByEmail", { length: 320 }),
  deletedByName: varchar("deletedByName", { length: 255 }),
  deletedFrom: varchar("deletedFrom", { length: 100 }),
  deletedAt: timestamp("deletedAt").defaultNow().notNull(),
  notes: text("notes"),
});
export type UserDeletion = typeof userDeletions.$inferSelect;

// ─── Durable membership payment processing ──────────────────────────────────
// Separate received events, current obligations and retriable notification intent.
// Automation is deliberately paused until production schema and history review.
export const membershipPaymentControl = mysqlTable("membership_payment_control", {
  id: int("id").primaryKey(),
  enabled: boolean("enabled").default(false).notNull(),
  activatedAt: timestamp("activatedAt", { fsp: 3 }),
  feeAmountPence: int("feeAmountPence").default(2500).notNull(),
  feePolicyApproved: boolean("feePolicyApproved").default(false).notNull(),
  feeCollectionMode: varchar("feeCollectionMode", { length: 30 }).default("staff_approval").notNull(),
  lastEventSyncAt: timestamp("lastEventSyncAt"),
  lastSuccessAt: timestamp("lastSuccessAt"),
  syncLockToken: varchar("syncLockToken", { length: 64 }),
  syncLockedUntil: timestamp("syncLockedUntil"),
  scheduleCronTaskUid: varchar("schedule_cron_task_uid", { length: 65 }),
  lastError: text("lastError"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => [index("membership_control_cron_uid_idx").on(t.scheduleCronTaskUid)]);
export const membershipPaymentAccounts = mysqlTable("membership_payment_accounts", {
  userId: int("userId").primaryKey(),
  failedAttempts: int("failedAttempts").default(0).notNull(),
  outstandingPence: int("outstandingPence"),
  outstandingCount: int("outstandingCount").default(0).notNull(),
  runKey: varchar("runKey", { length: 100 }),
  lastFailedAt: timestamp("lastFailedAt"),
  lastSyncedAt: timestamp("lastSyncedAt"),
  lastError: text("lastError"),
  historyReviewRequired: boolean("historyReviewRequired").default(false).notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export const membershipPaymentInbox = mysqlTable("membership_payment_inbox", {
  id: int("id").autoincrement().primaryKey(),
  eventId: varchar("eventId", { length: 100 }).notNull().unique(),
  userId: int("userId"),
  paymentId: varchar("paymentId", { length: 100 }),
  mandateId: varchar("mandateId", { length: 100 }),
  subscriptionId: varchar("subscriptionId", { length: 100 }),
  action: varchar("action", { length: 60 }).notNull(),
  occurredAt: timestamp("occurredAt", { fsp: 3 }).notNull(),
  amountPence: int("amountPence"),
  currency: varchar("currency", { length: 3 }),
  willAttemptRetry: boolean("willAttemptRetry"),
  reason: text("reason"),
  status: varchar("status", { length: 30 }).default("pending").notNull(),
  source: varchar("source", { length: 30 }).notNull(),
  rawPayload: mediumtext("rawPayload").notNull(),
  lastError: text("lastError"),
  processingAttempts: int("processingAttempts").default(0).notNull(),
  nextProcessingAt: timestamp("nextProcessingAt"),
  processedAt: timestamp("processedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => [index("membership_inbox_pending_idx").on(t.status, t.occurredAt), index("membership_inbox_user_idx").on(t.userId, t.occurredAt)]);
export const membershipPaymentObligations = mysqlTable("membership_payment_obligations", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  paymentId: varchar("paymentId", { length: 100 }).notNull().unique(),
  amountPence: int("amountPence"),
  currency: varchar("currency", { length: 3 }),
  status: varchar("status", { length: 30 }).notNull(),
  lastEventAt: timestamp("lastEventAt").notNull(),
  lastFailureAt: timestamp("lastFailureAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => [index("membership_obligation_user_status_idx").on(t.userId, t.status)]);
export const membershipPaymentFees = mysqlTable("membership_payment_fees", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  runKey: varchar("runKey", { length: 100 }).notNull().unique(),
  triggerEventId: varchar("triggerEventId", { length: 100 }).notNull(),
  amountPence: int("amountPence").notNull(),
  currency: varchar("currency", { length: 3 }).default("GBP").notNull(),
  status: varchar("status", { length: 30 }).default("review").notNull(),
  paymentId: varchar("paymentId", { length: 100 }),
  approvedById: int("approvedById"),
  settledById: int("settledById"),
  notes: text("notes"),
  lastError: text("lastError"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => [index("membership_fee_user_status_idx").on(t.userId, t.status)]);
export const membershipPaymentOutbox = mysqlTable("membership_payment_outbox", {
  id: int("id").autoincrement().primaryKey(),
  dedupeKey: varchar("dedupeKey", { length: 180 }).notNull().unique(),
  userId: int("userId").notNull(),
  eventId: varchar("eventId", { length: 100 }),
  kind: varchar("kind", { length: 30 }).notNull(),
  status: varchar("status", { length: 30 }).default("pending").notNull(),
  payload: mediumtext("payload").notNull(),
  attempts: int("attempts").default(0).notNull(),
  nextAttemptAt: timestamp("nextAttemptAt"),
  lockedUntil: timestamp("lockedUntil"),
  lockToken: varchar("lockToken", { length: 64 }),
  firstAttemptAt: timestamp("firstAttemptAt"),
  lastError: text("lastError"),
  providerMessageId: varchar("providerMessageId", { length: 100 }),
  recipientEmail: varchar("recipientEmail", { length: 320 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => [index("membership_outbox_work_idx").on(t.status, t.nextAttemptAt), index("membership_outbox_user_idx").on(t.userId, t.createdAt)]);
export const membershipPaymentSettlements = mysqlTable("membership_payment_settlements", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  paymentId: varchar("paymentId", { length: 100 }).notNull(),
  settledAt: timestamp("settledAt", { fsp: 3 }).notNull(),
  recordedById: int("recordedById").notNull(),
  reference: varchar("reference", { length: 255 }).notNull(),
  resolutionKind: varchar("resolutionKind", { length: 20 }).default("received").notNull(),
  decisionAt: timestamp("decisionAt", { fsp: 3 }),
  notes: text("notes").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => [index("membership_settlement_user_idx").on(t.userId, t.settledAt)]);

// Permanent historical identity: never delete or repoint this mapping in routine CRM edits.
export const agentRecordMerges = mysqlTable("agent_record_merges", {
  id: int("id").autoincrement().primaryKey(),
  sourceUserId: int("sourceUserId").notNull().unique(),
  primaryUserId: int("primaryUserId").notNull(),
  sourceName: text("sourceName"),
  sourceEmail: varchar("sourceEmail", { length: 320 }),
  sourceJltId: varchar("sourceJltId", { length: 20 }),
  actorId: int("actorId").notNull(),
  actorName: text("actorName"),
  reason: text("reason").notNull(),
  previewDigest: varchar("previewDigest", { length: 64 }).notNull(),
  manifestJson: longtext("manifestJson").notNull(),
  mergedAt: timestamp("mergedAt", { fsp: 3 }).defaultNow().notNull(),
}, (t) => [index("agent_merge_primary_idx").on(t.primaryUserId, t.mergedAt)]);

// Delegated staff rights are additive: users.role remains agent for personal ownership checks.
export const staffRoleAssignments = mysqlTable("staff_role_assignments", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  staffRole: mysqlEnum("staffRole", ["instructor", "agent_engagement"]).notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  grantedById: int("grantedById").notNull(),
  grantedAt: timestamp("grantedAt", { fsp: 3 }).defaultNow().notNull(),
  revokedById: int("revokedById"),
  revokedAt: timestamp("revokedAt", { fsp: 3 }),
}, (t) => [uniqueIndex("staff_user_role_uq").on(t.userId, t.staffRole)]);

export const staffInstructorCourses = mysqlTable("staff_instructor_courses", {
  id: int("id").autoincrement().primaryKey(),
  assignmentId: int("assignmentId").notNull(),
  courseId: int("courseId").notNull(),
}, (t) => [uniqueIndex("staff_assignment_course_uq").on(t.assignmentId, t.courseId), index("staff_course_idx").on(t.courseId)]);

export const staffAccessAudit = mysqlTable("staff_access_audit", {
  id: int("id").autoincrement().primaryKey(),
  actorId: int("actorId").notNull(),
  targetUserId: int("targetUserId").notNull(),
  action: varchar("action", { length: 100 }).notNull(),
  metadata: json("metadata").notNull(),
  createdAt: timestamp("createdAt", { fsp: 3 }).defaultNow().notNull(),
}, (t) => [index("staff_audit_actor_idx").on(t.actorId, t.createdAt), index("staff_audit_target_idx").on(t.targetUserId, t.createdAt)]);

export const staffAcademyUploads = mysqlTable("staff_academy_uploads", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  courseId: int("courseId").notNull(),
  objectKey: varchar("objectKey", { length: 600 }).notNull(),
  kind: mysqlEnum("kind", ["attachment", "document_template", "image"]).notNull(),
  createdAt: timestamp("createdAt", { fsp: 3 }).defaultNow().notNull(),
}, (t) => [uniqueIndex("staff_upload_key_uq").on(t.objectKey), index("staff_upload_course_idx").on(t.courseId, t.userId)]);

// Business employees remain separate users. A retained membership row also marks
// a revoked staff-only login, preventing fallback to the independent-agent APIs.
export const businessStaffMemberships = mysqlTable("business_staff_memberships", {
  id: int("id").autoincrement().primaryKey(),
  ownerUserId: int("ownerUserId").notNull(),
  staffUserId: int("staffUserId").notNull(),
  status: mysqlEnum("status", ["active", "revoked"]).default("active").notNull(),
  permissions: json("permissions").notNull(),
  orbitRequested: boolean("orbitRequested").default(false).notNull(),
  revision: int("revision").default(1).notNull(),
  createdById: int("createdById").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  revokedAt: timestamp("revokedAt"),
}, table => [uniqueIndex("business_staff_member_user_uq").on(table.staffUserId), index("business_staff_owner_idx").on(table.ownerUserId),
  foreignKey({ name: "business_staff_owner_fk", columns: [table.ownerUserId], foreignColumns: [users.id] }),
  foreignKey({ name: "business_staff_user_fk", columns: [table.staffUserId], foreignColumns: [users.id] }),
  foreignKey({ name: "business_staff_creator_fk", columns: [table.createdById], foreignColumns: [users.id] })
]);
export const businessStaffAudit = mysqlTable("business_staff_audit", {
  id: int("id").autoincrement().primaryKey(),
  membershipId: int("membershipId").notNull(),
  actorUserId: int("actorUserId").notNull(),
  action: varchar("action", { length: 40 }).notNull(),
  reason: varchar("reason", { length: 1000 }).notNull(),
  beforeState: json("beforeState"),
  afterState: json("afterState").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => [index("business_staff_audit_member_idx").on(table.membershipId),
  foreignKey({ name: "business_staff_audit_member_fk", columns: [table.membershipId], foreignColumns: [businessStaffMemberships.id] }),
  foreignKey({ name: "business_staff_audit_actor_fk", columns: [table.actorUserId], foreignColumns: [users.id] })
]);
export const businessStaffBookingNotes = mysqlTable("business_staff_booking_notes", {
  id: int("id").autoincrement().primaryKey(),
  bookingId: int("bookingId").notNull(),
  ownerUserId: int("ownerUserId").notNull(),
  authorUserId: int("authorUserId").notNull(),
  membershipId: int("membershipId"),
  text: text("text").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => [index("business_staff_notes_booking_idx").on(table.bookingId, table.ownerUserId),
  foreignKey({ name: "business_staff_note_booking_fk", columns: [table.bookingId], foreignColumns: [bookings.id] }),
  foreignKey({ name: "business_staff_note_owner_fk", columns: [table.ownerUserId], foreignColumns: [users.id] }),
  foreignKey({ name: "business_staff_note_author_fk", columns: [table.authorUserId], foreignColumns: [users.id] }),
  foreignKey({ name: "business_staff_note_member_fk", columns: [table.membershipId], foreignColumns: [businessStaffMemberships.id] })
]);

// ─── Internal Staff Handbook (never part of agent-facing library/AI) ────────
export const staffHandbookArticles = mysqlTable("staff_handbook_articles", {
  id: int("id").autoincrement().primaryKey(),
  createToken: varchar("createToken", { length: 64 }).notNull(),
  version: int("version").notNull().default(1),
  draftRevisionId: int("draftRevisionId"),
  publishedRevisionId: int("publishedRevisionId"),
  reviewedRevisionId: int("reviewedRevisionId"),
  reviewedById: int("reviewedById"),
  submittedAt: timestamp("submittedAt"),
  archivedAt: timestamp("archivedAt"),
  createdById: int("createdById").notNull(),
  createdAt: timestamp("createdAt").notNull().defaultNow(),
  updatedAt: timestamp("updatedAt").notNull().defaultNow().onUpdateNow(),
}, (t) => [uniqueIndex("sh_article_token_uq").on(t.createToken), index("sh_article_archive_idx").on(t.archivedAt), index("sh_article_draft_idx").on(t.draftRevisionId), index("sh_article_published_idx").on(t.publishedRevisionId)]);
export const staffHandbookRevisions = mysqlTable("staff_handbook_revisions", {
  id: int("id").autoincrement().primaryKey(),
  articleId: int("articleId").notNull(),
  revisionNumber: int("revisionNumber").notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  summary: text("summary"),
  category: varchar("category", { length: 120 }).notNull(),
  content: json("content").notNull(),
  searchText: longtext("searchText").notNull(),
  resourceIds: json("resourceIds").notNull(),
  contributorIds: json("contributorIds").notNull(),
  createdById: int("createdById").notNull(),
  changeSummary: varchar("changeSummary", { length: 500 }).notNull(),
  createdAt: timestamp("createdAt").notNull().defaultNow(),
}, (t) => [foreignKey({name:"sh_revision_article_fk", columns:[t.articleId], foreignColumns:[staffHandbookArticles.id]}).onDelete("restrict"), uniqueIndex("sh_revision_number_uq").on(t.articleId, t.revisionNumber), index("sh_revision_category_idx").on(t.category)]);
// Durable, cross-administrator CSV identity. This is not an approval or a new
// content store: the immutable guide revision remains the authoritative draft.
export const staffHandbookImportSources = mysqlTable("staff_handbook_import_sources", {
  externalReference: varchar("externalReference", { length: 80 }).primaryKey(),
  articleId: int("articleId").notNull(),
  payloadHash: varchar("payloadHash", { length: 64 }).notNull(),
  importedById: int("importedById").notNull(),
  createdAt: timestamp("createdAt").notNull().defaultNow(),
}, (t) => [uniqueIndex("sh_import_article_uq").on(t.articleId), foreignKey({name:"sh_import_article_fk", columns:[t.articleId], foreignColumns:[staffHandbookArticles.id]}).onDelete("restrict")]);
export const staffHandbookResources = mysqlTable("staff_handbook_resources", {
  id: int("id").autoincrement().primaryKey(),
  articleId: int("articleId").notNull(),
  fileName: varchar("fileName", { length: 255 }).notNull(),
  mimeType: varchar("mimeType", { length: 180 }).notNull(),
  byteSize: int("byteSize").notNull(),
  sha256: varchar("sha256", { length: 64 }).notNull(),
  fileKey: varchar("fileKey", { length: 600 }).notNull(),
  removedAt: timestamp("removedAt"),
  uploadedById: int("uploadedById").notNull(),
  createdAt: timestamp("createdAt").notNull().defaultNow(),
}, (t) => [foreignKey({name:"sh_resource_article_fk", columns:[t.articleId], foreignColumns:[staffHandbookArticles.id]}).onDelete("restrict"), index("sh_resource_article_idx").on(t.articleId, t.removedAt), uniqueIndex("sh_resource_key_uq").on(t.fileKey)]);
export const staffKnowledgeRequests = mysqlTable("staff_knowledge_requests", {
  id: int("id").autoincrement().primaryKey(),
  createToken: varchar("createToken", { length: 64 }).notNull(),
  version: int("version").notNull().default(1),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description").notNull(),
  category: varchar("category", { length: 120 }).notNull(),
  kind: mysqlEnum("kind", ["missing_process", "unclear", "outdated", "conflicting", "recurring_question"]).notNull(),
  checkedGuidance: text("checkedGuidance"),
  impact: text("impact"),
  priority: mysqlEnum("priority", ["low", "normal", "high"]).notNull().default("normal"),
  status: mysqlEnum("status", ["new", "triaged", "assigned", "drafting", "in_review", "resolved", "closed"]).notNull().default("new"),
  reporterId: int("reporterId").notNull(),
  assigneeId: int("assigneeId"),
  articleId: int("articleId"),
  resolvedRevisionId: int("resolvedRevisionId"),
  duplicateOfId: int("duplicateOfId"),
  closureReason: text("closureReason"),
  resolvedAt: timestamp("resolvedAt"),
  createdAt: timestamp("createdAt").notNull().defaultNow(),
  updatedAt: timestamp("updatedAt").notNull().defaultNow().onUpdateNow(),
}, (t) => [foreignKey({name:"sh_request_article_fk", columns:[t.articleId], foreignColumns:[staffHandbookArticles.id]}).onDelete("restrict"), foreignKey({name:"sh_request_revision_fk", columns:[t.resolvedRevisionId], foreignColumns:[staffHandbookRevisions.id]}).onDelete("restrict"), uniqueIndex("sh_request_token_uq").on(t.createToken), index("sh_request_queue_idx").on(t.status, t.priority, t.updatedAt), index("sh_request_assignee_idx").on(t.assigneeId, t.status), index("sh_request_article_idx").on(t.articleId)]);
export const staffKnowledgeComments = mysqlTable("staff_knowledge_comments", {
  id: int("id").autoincrement().primaryKey(),
  requestId: int("requestId").notNull(),
  authorId: int("authorId").notNull(),
  body: text("body").notNull(),
  createdAt: timestamp("createdAt").notNull().defaultNow(),
}, (t) => [foreignKey({name:"sh_comment_request_fk", columns:[t.requestId], foreignColumns:[staffKnowledgeRequests.id]}).onDelete("restrict"), index("sh_comment_request_idx").on(t.requestId, t.createdAt)]);
export const staffHandbookAudit = mysqlTable("staff_handbook_audit", {
  id: int("id").autoincrement().primaryKey(),
  entityType: mysqlEnum("entityType", ["article", "request", "resource"]).notNull(),
  entityId: int("entityId").notNull(),
  action: varchar("action", { length: 80 }).notNull(),
  actorId: int("actorId").notNull(),
  summary: varchar("summary", { length: 500 }).notNull(),
  metadata: json("metadata"),
  createdAt: timestamp("createdAt").notNull().defaultNow(),
}, (t) => [index("sh_audit_entity_idx").on(t.entityType, t.entityId, t.createdAt)]);

// ─── Private staff diaries (isolated from public calendar and recruitment) ──
export const staffCalls = mysqlTable("staff_calls", {
  id: int("id").autoincrement().primaryKey(),
  hostUserId: int("hostUserId").notNull(),
  reasonKey: varchar("reasonKey", { length: 64 }).notNull(),
  reasonExplanation: varchar("reasonExplanation", { length: 1000 }),
  format: mysqlEnum("format", ["one_to_one", "group"]).notNull(),
  startAt: timestamp("startAt", { fsp: 3 }).notNull(),
  endAt: timestamp("endAt", { fsp: 3 }).notNull(),
  status: mysqlEnum("status", ["pending", "booked", "needs_recovery", "cancelled"]).default("pending").notNull(),
  providerBookingUid: varchar("providerBookingUid", { length: 255 }),
  providerBookingId: varchar("providerBookingId", { length: 100 }),
  providerEventTypeId: varchar("providerEventTypeId", { length: 100 }),
  providerHostId: varchar("providerHostId", { length: 100 }),
  meetingUrl: varchar("meetingUrl", { length: 2000 }),
  version: int("version").default(1).notNull(),
  activeOperationId: int("activeOperationId"),
  createdById: int("createdById").notNull(),
  bookedAt: timestamp("bookedAt", { fsp: 3 }),
  createdAt: timestamp("createdAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
}, t => [index("staff_call_host_time_idx").on(t.hostUserId, t.startAt), index("staff_call_status_idx").on(t.status, t.startAt), index("staff_call_booked_idx").on(t.bookedAt, t.id), uniqueIndex("staff_call_provider_uid_uq").on(t.providerBookingUid)]);
export type StaffCall = typeof staffCalls.$inferSelect;

export const staffCallParticipants = mysqlTable("staff_call_participants", {
  id: int("id").autoincrement().primaryKey(),
  callId: int("callId").notNull(),
  agentId: int("agentId").notNull(),
  attendance: mysqlEnum("attendance", ["awaiting", "attended", "no_show", "excused", "notheld"]).default("awaiting").notNull(),
  outcome: mysqlEnum("outcome", ["completed", "follow_up_required", "no_contact", "not_held"]),
  privateNotes: text("privateNotes"),
  sharedSummary: text("sharedSummary"),
  sharedAt: timestamp("sharedAt", { fsp: 3 }),
  version: int("version").default(1).notNull(),
  providerSeatUid: varchar("providerSeatUid", { length: 255 }),
  status: mysqlEnum("status", ["active", "cancelled"]).default("active").notNull(),
  bookedAt: timestamp("bookedAt", { fsp: 3 }),
  createdAt: timestamp("createdAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
}, t => [uniqueIndex("staff_call_agent_uq").on(t.callId, t.agentId), uniqueIndex("staff_call_seat_uq").on(t.providerSeatUid), index("staff_call_participant_agent_idx").on(t.agentId, t.callId), foreignKey({ name: "staff_call_participant_call_fk", columns: [t.callId], foreignColumns: [staffCalls.id] }).onDelete("restrict")]);
export type StaffCallParticipant = typeof staffCallParticipants.$inferSelect;

// Append-only exact revisions. Never overwritten by provider updates.
export const staffCallHistory = mysqlTable("staff_call_history", {
  id: int("id").autoincrement().primaryKey(), callId: int("callId").notNull(), participantId: int("participantId"),
  actorId: int("actorId"), action: varchar("action", { length: 80 }).notNull(),
  beforeState: json("beforeState"), afterState: json("afterState").notNull(),
  createdAt: timestamp("createdAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
}, t => [index("staff_call_history_call_idx").on(t.callId, t.id), foreignKey({ name: "staff_call_history_call_fk", columns: [t.callId], foreignColumns: [staffCalls.id] }).onDelete("restrict")]);

// One immutable request identity; pending survives a crash before/after dispatch.
export const staffCallOperations = mysqlTable("staff_call_operations", {
  id: int("id").autoincrement().primaryKey(), requestId: varchar("requestId", { length: 64 }).notNull(),
  actorId: int("actorId").notNull(), payloadHash: varchar("payloadHash", { length: 64 }).notNull(),
  kind: mysqlEnum("kind", ["book", "reschedule", "cancel", "cancel_participant"]).notNull(),
  callId: int("callId").notNull(), participantId: int("participantId"),
  state: mysqlEnum("state", ["pending", "succeeded", "needs_recovery", "failed"]).default("pending").notNull(),
  payload: json("payload").notNull(), result: json("result"), lastError: varchar("lastError", { length: 500 }),
  createdAt: timestamp("createdAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(), updatedAt: timestamp("updatedAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
}, t => [uniqueIndex("staff_call_request_uq").on(t.requestId), index("staff_call_operation_state_idx").on(t.state, t.createdAt), foreignKey({ name: "staff_call_operation_call_fk", columns: [t.callId], foreignColumns: [staffCalls.id] }).onDelete("restrict")]);
export type StaffCallOperation = typeof staffCallOperations.$inferSelect;

// Only bounded verified normalized events, no raw provider bodies or attendee email lists.
export const staffCallWebhookInbox = mysqlTable("staff_call_webhook_inbox", {
  id: int("id").autoincrement().primaryKey(), eventKey: varchar("eventKey", { length: 255 }).notNull(),
  payloadHash: varchar("payloadHash", { length: 64 }).notNull(), event: json("event").notNull(),
  state: mysqlEnum("state", ["received", "processed", "ignored", "rejected"]).default("received").notNull(),
  createdAt: timestamp("createdAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(), processedAt: timestamp("processedAt", { fsp: 3 }),
}, t => [uniqueIndex("staff_call_webhook_event_uq").on(t.eventKey), index("staff_call_webhook_state_idx").on(t.state, t.createdAt)]);

export const staffCallActionSources = mysqlTable("staff_call_action_sources", {
  id: int("id").autoincrement().primaryKey(), callId: int("callId").notNull(), participantId: int("participantId").notNull(),
  planId: int("planId").notNull(), createdById: int("createdById").notNull(), createdAt: timestamp("createdAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
}, t => [uniqueIndex("staff_call_action_plan_uq").on(t.planId), index("staff_call_action_source_idx").on(t.callId, t.participantId), foreignKey({ name: "staff_call_action_plan_fk", columns: [t.planId], foreignColumns: [academyActionPlans.id] }).onDelete("restrict"), foreignKey({ name: "staff_call_action_participant_fk", columns: [t.participantId], foreignColumns: [staffCallParticipants.id] }).onDelete("restrict")]);

// Management HQ pilot: isolated normalized reporting generations, never operational booking/payment rows.
// Only complete validated generations are published by versioned compare-and-swap.
export const managementHqDatasets = mysqlTable("management_hq_datasets", {
  datasetId: varchar("datasetId", { length: 120 }).primaryKey(),
  mode: mysqlEnum("mode", ["sample", "live"]).notNull(),
  ownerUserId: int("ownerUserId").notNull(),
  stateVersion: int("stateVersion").notNull(),
  state: json("state").notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
}, t => [index("management_hq_owner_idx").on(t.ownerUserId, t.mode)]);

// Staff holidays are private requests, not calendar_events rows.
export const staffHolidayRequests = /* @__PURE__ */ mysqlTable("staff_holiday_requests", {
  id: int("id").autoincrement().primaryKey(),
  clientRequestId: varchar("clientRequestId", { length: 36 }).notNull(),
  requesterId: int("requesterId").notNull(),
  startDate: varchar("startDate", { length: 10 }).notNull(),
  endDate: varchar("endDate", { length: 10 }).notNull(),
  note: text("note"),
  status: mysqlEnum("status", ["pending", "approved", "declined", "cancelled"]).default("pending").notNull(),
  version: int("version").default(1).notNull(),
  decidedById: int("decidedById"),
  decidedAt: timestamp("decidedAt", { fsp: 3 }),
  decisionNote: text("decisionNote"),
  cancelledById: int("cancelledById"),
  cancelledAt: timestamp("cancelledAt", { fsp: 3 }),
  createdAt: timestamp("createdAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
}, t => [uniqueIndex("staff_holiday_client_uq").on(t.clientRequestId), index("staff_holiday_owner_idx").on(t.requesterId, t.id), index("staff_holiday_dates_idx").on(t.status, t.startDate, t.endDate)]);
export type StaffHolidayRequest = typeof staffHolidayRequests.$inferSelect;

// Safe immutable email payload only; private request and decision notes never enter it.
export const staffHolidayNotifications = /* @__PURE__ */ mysqlTable("staff_holiday_notifications", {
  id: int("id").autoincrement().primaryKey(),
  requestId: int("requestId").notNull(),
  version: int("version").notNull(),
  kind: mysqlEnum("kind", ["request", "decision", "withdrawal", "cancellation"]).notNull(),
  recipientId: int("recipientId").notNull(),
  state: mysqlEnum("state", ["pending", "sending", "sent", "failed", "unavailable"]).default("pending").notNull(),
  subject: varchar("subject", { length: 255 }).notNull(),
  bodyHtml: text("bodyHtml").notNull(),
  payload: json("payload"),
  payloadHash: varchar("payloadHash", { length: 64 }),
  claimToken: varchar("claimToken", { length: 36 }),
  firstAttemptAt: timestamp("firstAttemptAt", { fsp: 3 }),
  sentAt: timestamp("sentAt", { fsp: 3 }),
  createdAt: timestamp("createdAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
}, t => [uniqueIndex("staff_holiday_notification_uq").on(t.requestId, t.version, t.kind), index("staff_holiday_notification_state_idx").on(t.state, t.createdAt), foreignKey({ name: "staff_holiday_notification_request_fk", columns: [t.requestId], foreignColumns: [staffHolidayRequests.id] }).onDelete("restrict")]);
export type StaffHolidayNotification = typeof staffHolidayNotifications.$inferSelect;

// Internal payment chasing is operational only: never a payment, fee or access decision.
export const membershipPaymentFollowups = /* @__PURE__ */ mysqlTable("membership_payment_followups", {
  userId: int("userId").primaryKey(),
  version: int("version").default(1).notNull(),
  ownerId: int("ownerId"),
  status: varchar("status", { length: 30 }).notNull(),
  nextAction: varchar("nextAction", { length: 500 }),
  nextFollowUpDate: varchar("nextFollowUpDate", { length: 10 }),
  promisedDate: varchar("promisedDate", { length: 10 }),
  noResponseCount: int("noResponseCount").default(0).notNull(),
  contactCount: int("contactCount").default(0).notNull(),
  lastContactAt: timestamp("lastContactAt", { fsp: 3 }),
  lastSummary: varchar("lastSummary", { length: 500 }),
  closedAt: timestamp("closedAt", { fsp: 3 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, t => [index("payment_followup_status_due_idx").on(t.status, t.nextFollowUpDate), index("payment_followup_owner_status_idx").on(t.ownerId, t.status)]);
export const membershipPaymentFollowupHistory = /* @__PURE__ */ mysqlTable("membership_payment_followup_history", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  requestId: varchar("requestId", { length: 36 }).notNull().unique(),
  version: int("version").notNull(),
  actorId: int("actorId").notNull(),
  actorName: varchar("actorName", { length: 255 }).notNull(),
  kind: varchar("kind", { length: 20 }).notNull(),
  channel: varchar("channel", { length: 20 }),
  occurredAt: timestamp("occurredAt", { fsp: 3 }),
  note: text("note").notNull(),
  status: varchar("status", { length: 30 }).notNull(),
  ownerId: int("ownerId"),
  nextAction: varchar("nextAction", { length: 500 }),
  nextFollowUpDate: varchar("nextFollowUpDate", { length: 10 }),
  promisedDate: varchar("promisedDate", { length: 10 }),
  createdAt: timestamp("createdAt", { fsp: 3 }).defaultNow().notNull(),
}, t => [index("payment_followup_history_user_idx").on(t.userId, t.id)]);
export const membershipPaymentFollowupDigestSettings = /* @__PURE__ */ mysqlTable("membership_payment_followup_digest_settings", {
  id: int("id").primaryKey(),
  enabled: boolean("enabled").default(false).notNull(),
  scheduleCronTaskUid: varchar("schedule_cron_task_uid", { length: 65 }),
  configuredById: int("configuredById"),
  configuredAt: timestamp("configuredAt"),
  lastRunAt: timestamp("lastRunAt"),
  lastSuccessAt: timestamp("lastSuccessAt"),
  lastError: varchar("lastError", { length: 500 }),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, t => [index("payment_followup_digest_cron_idx").on(t.scheduleCronTaskUid)]);
export const membershipPaymentFollowupDigestDeliveries = /* @__PURE__ */ mysqlTable("membership_payment_followup_digest_deliveries", {
  id: int("id").autoincrement().primaryKey(),
  digestDate: varchar("digestDate", { length: 10 }).notNull(),
  recipientId: int("recipientId").notNull(),
  recipientEmail: varchar("recipientEmail", { length: 320 }).notNull(),
  kind: varchar("kind", { length: 20 }).notNull(),
  status: varchar("status", { length: 20 }).notNull(),
  attempts: int("attempts").default(0).notNull(),
  lockToken: varchar("lockToken", { length: 64 }),
  lockedUntil: timestamp("lockedUntil"),
  lastError: varchar("lastError", { length: 500 }),
  acceptedAt: timestamp("acceptedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, t => [uniqueIndex("payment_followup_digest_daily_unique").on(t.digestDate, t.recipientId, t.kind)]);

// ─── Authenticator MFA pilot (isolated; no user/table projection changes) ──────
export const mfaFactors = mysqlTable("portal_mfa_factors", {
  userId: int("userId").primaryKey(),
  enabled: boolean("enabled").default(false).notNull(),
  version: int("version").default(0).notNull(),
  encryptedSeed: text("encryptedSeed"),
  lastAcceptedStep: int("lastAcceptedStep"),
  enabledAt: timestamp("enabledAt", { fsp: 3 }),
  pendingIdHash: varchar("pendingIdHash", { length: 64 }),
  pendingEncryptedSeed: text("pendingEncryptedSeed"),
  pendingExpiresAt: timestamp("pendingExpiresAt", { fsp: 3 }),
  pendingVersion: int("pendingVersion"),
  failureCount: int("failureCount").default(0).notNull(),
  failureWindowStartedAt: timestamp("failureWindowStartedAt", { fsp: 3 }),
  blockedUntil: timestamp("blockedUntil", { fsp: 3 }),
  challengeCount: int("challengeCount").default(0).notNull(),
  challengeWindowStartedAt: timestamp("challengeWindowStartedAt", { fsp: 3 }),
});
export const mfaRecoveryCodes = mysqlTable("portal_mfa_recovery_codes", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  codeHash: varchar("codeHash", { length: 64 }).notNull(),
  usedAt: timestamp("usedAt", { fsp: 3 }),
}, (t) => [
  uniqueIndex("portal_mfa_recovery_user_hash_unique").on(t.userId, t.codeHash),
]);
export const mfaLoginChallenges = mysqlTable("portal_mfa_login_challenges", {
  tokenHash: varchar("tokenHash", { length: 64 }).primaryKey(),
  userId: int("userId").notNull(),
  openId: varchar("openId", { length: 64 }).notNull(),
  factorVersion: int("factorVersion").notNull(),
  expiresAt: timestamp("expiresAt", { fsp: 3 }).notNull(),
  createdAt: timestamp("createdAt", { fsp: 3 }).notNull(),
  consumedAt: timestamp("consumedAt", { fsp: 3 }),
  attempts: int("attempts").default(0).notNull(),
}, (t) => [index("portal_mfa_challenge_user_idx").on(t.userId, t.createdAt)]);
export const mfaAuditEvents = mysqlTable("portal_mfa_audit_events", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  event: varchar("event", { length: 48 }).notNull(),
  factorVersion: int("factorVersion").notNull(),
  occurredAt: timestamp("occurredAt", { fsp: 3 }).notNull(),
}, (t) => [index("portal_mfa_audit_user_time_idx").on(t.userId, t.occurredAt)]);

// Optional server-side human session controls; only a hash of the signed random ID is stored.
export const portalSessions = mysqlTable("portal_sessions", {
  sessionIdHash: varchar("sessionIdHash", { length: 64 }).primaryKey(),
  userId: int("userId").notNull(),
  mfaVersion: int("mfaVersion").notNull(),
  issuedAt: timestamp("issuedAt", { fsp: 3 }).notNull(),
  absoluteExpiresAt: timestamp("absoluteExpiresAt", { fsp: 3 }).notNull(),
  lastActivityAt: timestamp("lastActivityAt", { fsp: 3 }).notNull(),
  revokedAt: timestamp("revokedAt", { fsp: 3 }),
}, t => [index("portal_session_user_idx").on(t.userId), index("portal_session_expiry_idx").on(t.absoluteExpiresAt)]);


// One bounded, resumable assessment draft slot per enrollment. Drafts are not attempts,
// are never graded, and become immutable-in-place after submission/release.
export const academyAssessmentDrafts = mysqlTable("academy_assessment_drafts", {
  draftId: varchar("draftId", { length: 36 }).primaryKey(),
  enrollmentId: int("enrollmentId").notNull(),
  lessonId: int("lessonId").notNull(),
  revision: int("revision").default(0).notNull(),
  status: mysqlEnum("status", ["active", "submitted", "released"]).default("active").notNull(),
  answers: json("answers").notNull(),
  startedAt: timestamp("startedAt").notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  submittedAttemptId: int("submittedAttemptId"),
}, (table) => [
  uniqueIndex("academy_assessment_drafts_enrollment_unique").on(table.enrollmentId),
  index("academy_assessment_drafts_status_updated_idx").on(table.status, table.updatedAt),
]);
export type AcademyAssessmentDraftRow = typeof academyAssessmentDrafts.$inferSelect;
export type InsertAcademyAssessmentDraft = typeof academyAssessmentDrafts.$inferInsert;

// Optional admin passkey storage. Provisioned separately; no runtime DDL.
export { passkeyCredentials, passkeyChallenges, passkeyRateLimits } from "./passkeys";

// Academy opt-in campaigns: additive, separately provisioned manual DDL.
export const academyActionCampaigns = mysqlTable("academy_action_campaigns", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description").notNull(),
  startsAt: timestamp("startsAt").notNull(),
  endsAt: timestamp("endsAt").notNull(),
  status: mysqlEnum("status", ["draft", "published", "archived"]).default("draft").notNull(),
  createdById: int("createdById").notNull(),
  updatedById: int("updatedById").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [index("academy_campaign_status_dates_idx").on(table.status, table.startsAt, table.endsAt)]);
export const academyActionCampaignItems = mysqlTable("academy_action_campaign_items", {
  id: int("id").autoincrement().primaryKey(),
  campaignId: int("campaignId").notNull(),
  actionCode: varchar("actionCode", { length: 100 }).notNull(),
  planId: int("planId").notNull(),
}, table => [
  uniqueIndex("academy_campaign_item_code_unique").on(table.campaignId, table.actionCode),
  uniqueIndex("academy_campaign_item_plan_unique").on(table.planId),
]);
export const academyActionCampaignMembers = mysqlTable("academy_action_campaign_members", {
  id: int("id").autoincrement().primaryKey(),
  campaignId: int("campaignId").notNull(),
  agentId: int("agentId").notNull(),
  joinedAt: timestamp("joinedAt").defaultNow().notNull(),
}, table => [
  uniqueIndex("academy_campaign_member_unique").on(table.campaignId, table.agentId),
  index("academy_campaign_member_agent_idx").on(table.agentId),
]);
