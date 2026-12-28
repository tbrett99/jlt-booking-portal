import { useId, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  PTS_REFERENCE_IMPORT_MAX_BYTES,
  PTS_REFERENCE_IMPORT_MAX_ROWS,
} from "@shared/pts-reference-import";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

// Validate transport data without duplicating server-side booking matching.
const MAX_BYTES = PTS_REFERENCE_IMPORT_MAX_BYTES;
const MAX_ROWS = PTS_REFERENCE_IMPORT_MAX_ROWS;
const GROK_EMAIL = "1t0pbsh3@mail.grokbot.com";
const EXCEPTION_REASONS: Record<string, string> = {
  invalid_payment_reference: "Payment Reference is missing or invalid.",
  invalid_pts_reference: "PTS Reference is missing or invalid.",
  duplicate_payment_reference:
    "Payment Reference appears more than once in this CSV.",
  duplicate_pts_reference: "PTS Reference appears more than once in this CSV.",
  booking_not_found: "No booking has this Payment Reference.",
  ambiguous_booking: "More than one booking has this Payment Reference.",
  pts_reference_occupied:
    "This PTS Reference is already used on another booking.",
  existing_multiple_pts_references:
    "The booking already has multiple PTS references; these are kept unchanged.",
  existing_different_pts_reference:
    "The booking already has a different PTS reference; it is kept unchanged.",
};
const countSchema = z.number().int().min(0).max(MAX_ROWS);
const referenceSchema = z.string().max(4096);
const rowSchema = z
  .object({
    line: z.number().int().min(2).max(MAX_BYTES),
    paymentReference: referenceSchema,
    ptsReference: referenceSchema,
    status: z.enum(["ready", "already_set", "exception"]),
    bookingId: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
    currentPtsRef: referenceSchema.nullable(),
    reason: z.string().max(4096).nullable(),
  })
  .strict();
type PreviewRow = z.infer<typeof rowSchema>;
const commonShape = {
  actorId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  rows: z.array(rowSchema).max(MAX_ROWS),
  alreadySetCount: countSchema,
  exceptionCount: countSchema,
  totalRows: countSchema,
};
const previewSchema = z
  .object({
    ...commonShape,
    previewHash: z.string().regex(/^[a-f0-9]{64}$/i),
    readyCount: countSchema,
  })
  .strict();
const resultSchema = z
  .object({ ...commonShape, appliedCount: countSchema })
  .strict();
type Preview = z.infer<typeof previewSchema>;
type Result = z.infer<typeof resultSchema>;

/** Transport data is not apply authority until every count and row is checked. */
function validRows(
  data: {
    rows: PreviewRow[];
    totalRows: number;
    alreadySetCount: number;
    exceptionCount: number;
  },
  readyCount: number
) {
  if (
    data.rows.length !== data.totalRows ||
    readyCount + data.alreadySetCount + data.exceptionCount !==
      data.totalRows ||
    new Set(data.rows.map(row => row.line)).size !== data.rows.length
  )
    return false;
  const actual = { ready: 0, already_set: 0, exception: 0 };
  for (const row of data.rows) {
    actual[row.status]++;
    if (row.status !== "exception") {
      if (
        !row.bookingId ||
        !row.paymentReference.trim() ||
        !row.ptsReference.trim() ||
        row.reason !== null
      )
        return false;
      if (row.status === "ready" && row.currentPtsRef?.trim()) return false;
      if (
        row.status === "already_set" &&
        row.currentPtsRef?.trim().toUpperCase() !== row.ptsReference
      )
        return false;
    } else if (!row.reason?.trim()) return false;
  }
  return (
    actual.ready === readyCount &&
    actual.already_set === data.alreadySetCount &&
    actual.exception === data.exceptionCount
  );
}
function readPreview(value: unknown, actorId: number): Preview | null {
  const parsed = previewSchema.safeParse(value);
  return parsed.success &&
    parsed.data.actorId === actorId &&
    validRows(parsed.data, parsed.data.readyCount)
    ? parsed.data
    : null;
}
function readResult(
  value: unknown,
  actorId: number,
  expected: Preview
): Result | null {
  const parsed = resultSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  if (
    data.actorId !== actorId ||
    data.appliedCount !== expected.readyCount ||
    data.totalRows !== expected.totalRows ||
    data.alreadySetCount !== expected.alreadySetCount ||
    data.exceptionCount !== expected.exceptionCount ||
    !validRows(data, data.appliedCount)
  )
    return null;
  // Even a correctly counted response cannot describe unrelated bookings/files.
  return data.rows.every((row, index) => {
    const prior = expected.rows[index];
    return (
      prior &&
      row.line === prior.line &&
      row.status === prior.status &&
      row.bookingId === prior.bookingId &&
      row.paymentReference === prior.paymentReference &&
      row.ptsReference === prior.ptsReference
    );
  })
    ? data
    : null;
}
function isConflict(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "data" in error &&
    typeof error.data === "object" &&
    error.data !== null &&
    "code" in error.data &&
    error.data.code === "CONFLICT"
  );
}
function readUtf8(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("Unreadable CSV"));
    reader.onerror = () => reject(new Error("Unreadable CSV"));
    reader.onabort = () => reject(new Error("Unreadable CSV"));
    reader.readAsText(file, "UTF-8");
  });
}

