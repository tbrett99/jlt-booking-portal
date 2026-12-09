import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import {
  createDrizzlePortalSessionStore,
  type PortalSessionRecord,
} from "./portal-session-store";

const now = new Date("2026-12-09T12:00:00.000Z");
const row = (): PortalSessionRecord => ({
  sessionIdHash: "a".repeat(64),
  userId: 47,
  mfaVersion: 2,
  issuedAt: now,
  absoluteExpiresAt: new Date(now.getTime() + 12 * 60 * 60_000),
  lastActivityAt: now,
  revokedAt: null,
});
/** No socket: only the MySQL client is fake, all Drizzle SQL/maps are real. */
function fakeSql() {
  const records = new Map<string, Record<string, unknown>>();
  const statements: { sql: string; params: unknown[] }[] = [];
  let missing = false;
  let beforeUpdate: (() => void) | undefined;
  let databaseTime = now.getTime();
  const milliseconds = (value: unknown) =>
    new Date(String(value).replace(" ", "T") + "Z").getTime();
  const client = {
    async query(query: { sql: string } | string, params: unknown[] = []) {
      const sql = typeof query === "string" ? query : query.sql;
      statements.push({ sql, params });
      if (missing) throw new Error("ER_NO_SUCH_TABLE credential=private");
      if (sql.startsWith("delete ")) {
        let deleted = 0;
        for (const [hash, record] of records) {
          if (deleted >= Number(params.at(-1))) break;
          if (
            record.revokedAt ||
            String(record.absoluteExpiresAt) <= String(params[0])
          ) {
            records.delete(hash);
            deleted++;
          }
        }
        return [{ affectedRows: deleted }, []];
      }
      if (sql.startsWith("insert ")) {
        const columns = sql
          .slice(sql.indexOf("("), sql.indexOf(")"))
          .match(/`[^`]+`/g)!
          .map(s => s.slice(1, -1));
        records.set(
          String(params[0]),
          Object.fromEntries(columns.map((c, i) => [c, params[i]]))
        );
        return [{ affectedRows: 1 }, []];
      }
      if (sql.startsWith("select ")) {
        const columns = sql
          .slice(7, sql.indexOf(" from "))
          .match(/`[^`]+`/g)!
          .map(s => s.slice(1, -1));
        const record = records.get(String(params[0]));
        return [record ? [columns.map(c => record[c])] : [], []];
      }
      if (sql.startsWith("update ")) {
        beforeUpdate?.();
        beforeUpdate = undefined;
        const record = records.get(String(params[1]));
        if (!record || record.revokedAt) return [{ affectedRows: 0 }, []];
        if (sql.includes("set `revokedAt`")) {
          record.revokedAt = params[0];
          return [{ affectedRows: 1 }, []];
        }
        const valid =
          record.userId === params[2] &&
          record.mfaVersion === params[3] &&
          record.issuedAt === params[4] &&
          record.absoluteExpiresAt === params[5] &&
          record.lastActivityAt === params[6] &&
          String(record.absoluteExpiresAt) > String(params[7]) &&
          String(record.lastActivityAt) > String(params[8]) &&
          String(record.lastActivityAt) < String(params[9]) &&
          milliseconds(record.absoluteExpiresAt) > databaseTime &&
          milliseconds(record.lastActivityAt) + Number(params[10]) * 60_000 >
            databaseTime;
        if (valid) record.lastActivityAt = params[0];
        return [{ affectedRows: valid ? 1 : 0 }, []];
      }
      throw new Error("unexpected SQL");
    },
  };
  const db = drizzle(client as any, { logger: false });
  return {
    store: createDrizzlePortalSessionStore(async () => db),
    records,
    statements,
    missingSchema() {
      missing = true;
    },
    race(fn: () => void) {
      beforeUpdate = fn;
    },
    setDatabaseTime(date: Date) {
      databaseTime = date.getTime();
    },
  };
}

