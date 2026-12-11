// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRouter } from "../../../../server/routers";
import type { StaffCalendarSettingsDto } from "@shared/staff-calendar-settings";
import { trpc } from "@/lib/trpc";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import StaffCalendarSettings, {
  SecureBookingLink,
} from "./StaffCalendarSettings";
import StaffCalls from "@/pages/staff/StaffCalls";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";

const TOKEN = "a".repeat(43);
const SECRET = "cal_NEVER_STORE_TEST_SECRET";
const actor = {
  id: 9,
  role: "super_admin",
  name: "Admin",
  isActive: true,
  mustChangePassword: false,
  portalStatus: "active",
  readOnly: false,
};
function fixture(): StaffCalendarSettingsDto {
  return {
    actorId: 9,
    revision: 4,
    hosts: [
      {
        hostUserId: 9,
        name: "Matt",
        mode: "public",
        source: "environment",
        configured: true,
        hasApiKey: true,
        expectedCalUserId: 90,
        oneToOneEventTypeId: 901,
        oneToOneDurationMinutes: 15,
        developmentEventTypeId: 902,
        accountabilityEventTypeId: 903,
        orbitSupportEventTypeId: 904,
        bookingPath: "/my-calls?hostId=9&book=1",
      },
      {
        hostUserId: 10,
        name: "Tom",
        mode: "link_only",
        source: "portal",
        configured: false,
        hasApiKey: false,
        expectedCalUserId: null,
        oneToOneEventTypeId: null,
        oneToOneDurationMinutes: 15,
        developmentEventTypeId: null,
        accountabilityEventTypeId: null,
        orbitSupportEventTypeId: null,
        bookingPath: null,
      },
    ],
    discovery: { eventTypeIds: [], eventSlugs: ["jlt-discovery"] },
  };
}
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (error: any) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { resolve, reject, promise };
}
let me: any, dto: StaffCalendarSettingsDto, locked: boolean;
let calls: { path: string; input: any; type: string }[];
let handlers: Record<string, (input: any) => any>;
let root: Root,
  container: HTMLDivElement,
  query: QueryClient,
  client: ReturnType<typeof trpc.createClient>;
