// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCurrentAgreementFeeSchedule } from "@shared/agreement-fee-schedule";

const transport = vi.hoisted(() => ({
  user: null as any,
  loading: false,
  error: null as Error | null,
  fresh: vi.fn(),
  overview: vi.fn(),
  publish: vi.fn(),
  mutationOptions: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      auth: { me: { setData: vi.fn(), invalidate: vi.fn() } },
      client: {
        auth: { me: { query: transport.fresh } },
        termsFees: { getOverview: { query: transport.overview } },
      },
    }),
    auth: {
      me: {
        useQuery: () => ({
          data: transport.user,
          isLoading: transport.loading,
          error: transport.error,
          refetch: vi.fn(),
        }),
      },
      logout: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
    },
    termsFees: {
      publishFees: {
        useMutation: (options: any) => {
          transport.mutationOptions(options);
          return { mutateAsync: transport.publish };
        },
      },
    },
  },
}));
import AdminTermsFees from "@/pages/admin/AdminTermsFees";
import { FeeEditor } from "./FeeEditor";
import { useTermsFees } from "./useTermsFees";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import {
  decimalPounds,
  londonDate,
  minimumEffectiveDate,
  parsePounds,
  type FeesOverview,
  type TermsFeesOverview,
} from "./model";

const h = React.createElement;
const admin = (id = 101) => ({
  id,
  openId: `synthetic-admin-${id}`,
  role: "admin",
  isActive: true,
  readOnly: false,
});
const schedule = () =>
  JSON.parse(JSON.stringify(getCurrentAgreementFeeSchedule()));
