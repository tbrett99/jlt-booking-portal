import { createHash } from "node:crypto";
import { PDFParse } from "pdf-parse";
import sharp from "sharp";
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
import { beforeAll, describe, expect, it } from "vitest";
import type { SigningMetadata } from "../shared/signed-agreements";
import {
  buildSignedAgreementPdfs,
  inspectAgreementPdf,
} from "./signed-agreement-pdf";

const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
const TEST_HEADING = "TEST SIGNING / NOT A SIGNED AGREEMENT";
const TEST_NOTICE = "No terms acceptance was recorded";
const TEST_OPTIONS = { testOnly: true };
let original: Buffer;
let signature: Buffer;
let metadata: SigningMetadata;
let liveMetadata: SigningMetadata;

type Result = Awaited<ReturnType<typeof buildSignedAgreementPdfs>>;

async function textOf(bytes: Buffer) {
  const parser = new PDFParse({ data: bytes });
  try {
    return await parser.getText();
  } finally {
    await parser.destroy();
  }
}

function contents(document: PDFDocument, index: number): PDFRawStream[] {
  const value = document.getPage(index).node.Contents();
  const streams =
    value instanceof PDFArray
      ? value.asArray().map(item => document.context.lookup(item))
      : value
        ? [value]
        : [];
  return streams.map(stream => {
    expect(stream).toBeInstanceOf(PDFRawStream);
    return stream as PDFRawStream;
  });
}

function resourceHashes(document: PDFDocument, index: number): string[] {
  const seen = new Set<PDFObject>();
  const hashes: string[] = [];
  function walk(value: PDFObject | undefined): void {
    if (!value || seen.has(value)) return;
    seen.add(value);
    if (value instanceof PDFRef) walk(document.context.lookup(value));
    else if (value instanceof PDFStream) {
      hashes.push(sha256(Buffer.from(value.getContents())));
      walk(value.dict);
    } else if (value instanceof PDFArray) value.asArray().forEach(walk);
    else if (value instanceof PDFDict)
      value.entries().forEach(([, item]) => walk(item));
  }
  walk(document.getPage(index).node.Resources());
  return hashes.sort();
}

function manifestHash(
  result: Result,
  values: SigningMetadata,
  testOnly: boolean
) {
  return sha256(
    JSON.stringify({
      schema: "agreement-evidence-v1",
      ...(testOnly ? { mode: "test-only" } : {}),
      reference: values.reference,
      versionLabel: values.versionLabel,
      signerName: values.signerName,
      signerEmail: values.signerEmail,
      signerAddress: values.signerAddress ?? null,
      signedAt: values.signedAt,
      ipAddress: values.ipAddress,
      userAgent: values.userAgent,
      consentConfirmed: values.consentConfirmed,
      originalSha256: values.originalSha256,
      signatureSha256: values.signatureSha256,
      signedSha256: result.signedSha256,
      certificateSha256: result.certificateSha256,
    })
  );
}

