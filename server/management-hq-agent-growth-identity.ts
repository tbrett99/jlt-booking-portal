import { hqReadDeadline } from "./management-hq-read-deadline";

const MERGE_ROW_CAP = 5000;
const invalid = (): never => {
  throw new Error("HQ_GROWTH_IDENTITY_UNAVAILABLE");
};
interface MergePool {
  execute(sql: string): Promise<any>;
}

/** The existing directory's injectable merge seam, not a second identity mapping.
 * Preserve strict full-history numeric/duplicate/cycle validation from
 * agent-merge-identity, but use only this request's already bound reporting pool.
 * Never transfer login authority. No global cache, fallback, writes or retries.
 */
export function createHqGrowthMergeResolver(
  pool: MergePool,
  authority: () => Promise<void>
) {
  let denied = false,
    failure: unknown;
  let snapshot: Promise<Map<number, number>> | undefined;
  const guard = async () => {
    try {
      await authority();
    } catch (error) {
      denied = true;
      failure ??= error;
    }
    if (denied) throw failure;
  };
  async function load() {
    await guard();
    try {
      const result = await hqReadDeadline(() =>
        pool.execute(
          `SELECT sourceUserId, primaryUserId FROM agent_record_merges LIMIT ${MERGE_ROW_CAP + 1}`
        )
      );
      const rows = result?.[0];
      if (!Array.isArray(rows) || rows.length > MERGE_ROW_CAP) invalid();
      const targets = new Map<number, number>();
      for (const row of rows) {
        const source = Number(row?.sourceUserId),
          primary = Number(row?.primaryUserId);
        if (
          !Number.isSafeInteger(source) ||
          source <= 0 ||
          !Number.isSafeInteger(primary) ||
          primary <= 0 ||
          targets.has(source)
        )
          invalid();
        targets.set(source, primary);
      }
      const checked = new Set<number>();
      for (const source of Array.from(targets.keys())) {
        const path = new Set<number>();
        let current = source;
        while (targets.has(current) && !checked.has(current)) {
          if (path.has(current)) invalid();
          path.add(current);
          current = targets.get(current)!;
        }
        for (const id of Array.from(path)) checked.add(id);
      }
      return targets;
    } finally {
      await guard();
    }
  }
  return async (id: number): Promise<number | null> => {
    await guard();
    try {
      if (!Number.isSafeInteger(id) || id <= 0) invalid();
      const targets = await (snapshot ??= load());
      if (!targets.has(id)) return null;
      let current = id;
      while (targets.has(current)) current = targets.get(current)!;
      return current;
    } finally {
      await guard();
    }
  };
}
