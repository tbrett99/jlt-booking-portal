# Staff call outcomes redesign

Approved by Max Kelly on 11 December 2026. Improve the existing Staff Call Reports page, not a second reporting section.

## Implementation and design

Use the Portal's existing restrained emerald, white and slate styling. Make individual agent call outcomes the primary content: a compact, readable table with agent, staff member, scheduled date/reason, attendance, recorded outcome, internal-notes preview and linked next steps. Group-call participants retain separate records with a shared call identity. Keep a small row of meaningful metrics and filters for date, staff, agent, outcome, attendance, missing reports and follow-up required. Keep technical explanations and secondary booking/attendance breakdowns behind disclosures.

A row opens a read-only, accessible side panel for the selected participant's full internal notes, shared recap, retained call history and linked action details. Closing it preserves the report selection and page. Missing outcomes read "Not recorded"; future/unconfirmed calls are not inferred to have happened. Draft action plans are distinct from assignments and completed work; missing follow-up links are stated explicitly.

Add a dedicated admin-authorized, paginated `staffCalls.outcomes` query using existing call, participant, user and Academy action tables. Preserve the original totals-only `staffCalls.report` API. Calculate whole-selection metrics server-side, not from the current page. Fetch page-linked actions in a bounded batch, never fetch each diary row individually. Fresh authorization is checked before, inside and after the snapshot. Private notes stay restricted server-side to the existing active administrator/super-administrator authority.

## Project structure

- `shared/staff-call-outcomes.ts`: validated filter contract, response types and plain display labels.
- `server/staff-call-outcomes.ts`: read-only authorization, consistent filtered totals, pagination and linked follow-ups.
- `server/staff-calls-router.ts`: new read query only; existing booking/mutation contracts unchanged.
- `client/src/pages/admin/StaffCallReports.tsx` and scoped report components: outcome-first report, filters, metrics, table and side panel.
- Targeted persistent backend/router and rendered UI tests: regression coverage using synthetic data and isolated external effects.

## Preservation

No schema migration, dependency/framework changes, Cal.com changes, booking/scheduling mutations, emails, record writes, payments, login/MFA/session changes, or changes to My Agent View. Preserve the existing unrelated Management HQ working-tree patch exactly. Local Preview remains credential-free and disconnected from live backends. Release the tested change through the existing non-force GitHub channel; do not publish through a new hosting route.

# PTS file income — 11 December 2026

Max confirmed an effective date of **1 January 2027**, then clarified that staff already tell Portal when a file has been claimed in PTS and that **this confirmation date is the date to use**. Add a distinct PTS file-income figure to existing Business Intelligence and Super Admin reporting: **£5 gross and the user-specified £4.17 net per eligible file**, invoiced in the following calendar month. Count files, not remittance batches or repeated CSV rows. No manual monthly count or new save workflow is needed.

Use the immutable system event written by the existing PTS-processing confirmation action, rather than `commissionClaims.claimedAt` (agent submission), mutable `paidAt` (later overwritten by remittance processing), or remittance upload dates. Each Portal booking has at most one commission claim; group its canonical PTS-confirmation events to the earliest date across retained history before filtering by reporting period. A repeated confirmation or reimport must not create another file fee or move its earning month. An original confirmation before January 2027 remains ineligible even if repeated after the start date. Current cancellation/payment status does not erase an already confirmed claim or invent a fee reversal.

Show selected-month and direct year-to-date net income with the following calendar month's gross amount **to invoice**. Neither means an invoice has already been sent or cash received. Explicit successful empty reads mean zero recorded eligible files; failed or over-limit reads are unavailable. Future periods are not started. Preserve the existing recorded-income figures, comparisons and targets; show an additional clearly labelled combined JLT-income total only where both sources are available. Never infer a weekly fee from a monthly count.

## Implementation and project structure

Use the current compact emerald/slate reporting style and a small automatic PTS income panel inside the existing pages. Business Intelligence reuses its mounted, verified parent's auth observer so the additional panel cannot restart current-access checks. Actor-owned requests remove private figures on account/period changes, session lock, refresh and error, and ignore stale responses. Existing active Super Admin authority controls reads; the reviewed read-only bot can view this aggregate but gains no mutation permissions.

- `shared/pts-file-income.ts`: strict reporting contract, London periods, exact 500/417-pence arithmetic and safe combined totals.
- `server/pts-file-income.ts`: one bounded, guarded, read-only selector of canonical PTS-confirmation evidence; lifetime deduplication before month filtering; aggregate-only results without notes or agent details.
- `server/management-hq-portal-router.ts`: narrow read procedure on the existing independent Portal-finance path, without Orbit or import-worker dependencies.
- `client/src/components/management-hq/portal-first/PtsFileIncomePanel.tsx` and `PtsFileIncome.tsx`: reusable compact display and actor-owned RPC wrapper for Business Intelligence and Super Admin income views.

