import { PDFDocument } from "pdf-lib";
import { PDFParse } from "pdf-parse";
import { describe, expect, it } from "vitest";
import { buildBookingRemittancePdf, type BookingRemittanceCopy } from "./booking-remittance-pdf";

const fixture = (): BookingRemittanceCopy => ({
  bookingId: 123, id: 456, batchId: 77, batchName: "Décembre — saved batch", weekOf: new Date("2026-12-21T00:00:00Z"),
  clientName: "Zoë Łukasz Иванова", ptsRef: "000123/é-Ω–ref", agentName: "François O’Connell",
  returnDate: "31/12/2026", pax: 0, currency: "EUR",
  totalIn: "1000.13", totalOut: "600.27", sfi: "1.11", safi: "2.22", ptrc: "3.33", pts: "4.44",
  vatFromPts: "5.55", remittance: "94.87", vatFromPortal: "0.00", remit80: "71.00", jlt20: "23.87",
  pushedToAgent: false, pushedAt: null,
});
async function rendered(copy = fixture()) {
  const bytes = await buildBookingRemittancePdf(copy);
  const document = await PDFDocument.load(bytes);
  const parser = new PDFParse({ data: bytes });
  try {
    const parsed = await parser.getText();
    return { bytes, document, ...parsed };
  } finally { await parser.destroy(); }
}
const normalized = (value: string) => value.replace(/\s+/g, " ");

describe("actual booking remittance PDF renderer", () => {
  it("loads as a real PDF, embeds the bundled Unicode font and preserves saved values separately", async () => {
    const output = await rendered();
    const text = normalized(output.text);
    expect(output.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(output.document.getTitle()).toBe("JLT Group — Remittance copy");
    expect(output.document.getSubject()).toContain("Not the original PTS CSV");
    expect(text).toContain("Portal-generated copy of saved remittance details for this booking only.");
    for (const value of ["Décembre — saved batch", "2026-12-21", "Zoë Łukasz Иванова", "000123/é-Ω–ref", "François O’Connell", "31/12/2026"])
      expect(text).toContain(value);
    for (const [label, amount] of [["Total IN", "1000.13"], ["Total OUT", "600.27"], ["SFI", "1.11"], ["SAFI", "2.22"], ["PTRC", "3.33"], ["PTS", "4.44"], ["VAT from PTS", "5.55"], ["Source remittance", "94.87"]])
      expect(text).toContain(`${label}: ${amount}`);
    expect(text).toContain("Source currency: EUR");
    expect(text).toContain("Recorded Portal fields — saved values");
    expect(text).toContain("Recorded Portal VAT: 0.00");
    expect(text).toContain("Recorded agent share: 71.00");
    expect(text).toContain("Recorded JLT share: 23.87");
    expect(text).not.toMatch(/GBP|£/);
    expect(text).not.toContain("Publication does not confirm payment or receipt. This copy is not proof of payment.");
    expect(text).toContain("Remittance line ID: 456");
    expect(text).toContain("Saved batch ID: 77");
    expect(text).not.toMatch(/80%|20%|signature|certif|bank|sort code/i);
  });
  it("shows missing fields as not recorded, without treating explicit zero as missing", async () => {
    const copy = { ...fixture(), totalIn: null, totalOut: "0.00", vatFromPts: null, vatFromPortal: null, remit80: "0", jlt20: null, currency: null, agentName: null, returnDate: null, pax: 0 };
    const text = normalized((await rendered(copy)).text);
    for (const label of ["Source currency", "Total IN", "VAT from PTS", "Recorded Portal VAT", "Recorded JLT share", "Recorded agent", "Saved return date"])
      expect(text).toContain(`${label}: Not recorded`);
    expect(text).toContain("PAX: 0");
    expect(text).toContain("Total OUT: 0.00");
    expect(text).toContain("Recorded agent share: 0");
    expect(text).not.toMatch(/GBP|£/);
  });
  it("does not use a batch state or an orphan pushed date to imply publication, payment or receipt", async () => {
    const text = normalized((await rendered({ ...fixture(), pushedAt: new Date("2026-12-25T12:01:02Z") })).text);
    expect(text).toContain("Publication: Not yet pushed");
    expect(text).not.toContain("Published at");
    expect(text).not.toContain("2026-12-25");
    expect(text).toContain("Downloading this copy does not change payment or receipt status. Refer to the saved commission record for payment status.");
    expect(text).not.toContain("Publication does not confirm payment or receipt.");
    expect(text).not.toContain("This copy is not proof of payment.");
    expect(text).not.toMatch(/commission paid|payment received|payment confirmed/i);
  });
  it("uses the selected line’s genuine pushed state and only its actual publication date", async () => {
    const copy = { ...fixture(), currency: "GBP", pushedToAgent: true, pushedAt: new Date("2026-12-25T12:01:02Z") };
    const text = normalized((await rendered(copy)).text);
    expect(text).toContain("Published at (UTC): 2026-12-25T12:01:02.000Z");
    expect(text).toContain("Source currency: GBP");
    expect(text).toContain("Recorded agent share: 71.00");
    expect(text).not.toContain("Recorded agent share (GBP)");
    expect(text).not.toContain("£");
    expect(normalized((await rendered({ ...copy, pushedAt: null })).text)).toContain("Published at (UTC): Not recorded");
  });
  it("preserves long Unicode names and unbroken references through multiple readable pages", async () => {
    const clientName = `STARTCLIENT-${"ZoëŁukaszИвановаéΩ".repeat(330)}-ENDCLIENT`;
    const ptsRef = `STARTREF-${"000987/éΩ".repeat(150)}-ENDREF`;
    const output = await rendered({ ...fixture(), clientName, ptsRef });
    expect(output.document.getPageCount()).toBeGreaterThan(2);
    const compact = output.text.replace(/\s+/g, "").replace(/JLTGroup—Remittancecopy|Booking123\/line456—continued|Portal-generatedcopyofsavedremittancedetailsforthisbookingonly\.NottheoriginalPTSCSV\.|Downloadingthiscopydoesnotchangepaymentorreceiptstatus\.Refertothesavedcommissionrecordforpaymentstatus\.|Page\d+of\d+|--\d+of\d+--/g, "");
    expect(compact).toContain(clientName);
    expect(compact).toContain(ptsRef);
    expect(output.text).toContain("Recorded JLT share: 23.87");
    for (const page of output.pages) {
      expect(page.text).toContain("JLT Group — Remittance copy");
      expect(normalized(page.text)).toContain("Not the original PTS CSV");
      expect(normalized(page.text)).toContain("Downloading this copy does not change payment or receipt status. Refer to the saved commission record for payment status.");
      expect(normalized(page.text)).not.toContain("Publication does not confirm payment or receipt. This copy is not proof of payment.");
    }
  });
  it("rejects unsupported Unicode instead of silently substituting ASCII or missing glyphs", async () => {
    await expect(buildBookingRemittancePdf({ ...fixture(), clientName: "Cannot render \u{1F9D1}" })).rejects.toThrow(/unsupported glyph U\+1F9D1/);
    await expect(buildBookingRemittancePdf({ ...fixture(), ptsRef: "ref\u0000hidden" })).rejects.toThrow(/unsupported glyph U\+0000/);
  });
  it("fails visibly rather than clipping excessive text or invalid dates", async () => {
    await expect(buildBookingRemittancePdf({ ...fixture(), clientName: "A".repeat(100_001) })).rejects.toThrow(/safety limit/);
    await expect(buildBookingRemittancePdf({ ...fixture(), weekOf: new Date("invalid") })).rejects.toThrow(/date is invalid/);
  });
});
