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
