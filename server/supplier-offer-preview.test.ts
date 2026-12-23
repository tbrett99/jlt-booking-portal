import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { COOKIE_NAME } from "../shared/const";
import {
  SUPPLIER_OFFER_MAX_FILE_BYTES,
  isSupplierIncentiveActive,
  isSupplierIncentiveVisible,
  type SupplierIncentive,
} from "../shared/supplier-incentives";

const external = vi.hoisted(() => ({
  getDb: vi.fn(),
  authenticate: vi.fn(),
  verify: vi.fn(),
  resource: vi.fn(),
  route: vi.fn(),
  send: vi.fn(),
  forbidden: vi.fn(() => {
    throw new Error(
      "No live network, driver, model, storage write or public URL permitted"
    );
  }),
}));
vi.mock("./db", () => ({ getDb: external.getDb }));
vi.mock("./_core/sdk", () => ({
  sdk: {
    authenticateRequest: external.authenticate,
    verifySession: external.verify,
  },
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: external.resource,
  assertBusinessStaffRouteAllowed: external.route,
}));
vi.mock("./_core/llm", () => ({ invokeLLM: external.forbidden }));
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = external.send;
  },
  PutObjectCommand: class {
    constructor() {
      external.forbidden();
    }
  },
  GetObjectCommand: class {
    constructor(public input: any) {}
  },
}));
vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: external.forbidden,
}));
vi.mock("./signed-agreement-pdf", () => ({
  inspectAgreementPdf: external.forbidden,
  validateDrawnSignature: external.forbidden,
  buildSignedAgreementPdfs: external.forbidden,
}));
vi.mock("mysql2/promise", () => ({
  default: {
    createPool: external.forbidden,
    createConnection: external.forbidden,
  },
}));
vi.mock("resend", () => ({
  Resend: class {
    constructor() {
      external.forbidden();
    }
  },
}));

import { router } from "./_core/trpc";
import { createSupplierIncentivesRouter } from "./supplier-incentives-router";
import { SUPPLIER_INCENTIVES_NAMESPACE } from "./supplier-incentives";
import { encryptPrivateStoragePayload } from "./storage";
import {
  createSupplierOfferImagePreview,
  SUPPLIER_OFFER_PREVIEW_MAX_BYTES,
  validateSupplierOfferFile,
  type ValidatedSupplierOfferFile,
} from "./supplier-offer-files";

const OFFER_ID = "00000000-0000-4000-8000-000000000001";
const ATTACHMENT_ID = "00000000-0000-4000-8000-000000000002";
const AT = "2026-01-01T12:00:00.000Z";
const KEY = `private/supplier-incentives/${OFFER_ID}/${ATTACHMENT_ID}`;
const dialect = new MySqlDialect();
const ordinary = () => ({
  managed: false,
  active: false,
  owner: null,
  membership: null,
});
const resource = (permission = true, active = true) => ({
  managed: true,
  active,
  owner: { id: 99 },
  membership: { permissions: { resourceAccess: permission } },
});
const agent = () => ({
  id: 12,
  role: "agent",
  email: "synthetic-agent@example.test",
  isActive: true,
  portalStatus: "active",
  isCron: false,
  mustChangePassword: false,
});
const imageBytes = (
  format: "png" | "jpeg" | "webp" = "png",
  width = 1800,
  height = 900
) =>
  sharp({ create: { width, height, channels: 3, background: "teal" } })
    [format]()
    .toBuffer();
const validated = async (
  bytes: Buffer,
  mimeType = "image/png",
  fileName = "original.png"
) =>
  validateSupplierOfferFile({
    fileName,
    mimeType,
    base64: bytes.toString("base64"),
  } as any);