Keep the exact unrelated Management HQ two-file patch, prior Staff Call Reports/My Agent View fixes, all manual 2026 figures, schema, dependencies, workers, schedules, booking, login/MFA and payment/commission workflows unchanged. No new record writes, invoices or notifications. Tests use synthetic isolated data only; release through the usual non-force GitHub channel, without Railway browser access or a new hosting route.

# Commission Due prechecks — 11 December 2026

Build the approved scoped batch API and compact precheck indicators in the existing Commission Due page. Grok's ordinary account remains read-only. Ready means ready for staff review; no precheck creates or approves a claim, requests a top-up, changes VAT/booking fields or sends an email. Staff may correct a result; bot updates cannot overwrite staff-owned checks.

Reuse the existing generic dataset table under a separate `commission-precheck-v1` namespace, with a current row per booking, immutable revision audit rows and a separate hashed bot-key record. No database migration or new operational booking fields. Only a fresh active human Super Admin can create/rotate the dedicated key; display the raw key once inside Portal. The key authenticates only precheck metadata reads and bounded precheck batch writes, never the existing external API or general tRPC mutations.

A metadata read supplies current booking references, an opaque relevant-source token and expected precheck revision. Writes require both so late/old results cannot overwrite newer checks or a changed file. Record submitted checked time separately from server receipt time and derive checked-by from the authenticated actor, not free text. PTS evidence is supplied by Grok or attested by staff; Ready requires a recent PTS observation. Preserve checks but show Stale and include them under Unchecked when relevant booking/Orbit/retained PTS evidence changes or the observation expires. Portal cannot independently detect PTS-only changes it has not received; the UI states that limit.

Use existing slate/emerald styling: small status pill, action note, UK timestamp and filter counts. Staff edits use a compact per-row editor with explicit save, revision conflict/reload and staff ownership; a reset to Unchecked returns the file to bot review. Existing selection, contract holds, margin checks, VAT review and Mark Claimable/Auto-Claim actions stay unchanged.

Structure: shared strict DTOs; a bounded transactional namespace store and source-token reader; dedicated HTTP routes plus human-authorized precheck RPCs; compact reusable precheck controls integrated into CommissionDue.tsx. Synthetic offline route/store/DOM tests cover permissions, malformed input, stale writes, duplicate replay, staff ownership and no financial side effects. Preserve the exact parked HQ patch and all prior releases; release through the existing GitHub channel only.

# Staff-only ad-hoc calendar booking

Reuse the existing BookCall people/type/reason/review flow and operation ledger. Add an optional one-to-one manual-time mode for human administrators, leaving SlotPicker and agent self-service untouched. Use the existing emerald/slate styling with an amber overlap warning, explicit confirmation and no decorative assets. Manual time is clearly labelled with its timezone; reject invalid/DST-gap times rather than silently moving them.

Shared staff-call inputs define a strict optional adHoc {overrideBusy:boolean} booking field plus a bounded interval check DTO. A protected staffCalls.checkAdHoc read validates fresh admin/host/agent authority, existing provider readiness/availability, local unresolved reservations and approved leave. The final booking rechecks authority and leave inside the serialized transaction and immediately before provider dispatch. Approved leave blocks the call, not an overridable warning. The only Cal.com create payload extension is allowConflicts:true for a confirmed administrator override; no update/cancel of existing events and no skipBookingLimits/allowBookingOutOfBounds. Keep uncertainty/reconciliation/idempotency in the existing immutable operation ledger and derive override history server-side. No schema migration.

Structure: shared/staff-calls.ts for strict request/response contracts; server/staff-calls-service.ts for read/booking authority and approved-leave checks; server/staff-calls-provider.ts for the conditional create flag; staff-calls-router.ts for protected interval-check read; existing BookCall.tsx plus a compact manual-time component; targeted synthetic service/provider/schema/DOM regressions. Frontend actor/route/lock/input ownership clears stale checks, and changes invalidate the explicit confirmation. Existing normal booking/reschedule/cancel/group/self-service semantics stay unchanged.

# Team leave visibility

Extend the existing staff holiday workspace rather than creating a separate leave system. Add an inline emerald/slate “Who’s off” panel beneath request dates, and the same panel alongside one selected pending approval request. Show approved leave with colleague names, approved dates and overlaps; show existing legacy calendar holidays in a separately labelled list, never as approved requests. Unlinked entries use their existing holiday title as a calendar label, without parsing or guessing staff identity. Keep private request/decision notes, event descriptions, pending requests, emails and notification details out of the team read. Explain confirmed empty results separately from unavailable or truncated results. This is decision context, not an automatic approval rule or minimum-staffing calculation.

