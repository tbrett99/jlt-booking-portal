import { readFileSync, existsSync } from "node:fs";
import { TRPCError } from "@trpc/server";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bookings } from "../drizzle/schema";
import {
  PTS_REFERENCE_IMPORT_MAX_BYTES,
  PTS_REFERENCE_IMPORT_MAX_ROWS,
  ptsReferenceImportPrepareSchema,
  ptsReferenceImportApplySchema,
} from "../shared/pts-reference-import";

vi.mock("./db", () => ({
  getDb: vi.fn(() => {
    throw new Error("Live DB acquisition forbidden");
  }),
  getRawDbPool: vi.fn(() => {
    throw new Error("Live pool acquisition forbidden");
  }),
}));
import { getDb, getRawDbPool } from "./db";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";
import { bookingReferenceMatch } from "./booking-reference-guard";
import { PTS_BOOKING_EXPORT_HEADERS } from "./pts-booking-export-utils";
import {
  applyPtsReferenceImport,
  preparePtsReferenceImport,
  parsePtsReferenceImportCsv,
  matchPtsReferenceImportRows,
  PTS_REFERENCE_IMPORT_MAX_PROJECTION_ROWS,
  type PtsReferenceImportBookingProjection,
} from "./pts-reference-import";

const HEADER = "Payment Reference,PTS Reference";
const csv = (rows = "001,2T1") => `${HEADER}\r\n${rows}\r\n`;
const projection = (
  id: number,
  crmRef: string | null,
  ptsRef: string | null = null
) => ({ id, crmRef, ptsRef });
const match = (body: string, state: PtsReferenceImportBookingProjection[]) =>
  matchPtsReferenceImportRows(parsePtsReferenceImportCsv(csv(body)), state);
const actor = (patch: Record<string, unknown> = {}) => ({
  id: 7,
  role: "admin",
  isActive: 1,
  portalStatus: "active",
  email: "staff@example.test",
  mustChangePassword: 0,
  ...patch,
});
type Query = { connectionId: number; sql: string; params: unknown[] };
type State = {
  users: Record<string, any>[];
  bookings: Record<string, any>[];
  notes: Record<string, any>[];
};

/** External MySQL effects only: the real Drizzle dialect/session compiles and maps
 * every select/update/insert/transaction. The parser, matcher and shared lock and
 * uniqueness guard are never mocked. There is no network or live acquisition. */
