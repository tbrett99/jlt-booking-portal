import {
  hqAgentGrowthInput,
  type HqAgentGrowthFilters,
} from "@shared/management-hq-agent-growth";

export type ManagementHqTab =
  | "business-overview"
  | "agent-growth"
  | "detailed-booking-reports";

export type ManagementHqViewState = {
  year: number;
  month?: number;
  tab: ManagementHqTab;
};

/** Reporting uses London calendar periods, independently of the browser timezone. */
export function getManagementHqCurrentPeriod(now = new Date()): {
  year: number;
  month: number;
} {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);
  return {
    year: Number(parts.find(part => part.type === "year")!.value),
    month: Number(parts.find(part => part.type === "month")!.value),
  };
}

const defaults = (): ManagementHqViewState => ({
  ...getManagementHqCurrentPeriod(),
  tab: "business-overview",
});

// Transient navigation only, never browser storage or report/people results.
// Applied search text is user-entered filter context, not a retained agent row.
// Evict the oldest actor together with their filters; logout clears both maps.
const MAX_ACTORS = 8;
const stateByActor = new Map<number, ManagementHqViewState>();
const growthByActor = new Map<number, HqAgentGrowthFilters>();
function remember(actorId: number, state: ManagementHqViewState) {
  stateByActor.delete(actorId);
  stateByActor.set(actorId, state);
  while (stateByActor.size > MAX_ACTORS) {
    const oldest = stateByActor.keys().next().value!;
    stateByActor.delete(oldest);
    growthByActor.delete(oldest);
  }
}

export function getManagementHqViewState(
  actorId: number
): ManagementHqViewState {
  const current = stateByActor.get(actorId);
  if (current) return { ...current };
  const initial = defaults();
  remember(actorId, initial);
  return { ...initial };
}

export function setManagementHqViewState(
  actorId: number,
  patch: Partial<ManagementHqViewState>
): ManagementHqViewState {
  const next = { ...getManagementHqViewState(actorId), ...patch };
  remember(actorId, next);
  return { ...next };
}

export function getManagementHqGrowthFilters(
  actorId: number
): HqAgentGrowthFilters {
  // Parsing returns owned arrays, never mutable references to retained choices.
  return hqAgentGrowthInput.parse(growthByActor.get(actorId) ?? { page: 0 });
}

export function setManagementHqGrowthFilters(
  actorId: number,
  filters: unknown
): HqAgentGrowthFilters {
  const parsed = hqAgentGrowthInput.safeParse(filters);
  if (parsed.success) {
    remember(actorId, getManagementHqViewState(actorId));
    growthByActor.set(actorId, parsed.data);
  }
  return getManagementHqGrowthFilters(actorId);
}

export function clearManagementHqViewState(actorId?: number): void {
  if (actorId === undefined) {
    stateByActor.clear();
    growthByActor.clear();
  } else {
    stateByActor.delete(actorId);
    growthByActor.delete(actorId);
  }
}

export function resetManagementHqViewState(): ManagementHqViewState {
  return defaults();
}
