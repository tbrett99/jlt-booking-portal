// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortalSessionContext } from "../../../contexts/PortalSessionContext";

const state = vi.hoisted(() => ({
  user: {
    id: 47,
    role: "super_admin",
    isActive: true,
    mustChangePassword: false,
  } as any,
  loading: false,
  error: null as unknown,
  query: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: state.user,
    loading: state.loading,
    error: state.error,
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: { managementHq: { ptsFileIncome: { query: state.query } } },
    }),
  },
}));
// The actual mounted query/ownership boundary is under test; the separate panel suite tests its financial rendering.
vi.mock("./PtsFileIncomePanel", () => ({
  PtsFileIncomePanel: (props: any) =>
    React.createElement(
      "section",
      null,
      React.createElement(
        "output",
        { "data-visible": true },
        props.data
          ? `${props.data.actorId}:${props.data.report.year}`
          : "hidden"
      ),
      React.createElement(
        "span",
        { "data-state": true },
        props.loading ? "loading" : props.error ? "error" : "ready"
      ),
      React.createElement(
        "span",
        { "data-combined": true },
        JSON.stringify([
          props.recordedIncomeMinor,
          props.recordedYearToDateMinor,
        ])
      ),
      React.createElement("button", { onClick: props.onRetry }, "Retry")
    ),
}));
import { PtsFileIncome, recordedIncomePence } from "./PtsFileIncome";
(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const views: Array<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> =
  [];
const result = (actorId = 47, year = 2027) => ({
  actorId,
  report: { year } as any,
});
function deferred() {
  let resolve!: (value: any) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function flush() {
  await act(async () => {
    for (let n = 0; n < 8; n++) await Promise.resolve();
  });
}
function mount(props: any = { year: 2027, month: 1 }) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ host, root });
  const render = (next = props, locked = false) =>
    act(() =>
      root.render(
        React.createElement(
          PortalSessionContext.Provider,
          { value: { locked, retainedUser: null } },
          React.createElement(PtsFileIncome, next)
        )
      )
    );
  render();
  return {
    host,
    render,
    visible: () => host.querySelector("output")!.textContent,
    status: () => host.querySelector("[data-state]")!.textContent,
  };
}
beforeEach(() => {
  state.user = {
    id: 47,
    role: "super_admin",
    isActive: true,
    mustChangePassword: false,
  };
  state.loading = false;
  state.error = null;
  state.query.mockReset();
  state.query.mockResolvedValue(result());
});
afterEach(() => {
  for (const { root, host } of views.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  vi.useRealTimers();
});

describe("automatic PTS income actor-owned RPC wrapper", () => {
  it("reads the selected year once using the direct client and binds the response to the actor", async () => {
    const view = mount();
    expect(view.visible()).toBe("hidden");
    await flush();
    expect(state.query).toHaveBeenCalledTimes(1);
    expect(state.query).toHaveBeenCalledWith({ year: 2027 });
    expect(view.visible()).toBe("47:2027");
  });
  it("rejects an actor-mismatched response with an explicit retry state", async () => {
    state.query.mockResolvedValue(result(48));
    const view = mount();
    await flush();
    expect(view.visible()).toBe("hidden");
    expect(view.status()).toBe("error");
  });
  it("rejects a year-mismatched response", async () => {
    state.query.mockResolvedValue(result(47, 2026));
    const view = mount();
    await flush();
    expect(view.visible()).toBe("hidden");
    expect(view.status()).toBe("error");
  });
  it("clears values immediately on actor changes and ignores the former actor's late response", async () => {
    const first = deferred(),
      second = deferred();
    state.query
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const view = mount();
    await flush();
    state.user = { ...state.user, id: 48 };
    view.render();
    await flush();
    await act(async () => first.resolve(result()));
    expect(view.visible()).toBe("hidden");
    await act(async () => second.resolve(result(48)));
    expect(view.visible()).toBe("48:2027");
  });
  it("clears values on a month switch even while annual data is in flight", async () => {
    const first = deferred(),
      second = deferred();
    state.query
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const view = mount();
    await flush();
    view.render({ year: 2027, month: 2 });
    await flush();
    await act(async () => first.resolve(result()));
    expect(view.visible()).toBe("hidden");
    await act(async () => second.resolve(result()));
    expect(view.visible()).toBe("47:2027");
    expect(state.query).toHaveBeenCalledTimes(2);
  });
  it("never serves a previous actor's shared in-flight query when the selection matches", async () => {
    const old = deferred();
    state.query
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(result(48));
    const view = mount();
    await flush();
    state.user = { ...state.user, id: 48 };
    view.render();
    await flush();
    expect(state.query).toHaveBeenCalledTimes(2);
    expect(view.visible()).toBe("48:2027");
    await act(async () => old.resolve(result()));
    expect(view.visible()).toBe("48:2027");
  });
  it("clears a retained user and private figures as soon as the session locks", async () => {
    const view = mount();
    await flush();
    expect(view.visible()).toBe("47:2027");
    view.render({ year: 2027, month: 1 }, true);
    expect(view.visible()).toBe("hidden");
    expect(state.query).toHaveBeenCalledTimes(1);
  });
  it.each(["admin", "agent", "instructor"])(
    "does not request financial income for %s",
    async role => {
      state.user.role = role;
      const view = mount();
      await flush();
      expect(state.query).not.toHaveBeenCalled();
      expect(view.visible()).toBe("hidden");
    }
  );
  it("hides previous values during refresh and preserves an explicit retry after failure", async () => {
    const view = mount();
    await flush();
    state.query.mockRejectedValueOnce(new Error("private SQL failure"));
    act(() => view.host.querySelector("button")!.click());
    expect(view.visible()).toBe("hidden");
    await flush();
    expect(view.status()).toBe("error");
    expect(view.host.textContent).not.toContain("private SQL");
    state.query.mockResolvedValueOnce(result());
    act(() => view.host.querySelector("button")!.click());
    await flush();
    expect(view.visible()).toBe("47:2027");
  });
  it("fails a hanging request after twenty seconds and permits a fresh read without accepting the late one", async () => {
    vi.useFakeTimers();
    const pending = deferred();
    state.query.mockReturnValueOnce(pending.promise);
    const view = mount();
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(view.status()).toBe("error");
    state.query.mockResolvedValueOnce(result());
    act(() => view.host.querySelector("button")!.click());
    await flush();
    expect(view.visible()).toBe("47:2027");
    await act(async () => pending.resolve(result(48)));
    expect(view.visible()).toBe("47:2027");
  });
  it("never adds monthly PTS income to a weekly financial total", async () => {
    const view = mount({
      year: 2027,
      month: 1,
      weekly: true,
      recordedIncomeMinor: 12000,
      recordedYearToDateMinor: 24000,
    });
    await flush();
    expect(view.host.querySelector("[data-combined]")!.textContent).toBe(
      "[null,null]"
    );
    expect(view.host.textContent).toContain(
      "not added to the weekly income figure"
    );
  });
  it("uses the London month of the actual report start rather than today's month", async () => {
    state.query.mockResolvedValue(result(47, 2028));
    const view = mount({ reportingFrom: "2028-02-01T00:00:00.000Z" });
    await flush();
    expect(state.query).toHaveBeenCalledTimes(1);
    expect(state.query).toHaveBeenCalledWith({ year: 2028 });
    expect(view.visible()).toBe("47:2028");
  });
});
describe("exact provided-income decimal adaptation", () => {
  it.each([
    ["120.05", 12005],
    ["-50.25", -5025],
    ["0.00", 0],
  ])("converts %s without rounding", (value, expected) =>
    expect(recordedIncomePence(value)).toBe(expected)
  );
  it.each([
    null,
    undefined,
    12,
    "12",
    "12.001",
    "1e3",
    " 12.00",
    "90071992547409.92",
  ])("does not invent or round malformed/unsafe income %s", value =>
    expect(recordedIncomePence(value)).toBeNull()
  );
});
