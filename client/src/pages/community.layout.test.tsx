// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({ data: {} as Record<string, any>, calls: {} as Record<string, ReturnType<typeof vi.fn>>, reads: vi.fn(), network: vi.fn(() => { throw new Error("Network is forbidden in layout tests"); }) }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 7, role: "agent", isActive: true, portalStatus: "active" } }) }));
vi.mock("@/lib/trpc", () => {
  function branch(parts: string[] = []): any {
    return new Proxy({}, { get(_target, property: string) {
      const key = parts.join(".");
      if (property === "useUtils") return () => branch();
      if (["invalidate", "cancel", "setData"].includes(property)) return vi.fn();
      if (property === "getData") return () => transport.data[key];
      if (property === "useMutation") return () => {
        transport.calls[key] ??= vi.fn();
        return { mutate: transport.calls[key], mutateAsync: transport.calls[key], isPending: false };
      };
      if (property === "useQuery") return (input?: any, options?: any) => {
        transport.reads(key, input, options);
        return { data: transport.data[key], isLoading: false, isFetching: false, isError: false, isSuccess: true, refetch: vi.fn() };
      };
      return branch([...parts, property]);
    } });
  }
  return { trpc: branch() };
});

import AgentCalendar from "./AgentCalendar";
import Competitions from "./Competitions";
import Roadmap from "./Roadmap";
import AdminCompetitions from "./admin/AdminCompetitions";
import AdminMomentum from "./admin/AdminMomentum";
import AdminRoadmap from "./admin/AdminRoadmap";
import MyHolidayShowcases from "./agent/MyHolidayShowcases";
import WeeklyDigestAdmin from "./community/WeeklyDigestAdmin";
import { PostComposer } from "./community/PostComposer";

let root: Root;
let container: HTMLDivElement;
const competition = { id: 91, title: "Real booking incentive", prizeDescription: "Published prize", startDate: "2026-01-01", endDate: "2099-12-31", status: "active", description: "Existing competition description" };
const roadmapItem = { id: 2, title: "Improve booking search", description: "Published roadmap detail", category: "Bookings", status: "in_progress", timeframe: "Next release", progressPct: 42, fromSuggestionId: null, createdAt: new Date(), isVisible: true, priorityScore: 0, sortOrder: 0 };
beforeEach(() => {
  vi.clearAllMocks();
  transport.calls = {};
  transport.data = {};
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", transport.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { transport.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { transport.network(); } });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(transport.network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount(component: React.ReactNode) { await act(async () => root.render(component)); }
async function click(text: string, scope: ParentNode = container) {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.trim() === text);
  expect(button, text).toBeTruthy();
  await act(async () => button!.click());
}
function before(first: Element, second: Element) { expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); }

