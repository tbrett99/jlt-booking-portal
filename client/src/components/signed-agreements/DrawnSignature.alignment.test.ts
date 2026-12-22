// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  props: null as any,
  clear: vi.fn(),
  empty: false,
}));
vi.mock("react-signature-canvas", async () => {
  const R = await import("react");
  return {
    default: R.forwardRef((props: any, ref: any) => {
      mock.props = props;
      R.useImperativeHandle(ref, () => ({
        clear: mock.clear,
        isEmpty: () => mock.empty,
      }));
      return R.createElement("canvas", props.canvasProps);
    }),
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/lib/trpc", () => ({ trpc: {} }));
import { DrawnSignature } from "./AgreementUi";
let root: Root, container: HTMLDivElement, callback: ReturnType<typeof vi.fn>;
const ref = React.createRef<any>();
async function render(disabled = false, fn = callback) {
  await act(async () =>
    root.render(
      React.createElement(DrawnSignature, {
        signatureRef: ref,
        onChange: fn,
        disabled,
      })
    )
  );
}
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.empty = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  callback = vi.fn();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
describe("shared responsive drawn-signature sizing", () => {
  it("leaves bitmap sizing to real display dimensions and pixel ratio", async () => {
    await render();
    expect(mock.props.canvasProps.width).toBeUndefined();
    expect(mock.props.canvasProps.height).toBeUndefined();
    expect(mock.props.canvasProps.style.height).toBe(160);
    expect(mock.props.canvasProps.className).toContain("block w-full");
    expect(mock.props.clearOnResize).toBe(true);
    expect(container.querySelector("canvas")?.getAttribute("aria-label")).toBe(
      "Draw your signature"
    );
  });
  it("resets ready state on resize instead of retaining a cleared signature", async () => {
    await render();
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(callback).toHaveBeenCalledWith(false);
  });
  it("uses the current parent callback after rerender", async () => {
    await render();
    const latest = vi.fn();
    await render(false, latest);
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(callback).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();
    expect(latest).toHaveBeenCalledWith(false);
  });
  it("does not accumulate resize listeners across rerenders", async () => {
    await render();
    await render();
    await render();
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(callback).toHaveBeenCalledOnce();
  });
  it("removes its resize callback after unmount", async () => {
    await render();
    await act(async () => root.render(null));
    window.dispatchEvent(new Event("resize"));
    expect(callback).not.toHaveBeenCalled();
  });
  it("retains actual drawing-end and clear behavior", async () => {
    await render();
    await act(async () => mock.props.onEnd());
    expect(callback).toHaveBeenLastCalledWith(true);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("button")!.click()
    );
    expect(mock.clear).toHaveBeenCalledOnce();
    expect(callback).toHaveBeenLastCalledWith(false);
  });
  it("does not mark an empty canvas as ready", async () => {
    mock.empty = true;
    await render();
    await act(async () => mock.props.onEnd());
    expect(callback).toHaveBeenCalledWith(false);
  });
  it("preserves disabled pointer and clear controls", async () => {
    await render(true);
    expect(container.querySelector<HTMLButtonElement>("button")!.disabled).toBe(
      true
    );
    expect(container.textContent).toContain("Draw your signature");
    expect(
      container.querySelector("canvas")!.parentElement!.className
    ).toContain("pointer-events-none");
  });
});
