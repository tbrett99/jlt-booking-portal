import { afterAll, describe, expect, it, vi } from "vitest";
import type { Pool, RowDataPacket } from "mysql2/promise";

const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("./email", () => ({ sendDirectEmail: mocks.send }));
vi.mock("./imap", () => ({ encryptPassword: vi.fn(), decryptPassword: vi.fn() }));

const enabled = process.env.RUN_CAMPAIGN_SQL_TESTS === "1";
let pool: Pool | undefined;
afterAll(async () => { if (pool) await pool.end(); });

describe.skipIf(!enabled)("campaign reliability: real isolated SQL", () => {
  it("reads both campaign IDs, preserves all 399 recipient failures and serializes one alert per campaign", async () => {
    const dsn = new URL(process.env.DATABASE_URL || "http://invalid.invalid");
    expect(["127.0.0.1", "localhost", "[::1]"]).toContain(dsn.hostname);
    expect(dsn.pathname).toBe("/campaign_reliability_synthetic");
    expect(process.env.RESEND_API_KEY).toBeUndefined();
    expect(process.env.SMTP_PASS).toBeUndefined();
    const db = await import("./db");
    pool = await db.getRawDbPool();
    const [existing] = await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE()");
    expect(Number(existing[0].n)).toBe(0);
    const schemas = [
      "CREATE TABLE email_campaigns (id int PRIMARY KEY, subject varchar(500) NOT NULL, status varchar(32) NOT NULL)",
      "CREATE TABLE email_sends (id int AUTO_INCREMENT PRIMARY KEY, campaignId int, status varchar(32) NOT NULL, failedReason varchar(500), resendMessageId varchar(255), createdAt timestamp DEFAULT CURRENT_TIMESTAMP)",
      "CREATE TABLE users (id int PRIMARY KEY, email varchar(320), name varchar(255), role varchar(32), isActive tinyint, openId varchar(255), loginMethod varchar(32))",
      "CREATE TABLE system_settings (`key` varchar(120) PRIMARY KEY, value text)",
      "CREATE TABLE management_hq_datasets (datasetId varchar(120) PRIMARY KEY, mode enum('sample','live') NOT NULL, ownerUserId int NOT NULL, stateVersion int NOT NULL, state json NOT NULL, updatedAt timestamp(3) DEFAULT CURRENT_TIMESTAMP(3))",
      "CREATE TABLE in_app_notifications (id int AUTO_INCREMENT PRIMARY KEY, userId int NOT NULL, message text NOT NULL, linkUrl varchar(500), isRead boolean DEFAULT false, isUrgent boolean DEFAULT false, createdAt timestamp DEFAULT CURRENT_TIMESTAMP)",
    ];
    for (const statement of schemas) await pool.execute(statement);
    await pool.execute("INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)", [47001, "max@thejltgroup.co.uk", "Synthetic Max", "super_admin", 1, "synthetic-max-human", "password"]);
    await pool.execute("INSERT INTO system_settings VALUES ('notifications_paused', 'false')");
    await pool.execute("INSERT INTO email_campaigns VALUES (150001, 'Synthetic earlier campaign', 'sent'), (150061, 'Synthetic failed campaign', 'sent')");
    const attempts = [
      ...["sent", "delivered", "opened"].map(status => [150001, status, null]),
      ...Array.from({ length: 399 }, () => [150061, "failed", "Campaign not found"]),
    ];
    await pool.query("INSERT INTO email_sends (campaignId,status,failedReason) VALUES ?", [attempts]);
    const [before] = await pool.execute<RowDataPacket[]>("SELECT * FROM email_sends ORDER BY id");
    const { getCampaignDeliverySummaries } = await import("./crm-db");
    const summaries = await getCampaignDeliverySummaries([150001, 150061]);
    expect(summaries.get(150001)).toMatchObject({ accepted: 3, delivered: 2, status: "complete" });
    expect(summaries.get(150061)).toMatchObject({ total: 399, failed: 399, accepted: 0, status: "failed", failureReasons: [{ reason: "Campaign not found", count: 399 }] });
    mocks.send.mockResolvedValue({ success: true, providerMessageId: "synthetic-provider-acceptance" });
    const { runCampaignFailureAlerts, getCampaignFailureAlertStates } = await import("./campaign-failure-alerts");
    await Promise.all([runCampaignFailureAlerts(), runCampaignFailureAlerts()]);
    await runCampaignFailureAlerts();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0]).toMatchObject({ toEmail: "max@thejltgroup.co.uk", idempotencyKey: "campaign-failure-alert-v1/150061" });
    const [bells] = await pool.execute<RowDataPacket[]>("SELECT * FROM in_app_notifications");
    expect(bells).toHaveLength(1);
    expect(bells[0]).toMatchObject({ userId: 47001, isUrgent: 1, linkUrl: "/crm/email-marketing" });
    expect((await getCampaignFailureAlertStates([150061])).get(150061)).toMatchObject({ inAppCreated: true, emailState: "accepted" });
    const [after] = await pool.execute<RowDataPacket[]>("SELECT * FROM email_sends ORDER BY id");
    expect(after).toEqual(before);

    await pool.execute("INSERT INTO email_campaigns VALUES (150062, 'Synthetic second incident', 'sent')");
    await pool.execute("INSERT INTO email_sends (campaignId,status,failedReason) VALUES (150062,'failed','Synthetic provider rejection')");
    mocks.send.mockResolvedValue({ success: false, error: "Synthetic provider rejection" });
    await runCampaignFailureAlerts();
    await runCampaignFailureAlerts();
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect((await getCampaignFailureAlertStates([150062])).get(150062)).toMatchObject({ inAppCreated: true, emailState: "failed" });

    await pool.execute("UPDATE system_settings SET value='true' WHERE `key`='notifications_paused'");
    await pool.execute("INSERT INTO email_campaigns VALUES (150063, 'Synthetic paused incident', 'sent')");
    await pool.execute("INSERT INTO email_sends (campaignId,status,failedReason) VALUES (150063,'failed','Campaign not found')");
    await runCampaignFailureAlerts();
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect((await getCampaignFailureAlertStates([150063])).get(150063)).toMatchObject({ inAppCreated: false, emailState: "failed" });
    await pool.execute("UPDATE system_settings SET value='false' WHERE `key`='notifications_paused'");
    mocks.send.mockResolvedValue({ success: true, providerMessageId: "synthetic-resumed-alert" });
    await runCampaignFailureAlerts();
    await runCampaignFailureAlerts();
    expect(mocks.send).toHaveBeenCalledTimes(3);
    expect((await getCampaignFailureAlertStates([150063])).get(150063)).toMatchObject({ inAppCreated: true, emailState: "accepted" });
    const [finalBells] = await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM in_app_notifications");
    expect(Number(finalBells[0].n)).toBe(3);

    await pool.execute("INSERT INTO email_campaigns VALUES (150064, 'Synthetic accepted but troubled campaign', 'sent')");
    await pool.execute("INSERT INTO email_sends (campaignId,status,failedReason,resendMessageId) VALUES (150064,'bounced','Synthetic bounce','accepted-bounce'), (150064,'complained','Synthetic complaint','accepted-complaint'), (150064,'failed','Email accepted by provider but persistence failed; manual review','accepted-quarantined'), (150065,'failed','Campaign not found',NULL)");
    const trouble = await getCampaignDeliverySummaries([150064, 150065]);
    expect(trouble.get(150064)).toMatchObject({ total: 3, accepted: 3, delivered: 0, failed: 1, bounced: 1, complained: 1, issues: 3, status: "failed" });
    expect(trouble.get(150065)).toMatchObject({ total: 1, failed: 1, accepted: 0, status: "failed" });
    const [incidentSendsBefore] = await pool.execute<RowDataPacket[]>("SELECT * FROM email_sends ORDER BY id");
    await Promise.all([runCampaignFailureAlerts(), runCampaignFailureAlerts()]);
    await runCampaignFailureAlerts();
    expect(mocks.send).toHaveBeenCalledTimes(5);
    const orphanPayload = mocks.send.mock.calls.find(([payload]) => payload.idempotencyKey === "campaign-failure-alert-v1/150065")?.[0];
    expect(orphanPayload?.html).toContain("Campaign metadata unavailable");
    const allAlerts = await getCampaignFailureAlertStates([150064, 150065]);
    expect(allAlerts.get(150064)?.emailState).toBe("accepted");
    expect(allAlerts.get(150065)?.emailState).toBe("accepted");
    const [incidentSendsAfter] = await pool.execute<RowDataPacket[]>("SELECT * FROM email_sends ORDER BY id");
    expect(incidentSendsAfter).toEqual(incidentSendsBefore);
    const [campaigns] = await pool.execute<RowDataPacket[]>("SELECT id,status FROM email_campaigns ORDER BY id");
    expect(campaigns.every(c => c.status === "sent")).toBe(true); // The alert monitor never edits campaigns.
  }, 30000);
});