type Props = { open: boolean; onOpenChange: (open: boolean) => void };

export default function PtsReferenceImportDialog({
  open,
  onOpenChange,
}: Props) {
  const { user, loading, error } = useAuth();
  // useAuth may retain the page owner's identity while locked; that is not authority.
  const { locked } = usePortalSessionLock();
  const impersonating =
    typeof document !== "undefined" &&
    document.cookie
      .split(";")
      .some(cookie => /^is_impersonating=(1|true)$/.test(cookie.trim()));
  const denied =
    !user ||
    loading ||
    !!error ||
    locked ||
    impersonating ||
    user.readOnly === true ||
    user.mustChangePassword === true ||
    user.isActive !== true ||
    user.portalStatus !== "active" ||
    !["admin", "super_admin"].includes(user.role) ||
    !Number.isSafeInteger(user.id) ||
    user.id < 1 ||
    user.email?.trim().toLowerCase() === GROK_EMAIL ||
    ("supportImpersonation" in user && !!user.supportImpersonation) ||
    ("businessStaffOnly" in user && !!user.businessStaffOnly) ||
    ("impersonatedBy" in user && user.impersonatedBy != null) ||
    ("isBot" in user && !!user.isBot);
  if (denied || !user) return null;
  // Losing/changing authority destroys private state and all outstanding ownership.
  return (
    <OwnedImportDialog
      key={`${user.id}:${user.role}`}
      actorId={user.id}
      open={open}
      onOpenChange={onOpenChange}
    />
  );
}

