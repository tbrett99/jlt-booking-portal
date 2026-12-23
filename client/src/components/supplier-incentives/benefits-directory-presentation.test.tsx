// @vitest-environment happy-dom
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// All presentation, forms, ordinary admin save and shared schema/adapter stay real.
// Only external RPCs are doubled. Source links are rendered, never followed.
const remote = vi.hoisted(() => ({
  user: null as any,
  auth: vi.fn(),
  overview: vi.fn(),
  save: vi.fn(),
  options: {} as Record<string, unknown>,
  forbidden: vi.fn(() => {
    throw new Error("Unexpected external operation");
  }),
}));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const path = parts.join(".");
        if (key === "useUtils")
          return () => ({
            client: {
              auth: { me: { query: remote.auth } },
              supplierIncentives: { adminOverview: { query: remote.overview } },
            },
          });
        if (key === "useQuery")
          return () => {
            if (path !== "auth.me") return remote.forbidden();
            return { data: remote.user, isLoading: false, error: null };
          };
        if (key === "useMutation")
          return (options: unknown) => {
            remote.options[path] = options;
            return {
              mutateAsync:
                path === "supplierIncentives.save"
                  ? remote.save
                  : remote.forbidden,
              isPending: false,
              error: null,
            };
          };
        return proxy([...parts, key]);
      },
    });
  return { trpc: proxy() };
});

import type {
  SupplierIncentive,
  SupplierIncentiveInput,
} from "@shared/supplier-incentives";
import { supplierIncentiveInputSchema } from "@shared/supplier-incentives";
import { benefitDirectoryPresentation } from "@shared/benefits-directory";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import AdminSupplierIncentives from "@/pages/admin/AdminSupplierIncentives";
import { OfferAccess, OfferCard } from "./OfferUi";
import { OfferForm } from "./OfferForm";
import { emptyOffer, inputFrom, normalizeOffer } from "./model";

