// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  detail: undefined as any,
  briefing: undefined as any,
  reads: {} as Record<string, ((input: any) => Promise<any>) | undefined>,
  hooks: [] as { path: string; input: any; enabled: boolean }[],
  mutations: [] as { path: string; input: any }[],
}));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, property: string) => {
        if (property === "useUtils") return () => ({ client: proxy() });
        const path = parts.join(".");
        if (property === "query")
          return async (input: any) => {
            mock.hooks.push({ path, input, enabled: true });
            if (mock.reads[path]) return mock.reads[path]!(input);
            if (path === "staffCalls.get") return mock.detail;
            if (path === "staffCalls.participantBriefing")
              return {
                ...mock.briefing,
                callId: input.callId,
                participantId: input.participantId,
                agentId:
                  input.participantId === 101
                    ? 3
                    : input.participantId === 102
                      ? 4
                      : input.participantId - 98,
              };
            throw new Error(`Unexpected read ${path}`);
          };
        if (property === "useQuery")
          return (input: any, options: any = {}) => {
            mock.hooks.push({
              path,
              input,
              enabled: options.enabled !== false,
            });
            return {
              data: { connected: true, slots: [] },
              error: null,
              isLoading: false,
              isFetching: false,
              refetch: vi.fn(),
            };
          };
        if (property === "useMutation")
          return () => ({
            error: null,
            isPending: false,
            reset: vi.fn(),
            mutateAsync: async (input: any) => {
              mock.mutations.push({ path, input });
              return { version: input.expectedVersion + 1, planId: 87 };
            },
          });
        return proxy([...parts, property]);
      },
    });
  return { trpc: proxy() };
});
import CallDetail from "./CallDetail";
import AgentCallBriefing from "./AgentCallBriefing";
import { appointmentLabel } from "./appointmentTypes";
import { callTime } from "./CallUI";

