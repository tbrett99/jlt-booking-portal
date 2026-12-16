// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PortalMetric, PortalMetricGrid, PortalPageHero, PortalSection, PortalWorkspace } from "./PortalPage";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("renders one page title and keeps real supplied actions interactive", async () => {
  const action = vi.fn();
  await act(async () => root.render(<PortalPageHero eyebrow="Your workspace" title="My bookings" description="Existing saved files" actions={<button onClick={action}>Open file</button>}><p>Retained notice</p></PortalPageHero>));
  expect(host.querySelectorAll("h1")).toHaveLength(1);
  expect(host.querySelector("h1")?.textContent).toBe("My bookings");
  expect(host.textContent).toContain("Retained notice");
  await act(async () => host.querySelector("button")!.click());
  expect(action).toHaveBeenCalledTimes(1);
});

it("keeps main work before contextual actions in the document and emits no empty rail", async () => {
  await act(async () => root.render(<PortalWorkspace main={<p>Saved file</p>} aside={<button>Existing action</button>} asideLabel="Booking context" />));
  expect(host.querySelector(".portal-v2-workspace")?.firstElementChild?.textContent).toBe("Saved file");
  expect(host.querySelector("aside")?.getAttribute("aria-label")).toBe("Booking context");
  await act(async () => root.render(<PortalWorkspace main={<p>Only content</p>} />));
  expect(host.querySelector("aside")).toBeNull();
});

it("preserves explicit zero separately from supplied unavailable presentation without calculating figures", async () => {
  await act(async () => root.render(<PortalMetricGrid><PortalMetric label="Recorded" value={0} detail="Explicit zero" /><PortalMetric label="Unknown" value="Unavailable" /></PortalMetricGrid>));
  expect(Array.from(host.querySelectorAll("strong")).map(x => x.textContent)).toEqual(["0", "Unavailable"]);
});

it("retains section content, title and contextual controls without copying or replacing them", async () => {
  const update = vi.fn();
  await act(async () => root.render(<PortalSection title="Existing details" description="Saved data" id="details" actions={<button onClick={update}>Review</button>}><input aria-label="Existing field" defaultValue="Retained draft" /></PortalSection>));
  expect(host.querySelector("h2")?.textContent).toBe("Existing details");
  expect(host.querySelectorAll("input")).toHaveLength(1);
  expect(host.querySelector("input")?.value).toBe("Retained draft");
  await act(async () => host.querySelector("button")!.click());
  expect(update).toHaveBeenCalledTimes(1);
});
