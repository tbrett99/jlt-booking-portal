import { z } from "zod";

export const OFFER_TYPE_LABELS = {
  incentive: "Incentive",
  agent_rate: "Agent rate",
  customer_promotion: "Customer promotion",
} as const;
export const RATE_CATEGORY_LABELS = {
  hotels: "Hotels",
  attractions: "Attractions",
  car_hire: "Car hire",
  rail: "Rail",
  ferries: "Ferries",
  travel_programmes: "Travel programmes",
  other: "Other",
} as const;
export const rateCategorySchema = z.enum([
  "hotels",
  "attractions",
  "car_hire",
  "rail",
  "ferries",
  "travel_programmes",
  "other",
]);
export type RateCategory = z.infer<typeof rateCategorySchema>;
export const SUPPLIER_INCENTIVE_MAX_OFFERS = 500;
export const SUPPLIER_INCENTIVE_MAX_ACTIONS = 2000;
export const SUPPLIER_INCENTIVE_MAX_BYTES = 4 * 1024 * 1024;
export const SUPPLIER_OFFER_MAX_ATTACHMENTS = 5;
export const SUPPLIER_OFFER_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const supplierOfferMimeTypeSchema = z.enum([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);
export const supplierOfferFileNameSchema = z
  .string()
  .min(1)
  .max(120)
  .refine(
    value =>
      value === value.trim() &&
      !/[/\\<>:\"|?*\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(
        value
      ) &&
      !value.startsWith(".") &&
      !value.endsWith(".") &&
      !value.includes(".."),
    "Use a safe filename without paths or control characters."
  );

// Line breaks are plain text; executable markup and other control characters are not.
const unsafeText =
  /[<>\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/;
const text = (max: number, required = false) =>
  z
    .string()
    .max(max)
    .refine(
      value => !unsafeText.test(value),
      "Use plain text without markup or control characters."
    )
    .transform(value => value.trim())
    .refine(value => !required || value.length > 0, "This field is required.");
const label = (max: number, required = false) =>
  text(max, required).refine(
    value => !/[\r\n]/.test(value),
    "Use a single plain-text label."
  );
const optionalText = (max: number) =>
  label(max)
    .nullable()
    .transform(value => value || null);
export const supplierIncentiveIdSchema = z.string().uuid();
export const supplierIncentiveSupplierIdSchema = z
  .number()
  .int()
  .positive()
  .max(2147483647);
export const supplierIncentiveRevisionSchema = z
  .number()
  .int()
  .min(0)
  .max(SUPPLIER_INCENTIVE_MAX_ACTIONS);
export const supplierIncentiveDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(value => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return (
      value >= "0001-01-01" &&
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    );
  }, "Use a real calendar date (YYYY-MM-DD).");
const optionalDate = z
  .union([supplierIncentiveDateSchema, z.literal("")])
  .nullable()
  .transform(value => value || null);
const optionalUrl = optionalText(2000).refine(value => {
  if (!value) return true;
  if (
    /\s|\\|%(?:0[0-9a-f]|1[0-9a-f]|7f|9[0-9a-f])/i.test(value) ||
    !/^https?:\/\//i.test(value)
  )
    return false;
  try {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !!url.hostname &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}, "Use an absolute http(s) URL without embedded credentials.");
const optionalEmail = optionalText(254).refine(
  value => !value || z.string().email().safeParse(value).success,
  "Use a valid email address."
);
export const benefitDirectorySchema = z
  .object({
    provider: text(160),
    programme: text(160),
    category: text(80),
    programmeStatus: text(200),
    benefitType: text(200),
    qualification: text(2000),
    ukRelevance: text(1000),
    reviewPoint: text(1000),
    sourceUrl: text(2000),
    sourceQuality: text(500),
    notes: text(2000),
  })
  .strict();
const fields = {
  supplierId: supplierIncentiveSupplierIdSchema.nullable(),
  supplierName: label(160),
  sourceType: z.enum(["supplier", "hotel_group", "external_provider"]),
  offerType: z.enum(["incentive", "agent_rate", "customer_promotion"]),
  title: label(160, true),
  details: text(4000),
  destinations: z
    .array(label(80, true))
    .max(20)
    .transform(values => Array.from(new Set(values))),
  bookingFrom: optionalDate,
  bookingUntil: optionalDate,
  travelFrom: optionalDate,
  travelUntil: optionalDate,
  eligibility: text(2000),
  accessInstructions: text(3000),
  bookingCode: optionalText(160),
  accessUrl: optionalUrl,
  contactName: optionalText(120),
  contactEmail: optionalEmail,
  sustainabilityRating: optionalText(200),
  rateCategory: rateCategorySchema.optional(),
  lastChecked: supplierIncentiveDateSchema.optional(),
  directory: benefitDirectorySchema.optional(),
  status: z.enum(["draft", "published", "archived"]),
};
function validateOffer(
  value: z.infer<ReturnType<typeof baseOffer>>,
  ctx: z.RefinementCtx
) {
  const issue = (path: string, message: string) =>
    ctx.addIssue({ code: "custom", path: [path], message });
  if (value.sourceType === "supplier" && value.supplierId === null)
    issue("supplierId", "Choose an existing supplier.");
  if (value.sourceType === "hotel_group") {
    if (value.supplierId !== null)
      issue(
        "supplierId",
        "Standalone hotel/group entries must not have a supplier ID."
      );
    if (!value.supplierName)
      issue("supplierName", "Enter the hotel/group name.");
    if (value.offerType !== "agent_rate")
      issue(
        "offerType",
        "Standalone hotel/group entries support agent rates only."
      );
  }
  if (value.sourceType === "external_provider") {
    if (value.supplierId !== null)
      issue("supplierId", "External providers must not have a supplier ID.");
    if (!value.supplierName)
      issue("supplierName", "Enter the external provider name.");
    if (!["agent_rate", "incentive"].includes(value.offerType))
      issue(
        "offerType",
        "External providers support agent rates or incentives only."
      );
  }
  if (
    value.bookingFrom &&
    value.bookingUntil &&
    value.bookingFrom > value.bookingUntil
  )
    issue("bookingUntil", "Booking end must not precede booking start.");
  if (
    value.travelFrom &&
    value.travelUntil &&
    value.travelFrom > value.travelUntil
  )
    issue("travelUntil", "Travel end must not precede travel start.");
  if (value.status === "published") {
    for (const key of ["details", "accessInstructions", "eligibility"] as const)
      if (!value[key])
        issue(
          key,
          "Published offers require details, access instructions and eligibility."
        );
  }
}
function baseOffer() {
  return z.object(fields).strict();
}
export const supplierIncentiveInputSchema =
  baseOffer().superRefine(validateOffer);
export type SupplierIncentiveInput = z.infer<
  typeof supplierIncentiveInputSchema
>;
export const supplierOfferAttachmentSchema = z
  .object({
    id: supplierIncentiveIdSchema,
    fileName: supplierOfferFileNameSchema,
    mimeType: supplierOfferMimeTypeSchema,
    fileSize: z.number().int().positive().max(SUPPLIER_OFFER_MAX_FILE_BYTES),
    uploadedAt: z.string().datetime(),
  })
  .strict();
export type SupplierOfferAttachment = z.infer<
  typeof supplierOfferAttachmentSchema
>;
export const supplierIncentiveSchema = baseOffer()
  .extend({
    id: supplierIncentiveIdSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    importSourceKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    attachments: z
      .array(supplierOfferAttachmentSchema)
      .max(SUPPLIER_OFFER_MAX_ATTACHMENTS)
      .optional(),
  })
  .superRefine((value, ctx) => {
    validateOffer(value, ctx);
    if (
      value.attachments &&
      (new Set(value.attachments.map(file => file.id)).size !==
        value.attachments.length ||
        value.attachments.some(
          file =>
            file.uploadedAt < value.createdAt ||
            file.uploadedAt > value.updatedAt
        ))
    )
      ctx.addIssue({
        code: "custom",
        path: ["attachments"],
        message: "Invalid attachment metadata.",
      });
    if (!value.supplierName)
      ctx.addIssue({
        code: "custom",
        path: ["supplierName"],
        message: "A saved offer must have a supplier name.",
      });
    if (value.createdAt > value.updatedAt)
      ctx.addIssue({
        code: "custom",
        path: ["updatedAt"],
        message: "Invalid offer timestamps.",
      });
  });
export type SupplierIncentive = z.infer<typeof supplierIncentiveSchema>;
export const supplierIncentiveActionSchema = z
  .object({
    id: supplierIncentiveIdSchema,
    offerId: supplierIncentiveIdSchema,
    action: z.enum([
      "created",
      "updated",
      "archived",
      "attachment_added",
      "attachment_removed",
    ]),
    actorId: supplierIncentiveSupplierIdSchema,
    at: z.string().datetime(),
  })
  .strict();
export type SupplierIncentiveOverview = {
  revision: number;
  offers: SupplierIncentive[];
  history: z.infer<typeof supplierIncentiveActionSchema>[];
};
export type SupplierIncentiveList = {
  items: SupplierIncentive[];
  total: number;
  page: number;
  totalPages: number;
  suppliers: { key: string; name: string }[];
  destinations: string[];
  categories?: { key: RateCategory; name: string }[];
  asOf: string;
};
export const supplierIncentiveListInputSchema = z
  .object({
    search: label(200).optional(),
    supplierKey: label(200).optional(),
    offerType: z
      .enum(["incentive", "agent_rate", "customer_promotion"])
      .optional(),
    destination: label(80, true).optional(),
    rateCategory: rateCategorySchema.optional(),
    supplierId: supplierIncentiveSupplierIdSchema.optional(),
    availability: z.enum(["all", "live", "upcoming"]).default("all"),
    sortBy: z.enum(["newest", "ending_soon", "supplier"]).default("newest"),
    page: z.number().int().min(1).max(100000).default(1),
    pageSize: z.number().int().min(1).max(50).default(12),
  })
  .strict();
export const supplierIncentiveSaveInputSchema = z
  .object({
    expectedRevision: supplierIncentiveRevisionSchema,
    offerId: supplierIncentiveIdSchema.nullable(),
    offer: supplierIncentiveInputSchema,
  })
  .strict();
export const supplierIncentiveArchiveInputSchema = z
  .object({
    id: supplierIncentiveIdSchema,
    expectedRevision: supplierIncentiveRevisionSchema,
  })
  .strict();
export const supplierOfferRemoveAttachmentInputSchema = z
  .object({
    offerId: supplierIncentiveIdSchema,
    attachmentId: supplierIncentiveIdSchema,
    expectedRevision: supplierIncentiveRevisionSchema,
  })
  .strict();
export function supplierIncentiveLondonDate(at: Date = new Date()): string {
  if (!(at instanceof Date) || !Number.isFinite(at.getTime()))
    throw new Error("Invalid catalogue date.");
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function isSupplierIncentiveActive(
  offer: SupplierIncentive,
  asOf: string
): boolean {
  return (
    offer.status === "published" &&
    (!offer.bookingFrom || offer.bookingFrom <= asOf) &&
    (!offer.bookingUntil || offer.bookingUntil >= asOf)
  );
}
/** Awareness includes upcoming offers; this does not make their booking window active. */
export function isSupplierIncentiveVisible(
  offer: SupplierIncentive,
  asOf: string
): boolean {
  return (
    offer.status === "published" &&
    (!offer.bookingUntil || offer.bookingUntil >= asOf)
  );
}
export function supplierIncentiveSupplierKey(
  offer: Pick<SupplierIncentive, "sourceType" | "supplierId" | "supplierName">
): string {
  return offer.sourceType === "supplier"
    ? `supplier:${offer.supplierId}`
    : `${offer.sourceType}:${offer.supplierName}`;
}
/** The server supplies only offers whose linked suppliers are freshly active. No history enters this projection. */
export function buildSupplierIncentiveList(
  offers: SupplierIncentive[],
  raw: unknown = {},
  at: Date = new Date()
): SupplierIncentiveList {
  const input = supplierIncentiveListInputSchema.parse(raw);
  const asOf = supplierIncentiveLondonDate(at);
  const visible = offers.filter(offer =>
    isSupplierIncentiveVisible(offer, asOf)
  );
  const names = new Map(
    visible.map(offer => [
      supplierIncentiveSupplierKey(offer),
      offer.supplierName,
    ])
  );
  const suppliers = Array.from(names, ([key, name]) => ({ key, name })).sort(
    (a, b) => compare(a.name, b.name) || compare(a.key, b.key)
  );
  const destinations = Array.from(
    new Set(visible.flatMap(offer => offer.destinations))
  ).sort(compare);
  const search = input.search?.toLocaleLowerCase("en-GB");
  const filtered = visible
    .filter(
      offer =>
        (!input.supplierKey ||
          supplierIncentiveSupplierKey(offer) === input.supplierKey) &&
        (!input.supplierId || offer.supplierId === input.supplierId) &&
        (!input.offerType || offer.offerType === input.offerType) &&
        (!input.rateCategory || offer.rateCategory === input.rateCategory) &&
        (!input.destination ||
          offer.destinations.includes(input.destination)) &&
        (input.availability === "all" ||
          (input.availability === "live"
            ? isSupplierIncentiveActive(offer, asOf)
            : !!offer.bookingFrom && offer.bookingFrom > asOf)) &&
        (!search ||
          [
            offer.title,
            offer.supplierName,
            offer.details,
            offer.eligibility,
            ...(offer.directory ? Object.values(offer.directory) : []),
            ...offer.destinations,
          ]
            .join(" ")
            .toLocaleLowerCase("en-GB")
            .includes(search))
    )
    .sort(
      (a, b) =>
        (input.sortBy === "newest"
          ? Date.parse(b.createdAt) - Date.parse(a.createdAt)
          : input.sortBy === "ending_soon"
            ? compare(
                a.bookingUntil ?? "9999-12-31",
                b.bookingUntil ?? "9999-12-31"
              )
            : 0) ||
        compare(a.supplierName, b.supplierName) ||
        compare(a.title, b.title) ||
        compare(a.id, b.id)
    );
  const totalPages = Math.ceil(filtered.length / input.pageSize);
  return {
    items: filtered
      .slice((input.page - 1) * input.pageSize, input.page * input.pageSize)
      .map(offer => ({
        ...offer,
        destinations: [...offer.destinations],
        bookingCode: null,
      })),
    total: filtered.length,
    page: input.page,
    totalPages,
    suppliers,
    destinations,
    categories: Array.from(
      new Set(
        visible.flatMap(offer =>
          offer.rateCategory ? [offer.rateCategory] : []
        )
      )
    )
      .map(key => ({ key, name: RATE_CATEGORY_LABELS[key] }))
      .sort((a, b) => compare(a.name, b.name)),
    asOf,
  };
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