const context = {
  actorId: 9,
  canManage: true,
  canViewTeam: true,
  reasons: [
    { key: "onboarding", label: "Onboarding" },
    { key: "business_review", label: "Business review" },
  ],
  provider: { connected: false, message: "VIEWER CALENDAR UNCONNECTED" },
};
const participant = {
  id: 101,
  agentId: 3,
  name: "Matt Spencer",
  attendance: "awaiting",
  outcome: null,
  privateNotes: null,
  sharedSummary: null,
  sharedAt: null,
  version: 2,
  status: "active",
};
function detail(id = 41) {
  return {
    call: {
      id,
      hostUserId: 9,
      hostName: "Max AgentView",
      reasonKey: "onboarding",
      reasonExplanation: "Review the next onboarding steps",
      format: "one_to_one",
      startAt: new Date("2026-01-01T16:30:00Z"),
      endAt: new Date("2026-01-01T16:45:00Z"),
      status: "booked",
      version: 3,
      participantCount: 1,
      meetingUrl: "https://meet.example.test/session",
      appointmentType: "support",
    },
    participants: [{ ...participant }],
    history: [],
    followUps: [],
  };
}
function briefing() {
  return {
    actorId: 9,
    callId: 41,
    participantId: 101,
    agentId: 3,
    access: "admin",
    agent: {
      name: "Matt Spencer",
      lastSignedIn: new Date("2026-11-30T10:00:00Z"),
      uniqueAgentId: "32327681",
      businessName: "Spencer Travel",
    },
    membership: {
      value: "gold",
      label: "Gold membership",
      source: "crm",
      status: "active",
      trainingStage: "new_agent",
      dateJoined: new Date("2026-02-01"),
    },
    previousCalls: [
      {
        id: 17,
        startAt: new Date("2026-02-03T10:00:00Z"),
        reasonKey: "business_review",
        status: "cancelled",
        attendance: "notheld",
        outcome: "not_held",
        privateNotes: "Private earlier-call insight",
        hostName: "Previous Host",
      },
    ],
    bookings: {
      total: 2,
      recent: [
        {
          id: 88,
          createdAt: new Date("2026-11-01T10:00:00Z"),
          departureDate: new Date("2027-01-01"),
          destination: "Lisbon",
          currentStage: "cancelled",
          reference: "JLT-88",
        },
      ],
    },
    communications: {
      engagement: [
        {
          id: 2,
          channel: "phone",
          summary: "Discussed goals",
          outcome: "next_steps_agreed",
          occurredAt: new Date("2026-11-29T10:00:00Z"),
        },
      ],
      emails: [
        {
          id: 3,
          subject: "Welcome aboard",
          status: "sent",
          sentAt: new Date("2026-11-28T10:00:00Z"),
        },
        {
          id: 4,
          subject: "Follow-up message",
          status: "failed",
          sentAt: new Date("2026-11-29T10:00:00Z"),
        },
      ],
    },
    academy: {
      lastCompletedLesson: {
        lessonId: 24,
        lessonTitle: "Confident first conversations",
        moduleTitle: "Supporting your first clients",
        courseTitle: "Getting started",
        completedAt: new Date("2026-11-30T14:37:28Z"),
      },
      enrollments: [
        { id: 1, courseTitle: "Getting started", status: "enrolled" },
      ],
      actions: [{ id: 7, title: "Review goals", status: "draft", dueAt: null }],
    },
  };
}
let container: HTMLDivElement;
let root: Root;
const pause = () => new Promise(resolve => setTimeout(resolve, 0));
async function render(element: React.ReactNode) {
  await act(async () => {
    root.render(element);
    await pause();
  });
}
function workspace(ctx = context, callId = 41) {
  return React.createElement(CallDetail, {
    callId,
    context: ctx as any,
    close: vi.fn(),
    refresh: vi.fn(),
  });
}
function brief(ctx = context, callId = 41, participantId = 101, agentId = 3) {
  return React.createElement(AgentCallBriefing, {
    context: ctx as any,
    callId,
    participantId,
    agentId,
  });
}
function button(text: string) {
  const result = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(item => item.textContent?.trim() === text);
  expect(result, text).toBeTruthy();
  return result!;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
    await pause();
  });
}
function field(label: string) {
  const result = [...container.querySelectorAll("label")]
    .find(item => item.querySelector("span")?.textContent === label)
    ?.querySelector<HTMLSelectElement | HTMLTextAreaElement>("textarea,select");
  expect(result, label).toBeTruthy();
  return result!;
}
async function change(
  element: HTMLSelectElement | HTMLTextAreaElement,
  value: string
) {
  await act(async () => {
    const proto =
      element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mock.detail = detail();
  mock.briefing = briefing();
  mock.reads = {};
  mock.hooks = [];
  mock.mutations = [];
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected real network request");
    })
  );
  window.history.replaceState(null, "", "/admin/staff-calls");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("agent-first call record", () => {
  it("puts who above reason, with host, agenda, local zone, exact appointment type and a preserved meeting link", async () => {
    await render(workspace());
    const hero = container.querySelector("header")!;
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(hero.querySelector("h1")?.textContent).toBe("Matt Spencer");
    expect(hero.textContent!.indexOf("Matt Spencer")).toBeLessThan(
      hero.textContent!.indexOf("Reason: Onboarding")
    );
    expect(hero.textContent).toContain("Max AgentView");
    expect(hero.textContent).toContain(
      Intl.DateTimeFormat().resolvedOptions().timeZone
    );
    expect(hero.textContent).toContain(appointmentLabel("support"));
    expect(hero.textContent).toContain(
      "AgendaReview the next onboarding steps"
    );
    expect(hero.textContent).not.toMatch(
      /Other reason|32327681|version|Unconnected|VIEWER CALENDAR/
    );
    expect(
      container.querySelector('a[href="https://meet.example.test/session"]')
    ).toBeTruthy();
    expect(container.querySelector('[aria-label="Academy learning"] details > summary')?.textContent).toContain(
      "Academy context"
    );
    expect(mock.mutations).toEqual([]);
    expect(
      mock.hooks.filter(item => item.path === "staffCalls.participantBriefing")
    ).toHaveLength(1);
    expect(
      mock.hooks.some(item => /crm\.|staffActivity|getActivity/.test(item.path))
    ).toBe(false);
    await click("Reload current call record");
    expect(mock.mutations).toEqual([]);
  });
  it.each([undefined, null, "unknown_profile"])(
    "does not infer legacy type %s from 15-minute duration",
    async appointmentType => {
      mock.detail.call.appointmentType = appointmentType;
      await render(workspace());
      expect(container.querySelector("header")?.textContent).toContain(
        "Not recorded · legacy appointment"
      );
      expect(container.querySelector("header")?.textContent).not.toContain(
        "Support quick questions"
      );
    }
  );
  it.each([
    "support",
    "accountability",
    "orbit_support",
    "development",
  ] as const)("shows the exact explicit %s profile", async appointmentType => {
    mock.detail.call.appointmentType = appointmentType;
    await render(workspace());
    expect(container.querySelector("header")?.textContent).toContain(
      appointmentLabel(appointmentType)
    );
  });
  it("distinguishes failed booking creation from genuine cancellation without false availability or retry controls", async () => {
    mock.detail.call.status = "cancelled";
    mock.detail.call.bookingIssue = "creation_failed";
    await render(workspace());
    expect(container.querySelector("header")?.textContent).toContain(
      "Booking not completed"
    );
    expect(container.textContent).toContain(
      "not proof that no meeting exists with the provider"
    );
    expect(container.textContent).not.toContain(
      "provider connection has not been verified"
    );
    expect(container.textContent).toContain(
      "Scheduling changes are only available for confirmed bookings."
    );
    expect(
      mock.hooks
        .filter(item => item.path === "staffCalls.availability")
        .every(item => !item.enabled)
    ).toBe(true);
    expect(
      [...container.querySelectorAll("button")].some(item =>
        /retry|rebook|reconcile/i.test(item.textContent!)
      )
    ).toBe(false);
    delete mock.detail.call.bookingIssue;
    await click("Reload current call record");
    expect(container.querySelector("header")?.textContent).toContain(
      "Cancelled"
    );
    expect(container.querySelector("header")?.textContent).not.toContain(
      "Booking not completed"
    );
    expect(mock.mutations).toEqual([]);
  });
  it.each(["pending", "needs_recovery"])(
    "shows concise %s caution without any automatic mutation",
    async status => {
      mock.detail.call.status = status;
      await render(workspace());
      expect(container.textContent).toContain("not yet confirmed");
      expect(container.textContent).not.toContain(
        "provider connection has not been verified"
      );
      expect(mock.mutations).toEqual([]);
    }
  );
});

