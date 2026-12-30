# Release Smoke Test Script

This document describes how to use `scripts/smoke.ts` wrapper to run the main smoke test chains.

The script runs page checks, auth-reset UI checks, crawl tests, application-specific tests,
and Docker-based flows with consistent exit codes and logging.

## Script Overview

- **Location**: `scripts/smoke.ts`
- **Runtime**: Bun (executes TypeScript natively)
- **Default mode**: `dev`
- **Behavior**:
    - Prints `Don't Panic.`, then, once the config loads, `Running smoke tests for mode: <mode>` on its own line
    - Ensures that `logs/` directory exists
    - Runs each step via `runCommand()`, which:
        - Executes the command as a subprocess
        - Checks the exit code
        - The full QC run aggregates independent step failures; fast QC and the lifecycle modes stop on the first non-zero code
        - Prints clear `[OK]` / `[FAIL]` / `[CACHED]` messages

## CLI Flags

| Flag             | Short | Description                                      |
| ---------------- | ----- | ------------------------------------------------ |
| `--mode <mode>`  | `-m`  | Mode to run (default: `dev`)                     |
| `--force`        | `-f`  | Bypass cache, run all steps (qc mode only)       |
| `--fast`         |       | Run the cached inner-loop subset (qc mode only)  |
| `--cache-status` |       | Show cache status without running (qc mode only) |

## Configuration: `scripts/smoke.json`

The wrapper reads its steps from `scripts/smoke.json` with the following structure:

```json
{
	"modes": {
		"<mode>": {
			"steps": [{ "command": "...", "description": "..." }]
		}
	}
}
```

Currently defined modes:

- `dev` - full dev smoke (crawl test)
- `preview` - preview smoke (auth reset UI, crawl)
- `docker-local` - docker dev stack smoke
- `docker-prod` - docker prod stack smoke
- `qc` - check-only quality checks: drift, typecheck, lint, build, api-types, format check, deps
- `screenshots` - production frontend capture with release evidence
- `reset` - full package reset, QC, and Docker rebuild without publishing

Each step maps directly to a `command` plus a human-readable `description` used in log output.

## Supported Modes

### 1. Dev

Runs the main dev smoke flow against existing (non-docker) dev servers.

Command:

```bash
bun run smoke:dev
# or directly:
bun scripts/smoke.ts --mode dev
```

Steps (in order):

1. `bun run stop`
    - Stop any running processes.
2. `bun scripts/clear-logs.ts`
    - Clear logs.
3. `bun run start`
    - Start services in background.
4. `bun scripts/wait-for-http.ts --url http://localhost:{{BACKEND_PORT}}/api/v1/health --timeoutMs 30000`
    - Wait for backend to be ready.
5. `bun scripts/wait-for-http.ts --url http://localhost:{{FRONTEND_PORT}} --timeoutMs 30000`
    - Wait for frontend to be ready.
6. `bun run test:security-fixes`
    - v2 signed-nonce API-key scheme and reset consumption race regressions.
7. `bun run test:password-reset-consumption`
    - A password reset fails, and leaves the account as changed, when its token expires, the account is deleted, the password changes or the token is replaced during hashing; exactly one of two concurrent resets wins.
8. `bun run test:api-key-request-signing`
    - Native ESM/CJS numeric-parameter validation and encoded paths pass before mandatory API-key signing checks refuse unsigned, missing-header, duplicate-nonce and nonce-substitution requests on the running backend.
9. `bun run test:auth-reset-api`
    - Password reset endpoints reject bad requests on the running backend.
10. `bun run test:auth-reset-ui-dev`
    - Test auth reset UI (dev).
11. `bun scripts/crawltest.ts --mode dev`
    - Crawl test (dev).
12. `bun run verify-compression --mode dev`
    - Verify gzip compression on backend responses (warn-only in dev).
13. `bun run stop`
    - Stop services.

### 2. Preview

Targets the preview environment endpoints.

Command:

```bash
bun run smoke:preview
# or directly:
bun scripts/smoke.ts --mode preview
```

Steps (in order):

1. `bun run test:auth-reset-ui-preview`
    - Test auth reset UI (preview).
2. `bun scripts/crawltest.ts --mode preview`
    - Crawl test (preview).

### 3. Docker Local

Builds and runs the local docker stack, then smoke-tests it using the crawl test.

Command:

```bash
bun run smoke:docker-local
# or directly:
bun scripts/smoke.ts --mode docker-local
```

Steps (in order):

1. `docker compose -p {{APP_SLUG}}-smoke -f docker-compose.yml -f docker-compose.test.yml down -v`
    - Remove an earlier run's container and the first sign-ins that went with its database.
2. `docker compose -p {{APP_SLUG}}-smoke -f docker-compose.yml -f docker-compose.test.yml up -d --build`
    - Docker up (local build, TST mounts under APPDATA_ROOT).
3. `bun scripts/wait-for-http.ts --url http://localhost:{{FRONTEND_PORT}}/api/v1/health --timeoutMs 60000 --container {{APP_SLUG}}-dev`
    - Wait for docker-local stack to be ready.