type Directory = NonNullable<SupplierIncentiveInput["directory"]>;
const directory: Directory = {
  provider: "Original source provider",
  programme: "Synthetic rewards programme",
  category: "Tour operators",
  programmeStatus: "Ongoing, subject to campaign terms",
  benefitType: "Points and FAM opportunities",
  qualification: "Complete three qualifying training modules.",
  ukRelevance:
    "UK host-agency participation is uncertain; confirm individually.",
  reviewPoint:
    "Example campaign ended November 2026. Review before relying on rewards.",
  sourceUrl: "https://evidence.example.test/rewards?ref=source",
  sourceQuality: "Supplied programme page, not independently assessed.",
  notes: "Original evidence notes.\nKeep the final source condition.",
};
function offer(overrides: Partial<SupplierIncentive> = {}): SupplierIncentive {
  return {
    ...emptyOffer(),
    id: "10000000-0000-4000-8000-000000000017",
    sourceType: "external_provider",
    supplierName: "Displayed external provider",
    title: "Synthetic saved rewards",
    details:
      "Earn supplied reward points after qualifying bookings.\nThe full saved benefit remains here.",
    eligibility:
      "Current ABTA accreditation may be required; JLT acceptance is not confirmed.",
    accessInstructions:
      "Register through a confirmed provider contact and check current terms.",
    bookingCode: "PROTECTED-DETAIL-CODE",
    lastChecked: "2026-12-23",
    status: "draft",
    directory: { ...directory },
    createdAt: "2026-12-23T12:00:00Z",
    updatedAt: "2026-12-23T12:00:00Z",
    ...overrides,
  };
}
function legacy(): SupplierIncentive {
  const saved = offer();
  delete saved.directory;
  saved.details = [
    "SUPPLIED directory evidence only — not independently verified. Benefits, campaign examples and quoted values are not guaranteed current offers; confirm current terms before use.",
    `Supplied provider: ${directory.provider}`,
    `Supplied programme: ${directory.programme}`,
    `Supplied category: ${directory.category}`,
    `Supplied programme status: ${directory.programmeStatus}`,
    `Supplied benefit type: ${directory.benefitType}`,
    `Supplied benefits / rates: ${saved.details}`,
    `Supplied expiry / review point (not booking or travel validity): ${directory.reviewPoint}`,
    `Source reference URL (evidence only, not a confirmed booking route): ${directory.sourceUrl}`,
    `Supplied source quality (not independently assessed): ${directory.sourceQuality}`,
    `SUPPLIED checked date (not independently verified): ${saved.lastChecked}`,
    `Supplied notes: ${directory.notes}`,
  ].join("\n\n");
  saved.eligibility = [
    `Supplied qualification requirements: ${directory.qualification}`,
    `Supplied accreditation / eligibility: ${saved.eligibility}`,
    `Supplied UK agency relevance: ${directory.ukRelevance}`,
    "JLT, host-agency and individual eligibility are not verified. Confirm registration, accreditation and current programme conditions before relying on any benefit.",
  ].join("\n\n");
  saved.accessInstructions = [
    `Supplied how to claim / use: ${saved.accessInstructions}`,
    "Confirm the actual booking/access route with the provider before use. Source reference URLs are evidence only, not confirmed booking links; no replacement link has been inferred.",
  ].join("\n\n");
  return saved;
}
let host: HTMLDivElement;
let root: Root;
let edited: SupplierIncentiveInput;
const changed = vi.fn();
function FormHarness({
  initial,
  pending = false,
}: {
  initial: SupplierIncentiveInput;
  pending?: boolean;
}) {
  const [value, setValue] = useState(initial);
  edited = value;
  return (
    <OfferForm
      offer={value}
      actorKey="synthetic-directory-admin"
      pending={pending}
      supplierChoices={[]}
      onSupplierVerified={() => {}}
      onChange={next => {
        changed(next);
        setValue(next);
      }}
    />
  );
}
async function render(child: React.ReactNode) {
  await act(async () =>
    root.render(
      <PortalSessionContext.Provider
        value={{ locked: false, retainedUser: remote.user }}
      >
        {child}
      </PortalSessionContext.Provider>
    )
  );
}
const text = () => host.textContent ?? "";
function node<T extends Element = HTMLInputElement>(selector: string): T {
  const found = host.querySelector<T>(selector);
  expect(found, selector).toBeTruthy();
  return found!;
}
async function fill(selector: string, value: string) {
  const input = node<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >(selector);
  await act(async () => {
    const prototype =
      input.tagName === "SELECT"
        ? HTMLSelectElement.prototype
        : input.tagName === "TEXTAREA"
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(
      new Event(input.tagName === "SELECT" ? "change" : "input", {
        bubbles: true,
      })
    );
  });
}
async function click(label: string) {
  const button = Array.from(
    host.querySelectorAll<HTMLButtonElement>("button")
  ).find(value => value.textContent?.trim() === label);
  expect(button, label).toBeTruthy();
  await act(async () => button!.click());
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", remote.forbidden);
  remote.user = {
    id: 41,
    openId: "directory-presentation-admin",
    role: "admin",
    portalStatus: "active",
    isActive: true,
    readOnly: false,
    mustChangePassword: false,
  };
  remote.auth.mockImplementation(async () => remote.user);
  remote.overview.mockResolvedValue({
    revision: 7,
    offers: [offer()],
    history: [],
  });
  remote.save.mockImplementation(async input => ({
    revision: 8,
    offer: { ...offer(), ...input.offer },
  }));
  remote.options = {};
  changed.mockClear();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  window.history.replaceState({}, "", "/admin/supplier-incentives");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  expect(remote.forbidden).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("directory benefit presentation", () => {
  it.each(["structured", "strict legacy"])(
    "uses actual benefits on %s cards, with contextual badges and visible review caution",
    async mode => {
      const saved = mode === "structured" ? offer() : legacy();
      const before = JSON.stringify(saved);
      await render(<OfferCard offer={saved} onSelect={() => {}} />);
      expect(node("article .line-clamp-2").textContent).toBe(offer().details);
      for (const value of [
        directory.programme,
        directory.category,
        directory.programmeStatus,
        directory.benefitType,
        directory.reviewPoint,
        "not independently verified",
      ])
        expect(text()).toContain(value);
      expect(text()).not.toContain("SUPPLIED directory evidence only");
      expect(text()).not.toContain(saved.bookingCode);
      expect(node("article").textContent).toContain("Standalone programme");
      expect(text()).not.toMatch(/not directly contracted|non-contracted/i);
      expect(host.querySelector("a")).toBeNull();
      expect(JSON.stringify(saved)).toBe(before);
      expect(remote.save).not.toHaveBeenCalled();
    }
  );

  it.each(["structured", "strict legacy"])(
    "groups all %s source columns, preserves contacts, and keeps the safe evidence link out of booking actions",
    async mode => {
      const saved = mode === "structured" ? offer() : legacy();
      saved.contactName = "Synthetic programme team";
      saved.contactEmail = "team@example.test";
      await render(<OfferAccess offer={saved} />);
      const sections = Array.from(host.querySelectorAll("section"));
      const section = (heading: string) =>
        sections.find(
          value => value.querySelector("h3")?.textContent === heading
        )!;
      expect(section("What you get").textContent).toContain(offer().details);
      for (const value of [
        offer().eligibility,
        directory.qualification,
        directory.ukRelevance,
      ])
        expect(section("Who qualifies").textContent).toContain(value);
      expect(section("How to claim").textContent).toContain(
        offer().accessInstructions
      );
      expect(section("How to claim").textContent).toContain(saved.bookingCode);
      expect(section("How to claim").textContent).not.toContain(
        directory.sourceUrl
      );
      const disclosure = node<HTMLDetailsElement>("details");
      expect(disclosure.open).toBe(false);
      expect(disclosure.querySelector("summary")?.textContent).toBe(
        "Source & notes"
      );
      for (const value of [
        directory.provider,
        directory.sourceQuality,
        directory.notes,
        directory.sourceUrl,
        "23 Dec 2026",
        "not independently verified",
      ])
        expect(disclosure.textContent).toContain(value);
      const reference = node<HTMLAnchorElement>(
        `details a[href="${directory.sourceUrl}"]`
      );
      expect(reference.textContent).toBe("View source reference (new tab)");
      expect(reference.target).toBe("_blank");
      expect(reference.rel).toBe("noopener noreferrer");
      expect(reference.className).not.toContain("bg-teal-800");
      expect(text()).toContain("Synthetic programme team");
      expect(text()).toContain("team@example.test");
      expect(text()).toContain("not a booking or travel validity date");
      expect(text()).not.toContain("Book / register");
      expect(text()).not.toContain("Travel / stay");
      expect(text()).toContain("Standalone programme");
      expect(text()).toContain("not linked to a Supplier Directory record");
      expect(text()).not.toMatch(/not directly contracted|non-contracted/i);
    }
  );

  it.each(["structured", "strict legacy"])(
    "labels a synthetic resolved G Adventures %s offer as Supplier Directory without contract claims",
    async mode => {
      const saved = mode === "structured" ? offer() : legacy();
      // Fictional transport identity only; this is not evidence of a live supplier ID.
      saved.sourceType = "supplier";
      saved.supplierId = 723;
      saved.supplierName = "G Adventures";
      saved.importSourceKey = "b".repeat(64);
      const before = JSON.stringify(saved);
      await render(<OfferCard offer={saved} onSelect={() => {}} />);
      expect(node("article").textContent).toContain("G Adventures");
      expect(node("article").textContent).toContain("Supplier Directory");
      expect(text()).not.toMatch(
        /Standalone programme|not directly contracted|non-contracted/i
      );
      expect(node("article .line-clamp-2").textContent).toBe(offer().details);
      expect(text()).not.toContain(saved.bookingCode);
      await render(<OfferAccess offer={saved} />);
      expect(text()).toContain("G Adventures");
      expect(text()).toContain("Supplier Directory");
      expect(text()).not.toMatch(
        /Standalone programme|not directly contracted|non-contracted/i
      );
      for (const value of [
        offer().details,
        offer().eligibility,
        offer().accessInstructions,
        directory.reviewPoint,
      ])
        expect(text()).toContain(value);
      expect(
        node<HTMLAnchorElement>('a[href="/suppliers"]').textContent
      ).toContain("existing supplier access");
      expect(JSON.stringify(saved)).toBe(before);
      expect(remote.save).not.toHaveBeenCalled();
    }
  );

  it.each([
    "javascript:alert(1)",
    "https://user:password@evidence.example.test",
    "https://evidence.example.test/%0aunsafe",
    "https://evidence.example.test\\path",
    " https://evidence.example.test",
  ])(
    "renders unsafe reference %s as literal provenance, never a clickable route",
    async sourceUrl => {
      await render(
        <OfferAccess
          offer={offer({
            directory: { ...directory, sourceUrl },
            bookingCode: null,
          })}
        />
      );
      expect(node("details").textContent).toContain(sourceUrl);
      expect(host.querySelector("details a")).toBeNull();
      expect(text()).toContain("Reference link unavailable");
      expect(text()).toContain("No booking code is available to this account");
      expect(text()).not.toContain("PROTECTED-DETAIL-CODE");
    }
  );

  it("preserves a separately saved actual access URL without promoting evidence to a booking link", async () => {
    await render(
      <OfferAccess
        offer={offer({ accessUrl: "https://booking.example.test/register" })}
      />
    );
    expect(
      node<HTMLAnchorElement>('a[href="https://booking.example.test/register"]')
        .textContent
    ).toContain("Open offer website");
    expect(
      node<HTMLAnchorElement>(`a[href="${directory.sourceUrl}"]`).closest(
        "details"
      )
    ).not.toBeNull();
  });

  it.each([
    "edited disclaimer",
    "missing label",
    "ambiguous label",
    "mismatched date",
  ])(
    "falls back losslessly for %s legacy records and leaves ordinary labels unchanged",
    async mode => {
      const saved = legacy();
      if (mode === "edited disclaimer")
        saved.details = saved.details.replace(
          "not independently verified",
          "manually reviewed wording"
        );
      if (mode === "missing label")
        saved.details = saved.details.replace(
          "Supplied programme:",
          "Programme:"
        );
      if (mode === "ambiguous label")
        saved.details = saved.details.replace(
          directory.notes,
          "Additional Supplied provider: ambiguous"
        );
      if (mode === "mismatched date") saved.lastChecked = "2026-12-22";
      expect(benefitDirectoryPresentation(saved)).toBeNull();
      await render(<OfferAccess offer={saved} />);
      expect(text()).toContain(saved.details);
      expect(text()).toContain(saved.eligibility);
      expect(text()).toContain(saved.accessInstructions);
      expect(text()).toContain("Offer details");
      expect(text()).not.toContain("What you get");
      expect(host.querySelector("details")).toBeNull();
      expect(inputFrom(saved)).not.toHaveProperty("directory");
    }
  );

  it("keeps generic offers' full literal bodies and ordinary check-date guidance", async () => {
    const saved = offer({
      directory: undefined,
      details: "Literal generic benefit.\nLast complete line.",
    });
    await render(<OfferAccess offer={saved} />);
    expect(text()).toContain(saved.details);
    expect(text()).toContain("Offer details");
    expect(text()).toContain("Eligibility & exclusions");
    expect(text()).toContain("How to access / register / book");
    expect(text()).toContain("Recorded check date, not a guarantee");
    expect(host.querySelector("details")).toBeNull();
  });
});

describe("ordinary editable directory model", () => {
  it("deep-copies metadata and strips saved-only data without adding duplicate core fields or changing the original", () => {
    const saved = offer({ importSourceKey: "a".repeat(64), attachments: [] });
    const original = JSON.stringify(saved);
    const projected = inputFrom(saved);
    expect(projected.directory).toEqual(directory);
    expect(projected.directory).not.toBe(saved.directory);
    expect(projected.destinations).not.toBe(saved.destinations);
    for (const key of [
      "id",
      "attachments",
      "importSourceKey",
      "createdAt",
      "updatedAt",
    ])
      expect(projected).not.toHaveProperty(key);
    for (const key of [
      "details",
      "eligibility",
      "accessInstructions",
      "lastChecked",
    ])
      expect(projected.directory).not.toHaveProperty(key);
    expect(normalizeOffer(projected)).toEqual(projected);
    projected.directory!.notes = "Detached edit";
    expect(JSON.stringify(saved)).toBe(original);
  });

  it("projects only recognized legacy input locally and never dispatches an edit on form mount", async () => {
    const old = legacy();
    const original = JSON.stringify(old);
    const projected = inputFrom(old);
    expect(projected.directory).toEqual(directory);
    expect(projected.details).toBe(offer().details);
    expect(projected.eligibility).toBe(offer().eligibility);
    expect(projected.accessInstructions).toBe(offer().accessInstructions);
    expect(JSON.stringify(old)).toBe(original);
    await render(<FormHarness initial={old} />);
    expect(node<HTMLTextAreaElement>("#admin-offer-details").value).toBe(
      offer().details
    );
    expect(changed).not.toHaveBeenCalled();
    await fill("#admin-offer-title", "Explicitly edited legacy offer");
    expect(edited.directory).toEqual(directory);
    expect(edited.details).toBe(offer().details);
    expect(JSON.stringify(old)).toBe(original);
    expect(remote.save).not.toHaveBeenCalled();
  });

  it("edits every structured extra with exact bounds while retaining one canonical copy of each body", async () => {
    await render(<FormHarness initial={inputFrom(offer())} />);
    const bounds: Record<keyof Directory, number> = {
      provider: 160,
      programme: 160,
      category: 80,
      programmeStatus: 200,
      benefitType: 200,
      qualification: 2000,
      ukRelevance: 1000,
      reviewPoint: 1000,
      sourceUrl: 2000,
      sourceQuality: 500,
      notes: 2000,
    };
    for (const [key, max] of Object.entries(bounds)) {
      const selector = `#admin-directory-${key}`;
      expect(node<HTMLInputElement>(selector).maxLength).toBe(max);
      await fill(
        selector,
        key === "sourceUrl"
          ? "https://new-evidence.example.test"
          : `Edited ${key}`
      );
    }
    await fill("#admin-offer-details", "Edited benefit body");
    await fill("#admin-offer-eligibility", "Edited accreditation body");
    await fill("#admin-offer-instructions", "Edited claim body");
    const normalized = normalizeOffer(edited);
    expect(normalized.details).toBe("Edited benefit body");
    expect(normalized.eligibility).toBe("Edited accreditation body");
    expect(normalized.accessInstructions).toBe("Edited claim body");
    for (const key of Object.keys(bounds) as (keyof Directory)[])
      expect(normalized.directory![key]).toBe(
        key === "sourceUrl"
          ? "https://new-evidence.example.test"
          : `Edited ${key}`
      );
    expect(Object.keys(normalized.directory!)).toHaveLength(11);
    expect(supplierIncentiveInputSchema.safeParse(normalized).success).toBe(
      true
    );
    expect(host.querySelectorAll("#admin-offer-details")).toHaveLength(1);
    expect(host.querySelectorAll("#admin-offer-eligibility")).toHaveLength(1);
    expect(host.querySelectorAll("#admin-offer-instructions")).toHaveLength(1);
    expect(
      host.querySelector('input[type="hidden"],textarea[hidden]')
    ).toBeNull();
    expect(normalized.bookingCode).toBe(offer().bookingCode);
    expect(remote.save).not.toHaveBeenCalled();
  });

  it("preserves original provider on supplier linking and never invents booking/travel dates from review text", async () => {
    await render(<FormHarness initial={inputFrom(offer())} />);
    await fill("#admin-offer-source", "supplier");
    expect(edited.directory!.provider).toBe(directory.provider);
    expect(text()).not.toMatch(
      /Standalone programme|not directly contracted|non-contracted/i
    );
    expect(edited.sourceType).toBe("supplier");
    expect(edited.supplierId).toBeNull();
    for (const key of [
      "bookingFrom",
      "bookingUntil",
      "travelFrom",
      "travelUntil",
    ] as const)
      expect(edited[key]).toBeNull();
    await fill(
      "#admin-directory-reviewPoint",
      "Review in March 2027; no booking date supplied."
    );
    expect(normalizeOffer(edited).bookingUntil).toBeNull();
  });

  it("disables metadata controls with the existing pending fieldset and leaves generic forms unchanged", async () => {
    await render(<FormHarness initial={inputFrom(offer())} pending />);
    expect(node<HTMLFieldSetElement>("fieldset").disabled).toBe(true);
    expect(node("#admin-directory-notes").closest("fieldset")?.disabled).toBe(
      true
    );
    expect(changed).not.toHaveBeenCalled();
    await render(<FormHarness key="generic" initial={emptyOffer()} />);
    expect(host.querySelector('[id*="-directory-"]')).toBeNull();
    expect(node("label[for='admin-offer-details']").textContent).toBe(
      "Benefit / offer details"
    );
  });
});

describe("actual ordinary admin save round-trip", () => {
  it.each(["structured", "strict legacy"])(
    "retains edited metadata and canonical bodies through the actual %s offer save",
    async mode => {
      const saved = mode === "structured" ? offer() : legacy();
      const before = JSON.stringify(saved);
      remote.overview.mockResolvedValue({
        revision: 7,
        offers: [saved],
        history: [],
      });
      await render(<AdminSupplierIncentives />);
      expect(remote.save).not.toHaveBeenCalled();
      await click(`Edit offer: ${saved.title}`);
      expect(remote.save).not.toHaveBeenCalled();
      await fill("#admin-offer-details", "Ordinarily saved benefit body");
      await fill(
        "#admin-offer-eligibility",
        "Ordinarily saved accreditation body"
      );
      await fill("#admin-offer-instructions", "Ordinarily saved claim body");
      await fill("#admin-directory-notes", "Ordinarily saved notes");
      await click("Save draft");
      expect(remote.save).toHaveBeenCalledTimes(1);
      expect(remote.save).toHaveBeenCalledWith({
        expectedRevision: 7,
        offerId: saved.id,
        offer: expect.objectContaining({
          details: "Ordinarily saved benefit body",
          eligibility: "Ordinarily saved accreditation body",
          accessInstructions: "Ordinarily saved claim body",
          directory: { ...directory, notes: "Ordinarily saved notes" },
          lastChecked: "2026-12-23",
          bookingFrom: null,
          bookingUntil: null,
          bookingCode: saved.bookingCode,
        }),
      });
      expect(remote.options["supplierIncentives.save"]).toEqual({
        retry: false,
      });
      expect(node<HTMLInputElement>("#admin-directory-notes").value).toBe(
        "Ordinarily saved notes"
      );
      expect(JSON.stringify(saved)).toBe(before);
      expect(remote.auth).toHaveBeenCalledTimes(1);
    }
  );

  it("retains metadata edits after an ordinary rejected save without automatic retry", async () => {
    remote.save.mockRejectedValueOnce({
      data: { code: "CONFLICT" },
      message: "PRIVATE SERVER TEXT",
    });
    await render(<AdminSupplierIncentives />);
    await click(`Edit offer: ${offer().title}`);
    await fill("#admin-directory-notes", "Keep rejected notes");
    await click("Save draft");
    expect(remote.save).toHaveBeenCalledTimes(1);
    expect(node<HTMLInputElement>("#admin-directory-notes").value).toBe(
      "Keep rejected notes"
    );
    expect(text()).not.toContain("PRIVATE SERVER TEXT");
    await act(async () => {
      await Promise.resolve();
    });
    expect(remote.save).toHaveBeenCalledTimes(1);
  });
});
