import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { TRPCError } from "@trpc/server";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const offline = vi.hoisted(() => ({
  database: null as any,
  storage: vi.fn(async (key: string) => ({
    url: "https://offline.invalid/" + key,
  })),
}));
vi.mock("mysql2/promise", () => ({ default: { createPool: () => ({}) } }));
vi.mock("drizzle-orm/mysql2", () => ({
  drizzle: () =>
    new Proxy({}, { get: (_target, key) => offline.database[key] }),
}));
vi.mock("./storage", () => ({ storageGet: offline.storage }));
import * as helpers from "./db";

const dialect = new MySqlDialect();
const savedDatabaseUrl = process.env.DATABASE_URL;
const oldOwner = 10;
const newOwner = 20;
const bookingId = 100;
let rows: Record<string, any[]>;
let reads: string[];
const booking = { id: bookingId, agentId: newOwner };
const item = (id: number, agentId: number, status = "pending") => ({
  id,
  agentId,
  bookingId,
  status,
  supplierName: "Synthetic supplier",
  amount: "100.00",
  createdAt: new Date("2026-12-01T00:00:00Z"),
});
const document = (id: number, reimbursementItemId: number) => ({
  id,
  reimbursementItemId,
  bookingId,
  fileName: "Synthetic.pdf",
  fileKey: "evidence/" + id,
  fileUrl: "https://offline.invalid/original/" + id,
  createdAt: new Date("2026-12-01T00:00:00Z"),
});

function query() {
  let table = "";
  let condition: any;
  let limit = Number.POSITIVE_INFINITY;
  const chain: any = {
    from(value: any) {
      table = getTableName(value);
      return chain;
    },
    where(value: any) {
      condition = value;
      return chain;
    },
    orderBy() {
      return chain;
    },
    limit(value: number) {
      limit = value;
      return chain;
    },
    then(resolve: any, reject: any) {
      reads.push(table);
      let result = [...(rows[table] ?? [])];
      if (condition) {
        const compiled = dialect.sqlToQuery(condition);
        const fields = Array.from(
          compiled.sql.matchAll(/`[^`]+`\.`([^`]+)` = \?/g),
          match => match[1]
        );
        if (fields.length !== compiled.params.length)
          throw new Error("Unsupported fixture predicate: " + compiled.sql);
        result = result.filter(row =>
          fields.every((field, index) => row[field] === compiled.params[index])
        );
      }
      return Promise.resolve(result.slice(0, limit)).then(resolve, reject);
    },
  };
  return chain;
}

/** Execute the actual production callback, injecting only its external dependencies. */
function reimbursementCallback(
  name: string,
  dependencies: Record<string, any>
) {
  const source = ts.createSourceFile(
    "routers.ts",
    readFileSync(new URL("./routers.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true
  );
  let callback: ts.ArrowFunction | undefined;
  const find = (node: ts.Node) => {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(source) === "reimbursements" &&
      ts.isCallExpression(node.initializer)
    ) {
      const object = node.initializer.arguments[0];
      if (object && ts.isObjectLiteralExpression(object)) {
        const property = object.properties.find(
          value =>
            ts.isPropertyAssignment(value) &&
            value.name.getText(source) === name
        ) as ts.PropertyAssignment | undefined;
        if (
          property &&
          ts.isCallExpression(property.initializer) &&
          ts.isArrowFunction(property.initializer.arguments[0])
        )
          callback = property.initializer.arguments[0];
      }
    }
    ts.forEachChild(node, find);
  };
  find(source);
  if (!callback)
    throw new Error("Actual reimbursement callback missing: " + name);
  const compiled = ts.transpileModule(
    "const handler = " + callback.getText(source) + ";",
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    }
  ).outputText;
  return new Function(
    ...Object.keys(dependencies),
    "require",
    compiled + "return handler;"
  )(...Object.values(dependencies), (path: string) => {
    if (path === "./db") return helpers;
    throw new Error("Unexpected dynamic dependency: " + path);
  });
}

const access = vi.fn(async (ctx: any, current: any) => {
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });
  if (
    !["admin", "super_admin"].includes(ctx.user.role) &&
    ctx.user.id !== current.agentId
  )
    throw new TRPCError({ code: "FORBIDDEN" });
  return { managed: !!ctx.managed, ownerUserId: current.agentId };
});
const dependencies = () => ({
  TRPCError,
  getBookingById: vi.fn(async () => booking),
  assertFormalBookingAccess: access,
  getReimbursementsByBooking: helpers.getReimbursementsByBooking,
  sharedReimbursementAttachmentUrl: (doc: any) => "/private/" + doc.id,
});
const context = (role: string, id = newOwner, managed = false) => ({
  user: { id, role },
  managed,
});

