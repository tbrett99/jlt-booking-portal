import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getTableConfig } from "drizzle-orm/mysql-core";
import {
  membershipPaymentFollowups,
  membershipPaymentFollowupHistory,
  membershipPaymentFollowupDigestSettings,
  membershipPaymentFollowupDigestDeliveries,
} from "../drizzle/schema";

const source = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const migration = source("../drizzle/0190_membership_payment_followups.sql");
const tables = [
  membershipPaymentFollowups,
  membershipPaymentFollowupHistory,
  membershipPaymentFollowupDigestSettings,
  membershipPaymentFollowupDigestDeliveries,
];

function tableSql(name: string) {
  const match = migration.match(
    new RegExp("CREATE TABLE `" + name + "` \\(([\\s\\S]*?)\\n\\);")
  );
  if (!match) throw new Error("Missing operational table: " + name);
  return match[1];
}

describe("payment follow-up schema and integration boundaries", () => {
  it("migration creates only the four separate empty operational tables", () => {
    const statements = migration
      .replace(/--[^\n]*/g, "")
      .split(";")
      .map(value => value.trim())
      .filter(Boolean);
    expect(statements).toHaveLength(4);
    expect(
      statements.every(value =>
        value.startsWith("CREATE TABLE `membership_payment_followup")
      )
    ).toBe(true);
    expect(
      statements.some(value =>
        /^\s*(?:INSERT|UPDATE|DELETE|ALTER|DROP|REPLACE)\b/im.test(value)
      )
    ).toBe(false);
    expect(statements.some(value => /IF NOT EXISTS/i.test(value))).toBe(false);
    expect(
      statements.map(value => value.match(/^CREATE TABLE `([^`]+)`/)![1])
    ).toEqual(tables.map(table => getTableConfig(table).name));
  });

  for (const table of tables) {
    const config = getTableConfig(table);
    it(`${config.name} SQL matches every schema column, type and nullability`, () => {
      const sql = tableSql(config.name);
      const columns = Array.from(sql.matchAll(/^  `([^`]+)` ([^\n]+),?$/gm));
      expect(columns.map(match => match[1])).toEqual(
        config.columns.map(column => column.name)
      );
      for (const column of config.columns) {
        const definition = columns.find(match => match[1] === column.name)![2];
        const expectedType =
          column.getSQLType() === "boolean" ? "boolean" : column.getSQLType();
        expect(
          definition.toLowerCase().startsWith(expectedType.toLowerCase())
        ).toBe(true);
        expect(definition.includes("NOT NULL")).toBe(column.notNull);
        if (column.primary)
          expect(sql).toContain("PRIMARY KEY (`" + column.name + "`)");
      }
      for (const index of config.indexes) {
        expect(sql).toContain("`" + index.config.name + "`");
        const names = index.config.columns.map(
          column => "`" + (column as { name: string }).name + "`"
        );
        expect(sql).toContain("(" + names.join(", ") + ")");
        if (index.config.unique)
          expect(sql).toContain("UNIQUE KEY `" + index.config.name + "`");
      }
      expect(config.foreignKeys).toHaveLength(0);
    });
  }

  it("case identity, immutable request replay and daily digest have independent uniqueness", () => {
    expect(membershipPaymentFollowups.userId.primary).toBe(true);
    expect(membershipPaymentFollowupHistory.requestId.isUnique).toBe(true);
    expect(tableSql("membership_payment_followup_history")).toContain(
      "UNIQUE KEY `membership_payment_followup_history_requestId_unique` (`requestId`)"
    );
    expect(tableSql("membership_payment_followup_digest_deliveries")).toContain(
      "UNIQUE KEY `payment_followup_digest_daily_unique` (`digestDate`, `recipientId`, `kind`)"
    );
  });

  it("staff summary scheduling defaults off and is bound to an indexed external task identity", () => {
    expect(membershipPaymentFollowupDigestSettings.enabled.default).toBe(false);
    expect(
      membershipPaymentFollowupDigestSettings.scheduleCronTaskUid.name
    ).toBe("schedule_cron_task_uid");
    expect(
      membershipPaymentFollowupDigestSettings.scheduleCronTaskUid.notNull
    ).toBe(false);
    expect(tableSql("membership_payment_followup_digest_settings")).toContain(
      "KEY `payment_followup_digest_cron_idx` (`schedule_cron_task_uid`)"
    );
  });

  it("payment screen keeps its existing financial table after the chase queue", () => {
    const page = source("../client/src/pages/crm/MembershipPaymentIssues.tsx");
    const queue = page.indexOf("<PaymentFollowupsQueue />");
    const summaries = page.indexOf("<PaymentFollowupDigestControls />");
    expect(queue).toBeGreaterThan(0);
    expect(summaries).toBeGreaterThan(queue);
    expect(page.indexOf("<form", summaries)).toBeGreaterThan(summaries);
    expect(page).toContain("<PaymentControls");
    expect(page).toContain("<FailureNotificationControls");
  });

  it("CRM renders the same history component only in the existing admin membership panel", () => {
    const page = source("../client/src/pages/crm/AgentCrm.tsx");
    expect(page).toMatch(
      /\{isAdmin && <RecordDetailPanel value="payment-followups"[\s\S]*?<PaymentFollowupPanel key=\{agent.id\} userId=\{agent.id\}/
    );
    expect(page.indexOf('value="payment-followups"')).toBeGreaterThan(
      page.indexOf('activeSection === "membership-payments"')
    );
    expect(page).toContain("<DirectDebitTab userId={agent.id}");
  });

  it("mounts the authenticated digest callback before static serving without changing payment recovery", () => {
    const entry = source("./_core/index.ts");
    const mount = entry.indexOf("registerPaymentFollowupDigestRoutes(app);");
    expect(mount).toBeGreaterThan(
      entry.indexOf("registerMembershipPaymentRoutes(app);")
    );
    expect(mount).toBeLessThan(entry.lastIndexOf("serveStatic(app)"));
    expect(source("./_core/systemRouter.ts")).toContain(
      "membershipPaymentFollowups: 1"
    );
  });
});
