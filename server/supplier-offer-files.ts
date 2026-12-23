import { z } from "zod";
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
  type PDFObject,
} from "pdf-lib";
import {
  SUPPLIER_OFFER_MAX_FILE_BYTES,
  supplierOfferFileNameSchema,
  supplierOfferMimeTypeSchema,
} from "../shared/supplier-incentives";
import { TRPCError } from "@trpc/server";

export const supplierOfferFileInputSchema = z
  .object({
    fileName: supplierOfferFileNameSchema,
    mimeType: supplierOfferMimeTypeSchema,
    base64: z
      .string()
      .min(4)
      .max(4 * Math.ceil(SUPPLIER_OFFER_MAX_FILE_BYTES / 3)),
  })
  .strict();
export type SupplierOfferFileInput = z.infer<
  typeof supplierOfferFileInputSchema
>;
export type ValidatedSupplierOfferFile = {
  bytes: Buffer;
  fileName: string;
  mimeType: SupplierOfferFileInput["mimeType"];
};
const MAX_PIXELS = 16_000_000;
const MAX_DIMENSION = 8192;
const reject = (): never => {
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      "Use a valid, non-animated JPEG, PNG, WebP or passive PDF (1–8 pages), no larger than 5 MiB.",
  });
};
const extensions = {
  "image/jpeg": /\.jpe?g$/i,
  "image/png": /\.png$/i,
  "image/webp": /\.webp$/i,
  "application/pdf": /\.pdf$/i,
};
const forbiddenNames = new Set([
  "A",
  "AA",
  "OpenAction",
  "JS",
  "JavaScript",
  "Launch",
  "GoToR",
  "GoToE",
  "SubmitForm",
  "ImportData",
  "Rendition",
  "Movie",
  "Sound",
  "RichMedia",
  "RichMediaContent",
  "EmbeddedFiles",
  "EmbeddedFile",
  "EF",
  "AF",
  "Collection",
  "XFA",
  "AcroForm",
  "FileAttachment",
  "URI",
  "F",
  "FFilter",
  "FDecodeParms",
]);

