// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Render the actual Community, PostCard, ScrollArea, Textarea, menus and editor.
// Only application transport/provider/notification boundaries are synthetic.
const transport = vi.hoisted(() => ({
  user: { id: 7, role: "admin", isActive: true, portalStatus: "active", name: "Mira Example" } as any,
  data: {} as Record<string, any>,
  calls: {} as Record<string, ReturnType<typeof vi.fn>>,
  callbacks: {} as Record<string, any>,
  pending: {} as Record<string, boolean>,
  reads: vi.fn(),
  invalidate: vi.fn(),
  refetch: vi.fn(),
  network: vi.fn(() => { throw new Error("Network forbidden in Community annotation regressions"); }),
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: transport.user }) }));
vi.mock("wouter", async () => {
  const R = await import("react");
  return {
    useLocation: () => [window.location.pathname + window.location.search, vi.fn()],
    Link: ({ href, children, ...props }: any) => R.createElement("a", { href, ...props }, children),
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/trpc", () => {
  function branch(parts: string[] = []): any {
    return new Proxy({}, { get(_target, property: string) {
      const key = parts.join(".");
      if (property === "useUtils") return () => branch();
      if (property === "invalidate") return (...args: any[]) => transport.invalidate(key, ...args);
      if (property === "useMutation") return (options: any = {}) => {
        transport.callbacks[key] = options;
        transport.calls[key] ??= vi.fn();
        return { mutate: transport.calls[key], mutateAsync: transport.calls[key], isPending: !!transport.pending[key] };
      };
      if (property === "useQuery") return (input?: any, options?: any) => {
        transport.reads(key, input, options);
        return { data: transport.data[key], isLoading: false, isFetching: false, isError: false, isSuccess: true, refetch: transport.refetch };
      };
      return branch([...parts, property]);
    } });
  }
  return { trpc: branch() };
});

import Community from "./Community";

const postId = 94005;
const title = "Fictional community update for a thoughtful conversation";
const longToken = "fictional-reference-".repeat(45);
const longComment = `A fictional comment with several paragraphs.\n\n${"Please keep this example conversation helpful and customer-safe. ".repeat(16)}\n${longToken}\nLast comment ending remains in the scrolling list.`;
function fictionalPost(id = postId) {
  return {
    id, title, category: "business_update", bodyHtml: `<p>${"An entirely fictional published team update. ".repeat(20)}</p>`,
    authorId: 22, authorName: "Rowan Example", createdAt: new Date("2026-12-01T12:00:00Z"),
    requiresConfirmation: true, isPinned: false, isDraft: false, commentCount: 8,
    reactionCounts: { thumbs_up: 2, heart: 1 }, myReaction: "heart", imageUrls: [], attachmentUrls: [],
  };
}
function fictionalComments() {
  return Array.from({ length: 8 }, (_, index) => ({
    id: 6100 + index, postId, authorId: 30 + index, authorName: `Fictional participant ${index + 1}`,
    content: index === 7 ? longComment : `Fictional comment ${index + 1}: ${"A helpful customer-safe discussion point. ".repeat(4)}`,
    createdAt: new Date("2026-12-02T10:00:00Z"),
  }));
}
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  transport.user = { id: 7, role: "admin", isActive: true, portalStatus: "active", name: "Mira Example" };
  transport.calls = {};
  transport.callbacks = {};
  transport.pending = {};
  transport.data = {
    "community.list": { posts: [], total: 0 },
    "community.get": fictionalPost(),
    "community.hub": { featured: [], latest: [], categories: [], newSinceLastVisit: [] },
    "community.unconfirmedUpdates": [fictionalPost(), fictionalPost(94006), fictionalPost(94007), fictionalPost(94008)],
    "community.confirmationStatus": null,
    "community.listComments": fictionalComments(),
    "community.complianceReport": [],
    "crm.agentCrm.getMyProfile": { agentStatus: "active" },
  };
  window.history.replaceState(null, "", `/community?postId=${postId}`);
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
async function mount() { await act(async () => root.render(<Community />)); }
async function click(node: HTMLElement) { await act(async () => node.click()); }
function button(label: string, scope: ParentNode = container) {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.trim() === label);
  expect(found, `button ${label}`).toBeTruthy();
  return found!;
}
function article() {
  const node = container.querySelector("article")!;
  expect(node?.querySelector("h2")?.textContent).toBe(title);
  return node;
}
function composer() { return article().querySelector<HTMLElement>(".community-comment-composer")!; }
function textarea() { return composer().querySelector<HTMLTextAreaElement>("textarea")!; }
async function input(node: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function menuItem(label: string) {
  const trigger = article().querySelector<HTMLButtonElement>("button[data-slot='dropdown-menu-trigger']")!;
  await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const item = Array.from(document.querySelectorAll<HTMLElement>("[role='menuitem']")).find(node => node.textContent?.trim() === label);
  expect(item, `real menu item ${label}`).toBeTruthy();
  await click(item!);
}
function precedes(first: Element, second: Element) {
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}
function noPresentationMutations() {
  for (const key of ["community.confirm", "community.addComment", "community.react", "community.delete"]) {
    expect(transport.calls[key], key).not.toHaveBeenCalled();
  }
}

describe("Community annotated comment layout — real page composition", () => {
  it("bounds the actual Radix viewport and keeps every list row before a separate stacked composer", async () => {
    await mount();
    const thread = article().querySelector(".community-comments")!;
    const scroll = thread.querySelector("[data-slot='scroll-area']")!;
    const viewport = scroll.querySelector("[data-slot='scroll-area-viewport']")!;
    const list = viewport.querySelector("[role='list']")!;
    const rows = Array.from(list.querySelectorAll("[role='listitem']"));
    expect(scroll.classList.contains("h-64")).toBe(true);
    expect(scroll.classList.contains("max-h-64")).toBe(true);
    expect(scroll.classList.contains("overflow-hidden")).toBe(true);
    expect(scroll.classList.contains("shrink-0")).toBe(true);
    expect(viewport.classList.contains("size-full")).toBe(true);
    expect(thread.className).toContain("flex-col gap-3");
    expect(list.className).toContain("flex-col gap-3");
    expect(rows).toHaveLength(8);
    expect(rows.map(row => row.querySelector("p")!.textContent)).toEqual(fictionalComments().map(row => row.authorName));
    expect(scroll.parentElement).toBe(thread);
    expect(composer().parentElement).toBe(thread);
    expect(scroll.nextElementSibling).toBe(composer());
    expect(scroll.contains(composer())).toBe(false);
    precedes(rows[7], composer());
    noPresentationMutations();
  });

  it("preserves long multiline final comments and wraps unbroken content without clipping individual rows", async () => {
    await mount();
    const rows = Array.from(article().querySelectorAll("[role='listitem']"));
    const final = rows[7];
    expect(final.querySelectorAll("p")[1].textContent).toBe(longComment);
    expect(final.querySelectorAll("p")[1].classList.contains("whitespace-pre-wrap")).toBe(true);
    expect(final.classList.contains("[overflow-wrap:anywhere]")).toBe(true);
    expect(final.classList.contains("shrink-0")).toBe(true);
    expect(final.className).not.toMatch(/truncate|line-clamp|overflow-hidden|max-h-/);
    expect(final.textContent).toContain(longToken);
    expect(composer().textContent).not.toContain("Last comment ending");
    expect(textarea().value).toBe("");
  });

  it("stacks the associated label, bounded input and aligned Send at every responsive size", async () => {
    await mount();
    const region = composer();
    const label = region.querySelector("label")!;
    const field = textarea();
    const send = button("Send", region);
    expect(region.classList.contains("flex-col")).toBe(true);
    expect(region.classList.contains("gap-2")).toBe(true);
    expect(region.className).not.toMatch(/portal-action-row|sm:flex-row/);
    expect(Array.from(region.children)).toEqual([label, field, send]);
    expect(label.htmlFor).toBe(field.id);
    expect(field.getAttribute("aria-label")).toBe(`Comment on ${title}`);
    expect(field.className).toContain("min-h-20 max-h-40");
    expect(field.classList.contains("overflow-y-auto")).toBe(true);
    expect(send.classList.contains("self-end")).toBe(true);
    expect(send.classList.contains("shrink-0")).toBe(true);
    expect(send.disabled).toBe(true);
    await input(field, "Draft line\n".repeat(50));
    expect(textarea()).toBe(field);
    expect(article().querySelectorAll("[role='listitem']")).toHaveLength(8);
    expect(article().querySelector("[data-slot='scroll-area']")!.nextElementSibling).toBe(region);
    noPresentationMutations();
  });

  it("keeps an empty conversation compact and separate from its usable composer", async () => {
    transport.data["community.listComments"] = [];
    await mount();
    const scroll = article().querySelector("[data-slot='scroll-area']")!;
    expect(scroll.classList.contains("h-12")).toBe(true);
    expect(scroll.classList.contains("max-h-64")).toBe(true);
    expect(scroll.querySelector("p")!.textContent).toBe("Start the conversation.");
    expect(scroll.nextElementSibling).toBe(composer());
    expect(button("Send", composer()).disabled).toBe(true);
    await input(textarea(), "A fictional first comment");
    expect(button("Send", composer()).disabled).toBe(false);
  });

  it("preserves exact trimmed comment payload, clear-on-send, pending disable and success invalidation", async () => {
    await mount();
    await input(textarea(), "  \n  ");
    expect(button("Send", composer()).disabled).toBe(true);
    await input(textarea(), "  A thoughtful fictional reply.\nA second line.  ");
    transport.pending["community.addComment"] = true;
    await mount();
    expect(button("Send", composer()).disabled).toBe(true);
    expect(textarea().value).toBe("  A thoughtful fictional reply.\nA second line.  ");
    transport.pending["community.addComment"] = false;
    await mount();
    await click(button("Send", composer()));
    expect(transport.calls["community.addComment"].mock.calls).toEqual([[{ postId, content: "A thoughtful fictional reply.\nA second line." }]]);
    expect(textarea().value).toBe("");
    expect(button("Send", composer()).disabled).toBe(true);
    expect(transport.invalidate).not.toHaveBeenCalled();
    await act(async () => transport.callbacks["community.addComment"].onSuccess({ momentumAward: { awarded: false } }));
    expect(transport.invalidate.mock.calls).toEqual([["momentum.mine"]]);
    expect(transport.calls["community.confirm"]).not.toHaveBeenCalled();
  });

  it("toggles the thread and its read enablement without losing a draft or acknowledging the post", async () => {
    await mount();
    await input(textarea(), "Unsent fictional draft");
    await click(button("8 comments", article()));
    expect(article().querySelector(".community-comments")).toBeNull();
    expect(transport.reads.mock.calls.some(([key, payload, options]) => key === "community.listComments" && payload.postId === postId && options.enabled === false)).toBe(true);
    await click(button("8 comments", article()));
    expect(textarea().value).toBe("Unsent fictional draft");
    expect(article().querySelectorAll("[role='listitem']")).toHaveLength(8);
    expect(transport.reads.mock.calls.some(([key, payload, options]) => key === "community.listComments" && payload.postId === postId && options.enabled === true)).toBe(true);
    noPresentationMutations();
  });

  it("retains real reaction, confirmation, hide and irreversible delete actions beside the thread", async () => {
    await mount();
    await click(article().querySelector<HTMLButtonElement>("button[aria-label='React 👍']")!);
    expect(transport.calls["community.react"].mock.calls).toEqual([[{ postId, emoji: "thumbs_up" }]]);
    await click(button("Confirm", article()));
    expect(transport.calls["community.confirm"].mock.calls).toEqual([[{ postId }]]);
    await menuItem("Hide");
    expect(transport.calls["community.delete"].mock.calls).toEqual([[{ postId, hide: true }]]);
    const confirmation = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmation);
    await menuItem("Delete");
    expect(confirmation.mock.calls).toEqual([["Delete this post permanently?"]]);
    expect(transport.calls["community.delete"].mock.calls).toEqual([[{ postId, hide: true }]]);
    confirmation.mockReturnValue(true);
    await menuItem("Delete");
    expect(transport.calls["community.delete"].mock.calls).toEqual([[{ postId, hide: true }], [{ postId, hide: false }]]);
    expect(article().querySelectorAll("[role='listitem']")).toHaveLength(8);
  });

  it("opens the real edit composer and preserves draft privacy and update payload without affecting comments", async () => {
    await mount();
    await input(textarea(), "Keep this unsent comment");
    await menuItem("Edit");
    const dialog = document.querySelector("[role='dialog']")!;
    expect(dialog.textContent).toContain("Edit Post");
    expect(dialog.querySelector<HTMLInputElement>("input[placeholder='Post title...']")!.value).toBe(title);
    expect(dialog.querySelectorAll(".tiptap")).toHaveLength(1);
    expect(dialog.textContent).toContain("Only visible to admins until published");
    expect(dialog.textContent).toContain("Requires confirmation");
    expect(transport.calls["community.update"]).not.toHaveBeenCalled();
    const draftOption = Array.from(dialog.querySelectorAll("p")).find(node => node.textContent === "Save as draft")!.parentElement!.parentElement!;
    await click(draftOption.querySelector<HTMLElement>("[role='switch']")!);
    await click(button("Save Changes", dialog));
    expect(transport.calls["community.update"].mock.calls).toEqual([[{
      postId, category: "business_update", title, bodyHtml: fictionalPost().bodyHtml,
      loomUrl: undefined, isPinned: false, isDraft: true, requiresConfirmation: true,
      supplierSubCategory: undefined, supplierPostType: undefined, imageUrls: undefined, attachmentUrls: undefined,
    }]]);
    expect(transport.calls["community.create"]).not.toHaveBeenCalled();
    expect(transport.calls["community.addComment"]).not.toHaveBeenCalled();
    expect(transport.calls["community.confirm"]).not.toHaveBeenCalled();
    expect(textarea().value).toBe("Keep this unsent comment");
    await act(async () => transport.callbacks["community.update"].onSuccess({ success: true }));
    expect(document.querySelector("[role='dialog']")).toBeNull();
    expect(transport.invalidate.mock.calls).toEqual([["momentum.mine"], ["community.unconfirmedUpdates"], ["community.hub"]]);
    expect(transport.refetch).toHaveBeenCalledTimes(1);
    expect(textarea().value).toBe("Keep this unsent comment");
  });

  it("keeps pending business updates first and marks only an explicitly opened tile as viewed", async () => {
    window.history.replaceState(null, "", "/community");
    await mount();
    const group = container.querySelector("section[aria-labelledby='pending-business-updates']")!;
    expect(container.querySelector("main > section")!.firstElementChild).toBe(group);
    expect(group.querySelectorAll("button")).toHaveLength(4);
    expect(group.querySelector(".grid")!.className).toContain("grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3");
    expect(transport.calls["community.markViewed"]).not.toHaveBeenCalled();
    expect(transport.calls["community.confirm"]).not.toHaveBeenCalled();
    await click(group.querySelector<HTMLButtonElement>("button")!);
    expect(transport.calls["community.markViewed"].mock.calls).toEqual([[{ postId }]]);
    expect(article().querySelector(".community-comment-composer")).toBeTruthy();
    expect(transport.calls["community.confirm"]).not.toHaveBeenCalled();
  });
});