Add a dedicated strict `staffHolidays.teamAvailability` query for inclusive `from`/`to` dates up to 366 days. Use existing fresh internal-staff authorization before and after bounded transactional reads of approved requests and legacy calendar holidays joined to names. Each source uses a 201-row lookahead and returns at most 200 approved rows or 200 legacy occurrences. Conservatively select recurring holidays so a final occurrence extending past its recurrence end is not missed. Use the shared calendar expander and Europe/London date windows/formatting; an optional incompleteness callback leaves existing calendar results unchanged. Report truncation for either source, occurrence overflow, the existing 500-iteration limit or a null-ended series beyond the existing three-year horizon. Return actor/date/check-time ownership, minimal name/date/calendar-label identifiers and the truncation flag; the client requires both source arrays before showing an empty result. Do not broaden `calendar`, own history, ordinary agent/business-staff permissions or the read-only bot allowlist. Existing mutations, emails, Max-only decisions and approved-calendar projection remain unchanged.

Use a reusable `TeamLeaveAvailability` component with owned direct reads, bounded timeout, exact actor/date validation, clear loading/error/refresh states and no stale display after account/date/route/session-lock changes. Approval cards share a single selected context so listing 25 requests does not produce 25 extra reads. Preserve drafts and decision notes; no new schema, dependencies, decorative assets or production test writes.

# Staff calendar administration and discovery isolation

Extend the same staff-call workspace with an inline Calendar settings screen using the existing slate/emerald design. Fresh human Super Admins choose an eligible staff account, verified Cal.com account/event IDs, replacement API key and public/link-only/staff-only mode. Never expose saved credentials. Keep optional call profiles intact when editing a different setting. Fresh host/admin share-link reads replace guessed host-ID URLs; the agent flow still books through Portal and derives attendee identity server-side.

Use a separate versioned `staff-calendar-settings-v1` namespace in the existing generic dataset table, with AES-GCM encrypted API keys derived under a dedicated purpose from the existing signing secret, strict registry validation and transaction/revision guards. Merge saved host overrides with untouched environment-configured hosts; never migrate or rewrite Matt’s credentials on page opening. Request-scoped AsyncLocalStorage supplies one coherent registry snapshot to the existing provider without changing process.env or leaking cross-request configuration. Recheck the binding at provider dispatch. Missing/malformed saved settings are unavailable, not permission to fall back to a broader or stale registry.

Public hosts appear to eligible signed-in agents. Link-only hosts require a host/version-bound unpredictable booking token for new slot reads and bookings; rotating a link invalidates new access while ownership checks retain existing-call management. Staff-only hosts do not grant agent self-booking. The raw token stays out of durable operation/history payloads; client ownership keys include link/host scope and discard late responses.

Extract the existing recruitment Cal.com handler into a testable module. A strict positive discovery event-type allowlist (compatible exact `jlt-discovery` slug by default) and explicit exclusion of Portal staff-call metadata run before any recruitment side effect. Preserve canonical booking identity, guard stale cancellations and avoid duplicate confirmation processing. Native Cal.com workflows remain provider configuration, not implicitly changed by this Portal classifier. No new scheduler, schema, dependency, financial mutation or authentication change.

# Per-host configurable appointment catalogue

Extend the existing encrypted registry with an optional authoritative appointmentTypes catalogue (1–12 entries), each with a stable bounded legacy or custom_ key, label, optional short description, exact duration and Cal.com event ID. Old environment/saved host configurations retain their existing structure and behavior. Catalogue-only new hosts need no fake support/development/Orbit profile; validate all event IDs, duration, ownership and discovery separation before save. Legacy keys retain their original fixed duration; arbitrary lengths use new stable custom keys. No keys/credentials are exposed in booking choices.

Use one shared schema for keys and catalogue definitions. Provider projection exposes only public labels/durations, resolves targets by host plus exact key, validates authenticated responses and webhook metadata against the same definition, and denies missing/other-host profiles. The service uses the configured duration at each existing interval guard and stores a server-derived presentation snapshot on new catalogue bookings, never browser-supplied labels or provider credentials. Existing immutable payloads remain readable. Identity/duration removals remain blocked while the host has live or unresolved calls; label-only updates do not remap provider identities.

Calendar settings uses an editable list of types rather than four fixed categories, with retained legacy keys and an explicit four-type Kirsty draft preset (no guessed event IDs). Booking cards, reviews, ad-hoc timing, slot filters and rescheduling use the selected host's catalogue; old clients/fixtures without the optional catalogue retain the current Matt defaults. Existing emerald/slate styling and inline screen are reused. New persistent synthetic store/provider/service/DOM regressions cover four types, cross-host isolation and unchanged old calls.
