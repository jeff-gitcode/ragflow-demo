# Cobalt Ledger — Incident Response

This document defines incident severity, roles, communication, and follow-up
requirements for Cobalt Ledger.

## Severity levels

- **SEV1** — Customer-facing outage or confirmed data loss affecting transactions
  or authentication. Page the on-call engineer, the engineering manager, and
  the Database Administrator immediately.
- **SEV2** — Degraded service such as elevated error rates, report generation
  delays over 30 minutes, or one availability zone impaired. Page the primary
  on-call.
- **SEV3** — Limited internal impact with a workaround; handle during business
  hours.
- **SEV4** — Cosmetic or informational issue; track in the backlog.

## Roles

The **Incident Commander (IC)** coordinates the response and owns decisions.
The **Operations Lead** runs diagnostics and executes fixes. The **Communications
Lead** posts updates to the status page and stakeholders. One person may hold
multiple roles during a SEV3 or SEV4 event, but SEV1 events require a dedicated
IC.

## Communication requirements

- For SEV1, update the public status page within **30 minutes** of declaration
  and post an executive notification within **1 hour**.
- During an active SEV1 or SEV2, post an update in the incident channel at
  least every **15 minutes**, even if there is no new information.
- Use the `#cobalt-incidents` channel for coordination. Never include
  credentials, tokens, or customer personal data in incident messages.
- Declare an end to the incident only after the service is stable for 30
  minutes and monitoring shows normal error rates.

## Deployment freeze

A deployment freeze applies automatically during **SEV1 and SEV2** incidents.
No production change may be deployed until the incident is resolved and the
Incident Commander explicitly lifts the freeze. Emergency fixes require IC
approval and must still use the canary procedure from the deployment guide.

## Security incidents

If a credential, API key, or signing key is suspected to be exposed:

1. Treat it as SEV1 until proven otherwise.
2. Rotate the affected credential within **1 hour**.
3. Revoke active sessions and invalidate refresh tokens in Redis.
4. Preserve logs and audit records; do not delete evidence.
5. Notify the security lead and legal/compliance within 24 hours if customer
   data may be affected. Never paste the exposed secret into the incident
   channel or ticketing system.

## Postmortem

Every SEV1 and SEV2 incident requires a blameless postmortem within **48
hours** of resolution. The postmortem must include:

- Timeline in UTC with detection, mitigation, and resolution times.
- Customer impact and duration.
- Root cause and contributing factors.
- Action items with an owner and due date; at least one action must prevent
  recurrence.
- Links to relevant dashboards, logs, and change records.

Postmortems are reviewed in the weekly reliability meeting. Action items are
tracked until closed.

## Testing and drills

The team runs a database failover game day every quarter and a restore drill
every six months. Drills must use the staging environment or a disposable
cluster, never the production primary.
