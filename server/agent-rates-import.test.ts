import { describe, expect, it, vi } from "vitest";
import { deflateRawSync } from "node:zlib";
import {
  parseAgentRatesSpreadsheet,
  validateAgentRatesZip,
} from "./agent-rates-spreadsheet";
import {
  prepareAgentRateRows,
  readAgentRateMatchingSuppliers,
  agentRateProgrammeIdentity,
} from "./agent-rates-import";
import { SUPPLIED_AGENT_RATE_ROWS } from "./agent-rates-supplied";
import {
  importAgentRatesInputSchema,
  prepareAgentRatesImportInputSchema,
  type AgentRateSourceRow,
} from "../shared/agent-rates-import";
import {
  buildSupplierIncentiveList,
  supplierIncentiveInputSchema,
  supplierIncentiveSchema,
  supplierIncentiveSupplierKey,
} from "../shared/supplier-incentives";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const row = (
  overrides: Partial<AgentRateSourceRow> = {}
): AgentRateSourceRow => ({
  rowNumber: 2,
  company: "Example Travel",
  website: "https://example.test/",
  action: "Register with provider",
  rates: "Discounted rates subject to availability",
  ...overrides,
});
const upload = (bytes: Buffer | string, fileName = "rates.csv") => ({
  source: "upload" as const,
  file: { fileName, base64: Buffer.from(bytes).toString("base64") },
});
const csv = (body = "Example Travel,https://example.test/,Register,Discount") =>
  `Hotel Group / Company,Website,Action,Agent Rates\n${body}`;
