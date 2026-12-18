import { TRPCError } from "@trpc/server";
import { parse } from "csv-parse/sync";
import { getRawDbPool } from "./db";
import {
  READ_ONLY_PORTAL_EMAIL,
  isReadOnlyPortalAccount,
} from "./read-only-identity";
import {
  ACADEMY_CAMPAIGN_CSV_HEADERS,
  ACADEMY_CAMPAIGN_MAX_CSV_BYTES,
  ACADEMY_CAMPAIGN_MAX_ROWS,
  campaignLondonDate,
  campaignLondonMidnight,
  campaignLondonEndOfDay,
  isCampaignDate,
  type CampaignImportRow,
  type CampaignImportPreview,
  type PreviewRow,
  type CampaignSummary,
  type CampaignDetail,
  type CampaignLeaderboardEntry,
  type CampaignSaveInput,
} from "../shared/academy-campaigns";

/** Injectable raw SQL boundary; no global pool/provider access when supplied. */
export interface CampaignSql {
  execute(sql: string, values?: any[]): Promise<any>;
}
export interface CampaignConnection extends CampaignSql {
  beginTransaction(): Promise<any>;
  commit(): Promise<any>;
  rollback(): Promise<any>;
  release(): void;
}
export interface CampaignPool extends CampaignSql {
  getConnection(): Promise<CampaignConnection>;
}
type CampaignRecord = {
  id: number;
  title: string;
  description: string;
  startsAt: Date | string;
  endsAt: Date | string;
  status: "draft" | "published" | "archived";
};
type ItemRecord = {
  id: number;
  planId: number;
  actionCode: string;
  title: string;
  instructions: string;
  publishAt: Date | string;
  dueAt: Date | string;
  status: string;
  momentumPoints: number;
  momentumAwardMode: string;
  requiresNote: any;
  requiresUrl: any;
  requiresUpload: any;
};
const fail = (
  message: string,
  code: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" = "BAD_REQUEST"
): never => {
  throw new TRPCError({ code, message });
};
const asDate = (v: Date | string): Date =>
  v instanceof Date
    ? v
    : new Date(v.includes("T") ? v : `${v.replace(" ", "T")}Z`);
const sqlDate = (v: Date): string =>
  v.toISOString().slice(0, 19).replace("T", " ");
const bool = (v: any): boolean => v === true || v === 1 || v === "1";
const placeholders = (ids: number[]) => ids.map(() => "?").join(",");
// Existing raw pool uses mysql2's local-time Date decoding. Read timestamp
// fields as strings to preserve the Portal's UTC storage convention across TZs.
const dateColumn = (column: string, alias: string) =>
  `DATE_FORMAT(${column}, '%Y-%m-%dT%H:%i:%s.000Z') AS ${alias}`;
const campaignColumns = `id, title, description, ${dateColumn("startsAt", "startsAt")}, ${dateColumn("endsAt", "endsAt")}, status`;
async function rows<T>(
  db: CampaignSql,
  sql: string,
  values: any[] = []
): Promise<T[]> {
  const [result] = await db.execute(sql, values);
  return result as T[];
}

/** Restrictive human eligibility, including revoked business employees and merged archives. */
export const CAMPAIGN_ELIGIBLE_AGENT_SQL = `u.id > 0 AND u.role = 'agent' AND u.isActive = 1
  AND u.portalStatus = 'active' AND u.mustChangePassword = 0
  AND (u.email IS NULL OR LOWER(TRIM(u.email)) <> ?)
  AND NOT EXISTS (SELECT 1 FROM agent_record_merges ar WHERE ar.sourceUserId = u.id)
  AND NOT EXISTS (SELECT 1 FROM business_staff_memberships bs WHERE bs.staffUserId = u.id)
  AND NOT EXISTS (SELECT 1 FROM staff_role_assignments sr WHERE sr.userId = u.id AND sr.isActive = 1)
  AND NOT EXISTS (SELECT 1 FROM agent_crm_profiles cp WHERE cp.userId = u.id
    AND cp.agentStatus IS NOT NULL AND TRIM(cp.agentStatus) <> '' AND LOWER(TRIM(cp.agentStatus)) <> 'active')`;

/** Only an exact missing *new campaign table* (1146) is rolling-deploy safe. */
export function isMissingAcademyCampaignTable(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const e = current as {
      errno?: number;
      message?: string;
      sqlMessage?: string;
      cause?: unknown;
    };
    if (
      e.errno === 1146 &&
      /\bacademy_action_campaign(?:s|_items|_members)\b/.test(
        e.sqlMessage ?? e.message ?? ""
      )
    )
      return true;
    current = e.cause;
  }
  return false;
}