beforeAll(async () => {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  document.setTitle("Untouched original terms");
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
  // A trailing whitespace byte is intentionally part of the exact uploaded PDF hash.
  original = Buffer.concat([
    Buffer.from(await document.save()),
    Buffer.from("\n"),
  ]);
  const width = 240;
  const height = 90;
  const pixels = Buffer.alloc(width * height * 4, 255);
  // Actual PNG with synthetic ink, not a person's signature or external asset.
  for (let x = 15; x < 220; x++) {
    const centre = Math.round(40 + Math.sin(x / 9) * 15);
    for (let y = centre - 2; y <= centre + 2; y++) {
      const offset = (y * width + x) * 4;
      pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 15;
    }
  }
  signature = await sharp(pixels, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
  metadata = {
    reference: "private-test-preview:synthetic-123",
    versionLabel: "Frozen terms v1",
    signerName: "Zoë Test",
    signerEmail: "preview@example.test",
    signerAddress: "12 Test Street\nBristol BS1 1AA",
    signedAt: "2026-12-22T11:30:45.123Z",
    ipAddress: null,
    userAgent: "Synthetic offline preview test",
    consentConfirmed: false,
    originalSha256: sha256(original),
    signatureSha256: sha256(signature),
  };
  liveMetadata = { ...metadata, consentConfirmed: true };
});

describe("private TEST signing PDF preview with the real generator", () => {
  it("marks only the appended signing page and all certificate pages, including PDF metadata", async () => {
    const result = await buildSignedAgreementPdfs(
      original,
      signature,
      metadata,
      TEST_OPTIONS
    );
    const signedText = await textOf(result.signedPdf);
    expect(signedText.pages).toHaveLength(3);
    signedText.pages.slice(0, 2).forEach((page, index) => {
      expect(page.text).toContain(`Original clause ${index + 1}`);
      expect(page.text).not.toContain("TEST");
      expect(page.text).not.toContain(TEST_NOTICE);
    });
    const signingPage = signedText.pages[2].text.replace(/\s+/g, " ");
    expect(signingPage).toContain(TEST_HEADING);
    expect(signingPage).toContain(TEST_NOTICE);
    expect(signingPage).toContain(
      "Consent: Test only; no terms acceptance was recorded"
    );
    expect(signingPage).toContain("Drawn signature");
    expect(signingPage).not.toContain("Explicit consent confirmed: Yes");
    expect(signingPage).not.toContain("Signed at (recorded)");
    const certificate = await textOf(result.certificatePdf);
    certificate.pages.forEach(page => {
      const text = page.text.replace(/\s+/g, " ");
      expect(text).toContain(TEST_HEADING);
      expect(text).toContain(TEST_NOTICE);
      expect(text).toContain("TEST audit certificate");
    });
    const certificateText = certificate.text.replace(/\s+/g, " ");
    expect(certificateText).toContain(
      "Consent: Test only; no terms acceptance was recorded"
    );
    expect(certificateText).toContain("No evidence record was saved");
    expect(certificateText).not.toContain(
      "retained separately in the evidence record"
    );
    expect(certificateText).not.toContain(
      "Factual record of the signing submission"
    );
    expect(certificateText).not.toContain("Explicit consent confirmed: Yes");
    for (const bytes of [result.signedPdf, result.certificatePdf]) {
      const document = await PDFDocument.load(bytes, { updateMetadata: false });
      expect(document.getTitle()).toContain(TEST_HEADING);
      expect(document.getSubject()).toContain(
        "TEST ONLY / NOT A SIGNED AGREEMENT"
      );
      expect(document.getSubject()).toContain(TEST_NOTICE);
      expect(document.getCreationDate()!.toISOString()).toBe(
        "2026-12-22T11:30:45.000Z"
      );
      expect(bytes.length).toBeLessThanOrEqual(20 * 1024 * 1024);
    }
  });

  it("preserves exact original page streams, resources, boxes, rotations and notes, with the same drawn-image embedding and scaling", async () => {
    const frozenOriginal = Buffer.from(original);
    const frozenSignature = Buffer.from(signature);
    const preview = await buildSignedAgreementPdfs(
      original,
      signature,
      metadata,
      TEST_OPTIONS
    );
    const live = await buildSignedAgreementPdfs(
      original,
      signature,
      liveMetadata
    );
    expect(original).toEqual(frozenOriginal);
    expect(signature).toEqual(frozenSignature);
    expect(await inspectAgreementPdf(original)).toEqual({
      sha256: sha256(frozenOriginal),
      pageCount: 2,
    });
    expect(metadata.originalSha256).not.toBe(
      sha256(original.subarray(0, original.length - 1))
    );
    const source = await PDFDocument.load(original);
    const signed = await PDFDocument.load(preview.signedPdf);
    const liveSigned = await PDFDocument.load(live.signedPdf);
    expect(signed.getPageCount()).toBe(source.getPageCount() + 1);
    for (let index = 0; index < source.getPageCount(); index++) {
      expect(
        contents(signed, index).map(stream => Buffer.from(stream.getContents()))
      ).toEqual(
        contents(source, index).map(stream => Buffer.from(stream.getContents()))
      );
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
    const imageStreams = (document: PDFDocument) => {
      const xobjects = document
        .getPage(2)
        .node.Resources()!
        .lookup(PDFName.of("XObject"), PDFDict);
      return xobjects
        .entries()
        .map(([, value]) => document.context.lookup(value, PDFRawStream));
    };
    const previewImages = imageStreams(signed);
    const liveImages = imageStreams(liveSigned);
    expect(previewImages).toHaveLength(1);
    expect(previewImages[0].dict.get(PDFName.of("Subtype"))!.toString()).toBe(
      "/Image"
    );
    expect(previewImages[0].dict.get(PDFName.of("Width"))!.toString()).toBe(
      "240"
    );
    expect(previewImages[0].dict.get(PDFName.of("Height"))!.toString()).toBe(
      "90"
    );
    expect(previewImages[0].getContents()).toEqual(liveImages[0].getContents());
    const imageOps = (document: PDFDocument) => {
      const decoded = contents(document, 2)
        .map(stream =>
          Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1")
        )
        .join("\n");
      const draw = decoded.match(/q\n([^q]*\/Image-[^\s]+ Do)\nQ/);
      expect(draw).not.toBeNull();
      // Position can move with test-only summary text; actual image scale must not change.
      const matrices = draw![1]
        .split("\n")
        .filter(line => line.endsWith(" cm"));
      expect(matrices.length).toBeGreaterThan(1);
      return matrices.slice(1);
    };
    expect(imageOps(signed)).toEqual(imageOps(liveSigned));
  });

  it("links exact marked PDF hashes and adds mode only to the test canonical hash manifest", async () => {
    const preview = await buildSignedAgreementPdfs(
      original,
      signature,
      metadata,
      TEST_OPTIONS
    );
    expect(preview.signedSha256).toBe(sha256(preview.signedPdf));
    expect(preview.certificateSha256).toBe(sha256(preview.certificatePdf));
    const certificate = (await textOf(preview.certificatePdf)).text;
    expect(certificate).toContain(sha256(original));
    expect(certificate).toContain(sha256(signature));
    expect(certificate).toContain(preview.signedSha256);
    expect(certificate).not.toContain(preview.certificateSha256);
    expect(preview.evidenceSha256).toBe(manifestHash(preview, metadata, true));
    expect(preview.evidenceSha256).not.toBe(
      manifestHash(preview, metadata, false)
    );
    expect(
      await buildSignedAgreementPdfs(
        original,
        signature,
        metadata,
        TEST_OPTIONS
      )
    ).toEqual(preview);
  });

  it("keeps TEST heading and notice on every continued certificate page without dropping metadata", async () => {
    const longMetadata = {
      ...metadata,
      signerAddress: `${"Long supplied test address line, Bristol BS1 1AA\n".repeat(110)}END-OF-TEST-ADDRESS`,
      userAgent: `${"Synthetic browser/123 with supplied platform details; ".repeat(100)}END-OF-TEST-AGENT`,
    };
    const result = await buildSignedAgreementPdfs(
      original,
      signature,
      longMetadata,
      TEST_OPTIONS
    );
    const certificate = await textOf(result.certificatePdf);
    expect(certificate.pages.length).toBeGreaterThan(3);
    expect(certificate.pages.length).toBeLessThanOrEqual(16);
    certificate.pages.forEach((page, index) => {
      const text = page.text.replace(/\s+/g, " ");
      expect(text).toContain(TEST_HEADING);
      expect(text).toContain(TEST_NOTICE);
      expect(text).toContain(
        index === 0
          ? "TEST audit certificate"
          : "TEST audit certificate (continued)"
      );
      expect(text).toContain(
        `TEST audit certificate page ${index + 1} of ${certificate.pages.length}`
      );
      expect(text).not.toContain("retained separately in the evidence record");
    });
    expect(certificate.text).toContain("END-OF-TEST-ADDRESS");
    expect(certificate.text).toContain("END-OF-TEST-AGENT");
    expect(certificate.text).toContain(result.signedSha256);
    const signed = await textOf(result.signedPdf);
    expect(signed.pages.length).toBeGreaterThan(3);
    expect(signed.text).toContain("END-OF-TEST-ADDRESS");
    expect(signed.text).toContain("END-OF-TEST-AGENT");
    expect(signed.pages.at(-1)!.text).toContain("Drawn signature");
    for (const page of signed.pages.slice(2)) {
      expect(page.text.replace(/\s+/g, " ")).toContain(TEST_HEADING);
      expect(page.text.replace(/\s+/g, " ")).toContain(TEST_NOTICE);
    }
    expect(result.evidenceSha256).toBe(
      manifestHash(result, longMetadata, true)
    );
  });

  it("permits false consent only in explicit test mode and never reports factual agreement consent", async () => {
    expect(metadata.consentConfirmed).toBe(false);
    const preview = await buildSignedAgreementPdfs(
      original,
      signature,
      metadata,
      TEST_OPTIONS
    );
    expect(preview.evidenceSha256).toBe(manifestHash(preview, metadata, true));
    for (const options of [undefined, {}, { testOnly: false }]) {
      await expect(
        buildSignedAgreementPdfs(original, signature, metadata, options)
      ).rejects.toThrow(/consent/);
    }
    const truePreview = await buildSignedAgreementPdfs(
      original,
      signature,
      liveMetadata,
      TEST_OPTIONS
    );
    for (const bytes of [
      preview.signedPdf,
      preview.certificatePdf,
      truePreview.signedPdf,
      truePreview.certificatePdf,
    ]) {
      const text = (await textOf(bytes)).text.replace(/\s+/g, " ");
      expect(text).toContain(
        "Consent: Test only; no terms acceptance was recorded"
      );
      expect(text).not.toContain("Explicit consent confirmed: Yes");
    }
    for (const consentConfirmed of [undefined, null, "true", 0]) {
      await expect(
        buildSignedAgreementPdfs(
          original,
          signature,
          {
            ...metadata,
            consentConfirmed: consentConfirmed as unknown as boolean,
          },
          TEST_OPTIONS
        )
      ).rejects.toThrow(/consent/);
    }
  });

  it("leaves omitted, empty and explicitly false options identical to factual live defaults", async () => {
    const live = await buildSignedAgreementPdfs(
      original,
      signature,
      liveMetadata
    );
    expect(
      await buildSignedAgreementPdfs(original, signature, liveMetadata, {})
    ).toEqual(live);
    expect(
      await buildSignedAgreementPdfs(original, signature, liveMetadata, {
        testOnly: false,
      })
    ).toEqual(live);
    const signedText = (await textOf(live.signedPdf)).text.replace(/\s+/g, " ");
    const certificateText = (await textOf(live.certificatePdf)).text.replace(
      /\s+/g,
      " "
    );
    expect(signedText).toContain("Agreement signature page");
    expect(signedText).toContain("Explicit consent confirmed: Yes");
    expect(certificateText).toContain("Agreement audit certificate");
    expect(certificateText).toContain(
      "Factual record of the signing submission and generated files."
    );
    expect(certificateText).toContain(
      "retained separately in the evidence record"
    );
    expect(certificateText).toContain("Explicit consent confirmed: Yes");
    for (const text of [signedText, certificateText]) {
      expect(text).not.toContain(TEST_HEADING);
      expect(text).not.toContain(TEST_NOTICE);
      expect(text).not.toContain("TEST ONLY");
      expect(text).not.toContain("Test only;");
    }
    const signed = await PDFDocument.load(live.signedPdf, {
      updateMetadata: false,
    });
    const certificate = await PDFDocument.load(live.certificatePdf, {
      updateMetadata: false,
    });
    expect(signed.getTitle()).toBe("Signed agreement");
    expect(certificate.getTitle()).toBe("Agreement audit certificate");
    expect(signed.getSubject()).toBe("Recorded agreement acceptance evidence");
    expect(certificate.getSubject()).toBe(
      "Recorded agreement acceptance evidence"
    );
    expect(live.evidenceSha256).toBe(manifestHash(live, liveMetadata, false));
  });

  it("still rejects invalid/blank/oversized PNGs and invalid metadata in test mode", async () => {
    const blank = await sharp({
      create: { width: 200, height: 80, channels: 4, background: "white" },
    })
      .png()
      .toBuffer();
    const corrupt = Buffer.from(signature);
    corrupt[corrupt.length - 1] ^= 1;
    for (const bad of [
      Buffer.alloc(0),
      Buffer.from("not PNG"),
      signature.subarray(0, 33),
      corrupt,
      blank,
      Buffer.alloc(256 * 1024 + 1),
    ]) {
      await expect(
        buildSignedAgreementPdfs(original, bad, metadata, TEST_OPTIONS)
      ).rejects.toThrow(/PNG|signature/);
    }
    for (const [changes, error] of [
      [{ originalSha256: "0".repeat(64) }, /Original PDF SHA-256/],
      [{ signatureSha256: "0".repeat(64) }, /Signature PNG SHA-256/],
      [{ signedAt: "2026-02-30T01:00:00Z" }, /valid ISO timestamp/],
      [{ signerName: "Test\u0000" }, /control characters/],
      [{ signerName: "王漢" }, /Unsupported glyph/],
      [{ userAgent: "x".repeat(8193) }, /userAgent.*8192/],
      [{ signerName: "x\n".repeat(200) }, /single separate signature page/],
      [{ signerAddress: "x\n".repeat(3000) }, /16-page/],
    ] as [Partial<SigningMetadata>, RegExp][]) {
      await expect(
        buildSignedAgreementPdfs(
          original,
          signature,
          { ...metadata, ...changes },
          TEST_OPTIONS
        )
      ).rejects.toThrow(error);
    }
    await expect(
      buildSignedAgreementPdfs(
        Buffer.alloc(10 * 1024 * 1024 + 1),
        signature,
        metadata,
        TEST_OPTIONS
      )
    ).rejects.toThrow(/10 MiB/);
  });
});
