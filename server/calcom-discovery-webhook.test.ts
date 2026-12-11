import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  createDiscoveryWebhookHandler,
  type DiscoveryWebhookDependencies,
} from "./calcom-discovery-webhook";

type Prospect = Awaited<
  ReturnType<DiscoveryWebhookDependencies["getAllRecruitmentProspects"]>
>[number];
const start = "2027-01-12T10:00:00Z";
const later = "2027-01-13T11:00:00Z";
function prospect(overrides: Partial<Prospect> = {}): Prospect {
  return {
    id: 42,
    firstName: "Synthetic",
    lastName: "Prospect",
    email: "prospect@example.test",
    phone: "01234",
    tierInterest: "explorer",
    pipelineStage: "ar_approved",
    calComEventId: null,
    discoveryCallAt: null,
    archivedAt: null,
    ...overrides,
  };
}
function event(
  payload: Record<string, unknown> = {},
  triggerEvent = "BOOKING_CREATED",
  outer: Record<string, unknown> = {}
) {
  return {
    triggerEvent,
    payload: {
      type: "jlt-discovery",
      uid: "booking-new",
      startTime: start,
      attendees: [
        { email: "prospect@example.test", name: "Synthetic Prospect" },
      ],
      ...payload,
    },
    ...outer,
  };
}
function harness(rows: Prospect[] = [prospect()]) {
  const deps = {
    getDiscoveryCalendarScope: vi
      .fn()
      .mockResolvedValue({ eventTypeIds: [], eventSlugs: ["jlt-discovery"] }),
    getAllRecruitmentProspects: vi.fn(
      async (_options: { limit: number }) => rows
    ),
    moveRecruitmentProspectStage: vi.fn(
      async (change: { prospectId: number; toStage: string }) => {
        rows.find(row => row.id === change.prospectId)!.pipelineStage =
          change.toStage;
      }
    ),
    updateRecruitmentProspect: vi.fn(
      async (
        id: number,
        patch: { calComEventId: string; discoveryCallAt: Date }
      ) => {
        Object.assign(rows.find(row => row.id === id)!, patch);
      }
    ),
    sendSupportEmail: vi.fn().mockResolvedValue(undefined),
    enrollProspectInWorkflow: vi.fn().mockResolvedValue(undefined),
    processWorkflowEmailsInternal: vi.fn().mockResolvedValue(undefined),
    logError: vi.fn(),
  } satisfies DiscoveryWebhookDependencies;
  const handler = createDiscoveryWebhookHandler(deps);
  async function send(body: unknown) {
    const res: any = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    };
    await handler({ body } as any, res, vi.fn());
    return res;
  }
  function noEffects() {
    for (const spy of [
      deps.getAllRecruitmentProspects,
      deps.moveRecruitmentProspectStage,
      deps.updateRecruitmentProspect,
      deps.sendSupportEmail,
      deps.enrollProspectInWorkflow,
      deps.processWorkflowEmailsInternal,
    ]) {
      expect(spy).not.toHaveBeenCalled();
    }
  }
  function noWritesOrMail() {
    for (const spy of [
      deps.moveRecruitmentProspectStage,
      deps.updateRecruitmentProspect,
      deps.sendSupportEmail,
      deps.enrollProspectInWorkflow,
      deps.processWorkflowEmailsInternal,
    ])
      expect(spy).not.toHaveBeenCalled();
  }
  return { deps, rows, send, noEffects, noWritesOrMail };
}
function expectSkipped(res: any) {
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json).toHaveBeenCalledWith({ ok: true, skipped: true });
}

