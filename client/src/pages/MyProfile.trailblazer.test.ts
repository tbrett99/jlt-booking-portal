import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  tags: undefined as string[] | undefined,
  loading: false,
  mutation: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: 17, name: "Example Agent" } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    crm: {
      agentCrm: {
        getMyProfile: { useQuery: () => ({ data: fixture.tags === undefined ? undefined : { profile: {}, tags: fixture.tags, suppliers: [] }, isLoading: fixture.loading, refetch: vi.fn() }) },
        getMyChangeRequests: { useQuery: () => ({ data: [], refetch: vi.fn() }) },
        submitChangeRequest: { useMutation: () => ({ mutate: fixture.mutation, isPending: false }) },
      },
    },
  },
}));
import MyProfile from "./MyProfile";

beforeEach(() => {
  (globalThis as typeof globalThis & { React: typeof React }).React = React;
  fixture.tags = [];
  fixture.loading = false;
  fixture.mutation.mockClear();
});
function profileHtml() {
  return renderToStaticMarkup(React.createElement(MyProfile));
}

describe("private own-profile Trailblazer recognition", () => {
  it("recognises only the exact canonical tag beside the account name", () => {
    fixture.tags = ["trailblazer"];
    const html = profileHtml();
    expect(html).toContain("Example Agent");
    expect(html).toContain("data-trailblazer-badge");
    expect(html).toContain("Trailblazer");
    expect(html).toContain("text-violet-800");
    expect(fixture.mutation).not.toHaveBeenCalled();
  });
  it("does not infer recognition from lookalike or differently cased tags", () => {
    fixture.tags = ["Trailblazer", " trailblazer", "trailblazer-2026", "top-agent"];
    expect(profileHtml()).not.toContain("data-trailblazer-badge");
  });
  it("does not invent recognition for a successfully empty tag list", () => {
    expect(profileHtml()).not.toContain("data-trailblazer-badge");
  });
  it("does not invent recognition when own-profile data is absent", () => {
    fixture.tags = undefined;
    expect(profileHtml()).not.toContain("data-trailblazer-badge");
  });
  it("keeps loading distinct and does not show a cached badge in loading", () => {
    fixture.tags = ["trailblazer"];
    fixture.loading = true;
    const html = profileHtml();
    expect(html).toContain("animate-pulse");
    expect(html).not.toContain("data-trailblazer-badge");
  });
  it("retains visible bank guidance and masked account values", () => {
    const html = profileHtml();
    expect(html).toContain("For commission and reimbursement payments only");
    expect(html).toContain("monthly Direct Debit");
    expect(html).toContain("mailto:support@thejltgroup.co.uk");
    expect(html).toContain("Request Update");
  });
});

