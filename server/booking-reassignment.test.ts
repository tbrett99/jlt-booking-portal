import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableColumns, getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as schema from "../drizzle/schema";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
// Import the real service AND its real eligibleBusinessBookingAccount helper.
// No app router, email, payment provider, network, or live database is imported.
import {
  getBookingReassignmentHistory,
  reassignBookingAgent,
  searchBookingReassignmentAgents,
} from "./booking-reassignment";

const dialect = new MySqlDialect();
type Row = Record<string, any>;
type Read = {
  table: string;
  sql: string;
  params: any[];
  fields: string[];
  limit: number;
  lock?: string;
  order: string[];
};
const childTables = [
  schema.amendments,
  schema.cancellations,
  schema.refunds,
  schema.flightRequests,
];
const financialTables = [
  schema.commissionClaims,
  schema.reimbursementItems,
  schema.remittanceLines,
  schema.fnfVoucherUses,
];
const actor = { id: 7, role: "admin", name: "Stale session name" };
const input = {
  bookingId: 44,
  newAgentId: 11,
  expectedAgentId: 10,
  reason: "Correct allocation",
};
const date = new Date("2026-12-01T10:00:00.000Z");

/** Small, fail-closed adapter: actual MySQL-compiled WHERE predicates determine
 * matched rows. Projections/order/limits are honored; transaction errors restore
 * every table, not merely the booking. Unsupported SQL fails rather than passing.
 * This models service behavior, not InnoDB concurrency or native driver behavior. */
