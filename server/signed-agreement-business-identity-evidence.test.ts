import { createHash, createHmac } from "node:crypto";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { PDFDocument } from "pdf-lib";
import { PDFParse } from "pdf-parse";
import sharp from "sharp";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const external = vi.hoisted(() => ({
  db: vi.fn(),
  get: vi.fn(),
  put: vi.fn(),
  decrypt: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: external.db }));
vi.mock("./storage", () => ({
  storageGetRawBounded: external.get,
  storagePutEncrypted: external.put,
  decryptPrivateStoragePayload: external.decrypt,
}));
vi.mock("./_core/sdk", () => ({
  sdk: { authenticateRequest: vi.fn(), verifySession: vi.fn() },
}));
import {
  contractTemplates,
  managementHqDatasets,
  prospectContracts,
} from "../drizzle/schema";
import { businessIdentitySchema } from "../shared/agreement-business-identity";
import {
  AGREEMENT_EVIDENCE_NAMESPACE,
  AGREEMENT_VERSION_NAMESPACE,
  getPreparedEvidenceBySource,
  getPreparedTermsEvidence,
  prepareContractEvidence,
  prepareTermsEvidence,
  prepareTermsVersion,
  saveFrozenTermsVersion,
  savePreparedEvidence,
} from "./signed-agreements";

const hash = (value: Buffer | string) =>
  createHash("sha256").update(value).digest("hex");
const canonical = (value: any): any =>
  value && typeof value === "object"
    ? Array.isArray(value)
      ? value.map(canonical)
      : Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, canonical(item)])
        )
    : value;
const secret = "synthetic-business-identity-evidence-test-key";
const mac = (body: any) =>
  createHmac("sha256", secret)
    .update("jlt-agreement-evidence-v1\n" + JSON.stringify(canonical(body)))
    .digest("hex");
const identity = businessIdentitySchema.parse({
  businessType: "company",
  legalName: "Example International Limited",
  tradingName: "Example Travel",
  businessAddress: "42 Test Road\nExample City\nCountry",
  companyNumber: "Foreign-register / ABC-123",
  signerRole: "Director",
  authorityConfirmed: true,
});
const dialect = new MySqlDialect();
class MemoryDb {
  state: Record<string, any[]> = {};
  inserts = 0;
  rows(table: any) {
    return (this.state[getTableName(table)] ??= []);
  }
  select() {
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
      then(resolve: any, reject: any) {
        const sql = dialect.sqlToQuery(predicate);
        const columns = [...sql.sql.matchAll(/`\w+`\.`(\w+)`\s*=\s*\?/g)].map(
          m => m[1]
        );
        return Promise.resolve(
          structuredClone(
            db
              .rows(table)
              .filter(row =>
                columns.every((column, i) => row[column] === sql.params[i])
              )
          )
        ).then(resolve, reject);
      },
    };
    return q;
  }
  insert(table: any) {
    return {
      values: async (row: any) => {
        this.inserts++;
        this.rows(table).push(structuredClone(row));
      },
    };
  }
}
let original: Buffer;
let signatureImage: string;
let db: MemoryDb;
let storage: Map<string, Buffer>;
const template = {
  id: 7,
  name: "Frozen membership v1",
  pdfKey: "registered/template.pdf",
  isActive: true,
};
const input = () => ({
  source: "join" as const,
  sourceId: 11,
  userId: 22,
  templateId: 7,
  documentSha256: hash(original),
  signerName: "Test Person",
  signerEmail: "test@example.test",
  signatureImage,
  consentConfirmed: true,
  signedAt: new Date("2026-12-22T12:00:00.000Z"),
  ipAddress: null,
  userAgent: "Offline fixture",
});
async function pdfText(bytes: Buffer) {
  const parser = new PDFParse({ data: bytes });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}
