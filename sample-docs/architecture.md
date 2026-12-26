# Cobalt Ledger — System Architecture

Cobalt Ledger is an internal finance platform that stores account balances and
double-entry transactions for all business units. This document describes the
production architecture, data flow, and reliability targets.

## Components

- **edge-gateway** — TLS termination, request routing, and rate limiting.
  Runs three stateless replicas behind the load balancer. Enforces a limit of
  600 requests per minute per access token and returns HTTP 429 with a
  `Retry-After` header when the limit is exceeded.
- **auth-service** — Issues and validates JWT access tokens and refresh tokens.
  Stores refresh-token and revocation records in Redis. Runs three stateless
  replicas.
- **ledger-api** — Owns business logic for accounts, transactions, and report
  requests. Talks to the PostgreSQL primary. Runs at least two replicas.
- **report-worker** — Consumes report jobs from NATS JetStream and writes CSV
  and PDF artifacts to object storage. Runs three replicas and is idempotent
  per report ID.
- **notification-service** — Sends email and webhook notifications when report
  jobs complete or fail.

## Data stores

- **PostgreSQL 16** — Primary system of record with one synchronous standby.
  Nightly base backups plus continuous WAL archiving provide point-in-time
  recovery (PITR). Recovery point objective (RPO) is 5 minutes; recovery time
  objective (RTO) is 30 minutes.
- **Redis 7** — Refresh-token state, token revocation list, and short-lived
  caches. Losing Redis does not lose ledger data; users must re-authenticate.
- **NATS JetStream** — Durable queue for report jobs. Subject prefix is
  `reports.requested`.
- **Object storage** — S3-compatible bucket `cobalt-reports` for generated
  report artifacts. Artifacts are retained for 90 days.

## Data flow

1. A client sends `POST /api/v1/transactions` to the edge-gateway.
2. The edge-gateway applies TLS termination and rate limiting, then forwards
   the request to auth-service for JWT validation.
3. auth-service checks the signature, expiry, and revocation state, then
   returns the caller identity and scopes to the gateway.
4. The gateway forwards authorized requests to ledger-api.
5. ledger-api writes the debit and credit entries in one PostgreSQL
   transaction, then publishes a `transaction.posted` event.
6. For reports, ledger-api inserts a queued report row and publishes a job to
   the NATS subject `reports.requested`. report-worker consumes the job,
   streams query results from the read connection, writes the artifact to
   object storage, and marks the report `completed` or `failed`.

Reads for account lookups use the primary by default. Reports may use the
synchronous standby only when replication lag is below five seconds.

## Failure domains and timeouts

- The edge-gateway is stateless; an unhealthy replica is removed by the load
  balancer after three failed health checks.
- Gateway upstream timeout is 2 seconds. ledger-api database pool size is 20
  connections per replica with a 5-second acquisition timeout.
- ledger-api opens a circuit breaker after 5 consecutive database failures and
  returns HTTP 503 with `Retry-After: 30` while the breaker is open.
- report-worker jobs have a 15-minute timeout and are retried up to three
  times with exponential backoff before being marked `failed`.
- A report download URL expires after 15 minutes.

## Data retention

- Transaction records are retained for 7 years.
- Audit logs are retained for 1 year.
- Generated report artifacts are retained for 90 days.
- Backups are copied to a secondary region daily.

## Environments

Dev, staging, and production run the same container images with different
configuration. Production runs in the `cobalt-prod` Kubernetes namespace with
three availability zones. Staging runs in `cobalt-staging` and receives a 10%
traffic shadow copy of production events for load testing.
