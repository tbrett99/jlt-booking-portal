import {
  businessIdentitySchema,
  type AgreementBusinessIdentity,
} from "@shared/agreement-business-identity";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export type BusinessIdentityDraft = {
  businessType: AgreementBusinessIdentity["businessType"];
  legalName: string;
  tradingName: string;
  businessAddress: string;
  companyNumber: string;
  signerRole: string;
  authorityConfirmed: boolean;
};

/** The actual legal party must be entered, not inferred from a profile or signer. */
export function emptyBusinessIdentity(): BusinessIdentityDraft {
  return {
    businessType: "sole_trader",
    legalName: "",
    tradingName: "",
    businessAddress: "",
    companyNumber: "",
    signerRole: "",
    authorityConfirmed: false,
  };
}

export function readBusinessIdentity(
  draft: BusinessIdentityDraft
): AgreementBusinessIdentity | null {
  const result = businessIdentitySchema.safeParse(draft);
  return result.success ? result.data : null;
}

export function BusinessIdentityForm({
  value,
  onChange,
  disabled = false,
  idPrefix = "business-identity",
  testOnly = false,
}: {
  value: BusinessIdentityDraft;
  onChange: (value: BusinessIdentityDraft) => void;
  disabled?: boolean;
  idPrefix?: string;
  testOnly?: boolean;
}) {
  const id = (field: string) => `${idPrefix}-${field}`;
  const edit = (fields: Partial<BusinessIdentityDraft>) => {
    onChange({ ...value, ...fields, authorityConfirmed: false });
  };
  return (
    <fieldset disabled={disabled} className="space-y-4 rounded-lg border p-4">
      <legend className="px-1 text-sm font-semibold">
        {testOnly
          ? "Business identity for TEST copies"
          : "Business identity for this agreement"}
      </legend>
      <p id={id("notice")} className="text-sm text-muted-foreground">
        {testOnly
          ? "These supplied identity details appear only in private TEST copies and stay separate from your editable profile. Nothing is saved to your profile or accepted as terms."
          : "These details are frozen with your signed agreement and remain separate from your editable profile. Check the actual legal party before confirming."}
      </p>
      <div className="space-y-1.5">
        <Label htmlFor={id("business-type")}>Business type *</Label>
        <select
          id={id("business-type")}
          value={value.businessType}
          disabled={disabled}
          required
          className="h-9 w-full rounded-md border bg-background px-3 text-sm disabled:opacity-50"
          onChange={event => {
            const businessType = event.target.value;
            if (
              businessType !== "sole_trader" &&
              businessType !== "company" &&
              businessType !== "other"
            )
              return;
            edit({
              businessType,
              companyNumber:
                businessType === "company" ? value.companyNumber : "",
            });
          }}
        >
          <option value="sole_trader">Sole trader</option>
          <option value="company">Company</option>
          <option value="other">Other</option>
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id("legal-name")}>
          {value.businessType === "company"
            ? "Exact registered company name *"
            : "Legal name *"}
        </Label>
        <Input
          id={id("legal-name")}
          value={value.legalName}
          disabled={disabled}
          required
          maxLength={200}
          autoComplete="off"
          aria-describedby={id("legal-name-help")}
          onChange={event => edit({ legalName: event.target.value })}
        />
        <p id={id("legal-name-help")} className="text-xs text-muted-foreground">
          {value.businessType === "sole_trader"
            ? "Enter your full personal legal name. You can add an optional trading-as brand below."
            : value.businessType === "company"
              ? "Enter the exact registered company name and its company number, not just a brand."
              : "Enter the full legal name of the party entering this agreement."}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id("trading-name")}>
          Trading name / brand (optional)
        </Label>
        <Input
          id={id("trading-name")}
          value={value.tradingName}
          disabled={disabled}
          maxLength={200}
          autoComplete="off"
          onChange={event => edit({ tradingName: event.target.value })}
        />
      </div>
      {value.businessType === "company" && (
        <div className="space-y-1.5">
          <Label htmlFor={id("company-number")}>Company number *</Label>
          <Input
            id={id("company-number")}
            value={value.companyNumber}
            disabled={disabled}
            required
            maxLength={50}
            autoComplete="off"
            onChange={event => edit({ companyNumber: event.target.value })}
          />
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor={id("business-address")}>
          Business / registered address *
        </Label>
        <Textarea
          id={id("business-address")}
          value={value.businessAddress}
          disabled={disabled}
          required
          maxLength={1000}
          autoComplete="off"
          rows={3}
          onChange={event => edit({ businessAddress: event.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id("signer-role")}>Your role / capacity *</Label>
        <Input
          id={id("signer-role")}
          value={value.signerRole}
          disabled={disabled}
          required
          maxLength={100}
          autoComplete="off"
          placeholder="e.g. Owner, Director, Partner"
          onChange={event => edit({ signerRole: event.target.value })}
        />
      </div>
      <div className="flex items-start gap-3">
        <input
          id={id("authority-confirmed")}
          type="checkbox"
          checked={value.authorityConfirmed}
          disabled={disabled}
          required
          className="mt-0.5 shrink-0"
          onChange={event =>
            onChange({ ...value, authorityConfirmed: event.target.checked })
          }
        />
        <Label
          htmlFor={id("authority-confirmed")}
          className="text-sm font-normal leading-relaxed"
        >
          {testOnly
            ? "For this TEST only, I confirm the supplied business identity details and my authority to sign for that party. This is not real terms acceptance."
            : "I confirm these business identity details are correct and I have authority to sign this agreement for the named legal party."}
        </Label>
      </div>
    </fieldset>
  );
}