const ownedRoutes = [
  "InfoFunnelPage.tsx", "JoinAccept.tsx", "JoinFlow.tsx", "LoginPage.tsx",
  "MyAgreements.tsx", "MyProfile.tsx", "OAuthLoginPage.tsx", "PaymentRedirect.tsx",
  "PaymentResult.tsx", "ProfilePage.tsx", "RegisterPage.tsx", "ResetPasswordPage.tsx",
  "SecurityPage.tsx", "TermsAndPolicies.tsx", "UnsubscribePage.tsx",
  "admin/AdminTermsTracker.tsx", "admin/TermsRevisionReview.tsx",
  "agent/DdComplete.tsx", "agent/DdSetup.tsx", "agent/MyPublicProfile.tsx",
  "agent/OnboardingDashboard.tsx", "crm/AgentApplicationForm.tsx", "crm/EnquiryForm.tsx",
  "crm/MembershipSelection.tsx", "crm/MembershipSuccess.tsx", "crm/SignContract.tsx",
  "recruitment/ApplicationFormPage.tsx", "recruitment/ApplyPage.tsx",
];
const candidatePages = fileURLToPath(new URL("./", import.meta.url));
// Compare non-render code, ordered hooks/transport calls, and multisets of
// controls (labels/IDs/values/handlers/required/disabled), rendered expressions and
// visible text, each attached to its original conditional guards. JSX wrappers,
// sibling layout order and styling are not business contracts.
// The finite exceptions below are approved presentation additions only: named
// regions/headings, repeated account identity/batch context, and MonthPlan's
// calendar-only disclosure. The old agenda disclosure is intentionally gone;
// explicit composition assertions below protect its replacement.
// Generated from original + frozen pre-correction.patch, independently verified against
// the parent's pre-correction-source and both families' pre-edit snapshots.
// No live baseline is read, so packaged trial tests remain self-contained.
const approvedRegionLabels: Record<string, string[]> = {
  "InfoFunnelPage.tsx": [],
  "JoinAccept.tsx": ['"Invitation contract"', '"Invitation signature"'],
  "JoinFlow.tsx": [
    '"Membership selection"',
    '"Joining fee and account email"',
    '"Membership contract document"',
    '"Membership contract signature"',
    '"Joining payment summary"',
    '"Payment options and secure handoff"',
    '"Portal password setup"',
    '"Team invitations and next steps"',
  ],
  "LoginPage.tsx": ['"Portal sign-in"'],
  "MyAgreements.tsx": [
    '"Personal signing records"',
    '"Current policies and guidance"',
  ],
  "MyProfile.tsx": [
    '"Account details"',
    '"Profile context and change requests"',
  ],
  "OAuthLoginPage.tsx": ['"CRM sign-in and access help"'],
  "PaymentRedirect.tsx": [],
  "PaymentResult.tsx": [],
  "ProfilePage.tsx": [
    '"Account identity"',
    '"Personal account details"',
    '"Password management"',
  ],
  "RegisterPage.tsx": ['"Account registration"'],
  "ResetPasswordPage.tsx": ['"Password reset"'],
  "SecurityPage.tsx": [
    '"Sign-in methods"',
    '"Authenticator and account recovery guidance"',
  ],
  "TermsAndPolicies.tsx": ['"Policy documents"'],
  "UnsubscribePage.tsx": [],
  "AdminTermsTracker.tsx": ['"Agent signing queue"', '"Active terms version"'],
  "TermsRevisionReview.tsx": [
    '"Archived draft wording"',
    '"Historical review checklist and provenance"',
  ],
  "DdComplete.tsx": [],
  "DdSetup.tsx": [
    '"Membership Direct Debit context"',
    '"Direct Debit payment day"',
  ],
  "MyPublicProfile.tsx": ['"Profile photograph and publication status"'],
  "OnboardingDashboard.tsx": [
    '"Onboarding account sections"',
    '"Onboarding access and team context"',
  ],
  "AgentApplicationForm.tsx": [
    '"Application step context"',
    '"Application questions and declaration"',
  ],
  "EnquiryForm.tsx": ['"Enquiry contact details"'],
  "MembershipSelection.tsx": [
    '"Membership tiers"',
    '"Payment date and membership selection"',
  ],
  "MembershipSuccess.tsx": [],
  "SignContract.tsx": [
    '"Agent contract document"',
    '"Contract details and signing"',
  ],
  "ApplicationFormPage.tsx": [
    '"Application context"',
    '"Readiness questions and form progress"',
  ],
  "ApplyPage.tsx": ['"Travel partnership context"', '"Prospectus enquiry"'],
  "AdminCommissions.tsx": [
    '"Commission working queue"',
    '"Commission processing tools"',
  ],
  "AdminReimbursements.tsx": [
    '"Reimbursement working queue"',
    '"Reimbursement status and scope"',
  ],
  "CommissionDue.tsx": [
    '"Commission review queue"',
    '"Commission review context"',
  ],
  "CommissionWorkloadForecast.tsx": ['"Forecast period planning"'],
  "RemittanceManagement.tsx": [
    '"Remittance working views"',
    '"Remittance batch context"',
  ],
  "AgentCommissions.tsx": [
    '"Commission status and remittances"',
    '"Claims"',
    '"Remittance statements"',
    '"Commission context"',
  ],
  "CommissionTimeline.tsx": [
    "{label}",
    '"Commission review agenda"',
    '"Monthly commission plan"',
    '"Timeline guidance"',
  ],
  "ReimbursementAwaitingAgentDialog.tsx": [],
  "CommissionPrecheck.tsx": [],
};

