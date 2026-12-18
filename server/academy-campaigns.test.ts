import { describe, expect, it, vi } from "vitest";
vi.mock("./db", () => ({
  getRawDbPool: vi.fn(() => {
    throw new Error("Uninjected DB forbidden");
  }),
}));
import {
  createAcademyCampaignService,
  isMissingAcademyCampaignTable,
  parseAcademyCampaignCsv,
  rankCampaignLeaderboard,
  type CampaignPool,
} from "./academy-campaigns";
import {
  ACADEMY_CAMPAIGN_CSV_HEADERS,
  campaignLondonMidnight,
  campaignLondonEndOfDay,
  campaignLondonDate,
  isCampaignDate,
} from "../shared/academy-campaigns";
const header = ACADEMY_CAMPAIGN_CSV_HEADERS.join(",");
const campaign = {
  startDate: "2026-03-01",
  endDate: "2026-11-01",
  status: "draft",
};
const line = "A1,Make a plan,Write notes,,,20,completion,YES,NO,NO";
const csv = `${header}\n${line}\n`;

describe("campaign CSV parser actual behavior", () => {
  it("handles BOM, quoted commas and newlines and inherited dates", () => {
    const preview = parseAcademyCampaignCsv(
      `\uFEFF${header}\r\nA1,"Make a plan, today","First line\nSecond line",,,0,staff_approval,NO,YES,YES\r\n`,
      campaign
    );
    expect(preview.canImport).toBe(true);
    expect(preview.rows[0]).toMatchObject({
      rowNumber: 2,
      status: "new",
      title: "Make a plan, today",
      instructions: "First line\nSecond line",
      releaseDate: campaign.startDate,
      dueDate: campaign.endDate,
      momentumPoints: 0,
      awardOn: "staff_approval",
      noteRequired: false,
      linkRequired: true,
      uploadRequired: true,
    });
  });
  it("returns exact replays as skipped, and rejects changed content without overwrite", () => {
    const old = parseAcademyCampaignCsv(csv, campaign).rows;
    expect(parseAcademyCampaignCsv(csv, campaign, old)).toMatchObject({
      canImport: true,
      newCount: 0,
      skippedCount: 1,
    });
    expect(
      parseAcademyCampaignCsv(
        csv.replace("20,completion", "21,completion"),
        campaign,
        old
      )
    ).toMatchObject({ canImport: false, newCount: 0, skippedCount: 0 });
  });
  it.each([
    ["duplicate file codes", `${header}\n${line}\n${line}`],
    ["extra column", `${header},extra\n${line},x`],
    ["renamed header", csv.replace("action_code", "code")],
    [
      "reordered header",
      csv.replace("action_code,action_title", "action_title,action_code"),
    ],
    ["malformed quoting", `${header}\nA1,"unterminated`],
    ["empty CSV", header],
    ["bad date", csv.replace(",,,20", ",2026-02-30,2026-04-01,20")],
    ["outside campaign", csv.replace(",,,20", ",2026-02-28,2026-04-01,20")],
    ["backwards window", csv.replace(",,,20", ",2026-04-02,2026-04-01,20")],
    ["boolean casing", csv.replace("YES", "yes")],
    ["missing boolean", csv.replace("YES", "")],
    ["missing title", csv.replace("Make a plan", "")],
    ["missing instructions", csv.replace("Write notes", "")],
    ["fractional points", csv.replace("20,completion", "20.1,completion")],
    ["negative points", csv.replace("20,completion", "-1,completion")],
    ["cap invalid", csv.replace("20,completion", "1001,completion")],
    ["missing points", csv.replace("20,completion", ",completion")],
    ["bad award mode", csv.replace("completion", "off")],
    ["formula code", csv.replace("A1,", "=SUM(A1),")],
    ["formula title", csv.replace("Make a plan", "+SUM(A1)")],
    ["formula instructions", csv.replace("Write notes", "=IMPORTXML(A1)")],
    ["dangerous tab", csv.replace("Make a plan", "\tMake a plan")],
    ["NUL", csv.replace("Write notes", "Write\u0000notes")],
    ["lone surrogate", csv.replace("Write notes", "Write\uD800notes")],
  ])("rejects %s", (_label, text) =>
    expect(parseAcademyCampaignCsv(text, campaign).canImport).toBe(false)
  );
  it("allows normal prose, notes, bullets, telephone numbers and 1000 points", () => {
    for (const instructions of [
      "- Write a note",
      "+44 20 1234 5678 is the office",
      "@team please review",
      "We use = to compare values",
    ]) {
      expect(
        parseAcademyCampaignCsv(
          csv
            .replace("Write notes", instructions)
            .replace("20,completion", "1000,completion"),
          campaign
        ).canImport
      ).toBe(true);
    }
  });
  it("enforces 500 rows and 2MiB UTF-8 bytes, not JS character count", () => {
    const many = (n: number) =>
      `${header}\n${Array.from({ length: n }, (_, i) => line.replace("A1,", `A${i},`)).join("\n")}`;
    expect(parseAcademyCampaignCsv(many(500), campaign).rows).toHaveLength(500);
    expect(parseAcademyCampaignCsv(many(501), campaign).canImport).toBe(false);
    expect(
      parseAcademyCampaignCsv(csv + "é".repeat(1048576), campaign).errors
    ).toContain("CSV must be at most 2 MiB of UTF-8.");
  });
  it.each(["published", "archived"])("cannot import %s campaign", status =>
    expect(
      parseAcademyCampaignCsv(csv, { ...campaign, status }).canImport
    ).toBe(false)
  );
});

