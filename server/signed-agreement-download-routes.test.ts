import { createHash } from "node:crypto";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const external = vi.hoisted(() => ({
  getDb: vi.fn(),
  authenticate: vi.fn(),
  verify: vi.fn(),
  get: vi.fn(),
  put: vi.fn(),
  decrypt: vi.fn(),
  inspect: vi.fn(),
  signature: vi.fn(),
  build: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: external.getDb }));
vi.mock("./_core/sdk", () => ({
  sdk: {
    authenticateRequest: external.authenticate,
    verifySession: external.verify,
  },
}));
vi.mock("./storage", () => ({
  storageGetRawBounded: external.get,
  storagePutEncrypted: external.put,
  decryptPrivateStoragePayload: external.decrypt,
}));
vi.mock("./signed-agreement-pdf", () => ({
  inspectAgreementPdf: external.inspect,
  validateDrawnSignature: external.signature,
  buildSignedAgreementPdfs: external.build,
}));

import { registerSignedAgreementDownloadRoutes } from "./signed-agreement-download-routes";
import {
  prepareContractEvidence,
  prepareTermsVersion,
  saveFrozenTermsVersion,
  savePreparedEvidence,
} from "./signed-agreements";
import {
  businessStaffMemberships,
  contractTemplates,
  joinSessions,
  managementHqDatasets,
} from "../drizzle/schema";
import { COOKIE_NAME } from "../shared/const";
import { HttpError } from "../shared/_core/errors";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const original = Buffer.from(
  "%PDF-1.7\nexact original \x00\xff\n%%EOF",
  "latin1"
);
const signed = Buffer.from(
  "%PDF-1.7\nsaved signed PDF \x00\xfe\n%%EOF",
  "latin1"
);
const certificate = Buffer.from(
  "%PDF-1.7\nsaved certificate \x00\xfd\n%%EOF",
  "latin1"
);
const actor = {
  id: 22,
  role: "agent",
  isActive: true,
  portalStatus: "active",
  email: "agent@example.test",
};
const dialect = new MySqlDialect();
type Row = Record<string, any>;

/** External DB only; real Drizzle predicates are interpreted for equality fixtures. */
class FakeDb {
  state: Record<string, Row[]> = {};
  seed(table: any, rows: Row[]) {
    this.state[getTableName(table)] = structuredClone(rows);
  }
  rows(table: any) {
    return (this.state[getTableName(table)] ??= []);
  }
  select(projection?: Row) {
    const db = this;
    let table: any, predicate: any;
    const q: any = {
      from(t: any) {
        table = t;
        return q;
      },
      where(p: any) {
        predicate = p;
        return q;
      },
      limit() {
        return q;
      },
      innerJoin() {
        return q;
      },
      for() {
        return q;
      },
      then(resolve: any, reject: any) {
        const sql = predicate
          ? dialect.sqlToQuery(predicate)
          : { sql: "", params: [] };
        const columns = [...sql.sql.matchAll(/`\w+`\.`(\w+)`\s*=\s*\?/g)].map(
          m => m[1]
        );
        const rows = db
          .rows(table)
          .filter(row => columns.every((key, i) => row[key] === sql.params[i]));
        const result = projection
          ? rows.map(row =>
              Object.fromEntries(
                Object.entries(projection).map(([key, col]) => [
                  key,
                  row[col.name],
                ])
              )
            )
          : rows;
        return Promise.resolve(structuredClone(result)).then(resolve, reject);
      },
    };
    return q;
  }
  insert(table: any) {
    return {
      values: async (row: Row) => {
        this.rows(table).push(structuredClone(row));
        return [{ insertId: 41 }];
      },
    };
  }
}
let db: FakeDb;
let objects: Map<string, Buffer>;
let evidence: Awaited<ReturnType<typeof prepareContractEvidence>>;
let frozen: Awaited<ReturnType<typeof prepareTermsVersion>>;
let handlers: Record<string, (req: any, res: any) => Promise<void>>;