4. `bun scripts/crawltest.ts --mode docker-local`
    - Crawl test (docker-local).
5. `bun run verify-compression --mode docker-local`
    - Verify gzip compression on backend responses (required).
6. `docker compose -p {{APP_SLUG}}-smoke -f docker-compose.yml -f docker-compose.test.yml down -v`
    - Docker down (local).

### 4. QC (typecheck, lint, format, build)

Runs the check-only quality gate chain listed below (the authoritative list is `scripts/smoke.json` mode `qc`; this document is generated from it). It does not rewrite source files. Use `bun run qc:fix` when you explicitly want lint and formatting repairs before validation.

Command:

```bash
bun run smoke:qc
# fast inner-loop checks only:
bun run smoke:qc:fast
# or directly:
bun scripts/smoke.ts --mode qc
```

Steps (in order):

1. `bun run check:drift`
    - Template drift check. A skip means that nothing was compared, because the template repository or its tag is missing.
2. `bun run check:lucide-imports`
    - Named lucide-react imports resolve to icons the installed package ships.
3. `bun run test:lucide-names`
    - Lucide icon-name mapping matches the import-rewrite plugin.
4. `bun run test:strip-css-fallbacks`
    - The CSS fallback-strip plugin removes a fallback only when its whole selector matches, so a merged selector list keeps its own declarations.
5. `bun run check:smoke-steps`
    - Runbook carries every template smoke step at this app's template version.
6. `bun run check:fresh-release`
    - Fresh public baseline content check.
7. `bun run test:fresh-release`
    - The fresh-release validator rejects stale baseline content, and the release workflow and sync-plan floor still match the baseline version.
8. `bun run test:init-exclusions`
    - Initializing an app copies the locked Smokestack tree without retired paths and refreshes branded workspace identities before frozen installation.
9. `bun run check:feature-id-directory`
    - Feature id matches its directory.
10. `bun run check:template-feature-versions`
    - Template feature ownership version markers.
11. `bun run test:template-feature-versions`
    - Template feature ownership marker regression.
12. `bun run check:template-features`
    - Template feature records match the template.
13. `bun run test:template-features`
    - Template feature sync regression.
14. `bun run check:config`
    - Config invariants check.
15. `bun run check:schema-drift`
    - Config schema artifact drift check.
16. `bun run config:validate`
    - Config schema validation (defaults + example + instance).
17. `bun run test:config-preflight`
    - Production config preflight rejects placeholder secrets without disclosing values.
18. `bun run test:secrets-file`
    - Split-secrets loader resolves dot-paths and fails fast on dangling *Ref fields.
19. `bun run test:retention-zero`
    - retention.*Days = 0 keeps rows forever against a real database; positive windows still purge.
20. `bun run test:impersonation-audit`
    - Impersonated mutations persist userId + impersonatedBy; kill-switch blocks start but not stop.
21. `bun run test:page-size-options`
    - The rows-per-page controls offer one shared list of sizes, and the size in force is always on it.
22. `bun run test:validation-union-values`
    - A rejected request is told which values a union accepts rather than the word string once per member, and is never told what it sent.
23. `bun run test:memory-health-thresholds`
    - The memory health check answers to its configured thresholds on this runtime rather than reporting healthy whatever the process is using.
24. `bun run test:metrics-history-window`
    - Metrics history returns points spanning the range that was asked for rather than the newest hundred minutes of it.
25. `bun run test:workspace-role-predicate`
    - hasWorkspaceRole decides the workspace-role question without side effects, and requireWorkspaceRole never disagrees with it.
26. `bun run test:oauth-secret-update`
    - An OAuth provider's client secret still decrypts to itself after settings updates that do not carry it, and an empty secret clears it.
27. `bun run test:admin-email-verification`
    - Accounts an administrator creates or edits can verify their address.
28. `bun run test:admin-reset-email`
    - An administrator's reset email is actually sent with the generated token, and a server that cannot send refuses without marking the account.
29. `bun run test:logger-configured`
    - The application logger is replaced by the configured one once configuration loads, in every entry point that loads it.
30. `bun run test:webhook-tls-name`
    - An alert webhook pinned to a resolved IP verifies its certificate against the configured hostname, IPv6 pins keep their brackets, and blocked IPv4 and IPv6 literals are refused at startup and at call time.
31. `bun run test:upload-validation`
    - Images and PDFs require recognized signatures, binary uploads skip the text line-length check, text formats keep it, and the request-body ceiling leaves room above storage.maxFileSize.
32. `bun run test:error-log-wiring`
    - Application errors reach logs/<name>.error.log in every logging mode, redacted the same way, while the main log keeps every level.
33. `bun run test:onboarding-password-step`
    - The onboarding checklist reports the sysop password change from the database rather than affirming it, with the first-login toggle off and on.
34. `bun run test:onboarding-reset`
    - Completing and resetting onboarding each return the state they just wrote, through a warm settings cache, and a completion after a reset records who and when.
35. `bun run test:audit-outcome-filter`
    - A failed sign-in is filterable by outcome, carries its status on the row, and names the account it tried to use.
