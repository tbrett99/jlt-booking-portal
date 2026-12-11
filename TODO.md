# Staff call outcomes

- [x] Improve the existing Staff Call Reports page, not a separate reporting section. Show a readable list of agent, staff member, date/reason, attendance, actual recorded outcome, internal-notes preview and linked next-step title/deadline/progress.
- [x] Keep group-call participant outcomes separate and identifiable as belonging to the same call. Missing outcomes say "Not recorded"; never infer attendance or completion from elapsed scheduled time. Missing links say "No linked follow-up". Draft follow-ups are visibly distinct from assigned/completed work.
- [x] Add whole-selection metrics and date, staff, agent, outcome and attendance filters plus quick Follow-up required, Missing reports and No-shows views. Do not calculate totals from the current page. Keep the list paginated with bounded batched reads, without per-row detail requests.
- [x] Open one selected row in an accessible read-only side panel showing full private notes, shared recap, call history and linked action details; closing preserves filters and page. Keep technical explanations and secondary charts/breakdowns out of the primary reading flow.
- [x] Restrict all private report data server-side to existing active admin/super-admin authority, with fresh checks before/inside/after the read. Preserve the original aggregate report endpoint and existing participant privacy.
- [x] Preserve all calendar/booking workflows, Cal.com configuration, login/MFA/session settings, financial data, schema, dependencies, My Agent View and the exact unrelated Management HQ patch. Use no live data writes or test emails.

Validation and release evidence is recorded outside the repository under `/home/ubuntu/portal-call-outcomes-20261211*`. Only the intended tested change is released through the existing non-force GitHub channel.
