# Spernakit Security Guide (Canonical)

## Table of Contents

1. Overview & Principles
2. Token Security (Password Reset)
3. Security Services Integration (How-To)
4. Password Policy
5. Key Generation & Management
6. Key Rotation (Critical Procedures)
7. Operational Remediation Plan (Checklist)
8. Database Indexes & Performance
9. Telemetry, Auditing, and Monitoring
10. Environment & Configuration
11. Troubleshooting
12. References (Code Paths)

---

## 1) Overview & Principles

Spernakit ships security patterns **built for air-gapped and self-hosted environments**:

- Strong password policy and server-side validation
- Secure token lifecycle (generation, storage, verification, cleanup)
- Hardened authentication/session practices
- Audit/telemetry for security-relevant operations
- Manual procedures for high-risk activities (e.g., encryption key rotation)
- Static configuration via JSON config files (no runtime changes)

### Design Tenets

- **Fail fast in development**: Explicit errors with actionable messages
- **Consistent API error shape**: `{ success, error, message, details?, data? }`
- **Air-gapped scope**: No multi-tenant SaaS infrastructure
- **Least-privilege access**: Well-defined RBAC with role hierarchy
- **Manual over automated**: Scheduled maintenance is acceptable and preferred
- **Validated deployment config**: Infrastructure and secrets use JSON configuration

### Air-Gapped Scope

Spernakit keeps deployment security explicit and locally managed:

- JWT audience and issuer values derive from the configured frontend and backend URLs
- Key rotation follows the documented manual procedure
- Security configuration remains available without external control-plane services

---

## 2) Token Security (Password Reset)

### Generation

- Use crypto-secure random: 32 bytes (256 bits) encoded as a hex string
- Plaintext token is only ever sent to the user (via email link)

Example (conceptual):

- generate: crypto.randomBytes(32).toString('hex')

### Storage

- Generate plaintext token (sent to user via email link)
- Store SHA-256 hash of token in `User.resetToken` with `resetTokenExpiresAt` (DateTime, 15 mins default)
- Plaintext token is never persisted - only the hash is stored in the database
- On verification, hash the incoming token and compare against stored hash

### Verification

- Hash the incoming token with SHA-256
- Look up user by matching hash against `User.resetToken`
- Validate expiry (`resetTokenExpiresAt > now`)
- Single-use: on success, update password then clear `resetToken`/`resetTokenExpiresAt`

### Protections

- Email enumeration prevention: always return generic success on request
- Rate limiting per IP for reset requests
- Duplicate prevention: no multiple active tokens per user (a new request overwrites any prior token)
- Single-use enforcement: token hash is cleared in the same transaction that updates the password

### Cleanup

- Automated periodic job clears expired tokens
- On password change, proactively clear any tokens for that user

---

## 3) Security Services Integration (How-To)

These services are ready to use; integrate them at the points described below:

- **validatePasswordStrength** (server, `backend/src/utils/auth/passwordValidation.ts`): shared password validation (length and complexity). Used by registration, password reset, password change, and user creation flows.
- **authSecurityService** (server): authentication security covering failed-attempt tracking, lockout, password expiry, suspicious-activity hooks, and security event tracking. Use in auth flows (login, failed login recording, unlock on success). Integrated into login flow.
- **emailService** (server): transactional email delivery (password reset, email verification, email change confirmation/notification).
- **AuditService** (server): audit logging for all security-relevant operations. Tracks user actions, security events, and system changes.
- **SecureSeeding** (server): secure default users and password generation; generate templates for environment secrets.

### Account Lockout & Password Expiry

**Account Lockout**:

- Tracks failed login attempts per user
- Locks account after N failed attempts (configurable via `MAX_LOGIN_ATTEMPTS`)
- Lockout duration configurable via `ACCOUNT_LOCKOUT_DURATION` (minutes)
- Admin tools available to manually unlock accounts
- Audit logging for all lockout events

**Password Expiry**:

