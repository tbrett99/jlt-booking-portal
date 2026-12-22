import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import fontkit from "@pdf-lib/fontkit";
import { PDFParse } from "pdf-parse";
import sharp from "sharp";
import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFStream,
  PDFWriter,
  degrees,
} from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import type { SigningMetadata } from "../shared/signed-agreements";
import {
  buildSignedAgreementPdfs,
  inspectAgreementPdf,
  validateDrawnSignature,
} from "./signed-agreement-pdf";

const sha256 = (value: Buffer | string) =>
  createHash("sha256").update(value).digest("hex");
const url = (value: Buffer) =>
  `data:image/png;base64,${value.toString("base64")}`;
let original: Buffer;
let signature: Buffer;
let metadata: SigningMetadata;

async function syntheticPdf(
  pages = 2,
  useObjectStreams = true
): Promise<Buffer> {
  const document = await PDFDocument.create();
  document.registerFontkit(fontkit);
  const font = await document.embedFont(
    await readFile(resolve(process.cwd(), "server/assets/DejaVuSans.ttf")),
    { subset: true }
  );
  for (let index = 0; index < pages; index++) {
    const page = document.addPage([420 + index, 595 + index]);
    page.drawText(`Original clause ${index + 1}: “Frozen terms” cost £125.`, {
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
      Contents: `Original note ${index + 1}`,
    });
    page.node.set(
      PDFName.Annots,
      document.context.obj([document.context.register(annotation)])
    );
  }
  return Buffer.from(
    await document.save({ addDefaultPage: false, useObjectStreams })
  );
}

async function textOf(
  bytes: Buffer
): Promise<{ text: string; pages: { text: string; num: number }[] }> {
  const parser = new PDFParse({ data: bytes });
  try {
    return await parser.getText();
  } finally {
    await parser.destroy();
  }
}

function rawContents(document: PDFDocument, index: number): Buffer[] {
  const content = document.getPage(index).node.Contents();
  const streams =
    content instanceof PDFArray
      ? content.asArray().map(value => document.context.lookup(value))
      : content
        ? [content]
        : [];
  return streams.map(stream => {
    expect(stream).toBeInstanceOf(PDFRawStream);
    return Buffer.from((stream as PDFRawStream).getContents());
  });
}

