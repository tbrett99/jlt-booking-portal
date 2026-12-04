import type { Express, Request, Response } from "express";
import { sdk } from "./_core/sdk";
import {
  PAYMENT_FOLLOWUP_DIGEST_PATH,
  DIGEST_ERRORS,
  paymentFollowupDigestService,
} from "./payment-followup-digest";

type Dependencies = {
  authenticate: (
    req: Request
  ) => Promise<{ isCron?: boolean; taskUid?: string }>;
  run: typeof paymentFollowupDigestService.run;
};
/** Body, query, headers and ordinary administrator sessions cannot supply cron identity. */
export function createPaymentFollowupDigestHandler(deps: Dependencies) {
  return async (req: Request, res: Response) => {
    let actor;
    try {
      actor = await deps.authenticate(req);
    } catch {
      return res
        .status(403)
        .json({ error: "Authenticated schedule access is required." });
    }
    if (actor.isCron !== true || !actor.taskUid)
      return res
        .status(403)
        .json({ error: "Authenticated schedule access is required." });
    try {
      const result = await deps.run(actor.taskUid);
      return res.status(result.ok ? 200 : 500).json(result);
    } catch {
      return res.status(500).json({ ok: false, error: DIGEST_ERRORS.run });
    }
  };
}
export const paymentFollowupDigestHandler = createPaymentFollowupDigestHandler({
  authenticate: req => sdk.authenticateRequest(req),
  run: paymentFollowupDigestService.run,
});
export function registerPaymentFollowupDigestRoutes(
  app: Pick<Express, "post">
) {
  app.post(PAYMENT_FOLLOWUP_DIGEST_PATH, paymentFollowupDigestHandler);
}
