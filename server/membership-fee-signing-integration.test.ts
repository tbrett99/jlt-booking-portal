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
  rawDb: vi.fn(),
  get: vi.fn(),
  put: vi.fn(),
  decrypt: vi.fn(),
  authenticate: vi.fn(),
  verify: vi.fn(),
  email: vi.fn(),
  forbidden: vi.fn(() => {
    throw new Error("Unexpected live DB/provider/network boundary");
  }),
}));
vi.mock("./db", async importOriginal => {
  const exports = await importOriginal<Record<string, unknown>>();
  return {
    ...Object.fromEntries(
      Object.entries(exports).map(([name, value]) => [
        name,
        typeof value === "function" ? external.forbidden : value,
      ])
    ),
    getDb: external.db,
    getRawDbPool: external.rawDb,
  };
});
vi.mock("./storage", () => ({
  storageGetRawBounded: external.get,
  storagePutEncrypted: external.put,
  decryptPrivateStoragePayload: external.decrypt,
  storagePut: external.forbidden,
}));
// Only external authentication/email boundaries are stubbed for actual procedures.
// Registry, CRM DB helpers, signer checks, schemas, PDF generation and MACs are real.
vi.mock("./_core/sdk", () => ({
  sdk: {
    authenticateRequest: external.authenticate,
    verifySession: external.verify,
  },
}));
vi.mock("./email", () => ({ sendDirectEmail: external.email }));
vi.mock("mysql2/promise", () => ({
  default: {
    createPool: external.forbidden,
    createConnection: external.forbidden,
  },
  createPool: external.forbidden,
  createConnection: external.forbidden,
}));
vi.mock("resend", () => ({
  Resend: class {
    constructor() {
      external.forbidden();
    }
  },
}));

import {
  agentCrmProfiles,
  agentTeams,
  businessStaffMemberships,
  contractTemplates,
  joinSessions,
  managementHqDatasets,
  paymentConfig,
  prospectContracts,
  prospects,
  teamInvites,
  termsSignings,
  termsVersions,
  users,
} from "../drizzle/schema";
import { businessIdentitySchema } from "../shared/agreement-business-identity";
import {
  CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
  getCurrentAgreementFeeSchedule,
  type AgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";
import {
  MEMBERSHIP_FEE_REGISTRY_NAMESPACE,
  readMembershipFeeSchedule,
} from "./membership-fee-registry";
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
  type PreparedEvidence,
} from "./signed-agreements";
import { appRouter } from "./routers";

const secret = "synthetic-managed-membership-signing-secret-not-a-credential";
const sha = (value: Buffer | string) =>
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
const hmac = (namespace: string, body: unknown) =>
  createHmac("sha256", secret)
    .update(namespace + "\n" + JSON.stringify(canonical(body)))
    .digest("hex");
const dialect = new MySqlDialect();
type Row = Record<string, any>;
type Source = "join" | "invite" | "crm" | "terms";
const sources: Source[] = ["join", "invite", "crm", "terms"];

// All nine cells differ from default v2. Monthly increments are deliberately
// valid for both classes, while distinct decimals catch rounding/table mistakes.
const managed: AgreementFeeSchedule = {
  version: "membership-fees-2027-01-01-r1",
  currency: "GBP",
  vatIncluded: true,
  prices: [
    {
      membershipType: "solo",
      joiningFeePence: 71_123,
      businessClassMonthlyPence: 9_123,
      firstClassMonthlyPence: 13_456,
    },
    {
      membershipType: "duo",
      joiningFeePence: 102_234,
      businessClassMonthlyPence: 13_567,
      firstClassMonthlyPence: 17_900,
    },
    {
      membershipType: "trio",
      joiningFeePence: 153_345,
      businessClassMonthlyPence: 18_011,
      firstClassMonthlyPence: 22_344,
    },
  ],
};
const managedAmounts = [
  "£711.23",
  "£91.23",
  "£134.56",
  "£1,022.34",
  "£135.67",
  "£179.00",
  "£1,533.45",
  "£180.11",
  "£223.44",
];
const identity = businessIdentitySchema.parse({
  businessType: "company",
  legalName: "Synthetic Managed Travel Limited",
  businessAddress: "42 Test Road, Example City",
  companyNumber: "TEST-123",
  signerRole: "Director",
  authorityConfirmed: true,
});
const actor = {
  id: 22,
  openId: "synthetic-own-agent",
  name: "Test Person",
  email: "person@example.test",
  role: "agent",
  isActive: true,
  portalStatus: "active",
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
};
const template = {
  id: 7,
  name: "Membership original v7",
  pdfKey: "registered/synthetic.pdf",
  isActive: true,
};
const activeTerms = {
  id: 5,
  versionLabel: "Frozen terms v5",
  description: "Synthetic terms",
  sentAt: new Date("2026-12-20T00:00:00.000Z"),
  deadline: null,
  isActive: true,
};
const refreshMessage =
  "The membership fee schedule changed. Refresh and review the agreement before signing.";

