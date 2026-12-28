// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Deferred<T = unknown> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};
type Call = {
  kind: "prepare" | "apply";
  input: Record<string, unknown>;
  work: Deferred;
};
const model = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  loading: false,
  authError: null as unknown,
  calls: [] as Call[],
  options: [] as { retry: unknown; gcTime: unknown }[],
  all: vi.fn(),
  pending: vi.fn(),
  refreshAuth: vi.fn(),
  network: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: model.user,
    loading: model.loading,
    error: model.authError,
    refresh: model.refreshAuth,
  }),
}));
vi.mock("@/lib/trpc", async () => {
  const React = await import("react");
  function mutation(kind: Call["kind"]) {
    return {
      useMutation(options: { retry: unknown; gcTime: unknown }) {
        model.options.push(options);
        const [isPending, setPending] = React.useState(false);
        return {
          isPending,
          mutateAsync(input: Record<string, unknown>) {
            let resolve!: Deferred["resolve"];
            let reject!: Deferred["reject"];
            const promise = new Promise((yes, no) => {
              resolve = yes;
              reject = no;
            });
            model.calls.push({
              kind,
              input: structuredClone(input),
              work: { promise, resolve, reject },
            });
            setPending(true);
            return promise.finally(() => setPending(false));
          },
        };
      },
    };
  }
  return {
    trpc: {
      useUtils: () => ({
        bookings: {
          all: { invalidate: model.all },
          ptsExportPendingCount: { invalidate: model.pending },
        },
      }),
      bookings: {
        preparePtsReferencesImport: mutation("prepare"),
        importPtsReferences: mutation("apply"),
      },
    },
  };
});
import PtsReferenceImportDialog from "./PtsReferenceImportDialog";
import {
  PortalSessionContext,
  type PortalSessionLock,
} from "@/contexts/PortalSessionContext";

