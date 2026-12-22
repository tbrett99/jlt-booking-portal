import { useEffect, useRef, useState } from "react";
import SignatureCanvas from "react-signature-canvas";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AlertTriangle, FileSignature, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import {
  DrawnSignature,
  SigningPdfViewer,
  useAgreementActor,
} from "@/components/signed-agreements/AgreementUi";

import {
  BusinessIdentityForm,
  emptyBusinessIdentity,
  readBusinessIdentity,
} from "@/components/signed-agreements/BusinessIdentityForm";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";
import {
  FeeSchedule,
  isCurrentAgreementFeeSchedule,
  readAgreementFeeSchedule,
} from "@/components/signed-agreements/FeeSchedule";

const TERMS_SUMMARY = `By signing below, you confirm that you have read and understood the updated JLT Group Membership Agreement (including all Appendices) in full, and you agree to be bound by its terms and conditions, effective 30 days from the date of verbal notice (12 May 2026).

Key updates in this version include:
• Section 43 — Minimum Margin: Updated to 6% gross (including VAT on commission). Each agent receives two Family & Friends vouchers annually permitting sales below this threshold.
• Section 26.4.1 — Commission Eligibility: Commission may only be claimed when the client has paid in full, all suppliers have been paid, and departure is no more than 12 weeks away.
• Section 9.2.1 — Data Protection: Agents must register with the ICO as a data controller.

The full updated terms are available in the Terms & Policies section of the portal.`;

