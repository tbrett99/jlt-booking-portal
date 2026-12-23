import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { eq, getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  getCurrentAgreementFeeSchedule,
  snapshotAgreementFeeSchedule,
  type AgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";
import { MEMBERSHIP_FEE_REGISTRY_NAMESPACE } from "./membership-fee-registry";

const io = vi.hoisted(() => ({
  db: vi.fn(),
  brq: vi.fn(),
  flow: vi.fn(),
  storage: vi.fn(),
  pdf: vi.fn(),
}));
vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<typeof import("./db")>()),
  getDb: io.db,
}));
vi.mock("./_core/sdk", () => ({
  sdk: { authenticateRequest: vi.fn(), verifySession: vi.fn() },
}));
vi.mock("./gocardless", async importOriginal => ({
  ...(await importOriginal<typeof import("./gocardless")>()),
  createJoinBillingRequest: io.brq,
  createBillingRequestFlow: io.flow,
}));
vi.mock("./storage", async importOriginal => ({
  ...(await importOriginal<typeof import("./storage")>()),
  storageGetRawBounded: io.storage,
}));
vi.mock("./signed-agreement-pdf", async importOriginal => ({
  ...(await importOriginal<typeof import("./signed-agreement-pdf")>()),
  inspectAgreementPdf: io.pdf,
}));
vi.mock("./email", () => ({ sendDirectEmail: vi.fn() }));

import { joinRouter } from "./join-router";
import {
  createJoinDirectDebitReconciler,
  resolveJoinMonthlyAmount,
  resolveJoinSessionFeeSchedule,
  type JoinDdSession,
  type JoinDirectDebitStore,
} from "./join-direct-debit";
import {
  createAdminMembershipDirectDebit,
  type AdminMembershipDirectDebitStore,
} from "./admin-membership-direct-debit";
import {
  joinSessions,
  teamInvites,
  contractTemplates,
  discountCodes,
  managementHqDatasets,
  agentCrmProfiles,
} from "../drizzle/schema";
import { getPreparedEvidenceBySource } from "./signed-agreements";

const secret = "synthetic-test-integrity-key-not-a-production-secret";
const dialect = new MySqlDialect();
const canonical = (v: any): any =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => [k, canonical(x)])
        )
      : v;
const hmac = (prefix: string, body: any) =>
  createHmac("sha256", secret)
    .update(prefix + JSON.stringify(canonical(body)))
    .digest("hex");
const baseline = getCurrentAgreementFeeSchedule();
const managed = (
  version = "membership-fees-2027-01-01-fixture",
  extra = 2000,
  joiningExtra = 30000
): AgreementFeeSchedule =>
  snapshotAgreementFeeSchedule({
    ...baseline,
    version,
    prices: baseline.prices.map(row => ({
      ...row,
      joiningFeePence: row.joiningFeePence + joiningExtra,
      businessClassMonthlyPence: row.businessClassMonthlyPence + extra,
      firstClassMonthlyPence: row.firstClassMonthlyPence + extra,
    })),
  });