/** Transaction-aware replacement for external SQL, not a mocked signing service. */
class MemoryDb {
  state: Record<string, Row[]> = {};
  writes: string[] = [];
  registryReads = 0;
  beforeTransaction: (() => void) | null = null;
  beforeRegistryRead: (() => Promise<void>) | null = null;
  rows(table: any) {
    return (this.state[getTableName(table)] ??= []);
  }
  seed(table: any, rows: Row[]) {
    this.state[getTableName(table)] = structuredClone(rows);
  }
  matches(row: Row, predicate: any) {
    if (!predicate) return true;
    const query = dialect.sqlToQuery(predicate);
    const sql = query.sql.replace(/`/g, "");
    let parameter = 0;
    const clauses = [
      ...sql.matchAll(
        /(?:LOWER\((?:TRIM\()?\w+\.(\w+)\)?\)|\w+\.(\w+))\s*(=\s*(?:LOWER\()?\?|is not null|is null)/gi
      ),
    ];
    if (!clauses.length)
      throw new Error(`Unsupported synthetic predicate: ${sql}`);
    const matches = clauses.map(match => {
      const key = match[1] ?? match[2];
      if (/^is not null$/i.test(match[3])) return row[key] != null;
      if (/^is null$/i.test(match[3])) return row[key] == null;
      const expected = query.params[parameter++];
      return match[1]
        ? String(row[key]).trim().toLowerCase() ===
            String(expected).trim().toLowerCase()
        : row[key] === expected;
    });
    if (parameter !== query.params.length)
      throw new Error(`Unconsumed synthetic parameters: ${sql}`);
    return matches.every(Boolean);
  }
  select(projection?: Row) {
    const db = this;
    let table: any,
      predicate: any,
      count = Infinity;
    const q: any = {
      from(t: any) {
        table = t;
        return q;
      },
      where(p: any) {
        predicate = p;
        return q;
      },
      limit(n: number) {
        count = n;
        return q;
      },
      orderBy() {
        return q;
      },
      for() {
        return q;
      },
      then(resolve: any, reject: any) {
        try {
          const rows = db
            .rows(table)
            .filter(row => db.matches(row, predicate))
            .slice(0, count);
          const result = projection
            ? rows.map(row =>
                Object.fromEntries(
                  Object.entries(projection).map(([key, column]) => [
                    key,
                    row[column.name],
                  ])
                )
              )
            : rows;
          return Promise.resolve(structuredClone(result)).then(resolve, reject);
        } catch (error) {
          return Promise.reject(error).then(resolve, reject);
        }
      },
    };
    return q;
  }
  async execute(query: any) {
    const sql = dialect.sqlToQuery(query);
    if (
      !/^SELECT datasetId, mode, ownerUserId, stateVersion,/i.test(
        sql.sql.trim()
      ) ||
      !sql.params.includes(MEMBERSHIP_FEE_REGISTRY_NAMESPACE)
    ) {
      throw new Error(`Unexpected synthetic SQL execution: ${sql.sql}`);
    }
    this.registryReads++;
    await this.beforeRegistryRead?.();
    return [
      structuredClone(
        this.rows(managementHqDatasets)
          .filter(row => row.datasetId === MEMBERSHIP_FEE_REGISTRY_NAMESPACE)
          .slice(0, 2)
          .map(row => ({
            ...row,
            stateBytes: Buffer.byteLength(
              typeof row.state === "string"
                ? row.state
                : JSON.stringify(row.state)
            ),
          }))
      ),
    ];
  }
  insert(table: any) {
    return {
      values: async (input: Row) => {
        if (
          input.datasetId &&
          this.rows(table).some(row => row.datasetId === input.datasetId)
        )
          throw new Error("Duplicate immutable dataset");
        const id = Math.max(0, ...this.rows(table).map(row => row.id ?? 0)) + 1;
        this.rows(table).push({ id, ...structuredClone(input) });
        this.writes.push(`insert:${getTableName(table)}`);
        return [{ insertId: id }];
      },
    };
  }
  update(table: any) {
    return {
      set: (patch: Row) => ({
        where: async (predicate: any) => {
          let affectedRows = 0;
          for (const row of this.rows(table))
            if (this.matches(row, predicate)) {
              Object.assign(row, structuredClone(patch));
              affectedRows++;
            }
          this.writes.push(`update:${getTableName(table)}`);
          return [{ affectedRows }];
        },
      }),
    };
  }
  async transaction<T>(work: (tx: MemoryDb) => Promise<T>) {
    this.beforeTransaction?.();
    const tx = new MemoryDb();
    tx.state = structuredClone(this.state);
    const result = await work(tx);
    this.state = tx.state;
    this.writes.push(...tx.writes);
    this.registryReads += tx.registryReads;
    return result;
  }
}
let db: MemoryDb,
  objects: Map<string, Buffer>,
  original: Buffer,
  signatureImage: string;

function seedRegistry() {
  const body = {
    format: "membership-fee-registry-v1",
    revision: 1,
    publications: [
      {
        schedule: structuredClone(managed),
        effectiveFrom: "2027-01-01T00:00:00.000Z",
        publishedAt: "2026-12-22T12:00:00.000Z",
        publishedById: 99,
        reason: "Synthetic approved January fees",
      },
    ],
  };
  db.rows(managementHqDatasets).push({
    datasetId: MEMBERSHIP_FEE_REGISTRY_NAMESPACE,
    mode: "live",
    ownerUserId: 0,
    stateVersion: 1,
    state: JSON.stringify({
      ...body,
      integrityMac: hmac(MEMBERSHIP_FEE_REGISTRY_NAMESPACE, body),
    }),
  });
}
function contractInput(source: "join" | "invite" | "crm" = "join") {
  return {
    source,
    sourceId: source === "join" ? 11 : source === "invite" ? 33 : 66,
    userId: 22,
    templateId: 7,
    documentSha256: sha(original),
    signerName: actor.name,
    signerEmail: actor.email,
    signatureImage,
    consentConfirmed: true,
    signedAt: new Date("2027-01-03T12:00:00.000Z"),
    ipAddress: null,
    userAgent: "Offline managed fee fixture",
  };
}
function termsInput() {
  const {
    source: _source,
    sourceId: _sourceId,
    templateId: _templateId,
    ...input
  } = contractInput();
  return { ...input, termsVersionId: 5 };
}
async function freezeTerms() {
  const frozen = await prepareTermsVersion(original.toString("base64"));
  await saveFrozenTermsVersion(db, {
    termsVersionId: 5,
    versionLabel: activeTerms.versionLabel,
    publishedById: 99,
    ...frozen,
  });
}
const prepare = (
  source: Source,
  input: any,
  schedule?: AgreementFeeSchedule
) =>
  source === "terms"
    ? prepareTermsEvidence(input, schedule)
    : prepareContractEvidence(input, schedule);
const inputFor = (source: Source) =>
  source === "terms" ? termsInput() : contractInput(source);
async function textOf(bytes: Buffer) {
  const parser = new PDFParse({ data: bytes });
  try {
    return await parser.getText();
  } finally {
    await parser.destroy();
  }
}
function expectSchedule(
  metadata: PreparedEvidence["metadata"],
  schedule: AgreementFeeSchedule
) {
  expect(metadata.feeSchedule).toEqual(schedule);
  expect(Object.isFrozen(metadata)).toBe(true);
  expect(Object.isFrozen(metadata.feeSchedule)).toBe(true);
  expect(Object.isFrozen(metadata.feeSchedule!.prices)).toBe(true);
  expect(metadata.feeSchedule!.prices.every(Object.isFrozen)).toBe(true);
}
// Independently reconstruct the public evidence hash, including its optional fee
// snapshot. Random references mean hashes across four agreements need not equal.
function evidenceDigest(
  evidence: PreparedEvidence,
  schedule: AgreementFeeSchedule | undefined
) {
  const m = evidence.metadata;
  return sha(
    JSON.stringify({
      schema: "agreement-evidence-v1",
      reference: m.reference,
      versionLabel: m.versionLabel,
      signerName: m.signerName,
      signerEmail: m.signerEmail,
      signerAddress: m.signerAddress ?? null,
      ...(m.businessIdentity ? { businessIdentity: m.businessIdentity } : {}),
      ...(schedule ? { feeSchedule: schedule } : {}),
      signedAt: m.signedAt,
      ipAddress: m.ipAddress,
      userAgent: m.userAgent,
      consentConfirmed: m.consentConfirmed,
      originalSha256: m.originalSha256,
      signatureSha256: m.signatureSha256,
      signedSha256: evidence.signedSha256,
      certificateSha256: evidence.certificateSha256,
    })
  );
}
async function expectArtifacts(
  evidence: PreparedEvidence,
  schedule: AgreementFeeSchedule
) {
  expectSchedule(evidence.metadata, schedule);
  expect(evidence.originalSha256).toBe(sha(original));
  expect(evidence.originalPageCount).toBe(1);
  expect(objects.get(template.pdfKey)).toEqual(original);
  expect(objects.get(evidence.originalKey)).toEqual(original);
  expect(sha(objects.get(evidence.signedKey)!)).toBe(evidence.signedSha256);
  expect(sha(objects.get(evidence.certificateKey)!)).toBe(
    evidence.certificateSha256
  );
  expect(evidence.evidenceSha256).toBe(evidenceDigest(evidence, schedule));
  expect(evidence.evidenceSha256).not.toBe(evidenceDigest(evidence, undefined));
  const signed = await textOf(objects.get(evidence.signedKey)!);
  // The original is copied as a page, never decorated/replaced by the fees.
  expect(signed.pages).toHaveLength(3);
  expect(signed.pages[0].text).toContain(
    "Original clause remains exactly as supplied."
  );
  expect(signed.pages[0].text).not.toContain("Fee Schedule");
  expect(signed.pages[0].text).not.toContain("711.23");
  expect(signed.pages[1].text).toContain("Fee Schedule");
  expect(signed.pages[2].text).toContain("Agreement signature");
  const certificate = await textOf(objects.get(evidence.certificateKey)!);
  for (const text of [signed.pages[1].text, certificate.text]) {
    expect(text).toContain(schedule.version);
    expect(text).toContain("All fees shown include VAT.");
    if (schedule.version === managed.version) {
      for (const amount of managedAmounts) expect(text).toContain(amount);
      expect(text).not.toContain("£697.00");
      expect(text).not.toContain("£1,497.00");
    }
  }
}
const caller = (user: any = null) =>
  appRouter.createCaller({
    user,
    req: {
      headers: { "user-agent": "Synthetic Fee Browser" },
      ip: "192.0.2.1",
      socket: { remoteAddress: "192.0.2.1" },
      signingTestActor: user,
    } as any,
    res: { setHeader: vi.fn() } as any,
  });
function routeBinding(schedule: AgreementFeeSchedule) {
  return {
    signatureDataUrl: signatureImage,
    signerName: actor.name,
    signerAddress: "12 Test Street",
    templateId: 7,
    documentSha256: sha(original),
    consentConfirmed: true as const,
    businessIdentity: structuredClone(identity),
    feeScheduleVersion: schedule.version,
  };
}
function seedRoutes(createdAt: Date) {
  db.seed(joinSessions, [
    {
      id: 11,
      sessionToken: "synthetic-session",
      email: actor.email,
      userId: null,
      membershipTier: "business_class",
      membershipType: "solo",
      step: "contract",
      contractSignedAt: null,
      signatureDataUrl: null,
      joiningFeeManualReceipt: null,
      joiningFeePaidAt: null,
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
      createdAt,
    },
  ]);
  db.seed(teamInvites, [
    {
      id: 33,
      token: "synthetic-invite",
      invitedEmail: actor.email,
      status: "pending",
      teamId: 44,
      leaderId: 55,
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
      createdAt,
    },
  ]);
  db.seed(prospectContracts, [
    {
      id: 66,
      prospectId: 77,
      templateId: 7,
      signingToken: "synthetic-crm",
      signingTokenExpiresAt: new Date("2099-01-01T00:00:00.000Z"),
      signedAt: null,
      signatureDataUrl: null,
      createdAt,
    },
  ]);
}
const routeReview = (source: Exclude<Source, "terms">) =>
  source === "crm"
    ? caller().crm.contracts.getByToken({ token: "synthetic-crm" })
    : caller().join.getContractTemplate(
        source === "join"
          ? { sessionToken: "synthetic-session" }
          : { inviteToken: "synthetic-invite" }
      );
const routeSign = (
  source: Exclude<Source, "terms">,
  schedule: AgreementFeeSchedule
) =>
  source === "join"
    ? caller().join.signContract({
        sessionToken: "synthetic-session",
        ...routeBinding(schedule),
      })
    : source === "invite"
      ? caller(actor).join.acceptInvite({
          token: "synthetic-invite",
          ...routeBinding(schedule),
        })
      : caller().crm.contracts.sign({
          token: "synthetic-crm",
          origin: "https://portal.example.test",
          ...routeBinding(schedule),
        });

beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc
    .addPage([420, 595])
    .drawText("Original clause remains exactly as supplied.", {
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
  vi.stubGlobal("fetch", external.forbidden);
  external.forbidden.mockImplementation(() => {
    throw new Error("Unexpected live DB/provider/network boundary");
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-03T12:00:00.789Z"));
  db = new MemoryDb();
  db.seed(contractTemplates, [template]);
  db.seed(businessStaffMemberships, []);
  db.seed(users, [actor, { id: 55, name: "Synthetic Team Leader" }]);
  db.seed(termsVersions, [activeTerms]);
  db.seed(agentTeams, [
    { id: 44, membershipTier: "first_class", monthlySub: "175.00" },
  ]);
  db.seed(agentCrmProfiles, [
    {
      id: 88,
      userId: actor.id,
      membershipTier: "business_class",
      monthlySub: "87.00",
    },
  ]);
  db.seed(prospects, [
    {
      id: 77,
      email: actor.email,
      linkedUserId: null,
      firstName: "Test",
      lastName: "Person",
      stage: "Approved",
    },
  ]);
  db.seed(paymentConfig, [
    { id: 1, stripeJoiningFeeUrl: "https://payment.example.test/synthetic" },
  ]);
  seedRoutes(new Date("2027-01-02T00:00:00.000Z"));
  seedRegistry();
  objects = new Map([[template.pdfKey, Buffer.from(original)]]);
  external.db.mockResolvedValue(db);
  external.rawDb.mockResolvedValue({
    execute: vi.fn().mockResolvedValue([[]]),
  });
  external.authenticate.mockImplementation(async (req: any) =>
    structuredClone(req.signingTestActor)
  );
  external.verify.mockResolvedValue({ openId: actor.openId });
  external.email.mockResolvedValue({
    success: true,
    providerMessageId: "synthetic-only",
  });
  external.get.mockImplementation(async (key: string) => {
    const bytes = objects.get(key);
    if (!bytes) throw new Error("Missing synthetic storage object");
    return Buffer.from(bytes);
  });
  external.put.mockImplementation(async (key: string, bytes: Buffer) => {
    objects.set(key, Buffer.from(bytes));
    return { key };
  });
  external.decrypt.mockImplementation((bytes: Buffer) => Buffer.from(bytes));
});
afterEach(() => {
  expect(external.forbidden).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("real managed fee registry to immutable PDF/evidence integration", () => {
  it("selects default before London effective midnight and all updated prices at midnight, without writes", async () => {
    const before = JSON.stringify(db.state);
    expect(
      await readMembershipFeeSchedule(new Date("2026-12-31T23:59:59.999Z"), db)
    ).toEqual(getCurrentAgreementFeeSchedule());
    expect(
      await readMembershipFeeSchedule(new Date("2027-01-01T00:00:00.000Z"), db)
    ).toEqual(managed);
    expect(JSON.stringify(db.state)).toBe(before);
    expect(db.writes).toEqual([]);
    expect(external.put).not.toHaveBeenCalled();
  });

  it("returns unchanged original bytes plus a detached separately server-selected schedule even when today's registry differs", async () => {
    const selected = structuredClone(
      await readMembershipFeeSchedule(new Date("2026-12-31T23:59:59.999Z"), db)
    );
    const expected = structuredClone(selected);
    const reads = db.registryReads;
    const pending = loadContractSigningDocument(template, selected);
    selected.version = "caller-mutated-after-call";
    selected.prices[0].joiningFeePence = 1;
    const review = await pending;
    expect(review).toMatchObject({
      templateId: 7,
      versionLabel: template.name,
      documentSha256: sha(original),
      pdfBase64: original.toString("base64"),
      feeSchedule: expected,
    });
    expect(Object.isFrozen(review.feeSchedule.prices[0])).toBe(true);
    expect(db.registryReads).toBe(reads);
    expect(external.get).toHaveBeenCalledTimes(1);
    expect(external.get).toHaveBeenCalledWith(
      template.pdfKey,
      10 * 1024 * 1024
    );
    expect(external.put).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });

  it.each(sources)(
    "freezes the selected managed %s fees in real appendix/certificate, digest, MAC and saved evidence",
    async source => {
      if (source === "terms") await freezeTerms();
      external.put.mockClear();
      db.writes = [];
      const selected = await readMembershipFeeSchedule(
        new Date("2027-01-02T00:00:00.000Z"),
        db
      );
      const reads = db.registryReads;
      const callerTable = structuredClone(managed);
      callerTable.prices.forEach(price => {
        price.joiningFeePence = 1;
        price.businessClassMonthlyPence = 2;
        price.firstClassMonthlyPence = 3;
      });
      const evidence = await prepare(
        source,
        {
          ...inputFor(source),
          feeScheduleVersion: managed.version,
          businessIdentity: structuredClone(identity),
          feeSchedule: callerTable,
        },
        selected
      );
      expect(db.registryReads).toBe(reads);
      expect(evidence.metadata.businessIdentity).toEqual(identity);
      expect(evidence.metadata.feeSchedule).not.toBe(callerTable);
      await expectArtifacts(evidence, managed);
      expect(external.put).toHaveBeenCalledTimes(3);
      expect(db.writes).toEqual([]);
      await savePreparedEvidence(
        db,
        evidence,
        source === "terms" ? 41 : undefined
      );
      const saved =
        source === "terms"
          ? await getPreparedTermsEvidence(41, db)
          : await getPreparedEvidenceBySource(source, evidence.sourceId, db);
      expectSchedule(saved!.metadata, managed);
      expect(saved!.evidenceSha256).toBe(evidence.evidenceSha256);
      const { integrityMac, ...body } = saved!;
      expect(integrityMac).toBe(hmac("jlt-agreement-evidence-v1", body));
    }
  );

  it.each(sources)(
    "uses the actual managed registry when %s has no separate server argument",
    async source => {
      if (source === "terms") await freezeTerms();
      const before = db.registryReads;
      const evidence = await prepare(source, {
        ...inputFor(source),
        feeScheduleVersion: managed.version,
      });
      expectSchedule(evidence.metadata, managed);
      expect(db.registryReads).toBe(before + 1);
    }
  );

  it.each(sources)(
    "detaches %s caller fields and business details before the asynchronous registry boundary",
    async source => {
      if (source === "terms") await freezeTerms();
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      db.beforeRegistryRead = () => gate;
      const input = {
        ...inputFor(source),
        feeScheduleVersion: managed.version,
        businessIdentity: structuredClone(identity),
        feeSchedule: structuredClone(managed),
      };
      const pending = prepare(source, input);
      input.feeScheduleVersion = CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION;
      input.signerName = "Mutated signer";
      input.signerEmail = "mutated@example.test";
      input.documentSha256 = "0".repeat(64);
      input.businessIdentity.legalName = "Mutated company";
      input.feeSchedule.prices[0].joiningFeePence = 1;
      release();
      const evidence = await pending;
      expectSchedule(evidence.metadata, managed);
      expect(evidence.metadata.businessIdentity).toEqual(identity);
      expect(evidence.metadata.signerName).toBe(actor.name);
      expect(evidence.metadata.signerEmail).toBe(actor.email);
      expect(evidence.originalSha256).toBe(sha(original));
    }
  );

  it.each(sources)(
    "captures the %s signing Date value rather than retaining caller-owned mutable Date",
    async source => {
      if (source === "terms") await freezeTerms();
      const input = {
        ...inputFor(source),
        feeScheduleVersion: managed.version,
      };
      const expected = input.signedAt.toISOString();
      const pending = prepare(source, input, managed);
      input.signedAt.setUTCFullYear(2099);
      const evidence = await pending;
      expect(evidence.metadata.signedAt).toBe(expected);
    }
  );

  it.each(sources)(
    "rejects every nonmatching %s version before PDF/storage/evidence writes",
    async source => {
      if (source === "terms") await freezeTerms();
      external.get.mockClear();
      external.put.mockClear();
      db.writes = [];
      const before = JSON.stringify(db.state);
      for (const feeScheduleVersion of [
        CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
        "membership-fees-2027-01-01-r2",
        "membership-fees-2026-12-22-v1",
        "",
        null,
        123,
      ]) {
        await expect(
          prepare(
            source,
            { ...inputFor(source), feeScheduleVersion, feeSchedule: managed },
            managed
          )
        ).rejects.toMatchObject({ code: "CONFLICT", message: refreshMessage });
      }
      expect(external.get).not.toHaveBeenCalled();
      expect(external.put).not.toHaveBeenCalled();
      expect(db.writes).toEqual([]);
      expect(JSON.stringify(db.state)).toBe(before);
    }
  );

  it.each(sources)(
    "preserves historical fee absence for %s even with today's managed schedule and an injected caller table",
    async source => {
      if (source === "terms") await freezeTerms();
      const reads = db.registryReads;
      const evidence = await prepare(
        source,
        { ...inputFor(source), feeSchedule: managed },
        managed
      );
      expect(evidence.metadata).not.toHaveProperty("feeSchedule");
      expect(evidence.evidenceSha256).toBe(evidenceDigest(evidence, undefined));
      expect(db.registryReads).toBe(reads);
      const signed = await textOf(objects.get(evidence.signedKey)!);
      expect(signed.pages).toHaveLength(2);
      expect(signed.text).not.toContain("Fee Schedule");
      await savePreparedEvidence(
        db,
        evidence,
        source === "terms" ? 41 : undefined
      );
      const before = JSON.stringify(db.state),
        objectsBefore = new Map(objects),
        writes = db.writes.length;
      external.get.mockClear();
      external.put.mockClear();
      const saved =
        source === "terms"
          ? await getPreparedTermsEvidence(41, db)
          : await getPreparedEvidenceBySource(source, evidence.sourceId, db);
      expect(saved!.metadata).not.toHaveProperty("feeSchedule");
      expect(saved!.evidenceSha256).toBe(evidence.evidenceSha256);
      expect(JSON.stringify(db.state)).toBe(before);
      expect(objects).toEqual(objectsBefore);
      expect(db.writes).toHaveLength(writes);
      expect(external.get).not.toHaveBeenCalled();
      expect(external.put).not.toHaveBeenCalled();
    }
  );

  it.each(sources)(
    "uses exact default v2 for %s when the registry row is absent, without seed writes",
    async source => {
      db.seed(managementHqDatasets, []);
      if (source === "terms") await freezeTerms();
      db.writes = [];
      external.put.mockClear();
      const evidence = await prepare(source, {
        ...inputFor(source),
        feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
      });
      expectSchedule(evidence.metadata, getCurrentAgreementFeeSchedule());
      expect(evidence.metadata.feeSchedule!.prices[2].joiningFeePence).toBe(
        149_700
      );
      expect(
        db
          .rows(managementHqDatasets)
          .some(row => row.datasetId === MEMBERSHIP_FEE_REGISTRY_NAMESPACE)
      ).toBe(false);
      expect(db.writes).toEqual([]);
      const signed = await textOf(objects.get(evidence.signedKey)!);
      expect(signed.text).toContain("£1,497.00");
      expect(signed.text).not.toContain("£1,347.00");
    }
  );

  it("fails closed on an authenticated-row fee mutation before artifacts or signing-row writes", async () => {
    const row = db
      .rows(managementHqDatasets)
      .find(row => row.datasetId === MEMBERSHIP_FEE_REGISTRY_NAMESPACE)!;
    const state = JSON.parse(row.state);
    state.publications[0].schedule.prices[0].joiningFeePence++;
    row.state = JSON.stringify(state); // valid schema, invalid MAC
    await expect(
      prepareContractEvidence({
        ...contractInput(),
        feeScheduleVersion: managed.version,
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(external.get).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });
});

describe("actual signing routes bind the original creation date, never today's fees", () => {
  for (const source of ["join", "invite", "crm"] as const) {
    it.each([
      [
        "before publication",
        "2026-12-31T23:59:59.000Z",
        getCurrentAgreementFeeSchedule(),
      ],
      ["at publication", "2027-01-01T00:00:00.000Z", managed],
    ] as const)(
      `${source} review and fresh signature %s retain the identical server-selected version and exact evidence`,
      async (_label, date, expected) => {
        seedRoutes(new Date(date));
        const createdBefore = new Date(date).toISOString();
        const review = await routeReview(source);
        expect(review.feeSchedule).toEqual(expected);
        expect(review.documentSha256).toBe(sha(original));
        expect(review.pdfBase64).toBe(original.toString("base64"));
        expect(external.put).not.toHaveBeenCalled();
        const result = await routeSign(source, expected);
        expect(result).toMatchObject({ success: true });
        const id = source === "join" ? 11 : source === "invite" ? 33 : 66;
        const saved = await getPreparedEvidenceBySource(source, id, db);
        expectSchedule(saved!.metadata, expected);
        expect(saved!.originalSha256).toBe(review.documentSha256);
        expect(saved!.metadata.signedAt).toBe("2027-01-03T12:00:00.000Z");
        const sourceRow =
          source === "join"
            ? db.rows(joinSessions).find(row => row.id === id)
            : source === "invite"
              ? db.rows(teamInvites).find(row => row.id === id)
              : db.rows(prospectContracts).find(row => row.id === id);
        expect(sourceRow!.createdAt.toISOString()).toBe(createdBefore);
        const text = (await textOf(objects.get(saved!.signedKey)!)).text;
        expect(text).toContain(expected.version);
        expect(text).toContain(
          expected.version === managed.version ? "£1,533.45" : "£1,497.00"
        );
        if (expected.version === managed.version)
          for (const amount of managedAmounts) expect(text).toContain(amount);
        expect(
          db
            .rows(managementHqDatasets)
            .filter(row =>
              row.datasetId.startsWith(AGREEMENT_EVIDENCE_NAMESPACE)
            )
        ).toHaveLength(1);
      }
    );

    it(`${source} rejects today's managed version for a pre-publication contract before artifacts or durable writes`, async () => {
      seedRoutes(new Date("2026-12-31T23:59:59.000Z"));
      const before = JSON.stringify(db.state);
      await expect(routeSign(source, managed)).rejects.toMatchObject({
        code: "CONFLICT",
        message: refreshMessage,
      });
      expect(JSON.stringify(db.state)).toBe(before);
      expect(db.writes).toEqual([]);
      expect(external.put).not.toHaveBeenCalled();
      expect(external.email).not.toHaveBeenCalled();
    });

