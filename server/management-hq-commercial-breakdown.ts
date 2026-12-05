import type {
  HqCommercialBreakdown,
  HqCommercialOwnerRow,
  HqCommercialSource,
  HqCommercialSupplierRow,
} from "../shared/management-hq-commercial";
import {
  hqCommercialAverage,
  validateHqCommercialBreakdown,
} from "../shared/management-hq-commercial";
import type { HqMoneyCoverage, HqReport } from "../shared/management-hq-report";
import type { HqWireBookingPayload } from "../shared/management-hq-wire";
import {
  getHqReport,
  hqActiveSalesBooking,
  type HqIdentityDirectory,
} from "./management-hq-engine";
import type { HqImplementedState } from "./management-hq-ingestion";
import { projectHqWireBooking } from "./management-hq-projection";
import { createHqCpuCheckpoint } from "./management-hq-cooperative";

/** Presentation cap only. The ordinary engine's 20,000-row / 16-MiB caps
 * remain unchanged and apply before this bounded, whitelisted projection. */
export const HQ_COMMERCIAL_BREAKDOWN_LIMITS = Object.freeze({
  shownLimit: 10 as const,
  outputBytes: 64 * 1024,
  examinedChildren: 100_000,
  supplierGroups: 20_000,
});
export interface HqCommercialBreakdownReadOptions {
  /** One complete, strongly validated publication, owned by the caller. */
  state: HqImplementedState;
  /** Strict existing-person directory supplied by the authorized parent. */
  directory: HqIdentityDirectory;
  guard: () => Promise<void>;
  now?: () => Date;
  /** Bound to that same publication; never read a second status/source here. */
  source: HqCommercialSource;
}
const invalid = (): never => {
  throw new Error("HQ_COMMERCIAL_BREAKDOWN_INVALID_OR_OVER_CAP");
};
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const id = (value: unknown): value is number => count(value) && value > 0;
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length <= max &&
  !/[\u0000-\u001f\u007f]/.test(value);
const day = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
  );
};
function instant(value: unknown): number | null {
  if (
    !text(value, 40) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value
    ) ||
    !day(value.slice(0, 10))
  )
    return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}
