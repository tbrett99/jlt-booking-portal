import { beforeEach, describe, expect, it, vi } from "vitest";

// Resolver-level tests use real tRPC routers with fake persistence helpers and
// no application bootstrap, live database, provider, or network access. The
// parent-owned query manifest/output boundary is tested independently.
const mocks = vi.hoisted(() => ({
  getRecruitmentProspectByApplicationToken: vi.fn(),
  getRecruitmentProspectByEmail: vi.fn(),
  createRecruitmentProspect: vi.fn(),
  getAllProspects: vi.fn(),
  listWorkflows: vi.fn(),
  getWorkflowEmails: vi.fn(),
  upsertWorkflow: vi.fn(),
  upsertWorkflowEmail: vi.fn(),
}));

vi.mock("./_core/trpc", async () => {
  const { initTRPC, TRPCError } = await import("@trpc/server");
  const t = initTRPC
    .context<{ user: { email: string; role: string } | null }>()
    .create();
  return {
    router: t.router,
    publicProcedure: t.procedure,
    protectedProcedure: t.procedure.use(({ ctx, next }) => {
      if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });
      return next({ ctx: { user: ctx.user } });
    }),
  };
});
vi.mock("./recruitment-db", () => ({
  ...mocks,
  getRecruitmentProspectById: vi.fn(),
  getAllRecruitmentProspects: vi.fn(),
  updateRecruitmentProspect: vi.fn(),
  moveRecruitmentProspectStage: vi.fn(),
  getRecruitmentStageHistory: vi.fn(),
  getRecruitmentEmailsSent: vi.fn(),
  logRecruitmentEmail: vi.fn(),
  deleteRecruitmentProspect: vi.fn(),
  hasRecruitmentEmailBeenSent: vi.fn(),
  encodeApplicationToken: (token: string) => `APP_TOKEN:${token}`,
  extractApplicationToken: (notes?: string | null) =>
    notes?.match(/^APP_TOKEN:([^\n]+)/)?.[1].trim() ?? null,
  stripApplicationToken: (notes?: string | null) =>
    notes?.replace(/^APP_TOKEN:[^\n]+\n?/, "").trim() ?? "",
}));
vi.mock("./crm-db", () => ({
  getAllProspects: mocks.getAllProspects,
  getEmailBrandingSettings: vi.fn(),
  getProspectByEmail: vi.fn(),
  moveProspectStage: vi.fn(),
}));
vi.mock("./recruitment-workflow-db", () => ({
  listWorkflows: mocks.listWorkflows,
  getWorkflowEmails: mocks.getWorkflowEmails,
  upsertWorkflow: mocks.upsertWorkflow,
  upsertWorkflowEmail: mocks.upsertWorkflowEmail,
  getWorkflowByStage: vi.fn(),
  getWorkflowById: vi.fn(),
  setWorkflowActive: vi.fn(),
  deleteWorkflowEmail: vi.fn(),
  getDueEnrollments: vi.fn(),
  advanceEnrollment: vi.fn(),
  enrollProspectInWorkflow: vi.fn(),
}));
vi.mock("./recruitment-signup-link-router", () => ({
  recruitmentSignupLinkProcedures: {},
}));
vi.mock("./recruitment-signup-link-integration", () => ({
  isRecruitmentSignupLinked: vi.fn(),
}));
vi.mock("./recruitment-analytics", () => ({
  getRecruitmentAnalytics: vi.fn(),
}));
vi.mock("./resend-email", () => ({
  PROSPECT_FROM: "fake@example.test",
  PROSPECT_REPLY_TO: "fake@example.test",
}));
vi.mock("./email", () => ({ sendSupportEmail: vi.fn() }));
vi.mock("./_core/env", () => ({ ENV: { resendApiKey: "" } }));
vi.mock("resend", () => ({
  Resend: class {
    constructor() {
      throw new Error("Provider access forbidden in offline test");
    }
  },
}));
vi.mock("./db", () => ({
  getDb: () => {
    throw new Error("Live DB access forbidden in offline test");
  },
}));

