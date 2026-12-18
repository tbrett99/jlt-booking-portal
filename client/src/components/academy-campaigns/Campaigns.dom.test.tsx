import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CampaignDetail,
  CampaignSummary,
} from "@shared/academy-campaigns";

const mock = vi.hoisted(() => ({
  user: null as any,
  authLoading: false,
  authError: null as any,
  lists: [] as CampaignSummary[],
  details: {} as Record<number, CampaignDetail>,
  queryState: {} as Record<string, any>,
  handlers: {} as Record<string, (input: any) => any>,
  calls: [] as { path: string; input: any }[],
  queryCalls: [] as { path: string; input: any; options: any }[],
  mutationOptions: [] as any[],
  refetch: vi.fn(),
  network: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mock.user,
    loading: mock.authLoading,
    error: mock.authError,
  }),
}));
vi.mock("@/lib/trpc", async () => {
  const React = await import("react");
  const node = (path = ""): any =>
    new Proxy(
      {},
      {
        get: (_, key: string) => {
          if (key === "useQuery")
            return (input: any, options: any) => {
              mock.queryCalls.push({ path, input, options });
              const state = mock.queryState[path] ?? {};
              return {
                data: input?.campaignId
                  ? mock.details[input.campaignId]
                  : mock.lists,
                isLoading: false,
                isFetching: false,
                isFetchedAfterMount: true,
                error: null,
                refetch: () => mock.refetch(path, input),
                ...state,
              };
            };
          if (key === "useMutation")
            return (options: any = {}) => {
              mock.mutationOptions.push({ path, ...options });
              const [isPending, setPending] = React.useState(false);
              const mutateAsync = async (input: any) => {
                mock.calls.push({ path, input: structuredClone(input) });
                setPending(true);
                try {
                  return await mock.handlers[path]?.(input);
                } finally {
                  setPending(false);
                }
              };
              return { isPending, mutateAsync };
            };
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
  return { trpc: node() };
});
import AdminAcademyCampaigns from "@/pages/admin/AdminAcademyCampaigns";
import AcademyCampaigns from "@/pages/academy/AcademyCampaigns";
import { ViewModeProvider, useViewMode } from "@/contexts/ViewModeContext";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import { CampaignCsvImport } from "./CampaignCsvImport";
import { campaignClosed, CSV_HEADER, MAX_CSV_BYTES } from "./CampaignUI";
import { campaignLondonDate } from "@shared/academy-campaigns";

const path = (operation: string) => `academyCampaigns.${operation}`;
const calls = (operation: string) =>
  mock.calls.filter(call => call.path === path(operation));
const actor = (role = "agent", id = 9) => ({
  id,
  openId: `actor-${id}`,
  role,
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
});
function detail(
  id = 1,
  overrides: Partial<CampaignDetail> = {}
): CampaignDetail {
  return {
    id,
    title: id === 1 ? "Winter challenge" : "Spring challenge",
    description: "Build useful habits",
    startDate: "2026-01-01",
    endDate: "2030-12-31",
    status: "draft",
    actionCount: 2,
    participantCount: 2,
    joined: false,
    completedCount: 0,
    points: 0,
    myRank: null,
    actions: [
      {
        planId: 31,
        actionCode: "FIRST",
        title: "Introduce yourself",
        instructions: "Share what you learned",
        releaseDate: "2026-01-01",
        dueDate: "2030-12-20",
        momentumPoints: 10,
        awardOn: "staff_approval",
        noteRequired: true,
        linkRequired: false,
        uploadRequired: true,
        status: "review",
        released: true,
        assignmentId: 91,
      },
      {
        planId: 32,
        actionCode: "NEXT",
        title: "Plan next week",
        instructions: "Set your priorities",
        releaseDate: "2030-12-22",
        dueDate: "2030-12-31",
        momentumPoints: 5,
        awardOn: "completion",
        noteRequired: false,
        linkRequired: true,
        uploadRequired: false,
        status: null,
        released: false,
        assignmentId: null,
      },
    ],
    leaderboard: [
      {
        agentId: 9,
        agentName: "Alex Agent",
        points: 0,
        completedCount: 0,
        rank: 1,
        email: "private@example.test",
        completionNote: "PRIVATE EVIDENCE",
      } as any,
      {
        agentId: 10,
        agentName: "Sam Agent",
        points: 0,
        completedCount: 0,
        rank: 1,
      },
    ],
    ...overrides,
  };
}
function preview(canImport = true) {
  return {
    rows: [
      {
        rowNumber: 2,
        actionCode: "FIRST",
        title: "Preview action",
        releaseDate: "2026-01-01",
        dueDate: "2026-12-30",
        momentumPoints: 10,
        awardOn: "staff_approval",
        status: "new",
        duplicateStatus: "new",
        errors: [],
      },
    ],
    errors: canImport ? [] : ["Row 2: invalid date"],
    canImport,
    newCount: 1,
    skippedCount: 0,
  };
}
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: any) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
let root: Root, container: HTMLDivElement;
function PreviewMode({
  enabled = false,
  children,
}: {
  enabled?: boolean;
  children: React.ReactNode;
}) {
  const { setViewMode } = useViewMode();
  React.useEffect(() => {
    setViewMode(enabled ? "agent" : "admin");
  }, [enabled, setViewMode]);
  return children;
}
function agentPage({ preview = false, locked = false } = {}) {
  return (
    <ViewModeProvider>
      <PreviewMode enabled={preview}>
        <PortalSessionContext.Provider value={{ locked, retainedUser: null }}>
          <AcademyCampaigns />
        </PortalSessionContext.Provider>
      </PreviewMode>
    </ViewModeProvider>
  );
}
async function render(element: React.ReactNode = <AdminAcademyCampaigns />) {
  await act(async () => {
    root.render(element);
  });
}
function button(text: string) {
  const found = Array.from(
    container.querySelectorAll<HTMLButtonElement>("button")
  ).find(b => b.textContent?.trim() === text);
  expect(found, text).toBeTruthy();
  return found!;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
  });
}
async function settle(work: () => void) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
}
async function change(selector: string, value: string) {
  const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    selector
  )!;
  expect(input, selector).toBeTruthy();
  await act(async () => {
    const proto =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function chooseFile(
  name = "actions.csv",
  csv = "first file",
  size?: number,
  text?: () => Promise<string>
) {
  const file = new File([csv], name, { type: "text/csv" });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  if (text) Object.defineProperty(file, "text", { value: text });
  const input =
    container.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(input).toBeTruthy();
  await act(async () => {
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [file],
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function select(id = 1) {
  await click(`View ${mock.details[id].title}`);
}
function expectBefore(first: Element, second: Element) {
  expect(first).toBeTruthy();
  expect(second).toBeTruthy();
  expect(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
}
async function createDraft() {
  await change("#new-campaign-title", "New challenge");
  await change("#new-campaign-description", "A clear description");
  await change("#new-campaign-start", "2026-12-01");
  await change("#new-campaign-end", "2026-12-31");
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.user = actor("admin");
  mock.authLoading = false;
  mock.authError = null;
  mock.lists = [detail(), detail(2)];
  mock.details = { 1: detail(), 2: detail(2) };
  mock.queryState = {};
  mock.calls = [];
  mock.queryCalls = [];
  mock.mutationOptions = [];
  mock.refetch.mockResolvedValue({ isSuccess: true });
  mock.network.mockImplementation(() => {
    throw new Error("No network permitted");
  });
  vi.stubGlobal("fetch", mock.network);
  mock.handlers = {
    [path("save")]: () => ({ id: 3 }),
    [path("publish")]: () => ({ success: true }),
    [path("archive")]: () => ({ success: true }),
    [path("previewImport")]: () => preview(),
    [path("importCsv")]: () => ({ created: 1, skipped: 0 }),
    [path("join")]: () => ({ joined: true, createdAssignments: 2 }),
  };
  vi.spyOn(window, "confirm").mockReturnValue(true);
  document.cookie = "is_impersonating=; Max-Age=0";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(mock.network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("admin campaign DOM", () => {
  it("renders accessible form, pale-teal Portal classes, safe selection, exact CSV template and review link", async () => {
    await render();
    expect(button("Save draft").disabled).toBe(true);
    await select();
    expect(
      container.querySelector('[aria-label="Edit draft campaign"]')
    ).toBeTruthy();
    expect(container.textContent).toContain("Draft actions");
    const link = container.querySelector<HTMLAnchorElement>("a[download]")!;
    expect(decodeURIComponent(link.href.split(",").slice(1).join(","))).toBe(
      `${CSV_HEADER}\n`
    );
    expect(
      container.querySelector('a[href="/admin/academy/actions"]')
    ).toBeTruthy();
    expect(container.querySelector(".portal-page.min-w-0")).toBeTruthy();
    expect(container.querySelector(".portal-action-row.flex-col")).toBeTruthy();
    expect(
      container.querySelector(
        'div[class*="lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]"]'
      )
    ).toBeTruthy();
    expect(
      mock.queryCalls
        .filter(call => call.path.startsWith("academyCampaigns."))
        .every(
          call =>
            call.options?.refetchInterval === false &&
            call.options?.refetchOnWindowFocus === false
        )
    ).toBe(true);
  });
  it("saves once on repeated pending clicks and waits for confirmed success", async () => {
    const gate = deferred();
    mock.handlers[path("save")] = () => gate.promise;
    await render();
    await createDraft();
    await click("Save draft");
    expect(button("Saving draft…").disabled).toBe(true);
    await click("Saving draft…");
    expect(calls("save")).toHaveLength(1);
    expect(container.textContent).not.toContain("Campaign draft saved");
    expect(calls("save")[0].input).toEqual({
      title: "New challenge",
      description: "A clear description",
      startDate: "2026-12-01",
      endDate: "2026-12-31",
    });
    await settle(() => gate.resolve({ id: 3 }));
    expect(container.textContent).toContain("Campaign draft saved");
    expect(
      (container.querySelector("#new-campaign-title") as HTMLInputElement).value
    ).toBe("");
    expect(window.confirm).not.toHaveBeenCalled();
  });
  it("validates reversed dates and blocks publishing until draft changes are saved", async () => {
    await render();
    await createDraft();
    await change("#new-campaign-end", "2026-11-30");
    expect(button("Save draft").disabled).toBe(true);
    expect(container.textContent).toContain("End date must");
    await select();
    await change("#edit-campaign-1-title", "Updated challenge");
    expect(button("Publish campaign").disabled).toBe(true);
    expect(button("Preview CSV").disabled).toBe(true);
    await click("Save draft changes");
    expect(calls("save")[0].input.id).toBe(1);
  });
  it("requires action count and publication confirmation and freezes on confirmed publication", async () => {
    mock.details[1] = detail(1, { actionCount: 0, actions: [] });
    await render();
    await select();
    expect(button("Publish campaign").disabled).toBe(true);
    mock.details[1] = detail();
    await render();
    vi.mocked(window.confirm).mockReturnValue(false);
    await click("Publish campaign");
    expect(calls("publish")).toHaveLength(0);
    vi.mocked(window.confirm).mockReturnValue(true);
    const gate = deferred();
    mock.handlers[path("publish")] = () => gate.promise;
    await click("Publish campaign");
    expect(window.confirm).toHaveBeenLastCalledWith(
      expect.stringContaining(
        "Agents can choose to join; nobody will be enrolled automatically."
      )
    );
    expect(button("Publishing…").disabled).toBe(true);
    await click("Publishing…");
    expect(calls("publish")).toHaveLength(1);
    expect(container.textContent).not.toContain("publication confirmed");
    await settle(() => gate.resolve({ success: true }));
    expect(container.textContent).toContain("publication confirmed");
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(
      container.querySelector('[aria-label="Edit draft campaign"]')
    ).toBeNull();
  });
  it("archives with retained-records confirmation only and waits for response", async () => {
    const gate = deferred();
    mock.handlers[path("archive")] = () => gate.promise;
    await render();
    await select();
    await click("Archive campaign");
    expect(window.confirm).toHaveBeenLastCalledWith(
      expect.stringContaining("Existing records and points will be retained")
    );
    expect(button("Archiving…").disabled).toBe(true);
    await click("Archiving…");
    expect(calls("archive")).toHaveLength(1);
    await settle(() => gate.resolve({ success: true }));
    expect(container.textContent).toContain("archive confirmed");
    expect(container.textContent).toContain(
      "Joining and submitting are disabled"
    );
  });
  it("shows read/loading/empty states with manual refresh and removes stale detail", async () => {
    mock.queryState[path("listAdmin")] = {
      isLoading: true,
      isFetchedAfterMount: false,
    };
    await render();
    expect(container.textContent).toContain("Loading campaigns");
    mock.queryState = {};
    mock.lists = [];
    await render();
    expect(container.textContent).toContain("No campaigns yet");
    mock.lists = [detail()];
    await render();
    await select();
    mock.lists = [];
    await render();
    expect(
      container.querySelector('[aria-label="Edit draft campaign"]')
    ).toBeNull();
    mock.queryState[path("listAdmin")] = { error: new Error("Offline") };
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Offline"
    );
    await click("Refresh");
    expect(mock.refetch).toHaveBeenCalled();
  });
  it("does not echo old-account draft results into a new account", async () => {
    const gate = deferred();
    mock.handlers[path("save")] = () => gate.promise;
    await render();
    await createDraft();
    await click("Save draft");
    mock.user = actor("admin", 10);
    await render();
    await settle(() => gate.resolve({ id: 3 }));
    expect(container.textContent).not.toContain("Campaign draft saved");
    expect(
      (container.querySelector("#new-campaign-title") as HTMLInputElement).value
    ).toBe("");
    expect(button("Save draft").disabled).toBe(true);
  });
  it("clears admin selection/errors/draft on logout and refuses non-full-admin or inactive accounts", async () => {
    await render();
    await select();
    mock.user = null;
    await render();
    expect(container.textContent).toContain("own active full admin");
    expect(container.querySelector("input")).toBeNull();
    mock.user = actor("agent");
    await render();
    expect(container.querySelector('[aria-label="Campaign list"]')).toBeNull();
    mock.user = { ...actor("admin"), isActive: false };
    await render();
    expect(container.querySelector("input")).toBeNull();
  });
  it("renders backend mutation errors honestly without automatic retry", async () => {
    mock.handlers[path("publish")] = () =>
      Promise.reject(new Error("Response lost"));
    await render();
    await select();
    await click("Publish campaign");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "No automatic retry"
    );
    expect(container.textContent).not.toContain("publication confirmed");
    expect(calls("publish")).toHaveLength(1);
    expect(mock.mutationOptions.every(option => option.retry === false)).toBe(
      true
    );
  });
});

describe("CSV preview/import mounted clicks", () => {
  it("previews without confirmation then imports only the current reviewed file and consumes preview", async () => {
    await render();
    await select();
    await chooseFile();
    expect(button("Preview CSV").disabled).toBe(false);
    expect(container.textContent).not.toContain("Confirm import");
    await click("Preview CSV");
    expect(container.textContent).toContain("Row 2: FIRST");
    expect(button("Confirm import").disabled).toBe(false);
    const gate = deferred();
    mock.handlers[path("importCsv")] = () => gate.promise;
    await click("Confirm import");
    expect(container.textContent).not.toContain("Confirm import");
    expect(
      container.querySelector<HTMLInputElement>('input[type="file"]')?.disabled
    ).toBe(true);
    expect(button("Publish campaign").disabled).toBe(true);
    expect(button("Refresh").disabled).toBe(true);
    expect(container.textContent).not.toContain("Import confirmed");
    await settle(() => gate.resolve({ created: 1, skipped: 0 }));
    expect(container.textContent).toContain(
      "Import confirmed: 1 actions created"
    );
    expect(calls("importCsv")[0].input).toEqual({
      campaignId: 1,
      csvText: "first file",
    });
    expect(window.confirm).not.toHaveBeenCalled();
  });
  it("discards a pending preview when file changes and sends only the new file", async () => {
    const gate = deferred();
    mock.handlers[path("previewImport")] = () => gate.promise;
    await render();
    await select();
    await chooseFile();
    await click("Preview CSV");
    expect(button("Previewing…").disabled).toBe(true);
    await chooseFile("next.csv", "second file");
    await settle(() => gate.resolve(preview()));
    expect(container.querySelector('[aria-label="CSV preview"]')).toBeNull();
    expect(calls("importCsv")).toHaveLength(0);
    mock.handlers[path("previewImport")] = () => preview();
    await click("Preview CSV");
    await click("Confirm import");
    expect(calls("importCsv")[0].input.csvText).toBe("second file");
  });
  it("clears file and ignores pending preview after campaign selection changes", async () => {
    const gate = deferred();
    mock.handlers[path("previewImport")] = () => gate.promise;
    await render();
    await select();
    await chooseFile();
    await click("Preview CSV");
    await select(2);
    await settle(() => gate.resolve(preview()));
    expect(container.querySelector('[aria-label="CSV preview"]')).toBeNull();
    expect(button("Preview CSV").disabled).toBe(true);
    expect(container.textContent).not.toContain("Selected file:");
    expect(calls("importCsv")).toHaveLength(0);
  });
  it("clears current preview on changed file, actor switch and draft edit", async () => {
    await render();
    await select();
    await chooseFile();
    await click("Preview CSV");
    await chooseFile("next.csv", "second file");
    expect(container.querySelector('[aria-label="CSV preview"]')).toBeNull();
    await click("Preview CSV");
    await change("#edit-campaign-1-title", "New title");
    expect(container.querySelector('[aria-label="CSV preview"]')).toBeNull();
    mock.user = actor("admin", 10);
    await render();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(calls("importCsv")).toHaveLength(0);
  });
  it("renders row errors and never enables import for rejected preview", async () => {
    mock.handlers[path("previewImport")] = () => preview(false);
    await render();
    await select();
    await chooseFile();
    await click("Preview CSV");
    expect(container.textContent).toContain("Row 2: invalid date");
    expect(button("Confirm import").disabled).toBe(true);
    await click("Confirm import");
    expect(calls("importCsv")).toHaveLength(0);
  });
  it("checks extension, 2MiB limit and file read failures without contacting backend", async () => {
    await render();
    await select();
    await chooseFile("not.txt");
    expect(container.textContent).toContain("Choose a CSV file");
    await chooseFile("large.csv", "x", MAX_CSV_BYTES + 1);
    expect(container.textContent).toContain("2 MiB or smaller");
    await chooseFile("read.csv", "x", undefined, () =>
      Promise.reject(new Error("Denied"))
    );
    expect(container.textContent).toContain("could not be read");
    expect(calls("previewImport")).toHaveLength(0);
  });
  it("ignores late file reads when another file has been chosen", async () => {
    const gate = deferred<string>();
    await render();
    await select();
    await chooseFile("old.csv", "x", undefined, () => gate.promise);
    await chooseFile("next.csv", "second file");
    await settle(() => gate.resolve("old text"));
    await click("Preview CSV");
    expect(calls("previewImport")[0].input.csvText).toBe("second file");
  });
  it("requires another deliberate preview after uncertain import failure", async () => {
    mock.handlers[path("importCsv")] = () =>
      Promise.reject(new Error("Import response lost"));
    await render();
    await select();
    await chooseFile();
    await click("Preview CSV");
    await click("Confirm import");
    expect(container.textContent).toContain("Import response lost");
    expect(container.textContent).toContain("Refresh to check");
    expect(container.textContent).not.toContain("Import confirmed");
    expect(container.textContent).not.toContain("Confirm import");
    expect(calls("importCsv")).toHaveLength(1);
  });
  it("reusable import component refuses previews from a changed campaign prop even without remount", async () => {
    const gate = deferred();
    mock.handlers[path("previewImport")] = () => gate.promise;
    const imported = vi.fn();
    await render(
      <CampaignCsvImport campaign={detail()} onImported={imported} />
    );
    await chooseFile();
    await click("Preview CSV");
    await render(
      <CampaignCsvImport campaign={detail(2)} onImported={imported} />
    );
    await settle(() => gate.resolve(preview()));
    expect(container.querySelector('[aria-label="CSV preview"]')).toBeNull();
    expect(button("Preview CSV").disabled).toBe(true);
  });
});

describe("agent campaign DOM", () => {
  beforeEach(() => {
    mock.user = actor();
    mock.details[1] = detail(1, { status: "published" });
    mock.details[2] = detail(2, { status: "published" });
    mock.lists = [mock.details[1], mock.details[2]];
  });
  it("automatically opens a fresh single campaign with a prominent enabled opt-in but never automatically joins", async () => {
    mock.lists = [mock.details[1]];
    await render(agentPage());
    const selected = container.querySelector(
      '[aria-label="Selected campaign"]'
    )!;
    const overview = selected.querySelector(
      '[aria-label="Campaign overview"]'
    )!;
    const optIn = selected.querySelector('[data-testid="campaign-opt-in"]')!;
    expect(overview.querySelector("h1, h2, h3")?.textContent).toBe(
      "Winter challenge"
    );
    expect(optIn.getAttribute("aria-label")).toBe("Join campaign");
    expect(optIn.contains(button("Join campaign"))).toBe(true);
    expect(button("Join campaign").disabled).toBe(false);
    expect(button("Join campaign").classList.contains("min-h-12")).toBe(true);
    expect(button("Join campaign").classList.contains("w-full")).toBe(true);
    expect(optIn.textContent).toContain(
      "Joining puts your name and campaign points on this campaign leaderboard"
    );
    expect(button("View Winter challenge").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(
      container.querySelector(
        'div[class*="lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]"]'
      )
    ).toBeNull();
    expect(selected.textContent).not.toContain("Select a campaign");
    expect(
      mock.queryCalls.some(
        call => call.path === path("getForAgent") && call.input.campaignId === 1
      )
    ).toBe(true);
    expect(
      selected.querySelector('[aria-label="Campaign actions"]')
    ).toBeTruthy();
    expect(
      selected.querySelector('[aria-label="Campaign leaderboard"]')
    ).toBeTruthy();
    expect(
      selected.querySelector('[aria-label="Your campaign progress"]')
    ).toBeNull();
    expect(calls("join")).toHaveLength(0);
  });
  it("keeps the first-paragraph intro short and full campaign details collapsed after opt-in", async () => {
    const intro = "A short introduction to this challenge.";
    const fullDetails = "FULL CAMPAIGN GUIDANCE. ".repeat(100);
    mock.details[1] = detail(1, {
      status: "published",
      description: `${intro}\n\n${fullDetails}\n\nFinal campaign guidance.`,
    });
    mock.lists = [mock.details[1]];
    await render(agentPage());
    const overview = container.querySelector(
      '[aria-label="Campaign overview"]'
    )!;
    const optIn = container.querySelector('[data-testid="campaign-opt-in"]')!;
    const summary = Array.from(container.querySelectorAll("summary")).find(
      element => element.textContent?.trim() === "Read full campaign details"
    )!;
    expect(summary).toBeTruthy();
    const disclosure = summary.closest("details")!;
    expect(disclosure.open).toBe(false);
    expect(disclosure.textContent).toContain(fullDetails);
    expect(disclosure.textContent).toContain("Final campaign guidance.");
    expectBefore(optIn, disclosure);
    const introParagraph = Array.from(overview.querySelectorAll("p")).find(
      element =>
        element.textContent?.trim() === intro && !element.closest("details")
    )!;
    expectBefore(introParagraph, optIn);
    expect(introParagraph.classList.contains("line-clamp-3")).toBe(true);
    expectBefore(optIn, overview.querySelector("dl")!);
    expect(
      Array.from(container.querySelectorAll("p")).filter(
        element =>
          element.textContent?.includes("FULL CAMPAIGN GUIDANCE") &&
          !disclosure.contains(element)
      )
    ).toHaveLength(0);
    expect(
      container.querySelector('[aria-label="Published campaigns"]')?.textContent
    ).not.toContain(fullDetails);
    await act(async () => summary.click());
    expect(disclosure.open).toBe(true);
    expect(calls("join")).toHaveLength(0);
  });
  it("selects the first open published campaign, preserves explicit switching, and falls back when selection disappears", async () => {
    mock.details[1] = detail(1, {
      status: "published",
      endDate: "2020-01-01",
    });
    mock.details[3] = detail(3, {
      status: "published",
      title: "Summer challenge",
    });
    mock.details[4] = detail(4, {
      status: "draft",
      title: "Unpublished challenge",
    });
    mock.lists = [
      mock.details[4],
      mock.details[1],
      mock.details[2],
      mock.details[3],
    ];
    await render(agentPage());
    const navigation = container.querySelector(
      '[aria-label="Published campaigns"]'
    )!;
    expect(
      Array.from(navigation.querySelectorAll("button")).map(element =>
        element.textContent?.trim()
      )
    ).toEqual([
      "View Winter challenge",
      "View Spring challenge",
      "View Summer challenge",
    ]);
    expect(button("View Spring challenge").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(
      container.querySelector(
        '[aria-label="Campaign overview"] h1, [aria-label="Campaign overview"] h2'
      )?.textContent
    ).toBe("Spring challenge");
    await select(3);
    expect(button("View Summer challenge").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(button("View Spring challenge").getAttribute("aria-pressed")).toBe(
      "false"
    );
    expect(
      container.querySelector(
        '[aria-label="Campaign overview"] h1, [aria-label="Campaign overview"] h2'
      )?.textContent
    ).toBe("Summer challenge");
    mock.lists = [mock.details[3], mock.details[2], mock.details[1]];
    await render(agentPage());
    expect(button("View Summer challenge").getAttribute("aria-pressed")).toBe(
      "true"
    );
    mock.lists = [mock.details[1], mock.details[2]];
    await render(agentPage());
    expect(button("View Spring challenge").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(button("Join campaign").disabled).toBe(false);
    mock.lists = [mock.details[1]];
    await render(agentPage());
    expect(button("View Winter challenge").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(button("Campaign closed").disabled).toBe(true);
    expect(calls("join")).toHaveLength(0);
  });
  it("automatically opens the first closed campaign when no open published campaign exists", async () => {
    mock.details[1] = detail(1, { status: "published", endDate: "2020-01-01" });
    mock.details[2] = detail(2, { status: "published", endDate: "2020-02-01" });
    mock.lists = [mock.details[1], mock.details[2]];
    await render(agentPage());
    expect(button("View Winter challenge").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(button("Campaign closed").disabled).toBe(true);
    expect(
      container.querySelector('[aria-label="Campaign leaderboard"]')
    ).toBeTruthy();
    expect(calls("join")).toHaveLength(0);
  });
  it.each([false, true])(
    "keeps overview and opt-in or progress above a responsive actions-then-leaderboard grid, joined=%s",
    async joined => {
      mock.details[1] = detail(1, { status: "published", joined });
      mock.lists = [mock.details[1]];
      await render(agentPage());
      const overview = container.querySelector(
        '[aria-label="Campaign overview"]'
      )!;
      const participation = container.querySelector(
        joined
          ? '[aria-label="Your campaign progress"]'
          : '[data-testid="campaign-opt-in"]'
      )!;
      const grid = container.querySelector(
        '[data-testid="campaign-content-grid"]'
      )!;
      expect(grid).toBeTruthy();
      expect(grid.classList.contains("grid")).toBe(true);
      expect(grid.className).toMatch(
        /(?:sm|md|lg|xl):grid-cols-(?:2|\[[^\]]+\])/
      );
      expectBefore(overview, grid);
      expectBefore(participation, grid);
      const actions = grid.querySelector('[aria-label="Campaign actions"]')!;
      const leaderboard = grid.querySelector(
        '[aria-label="Campaign leaderboard"]'
      )!;
      expectBefore(actions, leaderboard);
      const columns = Array.from(grid.children);
      expect(columns).toHaveLength(2);
      expect(columns[0].contains(actions)).toBe(true);
      expect(columns[1].contains(leaderboard)).toBe(true);
      for (const element of [grid, ...columns, actions, leaderboard]) {
        expect(element.className).not.toMatch(/(?:^|\s)(?:[\w-]+:)*order-/);
      }
      if (joined) {
        expect(participation.textContent).toContain("Your completed actions");
        expect(participation.textContent).toContain("Your campaign points");
        expect(participation.textContent).toContain("Your rank");
      }
      expect(calls("join")).toHaveLength(0);
    }
  );
  it("hides cached agent lists and details until fresh success, including after list errors", async () => {
    mock.queryState[path("listForAgent")] = {
      isFetchedAfterMount: false,
      isFetching: true,
    };
    await render(agentPage());
    expect(container.textContent).toContain("Loading campaigns");
    expect(container.textContent).not.toContain("Winter challenge");
    expect(
      container.querySelector('[aria-label="Selected campaign"]')
    ).toBeNull();
    expect(
      mock.queryCalls.some(call => call.path === path("getForAgent"))
    ).toBe(false);
    mock.queryState = {};
    await render(agentPage());
    expect(
      container.querySelector('[data-testid="campaign-opt-in"]')
    ).toBeTruthy();
    expect(
      container.querySelector('[aria-label="Campaign leaderboard"]')
    ).toBeTruthy();
    mock.queryState[path("listForAgent")] = {
      error: new Error("List unavailable"),
    };
    await render(agentPage());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "List unavailable"
    );
    expect(
      container.querySelector('[aria-label="Selected campaign"]')
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="campaign-opt-in"]')
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Campaign leaderboard"]')
    ).toBeNull();
    await click("Refresh");
    expect(mock.refetch).toHaveBeenCalled();
    mock.queryState[path("listForAgent")] = { isFetchedAfterMount: false };
    await render(agentPage());
    expect(
      container.querySelector('[aria-label="Selected campaign"]')
    ).toBeNull();
    mock.queryState = {};
    await render(agentPage());
    expect(button("Join campaign").disabled).toBe(false);
    expect(calls("join")).toHaveLength(0);
  });
  it("never displays a wrong-id cached detail while automatically opening or switching campaigns", async () => {
    mock.queryState[path("getForAgent")] = { data: mock.details[2] };
    await render(agentPage());
    expect(button("View Winter challenge").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(container.textContent).toContain("no longer available");
    expect(
      container.querySelector('[aria-label="Campaign overview"]')
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="campaign-opt-in"]')
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Campaign leaderboard"]')
    ).toBeNull();
    mock.queryState = {};
    await render(agentPage());
    expect(button("Join campaign").disabled).toBe(false);
    mock.queryState[path("getForAgent")] = { data: mock.details[1] };
    await select(2);
    expect(button("View Spring challenge").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(container.textContent).toContain("no longer available");
    expect(
      container.querySelector('[data-testid="campaign-opt-in"]')
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Campaign leaderboard"]')
    ).toBeNull();
    mock.queryState = {};
    await render(agentPage());
    expect(button("Join campaign").disabled).toBe(false);
    expect(calls("join")).toHaveLength(0);
  });
  it("shows join privacy copy, up-to configured points, release/due dates and returned tied leaderboard ranks only", async () => {
    await render(agentPage());
    expect(container.textContent).toContain(
      "Joining puts your name and campaign points on this campaign leaderboard"
    );
    expect(container.textContent).toContain("Up to 15 points");
    expect(container.textContent).toContain(
      "Points follow the existing Momentum rules"
    );
    expect(container.textContent).toContain(
      "Not released · available 2030-12-22"
    );
    expect(container.textContent).toContain("Awaiting review");
    expect(container.textContent).toContain("Points await staff approval");
    expect(container.textContent).not.toContain("private@example.test");
    expect(container.textContent).not.toContain("PRIVATE EVIDENCE");
    const ranks = Array.from(
      container.querySelectorAll("tbody tr td:first-child")
    ).map(cell => cell.textContent);
    expect(ranks).toEqual(["1", "1"]);
    expect(container.textContent).toContain(
      "Joined participants start at zero"
    );
    expect(container.querySelector("textarea")).toBeNull();
  });
  it("joins once on repeated pending user clicks, disables navigation/refresh and only reports confirmed response", async () => {
    const gate = deferred();
    mock.handlers[path("join")] = () => gate.promise;
    await render(agentPage());
    await act(async () => {
      button("Join campaign").click();
      button("Join campaign").click();
    });
    expect(calls("join")).toHaveLength(1);
    expect(button("Joining…").disabled).toBe(true);
    expect(button("Refresh").disabled).toBe(true);
    expect(button("View Spring challenge").disabled).toBe(true);
    expect(container.textContent).not.toContain("Joining confirmed");
    await settle(() => gate.resolve({ joined: true, createdAssignments: 2 }));
    expect(container.textContent).toContain("Joining confirmed");
    expect(
      container.querySelector('[aria-label="Your campaign progress"]')
    ).toBeTruthy();
    expect(container.querySelector('a[href="/academy/actions"]')).toBeTruthy();
    expect(window.confirm).not.toHaveBeenCalled();
  });
  it("uses existing actions completion links and shows actual campaign progress without a completion form", async () => {
    mock.details[1] = detail(1, {
      status: "published",
      joined: true,
      points: 7,
      completedCount: 1,
      myRank: 2,
    });
    await render(agentPage());
    expect(container.textContent).toContain("Your campaign points7");
    expect(container.textContent).toContain("Your rank2");
    expect(container.textContent).toContain("1 / 2");
    expect(container.querySelector('a[href="/academy/actions"]')).toBeTruthy();
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.textContent).not.toContain("Join campaign");
  });
  it("honours inclusive London end date, never guesses local dates, and blocks joining after end", async () => {
    expect(campaignLondonDate(new Date("2026-07-01T23:30:00Z"))).toBe(
      "2026-07-02"
    );
    expect(
      campaignClosed(
        { status: "published", endDate: "2026-07-02" },
        "2026-07-02"
      )
    ).toBe(false);
    expect(
      campaignClosed(
        { status: "published", endDate: "2026-07-02" },
        "2026-07-03"
      )
    ).toBe(true);
    mock.details[1] = detail(1, { status: "published", endDate: "2020-01-01" });
    await render(agentPage());
    await select();
    expect(button("Campaign closed").disabled).toBe(true);
    await click("Campaign closed");
    expect(calls("join")).toHaveLength(0);
  });
  it("does not apply old-account join response to a new session and clears selected state", async () => {
    const gate = deferred();
    mock.handlers[path("join")] = () => gate.promise;
    await render(agentPage());
    await click("Join campaign");
    mock.user = actor("agent", 10);
    mock.queryState[path("listForAgent")] = { isFetchedAfterMount: false };
    await render(agentPage());
    expect(
      container.querySelector('[aria-label="Campaign overview"]')
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="campaign-opt-in"]')
    ).toBeNull();
    await settle(() => gate.resolve({ joined: true, createdAssignments: 2 }));
    expect(container.textContent).not.toContain("Joining confirmed");
    expect(
      container.querySelector('[aria-label="Your campaign progress"]')
    ).toBeNull();
    mock.queryState = {};
    await render(agentPage());
    expect(button("Join campaign").disabled).toBe(false);
    expect(
      container.querySelector('[aria-label="Campaign overview"]')
    ).toBeTruthy();
    expect(container.textContent).not.toContain("Joining confirmed");
    expect(calls("join")).toHaveLength(1);
  });
  it("clears selection on logout, lock, read-only state or inactive actor, sends no joins", async () => {
    await render(agentPage());
    expect(
      container.querySelector('[aria-label="Campaign overview"]')
    ).toBeTruthy();
    mock.user = null;
    await render(agentPage());
    expect(container.textContent).toContain("own active agent");
    expect(
      container.querySelector('[aria-label="Campaign overview"]')
    ).toBeNull();
    mock.user = actor();
    await render(agentPage({ locked: true }));
    expect(
      container.querySelector('[aria-label="Published campaigns"]')
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="campaign-opt-in"]')
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Campaign leaderboard"]')
    ).toBeNull();
    mock.user = { ...actor(), readOnly: true };
    await render(agentPage());
    expect(
      container.querySelector('[aria-label="Published campaigns"]')
    ).toBeNull();
    mock.user = { ...actor(), portalStatus: "onboarding" };
    await render(agentPage());
    expect(
      container.querySelector('[aria-label="Published campaigns"]')
    ).toBeNull();
    expect(calls("join")).toHaveLength(0);
  });
  it.each([false, true])(
    "shows support impersonation campaigns without opt-in, Agent View=%s",
    async preview => {
      mock.user = {
        ...actor(),
        supportImpersonation: {
          mode: "staff_support_v1",
          actorId: 4,
          targetId: 9,
        },
      };
      await render(agentPage({ preview }));
      expect(container.textContent).not.toContain(
        "Academy campaigns unavailable"
      );
      expect(container.textContent).toContain("Viewing only");
      expect(container.textContent).toContain("own account to join");
      expect(
        container.querySelector('[aria-label="Published campaigns"]')
      ).toBeTruthy();
      expect(button("View Winter challenge").getAttribute("aria-pressed")).toBe(
        "true"
      );
      expect(
        container.querySelector('[aria-label="Campaign overview"]')
      ).toBeTruthy();
      expect(container.textContent).toContain("Introduce yourself");
      expect(
        container.querySelector('[aria-label="Campaign leaderboard"]')
      ).toBeTruthy();
      expect(calls("join")).toHaveLength(0);
      expect(
        container.querySelector('[data-testid="campaign-opt-in"]')
      ).toBeTruthy();
      expect(button("Join campaign").disabled).toBe(true);
      await click("Join campaign");
      // Even removing the DOM disabled attribute cannot bypass the handler guard.
      button("Join campaign").disabled = false;
      await click("Join campaign");
      expect(calls("join")).toHaveLength(0);
      await click("Refresh");
      expect(mock.refetch).toHaveBeenCalled();
      expect(
        mock.queryCalls.some(call => call.path === path("listForAgent"))
      ).toBe(true);
      expect(
        mock.queryCalls.some(call => call.path === path("getForAgent"))
      ).toBe(true);
    }
  );
  it("shows legacy impersonation campaigns read-only and refuses preview-admin account", async () => {
    document.cookie = "is_impersonating=1";
    await render(agentPage());
    expect(
      container.querySelector('[aria-label="Published campaigns"]')
    ).toBeTruthy();
    expect(
      container.querySelector('[aria-label="Campaign overview"]')
    ).toBeTruthy();
    expect(button("Join campaign").disabled).toBe(true);
    await click("Join campaign");
    expect(calls("join")).toHaveLength(0);
    document.cookie = "is_impersonating=; Max-Age=0";
    mock.user = actor("admin");
    await render(agentPage({ preview: true }));
    expect(
      container.querySelector('[aria-label="Published campaigns"]')
    ).toBeNull();
  });
  it("restores genuine-agent opt-in only after clearing support selection and refetching", async () => {
    mock.user = {
      ...actor(),
      supportImpersonation: {
        mode: "staff_support_v1",
        actorId: 4,
        targetId: 9,
      },
    };
    await render(agentPage());
    expect(button("Join campaign").disabled).toBe(true);
    expect(calls("join")).toHaveLength(0);
    mock.user = actor();
    mock.queryState[path("listForAgent")] = { isFetchedAfterMount: false };
    await render(agentPage());
    expect(container.textContent).not.toContain("Viewing only");
    expect(
      container.querySelector('[aria-label="Campaign leaderboard"]')
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="campaign-opt-in"]')
    ).toBeNull();
    mock.queryState = {};
    await render(agentPage());
    expect(
      container.querySelector('[aria-label="Campaign overview"]')
    ).toBeTruthy();
    expect(button("Join campaign").disabled).toBe(false);
    await click("Join campaign");
    expect(calls("join")).toHaveLength(1);
  });
  it("discards late genuine join results on entering support view and shows existing agent progress", async () => {
    const gate = deferred();
    mock.handlers[path("join")] = () => gate.promise;
    await render(agentPage());
    await click("Join campaign");
    mock.user = {
      ...actor(),
      supportImpersonation: {
        mode: "staff_support_v1",
        actorId: 4,
        targetId: 9,
      },
    };
    mock.queryState[path("listForAgent")] = { isFetchedAfterMount: false };
    await render(agentPage());
    await settle(() => gate.resolve({ joined: true, createdAssignments: 2 }));
    expect(container.textContent).not.toContain("Joining confirmed");
    expect(
      container.querySelector('[aria-label="Your campaign progress"]')
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Campaign overview"]')
    ).toBeNull();
    mock.queryState = {};
    await render(agentPage());
    expect(button("Join campaign").disabled).toBe(true);
    expect(
      container.querySelector('[aria-label="Campaign overview"]')
    ).toBeTruthy();
    expect(container.textContent).not.toContain("Joining confirmed");
    mock.details[1] = detail(1, {
      status: "published",
      joined: true,
      points: 7,
      completedCount: 1,
      myRank: 2,
    });
    await render(agentPage());
    expect(container.textContent).toContain("Your campaign points7");
    expect(container.textContent).toContain("Your rank2");
    expect(container.textContent).toContain("Viewing only");
    expect(calls("join")).toHaveLength(1);
  });
  it("shows empty/error/detail-loading states, hides stale details and refreshes manually", async () => {
    mock.lists = [];
    await render(agentPage());
    expect(container.textContent).toContain("No published campaigns");
    mock.lists = [mock.details[1]];
    mock.queryState[path("getForAgent")] = { isFetchedAfterMount: false };
    await render(agentPage());
    expect(container.textContent).toContain("Loading campaign details");
    expect(
      container.querySelector('[data-testid="campaign-opt-in"]')
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Campaign leaderboard"]')
    ).toBeNull();
    mock.queryState[path("getForAgent")] = { error: new Error("Unavailable") };
    await render(agentPage());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Unavailable"
    );
    expect(container.textContent).not.toContain("Join campaign");
    await click("Refresh");
    expect(mock.refetch).toHaveBeenCalled();
    mock.queryState = {};
    mock.lists = [];
    await render(agentPage());
    expect(
      container.querySelector('[aria-label="Campaign leaderboard"]')
    ).toBeNull();
  });
  it("renders uncertain join failure without success or automatic repeats", async () => {
    mock.handlers[path("join")] = () =>
      Promise.reject(new Error("Connection lost"));
    await render(agentPage());
    await click("Join campaign");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Connection lost"
    );
    expect(container.textContent).not.toContain("Joining confirmed");
    expect(calls("join")).toHaveLength(1);
    expect(mock.mutationOptions.every(option => option.retry === false)).toBe(
      true
    );
  });
});

describe("campaign safety and empty-state regressions", () => {
  it("renders an already published campaign frozen without editing or import controls", async () => {
    mock.details[1] = detail(1, { status: "published" });
    await render();
    await select();
    expect(container.textContent).toContain("Published campaigns are frozen");
    expect(
      container.querySelector('[aria-label="Edit draft campaign"]')
    ).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(container.textContent).not.toContain("Publish campaign");
  });
  it("hides cached previous-owner campaign lists until a post-mount request has completed", async () => {
    mock.queryState[path("listAdmin")] = { isFetchedAfterMount: false };
    await render();
    expect(container.textContent).not.toContain("Winter challenge");
    expect(button("Save draft").disabled).toBe(true);
    expect(container.textContent).toContain("Loading campaigns");
  });
  it("does not render a wrong-id cached response when a list selection exists", async () => {
    await render();
    await select();
    mock.queryState[path("getAdmin")] = { data: detail(2) };
    await render();
    expect(
      container.querySelector('[aria-label="Edit draft campaign"]')
    ).toBeNull();
    expect(container.textContent).toContain("no longer available");
  });
  it("shows no-participants state without private fields or optimistic points", async () => {
    mock.user = actor();
    mock.details[1] = detail(1, {
      status: "published",
      leaderboard: [],
      participantCount: 0,
    });
    mock.lists = [mock.details[1]];
    await render(agentPage());
    expect(container.textContent).toContain("No participants yet");
    expect(container.textContent).toContain("Joining earns no points");
    expect(container.querySelector("table")).toBeNull();
  });
  it("clears pending preview ownership on logout and ignores late response", async () => {
    const gate = deferred();
    mock.handlers[path("previewImport")] = () => gate.promise;
    await render();
    await select();
    await chooseFile();
    await click("Preview CSV");
    mock.user = null;
    await render();
    await settle(() => gate.resolve(preview()));
    expect(container.querySelector('[aria-label="CSV preview"]')).toBeNull();
    expect(container.textContent).not.toContain("Preview action");
    expect(calls("importCsv")).toHaveLength(0);
  });
  it("keeps own-agent async latches valid in React StrictMode effect replay", async () => {
    mock.user = actor();
    mock.details[1] = detail(1, { status: "published" });
    mock.lists = [mock.details[1]];
    await render(<React.StrictMode>{agentPage()}</React.StrictMode>);
    expect(button("Join campaign").disabled).toBe(false);
    expect(calls("join")).toHaveLength(0);
    await click("Join campaign");
    expect(calls("join")).toHaveLength(1);
    expect(container.textContent).toContain("Joining confirmed");
  });
});
