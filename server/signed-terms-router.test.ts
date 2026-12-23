import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import {
  CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
  getCurrentAgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const external = vi.hoisted(() => ({
  getDb: vi.fn(),
  authenticate: vi.fn(),
  verify: vi.fn(),
  put: vi.fn(),
  get: vi.fn(),
  decrypt: vi.fn(),
  inspect: vi.fn(),
  signature: vi.fn(),
  build: vi.fn(),
  forbidden: vi.fn(() => {
    throw new Error("Unexpected provider or database boundary");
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
    getDb: external.getDb,
  };
});
vi.mock("./_core/sdk", () => ({
  sdk: {
    authenticateRequest: external.authenticate,
    verifySession: external.verify,
  },
}));
vi.mock("./storage", () => ({
  storagePut: external.forbidden,
  storagePutEncrypted: external.put,
  storageGetRawBounded: external.get,
  decryptPrivateStoragePayload: external.decrypt,
}));
vi.mock("./signed-agreement-pdf", () => ({
  inspectAgreementPdf: external.inspect,
  validateDrawnSignature: external.signature,
  buildSignedAgreementPdfs: external.build,
}));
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

import { appRouter } from "./routers";
import {
  prepareTermsVersion,
  saveFrozenTermsVersion,
} from "./signed-agreements";
import {
  businessStaffMemberships,
  managementHqDatasets,
  termsSignings,
  termsVersions,
  users,
} from "../drizzle/schema";
import { COOKIE_NAME } from "../shared/const";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

const original = Buffer.from("%PDF-1.7\nsynthetic exact terms original\n%%EOF");
const signed = Buffer.from("%PDF-1.7\nsynthetic saved signed terms\n%%EOF");
const certificate = Buffer.from("%PDF-1.7\nsynthetic saved certificate\n%%EOF");
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const actor = {
  id: 22,
  openId: "synthetic-own-agent",
  name: "Test Person",
  email: "agent@example.test",
  role: "agent",
  isActive: true,
  portalStatus: "active",
  createdAt: new Date("2026-12-21T12:00:00.000Z"),
};
const active = {
  id: 5,
  versionLabel: "Terms v5",
  description: "Synthetic terms",
  sentAt: new Date("2026-12-20T12:00:00.000Z"),
  deadline: null,
  isActive: true,
};
const binding = {
  signedName: "Test Person",
  termsVersionId: 5,
  businessIdentity: {
    businessType: "sole_trader" as const,
    legalName: "Test Person",
    tradingName: "Synthetic Travel",
    businessAddress: "12 Test Street, Example Town, AB1 2CD",
    signerRole: "Owner",
    authorityConfirmed: true as const,
  },
  documentSha256: hash(original),
  consentConfirmed: true,
  feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
  signatureImage: "synthetic drawn PNG boundary",
};
const dialect = new MySqlDialect();
type Row = Record<string, any>;

/** Real procedures, synthetic transaction-aware external writer. No DB driver is instantiated. */
class FakeDb {
  state: Record<string, Row[]> = {};
  trace: string[] = [];
  failInsert: string | null = null;
  beforeTransaction: (() => void) | null = null;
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
  matches(row: Row, predicate: any) {
    if (!predicate) return true;
    const sql = dialect.sqlToQuery(predicate);
    const columns = [...sql.sql.matchAll(/`\w+`\.`(\w+)`\s*=\s*\?/g)].map(
      m => m[1]
    );
    return columns.every((key, i) => row[key] === sql.params[i]);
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
      innerJoin() {
        return q;
      },
      then(resolve: any, reject: any) {
        const rows = db
          .rows(table)
          .filter(row => db.matches(row, predicate))
          .slice(0, count);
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
        const name = getTableName(table);
        this.trace.push(`insert:${name}`);
        if (name === this.failInsert)
          throw new Error("synthetic evidence persistence failure");
        if (
          row.datasetId &&
          this.rows(table).some(old => old.datasetId === row.datasetId)
        )
          throw new Error("duplicate immutable dataset");
        this.rows(table).push({ id: 41, ...structuredClone(row) });
        return [{ insertId: 41 }];
      },
    };
  }
  update(table: any) {
    return {
      set: (patch: Row) => ({
        where: async (predicate: any) => {
          this.trace.push(`update:${getTableName(table)}`);
          for (const row of this.rows(table))
            if (this.matches(row, predicate)) Object.assign(row, patch);
          return [{ affectedRows: 1 }];
        },
      }),
    };
  }
  async transaction<T>(fn: (tx: FakeDb) => Promise<T>) {
    this.beforeTransaction?.();
    this.trace.push("begin");
    const tx = new FakeDb();
    tx.state = structuredClone(this.state);
    tx.trace = this.trace;
    tx.failInsert = this.failInsert;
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
let objects: Map<string, Buffer>;
const caller = (user: any = actor, cookie?: string) =>
  appRouter.createCaller({
    user,
    req: {
      headers: {
        "user-agent": "Synthetic Terms Browser",
        ...(cookie ? { cookie: `${COOKIE_NAME}=${cookie}` } : {}),
      },
      ip: "192.0.2.1",
      socket: { remoteAddress: "192.0.2.2" },
    } as any,
    res: { setHeader: vi.fn() } as any,
  });
const freeze = async () => {
  const prepared = await prepareTermsVersion(original.toString("base64"));
  await saveFrozenTermsVersion(db, {
    termsVersionId: 5,
    versionLabel: active.versionLabel,
    publishedById: 99,
    ...prepared,
  });
  external.put.mockClear();
  return prepared;
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("JWT_SECRET", "synthetic-parent-terms-router-test-secret");
  // Any incidental network request is a test error, including unauthorised provider setup.
  vi.stubGlobal("fetch", external.forbidden);
  external.forbidden.mockImplementation(() => {
    throw new Error("Unexpected provider or database boundary");
  });
  db = new FakeDb();
  db.seed(termsVersions, [active]);
  db.seed(users, [actor]);
  objects = new Map();
  external.getDb.mockResolvedValue(db);
  external.authenticate.mockResolvedValue(actor);
  external.verify.mockResolvedValue({ openId: actor.openId });
  external.get.mockImplementation(async (key: string) => {
    const bytes = objects.get(key);
    if (!bytes) throw new Error("synthetic storage unavailable");
    return Buffer.from(bytes);
  });
  external.put.mockImplementation(async (key: string, bytes: Buffer) => {
    objects.set(key, Buffer.from(bytes));
    return { key };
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
});
afterEach(() => {
  expect(external.forbidden).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("actual parent terms procedures", () => {
  it("keeps the older onboarding exemption only for missing freeze, not for a new exact frozen document", async () => {
    expect(await caller().terms.getStatus()).toMatchObject({
      hasActiveTerm: false,
      hasSigned: true,
      activeVersion: null,
    });
    await freeze();
    expect(await caller().terms.getStatus()).toMatchObject({
      hasActiveTerm: true,
      hasSigned: false,
      activeVersion: {
        id: 5,
        documentSha256: hash(original),
        documentUrl: "/api/agreement-versions/terms/5/original",
      },
    });
  });
  it("does not silently turn unavailable/corrupt frozen state into a legacy exemption", async () => {
    db.seed(managementHqDatasets, [
      {
        datasetId: "agreement-version-v1:terms:5",
        mode: "live",
        stateVersion: 1,
        state: "{invalid",
      },
    ]);
    await expect(caller().terms.getStatus()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    await expect(
      caller().terms.sign({ signedName: "Test Person" })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(db.rows(termsSignings)).toEqual([]);
    expect(external.put).not.toHaveBeenCalled();
  });
  it.each([
    { termsVersionId: 6 },
    { documentSha256: "a".repeat(64) },
    { termsVersionId: undefined, documentSha256: undefined },
  ])(
    "rejects frozen terms stale/missing client binding %j through the real mutation",
    async change => {
      await freeze();
      await expect(
        caller().terms.sign({ ...binding, ...change })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(db.rows(termsSignings)).toEqual([]);
      expect(external.put).not.toHaveBeenCalled();
      expect(external.build).not.toHaveBeenCalled();
    }
  );
  it("rejects missing consent and bad drawn signature with no signing row or evidence claim", async () => {
    await freeze();
    await expect(
      caller().terms.sign({ ...binding, consentConfirmed: false })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    external.signature.mockRejectedValueOnce(
      new Error("synthetic blank PNG rejection")
    );
    await expect(caller().terms.sign(binding)).rejects.toThrow(
      "synthetic blank PNG rejection"
    );
    expect(db.rows(termsSignings)).toEqual([]);
    expect(external.put).not.toHaveBeenCalled();
  });
  it("saves exact evidence with the real signing row atomically, and does not regenerate on retry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T12:00:00.789Z"));
    await freeze();
    expect(await caller().terms.sign(binding)).toEqual({
      success: true,
      alreadySigned: false,
    });
    expect(db.rows(termsSignings)).toMatchObject([
      {
        id: 41,
        termsVersionId: 5,
        userId: actor.id,
        signedName: "Test Person",
        ipAddress: "192.0.2.1",
        userAgent: "Synthetic Terms Browser",
      },
    ]);
    const saved = db
      .rows(managementHqDatasets)
      .find(row => row.datasetId === "agreement-evidence-v1:terms-signing-41")!;
    expect(saved.state).toMatchObject({
      source: "terms",
      sourceId: 5,
      signingId: 41,
      userId: actor.id,
      originalSha256: hash(original),
      signedSha256: hash(signed),
      certificateSha256: hash(certificate),
    });
    expect(db.rows(termsSignings)[0].signedAt.getMilliseconds()).toBe(0);
    expect(saved.state.metadata.signedAt).toBe(
      db.rows(termsSignings)[0].signedAt.toISOString()
    );
    expect(db.trace.slice(-4)).toEqual([
      "begin",
      `insert:${getTableName(termsSignings)}`,
      `insert:${getTableName(managementHqDatasets)}`,
      "commit",
    ]);
    external.build.mockClear();
    external.put.mockClear();
    expect(await caller().terms.sign(binding)).toEqual({
      success: true,
      alreadySigned: true,
    });
    expect(external.build).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
    expect(db.rows(termsSignings)).toHaveLength(1);
  });
  it("rolls back the real terms signing insert when immutable evidence insertion fails", async () => {
    await freeze();
    db.failInsert = getTableName(managementHqDatasets);
    await expect(caller().terms.sign(binding)).rejects.toThrow(
      "synthetic evidence persistence failure"
    );
    expect(db.rows(termsSignings)).toEqual([]);
    expect(db.rows(managementHqDatasets)).toHaveLength(1);
    expect(db.trace.slice(-4)).toEqual([
      "begin",
      `insert:${getTableName(termsSignings)}`,
      `insert:${getTableName(managementHqDatasets)}`,
      "rollback",
    ]);
  });
  it("does not commit signing on certificate storage failure", async () => {
    await freeze();
    external.put.mockImplementation(async (key: string) => {
      if (key.endsWith("certificate.enc"))
        throw new Error("synthetic certificate storage failure");
    });
    await expect(caller().terms.sign(binding)).rejects.toThrow(
      "synthetic certificate storage failure"
    );
    expect(db.rows(termsSignings)).toEqual([]);
    expect(db.trace).not.toContain("begin");
  });
  it("rejects late version deactivation at the transaction lock with no signing committed", async () => {
    await freeze();
    db.beforeTransaction = () =>
      db.seed(termsVersions, [{ ...active, isActive: false }]);
    await expect(caller().terms.sign(binding)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(db.rows(termsSignings)).toEqual([]);
    expect(db.trace.at(-1)).toBe("rollback");
  });
  it("rejects authority revoked after artifact preparation both at fresh authentication and under the writer lock", async () => {
    await freeze();
    external.authenticate
      .mockResolvedValueOnce(actor)
      .mockResolvedValueOnce({ ...actor, portalStatus: "suspended" });
    await expect(caller().terms.sign(binding)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(db.trace).not.toContain("begin");
    external.authenticate.mockResolvedValue(actor);
    db.beforeTransaction = () =>
      db.seed(users, [{ ...actor, isActive: false }]);
    await expect(caller().terms.sign(binding)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(db.rows(termsSignings)).toEqual([]);
    expect(db.trace.at(-1)).toBe("rollback");
  });
  it("preserves legacy typed acceptance and never fabricates evidence for it", async () => {
    expect(await caller().terms.sign({ signedName: "Test Person" })).toEqual({
      success: true,
      alreadySigned: false,
    });
    expect(db.rows(termsSignings)).toHaveLength(1);
    expect(db.rows(managementHqDatasets)).toEqual([]);
    expect(external.build).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
  });
  it("rejects anonymous, bot, support and managed delegate signers through protectedProcedure and real service", async () => {
    await expect(caller(null).terms.sign(binding)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      caller({ ...actor, email: READ_ONLY_PORTAL_EMAIL }).terms.sign(binding)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    external.verify.mockResolvedValueOnce({
      supportImpersonation: { actorId: 99 },
    });
    await expect(
      caller(actor, "signed-support-cookie").terms.sign(binding)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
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
    await expect(caller().terms.sign(binding)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(db.rows(termsSignings)).toEqual([]);
    expect(external.put).not.toHaveBeenCalled();
  });
  it("denies foreign evidence-list requests for an agent before reading records", async () => {
    await expect(
      caller().terms.getAgreementEvidence({ userId: 23 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.rows(managementHqDatasets)).toEqual([]);
  });
  it("does not publish a new version from a URL/key, or by an ordinary agent", async () => {
    const admin = { ...actor, id: 99, role: "admin" };
    external.authenticate.mockResolvedValue(admin);
    await expect(
      caller(admin).terms.sendVersion({
        versionLabel: "New",
        documentUrl: "https://untrusted.invalid/pdf",
        documentKey: "private/key",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    external.authenticate.mockResolvedValue(actor);
    await expect(
      caller().terms.sendVersion({
        versionLabel: "New",
        pdfBase64: original.toString("base64"),
        fileName: "terms.pdf",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(external.put).not.toHaveBeenCalled();
    expect(db.trace).not.toContain("begin");
  });
  it("rolls back deactivation and the new version if saving its immutable freeze fails", async () => {
    const admin = { ...actor, id: 99, role: "admin" };
    db.seed(users, [admin]);
    external.authenticate.mockResolvedValue(admin);
    db.failInsert = getTableName(managementHqDatasets);
    await expect(
      caller(admin).terms.sendVersion({
        versionLabel: "New",
        pdfBase64: original.toString("base64"),
        fileName: "terms.pdf",
      })
    ).rejects.toThrow("synthetic evidence persistence failure");
    expect(db.rows(termsVersions)).toEqual([active]);
    expect(db.rows(managementHqDatasets)).toEqual([]);
    expect(db.trace.at(-1)).toBe("rollback");
  });
});

describe("approved frozen terms business identity", () => {
  it("requires complete explicit business identity before generating or saving a frozen agreement", async () => {
    await freeze();
    for (const businessIdentity of [
      undefined,
      { ...binding.businessIdentity, authorityConfirmed: false },
      { ...binding.businessIdentity, legalName: " " },
      {
        ...binding.businessIdentity,
        businessType: "company",
        companyNumber: "",
      },
    ]) {
      await expect(
        caller().terms.sign({ ...binding, businessIdentity } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(db.rows(termsSignings)).toEqual([]);
    expect(external.build).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
  });
  it("stores confirmed company identity in the immutable evidence and renderer payload", async () => {
    await freeze();
    const businessIdentity = {
      ...binding.businessIdentity,
      businessType: "company" as const,
      legalName: "Synthetic Travel Limited",
      companyNumber: "00123456",
      signerRole: "Director",
    };
    await caller().terms.sign({ ...binding, businessIdentity });
    expect(external.build.mock.calls[0][2].businessIdentity).toEqual(
      businessIdentity
    );
    const row = db
      .rows(managementHqDatasets)
      .find(r => r.datasetId.startsWith("agreement-evidence-v1:"))!;
    expect(row.state.metadata.businessIdentity).toEqual(businessIdentity);
    expect(db.rows(termsSignings)).toHaveLength(1);
  });
});

describe("frozen terms business details replay", () => {
  it("rejects different business details without regenerating or overwriting an already signed agreement", async () => {
    await freeze();
    await caller().terms.sign(binding);
    const before = structuredClone(db.state);
    external.build.mockClear();
    external.put.mockClear();
    await expect(
      caller().terms.sign({
        ...binding,
        businessIdentity: {
          ...binding.businessIdentity,
          tradingName: "Changed brand",
        },
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.state).toEqual(before);
    expect(external.build).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
  });
});

describe("fixed fee schedule in actual frozen terms acceptance", () => {
  it("returns the exact fee schedule with frozen review and no schedule for legacy typed terms", async () => {
    db.rows(users).find(row => row.id === actor.id)!.createdAt = new Date(
      "2026-12-01T00:00:00.000Z"
    );
    const legacy = await caller().terms.getStatus();
    expect(legacy.activeVersion).not.toHaveProperty("feeSchedule");
    await freeze();
    const frozen = await caller().terms.getStatus();
    expect(frozen.activeVersion!.feeSchedule).toEqual(
      getCurrentAgreementFeeSchedule()
    );
    expect(db.rows(termsSignings)).toEqual([]);
  });
  it("requires fee review and rejects a stale version before rendering or storage", async () => {
    await freeze();
    for (const feeScheduleVersion of [undefined, "membership-fees-old-v1"]) {
      await expect(
        caller().terms.sign({ ...binding, feeScheduleVersion } as any)
      ).rejects.toMatchObject({
        code: feeScheduleVersion ? "CONFLICT" : "BAD_REQUEST",
      });
    }
    expect(db.rows(termsSignings)).toEqual([]);
    expect(external.build).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
  });
  it("freezes approved VAT-inclusive fees in evidence and rejects changed-fee replays", async () => {
    await freeze();
    await caller().terms.sign(binding);
    const row = db
      .rows(managementHqDatasets)
      .find(r => r.datasetId.startsWith("agreement-evidence-v1:"))!;
    expect(row.state.metadata.feeSchedule).toEqual(
      getCurrentAgreementFeeSchedule()
    );
    expect(external.build.mock.calls[0][2].feeSchedule).toEqual(
      getCurrentAgreementFeeSchedule()
    );
    const before = structuredClone(db.state);
    external.build.mockClear();
    external.put.mockClear();
    await expect(
      caller().terms.sign({
        ...binding,
        feeScheduleVersion: "membership-fees-old-v1",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.state).toEqual(before);
    expect(external.build).not.toHaveBeenCalled();
    expect(external.put).not.toHaveBeenCalled();
  });
});