async function validatePdf(bytes: Buffer): Promise<void> {
  if (
    !/^%PDF-(?:1\.[0-7]|2\.0)[\r\n\t ]/.test(
      bytes.subarray(0, 20).toString("latin1")
    )
  )
    reject();
  const tail = bytes
    .subarray(Math.max(0, bytes.length - 1024))
    .toString("latin1");
  const end = /startxref\s+(\d+)\s+%%EOF[\x00\t\n\f\r ]*$/.exec(tail);
  const offset = end ? Number(end[1]) : -1;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= bytes.length ||
    !/^(?:xref\s|\d+\s+\d+\s+obj\b)/.test(
      bytes.subarray(offset, offset + 80).toString("latin1")
    )
  )
    reject();
  const document = await PDFDocument.load(bytes, {
    ignoreEncryption: false,
    throwOnInvalidObject: true,
    updateMetadata: false,
  });
  if (document.isEncrypted || document.context.trailerInfo.Encrypt) reject();
  const indirect = document.context.enumerateIndirectObjects();
  if (indirect.length > 20_000) reject();
  const visited = new Set<PDFObject>();
  const walk = (object: PDFObject | undefined, depth: number): void => {
    if (!object || object instanceof PDFInvalidObject) return reject();
    if (visited.has(object)) return;
    if (depth > 64 || visited.size >= 40_000) reject();
    visited.add(object);
    if (object instanceof PDFRef)
      walk(document.context.lookup(object), depth + 1);
    else if (object instanceof PDFName) {
      if (forbiddenNames.has(object.decodeText())) reject();
    } else if (object instanceof PDFArray)
      object.asArray().forEach(value => walk(value, depth + 1));
    else if (object instanceof PDFStream) {
      if (object instanceof PDFRawStream) {
        const length = object.dict.lookup(PDFName.of("Length"));
        if (
          !(length instanceof PDFNumber) ||
          length.asNumber() !== object.getContentsSize()
        )
          reject();
      }
      walk(object.dict, depth + 1);
    } else if (object instanceof PDFDict) {
      for (const [key, value] of object.entries()) {
        if (forbiddenNames.has(key.decodeText())) reject();
        walk(value, depth + 1);
      }
    }
  };
  walk(document.catalog, 0);
  for (const [, object] of indirect) walk(object, 0);
  // Validate before invoking pdf-lib's recursive page traversal (cycles and forged counts fail closed).
  const pageNodes = new Set<PDFObject>();
  let leaves = 0;
  const tree = (node: PDFObject | undefined, depth: number): number => {
    if (!(node instanceof PDFDict) || pageNodes.has(node) || depth > 16)
      return reject();
    pageNodes.add(node);
    if (node instanceof PDFPageLeaf) {
      if (++leaves > 8) reject();
      const box = node.MediaBox();
      if (
        box.size() !== 4 ||
        !box
          .asArray()
          .every(v => v instanceof PDFNumber && Number.isFinite(v.asNumber()))
      )
        reject();
      const [x1, y1, x2, y2] = box
        .asArray()
        .map(v => (v as PDFNumber).asNumber());
      if (x2 <= x1 || y2 <= y1 || x2 - x1 > 14_400 || y2 - y1 > 14_400)
        reject();
      return 1;
    }
    if (!(node instanceof PDFPageTree) || node.Kids().size() > 16)
      return reject();
    let count = 0;
    for (const child of node.Kids().asArray()) {
      if (!(child instanceof PDFRef)) reject();
      const resolved = document.context.lookup(child);
      if (
        !(resolved instanceof PDFDict) ||
        resolved.get(PDFName.Parent)?.toString() !==
          document.context.getObjectRef(node)?.toString()
      )
        reject();
      count += tree(resolved, depth + 1);
    }
    if (node.Count().asNumber() !== count) reject();
    return count;
  };
  const root = document.catalog.Pages();
  if (root.get(PDFName.Parent) || !tree(root, 0)) reject();
  let total = 0;
  for (const page of document.getPages()) {
    const content = page.node.Contents();
    const streams =
      content instanceof PDFArray
        ? content.asArray().map(value => document.context.lookup(value))
        : content
          ? [content]
          : [];
    for (const stream of streams) {
      if (!(stream instanceof PDFRawStream)) return reject();
      const decoded = decodePDFRawStream(stream);
      for (;;) {
        const chunk = decoded.getBytes(64 * 1024);
        total += chunk.length;
        if (total > 16 * 1024 * 1024) reject();
        if (chunk.length < 64 * 1024) break;
      }
    }
  }
}

async function validateImage(
  bytes: Buffer,
  mimeType: SupplierOfferFileInput["mimeType"]
): Promise<void> {
  if (mimeType === "image/png") {
    if (
      !bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    )
      reject();
    let offset = 8,
      ended = false;
    while (offset + 12 <= bytes.length) {
      const size = bytes.readUInt32BE(offset),
        type = bytes.toString("ascii", offset + 4, offset + 8);
      if (
        offset + 12 + size > bytes.length ||
        type === "acTL" ||
        type === "fcTL" ||
        type === "fdAT"
      )
        reject();
      offset += size + 12;
      if (type === "IEND") {
        ended = size === 0 && offset === bytes.length;
        break;
      }
    }
    if (!ended) reject();
  } else if (mimeType === "image/jpeg") {
    if (
      bytes[0] !== 0xff ||
      bytes[1] !== 0xd8 ||
      bytes[2] !== 0xff ||
      bytes.at(-2) !== 0xff ||
      bytes.at(-1) !== 0xd9
    )
      reject();
  } else {
    if (
      bytes.toString("ascii", 0, 4) !== "RIFF" ||
      bytes.toString("ascii", 8, 12) !== "WEBP" ||
      bytes.readUInt32LE(4) + 8 !== bytes.length
    )
      reject();
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const type = bytes.toString("ascii", offset, offset + 4),
        size = bytes.readUInt32LE(offset + 4);
      if (
        type === "ANIM" ||
        type === "ANMF" ||
        offset + 8 + size > bytes.length
      )
        reject();
      offset += 8 + size + (size % 2);
    }
    if (offset !== bytes.length) reject();
  }
  const image = sharp(bytes, {
    failOn: "warning",
    limitInputPixels: MAX_PIXELS,
    animated: true,
  });
  const metadata = await image.metadata();
  const format =
    mimeType === "image/jpeg"
      ? "jpeg"
      : mimeType === "image/png"
        ? "png"
        : "webp";
  if (
    metadata.format !== format ||
    (metadata.pages ?? 1) !== 1 ||
    !metadata.width ||
    !metadata.height ||
    metadata.width > MAX_DIMENSION ||
    metadata.height > MAX_DIMENSION ||
    metadata.width * metadata.height > MAX_PIXELS
  )
    reject();
  // metadata alone accepts truncated images; force a complete, bounded pixel decode.
  await image.raw().toBuffer();
}

