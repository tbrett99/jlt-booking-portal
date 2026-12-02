import { useCallback, useEffect, useRef, useState } from "react";

/** Private RPC reads stay in this mounted actor/selection, never in a shared query cache. */
export function useOwnedCallQuery<T>(
  key: string,
  load: () => Promise<T>,
  enabled = true
) {
  const identity = `${key}:${enabled}`;
  const scope = useRef({ identity, sequence: 0, alive: true });
  if (scope.current.identity !== identity) {
    scope.current.alive = false;
    scope.current = { identity, sequence: 0, alive: true };
  }
  const loader = useRef(load);
  loader.current = load;
  const [state, setState] = useState<{
    owner: typeof scope.current;
    data?: T;
    error: Error | null;
    isFetching: boolean;
    revision: number;
  }>();
  const owner = scope.current;
  const refetch = useCallback(async () => {
    if (!enabled || !owner.alive || scope.current !== owner) return;
    const sequence = ++owner.sequence;
    setState({ owner, error: null, isFetching: true, revision: sequence });
    try {
      const data = await loader.current();
      if (
        !owner.alive ||
        scope.current !== owner ||
        owner.sequence !== sequence
      )
        return;
      setState({
        owner,
        data,
        error: null,
        isFetching: false,
        revision: sequence,
      });
      return { data };
    } catch (failure) {
      if (
        !owner.alive ||
        scope.current !== owner ||
        owner.sequence !== sequence
      )
        return;
      setState({
        owner,
        error:
          failure instanceof Error
            ? failure
            : new Error("Availability could not be checked"),
        isFetching: false,
        revision: sequence,
      });
    }
  }, [owner, enabled]);
  useEffect(() => {
    owner.alive = true;
    void refetch();
    return () => {
      owner.alive = false;
      owner.sequence++;
    };
  }, [owner, refetch]);
  const current = state?.owner === owner ? state : undefined;
  return {
    data: enabled ? current?.data : undefined,
    error: enabled ? (current?.error ?? null) : null,
    isFetching: enabled && (!current || current.isFetching),
    isLoading: enabled && (!current || current.isFetching),
    revision: current?.revision ?? 0,
    refetch,
  };
}
