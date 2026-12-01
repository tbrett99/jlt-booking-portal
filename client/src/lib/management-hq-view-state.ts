export type ManagementHqTab =
  | "business-overview"
  | "agent-growth"
  | "detailed-booking-reports";

export type ManagementHqViewState = {
  year: number;
  month?: number;
  tab: ManagementHqTab;
};

const defaults = (): ManagementHqViewState => ({
  year: new Date().getUTCFullYear(),
  month: undefined,
  tab: "business-overview",
});

// Deliberately bounded to navigation state only: no people, report data, or raw values.
const stateByActor = new Map<number, ManagementHqViewState>();

export function getManagementHqViewState(
  actorId: number
): ManagementHqViewState {
  const current = stateByActor.get(actorId);
  if (current) return { ...current };
  const initial = defaults();
  stateByActor.set(actorId, initial);
  return { ...initial };
}

export function setManagementHqViewState(
  actorId: number,
  patch: Partial<ManagementHqViewState>
): ManagementHqViewState {
  const next = { ...getManagementHqViewState(actorId), ...patch };
  stateByActor.set(actorId, next);
  return { ...next };
}

export function clearManagementHqViewState(actorId?: number): void {
  if (actorId === undefined) stateByActor.clear();
  else stateByActor.delete(actorId);
}

export function resetManagementHqViewState(): ManagementHqViewState {
  return defaults();
}
