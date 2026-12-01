import { count, eq, inArray, sql } from "drizzle-orm";
import {
  academyEnrollments,
  academyLessonProgress,
  agentCrmProfiles,
  users,
} from "../drizzle/schema";
import {
  canonicalCrmMembership,
  currentCrmStatus,
} from "../shared/crm-list-filters";
import {
  hqAgentGrowthInput,
  hqAgentGrowthSegments,
  type HqAgentGrowth,
  type HqAgentGrowthAcademy,
  type HqAgentGrowthInput,
  type HqAgentGrowthMapping,
  type HqAgentGrowthMoney,
  type HqAgentGrowthRow,
  type HqAgentGrowthSegment,
} from "../shared/management-hq-agent-growth";
import type { HqWireMetadata } from "../shared/management-hq-wire";
import type { HqImplementedState } from "./management-hq-ingestion";
import { hqReadDeadline } from "./management-hq-read-deadline";
import {
  hqActiveSalesBooking,
  hqDecimal,
  hqKnownGrossSales,
  hqPennies,
  type HqIdentityDirectory,
} from "./management-hq-engine";
import {
  hqCurrentOwnerSourceCandidate,
  projectHqWireBooking,
} from "./management-hq-projection";
import { createHqCpuCheckpoint } from "./management-hq-cooperative";

// Read-only request limits. Exceeding one fails closed; never publish truncated evidence.
export const HQ_AGENT_GROWTH_LIMITS = Object.freeze({
  sourceEntities: 20_000,
  agents: 5_000,
  ownerLookups: 1_000,
  bulkQueries: 3,
  outputBytes: 256 * 1024,
});
const DAY = 86_400_000;
const invalid = (): never => {
  throw new Error("HQ_AGENT_GROWTH_INVALID_OR_OVER_CAP");
};
const validId = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value > 0 &&
  value <= 2_147_483_647;
const text = (value: unknown, cap = 100): string | null => {
  if (value === null || value === undefined || value === "") return null;
  if (
    typeof value !== "string" ||
    value.length > cap ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    return invalid();
  return value;
};
const dayValid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const instant = (value: unknown): number => {
  if (
    typeof value !== "string" ||
    value.length > 40 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value
    ) ||
    !dayValid(value.slice(0, 10))
  )
    return invalid();
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : invalid();
};
const londonDay = (time: number): string => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(time);
  const part = (kind: string) =>
    parts.find(value => value.type === kind)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const offsetDay = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY)
    .toISOString()
    .slice(0, 10);
const safeCount = (value: unknown): number => {
  const n =
    typeof value === "string" && /^\d{1,9}$/.test(value)
      ? Number(value)
      : value;
  return typeof n === "number" &&
    Number.isSafeInteger(n) &&
    n >= 0 &&
    n <= 10_000_000
    ? n
    : invalid();
};
const activity = (value: unknown, now: number): string | null => {
  if (value === null || value === undefined) return null;
  // MySQL aggregates may retain up to six fractional digits. JS stores millis;
  // truncate, never round future microseconds into a different calendar instant.
  if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value)
  )
    value = value.replace(" ", "T") + "Z";
  if (typeof value === "string")
    value = value.replace(/\.(\d{3})\d{1,3}(?=Z|[+-]\d{2}:\d{2}$)/, ".$1");
  const time =
    value instanceof Date
      ? value.getTime()
      : typeof value === "string"
        ? instant(value)
        : NaN;
  if (!Number.isFinite(time)) return invalid();
  return time <= now ? new Date(time).toISOString() : null;
};
const latest = (...values: (string | null)[]) =>
  values
    .filter((value): value is string => value !== null)
    .sort()
    .at(-1) ?? null;
