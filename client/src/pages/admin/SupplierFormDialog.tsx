import { useState, useEffect, useRef } from "react";
import { trpc } from "@/lib/trpc";
import { resolveDocUrl } from "@/lib/docUrl";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sparkles,
  Video,
  Loader2,
  Upload,
  X,
  Paperclip,
  ImageIcon,
  KeyRound,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";
import { SUPPLIER_CATEGORIES, TRAVEL_TYPES } from "@shared/supplier-taxonomy";
import { SupplierOffersSection } from "@/components/supplier-incentives/SupplierOffersSection";

type Supplier = {
  id: number;
  name: string;
  categories: string | null;
  travelTypes?: string | null;
  commission: string | null;
  loginUsername: string | null;
  credentialStage: number;
  isActive: number;
  imageUrl: string | null;
  accountManager: string | null;
  description: string | null;
  shortDescription: string | null;
  publicWebsite: string | null;
  tradeWebsite: string | null;
  additionalWebsite: string | null;
  agencyId: string | null;
  loginPassword: string | null;
  facebookUrl: string | null;
  instagramUrl: string | null;
  mediaAssetsUrl: string | null;
  phone: string | null;
  email: string | null;
  outOfHoursContactName: string | null;
  outOfHoursPhone: string | null;
  outOfHoursEmail: string | null;
  outOfHoursNotes: string | null;
  generalNotes: string | null;
  video1: string | null;
  video2: string | null;
  video3: string | null;
  video4: string | null;
  video5: string | null;
  locations: string | null;
  adminUsername: string | null;
  adminPassword: string | null;
  adminNotes: string | null;
  requiresLoginRequest?: boolean;
  loginRequestNotes?: string | null;
  isPreferredPartner?: boolean;
  preferredPartnerNote?: string | null;
};

const EMPTY_FORM = {
  name: "",
  description: "",
  shortDescription: "",
  publicWebsite: "",
  tradeWebsite: "",
  agencyId: "",
  loginUsername: "",
  loginPassword: "",
  commission: "",
  facebookUrl: "",
  instagramUrl: "",
  mediaAssetsUrl: "",
  additionalWebsite: "",
  accountManager: "",
  phone: "",
  email: "",
  outOfHoursContactName: "",
  outOfHoursPhone: "",
  outOfHoursEmail: "",
  outOfHoursNotes: "",
  generalNotes: "",
  video1: "",
  video2: "",
  video3: "",
  video4: "",
  video5: "",
  categories: "",
  travelTypes: "",
  locations: "",
  imageUrl: "",
  adminUsername: "",
  adminPassword: "",
  adminNotes: "",
  credentialStage: 2,
  requiresLoginRequest: false,
  loginRequestNotes: "",
  isPreferredPartner: false,
  preferredPartnerNote: "",
};

