import { Readable } from "node:stream";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PrecheckError,
  type PrecheckWrite,
} from "../shared/commission-precheck";

const m = vi.hoisted(() => ({
  pool: { getConnection: vi.fn() },
  getPool: vi.fn(),
  factory: vi.fn(),
  verifyKey: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  guards: [] as Array<() => Promise<void>>,
}));
vi.mock("./db", () => ({ getRawDbPool: m.getPool }));
vi.mock("./commission-precheck-store", () => ({
  createCommissionPrecheckStore: (
    pool: unknown,
    options: { guard?: () => Promise<void> } = {}
  ) => {
    m.factory(pool, options);
    if (options.guard) m.guards.push(options.guard);
    const checked = async (work: () => Promise<unknown>) => {
      await options.guard?.();
      const result = await work();
      await options.guard?.();
      return result;
    };
    return {
      verifyKey: m.verifyKey,
      read: (ids: number[]) => checked(() => m.read(ids)),
      save: (rows: PrecheckWrite[], actor: unknown) =>
        checked(() => m.save(rows, actor)),
    };
  },
}));
import { createCommissionPrecheckHttpRouter } from "./commission-precheck-http";

const key = `cp_${"K".repeat(43)}`;
const at = "2026-12-11T12:00:00.000Z";
const write = (patch: Record<string, unknown> = {}) => ({
  booking_id: 17,
  precheck_status: "ready",
  precheck_note: "PTS reviewed",
  precheck_pts_summary: "Current PTS",
  precheck_checked_at: at,
  precheck_pts_observed_at: at,
  source_token: "a".repeat(64),
  expected_revision: 0,
  ...patch,
});
type HttpResult = {
  statusCode: number;
  body: any;
  headers: Record<string, string>;
  res: any;
};
/** Drives the real Router and JSON parser using a readable request, with no server/socket. */
function request(
  router: ReturnType<typeof createCommissionPrecheckHttpRouter>,
  options: {
    method?: string;
    path?: string;
    query?: Record<string, unknown>;
    headers?: Record<string, string>;
    body?: unknown;
    raw?: string;
    ip?: string;
  } = {}
): Promise<HttpResult> {
  const raw =
    options.raw ??
    (options.body === undefined ? "" : JSON.stringify(options.body));
  const headers: Record<string, string> = {
    "x-api-key": key,
    ...options.headers,
  };
  if (raw) {
    headers["content-type"] ??= "application/json";
    headers["content-length"] = String(Buffer.byteLength(raw));
  }
  const req: any = new Readable({
    read() {
      if (raw) this.push(Buffer.from(raw));
      this.push(null);
    },
  });
  Object.assign(req, {
    method: options.method ?? "GET",
    url: options.path ?? "/",
    originalUrl: options.path ?? "/",
    headers,
    query: options.query ?? { booking_ids: "17" },
    ip: options.ip ?? "192.0.2.17",
    socket: { remoteAddress: options.ip ?? "192.0.2.17" },
    httpVersion: "1.1",
    header: (name: string) => headers[name.toLowerCase()],
    get: (name: string) => headers[name.toLowerCase()],
  });
  return new Promise((resolve, reject) => {
    const responseHeaders: Record<string, string> = {};
    const res: any = { locals: {}, statusCode: 200, headersSent: false };
    res.setHeader = vi.fn((name: string, value: string) => {
      responseHeaders[name.toLowerCase()] = value;
      return res;
    });
    res.getHeader = (name: string) => responseHeaders[name.toLowerCase()];
    res.status = vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    });
    res.json = vi.fn((body: unknown) => {
      res.headersSent = true;
      resolve({
        statusCode: res.statusCode,
        body,
        headers: responseHeaders,
        res,
      });
      return res;
    });
    (router as any).handle(req, res, (error?: unknown) =>
      reject(error ?? new Error("Router did not produce a response"))
    );
  });
}
const router = (now?: () => number) =>
  createCommissionPrecheckHttpRouter({ pool: m.getPool, now });

