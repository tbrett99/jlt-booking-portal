import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { PencilLine, CheckCircle2, Clock, XCircle, User, Mail, Phone, MapPin, Building2, CreditCard, Shield, Globe2, ArrowRight, Info } from "lucide-react";

const CHANGEABLE_FIELDS = [
  { name: "personalEmail", label: "Personal Email" },
  { name: "mobile", label: "Mobile Number" },
  { name: "addressLine1", label: "Address Line 1" },
  { name: "addressLine2", label: "Address Line 2" },
  { name: "city", label: "City" },
  { name: "postcode", label: "Postcode" },
  { name: "bankSortCode", label: "Bank Sort Code" },
  { name: "bankAccountNumber", label: "Bank Account Number" },
  { name: "bankAccountName", label: "Bank Account Name" },
  { name: "ukRegion", label: "UK Region" },
];

export default function MyProfile() {
  const { user } = useAuth();
  const { data, isLoading, refetch } = trpc.crm.agentCrm.getMyProfile.useQuery();
  const { data: changeRequests, refetch: refetchRequests } = trpc.crm.agentCrm.getMyChangeRequests.useQuery();
  const submitRequest = trpc.crm.agentCrm.submitChangeRequest.useMutation({
    onSuccess: () => {
      toast.success("Change request submitted — our team will review it shortly.");
      setRequestDialog(false);
      refetchRequests();
    },
    onError: (e) => toast.error(e.message),
  });

  const [requestDialog, setRequestDialog] = useState(false);
  const [form, setForm] = useState({ fieldName: "", fieldLabel: "", currentValue: "", requestedValue: "", reason: "" });

  const openRequest = (fieldName: string, fieldLabel: string, currentValue: string) => {
    setForm({ fieldName, fieldLabel, currentValue, requestedValue: "", reason: "" });
    setRequestDialog(true);
  };

  const profile = data?.profile;
  const tags = data?.tags ?? [];
  const suppliers = data?.suppliers ?? [];
  // Recognition only: use the canonical tag returned by the existing own-profile read.
  const hasTrailblazer = tags.includes("trailblazer");

  const statusColors: Record<string, string> = {
    pending: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400",
    approved: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400",
    rejected: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400",
  };

  if (isLoading) return (
    <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] p-4 sm:p-8 space-y-4">
      {[1,2,3].map(i => <div key={i} className="h-32 rounded-xl bg-muted animate-pulse" />)}
    </div>
  );

  return (
    <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] portal-v2-page p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      <div className="portal-page-header flex-col items-start">
        <p className="portal-v2-eyebrow">Your account</p>
        <h1 className="text-2xl font-bold">My Profile</h1>
        <p className="text-muted-foreground text-sm mt-1">View your details on file. To update any information, submit a change request and our team will review it.</p>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p className="break-words text-sm font-semibold">{user?.name}</p>
          {hasTrailblazer && (
            <Badge variant="outline" className="border-violet-200 bg-violet-50 text-violet-800" data-trailblazer-badge>
              Trailblazer
            </Badge>
          )}
        </div>
      </div>


      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]" data-account-workspace>
        <main className="min-w-0 space-y-6" aria-label="Account details">
      {/* Contact Details */}
      <Card className="portal-panel">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2"><User className="h-4 w-4" /> Contact Details</CardTitle>
        </CardHeader>
        <CardContent className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-4">
          <ProfileField label="Full Name" value={user?.name} icon={<User className="h-3.5 w-3.5" />} />
          <ProfileField label="JLT Email" value={profile?.jltEmail} icon={<Mail className="h-3.5 w-3.5" />} />
          <ProfileField label="Personal Email" value={profile?.personalEmail} icon={<Mail className="h-3.5 w-3.5" />}
            onRequest={() => openRequest("personalEmail", "Personal Email", profile?.personalEmail ?? "")} />
          <ProfileField label="Business Email" value={profile?.businessEmail} icon={<Mail className="h-3.5 w-3.5" />}
            onRequest={() => openRequest("businessEmail", "Business Email", profile?.businessEmail ?? "")} />
          <ProfileField label="Mobile" value={profile?.mobile} icon={<Phone className="h-3.5 w-3.5" />}
            onRequest={() => openRequest("mobile", "Mobile Number", profile?.mobile ?? "")} />
          <ProfileField label="UK Region" value={profile?.ukRegion} icon={<MapPin className="h-3.5 w-3.5" />}
            onRequest={() => openRequest("ukRegion", "UK Region", profile?.ukRegion ?? "")} />
          <ProfileField label="Address" value={[profile?.addressLine1, profile?.city, profile?.postcode].filter(Boolean).join(", ")} icon={<MapPin className="h-3.5 w-3.5" />}
            onRequest={() => openRequest("addressLine1", "Address", profile?.addressLine1 ?? "")} />
        </CardContent>
      </Card>

      {/* Business Details */}
      <Card className="portal-panel">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2"><Building2 className="h-4 w-4" /> Business Details</CardTitle>
        </CardHeader>
        <CardContent className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-4">
          <ProfileField label="Business Name" value={profile?.businessName} />
          <ProfileField label="Retailer Code" value={profile?.retailerCode} />
          <ProfileField label="Membership Tier" value={profile?.membershipTier} />
          <ProfileField label="Agent Status" value={profile?.agentStatus?.replace("_", " ")} />
        </CardContent>
      </Card>

      {/* Bank Details */}
      <Card className="portal-panel">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2"><CreditCard className="h-4 w-4" /> Bank Details</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div className="space-y-1">
              <p className="font-semibold">For commission and reimbursement payments only</p>
              <p className="leading-relaxed">
                Updating these bank details changes where JLT sends your commission and reimbursement payments. It does <strong>not</strong> update the bank account used for your monthly Direct Debit. To change your Direct Debit bank account, please email{" "}
                <a className="font-medium underline underline-offset-2" href="mailto:support@thejltgroup.co.uk">support@thejltgroup.co.uk</a>.
              </p>
            </div>
          </div>
          <div className="portal-form-grid grid grid-cols-1 gap-4 sm:grid-cols-2">
            <ProfileField label="Account Name" value={profile?.bankAccountName} icon={<CreditCard className="h-3.5 w-3.5" />}
              onRequest={() => openRequest("bankAccountName", "Bank Account Name", profile?.bankAccountName ?? "")} />
            <ProfileField label="Sort Code" value={profile?.bankSortCode ? "••-••-••" : undefined}
              onRequest={() => openRequest("bankSortCode", "Bank Sort Code", "")} />
            <ProfileField label="Account Number" value={profile?.bankAccountNumber ? "••••••••" : undefined}
              onRequest={() => openRequest("bankAccountNumber", "Bank Account Number", "")} />
          </div>
        </CardContent>
      </Card>

        </main>
        <aside className="min-w-0 space-y-5" aria-label="Profile context and change requests">
      <Card className="portal-panel border-[#DCE5E8] bg-[#E6F4F1]">
        <CardContent className="flex flex-col items-start gap-4 pt-6">
          <div className="flex gap-3"><div className="mt-0.5 rounded-xl bg-teal-100 p-2 text-teal-700"><Globe2 size={18} /></div><div><p className="font-semibold text-slate-900">My public travel profile</p><p className="mt-1 text-sm leading-relaxed text-slate-600">Create the profile consumers can discover on the JLT website. Nothing is public until the JLT team has approved it.</p></div></div>
          <Button className="shrink-0 bg-[#25736F] hover:bg-[#1D5C59] max-w-full whitespace-normal" onClick={() => { window.location.href = "/my-public-profile"; }}>Manage public profile <ArrowRight className="ml-2" size={16} /></Button>
        </CardContent>
      </Card>

      {/* Supplier Access */}
      {suppliers.length > 0 && (
        <Card className="portal-panel">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2"><Shield className="h-4 w-4" /> Supplier Access</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-2">
              {suppliers.map(s => (
                <Badge key={s} variant="secondary">{s}</Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tags */}
      {tags.length > 0 && (
        <Card className="portal-panel">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Tags</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-2">
              {tags.map(t => (
                <Badge key={t} variant="outline">{t}</Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Change Requests */}
      <Card className="portal-panel">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <PencilLine className="h-4 w-4" /> Change Requests
          </CardTitle>
        </CardHeader>
        <CardContent>
          {(!changeRequests || changeRequests.length === 0) ? (
            <p className="text-sm text-muted-foreground">No change requests submitted yet. Use the "Request Update" buttons above to request changes to your details.</p>
          ) : (
            <div className="space-y-3">
              {changeRequests.map(req => (
                <div key={req.id} className="flex min-w-0 flex-col items-start rounded-lg border p-3 gap-3 sm:flex-row sm:justify-between break-words">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{req.fieldLabel}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Requested: <span className="text-foreground">{req.requestedValue}</span></p>
                    {req.adminNote && <p className="text-xs text-muted-foreground mt-0.5">Note: {req.adminNote}</p>}
                    <p className="text-xs text-muted-foreground mt-1">{new Date(req.createdAt).toLocaleDateString("en-GB")}</p>
                  </div>
                  <Badge className={`text-xs flex-shrink-0 ${statusColors[req.status] ?? ""}`}>
                    {req.status === "pending" && <Clock className="h-3 w-3 mr-1" />}
                    {req.status === "approved" && <CheckCircle2 className="h-3 w-3 mr-1" />}
                    {req.status === "rejected" && <XCircle className="h-3 w-3 mr-1" />}
                    {req.status.charAt(0).toUpperCase() + req.status.slice(1)}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

        </aside>
      </div>

      {/* Change Request Dialog */}
      <Dialog open={requestDialog} onOpenChange={setRequestDialog}>
        <DialogContent className="portal-panel max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Request Update: {form.fieldLabel}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {form.fieldName.startsWith("bank") && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-950">
                This update is for <strong>commission and reimbursement payments only</strong>. It will not change the account used for your monthly Direct Debit. To change your Direct Debit bank account, email{" "}
                <a className="font-semibold underline underline-offset-2" href="mailto:support@thejltgroup.co.uk">support@thejltgroup.co.uk</a>.
              </div>
            )}
            {form.currentValue && (
              <div>
                <Label className="text-xs text-muted-foreground">Current Value</Label>
                <p className="text-sm mt-1">{form.currentValue}</p>
              </div>
            )}
            <div>
              <Label htmlFor="newValue">New Value</Label>
              <Input
                id="newValue"
                value={form.requestedValue}
                onChange={e => setForm({ ...form, requestedValue: e.target.value })}
                placeholder={`Enter new ${form.fieldLabel.toLowerCase()}`}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="reason">Reason (optional)</Label>
              <Textarea
                id="reason"
                value={form.reason}
                onChange={e => setForm({ ...form, reason: e.target.value })}
                placeholder="Why are you requesting this change?"
                className="mt-1 resize-none"
                rows={3}
              />
            </div>
          </div>
          <DialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end [&>button]:w-full sm:[&>button]:w-auto">
            <Button variant="outline" onClick={() => setRequestDialog(false)}>Cancel</Button>
            <Button
              onClick={() => submitRequest.mutate({
                fieldName: form.fieldName,
                fieldLabel: form.fieldLabel,
                currentValue: form.currentValue || undefined,
                requestedValue: form.requestedValue,
                reason: form.reason || undefined,
              })}
              disabled={!form.requestedValue.trim() || submitRequest.isPending}
            >
              {submitRequest.isPending ? "Submitting…" : "Submit Request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ProfileField({
  label, value, icon, onRequest,
}: {
  label: string;
  value?: string | null;
  icon?: React.ReactNode;
  onRequest?: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-2 sm:flex-row sm:justify-between">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground flex items-center gap-1">
          {icon}{label}
        </p>
        <p className="text-sm font-medium mt-0.5 break-words">
          {value || <span className="text-muted-foreground font-normal">Not on file</span>}
        </p>
      </div>
      {onRequest && (
        <Button variant="ghost" size="sm" className="h-7 text-xs flex-shrink-0 mt-3 max-w-full whitespace-normal" onClick={onRequest}>
          <PencilLine className="h-3 w-3 mr-1" /> Request Update
        </Button>
      )}
    </div>
  );
}
