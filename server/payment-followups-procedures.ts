import { z } from "zod";
import { adminProcedure } from "./_core/trpc";
import {
  paymentFollowupQueueSchema,
  paymentFollowupSaveSchema,
} from "../shared/payment-followups";
import {
  loadAuthorizedPaymentFollowupOwners,
  loadPaymentFollowupDetail,
  loadPaymentFollowupQueue,
  loadPaymentFollowupSummaries,
  paymentFollowupSummariesSchema,
  savePaymentFollowup,
} from "./payment-followups";

export const paymentFollowupProcedures = {
  followupSummaries: adminProcedure
    .input(paymentFollowupSummariesSchema)
    .query(({ input, ctx }) =>
      loadPaymentFollowupSummaries(input, ctx.user.id)
    ),
  followupQueue: adminProcedure
    .input(paymentFollowupQueueSchema)
    .query(({ input, ctx }) => loadPaymentFollowupQueue(input, ctx.user.id)),
  followupDetail: adminProcedure
    .input(
      z.object({
        userId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      })
    )
    .query(({ input, ctx }) =>
      loadPaymentFollowupDetail(input.userId, ctx.user.id)
    ),
  followupOwners: adminProcedure.query(({ ctx }) =>
    loadAuthorizedPaymentFollowupOwners(ctx.user.id)
  ),
  saveFollowup: adminProcedure
    .input(paymentFollowupSaveSchema)
    .mutation(({ input, ctx }) => savePaymentFollowup(input, ctx.user.id)),
};
