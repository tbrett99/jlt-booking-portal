import { describe, expect, it } from "vitest";
import { publicAuthIdentity } from "./public-auth-identity";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-account";
import { readFileSync } from "node:fs";

describe("read-only procedure boundary", () => {
  it("guards public, protected, and admin builders before resolver execution", () => {
    const source = readFileSync(
      new URL("./_core/trpc.ts", import.meta.url),
      "utf8"
    ).replace(/\s+/g, "");
    expect(source).toContain(
      "exportconstpublicProcedure=t.procedure.use(businessStaffBoundary).use(readOnlyBoundary)"
    );
    expect(source).toContain(
      "exportconstprotectedProcedure=t.procedure.use(requireUser).use(businessStaffBoundary).use(readOnlyBoundary)"
    );
    expect(source).toContain(
      ").use(businessStaffBoundary).use(readOnlyBoundary);"
    );
    expect(source).toContain(
      "assertReadOnlyPortalOperationAllowed(opts.ctx.user,opts.path,opts.type)"
    );
    expect(source).toContain("sanitizeReadOnlyResult(result.data)");
  });

  it("adds readOnly only to the restricted identity and excludes credential fields", () => {
    const base: any = {
      id: 1,
      openId: "open",
      name: "Admin",
      email: READ_ONLY_PORTAL_EMAIL,
      loginMethod: "password",
      role: "super_admin",
      isActive: true,
      tempPassword: "do-not-return",
      mustChangePassword: false,
      phone: null,
      credentialsSentAt: null,
      portalStatus: "active",
      crmAccess: false,
      crmEmail: null,
      commissionRatePct: 80,
      suspendedAt: null,
      suspensionReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
      password: "do-not-return",
    };
    const restricted = publicAuthIdentity(base);
    expect(restricted).toMatchObject({
      readOnly: true,
      email: READ_ONLY_PORTAL_EMAIL,
    });
    expect(restricted).not.toHaveProperty("tempPassword");
    expect(restricted).not.toHaveProperty("password");
    const normal = publicAuthIdentity({ ...base, email: "normal@example.com" });
    expect(normal).not.toHaveProperty("readOnly");
  });
});
