#!/usr/bin/env bash
# T-6.5: acceptance flow of the brief (steps 1–9) + UI smoke on a FRESH `docker compose up`.
#
#   bash scripts/e2e-compose.sh          (needs docker compose, node_modules from `npm ci`)
#
# 1. `docker compose down -v` (own COMPOSE_PROJECT_NAME, own image tag) -> fresh installation
# 2. `docker compose up -d --build --wait`
# 3. first admin via the one-time setup link from the app log (local accounts, ADR-25; no dev
#    login), then `npm run test:e2e` (REST + MCP client against the stack) and the Playwright UI smoke
#    (test/e2e/ui-smoke.mjs in mcr.microsoft.com/playwright, attached to the compose network)
# 4. logs on failure, always `down -v` and image removal
#
# Works on a host (published random ports on 127.0.0.1) and inside a CI job container that
# talks to the host's Docker daemon (the job container joins the compose network).
set -euo pipefail
cd "$(dirname "$0")/.."

export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-spechub-e2e-${GITHUB_RUN_ID:-$$}-$(date +%s)}"
export SPECHUB_IMAGE="${SPECHUB_IMAGE_E2E:-spechub:${COMPOSE_PROJECT_NAME}}"
export APP_HOST_PORT=0 MCP_HOST_PORT=0
# No default database passwords (REQ-1.35): random per run unless given.
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-$(head -c 18 /dev/urandom | base64 | tr -d '/+=')}"
SPECHUB_DB_PASSWORD="${SPECHUB_DB_PASSWORD:-$(head -c 18 /dev/urandom | base64 | tr -d '/+=')}"
export POSTGRES_PASSWORD SPECHUB_DB_PASSWORD
export DEV_LOGIN=false AUTH_METHODS=local SEED_SAMPLE_DATA=true
export E2E_ADMIN_EMAIL="${E2E_ADMIN_EMAIL:-admin@e2e.example.test}"
E2E_ADMIN_PASSWORD="e2e-$(head -c 18 /dev/urandom | base64 | tr -d '/+=')"
export E2E_ADMIN_PASSWORD
PLAYWRIGHT_IMAGE="${PLAYWRIGHT_IMAGE:-mcr.microsoft.com/playwright:v1.65.2-noble}"
PLAYWRIGHT_VERSION="${PLAYWRIGHT_VERSION:-1.65.2}"
NET="${COMPOSE_PROJECT_NAME}_default"
ARTIFACTS="${E2E_ARTIFACTS:-test-results/e2e}"
mkdir -p "$ARTIFACTS"
SELF=""
UI_CONTAINER="${COMPOSE_PROJECT_NAME}-ui"

cleanup() {
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "e2e: FAILED (exit $rc), compose logs -> $ARTIFACTS/compose.log" >&2
    docker compose logs --no-color --timestamps >"$ARTIFACTS/compose.log" 2>&1 || true
    tail -n 200 "$ARTIFACTS/compose.log" >&2 || true
  fi
  docker rm -f "$UI_CONTAINER" >/dev/null 2>&1 || true
  [ -n "$SELF" ] && docker network disconnect "$NET" "$SELF" >/dev/null 2>&1 || true
  docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$SPECHUB_IMAGE" >/dev/null 2>&1 || true
  exit "$rc"
}
trap cleanup EXIT

echo "e2e: project $COMPOSE_PROJECT_NAME, image $SPECHUB_IMAGE"
docker compose down -v --remove-orphans >/dev/null 2>&1 || true
docker compose up -d --build --wait --wait-timeout 300

# Where the tests reach the stack.
if [ -f /.dockerenv ] && docker inspect "$(hostname)" >/dev/null 2>&1; then
  SELF="$(hostname)"
  docker network connect "$NET" "$SELF"
  APP_URL="http://app:3000"
  MCP_URL="http://mcp:3001"
else
  APP_URL="http://$(docker compose port app 3000 | sed 's/^0\.0\.0\.0/127.0.0.1/')"
  MCP_URL="http://$(docker compose port mcp 3001 | sed 's/^0\.0\.0\.0/127.0.0.1/')"
fi
export APP_URL MCP_URL
echo "e2e: APP_URL=$APP_URL MCP_URL=$MCP_URL"

# First admin (ADR-25): the fresh app logs a one-time setup link; the tests use its token.
E2E_SETUP_TOKEN="$(docker compose logs --no-color app 2>/dev/null | grep -o '"setupUrl":"[^"]*"' | tail -n 1 | sed 's/.*token=\([^"]*\)"/\1/')"
if [ -z "$E2E_SETUP_TOKEN" ]; then
  echo "e2e: no setup link in the app log" >&2
  exit 1
fi
export E2E_SETUP_TOKEN

# Acceptance flow (brief steps 1–9) + sample-data check.
npm run test:e2e -- --reporter=verbose --reporter=junit --outputFile.junit="$ARTIFACTS/junit.xml"

# UI smoke: Playwright container in the network namespace of the app container, so the browser
# reaches the UI as http://localhost:3000 (a secure context; Chromium upgrades plain-http
# requests to other host names to https). The script is copied in (no bind mount, so this
# also works when the Docker daemon is remote).
APP_CONTAINER="$(docker compose ps -q app)"
docker create --name "$UI_CONTAINER" --network "container:$APP_CONTAINER" --ipc=host \
  -e BASE=http://localhost:3000 -e OUT=/smoke/shots \
  -e ADMIN_EMAIL="$E2E_ADMIN_EMAIL" -e ADMIN_PASSWORD="$E2E_ADMIN_PASSWORD" "$PLAYWRIGHT_IMAGE" \
  bash -c "set -e; cd /smoke; npm init -y >/dev/null; npm i --silent --no-audit --no-fund playwright@$PLAYWRIGHT_VERSION >/dev/null; node ui-smoke.mjs" \
  >/dev/null
docker cp test/e2e "$UI_CONTAINER:/smoke"
ui_rc=0
docker start -a "$UI_CONTAINER" || ui_rc=$?
docker cp "$UI_CONTAINER:/smoke/shots/." "$ARTIFACTS/ui-shots/" >/dev/null 2>&1 || true
if [ "$ui_rc" -ne 0 ]; then
  echo "e2e: UI smoke failed (exit $ui_rc)" >&2
  exit "$ui_rc"
fi
echo "e2e: all passed"
