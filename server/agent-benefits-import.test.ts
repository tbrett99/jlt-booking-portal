import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { parseCsvRows } from "../shared/academy-quiz-csv";
import {
  importAgentRatesInputSchema,
  prepareAgentRatesImportInputSchema,
  type AgentRateSourceRow,
} from "../shared/agent-rates-import";
import {
  supplierIncentiveInputSchema,
  supplierIncentiveSchema,
  type SupplierIncentive,
  type SupplierIncentiveInput,
} from "../shared/supplier-incentives";
import {
  BENEFITS_CSV_HEADERS,
  parseAgentRatesSpreadsheet,
} from "./agent-rates-spreadsheet";
import {
  agentRateProgrammeIdentity,
  prepareAgentRateRows,
  prepareAgentRatesImport,
} from "./agent-rates-import";
import { SUPPLIED_BENEFIT_ROWS } from "./agent-benefits-supplied";
import { SUPPLIED_AGENT_RATE_ROWS } from "./agent-rates-supplied";
import {
  createSupplierIncentivesStore,
  SUPPLIER_INCENTIVES_NAMESPACE,
} from "./supplier-incentives";

// Only the external SQL driver is doubled. Parser, preparation, schemas and store remain real.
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

const original = () =>
  readFileSync(
    "/home/ubuntu/upload/JLT_Agent_Supplier_Benefits_Directory_2026-12-23.csv"
  );
