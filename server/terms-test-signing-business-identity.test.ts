import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { PDFParse } from "pdf-parse";
import { CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION } from "../shared/agreement-fee-schedule";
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
    throw new Error("Unexpected persistence or provider access");
  }),
}));
vi.mock("./_core/sdk", () => ({
  sdk: {
    authenticateRequest: external.authenticate,
    verifySession: external.verify,
  },
}));
vi.mock("./db", async importOriginal => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...Object.fromEntries(
      Object.entries(original).map(([name, value]) => [
        name,
        typeof value === "function" ? external.forbidden : value,
      ])
    ),
    getDb: external.getDb,
  };
});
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
import { appRouter } from "./routers";
import {
  generateTestSigning,
  testSigningInput,
  type TestSigningInput,
} from "./terms-test-signing";
import * as pdf from "./signed-agreement-pdf";
import { businessIdentitySchema } from "../shared/agreement-business-identity";

const identity = businessIdentitySchema.parse({
  businessType: "company",
  legalName: "Example International Limited",
  tradingName: "Example Travel",
  businessAddress: "42 Test Road\nExample City\nCountry",
  companyNumber: "Foreign-register / ABC-123",
  signerRole: "Director",
  authorityConfirmed: true,
});
const admin = {
  id: 47,
  openId: "synthetic-test-admin",
  name: "Test Admin",
  email: "test-admin@example.test",
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
};
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
let original: Buffer;
let input: TestSigningInput;
function context(user: any = admin): any {
  return {
    user: user ? { ...user } : null,
    req: {
      headers: {
        cookie: "",
        "user-agent": "synthetic-test-client",
        origin: "https://portal.thejltgroup.co.uk",
        host: "portal.thejltgroup.co.uk",
      },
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
  doc.addPage([420, 595]).drawText("Frozen original test clause. Unchanged.", {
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
    versionLabel: "Private test v1",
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

describe("required contracting identity in actual TEST route and service", () => {
  it("requires business identity at the route boundary and does not inject a historical default", async () => {
    const { businessIdentity: _identity, ...old } = input;
    expect(testSigningInput.safeParse(old).success).toBe(false);
    await expect(
      appRouter.createCaller(context()).terms.testSigning(old as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(external.authenticate).not.toHaveBeenCalled();
  });

  it.each([
    ["null", null],
    ["missing company number", { ...identity, companyNumber: "" }],
    ["false authority", { ...identity, authorityConfirmed: false }],
    ["unknown field", { ...identity, injected: true }],
    ["wrong business type", { ...identity, businessType: "unrecognized" }],
    ["company number for other", { ...identity, businessType: "other" }],
    ["address control", { ...identity, businessAddress: "Street\tcontrol" }],
  ])(
    "rejects %s identity at the actual route before authority/rendering",
    async (_name, businessIdentity) => {
      await expect(
        appRouter
          .createCaller(context())
          .terms.testSigning({ ...input, businessIdentity } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(external.authenticate).not.toHaveBeenCalled();
    }
  );

  it("direct service also rejects missing identity before generation and never writes", async () => {
    const { businessIdentity: _identity, ...old } = input;
    const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
    await expect(
      generateTestSigning(context(), old as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(build).not.toHaveBeenCalled();
    expect(external.authenticate).toHaveBeenCalledTimes(1);
  });

  it("renders full approved identity in ephemeral PDFs, derives refs/time/email, preserves false consent and freezes the copied identity", async () => {
    const build = vi.spyOn(pdf, "buildSignedAgreementPdfs");
    const ctx = context();
    const before = Date.now();
    const result = await appRouter.createCaller(ctx).terms.testSigning(input);
    const after = Date.now();
    expect(result.testOnly).toBe(true);
    expect(result.originalPageCount).toBe(1);
    expect(result.originalSha256).toBe(hash(original));
    const signed = Buffer.from(result.signedPdfBase64, "base64"),
      certificate = Buffer.from(result.certificatePdfBase64, "base64");
    expect(result.signedSha256).toBe(hash(signed));
    expect(result.certificateSha256).toBe(hash(certificate));
    expect(build).toHaveBeenCalledTimes(1);
    const metadata = build.mock.calls[0][2];
    expect(metadata.consentConfirmed).toBe(false);
    expect(metadata.businessIdentity).toEqual(identity);
    expect(Object.isFrozen(metadata.businessIdentity)).toBe(true);
    expect(metadata.businessIdentity).not.toBe(input.businessIdentity);
    expect(metadata.reference).toMatch(/^JLT-TEST-[a-f0-9-]{36}$/);
    expect(metadata.signerEmail).toBe(admin.email);
    expect(metadata.ipAddress).toBeNull();
    expect(new Date(metadata.signedAt).getTime()).toBeGreaterThanOrEqual(
      before
    );
    expect(new Date(metadata.signedAt).getTime()).toBeLessThanOrEqual(after);
    expect(build.mock.calls[0][3]).toEqual({ testOnly: true });
    const signing = await textOf(signed),
      audit = await textOf(certificate);
    expect(signing.pages).toHaveLength(3);
    expect(signing.pages[0].text).toContain(
      "Frozen original test clause. Unchanged."
    );
    expect(signing.pages[0].text).not.toContain("TEST");
    for (const text of [signing.pages[2].text, audit.text]) {
      const normalized = text.replace(/\s+/g, " ");
      expect(normalized).toContain(identity.legalName);
      expect(normalized).toContain(identity.tradingName!);
      expect(normalized).toContain(
        identity.businessAddress.replace(/\n/g, " ")
      );
      expect(normalized).toContain(identity.companyNumber!);
      expect(normalized).toContain(identity.signerRole);
      expect(normalized).toContain(
        "Authority confirmation (supplied for test)"
      );
      expect(normalized).toContain("No terms acceptance was recorded");
      expect(normalized).not.toContain("Explicit consent confirmed: Yes");
    }
    for (const bytes of [signed, certificate]) {
      const doc = await PDFDocument.load(bytes);
      expect(doc.getTitle()).toContain("TEST");
      expect(doc.getSubject()).toContain("TEST ONLY / NOT A SIGNED AGREEMENT");
    }
    expect(external.authenticate).toHaveBeenCalledTimes(2);
    expect(external.getDb).toHaveBeenCalledTimes(1);
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store, max-age=0"
    );
  });

  it("detaches identity before asynchronous verification so direct caller mutation cannot change its snapshot", async () => {
    const supplied = { ...identity };
    const pending = generateTestSigning(context(), {
      ...input,
      businessIdentity: supplied,
    });
    supplied.legalName = "Mutated caller name";
    const result = await pending;
    const signing = (
      await textOf(Buffer.from(result.signedPdfBase64, "base64"))
    ).text;
    expect(signing).toContain(identity.legalName);
    expect(signing).not.toContain(supplied.legalName);
  });

  it("rejects address overfit with useful advice and no persistence", async () => {
    await expect(
      appRouter.createCaller(context()).terms.testSigning({
        ...input,
        businessIdentity: {
          ...identity,
          businessAddress: `${"x\n".repeat(200)}END-OF-ADDRESS`,
        },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/shorter business address/),
    });
    expect(external.authenticate).toHaveBeenCalledTimes(1);
  });

  it("accepts canonicalized absent optional fields for an other business but never accepts client reference/time/email", async () => {
    const result = await generateTestSigning(context(), {
      ...input,
      businessIdentity: {
        ...identity,
        businessType: "other",
        companyNumber: "",
        tradingName: "  ",
      },
    });
    const signing = (
      await textOf(Buffer.from(result.signedPdfBase64, "base64"))
    ).text.replace(/\s+/g, " ");
    expect(signing).toContain("Trading name: Not supplied");
    expect(signing).toContain("Company registration number: Not applicable");
    for (const key of [
      "reference",
      "signedAt",
      "signerEmail",
      "persist",
      "termsVersionId",
    ]) {
      await expect(
        appRouter
          .createCaller(context())
          .terms.testSigning({ ...input, [key]: "unapproved" } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });
});
