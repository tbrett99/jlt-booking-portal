import { readFileSync } from "node:fs";
import ts from "typescript";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminProcedure, router } from "./_core/trpc";
import * as setupSql from "../shared/membership-subscription-setup-sql";
import type { TrpcContext } from "./_core/context";
const source = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
const crm = readFileSync(new URL("./crm-router.ts", import.meta.url), "utf8");
function property(text: string, name: string) {
  const ast = ts.createSourceFile("actual.ts", text, ts.ScriptTarget.Latest, true);
  let found: ts.PropertyAssignment | undefined;
  const visit = (node: ts.Node) => { if (ts.isPropertyAssignment(node) && node.name.getText(ast) === name) found = node; ts.forEachChild(node, visit); };
  visit(ast); if (!found) throw new Error(`Actual procedure ${name} not found`); return found.getText(ast);
}
const verified = vi.fn();
const reconcile = vi.fn();
const mandate = vi.fn();
const replacement = vi.fn();
const notMerged = vi.fn();
const execute = vi.fn();
const getDb = vi.fn();
const writes = vi.fn();
const readChecklist = vi.fn();
function requireMock(path: string): any {
  if (path === "./membership-subscription-status") return { getVerifiedMembershipSubscriptionStatus: verified };
  if (path === "./join-direct-debit") return { reconcileJoinDirectDebit: reconcile };
  // Cross-procedure projection suite keeps its narrow service boundary; the new
  // admin-membership-direct-debit suite exercises the actual helper and route.
  if (path === "./admin-membership-direct-debit") return { createAdminMembershipSubscription: reconcile };
  if (path === "./db") return { getDb };
  if (path === "../shared/membership-subscription-setup-sql") return setupSql;
  if (path === "../drizzle/schema") return { adminOnboardingChecklist: { id: "id", userId: "userId" } };
  if (path === "drizzle-orm") return { eq: vi.fn() };
  throw new Error(`Unapproved import in actual procedure test: ${path}`);
}
const compiled = ts.transpileModule(`const api = router({ ${["adminGetDdStatus", "adminCreateSubscription", "adminGetMissedSubscriptions"].map(name => property(source, name)).join(",")}, ${property(crm, "updateOnboardingChecklist")} });`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const symbols = { router, adminProcedure, z, TRPCError, sql, require: requireMock, assertAgentNotMerged: notMerged, getGcMandateByUserId: mandate, getGcMandateReplacementHistoryStateByUserId: replacement, grantAcademyAccess: vi.fn() };
const api = new Function(...Object.keys(symbols), `${compiled}\nreturn api;`)(...Object.values(symbols));
const caller = (role: string = "admin") => api.createCaller({ user: { id: 7, role }, req: { headers: {} }, res: {} } as unknown as TrpcContext);
beforeEach(() => {
  vi.clearAllMocks();
  verified.mockResolvedValue({ status: "review", complete: false, canCreate: false, reason: "Not verified", setup: { complete: false }, mandate: null, subscription: null });
  mandate.mockResolvedValue({ userId: 42, mandateId: "MD_CURRENT" });
  reconcile.mockResolvedValue({ status: "ready", reason: "verified_existing_subscription", subscriptionId: "SB_EXISTING" });
  replacement.mockResolvedValue({ replacements: [], replacementHistoryAvailable: true });
  readChecklist.mockResolvedValue([]); execute.mockResolvedValue([[], []]);
  const select = { from: () => ({ where: () => ({ limit: readChecklist }) }) };
  getDb.mockResolvedValue({ execute, select: () => select, insert: () => ({ values: writes }), update: () => ({ set: () => ({ where: writes }) }) });
});
describe("actual membership setup procedures (real admin middleware, external I/O mocked)", () => {
  it("returns honest current provider projection and availability without writes or reconciliation", async () => {
    const status = { status: "review", reason: "Consumed Faster Payments mandate", mandate: { status: "consumed", localStatus: "active", scheme: "faster_payments" }, subscription: null, verificationAvailable: true, setup: { complete: false } };
    verified.mockResolvedValue(status);
    expect(await caller().adminGetDdStatus({ userId: 42 })).toMatchObject(status);
    expect(verified).toHaveBeenCalledWith(42); expect(writes).not.toHaveBeenCalled(); expect(reconcile).not.toHaveBeenCalled();
  });
  it.each(["provider unavailable", "FP consumed", "wrong mandate", "paused subscription"])("rejects forged DD true with %s before any checklist write", async reason => {
    verified.mockResolvedValue({ status: "review", reason, canCreate: false });
    await expect(caller().updateOnboardingChecklist({ userId: 42, ddSubscriptionCreated: true })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(writes).not.toHaveBeenCalled();
  });
  it("accepts DD true only after server verification and preserves unrelated checklist edits", async () => {
    verified.mockResolvedValue({ status: "ready", reason: "verified" });
    await expect(caller().updateOnboardingChecklist({ userId: 42, ddSubscriptionCreated: true })).resolves.toEqual({ success: true });
    expect(writes).toHaveBeenCalledWith(expect.objectContaining({ userId: 42, ddSubscriptionCreated: true, updatedById: 7 }));
    verified.mockClear(); writes.mockClear();
    await caller().updateOnboardingChecklist({ userId: 42, jltEmailSetup: true });
    expect(verified).not.toHaveBeenCalled(); expect(writes).toHaveBeenCalled();
  });
  it("blocks current-provider unavailable/FP/consumed and foreign overrides before reconciliation", async () => {
    await expect(caller().adminCreateSubscription({ userId: 42, dayOfMonth: 1 })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(caller().adminCreateSubscription({ userId: 42, dayOfMonth: 1, mandateId: "MD_FOREIGN" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(reconcile).not.toHaveBeenCalled(); expect(writes).not.toHaveBeenCalled();
  });
  it("delegates verified missing subscription to the single duplicate-safe reconciler", async () => {
    verified.mockResolvedValue({ status: "review", reason: "Missing current subscription", canCreate: true });
    const result = await caller().adminCreateSubscription({ userId: 42, dayOfMonth: 15, mandateId: "MD_CURRENT" });
    expect(result).toMatchObject({ success: true, status: "ready", subscriptionId: "SB_EXISTING" });
    expect(reconcile).toHaveBeenCalledWith({ userId: 42, preferredPaymentDay: 15, mandateId: "MD_CURRENT" }); expect(writes).not.toHaveBeenCalled();
  });
  it.each(["ready", "exempt"])("never creates another for current %s", async status => {
    verified.mockResolvedValue({ status, reason: "Already verified", canCreate: false });
    expect(await caller().adminCreateSubscription({ userId: 42, dayOfMonth: 1 })).toMatchObject({ success: true, status });
    expect(reconcile).not.toHaveBeenCalled();
  });
  it("uses bounded shared local SQL for alert list without provider calls or writes", async () => {
    await caller().adminGetMissedSubscriptions();
    expect(execute).toHaveBeenCalledTimes(1); expect(verified).not.toHaveBeenCalled(); expect(reconcile).not.toHaveBeenCalled(); expect(writes).not.toHaveBeenCalled();
  });
  it("rejects agent callers and archived targets before status or financial reads", async () => {
    await expect(caller("agent").adminGetDdStatus({ userId: 42 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    notMerged.mockRejectedValueOnce(new TRPCError({ code: "FORBIDDEN" }));
    await expect(caller().adminGetDdStatus({ userId: 42 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(verified).not.toHaveBeenCalled(); expect(reconcile).not.toHaveBeenCalled();
  });
});
