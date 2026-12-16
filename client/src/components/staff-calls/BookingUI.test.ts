// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AppointmentTypeCards,
  BookingDatePicker,
  BookingSummary,
  bookingGrid,
  bookingSurface,
} from "./BookingUI";
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("UI must not fetch");
    })
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
async function render(node: React.ReactNode) {
  await act(async () => root.render(node));
}
describe("shared booking presentation", () => {
  it("uses exactly three keyboard-focusable native radios with explicit labels and durations", async () => {
    const onChange = vi.fn();
    await render(
      React.createElement(AppointmentTypeCards, { value: "support", onChange })
    );
    const choices = [
      ...container.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ];
    expect(choices.map(input => input.value)).toEqual([
      "support",
      "accountability",
      "orbit_support",
    ]);
    expect(choices.map(input => input.getAttribute("aria-label"))).toEqual([
      "Support quick questions 1:1 · 15 minutes",
      "Accountability & motivational support · 15 minutes",
      "Orbit support & enquiry/booking help · 30 minutes",
    ]);
    await act(async () => choices[1].click());
    expect(onChange).toHaveBeenCalledWith("accountability");
    expect(choices[0].getAttribute("type")).toBe("radio");
  });
  it("disables the full type group while a booking is locked", async () => {
    const onChange = vi.fn();
    await render(
      React.createElement(AppointmentTypeCards, {
        value: "support",
        onChange,
        disabled: true,
      })
    );
    expect(container.querySelector("fieldset")?.disabled).toBe(true);
  });
  it("shows one week of days while keeping the date input for distant dates", async () => {
    const onDay = vi.fn();
    await render(
      React.createElement(BookingDatePicker, {
        day: "2026-12-02",
        onDay,
        label: "Choose date",
      })
    );
    expect(
      container.querySelector('input[type="date"]')?.getAttribute("value")
    ).toBe("2026-12-02");
    const days = container.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Choose a day"] button'
    );
    expect(days).toHaveLength(7);
    expect(
      [...days].filter(day => day.getAttribute("aria-pressed") === "true")
    ).toHaveLength(1);
    await act(async () => days[4].click());
    expect(onDay).toHaveBeenCalledWith("2026-12-04");
  });
  it("moves a week with an explicit click, retaining local dates across year boundaries", async () => {
    const onDay = vi.fn();
    await render(
      React.createElement(BookingDatePicker, {
        day: "2026-12-29",
        onDay,
        label: "Choose date",
      })
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Next week"]')!
        .click()
    );
    expect(onDay).toHaveBeenCalledWith("2027-01-05");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Previous week"]')!
        .click()
    );
    expect(onDay).toHaveBeenCalledWith("2026-12-22");
  });
  it("never treats the date strip as proof of availability", async () => {
    await render(
      React.createElement(BookingDatePicker, {
        day: "2026-12-02",
        onDay: vi.fn(),
        label: "Choose date",
      })
    );
    expect(
      container.querySelector('[aria-label="Available appointment times"]')
    ).toBeNull();
    expect(container.textContent).not.toContain("Available times");
  });
  it("has no active calendar navigation for an empty invalid date", async () => {
    await render(
      React.createElement(BookingDatePicker, {
        day: "",
        onDay: vi.fn(),
        label: "Choose date",
      })
    );
    expect(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Previous week"]'
      )!.disabled
    ).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Next week"]')!
        .disabled
    ).toBe(true);
    expect(container.textContent).not.toContain("Invalid Date");
  });
  it("does not invent a booked time before a verified selection", async () => {
    await render(
      React.createElement(BookingSummary, {
        hostName: "Matt Spencer",
        appointmentType: "accountability",
        attendee: "You",
        slot: null,
      })
    );
    expect(container.textContent).toContain("Choose an available time");
    expect(container.textContent).toContain("15 minutes");
    expect(container.textContent).toContain(
      Intl.DateTimeFormat().resolvedOptions().timeZone
    );
    expect(container.textContent).not.toContain("booking confirmed");
  });
  it("never labels a private group as the selected one-to-one duration", async () => {
    await render(
      React.createElement(BookingSummary, {
        hostName: "Matt Spencer",
        appointmentType: "support",
        group: true,
        slot: null,
      })
    );
    expect(container.textContent).toContain("Private group call");
    expect(container.textContent).not.toContain("15 minutes");
  });
  it("keeps the explicit desktop booking grid with a shrinkable phone panel and visible date label", async () => {
    expect(bookingSurface).toContain("portal-panel");
    expect(bookingSurface).toContain("min-w-0");
    expect(bookingGrid).toContain("grid-cols-1");
    expect(bookingGrid).toContain("@[64rem]:grid-cols-[minmax(0,1fr)_18rem]");
    await render(React.createElement(BookingDatePicker, {
      day: "2026-12-02", onDay: vi.fn(), label: "Choose date",
    }));
    const input = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(input.closest("label")?.textContent).toContain("Choose date");
    expect(input.className).toContain("max-w-full");
    expect(container.querySelector('[aria-label="Choose a day"]')?.className).toContain("grid-cols-7");
  });
  it("presents all four loaded host choices in pale teal without remapping keys or durations", async () => {
    const options = Array.from({ length: 4 }, (_, index) => ({
      key: `custom_choice_${index + 1}`, label: `Host choice ${index + 1}`,
      durationMinutes: index === 1 ? 30 : 15,
    })) as any;
    const onChange = vi.fn();
    await render(React.createElement(AppointmentTypeCards, {
      value: options[0].key, options, onChange,
    }));
    const radios = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map(input => input.value)).toEqual(options.map((item: any) => item.key));
    expect(radios[1].getAttribute("aria-label")).toBe("Host choice 2 · 30 minutes");
    expect(radios[0].nextElementSibling?.className).toContain("peer-checked:bg-[#E6F4F1]");
    await act(async () => radios[3].click());
    expect(onChange).toHaveBeenCalledWith(options[3].key);
  });
});
