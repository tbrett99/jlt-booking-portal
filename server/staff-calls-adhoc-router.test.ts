import { TRPCError } from "@trpc/server";
import { getTableName } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const m = vi.hoisted(() => ({
  getDb: vi.fn(),
  select: vi.fn(),
  rows: [] as unknown[][],
  tables: [] as string[],
  service: {
    checkAdHoc: vi.fn(),
    book: vi.fn(),
    selfBook: vi.fn(),
    reschedule: vi.fn(),
    selfReschedule: vi.fn(),
    cancel: vi.fn(),
    selfCancel: vi.fn(),
    cancelParticipant: vi.fn(),
  },
}));
vi.mock("./db", () => ({ getDb: m.getDb }));
vi.mock("./staff-calls-service", () => ({ staffCallsService: m.service }));

import { router } from "./_core/trpc";
import { staffCallsRouter } from "./staff-calls-router";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";
import {
  readonlyQueryPaths,
  readOnlyMutationPaths,
} from "./read-only-query-paths";

// Namespace the actual router so the real middleware receives production paths.
// Do not mock protectedProcedure, business-staff access, or read-only policy.
const app = router({ staffCalls: staffCallsRouter });
const admin = {
  id: 41,
  role: "admin",
  email: "staff@example.test",
  isActive: true,
  mustChangePassword: false,
  portalStatus: "active",
};
const startAt = new Date("2090-01-02T12:00:00.000Z");
const endAt = new Date("2090-01-02T12:15:00.000Z");
const requestId = "11111111-1111-4111-8111-111111111111";
const checkInput = () => ({
  hostUserId: 7,
  appointmentType: "support" as const,
  startAt,
  endAt,
  agentIds: [12],
});
const bookInput = () => ({
  ...checkInput(),
  requestId,
  format: "one_to_one" as const,
  reasonKey: "training_follow_up" as const,
});
const selfInput = () => {
  const { agentIds: _agents, format: _format, ...input } = bookInput();
  return input;
};
const rescheduleInput = () => ({
  requestId,
  callId: 31,
  expectedVersion: 1,
  startAt,
  endAt,
});
const cancelInput = () => ({
  requestId,
  callId: 31,
  expectedVersion: 1,
  reason: "Cannot attend",
});
type Method = keyof typeof m.service;
const caller = (user: unknown = admin, headers: Record<string, string> = {}) =>
  app.createCaller({ user, req: { headers }, res: {} } as TrpcContext)
    .staffCalls;
const invoke = (method: Method, input: unknown, user: unknown = admin) =>
  (caller(user)[method] as (input: unknown) => Promise<unknown>)(input);
const noService = () => {
  for (const service of Object.values(m.service))
    expect(service).not.toHaveBeenCalled();
};
const durations = [
  ["support", 15],
  ["development", 30],
  ["accountability", 15],
  ["orbit_support", 30],
] as const;
const safeInternalMessage =
  "The private diary operation could not be completed. Please reload or contact an administrator.";