let actor: ReturnType<typeof agent>;
let clock: Date;
let bytes: Buffer;
let ciphertext: Buffer;
let offer: SupplierIncentive;
let events: string[];
let afterRead: (() => void) | undefined;
let afterTransform: (() => void) | undefined;
let stages: { userId: number; stage: number }[];
let suppliers: {
  id: number;
  name: string;
  isActive: number;
  credentialStage: number;
}[];
let statements: string[];
const registry = () => ({
  format: SUPPLIER_INCENTIVES_NAMESPACE,
  revision: 2,
  offers: [offer],
  history: [
    {
      id: "00000000-0000-4000-8000-000000000003",
      offerId: OFFER_ID,
      action: "created",
      actorId: 12,
      at: AT,
    },
    {
      id: "00000000-0000-4000-8000-000000000004",
      offerId: OFFER_ID,
      action: offer.status === "archived" ? "archived" : "attachment_added",
      actorId: 12,
      at: AT,
    },
  ],
});
const db = {
  async execute(statement: any) {
    const query = dialect.sqlToQuery(statement);
    statements.push(query.sql);
    expect(query.sql).toMatch(/^SELECT /);
    if (/^SELECT datasetId/.test(query.sql)) {
      events.push("catalogue");
      expect(query.params).toContain(SUPPLIER_INCENTIVES_NAMESPACE);
      const state = structuredClone(registry());
      return [
        [
          {
            datasetId: SUPPLIER_INCENTIVES_NAMESPACE,
            mode: "live",
            ownerUserId: 0,
            stateVersion: 2,
            stateBytes: Buffer.byteLength(JSON.stringify(state)),
            state,
          },
        ],
        [],
      ];
    }
    if (
      /^SELECT id, name, isActive, credentialStage FROM suppliers/.test(
        query.sql
      )
    ) {
      events.push("supplier");
      return [
        structuredClone(
          suppliers.filter(s => query.params.slice(0, -1).includes(s.id))
        ),
        [],
      ];
    }
    if (/^SELECT stage FROM agent_supplier_stages/.test(query.sql)) {
      events.push("stage");
      return [
        stages
          .filter(s => s.userId === query.params[0])
          .map(s => ({ stage: s.stage })),
        [],
      ];
    }
    throw new Error(`Unexpected synthetic SQL: ${query.sql}`);
  },
  transaction: external.forbidden,
};
const context = (user: any = actor) =>
  ({
    user: structuredClone(user),
    req: { headers: { cookie: `${COOKIE_NAME}=synthetic-offline-session` } },
    res: { setHeader: vi.fn() },
  }) as any;
const caller = (ctx = context()) =>
  router({
    supplierIncentives: createSupplierIncentivesRouter({ now: () => clock }),
  }).createCaller(ctx).supplierIncentives;
const previewInput = () => ({
  offerId: OFFER_ID,
  attachmentId: ATTACHMENT_ID,
  preview: true as const,
});
const setBytes = (
  value: Buffer,
  mimeType:
    | "image/png"
    | "image/jpeg"
    | "image/webp"
    | "application/pdf" = "image/png",
  fileName = "original.png"
) => {
  bytes = value;
  ciphertext = encryptPrivateStoragePayload(bytes);
  offer.attachments = [
    {
      id: ATTACHMENT_ID,
      fileName,
      mimeType,
      fileSize: bytes.length,
      uploadedAt: AT,
    },
  ];
};
// Observe the real sharp encoder promise, not a mocked preview helper or image decoder.
const observeTransform = () => {
  const original = sharp.prototype.toBuffer;
  vi.spyOn(sharp.prototype, "toBuffer").mockImplementation(function (
    this: sharp.Sharp,
    options: any
  ) {
    const result = original.call(this, options);
    if (options?.resolveWithObject) {
      return (
        result as unknown as Promise<{ data: Buffer; info: sharp.OutputInfo }>
      ).then(value => {
        if (value.info.format === "webp") {
          events.push("transformed");
          afterTransform?.();
        }
        return value;
      });
    }
    return result;
  } as any);
};