let current: React.ReactNode;
const network = vi.fn(() => {
  throw new Error("No external network permitted");
});
function provider() {
  return (
    <trpc.Provider client={client} queryClient={query}>
      <QueryClientProvider client={query}>
        <PortalSessionContext.Provider
          value={{ locked, retainedUser: locked ? me : null }}
        >
          {current}
        </PortalSessionContext.Provider>
      </QueryClientProvider>
    </trpc.Provider>
  );
}
async function flush(action = () => {}) {
  await act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
}
async function render(node: React.ReactNode = <StaffCalendarSettings />) {
  current = node;
  await flush(() => root.render(provider()));
  await flush();
}
async function until(test: () => boolean) {
  for (let i = 0; i < 40 && !test(); i++) await flush();
  expect(test()).toBe(true);
}
function button(text: string) {
  const item = Array.from(
    container.querySelectorAll<HTMLButtonElement>("button")
  ).find(item => item.textContent?.trim() === text);
  expect(item, text).toBeTruthy();
  return item!;
}
async function click(text: string) {
  await flush(() => button(text).click());
  await flush();
}
function field(label: string) {
  const item = Array.from(container.querySelectorAll("label"))
    .find(item => item.querySelector("span")?.textContent === label)
    ?.querySelector<HTMLInputElement | HTMLSelectElement>("input,select");
  expect(item, label).toBeTruthy();
  return item!;
}
async function change(label: string, value: string) {
  const input = field(label);
  await flush(() => {
    const proto =
      input instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(
      new Event(input instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
    if (!(input instanceof HTMLSelectElement))
      input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function selectHost(id = "9") {
  await change("Staff host · new or edit", id);
}
function writes() {
  return calls.filter(call => call.type === "mutation");
}
function secretInput() {
  return container.querySelector<HTMLInputElement>('input[type="password"]')!;
}
function typeSecret() {
  secretInput().value = SECRET;
}
async function setActor(next: any) {
  me = { ...me, ...next };
  await flush(() =>
    query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), me)
  );
  await render(current);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", network);
  network.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/admin/staff-calls");
  me = { ...actor };
  dto = fixture();
  locked = false;
  calls = [];
  handlers = {};
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        calls.push({ path: op.path, input: op.input, type: op.type });
        Promise.resolve()
          .then(() => {
            if (handlers[op.path]) return handlers[op.path](op.input);
            if (op.path === "auth.me") return me;
            if (op.path === "staffCalendarSettings.list")
              return structuredClone(dto);
            if (op.path === "staffCalendarSettings.shareLink")
              return {
                actorId: me.id,
                hostUserId: (op.input as any).hostUserId,
                revision: dto.revision,
                mode: "link_only",
                bookingPath: `/my-calls?hostId=${(op.input as any).hostUserId}&book=1&token=${TOKEN}`,
              };
            if (op.path.startsWith("staffCalendarSettings.")) {
              dto = { ...dto, revision: dto.revision + 1 };
              return structuredClone(dto);
            }
            if (op.path === "staffCalls.hosts")
              return [
                { id: 9, name: "Matt" },
                { id: 10, name: "Tom" },
                { id: 11, name: "Kirsty" },
              ];
            if (op.path === "staffCalls.context")
              return {
                actorId: me.id,
                canManage: true,
                canViewTeam: me.role !== "agent",
                reasons: [...STAFF_CALL_REASONS],
                provider: { connected: false, message: "Not connected" },
              };
            if (op.path === "staffCalls.diary")
              return { items: [], nextCursor: null };
            if (op.path === "staffHolidays.context")
              throw new Error("Synthetic holidays unavailable");
            throw new Error(`Unexpected transport call ${op.path}`);
          })
          .then(
            data => {
              observer.next({ result: { data } });
              observer.complete();
            },
            error => observer.error(TRPCClientError.from(error))
          );
        return () => {};
      });
  client = trpc.createClient({ links: [link] });
  query = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await flush(() => root.unmount());
  query.clear();
  container.remove();
  expect(network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("calendar settings in the real DOM with transport-only stubs", () => {
  it.each([
    { role: "admin" },
    { role: "agent" },
    { readOnly: true },
    { isActive: false },
    { mustChangePassword: true },
  ])("denies settings and mounts no settings RPC for %j", async patch => {
    me = { ...me, ...patch };
    await render();
    expect(container.textContent).toContain("Calendar settings unavailable");
    expect(
      calls.some(call => call.path.startsWith("staffCalendarSettings."))
    ).toBe(false);
  });
  it("shows only real configuration, never claims connected, and loads a new host as link only", async () => {
    await render();
    await until(() => !!container.querySelector("table"));
    expect(container.textContent).toContain(
      "Not connected / missing: API key, Cal.com user ID, 15-minute support event"
    );
    expect(container.textContent).toContain("Configured · checked at booking");
    await selectHost("11");
    expect(field("Agent booking visibility").value).toBe("link_only");
    expect(secretInput().type).toBe("password");
    expect(secretInput().value).toBe("");
    expect(secretInput().required).toBe(true);
    expect(writes()).toEqual([]);
  });
  it("explicitly saves, preserves optional event types and never reads back or stores the key", async () => {
    await render();
    await selectHost();
    typeSecret();
    await change("Support event type ID · 15 minutes (required)", "911");
    expect(writes()).toEqual([]);
    await click("Save host calendar");
    expect(writes()).toEqual([
      {
        path: "staffCalendarSettings.save",
        type: "mutation",
        input: {
          hostUserId: 9,
          expectedRevision: 4,
          expectedCalUserId: 90,
          mode: "public",
          oneToOneEventTypeId: 911,
          oneToOneDurationMinutes: 15,
          developmentEventTypeId: 902,
          accountabilityEventTypeId: 903,
          orbitSupportEventTypeId: 904,
          apiKey: SECRET,
        },
      },
    ]);
    await until(() =>
      container.textContent!.includes("Host calendar settings saved.")
    );
    expect(secretInput().value).toBe("");
    expect(container.textContent).not.toContain(SECRET);
    expect(JSON.stringify(localStorage)).not.toContain(SECRET);
    expect(JSON.stringify(sessionStorage)).not.toContain(SECRET);
    expect(
      writes().every(
        call => !Object.keys(call.input).some(key => /email/i.test(key))
      )
    ).toBe(true);
  });
  it("retains an existing secret by omitting apiKey when blank and validates required support IDs", async () => {
    await render();
    await selectHost();
    await change("Support event type ID · 15 minutes (required)", "0");
    expect(button("Save host calendar").disabled).toBe(true);
    await change("Support event type ID · 15 minutes (required)", "901");
    await click("Save host calendar");
    expect(writes()[0].input).not.toHaveProperty("apiKey");
  });
  it("clears the password when switching hosts, locking, changing accounts, routes or unmounting", async () => {
    await render();
    await selectHost();
    typeSecret();
    const old = secretInput();
    await selectHost("10");
    expect(old.value).toBe("");
    expect(secretInput().value).toBe("");
    typeSecret();
    const locking = secretInput();
    locked = true;
    await render(current);
    expect(locking.value).toBe("");
    expect(secretInput()).toBeNull();
    locked = false;
    await render(current);
    await selectHost();
    typeSecret();
    const switching = secretInput();
    await setActor({ id: 12 });
    expect(switching.value).toBe("");
    dto.actorId = 12;
    await render(<StaffCalendarSettings key="fresh" />);
    await selectHost();
    typeSecret();
    const routing = secretInput();
    await flush(() =>
      window.history.pushState(null, "", "/admin/staff-calls?settings=changed")
    );
    await render(current);
    expect(routing.value).toBe("");
    await selectHost();
    typeSecret();
    const unmounting = secretInput();
    await render(<div>Closed</div>);
    expect(unmounting.value).toBe("");
    expect(writes()).toEqual([]);
  });
  it("blocks concurrent saves, sanitises errors and requires reload after a revision conflict", async () => {
    const pending = deferred();
    handlers["staffCalendarSettings.save"] = () => pending.promise;
    await render();
    await selectHost();
    typeSecret();
    await click("Save host calendar");
    expect(button("Save host calendar").disabled).toBe(true);
    expect(secretInput().value).toBe("");
    await click("Save host calendar");
    expect(writes()).toHaveLength(1);
    await flush(() =>
      pending.reject(
        new TRPCClientError(`private ${SECRET}`, {
          result: {
            error: {
              message: "Conflict",
              code: -32009,
              data: { code: "CONFLICT", httpStatus: 409 },
            },
          } as any,
        })
      )
    );
    expect(container.textContent).not.toContain(SECRET);
    expect(container.textContent).toMatch(/Reload settings/);
    expect(button("Save host calendar").disabled).toBe(true);
    await click("Reload settings");
    await selectHost();
    expect(button("Save host calendar").disabled).toBe(false);
  });
  it("rotates only after explicit secondary confirmation with the loaded revision", async () => {
    dto.hosts[1].configured = true;
    dto.hosts[1].hasApiKey = true;
    await render();
    await selectHost("10");
    typeSecret();
    await click("Rotate old booking link…");
    expect(writes()).toEqual([]);
    expect(container.textContent).toContain(
      "Existing appointments remain manageable"
    );
    await click("Confirm rotate booking link");
    expect(writes()).toEqual([
      {
        path: "staffCalendarSettings.rotateLink",
        input: { hostUserId: 10, expectedRevision: 4 },
        type: "mutation",
      },
    ]);
    expect(secretInput().value).toBe("");
  });
  it("edits the exact discovery allowlist separately and never toggles emails", async () => {
    await render();
    expect(field("Discovery event slugs · comma-separated").value).toBe(
      "jlt-discovery"
    );
    await change("Discovery event type IDs · comma-separated", "101, 102");
    await change(
      "Discovery event slugs · comma-separated",
      "jlt-discovery, separate-discovery"
    );
    expect(writes()).toEqual([]);
    await click("Save discovery allowlist");
    expect(writes()).toEqual([
      {
        path: "staffCalendarSettings.saveDiscovery",
        type: "mutation",
        input: {
          expectedRevision: 4,
          eventTypeIds: [101, 102],
          eventSlugs: ["jlt-discovery", "separate-discovery"],
        },
      },
    ]);
  });
  it("hides settings behind a super-admin-only inline toggle, while ordinary staff can copy their own RPC link", async () => {
    me.role = "agent";
    await render(<StaffCalls />);
    await until(() => container.textContent!.includes("Your own diary"));
    expect(container.textContent).not.toContain("Calendar settings");
    await until(() => !!container.querySelector('a[href*="token="]'));
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await click("Copy booking link");
    expect(copy).toHaveBeenCalledWith(
      `${window.location.origin}/my-calls?hostId=9&book=1&token=${TOKEN}`
    );
    expect(
      calls.some(
        call =>
          call.path === "staffCalendarSettings.shareLink" &&
          call.input.hostUserId === 9
      )
    ).toBe(true);
    expect(calls.some(call => call.path === "staffCalendarSettings.list")).toBe(
      false
    );
    await setActor({ role: "super_admin" });
    await click("Calendar settings");
    await until(
      () => !!container.querySelector('[aria-label="Calendar settings"]')
    );
    expect(calls.some(call => call.path === "staffCalendarSettings.list")).toBe(
      true
    );
  });
  it("uses only exact actor-bound Portal paths returned by shareLink and never guesses one", async () => {
    const waiting = deferred();
    handlers["staffCalendarSettings.shareLink"] = () => waiting.promise;
    await render(<SecureBookingLink actorId={9} hostUserId={10} />);
    expect(container.querySelector("a")).toBeNull();
    expect(button("Copy booking link").disabled).toBe(true);
    await flush(() =>
      waiting.resolve({
        actorId: 9,
        hostUserId: 10,
        mode: "link_only",
        revision: 4,
        bookingPath: "https://cal.example/private?apiKey=SECRET",
      })
    );
    expect(container.querySelector("a")).toBeNull();
    expect(button("Copy booking link").disabled).toBe(true);
    expect(container.textContent).not.toContain("apiKey");
  });
  it("rejects stale responses from another account without exposing settings", async () => {
    handlers["staffCalendarSettings.list"] = () => ({ ...dto, actorId: 91 });
    await render();
    expect(container.querySelector("table")).toBeNull();
    expect(container.querySelector("form")).toBeNull();
  });

  it("preserves Matt's legacy profiles on a mode-only save and converts only after explicit customisation", async () => {
    await render();
    await selectHost();
    expect(
      container.querySelector('[aria-label="Host call types"]')
    ).toBeNull();
    await change("Agent booking visibility", "staff_only");
    await click("Save host calendar");
    expect(writes()[0].input).toMatchObject({
      mode: "staff_only",
      oneToOneEventTypeId: 901,
      developmentEventTypeId: 902,
      accountabilityEventTypeId: 903,
      orbitSupportEventTypeId: 904,
    });
    expect(writes()[0].input).not.toHaveProperty("appointmentTypes");
    await until(() => !button("Save host calendar").disabled);
    await click("Customise call types");
    expect(writes()).toHaveLength(1);
    expect(field("Call type 1 name").value).toBe("Support quick questions 1:1");
    expect(field("Call type 1 duration (minutes)").disabled).toBe(true);
    await change("Call type 1 name", "Renamed support");
    await click("Save host calendar");
    expect(writes()[1].input.appointmentTypes).toEqual([
      {
        key: "support",
        label: "Renamed support",
        durationMinutes: 15,
        eventTypeId: 901,
      },
      {
        key: "accountability",
        label: "Accountability & motivational support",
        durationMinutes: 15,
        eventTypeId: 903,
      },
      {
        key: "orbit_support",
        label: "Orbit support & enquiry/booking help",
        durationMinutes: 30,
        eventTypeId: 904,
      },
      {
        key: "development",
        label: "Development / coaching",
        durationMinutes: 30,
        eventTypeId: 902,
      },
    ]);
    expect(writes()[1].input).not.toHaveProperty("oneToOneEventTypeId");
  });

  it("offers Kirsty's exact four choices only as an explicit unsaved draft, with no inferred IDs", async () => {
    handlers["staffCalls.hosts"] = () => [{ id: 660, name: "Kirsty" }];
    await render();
    await selectHost("660");
    expect(field("Call type 1 name").value).toBe("");
    expect(
      container.querySelectorAll('[aria-label^="Call type "]')
    ).toHaveLength(1);
    await click("Use Kirsty’s call types");
    expect(
      container.querySelectorAll('[aria-label^="Call type "]')
    ).toHaveLength(4);
    const names = [
      "SEN support Chat 1:1",
      "Confidential Wellness Support Call 1:1",
      "Support quick questions 1:1",
      "Training Academy - Mandatory Sign Off Face to Face Meeting 1:1",
    ];
    for (let i = 0; i < 4; i++) {
      expect(field(`Call type ${i + 1} name`).value).toBe(names[i]);
      expect(field(`Call type ${i + 1} duration (minutes)`).value).toBe(
        String([15, 30, 15, 30][i])
      );
      expect(field(`Call type ${i + 1} Cal.com event ID`).value).toBe("");
    }
    expect(writes()).toEqual([]);
    expect(button("Save host calendar").disabled).toBe(true);
    await change("Expected Cal.com user ID", "66000");
    typeSecret();
    for (let i = 0; i < 4; i++)
      await change(`Call type ${i + 1} Cal.com event ID`, String(66001 + i));
    await change("Call type 2 Cal.com event ID", "66001");
    expect(button("Save host calendar").disabled).toBe(true);
    await change("Call type 2 Cal.com event ID", "66002");
    await click("Save host calendar");
    expect(writes()).toHaveLength(1);
    const saved = writes()[0].input;
    expect(saved).not.toHaveProperty("oneToOneEventTypeId");
    expect(saved.appointmentTypes.map((type: any) => type.label)).toEqual(
      names
    );
    expect(
      saved.appointmentTypes.map((type: any) => type.durationMinutes)
    ).toEqual([15, 30, 15, 30]);
    expect(
      saved.appointmentTypes.every((type: any) =>
        /^custom_[a-z0-9_-]{1,40}$/.test(type.key)
      )
    ).toBe(true);
    expect(
      new Set(saved.appointmentTypes.map((type: any) => type.key)).size
    ).toBe(4);
    expect(secretInput().value).toBe("");
    expect(container.textContent).not.toContain(SECRET);
    expect(JSON.stringify(localStorage)).not.toContain(SECRET);
    expect(JSON.stringify(sessionStorage)).not.toContain(SECRET);
  });

  it("edits an existing arbitrary-duration catalogue without changing keys and rejects an empty list", async () => {
    dto.hosts[0].appointmentTypes = [
      {
        key: "custom_retained",
        label: "Existing session",
        durationMinutes: 45,
        eventTypeId: 990,
      },
    ];
    await render();
    await selectHost();
    expect(field("Call type 1 duration (minutes)").value).toBe("45");
    await change("Call type 1 name", "Renamed session");
    await change("Call type 1 description (optional)", "Helpful context");
    await click("Save host calendar");
    expect(writes()[0].input.appointmentTypes).toEqual([
      {
        key: "custom_retained",
        label: "Renamed session",
        durationMinutes: 45,
        eventTypeId: 990,
        description: "Helpful context",
      },
    ]);
    await until(() => !button("Save host calendar").disabled);
    await click("Remove call type 1");
    expect(button("Save host calendar").disabled).toBe(true);
    await click("Add call type");
    expect(field("Call type 1 name").value).toBe("");
    expect(button("Save host calendar").disabled).toBe(true);
    expect(writes()).toHaveLength(1);
  });
});