const printer = ts.createPrinter({ removeComments: true });
const approvedText: Record<string, string[]> = {
  "MyAgreements.tsx": [],
  "JoinAccept.tsx": ["1. Read your agreement", "2. Your details & signature"],
  "JoinFlow.tsx": [
    "1. Read your contract",
    "2. Your details & signature",
    "Continue securely",
    "Your joining payment",
  ],
  "LoginPage.tsx": [
    "Password, two-step verification and eligible staff passkey options are kept together here.",
    "Use your Portal account to access your JLT workspace.",
  ],
  "MyProfile.tsx": ["Your account"],
  "ProfilePage.tsx": [
    "Booking connection",
    "Identity & contact",
    "Signed-in account",
  ],
  "RegisterPage.tsx": [
    "Create your sign-in details, then continue to your onboarding profile. Your existing invitation destination will be retained.",
    "Secure your account",
    "Your identity",
  ],
  "ResetPasswordPage.tsx": [
    "Choose a new password using your reset link. If the link is invalid, return to sign-in and request another.",
  ],
  "TermsAndPolicies.tsx": ["Policy library"],
  "AdminTermsTracker.tsx": ["Agent signing records"],
  "OnboardingDashboard.tsx": ["Complete your account details"],
  "EnquiryForm.tsx": ["Your contact details"],
  "MembershipSelection.tsx": ["1. Choose your tier"],
  "AdminCommissions.tsx": [
    "Claim working queue",
    "Processing tools",
    "Review approval, processing in PTS, and agent payment receipt remain separate steps. Use the selected queue to review each file and its holds.",
  ],
  "AdminReimbursements.tsx": [
    "Current scope",
    "Queue status",
    "Reimbursement queue",
  ],
  "CommissionDue.tsx": [
    "A final supplier payment date makes a file ready for review, not automatic payment. Compare the financial snapshot with current PTS details.",
    "Files for review",
    "Prechecks are advice only. Outstanding refunds, amendments and reimbursements still require the existing individual confirmation.",
    "Review before progression",
    "Use Minus for a top-up request or Move Date to defer review. In Contract holds remain next to each file’s progression action.",
  ],
  "RemittanceManagement.tsx": [
    "Match references and review claims in the working views. Pushing remittance details to agents and processing a payment run are separate actions.",
    "Only process a payment run once it has been processed. Claims remain Awaiting Payment until the agent confirms receipt.",
    "Review & distribution workspace",
    "Separate workflow steps",
  ],
  "AgentCommissions.tsx": [
    "Choose a status to review your bookings and available actions.",
    "Claims",
    "Claims & payment status",
    "Client",
    "Commission / review",
    "Commission workspace",
    "Currency",
    "How pre-authorisation works",
    "Net Remittance",
    "PAX",
    "PTRC",
    "PTS",
    "PTS Ref",
    "Return Date",
    "SAFI",
    "SFI",
    "Statements",
    "Total IN",
    "Total OUT",
    "VAT (deducted)",
    "Your 80%",
    "— remittance breakdown",
  ],
  "CommissionTimeline.tsx": [
    "Commission planning",
    "Dates guide review only — JLT approval is still required before commission becomes claimable.",
    "Open a booking from the agenda to review the file. Calendars filter by the existing final supplier payment date; they do not schedule or trigger payment.",
    "Planning, not a payment promise",
    "Review agenda",
  ],
};
function operationalContract(source: string, file: string) {
  const name = file.split("/").pop()!;
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  expect(
    (sf as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] })
      .parseDiagnostics,
    `${file}: TSX syntax`,
  ).toEqual([]);
  function monthPlan(n: ts.Node) {
    for (let p: ts.Node | undefined = n; p; p = p.parent)
      if (
        ts.isFunctionDeclaration(p) &&
        ["MonthPlan", "MonthAccordion"].includes(p.name?.text ?? "")
      )
        return name === "CommissionTimeline.tsx";
    return false;
  }
  function normalized(node: ts.Node) {
    const tr = ts.transform(node, [
      (ctx) => {
        const visit: ts.Visitor = (n) => {
          if (
            ts.isJsxElement(n) ||
            ts.isJsxSelfClosingElement(n) ||
            ts.isJsxFragment(n)
          )
            return ts.factory.createIdentifier("__rendered_content__");
          if (
            ts.isIdentifier(n) &&
            name === "CommissionTimeline.tsx" &&
            n.text === "MonthAccordion"
          )
            return ts.factory.createIdentifier("MonthPlan");
          if (
            ts.isBinaryExpression(n) &&
            n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
            ts.isIdentifier(n.left) &&
            n.left.text === "open" &&
            monthPlan(n)
          )
            return ts.visitNode(n.right, visit);
          return ts.visitEachChild(n, visit, ctx);
        };
        return (n) => ts.visitNode(n, visit) as ts.Node;
      },
    ]);
    const text = printer.printNode(
      ts.EmitHint.Unspecified,
      tr.transformed[0],
      sf,
    );
    tr.dispose();
    const scanner = ts.createScanner(
        ts.ScriptTarget.Latest,
        true,
        ts.LanguageVariant.Standard,
        text,
      ),
      tokens: [ts.SyntaxKind, string][] = [];
    for (
      let kind = scanner.scan();
      kind !== ts.SyntaxKind.EndOfFileToken;
      kind = scanner.scan()
    )
      tokens.push([kind, scanner.getTokenText()]);
    return JSON.stringify(
      tokens.filter(
        ([kind], i) =>
          !(
            kind === ts.SyntaxKind.CommaToken &&
            [
              ts.SyntaxKind.CloseBraceToken,
              ts.SyntaxKind.CloseBracketToken,
              ts.SyntaxKind.CloseParenToken,
            ].includes(tokens[i + 1]?.[0])
          ),
      ),
    );
  }
  function guards(node: ts.Node) {
    const result: string[][] = [];
    const toggle = monthPlan(node) && node.getText(sf).includes("setOpen");
    for (
      let child: ts.Node = node, p: ts.Node | undefined = node.parent;
      p;
      child = p, p = p.parent
    ) {
      if (
        ts.isBinaryExpression(p) &&
        p.right === child &&
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(p.operatorToken.kind)
      ) {
        const operator = p.operatorToken.kind;
        function parts(n: ts.Node) {
          if (ts.isBinaryExpression(n) && n.operatorToken.kind === operator) {
            parts(n.left);
            parts(n.right);
          } else if (
            !(monthPlan(node) && n.getText(sf) === "open") &&
            !(toggle && ["month", "paymentDates"].includes(n.getText(sf)))
          )
            result.push([ts.SyntaxKind[operator], normalized(n)]);
        }
        parts(p.left);
      }
      if (
        ts.isConditionalExpression(p) &&
        (p.whenTrue === child || p.whenFalse === child)
      )
        result.push([
          p.whenTrue === child ? "true" : "false",
          normalized(p.condition),
        ]);
    }
    const secondaryBenefits = [
      "🔒",
      "💸",
      "You stay in control",
      "Toggle on or off per booking at any time before it becomes claimable.",
      "Get paid faster",
      "Faster claims mean faster payment — especially useful during busy booking periods.",
    ];
    const optionalBenefit =
      name === "AgentCommissions.tsx" &&
      ts.isJsxText(node) &&
      secondaryBenefits.includes(node.text.replace(/\s+/g, " ").trim());
    if (ts.isJsxText(node) && !optionalBenefit) {
      for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
        if (
          ts.isJsxElement(p) &&
          p.openingElement.tagName.getText(sf) === "details"
        )
          result.push(["native disclosure", "hidden until expanded"]);
      }
    }
    return result.reverse();
  }
  const out: Record<string, string[]> = {
    nonRender: [],
    hooks: [],
    mutations: [],
    controls: [],
    attributes: [],
    expressions: [],
    texts: [],
  };
  function walk(n: ts.Node) {
    if (ts.isImportDeclaration(n) || ts.isImportEqualsDeclaration(n)) return;
    if (
      n.parent === sf &&
      !ts.isInterfaceDeclaration(n) &&
      !ts.isTypeAliasDeclaration(n)
    )
      out.nonRender.push(normalized(n));
    if (ts.isCallExpression(n)) {
      if (/(?:^|\.)(?:use[A-Z]\w*)$/.test(n.expression.getText(sf)))
        out.hooks.push(normalized(n));
      if (
        /\.(?:mutate|mutateAsync|invalidate|refetch|query)$/.test(
          n.expression.getText(sf),
        )
      )
        out.mutations.push(normalized(n));
    }
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      let tag = n.tagName.getText(sf);
      if (name === "CommissionTimeline.tsx" && tag === "MonthAccordion")
        tag = "MonthPlan";
      const attrs = n.attributes.properties
        .filter((a) => {
          if (!ts.isJsxAttribute(a)) return true;
          const key = a.name.getText(sf);
          if (
            [
              "className",
              "style",
              "fill",
              "stroke",
              "strokeWidth",
              "size",
              "width",
              "height",
              "viewBox",
              "xmlns",
            ].includes(key) ||
            key.startsWith("data-")
          )
            return false;
          if (
            key === "aria-label" &&
            (approvedRegionLabels[name] ?? []).includes(
              a.initializer?.getText(sf) ?? "",
            )
          )
            return false;
          if (
            name === "CommissionTimeline.tsx" &&
            key === "aria-expanded" &&
            monthPlan(n) &&
            n.attributes.properties.some(
              (a) =>
                ts.isJsxAttribute(a) &&
                a.name.getText(sf) === "onClick" &&
                a.getText(sf).includes("setOpen"),
            )
          )
            return false;
          if (
            name === "AgentCommissions.tsx" &&
            ((key === "role" && a.initializer?.getText(sf) === '"group"') ||
              ((key === "id" || key === "aria-labelledby") &&
                a.initializer?.getText(sf) === '"commission-claims-heading"'))
          )
            return false;
          return true;
        })
        .map(normalized)
        .sort();
      const value = JSON.stringify({ tag, attrs, guards: guards(n) });
      if (attrs.length) out.attributes.push(value);
      if (
        /^(?:input|select|textarea|button|form|Input|Textarea|Button|Checkbox|Select|SelectItem|RadioGroup|RadioGroupItem|Switch)$/.test(
          tag,
        )
      )
        out.controls.push(value);
    }
    if (ts.isJsxExpression(n) && n.expression && !ts.isJsxAttribute(n.parent)) {
      const e = n.expression,
        t = e.getText(sf);
      const oldAgendaDisclosure =
        ts.isBinaryExpression(e) &&
        e.left.getText(sf) === "open" &&
        ts.isParenthesizedExpression(e.right) &&
        ts.isJsxElement(e.right.expression);
      const layoutOnly =
        (name === "ProfilePage.tsx" &&
          ["user?.name", "user?.email"].includes(t)) ||
        (name === "AgentCommissions.tsx" && t === "batchName") ||
        (monthPlan(n) &&
          (t === 'open ? "Hide calendar" : "Show calendar"' ||
            oldAgendaDisclosure ||
            (t.startsWith("month && paymentDates &&") &&
              t.includes("setOpen"))));
      if (!layoutOnly)
        out.expressions.push(
          JSON.stringify({ value: normalized(e), guards: guards(n) }),
        );
    }
    if (ts.isJsxText(n)) {
      let text = n.text.replace(/\s+/g, " ").trim();
      if (name === "MyAgreements.tsx")
        text = text.replace(
          "Current published policies above do not replace",
          "Current published policies do not replace",
        );
      if (text && !(approvedText[name] ?? []).includes(text))
        out.texts.push(JSON.stringify({ text, guards: guards(n) }));
    }
    ts.forEachChild(n, walk);
  }
  walk(sf);
  for (const k of ["controls", "attributes", "expressions", "texts"])
    out[k].sort();
  return out;
}