export interface HqGrowthAgentContext {
  userId: number;
  name: string | null;
  uniqueAgentId: string | null;
  membershipTier: string | null;
  membershipStatus: string | null;
  portalStatus: string | null;
  isActive: boolean;
  dateJoined: string | null;
  trainingStage: string | null;
}
export interface HqGrowthBookingFact {
  reportingDate: string;
  ownerUserId: number | null;
  /** Existing policy has already gated this known exact GBP value. */
  grossSales: string | null;
  grossSalesEligible: boolean;
}
export interface HqGrowthAcademyContext extends HqAgentGrowthAcademy {
  userId: number;
}
export interface HqGrowthBuildContext {
  metadata: HqWireMetadata;
  stateVersion: number;
  now: Date;
  agents: HqGrowthAgentContext[];
  academy: HqGrowthAcademyContext[];
  facts: HqGrowthBookingFact[];
  ownerLookupCount: number;
  freshnessTargetSeconds?: number;
}
const emptyAcademy = (): HqAgentGrowthAcademy => ({
  enrollmentCount: 0,
  assignedCount: 0,
  inProgressCount: 0,
  completedCount: 0,
  waivedCount: 0,
  trackedLessonCount: 0,
  completedLessonCount: 0,
  lastActivityAt: null,
});
const emptyMoney = (): HqAgentGrowthMoney => ({
  knownSum: null,
  eligibleCount: 0,
  coveredCount: 0,
  missingCount: 0,
});
function addMoney(target: HqAgentGrowthMoney, fact: HqGrowthBookingFact) {
  if (!fact.grossSalesEligible) return;
  target.eligibleCount++;
  if (fact.grossSales === null) {
    target.missingCount++;
    return;
  }
  target.knownSum = hqDecimal(
    hqPennies(target.knownSum ?? "0.00") + hqPennies(fact.grossSales)
  );
  target.coveredCount++;
}
function validateMetadata(
  metadata: HqWireMetadata,
  version: number,
  now: Date
) {
  if (
    !metadata ||
    metadata.scope !== "company_all_real_and_unattributed" ||
    metadata.projectionVersion !== "1.0.0" ||
    !validId(metadata.generationId) ||
    !validId(version) ||
    !Number.isFinite(now.getTime())
  )
    invalid();
  const from = instant(metadata.sourceObservationWindow?.from),
    to = instant(metadata.sourceObservationWindow?.to);
  const published = instant(metadata.publishedAt);
  if (
    from > to ||
    to > published ||
    typeof metadata.stale !== "boolean" ||
    !Number.isFinite(metadata.sourceAgeSeconds) ||
    metadata.sourceAgeSeconds < 0 ||
    !Number.isFinite(metadata.freshnessTargetSeconds) ||
    metadata.freshnessTargetSeconds < 0
  )
    invalid();
  return Math.min(to, now.getTime());
}
/** A generator keeps the pure builder and cooperative production builder on one policy path. */
function* buildWalk(
  input: HqAgentGrowthInput,
  context: HqGrowthBuildContext
): Generator<void, HqAgentGrowth> {
  const filters = hqAgentGrowthInput.parse(input);
  const { metadata, stateVersion, now, agents, facts, academy } = context;
  const asOf = validateMetadata(metadata, stateVersion, now);
  if (
    context.freshnessTargetSeconds !== undefined &&
    (!Number.isSafeInteger(context.freshnessTargetSeconds) ||
      context.freshnessTargetSeconds < 1)
  )
    invalid();
  const freshnessTargetSeconds = Math.min(
    metadata.freshnessTargetSeconds,
    context.freshnessTargetSeconds ?? metadata.freshnessTargetSeconds
  );
  // Same conservative elapsed-age policy as the existing HQ overview service.
  // Saved metadata is the only evidence; a read cannot make the source fresher.
  const sourceAgeSeconds = Math.min(
    Number.MAX_SAFE_INTEGER,
    Math.max(
      0,
      Math.floor(
        (now.getTime() - instant(metadata.sourceObservationWindow.to)) / 1000
      ),
      metadata.sourceAgeSeconds +
        Math.floor(
          Math.max(0, now.getTime() - instant(metadata.publishedAt)) / 1000
        )
    )
  );
  if (
    agents.length > HQ_AGENT_GROWTH_LIMITS.agents ||
    facts.length > HQ_AGENT_GROWTH_LIMITS.sourceEntities ||
    academy.length > HQ_AGENT_GROWTH_LIMITS.agents ||
    !Number.isInteger(context.ownerLookupCount) ||
    context.ownerLookupCount < 0 ||
    context.ownerLookupCount > HQ_AGENT_GROWTH_LIMITS.ownerLookups
  )
    invalid();
  const endDate = londonDay(asOf),
    current30From = offsetDay(endDate, -29),
    previous30From = offsetDay(endDate, -59),
    previous30To = offsetDay(endDate, -30),
    trailing90From = offsetDay(endDate, -89);
  const academyById = new Map<number, HqAgentGrowthAcademy>();
  for (const record of academy) {
    if (!validId(record.userId) || academyById.has(record.userId)) invalid();
    const value = emptyAcademy();
    for (const key of [
      "enrollmentCount",
      "assignedCount",
      "inProgressCount",
      "completedCount",
      "waivedCount",
      "trackedLessonCount",
      "completedLessonCount",
    ] as const)
      value[key] = safeCount(record[key]);
    if (
      value.enrollmentCount !==
        value.assignedCount +
          value.inProgressCount +
          value.completedCount +
          value.waivedCount ||
      value.completedLessonCount > value.trackedLessonCount
    )
      invalid();
    value.lastActivityAt = activity(record.lastActivityAt, now.getTime());
    academyById.set(record.userId, value);
    yield;
  }
  const groups = new Map<number, HqAgentGrowthRow>();
  for (const agent of agents) {
    if (
      !validId(agent.userId) ||
      groups.has(agent.userId) ||
      typeof agent.isActive !== "boolean"
    )
      invalid();
    const joinedDate = dayValid(agent.dateJoined) ? agent.dateJoined : null;
    groups.set(agent.userId, {
      userId: agent.userId,
      name: text(agent.name, 512) ?? `Member ${agent.userId}`,
      uniqueAgentId: text(agent.uniqueAgentId, 20),
      currentMembership: {
        tier: text(agent.membershipTier),
        status: text(agent.membershipStatus),
        portalStatus: text(agent.portalStatus),
        isActive: agent.isActive,
        trainingStage: text(agent.trainingStage),
        statusFilterBasis: agent.membershipStatus?.trim()
          ? "crm_status"
          : agent.portalStatus?.trim()
            ? "portal_status_fallback"
            : "legacy_active_fallback",
      },
      joinedDate,
      joinedDateBasis: joinedDate ? "crm_date_joined" : "unknown",
      academy: academyById.get(agent.userId) ?? emptyAcademy(),
      counts: {
        current30: 0,
        previous30: 0,
        trailing60: 0,
        trailing90: 0,
        availableHistory: 0,
        repeatInAvailableHistory: 0,
        repeatCurrent30: 0,
      },
      grossSales: {
        current30: emptyMoney(),
        previous30: emptyMoney(),
        trailing60: emptyMoney(),
        trailing90: emptyMoney(),
      },
      firstBookingDate: null,
      lastBookingDate: null,
      segment: "no_observed_bookings",
      trend: "no_recent_observation",
      flags: [
        "ownership_link_coverage_incomplete",
        "current_context_only",
        ...(joinedDate ? [] : ["unknown_join_date" as const]),
      ],
      priorityKind: "observation_only",
      reason: "",
      crmHref: `/crm/agents?agent=${agent.userId}`,
    });
    yield;
  }
  const mapping: HqAgentGrowthMapping = {
    eligibleBookingCount: 0,
    linkedBookingCount: 0,
    unresolvedBookingCount: 0,
    resolvedOwnerCount: 0,
    ownerLookupCount: context.ownerLookupCount,
    ownershipLinkCoverage: "incomplete",
    reviewKind: "mapping_review",
  };
  const ownerIds = new Set<number>();
  for (const fact of facts) {
    if (
      !dayValid(fact.reportingDate) ||
      (fact.ownerUserId !== null && !validId(fact.ownerUserId)) ||
      typeof fact.grossSalesEligible !== "boolean"
    )
      invalid();
    if (fact.grossSales !== null) hqPennies(fact.grossSales);
    if (fact.reportingDate > endDate) {
      yield;
      continue;
    }
    mapping.eligibleBookingCount++;
    if (fact.ownerUserId === null) mapping.unresolvedBookingCount++;
    else {
      mapping.linkedBookingCount++;
      ownerIds.add(fact.ownerUserId);
    }
    const row =
      fact.ownerUserId === null ? undefined : groups.get(fact.ownerUserId);
    if (row) {
      row.counts.availableHistory++;
      row.firstBookingDate =
        row.firstBookingDate === null ||
        fact.reportingDate < row.firstBookingDate
          ? fact.reportingDate
          : row.firstBookingDate;
      row.lastBookingDate =
        row.lastBookingDate === null || fact.reportingDate > row.lastBookingDate
          ? fact.reportingDate
          : row.lastBookingDate;
      if (fact.reportingDate >= trailing90From) {
        row.counts.trailing90++;
        addMoney(row.grossSales.trailing90, fact);
      }
      if (fact.reportingDate >= previous30From) {
        row.counts.trailing60++;
        addMoney(row.grossSales.trailing60, fact);
      }
      if (fact.reportingDate >= current30From) {
        row.counts.current30++;
        addMoney(row.grossSales.current30, fact);
      } else if (fact.reportingDate >= previous30From) {
        row.counts.previous30++;
        addMoney(row.grossSales.previous30, fact);
      }
    }
    yield;
  }
  mapping.resolvedOwnerCount = ownerIds.size;
  const segmentCounts = Object.fromEntries(
    hqAgentGrowthSegments.map(key => [key, 0])
  ) as Record<HqAgentGrowthSegment, number>;
  const filtered: HqAgentGrowthRow[] = [];
  const query = filters.search?.toLocaleLowerCase("en-GB");
  for (const row of Array.from(groups.values())) {
    const c = row.counts;
    c.repeatInAvailableHistory = Math.max(0, c.availableHistory - 1);
    c.repeatCurrent30 = Math.max(
      0,
      c.current30 -
        Number(
          row.firstBookingDate !== null && row.firstBookingDate >= current30From
        )
    );
    row.trend =
      c.current30 === 0 && c.previous30 === 0
        ? "no_recent_observation"
        : c.current30 > c.previous30
          ? "growing"
          : c.current30 < c.previous30
            ? "slowing"
            : "steady";
    if (c.availableHistory > 0) {
      row.flags.push("provisional_current_owner");
      row.priorityKind =
        c.current30 > 0 || c.previous30 > 0 ? "sales" : "observation_only";
      // Exclusive precedence: first; slowing; growing; regularly; repeat. Trend is separate.
      row.segment =
        c.availableHistory === 1
          ? "first_booking"
          : c.current30 < c.previous30
            ? "slowing"
            : c.current30 > c.previous30
              ? "growing"
              : c.current30 > 0 && c.previous30 > 0
                ? "booking_regularly"
                : "repeat_booking";
      // A single older observation is not a current first-booking outreach priority.
      if (c.availableHistory === 1 && c.current30 === 0 && c.previous30 === 0) {
        row.reason = `No linked bookings found in the current or previous 30 calendar days; one linked booking on ${row.lastBookingDate} in available history. This is not proof of no sales; ownership-link coverage is incomplete.`;
      } else
        row.reason = `${c.current30} linked active bookings in current 30 calendar days; ${c.previous30} in previous 30. ${c.availableHistory} in available history; provisional current-owner attribution, not verified original selling.`;
    } else {
      row.segment = "no_observed_bookings";
      row.reason =
        "No linked bookings found in available history; not proof of no sales. Ownership-link coverage is incomplete; review company mapping coverage before sales outreach.";
    }
    const membership = row.currentMembership;
    const canonicalTier = canonicalCrmMembership(membership.tier);
    const canonicalStatus = currentCrmStatus({
      portalStatus: membership.portalStatus,
      crmProfile: { agentStatus: membership.status },
    });
    const include =
      (!filters.membershipTiers?.length ||
        filters.membershipTiers.some(
          tier =>
            (tier === "unknown" || tier === "unset"
              ? tier
              : canonicalCrmMembership(tier)) === canonicalTier
        )) &&
      (!filters.membershipStatuses?.length ||
        filters.membershipStatuses.some(
          status =>
            currentCrmStatus({ crmProfile: { agentStatus: status } }) ===
            canonicalStatus
        )) &&
      (!filters.joinedFrom ||
        (row.joinedDate !== null && row.joinedDate >= filters.joinedFrom)) &&
      (!filters.joinedTo ||
        (row.joinedDate !== null && row.joinedDate <= filters.joinedTo)) &&
      (!query ||
        `${row.name} ${row.uniqueAgentId ?? ""}`
          .toLocaleLowerCase("en-GB")
          .includes(query));
    if (include) {
      segmentCounts[row.segment]++;
      if (!filters.segment || row.segment === filters.segment)
        filtered.push(row);
    }
    yield;
  }
  const rank: Record<HqAgentGrowthSegment, number> = {
    slowing: 0,
    first_booking: 1,
    growing: 2,
    repeat_booking: 3,
    booking_regularly: 4,
    no_observed_bookings: 5,
    review_link: 6,
  };
  filtered.sort(
    (a, b) =>
      Number(a.priorityKind !== "sales") - Number(b.priorityKind !== "sales") ||
      rank[a.segment] - rank[b.segment] ||
      b.counts.current30 - a.counts.current30 ||
      a.userId - b.userId
  );
  const result: HqAgentGrowth = {
    source: {
      generationId: metadata.generationId,
      stateVersion,
      publishedAt: metadata.publishedAt,
      sourceObservationWindow: {
        from: metadata.sourceObservationWindow.from,
        to: metadata.sourceObservationWindow.to,
      },
      sourceAgeSeconds,
      freshnessTargetSeconds,
      stale: metadata.stale || sourceAgeSeconds > freshnessTargetSeconds,
      freshnessBasis: "saved_publication_metadata_not_a_live_source_check",
    },
    currentContextAsOf: now.toISOString(),
    windows: {
      timezone: "Europe/London",
      asOf: new Date(asOf).toISOString(),
      endDate,
      current30From,
      previous30From,
      previous30To,
      trailing60From: previous30From,
      trailing90From,
    },
    mapping,
    limitations: [
      "Current-owner groups are provisional current membership, never verified original selling agents. No booking-processor attribution is used.",
      "Counts use active, dated real-account bookings in the saved available history, including registered pending; cancelled, unregistered pending, deleted and undated are excluded.",
      "Missing source identity links are company mapping coverage, not person-level evidence of no sales. Full ownership-link coverage cannot be established.",
      "No linked bookings found in available history is not proof of no sales; zero observations are never a definitive inactive classification.",
      "Current CRM membership, explicit CRM dateJoined and Academy evidence are current context, not historical membership at booking. Unknown join dates are not inferred from account creation. Membership/status filters reuse CRM normalization; missing CRM status falls back to portal lifecycle and legacy onboarding-active behavior, annotated per row.",
      "First, last and repeat refer only to available saved active booking history, not lifetime or event-ledger sales. Repeat counts are bookings after the first observed booking.",
      "Windows include the anchor calendar day and preceding 29/59/89 Europe/London calendar dates; the anchor is capped by source observation end and now. Source observation is per-page, not a run-wide snapshot.",
      "Freshness is limited to saved publication metadata; this request does not refresh the source. Gross sales use covered known GBP only, not earned income or commission. Academy counts are stored enrollment/progress evidence, not a curriculum completion percentage.",
      "Segment counts are exclusive and apply before the optional segment filter; trend and flags are not additional segments. Mapping review is company-level and is separate from sales priorities.",
    ],
    filters,
    filteredTotal: filtered.length,
    page: filters.page,
    pageSize: 25,
    segmentCounts,
    rows: filtered.slice(filters.page * 25, (filters.page + 1) * 25),
  };
  if (
    Buffer.byteLength(JSON.stringify(result)) >
    HQ_AGENT_GROWTH_LIMITS.outputBytes
  )
    invalid();
  return result;
}
/** Pure deterministic seam: no DB, source I/O, caches or identity inference. */
export function buildHqAgentGrowth(
  input: HqAgentGrowthInput,
  context: HqGrowthBuildContext
): HqAgentGrowth {
  const walk = buildWalk(input, context);
  for (;;) {
    const step = walk.next();
    if (step.done) return step.value;
  }
}