describe("real Drizzle persisted Portal session store with fake SQL", () => {
  it("inserts hash and exact dates, reads through real Drizzle, never executes DDL", async () => {
    const f = fakeSql();
    await f.store.insert(row());
    expect(await f.store.find(row().sessionIdHash)).toEqual(row());
    expect(f.statements[0].sql).toMatch(/^delete from `portal_sessions`/);
    expect(f.statements[1].sql).toMatch(/^insert into `portal_sessions`/);
    expect(f.statements.some(s => /CREATE|ALTER|TRUNCATE/i.test(s.sql))).toBe(
      false
    );
    expect(f.statements.every(s => !s.sql.includes("a".repeat(64)))).toBe(true);
  });
  it("cleanup is bounded to 100 dead rows and preserves live rows before inserting", async () => {
    const f = fakeSql();
    await f.store.insert(row());
    const persisted = structuredClone(f.records.get(row().sessionIdHash)!);
    for (let i = 0; i < 150; i++)
      f.records.set(String(i), {
        ...persisted,
        revokedAt: "2026-12-09 11:59:00.000",
      });
    await f.store.insert({ ...row(), sessionIdHash: "b".repeat(64) });
    expect(f.records.size).toBe(52);
    const cleanup = f.statements
      .filter(s => s.sql.startsWith("delete "))
      .at(-1)!;
    expect(cleanup.sql).toContain("`absoluteExpiresAt` <= ?");
    expect(cleanup.sql).toContain("`revokedAt` is not null");
    expect(cleanup.sql).toContain(
      "order by `portal_sessions`.`absoluteExpiresAt` asc limit ?"
    );
    expect(cleanup.params.at(-1)).toBe(100);
  });
  it("CAS touch is monotonic, requires unrevoked live idle/absolute row and changes only activity", async () => {
    const f = fakeSql();
    await f.store.insert(row());
    const observed = (await f.store.find(row().sessionIdHash))!;
    const next = new Date(now.getTime() + 40_000);
    expect(await f.store.touch(observed, next, 15)).toBe(true);
    expect(await f.store.find(row().sessionIdHash)).toEqual({
      ...row(),
      lastActivityAt: next,
    });
    const update = f.statements.find(s => s.sql.startsWith("update "))!;
    expect(update.sql).toContain("set `lastActivityAt` = ?");
    expect(update.sql).toContain("`lastActivityAt` = ?");
    expect(update.sql).toContain("`revokedAt` is null");
    expect(update.sql).toContain("`absoluteExpiresAt` > ?");
    expect(update.sql).toContain("`lastActivityAt` > ?");
    expect(update.sql).toContain("`lastActivityAt` < ?");
    expect(update.sql).toContain(
      "`portal_sessions`.`absoluteExpiresAt` > CURRENT_TIMESTAMP(3)"
    );
    expect(update.sql).toContain(
      "TIMESTAMPADD(MINUTE, ?, `portal_sessions`.`lastActivityAt`) > CURRENT_TIMESTAMP(3)"
    );
    expect(update.params.at(-1)).toBe(15);
    expect(
      await f.store.touch(observed, new Date(next.getTime() + 1000), 15)
    ).toBe(false);
    expect(
      await f.store.touch({ ...observed, lastActivityAt: next }, now, 15)
    ).toBe(false);
  });
  it.each(["idle", "absolute"])(
    "queued UPDATE executing after %s expiry cannot revive an old JS-live row",
    async reason => {
      const f = fakeSql();
      await f.store.insert(
        reason === "absolute"
          ? { ...row(), absoluteExpiresAt: new Date(now.getTime() + 60_000) }
          : row()
      );
      const observed = (await f.store.find(row().sessionIdHash))!;
      f.race(() =>
        f.setDatabaseTime(
          new Date(now.getTime() + (reason === "idle" ? 15 * 60_000 : 60_000))
        )
      );
      expect(
        await f.store.touch(observed, new Date(now.getTime() + 40_000), 15)
      ).toBe(false);
      expect((await f.store.find(row().sessionIdHash))!.lastActivityAt).toEqual(
        now
      );
    }
  );
  it.each(["idle", "absolute", "revoked", "concurrent-touch"])(
    "does not revive a %s row",
    async reason => {
      const f = fakeSql();
      await f.store.insert(row());
      const observed = (await f.store.find(row().sessionIdHash))!;
      const date = new Date(
        now.getTime() +
          (reason === "idle"
            ? 15 * 60_000
            : reason === "absolute"
              ? 12 * 60 * 60_000
              : 40_000)
      );
      if (reason === "revoked")
        f.race(() => {
          f.records.get(row().sessionIdHash)!.revokedAt =
            "2026-12-09 12:00:01.000";
        });
      if (reason === "concurrent-touch")
        f.race(() => {
          f.records.get(row().sessionIdHash)!.lastActivityAt =
            "2026-12-09 12:00:41.000";
        });
      expect(await f.store.touch(observed, date, 15)).toBe(false);
    }
  );
  it("revokes persistently and idempotently; another store instance observes it", async () => {
    const f = fakeSql();
    await f.store.insert(row());
    await f.store.revoke(row().sessionIdHash, now);
    await f.store.revoke(row().sessionIdHash, new Date(now.getTime() + 1000));
    expect((await f.store.find(row().sessionIdHash))!.revokedAt).toEqual(now);
    const updates = f.statements.filter(s => s.sql.startsWith("update "));
    expect(updates.every(s => s.sql.includes("`revokedAt` is null"))).toBe(
      true
    );
  });
  it("missing row returns null, unavailable DB/schema fails closed without fallback", async () => {
    const f = fakeSql();
    expect(await f.store.find("missing")).toBeNull();
    f.missingSchema();
    await expect(f.store.find("missing")).rejects.toThrow();
    await expect(f.store.insert(row())).rejects.toThrow();
    await expect(
      createDrizzlePortalSessionStore(async () => null).find("missing")
    ).rejects.toThrow("Session storage unavailable.");
  });
});
