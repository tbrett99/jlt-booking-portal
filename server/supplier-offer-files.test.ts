import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { SUPPLIER_OFFER_MAX_FILE_BYTES } from "../shared/supplier-incentives";
import { validateSupplierOfferFile } from "./supplier-offer-files";

const input = (bytes: Buffer, mimeType = "image/png", fileName = "flyer.png") =>
  ({ fileName, mimeType, base64: bytes.toString("base64") }) as Parameters<
    typeof validateSupplierOfferFile
  >[0];
const image = async (
  format: "png" | "jpeg" | "webp" = "png",
  width = 12,
  height = 12
) =>
  sharp({ create: { width, height, channels: 3, background: "red" } })
    [format]()
    .toBuffer();
const pdf = async (pages = 1, mutate?: (doc: PDFDocument) => void) => {
  const doc = await PDFDocument.create();
  for (let n = 0; n < pages; n++) doc.addPage([200, 200]);
  mutate?.(doc);
  return Buffer.from(await doc.save({ addDefaultPage: false }));
};
describe("actual supplier offer file byte validation", () => {
  it.each(["png", "jpeg", "webp"] as const)(
    "fully decodes a real %s and preserves its original bytes",
    async format => {
      const bytes = await image(format),
        mime = `image/${format}`;
      expect(
        await validateSupplierOfferFile(input(bytes, mime, `flyer.${format}`))
      ).toEqual({ bytes, mimeType: mime, fileName: `flyer.${format}` });
    }
  );
  it.each([1, 8])("accepts a passive %i-page real PDF", async pages => {
    const bytes = await pdf(pages);
    expect(
      (
        await validateSupplierOfferFile(
          input(bytes, "application/pdf", "terms.pdf")
        )
      ).bytes
    ).toEqual(bytes);
  });
  it.each([
    "../flyer.png",
    "folder/flyer.png",
    "folder\\flyer.png",
    "bad\n.png",
    ".hidden.png",
    "flyer..png",
    "x".repeat(121) + ".png",
    "flyer.png ",
    "<flyer>.png",
    "flyer?.png",
  ])("rejects unsafe filename %j", async name => {
    await expect(
      validateSupplierOfferFile(input(await image(), "image/png", name))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it.each([
    "data:image/png;base64,YQ==",
    "YQ",
    "YQ===",
    "YR==",
    "YQ==\n",
    "!!!!",
    "",
    " YQ==",
  ])("rejects noncanonical base64 %j", async base64 => {
    await expect(
      validateSupplierOfferFile({ ...input(Buffer.from("a")), base64 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("rejects zero bytes and oversized decoded or encoded input", async () => {
    for (const bytes of [
      Buffer.alloc(0),
      Buffer.alloc(SUPPLIER_OFFER_MAX_FILE_BYTES + 1),
    ])
      await expect(
        validateSupplierOfferFile(input(bytes))
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("processes large canonical base64 without regex stack exhaustion", async () => {
    const bytes = await sharp({
      create: {
        width: 1000,
        height: 1000,
        channels: 3,
        background: "red",
        noise: { type: "gaussian", mean: 128, sigma: 35 },
      },
    })
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(bytes.length).toBeGreaterThan(2 * 1024 * 1024);
    expect(bytes.length).toBeLessThan(SUPPLIER_OFFER_MAX_FILE_BYTES);
    expect(
      (await validateSupplierOfferFile(input(bytes))).bytes.equals(bytes)
    ).toBe(true);
  });
  it.each([
    ["image/jpeg", "flyer.png"],
    ["image/png", "flyer.jpg"],
    ["image/webp", "flyer.webp"],
    ["application/pdf", "flyer.pdf"],
    ["image/svg+xml", "flyer.svg"],
    ["text/html", "flyer.html"],
  ])(
    "rejects MIME/extension/actual-byte mismatch %s %s",
    async (mime, name) => {
      await expect(
        validateSupplierOfferFile(input(await image(), mime, name))
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  );
  it("rejects fake magic, truncated pixels and trailing payloads", async () => {
    const png = await image(),
      jpeg = await image("jpeg"),
      webp = await image("webp");
    for (const bytes of [
      Buffer.concat([png.subarray(0, 8), Buffer.from("fake")]),
      png.subarray(0, -18),
      Buffer.concat([png, Buffer.from("<html>")]),
    ])
      await expect(
        validateSupplierOfferFile(input(bytes))
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      validateSupplierOfferFile(
        input(jpeg.subarray(0, -20), "image/jpeg", "flyer.jpg")
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      validateSupplierOfferFile(
        input(webp.subarray(0, -5), "image/webp", "flyer.webp")
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("rejects images above the dimension or pixel bounds", async () => {
    for (const [width, height] of [
      [8193, 1],
      [1, 8193],
      [4100, 4100],
    ])
      await expect(
        validateSupplierOfferFile(input(await image("png", width, height)))
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("rejects APNG animation chunks even when the default decoder might read just frame one", async () => {
    const png = await image(),
      animated = Buffer.concat([
        png.subarray(0, 33),
        Buffer.from([0, 0, 0, 8]),
        Buffer.from("acTL"),
        Buffer.alloc(12),
        png.subarray(33),
      ]);
    await expect(
      validateSupplierOfferFile(input(animated))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("rejects animated WebP chunks", async () => {
    const webp = await image("webp"),
      animated = Buffer.concat([webp, Buffer.from("ANIM"), Buffer.alloc(8)]);
    animated.writeUInt32LE(animated.length - 8, 4);
    await expect(
      validateSupplierOfferFile(input(animated, "image/webp", "flyer.webp"))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it.each([0, 9])("rejects a %i-page PDF", async pages => {
    const bytes = pages
      ? await pdf(pages)
      : await pdf(1, doc => {
          doc.removePage(0);
        });
    await expect(
      validateSupplierOfferFile(input(bytes, "application/pdf", "terms.pdf"))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it.each([
    "OpenAction",
    "AA",
    "JS",
    "JavaScript",
    "Launch",
    "EmbeddedFiles",
    "EmbeddedFile",
    "EF",
    "AF",
    "AcroForm",
    "XFA",
    "RichMedia",
    "FileAttachment",
  ])(
    "rejects PDF active or embedded content %s in actual parsed dictionaries",
    async key => {
      const bytes = await pdf(1, doc => {
        doc.context.register(doc.context.obj({ [key]: "forbidden" }));
      });
      await expect(
        validateSupplierOfferFile(input(bytes, "application/pdf", "terms.pdf"))
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  );
  it("rejects encrypted PDFs without ignoring encryption", async () => {
    const bytes = await pdf(1, doc => {
      doc.context.trailerInfo.Encrypt = doc.context.register(
        doc.context.obj({ Filter: "Standard", V: 1, R: 2 })
      );
    });
    await expect(
      validateSupplierOfferFile(input(bytes, "application/pdf", "terms.pdf"))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("rejects invalid page counts, dimensions, cyclic trees and dangling references", async () => {
    const mutations = [
      (doc: PDFDocument) =>
        doc.catalog.Pages().set(PDFName.of("Count"), PDFNumber.of(9)),
      (doc: PDFDocument) =>
        doc
          .getPage(0)
          .node.set(PDFName.of("MediaBox"), doc.context.obj([0, 0, 0, 0])),
      (doc: PDFDocument) =>
        doc.catalog
          .Pages()
          .Kids()
          .push(doc.catalog.get(PDFName.of("Pages"))!),
      (doc: PDFDocument) => {
        doc.context.register(
          doc.context.obj({ Missing: doc.context.nextRef() })
        );
      },
    ];
    for (const mutate of mutations)
      await expect(
        validateSupplierOfferFile(
          input(await pdf(1, mutate), "application/pdf", "terms.pdf")
        )
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("rejects malformed PDFs, missing EOF and PDF polyglot trailing content", async () => {
    const bytes = await pdf();
    for (const bad of [
      Buffer.from("%PDF-1.7\nnot a PDF"),
      bytes.subarray(0, -20),
      Buffer.concat([bytes, Buffer.from("<script>alert(1)</script>")]),
    ])
      await expect(
        validateSupplierOfferFile(input(bad, "application/pdf", "terms.pdf"))
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
