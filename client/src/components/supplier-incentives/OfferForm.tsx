import { useCallback, useState } from "react";
import {
  RATE_CATEGORY_LABELS,
  type SupplierIncentiveInput,
} from "@shared/supplier-incentives";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { SupplierChoice } from "./SupplierChoice";
import { panelClass, selectClass } from "./model";
import { benefitDirectoryPresentation } from "@shared/benefits-directory";
import { DirectoryFormFields } from "./BenefitDirectory";

export function OfferForm({
  offer: suppliedOffer,
  actorKey,
  pending,
  onChange,
  onSupplierVerified,
  idPrefix = "admin",
  supplierChoices,
}: {
  offer: SupplierIncentiveInput;
  actorKey: string;
  pending: boolean;
  onChange: (offer: SupplierIncentiveInput) => void;
  onSupplierVerified: (id: number | null) => void;
  idPrefix?: string;
  supplierChoices?: { id: number; name: string }[];
}) {
  // Project recognized legacy prose locally; no change event or write on mount.
  const presentation = benefitDirectoryPresentation(suppliedOffer);
  const offer = presentation
    ? { ...suppliedOffer, ...presentation }
    : suppliedOffer;
  const fieldId = (suffix: string) => `${idPrefix}-${suffix}`;
  const [destinationsText, setDestinationsText] = useState(
    offer.destinations.join("; ")
  );
  const verified = useCallback(
    (id: number | null) => onSupplierVerified(id),
    [onSupplierVerified]
  );
  const patch = (value: Partial<SupplierIncentiveInput>) =>
    onChange({ ...offer, ...value });
  const patchOptional = (
    key: "rateCategory" | "lastChecked",
    value: string
  ) => {
    const next = { ...offer };
    if (key === "rateCategory") {
      if (value)
        next.rateCategory = value as SupplierIncentiveInput["rateCategory"];
      else delete next.rateCategory;
      if (next.sourceType === "external_provider" && value !== "hotels")
        next.sustainabilityRating = null;
    } else if (value) next.lastChecked = value;
    else delete next.lastChecked;
    onChange(next);
  };
  const hotel =
    offer.sourceType === "hotel_group" ||
    (offer.sourceType === "external_provider" &&
      offer.rateCategory === "hotels");
  return (
    <fieldset disabled={pending} className="min-w-0 space-y-4 border-0 p-0">
      <legend className="sr-only">Offer details</legend>
      <section className={panelClass} aria-label="Offer identity and source">
        <h3 className="font-semibold">Offer identity &amp; source</h3>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor={fieldId("offer-source")}>Offer source</Label>
            <select
              id={fieldId("offer-source")}
              className={selectClass}
              value={offer.sourceType}
              onChange={event => {
                onSupplierVerified(null);
                const sourceType = event.target.value;
                patch(
                  sourceType === "hotel_group" ||
                    sourceType === "external_provider"
                    ? {
                        sourceType,
                        supplierId: null,
                        supplierName: "",
                        offerType:
                          sourceType === "hotel_group" ||
                          offer.offerType === "customer_promotion"
                            ? "agent_rate"
                            : offer.offerType,
                        sustainabilityRating: null,
                      }
                    : {
                        sourceType: "supplier",
                        supplierId: null,
                        supplierName: "",
                        sustainabilityRating: null,
                      }
                );
              }}
            >
              <option value="supplier">Existing supplier</option>
              <option value="hotel_group">
                Standalone hotel / group (not directly contracted)
              </option>
              <option value="external_provider">
                External travel provider (not directly contracted)
              </option>
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={fieldId("offer-type")}>Offer type</Label>
            <select
              id={fieldId("offer-type")}
              className={selectClass}
              value={offer.offerType}
              onChange={event =>
                patch({
                  offerType: event.target
                    .value as SupplierIncentiveInput["offerType"],
                })
              }
            >
              <option
                value="incentive"
                disabled={offer.sourceType === "hotel_group"}
              >
                Incentive
              </option>
              <option value="agent_rate">Agent rate</option>
              <option
                value="customer_promotion"
                disabled={offer.sourceType !== "supplier"}
              >
                Customer promotion
              </option>
            </select>
          </div>
        </div>
        {offer.sourceType === "supplier" ? (
          supplierChoices ? (
            <div className="space-y-1">
              <Label htmlFor={fieldId("offer-supplier")}>
                Existing supplier
              </Label>
              <select
                id={fieldId("offer-supplier")}
                className={selectClass}
                value={offer.supplierId ?? ""}
                onChange={event => {
                  const supplier = supplierChoices.find(
                    value => value.id === Number(event.target.value)
                  );
                  onSupplierVerified(null);
                  patch({
                    supplierId: supplier?.id ?? null,
                    supplierName: supplier?.name ?? "",
                  });
                }}
              >
                <option value="">Choose an existing supplier</option>
                {supplierChoices.map(supplier => (
                  <option key={supplier.id} value={supplier.id}>
                    {supplier.name}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                Import review uses the safe supplier matching list. Supplier
                activity is checked again when the import is saved.
              </p>
            </div>
          ) : (
            <SupplierChoice
              actorKey={actorKey}
              selectedId={offer.supplierId}
              selectedName={offer.supplierName}
              disabled={pending}
              onVerified={verified}
              onSelect={(supplierId, supplierName) => {
                onSupplierVerified(null);
                patch({ supplierId, supplierName });
              }}
            />
          )
        ) : (
          <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/40 p-3">
            <p className="text-sm font-medium">
              Not directly contracted with JLT
            </p>
            <p className="text-xs text-muted-foreground">
              This{" "}
              {offer.sourceType === "hotel_group"
                ? "standalone hotel/group"
                : "external provider"}{" "}
              offer does not create a supplier record or enter normal booking,
              commission, preferred-partner or login workflows.
            </p>
            <div className="space-y-1">
              <Label htmlFor={fieldId("offer-group-name")}>
                {offer.sourceType === "hotel_group"
                  ? "Hotel / group name *"
                  : "External provider name *"}
              </Label>
              <Input
                id={fieldId("offer-group-name")}
                required
                maxLength={160}
                value={offer.supplierName}
                onChange={event => patch({ supplierName: event.target.value })}
              />
            </div>
            {hotel && (
              <div className="space-y-1">
                <Label htmlFor={fieldId("offer-sustainability")}>
                  Known sustainability rating (optional)
                </Label>
                <Input
                  id={fieldId("offer-sustainability")}
                  maxLength={200}
                  value={offer.sustainabilityRating ?? ""}
                  onChange={event =>
                    patch({ sustainabilityRating: event.target.value || null })
                  }
                />
                <p className="text-xs text-muted-foreground">
                  Enter only a known, confirmed rating. Leave blank if unknown;
                  no rating is shown to agents.
                </p>
              </div>
            )}
          </div>
        )}
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor={fieldId("offer-category")}>
              Rate category (optional)
            </Label>
            <select
              id={fieldId("offer-category")}
              className={selectClass}
              value={offer.rateCategory ?? ""}
              onChange={event =>
                patchOptional("rateCategory", event.target.value)
              }
            >
              <option value="">Not recorded</option>
              {Object.entries(RATE_CATEGORY_LABELS).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={fieldId("offer-last-checked")}>
              {offer.directory
                ? "Source-supplied checked date (optional)"
                : "Last checked (optional)"}
            </Label>
            <Input
              id={fieldId("offer-last-checked")}
              type="date"
              value={offer.lastChecked ?? ""}
              onChange={event =>
                patchOptional("lastChecked", event.target.value)
              }
              aria-describedby={fieldId("offer-last-checked-help")}
            />
            <p
              id={fieldId("offer-last-checked-help")}
              className="text-xs text-muted-foreground"
            >
              {offer.directory
                ? "This date is source-supplied, not independently verified and not a guarantee of current eligibility or availability. Leave blank if not supplied."
                : "Record an actual check date only. This is not a guarantee of current eligibility or availability. Leave blank if not checked."}
            </p>
          </div>
        </div>
        {offer.directory && (
          <div className="space-y-3 rounded-lg border border-teal-100 bg-teal-50/40 p-3">
            <h4 className="text-sm font-semibold">Programme context</h4>
            <p className="text-xs text-muted-foreground">
              Keep the original source provider even when linking this offer to
              a supplier. Source wording does not establish JLT accreditation or
              current eligibility.
            </p>
            <DirectoryFormFields
              directory={offer.directory}
              group="context"
              idPrefix={idPrefix}
              onChange={directory => patch({ directory })}
            />
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor={fieldId("offer-title")}>Offer title *</Label>
          <Input
            id={fieldId("offer-title")}
            required
            maxLength={160}
            value={offer.title}
            onChange={event => patch({ title: event.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={fieldId("offer-details")}>
            {offer.directory ? "What you get" : "Benefit / offer details"}
          </Label>
          <Textarea
            id={fieldId("offer-details")}
            maxLength={4000}
            rows={4}
            value={offer.details}
            onChange={event => patch({ details: event.target.value })}
          />
          <p className="text-xs text-muted-foreground">
            Required to publish. Drafts may be unfinished. Plain text only.
          </p>
        </div>
        <div className="space-y-1">
          <Label htmlFor={fieldId("offer-destinations")}>
            Destinations (semicolon-separated)
          </Label>
          <Input
            id={fieldId("offer-destinations")}
            maxLength={1620}
            value={destinationsText}
            onChange={event => {
              setDestinationsText(event.target.value);
              patch({ destinations: event.target.value.split(";") });
            }}
          />
          <p className="text-xs text-muted-foreground">
            Up to 20 destinations, each 80 characters.
          </p>
        </div>
      </section>
      <section className={panelClass} aria-label="Offer validity">
        <h3 className="font-semibold">Booking &amp; travel validity</h3>
        {offer.directory && (
          <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/50 p-3">
            <DirectoryFormFields
              directory={offer.directory}
              group="review"
              idPrefix={idPrefix}
              onChange={directory => patch({ directory })}
            />
            <p className="text-xs text-muted-foreground">
              Keep source review / expiry caveats as supplied context. Do not
              convert them into booking or travel dates without separately
              confirmed validity.
            </p>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Published offers are visible ahead of a future booking window as
          Upcoming; booking has not yet started. Expired offers are hidden using
          UK dates. Leave an end date blank for ongoing offers. Travel / stay
          dates are separate.
        </p>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          {(
            [
              { key: "bookingFrom", label: "Booking / registration from" },
              { key: "bookingUntil", label: "Booking / registration until" },
              { key: "travelFrom", label: "Travel / stay from" },
              { key: "travelUntil", label: "Travel / stay until" },
            ] as const
          ).map(({ key, label }) => (
            <div key={key} className="space-y-1">
              <Label htmlFor={fieldId(`offer-${key}`)}>{label}</Label>
              <Input
                id={fieldId(`offer-${key}`)}
                type="date"
                value={offer[key] ?? ""}
                onChange={event => patch({ [key]: event.target.value || null })}
              />
            </div>
          ))}
        </div>
      </section>
      <section className={panelClass} aria-label="Eligibility and offer access">
        <h3 className="font-semibold">Eligibility &amp; access</h3>
        {offer.directory && (
          <h4 className="text-sm font-semibold">Who qualifies</h4>
        )}
        <div className="space-y-1">
          <Label htmlFor={fieldId("offer-eligibility")}>
            {offer.directory
              ? "Accreditation / eligibility"
              : "Eligibility & exclusions"}
          </Label>
          <Textarea
            id={fieldId("offer-eligibility")}
            rows={3}
            maxLength={2000}
            value={offer.eligibility}
            onChange={event => patch({ eligibility: event.target.value })}
          />
        </div>
        {offer.directory && (
          <DirectoryFormFields
            directory={offer.directory}
            group="eligibility"
            idPrefix={idPrefix}
            onChange={directory => patch({ directory })}
          />
        )}
        <div className="space-y-1">
          <Label htmlFor={fieldId("offer-instructions")}>
            {offer.directory
              ? "How to claim"
              : "How to access / register / book"}
          </Label>
          <Textarea
            id={fieldId("offer-instructions")}
            rows={4}
            maxLength={3000}
            value={offer.accessInstructions}
            onChange={event =>
              patch({ accessInstructions: event.target.value })
            }
          />
          <p className="text-xs text-muted-foreground">
            Instructions and eligibility are required to publish and will be
            visible to agents. Do not store passwords or admin credentials here.
            Supplier login access remains in{" "}
            <a
              href="/suppliers"
              target="_blank"
              rel="noopener noreferrer"
              className="text-teal-800 underline"
            >
              existing Supplier Directory controls
            </a>
            ; publishing does not grant a login.
          </p>
        </div>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor={fieldId("offer-code")}>
              Booking code (optional)
            </Label>
            <Input
              id={fieldId("offer-code")}
              maxLength={160}
              value={offer.bookingCode ?? ""}
              onChange={event =>
                patch({ bookingCode: event.target.value || null })
              }
            />
            <p className="text-xs text-muted-foreground">
              Linked codes follow existing supplier credential-stage controls
              and are omitted from resource-only views.
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor={fieldId("offer-website")}>
              Offer website (optional)
            </Label>
            <Input
              id={fieldId("offer-website")}
              maxLength={2000}
              value={offer.accessUrl ?? ""}
              onChange={event =>
                patch({ accessUrl: event.target.value || null })
              }
              placeholder="https://"
            />
            <p className="text-xs text-muted-foreground">
              Absolute http(s) only, without embedded credentials.
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor={fieldId("offer-contact-name")}>
              Contact / team (optional)
            </Label>
            <Input
              id={fieldId("offer-contact-name")}
              maxLength={120}
              value={offer.contactName ?? ""}
              onChange={event =>
                patch({ contactName: event.target.value || null })
              }
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={fieldId("offer-contact-email")}>
              Contact email (optional)
            </Label>
            <Input
              id={fieldId("offer-contact-email")}
              maxLength={120}
              value={offer.contactEmail ?? ""}
              onChange={event =>
                patch({ contactEmail: event.target.value || null })
              }
            />
          </div>
        </div>
      </section>
      {offer.directory && (
        <section className={panelClass} aria-label="Directory source and notes">
          <h3 className="font-semibold">Source &amp; notes</h3>
          <p className="text-xs text-muted-foreground">
            Source references are evidence, not a confirmed booking route. These
            source claims, quality and checked dates are not independently
            verified.
          </p>
          <DirectoryFormFields
            directory={offer.directory}
            group="source"
            idPrefix={idPrefix}
            onChange={directory => patch({ directory })}
          />
        </section>
      )}
      <section className={panelClass} aria-label="Publication status">
        <div className="space-y-1">
          <Label htmlFor={fieldId("offer-status")}>Status</Label>
          <select
            id={fieldId("offer-status")}
            className={selectClass}
            value={offer.status}
            onChange={event =>
              patch({
                status: event.target.value as SupplierIncentiveInput["status"],
              })
            }
          >
            <option value="draft">Draft — private to administrators</option>
            <option value="published">
              Published — live or upcoming, until booking expiry
            </option>
            {offer.status === "archived" && (
              <option value="archived">Archived</option>
            )}
          </select>
        </div>
        <p className="text-xs text-muted-foreground">
          Selecting Published does not write anything. Use the Publish offer
          button to save that status explicitly. No email, enrolment or
          supplier-account change is triggered.
        </p>
      </section>
    </fieldset>
  );
}