function fixture(initial: Record<string, any>[] = [projection(1, "001")]) {
  let live: State = {
    users: [actor(), actor({ id: 8 })],
    bookings: structuredClone(initial),
    notes: [],
  };
  const queries: Query[] = [];
  const sequence: string[] = [];
  let nextConnection = 0;
  let lockOwner: number | null = null;
  const waiters: (() => void)[] = [];
  let beforeQuery:
    | ((query: Query, state: State) => void | Promise<void>)
    | undefined;
  let afterQuery:
    | ((query: Query, state: State) => void | Promise<void>)
    | undefined;
  const connections: any[] = [];
  const sqlRegex = (value: unknown) =>
    new RegExp(String(value).replaceAll("[[:space:]]", "\\s"), "i");
  function connection() {
    const id = ++nextConnection;
    let staged: State | null = null;
    const client = {
      release: vi.fn(() => {
        sequence.push(`release:${id}`);
      }),
      destroy: vi.fn(() => {
        sequence.push(`destroy:${id}`);
      }),
      async query(
        raw: string | { sql: string },
        params: unknown[] = []
      ): Promise<any> {
        const text = typeof raw === "string" ? raw : raw.sql;
        const query = { connectionId: id, sql: text, params };
        queries.push(query);
        await beforeQuery?.(query, staged ?? live);
        if (text === "SELECT GET_LOCK(?, ?) AS acquired") {
          while (lockOwner !== null)
            await new Promise<void>(resolve => waiters.push(resolve));
          lockOwner = id;
          sequence.push(`lock:${id}`);
          return [[{ acquired: 1 }]];
        }
        if (text === "SELECT RELEASE_LOCK(?) AS released") {
          expect(lockOwner).toBe(id);
          lockOwner = null;
          sequence.push(`unlock:${id}`);
          waiters.shift()?.();
          return [[{ released: 1 }]];
        }
        if (text === "begin") {
          staged = structuredClone(live);
          sequence.push(`begin:${id}`);
          return [{ affectedRows: 0 }];
        }
        if (text === "commit") {
          live = staged!;
          staged = null;
          sequence.push(`commit:${id}`);
          return [{ affectedRows: 0 }];
        }
        if (text === "rollback") {
          staged = null;
          sequence.push(`rollback:${id}`);
          return [{ affectedRows: 0 }];
        }
        const state = staged ?? live;
        let result: any;
        if (text.startsWith("select ")) {
          const table = / from `(users|bookings)`/.exec(text)?.[1];
          const selected = text
            .slice(7, text.indexOf(" from "))
            .split(", ")
            .map(part => part.match(/`([^`]+)`$/)![1]);
          let rows: Record<string, any>[];
          if (table === "users")
            rows = state.users.filter(row => row.id === params[0]);
          else if (text.includes(" or ")) {
            const payment = sqlRegex(params[0]);
            const pts = sqlRegex(params[1]);
            rows = state.bookings.filter(
              row =>
                payment.test(row.crmRef ?? "") || pts.test(row.ptsRef ?? "")
            );
          } else if (text.includes("REGEXP")) {
            const pts = sqlRegex(params[0]);
            rows = state.bookings.filter(
              row =>
                pts.test(row.ptsRef ?? "") &&
                (text.includes(" <> ") ? row.id !== params[1] : true)
            );
          } else throw new Error(`Unexpected select: ${text}`);
          rows = rows
            .sort((a, b) => a.id - b.id)
            .slice(0, Number(params.at(-1)));
          result = [rows.map(row => selected.map(field => row[field]))];
        } else if (text.startsWith("update `bookings` set ")) {
          expect(staged).not.toBeNull();
          expect(lockOwner).toBe(id);
          const fields = [
            ...text
              .slice(text.indexOf(" set ") + 5, text.indexOf(" where "))
              .matchAll(/`([^`]+)` = \?/g),
          ].map(item => item[1]);
          const row = state.bookings.find(row => row.id === params.at(-1));
          if (row)
            fields.forEach((field, index) => {
              row[field] = params[index];
            });
          sequence.push(`update:${id}`);
          result = [{ affectedRows: row ? 1 : 0 }];
        } else if (text.startsWith("insert into `notes` ")) {
          expect(staged).not.toBeNull();
          expect(lockOwner).toBe(id);
          const fields = text
            .slice(text.indexOf("(") + 1, text.indexOf(")"))
            .split(", ")
            .map(field => field.replaceAll("`", ""));
          const values = text
            .slice(text.indexOf("values (") + 8, text.lastIndexOf(")"))
            .split(", ");
          let index = 0;
          const note: Record<string, any> = {};
          fields.forEach((field, offset) => {
            if (values[offset] === "?") note[field] = params[index++];
          });
          state.notes.push(note);
          sequence.push(`note:${id}`);
          result = [{ affectedRows: 1, insertId: state.notes.length }];
        } else throw new Error(`Unexpected SQL: ${text}`);
        await afterQuery?.(query, state);
        return result;
      },
    };
    connections.push(client);
    return client;
  }
  const db = drizzle(connection() as any);
  const deps = {
    database: db,
    pool: { getConnection: vi.fn(async () => connection()) },
    makeDatabase: (client: any) => drizzle(client),
  };
  return {
    deps,
    queries,
    sequence,
    connections,
    get live() {
      return live;
    },
    before(fn: typeof beforeQuery) {
      beforeQuery = fn;
    },
    after(fn: typeof afterQuery) {
      afterQuery = fn;
    },
    prepare: (csvContent = csv(), actorId = 7) =>
      preparePtsReferenceImport({ actorId, csvContent }, deps),
    apply: (expectedPreviewHash: string, csvContent = csv(), actorId = 7) =>
      applyPtsReferenceImport(
        { actorId, csvContent, expectedPreviewHash },
        deps
      ),
  };
}

const noWrites = (f: ReturnType<typeof fixture>) =>
  expect(f.queries.filter(q => /^(update|insert|delete)/.test(q.sql))).toEqual(
    []
  );
afterEach(() => {
  expect(getDb).not.toHaveBeenCalled();
  expect(getRawDbPool).not.toHaveBeenCalled();
  vi.clearAllMocks();
});

