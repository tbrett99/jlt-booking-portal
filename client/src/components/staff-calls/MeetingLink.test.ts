// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MeetingLink } from "./CallUI";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function render(url?: string | null) {
  await act(async () => {
    root.render(React.createElement(MeetingLink, { url }));
  });
}

describe("plain and safe call joining links", () => {
  it("shows the verified HTTPS destination as a clear join action", async () => {
    await render("https://meet.example.test/private-room?token=synthetic");
    const link = container.querySelector("a")!;
    expect(link.textContent).toBe("Join call");
    expect(link.href).toBe(
      "https://meet.example.test/private-room?token=synthetic"
    );
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
    expect(container.textContent).not.toContain("No joining link");
  });
  it.each([
    null,
    undefined,
    "",
    "integrations:daily",
    "http://meet.example.test/room",
    "javascript:alert(1)",
    "https://user:secret@meet.example.test/room",
  ])("never invents a joining link for %s", async url => {
    await render(url);
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toBe(
      "No joining link is available for this call."
    );
    expect(container.textContent).not.toMatch(
      /cancelled|not booked|HTTPS|secret/i
    );
  });
  it("removes an earlier joining link when the current record has no usable link", async () => {
    await render("https://meet.example.test/previous");
    await render(null);
    expect(container.querySelector("a")).toBeNull();
    expect(container.innerHTML).not.toContain("previous");
  });
});
