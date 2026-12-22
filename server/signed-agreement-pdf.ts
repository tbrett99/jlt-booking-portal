import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import sharp from "sharp";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFInvalidObject,
  PDFName,
  PDFNumber,
  PDFPageLeaf,
  PDFPageTree,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
  rgb,
  type PDFFont,
  type PDFObject,
  type PDFPage,
} from "pdf-lib";
import type { SigningMetadata } from "../shared/signed-agreements";
import {
  businessIdentitySchema,
  type AgreementBusinessIdentity,
} from "../shared/agreement-business-identity";
import {
  AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE,
  AGREEMENT_FEE_SCHEDULE_VAT_NOTICE,
  formatAgreementFee,
  snapshotAgreementFeeSchedule,
  type AgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";

const MAX_ORIGINAL_BYTES = 10 * 1024 * 1024;
const MAX_ORIGINAL_PAGES = 150;
const MAX_SIGNATURE_BYTES = 256 * 1024;
const MAX_SIGNATURE_PIXELS = 1_000_000;
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
const MAX_CERTIFICATE_PAGES = 16;
const PNG_PREFIX = "data:image/png;base64,";
const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const WIDTH = 595.28;
const HEIGHT = 841.89;
const MARGIN = 44;
const TEXT_WIDTH = WIDTH - MARGIN * 2;
const SHA256 = /^[a-f0-9]{64}$/;
const hash = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
function failure(message: string): never {
  throw new Error(message);
}

/** Validate the page tree before pdf-lib recursively traverses it. */
function validatePageTree(document: PDFDocument): number {
  const seen = new Set<PDFObject>();
  let pages = 0;
  const visit = (node: PDFObject | undefined, depth: number): number => {
    if (!(node instanceof PDFDict) || seen.has(node) || depth > 32) {
      return failure("Invalid agreement PDF: malformed or cyclic page tree.");
    }
    seen.add(node);
    if (node instanceof PDFPageLeaf) {
      if (++pages > MAX_ORIGINAL_PAGES)
        return failure("Agreement PDF exceeds 150 pages.");
      const box = node.MediaBox();
      if (
        box.size() !== 4 ||
        !box
          .asArray()
          .every(
            value =>
              value instanceof PDFNumber && Number.isFinite(value.asNumber())
          )
      ) {
        return failure("Invalid agreement PDF: malformed page dimensions.");
      }
      const [x1, y1, x2, y2] = box
        .asArray()
        .map(value => (value as PDFNumber).asNumber());
      if (x2 <= x1 || y2 <= y1)
        return failure("Invalid agreement PDF: empty page dimensions.");
      return 1;
    }
    if (!(node instanceof PDFPageTree))
      return failure("Invalid agreement PDF: missing page tree.");
    let count = 0;
    const children = node.Kids();
    if (children.size() > MAX_ORIGINAL_PAGES * 2)
      return failure("Invalid agreement PDF: excessive page tree.");
    for (const child of children.asArray()) {
      if (!(child instanceof PDFRef))
        return failure("Invalid agreement PDF: invalid page reference.");
      const resolved = document.context.lookup(child);
      if (
        !(resolved instanceof PDFDict) ||
        resolved.get(PDFName.Parent)?.toString() !==
          document.context.getObjectRef(node)?.toString()
      ) {
        return failure("Invalid agreement PDF: inconsistent page parent.");
      }
      count += visit(resolved, depth + 1);
    }
    if (node.Count().asNumber() !== count)
      return failure("Invalid agreement PDF: inconsistent page count.");
    return count;
  };
  if (document.catalog.Pages().get(PDFName.Parent))
    failure("Invalid agreement PDF: root page tree has a parent.");
  const count = visit(document.catalog.Pages(), 0);
  if (!count) return failure("Agreement PDF must contain at least one page.");
  return count;
}

/** Check dangling references, rather than allowing pdf-lib to silently repair them. */
function validateObjects(document: PDFDocument): void {
  const seen = new Set<PDFObject>();
  const objects = document.context.enumerateIndirectObjects();
  if (objects.length > 50_000)
    failure("Invalid agreement PDF: excessive object count.");
  const visit = (object: PDFObject | undefined, depth: number): void => {
    if (!object || object instanceof PDFInvalidObject)
      failure("Invalid agreement PDF: malformed or missing object.");
    if (seen.has(object)) return;
    if (depth > 128 || seen.size > 100_000)
      failure("Invalid agreement PDF: excessive object nesting.");
    seen.add(object);
    if (object instanceof PDFRef)
      visit(document.context.lookup(object), depth + 1);
    else if (object instanceof PDFArray)
      object.asArray().forEach(value => visit(value, depth + 1));
    else if (object instanceof PDFStream) {
      const length = object.dict.lookup(PDFName.of("Length"));
      if (
        object instanceof PDFRawStream &&
        (!(length instanceof PDFNumber) ||
          length.asNumber() !== object.getContentsSize())
      ) {
        failure("Invalid agreement PDF: inconsistent stream length.");
      }
      visit(object.dict, depth + 1);
    } else if (object instanceof PDFDict)
      object.entries().forEach(([, value]) => visit(value, depth + 1));
  };
  for (const [, object] of objects) visit(object, 0);
}

function validateContentStreams(document: PDFDocument): void {
  // No rewriting or overlays. Decoding here detects unreadable content streams;
  // limits also bound oversized compressed page contents before copying them.
  let total = 0;
  for (const page of document.getPages()) {
    const contents = page.node.Contents();
    const streams =
      contents instanceof PDFArray
        ? contents.asArray().map(value => document.context.lookup(value))
        : contents
          ? [contents]
          : [];
    for (const stream of streams) {
      if (!(stream instanceof PDFRawStream))
        failure("Invalid agreement PDF: malformed page content stream.");
      const decoded = decodePDFRawStream(stream);
      let size = 0;
      for (;;) {
        const bytes = decoded.getBytes(64 * 1024);
        size += bytes.length;
        total += bytes.length;
        if (size > 32 * 1024 * 1024 || total > 64 * 1024 * 1024) {
          failure(
            "Invalid agreement PDF: decompressed page content exceeds safety limits."
          );
        }
        if (bytes.length < 64 * 1024) break;
      }
    }
  }
}

async function loadAgreementPdf(original: Buffer): Promise<PDFDocument> {
  if (!Buffer.isBuffer(original) || original.length === 0)
    failure("Agreement PDF is missing.");
  if (original.length > MAX_ORIGINAL_BYTES)
    failure("Agreement PDF exceeds 10 MiB.");
  if (
    !/^%PDF-(?:1\.[0-7]|2\.0)(?:[\r\n\t ])/.test(
      original.subarray(0, 20).toString("latin1")
    )
  ) {
    failure("Invalid agreement PDF header.");
  }
  const tail = original
    .subarray(Math.max(0, original.length - 1024))
    .toString("latin1");
  const end = /startxref\s+(\d+)\s+%%EOF[\x00\t\n\f\r ]*$/.exec(tail);
  const offset = end ? Number(end[1]) : -1;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= original.length ||
    !/^(?:xref\s|\d+\s+\d+\s+obj\b)/.test(
      original.subarray(offset, offset + 80).toString("latin1")
    )
  ) {
    failure(
      "Invalid agreement PDF: missing or malformed cross-reference/end marker."
    );
  }
  try {
    const document = await PDFDocument.load(original, {
      ignoreEncryption: false,
      throwOnInvalidObject: true,
      updateMetadata: false,
    });
    if (document.isEncrypted || document.context.trailerInfo.Encrypt)
      failure("Encrypted agreement PDFs are not supported.");
    validatePageTree(document);
    validateObjects(document);
    validateContentStreams(document);
    return document;
  } catch (error) {
    if (error instanceof Error && /encrypted/i.test(error.message))
      failure("Encrypted agreement PDFs are not supported.");
    if (
      error instanceof Error &&
      /^(?:Invalid agreement PDF|Agreement PDF)/.test(error.message)
    )
      throw error;
    failure("Invalid agreement PDF: the document could not be parsed.");
  }
}

