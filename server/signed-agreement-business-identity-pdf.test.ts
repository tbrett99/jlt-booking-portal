import { createHash } from "node:crypto";
import { PDFParse } from "pdf-parse";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import {
  businessIdentitySchema,
  type AgreementBusinessIdentity,
} from "../shared/agreement-business-identity";
import type { SigningMetadata } from "../shared/signed-agreements";
import { buildSignedAgreementPdfs } from "./signed-agreement-pdf";

const hash = (value: Buffer | string) =>
  createHash("sha256").update(value).digest("hex");
const identity = businessIdentitySchema.parse({
  businessType: "company",
  legalName: "Example International Limited",
  tradingName: "Example Travel",
  businessAddress: "42 Test Road\nExample City\nCountry",
  companyNumber: "Foreign-register / ABC-123",
  signerRole: "Director",
  authorityConfirmed: true,
});
let original: Buffer;
let signature: Buffer;
let metadata: SigningMetadata;
async function textOf(bytes: Buffer) {
  const parser = new PDFParse({ data: bytes });
  try {
    return await parser.getText();
  } finally {
    await parser.destroy();
  }
}
function streams(doc: PDFDocument, index: number) {
  const content = doc.getPage(index).node.Contents();
  return (
    content instanceof PDFArray
      ? content.asArray().map(item => doc.context.lookup(item))
      : content
        ? [content]
        : []
  ) as PDFRawStream[];
}
function manifest(
  result: Awaited<ReturnType<typeof buildSignedAgreementPdfs>>,
  data: SigningMetadata,
  testOnly = false
) {
  return hash(
    JSON.stringify({
      schema: "agreement-evidence-v1",
      ...(testOnly ? { mode: "test-only" } : {}),
      reference: data.reference,
      versionLabel: data.versionLabel,
      signerName: data.signerName,
      signerEmail: data.signerEmail,
      signerAddress: data.signerAddress ?? null,
      ...(data.businessIdentity
        ? {
            businessIdentity: businessIdentitySchema.parse(
              data.businessIdentity
            ),
          }
        : {}),
      signedAt: data.signedAt,
      ipAddress: data.ipAddress,
      userAgent: data.userAgent,
      consentConfirmed: data.consentConfirmed,
      originalSha256: data.originalSha256,
      signatureSha256: data.signatureSha256,
      signedSha256: result.signedSha256,
      certificateSha256: result.certificateSha256,
    })
  );
}
beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc
    .addPage([420, 595])
    .drawText("Frozen original clause - unchanged.", {
      x: 30,
      y: 550,
      size: 12,
    });
  original = Buffer.from(await doc.save());
  signature = await sharp(
    Buffer.from(
      '<svg width="220" height="80"><path d="M15 55 Q35 5 70 45 T140 40 Q180 10 205 55" stroke="#111" stroke-width="4" fill="none"/></svg>'
    )
  )
    .png()
    .toBuffer();
  metadata = {
    reference: "JLT-JOIN-123-synthetic",
    versionLabel: "Frozen terms v1",
    signerName: "Test Person",
    signerEmail: "test@example.test",
    signerAddress: null,
    signedAt: "2026-12-22T12:00:00.000Z",
    ipAddress: null,
    userAgent: "Offline fixture",
    consentConfirmed: true,
    originalSha256: hash(original),
    signatureSha256: hash(signature),
    businessIdentity: identity,
  };
});

