import { useEffect, useRef, useState } from "react";
import SignatureCanvas from "react-signature-canvas";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

export type AgreementEvidence = {
  id: string;
  source: "terms" | "join" | "invite" | "crm";
  sourceId: number;
  versionLabel: string;
  signedName: string;
  signedAt: string;
  signedTermsUrl: string;
  certificateUrl: string;
};

/** A UI denial is supplementary; the server independently checks authority. */
export function useAgreementActor() {
  const { user, loading, error } = useAuth();
  const { locked } = usePortalSessionLock();
  const impersonating =
    typeof document !== "undefined" &&
    document.cookie
      .split(";")
      .some(c => /^is_impersonating=(1|true)$/.test(c.trim()));
  const support = !!(
    user &&
    "supportImpersonation" in user &&
    user.supportImpersonation
  );
  const denied =
    loading ||
    !!error ||
    locked ||
    impersonating ||
    support ||
    !!user?.readOnly ||
    !!user?.mustChangePassword ||
    !!(user && "businessStaffOnly" in user && user.businessStaffOnly) ||
    !!(user && "impersonatedBy" in user && user.impersonatedBy != null) ||
    !!(
      user &&
      (!Number.isSafeInteger(user.id) || user.id < 1 || user.isActive !== true)
    ) ||
    !!(user && "isBot" in user && user.isBot);
  const ownAgent = !!user && user.role === "agent" && !denied;
  const fullAdmin =
    !!user && ["admin", "super_admin"].includes(user.role) && !denied;
  return {
    user,
    denied,
    ownAgent,
    fullAdmin,
    key: `${user?.id ?? "anonymous"}:${user?.role ?? "public"}:${denied}`,
  };
}

/** No cached previous actor/selection result can become a download link. */
export function useAgreementEvidence(
  userId: number | undefined,
  enabled: boolean,
  actorKey: string
) {
  const utils = trpc.useUtils();
  const query = useRef(utils.client.terms.getAgreementEvidence.query);
  query.current = utils.client.terms.getAgreementEvidence.query;
  const owner = `${actorKey}:${userId ?? "own"}`;
  const [state, setState] = useState<{
    owner: string;
    items: AgreementEvidence[];
    error?: string;
  } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setState(null);
    void query.current(userId === undefined ? {} : { userId }).then(
      items => {
        if (current) setState({ owner, items });
      },
      () => {
        if (current)
          setState({
            owner,
            items: [],
            error:
              "Saved agreement evidence could not be loaded. This does not mean there is no signed record.",
          });
      }
    );
    return () => {
      current = false;
    };
  }, [owner, enabled, userId]);
  const result = enabled && state?.owner === owner ? state : null;
  return {
    items: result?.items ?? [],
    loading: enabled && !result,
    error: result?.error,
  };
}

export function AgreementEvidenceLinks({ item }: { item: AgreementEvidence }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button asChild variant="outline" size="sm">
        <a href={item.signedTermsUrl} target="_blank" rel="noopener noreferrer">
          Signed terms
        </a>
      </Button>
      <Button asChild variant="outline" size="sm">
        <a href={item.certificateUrl} target="_blank" rel="noopener noreferrer">
          Signing certificate
        </a>
      </Button>
    </div>
  );
}

export function AgreementEvidenceList({
  items,
  loading,
  error,
  emptyText = "No saved signed PDF is available for older records. Historical signatures have not been recreated.",
}: {
  items: AgreementEvidence[];
  loading: boolean;
  error?: string;
  emptyText?: string;
}) {
  return (
    <div className="space-y-3" aria-label="Saved signed agreements">
      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading saved agreement evidence…
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-muted-foreground">
          {error}
        </p>
      ) : items.length ? (
        items.map(item => (
          <div
            key={item.id}
            className="rounded-lg border bg-[#D9EFEC]/20 p-3 space-y-2"
          >
            <p className="text-sm font-medium">{item.versionLabel}</p>
            <p className="text-xs text-muted-foreground">
              {item.source === "terms"
                ? "Terms"
                : item.source === "invite"
                  ? "Team invitation"
                  : item.source === "join"
                    ? "Joining contract"
                    : "CRM contract"}{" "}
              · {item.signedName} ·{" "}
              {new Date(item.signedAt).toLocaleString("en-GB")}
            </p>
            <AgreementEvidenceLinks item={item} />
          </div>
        ))
      ) : (
        <p className="text-sm text-muted-foreground">{emptyText}</p>
      )}
    </div>
  );
}

export type SigningDocument = {
  templateId: number;
  documentSha256: string;
  pdfBase64: string;
  versionLabel?: string;
  name?: string;
};

