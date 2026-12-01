import type { HqImplementedState } from "./management-hq-ingestion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
const m = vi.hoisted(() => ({
  rows: [] as any[][],
  identityRows: [] as any[][],
  reportingDb: null as any,
  realDirectory: false,
  dbError: null as any,
  published: vi.fn(),
  strong: vi.fn(),
  root: null as any,
  sql: vi.fn(),
  pool: null as any,
  rawPool: vi.fn(),
  reportingActor: vi.fn(),
  liveOptions: null as any,
  status: vi.fn(),
  dashboardStatus: vi.fn(),
  dashboardEnabled: false,
  sampleRead: vi.fn(),
  directory: vi.fn(),
  owner: vi.fn(),
  staff: vi.fn(),
  csv: vi.fn(),
  provider: vi.fn(),
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: async () => null,
  assertBusinessStaffRouteAllowed: async () => undefined,
}));
vi.mock("./db", () => ({
  getDb: async () => {
    if (m.dbError) throw m.dbError;
    return {
      select: () => {
        const rows = m.rows.shift() ?? [{ ...fresh }];
        const q: any = {
          from: () => q,
          where: () => q,
          limit: async () => rows,
        };
        return q;
      },
    };
  },
  getRawDbPool: (...args: any[]) => m.rawPool(...args),
}));
vi.mock("mysql2/promise", () => ({
  createPool: () => {
    throw new Error("Native DB forbidden");
  },
}));
vi.mock("drizzle-orm/mysql2", () => ({
  drizzle: (pool: any) => {
    expect(pool).toBe(m.pool);
    return m.reportingDb;
  },
}));
vi.mock("./management-hq-background-pool", () => ({
  assertHqBackgroundDatabaseBinding: () => {
    if (process.env.DATABASE_URL !== "offline-detailed-reporting-db")
      throw new Error("DB drift");
  },
  getHqBackgroundPool: () => m.pool,
  requireHqBackgroundActor: (...args: any[]) => m.reportingActor(...args),
}));
vi.mock("./management-hq-store", async () => ({
  ...(await vi.importActual<any>("./management-hq-store")),
  createHqSampleStore: () => ({ read: m.sampleRead }),
}));
vi.mock("./management-hq-live-service", async () => ({
  ...(await vi.importActual<any>("./management-hq-live-service")),
  createHqLiveService: (options: any) => {
    m.liveOptions = options;
    return {
      readOverviewPublication: m.strong,
      configurationStatus: () => ({}),
      authorizeTrigger: () => false,
      invoke: m.provider,
      readPublished: m.published,
      getStatus: m.status,
      ...(m.dashboardEnabled ? { getDashboardStatus: m.dashboardStatus } : {}),
    };
  },
}));
vi.mock("./management-hq-identity", async () => {
  const actual = await vi.importActual<any>("./management-hq-identity");
  return {
    createPortalHqImplementedDirectory: (...args: any[]) =>
      m.realDirectory
        ? actual.createPortalHqImplementedDirectory(...args)
        : m.directory(...args),
  };
});
vi.mock("./management-hq-engine", async () => {
  const actual = await vi.importActual<any>("./management-hq-engine");
  return { ...actual, exportHqReportCsv: (...args: any[]) => m.csv(...args) };
});
import { managementHqRouter } from "./management-hq-router";
import { runHqImplementedSampleScenario } from "./management-hq-implemented-fixtures";
import {
  canonicalHqJson,
  exportHqReportCsv as wrappedCsv,
} from "./management-hq-engine";
import { buildHqLiveStatus } from "./management-hq-live-service";
import { createHqLiveConfig } from "./management-hq-live-config";
import { HQ_LIVE_SYNC_DATASET_ID } from "./management-hq-live-store";
import { encodeHqLiveV2Sync } from "./management-hq-storage-v2";
import { hqOverviewHash } from "./management-hq-business-overview-store";
const encode = (published: HqImplementedState, version = 8) =>
  encodeHqLiveV2Sync(
    { version, published, stage: null },
    createHqLiveConfig().sourceFingerprint()!
  ).manifest;
import {
  memoizeHqReportDirectory,
  withHqLiveReportMetadata,
} from "./management-hq-live-report";
const fresh = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const caller = (user: any = fresh) =>
  managementHqRouter.createCaller({ user, req: {}, res: {} } as any);
