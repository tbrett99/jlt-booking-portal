import { useState, useRef, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import {
  CheckCircle2, Upload, Clock, User,
  FileText, AlertCircle, Loader2, CreditCard,
  Heart, CalendarDays, ChevronDown, ChevronUp, Lock, Mail, Users, XCircle,
} from "lucide-react";

const PAYMENT_DAYS = [
  { value: 1 as const, label: "1st" },
  { value: 15 as const, label: "15th" },
  { value: 28 as const, label: "28th" },
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

type SectionKey = "personal" | "bank" | "emergency" | "documents" | "payment" | "jltemail";

function Section({
  title, icon, complete, open, onToggle, children,
}: {
  title: string; icon: React.ReactNode; complete: boolean;
  open: boolean; onToggle: () => void; children: React.ReactNode;
}) {
  return (
    <Card className={"portal-panel " + (`transition-all ${complete ? "border-emerald-500/40" : "border-border"}`)}>
      <CardHeader className="pb-3 cursor-pointer select-none" onClick={onToggle}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            {complete
              ? <CheckCircle2 size={16} className="text-emerald-500 shrink-0" />
              : <AlertCircle size={16} className="text-amber-500 shrink-0" />}
            <span className="text-sm font-semibold flex items-center gap-1.5">{icon}{title}</span>
            {complete && (
              <Badge variant="outline" className="text-xs text-emerald-600 border-emerald-500/40 bg-emerald-500/10 ml-1">
                Complete
              </Badge>
            )}
          </div>
          {open ? <ChevronUp size={15} className="text-muted-foreground" /> : <ChevronDown size={15} className="text-muted-foreground" />}
        </div>
      </CardHeader>
      {open && <CardContent className="pt-0">{children}</CardContent>}
    </Card>
  );
}

export default function OnboardingDashboard() {
  const { user, loading: authLoading, error: authError } = useAuth({ redirectOnUnauthenticated: true });
  const sessionLock = usePortalSessionLock();
  const utils = trpc.useUtils();

  const ownAgentAvailable = !authLoading && !authError && !sessionLock.locked &&
    user?.role === "agent" && Number.isSafeInteger(user.id) && user.id > 0 &&
    user.isActive === true && !user.readOnly && !(user as any).supportImpersonation &&
    !(user as any).impersonatedBy && !(user as any).businessStaffOnly &&
    ["active", "onboarding"].includes(user.portalStatus);
  const actorKey = `${user?.id ?? "anonymous"}:${ownAgentAvailable}`;
  const actorRef = useRef({ key: actorKey, version: 0 });
  if (actorRef.current.key !== actorKey) {
    actorRef.current = { key: actorKey, version: actorRef.current.version + 1 };
  }
  const [directDebitMessage, setDirectDebitMessage] = useState<{ version: number; text: string } | null>(null);
  const directDebitStatus = trpc.crm.agentCrm.getMyOnboardingDirectDebitStatus.useQuery(undefined, {
    enabled: ownAgentAvailable,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: false,
  });
  const previousActor = useRef({ key: actorKey, available: ownAgentAvailable });
  useEffect(() => {
    if (previousActor.current.key !== actorKey) {
      setDirectDebitMessage(null);
      // An already-enabled query has the same no-input key across actor changes.
      // Refresh once for the new owner, never reuse the old owner's ready result.
      if (previousActor.current.available && ownAgentAvailable) void directDebitStatus.refetch();
      previousActor.current = { key: actorKey, available: ownAgentAvailable };
    }
  }, [actorKey, ownAgentAvailable]);
  const verifiedDirectDebit = ownAgentAvailable && previousActor.current.key === actorKey && !directDebitStatus.isLoading &&
    !directDebitStatus.isFetching && !directDebitStatus.isError &&
    directDebitStatus.data?.userId === user?.id ? directDebitStatus.data : null;
  const directDebitNotice = !verifiedDirectDebit
    ? "Direct Debit status unavailable — setup is not confirmed. Refresh the status or contact the JLT team; do not submit another payment."
    : verifiedDirectDebit.status === "pending"
      ? "Direct Debit setup pending — awaiting confirmation. Do not submit another payment."
      : verifiedDirectDebit.status === "review"
        ? "Direct Debit setup needs review — contact the JLT team. Do not submit another payment."
        : verifiedDirectDebit.status === "exempt"
          ? "Payment exemption verified — no individual subscription required."
          : verifiedDirectDebit.status === "ready"
            ? "Direct Debit setup verified."
            : "Direct Debit status unavailable — setup is not confirmed. Contact the JLT team; do not submit another payment.";

  const { data: profileData, isLoading: profileLoading } = trpc.crm.agentCrm.getMyProfile.useQuery(undefined, {
    enabled: !!user,
  });
  const profile = profileData?.profile;

  const [openSection, setOpenSection] = useState<SectionKey>("personal");

  const [name, setName] = useState("");
  const [personalEmail, setPersonalEmail] = useState("");
  const [mobile, setMobile] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [addressLine1, setAddressLine1] = useState("");
  const [addressLine2, setAddressLine2] = useState("");
  const [city, setCity] = useState("");
  const [postcode, setPostcode] = useState("");

  const [bankAccountName, setBankAccountName] = useState("");
  const [bankSortCode, setBankSortCode] = useState("");
  const [bankAccountNumber, setBankAccountNumber] = useState("");

  const [emergencyContactName, setEmergencyContactName] = useState("");
  const [emergencyContactPhone, setEmergencyContactPhone] = useState("");
  const [ukRegion, setUkRegion] = useState("");

  const [preferredPaymentDay, setPreferredPaymentDay] = useState<1 | 15 | 28 | null>(null);

  // JLT email preference
  const [jltEmailFormat, setJltEmailFormat] = useState<"personal" | "business" | null>(null);
  const [jltFirstName, setJltFirstName] = useState("");
  const [jltLastName, setJltLastName] = useState("");
  const [jltBusinessSlug, setJltBusinessSlug] = useState("");

  const { data: teamInviteStatus } = trpc.join.getMyTeamInviteStatus.useQuery(undefined, { enabled: !!user });
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [inviteSuccess, setInviteSuccess] = useState("");
  const agentSendInvite = trpc.join.agentSendTeamInvite.useMutation({
    onSuccess: () => {
      setInviteSuccess(`Invitation sent to ${inviteEmail}`);
      setInviteEmail("");
      setInviteError("");
      utils.join.getMyTeamInviteStatus.invalidate();
    },
    onError: (err) => { setInviteError(err.message ?? "Failed to send invite"); },
  });
  const handleAgentInvite = () => {
    setInviteError(""); setInviteSuccess("");
    if (!inviteEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail)) {
      setInviteError("Please enter a valid email address"); return;
    }
    agentSendInvite.mutate({ invitedEmail: inviteEmail, origin: window.location.origin });
  };

  const [idUploading, setIdUploading] = useState(false);
  const [poaUploading, setPoaUploading] = useState(false);
  const idRef = useRef<HTMLInputElement>(null);
  const poaRef = useRef<HTMLInputElement>(null);

  const [initialised, setInitialised] = useState(false);
  const [saving, setSaving] = useState<SectionKey | null>(null);

  useEffect(() => {
    if (!initialised && (profile !== undefined || user)) {
      setName(user?.name ?? "");
      setPersonalEmail(profile?.personalEmail ?? "");
      setMobile(profile?.mobile ?? "");
      setBusinessName((profile as any)?.businessName ?? "");
      setAddressLine1(profile?.addressLine1 ?? "");
      setAddressLine2(profile?.addressLine2 ?? "");
      setCity(profile?.city ?? "");
      setPostcode(profile?.postcode ?? "");
      setBankAccountName((profile as any)?.bankAccountName ?? "");
      setBankSortCode((profile as any)?.bankSortCode ? "••-••-••" : "");
      setBankAccountNumber((profile as any)?.bankAccountNumber ? "••••••••" : "");
      setEmergencyContactName((profile as any)?.emergencyContactName ?? "");
      setEmergencyContactPhone((profile as any)?.emergencyContactPhone ?? "");
      setUkRegion((profile as any)?.ukRegion ?? "");
      const d = (profile as any)?.preferredPaymentDay;
      if (d === 1 || d === 15 || d === 28) setPreferredPaymentDay(d);
      // Restore JLT email preference
      const savedJltEmail = (profile as any)?.jltEmailPreference ?? "";
      if (savedJltEmail) {
        const localPart = savedJltEmail.replace("@thejltgroup.co.uk", "");
        if (localPart.includes(".")) {
          // Could be first.last or business — try to detect
          const parts = localPart.split(".");
          if (parts.length === 2 && /^[a-z]+$/.test(parts[0]) && /^[a-z]+$/.test(parts[1])) {
            setJltEmailFormat("personal");
            setJltFirstName(parts[0]);
            setJltLastName(parts[1]);
          } else {
            setJltEmailFormat("business");
            setJltBusinessSlug(localPart);
          }
        } else {
          setJltEmailFormat("business");
          setJltBusinessSlug(localPart);
        }
      }
      setInitialised(true);
    }
  }, [profile, user, initialised]);

  // Pre-fill JLT name fields from the user's name
  useEffect(() => {
    if (name && !jltFirstName && !jltLastName) {
      const parts = name.trim().split(" ");
      if (parts.length >= 2) {
        setJltFirstName(parts[0].toLowerCase().replace(/[^a-z]/g, ""));
        setJltLastName(parts[parts.length - 1].toLowerCase().replace(/[^a-z]/g, ""));
      }
    }
  }, [name]);

  const saveProfile = trpc.crm.agentCrm.saveOnboardingProfile.useMutation({
    onSuccess: () => utils.crm.agentCrm.getMyProfile.invalidate(),
    onError: (e) => toast.error(e.message),
  });

  const uploadDoc = trpc.crm.agentCrm.uploadOnboardingDoc.useMutation({
    onSuccess: () => utils.crm.agentCrm.getMyProfile.invalidate(),
    onError: (e) => toast.error(e.message),
  });

  // Computed JLT email preview
  const jltEmailPreview = (() => {
    if (jltEmailFormat === "personal" && jltFirstName && jltLastName) {
      return `${jltFirstName.toLowerCase().replace(/[^a-z]/g, "")}.${jltLastName.toLowerCase().replace(/[^a-z]/g, "")}@thejltgroup.co.uk`;
    }
    if (jltEmailFormat === "business" && jltBusinessSlug) {
      return `${jltBusinessSlug.toLowerCase().replace(/[^a-z0-9._-]/g, "")}@thejltgroup.co.uk`;
    }
    return null;
  })();

  const personalComplete = !!(name.trim() && personalEmail.trim() && mobile.trim() && addressLine1.trim() && city.trim() && postcode.trim() && ukRegion.trim());
  const bankComplete = !!((profile as any)?.bankAccountName && (profile as any)?.bankSortCode && (profile as any)?.bankAccountNumber);
  const emergencyComplete = !!((profile as any)?.emergencyContactName && (profile as any)?.emergencyContactPhone);
  const docsComplete = !!(profile?.idDocUrl && profile?.proofOfAddressUrl);
  const paymentComplete = verifiedDirectDebit?.status === "ready" || verifiedDirectDebit?.status === "exempt";
  const jltEmailComplete = !!((profile as any)?.jltEmailPreference);
  const allComplete = personalComplete && bankComplete && emergencyComplete && docsComplete && paymentComplete && jltEmailComplete;

  const handleSavePersonal = async () => {
    if (!name.trim()) { toast.error("Full name is required"); return; }
    if (!personalEmail.trim()) { toast.error("Personal email is required"); return; }
    if (!personalEmail.includes("@")) { toast.error("Please enter a valid email address"); return; }
    if (!mobile.trim()) { toast.error("Mobile number is required"); return; }
    if (!addressLine1.trim() || !city.trim() || !postcode.trim()) { toast.error("Full address is required"); return; }
    if (!ukRegion.trim()) { toast.error("Please select your UK region"); return; }
    setSaving("personal");
    try {
      await saveProfile.mutateAsync({
        name, personalEmail: personalEmail || null, mobile: mobile || null,
        businessName: businessName || null,
        addressLine1: addressLine1 || null, addressLine2: addressLine2 || null,
        city: city || null, postcode: postcode || null,
        ukRegion: ukRegion || null,
        notifyOnComplete: false,
      });
      toast.success("Personal details saved");
      setOpenSection("bank");
    } finally { setSaving(null); }
  };

  const handleSaveBank = async () => {
    if (!bankAccountName.trim()) { toast.error("Account name is required"); return; }
    if (!bankSortCode.includes("\u2022") && bankSortCode.replace(/[^0-9]/g, "").length !== 6) {
      toast.error("Sort code must be 6 digits (e.g. 12-34-56)"); return;
    }
    if (!bankAccountNumber.includes("\u2022") && bankAccountNumber.replace(/[^0-9]/g, "").length !== 8) {
      toast.error("Account number must be 8 digits"); return;
    }
    setSaving("bank");
    try {
      await saveProfile.mutateAsync({
        name,
        bankAccountName: bankAccountName || null,
        bankSortCode: bankSortCode.includes("\u2022") ? null : bankSortCode.replace(/[^0-9]/g, "") || null,
        bankAccountNumber: bankAccountNumber.includes("\u2022") ? null : bankAccountNumber.replace(/[^0-9]/g, "") || null,
        notifyOnComplete: false,
      });
      toast.success("Bank details saved");
      setOpenSection("emergency");
    } finally { setSaving(null); }
  };

  const handleSaveEmergency = async () => {
    if (!emergencyContactName.trim()) { toast.error("Emergency contact name is required"); return; }
    if (!emergencyContactPhone.trim()) { toast.error("Emergency contact phone is required"); return; }
    setSaving("emergency");
    try {
      await saveProfile.mutateAsync({
        name,
        emergencyContactName: emergencyContactName || null,
        emergencyContactPhone: emergencyContactPhone || null,
        notifyOnComplete: false,
      });
      toast.success("Emergency contact saved");
      setOpenSection("documents");
    } finally { setSaving(null); }
  };

  const handleSavePaymentDay = async () => {
    if (!preferredPaymentDay) { toast.error("Please select a payment date"); return; }
    if (!ownAgentAvailable) return;
    const version = actorRef.current.version;
    setSaving("payment");
    try {
      const result = await saveProfile.mutateAsync({
        name, preferredPaymentDay, notifyOnComplete: false,
      });
      if (actorRef.current.version !== version) return;
      const setup = result.directDebitSetup;
      if (setup.status === "ready" || setup.status === "exempt") {
        setDirectDebitMessage(null);
        toast.success(setup.status === "exempt" ? "Payment day saved — payment exemption verified" : "Payment day saved — Direct Debit setup verified");
      } else {
        const message = `Payment day saved — Direct Debit setup ${setup.status === "review" ? "needs review" : "pending"}. Do not submit another payment.`;
        setDirectDebitMessage({ version, text: message });
        toast.message(message);
      }
      setOpenSection("jltemail");
      utils.crm.agentCrm.getMyProfile.invalidate();
      void directDebitStatus.refetch();
    } finally { setSaving(null); }
  };

  const handleSaveJltEmail = async () => {
    if (!jltEmailPreview) { toast.error("Please complete your JLT email address"); return; }
    if (!ownAgentAvailable) return;
    const version = actorRef.current.version;
    setSaving("jltemail");
    try {
      // A saved day is enough to request the final explicit reconciliation, not
      // evidence that onboarding is complete. The server decides the outcome.
      const isLastStep = personalComplete && bankComplete && emergencyComplete && docsComplete &&
        (!!(profile as any)?.preferredPaymentDay || verifiedDirectDebit?.status === "exempt");
      const result = await saveProfile.mutateAsync({
        name,
        jltEmailPreference: jltEmailPreview,
        notifyOnComplete: isLastStep,
      });
      if (actorRef.current.version !== version) return;
      if (isLastStep && (result.directDebitSetup.status === "ready" || result.directDebitSetup.status === "exempt")) {
        setDirectDebitMessage(null);
        toast.success("Onboarding complete! The JLT team will set up your email and activate your portal access shortly.");
      } else if (isLastStep) {
        const message = `JLT email preference saved — Direct Debit setup ${result.directDebitSetup.status === "review" ? "needs review" : "pending"}. Onboarding is not complete; do not submit another payment.`;
        setDirectDebitMessage({ version, text: message });
        toast.message(message);
      } else {
        toast.success("JLT email preference saved");
      }
      utils.crm.agentCrm.getMyProfile.invalidate();
      void directDebitStatus.refetch();
    } finally { setSaving(null); }
  };

  const handleUploadDoc = async (file: File, docType: "id" | "proofOfAddress") => {
    if (file.size > 10 * 1024 * 1024) { toast.error("File must be under 10MB"); return; }
    if (docType === "id") setIdUploading(true); else setPoaUploading(true);
    try {
      const b64 = await fileToBase64(file);
      await uploadDoc.mutateAsync({ docType, fileBase64: b64, fileName: file.name, mimeType: file.type });
      toast.success(docType === "id" ? "ID document uploaded" : "Proof of address uploaded");
    } catch { toast.error("Upload failed. Please try again."); }
    finally {
      if (docType === "id") setIdUploading(false); else setPoaUploading(false);
    }
  };

  if (authLoading || profileLoading) {
    return (
      <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen flex items-center justify-center bg-background relative isolate py-6">
        <Loader2 size={24} className="animate-spin text-muted-foreground" />
      </div>
    );
  }

  const completedCount = [personalComplete, bankComplete, emergencyComplete, docsComplete, paymentComplete, jltEmailComplete].filter(Boolean).length;
  const totalSections = 6;

  return (
    <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] min-h-screen bg-[#F4F7F9] relative isolate py-6">
      <div className="bg-white border-b px-4 py-3 flex items-center gap-3">
        <div className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold" style={{ background: "#D9EFEC", color: "#0d1a26" }}>
          JLT
        </div>
        <span className="font-semibold text-sm">JLT Group</span>
        <span className="text-muted-foreground text-xs ml-auto">Secure onboarding</span>
      </div>

      <div className="max-w-7xl mx-auto px-4 py-8 space-y-5">
        <div className="portal-page-header flex-col rounded-xl p-5 text-[#24343D]" style={{ background: "#D9EFEC" }}>
          <h1 className="text-lg font-bold mb-1">Welcome to JLT Group!</h1>
          <p className="text-sm text-[#52636D] mb-3">
            Complete your profile below. Your portal access will be activated by the JLT team once everything is in order.
          </p>
          <div className="flex items-center gap-2">
            <div className="portal-panel flex-1 bg-white/20 rounded-full h-1.5">
              <div
                className="h-1.5 rounded-full transition-all duration-500"
                style={{ width: `${(completedCount / totalSections) * 100}%`, background: "#D9EFEC" }}
              />
            </div>
            <span className="text-xs text-[#52636D]">{completedCount}/{totalSections} complete</span>
          </div>
          {allComplete && (
            <div className="mt-3 flex items-center gap-2 text-sm font-medium" style={{ color: "#D9EFEC" }}>
              <CheckCircle2 size={15} />
              Profile complete — awaiting portal activation
            </div>
          )}
        </div>

        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]" data-account-workspace>
        <main className="min-w-0 space-y-4" aria-label="Onboarding account sections">
          <h2 className="text-base font-semibold">Complete your account details</h2>
        <Section title="Personal Details" icon={<User size={13} />} complete={personalComplete}
          open={openSection === "personal"} onToggle={() => setOpenSection(openSection === "personal" ? "bank" : "personal")}>
          <div className="grid gap-4 sm:grid-cols-2 [&>button]:sm:col-span-2">
            <div className="space-y-1">
              <Label className="text-xs">Full Legal Name *</Label>
              <Input value={name} onChange={e => setName(e.target.value)} placeholder="As it appears on your ID" className="h-9 text-sm" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Business / Trading Name <span className="text-muted-foreground">(optional)</span></Label>
              <Input value={businessName} onChange={e => setBusinessName(e.target.value)} placeholder="e.g. Smith Travel Ltd" className="h-9 text-sm" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Mobile Number *</Label>
              <Input value={mobile} onChange={e => setMobile(e.target.value)} placeholder="+44 7700 900000" className="h-9 text-sm" type="tel" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Personal Email *</Label>
              <Input value={personalEmail} onChange={e => setPersonalEmail(e.target.value)} placeholder="personal@email.com" className="h-9 text-sm" type="email" required />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Address Line 1 *</Label>
              <Input value={addressLine1} onChange={e => setAddressLine1(e.target.value)} placeholder="House number and street" className="h-9 text-sm" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Address Line 2 <span className="text-muted-foreground">(optional)</span></Label>
              <Input value={addressLine2} onChange={e => setAddressLine2(e.target.value)} placeholder="Flat, suite, etc." className="h-9 text-sm" />
            </div>
            <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">City *</Label>
                <Input value={city} onChange={e => setCity(e.target.value)} placeholder="City" className="h-9 text-sm" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Postcode *</Label>
                <Input value={postcode} onChange={e => setPostcode(e.target.value)} placeholder="Postcode" className="h-9 text-sm" />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">UK Region <span className="text-destructive ml-0.5">*</span></Label>
              <Select value={ukRegion} onValueChange={setUkRegion}>
                <SelectTrigger className="h-9 text-sm w-full">
                  <SelectValue placeholder="Select your region" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="East Midlands">East Midlands</SelectItem>
                  <SelectItem value="East of England">East of England</SelectItem>
                  <SelectItem value="London">London</SelectItem>
                  <SelectItem value="North East England">North East England</SelectItem>
                  <SelectItem value="North West England">North West England</SelectItem>
                  <SelectItem value="Northern Ireland">Northern Ireland</SelectItem>
                  <SelectItem value="Scotland">Scotland</SelectItem>
                  <SelectItem value="South East England">South East England</SelectItem>
                  <SelectItem value="South West England">South West England</SelectItem>
                  <SelectItem value="Wales">Wales</SelectItem>
                  <SelectItem value="West Midlands">West Midlands</SelectItem>
                  <SelectItem value="Yorkshire and the Humber">Yorkshire and the Humber</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button onClick={handleSavePersonal} disabled={saving === "personal"} className="w-full h-9 text-sm font-semibold max-w-full whitespace-normal" style={{ background: "#25736F", color: "#FFFFFF" }}>
              {saving === "personal" ? <Loader2 size={14} className="animate-spin mr-2" /> : null}
              Save & Continue
            </Button>
          </div>
        </Section>

        <Section title="Bank Details for Commission" icon={<CreditCard size={13} />} complete={bankComplete}
          open={openSection === "bank"} onToggle={() => setOpenSection(openSection === "bank" ? "personal" : "bank")}>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">Your commission payments will be sent to this account. Details are encrypted and stored securely.</p>
            <div className="space-y-1">
              <Label className="text-xs">Account Name *</Label>
              <Input value={bankAccountName} onChange={e => setBankAccountName(e.target.value)} placeholder="Name on bank account" className="h-9 text-sm" />
            </div>
            <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Sort Code *</Label>
                <Input
                  value={bankSortCode}
                  onChange={e => {
                    if (e.target.value.includes("\u2022")) return;
                    const d = e.target.value.replace(/[^0-9]/g, "").slice(0, 6);
                    const f = d.length >= 5 ? d.replace(/(\d{2})(\d{2})(\d{1,2})/, "$1-$2-$3")
                      : d.length >= 3 ? d.replace(/(\d{2})(\d{1,2})/, "$1-$2") : d;
                    setBankSortCode(f);
                  }}
                  onFocus={() => { if (bankSortCode === "\u2022\u2022-\u2022\u2022-\u2022\u2022") setBankSortCode(""); }}
                  placeholder="12-34-56" className="h-9 text-sm font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Account Number *</Label>
                <Input
                  value={bankAccountNumber}
                  onChange={e => {
                    if (e.target.value.includes("\u2022")) return;
                    setBankAccountNumber(e.target.value.replace(/[^0-9]/g, "").slice(0, 8));
                  }}
                  onFocus={() => { if (bankAccountNumber === "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022") setBankAccountNumber(""); }}
                  placeholder="12345678" className="h-9 text-sm font-mono"
                />
              </div>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Lock size={11} />
              Bank details are encrypted and never shared with third parties.
            </div>
            <Button onClick={handleSaveBank} disabled={saving === "bank"} className="w-full h-9 text-sm font-semibold max-w-full whitespace-normal" style={{ background: "#25736F", color: "#FFFFFF" }}>
              {saving === "bank" ? <Loader2 size={14} className="animate-spin mr-2" /> : null}
              Save & Continue
            </Button>
          </div>
        </Section>

        <Section title="Emergency Contact" icon={<Heart size={13} />} complete={emergencyComplete}
          open={openSection === "emergency"} onToggle={() => setOpenSection(openSection === "emergency" ? "personal" : "emergency")}>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">Please provide a contact we can reach in case of an emergency.</p>
            <div className="space-y-1">
              <Label className="text-xs">Contact Name *</Label>
              <Input value={emergencyContactName} onChange={e => setEmergencyContactName(e.target.value)} placeholder="Full name" className="h-9 text-sm" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Contact Phone Number *</Label>
              <Input value={emergencyContactPhone} onChange={e => setEmergencyContactPhone(e.target.value)} placeholder="+44 7700 900000" className="h-9 text-sm" type="tel" />
            </div>
            <Button onClick={handleSaveEmergency} disabled={saving === "emergency"} className="w-full h-9 text-sm font-semibold max-w-full whitespace-normal" style={{ background: "#25736F", color: "#FFFFFF" }}>
              {saving === "emergency" ? <Loader2 size={14} className="animate-spin mr-2" /> : null}
              Save & Continue
            </Button>
          </div>
        </Section>

        <Section title="Identity Documents" icon={<FileText size={13} />} complete={docsComplete}
          open={openSection === "documents"} onToggle={() => setOpenSection(openSection === "documents" ? "personal" : "documents")}>
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">We require a copy of your photo ID and a recent proof of address for compliance. Accepted: JPG, PNG, PDF (max 10MB).</p>
            <div className="rounded-lg border p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {profile?.idDocUrl ? <CheckCircle2 size={16} className="text-emerald-500" /> : <AlertCircle size={16} className="text-amber-500" />}
                  <div>
                    <p className="text-sm font-medium">Photo ID</p>
                    <p className="text-xs text-muted-foreground">Passport, driving licence, or national ID card</p>
                  </div>
                </div>
                {profile?.idDocUrl && <a href={profile.idDocUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 underline">View</a>}
              </div>
              <input ref={idRef} type="file" accept="image/*,.pdf" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) handleUploadDoc(f, "id"); }} />
              <Button variant="outline" size="sm" className="w-full text-xs h-8 max-w-full whitespace-normal" disabled={idUploading} onClick={() => idRef.current?.click()}>
                {idUploading ? <Loader2 size={12} className="animate-spin mr-1.5" /> : <Upload size={12} className="mr-1.5" />}
                {profile?.idDocUrl ? "Replace ID Document" : "Upload ID Document"}
              </Button>
            </div>
            <div className="rounded-lg border p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {profile?.proofOfAddressUrl ? <CheckCircle2 size={16} className="text-emerald-500" /> : <AlertCircle size={16} className="text-amber-500" />}
                  <div>
                    <p className="text-sm font-medium">Proof of Address</p>
                    <p className="text-xs text-muted-foreground">Bank statement or utility bill (dated within 3 months)</p>
                  </div>
                </div>
                {profile?.proofOfAddressUrl && <a href={profile.proofOfAddressUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 underline">View</a>}
              </div>
              <input ref={poaRef} type="file" accept="image/*,.pdf" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) handleUploadDoc(f, "proofOfAddress"); }} />
              <Button variant="outline" size="sm" className="w-full text-xs h-8 max-w-full whitespace-normal" disabled={poaUploading} onClick={() => poaRef.current?.click()}>
                {poaUploading ? <Loader2 size={12} className="animate-spin mr-1.5" /> : <Upload size={12} className="mr-1.5" />}
                {profile?.proofOfAddressUrl ? "Replace Proof of Address" : "Upload Proof of Address"}
              </Button>
            </div>
            {docsComplete && (
              <Button onClick={() => setOpenSection("payment")} className="w-full h-9 text-sm font-semibold max-w-full whitespace-normal" style={{ background: "#25736F", color: "#FFFFFF" }}>
                Continue to Payment Date
              </Button>
            )}
          </div>
        </Section>

        <Section title="Monthly Payment Date" icon={<CalendarDays size={13} />} complete={paymentComplete}
          open={openSection === "payment"} onToggle={() => setOpenSection(openSection === "payment" ? "personal" : "payment")}>
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Choose your preferred day for the monthly membership subscription. Saving a payment day does not confirm Direct Debit setup.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {PAYMENT_DAYS.map(({ value, label }) => (
                <button
                  key={value}
                  onClick={() => setPreferredPaymentDay(value)}
                  className={`rounded-lg border p-3 text-center transition-all ${
                    preferredPaymentDay === value
                      ? "border-[#D9EFEC] bg-[#D9EFEC]/10 font-semibold"
                      : "border-border hover:border-[#D9EFEC]/50"
                  }`}
                >
                  <div className="text-xl font-bold">{label}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">of month</div>
                </button>
              ))}
            </div>
            {preferredPaymentDay && (
              <p className="text-xs text-muted-foreground bg-muted/50 rounded-lg p-3">
                Your saved payment preference is the <strong>{preferredPaymentDay === 1 ? "1st" : preferredPaymentDay === 15 ? "15th" : "28th"}</strong> of the month. An existing subscription keeps its GoCardless collection schedule; saving this preference does not change or backdate payments. New setup remains subject to the joining-fee period and provider readiness.
              </p>
            )}
            <Button
              onClick={handleSavePaymentDay}
              disabled={!preferredPaymentDay || saving === "payment"}
              className="w-full h-9 text-sm font-semibold max-w-full whitespace-normal"
              style={{ background: "#25736F", color: "#FFFFFF" }}
            >
              {saving === "payment" ? <Loader2 size={14} className="animate-spin mr-2" /> : null}
              Save & Continue
            </Button>
          </div>
        </Section>

        <div role="status" aria-label="Monthly Direct Debit status" className={`rounded-lg border p-3 text-xs space-y-2 ${paymentComplete ? "border-border text-muted-foreground" : "border-amber-200 bg-amber-50 text-amber-800"}`}>
          {(profile as any)?.preferredPaymentDay && <p>Payment day saved: {(profile as any).preferredPaymentDay} of the month.</p>}
          <p>{directDebitStatus.isFetching && ownAgentAvailable ? "Checking Direct Debit status — setup is not confirmed yet." : directDebitNotice}</p>
          {!paymentComplete && directDebitMessage?.version === actorRef.current.version && <p>{directDebitMessage.text}</p>}
          <Button variant="outline" size="sm" onClick={() => { if (ownAgentAvailable) void directDebitStatus.refetch(); }} disabled={!ownAgentAvailable || directDebitStatus.isFetching}>
            Refresh Direct Debit status
          </Button>
        </div>

        <Section title="JLT Email Address" icon={<Mail size={13} />} complete={jltEmailComplete}
          open={openSection === "jltemail"} onToggle={() => setOpenSection(openSection === "jltemail" ? "personal" : "jltemail")}>
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">
              As a JLT Group member, you'll receive a <strong>@thejltgroup.co.uk</strong> email address. Choose the format you'd prefer.
            </p>

            {/* Format selector */}
            <div className="grid grid-cols-1 gap-2">
              <button
                onClick={() => setJltEmailFormat("personal")}
                className={`rounded-lg border p-3 text-left transition-all ${
                  jltEmailFormat === "personal"
                    ? "border-[#D9EFEC] bg-[#D9EFEC]/10"
                    : "border-border hover:border-[#D9EFEC]/50"
                }`}
              >
                <div className="flex items-center gap-2 mb-1">
                  <div className={`w-3.5 h-3.5 rounded-full border-2 flex items-center justify-center shrink-0 ${jltEmailFormat === "personal" ? "border-[#25736F]" : "border-muted-foreground"}`}>
                    {jltEmailFormat === "personal" && <div className="w-1.5 h-1.5 rounded-full bg-[#25736F]" />}
                  </div>
                  <span className="text-sm font-medium">Personal format</span>
                </div>
                <p className="text-xs text-muted-foreground ml-5.5">firstname.lastname@thejltgroup.co.uk</p>
              </button>

              <button
                onClick={() => setJltEmailFormat("business")}
                className={`rounded-lg border p-3 text-left transition-all ${
                  jltEmailFormat === "business"
                    ? "border-[#D9EFEC] bg-[#D9EFEC]/10"
                    : "border-border hover:border-[#D9EFEC]/50"
                }`}
              >
                <div className="flex items-center gap-2 mb-1">
                  <div className={`w-3.5 h-3.5 rounded-full border-2 flex items-center justify-center shrink-0 ${jltEmailFormat === "business" ? "border-[#25736F]" : "border-muted-foreground"}`}>
                    {jltEmailFormat === "business" && <div className="w-1.5 h-1.5 rounded-full bg-[#25736F]" />}
                  </div>
                  <span className="text-sm font-medium">Business format</span>
                </div>
                <p className="text-xs text-muted-foreground ml-5.5">yourbusiness@thejltgroup.co.uk</p>
              </button>
            </div>

            {/* Personal format fields */}
            {jltEmailFormat === "personal" && (
              <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label className="text-xs">First Name *</Label>
                  <Input
                    value={jltFirstName}
                    onChange={e => setJltFirstName(e.target.value.toLowerCase().replace(/[^a-z]/g, ""))}
                    placeholder="firstname"
                    className="h-9 text-sm font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Last Name *</Label>
                  <Input
                    value={jltLastName}
                    onChange={e => setJltLastName(e.target.value.toLowerCase().replace(/[^a-z]/g, ""))}
                    placeholder="lastname"
                    className="h-9 text-sm font-mono"
                  />
                </div>
              </div>
            )}

            {/* Business format field */}
            {jltEmailFormat === "business" && (
              <div className="space-y-1">
                <Label className="text-xs">Business Name / Slug *</Label>
                <Input
                  value={jltBusinessSlug}
                  onChange={e => setJltBusinessSlug(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ""))}
                  placeholder="yourbusiness"
                  className="h-9 text-sm font-mono"
                />
                <p className="text-xs text-muted-foreground">Lowercase letters, numbers, dots, hyphens only.</p>
              </div>
            )}

            {/* Email preview */}
            {jltEmailPreview && (
              <div className="rounded-lg border border-[#D9EFEC]/40 bg-[#D9EFEC]/5 p-3">
                <p className="text-xs text-muted-foreground mb-1">Your JLT email address will be:</p>
                <p className="text-sm font-mono font-semibold text-[#0d1a26]">{jltEmailPreview}</p>
                <p className="text-xs text-muted-foreground mt-1.5">The JLT team will set this up for you after your onboarding is complete.</p>
              </div>
            )}

            <Button
              onClick={handleSaveJltEmail}
              disabled={!jltEmailPreview || saving === "jltemail"}
              className="w-full h-9 text-sm font-semibold max-w-full whitespace-normal"
              style={{ background: "#25736F", color: "#FFFFFF" }}
            >
              {saving === "jltemail" ? <Loader2 size={14} className="animate-spin mr-2" /> : null}
              {allComplete ? "Complete Onboarding" : "Save Email Preference"}
            </Button>
          </div>
        </Section>

        </main>
        <aside className="min-w-0 space-y-5" aria-label="Onboarding access and team context">
        <div className="flex items-start gap-3 p-4 rounded-xl border border-amber-200 bg-amber-50">
          <Clock size={16} className="text-amber-500 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-amber-800">Training portal access coming soon</p>
            <p className="text-xs text-amber-700 mt-0.5">You'll receive your training portal login details by email. In the meantime, please complete your profile below.</p>
          </div>
        </div>

        {/* ── Team Member Invite ─────────────────────────────────────────────── */}
        {teamInviteStatus?.isTeam && teamInviteStatus.remainingSlots > 0 && (
          <div className="rounded-xl border-2 p-4 space-y-3" style={{ borderColor: "#D9EFEC", background: "#F4F7F9" }}>
            <div className="flex items-center gap-2">
              <Users size={16} className="shrink-0" style={{ color: "#059669" }} />
              <h3 className="text-sm font-semibold" style={{ color: "#065f46" }}>
                Invite Your Team {teamInviteStatus.remainingSlots === 1 ? "Member" : "Members"}
              </h3>
              <span className="ml-auto text-xs font-semibold px-2 py-0.5 rounded-full" style={{ background: "#D9EFEC", color: "#24343D" }}>
                {teamInviteStatus.remainingSlots} slot{teamInviteStatus.remainingSlots !== 1 ? "s" : ""} remaining
              </span>
            </div>
            <p className="text-sm" style={{ color: "#065f46" }}>
              You signed up as a {teamInviteStatus.maxMembers === 2 ? "Duo" : "Trio"} — send an invitation to your team member{teamInviteStatus.maxMembers > 2 ? "s" : ""}. They'll sign their own contract at no extra cost.
            </p>
            {teamInviteStatus.invitesSent.length > 0 && (
              <div className="space-y-1">
                {teamInviteStatus.invitesSent.map((inv) => (
                  <div key={inv.email} className="flex items-center gap-2 text-xs">
                    {inv.status === "accepted" ? (
                      <CheckCircle2 size={13} style={{ color: "#059669" }} />
                    ) : inv.expired ? (
                      <XCircle size={13} className="text-red-400" />
                    ) : (
                      <Clock size={13} className="text-amber-500" />
                    )}
                    <span className="text-muted-foreground">{inv.email}</span>
                    <span className={`font-medium ${
                      inv.status === "accepted" ? "text-emerald-600" :
                      inv.expired ? "text-red-400" : "text-amber-600"
                    }`}>
                      {inv.status === "accepted" ? "Joined" : inv.expired ? "Expired" : "Invite sent"}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex gap-2">
              <Input
                placeholder="teammate@example.com"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleAgentInvite()}
                className="h-9 text-sm"
                style={{ borderColor: inviteError ? undefined : "#DCE5E8" }}
              />
              <Button
                onClick={handleAgentInvite}
                disabled={agentSendInvite.isPending}
                className="shrink-0 h-9 text-sm font-semibold max-w-full whitespace-normal"
                style={{ background: "#25736F", color: "#FFFFFF" }}
              >
                {agentSendInvite.isPending ? <Loader2 size={14} className="animate-spin" /> : "Send Invite"}
              </Button>
            </div>
            {inviteError && <p className="text-xs text-red-500">{inviteError}</p>}
            {inviteSuccess && (
              <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: "#059669" }}>
                <CheckCircle2 size={13} /> {inviteSuccess}
              </div>
            )}
          </div>
        )}

        {allComplete && (
          <div className="rounded-xl p-5 border border-emerald-500/40 bg-emerald-500/10 text-center space-y-2">
            <CheckCircle2 size={32} className="text-emerald-500 mx-auto" />
            <h3 className="font-semibold text-sm">Profile Complete!</h3>
            <p className="text-xs text-muted-foreground">
              The JLT team will review your profile and activate your portal access. You will receive an email once you are ready to go.
            </p>
            <p className="text-xs text-muted-foreground">
              Questions? Email <a href="mailto:memberships@thejltgroup.co.uk" className="underline">memberships@thejltgroup.co.uk</a>
            </p>
          </div>
        )}

        <div className="text-center text-xs text-gray-400 pb-6">
          Need help? <a href="mailto:memberships@thejltgroup.co.uk" className="underline text-gray-500">memberships@thejltgroup.co.uk</a>
        </div>
        </aside>
        </div>
      </div>
    </div>
  );
}
