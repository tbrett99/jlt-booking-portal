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
  savePaymentFollowup,
} from "./payment-followups";

export const paymentFollowupProcedures = {
  followupQueue: adminProcedure
    .input(paymentFollowupQueueSchema)
    .query(({ input, ctx }) => loadPaymentFollowupQueue(input, ctx.user.id)),
  followupDetail: adminProcedure
    .input(z.object({ userId: z.number().int().positive() }))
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
