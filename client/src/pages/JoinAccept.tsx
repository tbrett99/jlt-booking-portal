/**
 * JoinAccept — Team member invite acceptance page
 * Accessed via /join/accept?token=<invite_token>
 *
 * Flow:
 *  1. Load invite details from token
 *  2. Sign contract (PDF + canvas signature + typed name + address)
 *  3. Confirmation
 */

import React, { useRef, useState, useEffect } from "react";
import { useSearch } from "wouter";
import SignatureCanvas from "react-signature-canvas";
import {
  BusinessIdentityForm,
  emptyBusinessIdentity,
  readBusinessIdentity,
} from "@/components/signed-agreements/BusinessIdentityForm";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, CheckCircle2, AlertCircle, ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/_core/hooks/useAuth";

import { Checkbox } from "@/components/ui/checkbox";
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

export default function JoinAccept() {
  const search = useSearch();
  const params = new URLSearchParams(search);
  const token = params.get("token") ?? "";

  const { user } = useAuth();
  const actor = useAgreementActor();
  const [consent, setConsent] = useState(false);
  const sigRef = useRef<SignatureCanvas>(null);
  const [signerName, setSignerName] = useState("");
  const [signerAddress, setSignerAddress] = useState("");
  const [businessDetails, setBusinessDetails] = useState(emptyBusinessIdentity);
  const [hasDrawn, setHasDrawn] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);

  const {
    data: invite,
    isLoading: inviteLoading,
    error: inviteError,
  } = trpc.join.getInvite.useQuery(
    { token },
    { enabled: !!token, retry: false }
  );
  const { data: template } = trpc.join.getContractTemplate.useQuery(
    { inviteToken: token },
    {
      enabled: !!invite,
      retry: false,
      refetchOnWindowFocus: false,
    }
  );

  const pdfUrl = useSigningPdf(template, `${actor.key}:${token}`);
  const feeSchedule = readAgreementFeeSchedule(template?.feeSchedule);
  const feeReady = isCurrentAgreementFeeSchedule(feeSchedule);
  const owner = `${actor.key}:${token}:${template?.templateId}:${template?.documentSha256}:${JSON.stringify(feeSchedule)}`;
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
    sigRef.current?.clear();
    setHasDrawn(false);
    setSignerName("");
    setSignerAddress("");
    setBusinessDetails(emptyBusinessIdentity());
    setConsent(false);
    setErrors({});
    setDone(false);
  }, [owner]);
  const acceptMutation = trpc.join.acceptInvite.useMutation({ retry: false });

  const handleAccept = async () => {
    if (
      actor.denied ||
      acceptMutation.isPending ||
      !pdfUrl ||
      !template?.templateId ||
      !template.documentSha256 ||
      !feeReady ||
      !feeSchedule
    )
      return;
    if (!consent) {
      toast.error(
        "Please confirm you have read and agree to the exact PDF and membership fee schedule."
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
    if (!user) {
      toast.error("Please log in to accept this invitation.");
      return;
    }
    const newErrors: Record<string, string> = {};
    if (!hasDrawn || sigRef.current?.isEmpty()) {
      newErrors.signature = "Please draw your signature";
    }
    if (!signerName.trim() || signerName.trim().length < 2) {
      newErrors.name = "Please enter your full name";
    }
    if (!signerAddress.trim() || signerAddress.trim().length < 5) {
      newErrors.address = "Please enter your full address";
    }
    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }
    setErrors({});

    const signatureDataUrl = sigRef.current!.toDataURL("image/png");

    try {
      await acceptMutation.mutateAsync({
        token,
        signatureDataUrl,
        signerName: signerName.trim(),
        signerAddress: signerAddress.trim(),
        businessIdentity,
        signingUserAgent: navigator.userAgent,
        consentConfirmed: true,
        templateId: template.templateId,
        documentSha256: template.documentSha256,
        feeScheduleVersion: feeSchedule.version,
      });
      if (mounted.current && current.current === submittedOwner) setDone(true);
    } catch (err: any) {
      if (mounted.current && current.current === submittedOwner)
        toast.error(err.message ?? "Failed to accept invitation");
    }
  };

  if (!token) {
    return (
      <div
        className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center relative isolate py-6"
        style={{ background: "#F4F7F9" }}
      >
        <div className="portal-page-header flex-col items-center text-center p-4 sm:p-8">
          <AlertCircle size={40} className="text-red-400 mx-auto mb-3" />
          <h1 className="text-xl font-bold text-[#24343D]">Invalid Link</h1>
          <p className="text-gray-500 text-sm mt-2">
            This invite link is missing a token. Please check your email.
          </p>
        </div>
      </div>
    );
  }

  if (inviteLoading) {
    return (
      <div
        className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center relative isolate py-6"
        style={{ background: "#F4F7F9" }}
      >
        <Loader2 className="animate-spin text-[#25736F]" size={32} />
      </div>
    );
  }

  if (inviteError || !invite) {
    return (
      <div
        className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center relative isolate py-6"
        style={{ background: "#F4F7F9" }}
      >
        <div className="portal-page-header flex-col items-center text-center p-4 sm:p-8 max-w-sm">
          <AlertCircle size={40} className="text-red-400 mx-auto mb-3" />
          <h1 className="text-xl font-bold text-[#24343D]">Invite Not Found</h1>
          <p className="text-gray-500 text-sm mt-2">
            {(inviteError as any)?.message ??
              "This invite link is invalid or has expired. Please contact your team leader."}
          </p>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div
        className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center relative isolate py-6"
        style={{ background: "#F4F7F9" }}
      >
        <div className="portal-page-header flex-col text-center p-4 sm:p-8 max-w-sm space-y-4 items-center">
          <div
            className="w-20 h-20 rounded-full mx-auto flex items-center justify-center"
            style={{ background: "#D9EFEC" }}
          >
            <CheckCircle2 size={40} className="text-[#24343D]" />
          </div>
          <h1 className="text-2xl font-bold text-[#24343D]">
            Welcome to JLT Group!
          </h1>
          <p className="text-gray-500 text-sm">
            You've successfully joined {invite.teamName}. The JLT team will
            activate your portal access shortly.
          </p>
          <p className="text-xs text-gray-400">
            Questions? Email{" "}
            <a
              href="mailto:memberships@thejltgroup.co.uk"
              className="text-[#25736F] underline"
            >
              memberships@thejltgroup.co.uk
            </a>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen relative isolate py-6"
      style={{ background: "#F4F7F9" }}
    >
      {/* Header */}
      <div className="border-b border-gray-200 bg-white px-6 py-4">
        <div className="max-w-7xl mx-auto flex items-center gap-2">
          <div
            className="w-9 h-9 rounded-full flex items-center justify-center"
            style={{ background: "#D9EFEC" }}
          >
            <span className="font-bold text-[#24343D] text-xs">JLT</span>
          </div>
          <span className="font-semibold text-[#24343D]">
            JLT Group — Team Invitation
          </span>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {/* Invite info */}
        <div className="portal-page-header flex-col items-start portal-panel bg-white rounded-xl border border-gray-200 p-5">
          <h1 className="text-xl font-bold text-[#24343D] mb-1">
            You've been invited!
          </h1>
          <p className="text-gray-500 text-sm">
            <strong>{invite.leaderName}</strong> has invited you to join their{" "}
            <strong>{invite.teamName}</strong> membership.
          </p>
        </div>

        <div
          className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]"
          data-account-workspace
        >
          <section
            className="min-w-0 space-y-4"
            aria-label="Invitation contract"
          >
            <h2 className="text-base font-semibold">1. Read your agreement</h2>
            <SigningPdfViewer
              url={pdfUrl}
              label={template?.name ?? "JLT Group Membership Contract"}
              hash={template?.documentSha256}
            />
          </section>
          <section
            className="min-w-0 space-y-5 rounded-xl border bg-white p-5"
            aria-label="Invitation signature"
          >
            <h2 className="text-base font-semibold">
              2. Your details & signature
            </h2>
            {!user && (
              <div className="mt-3 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-700">
                <strong>Note:</strong> You need to be logged in to accept this
                invitation. Please{" "}
                <a
                  href={`/login?returnTo=${encodeURIComponent(`/join/accept?token=${token}`)}`}
                  className="underline"
                >
                  log in
                </a>{" "}
                or{" "}
                <a
                  href={`/register?returnTo=${encodeURIComponent(`/join/accept?token=${token}`)}`}
                  className="underline"
                >
                  create an account
                </a>{" "}
                first.
              </div>
            )}
            <DrawnSignature
              signatureRef={sigRef}
              onChange={setHasDrawn}
              disabled={actor.denied || acceptMutation.isPending || !pdfUrl}
            />
            {errors.signature && (
              <p className="text-xs text-red-500">{errors.signature}</p>
            )}
            {/* Full name */}
            <div>
              <Label
                htmlFor="signerName"
                className="text-sm font-semibold text-[#24343D] mb-1 block"
              >
                Full legal name <span className="text-red-500">*</span>
              </Label>
              <Input
                id="signerName"
                placeholder="Your full name as it appears on your ID"
                disabled={actor.denied || acceptMutation.isPending}
                value={signerName}
                onChange={e => setSignerName(e.target.value)}
                className={errors.name ? "border-red-400" : ""}
              />
              {errors.name && (
                <p className="text-xs text-red-500 mt-1">{errors.name}</p>
              )}
            </div>

            {/* Address */}
            <div>
              <Label
                htmlFor="signerAddress"
                className="text-sm font-semibold text-[#24343D] mb-1 block"
              >
                Home address <span className="text-red-500">*</span>
              </Label>
              <Textarea
                id="signerAddress"
                placeholder={"123 Example Street\nCity\nPostcode"}
                disabled={actor.denied || acceptMutation.isPending}
                value={signerAddress}
                onChange={e => setSignerAddress(e.target.value)}
                rows={3}
                className={errors.address ? "border-red-400" : ""}
              />
              {errors.address && (
                <p className="text-xs text-red-500 mt-1">{errors.address}</p>
              )}
            </div>

            <BusinessIdentityForm
              value={businessDetails}
              onChange={setBusinessDetails}
              disabled={actor.denied || acceptMutation.isPending || !pdfUrl}
            />

            <FeeSchedule schedule={feeSchedule} />
            <div className="flex items-start gap-3 rounded-xl border bg-[#D9EFEC]/20 p-4">
              <Checkbox
                id="contract-consent"
                checked={consent}
                onCheckedChange={value => setConsent(value === true)}
                disabled={
                  actor.denied ||
                  acceptMutation.isPending ||
                  !pdfUrl ||
                  !feeReady
                }
              />
              <Label htmlFor="contract-consent" className="text-sm font-normal">
                I confirm that I have read and understood the exact contract PDF
                and membership fee schedule shown above, and I agree to its
                terms and conditions.
              </Label>
            </div>
            {actor.denied && (
              <p role="alert" className="text-sm text-muted-foreground">
                Signing is read-only for this session. Use your own account to
                sign.
              </p>
            )}
            <Button
              onClick={handleAccept}
              disabled={
                acceptMutation.isPending ||
                actor.denied ||
                !pdfUrl ||
                !feeReady ||
                !consent ||
                !readBusinessIdentity(businessDetails) ||
                !hasDrawn ||
                !user
              }
              className="w-full h-12 text-base font-semibold max-w-full whitespace-normal"
              style={{ background: "#25736F", color: "#FFFFFF" }}
            >
              {acceptMutation.isPending ? (
                <>
                  <Loader2 className="animate-spin mr-2" size={18} /> Saving...
                </>
              ) : (
                <>
                  Sign & Accept Invitation{" "}
                  <CheckCircle2 size={18} className="ml-1" />
                </>
              )}
            </Button>
          </section>
        </div>
      </div>
    </div>
  );
}
