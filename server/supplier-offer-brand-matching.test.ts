import { describe, expect, it, vi } from "vitest";
import type {
  AgentRateMatchingSupplier,
  AgentRateSourceRow,
} from "../shared/agent-rates-import";
import {
  supplierIncentiveSchema,
  type SupplierIncentive,
} from "../shared/supplier-incentives";
import { SUPPLIED_BENEFIT_ROWS } from "./agent-benefits-supplied";
import { SUPPLIED_AGENT_RATE_ROWS } from "./agent-rates-supplied";
import {
  prepareAgentRateRows,
  readAgentRateMatchingSuppliers,
} from "./agent-rates-import";
import {
  createSupplierOfferMatcher,
  projectImportedSupplierOffers,
} from "./supplier-offer-matching";
import { MySqlDialect } from "drizzle-orm/mysql-core";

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

// Exact approved labels, not inferred brand prefixes, IDs or domains.
const verified: [string, string[]][] = [
  ["Grecotel", ["Grecotel Hotels & Resorts"]],
  ["Domes", ["Domes Hotels", "Domes Resorts"]],
  ["Iberostar Pro", ["Iberostar Hotels & Resorts"]],
  ["H10 Pro", ["H10 Hotels", "H10 Hotels / Ocean Signature Resorts"]],
  ["Intrepid", ["Intrepid Travel"]],
  ["Explore", ["Explore Worldwide"]],
  ["Exodus", ["Exodus Adventure Travels"]],
  ["Scenic Cruises", ["Scenic Luxury Cruises & Tours"]],
  ["Ambassador Cruises", ["Ambassador Cruise Line"]],
  ["Fred Olsen Cruise Line", ["Fred. Olsen Cruise Lines"]],
  ["Travelsphere / Just You", ["Travelsphere", "Just You"]],
  ["P&O , Cunard & Princess Cruises", ["P&O Cruises", "Cunard"]],
  ["TTC Tour Brand", ["TTC Tour Brands / Trafalgar"]],
  [
    "Gold Medal",
    ["Gold Medal / Pure Luxury / Cruise Plus / Incredible Journeys"],
  ],
  ["If Only.. Luxury Travel", ["If Only"]],
  [
    "ITC (International Travel Connections Limited)",
    ["Inspiring Travel (ITC Travel Group)"],
  ],
  ["Ikos & Sani Resorts Preferred Partnership", ["Sani Resort / Ikos Resorts"]],
  ["Sandals", ["Sandals & Beaches Resorts"]],
  [
    "PortAventura World (Info Only)",
    ["PortAventura World Parks & Resorts", "PortAventura World Park"],
  ],
  ["BedsOnline/Hotel Beds", ["Bedsonline"]],
];
const keys = verified.flatMap(([canonical, providers]) =>
  providers.map(provider => ({ canonical, provider }))
);
const supplier = (
  name: string,
  id = 87001,
  website: string | null = null
): AgentRateMatchingSupplier => ({ id, name, website });
const normalizedVariant = (value: string) =>
  `  ${value.toUpperCase().replaceAll("e", "é").replaceAll("E", "É").replaceAll(" ", ".")}  `;
