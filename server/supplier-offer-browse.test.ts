import { describe, expect, it } from "vitest";
import {
  buildSupplierIncentiveList,
  isSupplierIncentiveActive,
  supplierIncentiveListInputSchema,
  supplierIncentiveSchema,
  type SupplierIncentive,
} from "../shared/supplier-incentives";

const at = new Date("2026-12-30T12:00:00.000Z");
const id = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const saved = (index: number, overrides: Partial<SupplierIncentive> = {}) =>
  supplierIncentiveSchema.parse({
    id: id(index),
    supplierId: null,
    supplierName: "Synthetic Provider",
    sourceType: "external_provider",
    offerType: "agent_rate",
    title: "Synthetic offer",
    details: "Saved benefit details",
    destinations: ["France"],
    bookingFrom: null,
    bookingUntil: null,
    travelFrom: null,
    travelUntil: null,
    eligibility: "Independent travel agents",
    accessInstructions:
      "Use the saved booking link under existing permissions.",
    bookingCode: "PRIVATE-OFFER-CODE",
    accessUrl: "https://example.test/offer",
    contactName: null,
    contactEmail: null,
    sustainabilityRating: null,
    status: "published",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-30T10:00:00.000Z",
    ...overrides,
  });
const ids = (items: SupplierIncentive[]) => items.map(offer => offer.id);
const browse = (offers: SupplierIncentive[], input: unknown = {}) =>
  buildSupplierIncentiveList(offers, input, at);

