// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: { id: 7, role: "admin" } as { id: number; role: string } | null,
  authLoading: false,
  authError: null as unknown,
  locked: false,
  route: "/admin/bookings/101",
  list: vi.fn(),
  refetch: vi.fn(),
  download: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mocks.user,
    loading: mocks.authLoading,
    error: mocks.authError,
  }),
}));
vi.mock("@/contexts/PortalSessionContext", () => ({
  usePortalSessionLock: () => ({ locked: mocks.locked }),
}));
vi.mock("wouter", () => ({ useLocation: () => [mocks.route, vi.fn()] }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        remittance: { downloadBookingCopy: { query: mocks.download } },
      },
    }),
    remittance: { getBookingCopies: { useQuery: mocks.list } },
  },
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.success, error: mocks.error },
}));

import { BookingRemittanceCopies } from "./BookingRemittanceCopies";

type Entry = {
  id: number;
  batchName: string;
  weekOf: Date;
  ptsRef: string;
  clientName: string;
  agentName: string | null;
  remit80: string | null;
  currency: string | null;
  pushedToAgent: boolean;
  pushedAt: Date | null;
};
const newest: Entry = {
  id: 90,
  batchName: "December remittance",
  weekOf: new Date("2026-12-21T00:00:00Z"),
  ptsRef: "000120/ABC",
  clientName: "Saved client",
  agentName: "Original recorded agent",
  remit80: "123.4500",
  currency: "EUR",
  pushedToAgent: true,
  pushedAt: new Date("2026-12-23T12:00:00Z"),
};
const older: Entry = {
  ...newest,
  id: 70,
  batchName: "Earlier remittance",
  ptsRef: "000099/Z",
  remit80: "0.00",
  pushedToAgent: false,
  pushedAt: null,
};
const pdf = {
  fileName: "booking-101-remittance-90.pdf",
  pdfBase64: btoa("%PDF-1.7\nsynthetic booking copy\n%%EOF"),
};
function result(overrides: Record<string, unknown> = {}) {
  return {
    data: { items: [newest], nextCursor: null },
    isError: false,
    isLoading: false,
    isFetching: false,
    isPlaceholderData: false,
    isFetchedAfterMount: true,
    refetch: mocks.refetch,
    ...overrides,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
let root: Root;
let container: HTMLDivElement;
let bookingId: number;
let createUrl: ReturnType<typeof vi.spyOn>;
let revokeUrl: ReturnType<typeof vi.spyOn>;
let anchorClick: ReturnType<typeof vi.spyOn>;
let deliveries: Array<{
  href: string;
  name: string;
  connected: boolean;
  target: string;
}>;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const text = () => container.textContent ?? "";
function buttons(label = "Download PDF") {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    button => button.textContent?.trim() === label
  );
}
function button(label: string) {
  const found = buttons(label)[0];
  expect(found, `button: ${label}`).toBeTruthy();
  return found;
}
async function render(id = bookingId) {
  bookingId = id;
  await act(async () => {
    root.render(React.createElement(BookingRemittanceCopies, { bookingId }));
    await flush();
  });
}
async function click(label = "Download PDF", index = 0) {
  await act(async () => {
    buttons(label)[index].click();
    await flush();
  });
}
async function settle(
  request: ReturnType<typeof deferred<typeof pdf>>,
  failure = false
) {
  await act(async () => {
    if (failure) request.reject(new Error("private SQL credentials"));
    else request.resolve(pdf);
    await flush();
    await flush();
  });
}
function expectNoDelivery() {
  expect(createUrl).not.toHaveBeenCalled();
  expect(anchorClick).not.toHaveBeenCalled();
  expect(mocks.success).not.toHaveBeenCalled();
  expect(mocks.error).not.toHaveBeenCalled();
}

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  mocks.user = { id: 7, role: "admin" };
  mocks.authLoading = false;
  mocks.authError = null;
  mocks.locked = false;
  mocks.route = "/admin/bookings/101";
  window.history.replaceState(null, "", mocks.route);
  mocks.list.mockReturnValue(result());
  mocks.refetch.mockResolvedValue(result());
  mocks.download.mockResolvedValue(pdf);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected network request");
    })
  );
  vi.spyOn(window, "open").mockImplementation(() => {
    throw new Error("Unexpected popup");
  });
  createUrl = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:private-booking-copy");
  revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  deliveries = [];
  anchorClick = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      deliveries.push({
        href: this.href,
        name: this.download,
        connected: this.isConnected,
        target: this.target,
      });
    });
  bookingId = 101;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await flush();
  });
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  expect(window.open).not.toHaveBeenCalled();
  expect(document.querySelector('a[href^="blob:"]')).toBeNull();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("saved booking remittance availability", () => {
  it.each(["admin", "super_admin"])(
    "renders the compact financial panel for %s",
    async role => {
      mocks.user!.role = role;
      await render();
      expect(
        container
          .querySelector("#booking-remittances")
          ?.getAttribute("aria-label")
      ).toBe("Booking remittance copies");
      expect(container.querySelector("h2")?.textContent).toBe("Remittance");
      expect(text()).toContain(
        "Generated from this booking's saved remittance details."
      );
      expect(text()).toContain("December remittance");
      expect(button("Download PDF").className).toContain("h-8");
      expect(mocks.list).toHaveBeenLastCalledWith(
        { bookingId: 101 },
        expect.objectContaining({
          retry: false,
          staleTime: 0,
          gcTime: 0,
          refetchOnMount: "always",
          refetchOnWindowFocus: false,
          refetchOnReconnect: false,
          placeholderData: undefined,
        })
      );
      expect(mocks.download).not.toHaveBeenCalled();
    }
  );

  it.each(["agent", "business_staff", "unknown"])(
    "does not mount a private read for %s",
    async role => {
      mocks.user!.role = role;
      await render();
      expect(text()).toBe("");
      expect(mocks.list).not.toHaveBeenCalled();
      expectNoDelivery();
    }
  );

  it.each(["missing", "loading", "auth-error", "locked"])(
    "does not mount for %s identity",
    async state => {
      if (state === "missing") mocks.user = null;
      if (state === "loading") mocks.authLoading = true;
      if (state === "auth-error") mocks.authError = new Error("auth failed");
      if (state === "locked") mocks.locked = true;
      await render();
      expect(text()).toBe("");
      expect(mocks.list).not.toHaveBeenCalled();
    }
  );

  it.each([0, -1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "never reads invalid booking ID %s",
    async id => {
      await render(id);
      expect(text()).toBe("");
      expect(mocks.list).not.toHaveBeenCalled();
    }
  );

  it("distinguishes a verified empty result from unavailable data", async () => {
    mocks.list.mockReturnValue(
      result({ data: { items: [], nextCursor: null } })
    );
    await render();
    expect(text()).toContain("No remittance available for this booking.");
    expect(buttons()).toHaveLength(0);
    mocks.list.mockReturnValue(result({ data: undefined }));
    await render();
    expect(text()).toContain("Loading remittances…");
    expect(text()).not.toContain("No remittance available");
  });

  it.each([
    { isLoading: true },
    { isFetching: true },
    { isPlaceholderData: true },
    { isFetchedAfterMount: false },
  ])(
    "hides cached entries/downloads while a fresh read is pending: %j",
    async state => {
      mocks.list.mockReturnValue(result(state));
      await render();
      expect(container.querySelector('[role="status"]')?.textContent).toContain(
        "Loading remittances…"
      );
      expect(text()).not.toContain("December remittance");
      expect(text()).not.toContain("No remittance available");
      expect(buttons()).toHaveLength(0);
      expectNoDelivery();
    }
  );

  it("hides cached data on errors, uses safe wording, and allows explicit retry", async () => {
    mocks.list.mockReturnValue(
      result({ isError: true, error: new Error("private SQL password=secret") })
    );
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Unable to load remittances for this booking"
    );
    expect(text()).not.toContain("No remittance available");
    expect(text()).not.toContain("password=secret");
    expect(text()).not.toContain("December remittance");
    expect(buttons()).toHaveLength(0);
    await click("Retry remittances");
    expect(mocks.refetch).toHaveBeenCalledOnce();
    expect(mocks.download).not.toHaveBeenCalled();
    mocks.list.mockReturnValue(result());
    await render();
    expect(buttons()).toHaveLength(1);
  });

  it("keeps read errors distinct during retry and handles rejected refetch safely", async () => {
    mocks.list.mockReturnValue(result({ isError: true, isFetching: true }));
    await render();
    expect(button("Retry remittances").disabled).toBe(true);
    expect(text()).not.toContain("Loading remittances…");
    mocks.list.mockReturnValue(result({ isError: true }));
    mocks.refetch.mockRejectedValue(new Error("private retry failed"));
    await render();
    await click("Retry remittances");
    expect(mocks.refetch).toHaveBeenCalledOnce();
    expect(text()).not.toContain("private retry failed");
  });

  it("preserves distinct saved entries, references, recorded shares, and publication states", async () => {
    const missing: Entry = {
      ...older,
      id: 60,
      batchName: "Missing share",
      remit80: null,
      agentName: null,
      currency: null,
    };
    mocks.list.mockReturnValue(
      result({ data: { items: [newest, older, missing], nextCursor: null } })
    );
    await render();
    const rows = [...container.querySelectorAll("li")];
      expect(rows).toHaveLength(3);
      expect(rows[0].textContent).toContain("000120/ABC");
      expect(rows[0].textContent).toContain("Recorded agent share123.4500");
      expect(rows[0].textContent).not.toMatch(/GBP|£/);
      expect(rows[0].textContent).toContain("Original recorded agent");
      expect(rows[0].textContent).toContain("Source currencyEUR");
      expect(rows[0].textContent).toContain("Recorded agent share");
      expect(rows[0].textContent).toContain("21 Dec 2026");
      expect(rows[0].textContent).toContain("Pushed to agents23 Dec 2026");
      expect(rows[1].textContent).toContain("Recorded agent share0.00");
      expect(rows[1].textContent).not.toMatch(/GBP|£/);
      expect(rows[1].textContent).toContain("Not yet pushed");
      expect(rows[1].textContent).not.toContain("23 Dec 2026");
      expect(rows[2].textContent).toContain(
        "Recorded agent shareNot recorded"
      );
      expect(rows[2].textContent).toContain("Source currencyNot recorded");
      expect(rows[2].textContent).not.toMatch(/GBP|£/);
      expect(buttons()).toHaveLength(3);
      expect(text()).not.toMatch(/original (PTS|file|CSV)|Commission paid|80%/i);
  });

  it("preserves exact shares and zero, adding pounds only for explicit GBP without inferring currency", async () => {
    const entries = [
      { ...newest, id: 90, currency: "GBP", remit80: "123.4500" },
      { ...newest, id: 89, currency: "GBP", remit80: "0" },
      { ...newest, id: 88, currency: "EUR", remit80: "0" },
      { ...newest, id: 87, currency: null, remit80: "0" },
      { ...newest, id: 86, currency: null, remit80: "123.4500" },
      { ...newest, id: 85, currency: "gbp", remit80: "123.4500" },
      { ...newest, id: 84, currency: "", remit80: "123.4500" },
    ];
    mocks.list.mockReturnValue(
      result({ data: { items: entries, nextCursor: null } })
    );
    await render();
    const rows = [...container.querySelectorAll("li")];
    expect(rows).toHaveLength(entries.length);
    entries.forEach((entry, index) => {
      const row = rows[index];
      const fields = [...row.querySelectorAll("dt")];
      const share = fields.find(field => field.textContent === "Recorded agent share")?.nextElementSibling;
      const currency = fields.find(field => field.textContent === "Source currency")?.nextElementSibling;
      expect(share?.textContent).toBe(entry.currency === "GBP" ? `£${entry.remit80}` : entry.remit80);
      expect(currency?.textContent).toBe(entry.currency ?? "Not recorded");
      expect(row.textContent).not.toContain("Recorded agent share (GBP)");
      if (entry.currency !== "GBP") expect(row.textContent).not.toMatch(/GBP|£/);
    });
  });
});

