import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import type { Pool } from "mysql2/promise";
import { getRawDbPool } from "./db";
import { createCommissionPrecheckStore } from "./commission-precheck-store";
import {
  PRECHECK_MAX_READ,
  PrecheckError,
  precheckBatchSchema,
} from "../shared/commission-precheck";

const errorBody = (code: string) => ({ error: code });
// These operations only read authority. A late completion cannot authorize a
// timed-out request; store guards latch denial and roll back owned transactions.
function authorityRead<T>(load: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new PrecheckError("UNAVAILABLE")),
      5_000
    );
    Promise.resolve()
      .then(load)
      .then(
        value => {
          clearTimeout(timer);
          resolve(value);
        },
        error => {
          clearTimeout(timer);
          reject(error);
        }
      );
  });
}
const statusFor = (error: unknown) =>
  error instanceof PrecheckError
    ? error.code === "AUTH_DENIED"
      ? 401
      : error.code === "INPUT_INVALID"
        ? 400
        : ["SOURCE_CHANGED", "REVISION_CONFLICT", "STAFF_OWNED"].includes(
              error.code
            )
          ? 409
          : error.code === "NOT_DUE"
            ? 404
            : 503
    : 503;
/** No general-purpose external API keys, cookies, body author names or session
 * identities grant this API access. Only its own revocable key is accepted. */
export function createCommissionPrecheckHttpRouter(
  options: { pool?: () => Promise<Pool | null>; now?: () => number } = {}
) {
  const router = express.Router();
  const buckets = new Map<string, { at: number; count: number }>();
  const now = options.now ?? (() => Date.now());
  const pool = options.pool ?? getRawDbPool;
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET" && req.method !== "POST") {
      res.status(405).json(errorBody("METHOD_NOT_ALLOWED"));
      return;
    }
    const key = req.header("X-API-Key");
    if (
      typeof key !== "string" ||
      key.length < 32 ||
      key.length > 128 ||
      /\s/.test(key)
    ) {
      res.status(401).json(errorBody("UNAUTHORIZED"));
      return;
    }
    // Bounded pre-auth attempt bucket; never retain credentials in memory/logs.
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const at = now();
    const old = buckets.get(ip);
    if (buckets.size >= 2048 && !old) {
      for (const [name, item] of Array.from(buckets.entries()))
        if (at - item.at > 60_000) buckets.delete(name);
      if (buckets.size >= 2048) {
        res.status(429).json(errorBody("RATE_LIMITED"));
        return;
      }
    }
    const bucket =
      !old || at - old.at >= 60_000
        ? { at, count: 1 }
        : { at: old.at, count: old.count + 1 };
    buckets.set(ip, bucket);
    if (bucket.count > 60) {
      res.status(429).json(errorBody("RATE_LIMITED"));
      return;
    }
    void (async () => {
      const binding = process.env.DATABASE_URL;
      const database = await authorityRead(pool);
      if (!database || binding !== process.env.DATABASE_URL)
        throw new PrecheckError("UNAVAILABLE");
      const verifier = createCommissionPrecheckStore(database);
      const auth = await authorityRead(() => verifier.verifyKey(key));
      if (!auth) throw new PrecheckError("AUTH_DENIED");
      let denied = false;
      const guard = async () => {
        if (denied) throw new PrecheckError("AUTH_DENIED");
        try {
          if (binding !== process.env.DATABASE_URL) throw new Error("binding");
          const current = await authorityRead(() => verifier.verifyKey(key));
          if (
            !current ||
            current.fingerprint !== auth.fingerprint ||
            current.revision !== auth.revision
          )
            throw new Error("key rotated");
        } catch {
          denied = true;
          throw new PrecheckError("AUTH_DENIED");
        }
      };
      await guard();
      res.locals.precheckStore = createCommissionPrecheckStore(database, {
        guard,
      });
      next();
    })().catch(error =>
      res
        .status(statusFor(error))
        .json(
          errorBody(
            error instanceof PrecheckError && error.code === "AUTH_DENIED"
              ? "UNAUTHORIZED"
              : "UNAVAILABLE"
          )
        )
    );
  });
  // Mounted before the application's general 50MB JSON parser.
  router.use(
    express.json({ limit: "64kb", strict: true, type: "application/json" })
  );
  router.get("/", (req: Request, res: Response) => {
    const value = req.query.booking_ids;
    if (
      typeof value !== "string" ||
      !/^[1-9]\d*(,[1-9]\d*)*$/.test(value) ||
      Object.keys(req.query).some(k => k !== "booking_ids")
    ) {
      res.status(400).json(errorBody("INPUT_INVALID"));
      return;
    }
    const ids = value.split(",").map(Number);
    if (
      ids.length > PRECHECK_MAX_READ ||
      new Set(ids).size !== ids.length ||
      ids.some(id => !Number.isSafeInteger(id))
    ) {
      res.status(400).json(errorBody("INPUT_INVALID"));
      return;
    }
    void res.locals.precheckStore
      .read(ids)
      .then((data: unknown) => res.json(data))
      .catch((error: unknown) =>
        res
          .status(statusFor(error))
          .json(
            errorBody(
              error instanceof PrecheckError ? error.code : "UNAVAILABLE"
            )
          )
      );
  });
  router.post("/", (req: Request, res: Response) => {
    const parsed = precheckBatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(errorBody("INPUT_INVALID"));
      return;
    }
    void res.locals.precheckStore
      .save(parsed.data.results, { kind: "bot", id: 0, name: "JLT Grok Bot" })
      .then((rows: unknown) => res.json({ results: rows }))
      .catch((error: unknown) =>
        res
          .status(statusFor(error))
          .json(
            errorBody(
              error instanceof PrecheckError ? error.code : "UNAVAILABLE"
            )
          )
      );
  });
  router.use((_req, res) => res.status(404).json(errorBody("NOT_FOUND")));
  router.use(
    (
      error: { type?: string; status?: number },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) => {
      res
        .status(
          error?.type === "entity.too.large"
            ? 413
            : error?.status === 400
              ? 400
              : 503
        )
        .json(
          errorBody(
            error?.type === "entity.too.large"
              ? "PAYLOAD_TOO_LARGE"
              : error?.status === 400
                ? "INPUT_INVALID"
                : "UNAVAILABLE"
          )
        );
    }
  );
  return router;
}
export const commissionPrecheckHttpRouter =
  createCommissionPrecheckHttpRouter();