36. `bun run test:audit-plugin-lifecycle`
    - Extracted audit lifecycle phases preserve exclusions, response details, and actor attribution.
37. `bun run test:audit-secret-redaction`
    - Audit rows never store a credential: provider keys, Bearer tokens, credential fields and URL userinfo or query are removed from details, and identifiers survive.
38. `bun run test:temp-db-teardown`
    - A temp-database gate removes exactly the directory it created, however the gate ends, and a leftover is reported as a [WARN] with its path and error code instead of hidden.
39. `bun run test:security-txt`
    - security.txt names a contact that reaches somebody, or answers 404.
40. `bun run test:smtp-silent-server`
    - A mail server that accepts and never greets fails the send within 15 seconds.
41. `bun run test:smtp-config-masked`
    - The SMTP config routes return the masked configuration, never the stored settings row with its encrypted password.
42. `bun run test:db-admin-redaction`
    - The database-admin console redacts every credential column and argon2 or 64-hex values, keeps flag and timestamp columns, and blocks writes to credential columns.
43. `bun run test:release-notes-changelog`
    - A Spernakit release's notes are its changelog sections since the previous release, read from the tagged commit, build- and chore-typed changes included; a derived app's stay commit-based.
44. `bun run test:child-output-redaction`
    - Child stdout and stderr redact chunked, multiline, escaped, bearer, and assignment-shaped secrets.
45. `bun run test:cookie-headers`
    - Auth cookie set and clear headers derive Secure only from validated configuration.
46. `bun run test:data-viewer-read-only-tables`
    - The data panel offers no insert, edit or delete on a table the server lets nobody change.
47. `bun run test:date-format-preferences`
    - Every date, time, seconds, and timezone preference reaches shared and dashboard timestamps.
48. `bun run test:erd-table-select`
    - The Database tab's table-selection rule sets the table, applies the panel and drops the Data page in one URL update that keeps unrelated parameters.
49. `bun run test:health-config-draft`
    - System Health's numeric settings are checked and saved together: only edited fields are sent, within range and with the threshold pairs in order, and an edit made during a save survives it.
50. `bun run test:field-encryption-rotation`
    - Every shared-helper encrypted database field rotates atomically with previous-key fallback.
51. `bun run test:lockout-refresh`
    - Refresh replay and ambiguous rotation collisions clear cookies and end that sign-in, access tokens included.
52. `bun run test:logout-audit-attribution`
    - A sign-out audit row names the user who signed out, not System.
53. `bun run test:mfa-token-transport`
    - MFA challenge tokens use router state or a one-time URL fragment, the fragment is replaced before the form renders, and query-string tokens are ignored.
54. `bun run test:password-policy`
    - Common and application-derived passwords are rejected at registration, reset, and profile boundaries.
55. `bun run test:prettier-cache`
    - Prettier's persistent cache reuses unchanged files and invalidates changed misformatted content.
56. `bun run test:function-size-gate`
    - The function-size ratchet reads rule offenders with their measures, refuses fatal, rule-less, empty and non-JSON ESLint reports, refuses to re-record a baseline, and its cache entry covers everything it measures.
57. `bun run test:runtime-cache-inputs`
    - Each cached step keys the files it reads at run time (copied assets, documents, license material, migrations), checked through the runner's own input collector.
58. `bun run test:run-tests`
    - bun run test selects every qc test step and only the setup they name, refuses setup it cannot meet, replays nothing, runs to the end and names each step that failed or did not run.
59. `bun run test:refresh-sessions`
    - One user signed in on several browsers keeps each sign-in: refresh, replay, logout and password change end only the sign-ins they mean.
60. `bun run test:secret-permissions`
    - Synthetic config and split-secret paths are repaired to owner-only permissions on this OS, only the /app/config mount boundary tolerates a refused chmod, and a broken config never has its content quoted.
61. `bun run test:config-key-files`
    - New keys go only into owner-only files: the container's first start and generate-keys secure a file before they write to it, and generate-keys rotates and backs up the config that CONFIG_DIR selects.
62. `bun run test:acl-child-environment`
    - The Windows ACL helper starts icacls and whoami by their System32 path with only the OS variables they need, and makes a path owner-only by SID, even without USERNAME.
63. `bun run test:scheduler-long-interval`
    - A scheduled task whose interval passes setTimeout's 24.8-day ceiling waits in chunks and runs once at its deadline, cancels cleanly mid-wait, and an interval past 2^53 - 1 is refused.
64. `bun run test:scheduler-catch-up`
    - A task whose last run was interrupted or failed is due from its last success at startup, and a restart arms a task for the time it has left, not a full interval.
65. `bun run test:scheduler-maintenance-failure`
    - A scheduled backup or vacuum that does not succeed, and an integrity check that finds damage, are recorded and returned as failed with an error, and a successful one as completed with its usual result.
66. `bun run test:scheduler-run-history`
    - A task that runs every minute or more often keeps its newest success and its newest failures, slower tasks keep every run, and one cleanup removes all that is older than the retention.
