import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  APPROVED_MEMBERSHIP_REPAIR_CASES,
  generateMembershipSubscriptionRecordRepair,
} from "../scripts/membership-subscription-record-repair";

const source = readFileSync(
  new URL(
    "../scripts/membership-subscription-record-repair.ts",
    import.meta.url
  ),
  "utf8"
);

describe("prepare-only, finite membership record repair generator", () => {
  it.each(APPROVED_MEMBERSHIP_REPAIR_CASES)(
    "renders deterministic standalone SQL for %s",
    caseId => {
      const artifact = generateMembershipSubscriptionRecordRepair(caseId);
      expect(artifact).toEqual(
        generateMembershipSubscriptionRecordRepair(caseId)
      );
      expect(artifact.caseId).toBe(caseId);
      expect(artifact.filename).toMatch(
        /^[a-z0-9-]+-LOCAL-(?:ONLY|STATUS-ONLY)-[a-z-]+\.sql$/
      );
      expect(artifact.sql).toMatch(/^-- PREPARED ONLY:/);
      expect(artifact.sql).toContain("START TRANSACTION;");
      expect(artifact.sql).toContain("'COMMIT','ROLLBACK'");
      expect(artifact.sql).toContain("'APPLIED'");
      expect(artifact.sql).toContain("'ALREADY_CORRECT'");
      expect(artifact.sql).toContain("'REVIEW_NEEDED'");
      expect(artifact.sql).toContain("committedAuditRows");
      expect(artifact.sql.endsWith(";\n")).toBe(true);
    }
  );
  it.each([
    undefined,
    null,
    0,
    -1,
    32828759,
    NaN,
    Infinity,
    {},
    [],
    { caseId: "jamie-32828759" },
    { caseId: "jamie-32828759", amount: 1 },
    "Jamie-32828759",
    " jamie-32828759",
    "jamie-32828759 ",
    "jamie-32828759'; DELETE FROM users; --",
    "unknown",
    "",
  ])("rejects non-allowlisted input %j", input => {
    expect(() => generateMembershipSubscriptionRecordRepair(input)).toThrow(
      TypeError
    );
  });
  it("has no runtime imports, execution, provider access, file writing or environment-dependent behavior", () => {
    expect(source).not.toMatch(/^\s*import\b/m);
    expect(source).not.toMatch(
      /\b(?:fetch|createPool|getDb|getRawDbPool|writeFileSync|execSync|process\.env)\s*\(/
    );
    expect(source).not.toContain("DATABASE_URL");
    expect(
      Object.keys(
        generateMembershipSubscriptionRecordRepair("jamie-32828759")
      ).sort()
    ).toEqual(["caseId", "filename", "sql"]);
  });
  it.each(APPROVED_MEMBERSHIP_REPAIR_CASES)(
    "locks and guards every intended write for %s without schema/procedure or safety overrides",
    caseId => {
      const sql = generateMembershipSubscriptionRecordRepair(
        caseId
      ).sql.replace(/^--.*$/gm, "");
      expect(sql).not.toMatch(
        /\b(?:CREATE|ALTER|DROP|TRUNCATE|DELETE|REPLACE|INSERT\s+IGNORE)\b/i
      );
      expect(sql).not.toMatch(
        /sql_safe_updates|ON DUPLICATE|CALL\s|SET\s+NAMES/i
      );
      expect(sql).toContain("agent_record_merges");
      expect(sql).toContain("paymentExempt = 0");
      expect(sql).toContain("newer.createdAt > target.createdAt");
      expect(sql).toContain("CAST(m.mandateId AS BINARY)");
      expect(sql).toContain("COLLATE utf8mb4_unicode_ci");
      expect(sql).toContain("FOR UPDATE;");
      expect(sql).toContain("@msrr_apply = 1");
      const writes = sql
        .split(/;\s*\n/)
        .map(s => s.trim())
        .filter(s => /^(INSERT|UPDATE)\b/.test(s));
      for (const write of writes) expect(write).toContain("@msrr_apply = 1");
      expect(writes.filter(s => /management_hq_datasets/.test(s))).toHaveLength(
        1
      );
      expect(writes.at(-1)).toMatch(/^INSERT INTO management_hq_datasets/);
      expect(sql).not.toMatch(
        /UPDATE\s+(?:users|agent_crm_profiles|gc_payment_events|agent_record_merges)\b/
      );
    }
  );
  it("Jamie adopts only the supplied subscription and never changes provider cadence or existing account preferences", () => {
    const sql =
      generateMembershipSubscriptionRecordRepair("jamie-32828759").sql;
    expect(sql).toContain("SB01MA6ZVX25E89D2VBA3162STY1");
    expect(sql).toContain("MD01M7K0KMQNZR9EH0TTZT2TRRED");
    expect(sql).toContain("8700,'GBP','2027-01-01',1,NULL");
    expect(sql).toContain("'providerIntervalUnit','monthly'");
    expect(sql.indexOf("INSERT INTO gc_subscriptions")).toBeLessThan(
      sql.indexOf("UPDATE gc_mandates")
    );
    expect(sql).not.toMatch(
      /SET\s+(?:preferredPaymentDay|joiningFeePaidAt|portalStatus|portalAccessApproved|monthlySub)/
    );
    expect(sql).not.toMatch(/UPDATE gc_subscriptions/);
  });
  it("Kamran retains the consumed instant identity and receipt without creating subscription/mandate or setting DD true", () => {
    const sql =
      generateMembershipSubscriptionRecordRepair("kamran-33663294").sql;
    expect(sql).toContain("UPDATE gc_mandates SET status = 'consumed'");
    expect(sql).toContain("MD01MA59TA175PZSJFW21TXTMJ0Y");
    expect(sql).toContain("'joiningPaymentConfirmedPence',69700");
    expect(sql).not.toContain("INSERT INTO gc_subscriptions");
    expect(sql).not.toContain("INSERT INTO gc_mandates");
    expect(sql).not.toContain("UPDATE join_sessions");
    expect(sql).not.toContain("SET ddSubscriptionCreated = 1");
    expect(sql).toContain("Separate BACS authorization required");
  });
});