export async function inspectAgreementPdf(
  original: Buffer
): Promise<{ sha256: string; pageCount: number }> {
  const document = await loadAgreementPdf(original);
  return { sha256: hash(original), pageCount: document.getPageCount() };
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(bytes: Buffer): number {
  let value = 0xffffffff;
  for (let index = 0; index < bytes.length; index++)
    value = CRC_TABLE[(value ^ bytes[index]) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

async function validateSignatureBytes(bytes: Buffer): Promise<void> {
  if (!Buffer.isBuffer(bytes) || !bytes.length)
    failure("A drawn PNG signature is required.");
  if (bytes.length > MAX_SIGNATURE_BYTES)
    failure("Signature PNG exceeds 256 KiB.");
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC))
    failure("Signature must be an actual PNG image.");
  let position = 8;
  let hasHeader = false;
  let hasData = false;
  let hasEnd = false;
  while (position < bytes.length) {
    if (position + 12 > bytes.length)
      failure("Invalid or unreadable signature PNG.");
    const length = bytes.readUInt32BE(position);
    const end = position + 12 + length;
    if (end > bytes.length) failure("Invalid or unreadable signature PNG.");
    const type = bytes.subarray(position + 4, position + 8).toString("ascii");
    if (
      crc32(bytes.subarray(position + 4, end - 4)) !==
      bytes.readUInt32BE(end - 4)
    ) {
      failure("Invalid or unreadable signature PNG checksum.");
    }
    if (!hasHeader && type !== "IHDR") failure("Invalid signature PNG header.");
    if (type === "IHDR") {
      if (hasHeader || length !== 13) failure("Invalid signature PNG header.");
      hasHeader = true;
      const width = bytes.readUInt32BE(position + 8);
      const height = bytes.readUInt32BE(position + 12);
      if (!width || !height || width * height > MAX_SIGNATURE_PIXELS)
        failure(
          "Signature PNG exceeds 1 million pixels or has empty dimensions."
        );
    }
    if (["acTL", "fcTL", "fdAT"].includes(type))
      failure("Animated signature PNGs are not supported.");
    if (type === "IDAT") hasData = true;
    if (type === "IEND") {
      if (length !== 0 || end !== bytes.length)
        failure("Invalid signature PNG end marker.");
      hasEnd = true;
    }
    position = end;
  }
  if (!hasHeader || !hasData || !hasEnd)
    failure("Invalid or unreadable signature PNG.");
  try {
    const image = sharp(bytes, {
      limitInputPixels: MAX_SIGNATURE_PIXELS,
      failOn: "warning",
      animated: false,
    });
    const metadata = await image.metadata();
    if (
      metadata.format !== "png" ||
      !metadata.width ||
      !metadata.height ||
      metadata.width * metadata.height > MAX_SIGNATURE_PIXELS ||
      (metadata.pages ?? 1) !== 1
    ) {
      failure("Invalid signature PNG dimensions or format.");
    }
    // Force actual decoding; PNG headers alone do not establish readable ink.
    const { data, info } = await image
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let ink = 0;
    let minX = info.width;
    let minY = info.height;
    let maxX = -1;
    let maxY = -1;
    let minLuminance = 255;
    let maxLuminance = 0;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        const index = (y * info.width + x) * 4;
        const alpha = data[index + 3] / 255;
        const luminance =
          (0.2126 * data[index] +
            0.7152 * data[index + 1] +
            0.0722 * data[index + 2]) *
            alpha +
          255 * (1 - alpha);
        minLuminance = Math.min(minLuminance, luminance);
        maxLuminance = Math.max(maxLuminance, luminance);
        if (luminance < 220) {
          ink++;
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
      }
    }
    if (
      ink < 8 ||
      maxX - minX < 2 ||
      maxY - minY < 2 ||
      maxLuminance - minLuminance < 20
    ) {
      failure("Signature PNG is blank or has no readable drawn ink.");
    }
  } catch (error) {
    if (
      error instanceof Error &&
      /^(?:Signature PNG|Invalid signature)/.test(error.message)
    )
      throw error;
    failure("Invalid or unreadable signature PNG.");
  }
}