function sourceMatches(
  options: HqCommercialBreakdownReadOptions,
  now: Date
): boolean {
  const s = options.state,
    m = s?.metadata,
    source = options.source;
  if (
    !s ||
    s.wireVersion !== "1.0.0" ||
    s.scope !== "company_all_real_and_unattributed" ||
    !id(s.version) ||
    !m ||
    m.scope !== s.scope ||
    m.projectionVersion !== s.wireVersion ||
    !id(m.generationId) ||
    !count(m.sourceAgeSeconds) ||
    typeof m.stale !== "boolean" ||
    !id(m.freshnessTargetSeconds) ||
    !source ||
    source.publishedVersion !== s.version ||
    source.generationId !== m.generationId ||
    source.observedFrom !== m.sourceObservationWindow?.from ||
    source.observedTo !== m.sourceObservationWindow?.to ||
    source.publishedAt !== m.publishedAt ||
    !count(source.sourceAgeSeconds) ||
    typeof source.stale !== "boolean" ||
    !["idle", "updating", "attention"].includes(source.updateState) ||
    source.historyCoverage !== "unknown" ||
    (m.stale && !source.stale)
  )
    return false;
  const from = instant(source.observedFrom),
    to = instant(source.observedTo),
    published = instant(source.publishedAt);
  return (
    from !== null &&
    to !== null &&
    published !== null &&
    from <= to &&
    to <= published &&
    published <= now.getTime() &&
    source.sourceAgeSeconds >=
      Math.max(
        m.sourceAgeSeconds +
          Math.floor(Math.max(0, now.getTime() - published) / 1000),
        Math.max(0, Math.floor((now.getTime() - to) / 1000))
      ) &&
    (source.stale || source.sourceAgeSeconds <= m.freshnessTargetSeconds)
  );
}
/** Never forwards unknown fields from money coverage or identity objects. */
function money(value: HqMoneyCoverage): HqMoneyCoverage {
  if (
    !value ||
    ![
      value.coveredCount,
      value.eligibleCount,
      value.missingCount,
      value.estimatedCount,
      value.actualRecordedCount,
    ].every(count) ||
    value.coveredCount > value.eligibleCount ||
    value.missingCount > value.eligibleCount - value.coveredCount ||
    value.estimatedCount > value.coveredCount ||
    value.actualRecordedCount > value.coveredCount - value.estimatedCount ||
    (value.notApplicableCount !== undefined &&
      (!count(value.notApplicableCount) ||
        value.notApplicableCount > value.eligibleCount)) ||
    (value.knownSum !== null &&
      (!text(value.knownSum, 19) ||
        !/^-?(?:0|[1-9][0-9]{0,14})\.\d{2}$/.test(value.knownSum))) ||
    (value.coveredCount === 0) !== (value.knownSum === null)
  )
    invalid();
  return {
    knownSum: value.knownSum,
    coveredCount: value.coveredCount,
    eligibleCount: value.eligibleCount,
    missingCount: value.missingCount,
    ...(value.notApplicableCount === undefined
      ? {}
      : { notApplicableCount: value.notApplicableCount }),
    estimatedCount: value.estimatedCount,
    actualRecordedCount: value.actualRecordedCount,
  };
}
function reportMatches(
  report: HqReport,
  input: { year: number; month: number },
  options: HqCommercialBreakdownReadOptions
): boolean {
  const s = options.source;
  return (
    report?.status === "available" &&
    report.unavailableReason === null &&
    report.sourceContract === "implemented_1.0.0" &&
    report.currency === "GBP" &&
    report.scopeId === options.state.scope &&
    report.filters?.year === input.year &&
    report.filters.month === input.month &&
    report.generationId === s.generationId &&
    report.publishedAt === s.publishedAt &&
    report.sourceObservationWindow?.from === s.observedFrom &&
    report.sourceObservationWindow.to === s.observedTo &&
    (report.stateVersion === undefined ||
      report.stateVersion === options.state.version) &&
    report.detailMode === "summary" &&
    Array.isArray(report.bookings) &&
    report.bookings.length === 0 &&
    Array.isArray(report.undatedExceptions) &&
    report.undatedExceptions.length === 0 &&
    Array.isArray(report.agents) &&
    report.agents.length <= 20_000 &&
    count(report.totals?.bookingCount)
  );
}
function latchedGuard(guard: () => Promise<void>) {
  let denied = false,
    failure: unknown;
  const check = async () => {
    if (denied) throw failure;
    try {
      await guard();
    } catch (error) {
      denied = true;
      failure = error;
      throw error;
    }
  };
  const around = async <T>(work: () => Promise<T>): Promise<T> => {
    await check();
    try {
      return await work();
    } finally {
      await check();
    }
  };
  return { check, around };
}
interface SupplierGroup {
  row: HqCommercialSupplierRow;
  /** Distinct normalized observed names, not inferred new supplier identities. */
  names: Set<string>;
}
const stableCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const normalizedName = (value: string) =>
  value.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-GB");

/** Read-only commercial projection: financials are copied only from the ordinary
 * engine. Supplier listed-on-active-booking counts overlap and are non-additive;
 * raw child status is not certified financial activity. No supplier allocations. */
