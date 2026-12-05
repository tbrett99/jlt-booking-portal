import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { drizzle } from "drizzle-orm/mysql2";
import { protectedProcedure, router } from "./_core/trpc";
import { getDb, getRawDbPool } from "./db";
import { getHqReport, exportHqReportCsv } from "./management-hq-engine";
import {
  hqReadRequestActor,
  requireFreshHqReadActor,
  requireHqReadBackgroundActor,
} from "./management-hq-read-actor";
import type { HqReportOptions } from "../shared/management-hq-report";
import {
  createHqImplementedSampleDirectory,
  runHqImplementedSampleScenario,
} from "./management-hq-implemented-fixtures";
import type { HqImplementedState } from "./management-hq-ingestion";
import {
  createHqSampleStore,
  hqSampleEnabled,
  requireFreshHqSuperAdmin,
  requireHqSampleEnabled,
} from "./management-hq-store";
import {
  createHqLiveConfig,
  type HqLiveConfigurationStatus,
} from "./management-hq-live-config";
import { createHqLiveService } from "./management-hq-live-service";
import {
  captureHqConnectionBinding,
  checkHqConnection,
} from "./management-hq-connection-check";
import {
  captureHqInitialImportBinding,
  importHqInitialBatch,
  finishHqInitialBatch,
} from "./management-hq-initial-import";
import { validateHqInitialPublication } from "./management-hq-initial-validation";
import type { HqInitialValidationResult } from "../shared/management-hq-initial-validation";
import { checkHqFirstPage } from "./management-hq-first-page-check";
import { recoverHqEmptyInitialImport } from "./management-hq-initial-recovery";
import { resumeHqStagedInitialImport } from "./management-hq-staged-resume";
import { repairHqInitialCapacity } from "./management-hq-capacity-repair";
import { hqReadDeadline } from "./management-hq-read-deadline";
import type { createHqBackgroundCoordinator } from "./management-hq-background";
import {
  rawHqBackgroundEnabled as hqBackgroundEnabled,
  hqBackgroundBinding,
} from "./management-hq-background-config";
import {
  getHqLiveReport,
  memoizeHqReportDirectory,
  withHqLiveReportMetadata,
} from "./management-hq-live-report";
import { createPortalHqImplementedDirectory } from "./management-hq-identity";
import { hqAgentGrowthInput } from "../shared/management-hq-agent-growth";
import { readHqAgentGrowth } from "./management-hq-agent-growth";
import { createHqGrowthMergeResolver } from "./management-hq-agent-growth-identity";
import { withHqGrowthPublication } from "./management-hq-agent-growth-publication";
import { hqComparisonsInput } from "../shared/management-hq-comparisons";
import { readHqComparisons } from "./management-hq-comparisons";
import { readHqCommercialBreakdown } from "./management-hq-commercial-breakdown";
import { createHqHistoryStore } from "./management-hq-history-store";
import {
  hqHistoryYearSchema,
  hqHistoryClientSaveSchema,
  HqHistoryError,
} from "../shared/management-hq-history";
import {
  createHqBusinessOverviewService,
  hqOverviewPrivateBindingHash,
} from "./management-hq-business-overview-service";
import {
  createHqBusinessOverviewStore,
  readHqOverviewPublicationAnchor,
} from "./management-hq-business-overview-store";
import { createHqTargetsStore } from "./management-hq-targets-store";
import {
  hqTargetSaveSchema,
  HqTargetsError,
} from "../shared/management-hq-targets";
import {
  hqPortalOverviewInput,
  readHqPortalOverview,
} from "./management-hq-portal-overview";
import { HqLiveError, createHqLiveStore } from "./management-hq-live-store";
import type { createHqRegularUpdatesController } from "./management-hq-regular-updates";
import { managementHqPortalProcedures } from "./management-hq-portal-router";

type ReportMode = "live" | "sample" | "disabled";
function reportMode(configuration: HqLiveConfigurationStatus): ReportMode {
  // Malformed/requested live flags must never silently fall back to synthetic samples.
  if (
    configuration.syncEnabled ||
    configuration.readEnabled ||
    configuration.configurationCode !== "CONFIG_DISABLED"
  )
    return "live";
  return hqSampleEnabled() ? "sample" : "disabled";
}
function boundary() {
  const config = createHqLiveConfig();
  const configuration = config.status();
  return {
    config,
    configuration,
    mode: reportMode(configuration),
    fingerprint: config.sourceFingerprint(),
  };
}
class HqBoundaryError extends TRPCError {}
const freshAuthority = (
  db: unknown,
  user: Parameters<typeof requireFreshHqSuperAdmin>[1]
) => hqReadDeadline(() => requireFreshHqReadActor(db, user));
function deny(message: string): never {
  throw new HqBoundaryError({ code: "PRECONDITION_FAILED", message });
}
function assertBoundary(original: ReturnType<typeof boundary>) {
  const current = boundary();
  if (
    current.mode !== original.mode ||
    current.fingerprint !== original.fingerprint ||
    JSON.stringify(current.configuration) !==
      JSON.stringify(original.configuration)
  )
    deny(
      "Management HQ configuration changed. Refresh to check current access; values are unavailable, not zero."
    );
}
function safeError(error: unknown): never {
  // Only our fixed authorization/configuration messages are safe. Never forward arbitrary SQL/provider TRPCErrors.
  if (
    error instanceof HqBoundaryError ||
    (error instanceof TRPCError &&
      (error.message === "Active Super Admin access required." ||
        error.message === "Management HQ access could not be verified."))
  )
    throw error;
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      "Management HQ data or access could not be verified. Values are unavailable, not zero. No partial totals have been returned.",
  });
}
const procedure = protectedProcedure.use(async ({ ctx, next, type }) => {
  try {
    const user = hqReadRequestActor(ctx.user, type);
    const db = await getDb();
    await freshAuthority(db, user);
    return next({ ctx: { ...ctx, user, hqDb: db! } });
  } catch (error) {
    safeError(error);
  }
});
const range = z
  .object({
    year: z.number().int().min(2000).max(2100),
    month: z.number().int().min(1).max(12).optional(),
  })
  .strict();