function OwnedImportDialog({
  actorId,
  open,
  onOpenChange,
}: Props & { actorId: number }) {
  const utils = trpc.useUtils();
  const prepare = trpc.bookings.preparePtsReferencesImport.useMutation({
    retry: false,
    gcTime: 0,
  });
  const apply = trpc.bookings.importPtsReferences.useMutation({
    retry: false,
    gcTime: 0,
  });
  const [draft, setDraft] = useState<{
    file: File;
    csvContent: string | null;
  } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState<"read" | "prepare" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const alive = useRef(false);
  const generation = useRef(0);
  const busyRef = useRef<typeof busy>(null);
  const draftRef = useRef<typeof draft>(null);
  const previewRef = useRef<Preview | null>(null);
  const inputId = useId();
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, []);
  const owned = (version: number) =>
    alive.current && generation.current === version;
  const setOperation = (operation: typeof busy) => {
    busyRef.current = operation;
    setBusy(operation);
  };
  const clearPreview = () => {
    previewRef.current = null;
    setPreview(null);
  };
  const working = !!busy || prepare.isPending || apply.isPending;
  const saving = busy === "apply" || apply.isPending;

  async function checkFile(source: NonNullable<typeof draft>, version: number) {
    try {
      let csvContent = source.csvContent;
      if (csvContent === null) {
        setOperation("read");
        csvContent = await readUtf8(source.file);
        if (!owned(version)) return;
        if (
          !csvContent ||
          new TextEncoder().encode(csvContent).byteLength > MAX_BYTES
        ) {
          setError("Choose a non-empty CSV file no larger than 2 MiB.");
          return;
        }
        const next = { file: source.file, csvContent };
        draftRef.current = next;
        setDraft(next);
      }
      if (!owned(version)) return;
      setOperation("prepare");
      const response: unknown = await prepare.mutateAsync({ csvContent });
      if (!owned(version)) return;
      const checked = readPreview(response, actorId);
      if (!checked) {
        setError(
          "The matching summary could not be verified. Nothing has been imported. Check file again."
        );
        return;
      }
      previewRef.current = checked;
      setPreview(checked);
    } catch {
      if (owned(version))
        setError(
          "We could not check this CSV. Your file is still selected; nothing has been imported. Check file again."
        );
    } finally {
      if (owned(version)) setOperation(null);
    }
  }
  function selectFile(file: File | undefined) {
    if (!file || busyRef.current || prepare.isPending || apply.isPending)
      return;
    const version = ++generation.current;
    clearPreview();
    setResult(null);
    setError(null);
    setRefreshNotice(null);
    const next = { file, csvContent: null };
    draftRef.current = next;
    setDraft(next);
    if (!/\.csv$/i.test(file.name)) {
      setError("Choose a .csv file returned by PTS.");
      return;
    }
    if (
      !Number.isSafeInteger(file.size) ||
      file.size < 1 ||
      file.size > MAX_BYTES
    ) {
      setError("Choose a non-empty CSV file no larger than 2 MiB.");
      return;
    }
    // One selection leads to exactly one prepare; matching is server-owned.
    void checkFile(next, version);
  }
  function recheck() {
    const source = draftRef.current;
    if (
      !source ||
      busyRef.current ||
      prepare.isPending ||
      apply.isPending ||
      !/\.csv$/i.test(source.file.name) ||
      source.file.size < 1 ||
      source.file.size > MAX_BYTES
    )
      return;
    const version = ++generation.current;
    clearPreview();
    setResult(null);
    setError(null);
    setRefreshNotice(null);
    void checkFile(source, version);
  }
  async function importReferences() {
    const source = draftRef.current;
    const checked = previewRef.current;
    if (
      busyRef.current ||
      prepare.isPending ||
      apply.isPending ||
      !source?.csvContent ||
      !checked ||
      checked.readyCount < 1
    )
      return;
    const version = generation.current;
    // Synchronous latch protects even two clicks before React updates isPending.
    setOperation("apply");
    setError(null);
    setRefreshNotice(null);
    try {
      const response: unknown = await apply.mutateAsync({
        csvContent: source.csvContent,
        expectedPreviewHash: checked.previewHash,
      });
      if (!owned(version)) return;
      clearPreview();
      const completed = readResult(response, actorId, checked);
      if (!completed) {
        setError(
          "The import outcome could not be verified. Check the booking references before retrying, then Check file again. Do not assume no changes were made."
        );
        return;
      }
      setResult(completed);
      // A list-refresh failure cannot turn a confirmed import into a failed save.
      void Promise.allSettled([
        Promise.resolve().then(() => utils.bookings.all.invalidate()),
        Promise.resolve().then(() =>
          utils.bookings.ptsExportPendingCount.invalidate()
        ),
      ]).then(outcomes => {
        if (
          owned(version) &&
          outcomes.some(outcome => outcome.status === "rejected")
        ) {
          setRefreshNotice(
            "References were imported, but the booking lists could not refresh. Refresh the pipeline to see the latest references."
          );
        }
      });
    } catch (failure: unknown) {
      if (!owned(version)) return;
      clearPreview();
      setError(
        isConflict(failure)
          ? "Booking references changed since this summary. Nothing was imported by this request. Check file again before importing."
          : "The import outcome is uncertain. Check the booking references before retrying, then Check file again. Do not assume no changes were made."
      );
    } finally {
      if (owned(version)) setOperation(null);
    }
  }
  const changeOpen = (next: boolean) => {
    if (!next && (busyRef.current === "apply" || apply.isPending)) return;
    onOpenChange(next);
  };
  const exceptions =
    (result ?? preview)?.rows.filter(row => row.status === "exception") ?? [];
  const canRecheck =
    !!error &&
    !!draft &&
    /\.csv$/i.test(draft.file.name) &&
    draft.file.size > 0 &&
    draft.file.size <= MAX_BYTES;

  return (
    <Dialog open={open || saving} onOpenChange={changeOpen}>
      <DialogContent
        className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl"
        showCloseButton={!saving}
        onEscapeKeyDown={event => {
          if (busyRef.current === "apply" || apply.isPending)
            event.preventDefault();
        }}
        onInteractOutside={event => {
          if (busyRef.current === "apply" || apply.isPending)
            event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>Import PTS references</DialogTitle>
          <DialogDescription>
            Upload the CSV returned by PTS. We match Payment Reference to your
            Portal booking and add the PTS Reference. No other booking details
            or statuses are changed.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto text-sm text-slate-700">
          <div className="space-y-2">
            <Label htmlFor={inputId}>PTS CSV file</Label>
            <Input
              id={inputId}
              type="file"
              accept=".csv,text/csv"
              disabled={working}
              aria-describedby={`${inputId}-help`}
              onChange={event => selectFile(event.target.files?.[0])}
            />
            <p id={`${inputId}-help`} className="text-xs text-slate-500">
              Maximum 2 MiB and 500 rows. Payment Reference and PTS Reference
              columns are required; other columns are ignored.
            </p>
            {draft && (
              <p className="break-all text-xs text-slate-600">
                Selected file: {draft.file.name}
              </p>
            )}
          </div>
          {busy && (
            <p role="status">
              {busy === "read"
                ? "Reading CSV…"
                : busy === "prepare"
                  ? "Checking references…"
                  : "Importing references… Please keep this dialog open until the outcome is available."}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-slate-800"
            >
              {error}
            </p>
          )}
          {canRecheck && (
            <Button
              type="button"
              variant="outline"
              disabled={working}
              onClick={recheck}
            >
              Check file again
            </Button>
          )}
          {preview && (
            <section
              aria-label="Matching summary"
              className="rounded-lg border border-teal-100 bg-teal-50 p-4"
            >
              <Summary
                ready={preview.readyCount}
                already={preview.alreadySetCount}
                attention={preview.exceptionCount}
              />
              <p className="mt-3 text-xs">
                Only ready matches will be imported. Already-correct references
                and rows needing attention stay unchanged.
              </p>
            </section>
          )}
          {result && (
            <section
              role="status"
              aria-label="Import completed"
              className="rounded-lg border border-teal-200 bg-teal-50 p-4"
            >
              <h3 className="font-semibold text-slate-900">Import completed</h3>
              <p className="mt-1">
                {result.appliedCount} references imported.{" "}
                {result.alreadySetCount} already correct.{" "}
                {result.exceptionCount} need attention.
              </p>
              <p className="mt-2 text-xs">
                Only the imported references were added. Already-correct and
                attention rows were not changed.
              </p>
            </section>
          )}
          {refreshNotice && (
            <p role="status" className="text-xs">
              {refreshNotice}
            </p>
          )}
          {exceptions.length > 0 && (
            <section aria-label="Rows needing attention" className="space-y-2">
              <h3 className="font-semibold text-slate-900">Needs attention</h3>
              <p className="text-xs">
                These rows are not imported. Check the reason and the existing
                booking reference.
              </p>
              <div
                className="max-h-64 overflow-auto rounded-lg border border-slate-200"
                tabIndex={0}
                aria-label="Exception rows table"
              >
                <table className="w-full min-w-[640px] text-left text-xs">
                  <thead className="sticky top-0 bg-slate-100 text-slate-700">
                    <tr>
                      {[
                        "CSV row",
                        "Payment ref",
                        "New PTS ref",
                        "Current reference",
                        "Reason",
                        "Booking",
                      ].map(label => (
                        <th
                          key={label}
                          scope="col"
                          className="px-3 py-2 font-medium"
                        >
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {exceptions.map(row => (
                      <tr
                        key={row.line}
                        className="border-t border-slate-100 bg-white"
                      >
                        <td className="px-3 py-2">{row.line}</td>
                        <td className="max-w-40 break-words px-3 py-2">
                          {row.paymentReference || "—"}
                        </td>
                        <td className="max-w-40 break-words px-3 py-2">
                          {row.ptsReference || "—"}
                        </td>
                        <td className="max-w-40 break-words px-3 py-2">
                          {row.currentPtsRef || "—"}
                        </td>
                        <td className="max-w-64 break-words px-3 py-2">
                          {(row.reason && EXCEPTION_REASONS[row.reason]) ||
                            row.reason}
                        </td>
                        <td className="px-3 py-2">
                          {row.bookingId ? (
                            <a
                              href={`/bookings/${row.bookingId}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-teal-700 underline"
                            >
                              #{row.bookingId}
                            </a>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => changeOpen(false)}
          >
            {result ? "Close" : "Cancel"}
          </Button>
          {!result && (
            <Button
              type="button"
              className="bg-teal-700 text-white hover:bg-teal-800"
              disabled={working || !preview || preview.readyCount < 1}
              onClick={() => {
                void importReferences();
              }}
            >
              Import matched references
              {preview ? ` (${preview.readyCount})` : ""}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Summary({
  ready,
  already,
  attention,
}: {
  ready: number;
  already: number;
  attention: number;
}) {
  return (
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {[
        ["Ready to import", ready],
        ["Already correct", already],
        ["Needs attention", attention],
      ].map(([label, count]) => (
        <div
          key={label}
          className="flex items-center justify-between gap-2 sm:block"
        >
          <dt className="text-xs text-slate-600">{label}</dt>
          <dd className="text-xl font-semibold text-slate-900">{count}</dd>
        </div>
      ))}
    </dl>
  );
}
