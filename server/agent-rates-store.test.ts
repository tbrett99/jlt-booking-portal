import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { COOKIE_NAME } from "../shared/const";
import { router } from "./_core/trpc";
const external = vi.hoisted(() => ({
  getDb: vi.fn(),
  authenticate: vi.fn(),
  verify: vi.fn(),
  resource: vi.fn(),
  route: vi.fn(),
  forbidden: vi.fn(() => {
    throw new Error("No real driver/provider/storage/model permitted");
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
  storagePutEncrypted: external.forbidden,
  storageGetRawBounded: external.forbidden,
  decryptPrivateStoragePayload: external.forbidden,
}));
vi.mock("./_core/llm", () => ({ invokeLLM: external.forbidden }));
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
vi.mock("./signed-agreement-pdf", () => ({
  inspectAgreementPdf: external.forbidden,
  validateDrawnSignature: external.forbidden,
  buildSignedAgreementPdfs: external.forbidden,
}));
import {
  createSupplierIncentivesStore,
  SUPPLIER_INCENTIVES_NAMESPACE,
} from "./supplier-incentives";
import { createSupplierIncentivesRouter } from "./supplier-incentives-router";
import { prepareAgentRateRows } from "./agent-rates-import";
import { SUPPLIED_BENEFIT_ROWS } from "./agent-benefits-supplied";
import { importAgentRatesInputSchema } from "../shared/agent-rates-import";
import {
  supplierIncentiveSchema,
  SUPPLIER_INCENTIVE_MAX_OFFERS,
  SUPPLIER_INCENTIVE_MAX_ACTIONS,
} from "../shared/supplier-incentives";

const dialect = new MySqlDialect();
type Row = Record<string, any>;
const baseActor = () => ({
  id: 12,
  role: "admin",
  name: "Synthetic Human",
  email: "admin@example.test",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  isCron: false,
});
class SqlDouble {
  records = new Map<string, Row>([
    ["unrelated", { datasetId: "unrelated", evidence: [1, 2, 3] }],
  ]);
  actor: Row = baseActor();
  suppliers: Row[] = [
    {
      id: 7,
      name: "Current Supplier",
      website: "https://example.test/",
      isActive: 1,
      credentialStage: 2,
      loginPassword: "NEVER SELECT THIS",
      adminNotes: "NEVER SELECT THIS",
    },
  ];
  statements: { sql: string; params: unknown[]; transaction: boolean }[] = [];
  afterWrite?: (records: Map<string, Row>) => void;
  afterFinalLock?: () => void;
  afterMatchingRead?: () => void;
  failRead = false;
  casFails = false;
  failWrite = false;
  readerStage = 1;
  tail: Promise<unknown> = Promise.resolve();
  get row() {
    return this.records.get(SUPPLIER_INCENTIVES_NAMESPACE);
  }
  async execute(statement: any) {
    return this.query(statement, this.records, false);
  }
  async query(statement: any, records: Map<string, Row>, transaction: boolean) {
    const q = dialect.sqlToQuery(statement);
    this.statements.push({ ...q, transaction });
    if (/^SELECT/.test(q.sql)) {
      if (this.failRead) throw new Error("private DB failure");
      if (/^SELECT datasetId/.test(q.sql)) {
        const row = records.get(SUPPLIER_INCENTIVES_NAMESPACE);
        return [
          row
            ? [
                {
                  ...structuredClone(row),
                  stateBytes: Buffer.byteLength(JSON.stringify(row.state)),
                },
              ]
            : [],
          [],
        ];
      }
      if (/^SELECT id, name, publicWebsite AS website/.test(q.sql)) {
        expect(transaction).toBe(false);
        expect(q.sql).toContain("WHERE isActive = 1 ORDER BY id LIMIT 501");
        this.afterMatchingRead?.();
        return [
          this.suppliers
            .filter(r => r.isActive === 1)
            .map(r => ({ id: r.id, name: r.name, website: r.website })),
          [],
        ];
      }
      if (/^SELECT id, name, isActive, credentialStage/.test(q.sql)) {
        expect(q.sql).not.toMatch(
          /password|adminNotes|website|\bcredentials\b/i
        );
        const ids = q.params.slice(0, -1);
        return [
          this.suppliers
            .filter(r => ids.includes(r.id))
            .map(r => ({
              id: r.id,
              name: r.name,
              isActive: r.isActive,
              credentialStage: r.credentialStage,
            })),
          [],
        ];
      }
      if (/^SELECT stage FROM agent_supplier_stages/.test(q.sql))
        return [[{ stage: this.readerStage }], []];
      if (/^SELECT id, role/.test(q.sql)) {
        expect(transaction).toBe(true);
        expect(q.sql).toContain("FOR UPDATE");
        this.afterFinalLock?.();
        return [
          [
            {
              ...this.actor,
              isActive: this.actor.isActive ? 1 : 0,
              mustChangePassword: this.actor.mustChangePassword ? 1 : 0,
            },
          ],
          [],
        ];
      }
      throw new Error(`Unrecognized SQL read ${q.sql}`);
    }
    expect(transaction).toBe(true);
    if (this.failWrite) throw new Error("private write failure");
    if (this.casFails) return [{ affectedRows: 0 }];
    if (/^INSERT IGNORE/.test(q.sql)) {
      if (records.has(String(q.params[0]))) return [{ affectedRows: 0 }];
      records.set(String(q.params[0]), {
        datasetId: q.params[0],
        mode: "live",
        ownerUserId: 0,
        stateVersion: q.params[1],
        state: JSON.parse(String(q.params[2])),
      });
    } else if (/^UPDATE management_hq_datasets/.test(q.sql)) {
      const previous = records.get(String(q.params[3]));
      expect(q.sql).toContain(
        "mode = 'live' AND ownerUserId = 0 AND stateVersion = ?"
      );
      if (!previous || previous.stateVersion !== q.params[4])
        return [{ affectedRows: 0 }];
      records.set(String(q.params[3]), {
        ...previous,
        stateVersion: q.params[0],
        state: JSON.parse(String(q.params[1])),
      });
    } else throw new Error(`Unrecognized SQL write ${q.sql}`);
    this.afterWrite?.(records);
    return [{ affectedRows: 1 }];
  }
  async transaction<T>(fn: (tx: any) => Promise<T>, options: any): Promise<T> {
    expect(options).toEqual({ isolationLevel: "read committed" });
    const run = this.tail.then(async () => {
      const copy = structuredClone(this.records);
      const result = await fn({
        execute: (statement: any) => this.query(statement, copy, true),
      });
      this.records = copy;
      return result;
    });
    this.tail = run.catch(() => {});
    return run;
  }
}
let db: SqlDouble;
const clock = new Date("2026-12-23T12:00:00.000Z");
const store = () =>
  createSupplierIncentivesStore({ getDb: async () => db, now: () => clock });
const authority = async () => structuredClone(db.actor) as any;
const offer = (n = 1, changes: Row = {}) => ({
  ...prepareAgentRateRows(
    [
      {
        rowNumber: n + 1,
        company: `Example Provider ${n}`,
        website: `https://example.test/programme/${n}`,
        action: "Register with provider",
        rates: "Discounted rates",
      },
    ],
    [],
    []
  ).rows[0].offer,
  ...changes,
});
const entries = (n = 2) =>
  Array.from({ length: n }, (_, i) => ({
    sourceKey: String(i + 1).padStart(64, "0"),
    reviewed: false,
    offer: offer(i + 1),
  }));
const input = (revision = 0, n = 2) => ({
  expectedRevision: revision,
  entries: entries(n),
});
const context = () =>
  ({
    user: structuredClone(db.actor),
    req: { headers: { cookie: `${COOKIE_NAME}=synthetic-session` } },
    res: { setHeader: vi.fn() },
  }) as any;
const caller = (ctx = context()) =>
  router({
    supplierIncentives: createSupplierIncentivesRouter({ now: () => clock }),
  }).createCaller(ctx).supplierIncentives;
beforeEach(() => {
  vi.clearAllMocks();
  db = new SqlDouble();
  external.getDb.mockImplementation(async () => db);
  external.authenticate.mockImplementation(async () =>
    structuredClone(db.actor)
  );
  external.verify.mockResolvedValue({ openId: "synthetic", mfaVerified: true });
  external.resource.mockResolvedValue({
    managed: false,
    active: false,
    owner: null,
    membership: null,
  });
  external.route.mockResolvedValue(undefined);
});

describe("actual atomic Agent Rates store import", () => {
  it("commits all selected records in exactly one transaction/write with revision+N and one server-created audit per offer", async () => {
    const before = structuredClone(db.records.get("unrelated"));
    const result = await store().importAgentRates(input(), authority);
    expect(result.revision).toBe(2);
    expect(result.offers).toHaveLength(2);
    expect(
      result.offers.every(
        r =>
          r.createdAt === clock.toISOString() &&
          r.updatedAt === clock.toISOString() &&
          r.importSourceKey
      )
    ).toBe(true);
    expect(
      db.row?.state.history.map((h: Row) => ({
        action: h.action,
        actorId: h.actorId,
      }))
    ).toEqual([
      { action: "created", actorId: 12 },
      { action: "created", actorId: 12 },
    ]);
    expect(new Set(db.row?.state.history.map((h: Row) => h.id)).size).toBe(2);
    expect(db.row?.state.revision).toBe(db.row?.state.history.length);
    expect(
      db.statements.filter(q => /^(INSERT|UPDATE)/.test(q.sql))
    ).toHaveLength(1);
    expect(db.statements.at(-1)?.sql).toContain("FROM users");
    expect(db.records.get("unrelated")).toEqual(before);
    expect(external.forbidden).not.toHaveBeenCalled();
  });
  it("preserves prior offers, attachments and history and immutable import keys through regular saves", async () => {
    const original = await store().save(
      { expectedRevision: 0, offerId: null, offer: offer(99) },
      authority
    );
    const stored = db.row!;
    stored.state.offers[0].attachments = [
      {
        id: "00000000-0000-4000-8000-000000000999",
        fileName: "poster.png",
        mimeType: "image/png",
        fileSize: 100,
        uploadedAt: clock.toISOString(),
      },
    ];
    const previous = structuredClone(stored.state);
    const result = await store().importAgentRates(input(1), authority);
    expect(result.revision).toBe(3);
    expect(db.row?.state.offers[0]).toEqual(previous.offers[0]);
    expect(db.row?.state.history[0]).toEqual(previous.history[0]);
    const { id, createdAt, updatedAt, importSourceKey, ...editable } =
      result.offers[0];
    const saved = await store().save(
      {
        expectedRevision: 3,
        offerId: id,
        offer: { ...editable, title: "Reviewed new title" },
      },
      authority
    );
    expect(saved.offer.importSourceKey).toBe(importSourceKey);
    expect(db.row?.state.offers[0].id).toBe(original.offer.id);
    await expect(
      store().importAgentRates(input(4), authority)
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("locks and derives linked current supplier names without reading credentials", async () => {
    const data = input();
    data.entries[0].offer = offer(1, {
      sourceType: "supplier",
      supplierId: 7,
      supplierName: "Forged",
    });
    const result = await store().importAgentRates(data, authority);
    expect(result.offers[0].supplierName).toBe("Current Supplier");
    expect(
      db.statements.find(q => q.sql.includes("FROM suppliers"))?.sql
    ).toContain("FOR UPDATE");
    expect(JSON.stringify(result)).not.toContain("NEVER SELECT THIS");
  });
  it.each(["inactive", "deleted"])(
    "rejects the complete batch for a %s selected linked supplier",
    async kind => {
      if (kind === "inactive") db.suppliers[0].isActive = 0;
      else db.suppliers = [];
      const data = input();
      data.entries[1].offer = offer(2, {
        sourceType: "supplier",
        supplierId: 7,
      });
      await expect(
        store().importAgentRates(data, authority)
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(db.row).toBeUndefined();
    }
  );
  it("rejects stored and intra-batch source/programme repeats atomically but preserves distinct same-domain programmes", async () => {
    const data = input();
    expect(
      (await store().importAgentRates(data, authority)).offers
    ).toHaveLength(2);
    const before = structuredClone(db.records);
    await expect(
      store().importAgentRates(
        {
          ...input(2),
          entries: [{ ...data.entries[0], sourceKey: "f".repeat(64) }],
        },
        authority
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      store().importAgentRates(
        { ...input(2), entries: [{ ...data.entries[0], offer: offer(88) }] },
        authority
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const repeated = input(2);
    repeated.entries[1].offer = repeated.entries[0].offer;
    await expect(
      store().importAgentRates(repeated, authority)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.records).toEqual(before);
  });
  it("rejects stale/competing CAS without retry and commits only the winner", async () => {
    const result = await Promise.allSettled([
      store().importAgentRates(input(), authority),
      store().importAgentRates(input(), authority),
    ]);
    expect(result.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(db.row?.stateVersion).toBe(2);
    db.casFails = true;
    const before = structuredClone(db.records);
    await expect(
      store().importAgentRates(
        {
          expectedRevision: 2,
          entries: [
            { sourceKey: "f".repeat(64), reviewed: false, offer: offer(99) },
          ],
        },
        authority
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.records).toEqual(before);
  });
  it.each(["postwrite", "final-lock", "corrupt-readback", "write-failure"])(
    "rolls back the whole batch on %s",
    async kind => {
      const before = structuredClone(db.records);
      if (kind === "postwrite")
        db.afterWrite = () => {
          db.actor.isActive = false;
        };
      if (kind === "final-lock")
        db.afterFinalLock = () => {
          db.actor.portalStatus = "cancelled";
        };
      if (kind === "corrupt-readback")
        db.afterWrite = records => {
          records.get(SUPPLIER_INCENTIVES_NAMESPACE)!.state.offers.pop();
        };
      if (kind === "write-failure") db.failWrite = true;
      await expect(
        store().importAgentRates(input(), authority)
      ).rejects.toHaveProperty("code");
      expect(db.records).toEqual(before);
    }
  );
  it.each([
    { role: "agent" },
    { isActive: false },
    { portalStatus: "onboarding" },
    { portalStatus: "paused" },
    { mustChangePassword: true },
    { isCron: true },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])("rejects nonfresh/nonfull/nonhuman authority %j", async change => {
    Object.assign(db.actor, change);
    await expect(
      store().importAgentRates(input(), authority)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.row).toBeUndefined();
  });
  it("rejects identity switching inside the locked transaction", async () => {
    let calls = 0;
    await expect(
      store().importAgentRates(input(), async () => ({
        ...baseActor(),
        id: ++calls === 1 ? 12 : 13,
      }))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.row).toBeUndefined();
  });
  it("bounds all selected records against catalogue and history capacities without partial writes", async () => {
    await store().importAgentRates(input(0, 1), authority);
    const first = db.row!.state.offers[0],
      firstAction = db.row!.state.history[0];
    const offers = Array.from(
      { length: SUPPLIER_INCENTIVE_MAX_OFFERS - 1 },
      (_, i) =>
        supplierIncentiveSchema.parse({
          ...first,
          id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
          importSourceKey: undefined,
        })
    );
    const history = offers.map((o, i) => ({
      ...firstAction,
      id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      offerId: o.id,
    }));
    db.row!.stateVersion = history.length;
    db.row!.state = {
      format: SUPPLIER_INCENTIVES_NAMESPACE,
      revision: history.length,
      offers,
      history,
    };
    const before = structuredClone(db.records);
    await expect(
      store().importAgentRates(input(history.length), authority)
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(db.records).toEqual(before);
    const fullHistory = Array.from(
      { length: SUPPLIER_INCENTIVE_MAX_ACTIONS - 1 },
      (_, i) => ({
        ...firstAction,
        id: `20000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        offerId: offers[0].id,
        action: i ? "updated" : "created",
      })
    );
    db.row!.stateVersion = fullHistory.length;
    db.row!.state = {
      format: SUPPLIER_INCENTIVES_NAMESPACE,
      revision: fullHistory.length,
      offers: [offers[0]],
      history: fullHistory,
    };
    await expect(
      store().importAgentRates(input(fullHistory.length), authority)
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
  it("rejects missing review, required publication fields, archived/type violations and duplicate source keys before writes", async () => {
    for (const change of [
      (data: Row) => {
        data.entries[0].offer.status = "published";
      },
      (data: Row) => {
        data.entries[0].offer.status = "published";
        data.entries[0].reviewed = true;
      },
      (data: Row) => {
        data.entries[0].offer.status = "archived";
      },
      (data: Row) => {
        data.entries[0].offer.offerType = "customer_promotion";
      },
      (data: Row) => {
        data.entries[1].sourceKey = data.entries[0].sourceKey;
      },
    ]) {
      const data = input();
      change(data);
      await expect(
        store().importAgentRates(data, authority)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(db.row).toBeUndefined();
    }
    const data = input();
    data.entries.forEach(entry => {
      entry.reviewed = true;
      entry.offer.status = "published" as any;
      entry.offer.eligibility = "Reviewed qualifying members";
    });
    expect(importAgentRatesInputSchema.safeParse(data)).toMatchObject({
      success: true,
    });
    expect(
      (await store().importAgentRates(data, authority)).offers.every(
        r => r.status === "published"
      )
    ).toBe(true);
  });
});

describe("actual private Agent Rates RPCs with default fresh guards", () => {
  it("prepares the private list read-only with safe complete matching projection and private no-store", async () => {
    const ctx = context(),
      before = structuredClone(db.records);
    const result = await caller(ctx).prepareAgentRatesImport({
      source: "supplied",
    });
    expect(result.rows).toHaveLength(58);
    expect(result.suppliers).toEqual([
      { id: 7, name: "Current Supplier", website: "https://example.test/" },
    ]);
    expect(result.revision).toBe(0);
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store"
    );
    expect(db.records).toEqual(before);
    expect(db.statements.every(q => q.sql.startsWith("SELECT"))).toBe(true);
    expect(external.authenticate.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(external.forbidden).not.toHaveBeenCalled();
  });
  it("parses an upload through the real route and explicitly imports selected drafts without model/storage/provider calls", async () => {
    const ctx = context();
    const preparation = await caller(ctx).prepareAgentRatesImport({
      source: "upload",
      file: {
        fileName: "rates.csv",
        base64: Buffer.from(
          "Hotel Group / Company,Website,Action,Agent Rates\nExample Travel,https://example.test/,Register,Discount"
        ).toString("base64"),
      },
    });
    expect(db.row).toBeUndefined();
    const result = await caller(ctx).importAgentRates({
      expectedRevision: preparation.revision,
      entries: preparation.rows.map(r => ({
        sourceKey: r.sourceKey,
        reviewed: false,
        offer: r.offer,
      })),
    });
    expect(result.revision).toBe(1);
    expect(result.offers[0].status).toBe("draft");
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store"
    );
    expect(external.forbidden).not.toHaveBeenCalled();
  });
  it.each([
    { role: "agent" },
    { email: "1t0pbsh3@mail.grokbot.com" },
    { isCron: true },
    { portalStatus: "paused" },
  ])(
    "denies preparation and import for forbidden authority %j",
    async changes => {
      Object.assign(db.actor, changes);
      await expect(
        caller().prepareAgentRatesImport({ source: "supplied" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller().importAgentRates(input())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(db.row).toBeUndefined();
    }
  );
  it.each([{ impersonatedBy: 9 }, { supportImpersonation: {} }, null])(
    "rejects impersonated or absent session claims %j",
    async claims => {
      external.verify.mockResolvedValue(claims);
      await expect(
        caller().prepareAgentRatesImport({ source: "supplied" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller().importAgentRates(input())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(db.row).toBeUndefined();
    }
  );
  it("fails closed rather than returning unmatched on over-bound directory or changed final authority", async () => {
    db.suppliers = Array.from({ length: 501 }, (_, i) => ({
      id: i + 1,
      name: "Supplier",
      website: null,
      isActive: 1,
    }));
    await expect(
      caller().prepareAgentRatesImport({ source: "supplied" })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    db.suppliers = [];
    db.afterMatchingRead = () => {
      db.actor.portalStatus = "cancelled";
    };
    await expect(
      caller().prepareAgentRatesImport({ source: "supplied" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.row).toBeUndefined();
  });
});

// Synthetic names below reproduce the reported failure class and live counts;
// they are not the unknown original name of production supplier 30024.
describe("legacy supplier display names at actual Agent Rates RPC boundaries", () => {
  async function existingCatalogueAndDirectory(
    dirtyName = " \u00a0Example\tProvider\r\n"
  ) {
    await store().importAgentRates(input(0, 7), authority);
    const firstId = db.row!.state.offers[0].id;
    for (let edit = 0; edit < 9; edit++) {
      await store().save(
        {
          expectedRevision: 7 + edit,
          offerId: firstId,
          offer: offer(1, { title: `Existing reviewed title ${edit}` }),
        },
        authority
      );
    }
    expect(db.row!.stateVersion).toBe(16);
    expect(db.row!.state.offers).toHaveLength(7);
    expect(db.row!.state.history).toHaveLength(16);
    db.suppliers = Array.from({ length: 306 }, (_, i) => ({
      id: 30000 + i,
      name: i === 24 ? dirtyName : `Synthetic supplier ${i}`,
      website: null,
      isActive: 1,
      credentialStage: 2,
      loginPassword: "NEVER SELECT THIS",
      adminNotes: "NEVER SELECT THIS",
    }));
    db.statements = [];
  }
  it.each([
    {
      label: "original private 58-entry list",
      source: { source: "supplied" },
      count: 58,
    },
    {
      label: "additional private 63-entry list",
      source: { source: "benefits" },
      count: 63,
    },
    {
      label: "four-column uploaded CSV",
      source: {
        source: "upload",
        file: {
          fileName: "rates.csv",
          base64: Buffer.from(
            "Hotel Group / Company,Website,Action,Agent Rates\nExample Provider,https://example.test/,Register,Discount"
          ).toString("base64"),
        },
      },
      count: 1,
    },
  ])(
    "prepares $label with the complete 306-supplier directory without changing existing seven offers or history",
    async ({ source, count }) => {
      await existingCatalogueAndDirectory();
      const records = structuredClone(db.records),
        suppliers = structuredClone(db.suppliers);
      const preparation = await caller().prepareAgentRatesImport(source as any);
      expect(preparation.revision).toBe(16);
      expect(preparation.rows).toHaveLength(count);
      expect(preparation.suppliers).toHaveLength(306);
      expect(preparation.suppliers.find(s => s.id === 30024)?.name).toBe(
        "Example Provider"
      );
      if (count === 1) {
        expect(preparation.rows[0].offer).toMatchObject({
          supplierId: 30024,
          supplierName: "Example Provider",
          sourceType: "supplier",
        });
        expect(preparation.rows[0].suggestions).toContainEqual({
          id: 30024,
          name: "Example Provider",
          reason: "exact_name",
        });
      } else {
        expect(
          preparation.rows.every(
            r =>
              r.offer.supplierId === null &&
              r.offer.sourceType === "external_provider"
          )
        ).toBe(true);
      }
      expect(db.records).toEqual(records);
      expect(db.suppliers).toEqual(suppliers);
      expect(db.statements.every(q => q.sql.startsWith("SELECT"))).toBe(true);
      expect(JSON.stringify(preparation)).not.toContain("NEVER SELECT THIS");
      expect(external.forbidden).not.toHaveBeenCalled();
    }
  );
  it.each([
    " \u00a0Example\tProvider\r\n",
    "Example\u200bProvider",
    "Example <Provider>",
  ])(
    "explicitly imports against the same fresh supplier ID using its safe server-derived label for %j",
    async dirtyName => {
      await existingCatalogueAndDirectory(dirtyName);
      const prior = structuredClone(db.row!.state),
        suppliers = structuredClone(db.suppliers);
      const result = await caller().importAgentRates({
        expectedRevision: 16,
        entries: [
          {
            sourceKey: "9".padStart(64, "0"),
            reviewed: false,
            offer: offer(90, {
              sourceType: "supplier",
              supplierId: 30024,
              supplierName: "Client-forged name",
            }),
          },
        ],
      });
      expect(result.revision).toBe(17);
      expect(result.offers).toHaveLength(1);
      expect(result.offers[0]).toMatchObject({
        supplierId: 30024,
        supplierName: "Example Provider",
        status: "draft",
      });
      expect(db.row!.state.offers.slice(0, 7)).toEqual(prior.offers);
      expect(db.row!.state.history.slice(0, 16)).toEqual(prior.history);
      expect(db.row!.state.history).toHaveLength(17);
      expect(db.suppliers).toEqual(suppliers);
      expect(
        db.statements.filter(q => /^(INSERT|UPDATE)/.test(q.sql))
      ).toHaveLength(1);
      expect(
        db.statements
          .filter(q => /^(INSERT|UPDATE)/.test(q.sql))
          .every(q => q.sql.includes("management_hq_datasets"))
      ).toBe(true);
      expect(
        db.statements.some(
          q => q.sql.includes("FROM suppliers") && q.sql.includes("FOR UPDATE")
        )
      ).toBe(true);
      expect(JSON.stringify(result)).not.toContain("NEVER SELECT THIS");
      expect(external.forbidden).not.toHaveBeenCalled();
    }
  );
});

describe("simple batch consent and directory metadata at real RPC/store boundaries", () => {
  const benefits = () =>
    prepareAgentRateRows(SUPPLIED_BENEFIT_ROWS, [], []).rows;
  it("accepts one explicit publication consent for a mixed batch with no reviewed flags and commits one write plus N audits", async () => {
    const rows = benefits();
    const selection = [rows[0], rows.find(row => row.company === "Hyatt")!];
    const data = {
      expectedRevision: 0,
      batchPublicationConfirmed: true,
      entries: selection.map(row => ({
        sourceKey: row.sourceKey,
        offer: { ...row.offer, status: "published" as const },
      })),
    };
    const before = structuredClone(db.records.get("unrelated"));
    const result = await caller().importAgentRates(data);
    expect(result.revision).toBe(2);
    expect(result.offers.map(offer => offer.offerType)).toEqual([
      "incentive",
      "agent_rate",
    ]);
    expect(result.offers.every(offer => offer.status === "published")).toBe(
      true
    );
    expect(result.offers.map(offer => offer.directory)).toEqual(
      selection.map(row => row.offer.directory)
    );
    expect(db.row!.state.history).toHaveLength(2);
    expect(
      db.row!.state.history.every(
        (action: Row) => action.action === "created" && action.actorId === 12
      )
    ).toBe(true);
    expect(
      db.statements.filter(q => /^(INSERT|UPDATE)/.test(q.sql))
    ).toHaveLength(1);
    expect(db.statements.at(-1)!.sql).toContain("FROM users");
    expect(db.records.get("unrelated")).toEqual(before);
    expect(data.entries.every(entry => !Object.hasOwn(entry, "reviewed"))).toBe(
      true
    );
    await expect(
      caller().importAgentRates({ ...data, expectedRevision: 2 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.row!.state.history).toHaveLength(2);
    expect(external.forbidden).not.toHaveBeenCalled();
  });
  it("accepts draft batches with neither consent flag and rejects unconfirmed valid publications before writes", async () => {
    const row = benefits()[0];
    const data = {
      expectedRevision: 0,
      entries: [{ sourceKey: row.sourceKey, offer: row.offer }],
    };
    await expect(
      caller().importAgentRates({
        ...data,
        entries: [
          { ...data.entries[0], offer: { ...row.offer, status: "published" } },
        ],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().importAgentRates({
        ...data,
        batchPublicationConfirmed: false,
        entries: [
          { ...data.entries[0], offer: { ...row.offer, status: "published" } },
        ],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      db.statements.filter(q => /^(INSERT|UPDATE)/.test(q.sql))
    ).toHaveLength(0);
    const result = await caller().importAgentRates(data);
    expect(result.offers[0].status).toBe("draft");
    expect(result.offers[0].directory).toEqual(row.offer.directory);
    expect(external.forbidden).not.toHaveBeenCalled();
  });
  it("preserves original source provider through locked supplier linking, ordinary metadata edits, storage readback and DTOs", async () => {
    const row = benefits()[0];
    const imported = await caller().importAgentRates({
      expectedRevision: 0,
      batchPublicationConfirmed: true,
      entries: [
        {
          sourceKey: row.sourceKey,
          offer: {
            ...row.offer,
            status: "published",
            sourceType: "supplier",
            supplierId: 7,
            supplierName: "Forged",
          },
        },
      ],
    });
    const offer = imported.offers[0];
    expect(offer.supplierName).toBe("Current Supplier");
    expect(offer.directory!.provider).toBe(row.company);
    const { id, createdAt, updatedAt, importSourceKey, ...editable } = offer;
    const nextDirectory = {
      ...editable.directory!,
      programme: "Admin-edited programme",
      notes: "Admin-reviewed source note",
    };
    const saved = await caller().save({
      expectedRevision: 1,
      offerId: id,
      offer: {
        ...editable,
        title: "Edited ordinary offer",
        directory: nextDirectory,
      },
    });
    expect(saved.offer.directory).toEqual(nextDirectory);
    expect(saved.offer.importSourceKey).toBe(row.sourceKey);
    expect(saved.offer.createdAt).toBe(createdAt);
    expect((await store().read()).offers[0].directory).toEqual(nextDirectory);
    expect((await caller().adminOverview()).offers[0].directory).toEqual(
      nextDirectory
    );
    expect((await caller().get({ id })).directory).toEqual(nextDirectory);
    expect(
      (await caller().list({ search: row.company })).items[0].directory
    ).toEqual(nextDirectory);
    expect(db.row!.state.history.map((action: Row) => action.action)).toEqual([
      "created",
      "updated",
    ]);
    expect(
      db.statements.some(
        q => q.sql.includes("FROM suppliers") && q.sql.includes("FOR UPDATE")
      )
    ).toBe(true);
    expect(external.forbidden).not.toHaveBeenCalled();
  });
  it("retains linked stage and resource-only booking-code gates without metadata leaks or automatic Community copies", async () => {
    const hyatt = benefits().find(row => row.company === "Hyatt")!;
    const imported = await caller().importAgentRates({
      expectedRevision: 0,
      batchPublicationConfirmed: true,
      entries: [
        {
          sourceKey: hyatt.sourceKey,
          offer: {
            ...hyatt.offer,
            status: "published",
            sourceType: "supplier",
            supplierId: 7,
          },
        },
      ],
    });
    const offer = imported.offers[0],
      code = offer.bookingCode!;
    expect(code).toBe("TRAVEL");
    const community = await caller().communityPreview({ id: offer.id });
    expect(community.bodyHtml).not.toContain(offer.directory!.sourceUrl);
    expect(community.bodyHtml).not.toContain(offer.directory!.qualification);
    expect(community.bodyHtml).not.toContain(offer.directory!.notes);
    db.actor.role = "agent";
    const gated = await caller().get({ id: offer.id });
    expect(gated.bookingCode).toBeNull();
    expect(gated.directory).toEqual(offer.directory);
    expect(JSON.stringify(gated)).not.toMatch(new RegExp(`\\b${code}\\b`));
    db.readerStage = 2;
    expect((await caller().get({ id: offer.id })).bookingCode).toBe(code);
    external.resource.mockResolvedValue({
      managed: true,
      active: true,
      membership: { permissions: { resourceAccess: true } },
    });
    const resource = await caller().get({ id: offer.id });
    expect(resource.bookingCode).toBeNull();
    expect(JSON.stringify(resource)).not.toMatch(new RegExp(`\\b${code}\\b`));
    expect((await caller().list({})).items[0].bookingCode).toBeNull();
    expect(external.forbidden).not.toHaveBeenCalled();
  });
  it.each(["stale", "cas", "final-authority"])(
    "preserves complete atomic rejection for an explicitly confirmed batch on %s",
    async kind => {
      const rows = benefits().slice(0, 2);
      if (kind === "cas") db.casFails = true;
      if (kind === "final-authority")
        db.afterFinalLock = () => {
          db.actor.isActive = false;
        };
      const before = structuredClone(db.records);
      await expect(
        caller().importAgentRates({
          expectedRevision: kind === "stale" ? 1 : 0,
          batchPublicationConfirmed: true,
          entries: rows.map(row => ({
            sourceKey: row.sourceKey,
            offer: { ...row.offer, status: "published" },
          })),
        })
      ).rejects.toMatchObject({
        code: kind === "final-authority" ? "FORBIDDEN" : "CONFLICT",
      });
      expect(db.records).toEqual(before);
      expect(
        db.statements.filter(q => /^(INSERT|UPDATE)/.test(q.sql)).length
      ).toBeLessThanOrEqual(1);
      expect(external.forbidden).not.toHaveBeenCalled();
    }
  );
});
