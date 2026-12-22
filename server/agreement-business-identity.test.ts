import { describe, expect, it } from "vitest";
import {
  businessIdentityEqual,
  businessIdentitySchema,
  type AgreementBusinessIdentity,
} from "../shared/agreement-business-identity";

const company = {
  businessType: "company" as const,
  legalName: "Example International Limited",
  tradingName: "Example Travel",
  businessAddress: "42 Test Road\nExample City\nCountry",
  companyNumber: "Foreign-register / ABC-123",
  signerRole: "Director",
  authorityConfirmed: true as const,
};

describe("agreement contracting identity schema", () => {
  it("trims all supplied text and retains a non-UK registration number verbatim", () => {
    const supplied = Object.fromEntries(
      Object.entries(company).map(([key, value]) => [
        key,
        typeof value === "string" && key !== "businessType"
          ? `  ${value}  `
          : value,
      ])
    );
    expect(businessIdentitySchema.parse(supplied)).toEqual(company);
  });

  it("canonicalizes omitted, empty and whitespace optional strings to absent keys", () => {
    for (const value of [undefined, "", "   "]) {
      const parsed = businessIdentitySchema.parse({
        ...company,
        businessType: "sole_trader",
        tradingName: value,
        companyNumber: value,
      });
      expect(parsed).not.toHaveProperty("tradingName");
      expect(parsed).not.toHaveProperty("companyNumber");
      expect(JSON.stringify(parsed)).not.toContain("tradingName");
    }
  });

  it.each(["sole_trader", "other"] as const)(
    "permits %s without a company number",
    businessType => {
      const { companyNumber: _companyNumber, ...values } = company;
      expect(
        businessIdentitySchema.parse({ ...values, businessType }).businessType
      ).toBe(businessType);
    }
  );

  it.each([undefined, "", "   "])(
    "requires a nonempty company number, including %j",
    companyNumber => {
      const result = businessIdentitySchema.safeParse({
        ...company,
        companyNumber,
      });
      expect(result.success).toBe(false);
      if (!result.success)
        expect(result.error.issues).toContainEqual(
          expect.objectContaining({ path: ["companyNumber"] })
        );
    }
  );

  it.each(["sole_trader", "other"] as const)(
    "rejects a nonempty company number for %s",
    businessType => {
      expect(
        businessIdentitySchema.safeParse({ ...company, businessType }).success
      ).toBe(false);
    }
  );

  it.each([undefined, false, "true", 1])(
    "requires explicit true authority, not %j",
    authorityConfirmed => {
      expect(
        businessIdentitySchema.safeParse({ ...company, authorityConfirmed })
          .success
      ).toBe(false);
    }
  );

  it.each([
    "businessType",
    "legalName",
    "businessAddress",
    "signerRole",
    "authorityConfirmed",
  ])("requires %s", key => {
    const supplied: Record<string, unknown> = { ...company };
    delete supplied[key];
    expect(businessIdentitySchema.safeParse(supplied).success).toBe(false);
  });

  it.each([
    ["legalName", 2, 200],
    ["tradingName", 0, 200],
    ["businessAddress", 5, 1000],
    ["companyNumber", 1, 50],
    ["signerRole", 2, 100],
  ] as const)("enforces %s bounds after trimming", (key, minimum, maximum) => {
    expect(
      businessIdentitySchema.safeParse({
        ...company,
        [key]: "x".repeat(maximum),
      }).success
    ).toBe(true);
    expect(
      businessIdentitySchema.safeParse({
        ...company,
        [key]: "x".repeat(maximum + 1),
      }).success
    ).toBe(false);
    if (minimum > 0)
      expect(
        businessIdentitySchema.safeParse({
          ...company,
          [key]: "x".repeat(minimum - 1),
        }).success
      ).toBe(false);
  });

  it("rejects unknown fields and business types", () => {
    expect(
      businessIdentitySchema.safeParse({
        ...company,
        legalStatusVerified: true,
      }).success
    ).toBe(false);
    expect(
      businessIdentitySchema.safeParse({
        ...company,
        businessType: "partnership",
      }).success
    ).toBe(false);
  });

  it("rejects every unsupported ASCII control, including leading/trailing controls before trimming", () => {
    for (const key of [
      "legalName",
      "tradingName",
      "businessAddress",
      "companyNumber",
      "signerRole",
    ] as const) {
      for (const code of [...Array.from({ length: 32 }, (_, n) => n), 127]) {
        if (key === "businessAddress" && code === 10) continue;
        const control = String.fromCharCode(code);
        for (const value of [
          `${control}${company[key]}`,
          `${company[key]}${control}`,
          `valid${control}value`,
        ])
          expect(
            businessIdentitySchema.safeParse({ ...company, [key]: value })
              .success,
            `${key} code ${code}`
          ).toBe(false);
      }
    }
    expect(businessIdentitySchema.parse(company).businessAddress).toContain(
      "\n"
    );
  });
});

describe("canonical business identity replay equality", () => {
  it("distinguishes historical absence from a supplied identity", () => {
    expect(businessIdentityEqual()).toBe(true);
    expect(businessIdentityEqual(undefined, company)).toBe(false);
    expect(businessIdentityEqual(company, undefined)).toBe(false);
  });
  it("ignores key order, normalized whitespace and empty optional fields", () => {
    const { companyNumber: _number, tradingName: _trading, ...base } = company;
    const a = { ...base, businessType: "sole_trader" as const };
    const b = {
      ...a,
      legalName: ` ${a.legalName} `,
      tradingName: "  ",
      companyNumber: "",
    };
    expect(businessIdentityEqual(a, b)).toBe(true);
    expect(businessIdentityEqual(b, a)).toBe(true);
    expect(
      businessIdentityEqual(
        company,
        Object.fromEntries(
          Object.entries(company).reverse()
        ) as AgreementBusinessIdentity
      )
    ).toBe(true);
  });
  it("compares every approved field without changing case or punctuation", () => {
    const changes: Partial<AgreementBusinessIdentity>[] = [
      { legalName: company.legalName.toUpperCase() },
      { tradingName: undefined },
      { businessAddress: "Other address" },
      { companyNumber: "Different foreign number" },
      { signerRole: "Owner" },
      { businessType: "other", companyNumber: undefined },
    ];
    for (const change of changes)
      expect(businessIdentityEqual(company, { ...company, ...change })).toBe(
        false
      );
    expect(
      businessIdentityEqual(company, {
        ...company,
        authorityConfirmed: false,
      } as any)
    ).toBe(false);
  });
});
