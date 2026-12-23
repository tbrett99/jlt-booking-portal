// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Keep PostComposer, RichTextEditor/TipTap, and Radix real. Only the tRPC
// transport, notifications, and outbound network boundaries are synthetic.
const transport = vi.hoisted(() => ({
  calls: {} as Record<string, ReturnType<typeof vi.fn>>,
  callbacks: {} as Record<string, any>,
  pending: {} as Record<string, boolean>,
  invalidate: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Network forbidden in PostComposer layout regressions");
  }),
}));
const notifications = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: notifications }));
vi.mock("@/lib/trpc", () => {
  function branch(parts: string[] = []): any {
    return new Proxy(
      {},
      {
        get(_target, property: string) {
          const key = parts.join(".");
          if (property === "useUtils") return () => branch();
          if (property === "invalidate")
            return (...args: any[]) => transport.invalidate(key, ...args);
          if (property === "useMutation")
            return (options: any = {}) => {
              transport.callbacks[key] = options;
              transport.calls[key] ??= vi.fn();
              return {
                mutate: transport.calls[key],
                mutateAsync: transport.calls[key],
                isPending: !!transport.pending[key],
              };
            };
          return branch([...parts, property]);
        },
      }
    );
  }
  return { trpc: branch() };
});

import { PostComposer } from "./PostComposer";

