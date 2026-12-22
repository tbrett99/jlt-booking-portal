import { useId, useState, type ReactNode } from "react";
import { Code, Edit3, Eye } from "lucide-react";
import { RichEmailEditor } from "@/components/RichEmailEditor";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// Match only the atomic CTA shape actually emitted by RichEmailEditor. A marker
// alone does not make custom wrapper styles, children or attributes supported.
function isCanonicalButtonBlock(block: Element): boolean {
  const allowed = new Set(["data-button-block", "data-button-label", "data-button-href", "data-button-bg", "data-button-text-color", "style"]);
  if (Array.from(block.attributes).some(attribute => !allowed.has(attribute.name))) return false;
  if (block.getAttribute("data-button-block") !== "true" || block.children.length !== 1) return false;
  const anchor = block.firstElementChild;
  if (!anchor || anchor.tagName !== "A" || anchor.children.length !== 0) return false;
  if (Array.from(block.childNodes).some(node => node !== anchor && (node.nodeType !== 3 || node.textContent?.trim()))) return false;
  if (Array.from(anchor.attributes).some(attribute => !["href", "style"].includes(attribute.name))) return false;
  const background = block.getAttribute("data-button-bg") ?? "";
  const color = block.getAttribute("data-button-text-color") ?? "";
  if (![background, color].every(value => /^#[\da-f]{3,8}$/i.test(value))) return false;
  if (block.getAttribute("data-button-label") !== anchor.textContent || block.getAttribute("data-button-href") !== anchor.getAttribute("href")) return false;
  const normalizeStyle = (style: string) => style.replace(/\b0px\b/gi, "0").replace(/\s/g, "").replace(/;$/, "").toLowerCase();
  return normalizeStyle(block.getAttribute("style") ?? "") === normalizeStyle("text-align:center;margin:16px 0;")
    && normalizeStyle(anchor.getAttribute("style") ?? "") === normalizeStyle(`display:inline-block;padding:12px 28px;background:${background};color:${color};font-weight:600;border-radius:6px;text-decoration:none;font-family:Poppins,Arial,sans-serif;`);
}

// The ordinary email editor has no table/document-shell schema. Be conservative
// with imported markup; this is draft-only routing, not a persisted format field.
function needsHtmlEditing(html: string): boolean {
  if (/<!|<\/?(?:html|head|body|style|table|tbody|thead|tfoot|tr|td|th)\b/i.test(html)) return true;
  const template = document.createElement("template");
  template.innerHTML = html;
  const supportedTags = new Set(["P", "BR", "STRONG", "B", "EM", "I", "U", "S", "STRIKE", "DEL", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "BLOCKQUOTE", "PRE", "CODE", "HR", "IMG", "A", "SPAN"]);
  return Array.from(template.content.querySelectorAll<HTMLElement>("*")).some(element => {
    const buttonBlock = element.closest("div[data-button-block]");
    if (buttonBlock) return !isCanonicalButtonBlock(buttonBlock);
    if (!supportedTags.has(element.tagName)) return true;
    return Array.from(element.attributes).some(({ name, value }) => {
      if (name === "style") {
        if (element.tagName === "IMG") {
          const generatedStyle = "max-width:100%;width:100%;height:auto;display:block;border-radius:6px;margin:8px 0;";
          return value.replace(/\s/g, "").toLowerCase() !== generatedStyle.replace(/\s/g, "");
        }
        const supportedStyle = element.tagName === "SPAN" ? /^\s*(?:color|font-size)\s*:/i
          : /^(?:P|H[1-6])$/.test(element.tagName) ? /^\s*text-align\s*:/i : /$^/;
        return value.split(";").some(rule => rule.trim() && !supportedStyle.test(rule));
      }
      if (name === "class") return element.tagName !== "A" || value !== "text-blue-600 underline";
      const supportedAttributes: Record<string, string[]> = {
        A: ["href", "target", "rel", "title"], IMG: ["src", "alt", "title", "width", "height"], OL: ["start"],
      };
      return !supportedAttributes[element.tagName]?.includes(name);
    });
  });
}

const PREVIEW_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src https:; font-src 'none'; connect-src 'none'; form-action 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; base-uri 'none'; navigate-to 'none'";

/** Derive a display copy only. Never rewrite the controlled/saved body source. */
function previewDocument(bodyHtml: string): string {
  // A detached template's contents are inert, including images and frames. Raw
  // markup is never inserted into the Portal's rendered document.
  const template = document.createElement("template");
  template.innerHTML = bodyHtml;
  template.content.querySelectorAll("script, noscript, iframe, frame, frameset, object, embed, form, input, button, textarea, select, meta, base, link, svg, math, audio, video, template").forEach(element => element.remove());
  template.content.querySelectorAll<HTMLElement>("*").forEach(element => {
    for (const attribute of Array.from(element.attributes)) {
      // Remove navigation as well as active handlers; navigate-to is not
      // supported by every browser, so CSP is not the sole navigation defence.
      if (attribute.name.startsWith("on") || ["href", "target", "action", "formaction", "srcdoc", "ping", "autofocus"].includes(attribute.name)) {
        element.removeAttribute(attribute.name);
      }
    }
    if (element.tagName === "IMG") element.setAttribute("referrerpolicy", "no-referrer");
  });
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}"><meta name="referrer" content="no-referrer"><style>
    body { margin:0; padding:24px; color:#1a1a2e; background:#fff; font:15px/1.7 Arial,Helvetica,sans-serif; overflow-wrap:anywhere; }
    p { margin:0 0 14px; } ul,ol { margin:0 0 14px; padding-left:24px; } li { margin-bottom:6px; }
    h1 { font-size:22px; margin:0 0 12px; } h2 { font-size:18px; margin:0 0 10px; } h3 { font-size:15px; margin:0 0 8px; }
    a { color:#02E6D2; } img { max-width:100%; } strong { font-weight:700; }
  </style></head><body><div inert>${template.innerHTML}</div></body></html>`;
}

export function MarketingEmailPreviewFrame({ bodyHtml }: { bodyHtml: string }) {
  return <iframe
    title="Email body preview"
    sandbox=""
    referrerPolicy="no-referrer"
    srcDoc={previewDocument(bodyHtml)}
    className="block w-full border-0 bg-white min-h-[320px]"
    style={{ height: 420 }}
  />;
}

interface MarketingEmailBodyEditorProps {
  value: string;
  onChange: (html: string) => void;
  renderPreview: (html: string) => ReactNode;
  showProspectLinks?: boolean;
}

export function MarketingEmailBodyEditor({ value, onChange, renderPreview, showProspectLinks = false }: MarketingEmailBodyEditorProps) {
  const id = useId();
  const [sourceMode, setSourceMode] = useState<"edit" | "html">(() => needsHtmlEditing(value) ? "html" : "edit");
  const [mode, setMode] = useState<"edit" | "html" | "preview">(sourceMode);
  const [approvedVisualSource, setApprovedVisualSource] = useState<string | null>(() => sourceMode === "edit" ? value : null);
  const [conversionOpen, setConversionOpen] = useState(false);
  // Also protects a complex template loaded into an already-open visual draft,
  // before TipTap has any chance to parse that external value.
  const requiresConversion = sourceMode === "html" || (value !== approvedVisualSource && needsHtmlEditing(value));
  const displayedMode = mode === "edit" && requiresConversion ? "html" : mode;

  function chooseMode(next: "edit" | "html" | "preview") {
    if (next === "edit" && requiresConversion) {
      setConversionOpen(true);
      return;
    }
    if (next === "html") setSourceMode("html");
    setMode(next);
  }

  return <div>
    <div className="flex items-center justify-between mb-2 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
      <Label htmlFor={displayedMode === "html" ? `${id}-html` : undefined}>Email Body</Label>
      <div role="group" aria-label="Email body mode" className="flex items-center gap-1">
        {([
          ["edit", "Edit", Edit3], ["html", "HTML", Code], ["preview", "Preview", Eye],
        ] as const).map(([next, label, Icon]) => <button
          key={next}
          type="button"
          aria-pressed={displayedMode === next}
          onClick={() => chooseMode(next)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${displayedMode === next ? "text-[#0d1a26] bg-[#D9EFEC]" : "text-muted-foreground hover:bg-muted"}`}
        ><Icon size={12} /> {label}</button>)}
      </div>
    </div>
    {displayedMode === "preview" ? renderPreview(value) : displayedMode === "html" ? <>
      <Textarea
        id={`${id}-html`}
        aria-label="Email body HTML"
        aria-describedby={`${id}-help`}
        value={value}
        onChange={event => { setSourceMode("html"); setMode("html"); onChange(event.target.value); }}
        spellCheck={false}
        className="min-h-[320px] font-mono text-sm"
        placeholder="<p>Hello {{first_name}},</p>"
      />
      <p id={`${id}-help`} className="mt-2 text-xs text-muted-foreground">Paste email body HTML. Portal branding and delivery settings stay unchanged. Use inline CSS for email clients.</p>
    </> : <RichEmailEditor
      value={value}
      onChange={html => { setApprovedVisualSource(html); onChange(html); }}
      className="mt-1"
      showProspectLinks={showProspectLinks}
    />}
    <AlertDialog open={conversionOpen} onOpenChange={setConversionOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Convert HTML to visual editing?</AlertDialogTitle>
          <AlertDialogDescription>The visual editor may remove or change tables, inline CSS and other HTML it does not support. Keep HTML mode to preserve your source. Changes are only saved with the existing Save action.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep HTML</AlertDialogCancel>
          <AlertDialogAction onClick={() => {
            setApprovedVisualSource(value);
            setSourceMode("edit");
            setMode("edit");
          }}>Convert to Edit</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