describe("Community — Grok own-content controls", () => {
  function grok() {
    transport.user = { id: 7, role: "super_admin", isActive: true, portalStatus: "active", name: "Fictional Grok", readOnly: true };
  }
  it("retains new-post access but never offers other-author editing or moderation", async () => {
    grok();
    await mount();
    expect(article().querySelector("button[data-slot='dropdown-menu-trigger']")).toBeNull();
    await click(button("New Post"));
    const panel = document.querySelector('[role="dialog"]')!;
    expect(panel.textContent).toContain("publish your own posts or save drafts");
    expect(panel.querySelector('[aria-label="Pin post"]')).toBeNull();
    expect(panel.querySelector('[aria-label="Requires confirmation"]')).toBeNull();
    expect(panel.querySelector('[aria-label="Save as draft"]')).toBeTruthy();
    noPresentationMutations();
  });
  it("offers only Edit on its own post and routes it to the limited composer", async () => {
    grok();
    transport.data["community.get"] = { ...fictionalPost(), authorId: 7 };
    await mount();
    const trigger = article().querySelector<HTMLButtonElement>("button[data-slot='dropdown-menu-trigger']")!;
    await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(Array.from(document.querySelectorAll('[role="menuitem"]')).map(node => node.textContent?.trim())).toEqual(["Edit"]);
    await click(document.querySelector<HTMLElement>('[role="menuitem"]')!);
    const panel = document.querySelector('[role="dialog"]')!;
    expect(panel.textContent).toContain("Edit Post");
    expect(panel.querySelector('[aria-label="Pin post"]')).toBeNull();
    expect(panel.querySelector('[aria-label="Requires confirmation"]')).toBeNull();
    await click(button("Save Changes", panel));
    expect(transport.calls["community.update"]).toHaveBeenCalledWith(expect.objectContaining({ postId, isPinned: undefined, requiresConfirmation: undefined }));
    noPresentationMutations();
  });
  it("opens existing hub posts without triggering a read-only view mutation", async () => {
    grok();
    window.history.replaceState(null, "", "/community");
    await mount();
    const group = container.querySelector("section[aria-labelledby='pending-business-updates']")!;
    await click(group.querySelector<HTMLButtonElement>("button")!);
    expect(article()).toBeTruthy();
    expect(transport.calls["community.markViewed"]).not.toHaveBeenCalled();
    noPresentationMutations();
  });
});
