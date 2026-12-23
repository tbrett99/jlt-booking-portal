import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  prepareAgentRatesImportInputSchema,
  type AgentRateImportPreparation,
  type AgentRateImportRow,
  type AgentRateMatchingSupplier,
  type AgentRateSourceRow,
} from "../shared/agent-rates-import";
import {
  supplierIncentiveInputSchema,
  type RateCategory,
  type SupplierIncentiveInput,
  type SupplierIncentive,
} from "../shared/supplier-incentives";
import { parseAgentRatesSpreadsheet } from "./agent-rates-spreadsheet";
import { SUPPLIED_AGENT_RATE_ROWS } from "./agent-rates-supplied";
import { SUPPLIED_BENEFIT_ROWS } from "./agent-benefits-supplied";

const projectionFail = (): never => {
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      "The complete active supplier matching directory could not be verified. No offers have been changed.",
  });
};
const safeName = z
  .string()
  .min(1)
  .max(160)
  .refine(
    value =>
      value.trim() === value &&
      !/[<>\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(
        value
      )
  );
const supplierProjection = z
  .object({
    id: z.number().int().positive().max(2147483647),
    name: safeName,
    website: z.string().max(1000).nullable(),
  })
  .strict();
/** Complete bounded active-only positive projection; never use supplier.list or select credentials. */
export async function readAgentRateMatchingSuppliers(
  db: any
): Promise<AgentRateMatchingSupplier[]> {
  try {
    const result = await db.execute(
      sql`SELECT id, name, publicWebsite AS website FROM suppliers WHERE isActive = 1 ORDER BY id LIMIT 501`
    );
    if (!Array.isArray(result)) return projectionFail();
    const rows = Array.isArray(result[0]) ? result[0] : result;
    if (rows.length > 500) return projectionFail();
    const parsed = rows.map(row => {
      const value = supplierProjection.safeParse(row);
      if (!value.success) return projectionFail();
      const website = safeUrl(value.data.website ?? "");
      // Non-public/non-http websites cannot become browser actions or matching authority.
      return { ...value.data, website };
    });
    if (new Set(parsed.map(row => row.id)).size !== parsed.length)
      return projectionFail();
    return parsed;
  } catch {
    return projectionFail();
  }
}
const normalize = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
function clean(value: string): string {
  // Remove whole agency-specific URLs rather than turning their path into a fabricated working link.
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/https?:\/\/[^\s<>"']+/gi, url =>
      /intele[\W_]*travel|back[\W_]*office/i.test(decodeSafe(url)) ? "" : url
    )
    .replace(/intele[\W_]*travel/gi, "")
    .replace(/back[\W_]*office/gi, "")
    .replace(/[\t\r]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}
function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(decodeURIComponent(value));
  } catch {
    return value;
  }
}
function safeUrl(value: string): string | null {
  if (
    !value ||
    /\s|\\|[<>\u0000-\u001f]|%(?:0[0-9a-f]|1[0-9a-f]|7f|9[0-9a-f])/i.test(
      value
    ) ||
    !/^https?:\/\//i.test(value)
  )
    return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? value : null;
  } catch {
    return null;
  }
}
function domain(value: string | null): string | null {
  try {
    return value
      ? new URL(value).hostname.toLowerCase().replace(/^www\./, "")
      : null;
  } catch {
    return null;
  }
}
/** Include provider AND exact programme title AND URL; never dedupe on domain alone. */
export function agentRateProgrammeIdentity(
  offer: Pick<SupplierIncentiveInput, "supplierName" | "title" | "accessUrl">
): string {
  return JSON.stringify([
    normalize(offer.supplierName),
    normalize(offer.title),
    offer.accessUrl ? new URL(offer.accessUrl).href : null,
  ]);
}
function category(company: string): RateCategory | undefined {
  const name = normalize(company.split("[")[0]);
  if (
    /portaventura world park$|disney|universal studios|seaworld|kennedy space/.test(
      name
    )
  )
    return "attractions";
  if (/europcar|alamo/.test(name)) return "car_hire";
  if (/railbookers/.test(name)) return "rail";
  if (/trasmapi/.test(name)) return "ferries";
  if (
    /staff travel voyage|touchdown|interline|holiday extras|webhotelier/.test(
      name
    )
  )
    return "travel_programmes";
  if (
    /hotel|resort|wyndham|marriott|jumeirah|radisson|accor|melia|bahia principe|hilton|hoseasons|ihg|hyatt|rotana|palladium|palmaia|portaventura world parks/.test(
      name
    )
  )
    return "hotels";
  return undefined;
}
function extractCode(action: string): string | null {
  const patterns = [
    /\b(?:promo(?:tional)?|corporate|group)\s+code\s*[:\-]?\s*['‘“"]?([A-Z0-9][A-Z0-9_-]{1,159})\b/i,
    /\b(?:type in|quote)\s+['‘“"]?([A-Z0-9][A-Z0-9_-]{1,159})\b/i,
    /\bCorporate Code when booking online:\s*([A-Z0-9_-]{2,160})\b/i,
    /['‘“"]Special Offer Code['’”"] on main site:\s*([A-Z0-9_-]{2,160})\b/i,
  ];
  const found = new Set(
    patterns.flatMap(pattern => {
      const match = pattern.exec(action);
      return match && /^[A-Z0-9][A-Z0-9_-]{1,159}$/.test(match[1])
        ? [match[1]]
        : [];
    })
  );
  return found.size === 1 ? Array.from(found)[0] : null;
}
function prepareDirectoryRow(
  source: AgentRateSourceRow,
  suppliers: AgentRateMatchingSupplier[],
  offers: SupplierIncentive[]
): AgentRateImportRow {
  const d = source.directory!;
  // Fixed field ordering makes uploaded CSV and the private seed identical, independent of object key order.
  const sourceKey = createHash("sha256")
    .update(
      JSON.stringify([
        "benefits-directory-v1",
        source.company,
        source.website,
        source.action,
        source.rates,
        d.category,
        d.programme,
        d.programmeStatus,
        d.benefitType,
        d.qualify,
        d.eligibility,
        d.ukRelevance,
        d.reviewPoint,
        d.sourceQuality,
        d.lastChecked,
        d.notes,
      ])
    )
    .digest("hex");
  const codes = new Set([
    ...[extractCode(source.action)].filter((code): code is string => !!code),
    ...Array.from(
      source.action.matchAll(
        /\b(?:[Bb]ook|[Uu]se|[Ss]elect)\s+(?:the\s+)?([A-Z][A-Z0-9_-]{1,159})\s+special offer\b/g
      ),
      m => m[1]
    ),
  ]);
  const bookingCode = codes.size === 1 ? Array.from(codes)[0] : null;
  const unguarded = (value: string) => {
    const cleaned = clean(value);
    if (!bookingCode) return cleaned;
    const escaped = bookingCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return cleaned
      .replace(
        new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, "g"),
        "the saved booking code"
      )
      .replace(/\bthe the saved booking code\b/gi, "the saved booking code");
  };
  const labelled = (label: string, value: string) =>
    `${label}: ${unguarded(value) || "Not supplied"}`;
  // Reward redemptions/free nights alone are not discounted personal-travel concessions.
  const classificationText = [d.programme, d.benefitType, source.rates].join(
    " "
  );
  const personalRate =
    /\b(?:agent|advisor|adviser|travel professional)\s+(?:personal\s+)?(?:rates?|discounts?|concessions?)\b|\b(?:travel[- ]agent|travel[- ]advisor)\s+rates?\b|\bdiscounted personal\b|\bpersonal(?:[- ]travel|[- ]stay)?\s+(?:offers\/)?discounts?\b|\bpersonal[- ]stay\s+rate\b|\bspecial personal rates\b|\bagents receive access to special rates\b/i.test(
      classificationText
    );
  const warnings = [
    "Review current eligibility, qualification, accreditation, terms and availability before publishing; no JLT eligibility or supplier contract is inferred.",
    "The checked date and all directory claims are SUPPLIED source evidence, not independently verified or current eligibility validation.",
    "Source_URL is reference evidence, not a confirmed booking link. Confirm the actual booking/access route before use.",
    "Campaign examples, quoted values and expiry/review caveats are supplied context, not guaranteed current offers. Review any ended campaigns before publishing.",
    `Suggested ${personalRate ? "agent rate" : "incentive"} classification is conservative; the administrator must review and may change it.`,
  ];
  if (/\bABTA\b/.test([d.eligibility, d.ukRelevance, d.notes].join(" ")))
    warnings.push(
      "ABTA/accreditation requirements may prevent participation. Confirm JLT/host and individual eligibility before relying on this programme; acceptance is not verified."
    );
  if (!bookingCode && /\bcode\b/i.test(source.action))
    warnings.push(
      "Confirm the current personal/booking code separately; no unambiguous source code was supplied."
    );
  const company = unguarded(source.company);
  const programme = unguarded(d.programme);
  const contextualTitle = `${programme} — ${company}`;
  const rateCategory: RateCategory = /hotel|resort/i.test(d.category)
    ? "hotels"
    : /rail/i.test(d.category)
      ? "rail"
      : "travel_programmes";
  const offer = supplierIncentiveInputSchema.parse({
    supplierId: null,
    supplierName: company,
    sourceType: "external_provider",
    offerType: personalRate ? "agent_rate" : "incentive",
    title: contextualTitle.length <= 160 ? contextualTitle : programme,
    details: [
      "SUPPLIED directory evidence only — not independently verified. Benefits, campaign examples and quoted values are not guaranteed current offers; confirm current terms before use.",
      labelled("Supplied provider", source.company),
      labelled("Supplied programme", d.programme),
      labelled("Supplied category", d.category),
      labelled("Supplied programme status", d.programmeStatus),
      labelled("Supplied benefit type", d.benefitType),
      labelled("Supplied benefits / rates", source.rates),
      labelled(
        "Supplied expiry / review point (not booking or travel validity)",
        d.reviewPoint
      ),
      labelled(
        "Source reference URL (evidence only, not a confirmed booking route)",
        source.website
      ),
      labelled(
        "Supplied source quality (not independently assessed)",
        d.sourceQuality
      ),
      labelled(
        "SUPPLIED checked date (not independently verified)",
        d.lastChecked
      ),
      labelled("Supplied notes", d.notes),
    ].join("\n\n"),
    eligibility: [
      labelled("Supplied qualification requirements", d.qualify),
      labelled("Supplied accreditation / eligibility", d.eligibility),
      labelled("Supplied UK agency relevance", d.ukRelevance),
      "JLT, host-agency and individual eligibility are not verified. Confirm registration, accreditation and current programme conditions before relying on any benefit.",
    ].join("\n\n"),
    accessInstructions: [
      labelled("Supplied how to claim / use", source.action),
      "Confirm the actual booking/access route with the provider before use. Source reference URLs are evidence only, not confirmed booking links; no replacement link has been inferred.",
    ].join("\n\n"),
    destinations: [],
    bookingFrom: null,
    bookingUntil: null,
    travelFrom: null,
    travelUntil: null,
    bookingCode,
    accessUrl: null,
    contactName: null,
    contactEmail: null,
    sustainabilityRating: null,
    status: "draft",
    rateCategory,
    ...(d.lastChecked ? { lastChecked: d.lastChecked } : {}),
  });
  const duplicate = offers.find(
    saved =>
      saved.importSourceKey === sourceKey ||
      (["agent_rate", "incentive"].includes(saved.offerType) &&
        agentRateProgrammeIdentity(saved) === agentRateProgrammeIdentity(offer))
  );
  if (duplicate)
    warnings.push(
      "This source row or exact programme is already in the catalogue. Do not import it again."
    );
  const companyName = normalize(company),
    companyDomain = domain(safeUrl(source.website));
  const suggestions: AgentRateImportRow["suggestions"] = suppliers
    .flatMap(supplier => {
      const name = normalize(supplier.name);
      const reason =
        name === companyName
          ? ("exact_name" as const)
          : companyDomain && companyDomain === domain(supplier.website)
            ? ("same_domain" as const)
            : name.length >= 5 &&
                companyName.length >= 5 &&
                (name.includes(companyName) || companyName.includes(name))
              ? ("similar_name" as const)
              : null;
      return reason ? [{ id: supplier.id, name: supplier.name, reason }] : [];
    })
    .sort(
      (a, b) =>
        ["exact_name", "same_domain", "similar_name"].indexOf(a.reason) -
          ["exact_name", "same_domain", "similar_name"].indexOf(b.reason) ||
        a.id - b.id
    );
  return {
    sourceKey,
    rowNumber: source.rowNumber,
    company,
    offer,
    warnings,
    suggestions,
    ...(duplicate ? { duplicateOfferId: duplicate.id } : {}),
  };
}
export function prepareAgentRateRows(
  source: AgentRateSourceRow[],
  suppliers: AgentRateMatchingSupplier[],
  offers: SupplierIncentive[]
): { rows: AgentRateImportRow[]; omitted: number } {
  let omitted = 0;
  const rows: AgentRateImportRow[] = [];
  for (const original of source) {
    if (/busch\s*gardens/.test(normalize(original.company))) {
      omitted++;
      continue;
    }
    if (original.directory) {
      rows.push(prepareDirectoryRow(original, suppliers, offers));
      continue;
    }
    const company = clean(original.company),
      primary = company.split("[")[0].replace(/\s+/g, " ").trim();
    const staffVoyage = normalize(primary) === "staff travel voyage";
    const website = staffVoyage
      ? "https://stafftravel.voyage/"
      : /intele[\W_]*travel|back[\W_]*office/i.test(
            decodeSafe(original.website)
          )
        ? ""
        : clean(original.website);
    const action = clean(original.action),
      rates = clean(original.rates);
    const sourceKey = createHash("sha256")
      .update(JSON.stringify([company, website, action, rates]))
      .digest("hex");
    const warnings = [
      "Review current eligibility, terms and availability before publishing; source dates and eligibility are not independently verified.",
    ];
    let accessUrl = safeUrl(website);
    const embeddedRates = accessUrl
      ? new URL(accessUrl).searchParams.getAll("rate_abbrv")
      : [];
    const embeddedRate =
      embeddedRates.length === 1 &&
      /^[A-Za-z0-9_-]{1,160}$/.test(embeddedRates[0])
        ? embeddedRates[0]
        : null;
    const code = extractCode(action) ?? embeddedRate;
    let accessInstructions = action;
    if (code && action.includes(code))
      accessInstructions = action.split(code).join("the saved booking code");
    else if (code && code === embeddedRate)
      accessInstructions =
        "Use the saved booking code through a confirmed supplier booking route. Confirm the current booking link before use.";
    else if (/\bcode\b/i.test(action))
      warnings.push(
        "Check the source access/code instructions; no unambiguous booking code was extracted."
      );
    if (
      accessUrl &&
      /(?:code|rate_abbrv|promo|password|token|key)=/i.test(accessUrl)
    ) {
      warnings.push(
        code
          ? "The supplied URL includes a rate/access parameter. The booking code is preserved separately; confirm a safe public link before use."
          : "The supplied URL includes a rate/access parameter. Confirm a safe public link and enter any access code separately."
      );
      accessUrl = null;
    }
    if (!accessUrl)
      warnings.push(
        "No confirmed public booking link: confirm access through the supplier directory or a reviewed supplier contact."
      );
    if (
      !action ||
      /back[\W_]*office|intele[\W_]*travel/i.test(original.action)
    ) {
      accessInstructions =
        "Confirm access through the supplier directory or a reviewed supplier contact.";
      warnings.push(
        "Agency-specific or missing access instructions require administrator review."
      );
    }
    if (primary.length > 160)
      warnings.push(
        "Provider name shortened for review; the full source company is retained in details."
      );
    const name = primary.slice(0, 160),
      rateCategory = category(company);
    const details = [
      company !== primary ? `Source provider / brands: ${company}` : "",
      rates ? `Supplied rates: ${rates}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!rates)
      warnings.push(
        "No benefit details were supplied. Complete details before publishing."
      );
    const offer = supplierIncentiveInputSchema.parse({
      supplierId: null,
      supplierName: name,
      sourceType: "external_provider",
      offerType: "agent_rate",
      title: `${name} — agent rates`.slice(0, 160),
      details,
      destinations: [],
      bookingFrom: null,
      bookingUntil: null,
      travelFrom: null,
      travelUntil: null,
      eligibility: "",
      accessInstructions,
      bookingCode: code,
      accessUrl,
      contactName: null,
      contactEmail: null,
      sustainabilityRating: null,
      status: "draft",
      ...(rateCategory ? { rateCategory } : {}),
    });
    const duplicate = offers.find(
      saved =>
        saved.importSourceKey === sourceKey ||
        (["agent_rate", "incentive"].includes(saved.offerType) &&
          agentRateProgrammeIdentity(saved) ===
            agentRateProgrammeIdentity(offer))
    );
    if (duplicate)
      warnings.push(
        "This source row or exact programme is already in the catalogue. Do not import it again."
      );
    const companyName = normalize(primary),
      companyDomain = domain(accessUrl);
    const suggestions: AgentRateImportRow["suggestions"] = suppliers
      .flatMap(supplier => {
        const name = normalize(supplier.name);
        const reason =
          name === companyName
            ? ("exact_name" as const)
            : companyDomain && companyDomain === domain(supplier.website)
              ? ("same_domain" as const)
              : name.length >= 5 &&
                  companyName.length >= 5 &&
                  (name.includes(companyName) || companyName.includes(name))
                ? ("similar_name" as const)
                : null;
        return reason ? [{ id: supplier.id, name: supplier.name, reason }] : [];
      })
      .sort(
        (a, b) =>
          ["exact_name", "same_domain", "similar_name"].indexOf(a.reason) -
            ["exact_name", "same_domain", "similar_name"].indexOf(b.reason) ||
          a.id - b.id
      );
    rows.push({
      sourceKey,
      rowNumber: original.rowNumber,
      company,
      offer,
      warnings,
      suggestions,
      ...(duplicate ? { duplicateOfferId: duplicate.id } : {}),
    });
  }
  return { rows, omitted };
}
export async function prepareAgentRatesImport(
  raw: unknown,
  db: any,
  catalogue: { revision: number; offers: SupplierIncentive[] }
): Promise<AgentRateImportPreparation> {
  const input = prepareAgentRatesImportInputSchema.parse(raw);
  const source =
    input.source === "supplied"
      ? SUPPLIED_AGENT_RATE_ROWS
      : input.source === "benefits"
        ? SUPPLIED_BENEFIT_ROWS
        : await parseAgentRatesSpreadsheet(input);
  const suppliers = await readAgentRateMatchingSuppliers(db);
  return {
    revision: catalogue.revision,
    ...prepareAgentRateRows(source, suppliers, catalogue.offers),
    suppliers,
    sourceLabel:
      input.source === "supplied"
        ? "Supplied Agent Rates list"
        : input.source === "benefits"
          ? "Supplied benefits directory (63 entries)"
          : input.file.fileName,
  };
}