67. `bun run test:scheduler-task-changes`
    - A task that is running cannot be started again, one disabled or rescheduled while it runs keeps no old timer, and a change that cannot be stored leaves setting, list and timer as they were.
68. `bun run test:smoke-cache-status`
    - QC cache status loads once, hashes each file once, preserves order, and matches serial decisions.
69. `bun run test:smoke-failure-policy`
    - Fast QC stops after the first failure while full QC aggregates independent failures.
70. `bun run test:static-delivery-probe`
    - Binary gzip and Brotli bodies plus every nginx delivery policy branch fail closed.
71. `bun run test:claim-app-license`
    - A new derived app's LICENSE names whoever runs init, or a placeholder, never the template author, and keeps the template's MIT notice.
72. `bun run test:vendored-licenses`
    - Vendored shadcn provenance pins an immutable commit and rejects unrecorded generated UI files.
73. `bun run test:license-collect-workspace`
    - The license collector reports the version installed for the declaring workspace and falls back to the root copy.
74. `bun run test:image-store-listing`
    - The image license check keys each Bun store package by its own manifest, probes every copy's own directory, and treats image metadata as data.
75. `bun run test:nginx-security`
    - Nginx security policy regression catches missing COOP or CORP and forced COEP.
76. `bun run test:auth-before-validation`
    - A caller the route would reject is answered 401 or 403 before the body is validated, the rejection says nothing about the schema, public routes still return 400, and no route guards from beforeHandle.
77. `bun run test:api-key-limits`
    - Expired API keys take no place and hold no name, and the scopes on offer are the ones the server accepts.
78. `bun run test:api-key-request-signing`
    - Native ESM/CJS numeric parameters preserve transformation, invalid values are rejected, and encoded and wildcard paths retain their behavior. Mandatory API-key request signing then refuses a bare key, each missing signing header, an empty header, a duplicate nonce, a nonce-substitution replay and a malformed timestamp; a correctly signed request authenticates.
79. `bun run test:auth-fixture-isolation`
    - The auth fixture's disposable boot runs in its own temp root and config directory, deletes the shell's slug-derived secret environment names, signs with real P-256 keys, and cleans up after a failure at each guarded step and after a normal run, leaving the project's config/ and data/ files unchanged.
80. `bun run test:auth-rate-limit-state`
    - Settings reports the pre-boot rateLimit.authEnabled kill-switch alongside the editable auth rate limit switch, so the page cannot say requests are throttled while they go through, and the plugin and the settings API decide that from one shared rule.
81. `bun run test:auth-account-rate-limit`
    - The account-level limit on sign-in and password reset reads the account from the parsed body, in every format and in the one field each route uses: an account's attempts from many addresses are refused 429 with Retry-After once its budget is spent, another account still proceeds, and a body that names no account or cannot be read falls back to the per-IP limit.
82. `bun run test:auth-session-rate-limit`
    - Refresh and logout have their own rate-limit bucket, keyed by the verified refresh-token user or else the IP, so a burst of failed logins from one address cannot answer that address's sessions 429 on refresh.
83. `bun run test:email-normalization`
    - An email address is stored and matched in lowercase by registration, sign-in, password reset, administrator edits, OAuth and the seed; the migration lowercases stored addresses and, when two accounts would share one, fails without changing anything.
84. `bun run test:password-change-claim`
    - Changing your own password is refused, and changes nothing, when the password is changed or the account deleted while the request runs; an undisturbed change records one history row and ends the sessions.
85. `bun run test:password-change-guard`
    - An account that must change its password can read /health, as a visitor can, and is still refused everywhere else, and a reset by email link or by an administrator changes that at once.
86. `bun run test:step-up-rate-limit`
    - Changing the password, changing the email and setting up MFA share ten tries at the current password per user, then answer 429 with Retry-After, and a right password gives them back.
87. `bun run test:public-route-surface`
    - Every route the application registers refuses an anonymous caller unless it is listed as public with a reason, and the list carries no entry that is stale or already guarded.
88. `bun run test:swagger-dev-only`
    - Production loads neither swagger nor the zod it carries; the docs load only through a dynamic import in development and in the spec extractor.
89. `bun run test:openapi-health-examples`
    - The /health OpenAPI description and both 200 examples match the handler's { lastChecked, status } shape.
90. `bun run test:bug-report-supersede`
    - A corrected bug report can name the one that replaced it, both reports read the link back, the default inbox stops counting the superseded one as open work, and a link that is circular, self-referential, or points at nothing is refused.
91. `bun run test:bug-report-whitespace`
    - A bug report whose description is empty once trimmed is refused rather than stored, every field the service trims is trimmed before the schema sees it, a description opening with a blank line still gets a title, and a page URL is sent, stored and answered without its query, fragment or user info.
92. `bun run test:dashboard-not-found`
    - A deleted dashboard renders the page not-found state with a route back, is not retried, and the error boundary still renders readable text for errors that are genuinely unexpected.
93. `bun run test:alert-list-widget`
    - The custom dashboard Alert List shows unresolved health alerts to an ADMIN in a private view, says all clear only after a successful response, shows an error state for a failed request, and shows no alert content in a public view or below ADMIN even with a warm cache.
