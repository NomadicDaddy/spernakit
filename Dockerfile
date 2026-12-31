# ============================================================================
# Spernakit v3 - Multi-stage Docker Build
# ============================================================================
# Produces a single container with:
#   - nginx serving frontend static files and proxying API/WS
#   - Bun backend running the Elysia server
#   - supervisord managing both processes
# ============================================================================

# --------------------------------------------------------------------------
# Stage 1: Base builder - install dependencies
# --------------------------------------------------------------------------
FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS base-builder

WORKDIR /app

# Copy workspace-level files. require-bun.ts, postinstall.ts and set-hooks-path.ts (with the module
# it imports) must ride along: this stage installs with scripts enabled, so preinstall, postinstall
# and prepare run them, and bun fails the install outright on an entry file it cannot resolve.
# postinstall.ts skips itself here rather than pulling scripts/lib/third-party-licenses/ into this
# layer, and set-hooks-path.ts skips itself without a git repository; see their headers.
COPY package.json bun.lock bunfig.toml ./
COPY patches/ patches/
COPY scripts/require-bun.ts scripts/postinstall.ts scripts/set-hooks-path.ts scripts/
COPY scripts/smokestack/lib/shared-core/hooks-scope.ts scripts/smokestack/lib/shared-core/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY shared/package.json shared/

# Puppeteer's Chrome download isn't needed for backend/frontend builds; devDep
# only matters for crawltest outside the container. Skip to avoid flaky network
# fetches to storage.googleapis.com blocking the Docker build.
ENV PUPPETEER_SKIP_DOWNLOAD=true

# Install all dependencies (build stages need the dev toolchain)
RUN bun install --frozen-lockfile

# --------------------------------------------------------------------------
# Stage 1b: Production dependencies only
#
# The runtime needs the backend's production dependencies and nothing else: the
# container runs scripts/migrate.ts (bun:sqlite + drizzle-orm) and the backend
# server. It does not compile anything.
#
# Keep build and development tooling out of the runtime image. This reduces the
# image size and keeps its license inventory aligned with the distributed files.
# --------------------------------------------------------------------------
FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS prod-deps

WORKDIR /app

COPY package.json bun.lock bunfig.toml ./
COPY patches/ patches/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY shared/package.json shared/

ENV PUPPETEER_SKIP_DOWNLOAD=true

# --ignore-scripts: the root `preinstall` hook runs `only-allow`, which is itself a
# devDependency and so is absent from a production install (exit 127). Nothing in the
# production dependency set needs a lifecycle script - the runtime is pure JS on Bun,
# with no native module to compile.
RUN bun install --frozen-lockfile --production --ignore-scripts

# --------------------------------------------------------------------------
# Stage 2: Backend builder - compile TypeScript
# --------------------------------------------------------------------------
FROM base-builder AS backend-builder

COPY shared/ shared/
COPY backend/ backend/

WORKDIR /app/backend
RUN bunx tsc

# --------------------------------------------------------------------------
# Stage 3: Frontend builder - build production bundle
# --------------------------------------------------------------------------
FROM base-builder AS frontend-builder

COPY shared/ shared/
COPY frontend/ frontend/
# vite.config.ts reads app name from defaults.json and version from root package.json
COPY backend/src/config/defaults.json backend/src/config/defaults.json
# releaseBuildPlugin.ts imports this to stamp dist/release-build.json. There is no
# Git checkout in the image, so the plugin records no source attestation and the
# build proceeds; only the file itself has to be present to resolve the import.
COPY scripts/lib/release-build.ts scripts/lib/release-build.ts

WORKDIR /app/frontend
RUN bunx tsc -p tsconfig.build.json && bunx vite build

# --------------------------------------------------------------------------
# Stage 4: Production image
# --------------------------------------------------------------------------
FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS production