export async function validateDrawnSignature(
  dataUrl: string
): Promise<{ bytes: Buffer; sha256: string }> {
  const maxBase64 = 4 * Math.ceil(MAX_SIGNATURE_BYTES / 3);
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(PNG_PREFIX))
    failure("A drawn PNG signature data URL is required.");
  if (dataUrl.length > PNG_PREFIX.length + maxBase64)
    failure("Signature PNG exceeds 256 KiB.");
  const encoded = dataUrl.slice(PNG_PREFIX.length);
  if (
    !encoded ||
    encoded.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
  ) {
    failure("Signature PNG requires canonical base64 encoding.");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded)
    failure("Signature PNG requires canonical base64 encoding.");
  await validateSignatureBytes(bytes);
  return { bytes, sha256: hash(bytes) };
}

let fontBytes: Promise<Buffer> | undefined;
function readBundledFont(): Promise<Buffer> {
  // Production esbuild output is dist/index.js; never resolve relative to dist.
  // Deployments must retain this repository asset and its accompanying license.
  return (fontBytes ??= readFile(
    resolve(process.cwd(), "server/assets/DejaVuSans.ttf")
  ).catch(() => {
    fontBytes = undefined;
    return failure(
      "Bundled agreement font is missing: server/assets/DejaVuSans.ttf must be included in the deployment."
    );
  }));
}