94. `bun run test:dashboard-share-revoke`
    - A dashboard share link can be revoked, answers like an unknown token afterward, rotates on the next share, and is cleared when the dashboard is deleted; a widget's time range comes from the shared list.
95. `bun run test:view-transition-abort`
    - Navigating again before a view transition has finished raises nothing, a transition that failed for another reason is still reported, a navigation that ran no transition is untouched, the cross-document opt-in stays out of the stylesheet, and the crawl is not taught to ignore the message.
96. `bun run test:dialog-focus-return`
    - A dialog dismissed after being opened from a data-table row actions menu puts focus back on that row's menu button rather than on the document body, because the origin an overlay is handed is resolved to something that is still on the page once the menu has closed.
97. `bun run test:dialog-form-survival`
    - A dialog form is put back to its starting state when it opens and at no other time, so a submission the server refuses leaves every field as it was and a dialog the parent closes on success opens empty next time.
98. `bun run test:step-up-password-message`
    - A form that asks an already signed-in user for their current password says that the current password is wrong when it is, from every surface that asks for one, and answers with a status that does not send the client off to refresh the session or sign the user out.
99. `bun run test:unique-constraint-conflicts`
    - A uniqueness check judges the same rows as the unique index behind it: a revoked API key name can be used again; a username or email held by a soft-deleted account answers 409 on user update and email-change confirm instead of a 500, and check-username reports it as not available.
100. `bun run test:user-delete-owner-guard`
     - Deleting a user who owns an active workspace answers 409 RESOURCE_PROTECTED and says to delete the workspaces first, bulk delete fails that user's item the same way, and bulk delete and bulk role change evict the user cache.
101. `bun run test:username-parity`
     - The browser refuses exactly the usernames the API refuses, because the rule lives once in the shared policy and nothing under frontend or backend keeps its own copy of the allowed characters or builds its own verdict out of the shared bounds.
102. `bun run test:render-phase-sync`
     - A component that adjusts state during render compares against a sentinel nothing else writes, so a form seeded from the record it was opened for still holds what the user typed.
103. `bun run test:auth-entry-guidance`
     - Sign-in can show the password, registration lists its rules first, and the recovery pages lead to a new password reset link.
104. `bun run test:bad-request-recovery`
     - A read the API refuses as malformed is not retried and does not replace the page it came from, so a stale filter in the address leaves the table, the search box and the actions usable and says what happened.
105. `bun run test:workspace-header-contract`
     - A request that names no workspace is refused with one status and one message on every route, the caller's role is settled before the header is read, a workspace a SYSOP names scopes the listing rather than being discarded, a workspace that does not exist is answered 404 on every listing that reads the header rather than an empty page on some of them, and no route reads the header without authorizing it or words the header's messages itself.
106. `bun run test:workspace-subresource-existence`
     - A workspace sub-resource answers 404 for a name that points at nothing, whether that is a workspace a soft delete left members behind in or a user id no account carries, while a non-member still hears the same status either way, a real duplicate member still conflicts and an existing workspace answers as before.
107. `bun run test:wait-for-http`
     - Docker readiness failures print bounded container log diagnostics.
108. `bun run test:wait-for-port`
     - start, dev, dev:quick and stop only count, record and end their own servers, and start tells a crashed one from a slow one.
109. `bun run check:db-location`
     - Database location guard (ASSERT-010: DB files only under data/).
110. `bun run check:no-inline-references`
     - Inline .references() ban (ASSERT-012).
111. `bun run check:secrets-shape`
     - Secrets file shape parity.
112. `bun run check:nginx-security`
     - Every nginx frontend response block retains COOP and CORP while COEP remains opt-in.
113. `bun run check:leak-guard`
     - Leak-guard hook self-test (synthetic fixtures).
114. `bun run check:licenses`
     - Third-party license inventory matches the installed graph.
115. `bun run check:shared-core`
     - Delivered shared-core files match their locked owner release.
116. `bun run test:fleet-manifest`
     - Fleet manifest validator regression self-test.
117. `bun run test:fleet-manifest-sync`
     - Fleet manifest writer regression self-test.
118. `bun run check:fleet-manifest`
     - Fleet manifest matches packages and runtime configs.
119. `bun run check:image-publication`
     - Template image publication guard.
120. `bun run check:process-env`
     - Process environment access check.
121. `bun run check:env-spread`
     - Child processes receive only the environment they need.
122. `bun run check:git-window-hide`
     - Direct Git subprocesses hide their Windows console window.
123. `bun run check:audit-artifact-hygiene`
     - No audit report claims a date that has not happened yet.
124. `bun run check:max-lines`
     - 300-line max-lines gate.
125. `bun run check:function-size`
     - Function-size ratchet: no change may add functions over complexity 7 or over 40 lines beyond the repository's committed baseline.
126. `bun run check:script-targets`
     - Every package.json script resolves to a real file and task.
127. `bun run check:cached-step-entries`
     - Every file a cached qc step runs is a file its cache keys.
128. `bun run check:gates-wired`
     - Every test:* script is run by a smoke step, or excused by name with a reason.