- Tracks password age via `passwordChangedAt` field
- Enforces password expiry after N days (configurable via `PASSWORD_EXPIRY_DAYS`)
- Forces password change on next login
- Admin tools available to reset password expiry
- Audit logging for all password change events

**Admin Security Tools**:

- View user security status (failed attempts, lockout status, password age)
- Manually unlock locked accounts
- Reset password expiry for users
- Force password change on next login
- All admin actions are audit logged

Typical integration examples:

- Validate password in userService on create/update; reject with details when invalid.
- In auth route handler: check lockout and password expiry before auth; on failure record attempt; on success clear attempts.
- Use UserSecurityView page in frontend to manage user security settings.

---

## 4) Password Policy

### Requirements

All passwords must meet:

- **Length**: 8-128 characters
- **Complexity**: At least one lowercase letter, one uppercase letter, and one number
- **Special character**: Required by default; admins can toggle this via the auth security settings (`requireSpecialCharacter`, default on)

### Implementation

**Backend**: `backend/src/utils/auth/passwordValidation.ts` - Server-side validation
**Frontend**: Password validation is backend-only; there is no separate frontend validation module

### Validation

Password validation is integrated into the registration, password change, and user creation flows. There is no standalone password validation endpoint. The backend validates passwords server-side during these operations using `backend/src/utils/auth/passwordValidation.ts`.

---

## 5) Key Generation & Management

### Quick Start

```bash
bun run generate-keys                    # every key group
bun run generate-keys -- --only mfa      # one key group
```

Generates cryptographically secure keys and writes them to `config/{appname}.json` under `security.*`.
Without `--only` this rewrites every key group, which signs all users out and orphans anything the
old keys encrypted. Scope the run to the group you actually need.

### Key Types

| Key                    | Purpose                                               | Format                   | `--only` group          |
| ---------------------- | ----------------------------------------------------- | ------------------------ | ----------------------- |
| `jwtPrivateKey`        | JWT signing (ES256)                                   | EC P-256 PEM private key | `jwt`                   |
| `jwtPublicKey`         | JWT verification                                      | EC P-256 PEM public key  | `jwt`                   |
| `jwtRefreshPrivateKey` | Refresh token signing                                 | EC P-256 PEM private key | `jwt-refresh`           |
| `jwtRefreshPublicKey`  | Refresh token verify                                  | EC P-256 PEM public key  | `jwt-refresh`           |
| `mfaPrivateKey`        | MFA challenge token signing (ES256)                   | EC P-256 PEM private key | `mfa`                   |
| `mfaPublicKey`         | MFA challenge token verification                      | EC P-256 PEM public key  | `mfa`                   |
| `encryptionKey`        | AES-256-GCM encryption                                | 64 hex chars (32 bytes)  | `encryption-key`        |
| `backupEncryptionKey`  | Backup file encryption                                | 64 hex chars (32 bytes)  | `backup-encryption-key` |
| `cookieSecret`         | HKDF input for OAuth state/PKCE binding (not cookies) | 32+ chars                | `cookie-secret`         |
| `applicationApiKey`    | Application-to-application API authentication         | 48+ chars                | `app-api-key`           |

### Manual Configuration

Run `bun run generate-keys` to auto-generate all keys, or edit `config/{appname}.json`:

```json
"security": {
  "jwtPrivateKey": "-----BEGIN PRIVATE KEY-----\n...",
  "jwtPublicKey": "-----BEGIN PUBLIC KEY-----\n...",
  "encryptionKey": "64-hex-chars-here",
  "cookieSecret": "your-cookie-secret"
}
```

### Best Practices

- Use different keys per environment (dev/staging/production)
- Store production keys in secure key management systems (AWS Secrets Manager, Azure Key Vault)
- Rotate keys quarterly in production
- Never commit production secrets to version control

---

## 6) Key Rotation

Use a scheduled maintenance window. Field encryption has an explicit two-key migration path; JWT
and cookie key rotation has the separate effects described below.

