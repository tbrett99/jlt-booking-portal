import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { callTime, type CallOutputs } from "./CallUI";
import {
  staffCallErrorDiagnostic,
  staffCallErrorMessage,
  staffCallErrorReference,
} from "@shared/staff-call-errors";

type Result = CallOutputs["reconcile"];
type Frozen<T> = { payload: T; result?: Result; error?: string };
type ScopedState<T> = {
  key: string;
  frozen: Frozen<T> | null;
  pending: boolean;
  storageError: string | null;
};
function restore<T>(key: string, storage: Storage): Frozen<T> | null {
  try {
    const stored = storage.getItem(key);
    if (!stored) return null;
    const parsed = JSON.parse(stored, (field, value) =>
      ["startAt", "endAt"].includes(field) && typeof value === "string"
        ? new Date(value)
        : value
    );
    if (typeof parsed.payload?.requestId !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}
/** Retain exact requests before dispatch; never transfer drafts or late results between actor scopes. */
export function useCallOperation<T extends { requestId: string }>(
  key: string,
  mutate: (payload: T) => Promise<Result>,
  onConfirmed?: (result: Result) => void,
  options?: {
    reconcile?: (input: { requestId: string }) => Promise<Result>;
    sessionOnly?: boolean;
    recoveryOnly?: boolean;
  }
) {
  const storage = options?.sessionOnly ? sessionStorage : localStorage;
  const [state, setState] = useState<ScopedState<T>>(() => ({
    key,
    frozen: restore<T>(key, storage),
    pending: false,
    storageError: null,
  }));
  const scope = useRef({ key, busy: false });
  if (scope.current.key !== key) scope.current = { key, busy: false };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setState(current =>
      current.key === key
        ? current
        : {
            key,
            frozen: restore<T>(key, storage),
            pending: false,
            storageError: null,
          }
    );
  }, [key, storage]);
  const reconcile = trpc.staffCalls.reconcile.useMutation();
  const currentState = state.key === key ? state : null;
  const frozen = currentState?.frozen ?? null;
  const pending = currentState?.pending ?? false;
  const storageError = currentState?.storageError ?? null;
  const isCurrent = (captured: typeof scope.current) =>
    mounted.current && scope.current === captured && captured.key === key;
  function persist(
    captured: typeof scope.current,
    value: Frozen<T>,
    pendingValue: boolean
  ) {
    if (!isCurrent(captured)) return;
    storage.setItem(
      captured.key,
      JSON.stringify(
        options?.recoveryOnly
          ? {
              payload: { requestId: value.payload.requestId },
              result: value.result,
            }
          : value
      )
    );
    setState({
      key: captured.key,
      frozen: value,
      pending: pendingValue,
      storageError: null,
    });
  }
  function complete(
    captured: typeof scope.current,
    current: Frozen<T>,
    result: Result
  ) {
    if (!isCurrent(captured)) return;
    persist(captured, { payload: current.payload, result }, false);
    if (result.state === "succeeded" && isCurrent(captured))
      onConfirmed?.(result);
  }
  async function run(input?: Omit<T, "requestId">) {
    const captured = scope.current;
    if (captured.key !== key || captured.busy || !isCurrent(captured)) return;
    const current =
      currentState?.frozen ??
      restore<T>(captured.key, storage) ??
      (input
        ? { payload: { ...input, requestId: crypto.randomUUID() } as T }
        : null);
    if (options?.recoveryOnly && !input) return;
    if (!current || current.result?.state === "succeeded") return;
    try {
      persist(captured, current, true);
    } catch {
      if (isCurrent(captured))
        setState({
          key,
          frozen: currentState?.frozen ?? null,
          pending: false,
          storageError:
            "Browser storage is unavailable. No booking request was sent. Enable storage before retrying.",
        });
      return;
    }
    captured.busy = true;
    try {
      complete(captured, current, await mutate(current.payload));
    } catch (error) {
      if (!isCurrent(captured)) return;
      const next = {
        payload: current.payload,
        error: error instanceof Error ? error.message : "Response lost",
      };
      try {
        persist(captured, next, false);
      } catch {
        setState({
          key: captured.key,
          frozen: next,
          pending: false,
          storageError: null,
        });
      }
    } finally {
      captured.busy = false;
      if (isCurrent(captured))
        setState(current =>
          current.key === captured.key
            ? { ...current, pending: false }
            : current
        );
    }
  }
  async function recover() {
    const captured = scope.current;
    if (
      !frozen ||
      captured.key !== key ||
      captured.busy ||
      !isCurrent(captured)
    )
      return;
    const current = frozen;
    captured.busy = true;
    setState(currentState =>
      currentState.key === captured.key
        ? { ...currentState, pending: true }
        : currentState
    );
    try {
      complete(
        captured,
        current,
        await (options?.reconcile ?? reconcile.mutateAsync)({
          requestId: current.payload.requestId,
        })
      );
    } catch (error) {
      if (isCurrent(captured))
        setState({
          key: captured.key,
          frozen: {
            ...current,
            error:
              error instanceof Error ? error.message : "Status check failed",
          },
          pending: false,
          storageError: null,
        });
    } finally {
      captured.busy = false;
      if (isCurrent(captured))
        setState(currentState =>
          currentState.key === captured.key
            ? { ...currentState, pending: false }
            : currentState
        );
    }
  }
  function clear() {
    const captured = scope.current;
    if (
      !isCurrent(captured) ||
      captured.busy ||
      pending ||
      (frozen && !["succeeded", "failed"].includes(frozen.result?.state ?? ""))
    )
      return;
    try {
      storage.removeItem(captured.key);
      setState({
        key: captured.key,
        frozen: null,
        pending: false,
        storageError: null,
      });
    } catch {
      setState(current =>
        current.key === captured.key
          ? {
              ...current,
              storageError:
                "The resolved request could not be cleared from this browser. Nothing new was booked.",
            }
          : current
      );
    }
  }
  return {
    frozen,
    pending,
    storageError,
    run,
    recover,
    clear,
    recoveryOnly: !!options?.recoveryOnly,
  };
}
export function OperationStatus<T extends { requestId: string }>({
  operation,
}: {
  operation: ReturnType<typeof useCallOperation<T>>;
}) {
  const { frozen, pending, storageError } = operation;
  if (!frozen && !storageError) return null;
  const diagnostic =
    frozen?.result && ["failed", "needs_recovery"].includes(frozen.result.state)
      ? staffCallErrorDiagnostic(frozen.result.diagnostic)
      : null;
  return (
    <section
      className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
      aria-live="polite"
    >
      {storageError && <p role="alert">{storageError}</p>}
      {frozen && (
        <>
          <h3 className="font-semibold">
            {frozen.result?.state === "succeeded"
              ? "Booking update confirmed"
              : "Check this booking before continuing"}
          </h3>
          <details>
            <summary className="cursor-pointer text-xs">
              Booking reference for support
            </summary>
            <code className="break-all text-xs">
              {frozen.payload.requestId}
            </code>
            {diagnostic && (
              <p className="mt-2 break-all text-xs">
                Support code: <code>{staffCallErrorReference(diagnostic)}</code>
              </p>
            )}
          </details>
          <p>
            {staffCallErrorMessage(diagnostic) ||
              frozen.result?.message ||
              frozen.error ||
              "Awaiting a definitive calendar result."}
          </p>
          {!diagnostic &&
            frozen.result?.message === "Invalid staff-call request." && (
              <p className="text-xs">
                Detailed failure information was not saved for this request.
                Changing the booking details or checking again cannot recover
                that missing information.
              </p>
            )}
          {"startAt" in frozen.payload && (
            <p>Requested time: {callTime(frozen.payload.startAt as Date)}</p>
          )}
          {frozen.result?.state !== "succeeded" && (
            <p>
              Do not create another booking. Check its status first. Retrying a
              status check uses the same saved request, not a new appointment.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!["succeeded", "failed"].includes(frozen.result?.state ?? "") && (
              <>
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => void operation.recover()}
                >
                  Check booking status
                </Button>
                {!operation.recoveryOnly && (
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => void operation.run()}
                  >
                    Retry this booking request
                  </Button>
                )}
              </>
            )}
            {["succeeded", "failed"].includes(frozen.result?.state ?? "") && (
              <Button
                variant="outline"
                disabled={pending}
                onClick={operation.clear}
              >
                Continue
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
