import { describe, expect, it, vi } from "vitest";
import {
  createSupplierOfferMatcher,
  isImportedExternalOffer,
  projectImportedSupplierOffers,
  projectSupplierOfferIdentity,
} from "./supplier-offer-matching";
import { prepareAgentRateRows } from "./agent-rates-import";
import { SUPPLIED_BENEFIT_ROWS } from "./agent-benefits-supplied";
import { SUPPLIED_AGENT_RATE_ROWS } from "./agent-rates-supplied";
import {
  supplierIncentiveSchema,
  type SupplierIncentiveInput,
} from "../shared/supplier-incentives";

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

const supplier = (name = "G Adventures", id = 37) => ({
  id,
  name,
  website: "https://example.test/",
});
const source = () =>
  structuredClone(
    SUPPLIED_BENEFIT_ROWS.find(row => row.company === "G Adventures")!
  );
const input = () => prepareAgentRateRows([source()], [], []).rows[0].offer;
const saved = (
  overrides: Partial<ReturnType<typeof supplierIncentiveSchema.parse>> = {}
) =>
  supplierIncentiveSchema.parse({
    ...input(),
    id: "00000000-0000-4000-8000-000000000001",
    createdAt: "2026-12-23T12:00:00.000Z",
    updatedAt: "2026-12-23T12:00:00.000Z",
    importSourceKey: "a".repeat(64),
    ...overrides,
  });
function legacy(): SupplierIncentiveInput {
  const core = input(),
    d = core.directory!;
  const { directory: _directory, ...base } = core;
  return {
    ...base,
    supplierName: "A saved display name, not the provider",
    details: [
      "SUPPLIED directory evidence only — not independently verified. Benefits, campaign examples and quoted values are not guaranteed current offers; confirm current terms before use.",
      `Supplied provider: ${d.provider}`,
      `Supplied programme: ${d.programme}`,
      `Supplied category: ${d.category}`,
      `Supplied programme status: ${d.programmeStatus}`,
      `Supplied benefit type: ${d.benefitType}`,
      `Supplied benefits / rates: ${core.details}`,
      `Supplied expiry / review point (not booking or travel validity): ${d.reviewPoint}`,
      `Source reference URL (evidence only, not a confirmed booking route): ${d.sourceUrl}`,
      `Supplied source quality (not independently assessed): ${d.sourceQuality}`,
      `SUPPLIED checked date (not independently verified): ${core.lastChecked}`,
      `Supplied notes: ${d.notes}`,
    ].join("\n\n"),
    eligibility: [
      `Supplied qualification requirements: ${d.qualification}`,
      `Supplied accreditation / eligibility: ${core.eligibility}`,
      `Supplied UK agency relevance: ${d.ukRelevance}`,
      "JLT, host-agency and individual eligibility are not verified. Confirm registration, accreditation and current programme conditions before relying on any benefit.",
    ].join("\n\n"),
    accessInstructions: [
      `Supplied how to claim / use: ${core.accessInstructions}`,
      "Confirm the actual booking/access route with the provider before use. Source reference URLs are evidence only, not confirmed booking links; no replacement link has been inferred.",
    ].join("\n\n"),
  };
}

describe("shared pure conservative supplier full-name matching", () => {
  it.each([
    "G Adventures",
    "GAdventures",
    " g-adventures ",
    "G. Adventures",
    "G   ADVENTURES",
    "G Ádventures",
  ])("uses a unique complete normalized full name for %j", name => {
    const match = createSupplierOfferMatcher([supplier()]);
    expect(match(name)).toEqual(supplier());
  });
  it.each([
    "G",
    "Adventures",
    "G Adventures Ltd",
    "G Adventures Travel",
    "G & Adventure",
    "Intrepid",
    "",
    "---",
  ])(
    "does not infer identity from partial names, aliases, suffix stripping or website: %j",
    name => {
      expect(createSupplierOfferMatcher([supplier()])(name)).toBeNull();
    }
  );
  it("never prefers an ID among duplicate normalized names", () => {
    expect(
      createSupplierOfferMatcher([supplier(), supplier("g-adventures", 38)])(
        "GAdventures"
      )
    ).toBeNull();
    expect(
      createSupplierOfferMatcher([supplier("Other", 38), supplier()])(
        "GAdventures"
      )
    ).toEqual(supplier());
  });
  it.each(["G Adventures", "GAdventures"])(
    "prepares the real G Adventures benefit linked to canonical %s without changing any content or source key",
    name => {
      const original = source(),
        before = JSON.stringify(original);
      const unlinked = prepareAgentRateRows([original], [], []).rows[0];
      const result = prepareAgentRateRows([original], [supplier(name)], [])
        .rows[0];
      expect(result.sourceKey).toBe(unlinked.sourceKey);
      expect(result.offer).toEqual({
        ...unlinked.offer,
        supplierId: 37,
        supplierName: name,
        sourceType: "supplier",
      });
      expect(JSON.stringify(original)).toBe(before);
    }
  );
  it("keeps all 58 original and 63 benefits source keys, bodies and metadata exact when linking", () => {
    for (const list of [SUPPLIED_AGENT_RATE_ROWS, SUPPLIED_BENEFIT_ROWS]) {
      const directory = list.map((row, i) => supplier(row.company, i + 1));
      const base = prepareAgentRateRows(list, [], []).rows;
      const linked = prepareAgentRateRows(list, directory, []).rows;
      for (let i = 0; i < base.length; i++) {
        expect(linked[i].sourceKey).toBe(base[i].sourceKey);
        const {
          supplierId: _id,
          supplierName: _name,
          sourceType: _source,
          ...content
        } = linked[i].offer;
        const {
          supplierId: _oldId,
          supplierName: _oldName,
          sourceType: _oldSource,
          ...oldContent
        } = base[i].offer;
        expect(content).toEqual(oldContent);
      }
    }
  });
  it("does not use the truncated display label or a bracketed provider prefix as full-name authority", () => {
    const original = {
      rowNumber: 2,
      company: "G Adventures [Other Brands]",
      website: "https://example.test/",
      action: "Register",
      rates: "Benefits",
    };
    expect(
      prepareAgentRateRows([original], [supplier()], []).rows[0].offer
        .supplierId
    ).toBeNull();
  });
});

