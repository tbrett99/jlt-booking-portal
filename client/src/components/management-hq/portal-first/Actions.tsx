import { useRef, useState } from "react";
import { CheckCircle2, Plus } from "lucide-react";
import type {
  ActionDraft,
  PortalActionsProps,
  PortalAction,
} from "./contracts";
import { control, panel, PanelHeader, ReadNotice } from "./Primitives";
const statuses: Array<{ value: PortalAction["status"]; label: string }> = [
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "waiting", label: "Waiting" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];
export function PortalActions({
  state,
  staff,
  agents,
  saving = false,
  onCreate,
  onStatusChange,
}: PortalActionsProps) {
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState("active");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [draft, setDraft] = useState<ActionDraft>({
    title: "",
    description: "",
    ownerUserId: 0,
    dueDate: "",
    status: "open",
    outcome: "",
    agentUserId: null,
  });
  const rows = state.data?.filter(
    row =>
      filter === "all" ||
      (filter === "active"
        ? !["completed", "cancelled"].includes(row.status)
        : row.status === filter)
  );
  const disabled = busy || saving;
  async function create() {
    if (
      lock.current ||
      !onCreate ||
      disabled ||
      !draft.title.trim() ||
      !staff.some(owner => owner.id === draft.ownerUserId) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(draft.dueDate)
    )
      return;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await onCreate({
        ...draft,
        title: draft.title.trim(),
        description: draft.description.trim(),
      });
      setAdding(false);
      setDraft({
        title: "",
        description: "",
        ownerUserId: 0,
        dueDate: "",
        status: "open",
        outcome: "",
        agentUserId: null,
      });
      setMessage("Action saved.");
    } catch {
      setMessage(
        "Action could not be saved. Your draft is retained. Refresh the board if another manager changed it."
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function change(
    row: PortalAction,
    status: PortalAction["status"],
    outcome: string
  ) {
    if (lock.current || !onStatusChange || disabled) return;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await onStatusChange(row.id, status, outcome);
      setMessage("Action updated.");
    } catch {
      setMessage(
        "Action could not be updated. Refresh the board before trying again."
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <section aria-label="Management actions" className="portal-page space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 max-sm:flex-col max-sm:items-start">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">
            Turn attention into action.
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            One owner. A clear due date. A recorded outcome.
          </p>
        </div>
        <button
          type="button"
          disabled={!onCreate || !staff.length || disabled}
          className={`${control} inline-flex items-center gap-2 !border-[#25736F] !bg-[#25736F] !text-white hover:!bg-[#1D5C59]`}
          onClick={() => setAdding(!adding)}
          aria-expanded={adding}
        >
          <Plus size={15} aria-hidden="true" />
          New action
        </button>
      </div>
      {adding && (
        <form
          aria-label="New management action"
          className={`${panel} space-y-4 p-5`}
          onSubmit={event => {
            event.preventDefault();
            void create();
          }}
        >
          <PanelHeader title="Create an action" />
          <fieldset disabled={disabled} className="portal-form-grid grid-cols-1 min-w-0 grid gap-4 md:grid-cols-2">
            <legend className="sr-only">Action details</legend>
            <label className="space-y-1 text-xs font-medium text-slate-600 md:col-span-2">
              <span className="block">Title</span>
              <input
                required
                maxLength={180}
                aria-label="Action title"
                className={`${control} w-full font-normal`}
                value={draft.title}
                onChange={event =>
                  setDraft(previous => ({
                    ...previous,
                    title: event.target.value,
                  }))
                }
              />
            </label>
            <label className="space-y-1 text-xs font-medium text-slate-600">
              <span className="block">Owner</span>
              <select
                required
                aria-label="Action owner"
                className={`${control} w-full`}
                value={draft.ownerUserId}
                onChange={event =>
                  setDraft(previous => ({
                    ...previous,
                    ownerUserId: Number(event.target.value),
                  }))
                }
              >
                <option value={0}>Select a staff owner</option>
                {staff.map(owner => (
                  <option key={owner.id} value={owner.id}>
                    {owner.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs font-medium text-slate-600">
              <span className="block">Due date</span>
              <input
                required
                type="date"
                aria-label="Action due date"
                className={`${control} w-full`}
                value={draft.dueDate}
                onChange={event =>
                  setDraft(previous => ({
                    ...previous,
                    dueDate: event.target.value,
                  }))
                }
              />
            </label>
            <label className="space-y-1 text-xs font-medium text-slate-600">
              <span className="block">Status</span>
              <select
                aria-label="Action status"
                className={`${control} w-full`}
                value={draft.status}
                onChange={event =>
                  setDraft(previous => ({
                    ...previous,
                    status: event.target.value as PortalAction["status"],
                  }))
                }
              >
                {statuses.map(status => (
                  <option key={status.value} value={status.value}>
                    {status.label}
                  </option>
                ))}
              </select>
            </label>
            {agents && (
              <label className="space-y-1 text-xs font-medium text-slate-600">
                <span className="block">Agent (optional)</span>
                <select
                  aria-label="Action agent"
                  className={`${control} w-full`}
                  value={draft.agentUserId ?? ""}
                  onChange={event =>
                    setDraft(previous => ({
                      ...previous,
                      agentUserId: event.target.value
                        ? Number(event.target.value)
                        : null,
                    }))
                  }
                >
                  <option value="">No linked agent</option>
                  {agents.map(agent => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="space-y-1 text-xs font-medium text-slate-600 md:col-span-2">
              <span className="block">Description (optional)</span>
              <textarea
                aria-label="Action description"
                maxLength={1000}
                rows={2}
                className={`${control} w-full font-normal`}
                value={draft.description}
                onChange={event =>
                  setDraft(previous => ({
                    ...previous,
                    description: event.target.value,
                  }))
                }
              />
            </label>
            {["completed", "cancelled"].includes(draft.status) && (
              <label className="space-y-1 text-xs font-medium text-slate-600 md:col-span-2">
                <span className="block">Outcome</span>
                <textarea
                  required
                  aria-label="Action outcome"
                  maxLength={1000}
                  className={`${control} w-full`}
                  value={draft.outcome}
                  onChange={event =>
                    setDraft(previous => ({
                      ...previous,
                      outcome: event.target.value,
                    }))
                  }
                />
              </label>
            )}
          </fieldset>
          <div className="portal-action-row flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
            <button
              type="submit"
              className={control}
              disabled={
                disabled ||
                !draft.title.trim() ||
                !draft.ownerUserId ||
                !draft.dueDate
              }
            >
              {disabled ? "Saving…" : "Save action"}
            </button>
            <button
              type="button"
              className={control}
              disabled={disabled}
              onClick={() => setAdding(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {message && (
        <p
          role={message.includes("could not") ? "alert" : "status"}
          className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-600"
        >
          {message}
        </p>
      )}
      <section className={`${panel} p-5`}>
        <PanelHeader title="The action board">
          <label className="portal-filters flex flex-wrap items-center gap-2 text-xs text-slate-500">
            Show
            <select
              aria-label="Filter actions"
              className={`${control} !py-1.5 !text-xs`}
              value={filter}
              onChange={event => setFilter(event.target.value)}
            >
              <option value="active">Active actions</option>
              <option value="all">All actions</option>
              {statuses.map(status => (
                <option key={status.value} value={status.value}>
                  {status.label}
                </option>
              ))}
            </select>
          </label>
        </PanelHeader>
        <ReadNotice state={state} label="Actions">
          {rows?.length ? (
            <ul className="mt-4 divide-y divide-slate-100">
              {rows.map(row => (
                <ActionRow
                  key={row.id}
                  row={row}
                  disabled={disabled || !onStatusChange}
                  onChange={(status, outcome) =>
                    void change(row, status, outcome)
                  }
                />
              ))}
            </ul>
          ) : (
            <div className="py-12 text-center">
              <CheckCircle2
                size={25}
                aria-hidden="true"
                className="mx-auto text-teal-600"
              />
              <p className="mt-3 text-sm font-medium text-slate-700">
                No actions in this view.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Saved management actions appear here.
              </p>
            </div>
          )}
        </ReadNotice>
      </section>
    </section>
  );
}
function ActionRow({
  row,
  disabled,
  onChange,
}: {
  row: PortalAction;
  disabled: boolean;
  onChange: (status: PortalAction["status"], outcome: string) => void;
}) {
  const [status, setStatus] = useState(row.status);
  const [outcome, setOutcome] = useState(row.outcome);
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-start justify-between gap-3 max-sm:flex-col max-sm:items-start">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-800">{row.title}</h3>
          <p className="mt-1 text-xs text-slate-500">
            {row.ownerName || "Owner unavailable"} · Due {row.dueDate}
            {row.agentUserId ? ` · Agent #${row.agentUserId}` : ""}
          </p>
          {row.description && (
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              {row.description}
            </p>
          )}
        </div>
        <label className="block text-xs font-medium text-muted-foreground" htmlFor={`action-status-${row.id}`}>
          Status for {row.title}
        </label>
        <select
          id={`action-status-${row.id}`}
          className={`${control} !py-1.5 !text-xs`}
          disabled={disabled}
          value={status}
          onChange={event =>
            setStatus(event.target.value as PortalAction["status"])
          }
        >
          {statuses.map(item => (
            <option value={item.value} key={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      </div>
      {status !== row.status && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            aria-label={`Outcome for ${row.title}`}
            className={`${control} min-w-0 flex-1 font-normal`}
            placeholder="Record the outcome"
            value={outcome}
            maxLength={1000}
            onChange={event => setOutcome(event.target.value)}
          />
          <button
            type="button"
            className={`${control} !py-1.5 !text-xs`}
            disabled={
              disabled ||
              (["completed", "cancelled"].includes(status) && !outcome.trim())
            }
            onClick={() => onChange(status, outcome)}
          >
            Save status
          </button>
        </div>
      )}
      {row.outcome && (
        <p className="mt-2 text-xs text-teal-800">Outcome: {row.outcome}</p>
      )}
    </li>
  );
}
