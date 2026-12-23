import type { SupplierIncentiveInput } from "@shared/supplier-incentives";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { safeAccessUrl, shortDate } from "./model";

type Directory = NonNullable<SupplierIncentiveInput["directory"]>;

export function DirectoryBadges({ directory }: { directory: Directory }) {
  return (
    <>
      {[
        ["Category", directory.category],
        ["Programme status", directory.programmeStatus],
        ["Benefit type", directory.benefitType],
      ].map(([label, value]) =>
        value ? (
          <Badge
            key={label}
            variant="outline"
            className="max-w-full whitespace-normal break-words [overflow-wrap:anywhere]"
          >
            <span className="sr-only">{label}: </span>
            {value}
          </Badge>
        ) : null
      )}
    </>
  );
}

export function DirectoryProgramme({ directory }: { directory: Directory }) {
  return directory.programme ? (
    <p className="break-words text-sm text-teal-900 [overflow-wrap:anywhere]">
      <span className="font-semibold">Programme: </span>
      {directory.programme}
    </p>
  ) : null;
}

export function DirectoryCaution({
  directory,
  compact = false,
}: {
  directory: Directory;
  compact?: boolean;
}) {
  return (
    <div className="min-w-0 space-y-2 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs leading-relaxed text-amber-950">
      <p>
        Source claims and JLT / individual eligibility are not independently
        verified. Confirm current conditions before use.
      </p>
      {directory.reviewPoint && (
        <p
          className={`whitespace-pre-wrap break-words [overflow-wrap:anywhere]${compact ? " line-clamp-2" : ""}`}
        >
          <span className="font-semibold">Review / expiry caution: </span>
          {directory.reviewPoint}
        </p>
      )}
      {!compact && directory.reviewPoint && (
        <p>
          This source review point is not a booking or travel validity date.
        </p>
      )}
    </div>
  );
}

export function DirectorySourceNotes({
  directory,
  lastChecked,
}: {
  directory: Directory;
  lastChecked?: string;
}) {
  const safeReference = safeAccessUrl(directory.sourceUrl);
  return (
    <details className="min-w-0 rounded-xl border bg-card p-4 sm:p-5">
      <summary className="cursor-pointer font-semibold text-teal-900">
        Source &amp; notes
      </summary>
      <dl className="mt-4 min-w-0 space-y-4 text-sm">
        {[
          ["Source provider", directory.provider],
          [
            "Source quality (supplied, not independently assessed)",
            directory.sourceQuality,
          ],
        ].map(([label, value]) =>
          value ? (
            <div key={label}>
              <dt className="font-semibold">{label}</dt>
              <dd className="mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                {value}
              </dd>
            </div>
          ) : null
        )}
        {directory.sourceUrl && (
          <div>
            <dt className="font-semibold">
              Source reference (evidence only, not a booking route)
            </dt>
            <dd className="mt-1 space-y-1 break-words [overflow-wrap:anywhere]">
              {safeReference ? (
                <a
                  href={safeReference}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center font-medium text-teal-800 underline underline-offset-4"
                >
                  View source reference (new tab)
                </a>
              ) : (
                <p>
                  Reference link unavailable: only safe http(s) links without
                  embedded credentials are supported.
                </p>
              )}
              <p className="whitespace-pre-wrap">{directory.sourceUrl}</p>
            </dd>
          </div>
        )}
        {lastChecked && (
          <div>
            <dt className="font-semibold">
              Source-supplied checked date (not independently verified)
            </dt>
            <dd className="mt-1">
              <time dateTime={lastChecked}>{shortDate(lastChecked)}</time>
            </dd>
          </div>
        )}
        {directory.notes && (
          <div>
            <dt className="font-semibold">Source notes</dt>
            <dd className="mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
              {directory.notes}
            </dd>
          </div>
        )}
      </dl>
      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
        Source references, quality and checked dates are supplied evidence, not
        independent verification of current benefits, accreditation or UK agency
        eligibility.
      </p>
    </details>
  );
}

const fields = {
  context: [
    { key: "provider", label: "Source provider", max: 160 },
    { key: "programme", label: "Programme / benefit name", max: 160 },
    { key: "category", label: "Source category", max: 80 },
    {
      key: "programmeStatus",
      label: "Programme status (source wording)",
      max: 200,
    },
    { key: "benefitType", label: "Benefit type (source wording)", max: 200 },
  ],
  eligibility: [
    { key: "qualification", label: "Qualification requirements", max: 2000 },
    {
      key: "ukRelevance",
      label: "UK agency relevance / uncertainty",
      max: 1000,
    },
  ],
  review: [
    {
      key: "reviewPoint",
      label: "Source expiry / review point (not booking or travel dates)",
      max: 1000,
    },
  ],
  source: [
    {
      key: "sourceUrl",
      label: "Source reference URL (evidence only)",
      max: 2000,
    },
    {
      key: "sourceQuality",
      label: "Source quality (not independently assessed)",
      max: 500,
    },
    { key: "notes", label: "Source notes", max: 2000 },
  ],
} as const;

export function DirectoryFormFields({
  directory,
  group,
  idPrefix,
  onChange,
}: {
  directory: Directory;
  group: keyof typeof fields;
  idPrefix: string;
  onChange: (directory: Directory) => void;
}) {
  return (
    <div
      className={`grid min-w-0 gap-4${group === "context" ? " sm:grid-cols-2" : ""}`}
    >
      {fields[group].map(({ key, label, max }) => {
        const id = `${idPrefix}-directory-${key}`;
        const props = {
          id,
          maxLength: max,
          value: directory[key],
          onChange: (
            event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
          ) => onChange({ ...directory, [key]: event.target.value }),
        };
        return (
          <div key={key} className="min-w-0 space-y-1">
            <Label htmlFor={id}>{label}</Label>
            {group === "context" || key === "sourceUrl" ? (
              <Input {...props} />
            ) : (
              <Textarea {...props} rows={3} />
            )}
          </div>
        );
      })}
    </div>
  );
}
