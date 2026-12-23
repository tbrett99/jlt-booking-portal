import { describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { supplierOfferNameSchema } from "./supplier-offer-name";
import {
  prepareAgentRateRows,
  prepareAgentRatesImport,
  readAgentRateMatchingSuppliers,
} from "./agent-rates-import";
import { readExistingIncentiveSuppliers } from "./supplier-incentives";
import { SUPPLIED_AGENT_RATE_ROWS } from "./agent-rates-supplied";
import { SUPPLIED_BENEFIT_ROWS } from "./agent-benefits-supplied";

// Only the external database driver is doubled; all application code stays real.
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

const dialect = new MySqlDialect();
const matchingSql =
  "SELECT id, name, publicWebsite AS website FROM suppliers WHERE isActive = 1 ORDER BY id LIMIT 501";
const precondition = { code: "PRECONDITION_FAILED" };
const matchingRow = () => ({ id: 1, name: "Example Travel", website: null });
const linkedRow = () => ({
  id: 1,
  name: "Example Travel",
  isActive: 1,
  credentialStage: 2,
});
const accepted = [
  ["  Example Travel  ", "Example Travel"],
  ["\tExample\tTravel\r\nGroup\n", "Example Travel Group"],
  [
    "Example\u0000Travel\u001fGroup\u007f\u0085Tours\u009f",
    "Example Travel Group Tours",
  ],
  ["<Example> Travel <Group>", "Example Travel Group"],
  [
    "Example\u200bTravel\u200e\u202eGroup\u2066Tours\u2069",
    "Example Travel Group Tours",
  ],
  [
    "\ufeffExample\u00a0\u2003Travel\u2028Group\u2029\ufeff",
    "Example Travel Group",
  ],
  ["Example   Travel", "Example Travel"],
] as const;

// Explicitly synthetic. The actual raw live name for id 30024 is unknown.
const syntheticRawName = "\t SYNTHETIC\u200b< Supplier\r\n30024 >\u0085 ";
const syntheticLabel = "SYNTHETIC Supplier 30024";
function syntheticDirectory() {
  return Object.freeze([
    ...Array.from({ length: 305 }, (_, i) =>
      Object.freeze({
        id: i + 1,
        name: `Synthetic ordinary supplier ${i + 1}`,
        website: null,
      })
    ),
    Object.freeze({ id: 30024, name: syntheticRawName, website: null }),
  ]);
}
function matchingDb(result: unknown) {
  return {
    execute: vi.fn(async (statement: any) => {
      const query = dialect.sqlToQuery(statement);
      expect(query.sql).toBe(matchingSql);
      expect(query.params).toEqual([]);
      expect(query.sql).not.toMatch(
        /password|tradeWebsite|notes|credentials|login|SELECT\s+\*/i
      );
      return result;
    }),
  };
}

describe("server-only bounded supplier offer name adapter", () => {
  it.each(accepted)(
    "adapts legacy formatting without truncation: %j",
    (raw, label) => {
      const parsed = supplierOfferNameSchema.parse(raw);
      expect(parsed).toBe(label);
      expect(parsed).not.toMatch(
        /[<>\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\r\n\u2028\u2029]/
      );
      expect(supplierOfferNameSchema.parse(parsed)).toBe(parsed);
    }
  );

  it("replaces every prohibited control, invisible and directional character with a separator", () => {
    const ranges = [
      [0x00, 0x1f],
      [0x7f, 0x9f],
      [0x200b, 0x200f],
      [0x202a, 0x202e],
      [0x2060, 0x206f],
    ];
    for (const [start, end] of ranges)
      for (let code = start; code <= end; code++)
        expect(
          supplierOfferNameSchema.parse(
            `Left${String.fromCodePoint(code)}Right`
          )
        ).toBe("Left Right");
    for (const angle of ["<", ">"])
      expect(supplierOfferNameSchema.parse(`Left${angle}Right`)).toBe(
        "Left Right"
      );
  });

  it.each([
    "Example Travel",
    "O’Connor & Sons (UK) — Travel",
    "Hôtel São Tomé / 東京旅行",
    "Café",
    "Cafe\u0301",
    "Travel 🌍",
    "A".repeat(84),
    "A".repeat(160),
    "🌍".repeat(80),
    "&lt;Example&gt; &amp; Travel &#10;",
    "%3CExample%3E %0A Travel",
  ])("keeps ordinary safe labels byte-identical without decoding: %j", raw => {
    const parsed = supplierOfferNameSchema.parse(raw);
    expect(parsed).toBe(raw);
    expect(Buffer.from(parsed)).toEqual(Buffer.from(raw));
  });

  it("keeps markup content as plain text, never decodes or interprets HTML", () => {
    expect(supplierOfferNameSchema.parse("<script>alert(1)</script>")).toBe(
      "script alert(1) /script"
    );
    expect(
      supplierOfferNameSchema.parse("&lt;script&gt;alert(1)&lt;/script&gt;")
    ).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("bounds raw code points separately from the 160 UTF-16 output limit", () => {
    const paddedAscii = " ".repeat(254) + "A";
    const paddedAstral = " ".repeat(175) + "🌍".repeat(80);
    expect(Array.from(paddedAstral)).toHaveLength(255);
    expect(paddedAstral.length).toBeGreaterThan(255);
    expect(supplierOfferNameSchema.parse(paddedAscii)).toBe("A");
    expect(supplierOfferNameSchema.parse(paddedAstral)).toBe("🌍".repeat(80));
    for (const raw of [
      " ".repeat(255) + "A", // 256 raw code points, even though output would fit.
      " ".repeat(176) + "🌍".repeat(80),
      "🌍".repeat(255), // 510 raw UTF-16 units is bounded but output is too long.
      "🌍".repeat(255) + " ", // 511 raw UTF-16 units.
      "A".repeat(161),
      "🌍".repeat(80) + "A",
      "A".repeat(159) + "<B", // Separator must not be silently removed/truncated.
      " ".repeat(100_000) + "A",
    ])
      expect(supplierOfferNameSchema.safeParse(raw).success).toBe(false);
  });

  it.each(
    [
      undefined,
      null,
      false,
      1,
      0,
      {},
      [],
      ["Example"],
      new String("Example"),
      "",
      "   ",
      "\t\r\n",
      "< >",
      "\u0000\u0085\u200b\u202e\u2066\ufeff",
    ].map(raw => ({ raw }))
  )("rejects malformed, empty or unrepresentable raw name %#", ({ raw }) => {
    expect(supplierOfferNameSchema.safeParse(raw).success).toBe(false);
  });
});

describe("real complete matching reader with synthetic legacy labels", () => {
  it("retains all 306 IDs including synthetic id 30024, with no source mutation or credential projection", async () => {
    const raw = syntheticDirectory();
    const before = JSON.stringify(raw);
    const db = matchingDb([raw, []]);
    const suppliers = await readAgentRateMatchingSuppliers(db);
    expect(suppliers).toHaveLength(306);
    expect(suppliers.map(value => value.id)).toEqual(
      raw.map(value => value.id)
    );
    expect(suppliers.find(value => value.id === 30024)).toEqual({
      id: 30024,
      name: syntheticLabel,
      website: null,
    });
    expect(suppliers.slice(0, 305)).toEqual(raw.slice(0, 305));
    expect(
      suppliers.every(
        value => Object.keys(value).sort().join() === "id,name,website"
      )
    ).toBe(true);
    expect(JSON.stringify(raw)).toBe(before);
    expect(raw[305].name).toBe(syntheticRawName);
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  it.each(["supplied", "benefits"] as const)(
    "prepares the actual private %s source with all 306 unmatched synthetic suppliers and no invented linkage",
    async source => {
      const raw = syntheticDirectory();
      const before = JSON.stringify(raw);
      const db = matchingDb([raw, []]);
      const prepared = await prepareAgentRatesImport({ source }, db, {
        revision: 0,
        offers: [],
      });
      expect(prepared.suppliers).toHaveLength(306);
      expect(prepared.suppliers.find(value => value.id === 30024)?.name).toBe(
        syntheticLabel
      );
      expect(prepared.rows).toHaveLength(source === "supplied" ? 58 : 63);
      expect(
        prepared.rows.every(
          value =>
            value.offer.supplierId === null &&
            value.offer.sourceType === "external_provider" &&
            value.offer.status === "draft" &&
            !("selected" in value) &&
            !("reviewed" in value)
        )
      ).toBe(true);
      expect(JSON.stringify(raw)).toBe(before);
      expect(db.execute).toHaveBeenCalledTimes(1);
    }
  );

  it("accepts the complete 500-row limit in the flat driver shape, never silently takes only 500 of 501", async () => {
    const raw = Array.from({ length: 500 }, (_, i) => ({
      ...matchingRow(),
      id: i + 1,
    }));
    expect(await readAgentRateMatchingSuppliers(matchingDb(raw))).toHaveLength(
      500
    );
    await expect(
      readAgentRateMatchingSuppliers(
        matchingDb([[...raw, { ...matchingRow(), id: 501 }], []])
      )
    ).rejects.toMatchObject(precondition);
  });

  it.each(
    [
      null,
      {},
      [null],
      [[[]], []],
      [[{ id: 1, name: "Example Travel" }], []],
      [[{ ...matchingRow(), website: 12 }], []],
      [[{ ...matchingRow(), website: "x".repeat(1001) }], []],
      [[{ ...matchingRow(), password: "synthetic-secret" }], []],
      [[{ ...matchingRow(), id: "1" }], []],
      [[{ ...matchingRow(), id: 0 }], []],
      [[{ ...matchingRow(), id: 1.5 }], []],
      [[{ ...matchingRow(), id: 2147483648 }], []],
      [[{ ...matchingRow(), name: null }], []],
      [[{ ...matchingRow(), name: "<>\u200b" }], []],
      [[{ ...matchingRow(), name: "A".repeat(161) }], []],
      [[{ ...matchingRow(), name: " ".repeat(255) + "A" }], []],
      [[matchingRow(), { ...matchingRow(), name: "Other valid label" }], []],
      [[matchingRow(), { ...matchingRow(), id: 2, name: "" }], []],
    ].map(result => ({ result }))
  )(
    "retains all-or-nothing strict malformed/duplicate rejection %#",
    async ({ result }) => {
      await expect(
        readAgentRateMatchingSuppliers(matchingDb(result))
      ).rejects.toMatchObject(precondition);
    }
  );

  it("masks external database failures without leaking their message", async () => {
    const db = {
      execute: vi.fn(async () => {
        throw new Error("synthetic-private-driver-error");
      }),
    };
    const error = await readAgentRateMatchingSuppliers(db).catch(
      value => value
    );
    expect(error).toMatchObject(precondition);
    expect(error.message).not.toContain("synthetic-private-driver-error");
  });

  it("keeps public websites and the existing unsafe-link-to-null policy unchanged", async () => {
    const sites = [
      null,
      "https://example.test/",
      "http://example.test/path",
      "javascript:alert(1)",
      "https://user:pass@example.test/",
      "https://example.test/\n",
    ];
    const suppliers = await readAgentRateMatchingSuppliers(
      matchingDb([
        sites.map((website, i) => ({
          id: i + 1,
          name: " <Example> Travel ",
          website,
        })),
        [],
      ])
    );
    expect(suppliers.map(value => value.website)).toEqual([
      null,
      "https://example.test/",
      "http://example.test/path",
      null,
      null,
      null,
    ]);
    expect(suppliers.every(value => value.name === "Example Travel")).toBe(
      true
    );
  });

  it.each([
    ["original agent rates", SUPPLIED_AGENT_RATE_ROWS[0]],
    ["benefits directory", SUPPLIED_BENEFIT_ROWS[0]],
  ] as const)(
    "retains colliding normalized labels as suggestions only for %s",
    async (_label, source) => {
      const name = source.company;
      const raw = Object.freeze([
        Object.freeze({ id: 7, name, website: null }),
        Object.freeze({ id: 9, name: ` <${name}>\u200b `, website: null }),
      ]);
      const before = JSON.stringify(raw);
      const suppliers = await readAgentRateMatchingSuppliers(
        matchingDb([raw, []])
      );
      const result = prepareAgentRateRows([source], suppliers, []).rows[0];
      const unmatched = prepareAgentRateRows([source], [], []).rows[0];
      expect(result.suggestions).toEqual([
        { id: 7, name, reason: "exact_name" },
        { id: 9, name, reason: "exact_name" },
      ]);
      expect(result.offer).toEqual(unmatched.offer);
      expect(result.sourceKey).toBe(unmatched.sourceKey);
      expect(result.offer).toMatchObject({
        supplierId: null,
        sourceType: "external_provider",
        status: "draft",
      });
      expect(result).not.toHaveProperty("selected");
      expect(result).not.toHaveProperty("reviewed");
      expect(JSON.stringify(raw)).toBe(before);
    }
  );
});

describe("same adapter on real linked-supplier reads", () => {
  it.each(accepted)(
    "uses the identical transformed label while retaining activity, stage and lock: %j",
    async (rawName, label) => {
      const raw = Object.freeze([
        Object.freeze({ ...linkedRow(), name: rawName }),
        Object.freeze({
          ...linkedRow(),
          id: 2,
          name: rawName,
          isActive: 0,
          credentialStage: 3,
        }),
      ]);
      const before = JSON.stringify(raw);
      const execute = vi.fn(async (statement: any) => {
        const query = dialect.sqlToQuery(statement);
        expect(query.sql).toMatch(
          /^SELECT id, name, isActive, credentialStage FROM suppliers/
        );
        expect(query.sql).toContain("FOR UPDATE");
        expect(query.sql).not.toMatch(
          /password|tradeWebsite|notes|login|SELECT\s+\*/i
        );
        return [raw, []];
      });
      const linked = await readExistingIncentiveSuppliers(
        { execute },
        [2, 1, 2],
        true
      );
      expect(linked).toEqual([
        { ...linkedRow(), name: label },
        { ...linkedRow(), id: 2, name: label, isActive: 0, credentialStage: 3 },
      ]);
      expect(linked[0].name).toBe(supplierOfferNameSchema.parse(rawName));
      expect(JSON.stringify(raw)).toBe(before);
    }
  );

  it.each([
    { id: "1" },
    { id: 0 },
    { id: 1.5 },
    { id: 2147483648 },
    { isActive: true },
    { isActive: -1 },
    { isActive: 2 },
    { credentialStage: "2" },
    { credentialStage: 0 },
    { credentialStage: 4 },
    { credentialStage: 1.5 },
    { name: null },
    { name: "<>" },
    { name: "A".repeat(161) },
    { name: " ".repeat(255) + "A" },
    { password: "synthetic-secret" },
  ])(
    "retains strict linked ID/activity/stage/name and extra-field rejection %#",
    async change => {
      const execute = vi.fn(async () => [[{ ...linkedRow(), ...change }], []]);
      await expect(
        readExistingIncentiveSuppliers({ execute }, [1])
      ).rejects.toMatchObject(precondition);
    }
  );

  it("retains duplicate and unrequested linked-ID rejection", async () => {
    for (const raw of [
      [linkedRow(), { ...linkedRow(), name: " <Other> " }],
      [{ ...linkedRow(), id: 2 }],
    ])
      await expect(
        readExistingIncentiveSuppliers({ execute: async () => [raw, []] }, [1])
      ).rejects.toMatchObject(precondition);
  });
});
