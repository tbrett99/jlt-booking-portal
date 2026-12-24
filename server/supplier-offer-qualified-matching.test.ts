import { describe, expect, it, vi } from "vitest";
import {
  prepareAgentRateRows,
  readAgentRateMatchingSuppliers,
} from "./agent-rates-import";
import { SUPPLIED_BENEFIT_ROWS } from "./agent-benefits-supplied";
import {
  createSupplierOfferMatcher,
  projectImportedSupplierOffers,
} from "./supplier-offer-matching";
import {
  supplierIncentiveSchema,
  type SupplierIncentive,
} from "../shared/supplier-incentives";
import type { AgentRateMatchingSupplier } from "../shared/agent-rates-import";

vi.mock("mysql2/promise", () => ({
  default: {
    createPool: () => {
      throw new Error("No real database permitted");
    },
    createConnection: () => {
      throw new Error("No real database permitted");
    },
  },
}));

const verified = [
  { canonical: "G Adventures (Sherpa)", provider: "G Adventures", id: 519 },
  { canonical: "Virgin Voyages (Aviate)", provider: "Virgin Voyages", id: 436 },
];
const supplier = (
  name: string,
  id = 519,
  website: string | null = null
): AgentRateMatchingSupplier => ({ id, name, website });
const source = (provider = "G Adventures") =>
  structuredClone(SUPPLIED_BENEFIT_ROWS.find(row => row.company === provider)!);
const saved = (
  provider = "G Adventures",
  changes: Partial<SupplierIncentive> = {}
): SupplierIncentive => {
  const prepared = prepareAgentRateRows([source(provider)], [], []).rows[0];
  return supplierIncentiveSchema.parse({
    ...prepared.offer,
    id: "950126fa-f501-4227-9e00-6392e3b84703",
    importSourceKey: prepared.sourceKey,
    status: "published",
    bookingCode: "SAVED-CODE",
    bookingFrom: null,
    bookingUntil: null,
    travelFrom: "2027-01-01",
    travelUntil: "2027-12-31",
    createdAt: "2026-12-23T12:00:00.000Z",
    updatedAt: "2026-12-23T12:00:00.000Z",
    attachments: [
      {
        id: "00000000-0000-4000-8000-000000000002",
        fileName: "saved-flyer.png",
        mimeType: "image/png",
        fileSize: 99,
        uploadedAt: "2026-12-23T12:00:00.000Z",
      },
    ],
    ...changes,
  });
};

// These are the two full directory labels verified in Portal on 24 December 2026.
describe("verified qualified supplier identities", () => {
  it.each(verified)(
    "prepares the supplied $provider programme for actual $canonical without changing content or source key",
    ({ canonical, provider, id }) => {
      const original = source(provider);
      const directory = [supplier(canonical, id)];
      const before = structuredClone({ original, directory });
      const unlinked = prepareAgentRateRows([original], [], []).rows[0];
      const linked = prepareAgentRateRows([original], directory, []).rows[0];
      expect(linked.offer).toEqual({
        ...unlinked.offer,
        supplierId: id,
        supplierName: canonical,
        sourceType: "supplier",
      });
      expect(linked.sourceKey).toBe(unlinked.sourceKey);
      expect(linked.offer.directory?.provider).toBe(provider);
      expect(linked.offer.status).toBe("draft");
      expect({ original, directory }).toEqual(before);
    }
  );

  it.each(verified)(
    "projects the saved published $provider import to $canonical with every non-identity field preserved",
    ({ canonical, provider, id }) => {
      const offer = saved(provider, { supplierName: "Edited programme label" });
      const directory = [supplier(canonical, id)];
      const before = structuredClone({ offer, directory });
      const [projected] = projectImportedSupplierOffers(
        [offer],
        createSupplierOfferMatcher(directory)
      );
      expect(projected).toEqual({
        ...offer,
        supplierId: id,
        supplierName: canonical,
        sourceType: "supplier",
      });
      expect(projected.directory).toBe(offer.directory);
      expect(projected.attachments).toBe(offer.attachments);
      expect({ offer, directory }).toEqual(before);
    }
  );

  it.each(["G. ÁDVENTURES (SHERPA)", "g-adventures(sherpa)"])(
    "uses the current full-name normalization for verified table keys: %s",
    canonical => {
      const record = supplier(canonical, 901);
      const match = createSupplierOfferMatcher([record]);
      expect(match("G Adventures")).toBe(record);
      expect(match("g. adventures (sherpa)")).toBe(record);
    }
  );

  it.each(verified)(
    "derives $provider identity from current supplied IDs, not the Portal evidence ID",
    ({ canonical, provider }) => {
      const record = supplier(canonical, 123456);
      const match = createSupplierOfferMatcher([record]);
      expect(match(provider)).toBe(record);
      expect(match(canonical)).toBe(record);
    }
  );

  it.each(verified)(
    "retains ordinary direct full-name matching for $provider without requiring a qualified record",
    ({ provider }) => {
      const record = supplier(provider, 42);
      expect(createSupplierOfferMatcher([record])(provider)).toBe(record);
    }
  );
});