let state: Awaited<ReturnType<typeof runHqImplementedSampleScenario>>;
let live: ReturnType<typeof buildHqLiveStatus>;
const secret =
  "secret-credential customer@example.test https://provider.test/key?token=private SELECT private_payload";
beforeEach(async () => {
  vi.stubEnv("NODE_ENV", "production");
  for (const [key, value] of Object.entries({
    DATABASE_URL: "offline-detailed-reporting-db",
    HQ_LIVE_SYNC_ENABLED: "true",
    HQ_LIVE_READ_ENABLED: "true",
    HQ_ORBIT_REPORTING_BASE_URL:
      "https://reporting.orbittravel.co.uk/api/management-hq",
    HQ_ORBIT_REPORTING_API_KEY: "offline-orbit-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "offline-portal-token-" + "b".repeat(40),
  }))
    vi.stubEnv(key, value);
  vi.stubGlobal("fetch", m.provider);
  m.provider.mockReset().mockImplementation(() => {
    throw new Error("real provider forbidden");
  });
  m.rows = Array.from({ length: 9 }, () => [{ ...fresh }]);
  m.dbError = null;
  m.realDirectory = false;
  m.identityRows = [];
  m.reportingDb = {
    select: vi.fn(() => {
      const q: any = {
        from: () => q,
        where: () => q,
        leftJoin: () => q,
        limit: async () => m.identityRows.shift() ?? [],
      };
      return q;
    }),
  };
  state = await runHqImplementedSampleScenario("initial");
  live = {
    ...buildHqLiveStatus(createHqLiveConfig().status()),
    health: "ready",
    hasPublished: true,
    stateVersion: 8,
    generationId: state.metadata.generationId,
    sourceAgeSeconds: 12,
    isStale: false,
    lastSuccessfulCheckAt: "2026-11-24T12:00:00Z",
    lastPublishedAt: "2026-11-24T11:59:00Z",
  };
  m.published.mockReset().mockImplementation(async () => state);
  m.root = encode(state);
  m.pool = { execute: m.sql };
  m.sql.mockReset().mockImplementation(async () => {
    const text = JSON.stringify(m.root);
    return [
      [
        {
          datasetId: HQ_LIVE_SYNC_DATASET_ID,
          mode: "live",
          ownerUserId: 0,
          stateVersion: m.root.syncVersion,
          state: text,
          bytes: Buffer.byteLength(text),
        },
      ],
      [],
    ];
  });
  m.strong.mockReset().mockImplementation(async () => {
    const published = await m.published();
    return published
      ? {
          state: published,
          syncVersion: 8,
          manifestHash: hqOverviewHash(m.root),
          publishedSkeletonHash: hqOverviewHash(m.root.sync.published),
          publishedGroupsHash: hqOverviewHash(
            m.root.groups.filter((g: any) => g.part === "published")
          ),
        }
      : null;
  });
  m.reportingActor.mockReset().mockResolvedValue(undefined);
  m.rawPool.mockReset().mockImplementation(() => {
    throw new Error("Operational pool forbidden");
  });

  m.status.mockReset().mockImplementation(async () => ({ ...live }));
  m.dashboardEnabled = false;
  m.dashboardStatus.mockReset().mockImplementation(async () => ({
    ...live,
    payloadIntegrity: "unchecked",
    health: "progress",
    generationId: null,
    sourceAgeSeconds: null,
    isStale: null,
  }));
  m.sampleRead.mockReset();
  m.owner.mockReset().mockResolvedValue({
    userId: 101,
    uniqueAgentId: "JLT101",
    role: "agent",
    name: "Existing Portal Owner",
  });
  m.staff.mockReset().mockResolvedValue({
    userId: 102,
    uniqueAgentId: "JLT102",
    role: "staff",
    name: "Existing Assigned Staff",
  });
  m.directory.mockReset().mockImplementation(() => ({
    resolve: async () => null,
    resolveCurrentOwner: m.owner,
    resolveAssignedStaff: m.staff,
  }));
  const engine = await vi.importActual<any>("./management-hq-engine");
  m.csv.mockReset().mockImplementation(engine.exportHqReportCsv);
});
afterEach(() => {
  expect(m.provider).not.toHaveBeenCalled();
  expect(m.sampleRead).not.toHaveBeenCalled();
  expect(m.rawPool).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("actual HQ router production read boundaries", () => {
  it("protected status is unchecked admission only; report uses one strong publication and final anchor", async () => {
    m.dashboardEnabled = true;
    expect(await caller().status()).toMatchObject({
      reportMode: "live",
      stateVersion: 8,
      live: {
        payloadIntegrity: "unchecked",
        health: "progress",
        generationId: null,
      },
    });
    expect(m.dashboardStatus).toHaveBeenCalledOnce();
    expect(m.status).not.toHaveBeenCalled();
    expect(m.published).not.toHaveBeenCalled();
    expect(m.directory).not.toHaveBeenCalled();
    expect(
      (await caller().report({ year: 2026, detailPage: 0 })).sourceMode
    ).toBe("live");
    expect(m.dashboardStatus).toHaveBeenCalledOnce();
    expect(m.status).not.toHaveBeenCalled();
    expect(m.strong).toHaveBeenCalledOnce();
    expect(m.published).toHaveBeenCalledOnce();
    expect(m.directory).toHaveBeenCalledOnce();
  });
  it.each(["revoked", "config", "private-error"])(
    "dashboard observation retains fresh final %s denial",
    async mode => {
      m.dashboardEnabled = true;
      if (mode === "revoked")
        m.rows = [[fresh], [{ ...fresh, portalStatus: "suspended" }]];
      if (mode === "config")
        m.dashboardStatus.mockImplementation(async () => {
          vi.stubEnv("HQ_LIVE_READ_ENABLED", "false");
          return live;
        });
      if (mode === "private-error")
        m.dashboardStatus.mockRejectedValue(new Error(secret));
      const error = await caller()
        .status()
        .catch(error => error);
      expect(error.code).toBe(
        mode === "revoked" ? "FORBIDDEN" : "PRECONDITION_FAILED"
      );
      expect(error.message).not.toMatch(
        /secret|customer@|provider\.test|SELECT|private_payload/
      );
      expect(m.status).not.toHaveBeenCalled();
      expect(m.published).not.toHaveBeenCalled();
    }
  );
  it("flags off is disabled with no dataset reads", async () => {
    vi.stubEnv("HQ_LIVE_SYNC_ENABLED", "false");
    vi.stubEnv("HQ_LIVE_READ_ENABLED", "false");
    expect(await caller().status()).toMatchObject({
      reportMode: "disabled",
      liveConfigured: false,
      sampleEnabled: false,
      hasSample: false,
    });
    await expect(caller().report({ year: 2026 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(m.published).not.toHaveBeenCalled();
  });
  it.each(["TRUE", " true", "1"])(
    "malformed live flag %s cannot fall back to samples",
    async flag => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("HQ_LIVE_READ_ENABLED", flag);
      expect(await caller().status()).toMatchObject({
        reportMode: "live",
        sampleEnabled: false,
        liveConfigured: false,
      });
      await expect(
        caller().sample({ scenario: "initial", expectedVersion: null })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await expect(caller().report({ year: 2026 })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(m.published).not.toHaveBeenCalled();
    }
  );
  it("missing live source configuration does not report healthy zero", async () => {
    vi.stubEnv("HQ_ORBIT_REPORTING_API_KEY", "");
    expect(await caller().status()).toMatchObject({
      reportMode: "live",
      liveConfigured: false,
    });
    await expect(caller().exportCsv({ year: 2026 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(m.published).not.toHaveBeenCalled();
  });
  it("valid shared publication uses only the real directory and preserves unknown seller/finance", async () => {
    const result = await caller().report({ year: 2026 });
    expect(result).toMatchObject({
      sourceMode: "live",
      liveReady: false,
      stateVersion: state.version,
      publicationConsistency: "validated_publication_anchor_v1",
    });
    expect(result.bookings[0]).toMatchObject({
      seller: null,
      processor: null,
      currentOwner: { userId: 101 },
      assignedStaff: { userId: 102 },
      attributionState: "provisional_current_owner",
    });
    expect(result.bookings[0].financials.settledJltIncome).toBeNull();
    expect(result.limitations.join(" ")).not.toContain(
      "offline local examples"
    );
    expect(result.limitations.join(" ")).toContain(
      "acceptance is not yet verified"
    );
    expect(m.directory).toHaveBeenCalledOnce();
  });
  it("exports bounded LIVE CSV using existing report calculations", async () => {
    const result = await caller().exportCsv({ year: 2026, month: 1 });
    expect(result.filename).toBe("management-hq-LIVE-2026-01.csv");
    expect(result.csv).toContain("SYN-HQ-1");
    expect(result.csv).not.toContain("Synthetic Current Owner");
    expect(m.csv).toHaveBeenCalledOnce();
    expect(wrappedCsv).toBeDefined();
  });
  it.each(["report", "exportCsv"] as const)(
    "absent publication denies %s rather than sample/zero fallback",
    async op => {
      m.published.mockResolvedValue(null);
      await expect(caller()[op]({ year: 2026 })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(m.directory).not.toHaveBeenCalled();
    }
  );
  it.each(["report", "exportCsv"] as const)(
    "downgraded authority mid-%s suppresses all values",
    async op => {
      m.rows = [[fresh], [{ ...fresh, role: "admin" }]];
      await expect(caller()[op]({ year: 2026 })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
  );
  it("status authority downgrade suppresses safe status as well", async () => {
    m.rows = [[fresh], [{ ...fresh, isActive: false }]];
    await expect(caller().status()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it.each(["report", "exportCsv"] as const)(
    "read flag switched off after %s read suppresses cached results",
    async op => {
      m.owner.mockImplementation(async () => {
        vi.stubEnv("HQ_LIVE_READ_ENABLED", "false");
        return null;
      });
      await expect(caller()[op]({ year: 2026 })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
    }
  );
  it("source binding changed during read cannot return data", async () => {
    m.owner.mockImplementation(async () => {
      vi.stubEnv("HQ_ORBIT_REPORTING_API_KEY", "rotated-" + "x".repeat(40));
      return null;
    });
    await expect(caller().report({ year: 2026 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it("configuration change during CSV serialization is denied after serialization", async () => {
    m.csv.mockImplementation(() => {
      vi.stubEnv("HQ_LIVE_READ_ENABLED", "false");
      return "PRIVATE CSV";
    });
    await expect(caller().exportCsv({ year: 2026 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it.each(["report", "exportCsv"] as const)(
    "real final root rejects missing or changed publication for %s",
    async op => {
      m.sql.mockResolvedValueOnce([[], []]);
      await expect(caller()[op]({ year: 2026 })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      m.owner.mockImplementation(async () => {
        m.root = encode({ ...state, version: state.version + 1 }, 9);
        return null;
      });
      await expect(caller()[op]({ year: 2026 })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
    }
  );
  it.each(["sql", "source", "merge", "trpc", "trpc-prefix"])(
    "%s failures expose no provider/SQL credentials",
    async failure => {
      if (failure === "sql") m.dbError = new Error(secret);
      if (failure === "source")
        m.published.mockRejectedValue(new Error(secret));
      if (failure === "merge") m.owner.mockRejectedValue(new Error(secret));
      if (failure === "trpc")
        m.published.mockRejectedValue(
          new TRPCError({ code: "PRECONDITION_FAILED", message: secret })
        );
      if (failure === "trpc-prefix")
        m.published.mockRejectedValue(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Management HQ live reporting is " + secret,
          })
        );
      const error = await caller()
        .report({ year: 2026 })
        .catch(error => error);
      expect(error.code).toBe("PRECONDITION_FAILED");
      expect(error.message).not.toMatch(
        /secret|customer@|provider\.test|SELECT|private_payload/
      );
    }
  );
  it("transient source backoff still allows only the complete last-good report", async () => {
    live = {
      ...live,
      health: "backoff",
      lastErrorCode: "TIMEOUT",
      isStale: true,
      sourceAgeSeconds: 2000,
    };
    state.metadata.stale = true;
    m.root = encode(state);
    const result = await caller().report({ year: 2026 });
    expect(result).toMatchObject({
      sourceMode: "live",
      stale: true,
    });
  });
  it("source stale flag and source freshness target cannot be weakened", async () => {
    vi.stubEnv("HQ_LIVE_FRESHNESS_SECONDS", "60");
    state.metadata.stale = false;
    live.sourceAgeSeconds = 120;
    m.root = encode(state);
    expect(await caller().report({ year: 2026 })).toMatchObject({
      stale: true,
      freshnessTargetSeconds: 60,
    });
    state.metadata.stale = true;
    live.sourceAgeSeconds = 1;
    expect(
      withHqLiveReportMetadata(
        { limitations: [] } as any,
        state,
        createHqLiveConfig().status()
      ).stale
    ).toBe(true);
  });
  it("uses one isolated strict merge snapshot and constant exact pair queries across distinct coherent links", async () => {
    m.realDirectory = true;
    const template: any = Object.values(state.entities).find(
      r => r.entity.entityType === "booking"
    )!.entity;
    const businessTemplate: any = Object.values(state.entities).find(
      r => r.entity.entityType === "business"
    )!.entity;
    for (let i = 1; i <= 30; i++) {
      const entity = structuredClone(template);
      const business = structuredClone(businessTemplate);
      entity.entityId += i;
      entity.payload.orbitBookingId = entity.entityId;
      entity.payload.bookingRef = `PAIR-${i}`;
      business.entityId += i;
      business.payload.orbitTenantId = business.entityId;
      entity.payload.orbitTenantId = business.entityId;
      entity.payload.identity.orbitTenantId = business.entityId;
      for (const member of [
        ...entity.payload.identity.ownerCandidates,
        ...entity.payload.identity.members,
      ])
        member.tenantId = business.entityId;
      const link = business.payload.identity;
      link.orbitTenantId = business.entityId;
      link.ownerTenantUserId += i;
      link.ownerCandidates[0].id += i;
      for (const member of [...link.ownerCandidates, ...link.members])
        member.tenantId = business.entityId;
      link.members.find((m: any) => m.role === "owner").id += i;
      // Different business and owner-membership IDs share only the exact pair.
      if (i === 30) link.ownerCandidates.push({ ...link.ownerCandidates[0] });
      state.entities[`booking:${entity.entityId}`] = {
        entity,
        absent: false,
        canonicalPayload: canonicalHqJson(entity),
      };
      state.entities[`business:${business.entityId}`] = {
        entity: business,
        absent: false,
        canonicalPayload: canonicalHqJson(business),
      };
    }
    state.metadata.counts.bookingCount = 31;
    state.metadata.counts.businessCount = 31;
    m.root = encode(state);
    const person = (id: number, role = "agent") => ({
      id,
      name: `Existing ${id}`,
      role,
      uniqueAgentId: `JLT-${id}`,
    });
    // Both IDs independently find existing original 760, strictly canonicalized
    // to existing 101. Staff uses separate coherent exact IDs and never a seller.
    m.identityRows = [
      [{ userId: 760, uniqueAgentId: "SYN-MEMBER-1" }],
      [person(760)],
      [person(101)],
      [{ userId: 760, openId: "synthetic-owner-open-id" }],
      [person(760)],
      [person(101)],
      [{ userId: 47, uniqueAgentId: "SYN-STAFF-1" }],
      [person(47, "staff")],
      [{ userId: 47, openId: "synthetic-staff-open-id" }],
      [person(47, "staff")],
    ];
    const rootRead = m.sql.getMockImplementation()!;
    m.sql.mockImplementation(async (sql: string, ...args: any[]) =>
      sql.includes("agent_record_merges")
        ? [[{ sourceUserId: 760, primaryUserId: 101 }], []]
        : rootRead(sql, ...args)
    );
    const result = await caller().report({ year: 2026 });
    expect(result).toMatchObject({
      publicationConsistency: "validated_publication_anchor_v1",
      detailPage: { totalRows: 31 },
    });
    expect(result.agents).toHaveLength(1);
    expect(result.agents[0].agent.userId).toBe(101);
    expect(result.cohorts.unattributedCount).toBe(1);
    expect(
      result.bookings.every(
        b =>
          b.seller === null && b.attributionState !== "verified_original_seller"
      )
    ).toBe(true);
    expect(m.reportingDb.select).toHaveBeenCalledTimes(10);
    expect(m.identityRows).toEqual([]);
    expect(
      m.sql.mock.calls.filter(([sql]) => sql.includes("agent_record_merges"))
    ).toHaveLength(1);
    expect(m.rawPool).not.toHaveBeenCalled();
    await expect(m.liveOptions.controlledCatchupGuard()).rejects.toThrow(
      "HQ_REPORT_REQUEST_SETTLED"
    );
  });
  it.each([
    "cycle",
    "duplicate",
    "missing-original",
    "missing-canonical",
    "over-cap",
    "missing-table",
  ])(
    "real report directory fails closed for strict %s history/existing-person evidence",
    async failure => {
      m.realDirectory = true;
      const person = (id: number) => ({
        id,
        name: `Existing ${id}`,
        role: "agent",
        uniqueAgentId: `JLT-${id}`,
      });
      m.identityRows = [
        [{ userId: 760, uniqueAgentId: "SYN-MEMBER-1" }],
        failure === "missing-original" ? [] : [person(760)],
        [],
      ];
      const rootRead = m.sql.getMockImplementation()!;
      m.sql.mockImplementation(async (sql: string, ...args: any[]) => {
        if (!sql.includes("agent_record_merges")) return rootRead(sql, ...args);
        if (failure === "missing-table")
          throw Object.assign(new Error(secret), { code: "ER_NO_SUCH_TABLE" });
        return [
          failure === "cycle"
            ? [{ sourceUserId: 760, primaryUserId: 760 }]
            : failure === "duplicate"
              ? [
                  { sourceUserId: 760, primaryUserId: 101 },
                  { sourceUserId: 760, primaryUserId: 102 },
                ]
              : failure === "over-cap"
                ? Array.from({ length: 5001 }, (_, i) => ({
                    sourceUserId: i + 1,
                    primaryUserId: i + 2,
                  }))
                : [{ sourceUserId: 760, primaryUserId: 101 }],
          [],
        ];
      });
      // Missing identity can be explicitly unresolved; strict history failures
      // must invalidate the complete report, never manufacture unmerged owners.
      if (failure === "missing-original" || failure === "missing-canonical") {
        const result = await caller().report({ year: 2026 });
        expect(result.bookings[0].currentOwner).toBeNull();
        expect(result.bookings[0].seller).toBeNull();
      } else {
        await expect(caller().report({ year: 2026 })).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
      }
      expect(m.rawPool).not.toHaveBeenCalled();
      expect(
        m.sql.mock.calls.filter(([sql]) => sql.includes("agent_record_merges"))
          .length
      ).toBeLessThanOrEqual(1);
    }
  );
  it.each(["report", "exportCsv"] as const)(
    "rejects changed published payload commitments for %s even if status sync is unchanged",
    async op => {
      m.owner.mockImplementation(async () => {
        const replacement = structuredClone(state);
        const entity: any = Object.values(replacement.entities).find(
          r => r.entity.entityType === "booking"
        )!.entity;
        entity.payload.bookingRef = "REPLACED";
        replacement.entities[`booking:${entity.entityId}`].canonicalPayload =
          canonicalHqJson(entity);
        m.root = encode(replacement, 9);
        return null;
      });
      await expect(caller()[op]({ year: 2026 })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(m.status).not.toHaveBeenCalled();
    }
  );
  it("rejects publication replacement during CSV serialization", async () => {
    const engine = await vi.importActual<any>("./management-hq-engine");
    m.csv.mockImplementation(report => {
      m.root = encode({ ...state, version: state.version + 1 }, 9);
      return engine.exportHqReportCsv(report);
    });
    await expect(caller().exportCsv({ year: 2026 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(m.sql).toHaveBeenCalledOnce();
  });
  it.each([
    "DATABASE_URL",
    "HQ_REGULAR_BACKGROUND_SYNC_ENABLED",
    "HQ_LIVE_READ_ENABLED",
  ])(
    "permanently latches observed %s drift through a caught guarded lookup",
    async key => {
      m.owner.mockImplementation(async () => {
        const original = process.env[key];
        vi.stubEnv(key, key === "HQ_LIVE_READ_ENABLED" ? "false" : "changed");
        const first = await m.liveOptions
          .controlledCatchupGuard()
          .catch((e: unknown) => e);
        vi.stubEnv(key, original);
        await expect(m.liveOptions.controlledCatchupGuard()).rejects.toBe(
          first
        );
        return null;
      });
      await expect(caller().report({ year: 2026 })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(m.sql).not.toHaveBeenCalled();
    }
  );
  it("requires a fresh reporting-pool actor at final settlement", async () => {
    const rootRead = m.sql.getMockImplementation()!;
    m.sql.mockImplementation(async (...args: any[]) => {
      m.reportingActor.mockRejectedValue(new Error("actor changed"));
      return rootRead(...args);
    });
    await expect(caller().report({ year: 2026 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(m.reportingActor).toHaveBeenCalledTimes(2);
  });
  it.each(["missing", "skeleton", "groups", "malformed-root", "unavailable"])(
    "denies invalid strong/final proof %s without falling back to status",
    async failure => {
      if (failure === "missing") m.strong.mockResolvedValue(null);
      if (failure === "skeleton" || failure === "groups") {
        const strong = m.strong.getMockImplementation()!;
        m.strong.mockImplementation(async () => ({
          ...(await strong()),
          [failure === "skeleton"
            ? "publishedSkeletonHash"
            : "publishedGroupsHash"]: "invalid",
        }));
      }
      if (failure === "malformed-root")
        m.sql.mockResolvedValue([[{ state: "malformed-private" }], []]);
      if (failure === "unavailable")
        m.strong.mockRejectedValue(new Error(secret));
      await expect(caller().report({ year: 2026 })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(m.status).not.toHaveBeenCalled();
    }
  );
  it("request-local directory memoizes equal source links and preserves rejected strict merges", async () => {
    const resolve = vi.fn().mockResolvedValue(null);
    const directory = memoizeHqReportDirectory({
      resolve: async () => null,
      resolveCurrentOwner: resolve,
    });
    await directory.resolveCurrentOwner!({ memberJltAgentId: "JLT101" } as any);
    await directory.resolveCurrentOwner!({ memberJltAgentId: "JLT101" } as any);
    expect(resolve).toHaveBeenCalledOnce();
    const failed = vi
      .fn()
      .mockRejectedValue(new Error("strict merge unavailable"));
    const failing = memoizeHqReportDirectory({
      resolve: async () => null,
      resolveCurrentOwner: failed,
    });
    await expect(failing.resolveCurrentOwner!({} as any)).rejects.toThrow();
    await expect(failing.resolveCurrentOwner!({} as any)).rejects.toThrow();
    expect(failed).toHaveBeenCalledOnce();
    const next = memoizeHqReportDirectory({
      resolve: async () => null,
      resolveCurrentOwner: resolve,
    });
    await next.resolveCurrentOwner!({ memberJltAgentId: "JLT101" } as any);
    expect(resolve).toHaveBeenCalledTimes(2);
  });
  it.each(["resolve", "resolveCurrentOwner", "resolveAssignedStaff"] as const)(
    "fresh guard brackets successful and rejected %s lookups without sharing cache across reports",
    async method => {
      for (const fails of [false, true]) {
        const events: string[] = [];
        const lookup = vi.fn(async () => {
          events.push("lookup");
          if (fails) throw new Error("strict merge unavailable");
          return null;
        });
        const guard = vi.fn(async () => {
          events.push("guard");
        });
        const directory = memoizeHqReportDirectory(
          {
            resolve: lookup,
            resolveCurrentOwner: lookup,
            resolveAssignedStaff: lookup,
          },
          guard
        );
        const first = directory[method]!({} as any);
        if (fails)
          await expect(first).rejects.toThrow("strict merge unavailable");
        else await expect(first).resolves.toBeNull();
        expect(events).toEqual(["guard", "lookup", "guard"]);
        if (method !== "resolve") {
          const second = directory[method]!({} as any);
          expect(second).toBe(first);
          if (fails)
            await expect(second).rejects.toThrow("strict merge unavailable");
          else await expect(second).resolves.toBeNull();
          expect(lookup).toHaveBeenCalledOnce();
          expect(guard).toHaveBeenCalledTimes(2);
        }
      }
    }
  );
  it("revoked pre-lookup guard prevents a read and revoked post-failure guard overrides the failed lookup", async () => {
    const lookup = vi.fn(async () => {
      throw new Error("private lookup failure");
    });
    const revoked = new Error("fixed revoked access");
    const guard = vi.fn(async () => {
      throw revoked;
    });
    await expect(
      memoizeHqReportDirectory({ resolve: lookup }, guard).resolve({} as any)
    ).rejects.toBe(revoked);
    expect(lookup).not.toHaveBeenCalled();
    guard.mockResolvedValueOnce(undefined);
    await expect(
      memoizeHqReportDirectory({ resolve: lookup }, guard).resolve({} as any)
    ).rejects.toBe(revoked);
    expect(lookup).toHaveBeenCalledOnce();
  });
  it("rejects arbitrary URL/key/source payloads on live report inputs", async () => {
    await expect(
      caller().report({
        year: 2026,
        sourceUrl: "https://evil.test",
        key: "private",
      } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(m.published).not.toHaveBeenCalled();
  });
});