describe("Community family real composition", () => {
  it("keeps a labelled calendar working area before the upcoming rail and preserves category/view interactions", async () => {
    transport.data["calendar.listAgentEvents"] = [];
    await mount(<AgentCalendar />);
    const calendar = container.querySelector('main[aria-label="Event calendar"]')!;
    const rail = container.querySelector('aside[aria-label="Upcoming event context"]')!;
    before(calendar, rail);
    expect(calendar.querySelectorAll("button").length).toBeGreaterThan(8);
    await click("agenda", calendar);
    expect(calendar.textContent).toContain("No events in this period");
    await click("🎓Training", calendar);
    expect(transport.calls["calendar.register"]).toBeUndefined();
    expect(container.querySelectorAll("h1")).toHaveLength(1);
  });
  it("puts submitted bookings ahead of leaderboard context and retains active submission", async () => {
    transport.data["competitions.listActive"] = [competition];
    transport.data["competitions.getLeaderboard"] = { leaderboard: [{ rank: 1, agentId: 7, agentName: "Synthetic agent", tickets: 1 }] };
    transport.data["competitions.myEntries"] = [{ id: 5, bookingReference: "REF-REAL", bookingDate: "2026-12-01", verifiedStatus: "pending" }];
    await mount(<Competitions />);
    before(container.querySelector('[aria-label="My competition entries"]')!, container.querySelector('[aria-label="Competition leaderboard"]')!);
    expect(container.textContent).toContain("REF-REAL");
    await click("Submit Booking");
    expect(document.querySelector('input#ref')).toBeTruthy();
    expect(document.querySelector('input#date')).toBeTruthy();
    expect(transport.calls["competitions.submitEntry"]).not.toHaveBeenCalled();
  });
  it("presents roadmap stages as work rows with delivered work separate, preserving real published progress", async () => {
    transport.data["roadmap.listPublic"] = [roadmapItem, { ...roadmapItem, id: 3, title: "Released improvement", status: "released", releasedAt: new Date() }];
    transport.data["roadmap.listSuggestions"] = [];
    await mount(<Roadmap />);
    before(container.querySelector('section[aria-labelledby="roadmap-work-heading"]')!, container.querySelector('aside[aria-label="Delivered roadmap work"]')!);
    expect(container.textContent).toContain("42%");
    await click("Suggestions");
    before(container.querySelector('section[aria-label="Agent suggestions"]')!, container.querySelector('aside[aria-label="Share feedback"]')!);
    await click("Submit Your Idea");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("anonymous to other agents");
  });
  it("keeps admin directory and review controls, including exact approval payload", async () => {
    transport.data["competitions.adminListAll"] = [competition];
    transport.data["competitions.adminListEntries"] = [{ entry: { id: 61, bookingReference: "VERIFY-61", bookingDate: "2026-12-01", submittedAt: "2026-12-02", verifiedStatus: "pending" }, agentName: "Synthetic agent", agentEmail: "synthetic@example.invalid" }];
    transport.data["competitions.adminExportEntries"] = [];
    await mount(<AdminCompetitions />);
    before(container.querySelector('[aria-label="Competition directory"]')!, container.querySelector('[aria-label="Competition management context"]')!);
    await click("Entries");
    expect(container.querySelector('[aria-label="Competition entry review"]')?.textContent).toContain("VERIFY-61");
    await act(async () => container.querySelector<HTMLButtonElement>('button[title="Approve"]')!.click());
    expect(transport.calls["competitions.adminVerifyEntry"].mock.calls).toEqual([[{ entryId: 61, status: "approved" }]]);
    expect(container.querySelectorAll("h1")).toHaveLength(1);
  });
  it("groups Momentum rules and audit ledger together before recognition context", async () => {
    transport.data["momentum.adminDashboard"] = { rules: [], leaderboard: [], recent: [], activeRuleCount: 0 };
    await mount(<AdminMomentum />);
    const workspace = container.querySelector('main[aria-label="Momentum rule and audit workspace"]')!;
    expect(workspace.textContent).toContain("Reward rules");
    expect(workspace.textContent).toContain("Momentum ledger");
    before(workspace, container.querySelector('[aria-label="Monthly Momentum recognition"]')!);
  });
  it("retains roadmap filters beside a queue and real edit/delete actions", async () => {
    transport.data["roadmap.listAdmin"] = [roadmapItem];
    transport.data["roadmap.listSuggestions"] = [];
    await mount(<AdminRoadmap />);
    const queue = container.querySelector('main[aria-label="Roadmap management queue"]')!;
    before(queue, container.querySelector('aside[aria-label="Roadmap queue context"]')!);
    expect(queue.textContent).toContain("Edit item");
    await click("Planned (0)");
    expect(queue.textContent).not.toContain("Improve booking search");
    await click("All (1)");
    await click("Delete item", queue);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("This cannot be undone");
    expect(transport.calls["roadmap.delete"]).not.toHaveBeenCalled();
  });
  it("makes showcase inventory the working area with visibility safeguards intact", async () => {
    transport.data["consumerSite.showcases.mine"] = [{ id: 4, title: "Customer-safe holiday", destination: "Portugal", isPublished: true, expiresAt: null, deletedAt: null, priceAmount: null, heroImageUrl: null, publicSlug: "synthetic" }];
    await mount(<MyHolidayShowcases />);
    const inventory = container.querySelector('main[aria-label="Holiday showcase inventory"]')!;
    before(inventory, container.querySelector('aside[aria-label="Public edit context"]')!);
    expect(inventory.querySelector('input[type="date"]')).toBeTruthy();
    await click("Hide", inventory);
    expect(transport.calls["consumerSite.showcases.setPublished"].mock.calls).toEqual([[{ id: 4, isPublished: false }]]);
    expect(transport.calls["consumerSite.showcases.remove"]).not.toHaveBeenCalled();
  });
  it("keeps digest writing ahead of review and requires explicit irreversible send confirmation", async () => {
    const start = new Date();
    start.setUTCDate(start.getUTCDate() - ((start.getDay() + 6) % 7) - 7);
    start.setUTCHours(0, 0, 0, 0);
    transport.data["community.digest.list"] = [{ id: 14, digestType: "weekly", weekStarting: start, status: "draft", introText: "Existing saved introduction", statsSnapshot: { bookingsThisWeek: 9, totalCommissionClaimed: 31, reimbursementsCount: 2 }, includedPostIds: [1] }];
    await mount(<WeeklyDigestAdmin />);
    before(container.querySelector('main[aria-label="Digest writing workspace"]')!, container.querySelector('aside[aria-label="Reporting review and send controls"]')!);
    expect(document.querySelector('[aria-label="Personal intro message"]')).toBeTruthy();
    await click("Send to All Agents");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("This action cannot be undone.");
    expect(transport.calls["community.digest.send"]).not.toHaveBeenCalled();
  });
  it("keeps the real post editor before audience/publication controls without duplicating the editor", async () => {
    await mount(<PostComposer isAdmin={true} onClose={vi.fn()} onSuccess={vi.fn()} />);
    const dialog = document.querySelector('[role="dialog"]')!;
    before(dialog.querySelector('[aria-labelledby="post-writing-heading"]')!, dialog.querySelector('[aria-label="Post audience and publication"]')!);
    expect(dialog.querySelectorAll('.tiptap')).toHaveLength(1);
    expect(dialog.textContent).toContain("Requires confirmation");
    expect(dialog.querySelectorAll('input[type="file"]')).toHaveLength(2);
    expect(transport.calls["community.create"]).not.toHaveBeenCalled();
  });
});
