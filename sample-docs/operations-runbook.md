# Cobalt Ledger — Operations Runbook

This runbook covers routine operations and failure handling for Cobalt Ledger
in production.

## Alert routing

Alerts from Prometheus are routed through Alertmanager to PagerDuty. The
primary on-call engineer acknowledges **SEV1 alerts within 5 minutes** and
**SEV2 alerts within 15 minutes**. If an alert is not acknowledged, it escalates
to the secondary on-call after 10 minutes.

## Database primary unavailable

Alert name: `LedgerPrimaryDown`. This fires when `pg_isready` fails for 60
seconds or replication to the standby stops.

Recovery procedure:

1. Acknowledge the alert and open an incident channel. For a confirmed SEV1,
   page the Database Administrator.
2. Check cluster membership and replication state:

   ```bash
   patronictl -c /etc/patroni/cobalt.yml list
   ```

3. Confirm whether the primary is down or merely unreachable from one subnet.
   Use the **replica's** SQL connection to verify the standby is healthy and
   that replication lag is below 5 seconds.
4. If the primary has been unavailable for **more than 60 seconds**, trigger a
   controlled failover to the synchronous standby:

   ```bash
   patronictl -c /etc/patroni/cobalt.yml failover --candidate cobalt-db-2 --force
   ```

5. Verify the new primary is writable:

   ```sql
   SELECT pg_is_in_recovery();
   ```

   The result must be `f`.

6. Restart ledger-api pods so the circuit breaker and connection pool reset:

   ```bash
   kubectl -n cobalt-prod rollout restart deployment/ledger-api
   kubectl -n cobalt-prod rollout status deployment/ledger-api --timeout=5m
   ```

7. Run the smoke transaction script and confirm `GET /readyz` returns HTTP 200.
8. If failover fails or the standby is also unavailable, escalate to the DBA
   on-call immediately. Do not attempt destructive recovery without DBA
   approval.

The RTO for database failover is **30 minutes**; RPO is **5 minutes** because
the standby is synchronous and WAL is archived continuously.

## Point-in-time restore (data corruption)

If corruption is confirmed, stop writes by scaling ledger-api to zero, notify
the incident commander, and restore a base backup plus WAL to a new instance
using the PITR procedure. Never overwrite the only copy of the primary volume.
The DBA must approve any restore that loses more than 5 minutes of writes.

## Circuit breaker behavior

ledger-api opens its circuit breaker after 5 consecutive database failures and
returns HTTP 503 with `Retry-After: 30`. The breaker closes automatically after
three successful health probes. Do not raise the failure threshold during an
incident without the incident commander's approval.

## Report queue backlog

If `cobalt_reports_queue_depth` stays above 500 for 10 minutes:

1. Check report-worker pod status and recent logs.
2. Confirm NATS JetStream has no paused consumers.
3. Scale report-worker to six replicas:

   ```bash
   kubectl -n cobalt-prod scale deployment/report-worker --replicas=6
   ```

4. Inspect dead-letter messages. Re-drive failed jobs only after confirming the
   failure cause; jobs are idempotent by report ID.
5. Scale back to three replicas after the queue drains below 100.

## Redis unavailable

Redis loss does not lose ledger data but invalidates sessions. Restart the Redis
StatefulSet, confirm the health endpoint, and expect users to re-authenticate.
Refresh tokens created before the outage may be rejected; this is expected.

## Certificate rotation

TLS certificates are issued for 90 days and renew automatically at 30 days
remaining. If auto-renewal fails, page the platform on-call and replace the
certificate in the ingress secret; never commit private keys to Git.

## Escalation

- Primary on-call: first responder for all alerts.
- Secondary on-call: escalation after 10 minutes without acknowledgement.
- Database Administrator: database failover and restore approvals.
- Incident commander: declared by the on-call manager for SEV1 incidents.
