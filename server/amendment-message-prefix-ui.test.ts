// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Render the actual component and Radix dialog; only the external tRPC hooks
// and toast are synthetic. Mutation settlement is held until each test allows it.
type Message = {
  id: number;
  authorName: string;
  content: string;
  createdAt: string;
};
type Payload = {
  bookingId: number;
  amendmentId: number;
  content: string;
  isInternal: boolean;
};
const transport = vi.hoisted(() => ({
  messages: [] as Message[],
  query: vi.fn(),
  mutate: vi.fn<(input: Payload) => void>(),
  byAmendmentInvalidate: vi.fn(),
  listInvalidate: vi.fn(),
  allThreadsInvalidate: vi.fn(),
  settle: undefined as ((error?: Error) => Promise<void>) | undefined,
}));
vi.mock("@/lib/trpc", async () => {
  const { useState } = await import("react");
  return {
    trpc: {
      useUtils: () => ({
        notes: {
          byAmendment: { invalidate: transport.byAmendmentInvalidate },
          list: { invalidate: transport.listInvalidate },
          allThreads: { invalidate: transport.allThreadsInvalidate },
        },
      }),
      notes: {
        byAmendment: {
          useQuery: (input: { amendmentId: number }) => {
            transport.query(input);
            return { data: transport.messages };
          },
        },
        add: {
          useMutation: (options: {
            onSuccess: () => Promise<void>;
            onError: (error: Error) => void;
          }) => {
            const [isPending, setPending] = useState(false);
            transport.mutate.mockImplementation(() => {
              setPending(true);
              transport.settle = async (error?: Error) => {
                if (error) options.onError(error);
                else await options.onSuccess();
                setPending(false);
              };
            });
            return { mutate: transport.mutate, isPending };
          },
        },
      },
    },
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import AmendmentMessageThread from "../client/src/components/AmendmentMessageThread";
import { toast } from "sonner";

const BOOKING_ID = 481;
const AMENDMENT_ID = 73;
let host: HTMLDivElement;
let root: Root;
let previousReact: unknown;
let previousAct: unknown;

async function render(compact = false) {
  await act(async () => {
    root.render(
      React.createElement(AmendmentMessageThread, {
        bookingId: BOOKING_ID,
        amendmentId: AMENDMENT_ID,
        compact,
      })
    );
  });
  expect(transport.query).toHaveBeenCalledWith({ amendmentId: AMENDMENT_ID });
}
function button(
  text: string,
  scope: ParentNode = document.body
): HTMLButtonElement {
  const found = [...scope.querySelectorAll("button")].find(
    element => element.textContent?.trim() === text
  );
  expect(found, `Expected button ${text}`).toBeTruthy();
  return found!;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
  });
}
function draft(): HTMLTextAreaElement {
  const element = document.querySelector<HTMLTextAreaElement>(
    '[role="dialog"] textarea'
  );
  expect(element).not.toBeNull();
  return element!;
}
async function type(value: string) {
  await act(async () => {
    const input = draft();
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(draft().value).toBe(value);
}
async function settle(error?: Error) {
  expect(transport.settle).toBeDefined();
  await act(async () => {
    await transport.settle!(error);
  });
}
function expectPayload(content: string) {
  expect(transport.mutate.mock.calls).toEqual([
    [
      {
        bookingId: BOOKING_ID,
        amendmentId: AMENDMENT_ID,
        content,
        isInternal: false,
      },
    ],
  ]);
  expect(document.querySelectorAll("a")).toHaveLength(0);
}
function expectNoInvalidations() {
  expect(transport.byAmendmentInvalidate).not.toHaveBeenCalled();
  expect(transport.listInvalidate).not.toHaveBeenCalled();
  expect(transport.allThreadsInvalidate).not.toHaveBeenCalled();
}

beforeEach(() => {
  previousReact = (globalThis as any).React;
  previousAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  // Existing TSX is compiled with the classic JSX runtime by the test config.
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  transport.messages = [];
  transport.settle = undefined;
  transport.byAmendmentInvalidate.mockResolvedValue(undefined);
  transport.listInvalidate.mockResolvedValue(undefined);
  transport.allThreadsInvalidate.mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  (globalThis as any).React = previousReact;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousAct;
});

describe("rendered amendment message prefix", () => {
  it("sends an exact amendment-prefixed payload from Message agent without adding a booking reference or link", async () => {
    await render();
    await click("Message agent");
    await type("  Please confirm the revised itinerary.  ");
    await click("Send message");
    expectPayload("[Amendment] Please confirm the revised itinerary.");
    expectNoInvalidations();
  });

  it("preserves multiline attachment text and internal whitespace after the existing outer trim", async () => {
    await render(true);
    await click("Message agent");
    const body =
      "Please review  the documents.\n\nAttachments:\n  itinerary.pdf\n  invoice.pdf\t(updated)";
    await type(` \n\t${body}\n  `);
    await click("Send message");
    expectPayload(`[Amendment] ${body}`);
  });

  it("renders saved ordinary and already-prefixed messages verbatim without read-time prefixing or links", async () => {
    const saved = [
      "Ordinary saved message\n  Keep this spacing.",
      "[Amendment] Already labelled\nAttachment: itinerary.pdf",
    ];
    transport.messages = saved.map((content, index) => ({
      id: index + 1,
      authorName: `Saved Author ${index + 1}`,
      content,
      createdAt: "2026-11-19T12:00:00Z",
    }));
    await render();
    const bodies = [...host.querySelectorAll("p.whitespace-pre-wrap")].map(
      element => element.textContent
    );
    expect(bodies).toEqual(saved);
    expect(host.textContent).toContain("Amendment messages (2)");
    expect(host.textContent).not.toContain("[Amendment] [Amendment]");
    expect(document.querySelectorAll("a")).toHaveLength(0);
    expect(transport.mutate).not.toHaveBeenCalled();
    expectNoInvalidations();
  });

  it("keeps empty and whitespace-only drafts disabled without submitting", async () => {
    await render();
    await click("Message agent");
    expect(button("Send message").disabled).toBe(true);
    await click("Send message");
    await type(" \n\t  ");
    expect(button("Send message").disabled).toBe(true);
    await click("Send message");
    expect(transport.mutate).not.toHaveBeenCalled();
    expectNoInvalidations();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("prevents another submission while pending and keeps success clearing and all three invalidations unchanged", async () => {
    await render();
    await click("Message agent");
    await type("Ready to proceed");
    expect(button("Send message").disabled).toBe(false);
    await click("Send message");
    expect(button("Send message").disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    expect(draft().value).toBe("Ready to proceed");
    await click("Send message");
    expectPayload("[Amendment] Ready to proceed");
    expectNoInvalidations();
    expect(toast.success).not.toHaveBeenCalled();

    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(transport.byAmendmentInvalidate.mock.calls).toEqual([
      [{ amendmentId: AMENDMENT_ID }],
    ]);
    expect(transport.listInvalidate.mock.calls).toEqual([
      [{ bookingId: BOOKING_ID }],
    ]);
    expect(transport.allThreadsInvalidate.mock.calls).toEqual([[]]);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith(
      "Message sent to the agent and added to the booking Messages thread"
    );
    expect(toast.error).not.toHaveBeenCalled();
    await click("Message agent");
    expect(draft().value).toBe("");
    expect(button("Send message").disabled).toBe(true);
  });

  it("retains the original draft after failure and retries with one send-time prefix", async () => {
    await render();
    await click("Message agent");
    const original = "  Please retry\n  attachment.pdf  ";
    await type(original);
    await click("Send message");
    expectPayload("[Amendment] Please retry\n  attachment.pdf");
    await settle(new Error("Synthetic delivery failed"));
    expect(draft().value).toBe(original);
    expect(button("Send message").disabled).toBe(false);
    expect(button("Cancel").disabled).toBe(false);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Synthetic delivery failed");
    expect(toast.success).not.toHaveBeenCalled();
    expectNoInvalidations();
    await click("Send message");
    expect(transport.mutate.mock.calls).toEqual([
      [
        {
          bookingId: BOOKING_ID,
          amendmentId: AMENDMENT_ID,
          content: "[Amendment] Please retry\n  attachment.pdf",
          isInternal: false,
        },
      ],
      [
        {
          bookingId: BOOKING_ID,
          amendmentId: AMENDMENT_ID,
          content: "[Amendment] Please retry\n  attachment.pdf",
          isInternal: false,
        },
      ],
    ]);
    expect(draft().value).toBe(original);
  });
});