async function frozen() {
  const version = await prepareTermsVersion(original.toString("base64"));
  await saveFrozenTermsVersion(db, {
    termsVersionId: 5,
    versionLabel: "Frozen terms v5",
    publishedById: 99,
    ...version,
  });
  return version;
}
async function terms() {
  const version = await frozen();
  return {
    termsVersionId: 5,
    documentSha256: version.documentSha256,
    userId: 22,
    signerName: "Test Person",
    signerEmail: "test@example.test",
    signatureImage,
    consentConfirmed: true,
    signedAt: new Date("2026-12-22T12:00:00.000Z"),
    ipAddress: null,
    userAgent: null,
  };
}
function stateRow() {
  return db
    .rows(managementHqDatasets)
    .find(row => row.datasetId.startsWith(AGREEMENT_EVIDENCE_NAMESPACE));
}
function reMac(row: any) {
  const { integrityMac: _old, ...body } = row.state;
  row.state.integrityMac = mac(body);
}
beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc
    .addPage([420, 595])
    .drawText("Frozen original evidence clause.", { x: 30, y: 550, size: 12 });
  original = Buffer.from(await doc.save());
  const signature = await sharp(
    Buffer.from(
      '<svg width="220" height="80"><path d="M15 55 Q35 5 70 45 T140 40 Q180 10 205 55" stroke="#111" stroke-width="4" fill="none"/></svg>'
    )
  )
    .png()
    .toBuffer();
  signatureImage = `data:image/png;base64,${signature.toString("base64")}`;
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("JWT_SECRET", secret);
  db = new MemoryDb();
  db.rows(contractTemplates).push(template);
  db.rows(prospectContracts).push({ id: 11, templateId: 7 });
  storage = new Map([[template.pdfKey, original]]);
  external.db.mockResolvedValue(db);
  external.get.mockImplementation(async (key: string) => {
    const value = storage.get(key);
    if (!value) throw new Error("Missing synthetic key");
    return Buffer.from(value);
  });
  external.put.mockImplementation(async (key: string, bytes: Buffer) => {
    storage.set(key, Buffer.from(bytes));
    return { key };
  });
  external.decrypt.mockImplementation((bytes: Buffer) => Buffer.from(bytes));
});
afterEach(() => vi.unstubAllEnvs());

