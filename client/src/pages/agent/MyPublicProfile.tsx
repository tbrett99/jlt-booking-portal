import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { CheckCircle2, Clock3, FileImage, Globe2, Info, MapPin, Send, ShieldCheck, Sparkles, Upload } from "lucide-react";
import { Link } from "wouter";
import {
  buildPublicProfileDraftPayload,
  getPublicProfileDraftIssue,
  getPublicProfileSubmissionIssue,
  preserveDraftDuringPhotoUpload,
  publicProfileContentKey,
  publicProfileInitialForm,
  type PublicProfileForm,
} from "./publicProfileForm";

const channels = [
  ["websiteUrl", "Website"],
  ["instagramUrl", "Instagram"],
  ["tiktokUrl", "TikTok"],
  ["facebookUrl", "Facebook"],
  ["linkedinUrl", "LinkedIn"],
  ["youtubeUrl", "YouTube"],
  ["pinterestUrl", "Pinterest"],
] as const;

type FormState = PublicProfileForm;
const MAX_SPECIALITY_TAGS = 12;

const statusStyle: Record<string, string> = {
  draft: "bg-slate-100 text-slate-700 border-slate-200",
  in_review: "bg-amber-50 text-amber-800 border-amber-200",
  changes_requested: "bg-rose-50 text-rose-800 border-rose-200",
  published: "bg-emerald-50 text-emerald-800 border-emerald-200",
  hidden: "bg-slate-100 text-slate-700 border-slate-200",
};

function statusLabel(status?: string) {
  return (status ?? "draft").replace(/_/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());
}