### Key Types and Impact

- **JWT Key Pairs**: Invalidates all sessions; users must re-login; no data migration required
- **ENCRYPTION_KEY**: Re-encrypt with `security:rotate-field-encryption`; downtime required
- **COOKIE_SECRET**: Invalidates in-flight OAuth login flows (state/PKCE binding); session cookies are unaffected (they carry unsigned JWTs verified against the JWT keys)

### Manual Rotation Procedure (Production)

1. **Pre-Rotation Checklist**
    - Create and verify database backup
    - Identify all encrypted data in database
    - Schedule maintenance window (notify users)
    - Test procedure in staging environment
    - Prepare rollback plan

2. **Field-Encryption Rotation Steps**
    - Stop application services
    - Copy the current `security.encryptionKey` to `security.encryptionKeyPrevious` (or set
      `{SLUG}_ENCRYPTION_KEY_PREVIOUS` to the old value)
    - Generate only the new current key: `bun run generate-keys -- --only encryption-key`
    - Run `bun run security:rotate-field-encryption`. It prints counts, never plaintext, and commits
      every settings, OAuth-token, MFA-secret/recovery-code, and API-key-secret rewrite together.
      A corrupt field aborts before the transaction writes anything.
    - Restart application services

3. **Post-Rotation Validation**
    - Health checks pass
    - Encrypted settings, OAuth, MFA, and API-key operations load correctly
    - Users can sign in
    - Performance is stable
    - Remove `security.encryptionKeyPrevious` and its environment override, restart, and validate
      again. Keeping the fallback after all rows are migrated needlessly preserves the old key.

4. **Rollback Plan**
    - Stop application
    - Restore database backup
    - Restore the database backup and previous `config/{appname}.json` together. Before the
      rotation command commits, restoring only the old key is sufficient because no rows changed;
      after it commits, the database and config must be rolled back as a pair.
    - Restart and validate

`decrypt()` tries the current key first and the optional previous key second. `encrypt()` always
uses the current key, so ordinary writes cannot extend the old key's lifetime during the staged
window.

**Staging-First Rule**: Always prove the procedure on staging with realistic data volume before production.

---

## 7) Operational Remediation Plan (Checklist)

Use this checklist to track operational security work in your issue tracker.

Critical (immediate):

- [ ] Enforce password policy server-side for all create/update flows
- [ ] Ensure secure hashing + constant-time verification for reset tokens
- [ ] Ensure session/cookie security aligned to environment
- [ ] Server-side authorization (role hierarchy, resource checks)
- [ ] Security monitoring/logging enabled

Authentication hardening:

- [ ] Account lockout thresholds and durations configured
- [ ] Failed login telemetry captured with minimal PII
- [ ] Password reset rate limits in place

Data protection:

- [ ] Confirm encryption key validation at startup (length/strength)
- [ ] Avoid storing sensitive data in plaintext anywhere (DB/logs)

Production security:

- [ ] Security headers (Elysia `securityHeaders` plugin - `backend/src/plugins/securityHeaders.ts`) configured
- [ ] CORS restricted to allowed origins
- [ ] Database backups verified; recovery tested
- [ ] Penetration/security testing cadence defined

Testing:

- [ ] Unit tests for password policy, authorization rules
- [ ] Integration tests for auth/session flows
- [ ] Regression tests for token lifecycle

---

## 8) Database Indexes & Performance

Token lookup performance:

- `resetToken` carries a `UNIQUE` constraint in `backend/src/db/schema/users.ts`, which gives SQLite an implicit unique index. Token verification is a single indexed lookup by hash; expiry is validated on the fetched row.
- There is no separate index on `resetTokenExpiresAt`; expired-token cleanup scans the column, which is fine at self-hosted user counts.

---

## 9) Telemetry, Auditing, and Monitoring

### Audit Logging

The audit logging system tracks all security-relevant operations:

**Audit Log Schema**:

