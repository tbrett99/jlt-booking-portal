import type { HqImplementedState } from "./management-hq-ingestion";
import type { HqLiveService } from "./management-hq-live-service";
import {
  sameHqOverviewAnchor,
  type HqOverviewPublicationAnchor,
} from "./management-hq-business-overview-store";

export interface HqGrowthPublicationOptions {
  live: Pick<HqLiveService, "readOverviewPublication">;
  sourceFingerprint: string;
  guard: () => Promise<void>;
  readAnchor: () => Promise<HqOverviewPublicationAnchor | null>;
}

/** One cold-validated saved publication per explicit growth read. No cache,
 * source calls, lease acquisition, control writes or publication changes. A
 * bounded final manifest comparison rejects replacement, but not staging drift.
 */
export async function withHqGrowthPublication<T>(
  options: HqGrowthPublicationOptions,
  build: (state: HqImplementedState, guard: () => Promise<void>) => Promise<T>
): Promise<T> {
  let denied: { error: unknown } | null = null;
  const guard = async () => {
    try {
      await options.guard();
    } catch (error) {
      denied ??= { error };
    }
    if (denied) throw denied.error;
  };
  const checked = async <R>(work: () => Promise<R>): Promise<R> => {
    await guard();
    try {
      return await work();
    } finally {
      await guard();
    }
  };
  await guard();
  if (
    !/^[a-f0-9]{64}$/.test(options.sourceFingerprint) ||
    typeof options.live.readOverviewPublication !== "function"
  )
    throw new Error("HQ_GROWTH_PUBLICATION_UNAVAILABLE");
  const snapshot = await checked(() => options.live.readOverviewPublication!());
  if (
    !snapshot ||
    !/^[a-f0-9]{64}$/.test(snapshot.publishedSkeletonHash ?? "") ||
    !/^[a-f0-9]{64}$/.test(snapshot.publishedGroupsHash ?? "") ||
    !Number.isSafeInteger(snapshot.state.version) ||
    snapshot.state.version < 1
  )
    throw new Error("HQ_GROWTH_PUBLICATION_UNAVAILABLE");
  const captured: HqOverviewPublicationAnchor = {
    sourceFingerprint: options.sourceFingerprint,
    publishedVersion: snapshot.state.version,
    publishedSkeletonHash: snapshot.publishedSkeletonHash!,
    publishedGroupsHash: snapshot.publishedGroupsHash!,
  };
  const result = await checked(() => build(snapshot.state, guard));
  const current = await checked(options.readAnchor);
  if (!sameHqOverviewAnchor(captured, current))
    throw new Error("HQ_GROWTH_PUBLICATION_CHANGED");
  await guard();
  return result;
}