129. `bun run test:gates-wired`
     - The wired-gates check fails on an unwired script, a prefix of a wired name, and a reasonless or stale excuse.
130. `bun run test:gate-conventions`
     - Gate conventions meta-gate regression self-test.
131. `bun run check:gate-conventions`
     - Every gate follows scripts/smokestack/docs/gate-conventions.md.
132. `bun run test:gate-skip-reports`
     - Each template gate that skips a whole run reports the reason to the runner, and prints and exits as it does by hand.
133. `bun run check-application`
     - Application check.
134. `bun run test:destructive-comments`
     - Destructive-confirmation reads code not prose (comment stripping and waiver honouring).
135. `bun run test:destructive-evidence`
     - Destructive-confirmation evidence resolver assertion (window and one-level handler hop).
136. `bun run check:destructive-confirmation`
     - Destructive mutation confirmation check.
137. `bun run test:mutation-denylist`
     - Database-admin mutation-denylist assertion (api_keys, audit_logs, scheduled_task_executions, token_blacklist, users).
138. `bun run check:docs`
     - Documentation consistency check.
139. `bun run test:seed-credentials-never-logged`
     - Seed credentials never reach a log file: display is a TTY-gated direct console write.
140. `bun run test:seed-rerun-honesty`
     - A seed rerun shows no credentials it does not apply, and a development seed shows its known ones on a console only.
141. `bun run test:first-sign-ins`
     - A new production installation writes its first passwords into a file that only the account of the server can read, or creates no account; a failure halfway leaves neither.
142. `bun run test:alert-cooldown`
     - A check that stays degraded or unhealthy keeps one open alert and reminds from it once per cooldown, escalation sends a critical at once, and a healthy check resolves its alert.
143. `bun run test:ws-revalidation-ceiling`
     - The WebSocket revalidation timer always runs the full check, so a recent message-driven check cannot push the next one past the configured two-minute interval.
144. `bun run test:websocket-token-revocation`
     - An open WebSocket closes once the access token it was opened with is revoked on its own, as a logout does, while another browser keeps its socket.
145. `bun run test:websocket-delivery-token`
     - Every WebSocket delivery checks the token the connection was opened with: an expired token gets nothing and a 1008 close so the client reconnects, and a revoked one gets nothing and a 4403 close, without waiting for the periodic revalidation.
146. `bun run test:notification-broadcast-atomicity`
     - A notification broadcast stores a row for its whole audience or for nobody, and open sessions hear of it only once it is stored.
147. `bun run test:websocket-entitlements`
     - An open WebSocket receives only what its user may receive now: a demoted ADMIN or SYSOP and a removed member stop receiving admin and workspace events at once, while deletion, lock and revocation still close the socket.
148. `bun run test:totp-replay`
     - An accepted TOTP code consumes its time step, so the same code can't be used again while it is still valid, at login or for the MFA lifecycle checks.
149. `bun run test:workspace-deleted-hook`
     - Workspace deletion runs the handlers registered with onWorkspaceDeleted in order inside its own transaction, so a failing handler rolls the delete back and is named, and with none registered deletion is unchanged.
150. `bun run test:worktree-hooks-path`
     - Installing in an upgrade worktree with extensions.worktreeConfig on writes that worktree's own core.hooksPath, so the main checkout keeps running its own guards, and the template's hooks-path reader judges each checkout by the hooks git dispatches. With it off, the install is refused where it would change the main checkout's hooks.
151. `bun run test:domain-route-aggregator`
     - An app initialized from HEAD ships routes/domain.ts mounted once by create-api-app.ts with no route override, and with the documented app aggregator added, ReturnType<typeof createApiApp> keeps the template's and the app's routes fully typed.
152. `bun run test:migration-runner-safety`
     - The CLI and startup migration runners refuse unknown journal hashes and orphaned files, check foreign keys before COMMIT, record content hashes, and refuse startup when a failed migration cannot be restored, when the pre-migration backup cannot be written, or when a missing or empty journal leaves .sql files unlisted.
153. `bun run test:deploy-local-prod-config`
     - deploy:local-prod writes a config the production validator accepts and refuses plain-HTTP non-loopback URLs.
154. `bun run check:version-refs`
     - Current-state version claims in docs match package.json.
155. `bun run check:crawl-route-coverage`
     - Every page the router registers is one the crawl is required to visit, or is exempt with a reason.
156. `bun run check:smoke-docs`
     - Smoke runbook matches scripts/smoke.json and lists the app-owned qc steps.
157. `bun run test:smoke-docs-app-steps`
     - The runbook lists qc steps only scripts/smokestack/smokestack.json runs, keeps argument boundaries, and drops the list when none remain.
158. `bun run typecheck`
     - Typecheck.
159. `bun run lint`
     - Lint.
160. `bun run build:bundle`
     - Build the frontend bundle; the typecheck step has checked its types.
161. `bun run verify-minification`
     - Verify bundle minification and total size budget.
162. `bun run regression:fingerprint`
     - Record the browser, Bun and puppeteer the regression suite runs on.