- `action` - Action performed (e.g., LOGIN, LOGOUT, USER_CREATED, ACCOUNT_LOCKED)
- `resource` - Resource type affected (e.g., user, role, setting)
- `resourceId` - ID of affected resource
- `userId` - User the request ran as (under impersonation: the impersonated account — what authorization saw)
- `impersonatedBy` - The real operator when the request ran under a SYSOP impersonation session (`POST /users/:id/impersonate`); NULL otherwise. Written by the audit plugin and by every explicit `auditService.log()` caller via `actorFields()`, and surfaced as `impersonatorUsername` ("via …") in the audit viewer and dashboard, so an impersonated action is never indistinguishable from the user's own
- `ipAddress` - IP address of request
- `details` - JSON object with additional context (old values, new values, metadata)
- `timestamp` - When the action occurred

**Audit Log Viewer**:

- Available in Settings > Audit Logs (ADMIN+ only)
- Filter by action, resource, user ID
- Pagination support (50 logs per page)
- Expandable JSON details
- Color-coded badges for actions and resources

**Automatically Logged Events**:

- Authentication: login, logout, failed login, account locked, account unlocked
- User management: create, update, delete, role change
- Password: change, reset, expiry
- Security: lockout, unlock, password expiry reset
- Settings: configuration changes
- All admin security actions

**Security Monitoring**:

- Emit audit entries when cleanup jobs run, including counts of cleared tokens
- Record lockouts, failed attempts, and suspicious activity via centralized audit service
- Provide a security health endpoint (restricted to SYSOP/ADMIN) summarizing:
    - Cleanup service status (running, interval, next run)
    - Active/expired token counts
    - Recommendations and recent security signals
    - Recent security events from audit logs

---

## 10) Environment & Configuration (Air-Gapped)

### Configuration Hierarchy

Spernakit uses a **JSON-first configuration approach**:

1. **Primary Source**: `config/{appname}.json` - All configuration settings
2. **Split Secrets (optional)**: `config/{appname}.secrets.json` - Operator-provided third-party credentials, loaded by `configSecretsFile.ts` into a sealed namespace that is never merged into the main config; config fields ending in `Ref` point into it by dot-path and are resolved at the use site (see `CONFIGURATION.md` "Secrets File (split pattern)")
3. **Runtime Environment**: `process.env` - Populated from JSON by `load-json-config.ts` for scripts
4. **No `.env` Files**: Bun config has `env = false` in `bunfig.toml`, so `.env` files are NOT auto-loaded
5. **Type Validation**: TypeBox schemas in `configSchemas/` enforce configuration structure

This approach provides:

- Consistent configuration across deployment environments
- Version-controlled configuration files
- No need for runtime environment variable injection
- Easier debugging with visible config files

### Configuration Approach

**JSON-First Configuration**:

Spernakit uses JSON configuration files as the single source of truth:

```json
config/{appname}.json  # Primary configuration file
```

**Scripts Use Environment Variables**:

Scripts (e.g., load-json-config.ts) read from JSON and populate `process.env` for compatibility with existing code. However, `.env` files are NOT auto-loaded because `bunfig.toml` has `env = false`.

**Key Settings in JSON Config**:

- **Database**: `"database.url": "file:./data/<app>.db"`
- **Ports**: `"server.backendPort": 3331`, `"server.frontendPort": 3330`
- **URLs**: `"server.frontendUrl"`, `"server.backendUrl"`
- **Email**: SMTP settings under `"email"` section
- **Security Keys**: `"security.jwtPrivateKey"`, `"security.jwtPublicKey"`, `"security.encryptionKey"`, `"security.cookieSecret"`
- **Password Policy**: Security settings for passwords
- **Account Security**: Lockout and expiry settings
- **Rate Limiting**: Limits on sign-in and other auth requests per address, on sign-in and password reset per
  account, and on tries at the current password (password change, email change, MFA setup) per user
- **CORS**: `"cors.frontendDevOrigins"` for allowed origins

See `config/example.json` for the complete configuration structure.

