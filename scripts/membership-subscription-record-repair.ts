/**
 * PREPARE ONLY. Pure text generator: no database, provider, filesystem or service imports.
 * Inputs are a finite allowlist of the two approved, evidence-bound cases. This is
 * intentionally not an arbitrary record editor or provider subscription creator.
 */
export const APPROVED_MEMBERSHIP_REPAIR_CASES = [
  "jamie-32828759",
  "kamran-33663294",
] as const;
export type MembershipRepairCase =
  (typeof APPROVED_MEMBERSHIP_REPAIR_CASES)[number];

export interface MembershipRepairArtifact {
  caseId: MembershipRepairCase;
  filename: string;
  sql: string;
}

const cases = {
  "jamie-32828759": {
    user: 32828759,
    join: 780141,
    mandate: 510251,
    checklist: 600426,
    brq: "BRQ01M7K0H82GYXQ788F6HH5BN8X8",
    old: "MD01M7K0KD0JM65YYR4BDKCC145T",
    correct: "MD01M7K0KMQNZR9EH0TTZT2TRRED",
    customer: "CU01MJ1HRYBH5TW7R89FFE9WMBAZ",
    subscription: "SB01MA6ZVX25E89D2VBA3162STY1",
    portal: "active",
    dd: 1,
    access: 1,
    filename: "jamie-32828759-LOCAL-ONLY-adopt-existing-subscription.sql",
  },
  "kamran-33663294": {
    user: 33663294,
    join: 780154,
    mandate: 510257,
    checklist: 600432,
    brq: "BRQ01MA59R2D1SF0TWHNHM48HSPXM",
    old: "MD01MA59TA175PZSJFW21TXTMJ0Y",
    correct: null,
    customer: "CU01MMKTZRPTTJ1ZMJYV37M4QQHX",
    subscription: null,
    portal: "onboarding",
    dd: 0,
    access: 0,
    filename: "kamran-33663294-LOCAL-STATUS-ONLY-consumed-mandate.sql",
  },
} as const;

// All literals originate in the finite case table, never from caller interpolation.
const literal = (s: string) => `_utf8mb4'${s.replaceAll("'", "''")}'`;
const exact = (column: string, value: string) =>
  `CAST(${column} AS BINARY) = CAST(${literal(value)} AS BINARY)`;
// Broader collision detection, not identity matching: refuse case/space variants.
// Explicit conversion/collation prevents mixed utf8mb4_general_ci/unicode_ci errors.
const collision = (column: string, value: string) =>
  `CONVERT(${column} USING utf8mb4) COLLATE utf8mb4_unicode_ci = ${literal(value)} COLLATE utf8mb4_unicode_ci`;