describe("strict shared contract", () => {
  it("exposes approved bounds and accepts only exact DTO keys", () => {
    expect(PTS_REFERENCE_IMPORT_MAX_BYTES).toBe(2097152);
    expect(PTS_REFERENCE_IMPORT_MAX_ROWS).toBe(500);
    expect(
      ptsReferenceImportPrepareSchema.safeParse({ csvContent: csv() }).success
    ).toBe(true);
    expect(
      ptsReferenceImportPrepareSchema.safeParse({
        csvContent: csv(),
        actorId: 7,
      }).success
    ).toBe(false);
    expect(
      ptsReferenceImportApplySchema.safeParse({
        csvContent: csv(),
        expectedPreviewHash: "a".repeat(64),
      }).success
    ).toBe(true);
    for (const hash of [
      "A".repeat(64),
      "a".repeat(63),
      "g".repeat(64),
      "",
      "a".repeat(64) + "\n",
    ]) {
      expect(
        ptsReferenceImportApplySchema.safeParse({
          csvContent: csv(),
          expectedPreviewHash: hash,
        }).success
      ).toBe(false);
    }
  });
  it("rejects character-small but byte-oversized UTF-8 input", () => {
    expect(
      ptsReferenceImportPrepareSchema.safeParse({
        csvContent: "é".repeat(PTS_REFERENCE_IMPORT_MAX_BYTES / 2 + 1),
      }).success
    ).toBe(false);
  });
});

