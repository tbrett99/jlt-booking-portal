import { readFileSync } from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { useOwnedCallQuery } from "../client/src/components/staff-calls/useOwnedCallQuery";

const source = readFileSync(
  new URL(
    "../client/src/pages/crm/MembershipPaymentIssues.tsx",
    import.meta.url
  ),
  "utf8"
);
const parsed = ts.createSourceFile(
  "MembershipPaymentIssues.tsx",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
const lastImport = parsed.statements.filter(ts.isImportDeclaration).at(-1)!;
// Execute the actual page and exported DD cell with presentation/query mocks only.
// No browser, router, database, provider or mutation implementation is imported.
const compiledUi = ts.transpileModule(source.slice(lastImport.end), {
  compilerOptions: {
    jsx: ts.JsxEmit.React,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
  },
}).outputText;

// Compile the actual new child too. The existing authority fixture lacks an
// active actor ID, so its private reads stay disabled rather than being mocked away.
const enforcementSource = readFileSync(
  new URL(
    "../client/src/components/payment-followups/PaymentEnforcementStatus.tsx",
    import.meta.url
  ),
  "utf8"
);
const enforcementParsed = ts.createSourceFile(
  "PaymentEnforcementStatus.tsx",
  enforcementSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
const enforcementImport = enforcementParsed.statements
  .filter(ts.isImportDeclaration)
  .at(-1)!;
const compiledEnforcementUi = ts.transpileModule(
  enforcementSource.slice(enforcementImport.end),
  {
    compilerOptions: {
      jsx: ts.JsxEmit.React,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }
).outputText;

const baseAccount = {
  userId: 42,
  name: "Cancelled member with obligations",
  email: "cancelled@example.test",
  uniqueAgentId: "AGENT-42",
  agentStatus: "cancelled",
  portalStatus: "cancelled",
  isActive: false,
  accountPresent: true,
  outstandingCount: 2,
  outstandingPence: 17400,
  amountUnknown: false,
  failedAttempts: 2,
  mandateStatus: "cancelled",
  mandateId: "MD_CANCELLED",
  subscriptionStatus: "cancelled",
  subscriptionId: "SB_CANCELLED",
  ddIssue: false,
  onboardingDd: false,
  paymentExempt: false,
  pendingFeeCount: 1,
  deliveryIssueCount: 1,
  mailPendingCount: 2,
  mailAcceptedCount: 3,
  historyReviewRequired: true,
  reviewIssue: true,
  lastSyncedAt: "2026-11-03T10:00:00Z",
  lastError: null,
  suspensionReason: null,
  crmHref: "/crm/agents/42",
};

function loadUi(accounts = [baseAccount], fetching = false) {
  const mutate = vi.fn();
  const refetch = vi.fn();
  const queryOptions: any[] = [];
  const query = (data: unknown) => ({
    data,
    isLoading: false,
    isFetching: fetching,
    error: null,
    refetch,
  });
  const useMutation = () => ({
    mutate,
    reset: vi.fn(),
    isPending: false,
    error: null,
  });
  const element =
    (tag: string) =>
    ({ children, className, disabled, ...props }: any) =>
      React.createElement(
        tag,
        {
          className,
          ...(tag === "button" ? { disabled } : {}),
          ...(props["aria-label"] ? { "aria-label": props["aria-label"] } : {}),
        },
        children
      );
  const noIcon = () => null;
  const symbols = {
    exports: {},
    React,
    useMemo: React.useMemo,
    useState: React.useState,
    useAuth: () => ({ user: { role: "admin" } }),
    PaymentFollowupRowAction: () => null,
    PaymentFollowupSummaryCell: () => null,
    PAYMENT_FOLLOWUP_STATUSES: [
      "needs_contact",
      "awaiting_response",
      "payment_promised",
      "escalated",
      "closed",
    ],
    PaymentFollowupDigestControls: () => null,
    trpc: {
      useUtils: () => ({}),
      membershipPayments: {
        overview: {
          useQuery: (_input: unknown, options: unknown) => {
            queryOptions.push(options);
            return query({});
          },
        },
        listIssues: {
          useQuery: (_input: unknown, options: unknown) => {
            queryOptions.push(options);
            return query({
              items: accounts,
              total: accounts.length,
              page: 1,
              totalPages: 1,
            });
          },
        },
        followupSummaries: { useQuery: () => query({ items: [] }) },
        refreshFromProvider: { useMutation },
        setAutomation: { useMutation },
        setFailureNotifications: { useMutation },
        approveFeePolicy: { useMutation },
      },
    },
    Link: element("a"),
    ...Object.fromEntries(
      [
        ["Alert", "div"],
        ["AlertDescription", "div"],
        ["AlertTitle", "h3"],
        ["Badge", "span"],
        ["Button", "button"],
        ["Card", "section"],
        ["CardContent", "div"],
        ["CardHeader", "header"],
        ["CardTitle", "h3"],
        ["Dialog", "div"],
        ["DialogContent", "div"],
        ["DialogDescription", "p"],
        ["DialogHeader", "header"],
        ["DialogTitle", "h3"],
        ["Input", "input"],
        ["Select", "div"],
        ["SelectContent", "div"],
        ["SelectItem", "div"],
        ["SelectTrigger", "div"],
        ["SelectValue", "span"],
        ["Table", "table"],
        ["TableBody", "tbody"],
        ["TableCell", "td"],
        ["TableHead", "th"],
        ["TableHeader", "thead"],
        ["TableRow", "tr"],
      ].map(([name, tag]) => [name, element(tag)])
    ),
    ...Object.fromEntries(
      [
        "AlertTriangle",
        "ArrowRight",
        "ChevronLeft",
        "ChevronRight",
        "Clock",
        "Loader2",
        "RefreshCw",
        "Search",
        "ShieldCheck",
      ].map(name => [name, noIcon])
    ),
  };
  const childSymbols = {
    exports: {},
    React,
    useState: React.useState,
    useAuth: symbols.useAuth,
    trpc: symbols.trpc,
    usePortalSessionLock: () => ({ locked: false }),
    useOwnedCallQuery,
    Button: symbols.Button,
  };
  const child = new Function(
    ...Object.keys(childSymbols),
    `${compiledEnforcementUi}\nreturn exports;`
  )(...Object.values(childSymbols));
  const pageSymbols = {
    ...symbols,
    PaymentEnforcementStatus: child.PaymentEnforcementStatus,
  };
  const ui = new Function(
    ...Object.keys(pageSymbols),
    `${compiledUi}\nreturn exports;`
  )(...Object.values(pageSymbols));
  return { ui, mutate, refetch, queryOptions };
}

function renderCell(overrides: Partial<typeof baseAccount> = {}) {
  const { ui } = loadUi();
  return renderToStaticMarkup(
    React.createElement(
      "table",
      null,
      React.createElement(
        "tbody",
        null,
        React.createElement(
          "tr",
          null,
          React.createElement(ui.MembershipPaymentDirectDebitCell, {
            account: { ...baseAccount, ...overrides },
          })
        )
      )
    )
  );
}

const expectedCancellation =
  "Mandate cancelled — expected for a cancelled membership";

describe("membership payment Direct Debit concern presentation", () => {
  it("opts both current-state queries into a fresh read on page entry and window return", () => {
    const { ui, queryOptions, mutate } = loadUi();
    renderToStaticMarkup(React.createElement(ui.default));
    expect(queryOptions).toHaveLength(2);
    for (const options of queryOptions)
      expect(options).toMatchObject({
        staleTime: 0,
        refetchOnMount: "always",
        refetchOnWindowFocus: "always",
        retry: false,
        enabled: true,
      });
    expect(mutate).not.toHaveBeenCalled();
  });

  it("does not render cached missing-mandate accusations while current records are being re-read", () => {
    const { ui, mutate } = loadUi(
      [
        {
          ...baseAccount,
          name: "Thom fixture",
          agentStatus: "active",
          mandateId: null as any,
          mandateStatus: null as any,
          ddIssue: true,
          subscriptionId: null as any,
          subscriptionStatus: null as any,
        },
      ],
      true
    );
    const html = renderToStaticMarkup(React.createElement(ui.default));
    expect(html).toContain("Checking current mandate and payment records");
    expect(html).not.toContain("Current DD issue: missing");
    expect(html).not.toContain("Thom fixture");
    expect(mutate).not.toHaveBeenCalled();
  });

  it("renders an active mandate neutrally even when an independent reconciliation review remains", () => {
    const { ui } = loadUi([
      {
        ...baseAccount,
        name: "Thom fixture",
        agentStatus: "active",
        mandateStatus: "active",
        mandateId: "MD_ACTIVE",
        ddIssue: false,
        subscriptionStatus: "active",
        subscriptionId: "SB_ACTIVE",
        accountPresent: false,
        outstandingCount: 0,
        outstandingPence: 0,
        failedAttempts: 0,
        pendingFeeCount: 0,
        deliveryIssueCount: 0,
        mailPendingCount: 0,
        historyReviewRequired: false,
        reviewIssue: true,
      },
    ]);
    const html = renderToStaticMarkup(React.createElement(ui.default));
    expect(html).toContain("Mandate: active");
    expect(html).toContain("MD_ACTIVE");
    expect(html).toContain("Reconciliation review needed");
    expect(html).not.toContain("Current DD issue");
  });

  it("renders a cancelled membership with arrears neutrally without hiding its other obligations", () => {
    const { ui, mutate, refetch } = loadUi();
    const html = renderToStaticMarkup(React.createElement(ui.default));
    const ddCell = html.match(
      /<td[^>]*><p[^>]*>Mandate cancelled[^]*?<\/td>/
    )?.[0];
    expect(ddCell).toBeDefined();
    expect(ddCell).toContain(expectedCancellation);
    expect(ddCell).not.toContain("text-destructive");
    expect(ddCell).not.toContain("Current DD issue");
    expect(html).toContain(baseAccount.name);
    expect(html).toContain("2 payment(s)");
    expect(html).toContain("£174.00");
    expect(html).toContain("1 fee(s) pending / review");
    expect(html).toContain("1 mail issue(s) · 2 queued");
    expect(html).toContain("Historical review required");
    expect(html).toContain("Review refs");
    expect(html).toContain("Portal access disabled");
    expect(mutate).not.toHaveBeenCalled();
    expect(refetch).not.toHaveBeenCalled();
  });

  it("does not describe a cancelled CRM membership as suspended from stale portal status", () => {
    const { ui } = loadUi([{ ...baseAccount, portalStatus: "suspended" }]);
    const html = renderToStaticMarkup(React.createElement(ui.default));
    expect(html).toContain(expectedCancellation);
    expect(html).not.toContain("Suspended:");
    expect(html).not.toContain("Access unchanged.");
    expect(html).toContain("£174.00");
    expect(html).toContain("Historical review required");
  });

  it("still renders suspension information for an effective suspended CRM membership", () => {
    const { ui } = loadUi([
      {
        ...baseAccount,
        agentStatus: "suspended",
        portalStatus: "active",
        ddIssue: true,
      },
    ]);
    const html = renderToStaticMarkup(React.createElement(ui.default));
    expect(html).toContain("Suspended: reason not recorded. Access unchanged.");
    expect(html).toContain("Current DD issue: cancelled");
  });

  it.each(["active", "suspended", "paused"])(
    "keeps a cancelled mandate flagged for %s CRM membership when the server reports ddIssue",
    agentStatus => {
      const html = renderCell({ agentStatus, ddIssue: true });
      expect(html).toContain(
        '<p class="text-destructive font-medium">Current DD issue: cancelled</p>'
      );
      expect(html).not.toContain(expectedCancellation);
      expect(html).toContain("MD_CANCELLED");
      expect(html).toContain("Subscription: cancelled");
      expect(html).toContain("SB_CANCELLED");
    }
  );

  it("keeps server ddIssue authoritative instead of suppressing an explicitly reported concern", () => {
    const html = renderCell({ ddIssue: true });
    expect(html).toContain("Current DD issue: cancelled");
    expect(html).toContain("text-destructive");
    expect(html).not.toContain(expectedCancellation);
  });

  it("preserves payment exemption precedence and neutral styling", () => {
    const html = renderCell({ paymentExempt: true });
    expect(html).toContain("Payment exempt");
    expect(html).not.toContain(expectedCancellation);
    expect(html).not.toContain("Current DD issue");
    expect(html).not.toContain("text-destructive");
  });

  it("preserves onboarding presentation instead of describing it as expected cancellation", () => {
    const html = renderCell({ agentStatus: "onboarding", onboardingDd: true });
    expect(html).toContain("Onboarding — DD setup needed");
    expect(html).not.toContain(expectedCancellation);
    expect(html).not.toContain("text-destructive");
    expect(renderCell({ onboardingDd: true })).toContain(
      "Onboarding — DD setup needed"
    );
  });

  it.each(["active", null])(
    "does not infer an expected cancellation for mandate status %s",
    mandateStatus => {
      const html = renderCell({ mandateStatus });
      expect(html).toContain(`Mandate: ${mandateStatus ?? "not recorded"}`);
      expect(html).not.toContain(expectedCancellation);
    }
  );

  it("does not independently infer ddIssue from membership or mandate status", () => {
    const html = renderCell({ agentStatus: "active", ddIssue: false });
    expect(html).toContain("Mandate: cancelled");
    expect(html).not.toContain("Current DD issue");
    expect(html).not.toContain("text-destructive");
  });

  it("renders the deployment guidance while retaining existing filters", () => {
    const { ui } = loadUi();
    const html = renderToStaticMarkup(React.createElement(ui.default));
    expect(html).toContain(
      "Cancelled CRM memberships are excluded from Direct Debit concerns."
    );
    expect(html).toContain(
      "Active, suspended and paused CRM memberships with cancelled mandates remain Direct Debit concerns unless payment exempt."
    );
    expect(html).toContain(
      "Cancelled memberships can still appear for outstanding payments, fees, mail issues or historical review."
    );
    for (const filter of [
      "All current issues",
      "Outstanding payments",
      "Direct Debit &amp; onboarding",
      "Mail issues &amp; queue",
      "Needs review",
      "Resolved / clear accounts",
    ])
      expect(html).toContain(filter);
  });
});
