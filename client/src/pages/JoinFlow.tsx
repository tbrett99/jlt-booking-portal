/**
 * JoinFlow — Multi-step agent sign-up page
 *
 * Steps:
 *  1. plan     — Solo vs Team, then plan selection (Business / First Class)
 *  2. contract — PDF viewer + canvas signature + typed name + address
 *  3. payment  — Redirect to GoCardless hosted page
 *  4. complete — Confirmation page (shown after GC redirect back)
 */

import React, { useRef, useState, useEffect, useCallback } from "react";
import { useLocation, useSearch } from "wouter";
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
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Loader2,
  CheckCircle2,
  ChevronRight,
  Users,
  User,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Star,
} from "lucide-react";
import { toast } from "sonner";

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

// ─── Membership feature data ──────────────────────────────────────────────────

const BC_HIGHLIGHTS = [
  "Full Training & Ongoing Mentorship",
  "200+ Suppliers · 80/20 Commission Split",
  "ATOL, IATA & PTS Protected",
  "Interactive Reservation System (IRS)",
  "Social Media & Business Academy",
  "Professional Indemnity Insurance",
];

const BC_FULL = [
  {
    section: "Core Membership",
    items: [
      "Full Training & Ongoing Mentorship",
      "ATOL Licensed, IATA Certified & PTS Protected",
      "Professional Indemnity & Public Liability Insurance",
      "Operate Under Your Own Brand",
      "JLT Group Email Address",
      "Industry Leading 80/20 Commission Split",
      "200+ Suppliers You Can Book Travel With",
      "Many NET Rate Suppliers (choose your own commission)",
      "Access to Travel Agent Rates for Personal Travel",
      "Weekly Co-working & Q&A Sessions",
      "Active WhatsApp Community",
    ],
  },
  {
    section: "Interactive Reservation System (IRS)",
    items: [
      "Search many suppliers from one login",
      "Create branded quotes & proposals from your search",
      "Book all elements in one click",
      "Dynamically package holidays in minutes",
      "Automated documents (confirmations, vouchers, ATOL certs)",
      "All branded to your business",
      "Manage your full customer journey in one platform",
      "Automatic payment reminders",
      "Integrated payment processor",
    ],
  },
  {
    section: "Social Media & Business Academy",
    items: [
      "Your Niche & Target Audience",
      "Your Brand & Sales Funnel",
      "Business Automation",
      "Driving Traffic — Instagram, Facebook, TikTok, Pinterest",
      "Blogging & Email Marketing",
      "Canva, Customer Service & Mindset",
    ],
  },
];

const FC_HIGHLIGHTS = [
  "Everything in Business Class",
  "Weekly Group Coaching Sessions",
  "Monthly 1:1 Coaching & Mentorship",
  "BRAVE Business Growth Framework",
  "Private WhatsApp Support Group",
];

const FC_FULL = [
  {
    section: "Everything in Business Class",
    items: ["All features from Business Class included"],
  },
  {
    section: "BRAVE Coaching Programme",
    items: [
      "Weekly group coaching sessions",
      "Monthly private 1:1 coaching & mentorship",
      "Structured around the BRAVE framework:",
      "  Build — lay strong foundations for your business",
      "  Reach — grow your audience and online presence",
      "  Advance — sharpen your systems and sales process",
      "  Validate — win better clients with confidence",
      "  Evolve — scale, refine, and sustain long-term growth",
      "Covers online marketing, networking, Facebook Ads & more",
      "Helps you gain clarity, win better clients & follow smoother systems",
    ],
  },
  {
    section: "Private Support",
    items: [
      "Private WhatsApp support group",
      "Direct access to coaches between sessions",
    ],
  },
];

// ─── Types ────────────────────────────────────────────────────────────────────

type MembershipTier = "business_class" | "first_class";
type MembershipType = "solo" | "duo" | "trio";
type Step = "plan" | "contract" | "payment" | "complete";

// ─── Constants ────────────────────────────────────────────────────────────────

const SESSION_KEY = "jlt_join_session_token";

function saveSession(token: string) {
  localStorage.setItem(SESSION_KEY, token);
}
function loadSession(): string | null {
  return localStorage.getItem(SESSION_KEY);
}
function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

function formatPounds(pence: number): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    minimumFractionDigits: pence % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(pence / 100);
}

// ─── PlanCards sub-component ────────────────────────────────────────────────

