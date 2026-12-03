import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { TRPCError } from "@trpc/server";
import { and, eq, not, type SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { calendarEvents, users } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getCalendarEvents: vi.fn(),
  getCalendarEventById: vi.fn(),
  createCalendarEvent: vi.fn(),
  updateCalendarEvent: vi.fn(),
  deleteCalendarEvent: vi.fn(),
  registerForEvent: vi.fn(),
  unregisterFromEvent: vi.fn(),
  getAgentCalendarEvents: vi.fn(),
  createInAppNotification: vi.fn(),
  sendDirectEmail: vi.fn(),
  createCommunityPost: vi.fn(),
}));
vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<typeof import("./db")>()),
  getDb: mocks.getDb,
  getCalendarEvents: mocks.getCalendarEvents,
  getCalendarEventById: mocks.getCalendarEventById,
  createCalendarEvent: mocks.createCalendarEvent,
  updateCalendarEvent: mocks.updateCalendarEvent,
  deleteCalendarEvent: mocks.deleteCalendarEvent,
  registerForEvent: mocks.registerForEvent,
  unregisterFromEvent: mocks.unregisterFromEvent,
  getAgentCalendarEvents: mocks.getAgentCalendarEvents,
  createInAppNotification: mocks.createInAppNotification,
}));
vi.mock("./email", () => ({
  sendDirectEmail: mocks.sendDirectEmail,
  sendNotificationEmail: vi.fn(),
}));
vi.mock("./community-db", () => ({
  createCommunityPost: mocks.createCommunityPost,
}));
import { appRouter } from "./routers";
import { staffHolidaysService } from "./staff-holidays-service";
import {
  assertCalendarNonHoliday,
  calendarWriteId,
} from "./calendar-leave-policy";

const dialect = new MySqlDialect();
const account = (id = 11, patch: Record<string, unknown> = {}) => ({
  id,
  name: `Synthetic staff ${id}`,
  email: `staff${id}@example.invalid`,
  role: id === 47 ? "super_admin" : "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  crmStatus: "active",
  archiveId: null,
  businessId: null,
  ...patch,
});
const event = (type = "event", patch: Record<string, unknown> = {}) => ({
  id: 101,
  title: "Synthetic calendar item",
  type,
  startDate: new Date("2090-01-02T09:00:00Z"),
  endDate: new Date("2090-01-02T10:00:00Z"),
  allDay: false,
  agentFacing: false,
  ...patch,
});
const createInput = (
  type: "holiday" | "event" | "task" | "rota" = "holiday"
) => ({
  title: "Synthetic calendar item",
  type,
  startDate: new Date("2090-01-02T09:00:00Z"),
  endDate: new Date("2090-01-02T10:00:00Z"),
});
const caller = (user: ReturnType<typeof account> | null = account()) =>
  appRouter.createCaller({
    user,
    req: { headers: {} },
    res: {},
  } as unknown as TrpcContext).calendar;

let stored: ReturnType<typeof event> | undefined;
let freshAccount: ReturnType<typeof account> | undefined;
let actorReads: ReturnType<typeof vi.fn>;
let agentReads: ReturnType<typeof vi.fn>;
let transaction: ReturnType<typeof vi.fn>;

// The real staffHolidaysService.context runs its fresh account checks against
// this bounded in-memory DB. No database connections, provider calls or app boot.
function database() {
  const db = {
    select: vi.fn(() => ({
      from: (table: unknown) => {
        let condition: any;
        const rows = () => {
          if (table === calendarEvents) return stored ? [stored] : [];
          if (table === users) {
            const query = dialect.sqlToQuery(condition);
            if (query.params.includes("agent")) {
              agentReads();
              return [account(500, { role: "agent" })];
            }
            actorReads(query);
            return freshAccount && query.params.includes(freshAccount.id)
              ? [freshAccount]
              : [];
          }
          throw new Error("Unexpected table in calendar boundary test");
        };
        const chain: any = {
          leftJoin: () => chain,
          where: (where: unknown) => {
            condition = where;
            return chain;
          },
          limit: () => chain,
          for: () => chain,
          then: (
            resolve: (value: unknown) => unknown,
            reject: (error: unknown) => unknown
          ) => Promise.resolve().then(rows).then(resolve, reject),
        };
        return chain;
      },
    })),
    transaction: vi.fn(),
  };
  db.transaction.mockImplementation(
    async (run: (tx: unknown) => Promise<unknown>) => run(db)
  );
  transaction = db.transaction;
  return db;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  stored = event();
  freshAccount = account();
  actorReads = vi.fn();
  agentReads = vi.fn();
  mocks.getDb.mockResolvedValue(database());
  mocks.getCalendarEventById.mockImplementation(async () => stored);
  mocks.getCalendarEvents.mockImplementation(async () =>
    stored ? [stored] : []
  );
  mocks.createCalendarEvent.mockResolvedValue({ insertId: 102 });
  mocks.updateCalendarEvent.mockResolvedValue(undefined);
  mocks.deleteCalendarEvent.mockResolvedValue(undefined);
  mocks.registerForEvent.mockResolvedValue({ alreadyRegistered: false });
  mocks.unregisterFromEvent.mockResolvedValue(undefined);
  mocks.getAgentCalendarEvents.mockResolvedValue([
    event("event", { agentFacing: true }),
  ]);
  mocks.sendDirectEmail.mockResolvedValue(undefined);
  mocks.createCommunityPost.mockResolvedValue({ id: 300 });
});

