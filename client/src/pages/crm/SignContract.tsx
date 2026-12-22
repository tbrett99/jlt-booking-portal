import { useRef, useState, useEffect } from "react";
import { useParams } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { CheckCircle, ArrowRight, Loader2, CreditCard } from "lucide-react";
import SignatureCanvas from "react-signature-canvas";
import {
  BusinessIdentityForm,
  emptyBusinessIdentity,
  readBusinessIdentity,
} from "@/components/signed-agreements/BusinessIdentityForm";

import {
  DrawnSignature,
  SigningPdfViewer,
  useSigningPdf,
  useAgreementActor,
} from "@/components/signed-agreements/AgreementUi";
import {
  FeeSchedule,
  isCurrentAgreementFeeSchedule,
  readAgreementFeeSchedule,
} from "@/components/signed-agreements/FeeSchedule";

export default function SignContract() {
  const { token } = useParams<{ token: string }>();
  const actor = useAgreementActor();
  const [hasDrawn, setHasDrawn] = useState(false);
  const sigRef = useRef<SignatureCanvas>(null);
  const [agreed, setAgreed] = useState(false);
  const [signerName, setSignerName] = useState("");
  const [signerAddress, setSignerAddress] = useState("");
  const [businessDetails, setBusinessDetails] = useState(emptyBusinessIdentity);
  const [signed, setSigned] = useState(false);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState(false);

  const {
    data: contract,
    isLoading,
    error,
  } = trpc.crm.contracts.getByToken.useQuery(
    { token: token ?? "" },
    { enabled: !!token, retry: false }
  );

  const pdfUrl = useSigningPdf(contract, `${actor.key}:${token}`);
  const feeSchedule = readAgreementFeeSchedule(contract?.feeSchedule);
  const feeReady = isCurrentAgreementFeeSchedule(feeSchedule);
  const owner = `${actor.key}:${token}:${contract?.templateId}:${contract?.documentSha256}:${JSON.stringify(feeSchedule)}`;
  const current = useRef(owner);
  current.current = owner;
  const mounted = useRef(true);
  const redirectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (redirectTimer.current) clearTimeout(redirectTimer.current);
    };
  }, []);
  useEffect(() => {
    if (redirectTimer.current) clearTimeout(redirectTimer.current);
    sigRef.current?.clear();
    setHasDrawn(false);
    setAgreed(false);
    setSignerName("");
    setSignerAddress("");
    setBusinessDetails(emptyBusinessIdentity());
    setSigned(false);
    setPaymentUrl(null);
    setRedirecting(false);
  }, [owner]);
  const signMutation = trpc.crm.contracts.sign.useMutation({ retry: false });
  const handleSign = async () => {
    if (
      actor.denied ||
      signMutation.isPending ||
      !pdfUrl ||
      !contract?.templateId ||
      !contract.documentSha256 ||
      !feeReady ||
      !feeSchedule
    )
      return;
    if (!sigRef.current || sigRef.current.isEmpty()) {
      setHasDrawn(false);
      toast.error("Please provide your signature");
      return;
    }
    if (!signerName.trim()) {
      toast.error("Please enter your full name");
      return;
    }
    if (!signerAddress.trim()) {
      toast.error("Please enter your address");
      return;
    }
    if (!agreed) {
      toast.error(
        "Please confirm you have read and agree to the contract and membership fee schedule"
      );
      return;
    }
    const businessIdentity = readBusinessIdentity(businessDetails);
    if (!businessIdentity) {
      toast.error(
        "Complete the business details and confirm your authority to sign."
      );
      return;
    }
    const submittedOwner = owner;
    try {
      const data = await signMutation.mutateAsync({
        token: token ?? "",
        signerName: signerName.trim(),
        signerAddress: signerAddress.trim(),
        businessIdentity,
        signatureDataUrl: sigRef.current.toDataURL("image/png"),
        origin: window.location.origin,
        signingUserAgent: navigator.userAgent,
        consentConfirmed: true,
        templateId: contract.templateId,
        documentSha256: contract.documentSha256,
        feeScheduleVersion: feeSchedule.version,
      });
      if (!mounted.current || current.current !== submittedOwner) return;
      setSigned(true);
      if (data.hasPaymentUrl && data.redirectUrl) {
        setPaymentUrl(data.redirectUrl);
        setRedirecting(true);
        redirectTimer.current = setTimeout(() => {
          if (mounted.current && current.current === submittedOwner)
            window.location.href = data.redirectUrl;
        }, 3000);
      }
    } catch (error: any) {
      if (mounted.current && current.current === submittedOwner)
        toast.error(error.message || "Failed to sign contract");
    }
  };

  if (isLoading) {
    return (
      <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center bg-[#F4F7F9] relative isolate py-6">
        <div className="text-[#24343D] text-sm">Loading contract…</div>
      </div>
    );
  }

  if (error || !contract) {
    return (
      <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center bg-[#F4F7F9] p-4 relative isolate py-6">
        <div className="portal-page-header flex-col items-center portal-panel bg-white rounded-2xl shadow-xl p-4 sm:p-8 max-w-md w-full text-center space-y-3">
          <h2 className="text-xl font-bold text-destructive">
            Link Invalid or Expired
          </h2>
          <p className="text-muted-foreground text-sm">
            {error?.message ??
              "This contract link is not valid. Please contact JLT Group for a new link."}
          </p>
        </div>
      </div>
    );
  }

  if (signed) {
    return (
      <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center bg-[#F4F7F9] p-4 relative isolate py-6">
        <div className="portal-panel bg-white rounded-2xl shadow-xl p-4 sm:p-8 max-w-md w-full text-center space-y-5">
          <div className="w-16 h-16 rounded-full bg-green-100 flex items-center justify-center mx-auto">
            <CheckCircle size={32} className="text-green-600" />
          </div>
          <div className="portal-page-header flex-col items-start">
            <h2 className="text-2xl font-bold">Contract Signed!</h2>
            <p className="text-muted-foreground text-sm mt-2">
              Your contract has been signed and stored securely. A confirmation
              email has been sent to you.
            </p>
          </div>

          {paymentUrl ? (
            <div className="space-y-4">
              <div className="bg-[#f0fff9] border border-[#D9EFEC]/40 rounded-xl p-4">
                <p className="text-sm font-semibold text-gray-800 mb-1">
                  Next step: Pay your joining fee
                </p>
                <p className="text-xs text-gray-500">
                  {redirecting
                    ? "Redirecting you to payment in a moment…"
                    : "Click below to complete your joining fee payment of £297."}
                </p>
              </div>

              {redirecting ? (
                <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                  <Loader2 size={16} className="animate-spin" />
                  Redirecting to payment…
                </div>
              ) : (
                <a href={paymentUrl}>
                  <Button
                    className="w-full font-semibold max-w-full whitespace-normal"
                    style={{ background: "#25736F", color: "#FFFFFF" }}
                    size="lg"
                  >
                    <CreditCard size={18} className="mr-2" />
                    Pay Joining Fee — £297
                    <ArrowRight size={16} className="ml-2" />
                  </Button>
                </a>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">
              You'll receive an email shortly with your next steps, including
              how to pay your joining fee.
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen bg-[#F4F7F9] p-4 flex items-start justify-center py-12 relative isolate py-6">
      <div className="portal-panel bg-white rounded-2xl shadow-xl max-w-7xl w-full overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-8 pt-8 pb-4 border-b">
          <div className="flex items-center gap-3 mb-3">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center font-bold text-sm flex-shrink-0"
              style={{ background: "#D9EFEC", color: "#24343D" }}
            >
              JLT
            </div>
            <div className="portal-page-header flex-col items-start">
              <h1 className="text-2xl font-bold">JLT Group — Agent Contract</h1>
              <p className="text-muted-foreground text-sm">
                Please read the contract below carefully, then complete the form
                and sign to proceed.
              </p>
            </div>
          </div>
        </div>

        <div
          className="grid items-start gap-6 p-4 sm:p-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]"
          data-account-workspace
        >
          <section className="min-w-0" aria-label="Agent contract document">
            <SigningPdfViewer
              url={pdfUrl}
              label="JLT Group — Agent Contract"
              hash={contract.documentSha256}
            />
          </section>
          <section
            className="min-w-0"
            aria-label="Contract details and signing"
          >
            {/* Signing form */}
            <div className="px-4 sm:px-8 pb-8 space-y-5">
              <div className="portal-page-header flex-col border-t pt-5">
                <h2 className="text-lg font-semibold mb-4">Your Details</h2>
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <Label>Full Legal Name *</Label>
                    <Input
                      disabled={actor.denied || signMutation.isPending}
                      value={signerName}
                      onChange={e => setSignerName(e.target.value)}
                      placeholder="As it appears on your ID"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Full Address *</Label>
                    <Textarea
                      disabled={actor.denied || signMutation.isPending}
                      rows={3}
                      value={signerAddress}
                      onChange={e => setSignerAddress(e.target.value)}
                      placeholder="House number, street, city, postcode"
                    />
                  </div>
                </div>
              </div>

              <BusinessIdentityForm
                value={businessDetails}
                onChange={setBusinessDetails}
                disabled={actor.denied || signMutation.isPending || !pdfUrl}
              />

              <DrawnSignature
                signatureRef={sigRef}
                onChange={setHasDrawn}
                disabled={actor.denied || signMutation.isPending || !pdfUrl}
              />
              {actor.denied && (
                <p role="alert" className="text-sm text-muted-foreground">
                  Signing is read-only for this session. Use your own account to
                  sign.
                </p>
              )}

              <FeeSchedule schedule={feeSchedule} />
              {/* Agreement */}
              <div className="flex items-start gap-2.5 border rounded-lg p-4 bg-muted/30">
                <Checkbox
                  disabled={
                    actor.denied ||
                    signMutation.isPending ||
                    !pdfUrl ||
                    !feeReady
                  }
                  id="agree"
                  checked={agreed}
                  onCheckedChange={v => setAgreed(v === true)}
                  className="mt-0.5"
                />
                <Label
                  htmlFor="agree"
                  className="text-sm font-normal cursor-pointer"
                >
                  I confirm that I have read and understood the JLT Group Agent
                  Contract and membership fee schedule shown above in full, and
                  I agree to be bound by its terms and conditions. I confirm
                  that the name and address I have provided are accurate.
                </Label>
              </div>

              {/* Next step info */}
              <div className="flex items-start gap-2.5 bg-blue-50 border border-blue-200 rounded-lg p-3">
                <CreditCard
                  size={16}
                  className="text-blue-500 mt-0.5 flex-shrink-0"
                />
                <p className="text-xs text-blue-700">
                  After signing, you'll be redirected to pay your{" "}
                  <strong>joining fee of £297</strong> to complete your
                  membership.
                </p>
              </div>

              <Button
                className="w-full max-w-full whitespace-normal"
                size="lg"
                onClick={handleSign}
                disabled={
                  signMutation.isPending ||
                  actor.denied ||
                  !pdfUrl ||
                  !feeReady ||
                  !hasDrawn ||
                  !readBusinessIdentity(businessDetails) ||
                  !signerName ||
                  !signerAddress ||
                  !agreed
                }
              >
                {signMutation.isPending ? (
                  <>
                    <Loader2 size={16} className="animate-spin mr-2" />
                    Signing…
                  </>
                ) : (
                  <>
                    Sign & Proceed to Payment
                    <ArrowRight size={16} className="ml-2" />
                  </>
                )}
              </Button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