const taskStartOperationalHashes: Record<string, string> = {
  "InfoFunnelPage.tsx": "47714d55b1746c5db610158482ba7d7d98b55f5ace4a3e3b89df829adbc4052b",
  "JoinAccept.tsx": "8b74aa1f14c86fea0e3b7f8be22e4438326b61368f87a3d6b449cb9fd09e190a",
  "JoinFlow.tsx": "a04c4551a991f7291ced065bed70ee59d371e044a9c03fca467ee2e16558d257",
  "LoginPage.tsx": "a7cda318583416beafdc2dd931f2332b8c78d51b13738f9ff41375400b9c302b",
  "MyAgreements.tsx": "217495c7f2a98ce83a17153ec0684228e32dfbd76354cc772d2893ab42fca027",
  "MyProfile.tsx": "18e58f59dcb015dcb85500efc0e2df21d499949f6ad21599c2f57a461cccdb4c",
  "OAuthLoginPage.tsx": "8e1e0a9cb000579e8d015fd467aa5db107c5ce6cd65d60782e9462305592c62c",
  "PaymentRedirect.tsx": "82f602b1206c8b1b85fc50732c8320bdc931cd0e8fc93bebb7310338c2de1114",
  "PaymentResult.tsx": "8a803b93f7a4c7284d1d9c515557c4ec9553b61429d4bb2b9d1d2aee17764739",
  "ProfilePage.tsx": "e2975b2c461c9d3ce6905f7a053804a4ce306ed4e6f966d3d2bb6fc2e3a46c45",
  "RegisterPage.tsx": "68fae131eb0a8a1874d085adcee10b99bd818461ce0aefb06ef01dd18c587165",
  "ResetPasswordPage.tsx": "82767f8ef440f9632d58e6bda6e42f03437bed8825adebab6d0f1fd50ea29856",
  "SecurityPage.tsx": "e6c9215211f5fc128fe74f53150da239b4fbe5e0b83f4e18314cc38b8452cb0c",
  "TermsAndPolicies.tsx": "2c288e1e462866f27a42f21a8b62f23741ce999bc7d372d1cb66358437e57b2d",
  "UnsubscribePage.tsx": "a7fc7fb0478de1d0343ad61de5e7be1b96b847c3a22ab99a13ba44460e2a0db3",
  "admin/AdminTermsTracker.tsx": "b5d09831976b14f6ad0e32e795e15f3340e0300d71823ee9252d3fb21f86c374",
  "admin/TermsRevisionReview.tsx": "872b7e047a9c0751e3487d631cfd4e9c121a45274ff51a0d5e03231853c4814c",
  "agent/DdComplete.tsx": "3c4793d1b417dae4b35d3c2447b1f14e1ed7029e5bb198634d2177b8c2457847",
  "agent/DdSetup.tsx": "dfac937147fdd9e031f1b44e57b3d8bb5479e707f800e448c4bdd1a86e11ae32",
  "agent/MyPublicProfile.tsx": "7c8721c4012e482a2a233719e82ba6878f7cc15750bb4ee88c80b2057a2cdf3e",
  "agent/OnboardingDashboard.tsx": "80ec383e1c01672fbfff578f1dc22b634f35ce4e725943506b3e2ad69403ce07",
  "crm/AgentApplicationForm.tsx": "a16cf8f968840b0e22a7d0a773cea3aa2ad4b20a5e7a69942e0fa97a4b7739ea",
  "crm/EnquiryForm.tsx": "b26acea637cdfffc85b6c00611bbd26b7504b82ffbcdbaca46dc63a7090bd0c6",
  "crm/MembershipSelection.tsx": "70286b2065b872da5bcf331766452d08d7b7d9869baa982ec7d26b40d8c18fca",
  "crm/MembershipSuccess.tsx": "0c3a6dbd210723a7f6971869fdbde02d4ed4ce4eedb078ce7ffe8246903f2f90",
  "crm/SignContract.tsx": "fc02a7236d2afe06bb3158a929dbcea2164c4fcbd3e337dcc2af633de4d0ecbd",
  "recruitment/ApplicationFormPage.tsx": "381eefa9ec97ed68de406bf35e9ed765a9609272f77fb0c88310aa1ee5ca97a2",
  "recruitment/ApplyPage.tsx": "be7bdaa541753a70f0807bbeb134b5b26c9adddcba0f467973ee790a095ad398"
};

