import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { getTableName } from "drizzle-orm";
import {
  CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
  getCurrentAgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { TRPCError } from "@trpc/server";
import { ForbiddenError } from "../shared/_core/errors";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  rawDb: vi.fn(),
  verifySession: vi.fn(),
  authenticateRequest: vi.fn(),
  prepare: vi.fn(),
  save: vi.fn(),
  readEvidence: vi.fn(),
  lateCheck: vi.fn(),
  load: vi.fn(),
  active: vi.fn(),
  moveStage: vi.fn(),
  email: vi.fn(),
  storage: vi.fn(),
  storageGet: vi.fn(),
  storagePut: vi.fn(),
  inspectPdf: vi.fn(),
  signature: vi.fn(),
  buildPdf: vi.fn(),
  provider: vi.fn(),
}));
vi.mock("./db", () => ({
  getDb: mocks.getDb,
  getRawDbPool: mocks.rawDb,
  getAllUsers: vi.fn(),
  getUserByEmail: vi.fn(),
  createInAppNotification: vi.fn(),
}));
vi.mock("./_core/sdk", () => ({
  sdk: {
    verifySession: mocks.verifySession,
    authenticateRequest: mocks.authenticateRequest,
  },
}));
vi.mock("./email", () => ({ sendDirectEmail: mocks.email }));
vi.mock("./gocardless", () => ({
  createJoinBillingRequest: mocks.provider,
  createBillingRequestFlow: mocks.provider,
}));
vi.mock("./storage", () => ({
  storagePut: mocks.storage,
  storagePutEncrypted: mocks.storagePut,
  storageGetRawBounded: mocks.storageGet,
  decryptPrivateStoragePayload: mocks.storage,
}));
vi.mock("./signed-agreement-pdf", () => ({
  inspectAgreementPdf: mocks.inspectPdf,
  validateDrawnSignature: mocks.signature,
  buildSignedAgreementPdfs: mocks.buildPdf,
}));
vi.mock("./resend-email", () => ({
  EmailAcceptedPersistenceError: class extends Error {},
  enqueueCampaignRecipients: vi.fn(),
  getCampaignDiscoveryCallLink: vi.fn(),
  getCampaignRecipientMergeValues: vi.fn(),
  hasDiscoveryCallLinkMergeTag: vi.fn(),
  hasApplicationLinkMergeTag: vi.fn(),
}));
import { joinRouter } from "./join-router";
import { crmRouter } from "./crm-router";
import { router } from "./_core/trpc";
import { COOKIE_NAME } from "../shared/const";
import {
  joinSessions,
  teamInvites,
  agentCrmProfiles,
  prospectContracts,
  prospects,
  agentTeams,
  users,
  contractTemplates,
  managementHqDatasets,
  paymentConfig,
  businessStaffMemberships,
} from "../drizzle/schema";
import * as agreements from "./signed-agreements";
import * as crmDb from "./crm-db";

// Spies observe real helpers; no agreement, signer, CRM or authority helper is replaced.
mocks.prepare = vi.spyOn(agreements, "prepareContractEvidence");
mocks.save = vi.spyOn(agreements, "savePreparedEvidence");
mocks.readEvidence = vi.spyOn(agreements, "getPreparedEvidenceBySource");
mocks.lateCheck = vi.spyOn(agreements, "assertContractTemplateUnchanged");
mocks.load = vi.spyOn(agreements, "loadContractSigningDocument");
mocks.active = vi.spyOn(crmDb, "getActiveContractTemplate");
mocks.moveStage = vi.spyOn(crmDb, "moveProspectStage");

const root = router({ join: joinRouter, crm: crmRouter });
const dialect = new MySqlDialect();
type Row = Record<string, any>;
type State = Record<string, Row[]>;

