#!/usr/bin/env bash
# Starts the full demo in the background and prints where to open the operator console.
#   bash deploy/demo/run-console.sh        (expects the image gjallarhorn-demo)
#   bash deploy/demo/run-console.sh stop
set -uo pipefail
export MSYS_NO_PATHCONV=1

ENGINE=${ENGINE:-podman}
NAME=${NAME:-gjallarhorn-demo}
GW=${GW_PORT:-18082}
CP=${CP_PORT:-18788}
ADMIN=${GJ_ADMIN_TOKEN:-demo-admin-token-0123456789abcdef}

if [ "${1:-}" = "stop" ]; then
  $ENGINE rm -f "$NAME" >/dev/null 2>&1 && echo "stopped"
  exit 0
fi

. "$(dirname "$0")/live-env.sh"

$ENGINE rm -f "$NAME" >/dev/null 2>&1 || true
$ENGINE run -d --name "$NAME" -p "${GW}:8080" -p "${CP}:8787" \
  -e GJ_TICKET_KEY="demo-ticket-key-0123456789abcdef01234567" -e GJ_ADMIN_TOKEN="$ADMIN" \
  ${LIVE_ARGS[@]+"${LIVE_ARGS[@]}"} \
  gjallarhorn-demo >/dev/null || { echo "could not start the demo container"; exit 1; }

echo "Waiting for Bifrost and Gjallarhorn..."
for i in $(seq 1 90); do
  if curl -fsS "http://localhost:${CP}/v1/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
if ! curl -fsS "http://localhost:${CP}/v1/health" >/dev/null 2>&1; then
  echo "the stack did not come up; last log lines:"; $ENGINE logs "$NAME" 2>&1 | tail -40; exit 1
fi

cat <<MSG

Gjallarhorn is running.

  Gjallarhorn console:  http://localhost:${CP}/
  Admin token:          ${ADMIN}
  Bifrost dashboard:    http://localhost:${GW}/  (Bifrost itself, with the Gjallarhorn plugin loaded)
  Bifrost login:        admin / demo-bifrost-password
  Real AI mode:         ${LIVE_NOTE}

In the Gjallarhorn console, click "Start the demo", then launch an attack from the demo panel.
Open Bifrost's dashboard to see the same calls from Bifrost's side: its Logs page lists every
request, and the ones Gjallarhorn stopped show as errors "Blocked by Gjallarhorn".
Stop it with: bash deploy/demo/run-console.sh stop
MSG
