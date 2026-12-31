# Configuration Guide

This guide explains Spernakit's configuration system and how to manage application settings.

## Table of Contents

1. [Configuration Method](#configuration-method)
2. [JSON Configuration](#json-configuration)
3. [Security Keys](#security-keys)
4. [Configuration Schema](#configuration-schema)
5. [Environment-Specific Configuration](#environment-specific-configuration)
6. [Troubleshooting](#troubleshooting)

---

## Configuration Method

Spernakit uses **JSON configuration files** as the single source of truth for all configuration.

### Why JSON Config?

One file holds every setting, and the same format works for development and Docker
deployments. The loader validates the config against a schema and fills in defaults, so
typos surface at startup instead of at runtime. Config changes are also easy to track in
version control, as long as you keep secrets out of committed files.

### No `.env` Files

Spernakit **does not use `.env` files**. Bun's automatic `.env` loading is disabled via `bunfig.toml`:

```toml
# Disable automatic .env file loading
env = false
```

With that disabled, every setting comes from the JSON config. Bun never picks up a stray
`.env` file, so there is no accidental `.env` usage in any environment.

---

## JSON Configuration

### Location

Configuration files are stored in the `config/` directory:

```
config/
├── {appname}.json                  # Your application config
├── {appname}.json.backup.*         # Automatic backups
├── {appname}.secrets.json          # Optional split-secrets file (gitignored) — see "Secrets File (split pattern)"
└── {appname}.secrets.json.example  # Tracked companion declaring the secrets file's key shape
```

### Quick Start

**Option 1: Automated Setup**

```bash
# Run interactive setup
bun run setup

# This creates config/{appname}.json with:
# - Your app name, slug, and description
# - Custom ports
# - Secure cryptographic keys
```

**Option 2: Generate from Defaults**

```bash
# Generate config with secure keys
bun run generate-keys

# Edit config/{appname}.json as needed
```

**Option 3: Manual Creation**

```bash
# Copy defaults
cp backend/src/config/defaults.json config/spernakit.json

# Generate secure keys
bun run generate-keys

# Edit config/spernakit.json
```

The app reads only `config/<slug>.json`, where `<slug>` is `app.slug` in
`backend/src/config/defaults.json`. In a fresh template checkout that is `spernakit`. In a derived app,
use its own slug in every command in this guide that names `config/spernakit.json`.

### Configuration File Structure

```json
{
	"_comment": "Application configuration - DO NOT commit with production secrets!",

	"app": {
		"description": "My awesome application",
		"name": "My Application",
		"securityContact": "",
		"slug": "myapp"
	},

	"audit": {
		"enabled": true,
		"ipWhitelist": ["127.0.0.1", "::1"]
	},

	"cors": {
		"allowNoOrigin": false,
		"allowedOrigins": [],
		"frontendDevOrigins": ["http://localhost:3330"]
	},

	"database": {
		"allowDbPush": false,
		"backup": {
			"compress": false,
			"enabled": true,
			"encrypt": true,
			"intervalHours": 24,
			"location": "./backups",
			"retentionDays": 30
		},
		"dialect": "sqlite",
		"integrityCheck": {
			"enabled": true,
			"intervalHours": 6,
			"mode": "quick"
		},
		"ssl": {
			"enabled": false,
			"rejectUnauthorized": true
		},
		"url": "file:./data/spernakit.db",
		"vacuum": {
			"enabled": true,
			"intervalHours": 24
		}
	},

	"email": {
		"retryAttempts": 2,
		"retryDelayMs": 1000
	},

	"healthCheck": {
		"enabled": true,
		"interval": 300,
		"retentionDays": 30,
		"thresholds": {
			"auth": { "critical": 500, "warn": 100 },
			"db": { "critical": 500, "warn": 100 },
			"fs": { "critical": 200, "warn": 50 },
			"memory": { "critical": 95, "warn": 90 }
		}
	},

	"metrics": {
		"collectionIntervalMs": 60000
	},

	"oauth": {
		"github": {
			"callbackUrl": "",
			"clientId": "",
			"clientSecret": "",
			"clientSecretRef": "",
			"enabled": false
		},
		"google": {
			"callbackUrl": "",
			"clientId": "",
			"clientSecret": "",
			"clientSecretRef": "",
			"enabled": false
		},
		"microsoft": {
			"callbackUrl": "",
			"clientId": "",
			"clientSecret": "",
			"clientSecretRef": "",
			"enabled": false,
			"tenantId": "common"
		}
	},

	"rateLimit": {
		"authEnabled": true,
		"enabled": true,
		"maxRequests": 100,
		"windowMs": 900000
	},

	"roles": {
		"ADMIN": {
			"description": "Application administration, user management",
			"label": "Administrator"
		},
		"MANAGER": {
			"description": "Team and workspace member management",
			"label": "Manager"
		},
		"OPERATOR": {
			"description": "Standard operations, data entry and modification",
			"label": "Operator"
		},
		"SYSOP": {
			"description": "System administration, cross-workspace access",
			"label": "System Operator"
		},
		"VIEWER": {
			"description": "Read-only access to permitted resources",
			"label": "Viewer"
		}
	},

	"security": {
		"applicationApiKey": "your-48-character-api-key",
		"authCookieName": "myapp_token",
		"bcryptRounds": 12,
		"cookieMaxAge": 900000,
		"cookieSecret": "your-32-character-cookie-secret",
		"encryptionKey": "your-64-character-hex-encryption-key",
		"firstSignInsFolder": "/srv/myapp-first-sign-ins",
		"impersonationEnabled": true,
		"jwtExpiresIn": "15m",
		"jwtPrivateKey": "-----BEGIN PRIVATE KEY-----\n...",
		"jwtPublicKey": "-----BEGIN PUBLIC KEY-----\n...",
		"jwtRefreshExpiresIn": "7d",
		"jwtRefreshPrivateKey": "-----BEGIN PRIVATE KEY-----\n...",
		"jwtRefreshPublicKey": "-----BEGIN PUBLIC KEY-----\n..."
	},

	"server": {
		"backendPort": 3331,
		"frontendPort": 3330,
		"frontendUrl": "http://localhost:3330",
		"host": "0.0.0.0",
		"nodeEnv": "production",
		"timezone": "UTC",
		"trustProxy": false
	},

	"storage": {
		"adapter": "local",
		"allowedMimeTypes": [
			"image/jpeg",
			"image/png",
			"image/gif",
			"image/webp",
			"application/pdf",
			"text/plain",
			"text/csv",
			"application/json"
		],
		"maxFileSize": 10485760,
		"s3": {
			"accessKeyId": "",
			"bucket": "",
			"endpoint": "",
			"region": "",
			"secretAccessKey": ""
		}
	},

	"testing": {
		"crawlContentMinLength": 50,
		"crawlInteractionDelay": 400,
		"crawlLoginEmail": "",
		"crawlLoginPassword": "",
		"crawlMaxDepth": 6,
		"crawlPageSettleDelay": 500,
		"crawlTimeout": 30000
	},

	"tokenCleanup": {
		"enabled": true,
		"intervalHours": 6,
		"minimumIntervalHours": 1
	},

	"websocket": {
		"maxConnectionsPerIp": 50,
		"maxConnectionsPerUser": 10,
		"maxPayload": 1048576,
		"rateLimitWindow": 60000
	}
}
```

### First sign-ins of a new installation

`security.firstSignInsFolder` is the full path of an existing folder outside the application. The first start
of a production installation writes the generated passwords of its first accounts there, into a file that only
the account of the server can read. It ships empty, and then that first start stops and says so. Development
and installations that have accounts never read it. See
[The first sign-ins](DEPLOYMENT.md#the-first-sign-ins).

### Crawl login credentials

`testing.crawlLoginEmail` and `testing.crawlLoginPassword` ship blank on purpose. `defaults.json`
is tracked, so it must never carry a concrete credential; leave both keys empty and `crawltest`
resolves them per key from the SYSOP account the development seed creates
(`backend/src/utils/auth/passwordGenerator.ts`). Setting either key in your gitignored
`config/{appname}.json` — or in `config/testing.local.json` — overrides just that key.

Two cases have no fallback and stop the crawl with a non-zero exit before it starts: a seed that
defines no SYSOP user, and `server.nodeEnv` set to `production`, where the seed generates a random
password that must be changed at the first sign-in, for every account. There, sign in once with an account for
the crawl, choose its password, and configure both keys. `crawltest` never falls back to
crawling anonymously, because an unauthenticated crawl reaches only the public routes and reports
a shallow pass.

---

## Security Keys

### Generating Secure Keys

**Automatic Generation:**

```bash
# Generate all security keys
bun run generate-keys

# This generates:
# - jwtPrivateKey / jwtPublicKey (EC P-256 key pair, PEM format)
# - jwtRefreshPrivateKey / jwtRefreshPublicKey (EC P-256 key pair, PEM format)
# - mfaPrivateKey / mfaPublicKey (EC P-256 key pair, PEM format)
# - encryptionKey (64 hex characters)
# - backupEncryptionKey (64 hex characters)
# - cookieSecret (32 characters)
# - applicationApiKey (48 characters)
```

**Generating one key group:**

Pass `--only` to rewrite a single group and leave the rest of the config untouched. Use this when
one field is missing or has to be replaced; regenerating everything to fill one gap logs every user
out and orphans encrypted data.

```bash
bun run generate-keys -- --only mfa
bun run generate-keys -- --only backup-encryption-key,cookie-secret
```

Group names: `app-api-key`, `backup-encryption-key`, `cookie-secret`, `encryption-key`, `jwt`,
`jwt-refresh`, `mfa`. The script prints what each selected group destroys before it writes, and only
for groups that already hold a real value.

**Key Requirements:**

| Key                    | Format                   | Purpose                    |
| ---------------------- | ------------------------ | -------------------------- |
| `jwtPrivateKey`        | EC P-256 PEM private key | JWT token signing (ES256)  |
| `jwtPublicKey`         | EC P-256 PEM public key  | JWT token verification     |
| `jwtRefreshPrivateKey` | EC P-256 PEM private key | Refresh token signing      |
| `jwtRefreshPublicKey`  | EC P-256 PEM public key  | Refresh token verification |
| `mfaPrivateKey`        | EC P-256 PEM private key | MFA challenge signing      |
| `mfaPublicKey`         | EC P-256 PEM public key  | MFA challenge verification |
| `encryptionKey`        | 64 hex chars             | Data encryption (AES-256)  |
| `backupEncryptionKey`  | 64 hex chars             | Backup file encryption     |
| `cookieSecret`         | 32+ chars                | Cookie signing             |
| `applicationApiKey`    | 48+ chars                | API authentication         |

### Key Rotation

Rotate one key group at a time. JWT rotation invalidates sessions, while field encryption uses a
current/previous migration window so database ciphertext remains readable throughout maintenance.

**Production Key Rotation:**

```bash
# 1. Backup current config
cp config/spernakit.json config/spernakit.json.backup

# 2. Put the old security.encryptionKey in security.encryptionKeyPrevious

# 3. Generate only a new current field-encryption key
FORCE_KEY_GENERATION=true bun run generate-keys -- --only encryption-key

# 4. With the app stopped, atomically re-encrypt every shared-helper database field
bun run security:rotate-field-encryption

# 5. Start and validate, then remove encryptionKeyPrevious and restart
```

Scope the rotation with `--only` when the reason for rotating covers one key group. Rotating
`cookie-secret` alone leaves encrypted data readable and keeps sessions alive, but OAuth logins
already in flight fail, because the state and PKCE binding derived from the old secret no longer
verifies.

If the field rotation command fails, it changes no rows: restore the old key as current and remove
the new key. After a successful rotation, rollback requires restoring the database backup and old
config together. The command reports row counts only and never prints plaintext or key material.

## Secrets File (split pattern)

The keys above are the app's **own** cryptographic material and live inline in `config/{appname}.json`.
**Operator-provided third-party credentials** — external API keys, provider tokens, integration
secrets — can instead live in an optional sibling file, `config/{appname}.secrets.json`, loaded by
`backend/src/config/configSecretsFile.ts`:

- The file is freeform nested JSON (string leaves are secrets) and is gitignored by `/config/*.json`;
  the tracked `config/{appname}.secrets.json.example` declares its key shape with placeholders, and
  `bun run check:secrets-shape` fails when the two files declare different keys.
- `initializeConfig()` loads it into a **sealed namespace separate from the main config**. Values are
  read at the use site with `getSecret('dot.path')` / `requireSecret('dot.path')`; they never appear
  in `getConfig()`, admin UIs, runtime snapshots, or audit details.
- Config fields ending in `Ref` (e.g. `oauth.github.clientSecretRef`) are **dot-path pointers** into
  the namespace. A non-empty `*Ref` takes precedence over its inline sibling and must resolve: startup
  fails with the full list of dangling refs (`assertSecretRefsResolve`), so a typo in a ref is a boot
  error rather than a runtime 500. An empty `*Ref` means "inline value, as before".
- A missing secrets file is normal (empty namespace). A file that exists but is not a JSON object, or
  is not valid JSON, aborts startup. The error names the file and never quotes its content.

```json
// config/{appname}.secrets.json
{
	"integrations": {
		"exampleProvider": { "apiKey": "..." }
	},
	"oauth": {
		"github": { "clientSecret": "gho_..." }
	}
}
```

```json
// config/{appname}.json — point at the secret instead of inlining it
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

Choose the split file when a secret is third-party (external lifecycle), operator-owned (differs per
deployment), optional (feature is off when the key is absent), or growing (new providers without
schema changes). See `docs/template/STACK.md` "Secrets file pattern" for the inline-vs-split rule.

---

## Configuration Schema

### Application Identity (`app`)

```json
{
	"app": {
		"description": "...", // Application description
		"name": "My Application", // Display name
		"securityContact": "mailto:security@example.com", // Where to report a security problem; may be empty
		"slug": "myapp" // URL-safe identifier (lowercase, no spaces)
	}
}
```

`/.well-known/security.txt` tells people where to report a security problem with your app. Set `securityContact` to a
`mailto:` address that receives mail or to an `https:` page. Any other value, and an address under `.local`, stops the app at startup. When it's
empty or missing, the app serves no such file and the path answers 404. Setup leaves it empty in a new app, because
Spernakit's own contact would send reports about your app to Spernakit; `check:drift` fails while a derived app still has
that one.

### Server Configuration (`server`)

```json
{
	"server": {
		"backendPort": 3331, // Backend API port
		"frontendPort": 3330, // Frontend server port
		"frontendUrl": "http://...", // Frontend URL (for CORS, redirects)
		"host": "127.0.0.1", // Local default; use 0.0.0.0 only when remote access is intended
		"nodeEnv": "production", // Environment: development/production
		"timezone": "UTC", // Server timezone
		"trustProxy": false // Trust X-Forwarded-* headers
	}
}
```

The default loopback bind keeps development servers off the local network. Set `host` to
`0.0.0.0` only for an intentional container or remote-access deployment, and apply the
authentication, proxy, and production configuration described in
[DEPLOYMENT.md](DEPLOYMENT.md).

### Database Configuration (`database`)

```json
{
	"database": {
		"allowDbPush": false, // Allow drizzle db push (dev only)
		"backup": {
			"compress": false, // Compress backup files
			"enabled": true, // Enable automatic backups
			"encrypt": true, // Encrypt backup files
			"intervalHours": 24, // Backup interval
			"location": "./backups", // Backup storage path
			"retentionDays": 30 // Days to keep backups
		},
		"dialect": "sqlite", // Keep "sqlite": startup rejects "postgres" (KNOWN_ISSUES.md)
		"integrityCheck": {
			"enabled": true, // Enable integrity checks
			"intervalHours": 6, // Check interval
			"mode": "quick" // Check mode
		},
		"ssl": {
			"enabled": false, // Unused while the runtime is SQLite only
			"rejectUnauthorized": true // Reject unauthorized certs
		},
		"url": "file:./data/spernakit.db", // Database file path
		"vacuum": {
			"enabled": true, // Enable automatic VACUUM
			"intervalHours": 24 // VACUUM interval
		}
	}
}
```

### CORS Configuration (`cors`)

```json
{
	"cors": {
		"allowNoOrigin": false, // Allow requests with no Origin header
		"allowedOrigins": [], // Additional allowed origins
		"frontendDevOrigins": ["http://localhost:3330"] // Dev server origins
	}
}
```

### API Keys (`apiKeys`)

```json
{
	"apiKeys": {
		"maxPerUser": 10 // Max working API keys per user (minimum 1); expired and revoked keys don't count
	}
}
```

### Audit Configuration (`audit`)

```json
{
	"audit": {
		"enabled": true, // Enable audit logging
		"ipWhitelist": [] // IPs excluded from audit logging
	}
}
```

### Email Configuration (`email`)

```json
{
	"email": {
		"retryAttempts": 2, // Number of retry attempts for failed sends
		"retryDelayMs": 1000 // Delay between retries (milliseconds)
	}
}
```

> **Note:** SMTP connection settings (host, port, user, pass, from, secure) are stored in the database settings table, not in the JSON config file. They are managed through the application's admin UI.

### Storage Configuration (`storage`)

```json
{
	"storage": {
		"adapter": "local", // Storage adapter (local/s3)
		"allowedMimeTypes": [
			// Permitted upload MIME types
			"image/jpeg",
			"image/png",
			"image/gif",
			"image/webp",
			"application/pdf",
			"text/plain",
			"text/csv",
			"application/json"
		],
		"maxFileSize": 10485760, // Max file size in bytes (10MB)
		"s3": {
			"accessKeyId": "", // S3 access key
			"bucket": "", // S3 bucket name
			"endpoint": "", // S3 endpoint URL
			"region": "", // S3 region
			"secretAccessKey": "" // S3 secret key
		}
	}
}
```

### OAuth Configuration (`oauth`)

```json
{
	"oauth": {
		"github": {
			"callbackUrl": "", // GitHub OAuth callback URL
			"clientId": "", // GitHub OAuth client ID
			"clientSecret": "", // GitHub OAuth client secret (inline)
			"clientSecretRef": "", // Or a dot-path into config/{appname}.secrets.json, e.g. "oauth.github.clientSecret"
			"enabled": false // Enable GitHub OAuth
		},
		"google": {
			"callbackUrl": "", // Google OAuth callback URL
			"clientId": "", // Google OAuth client ID
			"clientSecret": "", // Google OAuth client secret (inline)
			"clientSecretRef": "", // Or a dot-path into the secrets file
			"enabled": false // Enable Google OAuth
		},
		"microsoft": {
			"callbackUrl": "", // Microsoft OAuth callback URL
			"clientId": "", // Microsoft OAuth client ID
			"clientSecret": "", // Microsoft OAuth client secret (inline)
			"clientSecretRef": "", // Or a dot-path into the secrets file
			"enabled": false, // Enable Microsoft OAuth
			"tenantId": "common" // Azure AD tenant ID
		}
	}
}
```

A non-empty `clientSecretRef` wins over `clientSecret` and must resolve at startup (see "Secrets
File (split pattern)"). DB-stored provider settings from the admin UI still take precedence over
either file-based value.

`callbackUrl` is the address people open the app at, followed by
`/api/v1/auth/oauth/<provider>/callback`. In development that is
`http://localhost:3330/api/v1/auth/oauth/github/callback` for GitHub. Register exactly the same address
with the provider. After sign-in the browser returns to `server.frontendUrl`, so that must be the
app's address too.

### Roles Configuration (`roles`)

```json
{
	"roles": {
		"ADMIN": {
			"description": "Application administration, user management",
			"label": "Administrator"
		},
		"MANAGER": {
			"description": "Team and workspace member management",
			"label": "Manager"
		},
		"OPERATOR": {
			"description": "Standard operations, data entry and modification",
			"label": "Operator"
		},
		"SYSOP": {
			"description": "System administration, cross-workspace access",
			"label": "System Operator"
		},
		"VIEWER": {
			"description": "Read-only access to permitted resources",
			"label": "Viewer"
		}
	}
}
```

### Metrics Configuration (`metrics`)

```json
{
	"metrics": {
		"collectionIntervalMs": 60000 // Collection interval (60 seconds)
	}
}
```

### Token Cleanup (`tokenCleanup`)

```json
{
	"tokenCleanup": {
		"enabled": true, // Enable expired token cleanup
		"intervalHours": 6, // Cleanup interval
		"minimumIntervalHours": 1 // Minimum interval between cleanups
	}
}
```

### Rate Limiting (`rateLimit`)

```json
{
	"rateLimit": {
		"authEnabled": true, // Enable auth-endpoint rate limiting (independent of `enabled`)
		"enabled": true, // Enable global rate limiting
		"maxRequests": 100, // Max requests per window
		"windowMs": 900000 // Time window (15 minutes)
	}
}
```

`enabled` controls the global API limiter. `authEnabled` independently controls the auth-specific limiter (`/api/v1/auth/*` mutating endpoints). Dev environments commonly disable `authEnabled` to prevent lockouts during scripted multi-role test runs while keeping the global limiter on. Production should leave both `true`.

Three limits per user stay on with both switches off, and their numbers are fixed: tries at the current password (changing the password or email, setting up MFA), tries at an MFA code while signed in (disabling MFA, replacing recovery codes), and tries at an MFA code when signing in.

### Health Checks (`healthCheck`)

```json
{
	"healthCheck": {
		"enabled": true, // Enable health monitoring
		"interval": 300, // Check interval in SECONDS (300 = 5 minutes), not milliseconds
		"retentionDays": 30, // Keep history for N days
		"thresholds": {
			"auth": { "critical": 500, "warn": 100 },
			"db": { "critical": 500, "warn": 100 },
			"fs": { "critical": 200, "warn": 50 },
			"memory": { "critical": 95, "warn": 90 }
		}
	}
}
```

Threshold values for `auth`, `db`, and `fs` are response-time limits in milliseconds. The `memory` thresholds are fractions of the memory the process is allowed: resident set against the container limit when there is one, against the host total otherwise. Their setting keys are still named `memoryHeapDegradedThreshold` and `memoryHeapUnhealthyThreshold`, which is what they were called when the check compared heap sizes.

### Alerting (`alerting`)

Controls how health-check alerts are delivered.

```json
{
	"alerting": {
		"cooldownMinutes": 15, // Minutes between reminders for an open alert; 0 sends it once
		"email": {
			"enabled": false, // Send alert emails
			"recipients": [] // Email addresses to notify
		},
		"inApp": {
			"enabled": true // Create in-app notifications for alerts
		},
		"webhook": {
			"enabled": false, // POST alerts to an external webhook
			"headers": {}, // Extra headers to send with webhook requests
			"secret": "", // Shared secret for webhook signing
			"timeoutMs": 5000, // Webhook request timeout (milliseconds)
			"url": "" // Webhook URL (empty string disables)
		}
	}
}
```

A check that goes degraded or unhealthy keeps one open alert for as long as the condition lasts. The first alert is sent at once. After that, `cooldownMinutes` sets how often a reminder is sent from that same alert, measured from its last successful delivery, so with `cooldownMinutes: 60` a check that stays degraded sends a reminder about once an hour. Set it to `0` to turn reminders off: each alert is then sent once and not again until it resolves, though a send that no channel delivered is still retried. Checks run every 5 minutes, so reminders land on the first check after the cooldown passes. A send that no channel delivered is retried at the next check. A check that goes from degraded to unhealthy closes its warning and opens a critical alert, sent at once. One that falls back from unhealthy to degraded keeps the critical alert, with no extra notice, and reminds at critical on the same rhythm. A check that reports healthy again resolves its open alert, so if it degrades later the new alert is sent at once. Switching a check off closes its open alert at the next run of the checks. Resolving an alert in System Health, or running the alert cleanup, has the same effect while the check is still failing: the next check opens a fresh alert and sends it at once. A result below the health alert threshold (System Health's alert setting) neither opens an alert nor sends a reminder, so raising the threshold quiets an open warning until the check recovers, which resolves it. A different check is never held back by another's alert. When the database can't be read or written, a failing check is still sent by email and webhook, once per cooldown. If the alert itself can't be stored, the webhook carries `alertId` 0. It is then recorded at the first check that still fails once the database works again. If it was already delivered, admins get no in-app notice until the next reminder, or none at all if `cooldownMinutes` is `0`, but System Health shows the alert.

### Logging (`logging`)

```json
{
	"logging": {
		"file": {
			"enabled": true, // Write logs to a rotating file
			"maxFiles": 10, // Keep at most this many old files, beside the current one
			"maxSize": "10M", // Max size per file before rotation
			"path": "./logs/app.log" // Folder and name; see below
		},
		"level": "info" // Log level: debug | info | warn | error
	}
}
```

The day and a number go into the name, as in `logs/app.2026-12-25.1.log`. A new file starts each day and
at `maxSize`; that is also when old files are deleted, not at a restart. Files from before a restart count
toward `maxFiles`, too.

### Data Retention (`retention`)

Per-table retention windows, in days, applied by the scheduled cleanup tasks. `0` disables purging
for that key (rows are kept forever; the cleanup task logs `skipped: retention disabled` and exits
without deleting). Soft-deleted files still have their orphaned blobs swept when `softDeletedFilesDays`
is `0`; only the database rows are kept.

Two keys are narrower than their names suggest:

- `healthCheckLogsDays` is **not read by any cleanup task**. Health-check log retention (and the
  stale-alert auto-resolve window) comes from the Health settings page (`logRetentionDays`, stored in
  the database, minimum 1 day), so `0` here does not keep health-check logs forever.
- `systemMetricsDays` governs `system` metric snapshots only. Web-vital rows (`web-vital-*`) keep a
  fixed 7-day window (`WEB_VITALS_RETENTION_DAYS`) regardless of this value.

```json
{
	"retention": {
		"auditLogsDays": 90, // Audit log entries
		"businessEventsDays": 365, // Business metrics events
		"healthCheckAlertsDays": 30, // Health check alerts
		"healthCheckLogsDays": 30, // Reserved — not read by cleanup (see note above)
		"notificationsDays": 30, // User notifications
		"scheduledTaskExecutionsDays": 30, // Scheduled task execution history (finished runs)
		"softDeletedFilesDays": 30, // Soft-deleted uploaded files
		"systemMetricsDays": 30 // `system` metric snapshots (web vitals: fixed 7 days)
	}
}
```

### Dashboards (`dashboards`)

```json
{
	"dashboards": {
		"enabled": true, // Enable custom dashboards feature
		"maxPerUser": 10, // Max dashboards per user (minimum 1)
		"sharingEnabled": true // Allow sharing dashboards with other users
	}
}
```

### Database Admin Panel (`databaseAdmin`)

```json
{
	"databaseAdmin": {
		"enabled": false // Opt-in kill-switch for the SYSOP database-admin panel
	}
}
```

Disabled by default. When `false`, the database-admin panel (schema explorer, raw table read/write, SQL sandbox) is unavailable even to SYSOP users. Because the panel grants raw database access, deployments must opt in explicitly by setting `databaseAdmin.enabled: true` - recommended for development environments only.

---

## Environment-Specific Configuration

### Development

```json
{
	"database": {
		"allowDbPush": true,
		"url": "file:./data/myapp-dev.db"
	},
	"rateLimit": {
		"enabled": false
	},
	"server": {
		"frontendUrl": "http://localhost:3330",
		"nodeEnv": "development"
	}
}
```

### Production

```json
{
	"database": {
		"allowDbPush": false,
		"url": "file:./data/myapp.db"
	},
	"rateLimit": {
		"enabled": true,
		"maxRequests": 100
	},
	"security": {
		"bcryptRounds": 12
	},
	"server": {
		"frontendUrl": "https://myapp.com",
		"nodeEnv": "production",
		"trustProxy": true
	}
}
```

### Docker

Docker deployments automatically use JSON config from `/app/config/{appname}.json`.

The `docker/start.sh` script:

1. Runs `scripts/bootstrap-config.ts`, which creates the config from the defaults with new keys if there
   is none. The file is owner-only before a key is written to it. If the directory or the file can't be
   made owner-only, the container doesn't start, except as described in step 2. The app doesn't start with that
   config until `cors.allowedOrigins` holds the site's address.
2. Leaves the permissions of a mounted `/app/config` to the host. The container cannot `chmod` a bind mount it
   does not own, so the owner-only guard accepts a refused `chmod` only at that mount boundary.
   Secure the mounted directory on the host before starting the container (see
   [DEPLOYMENT.md, Container Security Posture](DEPLOYMENT.md#container-security-posture)).

---

## Additional Resources

- [Getting Started Guide](GETTING_STARTED.md)
- [Deployment Guide](DEPLOYMENT.md)
- [Security Guide](SECURITY.md)
- [Docker Deployment](DEPLOYMENT.md#docker-deployment)

---

## Troubleshooting

### Config Not Loading

**Problem:** Application fails to find configuration

**Solution:**

```bash
# Ensure JSON config exists
ls -la config/

# Create config if missing
bun run setup

# Verify config is valid
cat config/spernakit.json | jq .
```

### Invalid Configuration

**Problem:** Application fails to start with config errors

**Solution:**

```bash
# Validate JSON syntax
cat config/spernakit.json | jq .

# Check for required fields
bun run generate-keys  # Regenerates with validation
```

### Missing Security Keys

**Problem:** "secretOrPrivateKey must be an asymmetric key when using ES256" or missing JWT key error

**Solution:**

```bash
# Generate all required keys
bun run generate-keys

# Verify keys are present
cat config/spernakit.json | jq '.security'
```

### Port Conflicts

**Problem:** "Port already in use" error, or `bun run start` says that a port is in use

**Solution:** stop the program it names, or choose other ports. Two checkouts that run at the same time each need
their own.

```json
{
	"server": {
		"backendPort": 3341,
		"frontendPort": 3340 // Change to available port
	}
}
```
