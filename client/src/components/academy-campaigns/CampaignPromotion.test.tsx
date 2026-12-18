// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { CampaignPromotion } from "./CampaignPromotion";

vi.mock("@/lib/trpc", () => {
  throw new Error("CampaignPromotion must not import trpc");
});
vi.mock("@/_core/hooks/useAuth", () => {
  throw new Error("CampaignPromotion must not import useAuth");
});

const START = Date.parse("2026-12-18T14:45:00.000Z");
const END = Date.parse("2026-12-25T14:45:00.000Z");
const network = vi.fn(() => {
  throw new Error("Campaign promotion must not make network requests");
});
let container: HTMLDivElement;
let root: Root;
let mounted: boolean;
let storageSpies: ReturnType<typeof vi.spyOn>[];
let intervalSpy: MockInstance<typeof globalThis.setInterval>;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  });
  vi.setSystemTime(START);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  network.mockClear();
  vi.stubGlobal("fetch", network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        network();
      }
    }
  );
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        network();
      }
    }
  );
  vi.spyOn(navigator, "sendBeacon").mockImplementation(network);
  storageSpies = [window.localStorage, window.sessionStorage].flatMap(storage =>
    (["getItem", "setItem", "removeItem", "clear", "key"] as const).map(
      method => vi.spyOn(storage, method)
    )
  );
  intervalSpy = vi.spyOn(globalThis, "setInterval");
  window.history.replaceState(null, "", "/dashboard");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mounted = true;
});

