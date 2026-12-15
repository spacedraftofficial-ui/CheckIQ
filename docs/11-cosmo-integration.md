# 11 — COSMO HR Integration

The contract between CheckIQ and COSMO HR (<https://thecosmo.org>). COSMO's
side (the "Send for BGV" button, the webhook receiver, the CheckIQ cases list)
is built from this document. This is future-work item **F1** in
`01-product-requirements.md`.

> Version: `v1`. Every path below is under `/api/integrations/v1`.

## 1. Who owns what

| | Master | The other side |
|---|---|---|
| Candidate ID (`CIQ-YYYY-NNNNNN`) and Case ID (`BGV-YYYY-NNNNNN`) | **CheckIQ** allocates them, in its own order | COSMO stores them; it never chooses one |
| Verification: status, checks, score, threshold, critical flags, decision | **CheckIQ** | COSMO reads them (events, API) |
| Hiring: rounds, offers, rejection, withdrawal | **COSMO** | CheckIQ only hears "close the case" |

The sync is two-way:

- **CheckIQ → COSMO**: a signed webhook for every case change, including cases
  started inside CheckIQ (candidate self-signup, or HR creating a case in
  CheckIQ). COSMO also pulls changed cases every few hours as a safety net
  (§5.2).
- **COSMO → CheckIQ**: `POST /cases` ("Send for BGV") and
  `POST /cases/:caseId/close` (candidate rejected or withdrew).

## 2. Switching it on

Everything is behind one switch, **off by default**. While it is off the
`/api/integrations/v1/*` routes answer `404`, no integration table is written,
no events are queued and the delivery worker does not start. The existing
candidate and HR flows are unchanged either way.

| Variable | Default | Meaning |
|---|---|---|
| `COSMO_INTEGRATION_ENABLED` | `false` | Master switch. |
| `PUBLIC_APP_URL` | request host | Public address of CheckIQ (e.g. `https://checkiq.org`), used in invite and report links. Set it in production. |
| `INTEGRATION_RATE_LIMIT_PER_MINUTE` | `120` | Requests per minute per integration key. |
| `INTEGRATION_WORKER_INTERVAL_SECONDS` | `15` | How often due webhook events are sent. |
| `INTEGRATION_INVITE_TTL_HOURS` | `168` | How long a candidate's set-password link works. |

Then, as a **Super Administrator**, open **Settings → COSMO HR integration**:

1. **Create key** — the key is shown once. Give it to COSMO.
2. **Webhook URL** — COSMO's receiver, e.g. `https://thecosmo.org/api/checkiq/webhook`.
3. **Create secret** — the signing secret (`whsec_…`) is shown once. Give it to COSMO.

Nothing is sent until both the URL and a secret exist; events wait in the
outbox meanwhile and are sent once they are set.

## 3. Authentication

```
Authorization: Bearer ciqk_<43 random characters>
```

- Keys are service keys, separate from user sign-in. A key works only on
  `/api/integrations/v1/*`; a user's access token is refused there.
- CheckIQ stores only a SHA-256 hash of the key. The Settings page shows the
  first 12 characters so a key can be recognised.
- **Rotate** issues a new key and the old one stops working immediately.
  **Revoke** stops a key permanently.
- A missing, unknown, malformed or revoked key gets the same answer:
  `401 UNAUTHENTICATED`. The audit trail records which it was
  (`INTEGRATION_AUTH_FAILED`).
- Every authenticated call is audited (`INTEGRATION_API_CALL`: client, method,
  path, status).
- Rate limit: `INTEGRATION_RATE_LIMIT_PER_MINUTE` per key → `429 RATE_LIMITED`
  with the standard `RateLimit` and `RateLimit-Policy` headers. Retry after the window.

## 4. Conventions

Success: `{ "data": … }`. Error:

```json
{
  "error": {
    "code": "CONFLICT",
    "message": "Human-readable explanation.",
    "details": { },
    "requestId": "5a3c…"
  }
}
```

| HTTP | `code` | When |
|---|---|---|
| 401 | `UNAUTHENTICATED` | Bad or missing key; invalid/expired report link |
| 404 | `NOT_FOUND` | Unknown Case ID; or the integration is switched off |
| 409 | `CONFLICT` | One-open-case rule; email belongs to a staff/disabled account |
| 422 | `VALIDATION_ERROR` | Body or query failed validation (`details` lists fields) |
| 429 | `RATE_LIMITED` | Too many requests for this key |
| 500 | `INTERNAL_ERROR` | Unexpected; safe to retry `POST /cases` (it is idempotent) |

- **Case ID** (`case_id`) is the case number, e.g. `BGV-2026-000123`. Paths
  take it as `:caseId`.
- **Candidate ID** (`candidate_id`) e.g. `CIQ-2026-000042`. Candidates who
  signed up themselves may have an ID they typed in at signup (any
  `[A-Za-z0-9._-]{3,64}`); treat it as an opaque string.
- **`external_ref`** is COSMO's application id: 1–128 characters of
  `A–Z a–z 0–9 . _ : / -`. One `external_ref` ↔ at most one case, forever.
- Timestamps are ISO-8601 UTC (`2026-12-15T10:20:30.123Z`).
- `version` is a per-case integer that increases by one with every event
  (§6). Ignore anything with a `version` lower than or equal to what you have
  already stored for that case.

## 5. Endpoints

### 5.0 The case object

Returned by every read endpoint and carried by every event.

```jsonc
{
  "case_id": "BGV-2026-000123",
  "candidate_id": "CIQ-2026-000042",
  "external_ref": "app-8812",          // null when the case was started in CheckIQ and not yet linked
  "source": "cosmo",                   // "cosmo" | "checkiq": where the case was started
  "status": "VERIFICATION_IN_PROGRESS",// §7
  "version": 4,
  "score": 96.5,                       // null until a score exists; 0–100
  "threshold": 95,                     // null until a score exists; the threshold that score was judged against
  "decision": null,                    // "APPROVED" | "BELOW_THRESHOLD" | null (§7.2)
  "critical_flags": [                  // checks that found a discrepancy or were rejected
    { "check": "EMPLOYMENT", "label": "Employment history", "status": "DISCREPANCY_FOUND" }
  ],
  "candidate": { "full_name": "Asha Menon", "email": "asha@example.com", "mobile": "+919812345678" },
  "company": "Spacedraft",
  "department": "Engineering",
  "position": "Site Engineer",
  "closed_reason": null,               // "candidate_rejected" | "candidate_withdrawn" when COSMO closed it
  "created_at": "2026-12-15T10:20:30.123Z",
  "updated_at": "2026-12-16T08:00:00.000Z"
}
```

`critical_flags[].status` is `DISCREPANCY_FOUND` or `REJECTED`. Check remarks
and documents are never sent to COSMO.

### 5.1 `POST /cases` — Send for BGV

```jsonc
{
  "external_ref": "app-8812",                 // required, COSMO application id
  "candidate": {
    "full_name": "Asha Menon",                // required, 2–160
    "email": "asha@example.com",              // required; the matching key
    "mobile": "+919812345678"                 // required, +digits, 7–20
  },
  "company": "Spacedraft",                    // required, 1–160 (§9)
  "department": "Engineering",                // optional
  "position": "Site Engineer",                // optional
  "package_id": null                          // optional UUID; default = the active standard package
}
```

What CheckIQ does, in one transaction:

1. **Same `external_ref` seen before** → returns that case, `200`,
   `"created": false`. Nothing is created and no email is sent. Retries and
   double-clicks are safe, including concurrent ones.
2. **Find the candidate by email** (case-insensitive).
   - **Not found** → creates a candidate account with the **next Candidate ID**
     (`CIQ-<year>-<6 digits>`), creates the case in **`BGV_INVITED`**, and
     emails the candidate their Candidate ID, the Case ID and a **one-time
     set-password link** (`<PUBLIC_APP_URL>/accept-invite?token=…`, valid
     `INTEGRATION_INVITE_TTL_HOURS`). When they set a password the case moves to
     `DOCUMENT_UPLOAD_IN_PROGRESS` (a `case.status_changed` event).
   - **Found, account already active** → reuses the candidate and Candidate ID;
     the case starts in `DOCUMENT_UPLOAD_IN_PROGRESS` and the email tells them
     to sign in with their existing password (no set-password link).
   - **Found, invited earlier but never activated** → reuses them; the case
     starts in `BGV_INVITED` and a fresh set-password link is sent (older links
     stop working).
   - **The email belongs to a staff, disabled or deleted account** → `409`.
3. **One open case per candidate per package** (unchanged CheckIQ rule). If the
   candidate already has an open case for the package:
   - not linked to any COSMO application (they signed up, or HR created it in
     CheckIQ) → CheckIQ **links it** to this `external_ref` and returns it:
     `200`, `"created": false, "linked_existing": true`;
   - already linked to a different `external_ref` → `409 CONFLICT` with
     `details: { "case_id": "BGV-…", "external_ref": "<the other ref>" }`.

Open statuses: `DRAFT`, `BGV_INVITED`, `REGISTRATION_PENDING`,
`DOCUMENT_UPLOAD_IN_PROGRESS`, `SUBMITTED`, `VERIFICATION_IN_PROGRESS`,
`CLARIFICATION_REQUIRED`, `VERIFICATION_COMPLETED`, `BGV_SCORE_GENERATED`,
`BGV_REVIEW_REQUIRED`.

Responses:

```jsonc
// 201 Created — a new case
{ "data": { "candidate_id": "CIQ-2026-000042", "case_id": "BGV-2026-000123",
            "status": "BGV_INVITED", "version": 1,
            "created": true, "invite_email_sent": true } }

// 200 OK — replay of the same external_ref, or an existing open case linked
{ "data": { "candidate_id": "CIQ-2026-000042", "case_id": "BGV-2026-000123",
            "status": "DOCUMENT_UPLOAD_IN_PROGRESS", "version": 3,
            "created": false, "linked_existing": true } }
```

`invite_email_sent` is `false` when email delivery is disabled or failed; the
case is created regardless. A new case also produces a `case.created` event.

### 5.2 `GET /cases?updated_since=&cursor=&limit=` — changed cases

The safety-net pull. Returns every case (whatever its source) whose
`updated_at` is at or after `updated_since`, **oldest change first**.

| Query | |
|---|---|
| `updated_since` | ISO-8601 with offset, optional. Omit to page through all cases. Compared to the second. |
| `cursor` | Opaque; the `next_cursor` of the previous page. Keep `updated_since` the same while paging. |
| `limit` | 1–100, default 50. |

```jsonc
{ "data": [ /* case objects, §5.0 */ ], "next_cursor": "eyJ0Ijoi…" }   // null on the last page
```

Recommended use: every few hours, call with `updated_since` = the time you
started your last successful sweep minus a few minutes, follow `next_cursor`
to the end, and upsert each case by `case_id` using `version` (a pulled case
with an equal version is already up to date). Cases that existed before the
integration was switched on have `version: 0` until they next change.

### 5.3 `GET /cases/:caseId`

`200` → `{ "data": <case object> }`. `404` for an unknown Case ID.

### 5.4 `POST /cases/:caseId/close`

```jsonc
{ "reason": "candidate_rejected",   // or "candidate_withdrawn"
  "note": "Failed final round" }     // optional, ≤1000
```

Closes the case from any open stage (status `CLOSED`, `closed_reason` set).
Nothing is deleted: status history, checks, documents and the audit trail are
kept. Produces a `case.closed` event. Closing an already closed case returns
`200` with the case unchanged (no event). `200` → `{ "data": <case object> }`.

### 5.5 `POST /cases/:caseId/report-link`

```jsonc
// 200
{ "data": { "url": "https://checkiq.org/api/integrations/v1/report-view?token=eyJ…",
            "expires_at": "2026-12-15T10:30:30.000Z" } }
```

A signed link to a read-only HTML report, valid **10 minutes**. Open it in the
browser for the HR user; request a new one each time (do not store it). The
page shows the case and Candidate IDs, candidate name, company, position,
package, score, eligibility, approver and each check's status and outcome.
**Documents and check remarks are never included**, and no document can be
reached through the link. An expired or altered link gets `401`. Each issue
and each view is audited. Revoking the key that issued a link disables it.

## 6. Events (CheckIQ → COSMO)

### 6.1 Types

| `event_type` | Sent when |
|---|---|
| `case.created` | **Every** new case: from COSMO (`source: "cosmo"`), candidate self-signup and HR creating a case in CheckIQ (`source: "checkiq"`, `external_ref: null`). |
| `case.status_changed` | Any status change not covered by the two below (e.g. `BGV_INVITED → DOCUMENT_UPLOAD_IN_PROGRESS`, `SUBMITTED`, `CLARIFICATION_REQUIRED`, `BGV_REVIEW_REQUIRED`). |
| `case.score_generated` | A score is generated or manually adjusted. |
| `case.decision` | The case reaches `BGV_APPROVED`, `ELIGIBLE_FOR_FINAL_INTERVIEW` or `BELOW_BGV_ELIGIBILITY_THRESHOLD`. |
| `case.closed` | The case reaches `CLOSED` (by CheckIQ staff or by COSMO). |

Each status change produces exactly one event. Score generation produces
`case.score_generated` followed by the status change(s) it causes.

### 6.2 Body

The case object (§5.0) plus three fields:

```jsonc
{
  "event_id": "8b0f7a52-0d7e-4c53-9f7e-3c1f2b9d2a11",  // UUID; unique; use it to de-duplicate
  "event_type": "case.decision",
  "occurred_at": "2026-12-16T08:00:00.000Z",
  "case_id": "BGV-2026-000123",
  "candidate_id": "CIQ-2026-000042",
  "external_ref": "app-8812",
  "source": "cosmo",
  "status": "BGV_APPROVED",
  "version": 7,
  "score": 96.5,
  "threshold": 95,
  "decision": "APPROVED",
  "critical_flags": [],
  "candidate": { "full_name": "Asha Menon", "email": "asha@example.com", "mobile": "+919812345678" },
  "company": "Spacedraft", "department": "Engineering", "position": "Site Engineer",
  "closed_reason": null,
  "created_at": "2026-12-15T10:20:30.123Z",
  "updated_at": "2026-12-16T08:00:00.000Z"
}
```

Every event carries the full current snapshot, so COSMO can upsert from any
single event. Candidate name, email and mobile are on every event so a case
started in CheckIQ can be matched to a COSMO candidate (§8).

### 6.3 HTTP request

```
POST <webhook URL>
Content-Type: application/json
User-Agent: CheckIQ-Webhooks/1
X-CheckIQ-Event-Id: <event_id>
X-CheckIQ-Event-Type: <event_type>
X-CheckIQ-Timestamp: 1797760800
X-CheckIQ-Signature: v1=5f2c…e9
```

**Any 2xx response means delivered.** Anything else, a timeout (10 s) or a
network error is a failed attempt.

### 6.4 Signature

```
signature = hex( HMAC-SHA256( secret, X-CheckIQ-Timestamp + "." + rawBody ) )
```

- `rawBody` is the exact bytes of the request body. Verify **before** parsing
  JSON; do not re-serialise.
- `X-CheckIQ-Timestamp` is Unix seconds at send time (a retry is re-signed
  with a new timestamp).
- The header is `v1=<hex>`. **During a secret rotation** it carries two
  signatures, comma-separated: `v1=<with new secret>, v1=<with previous secret>`.
  Accept the request if **any** `v1` value matches a secret you hold.
- Reject if no signature matches, or if the timestamp is more than 5 minutes
  from your clock (replay protection). Answer `401`; CheckIQ will retry.

Reference verifier (Node.js):

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyCheckIQ(rawBody, headers, secrets /* [current, previous?] */) {
  const timestamp = headers["x-checkiq-timestamp"];
  const header = headers["x-checkiq-signature"] ?? "";
  if (!timestamp || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const given = header.split(",").map((part) => part.trim())
    .filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
  return secrets.filter(Boolean).some((secret) => {
    const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
    return given.some((sig) => sig.length === expected.length &&
      timingSafeEqual(Buffer.from(sig), Buffer.from(expected)));
  });
}
```

Rotation: Super Admin clicks **Rotate secret** (CheckIQ now signs with both),
COSMO adds the new secret, then Super Admin clicks **Retire previous secret**.

### 6.5 Delivery guarantees

- Events are written to a **transactional outbox** in the same database
  transaction as the change, so a committed change always has its event and a
  rolled-back one never does.
- An in-process worker sends due events every
  `INTEGRATION_WORKER_INTERVAL_SECONDS`. Rows are claimed before sending, so an
  event is never sent twice at the same time, even by two processes.
- **Retries**: after a failed attempt the event is retried after **1 minute,
  5 minutes, 15 minutes, 1 hour and 6 hours** (six attempts in all). After the
  sixth failure it is **dead-lettered**: listed under Settings → COSMO HR
  integration → Event deliveries → Failed, where a Super Administrator can
  **Resend** it (attempts start again).
- **At-least-once**: the same `event_id` can arrive more than once (e.g. COSMO
  answered 2xx too late). De-duplicate on `event_id`.
- **Order is not guaranteed** (a retried event can arrive after a later one).
  Apply an event only if its `version` is greater than the stored one.

## 7. Statuses

### 7.1 Case statuses

| `status` | Meaning for COSMO |
|---|---|
| `BGV_INVITED` | Created from COSMO; the candidate has not set a password yet |
| `REGISTRATION_PENDING` | Reserved; not produced by this integration today |
| `DRAFT` | Reserved; not produced today |
| `DOCUMENT_UPLOAD_IN_PROGRESS` | The candidate is filling in their profile and uploading documents |
| `SUBMITTED` | The candidate submitted; verification not started |
| `VERIFICATION_IN_PROGRESS` | Checks are being verified |
| `CLARIFICATION_REQUIRED` | Waiting for the candidate to clarify something |
| `VERIFICATION_COMPLETED` | All mandatory checks are resolved; score pending |
| `BGV_SCORE_GENERATED` | Score generated; approval pending |
| `BGV_REVIEW_REQUIRED` | With a reviewer (below threshold, discrepancy, or requested) |
| `BELOW_BGV_ELIGIBILITY_THRESHOLD` | Reviewed and confirmed below the threshold |
| `BGV_APPROVED` | **Approved** |
| `ELIGIBLE_FOR_FINAL_INTERVIEW` | **Approved** and cleared to progress |
| `CLOSED` | Terminal. See `closed_reason` and `decision` |

### 7.2 `decision`

| `decision` | When |
|---|---|
| `"APPROVED"` | status is `BGV_APPROVED` or `ELIGIBLE_FOR_FINAL_INTERVIEW`, or the case was closed after reaching one of them |
| `"BELOW_THRESHOLD"` | status is `BELOW_BGV_ELIGIBILITY_THRESHOLD`, or the case was closed after it |
| `null` | No decision yet (a return for more work clears an earlier one) |

**COSMO's gate:** allow the final round and the offer only when
`decision === "APPROVED"`. Approval follows CheckIQ's existing rules: the
configured threshold (95 by default) and the second-approver (maker-checker)
rule. Neither changes for COSMO.

## 8. Matching cases started in CheckIQ ("Unlinked")

A case started in CheckIQ arrives as `case.created` with `source: "checkiq"`
and `external_ref: null`. COSMO should show it as **Unlinked** and try to
match it to a COSMO candidate by email (then mobile, then name).

To link it, HR clicks **Send for BGV** for that COSMO application as usual:
`POST /cases` with the candidate's email finds the open case and links it
(`"linked_existing": true`), and from then on every event for that case
carries the `external_ref`.

## 9. Company names

`company` is free text up to 160 characters, stored as sent, with one alias
table applied first (system config `integration.cosmo.company_aliases`, JSON).
Default: `{"Woodify": "Woodify Homes"}`. So COSMO's companies are stored as
**Spacedraft**, **Woodify Homes** (also from "Woodify"), **Asguard Homes** and
**Uthra Media**. Alias matching ignores case.

## 10. Data handled

- Sent to COSMO: IDs, status, score, threshold, decision, the
  `critical_flags` check names and statuses, the candidate's name, email and
  mobile, company/department/position.
- Never sent: documents, check remarks, identity numbers (PAN, passport, …),
  addresses, education/employment details.
- Stored for COSMO: the key hash, the webhook URL, the signing secrets
  (encrypted at rest with the PII key), the case link (`external_ref`) and the
  outbox (event bodies as above).

## 11. Schema (migration `0011_cosmo_integration`, additive only)

| Table | Purpose |
|---|---|
| `integration_clients` | Service keys (name, prefix, SHA-256 hash, revoked/rotated/last-used times) |
| `integration_settings` | One row `cosmo`: webhook URL, current and previous signing secret (encrypted) |
| `integration_case_links` | `case_id` ↔ `external_ref` (unique), `source`, `sync_version`, close reason |
| `integration_outbox` | Events: payload, `PENDING`/`DELIVERED`/`DEAD`, attempts, next attempt, last error |
| `candidate_invites` | One-time set-password tokens (SHA-256 only), expiry, used time |

No existing table or column changes.

## 12. Candidate set-password endpoint (used by the email link)

`POST /api/auth/accept-invite` `{ token, password, confirmPassword }` →
`200 { data: { accepted: true, email, candidateId } }`. The token is single
use; a used, expired or replaced token gets `401`. It sets the password,
marks the email verified, signs out any other session and moves the
candidate's invited case(s) to `DOCUMENT_UPLOAD_IN_PROGRESS`. The web page is
`/accept-invite?token=…`.

## 13. Testing locally

With `EMAIL_ENABLED=false`, invite emails are not sent; outside production the
test suite reads them from an in-memory mailbox (the link is never logged,
because it is a credential). `apps/api/tests/cosmo-integration.test.ts` covers
key auth, idempotent create, candidate reuse and linking, the invite, the
delta list, close, report-link expiry, `case.created` from every creation path,
signatures (including rotation), retry and dead-letter.
