// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Only auth/tRPC are mocked. The page, summary, Buttons and DOM are real.
const mock = vi.hoisted(() => ({
  user: null as any,
  authError: null as any,
  data: {} as Record<string, any>,
  errors: {} as Record<string, any>,
  fetching: {} as Record<string, boolean>,
  queryWait: {} as Record<string, Promise<void>>,
  missingCatchup: false,
  hooks: [] as { path: string; input: any; options: any }[],
  calls: [] as { path: string; input: any; actorId: number }[],
  resets: [] as string[],
  mutate: vi.fn(),
  refetch: vi.fn(),
  cancel: vi.fn(),
  network: vi.fn(),
  csv: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mock.user, loading: false, error: mock.authError }),
}));
vi.mock("@/lib/trpc", async () => {
  const react = await import("react");
  const read = (path: string) =>
    path === "auth.me" ? (mock.data[path] ?? mock.user) : mock.data[path];
  const nodes = new Map<string, any>();
  const node = (path = ""): any => {
    if (nodes.has(path)) return nodes.get(path);
    const proxy = new Proxy(
      {},
      {
        get: (_target, key: string) => {
          if (
            path === "managementHq" &&
            key === "catchUpAndCheckInitialPublication" &&
            mock.missingCatchup
          )
            return undefined;
          if (key === "useUtils") return () => node("utils");
          if (key === "cancel") return () => mock.cancel(path);
          if (key === "query") return (input: any) => mock.csv(input);
          if (key === "useQuery")
            return (input: any, options: any = {}) => {
              mock.hooks.push({ path, input, options });
              const [fresh, setFresh] = react.useState(false);
              const [, tick] = react.useState(0);
              react.useEffect(() => {
                if (options.enabled === false) return;
                let mounted = true;
                void Promise.resolve(mock.queryWait[path]).then(() => {
                  if (mounted) setFresh(true);
                });
                return () => {
                  mounted = false;
                };
              }, [options.enabled]);
              return {
                data: read(path),
                error: mock.errors[path] ?? null,
                isLoading: false,
                isFetching: !!mock.fetching[path],
                isFetchedAfterMount: fresh,
                refetch: async (options: any) => {
                  const override = await mock.refetch(path, options);
                  const value = override ?? {
                    data: read(path),
                    error: mock.errors[path] ?? null,
                  };
                  if (value.data !== undefined) mock.data[path] = value.data;
                  tick(value => value + 1);
                  return value;
                },
              };
            };
          if (key === "useMutation")
            return () => {
              const actorId = react.useRef(mock.user.id).current;
              const [isPending, setPending] = react.useState(false);
              return {
                isPending,
                reset: () => {
                  mock.resets.push(path);
                  setPending(false);
                },
                mutateAsync: async (input?: any) => {
                  mock.calls.push({ path, input, actorId });
                  setPending(true);
                  try {
                    return await mock.mutate(path, input);
                  } finally {
                    setPending(false);
                  }
                },
              };
            };
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
    nodes.set(path, proxy);
    return proxy;
  };
  return { trpc: node() };
});
import { LegacyManagementHq as ManagementHq } from "./ManagementHq";
const HQ = "managementHq.status";
const CATCHUP = "managementHq.catchUpAndCheckInitialPublication";
const LABEL = "Refresh and check imported figures";
const SUMMARY = '[aria-label="Imported figures summary"]';
const RESULT = '[aria-label="Refresh and figures check result"]';
function hq() {
  return {
    reportMode: "live",
    liveConfigured: true,
    sampleEnabled: false,
    hasSample: false,
    stateVersion: 4,
    live: {
      configured: true,
      configurationCode: null,
      syncEnabled: true,
      readEnabled: false,
      intervalSeconds: 300,
      freshnessSeconds: 900,
      freshnessTargetSeconds: 900,
      health: "healthy",
      stageStatus: "idle",
      hasPublished: true,
      lastErrorCode: null,
      nextDueAt: null,
      progress: null,
      payloadIntegrity: "unchecked",
      isStale: true,
      generationId: 12,
      sourcePublishedAt: "2026-11-28T13:00:00.000Z",
      lastPublishedAt: "2026-11-28T13:00:00.000Z",
    },
  };
}
function validation(patch: Record<string, any> = {}) {
  return {
    status: "checks_ready",
    checkedAt: "2026-11-28T14:00:00.000Z",
    sourcePublishedAt: "2026-11-28T13:59:00.000Z",
    isStale: false,
    manualChecksPending: true,
    message: "NEVER-RENDER-provider",
    limitations: ["NEVER-RENDER-private"],
    generationId: "NEVER-RENDER-id",
    years: [
      {
        year: 2026,
        activeBookings: 4,
        grossSales: "900719925474099312345678.1234",
        grossSalesMissing: 2,
        grossProfit: null,
        grossProfitMissing: 4,
        cancelledBookings: 2,
        pendingBookings: 1,
        undatedBookings: 3,
        unattributedBookings: 4,
      },
    ],
    ...patch,
  };
}
function payload(status = "applied", patch: Record<string, any> = {}) {
  return {
    status,
    checkedAt: "2026-11-28T14:00:00.000Z",
    errorCode: null,
    nextDueAt: status === "notdue" ? "2099-01-01T00:00:00.000Z" : null,
    validation: status === "applied" ? validation() : null,
    message: "NEVER-RENDER https://private.invalid?key=secret",
    ...patch,
  };
}
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
let sequence = 900;
let container: HTMLDivElement;
let root: Root;
async function render() {
  await act(async () => {
    root.render(React.createElement(ManagementHq));
  });
  await act(async () => {
    await Promise.resolve();
  });
}
function findButton(text: string) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button")
  ).find(value => value.textContent?.trim() === text);
}
function button(text: string) {
  const value = findButton(text);
  expect(value, text).toBeTruthy();
  return value!;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
  });
}
async function changePeriod() {
  const select = container.querySelector<HTMLSelectElement>(
    'select[aria-label="Reporting month"]'
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value"
    )!.set!.call(select, "2");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function expectHidden() {
  expect(container.querySelector(SUMMARY)).toBeNull();
  expect(container.querySelector(RESULT)).toBeNull();
  expect(container.textContent).not.toContain(
    "£900,719,925,474,099,312,345,678.1234"
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", mock.network);
  mock.network.mockImplementation(() => {
    throw new Error("Real network prohibited");
  });
  mock.user = {
    id: ++sequence,
    role: "super_admin",
    isActive: true,
    portalStatus: "active",
  };
  mock.authError = null;
  mock.data = { [HQ]: hq() };
  mock.errors = {};
  mock.fetching = {};
  mock.queryWait = {};
  mock.calls = [];
  mock.hooks = [];
  mock.resets = [];
  mock.missingCatchup = false;
  mock.mutate.mockReset();
  mock.mutate.mockResolvedValue(payload());
  mock.refetch.mockReset();
  mock.refetch.mockResolvedValue(undefined);
  mock.cancel.mockReset();
  mock.cancel.mockResolvedValue(undefined);
  window.history.replaceState({}, "", "/admin/management-hq");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  expect(mock.network).not.toHaveBeenCalled();
  expect(mock.csv).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Controlled catch-up and figures check on actual HQ DOM", () => {
  it("invokes exactly the new void mutation after an explicit click, then one saved status read and the existing bounded summary", async () => {
    const before = structuredClone(mock.data[HQ]);
    await render();
    expect(mock.calls).toHaveLength(0);
    expectHidden();
    expect(container.textContent).not.toContain("First import complete.");
    expect(button(LABEL).disabled).toBe(false);
    await click(LABEL);
    expect(mock.calls).toEqual([
      { path: CATCHUP, input: undefined, actorId: mock.user.id },
    ]);
    expect(mock.refetch.mock.calls).toEqual([[HQ, { cancelRefetch: true }]]);
    const summary = container.querySelector(SUMMARY)!;
    expect(summary.textContent).toContain("ready for manual review");
    expect(summary.textContent).toContain("not passed live acceptance");
    expect(summary.textContent).toContain(
      "£900,719,925,474,099,312,345,678.1234"
    );
    expect(summary.textContent).toContain("2 missing · known source sum only");
    expect(summary.textContent).toContain("Missing");
    expect(container.textContent).not.toContain("NEVER-RENDER");
    expect(mock.data[HQ]).toEqual(before);
    expect(mock.hooks.some(value => value.path === "managementHq.report")).toBe(
      false
    );
    expect(
      container.querySelector('[aria-label="Current Management HQ report"]')
    ).toBeNull();
  });

  it("never starts catch-up on mount, rerender, focus, Refresh, period change, storage or elapsed time", async () => {
    const storage = vi.spyOn(Storage.prototype, "setItem");
    await render();
    await render();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await click("Refresh");
    await changePeriod();
    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(86400000);
    });
    vi.useRealTimers();
    expect(mock.calls).toHaveLength(0);
    expect(mock.hooks.some(value => value.options.refetchInterval)).toBe(false);
    expect(storage).not.toHaveBeenCalled();
  });

  it.each([
    { hasPublished: false },
    { syncEnabled: false },
    { readEnabled: true },
    { configured: false },
    { configurationCode: "CONFIG_INVALID" },
  ])(
    "withholds catch-up outside the approved published read-off boundary %j",
    async patch => {
      Object.assign(mock.data[HQ].live, patch);
      await render();
      expect(findButton(LABEL)).toBeUndefined();
      expect(mock.calls).toHaveLength(0);
    }
  );
  it("withholds catch-up when top-level configuration is not verified", async () => {
    mock.data[HQ].liveConfigured = false;
    await render();
    expect(findButton(LABEL)).toBeUndefined();
  });
  it("omitted new route in old mocks disables the control and never substitutes old RPCs", async () => {
    mock.missingCatchup = true;
    await render();
    expect(button(LABEL).disabled).toBe(true);
    await click(LABEL);
    expect(mock.calls).toHaveLength(0);
  });
  it("locks same-tick duplicate and competing check/Refresh clicks until actual settlement", async () => {
    const pending = deferred();
    mock.mutate.mockReturnValue(pending.promise);
    await render();
    const catchup = button(LABEL),
      oldCheck = button("Check imported figures"),
      refresh = button("Refresh");
    await act(async () => {
      catchup.click();
      catchup.click();
      oldCheck.click();
      refresh.click();
    });
    expect(mock.calls).toHaveLength(1);
    expect(mock.refetch).not.toHaveBeenCalled();
    expect(button(LABEL).disabled).toBe(true);
    expect(button("Refresh").disabled).toBe(true);
    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3600000);
    });
    vi.useRealTimers();
    expect(button(LABEL).disabled).toBe(true);
    expect(mock.calls).toHaveLength(1);
    await act(async () => {
      pending.resolve(payload());
    });
    expect(container.querySelector(SUMMARY)).toBeTruthy();
  });

  it.each(["progress", "notdue", "busy"])(
    "%s returns action copy and fresh saved status, never a hidden validation or import loop",
    async status => {
      mock.mutate.mockResolvedValue(payload(status));
      await render();
      await click(LABEL);
      expect(container.querySelector(SUMMARY)).toBeNull();
      expect(container.querySelector(RESULT)?.textContent).toContain(
        status === "busy"
          ? "busy"
          : status === "notdue"
            ? "not due yet"
            : "partial progress"
      );
      expect(mock.refetch).toHaveBeenCalledTimes(1);
      vi.useFakeTimers();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(86400000);
      });
      vi.useRealTimers();
      expect(mock.calls).toHaveLength(1);
      if (status === "notdue") {
        await click(LABEL);
        expect(mock.calls).toHaveLength(1);
      } else {
        await click(LABEL);
        expect(mock.calls).toHaveLength(2);
      }
    }
  );
  it("progress can be manually clicked again when server due without any wake-up timer or automatic RPC", async () => {
    const due = Date.now() + 60000;
    mock.mutate.mockResolvedValue(
      payload("progress", { nextDueAt: new Date(due).toISOString() })
    );
    await render();
    await click(LABEL);
    await click(LABEL);
    expect(mock.calls).toHaveLength(1);
    vi.useFakeTimers();
    vi.setSystemTime(due + 1);
    expect(mock.calls).toHaveLength(1);
    await click(LABEL);
    expect(mock.calls).toHaveLength(2);
    vi.useRealTimers();
  });
  it.each(["full_backfill_required", "needs_attention"])(
    "%s preserves publication and stops further controlled action",
    async status => {
      mock.mutate.mockResolvedValue(payload(status));
      await render();
      await click(LABEL);
      expect(container.querySelector(SUMMARY)).toBeNull();
      expect(container.querySelector(RESULT)?.textContent).toContain(
        "saved publication has been kept"
      );
      if (status === "full_backfill_required")
        expect(container.textContent).toContain(
          "no full re-import has been started"
        );
      expect(button(LABEL).disabled).toBe(true);
      await click(LABEL);
      expect(mock.calls).toHaveLength(1);
      expect(mock.data[HQ].live.hasPublished).toBe(true);
    }
  );
  it("source expiry returns fixed noncurrent copy, not arbitrary provider text or figures", async () => {
    mock.mutate.mockResolvedValue(
      payload("needs_attention", { errorCode: "SOURCE_EXPIRED" })
    );
    await render();
    await click(LABEL);
    expect(container.textContent).toContain("source refresh expired");
    expect(container.textContent).not.toContain("NEVER-RENDER");
    expect(container.querySelector(SUMMARY)).toBeNull();
  });
  it.each([
    ["STATE_BYTE_CAP_EXCEEDED", "refresh reached its storage limit"],
    ["TIMEOUT", "source refresh timed out"],
    ["INVALID_PERSISTED_STATE", "saved import could not be validated safely"],
    ["SOURCE_BINDING_CHANGED", "reporting source connection has changed"],
    ["checks_not_current", "figures could not be verified as current"],
    ["CONFIG_INCOMPLETE", "connection setup is incomplete"],
    ["CONFIG_INVALID", "connection settings are invalid"],
    ["NEVER-RENDER-secret", "could not be verified"],
  ])(
    "uses fixed staff wording for %s without raw error text or further actions",
    async (code, text) => {
      mock.mutate.mockResolvedValue(
        payload("needs_attention", { errorCode: code })
      );
      await render();
      await click(LABEL);
      expect(container.querySelector(RESULT)?.textContent).toContain(text);
      expect(container.textContent).toContain(
        "Stop and ask the authorised administrator"
      );
      expect(container.textContent).not.toContain(code);
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(container.querySelector(SUMMARY)).toBeNull();
      expect(button(LABEL).disabled).toBe(true);
      expect(mock.calls).toHaveLength(1);
    }
  );
  it("full-backfill refusal always states that no full re-import was started, including source-expiry code", async () => {
    mock.mutate.mockResolvedValue(
      payload("full_backfill_required", { errorCode: "SOURCE_EXPIRED" })
    );
    await render();
    await click(LABEL);
    expect(container.querySelector(RESULT)?.textContent).toContain(
      "no full re-import has been started"
    );
    expect(container.querySelector(SUMMARY)).toBeNull();
    expect(button(LABEL).disabled).toBe(true);
  });
  it.each([
    null,
    payload("unknown"),
    payload("__proto__"),
    payload("applied", { checkedAt: "2026-02-30T14:00:00Z" }),
    payload("applied", { validation: null }),
    payload("applied", {
      validation: validation({ manualChecksPending: false }),
    }),
    payload("applied", { validation: validation({ status: "passed" }) }),
    payload("applied", { errorCode: "NEVER-RENDER-secret" }),
    payload("notdue", { nextDueAt: null }),
    payload("progress", { validation: validation() }),
    payload("progress", { errorCode: "TIMEOUT" }),
    payload("busy", { errorCode: "NEVER-RENDER-secret" }),
    payload("applied", {
      validation: validation({
        years: [{ year: 2026, grossSales: "NEVER-RENDER" }],
      }),
    }),
  ])(
    "rejects malformed or unknown DTO without financial values or false completion %#",
    async value => {
      mock.mutate.mockResolvedValue(value);
      await render();
      await click(LABEL);
      expectHidden();
      expect(container.textContent).toContain("could not be verified");
      expect(container.textContent).not.toContain("NEVER-RENDER");
      expect(button(LABEL).disabled).toBe(true);
    }
  );
  it.each(["awaiting_import", "needs_attention"])(
    "rejects inconsistent applied validation %s without any summary or completion copy",
    async status => {
      mock.mutate.mockResolvedValue(
        payload("applied", { validation: validation({ status }) })
      );
      await render();
      await click(LABEL);
      expectHidden();
      expect(container.textContent).toContain("could not be verified");
      expect(container.textContent).not.toContain(
        "Refresh returned a bounded figures check"
      );
      expect(button(LABEL).disabled).toBe(true);
      expect(
        container.querySelector('[aria-label="Imported yearly figures"]')
      ).toBeNull();
      expect(container.textContent).not.toContain("£900,719");
    }
  );
  it("ordinary rejected RPC uses fixed failure copy and needs manual Refresh", async () => {
    mock.mutate.mockRejectedValue(new Error("NEVER-RENDER bearer secret"));
    await render();
    await click(LABEL);
    expectHidden();
    expect(container.textContent).toContain("could not be verified");
    expect(container.textContent).not.toContain("NEVER-RENDER");
    expect(button(LABEL).disabled).toBe(true);
    expect(mock.refetch).not.toHaveBeenCalled();
    await click("Refresh");
    expect(button(LABEL).disabled).toBe(false);
  });
  it.each(["FORBIDDEN", "UNAUTHORIZED", "PRECONDITION_FAILED"])(
    "%s revokes actions until an explicit successful Refresh",
    async code => {
      mock.mutate.mockRejectedValue({
        data: { code },
        message: "NEVER-RENDER",
      });
      await render();
      await click(LABEL);
      expectHidden();
      expect(container.textContent).toContain("access could not be verified");
      expect(findButton(LABEL)).toBeUndefined();
      expect(mock.refetch).not.toHaveBeenCalled();
      mock.mutate.mockResolvedValue(payload());
      await click("Refresh");
      expect(button(LABEL).disabled).toBe(false);
    }
  );

  it.each([
    "actor",
    "inactive",
    "auth-error",
    "settings",
    "route",
    "epoch",
    "status-error",
    "status-pending",
    "period",
    "unmount",
  ])(
    "discards late callback after %s without source, validation or status follow-up",
    async kind => {
      const pending = deferred();
      mock.mutate.mockReturnValue(pending.promise);
      await render();
      await click(LABEL);
      if (kind === "actor") mock.user = { ...mock.user, id: ++sequence };
      if (kind === "inactive") mock.user = { ...mock.user, isActive: false };
      if (kind === "auth-error") mock.authError = { message: "NEVER-RENDER" };
      if (kind === "settings") mock.data[HQ].live.intervalSeconds = 600;
      if (kind === "epoch") mock.data[HQ].stateVersion++;
      if (kind === "status-error")
        mock.errors[HQ] = {
          data: { code: "INTERNAL_SERVER_ERROR" },
          message: "NEVER-RENDER",
        };
      if (kind === "status-pending") mock.fetching[HQ] = true;
      if (kind === "route") window.history.replaceState({}, "", "/super-admin");
      if (kind === "period") await changePeriod();
      if (kind === "unmount")
        await act(async () => {
          root.render(null);
        });
      else await render();
      await act(async () => {
        pending.resolve(payload());
      });
      expectHidden();
      expect(mock.refetch).not.toHaveBeenCalled();
      expect(mock.calls).toHaveLength(1);
      expect(container.textContent).not.toContain("NEVER-RENDER");
    }
  );
  it("legacy unresolved check blocks the new action even after settings invalidation removes its busy display", async () => {
    const pending = deferred();
    mock.mutate.mockReturnValue(pending.promise);
    await render();
    await click("Check imported figures");
    mock.data[HQ].live.intervalSeconds = 600;
    await render();
    expect(findButton(LABEL)).toBeUndefined();
    await act(async () => {
      pending.resolve(validation());
    });
    expect(button(LABEL).disabled).toBe(false);
    expect(mock.calls).toHaveLength(1);
  });
  it.each(["resolve", "reject"])(
    "same-actor remount blocks duplicate catch-up until actual %s and discards detached result",
    async settlement => {
      const pending = deferred();
      mock.mutate.mockReturnValue(pending.promise);
      await render();
      await click(LABEL);
      await act(async () => {
        root.render(null);
      });
      await render();
      expect(button(LABEL).disabled).toBe(true);
      expect(button("Refresh").disabled).toBe(true);
      await click(LABEL);
      expect(mock.calls).toHaveLength(1);
      await act(async () => {
        if (settlement === "resolve") pending.resolve(payload());
        else pending.reject(new Error("NEVER-RENDER"));
      });
      expectHidden();
      expect(mock.refetch).not.toHaveBeenCalled();
      expect(button(LABEL).disabled).toBe(false);
      expect(button("Refresh").disabled).toBe(false);
    }
  );
  it("actor A's settlement never unlocks actor B's independent catch-up", async () => {
    const first = deferred(),
      second = deferred();
    mock.mutate
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await render();
    await click(LABEL);
    mock.user = { ...mock.user, id: ++sequence };
    await render();
    await click(LABEL);
    await act(async () => {
      first.resolve(payload());
    });
    expect(button(LABEL).disabled).toBe(true);
    expectHidden();
    expect(mock.refetch).not.toHaveBeenCalled();
    await act(async () => {
      second.resolve(payload());
    });
    expect(container.querySelector(SUMMARY)).toBeTruthy();
    expect(mock.calls).toHaveLength(2);
  });
  it("holds lock and hides summary through the one owned fresh status read, retaining a valid changed publication", async () => {
    const pending = deferred();
    mock.refetch.mockReturnValue(pending.promise);
    await render();
    await click(LABEL);
    expectHidden();
    expect(button(LABEL).disabled).toBe(true);
    mock.fetching[HQ] = true;
    await render();
    expect(button("Refresh").disabled).toBe(true);
    mock.fetching[HQ] = false;
    const fresh = hq();
    fresh.stateVersion = 5;
    fresh.live.generationId = 13;
    await act(async () => {
      pending.resolve({ data: fresh, error: null });
    });
    expect(container.querySelector(SUMMARY)).toBeTruthy();
    expect(mock.refetch).toHaveBeenCalledTimes(1);
    expect(mock.calls).toHaveLength(1);
  });
  it("same-actor remount keeps ownership through an unresolved post-mutation status read", async () => {
    const pending = deferred();
    mock.refetch.mockReturnValue(pending.promise);
    await render();
    await click(LABEL);
    await act(async () => {
      root.render(null);
    });
    await render();
    expect(button(LABEL).disabled).toBe(true);
    await click(LABEL);
    await act(async () => {
      pending.resolve({ data: hq(), error: null });
    });
    expectHidden();
    expect(button(LABEL).disabled).toBe(false);
    expect(mock.calls).toHaveLength(1);
    expect(mock.refetch).toHaveBeenCalledTimes(1);
  });
  it.each(["read-on", "publication-lost", "status-error", "settings"])(
    "fresh status %s cannot display the returned financial summary",
    async kind => {
      const fresh = hq();
      if (kind === "read-on") fresh.live.readEnabled = true;
      if (kind === "publication-lost") fresh.live.hasPublished = false;
      if (kind === "settings") fresh.live.intervalSeconds = 600;
      mock.refetch.mockResolvedValue({
        data: fresh,
        error: kind === "status-error" ? { data: { code: "FORBIDDEN" } } : null,
      });
      await render();
      await click(LABEL);
      expectHidden();
      expect(mock.calls).toHaveLength(1);
      expect(container.textContent).not.toContain("NEVER-RENDER");
    }
  );
});
