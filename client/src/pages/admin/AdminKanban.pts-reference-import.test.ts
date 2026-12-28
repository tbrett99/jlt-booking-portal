// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  queries: [] as string[],
  writes: [] as string[],
}));
vi.mock("@/lib/trpc", () => {
  const actor = {
    id: 47,
    name: "Synthetic administrator",
    role: "super_admin",
    isActive: true,
    portalStatus: "active",
    mustChangePassword: false,
    readOnly: false,
  };
  const node = (path = ""): any =>
    new Proxy(() => undefined, {
      get: (_, key: string) => {
        if (key === "useUtils") return () => node();
        if (key === "invalidate" || key === "setData") return vi.fn();
        if (key === "useQuery")
          return () => {
            state.queries.push(path);
            return {
              data:
                path === "auth.me"
                  ? actor
                  : path === "bookings.ptsExportPendingCount"
                    ? { count: 0 }
                    : [],
              isLoading: false,
              error: null,
            };
          };
        if (key === "useMutation")
          return () => ({
            isPending: false,
            mutate: () => state.writes.push(path),
            mutateAsync: async () => {
              state.writes.push(path);
              throw new Error("No writes authorized in page integration tests");
            },
          });
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node() };
});
vi.mock("wouter", () => ({
  Link: ({ href, children }: any) =>
    React.createElement("a", { href }, children),
}));
import AdminKanban from "./AdminKanban";

let host: HTMLDivElement;
let root: Root;
const button = (text: string, scope: ParentNode = document.body) => {
  const found = Array.from(
    scope.querySelectorAll<HTMLButtonElement>("button")
  ).find(item => item.textContent?.trim() === text);
  expect(found, text).toBeTruthy();
  return found!;
};
beforeEach(async () => {
  state.queries = [];
  state.writes = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("External network forbidden");
    })
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(React.createElement(AdminKanban)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  expect(state.writes).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
describe("actual Booking Pipeline PTS import integration", () => {
  it("places exactly one import button immediately beside the preserved export controls", () => {
    const action = button("Import PTS references", host);
    expect(
      Array.from(host.querySelectorAll("button")).filter(
        item => item.textContent?.trim() === "Import PTS references"
      )
    ).toHaveLength(1);
    expect(action.previousElementSibling).toBe(
      button("Export new PTS bookings", host)
    );
    expect(action.parentElement).toBe(
      button("Export history", host).parentElement
    );
    expect(button("Export new PTS bookings", host).disabled).toBe(true);
    expect(state.queries).not.toContain("auth.me");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it("opens the real upload dialog without parsing, importing or exporting on opening", async () => {
    await act(async () => button("Import PTS references", host).click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain("Import PTS references");
    expect(dialog.querySelector('input[type="file"]')).toBeTruthy();
    const confirm = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>("button")
    ).find(item => item.textContent?.includes("Import matched references"));
    expect(confirm?.disabled).toBe(true);
    expect(state.queries).toContain("auth.me");
    expect(state.writes).toEqual([]);
  });
  it("keeps the existing export confirmation separate from the importer", async () => {
    await act(async () => button("Import PTS references", host).click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const close = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>("button")
    ).find(item => /^(Close|Cancel)$/.test(item.textContent?.trim() ?? ""));
    expect(close).toBeTruthy();
    await act(async () => close!.click());
    await act(async () => button("Export history", host).click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "PTS export history"
    );
    expect(
      document
        .querySelector('[role="dialog"]')
        ?.querySelector('input[type="file"]')
    ).toBeNull();
    expect(state.writes).toEqual([]);
  });
});