/** Only database I/O is synthetic: real Drizzle predicates, registry MACs and evidence MACs are checked. */
class FakeDb {
  tables: Record<string, any[]> = {};
  registry: any[] = [];
  writes: Array<{ table: string; data: any }> = [];
  failRegistry = false;
  rows(table: any) {
    return (this.tables[getTableName(table)] ??= []);
  }
  matches(row: any, predicate: any) {
    if (!predicate) return true;
    const { sql, params } = dialect.sqlToQuery(predicate);
    const text = sql.replace(/`/g, "");
    let index = 0;
    const checks: boolean[] = [];
    for (const m of text.matchAll(
      /(?:LOWER\(TRIM\(\w+\.(\w+)\)\)|\w+\.(\w+))\s*(=\s*\?|is not null|is null)/gi
    )) {
      const field = m[1] ?? m[2];
      if (/is not null/i.test(m[3])) checks.push(row[field] != null);
      else if (/is null/i.test(m[3])) checks.push(row[field] == null);
      else {
        const expected = params[index++];
        checks.push(
          m[1]
            ? String(row[field]).trim().toLowerCase() === expected
            : row[field] === expected
        );
      }
    }
    if (!checks.length)
      throw new Error(`Unsupported fake DB predicate: ${text}`);
    return checks.every(Boolean);
  }
  select(projection?: any) {
    const db = this;
    let table: any,
      predicate: any,
      take = Infinity;
    const query: any = {
      from(t: any) {
        table = t;
        return query;
      },
      where(p: any) {
        predicate = p;
        return query;
      },
      limit(n: number) {
        take = n;
        return query;
      },
      orderBy() {
        return query;
      },
      for() {
        return query;
      },
      then(resolve: any, reject: any) {
        return Promise.resolve()
          .then(() =>
            db
              .rows(table)
              .filter(row => db.matches(row, predicate))
              .slice(0, take)
              .map(row =>
                projection
                  ? Object.fromEntries(
                      Object.entries(projection).map(
                        ([key, column]: [string, any]) => [
                          key,
                          row[column.name],
                        ]
                      )
                    )
                  : row
              )
          )
          .then(resolve, reject);
      },
    };
    return query;
  }
  insert(table: any) {
    return {
      values: async (data: any) => {
        this.writes.push({
          table: getTableName(table),
          data: structuredClone(data),
        });
        this.rows(table).push({
          id: this.rows(table).length + 1,
          ...structuredClone(data),
        });
        return [{ insertId: this.rows(table).length }];
      },
    };
  }
  update(table: any) {
    return {
      set: (data: any) => ({
        where: async (predicate: any) => {
          this.writes.push({
            table: getTableName(table),
            data: structuredClone(data),
          });
          for (const row of this.rows(table).filter(row =>
            this.matches(row, predicate)
          ))
            Object.assign(row, data);
          return [{ affectedRows: 1 }];
        },
      }),
    };
  }
  async transaction(work: (writer: any) => any) {
    const before = structuredClone(this.tables);
    const writes = this.writes.length;
    try {
      return await work(this);
    } catch (e) {
      this.tables = before;
      this.writes.length = writes;
      throw e;
    }
  }
  async execute(query: any) {
    const compiled = dialect.sqlToQuery(query);
    if (compiled.params.includes(MEMBERSHIP_FEE_REGISTRY_NAMESPACE)) {
      if (this.failRegistry) throw new Error("synthetic registry I/O failure");
      return [this.registry, []];
    }
    if (compiled.sql.includes("agent_record_merges")) return [[], []];
    throw new Error(`Unexpected fake SQL: ${compiled.sql}`);
  }
  publish(
    schedule = managed(),
    effectiveFrom = "2027-01-01T00:00:00.000Z",
    publishedAt = "2026-12-22T12:00:00.000Z"
  ) {
    const body = {
      format: "membership-fee-registry-v1",
      revision: 1,
      publications: [
        {
          schedule,
          effectiveFrom,
          publishedAt,
          publishedById: 7,
          reason: "Future fee test fixture",
        },
      ],
    };
    const state = {
      ...body,
      integrityMac: hmac(`${MEMBERSHIP_FEE_REGISTRY_NAMESPACE}\n`, body),
    };
    this.registry = [
      {
        datasetId: MEMBERSHIP_FEE_REGISTRY_NAMESPACE,
        mode: "live",
        ownerUserId: 0,
        stateVersion: 1,
        stateBytes: Buffer.byteLength(JSON.stringify(state)),
        state: structuredClone(state),
      },
    ];
  }
  append(schedule: AgreementFeeSchedule, effectiveFrom: string) {
    const prior = this.registry[0].state;
    const body = {
      format: prior.format,
      revision: prior.revision + 1,
      publications: [
        ...prior.publications,
        {
          schedule,
          effectiveFrom,
          publishedAt: "2026-12-23T12:00:00.000Z",
          publishedById: 7,
          reason: "Later future fee fixture",
        },
      ],
    };
    const state = {
      ...body,
      integrityMac: hmac(`${MEMBERSHIP_FEE_REGISTRY_NAMESPACE}\n`, body),
    };
    this.registry = [
      {
        ...this.registry[0],
        stateVersion: body.revision,
        stateBytes: Buffer.byteLength(JSON.stringify(state)),
        state: structuredClone(state),
      },
    ];
  }
}
function session(
  createdAt = new Date("2026-12-31T23:59:59Z"),
  changes: any = {}
): any {
  return {
    id: 55,
    sessionToken: "opaque-session",
    email: "join@example.invalid",
    membershipTier: "business_class",
    membershipType: "trio",
    step: "contract",
    createdAt,
    expiresAt: new Date("2027-01-04T00:00:00Z"),
    contractSignedAt: null,
    signatureDataUrl: null,
    contractHash: null,
    signerName: null,
    signerAddress: null,
    billingRequestId: null,
    billingRequestFlowUrl: null,
    joiningFeePaidAt: null,
    joiningFeeManualReceipt: null,
    userId: null,
    mandateId: null,
    discountCode: null,
    discountedFeePence: null,
    ...changes,
  };
}
function saveEvidence(db: FakeDb, s: any, schedule?: AgreementFeeSchedule) {
  const hash = "a".repeat(64);
  const key = (kind: string) =>
    `private/signed-agreements/00000000-0000-4000-8000-000000000000/${kind}.enc`;
  const body = {
    format: "agreement-evidence-v1",
    source: "join",
    sourceId: s.id,
    userId: s.userId,
    templateId: 1,
    signingId: null,
    templateDocumentKey: "contracts/template.pdf",
    metadata: {
      reference: "join-55",
      versionLabel: "Synthetic agreement",
      signerName: s.signerName ?? "A Signer",
      signerEmail: s.email,
      signerAddress: s.signerAddress ?? null,
      signedAt: s.contractSignedAt.toISOString(),
      ipAddress: null,
      userAgent: null,
      consentConfirmed: true,
      originalSha256: hash,
      signatureSha256: s.signatureDataUrl
        ? createHash("sha256")
            .update(
              Buffer.from(
                s.signatureDataUrl.replace(/^data:image\/png;base64,/, ""),
                "base64"
              )
            )
            .digest("hex")
        : hash,
      ...(schedule ? { feeSchedule: schedule } : {}),
    },
    originalKey: key("original"),
    signedKey: key("signed"),
    certificateKey: key("certificate"),
    originalSha256: hash,
    signedSha256: hash,
    certificateSha256: hash,
    evidenceSha256: hash,
    originalPageCount: 1,
  };
  db.rows(managementHqDatasets).push({
    datasetId: `agreement-evidence-v1:join-${s.id}`,
    mode: "live",
    stateVersion: 1,
    state: structuredClone({
      ...body,
      integrityMac: hmac("jlt-agreement-evidence-v1\n", body),
    }),
  });
}
let db: FakeDb;
const originalSecret = process.env.JWT_SECRET;
const caller = () =>
  joinRouter.createCaller({
    user: null,
    req: { headers: {}, socket: {} },
    res: {},
  } as any);
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-03T12:00:00Z"));
  process.env.JWT_SECRET = secret;
  db = new FakeDb();
  io.db.mockResolvedValue(db);
  io.brq.mockResolvedValue({ id: "BRQ-SYNTHETIC" });
  io.flow.mockResolvedValue({
    authorisation_url: "https://provider.example.invalid/flow",
  });
  io.storage.mockResolvedValue(Buffer.from("synthetic original PDF bytes"));
  io.pdf.mockResolvedValue({ sha256: "a".repeat(64), pageCount: 1 });
  db.rows(contractTemplates).push({
    id: 1,
    name: "Synthetic agreement",
    pdfKey: "contracts/template.pdf",
    pdfUrl: "https://example.invalid/template.pdf",
    isActive: true,
  });
});
afterEach(() => {
  vi.useRealTimers();
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

describe("actual join router original-date fee binding", () => {
  it("keeps no-input callers and exposes all nine fees with an explicit current version", async () => {
    db.publish();
    const pricing = await caller().getPricing();
    expect(pricing.feeScheduleVersion).toBe(managed().version);
    expect(pricing.joiningFees).toEqual({
      solo: 99700,
      duo: 129700,
      trio: 179700,
    });
    expect(
      pricing.tiers.map(tier => tier.types.map(type => type.monthlyPence))
    ).toEqual([
      [10700, 14700, 18700],
      [14700, 18700, 22700],
    ]);
    expect((await caller().getContractTemplate()).feeSchedule).toEqual(
      managed()
    );
    expect(db.writes).toHaveLength(0);
  });
  it("captures a new session date once, binds review/checkout to that date, and rejects stale quote versions before insert", async () => {
    db.publish();
    const input = {
      email: "new@example.invalid",
      membershipTier: "first_class",
      membershipType: "trio",
      feeScheduleVersion: baseline.version,
    } as const;
    await expect(caller().startSession(input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(db.writes).toHaveLength(0);
    const started = await caller().startSession({
      ...input,
      feeScheduleVersion: managed().version,
    });
    expect(started.feeSchedule).toEqual(managed());
    const row = db.rows(joinSessions)[0];
    expect(row.createdAt).toEqual(new Date("2027-01-03T12:00:00Z"));
    expect(
      (
        await caller().getContractTemplate({
          sessionToken: started.sessionToken,
        })
      ).feeSchedule
    ).toEqual(managed());
  });
  it("a resumed unsigned application retains baseline pricing across a new publication despite a stale client version", async () => {
    db.publish();
    const s = session();
    db.rows(joinSessions).push(s);
    const resumed = await caller().startSession({
      email: s.email,
      membershipTier: "first_class",
      membershipType: "duo",
      feeScheduleVersion: managed().version,
    });
    expect(resumed).toMatchObject({ isResumed: true, feeSchedule: baseline });
    expect(s.createdAt.toISOString()).toBe("2026-12-31T23:59:59.000Z");
    const recovered = await caller().getSession({
      sessionToken: s.sessionToken,
    });
    expect(recovered).toMatchObject({
      feeSchedule: baseline,
      joiningFeePence: 99700,
      monthlyPence: 16700,
    });
    expect(
      (await caller().getPricing({ sessionToken: s.sessionToken })).feeSchedule
    ).toEqual(baseline);
    expect(
      (await caller().getContractTemplate({ sessionToken: s.sessionToken }))
        .feeSchedule
    ).toEqual(baseline);
  });
  it("rejects changed signed plans without writes or provider calls and resumes identical plans", async () => {
    db.publish();
    const s = session(undefined, {
      step: "payment",
      contractSignedAt: new Date("2027-01-02T12:00:00Z"),
      signatureDataUrl: "data:image/png;base64,c2ln",
    });
    db.rows(joinSessions).push(s);
    saveEvidence(db, s, baseline);
    await expect(
      caller().startSession({
        email: s.email,
        membershipTier: "first_class",
        membershipType: "trio",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.writes).toHaveLength(0);
    expect(io.brq).not.toHaveBeenCalled();
    expect(
      await caller().startSession({
        email: s.email,
        membershipTier: "business_class",
        membershipType: "trio",
      })
    ).toMatchObject({
      isResumed: true,
      step: "payment",
      feeSchedule: baseline,
    });
  });
  it("invitation review resolves its own creation date and rejects wrong, expired, nonpending or ambiguous context", async () => {
    db.publish();
    db.rows(teamInvites).push({
      id: 8,
      token: "invite",
      createdAt: new Date("2026-12-31T23:59:59Z"),
      expiresAt: new Date("2027-01-04"),
      status: "pending",
    });
    expect(
      (await caller().getContractTemplate({ inviteToken: "invite" }))
        .feeSchedule
    ).toEqual(baseline);
    await expect(
      caller().getContractTemplate({ inviteToken: "missing" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller().getContractTemplate({
        inviteToken: "invite",
        sessionToken: "both",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    db.rows(teamInvites)[0].status = "accepted";
    await expect(
      caller().getContractTemplate({ inviteToken: "invite" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    db.rows(teamInvites)[0].status = "pending";
    db.rows(teamInvites)[0].expiresAt = new Date("2027-01-01");
    await expect(
      caller().getContractTemplate({ inviteToken: "invite" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("session pricing/review requires a real unexpired token", async () => {
    await expect(
      caller().getPricing({ sessionToken: "missing" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const s = session(undefined, { expiresAt: new Date("2027-01-01") });
    db.rows(joinSessions).push(s);
    await expect(
      caller().getContractTemplate({ sessionToken: s.sessionToken })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller().getPricing({ sessionToken: "" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it.each(["unavailable", "tampered"])(
    "registry %s fails closed before signup insert or provider creation",
    async kind => {
      db.publish();
      if (kind === "unavailable") db.failRegistry = true;
      else
        db.registry[0].state.publications[0].schedule.prices[0]
          .joiningFeePence++;
      await expect(caller().getPricing()).rejects.toBeDefined();
      await expect(
        caller().startSession({
          email: "new@example.invalid",
          membershipTier: "business_class",
          membershipType: "solo",
        })
      ).rejects.toBeDefined();
      expect(db.writes).toHaveLength(0);
      expect(io.brq).not.toHaveBeenCalled();
    }
  );
  it("checkout uses the pinned managed signed schedule, not newer fees, and preserves saved discount overrides", async () => {
    db.publish();
    const s = session(new Date("2027-01-01T00:00:00Z"), {
      step: "payment",
      contractSignedAt: new Date("2027-01-02T12:00:00Z"),
      signatureDataUrl: "data:image/png;base64,c2ln",
    });
    db.rows(joinSessions).push(s);
    saveEvidence(db, s, managed());
    db.append(
      managed("membership-fees-2027-01-03-later", 5000, 60000),
      "2027-01-03T00:00:00.000Z"
    );
    expect(
      (await getPreparedEvidenceBySource("join", s.id, db))?.metadata
        .feeSchedule
    ).toEqual(managed());
    await caller().initiatePayment({
      sessionToken: s.sessionToken,
      origin: "https://portal.example.invalid",
    });
    expect(io.brq).toHaveBeenCalledWith(
      expect.objectContaining({ amountPence: 179700 })
    );
    s.discountedFeePence = 59700;
    s.billingRequestFlowUrl = null;
    await caller().initiatePayment({
      sessionToken: s.sessionToken,
      origin: "https://portal.example.invalid",
    });
    expect(io.brq).toHaveBeenLastCalledWith(
      expect.objectContaining({ amountPence: 59700 })
    );
  });
  it("a historical signed schedule typo never reprices actual trio joining billing", async () => {
    db.publish();
    const s = session(undefined, {
      step: "payment",
      contractSignedAt: new Date("2027-01-02T12:00:00Z"),
    });
    db.rows(joinSessions).push(s);
    saveEvidence(
      db,
      s,
      snapshotAgreementFeeSchedule({
        ...baseline,
        version: "membership-fees-historical-v1",
        prices: baseline.prices.map(row => ({
          ...row,
          joiningFeePence:
            row.membershipType === "trio" ? 134700 : row.joiningFeePence,
        })),
      })
    );
    await caller().initiatePayment({
      sessionToken: s.sessionToken,
      origin: "https://portal.example.invalid",
    });
    expect(io.brq).toHaveBeenCalledWith(
      expect.objectContaining({ amountPence: 149700 })
    );
  });
  it("discount savings use session standard fees, retaining original legacy fallback and overrides", async () => {
    db.publish();
    const s = session();
    db.rows(joinSessions).push(s);
    db.rows(discountCodes).push({
      id: 1,
      code: "HONOURED",
      isActive: true,
      expiresAt: null,
      maxUses: null,
      usedCount: 0,
      soloFeePence: null,
      duoFeePence: null,
      trioFeePence: null,
    });
    expect(
      await caller().validateDiscountCode({
        code: "honoured",
        membershipType: "trio",
      })
    ).toMatchObject({
      resolvedFeePence: 59700,
      standardFeePence: 179700,
      savingPence: 120000,
    });
    expect(
      await caller().validateDiscountCode({
        code: "honoured",
        membershipType: "trio",
        sessionToken: s.sessionToken,
      })
    ).toMatchObject({ standardFeePence: 149700, savingPence: 90000 });
    expect(
      await caller().applyDiscountCode({
        sessionToken: s.sessionToken,
        code: "honoured",
      })
    ).toMatchObject({ resolvedFeePence: 59700, savingPence: 90000 });
    expect(s.discountedFeePence).toBe(59700);
    db.rows(discountCodes)[0].trioFeePence = 12345;
    expect(
      await caller().applyDiscountCode({
        sessionToken: s.sessionToken,
        code: "honoured",
      })
    ).toMatchObject({ resolvedFeePence: 12345, savingPence: 137355 });
  });
  it("an existing checkout URL remains idempotent even if registry is unavailable", async () => {
    db.failRegistry = true;
    db.rows(joinSessions).push(
      session(undefined, {
        step: "payment",
        contractSignedAt: new Date("2027-01-02"),
        billingRequestFlowUrl: "https://provider.example.invalid/existing",
      })
    );
    expect(
      await caller().initiatePayment({
        sessionToken: "opaque-session",
        origin: "https://portal.example.invalid",
      })
    ).toEqual({
      authorisationUrl: "https://provider.example.invalid/existing",
    });
    expect(io.brq).not.toHaveBeenCalled();
  });
});

function billingFixture(s: JoinDdSession, resolveMonthlyAmount?: any) {
  const user = {
    id: 42,
    role: "agent",
    isActive: true,
    portalStatus: "onboarding",
    name: "Synthetic Agent",
    email: s.email,
  };
  const profile = {
    userId: 42,
    membershipTier: s.membershipTier,
    agentStatus: "active",
    paymentExempt: false,
    preferredPaymentDay: 1,
  };
  const current: any = {
    id: 1,
    userId: 42,
    mandateId: "MD-TEST",
    billingRequestId: s.billingRequestId,
    status: "active",
    preferredPaymentDay: 1,
    joiningFeePaidAt: s.joiningFeePaidAt,
    createdAt: new Date("2027-01-02"),
    updatedAt: new Date("2027-01-02"),
  };
  const subscriptions: any[] = [],
    inventory: any[] = [];
  const provider = {
    getBillingRequest: vi.fn(async (id: string) => ({
      id,
      status: "fulfilled",
      mandate_request: { scheme: "bacs", links: { mandate: "MD-TEST" } },
      links: { customer: "CU-TEST" },
    })),
    getMandate: vi.fn(async () => ({
      id: "MD-TEST",
      scheme: "bacs",
      status: "active",
      next_possible_charge_date: "2027-01-05",
      links: { customer: "CU-TEST" },
    })),
    getCustomerBankAccount: vi.fn(),
    listSubscriptionsForCustomer: vi.fn(async () => inventory),
    getSubscription: vi.fn(async (id: string) =>
      inventory.find(sub => sub.id === id)
    ),
    createSubscription: vi.fn(async (opts: any) => {
      const sub = {
        id: "SB-TEST",
        status: "active",
        amount: opts.amountPence,
        currency: "GBP",
        interval_unit: "monthly",
        interval: 1,
        start_date: opts.startDate,
        day_of_month: opts.dayOfMonth,
        links: { mandate: "MD-TEST", customer: "CU-TEST" },
      };
      inventory.push(sub);
      return sub;
    }),
  };
  const store: JoinDirectDebitStore = {
    getUser: async () => user,
    getProfile: async () => profile,
    assertNotMerged: async () => {},
    getSessions: async () => [s],
    getMandates: async () => [current],
    getSubscriptions: async () => subscriptions,
    saveMandate: vi.fn(async () => {}),
    saveSubscription: vi.fn(async (_id, md, sub) => {
      subscriptions.push({
        id: 1,
        userId: 42,
        mandateId: md,
        subscriptionId: sub.id,
        status: "active",
        amount: sub.amount,
      });
    }),
  };
  const reconciler = createJoinDirectDebitReconciler({
    store,
    provider: provider as any,
    serialize: work => work(),
    today: () => "2027-01-03",
    ...(resolveMonthlyAmount ? { resolveMonthlyAmount } : {}),
  });
  return {
    user,
    profile,
    current,
    subscriptions,
    inventory,
    provider,
    store,
    reconciler,
  };
}
describe("real monthly reconciliation with optional managed signup resolver", () => {
  it("omitting the resolver preserves existing pure-test constants and performs no registry I/O", async () => {
    db.failRegistry = true;
    const f = billingFixture(
      session(undefined, {
        userId: 42,
        billingRequestId: "BRQ-TEST",
        joiningFeePaidAt: new Date("2027-01-02"),
      })
    );
    expect((await f.reconciler({ userId: 42 })).status).toBe("ready");
    expect(f.provider.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ amountPence: 16700 })
    );
    expect(io.db).not.toHaveBeenCalled();
  });
  it("creates a future first-class trio subscription from its original managed signup schedule", async () => {
    db.publish();
    const s = session(new Date("2027-01-01"), {
      userId: 42,
      membershipTier: "first_class",
      billingRequestId: "BRQ-TEST",
      contractSignedAt: new Date("2027-01-02"),
      joiningFeePaidAt: new Date("2027-01-02"),
    });
    saveEvidence(db, s, managed());
    db.append(
      managed("membership-fees-2027-01-03-later", 5000),
      "2027-01-03T00:00:00.000Z"
    );
    const f = billingFixture(s, (session: any, profile: any) =>
      resolveJoinMonthlyAmount(session, profile, db)
    );
    expect((await f.reconciler({ userId: 42 })).status).toBe("ready");
    expect(f.provider.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ amountPence: 22700, startDate: "2027-02-01" })
    );
  });
  it.each(["missing", "wrong-version", "tampered"])(
    "managed %s signed evidence blocks recurring provider creation",
    async kind => {
      db.publish();
      const s = session(new Date("2027-01-01"), {
        userId: 42,
        billingRequestId: "BRQ-TEST",
        contractSignedAt: new Date("2027-01-02"),
        joiningFeePaidAt: new Date("2027-01-02"),
      });
      if (kind !== "missing")
        saveEvidence(db, s, kind === "wrong-version" ? baseline : managed());
      if (kind === "tampered")
        db.rows(managementHqDatasets)[0].state.metadata.feeSchedule.prices[0]
          .businessClassMonthlyPence++;
      const f = billingFixture(s, (session: any, profile: any) =>
        resolveJoinMonthlyAmount(session, profile, db)
      );
      await expect(f.reconciler({ userId: 42 })).rejects.toBeDefined();
      expect(f.provider.createSubscription).not.toHaveBeenCalled();
      expect(f.store.saveSubscription).not.toHaveBeenCalled();
    }
  );
  it("baseline old signed evidence retains original monthly policy rather than a future version", async () => {
    db.publish();
    const s = session(undefined, {
      userId: 42,
      contractSignedAt: new Date("2027-01-02"),
    });
    saveEvidence(db, s);
    expect(
      await resolveJoinMonthlyAmount(
        s,
        { membershipTier: "business_class" },
        db
      )
    ).toBe(16700);
  });
  it("does not alter or replace an existing provider subscription with a different amount", async () => {
    db.publish();
    const s = session(new Date("2027-01-01"), {
      userId: 42,
      billingRequestId: "BRQ-TEST",
      contractSignedAt: new Date("2027-01-02"),
      joiningFeePaidAt: new Date("2027-01-02"),
    });
    saveEvidence(db, s, managed());
    const f = billingFixture(s, (session: any, profile: any) =>
      resolveJoinMonthlyAmount(session, profile, db)
    );
    const existing = {
      id: "SB-EXISTING",
      status: "active",
      amount: 16700,
      currency: "GBP",
      interval_unit: "monthly",
      interval: 1,
      start_date: "2026-11-01",
      day_of_month: 15,
      links: { mandate: "MD-TEST", customer: "CU-TEST" },
    };
    f.inventory.push(existing);
    const before = structuredClone(existing);
    expect(await f.reconciler({ userId: 42 })).toMatchObject({
      status: "review",
      reason: "existing_subscription_requires_review",
    });
    expect(existing).toEqual(before);
    expect(f.provider.createSubscription).not.toHaveBeenCalled();
  });
  it("explicit replacement setup uses its original managed join fees while legacy no-join setup stays on old constants", async () => {
    db.publish();
    const s = session(new Date("2027-01-01"), {
      userId: 42,
      billingRequestId: "BRQ-OLD",
      contractSignedAt: new Date("2027-01-02"),
      joiningFeePaidAt: new Date("2027-01-02"),
    });
    saveEvidence(db, s, managed());
    const f = billingFixture(s);
    f.current.billingRequestId = "BRQ-OLD";
    const adminStore: AdminMembershipDirectDebitStore = {
      ...f.store,
      getUser: async () => f.user,
      getProfile: async () => f.profile,
      getMandates: async () => [f.current],
      getSubscriptions: async () => [],
      getLinkEvidence: async () => ({
        notes: [],
        replacements: [
          {
            userId: 42,
            replacementMandateId: "MD-TEST",
            status: "active",
            completedAt: new Date("2027-01-02"),
            initiatedById: 7,
          },
        ],
      }),
      persist: vi.fn(async () => {}),
    };
    const helper = createAdminMembershipDirectDebit({
      withStore: work => work(adminStore),
      provider: f.provider as any,
      reconcileJoin: f.reconciler,
      today: () => "2027-01-03",
      resolveMonthlyAmount: (session, profile) =>
        resolveJoinMonthlyAmount(session, profile, db),
    });
    expect(await helper({ userId: 42, preferredPaymentDay: 1 })).toMatchObject({
      status: "ready",
      created: true,
      amount: 18700,
    });
    expect(f.provider.getBillingRequest).not.toHaveBeenCalled();
    f.inventory.length = 0;
    adminStore.getSessions = async () => [];
    db.failRegistry = true;
    expect(await helper({ userId: 42, preferredPaymentDay: 1 })).toMatchObject({
      status: "ready",
      created: true,
      amount: 8700,
    });
  });
  it("invalid original application date is never replaced with signing/payment/current time", async () => {
    await expect(
      resolveJoinSessionFeeSchedule(session(new Date("invalid")), db)
    ).rejects.toThrow("Original signup fee date");
  });
});

// Evaluate the actual bounded fallback block without importing index.ts (which starts the application).
const webhookSource = readFileSync(
  new URL("./_core/index.ts", import.meta.url),
  "utf8"
);
const amountStart = webhookSource.indexOf(
  "let monthlyAmountPence: number | null = null;"
);
const amountEnd = webhookSource.indexOf(
  "// If we still don't have a valid amount",
  amountStart
);
if (amountStart < 0 || amountEnd < 0)
  throw new Error("Actual webhook fee fallback block missing");
const compiledAmount = ts.transpileModule(
  `async function amount() { ${webhookSource.slice(amountStart, amountEnd)} return monthlyAmountPence; }`,
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }
).outputText;
async function webhookAmount(profile: any, s?: any) {
  db.rows(agentCrmProfiles).push({
    userId: 42,
    membershipTier: "business_class",
    ...profile,
  });
  if (s) db.rows(joinSessions).push(s);
  const dependencies = {
    getDb: async () => db,
    localMandate: { userId: 42 },
    getMonthlyAmount: (tier: string, type: string) =>
      tier === "first_class"
        ? ({ solo: 12700, duo: 16700, trio: 20700 } as any)[type]
        : ({ solo: 8700, duo: 12700, trio: 16700 } as any)[type],
    console: { error: vi.fn() },
    require: (path: string) => {
      if (path === "../../drizzle/schema")
        return { agentCrmProfiles, joinSessions };
      if (path === "drizzle-orm") return { eq };
      if (path === "../join-direct-debit") return { resolveJoinMonthlyAmount };
      throw new Error(`Unexpected actual fallback import ${path}`);
    },
  };
  return new Function(
    ...Object.keys(dependencies),
    `${compiledAmount}\nreturn amount();`
  )(...Object.values(dependencies));
}
describe("actual webhook fee fallback with fake external database only", () => {
  it("uses a valid pre-existing monthlySub ahead of registry pricing or registry unavailability", async () => {
    db.failRegistry = true;
    expect(
      await webhookAmount(
        { monthlySub: "£75.50" },
        session(new Date("2027-01-01"), { userId: 42 })
      )
    ).toBe(7550);
  });
  it.each(["0", "invalid", "", null])(
    "retains legacy no-join fallback for stored rate %s",
    async monthlySub => {
      db.failRegistry = true;
      expect(await webhookAmount({ monthlySub })).toBe(8700);
    }
  );
  it("uses the managed original-session monthly fee, not the newer effective publication", async () => {
    db.publish();
    db.append(
      managed("membership-fees-2027-01-03-later", 5000),
      "2027-01-03T00:00:00.000Z"
    );
    const s = session(new Date("2027-01-01"), {
      userId: 42,
      contractSignedAt: new Date("2027-01-02"),
    });
    saveEvidence(db, s, managed());
    expect(await webhookAmount({}, s)).toBe(18700);
  });
  it("does not produce a monthly amount when managed evidence fails verification", async () => {
    db.publish();
    const s = session(new Date("2027-01-01"), {
      userId: 42,
      contractSignedAt: new Date("2027-01-02"),
    });
    saveEvidence(db, s, baseline);
    expect(await webhookAmount({}, s)).toBeNull();
  });
});
