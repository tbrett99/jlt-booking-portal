// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  query: {} as any,
  mutate: vi.fn(),
  options: {} as any,
  refetch: vi.fn(),
  pending: false,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    membershipPayments: {
      followupDigestStatus: { useQuery: () => mocks.query },
      setFollowupDigest: {
        useMutation: (options: any) => {
          mocks.options = options;
          return { mutate: mocks.mutate, isPending: mocks.pending };
        },
      },
    },
  },
}));
import { PaymentFollowupDigestControls } from "./PaymentFollowupDigestControls";
let container: HTMLDivElement;
let root: Root;
function render() {
  act(() => root.render(React.createElement(PaymentFollowupDigestControls)));
}
function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(el =>
    el.textContent?.includes(label)
  );
  expect(button).toBeDefined();
  act(() => button!.click());
}
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.pending = false;
  mocks.query = {
    isLoading: false,
    isError: false,
    refetch: mocks.refetch,
    data: {
      enabled: false,
      canConfigure: true,
      setupAvailable: true,
      lastRunAt: null,
      lastSuccessAt: null,
      lastError: null,
      deliveryCounts: {},
    },
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
describe("digest controls", () => {
  it("read-only render never provisions or sends", () => {
    render();
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Paused");
    expect(container.textContent).not.toContain("Send now");
  });
  it("only explicit enable click mutates", () => {
    render();
    click("Enable staff reminders");
    expect(mocks.mutate).toHaveBeenCalledWith({ enabled: true });
  });
  it("shows pause for enabled settings", () => {
    mocks.query.data.enabled = true;
    render();
    click("Pause staff reminders");
    expect(mocks.mutate).toHaveBeenCalledWith({ enabled: false });
  });
  it("normal admins cannot configure", () => {
    mocks.query.data.canConfigure = false;
    render();
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain(
      "Only an active super administrator"
    );
  });
  it("setup unavailable disables enable", () => {
    mocks.query.data.setupAvailable = false;
    render();
    expect(container.textContent).toContain("Setup unavailable");
    expect(container.querySelector("button")?.disabled).toBe(true);
  });
  it("allows pause even if scheduler setup is unavailable", () => {
    mocks.query.data.setupAvailable = false;
    mocks.query.data.enabled = true;
    render();
    expect(container.querySelector("button")?.disabled).toBe(false);
  });
  it("keeps review/failure counts and sanitized last error visible", () => {
    mocks.query.data.deliveryCounts = { review: 2, sending: 1, failed: 1 };
    mocks.query.data.lastError = "Review required.";
    render();
    expect(container.textContent).toContain("4 delivery record(s)");
    expect(container.textContent).toContain("Review required.");
    expect(container.querySelectorAll('[role="alert"]').length).toBe(2);
  });
  it("disables concurrent action while pending", () => {
    mocks.pending = true;
    render();
    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(container.textContent).toContain("Updating…");
  });
  it("shows persistent successful pause and refreshes authoritative status", async () => {
    render();
    await act(async () => mocks.options.onSuccess({ enabled: false }));
    expect(container.textContent).toContain("Staff reminders paused.");
    expect(mocks.refetch).toHaveBeenCalled();
  });
  it("preserves visible uncertainty on mutation error and refreshes status", async () => {
    render();
    await act(async () =>
      mocks.options.onError(new Error("private transport"))
    );
    expect(container.textContent).toContain("could not be confirmed");
    expect(container.textContent).not.toContain("private transport");
    expect(mocks.refetch).toHaveBeenCalled();
  });
  it("status failure offers reload but no mutation", () => {
    mocks.query.isError = true;
    mocks.query.data = undefined;
    render();
    expect(container.textContent).toContain("Status unavailable");
    click("Reload status");
    expect(mocks.refetch).toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
  it("incomplete status cannot fabricate enabled state or configure authority", () => {
    mocks.query.data = { items: [], total: 0 };
    render();
    expect(container.textContent).toContain("Status unavailable");
    expect(container.querySelector("button")).toBeNull();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
});
