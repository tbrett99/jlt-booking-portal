import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { PDFParse } from "pdf-parse";
import { CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION } from "../shared/agreement-fee-schedule";
import sharp from "sharp";
import { getTableName } from "drizzle-orm";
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
  managed: false,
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

// Neither the route, service, PDF validation nor PDF generator is mocked.
import { appRouter } from "./routers";
import { generateTestSigning, testSigningInput } from "./terms-test-signing";
import type { TrpcContext } from "./_core/context";
import { COOKIE_NAME } from "../shared/const";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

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
let original: Buffer;
let signature: Buffer;
let input: ReturnType<typeof testSigningInput.parse>;
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const noWritesDb = {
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
  select: () => {
    let table: any;
    const q: any = {
      from: (t: any) => {
        table = t;
        return q;
      },
      where: () => q,
      limit: () => q,
      then: (resolve: any, reject: any) =>
        Promise.resolve(
          external.managed &&
            getTableName(table) === "business_staff_memberships"
            ? [
                {
                  id: 1,
                  ownerUserId: 48,
                  staffUserId: 47,
                  status: "active",
                  permissions: "{}",
                  revision: 1,
                  orbitRequested: false,
                },
              ]
            : []
        ).then(resolve, reject),
    };
    return q;
  },
};
function context(user: any = admin, cookie = ""): TrpcContext {
  return {
    user: user ? { ...user } : null,
    req: {
      headers: {
        cookie,
        "user-agent": "synthetic-test-client",
        origin: "https://portal.thejltgroup.co.uk",
        host: "portal.thejltgroup.co.uk",
      },
      protocol: "https",
    } as any,
    res: { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() } as any,
  };
}
async function text(bytes: Buffer) {
  const parser = new PDFParse({ data: bytes });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}
beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc
    .addPage([420, 595])
    .drawText("Synthetic original terms clause. Unchanged.", {
      x: 30,
      y: 550,
      size: 12,
    });
  original = Buffer.from(await doc.save());
  signature = await sharp(
    Buffer.from(
      '<svg width="600" height="160"><path d="M50 100 Q90 20 130 90 T220 75 Q270 50 330 110" stroke="#111" stroke-width="4" fill="none"/></svg>'
    )
  )
    .png()
    .toBuffer();
  input = {
    pdfBase64: original.toString("base64"),
    fileName: "synthetic-terms.pdf",
    versionLabel: "Private test v1",
    signedName: "Test Admin",
    businessIdentity: {
      businessType: "sole_trader" as const,
      legalName: "Test Person",
      tradingName: "Synthetic Travel",
      businessAddress: "12 Test Street, Example Town, AB1 2CD",
      signerRole: "Owner",
      authorityConfirmed: true as const,
    },
    signatureImage: `data:image/png;base64,${signature.toString("base64")}`,
    feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    testConsent: true,
  };
});
beforeEach(() => {
  vi.clearAllMocks();
  external.managed = false;
  external.authenticate.mockReset().mockResolvedValue({ ...admin });
  external.verify.mockReset().mockResolvedValue({});
  external.getDb.mockReset().mockResolvedValue(noWritesDb);
});
afterEach(() => {
  expect(external.forbidden).not.toHaveBeenCalled();
});