beforeEach(() => {
  vi.resetAllMocks();
  m.guards.length = 0;
  vi.stubEnv("DATABASE_URL", "offline-precheck-binding");
  m.getPool.mockResolvedValue(m.pool);
  m.verifyKey.mockResolvedValue({ fingerprint: "a".repeat(64), revision: 2 });
  m.read.mockResolvedValue({
    asOf: at,
    rows: [
      {
        bookingId: 17,
        revision: 0,
        sourceFingerprint: "a".repeat(64),
        orbitRevision: null,
        ptsRef: "PTS-17",
        orbitRef: "JLT-17",
        record: null,
        displayStatus: "unchecked",
        staleReason: null,
      },
    ],
  });
  m.save.mockImplementation(async (rows: PrecheckWrite[]) =>
    rows.map(row => ({
      bookingId: row.booking_id,
      revision: row.expected_revision + 1,
      displayStatus: row.precheck_status,
    }))
  );
});
afterEach(() => vi.unstubAllEnvs());

describe("commission precheck HTTP own-key boundary", () => {
  it("authenticates before reading and re-verifies around the guarded store result", async () => {
    const response = await request(router());
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual(await m.read.mock.results[0].value);
    expect(m.verifyKey).toHaveBeenCalledTimes(4);
    expect(m.verifyKey.mock.calls.every(([value]) => value === key)).toBe(true);
    expect(m.factory.mock.calls[0]).toEqual([m.pool, {}]);
    expect(m.factory.mock.calls[1][1]).toEqual({ guard: expect.any(Function) });
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.res).not.toHaveProperty("cookie");
  });
  it.each(["PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])(
    "rejects %s before any pool or key lookup",
    async method => {
      const response = await request(router(), { method });
      expect(response).toMatchObject({
        statusCode: 405,
        body: { error: "METHOD_NOT_ALLOWED" },
        headers: { "cache-control": "no-store" },
      });
      expect(m.getPool).not.toHaveBeenCalled();
    }
  );
  it("does not accept cookies, bearer auth, a query key, or undersized/whitespace/oversized keys", async () => {
    const invalidHeaders: Array<Record<string, string>> = [
      { "x-api-key": "", cookie: "session=synthetic-admin" },
      { "x-api-key": "", authorization: `Bearer ${key}` },
      { "x-api-key": "short" },
      { "x-api-key": "k".repeat(129) },
      { "x-api-key": ` ${key}` },
    ];
    for (const headers of invalidHeaders) {
      const response = await request(router(), { headers });
      expect(response).toMatchObject({
        statusCode: 401,
        body: { error: "UNAUTHORIZED" },
      });
    }
    expect(
      (
        await request(router(), {
          headers: { "x-api-key": "" },
          query: { booking_ids: "17", api_key: key },
        })
      ).statusCode
    ).toBe(401);
    expect(m.getPool).not.toHaveBeenCalled();
  });
  it("rejects a general-purpose key or revoked own key with a bounded error", async () => {
    m.verifyKey.mockResolvedValue(null);
    const response = await request(router(), {
      headers: { "x-api-key": "general-purpose-key-which-is-not-owned" },
    });
    expect(response).toMatchObject({
      statusCode: 401,
      body: { error: "UNAUTHORIZED" },
    });
    expect(m.read).not.toHaveBeenCalled();
  });
  it.each(["fingerprint", "revision"])(
    "rejects a changed key %s between auth and initial guard",
    async field => {
      m.verifyKey
        .mockResolvedValueOnce({ fingerprint: "a".repeat(64), revision: 2 })
        .mockResolvedValue({
          fingerprint:
            field === "fingerprint" ? "b".repeat(64) : "a".repeat(64),
          revision: field === "revision" ? 3 : 2,
        });
      expect(await request(router())).toMatchObject({
        statusCode: 401,
        body: { error: "UNAUTHORIZED" },
      });
      expect(m.read).not.toHaveBeenCalled();
    }
  );
  it("withholds a read revoked before settlement and latches the guard denial", async () => {
    m.read.mockImplementation(async () => {
      m.verifyKey.mockResolvedValue(null);
      return { asOf: at, rows: [{ secret: "withheld" }] };
    });
    const response = await request(router());
    expect(response).toMatchObject({
      statusCode: 401,
      body: { error: "AUTH_DENIED" },
    });
    const count = m.verifyKey.mock.calls.length;
    m.verifyKey.mockResolvedValue({ fingerprint: "a".repeat(64), revision: 2 });
    await expect(m.guards[0]()).rejects.toMatchObject({ code: "AUTH_DENIED" });
    expect(m.verifyKey).toHaveBeenCalledTimes(count);
    expect(JSON.stringify(response.body)).not.toContain("withheld");
  });
  it("withholds a save after rotation and does not retry it", async () => {
    m.save.mockImplementation(async () => {
      m.verifyKey.mockResolvedValue({
        fingerprint: "b".repeat(64),
        revision: 3,
      });
      return [{ bookingId: 17 }];
    });
    expect(
      await request(router(), { method: "POST", body: { results: [write()] } })
    ).toMatchObject({ statusCode: 401, body: { error: "AUTH_DENIED" } });
    expect(m.save).toHaveBeenCalledOnce();
  });
  it("denies changed database bindings before guarded access or after a read", async () => {
    m.getPool.mockImplementation(async () => {
      vi.stubEnv("DATABASE_URL", "changed-before-auth");
      return m.pool;
    });
    expect(await request(router())).toMatchObject({
      statusCode: 503,
      body: { error: "UNAVAILABLE" },
    });
    expect(m.verifyKey).not.toHaveBeenCalled();
    vi.stubEnv("DATABASE_URL", "offline-precheck-binding");
    m.getPool.mockResolvedValue(m.pool);
    m.read.mockImplementation(async () => {
      vi.stubEnv("DATABASE_URL", "changed-during-read");
      return { rows: [] };
    });
    expect(await request(router())).toMatchObject({
      statusCode: 401,
      body: { error: "AUTH_DENIED" },
    });
  });
  it("returns no key, binding, or internal error details on pool/verifier failure", async () => {
    const secret = `${key}:private-database-binding`;
    m.getPool.mockRejectedValueOnce(new Error(secret));
    expect(await request(router())).toMatchObject({
      statusCode: 503,
      body: { error: "UNAVAILABLE" },
    });
    m.verifyKey.mockRejectedValueOnce(new Error(secret));
    const response = await request(router());
    expect(response).toMatchObject({
      statusCode: 503,
      body: { error: "UNAVAILABLE" },
    });
    expect(JSON.stringify(response.body)).not.toContain(secret);
  });
  it("returns unavailable if no database pool exists", async () => {
    m.getPool.mockResolvedValue(null);
    expect(await request(router())).toMatchObject({
      statusCode: 503,
      body: { error: "UNAVAILABLE" },
    });
  });
  it("limits attempts per IP to 60/minute and starts a fresh window", async () => {
    let time = Date.parse(at);
    const app = router(() => time);
    for (let n = 0; n < 60; n++)
      expect((await request(app)).statusCode).toBe(200);
    expect(await request(app)).toMatchObject({
      statusCode: 429,
      body: { error: "RATE_LIMITED" },
    });
    expect(m.verifyKey).toHaveBeenCalledTimes(240);
    expect((await request(app, { ip: "192.0.2.18" })).statusCode).toBe(200);
    time += 60_000;
    expect((await request(app)).statusCode).toBe(200);
  });
});