const upload = (bytes: string | Buffer) => ({
  source: "upload" as const,
  file: {
    fileName: "benefits.csv",
    base64: Buffer.from(bytes).toString("base64"),
  },
});
const csv = (rows: string[][]) =>
  rows
    .map(row => row.map(cell => `"${cell.replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
const source = (): AgentRateSourceRow =>
  structuredClone(SUPPLIED_BENEFIT_ROWS[0]);
const prepared = () => prepareAgentRateRows(SUPPLIED_BENEFIT_ROWS, [], []).rows;
const saved = (
  offer: SupplierIncentiveInput,
  overrides: Record<string, unknown> = {}
): SupplierIncentive =>
  supplierIncentiveSchema.parse({
    ...offer,
    id: "00000000-0000-4000-8000-000000000001",
    createdAt: "2026-12-23T12:00:00.000Z",
    updatedAt: "2026-12-23T12:00:00.000Z",
    ...overrides,
  });

describe("private supplied benefits CSV and source parity", () => {
  it("parses the unchanged original BOM CSV into all 63 seed rows and identical source keys", async () => {
    const bytes = original();
    expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      "e8ea89d354ac8c5a517d14878ebcc222ab9af89b2b6262df2f6609a9bb345a51"
    );
    const parsed = await parseAgentRatesSpreadsheet(upload(bytes));
    expect(parsed).toEqual(SUPPLIED_BENEFIT_ROWS);
    expect(parsed).toHaveLength(63);
    const rows = prepareAgentRateRows(parsed, [], []).rows;
    expect(rows).toEqual(prepared());
    expect(new Set(rows.map(row => row.sourceKey)).size).toBe(63);
    expect(
      rows.every(
        row =>
          !Object.hasOwn(row, "directory") &&
          Object.hasOwn(row.offer, "directory")
      )
    ).toBe(true);
  });

  it("strictly permits a separate benefits source and prepares it read-only against the bounded supplier projection", async () => {
    expect(
      prepareAgentRatesImportInputSchema.safeParse({ source: "benefits" })
        .success
    ).toBe(true);
    expect(
      prepareAgentRatesImportInputSchema.safeParse({
        source: "benefits",
        file: {},
      }).success
    ).toBe(false);
    expect(
      prepareAgentRatesImportInputSchema.safeParse({ source: "unknown" })
        .success
    ).toBe(false);
    const dialect = new MySqlDialect();
    const execute = vi.fn(async (statement: any) => {
      const query = dialect.sqlToQuery(statement);
      expect(query.sql).toBe(
        "SELECT id, name, publicWebsite AS website FROM suppliers WHERE isActive = 1 ORDER BY id LIMIT 501"
      );
      return [
        [{ id: 7, name: "Scenic Luxury Cruises & Tours", website: null }],
        [],
      ];
    });
    const result = await prepareAgentRatesImport(
      { source: "benefits" },
      { execute },
      { revision: 8, offers: [] }
    );
    expect(result.revision).toBe(8);
    expect(result.rows).toHaveLength(63);
    expect(result.sourceLabel).toBe("Supplied benefits directory (63 entries)");
    expect(result.rows[0].suggestions).toEqual([
      { id: 7, name: "Scenic Luxury Cruises & Tours", reason: "exact_name" },
    ]);
    expect(result.rows[0].offer).toMatchObject({
      supplierId: 7,
      sourceType: "supplier",
      supplierName: "Scenic Luxury Cruises & Tours",
    });
    expect(
      result.rows.slice(1).every(row => row.offer.supplierId === null)
    ).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    const uploaded = await prepareAgentRatesImport(
      upload(original()),
      { execute },
      { revision: 8, offers: [] }
    );
    expect(uploaded.rows).toEqual(result.rows);
  });

  it("preserves all 15 cells' meaningful content with labels, qualifications and explicit supplied provenance", () => {
    const rows = prepared();
    const raw = parseCsvRows(
      original()
        .toString("utf8")
        .replace(/^\uFEFF/, "")
    );
    expect(raw[0]).toEqual(BENEFITS_CSV_HEADERS);
    for (let i = 0; i < rows.length; i++) {
      const { offer, warnings } = rows[i];
      const retained = [
        ...Object.values(offer.directory!),
        offer.details,
        offer.eligibility,
        offer.accessInstructions,
        offer.lastChecked ?? "",
      ];
      for (const cell of raw[i + 1]) {
        const expected = offer.bookingCode
          ? cell
              .replace(
                new RegExp(`\\b${offer.bookingCode}\\b`, "g"),
                "the saved booking code"
              )
              .replace(
                /\bthe the saved booking code\b/gi,
                "the saved booking code"
              )
          : cell;
        expect(retained).toContain(expected);
      }
      const cells = raw[i + 1];
      const scrub = (cell: string) =>
        offer.bookingCode
          ? cell
              .replace(
                new RegExp(`\\b${offer.bookingCode}\\b`, "g"),
                "the saved booking code"
              )
              .replace(
                /\bthe the saved booking code\b/gi,
                "the saved booking code"
              )
          : cell;
      expect(offer.directory).toEqual({
        category: scrub(cells[0]),
        provider: scrub(cells[1]),
        programme: scrub(cells[2]),
        programmeStatus: scrub(cells[3]),
        benefitType: scrub(cells[4]),
        qualification: scrub(cells[6]),
        ukRelevance: scrub(cells[9]),
        reviewPoint: scrub(cells[10]),
        sourceUrl: scrub(cells[11]),
        sourceQuality: scrub(cells[12]),
        notes: scrub(cells[14]),
      });
      expect(offer.details).toBe(scrub(cells[5]));
      expect(offer.eligibility).toBe(scrub(cells[8]));
      expect(offer.accessInstructions).toBe(scrub(cells[7]));
      expect(offer.lastChecked).toBe("2026-12-23");
      expect(warnings.join(" ")).toContain("not independently verified");
      expect(warnings.join(" ")).toContain("not guaranteed current offers");
      expect(warnings.join(" ")).toContain(
        "no JLT eligibility or supplier contract is inferred"
      );
      expect(warnings.join(" ")).toContain("SUPPLIED");
      expect(offer.title).toContain(
        SUPPLIED_BENEFIT_ROWS[i].directory!.programme
      );
      expect(offer.accessUrl).toBeNull();
      expect(offer.status).toBe("draft");
      expect(offer.sourceType).toBe("external_provider");
      expect(offer.supplierId).toBeNull();
      expect(offer.sustainabilityRating).toBeNull();
      for (const date of [
        offer.bookingFrom,
        offer.bookingUntil,
        offer.travelFrom,
        offer.travelUntil,
      ])
        expect(date).toBeNull();
    }
  });

  it("retains ABTA uncertainty and ended/variable campaign examples rather than advertising guaranteed present benefits", () => {
    const rows = prepared();
    for (const company of [
      "Silversea",
      "Ambassador Cruise Line",
      "Jamaica Tourist Board",
    ]) {
      const row = rows.find(row => row.company === company)!;
      expect(row.offer.eligibility).toContain("ABTA");
      expect(row.warnings.join(" ")).toContain(
        "ABTA/accreditation requirements may prevent participation"
      );
    }
    const kuoni = rows.find(row => row.company === "Kuoni")!;
    expect(kuoni.offer.directory!.reviewPoint).toContain("ended 2026-12-18");
    expect(kuoni.warnings.join(" ")).toContain("not guaranteed current offers");
    expect(kuoni.offer.bookingUntil).toBeNull();
    const constantinou = rows.find(
      row => row.company === "Constantinou Bros Hotels"
    )!;
    expect(constantinou.offer.details).toContain("1 Jun 2026–31 May 2027");
    expect(constantinou.offer.bookingFrom).toBeNull();
    expect(constantinou.offer.bookingUntil).toBeNull();
    const rail = rows.find(row => row.company === "Railbookers")!;
    expect(rail.offer.eligibility).toContain("TIDS is not explicitly listed");
    expect(rail.offer.directory!.notes).toContain(
      "confirm host-agency credential acceptance first"
    );
  });

  it("classifies only explicit personal discounts/rates/concessions as agent rates, not points/free nights/FAM-only schemes", () => {
    const rows = prepared();
    for (const name of [
      "Celebrity Cruises",
      "Virgin Voyages",
      "MSC Cruises",
      "Ambassador Cruise Line",
      "Hyatt",
      "Meliá Hotels International",
      "RIU Hotels & Resorts",
      "Riviera Travel",
      "Railbookers",
      "Newmarket Holidays",
    ])
      expect(rows.find(row => row.company === name)?.offer.offerType).toBe(
        "agent_rate"
      );
    for (const name of [
      "Scenic Luxury Cruises & Tours",
      "P&O Cruises",
      "Cunard",
      "HX Expeditions",
      "Iberostar Hotels & Resorts",
      "Constantinou Bros Hotels",
      "Sandals & Beaches Resorts",
      "Domes Resorts",
      "Bedsonline",
      "RateHawk",
      "My Booking Rewards",
    ])
      expect(rows.find(row => row.company === name)?.offer.offerType).toBe(
        "incentive"
      );
    expect(
      rows.find(row => row.company === "Celebrity Cruises")?.offer.details
    ).toContain("reward points redeemable");
    expect(
      rows.every(row =>
        ["incentive", "agent_rate"].includes(row.offer.offerType)
      )
    ).toBe(true);
  });

  it("keeps an explicit Hyatt TRAVEL special-offer code private across all unguarded fields, without guessing uppercase accreditation words", () => {
    const hyatt = SUPPLIED_BENEFIT_ROWS.find(row => row.company === "Hyatt")!;
    const row = structuredClone(hyatt);
    row.website = "https://example.test/TRAVEL/reference";
    row.directory!.eligibility +=
      " Enter TRAVEL after approval. TRAVELLED is not the code.";
    row.directory!.notes += " TRAVEL";
    const proposal = prepareAgentRateRows([row], [], []).rows[0];
    expect(proposal.offer.bookingCode).toBe("TRAVEL");
    expect(
      JSON.stringify({
        ...proposal,
        offer: { ...proposal.offer, bookingCode: null },
      })
    ).not.toMatch(/\bTRAVEL\b/);
    expect(proposal.offer.eligibility).toContain("TRAVELLED");
    expect(proposal.offer.directory!.sourceUrl).toContain(
      "https://example.test/the saved booking code/reference"
    );
    expect(proposal.offer.accessInstructions).toContain(
      "Book the saved booking code special offer"
    );
    expect(proposal.offer.accessUrl).toBeNull();
    for (const company of [
      "Hard Rock Hotels / AIC Hotel Group",
      "Marriott International",
      "Railbookers",
    ])
      expect(
        prepared().find(row => row.company === company)?.offer.bookingCode
      ).toBeNull();
    const uncoded = source();
    uncoded.action =
      "Check FAM special offer opportunities and show IATA or TIDS credentials.";
    expect(
      prepareAgentRateRows([uncoded], [], []).rows[0].offer.bookingCode
    ).toBeNull();
  });

  it("does not invent a checked date from prose or optional missing source metadata", () => {
    const row = source();
    row.directory!.lastChecked = "";
    row.directory!.notes =
      "Review 2027-03-31. Future bookings 2027-01-01 to 2027-02-28.";
    const offer = prepareAgentRateRows([row], [], []).rows[0].offer;
    expect(offer).not.toHaveProperty("lastChecked");
    expect(offer.directory!.notes).toBe(row.directory!.notes);
    expect([
      offer.bookingFrom,
      offer.bookingUntil,
      offer.travelFrom,
      offer.travelUntil,
    ]).toEqual([null, null, null, null]);
  });

  it("preserves all original 58 source keys and offers byte-for-byte, including the protected Omni rate key", async () => {
    const rows = prepareAgentRateRows(SUPPLIED_AGENT_RATE_ROWS, [], []).rows;
    expect(rows).toHaveLength(58);
    expect(
      createHash("sha256")
        .update(rows.map(row => row.sourceKey).join("\n"))
        .digest("hex")
    ).toBe("13c5086d9a5c610a81856ad534f1018aa7d3c7972252e543af5ad090d8161d80");
    expect(
      createHash("sha256")
        .update(
          JSON.stringify(
            rows.map(row => ({ sourceKey: row.sourceKey, offer: row.offer }))
          )
        )
        .digest("hex")
    ).toBe("a2ddbc3847a7b8bba7be814b0869856966554c4589751d236c3deb8198c1a9b9");
    const omni = rows.find(row => row.company.startsWith("Omni"))!;
    expect(omni.sourceKey).toBe(
      "c3a1ad250822547ebb8bad75c5d9877a19bea8ccd7de79eccccb7ba949f1bba8"
    );
    expect(omni.offer.bookingCode).toBe(
      new URL(
        SUPPLIED_AGENT_RATE_ROWS.find(row =>
          row.company.startsWith("Omni")
        )!.website
      ).searchParams.get("rate_abbrv")
    );
    expect(omni.offer.accessUrl).toBeNull();
    expect(JSON.stringify({ ...omni.offer, bookingCode: null })).not.toContain(
      omni.offer.bookingCode!
    );
    const legacy = await parseAgentRatesSpreadsheet(
      upload(
        "Company,Website,Action,Rates\nExample,https://example.test/,Register,Discount"
      )
    );
    expect(legacy).toEqual([
      {
        rowNumber: 2,
        company: "Example",
        website: "https://example.test/",
        action: "Register",
        rates: "Discount",
      },
    ]);
    expect(prepareAgentRateRows(legacy, [], []).rows[0].sourceKey).toBe(
      createHash("sha256")
        .update(
          JSON.stringify([
            "Example",
            "https://example.test/",
            "Register",
            "Discount",
          ])
        )
        .digest("hex")
    );
  });
});

describe("bounded benefits CSV rejection", () => {
  const matrix = () =>
    parseCsvRows(
      original()
        .toString("utf8")
        .replace(/^\uFEFF/, "")
    );
  it.each([
    "wrong-header",
    "reordered-header",
    "extra-header",
    "short-row",
    "formula",
    "minus-formula",
    "markup",
    "control",
    "oversize-cell",
    "invalid-date",
    "excess-rows",
    "unclosed-quote",
    "invalid-utf8",
  ])(
    "rejects %s with bounded static guidance and no source/library leakage",
    async kind => {
      const rows = matrix().slice(0, 2);
      let bytes: string | Buffer;
      if (kind === "wrong-header") rows[0][0] = "Private SQL password";
      if (kind === "reordered-header")
        [rows[0][0], rows[0][1]] = [rows[0][1], rows[0][0]];
      if (kind === "extra-header") rows[0].push("Private SQL password");
      if (kind === "short-row") rows[1].pop();
      if (kind === "formula") rows[1][14] = "=HYPERLINK(Private SQL password)";
      if (kind === "minus-formula") rows[1][14] = "-1+2";
      if (kind === "markup")
        rows[1][14] = "<script>Private SQL password</script>";
      if (kind === "control") rows[1][14] = "Private\u0000SQL password";
      if (kind === "oversize-cell") rows[1][14] = "x".repeat(301);
      if (kind === "invalid-date") rows[1][13] = "2026-02-30";
      if (kind === "excess-rows")
        rows.push(...Array.from({ length: 100 }, () => rows[1]));
      bytes =
        kind === "unclosed-quote"
          ? csv(rows) + ',"Private SQL password'
          : kind === "invalid-utf8"
            ? Buffer.from([0xff, 0xff])
            : csv(rows);
      let caught: any;
      try {
        await parseAgentRatesSpreadsheet(upload(bytes));
      } catch (error) {
        caught = error;
      }
      expect(caught?.code).toBe("BAD_REQUEST");
      expect(caught.message.length).toBeLessThan(600);
      expect(caught.message).not.toContain("Private SQL password");
      expect(caught.message).not.toMatch(
        /mysql|stack|inflate|TextDecoder|ZodError/
      );
    }
  );
  it("accepts standard BOM/quoted commas and embedded linebreaks, real dates and empty checked dates", async () => {
    const rows = matrix().slice(0, 2);
    rows[1][14] = 'Supplied, quoted "note"\nwith a second line';
    rows[1][13] = "2028-02-29";
    const result = await parseAgentRatesSpreadsheet(
      upload("\uFEFF" + csv(rows))
    );
    expect(result[0].directory!.notes).toBe(rows[1][14]);
    expect(result[0].directory!.lastChecked).toBe("2028-02-29");
    rows[1][13] = "";
    expect(
      (await parseAgentRatesSpreadsheet(upload(csv(rows))))[0].directory!
        .lastChecked
    ).toBe("");
  });
});

describe("reviewed two-kind import contracts and exact programme identity", () => {
  it("permits reviewed draft/published incentives and agent rates, rejects customer promotions/archived/unreviewed publication, and retains hotel-only strictness", () => {
    for (const offerType of ["incentive", "agent_rate"] as const) {
      const offer = { ...prepared()[0].offer, offerType };
      expect(supplierIncentiveInputSchema.safeParse(offer).success).toBe(true);
      const input = {
        expectedRevision: 0,
        entries: [{ sourceKey: "a".repeat(64), reviewed: false, offer }],
      };
      expect(importAgentRatesInputSchema.safeParse(input).success).toBe(true);
      expect(
        importAgentRatesInputSchema.safeParse({
          ...input,
          entries: [
            { ...input.entries[0], offer: { ...offer, status: "published" } },
          ],
        }).success
      ).toBe(false);
      expect(
        importAgentRatesInputSchema.safeParse({
          ...input,
          entries: [
            {
              ...input.entries[0],
              reviewed: true,
              offer: { ...offer, status: "published" },
            },
          ],
        }).success
      ).toBe(true);
      expect(
        importAgentRatesInputSchema.safeParse({
          ...input,
          entries: [
            { ...input.entries[0], offer: { ...offer, status: "archived" } },
          ],
        }).success
      ).toBe(false);
      expect(
        supplierIncentiveInputSchema.safeParse({ ...offer, supplierId: 7 })
          .success
      ).toBe(false);
      expect(
        supplierIncentiveInputSchema.safeParse({
          ...offer,
          sourceType: "hotel_group",
        }).success
      ).toBe(offerType === "agent_rate");
    }
    const customer = {
      ...prepared()[0].offer,
      offerType: "customer_promotion",
    };
    expect(supplierIncentiveInputSchema.safeParse(customer).success).toBe(
      false
    );
    expect(
      importAgentRatesInputSchema.safeParse({
        expectedRevision: 0,
        entries: [
          {
            sourceKey: "b".repeat(64),
            reviewed: true,
            offer: { ...customer, sourceType: "supplier", supplierId: 7 },
          },
        ],
      }).success
    ).toBe(false);
  });

  it("finds duplicate identities across both eligible kinds while preserving distinct programmes at the same provider", () => {
    const row = source();
    const first = prepareAgentRateRows([row], [], []).rows[0];
    const existing = saved({ ...first.offer, offerType: "agent_rate" });
    expect(
      prepareAgentRateRows([row], [], [existing]).rows[0].duplicateOfferId
    ).toBe(existing.id);
    row.directory!.programme = "A separate programme";
    const different = prepareAgentRateRows([row], [], [existing]).rows[0];
    expect(different.duplicateOfferId).toBeUndefined();
    expect(agentRateProgrammeIdentity(different.offer)).not.toBe(
      agentRateProgrammeIdentity(existing)
    );
    expect(
      agentRateProgrammeIdentity({
        ...first.offer,
        accessUrl: "https://example.test/one",
      })
    ).not.toBe(
      agentRateProgrammeIdentity({
        ...first.offer,
        accessUrl: "https://example.test/two",
      })
    );
    const updatedEvidence = source();
    updatedEvidence.directory!.notes += " Updated supplied caveat.";
    expect(
      prepareAgentRateRows([updatedEvidence], [], []).rows[0].sourceKey
    ).not.toBe(first.sourceKey);
  });
});

// SQL boundary only: all authority, registry validation, CAS/audit and duplicate logic execute in the actual store.
class BenefitsSqlDouble {
  state: Record<string, any> | undefined;
  statements: string[] = [];
  casFails = false;
  finalActorActive = true;
  private dialect = new MySqlDialect();
  async execute(statement: any) {
    return this.query(statement, false, { state: this.state });
  }
  async query(
    statement: any,
    tx: boolean,
    snapshot: { state?: Record<string, any> }
  ): Promise<any> {
    const { sql, params } = this.dialect.sqlToQuery(statement);
    this.statements.push(sql);
    if (sql.startsWith("SELECT datasetId"))
      return [
        snapshot.state
          ? [
              {
                datasetId: SUPPLIER_INCENTIVES_NAMESPACE,
                mode: "live",
                ownerUserId: 0,
                stateVersion: snapshot.state.revision,
                stateBytes: Buffer.byteLength(JSON.stringify(snapshot.state)),
                state: structuredClone(snapshot.state),
              },
            ]
          : [],
        [],
      ];
    if (sql.startsWith("SELECT id, role")) {
      expect(tx).toBe(true);
      expect(sql).toContain("FOR UPDATE");
      return [
        [
          {
            ...admin,
            isActive: this.finalActorActive ? 1 : 0,
            mustChangePassword: 0,
          },
        ],
        [],
      ];
    }
    if (/^(INSERT IGNORE|UPDATE management_hq_datasets)/.test(sql)) {
      expect(tx).toBe(true);
      if (this.casFails) return [{ affectedRows: 0 }];
      if (sql.startsWith("UPDATE")) {
        expect(sql).toContain("stateVersion = ?");
        expect(snapshot.state?.revision).toBe(params[4]);
        snapshot.state = JSON.parse(String(params[1]));
      } else snapshot.state = JSON.parse(String(params[2]));
      return [{ affectedRows: 1 }];
    }
    throw new Error("Unexpected SQL in isolated benefits test");
  }
  async transaction<T>(
    work: (tx: any) => Promise<T>,
    options: any
  ): Promise<T> {
    expect(options).toEqual({ isolationLevel: "read committed" });
    const snapshot = { state: structuredClone(this.state) };
    const result = await work({
      execute: (statement: any) => this.query(statement, true, snapshot),
    });
    this.state = snapshot.state;
    return result;
  }
}
const admin = {
  id: 12,
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  email: "synthetic@example.test",
};
const authority = async () => ({ ...admin });
const storeFor = (db: BenefitsSqlDouble) =>
  createSupplierIncentivesStore({
    getDb: async () => db,
    now: () => new Date("2026-12-23T12:00:00.000Z"),
  });
const entry = (offer: SupplierIncentiveInput, key: string) => ({
  sourceKey: key.repeat(64),
  reviewed: false,
  offer,
});

describe("actual atomic two-kind bulk import with SQL-only doubles", () => {
  it("commits mixed incentives/rates once with revision+N, per-offer audit and final fresh authority", async () => {
    const db = new BenefitsSqlDouble();
    const rows = prepared();
    const entries = [rows[0], rows.find(row => row.company === "Hyatt")!].map(
      row => ({ sourceKey: row.sourceKey, reviewed: false, offer: row.offer })
    );
    const result = await storeFor(db).importAgentRates(
      { expectedRevision: 0, entries },
      authority
    );
    expect(result.revision).toBe(2);
    expect(result.offers.map(offer => offer.offerType)).toEqual([
      "incentive",
      "agent_rate",
    ]);
    expect(db.state!.history).toHaveLength(2);
    expect(
      db.state!.history.every(
        (action: any) => action.action === "created" && action.actorId === 12
      )
    ).toBe(true);
    expect(
      db.statements.filter(sql => /^(INSERT|UPDATE)/.test(sql))
    ).toHaveLength(1);
    expect(db.statements.at(-1)).toContain("FROM users");
    expect(db.statements.join(" ")).not.toMatch(
      /INSERT.*suppliers|UPDATE.*suppliers|community/i
    );
  });

  it.each(["incentive", "agent_rate"] as const)(
    "rejects an existing %s programme when reclassified, and permits a distinct same-provider programme",
    async offerType => {
      const db = new BenefitsSqlDouble();
      const store = storeFor(db);
      const offer = { ...prepared()[0].offer, offerType };
      await store.importAgentRates(
        { expectedRevision: 0, entries: [entry(offer, "a")] },
        authority
      );
      const before = structuredClone(db.state);
      await expect(
        store.importAgentRates(
          {
            expectedRevision: 1,
            entries: [
              entry(
                {
                  ...offer,
                  offerType:
                    offerType === "incentive" ? "agent_rate" : "incentive",
                },
                "b"
              ),
            ],
          },
          authority
        )
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(db.state).toEqual(before);
      const result = await store.importAgentRates(
        {
          expectedRevision: 1,
          entries: [entry({ ...offer, title: "A distinct programme" }, "c")],
        },
        authority
      );
      expect(result.revision).toBe(2);
    }
  );

  it("rejects intra-batch cross-type programme repeats atomically", async () => {
    const db = new BenefitsSqlDouble();
    const offer = prepared()[0].offer;
    await expect(
      storeFor(db).importAgentRates(
        {
          expectedRevision: 0,
          entries: [
            entry(offer, "a"),
            entry({ ...offer, offerType: "agent_rate" }, "b"),
          ],
        },
        authority
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.state).toBeUndefined();
    expect(
      db.statements.filter(sql => /^(INSERT|UPDATE)/.test(sql))
    ).toHaveLength(0);
  });

  it.each(["stale", "cas", "final-authority"])(
    "rolls back the complete mixed batch on %s without retry",
    async kind => {
      const db = new BenefitsSqlDouble();
      const rows = prepared();
      const entries = [
        entry(rows[0].offer, "a"),
        entry(rows.find(row => row.company === "Hyatt")!.offer, "b"),
      ];
      if (kind === "cas") db.casFails = true;
      if (kind === "final-authority") db.finalActorActive = false;
      await expect(
        storeFor(db).importAgentRates(
          { expectedRevision: kind === "stale" ? 1 : 0, entries },
          authority
        )
      ).rejects.toMatchObject({
        code: kind === "final-authority" ? "FORBIDDEN" : "CONFLICT",
      });
      expect(db.state).toBeUndefined();
      expect(
        db.statements.filter(sql => /^(INSERT|UPDATE)/.test(sql)).length
      ).toBeLessThanOrEqual(1);
    }
  );
});
