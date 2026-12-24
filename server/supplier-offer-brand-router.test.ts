import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import sharp from "sharp";
import { COOKIE_NAME } from "../shared/const";
import {
  supplierIncentiveSchema,
  type SupplierIncentive,
} from "../shared/supplier-incentives";
import { prepareAgentRateRows } from "./agent-rates-import";
import { SUPPLIED_BENEFIT_ROWS } from "./agent-benefits-supplied";
import { SUPPLIED_AGENT_RATE_ROWS } from "./agent-rates-supplied";
import { router } from "./_core/trpc";

const external = vi.hoisted(() => ({
  getDb: vi.fn(),
  authenticate: vi.fn(),
  verify: vi.fn(),
  resource: vi.fn(),
  route: vi.fn(),
  readFile: vi.fn(),
  forbidden: vi.fn(() => {
    throw new Error(
      "No real database, storage write, model or provider permitted"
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
vi.mock("./storage", () => ({
  storageGetRawBounded: external.readFile,
  decryptPrivateStoragePayload: (bytes: Buffer) => Buffer.from(bytes),
  storagePutEncrypted: external.forbidden,
}));
vi.mock("./_core/llm", () => ({ invokeLLM: external.forbidden }));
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
vi.mock("@aws-sdk/client-s3", () => ({ S3Client: external.forbidden }));
vi.mock("resend", () => ({ Resend: external.forbidden }));
import { createSupplierIncentivesRouter } from "./supplier-incentives-router";
import { SUPPLIER_INCENTIVES_NAMESPACE } from "./supplier-incentives";

const dialect = new MySqlDialect();
const at = "2026-12-23T12:00:00.000Z";
const grecotelOfferId = "9f883520-a680-45be-acb0-86ec4a05701a";
const attachmentId = "00000000-0000-4000-8000-000000000002";
const actor = () => ({
  id: 12,
  role: "admin",
  name: "Fictional Admin",
  email: "fictional@example.test",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  isCron: false,
});
const ordinary = () => ({
  managed: false,
  active: false,
  owner: null,
  membership: null,
});
const resource = (active = true) => ({
  managed: true,
  active,
  owner: { id: 99, name: "Do not borrow owner stage" },
  membership: { permissions: { resourceAccess: true } },
});
const imported = (
  provider: string,
  id = grecotelOfferId,
  changes: Partial<SupplierIncentive> = {}
) => {
  const source = [...SUPPLIED_BENEFIT_ROWS, ...SUPPLIED_AGENT_RATE_ROWS].find(
    row => row.company === provider || row.company.startsWith(`${provider} [`)
  )!;
  const prepared = prepareAgentRateRows([source], [], []).rows[0];
  return supplierIncentiveSchema.parse({
    ...prepared.offer,
    id,
    importSourceKey: prepared.sourceKey,
    status: "published",
    bookingCode: "SAVED-CODE",
    createdAt: at,
    updatedAt: at,
    eligibility:
      prepared.offer.eligibility ||
      "Saved administrator-reviewed eligibility; confirm current terms.",
    attachments: [
      {
        id: attachmentId,
        fileName: "saved-flyer.png",
        mimeType: "image/png",
        fileSize: bytes.length,
        uploadedAt: at,
      },
    ],
    ...changes,
  });
};

// Only external SQL/auth/storage authority seams are faked. Real router, store,
// matching, source preparation, validation and image transformation are exercised.
class ReadOnlyDirectory {
  actor = actor();
  suppliers = [
    {
      id: 513,
      name: "Grecotel",
      website: "https://b2b.webhotelier.net/agent-login",
      isActive: 1,
      credentialStage: 2,
    },
  ];
  ownStage = 1;
  statements: { sql: string; params: unknown[] }[] = [];
  directoryResult?: unknown;
  directoryFails = false;
  records = new Map<string, any>();
  transaction = external.forbidden;
  constructor() {
    this.setOffers([imported("Grecotel Hotels & Resorts")]);
    this.records.set("unrelated", {
      legal: "original",
      subscriptions: [123],
      bookings: [456],
    });
  }
  get state() {
    return this.records.get(SUPPLIER_INCENTIVES_NAMESPACE).state;
  }
  setOffers(offers: SupplierIncentive[]) {
    const state = {
      format: SUPPLIER_INCENTIVES_NAMESPACE,
      revision: offers.length,
      offers,
      history: offers.map((offer, i) => ({
        id: `00000000-0000-4000-8000-${String(100 + i).padStart(12, "0")}`,
        offerId: offer.id,
        action: "created",
        actorId: 12,
        at,
      })),
    };
    this.records.set(SUPPLIER_INCENTIVES_NAMESPACE, {
      datasetId: SUPPLIER_INCENTIVES_NAMESPACE,
      mode: "live",
      ownerUserId: 0,
      stateVersion: state.revision,
      state,
    });
  }
  async execute(statement: Parameters<typeof dialect.sqlToQuery>[0]) {
    const query = dialect.sqlToQuery(statement);
    this.statements.push(query);
    expect(query.sql).toMatch(/^SELECT/);
    expect(query.sql).not.toMatch(
      /password|adminNotes|loginRequest|FOR UPDATE/i
    );
    if (query.sql.startsWith("SELECT datasetId")) {
      expect(query.params).toContain(SUPPLIER_INCENTIVES_NAMESPACE);
      return [
        [
          {
            ...structuredClone(this.records.get(SUPPLIER_INCENTIVES_NAMESPACE)),
            stateBytes: Buffer.byteLength(JSON.stringify(this.state)),
          },
        ],
        [],
      ];
    }
    if (query.sql.startsWith("SELECT id, name, publicWebsite")) {
      expect(query.sql).toBe(
        "SELECT id, name, publicWebsite AS website FROM suppliers WHERE isActive = 1 ORDER BY id LIMIT 501"
      );
      expect(query.params).toEqual([]);
      if (this.directoryFails)
        throw new Error("Fictional directory unavailable");
      return (
        this.directoryResult ?? [
          this.suppliers
            .filter(row => row.isActive === 1)
            .map(({ id, name, website }) => ({ id, name, website })),
          [],
        ]
      );
    }
    if (query.sql.startsWith("SELECT id, name, isActive"))
      return [
        this.suppliers
          .filter(row => query.params.slice(0, -1).includes(row.id))
          .map(({ id, name, isActive, credentialStage }) => ({
            id,
            name,
            isActive,
            credentialStage,
          })),
        [],
      ];
    if (query.sql.startsWith("SELECT stage")) {
      expect(query.params[0]).toBe(this.actor.id);
      return [[{ stage: this.ownStage }], []];
    }
    throw new Error(`Unexpected fictional SQL: ${query.sql}`);
  }
}
let db: ReadOnlyDirectory;
let bytes: Buffer;
let preserved: Map<string, any>;
const context = (user: ReturnType<typeof actor> | null = db.actor) => ({
  user: structuredClone(user),
  req: { headers: { cookie: `${COOKIE_NAME}=fictional-session` } },
  res: { setHeader: vi.fn() },
});
const caller = (ctx = context()) =>
  router({
    supplierIncentives: createSupplierIncentivesRouter({
      now: () => new Date("2026-12-24T10:00:00.000Z"),
    }),
  }).createCaller(ctx as any).supplierIncentives;
const asAgent = (stage = 1) => {
  db.actor.role = "agent";
  db.ownStage = stage;
};
const file = () => ({
  offerId: grecotelOfferId,
  attachmentId,
  preview: true as const,
});
const sealFixture = () => {
  preserved = structuredClone(db.records);
};
beforeEach(async () => {
  vi.clearAllMocks();
  external.readFile.mockReset();
  bytes = await sharp({
    create: { width: 10, height: 10, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  db = new ReadOnlyDirectory();
  sealFixture();
  external.getDb.mockImplementation(async () => db);
  external.authenticate.mockImplementation(async () =>
    structuredClone(db.actor)
  );
  external.verify.mockResolvedValue({ openId: "fictional", mfaVerified: true });
  external.resource.mockResolvedValue(ordinary());
  external.route.mockResolvedValue(undefined);
  external.readFile.mockResolvedValue(bytes);
});
afterEach(() => {
  expect(db.records).toEqual(preserved);
  expect(external.forbidden).not.toHaveBeenCalled();
});

describe("Grecotel actual name/provider and supplier 513 protected read integration", () => {
  it("projects the published Grecotel import before admin filtering with original state, revision, history and content intact", async () => {
    const all = await caller().adminOverview();
    const selected = await caller().adminOverview({ supplierId: 513 });
    expect(selected).toEqual(all);
    expect(selected.offers).toEqual([
      {
        ...db.state.offers[0],
        supplierId: 513,
        supplierName: "Grecotel",
        sourceType: "supplier",
      },
    ]);
    expect(selected.revision).toBe(1);
    expect(selected.history).toEqual(db.state.history);
    expect(
      db.statements.filter(q =>
        q.sql.startsWith("SELECT id, name, publicWebsite")
      )
    ).toHaveLength(2);
    expect(external.readFile).not.toHaveBeenCalled();
  });
  it.each([1, 2, 3])(
    "uses own stage %i for effective Grecotel list/get code and files without an access grant",
    async stage => {
      asAgent(stage);
      const routes = caller();
      const list = await routes.list({
        supplierId: 513,
        supplierKey: "supplier:513",
        page: 1,
        pageSize: 12,
      });
      const detail = await routes.get({ id: grecotelOfferId });
      expect(list.total).toBe(1);
      expect(list.suppliers).toEqual([
        { key: "supplier:513", name: "Grecotel" },
      ]);
      expect(list.items[0]).toMatchObject({
        id: grecotelOfferId,
        supplierId: 513,
        supplierName: "Grecotel",
        sourceType: "supplier",
        bookingCode: null,
      });
      expect(detail).toMatchObject({
        supplierId: 513,
        supplierName: "Grecotel",
        directory: { provider: "Grecotel Hotels & Resorts" },
        bookingCode: stage < 2 ? null : "SAVED-CODE",
      });
      if (stage < 2) {
        expect(detail).not.toHaveProperty("attachments");
        expect(list.items[0]).not.toHaveProperty("attachments");
        await expect(routes.attachment(file())).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(external.readFile).not.toHaveBeenCalled();
      } else {
        expect(detail.attachments).toEqual(db.state.offers[0].attachments);
        expect((await routes.attachment(file())).mimeType).toBe("image/webp");
        expect(external.readFile).toHaveBeenCalledTimes(1);
      }
    }
  );
  it("denies resource-only staff own-code and files even at own stage three", async () => {
    asAgent(3);
    external.resource.mockResolvedValue(resource());
    const routes = caller();
    expect((await routes.list({ supplierId: 513 })).total).toBe(1);
    const detail = await routes.get({ id: grecotelOfferId });
    expect(detail.supplierId).toBe(513);
    expect(detail.bookingCode).toBeNull();
    expect(detail).not.toHaveProperty("attachments");
    await expect(routes.attachment(file())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(external.readFile).not.toHaveBeenCalled();
  });
  it.each([
    "stage",
    "supplier-stage",
    "resource",
    "revoked",
    "account",
    "inactive",
    "renamed",
    "collision",
    "rebound",
  ])(
    "freshly rechecks authority/identity after file bytes and image transformation: %s",
    async change => {
      asAgent(2);
      external.readFile.mockImplementation(async () => {
        if (change === "stage") db.ownStage = 1;
        if (change === "supplier-stage") db.suppliers[0].credentialStage = 3;
        if (change === "resource")
          external.resource.mockResolvedValue(resource());
        if (change === "revoked") db.actor.isActive = false;
        if (change === "account") db.actor.id = 13;
        if (change === "inactive") db.suppliers[0].isActive = 0;
        if (change === "renamed") db.suppliers[0].name = "Unverified supplier";
        if (change === "collision")
          db.suppliers.push({
            ...db.suppliers[0],
            id: 514,
            name: "Grecotel Hotels & Resorts",
          });
        if (change === "rebound") db.suppliers[0].id = 514;
        return bytes;
      });
      await expect(caller().attachment(file())).rejects.toBeDefined();
      expect(external.readFile).toHaveBeenCalledTimes(1);
    }
  );
  it.each(["missing", "duplicate-id", "oversized", "failure"])(
    "fails closed for incomplete/unverified active directory: %s",
    async issue => {
      db.directoryFails = issue === "failure";
      db.directoryResult =
        issue === "missing"
          ? [[{ id: 513, name: "Grecotel" }], []]
          : issue === "duplicate-id"
            ? [
                [
                  { id: 513, name: "Grecotel", website: null },
                  { id: 513, name: "Other", website: null },
                ],
                [],
              ]
            : issue === "oversized"
              ? [
                  Array.from({ length: 501 }, (_, i) => ({
                    id: i + 1,
                    name: "Grecotel",
                    website: null,
                  })),
                  [],
                ]
              : undefined;
      await expect(
        caller().adminOverview({ supplierId: 513 })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await expect(caller().list({ supplierId: 513 })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      await expect(caller().get({ id: grecotelOfferId })).rejects.toMatchObject(
        { code: "PRECONDITION_FAILED" }
      );
      expect(external.readFile).not.toHaveBeenCalled();
    }
  );
  it("retains unauthenticated and inactive-resource denials", async () => {
    await expect(
      caller(context(null)).list({ supplierId: 513 })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    asAgent(3);
    external.resource.mockResolvedValue(resource(false));
    await expect(caller().get({ id: grecotelOfferId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(external.readFile).not.toHaveBeenCalled();
  });
});

describe("multi-programme grouping and unchanged saved authority", () => {
  it.each([
    ["Domes", ["Domes Hotels", "Domes Resorts"]],
    ["H10 Pro", ["H10 Hotels", "H10 Hotels / Ocean Signature Resorts"]],
    ["Travelsphere / Just You", ["Travelsphere", "Just You"]],
  ] as const)(
    "groups both imported programmes under current %s without separate directory reads per programme",
    async (canonical, providers) => {
      db.suppliers[0].name = canonical;
      db.setOffers(
        providers.map((provider, i) =>
          imported(
            provider,
            `00000000-0000-4000-8000-${String(201 + i).padStart(12, "0")}`
          )
        )
      );
      sealFixture();
      const overview = await caller().adminOverview({ supplierId: 513 });
      expect(overview.offers).toHaveLength(2);
      asAgent(2);
      const list = await caller().list({
        supplierId: 513,
        supplierKey: "supplier:513",
      });
      expect(list.total).toBe(2);
      expect(list.suppliers).toEqual([
        { key: "supplier:513", name: canonical },
      ]);
      expect(list.items.map(offer => offer.supplierId)).toEqual([513, 513]);
      expect(
        db.statements.filter(q =>
          q.sql.startsWith("SELECT id, name, publicWebsite")
        )
      ).toHaveLength(2);
    }
  );
  it("keeps PortAventura Info Only at its original credential stage rather than granting programme access", async () => {
    db.suppliers[0] = {
      id: 30011,
      name: "PortAventura World (Info Only)",
      website: "https://example.test/parks",
      isActive: 1,
      credentialStage: 3,
    };
    db.setOffers([imported("PortAventura World Park")]);
    sealFixture();
    asAgent(2);
    expect((await caller().list({ supplierId: 30011 })).total).toBe(1);
    const detail = await caller().get({ id: grecotelOfferId });
    expect(detail.supplierId).toBe(30011);
    expect(detail.bookingCode).toBeNull();
    expect(detail).not.toHaveProperty("attachments");
    await expect(caller().attachment(file())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(db.suppliers[0].credentialStage).toBe(3);
    expect(external.readFile).not.toHaveBeenCalled();
  });
  it("preserves explicit supplier and manual standalone choices without a matching-directory read", async () => {
    const explicit = imported("Grecotel Hotels & Resorts", grecotelOfferId, {
      supplierId: 513,
      supplierName: "Saved explicit label",
      sourceType: "supplier",
    });
    db.setOffers([explicit]);
    sealFixture();
    expect((await caller().adminOverview()).offers).toEqual([explicit]);
    const manual = imported("Grecotel Hotels & Resorts", grecotelOfferId, {
      importSourceKey: undefined,
    });
    db.setOffers([manual]);
    sealFixture();
    expect((await caller().adminOverview()).offers).toEqual([manual]);
    expect(
      db.statements.filter(q =>
        q.sql.startsWith("SELECT id, name, publicWebsite")
      )
    ).toHaveLength(0);
  });
});