export function TermsSigningBanner() {
  const actor = useAgreementActor();
  const [modalOpen, setModalOpen] = useState(false);
  const [signedName, setSignedName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [hasDrawn, setHasDrawn] = useState(false);
  const [businessIdentityDraft, setBusinessIdentityDraft] = useState(
    emptyBusinessIdentity
  );
  const [signedOwner, setSignedOwner] = useState<string | null>(null);
  const signatureRef = useRef<SignatureCanvas>(null);
  const utils = trpc.useUtils();
  const { data: status, isLoading } = useOwnedCallQuery(
    actor.key,
    () => utils.client.terms.getStatus.query(),
    actor.ownAgent
  );
  const version = status?.activeVersion;
  const frozen = !!(version?.documentSha256 || version?.documentUrl);
  const feeSchedule = frozen
    ? readAgreementFeeSchedule(version?.feeSchedule)
    : null;
  const feeReady = isCurrentAgreementFeeSchedule(feeSchedule);
  const owner = `${actor.key}:${version?.id}:${version?.documentSha256 ?? "legacy"}${frozen ? `:${JSON.stringify(feeSchedule)}` : ""}`;
  const current = useRef(owner);
  current.current = owner;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setModalOpen(false);
    setSignedName("");
    setAgreed(false);
    setHasDrawn(false);
    setBusinessIdentityDraft(emptyBusinessIdentity());
    signatureRef.current?.clear();
  }, [owner]);
  const signMutation = trpc.terms.sign.useMutation({ retry: false });
  if (
    !actor.user ||
    actor.user.role !== "agent" ||
    isLoading ||
    !status?.hasActiveTerm ||
    status.hasSigned ||
    signedOwner === owner
  )
    return null;
  const deadline = version?.deadline
    ? new Date(version.deadline).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : null;
  const frozenReady =
    !!version?.id &&
    !!version?.documentUrl &&
    !!version?.documentSha256 &&
    /^[a-f0-9]{64}$/i.test(version.documentSha256);
  const businessIdentity = readBusinessIdentity(businessIdentityDraft);
  const canSign =
    actor.ownAgent &&
    signedName.trim().length >= 2 &&
    agreed &&
    (!frozen || (frozenReady && feeReady && hasDrawn && !!businessIdentity));
  const handleSign = async () => {
    if (
      !canSign ||
      signMutation.isPending ||
      (frozen && (!businessIdentity || !feeSchedule))
    )
      return;
    if (frozen && (!signatureRef.current || signatureRef.current.isEmpty())) {
      setHasDrawn(false);
      toast.error("Please draw your signature.");
      return;
    }
    const submittedOwner = owner;
    try {
      const result = await signMutation.mutateAsync({
        signedName: signedName.trim(),
        signatureImage: frozen
          ? signatureRef.current!.toDataURL("image/png")
          : undefined,
        signingUserAgent: navigator.userAgent,
        ...(frozen && businessIdentity && feeSchedule
          ? {
              termsVersionId: version!.id,
              documentSha256: version!.documentSha256!,
              feeScheduleVersion: feeSchedule.version,
              consentConfirmed: true,
              businessIdentity,
            }
          : {}),
      });
      if (!mounted.current || current.current !== submittedOwner) return;
      if (result.success) {
        setSignedOwner(submittedOwner);
        setModalOpen(false);
        toast.success("Thank you — your signature has been recorded.");
      }
    } catch (error: any) {
      if (mounted.current && current.current === submittedOwner)
        toast.error(
          error.message ||
            "Signature could not be recorded. Review the current document before trying again."
        );
    }
  };
  return (
    <>
      <div className="bg-amber-50 border-b border-amber-200 px-4 py-2.5 flex items-center gap-3">
        <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
        <p className="text-sm text-amber-800 flex-1">
          <strong>Action Required: Updated Terms &amp; Conditions</strong> — Our
          membership agreement has been updated
          {deadline ? ` and must be acknowledged by ${deadline}` : ""}. Please
          review and sign.
        </p>
        <Button
          size="sm"
          variant="outline"
          className="shrink-0 border-amber-400 text-amber-800 hover:bg-amber-100 bg-amber-50"
          onClick={() => setModalOpen(true)}
        >
          <FileSignature className="h-3.5 w-3.5 mr-1.5" />
          Review &amp; Sign
        </Button>
      </div>
      <Dialog
        open={modalOpen}
        onOpenChange={open => {
          if (!signMutation.isPending) setModalOpen(open);
        }}
      >
        <DialogContent className="max-w-3xl w-full max-h-[90dvh] overflow-y-auto">
          <DialogHeader className="border-b pb-4">
            <DialogTitle className="flex items-center gap-2 text-lg">
              <FileSignature className="h-5 w-5 text-primary" />
              Updated Membership Agreement — {version?.versionLabel}
            </DialogTitle>
            {deadline && (
              <p className="text-sm text-muted-foreground">
                Please sign by <strong>{deadline}</strong>
              </p>
            )}
          </DialogHeader>
          <div className="space-y-5 py-2">
            {frozen ? (
              <SigningPdfViewer
                url={version?.documentUrl ?? null}
                label={`Exact terms PDF — ${version?.versionLabel}`}
                hash={version?.documentSha256 ?? undefined}
              />
            ) : (
              <>
                <div className="bg-muted/50 rounded-lg p-4 text-sm leading-relaxed whitespace-pre-line">
                  {TERMS_SUMMARY}
                </div>
                <p className="text-sm text-muted-foreground">
                  You can read the full updated terms in the{" "}
                  <a
                    href="/terms?version=2026-05"
                    className="underline text-primary"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Terms &amp; Policies
                  </a>{" "}
                  section of the portal.
                </p>
              </>
            )}
            {actor.denied && (
              <p role="alert" className="text-sm text-muted-foreground">
                Signing is read-only for this session. Sign in to your own agent
                account to accept.
              </p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="signedName">Full name *</Label>
              <Input
                id="signedName"
                placeholder="Type your full legal name"
                value={signedName}
                onChange={event => setSignedName(event.target.value)}
                disabled={actor.denied || signMutation.isPending}
                autoComplete="name"
                className="max-w-sm"
              />
            </div>
            {frozen && (
              <BusinessIdentityForm
                value={businessIdentityDraft}
                onChange={setBusinessIdentityDraft}
                disabled={actor.denied || signMutation.isPending}
                idPrefix="terms-business-identity"
              />
            )}
            {frozen && (
              <DrawnSignature
                signatureRef={signatureRef}
                onChange={setHasDrawn}
                disabled={actor.denied || signMutation.isPending}
              />
            )}
            {frozen && <FeeSchedule schedule={feeSchedule} />}
            <div className="flex items-start gap-3 border rounded-lg p-4 bg-[#D9EFEC]/20">
              <Checkbox
                id="agree-terms"
                checked={agreed}
                onCheckedChange={value => setAgreed(value === true)}
                disabled={
                  actor.denied ||
                  signMutation.isPending ||
                  (frozen && !feeReady)
                }
                className="mt-0.5 shrink-0"
              />
              <Label
                htmlFor="agree-terms"
                className="text-sm font-normal cursor-pointer leading-relaxed"
              >
                I confirm that I have read and understood{" "}
                {frozen
                  ? `the exact PDF for ${version?.versionLabel}`
                  : "the updated JLT Group Membership Agreement"}{" "}
                {frozen && "and the membership fee schedule shown above "}
                in full, and I agree to be bound by its terms and conditions.
              </Label>
            </div>
            <div className="flex justify-end gap-3 pt-2 border-t">
              <Button
                variant="ghost"
                disabled={signMutation.isPending}
                onClick={() => setModalOpen(false)}
              >
                Remind me later
              </Button>
              <Button
                onClick={handleSign}
                disabled={signMutation.isPending || !canSign}
              >
                {signMutation.isPending ? (
                  "Signing…"
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4 mr-1.5" />
                    Confirm &amp; Sign
                  </>
                )}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
