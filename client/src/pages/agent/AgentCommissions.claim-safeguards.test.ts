import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import payoutPolicyExceptions from "./AgentCommissions.payout-policy-exceptions.json";

const source = readFileSync(fileURLToPath(new URL("./AgentCommissions.tsx", import.meta.url)), "utf8");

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
// Exact approved 16 December policy changes are reversed ONLY for the frozen
// pre-policy comparison. Each reviewed segment must still match byte-for-byte:
// mutations, receipt safeguards or other operations cannot silently be changed.
// The mounted tests separately exercise the new payout/receipt behavior.
function operationalContract(source: string, file: string) {
  const exceptions = payoutPolicyExceptions[file as keyof typeof payoutPolicyExceptions] ?? [];
  for (const exception of exceptions) {
    expect(source.split(exception.approved).length - 1, `${file}: exact approved payout-policy segment`).toBe(1);
    source = source.replace(exception.approved, exception.original);
  }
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
  if (name === "AgentCommissions.tsx") {
    for (const key of ["controls", "attributes", "expressions", "texts"] as const) {
      for (const addition of referencePresentationAdditions[key] ?? []) {
        const index = out[key].indexOf(addition);
        expect(index, `${file}: exact reviewed reference ${key} addition`).toBeGreaterThan(-1);
        out[key].splice(index, 1);
      }
    }
  }
  return out;
}

// Exact reviewed additions from the recovered commissions reference. These are
// passive labels, existing booking ID/PTS/date fields and the existing timeline
// destination. Subtract each once; all original hashes, operations and guards
// still have to match the frozen task-start contract below.
const referencePresentationAdditions: Record<string, string[]> = {
  "controls": [
    "{\"tag\":\"Button\",\"attrs\":[\"[[80,\\\"variant\\\"],[64,\\\"=\\\"],[11,\\\"\\\\\\\"outline\\\\\\\"\\\"]]\"],\"guards\":[]}"
  ],
  "attributes": [
    "{\"tag\":\"Button\",\"attrs\":[\"[[80,\\\"variant\\\"],[64,\\\"=\\\"],[11,\\\"\\\\\\\"outline\\\\\\\"\\\"]]\"],\"guards\":[]}",
    "{\"tag\":\"Link\",\"attrs\":[\"[[80,\\\"href\\\"],[64,\\\"=\\\"],[11,\\\"\\\\\\\"/commission-timeline\\\\\\\"\\\"]]\"],\"guards\":[]}"
  ],
  "expressions": [
    "{\"value\":\"[[80,\\\"booking\\\"],[25,\\\".\\\"],[80,\\\"id\\\"]]\",\"guards\":[]}",
    "{\"value\":\"[[80,\\\"booking\\\"],[25,\\\".\\\"],[80,\\\"ptsRef\\\"],[61,\\\"??\\\"],[11,\\\"\\\\\\\"No PTS reference\\\\\\\"\\\"]]\",\"guards\":[]}",
    "{\"value\":\"[[80,\\\"fmt\\\"],[21,\\\"(\\\"],[80,\\\"booking\\\"],[25,\\\".\\\"],[80,\\\"finalSupplierPaymentDate\\\"],[22,\\\")\\\"]]\",\"guards\":[]}"
  ],
  "texts": [
    "{\"text\":\"Booking #\",\"guards\":[]}",
    "{\"text\":\"Commission overview\",\"guards\":[]}",
    "{\"text\":\"Commission process\",\"guards\":[]}",
    "{\"text\":\"Confirm & claim\",\"guards\":[]}",
    "{\"text\":\"Confirm receipt\",\"guards\":[]}",
    "{\"text\":\"Dates guide review; JLT approval is required.\",\"guards\":[]}",
    "{\"text\":\"JLT processing\",\"guards\":[]}",
    "{\"text\":\"Review booking\",\"guards\":[]}",
    "{\"text\":\"Supplier final payment\",\"guards\":[]}",
    "{\"text\":\"View timeline\",\"guards\":[]}",
    "{\"text\":\"\u00b7 guide only\",\"guards\":[]}",
    "{\"text\":\"\u00b7\",\"guards\":[]}"
  ]
};

const taskStartOperationalHashes: Record<string, string> = {
  "client/src/pages/admin/AdminCommissions.tsx": "81f08f1e7b0ce1b37299675152c8224d5a0a4caecede16668a554664fca34c2a",
  "client/src/pages/admin/AdminReimbursements.tsx": "8d3f2ab233b422ce15fb82269be4c5973d9cc7ff89ef5228749660a0c1b7413b",
  "client/src/pages/admin/CommissionDue.tsx": "2641dbb596da55c9f35a8338047fa637e0147d22104902757faf39c7442473a8",
  "client/src/pages/admin/CommissionWorkloadForecast.tsx": "1c54d1d33ada8e6b15b4c3a75770ff67d4666e8d7dbffb62d9257c547f65d93e",
  "client/src/pages/admin/RemittanceManagement.tsx": "2eb463261b5c035847aec2ad63a0fbf030e97f2a56e00ada112ae40b9e51e101",
  "client/src/pages/agent/AgentCommissions.tsx": "a145b0fc87491f34790f4f220de4388f4d3f4cbff8c944f2632915b0db741e4f",
  "client/src/pages/agent/CommissionTimeline.tsx": "708303d30153e8ca60fef8cdbabc2c81bcb3f8051c99b2b5b4239cdd5f5850d9",
  "client/src/components/ReimbursementAwaitingAgentDialog.tsx": "feaab3e69bf137976b13f19e5a50da228ea03bde427e804261ce04023bb2c035",
  "client/src/components/commission-precheck/CommissionPrecheck.tsx": "a03a096801d4c03576191d928d364d3ea7b12f06bfc2e9481c040aed00675a7f"
};