describe("actual precheck GET metadata and POST parser handlers", () => {
  it("accepts up to 2000 unique metadata IDs and never invokes writes or financial services", async () => {
    const booking_ids = Array.from({ length: 2000 }, (_, i) => i + 1).join(",");
    const response = await request(router(), { query: { booking_ids } });
    expect(response.statusCode).toBe(200);
    expect(m.read).toHaveBeenCalledWith(
      Array.from({ length: 2000 }, (_, i) => i + 1)
    );
    expect(m.save).not.toHaveBeenCalled();
    for (const field of [
      "expectedCommission",
      "grossCost",
      "totalNetCost",
      "keyHash",
      "apiKey",
    ])
      expect(JSON.stringify(response.body)).not.toContain(field);
  });
  it("rejects malformed, repeated, extra, unsafe, and over-limit GET IDs", async () => {
    const queries = [
      {},
      { booking_ids: ["17", "18"] },
      { booking_ids: "0" },
      { booking_ids: "-1" },
      { booking_ids: "01" },
      { booking_ids: "17,17" },
      { booking_ids: "17," },
      { booking_ids: "1.5" },
      { booking_ids: "17 18" },
      { booking_ids: "9007199254740992" },
      { booking_ids: "17", includeFinance: "true" },
      { booking_ids: Array.from({ length: 2001 }, (_, i) => i + 1).join(",") },
    ];
    for (const query of queries)
      expect(await request(router(), { query })).toMatchObject({
        statusCode: 400,
        body: { error: "INPUT_INVALID" },
      });
    expect(m.read).not.toHaveBeenCalled();
  });
  it("parses a real JSON stream and preserves revision/source/UTC tokens for the bot service", async () => {
    const response = await request(router(), {
      method: "POST",
      body: { results: [write({ precheck_note: "  PTS reviewed  " })] },
    });
    expect(response).toMatchObject({
      statusCode: 200,
      body: {
        results: [{ bookingId: 17, revision: 1, displayStatus: "ready" }],
      },
    });
    expect(m.save.mock.calls[0][0]).toEqual([write()]);
    expect(m.save.mock.calls[0][1]).toMatchObject({
      kind: "bot",
      name: "JLT Grok Bot",
    });
    expect(m.read).not.toHaveBeenCalled();
  });
  it("passes the store-valid server-owned bot actor with ID zero", async () => {
    await request(router(), { method: "POST", body: { results: [write()] } });
    const actual = await vi.importActual<
      typeof import("./commission-precheck-store")
    >("./commission-precheck-store");
    const actor = m.save.mock.calls[0][1];
    // The actual store must not reject actor validation before its first guarded SQL access.
    const guard = vi.fn(async () => {
      throw new Error("offline guard deliberately stops SQL");
    });
    await expect(
      actual
        .createCommissionPrecheckStore(m.pool as any, { guard })
        .save([write() as PrecheckWrite], actor)
    ).rejects.toMatchObject({ code: "AUTH_DENIED" });
    expect(actor).toEqual({ kind: "bot", id: 0, name: "JLT Grok Bot" });
    expect(guard).toHaveBeenCalled();
    expect(m.pool.getConnection).not.toHaveBeenCalled();
  });
  it("allows exactly 100 records and delegates their time checks to the service", async () => {
    const results = Array.from({ length: 100 }, (_, i) =>
      write({ booking_id: i + 1 })
    );
    expect(
      (await request(router(), { method: "POST", body: { results } }))
        .statusCode
    ).toBe(200);
    expect(m.save.mock.calls[0][0]).toHaveLength(100);
    m.save.mockRejectedValueOnce(new PrecheckError("INPUT_INVALID"));
    expect(
      await request(router(), {
        method: "POST",
        body: {
          results: [write({ precheck_checked_at: "2099-12-11T12:00:00.000Z" })],
        },
      })
    ).toMatchObject({ statusCode: 400, body: { error: "INPUT_INVALID" } });
  });
  it("rejects unknown fields, missing required latches, duplicate IDs, and oversized batches before save", async () => {
    const missing: Record<string, unknown> = write();
    delete missing.source_token;
    const missingRevision: Record<string, unknown> = write();
    delete missingRevision.expected_revision;
    const missingTime: Record<string, unknown> = write();
    delete missingTime.precheck_checked_at;
    const bodies = [
      {},
      { results: [] },
      { results: [missing] },
      { results: [missingRevision] },
      { results: [missingTime] },
      { results: [write(), write()] },
      { results: [write({ authorId: 123 })] },
      { results: [write({ expectedCommission: 999 })] },
      { results: [write({ precheck_note: "a".repeat(241) })] },
      { results: [write()], actor: { kind: "staff", id: 99 } },
      {
        results: Array.from({ length: 101 }, (_, i) =>
          write({ booking_id: i + 1 })
        ),
      },
    ];
    for (const body of bodies)
      expect(await request(router(), { method: "POST", body })).toMatchObject({
        statusCode: 400,
        body: { error: "INPUT_INVALID" },
      });
    expect(m.save).not.toHaveBeenCalled();
  });
  it("uses the actual parser error handler for malformed JSON and rejects primitive JSON", async () => {
    for (const raw of ['{"results":', '"primitive"']) {
      expect(await request(router(), { method: "POST", raw })).toMatchObject({
        statusCode: 400,
        body: { error: "INPUT_INVALID" },
      });
    }
    expect(m.save).not.toHaveBeenCalled();
  });
  it("rejects a >64KB JSON stream via the mounted parser before business handling", async () => {
    const response = await request(router(), {
      method: "POST",
      body: { padding: "x".repeat(65 * 1024) },
    });
    expect(response).toMatchObject({
      statusCode: 413,
      body: { error: "PAYLOAD_TOO_LARGE" },
      headers: { "cache-control": "no-store" },
    });
    expect(m.save).not.toHaveBeenCalled();
  });
  it("authenticates before reading a malformed or oversized body", async () => {
    m.verifyKey.mockResolvedValue(null);
    expect(
      await request(router(), {
        method: "POST",
        raw: "{" + "x".repeat(70 * 1024),
      })
    ).toMatchObject({ statusCode: 401, body: { error: "UNAUTHORIZED" } });
    expect(m.save).not.toHaveBeenCalled();
  });
  it("does not parse text/plain into an accepted write", async () => {
    expect(
      await request(router(), {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: { results: [write()] },
      })
    ).toMatchObject({ statusCode: 400, body: { error: "INPUT_INVALID" } });
    expect(m.save).not.toHaveBeenCalled();
  });
  it.each([
    ["INPUT_INVALID", 400],
    ["AUTH_DENIED", 401],
    ["SOURCE_CHANGED", 409],
    ["REVISION_CONFLICT", 409],
    ["STAFF_OWNED", 409],
    ["NOT_DUE", 404],
    ["UNAVAILABLE", 503],
  ] as const)(
    "maps service %s to safe HTTP %s on both handlers",
    async (code, statusCode) => {
      m.read.mockRejectedValue(new PrecheckError(code));
      m.save.mockRejectedValue(new PrecheckError(code));
      expect(await request(router())).toMatchObject({
        statusCode,
        body: { error: code },
      });
      expect(
        await request(router(), {
          method: "POST",
          body: { results: [write()] },
        })
      ).toMatchObject({ statusCode, body: { error: code } });
    }
  );
  it("returns bounded unexpected errors and a safe 404 for unregistered own-key routes", async () => {
    m.read.mockRejectedValue(new Error(`${key}:database-private-error`));
    expect(await request(router())).toMatchObject({
      statusCode: 503,
      body: { error: "UNAVAILABLE" },
    });
    expect(await request(router(), { path: "/rotate-key" })).toMatchObject({
      statusCode: 404,
      body: { error: "NOT_FOUND" },
    });
    expect(m.save).not.toHaveBeenCalled();
  });
  it("mounts the 64KB precheck router before the existing general 50MB parser", () => {
    const source = readFileSync(
      new URL("./_core/index.ts", import.meta.url),
      "utf8"
    );
    const mount = source.indexOf(
      'app.use("/api/commission-due/precheck", commissionPrecheckHttpRouter)'
    );
    expect(mount).toBeGreaterThan(-1);
    expect(mount).toBeLessThan(
      source.indexOf('app.use(express.json({ limit: "50mb" }))')
    );
    const module = readFileSync(
      new URL("./commission-precheck-http.ts", import.meta.url),
      "utf8"
    );
    expect(module).not.toMatch(/console\.(?:log|warn|error)|logger\./);
  });
});

