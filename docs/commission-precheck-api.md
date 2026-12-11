# Grok commission precheck API

Prechecks help staff prioritise Commission Due files. **Ready means ready for staff review, not approved or claimed.** This API cannot change bookings, claims, VAT, payments or top-up requests, and cannot send emails.

## Connect

1. As a human Super Admin, open **Commission Due → Bot connection** and create the dedicated key.
2. Copy it into Grok's secure credential storage. Portal shows the full key once. Do not paste it into chat, notes or API URLs.
3. Send it as the `X-API-Key` header. Grok's existing Portal account remains read-only. Rotating the key invalidates the previous one.

Base URL: `https://portal.thejltgroup.co.uk/api/commission-due/precheck`

## Read the current check metadata first

Use Grok's existing read-only queue access to identify Commission Due booking IDs. This key does not grant general Portal or claim access.

```http
GET /api/commission-due/precheck?booking_ids=5374754,5374755
X-API-Key: <dedicated-precheck-key>
```

The response contains `asOf` and `rows`. Each row has `bookingId`, `sourceFingerprint`, current `revision`, booking references, `orbitRevision`, the prior check and its current display status. It does not return booking costs, VAT or claim records.

Fetch this metadata **before** checking the files. Compare against the Orbit revision shown. Keep each row's `sourceFingerprint` and `revision` for the write.

## Submit a batch

```http
POST /api/commission-due/precheck
X-API-Key: <dedicated-precheck-key>
Content-Type: application/json
```

```json
{
  "results": [
    {
      "booking_id": 5374754,
      "precheck_status": "top_up_required",
      "precheck_note": "Example only: confirm the remittance deficit before requesting a top-up.",
      "precheck_pts_summary": "Example only: PTS comparison reviewed",
      "precheck_checked_at": "2026-12-11T14:00:00.000Z",
      "precheck_pts_observed_at": "2026-12-11T13:59:00.000Z",
      "source_token": "<sourceFingerprint returned by the metadata read>",
      "expected_revision": 0
    }
  ]
}
```

Replace the example timestamps, references and values with the actual check. `expected_revision` must be the current row's `revision`. `source_token` must be its exact 64-character token.

Allowed statuses: `ready`, `top_up_required`, `hold`, `unchecked`. Notes and optional PTS summaries are plain single-line text, up to 240 characters each. Use UTC ISO timestamps. Portal records receipt time and sets the author to **JLT Grok Bot** itself; do not submit `precheck_checked_by` or other extra fields.

A check must be within the previous 24 hours. Ready requires `precheck_pts_observed_at`, showing when Grok actually observed the PTS evidence. That time cannot be after the check time. Incomplete evidence should produce Hold, not Ready. PTS is the source of truth; Orbit is the comparison guide.

Send at most **100 results per batch** and keep the JSON body below **64 KiB**. Do not send duplicate booking IDs. Use batches of up to 100 for metadata reads too; the read endpoint's absolute maximum is 2,000 IDs. Keep requests below 60 per minute.

## Conflicts and stale checks

- A changed source token or precheck revision produces HTTP 409. Reload metadata and recheck the file; do not merely replace the token and resubmit old findings.
- A staff-owned correction also produces HTTP 409. Staff must reset it to Unchecked before Grok can update it.
- Exact successful retries do not create another revision. Do not invent a newer timestamp just to bypass a conflict.
- HTTP 400 means invalid input; 401 means missing, invalid or rotated key; 404 means the file is no longer in Commission Due; 429 means slow down; 503 means unavailable, not a successful check.

Portal preserves the old note but displays **Stale** if known relevant booking, Orbit or retained PTS evidence changes, or the observation expires. Stale files appear under Unchecked. Portal cannot detect PTS-only changes it has not received; staff must still review current PTS before claiming.