describe("bounded booking remittance paging", () => {
  it("replaces pages with exact cursors and returns explicitly to newest", async () => {
    mocks.list.mockImplementation((input: { cursor?: number }) =>
      result({
        data:
          input.cursor === 80
            ? { items: [older], nextCursor: 70 }
            : input.cursor === 70
              ? {
                  items: [{ ...older, id: 50, batchName: "Oldest remittance" }],
                  nextCursor: null,
                }
              : { items: [newest], nextCursor: 80 },
      })
    );
    await render();
    expect(buttons("Newest remittances")).toHaveLength(0);
    await click("Older remittances");
    expect(mocks.list).toHaveBeenLastCalledWith(
      { bookingId: 101, cursor: 80 },
      expect.any(Object)
    );
    expect(text()).toContain("Earlier remittance");
    expect(text()).not.toContain("December remittance");
    await click("Older remittances");
    expect(mocks.list).toHaveBeenLastCalledWith(
      { bookingId: 101, cursor: 70 },
      expect.any(Object)
    );
    expect(text()).toContain("Oldest remittance");
    expect(buttons("Older remittances")).toHaveLength(0);
    await click("Newest remittances");
    expect(mocks.list).toHaveBeenLastCalledWith(
      { bookingId: 101 },
      expect.any(Object)
    );
    expect(text()).toContain("December remittance");
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it("shows loading/error rather than previous-page data and retries the current page", async () => {
    let state = "loading";
    mocks.list.mockImplementation((input: { cursor?: number }) =>
      input.cursor === 80
        ? result(
            state === "loading"
              ? { isLoading: true, isPlaceholderData: true }
              : state === "error"
                ? { isError: true }
                : { data: { items: [older], nextCursor: null } }
          )
        : result({ data: { items: [newest], nextCursor: 80 } })
    );
    await render();
    await click("Older remittances");
    expect(text()).toContain("Loading remittances…");
    expect(text()).not.toContain("December remittance");
    expect(buttons()).toHaveLength(0);
    state = "error";
    await render();
    await click("Retry remittances");
    expect(mocks.refetch).toHaveBeenCalledOnce();
    state = "ready";
    await render();
    expect(text()).toContain("Earlier remittance");
    expect(button("Newest remittances")).toBeTruthy();
  });

  it("retains newest navigation when the older page is empty", async () => {
    mocks.list.mockImplementation((input: { cursor?: number }) =>
      result({
        data: input.cursor
          ? { items: [], nextCursor: null }
          : { items: [newest], nextCursor: 80 },
      })
    );
    await render();
    await click("Older remittances");
    expect(text()).toContain("No remittance available for this booking.");
    await click("Newest remittances");
    expect(text()).toContain("December remittance");
  });

  it("resets cursors and never displays the prior booking's page after identity changes", async () => {
    mocks.list.mockImplementation(
      (input: { bookingId: number; cursor?: number }) =>
        input.bookingId === 202
          ? result({ data: undefined, isLoading: true })
          : result({ data: { items: [newest], nextCursor: 80 } })
    );
    await render();
    await click("Older remittances");
    await render(202);
    expect(mocks.list).toHaveBeenLastCalledWith(
      { bookingId: 202 },
      expect.any(Object)
    );
    expect(text()).toContain("Loading remittances…");
    expect(text()).not.toContain("December remittance");
    expect(buttons()).toHaveLength(0);
  });

  it("bounds visible entries to ten and rejects a non-descending next cursor", async () => {
    const entries = Array.from({ length: 11 }, (_, index) => ({
      ...newest,
      id: 100 - index,
    }));
    mocks.list.mockImplementation((input: { cursor?: number }) =>
      result({
        data: {
          items: entries,
          nextCursor: input.cursor === undefined ? 80 : 80,
        },
      })
    );
    await render();
    expect(container.querySelectorAll("li")).toHaveLength(10);
    await click("Older remittances");
    expect(buttons("Older remittances")).toHaveLength(0);
    expect(button("Newest remittances")).toBeTruthy();
  });
});

describe("protected PDF delivery and races", () => {
  it("downloads only the selected entry with exact IDs, PDF Blob bytes and private URL cleanup", async () => {
    mocks.list.mockReturnValue(
      result({ data: { items: [newest, older], nextCursor: null } })
    );
    await render();
    await click("Download PDF", 1);
    await act(async () => {
      await flush();
    });
    expect(mocks.download).toHaveBeenCalledOnce();
    expect(mocks.download).toHaveBeenCalledWith({ bookingId: 101, lineId: 70 });
    const blob = createUrl.mock.calls[0][0] as Blob;
    expect(blob.type).toBe("application/pdf");
    expect(await blob.text()).toBe(atob(pdf.pdfBase64));
    expect(deliveries).toEqual([
      {
        href: "blob:private-booking-copy",
        name: pdf.fileName,
        connected: true,
        target: "",
      },
    ]);
    expect(revokeUrl).toHaveBeenCalledOnce();
    expect(revokeUrl).toHaveBeenCalledWith("blob:private-booking-copy");
    expect(buttons().every(item => !item.disabled)).toBe(true);
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it("blocks duplicate same-render clicks, other entries and paging until completion", async () => {
    const request = deferred<typeof pdf>();
    mocks.download.mockReturnValue(request.promise);
    mocks.list.mockReturnValue(
      result({ data: { items: [newest, older], nextCursor: 60 } })
    );
    await render();
    const first = buttons()[0];
    const second = buttons()[1];
    await act(async () => {
      first.click();
      first.click();
      second.click();
      await flush();
    });
    expect(mocks.download).toHaveBeenCalledOnce();
    expect(button("Downloading PDF…").disabled).toBe(true);
    expect(button("Download PDF").disabled).toBe(true);
    expect(button("Older remittances").disabled).toBe(true);
    expectNoDelivery();
    await settle(request);
    expect(createUrl).toHaveBeenCalledOnce();
    expect(buttons().every(item => !item.disabled)).toBe(true);
  });

  it("shows a fixed retryable download failure without leaking server text or retrying automatically", async () => {
    mocks.download.mockRejectedValue(new Error("private SQL password=secret"));
    await render();
    await click();
    expect(text()).toContain(
      "This remittance PDF could not be downloaded. Please try Download PDF again."
    );
    expect(text()).not.toContain("password=secret");
    expect(button("Download PDF").disabled).toBe(false);
    await render();
    expect(mocks.download).toHaveBeenCalledOnce();
    expectNoDelivery();
    mocks.download.mockResolvedValue(pdf);
    await click();
    expect(mocks.download).toHaveBeenCalledTimes(2);
    expect(text()).not.toContain("could not be downloaded");
    expect(createUrl).toHaveBeenCalledOnce();
  });

  it.each(["", "%%%broken%%%", btoa("<html>not a PDF</html>")])(
    "rejects invalid PDF payload %s",
    async pdfBase64 => {
      mocks.download.mockResolvedValue({ ...pdf, pdfBase64 });
      await render();
      await click();
      expect(text()).toContain("could not be downloaded");
      expectNoDelivery();
    }
  );

  it("uses only safe download filename metadata and never an external destination", async () => {
    mocks.download.mockResolvedValue({
      ...pdf,
      fileName: "../../private\u0000copy.pdf",
    });
    await render();
    await click();
    expect(deliveries[0].name).toBe(".._.._private_copy.pdf");
    expect(deliveries[0].href).toBe("blob:private-booking-copy");
    expect(deliveries[0].target).toBe("");
  });

  it("removes and revokes a created anchor URL even if the browser download fails", async () => {
    anchorClick.mockImplementation(() => {
      throw new Error("download failed");
    });
    await render();
    await click();
    expect(text()).toContain("could not be downloaded");
    expect(revokeUrl).toHaveBeenCalledOnce();
    expect(document.querySelector('a[href^="blob:"]')).toBeNull();
  });

  it.each(["booking", "actor", "role", "route", "lock", "unmount"])(
    "suppresses pending success after %s changes, even on return",
    async change => {
      const request = deferred<typeof pdf>();
      mocks.download.mockReturnValue(request.promise);
      await render();
      await click();
      if (change === "booking") {
        await render(202);
        await render(101);
      }
      if (change === "actor") {
        mocks.user = { id: 8, role: "admin" };
        await render();
        mocks.user = { id: 7, role: "admin" };
        await render();
      }
      if (change === "role") {
        mocks.user!.role = "agent";
        await render();
        mocks.user!.role = "admin";
        await render();
      }
      if (change === "route") {
        mocks.route = "/admin/bookings/202";
        await render();
        mocks.route = "/admin/bookings/101";
        await render();
      }
      if (change === "lock") {
        mocks.locked = true;
        await render();
        mocks.locked = false;
        await render();
      }
      if (change === "unmount") {
        await act(async () => {
          root.render(null);
          await flush();
        });
      }
      await settle(request);
      expectNoDelivery();
      expect(text()).not.toContain("could not be downloaded");
    }
  );

  it("suppresses delivery when the browser route changed before a React rerender", async () => {
    const request = deferred<typeof pdf>();
    mocks.download.mockReturnValue(request.promise);
    await render();
    await click();
    window.history.replaceState(null, "", "/admin/bookings/202");
    await settle(request);
    expectNoDelivery();
  });

  it.each(["booking", "unmount"])(
    "suppresses stale errors after %s",
    async change => {
      const request = deferred<typeof pdf>();
      mocks.download.mockReturnValue(request.promise);
      await render();
      await click();
      if (change === "booking") await render(202);
      else
        await act(async () => {
          root.render(null);
          await flush();
        });
      await settle(request, true);
      expectNoDelivery();
      expect(text()).not.toContain("could not be downloaded");
    }
  );

  it.each([{ isError: true }, { isFetching: true }])(
    "suppresses pending delivery when the query becomes unavailable: %j",
    async state => {
      const request = deferred<typeof pdf>();
      mocks.download.mockReturnValue(request.promise);
      await render();
      await click();
      mocks.list.mockReturnValue(result(state));
      await render();
      expect(buttons()).toHaveLength(0);
      await settle(request);
      expectNoDelivery();
    }
  );

  it("does not let a stale completion unlock or pollute a new actor's independent download", async () => {
    const oldRequest = deferred<typeof pdf>();
    const newRequest = deferred<typeof pdf>();
    mocks.download
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(newRequest.promise);
    await render();
    await click();
    mocks.user = { id: 8, role: "admin" };
    await render();
    await click();
    await settle(oldRequest, true);
    expect(button("Downloading PDF…").disabled).toBe(true);
    expect(text()).not.toContain("could not be downloaded");
    expectNoDelivery();
    await settle(newRequest);
    expect(createUrl).toHaveBeenCalledOnce();
  });
});