type ComposerProps = React.ComponentProps<typeof PostComposer>;
let root: Root;
let container: HTMLDivElement;
let props: ComposerProps;
const safeImage = "data:image/png;base64,iVBORw0KGgo=";
const safeAttachment = {
  name: "Fictional guide.pdf",
  url: "data:application/pdf;base64,cGRm",
  key: "synthetic-guide",
};
function savedPost(overrides: Record<string, any> = {}) {
  return {
    id: 94005,
    category: "business_update",
    title: "Fictional saved team update",
    bodyHtml: "<p>Existing customer-safe message.</p>",
    loomUrl: "",
    isPinned: false,
    isDraft: false,
    requiresConfirmation: true,
    imageUrls: [],
    attachmentUrls: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  transport.calls = {};
  transport.callbacks = {};
  transport.pending = {};
  props = { isAdmin: true, onClose: vi.fn(), onSuccess: vi.fn() };
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", transport.network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        transport.network();
      }
    }
  );
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        transport.network();
      }
    }
  );
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
    () => {}
  );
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
async function mount(overrides: Partial<ComposerProps> = {}) {
  props = { ...props, ...overrides };
  await act(async () => root.render(<PostComposer {...props} />));
}
function dialog() {
  const node = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(node, "the real portalled Radix dialog").toBeTruthy();
  return node!;
}
function button(label: string, scope: ParentNode = dialog()) {
  const node = Array.from(
    scope.querySelectorAll<HTMLButtonElement>("button")
  ).find(node => node.textContent?.trim() === label);
  expect(node, `button ${label}`).toBeTruthy();
  return node!;
}
async function click(node: HTMLElement) {
  await act(async () => node.click());
}
async function input(node: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function titleInput() {
  return dialog().querySelector<HTMLInputElement>(
    'input[placeholder="Post title..."]'
  )!;
}
function editorNode() {
  return dialog().querySelector<HTMLElement>(".tiptap")!;
}
function editor() {
  // TipTap exposes the actual Editor instance on its contenteditable DOM node.
  // Commands dispatch real ProseMirror transactions and the production onUpdate.
  const instance = (editorNode() as any).editor;
  expect(instance?.view?.dom).toBe(editorNode());
  return instance;
}
async function writeBody(text: string) {
  await act(async () => {
    editor().commands.insertContent(text);
  });
}
function precedes(first: Element, second: Element) {
  expect(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
}
function optionSwitch(label: string) {
  const text = Array.from(dialog().querySelectorAll("p")).find(
    node => node.textContent === label
  );
  const node =
    text?.parentElement?.parentElement?.querySelector<HTMLElement>(
      '[role="switch"]'
    );
  expect(node, `real Radix switch ${label}`).toBeTruthy();
  return node!;
}
function categoryTrigger() {
  return dialog().querySelector<HTMLButtonElement>('[role="combobox"]')!;
}
async function openSelect(trigger: HTMLElement) {
  await act(async () => {
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
  });
  expect(document.querySelector('[role="listbox"]')).toBeTruthy();
}
async function choose(trigger: HTMLElement, label: string) {
  await openSelect(trigger);
  const node = Array.from(
    document.querySelectorAll<HTMLElement>('[role="option"]')
  ).find(node => node.textContent?.trim() === label);
  expect(node, `real Radix option ${label}`).toBeTruthy();
  await click(node!);
}
function noPostWrites() {
  expect(transport.calls["community.create"]).not.toHaveBeenCalled();
  expect(transport.calls["community.update"]).not.toHaveBeenCalled();
}
async function selectFiles(field: HTMLInputElement, files: File[]) {
  Object.defineProperty(field, "files", { configurable: true, value: files });
  await act(async () => {
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function settleUntil(assertion: () => void) {
  let failure: unknown;
  for (let attempt = 0; attempt < 100; attempt++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    try {
      assertion();
      return;
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}
function imageInput() {
  return dialog().querySelector<HTMLInputElement>(
    'input[type="file"][accept="image/*"]'
  )!;
}
function attachmentInput() {
  return dialog().querySelector<HTMLInputElement>(
    'input[type="file"][accept=".pdf,.doc,.docx"]'
  )!;
}

describe("PostComposer — real layout and preserved operations", () => {
  it("keeps a persistent header and footer outside one scrolling body with writing before the publication rail", async () => {
    await mount();
    const panel = dialog();
    expect(panel.classList.contains("community-post-editor")).toBe(true);
    const header = panel.querySelector(".community-post-editor-header")!;
    const body = panel.querySelector(".community-post-editor-body")!;
    const footer = panel.querySelector(".community-post-editor-footer")!;
    expect(header).toBeTruthy();
    expect(body).toBeTruthy();
    expect(footer).toBeTruthy();
    expect(header.parentElement).toBe(panel);
    expect(body.parentElement).toBe(panel);
    expect(footer.parentElement).toBe(panel);
    expect(header.nextElementSibling).toBe(body);
    expect(body.nextElementSibling).toBe(footer);
    expect(body.contains(header)).toBe(false);
    expect(body.contains(footer)).toBe(false);
    expect(
      header.querySelector('[data-slot="dialog-title"]')?.textContent
    ).toBe("New Post");
    const grid = body.querySelector(".community-post-editor-layout")!;
    expect(grid).toBeTruthy();
    const writing = grid.querySelector(
      'section[aria-labelledby="post-writing-heading"]'
    )!;
    const rail = grid.querySelector(
      'aside[aria-label="Post audience and publication"]'
    )!;
    expect(writing.querySelector("#post-writing-heading")?.textContent).toBe(
      "Write your post"
    );
    precedes(writing, rail);
    expect(writing.contains(editorNode())).toBe(true);
    expect(rail.contains(editorNode())).toBe(false);
    expect(footer.contains(button("Publish"))).toBe(true);
    expect(footer.contains(button("Cancel"))).toBe(true);
    noPostWrites();
  });

  it("associates the title label and keeps one real, spacious TipTap editor and its complete toolbar", async () => {
    await mount();
    const field = titleInput();
    expect(field.id).toBe("community-post-title");
    expect(
      dialog().querySelector<HTMLLabelElement>(
        'label[for="community-post-title"]'
      )?.textContent
    ).toBe("Title");
    const rich = dialog().querySelector(".community-post-rich-editor")!;
    expect(rich).toBeTruthy();
    expect(dialog().querySelectorAll(".tiptap")).toHaveLength(1);
    expect(dialog().querySelectorAll('[contenteditable="true"]')).toHaveLength(
      1
    );
    expect(rich.contains(editorNode())).toBe(true);
    expect(editorNode().parentElement!.style.minHeight).toBe("260px");
    expect(
      editorNode().querySelector("p")?.getAttribute("data-placeholder")
    ).toBe("Write your post...");
    const titles = Array.from(
      rich.querySelectorAll<HTMLButtonElement>("button[title]")
    ).map(node => node.title);
    expect(titles).toEqual([
      "Bold",
      "Italic",
      "Underline",
      "Heading 2",
      "Heading 3",
      "Bullet list",
      "Numbered list",
      "Insert link",
      "Embed Loom video",
      "Undo",
      "Redo",
    ]);
    precedes(
      rich,
      dialog().querySelector(
        'aside[aria-label="Post audience and publication"]'
      )!
    );
    noPostWrites();
  });

  it("edits and formats through the actual TipTap toolbar without losing content when publication options change", async () => {
    await mount();
    await input(titleInput(), "Working fictional draft");
    await writeBody("Thoughtful fictional message");
    const node = editorNode();
    await act(async () =>
      editor().commands.setTextSelection({ from: 1, to: 29 })
    );
    await click(dialog().querySelector<HTMLElement>('button[title="Bold"]')!);
    expect(editor().getHTML()).toBe(
      "<p><strong>Thoughtful fictional message</strong></p>"
    );
    await click(
      dialog().querySelector<HTMLElement>('button[title="Heading 2"]')!
    );
    // StarterKit inserts a trailing paragraph after a final heading.
    expect(editor().getHTML()).toBe(
      "<h2><strong>Thoughtful fictional message</strong></h2><p></p>"
    );
    await click(optionSwitch("Save as draft"));
    expect(optionSwitch("Save as draft").getAttribute("aria-checked")).toBe(
      "true"
    );
    expect(dialog().textContent).toContain(
      "Only visible to admins until published"
    );
    expect(button("Save Draft").disabled).toBe(false);
    await choose(categoryTrigger(), "Agent Win");
    expect(dialog().textContent).not.toContain("Requires confirmation");
    expect(editorNode()).toBe(node);
    expect(titleInput().value).toBe("Working fictional draft");
    expect(editor().getHTML()).toBe(
      "<h2><strong>Thoughtful fictional message</strong></h2><p></p>"
    );
    expect(dialog().querySelectorAll(".tiptap")).toHaveLength(1);
    noPostWrites();
  });

  it("retains title/content validation without invoking either post mutation", async () => {
    await mount();
    await click(button("Publish"));
    expect(notifications.error).toHaveBeenLastCalledWith("Please add a title");
    await input(titleInput(), "  A fictional title  ");
    await click(button("Publish"));
    expect(notifications.error).toHaveBeenLastCalledWith(
      "Please add some content"
    );
    await writeBody("A real editor transaction");
    await input(titleInput(), "   ");
    await click(button("Publish"));
    expect(notifications.error).toHaveBeenLastCalledWith("Please add a title");
    noPostWrites();
  });

  it("preserves the exact admin create payload, draft privacy, pin/confirmation and success/error callbacks", async () => {
    await mount();
    await input(titleInput(), "  Fictional admin update  ");
    await writeBody("A customer-safe admin message.");
    await input(
      dialog().querySelector<HTMLInputElement>(
        'input[placeholder="https://www.loom.com/share/..."]'
      )!,
      "https://www.loom.com/share/fictional123"
    );
    await click(optionSwitch("Pin post"));
    await click(optionSwitch("Save as draft"));
    await click(optionSwitch("Requires confirmation"));
    await click(button("Save Draft"));
    expect(transport.calls["community.create"].mock.calls).toEqual([
      [
        {
          category: "business_update",
          title: "Fictional admin update",
          bodyHtml: "<p>A customer-safe admin message.</p>",
          loomUrl: "https://www.loom.com/share/fictional123",
          isPinned: true,
          isDraft: true,
          requiresConfirmation: true,
          supplierSubCategory: undefined,
          supplierPostType: undefined,
          imageUrls: undefined,
          attachmentUrls: undefined,
        },
      ],
    ]);
    expect(transport.calls["community.update"]).not.toHaveBeenCalled();
    expect(props.onSuccess).not.toHaveBeenCalled();
    expect(transport.invalidate).not.toHaveBeenCalled();
    await act(async () =>
      transport.callbacks["community.create"].onError(
        new Error("Synthetic create error")
      )
    );
    expect(notifications.error).toHaveBeenLastCalledWith(
      "Synthetic create error"
    );
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onSuccess).not.toHaveBeenCalled();
    expect(titleInput().value).toBe("  Fictional admin update  ");
    await act(async () =>
      transport.callbacks["community.create"].onSuccess({ id: 123 })
    );
    expect(transport.invalidate.mock.calls).toEqual([["momentum.mine"]]);
    expect(notifications.success).toHaveBeenCalledWith("Post published!");
    expect(props.onSuccess).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("restricts agents to the original two categories, three images and no attachments/admin controls", async () => {
    await mount({ isAdmin: false });
    expect(categoryTrigger().textContent).toBe("Agent Win");
    expect(dialog().textContent).toContain("optional, max 3");
    expect(dialog().querySelectorAll('input[type="file"]')).toHaveLength(1);
    expect(attachmentInput()).toBeNull();
    expect(dialog().querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(dialog().textContent).not.toContain("Admin Options");
    expect(dialog().textContent).not.toContain(
      "Only visible to admins until published"
    );
    await openSelect(categoryTrigger());
    expect(
      Array.from(document.querySelectorAll('[role="option"]')).map(
        node => node.textContent
      )
    ).toEqual(["Agent Win", "JLT Stay & Story"]);
    await click(
      Array.from(
        document.querySelectorAll<HTMLElement>('[role="option"]')
      ).find(node => node.textContent === "JLT Stay & Story")!
    );
    await input(titleInput(), "  Fictional agent story  ");
    await writeBody("A helpful stay story.");
    await click(button("Publish"));
    expect(transport.calls["community.create"].mock.calls).toEqual([
      [
        {
          category: "jlt_stay_story",
          title: "Fictional agent story",
          bodyHtml: "<p>A helpful stay story.</p>",
          loomUrl: undefined,
          isPinned: undefined,
          isDraft: undefined,
          requiresConfirmation: undefined,
          supplierSubCategory: undefined,
          supplierPostType: undefined,
          imageUrls: undefined,
          attachmentUrls: undefined,
        },
      ],
    ]);
    expect(transport.calls["community.update"]).not.toHaveBeenCalled();
  });

  it("retains all admin categories and conditional supplier/confirmation fields with exact supplier payload", async () => {
    await mount();
    expect(dialog().textContent).toContain("optional, max 5");
    expect(dialog().querySelectorAll('input[type="file"]')).toHaveLength(2);
    await openSelect(categoryTrigger());
    expect(
      Array.from(document.querySelectorAll('[role="option"]')).map(
        node => node.textContent
      )
    ).toEqual([
      "Business Update",
      "Supplier News & Deals",
      "News & Announcements",
      "Agent Win",
      "JLT Stay & Story",
      "Events",
      "Training & Webinars",
      "Mindset",
      "First Class Lounge",
    ]);
    await click(
      Array.from(
        document.querySelectorAll<HTMLElement>('[role="option"]')
      ).find(node => node.textContent === "Supplier News & Deals")!
    );
    expect(dialog().textContent).not.toContain("Requires confirmation");
    let triggers = dialog().querySelectorAll<HTMLElement>('[role="combobox"]');
    expect(triggers).toHaveLength(3);
    await choose(triggers[1], "Deal");
    triggers = dialog().querySelectorAll<HTMLElement>('[role="combobox"]');
    await choose(triggers[2], "Cruise");
    await input(titleInput(), "Fictional supplier offer");
    await writeBody("A fictional supplier message.");
    await click(button("Publish"));
    expect(transport.calls["community.create"].mock.calls).toEqual([
      [
        {
          category: "supplier_news_deals",
          title: "Fictional supplier offer",
          bodyHtml: "<p>A fictional supplier message.</p>",
          loomUrl: undefined,
          isPinned: false,
          isDraft: false,
          requiresConfirmation: false,
          supplierSubCategory: "cruise",
          supplierPostType: "deal",
          imageUrls: undefined,
          attachmentUrls: undefined,
        },
      ],
    ]);
    await choose(categoryTrigger(), "Business Update");
    expect(dialog().querySelectorAll('[role="combobox"]')).toHaveLength(1);
    expect(optionSwitch("Requires confirmation")).toBeTruthy();
    await click(button("Publish"));
    expect(transport.calls["community.create"].mock.calls[1]).toEqual([
      {
        category: "business_update",
        title: "Fictional supplier offer",
        bodyHtml: "<p>A fictional supplier message.</p>",
        loomUrl: undefined,
        isPinned: false,
        isDraft: false,
        requiresConfirmation: false,
        supplierSubCategory: undefined,
        supplierPostType: undefined,
        imageUrls: undefined,
        attachmentUrls: undefined,
      },
    ]);
  });

  it("keeps preferred-partner spotlight auto-pinning even when the visible pin switch is off", async () => {
    await mount({ defaultCategory: "supplier_news_deals" });
    await choose(
      dialog().querySelectorAll<HTMLElement>('[role="combobox"]')[1],
      "⭐ Preferred Partner Spotlight"
    );
    expect(optionSwitch("Pin post").getAttribute("aria-checked")).toBe("false");
    await input(titleInput(), "Fictional partner spotlight");
    await writeBody("A fictional partner message.");
    await click(button("Publish"));
    expect(transport.calls["community.create"].mock.calls).toEqual([
      [
        {
          category: "supplier_news_deals",
          title: "Fictional partner spotlight",
          bodyHtml: "<p>A fictional partner message.</p>",
          loomUrl: undefined,
          isPinned: true,
          isDraft: false,
          requiresConfirmation: false,
          supplierSubCategory: undefined,
          supplierPostType: "preferred_partner_spotlight",
          imageUrls: undefined,
          attachmentUrls: undefined,
        },
      ],
    ]);
  });

  it("preserves initial content/media, exact update payload and update success/error behavior", async () => {
    const original = savedPost({
      loomUrl: "https://www.loom.com/share/fictional456",
      imageUrls: [safeImage],
      attachmentUrls: [safeAttachment],
      isPinned: true,
    });
    await mount({ initialData: original });
    expect(
      dialog().querySelector('[data-slot="dialog-title"]')?.textContent
    ).toBe("Edit Post");
    expect(editor().getHTML()).toBe(original.bodyHtml);
    expect(titleInput().value).toBe(original.title);
    expect(dialog().querySelectorAll("img")).toHaveLength(1);
    expect(dialog().textContent).toContain(safeAttachment.name);
    await input(titleInput(), "  Revised fictional title  ");
    await click(optionSwitch("Save as draft"));
    await click(button("Save Changes"));
    expect(transport.calls["community.update"].mock.calls).toEqual([
      [
        {
          postId: original.id,
          category: "business_update",
          title: "Revised fictional title",
          bodyHtml: original.bodyHtml,
          loomUrl: original.loomUrl,
          isPinned: true,
          isDraft: true,
          requiresConfirmation: true,
          supplierSubCategory: undefined,
          supplierPostType: undefined,
          imageUrls: [safeImage],
          attachmentUrls: [safeAttachment],
        },
      ],
    ]);
    expect(transport.calls["community.create"]).not.toHaveBeenCalled();
    await act(async () =>
      transport.callbacks["community.update"].onError(
        new Error("Synthetic update error")
      )
    );
    expect(notifications.error).toHaveBeenLastCalledWith(
      "Synthetic update error"
    );
    expect(props.onSuccess).not.toHaveBeenCalled();
    expect(transport.invalidate).not.toHaveBeenCalled();
    expect(titleInput().value).toBe("  Revised fictional title  ");
    await act(async () =>
      transport.callbacks["community.update"].onSuccess({ success: true })
    );
    expect(transport.invalidate.mock.calls).toEqual([["momentum.mine"]]);
    expect(notifications.success).toHaveBeenCalledWith("Post updated!");
    expect(props.onSuccess).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it.each(["community.create", "community.update"])(
    "disables footer submission and Cancel while %s is pending without losing editor state",
    async key => {
      await mount({ initialData: savedPost() });
      await input(titleInput(), "Unsent fictional edit");
      const node = editorNode();
      transport.pending[key] = true;
      await mount();
      expect(button("Saving...").disabled).toBe(true);
      expect(button("Cancel").disabled).toBe(true);
      await click(button("Saving..."));
      await click(button("Cancel"));
      noPostWrites();
      expect(props.onClose).not.toHaveBeenCalled();
      expect(editorNode()).toBe(node);
      expect(titleInput().value).toBe("Unsent fictional edit");
      transport.pending[key] = false;
      await mount();
      expect(button("Save Changes").disabled).toBe(false);
      expect(button("Cancel").disabled).toBe(false);
    }
  );

  it("retains direct Cancel, Escape and Radix close behavior after editing with no new dirty-confirm policy", async () => {
    await mount();
    await input(titleInput(), "Unsent fictional title");
    await writeBody("Unsent real editor content");
    await click(button("Cancel"));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    expect(props.onClose).toHaveBeenCalledTimes(2);
    await click(
      dialog().querySelector<HTMLElement>('[data-slot="dialog-close"]')!
    );
    expect(props.onClose).toHaveBeenCalledTimes(3);
    expect(props.onSuccess).not.toHaveBeenCalled();
    noPostWrites();
  });

  it.each([
    { isAdmin: true, limit: 5 },
    { isAdmin: false, limit: 3 },
  ])(
    "enforces the original $limit-image cap for isAdmin=$isAdmin before upload",
    async ({ isAdmin, limit }) => {
      await mount({
        isAdmin,
        initialData: savedPost({
          category: isAdmin ? "business_update" : "agent_win",
          imageUrls: Array(limit).fill(safeImage),
        }),
      });
      expect(dialog().querySelectorAll("img")).toHaveLength(limit);
      expect(button("Add Images").disabled).toBe(true);
      await selectFiles(imageInput(), [
        new File(["fictional"], "overflow.png", { type: "image/png" }),
      ]);
      expect(notifications.error).toHaveBeenCalledWith(
        `Maximum ${limit} images allowed`
      );
      expect(
        transport.calls["community.uploadAttachment"]
      ).not.toHaveBeenCalled();
      const remove = dialog()
        .querySelector("img")!
        .parentElement!.querySelector<HTMLElement>("button")!;
      await click(remove);
      expect(dialog().querySelectorAll("img")).toHaveLength(limit - 1);
      expect(button("Add Images").disabled).toBe(false);
      noPostWrites();
    }
  );

  it("uses real FileReader and the exact upload payload, disables upload/submission, then includes the uploaded image", async () => {
    await mount();
    await input(titleInput(), "Fictional upload post");
    await writeBody("A fictional image message.");
    let finish!: (value: { url: string; key: string }) => void;
    transport.calls["community.uploadAttachment"].mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    await selectFiles(imageInput(), [
      new File(["abc"], "fictional.png", { type: "image/png" }),
    ]);
    await settleUntil(() =>
      expect(
        transport.calls["community.uploadAttachment"]
      ).toHaveBeenCalledTimes(1)
    );
    expect(transport.calls["community.uploadAttachment"].mock.calls).toEqual([
      [
        {
          fileName: "fictional.png",
          mimeType: "image/png",
          base64Data: "YWJj",
        },
      ],
    ]);
    expect(button("Publish").disabled).toBe(true);
    const uploadButtons = Array.from(
      dialog().querySelectorAll<HTMLButtonElement>("button")
    ).filter(node => node.textContent?.trim() === "Uploading...");
    expect(uploadButtons).toHaveLength(2);
    expect(uploadButtons.every(node => node.disabled)).toBe(true);
    // Existing behavior deliberately disables Cancel for mutations, not uploads.
    expect(button("Cancel").disabled).toBe(false);
    await click(button("Publish"));
    noPostWrites();
    await act(async () => finish({ url: safeImage, key: "synthetic-image" }));
    await settleUntil(() => expect(button("Add Images").disabled).toBe(false));
    expect(dialog().querySelectorAll("img")).toHaveLength(1);
    expect(imageInput().value).toBe("");
    await click(button("Publish"));
    expect(transport.calls["community.create"].mock.calls).toEqual([
      [
        {
          category: "business_update",
          title: "Fictional upload post",
          bodyHtml: "<p>A fictional image message.</p>",
          loomUrl: undefined,
          isPinned: false,
          isDraft: false,
          requiresConfirmation: false,
          supplierSubCategory: undefined,
          supplierPostType: undefined,
          imageUrls: [safeImage],
          attachmentUrls: undefined,
        },
      ],
    ]);
  });
});

describe("PostComposer — Grok limited content access", () => {
  it("publishes ordinary content while hiding moderation and retaining all staff categories", async () => {
    await mount({ contentOnly: true });
    expect(dialog().textContent).toContain(
      "publish your own posts or save drafts"
    );
    expect(dialog().querySelector('[aria-label="Pin post"]')).toBeNull();
    expect(
      dialog().querySelector('[aria-label="Requires confirmation"]')
    ).toBeNull();
    expect(optionSwitch("Save as draft")).toBeTruthy();
    expect(button("Add Images").disabled).toBe(true);
    expect(button("Add Attachment").disabled).toBe(true);
    await openSelect(categoryTrigger());
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(9);
    await click(
      Array.from(
        document.querySelectorAll<HTMLElement>('[role="option"]')
      ).find(node => node.textContent === "Business Update")!
    );
    await input(titleInput(), "  Fictional bot update  ");
    await writeBody("A fictional ordinary update.");
    await click(button("Publish"));
    expect(transport.calls["community.create"].mock.calls).toEqual([
      [
        {
          category: "business_update",
          title: "Fictional bot update",
          bodyHtml: "<p>A fictional ordinary update.</p>",
          loomUrl: undefined,
          isPinned: undefined,
          isDraft: false,
          requiresConfirmation: undefined,
          supplierSubCategory: undefined,
          supplierPostType: undefined,
          imageUrls: undefined,
          attachmentUrls: undefined,
        },
      ],
    ]);
    expect(transport.calls["community.update"]).not.toHaveBeenCalled();
  });

  it("saves a bot draft through the existing editor without pinning or mandatory confirmations", async () => {
    await mount({ contentOnly: true });
    await input(titleInput(), "Fictional bot draft");
    await writeBody("An unsent fictional draft.");
    await click(optionSwitch("Save as draft"));
    await click(button("Save Draft"));
    expect(transport.calls["community.create"]).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Fictional bot draft",
        bodyHtml: "<p>An unsent fictional draft.</p>",
        isDraft: true,
        isPinned: undefined,
        requiresConfirmation: undefined,
      })
    );
  });

  it("edits existing own content without copying saved moderation flags into the update", async () => {
    const original = savedPost({ isPinned: true, requiresConfirmation: true });
    await mount({ contentOnly: true, initialData: original });
    await input(titleInput(), "Revised fictional own post");
    await click(button("Save Changes"));
    expect(transport.calls["community.update"]).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: original.id,
        title: "Revised fictional own post",
        bodyHtml: original.bodyHtml,
        isPinned: undefined,
        requiresConfirmation: undefined,
      })
    );
    expect(transport.calls["community.create"]).not.toHaveBeenCalled();
  });

  it("does not auto-pin bot preferred-partner spotlight posts", async () => {
    await mount({ contentOnly: true, defaultCategory: "supplier_news_deals" });
    await choose(
      dialog().querySelectorAll<HTMLElement>('[role="combobox"]')[1],
      "⭐ Preferred Partner Spotlight"
    );
    await input(titleInput(), "Fictional bot spotlight");
    await writeBody("A fictional supplier message.");
    await click(button("Publish"));
    expect(transport.calls["community.create"]).toHaveBeenCalledWith(
      expect.objectContaining({
        supplierPostType: "preferred_partner_spotlight",
        isPinned: undefined,
        requiresConfirmation: undefined,
      })
    );
  });

  it("blocks uploads even when a synthetic file-change event bypasses disabled buttons", async () => {
    await mount({ contentOnly: true });
    await selectFiles(imageInput(), [
      new File(["fictional"], "example.png", { type: "image/png" }),
    ]);
    await selectFiles(attachmentInput(), [
      new File(["fictional"], "example.pdf", { type: "application/pdf" }),
    ]);
    expect(
      transport.calls["community.uploadAttachment"]
    ).not.toHaveBeenCalled();
    noPostWrites();
  });
});

describe("PostComposer — reviewed supplier offer sharing", () => {
  const offerId = "d10cc6da-8250-40ee-a0fb-fef96397530b";
  const newDraft = {
    title: "Fictional supplier — customer promotion",
    bodyHtml: `<p>A customer promotion is available.</p><p><a href="/incentives?offerId=${offerId}">View offer and full terms</a></p>`,
    category: "supplier_news_deals" as const,
    supplierPostType: "deal" as const,
  };

  it("opens a prefilled new supplier deal without a create, update, upload or notification", async () => {
    await mount({ newDraft });
    expect(
      dialog().querySelector('[data-slot="dialog-title"]')?.textContent
    ).toBe("New Post");
    expect(titleInput().value).toBe(newDraft.title);
    expect(categoryTrigger().textContent).toBe("Supplier News & Deals");
    expect(dialog().querySelectorAll('[role="combobox"]')[1].textContent).toBe(
      "Deal"
    );
    expect(editorNode().querySelector("a")?.getAttribute("href")).toBe(
      `/incentives?offerId=${offerId}`
    );
    expect(dialog().textContent).toContain("Nothing has been posted yet");
    expect(dialog().textContent).toContain(
      "Access details and files stay on the linked offer"
    );
    noPostWrites();
    expect(
      transport.calls["community.uploadAttachment"]
    ).not.toHaveBeenCalled();
    expect(notifications.success).not.toHaveBeenCalled();
    expect(transport.callbacks["community.create"].retry).toBe(false);
  });

  it("publishes an explicitly edited share as a new deal and blocks same-turn double clicks", async () => {
    await mount({ newDraft });
    await input(titleInput(), "Reviewed customer promotion");
    await act(async () => {
      button("Publish").click();
      button("Publish").click();
    });
    expect(transport.calls["community.create"]).toHaveBeenCalledTimes(1);
    expect(transport.calls["community.create"]).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Reviewed customer promotion",
        category: "supplier_news_deals",
        supplierPostType: "deal",
        isDraft: false,
        isPinned: false,
        requiresConfirmation: false,
        attachmentUrls: undefined,
        imageUrls: undefined,
      })
    );
    expect(
      transport.calls["community.create"].mock.calls[0][0]
    ).not.toHaveProperty("postId");
    expect(transport.calls["community.update"]).not.toHaveBeenCalled();
    expect(props.onSuccess).not.toHaveBeenCalled();
  });

  it("can explicitly save the prepared community draft without publishing or editing an existing post", async () => {
    await mount({ newDraft });
    await click(optionSwitch("Save as draft"));
    noPostWrites();
    await click(button("Save Draft"));
    expect(transport.calls["community.create"]).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "supplier_news_deals",
        supplierPostType: "deal",
        title: newDraft.title,
        isDraft: true,
      })
    );
    expect(transport.calls["community.update"]).not.toHaveBeenCalled();
  });

  it("cancels an unsent supplier share without any publication, draft save or upload", async () => {
    await mount({ newDraft });
    await input(titleInput(), "Unsent review change");
    await click(button("Cancel"));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    noPostWrites();
    expect(
      transport.calls["community.uploadAttachment"]
    ).not.toHaveBeenCalled();
    expect(notifications.success).not.toHaveBeenCalled();
  });

  it("keeps the established existing-post edit path when no supplier-share draft is supplied", async () => {
    await mount({ initialData: savedPost() });
    await click(button("Save Changes"));
    expect(transport.calls["community.update"]).toHaveBeenCalledWith(
      expect.objectContaining({ postId: 94005 })
    );
    expect(transport.calls["community.create"]).not.toHaveBeenCalled();
    expect(transport.callbacks["community.update"].retry).toBe(false);
  });
});

describe("PostComposer — uncertain supplier-share outcomes", () => {
  it("retains a potentially submitted share and blocks explicit repeat after an unknown server outcome", async () => {
    await mount({
      newDraft: {
        category: "supplier_news_deals",
        supplierPostType: "deal",
        title: "Unconfirmed fictional share",
        bodyHtml: "<p>Keep this review text.</p>",
      },
    });
    await click(button("Publish"));
    await act(async () => {
      transport.callbacks["community.create"].onError(
        new Error("Synthetic unknown outcome")
      );
      transport.callbacks["community.create"].onSettled();
    });
    expect(titleInput().value).toBe("Unconfirmed fictional share");
    expect(editor().getHTML()).toBe("<p>Keep this review text.</p>");
    expect(dialog().textContent).toContain(
      "Check Community before preparing another share"
    );
    expect(button("Publish").disabled).toBe(true);
    await click(button("Publish"));
    expect(transport.calls["community.create"]).toHaveBeenCalledTimes(1);
    expect(transport.calls["community.update"]).not.toHaveBeenCalled();
    expect(props.onSuccess).not.toHaveBeenCalled();
  });
});