describe("full contracting identity in real frozen PDFs", () => {
  it("renders every identity field on the single last signing page and certificate, preserving originals and exact hashes", async () => {
    const bytesBefore = Buffer.from(original);
    const result = await buildSignedAgreementPdfs(
      original,
      signature,
      metadata
    );
    expect(original).toEqual(bytesBefore);
    const source = await PDFDocument.load(original);
    const signed = await PDFDocument.load(result.signedPdf);
    expect(signed.getPageCount()).toBe(2);
    expect(
      streams(signed, 0).map(stream => Buffer.from(stream.getContents()))
    ).toEqual(
      streams(source, 0).map(stream => Buffer.from(stream.getContents()))
    );
    expect(signed.getPage(0).getMediaBox()).toEqual(
      source.getPage(0).getMediaBox()
    );
    const signing = (await textOf(result.signedPdf)).pages[1].text;
    const certificate = (await textOf(result.certificatePdf)).text;
    for (const text of [signing, certificate]) {
      const normalized = text.replace(/\s+/g, " ");
      for (const [label, value] of [
        ["Business type", "Company"],
        ["Legal contracting name", identity.legalName],
        ["Trading name", identity.tradingName!],
        ["Business address", identity.businessAddress.replace(/\n/g, " ")],
        ["Company registration number", identity.companyNumber!],
        ["Signer role", identity.signerRole],
        [
          "Explicit authority confirmed",
          "Yes - I am authorised to sign this agreement on behalf of the business.",
        ],
      ]) {
        expect(normalized).toContain(label);
        expect(normalized).toContain(value);
      }
    }
    expect(result.signedSha256).toBe(hash(result.signedPdf));
    expect(result.certificateSha256).toBe(hash(result.certificatePdf));
    expect(result.evidenceSha256).toBe(manifest(result, metadata));
    expect(certificate).toContain(result.signedSha256);
    expect(certificate).not.toContain(result.certificateSha256);
    expect(
      await buildSignedAgreementPdfs(original, signature, metadata)
    ).toEqual(result);
  });

  it("canonicalizes blank optional fields and never injects identity in historical hashes/layout", async () => {
    const { businessIdentity: _identity, ...old } = metadata;
    const historical = await buildSignedAgreementPdfs(original, signature, old);
    const explicitlyAbsent = await buildSignedAgreementPdfs(
      original,
      signature,
      { ...old, businessIdentity: undefined }
    );
    expect(explicitlyAbsent).toEqual(historical);
    expect(historical.evidenceSha256).toBe(manifest(historical, old));
    expect((await textOf(historical.signedPdf)).text).not.toContain(
      "Legal contracting name"
    );
    const { companyNumber: _number, tradingName: _trading, ...base } = identity;
    const minimal: AgreementBusinessIdentity = {
      ...base,
      businessType: "sole_trader",
    };
    const first = await buildSignedAgreementPdfs(original, signature, {
      ...metadata,
      businessIdentity: minimal,
    });
    const second = await buildSignedAgreementPdfs(original, signature, {
      ...metadata,
      businessIdentity: { ...minimal, tradingName: "  ", companyNumber: "" },
    });
    expect(second).toEqual(first);
    const signing = (await textOf(first.signedPdf)).pages[1].text.replace(
      /\s+/g,
      " "
    );
    expect(signing).toContain("Trading name: Not supplied");
    expect(signing).toContain("Company registration number: Not applicable");
  });

  it("snapshots caller identity before asynchronous rendering and hashes identity changes", async () => {
    const supplied = { ...identity };
    const pending = buildSignedAgreementPdfs(original, signature, {
      ...metadata,
      businessIdentity: supplied,
    });
    supplied.legalName = "Mutated caller name";
    supplied.businessAddress = "Mutated caller address";
    const result = await pending;
    expect((await textOf(result.signedPdf)).text).toContain(identity.legalName);
    expect(result.evidenceSha256).toBe(manifest(result, metadata));
    const changed = await buildSignedAgreementPdfs(original, signature, {
      ...metadata,
      businessIdentity: supplied,
    });
    expect(changed.signedSha256).not.toBe(result.signedSha256);
    expect(changed.certificateSha256).not.toBe(result.certificateSha256);
    expect(changed.evidenceSha256).not.toBe(result.evidenceSha256);
  });

  it("fits 1000 address characters plus maximum identity text at >=8pt without crossing the signature/footer reserve", async () => {
    const long = businessIdentitySchema.parse({
      ...identity,
      legalName: "W".repeat(200),
      tradingName: "W".repeat(200),
      businessAddress: `${"W".repeat(980)}END-OF-FULL-ADDRESS`,
      companyNumber: "W".repeat(50),
      signerRole: "W".repeat(100),
    });
    const data = { ...metadata, businessIdentity: long };
    const result = await buildSignedAgreementPdfs(original, signature, data);
    const extracted = await textOf(result.signedPdf);
    expect(extracted.pages).toHaveLength(2);
    for (const bytes of [result.signedPdf, result.certificatePdf]) {
      const text = (await textOf(bytes)).pages
        .map(page =>
          page.text
            .replace(/Agreement audit certificate(?: \(continued\))?/g, "")
            .replace(/Audit certificate page \d+ of \d+/g, "")
        )
        .join("")
        .replace(/\s+/g, "");
      expect(text).toContain(long.legalName);
      expect(text).toContain(long.businessAddress);
      expect(text).toContain(long.signerRole);
    }
    const doc = await PDFDocument.load(result.signedPdf);
    const ops = streams(doc, 1)
      .map(stream =>
        Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1")
      )
      .join("\n");
    const fontSizes = [...ops.matchAll(/\/[^\s]+ ([\d.]+) Tf/g)].map(match =>
      Number(match[1])
    );
    expect(fontSizes.every(size => size >= 8)).toBe(true);
    expect(fontSizes).toContain(8);
    const box = ops
      .split("q\n")
      .find(block => block.includes("0 0 m\n0 96 l\n300 96 l\n300 0 l"));
    expect(box).toBeDefined();
    const translation = /1 0 0 1 44 ([\d.]+) cm/.exec(box!);
    expect(translation).not.toBeNull();
    expect(Number(translation![1])).toBeGreaterThanOrEqual(148);
    const images = doc
      .getPage(1)
      .node.Resources()!
      .lookup(PDFName.of("XObject"), PDFDict);
    expect(images.entries()).toHaveLength(1);
    expect(result.evidenceSha256).toBe(manifest(result, data));
  });

  it("rejects schema-valid excessive address line breaks rather than adding pages, clipping or truncating", async () => {
    const overfit = businessIdentitySchema.parse({
      ...identity,
      businessAddress: `${"x\n".repeat(200)}END-OF-ADDRESS`,
    });
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        businessIdentity: overfit,
      })
    ).rejects.toThrow(/shorter business address.*no agreement has been saved/);
  });

  it.each([
    [
      "unknown nested field",
      { legalStatusVerified: true },
      /Invalid signing metadata: businessIdentity/,
    ],
    ["false authority", { authorityConfirmed: false }, /authorityConfirmed/],
    ["missing company number", { companyNumber: "" }, /companyNumber/],
    ["noncompany number", { businessType: "sole_trader" }, /companyNumber/],
    [
      "tab in address",
      { businessAddress: "Address\tcontrol" },
      /control characters/,
    ],
    [
      "CR in address",
      { businessAddress: "Address\rcontrol" },
      /control characters/,
    ],
    ["nul in name", { legalName: "Name\u0000" }, /control characters/],
    [
      "unsupported legal name glyph",
      { legalName: "王漢" },
      /U\+738B.*businessIdentity.legalName/,
    ],
    [
      "unsupported address glyph",
      { businessAddress: "Address 💩" },
      /U\+1F4A9.*businessIdentity.businessAddress/,
    ],
    [
      "invisible role glyph",
      { signerRole: "Director\u202e" },
      /U\+202E.*businessIdentity.signerRole/,
    ],
  ] as [string, Record<string, unknown>, RegExp][])(
    "rejects %s without silently altering identity",
    async (_name, changes, error) => {
      await expect(
        buildSignedAgreementPdfs(original, signature, {
          ...metadata,
          businessIdentity: { ...identity, ...changes } as any,
        })
      ).rejects.toThrow(error);
    }
  );

  it("marks every continued TEST certificate page and PDF metadata while keeping false consent and full identity", async () => {
    const test = {
      ...metadata,
      consentConfirmed: false,
      signerAddress: `${"Long test address line\n".repeat(120)}END-OF-SUPPLIED-TEST-ADDRESS`,
    };
    const result = await buildSignedAgreementPdfs(original, signature, test, {
      testOnly: true,
    });
    const certificate = await textOf(result.certificatePdf);
    expect(certificate.pages.length).toBeGreaterThan(2);
    expect(certificate.pages.length).toBeLessThanOrEqual(16);
    for (const page of certificate.pages) {
      expect(page.text).toContain("TEST SIGNING / NOT A SIGNED AGREEMENT");
      expect(page.text.replace(/\s+/g, " ")).toContain(
        "No terms acceptance was recorded"
      );
    }
    for (const bytes of [result.signedPdf, result.certificatePdf]) {
      const doc = await PDFDocument.load(bytes);
      expect(doc.getTitle()).toContain("TEST");
      expect(doc.getSubject()).toContain("TEST ONLY / NOT A SIGNED AGREEMENT");
      const text = (await textOf(bytes)).text;
      expect(text).toContain(identity.legalName);
      expect(text).toContain("Authority confirmation (supplied for test)");
      expect(text).not.toContain("Explicit consent confirmed: Yes");
    }
    expect(certificate.text).toContain("END-OF-SUPPLIED-TEST-ADDRESS");
    expect(result.evidenceSha256).toBe(manifest(result, test, true));
  });
});