const reportRange = range.extend({
  detailPage: z.number().int().min(0).max(799).optional(),
});

function initialImportGuard(
  db: unknown,
  user: Parameters<typeof requireFreshHqSuperAdmin>[1],
  start: ReturnType<typeof boundary>
) {
  const assertBinding = captureHqInitialImportBinding();
  let failure: { error: unknown } | null = null;
  return async () => {
    try {
      assertBinding();
      assertBoundary(start);
    } catch (error) {
      failure ??= { error };
    }
    try {
      await freshAuthority(db, user);
    } catch (error) {
      failure ??= { error };
    }
    try {
      assertBinding();
      assertBoundary(start);
    } catch (error) {
      failure ??= { error };
    }
    // Keep the whole action denied after any failed guard, including when the
    // runner/validator catches it and a later authority read happens to recover.
    if (failure) throw failure.error;
  };
}

async function backgroundAction<T>(
  db: unknown,
  user: Parameters<typeof requireFreshHqSuperAdmin>[1],
  work: (
    coordinator: ReturnType<typeof createHqBackgroundCoordinator>,
    runtime: {
      pool: import("mysql2/promise").Pool;
      config: ReturnType<typeof boundary>["config"];
      guard: () => Promise<void>;
    }
  ) => Promise<T>,
  freshPoolFinal = false
): Promise<T> {
  const start = boundary();
  const binding = hqBackgroundBinding();
  const initialGuard = initialImportGuard(db, user, start);
  let failure: unknown = null;
  const guard = async () => {
    try {
      if (hqBackgroundBinding() !== binding)
        deny(
          "Management HQ configuration changed. Refresh to check current access."
        );
    } catch (error) {
      failure ??= error;
    }
    try {
      await initialGuard();
    } catch (error) {
      failure ??= error;
    }
    try {
      if (hqBackgroundBinding() !== binding)
        deny(
          "Management HQ configuration changed. Refresh to check current access."
        );
    } catch (error) {
      failure ??= error;
    }
    if (failure) throw failure;
  };
  await guard();
  let poolRuntime: typeof import("./management-hq-background-pool");
  let runtime: typeof import("./management-hq-background");
  try {
    poolRuntime = await import("./management-hq-background-pool");
    await guard();
    runtime = await import("./management-hq-background");
  } finally {
    await guard();
  }
  let pool: ReturnType<typeof poolRuntime.getHqBackgroundPool>;
  try {
    pool = poolRuntime.getHqBackgroundPool();
  } finally {
    await guard();
  }
  const authorize = async (actorId: number) => {
    await guard();
    try {
      await requireHqReadBackgroundActor(pool, actorId, user);
    } catch (error) {
      failure ??= error;
    } finally {
      await guard();
    }
  };
  const coordinator = runtime.createHqBackgroundCoordinator({
    pool,
    authorize,
  });
  try {
    return await work(coordinator, {
      pool,
      config: start.config,
      guard: () => authorize(user.id),
    });
  } finally {
    if (freshPoolFinal) await authorize(user.id);
    else await guard();
  }
}

/** Request-owned guard and isolated reporting pool. Targets and Portal summaries
 * do not depend on Orbit being up, but never switch database/config/actor mid-read.
 * No pool is created until fresh protected authority has been checked.
 */
async function overviewDataAction<T>(
  db: unknown,
  user: Parameters<typeof requireFreshHqSuperAdmin>[1],
  work: (runtime: {
    pool: import("mysql2/promise").Pool;
    guard: () => Promise<void>;
    start: ReturnType<typeof boundary>;
  }) => Promise<T>
): Promise<T> {
  const start = boundary();
  const binding = hqBackgroundBinding();
  const regularFlag = process.env.HQ_REGULAR_BACKGROUND_SYNC_ENABLED;
  const database = process.env.DATABASE_URL;
  const initialGuard = initialImportGuard(db, user, start);
  let denied: { error: unknown } | null = null;
  const guard = async () => {
    try {
      if (
        !database ||
        process.env.DATABASE_URL !== database ||
        hqBackgroundBinding() !== binding ||
        process.env.HQ_REGULAR_BACKGROUND_SYNC_ENABLED !== regularFlag
      )
        deny(
          "Management HQ configuration changed. Refresh to check current access."
        );
    } catch (error) {
      denied ??= { error };
    }
    try {
      await initialGuard();
    } catch (error) {
      denied ??= { error };
    }
    if (denied) throw denied.error;
  };
  await guard();
  const runtime = await import("./management-hq-background-pool");
  await guard();
  runtime.assertHqBackgroundDatabaseBinding();
  const pool = runtime.getHqBackgroundPool();
  await guard();
  await requireHqReadBackgroundActor(pool, user.id, user);
  await guard();
  try {
    return await work({ pool, guard, start });
  } finally {
    await guard();
    await requireHqReadBackgroundActor(pool, user.id, user);
    await guard();
  }
}

