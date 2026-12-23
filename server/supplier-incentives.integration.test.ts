import { describe, expect, it } from "vitest";
import {
  assertBusinessStaffRouteAllowed,
  type BusinessStaffAuthority,
} from "./business-staff-access";
import { DEFAULT_BUSINESS_STAFF_PERMISSIONS } from "../shared/business-staff";
const user = { id: 99, role: "agent" };
function authority(
  resourceAccess: boolean,
  active = true
): BusinessStaffAuthority {
  return {
    managed: true,
    active,
    orbitReady: false,
    orbitNotice: "",
    owner: { id: 98, name: "Owner", email: null },
    membership: {
      id: 1,
      ownerUserId: 98,
      staffUserId: 99,
      status: "active",
      revision: 1,
      permissions: { ...DEFAULT_BUSINESS_STAFF_PERMISSIONS, resourceAccess },
      orbitRequested: false,
    },
  };
}
describe("incentives resource path integration", () => {
  it.each([
    "supplierIncentives.list",
    "supplierIncentives.get",
    "suppliers.list",
    "suppliers.get",
    "suppliers.listAttachments",
  ])("retains resource-only reads for %s", async path => {
    await expect(
      assertBusinessStaffRouteAllowed(user, path, authority(true))
    ).resolves.toBeUndefined();
  });
  it.each(["supplierIncentives.list", "supplierIncentives.get"])(
    "requires current resource authority for %s",
    async path => {
      await expect(
        assertBusinessStaffRouteAllowed(user, path, authority(false))
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        assertBusinessStaffRouteAllowed(user, path, authority(true, false))
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  );
  it.each([
    "supplierIncentives.adminOverview",
    "supplierIncentives.save",
    "supplierIncentives.archive",
    "suppliers.create",
    "suppliers.update",
    "supplierIncentives.unknown",
    "crm.campaigns.create",
    "remittance.pushToAgents",
  ])("does not broaden staff administration or finance: %s", async path => {
    await expect(
      assertBusinessStaffRouteAllowed(user, path, authority(true))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