export async function readHqCommercialBreakdown(
  input: { year: number; month: number },
  options: HqCommercialBreakdownReadOptions
): Promise<HqCommercialBreakdown> {
  if (
    !input ||
    !Number.isInteger(input.year) ||
    input.year < 2000 ||
    input.year > 2100 ||
    !Number.isInteger(input.month) ||
    input.month < 1 ||
    input.month > 12 ||
    Object.keys(input).some(key => key !== "year" && key !== "month") ||
    typeof options?.guard !== "function"
  )
    invalid();
  const { check, around } = latchedGuard(options.guard);
  await check();
  const now = options.now ? options.now() : new Date();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) invalid();
  const unavailable = (): HqCommercialBreakdown => ({
    status: "unavailable",
    reason: "HQ_COMMERCIAL_BREAKDOWN_UNAVAILABLE",
    year: input.year,
    month: input.month,
    calculatedAt: now.toISOString(),
    source: null,
    owners: [],
    suppliers: [],
    ownerGroups: 0,
    supplierGroups: 0,
    shownLimit: 10,
    activeBookings: null,
    unresolvedActiveBookings: null,
    supplierIdentityWarnings: 0,
    basis: "saved_reporting_date_cohort",
  });
  let result: HqCommercialBreakdown;
  try {
    if (
      !sourceMatches(options, now) ||
      !options.directory ||
      typeof options.directory.resolve !== "function"
    )
      invalid();
    const checkpoint = createHqCpuCheckpoint(check);
    const wrap =
      <T, A>(resolve: (arg: A) => Promise<T>) =>
      (arg: A) =>
        around(() => resolve(arg));
    const directory: HqIdentityDirectory = {
      resolve: wrap(evidence => options.directory.resolve(evidence)),
      ...(options.directory.resolveCurrentOwner
        ? {
            resolveCurrentOwner: wrap(link =>
              options.directory.resolveCurrentOwner!(link)
            ),
          }
        : {}),
      ...(options.directory.resolveAssignedStaff
        ? {
            resolveAssignedStaff: wrap(link =>
              options.directory.resolveAssignedStaff!(link)
            ),
          }
        : {}),
    };
    const report = await around(() =>
      getHqReport(options.state, directory, input, {
        details: { kind: "summary" },
      })
    );
    if (!reportMatches(report, input, options)) invalid();
    const owners: HqCommercialOwnerRow[] = [],
      ownerIds = new Set<number>();
    let resolvedActive = 0;
    for (const row of report.agents) {
      await checkpoint();
      if (
        !id(row.agent?.userId) ||
        ownerIds.has(row.agent.userId) ||
        !text(row.agent.name, 512) ||
        !row.agent.name.trim() ||
        row.agent.role !== "agent" ||
        row.attributionState !== "provisional_current_owner" ||
        !count(row.totals?.bookingCount)
      )
        invalid();
      ownerIds.add(row.agent.userId);
      resolvedActive += row.totals.bookingCount;
      // Cancelled/unregistered-only participants have no active owner group.
      // They still passed the ordinary engine's identity validation above.
      if (row.totals.bookingCount === 0) continue;
      if (
        row.totals.grossSales?.eligibleCount > row.totals.bookingCount ||
        row.totals.grossProfit?.eligibleCount > row.totals.bookingCount
      )
        invalid();
      owners.push({
        userId: row.agent.userId,
        name: row.agent.name,
        attribution: "provisional_current_owner",
        bookingCount: row.totals.bookingCount,
        grossSales: money(row.totals.grossSales),
        grossProfit: money(row.totals.grossProfit),
        // Shared complete-population policy also withholds ABV for source vetoes.
        averageBookingValue: hqCommercialAverage(
          row.totals.grossSales,
          row.totals.bookingCount
        ),
      });
    }
    if (!count(resolvedActive) || resolvedActive > report.totals.bookingCount)
      invalid();
    owners.sort(
      (a, b) => b.bookingCount - a.bookingCount || a.userId - b.userId
    );
    const groups = new Map<string, SupplierGroup>();
    let activeBookings = 0,
      examinedChildren = 0;
    for (const [key, record] of Object.entries(options.state.entities)) {
      await checkpoint();
      const entity = record?.entity;
      if (
        !entity ||
        !id(entity.entityId) ||
        key !== `${entity.entityType}:${entity.entityId}` ||
        typeof record.absent !== "boolean"
      )
        invalid();
      if (
        entity.entityType !== "booking" ||
        record.absent ||
        entity.payload.deleted === true
      )
        continue;
      const p = entity.payload as HqWireBookingPayload;
      const business = options.state.entities[`business:${p.orbitTenantId}`];
      const projected = projectHqWireBooking(
        entity,
        business && !business.absent && business.entity.payload.deleted !== true
          ? business.entity
          : undefined
      );
      const date = projected.dates.managementReportingDate;
      if (
        projected.currentOwningBusiness.accountType !== "real" ||
        !projected.eligibility.dated ||
        !day(date) ||
        Number(date.slice(0, 4)) !== input.year ||
        Number(date.slice(5, 7)) !== input.month ||
        !hqActiveSalesBooking(projected)
      )
        continue;
      activeBookings++;
      if (!Array.isArray(p.products)) invalid();
      examinedChildren += p.products.length;
      if (examinedChildren > HQ_COMMERCIAL_BREAKDOWN_LIMITS.examinedChildren)
        invalid();
      const present = new Set<string>();
      // No products is an explicit unknown presence bucket, not zero suppliers.
      const products = p.products.length
        ? p.products
        : [{ supplierId: null, supplierName: null }];
      for (const product of products) {
        await checkpoint();
        if (
          !product ||
          (product.supplierId !== null &&
            product.supplierId !== undefined &&
            !Number.isSafeInteger(product.supplierId)) ||
          (product.supplierName !== null &&
            product.supplierName !== undefined &&
            !text(product.supplierName, 512))
        )
          invalid();
        const name =
          typeof product.supplierName === "string"
            ? normalizedName(product.supplierName)
            : "";
        const sourceId = product.supplierId;
        const identity: HqCommercialSupplierRow["identity"] =
          sourceId !== null && sourceId !== undefined
            ? "source_id"
            : name
              ? "name_only"
              : "unknown";
        const supplierKey =
          identity === "source_id"
            ? `id:${sourceId}`
            : identity === "name_only"
              ? `name:${name}`
              : "unknown";
        if (!text(supplierKey, 512)) invalid();
        let group = groups.get(supplierKey);
        if (!group) {
          if (groups.size >= HQ_COMMERCIAL_BREAKDOWN_LIMITS.supplierGroups)
            invalid();
          group = {
            row: {
              key: supplierKey,
              name:
                identity === "source_id"
                  ? `Supplier ${sourceId}`
                  : identity === "name_only"
                    ? name
                    : "Unknown supplier",
              listedOnActiveBookings: 0,
              identity,
            },
            names: new Set(),
          };
          groups.set(supplierKey, group);
        }
        if (name) group.names.add(name);
        if (!present.has(supplierKey)) {
          present.add(supplierKey);
          group.row.listedOnActiveBookings++;
        }
      }
    }
    if (activeBookings !== report.totals.bookingCount) invalid();
    let supplierIdentityWarnings = 0;
    const suppliers: HqCommercialSupplierRow[] = [];
    for (const group of Array.from(groups.values())) {
      await checkpoint();
      if (group.row.identity === "source_id" && group.names.size === 1)
        group.row.name = group.names.values().next().value!;
      // One diagnostic per ambiguous/weak group across the FULL population.
      if (group.row.identity !== "source_id" || group.names.size !== 1)
        supplierIdentityWarnings++;
      suppliers.push(group.row);
    }
    suppliers.sort(
      (a, b) =>
        b.listedOnActiveBookings - a.listedOnActiveBookings ||
        stableCompare(a.key, b.key)
    );
    const source = options.source;
    result = {
      status: "available",
      reason: null,
      year: input.year,
      month: input.month,
      calculatedAt: now.toISOString(),
      source: {
        publishedVersion: source.publishedVersion,
        generationId: source.generationId,
        observedFrom: source.observedFrom,
        observedTo: source.observedTo,
        publishedAt: source.publishedAt,
        sourceAgeSeconds: source.sourceAgeSeconds,
        stale: source.stale,
        updateState: source.updateState,
        historyCoverage: "unknown",
      },
      owners: owners.slice(0, 10),
      suppliers: suppliers.slice(0, 10),
      ownerGroups: owners.length,
      supplierGroups: suppliers.length,
      shownLimit: 10,
      activeBookings,
      unresolvedActiveBookings: activeBookings - resolvedActive,
      supplierIdentityWarnings,
      basis: "saved_reporting_date_cohort",
    };
    // Reject over-cap DTOs; never shorten names, strip fields or silently drop rows.
    if (
      Buffer.byteLength(JSON.stringify(result), "utf8") >
      HQ_COMMERCIAL_BREAKDOWN_LIMITS.outputBytes
    )
      invalid();
    const validated = validateHqCommercialBreakdown(
      result,
      input.year,
      input.month
    );
    result = validated ?? invalid();
  } catch {
    // getHqReport deliberately catches directory errors. The latched guard below
    // must rethrow any authorization failure, including throw null/undefined.
    result = unavailable();
  }
  await check();
  return result;
}