export default function MyPublicProfile() {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const { data: profileData, isLoading } = trpc.consumerSite.profile.mine.useQuery();
  const { data: tags = [] } = trpc.consumerSite.tags.list.useQuery();
  const [form, setForm] = useState<FormState>(publicProfileInitialForm);
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [consent, setConsent] = useState(false);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [initialisedForUserId, setInitialisedForUserId] = useState<number | null>(null);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [submittedKey, setSubmittedKey] = useState<string | null>(null);
  const [savedMessageKey, setSavedMessageKey] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [readingPhoto, setReadingPhoto] = useState(false);
  const writeRequest = useRef<{ userId: number; key: string; kind: "save" | "submit"; wasPublished: boolean } | null>(null);
  const photoRequest = useRef<number | null>(null);
  const currentUserId = useRef(user?.id);
  const mounted = useRef(true);
  currentUserId.current = user?.id;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const profile = profileData?.profile;
  useEffect(() => {
    if (!user || isLoading || !profileData || initialisedForUserId === user.id) return;
    if (profile?.userId !== undefined && profile.userId !== user.id) return;
    const initialForm = {
      displayName: profile?.displayName ?? user?.name ?? "",
      businessName: profile?.businessName ?? "",
      biography: profile?.biography ?? "",
      listingTown: profile?.listingTown ?? "",
      enquiryDeliveryEmail: profile?.enquiryDeliveryEmail ?? "",
      websiteUrl: profile?.websiteUrl ?? "",
      instagramUrl: profile?.instagramUrl ?? "",
      tiktokUrl: profile?.tiktokUrl ?? "",
      facebookUrl: profile?.facebookUrl ?? "",
      linkedinUrl: profile?.linkedinUrl ?? "",
      youtubeUrl: profile?.youtubeUrl ?? "",
      pinterestUrl: profile?.pinterestUrl ?? "",
    };
    const initialTags = profileData.selectedTagIds ?? [];
    const initialConsent = Boolean(profile?.consentConfirmedAt);
    const initialPhoto = profile?.profilePhotoUrl ?? null;
    const key = publicProfileContentKey(initialForm, initialTags, initialConsent, initialPhoto);
    setForm(initialForm);
    setSelectedTagIds([...initialTags]);
    setConsent(initialConsent);
    setPhotoPreviewUrl(initialPhoto);
    setSavedKey(key);
    setSubmittedKey(profile && !["draft", "changes_requested"].includes(profile.reviewStatus) ? key : null);
    setSavedMessageKey(null);
    setWriteError(null);
    setInitialisedForUserId(user.id);
  }, [initialisedForUserId, isLoading, profile, profileData, user?.id, user?.name]);

  const completeWrite = (kind: "save" | "submit") => {
    const request = writeRequest.current;
    if (!mounted.current || !request || request.kind !== kind || request.userId !== currentUserId.current) return;
    setSavedKey(request.key);
    setSavedMessageKey(kind === "save" ? request.key : null);
    if (kind === "submit") setSubmittedKey(request.key);
    else if (!request.wasPublished) setSubmittedKey(null);
    setWriteError(null);
    toast.success(kind === "save" ? "Your public-profile draft has been saved." : "Your public profile has been submitted for JLT review.");
    void utils.consumerSite.profile.mine.invalidate();
  };
  const failWrite = (error: { message: string }) => {
    if (!mounted.current || writeRequest.current?.userId !== currentUserId.current) return;
    setWriteError(error.message);
    toast.error(error.message);
  };

  const saveDraft = trpc.consumerSite.profile.saveDraft.useMutation({
    onSuccess: () => completeWrite("save"),
    onError: failWrite,
    onSettled: () => { writeRequest.current = null; },
  });
  const submitForReview = trpc.consumerSite.profile.submitForReview.useMutation({
    onSuccess: () => completeWrite("submit"),
    onError: failWrite,
    onSettled: () => { writeRequest.current = null; },
  });
  const uploadPhoto = trpc.consumerSite.profile.uploadPhoto.useMutation({
    onSuccess: ({ url }) => {
      if (!mounted.current || photoRequest.current !== currentUserId.current) return;
      setForm(current => preserveDraftDuringPhotoUpload(current, url).form);
      setPhotoPreviewUrl(url);
      toast.success("Profile photograph uploaded. Your other profile fields have been kept in place.");
    },
    onError: error => { if (mounted.current && photoRequest.current === currentUserId.current) toast.error(error.message); },
    onSettled: () => { photoRequest.current = null; },
  });

  const ready = Boolean(user && initialisedForUserId === user.id && !isLoading && profileData);
  const contentKey = publicProfileContentKey(form, selectedTagIds, consent, photoPreviewUrl);
  const hasChanges = ready && contentKey !== savedKey;
  // A saved draft still needs its first submission. Saving must not falsely count as submitting.
  const canSubmit = ready && (submittedKey === null ? Boolean(profile) || hasChanges || savedMessageKey !== null : contentKey !== submittedKey);
  const busy = saveDraft.isPending || submitForReview.isPending || uploadPhoto.isPending || readingPhoto;
  const feedback = submittedKey === contentKey ? "Submitted for JLT review." : savedMessageKey === contentKey ? "Changes saved." : hasChanges ? "You have unsaved changes." : null;

  const destinationTags = useMemo(() => tags.filter(tag => tag.category === "destination"), [tags]);
  const travelTypeTags = useMemo(() => tags.filter(tag => tag.category === "travel_type"), [tags]);
  const liveProfileUrl = profile?.isPublished && profile.publicSlug ? `https://www.thejltgroup.co.uk/travel-agents/${profile.publicSlug}` : null;

  const update = (field: keyof FormState, value: string) => setForm(current => ({ ...current, [field]: value }));
  const toggleTag = (id: number, checked: boolean) => {
    if (checked && !selectedTagIds.includes(id) && selectedTagIds.length >= MAX_SPECIALITY_TAGS) {
      toast.error("You can choose up to 12 specialities. Untick one before choosing another.");
      return;
    }
    setSelectedTagIds(current => checked ? [...current, id] : current.filter(tagId => tagId !== id));
  };
  const biographyLength = form.biography.trim().length;
  const biographyRemaining = Math.max(0, 80 - biographyLength);

  const handlePhoto = (file?: File) => {
    if (!file || !ready || busy || writeRequest.current || photoRequest.current !== null || !user) return;
    if (!["image/jpeg", "image/jpg", "image/png"].includes(file.type)) {
      toast.error("Please upload a JPG or PNG profile photograph.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error("Profile photographs must be 5 MB or smaller.");
      return;
    }
    const reader = new FileReader();
    const ownerId = user.id;
    photoRequest.current = ownerId;
    setReadingPhoto(true);
    const failRead = () => {
      photoRequest.current = null;
      if (!mounted.current) return;
      setReadingPhoto(false);
      if (currentUserId.current === ownerId) toast.error("The image could not be read. Please try again.");
    };
    reader.onerror = failRead;
    reader.onabort = failRead;
    reader.onload = () => {
      if (!mounted.current) { photoRequest.current = null; return; }
      if (currentUserId.current !== ownerId) { photoRequest.current = null; setReadingPhoto(false); return; }
      const result = typeof reader.result === "string" ? reader.result.split(",")[1] : null;
      if (!result) return failRead();
      setReadingPhoto(false);
      uploadPhoto.mutate({ fileBase64: result, fileName: file.name, mimeType: file.type as "image/jpeg" | "image/jpg" | "image/png" });
    };
    try { reader.readAsDataURL(file); } catch { failRead(); }
  };

  const handleSave = () => {
    if (!user || !hasChanges || busy || writeRequest.current || photoRequest.current !== null) return;
    const issue = getPublicProfileDraftIssue(form, consent);
    if (issue) return toast.error(issue);
    writeRequest.current = { userId: user.id, key: contentKey, kind: "save", wasPublished: Boolean(profile?.isPublished) };
    setWriteError(null);
    saveDraft.mutate(buildPublicProfileDraftPayload(form, selectedTagIds, true));
  };

  const handleSubmitForReview = () => {
    if (!user || !canSubmit || busy || writeRequest.current || photoRequest.current !== null) return;
    const issue = getPublicProfileSubmissionIssue(form, selectedTagIds, consent, tags.length > 0);
    if (issue) return toast.error(issue);
    writeRequest.current = { userId: user.id, key: contentKey, kind: "submit", wasPublished: Boolean(profile?.isPublished) };
    setWriteError(null);
    submitForReview.mutate(buildPublicProfileDraftPayload(form, selectedTagIds, true));
  };

  if (isLoading) {
    return <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] p-4 sm:p-6 space-y-4 max-w-5xl mx-auto">{[1, 2, 3].map(item => <div className="h-40 rounded-2xl bg-muted animate-pulse" key={item} />)}</div>;
  }

  return (
    <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] p-4 sm:p-6 max-w-7xl mx-auto space-y-6 pb-12">
      <section className="portal-v2-hero rounded-xl border bg-white px-5 py-5">
        <div className="portal-page-header flex-col relative max-w-3xl">
          <Badge className="bg-[#D9EFEC] text-[#0d1a26] hover:bg-[#D9EFEC] border-0 mb-4">JLT Consumer Website</Badge>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">Create your public travel profile</h1>
          <p className="mt-3 text-[#52636D] leading-relaxed">Tell prospective customers what you specialise in and how you can help. Your draft is never public until the JLT team has reviewed and published it.</p>
          <div className="flex flex-wrap gap-2 mt-5 text-sm">
            <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5"><ShieldCheck size={15} className="text-[#25736F]" /> No contact details are published</span>
            <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5"><CheckCircle2 size={15} className="text-[#25736F]" /> Active agents only</span>
          </div>
        </div>
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]" data-account-workspace>
        <div className="space-y-6">
          <Card className="portal-panel rounded-2xl border-slate-200 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Sparkles size={18} className="text-[#25736F]" /> Your public introduction</CardTitle>
              <CardDescription>This content will be reviewed by JLT before it can appear on the consumer website.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="portal-form-grid grid gap-4 sm:grid-cols-2 grid-cols-1">
                <Field label="Display name" required><Input value={form.displayName} onChange={event => update("displayName", event.target.value)} placeholder="Your professional name" /></Field>
                <Field label="Business / trading name"><Input value={form.businessName} onChange={event => update("businessName", event.target.value)} placeholder="Optional" /></Field>
              </div>
              <Field label="About you" hint="At least 80 characters. Describe the kind of holidays you love arranging and the service customers can expect." required>
                <Textarea value={form.biography} onChange={event => update("biography", event.target.value)} rows={7} maxLength={2000} placeholder="For example: I create tailor-made family adventures and special occasion escapes..." />
                <div className="flex items-center justify-between gap-3 text-xs">
                  <p aria-live="polite" className={biographyRemaining ? "font-medium text-amber-700" : "font-medium text-emerald-700"}>{biographyRemaining ? `${biographyRemaining} more character${biographyRemaining === 1 ? "" : "s"} needed to submit` : "Biography ready to submit"}</p>
                  <p className="text-muted-foreground">{biographyLength}/2,000</p>
                </div>
              </Field>
              <div className="portal-form-grid grid gap-4 sm:grid-cols-2 grid-cols-1">
                <Field label="Listing town" hint="Only your town will be shown on the map — never your address or postcode." required><Input value={form.listingTown} onChange={event => update("listingTown", event.target.value)} placeholder="e.g. Chester" /></Field>
                <Field label="Private enquiry delivery email" hint="This is not displayed online. Website enquiries are securely sent here." required><Input type="email" value={form.enquiryDeliveryEmail} onChange={event => update("enquiryDeliveryEmail", event.target.value)} placeholder="you@yourbusiness.co.uk" /></Field>
              </div>
            </CardContent>
          </Card>

          <Card className="portal-panel rounded-2xl border-slate-200 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><MapPin size={18} className="text-[#25736F]" /> Your travel specialities</CardTitle>
              <CardDescription>{tags.length ? "Choose the destinations and holiday types you want customers to be able to find you for. Select at least one before submitting." : "JLT has not added speciality choices yet, so you can submit your profile without selecting one. You can add them when JLT makes the choices available."}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className={`flex items-center justify-between rounded-xl border px-3 py-2 text-sm ${selectedTagIds.length >= MAX_SPECIALITY_TAGS ? "border-amber-200 bg-amber-50 text-amber-900" : "border-slate-200 bg-slate-50 text-slate-700"}`} aria-live="polite">
                <span className="font-medium">{selectedTagIds.length} of {MAX_SPECIALITY_TAGS} specialities selected</span>
                <span className="text-xs">Choose the places and trip styles you most want to be known for.</span>
              </div>
              <TagPicker label="Destinations" emptyText="JLT has not added destination tags yet." tags={destinationTags} selectedTagIds={selectedTagIds} onToggle={toggleTag} />
              <TagPicker label="Travel types" emptyText="JLT has not added travel-type tags yet." tags={travelTypeTags} selectedTagIds={selectedTagIds} onToggle={toggleTag} />
            </CardContent>
          </Card>

          <Card className="portal-panel rounded-2xl border-slate-200 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Globe2 size={18} className="text-[#25736F]" /> Optional website and social links</CardTitle>
              <CardDescription>Use full secure links. Clean icons only appear on your public profile where an approved link has been provided.</CardDescription>
            </CardHeader>
            <CardContent className="portal-form-grid grid gap-4 sm:grid-cols-2 grid-cols-1">
              {channels.map(([field, label]) => <Field label={label} key={field}><Input type="url" value={form[field]} onChange={event => update(field, event.target.value)} placeholder={field === "websiteUrl" ? "https://yourwebsite.co.uk" : `https://${label.toLowerCase()}.com/...`} /></Field>)}
            </CardContent>
          </Card>

          <Card className="portal-panel rounded-2xl border-slate-200 shadow-sm">
            <CardContent className="pt-6">
              <label className="flex gap-3 cursor-pointer items-start">
                <Checkbox checked={consent} onCheckedChange={value => setConsent(value === true)} className="mt-0.5" />
                <span className="text-sm leading-relaxed"><strong>I confirm that this is accurate public-facing information</strong> and I give JLT permission to review and publish it on the JLT consumer website. I understand that my direct email address and personal contact details will not be shown publicly.</span>
              </label>
              <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center [&>button]:w-full sm:[&>button]:w-auto flex flex-col-reverse gap-3 justify-end mt-6">
                <Button variant="outline" onClick={handleSave} disabled={!hasChanges || busy}>{saveDraft.isPending ? "Saving…" : "Save draft"}</Button>
                <Button className="bg-[#25736F] hover:bg-[#1D5C59] text-white max-w-full whitespace-normal" onClick={handleSubmitForReview} disabled={!canSubmit || busy}>{submitForReview.isPending ? "Submitting…" : <><Send size={16} className="mr-2" /> Submit for review</>}</Button>
              </div>
              {feedback && <p role="status" aria-live="polite" className={`mt-3 text-sm sm:text-right ${hasChanges ? "text-amber-800" : "text-emerald-800"}`}>{feedback}</p>}
              {writeError && <p role="alert" className="mt-3 text-sm text-destructive sm:text-right">{writeError} Your changes have been kept. Please try again.</p>}
            </CardContent>
          </Card>
        </div>

        <aside className="min-w-0 space-y-4" aria-label="Profile photograph and publication status">
          <Card className="portal-panel rounded-2xl border-slate-200 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><FileImage size={18} className="text-[#25736F]" /> Profile photograph</CardTitle>
              <CardDescription>Use a clear, professional headshot. JPG and PNG files up to 5 MB are accepted.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col items-start gap-4">
              <div className="w-24 h-24 rounded-2xl bg-slate-100 overflow-hidden flex items-center justify-center border border-slate-200 shrink-0">
                {photoPreviewUrl ? <img src={photoPreviewUrl} alt="Your uploaded profile" className="w-full h-full object-cover" /> : <FileImage className="text-slate-400" size={28} />}
              </div>
              <div className="space-y-2">
                <Label htmlFor="profile-photo" className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800"><Upload size={16} /> Upload photograph</Label>
                <Input id="profile-photo" className="sr-only" type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" disabled={!ready || busy} onChange={event => handlePhoto(event.target.files?.[0])} />
                <p className="text-xs text-muted-foreground">Photographs are shown publicly only after staff approval.</p>
              </div>
            </CardContent>
          </Card>


          <Card className="portal-panel rounded-2xl border-slate-200 shadow-sm sticky top-6">
            <CardHeader className="pb-3"><CardTitle className="text-base">Publication status</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <Badge variant="outline" className={`capitalize ${statusStyle[profile?.reviewStatus ?? "draft"]}`}>{profile?.reviewStatus === "in_review" ? <Clock3 className="mr-1.5" size={13} /> : <Info className="mr-1.5" size={13} />}{statusLabel(profile?.reviewStatus)}</Badge>
              {profile?.reviewNote && <div className="rounded-xl bg-slate-50 border border-slate-100 p-3 text-sm"><p className="font-medium text-slate-800">JLT review note</p><p className="mt-1 text-slate-600 leading-relaxed">{profile.reviewNote}</p></div>}
              {profile?.isPublished ? <div className="rounded-xl bg-emerald-50 border border-emerald-100 p-3 text-sm text-emerald-900"><p className="font-medium flex items-center gap-1.5"><CheckCircle2 size={15} /> Profile live</p><p className="mt-1 text-emerald-800">Your currently approved profile is visible while your agent status remains Active.</p>{liveProfileUrl && <a href={liveProfileUrl} target="_blank" rel="noreferrer" className="inline-block mt-2 font-medium underline">View public profile</a>}</div> : <div className="rounded-xl bg-slate-50 border border-slate-100 p-3 text-sm text-slate-600">Your profile is not public yet. It will only go live after a JLT team member approves it and your agent status is Active.</div>}
              <div className="rounded-xl border border-[#bdebe3] bg-[#effbf8] p-3 text-sm text-[#315d59]"><p className="font-medium text-[#102632]">Share a holiday idea from Orbit</p><p className="mt-1 leading-relaxed">Create a public holiday showcase in Orbit, then control its visibility, order and expiry here in the Portal.</p><Link href="/my-holiday-showcases" className="mt-2 inline-block font-medium text-[#25736F] underline underline-offset-2">Manage My Holiday Showcases</Link></div>
              <div className="border-t pt-4 text-xs leading-relaxed text-muted-foreground"><p className="font-medium text-slate-700 mb-1">How it works</p><ol className="space-y-2 list-decimal list-inside"><li>Save your draft.</li><li>Submit it for JLT review.</li><li>JLT publishes your approved profile.</li><li>Any later update remains a draft until approved.</li></ol></div>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function Field({ label, hint, required, children }: { label: string; hint?: string; required?: boolean; children: React.ReactNode }) {
  return <div className="portal-page min-w-0 font-[Manrope] text-[#24343D] space-y-1.5"><Label>{label}{required && <span className="text-rose-600"> *</span>}</Label>{children}{hint && <p className="text-xs text-muted-foreground leading-relaxed">{hint}</p>}</div>;
}

function TagPicker({ label, emptyText, tags, selectedTagIds, onToggle }: { label: string; emptyText: string; tags: Array<{ id: number; label: string }>; selectedTagIds: number[]; onToggle: (id: number, checked: boolean) => void }) {
  return <div><p className="text-sm font-medium mb-3">{label}</p>{tags.length === 0 ? <p className="text-sm text-muted-foreground">{emptyText}</p> : <div className="flex flex-wrap gap-2">{tags.map(tag => <label key={tag.id} className={`cursor-pointer rounded-full border px-3 py-1.5 text-sm transition-colors ${selectedTagIds.includes(tag.id) ? "border-[#25736F] bg-[#e6fbf7] text-[#056b61]" : "border-slate-200 hover:border-slate-300 text-slate-700"}`}><Checkbox className="sr-only" checked={selectedTagIds.includes(tag.id)} onCheckedChange={checked => onToggle(tag.id, checked === true)} />{tag.label}</label>)}</div>}</div>;
}
