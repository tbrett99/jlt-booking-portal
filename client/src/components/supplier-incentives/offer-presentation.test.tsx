// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Only authentication and tRPC are replaced. OfferImage, authority hooks, Dialog,
// cards and original attachment controls all execute their real implementations.
const remote = vi.hoisted(() => ({
  user: null as any,
  list: vi.fn(),
  get: vi.fn(),
  preview: vi.fn(),
  original: vi.fn(),
  forbidden: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: remote.user, loading: false, error: null }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        supplierIncentives: {
          list: { query: remote.list },
          get: { query: remote.get },
          attachment: {
            query: (input: any, options?: any) =>
              input.preview === true
                ? remote.preview(input, options)
                : remote.original(input),
          },
        },
      },
    }),
  },
}));

import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import {
  buildSupplierIncentiveList,
  type SupplierIncentive,
} from "@shared/supplier-incentives";
import { OfferAccess, OfferCard, OfferDetail } from "./OfferUi";
import { OfferAttachmentManager } from "./OfferAttachmentManager";
import { SupplierAgentOffers } from "./SupplierAgentOffers";
import { emptyOffer } from "./model";

const AS_OF = new Date("2026-12-23T12:00:00Z");
const WEBP = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
function attachment(index = 1, mimeType = "image/png") {
  return {
    id: `20000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    fileName: `synthetic-flyer-${index}.${mimeType === "application/pdf" ? "pdf" : "png"}`,
    mimeType: mimeType as "image/png" | "application/pdf",
    fileSize: 128,
    uploadedAt: "2026-12-01T12:00:00Z",
  };
}
function offer(overrides: Partial<SupplierIncentive> = {}): SupplierIncentive {
  return {
    ...emptyOffer(723, "Synthetic travel supplier"),
    id: "10000000-0000-4000-8000-000000000001",
    title: "Synthetic saved offer title",
    status: "published",
    details:
      "Exact saved benefit, with no inferred price.\nAll saved detail remains readable in the full offer.",
    eligibility:
      "Only qualifying agents.\nExclude existing bookings; subject to the saved supplier conditions.",
    accessInstructions:
      "Register with the supplier.\nQuote the permitted code and retain confirmation.",
    accessUrl: "https://offers.example.test/register",
    bookingCode: "PERMITTED-ONLY-IN-DETAIL",
    createdAt: "2026-12-01T12:00:00Z",
    updatedAt: "2026-12-01T12:00:00Z",
    ...overrides,
  };
}

class ViewportObserver {
  static instances: ViewportObserver[] = [];
  targets = new Set<Element>();
  constructor(private callback: IntersectionObserverCallback) {
    ViewportObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
  takeRecords() {
    return [];
  }
  enter() {
    this.callback(
      Array.from(
        this.targets,
        target =>
          ({ target, isIntersecting: true }) as IntersectionObserverEntry
      ),
      this as unknown as IntersectionObserver
    );
  }
}
let host: HTMLDivElement;
let root: Root;
async function render(child: React.ReactNode, locked = false) {
  await act(async () =>
    root.render(
      <PortalSessionContext.Provider
        value={{ locked, retainedUser: remote.user }}
      >
        {child}
      </PortalSessionContext.Provider>
    )
  );
}
async function enterViewport() {
  await act(async () => {
    ViewportObserver.instances.forEach(observer => observer.enter());
    await Promise.resolve();
  });
}
const text = () => document.body.textContent ?? "";
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AS_OF);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", remote.forbidden);
  vi.stubGlobal("IntersectionObserver", ViewportObserver);
  ViewportObserver.instances = [];
  remote.user = {
    id: 71,
    openId: "synthetic-presentation-agent",
    role: "agent",
    portalStatus: "active",
    isActive: true,
    readOnly: false,
    mustChangePassword: false,
  };
  remote.list.mockImplementation(async input =>
    buildSupplierIncentiveList([offer()], input, AS_OF)
  );
  remote.get.mockResolvedValue(offer());
  remote.preview.mockResolvedValue({
    fileName: "preview.webp",
    mimeType: "image/webp",
    base64: WEBP,
  });
  remote.original.mockResolvedValue({
    fileName: "saved-original.pdf",
    mimeType: "application/pdf",
    base64: "c3ludGhldGlj",
  });
  vi.spyOn(URL, "createObjectURL").mockImplementation(blob =>
    (blob as Blob).type === "image/webp"
      ? "blob:protected-card-preview"
      : "blob:explicit-original"
  );
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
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

describe("image-led offer presentation", () => {
  it("keeps the card excerpt to two lines with title hierarchy and details as its first action", async () => {
    const select = vi.fn();
    const saved = offer();
    await render(
      <OfferCard offer={saved} asOf="2026-12-23" onSelect={select} />
    );
    const card = host.querySelector("article")!;
    expect(card.querySelector("h2")?.textContent).toBe(saved.title);
    const excerpt = card.querySelector(".line-clamp-2")!;
    expect(excerpt.textContent).toBe(saved.details);
    expect(card.querySelector(".line-clamp-3")).toBeNull();
    expect(card.textContent).toContain(saved.supplierName);
    expect(card.textContent).not.toContain(saved.bookingCode);
    const firstAction = card.querySelector("button, a") as HTMLButtonElement;
    expect(firstAction.textContent).toContain("View details & access");
    await act(async () => firstAction.click());
    expect(select).toHaveBeenCalledTimes(1);
    expect(remote.get).not.toHaveBeenCalled();
    expect(remote.original).not.toHaveBeenCalled();
  });

  it("renders the first saved image after viewport entry, never a PDF or automatic original read", async () => {
    const saved = offer({
      attachments: [
        attachment(1, "application/pdf"),
        attachment(2),
        attachment(3),
      ],
    });
    await render(<OfferCard offer={saved} onSelect={() => {}} />);
    expect(remote.preview).not.toHaveBeenCalled();
    expect(host.querySelector("img")).toBeNull();
    await enterViewport();
    expect(remote.preview).toHaveBeenCalledTimes(1);
    expect(remote.preview.mock.calls[0][0]).toEqual({
      offerId: saved.id,
      attachmentId: attachment(2).id,
      preview: true,
    });
    const image = host.querySelector("img")!;
    expect(image.src).toBe("blob:protected-card-preview");
    expect(image.alt).toContain(saved.title);
    expect(image.alt).toContain(attachment(2).fileName);
    expect(image.className).toContain("object-contain");
    expect(image.loading).toBe("lazy");
    expect(remote.original).not.toHaveBeenCalled();
  });

  it.each(["empty", "PDF only", "preview denied", "observer unavailable"])(
    "uses the real type-based fallback for %s without a broken image or original read",
    async mode => {
      const saved = offer({
        offerType: "customer_promotion",
        attachments:
          mode === "empty"
            ? []
            : [
                attachment(
                  1,
                  mode === "PDF only" ? "application/pdf" : "image/png"
                ),
              ],
      });
      if (mode === "preview denied")
        remote.preview.mockRejectedValueOnce(new Error("Denied"));
      if (mode === "observer unavailable")
        vi.stubGlobal("IntersectionObserver", undefined);
      await render(<OfferCard offer={saved} onSelect={() => {}} />);
      await enterViewport();
      expect(host.querySelector("img")).toBeNull();
      expect(host.querySelector(".bg-gradient-to-br")).not.toBeNull();
      expect(text()).toContain("Customer promotion");
      expect(text()).not.toContain("Denied");
      expect(remote.original).not.toHaveBeenCalled();
      expect(remote.preview).toHaveBeenCalledTimes(
        mode === "preview denied" ? 1 : 0
      );
    }
  );

  it("shows saved booking, travel and destination facts without generic missing-value chips", async () => {
    const saved = offer({
      bookingUntil: "2026-12-31",
      travelFrom: "2027-02-01",
      destinations: ["Japan", "South Korea"],
    });
    await render(<OfferCard offer={saved} onSelect={() => {}} />);
    expect(text()).toContain("Until 31 Dec 2026");
    expect(text()).toContain("From 1 Feb 2027");
    expect(text()).toContain("Japan · South Korea");
    for (const filler of [
      "No start restriction",
      "Ongoing",
      "Not specified",
      "Unknown",
    ])
      expect(text()).not.toContain(filler);
    await render(<OfferCard offer={offer()} onSelect={() => {}} />);
    expect(host.querySelector("dl")).toBeNull();
    expect(text()).not.toContain("Travel / stay");
  });

  it("keeps clear upcoming-start and not-yet-started messaging distinct from live offers", async () => {
    await render(
      <OfferCard
        offer={offer({ bookingFrom: "2026-12-28" })}
        asOf="2026-12-23"
        onSelect={() => {}}
      />
    );
    expect(text()).toContain("Upcoming — starts 28 Dec 2026");
    expect(text()).toContain("Booking / registration has not yet started");
    expect(text()).not.toContain("Live booking window");
    await render(
      <OfferCard offer={offer()} asOf="2026-12-23" onSelect={() => {}} />
    );
    expect(text()).toContain("Live booking window");
    expect(text()).not.toContain("not yet started");
  });

  it("preserves full literal details, exclusions, access instructions and permitted credentials", async () => {
    const saved = offer({
      details: "<script>literal saved text</script>\nFinal complete condition.",
      eligibility: "First exclusion.\nLAST ELIGIBILITY CONDITION.",
      accessInstructions: "Register first.\nLAST ACCESS CONDITION.",
      contactName: "Synthetic offer team",
      contactEmail: "team@example.test",
    });
    await render(<OfferAccess offer={saved} />);
    for (const value of [
      saved.details,
      saved.eligibility,
      saved.accessInstructions,
      saved.bookingCode!,
      saved.contactName!,
      saved.contactEmail!,
    ])
      expect(text()).toContain(value);
    expect(host.querySelector("script")).toBeNull();
    expect(host.querySelectorAll(".whitespace-pre-wrap")).toHaveLength(3);
    const link = host.querySelector<HTMLAnchorElement>(
      `a[href="${saved.accessUrl}"]`
    )!;
    expect(link.textContent).toContain("Open offer website");
    expect(link.className).toContain("bg-teal-800");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
    expect(text()).toContain("does not guarantee a booking or availability");
    expect(text()).toContain("grant a new supplier login");
  });

  it("keeps customer-promotion and neutral standalone guidance, rendering a rating only when saved", async () => {
    await render(
      <OfferAccess offer={offer({ offerType: "customer_promotion" })} />
    );
    expect(text()).toContain(
      "Customer-facing promotion, not an agent incentive"
    );
    await render(
      <OfferAccess
        offer={offer({
          sourceType: "hotel_group",
          supplierId: null,
          offerType: "agent_rate",
          sustainabilityRating: "Saved supplier rating",
        })}
      />
    );
    expect(text()).toContain("Standalone programme");
    expect(text()).toContain("not linked to a Supplier Directory record");
    expect(text()).not.toMatch(/not directly contracted|non-contracted/i);
    expect(text()).toContain("grant a new supplier login");
    expect(text()).toContain("Saved supplier rating");
    expect(host.querySelector('a[href="/suppliers"]')).toBeNull();
    await render(
      <OfferAccess
        offer={offer({
          sourceType: "hotel_group",
          supplierId: null,
          offerType: "agent_rate",
        })}
      />
    );
    expect(text()).not.toContain("Sustainability rating");
    expect(text()).not.toContain("Not provided");
  });

  it("labels a synthetic linked G Adventures offer as Supplier Directory without a contract assertion", async () => {
    // Reuse this suite's fictional linked supplier ID, never a live identity lookup.
    const saved = offer({ supplierName: "G Adventures", bookingCode: null });
    await render(<OfferCard offer={saved} onSelect={() => {}} />);
    expect(host.querySelector("article")?.textContent).toContain(
      "G Adventures"
    );
    expect(host.querySelector("article")?.textContent).toContain(
      "Supplier Directory"
    );
    expect(text()).not.toMatch(
      /Standalone programme|not directly contracted|non-contracted/i
    );
    await render(<OfferAccess offer={saved} />);
    expect(text()).toContain("Supplier Directory");
    expect(text()).not.toMatch(
      /Standalone programme|not directly contracted|non-contracted/i
    );
    expect(text()).toContain("No booking code is available to this account");
    expect(text()).toContain(
      "Existing supplier access permissions still apply"
    );
    expect(text()).toContain("grant a new supplier login");
    expect(host.querySelector('a[href="/suppliers"]')).not.toBeNull();
    expect(remote.get).not.toHaveBeenCalled();
    expect(remote.original).not.toHaveBeenCalled();
  });

  it("never substitutes private credentials for absent or unsafe access data", async () => {
    await render(
      <OfferAccess
        offer={offer({ bookingCode: null, accessUrl: "javascript:alert(1)" })}
      />
    );
    expect(text()).toContain("No booking code is available to this account");
    expect(text()).toContain(
      "Existing supplier access permissions still apply"
    );
    expect(text()).toContain("Website unavailable");
    expect(host.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(host.querySelector("[hidden]")).toBeNull();
    expect(text()).not.toContain("PERMITTED-ONLY-IN-DETAIL");
  });

  it("uses the same protected image header in the lazy supplier tab without revealing detail-only fields", async () => {
    const saved = offer({
      bookingFrom: "2026-12-01",
      bookingUntil: "2026-12-31",
      attachments: [attachment()],
    });
    remote.list.mockImplementation(async input =>
      buildSupplierIncentiveList([saved], input, AS_OF)
    );
    await render(
      <SupplierAgentOffers supplierId={723} supplierName={saved.supplierName} />
    );
    expect(remote.list).toHaveBeenCalledWith({
      supplierId: 723,
      page: 1,
      pageSize: 12,
    });
    await enterViewport();
    expect(host.querySelector("li img")?.getAttribute("src")).toBe(
      "blob:protected-card-preview"
    );
    expect(
      host.querySelector(`a[href="/incentives?offerId=${saved.id}"]`)
    ).not.toBeNull();
    expect(
      host.querySelector('a[href="/incentives?supplierId=723"]')
    ).not.toBeNull();
    expect(text()).not.toContain(saved.details);
    expect(text()).not.toContain(saved.eligibility);
    expect(text()).not.toContain(saved.bookingCode);
    expect(remote.get).not.toHaveBeenCalled();
    expect(remote.original).not.toHaveBeenCalled();
  });

  it("keeps full-original PDF controls explicit alongside the automatic detail image preview", async () => {
    const saved = offer({
      attachments: [attachment(1, "application/pdf"), attachment(2)],
    });
    remote.get.mockResolvedValue(saved);
    await render(
      <OfferDetail
        id={saved.id}
        actorKey="presentation-agent"
        enabled
        onClose={() => {}}
      />
    );
    await enterViewport();
    expect(
      document.querySelector('img[src="blob:protected-card-preview"]')
    ).not.toBeNull();
    expect(remote.preview.mock.calls[0][0]).toEqual({
      offerId: saved.id,
      attachmentId: attachment(2).id,
      preview: true,
    });
    expect(remote.original).not.toHaveBeenCalled();
    const open = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button")
    ).find(node => node.textContent?.startsWith("Open attachment"))!;
    await act(async () => open.click());
    expect(remote.original).toHaveBeenCalledWith({
      offerId: saved.id,
      attachmentId: attachment(1).id,
    });
    expect(remote.preview).toHaveBeenCalledTimes(1);
    const pdf = document.querySelector<HTMLAnchorElement>(
      'a[href="blob:explicit-original"][target="_blank"]'
    )!;
    expect(pdf.textContent).toBe("Open PDF (new tab)");
    expect(pdf.rel).toBe("noopener noreferrer");
    expect(
      document.querySelector('a[download="saved-original.pdf"]')
    ).not.toBeNull();
  });

  it("bounds the actual OfferDetail dialog independently of inherited centering translations", async () => {
    await render(
      <OfferDetail
        id={offer().id}
        actorKey="presentation-agent"
        enabled
        onClose={() => {}}
      />
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.style.top).toBe("1rem");
    expect(dialog.style.left).toBe("1rem");
    expect(dialog.style.right).toBe("1rem");
    expect(dialog.style.marginInline).toBe("auto");
    expect(dialog.style.transform).toBe("none");
    expect(dialog.style.translate).toBe("none");
    expect(dialog.classList.contains("translate-x-0")).toBe(true);
    expect(dialog.classList.contains("translate-y-0")).toBe(true);
    expect(dialog.style.width).toBe("calc(100vw - 2rem)");
    expect(dialog.style.maxWidth).toBe("900px");
    expect(dialog.className).toContain("max-h-[calc(100dvh-2rem)]");
    expect(dialog.className).toContain("overflow-x-hidden");
    expect(dialog.className).toContain("overflow-y-auto");
    expect(
      dialog.querySelector('button[data-slot="dialog-close"]')
    ).not.toBeNull();
    expect(
      dialog.querySelector('[data-slot="dialog-title"]')?.textContent
    ).toBe(offer().title);
  });

  it("explains the first saved card image and keeps preparation sources separate from explicit upload", async () => {
    const upload = vi.fn();
    const remove = vi.fn();
    const props = {
      file: null,
      disabled: false,
      onSelect: vi.fn(),
      onUpload: upload,
      onRemove: remove,
    };
    await render(<OfferAttachmentManager {...props} offer={null} />);
    expect(text()).toContain("first saved image is used on offer cards");
    expect(text()).toContain(
      "Preparation source files are not attached automatically"
    );
    await render(<OfferAttachmentManager {...props} offer={offer()} />);
    expect(text()).toContain("first saved image is used on offer cards");
    expect(text()).toContain(
      "Preparation source files are not attached automatically"
    );
    expect(text()).toContain("not unsaved editor text");
    expect(upload).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(remote.original).not.toHaveBeenCalled();
  });
});
