import { describe, expect, it } from "vitest";
import {
  publicProfileContentKey,
  publicProfileInitialForm,
} from "./publicProfileForm";

const form = {
  ...publicProfileInitialForm,
  displayName: "Alex Carter",
  enquiryDeliveryEmail: "alex@example.test",
};
const key = () =>
  publicProfileContentKey(form, [4, 8], true, "https://example.test/photo.png");

describe("public profile content comparison", () => {
  it("detects edits and reversions in every field included in the complete draft", () => {
    for (const field of Object.keys(publicProfileInitialForm)) {
      const changed = {
        ...form,
        [field]: `${form[field as keyof typeof form]} updated`,
      };
      expect(
        publicProfileContentKey(
          changed,
          [4, 8],
          true,
          "https://example.test/photo.png"
        ),
        field
      ).not.toBe(key());
      expect(
        publicProfileContentKey(
          { ...changed, [field]: form[field as keyof typeof form] },
          [4, 8],
          true,
          "https://example.test/photo.png"
        ),
        field
      ).toBe(key());
    }
  });
  it("compares specialities as a set rather than checkbox selection order", () => {
    expect(
      publicProfileContentKey(
        form,
        [8, 4],
        true,
        "https://example.test/photo.png"
      )
    ).toBe(key());
    expect(
      publicProfileContentKey(form, [4], true, "https://example.test/photo.png")
    ).not.toBe(key());
    expect(
      publicProfileContentKey(
        form,
        [4, 8, 9],
        true,
        "https://example.test/photo.png"
      )
    ).not.toBe(key());
  });
  it("detects consent and photo changes independently of text", () => {
    expect(
      publicProfileContentKey(
        form,
        [4, 8],
        false,
        "https://example.test/photo.png"
      )
    ).not.toBe(key());
    expect(publicProfileContentKey(form, [4, 8], true, null)).not.toBe(key());
    expect(
      publicProfileContentKey(
        form,
        [4, 8],
        true,
        "https://example.test/new.png"
      )
    ).not.toBe(key());
  });
  it("ignores surrounding whitespace and enquiry-email case normalized by the existing save route", () => {
    expect(
      publicProfileContentKey(
        {
          ...form,
          displayName: " Alex Carter ",
          enquiryDeliveryEmail: " ALEX@EXAMPLE.TEST ",
        },
        [4, 8],
        true,
        "https://example.test/photo.png"
      )
    ).toBe(key());
  });
  it("compares equivalent secure URL serialization while still detecting a new link", () => {
    const baseline = publicProfileContentKey(
      { ...form, websiteUrl: "https://example.test/" },
      [],
      true,
      null
    );
    expect(
      publicProfileContentKey(
        { ...form, websiteUrl: "https://example.test" },
        [],
        true,
        null
      )
    ).toBe(baseline);
    expect(
      publicProfileContentKey(
        { ...form, websiteUrl: "https://example.test/new" },
        [],
        true,
        null
      )
    ).not.toBe(baseline);
  });
  it("keeps incomplete invalid URLs comparable without accepting them for publication", () => {
    expect(() =>
      publicProfileContentKey(
        { ...form, websiteUrl: "not a URL" },
        [],
        false,
        null
      )
    ).not.toThrow();
    expect(
      publicProfileContentKey(
        { ...form, websiteUrl: "not a URL" },
        [],
        false,
        null
      )
    ).not.toBe(
      publicProfileContentKey(
        { ...form, websiteUrl: "also invalid" },
        [],
        false,
        null
      )
    );
  });
});
