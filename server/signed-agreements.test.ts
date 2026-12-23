import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { getCurrentAgreementFeeSchedule } from "../shared/agreement-fee-schedule";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const external = vi.hoisted(() => ({
  getDb: vi.fn(),
  put: vi.fn(),
  get: vi.fn(),
  decrypt: vi.fn(),
  authenticate: vi.fn(),
  verify: vi.fn(),
  inspect: vi.fn(),
  signature: vi.fn(),
  build: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: external.getDb }));
vi.mock("./storage", () => ({
  storagePutEncrypted: external.put,
  storageGetRawBounded: external.get,
  decryptPrivateStoragePayload: external.decrypt,
}));
vi.mock("./_core/sdk", () => ({
  sdk: {
    authenticateRequest: external.authenticate,
    verifySession: external.verify,
  },
}));
vi.mock("./signed-agreement-pdf", () => ({
  inspectAgreementPdf: external.inspect,
  validateDrawnSignature: external.signature,
  buildSignedAgreementPdfs: external.build,
}));

import {
  AGREEMENT_EVIDENCE_NAMESPACE,
  AGREEMENT_VERSION_NAMESPACE,
  assertAgreementAdmin,
  assertAgreementReader,
  assertContractTemplateUnchanged,
  assertGenuineAgreementSigner,
  getAgreementEvidenceList,
  getFrozenTermsVersion,
  getPreparedEvidenceBySource,
  loadContractSigningDocument,
  prepareContractEvidence,
  prepareTermsEvidence,
  prepareTermsVersion,
  readAgreementArtifact,
  readFrozenTermsArtifact,
  saveFrozenTermsVersion,
  savePreparedEvidence,
} from "./signed-agreements";
import { COOKIE_NAME } from "../shared/const";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";
import {
  businessStaffMemberships,
  contractTemplates,
  joinSessions,
  managementHqDatasets,
  prospectContracts,
  termsSignings,
} from "../drizzle/schema";

const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const original = Buffer.from(
  "%PDF-1.7\nexact original\n\x00\xff\n%%EOF",
  "latin1"
);
const drawn = Buffer.from("synthetic validated drawn PNG");
const signed = Buffer.from("%PDF-1.7\noriginal plus signed page\n%%EOF");
const certificate = Buffer.from("%PDF-1.7\nsaved factual certificate\n%%EOF");
const actor = {
  id: 22,
  role: "agent",
  isActive: true,
  portalStatus: "active",
  email: "agent@example.test",
};
const template = {
  id: 7,
  name: "Membership v7",
  pdfKey: "registered/template.pdf",
  isActive: true,
};
const input = {
  source: "join" as const,
  sourceId: 11,
  userId: 22,
  templateId: 7,
  documentSha256: digest(original),
  signerName: "  Test Person  ",
  signerEmail: actor.email,
  signatureImage: "data:image/png;base64,c3ludGhldGlj",
  consentConfirmed: true,
  signedAt: new Date("2026-12-22T12:00:00.000Z"),
  ipAddress: "192.0.2.1",
  userAgent: "Synthetic browser",
};
const dialect = new MySqlDialect();
type Row = Record<string, any>;

