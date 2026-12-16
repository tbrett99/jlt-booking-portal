// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ data: {} as Record<string, any>, network: vi.fn(), mutate: vi.fn(), invalidate: vi.fn(), navigate: vi.fn(), search: "" }));
vi.mock("wouter", () => ({ useLocation: () => ["/knowledge-base", mock.navigate], useSearch: () => mock.search,
  Link: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a> }));
vi.mock("@/contexts/ViewModeContext", () => ({ useViewMode: () => ({ isAgentView: false }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any => new Proxy({}, { get: (_, key: string) => {
    if (key === "useUtils") return () => node("utils");
    if (key === "invalidate") return mock.invalidate;
    if (key === "useQuery") return () => ({ data: mock.data[path], isLoading: false, isError: false, refetch: vi.fn() });
    if (key === "useMutation") return () => ({ mutate: mock.mutate, mutateAsync: mock.mutate, isPending: false });
    return node(path ? `${path}.${key}` : key);
  }});
  return { trpc: node() };
});
import LibraryBrowser from "./LibraryBrowser";
import AcademyHome from "../academy/AcademyHome";
import AcademyActions from "../academy/AcademyActions";
import PackagePricingCalculator from "../agent/PackagePricingCalculator";

let root: Root, container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", mock.network); mock.network.mockImplementation(() => { throw new Error("Layout tests are offline"); });
  (window as any).happyDOM.settings.disableIframePageLoading = true;
  mock.data = {}; mock.search = "";
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); expect(mock.network).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });
async function render(element: React.ReactNode) { await act(async () => root.render(element)); }
function before(first: Element, second: Element) { expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0); }
async function enter(selector: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(selector)!; expect(input).toBeTruthy();
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}

describe("learning workspace composition", () => {
  it("integrates search, category and all compact results in one browse section", async () => {
    mock.data["library.browse"] = { articles: Array.from({ length: 5 }, (_, index) => ({ id: index + 1, title: `Guide ${index + 1}`, category: "Bookings" })), categories: ["Bookings"] };
    await render(<LibraryBrowser kind="article" />);
    const input = container.querySelector("input")!, category = container.querySelector("select")!;
    const browse = input.closest("section")!;
    expect(browse.contains(category)).toBe(true);
    expect(browse.querySelectorAll('a[href^="/knowledge-base?article="]')).toHaveLength(5);
    before(category, browse.querySelector('a[href="/knowledge-base?article=1"]')!);
    await enter("input", "amendment"); expect(container.querySelector("input")!.value).toBe("amendment");
    expect(container.querySelectorAll("h1")).toHaveLength(1);
  });
  it("keeps reading primary with downloads and completion together in context", async () => {
    mock.search = "?article=3";
    mock.data["library.article"] = { id: 3, title: "Booking changes", category: "Bookings", contentHtml: "<p>Operational guidance</p>", resources: [{ id: 8, title: "Checklist", fileUrl: "https://example.test/checklist.pdf" }] };
    await render(<LibraryBrowser kind="article" />);
    const content = container.querySelector('[aria-label="Resource content"]')!, rail = container.querySelector("aside")!;
    expect(content.textContent).toContain("Operational guidance"); expect(content.querySelector("button")).toBeNull();
    expect(rail.querySelector('a[href="https://example.test/checklist.pdf"]')).toBeTruthy();
    const complete = Array.from(rail.querySelectorAll("button")).find(button => button.textContent?.includes("Mark as complete"))!;
    before(content, rail); await act(async () => complete.click());
    expect(mock.mutate).toHaveBeenCalledWith({ contentType: "article", contentId: 3 });
  });
  it("places assigned courses in the working area and actions/live sessions/record in context", async () => {
    const enrolment = (id: number, status: string) => ({ id, status, course: { id: 10 + id, title: `Course ${id}` }, progress: { completedRequiredLessons: 1, requiredLessons: 4, percentage: 25 }, nextLesson: { title: "Next lesson" } });
    mock.data["academy.agent.home"] = { hasAccess: true, enrolments: [enrolment(1, "in_progress"), enrolment(2, "completed")], upcomingSessions: [] };
    mock.data["agentDevelopment.actions.mine"] = [{ assignment: { status: "assigned" } }];
    await render(<AcademyHome />);
    const main = container.querySelector('[aria-label="Your learning pathway"]')!, rail = container.querySelector('[aria-label="Learning actions and record"]')!;
    expect(main.querySelector('a[href="/academy/course/1"]')).toBeTruthy();
    expect(rail.querySelector('a[href="/academy/actions"]')).toBeTruthy();
    expect(rail.querySelector('a[href="/academy/course/2"]')).toBeTruthy();
    expect(rail.textContent).toContain("Upcoming sessions"); before(main, rail);
  });
  it("retains current-action modal and separates completed history without duplicating forms", async () => {
    const item = (id: number, status: string) => ({ assignment: { id, status }, plan: { title: `Action ${id}`, instructions: "Complete the requested evidence", requiresNote: true } });
    mock.data["agentDevelopment.actions.mine"] = [item(1, "assigned"), item(2, "completed")];
    await render(<AcademyActions />);
    const main = container.querySelector('[aria-label="Current Academy actions"]')!, rail = container.querySelector('[aria-label="Completed Academy action record"]')!;
    expect(main.textContent).toContain("Action 1"); expect(rail.textContent).toContain("Action 2"); before(main, rail);
    await act(async () => Array.from(main.querySelectorAll("button")).find(button => button.textContent === "Complete action")!.click());
    expect(container.querySelectorAll("textarea")).toHaveLength(1);
    expect(container.textContent).toContain("Completion notes (required)");
  });
  it("starts with supplier inputs and keeps material VAT and fee guidance visible alongside the calculation", async () => {
    await render(<PackagePricingCalculator />);
    const main = container.querySelector('[aria-label="Package pricing working area"]')!, rail = container.querySelector('[aria-label="VAT and fee guidance"]')!;
    expect(main.querySelector("#gross")).toBeTruthy(); expect(main.querySelector("#tui-commission-warning")).toBeTruthy(); before(main, rail);
    expect(rail.textContent).toContain("HMRC requires 20% VAT"); expect(rail.querySelectorAll("a")).toHaveLength(2);
    await enter("#gross", "2500"); await enter("#rate", "11"); await enter("#charge", "2400");
    expect(main.textContent).toContain("£2,300.20"); expect(main.textContent).toContain("10.60% mark-up");
  });
});