/** A denial permanently latches even `throw undefined` / `throw null`. No salvage path. */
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
      return await hqReadDeadline(work);
    } finally {
      await check();
    }
  };
  return { check, around };
}
export interface HqAgentGrowthReadDependencies {
  state: HqImplementedState;
  /** Isolated request DB supplied by the authorized parent. Never acquires its own connection. */
  db: any;
  directory: HqIdentityDirectory;
  guard: () => Promise<void>;
  now?: Date;
  freshnessTargetSeconds?: number;
}
export async function readHqAgentGrowth(
  input: HqAgentGrowthInput,
  deps: HqAgentGrowthReadDependencies
): Promise<HqAgentGrowth> {
  const parsed = hqAgentGrowthInput.parse(input);
  if (typeof deps.guard !== "function") invalid();
  const { check, around } = latchedGuard(deps.guard);
  await check();
  const now = deps.now ? new Date(deps.now) : new Date(),
    state = deps.state;
  if (
    !state ||
    state.wireVersion !== "1.0.0" ||
    state.scope !== "company_all_real_and_unattributed" ||
    !deps.db ||
    typeof deps.db.select !== "function" ||
    !deps.directory
  )
    invalid();
  const endDate = londonDay(
    validateMetadata(state.metadata, state.version, now)
  );
  const checkpoint = createHqCpuCheckpoint(check);
  const keys = Object.keys(state.entities);
  if (keys.length > HQ_AGENT_GROWTH_LIMITS.sourceEntities) invalid();
  const facts: HqGrowthBookingFact[] = [];
  let ownerLookupCount = 0;
  const owners = new Map<
    string,
    Awaited<ReturnType<NonNullable<HqIdentityDirectory["resolveCurrentOwner"]>>>
  >();
  const canonicalPeople = new Map<number, string>();
  for (const key of keys) {
    await checkpoint();
    const record = state.entities[key];
    if (
      !record ||
      !record.entity ||
      typeof record.absent !== "boolean" ||
      !validId(record.entity.entityId) ||
      key !== `${record.entity.entityType}:${record.entity.entityId}`
    )
      invalid();
    if (
      record.entity.entityType !== "booking" ||
      record.absent ||
      record.entity.payload.deleted === true
    )
      continue;
    const entity = record.entity,
      tenant = entity.payload.orbitTenantId;
    const business = state.entities[`business:${tenant}`];
    const b = projectHqWireBooking(
      entity,
      business && !business.absent && business.entity.payload.deleted !== true
        ? business.entity
        : undefined
    );
    if (
      b.currentOwningBusiness.accountType !== "real" ||
      !b.eligibility.dated ||
      !dayValid(b.dates.managementReportingDate) ||
      b.dates.managementReportingDate > endDate ||
      !hqActiveSalesBooking(b)
    )
      continue;
    const link = b.currentOwnerLink;
    let owner: Awaited<
      ReturnType<NonNullable<HqIdentityDirectory["resolveCurrentOwner"]>>
    > = null;
    if (
      link &&
      hqCurrentOwnerSourceCandidate(link) &&
      deps.directory.resolveCurrentOwner
    ) {
      // Local request memo only, in addition to the parent's existing directory wrapper.
      // Canonicalize only the supplied source link, never perform a new identity mapping.
      const memoKey = JSON.stringify(link);
      if (!owners.has(memoKey)) {
        if (++ownerLookupCount > HQ_AGENT_GROWTH_LIMITS.ownerLookups) invalid();
        owners.set(
          memoKey,
          await around(() => deps.directory.resolveCurrentOwner!(link))
        );
      }
      owner = owners.get(memoKey)!;
      if (owner) {
        if (
          !validId(owner.userId) ||
          typeof owner.name !== "string" ||
          !owner.name ||
          text(owner.name, 512) === null ||
          text(owner.uniqueAgentId, 20) !== owner.uniqueAgentId ||
          typeof owner.role !== "string" ||
          owner.role.length > 64
        )
          invalid();
        const canonical = JSON.stringify([
          owner.userId,
          owner.name,
          owner.uniqueAgentId,
          owner.role,
        ]);
        if (
          canonicalPeople.has(owner.userId) &&
          canonicalPeople.get(owner.userId) !== canonical
        )
          invalid();
        canonicalPeople.set(owner.userId, canonical);
      }
    }
    facts.push({
      reportingDate: b.dates.managementReportingDate,
      ownerUserId: owner?.role === "agent" ? owner.userId : null,
      grossSalesEligible: b.eligibility.headlineGrossSales === true,
      grossSales:
        b.eligibility.headlineGrossSales === true ? hqKnownGrossSales(b) : null,
    });
  }
  const agents = await around<HqGrowthAgentContext[]>(() =>
    deps.db
      .select({
        userId: users.id,
        name: users.name,
        uniqueAgentId: agentCrmProfiles.uniqueAgentId,
        membershipTier: agentCrmProfiles.membershipTier,
        membershipStatus: agentCrmProfiles.agentStatus,
        portalStatus: users.portalStatus,
        isActive: users.isActive,
        dateJoined: agentCrmProfiles.dateJoined,
        trainingStage: agentCrmProfiles.trainingStage,
      })
      .from(users)
      .leftJoin(agentCrmProfiles, eq(agentCrmProfiles.userId, users.id))
      .where(eq(users.role, "agent"))
      .orderBy(users.id)
      .limit(HQ_AGENT_GROWTH_LIMITS.agents + 1)
  );
  if (!Array.isArray(agents) || agents.length > HQ_AGENT_GROWTH_LIMITS.agents)
    invalid();
  const ids: number[] = [];
  for (const agent of agents) {
    if (!validId(agent.userId)) invalid();
    ids.push(agent.userId);
    await checkpoint();
  }
  let enrollmentRows: any[] = [],
    progressRows: any[] = [];
  if (ids.length) {
    enrollmentRows = await around<any[]>(() =>
      deps.db
        .select({
          userId: academyEnrollments.agentId,
          enrollmentCount: count(),
          assignedCount: sql`sum(case when ${academyEnrollments.status} = 'assigned' then 1 else 0 end)`,
          inProgressCount: sql`sum(case when ${academyEnrollments.status} = 'in_progress' then 1 else 0 end)`,
          completedCount: sql`sum(case when ${academyEnrollments.status} = 'completed' then 1 else 0 end)`,
          waivedCount: sql`sum(case when ${academyEnrollments.status} = 'waived' then 1 else 0 end)`,
          lastActivityAt: sql`max(coalesce(${academyEnrollments.completedAt}, ${academyEnrollments.startedAt}))`,
        })
        .from(academyEnrollments)
        .where(inArray(academyEnrollments.agentId, ids))
        .groupBy(academyEnrollments.agentId)
        .limit(HQ_AGENT_GROWTH_LIMITS.agents + 1)
    );
    progressRows = await around<any[]>(() =>
      deps.db
        .select({
          userId: academyEnrollments.agentId,
          trackedLessonCount: count(),
          completedLessonCount: sql`sum(case when ${academyLessonProgress.completedAt} is not null then 1 else 0 end)`,
          lastActivityAt: sql`max(greatest(coalesce(${academyLessonProgress.lastActivityAt}, '1000-01-01'), coalesce(${academyLessonProgress.lastViewedAt}, '1000-01-01'), coalesce(${academyLessonProgress.completedAt}, '1000-01-01'), coalesce(${academyLessonProgress.startedAt}, '1000-01-01')))`,
        })
        .from(academyLessonProgress)
        .innerJoin(
          academyEnrollments,
          eq(academyEnrollments.id, academyLessonProgress.enrollmentId)
        )
        .where(inArray(academyEnrollments.agentId, ids))
        .groupBy(academyEnrollments.agentId)
        .limit(HQ_AGENT_GROWTH_LIMITS.agents + 1)
    );
  }
  const academy = new Map<number, HqGrowthAcademyContext>();
  const allowed = new Set(ids);
  for (const rows of [enrollmentRows, progressRows]) {
    if (!Array.isArray(rows) || rows.length > HQ_AGENT_GROWTH_LIMITS.agents)
      invalid();
    const seen = new Set<number>();
    for (const row of rows) {
      if (
        !validId(row.userId) ||
        !allowed.has(row.userId) ||
        seen.has(row.userId)
      )
        invalid();
      seen.add(row.userId);
      const current = academy.get(row.userId) ?? {
        userId: row.userId,
        ...emptyAcademy(),
      };
      for (const key of [
        "enrollmentCount",
        "assignedCount",
        "inProgressCount",
        "completedCount",
        "waivedCount",
        "trackedLessonCount",
        "completedLessonCount",
      ] as const)
        if (key in row) current[key] = safeCount(row[key]);
      // SQL aggregate may be a Date or mysql string; request DB uses UTC timestamps.
      let at = row.lastActivityAt;
      if (
        typeof at === "string" &&
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(at)
      )
        at = at.replace(" ", "T") + "Z";
      if (typeof at === "string" && at.startsWith("1000-01-01")) at = null;
      current.lastActivityAt = latest(
        current.lastActivityAt,
        activity(at, now.getTime())
      );
      academy.set(row.userId, current);
      await checkpoint();
    }
  }
  const walk = buildWalk(parsed, {
    metadata: state.metadata,
    stateVersion: state.version,
    now,
    agents,
    academy: Array.from(academy.values()),
    facts,
    ownerLookupCount,
    freshnessTargetSeconds: deps.freshnessTargetSeconds,
  });
  for (;;) {
    const step = walk.next();
    if (step.done) {
      await check();
      return step.value;
    }
    await checkpoint();
  }
}
