import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const enabled = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1";
const text =
  "Payment Reference,PTS Reference\r\nJLT001,2T001\r\nJLT002,2T002\r\nJLT003,2T003\r\nJLT004,2T004\r\n";
let pool: Pool;
let service: typeof import("./pts-reference-import");
let globalPool: Pool;

function isolatedUrl(): string {
  if (!enabled || !process.env.DATABASE_URL)
    throw new Error(
      "Requires the official isolated test runner and its injected DATABASE_URL."
    );
  const url = new URL(process.env.DATABASE_URL);
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    !/^\/pts_import_[a-z0-9_]+$/.test(url.pathname)
  ) {
    throw new Error(
      "Refusing database access: expected a loopback-only pts_import_* isolated test database."
    );
  }
  return process.env.DATABASE_URL;
}

/** Run ONLY through manus-webdev-test --empty-db --no-redis using the supplied
 * test-only minimal-schema.sql. This suite never reads/applies the user CSV. */
describe.skipIf(!enabled)(
  "PTS reference import / officially isolated MySQL",
  () => {
    beforeAll(async () => {
      const uri = isolatedUrl();
      pool = createPool({ uri, connectionLimit: 4 });
      service = await import("./pts-reference-import");
      const db = await import("./db");
      // Exercise default getDb + getRawDbPool, not a substituted implementation.
      globalPool = await db.getRawDbPool();
    });
    beforeEach(async () => {
      await pool.query("DELETE FROM notes");
      await pool.query("DELETE FROM bookings");
      await pool.query("DELETE FROM users");
      await pool.query(
        "INSERT INTO users (id,openId,email,role,isActive,portalStatus,mustChangePassword) VALUES (7,'synthetic-admin','staff@example.test','admin',1,'active',0)"
      );
      await pool.query(`INSERT INTO bookings
      (id,agentId,clientName,departureDate,crmRef,ptsRef,topdogRef,currentStage,grossCost,expectedCommission,commissionVat,commissionPreAuthorised,finalSupplierPaymentDate,finalSupplierPaymentNotified,paymentDateDismissed,suppliersAndDocsAddedToPts)
      VALUES
      (20,7,'Synthetic One','2030-01-01','JLT001',NULL,'TOP001','Creating own PTS file',100.00,9.00,1.80,1,'2029-12-01',0,1,0),
      (10,7,'Synthetic Two','2030-01-01','JLT002',NULL,'TOP002','DP',200.00,18.00,3.60,0,'2029-12-02',1,0,1),
      (30,7,'Synthetic Three','2030-01-01','JLT003',' 2t003 ','TOP003','DP',300.00,27.00,5.40,0,NULL,0,0,0),
      (40,7,'Synthetic Four','2030-01-01','JLT004','DIFFERENT','TOP004','Query',400.00,36.00,7.20,1,NULL,0,0,0)`);
      await pool.query(
        "INSERT INTO notes (bookingId,authorId,content,isInternal) VALUES (30,7,'Existing synthetic history',1)"
      );
    });
    afterAll(async () => {
      if (globalPool) await globalPool.end();
      if (pool) await pool.end();
    });

    const prepare = (csvContent = text) =>
      service.preparePtsReferenceImport({ actorId: 7, csvContent });
    const apply = (expectedPreviewHash: string, csvContent = text) =>
      service.applyPtsReferenceImport({
        actorId: 7,
        csvContent,
        expectedPreviewHash,
      });
    async function state() {
      const [bookings] = await pool.query<any[]>(
        "SELECT * FROM bookings ORDER BY id"
      );
      const [notes] = await pool.query<any[]>(
        "SELECT bookingId,authorId,content,isInternal FROM notes ORDER BY id"
      );
      return { bookings, notes };
    }
    const withoutUpdatedAt = (rows: any[]) =>
      rows.map(({ updatedAt: _nativeTimestamp, ...row }) => row);

    it("prepare is read-only; apply changes only ptsRef/native timestamp and one internal note per new reference", async () => {
      const before = await state();
      const p = await prepare();
      expect(p).toMatchObject({
        actorId: 7,
        readyCount: 2,
        alreadySetCount: 1,
        exceptionCount: 1,
        totalRows: 4,
      });
      expect(await state()).toEqual(before);
      expect(await apply(p.previewHash)).toMatchObject({
        actorId: 7,
        appliedCount: 2,
        alreadySetCount: 1,
        exceptionCount: 1,
        totalRows: 4,
      });
      const after = await state();
      expect(withoutUpdatedAt(after.bookings)).toEqual(
        withoutUpdatedAt(before.bookings).map(row => ({
          ...row,
          ptsRef:
            row.id === 10 ? "2T002" : row.id === 20 ? "2T001" : row.ptsRef,
        }))
      );
      expect(after.notes).toEqual([
        {
          bookingId: 30,
          authorId: 7,
          content: "Existing synthetic history",
          isInternal: 1,
        },
        {
          bookingId: 10,
          authorId: 7,
          content:
            "[PTS reference CSV import] PTS reference 2T002 added for Payment Reference JLT002.",
          isInternal: 1,
        },
        {
          bookingId: 20,
          authorId: 7,
          content:
            "[PTS reference CSV import] PTS reference 2T001 added for Payment Reference JLT001.",
          isInternal: 1,
        },
      ]);
      expect(
        after.notes.some(note =>
          note.content.startsWith("[System] Commission processed in PTS by ")
        )
      ).toBe(false);
    });
    it("fresh re-upload is already-correct and adds no duplicate notes; old fingerprint is stale", async () => {
      const p = await prepare();
      await apply(p.previewHash);
      const before = await state();
      const fresh = await prepare();
      expect(fresh).toMatchObject({
        readyCount: 0,
        alreadySetCount: 3,
        exceptionCount: 1,
      });
      expect(await apply(fresh.previewHash)).toMatchObject({
        appliedCount: 0,
        alreadySetCount: 3,
      });
      expect(await state()).toEqual(before);
      await expect(apply(p.previewHash)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(await state()).toEqual(before);
    });
    it("stale matching/reference changes reject before writes", async () => {
      const p = await prepare();
      await pool.query("UPDATE bookings SET ptsRef = ? WHERE id = ?", [
        "CHANGED",
        10,
      ]);
      const before = await state();
      await expect(apply(p.previewHash)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(await state()).toEqual(before);
    });
    it("historical cross-booking occupancy becomes an exception, never an overwrite", async () => {
      await pool.query("UPDATE bookings SET ptsRef = ? WHERE id = ?", [
        "HISTORICAL, 2t001 ",
        40,
      ]);
      const p = await prepare();
      expect(p.rows[0]).toMatchObject({
        status: "exception",
        reason: "pts_reference_occupied",
      });
      expect(await apply(p.previewHash)).toMatchObject({ appliedCount: 1 });
      const after = await state();
      expect(after.bookings.find(row => row.id === 20).ptsRef).toBeNull();
      expect(after.bookings.find(row => row.id === 40).ptsRef).toBe(
        "HISTORICAL, 2t001 "
      );
    });
    it("fresh authority revocation prevents apply with no changes", async () => {
      const p = await prepare();
      await pool.query("UPDATE users SET isActive = 0 WHERE id = 7");
      const before = await state();
      await expect(apply(p.previewHash)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await state()).toEqual(before);
    });
    it("real SQL updates and notes roll back together on second audit SQL failure", async () => {
      const p = await prepare();
      const before = await state();
      let noteQueries = 0;
      const deps = {
        pool: globalPool,
        makeDatabase: (connection: any) =>
          drizzle(
            new Proxy(connection, {
              get(target, property) {
                if (property === "query")
                  return async (query: any, params: any[]) => {
                    const sql = typeof query === "string" ? query : query.sql;
                    if (
                      sql.startsWith("insert into `notes`") &&
                      ++noteQueries === 2
                    )
                      throw new Error(
                        "Synthetic second audit failure after real SQL writes"
                      );
                    return target.query(query, params);
                  };
                const value = Reflect.get(target, property);
                return typeof value === "function" ? value.bind(target) : value;
              },
            })
          ),
      };
      await expect(
        service.applyPtsReferenceImport(
          { actorId: 7, csvContent: text, expectedPreviewHash: p.previewHash },
          deps
        )
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      expect(noteQueries).toBe(2);
      expect(await state()).toEqual(before);
    });
    it("real SQL transaction rolls back on bounded unacknowledged update result", async () => {
      const p = await prepare();
      const before = await state();
      const deps = {
        pool: globalPool,
        makeDatabase: (connection: any) =>
          drizzle(
            new Proxy(connection, {
              get(target, property) {
                if (property === "query")
                  return async (query: any, params: any[]) => {
                    const result = await target.query(query, params);
                    if (
                      typeof query !== "string" &&
                      query.sql.startsWith("update `bookings`")
                    )
                      return [{ ...result[0], affectedRows: 0 }, result[1]];
                    return result;
                  };
                const value = Reflect.get(target, property);
                return typeof value === "function" ? value.bind(target) : value;
              },
            })
          ),
      };
      await expect(
        service.applyPtsReferenceImport(
          { actorId: 7, csvContent: text, expectedPreviewHash: p.previewHash },
          deps
        )
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      expect(await state()).toEqual(before);
    });
    it("the actual protected tRPC routes parse, preview and apply only the matched references", async () => {
      const { router } = await import("./_core/trpc");
      const { ptsReferenceImportProcedures } = await import(
        "./pts-reference-import-router"
      );
      const app = router({ bookings: router(ptsReferenceImportProcedures) });
      const caller = app.createCaller({
        user: { id: 7, role: "admin", isActive: true, portalStatus: "active" },
        req: { headers: {} },
        res: {},
      } as any).bookings;
      const before = await state();
      const preview = await caller.preparePtsReferencesImport({
        csvContent: text,
      });
      expect(preview).toMatchObject({
        actorId: 7,
        readyCount: 2,
        alreadySetCount: 1,
        exceptionCount: 1,
      });
      expect(await state()).toEqual(before);
      const result = await caller.importPtsReferences({
        csvContent: text,
        expectedPreviewHash: preview.previewHash,
      });
      expect(result).toMatchObject({
        actorId: 7,
        appliedCount: 2,
        alreadySetCount: 1,
        exceptionCount: 1,
      });
      expect((await state()).notes).toHaveLength(3);
    });
    it("competing same-preview imports serialize on the real shared lock and never duplicate references or notes", async () => {
      const preview = await prepare();
      const results = await Promise.allSettled([
        apply(preview.previewHash),
        apply(preview.previewHash),
      ]);
      const successes = results.filter(result => result.status === "fulfilled");
      const failures = results.filter(result => result.status === "rejected");
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(
        (successes[0] as PromiseFulfilledResult<any>).value.appliedCount
      ).toBe(2);
      expect((failures[0] as PromiseRejectedResult).reason.code).toBe(
        "CONFLICT"
      );
      const after = await state();
      expect(after.notes).toHaveLength(3);
      expect(
        after.bookings
          .filter(row => [10, 20].includes(row.id))
          .every(row => row.ptsRef === (row.id === 10 ? "2T002" : "2T001"))
      ).toBe(true);
      expect(after.bookings.find(row => row.id === 20).currentStage).toBe(
        "Creating own PTS file"
      );
    });
  }
);
