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
  mocks.refetch.mockReset();
  mocks.pending = false;
  mocks.query = {
    isLoading: false,
    isFetching: false,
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

  it("replaces initial uncertainty with freshly confirmed paused status after an error", async () => {
    mocks.query.data.enabled = true;
    mocks.query.data.lastError = "DIGEST_CREATE_UNAUTHORIZED";
    let resolve!: (result: unknown) => void;
    mocks.refetch.mockReturnValue(
      new Promise(result => {
        resolve = result;
      })
    );
    render();
    let completion!: Promise<void>;
    act(() => {
      completion = mocks.options.onError(new Error("private transport"));
    });
    expect(container.textContent).toContain("could not be confirmed");
    await act(async () => {
      const data = { ...mocks.query.data, enabled: false };
      mocks.query.data = data;
      resolve({ isSuccess: true, status: "success", data });
      await completion;
    });
    expect(container.textContent).toContain(
      "Current reminder status is confirmed as Paused."
    );
    expect(container.textContent).toContain("DIGEST_CREATE_UNAUTHORIZED");
    expect(container.textContent).not.toContain("could not be confirmed");
    expect(container.textContent).not.toContain("Staff reminders paused.");
    expect(container.textContent).not.toContain("private transport");
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("reports freshly confirmed enabled status without claiming the requested update succeeded", async () => {
    render();
    mocks.refetch.mockResolvedValue({
      isSuccess: true,
      status: "success",
      data: { ...mocks.query.data, enabled: true },
    });
    await act(async () => mocks.options.onError(new Error("denied")));
    expect(container.textContent).toContain("The update returned an error.");
    expect(container.textContent).toContain(
      "Current reminder status is confirmed as Enabled."
    );
    expect(container.textContent).not.toContain("could not be confirmed");
    expect(container.textContent).not.toContain(
      "Daily staff reminders enabled."
    );
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it.each([
    ["missing result", undefined],
    ["missing data", { isSuccess: true, status: "success" }],
    [
      "malformed data",
      { isSuccess: true, status: "success", data: { enabled: false } },
    ],
    [
      "nonboolean data",
      {
        isSuccess: true,
        status: "success",
        data: { enabled: "false", canConfigure: true, setupAvailable: true },
      },
    ],
    [
      "unconfirmed result",
      { data: { enabled: false, canConfigure: true, setupAvailable: true } },
    ],
    [
      "failed result with stale data",
      {
        isSuccess: false,
        status: "error",
        isError: true,
        data: { enabled: false, canConfigure: true, setupAvailable: true },
      },
    ],
    [
      "inconsistent success result",
      {
        isSuccess: true,
        status: "error",
        data: { enabled: false, canConfigure: true, setupAvailable: true },
      },
    ],
    [
      "still fetching result",
      {
        isSuccess: true,
        status: "success",
        isFetching: true,
        data: { enabled: false, canConfigure: true, setupAvailable: true },
      },
    ],
  ])(
    "preserves uncertainty after a %s without trusting the cached status",
    async (_label, result) => {
      mocks.refetch.mockResolvedValue(result);
      render();
      await act(async () => mocks.options.onError(new Error("denied")));
      expect(container.textContent).toContain("could not be confirmed");
      expect(container.textContent).not.toContain(
        "Current reminder status is confirmed"
      );
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
      expect(mocks.mutate).not.toHaveBeenCalled();
    }
  );

  it("preserves uncertainty when the read-only error refresh rejects", async () => {
    mocks.refetch.mockRejectedValue(new Error("private refresh failure"));
    render();
    await act(async () => mocks.options.onError(new Error("denied")));
    expect(container.textContent).toContain("could not be confirmed");
    expect(container.textContent).not.toContain("private refresh failure");
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it.each([
    ["loading", "isLoading", false],
    ["loading", "isLoading", true],
    ["refetching", "isFetching", false],
    ["refetching", "isFetching", true],
    ["error", "isError", false],
    ["error", "isError", true],
  ])(
    "disables and guards configuration with %s (%s) status and cached enabled=%s",
    (_label, flag, enabled) => {
      mocks.query[flag as string] = true;
      mocks.query.data.enabled = enabled;
      render();
      const button = container.querySelector("button")!;
      expect(button.disabled).toBe(true);
      // Exercise the handler guard independently of the native disabled control.
      button.disabled = false;
      act(() => button.click());
      expect(mocks.mutate).not.toHaveBeenCalled();
      expect(mocks.refetch).not.toHaveBeenCalled();
    }
  );

  it("cached-status error reload is read-only even when it rejects", async () => {
    mocks.query.isError = true;
    mocks.refetch.mockRejectedValue(new Error("reload failed"));
    render();
    expect(container.textContent).toContain("Status unavailable");
    await act(async () => click("Reload status"));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("reload failed");
  });

  it("ignores an error refresh that completes after unmount", async () => {
    let resolve!: (result: unknown) => void;
    mocks.refetch.mockReturnValue(
      new Promise(result => {
        resolve = result;
      })
    );
    render();
    let completion!: Promise<void>;
    act(() => {
      completion = mocks.options.onError(new Error("denied"));
    });
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => {
      resolve({ isSuccess: true, status: "success", data: mocks.query.data });
      await completion;
    });
    expect(container.textContent).toBe("");
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
});

describe("Railway reminder worker status", () => {
  it("shows the separate-service setup requirement without provisioning", () => {
    mocks.query.data.executionMode = "railway_worker";
    mocks.query.data.setupAvailable = false;
    render();
    expect(container.textContent).toContain("Railway worker setup is required");
    expect(container.textContent).toContain("both services");
    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
  it("distinguishes saved enablement from the first observed worker check", () => {
    mocks.query.data.executionMode = "railway_worker";
    mocks.query.data.enabled = true;
    render();
    expect(container.textContent).toContain(
      "waiting for the first Railway worker check"
    );
    expect(container.textContent).toContain("You can close this page");
    expect(container.textContent).not.toContain("emails delivered");
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
  it("keeps an observed check distinct from provider acceptance and delivery", () => {
    mocks.query.data.executionMode = "railway_worker";
    mocks.query.data.enabled = true;
    mocks.query.data.lastRunAt = new Date("2026-12-04T09:00:00Z");
    render();
    expect(container.textContent).toContain(
      "Runs through the separate Railway reminder worker"
    );
    expect(container.textContent).toContain(
      "A saved setting alone does not confirm execution or email delivery"
    );
    expect(container.textContent).not.toContain("waiting for the first");
    expect(container.textContent).toContain(
      "provider acceptance is not delivery"
    );
  });
  it("does not label an unknown or absent execution mode as a Railway worker", () => {
    mocks.query.data.executionMode = "untrusted-mode";
    render();
    expect(container.textContent).not.toContain("Railway worker setup");
    expect(container.textContent).not.toContain(
      "waiting for the first Railway"
    );
    expect(container.textContent).not.toContain(
      "Runs through the separate Railway"
    );
  });
  it("successful enable confirms permission only, not a completed run or send", async () => {
    render();
    await act(async () => mocks.options.onSuccess({ enabled: true }));
    expect(container.textContent).toContain("enabled in Portal");
    expect(container.textContent).toContain(
      "must run before a check or email can be confirmed"
    );
    expect(container.textContent).not.toContain("emails delivered");
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
  it("still permits explicit pause when Railway setup is disabled", () => {
    mocks.query.data.executionMode = "railway_worker";
    mocks.query.data.setupAvailable = false;
    mocks.query.data.enabled = true;
    render();
    click("Pause staff reminders");
    expect(mocks.mutate).toHaveBeenCalledWith({ enabled: false });
  });
});
