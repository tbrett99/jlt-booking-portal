# Staff call outcomes

- [x] Improve the existing Staff Call Reports page, not a separate reporting section. Show a readable list of agent, staff member, date/reason, attendance, actual recorded outcome, internal-notes preview and linked next-step title/deadline/progress.
- [x] Keep group-call participant outcomes separate and identifiable as belonging to the same call. Missing outcomes say "Not recorded"; never infer attendance or completion from elapsed scheduled time. Missing links say "No linked follow-up". Draft follow-ups are visibly distinct from assigned/completed work.
- [x] Add whole-selection metrics and date, staff, agent, outcome and attendance filters plus quick Follow-up required, Missing reports and No-shows views. Do not calculate totals from the current page. Keep the list paginated with bounded batched reads, without per-row detail requests.
- [x] Open one selected row in an accessible read-only side panel showing full private notes, shared recap, call history and linked action details; closing preserves filters and page. Keep technical explanations and secondary charts/breakdowns out of the primary reading flow.
- [x] Restrict all private report data server-side to existing active admin/super-admin authority, with fresh checks before/inside/after the read. Preserve the original aggregate report endpoint and existing participant privacy.
- [x] Preserve all calendar/booking workflows, Cal.com configuration, login/MFA/session settings, financial data, schema, dependencies, My Agent View and the exact unrelated Management HQ patch. Use no live data writes or test emails.

Validation and release evidence is recorded outside the repository under `/home/ubuntu/portal-call-outcomes-20261211*`. Only the intended tested change is released through the existing non-force GitHub channel.

# PTS file income

- [x] Add a separate PTS file-income figure to the existing Business Intelligence and Super Admin reports, using an effective date of 1 January 2027, £5 gross and the user-specified £4.17 net per eligible file. Preserve existing GoCardless and retained-commission calculations.
- [x] Use the date staff tell Portal the file has been claimed in PTS. Use its original retained PTS-confirmation event, not agent submission, remittance upload date or a later overwritten payment-run date. Count each Portal claim file once across all retained history before filtering by month; reimports or repeated confirmations must not create another fee or move the original earning month. Do not add a manual monthly count/editor.
- [x] Show selected-month and direct year-to-date PTS net income, plus the gross amount to invoice in the following calendar month including December-to-January year rollover. Label recorded claim confirmations and amounts earned/to invoice, not received cash. Keep future periods not started and original pre-2027 claims ineligible. Successful empty reads are zero; failed, malformed or over-limit reads are unavailable.
- [x] Show a clearly labelled additional JLT-income total including the new net PTS component only where both original recorded income and PTS income are available. Preserve the original recorded-income figure and its existing comparisons/targets. Never add a monthly fee count to a weekly income total.
- [x] Use bounded aggregate-only read procedures with fresh active Super Admin authority. Preserve reviewed read-only bot access without adding mutation permissions. Remove private figures on actor/period changes, session lock, refresh and error, and reject stale results.
- [x] Preserve the exact unrelated Management HQ patch, manual 2026 figures, schema/dependencies, workers/schedules, booking/payment/commission workflows, login/MFA and prior reports/My Agent View. Use isolated synthetic tests, no production data writes/invoices/emails, and the usual GitHub release channel only.

# Commission Due prechecks

- [x] Add Ready, Top up required, Hold and Unchecked prechecks, a short action note, optional PTS summary, checked time in UK time and server-derived checked-by on the existing Commission Due rows. Add All/Ready/Top up required/Hold/Unchecked filters with counts; Stale belongs to Unchecked.
- [x] Provide a dedicated scoped batch API key that can read precheck metadata and write only those annotations. Keep Grok's Portal account read-only. Reject arbitrary booking/claim/approval/VAT fields, oversized batches and non-Commission Due files. A fresh human Super Admin can create/rotate the key and see it once in Portal.
- [x] Require the current source token and expected precheck revision. Reject old results, duplicate IDs and conflicting writes; safely recognize exact retries. Record server receipt separately from the supplied check time, derive the author and keep immutable revision history. Bot updates never overwrite staff-owned corrections; staff can reset a file to Unchecked.
- [x] Preserve old checks but show Stale when known relevant booking/Orbit/PTS evidence changes or the PTS observation expires. Ready requires recent PTS evidence. State that unreceived PTS-only changes cannot be detected. Do not turn missing or failed reads into Ready.
- [x] Give human staff a compact per-row editor, explicit save and conflict/reload behavior. Hide editing from the read-only bot. Never let prechecks trigger Mark Claimable, Auto-Claim, top-up requests, VAT changes, payment actions or emails; preserve all existing commission safeguards.
- [x] Keep data in a separate namespace of the existing generic dataset table, without a migration or booking-table edits. Preserve prior releases and the exact parked HQ patch. Use synthetic offline tests, no production data writes or test messages, and the usual non-force GitHub channel.

# Staff-only ad-hoc calls

- [x] On the existing staff call booking flow, admins and super admins can choose an agent, existing call type and manual future date/time. Preserve the current configured call durations and agent-linked reporting/meeting links. No separate calendar or duplicate call system.
- [x] Check the chosen interval before booking. A blocked interval requires an explicit busy warning and “Book anyway” confirmation tied to the exact host, agent, type and time. Any change clears verification/confirmation. Normal free-slot booking stays the default.
- [x] The override creates an overlapping call only; never cancel, move, delete or edit the pre-existing calendar appointment. Preserve pending-operation identity/reconciliation and never automatically resend an uncertain booking.
- [x] Only fresh active human admins and super admins may use ad-hoc booking/override. Agent self-booking and non-admin staff remain free-slot only; read-only Grok cannot invoke booking mutations. Approved Portal leave remains protected, including leave approved after the initial check.
- [x] Keep the existing Cal.com connection and account configuration; request only its supported busy-conflict override, not blanket booking-limit or scheduling-window bypasses. Provider rejection stays an error; never report success without a verified provider booking. Keep login, MFA, commission/payment workflows, schema/dependencies, prior prechecks and the exact parked HQ patch unchanged. Use offline synthetic tests and the usual non-force GitHub release channel, with no real test bookings/emails or Railway browser login.

# Team leave visibility

- [x] Show who already has approved leave during the chosen inclusive dates directly in the existing request form, with names, dates and a clear overlap summary. Keep private notes and unapproved requests private.
- [x] Give Max the same context alongside a selected pending request before approving or declining, without opening a separate calendar. Load one selected approval overlap view at a time rather than a request per card.
- [x] Restrict the new minimal team read to freshly verified internal staff/admin authority; exclude ordinary agents and business-staff delegates. Keep existing calendar/own-history permissions and Max-only approval unchanged. Match the existing maximum 366-day request range and show incomplete/failed reads explicitly, never as nobody away.
- [x] Reuse existing approved request records and date-only semantics, with bounded reads, exact actor/date ownership, refresh and stale-result protection. Changes to dates/account/route/lock remove old context. No migration, automatic decisions, leave balances, email changes or scheduling changes.
- [x] Preserve the ad-hoc booking release, leave-protected calls, finance/prechecks/login/MFA/dependencies and the exact parked HQ patch. Test offline without real leave requests, approvals, bookings or emails; release through the usual non-force GitHub channel.
