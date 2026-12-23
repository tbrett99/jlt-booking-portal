import { useId } from "react";
import {
  agreementFeeScheduleSchema,
  AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE,
  AGREEMENT_FEE_SCHEDULE_VAT_NOTICE,
  formatAgreementFee,
  type AgreementFeeSchedule,
} from "@shared/agreement-fee-schedule";

/** Validate server data without replacing missing historical evidence with today's fees. */
export function readAgreementFeeSchedule(
  value: unknown
): AgreementFeeSchedule | null {
  const result = agreementFeeScheduleSchema.safeParse(value);
  return result.success ? result.data : null;
}

export function isCurrentAgreementFeeSchedule(
  schedule: AgreementFeeSchedule | null | undefined
): schedule is AgreementFeeSchedule {
  // Server review responses select the applicable immutable version for this agreement.
  // A managed version can legitimately differ from today for a signup already underway.
  return (
    !!schedule &&
    agreementFeeScheduleSchema.safeParse(schedule).success &&
    schedule.version !== "membership-fees-2026-12-22-v1" &&
    /^membership-fees-\d[A-Za-z0-9._-]*$/.test(schedule.version)
  );
}

/** Read-only contract disclosure; never a payment quote or a pricing control. */
export function FeeSchedule({
  schedule,
}: {
  schedule?: AgreementFeeSchedule | null;
}) {
  const headingId = useId();
  const noticeId = useId();
  const validated = readAgreementFeeSchedule(schedule);
  if (!validated)
    return (
      <section
        aria-labelledby={headingId}
        className="min-w-0 max-w-full rounded-lg border bg-[#D9EFEC]/20 p-3 space-y-2"
      >
        <h3 id={headingId} className="text-sm font-semibold">
          Membership fee schedule
        </h3>
        <p role="alert" className="text-sm">
          The membership fee schedule is unavailable. Signing is disabled;
          please reload to review the current fees or contact JLT Group if this
          continues.
        </p>
      </section>
    );
  const [solo, duo, trio] = validated.prices;
  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 max-w-full rounded-lg border bg-[#D9EFEC]/20 p-3 space-y-2"
    >
      <h3 id={headingId} className="text-sm font-semibold">
        Membership fee schedule
      </h3>
      <p id={noticeId} className="text-xs">
        {AGREEMENT_FEE_SCHEDULE_VAT_NOTICE}
      </p>
      <div
        role="region"
        aria-label="Membership fee table"
        tabIndex={0}
        className="min-w-0 max-w-full overflow-x-auto rounded border bg-white"
      >
        <table aria-describedby={noticeId} className="w-full text-left text-xs">
          <caption className="sr-only">
            Standard membership fees in GBP, including VAT
          </caption>
          <thead className="bg-[#D9EFEC]/40">
            <tr>
              <th scope="col" className="p-2">
                Membership
              </th>
              <th scope="col" className="p-2">
                Joining fee
                <br />
                (one-off)
              </th>
              <th scope="col" className="p-2">
                Business Class
                <br />
                (monthly)
              </th>
              <th scope="col" className="p-2">
                First Class
                <br />
                (monthly)
              </th>
            </tr>
          </thead>
          <tbody>
            {validated.prices.map(row => (
              <tr key={row.membershipType} className="border-t">
                <th scope="row" className="p-2 capitalize">
                  {row.membershipType}
                </th>
                <td className="p-2 whitespace-nowrap">
                  {formatAgreementFee(row.joiningFeePence)}
                </td>
                <td className="p-2 whitespace-nowrap">
                  {formatAgreementFee(row.businessClassMonthlyPence)}
                </td>
                <td className="p-2 whitespace-nowrap">
                  {formatAgreementFee(row.firstClassMonthlyPence)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs leading-relaxed">
        Team extras compared with Solo: Duo +
        {formatAgreementFee(duo.joiningFeePence - solo.joiningFeePence)} joining
        and +
        {formatAgreementFee(
          duo.businessClassMonthlyPence - solo.businessClassMonthlyPence
        )}{" "}
        monthly; Trio +
        {formatAgreementFee(trio.joiningFeePence - solo.joiningFeePence)}{" "}
        joining and +
        {formatAgreementFee(
          trio.businessClassMonthlyPence - solo.businessClassMonthlyPence
        )}{" "}
        monthly. These extras are already included in the totals above, not
        additional charges.
      </p>
      {(duo.businessClassMonthlyPence - solo.businessClassMonthlyPence !==
        duo.firstClassMonthlyPence - solo.firstClassMonthlyPence ||
        trio.businessClassMonthlyPence - solo.businessClassMonthlyPence !==
          trio.firstClassMonthlyPence - solo.firstClassMonthlyPence) && (
        <p className="text-xs leading-relaxed">
          The monthly extras above are for Business Class. First Class monthly
          extras compared with Solo: Duo +
          {formatAgreementFee(
            duo.firstClassMonthlyPence - solo.firstClassMonthlyPence
          )}
          ; Trio +
          {formatAgreementFee(
            trio.firstClassMonthlyPence - solo.firstClassMonthlyPence
          )}
          . These are included in the First Class totals, not additional
          charges.
        </p>
      )}
      <p className="text-xs leading-relaxed">
        {AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE}
      </p>
      <p className="break-all text-xs text-muted-foreground">
        Fee schedule version: {validated.version}
      </p>
      {!isCurrentAgreementFeeSchedule(validated) && (
        <p role="alert" className="text-sm">
          This fee schedule is no longer current. Signing is disabled; please
          reload and review the current document and fees before trying again
          manually.
        </p>
      )}
    </section>
  );
}