describe("Portal discovery Cal.com webhook — real handler with external boundaries injected", () => {
  it.each([
    "staff-support",
    "development",
    "accountability",
    "max-personal",
    "agent-check-in",
  ])(
    "same prospect email on %s calendar causes zero recruitment/email/workflow calls",
    async type => {
      const h = harness();
      expectSkipped(
        await h.send(event({ type, title: "JLT Discovery", eventTypeId: 999 }))
      );
      h.noEffects();
    }
  );
  it.each([
    { type: undefined, title: "JLT Discovery" },
    { type: "JLT Discovery" },
    { type: "jlt-discovery-extra" },
    { type: "JLT-DISCOVERY" },
    { type: " jlt-discovery" },
    { type: "jlt-discovery " },
    { type: undefined, eventTypeId: undefined },
    { type: undefined, id: 22 },
    { type: undefined, eventTypeId: 999 },
    { type: null },
    { type: 42 },
    { type: "jlt-discovery", eventTypeId: "10" },
    { eventTypeId: -1 },
    { eventTypeId: 1.1 },
    { eventTypeId: null },
  ])(
    "does not authorize missing, unknown, fuzzy or invalid scope %j",
    async payload => {
      const h = harness();
      expectSkipped(await h.send(event(payload)));
      h.noEffects();
    }
  );
  it.each([[], ["replacement-discovery"]])(
    "does not silently re-add the canonical slug to an explicit saved allowlist %j",
    async eventSlugs => {
      const h = harness();
      h.deps.getDiscoveryCalendarScope.mockResolvedValue({
        eventTypeIds: [],
        eventSlugs,
      });
      expectSkipped(await h.send(event()));
      h.noEffects();
    }
  );
  it("allows only the exact canonical slug by default, including a numeric ID before IDs are verified", async () => {
    const h = harness();
    const res = await h.send(event({ eventTypeId: 100 }));
    expect(res.json).toHaveBeenCalledWith({ ok: true });
    expect(h.deps.getAllRecruitmentProspects.mock.calls).toEqual([
      [{ limit: 5000 }],
    ]);
    expect(h.deps.moveRecruitmentProspectStage.mock.calls).toEqual([
      [
        {
          prospectId: 42,
          toStage: "discovery_call_booked",
          changedByName: "Cal.com (auto)",
          note: "Discovery call booked via Cal.com (event: booking-new)",
        },
      ],
    ]);
    expect(h.deps.updateRecruitmentProspect.mock.calls).toEqual([
      [
        42,
        {
          calComEventId: "booking-new",
          discoveryCallAt: new Date(start),
        },
      ],
    ]);
    expect(h.deps.sendSupportEmail).toHaveBeenCalledOnce();
    expect(h.deps.sendSupportEmail.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        subject: "Discovery Call Booked — Synthetic Prospect",
      })
    );
    expect(h.deps.enrollProspectInWorkflow.mock.calls).toEqual([
      [42, "discovery_call_booked"],
    ]);
    expect(h.deps.processWorkflowEmailsInternal.mock.calls).toEqual([
      [{ prospectId: 42 }],
    ]);
  });
  it.each([
    { type: undefined, eventTypeId: 55 },
    { type: "verified-discovery", eventTypeId: 55 },
    { type: "verified-discovery" },
    { type: "jlt-discovery", eventTypeId: 55 },
  ])("accepts explicitly verified additional scope %j", async payload => {
    const h = harness();
    h.deps.getDiscoveryCalendarScope.mockResolvedValue({
      eventTypeIds: [55],
      eventSlugs: ["jlt-discovery", "verified-discovery"],
    });
    await h.send(event(payload));
    expect(h.deps.sendSupportEmail).toHaveBeenCalledOnce();
  });
  it.each([
    { type: "staff-support", eventTypeId: 55 },
    { type: "jlt-discovery", eventTypeId: 66 },
    { type: "verified-discovery", eventTypeId: 66 },
  ])(
    "fails closed when supplied ID and slug conflict with configured scope %j",
    async payload => {
      const h = harness();
      h.deps.getDiscoveryCalendarScope.mockResolvedValue({
        eventTypeIds: [55],
        eventSlugs: ["verified-discovery"],
      });
      expectSkipped(await h.send(event(payload)));
      h.noEffects();
    }
  );
  it.each([
    null,
    {},
    { eventTypeIds: ["55"], eventSlugs: [] },
    { eventTypeIds: [], eventSlugs: ["JLT Discovery"] },
  ])("ignores invalid scope configuration %j", async scope => {
    const h = harness();
    h.deps.getDiscoveryCalendarScope.mockResolvedValue(scope as any);
    expectSkipped(await h.send(event()));
    h.noEffects();
  });
  it.each([
    "jltNamespace",
    "jltHostUserId",
    "jltCallId",
    "jltParticipantId",
    "jltOperationId",
    "jltAppointmentType",
    "jltSource",
  ])("staff marker %s overrides even verified discovery ID/slug", async key => {
    const h = harness();
    h.deps.getDiscoveryCalendarScope.mockResolvedValue({
      eventTypeIds: [55],
      eventSlugs: [],
    });
    expectSkipped(
      await h.send(event({ eventTypeId: 55, metadata: { [key]: "" } }))
    );
    expect(h.deps.getDiscoveryCalendarScope).not.toHaveBeenCalled();
    h.noEffects();
  });
  it.each([
    event({}, "BOOKING_CREATED", { metadata: { jltSource: "staffPortal" } }),
    event({
      attendees: [
        { email: "prospect@example.test", metadata: { jltCallId: 8 } },
      ],
    }),
    event({ eventType: { metadata: { jltNamespace: "jlt-staff-calls" } } }),
  ])(
    "rejects staff marks on envelope, attendees and event type",
    async body => {
      const h = harness();
      expectSkipped(await h.send(body));
      h.noEffects();
    }
  );
  it.each([
    null,
    [],
    "x",
    {},
    { triggerEvent: "BOOKING_CREATED", payload: [] },
    event({}, "BOOKING_COMPLETED"),
  ])(
    "handles invalid body or unsupported trigger without effects",
    async body => {
      const h = harness();
      expectSkipped(await h.send(body));
      h.noEffects();
    }
  );
  it.each([
    { attendees: null },
    { attendees: {} },
    { attendees: "prospect@example.test" },
    { attendees: [] },
    { attendees: [null] },
    { attendees: [{ email: 7 }] },
    { attendees: [{ email: "invalid" }] },
    {
      attendees: Array.from({ length: 101 }, () => ({
        email: "prospect@example.test",
      })),
    },
    { uid: undefined, id: 12 },
    { uid: "" },
    { uid: "bad\nuid" },
    { uid: "<uid>" },
    { uid: 123 },
    { startTime: undefined },
    { startTime: "nonsense" },
    { startTime: 123 },
    { startTime: "2027-02-30T10:00:00Z" },
    { startTime: "2027-13-01T10:00:00Z" },
    { startTime: "2027-01-12T25:00:00Z" },
    { startTime: "2027-01-12" },
    { endTime: "bad" },
    { endTime: "2027-01-12T09:00:00Z" },
    { rescheduleUid: 123 },
    { rescheduleUid: "old-a", rescheduledFromUid: "old-b" },
  ])("validates payload before any recruitment effects %j", async payload => {
    const h = harness();
    expectSkipped(await h.send(event(payload)));
    h.noEffects();
  });
  it("matches normalized attendees with one bounded lookup and deduplicates repeated emails", async () => {
    const h = harness([
      prospect(),
      prospect({ id: 43, email: "second@example.test" }),
    ]);
    await h.send(
      event({
        attendees: [
          { email: " PROSPECT@EXAMPLE.TEST " },
          { email: "prospect@example.test" },
          { email: "unknown@example.test" },
          { email: "second@example.test" },
        ],
      })
    );
    expect(h.deps.getAllRecruitmentProspects.mock.calls).toEqual([
      [{ limit: 5000 }],
    ]);
    expect(h.deps.updateRecruitmentProspect).toHaveBeenCalledTimes(2);
    expect(h.deps.sendSupportEmail).toHaveBeenCalledTimes(2);
    expect(h.deps.enrollProspectInWorkflow.mock.calls).toEqual([
      [42, "discovery_call_booked"],
      [43, "discovery_call_booked"],
    ]);
    expect(h.deps.processWorkflowEmailsInternal.mock.calls).toEqual([
      [{ prospectId: 42 }],
      [{ prospectId: 43 }],
    ]);
  });
  it("does not guess between duplicate prospect emails", async () => {
    const h = harness([prospect(), prospect({ id: 43 })]);
    expectSkipped(await h.send(event()));
    h.noWritesOrMail();
  });
  it("does nothing for attendees without a matching prospect", async () => {
    const h = harness([]);
    expectSkipped(await h.send(event()));
    h.noWritesOrMail();
  });
  it.each([
    "won",
    "onboarded",
    "active_agent",
    "discovery_call_complete",
    "onboarding_approved",
    "onboarding_declined",
    "waitlisted",
    "archived",
    "ar_declined",
    "unknown_stage",
  ])(
    "never regresses later, inactive or unknown pipeline stage %s",
    async pipelineStage => {
      const h = harness([prospect({ pipelineStage })]);
      expectSkipped(await h.send(event()));
      h.noWritesOrMail();
    }
  );
  it("does not reactivate an archived row with an early stage", async () => {
    const h = harness([prospect({ archivedAt: new Date(start) })]);
    expectSkipped(await h.send(event()));
    h.noWritesOrMail();
  });
  it("deduplicates sequential and simultaneous created retries", async () => {
    const h = harness();
    await Promise.all([h.send(event()), h.send(event()), h.send(event())]);
    expectSkipped(await h.send(event()));
    expect(h.deps.moveRecruitmentProspectStage).toHaveBeenCalledOnce();
    expect(h.deps.updateRecruitmentProspect).toHaveBeenCalledOnce();
    expect(h.deps.sendSupportEmail).toHaveBeenCalledOnce();
    expect(h.deps.enrollProspectInWorkflow).toHaveBeenCalledOnce();
    expect(h.deps.processWorkflowEmailsInternal).toHaveBeenCalledOnce();
  });
  it("reschedules to a new UID only when linked to the current saved booking; then deduplicates", async () => {
    const h = harness([
      prospect({
        pipelineStage: "discovery_call_booked",
        calComEventId: "booking-old",
        discoveryCallAt: new Date(start),
      }),
    ]);
    const rescheduled = event(
      { uid: "booking-new", rescheduleUid: "booking-old", startTime: later },
      "BOOKING_RESCHEDULED"
    );
    await h.send(rescheduled);
    expectSkipped(await h.send(rescheduled));
    expect(h.deps.moveRecruitmentProspectStage).not.toHaveBeenCalled();
    expect(h.deps.updateRecruitmentProspect.mock.calls).toEqual([
      [42, { calComEventId: "booking-new", discoveryCallAt: new Date(later) }],
    ]);
    expect(h.deps.sendSupportEmail).toHaveBeenCalledOnce();
    expect(h.deps.enrollProspectInWorkflow.mock.calls).toEqual([
      [42, "discovery_call_booked"],
    ]);
    expect(h.deps.processWorkflowEmailsInternal.mock.calls).toEqual([
      [{ prospectId: 42 }],
    ]);
  });
  it("allows a same-UID genuine reschedule backwards in appointment time", async () => {
    const h = harness([
      prospect({
        pipelineStage: "discovery_call_booked",
        calComEventId: "booking-new",
        discoveryCallAt: new Date(later),
      }),
    ]);
    await h.send(event({}, "BOOKING_RESCHEDULED"));
    expect(h.deps.updateRecruitmentProspect.mock.calls).toEqual([
      [42, { calComEventId: "booking-new", discoveryCallAt: new Date(start) }],
    ]);
    expect(h.deps.sendSupportEmail).toHaveBeenCalledOnce();
  });
  it("recovers a genuine reschedule arriving before the initial creation", async () => {
    const h = harness();
    await h.send(
      event(
        { uid: "booking-new", rescheduleUid: "booking-old", startTime: later },
        "BOOKING_RESCHEDULED"
      )
    );
    expectSkipped(await h.send(event({ uid: "booking-old" })));
    expect(h.deps.sendSupportEmail).toHaveBeenCalledOnce();
    expect(h.rows[0].calComEventId).toBe("booking-new");
  });
  it.each([
    event(
      { uid: "booking-stale", rescheduleUid: "unrelated", startTime: later },
      "BOOKING_RESCHEDULED"
    ),
    event({ uid: "booking-stale", startTime: later }, "BOOKING_RESCHEDULED"),
    event({ uid: "booking-old" }),
    event({ uid: "booking-old" }, "BOOKING_CANCELLED"),
    event({ uid: "booking-new", startTime: start }, "BOOKING_CANCELLED"),
  ])(
    "ignores out-of-order old booking creation/reschedule/cancellation",
    async body => {
      const h = harness([
        prospect({
          pipelineStage: "discovery_call_booked",
          calComEventId: "booking-new",
          discoveryCallAt: new Date(later),
        }),
      ]);
      expectSkipped(await h.send(body));
      h.noWritesOrMail();
    }
  );
  it("rejects timestamped stale same-UID reschedule", async () => {
    const h = harness([
      prospect({
        pipelineStage: "discovery_call_booked",
        calComEventId: "booking-new",
        discoveryCallAt: new Date(later),
        updatedAt: new Date("2026-12-11T12:00:00Z"),
      }),
    ]);
    expectSkipped(
      await h.send(
        event({}, "BOOKING_RESCHEDULED", { createdAt: "2026-12-10T12:00:00Z" })
      )
    );
    h.noWritesOrMail();
  });
  it("moves only the current discovery booking to rebook_required and sends only its branded workflow once", async () => {
    const h = harness([
      prospect({
        pipelineStage: "discovery_call_booked",
        calComEventId: "booking-new",
        discoveryCallAt: new Date(start),
      }),
    ]);
    await h.send(event({}, "BOOKING_CANCELLED"));
    expectSkipped(await h.send(event({}, "BOOKING_CANCELLED")));
    expect(h.deps.moveRecruitmentProspectStage.mock.calls).toEqual([
      [
        {
          prospectId: 42,
          toStage: "rebook_required",
          changedByName: "Cal.com (auto)",
          note: "Prospect cancelled their discovery call via Cal.com — rebook required",
        },
      ],
    ]);
    expect(h.deps.updateRecruitmentProspect).not.toHaveBeenCalled();
    expect(h.deps.sendSupportEmail).not.toHaveBeenCalled();
    expect(h.deps.enrollProspectInWorkflow.mock.calls).toEqual([
      [42, "rebook_required"],
    ]);
    expect(h.deps.processWorkflowEmailsInternal.mock.calls).toEqual([
      [{ prospectId: 42 }],
    ]);
    expectSkipped(await h.send(event()));
    expectSkipped(await h.send(event({}, "BOOKING_RESCHEDULED")));
    expect(h.rows[0].pipelineStage).toBe("rebook_required");
  });
  it.each([
    prospect({ pipelineStage: "ar_approved", calComEventId: "booking-new" }),
    prospect({ pipelineStage: "won", calComEventId: "booking-new" }),
    prospect({ pipelineStage: "discovery_call_booked", calComEventId: null }),
    prospect({
      pipelineStage: "discovery_call_booked",
      calComEventId: "other-booking",
    }),
  ])(
    "cancellation requires saved UID equality and current booked stage",
    async row => {
      const h = harness([row]);
      expectSkipped(await h.send(event({}, "BOOKING_CANCELLED")));
      h.noWritesOrMail();
    }
  );
  it("can book a new distinct discovery after cancellation", async () => {
    const h = harness([
      prospect({
        pipelineStage: "rebook_required",
        calComEventId: "booking-old",
        discoveryCallAt: new Date(start),
      }),
    ]);
    await h.send(event({ startTime: later }));
    expect(h.rows[0].pipelineStage).toBe("discovery_call_booked");
    expect(h.deps.enrollProspectInWorkflow.mock.calls).toEqual([
      [42, "discovery_call_booked"],
    ]);
  });
  it("escapes every dynamic HTML value and removes subject newlines", async () => {
    const h = harness([
      prospect({
        firstName: '<img src=x onerror="alert(1)">\r\n',
        lastName: "O'Neil & <x>",
        phone: '<script>"phone"</script>',
        tierInterest: '<iframe src="bad">',
      }),
    ]);
    await h.send(event());
    const message = h.deps.sendSupportEmail.mock.calls[0][0];
    expect(message.html).not.toMatch(/<img|<script|<iframe|<x>/);
    expect(message.html).toContain(
      "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"
    );
    expect(message.html).toContain("O&#39;Neil &amp; &lt;x&gt;");
    expect(message.html).toContain(
      "&lt;script&gt;&quot;phone&quot;&lt;/script&gt;"
    );
    expect(message.subject).not.toMatch(/[\r\n]/);
  });
  it("sanitizes settings failures and skips without recruitment access", async () => {
    const h = harness();
    h.deps.getDiscoveryCalendarScope.mockRejectedValue(
      new Error("secret SQL prospect@example.test")
    );
    const res = await h.send(event());
    expectSkipped(res);
    h.noEffects();
    expect(h.deps.logError.mock.calls).toEqual([
      ["[Cal.com Discovery] Calendar scope unavailable"],
    ]);
    expect(
      JSON.stringify([res.json.mock.calls, h.deps.logError.mock.calls])
    ).not.toMatch(/secret|SQL|prospect@/);
  });
  it("sanitizes lookup errors in responses and logs", async () => {
    const h = harness();
    h.deps.getAllRecruitmentProspects.mockRejectedValue(
      new Error("secret SQL prospect@example.test")
    );
    const res = await h.send(event());
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Internal error" });
    h.noWritesOrMail();
    expect(h.deps.logError.mock.calls).toEqual([
      ["[Cal.com Discovery] Processing failed"],
    ]);
    expect(
      JSON.stringify([res.json.mock.calls, h.deps.logError.mock.calls])
    ).not.toMatch(/secret|SQL|prospect@/);
  });
  it("does not email when a stage write fails", async () => {
    const h = harness();
    h.deps.moveRecruitmentProspectStage.mockRejectedValue(
      new Error("private SQL data")
    );
    const res = await h.send(event());
    expect(res.status).toHaveBeenCalledWith(500);
    expect(h.deps.updateRecruitmentProspect).not.toHaveBeenCalled();
    expect(h.deps.sendSupportEmail).not.toHaveBeenCalled();
    expect(h.deps.enrollProspectInWorkflow).not.toHaveBeenCalled();
    expect(h.deps.processWorkflowEmailsInternal).not.toHaveBeenCalled();
  });
  it("does not email when a booking write fails", async () => {
    const h = harness();
    h.deps.updateRecruitmentProspect.mockRejectedValue(
      new Error("private SQL data")
    );
    const res = await h.send(event());
    expect(res.status).toHaveBeenCalledWith(500);
    expect(h.deps.sendSupportEmail).not.toHaveBeenCalled();
    expect(h.deps.enrollProspectInWorkflow).not.toHaveBeenCalled();
    expect(h.deps.processWorkflowEmailsInternal).not.toHaveBeenCalled();
  });
  it("preserves branded workflow when support mail fails and sanitizes the failure", async () => {
    const h = harness();
    h.deps.sendSupportEmail.mockRejectedValue(
      new Error("private prospect@example.test secret")
    );
    const res = await h.send(event());
    expect(res.json).toHaveBeenCalledWith({ ok: true });
    expect(h.deps.enrollProspectInWorkflow.mock.calls).toEqual([
      [42, "discovery_call_booked"],
    ]);
    expect(h.deps.processWorkflowEmailsInternal.mock.calls).toEqual([
      [{ prospectId: 42 }],
    ]);
    expect(h.deps.logError.mock.calls).toEqual([
      ["[Cal.com Discovery] Support notification failed"],
    ]);
  });
  it("sanitizes workflow failures without provider/SQL/PII logs or raw errors", async () => {
    const h = harness();
    h.deps.enrollProspectInWorkflow.mockRejectedValue(
      new Error("private prospect@example.test secret")
    );
    const res = await h.send(event());
    expect(res.json).toHaveBeenCalledWith({ ok: true });
    expect(h.deps.processWorkflowEmailsInternal).not.toHaveBeenCalled();
    expect(h.deps.logError.mock.calls).toEqual([
      ["[Cal.com Discovery] Workflow processing failed"],
    ]);
  });
  it("registers the tested handler on the original route without loading the backend", () => {
    const source = readFileSync(
      new URL("./_core/index.ts", import.meta.url),
      "utf8"
    );
    expect(source).toContain(
      'import { createDiscoveryWebhookHandler } from "../calcom-discovery-webhook";'
    );
    expect(source).toContain(
      'app.post("/api/calcom/webhook", createDiscoveryWebhookHandler());'
    );
    expect(source.match(/app\.post\("\/api\/calcom\/webhook"/g)).toHaveLength(
      1
    );
    expect(source).not.toContain("attendees.map((a) => a.email)");
  });
});
