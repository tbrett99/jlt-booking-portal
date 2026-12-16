// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";

const mock = vi.hoisted(() => ({
  search: "", browse: {} as any, detail: null as any,
  queries: [] as { path: string; input: any; options: any }[],
  mutate: vi.fn(), invalidate: vi.fn(), navigate: vi.fn(), refetch: vi.fn(), network: vi.fn(),
}));
vi.mock("wouter", async () => {
  const React = await import("react");
  return {
    useLocation: () => ["/knowledge-base", mock.navigate],
    useSearch: () => mock.search,
    Link: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any => new Proxy({}, { get: (_, key: string) => {
    if (key === "useUtils") return () => node("utils");
    if (key === "invalidate") return mock.invalidate;
    if (key === "useQuery") return (input: any, options: any) => {
      mock.queries.push({ path, input, options });
      return path === "library.browse" ? { ...mock.browse, refetch: mock.refetch }
        : { data: mock.detail, isLoading: false, isError: false };
    };
    if (key === "useMutation") return () => ({ mutate: mock.mutate, isPending: false });
    return node(path ? `${path}.${key}` : key);
  } });
  return { trpc: node() };
});
import LibraryBrowser from "./LibraryBrowser";

let root: Root;
let container: HTMLDivElement;
const items = () => [
  { id: 7, title: "A long practical guide for booking amendments", category: "Bookings", summary: "Clear retained guidance", isFeatured: true },
  { id: 8, title: "Completed resource", category: "Sales", activity: { completedAt: "2026-12-01" } },
  { id: 9, title: "Open resource", category: "Support" },
  { id: 10, title: "Fourth matching resource", category: "Support" },
];
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", mock.network);
  mock.network.mockImplementation(() => { throw new Error("Learning presentation tests must remain offline"); });
  (window as any).happyDOM.settings.disableIframePageLoading = true;
  (window as any).happyDOM.settings.enableFileSystemHttpRequests = false;
  mock.search = ""; mock.detail = null; mock.queries = [];
  mock.browse = { data: { articles: items(), webinars: items(), categories: ["Bookings", "Sales"] }, isLoading: false, isError: false };
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  expect(mock.network).not.toHaveBeenCalled(); vi.unstubAllGlobals();
});
async function render(kind: "article" | "webinar" = "article") {
  await act(async () => root.render(React.createElement(LibraryBrowser, { kind })));
}

