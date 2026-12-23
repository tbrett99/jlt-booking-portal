import {
  benefitDirectorySchema,
  supplierIncentiveDateSchema,
  type SupplierIncentiveInput,
} from "./supplier-incentives";

type Presentation = {
  directory: NonNullable<SupplierIncentiveInput["directory"]>;
  details: string;
  eligibility: string;
  accessInstructions: string;
  lastChecked?: string;
};

// These strings and their order are the released legacy import format, not a
// general labelled-text parser. Any unfamiliar structure must keep its raw view.
const evidenceCaveat =
  "SUPPLIED directory evidence only — not independently verified. Benefits, campaign examples and quoted values are not guaranteed current offers; confirm current terms before use.";
const eligibilityCaveat =
  "JLT, host-agency and individual eligibility are not verified. Confirm registration, accreditation and current programme conditions before relying on any benefit.";
const accessCaveat =
  "Confirm the actual booking/access route with the provider before use. Source reference URLs are evidence only, not confirmed booking links; no replacement link has been inferred.";
const detailLabels = [
  "Supplied provider",
  "Supplied programme",
  "Supplied category",
  "Supplied programme status",
  "Supplied benefit type",
  "Supplied benefits / rates",
  "Supplied expiry / review point (not booking or travel validity)",
  "Source reference URL (evidence only, not a confirmed booking route)",
  "Supplied source quality (not independently assessed)",
  "SUPPLIED checked date (not independently verified)",
  "Supplied notes",
] as const;
const eligibilityLabels = [
  "Supplied qualification requirements",
  "Supplied accreditation / eligibility",
  "Supplied UK agency relevance",
] as const;
const accessLabels = ["Supplied how to claim / use"] as const;
const reserved = [
  ...detailLabels.map(label => `${label}:`),
  ...eligibilityLabels.map(label => `${label}:`),
  ...accessLabels.map(label => `${label}:`),
  evidenceCaveat,
  eligibilityCaveat,
  accessCaveat,
];

function values(parts: string[], labels: readonly string[]): string[] | null {
  if (parts.length !== labels.length) return null;
  const result: string[] = [];
  for (let i = 0; i < labels.length; i++) {
    const prefix = `${labels[i]}: `;
    if (!parts[i].startsWith(prefix)) return null;
    const value = parts[i].slice(prefix.length);
    // The old writer emitted trimmed nonempty values, or the literal placeholder.
    // Repeated labels/caveats inside a cell make the boundaries ambiguous.
    if (
      !value ||
      value !== value.trim() ||
      reserved.some(s => value.includes(s))
    )
      return null;
    result.push(value);
  }
  return result;
}

/** Project only; reading never upgrades storage or modifies the supplied offer. */
export function benefitDirectoryPresentation(
  offer: SupplierIncentiveInput
): Presentation | null {
  if (offer.directory) {
    return {
      directory: { ...offer.directory },
      details: offer.details,
      eligibility: offer.eligibility,
      accessInstructions: offer.accessInstructions,
      ...(offer.lastChecked !== undefined
        ? { lastChecked: offer.lastChecked }
        : {}),
    };
  }
  const details = offer.details.split("\n\n");
  const eligibility = offer.eligibility.split("\n\n");
  const access = offer.accessInstructions.split("\n\n");
  if (
    details.shift() !== evidenceCaveat ||
    eligibility.pop() !== eligibilityCaveat ||
    access.pop() !== accessCaveat
  )
    return null;
  const d = values(details, detailLabels);
  const e = values(eligibility, eligibilityLabels);
  const a = values(access, accessLabels);
  if (!d || !e || !a) return null;
  // A missing legacy cell was rendered as "Not supplied". Keep that exact text
  // rather than guessing whether it was a placeholder or a literal source value.
  const directory = {
    provider: d[0],
    programme: d[1],
    category: d[2],
    programmeStatus: d[3],
    benefitType: d[4],
    qualification: e[0],
    ukRelevance: e[2],
    reviewPoint: d[6],
    sourceUrl: d[7],
    sourceQuality: d[8],
    notes: d[10],
  };
  const checked = d[9];
  if (
    checked === "Not supplied"
      ? offer.lastChecked !== undefined
      : !supplierIncentiveDateSchema.safeParse(checked).success ||
        checked !== offer.lastChecked
  )
    return null;
  // Metadata narrower than the legacy body, or normalization that would alter a
  // value, cannot be represented losslessly: retain the complete raw fallback.
  const valid = benefitDirectorySchema.safeParse(directory);
  if (
    !valid.success ||
    JSON.stringify(valid.data) !== JSON.stringify(directory)
  )
    return null;
  return {
    directory,
    details: d[5],
    eligibility: e[1],
    accessInstructions: a[0],
    ...(offer.lastChecked !== undefined
      ? { lastChecked: offer.lastChecked }
      : {}),
  };
}