163. `bun run test:regression-suite`
     - The application's never-break flows in tests/regression-suite.md pass end to end in a browser.
164. `bun run check:critical-path`
     - Verify critical-path size, React runtime placement, and no preload waterfall.
165. `bun run check:api-types`
     - API type contract validation.
166. `bun run check:feature-integration`
     - Feature integration check.
167. `bun run test:feature-integration`
     - Feature integration rejects unmounted flat route modules.
168. `bun run check:schema-parity`
     - SQLite/PG schema parity check.
169. `bun run check:migration-copies`
     - Copy steps of rebuilt tables read only columns that the old table has.
170. `bun run test:migration-copies`
     - The check of copied columns finds a new column however it is quoted, and lets a right rebuild pass.
171. `bun run test:backup-compression`
     - Backup decompression guard rejects high-ratio archives and cleans up.
172. `bun run test:backup-route-contract`
     - A failed restore answers 500 with the standard error, the code SERVER_RESTORE_FAILED and the reason, and the page shows that reason instead of a general server error.
173. `bun run test:backup-staging`
     - Every backup, restore and key rotation stages plaintext in an owner-only folder and publishes only finished archives; with encryption on only encrypted archives are listed.
174. `bun run test:bundle-budget`
     - Bundle budget stays app-owned and is only enforced with matching provenance.
175. `bun run test:crawl-credentials`
     - Crawl login resolves from the seed account and never from a tracked config file.
176. `bun run test:crawl-rules`
     - The crawl refuses a page that ends somewhere else, counts only sign-in answers of 401 as expected, follows only links of the app, opens every public page and records LCP.
177. `bun run test:crawltest-empty-crawl`
     - A crawl that finds no routes, or whose --start-from matches none, fails; only a real route content assertion lets a crawl pass.
178. `bun run test:critical-path-budget`
     - Critical-path budget stays app-owned and regenerates both recorded limits.
179. `bun run test:lost-lines`
     - Upgrade audit reports app-authored lines the template copy deleted.
180. `bun run test:override-deltas`
     - Override report names the template content each .templateoverrides entry withholds.
181. `bun run test:override-ahead-expiry`
     - An AHEAD .templateoverrides entry fails the upgrade check once the selected target reaches its expiry version or blob.
182. `bun run test:regression-suite-parser`
     - The regression-suite parser refuses commented-out, unfailable, gapped, off-origin and CSS-selector cases.
183. `bun run test:smoke-steps`
     - Smoke step comparison names a template step a derived app's runbook lost.
184. `bun run test:reset-packages`
     - Package reset preserves dependencies when the frozen-install preflight fails.
185. `bun run test:clear-logs`
     - Clearing logs removes this repository's own runtime and runbook output and nothing else.
186. `bun run test:detached-log-retention`
     - The logs of bun run start rotate, keep seven older files and hold no secret.
187. `bun run test:scaffolded-hooks`
     - Scaffolded pre-push hook replays refs through both release guards.
188. `bun run test:gate-scripts`
     - Sanctioned gate-command mapping holds: exact forms only, drift-equal.
189. `bun run test:template-drift`
     - Drift reports build-critical structural lines and files removed by the template.
190. `bun run test:template-sync-plan-config`
     - Planning a template sync finds the app's branding and changes nothing in the app.
191. `bun run format:check`
     - Format check.
192. `bun run test:aidd-format`
     - aidd metadata format gate self-test (synthetic fixtures).
193. `bun run check:aidd-format`
     - Tracked .aidd metadata matches the repository Prettier shape.
194. `bun run check-deps`
     - Check dependency versions.
195. `bun run report:advisories`
     - Report each bun audit advisory with its package, locked version, path from a direct dependency and fixed version; report only, never fails.
196. `bun run test:report-advisories`
     - The advisory report names the locked version, the path from a direct dependency and the fixed version for a known-advisory lockfile, drops a fixed one, and skips without failing when the audit cannot run.
197. `bun run check:dead-code`
     - Dead code detection (knip).

App-owned steps (scripts/smokestack/smokestack.json):

1. `bun run test:oauth-registration-switch`
    - With self-registration off, an OAuth sign-in for a new profile creates no account and logs AUTH_REGISTRATION_DISABLED, while a linked account still signs in; the email-collision refusal promises no linking feature.
2. `bun run test:auth-settings-unreadable`
    - An authentication settings row that doesn't parse, isn't an object or holds a rejected field reads with self-registration closed for POST /auth/register and OAuth first sign-in, keeps its valid fields, and logs one error per cache load.
3. `bun run test:credential-change-cancels-links`
    - Changing an account's password or email cancels the email-change and password-reset links issued before it.

### 5. Docker Prod

Builds the production image locally, verifies its license notices, then runs the production docker-compose stack and crawl-tests it. Nothing is pulled from or pushed to a registry: Spernakit builds container images as local verification artifacts only (see `licenses/CONTAINER-DISTRIBUTION.md`).

Command:

```bash
bun run smoke:docker-prod
# or directly:
bun scripts/smoke.ts --mode docker-prod
```

Steps (in order):

