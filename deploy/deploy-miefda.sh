#!/bin/sh
# Deploy the test instance to miefda.org:/opt/spechub (code from the current git HEAD).
# The image is built on the build box (BuildKit, amd64) and streamed to the host; the host needs
# no build tooling. Data (./data) and .env on the server are never touched.
set -e
cd "$(dirname "$0")/.."
HOST=${DEPLOY_HOST:-root@miefda.org}
ssh "$HOST" 'mkdir -p /opt/spechub/app /opt/spechub/data && test -f /opt/spechub/.env || { echo "FEHLT: /opt/spechub/.env (POSTGRES_PASSWORD, PUBLIC_URL, DEV_LOGIN, …)"; exit 1; }'
git archive --format=tar HEAD | ssh "$HOST" 'rm -rf /opt/spechub/app.new && mkdir /opt/spechub/app.new && tar -x -C /opt/spechub/app.new && rm -rf /opt/spechub/app && mv /opt/spechub/app.new /opt/spechub/app'
scp -q deploy/docker-compose.miefda.yml "$HOST":/opt/spechub/docker-compose.yml
export BUILDBOX_OWNER=${BUILDBOX_OWNER:-spechub}
buildbox up >/dev/null
buildbox run --no-git . "docker build -q -t spechub:miefda . >/dev/null" >/dev/null
docker --context buildbox save spechub:miefda | gzip -1 | ssh "$HOST" 'gunzip | docker load -q'
ssh "$HOST" 'cd /opt/spechub && docker compose up -d --remove-orphans && for i in $(seq 1 60); do s=$(docker inspect -f "{{.State.Health.Status}}" spechub-app 2>/dev/null); [ "$s" = healthy ] && docker inspect -f "{{.State.Health.Status}}" spechub-mcp && echo "app $s" && exit 0; sleep 3; done; echo FEHLER: spechub-app nicht gesund; docker compose logs --tail 40 app; exit 1'