import { recruitmentRouter } from "./recruitment-router";
import { recruitmentWorkflowRouter } from "./recruitment-workflow-router";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-account";
import type { TrpcContext } from "./_core/context";

function context(email: string | null = READ_ONLY_PORTAL_EMAIL): TrpcContext {
  return {
    user: email === null ? null : { id: 7001, email, role: "super_admin" },
    req: { headers: {} },
    res: {},
  } as TrpcContext;
}
const token = "synthetic-application-token";
const crmProspect = {
  id: 41,
  firstName: "Synthetic",
  lastName: "Applicant",
  email: "applicant@example.test",
  phone: "0000",
  source: "enquiry_form",
  adminNotes: `APP_TOKEN:${token}\nOrdinary narrative remains intact`,
};
const recruitmentProspect = {
  ...crmProspect,
  id: 91,
  pipelineStage: "application_received",
  applicationSubmittedAt: new Date(0),
};
const workflow = {
  id: 7,
  stage: "new_enquiry",
  name: "Existing custom workflow",
  isActive: false,
};
const step = {
  id: 8,
  workflowId: 7,
  stepOrder: 1,
  delayHours: 48,
  subject: "Custom subject",
  bodyHtml: "<p>Ordinary narrative and {{firstName}} remain readable.</p>",
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getRecruitmentProspectByApplicationToken.mockResolvedValue(null);
  mocks.getRecruitmentProspectByEmail.mockResolvedValue(null);
  mocks.createRecruitmentProspect.mockResolvedValue(91);
  mocks.getAllProspects.mockResolvedValue([crmProspect]);
  mocks.listWorkflows.mockResolvedValue([workflow]);
  mocks.getWorkflowEmails.mockResolvedValue([step]);
  mocks.upsertWorkflow.mockResolvedValue(workflow.id);
  mocks.upsertWorkflowEmail.mockResolvedValue(step.id);
});

function expectNoWrites() {
  expect(mocks.createRecruitmentProspect).not.toHaveBeenCalled();
  expect(mocks.upsertWorkflow).not.toHaveBeenCalled();
  expect(mocks.upsertWorkflowEmail).not.toHaveBeenCalled();
}