function validateMetadata(
  metadata: SigningMetadata,
  original: Buffer,
  signature: Buffer,
  testOnly = false
): Date {
  if (
    !metadata ||
    (metadata.consentConfirmed !== true &&
      (!testOnly || metadata.consentConfirmed !== false))
  )
    failure("Explicit signing consent is required.");
  const limits: Record<string, number> = {
    reference: 256,
    versionLabel: 512,
    signerName: 512,
    signerEmail: 512,
    signerAddress: 8192,
    signedAt: 64,
    ipAddress: 256,
    userAgent: 8192,
    originalSha256: 64,
    signatureSha256: 64,
  };
  let total = 0;
  for (const [field, limit] of Object.entries(limits)) {
    const value = metadata[field as keyof SigningMetadata];
    if (
      value == null &&
      ["signerAddress", "ipAddress", "userAgent"].includes(field)
    )
      continue;
    if (
      typeof value !== "string" ||
      value.length > limit ||
      (!value.trim() &&
        !["signerAddress", "ipAddress", "userAgent"].includes(field))
    ) {
      failure(
        `Invalid signing metadata: ${field} must be text within ${limit} characters.`
      );
    }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))
      failure(
        `Invalid signing metadata: ${field} contains unsupported control characters.`
      );
    total += value.length;
  }
  if (metadata.businessIdentity) {
    for (const value of Object.values(metadata.businessIdentity))
      if (typeof value === "string") total += value.length;
  }
  if (total > 20_000) failure("Signing metadata exceeds 20000 characters.");
  if (
    !SHA256.test(metadata.originalSha256) ||
    metadata.originalSha256 !== hash(original)
  )
    failure("Original PDF SHA-256 does not match signing metadata.");
  if (
    !SHA256.test(metadata.signatureSha256) ||
    metadata.signatureSha256 !== hash(signature)
  )
    failure("Signature PNG SHA-256 does not match signing metadata.");
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(
      metadata.signedAt
    );
  const date = new Date(metadata.signedAt);
  if (
    !iso ||
    !Number.isFinite(date.getTime()) ||
    Number(iso[2]) < 1 ||
    Number(iso[2]) > 12 ||
    Number(iso[3]) < 1 ||
    Number(iso[3]) >
      new Date(Date.UTC(Number(iso[1]), Number(iso[2]), 0)).getUTCDate() ||
    Number(iso[4]) > 23 ||
    Number(iso[5]) > 59 ||
    Number(iso[6]) > 59 ||
    Number(iso[8] ?? 0) > 23 ||
    Number(iso[9] ?? 0) > 59
  ) {
    failure("Signing metadata signedAt must be a valid ISO timestamp.");
  }
  return date;
}

function assertGlyphs(font: PDFFont, metadata: SigningMetadata): void {
  const supported = new Set(font.getCharacterSet());
  const visit = (value: unknown, field: string): void => {
    if (value && typeof value === "object") {
      for (const [key, nested] of Object.entries(value))
        visit(nested, `${field}.${key}`);
      return;
    }
    if (typeof value !== "string") return;
    for (const character of value) {
      if (["\r", "\n", "\t"].includes(character)) continue;
      const code = character.codePointAt(0)!;
      // Formatting controls have no visible representation; do not silently lose them.
      if (!supported.has(code) || new RegExp("\\p{Cf}", "u").test(character)) {
        failure(
          `Unsupported glyph U+${code.toString(16).toUpperCase().padStart(4, "0")} in signing metadata ${field}; the value cannot be rendered without alteration.`
        );
      }
    }
  };
  for (const [field, value] of Object.entries(metadata)) visit(value, field);
}

function linesFor(font: PDFFont, text: string, size = 10): string[] {
  const lines: string[] = [];
  const widths = new Map<string, number>();
  const widthOf = (character: string): number => {
    let width = widths.get(character);
    if (width === undefined) {
      width = font.widthOfTextAtSize(character, size);
      widths.set(character, width);
    }
    return width;
  };
  for (const paragraph of text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .split("\n")) {
    let line = "";
    let width = 0;
    for (const token of paragraph.match(/ +|[^ ]+/g) ?? []) {
      const tokenWidth = Array.from(token).reduce(
        (sum, character) => sum + widthOf(character),
        0
      );
      if (
        line &&
        !/^ +$/.test(token) &&
        tokenWidth <= TEXT_WIDTH &&
        width + tokenWidth > TEXT_WIDTH
      ) {
        lines.push(line);
        line = "";
        width = 0;
      }
      for (const character of token) {
        const characterWidth = widthOf(character);
        if (
          line &&
          width + characterWidth > TEXT_WIDTH &&
          !new RegExp("\\p{M}", "u").test(character)
        ) {
          lines.push(line);
          line = "";
          width = 0;
        }
        line += character;
        width += characterWidth;
      }
    }
    lines.push(line);
  }
  return lines;
}

function setFactualPdfMetadata(
  document: PDFDocument,
  title: string,
  date: Date,
  testOnly = false
): void {
  document.setTitle(title);
  document.setAuthor("JLT Booking Portal");
  document.setSubject(
    testOnly
      ? "TEST ONLY / NOT A SIGNED AGREEMENT - No terms acceptance was recorded"
      : "Recorded agreement acceptance evidence"
  );
  document.setProducer("JLT Booking Portal / pdf-lib");
  document.setCreator("JLT Booking Portal");
  document.setCreationDate(date);
  document.setModificationDate(date);
}

