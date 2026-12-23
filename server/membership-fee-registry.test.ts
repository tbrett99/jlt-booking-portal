import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  businessStaffMemberships,
  contractTemplates,
  managementHqDatasets,
  termsVersions,
  users,
} from "../drizzle/schema";
import { COOKIE_NAME } from "../shared/const";
import { getCurrentAgreementFeeSchedule } from "../shared/agreement-fee-schedule";
import {
  MEMBERSHIP_FEE_MAX_PUBLICATIONS,
  buildFeeRegistryOverview,
  londonCalendarDate,
  londonMidnightIso,
  membershipFeeDraftSchema,
  publishMembershipFeesInputSchema,
} from "../shared/membership-fee-management";

const boundary = vi.hoisted(() => ({
  getDb: vi.fn(),
  authenticate: vi.fn(),
  verify: vi.fn(),
  forbidden: vi.fn(() => {
    throw new Error("Unexpected real provider/driver boundary");
  }),
}));
vi.mock("./db", () => ({ getDb: boundary.getDb }));
vi.mock("./_core/sdk", () => ({
  sdk: {
    authenticateRequest: boundary.authenticate,
    verifySession: boundary.verify,
  },
}));
vi.mock("./storage", () => ({
  storagePutEncrypted: boundary.forbidden,
  storageGetRawBounded: boundary.forbidden,
  decryptPrivateStoragePayload: boundary.forbidden,
}));
vi.mock("./signed-agreement-pdf", () => ({
  inspectAgreementPdf: boundary.forbidden,
  validateDrawnSignature: boundary.forbidden,
  buildSignedAgreementPdfs: boundary.forbidden,
}));
vi.mock("mysql2/promise", () => ({
  default: {
    createPool: boundary.forbidden,
    createConnection: boundary.forbidden,
  },
}));
vi.mock("resend", () => ({
  Resend: class {
    constructor() {
      boundary.forbidden();
    }
  },
}));

import {
  createMembershipFeeRegistry,
  MEMBERSHIP_FEE_REGISTRY_NAMESPACE,
  readMembershipFeeSchedule,
  readMembershipFeeRegistry,
} from "./membership-fee-registry";
import { createTermsFeesRouter, termsFeesRouter } from "./terms-fees-router";
import { saveFrozenTermsVersion } from "./signed-agreements";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

const dialect = new MySqlDialect();
const SECRET = "synthetic-fee-integrity-secret-only";
const baseActor = () => ({
  id: 12,
  name: "Synthetic Admin",
  email: "admin@example.test",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  isCron: false,
});
const draft = () => {
  const { version: _version, ...schedule } = structuredClone(
    getCurrentAgreementFeeSchedule()
  );
  return schedule;
};
const input = (overrides: Record<string, unknown> = {}) => ({
  expectedRevision: 0,
  effectiveDate: "2027-01-02",
  confirmed: true,
  reason: "Approved standard fee revision",
  prices: draft().prices,
  ...overrides,
});
type Row = Record<string, any>;
const snapshotRecords = (records: Map<any, Row[]>) =>
  new Map(
    Array.from(records, ([table, rows]) => [table, structuredClone(rows)])
  );
