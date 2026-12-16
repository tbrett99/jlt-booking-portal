import { Badge } from "@/components/ui/badge";
import { BadgeCheck } from "lucide-react";

/** Recognition is the existing exact CRM tag, not a membership or award rule. */
export const TRAILBLAZER_TAG = "trailblazer";

export function hasTrailblazerTag(tags: readonly string[] | null | undefined): boolean {
  return Array.isArray(tags) && tags.includes(TRAILBLAZER_TAG);
}

/** A successfully loaded detailed empty array deliberately wins a stale list. */
export function loadedCrmTags(
  listTags: readonly string[] | null | undefined,
  detailedTags: readonly string[] | null | undefined,
  detailedLoaded: boolean,
): readonly string[] {
  if (detailedLoaded && Array.isArray(detailedTags)) return detailedTags;
  return Array.isArray(listTags) ? listTags : [];
}

export function canManageTrailblazer(user: {
  role?: string;
  readOnly?: boolean;
  isActive?: boolean;
} | null | undefined): boolean {
  return !!user && (user.role === "admin" || user.role === "super_admin")
    && user.readOnly !== true && user.isActive !== false;
}

export function TrailblazerBadge({ tags }: { tags: readonly string[] | null | undefined }) {
  if (!hasTrailblazerTag(tags)) return null;
  return (
    <Badge variant="outline" className="inline-flex max-w-full items-center gap-1 border-violet-200 bg-violet-50 text-xs text-violet-800">
      <BadgeCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      Trailblazer
    </Badge>
  );
}
