import { readFileSync } from "node:fs";
import { TRPCError } from "@trpc/server";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { PDFDocument } from "pdf-lib";
import { PDFParse } from "pdf-parse";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const external = vi.hoisted(() => ({
  getDb: vi.fn(), authenticate: vi.fn(), verify: vi.fn(),
  forbidden: vi.fn(() => { throw new Error("Unexpected mutation, persistence, provider or network access"); }),
}));
vi.mock("./_core/sdk", () => ({ sdk: { authenticateRequest: external.authenticate, verifySession: external.verify } }));
vi.mock("./db", async importOriginal => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...Object.fromEntries(Object.entries(original).map(([name, value]) => [name, typeof value === "function" ? external.forbidden : value])),
    getDb: external.getDb,
  };
});
vi.mock("mysql2/promise", () => ({ default: { createPool: external.forbidden, createConnection: external.forbidden }, createPool: external.forbidden, createConnection: external.forbidden }));
vi.mock("./storage", () => ({ storagePut: external.forbidden, storagePutEncrypted: external.forbidden, storageGetRawBounded: external.forbidden, decryptPrivateStoragePayload: external.forbidden }));
vi.mock("resend", () => ({ Resend: class { constructor() { external.forbidden(); } } }));

// The real remittance router, middleware, agreement guard, reader and PDF renderer run.
import { remittanceRouter } from "./remittance-router";
import { COOKIE_NAME } from "../shared/const";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";
import type { TrpcContext } from "./_core/context";