function resourceStreamHashes(document: PDFDocument, index: number): string[] {
  const seen = new Set<object>();
  const hashes: string[] = [];
  function walk(value: any): void {
    if (!value || seen.has(value)) return;
    seen.add(value);
    if (value instanceof PDFStream) {
      hashes.push(sha256(Buffer.from(value.getContents())));
      walk(value.dict);
    } else if (value instanceof PDFArray) value.asArray().forEach(walk);
    else if (value.entries)
      value.entries().forEach(([, child]: any) => walk(child));
    else if (value.objectNumber) walk(document.context.lookup(value));
  }
  walk(document.getPage(index).node.Resources());
  return hashes.sort();
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, body, checksum]);
}
function handcraftedPng(width: number, height: number, pixels: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

beforeAll(async () => {
  original = await syntheticPdf();
  const width = 220;
  const height = 80;
  const pixels = Buffer.alloc(width * height * 4, 255);
  // Synthetic test ink, not a person's signature or a generated visual deliverable.
  for (let x = 15; x < 200; x++) {
    const centre = Math.round(35 + Math.sin(x / 8) * 13);
    for (let y = centre - 2; y <= centre + 2; y++) {
      const index = (y * width + x) * 4;
      pixels[index] = pixels[index + 1] = pixels[index + 2] = 15;
    }
  }
  signature = await sharp(pixels, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
  metadata = {
    reference: "agreement-evidence-v1:synthetic-123",
    versionLabel: "Terms “2026” – £125",
    signerName: "Zoë Łukasz Иванова",
    signerEmail: "zoe@example.test",
    signerAddress: "12 O’Connell Street\nBristol BS1 1AA",
    signedAt: "2026-12-22T11:30:45.123Z",
    ipAddress: "192.0.2.12",
    userAgent: "Synthetic offline test / 1.0",
    consentConfirmed: true,
    originalSha256: sha256(original),
    signatureSha256: sha256(signature),
  };
});

describe("signed agreement PDFs: original preservation and factual linked evidence", () => {
  it("inspects the exact original bytes and supports classic and object-stream PDFs", async () => {
    expect(await inspectAgreementPdf(original)).toEqual({
      sha256: sha256(original),
      pageCount: 2,
    });
    const classic = await syntheticPdf(3, false);
    expect(await inspectAgreementPdf(classic)).toEqual({
      sha256: sha256(classic),
      pageCount: 3,
    });
  });

  it("copies original page contents/resources/boxes/rotation/notes unchanged and appends only one signature page", async () => {
    const frozenOriginal = Buffer.from(original);
    const result = await buildSignedAgreementPdfs(
      original,
      signature,
      metadata
    );
    expect(original).toEqual(frozenOriginal);
    const source = await PDFDocument.load(original);
    const signed = await PDFDocument.load(result.signedPdf);
    expect(signed.getPageCount()).toBe(source.getPageCount() + 1);
    for (let index = 0; index < source.getPageCount(); index++) {
      expect(rawContents(signed, index)).toEqual(rawContents(source, index));
      expect(resourceStreamHashes(signed, index)).toEqual(
        resourceStreamHashes(source, index)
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
      const sourceNote = source.getPage(index).node.Annots()!.lookup(0);
      const signedNote = signed.getPage(index).node.Annots()!.lookup(0);
      expect(sourceNote).toBeDefined();
      expect(signedNote).toBeDefined();
      expect(signedNote!.toString()).toBe(sourceNote!.toString());
    }
    const extracted = await textOf(result.signedPdf);
    expect(extracted.pages[0].text).toContain("“Frozen terms” cost £125.");
    expect(extracted.pages[0].text).not.toContain("signature page");
    expect(extracted.pages[2].text).toContain("Agreement signature page");
    expect(extracted.pages[2].text).toContain(metadata.signerName);
    expect(extracted.pages[2].text).toContain(metadata.versionLabel);
    const resources = signed.getPage(2).node.Resources()!;
    const imageResources = resources.lookup(PDFName.of("XObject"));
    expect(imageResources).toBeDefined();
    expect(imageResources!.toString()).toMatch(/Image/);
  });

  it("links certificate to original/signature/signed SHA-256, retains certificate hash externally, and hashes a canonical evidence manifest", async () => {
    const result = await buildSignedAgreementPdfs(
      original,
      signature,
      metadata
    );
    expect(result.signedSha256).toBe(sha256(result.signedPdf));
    expect(result.certificateSha256).toBe(sha256(result.certificatePdf));
    const certificate = await textOf(result.certificatePdf);
    expect(certificate.text).toContain(metadata.originalSha256);
    expect(certificate.text).toContain(metadata.signatureSha256);
    expect(certificate.text).toContain(result.signedSha256);
    expect(certificate.text).not.toContain(result.certificateSha256);
    expect(certificate.text).toContain(metadata.signerAddress!.split("\n")[0]);
    expect(certificate.text).toContain(metadata.userAgent!);
    expect(certificate.text).toContain("Explicit consent confirmed:");
    const readableText = certificate.text.replace(/\s+/g, " ");
    expect(readableText).toContain(
      "This signing record was generated by the JLT Portal and records the electronic signature, signing details and associated audit evidence."
    );
    expect(readableText).not.toContain("not a qualified electronic signature");
    expect(readableText).not.toContain("determination of legal validity");
    expect(certificate.text).not.toMatch(
      /legally valid|legally binding|qualified signing provider/i
    );
    expect(result.evidenceSha256).toBe(
      sha256(
        JSON.stringify({
          schema: "agreement-evidence-v1",
          reference: metadata.reference,
          versionLabel: metadata.versionLabel,
          signerName: metadata.signerName,
          signerEmail: metadata.signerEmail,
          signerAddress: metadata.signerAddress,
          signedAt: metadata.signedAt,
          ipAddress: metadata.ipAddress,
          userAgent: metadata.userAgent,
          consentConfirmed: true,
          originalSha256: metadata.originalSha256,
          signatureSha256: metadata.signatureSha256,
          signedSha256: result.signedSha256,
          certificateSha256: result.certificateSha256,
        })
      )
    );
  });

  it("uses the recorded ISO date, not generation time, and produces deterministic outputs", async () => {
    const first = await buildSignedAgreementPdfs(original, signature, metadata);
    const second = await buildSignedAgreementPdfs(
      original,
      signature,
      metadata
    );
    expect(first).toEqual(second);
    for (const bytes of [first.signedPdf, first.certificatePdf]) {
      const document = await PDFDocument.load(bytes, { updateMetadata: false });
      // PDF dates have second precision; original recorded milliseconds remain visible in text.
      expect(document.getCreationDate()!.toISOString()).toBe(
        "2026-12-22T11:30:45.000Z"
      );
      expect(document.getModificationDate()).toEqual(
        document.getCreationDate()
      );
      expect(bytes.length).toBeLessThanOrEqual(20 * 1024 * 1024);
    }
    expect((await textOf(first.certificatePdf)).text).toContain(
      metadata.signedAt
    );
  });

  it("renders injection-like metadata as literal text, with no remote resources, actions or HTML interpretation", async () => {
    const payload =
      "<script>alert('x')</script> & $(whoami) https://example.test/evil";
    const result = await buildSignedAgreementPdfs(original, signature, {
      ...metadata,
      signerName: payload,
      userAgent: ") Tj /JavaScript (alert(1))",
    });
    const signed = await PDFDocument.load(result.signedPdf);
    expect(signed.catalog.get(PDFName.of("OpenAction"))).toBeUndefined();
    expect(signed.catalog.get(PDFName.of("AA"))).toBeUndefined();
    expect((await textOf(result.signedPdf)).text).toContain(payload);
    expect((await textOf(result.certificatePdf)).text).toContain(
      ") Tj /JavaScript (alert(1))"
    );
  });

  it("paginates long/multiline metadata in the separate certificate without adding more signature pages or dropping final text", async () => {
    const address = `${"Long address line 12, Bristol BS1 1AA\n".repeat(130)}END-OF-ADDRESS`;
    const agent = `${"Browser/123 platform with long recorded agent details; ".repeat(100)}END-OF-USER-AGENT`;
    const result = await buildSignedAgreementPdfs(original, signature, {
      ...metadata,
      signerAddress: address,
      userAgent: agent,
    });
    const signed = await textOf(result.signedPdf);
    // The approved combined record retains exceptional long optional details
    // inside clearly identified audit continuation pages, before one last signature.
    expect(signed.pages.length).toBeGreaterThan(3);
    expect(signed.pages.at(-1)!.text).toContain("Agreement signature page");
    expect(
      signed.pages.filter(page => page.text.includes("Drawn signature"))
    ).toHaveLength(1);
    expect(signed.text).toContain("END-OF-ADDRESS");
    expect(signed.text).toContain("END-OF-USER-AGENT");
    const certificate = await textOf(result.certificatePdf);
    expect(certificate.pages.length).toBeGreaterThan(3);
    expect(certificate.pages.length).toBeLessThanOrEqual(16);
    expect(certificate.text).toContain("END-OF-ADDRESS");
    expect(certificate.text).toContain("END-OF-USER-AGENT");
    expect(certificate.text).toContain(result.signedSha256);
    expect(certificate.text).toContain(
      `Audit certificate page ${certificate.pages.length} of ${certificate.pages.length}`
    );
  });

  it("rejects excessive text, multiline summary overflow and certificate page overflow instead of silently truncating", async () => {
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        userAgent: "x".repeat(8193),
      })
    ).rejects.toThrow(/userAgent.*8192/);
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        signerName: "x\n".repeat(200),
      })
    ).rejects.toThrow(/single separate signature page/);
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        signerAddress: "x\n".repeat(3000),
      })
    ).rejects.toThrow(/16-page/);
  });

  it("rejects unsupported Unicode clearly without transliterating, and rejects invisible controls", async () => {
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        signerName: "王漢",
      })
    ).rejects.toThrow(/Unsupported glyph U\+738B.*signerName/);
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        userAgent: "agent 💩",
      })
    ).rejects.toThrow(/Unsupported glyph U\+1F4A9.*userAgent/);
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        signerName: "Name\u202e",
      })
    ).rejects.toThrow(/Unsupported glyph U\+202E/);
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        signerName: "Name\u0000",
      })
    ).rejects.toThrow(/control characters/);
  });

  it("requires consent, accurate cryptographic hashes and a valid unmodified ISO timestamp", async () => {
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        consentConfirmed: false,
      })
    ).rejects.toThrow(/consent/);
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        originalSha256: "0".repeat(64),
      })
    ).rejects.toThrow(/Original PDF SHA-256/);
    await expect(
      buildSignedAgreementPdfs(original, signature, {
        ...metadata,
        signatureSha256: "0".repeat(64),
      })
    ).rejects.toThrow(/Signature PNG SHA-256/);
    for (const signedAt of [
      "bad",
      "2026-02-30T01:00:00Z",
      "2026-12-22",
      "2026-12-22T24:00:00Z",
    ]) {
      await expect(
        buildSignedAgreementPdfs(original, signature, { ...metadata, signedAt })
      ).rejects.toThrow(/valid ISO timestamp/);
    }
  });
});

