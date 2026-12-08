// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  hooks: [] as { path: string; enabled: boolean }[],
  mutations: [] as { path: string; input: any }[],
  invalidate: vi.fn(async () => undefined),
  navigate: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/components/PortalLayout", () => ({ SidebarGroup: () => null }));
vi.mock("wouter", () => ({
  Link: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
  useLocation: () => ["/bookings/new", mock.navigate],
}));
vi.mock("sonner", () => ({ toast: { error: mock.error, success: vi.fn() } }));
// Keep the page, native form controls and real Radix confirmation/success dialogs
// mounted; substitute only the country picker boundary with a native select.
vi.mock("@/components/CountrySelect", () => ({
  default: ({ value, onChange }: any) => React.createElement("select", {
    "aria-label": "Destination Country", value,
    onChange: (event: React.ChangeEvent<HTMLSelectElement>) => onChange(event.target.value),
  }, React.createElement("option", { value: "" }, "Select destination country..."),
  React.createElement("option", { value: "Spain" }, "Spain")),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any => new Proxy({}, {
    get: (_target, key: string) => {
      if (key === "useUtils") return () => ({ bookings: { myBookings: { invalidate: mock.invalidate } } });
      if (key === "useQuery") return (_input: any, options: any = {}) => {
        mock.hooks.push({ path, enabled: options.enabled !== false });
        return { data: path === "fnf.getBalance" ? { hasAllocation: true, remaining: 2 } : [] };
      };
      if (key === "useMutation") return () => ({
        isPending: false,
        mutateAsync: async (input: any) => {
          mock.mutations.push({ path, input });
          return { id: 71, clientName: input.clientName, departureDate: input.departureDate };
        },
      });
      return node(path ? `${path}.${key}` : key);
    },
  });
  return { trpc: node() };
});

import RegisterBooking from "./RegisterBooking";
import { BusinessStaffPortalProvider } from "@/pages/business/BusinessStaffPortalLayout";
import { DEFAULT_BUSINESS_STAFF_PERMISSIONS } from "@shared/business-staff";

const acknowledgement = "I confirm this is a historic booking, not a new or recent booking.";
const orbitNotice = "New or recent bookings must be added and registered in Orbit.";
let container: HTMLDivElement;
let root: Root;
function staffAuthority(permissionOverrides: Record<string, boolean> = {}, overrides: Record<string, any> = {}) {
  return {
    managed: true, active: true, owner: { name: "Business owner" },
    membership: { permissions: { ...DEFAULT_BUSINESS_STAFF_PERMISSIONS, ...permissionOverrides } },
    ...overrides,
  } as any;
}
async function render(authority?: any) {
  const page = React.createElement(RegisterBooking);
  await act(async () => root.render(authority === undefined ? page : React.createElement(
    BusinessStaffPortalProvider, { authority, children: page },
  )));
}
function input(id: string) {
  const result = container.querySelector<HTMLInputElement>(`#${id}`);
  expect(result, `input #${id}`).toBeTruthy();
  return result!;
}
function button(text: string, scope: ParentNode = document.body) {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find(item => item.textContent?.trim() === text);
}
async function clickButton(text: string, scope: ParentNode = document.body) {
  const result = button(text, scope);
  expect(result, `button ${text}`).toBeTruthy();
  await act(async () => result!.click());
}
async function changeElement(element: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    if (!(element instanceof HTMLSelectElement)) element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function change(id: string, value: string) {
  await changeElement(input(id), value);
}
async function ready(bookedDate = "2001-02-03") {
  await change("clientName", "Historic Traveller");
  await change("bookedDate", bookedDate);
  await change("departureDate", "2027-06-20");
  await change("passengers", "2");
  await change("numberOfNights", "7");
  await change("grossCost", "2400.50");
  await change("expectedCommission", "320.25");
  await change("topdogRef", "TD-HIST-9");
  await changeElement(container.querySelector<HTMLSelectElement>('[aria-label="Destination Country"]')!, "Spain");
}
async function acknowledge() {
  expect(input("historicBookingAcknowledged").checked).toBe(false);
  await act(async () => input("historicBookingAcknowledged").click());
  expect(input("historicBookingAcknowledged").checked).toBe(true);
}
function labelCheckbox(text: string) {
  const label = Array.from(container.querySelectorAll("label"))
    .find(item => item.textContent?.includes(text));
  const checkbox = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(checkbox, `checkbox ${text}`).toBeTruthy();
  return checkbox!;
}
async function clickCheckbox(text: string) {
  await act(async () => labelCheckbox(text).click());
}
async function submitDirectly() {
  const form = container.querySelector("form");
  expect(form).toBeTruthy();
  await act(async () => {
    form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
function dialog() {
  const result = document.body.querySelector<HTMLElement>('[role="dialog"]');
  expect(result).toBeTruthy();
  return result!;
}
function created() {
  return mock.mutations.filter(item => item.path === "bookings.create");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden in historic registration tests"); }));
  mock.hooks = [];
  mock.mutations = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("mounted historic booking registration", () => {
  it("clearly reserves the page for historic bookings, starts date and both independent checkboxes blank, and returns to my bookings", async () => {
    await render();
    expect(container.querySelector("h1")?.textContent).toBe("Register a historic booking");
    expect(container.textContent).toContain("Historic bookings only");
    expect(container.textContent).toContain(orbitNotice);
    expect(container.textContent).not.toContain("Submit a new booking for processing");
    expect(input("bookedDate").value).toBe("");
    expect(input("bookedDate").required).toBe(true);
    const ack = input("historicBookingAcknowledged");
    expect(ack.type).toBe("checkbox");
    expect(ack.required).toBe(true);
    expect(ack.checked).toBe(false);
    expect(Array.from(container.querySelectorAll("label")).some(label =>
      (label.htmlFor === ack.id || label.contains(ack)) && label.textContent?.includes(acknowledgement),
    )).toBe(true);
    expect(Array.from(container.querySelectorAll("label span")).some(span => span.textContent === acknowledgement)).toBe(true);
    expect(labelCheckbox("Already added to PTS").checked).toBe(false);
    expect(button("Register historic booking", container)?.disabled).toBe(true);
    const links = Array.from(container.querySelectorAll<HTMLAnchorElement>("a"));
    for (const label of ["Back", "Cancel"]) {
      expect(links.find(link => link.textContent?.trim() === label)?.getAttribute("href")).toBe("/my-bookings");
    }
    expect(container.querySelector('a[href="/dashboard"]')).toBeNull();
    expect(mock.mutations).toEqual([]);
  });

  it("blocks a real submit event with otherwise valid fields when the required acknowledgement is unchecked", async () => {
    await render();
    await ready();
    expect(button("Register historic booking", container)?.disabled).toBe(true);
    await submitDirectly();
    expect(created()).toEqual([]);
    expect(mock.invalidate).not.toHaveBeenCalled();
    expect(mock.error).toHaveBeenCalled();
    await acknowledge();
    expect(button("Register historic booking", container)?.disabled).toBe(false);
    await act(async () => input("historicBookingAcknowledged").click());
    await submitDirectly();
    expect(created()).toEqual([]);
  });

  it.each(["2001-02-03", "2025-06-18"])("does not infer Added to PTS from an old date (%s), and preserves the ordinary payload", async bookedDate => {
    await render();
    await ready(bookedDate);
    expect(container.textContent).not.toMatch(/more than 7 days|looks like a historic booking|Defaults to today|Enable Historic Booking/);
    expect(input("bookedDate").min).toBe("");
    expect(input("bookedDate").max).toBe("");
    expect(labelCheckbox("Already added to PTS").checked).toBe(false);
    await acknowledge();
    expect(labelCheckbox("Already added to PTS").checked).toBe(false);
    await submitDirectly();
    expect(created()).toHaveLength(1);
    expect(created()[0].input).toEqual({
      clientName: "Historic Traveller", departureDate: new Date("2027-06-20"), bookedDate: new Date(bookedDate),
      topdogRef: "TD-HIST-9", reimbursementsRequired: false, reimbursementItems: [],
      expectedCommission: 320.25, grossCost: 2400.50, destination: "Spain", passengers: 2, numberOfNights: 7,
      isPersonalBooking: false, isHistoricBooking: false, useFnfVoucher: undefined,
    });
    expect(mock.invalidate).toHaveBeenCalledTimes(1);
    expect(dialog().textContent).toContain("Historic booking registered");
  });

  it("requires explicit PTS confirmation, keeps that flag separate from acknowledgement, and sends true only after confirmation", async () => {
    await render();
    await ready();
    await clickCheckbox("Already added to PTS");
    expect(dialog().textContent).toContain("Confirm this booking is already on PTS");
    expect(labelCheckbox("Already added to PTS").checked).toBe(false);
    expect(input("historicBookingAcknowledged").checked).toBe(false);
    expect(created()).toEqual([]);
    await clickButton("Yes, already on PTS", dialog());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(labelCheckbox("Already added to PTS").checked).toBe(true);
    expect(input("historicBookingAcknowledged").checked).toBe(false);
    await submitDirectly();
    expect(created()).toEqual([]);
    await acknowledge();
    await submitDirectly();
    expect(created()).toHaveLength(1);
    expect(created()[0].input.isHistoricBooking).toBe(true);
  });

  it("cancels optional PTS confirmation without changing acknowledgement and registers with false", async () => {
    await render();
    await ready();
    await acknowledge();
    await clickCheckbox("Already added to PTS");
    await clickButton("Cancel", dialog());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(input("historicBookingAcknowledged").checked).toBe(true);
    expect(labelCheckbox("Already added to PTS").checked).toBe(false);
    expect(created()).toEqual([]);
    await submitDirectly();
    expect(created()[0].input.isHistoricBooking).toBe(false);
  });

  it("can uncheck a previously confirmed PTS flag and then sends false", async () => {
    await render();
    await ready();
    await acknowledge();
    await clickCheckbox("Already added to PTS");
    await clickButton("Yes, already on PTS", dialog());
    expect(labelCheckbox("Already added to PTS").checked).toBe(true);
    await clickCheckbox("Already added to PTS");
    expect(labelCheckbox("Already added to PTS").checked).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await submitDirectly();
    expect(created()[0].input.isHistoricBooking).toBe(false);
  });

  it("Register another historic booking clears the original date, acknowledgement and confirmed PTS state and guards a second submission", async () => {
    await render();
    await ready();
    await acknowledge();
    await clickCheckbox("Already added to PTS");
    await clickButton("Yes, already on PTS", dialog());
    await submitDirectly();
    expect(dialog().textContent).toContain("Historic booking registered");
    await clickButton("Register another historic booking", dialog());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(input("bookedDate").value).toBe("");
    expect(input("historicBookingAcknowledged").checked).toBe(false);
    expect(labelCheckbox("Already added to PTS").checked).toBe(false);
    expect(input("clientName").value).toBe("");
    expect(input("departureDate").value).toBe("");
    expect(button("Register historic booking", container)?.disabled).toBe(true);
    await ready();
    await submitDirectly();
    expect(created()).toHaveLength(1);
    await acknowledge();
    await submitDirectly();
    expect(created()).toHaveLength(2);
    expect(created()[1].input.isHistoricBooking).toBe(false);
  });

  it("preserves reimbursement items and commission amounts rather than turning historic acknowledgement into a processing flag", async () => {
    await render();
    await ready();
    await clickCheckbox("This booking has reimbursements");
    await changeElement(container.querySelector<HTMLInputElement>('input[placeholder="e.g. Cosmos Tours"]')!, "  Supplier One  ");
    const amount = container.querySelector<HTMLInputElement>('input[placeholder="e.g. Cosmos Tours"]')!
      .closest(".items-end")!.querySelector<HTMLInputElement>('input[type="number"]')!;
    await changeElement(amount, "125.75");
    await acknowledge();
    await submitDirectly();
    expect(created()[0].input).toMatchObject({
      reimbursementsRequired: true,
      reimbursementItems: [{ supplierName: "Supplier One", amount: 125.75, jltCompanyCard: false }],
      expectedCommission: 320.25, grossCost: 2400.50, isHistoricBooking: false,
    });
  });

  it("retains ordinary agent F&F payload choices independently of historic acknowledgement", async () => {
    await render();
    await ready();
    const voucher = Array.from(container.querySelectorAll("p"))
      .find(item => item.textContent?.includes("Use a Friends & Family voucher"))!
      .closest(".cursor-pointer") as HTMLElement;
    expect(voucher).toBeTruthy();
    await act(async () => voucher.click());
    await acknowledge();
    await submitDirectly();
    expect(created()[0].input).toMatchObject({ useFnfVoucher: true, isPersonalBooking: false, isHistoricBooking: false });
  });

  it("retains ordinary agent personal booking semantics without sending a commission or F&F voucher", async () => {
    await render();
    await ready();
    await clickCheckbox("This is my personal booking");
    expect(container.querySelector("#expectedCommission")).toBeNull();
    await acknowledge();
    await submitDirectly();
    expect(created()[0].input).toMatchObject({ isPersonalBooking: true, expectedCommission: undefined, useFnfVoucher: undefined, isHistoricBooking: false });
  });

  it("shows managed staff the historic guard and normal form but no personal booking or F&F controls", async () => {
    await render(staffAuthority());
    expect(container.querySelector("h1")?.textContent).toBe("Register a historic booking");
    expect(container.textContent).not.toContain("This is my personal booking");
    expect(container.textContent).not.toContain("Use a Friends & Family voucher");
    expect(mock.hooks.filter(item => item.path === "fnf.getBalance" && item.enabled)).toEqual([]);
    await ready();
    await submitDirectly();
    expect(created()).toEqual([]);
    await acknowledge();
    await submitDirectly();
    expect(created()[0].input).toMatchObject({ isPersonalBooking: false, useFnfVoucher: undefined, isHistoricBooking: false });
  });

  it.each([
    { name: "read-only", value: staffAuthority({ manageBookings: false }) },
    { name: "view denied", value: staffAuthority({ viewBookings: false }) },
    { name: "inactive", value: staffAuthority({}, { active: false }) },
  ])("denies a direct registration page visit for $name staff without mounting any form or mutation", async ({ value }) => {
    await render(value);
    expect(container.textContent).toBe("Booking management is not assigned.");
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("#historicBookingAcknowledged")).toBeNull();
    expect(container.querySelector("button[type=submit]")).toBeNull();
    expect(created()).toEqual([]);
    expect(mock.hooks.filter(item => item.path === "fnf.getBalance" && item.enabled)).toEqual([]);
  });
});