# Install runtime dependencies (pinned to minor version for reproducible builds).
# Also upgrade base-image libraries past the pinned digest to pick up security fixes without
# waiting for a new base image: the OpenSSL libs (e.g. CVE-2026-45447), musl and musl-utils
# (CVE-2026-107891), zlib (CVE-2026-85091), and busybox, busybox-binsh and ssl_client
# (CVE-2026-140044). CI's Trivy scan fails the image on any of them.
RUN apk add --no-cache nginx~=1.30 nginx-mod-http-brotli supervisor~=4.3 gettext~=1.0 \
    && apk add --no-cache --upgrade libcrypto3 libssl3 musl musl-utils zlib \
    busybox busybox-binsh ssl_client

WORKDIR /app

# Copy shared workspace (types/constants only, needed by backend at runtime)
COPY --from=backend-builder /app/shared/ shared/

# License notices and downstream guidance. The local verification image includes Bun with
# statically linked LGPL libraries plus GPL/LGPL Alpine packages. Derived projects keep these
# files in any image they choose to distribute and supply their own corresponding source.
COPY LICENSE THIRD_PARTY_LICENSES.md THIRD_PARTY_NOTICES.md ./
COPY licenses/ licenses/

# The exact version of every apk package in this image, read from its own database after the last
# package change above. licenses/base-image-packages.md lists names and licenses only, because the
# packages added above float with Alpine's patch releases; this record is the one that matches the
# image digest. "bun run check:image-licenses" confirms it describes the image it is in.
RUN awk -F: '/^P:/{p=$2} /^V:/{v=$2} /^L:/{print p "@" v " " $2}' /lib/apk/db/installed \
    | sort > licenses/base-image-versions.txt

# Copy backend
COPY --from=backend-builder /app/backend/ backend/

# Dependencies come from the production-only install, NOT from the build stage. The
# build stage's tree contains the whole dev toolchain; copying it here shipped vite,
# typescript, puppeteer, eslint and friends to production, and esbuild had to be
# hunted down afterwards because its prebuilt Go binary carried CVEs. A production
# install never brings them in the first place, so there is nothing to strip.
COPY --from=prod-deps /app/node_modules/ node_modules/
COPY --from=prod-deps /app/backend/node_modules/ backend/node_modules/

# Remove native build artifacts and test files
RUN find /app/node_modules -name '*.o' -o -name '*.gyp' -o -name 'Makefile' | xargs rm -f 2>/dev/null; \
    find /app/node_modules -type d -name 'gyp' | xargs rm -rf 2>/dev/null; \
    rm -rf /app/backend/test /app/backend/src/test

# Copy frontend build output
COPY --from=frontend-builder /app/frontend/dist/ frontend/dist/

# Copy configuration and scripts (config/*.json is mounted at runtime, not baked into image)
COPY package.json bunfig.toml ./
COPY scripts/bootstrap-config.ts scripts/migrate.ts scripts/load-json-config.ts \
    scripts/export-backup-snapshot.ts scripts/
COPY scripts/lib/ scripts/lib/
COPY docker/nginx.conf /etc/nginx/nginx.conf.template
COPY docker/supervisord.conf /etc/supervisord.conf
COPY docker/start.sh /app/start.sh
COPY docker/wait-and-start-nginx.sh /app/docker/wait-and-start-nginx.sh

# Use the existing 'bun' user (UID/GID 1000) from the base image for non-root operation

# Create required directories and set ownership for non-root user
RUN mkdir -p /app/data /app/logs /app/backups /app/config /first-sign-ins /var/log/supervisor /run/nginx /var/log/nginx \
       /var/lib/nginx/logs /var/lib/nginx/tmp \
    && chmod +x /app/start.sh /app/docker/wait-and-start-nginx.sh \
    && chmod 700 /first-sign-ins \
    && chown -R bun /app/data /app/logs /app/backups /app/config /first-sign-ins \
       /var/log/supervisor /run/nginx /var/log/nginx /var/lib/nginx

# Expose the single nginx port
EXPOSE 3330

# Health check (uses FRONTEND_PORT env var, falls back to 3330)
HEALTHCHECK --interval=30s --timeout=10s --start-period=45s --retries=3 \
    CMD wget -qO- http://127.0.0.1:${FRONTEND_PORT:-3330}/api/v1/health || exit 1

USER bun
ENTRYPOINT ["/app/start.sh"]