function spreadsheetFormula(value: string, strict: boolean): boolean {
  if (/^[\t\r]/.test(value) || /\u0000/.test(value)) return true;
  const trimmed = value.trimStart();
  if (strict) return /^[=+@-]/.test(trimmed);
  // Plain prose, bullets and international telephone numbers are not formulas.
  return (
    /^=/.test(trimmed) ||
    /^@\s*[A-Za-z_][\w.]*\s*\(/.test(trimmed) ||
    /^[+-]\s*(?:[A-Za-z_][\w.]*\s*\(|\d+(?:\.\d+)?\s*[+*/^]|cmd\b|\|)/i.test(
      trimmed
    )
  );
}
export function campaignItemImportRow(item: ItemRecord): CampaignImportRow {
  return {
    actionCode: item.actionCode,
    title: item.title,
    instructions: item.instructions,
    releaseDate: campaignLondonDate(asDate(item.publishAt)),
    dueDate: campaignLondonDate(asDate(item.dueAt)),
    momentumPoints: Number(item.momentumPoints),
    awardOn:
      item.momentumAwardMode === "reviewed_completion"
        ? "staff_approval"
        : "completion",
    noteRequired: bool(item.requiresNote),
    linkRequired: bool(item.requiresUrl),
    uploadRequired: bool(item.requiresUpload),
  };
}
const canonical = (row: CampaignImportRow) =>
  JSON.stringify([
    row.actionCode,
    row.title,
    row.instructions,
    row.releaseDate,
    row.dueDate,
    row.momentumPoints,
    row.awardOn,
    row.noteRequired,
    row.linkRequired,
    row.uploadRequired,
  ]);

/** Shared by preview and commit; preview is never accepted as commit authority. */
export function parseAcademyCampaignCsv(
  csvText: string,
  campaign: { startDate: string; endDate: string; status?: string },
  existing: CampaignImportRow[] = []
): CampaignImportPreview {
  const errors: string[] = [];
  const resultRows: PreviewRow[] = [];
  const result = (): CampaignImportPreview => ({
    rows: resultRows,
    errors,
    canImport: errors.length === 0 && resultRows.length > 0,
    newCount: resultRows.filter(
      r => r.duplicateStatus === "new" && !r.errors.length
    ).length,
    skippedCount: resultRows.filter(
      r => r.duplicateStatus === "skipped" && !r.errors.length
    ).length,
  });
  if (campaign.status && campaign.status !== "draft")
    errors.push("Only draft campaigns accept CSV imports.");
  if (
    !isCampaignDate(campaign.startDate) ||
    !isCampaignDate(campaign.endDate) ||
    campaign.startDate > campaign.endDate
  ) {
    errors.push("Campaign dates are invalid.");
    return result();
  }
  if (Buffer.byteLength(csvText, "utf8") > ACADEMY_CAMPAIGN_MAX_CSV_BYTES) {
    errors.push("CSV must be at most 2 MiB of UTF-8.");
    return result();
  }
  if (
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\u0000/.test(
      csvText
    )
  ) {
    errors.push("CSV must contain valid UTF-8 text without NUL characters.");
    return result();
  }
  let records: string[][];
  try {
    records = parse(csvText, {
      bom: true,
      skip_empty_lines: true,
      relax_column_count: false,
      max_record_size: ACADEMY_CAMPAIGN_MAX_CSV_BYTES,
    });
  } catch {
    errors.push("Invalid CSV: check quoting and the exact number of columns.");
    return result();
  }
  const header = records.shift();
  if (
    !header ||
    header.length !== ACADEMY_CAMPAIGN_CSV_HEADERS.length ||
    header.some((v, i) => v !== ACADEMY_CAMPAIGN_CSV_HEADERS[i])
  ) {
    errors.push(
      `CSV headers must be exactly: ${ACADEMY_CAMPAIGN_CSV_HEADERS.join(",")}`
    );
    return result();
  }
  if (!records.length) {
    errors.push("CSV must contain at least one action.");
    return result();
  }
  if (records.length > ACADEMY_CAMPAIGN_MAX_ROWS) {
    errors.push("CSV must contain at most 500 actions.");
    return result();
  }
  const codes = new Set<string>();
  const previous = new Map(existing.map(r => [r.actionCode, r]));
  for (let index = 0; index < records.length; index++) {
    const cells = records[index];
    const rowErrors: string[] = [];
    const error = (s: string) => rowErrors.push(s);
    const [
      rawCode,
      rawTitle,
      rawInstructions,
      release,
      deadline,
      points,
      award,
      note,
      link,
      upload,
    ] = cells;
    const actionCode = rawCode.trim(),
      title = rawTitle.trim(),
      instructions = rawInstructions.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(actionCode))
      error(
        "action_code must be 1–100 letters, numbers, dots, underscores or hyphens, starting with a letter/number."
      );
    if (!title || title.length > 255)
      error("action_title is required and must be at most 255 characters.");
    if (!instructions || Buffer.byteLength(instructions, "utf8") > 60_000)
      error("instructions are required and must be at most 60000 UTF-8 bytes.");
    if (
      spreadsheetFormula(rawCode, true) ||
      spreadsheetFormula(rawTitle, true) ||
      spreadsheetFormula(rawInstructions, false)
    )
      error(
        "Spreadsheet formulas or dangerous leading characters are not allowed."
      );
    if (codes.has(actionCode)) error("Duplicate action_code in this CSV.");
    codes.add(actionCode);
    const releaseDate = release.trim() || campaign.startDate,
      dueDate = deadline.trim() || campaign.endDate;
    if (!isCampaignDate(releaseDate) || !isCampaignDate(dueDate))
      error("release_date and due_date must be valid YYYY-MM-DD dates.");
    else if (
      releaseDate < campaign.startDate ||
      dueDate > campaign.endDate ||
      releaseDate > campaign.endDate ||
      dueDate < campaign.startDate ||
      dueDate < releaseDate
    )
      error(
        "Action dates must be within the campaign, with due_date on or after release_date."
      );
    if (!/^\d+$/.test(points.trim()) || Number(points) > 1000)
      error("momentum_points must be an integer from 0 to 1000.");
    if (award !== "completion" && award !== "staff_approval")
      error("award_on must be completion or staff_approval.");
    for (const [name, value] of [
      ["note_required", note],
      ["link_required", link],
      ["upload_required", upload],
    ]) {
      if (value !== "YES" && value !== "NO")
        error(`${name} must be YES or NO.`);
    }
    const parsed: CampaignImportRow = {
      actionCode,
      title,
      instructions,
      releaseDate,
      dueDate,
      momentumPoints: /^\d+$/.test(points.trim()) ? Number(points) : 0,
      awardOn: award === "staff_approval" ? "staff_approval" : "completion",
      noteRequired: note === "YES",
      linkRequired: link === "YES",
      uploadRequired: upload === "YES",
    };
    const old = previous.get(actionCode);
    const duplicateStatus = !old
      ? "new"
      : canonical(old) === canonical(parsed)
        ? "skipped"
        : "conflict";
    if (duplicateStatus === "conflict")
      error(
        "Existing action_code has different content; actions are never overwritten."
      );
    resultRows.push({
      ...parsed,
      rowNumber: index + 2,
      duplicateStatus,
      status: duplicateStatus === "skipped" ? "skipped" : "new",
      errors: rowErrors,
    });
    errors.push(...rowErrors.map(s => `Row ${index + 2}: ${s}`));
  }
  return result();
}

export function rankCampaignLeaderboard(
  input: Omit<CampaignLeaderboardEntry, "rank">[]
): CampaignLeaderboardEntry[] {
  const sorted = [...input].sort(
    (a, b) =>
      b.points - a.points ||
      a.agentName.localeCompare(b.agentName, "en-GB") ||
      a.agentId - b.agentId
  );
  let rank = 0;
  return sorted.map((row, i) => {
    if (i === 0 || row.points !== sorted[i - 1].points) rank = i + 1;
    return { ...row, rank };
  });
}

export function createAcademyCampaignService(
  pool: CampaignPool,
  clock: () => Date = () => new Date()
) {
  async function transaction<T>(
    fn: (db: CampaignConnection) => Promise<T>
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const db = await pool.getConnection();
      try {
        await db.beginTransaction();
        const result = await fn(db);
        await db.commit();
        return result;
      } catch (e) {
        await db.rollback();
        const errno = (e as { errno?: number }).errno;
        if (attempt >= 2 || (errno !== 1213 && errno !== 1205)) throw e;
      } finally {
        db.release();
      }
    }
  }
  async function requireAccount(
    db: CampaignSql,
    id: number,
    kind: "admin" | "agent",
    lock = false
  ) {
    if (!Number.isSafeInteger(id) || id <= 0)
      fail("An active human account is required.", "FORBIDDEN");
    const [user] = await rows<any>(
      db,
      `SELECT id, openId, role, isActive, portalStatus, email, mustChangePassword FROM users WHERE id = ?${lock ? " FOR UPDATE" : ""}`,
      [id]
    );
    if (
      !user ||
      !bool(user.isActive) ||
      user.portalStatus !== "active" ||
      isReadOnlyPortalAccount(user)
    )
      fail("An active account is required.", "FORBIDDEN");
    if (kind === "admin") {
      if (!["admin", "super_admin"].includes(user.role))
        fail("Full admin access required.", "FORBIDDEN");
    } else {
      const eligible = await rows<any>(
        db,
        `SELECT u.id FROM users u WHERE u.id = ? AND ${CAMPAIGN_ELIGIBLE_AGENT_SQL}`,
        [id, READ_ONLY_PORTAL_EMAIL]
      );
      if (!eligible.length)
        fail("Only active independent agents can join campaigns.", "FORBIDDEN");
    }
    return user;
  }
  async function getCampaign(
    db: CampaignSql,
    id: number,
    lock = false
  ): Promise<CampaignRecord> {
    const [campaign] = await rows<CampaignRecord>(
      db,
      `SELECT ${campaignColumns} FROM academy_action_campaigns WHERE id = ?${lock ? " FOR UPDATE" : ""}`,
      [id]
    );
    if (!campaign) fail("Campaign not found.", "NOT_FOUND");
    return campaign;
  }
  const dates = (c: CampaignRecord) => ({
    startDate: campaignLondonDate(asDate(c.startsAt)),
    endDate: campaignLondonDate(asDate(c.endsAt)),
    status: c.status,
  });
  const draft = (c: CampaignRecord) => {
    if (c.status !== "draft")
      fail(
        "Published or archived campaign configuration is frozen.",
        "CONFLICT"
      );
  };
  async function items(
    db: CampaignSql,
    campaignId: number
  ): Promise<ItemRecord[]> {
    return rows<ItemRecord>(
      db,
      `SELECT i.planId, i.actionCode, p.id, p.title, p.instructions, ${dateColumn("p.publishAt", "publishAt")}, ${dateColumn("p.dueAt", "dueAt")},
      p.status, p.momentumPoints, p.momentumAwardMode, p.requiresNote, p.requiresUrl, p.requiresUpload
      FROM academy_action_campaign_items i INNER JOIN academy_action_plans p ON p.id = i.planId
      WHERE i.campaignId = ? ORDER BY i.id`,
      [campaignId]
    );
  }
  async function preview(
    db: CampaignSql,
    campaign: CampaignRecord,
    csvText: string
  ) {
    return parseAcademyCampaignCsv(
      csvText,
      dates(campaign),
      (await items(db, campaign.id)).map(campaignItemImportRow)
    );
  }
  async function leaderboard(
    db: CampaignSql,
    campaignId: number
  ): Promise<CampaignLeaderboardEntry[]> {
    // Aggregate completed actions independently from the ledger. A capped/disabled
    // award still counts as a completion, and ledger joins can never inflate counts.
    const aggregate = await rows<any>(
      db,
      `SELECT u.id AS agentId, COALESCE(NULLIF(TRIM(u.name), ''), 'JLT agent') AS agentName,
      COALESCE(done.completedCount, 0) AS completedCount, COALESCE(earned.points, 0) AS points
      FROM academy_action_campaign_members m INNER JOIN users u ON u.id = m.agentId
      LEFT JOIN (
        SELECT a.agentId, COUNT(DISTINCT a.id) AS completedCount
        FROM academy_action_assignments a
        INNER JOIN academy_action_campaign_items i ON i.planId = a.planId AND i.campaignId = ?
        INNER JOIN academy_action_campaigns c ON c.id = i.campaignId
        INNER JOIN academy_action_plans p ON p.id = i.planId
        INNER JOIN academy_action_campaign_members own ON own.campaignId = i.campaignId AND own.agentId = a.agentId
        WHERE a.status = 'completed' AND a.submittedAt >= c.startsAt AND a.submittedAt <= c.endsAt
          AND a.submittedAt >= p.publishAt AND a.submittedAt <= p.dueAt AND a.submittedAt >= own.joinedAt
        GROUP BY a.agentId
      ) done ON done.agentId = u.id
      LEFT JOIN (
        SELECT l.agentId, SUM(l.points) AS points FROM momentum_ledger l
        INNER JOIN academy_action_assignments a ON a.id = l.sourceId AND a.agentId = l.agentId AND a.status = 'completed'
        INNER JOIN academy_action_campaign_items i ON i.planId = a.planId AND i.campaignId = ?
        INNER JOIN academy_action_campaigns c ON c.id = i.campaignId
        INNER JOIN academy_action_plans p ON p.id = i.planId
        INNER JOIN academy_action_campaign_members own ON own.campaignId = i.campaignId AND own.agentId = l.agentId
        WHERE l.ruleKey = 'accountability_action' AND l.sourceType = 'academy_action_assignment'
          AND l.status = 'awarded' AND l.reversedAt IS NULL
          AND a.submittedAt >= c.startsAt AND a.submittedAt <= c.endsAt
          AND a.submittedAt >= p.publishAt AND a.submittedAt <= p.dueAt AND a.submittedAt >= own.joinedAt
        GROUP BY l.agentId
      ) earned ON earned.agentId = u.id
      WHERE m.campaignId = ? AND ${CAMPAIGN_ELIGIBLE_AGENT_SQL}`,
      [campaignId, campaignId, campaignId, READ_ONLY_PORTAL_EMAIL]
    );
    return rankCampaignLeaderboard(
      aggregate.map(r => ({
        agentId: Number(r.agentId),
        agentName: r.agentName,
        points: Number(r.points),
        completedCount: Number(r.completedCount),
      }))
    );
  }
  async function summary(
    db: CampaignSql,
    campaign: CampaignRecord,
    agentId?: number,
    board?: CampaignLeaderboardEntry[]
  ): Promise<CampaignSummary> {
    const [counts] = await rows<any>(
      db,
      `SELECT
      (SELECT COUNT(*) FROM academy_action_campaign_items WHERE campaignId = ?) AS actionCount,
      (SELECT COUNT(*) FROM academy_action_campaign_members m INNER JOIN users u ON u.id = m.agentId WHERE m.campaignId = ? AND ${CAMPAIGN_ELIGIBLE_AGENT_SQL}) AS participantCount,
      (SELECT COUNT(*) FROM academy_action_campaign_members WHERE campaignId = ? AND agentId = ?) AS joined`,
      [
        campaign.id,
        campaign.id,
        READ_ONLY_PORTAL_EMAIL,
        campaign.id,
        agentId ?? 0,
      ]
    );
    const own = agentId
      ? (board ?? (await leaderboard(db, campaign.id))).find(
          r => r.agentId === agentId
        )
      : undefined;
    return {
      id: Number(campaign.id),
      title: campaign.title,
      description: campaign.description,
      ...dates(campaign),
      actionCount: Number(counts.actionCount),
      participantCount: Number(counts.participantCount),
      joined: Number(counts.joined) > 0,
      completedCount: own?.completedCount ?? 0,
      points: own?.points ?? 0,
    };
  }
  async function detail(
    db: CampaignSql,
    campaign: CampaignRecord,
    agentId?: number
  ): Promise<CampaignDetail> {
    const board = await leaderboard(db, campaign.id);
    const plans = await items(db, campaign.id);
    // Never select anyone else's assignments, evidence, emails or review feedback.
    const assignments = agentId
      ? await rows<any>(
          db,
          `SELECT a.id, a.planId, a.status FROM academy_action_assignments a
      INNER JOIN academy_action_campaign_items i ON i.planId = a.planId
      INNER JOIN academy_action_campaign_members m ON m.campaignId = i.campaignId AND m.agentId = a.agentId
      WHERE i.campaignId = ? AND a.agentId = ?`,
          [campaign.id, agentId]
        )
      : [];
    const byPlan = new Map(assignments.map(a => [Number(a.planId), a]));
    const now = clock().getTime();
    return {
      ...(await summary(db, campaign, agentId, board)),
      actions: plans.map(p => ({
        ...campaignItemImportRow(p),
        planId: Number(p.planId),
        status: byPlan.get(Number(p.planId))?.status ?? null,
        assignmentId: byPlan.get(Number(p.planId))?.id ?? null,
        released:
          campaign.status === "published" &&
          p.status === "published" &&
          now >= asDate(p.publishAt).getTime(),
      })),
      leaderboard: board.slice(0, 50),
      myRank: board.find(r => r.agentId === agentId)?.rank ?? null,
    };
  }
  return {
    async listAdmin(actorId: number): Promise<CampaignSummary[]> {
      await requireAccount(pool, actorId, "admin");
      const campaigns = await rows<CampaignRecord>(
        pool,
        `SELECT ${campaignColumns} FROM academy_action_campaigns ORDER BY id DESC`
      );
      return Promise.all(campaigns.map(c => summary(pool, c)));
    },
    async getAdmin(
      actorId: number,
      campaignId: number
    ): Promise<CampaignDetail> {
      await requireAccount(pool, actorId, "admin");
      return detail(pool, await getCampaign(pool, campaignId));
    },
    async save(
      actorId: number,
      input: CampaignSaveInput
    ): Promise<{ id: number }> {
      const title = input.title.trim(),
        description = input.description.trim();
      if (
        !title ||
        title.length > 255 ||
        Buffer.byteLength(description, "utf8") > 60_000 ||
        spreadsheetFormula(title, true)
      )
        fail(
          "A safe campaign title (1–255 characters) and description (at most 60000 UTF-8 bytes) are required."
        );
      if (
        !isCampaignDate(input.startDate) ||
        !isCampaignDate(input.endDate) ||
        input.startDate > input.endDate
      )
        fail("Use valid campaign dates, with end on or after start.");
      const start = campaignLondonMidnight(input.startDate),
        end = campaignLondonEndOfDay(input.endDate);
      return transaction(async db => {
        const campaign = input.id
          ? await getCampaign(db, input.id, true)
          : undefined;
        await requireAccount(db, actorId, "admin", true);
        if (campaign) {
          draft(campaign);
          // Inherited action dates have already become durable. Date changes cannot
          // silently move them or leave them outside the newly configured window.
          const invalid = await rows<any>(
            db,
            `SELECT p.id FROM academy_action_plans p INNER JOIN academy_action_campaign_items i ON i.planId = p.id
            WHERE i.campaignId = ? AND (p.publishAt < ? OR p.dueAt > ?) LIMIT 1`,
            [campaign.id, sqlDate(start), sqlDate(end)]
          );
          if (invalid.length)
            fail(
              "Campaign dates cannot exclude existing actions. Create a new campaign instead."
            );
          await db.execute(
            "UPDATE academy_action_campaigns SET title = ?, description = ?, startsAt = ?, endsAt = ?, updatedById = ? WHERE id = ?",
            [
              title,
              description,
              sqlDate(start),
              sqlDate(end),
              actorId,
              campaign.id,
            ]
          );
          return { id: Number(campaign.id) };
        }
        const [insert] = await db.execute(
          "INSERT INTO academy_action_campaigns (title, description, startsAt, endsAt, createdById, updatedById) VALUES (?, ?, ?, ?, ?, ?)",
          [title, description, sqlDate(start), sqlDate(end), actorId, actorId]
        );
        return { id: Number(insert.insertId) };
      });
    },
    async previewImport(
      actorId: number,
      campaignId: number,
      csvText: string
    ): Promise<CampaignImportPreview> {
      await requireAccount(pool, actorId, "admin");
      return preview(pool, await getCampaign(pool, campaignId), csvText);
    },
    async importCsv(
      actorId: number,
      campaignId: number,
      csvText: string
    ): Promise<{ created: number; skipped: number }> {
      return transaction(async db => {
        const campaign = await getCampaign(db, campaignId, true);
        await requireAccount(db, actorId, "admin", true);
        draft(campaign);
        const checked = await preview(db, campaign, csvText);
        if (!checked.canImport) fail(checked.errors.join("\n"));
        let created = 0;
        for (const row of checked.rows) {
          if (row.duplicateStatus === "skipped") continue;
          const [insert] = await db.execute(
            `INSERT INTO academy_action_plans
            (title, instructions, actionType, audience, assignmentTrigger, status, publishAt, dueAt,
             courseId, courseWeek, requiresNote, requiresUrl, requiresUpload, staffReviewRequired,
             momentumAwardMode, momentumPoints, createdById, updatedById)
            VALUES (?, ?, 'ad_hoc', 'selected_agents', 'immediate', 'draft', ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              row.title,
              row.instructions,
              sqlDate(campaignLondonMidnight(row.releaseDate)),
              sqlDate(campaignLondonEndOfDay(row.dueDate)),
              row.noteRequired,
              row.linkRequired,
              row.uploadRequired,
              row.awardOn === "staff_approval",
              row.awardOn === "staff_approval"
                ? "reviewed_completion"
                : "self_declared_completion",
              row.momentumPoints,
              actorId,
              actorId,
            ]
          );
          await db.execute(
            "INSERT INTO academy_action_campaign_items (campaignId, actionCode, planId) VALUES (?, ?, ?)",
            [campaignId, row.actionCode, insert.insertId]
          );
          created++;
        }
        return { created, skipped: checked.skippedCount };
      });
    },
    async publish(
      actorId: number,
      campaignId: number
    ): Promise<{ success: true }> {
      return transaction(async db => {
        const campaign = await getCampaign(db, campaignId, true);
        await requireAccount(db, actorId, "admin", true);
        if (campaign.status === "published") return { success: true };
        draft(campaign);
        const plans = await items(db, campaignId);
        if (!plans.length)
          fail("Import at least one action before publishing.");
        if (
          plans.some(
            p =>
              p.status !== "draft" ||
              asDate(p.publishAt) < asDate(campaign.startsAt) ||
              asDate(p.dueAt) > asDate(campaign.endsAt) ||
              asDate(p.dueAt) < asDate(p.publishAt)
          )
        )
          fail("Campaign actions are invalid or no longer draft.");
        await db.execute(
          `UPDATE academy_action_plans p INNER JOIN academy_action_campaign_items i ON i.planId = p.id
          SET p.status = 'published', p.publishedById = ?, p.publishedAt = ?, p.updatedById = ? WHERE i.campaignId = ?`,
          [actorId, sqlDate(clock()), actorId, campaignId]
        );
        await db.execute(
          "UPDATE academy_action_campaigns SET status = 'published', updatedById = ? WHERE id = ?",
          [actorId, campaignId]
        );
        // Deliberately no target/assignment, points, email or notification writes.
        return { success: true };
      });
    },
    async archive(
      actorId: number,
      campaignId: number
    ): Promise<{ success: true }> {
      return transaction(async db => {
        await getCampaign(db, campaignId, true);
        await requireAccount(db, actorId, "admin", true);
        await db.execute(
          "UPDATE academy_action_campaigns SET status = 'archived', updatedById = ? WHERE id = ?",
          [actorId, campaignId]
        );
        await db.execute(
          `UPDATE academy_action_plans p INNER JOIN academy_action_campaign_items i ON i.planId = p.id SET p.status = 'archived', p.updatedById = ? WHERE i.campaignId = ?`,
          [actorId, campaignId]
        );
        return { success: true };
      });
    },
    async listForAgent(agentId: number): Promise<CampaignSummary[]> {
      await requireAccount(pool, agentId, "agent");
      const campaigns = await rows<CampaignRecord>(
        pool,
        `SELECT ${campaignColumns} FROM academy_action_campaigns WHERE status = 'published' ORDER BY startsAt DESC, id DESC`
      );
      return Promise.all(campaigns.map(c => summary(pool, c, agentId)));
    },
    async getForAgent(
      agentId: number,
      campaignId: number
    ): Promise<CampaignDetail> {
      await requireAccount(pool, agentId, "agent");
      const campaign = await getCampaign(pool, campaignId);
      if (campaign.status !== "published")
        fail("Campaign not found.", "NOT_FOUND");
      return detail(pool, campaign, agentId);
    },
    async join(
      agentId: number,
      campaignId: number,
      expectedOpenId?: string
    ): Promise<{ joined: true; createdAssignments: number }> {
      return transaction(async db => {
        const campaign = await getCampaign(db, campaignId, true);
        const account = await requireAccount(db, agentId, "agent", true);
        if (expectedOpenId !== undefined && account.openId !== expectedOpenId)
          fail("Sign in to your own account to join campaigns.", "FORBIDDEN");
        const now = clock();
        if (
          campaign.status !== "published" ||
          now.getTime() > asDate(campaign.endsAt).getTime() + 999
        )
          fail("This campaign is not open for joining.", "FORBIDDEN");
        await db.execute(
          "INSERT IGNORE INTO academy_action_campaign_members (campaignId, agentId, joinedAt) VALUES (?, ?, ?)",
          [campaignId, agentId, sqlDate(now)]
        );
        const [insert] = await db.execute(
          `INSERT IGNORE INTO academy_action_assignments (planId, agentId, dueAt)
          SELECT p.id, ?, p.dueAt FROM academy_action_campaign_items i INNER JOIN academy_action_plans p ON p.id = i.planId
          WHERE i.campaignId = ? AND p.status = 'published'`,
          [agentId, campaignId]
        );
        return {
          joined: true,
          createdAssignments: Number(insert.affectedRows ?? 0),
        };
      });
    },
    async getCampaignPlanVisibility(
      planIds: number[],
      agentId?: number,
      now = clock()
    ): Promise<Map<number, { campaignId: number; visible: boolean }>> {
      if (!planIds.length) return new Map();
      try {
        const records = await rows<any>(
          pool,
          `SELECT i.planId, i.campaignId, c.status AS campaignStatus, p.status AS planStatus, ${dateColumn("p.publishAt", "publishAt")},
          EXISTS (SELECT 1 FROM academy_action_campaign_members m WHERE m.campaignId = i.campaignId AND m.agentId = ?) AS joined
          FROM academy_action_campaign_items i INNER JOIN academy_action_campaigns c ON c.id = i.campaignId
          INNER JOIN academy_action_plans p ON p.id = i.planId WHERE i.planId IN (${placeholders(planIds)})`,
          [agentId ?? 0, ...planIds]
        );
        return new Map(
          records.map(r => [
            Number(r.planId),
            {
              campaignId: Number(r.campaignId),
              visible:
                r.campaignStatus === "published" &&
                r.planStatus === "published" &&
                now >= asDate(r.publishAt) &&
                (agentId === undefined || bool(r.joined)),
            },
          ])
        );
      } catch (e) {
        if (isMissingAcademyCampaignTable(e)) return new Map();
        throw e;
      }
    },
    async assertCampaignActionSubmissionAllowed(
      planId: number,
      agentId: number,
      now = clock()
    ): Promise<void> {
      let found: any[];
      try {
        found = await rows<any>(
          pool,
          `SELECT i.campaignId, c.status AS campaignStatus, ${dateColumn("c.startsAt", "startsAt")}, ${dateColumn("c.endsAt", "endsAt")},
          p.status AS planStatus, ${dateColumn("p.publishAt", "publishAt")}, ${dateColumn("p.dueAt", "dueAt")},
          EXISTS (SELECT 1 FROM academy_action_campaign_members m WHERE m.campaignId = i.campaignId AND m.agentId = ?) AS joined
          FROM academy_action_campaign_items i INNER JOIN academy_action_campaigns c ON c.id = i.campaignId
          INNER JOIN academy_action_plans p ON p.id = i.planId WHERE i.planId = ?`,
          [agentId, planId]
        );
      } catch (e) {
        if (isMissingAcademyCampaignTable(e)) return;
        throw e;
      }
      if (!found.length) return;
      const row = found[0];
      if (
        row.campaignStatus !== "published" ||
        row.planStatus !== "published" ||
        !bool(row.joined)
      )
        fail(
          "Join this published campaign before submitting its actions.",
          "FORBIDDEN"
        );
      await requireAccount(pool, agentId, "agent");
      if (now < asDate(row.publishAt) || now < asDate(row.startsAt))
        fail("This campaign action has not been released yet.", "FORBIDDEN");
      if (
        now.getTime() > asDate(row.dueAt).getTime() + 999 ||
        now.getTime() > asDate(row.endsAt).getTime() + 999
      )
        fail(
          "This campaign action's submission deadline has passed.",
          "FORBIDDEN"
        );
    },
    async assertStandaloneActionPlan(planId: number): Promise<void> {
      try {
        const found = await rows<any>(
          pool,
          "SELECT campaignId FROM academy_action_campaign_items WHERE planId = ? LIMIT 1",
          [planId]
        );
        if (found.length)
          fail(
            "Use campaign management to change, publish, archive or remind campaign actions.",
            "FORBIDDEN"
          );
      } catch (e) {
        if (isMissingAcademyCampaignTable(e)) return;
        throw e;
      }
    },
  };
}
export async function getAcademyCampaignService() {
  return createAcademyCampaignService(await getRawDbPool());
}
export async function getCampaignPlanVisibility(
  planIds: number[],
  agentId?: number,
  now?: Date
) {
  return (await getAcademyCampaignService()).getCampaignPlanVisibility(
    planIds,
    agentId,
    now
  );
}
export async function assertCampaignActionSubmissionAllowed(
  planId: number,
  agentId: number,
  now?: Date
) {
  return (
    await getAcademyCampaignService()
  ).assertCampaignActionSubmissionAllowed(planId, agentId, now);
}
export async function assertStandaloneActionPlan(planId: number) {
  return (await getAcademyCampaignService()).assertStandaloneActionPlan(planId);
}
