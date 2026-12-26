#!/usr/bin/env bash
# Verify the RAGFlow v1.1.0 POC stack is up and healthy.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_DIR="$ROOT/infra/ragflow/docker"
API_URL="${RAGFLOW_API_URL:-http://localhost:8080}"
ADMIN_URL="${RAGFLOW_ADMIN_URL:-http://localhost:9381}"

fail=0
echo "== containers =="
docker ps --format '{{.Names}}|{{.Status}}' | tee /tmp/ragflow-health-ps.txt
for svc in es01 mysql minio kvrocks nats; do
  if grep -Eq "^[^|]*${svc}[^|]*\|.*\(healthy\)" /tmp/ragflow-health-ps.txt; then
    echo "PASS healthy: ${svc}"
  else
    echo "FAIL not healthy: ${svc}"
    fail=1
  fi
done
if grep -Eq "^[^|]*ragflow-cpu[^|]*\|.*Up " /tmp/ragflow-health-ps.txt; then
  echo "PASS running: ragflow-cpu"
else
  echo "FAIL not running: ragflow-cpu"
  fail=1
fi

echo "== health endpoints =="
for url in "${API_URL}/api/v1/system/healthz" "${ADMIN_URL}/healthz"; do
  code="$(curl -sS -o /tmp/ragflow-health-body.txt -w '%{http_code}' --max-time 10 "$url" || true)"
  if [ "$code" = "200" ]; then
    echo "PASS ${url} -> HTTP ${code}"
  else
    echo "FAIL ${url} -> HTTP ${code:-none}"
    fail=1
  fi
done

echo "== recent restart check =="
if docker ps --filter "name=ragflow-cpu" --format '{{.Names}}|{{.Status}}' | grep -q 'Restarting'; then
  echo "FAIL ragflow-cpu restarting"
  fail=1
else
  echo "PASS ragflow-cpu not restarting"
fi

exit "$fail"