describe("immutable contracting identity evidence with real PDFs", () => {
  it.each(["join", "invite", "crm"] as const)(
    "captures a normalized frozen copy for %s, including new joiners",
    async source => {
      const supplied = { ...identity, legalName: `  ${identity.legalName}  ` };
      const pending = prepareContractEvidence({
        ...input(),
        source,
        businessIdentity: supplied,
      });
      supplied.legalName = "Caller changed after prepare started";
      const prepared = await pending;
      expect(prepared.metadata.businessIdentity).toEqual(identity);
      expect(Object.isFrozen(prepared.metadata.businessIdentity)).toBe(true);
      expect(prepared.metadata.businessIdentity).not.toBe(supplied);
      expect(prepared.signedSha256).toBe(
        hash(storage.get(prepared.signedKey)!)
      );
      expect(prepared.certificateSha256).toBe(
        hash(storage.get(prepared.certificateKey)!)
      );
      for (const key of [prepared.signedKey, prepared.certificateKey])
        expect(await pdfText(storage.get(key)!)).toContain(identity.legalName);
      await savePreparedEvidence(db, prepared);
      expect(
        (await getPreparedEvidenceBySource(source, 11))?.metadata
          .businessIdentity
      ).toEqual(identity);
      expect(stateRow().state.integrityMac).toBe(prepared.integrityMac);
    }
  );

  it("captures the frozen terms snapshot and reads the exact signing-row evidence without writes/downloads", async () => {
    const supplied = { ...identity };
    const termInput = await terms();
    const pending = prepareTermsEvidence({
      ...termInput,
      businessIdentity: supplied,
    });
    supplied.businessAddress = "Caller changed address";
    const prepared = await pending;
    expect(prepared.metadata.businessIdentity).toEqual(identity);
    await savePreparedEvidence(db, prepared, 41);
    external.get.mockClear();
    external.put.mockClear();
    const inserts = db.inserts;
    expect(
      (await getPreparedTermsEvidence(41))?.metadata.businessIdentity
    ).toEqual(identity);
    expect(await getPreparedTermsEvidence(42, db)).toBeNull();
    expect(external.get).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
    expect(db.inserts).toBe(inserts);
    expect(stateRow().datasetId).toBe(
      `${AGREEMENT_EVIDENCE_NAMESPACE}terms-signing-41`
    );
    expect(db.rows(managementHqDatasets)[0].datasetId).toBe(
      `${AGREEMENT_VERSION_NAMESPACE}terms:5`
    );
  });

  it("preserves historical absent metadata and its original canonical MAC on read and save", async () => {
    const prepared = await prepareContractEvidence(input());
    expect(prepared.metadata).not.toHaveProperty("businessIdentity");
    await savePreparedEvidence(db, prepared);
    const row = stateRow();
    const before = JSON.stringify(row.state);
    const { integrityMac, ...body } = row.state;
    expect(integrityMac).toBe(mac(body));
    expect(
      (await getPreparedEvidenceBySource("join", 11))?.metadata
    ).not.toHaveProperty("businessIdentity");
    expect(JSON.stringify(row.state)).toBe(before);
    expect(await pdfText(storage.get(prepared.signedKey)!)).not.toContain(
      "Legal contracting name"
    );
  });

  it("canonicalizes empty optional fields out of the persisted snapshot", async () => {
    const { companyNumber: _number, tradingName: _trading, ...base } = identity;
    const prepared = await prepareContractEvidence({
      ...input(),
      businessIdentity: {
        ...base,
        businessType: "sole_trader",
        companyNumber: " ",
        tradingName: "",
      },
    });
    expect(prepared.metadata.businessIdentity).not.toHaveProperty(
      "tradingName"
    );
    expect(prepared.metadata.businessIdentity).not.toHaveProperty(
      "companyNumber"
    );
    await savePreparedEvidence(db, prepared);
    expect(
      (await getPreparedEvidenceBySource("join", 11))?.metadata.businessIdentity
    ).toEqual(prepared.metadata.businessIdentity);
  });

  it("rejects invalid identity before any external I/O or storage for contract and terms helpers", async () => {
    for (const businessIdentity of [
      { ...identity, authorityConfirmed: false },
      { ...identity, companyNumber: "" },
      { ...identity, injected: true },
    ]) {
      await expect(
        prepareContractEvidence({ ...input(), businessIdentity } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        prepareTermsEvidence({
          termsVersionId: 5,
          documentSha256: hash(original),
          userId: 22,
          signerName: "Test Person",
          signerEmail: "test@example.test",
          signatureImage,
          consentConfirmed: true,
          signedAt: new Date(),
          ipAddress: null,
          userAgent: null,
          businessIdentity,
        } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(external.db).not.toHaveBeenCalled();
    expect(external.get).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
  });

  it("rejects real glyph and layout overfit before storing any artifact or signing row", async () => {
    await expect(
      prepareContractEvidence({
        ...input(),
        businessIdentity: { ...identity, legalName: "王漢" },
      })
    ).rejects.toThrow(/Unsupported glyph.*businessIdentity.legalName/);
    await expect(
      prepareContractEvidence({
        ...input(),
        businessIdentity: {
          ...identity,
          businessAddress: `${"x\n".repeat(200)}END-OF-ADDRESS`,
        },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/shorter business address/),
    });
    expect(external.put).not.toHaveBeenCalled();
    expect(db.inserts).toBe(0);
  });

  it("detects identity tampering before insertion and in persisted evidence", async () => {
    const prepared = await prepareContractEvidence({
      ...input(),
      businessIdentity: identity,
    });
    await expect(
      savePreparedEvidence(db, {
        ...prepared,
        metadata: {
          ...prepared.metadata,
          businessIdentity: { ...identity, legalName: "Tampered business" },
        },
      })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(db.inserts).toBe(0);
    await savePreparedEvidence(db, prepared);
    stateRow().state.metadata.businessIdentity.legalName =
      "Tampered persisted business";
    await expect(getPreparedEvidenceBySource("join", 11)).rejects.toMatchObject(
      { code: "INTERNAL_SERVER_ERROR" }
    );
  });

  it("verifies nested key ordering canonically while preserving historical terms absence", async () => {
    const prepared = await prepareTermsEvidence(await terms());
    await savePreparedEvidence(db, prepared, 41);
    const row = stateRow();
    const before = structuredClone(row.state);
    row.state = JSON.stringify(
      Object.fromEntries(Object.entries(row.state).reverse())
    );
    expect(await getPreparedTermsEvidence(41)).toEqual(before);
    expect((await getPreparedTermsEvidence(41))?.metadata).not.toHaveProperty(
      "businessIdentity"
    );
  });

  it("rejects a terms record with authentic but substituted source/signing ID and rejects a corrupt MAC", async () => {
    const prepared = await prepareTermsEvidence({
      ...(await terms()),
      businessIdentity: identity,
    });
    await savePreparedEvidence(db, prepared, 41);
    const row = stateRow();
    const authentic = structuredClone(row.state);
    for (const change of [
      { source: "join", signingId: null },
      { signingId: 42 },
    ]) {
      row.state = { ...structuredClone(authentic), ...change };
      reMac(row);
      await expect(getPreparedTermsEvidence(41)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
      });
    }
    row.state = structuredClone(authentic);
    row.state.metadata.businessIdentity.signerRole = "Changed role";
    await expect(getPreparedTermsEvidence(41)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });
});