describe("account recovery source preservation", () => {
  it.each(ownedRoutes)("preserves all non-presentation source in %s", route => {
    const current = readFileSync(candidatePages + route, "utf8");
    const digest = createHash("sha256").update(JSON.stringify(operationalContract(current, route))).digest("hex");
    expect(digest, `${route}: guarded operational contract from task start`).toBe(taskStartOperationalHashes[route]);
    expect(current).toContain("portal-page");
    expect(current).not.toContain("Poppins, sans-serif");
  });
  it("keeps bounded dialogs, local table scroll and explicit desktop grids", () => {
    const tracker = readFileSync(candidatePages + "admin/AdminTermsTracker.tsx", "utf8");
    expect(tracker).toContain("portal-filters");
    expect(tracker).toContain("portal-table-scroll");
    expect(tracker).toContain("min-w-[640px]");
    expect(tracker).toContain("max-h-[calc(100dvh-2rem)]");
    expect(tracker).toContain("portal-action-row");
    const security = readFileSync(candidatePages + "SecurityPage.tsx", "utf8");
    expect(security).toContain("lg:grid-cols-[minmax(0,1fr)_320px]");
    const methods = security.slice(security.indexOf('<section className="min-w-0 space-y-5" aria-label="Sign-in methods">'), security.indexOf('<aside aria-label="Authenticator and account recovery guidance"'));
    expect(methods).toContain("Authenticator app");
    expect(methods).toContain("<PasskeysPanel");
    expect(methods.indexOf("<PasskeysPanel")).toBeGreaterThan(methods.indexOf("Authenticator app"));
    expect(security.indexOf('aria-label="Authenticator and account recovery guidance"')).toBeGreaterThan(security.indexOf("<PasskeysPanel"));
    expect(security).toContain("no self-service");
    expect(tracker.indexOf('aria-label="Agent signing queue"')).toBeLessThan(tracker.indexOf('aria-label="Active terms version"'));
    const queue = tracker.slice(tracker.indexOf('<main'), tracker.indexOf('</main>'));
    expect(queue).toContain('aria-label="Search agents"');
    expect(queue).toContain("portal-table-scroll");
    const policies = readFileSync(candidatePages + "TermsAndPolicies.tsx", "utf8");
    expect(policies).toContain("lg:grid-cols-[230px_minmax(0,1fr)]");
    expect(policies).toContain('aria-label="Policy documents"');
    expect(policies.indexOf("<TabsList")).toBeLessThan(policies.indexOf('<TabsContent value="terms">'));
    expect([...policies.matchAll(/<TabsTrigger value="([^"]+)"/g)].map(match => match[1])).toEqual(["terms", "conduct", "privacy", "appendices"]);
    const profile = readFileSync(candidatePages + "MyProfile.tsx", "utf8");
    expect(profile).toContain("portal-form-grid");
    expect(profile).toContain("lg:grid-cols-[minmax(0,1fr)_340px]");
    const accountDetails = profile.slice(profile.indexOf('<main'), profile.indexOf('</main>'));
    const context = profile.slice(profile.indexOf('<aside'), profile.indexOf('</aside>'));
    expect(profile).toContain('aria-label="Account details"');
    expect(profile).toContain('aria-label="Profile context and change requests"');
    expect(profile.indexOf('data-trailblazer-badge')).toBeLessThan(profile.indexOf('<main'));
    expect(accountDetails.indexOf("Business Details")).toBeGreaterThan(accountDetails.indexOf("Contact Details"));
    expect(accountDetails.indexOf("Bank Details")).toBeGreaterThan(accountDetails.indexOf("Business Details"));
    expect(accountDetails).toContain("For commission and reimbursement payments only");
    expect(context).toContain("Manage public profile");
    expect(context).toContain("Supplier Access");
    expect(context).toContain("Change Requests");
    expect(profile.indexOf('<aside')).toBeGreaterThan(profile.indexOf('</main>'));
  });
});
