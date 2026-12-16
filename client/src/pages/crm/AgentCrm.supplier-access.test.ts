import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildSupplierAccessOptions } from "@shared/supplier-access-catalog";

const source = fs.readFileSync(path.join(process.cwd(), "client/src/pages/crm/AgentCrm.tsx"), "utf8");
const supplierSource = fs.readFileSync(path.join(process.cwd(), "client/src/components/CrmSupplierAccess.tsx"), "utf8");

// The already-extracted helper owns the catalogue and per-agent writes. Keep
// asserting the real AgentCrm integration as well as the workflow it delegates.
describe("Agent CRM supplier access", () => {
  it("offers Ambassador Cruises in the existing supplier portal toggle list", () => {
    expect(source).toContain('import { CrmSupplierAccess } from "@/components/CrmSupplierAccess"');
    expect(source).toContain('<CrmSupplierAccess key={agent.id} userId={agent.id} supplierLogins={crmData?.supplierLogins ?? []} onRefresh={refresh} />');
    expect(buildSupplierAccessOptions([], []).slice(0, 3).map(option => option.name)).toEqual([
      "Ace Rooms", "Ambassador Cruises", "Aviate",
    ]);
    expect(supplierSource).toContain("const options = buildSupplierAccessOptions(");
    expect(supplierSource).toContain("{options.map(({ name: supplier, identity }) => {");
  });

  it("uses the existing optimistic supplier-login access workflow", () => {
    expect(supplierSource).toContain("addLogin.mutateAsync({ userId, supplierName: supplier })");
    expect(supplierSource).toContain("deleteLogin.mutateAsync({ id: login.id })");
    expect(supplierSource).toContain("const checked = saving ? pendingAccess.checked : rows.length > 0;");
    expect(supplierSource).toContain("checked={checked}");
    expect(supplierSource).toContain("disabled={pendingAccess !== null || multiple}");
    expect(supplierSource).toContain("if (accessBusy.current) return;");
    expect(supplierSource).toContain("if (matching.length > 1) return;");
    expect(supplierSource).toContain("if (!Number.isSafeInteger(result.id) || result.id <= 0)");
    expect(supplierSource).toContain("next.deleted.add(login.id);");
    expect(supplierSource).toContain("next.added.set(addedRow.id, addedRow);");
    expect(supplierSource).toContain("refreshRecordedAccess();");
    expect(supplierSource).toContain("getMembershipsOverview.invalidate()");
    expect(supplierSource).toContain("Promise.resolve(onRefresh())");
    expect(supplierSource).toContain("setPendingAccess(null);");
    expect(supplierSource).toContain("Changes update CRM records only; they do not create or revoke supplier accounts.");
  });
});
