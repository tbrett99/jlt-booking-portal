// @vitest-environment happy-dom
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import fixture from "./fixtures/approved-agent-terms-v5-december-2026.json";
import * as current from "../client/src/pages/policyData";
import {
  FULL_TERMS_SECTIONS,
  CODE_OF_CONDUCT_SECTIONS,
  APPENDIX_SECTIONS,
  V5_FRONT_MATTER_HTML,
  V5_SOURCE_PDF_SHA256,
  V5_SOURCE_PDF_URL,
  V5_SOURCE_PDF_PAGES,
} from "../shared/policyDataDecember2026";
import {
  CURRENT_POLICY_REVISION,
  MAY_2026_POLICY_BASELINE,
  NOVEMBER_2026_POLICY_REVISION,
  PRIVACY_POLICY_LAST_UPDATED,
} from "../shared/policy-revision";

const originalSha256 =
  "6763c7608fc4a86f90d9ab0560f5371e560367a4e28dce20051fd42727d30d3f";
const text = (html: string) => {
  const template = document.createElement("template");
  template.innerHTML = html;
  return (template.content.textContent ?? "").replace(/\s+/g, " ").trim();
};

describe("approved December 2026 V5 reference source", () => {
  it("serves the exact original approved 33-page PDF, not a regenerated or signed replacement", async () => {
    expect(V5_SOURCE_PDF_URL).toBe(
      "/documents/JLT_Group_Full_Agent_Terms_V5_December_2026_APPROVED.pdf"
    );
    const bytes = readFileSync(
      resolve(process.cwd(), `client/public${V5_SOURCE_PDF_URL}`)
    );
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      originalSha256
    );
    expect(V5_SOURCE_PDF_SHA256).toBe(originalSha256);
    expect(V5_SOURCE_PDF_PAGES).toBe(33);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(33);
    expect(fixture.sourcePdfSha256).toBe(originalSha256);
    expect(fixture.sourcePdfPages).toBe(33);
  });

  it("uses one exact current V5 collection throughout the reference page and support passages", () => {
    expect(current.FULL_TERMS_SECTIONS).toBe(FULL_TERMS_SECTIONS);
    expect(current.CODE_OF_CONDUCT_SECTIONS).toBe(CODE_OF_CONDUCT_SECTIONS);
    expect(current.APPENDIX_SECTIONS).toBe(APPENDIX_SECTIONS);
    expect(FULL_TERMS_SECTIONS).toEqual(fixture.terms);
    expect(CODE_OF_CONDUCT_SECTIONS).toEqual(fixture.conduct);
    expect(APPENDIX_SECTIONS).toEqual(fixture.appendices);
    expect(V5_FRONT_MATTER_HTML).toBe(fixture.frontMatterHtml);
  });

  it("preserves the complete body digest independently matched by all three PDF extraction methods", () => {
    const blockText = (html: string) => {
      const template = document.createElement("template");
      template.innerHTML = html;
      return Array.from(template.content.querySelectorAll("h1, h2, h3, p"))
        .map(block => block.textContent ?? "")
        .join(" ");
    };
    const body = [
      blockText(V5_FRONT_MATTER_HTML),
      ...[...FULL_TERMS_SECTIONS, ...APPENDIX_SECTIONS].flatMap(section => [
        section.title,
        blockText(section.content),
      ]),
    ]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    const expected =
      "27bcd087d33b8b194e08e71fd5a1125aab2d7a05456ea6495534eb578e00cda6";
    expect(createHash("sha256").update(body).digest("hex")).toBe(expected);
    expect(fixture.normalizedBodyTextSha256).toBe(expected);
    expect(body.length).toBe(136585);
    expect(body.length).toBe(fixture.normalizedBodyTextLength);
  });

  it("retains all 49 sequential terms, twelve A–L appendices and all 24 Code of Conduct sections", () => {
    expect(FULL_TERMS_SECTIONS).toHaveLength(49);
    expect(APPENDIX_SECTIONS).toHaveLength(12);
    expect(CODE_OF_CONDUCT_SECTIONS).toHaveLength(24);
    expect(
      FULL_TERMS_SECTIONS.map(section =>
        Number(section.title.match(/^\s*(\d+)/)?.[1])
      )
    ).toEqual(Array.from({ length: 49 }, (_, index) => index + 1));
    expect(
      APPENDIX_SECTIONS.map(
        section => section.title.match(/^Appendix\s+([A-L])\b/i)?.[1]
      )
    ).toEqual(Array.from("ABCDEFGHIJKL"));
    for (const sections of [
      FULL_TERMS_SECTIONS,
      APPENDIX_SECTIONS,
      CODE_OF_CONDUCT_SECTIONS,
    ]) {
      expect(new Set(sections.map(section => section.title)).size).toBe(
        sections.length
      );
      for (const section of sections)
        expect(text(section.content).length).toBeGreaterThan(20);
    }
    const conduct = CODE_OF_CONDUCT_SECTIONS.map(
      section => `${section.title} ${text(section.content)}`
    ).join(" ");
    const fullAppendixL = text(APPENDIX_SECTIONS[11].content);
    for (const section of CODE_OF_CONDUCT_SECTIONS)
      expect(fullAppendixL).toContain(text(section.content));
    expect(conduct).toMatch(/Review and Amendment/i);
    expect(FULL_TERMS_SECTIONS[48].title).toMatch(/handover/i);
  });

  it("retains source front matter and uses literal safe HTML without embedded executable content", () => {
    const frontMatter = text(V5_FRONT_MATTER_HTML);
    expect(frontMatter).toContain("December 2026");
    expect(frontMatter).toContain("12178075");
    expect(frontMatter).toContain("12564");
    expect(frontMatter).toContain("6090");
    const html = [
      V5_FRONT_MATTER_HTML,
      ...FULL_TERMS_SECTIONS.map(section => section.content),
      ...APPENDIX_SECTIONS.map(section => section.content),
      ...CODE_OF_CONDUCT_SECTIONS.map(section => section.content),
    ].join("\n");
    const template = document.createElement("template");
    template.innerHTML = html;
    expect(
      template.content.querySelector(
        "script, style, iframe, object, embed, input, button, form, canvas, svg"
      )
    ).toBeNull();
    for (const element of template.content.querySelectorAll("*")) {
      for (const attr of element.attributes)
        expect(attr.name).not.toMatch(/^on/i);
    }
    expect(html).not.toMatch(/(?:javascript|data):/i);
  });

  it("labels current publication only and preserves historical and privacy identities", () => {
    expect(CURRENT_POLICY_REVISION).toEqual({
      id: "2026-12-22-agent-terms-v5",
      publicationDate: "2026-12-22",
      publicationLabel: "22 December 2026",
      sourceReviewId: "approved-full-agent-terms-v5-december-2026",
      url: "/terms?version=2026-12",
      sourceSha256: originalSha256,
    });
    expect(NOVEMBER_2026_POLICY_REVISION.url).toBe("/terms?version=2026-11");
    expect(NOVEMBER_2026_POLICY_REVISION.sourceSha256).toBe(
      "ebb021f685dfbe6bcfb16841806c645a48f9912f7cc663a97b06dba96e4ccfa0"
    );
    expect(MAY_2026_POLICY_BASELINE.url).toBe("/terms?version=2026-05");
    expect(PRIVACY_POLICY_LAST_UPDATED).toBe("May 2026");
    expect(CURRENT_POLICY_REVISION).not.toHaveProperty("effectiveDate");
    expect(CURRENT_POLICY_REVISION).not.toHaveProperty("acceptedAt");
  });
});