function noSideEffects() {
  for (const fn of [
    mocks.createCalendarEvent,
    mocks.updateCalendarEvent,
    mocks.deleteCalendarEvent,
    mocks.registerForEvent,
    mocks.unregisterFromEvent,
    mocks.createInAppNotification,
    mocks.sendDirectEmail,
    mocks.createCommunityPost,
  ])
    expect(fn).not.toHaveBeenCalled();
  expect(agentReads).not.toHaveBeenCalled();
}
const deniedLeave = {
  code: "FORBIDDEN",
  message: expect.stringMatching(/Use Request leave.*Max Kelly approval/),
};

describe("calendar leave policy at the real appRouter boundary", () => {
  it.each([account(), account(47), account(88, { role: "super_admin" })])(
    "rejects holiday creation for every admin including Max: $id",
    async user => {
      await expect(
        caller(user).create({ ...createInput(), agentFacing: true })
      ).rejects.toMatchObject(deniedLeave);
      noSideEffects();
      expect(mocks.getDb).not.toHaveBeenCalled();
    }
  );

  it.each([undefined, "event", "task", "rota", "holiday"] as const)(
    "rejects edits to legacy holidays even when incoming type is %s",
    async type => {
      stored = event("holiday");
      await expect(
        caller(account(47)).update({
          id: 101,
          title: "Changed",
          ...(type ? { type } : {}),
        })
      ).rejects.toMatchObject(deniedLeave);
      noSideEffects();
    }
  );

  it.each(["event", "task", "rota"])(
    "rejects changing %s to holiday",
    async type => {
      stored = event(type);
      await expect(
        caller().update({ id: 101, type: "holiday" })
      ).rejects.toMatchObject(deniedLeave);
      noSideEffects();
    }
  );

  it.each([
    [account(), account()],
    [
      account(88, { role: "super_admin", name: "Max Kelly" }),
      account(88, { role: "super_admin" }),
    ],
    [account(47), account(47, { role: "admin" })],
    [account(47), account(47, { isActive: false })],
    [account(47), account(47, { mustChangePassword: true })],
    [account(47), account(47, { archiveId: 9 })],
    [account(47), account(47, { businessId: 9 })],
    [account(47), undefined],
  ])(
    "denies legacy deletion unless freshly eligible Max (session %j, fresh %j)",
    async (session, fresh) => {
      stored = event("holiday");
      freshAccount = fresh;
      await expect(caller(session).delete({ id: 101 })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(actorReads).toHaveBeenCalled();
      noSideEffects();
    }
  );

  it("checks fresh Max context for each legacy deletion and does not trust a stale session", async () => {
    stored = event("holiday");
    freshAccount = account(47);
    const context = vi.spyOn(staffHolidaysService, "context");
    const max = caller(account(47));
    await expect(max.delete({ id: 101 })).resolves.toEqual({ success: true });
    expect(context).toHaveBeenCalledWith(47);
    expect(actorReads).toHaveBeenCalledTimes(2);
    expect(mocks.deleteCalendarEvent).toHaveBeenCalledTimes(1);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    expect(mocks.createCommunityPost).not.toHaveBeenCalled();
    mocks.deleteCalendarEvent.mockClear();
    freshAccount = account(47, { role: "admin" });
    await expect(max.delete({ id: 101 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(context).toHaveBeenCalledTimes(2);
    noSideEffects();
  });

  it.each([
    { actorId: 88, canApprove: true },
    { actorId: 47, canApprove: false },
  ])(
    "fails closed on a mismatched or nonapprover context %j",
    async context => {
      stored = event("holiday");
      vi.spyOn(staffHolidaysService, "context").mockResolvedValue({
        canRequest: true,
        approverName: "Max Kelly",
        ...context,
      });
      await expect(
        caller(account(47)).delete({ id: 101 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      noSideEffects();
    }
  );

  it("does not grant another actor cleanup even if a context claims Max", async () => {
    stored = event("holiday");
    vi.spyOn(staffHolidaysService, "context").mockResolvedValue({
      actorId: 47,
      canApprove: true,
      canRequest: true,
      approverName: "Max Kelly",
    });
    await expect(caller().delete({ id: 101 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    noSideEffects();
  });

  it("fails closed if fresh approval authority cannot be read", async () => {
    stored = event("holiday");
    mocks.getDb.mockResolvedValue(null);
    await expect(caller(account(47)).delete({ id: 101 })).rejects.toMatchObject(
      { code: "INTERNAL_SERVER_ERROR" }
    );
    noSideEffects();
  });

  it.each([account(), account(47)])(
    "never cancels/notifies a holiday, even agent-facing (actor $id)",
    async user => {
      stored = event("holiday", { agentFacing: true });
      await expect(
        caller(user).cancelAndNotify({ id: 101 })
      ).rejects.toMatchObject(deniedLeave);
      noSideEffects();
    }
  );

  it("never cancels a non-agent-facing holiday either", async () => {
    stored = event("holiday");
    await expect(
      caller(account(47)).cancelAndNotify({ id: 101 })
    ).rejects.toMatchObject(deniedLeave);
    noSideEffects();
  });

  it("does not infer a type for creation when it is omitted", async () => {
    const { type: _type, ...input } = createInput();
    await expect(caller().create(input as any)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    noSideEffects();
  });

  it.each(["update", "delete", "cancelAndNotify"] as const)(
    "does not write or notify a missing item via %s",
    async name => {
      stored = undefined;
      await expect(caller()[name]({ id: 101 })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      noSideEffects();
    }
  );

  const invalidIds = [-101, 0, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1];
  it.each(invalidIds)(
    "rejects invalid write ID %s before any lookup or write",
    async id => {
      const c = caller();
      for (const operation of [
        () => c.update({ id, title: "Changed" }),
        () => c.delete({ id }),
        () => c.cancelAndNotify({ id }),
        () => c.register({ eventId: id }),
        () => c.unregister({ eventId: id }),
        () => c.create({ ...createInput("event"), assigneeId: id }),
        () => c.update({ id: 101, assigneeId: id }),
      ])
        await expect(operation()).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
      expect(mocks.getCalendarEventById).not.toHaveBeenCalled();
      expect(mocks.getDb).not.toHaveBeenCalled();
      noSideEffects();
    }
  );

  it.each(["event", "task", "rota"] as const)(
    "preserves nonholiday %s creation, updates and deletion",
    async type => {
      stored = event(type);
      const c = caller();
      await expect(c.create(createInput(type))).resolves.toEqual({
        insertId: 102,
      });
      expect(mocks.createCalendarEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type, createdById: 11 })
      );
      await expect(c.update({ id: 101, title: "Changed" })).resolves.toEqual({
        success: true,
      });
      expect(mocks.updateCalendarEvent).toHaveBeenCalledWith(101, {
        title: "Changed",
      });
      await expect(c.update({ id: 101, type: "event" })).resolves.toEqual({
        success: true,
      });
      await expect(c.delete({ id: 101 })).resolves.toEqual({ success: true });
      expect(mocks.deleteCalendarEvent).toHaveBeenCalledTimes(1);
      expect(transaction).not.toHaveBeenCalled();
      expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    }
  );

  it("preserves agent-facing event creation and community posting", async () => {
    await caller().create({
      ...createInput("event"),
      agentFacing: true,
      eventCategory: "training",
      eventUrl: "https://example.invalid/training",
    });
    expect(mocks.createCalendarEvent).toHaveBeenCalledTimes(1);
    expect(mocks.createCommunityPost).toHaveBeenCalledWith(
      expect.objectContaining({ authorId: 11, category: "training_webinars" })
    );
  });

  it("preserves ordinary event cancellation and active-agent notification", async () => {
    stored = event("event", { agentFacing: true });
    await expect(caller().cancelAndNotify({ id: 101 })).resolves.toEqual({
      success: true,
      notified: 1,
    });
    expect(mocks.deleteCalendarEvent).toHaveBeenCalledTimes(1);
    expect(mocks.sendDirectEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: "staff500@example.invalid",
        subject: "Event Cancelled: Synthetic calendar item",
      })
    );
  });

  it("preserves non-agent-facing cancellation without emails", async () => {
    await expect(caller().cancelAndNotify({ id: 101 })).resolves.toEqual({
      success: true,
      notified: 0,
    });
    expect(mocks.deleteCalendarEvent).toHaveBeenCalledTimes(1);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    expect(agentReads).not.toHaveBeenCalled();
  });

  it("does not notify if the guarded delete detects a concurrent change", async () => {
    stored = event("event", { agentFacing: true });
    mocks.deleteCalendarEvent.mockRejectedValue(new Error("Concurrent change"));
    await expect(caller().cancelAndNotify({ id: 101 })).rejects.toThrow(
      "Concurrent change"
    );
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    expect(agentReads).not.toHaveBeenCalled();
  });

  it("preserves RSVP and agent-event reads for positive IDs", async () => {
    const c = caller();
    await expect(c.register({ eventId: 101 })).resolves.toEqual({
      alreadyRegistered: false,
    });
    await expect(c.unregister({ eventId: 101 })).resolves.toEqual({
      success: true,
    });
    expect(mocks.registerForEvent).toHaveBeenCalledWith(101, 11);
    expect(mocks.unregisterFromEvent).toHaveBeenCalledWith(101, 11);
    await c.listAgentEvents({
      from: createInput().startDate,
      to: createInput().endDate,
    });
    expect(mocks.getAgentCalendarEvents).toHaveBeenCalledWith(
      createInput().startDate,
      createInput().endDate,
      11
    );
  });

  it("leaves calendar list semantics and legacy holiday rows untouched", async () => {
    stored = event("holiday");
    const range = { from: createInput().startDate, to: createInput().endDate };
    await expect(caller().list(range)).resolves.toEqual([stored]);
    expect(mocks.getCalendarEvents).toHaveBeenCalledWith(range.from, range.to);
    noSideEffects();
  });

  it.each([
    "create",
    "update",
    "delete",
    "cancelAndNotify",
    "register",
    "unregister",
  ] as const)(
    "denies anonymous %s before database or side effects",
    async name => {
      const input =
        name === "create"
          ? createInput()
          : name === "register" || name === "unregister"
            ? { eventId: 101 }
            : { id: 101 };
      await expect(
        (caller(null)[name] as (value: any) => Promise<unknown>)(input)
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(mocks.getDb).not.toHaveBeenCalled();
      noSideEffects();
    }
  );
});

// Like the existing admin-task-identity test, execute the actual central DB
// function source with only its SQL dependencies replaced. This supplements,
// rather than substitutes for, the mounted real appRouter tests above.
function centralCalendarWrite(
  name: "createCalendarEvent" | "updateCalendarEvent" | "deleteCalendarEvent",
  env: Record<string, unknown>
) {
  const source = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
  const start = source.indexOf(`export async function ${name}(`);
  const end = source.indexOf("\nexport async function ", start + 1);
  const declaration = source
    .slice(start, end)
    .replace("export async function", "async function");
  const js = ts.transpileModule(`${declaration}\nreturn ${name};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const dependencies = {
    calendarEvents,
    eq,
    and,
    not,
    TRPCError,
    assertCalendarNonHoliday,
    calendarWriteId,
    ...env,
  };
  return new Function(...Object.keys(dependencies), js)(
    ...Object.values(dependencies)
  );
}
function calendarStorage(type = "event", affectedRows?: number) {
  let row: ReturnType<typeof event> | undefined = event(type);
  const queries: ReturnType<typeof dialect.sqlToQuery>[] = [];
  const commits = vi.fn();
  const matches = (where: SQL) => {
    const query = dialect.sqlToQuery(where);
    queries.push(query);
    expect(query.params).toEqual([101, "holiday"]);
    expect(query.sql).toContain("`calendar_events`.`id` = ?");
    expect(query.sql).toContain("`calendar_events`.`type` = ?");
    return (
      row?.id === 101 &&
      (query.sql.includes("not ")
        ? row.type !== "holiday"
        : row.type === "holiday")
    );
  };
  const db = {
    insert: vi.fn(() => ({
      values: vi.fn(async (values: unknown) => {
        commits("insert", values);
        return [{ insertId: 102 }];
      }),
    })),
    update: vi.fn(() => ({
      set: (values: Record<string, unknown>) => ({
        where: vi.fn(async (where: SQL) => {
          const allowed = matches(where);
          if (allowed) {
            commits("update", values);
            row = { ...row!, ...values };
          }
          return [{ affectedRows: affectedRows ?? (allowed ? 1 : 0) }];
        }),
      }),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(async (where: SQL) => {
        const allowed = matches(where);
        if (allowed) {
          commits("delete");
          row = undefined;
        }
        return [{ affectedRows: allowed ? 1 : 0 }];
      }),
    })),
  };
  const getDb = vi.fn(async () => db);
  const getCalendarEventById = vi.fn(async () => row);
  return { db, commits, queries, getDb, getCalendarEventById, row: () => row };
}

describe("actual central calendar write guards and read/change races", () => {
  it("rejects incoming holiday creation even below the router before DB access", async () => {
    const storage = calendarStorage();
    const create = centralCalendarWrite("createCalendarEvent", storage);
    await expect(
      create({ ...createInput(), allDay: true, createdById: 47 })
    ).rejects.toMatchObject(deniedLeave);
    expect(storage.getDb).not.toHaveBeenCalled();
    expect(storage.commits).not.toHaveBeenCalled();
  });

  it.each(["event", "task", "rota"])(
    "preserves central nonholiday %s creation",
    async type => {
      const storage = calendarStorage();
      const create = centralCalendarWrite("createCalendarEvent", storage);
      await expect(
        create({ ...createInput("event"), type, allDay: true, createdById: 11 })
      ).resolves.toEqual({ insertId: 102 });
      expect(storage.commits).toHaveBeenCalledWith(
        "insert",
        expect.objectContaining({ type, createdById: 11 })
      );
    }
  );

  it("rejects incoming holiday updates below the router without a DB call", async () => {
    const storage = calendarStorage();
    const update = centralCalendarWrite("updateCalendarEvent", storage);
    await expect(update(101, { type: "holiday" })).rejects.toMatchObject(
      deniedLeave
    );
    expect(storage.getDb).not.toHaveBeenCalled();
    expect(storage.commits).not.toHaveBeenCalled();
  });

  it.each([{}, { type: "event" }, { type: "task" }, { type: "rota" }])(
    "atomically prevents legacy updates after a router read/change race: %j",
    async data => {
      const storage = calendarStorage("holiday");
      const update = centralCalendarWrite("updateCalendarEvent", storage);
      await expect(
        update(101, { title: "Changed", ...data })
      ).rejects.toMatchObject(deniedLeave);
      expect(storage.queries).toHaveLength(1);
      expect(storage.queries[0].sql).toContain("not ");
      expect(storage.commits).not.toHaveBeenCalled();
      expect(storage.row()?.type).toBe("holiday");
    }
  );

  it("preserves central nonholiday updates and legitimate no-op updates", async () => {
    for (const affectedRows of [0, 1]) {
      const storage = calendarStorage("task", affectedRows);
      const update = centralCalendarWrite("updateCalendarEvent", storage);
      await expect(
        update(101, { title: "Changed", type: "rota" })
      ).resolves.toBeUndefined();
      expect(storage.row()).toMatchObject({ title: "Changed", type: "rota" });
      expect(storage.commits).toHaveBeenCalledTimes(1);
    }
  });

  it("does not delete a holiday after an ordinary-event router read/change race", async () => {
    const storage = calendarStorage("holiday");
    const remove = centralCalendarWrite("deleteCalendarEvent", storage);
    await expect(remove(101)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(storage.commits).not.toHaveBeenCalled();
    expect(storage.row()?.type).toBe("holiday");
  });

  it("atomically restricts authorized legacy cleanup to holiday rows", async () => {
    const storage = calendarStorage("event");
    const remove = centralCalendarWrite("deleteCalendarEvent", storage);
    await expect(
      remove(101, { allowLegacyHoliday: true })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(storage.commits).not.toHaveBeenCalled();
    expect(storage.row()?.type).toBe("event");
  });

  it.each(["event", "task", "rota", "holiday"])(
    "preserves central %s deletion with the appropriate policy",
    async type => {
      const storage = calendarStorage(type);
      const remove = centralCalendarWrite("deleteCalendarEvent", storage);
      await expect(
        remove(
          101,
          type === "holiday" ? { allowLegacyHoliday: true } : undefined
        )
      ).resolves.toBeUndefined();
      expect(storage.commits).toHaveBeenCalledWith("delete");
      expect(storage.row()).toBeUndefined();
    }
  );

  it.each([0, -101, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects central update/delete invalid IDs %s before DB access",
    async id => {
      const storage = calendarStorage();
      for (const name of [
        "updateCalendarEvent",
        "deleteCalendarEvent",
      ] as const) {
        const write = centralCalendarWrite(name, storage);
        await expect(
          write(
            id,
            name === "updateCalendarEvent" ? { title: "Changed" } : undefined
          )
        ).rejects.toThrow();
      }
      expect(storage.getDb).not.toHaveBeenCalled();
      expect(storage.commits).not.toHaveBeenCalled();
    }
  );
});
