import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql-proxy";
import { router } from "./_core/trpc";
import { academyMockDb } from "./academy-staff-test-db";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-account";
import type { TrpcContext } from "./_core/context";

const state = vi.hoisted(() => ({
  db: null as any,
  raw: vi.fn(),
  notify: vi.fn(),
  email: vi.fn(),
  alerts: vi.fn(),
  sources: vi.fn(),
  provider: vi.fn(),
}));
// Resolver effect coverage is independent of the parent-owned policy manifest.
vi.mock("./read-only-query-paths", () => {
  const paths = new Set([
    "academy.agent.course",
    "community.get",
    "agentSupport.overview",
  ]);
  return {
    readonlyQueryPaths: paths,
    readOnlyQueryPaths: paths,
    readOnlyMutationPaths: new Set<string>(),
  };
});
vi.mock("./db", () => ({
  getDb: async () => state.db,
  getRawDbPool: async () => ({ execute: state.raw }),
  createInAppNotification: state.notify,
  getUpcomingAgentEvents: vi.fn(),
}));
vi.mock("./email", () => ({
  sendDirectEmail: state.email,
  sendSupportEmail: state.email,
}));
vi.mock("./storage", () => ({
  storagePut: state.provider,
  storagePutEncrypted: state.provider,
  storageGetDecrypted: state.provider,
}));
vi.mock("./_core/sdk", () => ({
  sdk: { authenticateRequest: state.provider },
}));
vi.mock("./_core/llm", () => ({ invokeLLM: state.provider }));
vi.mock("./academy-email-alerts", () => ({
  ACADEMY_ALERT_EVENTS: ["week_released"],
  academyAlertAllowsModuleScope: vi.fn(),
  academyAlertTemplateHint: vi.fn(),
  dispatchAcademyEmailAlerts: state.alerts,
  hasActiveAcademySupportAlert: vi.fn(),
}));
vi.mock("./agent-support-sources", () => ({
  policySources: [],
  loadAdminPilotSupportSources: state.sources,
}));
vi.mock("./agent-support-generation", () => ({
  generateSupportTurn: state.provider,
  assistantSystemPrompt: vi.fn(),
}));
// Spy on the real helper, rather than substituting a fake release implementation.
vi.mock("./agent-development-router", async importOriginal => {
  const actual =
    await importOriginal<typeof import("./agent-development-router")>();
  return {
    ...actual,
    releaseAvailableJourneyActions: vi.fn(
      actual.releaseAvailableJourneyActions
    ),
  };
});
vi.mock("./community-db", async importOriginal => {
  const actual = await importOriginal<typeof import("./community-db")>();
  return { ...actual, recordPostView: vi.fn(actual.recordPostView) };
});

vi.mock("./academy-assessment-drafts", async importOriginal => {
  const actual = await importOriginal<typeof import("./academy-assessment-drafts")>();
  return { ...actual, getAcademyAssessmentDraftState: async () => ({ ready: true, row: null }) };
});
import { academyRouter } from "./academy-router";
import { communityRouter } from "./community-router";
import { agentSupportRouter } from "./agent-support-router";
import { releaseAvailableJourneyActions } from "./agent-development-router";
import { recordPostView } from "./community-db";