function overview(): TermsFeesOverview {
  return {
    fees: { revision: 4, current: schedule(), publications: [] },
    activeTerms: null,
    activeContract: null,
  };
}
let container: HTMLDivElement;
let root: Root;
let data: TermsFeesOverview;
async function render(node: React.ReactNode = h(AdminTermsFees)) {
  await act(async () => {
    root.render(node);
  });
}
function button(label: string) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button")
  ).find(node => node.textContent?.trim() === label)!;
}
async function click(label: string) {
  await act(async () => {
    button(label).click();
  });
}
async function input(selector: string, value: string) {
  const element = container.querySelector<
    HTMLInputElement | HTMLTextAreaElement
  >(selector)!;
  expect(element).toBeTruthy();
  await act(async () => {
    const prototype =
      element.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function preview() {
  await input("#fee-solo-joiningFeePence", "701.09");
  await input("#fee-effective-date", "2026-12-24");
  await input("#fee-reason", "  Approved synthetic price revision  ");
  await click("Preview fee changes");
}
async function confirm() {
  await act(async () => {
    container.querySelector<HTMLInputElement>("#fee-confirm-publish")!.click();
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T23:45:00Z"));
  vi.clearAllMocks();
  document.cookie = "is_impersonating=; Max-Age=0; path=/";
  transport.user = admin();
  transport.loading = false;
  transport.error = null;
  data = overview();
  transport.fresh.mockReset().mockImplementation(async () => transport.user);
  transport.overview.mockReset().mockImplementation(async () => data);
  transport.publish.mockReset().mockImplementation(async () => ({
    fees: { ...data.fees, revision: data.fees.revision + 1 },
  }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("Terms & Fees actual mounted page and transport", () => {
  it("reads a fresh genuine admin session, shows nine exact current fees, independent references and live absence", async () => {
    await render();
    expect(transport.fresh).toHaveBeenCalledOnce();
    expect(transport.overview).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("V5, December 2026");
    expect(container.textContent).toContain(
      "No active terms signing campaign was returned"
    );
    expect(container.textContent).toContain(
      "No active short membership PDF template was returned"
    );
    expect(container.textContent).toContain("March 2026");
    expect(container.textContent).toContain("May 2026");
    expect(
      container.querySelectorAll('input[inputmode="decimal"]')
    ).toHaveLength(9);
    expect(
      container.querySelector<HTMLInputElement>("#fee-solo-joiningFeePence")!
        .value
    ).toBe("697.00");
    expect(
      container.querySelector<HTMLInputElement>(
        "#fee-trio-firstClassMonthlyPence"
      )!.value
    ).toBe("207.00");
    expect(
      container.querySelector(
        'a[href="/documents/JLT_Group_Full_Agent_Terms_V5_December_2026_APPROVED.pdf"]'
      )
    ).toBeTruthy();
    expect(
      container.querySelector('a[href="/terms?version=2026-05"]')
    ).toBeTruthy();
    expect(
      container.querySelector('a[href="/terms?version=2026-11"]')
    ).toBeTruthy();
    expect(transport.publish).not.toHaveBeenCalled();
    expect(transport.mutationOptions).toHaveBeenCalledWith({ retry: false });
  });
  it("previews all nine old/new fees without mutation, then publishes only an exact confirmed click", async () => {
    await render();
    await preview();
    expect(container.textContent).toContain("Review before publishing");
    expect(container.textContent).toContain("£701.09");
    expect(container.textContent).toContain("£697.00");
    expect(
      container.querySelectorAll(
        'section[aria-labelledby="fee-preview-title"] tbody tr'
      )
    ).toHaveLength(9);
    expect(button("Publish future fee version").disabled).toBe(true);
    expect(transport.publish).not.toHaveBeenCalled();
    await confirm();
    await click("Publish future fee version");
    expect(transport.fresh).toHaveBeenCalledTimes(2);
    expect(transport.publish).toHaveBeenCalledOnce();
    const expected = schedule().prices;
    expected[0].joiningFeePence = 70109;
    expect(transport.publish).toHaveBeenCalledWith({
      expectedRevision: 4,
      effectiveDate: "2026-12-24",
      prices: expected,
      reason: "Approved synthetic price revision",
      confirmed: true,
    });
    expect(container.textContent).toContain("Fee schedule published");
    expect(container.textContent).toContain("fee revision has changed");
  });
  it("editing after preview clears confirmation and requires a new preview", async () => {
    await render();
    await preview();
    await confirm();
    await input("#fee-duo-businessClassMonthlyPence", "145.45");
    expect(container.querySelector("#fee-confirm-publish")).toBeNull();
    expect(transport.publish).not.toHaveBeenCalled();
  });
  it("rejects zero, excess precision, huge amounts and invalid effective dates without publishing", async () => {
    await render();
    await input("#fee-effective-date", "2026-12-24");
    await input("#fee-reason", "Synthetic change");
    for (const value of ["0.00", "1.001", "1000000.00", "1e3", "1,000.00"]) {
      await input("#fee-solo-joiningFeePence", value);
      await click("Preview fee changes");
      expect(container.textContent).toContain("Enter all nine fees in pounds");
      expect(container.querySelector("#fee-confirm-publish")).toBeNull();
    }
    await input("#fee-solo-joiningFeePence", "0.01");
    await input("#fee-effective-date", "2026-12-22");
    await click("Preview fee changes");
    expect(container.textContent).toContain("Choose 23 December 2026 or later");
    expect(transport.publish).not.toHaveBeenCalled();
  });
  it("publishes independently edited Business Class and First Class amounts with unequal increases", async () => {
    await render();
    await input("#fee-duo-businessClassMonthlyPence", "132.01");
    await input("#fee-duo-firstClassMonthlyPence", "188.77");
    await input("#fee-trio-businessClassMonthlyPence", "181.05");
    await input("#fee-trio-firstClassMonthlyPence", "235.19");
    await input("#fee-effective-date", "2026-12-24");
    await input("#fee-reason", "Independent monthly prices");
    await click("Preview fee changes");
    await confirm();
    await click("Publish future fee version");
    expect(transport.publish).toHaveBeenCalledOnce();
    const payload = transport.publish.mock.calls[0][0];
    expect(payload.prices[1]).toMatchObject({
      businessClassMonthlyPence: 13201,
      firstClassMonthlyPence: 18877,
    });
    expect(payload.prices[2]).toMatchObject({
      businessClassMonthlyPence: 18105,
      firstClassMonthlyPence: 23519,
    });
  });
  it("clearly rejects a Duo or Trio fee below Solo without coupling BC and FC increases", async () => {
    await render();
    await input("#fee-effective-date", "2026-12-24");
    await input("#fee-reason", "Synthetic floor test");
    await input("#fee-duo-businessClassMonthlyPence", "86.99");
    await click("Preview fee changes");
    expect(container.textContent).toContain(
      "Duo and Trio business class monthly fees must each be at least the Solo amount"
    );
    expect(container.querySelector("#fee-confirm-publish")).toBeNull();
    expect(transport.publish).not.toHaveBeenCalled();
  });
  it("keeps the draft when a publish-click authentication read fails before submission", async () => {
    await render();
    await preview();
    await confirm();
    transport.fresh.mockRejectedValueOnce(
      new Error("Synthetic session-check failure")
    );
    await click("Publish future fee version");
    expect(transport.publish).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "No fee changes were submitted. Your draft is kept"
    );
    expect(
      container.querySelector<HTMLInputElement>("#fee-solo-joiningFeePence")!
        .value
    ).toBe("701.09");
    expect(button("Publish future fee version").disabled).toBe(true);
    await click("Refresh current status");
    expect(
      container.querySelector<HTMLInputElement>("#fee-solo-joiningFeePence")!
        .value
    ).toBe("701.09");
  });
  it("keeps read errors honest, not an empty live campaign, and requires manual refresh", async () => {
    transport.overview.mockRejectedValueOnce(
      new Error("Synthetic read failure")
    );
    await render();
    expect(container.textContent).toContain(
      "This does not mean there are no active documents"
    );
    expect(container.textContent).not.toContain(
      "No active terms signing campaign was returned"
    );
    expect(container.querySelector("#fee-effective-date")).toBeNull();
    await click("Refresh current status");
    expect(container.querySelector("#fee-effective-date")).toBeTruthy();
    expect(transport.publish).not.toHaveBeenCalled();
  });
  it("keeps a draft on refresh failure and disables publishing stale snapshots", async () => {
    await render();
    await preview();
    await confirm();
    transport.overview.mockRejectedValueOnce(new Error("Read interrupted"));
    await click("Refresh current status");
    expect(
      container.querySelector<HTMLInputElement>("#fee-solo-joiningFeePence")!
        .value
    ).toBe("701.09");
    expect(button("Publish future fee version").disabled).toBe(true);
    expect(container.textContent).toContain(
      "Last successfully checked snapshot"
    );
    expect(container.textContent).not.toContain(
      "No active terms signing campaign was returned"
    );
    expect(transport.publish).not.toHaveBeenCalled();
  });
  it("preserves failed-publication drafts, blocks retry and prompts manual refresh/reconciliation", async () => {
    await render();
    await preview();
    await confirm();
    transport.publish.mockRejectedValueOnce(
      new Error("Connection lost after possible commit")
    );
    await click("Publish future fee version");
    expect(container.textContent).toContain(
      "could not confirm whether the fee publication was saved"
    );
    expect(
      container.querySelector<HTMLInputElement>("#fee-solo-joiningFeePence")!
        .value
    ).toBe("701.09");
    expect(button("Publish future fee version").disabled).toBe(true);
    await click("Refresh and reconcile");
    expect(transport.publish).toHaveBeenCalledOnce();
    expect(container.textContent).toContain(
      "If this publication is already in history, do not publish it again"
    );
    await click("I have checked and reconciled the refreshed history");
    expect(
      container.querySelector<HTMLInputElement>("#fee-solo-joiningFeePence")!
        .value
    ).toBe("701.09");
    expect(transport.publish).toHaveBeenCalledOnce();
  });
  it("refuses a stale revision draft after manual refresh without overwriting its values", async () => {
    await render();
    await preview();
    await confirm();
    data = { ...data, fees: { ...data.fees, revision: 5 } };
    await click("Refresh current status");
    expect(container.textContent).toContain("fee revision has changed");
    expect(
      container.querySelector<HTMLInputElement>("#fee-solo-joiningFeePence")!
        .value
    ).toBe("701.09");
    expect(container.querySelector("#fee-confirm-publish")).toBeNull();
    expect(transport.publish).not.toHaveBeenCalled();
    await click("Start a new draft from refreshed fees");
    expect(
      container.querySelector<HTMLInputElement>("#fee-solo-joiningFeePence")!
        .value
    ).toBe("697.00");
  });
  it("prevents duplicate submissions while a publish response is pending", async () => {
    const waiting = deferred<{ fees: FeesOverview }>();
    transport.publish.mockReturnValueOnce(waiting.promise);
    await render();
    await preview();
    await confirm();
    await click("Publish future fee version");
    expect(button("Publishing…").disabled).toBe(true);
    await click("Publishing…");
    expect(transport.publish).toHaveBeenCalledOnce();
    await act(async () => {
      waiting.resolve({ fees: { ...data.fees, revision: 5 } });
    });
    expect(container.textContent).toContain("Fee schedule published");
  });
  it("cleans visible drafts on lock and ignores late publish success after ownership changes", async () => {
    const waiting = deferred<{ fees: FeesOverview }>();
    transport.publish.mockReturnValueOnce(waiting.promise);
    await render();
    await preview();
    await confirm();
    await click("Publish future fee version");
    await render(
      h(
        PortalSessionContext.Provider,
        { value: { locked: true, retainedUser: transport.user } },
        h(AdminTermsFees)
      )
    );
    expect(container.querySelector("#fee-effective-date")).toBeNull();
    expect(container.textContent).toContain(
      "current, genuine full administrator session"
    );
    await act(async () => {
      waiting.resolve({ fees: { ...data.fees, revision: 5 } });
    });
    expect(container.textContent).not.toContain("Fee schedule published");
    transport.user = admin(202);
    await render();
    expect(
      container.querySelector<HTMLInputElement>("#fee-solo-joiningFeePence")!
        .value
    ).toBe("697.00");
    expect(container.textContent).not.toContain("Fee schedule published");
  });
  it("removes drafts on a same-mount lock and ignores a pending success across unlock and new ownership", async () => {
    const waiting = deferred<{ fees: FeesOverview }>();
    transport.publish.mockReturnValueOnce(waiting.promise);
    const scoped = (locked: boolean) =>
      h(
        PortalSessionContext.Provider,
        { value: { locked, retainedUser: transport.user } },
        h(AdminTermsFees)
      );
    await render(scoped(false));
    await preview();
    await confirm();
    await click("Publish future fee version");
    await render(scoped(true));
    expect(container.querySelector("#fee-solo-joiningFeePence")).toBeNull();
    transport.user = admin(202);
    await render(scoped(false));
    expect(
      container.querySelector<HTMLInputElement>("#fee-solo-joiningFeePence")!
        .value
    ).toBe("697.00");
    await act(async () => {
      waiting.resolve({ fees: { ...data.fees, revision: 99 } });
    });
    expect(container.textContent).not.toContain("Fee schedule published");
    expect(container.textContent).not.toContain("Revision 99");
    expect(button("Preview fee changes").closest("fieldset")!.disabled).toBe(
      false
    );
  });
  it("ignores a stale in-flight overview result after the session owner changes", async () => {
    const waiting = deferred<TermsFeesOverview>();
    transport.overview.mockReturnValueOnce(waiting.promise);
    await render();
    transport.user = admin(202);
    await render();
    await act(async () => {
      waiting.resolve({
        ...overview(),
        activeTerms: {
          id: 7,
          versionLabel: "Old owner private campaign",
          sentAt: new Date("2026-12-01T12:00:00Z"),
          deadline: null,
          documentSha256: null,
        },
      });
    });
    expect(container.textContent).not.toContain("Old owner private campaign");
    expect(container.querySelector("#fee-effective-date")).toBeTruthy();
  });
  it.each([
    { readOnly: true },
    { isBot: true },
    { supportImpersonation: true },
    { impersonatedBy: 9 },
    { isActive: false },
    { mustChangePassword: true },
    { role: "agent" },
  ])(
    "denies restricted sessions %j before overview reads or mutations",
    async restriction => {
      transport.user = { ...admin(), ...restriction };
      await render();
      expect(transport.overview).not.toHaveBeenCalled();
      expect(transport.publish).not.toHaveBeenCalled();
      expect(container.querySelector("#fee-effective-date")).toBeNull();
    }
  );
  it("denies cookie impersonation and never trusts cached admin data over a fresh session", async () => {
    document.cookie = "is_impersonating=1; path=/";
    await render();
    expect(transport.overview).not.toHaveBeenCalled();
    document.cookie = "is_impersonating=; Max-Age=0; path=/";
    transport.fresh.mockResolvedValueOnce(admin(303));
    await render();
    expect(container.textContent).toContain("session could not be verified");
    expect(transport.overview).not.toHaveBeenCalled();
  });
  it("rechecks genuine ownership on publish and sends nothing when session identity changed", async () => {
    await render();
    await preview();
    await confirm();
    transport.fresh.mockResolvedValueOnce(admin(202));
    await click("Publish future fee version");
    expect(transport.publish).not.toHaveBeenCalled();
    expect(container.textContent).toContain("No fee changes were submitted");
  });
  it("shows live campaign/template separately and displays scheduled and prior publication fees", async () => {
    const publication = (version: string, effectiveFrom: string) => ({
      schedule: { ...schedule(), version },
      effectiveFrom,
      publishedAt: "2026-12-21T10:00:00Z",
      publishedById: 101,
      reason: `Synthetic ${version}`,
    });
    data = {
      ...data,
      activeTerms: {
        id: 88,
        versionLabel: "Campaign V4",
        sentAt: new Date("2026-12-01T12:00:00Z"),
        deadline: new Date("2027-01-01T00:00:00Z"),
        documentSha256: "a".repeat(64),
      },
      activeContract: {
        id: 12,
        name: "Short approved V4",
        pdfUrl: "https://example.test/short-v4.pdf",
        isActive: true,
      },
      fees: {
        ...data.fees,
        publications: [
          publication("prior", "2026-12-01T00:00:00Z"),
          publication("in-effect", "2026-12-21T00:00:00Z"),
          publication("next", "2026-12-24T00:00:00Z"),
          publication("later", "2026-12-26T00:00:00Z"),
        ],
      },
    };
    await render();
    expect(container.textContent).toContain("Campaign V4");
    expect(container.textContent).toContain("Short approved V4");
    expect(container.textContent).toContain("V5, December 2026");
    expect(
      container.querySelector('article[aria-label="next — Next scheduled"]')
    ).toBeTruthy();
    expect(
      container.querySelector('article[aria-label="prior — Prior publication"]')
    ).toBeTruthy();
    expect(
      container.querySelector('article[aria-label="in-effect — In effect"]')
    ).toBeTruthy();
    expect(
      container.querySelector('article[aria-label="later — Scheduled later"]')
    ).toBeTruthy();
    expect(
      container.querySelector<HTMLInputElement>("#fee-effective-date")!.min
    ).toBe("2026-12-27");
  });
  it("ignores a late mutation result after the hook revision freshness changes", async () => {
    let state!: ReturnType<typeof useTermsFees>;
    function Harness() {
      state = useTermsFees();
      return h("p", {}, state.notice || state.data?.fees.revision);
    }
    const waiting = deferred<{ fees: FeesOverview }>();
    transport.publish.mockReturnValueOnce(waiting.promise);
    await render(h(Harness));
    const payload = {
      expectedRevision: 4,
      effectiveDate: "2026-12-24",
      prices: schedule().prices,
      reason: "Synthetic",
      confirmed: true as const,
    };
    let task!: Promise<void>;
    await act(async () => {
      task = state.publish(payload);
    });
    data = { ...data, fees: { ...data.fees, revision: 6 } };
    await act(async () => {
      await state.refresh();
    });
    await act(async () => {
      waiting.resolve({ fees: { ...data.fees, revision: 5 } });
      await task;
    });
    expect(state.data?.fees.revision).toBe(6);
    expect(state.notice).toBeUndefined();
  });
});
describe("Exact decimal GBP and future London dates", () => {
  it("parses boundaries as exact integer pence and rejects invalid values", () => {
    expect(parsePounds("0.01")).toBe(1);
    expect(parsePounds("999999.99")).toBe(99999999);
    expect(parsePounds("701.09")).toBe(70109);
    expect(parsePounds("1.1")).toBe(110);
    expect(decimalPounds(99999999)).toBe("999999.99");
    for (const bad of ["0", "-1", "999999.999", "1000000", "NaN", " 1", ".01"])
      expect(parsePounds(bad)).toBeNull();
  });
  it("uses London rather than UTC around BST midnight and enforces monotonic published dates", () => {
    const now = new Date("2026-07-01T23:30:00Z");
    expect(londonDate(now)).toBe("2026-07-02");
    expect(minimumEffectiveDate(overview().fees, now)).toBe("2026-07-03");
    const fees = overview().fees;
    fees.publications = [
      {
        schedule: schedule(),
        effectiveFrom: "2026-07-04T23:00:00Z",
        publishedAt: "2026-07-01T10:00:00Z",
        publishedById: 101,
        reason: "Synthetic",
      },
    ];
    expect(minimumEffectiveDate(fees, now)).toBe("2026-07-06");
  });
  it("actual editor accepts exactly one penny and the maximum without mutating on preview", async () => {
    const publish = vi.fn();
    await render(
      h(FeeEditor, {
        fees: data.fees,
        owner: "synthetic",
        disabled: false,
        pending: false,
        uncertain: false,
        publish,
      })
    );
    await input("#fee-solo-joiningFeePence", "0.01");
    await input("#fee-trio-firstClassMonthlyPence", "999999.99");
    await input("#fee-effective-date", "2026-12-24");
    await input("#fee-reason", "Boundary test");
    await click("Preview fee changes");
    expect(container.textContent).toContain("£999,999.99");
    expect(container.textContent).toContain("£0.01");
    expect(publish).not.toHaveBeenCalled();
  });
});
