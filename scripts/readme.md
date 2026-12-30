# Spernakit Scripts Manual

**Scope.** This manual covers the scripts you invoke directly: lifecycle, setup, testing, and the
utilities behind them. It is not an inventory of `scripts/`, which holds far more files than are
listed here — most of them `check:*` and `test:*` gates that only ever run as part of a mode. For
those, read `scripts/smoke.md`, whose step lists `bun run smoke:docs` generates from
`scripts/smoke.json`. What `bun run smoke:qc` really runs, and in which order, stands in
`scripts/smokestack/smokestack.json`; `bun scripts/smokestack/smokestack.ts --list` prints it. A gate
that isn't in there doesn't run, so add a new one to that file. It needs no section here.

**Before you write or change a gate**, read `scripts/smokestack/docs/gate-conventions.md`. It is the contract
every `check*` script in this repository follows: entry shape, exit codes, output, arguments,
anti-vacuity, rule linkage, waiver forms, and `--json`. `bun run check:gate-conventions` enforces
the statically decidable half, and the same document carries the six-part shape that a gate change
has to land with.

## Table of Contents

- [Quick Reference](#quick-reference)
- [Common Configuration](#common-configuration)
- [Scripts](#scripts)
    - [`check-application.ts`](#check-applicationts)
    - [`check-deps.ts`](#check-depsts)
    - [`report-advisories.ts`](#report-advisoriests)
    - [`setup.ts`](#setupts)
    - [`load-json-config.ts`](#load-json-configts)
    - [`dev-with-logs.ts`](#dev-with-logsts)
    - [`start.ts`](#startts)
    - [`stop.ts`](#stopts)
    - [`clear-logs.ts`](#clear-logsts)
    - [`crawltest.ts`](#crawltestts)
    - [`smoke.ts` / `smoke.json` / `smoke.md`](#smokets--smokejson--smokemd)
    - [`smoke-cache.ts` / `smoke-cache.json`](#smoke-cachets--smoke-cachejson)
    - [`test-auth-reset-api.ts`](#test-auth-reset-apits)
    - [`test-auth-reset-ui.ts`](#test-auth-reset-uits)
    - [`migrate.ts`](#migratets)
    - [`generate-keys.ts`](#generate-keysts)
    - [`wait-for-http.ts`](#wait-for-httpts)
    - [`verify-compression.ts`](#verify-compressionts)
    - [`verify-minification.ts`](#verify-minificationts)
    - [`optimize-images.ts`](#optimize-imagests)
    - [`reset-packages.ts`](#reset-packagests)
    - [`sync-fleet-manifest.ts`](#sync-fleet-manifestts)
    - [`tsconfig.json`](#tsconfigjson)

## Quick Reference

| Goal                                             | Recommended command                                   | Script file                                    |
| ------------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------- |
| Validate repo identity/config/Docker consistency | `bun run check-application`                           | `scripts/check-application.ts`                 |
| Check critical dependencies are pinned           | `bun run check-deps`                                  | `scripts/check-deps.ts`                        |
| List dependency advisories (report only)         | `bun run report:advisories`                           | `scripts/report-advisories.ts`                 |
| Check every gate follows the gate conventions    | `bun run check:gate-conventions`                      | `scripts/smokestack/check-gate-conventions.ts` |
| Check every package.json script resolves         | `bun run check:script-targets`                        | `scripts/smokestack/check-script-targets.ts`   |
| Initialize or re-template a derived app repo     | `bun run setup`                                       | `scripts/setup.ts`                             |
| Run the check-only quality gate                  | `bun run smoke:qc`                                    | `scripts/smokestack/smokestack.ts`             |
| Run the cached inner-loop quality subset         | `bun run smoke:qc:fast`                               | `scripts/smokestack/smokestack.ts`             |
| Repair lint/format drift, then validate          | `bun run qc:fix`                                      | `package.json`                                 |
| Start dev servers with logs                      | `bun run dev`                                         | `scripts/dev-with-logs.ts`                     |
| Start services in background                     | `bun run start`                                       | `scripts/start.ts`                             |
| Stop running services                            | `bun run stop`                                        | `scripts/stop.ts`                              |
| Clear log files                                  | `bun scripts/clear-logs.ts`                           | `scripts/clear-logs.ts`                        |
| Crawl the app to catch errors                    | `bun run crawltest`                                   | `scripts/crawltest.ts`                         |
| Crawl the preview build                          | `bun run crawltest:preview`                           | `scripts/crawltest.ts`                         |
| Test password-reset API error paths              | `bun run test:auth-reset-api`                         | `scripts/test-auth-reset-api.ts`               |
| Test auth/reset UI (dev)                         | `bun run test:auth-reset-ui-dev`                      | `scripts/test-auth-reset-ui.ts`                |
| Test auth/reset UI (preview)                     | `bun run test:auth-reset-ui-preview`                  | `scripts/test-auth-reset-ui.ts`                |
| Run database migrations                          | `bun run db:migrate`                                  | `scripts/migrate.ts`                           |
| Show migration status                            | `bun run db:migrate:status`                           | `scripts/migrate.ts`                           |
| Turn a backup into a plain database, app stopped | `bun run db:backup:export <backup> <new file>`        | `scripts/export-backup-snapshot.ts`            |
| Generate new secure keys in config JSON          | `bun run generate-keys`                               | `scripts/generate-keys.ts`                     |
| Verify compression behavior                      | `bun run verify-compression`                          | `scripts/verify-compression.ts`                |
| Analyze bundle minification (static comparison)  | `bun run verify-minification`                         | `scripts/verify-minification.ts`               |
| Optimize frontend images                         | `bun run optimize-images`                             | `scripts/optimize-images.ts`                   |
| Reset packages (destructive)                     | `bun run reset-packages`                              | `scripts/reset-packages.ts`                    |
| Template drift check                             | `bun run check:drift`                                 | `scripts/check-template-drift.ts`              |
| API type contract validation                     | `bun run check:api-types`                             | `scripts/check-api-types.ts`                   |
| Validate config against schema                   | `bun run config:validate`                             | `scripts/validate-config.ts`                   |
| Generate JSON schema for editor intellisense     | `bun run config:schema`                               | `scripts/generate-config-schema.ts`            |
| Production screenshot capture                    | `bun run smoke:screenshots`                           | `scripts/smoke.ts` + `scripts/smoke.json`      |
| Generate read-only template sync packet          | `bun run template:sync-plan -- --app ../acme-monitor` | `scripts/template-sync-plan.ts`                |
| Restate the fleet manifest after a version bump  | `bun run fleet-manifest:sync`                         | `scripts/sync-fleet-manifest.ts`               |

## Common Configuration

Most scripts load configuration from `config/<slug>.json` (via `scripts/load-json-config.ts`). The slug is resolved in this order:

1. `VITE_APP_SLUG` or `APP_SLUG` environment variable
2. `backend/src/config/defaults.json` → `app.slug`
3. The only JSON file in `config/`, when there is exactly one

If you run scripts in a derived application repo, ensure:

- `backend/src/config/defaults.json` exists and has the correct `app.slug`
- `config/<slug>.json` exists (or allow scripts to auto-create it when supported)

## Scripts

### `check-application.ts`

- **Purpose**
    - Validates that the repo is internally consistent (config, package.json identity fields, ports, Docker files, README expectations, etc.).
    - Intended to be a strict guardrail for derived applications.
- **Run**
    - `bun run check-application`
    - `bun scripts/check-application.ts`
- **Flags**
    - None. The script reads no arguments, so anything passed on the command line is ignored
      rather than rejected. A `--verbose` flag was documented here until 2026-08-06 and never
      existed.

### `check-deps.ts`

- **Purpose**
    - Checks that critical dependencies are pinned to exact versions (no `^` or `~` prefixes).
    - Prevents surprise breaking changes from `bun update` pulling in incompatible versions of core dependencies.
    - Validates backend dependencies (elysia, drizzle-orm, jsonwebtoken, @sinclair/typebox, pino, etc.) and frontend dependencies (react, react-router, @tanstack/react-query, zustand, vite, etc.).
- **Run**
    - `bun run check-deps`
    - `bun scripts/check-deps.ts`

### `report-advisories.ts`

- **Purpose**
    - Runs `bun audit` and lists each advisory with its package, the version `bun.lock` holds, the path from a workspace's direct dependency, and the first fixed version.
    - Reports only: whatever it finds, it exits 0, and the full gate runs it on every run. It takes no arguments and exits 2 when it gets one. Advisories are decided at release (release-readiness D1); those reached only through development tooling are accepted by rule.
    - When the audit cannot run (offline, or no JSON report), it prints `[SKIP]` and tells the gate runner that the step looked at nothing.
- **Run**
    - `bun run report:advisories`
    - `bun scripts/report-advisories.ts`

### `setup.ts`

- **Purpose**
    - Writes/updates identity fields and ports across the repo based on prompts and/or CLI args.
    - Generates a fresh `config/<slug>.json` with security keys when needed.
    - Ends by running `check-application`.
- **Run**
    - `bun run setup`
    - `bun run setup --slug myapp --name "My App" --description "..." --frontend-port 3330 --backend-port 3331 --version "1.0.0"`

### `load-json-config.ts`

- **Purpose**
    - Shared helper for scripts: loads `config/<slug>.json` and populates `process.env`.
    - Supports auto-creation from `backend/src/config/defaults.json` when the JSON config is missing (for local dev ergonomics).
- **Used by**
    - `dev-with-logs.ts`, `crawltest.ts`, `smoke.ts`, `generate-keys.ts`, `verify-compression.ts`, `test-auth-reset-*`, `start.ts`, `stop.ts`, and others.

### `dev-with-logs.ts`

- **Purpose**
    - Starts backend and frontend dev servers and writes rotating logs into `./logs/`. With `--quick` it writes no log files.
    - Records each server in `logs/` for `stop.ts`: the process it launched, and the one that listens.
    - Ends both servers and exits with an error when a port is answered by another program than the server launched for it.
    - Calls `loadJsonConfig()` to ensure the child processes have the correct env.
- **Run**
    - `bun run dev` (stops this checkout's earlier servers first, and starts nothing while another program has a port)
    - `bun run dev:quick` (the same with `--quick`)
    - `bun scripts/dev-with-logs.ts`

### `start.ts`

- **Purpose**
    - Starts both backend and frontend servers as detached background processes.
    - Output is appended to `<name>.log` and `<name>.error.log` in `logs/`. A log is moved aside when it reaches 10 MB, or with the first line it gets on a new day. The day, and the time in the new name, are local. The seven newest of those are kept for each log. `bun scripts/clear-logs.ts` removes all of them.
    - Records each server in `logs/` for `stop.ts`: the process it launched, and the one that listens. `<name>.pid` holds only the number of the launched one.
    - Stops the servers this checkout started earlier. When any other program has one of the ports, it names the setting for the port, and the program when it can identify it, starts nothing and exits with an error.
    - Reports success only when the servers it launched listen on the ports themselves.
- **Run**
    - `bun run start` (runs check-application before starting)
    - `bun scripts/start.ts --check` (explicit check flag)
    - `bun scripts/start.ts` (skip check-application)

### `stop.ts`

- **Purpose**
    - Runs `docker compose down` if this app's Docker containers are running.
    - Stops the servers that `start.ts` and `dev-with-logs.ts` recorded in `logs/`, if the process with that number is still the recorded one.
    - Leaves any other program on a configured port running, names it when it can identify it, and exits with an error. That includes a server started with `dev:backend` or `dev:frontend`.
    - Supports stopping both services, or just backend or frontend individually.
- **Run**
    - `bun run stop` (stop both backend and frontend)
    - `bun run stop:backend` (stop backend only)
    - `bun run stop:frontend` (stop frontend only)
    - `bun scripts/stop.ts --backend` (stop backend only)
    - `bun scripts/stop.ts --frontend` (stop frontend only)

### `clear-logs.ts`

- **Purpose**
    - Removes the `logs/` files this repository writes: the backend and frontend `.log`,
      `.error.log` and `.pid` files with their rotated forms, plus every `logs/` target named by a
      `logFile` in `scripts/smoke.json`.
    - Used by smoke:dev, smoke:reset and smoke:screenshots to give the services they start a clean
      slate.
    - Leaves anything else in `logs/` alone and names what it kept, so a gate transcript redirected
      there survives the run.
- **Run**
    - `bun scripts/clear-logs.ts`

### `crawltest.ts`

- **Purpose**
    - Crawler-based test that traverses and interacts with the application.
    - Designed to catch console errors, network failures, and navigation issues.
    - `crawltest-rules.ts` says where a page may end, which 401 is part of signing in and which links belong to the app. `bun run test:crawl-rules` checks it in a browser against a small server.
- **Run**
    - `bun run crawltest`
    - `bun run crawltest:preview`
- **Options**
    - `--mode <mode>` - Set environment (dev, preview, docker-local, docker-prod). Default: `dev`
    - `--screenshot-pages [dir]` - Capture full-page screenshots. Optional custom directory (default: `screenshots`)
    - `--page <route>` - Test a single page/route only, skipping route discovery (e.g. `--page /settings/audit-logs`)
    - `--start-from <route>` - Discover all routes but only test those whose path starts with the given prefix (e.g. `--start-from /settings`)
    - `--404` - After all other routes, test a deliberate bad URL to verify the 404 page renders without errors. Captures a screenshot if `--screenshot-pages` is enabled
    - Note: `--page` and `--start-from` cannot be used together
- **Config overrides** (read from the app's JSON config file, not from environment variables)
    - `testing.crawlMaxDepth` - discovery passes (3 when unset; `backend/src/config/defaults.json` sets 6)
    - `testing.crawlTimeout` - timeout per action in ms (default: 30000)

### `smoke.ts` / `smoke.json` / `smoke.md`

- **Purpose**
    - Mode-driven smoke runner that executes a chain of commands described in `scripts/smoke.json`.
    - `scripts/smoke.md` documents the modes and intent.
    - The quality gate is no longer one of them: `bun run smoke:qc` and `bun run smoke:qc:fast` run `scripts/smokestack/smokestack.ts` with its own step list. `bun scripts/smoke.ts --mode qc` still runs the older list. Both are check-only and don't rewrite the working tree.
- **Run**
    - `bun run smoke:dev`
    - `bun run smoke:preview`
    - `bun run smoke:docker-local`
    - `bun run smoke:docker-prod`
    - `bun run smoke:reset`
    - `bun run smoke:screenshots`

### `smoke-cache.ts` / `smoke-cache.json`

- **Purpose**
    - Smoke test caching system for spernakit.
    - Provides fast change detection to skip unchanged QC steps by tracking file hashes and execution results.
    - Stores cache in `scripts/smoke-cache.json`.
    - Caches every step that has an entry in `STEP_DEPENDENCIES` (`scripts/lib/smoke-cache/dependencies.ts`), including `build:bundle`, `check-application`, `check-deps`, `format:check`, `lint` and `typecheck`. Steps in `UNCACHEABLE_STEPS` always run.
- **Used by**
    - `bun scripts/smoke.ts --mode qc`, to skip unchanged steps. The gate itself, `bun run smoke:qc`, keeps its own cache in `.smokestack-cache.json` at the repository root.

### `test-auth-reset-api.ts`

- **Purpose**
    - Lightweight HTTP checks for password reset endpoints against an already-running backend.
    - Focuses on validation/error paths (does not require SMTP).
- **Run**
    - `bun run test:auth-reset-api`

### `test-auth-reset-ui.ts`

- **Purpose**
    - Focused Puppeteer UI checks for auth + password reset UX flows.
    - Complements `crawltest.ts`.
- **Run**
    - `bun run test:auth-reset-ui-dev`
    - `bun run test:auth-reset-ui-preview`

### `migrate.ts`

- **Purpose**
    - Database migration script for Spernakit v3.
    - Manages Drizzle Kit migrations with support for:
        - Running pending migrations
        - Baseline marking for existing databases
        - Migration status reporting
    - Only supports SQLite (PostgreSQL uses `bunx drizzle-kit migrate` or `bunx drizzle-kit push`).
- **Run**
    - `bun run db:migrate` - Run pending migrations
    - `bun run db:migrate:status` - Show migration status
    - `bun run db:migrate:baseline` - Mark initial migration as applied (for existing dbs)
    - `bun scripts/migrate.ts --help` - Show help message
- **Important Notes**
    - Never use `db:push` in production
    - Always generate migrations after schema changes
    - Test migrations in staging before production
    - Back up database before migrating

### `generate-keys.ts`

- **Purpose**
    - Generates cryptographically secure keys and updates the JSON config.
- **Run**
    - `bun run generate-keys`
    - `bun run generate-keys -- --only mfa` (one or more comma-separated key groups)
- **Key groups**
    - `app-api-key`, `backup-encryption-key`, `cookie-secret`, `encryption-key`, `jwt`,
      `jwt-refresh`, `mfa`
    - Without `--only` every group is rewritten, which signs all users out and makes data encrypted
      under the old keys unreadable. Scope the run when only one field needs provisioning.
    - The catalog and the `--only` parser live in `scripts/lib/key-groups.ts`.
- **Notes**
    - The config is rewritten in the indentation, line ending, and trailing-newline style it already
      has, so a scoped repair changes only the lines it targets in a hand-maintained config.

### `wait-for-http.ts`

- **Purpose**
    - Simple readiness probe that polls an HTTP endpoint until it returns `2xx`.
- **Run**
    - `bun scripts/wait-for-http.ts --url http://localhost:{port}/health --timeoutMs 60000 --intervalMs 1000`

### `verify-compression.ts`

- **Purpose**
    - Verifies backend API and frontend artifacts behave as expected with compression.
- **Run**
    - `bun run verify-compression`

### `verify-minification.ts`

- **Purpose**
    - Compares bundle sizes (static comparison) to understand minification impact.
- **Run**
    - `bun run verify-minification`

### `optimize-images.ts`

- **Purpose**
    - Optimizes images in `frontend/public` (WebP conversion, compression, responsive variants).
- **Run**
    - `bun run optimize-images`
    - `bun run optimize-images:dry-run`
    - `bun run optimize-images:force`
- **Options**
    - `--quality=<1-100>` (default: 80)
    - `--sizes=<comma-separated>` (default: `320,640,1024,1280`)
    - `--force`
    - `--dry-run`

### `reset-packages.ts`

- **Purpose**
    - Verifies `bun.lock` with a frozen install before removing `node_modules`, `dist`, and legacy
      lock files, then reinstalls.
    - Preserves existing dependency directories when the preflight fails and directs maintainers
      to repair the lockfile with `bun install`.
- **Run**
    - `bun run reset-packages`
- **Warning**
    - This is destructive to local working state (it deletes directories/files).

### `template-sync-plan.ts`

- **Purpose**
    - Generates a read-only review packet for syncing template changes into a derived app.
    - Writes pure-copy, branded-copy, infrastructure-review, infrastructure diff, blocked/app-owned, and summary artifacts under `upgrade-review/<app>/` by default, or under the directory given by `--out <directory>`.
    - Does not write to the target app source.
    - Replaces the whole output directory on every run, so use a separate `--out` directory for each packet you need to keep.
- **Run**
    - `bun run template:sync-plan -- --app ../acme-monitor`
    - `bun run template:sync-plan -- --app ../acme-monitor --from 3.29.0 --to 3.30.0`
    - `bun run template:sync-plan -- --app ../acme-monitor --out upgrade-review/acme-monitor-3.29.0`
    - `--from` and `--to` must each resolve to a template tag (`v<version>`) in the Spernakit checkout; an untagged version is rejected with "Template tag v<version> was not found".
    - `--from` must also be at or above 3.29.0; older sources are rejected.

### `sync-fleet-manifest.ts`

- **Purpose**
    - Rewrites `spernakit.psd1` from the values that own it: each app's tracked `package.json`
      (`version`, `spernakit_version`) and its runtime `config/<slug>.json` (`app.name`,
      `app.description`, `server.backendPort`, `server.frontendPort`).
    - Only the scalar values that moved are rewritten. The comment header, entry order, field order,
      and `=` alignment come from the existing file.
    - Fails closed: if any app directory is missing, any `package.json` is unreadable, or any entry
      has no `config/<slug>.json` to verify it against, nothing is written at all.
- **Run**
    - `bun run fleet-manifest:sync`
- **When**
    - In a template release (`cut-release`): on the stamped release commit in the canonical
      checkout, before the gate.
    - In a derived-app upgrade (`template-upgrade` Phase 10): immediately after the app's
      `spernakit_version` is stamped and before the upgrade commit.
    - `spernakit.psd1` is gitignored, so nothing else keeps it current; reconciling it by hand after
      `bun run check:fleet-manifest` has already failed is the failure this command exists to end.
      A derived app has neither the manifest nor that check, so there the command has nothing to do.

### `tsconfig.json`

- **Purpose**
    - TypeScript config for script-level typechecking.
- **Run**
    - `bunx tsc --project scripts/tsconfig.json`
