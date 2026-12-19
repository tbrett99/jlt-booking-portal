import { sql, type SQL } from "drizzle-orm";
import { MEMBERSHIP_SETUP_EXPECTED_STATUSES } from "./membership-subscription-setup";

/** Local evidence only: no provider requests, timers or mutations. */
export function incompleteMembershipSetupSql(columns: {
  mandateId: SQL;
  mandateStatus: SQL;
  subscriptionId: SQL;
  subscriptionStatus: SQL;
  subscriptionMandateId: SQL;
}): SQL {
  return sql`(${columns.mandateId} IS NULL OR TRIM(${columns.mandateId}) = ''
    OR ${columns.mandateStatus} IS NULL OR ${columns.mandateStatus} <> 'active'
    OR ${columns.subscriptionId} IS NULL OR TRIM(${columns.subscriptionId}) = ''
    OR ${columns.subscriptionStatus} IS NULL OR ${columns.subscriptionStatus} <> 'active'
    OR ${columns.subscriptionMandateId} IS NULL OR BINARY ${columns.subscriptionMandateId} <> BINARY ${columns.mandateId})`;
}

export const currentMembershipSetupJoins = sql`FROM users u
  LEFT JOIN agent_crm_profiles p ON p.userId = u.id
  LEFT JOIN (SELECT current_m.* FROM gc_mandates current_m
    LEFT JOIN gc_mandates newer_m ON newer_m.userId = current_m.userId
      AND (newer_m.createdAt > current_m.createdAt
        OR (newer_m.createdAt = current_m.createdAt AND newer_m.id > current_m.id))
    WHERE newer_m.id IS NULL) m ON m.userId = u.id
  LEFT JOIN (SELECT current_s.* FROM gc_subscriptions current_s
    LEFT JOIN gc_subscriptions newer_s ON newer_s.userId = current_s.userId
      AND BINARY newer_s.mandateId = BINARY current_s.mandateId
      AND (newer_s.createdAt > current_s.createdAt
        OR (newer_s.createdAt = current_s.createdAt AND newer_s.id > current_s.id))
    WHERE newer_s.id IS NULL) s ON s.userId = u.id
      AND BINARY s.mandateId = BINARY m.mandateId`;

export const currentMembershipSetupExpected = sql`u.role = 'agent'
  AND COALESCE(p.paymentExempt, 0) = 0
  AND LOWER(TRIM(COALESCE(NULLIF(TRIM(CONVERT(p.agentStatus USING utf8mb4) COLLATE utf8mb4_unicode_ci), ''), CONVERT(u.portalStatus USING utf8mb4) COLLATE utf8mb4_unicode_ci))) IN
    (${sql.join(
      MEMBERSHIP_SETUP_EXPECTED_STATUSES.map(status => sql`${status}`),
      sql`, `
    )})`;

export const currentMembershipSetupIncomplete = incompleteMembershipSetupSql({
  mandateId: sql`m.mandateId`,
  mandateStatus: sql`m.status`,
  subscriptionId: sql`s.subscriptionId`,
  subscriptionStatus: sql`s.status`,
  subscriptionMandateId: sql`s.mandateId`,
});

export const currentMembershipSetupProjection = sql`u.id AS userId, u.name AS userName, u.email AS userEmail,
  m.mandateId, m.status AS mandateStatus, m.preferredPaymentDay, m.joiningFeePaidAt, p.membershipTier,
  s.subscriptionId, s.status AS subscriptionStatus, 'unknown' AS providerVerification`;
