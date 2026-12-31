import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { MySql2Session } from "drizzle-orm/mysql2/session";

const require = createRequire(import.meta.url);
// The .js file URL imports the installed ESM adapter, and require loads CJS.
// No adapter mocks, source copies, or rewritten transaction functions are used.
const diagnostic =
  "[drizzle-orm/mysql2] transaction startup failed; owned connection discard attempted";
const isolation = { isolationLevel: "serializable" } as const;
const startOptions = {
  isolationLevel: "repeatable read",
  accessMode: "read only",
  withConsistentSnapshot: true,
} as const;

type Query = { sql: string; rowsAsArray?: boolean; typeCast?: unknown };
type QueryResult = [{ affectedRows: number; insertId: number }, unknown[]];
const result = (): QueryResult => [{ affectedRows: 0, insertId: 0 }, []];
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function caught(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as Error & { cause?: unknown };
  }
  throw new Error("Expected transaction failure");
}

for (const format of ["ESM", "CJS"] as const) {
  describe(`actual patched mysql2 adapter (${format})`, () => {
    let Session: typeof MySql2Session;
    let Dialect: any;
    let clock = 2_000_000_000_000;
    let warn: ReturnType<typeof vi.spyOn>;

    beforeAll(async () => {
      if (format === "CJS") {
        Session = require("drizzle-orm/mysql2/session").MySql2Session;
        Dialect = require("drizzle-orm/mysql-core/dialect").MySqlDialect;
      } else {
        const cjsPath = require.resolve("drizzle-orm/mysql2/session");
        const dialectPath = require.resolve("drizzle-orm/mysql-core/dialect");
        Session = (
          await import(
            /* @vite-ignore */ pathToFileURL(cjsPath.replace(/\.cjs$/, ".js"))
              .href
          )
        ).MySql2Session;
        Dialect = (
          await import(
            /* @vite-ignore */ pathToFileURL(
              dialectPath.replace(/\.cjs$/, ".js")
            ).href
          )
        ).MySqlDialect;
      }
    });
    beforeEach(() => {
      clock += 120_000;
      vi.spyOn(Date, "now").mockImplementation(() => clock);
      warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    function fixture({
      pooled = true,
      query = async (_sql: string): Promise<QueryResult> => result(),
      schema,
      options = { mode: "default" },
    }: {
      pooled?: boolean;
      query?: (sql: string) => Promise<QueryResult>;
      schema?: unknown;
      options?: any;
    } = {}) {
      const sql: string[] = [];
      const connection = {
        query: vi.fn(async (statement: Query, params: unknown[]) => {
          sql.push(statement.sql);
          expect(params).toEqual([]);
          expect(statement.typeCast).toBeTypeOf("function");
          return query(statement.sql);
        }),
        release: vi.fn(),
        destroy: vi.fn(),
      };
      const pool = { getConnection: vi.fn(async () => connection) };
      const session = new Session(
        (pooled ? pool : connection) as never,
        new Dialect(),
        schema as never,
        options
      );
      const callback = vi.fn(async () => "callback-result");
      return { session, connection, pool, callback, sql };
    }

    function discarded(f: ReturnType<typeof fixture>) {
      expect(f.connection.destroy).toHaveBeenCalledTimes(1);
      expect(f.connection.release).not.toHaveBeenCalled();
      expect(f.callback).not.toHaveBeenCalled();
      expect(f.pool.getConnection).toHaveBeenCalledTimes(1);
    }

    it("commits a successful callback once and releases exactly once", async () => {
      const f = fixture();
      await expect(f.session.transaction(f.callback)).resolves.toBe(
        "callback-result"
      );
      expect(f.sql).toEqual(["begin", "commit"]);
      expect(f.callback).toHaveBeenCalledTimes(1);
      expect(f.pool.getConnection).toHaveBeenCalledTimes(1);
      expect(f.connection.release).toHaveBeenCalledTimes(1);
      expect(f.connection.destroy).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it("does not clean up or diagnose a rejected checkout", async () => {
      const f = fixture();
      const original = new Error("synthetic checkout");
      f.pool.getConnection.mockRejectedValueOnce(original);
      await expect(f.session.transaction(f.callback)).rejects.toBe(original);
      expect(f.pool.getConnection).toHaveBeenCalledTimes(1);
      expect(f.sql).toEqual([]);
      expect(f.callback).not.toHaveBeenCalled();
      expect(f.connection.release).not.toHaveBeenCalled();
      expect(f.connection.destroy).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it("owns cleanup before checked-out session construction", async () => {
      const original = new Error("synthetic session construction");
      let reads = 0;
      const f = fixture({
        options: {
          mode: "default",
          get logger() {
            if (++reads > 1) throw original;
            return undefined;
          },
        },
      });
      await expect(f.session.transaction(f.callback)).rejects.toBe(original);
      discarded(f);
      expect(f.sql).toEqual([]);
    });

    it("owns cleanup before transaction construction", async () => {
      const original = new Error("synthetic transaction construction");
      const f = fixture({
        schema: {
          get schema() {
            throw original;
          },
        },
      });
      await expect(f.session.transaction(f.callback)).rejects.toBe(original);
      discarded(f);
      expect(f.sql).toEqual([]);
    });

    it.each([
      "isolationLevel",
      "withConsistentSnapshot",
      "accessMode",
    ] as const)(
      "discards when %s SQL construction throws without replacing the error",
      async property => {
        const original = new Error("synthetic configuration construction");
        const config = Object.defineProperty({}, property, {
          get() {
            throw original;
          },
        });
        const f = fixture();
        await expect(f.session.transaction(f.callback, config)).rejects.toBe(
          original
        );
        discarded(f);
        expect(f.sql).toEqual([]);
      }
    );

    it("discards if START configuration construction throws after successful SET", async () => {
      const original = new Error("synthetic post-SET construction");
      const config = {
        ...isolation,
        get accessMode(): "read only" {
          throw original;
        },
      };
      const f = fixture();
      await expect(f.session.transaction(f.callback, config)).rejects.toBe(
        original
      );
      discarded(f);
      expect(f.sql).toEqual(["set transaction isolation level serializable"]);
    });

    it.each([
      ["SET", isolation, "set transaction isolation level serializable"],
      ["BEGIN without options", undefined, "begin"],
      ["BEGIN with empty options", {}, "begin"],
      [
        "START",
        startOptions,
        "start transaction with consistent snapshot read only",
      ],
    ] as const)(
      "discards on rejected %s, without callback replay or rollback",
      async (_name, config, failureSql) => {
        const original = new Error(
          "synthetic startup driver error: SQL secret params account-id"
        );
        const f = fixture({
          query: async sql => {
            if (sql === failureSql) throw original;
            return result();
          },
        });
        const error = await caught(f.session.transaction(f.callback, config));
        // The real prepared-query layer wraps driver errors; that wrapper is kept.
        expect(error.name).toBe("Error");
        expect(error.cause).toBe(original);
        discarded(f);
        expect(f.sql).toEqual(
          config === startOptions
            ? ["set transaction isolation level repeatable read", failureSql]
            : [failureSql]
        );
        expect(warn.mock.calls).toEqual([[diagnostic]]);
      }
    );

    it("treats a fatal-style driver startup error as uncertain and discards", async () => {
      const original = Object.assign(
        new Error("synthetic fatal error with private details"),
        {
          fatal: true,
          code: "PROTOCOL_CONNECTION_LOST",
          sql: "secret",
          parameters: ["private"],
        }
      );
      const f = fixture({
        query: async () => {
          throw original;
        },
      });
      expect((await caught(f.session.transaction(f.callback))).cause).toBe(
        original
      );
      discarded(f);
      expect(warn.mock.calls).toEqual([[diagnostic]]);
    });

    it("keeps the exact synchronous startup error if destroy also throws", async () => {
      const original = new Error("synthetic logger startup failure");
      const f = fixture({
        options: {
          mode: "default",
          logger: {
            logQuery() {
              throw original;
            },
          },
        },
      });
      f.connection.destroy.mockImplementationOnce(() => {
        throw new Error("synthetic discard failure");
      });
      await expect(f.session.transaction(f.callback)).rejects.toBe(original);
      discarded(f);
      expect(warn.mock.calls).toEqual([[diagnostic]]);
    });

    it.each(["SET", "BEGIN", "START"] as const)(
      "does not clean up or run callback while %s startup is pending",
      async phase => {
        const pending = deferred<QueryResult>();
        const target =
          phase === "SET"
            ? "set transaction isolation level serializable"
            : phase === "START"
              ? "start transaction read only"
              : "begin";
        const f = fixture({
          query: async sql => (sql === target ? pending.promise : result()),
        });
        const config =
          phase === "SET"
            ? isolation
            : phase === "START"
              ? { accessMode: "read only" as const }
              : undefined;
        const transaction = f.session.transaction(f.callback, config);
        await vi.waitFor(() => expect(f.sql).toContain(target));
        expect(f.connection.destroy).not.toHaveBeenCalled();
        expect(f.connection.release).not.toHaveBeenCalled();
        expect(f.callback).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
        pending.resolve(result());
        await expect(transaction).resolves.toBe("callback-result");
        expect(f.callback).toHaveBeenCalledTimes(1);
        expect(f.connection.release).toHaveBeenCalledTimes(1);
        expect(f.connection.destroy).not.toHaveBeenCalled();
      }
    );

    it("discards once when a previously pending BEGIN eventually rejects", async () => {
      const pending = deferred<QueryResult>();
      const original = new Error("synthetic late BEGIN failure");
      const f = fixture({ query: () => pending.promise });
      const transaction = caught(f.session.transaction(f.callback));
      await vi.waitFor(() => expect(f.sql).toEqual(["begin"]));
      expect(f.connection.destroy).not.toHaveBeenCalled();
      pending.reject(original);
      expect((await transaction).cause).toBe(original);
      discarded(f);
    });

    it("keeps callback rejection, rollback and release unchanged without replay", async () => {
      const original = new Error("synthetic callback failure");
      const f = fixture();
      f.callback.mockRejectedValueOnce(original);
      await expect(f.session.transaction(f.callback)).rejects.toBe(original);
      expect(f.sql).toEqual(["begin", "rollback"]);
      expect(f.callback).toHaveBeenCalledTimes(1);
      expect(f.connection.release).toHaveBeenCalledTimes(1);
      expect(f.connection.destroy).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it("keeps commit rejection followed by rollback and release unchanged", async () => {
      const original = new Error("synthetic commit failure");
      const f = fixture({
        query: async sql => {
          if (sql === "commit") throw original;
          return result();
        },
      });
      expect((await caught(f.session.transaction(f.callback))).cause).toBe(
        original
      );
      expect(f.sql).toEqual(["begin", "commit", "rollback"]);
      expect(f.callback).toHaveBeenCalledTimes(1);
      expect(f.connection.release).toHaveBeenCalledTimes(1);
      expect(f.connection.destroy).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it("preserves baseline rollback-rejection precedence and still releases", async () => {
      const callbackError = new Error("synthetic callback failure");
      const rollbackError = new Error("synthetic rollback failure");
      const f = fixture({
        query: async sql => {
          if (sql === "rollback") throw rollbackError;
          return result();
        },
      });
      f.callback.mockRejectedValueOnce(callbackError);
      const error = await caught(f.session.transaction(f.callback));
      expect(error.cause).toBe(rollbackError);
      expect(error).not.toBe(callbackError);
      expect(f.sql).toEqual(["begin", "rollback"]);
      expect(f.callback).toHaveBeenCalledTimes(1);
      expect(f.connection.release).toHaveBeenCalledTimes(1);
      expect(f.connection.destroy).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it("preserves release-error precedence after confirmed startup", async () => {
      const original = new Error("synthetic release failure");
      const f = fixture();
      f.connection.release.mockImplementationOnce(() => {
        throw original;
      });
      await expect(f.session.transaction(f.callback)).rejects.toBe(original);
      expect(f.sql).toEqual(["begin", "commit"]);
      expect(f.callback).toHaveBeenCalledTimes(1);
      expect(f.connection.destroy).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      [
        { isolationLevel: "read committed" },
        ["set transaction isolation level read committed", "begin", "commit"],
      ],
      [
        { accessMode: "read write" },
        ["start transaction read write", "commit"],
      ],
      [
        { withConsistentSnapshot: true },
        ["start transaction with consistent snapshot", "commit"],
      ],
      [
        startOptions,
        [
          "set transaction isolation level repeatable read",
          "start transaction with consistent snapshot read only",
          "commit",
        ],
      ],
    ] as const)(
      "preserves explicit options and exact existing SQL: %j",
      async (config, sql) => {
        const f = fixture();
        await f.session.transaction(f.callback, config);
        expect(f.sql).toEqual(sql);
        expect(f.connection.release).toHaveBeenCalledTimes(1);
        expect(f.connection.destroy).not.toHaveBeenCalled();
      }
    );

    it.each([true, false])(
      "keeps nested savepoint success and recoverable failure (pooled=%s)",
      async pooled => {
        const f = fixture({ pooled });
        const nestedSuccess = vi.fn(async () => "nested-result");
        const original = new Error("synthetic nested failure");
        const nestedFailure = vi.fn(async () => {
          throw original;
        });
        const outer = vi.fn(async (tx: any) => {
          expect(await tx.transaction(nestedSuccess)).toBe("nested-result");
          await expect(tx.transaction(nestedFailure)).rejects.toBe(original);
          return "outer-result";
        });
        await expect(f.session.transaction(outer)).resolves.toBe(
          "outer-result"
        );
        expect(f.sql).toEqual([
          "begin",
          "savepoint sp1",
          "release savepoint sp1",
          "savepoint sp1",
          "rollback to savepoint sp1",
          "commit",
        ]);
        expect(outer).toHaveBeenCalledTimes(1);
        expect(nestedSuccess).toHaveBeenCalledTimes(1);
        expect(nestedFailure).toHaveBeenCalledTimes(1);
        expect(f.pool.getConnection).toHaveBeenCalledTimes(pooled ? 1 : 0);
        expect(f.connection.release).toHaveBeenCalledTimes(pooled ? 1 : 0);
        expect(f.connection.destroy).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      }
    );

    it.each([
      "begin",
      "set transaction isolation level serializable",
      "start transaction read only",
      "commit",
      "rollback",
      "callback",
    ])(
      "never releases or destroys a direct caller-owned connection on %s rejection",
      async failure => {
        const original = new Error("synthetic direct failure");
        const f = fixture({
          pooled: false,
          query: async sql => {
            if (sql === failure) throw original;
            return result();
          },
        });
        if (failure === "callback" || failure === "rollback")
          f.callback.mockRejectedValueOnce(original);
        const config = failure.startsWith("set")
          ? isolation
          : failure.startsWith("start")
            ? { accessMode: "read only" as const }
            : undefined;
        const error = await caught(f.session.transaction(f.callback, config));
        expect(error === original || error.cause === original).toBe(true);
        expect(f.pool.getConnection).not.toHaveBeenCalled();
        expect(f.connection.release).not.toHaveBeenCalled();
        expect(f.connection.destroy).not.toHaveBeenCalled();
        expect(f.callback).toHaveBeenCalledTimes(
          ["callback", "commit", "rollback"].includes(failure) ? 1 : 0
        );
        expect(warn).not.toHaveBeenCalled();
      }
    );

    it("does not take ownership of direct connection on construction/configuration errors", async () => {
      const original = new Error("synthetic direct construction/configuration");
      const construction = fixture({
        pooled: false,
        schema: {
          get schema() {
            throw original;
          },
        },
      });
      const configuration = fixture({ pooled: false });
      const config = {
        get isolationLevel(): "serializable" {
          throw original;
        },
      };
      await expect(
        construction.session.transaction(construction.callback)
      ).rejects.toBe(original);
      await expect(
        configuration.session.transaction(configuration.callback, config)
      ).rejects.toBe(original);
      for (const f of [construction, configuration]) {
        expect(f.connection.release).not.toHaveBeenCalled();
        expect(f.connection.destroy).not.toHaveBeenCalled();
        expect(f.callback).not.toHaveBeenCalled();
      }
      expect(warn).not.toHaveBeenCalled();
    });

    it("keeps capacity after 25 startup failures beyond a ten-connection limit", async () => {
      const live = new Set<object>();
      const connections: Array<{
        release: ReturnType<typeof vi.fn>;
        destroy: ReturnType<typeof vi.fn>;
      }> = [];
      let fail = true;
      const original = new Error("synthetic repeated startup failure");
      const pool = {
        getConnection: vi.fn(async () => {
          if (live.size >= 10) throw new Error("synthetic pool exhausted");
          const connection = {
            query: vi.fn(async () => {
              if (fail) throw original;
              return result();
            }),
            destroy: vi.fn(() => {
              live.delete(connection);
            }),
            release: vi.fn(() => {
              live.delete(connection);
            }),
          };
          live.add(connection);
          connections.push(connection);
          return connection;
        }),
      };
      const session = new Session(pool as never, new Dialect(), undefined, {
        mode: "default",
      });
      const callback = vi.fn(async () => "healthy");
      for (let i = 0; i < 25; i++) {
        expect((await caught(session.transaction(callback))).cause).toBe(
          original
        );
        expect(live.size).toBe(0);
      }
      expect(callback).not.toHaveBeenCalled();
      expect(
        connections.every(
          c =>
            c.destroy.mock.calls.length === 1 &&
            c.release.mock.calls.length === 0
        )
      ).toBe(true);
      fail = false;
      await expect(session.transaction(callback)).resolves.toBe("healthy");
      expect(callback).toHaveBeenCalledTimes(1);
      expect(pool.getConnection).toHaveBeenCalledTimes(26);
      expect(live.size).toBe(0);
      expect(warn.mock.calls).toEqual([[diagnostic]]);
    });

    it("rate-limits a fixed redacted diagnostic per module, even when discard fails", async () => {
      const privateError = Object.assign(
        new Error("private SQL account-987 token parameters"),
        {
          sql: "secret SQL",
          params: ["secret parameter"],
          threadId: 123456,
        }
      );
      const run = async () => {
        const f = fixture({
          query: async () => {
            throw privateError;
          },
        });
        f.connection.destroy.mockImplementationOnce(() => {
          throw privateError;
        });
        expect((await caught(f.session.transaction(f.callback))).cause).toBe(
          privateError
        );
        discarded(f);
      };
      await run();
      await run();
      clock += 59_999;
      await run();
      expect(warn.mock.calls).toEqual([[diagnostic]]);
      clock += 1;
      await run();
      expect(warn.mock.calls).toEqual([[diagnostic], [diagnostic]]);
    });

    it.each(["console", "clock"])(
      "suppresses %s diagnostic failures without replacing startup errors",
      async failure => {
        const original = new Error("synthetic startup failure");
        const f = fixture({
          options: {
            mode: "default",
            logger: {
              logQuery() {
                throw original;
              },
            },
          },
        });
        if (failure === "console")
          warn.mockImplementation(() => {
            throw new Error("synthetic diagnostic failure");
          });
        else
          vi.mocked(Date.now).mockImplementation(() => {
            throw new Error("synthetic clock failure");
          });
        await expect(f.session.transaction(f.callback)).rejects.toBe(original);
        discarded(f);
      }
    );
  });
}