describe("private terms.testSigning actual route and renderer", () => {
  it("returns correctly hashed TEST PDFs without activating, saving or notifying", async () => {
    const ctx = context();
    const result = await appRouter.createCaller(ctx).terms.testSigning(input);
    expect(result.testOnly).toBe(true);
    const signed = Buffer.from(result.signedPdfBase64, "base64");
    const certificate = Buffer.from(result.certificatePdfBase64, "base64");
    expect(result.originalSha256).toBe(hash(original));
    expect(result.signedSha256).toBe(hash(signed));
    expect(result.certificateSha256).toBe(hash(certificate));
    expect(result.originalPageCount).toBe(1);
    const signedDoc = await PDFDocument.load(signed);
    expect(signedDoc.getPageCount()).toBe(3);
    expect(signedDoc.getTitle()).toContain("TEST");
    const signedText = await text(signed),
      certificateText = await text(certificate);
    expect(signedText).toContain("Synthetic original terms clause. Unchanged.");
    expect(signedText).toContain("TEST SIGNING");
    expect(signedText).toContain("NOT A SIGNED AGREEMENT");
    expect(certificateText).toContain(result.signedSha256);
    expect(certificateText).toContain(admin.email);
    expect(certificateText).toContain("JLT-TEST-");
    expect(certificateText).not.toContain("Explicit consent confirmed: Yes");
    expect(external.authenticate).toHaveBeenCalledTimes(2);
    expect(external.getDb).toHaveBeenCalledTimes(1);
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store, max-age=0"
    );
  });
  it("permits an ordinary genuine full admin too", async () => {
    const person = { ...admin, role: "admin" };
    external.authenticate.mockResolvedValue(person);
    expect(
      (await appRouter.createCaller(context(person)).terms.testSigning(input))
        .testOnly
    ).toBe(true);
  });
  it("does not require a real active terms version", async () => {
    const output = await generateTestSigning(context(), input);
    expect(output.testOnly).toBe(true);
    expect(external.getDb).toHaveBeenCalledTimes(1);
  });
  it("blocks anonymous callers before validating or generating", async () => {
    await expect(
      appRouter.createCaller(context(null)).terms.testSigning(input)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(external.authenticate).not.toHaveBeenCalled();
  });
  it("blocks the exact read-only Grok identity without adding an exception", async () => {
    const bot = { ...admin, email: READ_ONLY_PORTAL_EMAIL };
    await expect(
      appRouter.createCaller(context(bot)).terms.testSigning(input)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(external.authenticate).not.toHaveBeenCalled();
  });
  it.each([
    ["ordinary agent", { role: "agent" }],
    ["inactive", { isActive: false }],
    ["suspended", { portalStatus: "suspended" }],
    ["paused", { portalStatus: "paused" }],
    ["cancelled", { portalStatus: "cancelled" }],
    ["invalid id", { id: -1 }],
    ["unsafe id", { id: Number.MAX_SAFE_INTEGER + 1 }],
    ["password change", { mustChangePassword: true }],
    ["generic read-only", { readOnly: true }],
    ["bot flag", { isBot: true }],
    ["business staff flag", { businessStaffOnly: true }],
  ])("blocks fresh %s authority", async (_name, changes) => {
    const person = { ...admin, ...changes };
    external.authenticate.mockResolvedValue(person);
    await expect(
      appRouter.createCaller(context(person)).terms.testSigning(input)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("blocks managed business staff at the actual global boundary", async () => {
    external.managed = true;
    const staff = { ...admin, role: "agent" };
    external.authenticate.mockResolvedValue(staff);
    await expect(
      appRouter.createCaller(context(staff)).terms.testSigning(input)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each(["impersonatedBy", "supportImpersonation"])(
    "blocks a signed %s cookie",
    async claim => {
      external.verify.mockResolvedValue({ [claim]: 12 });
      await expect(
        appRouter
          .createCaller(
            context(admin, `${COOKIE_NAME}=synthetic-support-cookie`)
          )
          .terms.testSigning(input)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(external.authenticate).not.toHaveBeenCalled();
    }
  );
  it.each([
    ["identity", { id: 48 }],
    ["role", { role: "admin" }],
    ["inactive", { isActive: false }],
    ["email", { email: "changed@example.test" }],
    ["password", { mustChangePassword: true }],
    ["read-only", { readOnly: true }],
    ["suspension", { portalStatus: "suspended" }],
  ])(
    "withholds rendered files after fresh %s change",
    async (_name, changes) => {
      external.authenticate
        .mockResolvedValueOnce({ ...admin })
        .mockResolvedValue({ ...admin, ...changes });
      await expect(
        appRouter.createCaller(context()).terms.testSigning(input)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(external.authenticate).toHaveBeenCalledTimes(2);
    }
  );
  it("withholds rendered files if the session disappears", async () => {
    external.authenticate.mockResolvedValueOnce(admin).mockResolvedValue(null);
    await expect(
      appRouter.createCaller(context()).terms.testSigning(input)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("does not expose underlying auth infrastructure errors", async () => {
    external.authenticate.mockRejectedValue(
      new Error("synthetic-private-provider-secret")
    );
    await expect(
      appRouter.createCaller(context()).terms.testSigning(input)
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Your own full admin session could not be verified. Reopen Test signing.",
    });
    expect(external.authenticate).toHaveBeenCalledTimes(1);
  });
  it.each([
    "signedAt",
    "reference",
    "originalSha256",
    "signatureSha256",
    "agentId",
    "termsVersionId",
    "documentUrl",
    "authorId",
    "persist",
    "testOnly",
    "signerEmail",
  ])("rejects an unapproved %s input", async key => {
    await expect(
      appRouter.createCaller(context()).terms.testSigning({
        ...input,
        [key]: key === "documentUrl" ? "https://example.test/private.pdf" : 1,
      } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(external.authenticate).not.toHaveBeenCalled();
  });
  it.each(["impersonatedBy", "supportImpersonation"])(
    "withholds rendered files when a signed %s cookie changes",
    async claim => {
      external.verify
        .mockResolvedValueOnce({})
        .mockResolvedValue({ [claim]: 12 });
      await expect(
        appRouter
          .createCaller(
            context(admin, `${COOKIE_NAME}=synthetic-support-cookie`)
          )
          .terms.testSigning(input)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(external.authenticate).toHaveBeenCalledTimes(1);
    }
  );
  it("withholds rendered files and safely projects a final authentication failure", async () => {
    external.authenticate
      .mockResolvedValueOnce(admin)
      .mockRejectedValue(new Error("synthetic-private-provider-secret"));
    await expect(
      appRouter.createCaller(context()).terms.testSigning(input)
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Your own full admin session could not be verified. Reopen Test signing.",
    });
    expect(external.authenticate).toHaveBeenCalledTimes(2);
  });
  it.each([
    ["no test acknowledgement", { testConsent: false }],
    ["blank name", { signedName: " " }],
    ["long name", { signedName: "x".repeat(201) }],
    ["blank version", { versionLabel: " " }],
    ["long version", { versionLabel: "x".repeat(51) }],
    ["not PDF filename", { fileName: "terms.html" }],
    ["unsafe filename", { fileName: "terms\n.pdf" }],
    ["excess base64", { pdfBase64: "A".repeat(13981017) }],
    ["excess signature", { signatureImage: "A".repeat(350001) }],
  ])("validates %s at the actual route", async (_name, changes) => {
    await expect(
      appRouter
        .createCaller(context())
        .terms.testSigning({ ...input, ...changes } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it.each([
    ["noncanonical original", { pdfBase64: input => input.pdfBase64 + "\n" }],
    [
      "not PDF bytes",
      { pdfBase64: () => Buffer.from("not PDF").toString("base64") },
    ],
    [
      "corrupt PDF",
      {
        pdfBase64: () =>
          Buffer.from("%PDF-1.7\nnot a real PDF\n%%EOF").toString("base64"),
      },
    ],
    [
      "bad signature",
      { signatureImage: () => "data:image/png;base64,c2VjcmV0LXBhc3N3b3Jk" },
    ],
    ["empty signature", { signatureImage: () => "data:image/png;base64," }],
  ] as [string, Record<string, (i: typeof input) => string>][])(
    "rejects %s without leaking input bytes",
    async (_name, changes) => {
      const values = Object.fromEntries(
        Object.entries(changes).map(([key, fn]) => [key, fn(input)])
      );
      try {
        await appRouter
          .createCaller(context())
          .terms.testSigning({ ...input, ...values });
        throw new Error("Should not generate");
      } catch (error: any) {
        expect(error.code).toBe("BAD_REQUEST");
        expect(error.message).not.toContain("secret-password");
      }
      expect(external.authenticate).toHaveBeenCalledTimes(1);
    }
  );
  it("rejects missing acknowledgement when the service is called directly", async () => {
    await expect(
      generateTestSigning(context(), { ...input, testConsent: false } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
