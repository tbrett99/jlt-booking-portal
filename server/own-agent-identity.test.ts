import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { drizzle } from "drizzle-orm/mysql-proxy";
import type { User } from "../drizzle/schema";

// Hoisted replacement: importing the helper never imports the real db module,
// environment/bootstrap, pool, provider, credentials, or application routers.
const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
import { getOwnAgentIdentity, getOwnAgentOwnerIds } from "./own-agent-identity";

const SAFE_MESSAGE = "Unable to verify your own agent identity.";
const EMAIL = "max@thejltgroup.co.uk";
const ACTION = "duplicate_admin_login_retired";

function caller(overrides: Partial<User> = {}): User {
  return {
    id: 47,
    openId: "synthetic-owner",
    name: "Max Kelly",
    email: EMAIL,
    loginMethod: "password",
    role: "super_admin",
    isActive: true,
    tempPassword: null,
    mustChangePassword: false,
    phone: null,
    credentialsSentAt: null,
    portalStatus: "active",
    crmAccess: false,
    crmEmail: null,
    commissionRatePct: 80,
    suspendedAt: null,
    suspensionReason: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastSignedIn: new Date(0),
    ...overrides,
  };
}

// Independently specified original recovery evidence, not imported from the
// implementation under test. Numeric audit fields must remain JSON numbers.
function originalMetadata(): Record<string, unknown> {
  return {
    primaryUserId: 47,
    retiredUserId: 760,
    originalEmail: EMAIL,
    originalName: "Max Kelly",
    originalRole: "super_admin",
    originalLoginMethod: "email",
    originalIsActive: 1,
    originalPortalStatus: "active",
    newEmail: null,
    newIsActive: 0,
    reason:
      "Owner approved 5 November 2026: keep current password-login Super Admin 47 and retire obsolete duplicate login 760. No deletion, merge, password or financial changes.",
    source: "Owner-approved Railway recovery transaction",
  };
}

type Row = Record<string, unknown>;
type Table = "users" | "staff_access_audit" | "agent_record_merges";
type Read = { sql: string; params: unknown[]; table: Table; columns: string[] };

function fixture() {
  const state = {
    users: [
      { ...caller() },
      {
        ...caller(),
        id: 760,
        openId: "synthetic-retired",
        email: null,
        loginMethod: "email",
        isActive: false,
      },
    ] as Row[],
    audits: [
      {
        actorId: 47,
        targetUserId: 760,
        action: ACTION,
        metadata: originalMetadata(),
      },
    ] as Row[],
    merges: [] as Row[],
    readError: null as null | { table: Table; error: unknown },
  };
  const reads: Read[] = [];

  // This is the REAL Drizzle fluent select/from/where/limit builder and its
  // result mapping. Only its transport callback is a mock: no SQL executes.
  const transport = vi.fn(async (sql: string, params: unknown[], method: string) => {
    expect(method).toBe("all");
    expect(sql).toMatch(/^select /);
    const table = / from `(users|staff_access_audit|agent_record_merges)`/.exec(sql)?.[1] as Table;
    if (!table) throw new Error("Unexpected table read");
    const projection = /^select (.+?) from /.exec(sql)?.[1];
    if (!projection) throw new Error("Missing explicit projection");
    const columns = projection.split(", ").map(part => {
      const match = /^(?:`\w+`\.)?`(\w+)`$/.exec(part);
      if (!match) throw new Error("Unexpected projection");
      return match[1];
    });
    reads.push({ sql, params, table, columns });
    if (state.readError?.table === table) throw state.readError.error;

    let rows: Row[];
    if (table === "users") {
      expect(sql).toContain("where `users`.`id` in (?, ?)");
      expect(params).toEqual([47, 760]);
      rows = state.users.filter(row => params.includes(row.id));
    } else if (table === "staff_access_audit") {
      expect(sql).toContain("`staff_access_audit`.`actorId` = ?");
      expect(sql).toContain("`staff_access_audit`.`targetUserId` = ?");
      expect(sql).toContain("`staff_access_audit`.`action` = ?");
      expect(params).toEqual([47, 760, ACTION, 2]);
      rows = state.audits.filter(row =>
        row.actorId === params[0] && row.targetUserId === params[1] && row.action === params[2]
      );
    } else {
      expect(sql).toContain("`agent_record_merges`.`sourceUserId` in (?, ?)");
      expect(sql).toContain(" or `agent_record_merges`.`primaryUserId` in (?, ?)");
      expect(params).toEqual([47, 760, 47, 760, 1]);
      rows = state.merges.filter(row =>
        params.slice(0, 2).includes(row.sourceUserId) ||
        params.slice(2, 4).includes(row.primaryUserId)
      );
    }
    if (sql.endsWith("limit ?")) rows = rows.slice(0, Number(params.at(-1)));
    return { rows: rows.map(row => columns.map(column => row[column])) };
  });
  const db = drizzle(transport);
  const forbiddenOperation = () => { throw new Error("DB writes/raw execution are forbidden"); };
  const writes = [
    vi.spyOn(db, "insert").mockImplementation(forbiddenOperation),
    vi.spyOn(db, "update").mockImplementation(forbiddenOperation),
    vi.spyOn(db, "delete").mockImplementation(forbiddenOperation),
    vi.spyOn(db, "execute").mockImplementation(forbiddenOperation),
    vi.spyOn(db, "transaction").mockImplementation(forbiddenOperation),
  ];
  mocks.getDb.mockResolvedValue(db);
  return { state, reads, db, writes, transport };
}

