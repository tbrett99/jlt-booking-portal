import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { PDFParse } from "pdf-parse";
import sharp from "sharp";
import { MySqlDialect } from "drizzle-orm/mysql-core";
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
  authenticate: vi.fn(),
  verify: vi.fn(),
  getDb: vi.fn(),
  forbidden: vi.fn(() => {
    throw new Error("Unexpected DB, storage or provider access");
  }),
}));
vi.mock("./_core/sdk", () => ({
  sdk: {
    authenticateRequest: external.authenticate,
    verifySession: external.verify,
  },
}));
vi.mock("./db", () => ({ getDb: external.getDb }));
vi.mock("./storage", () => ({
  storagePut: external.forbidden,
  storagePutEncrypted: external.forbidden,
  storageGetRawBounded: external.forbidden,
  decryptPrivateStoragePayload: external.forbidden,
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
import { COOKIE_NAME } from "../shared/const";
import { businessIdentitySchema } from "../shared/agreement-business-identity";
import {
  CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
  getCurrentAgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";
import * as pdf from "./signed-agreement-pdf";
import {
  generateTestSigning,
  testSigningInput,
  type TestSigningInput,
} from "./terms-test-signing";

const admin = {
  id: 47,
  openId: "synthetic-fee-test-admin",
  name: "Test Admin",
  email: "test-admin@example.test",
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
};
const identity = businessIdentitySchema.parse({
  businessType: "company",
  legalName: "Synthetic Travel Limited",
  businessAddress: "42 Test Road\nExample City",
  companyNumber: "TEST-123",
  signerRole: "Director",
  authorityConfirmed: true,
});
const refreshMessage =
  "The membership fee schedule changed. Refresh and review the agreement before signing.";
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
let original: Buffer;
let input: TestSigningInput;
function context(user: any = admin, cookie = ""): any {
  return {
    user: user ? { ...user } : null,
    req: {
      headers: { cookie, "user-agent": "offline-fee-test" },
      protocol: "https",
    },
    res: { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() },
  };
}
async function textOf(bytes: Buffer) {
  const parser = new PDFParse({ data: bytes });
  try {
    return await parser.getText();
  } finally {
    await parser.destroy();
  }
}

beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc.addPage([420, 595]).drawText("Original private test clause; unchanged.", {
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
  input = {
    pdfBase64: original.toString("base64"),
    fileName: "synthetic-terms.pdf",
    versionLabel: "Private fee test v1",
    signedName: "Test Admin",
    signatureImage: `data:image/png;base64,${signature.toString("base64")}`,
    businessIdentity: identity,
    feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    testConsent: true,
  };
});
beforeEach(() => {
  vi.clearAllMocks();
  external.authenticate.mockReset().mockResolvedValue({ ...admin });
  external.verify.mockReset().mockResolvedValue({});
  external.getDb.mockReset().mockResolvedValue({
    execute: async (query: any) => {
      const statement = new MySqlDialect().sqlToQuery(query);
      expect(statement.sql).toMatch(/^\s*SELECT/i);
      expect(statement.sql).toContain("FROM management_hq_datasets");
      expect(statement.params).toContain("membership-fee-registry-v1:current");
      return [[], []];
    },
    insert: external.forbidden,
    update: external.forbidden,
    delete: external.forbidden,
    transaction: external.forbidden,
  });
});
afterEach(() => {
  expect(external.forbidden).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("required current fee schedule in real ephemeral TEST signing", () => {
  it.each([undefined, null, "", "x".repeat(65), 123])(
    "requires a bounded nonempty fee version instead of defaulting %s",
    async feeScheduleVersion => {
      const supplied = { ...input, feeScheduleVersion };
      expect(testSigningInput.safeParse(supplied).success).toBe(false);
      const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
      await expect(
        generateTestSigning(context(), supplied as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(build).not.toHaveBeenCalled();
      expect(external.authenticate).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    "membership-fees-2026-12-22-v1",
    "outdated-fee-schedule",
    "x".repeat(64),
  ])(
    "rejects stale version %s before any asynchronous authority or PDF work",
    async feeScheduleVersion => {
      const inspect = vi.spyOn(pdf, "inspectAgreementPdf");
      const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
      expect(
        testSigningInput.safeParse({ ...input, feeScheduleVersion }).success
      ).toBe(true);
      await expect(
        generateTestSigning(context(), {
          ...input,
          feeScheduleVersion,
        })
      ).rejects.toMatchObject({ code: "CONFLICT", message: refreshMessage });
      expect(external.authenticate).not.toHaveBeenCalled();
      expect(inspect).not.toHaveBeenCalled();
      expect(build).not.toHaveBeenCalled();
    }
  );

  it.each([
    "feeSchedule",
    "prices",
    "vatIncluded",
    "reference",
    "signedAt",
    "signerEmail",
    "persist",
  ])(
    "rejects a caller-controlled %s field with the strict schema",
    async key => {
      const supplied = { ...input, [key]: getCurrentAgreementFeeSchedule() };
      expect(testSigningInput.safeParse(supplied).success).toBe(false);
      const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
      await expect(
        generateTestSigning(context(), supplied as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(build).not.toHaveBeenCalled();
    }
  );

  it("renders exact approved fees in TEST appendix and audit, freezes metadata and never records acceptance", async () => {
    const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
    const ctx = context();
    const result = await generateTestSigning(ctx, input);
    const signed = Buffer.from(result.signedPdfBase64, "base64");
    const certificate = Buffer.from(result.certificatePdfBase64, "base64");
    expect(result.testOnly).toBe(true);
    expect(result.originalSha256).toBe(hash(original));
    expect(result.signedSha256).toBe(hash(signed));
    expect(result.certificateSha256).toBe(hash(certificate));
    expect(result.originalPageCount).toBe(1);
    expect(build).toHaveBeenCalledTimes(1);
    const metadata = build.mock.calls[0][2];
    expect(Object.isFrozen(metadata)).toBe(true);
    expect(metadata.feeSchedule).toEqual(getCurrentAgreementFeeSchedule());
    expect(Object.isFrozen(metadata.feeSchedule)).toBe(true);
    expect(Object.isFrozen(metadata.feeSchedule!.prices)).toBe(true);
    metadata.feeSchedule!.prices.forEach(row =>
      expect(Object.isFrozen(row)).toBe(true)
    );
    expect(Object.isFrozen(metadata.businessIdentity)).toBe(true);
    expect(metadata.businessIdentity).toEqual(identity);
    expect(metadata.businessIdentity).not.toBe(input.businessIdentity);
    expect(metadata.consentConfirmed).toBe(false);
    expect(metadata.signerEmail).toBe(admin.email);
    expect(metadata.reference).toMatch(/^JLT-TEST-[a-f0-9-]{36}$/);
    expect(metadata.ipAddress).toBeNull();
    expect(build.mock.calls[0][3]).toEqual({ testOnly: true });
    expect(() => {
      metadata.feeSchedule!.prices[0].joiningFeePence = 1;
    }).toThrow(TypeError);
    const signing = await textOf(signed);
    const audit = await textOf(certificate);
    expect(signing.pages).toHaveLength(3);
    expect(signing.pages[0].text).toContain(
      "Original private test clause; unchanged."
    );
    expect(signing.pages[0].text).not.toContain("TEST");
    expect(signing.pages[0].text).not.toContain("Fee Schedule");
    expect(signing.pages[1].text).toContain("TEST");
    expect(signing.pages[1].text).toContain("Fee Schedule");
    expect(signing.pages[2].text).toContain("TEST");
    for (const text of [signing.text, audit.text]) {
      expect(text).toContain("NOT A SIGNED AGREEMENT");
      expect(text).toContain(CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION);
      expect(text).toContain("All fees shown include VAT.");
      for (const amount of [
        "£697.00",
        "£87.00",
        "£127.00",
        "£997.00",
        "£167.00",
        "£1,497.00",
        "£207.00",
      ])
        expect(text).toContain(amount);
      expect(text).toContain("£800.00");
      expect(text).not.toContain("£1,347.00");
      expect(text).not.toContain("Explicit consent confirmed: Yes");
      expect(text).toMatch(/[Nn]o terms acceptance was recorded/);
    }
    for (const bytes of [signed, certificate]) {
      const doc = await PDFDocument.load(bytes);
      expect(doc.getTitle()).toContain("TEST");
      expect(doc.getSubject()).toContain("TEST ONLY / NOT A SIGNED AGREEMENT");
    }
    expect(external.authenticate).toHaveBeenCalledTimes(2);
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store, max-age=0"
    );
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "X-Content-Type-Options",
      "nosniff"
    );
  });

  it("captures version, identity and server schedule before the first async authority check despite caller mutation", async () => {
    const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
    const supplied = { ...input, businessIdentity: { ...identity } };
    external.authenticate.mockImplementation(async () => {
      supplied.feeScheduleVersion = "changed-during-verification";
      supplied.businessIdentity.legalName = "Changed during verification";
      (supplied as any).feeSchedule = { prices: [] };
      return { ...admin };
    });
    const pending = generateTestSigning(context(), supplied);
    supplied.feeScheduleVersion = "changed-after-start";
    supplied.businessIdentity.businessAddress = "Changed after start";
    const result = await pending;
    expect(build.mock.calls[0][2].feeSchedule).toEqual(
      getCurrentAgreementFeeSchedule()
    );
    expect(build.mock.calls[0][2].businessIdentity).toEqual(identity);
    expect(
      (await textOf(Buffer.from(result.signedPdfBase64, "base64"))).text
    ).not.toContain("Changed during verification");
    expect(external.authenticate).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["identity", { id: 48 }],
    ["role", { role: "admin" }],
    ["email", { email: "changed@example.test" }],
    ["inactive", { isActive: false }],
    ["password reset", { mustChangePassword: true }],
  ])(
    "withholds complete fee-bearing TEST output after fresh %s changes",
    async (_label, changes) => {
      const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
      const ctx = context();
      external.authenticate
        .mockResolvedValueOnce({ ...admin })
        .mockResolvedValue({ ...admin, ...changes });
      await expect(generateTestSigning(ctx, input)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(build).toHaveBeenCalledTimes(1);
      expect(external.authenticate).toHaveBeenCalledTimes(2);
      expect(ctx.res.setHeader).not.toHaveBeenCalled();
    }
  );

  it("blocks a support cookie introduced after TEST rendering without saving or exposing output", async () => {
    const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
    external.verify
      .mockResolvedValueOnce({})
      .mockResolvedValue({ supportImpersonation: 12 });
    const ctx = context(admin, `${COOKIE_NAME}=synthetic-support-cookie`);
    await expect(generateTestSigning(ctx, input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(build).toHaveBeenCalledTimes(1);
    expect(external.verify).toHaveBeenCalledTimes(2);
    expect(ctx.res.setHeader).not.toHaveBeenCalled();
  });

  it("continues to require explicit TEST acknowledgement without accepting real consent", async () => {
    const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
    await expect(
      generateTestSigning(context(), { ...input, testConsent: false } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      generateTestSigning(context(), {
        ...input,
        consentConfirmed: true,
      } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(build).not.toHaveBeenCalled();
  });
});
