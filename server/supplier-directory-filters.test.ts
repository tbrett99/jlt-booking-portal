import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  agentCrmProfiles, agentRecordMerges, agentSupplierStages, businessStaffMemberships,
  staffRoleAssignments, suppliers, users, type User,
} from "../drizzle/schema";
import { DEFAULT_BUSINESS_STAFF_PERMISSIONS } from "../shared/business-staff";
import type { TrpcContext } from "./_core/context";

const external = vi.hoisted(() => ({ getDb: vi.fn(), email: vi.fn(), model: vi.fn(), storage: vi.fn() }));
vi.mock("./db", () => ({
  getDb: external.getDb,
  getRawDbPool: () => { throw new Error("Live DB forbidden"); },
  createInAppNotification: () => { throw new Error("Notifications forbidden"); },
}));
vi.mock("./email", () => ({ sendDirectEmail: external.email }));
vi.mock("./_core/llm", () => ({ invokeLLM: external.model }));
vi.mock("./storage", () => ({ storagePut: external.storage }));
import { router } from "./_core/trpc";
import { suppliersRouter } from "./suppliers-router";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

const dialect = new MySqlDialect();
const epoch = new Date("2026-01-01T00:00:00Z");
type Row = Record<string, any>;
type Read = { table: unknown; fields?: Row; sql: string; params: unknown[]; distinct: boolean; limit: number; offset: number };
const privateKeys = ["agencyId", "loginUsername", "loginPassword", "adminUsername", "adminPassword", "adminNotes", "loginRequestNotes"];
function user(id = 20, role: User["role"] = "agent"): User {
  return {
    id, role, openId: `synthetic-${id}`, name: `Synthetic ${id}`, email: `${id}@example.test`,
    isActive: true, portalStatus: "active", loginMethod: "password", mustChangePassword: false,
    tempPassword: null, phone: null, credentialsSentAt: null, crmAccess: false, crmEmail: null,
    commissionRatePct: 80, suspendedAt: null, suspensionReason: null,
    createdAt: epoch, updatedAt: epoch, lastSignedIn: epoch,
  };
}
const scope = router({ suppliers: suppliersRouter });
const caller = (actor: User | null = user()) => scope.createCaller({ user: actor, req: { headers: {} }, res: {} } as TrpcContext).suppliers;

/** Synthetic evaluator for the actual Drizzle SQL. Unknown predicates, tables,
 * raw execution and non-supplier writes fail closed; no pool is initialized. */
