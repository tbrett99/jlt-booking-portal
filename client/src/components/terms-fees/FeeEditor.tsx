import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FeePreviewTable } from "./FeeTables";
import {
  displayDate,
  draftFrom,
  feeColumns,
  membershipLabel,
  minimumEffectiveDate,
  parsePounds,
  pricesFrom,
  validDate,
  type FeesOverview,
  type PublishFeesInput,
} from "./model";

export function FeeEditor({
  fees,
  owner,
  disabled,
  pending,
  uncertain,
  publish,
}: {
  fees: FeesOverview;
  owner: string;
  disabled: boolean;
  pending: boolean;
  uncertain: boolean;
  publish: (input: PublishFeesInput) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => draftFrom(fees.current));
  const [base, setBase] = useState(() => ({
    owner,
    revision: fees.revision,
    current: fees.current,
  }));
  const [effectiveDate, setEffectiveDate] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<PublishFeesInput | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [validation, setValidation] = useState("");
  const stale = base.owner !== owner || base.revision !== fees.revision;
  const blocked = disabled || pending || uncertain || stale;
  const minimum = minimumEffectiveDate(fees);
  const invalidatePreview = () => {
    setPreview(null);
    setConfirmed(false);
    setValidation("");
  };
  const validate = (): PublishFeesInput | null => {
    const prices = pricesFrom(draft);
    if (!prices) {
      setValidation(
        "Enter all nine fees in pounds, from £0.01 to £999,999.99, with no more than two decimal places."
      );
      return null;
    }
    for (const column of feeColumns) {
      if (
        prices[1][column.key] < prices[0][column.key] ||
        prices[2][column.key] < prices[0][column.key]
      ) {
        setValidation(
          `Duo and Trio ${column.label.toLowerCase()} fees must each be at least the Solo amount. Business Class and First Class amounts can be set independently.`
        );
        return null;
      }
    }
    if (
      !validDate(effectiveDate) ||
      effectiveDate < minimumEffectiveDate(fees)
    ) {
      setValidation(
        `Choose ${displayDate(minimumEffectiveDate(fees))} or later. The date must be at least tomorrow in London and after every published effective date.`
      );
      return null;
    }
    if (!reason.trim() || reason.trim().length > 1000) {
      setValidation("Enter a reason for the change (1–1000 characters).");
      return null;
    }
    return {
      expectedRevision: base.revision,
      prices,
      effectiveDate,
      reason: reason.trim(),
      confirmed: true,
    };
  };
  return (
    <section
      className="portal-panel space-y-5 p-4 sm:p-6"
      aria-labelledby="fee-editor-title"
    >
      <div className="space-y-2">
        <h2 id="fee-editor-title" className="text-lg font-semibold">
          Prepare future membership fees
        </h2>
        <p className="text-sm text-muted-foreground">
          These controls set both the fees shown in future contracts and the
          prices charged for new signups from the effective date. All nine fees
          are in GBP and include VAT.
        </p>
        <p className="rounded-lg bg-[#D9EFEC]/30 p-3 text-sm">
          Existing signups, including signups already underway, signed
          agreements, subscriptions, discounts and legacy rates are not changed.
          Collection dates are not changed. This does not activate terms or send
          emails.
        </p>
      </div>
      {stale && (
        <div role="alert" className="rounded-lg border p-3 space-y-2 text-sm">
          <p>
            The fee revision has changed since this draft was started. Your
            draft is kept for reference but cannot be published. Compare it with
            the refreshed schedule and history, then start a new draft.
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={disabled || pending}
            onClick={() => {
              setDraft(draftFrom(fees.current));
              setBase({
                owner,
                revision: fees.revision,
                current: fees.current,
              });
              setEffectiveDate("");
              setReason("");
              invalidatePreview();
            }}
          >
            Start a new draft from refreshed fees
          </Button>
        </div>
      )}
      <fieldset disabled={blocked} className="space-y-4 min-w-0">
        <legend className="sr-only">Nine future membership fees</legend>
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-3">
          {(["solo", "duo", "trio"] as const).map(membership => (
            <fieldset
              key={membership}
              className="min-w-0 rounded-xl border p-4 space-y-3"
            >
              <legend className="px-1 font-semibold">
                {membershipLabel(membership)}
              </legend>
              {feeColumns.map(column => {
                const id = `fee-${membership}-${column.key}`;
                const invalid =
                  !!validation &&
                  parsePounds(draft[membership][column.key]) === null;
                return (
                  <div key={column.key} className="space-y-1.5">
                    <Label htmlFor={id}>
                      {membershipLabel(membership)} {column.label} (£)
                    </Label>
                    <Input
                      id={id}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={draft[membership][column.key]}
                      aria-invalid={invalid}
                      aria-describedby={
                        invalid
                          ? "fee-validation fee-amount-help"
                          : "fee-amount-help"
                      }
                      onChange={event => {
                        setDraft(previous => ({
                          ...previous,
                          [membership]: {
                            ...previous[membership],
                            [column.key]: event.target.value,
                          },
                        }));
                        invalidatePreview();
                      }}
                    />
                  </div>
                );
              })}
            </fieldset>
          ))}
        </div>
        <p id="fee-amount-help" className="text-xs text-muted-foreground">
          Enter pounds only, without a £ sign or commas. Minimum £0.01; maximum
          £999,999.99. Up to two decimal places.
        </p>
        <p className="text-xs text-muted-foreground">
          For each fee, Duo and Trio must each be at least Solo. Business Class
          and First Class can be set independently; their increases do not have
          to match.
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="fee-effective-date">
              Effective date (Europe/London)
            </Label>
            <Input
              id="fee-effective-date"
              type="date"
              min={minimum}
              value={effectiveDate}
              aria-describedby="fee-date-help"
              onChange={event => {
                setEffectiveDate(event.target.value);
                invalidatePreview();
              }}
            />
            <p id="fee-date-help" className="text-xs text-muted-foreground">
              Earliest date: {displayDate(minimum)}. At least tomorrow in
              London, and strictly after the last published effective date.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fee-reason">Reason for this fee version</Label>
            <Textarea
              id="fee-reason"
              rows={3}
              maxLength={1000}
              value={reason}
              onChange={event => {
                setReason(event.target.value);
                invalidatePreview();
              }}
            />
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-auto min-h-10 whitespace-normal"
          onClick={() => {
            const input = validate();
            if (input) {
              setPreview(input);
              setConfirmed(false);
              setValidation("");
            }
          }}
        >
          Preview fee changes
        </Button>
      </fieldset>
      {validation && (
        <p id="fee-validation" role="alert" className="text-sm">
          {validation}
        </p>
      )}
      {preview && !stale && (
        <section
          className="rounded-xl border border-[#B6DDD8] bg-[#D9EFEC]/20 p-4 space-y-4"
          aria-labelledby="fee-preview-title"
        >
          <h3 id="fee-preview-title" className="font-semibold">
            Review before publishing
          </h3>
          <p className="text-sm">
            Effective {displayDate(preview.effectiveDate)} (Europe/London) ·
            Based on revision {preview.expectedRevision}
          </p>
          <p className="text-sm whitespace-pre-wrap break-words">
            Reason: {preview.reason}
          </p>
          <FeePreviewTable current={base.current} prices={preview.prices} />
          <p className="text-sm">
            All fees include VAT. Both future contract fees and new signup
            charges will use this schedule from the effective date. No signups
            already underway, agreements, subscriptions, discounts, legacy rates
            or collection dates will be changed. No terms activation or emails
            will be triggered.
          </p>
          <label
            htmlFor="fee-confirm-publish"
            className="flex items-start gap-3 text-sm"
          >
            <input
              id="fee-confirm-publish"
              type="checkbox"
              className="mt-1 h-4 w-4 shrink-0 accent-[#25736F]"
              checked={confirmed}
              disabled={blocked}
              onChange={event => setConfirmed(event.target.checked)}
            />
            <span>
              I have reviewed all nine amounts and the effective date, and
              approve publishing this future fee version.
            </span>
          </label>
          <div className="portal-action-row flex flex-wrap gap-3">
            <Button
              type="button"
              className="h-auto min-h-10 whitespace-normal"
              disabled={blocked || !confirmed}
              onClick={() => {
                // Recheck date and exact current draft on this click, not on a timer.
                const checked = validate();
                if (
                  !checked ||
                  JSON.stringify(checked) !== JSON.stringify(preview)
                ) {
                  setPreview(null);
                  setConfirmed(false);
                  return;
                }
                setConfirmed(false);
                void publish(preview);
              }}
            >
              {pending ? "Publishing…" : "Publish future fee version"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={invalidatePreview}
            >
              Back to editing
            </Button>
          </div>
        </section>
      )}
      <p className="text-xs text-muted-foreground">
        Drafts are held only on this page. There is no autosave or automatic
        publishing.
      </p>
    </section>
  );
}