const DISCLAIMER =
  "This document records the supplied signing details and file hashes. It is not a qualified electronic signature, third-party certification, or a determination of legal validity.";
const TEST_HEADING = "TEST SIGNING / NOT A SIGNED AGREEMENT";
const TEST_NOTICE =
  "TEST ONLY: No terms acceptance was recorded. This preview does not create a signing record or certify a signed agreement. The supplied details and drawn signature are for testing only.";

function businessIdentityFields(
  identity: AgreementBusinessIdentity,
  testOnly: boolean
): [string, string][] {
  const types = {
    sole_trader: "Sole trader",
    company: "Company",
    other: "Other",
  };
  return [
    ["Business type", types[identity.businessType]],
    ["Legal contracting name", identity.legalName],
    ["Trading name", identity.tradingName ?? "Not supplied"],
    ["Business address", identity.businessAddress],
    ["Company registration number", identity.companyNumber ?? "Not applicable"],
    ["Signer role", identity.signerRole],
    [
      testOnly
        ? "Authority confirmation (supplied for test)"
        : "Explicit authority confirmed",
      "Yes - I am authorised to sign this agreement on behalf of the business.",
    ],
  ];
}

function feeScheduleAdditionalFees(schedule: AgreementFeeSchedule): string[] {
  const [solo, duo, trio] = schedule.prices;
  return [duo, trio].map(row => {
    const name = row.membershipType === "duo" ? "Duo" : "Trio";
    return `${name} compared with Solo: additional joining fee ${formatAgreementFee(row.joiningFeePence - solo.joiningFeePence)}; additional monthly fee ${formatAgreementFee(row.businessClassMonthlyPence - solo.businessClassMonthlyPence)} Business Class / ${formatAgreementFee(row.firstClassMonthlyPence - solo.firstClassMonthlyPence)} First Class.`;
  });
}

const FEE_SCHEDULE_TOTALS_NOTICE =
  "The additional amounts compared with Solo are already included in the totals above. They are not added again or charged twice.";

function drawFeeSchedulePage(
  document: PDFDocument,
  font: PDFFont,
  schedule: AgreementFeeSchedule,
  originalPages: number,
  testOnly: boolean
): void {
  const page = document.addPage([WIDTH, HEIGHT]);
  page.drawText(
    testOnly ? "TEST Fee Schedule appendix" : "Fee Schedule appendix",
    {
      x: MARGIN,
      y: HEIGHT - 62,
      size: 19,
      font,
      color: rgb(0.1, 0.2, 0.3),
    }
  );
  let y = HEIGHT - 94;
  const text = (value: string, size = 10): void => {
    for (const line of linesFor(font, value, size)) {
      if (y < 65) failure("Fee Schedule cannot fit on a single appendix page.");
      page.drawText(line, { x: MARGIN, y, size, font });
      y -= 15;
    }
    y -= 8;
  };
  if (testOnly) {
    text("TEST ONLY / NOT A SIGNED AGREEMENT", 12);
    text(TEST_NOTICE, 9);
  }
  text(`Schedule version: ${schedule.version}`);
  text(
    `Currency: ${schedule.currency} (pounds sterling). ${AGREEMENT_FEE_SCHEDULE_VAT_NOTICE}`
  );
  text(
    `Separate appendix; original agreement pages 1-${originalPages} are unchanged.`
  );
  const columns = [MARGIN, MARGIN + 100, MARGIN + 226, MARGIN + 366];
  const widths = [100, 126, 140, TEXT_WIDTH - 366];
  const row = (values: string[], size: number): void => {
    values.forEach((value, index) => {
      if (font.widthOfTextAtSize(value, size) > widths[index] - 8)
        failure("Fee Schedule table text exceeds its column width.");
      page.drawText(value, { x: columns[index], y, size, font });
    });
    y -= 26;
  };
  row(["Membership", "Joining fee", "Business Class", "First Class"], 10);
  row(["", "Total / one-off", "Total / monthly", "Total / monthly"], 9);
  for (const price of schedule.prices) {
    row(
      [
        price.membershipType === "solo"
          ? "Solo"
          : price.membershipType === "duo"
            ? "Duo"
            : "Trio",
        formatAgreementFee(price.joiningFeePence),
        formatAgreementFee(price.businessClassMonthlyPence),
        formatAgreementFee(price.firstClassMonthlyPence),
      ],
      11
    );
  }
  y -= 10;
  for (const value of feeScheduleAdditionalFees(schedule)) text(value);
  text(FEE_SCHEDULE_TOTALS_NOTICE);
  text(AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE);
  text(
    testOnly
      ? "The separate TEST signing page follows this TEST appendix."
      : "The separate agreement signature page follows this included appendix."
  );
}