afterEach(() => {
  if (mounted) act(() => root.unmount());
  container.remove();
  try {
    expect(network).not.toHaveBeenCalled();
    for (const spy of storageSpies) expect(spy).not.toHaveBeenCalled();
    expect(intervalSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

function render(element: React.ReactNode) {
  act(() => root.render(element));
}
function advance(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}
function promotion() {
  return container.querySelector<HTMLElement>(
    '[data-testid="campaign-promotion"]'
  );
}
function expectCallout(placement: "dashboard" | "actions") {
  const section = promotion()!;
  expect(section).toBeTruthy();
  expect(section.tagName).toBe("SECTION");
  expect(section.getAttribute("aria-label")).toBe(
    placement === "dashboard"
      ? "Academy campaign launch"
      : "Explore Academy campaigns"
  );
  const heading = section.querySelector("h1, h2, h3")!;
  expect(heading?.textContent).toBe(
    placement === "dashboard"
      ? "Academy campaigns are here"
      : "Turn your goals into action"
  );
  expect(heading.className).toMatch(
    /(?:^|\s)(?:\w+:)*text-(?:xl|2xl|3xl|4xl)(?:\s|$)/
  );
  expect(heading.className).toMatch(/font-(?:semibold|bold)/);
  const copy = section.textContent!;
  expect(copy).toMatch(/choose\b[^.!?]*\bcampaign/i);
  expect(copy).toMatch(/\bjoin\b/i);
  expect(copy).toMatch(/campaign\s+(?:Momentum\s+)?points/i);
  expect(copy).toMatch(/leaderboard/i);
  const links = section.querySelectorAll<HTMLAnchorElement>("a");
  expect(links).toHaveLength(1);
  const link = links[0];
  expect(link.getAttribute("href")).toBe("/academy/campaigns");
  expect(link.getAttribute("aria-label") ?? link.textContent?.trim()).toBe(
    placement === "dashboard" ? "Explore campaigns" : "View campaigns & opt in"
  );
  expect(link.classList.contains("min-h-12")).toBe(true);
  expect(link.getAttribute("aria-disabled")).not.toBe("true");
  expect(link.tabIndex).toBeGreaterThanOrEqual(0);
  expect(section.querySelector("button, form")).toBeNull();
  return { section, link };
}

describe("CampaignPromotion launch window", () => {
  it.each([
    ["before launch", START - 1, false, 1],
    ["inclusive start", START, true, 1],
    ["during launch", START + 1, true, 1],
    ["last launch millisecond", END - 1, true, 1],
    ["exclusive end", END, false, 0],
    ["after launch", END + 1, false, 0],
  ] as const)("dashboard at %s", (_label, now, visible, timers) => {
    vi.setSystemTime(now);
    const dateNow = vi.spyOn(Date, "now");
    render(<CampaignPromotion placement="dashboard" />);
    expect(Boolean(promotion())).toBe(visible);
    expect(dateNow).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(timers);
    if (!visible) expect(container.textContent).toBe("");
  });

  it("opens at launch and expires after seven days while the same page stays mounted", () => {
    vi.setSystemTime(START - 1_000);
    render(<CampaignPromotion placement="dashboard" />);
    expect(promotion()).toBeNull();
    expect(vi.getTimerCount()).toBe(1);
    advance(999);
    expect(promotion()).toBeNull();
    expect(vi.getTimerCount()).toBe(1);
    advance(1);
    expectCallout("dashboard");
    expect(vi.getTimerCount()).toBe(1);
    advance(END - START - 1);
    expect(promotion()).not.toBeNull();
    expect(vi.getTimerCount()).toBe(1);
    advance(1);
    expect(promotion()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    advance(86_400_000);
    expect(promotion()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([START - 1, END + 1])(
    "actions stay visible at %s without boundary timers",
    now => {
      vi.setSystemTime(now);
      render(<CampaignPromotion placement="actions" />);
      expectCallout("actions");
      expect(vi.getTimerCount()).toBe(0);
      advance(END - START + 2);
      expectCallout("actions");
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it("defaults to the permanent actions callout even after the launch window", () => {
    vi.setSystemTime(END + 1);
    render(<CampaignPromotion />);
    expectCallout("actions");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("CampaignPromotion presentation and navigation", () => {
  it.each(["dashboard", "actions"] as const)(
    "renders a prominent accessible %s section without providers",
    placement => {
      render(<CampaignPromotion placement={placement} />);
      expectCallout(placement);
      expect(
        container.querySelectorAll('[data-testid="campaign-promotion"]')
      ).toHaveLength(1);
    }
  );

  it("uses dark and pale teal callouts with responsive layout and no duplicate IDs", () => {
    render(
      <>
        <CampaignPromotion placement="dashboard" />
        <CampaignPromotion placement="actions" />
        <CampaignPromotion placement="actions" />
      </>
    );
    const sections = Array.from(
      container.querySelectorAll<HTMLElement>(
        '[data-testid="campaign-promotion"]'
      )
    );
    expect(sections).toHaveLength(3);
    expect(sections[0].style.background).not.toBe(sections[1].style.background);
    expect(sections[0].style.background).toMatch(
      /#174f4b|rgb\(23,\s*79,\s*75\)/i
    );
    expect(sections[1].style.background).toMatch(
      /#dcf2ee|rgb\(220,\s*242,\s*238\)/i
    );
    expect(sections[0].style.color).toMatch(
      /^(?:#ffffff|rgb\(255,\s*255,\s*255\))$/i
    );
    expect(sections[1].style.color).not.toBe(sections[0].style.color);
    for (const section of sections) {
      const classes = [
        section,
        ...Array.from(section.querySelectorAll<HTMLElement>("[class]")),
      ]
        .map(node => node.getAttribute("class"))
        .join(" ");
      expect(classes).toMatch(/(?:sm|md|lg):/);
      expect(section.classList.contains("min-w-0")).toBe(true);
      expect(section.querySelector("a")?.classList.contains("min-h-12")).toBe(
        true
      );
    }
    const ids = Array.from(container.querySelectorAll("[id]")).map(
      node => node.id
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(["dashboard", "actions"] as const)(
    "%s link navigates only to the campaigns page, never joins",
    placement => {
      render(<CampaignPromotion placement={placement} />);
      const { link } = expectCallout(placement);
      act(() => link.click());
      expect(window.location.pathname).toBe("/academy/campaigns");
      expect(window.location.search).toBe("");
      expect(window.location.hash).toBe("");
      expect(network).not.toHaveBeenCalled();
      expectCallout(placement);
    }
  );
});

describe("CampaignPromotion timer lifecycle", () => {
  it.each([START - 1_000, START + 1_000])(
    "cleans up its one outstanding boundary timer on unmount at %s",
    now => {
      vi.setSystemTime(now);
      render(<CampaignPromotion placement="dashboard" />);
      expect(vi.getTimerCount()).toBe(1);
      act(() => root.unmount());
      mounted = false;
      expect(vi.getTimerCount()).toBe(0);
      advance(END - now + 1);
      expect(container.innerHTML).toBe("");
    }
  );

  it("cleans up on placement changes and uses the current clock when dashboard returns", () => {
    render(<CampaignPromotion placement="dashboard" />);
    expect(vi.getTimerCount()).toBe(1);
    render(<CampaignPromotion placement="actions" />);
    expectCallout("actions");
    expect(vi.getTimerCount()).toBe(0);
    advance(END - START + 1);
    expectCallout("actions");
    render(<CampaignPromotion placement="dashboard" />);
    expect(promotion()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("schedules a boundary when changing from actions to dashboard before launch", () => {
    vi.setSystemTime(START - 1_000);
    render(<CampaignPromotion placement="actions" />);
    expect(vi.getTimerCount()).toBe(0);
    render(<CampaignPromotion placement="dashboard" />);
    expect(promotion()).toBeNull();
    expect(vi.getTimerCount()).toBe(1);
    advance(1_000);
    expectCallout("dashboard");
    expect(vi.getTimerCount()).toBe(1);
  });

  it("StrictMode leaves only one live timer, updates both boundaries, and cleans up", () => {
    vi.setSystemTime(START - 1);
    render(
      <React.StrictMode>
        <CampaignPromotion placement="dashboard" />
      </React.StrictMode>
    );
    expect(promotion()).toBeNull();
    expect(vi.getTimerCount()).toBe(1);
    advance(1);
    expectCallout("dashboard");
    expect(vi.getTimerCount()).toBe(1);
    advance(END - START);
    expect(promotion()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    act(() => root.unmount());
    mounted = false;
    expect(vi.getTimerCount()).toBe(0);
  });
});