describe("one collision-aware full-name and verified-provider map", () => {
  it.each(verified)(
    "never prefers the direct $provider key over the verified $canonical key in either order",
    ({ canonical, provider, id }) => {
      const qualified = supplier(canonical, id);
      const direct = supplier(provider, id + 1);
      for (const directory of [
        [qualified, direct],
        [direct, qualified],
      ]) {
        const match = createSupplierOfferMatcher(directory);
        expect(match(provider)).toBeNull();
        expect(match(provider.toUpperCase().replaceAll(" ", "."))).toBeNull();
        expect(match(canonical)).toBe(qualified);
        const offer = saved(provider);
        expect(projectImportedSupplierOffers([offer], match)[0]).toBe(offer);
        expect(
          prepareAgentRateRows([source(provider)], directory, []).rows[0].offer
            .supplierId
        ).toBeNull();
      }
    }
  );

  it("keeps both full-name and verified keys ambiguous for duplicate normalized canonical labels, independent of order", () => {
    const records = [
      supplier("G Adventures (Sherpa)", 519),
      supplier("g-adventures (sherpa)", 520),
      supplier("Unrelated", 521),
    ];
    for (const directory of [records, [...records].reverse()]) {
      const match = createSupplierOfferMatcher(directory);
      expect(match("G Adventures")).toBeNull();
      expect(match("G Adventures (Sherpa)")).toBeNull();
      expect(match("Unrelated")).toEqual(records[2]);
    }
  });

  it("cannot revive a collision when a third matching record arrives", () => {
    const records = [
      supplier("G Adventures", 11),
      supplier("G Adventures (Sherpa)", 12),
      supplier("G.ADVENTURES", 13),
    ];
    for (const directory of [records, [...records].reverse()]) {
      expect(createSupplierOfferMatcher(directory)("G Adventures")).toBeNull();
    }
  });

  it("does not collide a single supplier with its own canonical key", () => {
    const record = supplier("G Adventures (Sherpa)");
    const match = createSupplierOfferMatcher([record]);
    expect(match(record.name)).toBe(record);
    expect(match("G Adventures")).toBe(record);
  });
});

describe("unapproved names and authoritative saved choices remain unchanged", () => {
  it.each([
    ["G Adventures (Other)", "G Adventures"],
    ["Virgin Voyages (Other)", "Virgin Voyages"],
    ["G Adventures (Sherpa) Ltd", "G Adventures"],
    ["Virgin Voyages (Aviate) Limited", "Virgin Voyages"],
    ["G Adventures Travel", "G Adventures"],
    ["G Adventures (Sherpa)", "G Adventures Ltd"],
    ["G Adventures (Sherpa)", "G Adventures [Other Brands]"],
    ["G Adventures (Sherpa)", "Sherpa"],
    ["Virgin Voyages (Aviate)", "Aviate"],
    ["Intrepid (Sherpa)", "Intrepid"],
    ["G Adventures (Sherpa)", "Adventures"],
    ["G Adventures (Sherpa)", ""],
  ])("does not infer %s -> %s", (canonical, provider) => {
    const record = supplier(canonical, 519, "https://sherpa.gadventures.com/");
    expect(createSupplierOfferMatcher([record])(provider)).toBeNull();
    expect(createSupplierOfferMatcher([record])(canonical)).toBe(record);
  });

  it("never uses a shared website/domain as matching authority", () => {
    const original = source();
    const directory = [
      supplier("Unverified travel brand", 17, original.website),
    ];
    expect(
      prepareAgentRateRows([original], directory, []).rows[0].offer.supplierId
    ).toBeNull();
  });

  it("preserves explicit supplier choices and manual standalone entries by reference", () => {
    const explicit = saved("G Adventures", {
      supplierId: 82,
      supplierName: "Saved explicit choice",
      sourceType: "supplier",
    });
    const manual = saved("G Adventures", { importSourceKey: undefined });
    const offers = [explicit, manual];
    const before = structuredClone(offers);
    const projected = projectImportedSupplierOffers(
      offers,
      createSupplierOfferMatcher([supplier("G Adventures (Sherpa)")])
    );
    projected.forEach((offer, i) => expect(offer).toBe(offers[i]));
    expect(offers).toEqual(before);
  });

  it("leaves imported offers unchanged with an empty or unrecognized directory", () => {
    const offer = saved();
    for (const directory of [[], [supplier("G Adventures (Unverified)")]]) {
      expect(
        projectImportedSupplierOffers(
          [offer],
          createSupplierOfferMatcher(directory)
        )[0]
      ).toBe(offer);
    }
  });

  it("rejects duplicate supplier IDs at the complete safe-directory boundary rather than guessing an identity", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue([
        [
          supplier("G Adventures (Sherpa)"),
          supplier("Virgin Voyages (Aviate)"),
        ],
        [],
      ]);
    await expect(
      readAgentRateMatchingSuppliers({ execute })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