describe("read-only permission-aware context", () => {
  it("shows membership, previous notes/attendance, registered bookings, separate logged and email metadata, and precise read-only links", async () => {
    await render(brief());
    expect(container.textContent).toMatch(/Gold membership/);
    expect(container.textContent).toContain("Lifecycle: active");
    expect(container.textContent).toContain(
      "does not establish payment health"
    );
    expect(container.textContent).toContain("Private earlier-call insight");
    expect(container.textContent).toContain("Attendance: Call not held");
    expect(container.textContent).toContain("Not currently booked");
    expect(container.textContent).toContain("Previous Host");
    expect(container.textContent).toContain("2 registered Portal bookings");
    expect(container.textContent).toContain("Includes cancelled bookings");
    expect(container.textContent).toContain("Logged engagement");
    expect(container.textContent).toContain("Portal email records");
    expect(container.textContent).toContain("Sent ·");
    expect(container.textContent).toContain("Failed ·");
    expect(container.textContent).toContain("not delivery confirmation");
    expect(
      container.querySelector('a[href="/admin/staff-calls?callId=17"]')
    ).toBeTruthy();
    expect(container.querySelector('a[href="/bookings/88"]')).toBeTruthy();
    expect(
      container.querySelector('a[href="/crm/agents?agent=3&tab=overview"]')
    ).toBeTruthy();
    expect(container.querySelector("textarea")).toBeNull();
    expect(mock.mutations).toEqual([]);
  });
  it("withholds admin-only fields and links for engagement staff, even if unexpected fields arrive", async () => {
    mock.briefing.access = "engagement";
    await render(brief({ ...context, canViewTeam: false }));
    expect(container.textContent).toContain(
      "Membership details are not granted"
    );
    expect(container.textContent).toContain("Booking history is not granted");
    expect(container.textContent).toContain(
      "Portal email metadata is not granted"
    );
    expect(container.textContent).not.toMatch(
      /Gold membership|Spencer Travel|32327681|Lisbon|Welcome aboard/
    );
    expect(container.textContent).toContain("Confident first conversations");
    expect(container.querySelector('a[href^="/bookings/"]')).toBeNull();
    expect(container.querySelector('a[href^="/crm/"]')).toBeNull();
    expect(
      container.querySelector('a[href="/staff/calls?callId=17"]')
    ).toBeTruthy();
  });
  it("treats restricted nulls as permission-limited, not an empty account", async () => {
    Object.assign(mock.briefing, {
      access: "engagement",
      membership: null,
      bookings: null,
    });
    mock.briefing.communications.emails = null;
    await render(brief({ ...context, canViewTeam: false }));
    expect(container.textContent).toContain("not granted");
    expect(container.textContent).not.toContain(
      "No registered Portal bookings"
    );
  });
  it("distinguishes empty permitted data from unavailable metadata", async () => {
    Object.assign(mock.briefing, {
      membership: null,
      previousCalls: [],
      bookings: { total: 0, recent: [] },
      communications: { engagement: [], emails: [] },
      academy: { lastCompletedLesson: null, enrollments: [], actions: [] },
    });
    await render(brief());
    expect(container.textContent).toContain(
      "No current membership is recorded"
    );
    expect(container.textContent).toContain("No previous calls are recorded");
    expect(container.textContent).toContain("No registered Portal bookings");
    expect(container.textContent).toContain(
      "No engagement interactions are logged"
    );
    expect(container.textContent).toContain("No Portal email records");
    mock.briefing.bookings = null;
    mock.briefing.communications.emails = null;
    await render(brief(context, 42));
    expect(container.textContent).toContain("Booking history is unavailable");
    expect(container.textContent).toContain(
      "Portal email records are unavailable"
    );
  });
  it("never queries a denied viewer", async () => {
    await render(brief({ ...context, canManage: false }));
    expect(container.textContent).toContain("access is not granted");
    expect(mock.hooks).toEqual([]);
  });
  it.each(["actorId", "callId", "participantId", "agentId", "access"])(
    "rejects mismatched %s before rendering private context",
    async field => {
      mock.reads["staffCalls.participantBriefing"] = async () => ({
        ...briefing(),
        [field]: field === "access" ? "engagement" : 999,
      });
      await render(brief());
      expect(container.textContent).toContain("has not been verified");
      expect(container.textContent).not.toMatch(
        /Gold membership|Private earlier-call insight|Spencer Travel|Confident first conversations/
      );
      expect(container.querySelector("a")).toBeNull();
    }
  );
});

