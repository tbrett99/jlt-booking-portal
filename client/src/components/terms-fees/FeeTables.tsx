import type { AgreementFeeSchedule } from "@shared/agreement-fee-schedule";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import {
  decimalPounds,
  displayDate,
  feeColumns,
  londonDate,
  membershipLabel,
  type FeesOverview,
} from "./model";

export function pounds(pence: number) {
  const [whole, fraction] = decimalPounds(pence).split(".");
  return `£${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}
export function FeeTable({
  schedule,
  caption,
}: {
  schedule: AgreementFeeSchedule;
  caption: string;
}) {
  return (
    <Table>
      <caption className="sr-only">
        {caption} — all fees include VAT, in GBP
      </caption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Membership</TableHead>
          {feeColumns.map(column => (
            <TableHead scope="col" key={column.key}>
              {column.label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {schedule.prices.map(row => (
          <TableRow key={row.membershipType}>
            <TableHead scope="row">
              {membershipLabel(row.membershipType)}
            </TableHead>
            {feeColumns.map(column => (
              <TableCell key={column.key}>{pounds(row[column.key])}</TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
export function FeePreviewTable({
  current,
  prices,
}: {
  current: AgreementFeeSchedule;
  prices: AgreementFeeSchedule["prices"];
}) {
  return (
    <Table>
      <caption className="sr-only">
        All nine fees: current and proposed amounts, VAT included
      </caption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Fee</TableHead>
          <TableHead scope="col">Current</TableHead>
          <TableHead scope="col">Proposed</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {prices.flatMap((row, index) =>
          feeColumns.map(column => (
            <TableRow key={`${row.membershipType}-${column.key}`}>
              <TableHead scope="row">
                {membershipLabel(row.membershipType)} — {column.label}
              </TableHead>
              <TableCell>{pounds(current.prices[index][column.key])}</TableCell>
              <TableCell>
                {pounds(row[column.key])}
                {row[column.key] === current.prices[index][column.key] && (
                  <span className="ml-2 text-xs text-muted-foreground">
                    Unchanged
                  </span>
                )}
              </TableCell>
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  );
}
export function FeeHistory({ fees }: { fees: FeesOverview }) {
  const today = londonDate();
  const ordered = [...fees.publications].sort((a, b) =>
    a.effectiveFrom.localeCompare(b.effectiveFrom)
  );
  const next = ordered.find(
    row => londonDate(new Date(row.effectiveFrom)) > today
  );
  const current = [...ordered]
    .reverse()
    .find(row => londonDate(new Date(row.effectiveFrom)) <= today);
  return (
    <section
      className="portal-panel space-y-4 p-4 sm:p-6"
      aria-labelledby="fee-history-title"
    >
      <h2 id="fee-history-title" className="text-lg font-semibold">
        Fee version history
      </h2>
      <p className="text-sm text-muted-foreground">
        Published schedules are retained. Future schedules apply on their London
        effective date; existing signups and agreements keep their saved fees.
      </p>
      {!ordered.length ? (
        <p className="text-sm">
          No fee publications are recorded in this overview. The current
          schedule is shown above.
        </p>
      ) : (
        <div className="space-y-4">
          {[...ordered].reverse().map(row => {
            const status =
              row === next
                ? "Next scheduled"
                : londonDate(new Date(row.effectiveFrom)) > today
                  ? "Scheduled later"
                  : row === current
                    ? "In effect"
                    : "Prior publication";
            return (
              <article
                key={`${row.schedule.version}:${row.effectiveFrom}`}
                className="rounded-xl border border-border p-4 space-y-3"
                aria-label={`${row.schedule.version} — ${status}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold break-all">
                    {row.schedule.version}
                  </h3>
                  <Badge variant="secondary">{status}</Badge>
                </div>
                <p className="text-sm">
                  Effective {displayDate(row.effectiveFrom)} (Europe/London).
                  Published {displayDate(row.publishedAt)} by administrator #
                  {row.publishedById}.
                </p>
                <p className="text-sm whitespace-pre-wrap break-words">
                  Reason: {row.reason}
                </p>
                <FeeTable
                  schedule={row.schedule}
                  caption={`${row.schedule.version} fees`}
                />
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