describe("actual csv-parse bounded parser", () => {
  it("supports BOM, CRLF, quoted extra columns, embedded commas/newlines and escaped quotes", () => {
    const text =
      '\uFEFF"Other","PTS Reference","Payment Reference"\r\n"a,b\nquoted ""cell"""," 2t1 "," 0001 "\r\n"ignored",2T2,0002\r\n';
    expect(parsePtsReferenceImportCsv(text)).toEqual([
      { line: 2, paymentReference: "0001", ptsReference: "2T1", reason: null },
      { line: 4, paymentReference: "0002", ptsReference: "2T2", reason: null },
    ]);
  });
  it("parses the synthetic 17-column returned export format without retaining customer columns", () => {
    const header = [...PTS_BOOKING_EXPORT_HEADERS, "PTS Reference"];
    const text = [
      header.join(","),
      ...Array.from({ length: 31 }, (_, index) =>
        header
          .map((_, column) =>
            column === 15
              ? `JLT${index + 1}`
              : column === 16
                ? `2T${index + 1}`
                : '"Synthetic, Value"'
          )
          .join(",")
      ),
    ].join("\r\n");
    const rows = parsePtsReferenceImportCsv(text);
    expect(rows).toHaveLength(31);
    expect(new Set(rows.map(row => row.paymentReference)).size).toBe(31);
    expect(new Set(rows.map(row => row.ptsReference)).size).toBe(31);
    expect(rows.every(row => row.reason === null)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("Synthetic");
  });
  const supplied = "/home/ubuntu/upload/28.12.2026PTSNUMBERSADDED.csv";
  it.skipIf(!existsSync(supplied))(
    "parses original supplied CSV in-test only: 31 unique records; no fixture copy",
    () => {
      const rows = parsePtsReferenceImportCsv(readFileSync(supplied, "utf8"));
      expect(rows).toHaveLength(31);
      expect(new Set(rows.map(row => row.paymentReference)).size).toBe(31);
      expect(new Set(rows.map(row => row.ptsReference)).size).toBe(31);
      expect(rows.every(row => row.reason === null)).toBe(true);
    }
  );
  it.each([
    "",
    HEADER,
    "Payment Reference,Other\n001,2T1",
    "payment reference,PTS Reference\n001,2T1",
    "Payment Reference,Payment Reference,PTS Reference\n001,001,2T1",
    "Payment Reference,PTS Reference,PTS Reference\n001,2T1,2T1",
    `${HEADER}\n001`,
    `${HEADER}\n001,2T1,extra`,
    `${HEADER}\n\"unclosed,2T1`,
    `${HEADER}\n001,2T1\n\n002,2T2`,
  ])("rejects malformed/empty/header-invalid CSV %j", text => {
    expect(() => parsePtsReferenceImportCsv(text)).toThrow(TRPCError);
  });
  it("enforces all byte/row/column/record bounds", () => {
    expect(() =>
      parsePtsReferenceImportCsv("x".repeat(PTS_REFERENCE_IMPORT_MAX_BYTES + 1))
    ).toThrow(TRPCError);
    expect(
      parsePtsReferenceImportCsv(
        csv(Array.from({ length: 500 }, (_, i) => `JLT${i},2T${i}`).join("\n"))
      )
    ).toHaveLength(500);
    expect(() =>
      parsePtsReferenceImportCsv(
        csv(Array.from({ length: 501 }, (_, i) => `JLT${i},2T${i}`).join("\n"))
      )
    ).toThrow(TRPCError);
    expect(() =>
      parsePtsReferenceImportCsv(
        [...Array(63).fill("Extra"), "Payment Reference", "PTS Reference"].join(
          ","
        ) +
          "\n" +
          Array(65).fill("X").join(",")
      )
    ).toThrow(TRPCError);
    expect(() =>
      parsePtsReferenceImportCsv(
        `${HEADER},Extra\n001,2T1,${"x".repeat(32769)}`
      )
    ).toThrow(TRPCError);
  });
  it.each([
    "",
    "=1+1",
    "+2T1",
    "-2T1",
    "@X",
    "2T1,2T2",
    "2T1 2T2",
    "2T1\t",
    "2T1\n",
    "2T1\u0000",
    "é",
    "ＪＬＴ1",
    "2T'1",
    "A".repeat(101),
  ])(
    "flags invalid identifier %j as a row exception, never a file write",
    value => {
      const quoted = `"${value.replaceAll('"', '""')}"`;
      expect(parsePtsReferenceImportCsv(csv(`001,${quoted}`))[0].reason).toBe(
        "invalid_pts_reference"
      );
      expect(parsePtsReferenceImportCsv(csv(`${quoted},2T1`))[0].reason).toBe(
        "invalid_payment_reference"
      );
    }
  );
  it("accepts bounded ASCII JLT/2T reference punctuation and preserves leading zeroes", () => {
    expect(
      parsePtsReferenceImportCsv(csv(" jlt-0001/ab_9.2:# , 2t000123/xy-7 "))[0]
    ).toEqual({
      line: 2,
      paymentReference: "JLT-0001/AB_9.2:#",
      ptsReference: "2T000123/XY-7",
      reason: null,
    });
  });
});

describe("actual pure exact matcher", () => {
  it("matches only trimmed uppercase crmRef; no ID/name/Topdog/position/date guessing", () => {
    expect(
      match("0001,2T1\n1,2T2\nTOPDOG,2T3", [
        {
          ...projection(1, " 0001 "),
          topdogRef: "TOPDOG",
          clientName: "1",
        } as any,
      ]).map(row => [row.bookingId, row.status, row.reason])
    ).toEqual([
      [1, "ready", null],
      [null, "exception", "booking_not_found"],
      [null, "exception", "booking_not_found"],
    ]);
  });
  it("flags every duplicate payment row and every duplicate PTS row, not the first only", () => {
    expect(
      match("001,2T1\n 001 ,2T2\n002,2T3\n003, 2t3 ", [
        projection(1, "001"),
        projection(2, "002"),
        projection(3, "003"),
      ]).map(row => row.reason)
    ).toEqual([
      "duplicate_payment_reference",
      "duplicate_payment_reference",
      "duplicate_pts_reference",
      "duplicate_pts_reference",
    ]);
  });
  it("fails ambiguous matches without picking a booking", () => {
    expect(
      match("001,2T1", [projection(1, "001"), projection(2, " 001 ")])[0]
    ).toMatchObject({
      status: "exception",
      bookingId: null,
      reason: "ambiguous_booking",
    });
  });
  it.each([null, "", "   "])("marks blank existing PTS %j ready", ptsRef => {
    expect(match("001,2T1", [projection(1, "001", ptsRef)])[0]).toMatchObject({
      status: "ready",
      currentPtsRef: ptsRef,
      reason: null,
    });
  });
  it("preserves raw already-correct PTS and different/multiple references", () => {
    expect(
      match("001,2T1\n002,2T2\n003,2T3", [
        projection(1, "001", " 2t1 "),
        projection(2, "002", "DIFFERENT"),
        projection(3, "003", "2T3,OTHER"),
      ]).map(row => [row.status, row.currentPtsRef, row.reason])
    ).toEqual([
      ["already_set", " 2t1 ", null],
      ["exception", "DIFFERENT", "existing_different_pts_reference"],
      ["exception", "2T3,OTHER", "existing_multiple_pts_references"],
    ]);
  });
  it("flags cross-booking PTS occupancy even historical comma tokens and already-set duplicates", () => {
    expect(
      match("001,2T1\n002,2T2", [
        projection(1, "001"),
        projection(2, "002", "2T2"),
        projection(90, "OLD", " 2t1 , 2T2 "),
      ]).map(row => row.reason)
    ).toEqual(["pts_reference_occupied", "pts_reference_occupied"]);
  });
  it("never applies numeric equivalence or substring token matches", () => {
    expect(
      match("001,2T1", [
        projection(1, "001"),
        projection(9, "OLD", "2T10,2T01"),
      ])[0].status
    ).toBe("ready");
  });
  it.each([
    [{ id: 1, ptsRef: null }],
    [projection(1, "001"), projection(1, "001")],
    [projection(0, "001")],
    [projection(1, "X".repeat(101))],
  ])("fails closed on malformed projection %j", state => {
    expect(() => match("001,2T1", state as any)).toThrow(TRPCError);
  });
});

describe("actual service with real Drizzle/MySQL dialect and shared guard", () => {
  it("read-only prepare has exact UI contract and two fresh authority reads", async () => {
    const f = fixture();
    expect(await f.prepare()).toEqual({
      actorId: 7,
      previewHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      rows: [
        {
          line: 2,
          paymentReference: "001",
          ptsReference: "2T1",
          status: "ready",
          bookingId: 1,
          currentPtsRef: null,
          reason: null,
        },
      ],
      readyCount: 1,
      alreadySetCount: 0,
      exceptionCount: 0,
      totalRows: 1,
    });
    expect(f.queries.filter(q => q.sql.includes("from `users`"))).toHaveLength(
      2
    );
    expect(
      f.queries.filter(q => q.sql.includes("from `bookings`"))
    ).toHaveLength(1);
    noWrites(f);
  });
  it("applies safe rows only, sorted IDs; preserves all business fields, already-correct refs and notes", async () => {
    const initial = [
      {
        ...projection(20, "001"),
        currentStage: "Creating own PTS file",
        grossCost: "100.00",
        expectedCommission: "9.00",
        finalSupplierPaymentDate: "2030-01-01",
        suppliersAndDocsAddedToPts: false,
      },
      {
        ...projection(10, "002"),
        currentStage: "DP",
        commissionPreAuthorised: true,
      },
      projection(30, "003", " 2t3 "),
      projection(40, "004", "OTHER"),
    ];
    const text = csv("001,2T1\n002,2T2\n003,2T3\n004,2T4\nMISSING,2T5");
    const f = fixture(initial);
    f.live.notes.push({ bookingId: 30, content: "Existing history" });
    const preview = await f.prepare(text);
    const result = await f.apply(preview.previewHash, text);
    expect(result).toEqual({
      actorId: 7,
      appliedCount: 2,
      alreadySetCount: 1,
      exceptionCount: 2,
      totalRows: 5,
      rows: preview.rows,
    });
    expect(f.live.bookings).toEqual(
      initial.map(row => ({
        ...row,
        ptsRef: row.id === 20 ? "2T1" : row.id === 10 ? "2T2" : row.ptsRef,
      }))
    );
    expect(f.live.notes).toEqual([
      { bookingId: 30, content: "Existing history" },
      {
        bookingId: 10,
        authorId: 7,
        content:
          "[PTS reference CSV import] PTS reference 2T2 added for Payment Reference 002.",
        isInternal: true,
      },
      {
        bookingId: 20,
        authorId: 7,
        content:
          "[PTS reference CSV import] PTS reference 2T1 added for Payment Reference 001.",
        isInternal: true,
      },
    ]);
    const writes = f.queries.filter(q => /^(update|insert|delete)/.test(q.sql));
    expect(writes).toHaveLength(4);
    for (const query of writes.filter(q => q.sql.startsWith("update"))) {
      expect(query.sql).toBe(
        "update `bookings` set `ptsRef` = ? where `bookings`.`id` = ?"
      );
      expect(query.sql).not.toMatch(
        /commission|currentStage|payment|grossCost|ptsFee/i
      );
    }
    expect(
      f.live.notes.every(
        note =>
          !note.content.startsWith("[System] Commission processed in PTS by ")
      )
    ).toBe(true);
    const transactional = f.queries.filter(q => q.connectionId === 2);
    expect(
      transactional.filter(q => q.sql.includes("from `users`"))
    ).toHaveLength(3);
    expect(
      transactional
        .filter(
          q =>
            q.sql.includes("from `users`") ||
            (q.sql.includes("from `bookings`") && q.sql.includes(" or "))
        )
        .every(q => q.sql.endsWith("for update"))
    ).toBe(true);
    const firstWrite = transactional.findIndex(q => q.sql.startsWith("update"));
    expect(
      transactional.slice(0, firstWrite).filter(q => q.sql.includes(" <> "))
    ).toHaveLength(2);
    expect(f.sequence).toEqual([
      "lock:2",
      "begin:2",
      "update:2",
      "note:2",
      "update:2",
      "note:2",
      "commit:2",
      "unlock:2",
      "release:2",
    ]);
  });
  it("fresh re-upload is idempotent; old fingerprint is never unverified success", async () => {
    const f = fixture();
    const first = await f.prepare();
    await f.apply(first.previewHash);
    const fresh = await f.prepare();
    expect(fresh).toMatchObject({
      readyCount: 0,
      alreadySetCount: 1,
      exceptionCount: 0,
    });
    const count = f.queries.filter(q => /^(update|insert)/.test(q.sql)).length;
    expect(await f.apply(fresh.previewHash)).toMatchObject({
      appliedCount: 0,
      alreadySetCount: 1,
    });
    expect(f.live.notes).toHaveLength(1);
    expect(f.queries.filter(q => /^(update|insert)/.test(q.sql))).toHaveLength(
      count
    );
    await expect(f.apply(first.previewHash)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.live.notes).toHaveLength(1);
  });
  it.each([
    { role: "agent" },
    { isActive: 0 },
    { portalStatus: "suspended" },
    { portalStatus: "paused" },
    { mustChangePassword: 1 },
    { mustChangePassword: undefined },
    { email: READ_ONLY_PORTAL_EMAIL },
    { email: ` ${READ_ONLY_PORTAL_EMAIL.toUpperCase()} ` },
    { email: null },
    { email: "" },
  ])(
    "denies fresh ineligible human actor %j before reading bookings",
    async patch => {
      const f = fixture();
      Object.assign(f.live.users[0], patch);
      await expect(f.prepare()).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(f.queries.some(q => q.sql.includes("from `bookings`"))).toBe(
        false
      );
      noWrites(f);
    }
  );
  it("allows a fresh active super admin", async () => {
    const f = fixture();
    f.live.users[0].role = "super_admin";
    const p = await f.prepare();
    expect(await f.apply(p.previewHash)).toMatchObject({ appliedCount: 1 });
  });
  it("rejects unknown/duplicate actor, invalid actor ID and invalid hash", async () => {
    const f = fixture();
    await expect(f.prepare(csv(), 99)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    f.live.users.push(actor());
    await expect(f.prepare()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.prepare(csv(), 0)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(f.apply("BAD")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noWrites(f);
  });
  it("revoked authority after preview read denies prepare", async () => {
    const f = fixture();
    f.after((query, state) => {
      if (query.sql.includes("from `bookings`")) state.users[0].isActive = 0;
    });
    await expect(f.prepare()).rejects.toMatchObject({ code: "FORBIDDEN" });
    noWrites(f);
  });
  it("revoked authority before apply denies all writes", async () => {
    const f = fixture();
    const p = await f.prepare();
    f.live.users[0].portalStatus = "suspended";
    await expect(f.apply(p.previewHash)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    noWrites(f);
    expect(f.sequence).toContain("rollback:2");
  });
  it("revoked authority before commit rolls back references and notes", async () => {
    const f = fixture();
    const p = await f.prepare();
    f.after((query, state) => {
      if (query.sql.startsWith("insert")) state.users[0].isActive = 0;
    });
    await expect(f.apply(p.previewHash)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(f.live.bookings[0].ptsRef).toBeNull();
    expect(f.live.notes).toEqual([]);
    expect(f.sequence).toContain("rollback:2");
    expect(f.sequence).not.toContain("commit:2");
  });
  it.each([
    "mapping",
    "reference",
    "new_matching_booking",
    "new_historical_occupancy",
    "file",
    "actor",
  ])("stale %s projection is CONFLICT with no changes", async change => {
    const f = fixture();
    const p = await f.prepare();
    if (change === "mapping") f.live.bookings[0].crmRef = "OTHER";
    if (change === "reference") f.live.bookings[0].ptsRef = "OTHER";
    if (change === "new_matching_booking")
      f.live.bookings.push(projection(2, "001"));
    if (change === "new_historical_occupancy")
      f.live.bookings.push(projection(2, "OLD", "2T0,2T1"));
    await expect(
      f.apply(
        p.previewHash,
        change === "file" ? csv("001,2T9") : csv(),
        change === "actor" ? 8 : 7
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    noWrites(f);
    expect(f.live.notes).toEqual([]);
  });
  it("hash ignores unrelated fields/timestamps and unrelated occupied-booking CRM", async () => {
    const f = fixture([
      projection(1, "001"),
      projection(90, "OLD", "2T1,UNRELATED"),
    ]);
    const p = await f.prepare();
    Object.assign(f.live.bookings[0], {
      updatedAt: "2030-01-01",
      currentStage: "DP",
      grossCost: "999",
    });
    f.live.bookings[1].crmRef = "ANOTHER-UNRELATED";
    f.live.bookings[1].ptsRef = "2T1,CHANGED-UNRELATED";
    f.live.bookings.push(projection(91, "UNRELATED", "2T999"));
    expect((await f.prepare()).previewHash).toBe(p.previewHash);
    expect(await f.apply(p.previewHash)).toMatchObject({
      appliedCount: 0,
      exceptionCount: 1,
    });
    noWrites(f);
  });
  it("bounds one complete projection query and binds identifiers as SQL params", async () => {
    const f = fixture(
      Array.from({ length: 500 }, (_, i) => projection(i + 1, `JLT${i}`))
    );
    const text = csv(
      Array.from({ length: 500 }, (_, i) => `JLT${i},2T${i}`).join("\n")
    );
    const p = await f.prepare(text);
    expect(p.readyCount).toBe(500);
    const queries = f.queries.filter(q => q.sql.includes("from `bookings`"));
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toBe(
      "select `id`, `crmRef`, `ptsRef` from `bookings` where (UPPER(`bookings`.`crmRef`) REGEXP ? or UPPER(`bookings`.`ptsRef`) REGEXP ?) order by `bookings`.`id` limit ?"
    );
    expect(queries[0].params.at(-1)).toBe(
      PTS_REFERENCE_IMPORT_MAX_PROJECTION_ROWS + 1
    );
    expect(queries[0].sql).not.toContain("JLT");
    expect(queries[0].params[0]).toContain("JLT499");
    noWrites(f);
  });
  it("handles regex-significant legal identifier punctuation without broad matches", async () => {
    const f = fixture([projection(1, "JLT/001.A"), projection(2, "JLTX001XA")]);
    const p = await f.prepare(csv("JLT/001.A,2T/001.A"));
    expect(p.rows[0]).toMatchObject({ bookingId: 1, status: "ready" });
    expect(
      f.queries.find(q => q.sql.includes("from `bookings`"))!.params[0]
    ).toContain("JLT/001\\.A");
    const actualGuard = new MySqlDialect().sqlToQuery(
      bookingReferenceMatch("ptsRef", "2T/001.A")
    );
    expect(actualGuard.params).toEqual([
      "(^|,)[[:space:]]*2T/001\\.A[[:space:]]*(,|$)",
    ]);
    expect(
      await f.apply(p.previewHash, csv("JLT/001.A,2T/001.A"))
    ).toMatchObject({ appliedCount: 1 });
  });
  it("detects projection cap sentinel instead of incorrectly declaring unmatched", async () => {
    const f = fixture(
      Array.from(
        { length: PTS_REFERENCE_IMPORT_MAX_PROJECTION_ROWS + 1 },
        (_, i) => projection(i + 1, "001")
      )
    );
    await expect(f.prepare()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    noWrites(f);
  });
  it("detects malformed projection and reads/query failure, never converts failure into not-found", async () => {
    const f = fixture([{ id: 1, crmRef: "001" }]);
    await expect(f.prepare()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    const g = fixture();
    g.before(query => {
      if (query.sql.includes("from `bookings`"))
        throw new Error("Sensitive DB details");
    });
    await expect(g.prepare()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.not.stringContaining("Sensitive DB"),
    });
    noWrites(f);
    noWrites(g);
  });
  it("invalid-only CSV has row exceptions and no booking reads or writes", async () => {
    const f = fixture();
    const text = csv('001,"=formula"');
    const p = await f.prepare(text);
    expect(p.exceptionCount).toBe(1);
    expect(await f.apply(p.previewHash, text)).toMatchObject({
      appliedCount: 0,
      exceptionCount: 1,
    });
    expect(f.queries.some(q => q.sql.includes("from `bookings`"))).toBe(false);
    noWrites(f);
  });
  it("shared reference guard catches a new occupancy after projection before ANY writes", async () => {
    const f = fixture([projection(1, "001"), projection(2, "002")]);
    const text = csv("001,2T1\n002,2T2");
    const p = await f.prepare(text);
    f.after((query, state) => {
      if (
        query.sql.includes("from `bookings`") &&
        query.sql.endsWith("for update")
      )
        state.bookings.push(projection(90, "OLD", "2T2"));
    });
    await expect(f.apply(p.previewHash, text)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    noWrites(f);
    expect(f.live.notes).toEqual([]);
  });
  it.each(["first_note", "second_note", "second_update", "commit", "begin"])(
    "rolls back all references/notes on %s transaction failure",
    async failure => {
      const f = fixture([projection(1, "001"), projection(2, "002")]);
      const text = csv("001,2T1\n002,2T2");
      const p = await f.prepare(text);
      let notes = 0;
      let updates = 0;
      f.before(query => {
        if (query.sql.startsWith("insert")) notes++;
        if (query.sql.startsWith("update")) updates++;
        if (
          (failure === "first_note" &&
            notes === 1 &&
            query.sql.startsWith("insert")) ||
          (failure === "second_note" &&
            notes === 2 &&
            query.sql.startsWith("insert")) ||
          (failure === "second_update" &&
            updates === 2 &&
            query.sql.startsWith("update")) ||
          query.sql === failure
        )
          throw new Error("Synthetic failure");
      });
      await expect(f.apply(p.previewHash, text)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
      });
      expect(f.live.bookings.every(row => row.ptsRef === null)).toBe(true);
      expect(f.live.notes).toEqual([]);
      expect(f.sequence.some(step => step.startsWith("commit:"))).toBe(false);
      expect(f.connections[1].release).toHaveBeenCalledOnce();
    }
  );
  it("rejects an unacknowledged write and atomically rolls back", async () => {
    const f = fixture();
    const p = await f.prepare();
    f.after((query, state) => {
      if (query.sql.includes(" <> ")) state.bookings.length = 0;
    });
    await expect(f.apply(p.previewHash)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(f.live.bookings[0].ptsRef).toBeNull();
    expect(f.live.notes).toEqual([]);
  });
  it("two concurrent applies use same-session global lock; second sees stale state, no duplicate note", async () => {
    const f = fixture();
    const p = await f.prepare();
    const results = await Promise.allSettled([
      f.apply(p.previewHash),
      f.apply(p.previewHash),
    ]);
    expect(results.filter(row => row.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find(
      row => row.status === "rejected"
    ) as PromiseRejectedResult;
    expect(rejected.reason.code).toBe("CONFLICT");
    expect(f.live.notes).toHaveLength(1);
    expect(f.live.bookings[0].ptsRef).toBe("2T1");
    expect(f.sequence.indexOf("lock:3")).toBeGreaterThan(
      f.sequence.indexOf("unlock:2")
    );
    for (const id of [2, 3]) {
      const queries = f.queries.filter(query => query.connectionId === id);
      expect(queries[0].sql).toBe("SELECT GET_LOCK(?, ?) AS acquired");
      expect(queries.at(-1)!.sql).toBe("SELECT RELEASE_LOCK(?) AS released");
    }
  });
  it("lock acquisition failure never falls back to unlocked write or auto retry", async () => {
    const f = fixture();
    const p = await f.prepare();
    f.before(query => {
      if (query.sql.startsWith("SELECT GET_LOCK"))
        throw new Error("GET_LOCK unavailable");
    });
    await expect(f.apply(p.previewHash)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(
      f.queries.filter(query => query.sql.startsWith("SELECT GET_LOCK"))
    ).toHaveLength(1);
    expect(f.sequence.some(step => step.startsWith("begin:"))).toBe(false);
    noWrites(f);
  });
  it("refuses incomplete injected lock dependencies without live fallback", async () => {
    const f = fixture();
    await expect(
      applyPtsReferenceImport(
        { actorId: 7, csvContent: csv(), expectedPreviewHash: "a".repeat(64) },
        { database: f.deps.database }
      )
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    noWrites(f);
  });
  it("refuses incomplete injected prepare dependencies without live fallback", async () => {
    await expect(
      preparePtsReferenceImport({ actorId: 7, csvContent: csv() }, {})
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});

describe("uncertain commit acknowledgement", () => {
  it("reports an uncertain outcome after a committed batch loses its acknowledgement, without retrying or adding duplicate notes", async () => {
    const f = fixture();
    const p = await f.prepare();
    const obtain = f.deps.pool.getConnection.getMockImplementation()!;
    f.deps.pool.getConnection.mockImplementation(async () => {
      const connection = await obtain();
      const query = connection.query.bind(connection);
      connection.query = async (raw, params) => {
        const result = await query(raw, params);
        if ((typeof raw === "string" ? raw : raw.sql) === "commit")
          throw new Error("Synthetic lost commit acknowledgement");
        return result;
      };
      return connection;
    });
    await expect(f.apply(p.previewHash)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.stringContaining("do not assume no changes were saved"),
    });
    expect(f.live.bookings[0].ptsRef).toBe("2T1");
    expect(f.live.notes).toHaveLength(1);
    expect(f.queries.filter(query => query.sql === "commit")).toHaveLength(1);
    const fresh = await f.prepare();
    expect(fresh).toMatchObject({ readyCount: 0, alreadySetCount: 1 });
    expect(f.live.notes).toHaveLength(1);
  });
});
