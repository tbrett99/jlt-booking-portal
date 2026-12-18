import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { router, protectedProcedure } from "./_core/trpc";
import { parse } from "cookie";
import { COOKIE_NAME } from "../shared/const";
import { sdk } from "./_core/sdk";
import { getAcademyCampaignService } from "./academy-campaigns";
import { ACADEMY_CAMPAIGN_MAX_CSV_BYTES } from "../shared/academy-campaigns";

const admin = protectedProcedure.use(({ ctx, next }) => {
  if (
    ctx.user.id <= 0 ||
    !ctx.user.isActive ||
    ctx.user.portalStatus !== "active" ||
    !["admin", "super_admin"].includes(ctx.user.role)
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Active full admin access required.",
    });
  }
  return next({ ctx });
});
const agent = protectedProcedure.use(({ ctx, next }) => {
  if (
    ctx.user.id <= 0 ||
    ctx.user.role !== "agent" ||
    !ctx.user.isActive ||
    ctx.user.portalStatus !== "active"
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Active agent access required.",
    });
  }
  return next({ ctx });
});
const campaignId = z
  .object({ campaignId: z.number().int().positive() })
  .strict();
const csvInput = campaignId
  .extend({ csvText: z.string().max(ACADEMY_CAMPAIGN_MAX_CSV_BYTES) })
  .strict();
const saveInput = z
  .object({
    id: z.number().int().positive().optional(),
    title: z.string().trim().min(1).max(255),
    description: z.string().max(60_000),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();

/** Root name academyCampaigns is wired by the parent; identity is never client input. */
export const academyCampaignsRouter = router({
  listAdmin: admin.query(async ({ ctx }) =>
    (await getAcademyCampaignService()).listAdmin(ctx.user.id)
  ),
  getAdmin: admin
    .input(campaignId)
    .query(async ({ ctx, input }) =>
      (await getAcademyCampaignService()).getAdmin(
        ctx.user.id,
        input.campaignId
      )
    ),
  save: admin
    .input(saveInput)
    .mutation(async ({ ctx, input }) =>
      (await getAcademyCampaignService()).save(ctx.user.id, input)
    ),
  previewImport: admin
    .input(csvInput)
    .mutation(async ({ ctx, input }) =>
      (await getAcademyCampaignService()).previewImport(
        ctx.user.id,
        input.campaignId,
        input.csvText
      )
    ),
  importCsv: admin
    .input(csvInput)
    .mutation(async ({ ctx, input }) =>
      (await getAcademyCampaignService()).importCsv(
        ctx.user.id,
        input.campaignId,
        input.csvText
      )
    ),
  publish: admin
    .input(campaignId)
    .mutation(async ({ ctx, input }) =>
      (await getAcademyCampaignService()).publish(ctx.user.id, input.campaignId)
    ),
  archive: admin
    .input(campaignId)
    .mutation(async ({ ctx, input }) =>
      (await getAcademyCampaignService()).archive(ctx.user.id, input.campaignId)
    ),
  listForAgent: agent.query(async ({ ctx }) =>
    (await getAcademyCampaignService()).listForAgent(ctx.user.id)
  ),
  getForAgent: agent
    .input(campaignId)
    .query(async ({ ctx, input }) =>
      (await getAcademyCampaignService()).getForAgent(
        ctx.user.id,
        input.campaignId
      )
    ),
  join: agent.input(campaignId).mutation(async ({ ctx, input }) => {
    const session = await sdk.verifySession(
      parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME]
    );
    if (
      !session ||
      session.openId !== ctx.user.openId ||
      session.impersonatedBy !== undefined ||
      session.supportImpersonation !== undefined
    ) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Sign in to your own account to join campaigns.",
      });
    }
    return (await getAcademyCampaignService()).join(
      ctx.user.id,
      input.campaignId,
      session.openId
    );
  }),
});