/** Transaction-aware, synthetic Drizzle writer: no sockets, drivers, provider or storage calls. */
class MemoryDb {
  state: State = {};
  writes: Array<{ table: string; data: Row; transactional: boolean }> = [];
  transactions = 0;
  failInsertTable: string | null = null;
  beforeTransaction: (() => void) | null = null;
  transactional = false;
  rows(table: any) {
    return (this.state[getTableName(table)] ??= []);
  }
  seed(table: any, rows: Row[]) {
    this.state[getTableName(table)] = structuredClone(rows);
  }
  async execute(statement: any) {
    const query = dialect.sqlToQuery(statement);
    expect(query.sql.replace(/\s+/g, " ").trim()).toBe(
      "SELECT datasetId, mode, ownerUserId, stateVersion, OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes, CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ? THEN state ELSE NULL END AS state FROM management_hq_datasets WHERE datasetId = ? LIMIT 2"
    );
    expect(query.params).toEqual([
      512 * 1024,
      "membership-fee-registry-v1:current",
    ]);
    // No published fee registry exists; evidence rows are a separate namespace.
    return [[], []];
  }
  matches(row: Row, predicate: any) {
    if (!predicate) return true;
    const query = dialect.sqlToQuery(predicate);
    const text = query.sql.replace(/`/g, "");
    let param = 0;
    const values: boolean[] = [];
    const clauses =
      /(?:LOWER\((?:TRIM\()?\w+\.(\w+)\)?\)|\w+\.(\w+))\s*(=\s*(?:LOWER\()?\?|is not null)/gi;
    for (const m of text.matchAll(clauses)) {
      const key = m[1] ?? m[2];
      if (m[3].toLowerCase() === "is not null") values.push(row[key] != null);
      else {
        const expected = query.params[param++];
        values.push(
          m[1]
            ? String(row[key]).trim().toLowerCase() ===
                String(expected).trim().toLowerCase()
            : row[key] === expected
        );
      }
    }
    if (!values.length && / IN \(/i.test(text)) {
      const key = /\w+\.(\w+) IN/i.exec(text)?.[1];
      if (key) return query.params.includes(row[key]);
    }
    if (!values.length)
      throw new Error(`Unsupported synthetic predicate: ${text}`);
    return values.every(Boolean);
  }
  select(projection?: Row) {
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
        try {
          const found = db
            .rows(table)
            .filter(r => db.matches(r, predicate))
            .slice(0, take);
          const projected = projection
            ? found.map(row =>
                Object.fromEntries(
                  Object.entries(projection).map(([key, col]) => [
                    key,
                    row[col.name],
                  ])
                )
              )
            : found;
          return Promise.resolve(structuredClone(projected)).then(
            resolve,
            reject
          );
        } catch (error) {
          return Promise.reject(error).then(resolve, reject);
        }
      },
    };
    return query;
  }
  update(table: any) {
    return {
      set: (data: Row) => ({
        where: async (predicate: any) => {
          this.writes.push({
            table: getTableName(table),
            data: structuredClone(data),
            transactional: this.transactional,
          });
          for (const row of this.rows(table))
            if (this.matches(row, predicate)) Object.assign(row, data);
          return [{ affectedRows: 1 }];
        },
      }),
    };
  }
  insert(table: any) {
    return {
      values: async (data: Row) => {
        if (this.failInsertTable === getTableName(table))
          throw new Error("Synthetic insert failure");
        this.writes.push({
          table: getTableName(table),
          data: structuredClone(data),
          transactional: this.transactional,
        });
        const id = Math.max(0, ...this.rows(table).map(r => r.id ?? 0)) + 1;
        const row: Row = { id, ...structuredClone(data) };
        this.rows(table).push(row);
        if (
          table === managementHqDatasets &&
          row.datasetId.startsWith(agreements.AGREEMENT_EVIDENCE_NAMESPACE)
        ) {
          (this.state.evidence ??= []).push(row.state);
        }
        return [{ insertId: id }];
      },
    };
  }
  async transaction<T>(fn: (writer: MemoryDb) => Promise<T>) {
    this.transactions++;
    this.beforeTransaction?.();
    const tx = new MemoryDb();
    tx.state = structuredClone(this.state);
    tx.transactional = true;
    tx.failInsertTable = this.failInsertTable;
    const result = await fn(tx); // Failed callback never commits any row or evidence.
    this.state = tx.state;
    this.writes.push(...tx.writes);
    return result;
  }
}

let db: MemoryDb;
let afterArtifacts: (() => void) | null;
const originalPdf = Buffer.from("%PDF-1-synthetic");
const sha = createHash("sha256").update(originalPdf).digest("hex");
const png = `data:image/png;base64,${Buffer.from("synthetic-drawn-png").toString("base64")}`;
const template = {
  id: 7,
  name: "Membership v7",
  pdfKey: "registered/template.pdf",
  pdfUrl: "https://legacy.invalid/template.pdf",
  isActive: true,
};
const actor = {
  id: 22,
  openId: "own-agent",
  email: "person@example.test",
  name: "Test Person",
  role: "agent",
  isActive: true,
  portalStatus: "active",
};
const input = {
  signatureDataUrl: png,
  signerName: "Test Person",
  signerAddress: "12 Test Street",
  businessIdentity: {
    businessType: "sole_trader" as const,
    legalName: "Test Person",
    tradingName: "Synthetic Travel",
    businessAddress: "12 Test Street, Example Town, AB1 2CD",
    signerRole: "Owner",
    authorityConfirmed: true as const,
  },
  templateId: 7,
  documentSha256: sha,
  consentConfirmed: true as const,
  feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
  contractTextSnapshot: "UNTRUSTED CLIENT PDF URL OR TEXT",
};
const caller = (user: any = null, cookie?: string) =>
  root.createCaller({
    user,
    req: {
      headers: {
        "x-forwarded-for": "192.0.2.1, 192.0.2.2",
        "user-agent": "Synthetic Agent",
        ...(cookie ? { cookie: `${COOKIE_NAME}=${cookie}` } : {}),
      },
      socket: { remoteAddress: "192.0.2.3" },
      signingTestActor: user,
    } as any,
    res: { setHeader: vi.fn() } as any,
  });
const session = (overrides: Row = {}) => ({
  id: 11,
  sessionToken: "own-session-token",
  email: actor.email,
  userId: null,
  membershipTier: "business_class",
  membershipType: "solo",
  step: "contract",
  contractSignedAt: null,
  signatureDataUrl: null,
  joiningFeeManualReceipt: null,
  joiningFeePaidAt: null,
  billingRequestId: null,
  billingRequestFlowUrl: null,
  expiresAt: new Date("2099-01-01"),
  createdAt: new Date("2026-12-21T12:00:00.000Z"),
  ...overrides,
});
const invite = (overrides: Row = {}) => ({
  id: 33,
  token: "own-invite-token",
  invitedEmail: " PERSON@example.test ",
  status: "pending",
  teamId: 44,
  leaderId: 55,
  expiresAt: new Date("2099-01-01"),
  createdAt: new Date("2026-12-21T12:00:00.000Z"),
  ...overrides,
});
const contract = (overrides: Row = {}) => ({
  id: 66,
  prospectId: 77,
  templateId: 7,
  signingToken: "own-crm-token",
  signingTokenExpiresAt: new Date("2099-01-01"),
  signedAt: null,
  signatureDataUrl: null,
  createdAt: new Date("2026-12-21T12:00:00.000Z"),
  ...overrides,
});
const prospect = {
  id: 77,
  email: actor.email,
  linkedUserId: null,
  firstName: "Test",
  lastName: "Person",
  stage: "New Enquiry",
};
const joinSign = (changes: Row = {}, user: any = null) =>
  caller(user).join.signContract({
    sessionToken: "own-session-token",
    ...input,
    ...changes,
  } as any);
const inviteSign = (changes: Row = {}, user: any = actor) =>
  caller(user).join.acceptInvite({
    token: "own-invite-token",
    ...input,
    ...changes,
  } as any);
const crmSign = (changes: Row = {}, user: any = null) =>
  caller(user).crm.contracts.sign({
    token: "own-crm-token",
    origin: "https://portal.example.test",
    ...input,
    ...changes,
  } as any);

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET =
    "synthetic-signing-evidence-test-key-not-a-credential";
  db = new MemoryDb();
  afterArtifacts = null;
  db.seed(joinSessions, [session()]);
  db.seed(teamInvites, [invite()]);
  db.seed(contractTemplates, [template]);
  db.seed(agentTeams, [
    { id: 44, membershipTier: "first_class", monthlySub: "175.00" },
  ]);
  db.seed(users, [{ id: 55, name: "Team Leader" }]);
  db.seed(agentCrmProfiles, [
    {
      id: 88,
      userId: actor.id,
      membershipTier: "business_class",
      monthlySub: "87.00",
    },
  ]);
  db.seed(prospectContracts, [contract()]);
  db.seed(prospects, [prospect]);
  db.seed(managementHqDatasets, []);
  db.seed(businessStaffMemberships, []);
  db.seed(paymentConfig, [
    { id: 1, stripeJoiningFeeUrl: "https://payment.example.test/join" },
  ]);
  mocks.getDb.mockResolvedValue(db);
  mocks.rawDb.mockResolvedValue({ execute: vi.fn().mockResolvedValue([[]]) });
  mocks.verifySession.mockResolvedValue({ openId: actor.openId });
  mocks.authenticateRequest.mockImplementation(async (req: any) =>
    structuredClone(req.signingTestActor)
  );
  mocks.email.mockResolvedValue(undefined);
  mocks.storage.mockImplementation(() => {
    throw new Error("Unexpected external storage operation");
  });
  mocks.storageGet.mockResolvedValue(originalPdf);
  mocks.storagePut.mockImplementation(async (key: string) => {
    if (key.endsWith("/certificate.enc")) afterArtifacts?.();
    return { key, url: "https://synthetic.invalid/not-public" };
  });
  mocks.inspectPdf.mockResolvedValue({ sha256: sha, pageCount: 1 });
  mocks.signature.mockImplementation(async (image: string) => {
    if (image === "blank")
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Synthetic blank signature",
      });
    const bytes = Buffer.from(image.split(",")[1], "base64");
    return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  });
  mocks.buildPdf.mockResolvedValue({
    signedPdf: Buffer.from("synthetic signed PDF"),
    certificatePdf: Buffer.from("synthetic certificate"),
    signedSha256: "b".repeat(64),
    certificateSha256: "c".repeat(64),
    evidenceSha256: "d".repeat(64),
  });
  mocks.provider.mockImplementation(() => {
    throw new Error("External provider forbidden in integration test");
  });
});

describe("exact frozen PDF API and submitted bindings through real handlers", () => {
  it("join template keeps existing fields and returns exact service bytes and SHA", async () => {
    await expect(caller().join.getContractTemplate()).resolves.toEqual({
      id: 7,
      name: template.name,
      pdfUrl: template.pdfUrl,
      templateId: 7,
      versionLabel: template.name,
      documentSha256: sha,
      pdfBase64: originalPdf.toString("base64"),
      feeSchedule: getCurrentAgreementFeeSchedule(),
    });
    expect(mocks.load).toHaveBeenCalledWith(
      template,
      getCurrentAgreementFeeSchedule()
    );
  });
  it("CRM getByToken loads the registered contract template even when inactive", async () => {
    db.seed(contractTemplates, [{ ...template, isActive: false }]);
    const result = await caller().crm.contracts.getByToken({
      token: "own-crm-token",
    });
    expect(result).toMatchObject({
      contractId: 66,
      prospectId: 77,
      templatePdfUrl: template.pdfUrl,
      templateId: 7,
      documentSha256: sha,
      pdfBase64: originalPdf.toString("base64"),
    });
    expect(mocks.load).toHaveBeenCalledWith(
      { ...template, isActive: false },
      getCurrentAgreementFeeSchedule()
    );
    expect(mocks.active).not.toHaveBeenCalled();
  });
  it("CRM missing registered template fails instead of displaying another PDF", async () => {
    db.seed(contractTemplates, []);
    await expect(
      caller().crm.contracts.getByToken({ token: "own-crm-token" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it.each([joinSign, inviteSign, crmSign])(
    "requires exact template/hash, explicit consent and signature",
    async sign => {
      for (const changes of [
        { templateId: undefined },
        { documentSha256: undefined },
        { consentConfirmed: false },
        { consentConfirmed: undefined },
        { documentSha256: "bad" },
        { signatureDataUrl: "" },
      ]) {
        await expect(sign(changes)).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
      }
      expect(mocks.prepare).not.toHaveBeenCalled();
      expect(db.writes).toEqual([]);
    }
  );
  it.each([joinSign, inviteSign, crmSign])(
    "rejects stale hash or version before signature commit",
    async sign => {
      await expect(
        sign({ documentSha256: "c".repeat(64) })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(sign({ templateId: 9 })).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(db.writes).toEqual([]);
      expect(db.state.evidence).toBeUndefined();
    }
  );
  it.each([joinSign, inviteSign, crmSign])(
    "rejects invalid drawn signature at evidence boundary",
    async sign => {
      await expect(sign({ signatureDataUrl: "blank" })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(db.writes).toEqual([]);
    }
  );
});

describe("atomic source commits and server-authoritative evidence", () => {
  it("join uses session identity, one Date, original SHA hash and server JSON snapshot", async () => {
    const result = await joinSign();
    expect(result).toEqual({
      success: true,
      alreadySigned: false,
      step: "payment",
    });
    const preparedInput = mocks.prepare.mock.calls[0][0];
    const row = db.rows(joinSessions)[0];
    expect(preparedInput).toMatchObject({
      source: "join",
      sourceId: 11,
      userId: null,
      signerEmail: actor.email,
      ipAddress: "192.0.2.1",
      userAgent: "Synthetic Agent",
    });
    expect(row.contractSignedAt).toEqual(preparedInput.signedAt);
    expect(preparedInput.signedAt.getMilliseconds()).toBe(0);
    expect(JSON.parse(row.contractTextSnapshot)).toMatchObject({
      kind: "frozen-contract-pdf-v1",
      templateId: 7,
      documentSha256: sha,
    });
    expect(row.contractTextSnapshot).not.toContain("UNTRUSTED");
    expect(row.contractHash).toBe(
      createHash("sha256")
        .update(
          [
            sha,
            png,
            row.contractSignedAt.toISOString(),
            input.signerName,
            "192.0.2.1",
          ].join("|")
        )
        .digest("hex")
    );
    expect(db.writes.every(w => w.transactional)).toBe(true);
    expect(db.state.evidence).toHaveLength(1);
    expect(mocks.lateCheck.mock.calls[0][0]).toBe(mocks.save.mock.calls[0][0]);
  });
  it("join records known session owner, never caller-provided identity", async () => {
    db.seed(joinSessions, [session({ userId: actor.id })]);
    await joinSign({ userId: 999, sourceId: 999 }, actor);
    expect(mocks.prepare.mock.calls[0][0]).toMatchObject({
      sourceId: 11,
      userId: actor.id,
    });
  });
  it("invite evidence and dedicated join row belong only to invited signed-in account", async () => {
    db.rows(teamInvites).push(invite({ id: 34, token: "other-token" }));
    db.rows(joinSessions)[0].signatureDataUrl = "historical-personal-signature";
    await inviteSign({ userId: 999, sourceId: 999 });
    expect(mocks.prepare.mock.calls[0][0]).toMatchObject({
      source: "invite",
      sourceId: 33,
      userId: actor.id,
      signerEmail: " PERSON@example.test ",
    });
    expect(db.rows(joinSessions)[0].signatureDataUrl).toBe(
      "historical-personal-signature"
    );
    const joined = db.rows(joinSessions)[1];
    expect(joined).toMatchObject({
      userId: actor.id,
      email: actor.email,
      membershipTier: "first_class",
      membershipType: "team_member",
      step: "complete",
      signatureDataUrl: png,
      consentConfirmed: true,
    });
    expect(joined.contractSignedAt).toEqual(
      mocks.prepare.mock.calls[0][0].signedAt
    );
    expect(db.rows(teamInvites).map(r => r.status)).toEqual([
      "accepted",
      "expired",
    ]);
    expect(db.rows(agentCrmProfiles)[0]).toMatchObject({
      teamId: 44,
      membershipTier: "first_class",
      monthlySub: "175.00",
      paymentExempt: true,
      paymentExemptReason: "Team member — covered by Team Leader",
    });
    expect(db.writes.every(w => w.transactional)).toBe(true);
    expect(db.state.evidence).toHaveLength(1);
  });
  it("invite new profile preserves original ID and exemption values", async () => {
    db.seed(agentCrmProfiles, []);
    await inviteSign();
    expect(db.rows(agentCrmProfiles)[0]).toMatchObject({
      userId: actor.id,
      teamId: 44,
      uniqueAgentId: "JLT-0001",
      membershipTier: "first_class",
      monthlySub: "175.00",
      paymentExempt: true,
    });
  });
  it("CRM retains original sign fields with private PDF URL and no public signature upload", async () => {
    await expect(crmSign()).resolves.toEqual({
      success: true,
      redirectUrl: "https://payment.example.test/join",
      hasPaymentUrl: true,
    });
    const row = db.rows(prospectContracts)[0];
    expect(mocks.prepare.mock.calls[0][0]).toMatchObject({
      source: "crm",
      sourceId: 66,
      userId: null,
      signerEmail: actor.email,
    });
    expect(row).toMatchObject({
      signerName: input.signerName,
      signerAddress: input.signerAddress,
      signatureDataUrl: png,
      signedPdfUrl: "/api/signed-agreements/crm-66/signed",
      signedPdfKey: expect.stringMatching(
        /^private\/signed-agreements\/.*\/signed\.enc$/
      ),
      signingIp: "192.0.2.1",
      signingUserAgent: "Synthetic Agent",
      consentConfirmed: true,
    });
    expect(row.signedAt).toEqual(mocks.prepare.mock.calls[0][0].signedAt);
    expect(row.contractHash).toBe(
      createHash("sha256")
        .update(
          [
            sha,
            png,
            row.signedAt.toISOString(),
            input.signerName,
            "192.0.2.1",
          ].join("|")
        )
        .digest("hex")
    );
    expect(row.contractTextSnapshot).not.toContain("UNTRUSTED");
    expect(mocks.storage).not.toHaveBeenCalled();
    expect(mocks.moveStage).toHaveBeenCalledWith(
      77,
      "Approved",
      null,
      "Contract signed by prospect"
    );
    expect(mocks.email).toHaveBeenCalledTimes(1);
    expect(db.state.evidence).toHaveLength(1);
  });
  it.each([joinSign, inviteSign, crmSign])(
    "storage/preparation failure never signs or starts onboarding side effects",
    async sign => {
      const before = structuredClone(db.state);
      mocks.storagePut.mockRejectedValue(
        new Error("Synthetic encrypted upload failure")
      );
      await expect(sign()).rejects.toThrow(
        "Synthetic encrypted upload failure"
      );
      expect(db.state).toEqual(before);
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.email).not.toHaveBeenCalled();
      expect(mocks.moveStage).not.toHaveBeenCalled();
      expect(mocks.provider).not.toHaveBeenCalled();
    }
  );
  it.each([joinSign, inviteSign, crmSign])(
    "evidence insert failure rolls back original signature/invite/profile writes",
    async sign => {
      const before = structuredClone(db.state);
      db.failInsertTable = getTableName(managementHqDatasets);
      await expect(sign()).rejects.toThrow("Synthetic insert failure");
      expect(db.state).toEqual(before);
      expect(db.writes).toEqual([]);
      expect(mocks.email).not.toHaveBeenCalled();
      expect(mocks.moveStage).not.toHaveBeenCalled();
    }
  );
  it("profile write failure rolls back invite acceptance, dedicated signing row and evidence", async () => {
    db.seed(agentCrmProfiles, []);
    db.failInsertTable = getTableName(agentCrmProfiles);
    const before = structuredClone(db.state);
    await expect(inviteSign()).rejects.toThrow("Synthetic insert failure");
    expect(db.state).toEqual(before);
    expect(db.state.evidence).toBeUndefined();
  });
  it.each([joinSign, inviteSign, crmSign])(
    "late template or registered key change aborts the locked transaction",
    async sign => {
      const before = structuredClone(db.state);
      afterArtifacts = () => {
        db.rows(contractTemplates)[0].pdfKey = "registered/replaced.pdf";
      };
      await expect(sign()).rejects.toMatchObject({ code: "CONFLICT" });
      expect(db.rows(joinSessions)).toEqual(before[getTableName(joinSessions)]);
      expect(db.state.evidence).toBeUndefined();
      expect(mocks.save).not.toHaveBeenCalled();
    }
  );
});

describe("join replay, step and manual recovery safety", () => {
  it("same MAC-verified saved evidence replays return existing step without any overwrite", async () => {
    await joinSign();
    const before = structuredClone(db.state);
    vi.clearAllMocks();
    await expect(joinSign()).resolves.toEqual({
      success: true,
      alreadySigned: true,
      step: "payment",
    });
    expect(db.state).toEqual(before);
    expect(mocks.readEvidence).toHaveBeenCalledWith("join", 11, db);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("new signature/hash/name/address cannot overwrite saved evidence", async () => {
    await joinSign();
    const before = structuredClone(db.state);
    for (const changes of [
      { signatureDataUrl: "data:image/png;base64,ZGlmZmVyZW50" },
      { documentSha256: "c".repeat(64) },
      { signerName: "Different Person" },
      { signerAddress: "13 Another Street" },
      { templateId: 9 },
    ]) {
      await expect(joinSign(changes)).rejects.toMatchObject({
        code: "CONFLICT",
      });
    }
    expect(db.state).toEqual(before);
  });
  it("new saved metadata corruption or missing evidence fails closed without rewrite", async () => {
    await joinSign();
    const row = db.rows(joinSessions)[0];
    db.state.evidence![0].metadata.signerEmail = "other@example.test";
    await expect(joinSign()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    db.state.evidence = [];
    db.seed(managementHqDatasets, []);
    await expect(joinSign()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(row.signatureDataUrl).toBe(png);
  });
  it("legacy signed records replay current step without fabricating PDF evidence", async () => {
    db.seed(joinSessions, [
      session({
        step: "complete",
        signatureDataUrl: "old-signature",
        contractSignedAt: new Date("2020-01-01"),
        contractTextSnapshot: "old full text",
        contractHash: "old-hash",
        joiningFeeManualReceipt: { external: true },
        billingRequestId: "BRQ_HISTORICAL",
      }),
    ]);
    const before = structuredClone(db.state);
    await expect(joinSign()).resolves.toEqual({
      success: true,
      alreadySigned: true,
      step: "complete",
    });
    expect(db.state).toEqual(before);
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it.each(["payment", "complete", "plan"])(
    "stale unsigned %s step cannot re-sign or erase billing/payment fields",
    async step => {
      db.seed(joinSessions, [
        session({
          step,
          billingRequestId: "BRQ_EXISTING",
          billingRequestFlowUrl: "https://payment.invalid/existing",
        }),
      ]);
      const before = structuredClone(db.state);
      await expect(joinSign()).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(db.state).toEqual(before);
    }
  );
  it.each([
    { joiningFeeManualReceipt: { opaque: true } },
    { joiningFeePaidAt: new Date("2026-12-01") },
  ])("unsigned recovery/payment marker blocks signing %j", async changes => {
    db.seed(joinSessions, [session(changes)]);
    await expect(joinSign()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.provider).not.toHaveBeenCalled();
  });
  it("manual receipt on a different application with same normalized email prevents reopening", async () => {
    db.rows(joinSessions).push(
      session({
        id: 12,
        sessionToken: "old-token",
        email: " PERSON@example.test ",
        joiningFeeManualReceipt: { opaque: true },
      })
    );
    await expect(joinSign()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it("startSession resume retains existing signed payment step and original provider URL", async () => {
    db.seed(joinSessions, [
      session({
        step: "payment",
        contractSignedAt: new Date("2026-01-01"),
        signatureDataUrl: "old-signature",
        billingRequestId: "BRQ_EXISTING",
        billingRequestFlowUrl: "https://payment.invalid/existing",
      }),
    ]);
    await expect(
      caller().join.startSession({
        email: actor.email,
        membershipTier: "business_class",
        membershipType: "solo",
      })
    ).resolves.toEqual({
      sessionToken: "own-session-token",
      step: "payment",
      isResumed: true,
      feeSchedule: getCurrentAgreementFeeSchedule(),
    });
    expect(db.rows(joinSessions)[0]).toMatchObject({
      signatureDataUrl: "old-signature",
      billingRequestId: "BRQ_EXISTING",
      billingRequestFlowUrl: "https://payment.invalid/existing",
      step: "payment",
    });
  });
  it("manual-recovery startSession and initiatePayment protections remain in effect", async () => {
    db.seed(joinSessions, [
      session({
        joiningFeeManualReceipt: { opaque: true },
        contractSignedAt: new Date("2026-01-01"),
      }),
    ]);
    await expect(
      caller().join.startSession({
        email: actor.email,
        membershipTier: "business_class",
        membershipType: "solo",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().join.initiatePayment({
        sessionToken: "own-session-token",
        origin: "https://portal.example.test",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.provider).not.toHaveBeenCalled();
  });
  it("existing provider flow still returns its URL without another provider call", async () => {
    db.seed(joinSessions, [
      session({
        step: "payment",
        contractSignedAt: new Date("2026-01-01"),
        billingRequestFlowUrl: "https://payment.invalid/existing",
      }),
    ]);
    await expect(
      caller().join.initiatePayment({
        sessionToken: "own-session-token",
        origin: "https://portal.example.test",
      })
    ).resolves.toEqual({
      authorisationUrl: "https://payment.invalid/existing",
    });
    expect(mocks.provider).not.toHaveBeenCalled();
  });
});

describe("token/own-signer bindings and concurrent source change checks", () => {
  it("wrong personal token or logged-in identity never signs another session", async () => {
    await expect(
      joinSign({ sessionToken: "wrong-token" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      joinSign({}, { ...actor, email: "other@example.test" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    db.seed(joinSessions, [session({ userId: 99 })]);
    await expect(joinSign({}, actor)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it("anonymous invite and wrong invited account/token are rejected before preparation", async () => {
    await expect(inviteSign({}, null)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      inviteSign({}, { ...actor, email: "other@example.test" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(inviteSign({ token: "wrong-token" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it("CRM wrong token or logged-in prospect mismatch never signs", async () => {
    await expect(crmSign({ token: "wrong-token" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      crmSign({}, { ...actor, email: "other@example.test" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it("original merged account guard remains active for linked personal sessions", async () => {
    db.seed(joinSessions, [session({ userId: actor.id })]);
    mocks.rawDb.mockResolvedValue({
      execute: vi
        .fn()
        .mockResolvedValue([[{ sourceUserId: actor.id, primaryUserId: 99 }]]),
    });
    await expect(joinSign({}, actor)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it.each(["impersonatedBy", "supportImpersonation"])(
    "real guard rejects signed %s cookie even with no public user",
    async flag => {
      mocks.verifySession.mockResolvedValue({
        openId: actor.openId,
        [flag]: flag === "impersonatedBy" ? 1 : { mode: "staff_support_v1" },
      });
      await expect(
        caller(null, "signed-support-cookie").join.signContract({
          sessionToken: "own-session-token",
          ...input,
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller(null, "signed-support-cookie").crm.contracts.sign({
          token: "own-crm-token",
          origin: "https://portal.example.test",
          ...input,
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller(actor, "signed-support-cookie").join.acceptInvite({
          token: "own-invite-token",
          ...input,
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.verifySession).toHaveBeenCalledWith(
        "signed-support-cookie",
        { allowExpiredForLifecycle: true }
      );
      expect(mocks.prepare).not.toHaveBeenCalled();
    }
  );
  it.each([joinSign, inviteSign, crmSign])(
    "real middleware/guard rejects business staff and bot signing",
    async sign => {
      db.seed(businessStaffMemberships, [
        {
          id: 1,
          ownerUserId: 55,
          staffUserId: actor.id,
          status: "revoked",
          revision: 1,
          permissions: {},
        },
      ]);
      await expect(sign({}, actor)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      db.seed(businessStaffMemberships, []);
      await expect(
        sign({}, { ...actor, id: -1, role: "admin" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.prepare).not.toHaveBeenCalled();
    }
  );
  it("personal identity or step changed after artifact preparation fails locked commit", async () => {
    db.beforeTransaction = () => {
      db.rows(joinSessions)[0].userId = 999;
    };
    await expect(joinSign()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("personal step changed to payment during preparation preserves current provider state", async () => {
    db.beforeTransaction = () => {
      Object.assign(db.rows(joinSessions)[0], {
        step: "payment",
        billingRequestId: "BRQ_CONCURRENT",
        billingRequestFlowUrl: "https://payment.invalid/concurrent",
      });
    };
    await expect(joinSign()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.rows(joinSessions)[0]).toMatchObject({
      step: "payment",
      billingRequestId: "BRQ_CONCURRENT",
      billingRequestFlowUrl: "https://payment.invalid/concurrent",
      signatureDataUrl: null,
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("a concurrently committed identical join signature returns replay without another evidence write", async () => {
    await joinSign();
    const signed = structuredClone(db.rows(joinSessions)[0]);
    const savedEvidence = structuredClone(db.rows(managementHqDatasets));
    db.seed(joinSessions, [session()]);
    db.state.evidence = [];
    db.seed(managementHqDatasets, []);
    vi.clearAllMocks();
    db.beforeTransaction = () => {
      db.seed(joinSessions, [signed]);
      db.seed(managementHqDatasets, savedEvidence);
      db.state.evidence = db.rows(managementHqDatasets).map(r => r.state);
    };
    await expect(joinSign()).resolves.toEqual({
      success: true,
      alreadySigned: true,
      step: "payment",
    });
    expect(mocks.prepare).toHaveBeenCalledTimes(1);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(db.state.evidence).toHaveLength(1);
  });
  it("expired personal, invite and CRM tokens fail before preparation", async () => {
    db.seed(joinSessions, [session({ expiresAt: new Date("2000-01-01") })]);
    db.seed(teamInvites, [invite({ expiresAt: new Date("2000-01-01") })]);
    db.seed(prospectContracts, [
      contract({ signingTokenExpiresAt: new Date("2000-01-01") }),
    ]);
    await expect(joinSign()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(inviteSign()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(crmSign()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it.each([
    {
      sign: joinSign,
      table: joinSessions,
      dateKey: "expiresAt",
      code: "FORBIDDEN",
    },
    {
      sign: inviteSign,
      table: teamInvites,
      dateKey: "expiresAt",
      code: "FORBIDDEN",
    },
    {
      sign: crmSign,
      table: prospectContracts,
      dateKey: "signingTokenExpiresAt",
      code: "BAD_REQUEST",
    },
  ])(
    "expiry during artifact preparation aborts original-row commit $dateKey",
    async ({ sign, table, dateKey, code }) => {
      db.beforeTransaction = () => {
        db.rows(table)[0][dateKey] = new Date("2000-01-01");
      };
      await expect(sign()).rejects.toMatchObject({ code });
      expect(mocks.save).not.toHaveBeenCalled();
      expect(db.state.evidence).toBeUndefined();
    }
  );
  it("late manual receipt from another application still blocks locked commit", async () => {
    db.beforeTransaction = () => {
      db.rows(joinSessions).push(
        session({
          id: 12,
          sessionToken: "other-token",
          joiningFeeManualReceipt: { opaque: true },
        })
      );
    };
    await expect(joinSign()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("invite token/email/team substitution after preparation cannot attach evidence to another identity", async () => {
    db.beforeTransaction = () => {
      db.rows(teamInvites)[0].invitedEmail = "someone-else@example.test";
    };
    await expect(inviteSign()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.rows(joinSessions)).toHaveLength(1);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("accepted invite replay is rejected without duplicate joins, evidence or profile writes", async () => {
    await inviteSign();
    const before = structuredClone(db.state);
    vi.clearAllMocks();
    await expect(inviteSign()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.state).toEqual(before);
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it("late invite status/CRM signature changes cannot overwrite the first acceptance", async () => {
    db.beforeTransaction = () => {
      db.rows(teamInvites)[0].status = "accepted";
    };
    await expect(inviteSign()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.save).not.toHaveBeenCalled();
    db.beforeTransaction = () => {
      db.rows(prospectContracts)[0].signedAt = new Date("2020-01-01");
    };
    await expect(crmSign()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("old CRM rows remain entirely unchanged on replay", async () => {
    db.seed(prospectContracts, [
      contract({
        signedAt: new Date("2020-01-01"),
        signatureDataUrl: "https://old-signature.invalid/image.png",
        signedPdfUrl: "https://old-signature.invalid/image.png",
        contractTextSnapshot: "historical text",
      }),
    ]);
    const before = structuredClone(db.state);
    await expect(crmSign()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.state).toEqual(before);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.storage).not.toHaveBeenCalled();
  });
});

describe("late current-session authority after real PDF and encrypted storage preparation", () => {
  const routes = [
    { name: "personal join", sign: joinSign },
    { name: "invite", sign: inviteSign },
    { name: "CRM", sign: crmSign },
  ];
  it.each(routes)(
    "$name rejects session revocation after all three artifacts exist",
    async ({ sign }) => {
      const before = structuredClone(db.state);
      afterArtifacts = () => {
        mocks.authenticateRequest.mockRejectedValue(
          ForbiddenError("Synthetic revoked portal session")
        );
      };
      await expect(sign({}, actor)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mocks.buildPdf).toHaveBeenCalledTimes(1);
      expect(mocks.storagePut).toHaveBeenCalledTimes(3);
      expect(mocks.authenticateRequest).toHaveBeenCalledTimes(2);
      expect(db.transactions).toBe(0);
      expect(db.state).toEqual(before);
      expect(db.writes).toEqual([]);
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.email).not.toHaveBeenCalled();
      expect(mocks.moveStage).not.toHaveBeenCalled();
      expect(mocks.provider).not.toHaveBeenCalled();
    }
  );
  for (const changes of [
    { label: "deactivation", isActive: false },
    { label: "suspension", portalStatus: "suspended" },
    { label: "paused account", portalStatus: "paused" },
    { label: "cancelled account", portalStatus: "cancelled" },
    { label: "actor substitution", id: 999 },
    { label: "role substitution", role: "admin" },
    { label: "read-only account", email: READ_ONLY_PORTAL_EMAIL },
  ]) {
    it.each(routes)(
      `$name rejects late ${changes.label} before starting a transaction`,
      async ({ sign }) => {
        const before = structuredClone(db.state);
        afterArtifacts = () => {
          mocks.authenticateRequest.mockResolvedValue({ ...actor, ...changes });
        };
        await expect(sign({}, actor)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(mocks.storagePut).toHaveBeenCalledTimes(3);
        expect(mocks.authenticateRequest).toHaveBeenCalledTimes(2);
        expect(db.transactions).toBe(0);
        expect(db.state).toEqual(before);
        expect(db.writes).toEqual([]);
        expect(mocks.save).not.toHaveBeenCalled();
        expect(mocks.email).not.toHaveBeenCalled();
        expect(mocks.moveStage).not.toHaveBeenCalled();
      }
    );
  }
  it.each(routes)(
    "$name rejects a newly managed business employee after preparation",
    async ({ sign }) => {
      afterArtifacts = () => {
        db.seed(businessStaffMemberships, [
          {
            id: 1,
            ownerUserId: 55,
            staffUserId: actor.id,
            status: "revoked",
            revision: 1,
            permissions: {},
          },
        ]);
      };
      await expect(sign({}, actor)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mocks.storagePut).toHaveBeenCalledTimes(3);
      expect(db.transactions).toBe(0);
      expect(db.writes).toEqual([]);
      expect(db.state.evidence).toBeUndefined();
      expect(mocks.email).not.toHaveBeenCalled();
      expect(mocks.moveStage).not.toHaveBeenCalled();
    }
  );
  it.each(routes)(
    "$name uses the refreshed email, not the captured context",
    async ({ sign }) => {
      afterArtifacts = () => {
        mocks.authenticateRequest.mockResolvedValue({
          ...actor,
          email: "different@example.test",
        });
      };
      await expect(sign({}, actor)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mocks.storagePut).toHaveBeenCalledTimes(3);
      expect(db.writes).toEqual([]);
      expect(db.state.evidence).toBeUndefined();
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.email).not.toHaveBeenCalled();
      expect(mocks.moveStage).not.toHaveBeenCalled();
    }
  );
  it.each([
    { name: "personal join", sign: joinSign },
    { name: "CRM", sign: crmSign },
  ])(
    "$name keeps anonymous bearer-token signing without session authentication",
    async ({ sign }) => {
      await expect(sign()).resolves.toMatchObject({ success: true });
      expect(mocks.authenticateRequest).not.toHaveBeenCalled();
      expect(mocks.storagePut).toHaveBeenCalledTimes(3);
      expect(db.state.evidence).toHaveLength(1);
    }
  );
});

describe("CRM source owner retention and locked prospect identity", () => {
  it.each([null, actor])(
    "known source owner A remains evidence owner for bearer actor %j, never visitor B",
    async user => {
      const ownerA = 101;
      db.seed(prospects, [{ ...prospect, linkedUserId: ownerA }]);
      await crmSign({ userId: 999, linkedUserId: 999 }, user);
      expect(mocks.prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          source: "crm",
          sourceId: 66,
          userId: ownerA,
          signerEmail: prospect.email,
        }),
        getCurrentAgreementFeeSchedule()
      );
      expect(db.state.evidence![0].userId).toBe(ownerA);
      expect(db.rows(managementHqDatasets)[0]).toMatchObject({
        ownerUserId: ownerA,
        state: { source: "crm", sourceId: 66, userId: ownerA },
      });
      expect(db.rows(prospects)[0].linkedUserId).toBe(ownerA);
    }
  );
  it.each([
    { from: 101, to: 202 },
    { from: 101, to: null },
    { from: null, to: 202 },
  ])(
    "owner link change $from -> $to during preparation aborts evidence and signing commit",
    async ({ from, to }) => {
      db.seed(prospects, [{ ...prospect, linkedUserId: from }]);
      db.beforeTransaction = () => {
        db.rows(prospects)[0].linkedUserId = to;
      };
      await expect(crmSign()).rejects.toMatchObject({ code: "CONFLICT" });
      expect(mocks.prepare).toHaveBeenCalledWith(
        expect.objectContaining({ userId: from }),
        getCurrentAgreementFeeSchedule()
      );
      expect(mocks.storagePut).toHaveBeenCalledTimes(3);
      expect(db.transactions).toBe(1);
      expect(db.rows(prospects)[0].linkedUserId).toBe(to);
      expect(db.rows(prospectContracts)[0]).toMatchObject({
        signedAt: null,
        signatureDataUrl: null,
      });
      expect(db.writes).toEqual([]);
      expect(db.rows(managementHqDatasets)).toEqual([]);
      expect(db.state.evidence).toBeUndefined();
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.email).not.toHaveBeenCalled();
      expect(mocks.moveStage).not.toHaveBeenCalled();
    }
  );
  it("prospect email replacement under the lock aborts without changing signing or continuation writers", async () => {
    db.seed(prospects, [{ ...prospect, linkedUserId: 101 }]);
    db.beforeTransaction = () => {
      db.rows(prospects)[0].email = "changed@example.test";
    };
    await expect(crmSign()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.storagePut).toHaveBeenCalledTimes(3);
    expect(db.writes).toEqual([]);
    expect(db.state.evidence).toBeUndefined();
    expect(db.rows(prospectContracts)[0]).toMatchObject({
      signedAt: null,
      signatureDataUrl: null,
    });
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.email).not.toHaveBeenCalled();
    expect(mocks.moveStage).not.toHaveBeenCalled();
  });
  it("nullable owner stays null even for a matching signed-in visitor and supports future linkage", async () => {
    await crmSign({}, actor);
    expect(db.rows(managementHqDatasets)[0]).toMatchObject({
      ownerUserId: 0,
      state: { userId: null },
    });
    const saved = structuredClone(db.rows(managementHqDatasets)[0]);
    db.rows(prospects)[0].linkedUserId = 101;
    const result = await agreements.getPreparedEvidenceBySource("crm", 66, db);
    expect(result).toMatchObject({ source: "crm", sourceId: 66, userId: null });
    expect(db.rows(managementHqDatasets)[0]).toEqual(saved);
    expect(db.rows(prospectContracts)[0].signedAt).toBeInstanceOf(Date);
  });
});

describe("approved business identity through all new-joiner signing routes", () => {
  it.each([joinSign, inviteSign, crmSign])(
    "rejects missing, incomplete or unconfirmed business identity before signing",
    async sign => {
      for (const businessIdentity of [
        undefined,
        {},
        { ...input.businessIdentity, legalName: " " },
        { ...input.businessIdentity, authorityConfirmed: false },
        {
          ...input.businessIdentity,
          businessType: "company",
          companyNumber: "",
        },
      ]) {
        await expect(sign({ businessIdentity })).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
      }
      expect(mocks.prepare).not.toHaveBeenCalled();
      expect(db.writes).toEqual([]);
      expect(mocks.email).not.toHaveBeenCalled();
      expect(mocks.provider).not.toHaveBeenCalled();
    }
  );
  it.each([joinSign, inviteSign, crmSign])(
    "freezes the normalized legal party in real evidence without changing continuation",
    async sign => {
      await sign({
        businessIdentity: {
          ...input.businessIdentity,
          legalName: "  Test Person  ",
          tradingName: "  Synthetic Travel  ",
        },
      });
      expect(mocks.prepare.mock.calls[0][0].businessIdentity).toEqual(
        input.businessIdentity
      );
      expect(db.state.evidence![0].metadata.businessIdentity).toEqual(
        input.businessIdentity
      );
      const captured = structuredClone(db.state.evidence![0]);
      db.rows(agentCrmProfiles)[0].businessName =
        "Later unrelated profile change";
      expect(db.state.evidence![0]).toEqual(captured);
      expect(
        db.rows(managementHqDatasets)[0].state.metadata.businessIdentity
      ).toEqual(input.businessIdentity);
    }
  );
  it("changed business details cannot replace an already signed personal joining agreement", async () => {
    await joinSign();
    const before = structuredClone(db.state);
    vi.clearAllMocks();
    await expect(
      joinSign({
        businessIdentity: {
          ...input.businessIdentity,
          tradingName: "Another business",
        },
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.state).toEqual(before);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

describe("fixed fee schedule through actual new-joiner signing routes", () => {
  it.each([joinSign, inviteSign, crmSign])(
    "requires a reviewed schedule version before signing",
    async sign => {
      await expect(
        sign({ feeScheduleVersion: undefined })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mocks.prepare).not.toHaveBeenCalled();
      expect(mocks.storagePut).not.toHaveBeenCalled();
      expect(db.writes).toEqual([]);
      expect(mocks.provider).not.toHaveBeenCalled();
    }
  );
  it.each([joinSign, inviteSign, crmSign])(
    "rejects a stale schedule before rendering or storing any agreement",
    async sign => {
      await expect(
        sign({ feeScheduleVersion: "membership-fees-old-v1" })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(mocks.buildPdf).not.toHaveBeenCalled();
      expect(mocks.storagePut).not.toHaveBeenCalled();
      expect(db.writes).toEqual([]);
      expect(mocks.email).not.toHaveBeenCalled();
      expect(mocks.provider).not.toHaveBeenCalled();
    }
  );
  it.each([joinSign, inviteSign, crmSign])(
    "stores the exact approved server schedule rather than injected caller prices",
    async sign => {
      await sign({ feeSchedule: { joiningFeePence: 1, vatIncluded: false } });
      const schedule = getCurrentAgreementFeeSchedule();
      expect(db.state.evidence![0].metadata.feeSchedule).toEqual(schedule);
      expect(
        db.rows(managementHqDatasets)[0].state.metadata.feeSchedule
      ).toEqual(schedule);
      expect(mocks.buildPdf.mock.calls[0][2].feeSchedule).toEqual(schedule);
      expect(
        mocks.buildPdf.mock.calls[0][2].feeSchedule.prices[2].joiningFeePence
      ).toBe(149700);
      expect(mocks.buildPdf.mock.calls[0][2].feeSchedule.vatIncluded).toBe(
        true
      );
      expect(mocks.provider).not.toHaveBeenCalled();
    }
  );
  it("rejects an altered fee version on a saved personal contract replay without writes", async () => {
    await joinSign();
    const before = structuredClone(db.state);
    vi.clearAllMocks();
    await expect(
      joinSign({ feeScheduleVersion: "membership-fees-old-v1" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.state).toEqual(before);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
