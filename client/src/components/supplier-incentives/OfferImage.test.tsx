// @vitest-environment happy-dom
import React, { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Keep OfferImage, useOfferActor and both authority contexts real. Only external
// auth/transport, browser intersection delivery and object URLs are substituted.
const remote = vi.hoisted(() => ({
  user: null as any,
  loading: false,
  error: null as Error | null,
  attachment: vi.fn(),
  forbidden: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: remote.user,
    loading: remote.loading,
    error: remote.error,
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        supplierIncentives: { attachment: { query: remote.attachment } },
      },
      supplierIncentives: {
        attachment: { getData: remote.forbidden, fetch: remote.forbidden },
      },
    }),
  },
}));

import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import { BusinessStaffPortalProvider } from "@/pages/business/BusinessStaffPortalLayout";
import { DEFAULT_BUSINESS_STAFF_PERMISSIONS } from "@shared/business-staff";
import type {
  SupplierIncentive,
  SupplierOfferAttachment,
} from "@shared/supplier-incentives";
import { emptyOffer } from "./model";
import { OfferImage } from "./OfferImage";

const WEBP = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
const result = (overrides: Record<string, unknown> = {}) => ({
  fileName: "preview.webp",
  mimeType: "image/webp",
  base64: WEBP,
  ...overrides,
});
const file = (
  index = 1,
  mimeType: SupplierOfferAttachment["mimeType"] = "image/png"
): SupplierOfferAttachment => ({
  id: `20000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  fileName:
    mimeType === "application/pdf"
      ? "saved-document.pdf"
      : `saved-poster-${index}.png`,
  mimeType,
  fileSize: 123,
  uploadedAt: "2026-12-01T12:00:00Z",
});
function offer(
  index = 1,
  overrides: Partial<SupplierIncentive> = {}
): SupplierIncentive {
  return {
    ...emptyOffer(920, "Saved supplier"),
    id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    title: `Saved offer ${index}`,
    status: "published",
    details: "Saved offer details",
    eligibility: "Saved eligibility",
    accessInstructions: "Saved instructions",
    bookingFrom: "2026-12-01",
    bookingUntil: "2026-12-31",
    createdAt: "2026-12-01T12:00:00Z",
    updatedAt: "2026-12-01T12:00:00Z",
    attachments: [file()],
    ...overrides,
  };
}
function human(id = 81) {
  return {
    id,
    openId: `fixture-${id}`,
    role: "agent",
    isActive: true,
    portalStatus: "active",
    readOnly: false,
    mustChangePassword: false,
  };
}
function staff(resourceAccess = true) {
  return {
    managed: true,
    active: true,
    owner: { id: 99 },
    membership: {
      id: 64,
      permissions: { ...DEFAULT_BUSINESS_STAFF_PERMISSIONS, resourceAccess },
    },
  };
}
function deferred<T = ReturnType<typeof result>>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

class BoundaryObserver {
  static all: BoundaryObserver[] = [];
  targets = new Set<Element>();
  disconnected = false;
  constructor(
    readonly callback: IntersectionObserverCallback,
    readonly options?: IntersectionObserverInit
  ) {
    BoundaryObserver.all.push(this);
  }
  observe = (element: Element) => {
    this.targets.add(element);
  };
  unobserve = (element: Element) => {
    this.targets.delete(element);
  };
  disconnect = () => {
    this.disconnected = true;
    this.targets.clear();
  };
  fire(isIntersecting: boolean) {
    if (this.disconnected) return;
    this.callback(
      Array.from(this.targets, target => ({
        target,
        isIntersecting,
      })) as IntersectionObserverEntry[],
      this as unknown as IntersectionObserver
    );
  }
}
let root: Root;
let host: HTMLDivElement;
let mounted = false;
let createUrl: ReturnType<typeof vi.fn>;
let revokeUrl: ReturnType<typeof vi.fn>;
let blobs: Map<string, Blob>;
let serial = 0;
function images() {
  return host.querySelectorAll("img");
}
function frames() {
  return host.querySelectorAll<HTMLElement>("[aria-busy]");
}
async function render(child: React.ReactNode, locked = false, authority?: any) {
  const wrapped = (
    <PortalSessionContext.Provider
      value={{ locked, retainedUser: remote.user }}
    >
      {child}
    </PortalSessionContext.Provider>
  );
  await act(async () =>
    root.render(
      authority === undefined ? (
        wrapped
      ) : (
        <BusinessStaffPortalProvider authority={authority}>
          {wrapped}
        </BusinessStaffPortalProvider>
      )
    )
  );
}
async function near(...indices: number[]) {
  await act(async () => {
    const observers = BoundaryObserver.all.filter(item => !item.disconnected);
    for (const index of indices.length
      ? indices
      : observers.map((_, index) => index))
      observers[index]?.fire(true);
  });
}
async function unmount() {
  if (!mounted) return;
  await act(async () => root.unmount());
  mounted = false;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", remote.forbidden);
  vi.stubGlobal("IntersectionObserver", BoundaryObserver);
  BoundaryObserver.all = [];
  remote.user = human();
  remote.loading = false;
  remote.error = null;
  remote.attachment.mockReset().mockResolvedValue(result());
  blobs = new Map();
  serial = 0;
  createUrl = vi.fn((blob: Blob) => {
    const url = `blob:protected-preview-${++serial}`;
    blobs.set(url, blob);
    return url;
  });
  revokeUrl = vi.fn((url: string) => {
    blobs.delete(url);
  });
  vi.spyOn(URL, "createObjectURL").mockImplementation(createUrl);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeUrl);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mounted = true;
});
afterEach(async () => {
  await unmount();
  expect(blobs.size).toBe(0);
  expect(remote.forbidden).not.toHaveBeenCalled();
  host.remove();
  document.cookie = "is_impersonating=; Max-Age=0; path=/";
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("real protected OfferImage", () => {
  it("does not query offscreen and reads only the first saved eligible image using preview:true", async () => {
    const saved = offer(1, {
      attachments: [
        file(1, "application/pdf"),
        file(2, "image/jpeg"),
        file(3, "image/webp"),
      ],
    });
    await render(<OfferImage offer={saved} />);
    expect(remote.attachment).not.toHaveBeenCalled();
    expect(images()).toHaveLength(0);
    expect(BoundaryObserver.all[0].options).toEqual({
      rootMargin: "240px 0px",
      threshold: 0,
    });
    await act(async () => BoundaryObserver.all[0].fire(false));
    expect(remote.attachment).not.toHaveBeenCalled();
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(1);
    expect(remote.attachment.mock.calls[0][0]).toEqual({
      offerId: saved.id,
      attachmentId: file(2).id,
      preview: true,
    });
    expect(remote.attachment.mock.calls[0][1].signal).toBeInstanceOf(
      AbortSignal
    );
    expect(images()).toHaveLength(1);
    const img = images()[0];
    expect(img.getAttribute("src")).toBe("blob:protected-preview-1");
    expect(img.getAttribute("alt")).toBe("Saved offer 1 — saved-poster-2.png");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("decoding")).toBe("async");
    expect(img.classList.contains("object-contain")).toBe(true);
    expect(img.className).not.toContain("object-cover");
    expect(createUrl.mock.calls[0][0].type).toBe("image/webp");
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(1);
  });

  it.each(["empty", "stripped", "PDF-only"])(
    "never queries %s metadata and keeps a semantic fallback",
    async kind => {
      const attachments =
        kind === "stripped"
          ? undefined
          : kind === "empty"
            ? []
            : [file(1, "application/pdf")];
      await render(<OfferImage offer={offer(1, { attachments })} />);
      await near();
      expect(remote.attachment).not.toHaveBeenCalled();
      expect(images()).toHaveLength(0);
      expect(host.textContent).toContain("Incentive");
      expect(host.querySelector("svg")).not.toBeNull();
      expect(host.querySelector("button, a, [role=alert]")).toBeNull();
    }
  );

  it.each([
    "anonymous",
    "loading",
    "auth-error",
    "inactive",
    "password",
    "locked",
    "bot",
    "cron",
  ])("does not fetch for %s actor state", async kind => {
    if (kind === "anonymous") remote.user = null;
    if (kind === "loading") remote.loading = true;
    if (kind === "auth-error") remote.error = new Error("auth unavailable");
    if (kind === "inactive") remote.user.isActive = false;
    if (kind === "password") remote.user.mustChangePassword = true;
    if (kind === "bot") remote.user.isBot = true;
    if (kind === "cron") remote.user.isCron = true;
    await render(<OfferImage offer={offer()} />, kind === "locked");
    await near();
    expect(remote.attachment).not.toHaveBeenCalled();
    expect(createUrl).not.toHaveBeenCalled();
  });

  it.each(["draft", "archived", "expired"])(
    "does not fetch %s offers for an ordinary actor",
    async kind => {
      await render(
        <OfferImage
          offer={offer(
            1,
            kind === "expired"
              ? { bookingUntil: "2026-12-22" }
              : { status: kind as "draft" | "archived" }
          )}
        />
      );
      await near();
      expect(remote.attachment).not.toHaveBeenCalled();
    }
  );

  it("allows upcoming visible images without treating them as a live booking window", async () => {
    await render(
      <OfferImage offer={offer(1, { bookingFrom: "2026-12-28" })} />
    );
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(1);
    expect(images()).toHaveLength(1);
  });

  it("permits a genuine full admin saved draft but not a read-only or impersonating admin", async () => {
    remote.user = { ...human(), role: "admin" };
    const child = <OfferImage offer={offer(1, { status: "draft" })} />;
    await render(child);
    await near();
    expect(images()).toHaveLength(1);
    remote.user = { ...remote.user, readOnly: true };
    await render(child);
    expect(images()).toHaveLength(0);
    expect(revokeUrl).toHaveBeenCalledWith("blob:protected-preview-1");
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(1);
    remote.user = { ...remote.user, readOnly: false };
    document.cookie = "is_impersonating=true; path=/";
    await render(child);
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(1);
  });

  it("fails closed without native IntersectionObserver instead of eagerly fetching", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    await render(<OfferImage offer={offer()} />);
    expect(remote.attachment).not.toHaveBeenCalled();
    expect(images()).toHaveLength(0);
  });

  it("bounds concurrent preview requests globally across card and detail instances", async () => {
    const jobs = Array.from({ length: 5 }, () => deferred());
    let active = 0;
    let maximum = 0;
    remote.attachment.mockImplementation(() => {
      const index = remote.attachment.mock.calls.length - 1;
      active++;
      maximum = Math.max(maximum, active);
      return jobs[index].promise.finally(() => {
        active--;
      });
    });
    await render(
      <>
        {jobs.map((_, index) => (
          <OfferImage
            key={index}
            offer={offer(index + 1)}
            variant={index % 2 ? "detail" : "card"}
          />
        ))}
      </>
    );
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(2);
    expect(frames()[0].getAttribute("aria-busy")).toBe("true");
    await act(async () => jobs[0].resolve(result()));
    expect(remote.attachment).toHaveBeenCalledTimes(3);
    await act(async () => jobs[1].resolve(result()));
    expect(remote.attachment).toHaveBeenCalledTimes(4);
    await act(async () => jobs[2].resolve(result()));
    expect(remote.attachment).toHaveBeenCalledTimes(5);
    await act(async () => {
      jobs[3].resolve(result());
      jobs[4].resolve(result());
    });
    expect(maximum).toBe(2);
    expect(images()).toHaveLength(5);
    expect(
      remote.attachment.mock.calls.every(([input]) => input.preview === true)
    ).toBe(true);
  });

  it("removes queued jobs on lock and ignores running late responses even when transport ignores abort", async () => {
    const first = deferred();
    const second = deferred();
    remote.attachment
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const children = (
      <>
        {[1, 2, 3, 4].map(id => (
          <OfferImage key={id} offer={offer(id)} />
        ))}
      </>
    );
    await render(children);
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(2);
    await render(children, true);
    expect(remote.attachment.mock.calls[0][1].signal.aborted).toBe(true);
    expect(remote.attachment.mock.calls[1][1].signal.aborted).toBe(true);
    await act(async () => {
      first.resolve(result());
      second.resolve(result());
    });
    expect(remote.attachment).toHaveBeenCalledTimes(2);
    expect(createUrl).not.toHaveBeenCalled();
  });

  it("rechecks ownership before a queued read starts after an actor change", async () => {
    const first = deferred();
    const second = deferred();
    remote.attachment
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const children = (
      <>
        {[1, 2, 3].map(id => (
          <OfferImage key={id} offer={offer(id)} />
        ))}
      </>
    );
    await render(children);
    await near();
    remote.user = human(82);
    await render(children);
    await act(async () => {
      first.resolve(result());
      second.resolve(result());
    });
    expect(remote.attachment).toHaveBeenCalledTimes(2);
    expect(createUrl).not.toHaveBeenCalled();
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(5);
    expect(images()).toHaveLength(3);
  });

  it("does not start a queued preview after it leaves the near viewport; allows one fresh intersection", async () => {
    const first = deferred();
    const second = deferred();
    remote.attachment
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await render(
      <>
        {[1, 2, 3].map(id => (
          <OfferImage key={id} offer={offer(id)} />
        ))}
      </>
    );
    await near();
    await act(async () => BoundaryObserver.all[2].fire(false));
    await act(async () => {
      first.resolve(result());
      second.resolve(result());
    });
    expect(remote.attachment).toHaveBeenCalledTimes(2);
    await near(2);
    expect(remote.attachment).toHaveBeenCalledTimes(3);
  });

  it("rechecks the current UK date before starting a queued preview", async () => {
    const first = deferred();
    const second = deferred();
    remote.attachment
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await render(
      <>
        {[1, 2, 3].map(id => (
          <OfferImage
            key={id}
            offer={offer(id, { bookingUntil: "2026-12-23" })}
          />
        ))}
      </>
    );
    await near();
    vi.setSystemTime(new Date("2026-12-24T00:01:00Z"));
    await act(async () => {
      first.resolve(result());
      second.resolve(result());
    });
    expect(remote.attachment).toHaveBeenCalledTimes(2);
    expect(createUrl).not.toHaveBeenCalled();
  });

  it("ignores old-actor responses and only displays the fresh actor's uncached preview", async () => {
    const old = deferred();
    const fresh = deferred();
    remote.attachment
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(fresh.promise);
    const child = <OfferImage offer={offer()} />;
    await render(child);
    await near();
    remote.user = human(82);
    await render(child);
    await near();
    await act(async () => old.resolve(result()));
    expect(createUrl).not.toHaveBeenCalled();
    await act(async () => fresh.resolve(result()));
    expect(images()).toHaveLength(1);
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(remote.attachment).toHaveBeenCalledTimes(2);
  });

  it.each(["actor", "logout", "auth-loading", "auth-error"])(
    "immediately removes a loaded image on %s and does not reuse a private URL",
    async change => {
      const child = <OfferImage offer={offer()} />;
      await render(child);
      await near();
      expect(images()).toHaveLength(1);
      if (change === "actor") remote.user = human(82);
      if (change === "logout") remote.user = null;
      if (change === "auth-loading") remote.loading = true;
      if (change === "auth-error") remote.error = new Error("Auth unavailable");
      await render(child);
      expect(images()).toHaveLength(0);
      expect(revokeUrl).toHaveBeenCalledWith("blob:protected-preview-1");
      expect(remote.attachment).toHaveBeenCalledTimes(1);
    }
  );

  it("guards the render before layout effects and revokes a loaded URL on lock", async () => {
    let seenAtLayout: string | null | undefined;
    function Probe({ locked }: { locked: boolean }) {
      useLayoutEffect(() => {
        if (locked)
          seenAtLayout = host.querySelector("img")?.getAttribute("src") ?? null;
      }, [locked]);
      return null;
    }
    const child = (locked: boolean) => (
      <>
        <OfferImage offer={offer()} />
        <Probe locked={locked} />
      </>
    );
    await render(child(false));
    await near();
    expect(images()).toHaveLength(1);
    await render(child(true), true);
    expect(seenAtLayout).toBeNull();
    expect(images()).toHaveLength(0);
    expect(revokeUrl).toHaveBeenCalledWith("blob:protected-preview-1");
    await render(child(false));
    expect(images()).toHaveLength(0);
    await near();
    expect(images()[0].getAttribute("src")).toBe("blob:protected-preview-2");
    expect(remote.attachment).toHaveBeenCalledTimes(2);
  });

  it("supports resource-only staff but revokes and stops on resource permission loss", async () => {
    const child = <OfferImage offer={offer()} />;
    await render(child, false, staff());
    await near();
    expect(images()).toHaveLength(1);
    await render(child, false, staff(false));
    expect(images()).toHaveLength(0);
    expect(revokeUrl).toHaveBeenCalledWith("blob:protected-preview-1");
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(1);
  });

  it("ignores late resource-revoked previews and cancels queued resource reads", async () => {
    const first = deferred();
    const second = deferred();
    remote.attachment
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const child = (
      <>
        {[1, 2, 3].map(id => (
          <OfferImage key={id} offer={offer(id)} />
        ))}
      </>
    );
    await render(child, false, staff());
    await near();
    await render(child, false, staff(false));
    await act(async () => {
      first.resolve(result());
      second.resolve(result());
    });
    expect(remote.attachment).toHaveBeenCalledTimes(2);
    expect(createUrl).not.toHaveBeenCalled();
  });

  it.each(["metadata", "offer", "supplier", "expiry", "status", "title"])(
    "removes the old image immediately on %s changes",
    async change => {
      const saved = offer();
      await render(<OfferImage offer={saved} />);
      await near();
      expect(images()).toHaveLength(1);
      const changed =
        change === "metadata"
          ? { ...saved, attachments: [] }
          : change === "offer"
            ? offer(2)
            : change === "supplier"
              ? { ...saved, supplierId: 921 }
              : change === "expiry"
                ? { ...saved, bookingUntil: "2026-12-22" }
                : change === "status"
                  ? { ...saved, status: "archived" as const }
                  : { ...saved, title: "Changed saved title" };
      await render(<OfferImage offer={changed} />);
      expect(images()).toHaveLength(0);
      expect(revokeUrl).toHaveBeenCalledWith("blob:protected-preview-1");
      expect(remote.attachment).toHaveBeenCalledTimes(1);
    }
  );

  it("rejects late same-ID metadata replacement and never tries a later saved image", async () => {
    const pending = deferred();
    remote.attachment.mockReturnValueOnce(pending.promise);
    const saved = offer(1, { attachments: [file(1), file(2)] });
    await render(<OfferImage offer={saved} />);
    await near();
    const changed = { ...saved, attachments: [file(2)] };
    await render(<OfferImage offer={changed} />);
    await act(async () => pending.resolve(result()));
    expect(createUrl).not.toHaveBeenCalled();
    await near();
    expect(remote.attachment.mock.calls[1][0].attachmentId).toBe(file(2).id);
    expect(images()).toHaveLength(1);
  });

  it("aborts and ignores pending work on unmount and revokes loaded URLs", async () => {
    const first = deferred();
    const second = deferred();
    remote.attachment
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await render(
      <>
        {[1, 2, 3].map(id => (
          <OfferImage key={id} offer={offer(id)} />
        ))}
      </>
    );
    await near();
    await act(async () => first.resolve(result()));
    // Resolving the first slot starts the third read, which completes immediately.
    expect(images()).toHaveLength(2);
    await unmount();
    expect(revokeUrl).toHaveBeenCalledTimes(2);
    expect(
      remote.attachment.mock.calls.every(
        ([, options]) => options.signal.aborted
      )
    ).toBe(true);
    await act(async () => second.resolve(result()));
    expect(createUrl).toHaveBeenCalledTimes(2);
  });

  it("removes every queued job on unmount before its transport starts", async () => {
    const first = deferred();
    const second = deferred();
    remote.attachment
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await render(
      <>
        {[1, 2, 3, 4].map(id => (
          <OfferImage key={id} offer={offer(id)} />
        ))}
      </>
    );
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(2);
    await unmount();
    await act(async () => {
      first.resolve(result());
      second.resolve(result());
    });
    expect(remote.attachment).toHaveBeenCalledTimes(2);
    expect(createUrl).not.toHaveBeenCalled();
    expect(BoundaryObserver.all.every(observer => observer.disconnected)).toBe(
      true
    );
  });

  it("revokes a failed image element without leaking errors, reading originals or retrying", async () => {
    await render(
      <OfferImage offer={offer(1, { attachments: [file(1), file(2)] })} />
    );
    await near();
    await act(async () => images()[0].dispatchEvent(new Event("error")));
    expect(images()).toHaveLength(0);
    expect(revokeUrl).toHaveBeenCalledWith("blob:protected-preview-1");
    expect(host.querySelector("[role=alert]")).toBeNull();
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("error");
  });

  it("keeps a quiet fallback on denied transport without retry or fallback full read", async () => {
    remote.attachment.mockRejectedValueOnce(
      new Error("PRIVATE-TRANSPORT-ERROR")
    );
    await render(
      <OfferImage offer={offer(1, { attachments: [file(1), file(2)] })} />
    );
    await near();
    await near();
    expect(remote.attachment).toHaveBeenCalledTimes(1);
    expect(remote.attachment.mock.calls[0][0].preview).toBe(true);
    expect(host.textContent).not.toContain("PRIVATE-TRANSPORT-ERROR");
    expect(createUrl).not.toHaveBeenCalled();
    expect(images()).toHaveLength(0);
  });

  it.each([
    ["wrong MIME", () => result({ mimeType: "image/png" })],
    [
      "parameterized MIME",
      () => result({ mimeType: "image/webp; charset=binary" }),
    ],
    ["empty data", () => result({ base64: "" })],
    ["malformed base64", () => result({ base64: "%%%=" })],
    ["data URL", () => result({ base64: `data:image/webp;base64,${WEBP}` })],
    [
      "non-WebP bytes",
      () => result({ base64: btoa("this is not a valid WebP image") }),
    ],
    [
      "oversized encoded data",
      () => result({ base64: "A".repeat(Math.ceil((512 * 1024) / 3) * 4 + 4) }),
    ],
    [
      "oversized decoded data",
      () =>
        result({ base64: btoa("RIFF0000WEBP" + "x".repeat(512 * 1024 - 11)) }),
    ],
  ] as const)(
    "rejects %s before creating any URL and does not automatically retry",
    async (_name, response) => {
      remote.attachment.mockResolvedValueOnce(response());
      await render(<OfferImage offer={offer()} />);
      await near();
      await near();
      expect(createUrl).not.toHaveBeenCalled();
      expect(images()).toHaveLength(0);
      expect(remote.attachment).toHaveBeenCalledTimes(1);
    }
  );

  it("accepts a response at the exact 512 KiB byte limit", async () => {
    remote.attachment.mockResolvedValueOnce(
      result({ base64: btoa("RIFF0000WEBP" + "x".repeat(512 * 1024 - 12)) })
    );
    await render(<OfferImage offer={offer()} />);
    await near();
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(createUrl.mock.calls[0][0].size).toBe(512 * 1024);
  });

  it("uses a larger detail frame and type-based fallbacks without photos or extra actions", async () => {
    await render(
      <>
        <OfferImage
          offer={offer(1, { attachments: [], offerType: "agent_rate" })}
        />
        <OfferImage
          offer={offer(2, { attachments: [], offerType: "customer_promotion" })}
          variant="detail"
        />
      </>
    );
    expect(frames()[0].className).toContain("h-52");
    expect(frames()[1].className).toContain("h-80");
    expect(host.textContent).toContain("Agent rate");
    expect(host.textContent).toContain("Customer promotion");
    expect(host.querySelector("img, a, button")).toBeNull();
    expect(remote.attachment).not.toHaveBeenCalled();
  });
});