/** Supplier source material is data, never a URL or a storage key. No provider calls here. */
export async function validateSupplierOfferFile(
  raw: SupplierOfferFileInput
): Promise<ValidatedSupplierOfferFile> {
  try {
    const file = supplierOfferFileInputSchema.parse(raw);
    if (
      !extensions[file.mimeType].test(file.fileName) ||
      file.base64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(file.base64)
    )
      reject();
    const bytes = Buffer.from(file.base64, "base64");
    if (
      !bytes.length ||
      bytes.length > SUPPLIER_OFFER_MAX_FILE_BYTES ||
      bytes.toString("base64") !== file.base64
    )
      reject();
    if (file.mimeType === "application/pdf") await validatePdf(bytes);
    else await validateImage(bytes, file.mimeType);
    return { bytes, fileName: file.fileName, mimeType: file.mimeType };
  } catch {
    return reject();
  }
}

export const SUPPLIER_OFFER_PREVIEW_MAX_BYTES = 512 * 1024;
const PREVIEW_MAX_DIMENSION = 1200;
const rejectPreview = (): never => {
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: "This attachment could not be rendered as a safe image preview.",
  });
};

/** In-memory derivative of an already validated original; never saves or exposes storage URLs. */
export async function createSupplierOfferImagePreview(
  file: ValidatedSupplierOfferFile
): Promise<{ bytes: Buffer; fileName: string; mimeType: "image/webp" }> {
  try {
    if (
      !["image/jpeg", "image/png", "image/webp"].includes(file.mimeType) ||
      !Buffer.isBuffer(file.bytes) ||
      !file.bytes.length ||
      file.bytes.length > SUPPLIER_OFFER_MAX_FILE_BYTES
    )
      return rejectPreview();
    const image = sharp(file.bytes, {
      failOn: "warning",
      limitInputPixels: MAX_PIXELS,
      animated: true,
    });
    const metadata = await image.metadata();
    if (
      `image/${metadata.format}` !== file.mimeType ||
      (metadata.pages ?? 1) !== 1 ||
      !metadata.width ||
      !metadata.height ||
      metadata.width > MAX_DIMENSION ||
      metadata.height > MAX_DIMENSION ||
      metadata.width * metadata.height > MAX_PIXELS
    )
      return rejectPreview();
    // Auto-orient before stripping metadata, preserve the whole poster, and never enlarge.
    // Sharp strips EXIF/XMP/IPTC/ICC by default; do not opt in to retaining metadata.
    const { data, info } = await image
      .rotate()
      .resize(PREVIEW_MAX_DIMENSION, PREVIEW_MAX_DIMENSION, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 75 })
      .toBuffer({ resolveWithObject: true });
    if (
      !data.length ||
      data.length > SUPPLIER_OFFER_PREVIEW_MAX_BYTES ||
      info.format !== "webp" ||
      !info.width ||
      !info.height ||
      info.width > PREVIEW_MAX_DIMENSION ||
      info.height > PREVIEW_MAX_DIMENSION
    )
      return rejectPreview();
    return { bytes: data, fileName: "preview.webp", mimeType: "image/webp" };
  } catch {
    return rejectPreview();
  }
}