describe("recruitment query side effects for the approved read-only account", () => {
  it.each([READ_ONLY_PORTAL_EMAIL, "  1T0PBSH3@MAIL.GROKBOT.COM  "])(
    "returns only existing CRM safe fields with zero prospect INSERTs for %s",
    async email => {
      const result = await recruitmentRouter
        .createCaller(context(email))
        .getApplicationByToken({ token });
      expect(result).toEqual({
        id: 41,
        firstName: "Synthetic",
        lastName: "Applicant",
        email: "applicant@example.test",
        pipelineStage: "new_enquiry",
        applicationSubmittedAt: null,
      });
      expect(Object.keys(result).sort()).toEqual([
        "applicationSubmittedAt",
        "email",
        "firstName",
        "id",
        "lastName",
        "pipelineStage",
      ]);
      expect(
        mocks.getRecruitmentProspectByApplicationToken
      ).toHaveBeenCalledTimes(1);
      expect(mocks.getRecruitmentProspectByEmail).not.toHaveBeenCalled();
      expectNoWrites();
    }
  );

  it("reads an existing recruitment record without CRM fallback or writes", async () => {
    mocks.getRecruitmentProspectByApplicationToken.mockResolvedValue(
      recruitmentProspect
    );
    await expect(
      recruitmentRouter.createCaller(context()).getApplicationByToken({ token })
    ).resolves.toEqual({
      id: 91,
      firstName: "Synthetic",
      lastName: "Applicant",
      email: "applicant@example.test",
      pipelineStage: "application_received",
      applicationSubmittedAt: new Date(0),
    });
    expect(mocks.getAllProspects).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it("returns fixed NOT_FOUND for a missing token without creating a prospect", async () => {
    mocks.getAllProspects.mockResolvedValue([]);
    await expect(
      recruitmentRouter.createCaller(context()).getApplicationByToken({ token })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Invalid or expired application link",
    });
    expectNoWrites();
  });

  it.each([
    "ordinary-admin@example.test",
    "1t0pbsh3@mail.grokbot.com.evil",
    null,
  ])(
    "preserves ordinary and anonymous CRM auto-creation for %s",
    async email => {
      mocks.getRecruitmentProspectByApplicationToken
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(recruitmentProspect);
      const result = await recruitmentRouter
        .createCaller(context(email))
        .getApplicationByToken({ token });
      expect(result.id).toBe(91);
      expect(mocks.createRecruitmentProspect).toHaveBeenCalledTimes(1);
      expect(mocks.createRecruitmentProspect).toHaveBeenCalledWith({
        firstName: crmProspect.firstName,
        lastName: crmProspect.lastName,
        email: crmProspect.email,
        phone: crmProspect.phone,
        pipelineStage: "new_enquiry",
        source: crmProspect.source,
        adminNotes: `APP_TOKEN:${token}`,
      });
      expect(
        mocks.getRecruitmentProspectByApplicationToken
      ).toHaveBeenCalledTimes(2);
    }
  );

  it("skips the entire seed call while returning existing workflow settings and body content", async () => {
    const result = await recruitmentWorkflowRouter
      .createCaller(context("  1T0PBSH3@MAIL.GROKBOT.COM  "))
      .listWorkflows();
    expect(result).toEqual([{ ...workflow, emails: [step] }]);
    expect(mocks.listWorkflows).toHaveBeenCalledTimes(1);
    expect(mocks.getWorkflowEmails).toHaveBeenCalledTimes(1);
    expect(mocks.getWorkflowEmails).toHaveBeenCalledWith(7);
    expectNoWrites();
  });

  it("returns an empty workflow list without seeding for the read-only account", async () => {
    mocks.listWorkflows.mockResolvedValue([]);
    await expect(
      recruitmentWorkflowRouter.createCaller(context()).listWorkflows()
    ).resolves.toEqual([]);
    expect(mocks.listWorkflows).toHaveBeenCalledTimes(1);
    expect(mocks.getWorkflowEmails).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it("preserves ordinary administrator seeding of all 13 stages and default steps", async () => {
    const result = await recruitmentWorkflowRouter
      .createCaller(context("ordinary-admin@example.test"))
      .listWorkflows();
    expect(mocks.upsertWorkflow).toHaveBeenCalledTimes(13);
    expect(mocks.upsertWorkflow).toHaveBeenCalledWith(
      "new_enquiry",
      "New Enquiry",
      true
    );
    expect(mocks.upsertWorkflow).toHaveBeenCalledWith(
      "archived",
      "Archived",
      true
    );
    expect(mocks.upsertWorkflowEmail).toHaveBeenCalledTimes(11);
    expect(mocks.upsertWorkflowEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        workflowId: 7,
        stepOrder: 1,
        delayHours: 0,
        bodyHtml: expect.any(String),
      })
    );
    expect(mocks.listWorkflows).toHaveBeenCalledTimes(2);
    expect(result).toEqual([{ ...workflow, emails: [step] }]);
  });

  it("preserves the ordinary no-seed path when all 13 workflows already exist", async () => {
    const workflows = Array.from({ length: 13 }, (_, index) => ({
      ...workflow,
      id: index + 1,
    }));
    mocks.listWorkflows.mockResolvedValue(workflows);
    const result = await recruitmentWorkflowRouter
      .createCaller(context("ordinary-admin@example.test"))
      .listWorkflows();
    expect(result).toHaveLength(13);
    expect(mocks.listWorkflows).toHaveBeenCalledTimes(2);
    expect(mocks.getWorkflowEmails).toHaveBeenCalledTimes(13);
    expectNoWrites();
  });
});