const crc = (bytes: Buffer) => {
  let n = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    n ^= bytes[i];
    for (let j = 0; j < 8; j++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  }
  return (n ^ 0xffffffff) >>> 0;
};
function zip(
  entries: Record<string, string>,
  change?: (central: Buffer, i: number) => void
): Buffer {
  const locals: Buffer[] = [],
    centrals: Buffer[] = [];
  let offset = 0;
  Object.entries(entries).forEach(([name, text], i) => {
    const data = Buffer.from(text),
      packed = deflateRawSync(data),
      nameBytes = Buffer.from(name),
      local = Buffer.alloc(30),
      central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc(data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    change?.(central, i);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  });
  const central = Buffer.concat(centrals),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
function workbook(worksheet?: string, extras: Record<string, string> = {}) {
  const data = [
    ["Hotel Group / Company", "Website", "Action", "Agent Rates"],
    ["Example Travel", "https://example.test/", "Register", "Discount"],
  ];
  const sheet =
    worksheet ??
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${data.map((r, i) => `<row r="${i + 1}">${r.map((s, j) => `<c r="${String.fromCharCode(65 + j)}${i + 1}" t="inlineStr"><is><t>${xmlEscape(s)}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`;
  return zip({
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    "xl/workbook.xml":
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Agent Rates" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": sheet,
    ...extras,
  });
}
const saved = (overrides: Record<string, unknown> = {}) =>
  supplierIncentiveSchema.parse({
    ...prepareAgentRateRows([row()], [], []).rows[0].offer,
    status: "published",
    eligibility: "Reviewed eligible members",
    id: "00000000-0000-4000-8000-000000000001",
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    ...overrides,
  });

describe("bounded raw Agent Rates spreadsheet parser", () => {
  it("parses the original four header labels and quoted CSV cells with no interpretation", async () => {
    expect(
      await parseAgentRatesSpreadsheet(
        upload(
          csv(
            '"Example, Travel",https://example.test/,"Register\nwith provider",Discount'
          )
        )
      )
    ).toEqual([
      row({
        company: "Example, Travel",
        action: "Register\nwith provider",
        rates: "Discount",
      }),
    ]);
    expect(
      (
        await parseAgentRatesSpreadsheet(
          upload("Company,Website,Action,Rates\nExample,,,Discount")
        )
      )[0].company
    ).toBe("Example");
  });
  it("uses the actual pinned named readSheet raw-row API on a bounded XLSX", async () => {
    const bytes = workbook();
    validateAgentRatesZip(bytes);
    expect(
      await parseAgentRatesSpreadsheet(upload(bytes, "rates.xlsx"))
    ).toEqual([row({ action: "Register", rates: "Discount" })]);
  });
  it.each([
    "Company,Website,Action,Wrong\nExample,,,Rate",
    "Company,Website,Action,Rates,Extra\nExample,,,Rate,x",
    csv("Example,,,=HYPERLINK(unsafe)"),
    csv('Example,,,"<script>"'),
    csv('Example,,,"unclosed'),
    csv("Example,,," + "x".repeat(3001)),
    csv(Array.from({ length: 101 }, () => "Example,,,Rate").join("\n")),
    csv(",,,Rate"),
  ])("rejects malformed/oversize/active CSV input %#", async text => {
    await expect(
      parseAgentRatesSpreadsheet(upload(text))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("bounds canonical base64 bytes and filenames before parsing", async () => {
    expect(
      prepareAgentRatesImportInputSchema.safeParse(
        upload(Buffer.alloc(2 * 1024 * 1024))
      ).success
    ).toBe(true);
    expect(
      prepareAgentRatesImportInputSchema.safeParse(
        upload(Buffer.alloc(2 * 1024 * 1024 + 1))
      ).success
    ).toBe(false);
    expect(
      prepareAgentRatesImportInputSchema.safeParse(
        upload(csv(), "../rates.csv")
      ).success
    ).toBe(false);
    await expect(
      parseAgentRatesSpreadsheet({
        source: "upload",
        file: { fileName: "rates.csv", base64: "Zh==" },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("rejects expanded data, too many entries, ZIP64, encryption and lying central sizes before XLSX parsing", async () => {
    const fixtures = [
      zip({
        "[Content_Types].xml": "x",
        "xl/workbook.xml": "x",
        "large.xml": "x".repeat(8 * 1024 * 1024),
      }),
      zip(
        Object.fromEntries(
          Array.from({ length: 65 }, (_, i) => [`${i}.xml`, "x"])
        )
      ),
      zip({ "[Content_Types].xml": "x" }, c => c.writeUInt32LE(0xffffffff, 24)),
      zip({ "[Content_Types].xml": "x" }, c => c.writeUInt16LE(1, 8)),
      zip({ "[Content_Types].xml": "x" }, c => c.writeUInt32LE(0, 24)),
    ];
    for (const bytes of fixtures)
      await expect(
        parseAgentRatesSpreadsheet(upload(bytes, "rates.xlsx"))
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it.each([
    '<worksheet><sheetData><row r="99999999"><c r="A99999999"/></row></sheetData></worksheet>',
    '<worksheet><sheetData><row r="2"><c r="XFD2"/></row></sheetData></worksheet>',
    '<worksheet><sheetData><row r="2"><c r="A2"><f>HYPERLINK("https://example.test")</f></c></row></sheetData></worksheet>',
    '<!DOCTYPE worksheet [<!ENTITY test SYSTEM "https://example.test/">]><worksheet/>',
  ])(
    "rejects adversarial worksheet allocation, formulas and XML entities %#",
    async sheet => {
      await expect(
        parseAgentRatesSpreadsheet(upload(workbook(sheet), "rates.xlsx"))
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  );
  it("rejects macros and external workbook relationships, never fetching hyperlinks", async () => {
    for (const extras of [
      { "xl/vbaProject.bin": "macro" },
      {
        "xl/_rels/external.xml.rels":
          '<Relationships><Relationship Type="externalLink" TargetMode="External" Target="https://example.test/private"/></Relationships>',
      },
    ])
      await expect(
        parseAgentRatesSpreadsheet(
          upload(workbook(undefined, extras), "rates.xlsx")
        )
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("private deterministic Agent Rates proposals", () => {
  it("prepares all 58 supplied rows with unique full-name linking and without invented eligibility/dates or source leakage", () => {
    const result = prepareAgentRateRows(
      SUPPLIED_AGENT_RATE_ROWS,
      [
        {
          id: 7,
          name: "Staff Travel Voyage",
          website: "https://stafftravel.voyage/",
        },
      ],
      []
    );
    expect(result.rows).toHaveLength(58);
    expect(
      result.rows.every(
        r =>
          (r.offer.supplierId === 7
            ? r.offer.sourceType === "supplier"
            : r.offer.supplierId === null &&
              r.offer.sourceType === "external_provider") &&
          r.offer.status === "draft" &&
          !r.offer.eligibility &&
          r.offer.bookingFrom === null &&
          r.offer.bookingUntil === null &&
          r.offer.lastChecked === undefined
      )
    ).toBe(true);
    expect(result.rows[0].suggestions).toEqual([
      { id: 7, name: "Staff Travel Voyage", reason: "exact_name" },
    ]);
    expect(result.rows[0].offer).toMatchObject({
      supplierId: 7,
      sourceType: "supplier",
    });
    expect(result.rows.filter(r => r.offer.supplierId !== null)).toHaveLength(
      1
    );
    expect(result.rows[0].offer.accessUrl).toBe("https://stafftravel.voyage/");
    expect(JSON.stringify(result)).not.toMatch(
      /inteletravel|back\s*office|busch\s*gardens/i
    );
    expect(
      result.rows.find(r => r.company.startsWith("Marriott"))?.offer.details
    ).toContain("Ritz Carlton");
  });
  it("extracts explicit codes into the protected bookingCode only, retains conditions, and flags embedded rate links", () => {
    const result = prepareAgentRateRows(SUPPLIED_AGENT_RATE_ROWS, [], []).rows;
    const coded = result.filter(r => r.offer.bookingCode);
    expect(coded.filter(r => !r.company.startsWith("Omni"))).toHaveLength(11);
    expect(coded.filter(r => r.company.startsWith("Omni"))).toHaveLength(1);
    for (const r of coded) {
      expect(r.offer.accessInstructions).toContain("the saved booking code");
      expect(r.offer.accessInstructions).not.toContain(r.offer.bookingCode!);
      expect(r.offer.details).not.toMatch(
        new RegExp(`\\b${r.offer.bookingCode!}\\b`)
      );
    }
    expect(
      result.find(r => r.company.startsWith("Radisson"))?.offer.details
    ).toContain("180");
    const omni = result.find(r => r.company.startsWith("Omni"))!;
    expect(omni.offer.accessUrl).toBeNull();
    expect(omni.warnings.join(" ")).toContain("rate/access parameter");
  });
  it("preserves the genuine supplied URL rate code privately without inventing a replacement booking link", () => {
    const original = SUPPLIED_AGENT_RATE_ROWS.find(r =>
      r.company.startsWith("Omni")
    )!;
    const suppliedCode = new URL(original.website).searchParams.get(
      "rate_abbrv"
    );
    const prepared = prepareAgentRateRows([original], [], []).rows[0];
    expect(suppliedCode).toBeTruthy();
    expect(prepared.offer.bookingCode).toBe(suppliedCode);
    expect(prepared.offer.accessUrl).toBeNull();
    expect(prepared.offer.accessInstructions).toContain(
      "the saved booking code"
    );
    expect(prepared.offer.accessInstructions).toContain(
      "Confirm the current booking link"
    );
    expect(
      JSON.stringify({ ...prepared.offer, bookingCode: null })
    ).not.toContain(suppliedCode!);
    expect(prepared.warnings.join(" ")).toContain("rate/access parameter");
    const ambiguousUrl = new URL(original.website);
    ambiguousUrl.searchParams.append("rate_abbrv", "ANOTHER");
    const ambiguous = { ...original, website: ambiguousUrl.toString() };
    expect(
      prepareAgentRateRows([ambiguous], [], []).rows[0].offer.bookingCode
    ).toBeNull();
  });
  it("normalizes agency-specific source cells deterministically and excludes Busch Gardens", () => {
    const original = row({
      company: "Staff Travel Voyage",
      website: "https://stafftravel.voyage/inteletravel",
      action: "Use InteleTravel Back Office",
    });
    const cleaned = row({
      company: "Staff Travel Voyage",
      website: "https://stafftravel.voyage/",
      action: "Use",
    });
    expect(prepareAgentRateRows([original], [], []).rows[0].sourceKey).toBe(
      prepareAgentRateRows([cleaned], [], []).rows[0].sourceKey
    );
    const placeholder = row({ website: "Details in Back Office" });
    expect(prepareAgentRateRows([placeholder], [], []).rows[0].sourceKey).toBe(
      prepareAgentRateRows([row({ website: "" })], [], []).rows[0].sourceKey
    );
    expect(
      prepareAgentRateRows(
        [
          row({
            company: "Example [Brand\r\nCollection]",
            rates: "Discount\r\nwith conditions",
          }),
        ],
        [],
        []
      ).rows[0].sourceKey
    ).toBe(
      prepareAgentRateRows(
        [
          row({
            company: "Example [Brand\nCollection]",
            rates: "Discount\nwith conditions",
          }),
        ],
        [],
        []
      ).rows[0].sourceKey
    );
    expect(
      prepareAgentRateRows([row({ company: "Busch-Gardens" })], [], [])
    ).toEqual({ rows: [], omitted: 1 });
    expect(
      JSON.stringify(prepareAgentRateRows([original], [], []))
    ).not.toMatch(/inteletravel|back\s*office/i);
  });
  it("automatically links only a unique full-name match while retaining domain/similar suggestions as optional aids", () => {
    const suppliers = [
      { id: 1, name: "Example Travel", website: null },
      { id: 2, name: "Other", website: "https://www.example.test/other" },
      { id: 3, name: "Example Travel Group", website: null },
    ];
    const result = prepareAgentRateRows([row()], suppliers, []).rows[0];
    expect(result.offer).toMatchObject({
      supplierId: 1,
      sourceType: "supplier",
      supplierName: "Example Travel",
    });
    expect(
      prepareAgentRateRows([row()], suppliers.slice(1), []).rows[0].offer
        .supplierId
    ).toBeNull();
    expect(result.suggestions.map(s => s.reason)).toEqual([
      "exact_name",
      "same_domain",
      "similar_name",
    ]);
  });
  it("flags repeated source keys and exact programmes without collapsing distinct PortAventura programmes", () => {
    const proposals = prepareAgentRateRows(
      SUPPLIED_AGENT_RATE_ROWS,
      [],
      []
    ).rows.filter(r => r.company.startsWith("PortAventura"));
    expect(proposals).toHaveLength(2);
    expect(proposals[0].sourceKey).not.toBe(proposals[1].sourceKey);
    expect(agentRateProgrammeIdentity(proposals[0].offer)).not.toBe(
      agentRateProgrammeIdentity(proposals[1].offer)
    );
    const source = prepareAgentRateRows([row()], [], []).rows[0];
    expect(
      prepareAgentRateRows(
        [row()],
        [],
        [saved({ importSourceKey: source.sourceKey, title: "Edited title" })]
      ).rows[0].duplicateOfferId
    ).toBeDefined();
    expect(
      prepareAgentRateRows([row()], [], [saved()]).rows[0].duplicateOfferId
    ).toBeDefined();
  });
  it("fails preparation on an incomplete, oversized, duplicate or unreadable projection, never calls it unmatched", async () => {
    const dialect = new MySqlDialect();
    const execute = vi.fn(async (sql: any) => {
      const q = dialect.sqlToQuery(sql);
      expect(q.sql).toBe(
        "SELECT id, name, publicWebsite AS website FROM suppliers WHERE isActive = 1 ORDER BY id LIMIT 501"
      );
      expect(q.sql).not.toMatch(/password|tradeWebsite|notes|credentials/i);
      return [
        [{ id: 1, name: "Example", website: "https://example.test/" }],
        [],
      ];
    });
    expect(await readAgentRateMatchingSuppliers({ execute })).toEqual([
      { id: 1, name: "Example", website: "https://example.test/" },
    ]);
    for (const value of [
      null,
      [[{ id: 1, name: "Example" }], []],
      [
        Array.from({ length: 501 }, (_, i) => ({
          id: i + 1,
          name: "Example",
          website: null,
        })),
        [],
      ],
      [
        [
          { id: 1, name: "Example", website: null },
          { id: 1, name: "Example", website: null },
        ],
        [],
      ],
    ]) {
      await expect(
        readAgentRateMatchingSuppliers({ execute: async () => value })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    }
    await expect(
      readAgentRateMatchingSuppliers({
        execute: async () => {
          throw new Error("private failure");
        },
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
});

describe("backward-compatible shared import and catalogue contracts", () => {
  it("keeps legacy hotel keys and missing metadata while adding external category filtering from the full catalogue", () => {
    const hotel = saved({ sourceType: "hotel_group", supplierName: "Legacy" });
    const external = saved({
      id: "00000000-0000-4000-8000-000000000002",
      rateCategory: "attractions",
      lastChecked: "2026-12-23",
    });
    expect(supplierIncentiveSupplierKey(hotel)).toBe("hotel_group:Legacy");
    expect(supplierIncentiveSupplierKey(external)).toBe(
      "external_provider:Example Travel"
    );
    const result = buildSupplierIncentiveList(
      [hotel, external],
      { rateCategory: "attractions" },
      new Date("2026-12-23T00:00:00Z")
    );
    expect(result.items).toHaveLength(1);
    expect(result.categories).toEqual([
      { key: "attractions", name: "Attractions" },
    ]);
    expect(hotel).not.toHaveProperty("rateCategory");
    expect(hotel).not.toHaveProperty("lastChecked");
  });
  it("enforces record-only import keys, external semantics and individually reviewed valid publication", () => {
    const offer = prepareAgentRateRows([row()], [], []).rows[0].offer;
    expect(
      supplierIncentiveInputSchema.safeParse({
        ...offer,
        importSourceKey: "a".repeat(64),
      }).success
    ).toBe(false);
    for (const change of [
      { supplierId: 3 },
      { offerType: "customer_promotion" },
      { lastChecked: "2026-02-30" },
    ])
      expect(
        supplierIncentiveInputSchema.safeParse({ ...offer, ...change }).success
      ).toBe(false);
    const input = {
      expectedRevision: 0,
      entries: [{ sourceKey: "a".repeat(64), reviewed: false, offer }],
    };
    expect(importAgentRatesInputSchema.safeParse(input).success).toBe(true);
    expect(
      importAgentRatesInputSchema.safeParse({
        ...input,
        entries: [...input.entries, ...input.entries],
      }).success
    ).toBe(false);
    expect(
      importAgentRatesInputSchema.safeParse({
        ...input,
        entries: [
          {
            ...input.entries[0],
            offer: {
              ...offer,
              status: "published",
              eligibility: "Reviewed agents",
            },
          },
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
            offer: {
              ...offer,
              status: "published",
              eligibility: "Reviewed agents",
            },
          },
        ],
      }).success
    ).toBe(true);
  });
});