function drawSignaturePage(
  document: PDFDocument,
  font: PDFFont,
  image: Awaited<ReturnType<PDFDocument["embedPng"]>>,
  metadata: SigningMetadata,
  originalPages: number,
  testOnly = false
): void {
  const page = document.addPage([WIDTH, HEIGHT]);
  page.drawText(testOnly ? TEST_HEADING : "Agreement signature page", {
    x: MARGIN,
    y: HEIGHT - 62,
    size: testOnly ? 16 : 19,
    font,
    color: rgb(0.1, 0.2, 0.3),
  });
  page.drawText(
    `Separate signing page; original agreement pages 1-${originalPages} are unchanged.`,
    { x: MARGIN, y: HEIGHT - 87, size: 10, font }
  );
  const values = [
    `${testOnly ? "Test reference" : "Evidence reference"}: ${metadata.reference}`,
    `Version: ${metadata.versionLabel}`,
    `Signer name: ${metadata.signerName}`,
    `Signer email: ${metadata.signerEmail}`,
    ...(metadata.businessIdentity
      ? businessIdentityFields(metadata.businessIdentity, testOnly).map(
          ([label, value]) => `${label}: ${value}`
        )
      : []),
    `${testOnly ? "Test timestamp (supplied)" : "Signed at (recorded)"}: ${metadata.signedAt}`,
    testOnly
      ? "Consent: Test only; no terms acceptance was recorded"
      : "Explicit consent confirmed: Yes",
    `Original PDF SHA-256: ${metadata.originalSha256}`,
    `Signature PNG SHA-256: ${metadata.signatureSha256}`,
    metadata.feeSchedule
      ? testOnly
        ? `TEST Fee Schedule appendix: page ${originalPages + 1}; full metadata in TEST certificate.`
        : `Included Fee Schedule appendix: page ${originalPages + 1}; full metadata in audit certificate.`
      : testOnly
        ? "Additional supplied test metadata is provided in the separate TEST certificate."
        : "Additional recorded metadata is provided in the separate audit certificate.",
  ];
  let size = 10;
  let leading = 15;
  let lines = values.flatMap(value => linesFor(font, value, size));
  if (metadata.businessIdentity) {
    // Keep the same 450pt metadata area as the historical 30-line layout.
    // At 8pt/10pt leading this permits at most 45 complete lines, with no clipping.
    for (const candidateSize of [10, 9.5, 9, 8.5, 8]) {
      size = candidateSize;
      leading = size + 2;
      lines = values.flatMap(value => linesFor(font, value, size));
      if (lines.length * leading <= 450) break;
    }
    if (lines.length * leading > 450)
      failure(
        "The business details cannot fit on a single separate signature page at a readable size. Use a shorter business address with fewer line breaks and shorter signing details; no agreement has been saved."
      );
  } else if (lines.length > 30)
    failure(
      "Signing metadata cannot fit on a single separate signature page; reduce multiline summary fields."
    );
  let y = HEIGHT - 115;
  for (const line of lines) {
    page.drawText(line, { x: MARGIN, y, size, font });
    y -= leading;
  }
  y -= 20;
  page.drawText("Drawn signature", { x: MARGIN, y, size: 11, font });
  const boxHeight = 96;
  const boxWidth = 300;
  y -= boxHeight + 12;
  page.drawRectangle({
    x: MARGIN,
    y,
    width: boxWidth,
    height: boxHeight,
    borderWidth: 0.7,
    borderColor: rgb(0.65, 0.65, 0.65),
    color: rgb(1, 1, 1),
  });
  const scale = Math.min(
    (boxWidth - 16) / image.width,
    (boxHeight - 16) / image.height
  );
  page.drawImage(image, {
    x: MARGIN + 8,
    y: y + (boxHeight - image.height * scale) / 2,
    width: image.width * scale,
    height: image.height * scale,
  });
  let footerY = 78;
  for (const line of linesFor(font, testOnly ? TEST_NOTICE : DISCLAIMER, 8)) {
    page.drawText(line, { x: MARGIN, y: footerY, size: 8, font });
    footerY -= 12;
  }
}

