import { describe, expect, it } from "vitest";
import { staffCallOutcomesInput, staffCallOutcomeDetailInput, staffCallActionLabel, type StaffCallOutcomeAction } from "../shared/staff-call-outcomes";
import { staffCallReportRange } from "../shared/staff-call-reporting";
import { assertReadOnlyPortalOperationAllowed, READ_ONLY_PORTAL_EMAIL } from "./read-only-account";

const selection = { rangeStart: "2026-12-07", rangeEnd: "2026-12-14" };
const action: StaffCallOutcomeAction = {
  planId: 1, title: "Review next steps", instructions: "Read the agreed task",
  planStatus: "draft", assignmentStatus: null, dueAt: null, overdue: false,
};
describe("Staff call outcomes contract", () => {
  it("defaults to a bounded scheduled-date page, not an inferred completed-call view", () => {
    expect(staffCallOutcomesInput.parse(selection)).toEqual({ ...selection, basis: "scheduled", focus: "all", page: 0, limit: 25 });
  });
  it("trims bounded literal name search", () => {
    expect(staffCallOutcomesInput.parse({ ...selection, search: "  A_100%  " }).search).toBe("A_100%");
  });
  it.each([
    { rangeStart: "2026-02-30" }, { rangeStart: "2026-12-14" },
    { rangeEnd: "2028-12-14" }, { page: -1 }, { page: 0.5 },
    { page: 10001 }, { limit: 51 }, { limit: 0 }, { agentId: 0 },
    { agentId: 1.5 }, { hostUserId: Number.MAX_SAFE_INTEGER + 1 },
    { outcome: "resolved" }, { attendance: "completed" },
    { focus: "unknown" }, { search: "x".repeat(101) }, { actorId: 47 },
    { privateNotes: "client should not submit these" },
  ])("rejects invalid or unknown filters %j", changes => {
    expect(staffCallOutcomesInput.safeParse({ ...selection, ...changes }).success).toBe(false);
  });
  it.each(["all", "follow_up", "missing", "no_show"])("accepts server focus %s", focus => {
    expect(staffCallOutcomesInput.parse({ ...selection, focus }).focus).toBe(focus);
  });
  it("preserves London date boundaries across the spring clock change", () => {
    const input = staffCallOutcomesInput.parse({ rangeStart: "2026-03-29", rangeEnd: "2026-03-30" });
    const range = staffCallReportRange(input);
    expect(range.start.toISOString()).toBe("2026-03-29T00:00:00.000Z");
    expect(range.end.toISOString()).toBe("2026-03-29T23:00:00.000Z");
  });
  it("labels drafts separately even if inconsistent assignment evidence is present", () => {
    expect(staffCallActionLabel({ ...action, assignmentStatus: "completed" })).toBe("Draft · not assigned");
  });
  it.each([
    ["scheduled", null, "Scheduled plan"], ["archived", "completed", "Archived plan"],
    ["published", null, "Published · no assignment recorded"],
    ["published", "assigned", "Assigned"], ["published", "submitted", "Submitted"],
    ["published", "review", "In review"], ["published", "completed", "Completed"],
    ["published", "needs_revision", "Needs revision"],
  ] as const)("keeps plan %s / assignment %s distinct", (planStatus, assignmentStatus, label) => {
    expect(staffCallActionLabel({ ...action, planStatus, assignmentStatus })).toBe(label);
  });
  it("allows only the reviewed read for the existing read-only admin identity", () => {
    const user = { email: READ_ONLY_PORTAL_EMAIL };
    expect(() => assertReadOnlyPortalOperationAllowed(user, "staffCalls.outcomes", "query")).not.toThrow();
    expect(() => assertReadOnlyPortalOperationAllowed(user, "staffCalls.outcomeDetail", "query")).not.toThrow();
    expect(() => assertReadOnlyPortalOperationAllowed(user, "staffCalls.outcomes", "mutation")).toThrow("read-only");
    expect(() => assertReadOnlyPortalOperationAllowed(user, "staffCalls.outcomeDetail", "mutation")).toThrow("read-only");
    expect(() => assertReadOnlyPortalOperationAllowed(user, "staffCalls.unreviewedOutcomes", "query")).toThrow("read-only");
  });
  it("requires an explicit safe call, participant and agent tuple for private detail", () => {
    expect(staffCallOutcomeDetailInput.parse({ callId: 1, participantId: 2, agentId: 3 })).toEqual({ callId: 1, participantId: 2, agentId: 3 });
    for (const invalid of [{ callId: 1 }, { callId: 1, participantId: 2, agentId: 0 }, { callId: 1, participantId: -2, agentId: 3 }, { callId: 1, participantId: 2, agentId: 3, actorId: 47 }])
      expect(staffCallOutcomeDetailInput.safeParse(invalid).success).toBe(false);
  });
});