function fixture() {
  const base: Row = {
    id: 1, name: "Alpha", categories: "Tours;Legacy category", locations: "France;UK",
    travelTypes: "Beach;Family", description: "Synthetic description", accountManager: "Synthetic Manager",
    shortDescription: "Short", tradeWebsite: "https://supplier.example.test/trade", publicWebsite: "https://supplier.example.test",
    isActive: 1, sortOrder: 0, isPreferredPartner: true, credentialStage: 2,
    requiresLoginRequest: true, commission: "Public policy", createdAt: epoch, updatedAt: epoch,
    ...Object.fromEntries(privateKeys.map(key => [key, `SYNTHETIC-PRIVATE-${key}`])),
    futurePrivateColumn: "SYNTHETIC-PRIVATE-future",
  };
  const supplierRows: Row[] = [
    base,
    { ...base, id: 2, name: "Bravo", travelTypes: "Family;City breaks", isPreferredPartner: false },
    { ...base, id: 3, name: "Charlie", travelTypes: "Beach holidays;Extended Family", locations: "Italy", categories: "Hotels" },
    { ...base, id: 4, name: "Delta", travelTypes: null, isPreferredPartner: false },
    { ...base, id: 5, name: "Echo", travelTypes: "Beach;Rail", locations: "Italy" },
    { ...base, id: 6, name: "Inactive", travelTypes: "Beach;Inactive-only", isActive: 0 },
    { ...base, id: 7, name: "Literal", travelTypes: "100%;under_score;Back\\slash;O'Brien" },
  ];
  const rows = new Map<unknown, Row[]>([
    [suppliers, supplierRows], [agentSupplierStages, [{ userId: 20, stage: 1 }, { userId: 10, stage: 3 }]],
    [businessStaffMemberships, []], [users, [user(10), user(20)]], [agentRecordMerges, []],
    [staffRoleAssignments, []], [agentCrmProfiles, [{ id: 80, userId: 10, agentStatus: "active" }]],
  ]);
  const reads: Read[] = [], writes: Array<{ kind: string; values: Row }> = [];
  const tableRows = (table: unknown) => {
    const result = rows.get(table);
    if (!result) throw new Error("Unknown/provider/financial table forbidden");
    return result;
  };
  const predicate = (table: unknown, condition: SQL) => {
    const query = dialect.sqlToQuery(condition);
    // The exact literal-token expression is supported, not arbitrary functions.
    const source = query.sql.replace(
      /LOCATE\(CAST\(CONCAT\(';', \?, ';'\) AS BINARY\), CAST\(CONCAT\(';', COALESCE\(`suppliers`\.`travelTypes`, ''\), ';'\) AS BINARY\)\) > 0/g,
      "`suppliers`.`travelTypes` token ?",
    );
    const tokens: string[] = [];
    const tokenizer = /\s*(`[^`]+`\.`[^`]+`|\?|\(|\)|=|,|and\b|or\b|in\b|like\b|token\b)\s*/igy;
    let cursor = 0;
    while (cursor < source.length) {
      tokenizer.lastIndex = cursor;
      const match = tokenizer.exec(source);
      if (!match) throw new Error(`Unsupported SQL: ${source.slice(cursor)}`);
      tokens.push(match[1]); cursor = tokenizer.lastIndex;
    }
    let index = 0, param = 0;
    const equal = (a: unknown, b: unknown) => (typeof a === "boolean" ? Number(a) : a) === (typeof b === "boolean" ? Number(b) : b);
    const atom = (): ((row: Row) => boolean) => {
      if (tokens[index] === "(") {
        index++; const result = expression();
        if (tokens[index++] !== ")") throw new Error("Unsupported grouping");
        return result;
      }
      const column = /^`([^`]+)`\.`([^`]+)`$/.exec(tokens[index++] ?? "");
      if (!column || column[1] !== getTableName(table as any)) throw new Error("Unknown predicate column/table");
      const op = tokens[index++]?.toLowerCase();
      if (op === "in") {
        if (tokens[index++] !== "(") throw new Error("Unsupported IN");
        const expected: unknown[] = [];
        do {
          if (tokens[index++] !== "?") throw new Error("Unsupported IN value");
          expected.push(query.params[param++]);
        } while (tokens[index] === "," && ++index);
        if (tokens[index++] !== ")") throw new Error("Unsupported IN end");
        return row => expected.some(value => equal(row[column[2]], value));
      }
      if (tokens[index++] !== "?") throw new Error("Unsupported comparison value");
      const expected = query.params[param++];
      if (op === "=") return row => equal(row[column[2]], expected);
      if (op === "token") return row => (`;${row[column[2]] ?? ""};`).includes(`;${expected};`);
      if (op === "like") {
        const pattern = String(expected).split("%").map(piece => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*").replace(/_/g, ".");
        return row => new RegExp(`^${pattern}$`, "i").test(String(row[column[2]] ?? ""));
      }
      throw new Error("Unknown predicate operator");
    };
    const conjunction = (): ((row: Row) => boolean) => {
      let left = atom();
      while (tokens[index]?.toLowerCase() === "and") { index++; const previous = left, right = atom(); left = row => previous(row) && right(row); }
      return left;
    };
    const expression = (): ((row: Row) => boolean) => {
      let left = conjunction();
      while (tokens[index]?.toLowerCase() === "or") { index++; const previous = left, right = conjunction(); left = row => previous(row) || right(row); }
      return left;
    };
    const test = expression();
    if (index !== tokens.length || param !== query.params.length) throw new Error("Incomplete SQL evaluation");
    return { ...query, test };
  };
  const project = (row: Row, fields?: Row): Row => fields ? Object.fromEntries(Object.entries(fields).map(([key, column]) => {
    if (column instanceof SQL) {
      const query = dialect.sqlToQuery(column);
      if (query.params.length) throw new Error("Unexpected computed projection parameters");
      if (query.sql === "NULL") return [key, null];
      if (query.sql === "false") return [key, false];
      if (query.sql === "3") return [key, 3];
      throw new Error(`Unknown computed projection ${query.sql}`);
    }
    if (!rows.has(column.table)) throw new Error("Unknown projected table");
    return [key, row[column.name]];
  })) : { ...row };
  const select = (fields?: Row, distinct = false) => {
    let table: unknown, condition: SQL, limit = Infinity, offset = 0, orders: SQL[] = [];
    const chain = {
      from(value: unknown) { table = value; tableRows(table); return chain; },
      where(value: SQL) { condition = value; return chain; },
      orderBy(...value: SQL[]) { orders = value; return chain; },
      limit(value: number) { limit = value; return chain; },
      offset(value: number) { offset = value; return chain; },
      then(resolve: (result: Row[]) => unknown, reject: (error: unknown) => unknown) {
        return Promise.resolve().then(() => {
          if (!condition) throw new Error("Unbounded source/authority read forbidden");
          const check = predicate(table, condition);
          reads.push({ table, fields, sql: check.sql, params: check.params, distinct, limit, offset });
          const filtered = tableRows(table).filter(check.test);
          if (fields?.count instanceof SQL && dialect.sqlToQuery(fields.count).sql === "COUNT(*)") return [{ count: filtered.length }];
          const sortKeys = orders.map(order => {
            const match = /^`[^`]+`\.`([^`]+)` asc$/.exec(dialect.sqlToQuery(order).sql);
            if (!match) throw new Error("Unknown ordering");
            return match[1];
          });
          filtered.sort((a, b) => {
            for (const key of sortKeys) {
              const cmp = typeof a[key] === "number" ? a[key] - b[key] : String(a[key]).localeCompare(String(b[key]));
              if (cmp) return cmp;
            }
            return 0;
          });
          let result = filtered.map(row => project(row, fields));
          if (distinct) result = result.filter((row, i) => result.findIndex(other => JSON.stringify(other) === JSON.stringify(row)) === i);
          return result.slice(offset, offset + limit);
        }).then(resolve, reject);
      },
    };
    return chain;
  };
  const db = {
    select: vi.fn((fields?: Row) => select(fields)),
    selectDistinct: vi.fn((fields: Row) => select(fields, true)),
    insert: vi.fn((table: unknown) => {
      if (table !== suppliers) throw new Error("Non-supplier writes forbidden");
      return { values: async (values: Row) => {
        writes.push({ kind: "insert", values: { ...values } });
        const id = 100 + writes.length;
        supplierRows.push({ ...base, ...values, id, travelTypes: values.travelTypes ?? null });
        return [{ insertId: id }];
      } };
    }),
    update: vi.fn((table: unknown) => {
      if (table !== suppliers) throw new Error("Non-supplier writes forbidden");
      return { set: (values: Row) => ({ where: async (condition: SQL) => {
        const check = predicate(table, condition);
        writes.push({ kind: "update", values: { ...values } });
        const defined = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
        for (const row of supplierRows.filter(check.test)) Object.assign(row, defined);
      } }) };
    }),
    execute: () => { throw new Error("Raw SQL forbidden"); },
    delete: () => { throw new Error("Deletes forbidden"); },
  };
  external.getDb.mockResolvedValue(db);
  const enableStaff = (resourceAccess = true) => {
    const member: Row = { id: 50, ownerUserId: 10, staffUserId: 20, status: "active", revision: 1, orbitRequested: false,
      permissions: { ...DEFAULT_BUSINESS_STAFF_PERMISSIONS, resourceAccess } };
    rows.set(businessStaffMemberships, [member]);
    return member;
  };
  return { db, rows, reads, writes, supplierRows, enableStaff };
}
const supplierReads = (f: ReturnType<typeof fixture>) => f.reads.filter(read => read.table === suppliers);
const ids = (result: Awaited<ReturnType<ReturnType<typeof caller>["list"]>>) => result.suppliers.map(row => row.id);
beforeEach(() => {
  vi.clearAllMocks();
  external.getDb.mockImplementation(() => { throw new Error("Live DB forbidden without fixture"); });
  for (const fn of [external.email, external.model, external.storage]) fn.mockImplementation(() => { throw new Error("External operation forbidden"); });
});
afterEach(() => {
  expect(external.email).not.toHaveBeenCalled(); expect(external.model).not.toHaveBeenCalled(); expect(external.storage).not.toHaveBeenCalled();
});

describe("supplier directory filters use real router caller and actual SQL shape", () => {
  it("old clients retain default pagination, active source and legacy filtering", async () => {
    const f = fixture();
    const result = await caller().list({});
    expect(ids(result)).toEqual([1, 2, 3, 4, 5, 7]);
    expect(result).toMatchObject({ total: 6, page: 1, pageSize: 24, totalPages: 1, agentStage: 1 });
    expect(result.suppliers.find(row => row.id === 4)?.travelTypes).toBeNull();
    for (const read of supplierReads(f)) {
      expect(read.sql).toBe("`suppliers`.`isActive` = ?"); expect(read.params).toEqual([1]);
    }
    expect(ids(await caller().list({ category: "Legacy", location: "France", search: "Alpha" }))).toEqual([1]);
    expect(ids(await caller().list({ preferredOnly: false }))).toEqual(ids(result));
    expect(f.writes).toEqual([]);
  });
  it.each([
    ["Beach", [1, 5]], ["Family", [1, 2]], ["Beach holidays", [3]], ["Extended Family", [3]],
    ["City breaks", [2]], ["Rail", [5]], ["beach", []], ["missing", []],
  ] as const)("matches exactly the semicolon token %s, not a substring", async (travelType, expected) => {
    const f = fixture(); const result = await caller().list({ travelType });
    expect(ids(result)).toEqual(expected); expect(result.total).toBe(expected.length);
    const reads = supplierReads(f); expect(reads).toHaveLength(2);
    expect(reads[0].sql).toBe(reads[1].sql); expect(reads[0].params).toEqual(reads[1].params);
    expect(reads[0].sql).toContain("LOCATE(CAST(CONCAT(';', ?, ';') AS BINARY)");
    expect(reads[0].sql).toContain("COALESCE(`suppliers`.`travelTypes`, '')");
    expect(reads[0].sql).not.toMatch(/like/i); expect(reads[0].params).toEqual([1, travelType]);
  });
  it.each(["%", "_", "100%", "under_score", "Back\\slash", "O'Brien", "' OR 1=1 --"])("keeps potential pattern/injection %j literal and parameterized", async travelType => {
    const f = fixture(); const result = await caller().list({ travelType });
    expect(ids(result)).toEqual(["100%", "under_score", "Back\\slash", "O'Brien"].includes(travelType) ? [7] : []);
    for (const read of supplierReads(f)) {
      expect(read.sql).not.toContain(travelType); expect(read.params).toEqual([1, travelType]);
    }
  });
  it.each([";", "Beach;Family", "Beach;", ";Beach", "", " ", "x".repeat(81), "Beach\nFamily", "Beach\u0000"])("rejects invalid single-token filter %j before supplier reads", async travelType => {
    const f = fixture();
    await expect(caller(user(30, "admin")).list({ travelType })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(supplierReads(f)).toEqual([]); expect(f.writes).toEqual([]);
  });
  it("trims a selected tag and combines search/category/location/preferred in the database for both count and page", async () => {
    const f = fixture();
    const result = await caller().list({ travelType: " Family ", preferredOnly: true, category: "Tours", location: "France", search: "Synthetic", pageSize: 1 });
    expect(ids(result)).toEqual([1]); expect(result).toMatchObject({ total: 1, totalPages: 1, pageSize: 1 });
    const [page, count] = supplierReads(f);
    expect(page.sql).toEqual(count.sql); expect(page.params).toEqual(count.params);
    expect(page.params).toEqual([1, "%Synthetic%", "%Synthetic%", "%Synthetic%", "%Synthetic%", "%Tours%", "%France%", "Family", true]);
    expect(page.sql).toContain("`suppliers`.`isPreferredPartner` = ?");
    expect(page.limit).toBe(1); expect(count.limit).toBe(Infinity);
  });
  it("counts the entire filtered source before pagination and handles empty later pages", async () => {
    const f = fixture(); const api = caller();
    const first = await api.list({ travelType: "Beach", preferredOnly: true, pageSize: 1 });
    const second = await api.list({ travelType: "Beach", preferredOnly: true, pageSize: 1, page: 2 });
    const third = await api.list({ travelType: "Beach", preferredOnly: true, pageSize: 1, page: 3 });
    expect(ids(first)).toEqual([1]); expect(ids(second)).toEqual([5]); expect(ids(third)).toEqual([]);
    for (const result of [first, second, third]) expect(result).toMatchObject({ total: 2, totalPages: 2 });
    expect(supplierReads(f).filter(read => !read.fields?.count).map(read => read.offset)).toEqual([0, 1, 2]);
  });
  it.each([{ preferredOnly: "true" }, { preferredOnly: null }, { page: 0 }, { pageSize: 101 }, { travelType: null }])("rejects invalid bounded filter contract %j", async input => {
    const f = fixture(); await expect(caller(user(30, "admin")).list(input as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(supplierReads(f)).toEqual([]);
  });
});

describe("supplier travel-type facet and existing authorization boundaries", () => {
  it("returns distinct stored active travel labels, never suggestions, categories or inactive-only tags", async () => {
    const f = fixture(); f.supplierRows.push({ ...f.supplierRows[0], id: 8 });
    expect(await caller().travelTypes()).toEqual(["100%", "Back\\slash", "Beach", "Beach holidays", "City breaks", "Extended Family", "Family", "O'Brien", "Rail", "under_score"]);
    const reads = supplierReads(f); expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ distinct: true, sql: "`suppliers`.`isActive` = ?", params: [1] });
    expect(Object.keys(reads[0].fields!)).toEqual(["travelTypes"]);
    expect(reads[0].fields!.travelTypes).toBe(suppliers.travelTypes);
    expect(f.reads.some(read => read.table === agentSupplierStages)).toBe(true);
  });
  it("has an empty facet when no active supplier has travel types", async () => {
    const f = fixture(); for (const row of f.supplierRows) if (row.isActive) row.travelTypes = null;
    expect(await caller().travelTypes()).toEqual([]);
  });
  it("denies unauthenticated list and facet without any database read", async () => {
    const f = fixture();
    await expect(caller(null).list({})).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller(null).travelTypes()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(f.reads).toEqual([]);
  });
  it("keeps stage-based login and admin credentials unchanged while travel labels are public", async () => {
    const f = fixture(); const api = caller();
    const stage1 = (await api.list({ travelType: "Beach", preferredOnly: true })).suppliers[0];
    expect(stage1.travelTypes).toBe("Beach;Family");
    for (const key of ["agencyId", "loginUsername", "loginPassword", "adminUsername", "adminPassword", "adminNotes"]) expect((stage1 as Row)[key]).toBeNull();
    f.rows.get(agentSupplierStages)![0].stage = 3;
    const stage3 = await api.get({ id: 1 });
    expect(stage3.loginPassword).toBe("SYNTHETIC-PRIVATE-loginPassword"); expect(stage3.adminPassword).toBeNull();
    for (const role of ["admin", "super_admin"] as const) {
      const admin = await caller(user(30, role)).get({ id: 1 });
      expect(admin.adminPassword).toBe("SYNTHETIC-PRIVATE-adminPassword"); expect(admin.travelTypes).toBe("Beach;Family");
    }
  });
  it("business staff filtered list/get/preferred retain public travel types through positive projections, never stored secrets or owner stage", async () => {
    const f = fixture(); f.enableStaff();
    f.rows.get(agentSupplierStages)![0].stage = 3;
    const api = caller();
    const list = await api.list({ travelType: "Beach", preferredOnly: true });
    const detail = await api.get({ id: 1 }); const preferred = await api.preferredPartners();
    expect(ids(list)).toEqual([1, 5]); expect(list.agentStage).toBe(0);
    for (const row of [...list.suppliers, detail, ...preferred]) {
      for (const key of privateKeys) expect((row as Row)[key]).toBeNull();
      expect(row.requiresLoginRequest).toBe(false); expect(row).not.toHaveProperty("futurePrivateColumn");
      expect(JSON.stringify(row)).not.toContain("SYNTHETIC-PRIVATE");
    }
    expect(detail.travelTypes).toBe("Beach;Family");
    expect(f.reads.some(read => read.table === agentSupplierStages)).toBe(false);
    for (const read of supplierReads(f).filter(read => !read.fields?.count)) {
      expect(read.fields!.travelTypes).toBe(suppliers.travelTypes);
      for (const key of privateKeys) expect(dialect.sqlToQuery(read.fields![key]).sql).toBe("NULL");
    }
  });
  it.each(["permission_false", "revoked", "owner_inactive"])("denies resource reads after %s before supplier reads", async reason => {
    const f = fixture(); const member = f.enableStaff();
    if (reason === "permission_false") member.permissions.resourceAccess = false;
    if (reason === "revoked") member.status = "revoked";
    if (reason === "owner_inactive") f.rows.get(users)![0].isActive = false;
    await expect(caller().list({ travelType: "Beach" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller().travelTypes()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(supplierReads(f)).toEqual([]);
  });
  it("allows the exact mounted travelTypes facet with resourceAccess, and rechecks the supplier guard after the global boundary", async () => {
    const f = fixture(); f.enableStaff();
    expect(await caller().travelTypes()).toContain("Beach");
    const read = supplierReads(f)[0];
    expect(read.fields).toEqual({ travelTypes: suppliers.travelTypes });
    const { assertBusinessStaffRouteAllowed } = await import("./business-staff-access");
    await expect(assertBusinessStaffRouteAllowed(user(), "suppliers.travelTypes.extra")).rejects.toMatchObject({ code: "FORBIDDEN" });
    f.reads.length = 0;
    let membershipReads = 0;
    const originalSelect = f.db.select.getMockImplementation()!;
    f.db.select.mockImplementation((fields?: Row) => {
      const chain = originalSelect(fields);
      const originalFrom = chain.from;
      chain.from = (table: unknown) => {
        if (table === businessStaffMemberships && fields?.staffUserId === businessStaffMemberships.staffUserId && ++membershipReads === 2)
          f.rows.get(businessStaffMemberships)![0].permissions.resourceAccess = false;
        return originalFrom(table);
      };
      return chain;
    });
    await expect(caller().travelTypes()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(supplierReads(f)).toEqual([]);
  });
  it("adds only public travel labels/facet to the read-only bot while preserving supplier projection and all write denials", async () => {
    const f = fixture(); const api = caller({ ...user(30, "super_admin"), email: READ_ONLY_PORTAL_EMAIL });
    const result = await api.list({ travelType: "Beach", preferredOnly: true });
    expect(ids(result)).toEqual([1, 5]);
    for (const row of result.suppliers) {
      expect(row).not.toHaveProperty("loginPassword"); expect(row).not.toHaveProperty("adminNotes");
      expect(row.travelTypes).toContain("Beach");
    }
    expect(await api.travelTypes()).toContain("Beach");
    await expect(api.create({ name: "Denied", travelTypes: "Beach" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.update({ id: 1, travelTypes: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.writes).toEqual([]);
  });
});

describe("additive supplier create/update contracts", () => {
  it("old create clients omit travelTypes and retain existing defaults and category/location bytes", async () => {
    const f = fixture(); const api = caller(user(30, "admin"));
    expect(await api.create({ name: "Old client", categories: " Legacy ;; Mixed ", locations: " UK ; France " })).toEqual({ id: 101 });
    expect(f.writes[0].values).toEqual({ name: "Old client", categories: " Legacy ;; Mixed ", locations: " UK ; France ", credentialStage: 2, isActive: 1, sortOrder: 0 });
    expect(f.writes[0].values).not.toHaveProperty("travelTypes");
    expect(f.supplierRows.find(row => row.id === 101)?.travelTypes).toBeNull();
  });
  it("an omitted update leaves existing travelTypes untouched, including an explicit undefined", async () => {
    const f = fixture(); const api = caller(user(30, "super_admin"));
    await api.update({ id: 1, name: "Renamed" });
    expect(f.writes[0].values).toEqual({ name: "Renamed" }); expect(f.supplierRows[0].travelTypes).toBe("Beach;Family");
    await api.update({ id: 1, name: "Again", travelTypes: undefined });
    // Zod can retain an explicitly present undefined key; Drizzle ignores undefined setters.
    expect(f.writes[1].values.travelTypes).toBeUndefined();
    expect(f.supplierRows[0].travelTypes).toBe("Beach;Family");
  });
  it.each([null, "", " ; ; "])("supports explicit nullable/blank clearing %j", async travelTypes => {
    const f = fixture(); const api = caller(user(30, "admin"));
    await api.update({ id: 1, travelTypes }); expect(f.writes[0].values).toEqual({ travelTypes: null });
    expect(f.supplierRows[0].travelTypes).toBeNull();
    await api.create({ name: "Clear", travelTypes }); expect(f.writes[1].values.travelTypes).toBeNull();
  });
  it("normalizes only travelTypes and preserves all old credential/partner/category/location fields", async () => {
    const f = fixture(); const api = caller(user(30, "admin"));
    const input = { travelTypes: " Beach ; Family ; Beach ;; Custom type ", categories: " Legacy ; Value ", locations: " UK ; Somewhere ", loginPassword: "Retained synthetic password", credentialStage: 3, isPreferredPartner: true };
    await api.create({ name: "New", ...input }); await api.update({ id: 1, ...input });
    for (const write of f.writes) expect(write.values).toMatchObject({ ...input, travelTypes: "Beach;Family;Custom type" });
    expect(ids(await api.list({ travelType: "Custom type" }))).toEqual([1, 101]);
  });
  it.each(["x".repeat(2001), "x".repeat(81), "Beach\nFamily", "Beach\u0000Family", 123, ["Beach"]])("rejects invalid bounded travelTypes %j without writes", async travelTypes => {
    const f = fixture(); const api = caller(user(30, "admin"));
    await expect(api.create({ name: "Invalid", travelTypes } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.update({ id: 1, travelTypes } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.writes).toEqual([]);
  });
  it("accepts the documented maximum raw length and per-token length", async () => {
    const f = fixture(); const api = caller(user(30, "admin"));
    await api.create({ name: "Bounded", travelTypes: Array(25).fill("x".repeat(79)).join(";") + ";" });
    expect(f.writes[0].values.travelTypes).toBe("x".repeat(79));
    await api.update({ id: 1, travelTypes: "x".repeat(80) }); expect(f.writes[1].values.travelTypes).toHaveLength(80);
  });
  it.each(["agent", "business_staff", "anonymous"])("denies travel-type create/update from %s", async actor => {
    const f = fixture(); if (actor === "business_staff") f.enableStaff();
    const api = caller(actor === "anonymous" ? null : user());
    await expect(api.create({ name: "Denied", travelTypes: "Beach" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.update({ id: 1, travelTypes: "Beach" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.writes).toEqual([]); expect(supplierReads(f)).toEqual([]);
  });
});

// Opt-in only under `manus-test-db run --empty --db supplier_travel_types_synthetic`.
// This never imports Portal DB/bootstrap or accepts a non-loopback/shared DSN.
describe.runIf(process.env.SUPPLIER_EPHEMERAL_SQL_TEST === "1")("ephemeral MySQL supplier migration and actual router SQL", () => {
  it("preserves synthetic legacy rows/columns, starts all tags NULL and executes exact filters/counts/pagination", async () => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    expect(url.hostname).toBe("127.0.0.1");
    expect(url.pathname).toBe("/supplier_travel_types_synthetic");
    expect(url.password).toBe("");
    expect(process.env.DRIZZLE_DATABASE_URL).toBe(process.env.DATABASE_URL);
    const { createConnection } = await import("mysql2/promise");
    const { readFile } = await import("node:fs/promises");
    const connection = await createConnection(url.toString());
    try {
      const [existing] = await connection.query("SHOW TABLES");
      expect(existing).toEqual([]); // --empty, never reuse an existing database.
      await connection.query(`CREATE TABLE suppliers (
        id int PRIMARY KEY, name varchar(255) NOT NULL, description text NULL,
        categories text NULL, locations text NULL, accountManager varchar(255) NULL,
        isActive int NOT NULL DEFAULT 1, sortOrder int NOT NULL DEFAULT 0,
        isPreferredPartner boolean NOT NULL DEFAULT false
      ) COLLATE utf8mb4_general_ci`);
      const f = fixture();
      for (const row of f.supplierRows) {
        await connection.execute("INSERT INTO suppliers (id, name, description, categories, locations, accountManager, isActive, sortOrder, isPreferredPartner) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [row.id, row.name, row.description, row.categories, row.locations, row.accountManager, row.isActive, row.sortOrder, row.isPreferredPartner]);
      }
      const [beforeRows] = await connection.query("SELECT * FROM suppliers ORDER BY id");
      const [beforeColumns] = await connection.query("SHOW COLUMNS FROM suppliers");
      const ddl = await readFile(new URL("../scripts/sql/supplier-travel-types.sql", import.meta.url), "utf8");
      expect(ddl).toBe("ALTER TABLE suppliers ADD COLUMN travelTypes text NULL;\n");
      await connection.query(ddl);
      const [afterRows] = await connection.query("SELECT * FROM suppliers ORDER BY id");
      expect((afterRows as Row[]).map(({ travelTypes, ...row }) => row)).toEqual(beforeRows);
      expect((afterRows as Row[]).every(row => row.travelTypes === null)).toBe(true);
      const [afterColumns] = await connection.query("SHOW COLUMNS FROM suppliers");
      expect((afterColumns as Row[]).slice(0, -1)).toEqual(beforeColumns);
      expect((afterColumns as Row[]).at(-1)).toMatchObject({ Field: "travelTypes", Type: "text", Null: "YES", Default: null });
      await connection.execute("INSERT INTO suppliers (id, name) VALUES (?, ?)", [100, "Old client after migration"]);
      const [omitted] = await connection.query("SELECT travelTypes FROM suppliers WHERE id = 100");
      expect(omitted).toEqual([{ travelTypes: null }]);
      for (const row of f.supplierRows) await connection.execute("UPDATE suppliers SET travelTypes = ? WHERE id = ?", [row.travelTypes, row.id]);
      const api = caller(user(30, "admin"));
      const queries: Array<{ input: Parameters<typeof api.list>[0]; expected: number[] }> = [
        { input: { travelType: "Beach" }, expected: [1, 5] },
        { input: { travelType: "beach" }, expected: [] },
        { input: { travelType: "Family" }, expected: [1, 2] },
        { input: { travelType: "Beach holidays" }, expected: [3] },
        { input: { travelType: "%" }, expected: [] },
        { input: { travelType: "_" }, expected: [] },
        { input: { travelType: "100%" }, expected: [7] },
        { input: { travelType: "under_score" }, expected: [7] },
        { input: { travelType: "Back\\slash" }, expected: [7] },
        { input: { travelType: "O'Brien" }, expected: [7] },
        { input: { travelType: "' OR 1=1 --" }, expected: [] },
        { input: { travelType: " Family ", preferredOnly: true, category: "Tours", location: "France", search: "Synthetic" }, expected: [1] },
        { input: { travelType: "Beach", preferredOnly: true, pageSize: 1, page: 2 }, expected: [5] },
      ];
      for (const { input, expected } of queries) {
        f.reads.length = 0;
        const result = await api.list(input);
        const [page, count] = supplierReads(f);
        const [actualRows] = await connection.query(`SELECT id FROM suppliers WHERE ${page.sql} ORDER BY sortOrder, name LIMIT ? OFFSET ?`,
          [...page.params, result.pageSize, (result.page - 1) * result.pageSize]);
        expect((actualRows as Row[]).map(row => row.id)).toEqual(expected);
        const [actualCount] = await connection.execute(`SELECT COUNT(*) AS total FROM suppliers WHERE ${count.sql}`, count.params);
        expect(Number((actualCount as Row[])[0].total)).toBe(result.total);
      }
      const [facet] = await connection.query("SELECT DISTINCT travelTypes FROM suppliers WHERE isActive = 1");
      expect((facet as Row[]).some(row => String(row.travelTypes).includes("Inactive-only"))).toBe(false);
      await connection.execute("UPDATE suppliers SET travelTypes = ? WHERE id = ?", [null, 1]);
      const [cleared] = await connection.query("SELECT travelTypes, categories, locations FROM suppliers WHERE id = 1");
      expect(cleared).toEqual([{ travelTypes: null, categories: f.supplierRows[0].categories, locations: f.supplierRows[0].locations }]);
      console.log("EPHEMERAL SUPPLIER SQL PASS: additive ALTER, 7 legacy rows/9 columns preserved, NULL default/clear, 13 actual-router SQL filter+count/page checks; no shared DB or Portal bootstrap.");
    } finally {
      await connection.end();
    }
  }, 30_000);
});