const admin = { id: 47, role: "super_admin", name: "Synthetic Admin", email: "admin@example.test", isActive: true, portalStatus: "active" };
type Row = Record<string, any>;
type ReadEvent = { table: string; fields: string[]; sql: string; params: unknown[]; limit: number; order: string[]; join?: string; joinSql?: string };
const dialect = new MySqlDialect();
function offlineDatabase() {
  const week = new Date("2026-12-21T00:00:00Z");
  const tables: Record<string, Row[]> = {
    bookings: [{ id: 123, agentId: 999, ptsRef: "SAME-REF", bankAccount: "DO NOT READ", notes: "PRIVATE" }, { id: 124, ptsRef: "SAME-REF" }],
    remittance_batches: [{ id: 1, name: "Older saved batch", weekOf: week }, { id: 2, name: "Newer saved batch", weekOf: week }],
    business_staff_memberships: [],
    remittance_lines: Array.from({ length: 16 }, (_, i) => ({
      id: i + 1, batchId: i > 7 ? 2 : 1, bookingId: 123, clientName: "Zoë Łukasz Иванова", ptsRef: "SAME-REF",
      agentName: "Saved payee", remit80: i === 0 ? null : "71.00", currency: "EUR", pushedToAgent: i % 2 === 0,
      pushedAt: new Date("2026-12-25T12:00:00Z"), returnDate: "31/12/2026", pax: 0, totalIn: "1000.13", totalOut: "600.27",
      sfi: "1.11", safi: null, ptrc: "0.00", pts: "4.44", vatFromPts: "5.55", remittance: "94.87", vatFromPortal: "0.00", jlt20: "23.87",
      agentEmail: "PRIVATE", adminNotes: "DO NOT READ", processingClaimId: 888,
    })),
  };
  tables.remittance_lines.push(
    { ...tables.remittance_lines[0], id: 90, bookingId: 124, batchId: 2, clientName: "OTHER BOOKING — private" },
    { ...tables.remittance_lines[0], id: 91, bookingId: null },
    { ...tables.remittance_lines[0], id: 92, batchId: 404 },
  );
  const events: ReadEvent[] = [];
  const controls: { failTable?: string; beforeRead?: (table: string) => void } = {};
  const compile = (sql: any) => dialect.sqlToQuery(sql);
  function matches(where: any, row: Row, table: string) {
    const query = compile(where);
    let index = 0;
    return query.sql.replace(/`/g, "").split(/\s+and\s+/i).map(part => {
      const match = /^(\w+)\.(\w+)\s*(=|<)\s*\?$/.exec(part.trim().replace(/^\(+|\)+$/g, ""));
      if (!match || match[1] !== table) throw new Error(`Unexpected offline predicate: ${part}`);
      const value = query.params[index++] as number;
      return match[3] === "=" ? row[match[2]] === value : row[match[2]] < value;
    }).every(Boolean);
  }
  const db = {
    insert: external.forbidden, update: external.forbidden, delete: external.forbidden,
    transaction: external.forbidden, execute: external.forbidden,
    select(fields: Row) {
      if (!fields || !Object.keys(fields).length) throw new Error("An explicit projection is required");
      let table: any, where: any, limit: number | undefined, order: any[] = [], join: any, joinCondition: any;
      const query: any = {
        from(value: any) { table = value; return query; },
        innerJoin(value: any, condition: any) { join = value; joinCondition = condition; return query; },
        where(value: any) { where = value; return query; },
        orderBy(...values: any[]) { order = values; return query; },
        limit(value: number) { limit = value; return query; },
        then(resolve: any, reject: any) {
          return Promise.resolve().then(() => {
            const name = getTableName(table);
            if (!["bookings", "remittance_lines", "business_staff_memberships"].includes(name) || !where || limit === undefined)
              throw new Error("Unbounded or unrelated read prohibited");
            controls.beforeRead?.(name);
            const condition = compile(where);
            const event = { table: name, fields: Object.keys(fields), ...condition, limit, order: order.map(value => compile(value).sql), join: join ? getTableName(join) : undefined, joinSql: join ? compile(joinCondition).sql : undefined };
            events.push(event as ReadEvent);
            if (controls.failTable === name) throw new Error("Synthetic database read failure");
            let rows = tables[name].filter(row => matches(where, row, name));
            if (join) {
              expect(getTableName(join)).toBe("remittance_batches");
              expect(compile(joinCondition).sql).toBe("`remittance_batches`.`id` = `remittance_lines`.`batchId`");
              rows = rows.filter(row => tables.remittance_batches.some(batch => batch.id === row.batchId));
            }
            if (order.length) {
              expect(order.map(value => compile(value).sql)).toEqual(["`remittance_lines`.`id` desc"]);
              rows.sort((a, b) => b.id - a.id);
            }
            return rows.slice(0, limit).map(row => Object.fromEntries(Object.entries(fields).map(([key, column]) => {
              const source = getTableName(column.table) === "remittance_batches" ? tables.remittance_batches.find(batch => batch.id === row.batchId)! : row;
              return [key, source[column.name]];
            })));
          }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  return { db, tables, events, controls };
}
let fixture: ReturnType<typeof offlineDatabase>;
function context(user: any = admin, cookie = ""): TrpcContext {
  return { user: user ? { ...user } : null, req: { headers: { cookie, host: "portal.example.test" }, protocol: "https" } as any, res: { setHeader: vi.fn() } as any };
}
const caller = (user: any = admin, cookie = "") => remittanceRouter.createCaller(context(user, cookie));
async function pdfText(base64: string) {
  const parser = new PDFParse({ data: Buffer.from(base64, "base64") });
  try { return (await parser.getText()).text.replace(/\s+/g, " "); }
  finally { await parser.destroy(); }
}
const listKeys = ["id", "batchName", "weekOf", "ptsRef", "clientName", "agentName", "remit80", "currency", "pushedToAgent", "pushedAt"];
beforeEach(() => {
  vi.clearAllMocks();
  fixture = offlineDatabase();
  external.getDb.mockReset().mockResolvedValue(fixture.db);
  external.authenticate.mockReset().mockResolvedValue({ ...admin });
  external.verify.mockReset().mockResolvedValue({});
  vi.stubGlobal("fetch", external.forbidden);
});
afterEach(() => { expect(external.forbidden).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

describe("actual remittance booking-copy tRPC queries", () => {
  it("returns only the exact saved booking’s projected lines newest first, with 10 + 1 cursor pagination", async () => {
    const first = await caller().getBookingCopies({ bookingId: 123 });
    expect(first.items.map(item => item.id)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7]);
    expect(first.nextCursor).toBe(7);
    for (const item of first.items) {
      expect(Object.keys(item)).toEqual(listKeys);
      expect(item.weekOf).toBeInstanceOf(Date);
      expect(item.remit80).toBe("71.00");
      expect(item.currency).toBe("EUR");
      expect(item.agentName).toBe("Saved payee");
      if (!item.pushedToAgent) expect(item.pushedAt).toBeNull();
    }
    const second = await caller().getBookingCopies({ bookingId: 123, cursor: first.nextCursor! });
    expect(second.items.map(item => item.id)).toEqual([6, 5, 4, 3, 2, 1]);
    expect(second.nextCursor).toBeNull();
    expect(second.items.at(-1)?.remit80).toBeNull();
    expect(fixture.events).toEqual([
      expect.objectContaining({ table: "bookings", fields: ["id"], sql: "`bookings`.`id` = ?", params: [123], limit: 1, order: [], join: undefined }),
      expect.objectContaining({ table: "remittance_lines", fields: listKeys, sql: "`remittance_lines`.`bookingId` = ?", params: [123], limit: 11, order: ["`remittance_lines`.`id` desc"], join: "remittance_batches" }),
      expect.objectContaining({ table: "bookings", fields: ["id"], params: [123], limit: 1 }),
      expect.objectContaining({ table: "remittance_lines", sql: "(`remittance_lines`.`bookingId` = ? and `remittance_lines`.`id` < ?)", params: [123, 7], limit: 11, join: "remittance_batches" }),
    ]);
    expect(external.authenticate).toHaveBeenCalledTimes(4);
  });
  it("has no next cursor for exactly ten lines and returns genuine empty only after a successful exact booking read", async () => {
    fixture.tables.remittance_lines = fixture.tables.remittance_lines.filter(line => line.id <= 10);
    expect((await caller().getBookingCopies({ bookingId: 123 })).nextCursor).toBeNull();
    fixture.tables.remittance_lines = [];
    expect(await caller().getBookingCopies({ bookingId: 123 })).toEqual({ items: [], nextCursor: null });
  });
  it("allows both genuine full administrator roles", async () => {
    external.authenticate.mockResolvedValue({ ...admin, role: "admin" });
    expect((await caller({ ...admin, role: "admin" }).getBookingCopies({ bookingId: 123 })).items).toHaveLength(10);
  });
  it.each([null, { ...admin, role: "agent" }, { ...admin, role: "staff" }, { ...admin, email: READ_ONLY_PORTAL_EMAIL }])("denies non-admin/anonymous/read-only context before any financial reads: %j", async actor => {
    await expect(caller(actor).getBookingCopies({ bookingId: 123 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(actor).downloadBookingCopy({ bookingId: 123, lineId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(external.getDb).not.toHaveBeenCalled();
    expect(external.authenticate).not.toHaveBeenCalled();
    expect(fixture.events).toEqual([]);
  });
  it.each([
    { id: 48 }, { id: -1 }, { role: "agent" }, { isActive: false },
    { portalStatus: "paused" }, { portalStatus: "suspended" }, { portalStatus: "cancelled" }, { email: READ_ONLY_PORTAL_EMAIL },
  ])("denies changed or revoked fresh authority before financial reads: %j", async changes => {
    external.authenticate.mockResolvedValue({ ...admin, ...changes });
    await expect(caller().getBookingCopies({ bookingId: 123 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller().downloadBookingCopy({ bookingId: 123, lineId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    if ("role" in changes && changes.role === "agent") {
      // The shared reader guard verifies business-staff authority before its final admin-role denial.
      expect(fixture.events).toHaveLength(2);
      expect(fixture.events.every(event => event.table === "business_staff_memberships" && event.limit === 2)).toBe(true);
    } else expect(external.getDb).not.toHaveBeenCalled();
  });
  it.each(["impersonatedBy", "supportImpersonation"])("denies signed %s support authority before DB reads", async claim => {
    external.verify.mockResolvedValue({ [claim]: 47 });
    const cookie = `${COOKIE_NAME}=synthetic-support-cookie`;
    await expect(caller(admin, cookie).getBookingCopies({ bookingId: 123 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(admin, cookie).downloadBookingCopy({ bookingId: 123, lineId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(external.authenticate).not.toHaveBeenCalled();
    expect(external.getDb).not.toHaveBeenCalled();
  });
  it("denies expired external authentication and unavailable authentication before finance", async () => {
    external.authenticate.mockRejectedValue(new TRPCError({ code: "FORBIDDEN", message: "Expired session" }));
    await expect(caller().getBookingCopies({ bookingId: 123 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    external.authenticate.mockRejectedValue(new Error("Authentication unavailable"));
    await expect(caller().downloadBookingCopy({ bookingId: 123, lineId: 1 })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(external.getDb).not.toHaveBeenCalled();
  });
  it.each([
    { bookingId: 0 }, { bookingId: -1 }, { bookingId: 1.2 }, { bookingId: "123" },
    { bookingId: 123, cursor: 0 }, { bookingId: 123, cursor: -1 }, { bookingId: 123, cursor: 0.5 },
    { bookingId: 123, cursor: "7" }, { bookingId: 123, batchId: 2 }, { bookingId: 123, cursor: null },
    { bookingId: Number.MAX_SAFE_INTEGER + 1 },
  ])("strictly rejects malformed list input %j", async input => {
    await expect(caller().getBookingCopies(input as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(external.getDb).not.toHaveBeenCalled();
    expect(external.authenticate).not.toHaveBeenCalled();
  });
  it.each([
    { bookingId: 0, lineId: 1 }, { bookingId: 123, lineId: 0 }, { bookingId: 123, lineId: -1 },
    { bookingId: 123, lineId: 0.5 }, { bookingId: 123, lineId: "1" }, { bookingId: 123, lineId: 1, batchId: 2 },
  ])("strictly rejects malformed download input %j", async input => {
    await expect(caller().downloadBookingCopy(input as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(external.getDb).not.toHaveBeenCalled();
  });
  it("checks exact booking existence with only ID and stops before reading financial rows for a missing booking", async () => {
    await expect(caller().getBookingCopies({ bookingId: 999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller().downloadBookingCopy({ bookingId: 999, lineId: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fixture.events.every(event => event.table === "bookings" && event.limit === 1)).toBe(true);
  });
  it("reports unavailable DB instead of a false empty list or missing copy", async () => {
    external.getDb.mockResolvedValue(null);
    await expect(caller().getBookingCopies({ bookingId: 123 })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    await expect(caller().downloadBookingCopy({ bookingId: 123, lineId: 1 })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
  it.each(["bookings", "remittance_lines"])("reports %s read failure rather than absence", async table => {
    fixture.controls.failTable = table;
    await expect(caller().getBookingCopies({ bookingId: 123 })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    await expect(caller().downloadBookingCopy({ bookingId: 123, lineId: 1 })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
  it.each([90, 91, 92, 999])("denies mismatched, unmatched, batchless or absent line %i using exact booking plus line predicates", async lineId => {
    await expect(caller().downloadBookingCopy({ bookingId: 123, lineId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fixture.events[1]).toMatchObject({ table: "remittance_lines", sql: "(`remittance_lines`.`bookingId` = ? and `remittance_lines`.`id` = ?)", params: [123, lineId], limit: 1, join: "remittance_batches" });
  });
  it("freshly reads only the selected line, preserves saved details and returns safe numeric filename and actual PDF", async () => {
    const before = structuredClone(fixture.tables);
    await caller().getBookingCopies({ bookingId: 123 });
    fixture.tables.remittance_lines[0].clientName = "Freshly saved client";
    const saved = structuredClone(fixture.tables);
    const output = await caller().downloadBookingCopy({ bookingId: 123, lineId: 1 });
    expect(Object.keys(output)).toEqual(["fileName", "pdfBase64"]);
    expect(output.fileName).toBe("jlt-remittance-booking-123-line-1.pdf");
    const document = await PDFDocument.load(Buffer.from(output.pdfBase64, "base64"));
    expect(document.getTitle()).toBe("JLT Group — Remittance copy");
    const text = await pdfText(output.pdfBase64);
    expect(text).toContain("Client: Freshly saved client");
    expect(text).toContain("Source currency: EUR");
    expect(text).toContain("Recorded agent: Saved payee");
    expect(text).toContain("Recorded agent share: Not recorded");
    expect(text).toContain("Recorded JLT share: 23.87");
    expect(text).not.toMatch(/PRIVATE|DO NOT READ|OTHER BOOKING|80%|20%/);
    expect(fixture.tables).toEqual(saved);
    expect(before.remittance_lines[0].clientName).not.toBe(saved.remittance_lines[0].clientName);
    expect(fixture.events[3]).toMatchObject({ params: [123, 1], limit: 1 });
    expect(fixture.events[3].fields).toEqual([...listKeys, "batchId", "returnDate", "pax", "totalIn", "totalOut", "sfi", "safi", "ptrc", "pts", "vatFromPts", "remittance", "vatFromPortal", "jlt20"]);
    expect(external.authenticate).toHaveBeenCalledTimes(5);
  });
  it("marks both private financial responses no-store", async () => {
    const ctx = context();
    const rpc = remittanceRouter.createCaller(ctx);
    await rpc.getBookingCopies({ bookingId: 123 });
    await rpc.downloadBookingCopy({ bookingId: 123, lineId: 1 });
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store, max-age=0");
  });
  it("withholds financial list results when authority expires during the read", async () => {
    external.authenticate.mockResolvedValueOnce({ ...admin }).mockResolvedValue({ ...admin, isActive: false });
    await expect(caller().getBookingCopies({ bookingId: 123 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fixture.events).toHaveLength(2);
  });
  it("withholds a copy if genuine authority is lost after asynchronous real PDF generation", async () => {
    external.authenticate.mockResolvedValueOnce({ ...admin }).mockResolvedValueOnce({ ...admin })
      .mockRejectedValue(new TRPCError({ code: "FORBIDDEN", message: "Expired during rendering" }));
    await expect(caller().downloadBookingCopy({ bookingId: 123, lineId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(external.authenticate).toHaveBeenCalledTimes(3);
    expect(fixture.events).toHaveLength(2);
  });
  it("never returns a successful copy when saved text cannot be represented losslessly", async () => {
    fixture.tables.remittance_lines[0].clientName = "Unsupported \u{1F9D1}";
    await expect(caller().downloadBookingCopy({ bookingId: 123, lineId: 1 })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
  it("registers only read queries and never reaches existing payout/matching/publication handlers", () => {
    expect(remittanceRouter._def.procedures.getBookingCopies._def.type).toBe("query");
    expect(remittanceRouter._def.procedures.downloadBookingCopy._def.type).toBe("query");
    const source = readFileSync(new URL("./booking-remittance.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\.mutation\(|\.insert\(|\.update\(|\.delete\(|\.transaction\(|remittance-payout|pushToAgents|commissionRatePct|agentEmail|adminNotes/);
    expect(source).toMatch(/await buildBookingRemittancePdf[\s\S]+await verifyAdmin\(ctx\)/);
  });
});
