import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  service: {} as any,
  verifySession: vi.fn(),
  getService: vi.fn(),
}));
vi.mock("./academy-campaigns", () => ({
  getAcademyCampaignService: mock.getService,
}));
vi.mock("./_core/sdk", () => ({ sdk: { verifySession: mock.verifySession } }));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: async () => ({ managed: false }),
  assertBusinessStaffRouteAllowed: async () => {},
}));
import { academyCampaignsRouter } from "./academy-campaigns-router";
import { router } from "./_core/trpc";
import { COOKIE_NAME } from "../shared/const";
const root = router({ academyCampaigns: academyCampaignsRouter });
const admin = {
  id: 1,
  openId: "admin-1",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  email: "admin@example.test",
};
const agent = {
  ...admin,
  id: 2,
  openId: "agent-2",
  role: "agent",
  email: "agent@example.test",
};
const caller = (user: any = admin) =>
  root.createCaller({
    user,
    req: { headers: { cookie: `${COOKIE_NAME}=signed-portal-cookie` } } as any,
    res: { setHeader: vi.fn() } as any,
  }).academyCampaigns;
beforeEach(() => {
  vi.clearAllMocks();
  mock.service = Object.fromEntries(
    [
      "listAdmin",
      "getAdmin",
      "save",
      "previewImport",
      "importCsv",
      "publish",
      "archive",
      "listForAgent",
      "getForAgent",
      "join",
    ].map(name => [name, vi.fn(async () => ({ success: true }))])
  );
  mock.getService.mockResolvedValue(mock.service);
  mock.verifySession.mockResolvedValue({ openId: "agent-2" });
});
describe("campaign protected router actual calls", () => {
  it("uses mutation POST transport for large strictly read-only previews", async () => {
    expect(
      (academyCampaignsRouter._def.procedures.previewImport as any)._def.type
    ).toBe("mutation");
    await caller().previewImport({ campaignId: 7, csvText: "large CSV" });
    expect(mock.service.previewImport).toHaveBeenCalledWith(1, 7, "large CSV");
    expect(mock.service.importCsv).not.toHaveBeenCalled();
  });
  it("binds identity to the protected user and signed own-session openId", async () => {
    await caller(agent).join({ campaignId: 7 });
    expect(mock.verifySession).toHaveBeenCalledWith("signed-portal-cookie");
    expect(mock.service.join).toHaveBeenCalledWith(2, 7, "agent-2");
  });
  it.each([
    null,
    { openId: "different" },
    { openId: "agent-2", impersonatedBy: 1 },
    { openId: "agent-2", supportImpersonation: {} },
  ])("denies invalid or impersonated signed session %j", async session => {
    mock.verifySession.mockResolvedValue(session);
    await expect(caller(agent).join({ campaignId: 7 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mock.service.join).not.toHaveBeenCalled();
    expect(mock.getService).not.toHaveBeenCalled();
  });
  it.each([
    { openId: "agent-2", impersonatedBy: 1 },
    {
      openId: "agent-2",
      supportImpersonation: {
        mode: "staff_support_v1",
        actorId: 1,
        targetId: 2,
      },
    },
  ])(
    "allows published reads for the authenticated impersonated target but not opt-in %j",
    async session => {
      mock.verifySession.mockResolvedValue(session);
      const target = { ...agent, ...session };
      mock.service.listForAgent.mockResolvedValue([
        { id: 7, status: "published" },
      ]);
      mock.service.getForAgent.mockResolvedValue({
        id: 7,
        status: "published",
        joined: false,
      });
      await expect(caller(target).listForAgent()).resolves.toEqual([
        { id: 7, status: "published" },
      ]);
      await expect(
        caller(target).getForAgent({ campaignId: 7 })
      ).resolves.toMatchObject({ id: 7, status: "published" });
      expect(mock.service.listForAgent).toHaveBeenCalledWith(2);
      expect(mock.service.getForAgent).toHaveBeenCalledWith(2, 7);
      await expect(
        caller(target).join({ campaignId: 7 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mock.service.join).not.toHaveBeenCalled();
      expect(mock.service.save).not.toHaveBeenCalled();
      expect(mock.service.importCsv).not.toHaveBeenCalled();
    }
  );
  it.each([
    null,
    { ...admin, id: -1 },
    { ...admin, isActive: false },
    { ...admin, portalStatus: "paused" },
    agent,
  ])("denies non-full-active-human admin %j before service", async user => {
    await expect(caller(user).publish({ campaignId: 7 })).rejects.toMatchObject(
      { code: user ? "FORBIDDEN" : "UNAUTHORIZED" }
    );
    expect(mock.getService).not.toHaveBeenCalled();
  });
  it.each([
    { ...agent, id: -1 },
    { ...agent, isActive: false },
    { ...agent, portalStatus: "onboarding" },
    admin,
  ])("denies non-active-agent access %j", async user => {
    await expect(caller(user).listForAgent()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mock.getService).not.toHaveBeenCalled();
  });
  it("preserves protectedProcedure's read-only mutation boundary", async () => {
    const readOnly = { ...admin, email: "1t0pbsh3@mail.grokbot.com" };
    await expect(
      caller(readOnly).publish({ campaignId: 7 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(readOnly).previewImport({ campaignId: 7, csvText: "CSV" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.getService).not.toHaveBeenCalled();
  });
  it("does not accept client agent identity or extra configuration keys", async () => {
    await expect(
      caller(agent).join({ campaignId: 7, agentId: 3 } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().save({
        title: "Campaign",
        description: "",
        startDate: "2026-03-01",
        endDate: "2026-03-31",
        status: "published",
      } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mock.getService).not.toHaveBeenCalled();
  });
});