class CertificateWriter {
  private pages: PDFPage[] = [];
  private page!: PDFPage;
  private y = 0;
  constructor(
    private document: PDFDocument,
    private font: PDFFont,
    private testOnly = false
  ) {
    this.nextPage();
  }
  private nextPage(): void {
    if (this.pages.length >= MAX_CERTIFICATE_PAGES)
      failure("Signing metadata exceeds the 16-page audit certificate limit.");
    this.page = this.document.addPage([WIDTH, HEIGHT]);
    this.pages.push(this.page);
    this.page.drawText(
      this.testOnly
        ? TEST_HEADING
        : this.pages.length === 1
          ? "Agreement audit certificate"
          : "Agreement audit certificate (continued)",
      {
        x: MARGIN,
        y: HEIGHT - 62,
        size: this.testOnly ? 16 : 17,
        font: this.font,
        color: rgb(0.1, 0.2, 0.3),
      }
    );
    this.y = HEIGHT - 94;
    if (this.testOnly) {
      this.text(
        this.pages.length === 1
          ? "TEST audit certificate"
          : "TEST audit certificate (continued)",
        11
      );
      this.text(TEST_NOTICE, 9);
    }
  }
  text(value: string, size = 10): void {
    for (const line of linesFor(this.font, value, size)) {
      if (this.y < 65) this.nextPage();
      this.page.drawText(line, { x: MARGIN, y: this.y, size, font: this.font });
      this.y -= 15;
    }
    this.y -= 5;
  }
  field(label: string, value: string | null | undefined): void {
    this.text(`${label}:`);
    this.text(value == null ? "Not recorded" : value);
  }
  finish(): void {
    this.pages.forEach((page, index) =>
      page.drawText(
        `${this.testOnly ? "TEST audit" : "Audit"} certificate page ${index + 1} of ${this.pages.length}`,
        { x: MARGIN, y: 35, size: 8, font: this.font }
      )
    );
  }
}