// Production prefixes exercise the actual permissions and response middleware.
const routes = router({
  academy: academyRouter,
  community: communityRouter,
  agentSupport: agentSupportRouter,
});
const NOW = new Date("2026-12-05T12:00:00Z");
const START = new Date("2026-10-01T12:00:00Z");
function context(
  email = READ_ONLY_PORTAL_EMAIL,
  role = "super_admin"
): TrpcContext {
  return {
    user: {
      id: 10,
      openId: "offline-content-effects",
      name: "Synthetic administrator",
      email,
      role,
      isActive: true,
      portalStatus: "active",
      createdAt: START,
      updatedAt: START,
      lastSignedIn: START,
    } as NonNullable<TrpcContext["user"]>,
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}
const caller = (email = READ_ONLY_PORTAL_EMAIL) =>
  routes.createCaller(context(email));

function academyFixture() {
  const mock = academyMockDb({
    academy_access: [{ id: 1, agentId: 10, status: "active" }],
    academy_enrollments: [
      {
        id: 44,
        agentId: 10,
        courseId: 33,
        status: "assigned",
        enrolledAt: START,
        journeyStartedAt: START,
      },
    ],
    academy_courses: [
      {
        id: 33,
        title: "Synthetic journey",
        summary: "Ordinary course text",
        status: "published",
        isAcceleratorJourney: true,
        isFirstClassTraining: false,
      },
    ],
    academy_modules: [
      { id: 22, courseId: 33, title: "Week one", sortOrder: 0, releaseWeek: 1 },
    ],
    academy_lessons: [
      {
        id: 11,
        moduleId: 22,
        title: "Ordinary lesson",
        summary: "Ordinary lesson text",
        contentHtml: "<p>Keep ordinary Academy HTML.</p>",
        archivedAt: null,
        sortOrder: 0,
        isRequired: true,
        assessmentPassMark: 90,
      },
    ],
    academy_questions: [],
    academy_lesson_progress: [],
    academy_assessment_attempts: [],
    academy_assessment_responses: [],
    academy_assessment_question_resets: [],
    academy_action_plans: [
      {
        id: 71,
        courseId: 33,
        courseWeek: 1,
        title: "Synthetic action",
        status: "published",
        createdById: 10,
        dueAt: null,
      },
    ],
    academy_action_assignments: [],
    users: [
      { id: 10, email: "recipient@example.test", name: "Synthetic recipient" },
    ],
  });
  state.db = mock.db;
  state.raw.mockImplementation(async (sql: string, params: unknown[]) => {
    expect(sql).toBe(
      "INSERT INTO academy_action_assignments (planId, agentId, dueAt) VALUES (?, ?, ?)"
    );
    expect(params.slice(0, 2)).toEqual([71, 10]);
    mock.tables.academy_action_assignments.push({
      id: 1,
      planId: params[0],
      agentId: params[1],
      dueAt: params[2],
    });
    return [{ insertId: 1 }];
  });
  return mock;
}

function communityFixture(viewed = false) {
  const mock = academyMockDb({
    community_posts: [
      {
        id: 88,
        title: "Ordinary community post",
        bodyHtml: "<p>Keep ordinary community HTML.</p>",
        category: "business_update",
        isDraft: false,
        isHidden: false,
        expiresAt: null,
        viewCount: viewed ? 1 : 0,
      },
    ],
    community_post_views: viewed ? [{ id: 1, postId: 88, userId: 10 }] : [],
  });
  // Resolve only the real helper's viewCount + 1 expression in this memory fake.
  const update = mock.db.update.bind(mock.db);
  mock.db.update = (table: any) => ({
    set(values: any) {
      if (
        getTableName(table) === "community_posts" &&
        values.viewCount?.queryChunks
      )
        values = {
          ...values,
          viewCount: mock.tables.community_posts[0].viewCount + 1,
        };
      return update(table).set(values);
    },
  });
  state.db = mock.db;
  return mock;
}

/** Full-stub MySQL Drizzle transport: compile actual retention/overview SQL,
 * return synthetic rows, and track the exact deletes. Never uses a DB driver. */
function supportFixture() {
  const trace: Array<{ sql: string; params: unknown[] }> = [];
  const expired = { conversations: [91], messages: [92], feedback: [93] };
  const db = drizzle(async (sql, params, method) => {
    trace.push({ sql, params });
    if (method === "all") {
      if (sql.includes("for update")) {
        expect(sql).toContain("`agent_support_conversations`.`expiresAt` <= ?");
        expect(sql).toContain("limit ?");
        expect(params.at(-1)).toBe(500);
        return { rows: expired.conversations.map(id => [id]) };
      }
      if (sql.includes("COALESCE(SUM")) {
        expect(sql).toContain("inner join `agent_support_conversations`");
        expect(sql).toContain("`agent_support_conversations`.`pilotScope` = ?");
        expect(sql).toContain("`agent_support_conversations`.`expiresAt` > ?");
        expect(sql).toContain("`agent_support_messages`.`createdAt` > ?");
        expect(params).toContain("admin_only");
        return { rows: [[3, 2, 1, 0, 0, 0, 0, 10, 12, 2]] };
      }
      if (sql.includes("COUNT(*)")) {
        expect(sql).toContain("`agent_support_conversations`.`pilotScope` = ?");
        expect(sql).toContain("`agent_support_conversations`.`expiresAt` > ?");
        expect(sql).toContain("`agent_support_feedback`.`createdAt` > ?");
        expect(params).toContain("admin_only");
        return { rows: [["helpful", 2]] };
      }
      expect(sql).toContain("`agent_support_messages`.`conversationId` in (?)");
      expect(params).toEqual([91]);
      return { rows: expired.messages.map(id => [id]) };
    }
    if (sql.startsWith("delete from `agent_support_feedback`")) {
      expect(params).toEqual([92]);
      expired.feedback = [];
    } else if (sql.startsWith("delete from `agent_support_messages`")) {
      expect(params).toEqual([91]);
      expired.messages = [];
    } else if (sql.startsWith("delete from `agent_support_conversations`")) {
      expect(params).toEqual([91]);
      expired.conversations = [];
    } else throw new Error("Unexpected offline support SQL");
    return { rows: [{ affectedRows: 1 }] };
  });
  const transaction = vi.fn(
    async (callback: (tx: typeof db) => Promise<unknown>) => callback(db)
  );
  Object.assign(db, { transaction });
  state.db = db;
  return { trace, expired, transaction };
}

function noDeliveryEffects() {
  expect(state.raw).not.toHaveBeenCalled();
  expect(state.notify).not.toHaveBeenCalled();
  expect(state.email).not.toHaveBeenCalled();
  expect(state.alerts).not.toHaveBeenCalled();
  expect(state.provider).not.toHaveBeenCalled();
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  state.db = null;
  state.email.mockResolvedValue({ success: true });
  state.alerts.mockResolvedValue({ sent: 1 });
  state.sources.mockResolvedValue([
    { kind: "knowledge_base", title: "Ordinary source" },
  ]);
  state.provider.mockImplementation(() => {
    throw new Error("Provider access forbidden in offline tests");
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("read-only content query effects (actual routers, offline fakes)", () => {
  it("skips the entire Academy journey release while returning the same course and lesson content", async () => {
    const mock = academyFixture();
    const before = structuredClone(mock.tables);
    const restricted = await caller().academy.agent.course({
      enrollmentId: 44,
    });
    expect(restricted.course.summary).toBe("Ordinary course text");
    expect(restricted.modules[0].lessons[0].contentHtml).toBe(
      "<p>Keep ordinary Academy HTML.</p>"
    );
    expect(releaseAvailableJourneyActions).not.toHaveBeenCalled();
    expect(mock.writes).toEqual([]);
    expect(mock.tables).toEqual(before);
    noDeliveryEffects();
    expect(mock.reads.some(read => read.table === "academy_action_plans")).toBe(
      false
    );

    const ordinary = await caller(
      "ordinary-admin@example.test"
    ).academy.agent.course({ enrollmentId: 44 });
    expect(ordinary).toEqual(restricted);
    expect(releaseAvailableJourneyActions).toHaveBeenCalledOnce();
    expect(releaseAvailableJourneyActions).toHaveBeenCalledWith();
    expect(mock.tables.academy_action_assignments).toHaveLength(1);
    expect(state.raw).toHaveBeenCalledOnce();
    expect(state.notify).toHaveBeenCalledOnce();
    expect(state.notify).toHaveBeenCalledWith({
      userId: 10,
      message: "You have a new Academy action to complete.",
      linkUrl: "/academy/actions",
      isUrgent: true,
    });
    expect(state.email).toHaveBeenCalledOnce();
    expect(state.email).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: "recipient@example.test",
        userId: 10,
        triggerKey: "academy_action_assigned_71",
      })
    );
    expect(state.alerts).toHaveBeenCalledOnce();
    expect(state.alerts).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "week_released",
        enrollmentId: 44,
        courseId: 33,
        moduleId: 22,
        agentId: 10,
      })
    );
    expect(state.provider).not.toHaveBeenCalled();
  });

  it("does not add journey release to an ordinary non-journey course", async () => {
    const mock = academyFixture();
    mock.tables.academy_courses[0].isAcceleratorJourney = false;
    await caller("ordinary-admin@example.test").academy.agent.course({
      enrollmentId: 44,
    });
    expect(releaseAvailableJourneyActions).not.toHaveBeenCalled();
    expect(mock.writes).toEqual([]);
    noDeliveryEffects();
  });

  it("keeps Academy ownership checks for the read-only administrator", async () => {
    const mock = academyFixture();
    mock.tables.academy_enrollments[0].agentId = 11;
    await expect(
      caller().academy.agent.course({ enrollmentId: 44 })
    ).rejects.toBeDefined();
    await expect(
      caller("ordinary-admin@example.test").academy.agent.course({
        enrollmentId: 44,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(releaseAvailableJourneyActions).not.toHaveBeenCalled();
    expect(mock.writes).toEqual([]);
    noDeliveryEffects();
  });

  it("skips community view insertion/counting but keeps identical post HTML and ordinary first-view writes", async () => {
    const mock = communityFixture();
    const before = structuredClone(mock.tables);
    const restricted = await caller().community.get({ postId: 88 });
    expect(restricted.bodyHtml).toBe("<p>Keep ordinary community HTML.</p>");
    expect(recordPostView).not.toHaveBeenCalled();
    expect(mock.reads.map(read => read.table)).toEqual(["community_posts"]);
    expect(mock.writes).toEqual([]);
    expect(mock.tables).toEqual(before);
    noDeliveryEffects();

    expect(
      await caller("ordinary-admin@example.test").community.get({ postId: 88 })
    ).toEqual(restricted);
    expect(recordPostView).toHaveBeenCalledOnce();
    expect(recordPostView).toHaveBeenCalledWith(88, 10);
    expect(mock.writes).toEqual([
      {
        table: "community_post_views",
        operation: "insert",
        values: { postId: 88, userId: 10 },
      },
      {
        table: "community_posts",
        operation: "update",
        values: { viewCount: 1 },
      },
    ]);
    expect(mock.tables.community_post_views).toEqual([
      { id: 1, postId: 88, userId: 10 },
    ]);
    expect(mock.tables.community_posts[0].viewCount).toBe(1);
    noDeliveryEffects();
  });

  it("keeps ordinary already-viewed community behavior idempotent", async () => {
    const mock = communityFixture(true);
    const before = structuredClone(mock.tables);
    await caller("ordinary-admin@example.test").community.get({ postId: 88 });
    expect(recordPostView).toHaveBeenCalledOnce();
    expect(recordPostView).toHaveBeenCalledWith(88, 10);
    expect(mock.writes).toEqual([]);
    expect(mock.tables).toEqual(before);
    noDeliveryEffects();
  });

  it("skips the entire support purge and preserves overview metrics/scopes, while ordinary reads delete expired history", async () => {
    const mock = supportFixture();
    const before = structuredClone(mock.expired);
    const restricted = await caller().agentSupport.overview();
    expect(restricted).toMatchObject({
      pilotScope: "admin_only",
      retentionDays: 90,
      sourceCounts: { knowledge_base: 1 },
      metrics: { questions: 3, answered: 2, unresolved: 1, helpful: 2 },
    });
    expect(mock.transaction).not.toHaveBeenCalled();
    expect(mock.expired).toEqual(before);
    expect(mock.trace).toHaveLength(2);
    expect(mock.trace.every(entry => entry.sql.startsWith("select "))).toBe(
      true
    );
    noDeliveryEffects();

    expect(
      await caller("ordinary-admin@example.test").agentSupport.overview()
    ).toEqual(restricted);
    expect(mock.transaction).toHaveBeenCalledOnce();
    expect(
      mock.trace
        .filter(entry => entry.sql.startsWith("delete "))
        .map(entry => entry.sql.match(/^delete from `([^`]+)`/)?.[1])
    ).toEqual([
      "agent_support_feedback",
      "agent_support_messages",
      "agent_support_conversations",
    ]);
    expect(mock.expired).toEqual({
      conversations: [],
      messages: [],
      feedback: [],
    });
    expect(state.sources).toHaveBeenCalledTimes(2);
    noDeliveryEffects();
  });

  it("does not change the support administrator role gate", async () => {
    const mock = supportFixture();
    await expect(
      routes
        .createCaller(context(READ_ONLY_PORTAL_EMAIL, "user"))
        .agentSupport.overview()
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.trace).toEqual([]);
    expect(mock.transaction).not.toHaveBeenCalled();
    noDeliveryEffects();
  });
});
