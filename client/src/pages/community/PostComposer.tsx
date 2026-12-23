import { useState, useRef } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { X, Upload, Paperclip, Loader2 } from "lucide-react";
import { RichTextEditor } from "@/components/RichTextEditor";

const CATEGORIES = [
  { id: "business_update", label: "Business Update", adminOnly: true },
  {
    id: "supplier_news_deals",
    label: "Supplier News & Deals",
    adminOnly: true,
  },
  { id: "news_announcements", label: "News & Announcements", adminOnly: true },
  { id: "agent_win", label: "Agent Win", adminOnly: false },
  { id: "jlt_stay_story", label: "JLT Stay & Story", adminOnly: false },
  { id: "events", label: "Events", adminOnly: true },
  { id: "training_webinars", label: "Training & Webinars", adminOnly: true },
  { id: "mindset", label: "Mindset", adminOnly: true },
  { id: "first_class_lounge", label: "First Class Lounge", adminOnly: true },
];

const SUPPLIER_SUBCATEGORIES = [
  "Cruise",
  "Disney",
  "Tour Operators",
  "Flights",
  "Hotels",
  "Other",
];

interface PostComposerProps {
  isAdmin: boolean;
  contentOnly?: boolean;
  initialData?: any;
  newDraft?: {
    title: string;
    bodyHtml: string;
    category: "supplier_news_deals";
    supplierPostType: "deal";
  };
  defaultCategory?: string;
  onClose: () => void;
  onSuccess: () => void;
}

