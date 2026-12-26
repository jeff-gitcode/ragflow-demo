# Cobalt Ledger — API Guide

Base URL: `https://api.cobalt-ledger.example/v1`

All responses are JSON unless noted. Errors use RFC 7807 `application/problem+json`.

## Authentication

The API uses OAuth 2.0-style JSON Web Tokens (JWT).

1. Call `POST /api/v1/auth/login` with a JSON body containing `email` and
   `password`.
2. The response contains an `access_token` and a `refresh_token`.
3. Send the access token on every request in the `Authorization` header:

   ```http
   Authorization: Bearer <access_token>
   ```

Access tokens are signed with RS256, expire after **15 minutes**, and carry the
subject (`sub`), tenant (`tid`), and granted scopes. Refresh tokens expire after
**7 days** and are rotated on every use through
`POST /api/v1/auth/refresh`. A reused refresh token is rejected with HTTP 401
and all sessions for that user are revoked.

Scopes are:

- `ledger:read` — read accounts and transactions
- `ledger:write` — create and reverse transactions
- `reports:read` — create and download reports

Requests without a token return HTTP 401. Requests with an insufficient scope
return HTTP 403.

## Rate limiting

Each access token may send up to **600 requests per minute**. When the limit is
exceeded the edge-gateway returns HTTP 429 with a `Retry-After` header. Clients
must honor the header and retry after the indicated number of seconds.

## Accounts

### GET `/api/v1/accounts/{account_id}`

Returns the current balance for an account. Requires `ledger:read`.

```json
{
  "account_id": "acct_1042",
  "currency": "USD",
  "balance_cents": 152340,
  "updated_at": "2026-12-20T14:05:11Z"
}
```

### GET `/api/v1/accounts/{account_id}/transactions`

Lists transactions newest first. Query parameters: `limit` (default 50, maximum
200) and `cursor` (opaque pagination token). Requires `ledger:read`.

## Transactions

### POST `/api/v1/transactions`

Creates a balanced transaction between two accounts. Requires `ledger:write`
and an `Idempotency-Key` header. Repeating the same key with the same body
returns the original response; reusing a key with a different body returns
HTTP 409.

Request body:

```json
{
  "from_account": "acct_1042",
  "to_account": "acct_2077",
  "amount_cents": 2500,
  "currency": "USD",
  "reference": "invoice-2026-0042"
}
```

Successful creation returns HTTP 201 with `transaction_id` and `status` set to
`posted`. Validation errors return HTTP 400. An insufficient balance returns
HTTP 422 with problem code `INSUFFICIENT_FUNDS`.

## Reports

### POST `/api/v1/reports`

Requires `reports:read`. Creates an asynchronous report job and returns HTTP
202 with a `report_id` and `status` of `queued`.

```json
{
  "report_id": "rep_7f3a91",
  "status": "queued",
  "created_at": "2026-12-20T14:10:00Z"
}
```

### GET `/api/v1/reports/{report_id}`

Returns the current status: `queued`, `running`, `completed`, or `failed`.
When the status is `completed`, the response includes a `download_url` that
expires after 15 minutes.

## Error format

```json
{
  "type": "https://api.cobalt-ledger.example/problems/insufficient-funds",
  "title": "Insufficient funds",
  "status": 422,
  "detail": "Account acct_1042 has insufficient balance for this transaction.",
  "code": "INSUFFICIENT_FUNDS"
}
```

## Health endpoints

- `GET /healthz` — liveness; returns HTTP 200 when the process is running.
- `GET /readyz` — readiness; returns HTTP 200 only when the database
  connection pool is usable and the circuit breaker is closed.

## Webhooks

Clients can register a webhook URL with the `reports:read` scope. Delivery is
retried up to five times with exponential backoff. Webhook payloads are signed
with the `X-Cobalt-Signature` header using HMAC-SHA256.