/** Decode only server-issued bytes; revoke on document, actor and unmount changes. */
export function useSigningPdf(
  document: Partial<SigningDocument> | null | undefined,
  actorKey: string
) {
  const { templateId, documentSha256, pdfBase64 } = document ?? {};
  const owner = `${actorKey}:${templateId}:${documentSha256}`;
  const [state, setState] = useState<{
    owner: string;
    bytes: string;
    url: string;
  } | null>(null);
  useEffect(() => {
    if (
      !templateId ||
      !documentSha256 ||
      !/^[a-f0-9]{64}$/i.test(documentSha256) ||
      !pdfBase64
    )
      return;
    let url: string | undefined;
    try {
      const binary = atob(pdfBase64);
      if (binary.length > 10 * 1024 * 1024 || !binary.startsWith("%PDF-"))
        return;
      const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      setState({ owner, bytes: pdfBase64, url });
    } catch {
      /* Fail closed; no public URL fallback for a signing document. */
    }
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [owner, templateId, documentSha256, pdfBase64]);
  return state?.owner === owner && state.bytes === pdfBase64 ? state.url : null;
}

export function SigningPdfViewer({
  url,
  label,
  hash,
}: {
  url: string | null;
  label: string;
  hash?: string;
}) {
  if (!url)
    return (
      <p
        role="status"
        className="rounded-lg border p-4 text-sm text-muted-foreground"
      >
        The exact signing PDF is not available. Signing is disabled; please
        contact JLT Group if this continues.
      </p>
    );
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      <iframe
        src={url}
        title={label}
        className="w-full rounded-lg border bg-white"
        style={{ height: 600 }}
      />
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="text-sm text-[#25736F] underline"
      >
        Open exact PDF in a new tab
      </a>
      {hash && (
        <p className="break-all text-xs text-muted-foreground">
          Original SHA-256: {hash}
        </p>
      )}
    </div>
  );
}

export function DrawnSignature({
  signatureRef,
  onChange,
  disabled = false,
}: {
  signatureRef: React.RefObject<SignatureCanvas | null>;
  onChange: (drawn: boolean) => void;
  disabled?: boolean;
}) {
  const callback = useRef(onChange);
  callback.current = onChange;
  useEffect(() => {
    const resized = () => callback.current(false);
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, []);
  return (
    <div className="space-y-2">
      <Label>Draw your signature *</Label>
      <div
        className={`rounded-lg border-2 bg-white ${disabled ? "pointer-events-none opacity-50" : ""}`}
        style={{ maxWidth: 600 }}
      >
        <SignatureCanvas
          ref={signatureRef}
          penColor="#24343D"
          onEnd={() => onChange(!signatureRef.current?.isEmpty())}
          clearOnResize
          canvasProps={{
            // Let the library size the bitmap to CSS dimensions * pixel ratio.
            // Fixed bitmap dimensions stretch ink away from pointer coordinates.
            style: { height: 160 },
            className: "block w-full max-w-full touch-none",
            "aria-label": "Draw your signature",
          }}
        />
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => {
          signatureRef.current?.clear();
          onChange(false);
        }}
      >
        Clear signature
      </Button>
      <p className="text-xs text-muted-foreground">
        Use your mouse or touchscreen to draw your signature.
      </p>
    </div>
  );
}

export type UploadedAgreementPdf = { pdfBase64: string; fileName: string };
export function AgreementPdfUpload({
  onChange,
  disabled = false,
  mode = "publish",
}: {
  onChange: (pdf: UploadedAgreementPdf | null) => void;
  disabled?: boolean;
  mode?: "publish" | "test";
}) {
  const generation = useRef(0);
  const callback = useRef(onChange);
  callback.current = onChange;
  const [message, setMessage] = useState("");
  useEffect(
    () => () => {
      generation.current++;
    },
    []
  );
  return (
    <div className="space-y-1.5">
      <Label htmlFor="agreement-pdf">Exact terms PDF *</Label>
      <input
        id="agreement-pdf"
        type="file"
        accept=".pdf,application/pdf"
        disabled={disabled}
        className="block w-full text-sm"
        onChange={event => {
          const sequence = ++generation.current;
          callback.current(null);
          setMessage("");
          const file = event.target.files?.[0];
          if (!file) return;
          if (
            !/\.pdf$/i.test(file.name) ||
            file.size === 0 ||
            file.size > 10 * 1024 * 1024
          ) {
            setMessage("Choose a PDF file no larger than 10 MiB.");
            return;
          }
          const reader = new FileReader();
          reader.onerror = () => {
            if (sequence === generation.current)
              setMessage("The PDF could not be read. Please select it again.");
          };
          reader.onload = () => {
            if (sequence !== generation.current) return;
            const encoded = String(reader.result).split(",")[1];
            try {
              if (!encoded || !atob(encoded).startsWith("%PDF-"))
                throw new Error();
              callback.current({ pdfBase64: encoded, fileName: file.name });
              setMessage(
                mode === "test"
                  ? `${file.name} ready for private TEST signing.`
                  : `${file.name} ready to publish.`
              );
            } catch {
              setMessage("This file is not a readable PDF.");
            }
          };
          reader.readAsDataURL(file);
        }}
      />
      <p className="text-xs text-muted-foreground">
        {mode === "test" ? (
          "Upload the PDF to test (maximum 10 MiB). It will not be published or saved as a signing record."
        ) : (
          <>
            Upload the final PDF (maximum 10 MiB). These exact bytes will be
            frozen for signing.
          </>
        )}
      </p>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </div>
  );
}