// Convert a File to base64 string
async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      // Strip the data URL prefix (e.g. "data:image/png;base64,")
      resolve(result.split(",")[1]);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function SupplierFormDialog({
  open,
  editSupplier,
  onClose,
  onSuccess,
}: {
  open: boolean;
  editSupplier: Supplier | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [logoUploading, setLogoUploading] = useState(false);
  const [attachmentUploading, setAttachmentUploading] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const initialDraft = useRef(JSON.stringify(EMPTY_FORM));
  const actionLocks = useRef<Record<string, boolean>>({});
  const [localPending, setLocalPending] = useState(false);

  const finishAction = (name: string) => {
    delete actionLocks.current[name];
    setLocalPending(Object.values(actionLocks.current).some(Boolean));
  };
  const beginAction = (name: string) => {
    // The ref locks immediately, before RPC pending state can rerender the form.
    if (busy || Object.values(actionLocks.current).some(Boolean)) return false;
    actionLocks.current[name] = true;
    setLocalPending(true);
    return true;
  };

  // Sync form when editSupplier changes (opening edit dialog)
  useEffect(() => {
    if (!open) return;
    actionLocks.current = {};
    setLocalPending(false);
    if (editSupplier) {
      const nextForm = {
        name: editSupplier.name,
        description: editSupplier.description ?? "",
        shortDescription: editSupplier.shortDescription ?? "",
        publicWebsite: editSupplier.publicWebsite ?? "",
        tradeWebsite: editSupplier.tradeWebsite ?? "",
        agencyId: editSupplier.agencyId ?? "",
        loginUsername: editSupplier.loginUsername ?? "",
        loginPassword: editSupplier.loginPassword ?? "",
        commission: editSupplier.commission ?? "",
        facebookUrl: editSupplier.facebookUrl ?? "",
        instagramUrl: (editSupplier as any).instagramUrl ?? "",
        mediaAssetsUrl: (editSupplier as any).mediaAssetsUrl ?? "",
        additionalWebsite: editSupplier.additionalWebsite ?? "",
        accountManager: editSupplier.accountManager ?? "",
        phone: editSupplier.phone ?? "",
        email: editSupplier.email ?? "",
        outOfHoursContactName: editSupplier.outOfHoursContactName ?? "",
        outOfHoursPhone: editSupplier.outOfHoursPhone ?? "",
        outOfHoursEmail: editSupplier.outOfHoursEmail ?? "",
        outOfHoursNotes: editSupplier.outOfHoursNotes ?? "",
        generalNotes: editSupplier.generalNotes ?? "",
        video1: editSupplier.video1 ?? "",
        video2: editSupplier.video2 ?? "",
        video3: editSupplier.video3 ?? "",
        video4: editSupplier.video4 ?? "",
        video5: editSupplier.video5 ?? "",
        categories: editSupplier.categories ?? "",
        travelTypes: editSupplier.travelTypes ?? "",
        locations: editSupplier.locations ?? "",
        imageUrl: editSupplier.imageUrl ?? "",
        adminUsername: editSupplier.adminUsername ?? "",
        adminPassword: editSupplier.adminPassword ?? "",
        adminNotes: editSupplier.adminNotes ?? "",
        credentialStage: editSupplier.credentialStage,
        requiresLoginRequest: editSupplier.requiresLoginRequest ?? false,
        loginRequestNotes: editSupplier.loginRequestNotes ?? "",
        isPreferredPartner: editSupplier.isPreferredPartner ?? false,
        preferredPartnerNote: editSupplier.preferredPartnerNote ?? "",
      };
      initialDraft.current = JSON.stringify(nextForm);
      setForm(nextForm);
      setLogoPreview(editSupplier.imageUrl ?? null);
    } else {
      initialDraft.current = JSON.stringify(EMPTY_FORM);
      setForm(EMPTY_FORM);
      setLogoPreview(null);
    }
  }, [editSupplier, open]);

  const createMutation = trpc.suppliers.create.useMutation({
    onSuccess: () => completeSave("create"),
    onError: e => {
      finishAction("create");
      toast.error(e.message);
    },
  });

  const updateMutation = trpc.suppliers.update.useMutation({
    onSuccess: () => completeSave("update"),
    onError: e => {
      finishAction("update");
      toast.error(e.message);
    },
  });

  const uploadLogoMutation = trpc.suppliers.uploadLogo.useMutation({
    onSuccess: data => {
      setForm(f => ({ ...f, imageUrl: data.url }));
      setLogoPreview(data.url);
      toast.success("Logo uploaded successfully");
    },
    onError: e => toast.error("Logo upload failed: " + e.message),
  });

  const uploadAttachmentMutation = trpc.suppliers.uploadAttachment.useMutation({
    onSuccess: () => {
      toast.success("Attachment uploaded");
      if (editSupplier) attachmentsQuery.refetch();
    },
    onError: e => toast.error("Attachment upload failed: " + e.message),
  });

  const deleteAttachmentMutation = trpc.suppliers.deleteAttachment.useMutation({
    onSuccess: () => {
      finishAction("deleteAttachment");
      toast.success("Attachment deleted");
      if (editSupplier) attachmentsQuery.refetch();
    },
    onError: e => {
      finishAction("deleteAttachment");
      toast.error("Delete failed: " + e.message);
    },
  });

  const attachmentsQuery = trpc.suppliers.listAttachments.useQuery(
    { supplierId: editSupplier?.id ?? 0 },
    { enabled: !!editSupplier?.id }
  );

  const scrapeWebsiteMutation = trpc.suppliers.scrapeWebsite.useMutation({
    onSuccess: data => {
      setForm(f => ({
        ...f,
        name: data.name || f.name,
        description: data.description || f.description,
        shortDescription: data.shortDescription || f.shortDescription,
        categories: data.categories || f.categories,
        locations: data.locations || f.locations,
        commission: data.commission || f.commission,
      }));
      finishAction("scrapeWebsite");
      toast.success("Fields auto-filled from website");
    },
    onError: e => {
      finishAction("scrapeWebsite");
      toast.error("Auto-fill failed: " + e.message);
    },
  });

  const analyseVideoMutation = trpc.suppliers.analyseVideo.useMutation({
    onSuccess: data => {
      setForm(f => ({
        ...f,
        name: data.supplierName || f.name,
        description: data.description || f.description,
        categories: data.categories || f.categories,
        locations: data.locations || f.locations,
        generalNotes: data.bookingTips
          ? f.generalNotes
            ? f.generalNotes + "\n\n" + data.bookingTips
            : data.bookingTips
          : f.generalNotes,
      }));
      finishAction("analyseVideo");
      toast.success("Fields filled from video analysis");
    },
    onError: e => {
      finishAction("analyseVideo");
      toast.error("Video analysis failed: " + e.message);
    },
  });

  const busy =
    localPending ||
    logoUploading ||
    attachmentUploading ||
    createMutation.isPending ||
    updateMutation.isPending ||
    uploadLogoMutation.isPending ||
    uploadAttachmentMutation.isPending ||
    deleteAttachmentMutation.isPending ||
    scrapeWebsiteMutation.isPending ||
    analyseVideoMutation.isPending;
  const savePending =
    !!actionLocks.current.create ||
    !!actionLocks.current.update ||
    createMutation.isPending ||
    updateMutation.isPending;
  const dirty =
    JSON.stringify(form) !== initialDraft.current ||
    logoPreview !== (editSupplier?.imageUrl ?? null);

  const requestClose = () => {
    if (busy || Object.values(actionLocks.current).some(Boolean)) return;
    if (
      dirty &&
      !window.confirm(
        "Discard unsaved supplier changes? Your draft will be lost."
      )
    )
      return;
    onClose();
  };

  function completeSave(kind: "create" | "update") {
    // Success bypasses the discard guard, but only for an actual pending save.
    if (!actionLocks.current[kind]) return;
    finishAction(kind);
    toast.success(kind === "create" ? "Supplier created" : "Supplier updated");
    onSuccess();
    onClose();
    if (kind === "create") {
      setForm(EMPTY_FORM);
      setLogoPreview(null);
    }
  }

  const handleLogoFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Please select an image file");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Image must be under 10MB");
      return;
    }
    if (!beginAction("uploadLogo")) return;
    // Show local preview immediately
    const objectUrl = URL.createObjectURL(file);
    setLogoPreview(objectUrl);
    setLogoUploading(true);
    try {
      const base64 = await fileToBase64(file);
      if (editSupplier?.id) {
        // Existing supplier: upload immediately, as before.
        await uploadLogoMutation.mutateAsync({
          supplierId: editSupplier.id,
          fileBase64: base64,
          mimeType: file.type,
          fileName: file.name,
        });
      } else {
        // Preserve the original new-supplier logo staging only; create success does not upload it.
        (form as any)._pendingLogoBase64 = base64;
        (form as any)._pendingLogoMime = file.type;
        (form as any)._pendingLogoName = file.name;
        toast.info("Logo will be uploaded when the supplier is saved");
      }
    } catch {
      toast.error("Logo upload could not be completed. Please try again.");
    } finally {
      finishAction("uploadLogo");
      setLogoUploading(false);
      e.target.value = "";
    }
  };

  const handleAttachmentFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      toast.error("File must be under 50MB");
      return;
    }
    if (!editSupplier?.id) {
      toast.error(
        "Please save the supplier first before uploading attachments"
      );
      return;
    }
    if (!beginAction("uploadAttachment")) return;
    setAttachmentUploading(true);
    try {
      const base64 = await fileToBase64(file);
      await uploadAttachmentMutation.mutateAsync({
        supplierId: editSupplier.id,
        fileBase64: base64,
        mimeType: file.type,
        fileName: file.name,
        fileSize: file.size,
      });
    } catch {
      toast.error(
        "Attachment upload could not be completed. Please try again."
      );
    } finally {
      finishAction("uploadAttachment");
      setAttachmentUploading(false);
      e.target.value = "";
    }
  };

  const handleSave = () => {
    const kind = editSupplier ? "update" : "create";
    if (!form.name.trim() || !beginAction(kind)) return;
    const payload = {
      name: form.name,
      description: form.description || undefined,
      shortDescription: form.shortDescription || undefined,
      publicWebsite: form.publicWebsite || undefined,
      tradeWebsite: form.tradeWebsite || undefined,
      agencyId: form.agencyId || undefined,
      loginUsername: form.loginUsername || undefined,
      loginPassword: form.loginPassword || undefined,
      commission: form.commission || undefined,
      facebookUrl: form.facebookUrl || undefined,
      instagramUrl: form.instagramUrl || undefined,
      mediaAssetsUrl: form.mediaAssetsUrl || undefined,
      additionalWebsite: (form as any).additionalWebsite || undefined,
      accountManager: form.accountManager || undefined,
      phone: form.phone || undefined,
      email: form.email || undefined,
      outOfHoursContactName: form.outOfHoursContactName.trim() || null,
      outOfHoursPhone: form.outOfHoursPhone.trim() || null,
      outOfHoursEmail: form.outOfHoursEmail.trim() || null,
      outOfHoursNotes: form.outOfHoursNotes.trim() || null,
      generalNotes: form.generalNotes || undefined,
      video1: form.video1 || undefined,
      video2: form.video2 || undefined,
      video3: form.video3 || undefined,
      video4: form.video4 || undefined,
      video5: form.video5 || undefined,
      categories: form.categories || undefined,
      travelTypes:
        form.travelTypes
          .split(";")
          .map(tag => tag.trim())
          .filter(Boolean)
          .join(";") || null,
      locations: form.locations || undefined,
      imageUrl: form.imageUrl || undefined,
      adminUsername: form.adminUsername || undefined,
      adminPassword: form.adminPassword || undefined,
      adminNotes: form.adminNotes || undefined,
      credentialStage: form.credentialStage,
      requiresLoginRequest: form.requiresLoginRequest,
      loginRequestNotes: form.loginRequestNotes || undefined,
      isPreferredPartner: form.isPreferredPartner ?? false,
      preferredPartnerNote: form.preferredPartnerNote || undefined,
    };

    if (editSupplier) {
      updateMutation.mutate({ id: editSupplier.id, ...payload });
    } else {
      createMutation.mutate(payload);
    }
  };

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <Dialog
      open={open}
      onOpenChange={nextOpen => {
        if (!nextOpen) requestClose();
      }}
    >
      <DialogContent
        className="fullscreensupplier-editor"
        showCloseButton={false}
      >
        <DialogHeader className="supplier-editor-header">
          <div className="min-w-0 space-y-2">
            <DialogTitle>
              {editSupplier ? "Edit Supplier" : "Add Supplier"}
            </DialogTitle>
            <DialogDescription>
              Manage supplier details, resources and access. Save your changes
              before closing.
            </DialogDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={requestClose}
            disabled={busy}
            aria-label="Close supplier editor"
          >
            <X className="h-4 w-4" aria-hidden="true" /> Close
          </Button>
        </DialogHeader>
        <form
          className="supplier-editor-form"
          onSubmit={event => {
            event.preventDefault();
            handleSave();
          }}
        >
          <div className="supplier-editor-body">
            <fieldset
              disabled={savePending}
              className="supplier-editor-fields min-w-0 border-0 p-0 m-0"
            >
              <legend className="sr-only">Supplier details</legend>
              <SupplierOffersSection
                open={open}
                supplierId={editSupplier?.id ?? null}
              />
              <div className="supplier-editor-layout">
                <div className="supplier-editor-sections min-w-0">
                  <section
                    className="portal-v2-form-section min-w-0 rounded-xl border p-4"
                    aria-label="Supplier identity and websites"
                  >
                    <h3 className="mb-4 font-semibold">
                      Supplier profile and websites
                    </h3>
                    <div className="min-w-0 portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Name */}
                      <div className="col-span-full space-y-1">
                        <Label htmlFor="supplier-name">Supplier Name *</Label>
                        <Input
                          id="supplier-name"
                          required
                          value={form.name}
                          onChange={e =>
                            setForm(f => ({ ...f, name: e.target.value }))
                          }
                          placeholder="e.g. Abercrombie & Kent"
                        />
                      </div>

                      {/* Description */}
                      <div className="col-span-full space-y-1">
                        <Label htmlFor="supplier-description">
                          Description
                        </Label>
                        <Textarea
                          id="supplier-description"
                          value={form.description}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              description: e.target.value,
                            }))
                          }
                          rows={3}
                        />
                      </div>

                      <div className="col-span-full space-y-1">
                        <Label htmlFor="supplier-shortDescription">
                          Short Description
                        </Label>
                        <Textarea
                          id="supplier-shortDescription"
                          value={form.shortDescription}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              shortDescription: e.target.value,
                            }))
                          }
                          rows={2}
                        />
                      </div>

                      {/* Websites */}
                      <div className="space-y-1">
                        <div className="min-w-0 portal-action-row flex flex-wrap items-center justify-between flex-col items-stretch sm:flex-row sm:items-center">
                          <Label htmlFor="supplier-publicWebsite">
                            Public Website
                          </Label>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="break-words max-w-full whitespace-normal h-auto min-h-9  text-xs gap-1 text-primary"
                            disabled={!form.publicWebsite || busy}
                            onClick={() => {
                              if (beginAction("scrapeWebsite"))
                                scrapeWebsiteMutation.mutate({
                                  url: form.publicWebsite,
                                });
                            }}
                          >
                            {scrapeWebsiteMutation.isPending ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Sparkles className="h-3 w-3" />
                            )}
                            Auto-fill from website
                          </Button>
                        </div>
                        <Input
                          id="supplier-publicWebsite"
                          value={form.publicWebsite}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              publicWebsite: e.target.value,
                            }))
                          }
                          placeholder="https://..."
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="supplier-tradeWebsite">
                          Trade Portal URL
                        </Label>
                        <Input
                          id="supplier-tradeWebsite"
                          value={form.tradeWebsite}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              tradeWebsite: e.target.value,
                            }))
                          }
                          placeholder="https://..."
                        />
                      </div>

                      {/* Additional Website */}
                      <div className="space-y-1">
                        <Label htmlFor="supplier-additionalWebsite">
                          Additional Website
                        </Label>
                        <Input
                          id="supplier-additionalWebsite"
                          value={(form as any).additionalWebsite ?? ""}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              additionalWebsite: e.target.value,
                            }))
                          }
                          placeholder="https://..."
                        />
                      </div>

                      {/* Social & Media Links */}
                      <div className="space-y-1">
                        <Label htmlFor="supplier-facebookUrl">
                          Facebook Page URL
                        </Label>
                        <Input
                          id="supplier-facebookUrl"
                          value={form.facebookUrl}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              facebookUrl: e.target.value,
                            }))
                          }
                          placeholder="https://facebook.com/..."
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="supplier-instagramUrl">
                          Instagram URL
                        </Label>
                        <Input
                          id="supplier-instagramUrl"
                          value={form.instagramUrl}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              instagramUrl: e.target.value,
                            }))
                          }
                          placeholder="https://instagram.com/..."
                        />
                      </div>
                      <div className="col-span-full space-y-1">
                        <Label htmlFor="supplier-mediaAssetsUrl">
                          Media Assets URL
                        </Label>
                        <Input
                          id="supplier-mediaAssetsUrl"
                          value={form.mediaAssetsUrl}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              mediaAssetsUrl: e.target.value,
                            }))
                          }
                          placeholder="https://... (media kit, brand assets page)"
                        />
                      </div>
                    </div>
                  </section>
                  <section
                    className="portal-v2-form-section min-w-0 rounded-xl border p-4"
                    aria-label="Commercial details and agent access"
                  >
                    <h3 className="mb-4 font-semibold">
                      Commercial details and agent access
                    </h3>
                    <div className="min-w-0 portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Commission */}
                      <div className="space-y-1">
                        <Label htmlFor="supplier-commission">Commission</Label>
                        <Input
                          id="supplier-commission"
                          value={form.commission}
                          onChange={e =>
                            setForm(f => ({ ...f, commission: e.target.value }))
                          }
                          placeholder="e.g. 12.5%"
                        />
                      </div>

                      {/* Credential Stage */}
                      <div className="space-y-1">
                        <Label htmlFor="supplier-credentialStage">
                          Credential Stage
                        </Label>
                        <Select
                          value={String(form.credentialStage)}
                          onValueChange={v =>
                            setForm(f => ({
                              ...f,
                              credentialStage: parseInt(v),
                            }))
                          }
                        >
                          <SelectTrigger id="supplier-credentialStage">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="2">
                              Stage 2 (most agents)
                            </SelectItem>
                            <SelectItem value="3">
                              Stage 3 (advanced only)
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      {/* Login credentials */}
                      <div className="space-y-1">
                        <Label htmlFor="supplier-loginUsername">
                          Login Username
                        </Label>
                        <Input
                          id="supplier-loginUsername"
                          value={form.loginUsername}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              loginUsername: e.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="supplier-loginPassword">
                          Login Password
                        </Label>
                        <Input
                          id="supplier-loginPassword"
                          value={form.loginPassword}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              loginPassword: e.target.value,
                            }))
                          }
                        />
                      </div>

                      {/* Agency ID */}
                      <div className="space-y-1">
                        <Label htmlFor="supplier-agencyId">Agency ID</Label>
                        <Input
                          id="supplier-agencyId"
                          value={form.agencyId}
                          onChange={e =>
                            setForm(f => ({ ...f, agencyId: e.target.value }))
                          }
                        />
                      </div>
                    </div>
                  </section>
                  <section
                    className="portal-v2-form-section min-w-0 rounded-xl border p-4"
                    aria-label="Supplier contacts and urgent support"
                  >
                    <h3 className="mb-4 font-semibold">
                      Contacts and urgent support
                    </h3>
                    <div className="min-w-0 portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Account Manager */}
                      <div className="space-y-1">
                        <Label htmlFor="supplier-accountManager">
                          Account Manager
                        </Label>
                        <Input
                          id="supplier-accountManager"
                          value={form.accountManager}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              accountManager: e.target.value,
                            }))
                          }
                        />
                      </div>

                      {/* Phone & Email */}
                      <div className="space-y-1">
                        <Label htmlFor="supplier-phone">Phone</Label>
                        <Input
                          id="supplier-phone"
                          value={form.phone}
                          onChange={e =>
                            setForm(f => ({ ...f, phone: e.target.value }))
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="supplier-email">Email</Label>
                        <Input
                          id="supplier-email"
                          value={form.email}
                          onChange={e =>
                            setForm(f => ({ ...f, email: e.target.value }))
                          }
                        />
                      </div>

                      {/* Emergency & out-of-hours support */}
                      <div className="col-span-full rounded-lg border border-amber-300 bg-amber-50/70 p-4 space-y-3">
                        <div className="min-w-0 flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                          <div>
                            <h4 className="text-sm font-semibold text-amber-950">
                              Emergency &amp; Out-of-Hours Support
                            </h4>
                            <p className="mt-0.5 text-xs leading-relaxed text-amber-800">
                              Add the supplier contact agents should use for
                              genuinely urgent help outside normal hours. This
                              is displayed prominently in the agent Supplier
                              Directory.
                            </p>
                          </div>
                        </div>
                        <div className="portal-form-grid min-w-0 grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="supplier-outOfHoursContactName">
                              Contact or Team
                            </Label>
                            <Input
                              id="supplier-outOfHoursContactName"
                              value={form.outOfHoursContactName}
                              onChange={e =>
                                setForm(f => ({
                                  ...f,
                                  outOfHoursContactName: e.target.value,
                                }))
                              }
                              placeholder="e.g. Emergency Duty Team"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="supplier-outOfHoursPhone">
                              Urgent Phone
                            </Label>
                            <Input
                              id="supplier-outOfHoursPhone"
                              type="tel"
                              value={form.outOfHoursPhone}
                              onChange={e =>
                                setForm(f => ({
                                  ...f,
                                  outOfHoursPhone: e.target.value,
                                }))
                              }
                              placeholder="e.g. +44 20 1234 5678"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="supplier-outOfHoursEmail">
                              Urgent Email
                            </Label>
                            <Input
                              id="supplier-outOfHoursEmail"
                              type="email"
                              value={form.outOfHoursEmail}
                              onChange={e =>
                                setForm(f => ({
                                  ...f,
                                  outOfHoursEmail: e.target.value,
                                }))
                              }
                              placeholder="e.g. emergency@supplier.co.uk"
                            />
                          </div>
                          <div className="space-y-1 sm:col-span-2">
                            <Label htmlFor="supplier-outOfHoursNotes">
                              When to use / instructions
                            </Label>
                            <Textarea
                              id="supplier-outOfHoursNotes"
                              value={form.outOfHoursNotes}
                              onChange={e =>
                                setForm(f => ({
                                  ...f,
                                  outOfHoursNotes: e.target.value,
                                }))
                              }
                              rows={2}
                              placeholder="e.g. For in-resort emergencies only. Quote the booking reference. Available 24/7."
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </section>
                  <section
                    className="supplier-editor-resources portal-v2-form-section min-w-0 rounded-xl border p-4"
                    aria-label="Supplier categorisation and resources"
                  >
                    <h3 className="mb-4 font-semibold">
                      Discovery and training resources
                    </h3>
                    <div className="min-w-0 portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Keep supplier categories independent from optional travel-type tags. */}
                      <section
                        className="col-span-full min-w-0 rounded-lg border border-teal-200 bg-teal-50/50 p-4 space-y-4"
                        aria-label="Supplier classification"
                      >
                        <h4 className="text-sm font-semibold text-teal-950">
                          Supplier classification
                        </h4>
                        <div className="space-y-2">
                          <Label htmlFor="supplier-categories">
                            Supplier categories (semicolon-separated)
                          </Label>
                          <p
                            id="supplier-categories-help"
                            className="text-xs text-muted-foreground"
                          >
                            What kind of supplier is this? Existing categories
                            stay editable, including custom entries. Keep
                            holiday styles in Travel types below.
                          </p>
                          <Input
                            id="supplier-categories"
                            aria-describedby="supplier-categories-help"
                            value={form.categories}
                            onChange={e =>
                              setForm(f => ({
                                ...f,
                                categories: e.target.value,
                              }))
                            }
                            placeholder="Tour Operator;Cruise;Hotel"
                          />
                          <div
                            className="flex min-w-0 flex-wrap gap-2"
                            role="group"
                            aria-label="Suggested supplier categories"
                          >
                            {SUPPLIER_CATEGORIES.map(category => (
                              <Button
                                key={category}
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-auto min-h-9 max-w-full whitespace-normal break-words text-xs"
                                disabled={form.categories
                                  .split(";")
                                  .some(
                                    tag =>
                                      tag.trim().toLowerCase() ===
                                      category.toLowerCase()
                                  )}
                                onClick={() =>
                                  setForm(f => ({
                                    ...f,
                                    categories: `${f.categories}${f.categories && !f.categories.endsWith(";") ? ";" : ""}${category}`,
                                  }))
                                }
                              >
                                {category}
                              </Button>
                            ))}
                          </div>
                        </div>
                        <div className="space-y-2 border-t border-teal-200 pt-4">
                          <Label htmlFor="supplier-travel-types">
                            Travel types (optional, semicolon-separated)
                          </Label>
                          <p
                            id="supplier-travel-types-help"
                            className="text-xs text-muted-foreground"
                          >
                            Holiday styles this supplier offers, separate from
                            supplier categories. Add multiple tags using
                            semicolons or the suggestions below. Only add types
                            you have verified; leave blank if unknown. Clear
                            this field to remove all travel types.
                          </p>
                          <Input
                            id="supplier-travel-types"
                            aria-describedby="supplier-travel-types-help"
                            value={form.travelTypes}
                            onChange={e =>
                              setForm(f => ({
                                ...f,
                                travelTypes: e.target.value,
                              }))
                            }
                            placeholder="Add one or more verified travel types"
                          />
                          <div
                            className="flex min-w-0 flex-wrap gap-2"
                            role="group"
                            aria-label="Suggested travel types"
                          >
                            {TRAVEL_TYPES.map(travelType => (
                              <Button
                                key={travelType}
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-auto min-h-9 max-w-full whitespace-normal break-words text-xs aria-pressed:border-teal-600 aria-pressed:bg-teal-100 aria-pressed:text-teal-950"
                                aria-pressed={form.travelTypes
                                  .split(";")
                                  .some(
                                    tag =>
                                      tag.trim().toLowerCase() ===
                                      travelType.toLowerCase()
                                  )}
                                onClick={() =>
                                  setForm(f => {
                                    const tags = f.travelTypes
                                      .split(";")
                                      .map(tag => tag.trim())
                                      .filter(Boolean);
                                    const selected = tags.some(
                                      tag =>
                                        tag.toLowerCase() ===
                                        travelType.toLowerCase()
                                    );
                                    return {
                                      ...f,
                                      travelTypes: (selected
                                        ? tags.filter(
                                            tag =>
                                              tag.toLowerCase() !==
                                              travelType.toLowerCase()
                                          )
                                        : [...tags, travelType]
                                      ).join(";"),
                                    };
                                  })
                                }
                              >
                                {travelType}
                              </Button>
                            ))}
                          </div>
                        </div>
                      </section>

                      {/* Locations */}
                      <div className="col-span-full space-y-1">
                        <Label htmlFor="supplier-locations">
                          Locations (semicolon-separated)
                        </Label>
                        <Input
                          id="supplier-locations"
                          value={form.locations}
                          onChange={e =>
                            setForm(f => ({ ...f, locations: e.target.value }))
                          }
                          placeholder="Spain;Greece;Caribbean"
                        />
                      </div>

                      {/* Logo Upload */}
                      <div className="col-span-full space-y-2">
                        <Label>Supplier Logo</Label>
                        <div className="min-w-0 flex flex-col sm:flex-row sm:items-start gap-4">
                          {/* Preview */}
                          <div className="min-w-0 w-20 h-20 rounded-lg border-2 border-dashed border-border flex items-center justify-center bg-muted/30 overflow-hidden flex-shrink-0">
                            {logoPreview ? (
                              <img
                                src={logoPreview}
                                alt="Logo preview"
                                className="w-full h-full object-contain p-1"
                              />
                            ) : (
                              <ImageIcon className="h-8 w-8 text-muted-foreground" />
                            )}
                          </div>
                          <div className="min-w-0 portal-action-row flex flex-wrap-1 space-y-2 flex-col items-stretch sm:flex-row sm:items-center">
                            {/* Upload button */}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="break-words max-w-full whitespace-normal h-auto min-h-9 gap-2"
                              disabled={busy}
                              onClick={() => logoInputRef.current?.click()}
                            >
                              {logoUploading || uploadLogoMutation.isPending ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Upload className="h-4 w-4" />
                              )}
                              {logoPreview ? "Replace Logo" : "Upload Logo"}
                            </Button>
                            <input
                              ref={logoInputRef}
                              type="file"
                              accept="image/*"
                              aria-label="Upload supplier logo"
                              className="hidden"
                              onChange={handleLogoFileChange}
                            />
                            <p className="text-xs text-muted-foreground">
                              PNG, JPG, SVG, WebP — max 10MB. Auto-compressed to
                              WebP (~15–50KB).
                            </p>
                            {/* Or paste URL */}
                            <div className="min-w-0 flex items-center gap-2">
                              <span className="text-xs text-muted-foreground">
                                or paste URL:
                              </span>
                              <Input
                                aria-label="Supplier logo URL"
                                value={form.imageUrl}
                                onChange={e => {
                                  setForm(f => ({
                                    ...f,
                                    imageUrl: e.target.value,
                                  }));
                                  setLogoPreview(e.target.value || null);
                                }}
                                placeholder="https://..."
                                className="h-7 text-xs"
                              />
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* General Notes */}
                      <div className="col-span-full space-y-1">
                        <Label htmlFor="supplier-generalNotes">
                          General Notes
                        </Label>
                        <Textarea
                          id="supplier-generalNotes"
                          value={form.generalNotes}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              generalNotes: e.target.value,
                            }))
                          }
                          rows={2}
                        />
                      </div>

                      {/* Videos — 5 Loom URL fields */}
                      <div className="col-span-full space-y-3">
                        <div className="min-w-0 flex items-center justify-between">
                          <Label>Training Videos (Loom URLs)</Label>
                        </div>
                        {(
                          [
                            {
                              key: "video1",
                              label: "Video 1",
                              showAnalyse: true,
                            },
                            {
                              key: "video2",
                              label: "Video 2",
                              showAnalyse: false,
                            },
                            {
                              key: "video3",
                              label: "Video 3",
                              showAnalyse: false,
                            },
                            {
                              key: "video4",
                              label: "Video 4",
                              showAnalyse: false,
                            },
                            {
                              key: "video5",
                              label: "Video 5",
                              showAnalyse: false,
                            },
                          ] as const
                        ).map(({ key, label, showAnalyse }) => (
                          <div key={key} className="space-y-1">
                            <div className="min-w-0 flex items-center justify-between">
                              <Label
                                htmlFor={`supplier-${key}`}
                                className="text-sm text-muted-foreground"
                              >
                                {label}
                              </Label>
                              {showAnalyse && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="break-words max-w-full whitespace-normal h-auto min-h-9  text-xs gap-1 text-primary"
                                  disabled={!form[key] || busy}
                                  onClick={() => {
                                    if (beginAction("analyseVideo"))
                                      analyseVideoMutation.mutate({
                                        videoUrl: form[key],
                                        supplierId: editSupplier?.id,
                                      });
                                  }}
                                >
                                  {analyseVideoMutation.isPending ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Video className="h-3 w-3" />
                                  )}
                                  Analyse video
                                </Button>
                              )}
                            </div>
                            <Input
                              id={`supplier-${key}`}
                              value={form[key]}
                              onChange={e =>
                                setForm(f => ({ ...f, [key]: e.target.value }))
                              }
                              placeholder="https://www.loom.com/share/..."
                            />
                          </div>
                        ))}
                      </div>

                      {/* Attachments — only shown when editing an existing supplier */}
                      {editSupplier && (
                        <div className="col-span-full space-y-3 border-t pt-4">
                          <div className="min-w-0 portal-action-row flex flex-wrap items-center justify-between flex-col items-stretch sm:flex-row sm:items-center">
                            <Label>Attachments</Label>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="break-words max-w-full whitespace-normal h-auto min-h-9 gap-2"
                              disabled={busy}
                              onClick={() =>
                                attachmentInputRef.current?.click()
                              }
                            >
                              {attachmentUploading ||
                              uploadAttachmentMutation.isPending ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Paperclip className="h-4 w-4" />
                              )}
                              Upload File
                            </Button>
                            <input
                              ref={attachmentInputRef}
                              type="file"
                              accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip,.png,.jpg,.jpeg,.webp"
                              aria-label="Upload supplier attachment"
                              className="hidden"
                              onChange={handleAttachmentFileChange}
                            />
                          </div>
                          <p className="text-xs text-muted-foreground">
                            PDF, Word, Excel, PowerPoint, images, ZIP — max 50MB
                            per file.
                          </p>
                          {attachmentsQuery.isLoading ? (
                            <div className="min-w-0 flex items-center gap-2 text-sm text-muted-foreground">
                              <Loader2 className="h-4 w-4 animate-spin" />{" "}
                              Loading attachments…
                            </div>
                          ) : attachmentsQuery.data &&
                            attachmentsQuery.data.length > 0 ? (
                            <div className="space-y-2">
                              {attachmentsQuery.data.map(att => (
                                <div
                                  key={att.id}
                                  className="min-w-0 portal-action-row flex flex-wrap items-center justify-between rounded-md border px-3 py-2 text-sm flex-col items-stretch sm:flex-row sm:items-center"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <Paperclip className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                                    <a
                                      href={
                                        resolveDocUrl(
                                          att.fileUrl,
                                          att.fileKey
                                        ) ?? "#"
                                      }
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-primary hover:underline truncate"
                                    >
                                      {att.fileName}
                                    </a>
                                    {att.fileSize && (
                                      <span className="text-xs text-muted-foreground flex-shrink-0">
                                        {formatFileSize(att.fileSize)}
                                      </span>
                                    )}
                                  </div>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="whitespace-normal h-auto min-h-9  w-6 p-0 text-destructive hover:text-destructive"
                                    aria-label={`Delete attachment ${att.fileName}`}
                                    onClick={() => {
                                      if (beginAction("deleteAttachment"))
                                        deleteAttachmentMutation.mutate({
                                          id: att.id,
                                        });
                                    }}
                                    disabled={busy}
                                  >
                                    <X className="h-3 w-3" />
                                  </Button>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="text-sm text-muted-foreground italic">
                              No attachments yet.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </section>
                </div>
                <section
                  className="supplier-editor-access min-w-0 space-y-5 rounded-xl border bg-muted/20 p-4"
                  aria-label="Supplier access policy and staff context"
                >
                  <h3 className="font-semibold">
                    Access policy and staff context
                  </h3>
                  {/* Personal Login Request */}
                  <div className="col-span-full border-t pt-4 space-y-3">
                    <div className="min-w-0 flex items-center gap-2">
                      <KeyRound className="h-4 w-4 text-muted-foreground" />
                      <h4 className="text-sm font-semibold">
                        Personal Login Request
                      </h4>
                    </div>
                    <div className="min-w-0 flex items-center gap-3">
                      <input
                        type="checkbox"
                        id="requiresLoginRequest"
                        checked={form.requiresLoginRequest ?? false}
                        onChange={e =>
                          setForm(f => ({
                            ...f,
                            requiresLoginRequest: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 rounded border-gray-300"
                      />
                      <label htmlFor="requiresLoginRequest" className="text-sm">
                        Agents must request a personal login for this supplier
                      </label>
                    </div>
                    {form.requiresLoginRequest && (
                      <div className="space-y-1">
                        <Label htmlFor="supplier-loginRequestNotes">
                          Notes for admin (optional)
                        </Label>
                        <Textarea
                          id="supplier-loginRequestNotes"
                          value={form.loginRequestNotes ?? ""}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              loginRequestNotes: e.target.value,
                            }))
                          }
                          rows={2}
                          placeholder="e.g. Use the agent's JLT email address when setting up the account"
                        />
                      </div>
                    )}
                  </div>

                  {/* Preferred Partner */}
                  <div className="col-span-full border-t pt-4 space-y-3">
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="text-base">⭐</span>
                      <h4 className="text-sm font-semibold text-amber-600">
                        Preferred Partner
                      </h4>
                    </div>
                    <div className="min-w-0 flex items-center gap-3">
                      <input
                        type="checkbox"
                        id="isPreferredPartner"
                        checked={form.isPreferredPartner ?? false}
                        onChange={e =>
                          setForm(f => ({
                            ...f,
                            isPreferredPartner: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 rounded border-gray-300"
                      />
                      <label
                        htmlFor="isPreferredPartner"
                        className="text-sm font-medium"
                      >
                        Mark as Preferred Partner — promoted prominently to
                        agents
                      </label>
                    </div>
                    {form.isPreferredPartner && (
                      <div className="space-y-1">
                        <Label htmlFor="supplier-preferredPartnerNote">
                          Why preferred? (shown to agents)
                        </Label>
                        <Textarea
                          id="supplier-preferredPartnerNote"
                          value={form.preferredPartnerNote ?? ""}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              preferredPartnerNote: e.target.value,
                            }))
                          }
                          rows={2}
                          placeholder="e.g. Higher commission — 15% vs standard 10%. Exclusive JLT rates available."
                        />
                      </div>
                    )}
                  </div>

                  {/* Admin credentials */}
                  <div className="col-span-full border-t pt-4 space-y-3">
                    <h4 className="text-sm font-semibold text-amber-600">
                      Admin-Only Credentials
                    </h4>
                    <div className="min-w-0 portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1">
                        <Label htmlFor="supplier-adminUsername">
                          Admin Username
                        </Label>
                        <Input
                          id="supplier-adminUsername"
                          value={form.adminUsername}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              adminUsername: e.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="supplier-adminPassword">
                          Admin Password
                        </Label>
                        <Input
                          id="supplier-adminPassword"
                          value={form.adminPassword}
                          onChange={e =>
                            setForm(f => ({
                              ...f,
                              adminPassword: e.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="col-span-full space-y-1">
                        <Label htmlFor="supplier-adminNotes">Admin Notes</Label>
                        <Textarea
                          id="supplier-adminNotes"
                          value={form.adminNotes}
                          onChange={e =>
                            setForm(f => ({ ...f, adminNotes: e.target.value }))
                          }
                          rows={2}
                        />
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            </fieldset>
          </div>
          <DialogFooter className="supplier-editor-footer">
            <p
              className="supplier-editor-status text-sm text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              {busy
                ? "Action in progress… Please wait."
                : dirty
                  ? "Unsaved changes"
                  : "No unsaved changes"}
            </p>
            <Button
              type="button"
              className="h-auto min-h-9 max-w-full whitespace-normal break-words"
              variant="outline"
              onClick={requestClose}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="h-auto min-h-9 max-w-full whitespace-normal break-words"
              disabled={!form.name.trim() || busy}
            >
              {editSupplier ? "Save Changes" : "Create Supplier"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
