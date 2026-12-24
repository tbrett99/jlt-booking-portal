import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import sharp from "sharp";
import { COOKIE_NAME } from "../shared/const";
import { supplierIncentiveSchema } from "../shared/supplier-incentives";
import { prepareAgentRateRows } from "./agent-rates-import";
import { SUPPLIED_BENEFIT_ROWS } from "./agent-benefits-supplied";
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
const offerId = "950126fa-f501-4227-9e00-6392e3b84703";
const attachmentId = "00000000-0000-4000-8000-000000000002";
const baseActor = () => ({
  id: 12,
  role: "admin",
  name: "Synthetic Admin",
  email: "synthetic@example.test",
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
const resource = (allowed = true, active = true) => ({
  managed: true,
  active,
  owner: { id: 99, name: "Must not borrow supplier stage" },
  membership: { permissions: { resourceAccess: allowed } },
});
const imported = (bytes: Buffer, changes = {}) => {
  const original = SUPPLIED_BENEFIT_ROWS.find(
    row => row.company === "G Adventures"
  )!;
  const prepared = prepareAgentRateRows([original], [], []).rows[0];
  return supplierIncentiveSchema.parse({
    ...prepared.offer,
    id: offerId,
    status: "published",
    importSourceKey: prepared.sourceKey,
    bookingCode: "SAVED-CODE",
    createdAt: at,
    updatedAt: at,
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

// Read-only adaptation of the existing attachments test's FakeSqlDb boundaries.
// No store save/import/upload is called: the catalogue represents a pre-existing import.
class ReadOnlySqlDb {
  actor = baseActor();
  suppliers = [
    {
      id: 519,
      name: "G Adventures (Sherpa)",
      website: "https://sherpa.gadventures.com",
      isActive: 1,
      credentialStage: 2,
    },
  ];
  stages = [{ userId: 12, stage: 1 }];
  statements: { sql: string; params: unknown[] }[] = [];
  directoryResult?: unknown;
  linkedResult?: unknown;
  records;
  constructor(bytes: Buffer, changes = {}) {
    const state = {
      format: SUPPLIER_INCENTIVES_NAMESPACE,
      revision: 1,
      offers: [imported(bytes, changes)],
      history: [
        {
          id: "00000000-0000-4000-8000-000000000003",
          offerId,
          action: "created",
          actorId: 12,
          at,
        },
      ],
    };
    this.records = new Map([
      [
        SUPPLIER_INCENTIVES_NAMESPACE,
        {
          datasetId: SUPPLIER_INCENTIVES_NAMESPACE,
          mode: "live",
          ownerUserId: 0,
          stateVersion: 1,
          state,
        },
      ],
      [
        "unrelated-dataset",
        { evidence: "unchanged", subscriptions: [123], bookings: [456] },
      ],
    ]);
  }
  get state() {
    return this.records.get(SUPPLIER_INCENTIVES_NAMESPACE)!.state!;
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
      const row = this.records.get(SUPPLIER_INCENTIVES_NAMESPACE)!;
      return [
        [
          {
            ...structuredClone(row),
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
      return (
        this.directoryResult ?? [
          this.suppliers
            .filter(s => s.isActive === 1)
            .map(({ id, name, website }) => ({ id, name, website })),
          [],
        ]
      );
    }
    if (query.sql.startsWith("SELECT id, name, isActive")) {
      return (
        this.linkedResult ?? [
          this.suppliers
            .filter(s => query.params.slice(0, -1).includes(s.id))
            .map(({ id, name, isActive, credentialStage }) => ({
              id,
              name,
              isActive,
              credentialStage,
            })),
          [],
        ]
      );
    }
    if (query.sql.startsWith("SELECT stage")) {
      return [
        this.stages
          .filter(s => s.userId === query.params[0])
          .map(({ stage }) => ({ stage })),
        [],
      ];
    }
    throw new Error(`Unexpected synthetic SQL: ${query.sql}`);
  }
  transaction = external.forbidden;
}
let db: ReadOnlySqlDb;
let bytes: Buffer;
const context = (user: ReturnType<typeof baseActor> | null = db.actor) => ({
  user: structuredClone(user),
  req: { headers: { cookie: `${COOKIE_NAME}=synthetic-session` } },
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
  db.stages[0].stage = stage;
};
const fileRequest = () => ({ offerId, attachmentId, preview: true as const });
const queryCount = (prefix: string) =>
  db.statements.filter(q => q.sql.startsWith(prefix)).length;
beforeEach(async () => {
  vi.clearAllMocks();
  external.readFile.mockReset();
  bytes = await sharp({
    create: { width: 10, height: 10, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  db = new ReadOnlySqlDb(bytes);
  external.getDb.mockImplementation(async () => db);
  external.authenticate.mockImplementation(async () =>
    structuredClone(db.actor)
  );
  external.verify.mockResolvedValue({ openId: "synthetic", mfaVerified: true });
  external.resource.mockResolvedValue(ordinary());
  external.route.mockResolvedValue(undefined);
  external.readFile.mockResolvedValue(bytes);
});

describe("actual protected router with the Portal-verified qualified supplier name", () => {
  it("projects admin overview before supplier filtering without changing catalogue revision, history, content or files", async () => {
    const before = structuredClone(db.records);
    const all = await caller().adminOverview();
    const selected = await caller().adminOverview({ supplierId: 519 });
    expect(selected).toEqual(all);
    expect(selected.offers).toEqual([
      {
        ...db.state.offers[0],
        supplierId: 519,
        supplierName: "G Adventures (Sherpa)",
        sourceType: "supplier",
      },
    ]);
    expect(selected.revision).toBe(1);
    expect(selected.history).toEqual(db.state.history);
    expect(queryCount("SELECT id, name, publicWebsite")).toBe(2);
    expect(queryCount("SELECT id, name, isActive")).toBe(2);
    expect(db.records).toEqual(before);
    expect(external.readFile).not.toHaveBeenCalled();
    expect(external.forbidden).not.toHaveBeenCalled();
  });

  it.each([1, 2, 3])(
    "uses effective supplier 519 for list/get and stage %i code and attachment policy",
    async stage => {
      const before = structuredClone(db.records);
      asAgent(stage);
      const routes = caller();
      const list = await routes.list({
        supplierId: 519,
        supplierKey: "supplier:519",
        page: 1,
        pageSize: 12,
      });
      const detail = await routes.get({ id: offerId });
      expect(list.total).toBe(1);
      expect(list.suppliers).toEqual([
        { key: "supplier:519", name: "G Adventures (Sherpa)" },
      ]);
      expect(list.items[0]).toMatchObject({
        id: offerId,
        supplierId: 519,
        sourceType: "supplier",
        bookingCode: null,
      });
      expect(detail).toMatchObject({
        supplierId: 519,
        supplierName: "G Adventures (Sherpa)",
        sourceType: "supplier",
        bookingCode: stage < 2 ? null : "SAVED-CODE",
      });
      if (stage < 2) {
        expect(list.items[0]).not.toHaveProperty("attachments");
        expect(detail).not.toHaveProperty("attachments");
        await expect(routes.attachment(fileRequest())).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(external.readFile).not.toHaveBeenCalled();
      } else {
        expect(detail.attachments).toEqual(db.state.offers[0].attachments);
        expect((await routes.attachment(fileRequest())).mimeType).toBe(
          "image/webp"
        );
        expect(external.readFile).toHaveBeenCalledTimes(1);
      }
      expect(db.records).toEqual(before);
      expect(external.forbidden).not.toHaveBeenCalled();
    }
  );

  it("does not grant resource-only staff imported code or files despite sufficient own supplier stage", async () => {
    asAgent(3);
    external.resource.mockResolvedValue(resource());
    const routes = caller();
    const list = await routes.list({ supplierId: 519 });
    expect(list.total).toBe(1);
    expect(list.items[0]).not.toHaveProperty("attachments");
    const detail = await routes.get({ id: offerId });
    expect(detail.supplierId).toBe(519);
    expect(detail.bookingCode).toBeNull();
    expect(detail).not.toHaveProperty("attachments");
    await expect(routes.attachment(fileRequest())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(external.readFile).not.toHaveBeenCalled();
  });

  it.each([
    "stage",
    "supplier-stage",
    "resource",
    "revoked",
    "inactive",
    "renamed",
    "collision",
    "rebound",
  ])(
    "rechecks qualified identity and current permission after file read: %s",
    async change => {
      asAgent(2);
      external.readFile.mockImplementation(async () => {
        if (change === "stage") db.stages[0].stage = 1;
        if (change === "supplier-stage") db.suppliers[0].credentialStage = 3;
        if (change === "resource")
          external.resource.mockResolvedValue(resource());
        if (change === "revoked") db.actor.isActive = false;
        if (change === "inactive") db.suppliers[0].isActive = 0;
        if (change === "renamed") db.suppliers[0].name = "Unverified supplier";
        if (change === "collision")
          db.suppliers.push({
            ...db.suppliers[0],
            id: 520,
            name: "G Adventures",
          });
        if (change === "rebound") db.suppliers[0].id = 520;
        return bytes;
      });
      const before = structuredClone(db.records);
      await expect(caller().attachment(fileRequest())).rejects.toBeDefined();
      expect(external.readFile).toHaveBeenCalledTimes(1);
      expect(db.records).toEqual(before);
      expect(external.forbidden).not.toHaveBeenCalled();
    }
  );

  it.each(["missing", "duplicate-id", "oversized"])(
    "fails closed for an unverified complete matching directory: %s",
    async change => {
      db.directoryResult =
        change === "missing"
          ? [[{ id: 519, name: "G Adventures (Sherpa)" }], []]
          : change === "duplicate-id"
            ? [
                [
                  ...db.suppliers.map(({ id, name, website }) => ({
                    id,
                    name,
                    website,
                  })),
                  { id: 519, name: "Other", website: null },
                ],
                [],
              ]
            : [
                Array.from({ length: 501 }, (_, i) => ({
                  id: i + 1,
                  name: "G Adventures (Sherpa)",
                  website: null,
                })),
                [],
              ];
      const before = structuredClone(db.records);
      await expect(
        caller().adminOverview({ supplierId: 519 })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await expect(caller().list({ supplierId: 519 })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      await expect(caller().get({ id: offerId })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(external.readFile).not.toHaveBeenCalled();
      expect(db.records).toEqual(before);
    }
  );

  it("preserves saved explicit and manual identities without reading the matching directory", async () => {
    const manual = imported(bytes, { importSourceKey: undefined });
    db.state.offers[0] = manual;
    expect((await caller().adminOverview()).offers[0].supplierId).toBeNull();
    const explicit = imported(bytes, {
      supplierId: 519,
      supplierName: "Saved explicit label",
      sourceType: "supplier",
    });
    db.state.offers[0] = explicit;
    expect((await caller().adminOverview()).offers[0]).toEqual(explicit);
    expect(queryCount("SELECT id, name, publicWebsite")).toBe(0);
  });

  it("retains ordinary unauthenticated and inactive-resource denials", async () => {
    await expect(
      caller(context(null)).list({ supplierId: 519 })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    asAgent(3);
    external.resource.mockResolvedValue(resource(true, false));
    await expect(caller().get({ id: offerId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(external.readFile).not.toHaveBeenCalled();
  });
});
