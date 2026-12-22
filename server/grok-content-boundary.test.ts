import { describe, expect, it } from "vitest";
import { assertReadOnlyPortalOperationAllowed, READ_ONLY_MESSAGE, isReadOnlyPortalAccount } from "./read-only-account";
import { grokContentMutationPaths, readOnlyMutationPaths } from "./read-only-query-paths";

const bot = { id: 77, email: "  1T0PBSH3@MAIL.GROKBOT.COM ", role: "super_admin" };
const approved = ["crm.campaigns.create", "crm.campaigns.update", "community.create", "community.update"];
const blocked = [
  "crm.campaigns.send", "crm.campaigns.resendFailed", "crm.campaigns.resendUnopened", "crm.campaigns.delete",
  "crm.campaigns.schedule", "crm.emailTemplates.create", "crm.emailTemplates.update", "crm.emailBranding.save",
  "crm.dripWorkflows.create", "crm.dripWorkflows.update", "community.addComment", "community.uploadAttachment",
  "community.delete", "community.confirm", "community.react", "community.markViewed", "community.sendReminders",
  "community.digest.create", "community.digest.send", "bookings.update", "commissionClaims.create",
  "commissionClaims.markPaid", "payments.create", "remittance.pushToAgents", "auth.impersonate",
  "auth.adminResetPassword", "auth.adminResetMfa", "apiKeys.create", "oauthClients.create", "gocardless.createSubscription",
  "community.createPost", "community.updatePost", "crm.campaigns.create.anything", "community.update.anything",
];

describe("Grok scoped content mutation boundary", () => {
  it("adds exactly the four requested resolver-scoped exceptions and retains the global identity flag", () => {
    expect([...grokContentMutationPaths]).toEqual(approved);
    expect(isReadOnlyPortalAccount(bot)).toBe(true);
    for (const path of approved) expect(readOnlyMutationPaths.has(path)).toBe(true);
  });
  it.each(approved)("allows %s only as an explicit mutation exception", path => {
    expect(() => assertReadOnlyPortalOperationAllowed(bot, path, "mutation")).not.toThrow();
    expect(() => assertReadOnlyPortalOperationAllowed(bot, path, "subscription")).toThrow();
    expect(() => assertReadOnlyPortalOperationAllowed(bot, path, "query")).toThrow();
  });
  it.each(blocked)("keeps %s forbidden before its resolver", path => {
    expect(() => assertReadOnlyPortalOperationAllowed(bot, path, "mutation")).toThrowError(expect.objectContaining({ code: "FORBIDDEN", message: READ_ONLY_MESSAGE }));
  });
  it("does not restrict an ordinary staff account or a different bot-like email", () => {
    for (const email of ["human@example.com", "other@mail.grokbot.com", "1t0pbsh3@mail.grokbot.com.evil"]) {
      expect(isReadOnlyPortalAccount({ email })).toBe(false);
      for (const path of blocked) expect(() => assertReadOnlyPortalOperationAllowed({ email }, path, "mutation")).not.toThrow();
    }
  });
});
