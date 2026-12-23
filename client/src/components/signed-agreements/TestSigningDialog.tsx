import { useCallback, useEffect, useRef, useState } from "react";
import SignatureCanvas from "react-signature-canvas";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AgreementPdfUpload,
  DrawnSignature,
  useAgreementActor,
  type UploadedAgreementPdf,
} from "./AgreementUi";
import {
  BusinessIdentityForm,
  emptyBusinessIdentity,
  readBusinessIdentity,
} from "./BusinessIdentityForm";
import {
  FeeSchedule,
  isCurrentAgreementFeeSchedule,
  readAgreementFeeSchedule,
} from "./FeeSchedule";

const MIB = 1024 * 1024;

/** Only validated PDF bytes become private, in-memory URLs; never accept a URL. */
function createTestPdfUrl(base64: string, maxBytes: number): string {
  if (
    typeof base64 !== "string" ||
    !base64 ||
    base64.length > Math.ceil(maxBytes / 3) * 4 ||
    base64.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
  )
    throw new Error("Invalid or oversized TEST PDF.");
  const binary = atob(base64);
  if (binary.length > maxBytes || !binary.startsWith("%PDF-"))
    throw new Error("Invalid or oversized TEST PDF.");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);
  return URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
}

type TestResult = {
  owner: string;
  signedUrl: string;
  certificateUrl: string;
  originalSha256: string;
  signedSha256: string;
  certificateSha256: string;
  originalPageCount: number;
};

function PdfPreview({ url, title }: { url: string; title: string }) {
  return (
    <iframe
      src={url}
      title={title}
      className="block w-full max-w-full rounded-lg border bg-white"
      style={{ height: "clamp(200px, 40dvh, 480px)" }}
    />
  );
}