/** Preserve originals, optionally append a fee appendix, then exactly one last signing page. */
export async function buildSignedAgreementPdfs(
  original: Buffer,
  signature: Buffer,
  metadata: SigningMetadata,
  options?: { testOnly?: boolean }
): Promise<{
  signedPdf: Buffer;
  certificatePdf: Buffer;
  signedSha256: string;
  certificateSha256: string;
  evidenceSha256: string;
}> {
  const testOnly = options?.testOnly === true;
  // Capture/validate the nested snapshot synchronously, before any async PDF work.
  if (metadata) metadata = { ...metadata };
  if (metadata?.businessIdentity !== undefined) {
    const checked = businessIdentitySchema.safeParse(metadata.businessIdentity);
    if (!checked.success)
      failure(
        `Invalid signing metadata: businessIdentity - ${checked.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`
      );
    metadata = { ...metadata, businessIdentity: Object.freeze(checked.data) };
  }
  if (metadata?.feeSchedule !== undefined) {
    try {
      metadata = {
        ...metadata,
        feeSchedule: snapshotAgreementFeeSchedule(metadata.feeSchedule),
      };
    } catch (error) {
      failure(
        `Invalid signing metadata: feeSchedule - ${error instanceof Error ? error.message : "invalid fee schedule"}`
      );
    }
  }
  const originalDocument = await loadAgreementPdf(original);
  await validateSignatureBytes(signature);
  const date = validateMetadata(metadata, original, signature, testOnly);
  const fontData = await readBundledFont();
  const signedDocument = await PDFDocument.create();
  signedDocument.registerFontkit(fontkit);
  const signedFont = await signedDocument.embedFont(fontData, {
    subset: true,
    features: { liga: false },
  });
  assertGlyphs(signedFont, metadata);
  const originalPages = await signedDocument.copyPages(
    originalDocument,
    originalDocument.getPageIndices()
  );
  originalPages.forEach(page => signedDocument.addPage(page));
  const image = await signedDocument.embedPng(signature);
  if (metadata.feeSchedule)
    drawFeeSchedulePage(
      signedDocument,
      signedFont,
      metadata.feeSchedule,
      originalPages.length,
      testOnly
    );
  drawSignaturePage(
    signedDocument,
    signedFont,
    image,
    metadata,
    originalPages.length,
    testOnly
  );
  setFactualPdfMetadata(
    signedDocument,
    testOnly
      ? "TEST SIGNING / NOT A SIGNED AGREEMENT - Test copy"
      : "Signed agreement",
    date,
    testOnly
  );
  const signedPdf = Buffer.from(
    await signedDocument.save({
      addDefaultPage: false,
      updateFieldAppearances: false,
    })
  );
  if (signedPdf.length > MAX_OUTPUT_BYTES)
    failure("Generated signed agreement PDF exceeds 20 MiB.");
  const signedSha256 = hash(signedPdf);

  const certificateDocument = await PDFDocument.create();
  certificateDocument.registerFontkit(fontkit);
  const certificateFont = await certificateDocument.embedFont(fontData, {
    subset: true,
    features: { liga: false },
  });
  const writer = new CertificateWriter(
    certificateDocument,
    certificateFont,
    testOnly
  );
  writer.text(
    testOnly
      ? "Preview of supplied test details and generated TEST files; not a record of agreement acceptance."
      : "Factual record of the signing submission and generated files."
  );
  writer.field(
    testOnly ? "Test reference" : "Evidence reference",
    metadata.reference
  );
  writer.field("Agreement version", metadata.versionLabel);
  writer.field("Signer name", metadata.signerName);
  writer.field("Signer email", metadata.signerEmail);
  writer.field("Signer address", metadata.signerAddress);
  if (metadata.businessIdentity)
    for (const [label, value] of businessIdentityFields(
      metadata.businessIdentity,
      testOnly
    ))
      writer.field(label, value);
  if (metadata.feeSchedule) {
    const schedule = metadata.feeSchedule;
    writer.field(
      testOnly
        ? "Included TEST Fee Schedule appendix page"
        : "Included Fee Schedule appendix page",
      String(originalPages.length + 1)
    );
    writer.field("Fee Schedule version", schedule.version);
    writer.field("Fee Schedule currency", schedule.currency);
    writer.field("Fee Schedule VAT included", "Yes");
    writer.text(AGREEMENT_FEE_SCHEDULE_VAT_NOTICE);
    for (const row of schedule.prices)
      writer.field(
        `Fee Schedule ${row.membershipType === "solo" ? "Solo" : row.membershipType === "duo" ? "Duo" : "Trio"} totals`,
        `Joining fee (one-off): ${formatAgreementFee(row.joiningFeePence)}; Business Class monthly: ${formatAgreementFee(row.businessClassMonthlyPence)}; First Class monthly: ${formatAgreementFee(row.firstClassMonthlyPence)}.`
      );
    for (const value of feeScheduleAdditionalFees(schedule)) writer.text(value);
    writer.text(FEE_SCHEDULE_TOTALS_NOTICE);
    writer.text(AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE);
  }
  writer.field(
    testOnly
      ? "Test timestamp (supplied ISO timestamp)"
      : "Signed at (recorded ISO timestamp)",
    metadata.signedAt
  );
  writer.field(
    testOnly ? "IP address (supplied for test)" : "IP address (recorded)",
    metadata.ipAddress
  );
  writer.field(
    testOnly ? "User agent (supplied for test)" : "User agent (recorded)",
    metadata.userAgent
  );
  writer.field(
    testOnly ? "Consent" : "Explicit consent confirmed",
    testOnly ? "Test only; no terms acceptance was recorded" : "Yes"
  );
  writer.field("Original agreement page count", String(originalPages.length));
  writer.field("Original PDF SHA-256", metadata.originalSha256);
  writer.field("Signature PNG SHA-256", metadata.signatureSha256);
  writer.field(
    testOnly ? "TEST copy PDF SHA-256" : "Signed PDF SHA-256",
    signedSha256
  );
  writer.text(
    testOnly
      ? "The original PDF and signature hashes identify the exact supplied bytes. The TEST copy PDF hash identifies the complete generated TEST PDF, including its separate TEST signature page. The TEST certificate's own SHA-256 is returned separately; it is not embedded in this certificate. No evidence record was saved."
      : "The original PDF and signature hashes identify the exact supplied bytes. The signed PDF hash identifies the complete generated PDF, including its separate signature page. The certificate's own SHA-256 is retained separately in the evidence record; it is not embedded in this certificate."
  );
  writer.text(testOnly ? TEST_NOTICE : DISCLAIMER);
  writer.finish();
  setFactualPdfMetadata(
    certificateDocument,
    testOnly
      ? "TEST SIGNING / NOT A SIGNED AGREEMENT - Test audit certificate"
      : "Agreement audit certificate",
    date,
    testOnly
  );
  const certificatePdf = Buffer.from(
    await certificateDocument.save({
      addDefaultPage: false,
      updateFieldAppearances: false,
    })
  );
  if (certificatePdf.length > MAX_OUTPUT_BYTES)
    failure("Generated audit certificate PDF exceeds 20 MiB.");
  const certificateSha256 = hash(certificatePdf);
  // Fixed-key canonical manifest. No self-referential certificate/evidence hashes.
  const evidenceSha256 = hash(
    JSON.stringify({
      schema: "agreement-evidence-v1",
      ...(testOnly ? { mode: "test-only" } : {}),
      reference: metadata.reference,
      versionLabel: metadata.versionLabel,
      signerName: metadata.signerName,
      signerEmail: metadata.signerEmail,
      signerAddress: metadata.signerAddress ?? null,
      ...(metadata.businessIdentity
        ? { businessIdentity: metadata.businessIdentity }
        : {}),
      ...(metadata.feeSchedule ? { feeSchedule: metadata.feeSchedule } : {}),
      signedAt: metadata.signedAt,
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
      consentConfirmed: metadata.consentConfirmed,
      originalSha256: metadata.originalSha256,
      signatureSha256: metadata.signatureSha256,
      signedSha256,
      certificateSha256,
    })
  );
  return {
    signedPdf,
    certificatePdf,
    signedSha256,
    certificateSha256,
    evidenceSha256,
  };
}