beforeEach(async () => {
  vi.clearAllMocks();
  external.send.mockReset();
  process.env.JWT_SECRET = "synthetic-offline-preview-secret-not-real";
  process.env.S3_ENDPOINT = "https://offline.invalid";
  process.env.S3_ACCESS_KEY_ID = "synthetic-offline";
  process.env.S3_SECRET_ACCESS_KEY = "synthetic-offline";
  process.env.S3_BUCKET = "synthetic-offline";
  delete process.env.S3_PUBLIC_URL;
  vi.stubGlobal("fetch", external.forbidden);
  actor = agent();
  clock = new Date("2026-12-23T12:00:00Z");
  events = [];
  statements = [];
  afterRead = undefined;
  afterTransform = undefined;
  stages = [
    { userId: 12, stage: 2 },
    { userId: 99, stage: 3 },
  ];
  suppliers = [
    { id: 7, name: "Synthetic Supplier", isActive: 1, credentialStage: 2 },
  ];
  offer = {
    id: OFFER_ID,
    supplierId: 7,
    supplierName: "Synthetic Supplier",
    sourceType: "supplier",
    offerType: "customer_promotion",
    title: "Synthetic saved offer",
    details: "Complete saved details",
    destinations: ["France"],
    bookingFrom: null,
    bookingUntil: "2026-12-23",
    travelFrom: null,
    travelUntil: null,
    eligibility: "Independent agents",
    accessInstructions: "Saved access instructions",
    bookingCode: null,
    accessUrl: null,
    contactName: null,
    contactEmail: null,
    sustainabilityRating: null,
    status: "published",
    createdAt: AT,
    updatedAt: AT,
  };
  setBytes(await imageBytes());
  external.getDb.mockResolvedValue(db);
  external.authenticate.mockImplementation(async () => {
    events.push("authenticate");
    return structuredClone(actor);
  });
  external.verify.mockResolvedValue({ openId: "synthetic", mfaVerified: true });
  external.resource.mockImplementation(async () => {
    events.push("resource");
    return ordinary();
  });
  external.route.mockResolvedValue(undefined);
  external.send.mockImplementation(async (command: any) => {
    expect(command.input).toEqual({ Bucket: "synthetic-offline", Key: KEY });
    expect(command.input).not.toHaveProperty("Body");
    events.push("read");
    const data = Buffer.from(ciphertext);
    afterRead?.();
    return {
      ContentLength: data.length,
      Body: (async function* () {
        yield data.subarray(0, 17);
        yield data.subarray(17);
      })(),
    };
  });
});
afterEach(() => {
  expect(external.forbidden).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("real sharp supplier offer preview helper", () => {
  it.each(["png", "jpeg", "webp"] as const)(
    "encodes validated %s as a decodable bounded WebP without altering original bytes",
    async format => {
      const source = await validated(
        await imageBytes(format),
        `image/${format}`,
        `saved.${format}`
      );
      const original = Buffer.from(source.bytes);
      const preview = await createSupplierOfferImagePreview(source);
      expect(preview).toMatchObject({
        fileName: "preview.webp",
        mimeType: "image/webp",
      });
      expect(preview.bytes.length).toBeLessThanOrEqual(
        SUPPLIER_OFFER_PREVIEW_MAX_BYTES
      );
      expect(preview.bytes).not.toEqual(original);
      expect(source.bytes).toEqual(original);
      expect(await sharp(preview.bytes).metadata()).toMatchObject({
        format: "webp",
        width: 1200,
        height: 600,
      });
      await expect(
        sharp(preview.bytes).raw().toBuffer()
      ).resolves.toBeInstanceOf(Buffer);
    }
  );
  it.each([
    [2400, 600, 1200, 300],
    [600, 2400, 300, 1200],
    [80, 40, 80, 40],
  ])(
    "preserves all content and aspect ratio inside bounds without enlarging %ix%i",
    async (w, h, width, height) => {
      const preview = await createSupplierOfferImagePreview(
        await validated(await imageBytes("png", w, h))
      );
      expect(await sharp(preview.bytes).metadata()).toMatchObject({
        width,
        height,
      });
    }
  );
  it("auto-orients the whole image and strips EXIF, GPS, XMP, IPTC and ICC metadata", async () => {
    const source = await sharp({
      create: { width: 80, height: 40, channels: 3, background: "teal" },
    })
      .withMetadata({ orientation: 6 })
      .withExifMerge({
        IFD0: { Artist: "Private synthetic owner" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1" },
      })
      .withXmp(
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><private>synthetic-private</private></x:xmpmeta>'
      )
      .jpeg()
      .toBuffer();
    expect((await sharp(source).metadata()).exif).toBeDefined();
    const preview = await createSupplierOfferImagePreview(
      await validated(source, "image/jpeg", "saved.jpg")
    );
    const metadata = await sharp(preview.bytes).metadata();
    expect(metadata).toMatchObject({ width: 40, height: 80, format: "webp" });
    for (const field of ["exif", "xmp", "iptc", "icc", "orientation"])
      expect(metadata).not.toHaveProperty(field);
    expect(preview.bytes.toString("latin1")).not.toMatch(
      /Private synthetic|synthetic-private|Exif|GPSLatitude/
    );
  });
  it("rejects a real valid high-entropy alpha image whose WebP exceeds 512 KiB", async () => {
    const pixels = Buffer.alloc(700 * 700 * 4);
    let seed = 12345;
    for (let n = 0; n < pixels.length; n++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      pixels[n] = seed >>> 24;
    }
    const source = await sharp(pixels, {
      raw: { width: 700, height: 700, channels: 4 },
    })
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(source.length).toBeLessThan(SUPPLIER_OFFER_MAX_FILE_BYTES);
    const file = await validated(source);
    const encoded = await sharp(file.bytes).webp({ quality: 75 }).toBuffer();
    expect(encoded.length).toBeGreaterThan(SUPPLIER_OFFER_PREVIEW_MAX_BYTES);
    await expect(createSupplierOfferImagePreview(file)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(file.bytes).toEqual(source);
  }, 15_000);
  it.each(["pdf", "invalid", "oversize", "dimensions", "pixels", "mime"])(
    "fails closed on %s input",
    async kind => {
      let file: ValidatedSupplierOfferFile = {
        bytes: await imageBytes("png", 20, 20),
        mimeType: "image/png",
        fileName: "saved.png",
      };
      if (kind === "pdf")
        file = {
          bytes: Buffer.from("%PDF-1.7\n"),
          mimeType: "application/pdf",
          fileName: "saved.pdf",
        };
      if (kind === "invalid") file.bytes = Buffer.from("not an image");
      if (kind === "oversize")
        file.bytes = Buffer.alloc(SUPPLIER_OFFER_MAX_FILE_BYTES + 1);
      if (kind === "dimensions") file.bytes = await imageBytes("png", 8193, 1);
      if (kind === "pixels") file.bytes = await imageBytes("png", 4001, 4000);
      if (kind === "mime") file.mimeType = "image/jpeg";
      await expect(createSupplierOfferImagePreview(file)).rejects.toMatchObject(
        { code: "BAD_REQUEST" }
      );
    }
  );
});

describe("actual protected attachment RPC image previews", () => {
  it.each(["png", "jpeg", "webp"] as const)(
    "returns a small real %s derivative with exactly the agreed fields, no cache, writes or URLs",
    async format => {
      setBytes(
        await imageBytes(format),
        `image/${format}`,
        `original.${format}`
      );
      const before = structuredClone(registry());
      const originalCiphertext = Buffer.from(ciphertext);
      const ctx = context();
      const result = await caller(ctx).attachment(previewInput());
      expect(Object.keys(result).sort()).toEqual([
        "base64",
        "fileName",
        "mimeType",
      ]);
      expect(result).toMatchObject({
        fileName: "preview.webp",
        mimeType: "image/webp",
      });
      const preview = Buffer.from(result.base64, "base64");
      expect(preview.length).toBeLessThanOrEqual(512 * 1024);
      expect(await sharp(preview).metadata()).toMatchObject({
        format: "webp",
        width: 1200,
        height: 600,
      });
      await expect(sharp(preview).raw().toBuffer()).resolves.toBeInstanceOf(
        Buffer
      );
      expect(ctx.res.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "private, no-store"
      );
      expect(registry()).toEqual(before);
      expect(ciphertext).toEqual(originalCiphertext);
      expect(external.send).toHaveBeenCalledTimes(1);
      expect(statements.every(sql => sql.startsWith("SELECT "))).toBe(true);
      expect(JSON.stringify(result)).not.toMatch(
        /private\/supplier|offline\.invalid|https?:|"url"|"key"/
      );
      const original = await caller().attachment({
        offerId: OFFER_ID,
        attachmentId: ATTACHMENT_ID,
      });
      expect(original).toEqual({
        fileName: `original.${format}`,
        mimeType: `image/${format}`,
        base64: bytes.toString("base64"),
      });
    }
  );
  it("rejects PDF preview before any object read while preserving explicit original PDF access", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    setBytes(Buffer.from(await doc.save()), "application/pdf", "terms.pdf");
    await expect(caller().attachment(previewInput())).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(external.send).not.toHaveBeenCalled();
    expect(
      await caller().attachment({
        offerId: OFFER_ID,
        attachmentId: ATTACHMENT_ID,
      })
    ).toEqual({
      fileName: "terms.pdf",
      mimeType: "application/pdf",
      base64: bytes.toString("base64"),
    });
  });
  it.each([false, "true", 1, null])(
    "accepts only optional literal true, not preview=%j",
    async preview => {
      await expect(
        caller().attachment({ ...previewInput(), preview } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(external.send).not.toHaveBeenCalled();
    }
  );
  it.each(["url", "key", "fileName", "supplierId"])(
    "rejects untrusted additional %s input before reading",
    async field => {
      await expect(
        caller().attachment({ ...previewInput(), [field]: "untrusted" } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(external.send).not.toHaveBeenCalled();
    }
  );
  it.each([
    "unauthenticated",
    "revoked",
    "paused",
    "password",
    "cron",
    "role",
    "identity",
    "stage",
    "duplicate-stage",
    "resource",
    "resource-denied",
    "resource-inactive",
  ])("never reads an image for %s authority", async guard => {
    const ctx = context();
    if (guard === "unauthenticated") ctx.user = null;
    if (guard === "revoked") actor.isActive = false;
    if (guard === "paused") actor.portalStatus = "paused";
    if (guard === "password") actor.mustChangePassword = true;
    if (guard === "cron") actor.isCron = true;
    if (guard === "role") actor.role = "admin";
    if (guard === "identity") actor.id = 13;
    if (guard === "stage") stages[0].stage = 1;
    if (guard === "duplicate-stage") stages.push({ userId: 12, stage: 3 });
    if (guard === "resource") external.resource.mockResolvedValue(resource());
    if (guard === "resource-denied")
      external.resource.mockResolvedValue(resource(false));
    if (guard === "resource-inactive")
      external.resource.mockResolvedValue(resource(true, false));
    await expect(caller(ctx).attachment(previewInput())).rejects.toMatchObject({
      code: guard === "unauthenticated" ? "UNAUTHORIZED" : "FORBIDDEN",
    });
    expect(external.send).not.toHaveBeenCalled();
  });
  it.each([
    "draft",
    "archived",
    "expired",
    "inactive-supplier",
    "deleted-supplier",
    "missing-file",
    "missing-offer",
  ])("never reads an image for %s availability", async state => {
    let input = previewInput();
    if (state === "draft") offer.status = "draft";
    if (state === "archived") offer.status = "archived";
    if (state === "expired") offer.bookingUntil = "2026-12-22";
    if (state === "inactive-supplier") suppliers[0].isActive = 0;
    if (state === "deleted-supplier") suppliers = [];
    if (state === "missing-file") offer.attachments = [];
    if (state === "missing-offer")
      input = { ...input, offerId: "00000000-0000-4000-8000-000000000099" };
    await expect(caller().attachment(input)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(external.send).not.toHaveBeenCalled();
  });
  it.each(["admin", "super_admin"])(
    "retains genuine full %s saved draft preview authority independently of agent stage/resource checks",
    async role => {
      actor.role = role;
      offer.status = "draft";
      suppliers = [];
      stages = [];
      external.resource.mockResolvedValue(resource());
      expect(await caller().attachment(previewInput())).toMatchObject({
        fileName: "preview.webp",
        mimeType: "image/webp",
      });
      expect(
        statements.some(sql => sql.includes("agent_supplier_stages"))
      ).toBe(false);
    }
  );
  it.each([
    "inactive",
    "password",
    "cron",
    "onboarding",
    "impersonated",
    "support",
    "archived",
  ])("retains full administrator %s refusal", async guard => {
    actor.role = "admin";
    offer.status = "draft";
    if (guard === "inactive") actor.isActive = false;
    if (guard === "password") actor.mustChangePassword = true;
    if (guard === "cron") actor.isCron = true;
    if (guard === "onboarding") actor.portalStatus = "onboarding";
    if (guard === "impersonated")
      external.verify.mockResolvedValue({ impersonatedBy: 9 });
    if (guard === "support")
      external.verify.mockResolvedValue({
        impersonatedBy: 9,
        supportImpersonation: {},
      });
    if (guard === "archived") offer.status = "archived";
    await expect(caller().attachment(previewInput())).rejects.toMatchObject({
      code: guard === "archived" ? "NOT_FOUND" : "FORBIDDEN",
    });
    expect(external.send).not.toHaveBeenCalled();
  });
  it("keeps non-contracted hotel/group image access independent of supplier stage but not resource-only authority", async () => {
    offer.supplierId = null;
    offer.sourceType = "hotel_group";
    offer.offerType = "agent_rate";
    stages = [];
    suppliers = [];
    expect(await caller().attachment(previewInput())).toMatchObject({
      mimeType: "image/webp",
    });
    external.send.mockClear();
    external.resource.mockResolvedValue(resource());
    await expect(caller().attachment(previewInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(external.send).not.toHaveBeenCalled();
  });
  it.each(["onboarding", "in_notice"])(
    "preserves eligible independent-agent %s access",
    async portalStatus => {
      actor.portalStatus = portalStatus;
      expect(await caller().attachment(previewInput())).toMatchObject({
        mimeType: "image/webp",
      });
    }
  );
  it("keeps upcoming visible without activating it and enforces inclusive London BST expiry", async () => {
    clock = new Date("2026-06-30T22:59:59Z");
    offer.bookingFrom = "2026-07-02";
    offer.bookingUntil = "2026-07-03";
    expect(isSupplierIncentiveVisible(offer, "2026-06-30")).toBe(true);
    expect(isSupplierIncentiveActive(offer, "2026-06-30")).toBe(false);
    expect(await caller().attachment(previewInput())).toMatchObject({
      mimeType: "image/webp",
    });
    offer.bookingFrom = "2026-06-01";
    offer.bookingUntil = "2026-06-30";
    expect(await caller().attachment(previewInput())).toMatchObject({
      mimeType: "image/webp",
    });
    clock = new Date("2026-06-30T23:00:00Z");
    external.send.mockClear();
    await expect(caller().attachment(previewInput())).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(external.send).not.toHaveBeenCalled();
  });
  it.each([
    "revoked",
    "resource",
    "stage",
    "supplier-stage",
    "inactive-supplier",
    "deleted-supplier",
    "draft",
    "archived",
    "binding",
    "detached",
    "metadata",
    "midnight",
    "upcoming-expiry",
  ])(
    "fails closed for %s during the real sharp transform, with fresh final attachment access",
    async change => {
      if (change === "upcoming-expiry") {
        offer.bookingFrom = "2026-12-24";
        offer.bookingUntil = "2026-12-24";
      }
      afterTransform = () => {
        if (change === "revoked") actor.isActive = false;
        if (change === "resource")
          external.resource.mockResolvedValue(resource());
        if (change === "stage") stages[0].stage = 1;
        if (change === "supplier-stage") suppliers[0].credentialStage = 3;
        if (change === "inactive-supplier") suppliers[0].isActive = 0;
        if (change === "deleted-supplier") suppliers = [];
        if (change === "draft") offer.status = "draft";
        if (change === "archived") offer.status = "archived";
        if (change === "binding") {
          offer.supplierId = null;
          offer.sourceType = "hotel_group";
          offer.offerType = "agent_rate";
        }
        if (change === "detached") offer.attachments = [];
        if (change === "metadata")
          offer.attachments![0].fileName = "renamed.png";
        if (change === "midnight") clock = new Date("2026-12-24T00:00:00Z");
        if (change === "upcoming-expiry")
          clock = new Date("2026-12-25T00:00:00Z");
      };
      observeTransform();
      await expect(caller().attachment(previewInput())).rejects.toMatchObject({
        code: ["revoked", "resource", "stage", "supplier-stage"].includes(
          change
        )
          ? "FORBIDDEN"
          : "NOT_FOUND",
      });
      expect(events).toContain("transformed");
      expect(events.slice(events.indexOf("transformed") + 1)).toContain(
        "authenticate"
      );
      expect(external.send).toHaveBeenCalledTimes(1);
    }
  );
  it.each(["revoked", "password", "impersonated"])(
    "rechecks genuine full admin %s after encoding",
    async change => {
      actor.role = "admin";
      offer.status = "draft";
      observeTransform();
      afterTransform = () => {
        if (change === "revoked") actor.isActive = false;
        if (change === "password") actor.mustChangePassword = true;
        if (change === "impersonated")
          external.verify.mockResolvedValue({ impersonatedBy: 9 });
      };
      await expect(caller().attachment(previewInput())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(events).toContain("transformed");
    }
  );
  it("completes fresh catalogue, supplier, stage and identity reads after a successful transform", async () => {
    observeTransform();
    expect(await caller().attachment(previewInput())).toMatchObject({
      mimeType: "image/webp",
    });
    expect(events.indexOf("read")).toBeLessThan(events.indexOf("transformed"));
    const final = events.slice(events.indexOf("transformed") + 1);
    for (const boundary of [
      "authenticate",
      "catalogue",
      "supplier",
      "stage",
      "resource",
    ])
      expect(final).toContain(boundary);
  });
  it("rechecks read-time revocation after encoding rather than returning generated bytes", async () => {
    afterRead = () => {
      actor.isActive = false;
    };
    observeTransform();
    await expect(caller().attachment(previewInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(events).toContain("transformed");
  });
  it.each([
    "oversize-envelope",
    "oversize-stream",
    "invalid-envelope",
    "declared-size",
    "invalid-image",
    "mime",
    "dimensions",
  ])(
    "preserves the exact bounded encrypted original-byte validation for %s",
    async kind => {
      if (kind === "oversize-envelope")
        ciphertext = Buffer.alloc(SUPPLIER_OFFER_MAX_FILE_BYTES + 65);
      if (kind === "invalid-envelope")
        ciphertext = Buffer.from("not a private document");
      if (kind === "declared-size") offer.attachments![0].fileSize++;
      if (kind === "invalid-image") setBytes(Buffer.from("not an image"));
      if (kind === "mime") {
        offer.attachments![0].mimeType = "image/jpeg";
        offer.attachments![0].fileName = "wrong.jpg";
      }
      if (kind === "dimensions") setBytes(await imageBytes("png", 8193, 1));
      if (kind === "oversize-stream")
        external.send.mockResolvedValue({
          Body: (async function* () {
            yield Buffer.alloc(SUPPLIER_OFFER_MAX_FILE_BYTES + 65);
          })(),
        });
      observeTransform();
      await expect(caller().attachment(previewInput())).rejects.toBeDefined();
      expect(events).not.toContain("transformed");
    }
  );
});
