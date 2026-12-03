import { readFileSync } from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  reconcile: vi.fn(),
  settle: vi.fn(),
  ignore: vi.fn(),
  update: vi.fn(),
  role: "admin" as string | undefined,
  reads: [] as unknown[][],
  health: {
    enabled: false,
    activatedAt: null,
    controlPresent: true,
    feePolicyApproved: false,
    feeAmountPence: 2500,
    feeCollectionMode: "staff_approval",
    stale: true,
    lastError: null,
    pendingEvents: undefined as number | undefined,
    failedEvents: undefined as number | undefined,
    recoveryState: undefined as
      | "waiting"
      | "in_progress"
      | "review_required"
      | "complete"
      | undefined,
    lastSuccessAt: null as Date | null,
    lastEventSyncAt: null as Date | null,
  },
}));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./membership-payment-sync", () => ({
  reconcileMembershipPayments: mocks.reconcile,
}));
vi.mock("./membership-payment-service", () => ({
  recordManualMembershipSettlement: mocks.settle,
  ignoreMembershipPayment: mocks.ignore,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mocks.role ? { role: mocks.role } : null }),
}));
vi.mock("@/lib/trpc", () => {
  const query = (data: unknown) => ({
    data,
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  });
  const node = (path = ""): unknown =>
    new Proxy(
      {},
      {
        get: (_target, key: string) => {
          if (key === "useUtils") return () => node();
          if (key === "invalidate") return vi.fn().mockResolvedValue(undefined);
          if (key === "useMutation")
            return () => ({
              mutate: vi.fn(),
              reset: vi.fn(),
              isPending: false,
              error: null,
            });
          if (key === "useQuery")
            return () =>
              path === "membershipPayments.overview"
                ? query({
                    health: mocks.health,
                    counts: {},
                    readAt: new Date("2026-10-01T00:00:00Z"),
                  })
                : query({ items: [], total: 0, page: 1, totalPages: 1 });
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
  return { trpc: node() };
});
import { router } from "./_core/trpc";
import { membershipPaymentControlProcedures } from "./membership-payment-control-procedures";
import MembershipPaymentIssues, {
  automationConfirmation,
  canIgnoreOutstandingPayment,
  canRecordFeeSettlement,
  canRecordPaymentSettlement,
  feePolicyAmountPence,
  reconciliationMessage,
} from "../client/src/pages/crm/MembershipPaymentIssues";

const source = readFileSync(
  new URL(
    "../client/src/pages/crm/MembershipPaymentIssues.tsx",
    import.meta.url
  ),
  "utf8"
).replace(/\s+/g, " ");
const controls = router(membershipPaymentControlProcedures);
function caller(role: string | null = "admin") {
  return controls.createCaller({
    user: role ? { id: 7, role } : null,
    req: {},
    res: {},
  } as unknown as TrpcContext);
}
function currentState(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    enabled: false,
    activatedAt: null,
    lastSuccessAt: new Date(),
    lastEventSyncAt: new Date(),
    lastError: null,
    ...overrides,
  };
}
const receipt = {
  userId: 42,
  paymentId: "PM_EXACT",
  amountPence: 12345,
  reference: "BANK-123",
  notes: "Verified cleared bank transfer",
  settledAt: "2026-10-01T10:00:00.000Z",
  confirmation: "RECORD PAYMENT RECEIVED" as const,
};
const feeReceipt = {
  feeId: 9,
  reference: "BANK-FEE",
  notes: "Verified fee transfer",
  confirmation: "RECORD FEE RECEIVED" as const,
};
const ignorePayment = {
  userId: 42,
  paymentId: "PM_EXACT",
  amountPence: 12345,
  reason: "Approved exception for this exact outstanding payment",
  confirmation: "IGNORE OUTSTANDING PAYMENT" as const,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("React", React);
  mocks.role = "admin";
  mocks.health.lastError = null;
  mocks.health.pendingEvents = undefined;
  mocks.health.failedEvents = undefined;
  mocks.health.recoveryState = undefined;
  mocks.health.lastSuccessAt = null;
  mocks.health.lastEventSyncAt = null;
  mocks.reads = [];
  const db = {
    select: vi.fn(() => ({
      from: () => ({
        where: () => {
          const rows = mocks.reads.shift() ?? [];
          return Object.assign(Promise.resolve(rows), {
            for: () => Promise.resolve(rows),
          });
        },
      }),
    })),
    update: mocks.update,
    transaction: async (work: (tx: unknown) => unknown) => work(db),
  };
  mocks.update.mockImplementation(() => ({
    set: () => ({ where: () => Promise.resolve([{ affectedRows: 1 }]) }),
  }));
  mocks.getDb.mockResolvedValue(db);
  mocks.reconcile.mockResolvedValue({
    skipped: "another reconciliation is running",
  });
  mocks.settle.mockResolvedValue({
    settlement: { id: 1 },
    account: { outstandingCount: 0 },
  });
  mocks.ignore.mockResolvedValue({
    ignored: true,
    account: { outstandingCount: 0 },
  });
});

describe("payment controls UI safety", () => {
  it.each(["admin", "super_admin"])(
    "allows %s only known positive whole GBP outstanding payments",
    role => {
      expect(
        canRecordPaymentSettlement(role, {
          status: "outstanding",
          amountPence: 12345,
          currency: "GBP",
        })
      ).toBe(true);
      for (const status of [
        "paid",
        "pending",
        "settled",
        "ignored",
        "failed",
        "review",
        "cancelled",
      ])
        expect(
          canRecordPaymentSettlement(role, {
            status,
            amountPence: 12345,
            currency: "GBP",
          })
        ).toBe(false);
      for (const amountPence of [null, 0, -1, 1.5, Number.NaN])
        expect(
          canRecordPaymentSettlement(role, {
            status: "outstanding",
            amountPence,
            currency: "GBP",
          })
        ).toBe(false);
      for (const currency of [null, "EUR", "USD", "gbp"])
        expect(
          canRecordPaymentSettlement(role, {
            status: "outstanding",
            amountPence: 12345,
            currency,
          })
        ).toBe(false);
    }
  );

  it.each([undefined, "agent", "finance", "support"])(
    "does not expose receipt actions to %s",
    role => {
      expect(
        canRecordPaymentSettlement(role, {
          status: "outstanding",
          amountPence: 100,
          currency: "GBP",
        })
      ).toBe(false);
      expect(
        canIgnoreOutstandingPayment(role, {
          status: "outstanding",
          amountPence: 100,
          currency: "GBP",
        })
      ).toBe(false);
      expect(canRecordFeeSettlement(role, "assessed")).toBe(false);
    }
  );

  it("restricts fee receipt actions to assessed only, never review/failed/pending/paid", () => {
    expect(canRecordFeeSettlement("admin", "assessed")).toBe(true);
    expect(canRecordFeeSettlement("super_admin", "assessed")).toBe(true);
    for (const status of [
      "review",
      "failed",
      "collection_pending",
      "paid",
      "waived",
      "pending",
    ])
      expect(canRecordFeeSettlement("admin", status)).toBe(false);
    expect(source).toContain("canRecordFeeSettlement(user?.role, fee.status)");
    expect(source).toMatch(
      /canRecordPaymentSettlement\(\s*user\?\.role,\s*payment\s*\)/
    );
    expect(source).toMatch(
      /canIgnoreOutstandingPayment\(\s*user\?\.role,\s*payment\s*\)/
    );
  });

  it.each(["admin", "super_admin"])(
    "allows %s to ignore only known whole outstanding payments, including non-GBP obligations",
    role => {
      const payment = {
        status: "outstanding",
        amountPence: 12345,
        currency: "GBP",
      };
      for (const currency of ["GBP", "EUR", "USD"])
        expect(
          canIgnoreOutstandingPayment(role, { ...payment, currency })
        ).toBe(true);
      for (const status of [
        "paid",
        "pending",
        "settled",
        "ignored",
        "failed",
        "review",
        "cancelled",
      ])
        expect(canIgnoreOutstandingPayment(role, { ...payment, status })).toBe(
          false
        );
      for (const amountPence of [
        null,
        0,
        -1,
        1.5,
        Number.NaN,
        Number.MAX_SAFE_INTEGER + 1,
      ])
        expect(
          canIgnoreOutstandingPayment(role, { ...payment, amountPence })
        ).toBe(false);
      for (const currency of [null, "", "gbp", "UNKNOWN"])
        expect(
          canIgnoreOutstandingPayment(role, { ...payment, currency })
        ).toBe(false);
    }
  );

  it.each([
    ["", null],
    [" ", null],
    ["0", null],
    ["-1", null],
    ["1.001", null],
    ["1000.01", null],
    ["NaN", null],
    ["1e2", null],
    ["0.01", 1],
    ["19.99", 1999],
    ["1000", 100000],
    ["12.3", 1230],
  ] as const)(
    "validates explicit fee amount %j as %j pence",
    (value, expected) => {
      expect(feePolicyAmountPence(value)).toBe(expected);
    }
  );

  it("renders blank/unapproved policy and role-gates Super Admin controls", () => {
    const admin = renderToStaticMarkup(
      React.createElement(MembershipPaymentIssues)
    );
    expect(admin).toContain("Run provider reconciliation");
    expect(admin).toContain("Refresh view");
    expect(admin).toContain("Admin fee amount pending policy approval");
    expect(admin).not.toContain("£25");
    expect(admin).not.toContain("Enable future payment rules");
    expect(admin).not.toContain("Approve admin fee policy");
    mocks.role = "super_admin";
    const superAdmin = renderToStaticMarkup(
      React.createElement(MembershipPaymentIssues)
    );
    expect(superAdmin).toContain("Enable future payment rules");
    expect(superAdmin).toContain("Approve admin fee policy");
    mocks.role = "agent";
    const agent = renderToStaticMarkup(
      React.createElement(MembershipPaymentIssues)
    );
    expect(agent).toContain("restricted to authorised staff");
    expect(agent).not.toContain("Run provider reconciliation");
  });

  it.each([
    ["waiting", 12, 0, "Waiting for first reconciliation"],
    ["in_progress", 12, 0, "Recovery in progress"],
    ["review_required", 12, 2, "Review required"],
    ["complete", 0, 0, "Complete"],
  ] as const)(
    "renders %s recovery with pending and review counters, without enabling automation",
    (state, pending, failed, expected) => {
      mocks.role = "super_admin";
      mocks.health.recoveryState = state;
      mocks.health.pendingEvents = pending;
      mocks.health.failedEvents = failed;
      const markup = renderToStaticMarkup(
        React.createElement(MembershipPaymentIssues)
      );
      expect(markup).toContain('aria-label="Provider event recovery"');
      expect(markup).toContain(`>${expected}</span>`);
      expect(markup).toMatch(
        new RegExp(`Pending events</dt><dd[^>]*>${pending}</dd>`)
      );
      expect(markup).toMatch(
        new RegExp(`Events requiring review</dt><dd[^>]*>${failed}</dd>`)
      );
      expect(markup).toContain("Automation paused");
      expect(markup).toContain("Enable future payment rules");
      expect(markup).not.toContain("Pause payment rules");
      expect(markup).toContain("does not enable payment rules");
      expect(markup).not.toContain("cron failed");
    }
  );

  it("does not report completion when counters contradict a complete recovery state", () => {
    mocks.health.recoveryState = "complete";
    mocks.health.pendingEvents = 4;
    let markup = renderToStaticMarkup(
      React.createElement(MembershipPaymentIssues)
    );
    expect(markup).toContain(">Recovery in progress</span>");
    expect(markup).not.toContain(">Complete</span>");
    mocks.health.failedEvents = 1;
    markup = renderToStaticMarkup(React.createElement(MembershipPaymentIssues));
    expect(markup).toContain(">Review required</span>");
  });

  it("keeps missing recovery fields unknown and separates provider reads from completed ledger success", () => {
    let markup = renderToStaticMarkup(
      React.createElement(MembershipPaymentIssues)
    );
    expect(markup).toContain(">Waiting for first reconciliation</span>");
    expect(markup).toMatch(/Pending events<\/dt><dd[^>]*>Not recorded<\/dd>/);
    expect(markup).toMatch(
      /Events requiring review<\/dt><dd[^>]*>Not recorded<\/dd>/
    );
    mocks.health.lastSuccessAt = new Date("2026-09-01T10:00:00Z");
    mocks.health.lastEventSyncAt = new Date("2026-10-01T11:00:00Z");
    mocks.health.recoveryState = "in_progress";
    markup = renderToStaticMarkup(React.createElement(MembershipPaymentIssues));
    expect(markup).toContain(">Recovery in progress</span>");
    expect(markup).toContain("Last completed ledger reconciliation");
    expect(markup).toContain("Last provider event sync");
    for (const date of [
      mocks.health.lastSuccessAt,
      mocks.health.lastEventSyncAt,
    ])
      expect(markup).toContain(
        date.toLocaleString("en-GB", {
          dateStyle: "medium",
          timeStyle: "short",
        })
      );
    expect(markup).not.toContain("Last successful sync");
    expect(markup).toContain(
      "records provider reads, not completion of ledger recovery"
    );
    expect(markup).toContain(
      "Partial progress is not a healthy, complete ledger scan"
    );
  });

  it("requires typed confirmations and displays exact automation payload without silent enable", () => {
    expect(automationConfirmation(true)).toBe("ENABLE FUTURE PAYMENT RULES");
    expect(automationConfirmation(false)).toBe("PAUSE PAYMENT RULES");
    expect(source).toContain("confirmation !== expected");
    expect(source).toContain("{ enabled, confirmation: expected }");
    expect(source).toContain(
      "automation.mutate({ enabled, confirmation: automationConfirmation(enabled), })"
    );
    expect(source).toContain('const [feeAmount, setFeeAmount] = useState("")');
    expect(source).toContain("APPROVE ADMIN FEE POLICY");
    expect(source).toContain("healthy, complete current provider ledger scan");
    expect(source).toContain("Resume already activated future work");
    expect(source).not.toMatch(/useEffect|onMutate|\.setData\(/);
  });

  it("separates read refresh from reconciliation, invalidates appropriate financial/CRM queries", () => {
    expect(source).toContain("void overview.refetch()");
    expect(source).toContain("void issues.refetch()");
    expect(source).toContain("reconcile.mutate({})");
    for (const text of [
      "utils.membershipPayments.invalidate()",
      "utils.crm.agentCrm.invalidate()",
      "utils.gocardless.adminGetCurrentPaymentIssues.invalidate()",
      "utils.gocardless.adminGetPaymentEvents.invalidate()",
      "utils.gocardless.adminGetDdStatus.invalidate()",
      "utils.gocardless.adminGetPaymentSchedule.invalidate()",
    ])
      expect(source).toContain(text);
    expect(source).toContain("not provider last success");
    expect(source).not.toMatch(/\bfetch\(|axios|Collect now|Sync GoCardless/);
  });

  it("retains exact whole-payment receipt, bank verification warning, UTC audit and no access claim", () => {
    for (const text of [
      "Exact full amount",
      "Whole outstanding payment only",
      "Only record money actually received by bank transfer",
      "does not initiate a payment",
      "automatically reinstate membership",
      "paymentId: target.paymentId",
      "amountPence: target.amountPence",
      "settledAt: receivedDate.toISOString()",
      "RECORD PAYMENT RECEIVED",
      "RECORD FEE RECEIVED",
      "reference: reference.trim()",
      "notes: notes.trim()",
      "receivedDate.getTime() <= Date.now()",
      "data.account.outstandingPence",
    ])
      expect(source).toContain(text);
    expect(source).not.toContain("Accordion");
    expect(source).toContain("pageSize: 25");
    expect(source).toContain("not delivery confirmed");
  });

  it("reports skip, backlog and recovery errors without invented success", () => {
    expect(reconciliationMessage({ skipped: "busy" })).toContain("not run");
    expect(reconciliationMessage({})).toContain("needs review");
    for (const recovered of [
      { completed: 2, errors: 1, backlog: 0 },
      { completed: 2, errors: 0, backlog: 3 },
    ]) {
      const message = reconciliationMessage({ eventCount: 5, recovered });
      expect(message).toContain("healthy status is implied");
      expect(message).not.toContain("reconciliation completed");
      expect(message).toContain(
        recovered.errors > 0 ? "needs review" : "in progress"
      );
    }
    const message = reconciliationMessage({
      status: "complete",
      eventCount: 5,
      recovered: { completed: 5, errors: 0, backlog: 0 },
      notifications: { failed: 2, ambiguous: 1 },
    });
    expect(message).toContain("Provider reconciliation completed");
    expect(message).toContain("Mail failures: 2");
    expect(message).toContain("uncertain acceptance: 1");
    expect(message).toContain("not proof of collection or email delivery");
  });

  it("uses reconciliation onSuccess to report in-progress results rather than completion", () => {
    expect(source).toContain(
      "onSuccess: async result => { setOutcome(reconciliationMessage(result)); await refresh(); }"
    );
    for (const recovered of [
      undefined,
      { completed: 2, errors: 0, backlog: 3 },
      { completed: 5, errors: 0, backlog: 0 },
    ]) {
      const message = reconciliationMessage({
        status: "in_progress",
        eventCount: 5,
        recovered,
      });
      expect(message).toContain("Provider reconciliation in progress");
      expect(message).not.toContain("reconciliation completed");
      expect(message).not.toContain("needs review");
      expect(message).toContain(
        "No complete ledger scan or healthy status is implied"
      );
      expect(message).toContain("payment rules remain unchanged");
    }
  });
});

describe("membership payment control server boundaries (isolated adapters)", () => {
  it.each([null, "agent", "finance", "support"])(
    "rejects %s on every mutation before adapters",
    async role => {
      const api = caller(role);
      for (const work of [
        () => api.refreshFromProvider({}),
        () =>
          api.setAutomation({
            enabled: true,
            confirmation: automationConfirmation(true),
          }),
        () =>
          api.approveFeePolicy({
            amountPence: 1900,
            confirmation: "APPROVE ADMIN FEE POLICY",
          }),
        () => api.recordSettlement(receipt),
        () => api.recordFeeSettlement(feeReceipt),
        () => api.ignorePayment(ignorePayment),
      ])
        await expect(work()).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.getDb).not.toHaveBeenCalled();
      expect(mocks.reconcile).not.toHaveBeenCalled();
      expect(mocks.settle).not.toHaveBeenCalled();
      expect(mocks.ignore).not.toHaveBeenCalled();
    }
  );

  it("requires Super Admin approval for automation and fees even when caller is staff", async () => {
    await expect(
      caller().setAutomation({
        enabled: true,
        confirmation: automationConfirmation(true),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller().approveFeePolicy({
        amountPence: 1900,
        confirmation: "APPROVE ADMIN FEE POLICY",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "rejects mismatched typed automation confirmation for enabled=%s",
    async enabled => {
      await expect(
        caller("super_admin").setAutomation({
          enabled,
          confirmation: automationConfirmation(!enabled),
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mocks.getDb).not.toHaveBeenCalled();
    }
  );

  it.each([0, -1, 1.5, 100001])(
    "rejects invalid fee amount %s before DB",
    async amountPence => {
      await expect(
        caller("super_admin").approveFeePolicy({
          amountPence,
          confirmation: "APPROVE ADMIN FEE POLICY",
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mocks.getDb).not.toHaveBeenCalled();
    }
  );

  it("approves the explicit amount with staff-approval collection mode only", async () => {
    const set = vi.fn(() => ({
      where: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
    }));
    mocks.update.mockReturnValue({ set });
    const result = await caller("super_admin").approveFeePolicy({
      amountPence: 1900,
      confirmation: "APPROVE ADMIN FEE POLICY",
    });
    expect(set).toHaveBeenCalledWith({
      feePolicyApproved: true,
      feeAmountPence: 1900,
      feeCollectionMode: "staff_approval",
    });
    expect(result).toMatchObject({
      amountPence: 1900,
      collectionMode: "staff_approval",
    });
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
  });

  it("requires a first complete current healthy scan with no pending events", async () => {
    for (const reads of [
      [],
      [currentState({ lastSuccessAt: null })],
      [currentState({ lastSuccessAt: new Date(Date.now() - 16 * 60 * 1000) })],
      [currentState({ lastError: "mapping issue" })],
    ]) {
      mocks.reads = [reads];
      await expect(
        caller("super_admin").setAutomation({
          enabled: true,
          confirmation: automationConfirmation(true),
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    }
    mocks.reads = [[currentState()], [{ count: 2 }], [{ count: 0 }]];
    await expect(
      caller("super_admin").setAutomation({
        enabled: true,
        confirmation: automationConfirmation(true),
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("first activates only after healthy reconciliation and resumes already activated pending future work", async () => {
    mocks.reads = [[currentState()], [{ count: 0 }], [{ count: 0 }]];
    await expect(
      caller("super_admin").setAutomation({
        enabled: true,
        confirmation: automationConfirmation(true),
      })
    ).resolves.toMatchObject({ enabled: true, activatedAt: expect.any(Date) });
    const activatedAt = new Date("2026-01-01T00:00:00Z");
    mocks.reads = [
      [
        currentState({
          activatedAt,
          lastSuccessAt: null,
          lastError: "pending future work",
        }),
      ],
      [{ count: 2 }],
      [{ count: 0 }],
    ];
    await expect(
      caller("super_admin").setAutomation({
        enabled: true,
        confirmation: automationConfirmation(true),
      })
    ).resolves.toEqual({ enabled: true, activatedAt });
  });

  it("does not resume failed provider events but permits an explicit pause despite stale/error health", async () => {
    mocks.reads = [
      [currentState({ activatedAt: new Date() })],
      [{ count: 1 }],
      [{ count: 1 }],
    ];
    await expect(
      caller("super_admin").setAutomation({
        enabled: true,
        confirmation: automationConfirmation(true),
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    mocks.reads = [
      [currentState({ lastSuccessAt: null, lastError: "failure" })],
      [{ count: 1 }],
      [{ count: 1 }],
    ];
    await expect(
      caller("super_admin").setAutomation({
        enabled: false,
        confirmation: automationConfirmation(false),
      })
    ).resolves.toMatchObject({ enabled: false });
  });

  it("forwards exact whole-payment amount, receipt audit, UTC date and actor only after confirmation", async () => {
    await caller().recordSettlement(receipt);
    expect(mocks.settle).toHaveBeenCalledWith({ ...receipt, actorId: 7 });
    mocks.settle.mockClear();
    for (const overrides of [
      { confirmation: "yes" },
      { amountPence: 0 },
      { reference: " " },
      { notes: " " },
      { settledAt: "2026-10-01T10:00:00" },
    ])
      await expect(
        caller().recordSettlement({ ...receipt, ...overrides } as never)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.settle).not.toHaveBeenCalled();
  });

  it("surfaces service rejection rather than reporting a receipt success", async () => {
    mocks.settle.mockRejectedValueOnce(
      new Error(
        "Manual settlement must equal the full outstanding payment amount"
      )
    );
    await expect(caller().recordSettlement(receipt)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("full outstanding"),
    });
  });

  it.each(["admin", "super_admin"])(
    "forwards %s ignore audit with the logged-in actor and no receipt/provider action",
    async role => {
      await expect(
        caller(role).ignorePayment(ignorePayment)
      ).resolves.toMatchObject({ ignored: true });
      expect(mocks.ignore).toHaveBeenCalledTimes(1);
      expect(mocks.ignore).toHaveBeenCalledWith({
        ...ignorePayment,
        actorId: 7,
      });
      expect(mocks.settle).not.toHaveBeenCalled();
      expect(mocks.reconcile).not.toHaveBeenCalled();
      expect(mocks.getDb).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["missing reason", { reason: undefined }],
    ["blank reason", { reason: " \n " }],
    ["short reason", { reason: " ab " }],
    ["long reason", { reason: "r".repeat(3001) }],
    ["missing confirmation", { confirmation: undefined }],
    ["incorrect confirmation", { confirmation: "yes" }],
    ["receipt confirmation", { confirmation: "RECORD PAYMENT RECEIVED" }],
  ] as const)(
    "rejects ignore with %s before any mutation",
    async (_label, overrides) => {
      await expect(
        caller().ignorePayment({ ...ignorePayment, ...overrides } as never)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mocks.ignore).not.toHaveBeenCalled();
      expect(mocks.settle).not.toHaveBeenCalled();
      expect(mocks.reconcile).not.toHaveBeenCalled();
      expect(mocks.getDb).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    }
  );

  it("surfaces a rejected ignore without falling back to recording payment received", async () => {
    mocks.ignore.mockRejectedValueOnce(
      new Error("Payment is no longer outstanding")
    );
    await expect(caller().ignorePayment(ignorePayment)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Payment is no longer outstanding",
    });
    expect(mocks.ignore).toHaveBeenCalledTimes(1);
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each(["review", "failed", "collection_pending", "paid"])(
    "rejects manual fee receipt for %s",
    async status => {
      mocks.reads = [[{ id: 9, status }]];
      await expect(
        caller().recordFeeSettlement(feeReceipt)
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(mocks.update).not.toHaveBeenCalled();
    }
  );

  it("records only an assessed fee with actor and reference evidence", async () => {
    const set = vi.fn(() => ({
      where: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
    }));
    mocks.update.mockReturnValue({ set });
    mocks.reads = [[{ id: 9, status: "assessed", notes: "Original audit" }]];
    await expect(
      caller().recordFeeSettlement(feeReceipt)
    ).resolves.toMatchObject({ paid: true, feeId: 9 });
    expect(set).toHaveBeenCalledWith({
      status: "paid",
      settledById: 7,
      notes: expect.stringContaining("BANK-FEE"),
    });
    expect(mocks.settle).not.toHaveBeenCalled();
  });

  it("passes provider skip and errors through without inventing reconciliation health", async () => {
    await expect(caller().refreshFromProvider({})).resolves.toEqual({
      skipped: "another reconciliation is running",
    });
    mocks.reconcile.mockRejectedValueOnce(
      new Error("3 payment events await recovery; no healthy status reported")
    );
    await expect(caller().refreshFromProvider({})).rejects.toThrow(
      "no healthy status reported"
    );
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
  });
});