const actualSource = (provider: string): AgentRateSourceRow => {
  const row = [...SUPPLIED_BENEFIT_ROWS, ...SUPPLIED_AGENT_RATE_ROWS].find(
    row => row.company === provider || row.company.startsWith(`${provider} [`)
  );
  if (!row) throw new Error(`Missing supplied row: ${provider}`);
  return structuredClone(row);
};
const saved = (
  provider: string,
  changes: Partial<SupplierIncentive> = {}
): SupplierIncentive => {
  const prepared = prepareAgentRateRows([actualSource(provider)], [], [])
    .rows[0];
  return supplierIncentiveSchema.parse({
    ...prepared.offer,
    id: "9f883520-a680-45be-acb0-86ec4a05701a",
    importSourceKey: prepared.sourceKey,
    status: "published",
    bookingCode: "SAVED-PRIVATE-CODE",
    bookingFrom: "2027-01-01",
    bookingUntil: "2027-03-31",
    travelFrom: "2027-04-01",
    travelUntil: "2027-12-31",
    destinations: ["Greece"],
    eligibility:
      prepared.offer.eligibility ||
      "Saved administrator-reviewed eligibility; confirm current terms.",
    contactName: "Saved contact",
    contactEmail: "saved@example.test",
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
const nonIdentity = (offer: SupplierIncentive) => {
  const {
    supplierId: _id,
    supplierName: _name,
    sourceType: _source,
    ...content
  } = offer;
  return content;
};

describe("approved exact supplier brand keys", () => {
  it("contains exactly twenty new canonical records and twenty-five provider keys", () => {
    expect(verified).toHaveLength(20);
    expect(keys).toHaveLength(25);
  });
  it.each(keys)(
    "uses both alternate current IDs and normalized full names for $provider -> $canonical",
    ({ canonical, provider }) => {
      for (const id of [87001, 98002]) {
        for (const name of [canonical, normalizedVariant(canonical)]) {
          const record = supplier(name, id);
          const match = createSupplierOfferMatcher([record]);
          expect(match(provider)).toBe(record);
          expect(match(normalizedVariant(provider))).toBe(record);
          expect(match(canonical)).toBe(record);
        }
      }
    }
  );
  it.each(keys)(
    "projects the real saved $provider import with immutable source key, dates, files, metadata and content",
    ({ canonical, provider }) => {
      for (const status of ["draft", "published", "archived"] as const) {
        const offer = saved(provider, {
          status,
          ...(actualSource(provider).directory
            ? { supplierName: "Reviewed display label" }
            : {}),
        });
        const record = supplier(canonical, 98002);
        const before = structuredClone({ offer, record });
        const projected = projectImportedSupplierOffers(
          [offer],
          createSupplierOfferMatcher([record])
        )[0];
        expect(projected).toEqual({
          ...offer,
          supplierId: 98002,
          supplierName: canonical,
          sourceType: "supplier",
        });
        expect(nonIdentity(projected)).toEqual(nonIdentity(offer));
        expect(projected.directory).toBe(offer.directory);
        expect(projected.attachments).toBe(offer.attachments);
        expect({ offer, record }).toEqual(before);
      }
    }
  );
  it.each(keys)(
    "prepares the supplied $provider row without treating its bracketed brand list as an approved key",
    ({ canonical, provider }) => {
      const source = actualSource(provider);
      const before = structuredClone(source);
      const unlinked = prepareAgentRateRows([source], [], []).rows[0];
      const linked = prepareAgentRateRows([source], [supplier(canonical)], [])
        .rows[0];
      // The unchanged matcher receives the complete original company, not a stripped prefix.
      const approvedFullCompany = source.company === provider;
      expect(linked.offer).toEqual(
        approvedFullCompany
          ? {
              ...unlinked.offer,
              supplierId: 87001,
              supplierName: canonical,
              sourceType: "supplier",
            }
          : unlinked.offer
      );
      expect(linked.sourceKey).toBe(unlinked.sourceKey);
      expect(linked.offer.status).toBe("draft");
      expect(source).toEqual(before);
    }
  );
  it.each([
    { format: "agent rates", source: SUPPLIED_AGENT_RATE_ROWS },
    { format: "benefits", source: SUPPLIED_BENEFIT_ROWS },
  ])(
    "prepares the whole actual private $format format with every source key and non-identity field unchanged",
    ({ source }) => {
      const before = structuredClone(source);
      const records = verified.map(([canonical], i) =>
        supplier(canonical, 10001 + i)
      );
      const plain = prepareAgentRateRows(source, [], []);
      const linked = prepareAgentRateRows(source, records, []);
      expect(linked.rows).toHaveLength(plain.rows.length);
      expect(linked.omitted).toBe(plain.omitted);
      linked.rows.forEach((row, i) => {
        expect(row.sourceKey).toBe(plain.rows[i].sourceKey);
        const {
          supplierId: _id,
          supplierName: _name,
          sourceType: _source,
          ...body
        } = row.offer;
        const {
          supplierId: _oldId,
          supplierName: _oldName,
          sourceType: _oldSource,
          ...original
        } = plain.rows[i].offer;
        expect(body).toEqual(original);
        expect(row.rowNumber).toBe(plain.rows[i].rowNumber);
      });
      expect(source).toEqual(before);
    }
  );
  it.each(verified)(
    "keeps every approved alias and canonical key unique within one %s record",
    (canonical, providers) => {
      const record = supplier(canonical);
      const match = createSupplierOfferMatcher([record]);
      for (const key of [canonical, ...providers])
        expect(match(key)).toBe(record);
      // A normalized alias also used as a direct canonical is one record, not a self collision.
      const direct = supplier(providers[0]);
      expect(
        createSupplierOfferMatcher([direct])(normalizedVariant(providers[0]))
      ).toBe(direct);
    }
  );
  it.each([
    ["G Adventures (Sherpa)", "G Adventures"],
    ["Virgin Voyages (Aviate)", "Virgin Voyages"],
  ])("retains prior approved %s -> %s", (canonical, provider) => {
    const record = supplier(canonical);
    expect(createSupplierOfferMatcher([record])(provider)).toBe(record);
  });
});

describe("all canonical and alias keys share irreversible cross-record collisions", () => {
  it.each(keys)(
    "direct vs alias $provider never selects a record in either order or after a third record",
    ({ canonical, provider }) => {
      const owner = supplier(canonical, 101);
      const direct = supplier(provider, 102);
      const third = supplier(normalizedVariant(provider), 103);
      for (const records of [
        [owner, direct],
        [direct, owner],
        [owner, direct, third],
        [third, direct, owner],
        [direct, third, owner],
      ]) {
        const match = createSupplierOfferMatcher(records);
        expect(match(provider)).toBeNull();
        expect(match(normalizedVariant(provider))).toBeNull();
        expect(match(canonical)).toBe(owner);
        const offer = saved(provider);
        expect(projectImportedSupplierOffers([offer], match)[0]).toBe(offer);
      }
    }
  );
  it.each(verified)(
    "alias vs alias and normalized canonical duplicates for %s stay ambiguous in both orders",
    (canonical, providers) => {
      const owners = [
        supplier(canonical, 101),
        supplier(normalizedVariant(canonical), 102),
        supplier(canonical, 103),
      ];
      for (const records of [
        owners.slice(0, 2),
        owners.slice(0, 2).reverse(),
        owners,
        [...owners].reverse(),
      ]) {
        const match = createSupplierOfferMatcher(records);
        for (const key of [canonical, ...providers])
          expect(match(key)).toBeNull();
      }
    }
  );
  it("a collided Domes alias does not contaminate its other alias but cannot be revived", () => {
    const owner = supplier("Domes", 101);
    for (const records of [
      [owner, supplier("Domes Hotels", 102), supplier("DOMES.HOTELS", 103)],
      [supplier("DOMES.HOTELS", 103), supplier("Domes Hotels", 102), owner],
    ]) {
      const match = createSupplierOfferMatcher(records);
      expect(match("Domes Hotels")).toBeNull();
      expect(match("Domes Resorts")).toBe(owner);
      expect(match("Domes")).toBe(owner);
    }
  });
});

describe("no unapproved group, hotel, qualifier or website authority", () => {
  it.each([
    ["Grecotel Corfu Imperial", "Grecotel Hotels & Resorts"],
    ["Domes of Elounda", "Domes Resorts"],
    ["H10 Atlantic Sunset", "H10 Hotels"],
    ["Grecotel Limited", "Grecotel Hotels & Resorts"],
    ["Grecotel (Other)", "Grecotel Hotels & Resorts"],
    ["H10 Pro Limited", "H10 Hotels"],
    ["Iberostar", "Iberostar Hotels & Resorts"],
    ["Grecotel", "Grecotel Hotels & Resorts Ltd"],
    ["Grecotel", "Grecotel Hotels & Resorts [Other Brands]"],
    ["H10 Pro", "Ocean Signature Resorts"],
    ["Gold Medal", "Pure Luxury"],
    ["TTC Tour Brand", "Trafalgar"],
    ["BedsOnline/Hotel Beds", "Hotelbeds"],
    ["Webhotelier", "Grecotel Hotels & Resorts"],
    ["Webhotelier", "Domes Resorts"],
    ["Grecotel", ""],
    ["Grecotel", "---"],
  ])(
    "does not infer %s -> %s from qualifiers or the shared platform",
    (canonical, provider) => {
      const record = supplier(
        canonical,
        100,
        "https://b2b.webhotelier.net/agent-login"
      );
      expect(createSupplierOfferMatcher([record])(provider)).toBeNull();
      expect(createSupplierOfferMatcher([record])(canonical)).toBe(record);
    }
  );
  it.each([
    "Royal Caribbean International",
    "Celebrity Cruises",
    "Meliá Hotels International",
    "Melia",
  ])(
    "does not choose duplicate/uncertain explicit supplier records for %s",
    provider => {
      const records = [
        supplier("Royal Caribbean | Celebrity Cruises", 466),
        supplier("Celebrity + Royal Caribbean Cruises", 541),
        supplier("Melia Pro", 489),
        supplier("Melia Bravos", 490),
      ];
      for (const directory of [records, [...records].reverse()])
        expect(createSupplierOfferMatcher(directory)(provider)).toBeNull();
    }
  );
  it("preserves current manual external and explicitly selected identities, even with matching or unavailable directories", () => {
    const explicit = saved("Grecotel Hotels & Resorts", {
      supplierId: 42,
      supplierName: "Chosen supplier",
      sourceType: "supplier",
    });
    const manual = saved("Grecotel Hotels & Resorts", {
      importSourceKey: undefined,
    });
    for (const records of [[], [supplier("Grecotel")]]) {
      const offers = [explicit, manual];
      expect(
        projectImportedSupplierOffers(
          offers,
          createSupplierOfferMatcher(records)
        )
      ).toEqual(offers);
      projectImportedSupplierOffers(
        offers,
        createSupplierOfferMatcher(records)
      ).forEach((offer, i) => expect(offer).toBe(offers[i]));
    }
  });
  it("leaves imports unchanged for empty or not-approved directories", () => {
    const offer = saved("Grecotel Hotels & Resorts");
    for (const records of [[], [supplier("Unverified Grecotel Group")]])
      expect(
        projectImportedSupplierOffers(
          [offer],
          createSupplierOfferMatcher(records)
        )[0]
      ).toBe(offer);
  });
  it("reads only a complete fresh active safe SQL projection, never inactive records or website credentials", async () => {
    const dialect = new MySqlDialect();
    const all = [
      { ...supplier("Grecotel", 513), isActive: 0 },
      { ...supplier("Domes", 352), isActive: 1 },
    ];
    const db = {
      execute: vi.fn(async statement => {
        const query = dialect.sqlToQuery(statement);
        expect(query.sql).toBe(
          "SELECT id, name, publicWebsite AS website FROM suppliers WHERE isActive = 1 ORDER BY id LIMIT 501"
        );
        expect(query.params).toEqual([]);
        return [
          all
            .filter(row => row.isActive === 1)
            .map(({ id, name, website }) => ({ id, name, website })),
          [],
        ];
      }),
    };
    const match = createSupplierOfferMatcher(
      await readAgentRateMatchingSuppliers(db)
    );
    expect(match("Grecotel Hotels & Resorts")).toBeNull();
    expect(match("Domes Resorts")?.id).toBe(352);
    expect(db.execute).toHaveBeenCalledTimes(1);
  });
  it.each([
    "failure",
    "missing",
    "duplicate-id",
    "oversized",
    "secret",
    "empty-name",
  ])("fails closed at the actual complete safe reader: %s", async issue => {
    const valid = supplier("Grecotel", 513);
    const rows =
      issue === "missing"
        ? [{ id: 513, name: "Grecotel" }]
        : issue === "duplicate-id"
          ? [valid, supplier("Domes", 513)]
          : issue === "oversized"
            ? Array.from({ length: 501 }, (_, i) => supplier("Grecotel", i + 1))
            : issue === "secret"
              ? [{ ...valid, password: "not-permitted" }]
              : [{ ...valid, name: "\u0000" }];
    const db = {
      execute: vi.fn(async () => {
        if (issue === "failure")
          throw new Error("Synthetic unavailable directory");
        return [rows, []];
      }),
    };
    await expect(readAgentRateMatchingSuppliers(db)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(db.execute).toHaveBeenCalledTimes(1);
  });
});