let f: ReturnType<typeof fixture>;
beforeEach(() => {
  vi.resetAllMocks();
  f = fixture();
});
afterEach(() => {
  for (const operation of f.writes) expect(operation).not.toHaveBeenCalled();
  expect(f.reads.every(read => read.sql.startsWith("select "))).toBe(true);
  vi.restoreAllMocks();
});

async function denied(code?: "FORBIDDEN" | "INTERNAL_SERVER_ERROR") {
  let caught: unknown;
  try {
    await getOwnAgentIdentity(caller());
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(TRPCError);
  const error = caught as TRPCError;
  expect(["FORBIDDEN", "INTERNAL_SERVER_ERROR"]).toContain(error.code);
  if (code) expect(error.code).toBe(code);
  expect(error.message).toBe(SAFE_MESSAGE);
  expect(error.cause).toBeUndefined();
}

describe("getOwnAgentIdentity: fixed owner-approved self link", () => {
  it.each([
    ["agent", { id: 12, role: "agent" }],
    ["admin", { id: 13, role: "admin" }],
    ["other super admin", { id: 60 }],
    ["bot admin", { id: 999, name: "Automation Bot", email: "bot@example.invalid" }],
    ["matching name and email on another ID", { id: 761 }],
    ["retired source ID even with matching identity", { id: 760 }],
    ["retired disabled login", { id: 760, email: null, isActive: false }],
    ["47 agent", { role: "agent" }],
    ["47 admin", { role: "admin" }],
    ["47 wrong email", { email: "other@example.invalid" }],
    ["47 email case mismatch", { email: "Max@thejltgroup.co.uk" }],
    ["47 email whitespace", { email: `${EMAIL} ` }],
    ["47 null email", { email: null }],
    ["47 legacy role spelling", { role: "superadmin" }],
    ["string candidate ID", { id: "47" }],
  ] as [string, Record<string, unknown>][]) ("%s stays self-only without any DB lookup", async (_label, overrides) => {
    mocks.getDb.mockRejectedValue(new Error("A normal user must never read DB"));
    const user = caller(overrides as Partial<User>);
    expect(await getOwnAgentIdentity(user)).toEqual({ ownerIds: [user.id], linkedOwner: null });
    expect(await getOwnAgentOwnerIds(user)).toEqual([user.id]);
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(f.transport).not.toHaveBeenCalled();
  });

  it.each(["object", "JSON string"])("accepts the exact original audit as %s", async kind => {
    if (kind === "JSON string") f.state.audits[0].metadata = JSON.stringify(originalMetadata());
    expect(await getOwnAgentIdentity(caller())).toEqual({
      ownerIds: [47, 760], linkedOwner: { id: 760, portalStatus: "active" },
    });
    expect(f.reads.map(read => read.table)).toEqual(["users", "staff_access_audit", "agent_record_merges"]);
  });

  it.each([
    ["active", "active"], ["in_notice", "active"],
    ["active", "in_notice"], ["in_notice", "in_notice"],
  ])("allows primary %s / retired %s and returns actual retired status", async (primary, retired) => {
    f.state.users[0].portalStatus = primary;
    f.state.users[1].portalStatus = retired;
    expect(await getOwnAgentIdentity(caller())).toEqual({
      ownerIds: [47, 760], linkedOwner: { id: 760, portalStatus: retired },
    });
  });

  it("wrapper preserves primary bookings alongside retired history", async () => {
    expect(await getOwnAgentOwnerIds(caller())).toEqual([47, 760]);
    expect(mocks.getDb).toHaveBeenCalledTimes(1);
  });

  it("uses only minimal users/audit/merge projections, with no credential/name/profile reads", async () => {
    await getOwnAgentIdentity(caller());
    expect(f.reads[0].columns).toEqual([
      "id", "email", "role", "isActive", "portalStatus", "mustChangePassword", "loginMethod",
    ]);
    expect(f.reads[1].columns).toEqual(["actorId", "targetUserId", "action", "metadata"]);
    expect(f.reads[2].columns).toEqual(["sourceUserId", "primaryUserId"]);
  });

  it("does not use name/email auto-search or trust stale caller lifecycle fields", async () => {
    f.state.users[0].name = "Unrelated display name";
    f.state.users[1].name = "Different display name";
    const user = caller({ isActive: false, portalStatus: "suspended", mustChangePassword: true });
    expect((await getOwnAgentIdentity(user)).ownerIds).toEqual([47, 760]);
    expect(f.reads[0].sql).not.toContain("`email` =");
  });

  it.each([
    [0, "email", "changed@example.invalid"], [0, "email", "Max@thejltgroup.co.uk"],
    [0, "role", "admin"], [0, "role", "superadmin"], [0, "isActive", false],
    [0, "mustChangePassword", true], [0, "mustChangePassword", null],
    [1, "role", "admin"], [1, "role", "superadmin"], [1, "isActive", true],
    [1, "email", EMAIL], [1, "email", ""], [1, "loginMethod", "password"],
    [1, "loginMethod", null],
  ] as [number, string, unknown][]) ("fails closed on current user[%i].%s = %s", async (index, field, value) => {
    f.state.users[index][field] = value;
    await denied("FORBIDDEN");
  });

  it.each(["onboarding", "paused", "suspended", "cancelled", "ACTIVE", "", null])(
    "blocks current primary portal status %s", async status => {
      f.state.users[0].portalStatus = status;
      await denied("FORBIDDEN");
    }
  );
  it.each(["onboarding", "paused", "suspended", "cancelled", "ACTIVE", "", null])(
    "blocks retired portal status %s", async status => {
      f.state.users[1].portalStatus = status;
      await denied("FORBIDDEN");
    }
  );

  it.each([47, 760])("rejects missing current user %i", async id => {
    f.state.users = f.state.users.filter(row => row.id !== id);
    await denied("FORBIDDEN");
  });
  it("rejects duplicate projected users", async () => {
    f.state.users.push({ ...f.state.users[1] });
    await denied("FORBIDDEN");
  });

  it("rejects absent original association audit", async () => {
    f.state.audits = [];
    await denied("FORBIDDEN");
  });
  it.each([
    ["actorId", 60], ["targetUserId", 761], ["action", "task_completed"],
    ["action", "DUPLICATE_ADMIN_LOGIN_RETIRED"],
  ])("rejects wrong audit envelope %s=%s", async (key, value) => {
    f.state.audits[0][key] = value;
    await denied("FORBIDDEN");
  });

  it.each([
    ["primaryUserId", "47"], ["primaryUserId", 60], ["retiredUserId", "760"],
    ["retiredUserId", 761], ["originalEmail", "Max@thejltgroup.co.uk"],
    ["originalName", "max kelly"], ["originalRole", "superadmin"],
    ["originalLoginMethod", "password"], ["originalIsActive", true],
    ["originalIsActive", "1"], ["originalPortalStatus", "in_notice"],
    ["newEmail", ""], ["newEmail", EMAIL], ["newIsActive", false],
    ["newIsActive", "0"], ["reason", "A different approval"],
    ["source", "Task audit"],
  ] as [string, unknown][]) ("rejects non-exact audit metadata %s=%s", async (key, value) => {
    f.state.audits[0].metadata = { ...originalMetadata(), [key]: value };
    await denied("FORBIDDEN");
  });

  it.each(Object.keys(originalMetadata()))("rejects missing metadata key %s", async key => {
    const metadata = originalMetadata();
    delete metadata[key];
    f.state.audits[0].metadata = metadata;
    await denied("FORBIDDEN");
  });
  it("rejects additional unapproved metadata fields", async () => {
    f.state.audits[0].metadata = { ...originalMetadata(), replacementOwnerId: 999 };
    await denied("FORBIDDEN");
  });
  it.each([null, [], {}, "{", "null", "[]", "true", "47", 47, false, JSON.stringify(JSON.stringify(originalMetadata()))])(
    "rejects malformed/non-object metadata %#", async metadata => {
      f.state.audits[0].metadata = metadata;
      await denied();
    }
  );
  it.each(["exact duplicate", "malformed duplicate", "third duplicate"])("rejects %s association audits", async kind => {
    f.state.audits.push({ ...f.state.audits[0], metadata: kind === "malformed duplicate" ? "{" : originalMetadata() });
    if (kind === "third duplicate") f.state.audits.push({ ...f.state.audits[0] });
    await denied("FORBIDDEN");
  });

  it.each([
    [47, 999], [760, 999], [999, 47], [999, 760], [47, 760], [760, 47],
    [47, 47], [760, 760],
  ])("blocks merge source %i / primary %i without resolving any chain", async (sourceUserId, primaryUserId) => {
    f.state.merges.push({ sourceUserId, primaryUserId });
    await denied("FORBIDDEN");
    expect(f.reads).toHaveLength(3);
  });
  it("does not extend scope using an unrelated merge chain or same-email user", async () => {
    f.state.merges = [{ sourceUserId: 900, primaryUserId: 901 }, { sourceUserId: 901, primaryUserId: 902 }];
    f.state.users.push({ ...caller(), id: 999 });
    expect((await getOwnAgentIdentity(caller())).ownerIds).toEqual([47, 760]);
  });

  it.each([null, undefined])("fails closed when DB handle is %s", async value => {
    mocks.getDb.mockResolvedValue(value);
    await denied("INTERNAL_SERVER_ERROR");
  });
  it("sanitizes a getDb rejection, including upstream TRPCError details", async () => {
    mocks.getDb.mockRejectedValue(new TRPCError({ code: "FORBIDDEN", message: "sensitive provider/SQL details" }));
    await denied("INTERNAL_SERVER_ERROR");
  });
  it.each(["users", "staff_access_audit", "agent_record_merges"] as Table[])("sanitizes %s read failure", async table => {
    f.state.readError = { table, error: new Error("sensitive connection SQL details") };
    await denied("INTERNAL_SERVER_ERROR");
  });

  it.each(["primary", "retired", "audit", "merge"])("does not cache approval after %s changes", async kind => {
    const user = caller();
    expect((await getOwnAgentIdentity(user)).ownerIds).toEqual([47, 760]);
    if (kind === "primary") f.state.users[0].role = "admin";
    if (kind === "retired") f.state.users[1].isActive = true;
    if (kind === "audit") f.state.audits = [];
    if (kind === "merge") f.state.merges.push({ sourceUserId: 760, primaryUserId: 999 });
    await denied("FORBIDDEN");
    expect(mocks.getDb).toHaveBeenCalledTimes(2);
  });
  it("does not cache denial; wrapper and identity both freshly revalidate", async () => {
    f.state.audits = [];
    await denied("FORBIDDEN");
    f.state.audits = [{ actorId: 47, targetUserId: 760, action: ACTION, metadata: originalMetadata() }];
    expect(await getOwnAgentOwnerIds(caller())).toEqual([47, 760]);
    f.state.users[1].portalStatus = "in_notice";
    expect((await getOwnAgentIdentity(caller())).linkedOwner).toEqual({ id: 760, portalStatus: "in_notice" });
    expect(mocks.getDb).toHaveBeenCalledTimes(3);
    expect(f.reads.filter(read => read.table === "users")).toHaveLength(3);
  });
  it("does not mutate caller, DB facts, or retain mutable result arrays", async () => {
    const user = Object.freeze(caller());
    const before = structuredClone(f.state);
    const first = await getOwnAgentIdentity(user);
    first.ownerIds.push(999);
    first.linkedOwner!.id = 999;
    expect(await getOwnAgentIdentity(user)).toEqual({ ownerIds: [47, 760], linkedOwner: { id: 760, portalStatus: "active" } });
    expect(user).toEqual(caller());
    expect(f.state).toEqual(before);
    expect(mocks.getDb).toHaveBeenCalledTimes(2);
  });
});