async function readReport(
  db: unknown,
  user: Parameters<typeof requireFreshHqSuperAdmin>[1],
  input: z.infer<typeof range>,
  options?: HqReportOptions,
  serializeCsv = false
) {
  const start = boundary();
  if (start.mode === "disabled")
    deny(
      "Management HQ reports are disabled. Values are unavailable, not zero."
    );
  if (start.mode === "live") {
    if (!start.configuration.configured || !start.configuration.readEnabled)
      deny(
        "Management HQ live reporting is awaiting connection or read approval. Values are unavailable, not zero."
      );
    return overviewDataAction(
      db,
      user,
      async ({ pool, guard, start: bound }) => {
        // The reporting action rechecks the boundary before opening its isolated
        // pool. Never switch modes/bindings between admission and this strong read.
        assertBoundary(start);
        if (!bound.fingerprint) throw new Error("HQ_REPORT_UNAVAILABLE");
        let settled = false;
        const activeGuard = async () => {
          if (settled) throw new Error("HQ_REPORT_REQUEST_SETTLED");
          await guard();
          if (settled) throw new Error("HQ_REPORT_REQUEST_SETTLED");
        };
        try {
          const service = createHqLiveService({
            config: bound.config,
            controlledCatchupGuard: activeGuard,
            createStore: config =>
              createHqLiveStore(pool, config, {
                cooperativeGuard: activeGuard,
              }),
          });
          const reportingDb = drizzle(pool);
          const result = await withHqGrowthPublication(
            {
              live: service,
              sourceFingerprint: bound.fingerprint,
              guard: activeGuard,
              readAnchor: () =>
                readHqOverviewPublicationAnchor(pool, bound.fingerprint!),
            },
            async (state, readGuard) => {
              const report = await getHqLiveReport(
                state,
                reportingDb,
                input,
                readGuard,
                options,
                createPortalHqImplementedDirectory(
                  reportingDb,
                  createHqGrowthMergeResolver(pool, readGuard),
                  readGuard
                )
              );
              // CSV also settles inside the exact final publication fence; do not
              // certify an old export if publication replacement occurs while serializing.
              const csv = serializeCsv ? exportHqReportCsv(report) : undefined;
              return { report, state, csv };
            }
          );
          await activeGuard();
          return {
            report: {
              ...withHqLiveReportMetadata(
                result.report,
                result.state,
                bound.configuration
              ),
              publicationConsistency:
                "validated_publication_anchor_v1" as const,
            },
            csv: result.csv,
            boundary: bound,
          };
        } finally {
          settled = true;
        }
      }
    );
  }
  requireHqSampleEnabled();
  const stored = await createHqSampleStore<HqImplementedState>(
    await getRawDbPool(),
    user
  ).read();
  if (!stored)
    deny("Load the synthetic sample to begin. No live values are available.");
  if (stored.state.wireVersion !== "1.0.0")
    deny(
      "Reload the implemented-contract synthetic sample. The previous draft sample is not a live checkpoint."
    );
  const report = await getHqReport(
    stored.state,
    createHqImplementedSampleDirectory(),
    input,
    options
  );
  await freshAuthority(db, user);
  assertBoundary(start);
  requireHqSampleEnabled();
  return {
    report: { ...report, sourceMode: "sample" as const },
    boundary: start,
  };
}

async function regularUpdatesAction<T>(
  db: unknown,
  user: Parameters<typeof requireFreshHqSuperAdmin>[1],
  work: (
    controller: ReturnType<typeof createHqRegularUpdatesController>
  ) => Promise<T>
): Promise<T> {
  return overviewDataAction(db, user, async ({ pool, guard, start }) => {
    const runtime = await import("./management-hq-regular-updates");
    await guard();
    const actors = await import("./management-hq-background-pool");
    await guard();
    let denied: { error: unknown } | null = null;
    const authorize = async (actorId: number) => {
      try {
        if (actorId !== user.id) deny("Active Super Admin access required.");
        await guard();
        await requireHqReadBackgroundActor(pool, actorId, user);
        await guard();
      } catch (error) {
        denied ??= { error };
      }
      if (denied) throw denied.error;
    };
    const controller = runtime.createHqRegularUpdatesController({
      pool,
      config: start.config,
      authorize,
    });
    try {
      await authorize(user.id);
      const result = await work(controller);
      await authorize(user.id);
      return result;
    } finally {
      controller.stop();
    }
  });
}
function regularUpdatesError(error: unknown): never {
  if (error instanceof HqLiveError && error.code === "REVISION_CONFLICT")
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "Regular-update settings changed. Refresh their status before trying again.",
    });
  if (
    error instanceof HqLiveError &&
    (error.code === "CONFIG_INVALID" || error.code === "CONFIG_INCOMPLETE")
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Regular updates are not configured. Check the reporting worker settings before starting them.",
    });
  if (error instanceof HqLiveError && error.code === "STAGED_MODE_MISMATCH")
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "The first import is still active. Finish or pause it before starting regular updates.",
    });
  safeError(error);
}
const regularRevision = z
  .object({
    expectedRevision: z.number().int().min(1).max(2_147_483_646).optional(),
  })
  .strict();

