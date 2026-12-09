import { describe, expect, it, vi } from "vitest";
vi.mock("./db", () => ({
  getDb: vi.fn(() => {
    throw new Error("No database access in this boundary test");
  }),
}));
import {
  assertBusinessStaffRouteAllowed,
  type BusinessStaffAuthority,
} from "./business-staff-access";
const user = {
  id: 32562580,
  role: "agent",
  isActive: true,
  portalStatus: "active",
};
const authority: BusinessStaffAuthority = {
  managed: true,
  active: false,
  orbitReady: false,
  orbitNotice: "Restricted staff workspace",
  owner: null,
  membership: {
    id: 1,
    ownerUserId: 60561,
    staffUserId: user.id,
    status: "revoked",
    revision: 1,
    permissions: {
      viewBookings: false,
      viewCustomerAmounts: false,
      addBookingNotes: false,
      manageBookings: false,
      academyAccess: false,
      resourceAccess: false,
    },
    orbitRequested: false,
  },
};
describe("Portal sessions retain the managed-staff boundary", () => {
  for (const route of ["portalSession.status", "portalSession.activity"]) {
    it(`allows own-session ${route} without inheriting owner or staff business access`, async () => {
      await expect(
        assertBusinessStaffRouteAllowed(user, route, authority)
      ).resolves.toBeUndefined();
    });
  }
  for (const route of [
    "portalSession.admin",
    "portalSession.revokeOther",
    "portalSession.list",
    "portalSession.activity.extra",
    "managementHq.status",
    "staffCalls.context",
    "payments.createLink",
    "bookings.create",
  ]) {
    it(`still denies ${route} for a revoked restricted business-staff account`, async () => {
      await expect(
        assertBusinessStaffRouteAllowed(user, route, authority)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  }
});