### Security Defaults (Air-Gapped)

- **Production cookies**: `secure: true`, `sameSite: 'strict'`
- **Static configuration**: All settings via JSON config files (no runtime changes)
- **No external dependencies**: SMTP must be configured in JSON config at deployment time
- **Fail-fast**: Application refuses to start with missing/weak keys in config
- **Database admin panel off by default**: `databaseAdmin.enabled` (default `false`) gates the SYSOP database-admin panel (raw table read/write and SQL sandbox); deployments must opt in explicitly, recommended for development environments only
- **Impersonation kill-switch**: `security.impersonationEnabled` (default `true`) gates `POST /users/:id/impersonate`; when `false` the route answers 403 for every caller, SYSOP included, while `/users/impersonate/stop` stays available so an in-flight session can still be ended. Audit rows written under impersonation carry `impersonatedBy` regardless of the flag
- **Retention `0` keeps forever**: any `retention.*Days` key read by a cleanup task set to `0` disables that purge instead of deleting everything (minimum was previously 1). Two exceptions are documented in CONFIGURATION.md: `healthCheckLogsDays` is not read by cleanup (health-check log retention lives in the Health settings, minimum 1 day) and web-vital rows keep a fixed 7-day window regardless of `systemMetricsDays`
- **Never commit secrets**: Use secret management or secure JSON config files; operator-provided third-party credentials belong in the gitignored `config/{appname}.secrets.json`, referenced from config by `*Ref` dot-paths

---

## 11) Troubleshooting

Invalid reset token:

- Check expiry; verify SHA-256 hash matches stored value; confirm token has not been used.

Cleanup not running:

- Verify service initialization and interval; check logs and environment gating.

High expired token count:

- Reduce interval or investigate cleanup failures; validate indexes exist.

Key rotation failure:

- Stop app; restore backups (see [DEPLOYMENT.md, Rollback and Recovery](DEPLOYMENT.md#-rollback-and-recovery)); verify keys; complete migration; retry in staging first.

---

## 12) References (Code Paths)

**Core Security Services**:

- Password validation: `backend/src/utils/auth/passwordValidation.ts`
- Auth security: `backend/src/services/auth/authSecurityService.ts`
- Security emails: `backend/src/services/emailService.ts`
- Audit logging: `backend/src/services/auditService.ts`
- Secure seeding: `backend/src/db/seed/`

**Auth Services**:

- Auth core (includes token logic): `backend/src/services/auth/authCore.ts`
- Email service: `backend/src/services/emailService.ts`
- Password reset: `backend/src/services/auth/authPasswordReset.ts`
- Demo accounts: `backend/src/services/demoService.ts`

**User Services**:

- User queries: `backend/src/services/user/userAuthQueries.ts`
- User validation: `backend/src/services/user/userValidationService.ts`

**Routes & Guards**:

- Auth flows: `backend/src/routes/auth/` (directory with `index.ts`), `backend/src/services/authService.ts`
- User management: `backend/src/services/userService.ts`
- Audit logs: `backend/src/routes/audit.ts`

**Frontend Pages**:

- Audit logs viewer: `frontend/src/pages/settings/audit/AuditLogsTab.tsx`
- Authentication settings: `frontend/src/pages/settings/auth/AuthenticationTab.tsx`

**Database**:

- Drizzle schema: `backend/src/db/schema/` (e.g., `users.ts`, `auditLogs.ts`)
- Schema changes ship as generated migrations in `backend/drizzle/` (`bun run db:generate`,
  `bun run db:migrate`), and SQLite applies pending migrations at startup

**Utilities**:

- Response shape helpers: `backend/src/utils/apiResponse.ts` and `backend/src/utils/errorResponse.ts`
- Role guard: `backend/src/guards/role.ts`
- Security headers plugin: `backend/src/plugins/securityHeaders.ts`

---

Maintenance note: Keep this file current when security-related code changes. Prefer linking to this doc from READMEs and runbooks.