export const managementHqRouter = router({
  ...managementHqPortalProcedures,
  commercialBreakdown: procedure
    .input(
      z
        .object({
          year: z.number().int().min(2000).max(2100),
          month: z.number().int().min(1).max(12),
        })
        .strict()
    )
    .query(async ({ ctx, input }) => {
      try {
        return await overviewDataAction(
          ctx.hqDb,
          ctx.user,
          async ({ pool, guard, start }) => {
            if (
              start.mode !== "live" ||
              !start.configuration.configured ||
              !start.configuration.readEnabled ||
              !start.fingerprint
            )
              deny(
                "Management HQ commercial reporting is awaiting connection or read approval. Values are unavailable, not zero."
              );
            let settled = false;
            const activeGuard = async () => {
              if (settled) throw new Error("HQ_COMMERCIAL_REQUEST_SETTLED");
              await guard();
              if (settled) throw new Error("HQ_COMMERCIAL_REQUEST_SETTLED");
            };
            try {
              const live = createHqLiveService({
                config: start.config,
                controlledCatchupGuard: activeGuard,
                createStore: config =>
                  createHqLiveStore(pool, config, {
                    cooperativeGuard: activeGuard,
                  }),
              });
              const reportingDb = drizzle(pool);
              return await withHqGrowthPublication(
                {
                  live,
                  sourceFingerprint: start.fingerprint,
                  guard: activeGuard,
                  readAnchor: () =>
                    readHqOverviewPublicationAnchor(pool, start.fingerprint!),
                },
                async (state, readGuard) => {
                  if (!live.getDashboardStatus)
                    throw new Error("HQ_COMMERCIAL_STATUS_UNAVAILABLE");
                  await readGuard();
                  const operational = await hqReadDeadline(() =>
                    live.getDashboardStatus!()
                  );
                  await readGuard();
                  if (!operational.hasPublished)
                    throw new Error("HQ_COMMERCIAL_STATUS_UNAVAILABLE");
                  const attention =
                    operational.health === "needs_attention" ||
                    operational.health === "backoff" ||
                    operational.stageStatus === "needs_attention" ||
                    operational.stageStatus === "backoff";
                  const updating =
                    operational.stageStatus === "running" ||
                    operational.stageStatus === "progress" ||
                    operational.progress !== null;
                  // All financial/source facts belong to this one strongly verified
                  // publication. The status read provides an operational warning only.
                  const now = new Date();
                  const age = Math.min(
                    Number.MAX_SAFE_INTEGER,
                    Math.max(
                      state.metadata.sourceAgeSeconds +
                        Math.floor(
                          (now.getTime() -
                            Date.parse(state.metadata.publishedAt)) /
                            1000
                        ),
                      Math.floor(
                        (now.getTime() -
                          Date.parse(
                            state.metadata.sourceObservationWindow.to
                          )) /
                          1000
                      )
                    )
                  );
                  if (!Number.isFinite(age) || age < 0)
                    throw new Error("HQ_COMMERCIAL_SOURCE_UNAVAILABLE");
                  return readHqCommercialBreakdown(input, {
                    state,
                    guard: readGuard,
                    directory: memoizeHqReportDirectory(
                      createPortalHqImplementedDirectory(
                        reportingDb,
                        createHqGrowthMergeResolver(pool, readGuard),
                        readGuard
                      ),
                      readGuard
                    ),
                    now: () => now,
                    source: {
                      publishedVersion: state.version,
                      generationId: state.metadata.generationId,
                      observedFrom: state.metadata.sourceObservationWindow.from,
                      observedTo: state.metadata.sourceObservationWindow.to,
                      publishedAt: state.metadata.publishedAt,
                      sourceAgeSeconds: age,
                      stale:
                        state.metadata.stale ||
                        age >
                          Math.min(
                            state.metadata.freshnessTargetSeconds,
                            start.configuration.freshnessSeconds
                          ),
                      updateState: attention
                        ? "attention"
                        : updating
                          ? "updating"
                          : "idle",
                      historyCoverage: "unknown",
                    },
                  });
                }
              );
            } finally {
              settled = true;
            }
          }
        );
      } catch (error) {
        safeError(error);
      }
    }),
  comparisons: procedure
    .input(hqComparisonsInput)
    .query(async ({ ctx, input }) => {
      try {
        return await overviewDataAction(
          ctx.hqDb,
          ctx.user,
          async ({ pool, guard, start }) => {
            if (
              start.mode !== "live" ||
              !start.configuration.configured ||
              !start.configuration.readEnabled ||
              !start.fingerprint
            )
              deny(
                "Management HQ live reporting is awaiting connection or read approval. Values are unavailable, not zero."
              );
            let settled = false;
            const activeGuard = async () => {
              if (settled) throw new Error("HQ_COMPARISONS_REQUEST_SETTLED");
              await guard();
              if (settled) throw new Error("HQ_COMPARISONS_REQUEST_SETTLED");
            };
            try {
              const live = createHqLiveService({
                config: start.config,
                controlledCatchupGuard: activeGuard,
                createStore: config =>
                  createHqLiveStore(pool, config, {
                    cooperativeGuard: activeGuard,
                  }),
              });
              const db = drizzle(pool);
              // Strong publication verification/build has no whole-read race.
              // Individual unlocked reads retain their own bounded deadlines.
              return await withHqGrowthPublication(
                {
                  live,
                  sourceFingerprint: start.fingerprint,
                  guard: activeGuard,
                  readAnchor: () =>
                    readHqOverviewPublicationAnchor(pool, start.fingerprint!),
                },
                async (state, readGuard) => {
                  // Operational warning only: financial figures AND freshness
                  // come exclusively from the one strongly validated publication.
                  if (!live.getDashboardStatus)
                    throw new Error("HQ_COMPARISONS_SOURCE_STATUS_UNAVAILABLE");
                  await readGuard();
                  const operational = await hqReadDeadline(() =>
                    live.getDashboardStatus!()
                  );
                  await readGuard();
                  if (!operational.hasPublished)
                    throw new Error("HQ_COMPARISONS_SOURCE_STATUS_UNAVAILABLE");
                  const attention =
                    operational.health === "needs_attention" ||
                    operational.health === "backoff" ||
                    operational.stageStatus === "needs_attention" ||
                    operational.stageStatus === "backoff";
                  const updating =
                    operational.stageStatus === "running" ||
                    operational.stageStatus === "progress" ||
                    operational.progress !== null;
                  return readHqComparisons(input, {
                    state,
                    guard: readGuard,
                    directory: memoizeHqReportDirectory(
                      createPortalHqImplementedDirectory(
                        db,
                        createHqGrowthMergeResolver(pool, readGuard),
                        readGuard
                      ),
                      readGuard
                    ),
                    source: {
                      updateState: attention
                        ? "attention"
                        : updating
                          ? "updating"
                          : "idle",
                      freshnessTargetSeconds:
                        start.configuration.freshnessSeconds,
                    },
                  });
                }
              );
            } finally {
              settled = true;
            }
          }
        );
      } catch (error) {
        safeError(error);
      }
    }),
  historicalBaseline: procedure
    .input(z.object({ year: hqHistoryYearSchema }).strict())
    .query(async ({ ctx, input }) => {
      try {
        return await overviewDataAction(ctx.hqDb, ctx.user, ({ pool, guard }) =>
          createHqHistoryStore(pool, { guard }).read(input.year)
        );
      } catch (error) {
        safeError(error);
      }
    }),
  saveHistoricalBaseline: procedure
    .input(hqHistoryClientSaveSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await overviewDataAction(ctx.hqDb, ctx.user, ({ pool, guard }) =>
          createHqHistoryStore(pool, { guard }).save({
            ...input,
            actorId: ctx.user.id,
          })
        );
      } catch (error) {
        // overviewDataAction's final guard settles first, so active authority /
        // configuration denial takes precedence over apparent store conflicts.
        if (
          error instanceof HqHistoryError &&
          error.code === "REVISION_CONFLICT"
        )
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "The saved historical baseline changed. Reload before saving again; your draft has not overwritten it.",
          });
        if (error instanceof HqHistoryError && error.code === "INPUT_INVALID")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Check monthly values, source references, coverage, definitions and save reason.",
          });
        safeError(error);
      }
    }),
  historicalBaselineHistory: procedure
    .input(
      z
        .object({
          year: hqHistoryYearSchema,
          page: z.number().int().min(1).max(100000).optional(),
        })
        .strict()
    )
    .query(async ({ ctx, input }) => {
      try {
        return await overviewDataAction(ctx.hqDb, ctx.user, ({ pool, guard }) =>
          createHqHistoryStore(pool, { guard }).history(input.year, input.page)
        );
      } catch (error) {
        safeError(error);
      }
    }),
  regularUpdatesStatus: procedure.input(z.void()).query(async ({ ctx }) => {
    try {
      return await regularUpdatesAction(ctx.hqDb, ctx.user, c => c.status());
    } catch (error) {
      regularUpdatesError(error);
    }
  }),
  startRegularUpdates: procedure
    .input(regularRevision)
    .mutation(async ({ ctx, input }) => {
      try {
        return await regularUpdatesAction(ctx.hqDb, ctx.user, c =>
          c.start(ctx.user.id, input.expectedRevision)
        );
      } catch (error) {
        regularUpdatesError(error);
      }
    }),
  pauseRegularUpdates: procedure
    .input(regularRevision)
    .mutation(async ({ ctx, input }) => {
      try {
        return await regularUpdatesAction(ctx.hqDb, ctx.user, c =>
          c.pause(ctx.user.id, input.expectedRevision)
        );
      } catch (error) {
        regularUpdatesError(error);
      }
    }),
  agentGrowth: procedure
    .input(hqAgentGrowthInput)
    .query(async ({ ctx, input }) => {
      try {
        return await overviewDataAction(
          ctx.hqDb,
          ctx.user,
          async ({ pool, guard, start }) => {
            if (
              start.mode !== "live" ||
              !start.configuration.configured ||
              !start.configuration.readEnabled ||
              !start.fingerprint
            )
              deny(
                "Management HQ live reporting is awaiting connection or read approval. Values are unavailable, not zero."
              );
            let settled = false;
            const activeGuard = async () => {
              if (settled) throw new Error("HQ_GROWTH_REQUEST_SETTLED");
              await guard();
              if (settled) throw new Error("HQ_GROWTH_REQUEST_SETTLED");
            };
            try {
              const live = createHqLiveService({
                config: start.config,
                controlledCatchupGuard: activeGuard,
                createStore: config =>
                  createHqLiveStore(pool, config, {
                    cooperativeGuard: activeGuard,
                  }),
              });
              // This handle shares the already bound reporting pool. The optional
              // directory guard also blocks follow-on reads after a timed-out await.
              const db = drizzle(pool);
              return await withHqGrowthPublication(
                {
                  live,
                  sourceFingerprint: start.fingerprint,
                  guard: activeGuard,
                  readAnchor: () =>
                    readHqOverviewPublicationAnchor(pool, start.fingerprint!),
                },
                (state, readGuard) =>
                  readHqAgentGrowth(input, {
                    state,
                    db,
                    guard: readGuard,
                    freshnessTargetSeconds:
                      start.configuration.freshnessSeconds,
                    directory: memoizeHqReportDirectory(
                      createPortalHqImplementedDirectory(
                        db,
                        createHqGrowthMergeResolver(pool, readGuard),
                        readGuard
                      ),
                      readGuard
                    ),
                  })
              );
            } finally {
              settled = true;
            }
          }
        );
      } catch (error) {
        safeError(error);
      }
    }),
  businessOverview: procedure.input(range).query(async ({ ctx, input }) => {
    try {
      return await overviewDataAction(
        ctx.hqDb,
        ctx.user,
        async ({ pool, guard, start }) => {
          if (
            start.mode !== "live" ||
            !start.configuration.configured ||
            !start.configuration.readEnabled
          )
            deny(
              "Management HQ live reporting is awaiting connection or read approval. Values are unavailable, not zero."
            );
          const live = createHqLiveService({
            config: start.config,
            controlledCatchupGuard: guard,
            createStore: config =>
              createHqLiveStore(pool, config, { cooperativeGuard: guard }),
          });
          if (!live.getDashboardStatus)
            throw new Error("HQ_OVERVIEW_UNAVAILABLE");
          return createHqBusinessOverviewService({
            live: {
              readPublished: () => live.readPublished(),
              getDashboardStatus: () => live.getDashboardStatus!(),
              ...(live.readOverviewPublication
                ? {
                    readOverviewPublication: () =>
                      live.readOverviewPublication!(),
                  }
                : {}),
            },
            store: createHqBusinessOverviewStore(pool),
            db: ctx.hqDb,
            guard,
            binding: () => ({
              sourceFingerprint: boundary().fingerprint ?? "",
              privateBindingHash: hqOverviewPrivateBindingHash(
                process.env,
                "startup-bound-reporting-pool-v1"
              ),
            }),
          }).read(input);
        }
      );
    } catch (error) {
      safeError(error);
    }
  }),
  portalOverview: procedure
    .input(hqPortalOverviewInput)
    .query(async ({ ctx, input }) => {
      try {
        return await overviewDataAction(ctx.hqDb, ctx.user, ({ guard }) =>
          readHqPortalOverview(input, {
            db: ctx.hqDb,
            actorId: ctx.user.id,
            guard,
            academyInsights: async () => {
              await guard();
              const { academyRouter } = await import("./academy-router");
              await guard();
              return academyRouter
                .createCaller(ctx)
                .admin.insights({ dueSoonDays: 7 });
            },
          })
        );
      } catch (error) {
        safeError(error);
      }
    }),
  targets: procedure
    .input(z.object({ year: range.shape.year }).strict())
    .query(async ({ ctx, input }) => {
      try {
        return await overviewDataAction(ctx.hqDb, ctx.user, ({ pool, guard }) =>
          createHqTargetsStore(pool, { guard }).read(input.year)
        );
      } catch (error) {
        safeError(error);
      }
    }),
  saveTargets: procedure
    .input(hqTargetSaveSchema.omit({ actorId: true }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await overviewDataAction(ctx.hqDb, ctx.user, ({ pool, guard }) =>
          createHqTargetsStore(pool, { guard }).save({
            ...input,
            actorId: ctx.user.id,
          })
        );
      } catch (error) {
        if (
          error instanceof HqTargetsError &&
          error.code === "REVISION_CONFLICT"
        )
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "Targets were changed by another user. Reload the saved targets before saving again; your draft has not overwritten them.",
          });
        if (error instanceof HqTargetsError && error.code === "INPUT_INVALID")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Check the target values and monthly plan. Fully entered monthly sales, booking and profit plans must match their annual targets.",
          });
        safeError(error);
      }
    }),
  targetHistory: procedure
    .input(
      z
        .object({
          year: range.shape.year,
          page: z.number().int().min(1).max(100000).optional(),
        })
        .strict()
    )
    .query(async ({ ctx, input }) => {
      try {
        return await overviewDataAction(ctx.hqDb, ctx.user, ({ pool, guard }) =>
          createHqTargetsStore(pool, { guard }).history(input.year, input.page)
        );
      } catch (error) {
        safeError(error);
      }
    }),
  backgroundInitialImportStatus: procedure
    .input(z.void())
    .query(async ({ ctx }) => {
      try {
        if (!hqBackgroundEnabled()) {
          await freshAuthority(ctx.hqDb, ctx.user);
          if (hqBackgroundEnabled())
            deny(
              "Management HQ configuration changed. Refresh to check current access."
            );
          return { enabled: false, job: null };
        }
        return await backgroundAction(ctx.hqDb, ctx.user, c =>
          c.status(ctx.user.id)
        );
      } catch (error) {
        safeError(error);
      }
    }),
  startBackgroundInitialImport: procedure
    .input(z.void())
    .mutation(async ({ ctx }) => {
      try {
        return await backgroundAction(ctx.hqDb, ctx.user, c =>
          c.start(ctx.user.id)
        );
      } catch (error) {
        safeError(error);
      }
    }),
  pauseBackgroundInitialImport: procedure
    .input(z.void())
    .mutation(async ({ ctx }) => {
      try {
        return await backgroundAction(ctx.hqDb, ctx.user, c =>
          c.pause(ctx.user.id)
        );
      } catch (error) {
        safeError(error);
      }
    }),
  catchUpAndCheckInitialPublication: procedure
    .input(z.void())
    .mutation(async ({ ctx }) => {
      try {
        return await backgroundAction(
          ctx.hqDb,
          ctx.user,
          async (c, runtime) => {
            await runtime.guard();
            await c.assertManualAllowed(ctx.user.id);
            await runtime.guard();
            let helper: typeof import("./management-hq-controlled-catchup");
            try {
              helper = await import("./management-hq-controlled-catchup");
            } finally {
              await runtime.guard();
            }
            return helper.runHqControlledCatchup({
              config: runtime.config,
              db: ctx.hqDb,
              pool: runtime.pool,
              guard: runtime.guard,
            });
          },
          true
        );
      } catch (error) {
        safeError(error);
      }
    }),
  repairInitialImportCapacity: procedure
    .input(z.void())
    .mutation(async ({ ctx }) => {
      try {
        const start = boundary();
        const guard = initialImportGuard(ctx.hqDb, ctx.user, start);
        const result = await repairHqInitialCapacity({
          config: start.config,
          guard,
        });
        await guard();
        return result;
      } catch (error) {
        safeError(error);
      }
    }),
  finishInitialImportBatch: procedure
    .input(z.void())
    .mutation(async ({ ctx }) => {
      try {
        const start = boundary();
        const guard = initialImportGuard(ctx.hqDb, ctx.user, start);
        if (hqBackgroundEnabled())
          await backgroundAction(ctx.hqDb, ctx.user, c =>
            c.assertManualAllowed(ctx.user.id)
          );
        const result = await finishHqInitialBatch({
          config: start.config,
          guard,
        });
        await guard();
        return result;
      } catch (error) {
        safeError(error);
      }
    }),
  resumeInitialImport: procedure.input(z.void()).mutation(async ({ ctx }) => {
    try {
      const start = boundary();
      const guard = initialImportGuard(ctx.hqDb, ctx.user, start);
      const result = await resumeHqStagedInitialImport({
        config: start.config,
        guard,
      });
      await guard();
      return result;
    } catch (error) {
      safeError(error);
    }
  }),
  recoverInitialImport: procedure.input(z.void()).mutation(async ({ ctx }) => {
    try {
      const start = boundary();
      const guard = initialImportGuard(ctx.hqDb, ctx.user, start);
      const result = await recoverHqEmptyInitialImport({
        config: start.config,
        guard,
      });
      await guard();
      return result;
    } catch (error) {
      safeError(error);
    }
  }),
  importInitialBatch: procedure.input(z.void()).mutation(async ({ ctx }) => {
    try {
      const start = boundary();
      const guard = initialImportGuard(ctx.hqDb, ctx.user, start);
      if (hqBackgroundEnabled())
        await backgroundAction(ctx.hqDb, ctx.user, c =>
          c.assertManualAllowed(ctx.user.id)
        );
      const result = await importHqInitialBatch({
        config: start.config,
        guard,
      });
      await guard();
      return result;
    } catch (error) {
      safeError(error);
    }
  }),
  validateInitialImport: procedure.input(z.void()).mutation(async ({ ctx }) => {
    try {
      const start = boundary();
      const guard = initialImportGuard(ctx.hqDb, ctx.user, start);
      await guard();
      if (
        !start.configuration.configured ||
        !start.configuration.syncEnabled ||
        start.configuration.readEnabled
      )
        deny(
          "Initial publication checks require valid sync-on/read-off settings. Dashboards and automatic updates remain off."
        );
      const service = createHqLiveService({
        config: start.config,
        onlyInitialPublication: true,
        initialImportGuard: guard,
      });
      // Guard rejected awaits as well: provider/SQL failure is not permission to
      // release a stale result to a revoked actor or changed source binding.
      const read = async <T>(work: () => Promise<T>): Promise<T> => {
        await guard();
        let outcome: { ok: true; value: T } | { ok: false; error: unknown };
        try {
          outcome = { ok: true, value: await work() };
        } catch (error) {
          outcome = { ok: false, error };
        }
        await guard();
        if (!outcome.ok) throw outcome.error;
        return outcome.value;
      };
      const validationStatus = () =>
        service.getValidationStatus?.() ?? service.getStatus();
      const before = await read(validationStatus);
      let result: HqInitialValidationResult;
      if (!before.hasPublished) {
        result = {
          status:
            before.health === "needs_attention"
              ? "needs_attention"
              : "awaiting_import",
          message:
            "A complete initial reporting publication is required. Partial staging is unavailable; manual checks remain pending.",
          generationId: null,
          checkedAt: new Date().toISOString(),
          sourcePublishedAt: null,
          isStale: null,
          years: [],
          manualChecksPending: true,
          limitations: [
            "Normal reports, read access and recurring updates are not enabled or accepted by these checks.",
          ],
        };
      } else {
        const state = await read(() => service.readValidationSnapshot());
        if (!state)
          deny(
            "A complete initial reporting publication could not be verified. No partial checks have been returned."
          );
        result = await read(() =>
          validateHqInitialPublication(state!, ctx.hqDb, before, guard)
        );
      }
      const after = await read(validationStatus);
      if (
        after.stateVersion !== before.stateVersion ||
        after.generationId !== before.generationId ||
        after.hasPublished !== before.hasPublished ||
        (result.status === "checks_ready" &&
          (after.health !== "ready" ||
            after.isStale !== false ||
            after.stageStatus !== before.stageStatus ||
            after.progress !== null ||
            after.lastErrorCode !== null ||
            after.recoveryGuidance !== null))
      )
        deny(
          "The reporting publication changed or could not be verified during initial checks. No partial checks have been returned."
        );
      await guard();
      return result;
    } catch (error) {
      safeError(error);
    }
  }),
  checkFirstBookingPage: procedure.input(z.void()).mutation(async ({ ctx }) => {
    try {
      const start = boundary();
      const guard = initialImportGuard(ctx.hqDb, ctx.user, start);
      const result = await checkHqFirstPage({ guard });
      await guard();
      return result;
    } catch (error) {
      safeError(error);
    }
  }),
  checkConnection: procedure.input(z.void()).mutation(async ({ ctx }) => {
    try {
      const start = boundary();
      const assertSourceBinding = captureHqConnectionBinding();
      const result = await checkHqConnection({
        beforeRequest: async () => {
          await freshAuthority(ctx.hqDb, ctx.user);
          assertBoundary(start);
        },
      });
      assertSourceBinding();
      await freshAuthority(ctx.hqDb, ctx.user);
      assertSourceBinding();
      assertBoundary(start);
      return result;
    } catch (error) {
      safeError(error);
    }
  }),
  status: procedure.query(async ({ ctx }) => {
    try {
      const start = boundary();
      const service = createHqLiveService({
        config: start.config,
      });
      // Observation admits a separately protected report request, never totals
      // or acceptance. Report before/after checks still use strong getStatus.
      const live = await (service.getDashboardStatus?.() ??
        service.getStatus());
      const stored =
        start.mode === "sample"
          ? await createHqSampleStore(await getRawDbPool(), ctx.user).read()
          : null;
      await freshAuthority(ctx.hqDb, ctx.user);
      assertBoundary(start);
      return {
        sampleEnabled: start.mode === "sample",
        liveConfigured: start.configuration.configured,
        hasSample: !!stored,
        stateVersion:
          start.mode === "live"
            ? live.stateVersion
            : (stored?.stateVersion ?? null),
        updatedAt:
          start.mode === "live"
            ? live.lastPublishedAt
            : (stored?.updatedAt ?? null),
        reportMode: start.mode,
        live,
      };
    } catch (error) {
      safeError(error);
    }
  }),
  sample: procedure
    .input(
      z
        .object({
          scenario: z.enum(["initial", "amended", "cancelled", "registered"]),
          expectedVersion: z.number().int().positive().nullable(),
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const start = boundary();
        if (start.mode !== "sample")
          deny(
            "Sample scenarios are unavailable while live reporting is selected or reporting is disabled."
          );
        requireHqSampleEnabled();
        const state = await runHqImplementedSampleScenario(input.scenario);
        assertBoundary(start);
        const store = createHqSampleStore<HqImplementedState>(
          await getRawDbPool(),
          ctx.user
        );
        if (!(await store.publish(input.expectedVersion, state)))
          throw new HqBoundaryError({
            code: "CONFLICT",
            message:
              "The sample changed in another request. Refresh before trying again.",
          });
        await freshAuthority(ctx.hqDb, ctx.user);
        assertBoundary(start);
        return { stateVersion: (input.expectedVersion ?? 0) + 1 };
      } catch (error) {
        safeError(error);
      }
    }),
  report: procedure.input(reportRange).query(async ({ ctx, input }) => {
    try {
      const { detailPage, ...filters } = input;
      return (
        await readReport(ctx.hqDb, ctx.user, filters, {
          details: { kind: "page", page: detailPage ?? 0 },
        })
      ).report;
    } catch (error) {
      safeError(error);
    }
  }),
  exportCsv: procedure.input(range).query(async ({ ctx, input }) => {
    try {
      const result = await readReport(
        ctx.hqDb,
        ctx.user,
        input,
        undefined,
        true
      );
      const csv =
        "csv" in result ? result.csv! : exportHqReportCsv(result.report);
      // CSV generation is bounded but still sits inside the final authority/configuration gate.
      await freshAuthority(ctx.hqDb, ctx.user);
      assertBoundary(result.boundary);
      return {
        csv,
        filename: `management-hq-${result.boundary.mode === "live" ? "LIVE" : "SAMPLE"}-${input.year}${input.month ? `-${String(input.month).padStart(2, "0")}` : ""}.csv`,
      };
    } catch (error) {
      safeError(error);
    }
  }),
});