    it(`${source} refuses a creation-date change at commit rather than saving evidence selected for another date`, async () => {
      const table =
        source === "join"
          ? joinSessions
          : source === "invite"
            ? teamInvites
            : prospectContracts;
      db.beforeTransaction = () => {
        db.rows(table)[0].createdAt = new Date("2026-12-31T23:59:59.000Z");
      };
      await expect(routeSign(source, managed)).rejects.toMatchObject({
        code: source === "invite" ? "FORBIDDEN" : "CONFLICT",
      });
      expect(
        db
          .rows(managementHqDatasets)
          .filter(row => row.datasetId.startsWith(AGREEMENT_EVIDENCE_NAMESPACE))
      ).toEqual([]);
      expect(db.writes).toEqual([]);
      expect(external.email).not.toHaveBeenCalled();
    });
  }

  it("actual frozen terms review/signing use current managed fees and replay preserves the exact original saved evidence", async () => {
    await freezeTerms();
    external.put.mockClear();
    db.writes = [];
    const status = await caller(actor).terms.getStatus();
    expect(status.activeVersion!.feeSchedule).toEqual(managed);
    const binding = {
      signedName: actor.name,
      termsVersionId: 5,
      documentSha256: sha(original),
      signatureImage,
      consentConfirmed: true,
      businessIdentity: structuredClone(identity),
      feeScheduleVersion: managed.version,
    };
    expect(await caller(actor).terms.sign(binding)).toEqual({
      success: true,
      alreadySigned: false,
    });
    const signing = db.rows(termsSignings)[0];
    const saved = await getPreparedTermsEvidence(signing.id, db);
    expectSchedule(saved!.metadata, managed);
    expect(saved!.metadata.signedAt).toBe(signing.signedAt.toISOString());
    for (const amount of managedAmounts)
      expect(
        (await textOf(objects.get(saved!.certificateKey)!)).text
      ).toContain(amount);
    const before = JSON.stringify(db.state),
      objectsBefore = new Map(objects),
      writes = db.writes.length;
    external.get.mockClear();
    external.put.mockClear();
    vi.setSystemTime(new Date("2027-02-01T12:00:00.000Z"));
    expect(await caller(actor).terms.sign(binding)).toEqual({
      success: true,
      alreadySigned: true,
    });
    expect(JSON.stringify(db.state)).toBe(before);
    expect(objects).toEqual(objectsBefore);
    expect(db.writes).toHaveLength(writes);
    expect(external.get).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
    await expect(
      caller(actor).terms.sign({
        ...binding,
        feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(JSON.stringify(db.state)).toBe(before);
  });
});