export function PostComposer({
  isAdmin,
  contentOnly = false,
  initialData,
  newDraft,
  defaultCategory,
  onClose,
  onSuccess,
}: PostComposerProps) {
  const isEditing = !!initialData;
  const seed = initialData ?? newDraft;
  const submitLock = useRef(false);
  const [unconfirmedShare, setUnconfirmedShare] = useState(false);
  const utils = trpc.useUtils();

  const availableCategories = isAdmin
    ? CATEGORIES
    : CATEGORIES.filter((c) => !c.adminOnly);

  const [category, setCategory] = useState<string>(
    seed?.category ??
      defaultCategory ??
      (isAdmin ? "business_update" : "agent_win")
  );
  const [title, setTitle] = useState(seed?.title ?? "");
  const [bodyHtml, setBodyHtml] = useState(seed?.bodyHtml ?? "");
  const [loomUrl, setLoomUrl] = useState(initialData?.loomUrl ?? "");
  const [isPinned, setIsPinned] = useState(initialData?.isPinned ?? false);
  const [isDraft, setIsDraft] = useState(initialData?.isDraft ?? false);
  const [requiresConfirmation, setRequiresConfirmation] = useState(
    initialData?.requiresConfirmation ?? false
  );
  const [supplierSubCategory, setSupplierSubCategory] = useState(
    initialData?.supplierSubCategory ?? ""
  );
  const [supplierPostType, setSupplierPostType] = useState<
    "news" | "deal" | "preferred_partner_spotlight" | ""
  >(
    (seed?.supplierPostType as
      | "news"
      | "deal"
      | "preferred_partner_spotlight"
      | "") ?? ""
  );
  const [imageUrls, setImageUrls] = useState<string[]>(
    Array.isArray(initialData?.imageUrls) ? initialData.imageUrls : []
  );
  const [attachments, setAttachments] = useState<
    { name: string; url: string; key: string }[]
  >(
    Array.isArray(initialData?.attachmentUrls) ? initialData.attachmentUrls : []
  );
  const [uploading, setUploading] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);

  const uploadAttachment = trpc.community.uploadAttachment.useMutation();

  const createPost = trpc.community.create.useMutation({
    retry: false,
    onSettled: () => {
      submitLock.current = false;
    },
    onSuccess: () => {
      utils.momentum.mine.invalidate();
      toast.success("Post published!");
      onSuccess();
    },
    onError: (e) => {
      if (
        newDraft &&
        ![
          "BAD_REQUEST",
          "UNAUTHORIZED",
          "FORBIDDEN",
          "PRECONDITION_FAILED",
        ].includes(e.data?.code ?? "")
      )
        setUnconfirmedShare(true);
      toast.error(e.message);
    },
  });

  const updatePost = trpc.community.update.useMutation({
    retry: false,
    onSettled: () => {
      submitLock.current = false;
    },
    onSuccess: () => {
      utils.momentum.mine.invalidate();
      toast.success("Post updated!");
      onSuccess();
    },
    onError: (e) => toast.error(e.message),
  });

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (contentOnly) return;
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;
    const maxImages = isAdmin ? 5 : 3;
    if (imageUrls.length + files.length > maxImages) {
      toast.error(`Maximum ${maxImages} images allowed`);
      return;
    }
    setUploading(true);
    for (const file of files) {
      try {
        const base64 = await fileToBase64(file);
        const result = await uploadAttachment.mutateAsync({
          fileName: file.name,
          mimeType: file.type,
          base64Data: base64,
        });
        setImageUrls((prev) => [...prev, result.url]);
      } catch {
        toast.error(`Failed to upload ${file.name}`);
      }
    }
    setUploading(false);
    e.target.value = "";
  };

  const handleAttachmentUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    if (contentOnly) return;
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;
    setUploading(true);
    for (const file of files) {
      if (file.size > 10 * 1024 * 1024) {
        toast.error(`${file.name} is too large (max 10MB)`);
        continue;
      }
      try {
        const base64 = await fileToBase64(file);
        const result = await uploadAttachment.mutateAsync({
          fileName: file.name,
          mimeType: file.type,
          base64Data: base64,
        });
        setAttachments((prev) => [
          ...prev,
          { name: file.name, url: result.url, key: result.key },
        ]);
      } catch {
        toast.error(`Failed to upload ${file.name}`);
      }
    }
    setUploading(false);
    e.target.value = "";
  };

  const handleSubmit = async () => {
    if (newDraft && (submitLock.current || unconfirmedShare)) return;
    if (!title.trim()) {
      toast.error("Please add a title");
      return;
    }
    if (!bodyHtml || bodyHtml === "<p></p>") {
      toast.error("Please add some content");
      return;
    }

    const payload = {
      category: category as any,
      title: title.trim(),
      bodyHtml,
      loomUrl: loomUrl || undefined,
      isPinned:
        isAdmin && !contentOnly
          ? supplierPostType === "preferred_partner_spotlight"
            ? true
            : isPinned
          : undefined,
      isDraft: isAdmin ? isDraft : undefined,
      requiresConfirmation:
        isAdmin && !contentOnly ? requiresConfirmation : undefined,
      supplierSubCategory:
        category === "supplier_news_deals"
          ? supplierSubCategory || undefined
          : undefined,
      supplierPostType:
        category === "supplier_news_deals" && supplierPostType
          ? supplierPostType
          : undefined,
      imageUrls: imageUrls.length > 0 ? imageUrls : undefined,
      attachmentUrls: attachments.length > 0 ? attachments : undefined,
    };

    if (newDraft) submitLock.current = true;
    if (isEditing) {
      updatePost.mutate({ postId: initialData.id, ...payload });
    } else {
      createPost.mutate(payload);
    }
  };

  const isPending = createPost.isPending || updatePost.isPending;

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="portal-panel community-post-editor">
        <DialogHeader className="community-post-editor-header">
          <DialogTitle>{isEditing ? "Edit Post" : "New Post"}</DialogTitle>
          <DialogDescription>
            Write your message and choose how it appears in Community.
          </DialogDescription>
        </DialogHeader>
        {newDraft && (
          <p className="px-6 text-sm text-muted-foreground">
            Review this supplier deal before publishing. Nothing has been posted
            yet. Access details and files stay on the linked offer; its
            availability dates still apply.
          </p>
        )}
        {contentOnly && (
          <p className="px-6 text-sm text-muted-foreground">
            You can publish your own posts or save drafts. Pinning, required
            confirmations and uploads are not available for this account.
          </p>
        )}

        <div className="community-post-editor-body">
          <div className="portal-page grid community-post-editor-layout">
            <section
              aria-labelledby="post-writing-heading"
              className="min-w-0 space-y-4"
            >
              <div>
                <h2 id="post-writing-heading" className="font-semibold">
                  Write your post
                </h2>
                <p className="text-sm text-muted-foreground">
                  Add the message first, then include any supporting media.
                </p>
              </div>
              {/* Title */}
              <div className="space-y-1.5">
                <Label htmlFor="community-post-title">Title</Label>
                <Input
                  id="community-post-title"
                  placeholder="Post title..."
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>

              {/* Body */}
              <div className="space-y-1.5">
                <Label>Content</Label>
                <RichTextEditor
                  value={bodyHtml}
                  onChange={setBodyHtml}
                  placeholder="Write your post..."
                  minHeight="260px"
                  className="community-post-rich-editor"
                />
              </div>

              {/* Loom URL */}
              <div className="space-y-1.5">
                <Label htmlFor="community-post-loom">
                  Loom Video URL{" "}
                  <span className="text-muted-foreground font-normal">
                    (optional)
                  </span>
                </Label>
                <Input
                  id="community-post-loom"
                  placeholder="https://www.loom.com/share/..."
                  value={loomUrl}
                  onChange={(e) => setLoomUrl(e.target.value)}
                />
              </div>

              {/* Images */}
              <div className="space-y-1.5">
                <Label>
                  Images{" "}
                  <span className="text-muted-foreground font-normal">
                    (optional, max {isAdmin ? 5 : 3})
                  </span>
                </Label>
                {imageUrls.length > 0 && (
                  <div className="flex flex-wrap gap-2 mb-2">
                    {imageUrls.map((url, i) => (
                      <div key={i} className="relative group">
                        <img
                          src={url}
                          alt=""
                          className="w-20 h-20 object-cover rounded-lg border border-border"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setImageUrls((prev) =>
                              prev.filter((_, j) => j !== i)
                            )
                          }
                          className="absolute -top-1.5 -right-1.5 bg-destructive text-white rounded-full w-5 h-5 flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-opacity"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={handleImageUpload}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={
                    contentOnly ||
                    uploading ||
                    imageUrls.length >= (isAdmin ? 5 : 3)
                  }
                  onClick={() => imageInputRef.current?.click()}
                >
                  <Upload className="w-4 h-4 mr-2" />
                  {uploading ? "Uploading..." : "Add Images"}
                </Button>
              </div>

              {/* Attachments (admin only) */}
              {isAdmin && (
                <div className="space-y-1.5">
                  <Label>
                    Attachments{" "}
                    <span className="text-muted-foreground font-normal">
                      (PDF, DOCX — max 10MB each)
                    </span>
                  </Label>
                  {attachments.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-2">
                      {attachments.map((a, i) => (
                        <div
                          key={i}
                          className="flex items-center gap-1.5 bg-muted px-3 py-1.5 rounded-full text-sm border border-border"
                        >
                          <Paperclip className="w-3 h-3 text-muted-foreground" />
                          <span className="max-w-[120px] truncate">
                            {a.name}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setAttachments((prev) =>
                                prev.filter((_, j) => j !== i)
                              )
                            }
                            className="text-muted-foreground hover:text-destructive"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <input
                    ref={attachInputRef}
                    type="file"
                    accept=".pdf,.doc,.docx"
                    multiple
                    hidden
                    onChange={handleAttachmentUpload}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={contentOnly || uploading}
                    onClick={() => attachInputRef.current?.click()}
                  >
                    <Paperclip className="w-4 h-4 mr-2" />
                    {uploading ? "Uploading..." : "Add Attachment"}
                  </Button>
                </div>
              )}
            </section>
            <aside
              aria-label="Post audience and publication"
              className="space-y-4"
            >
              <h2 className="font-semibold">Audience & publication</h2>
              {/* Category */}
              <div className="space-y-1.5">
                <Label htmlFor="community-post-category">Category</Label>
                <Select value={category} onValueChange={setCategory}>
                  <SelectTrigger id="community-post-category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {availableCategories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {/* Supplier sub-fields */}
              {category === "supplier_news_deals" && (
                <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Post Type</Label>
                    <Select
                      value={supplierPostType}
                      onValueChange={(v) => setSupplierPostType(v as any)}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select type" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="news">News</SelectItem>
                        <SelectItem value="deal">Deal</SelectItem>
                        <SelectItem value="preferred_partner_spotlight">
                          ⭐ Preferred Partner Spotlight
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Supplier Category</Label>
                    <Select
                      value={supplierSubCategory}
                      onValueChange={setSupplierSubCategory}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select category" />
                      </SelectTrigger>
                      <SelectContent>
                        {SUPPLIER_SUBCATEGORIES.map((s) => (
                          <SelectItem key={s} value={s.toLowerCase()}>
                            {s}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
              {/* Admin options */}
              {isAdmin && (
                <div className="portal-panel border border-border rounded-lg p-4 space-y-3 bg-muted/30">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    {contentOnly ? "Publication Options" : "Admin Options"}
                  </p>
                  {!contentOnly && (
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium">Pin post</p>
                        <p className="text-xs text-muted-foreground">
                          Keeps this post at the top of the feed
                        </p>
                      </div>
                      <Switch
                        aria-label="Pin post"
                        checked={isPinned}
                        onCheckedChange={setIsPinned}
                      />
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium">Save as draft</p>
                      <p className="text-xs text-muted-foreground">
                        Only visible to admins until published
                      </p>
                    </div>
                    <Switch
                      aria-label="Save as draft"
                      checked={isDraft}
                      onCheckedChange={setIsDraft}
                    />
                  </div>
                  {!contentOnly && category === "business_update" && (
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium">
                          Requires confirmation
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Agents must confirm they've read this
                        </p>
                      </div>
                      <Switch
                        aria-label="Requires confirmation"
                        checked={requiresConfirmation}
                        onCheckedChange={setRequiresConfirmation}
                      />
                    </div>
                  )}
                </div>
              )}{" "}
            </aside>
          </div>
        </div>

        {unconfirmedShare && (
          <p role="alert" className="px-6 text-sm text-amber-900">
            The post outcome could not be confirmed. Your text is retained.
            Check Community before preparing another share; this draft will not
            be submitted again.
          </p>
        )}
        <DialogFooter className="community-post-editor-footer">
          <Button variant="outline" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={isPending || uploading || unconfirmedShare}
          >
            {isPending ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Saving...
              </>
            ) : isEditing ? (
              "Save Changes"
            ) : isDraft ? (
              "Save Draft"
            ) : (
              "Publish"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Helper ───────────────────────────────────────────────────────────────────

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