/** Reject unknown strings, objects, overrides and SQL-bearing inputs before rendering. */
export function generateMembershipSubscriptionRecordRepair(
  input: unknown
): MembershipRepairArtifact {
  if (
    typeof input !== "string" ||
    !APPROVED_MEMBERSHIP_REPAIR_CASES.includes(input as MembershipRepairCase)
  ) {
    throw new TypeError(
      "Only an exact approved membership record repair case is permitted"
    );
  }
  const caseId = input as MembershipRepairCase;
  const c = cases[caseId];
  const adoption = c.correct !== null;
  const correctedId = c.correct ?? c.old;
  const auditId = `live:membership-subscription-repair:20261219:${c.user}:v1`;
  const mandateCollision = (alias: string) =>
    [c.old, ...(c.correct ? [c.correct] : [])]
      .map(id => collision(`${alias}.mandateId`, id))
      .join(" OR ");
  const subscriptionCollision = (alias: string) =>
    `${alias}.userId = ${c.user} OR ${mandateCollision(alias)}${c.subscription ? ` OR ${collision(`${alias}.subscriptionId`, c.subscription)}` : ""}`;
  const exactSubscription =
    c.subscription && c.correct
      ? `
    s.userId = ${c.user} AND ${exact("s.subscriptionId", c.subscription)}
    AND ${exact("s.mandateId", c.correct)} AND ${exact("s.status", "active")}
    AND s.amount = 8700 AND ${exact("s.currency", "GBP")}
    AND ${exact("s.startDate", "2027-01-01")} AND s.dayOfMonth = 1
    AND s.nextChargeDate IS NULL`
      : "0";
  const commonGuard = `
    (SELECT COUNT(*) FROM users u WHERE u.id = ${c.user} AND u.id > 0
      AND ${exact("u.role", "agent")} AND u.isActive = 1
      AND ${exact("u.portalStatus", c.portal)}) = 1
    AND NOT EXISTS (SELECT 1 FROM agent_record_merges r WHERE r.sourceUserId = ${c.user})
    AND (SELECT COUNT(*) FROM agent_crm_profiles p WHERE p.userId = ${c.user}
      AND ${exact("p.membershipTier", "business_class")} AND p.paymentExempt = 0 AND p.preferredPaymentDay = ${adoption ? 1 : 15}) = 1
    AND (SELECT COUNT(*) FROM gc_mandates m WHERE m.id = ${c.mandate} AND m.userId = ${c.user}
      AND ${exact("m.billingRequestId", c.brq)} AND m.joiningFeePaidAt IS NOT NULL AND m.preferredPaymentDay = ${adoption ? 1 : 15}) = 1
    AND NOT EXISTS (SELECT 1 FROM gc_mandates m WHERE
      ((${mandateCollision("m")}) OR ${collision("m.billingRequestId", c.brq)}) AND m.id <> ${c.mandate})
    AND NOT EXISTS (SELECT 1 FROM gc_mandates newer JOIN gc_mandates target ON target.id = ${c.mandate}
      WHERE newer.userId = ${c.user} AND (newer.createdAt > target.createdAt
        OR (newer.createdAt = target.createdAt AND newer.id > target.id)))
    AND (SELECT COUNT(*) FROM join_sessions j WHERE j.id = ${c.join} AND j.userId = ${c.user}
      AND ${exact("j.billingRequestId", c.brq)} AND j.joiningFeePaidAt IS NOT NULL
      AND ${exact("j.step", "complete")} AND ${exact("j.membershipTier", "business_class")}
      AND ${exact("j.membershipType", "solo")}) = 1
    AND NOT EXISTS (SELECT 1 FROM join_sessions j WHERE ${collision("j.billingRequestId", c.brq)} AND j.id <> ${c.join})
    AND NOT EXISTS (SELECT 1 FROM join_sessions newer JOIN join_sessions target ON target.id = ${c.join}
      WHERE newer.userId = ${c.user} AND (newer.createdAt > target.createdAt
        OR (newer.createdAt = target.createdAt AND newer.id > target.id)))
    AND (SELECT COUNT(*) FROM admin_onboarding_checklist k WHERE k.id = ${c.checklist}
      AND k.userId = ${c.user} AND k.portalAccessApproved = ${c.access}) = 1
    AND NOT EXISTS (SELECT 1 FROM admin_onboarding_checklist newer JOIN admin_onboarding_checklist target ON target.id = ${c.checklist}
      WHERE newer.userId = ${c.user} AND (newer.createdAt > target.createdAt
        OR (newer.createdAt = target.createdAt AND newer.id > target.id)))`;
  const finalGuard = `${commonGuard}
    AND (SELECT COUNT(*) FROM gc_mandates m WHERE m.id = ${c.mandate}
      AND ${exact("m.mandateId", correctedId)} AND ${exact("m.status", adoption ? "active" : "consumed")}) = 1
    AND (SELECT COUNT(*) FROM join_sessions j WHERE j.id = ${c.join}
      AND ${adoption ? exact("j.mandateId", correctedId) : "j.mandateId IS NULL"}) = 1
    AND (SELECT COUNT(*) FROM admin_onboarding_checklist k WHERE k.id = ${c.checklist}
      AND k.ddSubscriptionCreated = ${adoption ? 1 : 0}) = 1
    AND (SELECT COUNT(*) FROM gc_subscriptions s WHERE ${subscriptionCollision("s")}) = ${adoption ? 1 : 0}
    ${adoption ? `AND (SELECT COUNT(*) FROM gc_subscriptions s WHERE ${exactSubscription}) = 1` : ""}`;
  const readyGuard = `${commonGuard}
    AND (SELECT COUNT(*) FROM gc_mandates m WHERE m.id = ${c.mandate}
      AND ${exact("m.mandateId", c.old)} AND ${exact("m.status", "active")}) = 1
    AND (SELECT COUNT(*) FROM join_sessions j WHERE j.id = ${c.join}
      AND (${adoption ? `${exact("j.mandateId", c.old)} OR j.mandateId IS NULL` : "j.mandateId IS NULL"})) = 1
    AND (SELECT COUNT(*) FROM admin_onboarding_checklist k WHERE k.id = ${c.checklist}
      AND k.ddSubscriptionCreated = ${c.dd}) = 1
    AND NOT EXISTS (SELECT 1 FROM gc_subscriptions s WHERE ${subscriptionCollision("s")})
    AND NOT EXISTS (SELECT 1 FROM management_hq_datasets a WHERE ${collision("a.datasetId", auditId)})`;
  const beforeJson = `JSON_OBJECT(
    'mandateRowId',m.id,'userId',m.userId,'mandateId',m.mandateId,'status',m.status,
    'billingRequestId',m.billingRequestId,'preferredPaymentDay',m.preferredPaymentDay,
    'joiningFeePaidAt',m.joiningFeePaidAt,'mandateCreatedAt',m.createdAt,'mandateUpdatedAt',m.updatedAt,
    'joinSessionId',j.id,'joinMandateId',j.mandateId,'joinFeePaidAt',j.joiningFeePaidAt,
    'checklistRowId',k.id,'ddSubscriptionCreated',k.ddSubscriptionCreated,
    'portalAccessApproved',k.portalAccessApproved)`;
  return {
    caseId,
    filename: c.filename,
    sql: `-- PREPARED ONLY: approved local record correction; NOT executed by the generator.
-- Case ${caseId}; evidence supplied 2026-12-19. Provider must be rechecked before handoff.
-- Use the Railway SQL UI as ONE complete block on ONE connection; do not select fragments.
-- No provider calls/creation, schedule changes, backdating, fees, arrears, ledger or email.
-- Existing joining receipt, account access, CRM monthly amount/payment day and history stay unchanged.
-- Missing mandatory tables/columns or any SQL error: STOP and ROLLBACK in the same UI session.
-- Review-needed state performs zero committed writes. Do not edit guards to force application.
-- Concurrent external writers without the same locking discipline remain an operational risk.
-- ${adoption ? "Adopt ONLY the already-active provider subscription; do not create a provider subscription." : "Original joining payment 69700 pence remains confirmed; a separate BACS authorization is still required."}

START TRANSACTION;
SET @msrr_apply = 0, @msrr_already = 0, @msrr_common = 0, @msrr_sub_rows = 0,
    @msrr_mandate_rows = 0, @msrr_join_rows = 0, @msrr_checklist_rows = 0,
    @msrr_audit_rows = 0, @msrr_final = 0, @msrr_commit = 0, @msrr_before = NULL;
-- Lock fixed identity, latest records and all colliding provider identities, including null owners.
SELECT id FROM users WHERE id = ${c.user} FOR UPDATE;
SELECT id FROM agent_record_merges WHERE sourceUserId = ${c.user} FOR UPDATE;
SELECT id FROM agent_crm_profiles WHERE userId = ${c.user} FOR UPDATE;
SELECT m.id FROM gc_mandates m WHERE m.userId = ${c.user} OR m.id = ${c.mandate}
  OR (${mandateCollision("m")}) OR ${collision("m.billingRequestId", c.brq)} FOR UPDATE;
SELECT j.id FROM join_sessions j WHERE j.userId = ${c.user} OR j.id = ${c.join}
  OR ${collision("j.billingRequestId", c.brq)} FOR UPDATE;
SELECT id FROM admin_onboarding_checklist WHERE userId = ${c.user} OR id = ${c.checklist} FOR UPDATE;
SELECT s.id FROM gc_subscriptions s WHERE ${subscriptionCollision("s")} FOR UPDATE;
SELECT a.datasetId FROM management_hq_datasets a WHERE ${collision("a.datasetId", auditId)} FOR UPDATE;
-- Compute the entire initial decision once after locks. Exact identity uses binary bytes.
SET @msrr_common = COALESCE((${commonGuard}),0);
SET @msrr_already = COALESCE((${finalGuard}),0);
SET @msrr_apply = COALESCE((${readyGuard}),0) AND @msrr_already = 0;
SET @msrr_before = (SELECT ${beforeJson}
  FROM gc_mandates m JOIN join_sessions j ON j.id = ${c.join}
  JOIN admin_onboarding_checklist k ON k.id = ${c.checklist}
  WHERE m.id = ${c.mandate});
${
  adoption
    ? `
-- Subscription first: mapping/checklist cannot change if adoption did not insert exactly one row.
INSERT INTO gc_subscriptions
  (userId,mandateId,subscriptionId,status,amount,currency,startDate,dayOfMonth,nextChargeDate,createdAt,updatedAt)
SELECT ${c.user},${literal(correctedId)},${literal(c.subscription!)},'active',8700,'GBP','2027-01-01',1,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
WHERE @msrr_apply = 1;
SET @msrr_sub_rows = ROW_COUNT();
UPDATE gc_mandates SET mandateId = ${literal(correctedId)}
  WHERE id = ${c.mandate} AND userId = ${c.user} AND ${exact("mandateId", c.old)}
    AND ${exact("status", "active")} AND @msrr_apply = 1 AND @msrr_sub_rows = 1;
SET @msrr_mandate_rows = ROW_COUNT();
UPDATE join_sessions SET mandateId = ${literal(correctedId)}
  WHERE id = ${c.join} AND userId = ${c.user} AND ${exact("billingRequestId", c.brq)}
    AND (${exact("mandateId", c.old)} OR mandateId IS NULL)
    AND @msrr_apply = 1 AND @msrr_sub_rows = 1 AND @msrr_mandate_rows = 1;
SET @msrr_join_rows = ROW_COUNT();
-- Set true ONLY after the exact subscription exists; already true is deliberately not rewritten.
UPDATE admin_onboarding_checklist SET ddSubscriptionCreated = 1
  WHERE id = ${c.checklist} AND userId = ${c.user} AND ddSubscriptionCreated = 0
    AND @msrr_apply = 1 AND @msrr_sub_rows = 1 AND @msrr_mandate_rows = 1 AND @msrr_join_rows = 1
    AND EXISTS (SELECT 1 FROM gc_subscriptions s WHERE ${exactSubscription});
SET @msrr_checklist_rows = ROW_COUNT();`
    : `
-- LOCAL STATUS ONLY: retain the consumed Faster Payments identity and all joining-fee evidence.
UPDATE gc_mandates SET status = 'consumed'
  WHERE id = ${c.mandate} AND userId = ${c.user} AND ${exact("mandateId", c.old)}
    AND ${exact("status", "active")} AND @msrr_apply = 1;
SET @msrr_mandate_rows = ROW_COUNT();
-- Confirmed false is preserved. No portal access, BRQ, ID, preferred day or receipt rewrite.
UPDATE admin_onboarding_checklist SET ddSubscriptionCreated = 0
  WHERE id = ${c.checklist} AND userId = ${c.user} AND ddSubscriptionCreated = 1
    AND @msrr_apply = 1 AND @msrr_mandate_rows = 1;
SET @msrr_checklist_rows = ROW_COUNT();`
}
SET @msrr_final = COALESCE((${finalGuard}),0);
-- Immutable append-only audit in the existing dataset namespace; never UPDATE/IGNORE/UPSERT it.
INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt)
SELECT ${literal(auditId)},'live',${c.user},1,
  JSON_OBJECT('kind','membership-subscription-record-repair','caseId',${literal(caseId)},
    'approval','prepare-only; operator execution requires separately authorized handoff',
    'providerEvidenceDate','2026-12-19','providerCustomerId',${literal(c.customer)},
    'providerConsumedInstantMandateId',${literal(c.old)},
    'providerBacsMandateId',${adoption ? literal(correctedId) : "NULL"},
    'providerSubscriptionId',${c.subscription ? literal(c.subscription) : "NULL"},
    'providerSubscriptionCreatedAt',${adoption ? "'2026-12-19T11:09:20.323Z'" : "NULL"},
    'providerAmountPence',${adoption ? "8700" : "NULL"},'providerCurrency',${adoption ? "'GBP'" : "NULL"},
    'providerStartDate',${adoption ? "'2027-01-01'" : "NULL"},'providerInterval',${adoption ? "1" : "NULL"},
    'providerIntervalUnit',${adoption ? "'monthly'" : "NULL"},'providerDayOfMonth',${adoption ? "1" : "NULL"},
    'joiningPaymentConfirmedPence',${adoption ? "NULL" : "69700"},
    'before',JSON_EXTRACT(@msrr_before,'$'),
    'after',JSON_OBJECT('mandateId',${literal(correctedId)},'status',${adoption ? "'active'" : "'consumed'"},
      'subscriptionId',${c.subscription ? literal(c.subscription) : "NULL"},'ddSubscriptionCreated',${adoption ? 1 : 0}),
    'localRows',JSON_OBJECT('subscription',@msrr_sub_rows,'mandate',@msrr_mandate_rows,
      'joinSession',@msrr_join_rows,'checklist',@msrr_checklist_rows),
    'providerWrites',0,'financialLedgerWrites',0,'emailWrites',0),CURRENT_TIMESTAMP(3)
WHERE @msrr_apply = 1 AND @msrr_final = 1 AND @msrr_before IS NOT NULL
  AND @msrr_sub_rows = ${adoption ? 1 : 0} AND @msrr_mandate_rows = 1
  AND @msrr_join_rows = ${adoption ? 1 : 0} AND @msrr_checklist_rows = 0;
SET @msrr_audit_rows = ROW_COUNT();
SET @msrr_commit = @msrr_apply = 1 AND @msrr_final = 1 AND @msrr_audit_rows = 1;
-- Prepared transaction control is supported by MySQL/TiDB, without a procedure or schema change.
SET @msrr_finish = IF(@msrr_commit = 1,'COMMIT','ROLLBACK');
PREPARE msrr_finish_statement FROM @msrr_finish;
EXECUTE msrr_finish_statement;
DEALLOCATE PREPARE msrr_finish_statement;
-- Final read-only verification. Do not infer success merely from individual statement row counts.
SELECT ${c.user} AS userId,${literal(caseId)} AS repairCase,
  CASE WHEN @msrr_commit = 1 THEN 'APPLIED'
       WHEN @msrr_already = 1 THEN 'ALREADY_CORRECT'
       ELSE 'REVIEW_NEEDED' END AS outcome,
  IF(@msrr_commit = 1,@msrr_sub_rows,0) AS committedSubscriptionRows,
  IF(@msrr_commit = 1,@msrr_mandate_rows,0) AS committedMandateRows,
  IF(@msrr_commit = 1,@msrr_join_rows,0) AS committedJoinSessionRows,
  IF(@msrr_commit = 1,@msrr_checklist_rows,0) AS committedChecklistRows,
  IF(@msrr_commit = 1,@msrr_audit_rows,0) AS committedAuditRows,
  @msrr_sub_rows + @msrr_mandate_rows + @msrr_join_rows + @msrr_checklist_rows + @msrr_audit_rows AS attemptedAffectedRows,
  COALESCE((${finalGuard}),0) AS matchingLocalState,
  CASE WHEN @msrr_common = 0 THEN 'Identity/latest row/receipt/CRM/access guard failed'
       WHEN @msrr_commit = 1 THEN 'Local correction and immutable audit committed together'
       WHEN @msrr_already = 1 THEN 'No writes; exact corrected local state already exists'
       ELSE 'Conflicting or changed records, duplicate identity, audit collision, or incomplete write: rolled back' END AS detail,
  ${adoption ? "'No provider creation or schedule change; recheck provider before authorized execution'" : "'Separate BACS authorization required; original joining payment retained'"} AS remainingAction;
SELECT id,userId,mandateId,billingRequestId,status,preferredPaymentDay,joiningFeePaidAt
  FROM gc_mandates WHERE id = ${c.mandate};
SELECT id,userId,mandateId,subscriptionId,status,amount,currency,startDate,dayOfMonth,nextChargeDate
  FROM gc_subscriptions s WHERE ${subscriptionCollision("s")};
SELECT id,userId,billingRequestId,mandateId,joiningFeePaidAt FROM join_sessions WHERE id = ${c.join};
SELECT id,userId,ddSubscriptionCreated,portalAccessApproved FROM admin_onboarding_checklist WHERE id = ${c.checklist};
SELECT datasetId,mode,ownerUserId,stateVersion,state,updatedAt FROM management_hq_datasets
  WHERE ${exact("datasetId", auditId)};
`,
  };
}