describe("bounded read-only key authorization", () => {
  it("returns unavailable for a hanging initial key lookup and ignores its late result", async () => {
    vi.useFakeTimers();
    let settle!: (value: { fingerprint: string; revision: number }) => void;
    m.verifyKey.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          settle = resolve;
        })
    );
    try {
      const response = request(router());
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await response).toMatchObject({
        statusCode: 503,
        body: { error: "UNAVAILABLE" },
      });
      settle({ fingerprint: "a".repeat(64), revision: 2 });
      await vi.advanceTimersByTimeAsync(0);
      expect(m.read).not.toHaveBeenCalled();
      expect(m.save).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("latches a timed-out guard before a save and never accepts a late valid key", async () => {
    vi.useFakeTimers();
    let settle!: (value: { fingerprint: string; revision: number }) => void;
    const auth = { fingerprint: "a".repeat(64), revision: 2 };
    m.verifyKey
      .mockResolvedValueOnce(auth)
      .mockResolvedValueOnce(auth)
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            settle = resolve;
          })
      );
    try {
      const response = request(router(), {
        method: "POST",
        body: { results: [write()] },
      });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await response).toMatchObject({
        statusCode: 401,
        body: { error: "AUTH_DENIED" },
      });
      settle(auth);
      await vi.advanceTimersByTimeAsync(0);
      const count = m.verifyKey.mock.calls.length;
      await expect(m.guards[0]()).rejects.toMatchObject({
        code: "AUTH_DENIED",
      });
      expect(m.verifyKey).toHaveBeenCalledTimes(count);
      expect(m.save).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