beforeAll(() => {
  process.env.DATABASE_URL =
    "mysql://synthetic:synthetic@offline.invalid/synthetic";
});
afterAll(() => {
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});
beforeEach(() => {
  vi.clearAllMocks();
  rows = {
    reimbursement_items: [item(1, oldOwner), item(2, newOwner)],
    reimbursement_item_docs: [document(11, 1), document(12, 2)],
  };
  reads = [];
  offline.database = {
    select: query,
    update: () => {
      throw new Error(
        "Read-only visibility must never update a financial payee"
      );
    },
  };
});

describe("reimbursement visibility after an authorized booking handover", () => {
  it("new payee sees only their own reimbursements, never signs historical payee documents", async () => {
    const result = await helpers.getReimbursementsByBooking(
      bookingId,
      newOwner
    );
    expect(result.map(value => value.id)).toEqual([2]);
    expect(result[0].docs.map((value: any) => value.id)).toEqual([12]);
    expect(offline.storage.mock.calls.map(value => value[0])).toEqual([
      "evidence/12",
    ]);
    expect(rows.reimbursement_items.map(value => value.agentId)).toEqual([
      oldOwner,
      newOwner,
    ]);
  });
  it("historical-only rows return an empty new-agent list without reading or signing documents", async () => {
    rows.reimbursement_items = [item(1, oldOwner, "paid")];
    expect(
      await helpers.getReimbursementsByBooking(bookingId, newOwner)
    ).toEqual([]);
    expect(reads).toEqual(["reimbursement_items"]);
    expect(offline.storage).not.toHaveBeenCalled();
  });
  it("admin helper access retains both original and current reimbursement payees and documents", async () => {
    const result = await helpers.getReimbursementsByBooking(bookingId);
    expect(result.map(value => value.agentId)).toEqual([oldOwner, newOwner]);
    expect(
      result.flatMap(value => value.docs.map((doc: any) => doc.id))
    ).toEqual([11, 12]);
    expect(offline.storage).toHaveBeenCalledTimes(2);
  });
  it("never presigns orphan or other-booking evidence", async () => {
    rows.reimbursement_item_docs.push(document(13, 999), {
      ...document(14, 2),
      bookingId: 999,
    });
    await helpers.getReimbursementsByBooking(bookingId, newOwner);
    expect(offline.storage.mock.calls.map(value => value[0])).toEqual([
      "evidence/12",
    ]);
  });
  it.each(["admin", "super_admin"])(
    "actual %s list callback retains historical evidence access after booking authorization",
    async role => {
      const callback = reimbursementCallback("getByBooking", dependencies());
      const result = await callback({
        input: { bookingId },
        ctx: context(role),
      });
      expect(result.map((value: any) => value.id)).toEqual([1, 2]);
      expect(access).toHaveBeenCalledTimes(1);
    }
  );
  it("actual new-agent list callback filters historical payee evidence", async () => {
    const callback = reimbursementCallback("getByBooking", dependencies());
    const result = await callback({
      input: { bookingId },
      ctx: context("agent"),
    });
    expect(result.map((value: any) => value.id)).toEqual([2]);
    expect(offline.storage).toHaveBeenCalledTimes(1);
  });
  it("actual list callback denies the previous owner before any reimbursement/document read", async () => {
    const callback = reimbursementCallback("getByBooking", dependencies());
    await expect(
      callback({ input: { bookingId }, ctx: context("agent", oldOwner) })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(reads).toEqual([]);
    expect(offline.storage).not.toHaveBeenCalled();
  });
  it.each(["admin", "super_admin"])(
    "actual %s document callback can read preserved original-payee evidence",
    async role => {
      const callback = reimbursementCallback("getItemDocs", dependencies());
      const result = await callback({
        input: { bookingId, reimbursementItemId: 1 },
        ctx: context(role),
      });
      expect(result.map((value: any) => value.id)).toEqual([11]);
      expect(offline.storage.mock.calls.map(value => value[0])).toEqual([
        "evidence/11",
      ]);
    }
  );
  it.each([false, true])(
    "new agent/business staff cannot read historical payee evidence (managed=%s)",
    async managed => {
      const callback = reimbursementCallback("getItemDocs", dependencies());
      await expect(
        callback({
          input: { bookingId, reimbursementItemId: 1 },
          ctx: context("agent", newOwner, managed),
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(offline.storage).not.toHaveBeenCalled();
    }
  );
  it("admin document access still rejects an item from a different booking", async () => {
    const callback = reimbursementCallback("getItemDocs", dependencies());
    await expect(
      callback({
        input: { bookingId: 999, reimbursementItemId: 1 },
        ctx: context("admin"),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(offline.storage).not.toHaveBeenCalled();
  });
});
