import { describe, expect, it } from "vitest";
import {
  OFFER_TYPE_LABELS,
  buildSupplierIncentiveList,
  isSupplierIncentiveActive,
  isSupplierIncentiveVisible,
  supplierIncentiveInputSchema,
  supplierIncentiveLondonDate,
  supplierIncentiveSchema,
} from "./supplier-incentives";

const input = (overrides: Record<string, unknown> = {}) => ({
  supplierId: null,
  supplierName: "Synthetic Hotel Group",
  sourceType: "hotel_group",
  offerType: "agent_rate",
  title: "Synthetic rate",
  details: "Offer details",
  destinations: ["France"],
  bookingFrom: null,
  bookingUntil: null,
  travelFrom: null,
  travelUntil: null,
  eligibility: "Independent agents",
  accessInstructions:
    "Register using the published link; existing access controls apply.",
  bookingCode: "OFFER-CODE",
  accessUrl: "https://example.test/rate",
  contactName: null,
  contactEmail: null,
  sustainabilityRating: null,
  status: "published",
  ...overrides,
});
const saved = (index = 1, overrides: Record<string, unknown> = {}) =>
  supplierIncentiveSchema.parse({
    ...input(),
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  });

describe("supplier incentive shared model", () => {
  it("retains exact public labels and normalizes empty optional values without inventing sustainability", () => {
    const result = supplierIncentiveInputSchema.parse(
      input({
        bookingUntil: "",
        sustainabilityRating: "",
        bookingCode: " ",
        contactEmail: "",
        destinations: ["France", "France"],
      })
    );
    expect(result).toMatchObject({
      sustainabilityRating: null,
      bookingCode: null,
      contactEmail: null,
      bookingUntil: null,
      destinations: ["France"],
    });
    expect(OFFER_TYPE_LABELS).toEqual({
      incentive: "Incentive",
      agent_rate: "Agent rate",
      customer_promotion: "Customer promotion",
    });
  });
  it.each(["2026-02-29", "2027-04-31", "2026-1-02", "0000-01-01", "not-date"])(
    "rejects invalid calendar date %s",
    date => {
      expect(
        supplierIncentiveInputSchema.safeParse(input({ bookingFrom: date }))
          .success
      ).toBe(false);
    }
  );
  it("validates both independent date ranges without requiring booking expiry after travel", () => {
    expect(
      supplierIncentiveInputSchema.safeParse(
        input({ bookingFrom: "2026-12-23", bookingUntil: "2026-12-22" })
      ).success
    ).toBe(false);
    expect(
      supplierIncentiveInputSchema.safeParse(
        input({ travelFrom: "2027-12-23", travelUntil: "2027-12-22" })
      ).success
    ).toBe(false);
    expect(
      supplierIncentiveInputSchema.safeParse(
        input({ bookingUntil: "2026-12-23", travelFrom: "2027-01-01" })
      ).success
    ).toBe(true);
  });
  it.each([
    "javascript:alert(1)",
    "//example.test",
    "https://user:pass@example.test",
    "https://example.test/\nscript",
    "https://example.test/%0aheader",
    "https:\\example.test",
    "ftp://example.test",
  ])("rejects unsafe URL %s", url => {
    expect(
      supplierIncentiveInputSchema.safeParse(input({ accessUrl: url })).success
    ).toBe(false);
  });
  it.each([
    { contactEmail: "invalid-address" },
    { title: "<script>" },
    { title: "abc\u0000" },
    { title: "abc\u202e" },
    { details: "a".repeat(4001) },
    { accessInstructions: "a".repeat(3001) },
    { eligibility: "a".repeat(2001) },
    { destinations: Array(21).fill("France") },
    { destinations: ["a".repeat(81)] },
    { supplierId: 0, sourceType: "supplier" },
    { supplierId: null, sourceType: "supplier" },
    { supplierId: 1 },
    { supplierName: " " },
    { offerType: "incentive" },
    { actorId: 999 },
    { status: "unknown" },
  ])("rejects malformed or overbounded inputs %j", overrides => {
    expect(
      supplierIncentiveInputSchema.safeParse(input(overrides)).success
    ).toBe(false);
  });
  it("allows unfinished drafts but requires published details, instructions and eligibility", () => {
    const empty = { details: "", accessInstructions: "", eligibility: "" };
    expect(
      supplierIncentiveInputSchema.safeParse(
        input({ ...empty, status: "draft" })
      ).success
    ).toBe(true);
    expect(supplierIncentiveInputSchema.safeParse(input(empty)).success).toBe(
      false
    );
    expect(
      supplierIncentiveInputSchema.safeParse(
        input({
          sourceType: "supplier",
          supplierId: 2,
          supplierName: "",
          status: "draft",
        })
      ).success
    ).toBe(true);
  });
  it("uses inclusive London booking dates including BST rollover and ignores travel availability", () => {
    expect(supplierIncentiveLondonDate(new Date("2026-06-30T23:30:00Z"))).toBe(
      "2026-07-01"
    );
    expect(supplierIncentiveLondonDate(new Date("2026-12-23T23:30:00Z"))).toBe(
      "2026-12-23"
    );
    const offers = [
      saved(1, {
        bookingFrom: "2026-12-23",
        bookingUntil: "2026-12-23",
        travelUntil: "2026-12-01",
      }),
      saved(2, { bookingFrom: "2026-12-24", destinations: ["Upcoming"] }),
      saved(3, {
        bookingUntil: "2026-12-22",
        destinations: ["Hidden expired"],
      }),
      saved(4, { status: "draft", destinations: ["Hidden draft"] }),
      saved(5, { status: "archived", destinations: ["Hidden archive"] }),
    ];
    const result = buildSupplierIncentiveList(
      offers,
      {},
      new Date("2026-12-23T12:00:00Z")
    );
    expect(result.items.map(offer => offer.id)).toEqual([
      offers[0].id,
      offers[1].id,
    ]);
    expect(result.destinations).toEqual(["France", "Upcoming"]);
    expect(result.items[0].bookingCode).toBeNull();
    expect(offers[0].bookingCode).toBe("OFFER-CODE");
  });
  it.each([
    ["ongoing", {}, true, true],
    [
      "current",
      { bookingFrom: "2026-12-22", bookingUntil: "2026-12-24" },
      true,
      true,
    ],
    ["starts today", { bookingFrom: "2026-12-23" }, true, true],
    ["ends today", { bookingUntil: "2026-12-23" }, true, true],
    [
      "upcoming",
      { bookingFrom: "2026-12-24", bookingUntil: "2027-01-01" },
      true,
      false,
    ],
    ["upcoming ongoing", { bookingFrom: "2026-12-24" }, true, false],
    ["expired", { bookingUntil: "2026-12-22" }, false, false],
    ["draft", { status: "draft", bookingFrom: "2026-12-24" }, false, false],
    [
      "archived",
      { status: "archived", bookingFrom: "2026-12-24" },
      false,
      false,
    ],
  ] as const)(
    "keeps %s visibility separate from current booking-window activity",
    (_name, overrides, visible, active) => {
      const offer = saved(1, overrides);
      expect(isSupplierIncentiveVisible(offer, "2026-12-23")).toBe(visible);
      expect(isSupplierIncentiveActive(offer, "2026-12-23")).toBe(active);
    }
  );
  it("uses UK calendar expiry inclusively through BST midnight without changing saved dates", () => {
    const offer = saved(1, { bookingUntil: "2026-06-30" });
    const before = buildSupplierIncentiveList(
      [offer],
      {},
      new Date("2026-06-30T22:59:59Z")
    );
    const after = buildSupplierIncentiveList(
      [offer],
      {},
      new Date("2026-06-30T23:00:00Z")
    );
    expect(before.asOf).toBe("2026-06-30");
    expect(before.total).toBe(1);
    expect(before.items[0].bookingUntil).toBe("2026-06-30");
    expect(after).toMatchObject({
      asOf: "2026-07-01",
      items: [],
      total: 0,
      suppliers: [],
      destinations: [],
    });
    expect(offer.bookingUntil).toBe("2026-06-30");
  });
  it("includes current and upcoming offers in complete counts, choices, filters and later pages", () => {
    const offers = Array.from({ length: 30 }, (_, i) =>
      saved(i + 1, {
        title: `Rate ${String(i).padStart(2, "0")}`,
        supplierName: i % 2 ? "Upcoming Group" : "Current Group",
        bookingFrom: i % 2 ? "2026-12-24" : "2026-12-22",
        destinations: [i % 2 ? "Italy" : "France"],
      })
    );
    const at = new Date("2026-12-23T12:00:00Z");
    const catalogue = buildSupplierIncentiveList(offers, { page: 3 }, at);
    expect(catalogue).toMatchObject({ total: 30, totalPages: 3 });
    expect(catalogue.items).toHaveLength(6);
    const filtered = buildSupplierIncentiveList(
      offers,
      {
        search: "Rate",
        supplierKey: "hotel_group:Upcoming Group",
        destination: "Italy",
        page: 2,
      },
      at
    );
    expect(filtered).toMatchObject({ total: 15, totalPages: 2 });
    expect(filtered.items).toHaveLength(3);
    expect(
      filtered.items.every(
        offer =>
          isSupplierIncentiveVisible(offer, filtered.asOf) &&
          !isSupplierIncentiveActive(offer, filtered.asOf) &&
          offer.bookingCode === null
      )
    ).toBe(true);
    expect(filtered.suppliers).toEqual(catalogue.suppliers);
    expect(filtered.destinations).toEqual(["France", "Italy"]);
  });
  it("filters the complete active catalogue before pagination while choices stay unfiltered", () => {
    const offers = Array.from({ length: 30 }, (_, i) =>
      saved(i + 1, {
        title: `Rate ${String(i).padStart(2, "0")}`,
        supplierName: i % 2 ? "Hotel B" : "Hotel A",
        destinations: [i % 2 ? "Italy" : "France"],
      })
    );
    const result = buildSupplierIncentiveList(
      offers,
      { search: "Rate", destination: "Italy", page: 2, pageSize: 12 },
      new Date("2026-12-23T12:00:00Z")
    );
    expect(result.total).toBe(15);
    expect(result.totalPages).toBe(2);
    expect(result.items).toHaveLength(3);
    expect(result.suppliers.map(value => value.name)).toEqual([
      "Hotel A",
      "Hotel B",
    ]);
    expect(result.destinations).toEqual(["France", "Italy"]);
    expect(
      buildSupplierIncentiveList(offers, { supplierKey: "hotel_group:Hotel A" })
        .total
    ).toBe(15);
    expect(buildSupplierIncentiveList(offers, { page: 99 }).items).toEqual([]);
    expect(() =>
      buildSupplierIncentiveList(offers, { pageSize: 51 })
    ).toThrow();
  });
  it("sorts nearest expiry first, ongoing last, followed by supplier/title/id", () => {
    const offers = [
      saved(1, { title: "B" }),
      saved(2, { title: "Z", bookingUntil: "2027-01-01" }),
      saved(3, { title: "A" }),
      saved(4, { title: "A", bookingUntil: "2027-01-01" }),
    ];
    expect(
      buildSupplierIncentiveList(
        offers,
        { sortBy: "ending_soon" },
        new Date("2026-12-23")
      ).items.map(offer => offer.id)
    ).toEqual([offers[3].id, offers[1].id, offers[2].id, offers[0].id]);
  });
});