describe("drawn PNG signature validation", () => {
  it("decodes actual nonblank PNG ink and hashes the exact accepted bytes", async () => {
    expect(await validateDrawnSignature(url(signature))).toEqual({
      bytes: signature,
      sha256: sha256(signature),
    });
  });

  it("rejects missing, wrong-type, noncanonical, whitespace and malformed signature data URLs", async () => {
    for (const value of [
      undefined,
      null,
      "",
      "data:image/jpeg;base64,AAAA",
      "data:image/png;base64,",
      "data:image/png;base64,AB==",
      url(signature).replace(/=$/, ""),
      `${url(signature)}\n`,
      "data:image/png;base64,@@@@",
      "data:image/png;charset=utf-8;base64,AAAA",
    ]) {
      await expect(validateDrawnSignature(value as string)).rejects.toThrow(
        /signature|Signature/
      );
    }
    await expect(
      buildSignedAgreementPdfs(original, Buffer.alloc(0), metadata)
    ).rejects.toThrow(/signature is required/);
  });

  it("rejects blank white/transparent, negligible ink and malformed/truncated PNGs by actual decoding", async () => {
    const white = await sharp({
      create: { width: 200, height: 80, channels: 4, background: "white" },
    })
      .png()
      .toBuffer();
    const transparent = await sharp({
      create: {
        width: 200,
        height: 80,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toBuffer();
    const dot = await sharp({
      create: { width: 1, height: 1, channels: 4, background: "black" },
    })
      .png()
      .toBuffer();
    const filled = await sharp({
      create: { width: 200, height: 80, channels: 4, background: "black" },
    })
      .png()
      .toBuffer();
    for (const image of [white, transparent, dot, filled])
      await expect(validateDrawnSignature(url(image))).rejects.toThrow(
        /blank|readable drawn ink/
      );
    const corrupt = Buffer.from(signature);
    corrupt[corrupt.length - 1] ^= 1;
    for (const image of [
      Buffer.from("not a png"),
      signature.subarray(0, 33),
      corrupt,
      Buffer.concat([signature, Buffer.from("extra")]),
    ]) {
      await expect(validateDrawnSignature(url(image))).rejects.toThrow(/PNG/);
    }
    // Valid chunk CRCs and dimensions, but a PNG scanline payload too short to decode.
    const unreadable = handcraftedPng(200, 80, Buffer.alloc(8));
    await expect(validateDrawnSignature(url(unreadable))).rejects.toThrow(
      /unreadable/
    );
  });

  it("enforces decoded pixel and encoded/actual byte bounds before accepting any signature", async () => {
    const huge = await sharp({
      create: { width: 1001, height: 1000, channels: 4, background: "black" },
    })
      .png()
      .toBuffer();
    expect(huge.length).toBeLessThan(256 * 1024);
    await expect(validateDrawnSignature(url(huge))).rejects.toThrow(
      /1 million pixels/
    );
    await expect(
      validateDrawnSignature(
        `data:image/png;base64,${"A".repeat(4 * Math.ceil((256 * 1024) / 3) + 4)}`
      )
    ).rejects.toThrow(/256 KiB/);
    await expect(
      validateDrawnSignature(url(Buffer.alloc(256 * 1024 + 1)))
    ).rejects.toThrow(/256 KiB/);
    await expect(
      buildSignedAgreementPdfs(original, Buffer.alloc(256 * 1024 + 1), metadata)
    ).rejects.toThrow(/256 KiB/);
  });
});

describe("original PDF validation and limits", () => {
  it("rejects missing, malformed, truncated and zero-page documents", async () => {
    const zero = Buffer.from(
      await (await PDFDocument.create()).save({ addDefaultPage: false })
    );
    for (const bytes of [
      Buffer.alloc(0),
      Buffer.from("not a pdf"),
      Buffer.from("%PDF-1.7\nSynthetic invalid document\n%%EOF"),
      original.subarray(0, original.length - 7),
      zero,
    ]) {
      await expect(inspectAgreementPdf(bytes)).rejects.toThrow(/PDF/);
    }
  });

  it("rejects encrypted PDFs even when a readable page tree is present", async () => {
    const document = await PDFDocument.load(original);
    const encryption = document.context.obj({
      Filter: "Standard",
      V: 1,
      R: 2,
      Length: 40,
      P: -4,
    });
    document.context.trailerInfo.Encrypt =
      document.context.register(encryption);
    const encrypted = Buffer.from(await document.save());
    await expect(inspectAgreementPdf(encrypted)).rejects.toThrow(/Encrypted/);
    await expect(
      buildSignedAgreementPdfs(encrypted, signature, {
        ...metadata,
        originalSha256: sha256(encrypted),
      })
    ).rejects.toThrow(/Encrypted/);
  });

  it("rejects cyclic/inconsistent page trees and malformed content streams instead of silently repairing", async () => {
    const cycle = await PDFDocument.load(original);
    const tree = cycle.catalog.Pages();
    tree.Kids().push(cycle.context.getObjectRef(tree)!);
    // Serialize its objects directly: PDFDocument.save itself traverses page trees.
    const cyclicBytes = Buffer.from(
      await PDFWriter.forContext(cycle.context, 50).serializeToBuffer()
    );
    await expect(inspectAgreementPdf(cyclicBytes)).rejects.toThrow(
      /page parent|cyclic/
    );
    const badCount = await PDFDocument.load(original);
    badCount.catalog.Pages().set(PDFName.of("Count"), badCount.context.obj(12));
    await expect(
      inspectAgreementPdf(Buffer.from(await badCount.save()))
    ).rejects.toThrow(/page count/);
    const badStream = await PDFDocument.load(original);
    const invalid = badStream.context.stream(Buffer.from([1, 2, 3]), {
      Filter: "FlateDecode",
    });
    badStream
      .getPage(0)
      .node.set(PDFName.of("Contents"), badStream.context.register(invalid));
    await expect(
      inspectAgreementPdf(Buffer.from(await badStream.save()))
    ).rejects.toThrow(/Invalid agreement PDF/);
  });

  it("accepts 150 original pages, rejects 151, and applies 10 MiB limit", async () => {
    const withinLimit = await syntheticPdf(150);
    expect((await inspectAgreementPdf(withinLimit)).pageCount).toBe(150);
    await expect(inspectAgreementPdf(await syntheticPdf(151))).rejects.toThrow(
      /150 pages/
    );
    await expect(
      inspectAgreementPdf(Buffer.alloc(10 * 1024 * 1024 + 1))
    ).rejects.toThrow(/10 MiB/);
    await expect(
      buildSignedAgreementPdfs(
        Buffer.alloc(10 * 1024 * 1024 + 1),
        signature,
        metadata
      )
    ).rejects.toThrow(/10 MiB/);
  });
});