function fakeDb(initial: Record<string, Row[]>) {
  const tables = structuredClone(initial);
  const reads: Read[] = [];
  const writes: Array<{
    table: string;
    operation: string;
    values: Row;
    sql?: string;
    params?: any[];
  }> = [];
  const attempts: typeof writes = [];
  const transactions: any[] = [];
  let active = false;
  const controls: {
    casZero: boolean;
    failInsert?: string;
    onRead?: (read: Read) => void;
    afterInsert?: (table: string) => void;
  } = { casZero: false };
  const compile = (condition: any) =>
    condition ? dialect.sqlToQuery(condition) : { sql: "", params: [] };
  function strip(text: string): string {
    text = text.trim();
    while (text.startsWith("(") && text.endsWith(")")) {
      let depth = 0,
        closesEarly = false;
      for (let i = 0; i < text.length - 1; i++) {
        if (text[i] === "(") depth++;
        if (text[i] === ")") depth--;
        if (depth === 0) {
          closesEarly = true;
          break;
        }
      }
      if (closesEarly) break;
      text = text.slice(1, -1).trim();
    }
    return text;
  }
  function split(text: string, operator: string): string[] {
    let depth = 0,
      quoted = false,
      start = 0;
    const parts: string[] = [];
    const token = ` ${operator} `;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "'") quoted = !quoted;
      if (quoted) continue;
      if (text[i] === "(") depth++;
      if (text[i] === ")") depth--;
      if (
        depth === 0 &&
        text.slice(i, i + token.length).toUpperCase() === token
      ) {
        parts.push(text.slice(start, i));
        start = i + token.length;
        i = start - 1;
      }
    }
    return [...parts, text.slice(start)];
  }
  function scalar(
    text: string,
    bindings: Record<string, Row>,
    params: any[]
  ): any {
    text = strip(text);
    const parameter = /^__p(\d+)__$/.exec(text);
    if (parameter) return params[Number(parameter[1])];
    const column = /^(\w+)\.(\w+)$/.exec(text);
    if (column) return bindings[column[1]]?.[column[2]];
    if (/^\d+$/.test(text)) return Number(text);
    if (/^'.*'$/.test(text)) return text.slice(1, -1);
    throw new Error(`Unsupported fake scalar: ${text}`);
  }
  function expression(
    raw: string,
    bindings: Record<string, Row>,
    params: any[]
  ): boolean {
    const text = strip(raw);
    if (!text) return true;
    const ors = split(text, "OR");
    if (ors.length > 1)
      return ors.some(part => expression(part, bindings, params));
    const ands = split(text, "AND");
    if (ands.length > 1)
      return ands.every(part => expression(part, bindings, params));
    const exists = /^(NOT )?EXISTS \(SELECT 1 FROM (\w+) WHERE (.+)\)$/i.exec(
      text
    );
    if (exists) {
      const found = (tables[exists[2]] ?? []).some(row =>
        expression(exists[3], { ...bindings, [exists[2]]: row }, params)
      );
      return exists[1] ? !found : found;
    }
    const count = /^\(SELECT COUNT\(\*\) FROM (\w+) WHERE (.+)\) = 1$/i.exec(
      text
    );
    if (count)
      return (
        (tables[count[1]] ?? []).filter(row =>
          expression(count[2], { ...bindings, [count[1]]: row }, params)
        ).length === 1
      );
    const like = /^([\w.]+) LIKE (__p\d+__) ESCAPE '!'$/i.exec(text);
    if (like) {
      const pattern = String(scalar(like[2], bindings, params));
      let regex = "^";
      for (let i = 0; i < pattern.length; i++) {
        let char = pattern[i];
        const escaped = char === "!";
        if (escaped) char = pattern[++i];
        regex +=
          !escaped && char === "%"
            ? ".*"
            : !escaped && char === "_"
              ? "."
              : char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }
      return new RegExp(`${regex}$`, "i").test(
        String(scalar(like[1], bindings, params) ?? "")
      );
    }
    const equal = /^([\w.]+) = (.+)$/.exec(text);
    if (equal) {
      const a = scalar(equal[1], bindings, params),
        b = scalar(equal[2], bindings, params);
      if (a == null || b == null) return false;
      return (
        (typeof a === "boolean" ? Number(a) : a) ===
        (typeof b === "boolean" ? Number(b) : b)
      );
    }
    throw new Error(`Unsupported fake predicate: ${text}`);
  }
  function matches(condition: any, name: string, row: Row) {
    const q = compile(condition);
    let index = 0;
    const sql = q.sql.replace(/`/g, "").replace(/\?/g, () => `__p${index++}__`);
    return expression(sql, { [name]: row }, q.params);
  }
  function project(fields: Row | undefined, row: Row): Row {
    if (!fields) return structuredClone(row);
    return Object.fromEntries(
      Object.entries(fields).map(([key, value]) => {
        if (value?.table && typeof value.name === "string")
          return [key, row[value.name]];
        const sql = compile(value).sql;
        const path = /'\$\.(previousAgentId|newAgentId|reason)'/.exec(sql);
        if (!path) throw new Error(`Unsupported fake projection: ${sql}`);
        const result = row.metadata?.[path[1]];
        return [
          key,
          path[1] === "reason"
            ? result
            : result == null
              ? null
              : Number(result),
        ];
      })
    );
  }
  const db: any = {
    select(fields?: Row) {
      let table = "",
        condition: any,
        limit = Infinity,
        lock: string | undefined;
      let ordering: any[] = [];
      const query: any = {
        from(value: any) {
          table = getTableName(value);
          return query;
        },
        where(value: any) {
          condition = value;
          return query;
        },
        limit(value: number) {
          limit = value;
          return query;
        },
        orderBy(...values: any[]) {
          ordering = values;
          return query;
        },
        for(value: string) {
          if (!active || value !== "update")
            throw new Error("Lock outside transaction");
          lock = value;
          return query;
        },
        then(resolve: any, reject: any) {
          return Promise.resolve()
            .then(() => {
              if (!active) throw new Error("Read outside service transaction");
              const q = compile(condition);
              const read = {
                table,
                sql: q.sql,
                params: q.params,
                fields: Object.keys(fields ?? {}),
                limit,
                lock,
                order: ordering.map(value => compile(value).sql),
              };
              reads.push(read);
              controls.onRead?.(read);
              const rows = (tables[table] ?? []).filter(row =>
                matches(condition, table, row)
              );
              rows.sort((a, b) => {
                for (const order of read.order) {
                  const match = /`\w+`\.`(\w+)` (asc|desc)$/i.exec(order);
                  if (!match)
                    throw new Error(`Unsupported fake order: ${order}`);
                  const field = match[1],
                    direction = match[2].toLowerCase() === "desc" ? -1 : 1;
                  if (a[field] < b[field]) return -direction;
                  if (a[field] > b[field]) return direction;
                }
                return 0;
              });
              return rows.slice(0, limit).map(row => project(fields, row));
            })
            .then(resolve, reject);
        },
      };
      return query;
    },
    update(table: any) {
      const name = getTableName(table);
      return {
        set(values: Row) {
          return {
            async where(condition: any) {
              if (!active) throw new Error("Write outside transaction");
              const q = compile(condition);
              const write = {
                table: name,
                operation: "update",
                values: structuredClone(values),
                sql: q.sql,
                params: q.params,
              };
              attempts.push(write);
              if (name === "bookings" && controls.casZero)
                return [{ affectedRows: 0 }];
              const rows = (tables[name] ?? []).filter(row =>
                matches(condition, name, row)
              );
              rows.forEach(row => Object.assign(row, structuredClone(values)));
              writes.push(write);
              return [{ affectedRows: rows.length }];
            },
          };
        },
      };
    },
    insert(table: any) {
      const name = getTableName(table);
      return {
        async values(values: Row) {
          if (!active) throw new Error("Write outside transaction");
          const write = {
            table: name,
            operation: "insert",
            values: structuredClone(values),
          };
          attempts.push(write);
          const rows = (tables[name] ??= []);
          rows.push({
            id: Math.max(0, ...rows.map(row => row.id ?? 0)) + 1,
            ...structuredClone(values),
          });
          writes.push(write);
          controls.afterInsert?.(name);
          if (controls.failInsert === name)
            throw new Error("private driver diagnostic must not escape");
          return [{ affectedRows: 1 }];
        },
      };
    },
    async transaction(callback: any, options?: any) {
      if (active) throw new Error("Nested transaction");
      const snapshot = structuredClone(tables),
        start = writes.length;
      transactions.push(options);
      active = true;
      try {
        return await callback(db);
      } catch (error) {
        for (const name of Object.keys(tables)) delete tables[name];
        Object.assign(tables, snapshot);
        writes.splice(start);
        throw error;
      } finally {
        active = false;
      }
    },
  };
  return { db, tables, reads, writes, attempts, controls, transactions };
}

/** Populate every persisted field so the success assertion protects all fields,
 * including historical author/action IDs, consent snapshots, and financial data. */
function fullRow(table: any, overrides: Row): Row {
  const row = Object.fromEntries(
    Object.entries(getTableColumns(table)).map(
      ([key, column]: [string, any]) => [
        key,
        column.dataType === "date"
          ? date
          : column.dataType === "boolean"
            ? false
            : column.dataType === "number"
              ? 71
              : column.dataType === "json"
                ? { preserved: key }
                : `preserved ${key}`,
      ]
    )
  );
  return { ...row, ...overrides };
}
function fixture(): Record<string, Row[]> {
  const result: Record<string, Row[]> = {
    users: [
      fullRow(schema.users, {
        id: 7,
        name: "Fresh Administrator",
        role: "admin",
        isActive: true,
        portalStatus: "active",
      }),
      fullRow(schema.users, {
        id: 10,
        name: "Previous Owner",
        role: "agent",
        isActive: true,
        portalStatus: "active",
      }),
      fullRow(schema.users, {
        id: 11,
        name: "Target Owner",
        email: "target@example.test",
        role: "agent",
        isActive: true,
        portalStatus: "active",
      }),
    ],
    agent_crm_profiles: [
      { id: 1, userId: 10, agentStatus: "active" },
      { id: 2, userId: 11, agentStatus: "active" },
    ],
    agent_record_merges: [],
    business_staff_memberships: [],
    staff_role_assignments: [],
    bookings: [
      fullRow(schema.bookings, {
        id: 44,
        agentId: 10,
        currentStage: "In Progress",
        fnfVoucherUsed: false,
        commissionPreAuthorised: true,
        expectedCommission: "120.00",
        grossCost: "2000.00",
        commissionVat: "24.00",
      }),
      fullRow(schema.bookings, { id: 45, agentId: 10 }),
    ],
    notes: [
      fullRow(schema.notes, {
        id: 1,
        bookingId: 44,
        authorId: 10,
        content: "Existing shared conversation",
        isInternal: false,
      }),
    ],
    staff_work_events: [
      {
        id: 1,
        domain: "amendment",
        eventType: "actioned",
        bookingId: 44,
        actorId: 10,
        metadata: { original: "history" },
        occurredAt: date,
      },
    ],
    in_app_notifications: [
      { id: 1, userId: 10, bookingId: 45, message: "Existing notification" },
    ],
    payment_links: [
      fullRow(schema.paymentLinks, {
        id: 1,
        bookingId: 44,
        agentId: 10,
        amount: "300.00",
      }),
    ],
    pipeline_history: [
      fullRow(schema.pipelineHistory, { id: 1, bookingId: 44, movedById: 10 }),
    ],
    booking_documents: [
      fullRow(schema.bookingDocuments, {
        id: 1,
        bookingId: 44,
        uploadedById: 10,
      }),
    ],
    business_staff_booking_notes: [
      fullRow(schema.businessStaffBookingNotes, {
        id: 1,
        bookingId: 44,
        ownerUserId: 10,
        authorUserId: 91,
      }),
    ],
    flight_request_actions: [
      fullRow(schema.flightRequestActions, {
        id: 1,
        bookingId: 44,
        performedById: 10,
      }),
    ],
  };
  for (const table of childTables)
    result[getTableName(table)] = [
      fullRow(table, {
        id: 1,
        bookingId: 44,
        agentId: 10,
        status: "pending",
        priceIncreaseAcceptedBy: 10,
      }),
      fullRow(table, {
        id: 2,
        bookingId: 44,
        agentId: 10,
        status: "completed",
        priceIncreaseAcceptedBy: 10,
      }),
      fullRow(table, { id: 3, bookingId: 45, agentId: 10, status: "pending" }),
    ];
  for (const table of financialTables)
    result[getTableName(table)] = [
      { id: 99, bookingId: 45, agentId: 10, status: "closed" },
    ];
  return result;
}
let f: ReturnType<typeof fakeDb>;
function use(initial = fixture()) {
  f = fakeDb(initial);
  mocks.getDb.mockResolvedValue(f.db);
  return f;
}
async function unchanged(
  work: () => Promise<unknown>,
  code: string,
  message?: string
) {
  const before = structuredClone(f.tables);
  await expect(work()).rejects.toMatchObject({
    code,
    ...(message ? { message } : {}),
  });
  expect(f.tables).toEqual(before);
  expect(f.writes).toEqual([]);
}
const transfer = () => reassignBookingAgent(input, actor);

async function transferred(
  financialChanges: (expected: Record<string, Row[]>) => void = () => {}
) {
  const expected = structuredClone(f.tables);
  Object.assign(expected.bookings[0], {
    agentId: 11,
    commissionPreAuthorised: false,
  });
  for (const table of childTables)
    for (const row of expected[getTableName(table)])
      if (row.bookingId === 44) row.agentId = 11;
  financialChanges(expected);
  await expect(transfer()).resolves.toEqual({
    success: true,
    bookingId: 44,
    previousAgentId: 10,
    agentId: 11,
  });
  for (const table of ["staff_work_events", "notes", "in_app_notifications"])
    expected[table].push(f.tables[table].at(-1)!);
  expect(f.tables).toEqual(expected);
}

function addUnpaidFinance() {
  f.tables.commission_claims.push(
    fullRow(schema.commissionClaims, {
      id: 1,
      bookingId: 44,
      agentId: 10,
      status: "processing",
      agentPaymentReceivedAt: null,
      // Preparation is not settlement, and must be retained exactly.
      paidAt: date,
      remittanceLineId: 1,
    })
  );
  f.tables.remittance_lines.push(
    fullRow(schema.remittanceLines, {
      id: 1,
      bookingId: 44,
      agentId: 10,
      agentName: "Previous Owner",
      agentEmail: "previous@example.test",
      pushedToAgent: true,
      pushedAt: date,
      isMatched: true,
      processingClaimId: 1,
    })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  use();
});

describe("booking agent reassignment real service", () => {
  it("moves only booking/4 child ownership, clears old consent, and preserves every other field and shared history", async () => {
    const before = structuredClone(f.tables);
    await expect(
      reassignBookingAgent(
        { ...input, reason: "  Correct allocation  " },
        actor
      )
    ).resolves.toEqual({
      success: true,
      bookingId: 44,
      previousAgentId: 10,
      agentId: 11,
    });
    const expected = structuredClone(before);
    Object.assign(expected.bookings[0], {
      agentId: 11,
      commissionPreAuthorised: false,
    });
    for (const table of childTables)
      for (const row of expected[getTableName(table)])
        if (row.bookingId === 44) row.agentId = 11;
    expected.staff_work_events.push(f.tables.staff_work_events.at(-1)!);
    expected.notes.push(f.tables.notes.at(-1)!);
    expected.in_app_notifications.push(f.tables.in_app_notifications.at(-1)!);
    expect(f.tables).toEqual(expected);
    expect(f.writes.map(write => [write.table, write.operation])).toEqual([
      ["bookings", "update"],
      ...childTables.map(table => [getTableName(table), "update"]),
      ["staff_work_events", "insert"],
      ["notes", "insert"],
      ["in_app_notifications", "insert"],
    ]);
    expect(f.writes[0]).toMatchObject({
      values: { agentId: 11, commissionPreAuthorised: false },
      params: [44, 10],
    });
    for (const write of f.writes.slice(1, 5))
      expect(write).toMatchObject({
        values: { agentId: 11 },
        params: [44, 10],
      });
    const event = f.tables.staff_work_events.at(-1)!;
    expect(event).toMatchObject({
      eventKey: expect.stringMatching(/^booking:44:agent_reassigned:/),
      domain: "booking",
      eventType: "agent_reassigned",
      requestId: 44,
      bookingId: 44,
      actorId: 7,
      actorName: "Fresh Administrator",
      actorRole: "admin",
      occurredAt: expect.any(Date),
      metadata: {
        previousAgentId: 10,
        newAgentId: 11,
        reason: "Correct allocation",
        unpaidCommissionClaimsTransferred: 0,
        remittanceLinesTransferred: 0,
        financialPolicy: "unpaid_commission_to_new_agent",
      },
    });
    expect(Object.keys(event.metadata).sort()).toEqual([
      "financialPolicy",
      "newAgentId",
      "previousAgentId",
      "reason",
      "remittanceLinesTransferred",
      "unpaidCommissionClaimsTransferred",
    ]);
    expect(f.tables.notes.at(-1)).toMatchObject({
      bookingId: 44,
      authorId: 7,
      isInternal: true,
      content:
        "[System] Booking agent reassigned from Previous Owner (#10) to Target Owner (#11) by Fresh Administrator (#7). Reason: Correct allocation. Previous owner's commission pre-authorisation cleared. Unpaid commission moves to the new agent (0 claims; 0 remittance lines transferred). Settled payments, reimbursement and voucher history unchanged. Financial amounts and payment fields unchanged.",
    });
    expect(f.tables.in_app_notifications.at(-1)).toMatchObject({
      userId: 11,
      bookingId: 44,
      message:
        "A booking has been assigned to you. Please review it in your booking workspace.",
      linkUrl: "/bookings/44",
    });
    expect(f.transactions).toEqual([{ isolationLevel: "serializable" }]);
    expect(
      f.reads.slice(0, 2).map(read => [read.table, read.params, read.lock])
    ).toEqual([
      ["users", [7], "update"],
      ["users", [11], "update"],
    ]);
    expect(f.reads[1].fields).toContain("email");
    for (const table of [
      "agent_crm_profiles",
      "agent_record_merges",
      "business_staff_memberships",
      "staff_role_assignments",
      "bookings",
      ...financialTables.map(getTableName),
      ...childTables.map(getTableName),
    ]) {
      expect(
        f.reads.some(read => read.table === table && read.lock === "update")
      ).toBe(true);
    }
    expect(
      f.reads.filter(read => read.table === "users" && read.params[0] === 7)
    ).toHaveLength(2);
  });

  it("locks administrator and target in ascending ID order, independent of actor position", async () => {
    f.tables.users[0].id = 70;
    await reassignBookingAgent(input, { ...actor, id: 70 });
    expect(f.reads.slice(0, 2).map(read => read.params)).toEqual([[11], [70]]);
  });

  it.each([
    ["stale expected owner", { ...input, expectedAgentId: 99 }, "CONFLICT"],
    ["same target", { ...input, newAgentId: 10 }, "BAD_REQUEST"],
    ["missing booking", { ...input, bookingId: 999 }, "NOT_FOUND"],
  ])("%s denies with no changes", async (_name, payload, code) => {
    await unchanged(
      () => reassignBookingAgent(payload as typeof input, actor),
      code as string
    );
  });

  it.each([
    "pending",
    "processing",
    "awaiting_payment",
    "top_up_required",
    "notice_hold",
    "rejected",
  ])(
    "unpaid claim %s and already-pushed remittance move payees only, preserving every amount, declaration, flag, reference, actor and timestamp",
    async status => {
      addUnpaidFinance();
      Object.assign(f.tables.commission_claims[0], {
        status: "paid",
        agentPaymentReceivedAt: date,
      });
      f.tables.commission_claims.at(-1)!.status = status;
      await transferred(expected => {
        expected.commission_claims.at(-1)!.agentId = 11;
        Object.assign(expected.remittance_lines.at(-1)!, {
          agentId: 11,
          agentName: "Target Owner",
          agentEmail: "target@example.test",
        });
      });
      const financialWrites = f.writes.filter(write =>
        ["commission_claims", "remittance_lines"].includes(write.table)
      );
      expect(financialWrites).toEqual([
        expect.objectContaining({
          table: "commission_claims",
          values: { agentId: 11, updatedAt: date },
          params: [1, 44],
        }),
        expect.objectContaining({
          table: "remittance_lines",
          values: {
            agentId: 11,
            agentName: "Target Owner",
            agentEmail: "target@example.test",
          },
          params: [44],
        }),
      ]);
      expect(f.tables.staff_work_events.at(-1)!.metadata).toEqual({
        previousAgentId: 10,
        newAgentId: 11,
        reason: "Correct allocation",
        unpaidCommissionClaimsTransferred: 1,
        remittanceLinesTransferred: 1,
        financialPolicy: "unpaid_commission_to_new_agent",
      });
      expect(f.tables.notes.at(-1)!.content).toContain(
        "Unpaid commission moves to the new agent (1 claims; 1 remittance lines transferred)"
      );
      for (const table of financialTables) {
        const read = f.reads.find(read => read.table === getTableName(table))!;
        expect(read.lock).toBe("update");
        expect(read.params).toEqual([44]);
        expect(read.sql).toBe(`\`${getTableName(table)}\`.\`bookingId\` = ?`);
      }
    }
  );

  it.each([
    ["paid", null],
    ["paid", date],
    ["pending", date],
    ["processing", date],
  ])(
    "settled claim status=%s receivedAt=%s preserves the entire original claim and all remittance payees",
    async (status, receivedAt) => {
      addUnpaidFinance();
      Object.assign(f.tables.commission_claims.at(-1)!, {
        status,
        agentPaymentReceivedAt: receivedAt,
      });
      await transferred();
      expect(
        f.writes.some(write =>
          financialTables.some(table => getTableName(table) === write.table)
        )
      ).toBe(false);
      expect(f.tables.staff_work_events.at(-1)!.metadata).toMatchObject({
        unpaidCommissionClaimsTransferred: 0,
        remittanceLinesTransferred: 0,
      });
    }
  );

  it.each([false, true])(
    "remittances without any claim transfer snapshots even when pushedToAgent=%s, preserving all financial and push fields",
    async pushedToAgent => {
      addUnpaidFinance();
      f.tables.commission_claims.pop();
      f.tables.remittance_lines.at(-1)!.pushedToAgent = pushedToAgent;
      f.tables.remittance_lines.push(
        fullRow(schema.remittanceLines, {
          id: 2,
          bookingId: 44,
          agentId: null,
          isMatched: false,
        })
      );
      await transferred(expected => {
        for (const row of expected.remittance_lines)
          if (row.bookingId === 44)
            Object.assign(row, {
              agentId: 11,
              agentName: "Target Owner",
              agentEmail: "target@example.test",
            });
      });
      expect(f.tables.staff_work_events.at(-1)!.metadata).toMatchObject({
        unpaidCommissionClaimsTransferred: 0,
        remittanceLinesTransferred: 2,
      });
    }
  );

  it("mixed booking claim rows transfer only unpaid claims, keep settled remittances, and never touch unrelated booking/agent rows", async () => {
    addUnpaidFinance();
    f.tables.commission_claims.push(
      fullRow(schema.commissionClaims, {
        id: 2,
        bookingId: 44,
        agentId: 99,
        status: "paid",
        agentPaymentReceivedAt: null,
      }),
      fullRow(schema.commissionClaims, {
        id: 3,
        bookingId: 45,
        agentId: 88,
        status: "pending",
        agentPaymentReceivedAt: null,
      })
    );
    await transferred(expected => {
      expected.commission_claims.find(row => row.id === 1)!.agentId = 11;
    });
    expect(f.tables.staff_work_events.at(-1)!.metadata).toMatchObject({
      unpaidCommissionClaimsTransferred: 1,
      remittanceLinesTransferred: 0,
    });
  });

  it.each([
    "pending",
    "awaiting_agent",
    "scheduled",
    "paid",
    "draft",
    "removed",
  ])(
    "reimbursement %s history never blocks and remains completely unchanged",
    async status => {
      f.tables.reimbursement_items.push(
        fullRow(schema.reimbursementItems, {
          id: 1,
          bookingId: 44,
          agentId: 10,
          status,
        })
      );
      await transferred();
      expect(
        f.writes.some(write => write.table === "reimbursement_items")
      ).toBe(false);
    }
  );

  it.each(["active", "removed"])(
    "voucher %s ledger never blocks and retains original allocation, agent, actors and timestamps",
    async status => {
      f.tables.fnf_voucher_uses.push(
        fullRow(schema.fnfVoucherUses, {
          id: 1,
          bookingId: 44,
          agentId: 10,
          removedAt: status === "removed" ? date : null,
        })
      );
      await transferred();
      expect(f.writes.some(write => write.table === "fnf_voucher_uses")).toBe(
        false
      );
    }
  );

  it.each([
    "Commission Claimed",
    "Commission Due for Payment",
    "Commission Paid",
  ])(
    "financial stage %s allows reassignment and is preserved without requiring financial rows",
    async stage => {
      f.tables.bookings[0].currentStage = stage;
      await transferred();
    }
  );
  it("voucher-used flag permits reassignment and is preserved", async () => {
    f.tables.bookings[0].fnfVoucherUsed = true;
    await transferred();
  });
  it.each(childTables.map(getTableName))(
    "inconsistent %s child ownership denies atomically",
    async table => {
      f.tables[table][1].agentId = 99;
      await unchanged(
        transfer,
        "BAD_REQUEST",
        "This booking has inconsistent request ownership. Resolve it before reassignment."
      );
    }
  );
  it("inactive former owner with no CRM profile and financial history is still correctable", async () => {
    addUnpaidFinance();
    Object.assign(f.tables.users[1], {
      isActive: false,
      portalStatus: "cancelled",
    });
    f.tables.agent_crm_profiles = f.tables.agent_crm_profiles.filter(
      row => row.userId !== 10
    );
    await transferred(expected => {
      expected.commission_claims.at(-1)!.agentId = 11;
      Object.assign(expected.remittance_lines.at(-1)!, {
        agentId: 11,
        agentName: "Target Owner",
        agentEmail: "target@example.test",
      });
    });
  });

  const invalidTargets: Array<
    [string, (tables: Record<string, Row[]>) => void]
  > = [
    [
      "missing account",
      tables => {
        tables.users = tables.users.filter(row => row.id !== 11);
      },
    ],
    [
      "inactive",
      tables => {
        tables.users[2].isActive = false;
      },
    ],
    [
      "onboarding",
      tables => {
        tables.users[2].portalStatus = "onboarding";
      },
    ],
    [
      "paused",
      tables => {
        tables.users[2].portalStatus = "paused";
      },
    ],
    [
      "admin",
      tables => {
        tables.users[2].role = "admin";
      },
    ],
    [
      "super admin",
      tables => {
        tables.users[2].role = "super_admin";
      },
    ],
    [
      "merged",
      tables => {
        tables.agent_record_merges.push({
          id: 1,
          sourceUserId: 11,
          targetUserId: 99,
        });
      },
    ],
    [
      "retained revoked business staff",
      tables => {
        tables.business_staff_memberships.push({
          id: 1,
          staffUserId: 11,
          ownerUserId: 10,
          status: "revoked",
        });
      },
    ],
    [
      "active business staff",
      tables => {
        tables.business_staff_memberships.push({
          id: 1,
          staffUserId: 11,
          ownerUserId: 10,
          status: "active",
        });
      },
    ],
    [
      "retained staff role",
      tables => {
        tables.staff_role_assignments.push({
          id: 1,
          userId: 11,
          revokedAt: date,
        });
      },
    ],
    [
      "profile missing",
      tables => {
        tables.agent_crm_profiles = tables.agent_crm_profiles.filter(
          row => row.userId !== 11
        );
      },
    ],
    [
      "profile inactive",
      tables => {
        tables.agent_crm_profiles[1].agentStatus = "inactive";
      },
    ],
    [
      "duplicate profiles",
      tables => {
        tables.agent_crm_profiles.push({
          id: 3,
          userId: 11,
          agentStatus: "active",
        });
      },
    ],
  ];
  it.each(invalidTargets)(
    "real locked eligibility blocks target: %s",
    async (_name, mutate) => {
      mutate(f.tables);
      await unchanged(
        transfer,
        "BAD_REQUEST",
        "Choose an active independent agent with an active CRM profile."
      );
    }
  );

  it.each([
    [
      "inactive",
      (tables: Record<string, Row[]>) => {
        tables.users[0].isActive = false;
      },
    ],
    [
      "fresh role no longer admin despite admin session",
      (tables: Record<string, Row[]>) => {
        tables.users[0].role = "agent";
      },
    ],
    [
      "missing",
      (tables: Record<string, Row[]>) => {
        tables.users = tables.users.filter(row => row.id !== 7);
      },
    ],
    [
      "merged",
      (tables: Record<string, Row[]>) => {
        tables.agent_record_merges.push({ id: 1, sourceUserId: 7 });
      },
    ],
  ] as const)(
    "fresh administrator %s denies even when session claims admin",
    async (_name, mutate) => {
      mutate(f.tables);
      await unchanged(transfer, "FORBIDDEN");
    }
  );
  it("fresh database super-admin is accepted and recorded instead of a stale session role/name", async () => {
    f.tables.users[0].role = "super_admin";
    await transfer();
    expect(f.tables.staff_work_events.at(-1)).toMatchObject({
      actorRole: "super_admin",
      actorName: "Fresh Administrator",
    });
  });
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN])(
    "invalid actor ID %s denies",
    async id => {
      await unchanged(
        () => reassignBookingAgent(input, { ...actor, id }),
        "FORBIDDEN"
      );
    }
  );

  it.each(["staff_work_events", "notes", "in_app_notifications"])(
    "%s insert failure rolls back booking, every child, unpaid claim/remittance changes and all earlier side effects",
    async table => {
      addUnpaidFinance();
      f.controls.failInsert = table;
      await unchanged(
        transfer,
        "INTERNAL_SERVER_ERROR",
        "Booking reassignment is temporarily unavailable. No booking was changed."
      );
      expect(f.attempts.some(write => write.table === "bookings")).toBe(true);
      expect(
        f.attempts.some(
          write => write.table === table && write.operation === "insert"
        )
      ).toBe(true);
      for (const financial of ["commission_claims", "remittance_lines"])
        expect(f.attempts.some(write => write.table === financial)).toBe(true);
    }
  );
  it("CAS affectedRows=0 is a conflict and leaves unpaid finance, all rows and histories unchanged", async () => {
    addUnpaidFinance();
    f.controls.casZero = true;
    await unchanged(transfer, "CONFLICT");
    expect(f.attempts).toHaveLength(1);
    expect(f.attempts[0]).toMatchObject({
      table: "bookings",
      params: [44, 10],
    });
  });
  it.each(["inactive", "demoted", "merged"])(
    "fresh post-write admin %s revocation rolls back completed ownership and financial writes",
    async state => {
      addUnpaidFinance();
      f.controls.afterInsert = table => {
        if (table !== "in_app_notifications") return;
        if (state === "inactive") f.tables.users[0].isActive = false;
        if (state === "demoted") f.tables.users[0].role = "agent";
        if (state === "merged")
          f.tables.agent_record_merges.push({ id: 1, sourceUserId: 7 });
      };
      await unchanged(transfer, "FORBIDDEN");
      expect(f.attempts).toHaveLength(10);
      for (const financial of ["commission_claims", "remittance_lines"])
        expect(f.attempts.some(write => write.table === financial)).toBe(true);
    }
  );
  it.each([
    { ...input, bookingId: 0 },
    { ...input, bookingId: 1.5 },
    { ...input, newAgentId: Infinity },
    { ...input, expectedAgentId: -1 },
    { ...input, reason: "  " },
    { ...input, reason: "ab" },
    { ...input, reason: "x".repeat(501) },
    { ...input, overrideFinancialHistory: true },
    { ...input, actorId: 99 },
    { ...input, newAgentId: Number.MAX_SAFE_INTEGER + 1 },
  ])(
    "strict transfer schema rejects invalid/override input %# before accessing storage",
    async payload => {
      await unchanged(
        () => reassignBookingAgent(payload as typeof input, actor),
        "BAD_REQUEST"
      );
      expect(mocks.getDb).not.toHaveBeenCalled();
    }
  );
  it("missing database fails closed", async () => {
    mocks.getDb.mockResolvedValue(null);
    await unchanged(
      transfer,
      "INTERNAL_SERVER_ERROR",
      "Booking reassignment is temporarily unavailable. No booking was changed."
    );
  });
});