function deferred<T = unknown>(): Deferred<T> {
  let resolve!: Deferred<T>["resolve"];
  let reject!: Deferred<T>["reject"];
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const actor = {
  id: 41,
  role: "admin",
  isActive: true,
  portalStatus: "active",
  email: "human@example.invalid",
  readOnly: false,
  mustChangePassword: false,
};
const HASH = "a".repeat(64);
const CSV =
  "\uFEFFPayment Reference,PTS Reference\r\nPAY-1,PTS-1\r\nPAY-2,PTS-2\r\nPAY-3,PTS-3\r\n";
const ready = {
  line: 2,
  paymentReference: "PAY-1",
  ptsReference: "PTS-1",
  status: "ready",
  bookingId: 71,
  currentPtsRef: null,
  reason: null,
};
const already = {
  line: 3,
  paymentReference: "PAY-2",
  ptsReference: "PTS-2",
  status: "already_set",
  bookingId: 72,
  currentPtsRef: "PTS-2",
  reason: null,
};
const exception = {
  line: 4,
  paymentReference: "PAY-3",
  ptsReference: "PTS-3",
  status: "exception",
  bookingId: 73,
  currentPtsRef: "PTS-OLDER",
  reason: "Existing reference differs",
};
function preview(overrides: Record<string, unknown> = {}) {
  return {
    actorId: 41,
    previewHash: HASH,
    rows: [ready, already, exception],
    readyCount: 1,
    alreadySetCount: 1,
    exceptionCount: 1,
    totalRows: 3,
    ...overrides,
  };
}
function result(overrides: Record<string, unknown> = {}) {
  return {
    actorId: 41,
    rows: [ready, already, exception],
    appliedCount: 1,
    alreadySetCount: 1,
    exceptionCount: 1,
    totalRows: 3,
    ...overrides,
  };
}
let root: Root;
let container: HTMLDivElement;
let onOpenChange: ReturnType<typeof vi.fn>;
let locked: boolean;
let open: boolean;
function text() {
  return document.body.textContent ?? "";
}
async function render(nextOpen = open, strict = false) {
  open = nextOpen;
  const element = React.createElement(
    PortalSessionContext.Provider,
    {
      value: { locked, retainedUser: model.user } as PortalSessionLock,
    },
    React.createElement(PtsReferenceImportDialog, { open, onOpenChange })
  );
  await act(async () =>
    root.render(
      strict ? React.createElement(React.StrictMode, null, element) : element
    )
  );
}
function fileInput(): HTMLInputElement {
  const label = [...document.querySelectorAll("label")].find(
    item => item.textContent === "PTS CSV file"
  );
  if (!label) throw new Error("Missing real file input label");
  return document.getElementById(label.htmlFor) as HTMLInputElement;
}
function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find(
    item =>
      item.textContent === label ||
      (label === "Import matched references" &&
        item.textContent?.startsWith(label))
  );
  if (!found) throw new Error(`Missing real button: ${label}`);
  return found;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
function file(
  name = "returned.csv",
  content = CSV,
  reader?: () => Promise<string>,
  size?: number
) {
  const chosen = new File([content], name, { type: "text/csv" });
  const read = vi.fn(reader ?? (() => Promise.resolve(content)));
  Object.defineProperty(chosen, "text", { value: read });
  if (size !== undefined)
    Object.defineProperty(chosen, "size", { value: size });
  return { chosen, read };
}
async function select(chosen: File) {
  const input = fileInput();
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [chosen],
  });
  await act(async () =>
    input.dispatchEvent(new Event("change", { bubbles: true }))
  );
}
async function finish(value: unknown, call = model.calls.at(-1)!) {
  await act(async () => {
    call.work.resolve(value);
    await call.work.promise;
  });
}
async function fail(reason: unknown, call = model.calls.at(-1)!) {
  await act(async () => {
    call.work.reject(reason);
    await call.work.promise.catch(() => {});
  });
}
async function checked(value = preview()) {
  await select(file().chosen);
  await finish(value);
}
async function escape() {
  await act(async () =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    )
  );
}
async function outside() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
  });
  await act(async () =>
    document.querySelector('[data-slot="dialog-overlay"]')!.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerType: "mouse",
        button: 0,
      })
    )
  );
}
function noRefresh() {
  expect(model.all).not.toHaveBeenCalled();
  expect(model.pending).not.toHaveBeenCalled();
  expect(model.refreshAuth).not.toHaveBeenCalled();
}
beforeEach(() => {
  vi.clearAllMocks();
  model.user = { ...actor };
  model.loading = false;
  model.authError = null;
  model.calls = [];
  model.options = [];
  model.all.mockResolvedValue(undefined);
  model.pending.mockResolvedValue(undefined);
  model.network.mockImplementation(() => {
    throw new Error("Real network is prohibited");
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", model.network);
  vi.stubGlobal("XMLHttpRequest", model.network);
  vi.stubGlobal("WebSocket", model.network);
  document.cookie = "is_impersonating=; Max-Age=0; path=/";
  locked = false;
  open = true;
  onOpenChange = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(model.network).not.toHaveBeenCalled();
  expect(model.refreshAuth).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("PTS reference importer with real ReactDOM and Radix controls", () => {
  it("opens a focused accessible upload dialog without preparation, saving or refresh", async () => {
    await render();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(text()).toContain("Import PTS references");
    expect(text()).toContain(
      "No other booking details or statuses are changed."
    );
    expect(text()).toContain("Maximum 2 MiB and 500 rows");
    expect(fileInput().accept).toBe(".csv,text/csv");
    expect(button("Import matched references").disabled).toBe(true);
    expect(document.querySelector('[role="dialog"]')?.className).toContain(
      "sm:max-w-2xl"
    );
    expect(model.calls).toEqual([]);
    noRefresh();
    expect(
      model.options.every(
        option => option.retry === false && option.gcTime === 0
      )
    ).toBe(true);
  });
  it("automatically prepares exact UTF-8 CSV once, shows mixed counts and only exception rows, and waits for one explicit confirm", async () => {
    await render();
    const chosen = file();
    await select(chosen.chosen);
    expect(chosen.read).toHaveBeenCalledOnce();
    expect(model.calls.map(call => [call.kind, call.input])).toEqual([
      ["prepare", { csvContent: CSV }],
    ]);
    expect(fileInput().disabled).toBe(true);
    await finish(preview());
    const summary = document.querySelector('[aria-label="Matching summary"]')!;
    expect(summary.textContent).toContain("Ready to import1");
    expect(summary.textContent).toContain("Already correct1");
    expect(summary.textContent).toContain("Needs attention1");
    expect(document.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(text()).toContain("PTS-OLDER");
    expect(text()).toContain("Existing reference differs");
    expect(document.querySelector("table a")?.getAttribute("href")).toBe(
      "/bookings/73"
    );
    expect(
      document.querySelectorAll('[role="checkbox"], input[type="checkbox"]')
    ).toHaveLength(0);
    expect(text()).not.toContain("PAY-1");
    expect(button("Import matched references").textContent).toBe(
      "Import matched references (1)"
    );
    expect(button("Import matched references").disabled).toBe(false);
    expect(model.calls).toHaveLength(1);
    noRefresh();
    await click("Import matched references");
    expect(model.calls[1]).toMatchObject({
      kind: "apply",
      input: { csvContent: CSV, expectedPreviewHash: HASH },
    });
    expect(Object.keys(model.calls[1].input).sort()).toEqual([
      "csvContent",
      "expectedPreviewHash",
    ]);
  });
  it("accepts an uppercase CSV extension and leaves additional returned columns untouched", async () => {
    await render();
    const returned =
      'Payment Reference,PTS Reference,Client Name,Email\n"PAY-1","PTS-1","Synthetic Person","fake@example.invalid"\n';
    await select(file("RETURNED.CSV", returned).chosen);
    expect(model.calls[0].input).toEqual({ csvContent: returned });
    await finish(
      preview({
        rows: [ready],
        readyCount: 1,
        alreadySetCount: 0,
        exceptionCount: 0,
        totalRows: 1,
      })
    );
    expect(text()).not.toContain("Synthetic Person");
    expect(text()).not.toContain("fake@example.invalid");
  });
  it("keeps an all-correct file informational and cannot submit a zero-ready import", async () => {
    await render();
    await checked(
      preview({
        rows: [already],
        readyCount: 0,
        alreadySetCount: 1,
        exceptionCount: 0,
        totalRows: 1,
      })
    );
    expect(button("Import matched references").disabled).toBe(true);
    expect(text()).toContain("Already correct1");
    await click("Import matched references");
    expect(model.calls).toHaveLength(1);
    noRefresh();
  });
  it("handles an exceptions-only file without implying it can be imported", async () => {
    await render();
    await checked(
      preview({
        rows: [exception],
        readyCount: 0,
        alreadySetCount: 0,
        exceptionCount: 1,
        totalRows: 1,
      })
    );
    expect(button("Import matched references").disabled).toBe(true);
    expect(document.querySelectorAll("tbody tr")).toHaveLength(1);
    noRefresh();
  });
  it("bounds 500 exception rows in a scrolling table and does not make per-booking requests", async () => {
    await render();
    const rows = Array.from({ length: 500 }, (_, index) => ({
      ...exception,
      line: index + 2,
      paymentReference: `SYNTH-${index}`,
      bookingId: null,
    }));
    await checked(
      preview({
        rows,
        readyCount: 0,
        alreadySetCount: 0,
        exceptionCount: 500,
        totalRows: 500,
      })
    );
    expect(document.querySelectorAll("tbody tr")).toHaveLength(500);
    expect(
      document.querySelector('[aria-label="Exception rows table"]')?.className
    ).toContain("max-h-64");
    expect(document.querySelector("table a")).toBeNull();
    expect(model.calls).toHaveLength(1);
    noRefresh();
  });
  it.each([
    ["returned.xlsx", 12, "Choose a .csv file"],
    ["returned.csv.exe", 12, "Choose a .csv file"],
    ["returned.csv", 2_097_153, "no larger than 2 MiB"],
    ["returned.csv", 0, "non-empty CSV"],
  ])(
    "rejects invalid file %s with size %s before any read/RPC",
    async (name, size, message) => {
      await render();
      const chosen = file(name as string, CSV, undefined, size as number);
      await select(chosen.chosen);
      expect(chosen.read).not.toHaveBeenCalled();
      expect(model.calls).toEqual([]);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        message
      );
      expect(button("Import matched references").disabled).toBe(true);
      noRefresh();
    }
  );
  it("accepts the exact 2 MiB boundary without truncating the source", async () => {
    await render();
    const source = "a".repeat(2_097_152);
    await select(file("returned.csv", source).chosen);
    expect(model.calls[0].input.csvContent).toBe(source);
  });
  it("checks decoded UTF-8 bytes too, rather than trusting file metadata", async () => {
    await render();
    await select(
      file("returned.csv", "é".repeat(1_048_577), undefined, 1).chosen
    );
    expect(model.calls).toEqual([]);
    expect(text()).toContain("no larger than 2 MiB");
  });
  it("does not prepare empty decoded content", async () => {
    await render();
    await select(file("returned.csv", "", undefined, 1).chosen);
    expect(model.calls).toEqual([]);
    expect(text()).toContain("non-empty CSV");
  });
  it("prevents overlapping reads/previews and ignores a file-change event during reading", async () => {
    await render();
    const read = deferred<string>();
    const first = file("first.csv", CSV, () => read.promise);
    const next = file("second.csv");
    await select(first.chosen);
    expect(fileInput().disabled).toBe(true);
    await select(next.chosen);
    expect(next.read).not.toHaveBeenCalled();
    await act(async () => read.resolve(CSV));
    expect(model.calls).toHaveLength(1);
    expect(text()).toContain("first.csv");
    expect(text()).not.toContain("second.csv");
    await select(next.chosen);
    expect(next.read).not.toHaveBeenCalled();
    await finish(preview());
    expect(fileInput().disabled).toBe(false);
  });
  it("synchronously prevents double import, file changes, cancel, close, Escape and outside dismissal while saving", async () => {
    await render();
    await checked();
    const other = file("other.csv");
    await act(async () => {
      button("Import matched references").click();
      button("Import matched references").click();
      button("Cancel").click();
    });
    expect(model.calls).toHaveLength(2);
    expect(button("Import matched references").disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    expect(fileInput().disabled).toBe(true);
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    await select(other.chosen);
    expect(other.read).not.toHaveBeenCalled();
    await escape();
    await outside();
    expect(onOpenChange).not.toHaveBeenCalled();
    await render(false);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await finish(result());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it.each(["Cancel", "Close", "Escape", "Outside"])(
    "ordinary %s preserves the file and owned summary on reopening without extra RPCs",
    async action => {
      await render();
      await checked();
      if (action === "Escape") await escape();
      else if (action === "Outside") await outside();
      else await click(action);
      expect(onOpenChange).toHaveBeenCalledWith(false);
      await render(false);
      await render(true);
      expect(text()).toContain("returned.csv");
      expect(text()).toContain("Ready to import1");
      expect(button("Import matched references").disabled).toBe(false);
      expect(model.calls).toHaveLength(1);
      noRefresh();
    }
  );
  it("lets a pending preparation finish after ordinary close and shows its result on reopen", async () => {
    await render();
    await select(file().chosen);
    await click("Cancel");
    await render(false);
    await finish(preview());
    await render(true);
    expect(button("Import matched references").disabled).toBe(false);
    expect(model.calls).toHaveLength(1);
  });
  it("preserves the selected file after prepare errors and only explicitly rechecks the captured content", async () => {
    await render();
    const chosen = file();
    await select(chosen.chosen);
    await fail(new Error("private provider detail"));
    expect(text()).toContain("Your file is still selected");
    expect(text()).not.toContain("private provider detail");
    expect(button("Import matched references").disabled).toBe(true);
    expect(text()).toContain("returned.csv");
    await render(false);
    await render(true);
    expect(model.calls).toHaveLength(1);
    await click("Check file again");
    expect(chosen.read).toHaveBeenCalledOnce();
    expect(model.calls[1]).toMatchObject({
      kind: "prepare",
      input: { csvContent: CSV },
    });
    await finish(preview());
    expect(button("Import matched references").disabled).toBe(false);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    noRefresh();
  });
  it("preserves an unreadable file and allows an explicit read/preview recheck", async () => {
    await render();
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("reader failed"))
      .mockResolvedValue(CSV);
    const chosen = file("read-again.csv", CSV, read);
    await select(chosen.chosen);
    expect(model.calls).toEqual([]);
    expect(text()).toContain("read-again.csv");
    await click("Check file again");
    expect(read).toHaveBeenCalledTimes(2);
    expect(model.calls).toHaveLength(1);
    await finish(preview());
  });
  it("supports the FileReader UTF-8 fallback without a native File.text method", async () => {
    await render();
    const chosen = new File([CSV], "fallback.csv", { type: "text/csv" });
    Object.defineProperty(chosen, "text", { value: undefined });
    await select(chosen);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    expect(model.calls[0]).toMatchObject({
      kind: "prepare",
      // Native UTF-8 decoding consumes the BOM; all CSV values stay unchanged.
      input: { csvContent: CSV.slice(1) },
    });
  });

  const invalidPreviews: [string, () => unknown][] = [
    ["different actor", () => preview({ actorId: 99 })],
    ["noninteger actor", () => preview({ actorId: 41.5 })],
    ["bad fingerprint", () => preview({ previewHash: "not-a-hash" })],
    [
      "missing fingerprint",
      () => {
        const { previewHash: _, ...rest } = preview();
        return rest;
      },
    ],
    ["corrupt sum", () => preview({ readyCount: 2 })],
    [
      "wrong status counts with valid sum",
      () => preview({ readyCount: 0, alreadySetCount: 2 }),
    ],
    ["row count mismatch", () => preview({ totalRows: 4, readyCount: 2 })],
    ["negative count", () => preview({ readyCount: -1 })],
    ["fractional count", () => preview({ readyCount: 1.5 })],
    ["oversized count", () => preview({ totalRows: 501 })],
    ["unknown root field", () => preview({ commissionPaid: true })],
    [
      "unknown row field",
      () =>
        preview({
          rows: [
            { ...ready, clientEmail: "private@example.invalid" },
            already,
            exception,
          ],
        }),
    ],
    [
      "unknown status",
      () =>
        preview({
          rows: [{ ...ready, status: "applied" }, already, exception],
        }),
    ],
    [
      "missing booking match",
      () =>
        preview({ rows: [{ ...ready, bookingId: null }, already, exception] }),
    ],
    [
      "unsafe booking ID",
      () =>
        preview({
          rows: [
            { ...ready, bookingId: Number.MAX_SAFE_INTEGER + 1 },
            already,
            exception,
          ],
        }),
    ],
    [
      "empty payment reference",
      () =>
        preview({
          rows: [{ ...ready, paymentReference: " " }, already, exception],
        }),
    ],
    [
      "empty PTS reference",
      () =>
        preview({ rows: [{ ...ready, ptsReference: "" }, already, exception] }),
    ],
    [
      "ready has an existing reference",
      () =>
        preview({
          rows: [{ ...ready, currentPtsRef: "PTS-OLD" }, already, exception],
        }),
    ],
    [
      "already correct disagrees",
      () =>
        preview({
          rows: [ready, { ...already, currentPtsRef: "PTS-WRONG" }, exception],
        }),
    ],
    [
      "exception missing reason",
      () => preview({ rows: [ready, already, { ...exception, reason: null }] }),
    ],
    [
      "duplicate CSV line",
      () => preview({ rows: [ready, { ...already, line: 2 }, exception] }),
    ],
    [
      "invalid CSV line",
      () => preview({ rows: [{ ...ready, line: 0 }, already, exception] }),
    ],
    [
      "oversized reference",
      () =>
        preview({
          rows: [
            { ...ready, paymentReference: "x".repeat(4097) },
            already,
            exception,
          ],
        }),
    ],
    [
      "more than 500 rows",
      () =>
        preview({
          rows: Array.from({ length: 501 }, (_, index) => ({
            ...exception,
            line: index + 2,
          })),
          readyCount: 0,
          alreadySetCount: 0,
          exceptionCount: 501,
          totalRows: 501,
        }),
    ],
    ["null response", () => null],
  ];
  it.each(invalidPreviews)(
    "fails closed on untrusted preview: %s",
    async (_, invalid) => {
      await render();
      await select(file().chosen);
      await finish(invalid());
      expect(button("Import matched references").disabled).toBe(true);
      await click("Import matched references");
      expect(model.calls).toHaveLength(1);
      expect(
        document.querySelector('[aria-label="Matching summary"]')
      ).toBeNull();
      expect(text()).toContain("could not be verified");
      expect(button("Check file again")).toBeDefined();
      noRefresh();
    }
  );

  const deniedActors: [string, Record<string, unknown> | null][] = [
    ["logged out", null],
    ["different actor", { ...actor, id: 99 }],
    ["read-only human", { ...actor, readOnly: true }],
    [
      "exact Grok identity even without read-only flag",
      { ...actor, email: "1t0pbsh3@mail.grokbot.com" },
    ],
    [
      "Grok casing/whitespace",
      { ...actor, email: " 1T0PBSH3@MAIL.GROKBOT.COM " },
    ],
    ["password change", { ...actor, mustChangePassword: true }],
    ["inactive", { ...actor, isActive: false }],
    ["suspended", { ...actor, portalStatus: "suspended" }],
    ["onboarding", { ...actor, portalStatus: "onboarding" }],
    ["unknown status", { ...actor, portalStatus: undefined }],
    ["agent", { ...actor, role: "agent" }],
    ["business staff", { ...actor, businessStaffOnly: true }],
    ["support impersonation", { ...actor, supportImpersonation: true }],
    ["impersonated identity", { ...actor, impersonatedBy: 12 }],
    ["bot", { ...actor, isBot: true }],
    ["bad identity", { ...actor, id: 0 }],
  ];
  it.each(deniedActors)(
    "clears private file/preview on %s and never prepares automatically after authority returns",
    async (_, next) => {
      await render();
      await checked();
      model.user = next;
      await render();
      expect(text()).not.toContain("PTS-OLDER");
      expect(text()).not.toContain("returned.csv");
      if (next?.id === 99)
        expect(button("Import matched references").disabled).toBe(true);
      else expect(document.querySelector('[role="dialog"]')).toBeNull();
      model.user = { ...actor };
      await render();
      expect(button("Import matched references").disabled).toBe(true);
      expect(text()).not.toContain("returned.csv");
      expect(model.calls).toHaveLength(1);
      noRefresh();
    }
  );
  it("checks the actual session context lock with a retained active admin, discarding private preview immediately", async () => {
    await render();
    await checked();
    locked = true;
    await render();
    expect(model.user).toEqual(actor);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(text()).not.toContain("PTS-OLDER");
    locked = false;
    await render();
    expect(button("Import matched references").disabled).toBe(true);
    expect(text()).not.toContain("returned.csv");
    expect(model.calls).toHaveLength(1);
    noRefresh();
  });
  it.each(["loading", "auth error", "impersonation cookie"])(
    "fails closed and clears private data on %s",
    async reason => {
      await render();
      await checked();
      if (reason === "loading") model.loading = true;
      else if (reason === "auth error")
        model.authError = new Error("temporary auth outage");
      else document.cookie = "is_impersonating=true; path=/";
      await render();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      model.loading = false;
      model.authError = null;
      document.cookie = "is_impersonating=; Max-Age=0; path=/";
      await render();
      expect(button("Import matched references").disabled).toBe(true);
      expect(model.calls).toHaveLength(1);
    }
  );
  it("allows genuine active super admin without changing the auth observer or refreshing auth", async () => {
    model.user = { ...actor, role: "super_admin" };
    await render();
    await checked();
    expect(button("Import matched references").disabled).toBe(false);
    noRefresh();
  });
  it.each(["actor", "retained-user lock", "unmount"])(
    "ignores a late source file read after %s",
    async reason => {
      await render();
      const read = deferred<string>();
      await select(file("late.csv", CSV, () => read.promise).chosen);
      if (reason === "actor") {
        model.user = { ...actor, id: 99 };
        await render();
      } else if (reason === "retained-user lock") {
        locked = true;
        await render();
      } else await act(async () => root.render(null));
      await act(async () => read.resolve(CSV));
      expect(model.calls).toEqual([]);
      noRefresh();
      model.user = { ...actor };
      locked = false;
      await render();
      expect(text()).not.toContain("late.csv");
    }
  );
  it.each(["actor", "retained-user lock", "unmount"])(
    "ignores old prepare replies after %s and a new file selection",
    async reason => {
      await render();
      await select(file("old.csv").chosen);
      const old = model.calls[0];
      if (reason === "actor") model.user = { ...actor, id: 99 };
      else if (reason === "retained-user lock") locked = true;
      else await act(async () => root.render(null));
      await render();
      model.user = { ...actor };
      locked = false;
      await render();
      await select(
        file("new.csv", "Payment Reference,PTS Reference\nNEW,NEW-PTS\n").chosen
      );
      await finish(preview(), old);
      expect(text()).not.toContain("PTS-OLDER");
      expect(text()).toContain("new.csv");
      expect(button("Import matched references").disabled).toBe(true);
      await finish(preview());
      expect(button("Import matched references").disabled).toBe(false);
      expect(model.calls).toHaveLength(2);
      noRefresh();
    }
  );
  it("ignores a late failed preview after actor change rather than overwriting the new actor's draft", async () => {
    await render();
    await select(file("old.csv").chosen);
    const old = model.calls[0];
    model.user = { ...actor, id: 99 };
    await render();
    await select(file("new.csv").chosen);
    await fail(new Error("old failure"), old);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(text()).toContain("new.csv");
    expect(fileInput().disabled).toBe(true);
    noRefresh();
  });
  it.each(["actor", "retained-user lock", "unmount"])(
    "ignores late save success after %s without refreshing another actor's booking caches",
    async reason => {
      await render();
      await checked();
      await click("Import matched references");
      const old = model.calls[1];
      if (reason === "actor") {
        model.user = { ...actor, id: 99 };
        await render();
      } else if (reason === "retained-user lock") {
        locked = true;
        await render();
      } else await act(async () => root.render(null));
      await finish(result(), old);
      noRefresh();
      expect(text()).not.toContain("Import completed");
      model.user = { ...actor };
      locked = false;
      await render();
      expect(button("Import matched references").disabled).toBe(true);
    }
  );
  it("does not overwrite a new actor's valid preview with an old actor's late save error", async () => {
    await render();
    await checked();
    await click("Import matched references");
    const old = model.calls[1];
    model.user = { ...actor, id: 99 };
    await render();
    await checked(preview({ actorId: 99 }));
    await fail(new Error("old uncertain failure"), old);
    expect(button("Import matched references").disabled).toBe(false);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    noRefresh();
  });
  it("clears an obsolete preview when a new file is selected and applies only the new source and hash", async () => {
    await render();
    await checked();
    const source = "Payment Reference,PTS Reference\nNEXT,NEXT-PTS\n";
    await select(file("new.csv", source).chosen);
    expect(
      document.querySelector('[aria-label="Matching summary"]')
    ).toBeNull();
    expect(button("Import matched references").disabled).toBe(true);
    const nextRow = {
      ...ready,
      paymentReference: "NEXT",
      ptsReference: "NEXT-PTS",
    };
    await finish(
      preview({
        previewHash: "b".repeat(64),
        rows: [nextRow],
        readyCount: 1,
        alreadySetCount: 0,
        exceptionCount: 0,
        totalRows: 1,
      })
    );
    await click("Import matched references");
    expect(model.calls[2].input).toEqual({
      csvContent: source,
      expectedPreviewHash: "b".repeat(64),
    });
    noRefresh();
  });
  it.each(["conflict", "uncertain"])(
    "retains the file but revokes apply authority after a %s save failure until explicit recheck",
    async reason => {
      await render();
      const chosen = file();
      await select(chosen.chosen);
      await finish(preview());
      await click("Import matched references");
      await fail(
        reason === "conflict"
          ? { data: { code: "CONFLICT" }, message: "private diagnostic" }
          : new Error("private diagnostic")
      );
      expect(text()).not.toContain("private diagnostic");
      expect(text()).toContain("returned.csv");
      expect(text()).toContain(
        reason === "conflict"
          ? "changed since this summary"
          : "Check the booking references before retrying"
      );
      expect(button("Import matched references").disabled).toBe(true);
      await click("Import matched references");
      await render(false);
      await render(true);
      expect(model.calls).toHaveLength(2);
      noRefresh();
      await click("Check file again");
      expect(model.calls[2]).toMatchObject({
        kind: "prepare",
        input: { csvContent: CSV },
      });
      expect(chosen.read).toHaveBeenCalledOnce();
      await finish(preview());
      expect(button("Import matched references").disabled).toBe(false);
      expect(model.calls.filter(call => call.kind === "apply")).toHaveLength(1);
    }
  );
  const invalidResults: [string, () => unknown][] = [
    ["different actor", () => result({ actorId: 99 })],
    ["incorrect applied count", () => result({ appliedCount: 0 })],
    ["changed already count", () => result({ alreadySetCount: 0 })],
    ["changed attention count", () => result({ exceptionCount: 0 })],
    ["changed total", () => result({ totalRows: 4 })],
    [
      "unrelated booking",
      () =>
        result({ rows: [{ ...ready, bookingId: 999 }, already, exception] }),
    ],
    [
      "different file reference",
      () =>
        result({
          rows: [{ ...ready, ptsReference: "UNRELATED" }, already, exception],
        }),
    ],
    [
      "extra private response field",
      () => result({ clientEmail: "private@example.invalid" }),
    ],
    ["null result", () => null],
  ];
  it.each(invalidResults)(
    "treats invalid or stale save result (%s) as uncertain, never as success or new apply permission",
    async (_, invalid) => {
      await render();
      await checked();
      await click("Import matched references");
      await finish(invalid());
      expect(text()).not.toContain("Import completed");
      expect(text()).not.toContain("private@example.invalid");
      expect(text()).toContain("outcome could not be verified");
      expect(text()).toContain("Check the booking references before retrying");
      expect(button("Import matched references").disabled).toBe(true);
      expect(button("Check file again")).toBeDefined();
      expect(
        document.querySelector('[aria-label="Matching summary"]')
      ).toBeNull();
      noRefresh();
    }
  );
  it("shows authoritative applied/already/attention counts, hides the obsolete preview and refreshes only the two approved existing booking queries", async () => {
    await render();
    await checked();
    await click("Import matched references");
    await finish(result());
    expect(text()).toContain(
      "1 references imported. 1 already correct. 1 need attention."
    );
    expect(text()).toContain(
      "Already-correct and attention rows were not changed."
    );
    expect(
      document.querySelector('[aria-label="Matching summary"]')
    ).toBeNull();
    expect(
      [...document.querySelectorAll("button")].some(item =>
        item.textContent?.startsWith("Import matched references")
      )
    ).toBe(false);
    expect(model.all).toHaveBeenCalledOnce();
    expect(model.all).toHaveBeenCalledWith();
    expect(model.pending).toHaveBeenCalledOnce();
    expect(model.pending).toHaveBeenCalledWith();
    expect(model.calls.map(call => call.kind)).toEqual(["prepare", "apply"]);
    expect(model.calls[1].input).not.toHaveProperty("status");
    expect(model.calls[1].input).not.toHaveProperty("commissionPaid");
    expect(text()).not.toContain("all rows updated");
    expect(onOpenChange).not.toHaveBeenCalled();
    await click("Close");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await render(false);
    await render(true);
    expect(text()).toContain("Import completed");
    expect(model.calls).toHaveLength(2);
  });
  it("does not turn a confirmed import into a failed save when the booking cache refresh fails", async () => {
    model.all.mockRejectedValue(new Error("cache unavailable"));
    await render();
    await checked();
    await click("Import matched references");
    await finish(result());
    expect(text()).toContain("Import completed");
    expect(text()).toContain("booking lists could not refresh");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(model.calls).toHaveLength(2);
  });
  it("does not submit or mutate on Enter in the file input", async () => {
    await render();
    await checked();
    await act(async () =>
      fileInput().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      )
    );
    expect(model.calls).toHaveLength(1);
    noRefresh();
  });
  it("supports StrictMode without an automatic prepare or duplicate import", async () => {
    await render(true, true);
    await checked();
    await click("Import matched references");
    await finish(result());
    expect(model.calls.map(call => call.kind)).toEqual(["prepare", "apply"]);
    expect(text()).toContain("Import completed");
  });
});

describe("server-to-dialog reference contract", () => {
  it("accepts already-correct lowercase/padded historical references without changing them", async () => {
    await render();
    await checked(
      preview({
        rows: [ready, { ...already, currentPtsRef: " pts-2 " }, exception],
      })
    );
    expect(button("Import matched references").disabled).toBe(false);
    expect(text()).toContain("Already correct1");
    expect(model.calls).toHaveLength(1);
    noRefresh();
  });
  it("explains server exception codes in plain English without exposing internal codes", async () => {
    await render();
    await checked(
      preview({
        rows: [
          ready,
          already,
          { ...exception, reason: "existing_different_pts_reference" },
        ],
      })
    );
    expect(text()).toContain(
      "The booking already has a different PTS reference; it is kept unchanged."
    );
    expect(text()).not.toContain("existing_different_pts_reference");
    expect(button("Import matched references").disabled).toBe(false);
    noRefresh();
  });
});