1. `bun run config:validate -- --node-env production`
    - Preflight production config and placeholder secrets.
2. `bun run docker:image:build`
    - Build the production image.
3. `bun run check:image-licenses`
    - License notices present in the built image; base-image inventory current.
4. `bun scripts/reset-database.ts --force`
    - Reset database for clean Docker state.
5. `docker compose -p {{APP_SLUG}}-smoke -f docker-compose.production.yml down -v`
    - Remove an earlier run's container and the first sign-ins that went with its database.
6. `docker compose -p {{APP_SLUG}}-smoke -f docker-compose.production.yml up -d`
    - docker compose up (prod).
7. `bun scripts/wait-for-http.ts --url http://localhost:{{FRONTEND_PORT}}/api/v1/health --timeoutMs 60000 --container {{APP_SLUG}}`
    - Wait for docker-prod stack to be ready.
8. `bun scripts/crawltest.ts --mode docker-prod`
    - Crawl test (docker-prod).
9. `bun run verify-compression --mode docker-prod`
    - Verify gzip compression on backend responses (required).
10. `docker compose -p {{APP_SLUG}}-smoke -f docker-compose.production.yml down -v`
    - docker compose down (prod), with the volume of the first sign-ins.

### 6. Reset

Performs a complete package reset and rebuild, including local Docker image verification. Spernakit does not provide an image publication command.

Command:

```bash
bun run smoke:reset
# or directly:
bun scripts/smoke.ts --mode reset
```

Steps (in order):

1. `bun run stop`
    - Stop any running processes.
2. `bun scripts/clear-logs.ts`
    - Clear logs.
3. `bun scripts/reset-database.ts --force`
    - Reset database.
4. `bun run reset-packages`
    - Reset packages.
5. `bun run --cwd backend db:migrate && bun run --cwd backend db:seed`
    - Setup database (migrate schema + seed).
6. `bun run smoke:qc`
    - Smoke test QC.
7. `bun run docker:build && bun run docker:image:build`
    - Docker build (local and prod).

### 7. Screenshots

Builds and serves the production frontend, then captures the full crawl at 2250×1309. Each run
keeps its images and analyzer verdict in a separate versioned run directory. Release evidence
requires a clean committed candidate and complete route coverage.

Command:

```bash
bun run smoke:screenshots
# or directly:
bun scripts/smoke.ts --mode screenshots
```

Steps (in order):

1. `bun run build:frontend`
    - Build the production release frontend.
2. `bun run stop`
    - Stop any running processes.
3. `bun scripts/clear-logs.ts`
    - Clear logs.
4. `bun scripts/start.ts --check --preview`
    - Start services with the production frontend.
5. `bun scripts/wait-for-http.ts --url http://localhost:{{BACKEND_PORT}}/api/v1/health --timeoutMs 30000`
    - Wait for backend to be ready.
6. `bun scripts/wait-for-http.ts --url http://localhost:{{FRONTEND_PORT}} --timeoutMs 30000`
    - Wait for frontend to be ready.
7. `bun scripts/crawltest.ts --mode preview --screenshot-pages --404 --bug`
    - Crawl test with screenshots.
8. `bun run stop`
    - Stop services.

## Exit Codes and Logs

- The wrapper exits with code **0** only if **all** steps in the selected mode succeed.
- In the full QC run a failing step prints its `[FAIL]` line and the run continues; at the end it lists every failure and exits 1. Fast QC and the lifecycle modes stop at the first failing step and exit with that step's code.
- Key logs to inspect:
    - `logs/crawltest.log` - crawl tests (dev)
    - `logs/crawltest-preview.log` - crawl tests (preview)
    - `logs/crawltest-docker-local.log` - crawl tests (docker-local)
    - `logs/crawltest-docker-prod.log` - crawl tests (docker-prod)

Use this script and doc as the canonical way to run release smoke tests across dev, preview, docker-local, docker-prod, qc, and reset modes.

## Available bun Scripts

The following bun scripts are available in `package.json`:

| Script                       | Description                                                          |
| ---------------------------- | -------------------------------------------------------------------- |
| `bun run smoke:dev`          | Run dev smoke tests                                                  |
| `bun run smoke:preview`      | Run preview smoke tests                                              |
| `bun run smoke:docker-local` | Run docker local smoke tests                                         |
| `bun run smoke:docker-prod`  | Run docker prod smoke tests                                          |
| `bun run smoke:qc`           | Run check-only quality checks (typecheck, lint, format check, build) |
| `bun run smoke:reset`        | Full package reset and rebuild without publishing                    |
| `bun run smoke:screenshots`  | Production frontend capture with release evidence                    |

## Related Scripts

| Script                        | Description                                                                                                |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `bun run reset-packages`      | Remove node_modules, dist, package.lock and bun.lockb, keep bun.lock, and reinstall with --frozen-lockfile |
| `bun run db:migrate`          | Run pending Drizzle migrations                                                                             |
| `bun run db:migrate:status`   | Show migration status                                                                                      |
| `bun run db:migrate:baseline` | Mark migrations as applied (for existing databases)                                                        |
