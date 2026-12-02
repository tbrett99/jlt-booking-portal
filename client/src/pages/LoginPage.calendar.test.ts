// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  success: undefined as (() => void) | undefined,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    auth: {
      loginWithPassword: {
        useMutation: (options: any) => {
          mock.success = options.onSuccess;
          return { mutate: vi.fn() };
        },
      },
      forgotPassword: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
  },
}));
import LoginPage from "./LoginPage";
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected network request");
    })
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
async function loginAt(url: string) {
  window.history.replaceState(null, "", url);
  await act(async () => root.render(React.createElement(LoginPage)));
  expect(container.querySelector('input[type="email"]')).toBeTruthy();
  await act(async () => mock.success!());
}
describe("shared own-call links through existing login", () => {
  it("preserves the host selection and booking flag when login is rendered in place", async () => {
    await loginAt("/my-calls?hostId=9&book=1");
    expect(window.location.pathname + window.location.search).toBe(
      "/my-calls?hostId=9&book=1"
    );
  });
  it("continues to honor an explicit existing returnTo URL", async () => {
    await loginAt("/login?returnTo=%2Fmy-calls%3FhostId%3D10%26book%3D1");
    expect(window.location.pathname + window.location.search).toBe(
      "/my-calls?hostId=10&book=1"
    );
  });
  it("leaves the ordinary login destination unchanged", async () => {
    await loginAt("/login");
    expect(window.location.pathname).toBe("/");
  });
});
