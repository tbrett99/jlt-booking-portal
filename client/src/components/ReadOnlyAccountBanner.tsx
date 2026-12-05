import { Eye } from "lucide-react";

/** Informational only: the server remains the authority for every write. */
export function ReadOnlyAccountBanner({ readOnly }: { readOnly?: boolean }) {
  if (readOnly !== true) return null;

  return (
    <div
      role="status"
      aria-label="Read-only access"
      className="flex items-start gap-2 border-t border-border bg-muted/50 px-4 py-2 text-xs text-muted-foreground"
    >
      <Eye size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      <p>
        <strong className="font-semibold text-foreground">
          Read-only access.
        </strong>{" "}
        Browse, search and export data. Changes, payments, sending messages,
        Orbit sign-in and impersonation are not permitted for this account.
      </p>
    </div>
  );
}
