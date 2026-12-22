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
  CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
  getCurrentAgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";
import * as pdf from "./signed-agreement-pdf";
import {
  AGREEMENT_EVIDENCE_NAMESPACE,
  getPreparedEvidenceBySource,
  getPreparedTermsEvidence,
  loadContractSigningDocument,
  prepareContractEvidence,
  prepareTermsEvidence,
  prepareTermsVersion,
  saveFrozenTermsVersion,
  savePreparedEvidence,
} from "./signed-agreements";

const secret = "synthetic-fee-schedule-evidence-test-key";
const hash = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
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
const mac = (body: any) =>
  createHmac("sha256", secret)
    .update("jlt-agreement-evidence-v1\n" + JSON.stringify(canonical(body)))
    .digest("hex");
const identity = businessIdentitySchema.parse({
  businessType: "company",
  legalName: "Synthetic Travel Limited",
  businessAddress: "42 Test Road\nExample City",
  companyNumber: "TEST-123",
  signerRole: "Director",
  authorityConfirmed: true,
});
const expectedPrices = [
  {
    membershipType: "solo",
    joiningFeePence: 69_700,
    businessClassMonthlyPence: 8_700,
    firstClassMonthlyPence: 12_700,
  },
  {
    membershipType: "duo",
    joiningFeePence: 99_700,
    businessClassMonthlyPence: 12_700,
    firstClassMonthlyPence: 16_700,
  },
  {
    membershipType: "trio",
    joiningFeePence: 134_700,
    businessClassMonthlyPence: 16_700,
    firstClassMonthlyPence: 20_700,
  },
];
const refreshMessage =
  "The membership fee schedule changed. Refresh and review the agreement before signing.";
const dialect = new MySqlDialect();

/** Only the external DB boundary is replaced; real helper schemas, MACs and PDFs run. */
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
          match => match[1]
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
  name: "Frozen membership v7",
  pdfKey: "registered/template.pdf",
  isActive: true,
};
const contractInput = () => ({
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
  userAgent: "Offline fee fixture",
});
const termsInput = () => ({
  termsVersionId: 5,
  documentSha256: hash(original),
  userId: 22,
  signerName: "Test Person",
  signerEmail: "test@example.test",
  signatureImage,
  consentConfirmed: true,
  signedAt: new Date("2026-12-22T12:00:00.000Z"),
  ipAddress: null,
  userAgent: null,
});
async function freezeTerms() {
  const version = await prepareTermsVersion(original.toString("base64"));
  await saveFrozenTermsVersion(db, {
    termsVersionId: 5,
    versionLabel: "Frozen terms v5",
    publishedById: 99,
    ...version,
  });
}
function stateRow() {
  return db
    .rows(managementHqDatasets)
    .find(row => row.datasetId.startsWith(AGREEMENT_EVIDENCE_NAMESPACE));
}
async function textOf(bytes: Buffer) {
  const parser = new PDFParse({ data: bytes });
  try {
    return await parser.getText();
  } finally {
    await parser.destroy();
  }
}
function expectFrozenMetadata(metadata: any) {
  expect(Object.isFrozen(metadata)).toBe(true);
  expect(metadata.feeSchedule).toEqual({
    version: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    currency: "GBP",
    vatIncluded: true,
    prices: expectedPrices,
  });
  expect(Object.isFrozen(metadata.feeSchedule)).toBe(true);
  expect(Object.isFrozen(metadata.feeSchedule.prices)).toBe(true);
  metadata.feeSchedule.prices.forEach((row: any) =>
    expect(Object.isFrozen(row)).toBe(true)
  );
  if (metadata.businessIdentity)
    expect(Object.isFrozen(metadata.businessIdentity)).toBe(true);
}
function manifest(prepared: any, includeSchedule: boolean) {
  const metadata = prepared.metadata;
  return {
    schema: "agreement-evidence-v1",
    reference: metadata.reference,
    versionLabel: metadata.versionLabel,
    signerName: metadata.signerName,
    signerEmail: metadata.signerEmail,
    signerAddress: metadata.signerAddress ?? null,
    ...(metadata.businessIdentity
      ? { businessIdentity: metadata.businessIdentity }
      : {}),
    ...(includeSchedule ? { feeSchedule: metadata.feeSchedule } : {}),
    signedAt: metadata.signedAt,
    ipAddress: metadata.ipAddress,
    userAgent: metadata.userAgent,
    consentConfirmed: metadata.consentConfirmed,
    originalSha256: metadata.originalSha256,
    signatureSha256: metadata.signatureSha256,
    signedSha256: prepared.signedSha256,
    certificateSha256: prepared.certificateSha256,
  };
}

beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc.addPage([420, 595]).drawText("Exact original clause; no fee overlay.", {
    x: 30,
    y: 550,
    size: 12,
  });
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
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("server-owned immutable agreement fee evidence with real PDFs", () => {
  it("returns current frozen fees with the existing contract PDF using just one storage read", async () => {
    const result = await loadContractSigningDocument(template);
    expect(result).toEqual({
      templateId: template.id,
      versionLabel: template.name,
      documentSha256: hash(original),
      pdfBase64: original.toString("base64"),
      feeSchedule: getCurrentAgreementFeeSchedule(),
    });
    expect(Object.isFrozen(result.feeSchedule.prices[0])).toBe(true);
    expect(external.get).toHaveBeenCalledTimes(1);
    expect(external.get).toHaveBeenCalledWith(
      template.pdfKey,
      10 * 1024 * 1024
    );
    expect(external.db).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
    expect(db.inserts).toBe(0);
  });

  it.each(["join", "invite", "crm"] as const)(
    "captures approved fees for %s before asynchronous reads and ignores caller price tables",
    async source => {
      const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
      const supplied = {
        ...contractInput(),
        source,
        feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
        businessIdentity: { ...identity },
        feeSchedule: structuredClone(getCurrentAgreementFeeSchedule()),
      };
      supplied.feeSchedule.prices[0].joiningFeePence = 1;
      external.db.mockImplementation(async () => {
        supplied.feeScheduleVersion = "changed-during-first-async-read";
        supplied.businessIdentity.legalName = "Changed during first read";
        supplied.feeSchedule.prices[1].businessClassMonthlyPence = 1;
        return db;
      });
      const prepared = await prepareContractEvidence(supplied);
      expectFrozenMetadata(prepared.metadata);
      expect(prepared.metadata.businessIdentity).toEqual(identity);
      expect(prepared.metadata.feeSchedule).not.toBe(supplied.feeSchedule);
      expect(build).toHaveBeenCalledTimes(1);
      expectFrozenMetadata(build.mock.calls[0][2]);
      expect(() => {
        prepared.metadata.feeSchedule!.prices[0].joiningFeePence = 1;
      }).toThrow(TypeError);
      expect(() => {
        prepared.metadata.signerName = "Replacement signer";
      }).toThrow(TypeError);
      expect(prepared.originalPageCount).toBe(1);
      expect(storage.get(prepared.originalKey)).toEqual(original);
      expect(prepared.signedSha256).toBe(
        hash(storage.get(prepared.signedKey)!)
      );
      expect(prepared.certificateSha256).toBe(
        hash(storage.get(prepared.certificateKey)!)
      );
      expect(prepared.evidenceSha256).toBe(
        hash(JSON.stringify(manifest(prepared, true)))
      );
      expect(prepared.evidenceSha256).not.toBe(
        hash(JSON.stringify(manifest(prepared, false)))
      );
      const signed = await textOf(storage.get(prepared.signedKey)!);
      expect(signed.pages).toHaveLength(3);
      expect(signed.pages[0].text).toContain(
        "Exact original clause; no fee overlay."
      );
      expect(signed.pages[0].text).not.toContain("Fee Schedule");
      expect(signed.pages[1].text).toContain("Fee Schedule");
      expect(signed.pages[2].text).toContain("Agreement signature");
      for (const text of [
        signed.text,
        (await textOf(storage.get(prepared.certificateKey)!)).text,
      ]) {
        for (const amount of [
          "£697.00",
          "£87.00",
          "£127.00",
          "£997.00",
          "£167.00",
          "£1,347.00",
          "£207.00",
        ])
          expect(text).toContain(amount);
        expect(text).toContain("All fees shown include VAT.");
        expect(text).toContain(CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION);
      }
      expect(external.put).toHaveBeenCalledTimes(3);
      expect(db.inserts).toBe(0);
      await savePreparedEvidence(db, prepared);
      const saved = await getPreparedEvidenceBySource(source, 11);
      expectFrozenMetadata(saved!.metadata);
      expect(stateRow().state.integrityMac).toBe(prepared.integrityMac);
    }
  );

  it("captures terms fees before the first async read and retrieves exact signing-row evidence without artifacts or writes", async () => {
    await freezeTerms();
    const supplied = {
      ...termsInput(),
      feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
      businessIdentity: { ...identity },
    };
    const pending = prepareTermsEvidence(supplied);
    supplied.feeScheduleVersion = "caller-mutated-version";
    supplied.businessIdentity.businessAddress = "Caller-mutated address";
    const prepared = await pending;
    expectFrozenMetadata(prepared.metadata);
    expect(prepared.metadata.businessIdentity).toEqual(identity);
    await savePreparedEvidence(db, prepared, 41);
    external.get.mockClear();
    external.put.mockClear();
    const inserts = db.inserts;
    const saved = await getPreparedTermsEvidence(41);
    expectFrozenMetadata(saved!.metadata);
    expect(saved!.evidenceSha256).toBe(prepared.evidenceSha256);
    expect(await getPreparedTermsEvidence(42, db)).toBeNull();
    expect(external.get).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
    expect(db.inserts).toBe(inserts);
  });

  it.each(["old-fees", "", null, 123])(
    "rejects present noncurrent version %s before any DB, PDF or storage work",
    async feeScheduleVersion => {
      const inspect = vi.spyOn(pdf, "inspectAgreementPdf");
      for (const [prepare, input] of [
        [prepareContractEvidence, contractInput()],
        [prepareTermsEvidence, termsInput()],
      ] as const) {
        await expect(
          prepare({ ...input, feeScheduleVersion } as any)
        ).rejects.toMatchObject({
          code: "CONFLICT",
          message: refreshMessage,
        });
      }
      expect(external.db).not.toHaveBeenCalled();
      expect(external.get).not.toHaveBeenCalled();
      expect(external.put).not.toHaveBeenCalled();
      expect(inspect).not.toHaveBeenCalled();
      expect(db.inserts).toBe(0);
    }
  );

  it("preserves exact historical absence, old manifest and canonical MAC without adding current fees", async () => {
    const prepared = await prepareContractEvidence({
      ...contractInput(),
      feeSchedule: getCurrentAgreementFeeSchedule(),
    } as any);
    expect(prepared.metadata).not.toHaveProperty("feeSchedule");
    expect(Object.isFrozen(prepared.metadata)).toBe(true);
    expect(prepared.evidenceSha256).toBe(
      hash(JSON.stringify(manifest(prepared, false)))
    );
    const signed = await textOf(storage.get(prepared.signedKey)!);
    expect(signed.pages).toHaveLength(2);
    expect(signed.text).not.toContain("Fee Schedule");
    await savePreparedEvidence(db, prepared);
    const row = stateRow();
    const before = JSON.stringify(row.state);
    const { integrityMac, ...body } = row.state;
    expect(integrityMac).toBe(mac(body));
    external.get.mockClear();
    external.put.mockClear();
    expect(
      (await getPreparedEvidenceBySource("join", 11))!.metadata
    ).not.toHaveProperty("feeSchedule");
    expect(JSON.stringify(row.state)).toBe(before);
    expect(external.get).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
    expect(db.inserts).toBe(1);
  });

  it("preserves historical terms absence and its exact manifest/MAC without replay writes", async () => {
    await freezeTerms();
    const prepared = await prepareTermsEvidence(termsInput());
    expect(prepared.metadata).not.toHaveProperty("feeSchedule");
    expect(prepared.evidenceSha256).toBe(
      hash(JSON.stringify(manifest(prepared, false)))
    );
    await savePreparedEvidence(db, prepared, 41);
    const row = stateRow();
    const before = structuredClone(row.state);
    const { integrityMac, ...body } = before;
    expect(integrityMac).toBe(mac(body));
    row.state = JSON.stringify(
      Object.fromEntries(Object.entries(before).reverse())
    );
    external.get.mockClear();
    external.put.mockClear();
    const inserts = db.inserts;
    const saved = await getPreparedTermsEvidence(41);
    expect(saved).toEqual(before);
    expect(saved!.metadata).not.toHaveProperty("feeSchedule");
    expect(external.get).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
    expect(db.inserts).toBe(inserts);
  });

  it("rejects valid-schema fee tampering before insertion and after persistence", async () => {
    const prepared = await prepareContractEvidence({
      ...contractInput(),
      feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    });
    const altered = structuredClone(prepared.metadata.feeSchedule!);
    altered.prices[0].joiningFeePence++;
    await expect(
      savePreparedEvidence(db, {
        ...prepared,
        metadata: { ...prepared.metadata, feeSchedule: altered },
      })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(db.inserts).toBe(0);
    await savePreparedEvidence(db, prepared);
    stateRow().state.metadata.feeSchedule.prices[2].firstClassMonthlyPence++;
    external.get.mockClear();
    await expect(getPreparedEvidenceBySource("join", 11)).rejects.toMatchObject(
      { code: "INTERNAL_SERVER_ERROR" }
    );
    expect(external.get).not.toHaveBeenCalled();
    expect(db.inserts).toBe(1);
  });

  it("rejects removal or injection of a fee snapshot even when all other metadata remains unchanged", async () => {
    const prepared = await prepareContractEvidence({
      ...contractInput(),
      feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    });
    const { feeSchedule: _fees, ...withoutFees } = prepared.metadata;
    await expect(
      savePreparedEvidence(db, { ...prepared, metadata: withoutFees })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    const historical = await prepareContractEvidence(contractInput());
    await expect(
      savePreparedEvidence(db, {
        ...historical,
        metadata: {
          ...historical.metadata,
          feeSchedule: getCurrentAgreementFeeSchedule(),
        },
      })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(db.inserts).toBe(0);
  });

  it("uses a strict nested schema with no defaults and rejects authentic malformed persisted fee tables", async () => {
    const prepared = await prepareContractEvidence({
      ...contractInput(),
      feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    });
    await savePreparedEvidence(db, prepared);
    const row = stateRow();
    const authentic = structuredClone(row.state);
    for (const corrupt of [
      (schedule: any) => {
        schedule.prices[0].joiningFeePence = -1;
      },
      (schedule: any) => {
        schedule.prices[0].joiningFeePence = 1.5;
      },
      (schedule: any) => {
        delete schedule.vatIncluded;
      },
      (schedule: any) => {
        schedule.prices[0].discount = 1;
      },
      (schedule: any) => {
        schedule.prices.reverse();
      },
      (schedule: any) => {
        schedule.currency = "USD";
      },
    ]) {
      row.state = structuredClone(authentic);
      corrupt(row.state.metadata.feeSchedule);
      const { integrityMac: _old, ...body } = row.state;
      row.state.integrityMac = mac(body);
      await expect(
        getPreparedEvidenceBySource("join", 11)
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    }
    expect(db.inserts).toBe(1);
  });
});
