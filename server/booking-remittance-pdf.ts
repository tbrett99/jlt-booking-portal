import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type BookingRemittanceCopy = {
  bookingId: number;
  id: number;
  batchId: number;
  batchName: string;
  weekOf: Date;
  clientName: string;
  ptsRef: string;
  agentName: string | null;
  returnDate: string | null;
  pax: number | null;
  currency: string | null;
  totalIn: string | null;
  totalOut: string | null;
  sfi: string | null;
  safi: string | null;
  ptrc: string | null;
  pts: string | null;
  vatFromPts: string | null;
  remittance: string | null;
  vatFromPortal: string | null;
  remit80: string | null;
  jlt20: string | null;
  pushedToAgent: boolean;
  pushedAt: Date | null;
};

const TITLE = "JLT Group — Remittance copy";
const NOTICE = "Portal-generated copy of saved remittance details for this booking only. Not the original PTS CSV.";
const PAYMENT_NOTICE = "Downloading this copy does not change payment or receipt status. Refer to the saved commission record for payment status.";
const WIDTH = 595.28;
const HEIGHT = 841.89;
const MARGIN = 44;
const TEXT_WIDTH = WIDTH - 2 * MARGIN;
const BOTTOM = 112;
const MAX_PAGES = 32;
const MAX_TEXT = 100_000;
const INK = rgb(0.12, 0.23, 0.27);
const TEAL = rgb(0.12, 0.4, 0.4);
const UNSUPPORTED_CONTROL = new RegExp("[\\p{Cc}\\p{Cf}]", "u");
const COMBINING_MARK = new RegExp("\\p{M}", "u");
let fontBytes: Promise<Buffer> | undefined;

function bundledFont(): Promise<Buffer> {
  return (fontBytes ??= readFile(resolve(process.cwd(), "server/assets/DejaVuSans.ttf"))
    .catch(() => {
      fontBytes = undefined;
      throw new Error("Bundled remittance font is unavailable. Include server/assets/DejaVuSans.ttf and its license in the deployment.");
    }));
}

function recorded(value: string | number | null): string {
  return value === null || value === "" ? "Not recorded" : String(value);
}
function timestamp(value: Date): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    throw new Error("Saved remittance date is invalid; no copy was generated.");
  return value.toISOString();
}

/** Refuse unsupported characters explicitly rather than replacing saved evidence. */
function assertText(font: PDFFont, values: string[]) {
  if (values.reduce((sum, value) => sum + value.length, 0) > MAX_TEXT)
    throw new Error("Saved remittance text exceeds the copy safety limit; no copy was generated.");
  const supported = new Set(font.getCharacterSet());
  for (const value of values) for (const character of value) {
    if (["\n", "\r", "\t"].includes(character)) continue;
    const code = character.codePointAt(0)!;
    if (!supported.has(code) || UNSUPPORTED_CONTROL.test(character))
      throw new Error(`Saved remittance contains unsupported glyph U+${code.toString(16).toUpperCase().padStart(4, "0")}; it cannot be rendered without alteration.`);
  }
}

