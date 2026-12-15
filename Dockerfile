# syntax=docker/dockerfile:1
#
# SpecHub container image (ADR-2): one image, two commands.
#   default: node packages/server/src/main.ts   (REST API + web UI, runs migrations on start)
#   MCP:     node packages/mcp/src/main.ts      (docker run ... spechub packages/mcp/src/main.ts)
#
# Node 24 executes the TypeScript sources directly (type stripping); only packages/web has a
# build step (Vite -> packages/web/dist).
#
# Build argument REQUIRE_LOCKFILE (default "true"): without package-lock.json the build fails
# loudly. Set it to "false" only for local experiments before the lockfile exists; the build
# then falls back to `npm install` and the result is NOT reproducible. CI never sets it.

ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS base
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false

# --- manifests: only package.json files + lockfile, so dependency layers stay cached ---------
FROM base AS manifests
COPY package.json package-lock.json* ./
COPY packages ./packages
COPY tools ./tools
RUN find packages tools -mindepth 2 -maxdepth 2 ! -name package.json -exec rm -rf {} +

# --- install helper shared by the dependency stages -------------------------------------------
FROM base AS installer
COPY --from=manifests /app ./
COPY --chmod=0755 <<'EOF' /usr/local/bin/spechub-install
#!/bin/sh
# usage: spechub-install [extra npm ci args]
set -eu
if [ -f package-lock.json ]; then
  exec npm ci "$@"
fi
if [ "${REQUIRE_LOCKFILE:-true}" != "false" ]; then
  echo "ERROR: package-lock.json is missing. Reproducible builds require it." >&2
  echo "       Commit the lockfile, or build with --build-arg REQUIRE_LOCKFILE=false (dev only)." >&2
  exit 1
fi
echo "WARNING: package-lock.json missing, falling back to 'npm install' (NOT reproducible)." >&2
exec npm install --no-package-lock "$@"
EOF

# --- deps: full dependency tree (incl. dev) for the web build ---------------------------------
FROM installer AS deps
ARG REQUIRE_LOCKFILE=true
RUN --mount=type=cache,target=/root/.npm spechub-install

# --- prod-deps: runtime dependencies only ------------------------------------------------------
FROM installer AS prod-deps
ARG REQUIRE_LOCKFILE=true
RUN --mount=type=cache,target=/root/.npm spechub-install --omit=dev

# --- build: web UI (Vite) ----------------------------------------------------------------------
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages ./packages
RUN npm run build --workspaces --if-present \
 && mkdir -p packages/web/dist

# --- runtime -----------------------------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    MCP_PORT=3001 \
    WEB_DIST=/app/packages/web/dist
# Supply chain (REQ-1.39): current Debian security updates, and no package managers at runtime
# (the image only runs `node`; npm/corepack bundle their own dependencies, which image scans
# report but the app never uses).
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
# Files stay owned by root and are read-only for the runtime user.
COPY --from=prod-deps /app ./
COPY packages ./packages
COPY --from=build /app/packages/web/dist ./packages/web/dist
# docs/specs and docs/decisions are imported as sample data (SEED_SAMPLE_DATA=true).
COPY docs/specs ./docs/specs
COPY docs/decisions ./docs/decisions

# uid/gid 1000 = user `node` of the base image (numeric for runAsNonRoot checks).
USER 1000:1000
EXPOSE 3000 3001

# Probes PORT (server) by default; the MCP container sets HEALTHCHECK_URL to its own /health.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch(process.env.HEALTHCHECK_URL||`http://127.0.0.1:${process.env.PORT||3000}/health`).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

ENTRYPOINT ["node"]
CMD ["packages/server/src/main.ts"]