function PlanCards({
  pricing,
  selectedTier,
  selectedType,
  onSelect,
}: {
  pricing: any;
  selectedTier: MembershipTier;
  selectedType: MembershipType;
  onSelect: (t: MembershipTier) => void;
}) {
  const [expanded, setExpanded] = useState<MembershipTier | null>(null);

  const tiers: MembershipTier[] = ["business_class", "first_class"];

  return (
    <div className="grid w-full min-w-0 gap-4 md:grid-cols-2">
      {tiers.map(tier => {
        const tierData = pricing?.tiers.find((t: any) => t.tier === tier);
        const typeData = tierData?.types.find(
          (t: any) => t.type === selectedType
        );
        const monthlyPence = typeData?.monthlyPence;
        const isFirst = tier === "first_class";
        const isSelected = selectedTier === tier;
        const isExpanded = expanded === tier;
        const highlights =
          tier === "business_class" ? BC_HIGHLIGHTS : FC_HIGHLIGHTS;
        const fullDetails = tier === "business_class" ? BC_FULL : FC_FULL;

        return (
          <div
            key={tier}
            className={`rounded-xl border-2 transition-all ${
              isSelected ? "border-[#D9EFEC] bg-[#D9EFEC]/8" : "border-gray-200"
            }`}
          >
            {/* Card header — clickable to select */}
            <button
              type="button"
              onClick={() => onSelect(tier)}
              className="w-full p-5 text-left"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-0.5">
                    <span className="font-bold text-[#24343D] text-lg">
                      {tierData?.label ?? tier}
                    </span>
                    {isFirst && (
                      <span className="inline-flex items-center gap-1 text-[10px] bg-[#FFC3BC] text-[#24343D] px-2 py-0.5 rounded-full font-semibold">
                        <Star size={9} fill="currentColor" /> Most Popular
                      </span>
                    )}
                  </div>
                  <div className="flex items-baseline gap-1">
                    <span className="text-2xl font-bold text-[#24343D]">
                      {Number.isSafeInteger(monthlyPence) && monthlyPence > 0
                        ? formatPounds(monthlyPence)
                        : "Unavailable"}
                    </span>
                    <span className="text-sm text-gray-500">/month</span>
                    {selectedType !== "solo" && (
                      <span className="text-xs text-gray-400 ml-1">
                        · covers your whole team
                      </span>
                    )}
                  </div>
                </div>
                {/* Selection indicator */}
                <div
                  className={`mt-1 w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                    isSelected
                      ? "border-[#25736F] bg-[#25736F]"
                      : "border-gray-300"
                  }`}
                >
                  {isSelected && (
                    <div className="portal-panel w-2 h-2 rounded-full bg-white" />
                  )}
                </div>
              </div>

              {/* Highlight bullets */}
              <div className="mt-3 grid grid-cols-1 gap-1">
                {highlights.map(h => (
                  <div
                    key={h}
                    className="text-xs text-gray-600 flex items-start gap-1.5"
                  >
                    <CheckCircle2
                      size={12}
                      className="text-[#25736F] shrink-0 mt-0.5"
                    />
                    <span>{h}</span>
                  </div>
                ))}
              </div>
            </button>

            {/* Expand toggle */}
            <button
              type="button"
              className="w-full px-5 pb-4 flex items-center gap-1.5 text-xs text-[#25736F] font-medium hover:text-[#24343D] transition-colors"
              onClick={e => {
                e.stopPropagation();
                setExpanded(isExpanded ? null : tier);
              }}
            >
              {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              {isExpanded
                ? "Hide full details"
                : "See everything that's included"}
            </button>

            {/* Expanded detail panel */}
            {isExpanded && (
              <div className="px-5 pb-5 border-t border-gray-100 pt-4 space-y-4">
                {fullDetails.map(group => (
                  <div key={group.section}>
                    <div className="text-xs font-semibold text-[#24343D] uppercase tracking-wide mb-2">
                      {group.section}
                    </div>
                    <div className="space-y-1">
                      {group.items.map(item => (
                        <div
                          key={item}
                          className={`text-xs flex items-start gap-1.5 ${
                            item.startsWith("  ")
                              ? "ml-4 text-gray-400"
                              : "text-gray-600"
                          }`}
                        >
                          {!item.startsWith("  ") && (
                            <CheckCircle2
                              size={11}
                              className="text-[#25736F] shrink-0 mt-0.5"
                            />
                          )}
                          <span>{item.trimStart()}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─── Step 1: Plan Selection ───────────────────────────────────────────────────

function PlanStep({
  onNext,
}: {
  onNext: (
    tier: MembershipTier,
    type: MembershipType,
    email: string,
    feeScheduleVersion: string
  ) => void;
}) {
  const [selectedType, setSelectedType] = useState<MembershipType>("solo");
  const [selectedTier, setSelectedTier] =
    useState<MembershipTier>("business_class");
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState("");

  const pricingQuery = trpc.join.getPricing.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const pricing = pricingQuery.data;
  const pricingReady =
    !pricingQuery.error &&
    !pricingQuery.isLoading &&
    !pricingQuery.isFetching &&
    isCurrentAgreementFeeSchedule(
      readAgreementFeeSchedule(pricing?.feeSchedule)
    ) &&
    pricing?.feeScheduleVersion === pricing?.feeSchedule?.version &&
    ["solo", "duo", "trio"].every(
      type =>
        Number.isSafeInteger(pricing?.joiningFees?.[type]) &&
        pricing!.joiningFees[type] > 0
    );

  const handleNext = () => {
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setEmailError("Please enter a valid email address");
      return;
    }
    setEmailError("");
    if (!pricingReady || !pricing?.feeScheduleVersion) {
      toast.error("Reload to review the current membership prices.");
      return;
    }
    onNext(selectedTier, selectedType, email, pricing.feeScheduleVersion);
  };

  if (pricingQuery.isLoading || pricingQuery.isFetching) {
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-3 py-20"
      >
        <Loader2 className="animate-spin text-[#25736F]" size={32} />
        Checking current membership prices…
      </div>
    );
  }

  if (!pricingReady || !pricing)
    return (
      <div role="alert" className="portal-page space-y-4">
        <h1 className="text-2xl font-bold">Join JLT Group</h1>
        <p>
          Current membership prices could not be verified. No price has been
          assumed. Refresh before choosing your membership.
        </p>
        <Button variant="outline" onClick={() => void pricingQuery.refetch()}>
          Refresh membership prices
        </Button>
      </div>
    );
  const joiningFee = pricing.joiningFees[selectedType];

  return (
    <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] space-y-8">
      {/* Header */}
      <div className="portal-page-header flex-col items-center text-center">
        <h1 className="text-3xl font-bold text-[#24343D] mb-2">
          Join JLT Group
        </h1>
        <p className="text-gray-500 text-sm">
          Choose your membership type and plan to get started.
        </p>
      </div>

      <div
        className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]"
        data-account-workspace
      >
        <section
          className="min-w-0 space-y-6"
          aria-label="Membership selection"
        >
          {/* Step 1: Solo or Team */}
          <div className="portal-page-header flex-col">
            <h2 className="text-lg font-semibold text-[#24343D] mb-3">
              1. Will you be joining solo or as a team?
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {(["solo", "duo", "trio"] as MembershipType[]).map(type => {
                const icons = {
                  solo: <User size={20} />,
                  duo: <Users size={20} />,
                  trio: <Users size={20} />,
                };
                const labels = { solo: "Solo", duo: "Duo", trio: "Trio" };
                const descs = {
                  solo: "Just you",
                  duo: "You + 1 team member",
                  trio: "You + 2 team members",
                };
                return (
                  <button
                    key={type}
                    onClick={() => setSelectedType(type)}
                    className={`p-4 rounded-xl border-2 text-left transition-all ${
                      selectedType === type
                        ? "border-[#D9EFEC] bg-[#D9EFEC]/10"
                        : "border-gray-200 hover:border-gray-300"
                    }`}
                  >
                    <div
                      className={`mb-2 ${selectedType === type ? "text-[#25736F]" : "text-gray-400"}`}
                    >
                      {icons[type]}
                    </div>
                    <div className="font-semibold text-[#24343D] text-sm">
                      {labels[type]}
                    </div>
                    <div className="text-xs text-gray-500">{descs[type]}</div>
                  </button>
                );
              })}
            </div>
            {selectedType !== "solo" && (
              <p className="mt-2 text-xs text-[#25736F] bg-[#D9EFEC]/10 rounded-lg px-3 py-2">
                As team leader, you pay the joining fee and monthly
                subscription. Team members will receive an email invite to sign
                their contract.
              </p>
            )}
          </div>

          {/* Step 2: Plan */}
          <div className="portal-page-header flex-col items-start">
            <h2 className="text-lg font-semibold text-[#24343D] mb-3">
              2. Choose your plan
            </h2>
            <PlanCards
              pricing={pricing}
              selectedTier={selectedTier}
              selectedType={selectedType}
              onSelect={setSelectedTier}
            />
          </div>
        </section>
        <aside
          className="min-w-0 space-y-5 rounded-xl border bg-white p-5"
          aria-label="Joining fee and account email"
        >
          {/* Joining fee notice */}
          <div className="bg-[#F4F7F9] rounded-xl p-4 text-sm text-[#24343D]">
            <div className="font-semibold mb-1">
              One-time joining fee: {formatPounds(joiningFee)}
            </div>
            <div className="text-gray-500 text-xs">
              Paid securely via Instant Bank Pay. Your Direct Debit mandate will
              be set up at the same time for your monthly subscription.
            </div>
          </div>

          {/* Email */}
          <div className="portal-page-header flex-col">
            <h2 className="text-lg font-semibold text-[#24343D] mb-3">
              3. Your email address
            </h2>
            <div className="space-y-1">
              <Label htmlFor="email" className="text-sm text-gray-600">
                Email address
              </Label>
              <Input
                id="email"
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={e => setEmail(e.target.value)}
                className={emailError ? "border-red-400" : ""}
              />
              {emailError && (
                <p className="text-xs text-red-500">{emailError}</p>
              )}
              <p className="text-xs text-gray-400">
                We'll use this to create your portal account.
              </p>
            </div>
          </div>

          <Button
            onClick={handleNext}
            disabled={!pricingReady}
            className="w-full h-12 text-base font-semibold max-w-full whitespace-normal"
            style={{ background: "#25736F", color: "#FFFFFF" }}
          >
            Continue to Contract <ChevronRight size={18} className="ml-1" />
          </Button>
        </aside>
      </div>
    </div>
  );
}

// ─── Step 2: Contract Signing ─────────────────────────────────────────────────

export function ContractStep({
  sessionToken,
  onNext,
  onBack,
}: {
  sessionToken: string;
  onNext: () => void;
  onBack: () => void;
}) {
  const actor = useAgreementActor();
  const [consent, setConsent] = useState(false);
  const sigRef = useRef<SignatureCanvas>(null);
  const [signerName, setSignerName] = useState("");
  const [signerAddress, setSignerAddress] = useState("");
  const [businessDetails, setBusinessDetails] = useState(emptyBusinessIdentity);
  const [hasDrawn, setHasDrawn] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const { data: template } = trpc.join.getContractTemplate.useQuery(
    { sessionToken },
    {
      retry: false,
      refetchOnWindowFocus: false,
    }
  );
  const pdfUrl = useSigningPdf(template, `${actor.key}:${sessionToken}`);
  const feeSchedule = readAgreementFeeSchedule(template?.feeSchedule);
  const feeReady = isCurrentAgreementFeeSchedule(feeSchedule);
  const owner = `${actor.key}:${sessionToken}:${template?.templateId}:${template?.documentSha256}:${JSON.stringify(feeSchedule)}`;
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
  }, [owner]);
  const signMutation = trpc.join.signContract.useMutation({ retry: false });

  const handleSign = async () => {
    if (
      actor.denied ||
      signMutation.isPending ||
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
      await signMutation.mutateAsync({
        sessionToken,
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
      if (mounted.current && current.current === submittedOwner) onNext();
    } catch (err: any) {
      if (mounted.current && current.current === submittedOwner)
        toast.error(err.message ?? "Failed to sign contract");
    }
  };

  return (
    <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] space-y-6">
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="text-gray-400 hover:text-gray-600 transition-colors"
        >
          <ArrowLeft size={20} />
        </button>
        <div className="portal-page-header flex-col items-start">
          <h1 className="text-2xl font-bold text-[#24343D]">
            Sign Your Contract
          </h1>
          <p className="text-gray-500 text-sm">
            Please read the contract and sign below.
          </p>
        </div>
      </div>

      <div
        className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]"
        data-account-workspace
      >
        <section
          className="min-w-0 space-y-4"
          aria-label="Membership contract document"
        >
          <h2 className="text-base font-semibold">1. Read your contract</h2>
          <SigningPdfViewer
            url={pdfUrl}
            label={template?.name ?? "JLT Group Membership Contract"}
            hash={template?.documentSha256}
          />
        </section>
        <section
          className="min-w-0 space-y-5 rounded-xl border bg-white p-5"
          aria-label="Membership contract signature"
        >
          <h2 className="text-base font-semibold">
            2. Your details & signature
          </h2>
          <DrawnSignature
            signatureRef={sigRef}
            onChange={setHasDrawn}
            disabled={actor.denied || signMutation.isPending || !pdfUrl}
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
              disabled={actor.denied || signMutation.isPending}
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
              disabled={actor.denied || signMutation.isPending}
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
            disabled={actor.denied || signMutation.isPending || !pdfUrl}
          />

          <FeeSchedule schedule={feeSchedule} />
          <div className="flex items-start gap-3 rounded-xl border bg-[#D9EFEC]/20 p-4">
            <Checkbox
              id="contract-consent"
              checked={consent}
              onCheckedChange={value => setConsent(value === true)}
              disabled={
                actor.denied || signMutation.isPending || !pdfUrl || !feeReady
              }
            />
            <Label htmlFor="contract-consent" className="text-sm font-normal">
              I confirm that I have read and understood the exact contract PDF
              and membership fee schedule shown above, and I agree to its terms
              and conditions.
            </Label>
          </div>
          {actor.denied && (
            <p role="alert" className="text-sm text-muted-foreground">
              Signing is read-only for this session. Use your own account to
              sign.
            </p>
          )}
          <Button
            onClick={handleSign}
            disabled={
              signMutation.isPending ||
              actor.denied ||
              !pdfUrl ||
              !feeReady ||
              !consent ||
              !readBusinessIdentity(businessDetails) ||
              !hasDrawn
            }
            className="w-full h-12 text-base font-semibold max-w-full whitespace-normal"
            style={{ background: "#25736F", color: "#FFFFFF" }}
          >
            {signMutation.isPending ? (
              <>
                <Loader2 className="animate-spin mr-2" size={18} /> Saving...
              </>
            ) : (
              <>
                Sign & Continue to Payment{" "}
                <ChevronRight size={18} className="ml-1" />
              </>
            )}
          </Button>
        </section>
      </div>
    </div>
  );
}

// ─── Step 3: Payment ──────────────────────────────────────────────────────────

function PaymentStep({
  sessionToken,
  onBack,
}: {
  sessionToken: string;
  onBack: () => void;
}) {
  const [redirecting, setRedirecting] = useState(false);
  const [discountInput, setDiscountInput] = useState("");
  const [appliedCode, setAppliedCode] = useState<{
    owner: string;
    code: string;
    resolvedFeePence: number;
    savingPence: number;
  } | null>(null);
  const [editingDiscount, setEditingDiscount] = useState(false);
  const [codeError, setCodeError] = useState("");
  const payMutation = trpc.join.initiatePayment.useMutation();
  const applyCodeMutation = trpc.join.applyDiscountCode.useMutation();
  const sessionQuery = trpc.join.getSession.useQuery(
    { sessionToken },
    { retry: false, refetchOnWindowFocus: false, staleTime: 0 }
  );
  const session = sessionQuery.data;
  const owner = useRef(sessionToken);
  owner.current = sessionToken;
  const alive = useRef(true);
  const paying = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const validAmount = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 99_999_999;
  const priceReady =
    !sessionQuery.error &&
    !sessionQuery.isLoading &&
    !sessionQuery.isFetching &&
    !!session &&
    validAmount(session.joiningFeePence) &&
    session.joiningFeePence > 0 &&
    isCurrentAgreementFeeSchedule(
      readAgreementFeeSchedule(session.feeSchedule)
    ) &&
    (session.discountedFeePence == null ||
      validAmount(session.discountedFeePence));
  const standardFee = priceReady ? session!.joiningFeePence : null;
  const localCode = appliedCode?.owner === sessionToken ? appliedCode : null;
  const savedCode =
    priceReady && session!.discountedFeePence != null
      ? {
          code: session!.discountCode ?? "Saved discount",
          resolvedFeePence: session!.discountedFeePence,
          savingPence: Math.max(
            0,
            session!.joiningFeePence - session!.discountedFeePence
          ),
        }
      : null;
  const activeCode = localCode ?? savedCode;
  const displayFee = priceReady
    ? (activeCode?.resolvedFeePence ?? standardFee)
    : null;

  const handleApplyCode = async () => {
    setCodeError("");
    if (!priceReady || !discountInput.trim() || applyCodeMutation.isPending)
      return;
    const submittedOwner = sessionToken;
    try {
      const result = await applyCodeMutation.mutateAsync({
        sessionToken,
        code: discountInput.trim(),
      });
      if (!alive.current || owner.current !== submittedOwner) return;
      if (
        !validAmount(result.resolvedFeePence) ||
        !validAmount(result.savingPence)
      )
        throw new Error(
          "Discount could not be verified. Refresh the signup before paying."
        );
      setAppliedCode({
        owner: submittedOwner,
        code: discountInput.trim().toUpperCase(),
        resolvedFeePence: result.resolvedFeePence,
        savingPence: result.savingPence,
      });
      setEditingDiscount(false);
      toast.success("Discount code applied!");
    } catch (err: any) {
      if (alive.current && owner.current === submittedOwner)
        setCodeError(err.message ?? "Invalid discount code");
    }
  };

  const handlePay = useCallback(async () => {
    if (
      !priceReady ||
      displayFee === null ||
      redirecting ||
      paying.current ||
      applyCodeMutation.isPending
    )
      return;
    const submittedOwner = sessionToken;
    paying.current = true;
    setRedirecting(true);
    try {
      const { authorisationUrl } = await payMutation.mutateAsync({
        sessionToken,
        origin: window.location.origin,
      });
      if (!alive.current || owner.current !== submittedOwner) return;
      window.location.href = authorisationUrl;
    } catch (err: any) {
      if (alive.current && owner.current === submittedOwner) {
        setRedirecting(false);
        toast.error(err.message ?? "Failed to initiate payment");
      }
    } finally {
      paying.current = false;
    }
  }, [
    sessionToken,
    payMutation,
    redirecting,
    priceReady,
    displayFee,
    applyCodeMutation.isPending,
  ]);

  return (
    <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] space-y-6">
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="text-gray-400 hover:text-gray-600 transition-colors"
        >
          <ArrowLeft size={20} />
        </button>
        <div className="portal-page-header flex-col items-start">
          <h1 className="text-2xl font-bold text-[#24343D]">Payment</h1>
          <p className="text-gray-500 text-sm">
            Complete your joining fee and set up your Direct Debit.
          </p>
        </div>
      </div>

      <div
        className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
        data-account-workspace
      >
        <section
          className="min-w-0 space-y-4"
          aria-label="Joining payment summary"
        >
          <h2 className="text-base font-semibold">Your joining payment</h2>
          {/* Fee summary */}
          <div className="bg-[#F4F7F9] rounded-xl p-5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600 font-medium">
                Joining fee
              </span>
              <span className="text-lg font-bold text-[#24343D]">
                {displayFee === null
                  ? "Price unavailable"
                  : formatPounds(displayFee)}
              </span>
            </div>
            {!priceReady && (
              <p role="alert" className="text-sm">
                Your saved signup price could not be verified. No amount has
                been assumed. Refresh before paying.
              </p>
            )}
            {priceReady && activeCode && (
              <div className="flex items-center justify-between text-emerald-600 text-sm">
                <span className="flex items-center gap-1">
                  <CheckCircle2 size={14} />
                  Code <strong>{activeCode.code}</strong> applied
                </span>
                <span>-{formatPounds(activeCode.savingPence)} saving</span>
              </div>
            )}
            <p className="text-xs text-gray-400 pt-1">
              You'll also set up your monthly Direct Debit in the same secure
              step.
            </p>
          </div>
        </section>
        <section
          className="min-w-0 space-y-5 rounded-xl border bg-white p-5"
          aria-label="Payment options and secure handoff"
        >
          <h2 className="text-base font-semibold">Continue securely</h2>
          {/* Discount code input — only show if no code applied yet */}
          {(!activeCode || editingDiscount) && (
            <div className="space-y-2">
              <Label
                htmlFor="discount-code"
                className="text-sm font-medium text-gray-700"
              >
                Have a discount code?
              </Label>
              <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex gap-2">
                <Input
                  id="discount-code"
                  value={discountInput}
                  onChange={e => {
                    setDiscountInput(e.target.value.toUpperCase());
                    setCodeError("");
                  }}
                  placeholder="Enter code"
                  className="flex-1 uppercase"
                  onKeyDown={e => e.key === "Enter" && handleApplyCode()}
                  disabled={
                    !priceReady || applyCodeMutation.isPending || redirecting
                  }
                />
                <Button
                  variant="outline"
                  onClick={handleApplyCode}
                  disabled={
                    !priceReady ||
                    redirecting ||
                    applyCodeMutation.isPending ||
                    !discountInput.trim()
                  }
                  className="shrink-0 max-w-full whitespace-normal"
                >
                  {applyCodeMutation.isPending ? (
                    <Loader2 className="animate-spin" size={16} />
                  ) : (
                    "Apply"
                  )}
                </Button>
              </div>
              {codeError && <p className="text-sm text-red-500">{codeError}</p>}
            </div>
          )}

          {/* Remove applied code */}
          {activeCode && !editingDiscount && (
            <button
              className="text-xs text-gray-400 hover:text-gray-600 underline"
              disabled={
                !priceReady || redirecting || applyCodeMutation.isPending
              }
              onClick={() => setEditingDiscount(true)}
            >
              Use a different discount code
            </button>
          )}

          <Button
            onClick={handlePay}
            disabled={
              !priceReady ||
              displayFee === null ||
              payMutation.isPending ||
              redirecting ||
              applyCodeMutation.isPending
            }
            className="w-full h-12 text-base font-semibold max-w-full whitespace-normal"
            style={{ background: "#25736F", color: "#FFFFFF" }}
          >
            {payMutation.isPending || redirecting ? (
              <>
                <Loader2 className="animate-spin mr-2" size={18} /> Redirecting
                to GoCardless...
              </>
            ) : displayFee === null ? (
              "Verify signup price before paying"
            ) : (
              `Pay ${formatPounds(displayFee)} & Set Up Direct Debit`
            )}
          </Button>

          <p className="text-xs text-center text-gray-400">
            Secured by GoCardless. You'll be redirected to complete payment.
          </p>
        </section>
      </div>
    </div>
  );
}

// ─── Step 4: Complete ─────────────────────────────────────────────────────────

function CompleteStep({ sessionToken }: { sessionToken: string }) {
  const [, navigate] = useLocation();
  const { data: session } = trpc.join.getSession.useQuery({ sessionToken });
  const [inviteEmail, setInviteEmail] = useState("");
  const [invitesSent, setInvitesSent] = useState<string[]>([]);
  const [inviteError, setInviteError] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [passwordSet, setPasswordSet] = useState(false);
  const inviteMutation = trpc.join.sendTeamInvite.useMutation();
  const setPasswordMutation = trpc.join.setPassword.useMutation();

  const isTeam =
    session?.membershipType === "duo" || session?.membershipType === "trio";
  const maxInvites =
    session?.membershipType === "duo"
      ? 1
      : session?.membershipType === "trio"
        ? 2
        : 0;

  const handleSetPassword = async () => {
    setPasswordError("");
    if (password.length < 8) {
      setPasswordError("Password must be at least 8 characters");
      return;
    }
    if (password !== confirmPassword) {
      setPasswordError("Passwords do not match");
      return;
    }
    try {
      await setPasswordMutation.mutateAsync({ sessionToken, password });
      setPasswordSet(true);
      // Hard redirect to root — the auth router detects the session cookie
      // and redirects onboarding agents to /onboarding automatically.
      // Use replace() so back-button doesn't return to /join/complete.
      window.location.replace("/");
    } catch (err: any) {
      setPasswordError(
        err.message ?? "Failed to set password. Please try again."
      );
    }
  };

  const handleSendInvite = async () => {
    if (!inviteEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail)) {
      setInviteError("Please enter a valid email address");
      return;
    }
    if (invitesSent.includes(inviteEmail)) {
      setInviteError("Already invited this email");
      return;
    }
    setInviteError("");
    try {
      await inviteMutation.mutateAsync({
        sessionToken,
        invitedEmail: inviteEmail,
        origin: window.location.origin,
      });
      setInvitesSent([...invitesSent, inviteEmail]);
      setInviteEmail("");
      toast.success(`Invitation sent to ${inviteEmail}`);
    } catch (err: any) {
      setInviteError(err.message ?? "Failed to send invite");
    }
  };

  return (
    <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] space-y-6 text-center">
      <div
        className="w-20 h-20 rounded-full mx-auto flex items-center justify-center"
        style={{ background: "#D9EFEC" }}
      >
        <CheckCircle2 size={40} className="text-[#24343D]" />
      </div>
      <div className="portal-page-header flex-col items-start">
        <h1 className="text-3xl font-bold text-[#24343D] mb-2">
          Welcome to JLT Group!
        </h1>
        <p className="text-gray-500">
          Your joining fee has been paid and your Direct Debit is being set up.
          The JLT team will activate your portal access shortly.
        </p>
      </div>

      <div
        className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]"
        data-account-workspace
      >
        <section
          className="min-w-0 space-y-5"
          aria-label="Portal password setup"
        >
          {/* Set password + complete profile */}
          <div
            className="rounded-xl p-5 text-[#24343D] text-left space-y-4"
            style={{ background: "#D9EFEC" }}
          >
            <div>
              <h3 className="font-semibold mb-1">Set your portal password</h3>
              <p className="text-sm text-[#52636D]">
                Create a password to access your portal and complete your
                profile — bank details, emergency contact, and preferred payment
                date.
              </p>
            </div>
            {passwordSet ? (
              <div className="flex items-center gap-2 text-[#25736F] text-sm font-medium">
                <CheckCircle2 size={18} /> Password set! Redirecting to
                onboarding...
              </div>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1">
                  <Label className="text-[#52636D] text-xs">Password</Label>
                  <Input
                    type="password"
                    placeholder="At least 8 characters"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    className="bg-white/10 border-white/20 text-[#24343D] placeholder:text-[#52636D]"
                    onKeyDown={e => e.key === "Enter" && handleSetPassword()}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[#52636D] text-xs">
                    Confirm password
                  </Label>
                  <Input
                    type="password"
                    placeholder="Repeat your password"
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                    className="bg-white/10 border-white/20 text-[#24343D] placeholder:text-[#52636D]"
                    onKeyDown={e => e.key === "Enter" && handleSetPassword()}
                  />
                </div>
                {passwordError && (
                  <p className="text-red-400 text-xs">{passwordError}</p>
                )}
                <Button
                  onClick={handleSetPassword}
                  disabled={
                    setPasswordMutation.isPending ||
                    !password ||
                    !confirmPassword
                  }
                  className="w-full font-semibold max-w-full whitespace-normal"
                  style={{ background: "#25736F", color: "#FFFFFF" }}
                >
                  {setPasswordMutation.isPending ? (
                    <>
                      <Loader2 className="animate-spin mr-2" size={16} />{" "}
                      Setting password...
                    </>
                  ) : (
                    "Set Password & Go to Onboarding →"
                  )}
                </Button>
              </div>
            )}
          </div>
        </section>
        <aside
          className="min-w-0 space-y-5 text-left"
          aria-label="Team invitations and next steps"
        >
          {/* Team invites */}
          {isTeam && session?.userId && (
            <Card className="portal-panel">
              <CardContent className="pt-5 space-y-4">
                <div className="portal-page-header flex-col items-start text-left">
                  <h2 className="font-semibold text-[#24343D] mb-1">
                    Invite your team members
                  </h2>
                  <p className="text-sm text-gray-500">
                    Send invitations to your team members (
                    {maxInvites - invitesSent.length} remaining). They'll sign
                    their own contract — no payment required.
                  </p>
                </div>
                {invitesSent.map(email => (
                  <div
                    key={email}
                    className="flex items-center gap-2 text-sm text-[#25736F]"
                  >
                    <CheckCircle2 size={16} /> {email}
                  </div>
                ))}
                {invitesSent.length < maxInvites && (
                  <div className="space-y-2">
                    <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex gap-2">
                      <Input
                        placeholder="team.member@example.com"
                        value={inviteEmail}
                        onChange={e => setInviteEmail(e.target.value)}
                        onKeyDown={e => e.key === "Enter" && handleSendInvite()}
                        className={inviteError ? "border-red-400" : ""}
                      />
                      <Button
                        onClick={handleSendInvite}
                        disabled={inviteMutation.isPending}
                        style={{ background: "#25736F", color: "#FFFFFF" }}
                      >
                        {inviteMutation.isPending ? (
                          <Loader2 className="animate-spin" size={16} />
                        ) : (
                          "Send"
                        )}
                      </Button>
                    </div>
                    {inviteError && (
                      <p className="text-xs text-red-500 text-left">
                        {inviteError}
                      </p>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          <div className="bg-[#F4F7F9] rounded-xl p-5 text-left space-y-3">
            <h3 className="font-semibold text-[#24343D]">
              What happens after that?
            </h3>
            <div className="space-y-2 text-sm text-gray-600">
              <div className="flex items-start gap-2">
                <Badge
                  className="mt-0.5 shrink-0 text-xs"
                  style={{ background: "#D9EFEC", color: "#24343D" }}
                >
                  1
                </Badge>
                <span>
                  Complete your profile in the portal (bank details, ID
                  documents, emergency contact, payment date).
                </span>
              </div>
              <div className="flex items-start gap-2">
                <Badge
                  className="mt-0.5 shrink-0 text-xs"
                  style={{ background: "#D9EFEC", color: "#24343D" }}
                >
                  2
                </Badge>
                <span>
                  The JLT team will review and activate your full portal access.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <Badge
                  className="mt-0.5 shrink-0 text-xs"
                  style={{ background: "#D9EFEC", color: "#24343D" }}
                >
                  3
                </Badge>
                <span>
                  You'll receive your training portal login details by email —
                  your journey begins!
                </span>
              </div>
            </div>
          </div>

          <p className="text-xs text-gray-400">
            Questions? Email us at{" "}
            <a
              href="mailto:memberships@thejltgroup.co.uk"
              className="text-[#25736F] underline"
            >
              memberships@thejltgroup.co.uk
            </a>
          </p>
        </aside>
      </div>
    </div>
  );
}

// ─── Main JoinFlow Component ──────────────────────────────────────────────────

export default function JoinFlow() {
  const search = useSearch();
  const searchParams = new URLSearchParams(search);
  const urlToken = searchParams.get("token");
  const urlStep = searchParams.get("step") as Step | null;
  const paymentResume = !!urlToken && urlStep === "payment";

  const [step, setStep] = useState<Step>("plan");
  const [sessionToken, setSessionToken] = useState<string | null>(() => {
    return urlToken ?? loadSession();
  });
  // A successful signature or authoritative payment resume must never reopen
  // the editable signing form, even while getSession still has cached data.
  const [signedSessionToken, setSignedSessionToken] = useState<string | null>(
    null
  );
  const [selectedTier, setSelectedTier] =
    useState<MembershipTier>("business_class");
  const [selectedType, setSelectedType] = useState<MembershipType>("solo");

  const startSessionMutation = trpc.join.startSession.useMutation();

  // If we have a token from URL (returning from GC), go to complete
  useEffect(() => {
    if (urlToken) {
      setSessionToken(urlToken);
      setStep(paymentResume ? "payment" : "complete");
    }
  }, [urlToken, paymentResume]);

  // If we have a stored session, try to recover it
  const { data: existingSession, error: sessionError } =
    trpc.join.getSession.useQuery(
      { sessionToken: sessionToken! },
      {
        enabled: !!sessionToken && (!urlToken || paymentResume),
        retry: false,
      }
    );

  // Handle session fetch error (expired / not found)
  useEffect(() => {
    if (sessionError && !urlToken) {
      clearSession();
      setSessionToken(null);
      setSignedSessionToken(null);
      setStep("plan");
    }
  }, [sessionError, urlToken]);

  useEffect(() => {
    if (existingSession && (!urlToken || paymentResume)) {
      const s = existingSession.step as Step;
      setStep(!urlToken && s === "complete" ? "plan" : s); // Don't resume to complete without URL token
      if (existingSession.contractSignedAt) setSignedSessionToken(sessionToken);
      if (existingSession.membershipTier)
        setSelectedTier(existingSession.membershipTier as MembershipTier);
      if (existingSession.membershipType)
        setSelectedType(existingSession.membershipType as MembershipType);
    }
  }, [existingSession, urlToken, paymentResume, sessionToken]);

  const handlePlanNext = async (
    tier: MembershipTier,
    type: MembershipType,
    email: string,
    feeScheduleVersion: string
  ) => {
    setSelectedTier(tier);
    setSelectedType(type);
    try {
      const result = await startSessionMutation.mutateAsync({
        email,
        membershipTier: tier,
        membershipType: type,
        feeScheduleVersion,
      });
      setSessionToken(result.sessionToken);
      saveSession(result.sessionToken);
      setSignedSessionToken(
        result.step === "payment" ? result.sessionToken : null
      );
      setStep(result.step as Step);
    } catch (err: any) {
      toast.error(err.message ?? "Failed to start session");
    }
  };

  const handleContractNext = () => {
    setSignedSessionToken(sessionToken);
    setStep("payment");
  };

  const handleBack = (to: Step) => {
    setStep(to);
  };

  // Progress indicator
  const steps: { key: Step; label: string }[] = [
    { key: "plan", label: "Plan" },
    { key: "contract", label: "Contract" },
    { key: "payment", label: "Payment" },
    { key: "complete", label: "Complete" },
  ];
  const stepIndex = steps.findIndex(s => s.key === step);

  return (
    <div
      className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen relative isolate py-6"
      style={{ background: "#F4F7F9" }}
    >
      {/* Header */}
      <div className="border-b border-gray-200 bg-white px-6 py-4">
        <div className="max-w-7xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div
              className="w-9 h-9 rounded-full flex items-center justify-center"
              style={{ background: "#D9EFEC" }}
            >
              <span className="font-bold text-[#24343D] text-xs">JLT</span>
            </div>
            <span className="font-semibold text-[#24343D]">JLT Group</span>
          </div>
          <div className="text-xs text-gray-400">Secure sign-up</div>
        </div>
      </div>

      {/* Progress bar */}
      {step !== "complete" && (
        <div className="bg-white border-b border-gray-100 px-6 py-3">
          <div className="max-w-7xl mx-auto">
            <div className="flex items-center gap-2">
              {steps.slice(0, 3).map((s, i) => (
                <React.Fragment key={s.key}>
                  <div className="flex items-center gap-1.5">
                    <div
                      className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-semibold transition-all ${
                        i < stepIndex
                          ? "bg-[#25736F] text-white"
                          : i === stepIndex
                            ? "bg-[#D9EFEC] text-[#24343D]"
                            : "bg-gray-100 text-gray-400"
                      }`}
                    >
                      {i < stepIndex ? <CheckCircle2 size={14} /> : i + 1}
                    </div>
                    <span
                      className={`text-xs font-medium ${
                        i === stepIndex ? "text-[#24343D]" : "text-gray-400"
                      }`}
                    >
                      {s.label}
                    </span>
                  </div>
                  {i < 2 && (
                    <div
                      className={`flex-1 h-0.5 ${i < stepIndex ? "bg-[#25736F]" : "bg-gray-200"}`}
                    />
                  )}
                </React.Fragment>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Content */}
      <div className="mx-auto max-w-7xl px-4 sm:px-6 py-8">
        {startSessionMutation.isPending && step === "plan" ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="animate-spin text-[#25736F]" size={32} />
          </div>
        ) : step === "plan" ? (
          <PlanStep onNext={handlePlanNext} />
        ) : step === "contract" && sessionToken ? (
          signedSessionToken === sessionToken ? (
            <div className="portal-page min-w-0 space-y-6">
              <Button variant="outline" onClick={() => handleBack("plan")}>
                <ArrowLeft size={18} className="mr-2" /> Back to Plan
              </Button>
              <div className="portal-page-header flex-col items-start">
                <h1 className="text-2xl font-bold text-[#24343D]">
                  Contract already signed
                </h1>
                <p className="text-gray-500 text-sm">
                  Your signed contract is saved and cannot be changed. You do
                  not need to sign again to continue your existing payment.
                </p>
              </div>
              <Button
                onClick={() => handleBack("payment")}
                style={{ background: "#25736F", color: "#FFFFFF" }}
              >
                Continue to Payment <ChevronRight size={18} className="ml-1" />
              </Button>
            </div>
          ) : (
            <ContractStep
              sessionToken={sessionToken}
              onNext={handleContractNext}
              onBack={() => handleBack("plan")}
            />
          )
        ) : step === "payment" && sessionToken ? (
          <PaymentStep
            sessionToken={sessionToken}
            onBack={() => handleBack("contract")}
          />
        ) : step === "complete" && sessionToken ? (
          <CompleteStep sessionToken={sessionToken} />
        ) : (
          <div className="text-center py-20 text-gray-400">Loading...</div>
        )}
      </div>
    </div>
  );
}
