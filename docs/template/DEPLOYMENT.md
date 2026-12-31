# Deployment Guide

This guide covers deploying Spernakit applications to production environments.

## Configuration Approach

Spernakit uses **JSON configuration files** as the single source of truth for application settings.

### Configuration Hierarchy

1. **Primary Source**: `config/{appname}.json` - All application configuration
2. **No `.env` Files**: Bun has `env = false` in `bunfig.toml`, so `.env` is NOT auto-loaded
3. **Development vs Production**: Use different JSON config files per environment
4. **No Exceptions**: All database configuration is read from JSON config

### Why JSON Config?

- **Consistency**: Same configuration approach across deployment environments
- **Version control**: Configuration can be committed and versioned (except secrets)
- **No runtime surprises**: No environment variable injection required
- **Validation**: the TypeBox schema in `backend/src/config/configSchemas/` is validated at startup

### Environment Variables: Secrets Only

All application configuration is read from JSON config files - **except security secrets**. Security secrets may be overridden by environment variables. By default `deploy:local-prod` writes generated keys into the host-side `config/<slug>.json`, outside the image and the repository. See [Environment Variables for Secrets](#environment-variables-for-secrets) for the supported variables.

Other environment variables you may see in Docker configs (e.g., `NODE_ENV`, `VITE_API_URL`, `BACKEND_PORT`) are Docker-specific runtime variables - they are NOT used by the application's config loader.

---

## Table of Contents

1. [Pre-Deployment Checklist](#pre-deployment-checklist)
2. [Environment Configuration](#environment-configuration)
3. [Docker Deployment](#docker-deployment)
4. [Manual Deployment](#manual-deployment)
5. [Database Setup](#database-setup)
6. [Security Configuration](#security-configuration)
7. [Monitoring & Logging](#monitoring--logging)
8. [Troubleshooting](#troubleshooting)

---

## Environment Directory Layout

Each environment (development, test, staging, production) keeps its own directory tree. No environment's persistent data lives inside another environment's root. This prevents environment bleed, keeps the container build context clean, and isolates secrets.

### Development (source tree)

The development environment lives in the project source tree. `docker-compose.yml` mounts relative paths for local iteration:

```
{workspace-root}/{slug}/           # wherever the repo is checked out
├── config/
│   └── {slug}.json                # Dev config (gitignored)
├── data/                          # Dev SQLite (gitignored)
├── logs/                          # Dev logs (gitignored)
├── backups/                       # Dev backups (gitignored)
├── backend/                       # Source code
├── frontend/                      # Source code
├── docker-compose.yml             # Dev compose (mounts ./data, ./config, etc.)
└── ...
```

### Test / Smoke (production-image smoke testing)

The test environment runs the production Docker image locally for smoke testing. It lives **outside** the source tree to keep the build context clean and prevent environment bleed. By default, `smoke.ts` creates an `{app-slug}-test` root under the operating system temp directory. Set `APPDATA_ROOT` and `BACKUPS_ROOT` to pin stable host roots.

```
%TEMP%\{slug}-test\                # default smoke root on Windows
├── {slug}/
│   ├── config/
│   │   └── {slug}.json            # Smoke-test config (rate limiting disabled)
│   ├── data/                      # Ephemeral - wiped each smoke run
│   ├── logs/                      # Smoke run logs
│   └── backups/                   # Smoke-generated backups
└── ...
```

The smoke run locks this config copy down before the container mounts it
(`scripts/lib/smoke/config-mount.ts`): owner-only on the host (a Windows ACL, or POSIX `0700` and
`0600`), plus a read-only ACL entry for uid 1000 (the image's `bun` user) on a Linux host whose
own user is a different uid, which needs `setfacl` from the `acl` package. Inside the container,
`/app/config` is the one path where the owner-only guard accepts a refused `chmod`; see
[Container Security Posture](#container-security-posture).

### Staging

Staging mirrors the production layout on the development workstation. All apps share one staging root, set via `APPDATA_ROOT` — on Windows this defaults to `%ProgramData%\appdata\staging\`:

```
%ProgramData%\appdata\staging\      # APPDATA_ROOT for staging (Windows)
├── spernakit/
│   ├── config/
│   │   ├── spernakit.json         # Staging config (mirrors production)
│   │   └── spernakit.secrets.json # Staging secrets (rotated independently)
│   ├── data/                      # Persistent staging database
│   ├── logs/                      # Staging logs (rotation via pino)
│   └── backups/                   # Staging backup destination
├── your-app/
│   ├── config/
│   ├── data/
│   ├── logs/
│   └── backups/
└── ...
```

`bun run smoke:docker-prod` with this `APPDATA_ROOT` runs the production image as a new installation: it keeps the staging config, clears the database and removes its own volume with the first sign-ins, before and after the run. If the config doesn't name `security.firstSignInsFolder`, it adds that setting. It uses a Compose project of its own, `<slug>-smoke`, so no other project loses a volume.

**Staging MUST NOT use a volatile drive letter** (e.g., `A:` via `subst` or RAM disk). Drive letters are non-portable, conflict with USB/network devices, and lose data on reboot if backed by a RAM disk. Point `APPDATA_ROOT` at a stable path instead — `%ProgramData%\appdata\` by default, or any fixed directory on persistent storage.

### Production (self-hosted instance)

A production instance runs an explicitly selected image and persists real data. It is distinct
from smoke (ephemeral test runs) and staging (production-shape rehearsal). Spernakit itself uses
locally built verification images; a derived project separately decides whether to operate a
registry.

#### Host placement

**Production should run on its own host**, not on the development workstation. Dev, smoke, and a prod-instance all bind the same `FRONTEND_PORT` (default 3330), so only one can listen at a time on a given machine. Running prod on the dev box means stopping it whenever you smoke-test or develop, which defeats the point of a persistent install.

A separate host can be anything that runs Docker: a Linux server, a NAS, a Raspberry Pi, a second workstation, a VM. The `deploy:local-prod` helper produces the same artifact either way - only the default `APPDATA_ROOT` / `BACKUPS_ROOT` paths change with platform.

#### Directory layout

The same `{root}/{slug}/` pattern is used, with `APPDATA_ROOT` and `BACKUPS_ROOT` split so backups can reside on different storage. Linux defaults:

```
/opt/appdata/                        # APPDATA_ROOT
├── spernakit/
│   ├── docker-compose.yml           # Copy of docker-compose.production.yml
│   ├── compose.vars                  # APP_SLUG, APP_IMAGE, APP_VERSION, ports, *_ROOT vars
│   ├── config/
│   │   └── spernakit.json           # Pre-authored: explicit allowedOrigins + secrets
│   ├── data/                        # Persistent SQLite database
│   └── logs/                        # Production logs
└── ...

/opt/backups/                        # BACKUPS_ROOT
├── spernakit/
│   └── spernakit.<timestamp>.backup.db.enc
└── ...
```

Windows defaults are `%ProgramData%\appdata\production\` and `%ProgramData%\backups\production\` - same shape, same `{root}/{slug}/` pattern, useful when prod genuinely is the dev box (short-lived dogfood, accepting the port-clash trade-off). Override either with `APPDATA_ROOT` / `BACKUPS_ROOT` or the `--appdata-root` / `--backups-root` flags.

#### Bootstrapping

The `bun run deploy:local-prod` helper scaffolds the deploy with all secrets pre-authored - no bootstrap-then-edit step. Run it from a checkout of the application on the target host:

```bash
bun run deploy:local-prod \
  --frontend-url https://your-domain.example \
  --allowed-origins https://your-domain.example
```

With no `--frontend-url`, the helper uses `http://localhost:3330`, for signing in from a browser on the host itself (see the cookie note below for which browsers that covers).

The helper:

1. Verifies the selected image exists in the local Docker daemon. By default this is `<slug>-test:<version>`, built by `bun run docker:image:build`; use `--image` to select another image explicitly.
2. Creates the deploy directory tree under `APPDATA_ROOT` and `BACKUPS_ROOT`.
3. Writes `compose.vars`, copies `docker-compose.production.yml` into the deploy dir as `docker-compose.yml`.
4. Generates `config/<slug>.json` from `defaults.json` + EC P-256 JWT keypairs, AES-256-GCM encryption + backup-encryption keys, MFA keypair, cookie secret, application API key.
5. Sets `server.nodeEnv=production`, `security.cookieSecure=true`, `security.firstSignInsFolder=/first-sign-ins`, `server.trustProxy=true`, `server.trustedProxies=[Docker subnet ranges]`, `cors.allowedOrigins` to the values you supplied.
6. Keeps an existing config as it is (use `--rotate-secrets` for a destructive secret rotation). The backend port in `compose.vars` then comes from its `server.backendPort`, and a `--backend-port` that differs is refused.

Then:

```bash
cd /opt/appdata/spernakit       # or %ProgramData%\appdata\production\spernakit on Windows
docker compose --env-file compose.vars up -d
docker compose --env-file compose.vars logs -f
```

#### The first sign-ins

A new production installation has an empty database, so its first start creates five accounts (`sysop`, `admin`, `manager`, `operator` and `viewer`) with generated passwords. It writes them once into a file, because a Windows service or a container has no window that could show them.

- **Where:** `<slug>-first-sign-ins.txt` in the folder that `security.firstSignInsFolder` names. Set it before the first start, as a full path to a folder that exists and lies outside the application. The app doesn't create it.
- **Who can read it:** only the account that runs the server. The app checks that before it writes a password. On Windows, that shuts out administrators too: open the file as the account of the service, or take ownership of it as an administrator. On Linux, root can read it.
- **What to do:** sign in with each account and choose a new password, which the app asks for at the first sign-in, or remove the accounts you don't need. Then delete the file at once.

When the setting is empty, the folder can't be used or the file is there already, the first start stops, creates no account and says what to change, on the console and in the log. An installation that has accounts never reads the setting.

**On Windows or Linux without a container**, make a folder for the account that runs the server and name it in the config:

```json
{
	"security": {
		"firstSignInsFolder": "/srv/your-app-first-sign-ins"
	}
}
```

On Windows, write the backslashes twice: `"C:\\your-app-first-sign-ins"`.

**In a container**, the compose files keep a volume at `/first-sign-ins`, and the config that the helper or the container writes names it. With a config of your own, set `security.firstSignInsFolder` to `/first-sign-ins`. Read the file and delete it from the host:

```bash
docker exec your-app cat /first-sign-ins/your-app-first-sign-ins.txt
docker exec your-app rm /first-sign-ins/your-app-first-sign-ins.txt
```

Keep the volume. In its place, a folder mounted from a Windows host is refused, because nobody can limit a file in it to one account from inside the container.

**If the message says that the file is there already,** the database has no accounts, so the passwords in the file don't work here. An earlier start ended before it had created the accounts, the database was reset or replaced since, or the file belongs to another installation. Delete it, or move it away, and start again. The app never overwrites it. A container that stops for this reason can't run `docker exec`. Use this in the deploy folder, with the name of the service from the compose file:

```bash
docker compose --env-file compose.vars run --rm --entrypoint rm your-app /first-sign-ins/your-app-first-sign-ins.txt
```

#### Cookie security gotcha

The helper always writes `security.cookieSecure=true`, because the production validator rejects `false` and the backend will not start with it. A browser never sends a Secure cookie over plain HTTP to an ordinary host, so `--frontend-url` must be either an `https://` URL or plain HTTP on a loopback host (`localhost`, `127.0.0.1`, `[::1]`), and the helper refuses anything else before writing a file. Chromium-based browsers and Firefox accept Secure cookies over loopback HTTP. Safari (WebKit) has not always done so, so use an HTTPS frontend URL if Safari has to sign in. To reach the deploy from other machines, front it with a TLS proxy (Caddy + Let's Encrypt or mkcert) and pass `--frontend-url https://...`.

The helper never rewrites an existing config. If one written by an older helper still has `security.cookieSecure=false`, it warns that the backend will not start. Set that one value to `true` by hand. Don't use `--rotate-secrets` for this: it regenerates every key, including the encryption and backup-encryption keys. That signs everyone out, and makes encrypted settings and existing backups unreadable.

#### Upgrading

First take a backup and keep it: in **Settings → Backup**, click **Create Backup** (or
`POST /api/v1/system/backup/trigger` as a SYSOP). The app checks the snapshot's integrity before
it publishes the archive. Confirm the new archive is listed, then copy it off the host. Note
which version made it. If the new version applies a migration, this backup, restored by the
version that made it, is the only way back (see [Rollback and Recovery](#rollback-and-recovery)).
The new version's own pre-migration copy is deleted once its migrations succeed.

Know your way back before you upgrade, and test it, for example in the
[Restore Drill](#restore-drill). An encrypted or compressed backup, which includes the default
encrypted one, first has to be turned into a plain database file. That needs the config file with
the key the backup was made with: see
[Exporting an encrypted or compressed backup](#exporting-an-encrypted-or-compressed-backup).

Build the new local verification image, then update both `APP_IMAGE` and `APP_VERSION` in
`compose.vars` before restarting:

```bash
bun run docker:image:build
docker compose --env-file compose.vars up -d
```

The pre-authored config is preserved across version bumps; only the image tag changes.

#### Secrets file (optional)

Third-party credentials, such as OAuth client secrets and API keys, can live in a sibling file,
`config/<slug>.secrets.json`, mounted beside the instance config. Its values are **kept apart** from the
main config and never override it. A setting uses one only when it names it in a `*Ref` field. For GitHub
sign-in, the instance config points at the secret:

```json
{
	"oauth": {
		"github": {
			"clientId": "...",
			"clientSecretRef": "oauth.github.clientSecret",
			"enabled": true
		}
	}
}
```

and the secrets file holds it:

```json
{
	"oauth": {
		"github": { "clientSecret": "..." }
	}
}
```

The app doesn't start when a reference names a secret that isn't there. The SMTP password isn't read from
this file: it is stored in the database and set in the app's email settings. The environment variables
that start with the app's slug are a separate mechanism, and those do override the main config. See
[Secrets File](CONFIGURATION.md#secrets-file-split-pattern) for the full rules.

### Key Principles

| Principle                      | Why                                                                     |
| ------------------------------ | ----------------------------------------------------------------------- |
| **Physical separation**        | Each environment's data is in an independent directory tree; no nesting |
| **Consistent internal layout** | Every environment uses `{root}/{slug}/config\|data\|logs\|backups`      |
| **Drive-letter independence**  | No environment depends on a Windows drive letter mapping                |
| **Secret isolation**           | Each environment has its own secrets; no shared cryptographic material  |
| **Production mirroring**       | Staging layout mirrors production so restore drills are faithful        |

---

## Pre-Deployment Checklist

Work through these before deploying to production:

### **Code Quality**

- [ ] Full quality gate passes (`bun run smoke:qc`)
- [ ] No TypeScript errors (`bun run typecheck`)
- [ ] Code passes linting (`bun run lint`)
- [ ] Build succeeds (`bun run build`)

### **Security**

- [ ] `security.firstSignInsFolder` set before the first start (see [The first sign-ins](#the-first-sign-ins))
- [ ] Every first account has a new password, and the file with the first sign-ins is deleted
- [ ] Generated the EC P-256 JWT key pairs and secrets with `bun run generate-keys`
- [ ] Configured proper CORS origins
- [ ] Reviewed and updated JSON configuration
- [ ] Enabled HTTPS/SSL certificates

### **Database**

- [ ] Production database configured
- [ ] A backup taken and kept off the host before applying a version's migrations
- [ ] Migrations applied
- [ ] Backup strategy implemented
- [ ] Connection pooling configured

### **Infrastructure**

- [ ] Server resources adequate (CPU, RAM, storage)
- [ ] Load balancer configured (if needed)
- [ ] CDN setup for static assets (if needed)
- [ ] Monitoring and alerting configured

---

## Environment Configuration

### **Production Configuration (JSON - Recommended)**

Spernakit uses **JSON configuration files** for production deployments. This keeps the config consistent with Docker and gives it a defined structure.

Create `config/{appname}.json` with production settings:

```json
{
	"app": {
		"description": "Production application description",
		"name": "Your Production App",
		"slug": "your-app"
	},
	"cors": {
		"allowedOrigins": ["https://your-domain.com", "https://www.your-domain.com"]
	},
	"database": {
		"url": "file:./data/your-app.db"
	},
	"email": {
		"retryAttempts": 2,
		"retryDelayMs": 1000
	},
	"rateLimit": {
		"enabled": true,
		"maxRequests": 100,
		"windowMs": 900000
	},
	"security": {
		"applicationApiKey": "your-48-character-api-key",
		"authCookieName": "your_app_token",
		"bcryptRounds": 12,
		"cookieSecret": "your-32-character-cookie-secret",
		"encryptionKey": "your-64-character-hex-encryption-key",
		"jwtPrivateKey": "-----BEGIN PRIVATE KEY-----\n...",
		"jwtPublicKey": "-----BEGIN PUBLIC KEY-----\n...",
		"jwtRefreshPrivateKey": "-----BEGIN PRIVATE KEY-----\n...",
		"jwtRefreshPublicKey": "-----BEGIN PUBLIC KEY-----\n..."
	},
	"server": {
		"backendPort": 3331,
		"frontendPort": 3330,
		"frontendUrl": "https://your-domain.com",
		"host": "0.0.0.0",
		"nodeEnv": "production",
		"trustProxy": true
	}
}
```

SMTP host, port, user, password, sender and TLS are runtime settings stored in the database. Set
them under Settings, Email, after first login.

**Generate secure keys:**

```bash
# Generate all security keys automatically
bun run generate-keys

# This will update config/{appname}.json with cryptographically secure keys
```

### **Production Configuration**

The app always reads `config/<slug>.json` from its own directory. It never picks a file by environment, so
names such as `<slug>.production.json` are ignored. Give production its own directory with its own
`config/<slug>.json`, as in [Production](#production-self-hosted-instance), where
`bun run deploy:local-prod` writes the file for you. If you write it by hand, set:

- `server.nodeEnv` to `production`. The `NODE_ENV` environment variable doesn't set it.
- `security.cookieSecure` to `true`. The app doesn't start in production without it.
- `server.frontendUrl` and `server.backendUrl`
- `cors.allowedOrigins`
- `database.url` (SQLite/libSQL)

### **Security Best Practices**

Generate separate keys for each environment by running `bun run generate-keys` against its own
`config/<slug>.json`. Never copy a development or staging config with its keys to production.

**Configuration Management:**

- Store production config securely (not in version control)
- Use environment variables for sensitive values in CI/CD
- Mount config files as secrets in Docker/Kubernetes
- Rotate security keys regularly

---

## Docker Deployment (Recommended)

### **Using Docker Compose**

1. **Build and Deploy**

```bash
# Create a Compose variable file outside the source tree.
cat > compose.vars <<'EOF'
APP_SLUG=spernakit
APP_IMAGE=spernakit-test:3.39.1
APP_VERSION=3.39.1
FRONTEND_PORT=3330
BACKEND_PORT=3331
APPDATA_ROOT=/opt/appdata
BACKUPS_ROOT=/opt/backups
NODE_ENV=production
EOF

# Build and start services
docker compose --env-file compose.vars -f docker-compose.production.yml up -d

# View logs
docker compose --env-file compose.vars -f docker-compose.production.yml logs -f

# Stop services
docker compose --env-file compose.vars -f docker-compose.production.yml down
```

2. **Production Docker Compose**

Spernakit ships a **monolithic container** - a single image runs nginx (frontend + API proxy) and the Elysia backend under supervisord. Only port 3330 is exposed:

```yaml
# docker-compose.production.yml
# Required env vars: APP_SLUG, APP_IMAGE, APP_VERSION, APPDATA_ROOT, BACKUPS_ROOT
# Optional env vars: FRONTEND_PORT (3330), BACKEND_PORT (3331), NODE_ENV (production)
services:
    spernakit:
        image: '${APP_IMAGE:?APP_IMAGE is required}'
        container_name: ${APP_SLUG:?APP_SLUG is required}
        ports:
            - '127.0.0.1:${FRONTEND_PORT:-3330}:${FRONTEND_PORT:-3330}'
        volumes:
            - ${APPDATA_ROOT:?APPDATA_ROOT is required}/${APP_SLUG}/config:/app/config
            - ${APPDATA_ROOT}/${APP_SLUG}/data:/app/data
            - ${APPDATA_ROOT}/${APP_SLUG}/logs:/app/logs
            - ${BACKUPS_ROOT:?BACKUPS_ROOT is required}/${APP_SLUG}:/app/backups
            # A named volume, so that the file with the first sign-ins can be limited to one account
            - first-sign-ins:/first-sign-ins
        environment:
            - BACKEND_PORT=${BACKEND_PORT:-3331}
            - FRONTEND_PORT=${FRONTEND_PORT:-3330}
            - NODE_ENV=${NODE_ENV:-production}
        restart: unless-stopped
        stop_grace_period: 30s
        security_opt:
            - no-new-privileges:true
        cap_drop:
            - ALL
        read_only: true
        tmpfs:
            - /tmp:uid=1000,gid=1000
            - /var/log/nginx:uid=1000,gid=1000
            - /var/log/supervisor:uid=1000,gid=1000
            - /run/nginx:uid=1000,gid=1000
            - /var/lib/nginx:uid=1000,gid=1000
        healthcheck:
            test: ['CMD', 'wget', '-qO-', 'http://127.0.0.1:${FRONTEND_PORT:-3330}/api/v1/health']
            interval: 30s
            timeout: 10s
            retries: 3
            start_period: 45s
        deploy:
            resources:
                limits:
                    memory: 512M
                    cpus: '1.0'
        logging:
            driver: json-file
            options:
                max-file: '5'
                max-size: 10m

volumes:
    first-sign-ins:

# No external database container needed - SQLite is embedded.
# nginx routes /api/* and /ws to the internal Elysia backend on port 3331.
# Always select an immutable or explicitly versioned APP_IMAGE. The template builds local
# verification images and does not publish them to a registry.
```

### Container Security Posture

What `docker-compose.production.yml` actually ships, and why each directive matters:

- `ports: 127.0.0.1:…` - loopback-only port binding. The container is unreachable from other host interfaces; all external traffic must come through the edge reverse proxy (see [Reverse Proxy and TLS](#ssl-https-setup)). This narrows the attack surface from "every host NIC" to "localhost only."
- `read_only: true` + `tmpfs:` - the container rootfs is immutable; only the listed tmpfs mounts (and volume mounts) are writable. The tmpfs mounts are `/tmp`, `/var/log/nginx`, `/var/log/supervisor`, `/run/nginx`, and `/var/lib/nginx` (all `uid=1000,gid=1000`). This stops persistent tampering if an attacker gets RCE inside the container.
- `/app/config` bind mount - the trusted mount boundary for secret files. `secureSecretPath` (`backend/src/config/secretPermissions.ts`) repairs every config and split-secret path to owner-only before reading it, and inside the container that `chmod` is refused: a Windows Docker Desktop mount is a 9p/drvfs filesystem that answers `EPERM`, and a Linux host directory owned by another uid does the same. The guard accepts that refusal only for paths under `/app/config` and only while `/app/config` is an actual mount point in the container's mount table; a bare `/app/config` inside the image and every other path still abort startup with a path-only diagnostic. The host therefore secures the directory before mounting it: owner-only, readable by uid 1000 (the image's `bun` user) and nobody else.
- `first-sign-ins` volume - takes the file with the first sign-ins of a new installation (see [The first sign-ins](#the-first-sign-ins)). It is a named volume because file permissions really apply there, also with Docker Desktop. The exception for `/app/config` doesn't extend to it.
- `security_opt: [no-new-privileges:true]` + `cap_drop: [ALL]` - the process cannot gain privileges via setuid binaries and starts with zero Linux capabilities. This shrinks the kernel-privilege blast radius.
- `stop_grace_period: 30s` - gives supervisord/nginx/Elysia time to drain in-flight requests, let running scheduled tasks finish and close the SQLite file cleanly before Docker sends SIGKILL.
- `healthcheck:` - probes `http://127.0.0.1:${FRONTEND_PORT}/api/v1/health` (unauthenticated, minimal payload) every 30s. supervisord restarts failed processes inside the container. `restart: unless-stopped` restarts the container only when its process exits; an unhealthy status alone does not restart it, so the healthcheck serves orchestrators and monitoring. Without it, a wedged-but-running container is invisible to orchestrators.
- `${APP_IMAGE:?…}` - the image reference is required; compose never guesses a registry or publisher. Spernakit's verification build produces `<slug>-test:<version>` locally.
- `deploy.resources.limits` - caps memory/CPU so a runaway request or memory leak cannot starve neighbors on the same host.
- `logging.options` - `json-file` with `max-file` + `max-size` caps Docker's log ring buffer. Without it, `docker logs` can grow without bound and fill the host disk (pino file logs rotate through pino-roll; see `backend/src/utils/logger.ts`).

Keep these directives when copying into your own repo. If one genuinely does not apply (say, you already run behind a Docker-internal network and the loopback bind is redundant), document the exception in the derived app's `docs/` - never silently drop container hardening.

**Local verification tags.** `bun run docker:image:build` creates `<slug>-test:latest` and
`<slug>-test:<package.version>` in the current Docker daemon. Neither tag is pushed or exported.

Spernakit deliberately provides no registry publishing workflow. A derived project may add one
only as an explicit owner decision. Before distributing an image, that project must replace the
template guidance with its own image-retention, third-party notice, corresponding-source, and
rollback policy; see [`licenses/CONTAINER-DISTRIBUTION.md`](../../licenses/CONTAINER-DISTRIBUTION.md).

### **Building the Docker Image**

```bash
# Build via docker compose (local dev)
bun run docker:build

# Build the standalone production image
bun run docker:image:build
```

### **Refreshing the Bun Base Image Digest**

The root `Dockerfile` pins `oven/bun:1.5.0-alpine` with an OCI index digest in the
`base-builder`, `prod-deps`, and `production` stages. When the Bun version changes, refresh the
digest in the same commit:

```bash
docker buildx imagetools inspect oven/bun:<new-version>-alpine
```

Use the top-level `Digest:` value from that output, not a platform-specific manifest
digest, so the Dockerfile remains multi-architecture. Update all three `FROM` lines to the
same `oven/bun:<new-version>-alpine@sha256:<digest>` value, then run:

```bash
bun run docker:image:build
bun run smoke:docker-prod
```

---

## Rollback and Recovery

Every production deployment must have a documented rollback path. This section is the canonical runbook - cross-linked from [Docker Deployment](#docker-deployment-recommended) above and from `SECURITY.md`. Derived apps inherit this runbook; do not delete it when forking the template.

### **1. Image-tag rollback (bad code, good data)**

Use when a deployment introduces a regression, the database is healthy, and the previous version
can still open that database. That holds only if the upgrade applied no migration. The startup
log says so: a version that applies migrations logs "All N migration(s) applied successfully".
The versions' `backend/drizzle/meta/_journal.json` files show it too: the newer one lists entries
the older one doesn't.

A previous version refuses a database that a newer version has migrated. It stops at startup
with "`__drizzle_migrations` contains N record(s) whose hash matches no journal tag ... Refusing
to proceed". If the upgrade applied a migration, or you see that message, use
[Rolling back past a migration](#rolling-back-past-a-migration) below instead.

```bash
# 1. Select a previous known-good local image and re-deploy. The compose file refuses to
#    start without all five variables.
export APP_SLUG=my-app
export APPDATA_ROOT=/opt/appdata
export BACKUPS_ROOT=/opt/backups
export APP_IMAGE=my-app-test:3.13.0
export APP_VERSION=3.13.0
docker compose -f docker-compose.production.yml up -d

# 2. Confirm health.
curl -sf http://127.0.0.1:3330/api/v1/health | jq .
docker compose ps
```

This relies on retaining every image referenced by a deployment. Spernakit keeps verification
images local and does not promise registry availability. A derived project's owner chooses and
operates any remote registry, including its retention and license-compliance policy.

#### Rolling back past a migration

The way back is the backup taken before the upgrade (see [Upgrading](#upgrading)), put in place
for the **previous** version. Don't restore it through the new version. A restore applies
every pending migration to the backup, so you would get the old rows on the new schema, which the
previous version can't use. Anything written after the upgrade is lost, so export what you need from the migrated database first.

With the stack stopped:

1. Stop the stack, then move the migrated database file and its `-wal` and `-shm` sidecars out
   of `${APPDATA_ROOT}/${APP_SLUG}/data/`. Keep them until the rollback is confirmed.
2. Put the pre-upgrade backup in place. For an encrypted or compressed one, run **only step 2** of
   [the export](#exporting-an-encrypted-or-compressed-backup), with the **newer** image if the
   previous version doesn't have the command yet, then come back here. Its step 3 would start the
   newer version, which would migrate the database again. Copy a plain `.backup.db` as in step 2
   of §2's [CLI fallback](#2-database-restore-from-backup-bad-data), including removing the `-wal`
   and `-shm` files.
3. Set `APP_IMAGE` and `APP_VERSION` to the previous version and start it.
4. Check its startup log. It must show no "migration(s) applied" line and no refusal from §1.
   Then confirm health with the check in §1's step 2, sign in, and spot-check recent data. The accounts and
   passwords are those of the backup. If the log says that it created accounts, the backup wasn't in place
   and the app started with an empty database: stop it and go back to step 2.

### **2. Database restore from backup (bad data)**

Use when the database is corrupted, accidentally wiped, or a migration cannot be forward-rolled.

**Preferred - admin UI:**

1. Log in as a SYSOP user.
2. Navigate to **Settings → Backup**.
3. Select the target backup, click **Restore**, confirm.
4. The service makes the backup ready in a folder of its own, `.restoring`, beside the current database: it applies pending migrations, signs everybody out and checks the file's integrity. Then it keeps an emergency copy of the current database, puts the restored file in place in one step, reopens it and checks it again. Until that step the current database isn't touched, so if the app stops in the middle, the next start finds either the old database or the new one, never a part of one. The next start or restore removes what is left in `.restoring`.
5. Sign in again, with an account from the restored backup, and restart the backend, which a restore doesn't do. Scheduled tasks use the backup's settings only after that.
6. After an incident, look through the accounts and API keys first. A restore brings them back as they were when the backup was made, so an account that was switched off or a key that was removed since then can work again. Switch those accounts off and remove those keys once more.

A restore needs room for one more copy of the database on the data disk, or for about two when it applies a migration, and for the emergency copy in the backup directory. A backup that a newer version made may be refused, because this version doesn't know its migrations. If the database file is mounted into the container by itself, the restore is refused too: mount the folder instead, as the compose files do.

If the restore fails, the page says why, and whether the current database was left alone or put back. If neither worked, the app can't use its database, and the message names the emergency copy. Stop the app and put that copy back with the [export command](#exporting-an-encrypted-or-compressed-backup) or, for a file that ends in `.backup.db`, the raw copy in the CLI fallback below.

**REST API (for scripted runbooks):**

```bash
# Authenticate as a SYSOP user, then:
curl -X POST https://your-domain.com/api/v1/system/backup/restore \
  -H "Authorization: Bearer $SYSOP_JWT" \
  -H "Content-Type: application/json" \
  -d '{"backupPath": "your-app.2026-04-23T02-00-00.backup.db.enc"}'
```

`backupPath` is the file name of a backup in the backup directory, not a path and not an id. See the implementation in `backend/src/services/backup/backupRestore.ts` and the OpenAPI spec at `/api/v1/docs` for the full contract.

Backup files are named `<db-name>.<timestamp>.backup.db`, with `.gz` appended when `database.backup.compress` is on and `.enc` appended when `database.backup.encrypt` is on. Encryption is on by default, so a default install writes `your-app.2026-04-23T02-00-00.backup.db.enc`.

> **Encryption key must match.** If `database.backup.encrypt` is `true`, the restore path decrypts with `security.backupEncryptionKey`. To rotate it, move the old value to `security.backupEncryptionKeyPrevious` and set the new one, so backups written under the old key can still be read. A backup whose key is in neither setting cannot be recovered.

**CLI fallback (container down, no auth path, disaster recovery):**

An encrypted or compressed backup cannot be copied over the database: the file is ciphertext or
gzip, not SQLite. Use [the export command](#exporting-an-encrypted-or-compressed-backup) for those.

The raw copy below is valid only for a file that ends in `.backup.db`, with neither `.gz` nor `.enc` after it.

```bash
export APP_SLUG=my-app
export APPDATA_ROOT=/opt/appdata
export BACKUPS_ROOT=/opt/backups
export APP_IMAGE=my-app-test:3.13.0
export APP_VERSION=3.13.0

# 1. Stop the container so the SQLite file is closed cleanly.
docker compose -f docker-compose.production.yml down

# 2. Copy the unencrypted, uncompressed backup into the data volume.
cp "${BACKUPS_ROOT}/${APP_SLUG}/your-app.2026-04-23T02-00-00.backup.db" \
   "${APPDATA_ROOT}/${APP_SLUG}/data/your-app.db"

# IMPORTANT: exclude WAL/SHM sidecars from the copy - they belong to a different DB
# generation and will corrupt the restored database if present.
rm -f "${APPDATA_ROOT}/${APP_SLUG}/data/your-app.db-wal" \
      "${APPDATA_ROOT}/${APP_SLUG}/data/your-app.db-shm"

# 3. Bring the stack back up.
docker compose -f docker-compose.production.yml up -d
curl -sf http://127.0.0.1:3330/api/v1/health
```

#### Exporting an encrypted or compressed backup

`db:backup:export` turns a backup into a plain SQLite database file while the app is stopped. It
needs no sign-in and no working database, only the backup in `${BACKUPS_ROOT}/${APP_SLUG}` and the
config file that holds the key it was made with. On a new host, put that config file back before
you start any container: starting without one creates a config with new keys, which can't read the
backup.

With the variables from the CLI fallback above exported:

```bash
# 1. Stop the container, then move the old database and its -wal and -shm files into a new folder.
#    The && matters: nothing is moved unless the stop and the new folder both worked.
docker compose -f docker-compose.production.yml down &&
   REPLACED="$(mktemp -d "${APPDATA_ROOT}/${APP_SLUG}/replaced-XXXXXX")" &&
   mv "${APPDATA_ROOT}/${APP_SLUG}/data/your-app.db"* "$REPLACED/" &&
   echo "The old database is in $REPLACED"

# 2. Write the backup out as the new database.
docker compose -f docker-compose.production.yml run --rm --no-deps --entrypoint bun \
   "$(docker compose -f docker-compose.production.yml config --services)" \
   scripts/export-backup-snapshot.ts \
   your-app.2026-04-23T02-00-00.backup.db.enc /app/data/your-app.db
```

Go on only if step 2 printed `[OK] wrote /app/data/your-app.db`. If it failed, there is no database
in place, and starting the app would create an empty one.

```bash
# 3. Bring the stack back up.
docker compose -f docker-compose.production.yml up -d
curl -sf http://127.0.0.1:3330/api/v1/health
```

The command checks the database's integrity before it writes it. It never overwrites a file, and if
the key is wrong or the backup is damaged it says so and writes nothing. The new file is **not
encrypted**. Outside a container, run `bun run db:backup:export <backup file name> <new file>` from
the app's folder, and write to a folder you control. The command creates the file with access limited
to the account that runs it. On Windows it also reads those permissions back, and reports an error if
it can't set or confirm them.

Unlike a restore through the app, this doesn't sign anyone out: sign-ins saved in the backup that
haven't expired work again. The raw copy above does the same.

### **3. Incident-response runbook**

When a production alert fires or a user reports an outage:

1. **Confirm impact.** `curl -sf https://your-domain.com/api/v1/health`; open the admin **Metrics** page; check the uptime/error-rate charts.
2. **Capture evidence before mutating state.**

    ```bash
    docker logs --tail 200 "$APP_SLUG"                         > /tmp/incident-docker.log
    docker exec "$APP_SLUG" sh -c 'tail -n 200 "$(ls -t /app/logs/app.*.log | head -n 1)"' > /tmp/incident-app.log
    ```

3. **Decide the recovery path.**
    - Error rate > 5 % **or** `/api/v1/health` failing → execute **image-tag rollback** (§1), if the previous version can still open the database. If the release applied a migration, roll back past it instead (§1, "Rolling back past a migration").
    - Data corruption / missing rows → execute **database restore** (§2).
    - Both → rollback first, restore second (rollback is faster and may be sufficient). After a migration, the rollback already includes the restore.
4. **Verify.** Re-run the health check and spot-check the most recently affected user-facing flow.
5. **File an incident note** in `.aidd/CHANGELOG.md` under today's date: include the failing tag, the symptom, the chosen remediation, the recovered tag/backup, and any follow-up work.

### **Restore Drill**

Run a **quarterly restore drill** against staging to prove the runbook works before you need it:

1. Take a fresh production backup.
2. Restore it into a staging instance by the same path you would use in an incident (§2): the admin UI or REST call, and also the export command, which is the way back when nobody can sign in. The staging instance needs the production `security.backupEncryptionKey` to read an encrypted backup.
3. Check the restored staging itself: its health check answers at the staging URL, you can sign in with an account you expect to be there, and a record you chose from the snapshot is present. `bun run smoke:qc` tests the source tree with its own temporary database, so it proves nothing about the restored data.
4. Record the drill date, staging URL, image version, backup filename, the record you checked and the outcome in `.aidd/CHANGELOG.md`.

---

## Manual Deployment

### **Backend Deployment**

```bash
# On your production server
cd /path/to/your/app

# Install dependencies. The build needs typescript and vite, which are devDependencies,
# so do not pass --production.
bun install --frozen-lockfile

# Run database migrations
bun run db:migrate

# Build application
bun run build

# On a new installation, set security.firstSignInsFolder in the config first.
# Start the backend directly with Bun. Do not use `bun run start` here: that is the
# development launcher and starts the Vite dev server.
bun run --cwd backend start
```

### **Frontend Deployment**

```bash
# Build frontend
cd /path/to/your/app/frontend
bun install
bun run build

# Serve with nginx (recommended)
sudo cp -r dist/* /var/www/html/

# Or serve with a static file server
bunx serve -s dist -l 3330
```

### **Nginx Configuration (Edge Reverse Proxy)**

> **The container already terminates HTTP on port 3330 and applies its own CSP, rate-limit, COOP,
> CORP, and defense-in-depth headers** (see `docker/nginx.conf`). COEP remains opt-in in application
> configuration. The edge proxy's responsibility is exclusively **TLS termination, HSTS, and
> HTTP→HTTPS redirect**.
>
> - **Proxy to `127.0.0.1:3330`** (the container's public nginx port), NEVER to `3331` (the internal Elysia backend). Targeting `3331` bypasses the in-container nginx layer and its CSP/rate-limit/security headers.
> - **Do NOT duplicate or relax the container CSP** at the edge - `docker/nginx.conf` owns that policy. Edge CSP injection typically results in browsers seeing two CSP headers and applying the intersection, which silently breaks new features on upgrade.
> - For auto-TLS alternatives (Let's Encrypt handled by the proxy itself), see [`docker/examples/caddy/Caddyfile`](../../docker/examples/caddy/Caddyfile) and [`docker/examples/traefik/docker-compose.yml`](../../docker/examples/traefik/docker-compose.yml).

```nginx
# /etc/nginx/sites-available/your-app
# HTTP → HTTPS redirect only. No other content served on :80.
server {
    listen 80;
    listen [::]:80;
    server_name your-domain.com;
    return 301 https://$host$request_uri;
}

# TLS-terminating server. Proxies all traffic to the container on 127.0.0.1:3330.
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name your-domain.com;

    # TLS certificates (e.g., from certbot --nginx or your own CA)
    ssl_certificate     /etc/letsencrypt/live/your-domain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/your-domain.com/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers on;

    # Edge security headers. `always` ensures they are applied to error responses too.
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains; preload" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "DENY" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;

    # Proxy everything (frontend + /api + /ws) to the container's public port.
    location / {
        proxy_pass http://127.0.0.1:3330;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
    }

    # WebSocket upgrade path - same upstream, plus Upgrade/Connection headers.
    location /ws {
        proxy_pass http://127.0.0.1:3330;
        proxy_http_version 1.1;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        "upgrade";
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
    }
}
```

**`X-Forwarded-For` is replaced, not extended.** The edge is the first proxy a visitor reaches, so what it sees (`$remote_addr`) is the visitor's address. With `$proxy_add_x_forwarded_for` a visitor could send this header with an address of their choice, and rate limits and the audit log could take that one. If a load balancer stands in front of the edge, first let nginx take the real address from it with `set_real_ip_from <its address>` and `real_ip_header X-Forwarded-For`. `$remote_addr` is then the visitor's address again.

**Narrow `server.trustedProxies` to your own proxies.** `deploy:local-prod`, and a container that writes its own config on its first start, trust the whole private range (`10.0.0.0/8`, `172.16.0.0/12` and `192.168.0.0/16`), because neither can know where your proxy is. In that setting, the app takes every private address in `X-Forwarded-For` for a proxy and skips it. If a proxy extends the header instead of replacing it, somebody on your own network can put another address before theirs, and the app uses that one. With the edge on the same host as the container, this is enough:

```json
{
	"server": {
		"trustedProxies": ["127.0.0.0/8", "::1/128", "172.16.0.0/12"]
	}
}
```

Docker usually takes its networks from `172.16.0.0/12`, but it can also use `192.168.x.x`. Check yours with `docker network inspect <network>`, and add its subnet if it's outside that range. Afterward, sign in from another device and check that the audit log shows that device's address.

Add the address of each other proxy, such as `192.168.1.10/32`, and not its whole network.

After reloading nginx, verify end-to-end:

```bash
curl -sI http://your-domain.com             # → HTTP/1.1 301 Moved Permanently
curl -sI https://your-domain.com            # → HTTP/2 200 + Strict-Transport-Security header
curl -sf https://your-domain.com/api/v1/health   # → {"status":"ok",...}
```

---

## Database Setup

### **SQLite/libSQL (Default)**

Spernakit uses a SQLite/libSQL database by default. Configure it in `config/{appname}.json`:

```json
{
	"database": {
		"url": "file:./data/your-app.db"
	}
}
```

### **Database Schema Management**

```bash
# Generate a new migration after schema changes
bun run db:generate

# Apply migrations (safe, transaction-wrapped)
bun run db:migrate

# Create the first accounts by hand. The app's first start does the same.
bun run --cwd backend db:seed
```

In production this needs `security.firstSignInsFolder`, see [The first sign-ins](#the-first-sign-ins).

### **Database Backup Strategy**

The application takes its own backups. Do not `cp` the live database file: under WAL mode a copy taken while the app is running can be inconsistent.

The built-in schedule is configured under `database.backup` in the app config:

| Setting         | Default     | Meaning                                               |
| --------------- | ----------- | ----------------------------------------------------- |
| `enabled`       | `true`      | Take scheduled backups                                |
| `intervalHours` | `24`        | Hours between backups                                 |
| `retentionDays` | `30`        | Age after which a backup is deleted                   |
| `encrypt`       | `true`      | Encrypt with `security.backupEncryptionKey` (`.enc`)  |
| `compress`      | `false`     | Gzip before encrypting (`.gz`)                        |
| `location`      | `./backups` | Directory inside the container, mounted from the host |

In the production compose file that directory is `${BACKUPS_ROOT}/${APP_SLUG}` on the host. Backups kept only there are lost with the host, so copy the finished archives to another machine on a schedule:

```bash
# Add with: crontab -e
# Encryption on (the default): copy encrypted archives only.
30 2 * * * rsync -a --delete --include='*.backup.db.enc' --include='*.backup.db.gz.enc' --exclude='*' /opt/backups/my-app/ backup-host:/srv/backups/my-app/
# Encryption off: copy every finished archive, never the staging folder.
30 2 * * * rsync -a --delete --include='*.backup.db' --include='*.backup.db.gz' --exclude='*' /opt/backups/my-app/ backup-host:/srv/backups/my-app/
```

Use the line that matches `encrypt`. A backup, restore or key rotation works in `.staging/` inside the backup directory. That folder is owner-only and holds the unencrypted snapshot and any gzip or decrypted copy while a job runs. Only the finished archive is moved out of it, by rename, so the directory itself only ever holds finished archives. Never copy `.staging/`. If the app is killed, crashes or loses power during a job, that job's folder in `.staging/` can still hold unencrypted data. The next backup, restore or rotation removes it. To clear it sooner, delete the folders in `.staging/` while the app is stopped. The app keeps the backup directory itself owner-only, repairing it before each job. It refuses the job if it cannot, if the directory or `.staging` is a link or junction, or if another account owns either one. It also refuses a backup directory reached through a link anywhere in its path, including a linked folder above it: the directory's real path must be the configured one. On macOS, where `/tmp` is a link to `/private/tmp`, that means configuring the `/private/...` path. So set `location` to the real directory rather than a link to it, and make sure the directory belongs to the user the app runs as (`bun` in the container). Run the off-host copy as that user or as root. On Linux and macOS the app also refuses the job if any folder above the backup directory is owned by another account (other than root) or can be written by other accounts without the sticky bit, because such a folder lets them swap the backup directory out. In the container that chain is `/app` and `/`, both root-owned and not writable by others. On Windows the app checks the backup directory itself (its owner, that it is not a link, and that only the app's account can reach it, refusing any access entry it cannot classify, such as a conditional one) but does not enforce the folders above it. Windows' default permissions on non-system drives such as `D:\` and in the user's Temp folder let other signed-in accounts write, so checking them would stop backups on every usual layout. On a Windows host, put the backup directory under a folder that no other account can write to, such as one in the app account's profile with inherited permissions removed. The app does not refuse a backup over this. It logs an advisory once per run for each such folder: "Advisory (Windows does not enforce parent folders): a folder above the backup directory lets other accounts change it; move the backup directory under a folder only this account can write". The advisory names the folder and each account (by SID) that can add, delete or rewrite entries in it. SYSTEM, Administrators, TrustedInstaller and the app's own account are not reported. A folder with access entries the check cannot classify gets a second advisory saying its write access is unverified. Neither advisory means the folder was checked and found safe. If the app runs elevated on Windows Server, or where policy makes the Administrators group the default owner, new folders are owned by Administrators rather than the app's account, and backups refuse. Create the backup directory as the app's account first. On a filesystem that ignores permission changes, such as a Docker Desktop bind mount from a Windows host, the repair cannot work, so backups fail with an "owner-only" error rather than staging data where other users could read it. Keep the backup directory on a native filesystem there, such as a named volume. Before a restore replaces the database, it publishes an emergency copy the same way, as `emergency-<time>.backup.db` with the same compression and encryption as a scheduled backup. If that copy cannot be kept, the restore does not start. With encryption on, the backup list only shows encrypted archives. Plaintext archives from before encryption was turned on are no longer listed, but retention still deletes them as they age out.

Keep `security.backupEncryptionKey` somewhere other than the backup destination. An encrypted backup is useless without it.

---

## Security Configuration

### **Environment Variables for Secrets**

In production deployments (Docker, Kubernetes), inject security secrets via environment variables; a set variable overrides the value in the config file. The config loader derives env var names from your app's slug (`app.slug` in `defaults.json`), uppercased with hyphens replaced by underscores:

| Environment Variable                   | Config Path                     | Description                              |
| -------------------------------------- | ------------------------------- | ---------------------------------------- |
| `{SLUG_UPPER}_JWT_PRIVATE_KEY`         | `security.jwtPrivateKey`        | EC P-256 private key (PEM)               |
| `{SLUG_UPPER}_JWT_PUBLIC_KEY`          | `security.jwtPublicKey`         | EC P-256 public key (PEM)                |
| `{SLUG_UPPER}_JWT_REFRESH_PRIVATE_KEY` | `security.jwtRefreshPrivateKey` | EC P-256 refresh private key (PEM)       |
| `{SLUG_UPPER}_JWT_REFRESH_PUBLIC_KEY`  | `security.jwtRefreshPublicKey`  | EC P-256 refresh public key (PEM)        |
| `{SLUG_UPPER}_COOKIE_SECRET`           | `security.cookieSecret`         | Cookie signing secret (min 32 chars)     |
| `{SLUG_UPPER}_ENCRYPTION_KEY`          | `security.encryptionKey`        | Data encryption key (64 hex chars)       |
| `{SLUG_UPPER}_API_KEY`                 | `security.applicationApiKey`    | API authentication key (min 32 chars)    |
| `{SLUG_UPPER}_BACKUP_ENCRYPTION_KEY`   | `security.backupEncryptionKey`  | Backup encryption key (64 hex chars)     |
| `{SLUG_UPPER}_MFA_PRIVATE_KEY`         | `security.mfaPrivateKey`        | EC P-256 MFA challenge private key (PEM) |
| `{SLUG_UPPER}_MFA_PUBLIC_KEY`          | `security.mfaPublicKey`         | EC P-256 MFA challenge public key (PEM)  |
| `{SLUG_UPPER}_ALERTING_WEBHOOK_SECRET` | `alerting.webhook.secret`       | Alert webhook HMAC-SHA256 signing secret |

The full list, including the `*_PREVIOUS` rotation variables, is in
`backend/src/config/configSecrets.ts`.

For an app with slug `spernakit`, the variables are `SPERNAKIT_JWT_PRIVATE_KEY`, `SPERNAKIT_COOKIE_SECRET`, etc. For slug `my-app`, they become `MY_APP_JWT_PRIVATE_KEY`, etc.

**Docker Compose Example:**

```yaml
services:
    spernakit:
        image: '${APP_IMAGE:?APP_IMAGE is required}'
        environment:
            - SPERNAKIT_JWT_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\n...
            - SPERNAKIT_JWT_PUBLIC_KEY=-----BEGIN PUBLIC KEY-----\n...
            - SPERNAKIT_JWT_REFRESH_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\n...
            - SPERNAKIT_JWT_REFRESH_PUBLIC_KEY=-----BEGIN PUBLIC KEY-----\n...
            - SPERNAKIT_COOKIE_SECRET=CHANGE_ME-cookie-secret-min-32-characters
            - SPERNAKIT_ENCRYPTION_KEY=CHANGE_ME-64-character-hex-key
            - SPERNAKIT_API_KEY=CHANGE_ME-api-key-min-48-characters
```

**Kubernetes Example:**

```yaml
apiVersion: v1
kind: Secret
metadata:
    name: spernakit-secrets
type: Opaque
stringData:
    SPERNAKIT_JWT_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\n...'
    SPERNAKIT_JWT_PUBLIC_KEY: '-----BEGIN PUBLIC KEY-----\n...'
    SPERNAKIT_JWT_REFRESH_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\n...'
    SPERNAKIT_JWT_REFRESH_PUBLIC_KEY: '-----BEGIN PUBLIC KEY-----\n...'
    SPERNAKIT_COOKIE_SECRET: 'your-secure-cookie-secret'
    SPERNAKIT_ENCRYPTION_KEY: '0123456789abcdef...'
    SPERNAKIT_API_KEY: 'your-secure-api-key'
```

**Generating Secure Secrets:**

```bash
# Generate all secrets automatically
bun run generate-keys

# Or generate individual secrets with OpenSSL
openssl rand -base64 48  # For JWT secrets
openssl rand -hex 32     # For encryption key
```

### **SSL/HTTPS Setup**

The Spernakit Docker container runs nginx in HTTP-only mode by design. An external reverse proxy or load balancer in front of the container handles TLS termination. This means:

- **Separation of concerns**: TLS management stays out of the application
- **Flexibility**: Pick any reverse proxy that fits your infrastructure
- **Auto-TLS**: Proxies like Caddy or Traefik provision and renew certificates for you

#### **Container Architecture**

```
[Client] --HTTPS--> [Reverse Proxy] --HTTP--> [Spernakit Container :3330]
                            (TLS termination)        (nginx + backend)
```

The nginx instance inside the container listens on the configured port (default 3330) and serves HTTP traffic. The backend still applies security headers like HSTS, but they only matter once traffic reaches the client over HTTPS.

#### **Recommended Reverse Proxy Options**

**Option 1: Caddy (Recommended for Auto-TLS)**

Caddy automatically provisions and renews Let's Encrypt certificates:

```bash
# Install Caddy
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.gz' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install caddy
```

Example Caddyfile (`/etc/caddy/Caddyfile`):

```caddy
your-domain.com {
    reverse_proxy localhost:3330
}
```

**Option 2: Traefik**

Traefik integrates well with Docker and provides automatic certificate management:

See `docker/examples/traefik/docker-compose.yml` (Traefik v3.8, `--api.insecure=false`). Traefik supports only its newest minor versions; before you deploy, compare the tag with [its table of supported releases](https://doc.traefik.io/traefik/deprecation/releases/).

**Option 3: Nginx Proxy Manager**

For a web UI, Nginx Proxy Manager manages reverse proxy configurations and SSL certificates through a browser interface.

Visit: https://nginxproxymanager.com/

#### **Example Configurations**

See the `docker/examples/` directory for ready-to-use reverse proxy configurations:

- `docker/examples/caddy/Caddyfile` - Caddy configuration with auto-TLS
- `docker/examples/traefik/docker-compose.yml` - Traefik setup with Let's Encrypt

#### **Important: Secure Cookies**

When deploying behind HTTPS, ensure your configuration has `cookieSecure` set to `true`:

```json
{
	"security": {
		"cookieSecure": true
	}
}
```

The application logs a startup warning if HSTS headers are enabled while `cookieSecure` is `false` - that combination is a security misconfiguration.

#### **Traditional Setup (Direct nginx)**

If you're running nginx directly on the host (not in a container) and want to handle TLS at the nginx level:

```bash
# Using Let's Encrypt with Certbot
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d your-domain.com
```

### **Firewall Configuration**

```bash
# Configure UFW (Ubuntu)
sudo ufw allow ssh
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

### **Security Headers**

Security headers are implemented via the `securityHeadersPlugin` Elysia plugin in `backend/src/plugins/securityHeaders.ts`. This plugin automatically adds CSP, HSTS, and other security headers to all responses.

---

## Monitoring & Logging

### **Application Monitoring**

The `logger` utility in `backend/src/utils/logger.ts` handles logging. It uses Pino for structured JSON logging with file rotation, is configured via JSON config, and writes leveled output to the console and rotating log files.

### **Health Checks**

```bash
# Create health check script
#!/bin/bash
# health-check.sh
curl -f http://127.0.0.1:3330/api/v1/health || exit 1
curl -f http://localhost:3330 || exit 1
```

### **Process Management**

The Elysia backend runs directly under Bun. For production, use Docker with supervisord (included in the monolithic container), or a process manager like systemd:

```bash
# Direct start of the backend (`bun run start` is the development launcher)
bun run --cwd backend start

# Or via Docker
bun run docker:up
```

---

## Troubleshooting

### **Common Deployment Issues**

**Port binding errors:**

```bash
# Check what's using the port
sudo lsof -i :3331
sudo kill -9 <PID>
```

**Database connection issues:**

```bash
# Test database connection
ls -la ./data
```

**Permission errors:**

```bash
# Fix file permissions
sudo chown -R www-data:www-data /var/www/html
sudo chmod -R 755 /var/www/html
```

**Memory issues:**

```bash
# Check memory usage
free -h
# Increase swap if needed
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
```

---

## Additional Resources

- [**Troubleshooting Guide**](TROUBLESHOOTING.md) - Common issues and solutions
- [**Security Best Practices**](SECURITY.md) - Security guide
- [**Developer Guide**](DEVELOPMENT.md) - Development patterns and practices

---

If a deployment step fails, start with the [Troubleshooting Guide](TROUBLESHOOTING.md).