/** An in-memory external DB boundary with insert-only uniqueness and rollback tracing. */
class FakeDb {
  state: Record<string, Row[]> = {};
  trace: string[] = [];
  failInsert: string | null = null;
  rows(table: any) {
    return (this.state[getTableName(table)] ??= []);
  }
  seed(table: any, rows: Row[]) {
    this.state[getTableName(table)] = structuredClone(rows);
  }
  async execute(statement: any) {
    const query = dialect.sqlToQuery(statement);
    expect(query.sql.replace(/\s+/g, " ").trim()).toBe(
      "SELECT datasetId, mode, ownerUserId, stateVersion, OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes, CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ? THEN state ELSE NULL END AS state FROM management_hq_datasets WHERE datasetId = ? LIMIT 2"
    );
    expect(query.params).toEqual([
      512 * 1024,
      "membership-fee-registry-v1:current",
    ]);
    // No published fee registry exists; evidence rows are a separate namespace.
    return [[], []];
  }
  select(projection?: Row) {
    const db = this;
    let table: any,
      predicate: any,
      count = Infinity;
    const query: any = {
      from(t: any) {
        table = t;
        return query;
      },
      where(p: any) {
        predicate = p;
        return query;
      },
      limit(n: number) {
        count = n;
        return query;
      },
      orderBy() {
        return query;
      },
      innerJoin() {
        return query;
      },
      for() {
        return query;
      },
      then(resolve: any, reject: any) {
        try {
          const sql = predicate
            ? dialect.sqlToQuery(predicate)
            : { sql: "", params: [] };
          db.trace.push(
            `select:${getTableName(table)}:${JSON.stringify(sql.params)}`
          );
          let rows = db.rows(table);
          // These service tests use equality predicates; lists deliberately have only owned fixture rows.
          if (!/\bor\b|\bin\b|\blike\b/i.test(sql.sql)) {
            const columns = [
              ...sql.sql.matchAll(/`\w+`\.`(\w+)`\s*=\s*\?/g),
            ].map(m => m[1]);
            rows = rows.filter(row =>
              columns.every((column, i) => row[column] === sql.params[i])
            );
          }
          const found = rows.slice(0, count);
          const values = projection
            ? found.map(row =>
                Object.fromEntries(
                  Object.entries(projection).map(([key, col]) => [
                    key,
                    row[col.name],
                  ])
                )
              )
            : found;
          return Promise.resolve(structuredClone(values)).then(resolve, reject);
        } catch (error) {
          return Promise.reject(error).then(resolve, reject);
        }
      },
    };
    return query;
  }
  insert(table: any) {
    return {
      values: async (row: Row) => {
        const name = getTableName(table);
        this.trace.push(`insert:${name}:${row.datasetId ?? "signing"}`);
        if (this.failInsert === name)
          throw new Error("synthetic persistence failure");
        if (
          row.datasetId &&
          this.rows(table).some(old => old.datasetId === row.datasetId)
        )
          throw new Error("duplicate datasetId");
        this.rows(table).push(structuredClone(row));
        return [{ insertId: 41 }];
      },
    };
  }
  async transaction<T>(fn: (tx: FakeDb) => Promise<T>) {
    const tx = new FakeDb();
    tx.state = structuredClone(this.state);
    tx.trace = this.trace;
    tx.failInsert = this.failInsert;
    this.trace.push("begin");
    try {
      const result = await fn(tx);
      this.state = tx.state;
      this.trace.push("commit");
      return result;
    } catch (error) {
      this.trace.push("rollback");
      throw error;
    }
  }
}
let db: FakeDb;
let storage: Map<string, Buffer>;
const req = (cookie?: string) =>
  ({ headers: cookie ? { cookie: `${COOKIE_NAME}=${cookie}` } : {} }) as any;
