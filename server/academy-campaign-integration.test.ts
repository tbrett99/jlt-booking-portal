import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const fixture = vi.hoisted(() => ({
  rows: [] as any[],
  visibility: new Map<number, { campaignId: number; visible: boolean }>(),
  submissionError: null as Error | null,
  standaloneError: null as Error | null,
  execute: vi.fn(async () => [{ affectedRows: 1, insertId: 1 }, []]),
  submission: vi.fn(),
  standalone: vi.fn(),
  notification: vi.fn(async () => undefined),
  award: vi.fn(async () => ({ awarded: true })),
}));

vi.mock("./db", () => {
  const chain = () => {
    const query: any = {};
    for (const method of [
      "select",
      "from",
      "innerJoin",
      "leftJoin",
      "where",
      "orderBy",
      "limit",
      "groupBy",
    ])
      query[method] = () => query;
    query.then = (resolve: any, reject: any) =>
      Promise.resolve(fixture.rows).then(resolve, reject);
    return query;
  };
  return {
    getDb: async () => ({ select: chain }),
    getRawDbPool: async () => ({ execute: fixture.execute }),
    createInAppNotification: fixture.notification,
  };
});
vi.mock("./academy-campaigns", () => ({
  getCampaignPlanVisibility: async () => fixture.visibility,
  assertCampaignActionSubmissionAllowed: async (...args: any[]) => {
    fixture.submission(...args);
    if (fixture.submissionError) throw fixture.submissionError;
  },
  assertStandaloneActionPlan: async (...args: any[]) => {
    fixture.standalone(...args);
    if (fixture.standaloneError) throw fixture.standaloneError;
  },
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: async () => ({ managed: false, active: false }),
  assertBusinessStaffRouteAllowed: async () => undefined,
}));
vi.mock("./momentum", () => ({
  awardMomentum: fixture.award,
  getMomentumRule: async () => ({ enabled: 1 }),
}));
vi.mock("./email", () => ({ sendDirectEmail: vi.fn() }));
vi.mock("./storage", () => ({ storagePut: vi.fn() }));
vi.mock("./academy-email-alerts", () => ({
  dispatchAcademyEmailAlerts: vi.fn(),
}));

import { agentDevelopmentRouter } from "./agent-development-router";

const action = (id = 11, status = "assigned") => ({
  assignment: { id: id + 100, planId: id, agentId: 7, status, dueAt: null },
  plan: {
    id,
    title: "Test action",
    instructions: "Do the action",
    status: "published",
    requiresNote: true,
    requiresUrl: false,
    requiresUpload: false,
    staffReviewRequired: false,
    momentumAwardMode: "off",
    momentumPoints: 0,
    dueAt: null,
  },
});
const caller = (role = "agent") =>
  agentDevelopmentRouter.createCaller({
    user: {
      id: 7,
      openId: "fictional-agent",
      email: "fictional@example.invalid",
      name: "Fictional",
      role,
      isActive: true,
      portalStatus: "active",
    } as any,
    req: { headers: {} } as any,
    res: { setHeader: vi.fn() } as any,
  });
const blocked = () =>
  new TRPCError({ code: "FORBIDDEN", message: "Campaign gate denied" });

beforeEach(() => {
  vi.clearAllMocks();
  fixture.rows = [action()];
  fixture.visibility = new Map();
  fixture.submissionError = null;
  fixture.standaloneError = null;
});

describe("campaign integration with the existing Academy action router", () => {
  it("keeps ordinary actions visible and removes unreleased/nonmember campaign assignments", async () => {
    fixture.rows = [action(11), action(12), action(13)];
    fixture.visibility.set(12, { campaignId: 1, visible: false });
    fixture.visibility.set(13, { campaignId: 2, visible: true });
    const result = await caller().actions.mine();
    expect(result.map(row => row.plan.id)).toEqual([11, 13]);
  });

  it("checks the campaign window before changing an assignment or awarding points", async () => {
    fixture.submissionError = blocked();
    await expect(
      caller().actions.submit({ assignmentId: 111, evidence: { note: "Done" } })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fixture.submission).toHaveBeenCalledWith(11, 7, expect.any(Date));
    expect(fixture.execute).not.toHaveBeenCalled();
    expect(fixture.award).not.toHaveBeenCalled();
    expect(fixture.notification).not.toHaveBeenCalled();
  });

  it("preserves normal completion through the original prepared action write", async () => {
    const result = await caller().actions.submit({
      assignmentId: 111,
      evidence: { note: "Done" },
    });
    expect(result).toEqual({ status: "completed" });
    expect(fixture.execute).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE academy_action_assignments"),
      expect.arrayContaining(["completed", "Done"])
    );
    expect(fixture.award).not.toHaveBeenCalled();
  });

  it("retains configured evidence validation before submission", async () => {
    await expect(
      caller().actions.submit({ assignmentId: 111, evidence: {} })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fixture.submission).not.toHaveBeenCalled();
    expect(fixture.execute).not.toHaveBeenCalled();
  });

  it("retains staff review and does not award reviewed points at submission", async () => {
    fixture.rows[0].plan.staffReviewRequired = true;
    fixture.rows[0].plan.momentumAwardMode = "reviewed_completion";
    fixture.rows[0].plan.momentumPoints = 10;
    const result = await caller().actions.submit({
      assignmentId: 111,
      evidence: { note: "Done" },
    });
    expect(result.status).toBe("review");
    expect(fixture.award).not.toHaveBeenCalled();
  });

  it.each(["archiveActionPlan", "remindActionPlanAgents"] as const)(
    "blocks %s from bypassing campaign management",
    async procedure => {
      fixture.standaloneError = blocked();
      await expect(
        caller("admin").admin[procedure]({ planId: 11 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(fixture.standalone).toHaveBeenCalledWith(11);
      expect(fixture.execute).not.toHaveBeenCalled();
    }
  );

  it("blocks existing standalone publication before assignments or notifications", async () => {
    fixture.rows = [
      {
        ...action().plan,
        audience: "selected_agents",
        assignmentTrigger: "immediate",
      },
    ];
    fixture.standaloneError = blocked();
    await expect(
      caller("admin").admin.publishActionPlan({ planId: 11 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fixture.execute).not.toHaveBeenCalled();
    expect(fixture.notification).not.toHaveBeenCalled();
  });
});