describe("compact call briefing", () => {
  it("shows the latest completed lesson outside the closed Academy disclosure and before calls or bookings", async () => {
    await render(brief());
    const learning = container.querySelector(
      '[aria-label="Academy learning"]'
    )!;
    const title = learning.querySelector("h4")!;
    const lesson = learning.querySelector("p")!;
    const disclosure = learning.querySelector("details")!;
    expect(title.textContent).toBe("Last lesson completed");
    expect(lesson.textContent).toBe("Confident first conversations");
    expect(lesson.closest("details")).toBeNull();
    expect(disclosure.open).toBe(false);
    expect(learning.querySelector("time")?.dateTime).toBe(
      "2026-11-30T14:37:28.000Z"
    );
    expect(learning.querySelector("time")?.textContent).toBe(
      callTime(mock.briefing.academy.lastCompletedLesson.completedAt)
    );
    expect(learning.textContent).toContain(
      "Course: Getting started · Module: Supporting your first clients"
    );
    // Preserve this test identity, but follow the authorized recent-context-first
    // order: calls, visible completion, then bookings. Learning remains outside
    // its closed disclosure rather than disappearing with the Academy detail.
    const sections = [...container.querySelectorAll('section[aria-label]')];
    const calls = container.querySelector('[aria-label="Previous calls"]')!;
    const bookings = container.querySelector('[aria-label="Recent bookings"]')!;
    expect(sections.indexOf(calls)).toBeLessThan(sections.indexOf(learning));
    expect(sections.indexOf(learning)).toBeLessThan(sections.indexOf(bookings));
    await act(async () => disclosure.querySelector("summary")!.click());
    expect(disclosure.open).toBe(true);
    expect(disclosure.textContent).toContain("Getting started · enrolled");
    expect(disclosure.textContent).toContain("Review goals · draft");
    expect(mock.mutations).toEqual([]);
  });

  it("uses the completion timestamp rather than sign-in, enrollment or action dates", async () => {
    mock.briefing.academy.lastCompletedLesson.completedAt = new Date(
      "2026-08-12T09:26:00Z"
    );
    mock.briefing.academy.actions[0].dueAt = new Date("2026-12-01T10:00:00Z");
    await render(brief());
    const time = container.querySelector(
      '[aria-label="Academy learning"] time'
    )!;
    expect(time.getAttribute("datetime")).toBe("2026-08-12T09:26:00.000Z");
    expect(time.textContent).toBe(callTime(new Date("2026-08-12T09:26:00Z")));
    expect(time.textContent).not.toBe(
      callTime(mock.briefing.agent.lastSignedIn)
    );
  });

  it.each(["null", "missing", "no enrollment"])(
    "keeps %s completion honest without inferring inactivity",
    async kind => {
      if (kind === "missing") delete mock.briefing.academy.lastCompletedLesson;
      else mock.briefing.academy.lastCompletedLesson = null;
      if (kind === "no enrollment") mock.briefing.academy.enrollments = [];
      await render(brief());
      const learning = container.querySelector(
        '[aria-label="Academy learning"]'
      )!;
      const message = learning.querySelector("p")!;
      expect(message.textContent).toBe(
        "No completed Academy lessons recorded."
      );
      expect(message.closest("details")).toBeNull();
      expect(learning.querySelector("time")).toBeNull();
      expect(learning.textContent).not.toMatch(
        /inactive|no activity|never|not started/i
      );
      if (kind === "no enrollment")
        expect(learning.textContent).toContain(
          "No Academy enrollments recorded."
        );
    }
  );

  it("keeps outbound emails closed, secondary and separate from logged support contacts", async () => {
    await render(brief());
    const contextSection = container.querySelector(
      '[aria-label="Agent context"]'
    )!;
    const emails = contextSection.lastElementChild as HTMLDetailsElement;
    const contacts = container.querySelector(
      '[aria-label="Support contacts"]'
    )!;
    expect(emails.tagName).toBe("DETAILS");
    expect(emails.open).toBe(false);
    expect(emails.querySelector("summary")?.textContent).toBe(
      "Portal email records · 2 shown"
    );
    expect(emails.className).toContain("text-xs");
    expect(emails.className).not.toMatch(/bg-card|rounded-xl|min-h|h-full/);
    expect(emails.parentElement).toBe(contextSection);
    expect(contacts.textContent).toContain("phone · Discussed goals");
    expect(contacts.textContent).not.toContain("Welcome aboard");
    expect(emails.textContent).not.toContain("Discussed goals");
    expect(emails.textContent).toContain(
      "Outbound records, not agent activity."
    );
    expect(emails.textContent).toContain(
      "not delivery confirmation or proof of reading"
    );
    expect(emails.textContent).not.toMatch(/broadcast|bulk|individual/i);
    await act(async () => emails.querySelector("summary")!.click());
    expect(emails.open).toBe(true);
    expect(emails.textContent).toContain("Welcome aboard");
    expect(emails.textContent).toContain(
      `Sent · ${callTime(mock.briefing.communications.emails[0].sentAt)}`
    );
    expect(emails.textContent).toContain("Follow-up message");
    expect(emails.textContent).toContain(
      `Failed · ${callTime(mock.briefing.communications.emails[1].sentAt)}`
    );
    expect(mock.mutations).toEqual([]);
  });

  it("leaves empty email history as a small closed bottom disclosure, not an empty card", async () => {
    mock.briefing.communications.emails = [];
    await render(brief());
    const emails = container.querySelector('[aria-label="Agent context"]')!
      .lastElementChild as HTMLDetailsElement;
    expect(emails.querySelector("summary")?.textContent).toBe(
      "Portal email records"
    );
    expect(emails.open).toBe(false);
    expect(emails.textContent).toContain("No Portal email records.");
    expect(emails.querySelector("ul")).toBeNull();
    expect(emails.className).not.toMatch(/bg-card|p-4|p-5|grid|min-h|h-full/);
    expect(
      container.querySelector('[aria-label="Support contacts"]')?.textContent
    ).toContain("Discussed goals");
  });

  it("uses independent content-height column stacks rather than a matched two-by-two card grid", async () => {
    await render(brief());
    const learning = container.querySelector(
      '[aria-label="Academy learning"]'
    )!;
    const calls = container.querySelector('[aria-label="Previous calls"]')!;
    const bookings = container.querySelector('[aria-label="Recent bookings"]')!;
    const contacts = container.querySelector(
      '[aria-label="Support contacts"]'
    )!;
    const main = learning.parentElement!;
    const secondary = bookings.parentElement!;
    const columns = main.parentElement!;
    expect(main).toBe(calls.parentElement);
    expect(secondary).toBe(contacts.parentElement);
    expect(main).not.toBe(secondary);
    expect(columns.children).toHaveLength(2);
    expect(main.children).toHaveLength(2);
    expect(secondary.children).toHaveLength(2);
    // These are content groups in one rail, not a second desktop grid nested
    // inside that rail. Retain the no-equal-height contract at every level.
    for (const stack of [columns, main, secondary]) {
      expect(stack.className).toContain("space-y-3");
      expect(stack.className).toContain("min-w-0");
      expect(stack.className).not.toMatch(/grid|h-full|min-h|auto-rows|grid-rows/);
    }
    expect([...columns.querySelectorAll('section[aria-label]')]).toEqual([
      calls, learning, bookings, contacts,
    ]);
    for (const section of [learning, calls, bookings, contacts])
      expect(section.className).not.toMatch(/h-full|min-h|row-span/);
    expect(columns.previousElementSibling?.getAttribute("aria-label")).toBe(
      "Membership and status"
    );
  });

  it("wraps long lesson, course and module titles as escaped text without unsafe HTML", async () => {
    const unsafe = '<img src="x" onerror="alert(1)"><script>alert(2)</script>';
    const long = "LongUnbrokenAcademyTitle".repeat(30);
    Object.assign(mock.briefing.academy.lastCompletedLesson, {
      lessonTitle: `${long}${unsafe}`,
      courseTitle: `Course ${long}${unsafe}`,
      moduleTitle: `Module ${long}${unsafe}`,
    });
    await render(brief());
    const learning = container.querySelector(
      '[aria-label="Academy learning"]'
    )!;
    expect(learning.textContent).toContain(`${long}${unsafe}`);
    expect(learning.textContent).toContain(`Course: Course ${long}${unsafe}`);
    expect(learning.textContent).toContain(`Module: Module ${long}${unsafe}`);
    expect(container.querySelector("img,script")).toBeNull();
    expect(learning.className).toContain("min-w-0");
    expect(
      learning.closest('[aria-label="Agent context"]')?.className
    ).toContain("[overflow-wrap:anywhere]");
    expect(learning.querySelector("p")?.className).not.toMatch(
      /truncate|line-clamp/
    );
  });

  it("retains latest-five caps for every list while showing completion independently", async () => {
    const six = (item: any) =>
      Array.from({ length: 6 }, (_, index) => ({
        ...item,
        id: index + 1000,
      }));
    mock.briefing.previousCalls = six(mock.briefing.previousCalls[0]);
    mock.briefing.bookings.recent = six(mock.briefing.bookings.recent[0]);
    mock.briefing.communications.engagement = six(
      mock.briefing.communications.engagement[0]
    );
    mock.briefing.communications.emails = six(
      mock.briefing.communications.emails[0]
    );
    mock.briefing.academy.enrollments = six(
      mock.briefing.academy.enrollments[0]
    );
    mock.briefing.academy.actions = six(mock.briefing.academy.actions[0]);
    await render(brief());
    const lists = container.querySelectorAll("ul");
    expect(lists).toHaveLength(6);
    for (const list of lists) expect(list.children).toHaveLength(5);
    expect(
      container.querySelector('[aria-label="Academy learning"] time')
    ).toBeTruthy();
    expect(mock.mutations).toEqual([]);
  });
});

