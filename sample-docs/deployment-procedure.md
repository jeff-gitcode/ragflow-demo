# Cobalt Ledger — Deployment Procedure

This procedure deploys a new Cobalt Ledger release to production. It applies to
all services in the `cobalt-prod` Kubernetes namespace.

## Prerequisites

1. An approved change record exists for the release.
2. Confirm there is **no active SEV1 or SEV2 incident**; deployments are frozen
   during SEV1 and SEV2 incidents.
3. Verify that the container image digest matches the signed release artifact
   from CI.
4. Confirm the most recent successful PostgreSQL base backup is less than 24
   hours old and WAL archiving is current.
5. Confirm `kubectl config current-context` points at the production cluster.
6. Record the current revision for rollback:

   ```bash
   kubectl -n cobalt-prod rollout history deployment/ledger-api
   ```

## Deployment steps

1. Run the migration job in dry-run mode:

   ```bash
   ./scripts/migrate.sh --dry-run --env prod
   ```

2. Apply database migrations using the expand-contract pattern. Migrations must
   be backward compatible for at least two releases; never drop a column in the
   same release that stops writing it.

3. Run the migration job for real and confirm it exits 0:

   ```bash
   ./scripts/migrate.sh --env prod
   ```

4. Deploy the new image to the canary group (10% of pods):

   ```bash
   kubectl -n cobalt-prod set image deployment/ledger-api ledger-api=$IMAGE
   kubectl -n cobalt-prod rollout status deployment/ledger-api --timeout=5m
   ```

5. Observe the canary for **10 minutes**. Continue only if the 5xx error rate is
   below 1% and p95 latency is below 300 ms. Otherwise roll back.

6. Promote to 100% of replicas and restart the report workers:

   ```bash
   kubectl -n cobalt-prod rollout restart deployment/report-worker
   kubectl -n cobalt-prod rollout status deployment/report-worker --timeout=5m
   ```

7. Run smoke tests:

   ```bash
   curl -f https://api.cobalt-ledger.example/healthz
   curl -f https://api.cobalt-ledger.example/readyz
   ./scripts/smoke.sh --env prod
   ```

8. Confirm the report queue depth is below 100 jobs and no dead-letter messages
   were added in the last 15 minutes.

9. Announce completion in the `#cobalt-releases` channel and attach the change
   record link. Never paste secrets or connection strings into the channel.

## Rollback

If the canary or smoke tests fail:

1. Stop the rollout and undo the deployment:

   ```bash
   kubectl -n cobalt-prod rollout undo deployment/ledger-api
   kubectl -n cobalt-prod rollout status deployment/ledger-api --timeout=5m
   ```

2. If the release included a reporting change, undo `report-worker` as well.
3. Do **not** roll back expand-contract schema migrations in production. Keep
   the new columns in place and revert application code only; destructive
   contract migrations are applied in a later release after verification.
4. Open a rollback record in the change system and notify on-call.
5. Run `./scripts/smoke.sh --env prod` and attach the output to the incident or
   change record.

## Configuration

Runtime configuration is supplied through the `cobalt-config` ConfigMap and the
`cobalt-secrets` Secret. Secret values are never stored in Git. When rotating a
secret, update the Secret object and restart the consuming deployment with
`kubectl rollout restart`.

## Deployment windows

Standard deployments are allowed Monday through Thursday, 09:00–16:00 local
time. Friday deployments require director approval. No production deployment
may start while a SEV1 or SEV2 incident is open.