/** Always open while mounted. Authority is checked here as well as by the server. */
export function TestSigningDialog({ onClose }: { onClose: () => void }) {
  const actor = useAgreementActor();
  const [closed, setClosed] = useState(false);
  const close = () => {
    setClosed(true);
    onClose();
  };
  if (closed) return null;
  if (!actor.fullAdmin)
    return (
      <Dialog open onOpenChange={open => !open && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Private TEST signing</DialogTitle>
            <DialogDescription>
              This test does not accept terms or record a signature.
            </DialogDescription>
          </DialogHeader>
          <p role="alert">
            Private TEST signing requires your own unlocked full administrator
            account. It is unavailable to agents, bots, business staff,
            read-only accounts, and impersonated sessions.
          </p>
          <Button onClick={close}>Close test</Button>
        </DialogContent>
      </Dialog>
    );
  // A changed/locked actor unmounts the entire owner, including its canvas and RPC.
  return (
    <OwnedTestSigningDialog
      key={actor.key}
      actorKey={actor.key}
      defaultName={actor.user?.name ?? ""}
      onClose={close}
    />
  );
}

function OwnedTestSigningDialog({
  actorKey,
  defaultName,
  onClose,
}: {
  actorKey: string;
  defaultName: string;
  onClose: () => void;
}) {
  const [pdf, setPdf] = useState<UploadedAgreementPdf | null>(null);
  const [signedName, setSignedName] = useState(defaultName);
  const [versionLabel, setVersionLabel] = useState("");
  const [testConsent, setTestConsent] = useState(false);
  const [businessIdentityDraft, setBusinessIdentityDraft] = useState(
    emptyBusinessIdentity
  );
  const feeQuery = trpc.termsFees.getFeeSchedule.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  const feeSchedule =
    feeQuery.error || feeQuery.isFetching
      ? null
      : readAgreementFeeSchedule(feeQuery.data);
  const feeReady = isCurrentAgreementFeeSchedule(feeSchedule);
  const [hasDrawn, setHasDrawn] = useState(false);
  const [revision, setRevision] = useState(0);
  const [uploadKey, setUploadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ owner: string; url: string } | null>(
    null
  );
  const [result, setResult] = useState<TestResult | null>(null);
  const signatureRef = useRef<SignatureCanvas>(null);
  const alive = useRef(true);
  const revisionRef = useRef(0);
  const inFlight = useRef(false);
  const urls = useRef<string[]>([]);
  const owner = `${actorKey}:${revision}:${JSON.stringify(feeSchedule)}`;
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  // Never retry, refresh authentication, activate a version, or persist mutation data.
  const mutation = trpc.terms.testSigning.useMutation({
    retry: false,
    gcTime: 0,
  });

  const releaseUrl = useCallback((url: string) => {
    if (urls.current.indexOf(url) < 0) return;
    urls.current = urls.current.filter(item => item !== url);
    URL.revokeObjectURL(url);
  }, []);
  const releaseAll = useCallback(() => {
    const old = urls.current;
    urls.current = [];
    old.forEach(url => URL.revokeObjectURL(url));
  }, []);
  const ownUrl = (base64: string, maxBytes: number) => {
    const url = createTestPdfUrl(base64, maxBytes);
    urls.current.push(url);
    return url;
  };
  const invalidate = useCallback(() => {
    if (!alive.current) return;
    revisionRef.current++;
    setRevision(revisionRef.current);
    releaseAll();
    setPreview(null);
    setResult(null);
    setError(null);
  }, [releaseAll]);
  const feeKey = JSON.stringify(feeSchedule);
  const reviewedFeeKey = useRef(feeKey);
  useEffect(() => {
    if (reviewedFeeKey.current === feeKey) return;
    reviewedFeeKey.current = feeKey;
    invalidate();
    setTestConsent(false);
    setHasDrawn(false);
    signatureRef.current?.clear();
  }, [feeKey, invalidate]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      revisionRef.current++;
      releaseAll();
    };
  }, [releaseAll]);

  useEffect(() => {
    if (!pdf || error) return;
    let url: string;
    try {
      url = createTestPdfUrl(pdf.pdfBase64, 10 * MIB);
      urls.current.push(url);
      setPreview({ owner, url });
    } catch {
      releaseAll();
      setPreview(null);
      setResult(null);
      setError(
        "The original PDF could not be previewed. Choose a readable PDF no larger than 10 MiB."
      );
      return;
    }
    return () => releaseUrl(url);
  }, [owner, pdf, error, releaseAll, releaseUrl]);

  const close = () => {
    alive.current = false;
    revisionRef.current++;
    releaseAll();
    setPreview(null);
    setResult(null);
    mutation.reset();
    onClose();
  };
  const reset = () => {
    if (inFlight.current) return;
    invalidate();
    setPdf(null);
    setSignedName(defaultName);
    setVersionLabel("");
    setTestConsent(false);
    setBusinessIdentityDraft(emptyBusinessIdentity());
    setHasDrawn(false);
    signatureRef.current?.clear();
    setUploadKey(value => value + 1);
    mutation.reset();
  };
  const businessIdentity = readBusinessIdentity(businessIdentityDraft);
  const canGenerate =
    !!pdf &&
    signedName.trim().length >= 3 &&
    signedName.trim().length <= 200 &&
    versionLabel.trim().length > 0 &&
    versionLabel.length <= 50 &&
    hasDrawn &&
    testConsent &&
    feeReady &&
    !!businessIdentity;

  const generate = async () => {
    if (
      !alive.current ||
      inFlight.current ||
      !canGenerate ||
      !pdf ||
      !feeSchedule ||
      !businessIdentity
    )
      return;
    if (!signatureRef.current || signatureRef.current.isEmpty()) {
      invalidate();
      setHasDrawn(false);
      setError("Please draw a signature before generating a TEST copy.");
      return;
    }
    const submittedRevision = revisionRef.current;
    const submittedOwner = `${actorKey}:${submittedRevision}:${JSON.stringify(feeSchedule)}`;
    const isCurrent = () =>
      alive.current &&
      revisionRef.current === submittedRevision &&
      currentOwner.current === submittedOwner;
    inFlight.current = true;
    setBusy(true);
    releaseAll();
    setPreview(null);
    setResult(null);
    setError(null);
    try {
      // Revalidate original bytes at the trust boundary, including the decoded cap.
      const originalUrl = ownUrl(pdf.pdfBase64, 10 * MIB);
      setPreview({ owner: submittedOwner, url: originalUrl });
      const output = await mutation.mutateAsync({
        pdfBase64: pdf.pdfBase64,
        fileName: pdf.fileName,
        versionLabel: versionLabel.trim(),
        signedName: signedName.trim(),
        signatureImage: signatureRef.current.toDataURL("image/png"),
        testConsent: true,
        feeScheduleVersion: feeSchedule.version,
        businessIdentity,
      });
      if (!isCurrent()) return;
      if (
        output.testOnly !== true ||
        !/^[a-f0-9]{64}$/i.test(output.originalSha256) ||
        !/^[a-f0-9]{64}$/i.test(output.signedSha256) ||
        !/^[a-f0-9]{64}$/i.test(output.certificateSha256) ||
        !Number.isSafeInteger(output.originalPageCount) ||
        output.originalPageCount < 1
      )
        throw new Error("Invalid TEST output.");
      const signedUrl = ownUrl(output.signedPdfBase64, 20 * MIB);
      const certificateUrl = ownUrl(output.certificatePdfBase64, 20 * MIB);
      setResult({
        owner: submittedOwner,
        signedUrl,
        certificateUrl,
        originalSha256: output.originalSha256,
        signedSha256: output.signedSha256,
        certificateSha256: output.certificateSha256,
        originalPageCount: output.originalPageCount,
      });
    } catch {
      if (isCurrent()) {
        releaseAll();
        setPreview(null);
        setResult(null);
        setError(
          "TEST copies could not be generated. No terms acceptance was recorded. Reload to review the current membership fee schedule, check your inputs and try again manually."
        );
      }
    } finally {
      mutation.reset();
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const currentResult = result?.owner === owner ? result : null;
  const originalUrl = preview?.owner === owner ? preview.url : null;
  const downloadStem =
    versionLabel
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .slice(0, 50) || "agreement";

  return (
    <Dialog open onOpenChange={open => !open && close()}>
      <DialogContent
        className="flex max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
        style={{
          width: "min(72rem, calc(100vw - 1rem))",
          maxWidth: "calc(100vw - 1rem)",
          maxHeight: "calc(100dvh - 1rem)",
        }}
        data-testid="test-signing-dialog"
      >
        <DialogHeader className="shrink-0 border-b px-4 pb-3 pt-4 pr-10 text-left">
          <DialogTitle>Private TEST signing — not terms acceptance</DialogTitle>
          <DialogDescription>
            Generate a TEST signed copy and TEST certificate from your PDF.
            Nothing is published, emailed, stored as an agreement, or recorded
            as terms acceptance. Downloads stay private to this browser session.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 space-y-4">
          <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            <strong>TEST ONLY — NOT ACCEPTED.</strong> This does not change any
            agent’s signing status. The original PDF pages remain unchanged; the
            drawn signature appears on an appended last page in the TEST copy.
          </p>
          <AgreementPdfUpload
            key={uploadKey}
            mode="test"
            disabled={busy}
            onChange={value => {
              invalidate();
              if (alive.current) setPdf(value);
            }}
          />
          {originalUrl && (
            <details open={!currentResult} className="space-y-2">
              <summary className="cursor-pointer text-sm font-medium">
                Review original PDF
              </summary>
              <PdfPreview
                url={originalUrl}
                title="Original PDF — private TEST preview"
              />
            </details>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="test-signing-name">Test signer name *</Label>
              <Input
                id="test-signing-name"
                value={signedName}
                maxLength={200}
                autoComplete="off"
                disabled={busy}
                onChange={event => {
                  invalidate();
                  setSignedName(event.target.value);
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="test-signing-version">Test version label *</Label>
              <Input
                id="test-signing-version"
                value={versionLabel}
                maxLength={50}
                autoComplete="off"
                disabled={busy}
                onChange={event => {
                  invalidate();
                  setVersionLabel(event.target.value);
                }}
              />
              <p className="text-xs text-muted-foreground">
                Required; maximum 50 characters. This is not an active terms
                version.
              </p>
            </div>
          </div>
          <BusinessIdentityForm
            value={businessIdentityDraft}
            onChange={value => {
              invalidate();
              setBusinessIdentityDraft(value);
            }}
            disabled={busy}
            idPrefix="test-business-identity"
            testOnly
          />
          <DrawnSignature
            signatureRef={signatureRef}
            disabled={busy}
            onChange={drawn => {
              invalidate();
              setHasDrawn(drawn);
            }}
          />
          <FeeSchedule schedule={feeSchedule} />
          <div className="flex items-start gap-3 rounded-lg border p-3">
            <Checkbox
              id="test-signing-consent"
              checked={testConsent}
              disabled={busy || !feeReady}
              onCheckedChange={checked => {
                invalidate();
                setTestConsent(checked === true);
              }}
              className="mt-0.5 shrink-0"
            />
            <Label
              htmlFor="test-signing-consent"
              className="text-sm font-normal leading-relaxed"
            >
              I understand this is a test; no terms acceptance will be recorded.
              I have reviewed the membership fee schedule for this TEST only;
              this is not agreement to the fees or a membership agreement.
            </Label>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {busy && (
            <p role="status" className="text-sm">
              Generating private TEST copies… No terms acceptance is being
              recorded.
            </p>
          )}
          {currentResult && (
            <section aria-label="Generated TEST copies" className="space-y-3">
              <p
                role="status"
                className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm"
              >
                <strong>TEST generated — terms NOT accepted.</strong> Review the
                signed PDF and certificate below, then download each if wanted.
              </p>
              <PdfPreview
                url={`${currentResult.signedUrl}#page=${currentResult.originalPageCount + 1}`}
                title="TEST signed PDF preview"
              />
              <details className="space-y-2">
                <summary className="cursor-pointer text-sm font-medium">
                  Preview TEST certificate
                </summary>
                <PdfPreview
                  url={currentResult.certificateUrl}
                  title="TEST certificate PDF preview"
                />
              </details>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  PDF verification (SHA-256)
                </summary>
                <div className="space-y-1 pt-2 break-all">
                  <p>Original: {currentResult.originalSha256}</p>
                  <p>TEST signed copy: {currentResult.signedSha256}</p>
                  <p>TEST certificate: {currentResult.certificateSha256}</p>
                  <p>
                    {currentResult.originalPageCount} original pages preserved;
                    signature on the appended last page.
                  </p>
                </div>
              </details>
            </section>
          )}
        </div>
        <DialogFooter className="shrink-0 flex-col gap-2 border-t bg-background p-4 sm:flex-row sm:flex-wrap">
          {currentResult && (
            <>
              <Button
                asChild
                variant="outline"
                className="min-w-0 whitespace-normal"
              >
                <a
                  href={currentResult.signedUrl}
                  download={`TEST-${downloadStem}-signed.pdf`}
                  rel="noopener noreferrer"
                >
                  Download TEST signed PDF
                </a>
              </Button>
              <Button
                asChild
                variant="outline"
                className="min-w-0 whitespace-normal"
              >
                <a
                  href={currentResult.certificateUrl}
                  download={`TEST-${downloadStem}-certificate.pdf`}
                  rel="noopener noreferrer"
                >
                  Download TEST certificate
                </a>
              </Button>
            </>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={reset}
          >
            Reset test
          </Button>
          <Button type="button" variant="ghost" onClick={close}>
            Close test
          </Button>
          <Button
            type="button"
            disabled={busy || !canGenerate}
            onClick={generate}
            className="whitespace-normal"
          >
            {busy
              ? "Generating TEST copies…"
              : "Generate TEST signed copy & certificate"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