describe("London action calendars", () => {
  it.each([
    ["2026-03-28", "2026-03-28T00:00:00.000Z", "2026-03-28T23:59:59.000Z"],
    ["2026-03-29", "2026-03-29T00:00:00.000Z", "2026-03-29T22:59:59.000Z"],
    ["2026-03-30", "2026-03-29T23:00:00.000Z", "2026-03-30T22:59:59.000Z"],
    ["2026-10-25", "2026-10-24T23:00:00.000Z", "2026-10-25T23:59:59.000Z"],
    ["2026-10-26", "2026-10-26T00:00:00.000Z", "2026-10-26T23:59:59.000Z"],
  ])("calculates %s using London DST", (day, midnight, deadline) => {
    expect(campaignLondonMidnight(day).toISOString()).toBe(midnight);
    expect(campaignLondonEndOfDay(day).toISOString()).toBe(deadline);
    expect(campaignLondonDate(new Date(midnight))).toBe(day);
  });
  it("does not normalize impossible leap-day/calendar input", () => {
    expect(isCampaignDate("2024-02-29")).toBe(true);
    for (const input of [
      "2026-02-29",
      "2026-04-31",
      "2026-1-01",
      "2026-03-01T00:00Z",
    ]) {
      expect(isCampaignDate(input)).toBe(false);
      expect(() => campaignLondonMidnight(input)).toThrow();
    }
  });
});

describe("rank and old-path behavior", () => {
  it("uses shared ties, deterministic secondary sorting and ranks from full results", () => {
    const ranked = rankCampaignLeaderboard(
      Array.from({ length: 55 }, (_, i) => ({
        agentId: i + 1,
        agentName: i === 0 ? "Zulu" : "Same",
        points: i < 2 ? 10 : 0,
        completedCount: 0,
      }))
    );
    expect(ranked.slice(0, 3).map(r => [r.agentId, r.rank])).toEqual([
      [2, 1],
      [1, 1],
      [3, 3],
    ]);
    expect(ranked.find(r => r.agentId === 55)?.rank).toBe(3);
  });
  const pool = (execute: any) =>
    ({
      execute,
      getConnection: vi.fn(() => {
        throw new Error("No writes allowed");
      }),
    }) as CampaignPool;
  it("no-ops ordinary plans and never queries empty visibility input", async () => {
    const execute = vi.fn(async () => [[], []]);
    const service = createAcademyCampaignService(pool(execute));
    await expect(
      service.assertStandaloneActionPlan(1)
    ).resolves.toBeUndefined();
    await expect(
      service.assertCampaignActionSubmissionAllowed(1, 2)
    ).resolves.toBeUndefined();
    expect(await service.getCampaignPlanVisibility([])).toEqual(new Map());
    expect(execute).toHaveBeenCalledTimes(2);
  });
  it("only exact 1146 errors for the three new tables degrade to no-op", async () => {
    for (const table of [
      "academy_action_campaigns",
      "academy_action_campaign_items",
      "academy_action_campaign_members",
    ]) {
      const missing = {
        errno: 1146,
        sqlMessage: `Table 'test.${table}' doesn't exist`,
      };
      expect(isMissingAcademyCampaignTable(missing)).toBe(true);
      expect(isMissingAcademyCampaignTable({ cause: missing })).toBe(true);
      const service = createAcademyCampaignService(
        pool(
          vi.fn(async () => {
            throw missing;
          })
        )
      );
      await expect(service.getCampaignPlanVisibility([1], 2)).resolves.toEqual(
        new Map()
      );
      await expect(
        service.assertStandaloneActionPlan(1)
      ).resolves.toBeUndefined();
      await expect(
        service.assertCampaignActionSubmissionAllowed(1, 2)
      ).resolves.toBeUndefined();
    }
    for (const failure of [
      { errno: 1146, sqlMessage: "Table 'test.users' doesn't exist" },
      { errno: 1054, message: "Unknown column academy_action_campaigns" },
      { code: "ER_NO_SUCH_TABLE", message: "academy_action_campaign_items" },
      { errno: 1045, message: "Denied academy_action_campaigns" },
    ]) {
      expect(isMissingAcademyCampaignTable(failure)).toBe(false);
      const service = createAcademyCampaignService(
        pool(
          vi.fn(async () => {
            throw failure;
          })
        )
      );
      await expect(service.getCampaignPlanVisibility([1])).rejects.toEqual(
        failure
      );
      await expect(service.assertStandaloneActionPlan(1)).rejects.toEqual(
        failure
      );
      await expect(
        service.assertCampaignActionSubmissionAllowed(1, 2)
      ).rejects.toEqual(failure);
    }
  });
});