/** Wrap words where possible, and split long references without dropping characters. */
function wrap(font: PDFFont, value: string, size: number): string[] {
  const lines: string[] = [];
  const widths = new Map<string, number>();
  const widthOf = (character: string) => {
    let width = widths.get(character);
    if (width === undefined) {
      width = font.widthOfTextAtSize(character, size);
      widths.set(character, width);
    }
    return width;
  };
  for (const paragraph of value.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n")) {
    let line = "";
    let width = 0;
    for (const token of paragraph.match(/ +|[^ ]+/g) ?? []) {
      const tokenWidth = Array.from(token).reduce((sum, character) => sum + widthOf(character), 0);
      if (line && !/^ +$/.test(token) && tokenWidth <= TEXT_WIDTH && width + tokenWidth > TEXT_WIDTH) {
        lines.push(line);
        line = "";
        width = 0;
      }
      for (const character of token) {
        const characterWidth = widthOf(character);
        if (line && width + characterWidth > TEXT_WIDTH && !COMBINING_MARK.test(character)) {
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
  // Check the actual shaped width, not only the per-character estimate.
  if (lines.some(line => font.widthOfTextAtSize(line, size) > TEXT_WIDTH + 0.01))
    throw new Error("Saved remittance text cannot fit at a readable width without alteration.");
  return lines;
}

/** No database, network, storage, signatures, rates or payout helpers. */
export async function buildBookingRemittancePdf(copy: BookingRemittanceCopy): Promise<Buffer> {
  if (![copy.bookingId, copy.id].every(id => Number.isSafeInteger(id) && id > 0))
    throw new Error("A saved booking and remittance line ID are required.");
  const sections: { title: string; fields: [string, string][] }[] = [
    { title: "Saved booking remittance entry", fields: [
      ["Portal booking ID", String(copy.bookingId)],
      ["Remittance line ID", String(copy.id)],
      ["Saved batch ID", String(copy.batchId)],
      ["Saved batch name", recorded(copy.batchName)],
      ["Saved batch week (UTC date)", timestamp(copy.weekOf).slice(0, 10)],
      ["Client", recorded(copy.clientName)],
      ["Saved PTS reference", recorded(copy.ptsRef)],
      ["Recorded agent", recorded(copy.agentName)],
      ["Saved return date", recorded(copy.returnDate)],
      ["PAX", recorded(copy.pax)],
    ] },
    { title: "Source remittance fields — saved currency", fields: [
      ["Source currency", recorded(copy.currency)],
      ["Total IN", recorded(copy.totalIn)],
      ["Total OUT", recorded(copy.totalOut)],
      ["SFI", recorded(copy.sfi)],
      ["SAFI", recorded(copy.safi)],
      ["PTRC", recorded(copy.ptrc)],
      ["PTS", recorded(copy.pts)],
      ["VAT from PTS", recorded(copy.vatFromPts)],
      ["Source remittance", recorded(copy.remittance)],
    ] },
    { title: "Recorded Portal fields — saved values", fields: [
      ["Recorded Portal VAT", recorded(copy.vatFromPortal)],
      ["Recorded agent share", recorded(copy.remit80)],
      ["Recorded JLT share", recorded(copy.jlt20)],
    ] },
    { title: "This line’s publication state", fields: [
      ["Publication", copy.pushedToAgent ? "Published to agents" : "Not yet pushed"],
      ...(copy.pushedToAgent ? [["Published at (UTC)", copy.pushedAt ? timestamp(copy.pushedAt) : "Not recorded"] as [string, string]] : []),
    ] },
  ];
  const document = await PDFDocument.create();
  document.registerFontkit(fontkit);
  const font = await document.embedFont(await bundledFont(), { subset: true });
  assertText(font, [TITLE, NOTICE, PAYMENT_NOTICE, ...sections.flatMap(section => [section.title, ...section.fields.flat()])]);
  document.setTitle(TITLE);
  document.setAuthor("JLT Booking Portal");
  document.setSubject(NOTICE);
  document.setCreator("JLT Booking Portal");
  document.setProducer("JLT Booking Portal / pdf-lib");
  let page: PDFPage;
  let y = 0;
  const pages: PDFPage[] = [];
  const nextPage = () => {
    if (pages.length >= MAX_PAGES)
      throw new Error("Saved remittance exceeds the 32-page copy safety limit; no copy was generated.");
    page = document.addPage([WIDTH, HEIGHT]);
    pages.push(page);
    page.drawText(TITLE, { x: MARGIN, y: HEIGHT - 55, size: 18, font, color: TEAL });
    page.drawText(`Booking ${copy.bookingId} / line ${copy.id}${pages.length > 1 ? " — continued" : ""}`, {
      x: MARGIN, y: HEIGHT - 77, size: 9, font, color: INK,
    });
    page.drawLine({ start: { x: MARGIN, y: HEIGHT - 88 }, end: { x: WIDTH - MARGIN, y: HEIGHT - 88 }, thickness: 1, color: TEAL });
    y = HEIGHT - 108;
  };
  const text = (value: string, size = 10) => {
    for (const line of wrap(font, value, size)) {
      if (y < BOTTOM) nextPage();
      page.drawText(line, { x: MARGIN, y, size, font, color: INK });
      y -= size + 4;
    }
    y -= 4;
  };
  nextPage();
  text(NOTICE, 9);
  text("Amounts below are saved values, not recalculated using current booking ownership or agent rates.", 9);
  for (const section of sections) {
    if (y < BOTTOM + 48) nextPage();
    y -= 4;
    page!.drawText(section.title, { x: MARGIN, y, size: 11, font, color: TEAL });
    y -= 21;
    for (const [label, value] of section.fields) {
      if (y < BOTTOM + 14) nextPage();
      text(`${label}: ${value}`);
    }
  }
  pages.forEach((current, index) => {
    current.drawLine({ start: { x: MARGIN, y: 92 }, end: { x: WIDTH - MARGIN, y: 92 }, thickness: 0.5, color: TEAL });
    wrap(font, NOTICE, 8).forEach((line, lineIndex) => current.drawText(line, { x: MARGIN, y: 78 - lineIndex * 11, size: 8, font, color: INK }));
    wrap(font, PAYMENT_NOTICE, 8).forEach((line, lineIndex) => current.drawText(line, { x: MARGIN, y: 52 - lineIndex * 11, size: 8, font, color: INK }));
    current.drawText(`Page ${index + 1} of ${pages.length}`, { x: MARGIN, y: 25, size: 8, font, color: INK });
  });
  return Buffer.from(await document.save());
}