beforeEach(() => {
  vi.resetAllMocks();
  m.rows.length = 0;
  m.tables.length = 0;
  m.select.mockImplementation(() => {
    const chain = {
      from(table: Parameters<typeof getTableName>[0]) {
        m.tables.push(getTableName(table));
        return chain;
      },
      where: () => chain,
      limit: () => chain,
      then(
        resolve: (value: unknown[]) => unknown,
        reject: (error: unknown) => unknown
      ) {
        if (!m.rows.length)
          return Promise.reject(new Error("Unexpected offline DB read")).then(
            resolve,
            reject
          );
        return Promise.resolve(m.rows.shift()!).then(resolve, reject);
      },
    };
    return chain;
  });
  m.getDb.mockResolvedValue({ select: m.select });
  m.service.checkAdHoc.mockResolvedValue({ available: true });
  m.service.book.mockResolvedValue({
    requestId,
    state: "succeeded",
    status: "booked",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Live network is forbidden in router boundary tests");
    })
  );
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("actual staffCalls ad-hoc router and real request boundaries", () => {
  it("declares checkAdHoc as a query and keeps all booking operations mutations", () => {
    const procedures = app._def.procedures;
    expect(procedures["staffCalls.checkAdHoc"]._def.type).toBe("query");
    for (const method of Object.keys(m.service).filter(
      name => name !== "checkAdHoc"
    ))
      expect(
        procedures[`staffCalls.${method}` as keyof typeof procedures]._def.type
      ).toBe("mutation");
  });

  it("keeps the reviewed read-only paths unchanged and never allowlists ad-hoc checks or booking", () => {
    expect(
      [...readonlyQueryPaths]
        .filter(path => path.startsWith("staffCalls."))
        .sort()
    ).toEqual([
      "staffCalls.agentHistory",
      "staffCalls.agents",
      "staffCalls.availability",
      "staffCalls.checkConnection",
      "staffCalls.context",
      "staffCalls.diary",
      "staffCalls.get",
      "staffCalls.hosts",
      "staffCalls.mine",
      "staffCalls.outcomeDetail",
      "staffCalls.outcomes",
      "staffCalls.participantBriefing",
      "staffCalls.report",
      "staffCalls.selfAvailability",
      "staffCalls.selfBookingHosts",
    ]);
    expect(readonlyQueryPaths.has("commissionDue.prechecks")).toBe(true);
    expect(readonlyQueryPaths.has("staffCalls.checkAdHoc")).toBe(false);
    expect([...readOnlyMutationPaths].sort()).toEqual([
      "academy.agent.getDocumentAssessmentTemplate",
      "bookings.ptsExportDownload",
      "inbox.search",
      "inbox.searchForBooking",
      "join.validateDiscountCode",
      "recruitmentWorkflow.previewWorkflowEmail",
      "staffHandbook.exportRequests",
    ]);
  });

  it.each(["checkAdHoc", "book"] as const)(
    "denies anonymous %s even with scoped API-key and authorization headers",
    async method => {
      const input =
        method === "checkAdHoc"
          ? checkInput()
          : { ...bookInput(), adHoc: { overrideBusy: true } };
      await expect(
        (
          caller(null, {
            "x-api-key": `cp_${"K".repeat(43)}`,
            authorization: "Bearer synthetic-key-not-a-session",
            cookie: "admin-session=synthetic-not-authenticated",
          })[method] as (value: unknown) => Promise<unknown>
        )(input)
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(m.getDb).not.toHaveBeenCalled();
      noService();
    }
  );

  it.each(["checkAdHoc", "book"] as const)(
    "denies the read-only bot's %s before service or storage despite super-admin role and headers",
    async method => {
      for (const email of [
        READ_ONLY_PORTAL_EMAIL,
        ` ${READ_ONLY_PORTAL_EMAIL.toUpperCase()} `,
      ]) {
        const bot = { ...admin, role: "super_admin", email };
        await expect(
          (
            caller(bot, { "x-api-key": `cp_${"K".repeat(43)}` })[method] as (
              value: unknown
            ) => Promise<unknown>
          )(
            method === "checkAdHoc"
              ? checkInput()
              : { ...bookInput(), adHoc: { overrideBusy: true } }
          )
        ).rejects.toMatchObject({
          code: "FORBIDDEN",
          message: "This account is read-only.",
        });
      }
      expect(m.getDb).not.toHaveBeenCalled();
      noService();
    }
  );

  it.each(["active", "revoked"] as const)(
    "runs the real business-staff boundary and denies %s managed staff before either resolver",
    async status => {
      const employee = { ...admin, id: 12, role: "agent" };
      const owner = { ...employee, id: 13 };
      for (const method of ["checkAdHoc", "book"] as const) {
        m.rows.push(
          [
            {
              id: 1,
              ownerUserId: 13,
              staffUserId: 12,
              status,
              revision: 1,
              permissions: {},
              orbitRequested: false,
            },
          ],
          [employee, owner],
          [],
          [],
          [],
          [],
          [{ id: 2, agentStatus: "active" }]
        );
        await expect(
          invoke(
            method,
            method === "checkAdHoc" ? checkInput() : bookInput(),
            employee
          )
        ).rejects.toMatchObject({
          code: "FORBIDDEN",
          message: expect.stringContaining(
            "restricted Business staff workspace"
          ),
        });
      }
      expect(m.tables).toContain("business_staff_memberships");
      expect(m.tables).toContain("users");
      expect(m.rows).toHaveLength(0);
      noService();
    }
  );

  it("rechecks the business-staff registry on the next request instead of trusting cached context", async () => {
    const employee = { ...admin, id: 12, role: "agent" };
    m.rows.push([]);
    await invoke("checkAdHoc", checkInput(), employee);
    expect(m.service.checkAdHoc).toHaveBeenCalledWith(12, checkInput());
    m.service.checkAdHoc.mockClear();
    m.rows.push(
      [
        {
          id: 1,
          ownerUserId: 13,
          staffUserId: 12,
          status: "revoked",
          permissions: {},
        },
      ],
      []
    );
    await expect(
      invoke("checkAdHoc", checkInput(), employee)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    noService();
  });

  it("dispatches all four exact-duration checks with the authenticated actor and untouched interval", async () => {
    for (const role of ["admin", "super_admin"]) {
      for (const [appointmentType, minutes] of durations) {
        const input = {
          ...checkInput(),
          appointmentType,
          endAt: new Date(startAt.getTime() + minutes * 60_000),
        };
        await expect(
          invoke("checkAdHoc", input, { ...admin, role })
        ).resolves.toEqual({ available: true });
        expect(m.service.checkAdHoc).toHaveBeenLastCalledWith(admin.id, input);
      }
    }
    expect(m.getDb).not.toHaveBeenCalled(); // Fresh authority belongs to the real backend service tests.
    expect(m.service.book).not.toHaveBeenCalled();
  });

  it("rejects non-positive, fractional, unsafe and coerced host or agent IDs before service dispatch", async () => {
    for (const id of [
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      "7",
      null,
      undefined,
    ]) {
      for (const patch of [{ hostUserId: id }, { agentIds: [id] }])
        await expect(
          invoke("checkAdHoc", { ...checkInput(), ...patch })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    noService();
  });

  it("requires exactly one agent for an ad-hoc check", async () => {
    for (const agentIds of [[], [12, 13], [12, 12], undefined])
      await expect(
        invoke("checkAdHoc", { ...checkInput(), agentIds })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noService();
  });

  it("requires a supported appointment type and its exact configured duration", async () => {
    for (const appointmentType of [undefined, "group", "one_to_one", "unknown"])
      await expect(
        invoke("checkAdHoc", { ...checkInput(), appointmentType })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const [appointmentType, minutes] of durations) {
      for (const duration of [
        0,
        -minutes * 60_000,
        minutes * 60_000 - 1,
        minutes * 60_000 + 1,
      ])
        await expect(
          invoke("checkAdHoc", {
            ...checkInput(),
            appointmentType,
            endAt: new Date(startAt.getTime() + duration),
          })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    noService();
  });

  it("accepts actual Dates only, never ISO strings, timestamps or invalid Dates", async () => {
    for (const key of ["startAt", "endAt"]) {
      for (const value of [
        startAt.toISOString(),
        startAt.getTime(),
        new Date(NaN),
        null,
        undefined,
      ])
        await expect(
          invoke("checkAdHoc", { ...checkInput(), [key]: value })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    noService();
  });

  it("strictly rejects client actor, override, provider and unrelated booking fields on checks", async () => {
    for (const extra of [
      { actorId: 99 },
      { actor: { id: 99, role: "super_admin" } },
      { allowConflicts: true },
      { overrideBusy: true },
      { adHoc: { overrideBusy: true } },
      { format: "one_to_one" },
      { providerEventTypeId: 99 },
      { apiKey: "synthetic-secret" },
      { requestId },
    ])
      await expect(
        invoke("checkAdHoc", { ...checkInput(), ...extra })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noService();
  });

  it("forwards explicit false and true adHoc.overrideBusy only on typed one-to-one books", async () => {
    for (const overrideBusy of [false, true]) {
      const input = { ...bookInput(), adHoc: { overrideBusy } };
      await expect(invoke("book", input)).resolves.toMatchObject({
        state: "succeeded",
        status: "booked",
      });
      expect(m.service.book).toHaveBeenLastCalledWith(admin.id, input);
    }
    expect(m.service.checkAdHoc).not.toHaveBeenCalled();
  });

  it("rejects ad-hoc booking on groups, untyped calls or more than one participant", async () => {
    for (const patch of [
      { format: "group", appointmentType: undefined, agentIds: [12, 13] },
      { format: "group", agentIds: [12] },
      { appointmentType: undefined },
      { agentIds: [12, 13] },
    ])
      await expect(
        invoke("book", {
          ...bookInput(),
          ...patch,
          adHoc: { overrideBusy: false },
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noService();
  });

  it("requires a strict adHoc object with an explicit boolean, not blanket provider overrides", async () => {
    for (const adHoc of [
      null,
      true,
      {},
      { overrideBusy: "true" },
      { overrideBusy: 1 },
      { overrideBusy: true, allowConflicts: true },
      { overrideBusy: true, actorId: 99 },
    ])
      await expect(
        invoke("book", { ...bookInput(), adHoc })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const extra of [
      { allowConflicts: true },
      { overrideBusy: true },
      { actorId: 99 },
      { actor: admin },
    ])
      await expect(
        invoke("book", { ...bookInput(), ...extra })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noService();
  });

  it("strictly rejects every ad-hoc or override channel on agent selfBook", async () => {
    for (const extra of [
      { adHoc: { overrideBusy: false } },
      { adHoc: { overrideBusy: true } },
      { overrideBusy: true },
      { allowConflicts: true },
      { actorId: 99 },
    ])
      await expect(
        invoke("selfBook", { ...selfInput(), ...extra })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noService();
  });

  it("does not extend staff or self-service reschedule inputs with ad-hoc overrides", async () => {
    for (const method of ["reschedule", "selfReschedule"] as const) {
      for (const extra of [
        { adHoc: { overrideBusy: false } },
        { adHoc: { overrideBusy: true } },
        { overrideBusy: true },
        { allowConflicts: true },
      ])
        await expect(
          invoke(method, { ...rescheduleInput(), ...extra })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    noService();
  });

  it("does not extend cancellation or participant-cancellation inputs with ad-hoc overrides", async () => {
    for (const method of [
      "cancel",
      "selfCancel",
      "cancelParticipant",
    ] as const) {
      const input = {
        ...cancelInput(),
        ...(method === "cancelParticipant" ? { participantId: 51 } : {}),
      };
      for (const extra of [
        { adHoc: { overrideBusy: false } },
        { adHoc: { overrideBusy: true } },
        { overrideBusy: true },
        { allowConflicts: true },
      ])
        await expect(
          invoke(method, { ...input, ...extra })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    noService();
  });

  it("preserves normal typed, legacy one-to-one, group and self-service booking inputs unchanged", async () => {
    const { appointmentType: _type, ...legacy } = bookInput();
    for (const input of [
      bookInput(),
      legacy,
      { ...legacy, format: "group", agentIds: [12, 13] },
    ]) {
      await invoke("book", input);
      expect(m.service.book).toHaveBeenLastCalledWith(admin.id, input);
      expect(m.service.book.mock.calls.at(-1)![1]).not.toHaveProperty("adHoc");
    }
    for (const [method, input] of [
      ["selfBook", selfInput()],
      ["reschedule", rescheduleInput()],
      ["selfReschedule", rescheduleInput()],
      ["cancel", cancelInput()],
      ["selfCancel", cancelInput()],
      ["cancelParticipant", { ...cancelInput(), participantId: 51 }],
    ] as const) {
      await invoke(method, input);
      expect(m.service[method]).toHaveBeenLastCalledWith(admin.id, input);
    }
  });

  it("bounds unexpected and INTERNAL_SERVER_ERROR failures without leaking their causes", async () => {
    for (const method of ["checkAdHoc", "book"] as const) {
      for (const error of [
        new Error("PRIVATE SQL notes=SECRET key=SECRET"),
        new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "PRIVATE provider payload SECRET",
        }),
      ]) {
        m.service[method].mockRejectedValueOnce(error);
        const failure = await invoke(
          method,
          method === "checkAdHoc" ? checkInput() : bookInput()
        ).catch(error => error);
        expect(failure).toMatchObject({
          code: "INTERNAL_SERVER_ERROR",
          message: safeInternalMessage,
        });
        expect(failure.cause).toBeUndefined();
        expect(failure.message).not.toContain("SECRET");
      }
    }
  });

  it("preserves already-safe permission, conflict and provider-rejection errors without claiming success", async () => {
    for (const method of ["checkAdHoc", "book"] as const) {
      for (const code of [
        "FORBIDDEN",
        "CONFLICT",
        "PRECONDITION_FAILED",
      ] as const) {
        const error = new TRPCError({
          code,
          message: "The selected call cannot be booked.",
        });
        m.service[method].mockRejectedValueOnce(error);
        await expect(
          invoke(method, method === "checkAdHoc" ? checkInput() : bookInput())
        ).rejects.toMatchObject({ code, message: error.message });
      }
    }
  });
});
