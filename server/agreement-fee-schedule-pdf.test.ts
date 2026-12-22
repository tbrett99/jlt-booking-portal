import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  StandardFonts,
  decodePDFRawStream,
  degrees,
  type PDFObject,
} from "pdf-lib";
import { PDFParse } from "pdf-parse";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { businessIdentitySchema } from "../shared/agreement-business-identity";
import {
  AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE,
  AGREEMENT_FEE_SCHEDULE_VAT_NOTICE,
  agreementFeeScheduleSchema,
  getCurrentAgreementFeeSchedule,
  type AgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";
import type { SigningMetadata } from "../shared/signed-agreements";
import { buildSignedAgreementPdfs } from "./signed-agreement-pdf";

const hash = (value: Buffer | string) =>
  createHash("sha256").update(value).digest("hex");
const normalize = (value: string) => value.replace(/\s+/g, " ");
const mutableSchedule = (): AgreementFeeSchedule =>
  JSON.parse(JSON.stringify(getCurrentAgreementFeeSchedule()));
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
type Result = Awaited<ReturnType<typeof buildSignedAgreementPdfs>>;

async function textOf(bytes: Buffer) {
  const parser = new PDFParse({ data: bytes });
  try {
    return await parser.getText();
  } finally {
    await parser.destroy();
  }
}
function streams(document: PDFDocument, index: number): PDFRawStream[] {
  const content = document.getPage(index).node.Contents();
  const values =
    content instanceof PDFArray
      ? content.asArray().map(item => document.context.lookup(item))
      : content
        ? [content]
        : [];
  return values.map(value => {
    expect(value).toBeInstanceOf(PDFRawStream);
    return value as PDFRawStream;
  });
}
function rawContents(document: PDFDocument, index: number) {
  return streams(document, index).map(stream =>
    Buffer.from(stream.getContents())
  );
}
function operations(document: PDFDocument, index: number) {
  return streams(document, index)
    .map(stream =>
      Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1")
    )
    .join("\n");
}
function resourceHashes(document: PDFDocument, index: number) {
  const seen = new Set<PDFObject>();
  const hashes: string[] = [];
  const walk = (value: PDFObject | undefined): void => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    if (value instanceof PDFRef) walk(document.context.lookup(value));
    else if (value instanceof PDFStream) {
      hashes.push(hash(Buffer.from(value.getContents())));
      walk(value.dict);
    } else if (value instanceof PDFArray) value.asArray().forEach(walk);
    else if (value instanceof PDFDict)
      value.entries().forEach(([, child]) => walk(child));
  };
  walk(document.getPage(index).node.Resources());
  return hashes.sort();
}
function manifest(result: Result, data: SigningMetadata, testOnly = false) {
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
      ...(data.feeSchedule
        ? { feeSchedule: agreementFeeScheduleSchema.parse(data.feeSchedule) }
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
  const document = await PDFDocument.create();
  const date = new Date("2026-12-22T12:00:00.000Z");
  document.setTitle("Untouched original agreement");
  document.setCreationDate(date);
  document.setModificationDate(date);
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 2; index++) {
    const page = document.addPage([420 + index, 595 + index]);
    page.drawText(`Original clause ${index + 1}: unchanged supplied terms.`, {
      x: 45,
      y: 480,
      size: 12,
      font,
    });
    page.setCropBox(5, 6, 400, 570);
    if (index === 1) page.setRotation(degrees(90));
    const annotation = document.context.obj({
      Type: "Annot",
      Subtype: "Text",
      Rect: [20, 20, 40, 40],
      Contents: `Untouched note ${index + 1}`,
    });
    page.node.set(
      PDFName.Annots,
      document.context.obj([document.context.register(annotation)])
    );
  }
  original = Buffer.concat([
    Buffer.from(await document.save()),
    Buffer.from("\n"),
  ]);
  const width = 220;
  const height = 80;
  const pixels = Buffer.alloc(width * height * 4, 255);
  for (let x = 15; x < 200; x++) {
    const centre = Math.round(35 + Math.sin(x / 8) * 13);
    for (let y = centre - 2; y <= centre + 2; y++) {
      const offset = (y * width + x) * 4;
      pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 15;
    }
  }
  signature = await sharp(pixels, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
  metadata = {
    reference: "agreement-evidence-v1:fee-appendix-offline-123",
    versionLabel: "Frozen terms v1",
    signerName: "Zoë Test",
    signerEmail: "test@example.test",
    signerAddress: "12 Test Street\nBristol BS1 1AA",
    signedAt: "2026-12-22T12:00:00.000Z",
    ipAddress: null,
    userAgent: "Synthetic offline fee appendix fixture",
    consentConfirmed: true,
    originalSha256: hash(original),
    signatureSha256: hash(signature),
  };
});