describe("approved learning presentation", () => {
  it.each(["article", "webinar"] as const)("keeps compact 1/2/3-column %s cards with visible search and category labels", async kind => {
    await render(kind);
    const cards = [...container.querySelectorAll<HTMLElement>('[data-slot="card"]')];
    expect(cards).toHaveLength(4);
    expect(cards[0].parentElement?.parentElement?.className).toContain("grid-cols-1");
    expect(cards[0].parentElement?.parentElement?.className).toContain("md:grid-cols-2");
    expect(cards[0].parentElement?.parentElement?.className).toContain("lg:grid-cols-3");
    expect(cards[0].className).toContain("portal-panel");
    expect(cards[0].querySelector('[data-slot="card-content"]')?.className).toContain("p-4");
    const searchLabel = container.querySelector("input")?.closest("label");
    const categoryLabel = container.querySelector("select")?.closest("label");
    expect(searchLabel?.textContent).toContain("Search resources");
    expect(categoryLabel?.textContent).toContain("Category");
    expect(searchLabel?.querySelector("span")?.className).not.toContain("sr-only");
    expect(container.querySelector("header")?.className).toContain("portal-page-header");
    expect(container.querySelector("header")?.className).not.toContain("bg-gradient");
    expect(cards[0].textContent).toContain("Featured");
    expect(cards[1].textContent).toContain("Completed");
    expect(cards[0].closest("a")?.getAttribute("href")).toBe(kind === "article" ? "/knowledge-base?article=7" : "/webinars?webinar=7");
  });

  it("retains distinct loading, failed and successfully empty browse states", async () => {
    mock.browse = { isLoading: true, isError: false }; await render();
    expect(container.querySelectorAll(".animate-pulse")).toHaveLength(6);
    mock.browse = { isLoading: false, isError: true, error: { message: "Synthetic unavailable read" } }; await render();
    expect(container.textContent).toContain("The library could not be loaded");
    expect(container.textContent).not.toContain("Nothing matches yet");
    await act(async () => [...container.querySelectorAll("button")].find(b => b.textContent === "Retry")!.click());
    expect(mock.refetch).toHaveBeenCalledTimes(1);
    mock.browse = { data: { articles: [], categories: [] }, isLoading: false, isError: false }; await render();
    expect(container.textContent).toContain("Nothing matches yet");
    expect(container.textContent).not.toContain("The library could not be loaded");
  });

  it("retains exact selected article reads, local rich-content scrolling and completion payload", async () => {
    mock.search = "?article=7";
    mock.detail = { id: 7, title: "Retained selected guide", category: "Bookings", contentHtml: "<table><tbody><tr><td>Wide retained content</td></tr></tbody></table>" };
    await render();
    expect(mock.queries.find(q => q.path === "library.article")).toEqual({ path: "library.article", input: { id: 7 }, options: { enabled: true } });
    expect(mock.queries.find(q => q.path === "library.webinar")?.options.enabled).toBe(false);
    expect(container.querySelector(".academy-lesson-content")?.className).toContain("portal-table-scroll");
    expect(mock.mutate).toHaveBeenCalledWith({ contentType: "article", contentId: 7 });
    mock.mutate.mockClear();
    await act(async () => [...container.querySelectorAll("button")].find(b => b.textContent?.includes("Mark as complete"))!.click());
    expect(mock.mutate).toHaveBeenCalledWith({ contentType: "article", contentId: 7 });
    expect(container.textContent).toContain("points are awarded once only");
  });

  it("retains a completed record without adding a completion action", async () => {
    mock.search = "?webinar=8";
    mock.detail = { id: 8, title: "Retained recording", category: "Sales", activity: { completedAt: "2026-12-01" } };
    await render("webinar");
    expect(container.textContent).toContain("Completed in your learning record");
    expect([...container.querySelectorAll("button")].some(b => b.textContent?.includes("Mark as complete"))).toBe(false);
  });

  it("preserves explicit supplier grids, bounded dialogs and local admin table scrolling", () => {
    const source = (file: string) => readFileSync(resolve(process.cwd(), "client/src/pages", file), "utf8");
    expect(source("SupplierDirectory.tsx")).toContain("sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6");
    expect(source("SupplierDirectory.tsx")).toContain("lg:w-80");
    expect(source("admin/SupplierFormDialog.tsx")).toContain("portal-form-grid");
    expect(source("admin/SupplierFormDialog.tsx")).toContain("col-span-full");
    expect(source("admin/SupplierFormDialog.tsx")).toContain("max-h-[calc(100dvh-2rem)]");
    expect(source("admin/AdminSuppliers.tsx")).toContain("portal-table-scroll");
    expect(source("admin/AdminAcademyProgressInsights.tsx")).toContain("portal-table-scroll");
    expect(source("academy/AcademyActions.tsx")).toContain("max-h-[calc(100dvh-2rem)]");
    expect(source("admin/StaffHandbookComponents.tsx")).toContain("portal-panel min-w-0 rounded-xl");
  });

  it("parses all twenty restored learning modules without syntax errors", () => {
    const files = ["SupplierDirectory.tsx", "academy/AcademyActions.tsx", "academy/AcademyCourse.tsx", "academy/AcademyHome.tsx", "admin/AdminAcademy.tsx", "admin/AdminAcademyActions.tsx", "admin/AdminAcademyProgressInsights.tsx", "admin/AdminLibrary.tsx", "admin/AdminSuppliers.tsx", "admin/StaffHandbook.tsx", "agent/PackagePricingCalculator.tsx", "library/LibraryBrowser.tsx", "admin/StaffHandbookArticle.tsx", "admin/StaffHandbookComponents.tsx", "admin/StaffHandbookExport.tsx", "admin/StaffHandbookImport.tsx", "admin/StaffHandbookLinkPicker.tsx", "admin/StaffHandbookLinkedItem.tsx", "admin/StaffHandbookRequests.tsx", "admin/SupplierFormDialog.tsx"];
    for (const file of files) {
      const ast = ts.createSourceFile(file, readFileSync(resolve(process.cwd(), "client/src/pages", file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      expect((ast as any).parseDiagnostics, file).toHaveLength(0);
    }
  });
});