describe("actual supplier offer browse builder", () => {
  it("defaults the strict input schema to all availability and newest ordering", () => {
    expect(supplierIncentiveListInputSchema.parse({})).toEqual({
      availability: "all",
      sortBy: "newest",
      page: 1,
      pageSize: 12,
    });
    for (const availability of ["all", "live", "upcoming"])
      for (const sortBy of ["newest", "ending_soon", "supplier"])
        expect(
          supplierIncentiveListInputSchema.parse({ availability, sortBy })
        ).toMatchObject({ availability, sortBy });
  });

  it("orders the whole catalogue newest first before slicing every page", () => {
    const offers = Array.from({ length: 18 }, (_, index) =>
      saved(index + 1, {
        createdAt: `2026-12-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`,
      })
    );
    const pages = [1, 2, 3, 4].map(page =>
      browse(offers, { page, pageSize: 5 })
    );
    expect(ids(pages.flatMap(page => page.items))).toEqual(
      offers.map(offer => offer.id).reverse()
    );
    expect(ids(pages[1].items)).toEqual([13, 12, 11, 10, 9].map(id));
    expect(pages[3]).toMatchObject({ total: 18, totalPages: 4, page: 4 });
    expect(pages[3].items).toHaveLength(3);
  });

  it("compares mixed timestamp precision chronologically and ties equal instants by supplier/title/ID", () => {
    const offers = [
      saved(1, { createdAt: "2026-12-01T10:00:00Z", supplierName: "Zulu" }),
      saved(2, { createdAt: "2026-12-01T10:00:00.001Z", supplierName: "Zulu" }),
      saved(4, {
        createdAt: "2026-12-01T10:00:00.000Z",
        supplierName: "Alpha",
        title: "A",
      }),
      saved(3, {
        createdAt: "2026-12-01T10:00:00Z",
        supplierName: "Alpha",
        title: "A",
      }),
      saved(5, {
        createdAt: "2026-12-01T10:00:00.000Z",
        supplierName: "Alpha",
        title: "B",
      }),
    ];
    expect(ids(browse(offers).items)).toEqual([2, 3, 4, 5, 1].map(id));
    expect(ids(browse([...offers].reverse()).items)).toEqual(
      [2, 3, 4, 5, 1].map(id)
    );
  });

  it("does not promote an old offer after an edit changes updatedAt", () => {
    const old = saved(1);
    const recent = saved(2, {
      createdAt: "2026-12-20T10:00:00.000Z",
      updatedAt: "2026-12-20T10:00:00.000Z",
    });
    const before = browse([old, recent]);
    const edited = {
      ...old,
      title: "Edited old benefit",
      updatedAt: at.toISOString(),
    };
    expect(ids(browse([edited, recent]).items)).toEqual(ids(before.items));
    expect(ids(before.items)).toEqual([recent.id, old.id]);
  });

  it("breaks equal creation timestamps by supplier, title, then ID deterministically", () => {
    const offers = [
      saved(1, { supplierName: "Zulu", title: "A" }),
      saved(4, { supplierName: "Alpha", title: "A" }),
      saved(2, { supplierName: "Alpha", title: "B" }),
      saved(3, { supplierName: "Alpha", title: "A" }),
    ];
    const expected = [3, 4, 2, 1].map(id);
    expect(ids(browse(offers).items)).toEqual(expected);
    expect(ids(browse([...offers].reverse()).items)).toEqual(expected);
  });

  it("keeps ongoing, live and future published offers in default all availability", () => {
    const offers = [
      saved(1),
      saved(2, { bookingFrom: "2026-12-30", bookingUntil: "2026-12-30" }),
      saved(3, { bookingFrom: "2027-01-01" }),
    ];
    expect(browse(offers)).toEqual(
      browse(offers, { availability: "all", sortBy: "newest" })
    );
    expect(ids(browse(offers).items)).toEqual([1, 2, 3].map(id));
  });

  it("uses inclusive booking start and end dates for live, including unbounded offers", () => {
    const offers = [
      saved(1),
      saved(2, { bookingFrom: "2026-12-30" }),
      saved(3, { bookingUntil: "2026-12-30" }),
      saved(4, { bookingFrom: "2026-12-30", bookingUntil: "2026-12-30" }),
      saved(5, { bookingUntil: "2026-12-29" }),
      saved(6, { bookingFrom: "2026-12-31" }),
    ];
    const result = browse(offers, { availability: "live" });
    expect(ids(result.items)).toEqual([1, 2, 3, 4].map(id));
    expect(result.total).toBe(4);
    expect(
      result.items.every(offer => isSupplierIncentiveActive(offer, result.asOf))
    ).toBe(true);
  });

  it("requires bookingFrom strictly after asOf for upcoming and ignores travel dates", () => {
    const offers = [
      saved(1, { bookingFrom: "2026-12-31" }),
      saved(2, { bookingFrom: "2027-01-01", bookingUntil: "2027-01-02" }),
      saved(3, { bookingFrom: "2026-12-30" }),
      saved(4, { travelFrom: "2027-06-01" }),
      saved(5, { bookingFrom: "2026-12-31", travelUntil: "2026-12-01" }),
    ];
    const result = browse(offers, { availability: "upcoming" });
    expect(ids(result.items)).toEqual([1, 2, 5].map(id));
    expect(
      result.items.every(
        offer => !isSupplierIncentiveActive(offer, result.asOf)
      )
    ).toBe(true);
  });

  it("switches upcoming to live and expires yesterday at the same London BST midnight", () => {
    const offers = [
      saved(1, { bookingFrom: "2026-07-01" }),
      saved(2, { bookingUntil: "2026-06-30" }),
    ];
    const before = new Date("2026-06-30T22:59:59.999Z");
    const after = new Date("2026-06-30T23:00:00.000Z");
    expect(
      ids(
        buildSupplierIncentiveList(offers, { availability: "upcoming" }, before)
          .items
      )
    ).toEqual([id(1)]);
    expect(
      ids(
        buildSupplierIncentiveList(offers, { availability: "live" }, before)
          .items
      )
    ).toEqual([id(2)]);
    const live = buildSupplierIncentiveList(
      offers,
      { availability: "live" },
      after
    );
    expect(live).toMatchObject({ asOf: "2026-07-01", total: 1 });
    expect(ids(live.items)).toEqual([id(1)]);
    expect(
      buildSupplierIncentiveList(offers, { availability: "upcoming" }, after)
        .total
    ).toBe(0);
  });

  it.each(["all", "live", "upcoming"])(
    "never leaks draft, archived or expired records into %s items, counts or facets",
    availability => {
      const offers = [
        saved(1),
        saved(2, { bookingFrom: "2026-12-31" }),
        saved(3, {
          status: "draft",
          bookingFrom: "2026-12-31",
          supplierName: "Hidden draft",
          destinations: ["Hidden draft"],
          rateCategory: "rail",
        }),
        saved(4, {
          status: "archived",
          supplierName: "Hidden archive",
          destinations: ["Hidden archive"],
          rateCategory: "ferries",
        }),
        saved(5, {
          bookingUntil: "2026-12-29",
          supplierName: "Hidden expiry",
          destinations: ["Hidden expiry"],
          rateCategory: "car_hire",
        }),
      ];
      const result = browse(offers, { availability });
      expect(ids(result.items)).toEqual(
        (availability === "all"
          ? [1, 2]
          : availability === "live"
            ? [1]
            : [2]
        ).map(id)
      );
      expect(result.total).toBe(availability === "all" ? 2 : 1);
      expect(result.suppliers).toEqual([
        {
          key: "external_provider:Synthetic Provider",
          name: "Synthetic Provider",
        },
      ]);
      expect(result.destinations).toEqual(["France"]);
      expect(result.categories).toEqual([]);
    }
  );

  it("ANDs availability with every existing filter before ordering and pagination", () => {
    const matching = {
      sourceType: "supplier" as const,
      supplierId: 10,
      supplierName: "Linked Supplier",
      offerType: "incentive" as const,
      rateCategory: "travel_programmes" as const,
      destinations: ["Italy"],
      bookingFrom: "2026-12-31",
      details: "Distinctive matching benefit",
    };
    const offers = [
      ...Array.from({ length: 15 }, (_, index) =>
        saved(index + 1, {
          ...matching,
          createdAt: `2026-12-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`,
        })
      ),
      saved(20, { ...matching, supplierId: 11 }),
      saved(21, { ...matching, offerType: "agent_rate" }),
      saved(22, { ...matching, rateCategory: "hotels" }),
      saved(23, { ...matching, destinations: ["Spain"] }),
      saved(24, { ...matching, bookingFrom: "2026-12-30" }),
      saved(25, { ...matching, details: "Different benefit" }),
    ];
    const filters = {
      availability: "upcoming",
      supplierKey: "supplier:10",
      supplierId: 10,
      offerType: "incentive",
      rateCategory: "travel_programmes",
      destination: "Italy",
      search: "DISTINCTIVE",
      page: 2,
      pageSize: 12,
    };
    const result = browse(offers, filters);
    expect(result).toMatchObject({ total: 15, totalPages: 2 });
    expect(ids(result.items)).toEqual([3, 2, 1].map(id));
    expect(
      browse(offers, { ...filters, supplierKey: "supplier:11" }).total
    ).toBe(0);
    expect(browse(offers, { ...filters, page: 3 }).items).toEqual([]);
  });

  it("keeps all-visible supplier, destination and category facets despite filters and empty pages", () => {
    const offers = [
      saved(1, {
        supplierName: "Zulu",
        destinations: ["Italy"],
        rateCategory: "rail",
      }),
      saved(2, {
        supplierName: "Alpha",
        destinations: ["France", "Italy"],
        rateCategory: "hotels",
        bookingFrom: "2026-12-31",
      }),
    ];
    const all = browse(offers);
    expect(all.suppliers.map(supplier => supplier.name)).toEqual([
      "Alpha",
      "Zulu",
    ]);
    expect(all.destinations).toEqual(["France", "Italy"]);
    expect(all.categories).toEqual([
      { key: "hotels", name: "Hotels" },
      { key: "rail", name: "Rail" },
    ]);
    for (const availability of ["all", "live", "upcoming"])
      for (const sortBy of ["newest", "ending_soon", "supplier"]) {
        const filtered = browse(offers, {
          availability,
          sortBy,
          search: "no match",
          page: 9,
        });
        expect(filtered).toMatchObject({ items: [], total: 0, totalPages: 0 });
        expect(filtered.suppliers).toEqual(all.suppliers);
        expect(filtered.destinations).toEqual(all.destinations);
        expect(filtered.categories).toEqual(all.categories);
      }
  });

  it("retains deadline-first ending-soon order with ongoing last and existing stable ties", () => {
    const offers = [
      saved(1, { supplierName: "Alpha", title: "A" }),
      saved(2, { bookingUntil: "2027-01-02", supplierName: "Alpha" }),
      saved(3, { bookingUntil: "2027-01-01", supplierName: "Zulu" }),
      saved(4, {
        bookingUntil: "2027-01-01",
        supplierName: "Alpha",
        title: "B",
      }),
      saved(6, {
        bookingUntil: "2027-01-01",
        supplierName: "Alpha",
        title: "A",
      }),
      saved(5, {
        bookingUntil: "2027-01-01",
        supplierName: "Alpha",
        title: "A",
      }),
    ];
    const result = browse(offers, {
      sortBy: "ending_soon",
      pageSize: 3,
      page: 1,
    });
    expect(ids(result.items)).toEqual([5, 6, 4].map(id));
    expect(
      ids(browse(offers, { sortBy: "ending_soon", pageSize: 3, page: 2 }).items)
    ).toEqual([3, 2, 1].map(id));
  });

  it("sorts supplier A–Z by supplier/title/ID rather than deadlines or timestamps", () => {
    const offers = [
      saved(1, {
        supplierName: "Zulu",
        bookingUntil: "2026-12-30",
        createdAt: "2026-12-30T10:00:00.000Z",
      }),
      saved(2, { supplierName: "Alpha", title: "Z" }),
      saved(4, {
        supplierName: "Alpha",
        title: "A",
        bookingUntil: "2027-01-01",
      }),
      saved(3, { supplierName: "Alpha", title: "A" }),
    ];
    const expected = [3, 4, 2, 1].map(id);
    expect(ids(browse(offers, { sortBy: "supplier" }).items)).toEqual(expected);
    expect(
      ids(browse([...offers].reverse(), { sortBy: "supplier" }).items)
    ).toEqual(expected);
  });

  it("rejects invalid availability and ordering values rather than silently falling back", () => {
    for (const invalid of [
      { availability: "active" },
      { availability: "ALL" },
      { availability: "" },
      { availability: null },
      { availability: ["live"] },
      { sortBy: "updatedAt" },
      { sortBy: "NEWEST" },
      { sortBy: "" },
      { sortBy: null },
      { sortBy: 1 },
      { availability: "all", sortBy: "newest", unexpected: true },
    ]) {
      expect(supplierIncentiveListInputSchema.safeParse(invalid).success).toBe(
        false
      );
      expect(() => browse([saved(1)], invalid)).toThrow();
    }
  });

  it("never mutates frozen inputs and always redacts booking codes in every browse mode", () => {
    const offers = [saved(2), saved(1, { bookingFrom: "2026-12-31" })];
    const snapshot = structuredClone(offers);
    for (const offer of offers) {
      Object.freeze(offer.destinations);
      Object.freeze(offer);
    }
    Object.freeze(offers);
    for (const availability of ["all", "live", "upcoming"])
      for (const sortBy of ["newest", "ending_soon", "supplier"]) {
        const raw = Object.freeze({ availability, sortBy });
        const result = browse(offers, raw);
        expect(result.items.length).toBeGreaterThan(0);
        for (const offer of result.items) {
          expect(offer.bookingCode).toBeNull();
          offer.destinations.push("Projection-only change");
        }
      }
    expect(offers).toEqual(snapshot);
    expect(
      offers.every(offer => offer.bookingCode === "PRIVATE-OFFER-CODE")
    ).toBe(true);
  });
});
