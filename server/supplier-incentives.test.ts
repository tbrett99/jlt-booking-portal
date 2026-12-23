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
vi.mock("./storage", () => ({
  storagePutEncrypted: external.forbidden,
  storageGetRawBounded: external.forbidden,
  decryptPrivateStoragePayload: external.forbidden,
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

describe("actual supplier incentive store transactions", () => {
  it("reads absent dataset as empty revision zero without writes or seed", async () => {
    const before = structuredClone(db.records);
    expect(await store().read()).toEqual({
      revision: 0,
      offers: [],
      history: [],
    });
    expect(await store().overview()).toEqual({
      revision: 0,
      offers: [],
      history: [],
    });
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(0);
  });
  it("derives UUID/timestamps/actor and preserves every unrelated dataset", async () => {
    const before = structuredClone(db.records.get("unrelated-dataset"));
    const result = await publish();
    expect(result.revision).toBe(1);
    expect(result.offer.id).toMatch(/^[\da-f-]{36}$/);
    expect(result.offer.createdAt).toBe(clock.toISOString());
    expect(result.offer.updatedAt).toBe(clock.toISOString());
    expect(db.row?.state.history).toEqual([
      expect.objectContaining({
        offerId: result.offer.id,
        actorId: 12,
        action: "created",
        at: clock.toISOString(),
      }),
    ]);
    expect(db.records.get("unrelated-dataset")).toEqual(before);
    expect(
      db.statements.some(
        q =>
          q.sql.includes("LIMIT 2 FOR UPDATE") &&
          q.sql.startsWith("SELECT datasetId")
      )
    ).toBe(true);
    expect(db.statements.at(-1)?.sql).toContain("FROM users");
    expect(db.statements.at(-1)?.transaction).toBe(true);
  });
  it("derives linked current name from only safe fields and locks source rows", async () => {
    const result = await publish(
      draft({
        supplierId: 7,
        sourceType: "supplier",
        supplierName: "FORGED NAME",
        offerType: "incentive",
        status: "published",
      })
    );
    expect(result.offer.supplierName).toBe("Current Supplier");
    expect(
      db.statements.find(q => q.sql.includes("FROM suppliers"))?.sql
    ).toContain("FOR UPDATE");
    expect(JSON.stringify(result)).not.toContain("MUST-NOT-SELECT");
  });
  it.each(["inactive", "deleted"])(
    "rejects saving a %s linked supplier",
    async kind => {
      if (kind === "inactive") db.suppliers[0].isActive = 0;
      else db.suppliers = [];
      await expect(
        publish(
          draft({ supplierId: 7, sourceType: "supplier", status: "published" })
        )
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(db.row).toBeNull();
    }
  );
  it("revalidates a previous linked supplier even when switching to standalone", async () => {
    const first = await publish(
      draft({ supplierId: 7, sourceType: "supplier", status: "published" })
    );
    db.suppliers[0].isActive = 0;
    await expect(
      store().save(
        saveInput({ offerId: first.offer.id, expectedRevision: 1 }),
        authority
      )
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(db.row?.stateVersion).toBe(1);
  });
  it("updates once and archives once with immutable append-only metadata", async () => {
    const first = await publish();
    const originalAction = structuredClone(db.row?.state.history[0]);
    clock = new Date("2026-12-23T12:01:00Z");
    const edited = await store().save(
      saveInput({
        expectedRevision: 1,
        offerId: first.offer.id,
        offer: draft({ title: "Edited" }),
      }),
      authority
    );
    expect(edited.offer.createdAt).toBe(first.offer.createdAt);
    expect(edited.offer.updatedAt).toBe(clock.toISOString());
    expect(
      await store().archive(
        { id: first.offer.id, expectedRevision: 2 },
        authority
      )
    ).toEqual({ revision: 3 });
    expect(db.row?.state.offers[0].status).toBe("archived");
    expect(db.row?.state.history.map((a: Row) => a.action)).toEqual([
      "created",
      "updated",
      "archived",
    ]);
    expect(db.row?.state.history[0]).toEqual(originalAction);
    await expect(
      store().archive({ id: first.offer.id, expectedRevision: 3 }, authority)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.row?.state.history).toHaveLength(3);
  });
  it("rejects direct archived saves, missing offers, malformed inputs and stale revisions without writing", async () => {
    await expect(publish(draft({ status: "archived" }))).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      store().save({ ...saveInput(), actorId: 999 }, authority)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      store().save(
        saveInput({ offerId: "00000000-0000-4000-8000-000000000099" }),
        authority
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await publish();
    const before = structuredClone(db.row);
    await expect(publish()).resolves.toMatchObject({ revision: 2 });
    await expect(
      store().save(saveInput({ expectedRevision: 1 }), authority)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.row?.stateVersion).toBe(2);
    expect(before?.stateVersion).toBe(1);
  });
  it("allows exactly one concurrent first creation and one concurrent revision update", async () => {
    const first = await Promise.allSettled([publish(), publish()]);
    expect(first.filter(v => v.status === "fulfilled")).toHaveLength(1);
    expect(first.filter(v => v.status === "rejected")).toHaveLength(1);
    expect(db.row?.stateVersion).toBe(1);
    expect(db.row?.state.history).toHaveLength(1);
    const input = saveInput({ expectedRevision: 1 });
    const next = await Promise.allSettled([
      store().save(input, authority),
      store().save(input, authority),
    ]);
    expect(next.filter(v => v.status === "fulfilled")).toHaveLength(1);
    expect(db.row?.stateVersion).toBe(2);
  });
  it("treats INSERT IGNORE or UPDATE affectedRows zero as conflict without retry", async () => {
    db.casFails = true;
    await expect(publish()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.row).toBeNull();
    db.casFails = false;
    await publish();
    db.casFails = true;
    await expect(publish()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.row?.stateVersion).toBe(1);
  });
  it("rolls back after postwrite authority changes and before-commit user revocation", async () => {
    db.afterWrite = () => {
      db.actor.isActive = false;
    };
    await expect(publish()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.row).toBeNull();
    db.actor = baseActor();
    db.afterWrite = undefined;
    db.afterUserLock = () => {
      db.actor.portalStatus = "cancelled";
    };
    await expect(publish()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.row).toBeNull();
  });
  it("rolls back postwrite corrupt storage verification and unavailable writes", async () => {
    db.afterWrite = () => {
      db.malformed = true;
    };
    await expect(publish()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(db.row).toBeNull();
    db.malformed = false;
    db.afterWrite = undefined;
    db.failWrite = true;
    await expect(publish()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(db.row).toBeNull();
  });
  it("rolls back an existing revision update and leaves prior offers and audit unchanged", async () => {
    const first = await publish();
    const before = structuredClone(db.records);
    db.afterWrite = () => {
      db.actor.role = "agent";
    };
    await expect(
      store().save(
        saveInput({
          expectedRevision: 1,
          offerId: first.offer.id,
          offer: draft({ title: "Never committed" }),
        }),
        authority
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.records).toEqual(before);
    expect(db.row?.state.history).toHaveLength(1);
  });
  it.each([
    { id: -1 },
    { role: "agent" },
    { isActive: false },
    { portalStatus: "onboarding" },
    { portalStatus: "unknown" },
    { mustChangePassword: true },
    { isCron: true },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])("fails closed for nonhuman/nonfull/stale authority %j", async change => {
    db.actor = { ...db.actor, ...change };
    await expect(publish()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.row).toBeNull();
  });
  it("rejects actor identity switching inside a transaction", async () => {
    let n = 0;
    await expect(
      store().save(saveInput(), async () => ({
        ...baseActor(),
        id: ++n === 1 ? 12 : 13,
      }))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.row).toBeNull();
  });
  it.each([
    { mode: "sample" },
    { ownerUserId: 12 },
    { ownerUserId: null },
    { ownerUserId: "" },
    { stateVersion: 999 },
    { state: "not-json" },
    { stateBytes: SUPPLIER_INCENTIVE_MAX_BYTES + 1 },
    { stateBytes: 0 },
    { state: null },
  ])(
    "never treats corrupt/wrong-owner/oversize persisted rows as empty %j",
    async change => {
      await publish();
      db.row = { ...db.row!, ...change };
      await expect(store().read()).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
    }
  );
  it("rejects duplicate IDs, invalid action references, nonappend-only history and bad revision state", async () => {
    await publish();
    const original = structuredClone(db.row);
    for (const alter of [
      (r: Row) => {
        r.state.offers.push(structuredClone(r.state.offers[0]));
      },
      (r: Row) => {
        r.state.history[0].offerId = "00000000-0000-4000-8000-000000000099";
      },
      (r: Row) => {
        r.state.history[0].action = "updated";
      },
      (r: Row) => {
        r.state.history[0].at = "2026-12-22T00:00:00.000Z";
      },
      (r: Row) => {
        r.state.format = "other-dataset";
      },
    ]) {
      const row = structuredClone(original)!;
      alter(row);
      db.row = row;
      await expect(store().read()).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
    }
  });
  it("caps offers and append-only history instead of silently dropping records", async () => {
    await publish();
    const base = db.row!.state;
    const at = clock.toISOString();
    const offers = Array.from({ length: 500 }, (_, i) =>
      supplierIncentiveSchema.parse({
        ...base.offers[0],
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      })
    );
    const history = offers.map((o, i) => ({
      ...base.history[0],
      id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      offerId: o.id,
    }));
    db.row = {
      ...db.row,
      stateVersion: 500,
      state: {
        format: SUPPLIER_INCENTIVES_NAMESPACE,
        revision: 500,
        offers,
        history,
      },
    };
    await expect(publish()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    const one = offers[0];
    const full = Array.from(
      { length: SUPPLIER_INCENTIVE_MAX_ACTIONS },
      (_, i) => ({
        id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        offerId: one.id,
        action: i ? "updated" : "created",
        actorId: 12,
        at,
      })
    );
    db.row = {
      ...db.row,
      stateVersion: 2000,
      state: {
        format: SUPPLIER_INCENTIVES_NAMESPACE,
        revision: 2000,
        offers: [one],
        history: full,
      },
    };
    expect((await store().overview()).history).toHaveLength(100);
    await expect(
      store().save(
        saveInput({ expectedRevision: 2000, offerId: one.id }),
        authority
      )
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
  it("unavailable database and malformed SQL result fail closed with fixed safe messages", async () => {
    await expect(
      createSupplierIncentivesStore({ getDb: async () => null }).read()
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    db.failRead = true;
    await expect(store().read()).rejects.toMatchObject({
      message:
        "Incentives storage is unavailable. No offers have been changed.",
    });
    db.failRead = false;
    db.malformed = true;
    await expect(store().read()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it("accepts both flat TiDB and mysql2 row tuple read shapes", async () => {
    db.flatResults = true;
    await publish();
    expect((await store().read()).revision).toBe(1);
  });
});

describe("actual protected supplierIncentives routes with real default guards", () => {
  const supportSession = () => ({
    openId: "agent_12",
    appId: "jlt-portal",
    name: "Synthetic Target Agent",
    purpose: "portal_session",
    mfaVersion: 2,
    mfaVerified: false,
    impersonatedBy: 9,
    impersonatorMfaVersion: 3,
    sessionId: "A".repeat(43),
    supportImpersonation: {
      mode: "staff_support_v1",
      requestId: "10000000-0000-4000-8000-000000000001",
      parentSessionId: "B".repeat(43),
      parentMfaVerified: true,
      parentMfaVerifiedAt: Math.floor(clock.getTime() / 1000) - 60,
      parentExpiresAt: Math.floor(clock.getTime() / 1000) + 3600,
    },
    iat: Math.floor(clock.getTime() / 1000),
    exp: Math.floor(clock.getTime() / 1000) + 1800,
  });
  it("empty list and admin overview are read only; global middleware is retained", async () => {
    expect(await caller().list({})).toMatchObject({
      items: [],
      total: 0,
      page: 1,
      totalPages: 0,
      suppliers: [],
      destinations: [],
      asOf: "2026-12-23",
    });
    expect(await caller().adminOverview()).toEqual({
      revision: 0,
      offers: [],
      history: [],
    });
    expect(external.verify).toHaveBeenCalled();
    expect(external.authenticate).toHaveBeenCalled();
    expect(db.writes).toBe(0);
    await expect(caller(context(null)).list({})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
  it("actual save and archive routes return exactly the declared results with default fresh full admin guard", async () => {
    const result = await caller().save(saveInput());
    expect(result).toHaveProperty("offer.id");
    expect(
      await caller().archive({ id: result.offer.id, expectedRevision: 1 })
    ).toEqual({ revision: 2 });
    await expect(
      caller().archive({ id: result.offer.id, expectedRevision: 2 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.row?.state.history).toHaveLength(2);
  });
  it.each([
    { status: "published", details: "" },
    { status: "published", eligibility: "" },
    { status: "published", accessInstructions: "" },
    { sourceType: "hotel_group", supplierId: 7 },
    { sourceType: "supplier", supplierId: null },
    { offerType: "incentive" },
    { bookingFrom: "2026-02-30" },
    { accessUrl: "javascript:alert(1)" },
    { contactEmail: "invalid" },
    { title: "<img>" },
  ])(
    "actual save rejects malformed publication/source/capability inputs %j before any write",
    async changes => {
      await expect(
        caller().save(saveInput({ offer: draft(changes) }))
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(db.row).toBeNull();
      expect(db.writes).toBe(0);
    }
  );
  it("admin overview filtering preserves global revision/history and rejects ordinary agents", async () => {
    await publish();
    await publish(
      draft({ supplierId: 7, sourceType: "supplier", status: "published" })
    );
    const result = await caller().adminOverview({ supplierId: 7 });
    expect(result.revision).toBe(2);
    expect(result.offers).toHaveLength(1);
    expect(result.history).toHaveLength(2);
    db.actor.role = "agent";
    await expect(caller().adminOverview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      caller().save(saveInput({ expectedRevision: 2 }))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.row?.stateVersion).toBe(2);
  });
  it.each([
    { id: -1 },
    { isActive: false },
    { portalStatus: "cancelled" },
    { portalStatus: "paused" },
    { portalStatus: "suspended" },
    { portalStatus: "unknown" },
    { portalStatus: "in_notice", role: "admin" },
    { portalStatus: "in_notice", role: "super_admin" },
    { mustChangePassword: true },
    { isCron: true },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])("denies forbidden reader identity %j", async change => {
    const offer = await publish();
    const before = structuredClone(db.records);
    const writes = db.writes;
    db.actor = { ...db.actor, ...change };
    await expect(caller().list({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller().get({ id: offer.offer.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(writes);
  });
  it("accepts genuine onboarding ordinary readers but never onboarding admin writes", async () => {
    await publish();
    db.actor = { ...db.actor, role: "agent", portalStatus: "onboarding" };
    expect((await caller().list({})).total).toBe(1);
    await expect(
      caller().save(saveInput({ expectedRevision: 1 }))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("denies unpaired impersonation, missing verification, changed ownership and locked SDK errors", async () => {
    const offer = await publish();
    const before = structuredClone(db.records);
    const writes = db.writes;
    for (const value of [
      { impersonatedBy: 9 },
      { supportImpersonation: { scope: "support" } },
      { supportImpersonation: supportSession().supportImpersonation },
      { ...supportSession(), impersonatedBy: undefined },
      { ...supportSession(), impersonatedBy: 0 },
      { ...supportSession(), impersonatedBy: "9" },
      { ...supportSession(), impersonatedBy: null },
      { impersonatedBy: 9, supportImpersonation: null },
      null,
    ]) {
      external.verify.mockResolvedValue(value);
      external.authenticate.mockClear();
      await expect(caller().list({})).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller().get({ id: offer.offer.id })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller().adminOverview()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        caller().save(saveInput({ expectedRevision: 1 }))
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller().archive({ id: offer.offer.id, expectedRevision: 1 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(external.authenticate).not.toHaveBeenCalled();
    }
    external.verify.mockResolvedValue({});
    external.authenticate.mockResolvedValue({ ...db.actor, id: 99 });
    await expect(caller().list({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller().get({ id: offer.offer.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    external.authenticate.mockRejectedValue(new Error("SDK locked account"));
    await expect(caller().list({})).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    await expect(caller().get({ id: offer.offer.id })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(writes);
  });
  it.each(["active", "in_notice"])(
    "verified paired support reads for %s target agent retain own-stage and resource-only code restrictions",
    async portalStatus => {
      const linked = await publish(
        draft({ supplierId: 7, sourceType: "supplier", status: "published" })
      );
      const standalone = await publish();
      const upcoming = await publish(
        draft({ status: "published", bookingFrom: "2026-12-24" })
      );
      const hidden = [];
      for (const change of [
        { status: "draft" },
        { bookingUntil: "2026-12-22" },
      ])
        hidden.push(
          (await publish(draft({ status: "published", ...change }))).offer.id
        );
      const archived = await publish();
      await store().archive(
        { id: archived.offer.id, expectedRevision: db.row!.stateVersion },
        authority
      );
      hidden.push(archived.offer.id);
      const before = structuredClone(db.records);
      const writes = db.writes;
      db.actor = { ...baseActor(), role: "agent", portalStatus };
      db.stages = [
        { userId: 12, stage: 1 },
        { userId: 9, stage: 3 },
        { userId: 99, stage: 3 },
      ];
      external.verify.mockResolvedValue(supportSession());
      external.authenticate.mockClear();
      const ctx = context();
      const routes = caller(ctx);
      const list = await routes.list({});
      expect(list.total).toBe(3);
      expect(list.items.map(item => item.id).sort()).toEqual(
        [linked.offer.id, standalone.offer.id, upcoming.offer.id].sort()
      );
      expect(list.items.every(item => item.bookingCode === null)).toBe(true);
      expect(
        (await routes.get({ id: linked.offer.id })).bookingCode
      ).toBeNull();
      expect((await routes.get({ id: standalone.offer.id })).bookingCode).toBe(
        "OFFER-CODE"
      );
      expect(await routes.get({ id: upcoming.offer.id })).toMatchObject({
        bookingFrom: "2026-12-24",
        status: "published",
        bookingCode: "OFFER-CODE",
      });
      db.stages[0].stage = 2;
      expect((await routes.get({ id: linked.offer.id })).bookingCode).toBe(
        "OFFER-CODE"
      );
      expect(
        db.statements
          .filter(q => q.sql.includes("FROM agent_supplier_stages"))
          .map(q => q.params)
      ).toEqual([[12], [12]]);
      for (const id of hidden)
        await expect(routes.get({ id })).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
      expect(external.verify).toHaveBeenCalledWith("synthetic-session", {
        allowExpiredForLifecycle: true,
      });
      expect(external.authenticate).toHaveBeenCalledWith(ctx.req);
      expect(external.authenticate.mock.calls.length).toBeGreaterThan(2);
      external.resource.mockResolvedValue(resource());
      const stagesBefore = db.statements.filter(q =>
        q.sql.includes("FROM agent_supplier_stages")
      ).length;
      expect(
        (await routes.get({ id: linked.offer.id })).bookingCode
      ).toBeNull();
      expect(
        (await routes.get({ id: standalone.offer.id })).bookingCode
      ).toBeNull();
      expect(
        (await routes.get({ id: upcoming.offer.id })).bookingCode
      ).toBeNull();
      expect(
        (await routes.list({})).items.every(item => item.bookingCode === null)
      ).toBe(true);
      expect(
        db.statements.filter(q => q.sql.includes("FROM agent_supplier_stages"))
      ).toHaveLength(stagesBefore);
      await expect(routes.adminOverview()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        routes.save(saveInput({ expectedRevision: db.row!.stateVersion }))
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        routes.archive({
          id: linked.offer.id,
          expectedRevision: db.row!.stateVersion,
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(db.records).toEqual(before);
      expect(db.writes).toBe(writes);
      expect(external.forbidden).not.toHaveBeenCalled();
    }
  );
  it.each(["admin", "super_admin"])(
    "verified support claims never permit %s overview, save or archive",
    async role => {
      const offer = await publish();
      const before = structuredClone(db.records);
      const writes = db.writes;
      db.actor.role = role;
      external.verify.mockResolvedValue(supportSession());
      external.authenticate.mockClear();
      await expect(caller().adminOverview()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        caller().save(saveInput({ expectedRevision: 1 }))
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller().archive({ id: offer.offer.id, expectedRevision: 1 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(external.authenticate).not.toHaveBeenCalled();
      expect(db.records).toEqual(before);
      expect(db.writes).toBe(writes);
    }
  );
  it.each(["rejected", "revoked", "unverified", "malformed"])(
    "paired support metadata cannot override SDK %s delegation failure",
    async reason => {
      const offer = await publish();
      const before = structuredClone(db.records);
      const writes = db.writes;
      db.actor.role = "agent";
      external.verify.mockResolvedValue(
        reason === "malformed"
          ? { ...supportSession(), supportImpersonation: { scope: "support" } }
          : supportSession()
      );
      external.authenticate.mockRejectedValue(
        new Error(`SDK ${reason} support delegation`)
      );
      const ctx = context();
      await expect(caller(ctx).list({})).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
      });
      await expect(
        caller(ctx).get({ id: offer.offer.id })
      ).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
      });
      expect(external.authenticate).toHaveBeenCalledWith(ctx.req);
      expect(db.records).toEqual(before);
      expect(db.writes).toBe(writes);
    }
  );
  it("rechecks live SDK support revocation after storage before returning list or detail", async () => {
    const offer = await publish();
    const before = structuredClone(db.records);
    const writes = db.writes;
    db.actor.role = "agent";
    external.verify.mockResolvedValue(supportSession());
    const ctx = context();
    db.afterRead = () => {
      external.authenticate.mockRejectedValue(
        new Error("SDK support revoked during read")
      );
    };
    await expect(caller(ctx).list({})).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    external.authenticate.mockImplementation(async () =>
      structuredClone(db.actor)
    );
    await expect(caller(ctx).get({ id: offer.offer.id })).rejects.toMatchObject(
      {
        code: "INTERNAL_SERVER_ERROR",
      }
    );
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(writes);
  });
  it.each(["active", "in_notice"])(
    "ordinary active agent with %s portal status can list and get but cannot administer incentives",
    async portalStatus => {
      const offer = await publish();
      const before = structuredClone(db.records);
      const writes = db.writes;
      db.actor = { ...baseActor(), role: "agent", portalStatus };
      expect((await caller().list({})).items[0].id).toBe(offer.offer.id);
      expect((await caller().get({ id: offer.offer.id })).bookingCode).toBe(
        "OFFER-CODE"
      );
      await expect(caller().adminOverview()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        caller().save(saveInput({ expectedRevision: 1 }))
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller().archive({ id: offer.offer.id, expectedRevision: 1 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(db.records).toEqual(before);
      expect(db.writes).toBe(writes);
    }
  );
  it.each([
    { portalStatus: "paused" },
    { portalStatus: "cancelled" },
    { portalStatus: "suspended" },
    { isActive: false },
  ])(
    "ordinary and support target agents still deny lifecycle state %j",
    async change => {
      const offer = await publish();
      const before = structuredClone(db.records);
      const writes = db.writes;
      db.actor = { ...baseActor(), role: "agent", ...change };
      for (const session of [{ openId: "agent_12" }, supportSession()]) {
        external.verify.mockResolvedValue(session);
        await expect(caller().list({})).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        await expect(
          caller().get({ id: offer.offer.id })
        ).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
      }
      expect(db.records).toEqual(before);
      expect(db.writes).toBe(writes);
    }
  );
  it.each(["admin", "super_admin"])(
    "nonactive %s overview and mutations remain denied",
    async role => {
      const offer = await publish();
      const before = structuredClone(db.records);
      const writes = db.writes;
      db.actor = { ...baseActor(), role, portalStatus: "in_notice" };
      await expect(caller().adminOverview()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        caller().save(saveInput({ expectedRevision: 1 }))
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller().archive({ id: offer.offer.id, expectedRevision: 1 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(db.records).toEqual(before);
      expect(db.writes).toBe(writes);
    }
  );
  it("shows upcoming offers but filters draft/archived/expired/inactive/deleted sources before search/count/choices and get", async () => {
    const visible = await publish(
      draft({
        status: "published",
        bookingFrom: "2026-12-23",
        bookingUntil: "2026-12-23",
      })
    );
    const upcoming = await publish(
      draft({
        status: "published",
        bookingFrom: "2026-12-24",
        supplierName: "Upcoming Group",
        destinations: ["Future"],
      })
    );
    const hidden = [];
    for (const change of [
      { status: "draft", destinations: ["Draft"] },
      { bookingUntil: "2026-12-22", destinations: ["Expired"] },
      { supplierId: 7, sourceType: "supplier", destinations: ["Inactive"] },
    ])
      hidden.push(
        (await publish(draft({ status: "published", ...change }))).offer.id
      );
    const archived = await publish();
    await store().archive(
      { id: archived.offer.id, expectedRevision: db.row!.stateVersion },
      authority
    );
    hidden.push(archived.offer.id);
    db.suppliers[0].isActive = 0;
    const result = await caller().list({});
    expect(result.total).toBe(2);
    expect(result.items[0].id).toBe(visible.offer.id);
    expect(result.items[1].id).toBe(upcoming.offer.id);
    expect(result.destinations).toEqual(["France", "Future"]);
    expect(result.suppliers).toHaveLength(2);
    expect(result.items[0].bookingCode).toBeNull();
    expect(result.items[1].bookingCode).toBeNull();
    expect(await caller().get({ id: upcoming.offer.id })).toMatchObject({
      id: upcoming.offer.id,
      bookingFrom: "2026-12-24",
      status: "published",
    });
    expect((await caller().list({ search: "Future" })).total).toBe(1);
    expect(JSON.stringify(result)).not.toMatch(
      /history|actorId|MUST-NOT-SELECT/
    );
    for (const id of hidden)
      await expect(caller().get({ id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    expect((await caller().list({ search: "Inactive" })).total).toBe(0);
    db.suppliers = [];
    expect((await caller().list({})).total).toBe(2);
    for (const id of hidden)
      await expect(caller().get({ id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
  });
  it("filters complete catalogue across pages and returns stable unfiltered active choices", async () => {
    for (let i = 0; i < 28; i++)
      await publish(
        draft({
          status: "published",
          title: `Rate ${String(i).padStart(2, "0")}`,
          supplierName: i % 2 ? "Group B" : "Group A",
          destinations: [i % 2 ? "Italy" : "France"],
        })
      );
    const first = await caller().list({ page: 1, pageSize: 12 });
    const last = await caller().list({ page: 3, pageSize: 12 });
    expect(first.total).toBe(28);
    expect(last.items).toHaveLength(4);
    expect(first.suppliers).toEqual(last.suppliers);
    const filtered = await caller().list({
      destination: "Italy",
      page: 2,
      pageSize: 12,
    });
    expect(filtered.total).toBe(14);
    expect(filtered.items).toHaveLength(2);
    expect(filtered.destinations).toEqual(["France", "Italy"]);
    expect(
      (await caller().list({ supplierKey: "hotel_group:Group B" })).total
    ).toBe(14);
    await expect(caller().list({ pageSize: 51 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
  it("keeps London window filtering/counts/choices/asOf consistent when a request crosses midnight", async () => {
    const offer = await publish(
      draft({ status: "published", bookingUntil: "2026-12-23" })
    );
    let calls = 0;
    const result = await caller(context(), {
      now: () =>
        new Date(
          ++calls === 1 ? "2026-12-23T23:59:59Z" : "2026-12-24T00:00:01Z"
        ),
    }).list({});
    expect(calls).toBe(1);
    expect(result.asOf).toBe("2026-12-23");
    expect(result.items[0].id).toBe(offer.offer.id);
    expect(result.total).toBe(1);
    expect(result.suppliers).toHaveLength(1);
  });
  it("supports supplier ID and offer-type filters over the active catalogue", async () => {
    await publish(draft({ status: "published" }));
    const linked = await publish(
      draft({
        supplierId: 7,
        sourceType: "supplier",
        offerType: "incentive",
        status: "published",
      })
    );
    const result = await caller().list({
      supplierId: 7,
      offerType: "incentive",
    });
    expect(result.total).toBe(1);
    expect(result.items[0].id).toBe(linked.offer.id);
    expect(result.suppliers).toHaveLength(2);
    expect((await caller().list({ supplierKey: "supplier:7" })).total).toBe(1);
    expect((await caller().list({ supplierId: 99 })).total).toBe(0);
  });
  it("paginates the full current and upcoming published catalogue with consistent choices and filters for an ordinary agent", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 28; i++) {
      const result = await publish(
        draft({
          status: "published",
          title: `Rate ${String(i).padStart(2, "0")}`,
          supplierName: i % 2 ? "Upcoming Group" : "Current Group",
          destinations: [i % 2 ? "Italy" : "France"],
          bookingFrom: i % 2 ? "2026-12-24" : "2026-12-22",
          bookingUntil: i % 2 ? "2027-01-02" : "2026-12-23",
        })
      );
      ids.push(result.offer.id);
    }
    await publish(
      draft({
        status: "draft",
        supplierName: "Hidden draft",
        destinations: ["Hidden draft"],
      })
    );
    await publish(
      draft({
        status: "published",
        bookingUntil: "2026-12-22",
        supplierName: "Hidden expired",
        destinations: ["Hidden expired"],
      })
    );
    const before = structuredClone(db.records);
    const writes = db.writes;
    db.actor.role = "agent";
    const routes = caller();
    const pages = [];
    for (const page of [1, 2, 3])
      pages.push(await routes.list({ page, pageSize: 12 }));
    expect(pages.map(page => page.items.length)).toEqual([12, 12, 4]);
    expect(
      pages.every(page => page.total === 28 && page.totalPages === 3)
    ).toBe(true);
    expect(
      pages.flatMap(page => page.items.map(offer => offer.id)).sort()
    ).toEqual(ids.sort());
    expect(
      pages
        .flatMap(page => page.items)
        .every(offer => offer.bookingCode === null)
    ).toBe(true);
    expect(pages[0].suppliers.map(supplier => supplier.name)).toEqual([
      "Current Group",
      "Upcoming Group",
    ]);
    expect(pages[0].destinations).toEqual(["France", "Italy"]);
    const filtered = await routes.list({
      search: "Rate",
      supplierKey: "hotel_group:Upcoming Group",
      destination: "Italy",
      offerType: "agent_rate",
      page: 2,
      pageSize: 12,
    });
    expect(filtered).toMatchObject({ total: 14, totalPages: 2 });
    expect(filtered.items).toHaveLength(2);
    expect(
      filtered.items.every(
        offer =>
          isSupplierIncentiveVisible(offer, filtered.asOf) &&
          !isSupplierIncentiveActive(offer, filtered.asOf)
      )
    ).toBe(true);
    expect(filtered.suppliers).toEqual(pages[0].suppliers);
    expect(filtered.destinations).toEqual(pages[0].destinations);
    expect((await routes.list({ page: 4 })).items).toEqual([]);
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(writes);
    expect(external.forbidden).not.toHaveBeenCalled();
  });
  it("direct upcoming UUID detail preserves saved dates and own-stage resource and authentication guards without granting active eligibility", async () => {
    const linked = await publish(
      draft({
        supplierId: 7,
        sourceType: "supplier",
        status: "published",
        bookingFrom: "2026-12-24",
        bookingUntil: "2027-01-02",
      })
    );
    const before = structuredClone(db.records);
    const writes = db.writes;
    db.actor.role = "agent";
    db.stages = [
      { userId: 12, stage: 1 },
      { userId: 99, stage: 3 },
    ];
    const ctx = context();
    const routes = caller(ctx);
    const detail = await routes.get({ id: linked.offer.id });
    expect(detail).toMatchObject({
      id: linked.offer.id,
      bookingFrom: "2026-12-24",
      bookingUntil: "2027-01-02",
      status: "published",
      bookingCode: null,
    });
    expect(isSupplierIncentiveVisible(detail, "2026-12-23")).toBe(true);
    expect(isSupplierIncentiveActive(detail, "2026-12-23")).toBe(false);
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store"
    );
    db.stages[0].stage = 2;
    expect((await routes.get({ id: linked.offer.id })).bookingCode).toBe(
      "OFFER-CODE"
    );
    expect(
      (await routes.list({ supplierId: 7 })).items[0].bookingCode
    ).toBeNull();
    expect(
      db.statements
        .filter(q => q.sql.includes("FROM agent_supplier_stages"))
        .every(q => JSON.stringify(q.params) === "[12]")
    ).toBe(true);
    external.resource.mockResolvedValue(resource());
    const stageReads = db.statements.filter(q =>
      q.sql.includes("FROM agent_supplier_stages")
    ).length;
    expect((await routes.get({ id: linked.offer.id })).bookingCode).toBeNull();
    expect(
      db.statements.filter(q => q.sql.includes("FROM agent_supplier_stages"))
    ).toHaveLength(stageReads);
    external.resource.mockResolvedValue(resource(false));
    await expect(routes.get({ id: linked.offer.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    external.resource.mockResolvedValue(ordinary());
    await expect(routes.get({ id: "not-a-uuid" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      routes.get({ id: "00000000-0000-4000-8000-000000000099" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(context(null)).get({ id: linked.offer.id })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    db.actor.isActive = false;
    await expect(routes.get({ id: linked.offer.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(writes);
    expect(external.forbidden).not.toHaveBeenCalled();
  });
  it("real list and direct detail use inclusive UK expiry at BST midnight while upcoming offers remain visible", async () => {
    clock = new Date("2026-06-30T22:59:59Z");
    const current = await publish(
      draft({
        status: "published",
        supplierName: "Ending Group",
        destinations: ["France"],
        bookingFrom: "2026-06-01",
        bookingUntil: "2026-06-30",
      })
    );
    const upcoming = await publish(
      draft({
        status: "published",
        supplierName: "Upcoming Group",
        destinations: ["Italy"],
        bookingFrom: "2026-07-02",
        bookingUntil: "2026-07-03",
      })
    );
    const before = structuredClone(db.records);
    const writes = db.writes;
    db.actor.role = "agent";
    const routes = caller();
    expect(await routes.list({})).toMatchObject({
      total: 2,
      asOf: "2026-06-30",
      destinations: ["France", "Italy"],
    });
    expect((await routes.get({ id: current.offer.id })).bookingUntil).toBe(
      "2026-06-30"
    );
    clock = new Date("2026-06-30T23:00:00Z");
    const after = await routes.list({});
    expect(after).toMatchObject({
      total: 1,
      totalPages: 1,
      asOf: "2026-07-01",
      destinations: ["Italy"],
      suppliers: [
        { key: "hotel_group:Upcoming Group", name: "Upcoming Group" },
      ],
    });
    expect(after.items[0].id).toBe(upcoming.offer.id);
    await expect(routes.get({ id: current.offer.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const detail = await routes.get({ id: upcoming.offer.id });
    expect(detail.bookingFrom).toBe("2026-07-02");
    expect(isSupplierIncentiveActive(detail, after.asOf)).toBe(false);
    expect(db.records).toEqual(before);
    expect(db.writes).toBe(writes);
  });
  it("uses only own existing agent stage for linked detail codes and never exposes codes in list", async () => {
    const first = await publish(
      draft({ supplierId: 7, sourceType: "supplier", status: "published" })
    );
    db.actor.role = "agent";
    expect((await caller().get({ id: first.offer.id })).bookingCode).toBeNull();
    db.stages = [
      { userId: 12, stage: 2 },
      { userId: 99, stage: 3 },
    ];
    expect((await caller().get({ id: first.offer.id })).bookingCode).toBe(
      "OFFER-CODE"
    );
    expect((await caller().list({})).items[0].bookingCode).toBeNull();
    expect(
      db.statements
        .filter(q => q.sql.includes("FROM agent_supplier_stages"))
        .every(q => JSON.stringify(q.params) === "[12]")
    ).toBe(true);
    db.suppliers[0].credentialStage = 3;
    expect((await caller().get({ id: first.offer.id })).bookingCode).toBeNull();
    expect(
      JSON.stringify(await caller().get({ id: first.offer.id }))
    ).not.toContain("MUST-NOT-SELECT");
  });
  it("fails closed for ambiguous or malformed stage rows without granting codes", async () => {
    const offer = await publish(
      draft({ supplierId: 7, sourceType: "supplier", status: "published" })
    );
    db.actor.role = "agent";
    for (const stages of [
      [
        { userId: 12, stage: 2 },
        { userId: 12, stage: 3 },
      ],
      [{ userId: 12, stage: 99 }],
      [{ userId: 12, stage: "3" }],
    ]) {
      db.stages = stages;
      await expect(caller().get({ id: offer.offer.id })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
  });
  it("standalone published code is offer content, not a stage/password grant; resource staff see no codes or stage reads", async () => {
    const first = await publish(draft({ status: "published" }));
    db.actor.role = "agent";
    expect((await caller().get({ id: first.offer.id })).bookingCode).toBe(
      "OFFER-CODE"
    );
    external.resource.mockResolvedValue(resource());
    const before = db.statements.filter(q =>
      q.sql.includes("agent_supplier_stages")
    ).length;
    expect((await caller().get({ id: first.offer.id })).bookingCode).toBeNull();
    expect((await caller().list({})).items[0].bookingCode).toBeNull();
    expect(
      db.statements.filter(q => q.sql.includes("agent_supplier_stages"))
    ).toHaveLength(before);
    await expect(caller().adminOverview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("resource staff linked codes remain null without own or owner stage lookup", async () => {
    const first = await publish(
      draft({ supplierId: 7, sourceType: "supplier", status: "published" })
    );
    db.actor.role = "agent";
    external.resource.mockResolvedValue(resource());
    db.stages = [
      { userId: 12, stage: 3 },
      { userId: 99, stage: 3 },
    ];
    expect((await caller().get({ id: first.offer.id })).bookingCode).toBeNull();
    expect(
      db.statements.some(q => q.sql.includes("FROM agent_supplier_stages"))
    ).toBe(false);
    for (const access of [resource(false), resource(true, false)]) {
      external.resource.mockResolvedValue(access);
      await expect(caller().list({})).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller().get({ id: first.offer.id })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
  });
  it("rechecks fresh reader/resource authority after async storage and fails closed on changed identity", async () => {
    await publish();
    const ctx = context();
    db.afterRead = () => {
      db.actor.id = 99;
    };
    await expect(caller(ctx).list({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    db.afterRead = undefined;
    db.actor = { ...baseActor(), role: "agent" };
    let n = 0;
    external.resource.mockImplementation(async () =>
      ++n >= 3 ? resource(false) : ordinary()
    );
    const id = db.row!.state.offers[0].id;
    await expect(caller().get({ id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("admin save rollback uses the real repeated agreement admin guard and actual actor row lock", async () => {
    db.afterWrite = () => {
      external.verify.mockResolvedValue({ impersonatedBy: 9 });
    };
    await expect(caller().save(saveInput())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(db.row).toBeNull();
    expect(external.authenticate.mock.calls.length).toBeGreaterThan(2);
  });
  it("applies Cache-Control private/no-store and permits no provider operations", async () => {
    const ctx = context();
    await caller(ctx).adminOverview();
    await caller(ctx).list({});
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store"
    );
    expect(external.forbidden).not.toHaveBeenCalled();
  });
});