describe("optional frozen fee appendix in real agreement PDFs", () => {
  it.each([false, true])(
    "preserves exact original pages and places one appendix before one LAST signature (TEST=%s)",
    async testOnly => {
      const data = {
        ...metadata,
        feeSchedule: getCurrentAgreementFeeSchedule(),
        consentConfirmed: !testOnly,
      };
      const originalBefore = Buffer.from(original);
      const signatureBefore = Buffer.from(signature);
      const result = await buildSignedAgreementPdfs(original, signature, data, {
        testOnly,
      });
      expect(original).toEqual(originalBefore);
      expect(signature).toEqual(signatureBefore);
      const source = await PDFDocument.load(original);
      const signed = await PDFDocument.load(result.signedPdf);
      expect(signed.getPageCount()).toBe(4);
      for (let index = 0; index < 2; index++) {
        expect(rawContents(signed, index)).toEqual(rawContents(source, index));
        expect(resourceHashes(signed, index)).toEqual(
          resourceHashes(source, index)
        );
        expect(signed.getPage(index).getMediaBox()).toEqual(
          source.getPage(index).getMediaBox()
        );
        expect(signed.getPage(index).getCropBox()).toEqual(
          source.getPage(index).getCropBox()
        );
        expect(signed.getPage(index).getRotation()).toEqual(
          source.getPage(index).getRotation()
        );
        expect(signed.getPage(index).node.Annots()!.lookup(0)!.toString()).toBe(
          source.getPage(index).node.Annots()!.lookup(0)!.toString()
        );
      }
      const extracted = await textOf(result.signedPdf);
      extracted.pages.slice(0, 2).forEach((page, index) => {
        expect(page.text).toContain(`Original clause ${index + 1}`);
        expect(page.text).not.toMatch(/Fee Schedule|TEST|Drawn signature/);
      });
      expect(extracted.pages[2].text).toContain("Fee Schedule appendix");
      expect(extracted.pages[2].text).not.toContain("Drawn signature");
      const last = normalize(extracted.pages[3].text);
      expect(last).toContain(
        testOnly
          ? "TEST SIGNING / NOT A SIGNED AGREEMENT"
          : "Agreement signature page"
      );
      expect(last).toContain(
        testOnly
          ? "TEST Fee Schedule appendix: page 3"
          : "Included Fee Schedule appendix: page 3"
      );
      expect(last).toContain("Drawn signature");
      expect(
        extracted.pages.filter(page => page.text.includes("Drawn signature"))
      ).toHaveLength(1);
      expect(
        signed
          .getPage(2)
          .node.Resources()!
          .lookup(PDFName.of("XObject"), PDFDict)
          .entries()
      ).toHaveLength(0);
      expect(
        signed
          .getPage(3)
          .node.Resources()!
          .lookup(PDFName.of("XObject"), PDFDict)
          .entries()
      ).toHaveLength(1);
      expect(result.evidenceSha256).toBe(manifest(result, data, testOnly));
    }
  );

  it("rasterizes original pages identically after adding the appendix and signature", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agreement-fee-raster-"));
    try {
      const result = await buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        feeSchedule: getCurrentAgreementFeeSchedule(),
      });
      await writeFile(join(directory, "source.pdf"), original);
      await writeFile(join(directory, "signed.pdf"), result.signedPdf);
      for (const name of ["source", "signed"])
        execFileSync(
          "pdftoppm",
          [
            "-f",
            "1",
            "-l",
            "2",
            "-r",
            "72",
            "-hide-annotations",
            "-png",
            join(directory, `${name}.pdf`),
            join(directory, name),
          ],
          { timeout: 15_000 }
        );
      for (const page of [1, 2]) {
        const source = await sharp(
          await readFile(join(directory, `source-${page}.png`))
        )
          .raw()
          .toBuffer();
        const signed = await sharp(
          await readFile(join(directory, `signed-${page}.png`))
        )
          .raw()
          .toBuffer();
        expect(signed.length).toBe(source.length);
        expect(hash(signed)).toBe(hash(source));
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("renders all approved totals, currency/VAT, included Solo differences, and unchanged discount/legacy scope", async () => {
    const schedule = getCurrentAgreementFeeSchedule();
    const result = await buildSignedAgreementPdfs(original, signature, {
      ...metadata,
      feeSchedule: schedule,
    });
    const appendix = normalize((await textOf(result.signedPdf)).pages[2].text);
    const certificate = normalize((await textOf(result.certificatePdf)).text);
    for (const text of [appendix, certificate]) {
      expect(text).toContain(schedule.version);
      expect(text).toContain("GBP");
      expect(text).toContain(AGREEMENT_FEE_SCHEDULE_VAT_NOTICE);
      expect(text).toContain(AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE);
      for (const fee of [
        "£697.00",
        "£87.00",
        "£127.00",
        "£997.00",
        "£167.00",
        "£1,497.00",
        "£207.00",
      ])
        expect(text).toContain(fee);
      expect(text).not.toContain("£1,347.00");
      expect(text).toContain(
        "Duo compared with Solo: additional joining fee £300.00; additional monthly fee £40.00 Business Class / £40.00 First Class."
      );
      expect(text).toContain(
        "Trio compared with Solo: additional joining fee £800.00; additional monthly fee £80.00 Business Class / £80.00 First Class."
      );
      expect(text).toContain("already included in the totals above");
      expect(text).toContain("not added again or charged twice");
    }
    expect(appendix).toMatch(/Solo £697\.00 £87\.00 £127\.00/);
    expect(appendix).toMatch(/Duo £997\.00 £127\.00 £167\.00/);
    expect(appendix).toMatch(/Trio £1,497\.00 £167\.00 £207\.00/);
    expect(certificate).toContain("Fee Schedule VAT included: Yes");
    expect(certificate).toContain(result.signedSha256);
    expect(certificate).toContain(metadata.originalSha256);
    expect(certificate).toContain(metadata.signatureSha256);
    expect(certificate).not.toContain(result.certificateSha256);
    expect(result.signedSha256).toBe(hash(result.signedPdf));
    expect(result.certificateSha256).toBe(hash(result.certificatePdf));
    expect(
      await buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        feeSchedule: schedule,
      })
    ).toEqual(result);
  });

  it.each([false, true])(
    "renders the archived v1 schedule unchanged at £1,347 with its recorded version (TEST=%s)",
    async testOnly => {
      const archived: AgreementFeeSchedule = {
        version: "membership-fees-2026-12-22-v1",
        currency: "GBP",
        vatIncluded: true,
        prices: [
          {
            membershipType: "solo",
            joiningFeePence: 69_700,
            businessClassMonthlyPence: 8_700,
            firstClassMonthlyPence: 12_700,
          },
          {
            membershipType: "duo",
            joiningFeePence: 99_700,
            businessClassMonthlyPence: 12_700,
            firstClassMonthlyPence: 16_700,
          },
          {
            membershipType: "trio",
            joiningFeePence: 134_700,
            businessClassMonthlyPence: 16_700,
            firstClassMonthlyPence: 20_700,
          },
        ],
      };
      const before = JSON.stringify(archived);
      const data = {
        ...metadata,
        feeSchedule: archived,
        consentConfirmed: !testOnly,
      };
      const result = await buildSignedAgreementPdfs(original, signature, data, {
        testOnly,
      });
      const signed = await textOf(result.signedPdf);
      expect(signed.pages).toHaveLength(4);
      for (const text of [
        normalize(signed.pages[2].text),
        normalize((await textOf(result.certificatePdf)).text),
      ]) {
        expect(text).toContain("membership-fees-2026-12-22-v1");
        expect(text).toContain("£1,347.00");
        expect(text).toContain(
          "Trio compared with Solo: additional joining fee £650.00; additional monthly fee £80.00 Business Class / £80.00 First Class."
        );
        expect(text).not.toContain("membership-fees-2026-12-22-v2");
        expect(text).not.toContain("£1,497.00");
        expect(text).not.toContain("£800.00");
      }
      expect(normalize(signed.pages[2].text)).toMatch(
        /Trio £1,347\.00 £167\.00 £207\.00/
      );
      expect(result.evidenceSha256).toBe(manifest(result, data, testOnly));
      expect(JSON.stringify(archived)).toBe(before);
      expect(
        await buildSignedAgreementPdfs(original, signature, data, { testOnly })
      ).toEqual(result);
    }
  );

  it("marks the TEST fee page and every certificate page, retaining false consent and original pages", async () => {
    const data = {
      ...metadata,
      feeSchedule: getCurrentAgreementFeeSchedule(),
      consentConfirmed: false,
      signerAddress: `${"Long supplied TEST address line\n".repeat(120)}END-OF-TEST-ADDRESS`,
    };
    const result = await buildSignedAgreementPdfs(original, signature, data, {
      testOnly: true,
    });
    const signed = await textOf(result.signedPdf);
    for (const page of signed.pages.slice(2)) {
      const text = normalize(page.text);
      expect(text).toMatch(/TEST ONLY|TEST SIGNING/);
      expect(text).toContain("NOT A SIGNED AGREEMENT");
      expect(text).toContain("No terms acceptance was recorded");
      expect(text).not.toContain("Explicit consent confirmed: Yes");
    }
    const certificate = await textOf(result.certificatePdf);
    expect(certificate.pages.length).toBeGreaterThan(2);
    expect(certificate.pages.length).toBeLessThanOrEqual(16);
    for (const page of certificate.pages) {
      expect(normalize(page.text)).toContain(
        "TEST SIGNING / NOT A SIGNED AGREEMENT"
      );
      expect(normalize(page.text)).toContain(
        "No terms acceptance was recorded"
      );
    }
    expect(certificate.text).toContain("END-OF-TEST-ADDRESS");
    expect(normalize(certificate.text)).toContain(
      "No evidence record was saved"
    );
    expect(result.evidenceSha256).toBe(manifest(result, data, true));
    expect(result.evidenceSha256).not.toBe(manifest(result, data, false));
    for (const bytes of [result.signedPdf, result.certificatePdf]) {
      const doc = await PDFDocument.load(bytes);
      expect(doc.getTitle()).toContain("TEST");
      expect(doc.getSubject()).toContain("TEST ONLY / NOT A SIGNED AGREEMENT");
    }
  });

  it("canonicalizes schedule keys and binds full fee values/version alongside contracting identity", async () => {
    const schedule = getCurrentAgreementFeeSchedule();
    const data = {
      ...metadata,
      businessIdentity: identity,
      feeSchedule: schedule,
    };
    const result = await buildSignedAgreementPdfs(original, signature, data);
    const reordered = {
      prices: schedule.prices.map(row => ({
        firstClassMonthlyPence: row.firstClassMonthlyPence,
        membershipType: row.membershipType,
        joiningFeePence: row.joiningFeePence,
        businessClassMonthlyPence: row.businessClassMonthlyPence,
      })),
      vatIncluded: true,
      currency: "GBP",
      version: schedule.version,
    } as AgreementFeeSchedule;
    expect(
      await buildSignedAgreementPdfs(original, signature, {
        ...data,
        feeSchedule: reordered,
      })
    ).toEqual(result);
    expect(result.evidenceSha256).toBe(manifest(result, data));
    expect(result.evidenceSha256).not.toBe(
      manifest(result, { ...data, feeSchedule: undefined })
    );
    expect(result.evidenceSha256).not.toBe(
      manifest(result, { ...data, businessIdentity: undefined })
    );
    const changed = mutableSchedule();
    changed.version = "recorded-schedule-v0";
    changed.prices[2].joiningFeePence = 130_000;
    const changedResult = await buildSignedAgreementPdfs(original, signature, {
      ...data,
      feeSchedule: changed,
    });
    for (const key of [
      "signedSha256",
      "certificateSha256",
      "evidenceSha256",
    ] as const)
      expect(changedResult[key]).not.toBe(result[key]);
    const changedText = normalize(
      (await textOf(changedResult.certificatePdf)).text
    );
    expect(changedText).toContain(changed.version);
    expect(changedText).toContain("£1,300.00");
    expect(changedText).not.toContain("£1,497.00");
    expect(changedResult.evidenceSha256).toBe(
      manifest(changedResult, { ...data, feeSchedule: changed })
    );
  });

  it("detaches and freezes the entire fee snapshot synchronously before PDF awaits, including property replacement", async () => {
    const supplied = mutableSchedule();
    const suppliedIdentity = { ...identity };
    const data = {
      ...metadata,
      businessIdentity: suppliedIdentity,
      feeSchedule: supplied,
    };
    const expected = {
      ...metadata,
      businessIdentity: identity,
      feeSchedule: getCurrentAgreementFeeSchedule(),
    };
    const pending = buildSignedAgreementPdfs(original, signature, data);
    supplied.version = "caller-mutated";
    supplied.prices[2].joiningFeePence = 1;
    supplied.prices.reverse();
    suppliedIdentity.legalName = "Caller-mutated business name";
    data.feeSchedule = undefined as unknown as AgreementFeeSchedule;
    const result = await pending;
    expect(result).toEqual(
      await buildSignedAgreementPdfs(original, signature, expected)
    );
    expect(result.evidenceSha256).toBe(manifest(result, expected));
    expect((await textOf(result.certificatePdf)).text).not.toContain(
      "caller-mutated"
    );
  });

  it("does not inject a schedule when the caller adds it after signing has started", async () => {
    const supplied: SigningMetadata = { ...metadata };
    const pending = buildSignedAgreementPdfs(original, signature, supplied);
    supplied.feeSchedule = getCurrentAgreementFeeSchedule();
    const result = await pending;
    expect(result).toEqual(
      await buildSignedAgreementPdfs(original, signature, metadata)
    );
    expect((await PDFDocument.load(result.signedPdf)).getPageCount()).toBe(3);
    expect(result.evidenceSha256).toBe(manifest(result, metadata));
  });

  it("renders the full maximum valid schedule version and money values on one appendix without clipping", async () => {
    const feeSchedule = mutableSchedule();
    feeSchedule.version = "W".repeat(64);
    for (const row of feeSchedule.prices) {
      row.joiningFeePence = 99_999_999;
      row.businessClassMonthlyPence = 99_999_999;
      row.firstClassMonthlyPence = 99_999_999;
    }
    const data = { ...metadata, feeSchedule };
    const result = await buildSignedAgreementPdfs(original, signature, data);
    const signed = await textOf(result.signedPdf);
    expect(signed.pages).toHaveLength(4);
    const appendix = normalize(signed.pages[2].text);
    expect(appendix.replace(/\s+/g, "")).toContain(feeSchedule.version);
    expect(appendix.match(/£999,999\.99/g)).toHaveLength(9);
    expect(appendix).toContain("not replaced by this schedule");
    expect(result.evidenceSha256).toBe(manifest(result, data));
  });

  it("keeps omission and explicit undefined identical to legacy PDF/layout/manifest, including TEST", async () => {
    // Frozen future-output fingerprints for the approved readable signing-and-audit
    // layout. Previously saved PDF bytes are not regenerated by this renderer test.
    const historical = {
      factual: {
        signedSha256:
          "c0cc4e8012b927f229037dc04f1a8617c0f3f85165cc82834517f3e060cffa85",
        certificateSha256:
          "3634a611381f1234dfa39aabe6dec34e1a5764d895cf99321f4b8fd89ffc4ef6",
        evidenceSha256:
          "8c12dcabd6512985fb952951400a55a7647ffff16e3c9adfa92262cf61890def",
      },
      test: {
        signedSha256:
          "101ab22dda934a48160f3e2932b0382f9de422b2139fc81d925c698ecfc72bf3",
        certificateSha256:
          "34709e0b14c8dfafc55e0d3f53a8e4137ef7c408692b7182d9f41669b43b18a2",
        evidenceSha256:
          "fc86d7688f009341c165ffc733e6b733211b9efcbf0fd3b034476ee310948dd5",
      },
    };
    for (const testOnly of [false, true]) {
      const data = { ...metadata, consentConfirmed: !testOnly };
      const result = await buildSignedAgreementPdfs(original, signature, data, {
        testOnly,
      });
      expect(result).toMatchObject(historical[testOnly ? "test" : "factual"]);
      expect(
        await buildSignedAgreementPdfs(
          original,
          signature,
          { ...data, feeSchedule: undefined },
          { testOnly }
        )
      ).toEqual(result);
      expect((await PDFDocument.load(result.signedPdf)).getPageCount()).toBe(3);
      for (const bytes of [result.signedPdf, result.certificatePdf])
        expect((await textOf(bytes)).text).not.toContain("Fee Schedule");
      expect(result.evidenceSha256).toBe(manifest(result, data, testOnly));
    }
  });

  it("fits maximum business text with fee reference at >=8pt and retains signature/footer reserve", async () => {
    const long = businessIdentitySchema.parse({
      ...identity,
      legalName: "W".repeat(200),
      tradingName: "W".repeat(200),
      businessAddress: `${"W".repeat(980)}END-OF-FULL-ADDRESS`,
      companyNumber: "W".repeat(50),
      signerRole: "W".repeat(100),
    });
    const data = {
      ...metadata,
      businessIdentity: long,
      feeSchedule: getCurrentAgreementFeeSchedule(),
    };
    const result = await buildSignedAgreementPdfs(original, signature, data);
    const signed = await PDFDocument.load(result.signedPdf);
    expect(signed.getPageCount()).toBe(4);
    const ops = operations(signed, 3);
    const sizes = [...ops.matchAll(/\/[^\s]+ ([\d.]+) Tf/g)].map(match =>
      Number(match[1])
    );
    expect(sizes.every(size => size >= 8)).toBe(true);
    const box = ops
      .split("q\n")
      .find(block => block.includes("0 0 m\n0 96 l\n300 96 l\n300 0 l"));
    expect(box).toBeDefined();
    expect(
      Number(/1 0 0 1 44 ([\d.]+) cm/.exec(box!)![1])
    ).toBeGreaterThanOrEqual(148);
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
    expect(result.evidenceSha256).toBe(manifest(result, data));
  });

  it.each([
    ["null", () => null],
    ["bad version", () => ({ ...mutableSchedule(), version: "v/invalid" })],
    [
      "oversized version",
      () => ({ ...mutableSchedule(), version: "v".repeat(65) }),
    ],
    ["unknown field", () => ({ ...mutableSchedule(), unexpected: true })],
    ["wrong currency", () => ({ ...mutableSchedule(), currency: "USD" })],
    ["VAT false", () => ({ ...mutableSchedule(), vatIncluded: false })],
    [
      "extra row",
      () => {
        const value = mutableSchedule();
        value.prices.push(value.prices[0]);
        return value;
      },
    ],
    [
      "wrong order",
      () => {
        const value = mutableSchedule();
        value.prices.reverse();
        return value;
      },
    ],
    [
      "unknown nested field",
      () => {
        const value = mutableSchedule() as any;
        value.prices[0].hiddenFee = 1;
        return value;
      },
    ],
    [
      "negative pence",
      () => {
        const value = mutableSchedule();
        value.prices[0].joiningFeePence = -1;
        return value;
      },
    ],
    [
      "fractional pence",
      () => {
        const value = mutableSchedule();
        value.prices[0].joiningFeePence = 1.2;
        return value;
      },
    ],
    [
      "excessive pence",
      () => {
        const value = mutableSchedule();
        value.prices[0].joiningFeePence = 100_000_000;
        return value;
      },
    ],
  ] as [string, () => unknown][])(
    "rejects %s before asynchronous original PDF validation in factual AND TEST mode",
    async (_label, value) => {
      for (const testOnly of [false, true])
        await expect(
          buildSignedAgreementPdfs(
            Buffer.from("invalid original PDF"),
            signature,
            { ...metadata, feeSchedule: value() as AgreementFeeSchedule },
            { testOnly }
          )
        ).rejects.toThrow(/Invalid signing metadata: feeSchedule/);
    }
  );

  it("retains metadata caps, glyph rejection, layout rejection and certificate overflow with fee appendix", async () => {
    const data = { ...metadata, feeSchedule: getCurrentAgreementFeeSchedule() };
    for (const [changes, error] of [
      [{ userAgent: "x".repeat(8193) }, /userAgent.*8192/],
      [{ signerName: "王漢" }, /Unsupported glyph U\+738B.*signerName/],
      [{ signerName: "Name\u0000" }, /control characters/],
      [{ signerName: "x\n".repeat(200) }, /single separate signature page/],
      [{ signerAddress: "x\n".repeat(3000) }, /16-page/],
      [{ originalSha256: "0".repeat(64) }, /Original PDF SHA-256/],
      [{ signatureSha256: "0".repeat(64) }, /Signature PNG SHA-256/],
      [
        {
          businessIdentity: {
            ...identity,
            businessAddress: `${"x\n".repeat(200)}END-OF-ADDRESS`,
          },
        },
        /shorter business address.*no agreement has been saved/,
      ],
    ] as [Partial<SigningMetadata>, RegExp][])
      await expect(
        buildSignedAgreementPdfs(original, signature, { ...data, ...changes })
      ).rejects.toThrow(error);
    await expect(
      buildSignedAgreementPdfs(original, Buffer.alloc(256 * 1024 + 1), data)
    ).rejects.toThrow(/256 KiB/);
    await expect(
      buildSignedAgreementPdfs(
        Buffer.alloc(10 * 1024 * 1024 + 1),
        signature,
        data
      )
    ).rejects.toThrow(/10 MiB/);
  });
});