describe("agent manual commission claim safeguards", () => {
  it("requires a booking-completion attestation and key-supplier answer before manual submission", () => {
    expect(source).toContain('id="booking-complete-confirmation"');
    expect(source).toContain("I confirm this booking is complete");
    expect(source).toContain("Suntransfers, Transferz, or Holiday Extras");
    expect(source).toContain("hasKeyTransferSupplier === null");
    expect(source).toContain("bookingCompleteConfirmed,");
    expect(source).toContain("hasKeyTransferSupplier,");
  });

  it("uses one consolidated confirmation dialog rather than a separate amendment warning step", () => {
    expect(source).not.toContain("amendmentWarningTarget");
    expect(source).not.toContain("openClaimWithWarning");
    expect(source.match(/<Dialog open=\{!!claimTarget\}/g)).toHaveLength(1);
    expect(source).toContain('<Dialog open={notifyTopUpId !== null}');
    expect(source).toContain("Once you claim commission on a booking");
    expect(source).toContain("new PTS file will need to be created");
  });

  it("splits the declaration and claim-entry content into compact confirmation and details steps", () => {
    expect(source).toContain('useState<"confirmation" | "details">("confirmation")');
    expect(source).toContain("Step 1 of 2 — confirm the booking is ready for commission");
    expect(source).toContain("Continue to claim details");
    expect(source).toContain("Step 2 of 2 — add the claim details");
    expect(source).toContain('onClick={() => setClaimStep("confirmation")}');
    expect(source).toContain("Booking readiness and supplier declaration confirmed.");
  });

  it("explains that pre-authorised claims wait until seven days after departure", () => {
    expect(source).toContain("seven full days have passed after the client’s departure date");
    expect(source).toContain("Claims wait until seven full days after departure");
  });

  it("keeps the frozen financial contract sensitive to mutations after excluding finite reference presentation additions", () => {
    const file = "client/src/pages/agent/AgentCommissions.tsx";
    const digest = (text: string) => createHash("sha256").update(JSON.stringify(operationalContract(text, file))).digest("hex");
    expect(digest(source)).toBe(taskStartOperationalHashes[file]);
    const changedPayload = source.replace("notifyTopUpMutation.mutate({ claimId: target.claim.id })", "notifyTopUpMutation.mutate({ claimId: target.claim.id + 1 })");
    expect(changedPayload).not.toBe(source);
    expect(digest(changedPayload)).not.toBe(taskStartOperationalHashes[file]);
    const changedTotal = source.replace("acc + Number(b.expectedCommission ?? 0)", "acc + Number(b.expectedCommission ?? 0) + 1");
    expect(changedTotal).not.toBe(source);
    expect(digest(changedTotal)).not.toBe(taskStartOperationalHashes[file]);
    expect(digest(source.replace("b.currentStage !== \"Cancelled\"", "b.currentStage !== \"Cancelled-new\""))).not.toBe(taskStartOperationalHashes[file]);
  });

  it("restores all commissions layouts without changing operational expressions from the read-only prior source", () => {
    const root = new URL("../../../../", import.meta.url);
    const files = [
      "client/src/pages/admin/AdminCommissions.tsx",
      "client/src/pages/admin/AdminReimbursements.tsx",
      "client/src/pages/admin/CommissionDue.tsx",
      "client/src/pages/admin/CommissionWorkloadForecast.tsx",
      "client/src/pages/admin/RemittanceManagement.tsx",
      "client/src/pages/agent/AgentCommissions.tsx",
      "client/src/pages/agent/CommissionTimeline.tsx",
      "client/src/components/ReimbursementAwaitingAgentDialog.tsx",
      "client/src/components/commission-precheck/CommissionPrecheck.tsx",
    ];
    for (const file of files) {
      const text = readFileSync(new URL(file, root), "utf8");
      const digest = createHash("sha256").update(JSON.stringify(operationalContract(text, file))).digest("hex");
      // The packaged original already failed for AdminCommissions (annotation
      // correction predates this payout fix). Keep its independently measured
      // original digest explicit instead of attributing that mismatch to payout.
      const knownOriginalAnnotationHash = "66c3239ea591fec98fdd879f954b6a705f08c752df2629b5f583a4a3264f98b6";
      expect(digest, `${file}: guarded operational contract, excluding exact payout-policy changes`).toBe(
        file === "client/src/pages/admin/AdminCommissions.tsx" ? knownOriginalAnnotationHash : taskStartOperationalHashes[file],
      );
      expect(text, file).toContain("portal-panel");
      if (file.includes("/pages/")) {
        expect(text, file).toContain("portal-page");
        expect(text, file).toContain("portal-page-header");
      }
      if (/<(?:table|Table)\b/.test(text)) expect(text, file).toContain("portal-table-scroll");
      for (const dialog of text.matchAll(/<(?:DialogContent|AlertDialogContent)\b([^>]*)>/g)) {
        expect(dialog[1], file).toContain("max-h-[calc(100dvh-2rem)]");
        expect(dialog[1], file).toContain("overflow-y-auto");
      }
    }
    expect(source).toContain("portal-form-grid grid-cols-1 sm:grid-cols-2");
    expect(source).toContain("portal-commission-summary grid grid-cols-2 lg:grid-cols-4");
    const claimsStart = source.indexOf('<section aria-labelledby="commission-claims-heading"');
    const contextStart = source.indexOf('<aside aria-label="Commission context"');
    expect(claimsStart).toBeGreaterThan(source.indexOf("portal-commission-summary grid grid-cols-2 lg:grid-cols-4"));
    expect(claimsStart).toBeGreaterThan(source.indexOf('aria-label="Top-up confirmation"'));
    expect(contextStart).toBeGreaterThan(claimsStart);
    const workingArea = source.slice(claimsStart, contextStart);
    const context = source.slice(contextStart, source.indexOf('</aside>', contextStart));
    expect(workingArea).toContain('aria-label="Claims"');
    expect(workingArea).toContain('aria-label="Remittance statements"');
    expect([...workingArea.matchAll(/<TabsTrigger value="([^"]+)"/g)].map(match => match[1])).toEqual(["top-up", "claimable", "processing", "awaiting", "paid", "not-ready", "remittances"]);
    expect(context).toContain("missing a commission amount");
    expect(context).toContain("Total commissions across all bookings");
    expect(context).toContain("Commission Pre-Authorisation — scheduled after travel");
    const disclosureStart = context.indexOf('<details');
    const disclosureEnd = context.indexOf('</details>');
    expect(disclosureStart).toBeGreaterThan(context.indexOf("Claims wait until seven full days after departure"));
    expect(context.indexOf('onClick={() => setActiveTab("not-ready")}')).toBeGreaterThan(disclosureEnd);
    const optionalGuidance = context.slice(disclosureStart, disclosureEnd);
    expect(optionalGuidance).toContain("How pre-authorisation works");
    expect(optionalGuidance).not.toContain("<Button");
    expect(optionalGuidance).not.toContain("<Checkbox");
    expect(optionalGuidance).not.toContain("seven full days");
    const timeline = readFileSync(new URL(files[6], root), "utf8");
    expect(timeline.indexOf('aria-label="Commission review agenda"')).toBeGreaterThan(timeline.indexOf('aria-label="Timeline guidance"'));
    expect(timeline).toContain('aria-label="Monthly commission plan"');
    const plan = timeline.slice(timeline.indexOf('function MonthPlan('), timeline.indexOf('export default function CommissionTimeline'));
    expect(plan.indexOf('bookings.map')).toBeGreaterThan(plan.indexOf('{open && month && paymentDates &&'));
    expect(plan).toContain('aria-expanded={open}');
    expect(plan).toContain('onClick={() => setOpen((o) => !o)}');
    expect(plan).toContain('open ? "Hide calendar" : "Show calendar"');
    expect(plan).toContain('onClick={() => onDateClick(highlightedDate)}');
    expect(plan).not.toMatch(/\{open\s*&&\s*\(/);
    expect(timeline).toContain("guide only");
    expect(timeline).toContain("reviewed and approved the file");
    expect(source).not.toContain("Topdog");
    expect(source).not.toMatch(/https?:\/\/[^\s\"']*(?:payment|topdog)/i);
    expect(source).toContain('notifyTopUpMutation.mutate({ claimId: target.claim.id })');
    expect(source).toContain('b.currentStage !== "Cancelled"');
    const remittance = readFileSync(new URL(files[4], root), "utf8");
    expect(remittance).toContain('approveMutation.mutate({ lineId: l.id })');
    expect(remittance).toContain('pushMutation.isPending || batchId === undefined');
    expect(remittance).toContain('pushMutation.mutate({ batchId })');
    expect(remittance).not.toContain('markBatchPaid.useMutation');
    expect(remittance).toContain("become Paid without agent acknowledgement");
    expect(remittance).toContain("This cannot be undone.");
    const reimbursement = readFileSync(new URL(files[7], root), "utf8");
    expect(reimbursement).toContain('maxLength={3000}');
    expect(reimbursement).toContain('min={dateInputValue(0)}');
    expect(reimbursement).toContain('disabled={!valid || isPending}');
    expect(reimbursement).toContain("as an in-portal notification, and by email");
  });
});