describe("private query ownership and draft retention", () => {
  it.each(["actor", "participant", "call", "access"])(
    "clears old context immediately on %s switch and ignores late replies",
    async kind => {
      await render(brief());
      expect(container.textContent).toContain("Private earlier-call insight");
      const late = deferred<any>();
      mock.reads["staffCalls.participantBriefing"] = () => late.promise;
      const ctx =
        kind === "actor"
          ? { ...context, actorId: 20 }
          : kind === "access"
            ? { ...context, canViewTeam: false }
            : context;
      await render(
        brief(
          ctx,
          kind === "call" ? 42 : 41,
          kind === "participant" ? 102 : 101,
          kind === "participant" ? 4 : 3
        )
      );
      expect(container.textContent).toContain("Loading agent context");
      expect(container.textContent).not.toMatch(
        /Private earlier-call insight|Gold membership|Welcome aboard|Confident first conversations/
      );
      expect(container.querySelector("a")).toBeNull();
      await act(async () => {
        late.resolve(briefing());
        await pause();
      });
      expect(container.textContent).toContain("has not been verified");
      expect(container.textContent).not.toContain(
        "Private earlier-call insight"
      );
      expect(container.textContent).not.toContain(
        "Confident first conversations"
      );
    }
  );
  it("ignores an older participant request that completes after a newer selection", async () => {
    const old = deferred<any>();
    mock.reads["staffCalls.participantBriefing"] = input =>
      input.participantId === 101
        ? old.promise
        : Promise.resolve({
            ...briefing(),
            participantId: 102,
            agentId: 4,
            previousCalls: [],
          });
    await render(brief());
    await render(brief(context, 41, 102, 4));
    expect(container.textContent).toContain("No previous calls");
    await act(async () => {
      old.resolve(briefing());
      await pause();
    });
    expect(container.textContent).not.toContain("Private earlier-call insight");
  });
  it("removes prior context on retry loading and error rather than hiding it in the DOM", async () => {
    mock.reads["staffCalls.participantBriefing"] = async () => {
      throw new Error("Access revoked");
    };
    await render(brief());
    expect(container.textContent).toContain("Agent context unavailable");
    const pending = deferred<any>();
    mock.reads["staffCalls.participantBriefing"] = () => pending.promise;
    await click("Reload agent context");
    expect(container.textContent).toContain("Loading agent context");
    expect(container.querySelector("a")).toBeNull();
    await act(async () => {
      pending.resolve(briefing());
      await pause();
    });
    expect(container.textContent).toContain("Private earlier-call insight");
    const failedRefresh = deferred<any>();
    mock.reads["staffCalls.participantBriefing"] = () => failedRefresh.promise;
    await click("Reload agent context");
    expect(container.textContent).toContain("Loading agent context");
    expect(container.textContent).not.toContain("Private earlier-call insight");
    expect(container.textContent).not.toContain(
      "Confident first conversations"
    );
    expect(container.querySelector("a")).toBeNull();
    await act(async () => {
      failedRefresh.reject(new Error("Revoked again"));
      await pause();
    });
    expect(container.textContent).toContain("Agent context unavailable");
    expect(container.textContent).not.toContain("Private earlier-call insight");
    expect(container.textContent).not.toContain(
      "Confident first conversations"
    );
  });
  it.each(["actor", "call", "access", "denied"])(
    "strictly unmounts all previous private detail and drafts on %s scope switch",
    async kind => {
      await render(workspace());
      await change(
        field("Required private internal notes for agent #3"),
        "AUTHORED SECRET"
      );
      const late = deferred<any>();
      mock.reads["staffCalls.get"] = () => late.promise;
      const ctx =
        kind === "actor"
          ? { ...context, actorId: 20 }
          : kind === "access"
            ? { ...context, canViewTeam: false }
            : kind === "denied"
              ? { ...context, canManage: false }
              : context;
      await render(workspace(ctx, kind === "call" ? 42 : 41));
      expect(container.querySelector("textarea")).toBeNull();
      expect(container.textContent).not.toMatch(
        /Matt Spencer|Gold membership|Private earlier-call insight/
      );
      expect(container.innerHTML).not.toContain("AUTHORED SECRET");
      await act(async () => {
        late.resolve(detail());
        await pause();
      });
      expect(
        [...container.querySelectorAll("textarea")].some(
          item => item.value === "AUTHORED SECRET"
        )
      ).toBe(false);
    }
  );
  it("keeps authored attendance, outcome, private notes and recap on same-call refresh and group selection", async () => {
    mock.detail.call.format = "group";
    mock.detail.participants.push({
      ...participant,
      id: 102,
      agentId: 4,
      name: "Second Agent",
    });
    await render(workspace());
    await change(field("Attendance for agent #3"), "attended");
    await change(field("Outcome for agent #3"), "completed");
    await change(
      field("Required private internal notes for agent #3"),
      "Keep my private draft"
    );
    await change(field("Shared recap for agent #3"), "Separate recap draft");
    await click("Second Agent");
    expect(
      container.querySelector('[aria-label="Agent context"]')
    ).toBeTruthy();
    await click("Matt Spencer");
    expect(field("Required private internal notes for agent #3").value).toBe(
      "Keep my private draft"
    );
    const pending = deferred<any>();
    mock.reads["staffCalls.get"] = () => pending.promise;
    await click("Reload current call record");
    expect(container.querySelector('[aria-label="Agent context"]')).toBeNull();
    expect(
      field("Required private internal notes for agent #3").closest("[hidden]")
    ).toBeTruthy();
    expect(field("Required private internal notes for agent #3").value).toBe(
      "Keep my private draft"
    );
    await act(async () => {
      pending.resolve({
        ...mock.detail,
        participants: [
          { ...participant, version: 5 },
          mock.detail.participants[1],
        ],
      });
      await pause();
    });
    expect(field("Required private internal notes for agent #3").value).toBe(
      "Keep my private draft"
    );
    expect(field("Shared recap for agent #3").value).toBe(
      "Separate recap draft"
    );
    expect(field("Attendance for agent #3").value).toBe("attended");
    expect(field("Outcome for agent #3").value).toBe("completed");
    expect(container.textContent).toContain("server now has version 5");
    expect(mock.mutations).toEqual([]);
  });
  it("bounds mounted editors to ten while restoring drafts across participant pages, with one selected-context query", async () => {
    mock.detail.call.format = "group";
    mock.detail.participants = Array.from({ length: 12 }, (_, index) => ({
      ...participant,
      id: 101 + index,
      agentId: 3 + index,
      name: `Agent ${index + 1}`,
    }));
    await render(workspace());
    await change(
      field("Required private internal notes for agent #3"),
      "PAGE ONE DRAFT"
    );
    expect(container.querySelectorAll("article")).toHaveLength(10);
    await click("Next participants");
    expect(container.querySelectorAll("article")).toHaveLength(2);
    await click("Previous participants");
    expect(field("Required private internal notes for agent #3").value).toBe(
      "PAGE ONE DRAFT"
    );
    expect(
      mock.hooks.filter(item => item.path === "staffCalls.participantBriefing")
    ).toHaveLength(3);
    expect(mock.mutations).toEqual([]);
  });
});
