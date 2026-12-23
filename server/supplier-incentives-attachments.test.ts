import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { COOKIE_NAME } from "../shared/const";
import { router } from "./_core/trpc";
import {
  SUPPLIER_INCENTIVE_MAX_ACTIONS,
  SUPPLIER_INCENTIVE_MAX_BYTES,
  isSupplierIncentiveActive,
  isSupplierIncentiveVisible,
  supplierIncentiveSchema,
} from "../shared/supplier-incentives";

const external = vi.hoisted(() => ({
  getDb: vi.fn(),
  authenticate: vi.fn(),
  verify: vi.fn(),
  resource: vi.fn(),
  route: vi.fn(),
  model: vi.fn(),
  send: vi.fn(),
  objects: new Map<string, Buffer>(),
  forbidden: vi.fn(() => {
    throw new Error("No live provider/driver permitted");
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
vi.mock("./_core/llm", () => ({ invokeLLM: external.model }));
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = external.send;
  },
  PutObjectCommand: class {
    constructor(public input: any) {}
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
import {
  createSupplierIncentivesStore,
  SUPPLIER_INCENTIVES_NAMESPACE,
} from "./supplier-incentives";
import { createSupplierIncentivesRouter } from "./supplier-incentives-router";
import { decryptPrivateStoragePayload } from "./storage";
import sharp from "sharp";

const dialect = new MySqlDialect();
type Row = Record<string, any>;
const baseActor = () => ({
  id: 12,
  role: "admin",
  name: "Synthetic Admin",
  email: "admin@example.test",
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
const resource = (permission = true, active = true) => ({
  managed: true,
  active,
  owner: { id: 99, name: "Never borrow stage" },
  membership: { permissions: { resourceAccess: permission } },
});
const draft = (overrides: Row = {}) => ({
  supplierId: null,
  supplierName: "Synthetic Hotel Group",
  sourceType: "hotel_group",
  offerType: "agent_rate",
  title: "Synthetic rate",
  details: "Offer details",
  destinations: ["France"],
  bookingFrom: null,
  bookingUntil: null,
  travelFrom: null,
  travelUntil: null,
  eligibility: "Independent agents",
  accessInstructions:
    "Published access instructions; existing login controls apply.",
  bookingCode: "OFFER-CODE",
  accessUrl: "https://example.test/rates",
  contactName: null,
  contactEmail: null,
  sustainabilityRating: null,
  status: "draft",
  ...overrides,
});
const saveInput = (overrides: Row = {}) => ({
  expectedRevision: 0,
  offerId: null,
  offer: draft(),
  ...overrides,
});
class FakeSqlDb {
  records = new Map<string, Row>([
    [
      "unrelated-dataset",
      {
        datasetId: "unrelated-dataset",
        state: { evidence: "unchanged", subscriptions: [123], bookings: [456] },
      },
    ],
  ]);
  actor: Row = baseActor();
  suppliers: Row[] = [
    {
      id: 7,
      name: "Current Supplier",
      isActive: 1,
      credentialStage: 2,
      loginPassword: "MUST-NOT-SELECT",
      adminNotes: "MUST-NOT-SELECT",
    },
  ];
  stages: Row[] = [];
  statements: { sql: string; params: unknown[]; transaction: boolean }[] = [];
  writes = 0;
  failRead = false;
  failWrite = false;
  casFails = false;
  malformed = false;
  flatResults = false;
  afterRead?: () => void;
  afterWrite?: () => void;
  afterUserLock?: () => void;
  tail: Promise<unknown> = Promise.resolve();
  get row() {
    return this.records.get(SUPPLIER_INCENTIVES_NAMESPACE) ?? null;
  }
  set row(value: Row | null) {
    if (value) this.records.set(SUPPLIER_INCENTIVES_NAMESPACE, value);
    else this.records.delete(SUPPLIER_INCENTIVES_NAMESPACE);
  }
  response(values: Row[]) {
    return this.flatResults ? values : [values, []];
  }
  async execute(statement: any) {
    return this.query(statement, this.records, false);
  }
  async query(statement: any, records: Map<string, Row>, transaction: boolean) {
    const query = dialect.sqlToQuery(statement);
    this.statements.push({ ...query, transaction });
    if (/^SELECT/.test(query.sql)) {
      if (this.failRead)
        throw new Error("secret database failure should not leak");
      if (this.malformed) return [{ affectedRows: 1 }];
      if (/^SELECT datasetId/.test(query.sql)) {
        expect(query.params).toContain(SUPPLIER_INCENTIVES_NAMESPACE);
        expect(query.sql).toContain("OCTET_LENGTH");
        const row = records.get(String(query.params[1]));
        const result = row
          ? [
              {
                ...structuredClone(row),
                stateBytes:
                  row.stateBytes ??
                  Buffer.byteLength(
                    typeof row.state === "string"
                      ? row.state
                      : JSON.stringify(row.state)
                  ),
              },
            ]
          : [];
        this.afterRead?.();
        return this.response(result);
      }
      if (/^SELECT id, name, publicWebsite AS website/.test(query.sql)) {
        expect(query.sql).toBe(
          "SELECT id, name, publicWebsite AS website FROM suppliers WHERE isActive = 1 ORDER BY id LIMIT 501"
        );
        expect(query.params).toEqual([]);
        return this.response(
          this.suppliers
            .filter(s => s.isActive === 1)
            .sort((a, b) => a.id - b.id)
            .map(s => ({ id: s.id, name: s.name, website: s.website ?? null }))
        );
      }
      if (/^SELECT id, name/.test(query.sql)) {
        expect(query.sql).toMatch(
          /^SELECT id, name, isActive, credentialStage FROM suppliers/
        );
        expect(query.sql).not.toMatch(
          /password|adminNotes|\bcredentials\b|loginRequest/i
        );
        const ids = query.params.slice(0, -1);
        return this.response(
          this.suppliers
            .filter(s => ids.includes(s.id))
            .sort((a, b) => a.id - b.id)
            .map(s => ({
              id: s.id,
              name: s.name,
              isActive: s.isActive,
              credentialStage: s.credentialStage,
            }))
        );
      }
      if (/^SELECT id, role/.test(query.sql)) {
        expect(transaction).toBe(true);
        expect(query.sql).toContain("FOR UPDATE");
        this.afterUserLock?.();
        return this.response(
          this.actor.id === query.params[0]
            ? [
                {
                  ...this.actor,
                  isActive: this.actor.isActive ? 1 : 0,
                  mustChangePassword: this.actor.mustChangePassword ? 1 : 0,
                },
              ]
            : []
        );
      }
      if (/^SELECT stage/.test(query.sql)) {
        expect(query.sql).toMatch(/^SELECT stage FROM agent_supplier_stages/);
        return this.response(
          this.stages
            .filter(s => s.userId === query.params[0])
            .map(s => ({ stage: s.stage }))
        );
      }
      throw new Error(`Unexpected read SQL ${query.sql}`);
    }
    expect(transaction).toBe(true);
    if (this.failWrite) throw new Error("secret synthetic write error");
    if (/^INSERT IGNORE/.test(query.sql)) {
      expect(query.params[0]).toBe(SUPPLIER_INCENTIVES_NAMESPACE);
      if (this.casFails || records.has(String(query.params[0])))
        return [{ affectedRows: 0 }];
      records.set(String(query.params[0]), {
        datasetId: query.params[0],
        mode: "live",
        ownerUserId: 0,
        stateVersion: query.params[1],
        state: JSON.parse(String(query.params[2])),
        updatedAt: query.params[3],
      });
    } else if (/^UPDATE management_hq_datasets/.test(query.sql)) {
      const row = records.get(String(query.params[3]));
      expect(query.params[3]).toBe(SUPPLIER_INCENTIVES_NAMESPACE);
      expect(query.sql).toContain(
        "mode = 'live' AND ownerUserId = 0 AND stateVersion = ?"
      );
      if (
        this.casFails ||
        !row ||
        row.mode !== "live" ||
        row.ownerUserId !== 0 ||
        row.stateVersion !== query.params[4]
      )
        return [{ affectedRows: 0 }];
      records.set(String(query.params[3]), {
        ...row,
        stateVersion: query.params[0],
        state: JSON.parse(String(query.params[1])),
        updatedAt: query.params[2],
      });
    } else throw new Error(`Unexpected write SQL ${query.sql}`);
    this.writes++;
    this.afterWrite?.();
    return [{ affectedRows: 1 }];
  }
  async transaction<T>(fn: (tx: any) => Promise<T>, options: any): Promise<T> {
    expect(options).toEqual({ isolationLevel: "read committed" });
    const run = this.tail.then(async () => {
      const records = structuredClone(this.records);
      const result = await fn({
        execute: (statement: any) => this.query(statement, records, true),
      });
      this.records = records;
      return result;
    });
    this.tail = run.catch(() => {});
    return run;
  }
}
let db: FakeSqlDb;
let clock: Date;
const store = () =>
  createSupplierIncentivesStore({ getDb: async () => db, now: () => clock });
const authority = async () => structuredClone(db.actor) as any;
const context = (user: Row | null = db.actor) =>
  ({
    user: structuredClone(user),
    req: { headers: { cookie: `${COOKIE_NAME}=synthetic-session` } },
    res: { setHeader: vi.fn() },
  }) as any;
const caller = (ctx = context(), deps: Row = {}) =>
  router({
    supplierIncentives: createSupplierIncentivesRouter({
      now: () => clock,
      ...deps,
    }),
  }).createCaller(ctx).supplierIncentives;
const publish = (offer: Row = draft({ status: "published" })) =>
  store().save(
    saveInput({ expectedRevision: db.row?.stateVersion ?? 0, offer }),
    authority
  );
beforeEach(() => {
  vi.clearAllMocks();
  external.send.mockReset();
  external.model.mockReset();
  external.objects.clear();
  process.env.JWT_SECRET =
    "offline-synthetic-test-secret-not-a-real-credential";
  process.env.S3_ENDPOINT = "https://offline.invalid";
  process.env.S3_ACCESS_KEY_ID = "offline";
  process.env.S3_SECRET_ACCESS_KEY = "offline";
  process.env.S3_BUCKET = "offline";
  external.send.mockImplementation(async (command: any) => {
    const key = command.input.Key;
    if (command.input.Body) {
      external.objects.set(key, Buffer.from(command.input.Body));
      expect(command.input.ContentType).toBe("application/octet-stream");
      expect(command.input.CacheControl).toBe("no-store");
      return {};
    }
    const bytes = external.objects.get(key);
    if (!bytes)
      throw Object.assign(new Error("missing"), { name: "NoSuchKey" });
    return {
      ContentLength: bytes.length,
      Body: (async function* () {
        yield bytes;
      })(),
    };
  });
  db = new FakeSqlDb();
  clock = new Date("2026-12-23T12:00:00.000Z");
  external.getDb.mockImplementation(async () => db);
  external.authenticate.mockImplementation(async () =>
    structuredClone(db.actor)
  );
  external.verify.mockResolvedValue({ openId: "synthetic", mfaVerified: true });
  external.resource.mockResolvedValue(ordinary());
  external.route.mockResolvedValue(undefined);
});

const validFile = async () => ({
  fileName: "flyer.png",
  mimeType: "image/png" as const,
  base64: (
    await sharp({
      create: { width: 10, height: 10, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer()
  ).toString("base64"),
});
const upload = async (
  offerId: string,
  expectedRevision = db.row!.stateVersion
) =>
  caller().uploadAttachment({
    offerId,
    expectedRevision,
    file: await validFile(),
  });
const withAttachment = async (overrides: Row = {}) => {
  const first = await publish(draft({ status: "published", ...overrides }));
  const result = await upload(first.offer.id);
  return { ...result, attachmentId: result.offer.attachments![0].id };
};
const asAgent = (stageValue = 1) => {
  db.actor = { ...baseActor(), role: "agent" };
  db.stages = [{ userId: 12, stage: stageValue }];
};
const link = {
  supplierId: 7,
  supplierName: "forged",
  sourceType: "supplier",
  offerType: "incentive",
};

describe("actual attachment store and protected RPC transactions", () => {
  it("uses immutable UUID keys and real encrypted private storage with key-free metadata and append-only audit", async () => {
    const first = await publish();
    expect(first.offer).not.toHaveProperty("attachments");
    const originalHistory = structuredClone(db.row!.state.history);
    const result = await upload(first.offer.id);
    const attachment = result.offer.attachments![0],
      key = `private/supplier-incentives/${first.offer.id}/${attachment.id}`;
    expect(Object.keys(attachment).sort()).toEqual([
      "fileName",
      "fileSize",
      "id",
      "mimeType",
      "uploadedAt",
    ]);
    expect(result.revision).toBe(2);
    expect(external.objects.size).toBe(1);
    const ciphertext = external.objects.get(key)!;
    expect(
      ciphertext.equals(Buffer.from((await validFile()).base64, "base64"))
    ).toBe(false);
    expect(decryptPrivateStoragePayload(ciphertext)).toEqual(
      Buffer.from((await validFile()).base64, "base64")
    );
    expect(JSON.stringify(db.row!.state)).not.toMatch(
      /base64|private\/supplier|\"key\"/
    );
    expect(db.row!.state.history.slice(0, 1)).toEqual(originalHistory);
    expect(db.row!.state.history.at(-1)).toMatchObject({
      action: "attachment_added",
      actorId: 12,
      offerId: first.offer.id,
    });
    expect(db.statements.at(-1)!.sql).toContain("FROM users");
    expect(db.statements.at(-1)!.sql).toContain("FOR UPDATE");
    const next = await upload(first.offer.id);
    expect(next.offer.attachments![1].id).not.toBe(attachment.id);
    expect(external.objects.size).toBe(2);
  });
  it("ordinary edits preserve metadata and old records remain unbackfilled", async () => {
    const old = await publish();
    const oldEdit = await caller().save(
      saveInput({ expectedRevision: 1, offerId: old.offer.id })
    );
    expect(oldEdit.offer).not.toHaveProperty("attachments");
    const attached = await upload(old.offer.id);
    const edited = await caller().save(
      saveInput({
        expectedRevision: 3,
        offerId: old.offer.id,
        offer: draft({ title: "Edited" }),
      })
    );
    expect(edited.offer.attachments).toEqual(attached.offer.attachments);
    expect(external.objects.size).toBe(1);
  });
  it("detaches metadata only with exact revision and audit, preserving ciphertext and blocking replay", async () => {
    const item = await withAttachment(),
      history = structuredClone(db.row!.state.history);
    await expect(
      caller().removeAttachment({
        offerId: item.offer.id,
        attachmentId: item.attachmentId,
        expectedRevision: 1,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const result = await caller().removeAttachment({
      offerId: item.offer.id,
      attachmentId: item.attachmentId,
      expectedRevision: 2,
    });
    expect(result.offer.attachments).toEqual([]);
    expect(result.revision).toBe(3);
    expect(external.objects.size).toBe(1);
    expect(db.row!.state.history.slice(0, 2)).toEqual(history);
    expect(db.row!.state.history.at(-1).action).toBe("attachment_removed");
    await expect(
      caller().removeAttachment({
        offerId: item.offer.id,
        attachmentId: item.attachmentId,
        expectedRevision: 3,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller().attachment({
        offerId: item.offer.id,
        attachmentId: item.attachmentId,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it.each(["stale", "missing", "archived", "inactive", "full", "historyfull"])(
    "preflights %s without uploading",
    async kind => {
      const first = await publish(draft(link));
      let expectedRevision = 1,
        offerId = first.offer.id;
      if (kind === "stale") expectedRevision = 0;
      if (kind === "missing") offerId = "00000000-0000-4000-8000-000000000099";
      if (kind === "archived") {
        await caller().archive({ id: offerId, expectedRevision: 1 });
        expectedRevision = 2;
      }
      if (kind === "inactive") db.suppliers[0].isActive = 0;
      if (kind === "full") {
        for (let n = 0; n < 5; n++) await upload(offerId);
        expectedRevision = 6;
        external.send.mockClear();
      }
      if (kind === "historyfull") {
        const state = db.row!.state;
        for (let n = 1; n < SUPPLIER_INCENTIVE_MAX_ACTIONS; n++)
          state.history.push({
            ...state.history[0],
            id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
            action: "updated",
          });
        state.revision = SUPPLIER_INCENTIVE_MAX_ACTIONS;
        db.row!.stateVersion = state.revision;
        expectedRevision = state.revision;
      }
      await expect(upload(offerId, expectedRevision)).rejects.toMatchObject({
        code:
          kind === "missing"
            ? "NOT_FOUND"
            : ["stale", "archived"].includes(kind)
              ? "CONFLICT"
              : "PRECONDITION_FAILED",
      });
      expect(external.send).not.toHaveBeenCalled();
    }
  );
  it("rejects invalid file bytes and untrusted DTO keys before storage", async () => {
    const first = await publish(),
      file = await validFile();
    for (const malformed of [
      { ...file, base64: Buffer.from("fake PNG").toString("base64") },
      { ...file, key: "attacker-key" },
    ])
      await expect(
        caller().uploadAttachment({
          offerId: first.offer.id,
          expectedRevision: 1,
          file: malformed,
        } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(external.send).not.toHaveBeenCalled();
    expect(db.row!.stateVersion).toBe(1);
  });
  it.each(["revision", "authority", "supplier", "cas"])(
    "post-storage %s failure leaves orphan ciphertext only, never metadata or retry",
    async kind => {
      const first = await publish(draft(link)),
        before = structuredClone(db.row!.state);
      const send = external.send.getMockImplementation()!;
      external.send.mockImplementation(async (...args: any[]) => {
        const result = await send(...args);
        if (args[0].input.Body) {
          if (kind === "revision")
            await store().save(
              saveInput({
                offerId: first.offer.id,
                expectedRevision: 1,
                offer: draft(link),
              }),
              authority
            );
          if (kind === "authority") db.actor.isActive = false;
          if (kind === "supplier") db.suppliers[0].isActive = 0;
          if (kind === "cas") db.casFails = true;
        }
        return result;
      });
      await expect(upload(first.offer.id, 1)).rejects.toMatchObject({
        code:
          kind === "authority"
            ? "FORBIDDEN"
            : kind === "supplier"
              ? "PRECONDITION_FAILED"
              : "CONFLICT",
      });
      expect(external.objects.size).toBe(1);
      expect(db.row!.state.offers[0]).not.toHaveProperty("attachments");
      expect(
        db.row!.state.history.filter(
          (a: Row) => a.action === "attachment_added"
        )
      ).toEqual([]);
      if (kind !== "revision") expect(db.row!.state).toEqual(before);
      expect(external.send).toHaveBeenCalledTimes(1);
    }
  );
  it("uncertain R2 success is not retried or committed", async () => {
    const first = await publish(),
      send = external.send.getMockImplementation()!;
    external.send.mockImplementation(async (...args: any[]) => {
      await send(...args);
      throw new Error("secret provider timeout");
    });
    await expect(upload(first.offer.id)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Incentives storage is unavailable. No offers have been changed.",
    });
    expect(external.objects.size).toBe(1);
    expect(db.row!.stateVersion).toBe(1);
    expect(external.send).toHaveBeenCalledTimes(1);
  });
  it.each(["upload", "remove"])(
    "%s rolls back under the existing final authority row lock",
    async action => {
      const item = await withAttachment(),
        before = structuredClone(db.row!.state);
      db.afterUserLock = () => {
        db.actor.isActive = false;
      };
      await expect(
        action === "upload"
          ? upload(item.offer.id)
          : caller().removeAttachment({
              offerId: item.offer.id,
              attachmentId: item.attachmentId,
              expectedRevision: 2,
            })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(db.row!.state).toEqual(before);
      expect(db.statements.at(-1)!.sql).toContain("FROM users");
    }
  );
  it("locks linked suppliers on attachment mutation and forbids archived modifications", async () => {
    const item = await withAttachment(link);
    expect(
      db.statements.some(
        q =>
          q.transaction &&
          q.sql.includes("FROM suppliers") &&
          q.sql.includes("FOR UPDATE")
      )
    ).toBe(true);
    await caller().archive({ id: item.offer.id, expectedRevision: 2 });
    await expect(upload(item.offer.id)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      caller().removeAttachment({
        offerId: item.offer.id,
        attachmentId: item.attachmentId,
        expectedRevision: 3,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("requires genuine human full admin, including non-impersonation", async () => {
    const first = await publish();
    external.verify.mockResolvedValue({
      impersonatedBy: 9,
      supportImpersonation: {},
    });
    await expect(upload(first.offer.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(external.send).not.toHaveBeenCalled();
    external.verify.mockResolvedValue({ openId: "synthetic" });
    asAgent(3);
    await expect(upload(first.offer.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("actual bounded private attachment read and visibility", () => {
  it("returns only decrypted file fields to fresh draft admin with private/no-store", async () => {
    const item = await withAttachment({ status: "draft" }),
      ctx = context();
    const result = await caller(ctx).attachment({
      offerId: item.offer.id,
      attachmentId: item.attachmentId,
    });
    expect(result).toEqual(await validFile());
    expect(Object.keys(result).sort()).toEqual([
      "base64",
      "fileName",
      "mimeType",
    ]);
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store"
    );
  });
  it.each([1, 2, 3])(
    "stage %i controls full flyer and metadata even without booking code",
    async ownStage => {
      const item = await withAttachment({ ...link, bookingCode: null });
      asAgent(ownStage);
      const list = await caller().list({}),
        detail = await caller().get({ id: item.offer.id });
      if (ownStage < 2) {
        expect(list.items[0]).not.toHaveProperty("attachments");
        expect(detail).not.toHaveProperty("attachments");
        external.send.mockClear();
        await expect(
          caller().attachment({
            offerId: item.offer.id,
            attachmentId: item.attachmentId,
          })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(external.send).not.toHaveBeenCalled();
      } else {
        expect(list.items[0].attachments).toHaveLength(1);
        expect(detail.attachments).toHaveLength(1);
        expect(
          await caller().attachment({
            offerId: item.offer.id,
            attachmentId: item.attachmentId,
          })
        ).toEqual(await validFile());
      }
    }
  );
  it("resource-only staff see no metadata or raw files and never borrow owner stage", async () => {
    const item = await withAttachment({ bookingCode: null });
    asAgent(3);
    external.resource.mockResolvedValue(resource());
    expect((await caller().list({})).items[0]).not.toHaveProperty(
      "attachments"
    );
    expect(await caller().get({ id: item.offer.id })).not.toHaveProperty(
      "attachments"
    );
    external.send.mockClear();
    await expect(
      caller().attachment({
        offerId: item.offer.id,
        attachmentId: item.attachmentId,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(external.send).not.toHaveBeenCalled();
  });
  it.each(["draft", "archived", "expired", "inactive", "deleted"])(
    "ordinary reader cannot access %s flyer",
    async state => {
      const item = await withAttachment(link);
      if (state === "draft") db.row!.state.offers[0].status = "draft";
      if (state === "archived")
        await caller().archive({ id: item.offer.id, expectedRevision: 2 });
      if (state === "expired")
        db.row!.state.offers[0].bookingUntil = "2026-12-22";
      if (state === "inactive") db.suppliers[0].isActive = 0;
      if (state === "deleted") db.suppliers = [];
      asAgent(3);
      external.send.mockClear();
      await expect(
        caller().attachment({
          offerId: item.offer.id,
          attachmentId: item.attachmentId,
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(external.send).not.toHaveBeenCalled();
    }
  );
  it("ordinary reader can access published upcoming flyer without activating booking window", async () => {
    const item = await withAttachment({
      ...link,
      bookingFrom: "2026-12-24",
      bookingUntil: "2027-01-02",
    });
    const before = structuredClone(db.records);
    const writes = db.writes;
    asAgent(2);
    external.send.mockClear();
    const ctx = context();
    const routes = caller(ctx);
    const list = await routes.list({ supplierId: 7 });
    const detail = await routes.get({ id: item.offer.id });
    expect(list).toMatchObject({ total: 1, totalPages: 1 });
    expect(list.items[0]).toMatchObject({
      id: item.offer.id,
      bookingCode: null,
      attachments: item.offer.attachments,
    });
    expect(detail).toMatchObject({
      id: item.offer.id,
      bookingFrom: "2026-12-24",
      bookingUntil: "2027-01-02",
      status: "published",
      attachments: item.offer.attachments,
    });
    expect(isSupplierIncentiveVisible(detail, list.asOf)).toBe(true);
    expect(isSupplierIncentiveActive(detail, list.asOf)).toBe(false);
    const file = await routes.attachment({
      offerId: item.offer.id,
      attachmentId: item.attachmentId,
    });
    expect(file).toEqual(await validFile());
    expect(Object.keys(file).sort()).toEqual([
      "base64",
      "fileName",
      "mimeType",
    ]);
    expect(external.send).toHaveBeenCalledTimes(1);
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store"
    );
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(writes);
    expect(external.model).not.toHaveBeenCalled();
    expect(external.forbidden).not.toHaveBeenCalled();
  });
  it.each([
    "stage",
    "resource",
    "resource-denied",
    "resource-inactive",
    "unauthenticated",
    "revoked",
    "inactive-supplier",
    "deleted-supplier",
  ])(
    "upcoming visibility never bypasses %s private attachment authority",
    async guard => {
      const item = await withAttachment({ ...link, bookingFrom: "2026-12-24" });
      asAgent(2);
      db.stages.push({ userId: 99, stage: 3 });
      if (guard === "stage") db.stages[0].stage = 1;
      if (guard === "resource") external.resource.mockResolvedValue(resource());
      if (guard === "resource-denied")
        external.resource.mockResolvedValue(resource(false));
      if (guard === "resource-inactive")
        external.resource.mockResolvedValue(resource(true, false));
      if (guard === "revoked") db.actor.isActive = false;
      if (guard === "inactive-supplier") db.suppliers[0].isActive = 0;
      if (guard === "deleted-supplier") db.suppliers = [];
      const before = structuredClone(db.records);
      const writes = db.writes;
      external.send.mockClear();
      const routes = caller(
        guard === "unauthenticated" ? context(null) : context()
      );
      if (["stage", "resource"].includes(guard)) {
        const list = await routes.list({});
        expect(list.total).toBe(1);
        expect(list.items[0]).not.toHaveProperty("attachments");
        const detail = await routes.get({ id: item.offer.id });
        expect(detail).not.toHaveProperty("attachments");
        expect(detail.bookingCode).toBeNull();
      }
      await expect(
        routes.attachment({
          offerId: item.offer.id,
          attachmentId: item.attachmentId,
        })
      ).rejects.toMatchObject({
        code:
          guard === "unauthenticated"
            ? "UNAUTHORIZED"
            : guard.endsWith("supplier")
              ? "NOT_FOUND"
              : "FORBIDDEN",
      });
      expect(external.send).not.toHaveBeenCalled();
      expect(db.records).toEqual(before);
      expect(db.writes).toBe(writes);
    }
  );
  it("current and upcoming flyers share inclusive London expiry through BST midnight", async () => {
    clock = new Date("2026-06-30T22:59:59Z");
    const current = await withAttachment({
      ...link,
      bookingFrom: "2026-06-01",
      bookingUntil: "2026-06-30",
    });
    const upcoming = await withAttachment({
      ...link,
      bookingFrom: "2026-07-02",
      bookingUntil: "2026-07-03",
    });
    asAgent(2);
    const routes = caller();
    expect(
      await routes.attachment({
        offerId: current.offer.id,
        attachmentId: current.attachmentId,
      })
    ).toEqual(await validFile());
    expect(
      await routes.attachment({
        offerId: upcoming.offer.id,
        attachmentId: upcoming.attachmentId,
      })
    ).toEqual(await validFile());
    clock = new Date("2026-06-30T23:00:00Z");
    external.send.mockClear();
    await expect(
      routes.attachment({
        offerId: current.offer.id,
        attachmentId: current.attachmentId,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(external.send).not.toHaveBeenCalled();
    expect(
      await routes.attachment({
        offerId: upcoming.offer.id,
        attachmentId: upcoming.attachmentId,
      })
    ).toEqual(await validFile());
    expect((await routes.list({})).items.map(offer => offer.id)).toEqual([
      upcoming.offer.id,
    ]);
  });
  it("rechecks expiry after reading an originally upcoming flyer", async () => {
    const item = await withAttachment({
      ...link,
      bookingFrom: "2026-12-24",
      bookingUntil: "2026-12-24",
    });
    asAgent(2);
    const send = external.send.getMockImplementation()!;
    external.send.mockImplementation(async (...args: any[]) => {
      const result = await send(...args);
      if (!args[0].input.Body) clock = new Date("2026-12-25T00:00:00Z");
      return result;
    });
    await expect(
      caller().attachment({
        offerId: item.offer.id,
        attachmentId: item.attachmentId,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it.each([
    "revoked",
    "resource",
    "stage",
    "supplierstage",
    "inactive",
    "draft",
    "archive",
    "binding",
    "detached",
    "midnight",
  ])("post-read %s change prevents plaintext return", async change => {
    const item = await withAttachment({ ...link, bookingUntil: "2026-12-23" });
    asAgent(3);
    const send = external.send.getMockImplementation()!;
    external.send.mockImplementation(async (...args: any[]) => {
      const result = await send(...args);
      if (!args[0].input.Body) {
        if (change === "revoked") db.actor.isActive = false;
        if (change === "resource")
          external.resource.mockResolvedValue(resource());
        if (change === "stage") db.stages[0].stage = 1;
        if (change === "supplierstage") {
          db.stages[0].stage = 2;
          db.suppliers[0].credentialStage = 3;
        }
        if (change === "inactive") db.suppliers[0].isActive = 0;
        if (change === "draft") db.row!.state.offers[0].status = "draft";
        if (change === "archive") {
          db.row!.state.offers[0].status = "archived";
          db.row!.state.history.at(-1).action = "archived";
        }
        if (change === "binding") {
          db.row!.state.offers[0].supplierId = null;
          db.row!.state.offers[0].sourceType = "hotel_group";
          db.row!.state.offers[0].offerType = "agent_rate";
        }
        if (change === "detached") db.row!.state.offers[0].attachments = [];
        if (change === "midnight") clock = new Date("2026-12-24T00:00:00Z");
      }
      return result;
    });
    await expect(
      caller().attachment({
        offerId: item.offer.id,
        attachmentId: item.attachmentId,
      })
    ).rejects.toBeDefined();
  });
  it.each(["oversize", "bad-envelope", "bad-size", "mime"])(
    "rejects %s content through real bounded read/decrypt/validator",
    async kind => {
      const item = await withAttachment(),
        key = `private/supplier-incentives/${item.offer.id}/${item.attachmentId}`;
      if (kind === "oversize")
        external.objects.set(key, Buffer.alloc(5 * 1024 * 1024 + 65));
      if (kind === "bad-envelope")
        external.objects.set(key, Buffer.from("not encrypted"));
      if (kind === "bad-size")
        db.row!.state.offers[0].attachments[0].fileSize++;
      if (kind === "mime") {
        db.row!.state.offers[0].attachments[0].mimeType = "image/jpeg";
        db.row!.state.offers[0].attachments[0].fileName = "flyer.jpg";
      }
      await expect(
        caller().attachment({
          offerId: item.offer.id,
          attachmentId: item.attachmentId,
        })
      ).rejects.toBeDefined();
    }
  );
});

const modelProposal = () => ({
  drafts: [
    {
      offer: {
        offerType: "incentive",
        title: "Prepared only",
        details: "No writes",
        destinations: [],
        bookingFrom: null,
        bookingUntil: null,
        travelFrom: null,
        travelUntil: null,
        eligibility: "Agents",
        accessInstructions: "Review",
        bookingCode: null,
        accessUrl: null,
        contactName: null,
        contactEmail: null,
        sustainabilityRating: null,
      },
      warnings: [],
    },
  ],
  warnings: [],
});
const importInput = () => ({
  source: {
    supplierId: 7,
    supplierName: "Forged name",
    sourceType: "supplier" as const,
  },
  text: "Source offer text",
  files: [],
});
const completion = () => ({
  choices: [
    {
      message: { content: JSON.stringify(modelProposal()) },
      finish_reason: "stop",
    },
  ],
});
describe("actual prepareDrafts and communityPreview routes", () => {
  it("prepares validated drafts with current supplier name without DB or storage mutation", async () => {
    external.model.mockResolvedValue(completion());
    const before = structuredClone(db.records),
      result = await caller().prepareDrafts(importInput());
    expect(result.drafts[0].offer).toMatchObject({
      supplierId: 7,
      supplierName: "Current Supplier",
      status: "draft",
    });
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(0);
    expect(external.send).not.toHaveBeenCalled();
    expect(JSON.stringify(external.model.mock.calls[0][0])).toContain(
      "Current Supplier"
    );
    expect(JSON.stringify(external.model.mock.calls[0][0])).not.toContain(
      "Forged name"
    );
  });
  it.each(["revoked", "renamed", "inactive", "deleted"])(
    "rejects %s after async model work without writes",
    async change => {
      external.model.mockImplementation(async () => {
        if (change === "revoked") db.actor.isActive = false;
        if (change === "renamed") db.suppliers[0].name = "Changed";
        if (change === "inactive") db.suppliers[0].isActive = 0;
        if (change === "deleted") db.suppliers = [];
        return completion();
      });
      await expect(caller().prepareDrafts(importInput())).rejects.toBeDefined();
      expect(db.writes).toBe(0);
      expect(external.send).not.toHaveBeenCalled();
    }
  );
  it("refuses unauthorized or unavailable sources before model invocation", async () => {
    db.suppliers[0].isActive = 0;
    await expect(caller().prepareDrafts(importInput())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(external.model).not.toHaveBeenCalled();
    db.suppliers[0].isActive = 1;
    asAgent(3);
    await expect(caller().prepareDrafts(importInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(external.model).not.toHaveBeenCalled();
  });
  it("community preview is minimal escaped synopsis and relative UUID link without private terms", async () => {
    const item = await withAttachment({
      ...link,
      title: "R&D 'promotion'",
      offerType: "customer_promotion",
      details: "SECRET_DETAILS",
      eligibility: "SECRET_ELIGIBILITY",
      accessInstructions: "SECRET_ACCESS",
      bookingCode: "SECRET_CODE",
      contactName: "SECRET_CONTACT",
      contactEmail: "secret@example.test",
    });
    const writes = db.writes,
      result = await caller().communityPreview({ id: item.offer.id });
    expect(result.category).toBe("supplier_news_deals");
    expect(result.supplierPostType).toBe("deal");
    expect(result.bodyHtml).toContain("R&amp;D &#39;promotion&#39;");
    expect(result.bodyHtml).toContain("Customer promotion");
    expect(result.bodyHtml).toContain(`/incentives?offerId=${item.offer.id}`);
    expect(JSON.stringify(result)).not.toMatch(
      /SECRET_|secret@example|flyer|base64|private\/|attachment/
    );
    expect(db.writes).toBe(writes);
  });
  it("community synopsis omits raw email and private URLs pasted into title/name", async () => {
    const first = await publish(
      draft({
        status: "published",
        title:
          "Sale contact@example.test https://private.example.test/file?token=secret",
      })
    );
    const result = await caller().communityPreview({ id: first.offer.id });
    expect(JSON.stringify(result)).not.toMatch(
      /contact@example|private\.example|token=secret/
    );
    expect(result.bodyHtml).toContain("[email omitted]");
    expect(result.bodyHtml).toContain("[link omitted]");
  });
  it.each(["FLYVS25", "PEAKS[25]+"])(
    "community synopsis omits protected code %s repeated in title and current supplier name",
    async bookingCode => {
      const first = await publish(
        draft({
          ...link,
          status: "published",
          bookingCode,
          title: `Extra £25 with ${bookingCode.toLowerCase()}`,
        })
      );
      db.suppliers[0].name = `Current Supplier ${bookingCode}`;
      const writes = db.writes;
      const result = await caller().communityPreview({ id: first.offer.id });
      expect(JSON.stringify(result).toLowerCase()).not.toContain(
        bookingCode.toLowerCase()
      );
      expect(result.title).toBe(
        "Current Supplier [code omitted]: Extra £25 with [code omitted]"
      );
      expect(result.title).toContain("[code omitted]");
      expect(result.bodyHtml).toContain("[code omitted]");
      expect(result.bodyHtml).toContain(
        `/incentives?offerId=${first.offer.id}`
      );
      expect(db.writes).toBe(writes);
    }
  );
  it("concurrent attachment uploads commit once and leave the losing ciphertext inaccessible", async () => {
    const first = await publish();
    const file = await validFile();
    const send = external.send.getMockImplementation()!;
    let putArrivals = 0;
    let releaseUploads!: () => void;
    const bothUploads = new Promise<void>(resolve => {
      releaseUploads = resolve;
    });
    // Exercise the post-upload CAS race, not image-generation scheduling: both
    // external puts must arrive before either caller can commit its metadata.
    external.send.mockImplementation(async (command: any) => {
      if (command.input.Body) {
        putArrivals++;
        if (putArrivals === 2) releaseUploads();
        await bothUploads;
      }
      return send(command);
    });
    const results = await Promise.allSettled([
      caller().uploadAttachment({
        offerId: first.offer.id,
        expectedRevision: 1,
        file,
      }),
      caller().uploadAttachment({
        offerId: first.offer.id,
        expectedRevision: 1,
        file,
      }),
    ]);
    expect(putArrivals).toBe(2);
    expect(
      results.filter(result => result.status === "fulfilled")
    ).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(
      1
    );
    expect(db.row!.stateVersion).toBe(2);
    expect(db.row!.state.offers[0].attachments).toHaveLength(1);
    expect(external.objects.size).toBe(2);
    expect(db.row!.state.history.map((entry: Row) => entry.action)).toEqual([
      "created",
      "attachment_added",
    ]);
  });
  it.each(["draft", "archived"])(
    "community preview rejects %s offer",
    async status => {
      const first = await publish(draft({ status: "draft" }));
      if (status === "archived")
        await caller().archive({ id: first.offer.id, expectedRevision: 1 });
      await expect(
        caller().communityPreview({ id: first.offer.id })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  );
  it("community preview rechecks fresh full human authority before return", async () => {
    const first = await publish();
    db.afterRead = () => {
      db.actor.isActive = false;
    };
    await expect(
      caller().communityPreview({ id: first.offer.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

// A synthetic pre-existing published import, including saved encrypted artwork.
// Identity projection must never persist changes to this original catalogue.
const importedAttachment = async () => {
  db.suppliers[0].name = "G Adventures";
  const item = await withAttachment({
    supplierName: "GAdventures",
    sourceType: "external_provider",
  });
  db.row!.state.offers[0].importSourceKey = "a".repeat(64);
  return item;
};
const matchingQueries = () =>
  db.statements.filter(q => q.sql.startsWith("SELECT id, name, publicWebsite"));
const linkedQueries = () =>
  db.statements.filter(q => q.sql.startsWith("SELECT id, name, isActive"));

describe("existing published spreadsheet imports use one read-only effective supplier identity", () => {
  it("projects admin overview before supplier filtering and community synopsis without changing any saved evidence", async () => {
    const item = await importedAttachment();
    const before = structuredClone(db.records),
      writes = db.writes;
    db.statements = [];
    const all = await caller().adminOverview();
    const selected = await caller().adminOverview({ supplierId: 7 });
    expect(all).toEqual(selected);
    expect(selected.offers[0]).toEqual({
      ...db.row!.state.offers[0],
      supplierId: 7,
      supplierName: "G Adventures",
      sourceType: "supplier",
    });
    expect(selected.revision).toBe(2);
    expect(selected.history).toEqual(db.row!.state.history);
    const preview = await caller().communityPreview({ id: item.offer.id });
    expect(preview.title).toBe("G Adventures: Synthetic rate");
    expect(preview.bodyHtml).toContain("G Adventures");
    expect(JSON.stringify(preview)).not.toMatch(/OFFER-CODE|flyer|base64/);
    expect(matchingQueries()).toHaveLength(3);
    expect(linkedQueries()).toHaveLength(3);
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(writes);
    expect(external.model).not.toHaveBeenCalled();
  });
  it.each([1, 2, 3])(
    "uses resolved identity in list/detail/selected-supplier filters and stage %i code/file policy",
    async ownStage => {
      const item = await importedAttachment();
      const before = structuredClone(db.records),
        writes = db.writes;
      asAgent(ownStage);
      const routes = caller();
      const list = await routes.list({
        supplierId: 7,
        supplierKey: "supplier:7",
      });
      const detail = await routes.get({ id: item.offer.id });
      expect(list.total).toBe(1);
      expect(list.suppliers).toEqual([
        { key: "supplier:7", name: "G Adventures" },
      ]);
      expect(list.items[0]).toMatchObject({
        id: item.offer.id,
        supplierId: 7,
        sourceType: "supplier",
        bookingCode: null,
      });
      expect(detail).toMatchObject({
        supplierId: 7,
        sourceType: "supplier",
        supplierName: "G Adventures",
        bookingCode: ownStage < 2 ? null : "OFFER-CODE",
      });
      external.send.mockClear();
      const request = {
        offerId: item.offer.id,
        attachmentId: item.attachmentId,
        preview: true as const,
      };
      if (ownStage < 2) {
        expect(detail).not.toHaveProperty("attachments");
        expect(list.items[0]).not.toHaveProperty("attachments");
        await expect(routes.attachment(request)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(external.send).not.toHaveBeenCalled();
      } else {
        expect(detail.attachments).toEqual(item.offer.attachments);
        expect((await routes.attachment(request)).mimeType).toBe("image/webp");
        expect(external.send).toHaveBeenCalledTimes(1);
      }
      expect(db.records).toEqual(before);
      expect(db.writes).toBe(writes);
    }
  );
  it("does not leak resolved-import codes or attachments to resource-only staff", async () => {
    const item = await importedAttachment();
    asAgent(3);
    external.resource.mockResolvedValue(resource());
    expect(
      (await caller().list({ supplierId: 7 })).items[0]
    ).not.toHaveProperty("attachments");
    const detail = await caller().get({ id: item.offer.id });
    expect(detail.bookingCode).toBeNull();
    expect(detail).not.toHaveProperty("attachments");
    external.send.mockClear();
    await expect(
      caller().attachment({
        offerId: item.offer.id,
        attachmentId: item.attachmentId,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(external.send).not.toHaveBeenCalled();
  });
  it.each([
    "stage",
    "supplier-stage",
    "resource",
    "revoked",
    "inactive",
    "deleted",
    "duplicate",
    "renamed",
    "rebound",
  ])(
    "recomputes effective identity and authority after encrypted read: %s",
    async change => {
      const item = await importedAttachment();
      asAgent(2);
      const send = external.send.getMockImplementation()!;
      external.send.mockImplementation(async (...args: any[]) => {
        const result = await send(...args);
        if (!args[0].input.Body) {
          if (change === "stage") db.stages[0].stage = 1;
          if (change === "supplier-stage") db.suppliers[0].credentialStage = 3;
          if (change === "resource")
            external.resource.mockResolvedValue(resource());
          if (change === "revoked") db.actor.isActive = false;
          if (change === "inactive") db.suppliers[0].isActive = 0;
          if (change === "deleted") db.suppliers = [];
          if (change === "duplicate")
            db.suppliers.push({
              ...db.suppliers[0],
              id: 8,
              name: "GAdventures",
            });
          if (change === "renamed") db.suppliers[0].name = "Other Provider";
          if (change === "rebound")
            db.suppliers = [{ ...db.suppliers[0], id: 8 }];
        }
        return result;
      });
      await expect(
        caller().attachment({
          offerId: item.offer.id,
          attachmentId: item.attachmentId,
          preview: true,
        })
      ).rejects.toBeDefined();
    }
  );
  it.each(["inactive", "deleted", "duplicate"])(
    "fresh %s mapping stays standalone, with no invented supplier ID or persisted repair",
    async change => {
      const item = await importedAttachment();
      if (change === "inactive") db.suppliers[0].isActive = 0;
      if (change === "deleted") db.suppliers = [];
      if (change === "duplicate")
        db.suppliers.push({ ...db.suppliers[0], id: 8, name: "GAdventures" });
      const before = structuredClone(db.records);
      expect((await caller().adminOverview()).offers[0]).toMatchObject({
        supplierId: null,
        sourceType: "external_provider",
        supplierName: "GAdventures",
      });
      asAgent(3);
      expect((await caller().list({ supplierId: 7 })).total).toBe(0);
      expect(await caller().get({ id: item.offer.id })).toMatchObject({
        supplierId: null,
        sourceType: "external_provider",
      });
      expect(db.records).toEqual(before);
    }
  );
  it("preserves explicit links and does not load the matching directory for manual external or explicit saved offers", async () => {
    db.suppliers[0].name = "G Adventures";
    const explicit = await withAttachment({
      ...link,
      supplierName: "GAdventures",
    });
    db.row!.state.offers[0].importSourceKey = "a".repeat(64);
    const manual = await publish(
      draft({
        status: "published",
        supplierName: "GAdventures",
        sourceType: "external_provider",
      })
    );
    db.statements = [];
    const all = await caller().adminOverview();
    expect(
      all.offers.find(offer => offer.id === explicit.offer.id)?.supplierId
    ).toBe(7);
    expect(
      all.offers.find(offer => offer.id === manual.offer.id)?.supplierId
    ).toBeNull();
    expect(matchingQueries()).toHaveLength(0);
    asAgent(3);
    expect((await caller().get({ id: explicit.offer.id })).supplierId).toBe(7);
    expect(matchingQueries()).toHaveLength(0);
  });
  it.each(["adminOverview", "list", "get", "communityPreview", "attachment"])(
    "directory failure cannot masquerade as an unmatched result in %s",
    async route => {
      const item = await importedAttachment();
      const before = structuredClone(db.records),
        writes = db.writes;
      const execute = db.execute.bind(db);
      db.execute = async statement => {
        const query = dialect.sqlToQuery(statement);
        if (query.sql.startsWith("SELECT id, name, publicWebsite"))
          return [[{ id: 7, name: "G Adventures" }], []];
        return execute(statement);
      };
      external.send.mockClear();
      const routes = caller();
      const operation =
        route === "adminOverview"
          ? routes.adminOverview()
          : route === "list"
            ? routes.list({})
            : route === "get"
              ? routes.get({ id: item.offer.id })
              : route === "communityPreview"
                ? routes.communityPreview({ id: item.offer.id })
                : routes.attachment({
                    offerId: item.offer.id,
                    attachmentId: item.attachmentId,
                  });
      await expect(operation).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(external.send).not.toHaveBeenCalled();
      expect(db.records).toEqual(before);
      expect(db.writes).toBe(writes);
    }
  );
  it.each(["inactive", "deleted", "malformed-stage"])(
    "fails closed if the inferred supplier is %s in the fresh linked reader",
    async change => {
      const item = await importedAttachment();
      const execute = db.execute.bind(db);
      db.execute = async statement => {
        const query = dialect.sqlToQuery(statement);
        if (query.sql.startsWith("SELECT id, name, isActive")) {
          if (change === "deleted") return [[], []];
          return [
            [
              {
                id: 7,
                name: "G Adventures",
                isActive: change === "inactive" ? 0 : 1,
                credentialStage: change === "malformed-stage" ? 4 : 2,
              },
            ],
            [],
          ];
        }
        return execute(statement);
      };
      asAgent(3);
      external.send.mockClear();
      await expect(caller().get({ id: item.offer.id })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      await expect(
        caller().attachment({
          offerId: item.offer.id,
          attachmentId: item.attachmentId,
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(external.send).not.toHaveBeenCalled();
    }
  );
  it("resolves 63 already-published imported programmes with one directory and one grouped supplier SQL read per catalogue projection", async () => {
    const item = await importedAttachment();
    const base = db.row!.state.offers[0],
      history = db.row!.state.history[0];
    for (let i = 1; i < 63; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      db.row!.state.offers.push({
        ...base,
        id,
        title: `Programme ${i}`,
        importSourceKey: i.toString(16).padStart(64, "0"),
        attachments: undefined,
      });
      db.row!.state.history.push({
        ...history,
        id: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`,
        offerId: id,
      });
    }
    db.row!.state.revision = db.row!.stateVersion =
      db.row!.state.history.length;
    const before = structuredClone(db.records),
      writes = db.writes;
    db.statements = [];
    const all = await caller().adminOverview({ supplierId: 7 });
    expect(all.offers).toHaveLength(63);
    expect(matchingQueries()).toHaveLength(1);
    expect(linkedQueries()).toHaveLength(1);
    asAgent(3);
    db.statements = [];
    const list = await caller().list({ supplierId: 7, pageSize: 50 });
    expect(list.total).toBe(63);
    expect(list.items).toHaveLength(50);
    expect(matchingQueries()).toHaveLength(1);
    expect(linkedQueries()).toHaveLength(1);
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(writes);
    expect(external.model).not.toHaveBeenCalled();
    expect(external.forbidden).not.toHaveBeenCalled();
    expect(item.offer.supplierId).toBeNull();
  });
});

describe("import projection preserves existing catalogue visibility boundaries", () => {
  it.each(["draft", "archived", "expired"])(
    "does not read the matching directory solely for a %s import in the agent catalogue",
    async state => {
      const item = await importedAttachment();
      const hidden = db.row!.state.offers[0];
      if (state === "expired") hidden.bookingUntil = "2026-12-22";
      else hidden.status = state;
      if (state === "archived")
        db.row!.state.history.at(-1).action = "archived";
      db.statements = [];
      asAgent(3);
      expect((await caller().list({})).total).toBe(0);
      await expect(caller().get({ id: item.offer.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(matchingQueries()).toHaveLength(0);
    }
  );
  it("fails closed when the complete directory becomes unreadable after encrypted attachment read", async () => {
    const item = await importedAttachment();
    asAgent(2);
    const send = external.send.getMockImplementation()!;
    const execute = db.execute.bind(db);
    let directoryFailed = false;
    db.execute = async statement => {
      const query = dialect.sqlToQuery(statement);
      if (
        directoryFailed &&
        query.sql.startsWith("SELECT id, name, publicWebsite")
      )
        throw new Error("synthetic private directory failure");
      return execute(statement);
    };
    external.send.mockImplementation(async (...args: any[]) => {
      const result = await send(...args);
      if (!args[0].input.Body) directoryFailed = true;
      return result;
    });
    await expect(
      caller().attachment({
        offerId: item.offer.id,
        attachmentId: item.attachmentId,
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
});