/** Register on actual Express, then invoke its actual handler without opening a server/socket. */
async function request(
  route: "signed" | "terms",
  params: Row = {},
  cookie?: string
) {
  const headers: Record<string, string> = {};
  const response: any = {
    statusCode: 200,
    headersSent: false,
    body: undefined,
    set(values: Record<string, string>) {
      for (const [key, value] of Object.entries(values))
        headers[key.toLowerCase()] = value;
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    send(body: unknown) {
      this.body = body;
      this.headersSent = true;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      this.headersSent = true;
      return this;
    },
    end() {
      this.headersSent = true;
      return this;
    },
  };
  await handlers[route](
    {
      params:
        route === "signed"
          ? { id: "join-11", kind: "signed", ...params }
          : { id: "5", ...params },
      headers: cookie ? { cookie: `${COOKIE_NAME}=${cookie}` } : {},
    },
    response
  );
  return { status: response.statusCode, body: response.body, headers };
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv("JWT_SECRET", "synthetic-download-test-secret");
  db = new FakeDb();
  db.seed(contractTemplates, [
    {
      id: 7,
      name: "Terms v7",
      pdfKey: "registered/template.pdf",
      isActive: true,
    },
  ]);
  objects = new Map([["registered/template.pdf", original]]);
  external.getDb.mockResolvedValue(db);
  external.authenticate.mockResolvedValue(actor);
  external.verify.mockResolvedValue({ openId: "genuine-agent" });
  external.put.mockImplementation(async (key: string, bytes: Buffer) => {
    objects.set(key, Buffer.from(bytes));
    return { key };
  });
  external.get.mockImplementation(async (key: string) => {
    const bytes = objects.get(key);
    if (!bytes) throw new Error("synthetic unavailable storage");
    return Buffer.from(bytes);
  });
  external.decrypt.mockImplementation((bytes: Buffer) => Buffer.from(bytes));
  external.inspect.mockImplementation(async (bytes: Buffer) => ({
    sha256: hash(bytes),
    pageCount: 2,
  }));
  external.signature.mockResolvedValue({
    bytes: Buffer.from("validated PNG"),
    sha256: hash(Buffer.from("validated PNG")),
  });
  external.build.mockResolvedValue({
    signedPdf: signed,
    certificatePdf: certificate,
    signedSha256: hash(signed),
    certificateSha256: hash(certificate),
    evidenceSha256: hash(Buffer.from("evidence")),
  });
  evidence = await prepareContractEvidence({
    source: "join",
    sourceId: 11,
    userId: actor.id,
    templateId: 7,
    documentSha256: hash(original),
    signerName: "Élodie Test",
    signerEmail: actor.email,
    signatureImage: "drawn PNG boundary",
    consentConfirmed: true,
    signedAt: new Date("2026-12-22T12:00:00.000Z"),
    ipAddress: null,
    userAgent: null,
  });
  await savePreparedEvidence(db, evidence);
  frozen = await prepareTermsVersion(original.toString("base64"));
  await saveFrozenTermsVersion(db, {
    termsVersionId: 5,
    versionLabel: "Terms v5",
    publishedById: 99,
    ...frozen,
  });
  const app = express();
  registerSignedAgreementDownloadRoutes(app);
  handlers = {};
  for (const layer of (app as any)._router.stack)
    if (layer.route) {
      handlers[
        layer.route.path.startsWith("/api/signed-agreements/")
          ? "signed"
          : "terms"
      ] = layer.route.stack[0].handle;
    }
  external.get.mockClear();
  external.put.mockClear();
  external.build.mockClear();
  external.authenticate.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("real signed agreement HTTP handlers", () => {
  it.each([
    ["signed", signed],
    ["certificate", certificate],
    ["original", original],
  ] as const)(
    "downloads exact saved %s bytes with protected attachment headers and no regeneration",
    async (kind, expected) => {
      const result = await request("signed", { kind });
      expect(result.status).toBe(200);
      expect(result.body).toEqual(expected);
      expect(result.headers).toMatchObject({
        "content-type": "application/pdf",
        "cache-control": "private, no-store, max-age=0",
        "x-content-type-options": "nosniff",
      });
      expect(result.headers["content-disposition"]).toContain(
        "attachment; filename="
      );
      expect(result.headers["content-disposition"]).toContain(
        "filename*=UTF-8''"
      );
      expect(result.headers["content-disposition"]).toContain("%C3%89lodie");
      expect(JSON.stringify(result.headers)).not.toContain(
        "private/signed-agreements/"
      );
      expect(external.authenticate).toHaveBeenCalledTimes(2);
      expect(external.build).not.toHaveBeenCalled();
      expect(external.put).not.toHaveBeenCalled();
    }
  );
  it("downloads the frozen original bytes, never the current template or a reconstructed historical PDF", async () => {
    const result = await request("terms");
    expect(result.status).toBe(200);
    expect(result.body).toEqual(original);
    expect(result.headers["content-disposition"]).toMatch(/^inline; filename=/);
    expect(result.headers["cache-control"]).toBe(
      "private, no-store, max-age=0"
    );
    expect(result.headers["content-type"]).toBe("application/pdf");
    expect(external.get).toHaveBeenCalledWith(
      frozen.originalKey,
      20 * 1024 * 1024 + 1024
    );
    expect(external.authenticate).toHaveBeenCalledTimes(2);
    expect(external.build).not.toHaveBeenCalled();
  });
  it.each(["admin", "super_admin"])(
    "lets a current full human %s download another agent's saved certificate",
    async role => {
      external.authenticate.mockResolvedValue({ ...actor, id: 99, role });
      expect((await request("signed", { kind: "certificate" })).status).toBe(
        200
      );
    }
  );
  it("rejects foreign ownership before reading any private PDF", async () => {
    external.authenticate.mockResolvedValue({ ...actor, id: 23 });
    expect((await request("signed")).status).toBe(403);
    expect(external.get).not.toHaveBeenCalled();
  });
  it.each([
    null,
    { ...actor, id: -1 },
    { ...actor, email: READ_ONLY_PORTAL_EMAIL },
    { ...actor, role: "support" },
    { ...actor, isActive: false },
    { ...actor, portalStatus: "paused" },
  ])(
    "denies unauthorised current reader %j without private reads",
    async user => {
      external.authenticate.mockResolvedValue(user);
      expect((await request("signed")).status).toBe(403);
      expect((await request("terms")).status).toBe(403);
      expect(external.get).not.toHaveBeenCalled();
    }
  );
  it.each([401, 403])(
    "returns a protected denial for the SDK's native %s session error without private reads",
    async status => {
      external.authenticate.mockRejectedValue(
        new HttpError(status, "Synthetic missing or revoked session")
      );
      expect((await request("signed")).status).toBe(403);
      expect((await request("terms")).status).toBe(403);
      expect(external.get).not.toHaveBeenCalled();
    }
  );
  it("keeps genuine authentication infrastructure failure separate from access denial", async () => {
    external.authenticate.mockRejectedValue(
      new Error("Synthetic authentication infrastructure unavailable")
    );
    expect((await request("signed")).status).toBe(503);
    expect((await request("terms")).status).toBe(503);
    expect(external.get).not.toHaveBeenCalled();
  });
  it("rejects support impersonation and a business delegate via real service checks", async () => {
    external.verify.mockResolvedValueOnce({ impersonatedBy: 99 });
    expect((await request("signed", {}, "signed-support-cookie")).status).toBe(
      403
    );
    db.seed(businessStaffMemberships, [
      {
        id: 101,
        staffUserId: actor.id,
        ownerUserId: 23,
        status: "revoked",
        revision: 1,
        permissions: {},
      },
    ]);
    expect((await request("signed")).status).toBe(403);
    expect(external.get).not.toHaveBeenCalled();
  });
  it.each(["signed", "terms"] as const)(
    "denies a stale/revoked identity after asynchronous %s storage read",
    async route => {
      external.authenticate
        .mockResolvedValueOnce(actor)
        .mockResolvedValueOnce({ ...actor, isActive: false });
      const result = await request(route);
      expect(result.status).toBe(403);
      expect(Buffer.isBuffer(result.body)).toBe(false);
      expect(external.get).toHaveBeenCalledTimes(1);
    }
  );
  it.each(["signed", "terms"] as const)(
    "denies changed role after asynchronous %s read even if the new role is normally permitted",
    async route => {
      external.authenticate
        .mockResolvedValueOnce(actor)
        .mockResolvedValueOnce({ ...actor, role: "admin" });
      expect((await request(route)).status).toBe(403);
    }
  );
  it("denies an identity switch after storage read", async () => {
    external.authenticate
      .mockResolvedValueOnce(actor)
      .mockResolvedValueOnce({ ...actor, id: 23 });
    expect((await request("signed")).status).toBe(403);
  });
  it("rechecks derived join ownership after storage read, not merely the same user/role", async () => {
    // Use genuine anonymous evidence, whose later ownership is assigned by join_sessions.
    const anonymous = await prepareContractEvidence({
      source: "join",
      sourceId: 12,
      userId: null,
      templateId: 7,
      documentSha256: hash(original),
      signerName: "Test Person",
      signerEmail: actor.email,
      signatureImage: "validated drawn PNG",
      consentConfirmed: true,
      signedAt: new Date("2026-12-22T12:00:00.000Z"),
      ipAddress: null,
      userAgent: null,
    });
    await savePreparedEvidence(db, anonymous);
    db.seed(joinSessions, [{ id: 12, userId: actor.id }]);
    external.get.mockImplementation(async (key: string) => {
      db.seed(joinSessions, [{ id: 12, userId: 23 }]);
      return Buffer.from(objects.get(key)!);
    });
    const result = await request("signed", { id: "join-12" });
    expect(result.status).toBe(403);
    expect(Buffer.isBuffer(result.body)).toBe(false);
  });
  it("returns 409 when authentic saved evidence changes after storage read, without rereading or regenerating PDFs", async () => {
    const replacement = await prepareContractEvidence({
      source: "join",
      sourceId: 11,
      userId: actor.id,
      templateId: 7,
      documentSha256: hash(original),
      signerName: "Different Test Person",
      signerEmail: actor.email,
      signatureImage: "validated PNG",
      consentConfirmed: true,
      signedAt: new Date("2026-12-22T12:00:00.000Z"),
      ipAddress: null,
      userAgent: null,
    });
    const replacementWriter = new FakeDb();
    await savePreparedEvidence(replacementWriter, replacement);
    external.get.mockImplementation(async (key: string) => {
      db.rows(managementHqDatasets)[0].state = structuredClone(
        replacementWriter.rows(managementHqDatasets)[0].state
      );
      return Buffer.from(objects.get(key)!);
    });
    external.get.mockClear();
    external.build.mockClear();
    external.put.mockClear();
    const result = await request("signed");
    expect(result.status).toBe(409);
    expect(Buffer.isBuffer(result.body)).toBe(false);
    expect(external.get).toHaveBeenCalledTimes(1);
    expect(external.build).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
  });
  it.each([
    "join-0",
    "terms-5",
    "../private/key",
    "https://evil.invalid/key",
    "join-11?key=other",
  ])("denies malformed/arbitrary record %s with no private reads", async id => {
    expect((await request("signed", { id })).status).toBe(404);
    expect(external.get).not.toHaveBeenCalled();
  });
  it("denies unsupported artifact kinds before authentication", async () => {
    expect((await request("signed", { kind: "private-key" })).status).toBe(404);
    expect(external.authenticate).not.toHaveBeenCalled();
    expect(external.get).not.toHaveBeenCalled();
  });
  it.each(["0", "-1", "1e2", "05", "5?key=other", "9007199254740992"])(
    "rejects malformed frozen version ID %s before authentication/reads",
    async id => {
      expect((await request("terms", { id })).status).toBe(404);
      expect(external.authenticate).not.toHaveBeenCalled();
      expect(external.get).not.toHaveBeenCalled();
    }
  );
  it("returns 404 for absent historical evidence, without generating or uploading PDFs", async () => {
    expect((await request("signed", { id: "join-99" })).status).toBe(404);
    expect((await request("terms", { id: "99" })).status).toBe(404);
    expect(external.get).not.toHaveBeenCalled();
    expect(external.build).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
  });
  it.each(["signed", "certificate", "original"] as const)(
    "returns 503, not a PDF or sensitive keys, on %s integrity failure",
    async kind => {
      const key =
        kind === "signed"
          ? evidence.signedKey
          : kind === "certificate"
            ? evidence.certificateKey
            : evidence.originalKey;
      objects.set(key, Buffer.from("tampered object"));
      const result = await request("signed", { kind });
      expect(result.status).toBe(503);
      expect(result.body).toEqual({
        error:
          "The saved agreement could not be downloaded. Please refresh or contact JLT.",
      });
      expect(JSON.stringify(result)).not.toContain(key);
      expect(result.headers["content-type"]).toBeUndefined();
    }
  );
  it("returns 503 for unavailable DB and does not confuse it with absent legacy freeze", async () => {
    external.getDb.mockResolvedValue(null);
    const result = await request("terms");
    expect(result.status).toBe(503);
    expect(external.get).not.toHaveBeenCalled();
    expect(result.headers["cache-control"]).toBe(
      "private, no-store, max-age=0"
    );
  });
  it("returns 503 for missing private certificate objects without regenerating them", async () => {
    objects.delete(evidence.certificateKey);
    expect((await request("signed", { kind: "certificate" })).status).toBe(503);
    expect(external.build).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
  });
  it("sanitises attachment names without leaking private storage keys", async () => {
    // An authentic name can contain punctuation; service HMAC prevents untrusted row edits.
    const named = await prepareContractEvidence({
      source: "join",
      sourceId: 13,
      userId: actor.id,
      templateId: 7,
      documentSha256: hash(original),
      signerName: 'Test\r\nX-Injected: yes;"\\Person',
      signerEmail: actor.email,
      signatureImage: "drawn PNG boundary",
      consentConfirmed: true,
      signedAt: new Date("2026-12-22T12:00:00.000Z"),
      ipAddress: null,
      userAgent: null,
    });
    await savePreparedEvidence(db, named);
    const result = await request("signed", { id: "join-13" });
    expect(result.status).toBe(200);
    expect(result.headers["content-disposition"]).not.toMatch(/[\r\n]/);
    expect(result.headers["content-disposition"]).not.toContain(
      named.signedKey
    );
  });
});