class FakeSqlDb {
  row: Row | null = null;
  actor: Row = baseActor();
  records = new Map<any, Row[]>([
    [
      termsVersions,
      [
        {
          id: 5,
          versionLabel: "Actual terms",
          sentAt: new Date("2026-12-20T10:00:00Z"),
          deadline: null,
          isActive: true,
          documentKey: "do-not-expose",
          documentUrl: "registered-url",
        },
      ],
    ],
    [
      contractTemplates,
      [
        {
          id: 7,
          name: "Actual contract",
          pdfUrl: "https://example.test/contract.pdf",
          pdfKey: "do-not-expose",
          isActive: true,
        },
      ],
    ],
    [
      managementHqDatasets,
      [
        {
          datasetId: "independent-other-namespace",
          state: {
            discounts: [123],
            collectionDay: 15,
            signupsUnderway: [{ fee: 123 }],
            subscriptions: [{ fee: 456 }],
            evidence: "unchanged",
          },
        },
      ],
    ],
  ]);
  trace: string[] = [];
  writes = 0;
  failRead = false;
  malformedRows = false;
  failWrite = false;
  casFails = false;
  afterRead?: () => void;
  afterWrite?: () => void;
  afterSelect?: (table: any) => void;
  tail: Promise<unknown> = Promise.resolve();
  select(projection?: Row) {
    return this.selectQuery(projection, () => this.row);
  }
  selectQuery(projection: Row | undefined, getRow: () => Row | null) {
    let table: any,
      condition: any,
      limit = Infinity;
    const self = this;
    const query: any = {
      from(value: any) {
        table = value;
        return query;
      },
      where(value: any) {
        condition = value;
        return query;
      },
      limit(value: number) {
        limit = value;
        return query;
      },
      for(value: string) {
        self.trace.push(`lock:${value}:${getTableName(table)}`);
        return query;
      },
      then(resolve: any, reject: any) {
        return Promise.resolve()
          .then(() => {
            if (self.failRead) throw new Error("Synthetic SQL read failure");
            const params = condition
              ? dialect.sqlToQuery(condition).params
              : [];
            self.trace.push(`select:${getTableName(table)}`);
            let rows: Row[];
            if (table === users)
              rows = self.actor.id === params[0] ? [self.actor] : [];
            else if (table === businessStaffMemberships) rows = [];
            else if (table === termsVersions || table === contractTemplates)
              rows = (self.records.get(table) ?? []).filter(
                row => row.isActive === params[0]
              );
            else if (table === managementHqDatasets)
              rows = [
                ...(self.records.get(table) ?? []),
                ...([getRow()].filter(Boolean) as Row[]),
              ].filter(row => row.datasetId === params[0]);
            else throw new Error(`Unexpected table ${getTableName(table)}`);
            const output = rows
              .slice(0, limit)
              .map(row =>
                projection
                  ? Object.fromEntries(
                      Object.keys(projection).map(key => [
                        key,
                        row[key] ?? null,
                      ])
                    )
                  : structuredClone(row)
              );
            self.afterSelect?.(table);
            return output;
          })
          .then(resolve, reject);
      },
    };
    return query;
  }
  async execute(statement: any) {
    return this.executeQuery(
      statement,
      false,
      () => this.row,
      value => {
        this.row = value;
      }
    );
  }
  async executeQuery(
    statement: any,
    transaction: boolean,
    getRow: () => Row | null,
    setRow: (value: Row) => void
  ) {
    const query = dialect.sqlToQuery(statement);
    this.trace.push(query.sql);
    if (query.sql.startsWith("SELECT datasetId")) {
      if (this.failRead) throw new Error("Synthetic SQL read failure");
      if (this.malformedRows) return [{ affectedRows: 1 }];
      expect(query.params).toContain(MEMBERSHIP_FEE_REGISTRY_NAMESPACE);
      const row = getRow();
      const result = [
        row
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
          : [],
        [],
      ];
      this.afterRead?.();
      return result;
    }
    if (query.sql.startsWith("INSERT IGNORE")) {
      expect(transaction).toBe(true);
      expect(query.params[0]).toBe(MEMBERSHIP_FEE_REGISTRY_NAMESPACE);
      if (this.failWrite) throw new Error("Synthetic SQL write failure");
      if (this.casFails || getRow()) return [{ affectedRows: 0 }];
      setRow({
        datasetId: query.params[0],
        mode: "live",
        ownerUserId: 0,
        stateVersion: query.params[1],
        state: JSON.parse(String(query.params[2])),
        updatedAt: query.params[3],
      });
      this.writes++;
      this.afterWrite?.();
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL ${query.sql}`);
  }
  updateQuery(
    table: any,
    getRow: () => Row | null,
    setRow: (value: Row) => void
  ) {
    expect(table).toBe(managementHqDatasets);
    return {
      set: (values: Row) => ({
        where: async (condition: any) => {
          const params = dialect.sqlToQuery(condition).params;
          expect(params).toEqual([
            MEMBERSHIP_FEE_REGISTRY_NAMESPACE,
            "live",
            0,
            getRow()?.stateVersion,
          ]);
          if (this.failWrite) throw new Error("Synthetic SQL update failure");
          if (
            this.casFails ||
            !getRow() ||
            getRow()?.stateVersion !== params.at(-1)
          )
            return [{ affectedRows: 0 }];
          setRow({ ...getRow(), ...structuredClone(values) });
          this.writes++;
          this.afterWrite?.();
          return [{ affectedRows: 1 }];
        },
      }),
    };
  }
  insert(table: any) {
    return {
      values: async (value: Row) => {
        expect(table).toBe(managementHqDatasets);
        this.records.get(table)!.push(structuredClone(value));
        this.writes++;
        return [{ affectedRows: 1 }];
      },
    };
  }
  async transaction<T>(fn: (tx: any) => Promise<T>, options: any): Promise<T> {
    expect(options).toEqual({ isolationLevel: "serializable" });
    const run = this.tail.then(async () => {
      let local = structuredClone(this.row);
      const getRow = () => local,
        setRow = (value: Row) => {
          local = value;
        };
      const result = await fn({
        select: (projection?: Row) => this.selectQuery(projection, getRow),
        execute: (statement: any) =>
          this.executeQuery(statement, true, getRow, setRow),
        update: (table: any) => this.updateQuery(table, getRow, setRow),
      });
      this.row = local;
      return result;
    });
    this.tail = run.catch(() => {});
    return run;
  }
}
let db: FakeSqlDb;
let clock: Date;
const registry = () =>
  createMembershipFeeRegistry({ getDb: async () => db, now: () => clock });
const authority = async () => structuredClone(db.actor) as any;
const context = (actor = db.actor) =>
  ({
    user: structuredClone(actor),
    req: { headers: { cookie: `${COOKIE_NAME}=synthetic-session` } },
    res: { setHeader: vi.fn() },
  }) as any;
const caller = () =>
  createTermsFeesRouter({ now: () => clock }).createCaller(context());
function signState(state: Row) {
  const canonical = (value: any): any =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, item]) => [key, canonical(item)])
          )
        : value;
  const { integrityMac: _mac, ...body } = state;
  return {
    ...body,
    integrityMac: createHmac("sha256", SECRET)
      .update(
        `${MEMBERSHIP_FEE_REGISTRY_NAMESPACE}\n${JSON.stringify(canonical(body))}`
      )
      .digest("hex"),
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  process.env.JWT_SECRET = SECRET;
  db = new FakeSqlDb();
  clock = new Date("2026-12-22T23:50:00Z");
  boundary.getDb.mockImplementation(async () => db);
  boundary.authenticate.mockImplementation(async () =>
    structuredClone(db.actor)
  );
  boundary.verify.mockResolvedValue({});
});
afterEach(() => {
  expect(boundary.forbidden).not.toHaveBeenCalled();
  delete process.env.JWT_SECRET;
});

describe("real membership fee registry over isolated SQL", () => {
  it("reads absent row as exact detached frozen v2 without any writes or secret", async () => {
    delete process.env.JWT_SECRET;
    const service = registry();
    const overview = await service.getMembershipFeeOverview();
    expect(overview).toEqual({
      revision: 0,
      current: getCurrentAgreementFeeSchedule(),
      publications: [],
    });
    expect(await service.readMembershipFeeRegistry()).toEqual({
      revision: 0,
      publications: [],
    });
    expect(await readMembershipFeeRegistry(db)).toEqual({
      revision: 0,
      publications: [],
    });
    expect(
      await readMembershipFeeSchedule(new Date("2018-01-01Z"), db)
    ).toEqual(getCurrentAgreementFeeSchedule());
    expect(Object.isFrozen(overview.current.prices[0])).toBe(true);
    expect(Object.isFrozen(overview.current.prices)).toBe(true);
    expect(Object.isFrozen(overview.publications)).toBe(true);
    expect(db.row).toBeNull();
    expect(db.writes).toBe(0);
  });
  it("publishes an immutable uniquely versioned future schedule and preserves every other namespace and document", async () => {
    const service = registry();
    const before = snapshotRecords(db.records);
    const pending = input();
    const resultPromise = service.publishMembershipFees(pending, authority);
    pending.prices[0].joiningFeePence = 1;
    const overview = await resultPromise;
    expect(overview.current).toEqual(getCurrentAgreementFeeSchedule());
    expect(overview.revision).toBe(1);
    const publication = overview.publications[0];
    expect(publication).toMatchObject({
      effectiveFrom: "2027-01-02T00:00:00.000Z",
      publishedAt: clock.toISOString(),
      publishedById: 12,
      reason: "Approved standard fee revision",
    });
    expect(publication.schedule.prices[0].joiningFeePence).toBe(69_700);
    expect(publication.schedule.version).toMatch(
      /^membership-fees-2027-01-02-[a-f0-9-]{36}$/
    );
    expect(publication.schedule.version.length).toBeLessThanOrEqual(64);
    expect(Object.isFrozen(publication)).toBe(true);
    expect(Object.isFrozen(publication.schedule.prices[1])).toBe(true);
    expect(db.records).toEqual(before);
    expect(db.trace.some(query => query.includes("FOR UPDATE"))).toBe(true);
    expect(db.trace).toContain("lock:update:users");
    expect(
      await service.readMembershipFeeSchedule(
        new Date("2027-01-01T23:59:59.999Z")
      )
    ).toEqual(getCurrentAgreementFeeSchedule());
    expect(
      await service.readMembershipFeeSchedule(
        new Date(publication.effectiveFrom)
      )
    ).toEqual(publication.schedule);
    const second = await service.publishMembershipFees(
      input({ expectedRevision: 1, effectiveDate: "2027-02-01" }),
      authority
    );
    expect(second.publications[0]).toEqual(publication);
    expect(second.publications[1].schedule.version).not.toBe(
      publication.schedule.version
    );
    const saved = await service.readMembershipFeeRegistry();
    expect(saved.publications[0]).not.toBe(db.row!.state.publications[0]);
  });
  it("allows just one concurrent first publisher and one concurrent later publisher with CAS", async () => {
    const service = registry();
    const first = await Promise.allSettled([
      service.publishMembershipFees(input(), authority),
      service.publishMembershipFees(input(), authority),
    ]);
    expect(first.filter(result => result.status === "fulfilled")).toHaveLength(
      1
    );
    expect(first.find(result => result.status === "rejected")).toMatchObject({
      reason: { code: "CONFLICT" },
    });
    const later = await Promise.allSettled([
      service.publishMembershipFees(
        input({ expectedRevision: 1, effectiveDate: "2027-03-01" }),
        authority
      ),
      service.publishMembershipFees(
        input({ expectedRevision: 1, effectiveDate: "2027-04-01" }),
        authority
      ),
    ]);
    expect(later.filter(result => result.status === "fulfilled")).toHaveLength(
      1
    );
    expect(db.row!.state.publications).toHaveLength(2);
  });
  it.each([
    "2026-12-21",
    "2026-12-22",
    "2027-02-30",
    "2027-13-01",
    "2027-1-01",
    "2027-01-01T00:00:00Z",
  ])(
    "rejects past, today or invalid day %s without writing",
    async effectiveDate => {
      await expect(
        registry().publishMembershipFees(input({ effectiveDate }), authority)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(db.row).toBeNull();
      expect(db.writes).toBe(0);
    }
  );
  it("uses calendar tomorrow across BST, not UTC today or a 24-hour delay", async () => {
    clock = new Date("2027-06-01T23:30:00Z"); // June 2 in London.
    await expect(
      registry().publishMembershipFees(
        input({ effectiveDate: "2027-06-02" }),
        authority
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const result = await registry().publishMembershipFees(
      input({ effectiveDate: "2027-06-03" }),
      authority
    );
    expect(result.publications[0].effectiveFrom).toBe(
      "2027-06-02T23:00:00.000Z"
    );
  });
  it("resolves summer midnight and both DST transitions exactly", async () => {
    const service = registry();
    for (const [effectiveDate, effectiveFrom, revision] of [
      ["2027-03-28", "2027-03-28T00:00:00.000Z", 0],
      ["2027-03-29", "2027-03-28T23:00:00.000Z", 1],
      ["2027-10-31", "2027-10-30T23:00:00.000Z", 2],
      ["2027-11-01", "2027-11-01T00:00:00.000Z", 3],
    ] as const) {
      const result = await service.publishMembershipFees(
        input({ effectiveDate, expectedRevision: revision }),
        authority
      );
      const publication = result.publications.at(-1)!;
      expect(publication.effectiveFrom).toBe(effectiveFrom);
      expect(
        (await service.readMembershipFeeSchedule(new Date(effectiveFrom)))
          .version
      ).toBe(publication.schedule.version);
      expect(
        (
          await service.readMembershipFeeSchedule(
            new Date(Date.parse(effectiveFrom) - 1)
          )
        ).version
      ).not.toBe(publication.schedule.version);
    }
  });
  it("rejects equal/backdated publication dates and stale revisions; does not cancel previous history", async () => {
    const service = registry();
    await service.publishMembershipFees(input(), authority);
    const before = structuredClone(db.row);
    for (const effectiveDate of ["2027-01-01", "2027-01-02"])
      await expect(
        service.publishMembershipFees(
          input({ expectedRevision: 1, effectiveDate }),
          authority
        )
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      service.publishMembershipFees(
        input({ effectiveDate: "2027-02-01" }),
        authority
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.row).toEqual(before);
  });
  it.each([false, "true", 1, undefined, null])(
    "requires Boolean literal true confirmation, got %s",
    async confirmed => {
      await expect(
        registry().publishMembershipFees(input({ confirmed }), authority)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(db.writes).toBe(0);
    }
  );
  it("rejects unsafe amounts, extra keys, caller versions and totals below Solo", async () => {
    const invalidDrafts = [
      { currency: "EUR" },
      { vatIncluded: false },
      { version: "caller-version" },
      { discounts: [] },
      ...[0, -1, 1.5, 100_000_000, Infinity, NaN].map(value => {
        const prices = draft().prices;
        prices[0].joiningFeePence = value;
        return { prices };
      }),
      (() => {
        const prices = draft().prices;
        prices[1].joiningFeePence = 1;
        return { prices };
      })(),
      (() => {
        const prices = draft().prices;
        prices[1].businessClassMonthlyPence = 1;
        return { prices };
      })(),
      (() => {
        const prices = draft().prices;
        prices.reverse();
        return { prices };
      })(),
    ];
    for (const invalid of invalidDrafts)
      await expect(
        registry().publishMembershipFees(input(invalid), authority)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.writes).toBe(0);
  });
  it("accepts all nine independently editable positive prices without requiring matching BC and FC increments", async () => {
    const prices = draft().prices;
    prices[2].firstClassMonthlyPence += 1;
    const overview = await registry().publishMembershipFees(
      input({ prices }),
      authority
    );
    expect(overview.publications[0].schedule.prices).toEqual(prices);
  });
  it("fails closed on missing database, malformed SQL rows and every read/write failure", async () => {
    boundary.getDb.mockResolvedValue(null);
    await expect(readMembershipFeeSchedule()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    db.failRead = true;
    await expect(registry().readMembershipFeeRegistry()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    db.failRead = false;
    db.malformedRows = true;
    await expect(registry().readMembershipFeeRegistry()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    db.malformedRows = false;
    db.failWrite = true;
    await expect(
      registry().publishMembershipFees(input(), authority)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(db.row).toBeNull();
  });
  it("fails closed on invalid resolution dates, without consulting or seeding DB", async () => {
    await expect(
      registry().readMembershipFeeSchedule(new Date(NaN))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      registry().readMembershipFeeSchedule("2027-01-01" as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.trace).toEqual([]);
  });
  it("requires integrity secret to publish or read saved state and rolls back secret replacement", async () => {
    const service = registry();
    delete process.env.JWT_SECRET;
    await expect(
      service.publishMembershipFees(input(), authority)
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(db.row).toBeNull();
    process.env.JWT_SECRET = SECRET;
    await service.publishMembershipFees(input(), authority);
    const before = structuredClone(db.row);
    delete process.env.JWT_SECRET;
    await expect(service.readMembershipFeeRegistry()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    process.env.JWT_SECRET = SECRET;
    db.afterWrite = () => {
      process.env.JWT_SECRET = "replaced-secret";
    };
    await expect(
      service.publishMembershipFees(
        input({ expectedRevision: 1, effectiveDate: "2027-02-01" }),
        authority
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.row).toEqual(before);
  });
  it("rejects corrupt/tampered rows, malformed state, wrong namespace/owner/mode/revision and oversized state", async () => {
    const service = registry();
    await service.publishMembershipFees(input(), authority);
    const valid = structuredClone(db.row!);
    const changes = [
      (row: Row) => {
        row.state.publications[0].schedule.prices[0].joiningFeePence++;
      },
      (row: Row) => {
        row.state.publications[0].reason = "Tampered";
      },
      (row: Row) => {
        row.state = "{bad-json";
      },
      (row: Row) => {
        row.state = null;
      },
      (row: Row) => {
        row.stateVersion = 2;
      },
      (row: Row) => {
        row.mode = "sample";
      },
      (row: Row) => {
        row.ownerUserId = 12;
      },
      (row: Row) => {
        row.datasetId = "wrong-namespace";
      },
      (row: Row) => {
        row.stateBytes = 600_000;
      },
      (row: Row) => {
        row.state.integrityMac = "0".repeat(64);
      },
      (row: Row) => {
        row.state.extra = true;
      },
    ];
    for (const change of changes) {
      db.row = structuredClone(valid);
      change(db.row);
      await expect(service.readMembershipFeeRegistry()).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      await expect(
        service.publishMembershipFees(
          input({ expectedRevision: 1, effectiveDate: "2027-02-01" }),
          authority
        )
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    }
  });
  it("checks semantic validity even with a correctly recomputed MAC", async () => {
    await registry().publishMembershipFees(input(), authority);
    const valid = structuredClone(db.row!);
    for (const change of [
      (state: Row) => {
        state.publications[0].effectiveFrom = "2027-01-02T12:00:00.000Z";
      },
      (state: Row) => {
        state.publications[0].publishedAt = "2027-01-02T00:00:00.000Z";
      },
      (state: Row) => {
        state.publications[0].schedule.prices[0].joiningFeePence = 0;
      },
      (state: Row) => {
        state.publications.push(structuredClone(state.publications[0]));
        state.revision = 2;
      },
    ]) {
      db.row = structuredClone(valid);
      change(db.row!.state);
      db.row!.stateVersion = db.row!.state.revision;
      db.row!.state = signState(db.row!.state);
      await expect(
        registry().readMembershipFeeRegistry()
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    }
  });
  it("fails publication on zero-row insert/update CAS and leaves state unchanged", async () => {
    db.casFails = true;
    await expect(
      registry().publishMembershipFees(input(), authority)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.row).toBeNull();
    db.casFails = false;
    await registry().publishMembershipFees(input(), authority);
    const before = structuredClone(db.row);
    db.casFails = true;
    await expect(
      registry().publishMembershipFees(
        input({ expectedRevision: 1, effectiveDate: "2027-02-01" }),
        authority
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.row).toEqual(before);
  });
  it("bounds history at 200 without dropping old publications", async () => {
    const service = registry();
    await service.publishMembershipFees(input(), authority);
    const initial = db.row!.state.publications[0];
    const publications = Array.from(
      { length: MEMBERSHIP_FEE_MAX_PUBLICATIONS },
      (_, index) => {
        const day = new Date(Date.UTC(2027, 0, 2 + index))
          .toISOString()
          .slice(0, 10);
        return {
          ...structuredClone(initial),
          schedule: {
            ...structuredClone(initial.schedule),
            version: `membership-fees-${day}-${index}`,
          },
          effectiveFrom: londonMidnightIso(day),
        };
      }
    );
    db.row!.state = signState({
      format: "membership-fee-registry-v1",
      revision: 200,
      publications,
    });
    db.row!.stateVersion = 200;
    const before = structuredClone(db.row);
    await expect(
      service.publishMembershipFees(
        input({ expectedRevision: 200, effectiveDate: "2028-01-01" }),
        authority
      )
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(db.row).toEqual(before);
    expect(
      (await service.readMembershipFeeRegistry()).publications
    ).toHaveLength(200);
  });
  it.each([
    { role: "agent" },
    { isActive: false },
    { portalStatus: "suspended" },
    { portalStatus: "onboarding" },
    { isCron: true },
    { id: -1 },
    { mustChangePassword: true },
    { email: READ_ONLY_PORTAL_EMAIL },
  ])("rejects non-human/non-active publication actor %j", async changes => {
    Object.assign(db.actor, changes);
    await expect(
      registry().publishMembershipFees(input(), authority)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.writes).toBe(0);
  });
  it("rolls back when authority changes during locked read or after writing", async () => {
    db.afterRead = () => {
      db.actor.isActive = false;
    };
    await expect(
      registry().publishMembershipFees(input(), authority)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.row).toBeNull();
    db.afterRead = undefined;
    db.actor = baseActor();
    db.afterWrite = () => {
      db.actor.role = "agent";
    };
    await expect(
      registry().publishMembershipFees(input(), authority)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.row).toBeNull();
  });
});

describe("protected real termsFees router and genuine agreement admin authority", () => {
  it("getOverview reads actual active metadata with zero writes, no queue reads and no keys", async () => {
    const before = snapshotRecords(db.records);
    const ctx = context();
    const overview = await createTermsFeesRouter({ now: () => clock })
      .createCaller(ctx)
      .getOverview();
    expect(overview).toEqual({
      fees: {
        revision: 0,
        current: getCurrentAgreementFeeSchedule(),
        publications: [],
      },
      activeTerms: {
        id: 5,
        versionLabel: "Actual terms",
        sentAt: new Date("2026-12-20T10:00:00Z"),
        deadline: null,
        documentSha256: null,
        documentUrl: null,
      },
      activeContract: {
        id: 7,
        name: "Actual contract",
        pdfUrl: "https://example.test/contract.pdf",
        isActive: true,
      },
    });
    expect(JSON.stringify(overview)).not.toContain("do-not-expose");
    expect(JSON.stringify(overview)).not.toContain("registered-url");
    expect(db.writes).toBe(0);
    expect(db.records).toEqual(before);
    expect(db.trace.filter(item => item.startsWith("select:"))).toEqual([
      "select:terms_versions",
      "select:management_hq_datasets",
      "select:contract_templates",
    ]);
    expect(boundary.authenticate.mock.calls.length).toBeGreaterThanOrEqual(8);
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store"
    );
  });
  it("returns only verified frozen hash, never the original storage key", async () => {
    await saveFrozenTermsVersion(db, {
      termsVersionId: 5,
      versionLabel: "Actual terms",
      publishedById: 12,
      originalKey:
        "private/signed-agreements/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/original.enc",
      documentSha256: "a".repeat(64),
      pageCount: 2,
    });
    const writes = db.writes;
    const overview = await caller().getOverview();
    expect(overview.activeTerms!.documentSha256).toBe("a".repeat(64));
    expect(overview.activeTerms!.documentUrl).toBe(
      "/api/agreement-versions/terms/5/original"
    );
    expect(JSON.stringify(overview)).not.toContain("original.enc");
    expect(db.writes).toBe(writes);
    db.records.get(managementHqDatasets)!.at(-1)!.state.documentSha256 =
      "b".repeat(64);
    await expect(caller().getOverview()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });
  it("getFeeSchedule is protected, lightweight and private/no-store", async () => {
    const ctx = context();
    const schedule = await createTermsFeesRouter({ now: () => clock })
      .createCaller(ctx)
      .getFeeSchedule();
    expect(schedule).toEqual(getCurrentAgreementFeeSchedule());
    expect(db.trace.filter(item => item.startsWith("select:"))).toEqual([]);
    expect(db.writes).toBe(0);
    expect(ctx.res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store"
    );
    expect(boundary.authenticate).toHaveBeenCalledTimes(2);
  });
  it("returns empty active metadata without seeding when there are no active documents", async () => {
    db.records.set(termsVersions, []);
    db.records.set(contractTemplates, []);
    const result = await caller().getOverview();
    expect(result.activeTerms).toBeNull();
    expect(result.activeContract).toBeNull();
    expect(db.writes).toBe(0);
  });
  it("publishes via real procedure and keeps document activation/signups/collection state unchanged", async () => {
    const before = snapshotRecords(db.records);
    const result = await caller().publishFees(input() as any);
    expect(Object.keys(result)).toEqual(["fees"]);
    expect(result.fees.revision).toBe(1);
    expect(db.records).toEqual(before);
    expect(boundary.authenticate.mock.calls.length).toBeGreaterThanOrEqual(8);
  });
  it("rejects unauthenticated and read-only callers before any data read/write", async () => {
    await expect(
      termsFeesRouter.createCaller({ ...context(), user: null }).getOverview()
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const bot = { ...baseActor(), email: READ_ONLY_PORTAL_EMAIL };
    for (const method of ["getOverview", "getFeeSchedule"] as const)
      await expect(
        termsFeesRouter.createCaller(context(bot))[method]()
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      termsFeesRouter.createCaller(context(bot)).publishFees(input() as any)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.trace).toEqual([]);
    expect(db.writes).toBe(0);
  });
  it.each([
    { impersonatedBy: 99 },
    { supportImpersonation: { requestId: "synthetic" } },
  ])("rejects support impersonation %j", async session => {
    boundary.verify.mockResolvedValue(session);
    await expect(caller().getOverview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller().getFeeSchedule()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller().publishFees(input() as any)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(db.trace).toEqual([]);
  });
  it.each([
    { role: "agent" },
    { id: -1 },
    { isCron: true },
    { isActive: false },
    { portalStatus: "cancelled" },
    { portalStatus: "onboarding" },
    { email: READ_ONLY_PORTAL_EMAIL },
  ])("rejects stale or ineligible fresh identity %j", async changes => {
    const captured = context();
    Object.assign(db.actor, changes);
    for (const method of ["getOverview", "getFeeSchedule"] as const)
      await expect(
        termsFeesRouter.createCaller(captured)[method]()
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      termsFeesRouter.createCaller(captured).publishFees(input() as any)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.writes).toBe(0);
  });
  it("rejects authority revocation between metadata reads and before returning schedule", async () => {
    db.afterSelect = table => {
      if (table === termsVersions) db.actor.isActive = false;
    };
    await expect(caller().getOverview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    db.afterSelect = undefined;
    db.actor = baseActor();
    db.afterRead = () => {
      db.actor.isActive = false;
    };
    await expect(caller().getFeeSchedule()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(db.writes).toBe(0);
  });
  it("fails closed on missing DB, duplicate active metadata, SQL failures and corrupted registry", async () => {
    boundary.getDb.mockResolvedValue(null);
    await expect(caller().getOverview()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    boundary.getDb.mockImplementation(async () => db);
    db.records
      .get(termsVersions)!
      .push({ ...db.records.get(termsVersions)![0], id: 6 });
    await expect(caller().getOverview()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    db.records.get(termsVersions)!.pop();
    db.failRead = true;
    await expect(caller().getOverview()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    db.failRead = false;
    await registry().publishMembershipFees(input(), authority);
    db.row!.state.integrityMac = "0".repeat(64);
    await expect(caller().getOverview()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    await expect(caller().getFeeSchedule()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it("permits genuine active super admin", async () => {
    db.actor.role = "super_admin";
    expect((await caller().getOverview()).fees.revision).toBe(0);
    expect((await caller().publishFees(input() as any)).fees.revision).toBe(1);
  });
});

describe("shared pure fee preview schemas", () => {
  it("validates exact payloads and preview does not mutate supplied history", () => {
    expect(membershipFeeDraftSchema.parse(draft())).toEqual(draft());
    expect(
      publishMembershipFeesInputSchema.safeParse({ ...input(), extra: true })
        .success
    ).toBe(false);
    expect(londonCalendarDate(new Date("2027-06-01T23:30:00Z"))).toBe(
      "2027-06-02"
    );
    expect(() => londonMidnightIso("2027-02-29")).toThrow();
    expect(() =>
      buildFeeRegistryOverview({ revision: 0, publications: [] }, new Date(NaN))
    ).toThrow();
    const value = { revision: 0, publications: [] };
    expect(buildFeeRegistryOverview(value, clock).current).toEqual(
      getCurrentAgreementFeeSchedule()
    );
    expect(value).toEqual({ revision: 0, publications: [] });
  });
});
