import { describe, expect, it } from "vitest";
import {
  OFFER_TYPE_LABELS,
  supplierIncentiveInputSchema,
  supplierIncentiveSchema,
  supplierIncentiveActionSchema,
  supplierIncentiveListInputSchema,
  supplierOfferAttachmentSchema,
} from "../shared/supplier-incentives";
const offer = (changes: Record<string, unknown> = {}) => ({
  supplierId: 7,
  supplierName: "Supplier",
  sourceType: "supplier",
  offerType: "customer_promotion",
  title: "Customer gift card",
  details: "£100 per booking",
  destinations: [],
  bookingFrom: null,
  bookingUntil: null,
  travelFrom: null,
  travelUntil: null,
  eligibility: "Value exceeds £5,000",
  accessInstructions: "Review terms",
  bookingCode: null,
  accessUrl: null,
  contactName: null,
  contactEmail: null,
  sustainabilityRating: null,
  status: "draft",
  ...changes,
});
const at = "2026-12-23T12:00:00.000Z";
const attachment = (changes: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000002",
  fileName: "flyer.png",
  mimeType: "image/png",
  fileSize: 120,
  uploadedAt: at,
  ...changes,
});
const saved = (changes: Record<string, unknown> = {}) => ({
  ...offer(),
  id: "00000000-0000-4000-8000-000000000001",
  createdAt: at,
  updatedAt: at,
  ...changes,
});
describe("actual backward-compatible offer and attachment schemas", () => {
  it("adds customer promotion and filtering without changing the previous labels", () => {
    expect(OFFER_TYPE_LABELS).toEqual({
      incentive: "Incentive",
      agent_rate: "Agent rate",
      customer_promotion: "Customer promotion",
    });
    expect(supplierIncentiveInputSchema.parse(offer()).offerType).toBe(
      "customer_promotion"
    );
    expect(
      supplierIncentiveListInputSchema.parse({
        offerType: "customer_promotion",
      }).offerType
    ).toBe("customer_promotion");
  });
  it("keeps hotel/group restricted to agent rates", () => {
    expect(
      supplierIncentiveInputSchema.safeParse(
        offer({ supplierId: null, sourceType: "hotel_group" })
      ).success
    ).toBe(false);
  });
  it("old records remain valid without backfill and old action kinds remain valid", () => {
    const old = supplierIncentiveSchema.parse(
      saved({ offerType: "incentive" })
    );
    expect(old).not.toHaveProperty("attachments");
    for (const action of [
      "created",
      "updated",
      "archived",
      "attachment_added",
      "attachment_removed",
    ])
      expect(
        supplierIncentiveActionSchema.safeParse({
          id: old.id,
          offerId: old.id,
          actorId: 12,
          action,
          at,
        }).success
      ).toBe(true);
  });
  it("does not let ordinary saves accept attachments, bytes, keys or URLs", () => {
    for (const extra of [
      { attachments: [] },
      { base64: "a" },
      { key: "a" },
      { url: "https://example.test/private" },
    ])
      expect(supplierIncentiveInputSchema.safeParse(offer(extra)).success).toBe(
        false
      );
  });
  it("accepts bounded metadata only on saved records", () => {
    expect(
      supplierIncentiveSchema.parse(saved({ attachments: [attachment()] }))
        .attachments
    ).toEqual([attachment()]);
  });
  it.each([
    { key: "private/key" },
    { url: "https://example.test" },
    { base64: "YWJj" },
    { bytes: [1, 2] },
    { fileSize: 0 },
    { fileSize: 5 * 1024 * 1024 + 1 },
    { fileSize: 1.5 },
    { id: "client-id" },
    { mimeType: "image/svg+xml" },
    { mimeType: "text/html" },
    { fileName: "../path.pdf" },
    { uploadedAt: "not-a-date" },
  ])("rejects unbounded, unsafe or key-bearing metadata %j", changes => {
    expect(
      supplierOfferAttachmentSchema.safeParse(attachment(changes)).success
    ).toBe(false);
  });
  it("rejects duplicate IDs, more than five files and attachment timestamps outside the record lifetime", () => {
    for (const attachments of [
      [attachment(), attachment()],
      Array.from({ length: 6 }, (_, n) =>
        attachment({
          id: `00000000-0000-4000-8000-${String(n + 10).padStart(12, "0")}`,
        })
      ),
      [attachment({ uploadedAt: "2026-12-22T12:00:00.000Z" })],
      [attachment({ uploadedAt: "2026-12-24T12:00:00.000Z" })],
    ])
      expect(
        supplierIncentiveSchema.safeParse(saved({ attachments })).success
      ).toBe(false);
  });
});
