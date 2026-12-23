import { useCallback, useState } from "react";
import type { SupplierIncentiveInput } from "@shared/supplier-incentives";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { SupplierChoice } from "./SupplierChoice";
import { panelClass, selectClass } from "./model";

export function OfferForm({
  offer,
  actorKey,
  pending,
  onChange,
  onSupplierVerified,
}: {
  offer: SupplierIncentiveInput;
  actorKey: string;
  pending: boolean;
  onChange: (offer: SupplierIncentiveInput) => void;
  onSupplierVerified: (id: number | null) => void;
}) {
  const [destinationsText, setDestinationsText] = useState(
    offer.destinations.join("; ")
  );
  const verified = useCallback(
    (id: number | null) => onSupplierVerified(id),
    [onSupplierVerified]
  );
  const patch = (value: Partial<SupplierIncentiveInput>) =>
    onChange({ ...offer, ...value });
  return (
    <fieldset disabled={pending} className="min-w-0 space-y-4 border-0 p-0">
      <legend className="sr-only">Offer details</legend>
      <section className={panelClass} aria-label="Offer identity and source">
        <h3 className="font-semibold">Offer identity &amp; source</h3>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="admin-offer-source">Offer source</Label>
            <select
              id="admin-offer-source"
              className={selectClass}
              value={offer.sourceType}
              onChange={event => {
                onSupplierVerified(null);
                patch(
                  event.target.value === "hotel_group"
                    ? {
                        sourceType: "hotel_group",
                        supplierId: null,
                        supplierName: "",
                        offerType: "agent_rate",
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
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="admin-offer-type">Offer type</Label>
            <select
              id="admin-offer-type"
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
                disabled={offer.sourceType === "hotel_group"}
              >
                Customer promotion
              </option>
            </select>
          </div>
        </div>
        {offer.sourceType === "supplier" ? (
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
        ) : (
          <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/40 p-3">
            <p className="text-sm font-medium">
              Not directly contracted with JLT
            </p>
            <p className="text-xs text-muted-foreground">
              This standalone hotel/group offer does not create a supplier
              record or enter normal booking, commission, preferred-partner or
              login workflows.
            </p>
            <div className="space-y-1">
              <Label htmlFor="admin-offer-group-name">
                Hotel / group name *
              </Label>
              <Input
                id="admin-offer-group-name"
                required
                maxLength={160}
                value={offer.supplierName}
                onChange={event => patch({ supplierName: event.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="admin-offer-sustainability">
                Known sustainability rating (optional)
              </Label>
              <Input
                id="admin-offer-sustainability"
                maxLength={200}
                value={offer.sustainabilityRating ?? ""}
                onChange={event =>
                  patch({ sustainabilityRating: event.target.value || null })
                }
              />
              <p className="text-xs text-muted-foreground">
                Enter only a verified rating. Leave blank if unknown; agents see
                Not provided.
              </p>
            </div>
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor="admin-offer-title">Offer title *</Label>
          <Input
            id="admin-offer-title"
            required
            maxLength={160}
            value={offer.title}
            onChange={event => patch({ title: event.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="admin-offer-details">Benefit / offer details</Label>
          <Textarea
            id="admin-offer-details"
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
          <Label htmlFor="admin-offer-destinations">
            Destinations (semicolon-separated)
          </Label>
          <Input
            id="admin-offer-destinations"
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
        <p className="text-xs text-muted-foreground">
          Published offers appear only within their booking window, inclusive of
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
              <Label htmlFor={`admin-offer-${key}`}>{label}</Label>
              <Input
                id={`admin-offer-${key}`}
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
        <div className="space-y-1">
          <Label htmlFor="admin-offer-eligibility">
            Eligibility &amp; exclusions
          </Label>
          <Textarea
            id="admin-offer-eligibility"
            rows={3}
            maxLength={2000}
            value={offer.eligibility}
            onChange={event => patch({ eligibility: event.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="admin-offer-instructions">
            How to access / register / book
          </Label>
          <Textarea
            id="admin-offer-instructions"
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
            <Label htmlFor="admin-offer-code">Booking code (optional)</Label>
            <Input
              id="admin-offer-code"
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
            <Label htmlFor="admin-offer-website">
              Offer website (optional)
            </Label>
            <Input
              id="admin-offer-website"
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
            <Label htmlFor="admin-offer-contact-name">
              Contact / team (optional)
            </Label>
            <Input
              id="admin-offer-contact-name"
              maxLength={120}
              value={offer.contactName ?? ""}
              onChange={event =>
                patch({ contactName: event.target.value || null })
              }
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="admin-offer-contact-email">
              Contact email (optional)
            </Label>
            <Input
              id="admin-offer-contact-email"
              maxLength={120}
              value={offer.contactEmail ?? ""}
              onChange={event =>
                patch({ contactEmail: event.target.value || null })
              }
            />
          </div>
        </div>
      </section>
      <section className={panelClass} aria-label="Publication status">
        <div className="space-y-1">
          <Label htmlFor="admin-offer-status">Status</Label>
          <select
            id="admin-offer-status"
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
              Published — shown in active booking window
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