function addAgent(id: number, name: string, email = `agent${id}@example.test`) {
  f.tables.users.push({
    id,
    name,
    email,
    role: "agent",
    isActive: true,
    portalStatus: "active",
    password: "not projected",
  });
  f.tables.agent_crm_profiles.push({
    id: id + 100,
    userId: id,
    agentStatus: "active",
  });
}

describe("bounded independent-agent reassignment lookup", () => {
  it("queries at most 21, returns 20 safe projected rows, and computes hasMore", async () => {
    for (let id = 100; id < 125; id++)
      addAgent(id, `Synthetic ${String(id).padStart(3, "0")}`);
    const result = await searchBookingReassignmentAgents(
      { query: " Synthetic " },
      actor
    );
    expect(result.hasMore).toBe(true);
    expect(result.agents).toHaveLength(20);
    expect(result.agents[0]).toEqual({
      id: 100,
      name: "Synthetic 100",
      email: "agent100@example.test",
    });
    expect(result.agents.at(-1)?.id).toBe(119);
    for (const row of result.agents)
      expect(Object.keys(row).sort()).toEqual(["email", "id", "name"]);
    const lookup = f.reads.find(
      read => read.table === "users" && read.limit === 21
    )!;
    expect(lookup.fields.sort()).toEqual(["email", "id", "name"]);
    expect(lookup.order).toEqual(["`users`.`name` asc", "`users`.`id` asc"]);
    expect(
      f.reads.filter(read => read.table === "users" && read.params[0] === 7)
    ).toHaveLength(2);
    expect(f.writes).toEqual([]);
  });
  it("20 exact results have hasMore=false and null names fall back to Agent #id", async () => {
    for (let id = 100; id < 120; id++) addAgent(id, `Exact ${id}`);
    expect(
      (await searchBookingReassignmentAgents({ query: "Exact" }, actor)).hasMore
    ).toBe(false);
    addAgent(130, null as unknown as string);
    const result = await searchBookingReassignmentAgents(
      { query: "agent130@" },
      actor
    );
    expect(result).toEqual({
      agents: [{ id: 130, name: "Agent #130", email: "agent130@example.test" }],
      hasMore: false,
    });
  });
  it("escapes %, _, and ! as literal characters in both name and email searches", async () => {
    addAgent(100, "Literal 50%_! match");
    addAgent(101, "Literal 50XX! match");
    addAgent(102, "Email-only match", "50%_!@example.test");
    const result = await searchBookingReassignmentAgents(
      { query: "50%_!" },
      actor
    );
    expect(result.agents.map(row => row.id).sort()).toEqual([100, 102]);
    const lookup = f.reads.find(read => read.limit === 21)!;
    expect(lookup.params.slice(-2)).toEqual(["%50!%!_!!%", "%50!%!_!!%"]);
    expect(lookup.sql.match(/ESCAPE '!'/g)).toHaveLength(2);
  });
  it("search eligibility uses every actual correlated scope filter, including retained/revoked identities", async () => {
    for (let id = 100; id < 111; id++) addAgent(id, `Scope ${id}`);
    f.tables.users.find(row => row.id === 101)!.role = "admin";
    f.tables.users.find(row => row.id === 102)!.isActive = false;
    f.tables.users.find(row => row.id === 103)!.portalStatus = "onboarding";
    f.tables.agent_crm_profiles = f.tables.agent_crm_profiles.filter(
      row => row.userId !== 104
    );
    f.tables.agent_crm_profiles.find(row => row.userId === 105)!.agentStatus =
      "inactive";
    f.tables.agent_crm_profiles.push({
      id: 999,
      userId: 106,
      agentStatus: "active",
    });
    f.tables.agent_record_merges.push({ id: 1, sourceUserId: 107 });
    f.tables.business_staff_memberships.push({
      id: 1,
      staffUserId: 108,
      status: "revoked",
    });
    f.tables.staff_role_assignments.push({
      id: 1,
      userId: 109,
      revokedAt: date,
    });
    f.tables.users.find(row => row.id === 110)!.role = "super_admin";
    expect(
      await searchBookingReassignmentAgents({ query: "Scope" }, actor)
    ).toEqual({
      agents: [{ id: 100, name: "Scope 100", email: "agent100@example.test" }],
      hasMore: false,
    });
  });
  it.each([
    { query: "" },
    { query: "  " },
    { query: "x" },
    { query: "x".repeat(101) },
    { query: 3 },
    { query: "ok", includeStaff: true },
    { query: "ok", limit: 1000 },
    {},
  ])("strict query rejects malformed/expanded input %#", async payload => {
    await unchanged(
      () =>
        searchBookingReassignmentAgents(payload as { query: string }, actor),
      "BAD_REQUEST"
    );
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});

describe("reassignment history fixed scope and fresh administrator boundaries", () => {
  it("filters booking/domain/type, orders newest first, caps 50, and never exposes arbitrary metadata", async () => {
    const event = (id: number, extra = {}) => ({
      id,
      domain: "booking",
      eventType: "agent_reassigned",
      bookingId: 44,
      actorId: 7,
      actorRole: "admin",
      actorName: "Recorded Admin",
      occurredAt: date,
      metadata: {
        previousAgentId: 10,
        newAgentId: 11,
        reason: `Reason ${id}`,
        secret: "never returned",
        bankDetails: "never returned",
      },
      ...extra,
    });
    f.tables.staff_work_events = Array.from({ length: 55 }, (_, index) =>
      event(index + 1)
    );
    f.tables.staff_work_events.push(
      event(100, { bookingId: 45 }),
      event(101, { domain: "refund" }),
      event(102, { eventType: "actioned" })
    );
    const result = await getBookingReassignmentHistory(44, actor);
    expect(result).toHaveLength(50);
    expect(result[0].id).toBe(55);
    expect(result.at(-1)?.id).toBe(6);
    expect(result[0]).toEqual({
      id: 55,
      bookingId: 44,
      actorId: 7,
      actorRole: "admin",
      actorName: "Recorded Admin",
      occurredAt: date,
      previousAgentId: 10,
      newAgentId: 11,
      reason: "Reason 55",
    });
    for (const row of result)
      expect(Object.keys(row).sort()).toEqual([
        "actorId",
        "actorName",
        "actorRole",
        "bookingId",
        "id",
        "newAgentId",
        "occurredAt",
        "previousAgentId",
        "reason",
      ]);
    const read = f.reads.find(read => read.table === "staff_work_events")!;
    expect(read.params).toEqual(["booking", "agent_reassigned", 44]);
    expect(read.limit).toBe(50);
    expect(read.order).toEqual([
      "`staff_work_events`.`occurredAt` desc",
      "`staff_work_events`.`id` desc",
    ]);
    expect(f.writes).toEqual([]);
  });
  it("returns empty history without fabricating owner changes", async () => {
    expect(await getBookingReassignmentHistory(44, actor)).toEqual([]);
  });
  const readers = [
    [
      "search",
      () => searchBookingReassignmentAgents({ query: "Target" }, actor),
      "users",
    ],
    [
      "history",
      () => getBookingReassignmentHistory(44, actor),
      "staff_work_events",
    ],
  ] as const;
  it.each(readers)(
    "%s requires fresh active admin before reading data",
    async (_name, work, dataTable) => {
      f.tables.users[0].isActive = false;
      await unchanged(work, "FORBIDDEN");
      expect(
        f.reads.some(read =>
          dataTable === "users" ? read.limit === 21 : read.table === dataTable
        )
      ).toBe(false);
    }
  );
  it.each(readers)(
    "%s rechecks admin after data read and withholds results upon revocation",
    async (_name, work, dataTable) => {
      let checked = 0;
      f.controls.onRead = read => {
        if (read.table === "users" && read.params[0] === 7 && ++checked === 2)
          f.tables.users[0].isActive = false;
      };
      await unchanged(work, "FORBIDDEN");
      expect(checked).toBe(2);
      expect(
        f.reads.some(read =>
          dataTable === "users" ? read.limit === 21 : read.table === dataTable
        )
      ).toBe(true);
    }
  );
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "history validates booking ID %s before storage access",
    async bookingId => {
      await unchanged(
        () => getBookingReassignmentHistory(bookingId, actor),
        "BAD_REQUEST"
      );
      expect(mocks.getDb).not.toHaveBeenCalled();
    }
  );
});