const saved = async () => {
  const prepared = await prepareContractEvidence(input);
  await savePreparedEvidence(db, prepared);
  return prepared;
};
const frozen = async () => {
  const prepared = await prepareTermsVersion(original.toString("base64"));
  await saveFrozenTermsVersion(db, {
    termsVersionId: 5,
    versionLabel: "Terms v5",
    publishedById: 99,
    ...prepared,
  });
  return prepared;
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("JWT_SECRET", "synthetic-signed-agreement-test-secret");
  db = new FakeDb();
  db.seed(contractTemplates, [template]);
  storage = new Map([[template.pdfKey, original]]);
  external.getDb.mockResolvedValue(db);
  external.authenticate.mockResolvedValue(actor);
  external.verify.mockResolvedValue({ openId: "genuine-agent" });
  external.put.mockImplementation(async (key: string, bytes: Buffer) => {
    if (storage.has(key)) throw new Error("immutable storage key collision");
    storage.set(key, Buffer.from(bytes));
    return { key };
  });
  external.get.mockImplementation(async (key: string) => {
    const bytes = storage.get(key);
    if (!bytes) throw new Error("synthetic missing object");
    return Buffer.from(bytes);
  });
  external.decrypt.mockImplementation((bytes: Buffer) => Buffer.from(bytes));
  external.inspect.mockImplementation(async (bytes: Buffer) => ({
    sha256: digest(bytes),
    pageCount: 2,
  }));
  external.signature.mockResolvedValue({ bytes: drawn, sha256: digest(drawn) });
  external.build.mockResolvedValue({
    signedPdf: signed,
    certificatePdf: certificate,
    signedSha256: digest(signed),
    certificateSha256: digest(certificate),
    evidenceSha256: digest(Buffer.from("factual evidence")),
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("signed agreement service: exact binding and immutable persistence", () => {
  it("returns exact registered template bytes/hash, never the legacy URL", async () => {
    expect(
      await loadContractSigningDocument({
        ...template,
        pdfUrl: "https://untrusted.invalid/arbitrary.pdf",
      })
    ).toEqual({
      templateId: 7,
      versionLabel: template.name,
      documentSha256: digest(original),
      pdfBase64: original.toString("base64"),
      feeSchedule: getCurrentAgreementFeeSchedule(),
    });
    expect(external.get).toHaveBeenCalledWith(
      template.pdfKey,
      10 * 1024 * 1024
    );
    expect(external.decrypt).not.toHaveBeenCalled();
  });
  it.each([
    "../other.pdf",
    "registered/../other.pdf",
    "/private/key",
    "registered/key?url=x",
    "registered\\key",
  ])("rejects malformed registered key %s before storage", async pdfKey => {
    await expect(
      loadContractSigningDocument({ ...template, pdfKey })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(external.get).not.toHaveBeenCalled();
  });
  it("freezes exact uploaded bytes in a fresh private namespace and inserts without overwrite", async () => {
    const first = await frozen();
    expect(first).toMatchObject({
      documentSha256: digest(original),
      pageCount: 2,
    });
    expect(first.originalKey).toMatch(
      /^private\/signed-agreements\/[a-f0-9-]{36}\/original\.enc$/
    );
    expect(storage.get(first.originalKey)).toEqual(original);
    const before = structuredClone(db.rows(managementHqDatasets));
    await expect(
      saveFrozenTermsVersion(db, {
        termsVersionId: 5,
        versionLabel: "Replacement",
        publishedById: 99,
        ...first,
      })
    ).rejects.toThrow("duplicate datasetId");
    expect(db.rows(managementHqDatasets)).toEqual(before);
    expect(before[0].datasetId).toBe(`${AGREEMENT_VERSION_NAMESPACE}terms:5`);
  });
  it.each(["", "not base64", "cGRm=", "data:application/pdf;base64,cGRm"])(
    "rejects noncanonical upload %j without saving",
    async value => {
      await expect(prepareTermsVersion(value)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(external.put).not.toHaveBeenCalled();
    }
  );
  it("binds original, drawn signature, signed PDF and certificate hashes to the exact stored bytes", async () => {
    const prepared = await saved();
    expect(external.build).toHaveBeenCalledWith(
      original,
      drawn,
      expect.objectContaining({
        signerName: "Test Person",
        originalSha256: digest(original),
        signatureSha256: digest(drawn),
        consentConfirmed: true,
        signedAt: input.signedAt.toISOString(),
      })
    );
    expect(prepared).toMatchObject({
      originalSha256: digest(original),
      signedSha256: digest(signed),
      certificateSha256: digest(certificate),
      templateDocumentKey: template.pdfKey,
    });
    expect(external.put.mock.calls.map(([key, bytes]) => [key, bytes])).toEqual(
      [
        [prepared.originalKey, original],
        [prepared.signedKey, signed],
        [prepared.certificateKey, certificate],
      ]
    );
    expect(db.rows(managementHqDatasets)[0]).toMatchObject({
      datasetId: `${AGREEMENT_EVIDENCE_NAMESPACE}join-11`,
      ownerUserId: actor.id,
      mode: "live",
      stateVersion: 1,
    });
  });
  it.each([
    { templateId: 8 },
    { documentSha256: "a".repeat(64) },
    { documentSha256: "invalid" },
  ])("rejects stale binding %j before creating artifacts", async change => {
    await expect(
      prepareContractEvidence({ ...input, ...change })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(external.put).not.toHaveBeenCalled();
    expect(external.build).not.toHaveBeenCalled();
  });
  it("revalidates registered key and active template inside the committing writer", async () => {
    const prepared = await prepareContractEvidence(input);
    db.seed(contractTemplates, [
      { ...template, pdfKey: "registered/replaced.pdf" },
    ]);
    await expect(
      assertContractTemplateUnchanged(db, prepared)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    db.seed(contractTemplates, [{ ...template, isActive: false }]);
    await expect(
      assertContractTemplateUnchanged(db, prepared)
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("requires explicit consent and a validated drawn signature before saving", async () => {
    await expect(
      prepareContractEvidence({ ...input, consentConfirmed: false })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    external.signature.mockRejectedValueOnce(new Error("invalid or blank PNG"));
    await expect(prepareContractEvidence(input)).rejects.toThrow(
      "invalid or blank PNG"
    );
    expect(external.put).not.toHaveBeenCalled();
  });
  it("does not return prepared evidence when certificate storage fails", async () => {
    external.put.mockImplementation(async (key: string, bytes: Buffer) => {
      if (key.endsWith("certificate.enc"))
        throw new Error("synthetic encrypted storage failure");
      storage.set(key, Buffer.from(bytes));
    });
    await expect(prepareContractEvidence(input)).rejects.toThrow(
      "synthetic encrypted storage failure"
    );
    expect(db.rows(managementHqDatasets)).toEqual([]);
  });
  it("never overwrites evidence on replay, and atomically rolls back the associated signing on evidence insertion failure", async () => {
    const prepared = await saved();
    const before = structuredClone(db.state);
    await expect(savePreparedEvidence(db, prepared)).rejects.toThrow(
      "duplicate datasetId"
    );
    expect(db.state).toEqual(before);
    db.failInsert = getTableName(managementHqDatasets);
    await expect(
      db.transaction(async tx => {
        await tx
          .insert(termsSignings)
          .values({ id: 41, termsVersionId: 5, userId: 22 });
        await savePreparedEvidence(tx, prepared);
      })
    ).rejects.toThrow("synthetic persistence failure");
    expect(db.rows(termsSignings)).toEqual([]);
    expect(db.state).toEqual({ ...before, [getTableName(termsSignings)]: [] });
    expect(db.trace.slice(-4)).toEqual([
      "begin",
      `insert:${getTableName(termsSignings)}:signing`,
      `insert:${getTableName(managementHqDatasets)}:${AGREEMENT_EVIDENCE_NAMESPACE}join-11`,
      "rollback",
    ]);
  });
  it("rejects mutation of a prepared certificate digest before any insertion", async () => {
    const prepared = await prepareContractEvidence(input);
    await expect(
      savePreparedEvidence(db, {
        ...prepared,
        certificateSha256: "b".repeat(64),
      })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(db.rows(managementHqDatasets)).toEqual([]);
  });
});

describe("signed agreement service: stored evidence integrity and legacy absence", () => {
  it("distinguishes old missing freeze (null) from unavailable DB or corrupt saved state", async () => {
    expect(await getFrozenTermsVersion(5)).toBeNull();
    external.getDb.mockResolvedValueOnce(null);
    await expect(getFrozenTermsVersion(5)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    db.seed(managementHqDatasets, [
      {
        datasetId: `${AGREEMENT_VERSION_NAMESPACE}terms:5`,
        mode: "live",
        stateVersion: 1,
        state: "{broken",
      },
    ]);
    await expect(getFrozenTermsVersion(5)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });
  it("requires the integrity secret and correct publisher ownership for an existing freeze", async () => {
    await frozen();
    const row = db.rows(managementHqDatasets)[0];
    row.ownerUserId = 100;
    await expect(getFrozenTermsVersion(5)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    row.ownerUserId = 99;
    vi.stubEnv("JWT_SECRET", "");
    await expect(getFrozenTermsVersion(5)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });
  it("does not fabricate historical signed PDFs or original frozen PDFs", async () => {
    await expect(
      readAgreementArtifact("join-11", "signed", actor)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(readFrozenTermsArtifact(5)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(external.build).not.toHaveBeenCalled();
    expect(external.get).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
    expect(await getPreparedEvidenceBySource("join", 11)).toBeNull();
    expect(await getAgreementEvidenceList(22)).toEqual([]);
  });
  it("reads original, signed and certificate independently with SHA verification, without regeneration", async () => {
    const prepared = await saved();
    external.build.mockClear();
    external.put.mockClear();
    for (const [kind, bytes] of [
      ["original", original],
      ["signed", signed],
      ["certificate", certificate],
    ] as const) {
      expect(
        (await readAgreementArtifact("join-11", kind, actor)).bytes
      ).toEqual(bytes);
    }
    expect(external.get).toHaveBeenLastCalledWith(
      prepared.certificateKey,
      20 * 1024 * 1024 + 1024
    );
    expect(external.build).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
  });
  it.each(["signed", "certificate", "original"] as const)(
    "fails closed when saved %s object bytes are tampered",
    async kind => {
      const prepared = await saved();
      storage.set(
        kind === "signed"
          ? prepared.signedKey
          : kind === "certificate"
            ? prepared.certificateKey
            : prepared.originalKey,
        Buffer.from("tampered PDF")
      );
      await expect(
        readAgreementArtifact("join-11", kind, actor)
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    }
  );
  it("canonical HMAC verification survives nested state key order changes but rejects content changes", async () => {
    await saved();
    const row = db.rows(managementHqDatasets)[0];
    const reorder = (value: any): any =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([key, item]) => [key, reorder(item)])
          )
        : value;
    row.state = JSON.stringify(reorder(row.state));
    expect(
      (await readAgreementArtifact("join-11", "certificate", actor)).bytes
    ).toEqual(certificate);
    row.state = JSON.parse(row.state);
    row.state.metadata.signerName = "Different Person";
    await expect(
      readAgreementArtifact("join-11", "certificate", actor)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
  it("exposes only record URLs and factual public fields, never private storage keys or hashes", async () => {
    await saved();
    const result = await getAgreementEvidenceList(22);
    expect(result).toEqual([
      {
        id: "join-11",
        source: "join",
        sourceId: 11,
        versionLabel: template.name,
        signedName: "Test Person",
        signedAt: input.signedAt.toISOString(),
        signedTermsUrl: "/api/signed-agreements/join-11/signed",
        certificateUrl: "/api/signed-agreements/join-11/certificate",
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("private/");
    expect(JSON.stringify(result)).not.toContain("integrityMac");
  });
  it("keys terms evidence by actual signing row, so a shared frozen version cannot overwrite another signer", async () => {
    const version = await frozen();
    const prepared = await prepareTermsEvidence({
      termsVersionId: 5,
      documentSha256: version.documentSha256,
      userId: actor.id,
      signerName: "Test Person",
      signerEmail: actor.email,
      signatureImage: input.signatureImage,
      consentConfirmed: true,
      signedAt: input.signedAt,
      ipAddress: null,
      userAgent: null,
    });
    await savePreparedEvidence(db, prepared, 41);
    await savePreparedEvidence(db, prepared, 42);
    expect(db.rows(managementHqDatasets).map(row => row.datasetId)).toEqual([
      `${AGREEMENT_VERSION_NAMESPACE}terms:5`,
      `${AGREEMENT_EVIDENCE_NAMESPACE}terms-signing-41`,
      `${AGREEMENT_EVIDENCE_NAMESPACE}terms-signing-42`,
    ]);
    expect(
      (await readAgreementArtifact("terms-signing-41", "signed", actor)).bytes
    ).toEqual(signed);
  });
  it.each([
    "terms-5",
    "join-0",
    "join--1",
    "join-1e2",
    "../private/key",
    "https://evil.invalid/a",
    "join-11?key=private/a",
  ])(
    "rejects arbitrary or malformed record reference %s before DB/storage",
    async id => {
      await expect(
        readAgreementArtifact(id, "signed", actor)
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(external.getDb).not.toHaveBeenCalled();
      expect(external.get).not.toHaveBeenCalled();
    }
  );
  it("rejects dataset owner or record-reference substitution even when state itself is authentic", async () => {
    await saved();
    const row = db.rows(managementHqDatasets)[0];
    row.ownerUserId = 100;
    await expect(
      readAgreementArtifact("join-11", "signed", actor)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    row.ownerUserId = actor.id;
    row.datasetId = `${AGREEMENT_EVIDENCE_NAMESPACE}join-12`;
    await expect(
      readAgreementArtifact("join-12", "signed", actor)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});

describe("signed agreement service: genuine reader and signer boundaries", () => {
  it.each(["admin", "super_admin"])(
    "allows a freshly authenticated full human %s to read another agent's evidence",
    async role => {
      await saved();
      external.authenticate.mockResolvedValue({ ...actor, id: 99, role });
      const reader = await assertAgreementReader(req());
      expect(
        (await readAgreementArtifact("join-11", "signed", reader)).bytes
      ).toEqual(signed);
      expect(
        (await assertAgreementAdmin({ req: req(), user: { id: 99 } })).role
      ).toBe(role);
    }
  );
  it("allows the genuine owning agent but rejects a foreign agent before storage read", async () => {
    await saved();
    external.get.mockClear();
    await expect(
      readAgreementArtifact("join-11", "signed", { id: 23, role: "agent" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(external.get).not.toHaveBeenCalled();
    expect(
      (
        await readAgreementArtifact(
          "join-11",
          "signed",
          await assertAgreementReader(req(), actor)
        )
      ).bytes
    ).toEqual(signed);
  });
  it("does not let reassigned join ownership override a known signer retained in authentic evidence", async () => {
    await saved();
    db.seed(joinSessions, [{ id: 11, userId: 23 }]);
    external.get.mockClear();
    await expect(
      readAgreementArtifact("join-11", "signed", { id: 23, role: "agent" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(external.get).not.toHaveBeenCalled();
    await expect(getAgreementEvidenceList(23)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });
  it("derives formerly anonymous join ownership from join_sessions rather than a client claim", async () => {
    const prepared = await prepareContractEvidence({ ...input, userId: null });
    await savePreparedEvidence(db, prepared);
    db.seed(joinSessions, [{ id: 11, userId: actor.id }]);
    expect(
      (await readAgreementArtifact("join-11", "signed", actor)).bytes
    ).toEqual(signed);
    db.seed(joinSessions, [{ id: 11, userId: 23 }]);
    await expect(
      readAgreementArtifact("join-11", "signed", actor)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each([
    null,
    { ...actor, id: -1 },
    { ...actor, email: READ_ONLY_PORTAL_EMAIL },
    { ...actor, role: "support" },
    { ...actor, role: "instructor", isStaff: true },
    { ...actor, isActive: false },
    { ...actor, portalStatus: "suspended" },
  ])(
    "rejects anonymous, synthetic, bot or non-current privileged reader %j",
    async user => {
      external.authenticate.mockResolvedValue(user);
      await expect(assertAgreementReader(req())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(external.get).not.toHaveBeenCalled();
    }
  );
  it.each([{ impersonatedBy: 99 }, { supportImpersonation: { actorId: 99 } }])(
    "rejects signed support cookies %j even for an expired/anonymous signing context",
    async claims => {
      external.verify.mockResolvedValue(claims);
      await expect(
        assertGenuineAgreementSigner({ req: req("signed-support-cookie") })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        assertAgreementReader(req("signed-support-cookie"))
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(external.verify).toHaveBeenCalledWith("signed-support-cookie", {
        allowExpiredForLifecycle: true,
      });
      expect(external.authenticate).not.toHaveBeenCalled();
    }
  );
  it("uses the real business-staff registry to reject a managed delegate even with owner-style claims", async () => {
    db.seed(businessStaffMemberships, [
      {
        id: 101,
        staffUserId: actor.id,
        ownerUserId: 23,
        status: "revoked",
        permissions: {},
        revision: 1,
      },
    ]);
    await expect(assertAgreementReader(req())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      assertGenuineAgreementSigner({
        req: req(),
        user: { ...actor, ownerUserId: 23 },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("rejects stale authenticated identity and never promotes an ordinary agent to admin", async () => {
    external.authenticate.mockResolvedValue({ ...actor, id: 23 });
    await expect(assertAgreementReader(req(), actor)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    external.authenticate.mockResolvedValue(actor);
    await expect(
      assertAgreementAdmin({ req: req(), user: actor })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each([
    null,
    { ...actor, id: 23 },
    { ...actor, role: "admin" },
    { ...actor, isActive: false },
    { ...actor, portalStatus: "suspended" },
    { ...actor, portalStatus: "cancelled" },
    { ...actor, email: READ_ONLY_PORTAL_EMAIL },
  ])(
    "rejects captured signer authority when the fresh authenticated account changes to %j",
    async fresh => {
      external.authenticate.mockResolvedValue(fresh);
      await expect(
        assertGenuineAgreementSigner({
          req: req("genuine-cookie"),
          user: actor,
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(external.authenticate).toHaveBeenCalledTimes(1);
      expect(external.put).not.toHaveBeenCalled();
    }
  );
  it("requires a fresh authenticated account for a captured signer but keeps public token signing anonymous", async () => {
    await expect(
      assertGenuineAgreementSigner({ req: req(), user: actor })
    ).resolves.toEqual(actor);
    expect(external.authenticate).toHaveBeenCalledTimes(1);
    external.authenticate.mockClear();
    await expect(
      assertGenuineAgreementSigner({ req: req() })
    ).resolves.toBeNull();
    expect(external.authenticate).not.toHaveBeenCalled();
  });
  it("never lets a reassigned CRM prospect override a known signer retained in authentic evidence", async () => {
    db.seed(prospectContracts, [
      { id: 11, templateId: template.id, linkedUserId: actor.id },
    ]);
    const prepared = await prepareContractEvidence({
      ...input,
      source: "crm",
      userId: actor.id,
    });
    await savePreparedEvidence(db, prepared);
    db.seed(prospectContracts, [
      { id: 11, templateId: template.id, linkedUserId: 23 },
    ]);
    external.get.mockClear();
    await expect(
      readAgreementArtifact("crm-11", "signed", { id: 23, role: "agent" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(external.get).not.toHaveBeenCalled();
    expect(
      (await readAgreementArtifact("crm-11", "signed", actor)).bytes
    ).toEqual(signed);
  });
});