describe("read-only saved imported identity projection", () => {
  const match = createSupplierOfferMatcher([supplier()]);
  it("projects only identity and preserves publication, protected code, dates, keys, IDs and attachment metadata", () => {
    const offer = saved({
      status: "published",
      bookingCode: "SAVED-CODE",
      attachments: [
        {
          id: "00000000-0000-4000-8000-000000000002",
          fileName: "flyer.png",
          mimeType: "image/png",
          fileSize: 99,
          uploadedAt: "2026-12-23T12:00:00.000Z",
        },
      ],
    });
    const before = JSON.stringify(offer);
    expect(projectImportedSupplierOffers([offer], match)).toEqual([
      {
        ...offer,
        supplierId: 37,
        supplierName: "G Adventures",
        sourceType: "supplier",
      },
    ]);
    expect(JSON.stringify(offer)).toBe(before);
  });
  it("uses structured directory provider before an edited saved display name", () => {
    expect(
      projectSupplierOfferIdentity(
        saved({ supplierName: "Different label" }),
        match
      ).supplierId
    ).toBe(37);
    const offer = saved();
    offer.directory!.provider = "Other provider";
    expect(projectImportedSupplierOffers([offer], match)[0]).toBe(offer);
  });
  it("uses provider only from the complete strict legacy format, retaining every original body byte", () => {
    const core = legacy();
    const result = projectSupplierOfferIdentity(core, match);
    expect(result).toEqual({
      ...core,
      supplierId: 37,
      supplierName: "G Adventures",
      sourceType: "supplier",
    });
    const edited = {
      ...core,
      details: core.details.replace("Supplied notes:", "Edited notes:"),
    };
    expect(projectSupplierOfferIdentity(edited, match)).toBe(edited);
  });
  it("falls back to saved name for ordinary old four-column imports and supports legacy hotel entries", () => {
    const offer = saved({
      directory: undefined,
      supplierName: "GAdventures",
      sourceType: "hotel_group",
      offerType: "agent_rate",
    });
    expect(projectImportedSupplierOffers([offer], match)[0]).toEqual({
      ...offer,
      supplierId: 37,
      supplierName: "G Adventures",
      sourceType: "supplier",
    });
  });
  it("preserves explicit links, manual standalone entries, ambiguous and unavailable names", () => {
    const explicit = saved({
      supplierId: 82,
      supplierName: "Saved explicit choice",
      sourceType: "supplier",
    });
    const manual = saved({ importSourceKey: undefined });
    expect(isImportedExternalOffer(explicit)).toBe(false);
    expect(isImportedExternalOffer(manual)).toBe(false);
    expect(projectImportedSupplierOffers([explicit, manual], match)).toEqual([
      explicit,
      manual,
    ]);
    expect(projectImportedSupplierOffers([explicit], match)[0]).toBe(explicit);
    const imported = saved();
    expect(
      projectImportedSupplierOffers(
        [imported],
        createSupplierOfferMatcher([])
      )[0]
    ).toBe(imported);
    expect(
      projectImportedSupplierOffers(
        [imported],
        createSupplierOfferMatcher([supplier(), supplier("GAdventures", 38)])
      )[0]
    ).toBe(imported);
  });
});
