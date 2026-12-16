import { readFileSync } from "node:fs";
import ts from "typescript";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const services = vi.hoisted(() => ({
  identity: vi.fn(),
  claims: vi.fn(),
  receipt: vi.fn(),
  businessAuthority: vi.fn(async () => ({ managed: false })),
  businessBoundary: vi.fn(async () => undefined),
}));
// Only the business-staff registry is mocked: do not import its DB module/driver.
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: services.businessAuthority,
  assertBusinessStaffRouteAllowed: services.businessBoundary,
}));
import { protectedProcedure, router } from "./_core/trpc";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

/** Evaluate exactly the production property initializer, not a rewritten resolver.
 * The real protectedProcedure enforces authentication, readonly and staff boundaries.
 * All external resolver dependencies are injected; no app bootstrap, DB driver,
 * provider, worker or network module is imported. */
function actualReceiptRoute() {
  const source = ts.createSourceFile(
    "routers.ts",
    readFileSync(new URL("./routers.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const matches: ts.PropertyAssignment[] = [];
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "markAgentPaid") matches.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (matches.length !== 1) throw new Error("Expected the single production receipt route");
  const code = ts.transpileModule(
    `const receiptProcedure = ${matches[0].initializer.getText(source)};`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
  ).outputText;
  const dependencies = {
    protectedProcedure,
    z,
    TRPCError,
    getOwnAgentIdentity: services.identity,
    getAllCommissionClaims: services.claims,
    require: (name: string) => {
      if (name !== "./db") throw new Error(`Unapproved module: ${name}`);
      return { markCommissionAgentPaid: services.receipt };
    },
  };
  const receipt = new Function(...Object.keys(dependencies), `${code}\nreturn receiptProcedure;`)(...Object.values(dependencies));
  return router({ commissionClaims: router({ markAgentPaid: receipt }) });
}
const api = actualReceiptRoute();
const agent = {
  id: 20, role: "agent", email: "payee@example.invalid", name: "Synthetic Payee",
  portalStatus: "active", isActive: true, mustChangePassword: false,
};
const linkedOwner = { ...agent, id: 47, role: "super_admin", email: "max@thejltgroup.co.uk" };
const ordinaryAdmin = { ...agent, id: 99, role: "admin", email: "staff@example.invalid" };
const databaseVariables = [
  "DATABASE_URL", "DRIZZLE_DATABASE_URL", "MYSQL_URL", "MYSQL_HOST", "MYSQL_PORT",
  "MYSQL_USER", "MYSQL_PASSWORD", "MYSQL_DATABASE", "DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME",
];
const caller = (user: any = agent) => api.createCaller({ user, req: { headers: {} }, res: {} } as any).commissionClaims;
let claims: any[];

beforeEach(() => {
  for (const name of databaseVariables) delete process.env[name];
  vi.clearAllMocks();
  services.identity.mockImplementation(async (user: any) => user.id === 47
    ? { ownerIds: [47, 760], linkedOwner: { id: 760, portalStatus: "active" } }
    : { ownerIds: [user.id], linkedOwner: null });
  claims = [
    { id: 500, bookingId: 100, agentId: agent.id, status: "paid", agentPaymentReceivedAt: null, agentPaymentReceivedById: null },
    { id: 600, bookingId: 200, agentId: agent.id, status: "awaiting_payment" },
    { id: 700, bookingId: 300, agentId: 760, status: "paid" },
    { id: 800, bookingId: 400, agentId: 47, status: "awaiting_payment" },
    { id: 900, bookingId: 500, agentId: 999, status: "paid" },
  ];
  services.claims.mockImplementation(async () => structuredClone(claims));
  services.receipt.mockResolvedValue(undefined);
  services.businessBoundary.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("No network permitted"); }));
});
afterEach(() => {
  expect(databaseVariables.every(name => process.env[name] === undefined)).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

function noReceipt() { expect(services.receipt).not.toHaveBeenCalled(); }
function expectReceiptCall(...args: unknown[]) {
  expect(services.receipt).toHaveBeenCalledTimes(1);
  expect(services.receipt).toHaveBeenCalledWith(...args);
}

describe("actual optional commission receipt route", () => {
  it.each([500, 600])("allows financial payee receipt for paid or awaiting claim %s", async claimId => {
    await expect(caller().markAgentPaid({ claimIds: [claimId] })).resolves.toEqual({ success: true });
    expectReceiptCall([claimId], agent.id, [agent.id]);
    expect(services.identity).toHaveBeenCalledWith(expect.objectContaining({ id: agent.id }));
  });

  it("allows a mixed-status batch through one atomic helper call, retaining actual actor and deduplication responsibility", async () => {
    await caller().markAgentPaid({ claimIds: [600, 500, 600] });
    expectReceiptCall([600, 500, 600], agent.id, [agent.id]);
  });

  it("permits only the existing own linked-owner scope and records authenticated actor 47", async () => {
    await caller(linkedOwner).markAgentPaid({ claimIds: [700, 800] });
    expectReceiptCall([700, 800], 47, [47, 760]);
  });

  it("requires no receipt action to leave a staff-settled commission paid", () => {
    expect(claims[0]).toMatchObject({ status: "paid", agentPaymentReceivedAt: null, agentPaymentReceivedById: null });
    noReceipt();
  });

  it("delegates a settled same-actor receipt replay to locked helper validation", async () => {
    Object.assign(claims[0], { agentPaymentReceivedAt: new Date("2026-12-03T12:00:00Z"), agentPaymentReceivedById: agent.id });
    await expect(caller().markAgentPaid({ claimIds: [500] })).resolves.toEqual({ success: true });
    expectReceiptCall([500], agent.id, [agent.id]);
  });

  it.each(["pending", "processing", "top_up_required", "notice_hold"])("rejects unsupported status %s before the transaction helper", async status => {
    claims[1].status = status;
    await expect(caller().markAgentPaid({ claimIds: [500, 600] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noReceipt();
  });

  it.each([agent, linkedOwner])("rejects another financial payee anywhere in $role batch", async user => {
    const ownClaimId = user.id === 47 ? 700 : 500;
    await expect(caller(user).markAgentPaid({ claimIds: [ownClaimId, 900] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    noReceipt();
  });

  it("does not grant a booking owner the financial claim payee's receipt authority", async () => {
    Object.assign(claims[0], { booking: { agentId: agent.id }, agentId: 999 });
    await expect(caller().markAgentPaid({ claimIds: [500] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    noReceipt();
  });

  it.each(["admin", "super_admin"])("rejects unlinked %s privilege even on their own paid claim", async role => {
    claims[0].agentId = ordinaryAdmin.id;
    await expect(caller({ ...ordinaryAdmin, role }).markAgentPaid({ claimIds: [500] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    noReceipt();
    expect(services.claims).not.toHaveBeenCalled();
  });

  it("does not convert an unverified owner approval into receipt rights", async () => {
    services.identity.mockResolvedValue({ ownerIds: [47], linkedOwner: null });
    await expect(caller(linkedOwner).markAgentPaid({ claimIds: [700] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    noReceipt();
  });

  it("fails the entire batch if any claim is missing", async () => {
    await expect(caller().markAgentPaid({ claimIds: [500, 123456] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    noReceipt();
  });

  it("requires authentication through the real protected procedure", async () => {
    await expect(caller(null).markAgentPaid({ claimIds: [500] })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(services.identity).not.toHaveBeenCalled();
    noReceipt();
  });

  it("retains the readonly mutation boundary", async () => {
    await expect(caller({ ...linkedOwner, email: READ_ONLY_PORTAL_EMAIL }).markAgentPaid({ claimIds: [700] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(services.identity).not.toHaveBeenCalled();
    noReceipt();
  });

  it("retains the authenticated business-staff restriction", async () => {
    services.businessBoundary.mockRejectedValueOnce(new TRPCError({ code: "FORBIDDEN" }));
    await expect(caller().markAgentPaid({ claimIds: [500] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(services.identity).not.toHaveBeenCalled();
    noReceipt();
  });

  it("uses server-derived identity, ignoring client-supplied actor and owner scope", async () => {
    await caller().markAgentPaid({ claimIds: [500], movedById: 99, receivingAgentIds: [999] } as any);
    expectReceiptCall([500], agent.id, [agent.id]);
  });

  it("rejects an empty claim list via the real input schema", async () => {
    await expect(caller().markAgentPaid({ claimIds: [] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noReceipt();
  });

  it.each(["stale payee", "changed linkage", "conflicting receipt"])("propagates locked helper rejection for %s instead of reporting success", async reason => {
    services.receipt.mockRejectedValueOnce(new TRPCError({ code: "CONFLICT", message: reason }));
    await expect(caller().markAgentPaid({ claimIds: [500, 600] })).rejects.toMatchObject({ code: "CONFLICT", message: reason });
    expectReceiptCall([500, 600], agent.id, [agent.id]);
  });

  it("propagates atomic persistence failure without reporting partial receipt success", async () => {
    const before = structuredClone(claims);
    services.receipt.mockRejectedValueOnce(new Error("Synthetic transaction rollback"));
    await expect(caller().markAgentPaid({ claimIds: [500, 600] })).rejects.toThrow("Synthetic transaction rollback");
    expect(claims).toEqual(before);
    expect(services.receipt).toHaveBeenCalledTimes(1);
  });

  it("fails closed if linked-owner identity verification is unavailable", async () => {
    services.identity.mockRejectedValueOnce(new TRPCError({ code: "INTERNAL_SERVER_ERROR" }));
    await expect(caller(linkedOwner).markAgentPaid({ claimIds: [700] })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(services.claims).not.toHaveBeenCalled();
    noReceipt();
  });
});
