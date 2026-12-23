import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  V5_SOURCE_PDF_PAGES,
  V5_SOURCE_PDF_SHA256,
  V5_SOURCE_PDF_URL,
} from "@shared/policyDataDecember2026";
import {
  CURRENT_POLICY_REVISION,
  MAY_2026_POLICY_BASELINE,
  NOVEMBER_2026_POLICY_REVISION,
  PRIVACY_POLICY_LAST_UPDATED,
} from "@shared/policy-revision";
import {
  BOOKING_TERMS_LAST_UPDATED,
  BOOKING_TERMS_SOURCE_URL,
} from "@shared/booking-terms";
import { displayDate, safeDocumentUrl, type TermsFeesOverview } from "./model";

const linkClass = "font-medium text-[#25736F] underline underline-offset-4";
function DocumentLink({
  url,
  children,
}: {
  url: string | null | undefined;
  children: ReactNode;
}) {
  const safe = safeDocumentUrl(url);
  return safe ? (
    <a
      className={linkClass}
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  ) : (
    <p className="text-sm text-muted-foreground">
      No downloadable PDF link was supplied. Check the existing document
      workflow.
    </p>
  );
}
export function ApprovedDocuments() {
  return (
    <section
      className="portal-panel space-y-4 p-4 sm:p-6"
      aria-labelledby="approved-reference-title"
    >
      <div>
        <h2 id="approved-reference-title" className="text-lg font-semibold">
          Current approved reference documents
        </h2>
        <p className="text-sm text-muted-foreground">
          Reference content is separate from the live signing campaign and short
          membership template below. An approved reference does not mean it has
          been sent to agents.
        </p>
      </div>
      <div className="rounded-xl border border-[#B6DDD8] bg-[#D9EFEC]/20 p-4 space-y-2">
        <h3 className="font-semibold">Full agent terms — V5, December 2026</h3>
        <p className="text-sm">
          Approved full terms reference ·{" "}
          {CURRENT_POLICY_REVISION.publicationLabel} · {V5_SOURCE_PDF_PAGES}{" "}
          pages
        </p>
        <div className="flex flex-wrap gap-4">
          <DocumentLink url={V5_SOURCE_PDF_URL}>
            Download exact approved V5 PDF
          </DocumentLink>
          <a href={CURRENT_POLICY_REVISION.url} className={linkClass}>
            Read the full web terms
          </a>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <h3 className="font-semibold">Public booking terms</h3>
          <p className="text-sm">Last updated {BOOKING_TERMS_LAST_UPDATED}</p>
          <a href="/bookingterms" className={linkClass}>
            Read public booking terms
          </a>
        </div>
        <div className="space-y-1">
          <h3 className="font-semibold">Privacy policy</h3>
          <p className="text-sm">
            Last updated {PRIVACY_POLICY_LAST_UPDATED} · not part of the V5
            terms revision
          </p>
          <a href="/terms?tab=privacy" className={linkClass}>
            Read privacy policy
          </a>
        </div>
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">
          Archived full terms references
        </h3>
        <div className="flex flex-wrap gap-4 text-sm">
          <a className={linkClass} href={MAY_2026_POLICY_BASELINE.url}>
            May 2026 archive
          </a>
          <a className={linkClass} href={NOVEMBER_2026_POLICY_REVISION.url}>
            November 2026 archive
          </a>
        </div>
      </div>
    </section>
  );
}
export function LiveDocuments({ data }: { data: TermsFeesOverview }) {
  return (
    <section
      className="portal-panel space-y-4 p-4 sm:p-6"
      aria-labelledby="live-documents-title"
    >
      <h2 id="live-documents-title" className="text-lg font-semibold">
        Live document status
      </h2>
      <div className="grid gap-4 lg:grid-cols-2">
        <article className="rounded-xl border p-4 space-y-2">
          <h3 className="font-semibold">Active terms signing campaign</h3>
          {data.activeTerms ? (
            <>
              <p className="font-medium break-words">
                {data.activeTerms.versionLabel}
              </p>
              <p className="text-sm">
                Sent {displayDate(data.activeTerms.sentAt)} · Deadline{" "}
                {data.activeTerms.deadline
                  ? displayDate(data.activeTerms.deadline)
                  : "not set"}
              </p>
              <DocumentLink
                url={
                  "documentUrl" in data.activeTerms &&
                  typeof data.activeTerms.documentUrl === "string"
                    ? data.activeTerms.documentUrl
                    : null
                }
              >
                Download campaign PDF
              </DocumentLink>
              <details className="text-xs">
                <summary className="cursor-pointer">
                  Campaign document reference
                </summary>
                <p className="mt-2 break-all">
                  SHA-256:{" "}
                  {data.activeTerms.documentSha256 ||
                    "Not supplied for this campaign"}
                </p>
              </details>
            </>
          ) : (
            <p className="text-sm">
              No active terms signing campaign was returned by the current
              check.
            </p>
          )}
          <a href="/admin/terms-tracker" className={linkClass}>
            Open Terms Tracker
          </a>
        </article>
        <article className="rounded-xl border p-4 space-y-2">
          <h3 className="font-semibold">
            Short agency and membership PDF template
          </h3>
          {data.activeContract ? (
            <>
              <p className="font-medium break-words">
                {data.activeContract.name}
              </p>
              <p className="text-sm">
                {data.activeContract.isActive
                  ? "Active template"
                  : "Template returned as inactive — check Payment Config"}
              </p>
              <DocumentLink url={data.activeContract.pdfUrl}>
                Download short membership PDF
              </DocumentLink>
            </>
          ) : (
            <p className="text-sm">
              No active short membership PDF template was returned by the
              current check.
            </p>
          )}
          <a href="/crm/payment-config" className={linkClass}>
            Open Payment Config
          </a>
        </article>
      </div>
      <p className="rounded-lg bg-[#D9EFEC]/30 p-3 text-sm">
        <strong>Before uploading:</strong> the existing short-template upload
        workflow activates the new template immediately. Publishing or sending a
        terms campaign is a separate action in Terms Tracker and may notify
        agents. Nothing on this page uploads a PDF, activates a terms campaign
        or sends emails.
      </p>
    </section>
  );
}
export function UpdateChecklist() {
  return (
    <section
      className="portal-panel space-y-4 p-4 sm:p-6"
      aria-labelledby="update-checklist-title"
    >
      <h2 id="update-checklist-title" className="text-lg font-semibold">
        Terms and fees update checklist
      </h2>
      <p className="text-sm text-muted-foreground">
        Use this guide for an approved change. It does not record completion or
        make the changes for you.
      </p>
      <ol className="list-decimal pl-5 space-y-3 text-sm">
        <li>
          <strong>Get the wording approved.</strong> Keep the complete approved
          original full-terms PDF, including every section and appendix.
          Full-text changes require a separately approved original PDF and the
          existing code-update workflow; this page is not an HTML terms editor
          or a PDF uploader.
        </li>
        <li>
          <strong>Check the full web terms.</strong> Arrange the separate update
          to the complete text at{" "}
          <a href="/terms" className={linkClass}>
            Terms &amp; Policies
          </a>{" "}
          and its version reference, then compare it with the approved original
          PDF. A fee publication here does not replace that text or PDF.
        </li>
        <li>
          <strong>Check the short membership PDF.</strong> Where needed, use{" "}
          <a href="/crm/payment-config" className={linkClass}>
            Payment Config
          </a>{" "}
          to update the approved short agency and membership agreement.
          Uploading there activates the template immediately, so only upload
          when ready.
        </li>
        <li>
          <strong>Check all nine fees and the new signup charges.</strong>{" "}
          Prepare the Solo, Duo and Trio joining fees, Business Class monthly
          fees and First Class monthly fees here. Preview all amounts and the
          future London date, then explicitly publish. This controls both future
          contract fees and new signup charges. Check the saved version history
          afterwards; existing signups, subscriptions and individually agreed
          discounts stay unchanged.
        </li>
        <li>
          <strong>Check booking terms and privacy where applicable.</strong> If
          the approved change affects either, arrange their separate updates and
          check the public{" "}
          <a href="/bookingterms" className={linkClass}>
            booking terms
          </a>{" "}
          and{" "}
          <a href="/terms?tab=privacy" className={linkClass}>
            privacy policy
          </a>
          . Do not label the unchanged privacy policy as a new version.
        </li>
        <li>
          <strong>
            Decide separately whether agents need a terms notice or signing
            campaign.
          </strong>{" "}
          Review the approved documents in{" "}
          <a href="/admin/terms-tracker" className={linkClass}>
            Terms Tracker
          </a>{" "}
          before using its publish/send workflow. Fee publication here does not
          activate terms, send emails or change collection dates.
        </li>
      </ol>
      <details className="rounded-lg border p-3 text-sm">
        <summary className="cursor-pointer font-medium">
          Optional source references
        </summary>
        <div className="mt-3 space-y-2 text-xs">
          <p>
            Approved reference: <code>shared/policyDataDecember2026.ts</code> ·
            V5 · {V5_SOURCE_PDF_PAGES} original pages.
          </p>
          <p className="break-all">
            Original V5 PDF SHA-256: {V5_SOURCE_PDF_SHA256}
          </p>
          <p>
            Policy versions and privacy date:{" "}
            <code>shared/policy-revision.ts</code>. Booking text and date:{" "}
            <code>shared/booking-terms.ts</code> ·{" "}
            <a
              href={BOOKING_TERMS_SOURCE_URL}
              className={linkClass}
              target="_blank"
              rel="noopener noreferrer"
            >
              source booking terms
            </a>
            .
          </p>
          <p>
            Live campaigns, templates and fee revisions are read from the
            current admin overview; static references do not prove a live
            document was sent or activated.
          </p>
        </div>
      </details>
      <div className="portal-action-row flex flex-wrap gap-3">
        <Button asChild variant="outline">
          <a href="/admin/terms-tracker">Terms Tracker</a>
        </Button>
        <Button asChild variant="outline">
          <a href="/crm/payment-config">Payment Config</a>
        </Button>
      </div>
    </section>
  );
}
