import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import type {
  CampaignDetail,
  CampaignImportPreview,
} from "@shared/academy-campaigns";
import {
  buttonClass,
  CSV_TEMPLATE_URL,
  ErrorNotice,
  inputClass,
  MAX_CSV_BYTES,
  TaskNotice,
  useCampaignTask,
} from "./CampaignUI";

export function CampaignCsvImport({
  campaign,
  onImported,
  onBusyChange,
  onImportingChange,
  disabled = false,
}: {
  campaign: CampaignDetail;
  onImported: () => void;
  onBusyChange?: (busy: boolean) => void;
  onImportingChange?: (busy: boolean) => void;
  disabled?: boolean;
}) {
  const previewMutation = trpc.academyCampaigns.previewImport.useMutation({
    retry: false,
  });
  const importMutation = trpc.academyCampaigns.importCsv.useMutation({
    retry: false,
  });
  const task = useCampaignTask();
  const revision = useRef(0);
  const alive = useRef(false);
  const currentCampaign = useRef(campaign);
  currentCampaign.current = campaign;
  const [file, setFile] = useState<{
    name: string;
    csvText: string;
    revision: number;
  } | null>(null);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    result: CampaignImportPreview;
    revision: number;
    campaignId: number;
  } | null>(null);
  const importing = importMutation.isPending;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      revision.current++;
    };
  }, []);
  useEffect(() => {
    onBusyChange?.(task.busy || reading);
    return () => onBusyChange?.(false);
  }, [task.busy, reading, onBusyChange]);

  useEffect(() => {
    onImportingChange?.(importing);
    return () => onImportingChange?.(false);
  }, [importing, onImportingChange]);
  useEffect(() => {
    revision.current++;
    setFile(null);
    setPreview(null);
    setFileError(null);
    setReading(false);
    task.clear();
  }, [campaign.id, campaign.status]);
  useEffect(() => {
    if (!disabled) return;
    revision.current++;
    setFile(null);
    setPreview(null);
    setReading(false);
  }, [disabled]);

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    const version = ++revision.current;
    setFile(null);
    setPreview(null);
    setFileError(null);
    task.clear();
    setReading(false);
    if (!selected) return;
    if (!/\.csv$/i.test(selected.name)) {
      setFileError("Choose a CSV file (.csv).");
      return;
    }
    if (selected.size > MAX_CSV_BYTES) {
      setFileError("CSV files must be 2 MiB or smaller.");
      return;
    }
    setReading(true);
    try {
      const csvText = await selected.text();
      if (!alive.current || revision.current !== version) return;
      if (new TextEncoder().encode(csvText).byteLength > MAX_CSV_BYTES) {
        setFileError("CSV files must be 2 MiB or smaller.");
        return;
      }
      setFile({ name: selected.name, csvText, revision: version });
    } catch {
      if (alive.current && revision.current === version)
        setFileError("This file could not be read. Choose the file again.");
    } finally {
      if (alive.current && revision.current === version) setReading(false);
    }
  }
  function valid(version: number, campaignId: number) {
    return (
      revision.current === version &&
      currentCampaign.current.id === campaignId &&
      currentCampaign.current.status === "draft"
    );
  }
  function previewFile() {
    if (
      !file ||
      disabled ||
      campaign.status !== "draft" ||
      task.busy ||
      reading
    )
      return;
    const snapshot = file,
      campaignId = campaign.id;
    setPreview(null);
    void task.run(
      () =>
        previewMutation.mutateAsync({ campaignId, csvText: snapshot.csvText }),
      result => {
        setPreview({ result, revision: snapshot.revision, campaignId });
      },
      () => valid(snapshot.revision, campaignId)
    );
  }
  const canImport =
    !!file &&
    !!preview &&
    preview.result.canImport &&
    preview.result.errors.length === 0 &&
    preview.revision === file.revision &&
    preview.campaignId === campaign.id &&
    campaign.status === "draft" &&
    !disabled;
  function importFile() {
    if (!canImport || !file || task.busy || reading) return;
    const snapshot = file,
      campaignId = campaign.id;
    // Consume this preview immediately: never offer a blind repeat after an uncertain response.
    setPreview(null);
    void task.run(
      () =>
        importMutation.mutateAsync({ campaignId, csvText: snapshot.csvText }),
      result => {
        task.setMessage(
          `Import confirmed: ${result.created} actions created, ${result.skipped} skipped. Nothing was published and no agents were enrolled or awarded points.`
        );
        onImported();
      },
      () => valid(snapshot.revision, campaignId)
    );
  }
  return (
    <section
      aria-label="Import campaign actions"
      className="min-w-0 space-y-4 rounded-xl border bg-secondary/40 p-4"
    >
      <div>
        <h3 className="text-lg font-bold">Import draft actions</h3>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">
          Preview your CSV first, then import the reviewed file. Import does not
          publish, automatically enrol anyone, or award points. Dates use
          YYYY-MM-DD.
        </p>
      </div>
      <a
        href={CSV_TEMPLATE_URL}
        download="academy-campaign-actions-template.csv"
        className="inline-block max-w-full break-words text-sm font-semibold text-primary underline"
      >
        Download CSV template
      </a>
      <div>
        <label
          htmlFor={`campaign-csv-${campaign.id}`}
          className="text-sm font-medium"
        >
          CSV file (maximum 2 MiB)
        </label>
        <input
          id={`campaign-csv-${campaign.id}`}
          type="file"
          accept=".csv,text/csv"
          className={inputClass}
          disabled={disabled || importing || campaign.status !== "draft"}
          onChange={event => void readFile(event)}
        />
      </div>
      <ErrorNotice message={fileError} />
      <TaskNotice task={task} />
      {reading && (
        <p role="status" className="text-sm">
          Reading file…
        </p>
      )}
      {file && (
        <p className="break-words text-sm">Selected file: {file.name}</p>
      )}
      <Button
        type="button"
        className={buttonClass}
        variant="outline"
        disabled={
          !file ||
          reading ||
          task.busy ||
          disabled ||
          campaign.status !== "draft"
        }
        onClick={previewFile}
      >
        {previewMutation.isPending ? "Previewing…" : "Preview CSV"}
      </Button>
      {preview && (
        <div aria-label="CSV preview" className="min-w-0 space-y-3">
          <p className="text-sm font-semibold">
            {preview.result.newCount} new · {preview.result.skippedCount}{" "}
            skipped
          </p>
          {preview.result.errors.length > 0 && (
            <div role="alert">
              <h4 className="font-semibold">Fix these CSV errors</h4>
              <ul className="list-inside list-disc text-sm">
                {preview.result.errors.map((error, index) => (
                  <li key={index} className="break-words">
                    {error}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.result.rows.length === 0 ? (
            <p className="text-sm">No CSV rows to import.</p>
          ) : (
            <ol className="min-w-0 space-y-2">
              {preview.result.rows.map(row => {
                // Accept the backend's rich duplicate/error fields and the agreed minimal preview DTO.
                const compatible = row as typeof row & {
                  status?: "new" | "skipped";
                  duplicateStatus?: string;
                  errors?: string[];
                };
                return (
                  <li
                    key={row.rowNumber}
                    className="min-w-0 rounded-lg border bg-background p-3 text-sm"
                  >
                    <p className="break-words font-semibold">
                      Row {row.rowNumber}: {row.actionCode} · {row.title}
                    </p>
                    <p className="mt-1">
                      {compatible.status ?? compatible.duplicateStatus} ·
                      Release {row.releaseDate} · Due {row.dueDate}
                    </p>
                    <p className="mt-1">
                      {row.momentumPoints} points ·{" "}
                      {row.awardOn === "staff_approval"
                        ? "Staff approval"
                        : "Completion"}
                    </p>
                    {compatible.errors?.map((error, index) => (
                      <p
                        key={index}
                        className="mt-1 break-words text-destructive"
                      >
                        {error}
                      </p>
                    ))}
                  </li>
                );
              })}
            </ol>
          )}
          {!preview.result.canImport && (
            <p className="text-sm text-muted-foreground">
              This preview cannot be imported. Correct the file and preview it
              again.
            </p>
          )}
          <Button
            type="button"
            className={buttonClass}
            disabled={!canImport || task.busy || reading}
            onClick={importFile}
          >
            Confirm import
          </Button>
        </div>
      )}
      {importing && (
        <p role="status" className="text-sm">
          Importing… Please wait for the server response.
        </p>
      )}
    </section>
  );
}
