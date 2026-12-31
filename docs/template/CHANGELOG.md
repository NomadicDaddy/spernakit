# Spernakit Changelog

This changelog defines the public Spernakit baseline. Future entries will describe changes from
this release.

## [3.59.0] - 2026-12-31

### Added

- **Settings > Scheduled Tasks says in plain words what each task does.** Every task has a title and a sentence, above all
  on what it deletes. The search finds a task by both, and by the internal name that the API and the logs use. An opened
  history shows that name.

### Changed

- **A new production installation writes its first passwords into a file.** It used to show them once, on a console, and
  a Windows service or a container has none, so nobody ever saw them. The file goes into the folder that the new setting
  `security.firstSignInsFolder` names, and only the account of the server can read it. Without that folder the first
  start stops, creates no account and says what to do. Development and installations that have accounts are unchanged.
- **Every account of a new production installation must choose a new password at its first sign-in,** whatever the setting
  "Require Password Change on First Login" says. The account in `testing.crawlLoginEmail` is no longer exempt there.
- A container keeps that file in a new volume, `first-sign-ins`. An app with compose files or a Dockerfile of its own
  adds the volume and the folder `/first-sign-ins`. `deploy:local-prod` prints the commands that show and delete the file.
- A container stops when it can't create the first accounts. It used to go on without them.
- **Spernakit is built and tested with Bun 1.5.0:** the version pins, Bun's types and the container image. Bun 1.4.5 or
  newer is still enough to run an app. With the new types, a script that starts a program counts one that ended without
  an exit code as failed (`exitCode ?? 1`); an app's own scripts may need the same.
- **A commit whose message names Claude as a co-author is refused.** The installed commit-msg hook does that when it
  runs, and says which line to take out. It comes with smokestack 1.7.0 and doesn't see the text of a tag or of a pull
  request.
- A crawl keeps its session when it restarts its browser, every 15 pages. It used to sign in again each time, and in an
  app with many pages `smoke:docker-prod` ran into the limit on sign-ins.
- **`check:gates-wired` counts a test only when something runs it without being asked:** the full gate, or a smoke mode
  that `supertest`, a workflow or the commit hook starts. A test in any other mode needs an `excusedTests` entry with a
  reason in `scripts/smoke.json`. An app's own tests against a running server are such tests.
- `smoke:screenshots` now checks the sign-in and password reset pages, and `smoke:docker-prod` the password reset
  endpoint. Both stood in modes that nothing started. `smoke:preview` is gone: `smoke:screenshots` builds, starts and
  crawls the same frontend.
- The browser suite tries a wrong password, as its ninth case.
- `smoke:docker-local` and `smoke:docker-prod` run in a Compose project of their own, `<slug>-smoke`, and remove its volume
  before and after. They no longer replace a running container that has the same name: Docker refuses, and the test
  stops. `smoke:docker-prod` adds `security.firstSignInsFolder` to a staging config that lacks it. The package scripts
  `docker:up:test` and `docker:down:test`, which only `smoke:docker-local` used, are gone.
- For an app's own seed code: `executeSeedOrchestration`, `seedUsersIfEmpty` and `resetDevSeedPasswords` no longer
  return a promise, and `executeSeedOrchestration` takes `isProduction`. `productionSeedNotice` is gone.
- Intervals of scheduled tasks stand in words ("Every 6 hours"), and the column sorts by length of time. The editor still
  takes `6h`.
- A task that has not run yet says so. It showed only a dash.

### Fixed

- **The first accounts are created all together or not at all.** After an error halfway, some of them stayed, and the next
  start took the database for a finished one.
- `smoke:docker-prod` overwrote a staging config with the one of the checkout when `APPDATA_ROOT` ended in `staging`
  without a slash.
- When the app can't start, the reason also stands in its log file. It was only on the console.
- **A crawl fails when a page sends it somewhere else.** A page that led to the sign-in page or to the dashboard counted
  as visited, so a broken page could pass. A page may still open its first tab, as `/settings` does.
- **A crawl opens the pages that need no sign-in,** for example those for a new password or a shared dashboard. It never
  looked at them.
- A shared dashboard's link that no longer works says so, and what to do. It said "Error 404".
- The browser suite has two more cases: an open shared dashboard disappears once its link has ended, and an account
  whose password an administrator set must choose an own one first.
- After its sign-in, a crawl still took every answer "401" for part of signing in. Now only the requests that check, start
  or renew a session may answer so. Before the sign-in, and while the crawl restarts its browser, any request may.
- A crawl no longer follows links to other sites, and it says so when its browser is gone and can't be started again.
- A crawl of a dev build waits for each page's LCP, and the analysis says how many pages gave one. Most were missing.
- A wrong interval of a scheduled task is explained at the field and stays there until the text changes. It used to be a
  short message in the corner.
- The error of a failed task run is shown in full in the history. It was cut off.
- **Opening Settings or your profile for the first time no longer moves the keyboard focus or announces a second page.**
  Both addresses lead on to their first tab, and that step counted as a change of page.

### Upgrade notes

- **An app with scheduled tasks of its own gives each a `title` and a `description`** in
  `backend/src/services/scheduler/schedulerTaskDefinitions.ts`. Both are required, so the app does not compile without them.
  The same goes for a script that calls `registerTask`.
- `formatScheduleExpression` is gone from `frontend/src/lib/formatters.ts`. `frontend/src/lib/taskInterval.ts` has
  `intervalInWords` and `shortInterval` instead.
- An app's own route that only leads on with `<Navigate>`, inside a layout page, takes
  `handle: { isRedirect: true } satisfies RedirectHandle`, as in `frontend/src/routes/settingsRoutes.tsx`. Without it the
  focus still moves on the first load there.

### Known issues

- The code audits were not rerun for this release. Security and logic were last checked on 2026-12-24, the other audits
  on 2026-12-09 or earlier; everything since then has had its own review.
- Somebody who signs in again within the same second in which their password was changed is sent back to the sign-in page
  once. Signing in again after that second works.
- Hiding passwords in logs doesn't cover everything, and this list may not be complete. In the backend's logs and in
  those of `start` and `dev`, keys and passwords from the app's own config are hidden wherever they appear. Any others
  stay readable inside JSON text such as `{"password":"…"}`, after `Authorization:` with a word other than Bearer, in a
  printed `curl -u name:password`, inside a web address (`https://name:password@…`), in a cookie header or a logged
  `cookie` field, and behind names that the rules don't know, such as `passwd`, `pwd` and `passphrase`. The logs of
  `start` and `dev` can also show part of a quoted password that has a space in it, and can miss one when its name and
  the colon arrive separately, on two lines. Our review found no log call in Spernakit's backend that writes a secret
  in these forms. An error message from outside code or an app's own logging could, and so could a SQL query that an
  administrator types, which goes into the audit log. Earlier versions have the same gaps. The fix is planned for a
  later version.
- The dialog that turns on two-factor authentication can be closed before the recovery codes are saved. It is already
  on by then, and those codes aren't shown again. Replace them under Profile > Security.
- Up to 3.54.0, the Docker Compose example in the deployment guide contained a field-encryption key and a cookie secret
  that work, and the app accepts both. **If you copied one of them, replace it:** CONFIGURATION.md describes how, under
  Key Rotation.
- This list isn't complete. Our reviews have 220 open findings (223 in 3.58.0). None are rated high or critical; 33 have
  no rating. About sixty concern what users or operators can meet. In some cases data can be lost or changed, mostly
  around database migrations and the first filling of a database, or when unsaved edits are dropped. A page can show a
  wrong or outdated result. Some protections have gaps, for example in how long a sign-in lasts and in what logs keep.
  And something can stop working without a clear message. The others concern smaller matters, tests and tools. All are
  planned for later versions.

## [3.58.0] - 2026-12-29

### Changed

- **`bun run start`, `dev`, `dev:quick` and `stop` only stop servers that they started themselves.** They used to end
  any program on the app's ports without asking, for example the server of a second checkout. Now they name
  the setting for the port, and the program with its process number when they can read them, and exit with an error. A
  server started with `dev:backend` or `dev:frontend` counts as such a program too.
- **A start counts only when the app's own server has the port.** `start` used to report "listening" and "running" when
  another program answered there.
- `dev:quick` records its servers like `dev`, so `bun run stop` finds them. It still writes no log files.
- `dev` ends with an error, and ends the other server too, when the backend or the frontend ends before it has its port.
  It used to go on with the one that was left.
- **The logs of `bun run start` no longer grow without end.** The backend's and the frontend's logs are moved aside at 10 MB
  and with the first line on a new day, and the seven newest are kept for each. The logs of `dev` follow the same rule.
  What is moved aside from now on has a new kind of name, such as `backend-2026-12-29T13-31-05-1.log`. On Windows, a log
  that another program has open goes on in the same file until it can be moved. The log of `dev` used to end there.
- The launchers write their logs themselves, so the package `rotating-file-stream` is gone. In an app's own script, the
  class `RotatingLog` takes the place of `createRotatingStream`.
- **Template features that are still open no longer land among an app's own work.** When an app's roadmap has a `v99.0`
  milestone for parked work, `template:sync-features` puts new ones there. Without one, nothing changes.

### Fixed

- On Linux and macOS, a server that ignores the request to stop is ended together with the process that started it. It
  could stay behind.
- `dev` shows the last lines of a server that ends or waits for a fix, which often say why. They stood only in the log.
- A process that belongs to another account no longer counts as ended just because this account may not touch it.
- A second request to stop no longer starts the backend's shutdown again while the first one is still running, for example
  when Ctrl+C is pressed twice.
- `template:sync-plan` and `check:drift` read the app's name and ports without creating a config or changing its
  permissions. In a checkout without a config they created one with new keys.

### Security

- **A failed alert webhook no longer puts its address in the app's log.** When the server answered with something other
  than HTTP, for example because the address was wrong, the log and the returned error named the whole address, and with
  many services its path is the key. Both hold only a short reason now, and the log names the host. **If alert webhooks
  are on, look for `Malformed_HTTP_Response fetching` in the app's logs. If you find it, revoke that address at the
  webhook's provider and enter a new one.** Changing it only in the app leaves the old one valid.
- **Settings > Runtime Config shows only the host of the alert webhook's address.** It showed the whole address to SYSOP
  users.

### Upgrade notes

- **Stop the app before you update.** A server that an older version started may have no complete record, and the new
  `start` and `stop` then only name it. Your next start says so; stop it by its process number.
- This solves the known issue that `start` and `stop` end any program on the app's ports.
- `findPidOnPortWindows`, `findPidOnPortUnix` and `probeHttpPort` are gone from `scripts/lib/process/ports.ts`. An app's
  own script that asked who has a port calls `findListeners` in `port-listeners.ts`. It returns a list of process
  numbers now, which can be empty. One that asked whether a port is taken calls `isPortFree` in `port-holder.ts`. It
  answers the other way around, and any program that accepts a connection counts. To wait for a successful HTTP
  response, use `scripts/wait-for-http.ts`.

### Known issues

- The code audits were not rerun for this release. Security and logic were last checked on 2026-12-24, the other audits
  on 2026-12-09 or earlier; everything since then has had its own review.
- The dialog that turns on two-factor authentication can be closed before the recovery codes are saved. It is already
  on by then, and those codes aren't shown again. Replace them under Profile > Security.
- Up to 3.54.0, the Docker Compose example in the deployment guide contained a field-encryption key and a cookie secret
  that work, and the app accepts both. **If you copied one of them, replace it:** CONFIGURATION.md describes how, under
  Key Rotation.
- This list isn't complete. Our reviews have 223 open findings. None are rated high or critical. Some concern what
  users or operators can meet, most of them small; the others concern tests and tools. They are planned for later
  versions.

## [3.57.0] - 2026-12-29

### Changed

- **The API takes a dashboard widget's time range only from the list on the page:** 1h, 6h, 12h, 24h, 7d and 30d. It
  used to store any short text, and answers 400 now. A widget that already holds something else still opens. Saving the
  widgets in the dashboard editor replaces that value with 6h, and an export writes 6h into its file. An app
  that offers a range of its own adds it to `WIDGET_TIME_RANGES` in `shared/src/dashboardWidgets.ts`.

### Fixed

- **On Windows, the app now uses your account's security ID (SID) to restrict access to the config folder and the secret
  files.** This fixes the startup error when `USERNAME` is missing. If the app can't read the SID, it reports the error
  and leaves the permissions unchanged.
- **On Windows, the permission check recognizes the built-in Administrator account.** Windows shortens that account's
  SID when it reports who has access, and the check for backups refused what it couldn't read. It now asks Windows for
  the full SID.
- **The helpers for temporary test databases try to remove their folders when the process exits,** including after an
  error or an early exit. They warn if they can't confirm the removal. An app's own tests get
  this through `startTempDatabase` and `startFixture`, without a change.
- **Two tests no longer read the project's own config.** A webhook address or a key in it could change the result of
  `test:audit-secret-redaction`. `initializeIsolatedConfig` in `scripts/lib/isolated-config.ts` is there for an app's own
  tests, too.

## [3.56.0] - 2026-12-28

### Fixed (data loss)

- **A comment above `PRAGMA foreign_keys=OFF` in a migration could delete rows of other tables without an error.** The
  migration runners looked for that line only at the very start of a statement. With a comment before it, foreign keys
  stayed on, and dropping the old table of a rebuild also deleted every row that hung on it with `ON DELETE CASCADE`.
  drizzle-kit writes no such comment, and on December 28, 2026 none of the apps had one. The runners now read past
  comments, at startup, in `db:migrate` and in a rollback.
- **The runners refuse a migration by name, before anything runs, if that line shares a piece with other statements or
  is spelled in a way they don't support.** Plain values such as `=OFF` and `=ON` are fine. The other statements were
  skipped before, and SQLite reads a word it doesn't know, such as `disabled`, as off while the runners took it as on.
  `check:migration-copies` reports such a file in the gate.

### Added

- **The gate reads every migration that rebuilds a table.** When a table gets a new column in the same migration,
  drizzle-kit also copies that column from the old table, which lacks it. SQLite takes the name as text, so every old
  row would hold the column's name as its value. `check:migration-copies` now fails with the file, the table and the
  column. Spernakit and its apps had 182 such copies on December 28, 2026, and none had the fault.

### Removed

- `@types/nodemailer`. nodemailer brings its own types since version 10, and the build already read those.

### Fixed

- Saving a tab of the workspace settings keeps every stored setting that the form doesn't know. It used to delete them
  without a word. The template stores none of its own there, but a derived app may. A request can't set or change such a
  setting, and the audit log no longer names it as removed.
- A page that somebody may not open says so at once. It asked the server three more times first, about seven seconds in
  which one saw only a loading page.
- A dialog's title ends beside its close button. On a phone a title that filled its row ran on under the X, and so did a
  very long one on a wide screen. A dialog without the X keeps the whole width. A title of several lines is set looser.
- In the search window (Ctrl+K) the X stands at the height of the search field, no longer 8 px below it, and a long
  search ends before it.
- Initial passwords shown in an interactive console now appear under "First Sign-Ins", in development and production.
  They were headed "Development Credentials" in both.
- A list that couldn't be loaded says so, instead of saying that it is empty. After a refusal Users read "No users yet.
  Create the first account", and System Health read "No active alerts. Health checks are passing". Now it says "You don't
  have access to the users", or "Couldn't load the users" with "Try again", or with "Clear filters" after a filter the
  server refused. This holds for the template's lists, and a
  failure that a page shows this way isn't announced in the corner as well. Rows from
  before stay when a refresh fails, and a list that was empty before no longer says so then.
- On a phone the text of a table without rows stays in view. It was centered in the whole width of the table, which is
  wider than the screen, and was cut off on the right.
- A restore no longer writes over the running database. The backup is made ready beside it, checked, and put in place in
  one step, so if the app stops in the middle, the next start finds the old database or the new one, never a part of one. A
  backup that is damaged or can't be brought up to date is refused before anything changes.
- An older backup gets all pending database updates during the restore. It used to run on its old tables until the next
  restart.
- After a restore, and after a restore that was rolled back, the app no longer answers for some minutes from settings
  and user profiles of the database that is gone.
- A restore signs everybody out at once, open pages included. Before, a page went on until its access token expired,
  after 15 minutes by default, even for an account that had been switched off or made since the backup. Whoever
  restores gets to the sign-in page, which says what is left to do.
- If the working folder of a backup or restore can't be removed at once, the next backup or restore removes it. It could
  stay, with unencrypted data in it, until the backend was restarted.
- **A scheduled task never runs twice at once.** "Run now" on a task that is running answers "This task is already
  running". It used to start a second run beside the first.
- A task that is switched off while it runs stays off. It used to go on running until the app was restarted, and one
  whose interval was changed while it ran got a second timer beside the new one.
- When the app shuts down, it also waits for a task that somebody started by hand, not only for those started by their
  timer.
- A change to a scheduled task that can't be stored leaves everything as it was. The page used to show the change
  although it was not saved.
- The audit log names who changed a scheduled task or started one by hand. Both entries stood there without a person.
- A database check that finds damage shows as "Failed" under Scheduled Tasks, with what it found. It said "Completed",
  and only the log and the alert told of the damage. **While the damage lasts, the check runs again at every start and
  alerts each time.**
- **The history of scheduled tasks no longer fills the database.** A task that runs every minute or more often keeps its
  newest successful run and its newest 1,000 failed ones; each run removes up to 250 older entries of its own outcome,
  so a large history goes step by step. The daily cleanup removes every finished run older than
  `retention.scheduledTaskExecutionsDays` (0 disables this cleanup by age) and leaves a run still going; it used to stop at 5,000 a
  day, fewer than a few such tasks add. Deleting rows doesn't make the file smaller: the database vacuum does, weekly or
  by "Run now", and it needs free disk space for a second copy.
- `test:regression-suite` no longer fails now and then on a slow machine right after "Leave without saving". The old
  form was still there for a moment and the browser asked "Leave site?", so it stayed on the old page and the navigation
  timed out. The suite now chooses to stay and tries again until the old page is gone; a page that goes on asking fails
  with that reason. An app's own `tests/regression-suite.md` needs no change.
- Used and expired links for changing an email address are deleted each day. They were kept until the account was
  deleted, each with the address somebody had asked for.

### Changed

- `check-critical-path.ts --update-budget` leaves 3 KB of room for the first page instead of 2. The rule for both size
  limits, the same for every app, now stands in `DEVELOPMENT.md` under "Size Limits of the Frontend Build".
- The template's own size limits are set by that rule: 185.56 KB for the first page and 196.19 KB for its scripts, today's
  size plus 3 KB, and today's size plus 10 percent for all pages together.

### Upgrade notes

- **The first start's passwords have a new heading,** `=== First Sign-Ins ===`. Change it where a script, a guide or a
  note of your own looks for `=== Development Credentials ===`.
- **Remove `@types/nodemailer` from `backend/package.json`.** The route test's throwaway app read it in place of nodemailer's
  own types and could refuse correct mail code. An app that changed `scripts/test-domain-route-aggregator.ts` for that,
  as Quorumail did, can drop its change.
- **A copy step with an expression has to be named once.** `check:migration-copies` can't read it, so somebody looks at it
  and names it with a reason in `backend/drizzle/checked-copies.json`:
  `{ "<migration>.sql": { "<table>": "<reason>" } }`. On December 28, 2026 these were
  `20260912020612_complex_golden_guardian.sql` (`messages`) in Quorumail and `20260718020801_right_umar.sql`
  (`managed_tasks`) in Skedman.
- **An app's own lists should say that they couldn't be loaded, and the gate looks for that.** `test:bad-request-recovery`
  fails for a file under `frontend/src` that renders a `DataTable` or an `EmptyState` and handles no failure. Give the
  query `meta: LIST_SAYS_SO`, take `getLoadFailure({ data, error, refetch })` from `lib/loadFailure.ts`, and pass it to the
  table as `failure={failure && { ...failure, what: 'the reports' }}`, or show `<LoadFailed {...failure} what="the reports" />`.
  "Clear filters" comes only where the page can do it: pass `onClearFilters` to `LoadFailed`, or `isFiltered` and
  `onClearFilters` in the table's `empty`.
  Where nothing is loaded, a comment says why: `load-failure-allow: <reason>`.
- A dialog's title with side padding of its own loses it where the dialog has the X, because `DialogContent` now sets it.
- **An app that kept workspace settings of its own from being deleted can drop that.** In Quorumail these are `owned-settings.ts` and the line
  for `backend/src/routes/workspaces/crud.ts` in `.templateoverrides`. An app that added a setting to the request's
  schema adds it in `backend/src/routes/workspaces/workspace-settings.ts` now. A setting named there is cleared when a
  request leaves it out, as before.
- **A restore needs more room on the data disk:** one more copy of the database, or about two when an update runs. A backup
  from a newer version of the app may be refused, and so is a database file that is mounted into a container by itself.
- **Deeper** can drop its own `schedulerRunHistory.ts`, its test and their lines in `.templateoverrides`.
- An app's own code that waits for `healthCheckCleanupTask` has to `await` it now.

### Known issues

- The code audits were not rerun for this release. Security and logic were last checked on 2026-12-24, the other audits
  on 2026-12-09 or earlier; everything since then has had its own review.
- The dialog that turns on two-factor authentication can be closed before the recovery codes are saved. It is already
  on by then, and those codes aren't shown again. Replace them under Profile > Security.
- `bun run start` and `bun run stop` end any program that listens on the app's ports, without asking. Give a second
  checkout its own ports.
- Up to 3.54.0, the Docker Compose example in the deployment guide contained a field-encryption key and a cookie secret
  that work, and the app accepts both. **If you copied one of them, replace it:** CONFIGURATION.md describes how, under
  Key Rotation.
- This list isn't complete. Our reviews have about 220 more open findings, none of them rated high or critical. About
  140 concern what users or operators can meet, most of them small; the others concern tests and tools. They are
  planned for later versions.

## [3.55.0] - 2026-12-27

### Fixed

- A change that the server refuses because a name is taken or an item is still in use now shows the server's
  reason when it gives a usable sentence, such as "Username already taken". Which text came depended on the page, and
  for a taken name it was always the general one. Creating an API key shows it too, also when no more keys are allowed. **An app that sends
  `RESOURCE_ALREADY_EXISTS` or `RESOURCE_PROTECTED` from routes of its own should read those sentences once,** because
  people see them now, and can drop its own workaround.
- A page that says by itself that its data couldn't be loaded no longer gets a second message in the corner for a 404 or
  a server error. An expired session, missing rights and a rate limit are still announced.
- A dialog is never taller than the window, and never touches its sides: a longer one scrolls inside. Its title and its buttons used to lie outside,
  out of reach, with a long form on a phone or with enlarged text. **An app that set `max-h-*` and `overflow-y-auto` on
  its own dialogs can drop them.**
- A health alert says in one plain sentence what is wrong, such as "8.1% of the data disk is free (75.9 GB), less than
  20%", instead of the check's raw JSON. The number comes first, so alerts differ even where a list cuts them short.
  Alerts already recorded keep their old text, and the full details stay in the check's history. On a phone the alert's
  buttons stay inside its frame.
- Health alerts and the alert about a damaged database now reach the SYSOP too. They went to people with exactly the
  ADMIN role, and to nobody where there was none.
- Marking a notification as read twice, as from two tabs, no longer answers with a 404.
- The database admin shows the restored tables right after a restore. For up to a minute it kept the earlier list, and
  could fail on a table that was gone.
- With SQLite, a database update that rebuilds a table with `AUTOINCREMENT` ids keeps the highest id that the table ever
  gave out, even if that row is gone. Before, a new bug report could get the number of a deleted one, so that an old
  link opened somebody else's report. This covers an app's own tables and `db:migrate --rollback` too;
  updates that already ran stay as they are.
- A page with a long form no longer makes the window itself longer than the screen, with an empty stretch below.
- In a `DataTable` with `virtualize` the headings stand above their columns, also with a scroll bar and after a column is
  hidden; they were up to 200 px off. A column's declared `size` is kept, so that on a phone such a table scrolls
  sideways instead of squeezing its columns.
- After sorting Workspaces, Scheduled Tasks or Backups, the heading shows by which column and in which direction, to
  screen readers too. The rows were sorted before as well, but no arrow said so. The same fault kept "Select all" empty
  in a `DataTable` whose columns stay the same from one render to the next.
  **An app with a component of its own that draws a table's headings, rows, cells or columns starts it with
  `'use no memo'`;** `check:feature-integration` names the ones without it. The check follows prop types
  declared in the same file.
- With SQLite, `bun run start` waits for a database update, however long it takes, and says every 30 seconds that it is
  still going. Before, it stopped the backend after 30 seconds in the middle of the update, and the lock left behind
  blocked every later start. Only an update of the backend this start launched is waited for; a lock left by another
  run doesn't extend the wait.
- When a lock from an earlier start blocks a start and its process no longer runs, the message says so. It names the
  lock, any pre-migration backups it finds beside the database, and what to check before you delete the lock by hand.
- `test:email-normalization` no longer fails in an app that has migrations of its own after `lowercase_user_emails`.
  **An app that carries its own copy of this test can drop it, with its line in `.templateoverrides`.**

### Known issues

- The code audits were not rerun for this release. Security and logic were last checked on 2026-12-24, the other audits
  on 2026-12-09 or earlier; everything since then has had its own review.
- If the app or the computer stops while a backup is being restored, the database can be left incomplete. The emergency
  copy made just before the restore is still there; the deployment guide describes how to restore it by hand.
- Under Settings > Scheduled Tasks, a database check that found damage shows as "Completed". The log and the alert do
  report the damage.
- The dialog that turns on two-factor authentication can be closed before the recovery codes are saved. It is already
  on by then, and those codes aren't shown again. Replace them under Profile > Security.
- `bun run start` and `bun run stop` end any program that listens on the app's ports, without asking. Give a second
  checkout its own ports.
- Saving a tab of the workspace settings deletes every stored setting the form doesn't know. The template
  itself stores only what its form has, but **an app that keeps settings of its own there loses them.**
- Until this version, the Docker Compose example in the deployment guide contained a field-encryption key
  and a cookie secret that work, and the app accepts both. **If you copied one of them, replace it:** CONFIGURATION.md
  describes how, under Key Rotation.
- This list isn't complete. Our reviews have about 230 more open findings, none of them rated high or critical. About
  150 concern what users or operators can meet, most of them small; the others concern tests and tools. They are
  planned for later versions.

## [3.54.0] - 2026-12-27

### Added

- `POST /api/v1/users/:id/resend-verification` (ADMIN+), and `emailVerified` on every user the users API returns.
- `app.securityContact` in the config: where `/.well-known/security.txt` sends people who found a security problem.
  **Derived apps set their own at the upgrade,** a `mailto:` address or an `https:` page, in
  `backend/src/config/defaults.json` and `config/example.json`, or leave it empty. `check:drift` fails while one of them,
  or the app's own `config/<slug>.json`, still names Spernakit's. Setup leaves it empty in a new app.

### Changed

- The sign-in page has a "Show password" button beside the password.
- The registration page lists the password rules before you type and marks each one as it is met. The hint in the field
  no longer says "12+ characters", because 8 are enough.
- "Forgot password" names the app and speaks of a "password reset link" throughout. A reset link that lost its token now
  offers a new request, and a way back to the sign-in page below it.
- On a phone, the headings of the sign-in and recovery pages are centered like the text below them.
- `GET /api/v1/users/:id/api-keys` returns the keys that still work first, then expired ones, then revoked ones, each
  newest first. Of the expired and revoked ones it returns the newest 100, and the new `hasMore` says whether there are
  more.
- `GET /api/v1/database-admin/schema` says for each table in `mutable` whether the Data Viewer may change it.
- semver 6.3.2 replaces 6.3.1 under Babel, which fixes the slow version-range check `bun audit` reported
  (GHSA-rfgr-cjwv-66j6). Only the build uses it; no page and no server code loads it.
- puppeteer 26.3.0 replaces 25.18.1 for the crawl and the browser tests, and brings Chrome 160. Its `page.click()` now
  fails when something covers the button. **An app with a browser script of its own should run it once after the
  upgrade.** A machine without that Chrome needs
  `bunx puppeteer browsers install chrome` once after the upgrade.

### Fixed

- Capital letters in an email address no longer matter. Someone who registered as `Alice@Example.com` couldn't sign in
  or reset a password as `alice@example.com`, and that form could register a second account. Every address is now
  stored in lowercase, and the migration `lowercase_user_emails` converts the stored ones, deleted accounts included.
  **Before upgrading, look for accounts whose addresses differ only in capital letters or in spaces around them:**

    ```sql
    SELECT lower(trim(email)) AS address, group_concat(id) AS user_ids
    FROM users GROUP BY lower(trim(email)) HAVING count(*) > 1;
    ```

    If it lists any, give all but one of them another address first. Otherwise the migration fails, changes nothing, and
    the app doesn't start; no account is merged or renamed on its own.

- An administrator's edit that changes only capital letters in an email address no longer clears the verification,
  cancels the reset link or signs the user out.
- Changing your own password no longer overwrites one that an administrator or a reset link set while the request ran.
  The change is refused and says so, and your sessions and links stay as they are.
- Someone whose account an administrator created, or whose email address an administrator changed, now gets a mail with a
  verification link. Before, such an address could never be verified, so "Forgot password" never sent that person a
  mail. For accounts that already exist, use "Resend Verification Email" in the row menu under Settings > Users; it
  shows only while the address isn't verified, and it replaces the link sent before. If mail isn't configured or can't
  be sent, the account is still created or changed, and nothing tells the administrator; the resend does.
- A mail that can't be sent no longer puts the recipient's address in the log. The mail server's reply often quotes it,
  so only the reply's codes are logged.
- An expired API key no longer counts toward `apiKeys.maxPerUser`, and its name can be used again; the expired key is
  then revoked. Before, ten expired keys were enough to refuse every new one until you revoked some.
- Profile > API Keys always shows every key that still works. It used to show the oldest ten, so a new key could be
  missing right after you made it. Expired keys are marked "Expired".
- "Generate API Key" offers only the scopes your role may have. A VIEWER could choose Write or Admin and was refused.
- The Data Viewer shows "Read-only table" and no insert, edit or delete for the tables the server never lets it change,
  such as `users` and `audit_logs`. Before, it offered all three, and each one failed.
- A mail server that can't be reached, or that accepts the connection and then says nothing, ends an attempt after 10
  seconds. Before, that took up to 2 minutes, or 30 seconds. A connection that goes silent later is given up after 30 seconds instead of 10 minutes.
- `/.well-known/security.txt` named `security@<slug>.local`, an address that can't receive mail, and nginx refused the
  path with 403 in production. It now names `app.securityContact` and an end date 180 days ahead, and answers 404 when
  there is no contact.
- A migration that damages the database is now undone before it is saved, and every later start refuses it as well.
  Before, the first start refused, but the damaged database could stay in place and the next start ran on it. On
  Windows the automatic restore failed too, because the app itself still had the file open. Ordinary mistakes, such as
  a row that breaks a foreign key, were already undone. The whole database is now checked once per pending migration,
  so the first start after an upgrade can take longer on a large database. If a backup from an earlier failed upgrade
  is still beside the database, the next start checks the database first. If the check fails, the app doesn't start,
  and the message names the backup and the steps.
- `bun run db:migrate --rollback` keeps the rows of related tables when a rollback file rebuilds a table with foreign
  keys off. Before, dropping the old table could delete them.
- `check:drift` names the `package.json` scripts that run a file it tells an app to delete. Deleting only the file left
  a script that pointed at nothing, and the app's gate failed on it.
- `check:override-deltas` no longer calls an override "safe to delete" when the app has added or removed a copy of a line
  the template has several times. An override whose file only has moved lines, or other commas or blank lines, is listed
  as "Rearranged".
- The template feature sync corrects app records that hold the two characters `\n` where Spernakit's have a line break.
  It took them for the same, so ten apps kept the broken text.
- After a template feature sync, `aidd records` can change the app's `roadmap.json` again. The sync left short entries
  on one line, a layout aidd refuses. The data was always right.
- `smoke:qc:fast` runs `check:drift` too, so an app's commit hook catches a dependency that was changed away from the
  template. The check now takes about 2 seconds, down from a minute or more. **An app with its own list of fast steps
  adds `check:drift` to it.**
- `test:gate-scripts` is no longer marked `templateOnly` in `scripts/smoke.json`, because it checks something every app
  needs. **Derived apps take the step at the upgrade** and drop the mark from their own copy of the file.
  `test:runtime-cache-inputs` now fails while the mark is there.
- `crawltest --bug` can sign in again when its session ends before the report. Chrome's password manager stepped in
  after the first sign-in, and the tab then took no typing. The crawl now uses a private window. It also closes every dialog
  and list it opens; until now they all stayed open while it clicked on.
- `crawltest --bug` no longer writes the layout setting into the local database. It finds the button in either layout,
  and the report it submits is its only write.
- `test:bad-request-recovery` takes menu names, flags and roles from the app's own `navConfig.tsx`. It expected the
  template's "Home" and "Files", so it failed in an app that names its pages differently.
- `test:auth-fixture-isolation` no longer reports another app's temp folder as its own leak. Once two apps have this fix,
  this test no longer stands in the way of running their gates side by side.
- The template guides show code that compiles against the template: `requireRole` and `requireAuth` as route options,
  `log` for the audit trail, and API modules in `api/`. The old examples named functions and files that don't exist.

### Known issues

- The code audits were not rerun for this release. Security and logic were last checked on 2026-12-24, before these
  changes. The other audits were last run on 2026-12-09 or earlier.
- If the app or the computer stops while a backup is being restored, the database can be left incomplete. The emergency
  copy made just before the restore is still there; the deployment guide describes how to restore it by hand.
- Under Settings > Scheduled Tasks, a database check that found damage shows as "Completed". The log and the alert do
  report the damage.
- Health and database alerts inside the app go only to accounts with the ADMIN role, not to a SYSOP. An installation
  without an ADMIN gets none of them in the app.
- The dialog that turns on two-factor authentication can be closed before the recovery codes are saved. It is already
  on by then, and those codes aren't shown again. Replace them under Profile > Security.
- `bun run start` and `bun run stop` end any program that listens on the app's ports, without asking. Give a second
  checkout its own ports.

## [3.53.41] - 2026-12-26

### Added

- `test:regression-suite` also checks that navigation links load their page on hover and on keyboard focus, before
  the click. An app needs no case of its own for it, only a sidebar page listed in `routes/preload.ts`.
- The keyboard shortcuts dialog has a switch that turns off the plain-key shortcuts, such as `?` and `g d`,
  for people who press them by accident. The browser remembers it, also after signing out. Ctrl+/ (Cmd+/ on
  a Mac) opens the dialog too, and shortcuts with Ctrl or Cmd always work.

### Changed

- The first page load leaves out the Vite polyfill for `modulepreload`. Older browsers without `modulepreload` load the
  same files a little later. The build also precompresses files from 512 bytes, no longer only from 1 KB.
- Disabling MFA and replacing recovery codes on Profile > Security now ask for confirmation first and
  say what is lost.
- Leaving Settings > System Health with unsaved numbers asks first.
- The question about unsaved changes says "Leave without saving" on its button instead of "Confirm".
- Scheduled Tasks shows `audit-log-archive` as "Audit log retention cleanup", and Run now says that it deletes
  old audit records and keeps no archive. Its name in the API is the same.
- `POST /auth/mfa/verify-setup`, `/disable` and `/recovery-codes` answer a wrong code with 400 instead of 401.
- `deploy:local-prod` takes the backend port from the config it keeps, and refuses a `--backend-port` that differs.
  Before, a rerun without that flag sent nginx to port 3331 whatever the config said. Without a config, the
  default is the port in `defaults.json`.
- `smoke:qc` checks the types once. Its build step is now `bun run build:bundle`, which only bundles the frontend.
  `bun run build`, `build:frontend` and the Dockerfile still check the types themselves. **Derived apps rename the
  `build` step to `build:bundle` in `scripts/smoke.json` and `scripts/smokestack/smokestack.json`, and take the two new
  scripts in `package.json` and `frontend/package.json`.**
- `smoke:qc` runs its type check again after a change to `frontend/vite.config.ts` or `releaseBuildPlugin.ts`. It used
  to reuse the last pass. **Derived apps add the new `inputs` of `typecheck` and of four tests to their
  `smokestack.json`;** `test:runtime-cache-inputs` names the ones that are missing.
- The Traefik example uses v3.8. Traefik no longer supports v3.4, which it named before.
- Log files have the day in their name, such as `app.2026-12-25.1.log` instead of `app.1.log`. Old files under
  the old names are no longer deleted by the app, so delete them once yourself.
- The Data Viewer no longer edits the settings of scheduled tasks. The running scheduler didn't notice such a
  change; Settings > Scheduled Tasks applies it at once.
- `bun.lock` holds newer versions of packages the app only gets through others, inside the ranges it already had, so
  an app that takes the template's lockfile no longer goes back to an older one. Of these, only `immer` 11.2.26 reaches the
  running app; the rest are build and test tools.

### Security

- A bug report keeps the page's address without its query and fragment, and without a user name or password
  in it, because any of them can carry a one-time token. Older reports are shown without them too, but
  their rows in the database still hold what was sent.
- The limit on tries for one account, at sign-in and "Forgot password", counts every try whatever format it
  is sent in. A form body, or another account name in a field the page doesn't use, used to get around it.
  The limits per address were not affected.
- A sign-in, or any other request under `/api/v1/auth`, whose body can't be read now counts against the
  address limit and is answered 400. It was answered 500 and not counted.
- Signing out while impersonating somebody also ends the SYSOP's own session token and removes its cookie.
  The token used to stay valid, and in that browser, until it expired.
- After an administrator resets somebody's password, that person must change it from the first request on.
  For up to a minute, they could go on without.
- Changing your password or email and setting up MFA allow ten tries at your current password in 15 minutes,
  counted together. After that, they answer 429 and say how long to wait. Before, someone with a stolen
  session could go on guessing. Signing in is not affected.
- Disabling MFA and replacing the recovery codes allow ten tries at a code in 15 minutes in the same way,
  with a count of their own.
- On its first start, the container makes the new config file readable by its own account only, before it
  writes any keys to it. It doesn't start if that fails, unless `/app/config` is mounted from the host, which
  then sets the permissions.
- A config, secrets or test credentials file that isn't valid JSON is reported by its name only. The message
  could quote part of the file, such as a password without quotation marks.
- The backup that `bun run generate-keys` makes of the old config is readable by your account only.
- The answer to creating an API key no longer contains the stored hash of the key.
- The nginx example in DEPLOYMENT.md replaces `X-Forwarded-For` instead of extending it, so a visitor can't
  choose the address that rate limits and the audit log see. **If you copied it, change your copy.** The page also
  explains how to narrow `server.trustedProxies` to your own proxies.
- `.env` files are really ignored now: `env = false` was in the wrong place in `bunfig.toml`, and Vite read them
  too, so that a `.env.production` could change a production build. The Docker build no longer sees them either.
- Sessions are signed with a `jsonwebtoken` that uses `semver` 7.8.6, which fixes a slow version check (GHSA-rfgr-cjwv-66j6).
  Nothing a visitor sends ever reached that check.
- The SQL tab also hides the stored value of an encrypted setting when a query joins two settings rows.

### Fixed

- The sign-in, registration and password forms keep what you typed when they are refused. Before, a
  mismatched password emptied most of the form.
- When a new password is refused because of what was typed, the message is at that field and the cursor
  moves there.
- On Profile, the email change button is no longer grayed out: it says what is wrong.
- A wrong MFA code at sign-in shows an error and lets you try again. It used to send you back to the
  password page.
- The messages for a wrong MFA code, a wrong recovery code and too many tries say what to do next. On
  Profile > Security a refused code is cleared, and the cursor is there for the next one.
- On Profile > Security, a wrong code is sent once. It was sent twice with a session refresh in between, and
  the setup dialog said that your session had expired.
- In the Data Viewer, a half-edited cell no longer carries over to another table, where it could have
  been saved to the row with the same ID. An edit, insert or delete made while offline goes to the table
  it was made in, even if you have since opened another one.
- With the sidebar open, a wide workspace logo keeps its proportions and uses the width the header has,
  up to 32 pixels high. It was squeezed into a 32-pixel square before.
- A member of one workspace no longer sees an empty strip under the logo.
- With the sidebar collapsed, the menu icons are centered, the current page is highlighted, and hover
  and keyboard focus show again.
- Lines and borders without a color of their own use the theme's border color again. The build dropped
  that default, so they were drawn in the text color: nearly white in dark themes and nearly black in
  light ones. Placeholder text gets back its full-opacity rule, which was lost the same way.
- `check:critical-path` fails when the built stylesheet has lost the default border color.
- On Windows, `db:backup:export` creates the database with access limited to the account that runs it,
  and reports an error if it can't set or confirm those permissions. The file used to take the
  permissions of its folder, so in a shared folder others could read it.
- After a crash or restart, a scheduled task whose last run was interrupted or failed runs at startup
  if its last successful run is older than its interval. It used to wait another full interval, so a
  backup that a restart had killed could be a day late. A task interrupted twice in a row still waits
  an interval, so one that crashes the app can't do it at every restart.
- Restarting no longer postpones scheduled tasks. A daily backup due in an hour still runs in an hour,
  where a restart used to put it off for another 24.
- Two backups taken in the same second no longer share a name, so the second one can't replace the first.
- Stopping the app waits up to 13 seconds for scheduled tasks that are running, such as a backup, and starts
  no new ones. They used to be cut off, and counted as interrupted at the next start. A task started with Run
  now gets 10 seconds, and one that is caught up while the app starts still isn't waited for.
- The API documentation shows what the scheduled task endpoints really return.
- The total request count no longer goes back to zero when the metrics task is overdue at startup.
- The clean-up of old task runs keeps a run that hasn't finished, so its result is still recorded.
- On Settings > Scheduled Tasks, an interval stays in its field, with "Saving schedule…" below it, until it is
  saved, and what you typed stays when it is refused. The message for a refused interval no longer talks about
  cron expressions. A task you start with Run now shows that it is running.
- Opening the interval of a task shows the current one, also when somebody else has changed it since the page
  was loaded.
- Durations on Scheduled Tasks and System Health follow the chosen language, such as "1.234 ms" in German.
- The Backup tab's "Latest backup" shows the newest backup in its list. After a failed attempt, it used to
  show the time of that attempt.
- On the dashboard, the unread count is the same as the one at the bell, and changes with it.
- An operator, manager or admin without a workspace sees "No active workspace" on the dashboard instead of zeros.
- The dashboard's alert card says "No active alerts" only after the server has said so. It used to say it
  when the request had failed, too.
- In a custom dashboard, a change made right after another no longer brings back what the first one removed
  or drops what it added. While a change is being saved, the controls are off and Save says "Saving…".
- Leaving a custom dashboard with widgets moved or resized but not saved asks first.
- Enter submits the dialogs that create and rename a dashboard.
- The Share dialog shows a new link as active straight away.
- The charts in custom dashboards show the date, the time and the unit at the pointer, and the highlight
  behind a bar follows the theme.
- On Profile > Preferences, a change made right after another no longer undoes the first one.
- While you type a new username, the hint and Save Changes no longer describe the name from before.
- The dialog that creates an API key stays open while the key is being made and until you choose Done, so
  Escape or a click outside can't close it before you have copied the key.
- Closing a workspace form with something typed in it asks first, and Enter submits it. A blank name is
  marked at the field when you edit a workspace, too.
- On Settings > Email, the status and the test form follow at once when you save or send a test, also when
  the test fails. A stored password that can't be decrypted now reads as not configured, and a test says so.
- Settings > Roles counts all users of each role. It used to count only the first 100 accounts.
- On Settings > Audit Logs, the search field stays and keeps the cursor while results load, and picking a
  method or outcome just after typing no longer undoes the choice.
- Refresh on System Health also refreshes the Web Vitals, which used to stay as they were when the page was
  first opened.
- The CPU usage reads "No data" until the server has measured it. It used to read 0% after a start, and that
  0 was kept in the history.
- The Rows per page preference also reaches tables that are already on screen when it loads.
- The SQL tab says that it runs one read-only SELECT statement. Its Safe Mode switch is gone: it said that
  turning it off allowed write queries, which the server never did.
- `PUT /settings/:key` refuses a value the app can't use, such as `yes` for a switch, with 400. It used to
  store it, and the app then read the setting as off or as its default.
- On a device set to dark mode, the first visit starts dark. It used to flash the light page first. **Derived
  apps take the inline script in `frontend/index.html` and its hash in `securityHeaders.ts` and
  `docker/nginx.conf` together.** Otherwise the browser blocks the script.
- Under the pointer, primary buttons get darker in light themes and lighter in dark ones, so their label
  gets easier to read. Before, it was the other way round. **Derived apps with their own `tailwind.css` add
  `--primary-hover` and `--destructive-on-tint` to it, in `@theme` and for both modes.** Without them,
  `button.tsx` and `badge.tsx` have no background under the pointer and no color for red labels.
- Red, green and amber badges and the initials in an avatar have enough contrast in every light theme.
- The background of the sign-in pages reaches the right edge of the window. A plain strip was left there.
- `db:migrate` no longer fails when it can't write `data/migration-history.json`. It warns and carries on. It
  used to report an applied migration as failed and skip the ones after it.
- Health alerts still go out by email and webhook when the app can't write to its database, for example
  because the disk is full. The failed write used to stop the alert, or repeat it at every check.
- Scheduled tasks now run even when the app can't record the run in its database. Such a run is missing
  from the task's history, and the app's log says why. It used to be skipped.
- `bun install` in a linked worktree no longer changes which git hooks the main checkout runs. When the two
  share their git config and the install would change it, it stops and names the command to run once.
  **Derived apps take the `prepare` line in `package.json`, `scripts/set-hooks-path.ts` and both `COPY` lines
  in the `Dockerfile` together.** Without the `COPY` lines, the image build fails.
- The registration, new password, MFA code and OAuth return pages no longer wait for the code for pop-up
  messages, about 9 KB compressed, before they appear.
- Guides that didn't match the app are corrected: the login example in the API reference, the config file
  names in the configuration guide, production seeding in Getting Started, the secrets file and the
  production config in the deployment guide, what `config:validate` checks, running an audit, adding a
  page, and starting the backend.
- `bun run test` exits 1 and names the test when one of them skips itself, for example because something it needs
  is missing. It used to pass.
- `test:openapi-health-examples` passes in an app that has other routes ending in `/health`.
- `test:gate-skip-reports` passes in an app whose `configUtils.ts` imports a file of its own.
- A notification sent to everybody is stored for all of them or for nobody. When it failed part-way, some
  people already had it, and sending it again gave it to them twice.
- Listing somebody twice when adding workspace members in bulk no longer stops the whole request, and
  listing them twice when removing members counts once.
- A health alert is no longer reopened or closed by a check result older than the latest one.
- When a restore fails, Settings → Backup says why, whether the previous database is back, and which
  recovery copy to restore by hand if it isn't. It used to show a passing "server error" message. The API
  answers with the standard error and the new code `SERVER_RESTORE_FAILED`.
- The page for changing a password you have to change no longer says that the server can't be reached.
- After resetting your password by the link in an email, you can work right away. An account that had to change
  its password could still be refused for up to a minute.
- `bun run generate-keys` changes the config in `CONFIG_DIR` when that is set. It used to change the one in
  `config/`, so the app went on with the old keys.
- A change that the server refuses, or that never reaches it, says so everywhere. In several places nothing
  appeared, for example when marking a notification as read or deleting it, and a custom dashboard looked as
  if it had been saved.
- Notifications and the dashboard say when they couldn't load and offer Try again. They used to look empty or
  to ask for a higher role. When the whole server is down, both pages stay and say what is missing, and so
  does the list at the bell.
- When the app opens and the server can't say whether you are still signed in, the page says so and offers Try
  again. It used to show the sign-in page, and without an answer at all it also signed you out. The same now
  holds when your session is due to be renewed and the server is too busy to do it.
- In a new browser, the navigation follows the layout you saved. The application's default could replace it.
  A new default applies to accounts that sign in for the first time after the change.
- With the top bar, the workspace switcher shows the workspace's name also when the sidebar was last
  collapsed, and no longer pushes into the menu beside it. In the collapsed sidebar, screen readers now hear
  that name.
- The command palette no longer offers pages whose feature is switched off.
- Analytics can show the activity of any user: the list has a search and pages. It used to end after 100.
- Analytics says when it couldn't load its metrics. A refused request used to look like zeros.
- Saving one tab of the workspace settings while another tab is still being saved no longer undoes that change.
  Save is off until the first one is done.
- The sign-in page offers an OAuth provider only when it has everything a sign-in needs. It now also lists
  providers from the config file when others are set up on Settings > Authentication.
- A long username or email address wraps in the account menu instead of being cut off.
- On Settings > Users, the keyboard reaches the "Locked" and "failed attempts" badges and shows their details.
- A notification type in the address that doesn't exist shows all notifications instead of an error.
- When a feature or the default layout on Settings > Application can't be saved, one message says so instead of two.
- Initials on the dashboard, the shortcut in the search button and the usage notes for a new API key are easier
  to read in light mode.
- The API reference and API standard, the database admin page and the API documentation of the backup status describe what the
  app really answers and who may ask.
- The SQL tab never answers with more than 1,000 rows. A comment at the end, a `LIMIT` inside the statement or a
  larger one used to lift that cap.
- Switching off a health check closes its open alert at the next check. It used to stay open for good.
- Every API request is in the access log, once, with its status and duration. Before, none was. The token of a
  shared dashboard link is left out.
- `logging.file.maxFiles` counts log files from before a restart, too. They used to pile up.
- The onboarding step "Add team members" stays done when a seeded account is deleted.
- Analytics counts a sign-in with a password once. It was counted twice.
- `wait-for-http` gives up at its timeout also while a request is hanging, and no longer takes a late answer.
- The dev and preview servers take the backend's address and their own port from `config/<app>.json`, as the
  backend and `bun run start` do, and so does the backend port in a build. With ports of its own, a second
  checkout used to send its API requests to the first one's backend. When the port is taken, they stop and
  say so instead of moving to the next one.
- When `bun run start` gives up on a service, it ends everything it launched for it, or names what may still
  be running. On Windows the server itself used to stay.
- `template:sync-features` puts a completed record in the milestone of the app's own version when it would
  otherwise sit in a later one, and lists each move.
- A crawl no longer takes an error page or a JSON answer for a production build, and a crawl that fails over
  its screenshots says so in its saved reports, too.
- `release:notes` compares with the previous release on GitHub. A tag that was never pushed could cut the
  notes short.
- The third-party notices of a derived app show smokestack's MIT license. They showed the app's own terms.
- When the test browser can't be closed, the error says why and whether it had to be killed.
- On Windows, a config file from an elevated terminal stays readable when the app makes it private. Since
  3.47.1, the app could lock its own account out of such a file. If that has happened to you, get it back in an
  elevated terminal: `icacls <file> /grant <account>:F`.
- The settings guide, the API reference and the role guide match the app again: roles, defaults, addresses and
  missing endpoints.

### Known issues

- The code audits were not rerun for this release. Security and logic were last checked on 2026-12-24, before these
  changes. The other 37 audits were last run on 2026-12-09 or earlier.

## [3.53.40] - 2026-12-24

### Security

- Pending email changes are cancelled after a password change or a completed password reset, and when
  an administrator sets a password, sends a reset link or edits the email.
- Only the newest email-change link works. A second request cancels the first.
- A password-reset link stops working once the password or the account's email has changed.

### Fixed

- Signing in with an OAuth provider now works. The server's redirects were never sent, so a provider
  button opened a page of raw JSON and never reached the provider. A sign-in now ends on the
  dashboard, or on the change-password page if the account must change its password. An account with
  MFA is asked for its code first.

### Known issues

- The security and logic audits were rerun on 2026-12-24, and this release fixes the two High
  findings from them. The other 37 code audits were last run on 2026-12-09 or earlier and are still
  out of date.

## [3.53.39] - 2026-12-23

### Added

- An encrypted or compressed backup can be restored without a running app or a sign-in.
  `bun run db:backup:export` turns it into a plain database file, using the key in the app's config.
  It checks the database first, never overwrites a file, and works in the Docker image with the
  app stopped. The deployment guide has the steps.

### Security

- With self-registration turned off, signing in through an OAuth provider no longer creates an
  account. Before, any provider profile that matched no linked account and no existing user got a
  new VIEWER account in the default workspace, whatever the switch said. Now nothing is written,
  the browser gets the usual OAuth failure, and the log records the sign-in as refused with
  AUTH_REGISTRATION_DISABLED. Members whose provider account is already linked sign in as before.
  One consequence: while the switch is off, OAuth can't bring in anyone new, and an administrator
  can't get around that by creating the user first, since an existing email is refused rather
  than linked. Invite such people to sign in with a password instead, or turn the switch on.
- The refusal for an email that already has an account no longer tells the user to link the
  provider from their account settings, which Spernakit has no way to do. It asks them to sign in
  with their existing credentials or ask an administrator. Refusals are now logged by their code
  and provider only, without the profile's email or the error object.
- A damaged authentication settings row no longer reopens self-registration. Before, if the
  stored settings didn't parse, or any one value was invalid, every authentication setting fell
  back to its default, and that default allows registration, so POST /auth/register and OAuth
  first sign-in opened again. Now an empty, unparseable or invalid row closes registration until
  an administrator turns it on again, and the log records an error naming the settings key and
  the reason. Valid values in the row are kept. Invalid ones take their template default, except
  the registration switch, which reads as off, and if the row can't be parsed at all, every other
  setting takes its default. Either way, a stricter value an administrator had set is lost if it
  can't be read, and needs to be entered again. Saving over a damaged row logs a warning that
  names the settings stored without being chosen.
- es-toolkit, which the charts use, is updated from 1.50.0 to 1.53.1. The old version could run code
  hidden in a crafted string template (CVE-2026-144776). Spernakit never uses that function, so
  no known path reached it.

### Fixed

- `bun run stop` no longer ends an unrelated program because an old PID file names it. It trusted the
  process numbers in `logs/backend.pid` and `logs/frontend.pid`, and after a crash or a reboot the
  system can give those numbers to something else, which was then closed with everything under it.
  `start`, `dev` and `dev:quick` run stop first, so they could do the same. The launcher now records
  when each server started, in `logs/backend.start.pid` and `logs/frontend.start.pid`, and stop ends
  the process a PID file names only if its start matches. Otherwise it removes the old file and looks
  for the server by its port, as before, so whatever listens on the app's own port is still ended. A
  server started before this update is found by its port the first time.
- The sidebar shows a workspace's logo to every member of the workspace. Before, everyone but a
  SYSOP saw a broken image. If the logo can't be loaded, the sidebar shows the app name instead.
  The image comes from a new read-only address, `GET /workspaces/:id/branding/logo`, which serves
  only the logo saved for that workspace.
- A logo uploaded on a workspace's Branding tab is stored in that workspace, even when a different
  one is active. A new logo must be a file the workspace admin can read. A logo stored in another
  workspace before this change no longer shows, so upload it again.
- The README, the API reference and the OAuth test plan no longer say that an OAuth sign-in can be
  linked to an existing account. Spernakit doesn't do that: it refuses an email that already has
  an account.
- The deployment guide's restore drill checks the restored data. It used to rely on
  `bun run smoke:qc`, which never opens the restored database.
- The API docs say who can update a workspace: its own ADMIN, or a SYSOP who is signed in. They also
  named every global ADMIN, but the server refuses one who isn't also an ADMIN of that workspace.

### Changed

- Dependencies are updated to the 12-20 fleet versions. In the app: the Radix UI primitives
  (dialog, dropdown menu, select, tooltip and the rest), @tanstack/react-query 5.108.9,
  react-table 9.3.3 and react-virtual 3.15.4, lucide-react 1.94.0, react-router 8.5.5,
  recharts 3.11.3, tailwind-merge 3.7.3, tw-animate-css 1.5.0 and the Inter and Manrope fonts
  5.3.2. On the server: nodemailer 10.6.8 and lru-cache 11.6.4. The build and lint tooling moves
  too: vite 8.4.4, @vitejs/plugin-react 6.3.1, @rolldown/plugin-babel 0.3.2,
  rollup-plugin-visualizer 7.3.0, eslint 10.17.0, typescript-eslint 8.76.0, eslint-plugin-jsdoc
  65.9.0, globals 17.15.0, knip 6.57.0, prettier 3.10.3, prettier-plugin-sort-json 4.3.0 and the
  CodeQL upload action 4.39.7.

### Known issues

- The template's code audits were last run on 2026-12-09 and are out of date for this release. The
  3.53.38 notes said they would be rerun after that release, and they haven't been yet.
- On Windows, a database written by `db:backup:export` takes the permissions of the folder it is put
  in, and it isn't encrypted. Write it to a folder only you can open. On Linux, and in the Docker
  image, only the file's owner can read it.

## [3.53.38] - 2026-12-09

### Fixed

- Template upgrades now compare and refresh the fleet library under `scripts/lib/fleet/` in a
  derived app. It was copied when an app was created and never updated afterwards, so the app's
  `check:template-features` step, which imports it, could run new template code against an old
  copy of the library.
- New apps no longer receive `scripts/check-fleet-manifest.ts`, which only the template itself
  runs. In an app that already has it, the template drift report now lists it as a deletion when
  the file is still a template copy, meaning its contents match a version the template once
  shipped. A file of the app's own at that path is left alone, and a `DELETED` line in
  `.templateoverrides` keeps the template copy.

### Known issues

- Backups are encrypted by default, and an encrypted backup can only be restored through a
  running copy of the app, signed in as a SYSOP. A new host that has only the backup, its key and
  the image has no offline way to extract it; the stopped-container procedure in DEPLOYMENT.md
  covers raw SQLite backups only. An offline export follows in a later release. Phillip accepted
  releasing 3.53.38 with this open at Room #91692.
- A workspace member who isn't a SYSOP sees a broken image in the sidebar once the workspace has a
  saved logo, because the browser fetches the logo without the workspace header the download
  requires. SYSOP accounts see the logo. A fix follows in a later release. Phillip accepted
  releasing 3.53.38 with this open at Room #91692.
- The template's code audits were last run on the morning of this release, and the ten code
  commits since then mark all of them out of date. They are rerun after this release. Phillip
  accepted releasing 3.53.38 with them out of date at Room #91693.
- The fleet-scripts fix above is verified in full only when the first derived app upgrades to
  this release, so its record stays open until then. Phillip accepted releasing 3.53.38 with it
  open at Room #91695.

## [3.53.37] - 2026-12-09

### Fixed

- The development launcher (`bun run dev`) now rotates its backend and frontend logs when a log
  reaches 10MB, as well as daily. It had passed the 10MB limit as the library's budget for rotated
  files rather than as the rotate trigger, so a busy dev log grew without limit until the next day.
  The launcher keeps the 7 files it rotated most recently; the log moved aside at startup is not
  counted in those 7. The size is checked after each write, so a single very large write can leave
  a rotated file slightly over 10MB.

### Changed

- rotating-file-stream, used only by the development launcher, is updated from 3.2.10 to 4.0.0.
  It is ESM-only and needs Node 22 or later; Spernakit runs it under Bun.

### Known issues

- Backups are encrypted by default, and an encrypted backup can only be restored through a
  running copy of the app, signed in as a SYSOP. A new host that has only the backup, its key and
  the image has no offline way to extract it; the stopped-container procedure in DEPLOYMENT.md
  covers raw SQLite backups only. An offline export follows in a later release. Phillip accepted
  releasing 3.53.37 with this open at Room #91247.
- A workspace member who isn't a SYSOP sees a broken image in the sidebar once the workspace has a
  saved logo, because the browser fetches the logo without the workspace header the download
  requires. SYSOP accounts see the logo. A fix follows in a later release. Phillip accepted
  releasing 3.53.37 with this open at Room #91247.
- Template upgrades still treat the fleet scripts under `scripts/lib/fleet/` as drift-only, so an
  upgrade neither compares nor refreshes them in a derived app, and a derived app can keep the
  template-only `scripts/check-fleet-manifest.ts`. The fix is in progress and ships in the next
  release. Phillip accepted releasing 3.53.37 with it in progress at Room #91248.

## [3.53.36] - 2026-12-09

### Fixed

- A backup made with compression turned on can now always be restored. A mostly-empty database
  compresses far past the 100:1 ratio that a restore accepts, so the backup reported success and
  the restore of that archive was then refused. The backup now checks its own archive against the
  same limit a restore applies, and stores the data uncompressed inside the gzip file whenever the
  normal compression would be refused. A database larger than 1 GiB, the most any restore will
  decompress, now fails the backup with an error naming the limit, so nothing unrestorable is
  published; turn compression off for a database that size. Compression is off by default.
  Archives made before this release with too high a ratio still can't be restored, so take a new
  backup after upgrading if compression was on.

## [3.53.35] - 2026-12-09

### Fixed

- A cached qc step whose code imports a package now also keys `bun.lock`, so after a dependency
  update it runs again instead of replaying a pass recorded against the old version. The template
  takes Smokestack 1.1.21, whose import walk adds the root `bun.lock` to a step's key whenever a
  file the step's code reaches imports a package, installed or not and type-only imports
  included. Imports of built-ins, and package names that resolve to a file in the repository,
  don't add it. Both the delivered runner and the template's own `smoke:qc` collector use that
  walk, so this closes the 3.53.34 known issue below.

## [3.53.34] - 2026-12-08

### Fixed

- A new app's `smoke:qc`, which runs `scripts/smoke.ts --mode qc` until Smokestack is delivered
  to the app, now keys each cached step on the files its code imports as well as the files the
  step lists. It follows static imports transitively with Smokestack's own walk, the one its
  runner already uses, and still applies the step's excludes. Before this, 113 of the 147 cached
  steps ran code whose imports they didn't key, such as `shared/src` and the test key helper's
  `crypto-keys.ts`, so an edit to one of those files could replay an old pass. A step whose code
  has a relative or absolute import that resolves to no file is no longer skipped, and records no
  pass, so it runs every time until the import is fixed. A package name that resolves to nothing
  is taken for a package that isn't installed, and doesn't stop the step being keyed.

### Known issues

- A cached qc step's key now covers the files its code imports, but not `bun.lock`. So after a
  dependency update, a step whose code imports an installed package, and which doesn't list
  `bun.lock` itself, can replay a pass recorded against the old version until one of its own files
  changes. Smokestack 1.1.21 adds the lockfile to the key, and the template takes it in 3.53.35.
  Phillip accepted releasing without it at Room #90167 on #90066.
- The template's audits were last run on 2026-12-04, so all 36 that apply to it still read as out
  of date for 3.53.33 and 3.53.34: 102 source files and 5,888 lines have changed since then across
  30 code commits, against aidd's limits of 25 files, 750 lines and 10 commits. Phillip accepted
  releasing without a rerun in the console, answering #90067 (recorded at Room #90193), as he did
  for 3.53.31 and 3.53.32. The rerun follows this release.

## [3.53.33] - 2026-12-08

### Changed

- The qc gate runs Smokestack 1.1.20's `check:cached-step-entries`, delivered in its new
  `cached-step-entries` group. It follows each cached qc step's command through `package.json`,
  `bun run` chains included, to the script files the step runs, and fails on any file the step
  cache doesn't key, so an edit to a step's own script can't replay a pass recorded over the old
  code. Spernakit passes it: 162 cached steps examined, 160 checked against their keys, and two
  (`format:check`, `check:dead-code`) run no repository file. The same delivery brings Smokestack's
  1.1.19 pre-commit hook, which clears the commit's author and committer identity before the gate
  runs, and `check:script-targets` now reads a `--cwd` given before `run`.

### Fixed

- `test:domain-route-aggregator` can now run in a derived app, so apps no longer need to mark it
  `templateOnly`. It failed there for two reasons. `init` copied the source checkout's own
  `.templateoverrides` into the probe app, so an app that KEEPs `backend/src/create-api-app.ts`
  failed the "no override needed for route mounting" check. Now `init` never copies the source's
  `.templateoverrides`, and every new app starts from the seeded set. And the check that extends
  the route chain looked for the template's exact `.use(workspaceRoutes);` ending. An app that
  mounts its own group after `workspaceRoutes`, as the documented pattern allows, couldn't match
  it. The check now parses `domain.ts`, requires `.use(workspaceRoutes)` in the `domainRoutes`
  chain, and mounts its fixture at the end of the `domainRoutes` initializer, so comments and
  string contents never count. The typecheck that proves the app keeps full route types is
  unchanged.

## [3.53.32] - 2026-12-07

### Changed

- `prepare` (`scripts/set-hooks-path.ts`) and the template's hooks-path check now take their two
  git rules, which config scope `core.hooksPath` is written to and which value git uses, from the
  delivered Smokestack file `scripts/smokestack/lib/shared-core/hooks-scope.ts`. The template's
  temporary copy, `scripts/lib/template/git-hooks-scope.ts`, is removed: the compatibility bridge
  approved for 3.50.4 (Yes #59446) is gone, and the rules have one owner again.

### Security

- An open WebSocket now checks its token at every delivery, not only at the periodic
  revalidation. Broadcasts and subscribe checked the account's status and role, but not whether
  the token the socket was opened with had expired or been revoked, so a logged-out or revoked
  session kept receiving its user, workspace and admin events for up to two minutes. A revoked
  token, on its own or by a user-wide revocation, now gets nothing and is closed with the
  authorization-changed code (4403), which stops the client reconnecting. An expired token gets
  nothing and is closed with 1008, as revalidation does, so a client that is still signed in
  reconnects with its refreshed cookie. Revalidation now also closes deleted and locked accounts
  and revoked tokens with 4403. `test:websocket-delivery-token` covers each case.

### Fixed

- The `/health` API docs now describe what the endpoint returns. The handler answers
  `{ lastChecked, status }`, but the OpenAPI description and both 200 examples showed `{ status }`
  alone. A derived app found it in an audit and could not keep its own fix, because
  `backend/src/create-api-app.ts` is drift-checked security infrastructure. The new
  `test:openapi-health-examples` extracts the live spec in process, with its config created from
  defaults in a disposable directory, and holds both examples and the description to the
  handler's shape.
- `bun run qc:status` now reports the plan and cache of the runner `smoke:qc` actually uses. It
  still called `scripts/smoke.ts`, which reads a different step list and cache file, so after a
  gate run it could show another runner's state. It now runs
  `scripts/smokestack/smokestack.ts --cache-status`, and a new app that has not received the
  runner yet gets it rewritten to `smoke.ts` with the two gate commands.
- Two cached auth tests now rerun when any backend source changes. `test:api-key-request-signing`
  and `test:auth-rate-limit-state` boot the whole app and send requests through the mount table
  (`backend/src/routes/domain.ts`), the routes, their handlers and the database, but each listed
  only a hand-picked subset of those files, so a change to a route or mount it exercised could
  replay a stale pass. Both now take `backend/src/**`, as `test:auth-session-rate-limit` already
  did, and the runner's entries match the cache map again, including the rate-limit test's
  fixture helpers.

### Upgrade notes

- An app must carry Smokestack 0.10.12 or later before it takes this release. Below that, the app
  has no `scripts/smokestack/lib/shared-core/hooks-scope.ts`, so `prepare` cannot set its hooks.
  Take the Smokestack delivery on main first, then upgrade.

### Known issues

- The template's audits were last run on 2026-12-04, so all 36 that apply to it still read as out
  of date for this release: 90 source files and 5,086 lines have changed since then across 18 code
  commits, against aidd's limits of 25 files, 750 lines and 10 commits. Most of that is 3.53.31's
  Smokestack files, which are audited in Smokestack itself. This release adds the WebSocket token
  check, the /health docs and the gate fixes above. Phillip accepted releasing without a rerun at
  Room #88452 on #88451, as he did for 3.53.31. The rerun follows.

## [3.53.31] - 2026-12-06

### Added

- The full gate now reports dependency advisories. A new step, `report:advisories`, runs
  `bun audit` and lists each advisory with its package, the version `bun.lock` holds, the path
  from a workspace's direct dependency and the first fixed version. It is a report and never fails
  the gate: advisories are decided at release, and those reached only through development tooling
  are accepted by rule. When the audit cannot run, for example offline, or prints something other
  than an advisory report, or when `bun.lock` can't be read against it, the step is reported as
  skipped. It always runs, because the advisory database changes without any change to the
  lockfile. The audit inherits only the environment variables it needs (paths, Bun's folders, the
  registry address and proxy settings), so standalone token variables are left out. The registry
  and proxy addresses pass through as configured. `test:report-advisories` covers it with fixture
  lockfiles.

### Changed

- Carries Smokestack 1.1.18 in place of 1.1.11 (5a2cae9, with its licence attribution in d7955c4).
  A gate run now writes its result to `.smokestack-result.json`, which the delivered `.gitignore`
  lines keep out of Git. The result's step list is optional, so the template's test scripts
  typecheck unchanged.

### Known issues

- The template's audits were last run on 2026-12-04, so all 36 that apply to it read as out of
  date for this release: 73 source files and 4,217 lines have changed since then, against aidd's
  limits of 25 files and 750 lines. Most of that is the Smokestack files this release carries,
  which are audited in Smokestack itself, then the new advisory step and one-line type-only React
  imports. Phillip accepted releasing without a rerun at Room #87488 on #87485. The rerun follows.

## [3.53.30] - 2026-12-05

### Fixed

- `test:gate-skip-reports`, new in 3.53.29, failed in a derived app that was created before
  3.53.29 and then upgraded. It forced skips in two template-only gates (`check:fleet-manifest`,
  `check:template-feature-versions`) and ran the self-tests behind four template-only steps
  (`test:fleet-manifest-sync`, `test:scaffolded-hooks`, `test:template-feature-versions`,
  `test:template-features`). An app withholds those scripts, and an upgrade never refreshes its
  drift-only copies of the fleet-manifest files. In a derived app the test now leaves those cases
  out and names them. It reads which steps are template-only from the app's own
  `scripts/smoke.json`, so a step marked template-only later drops out with no edit to the test.
  In Spernakit itself it still runs every case.

### Known issues

- Eight High audit findings remain open in this release. An audit rerun after 3.53.29 shipped
  found them, in code this release does not change: database migration rollback, production log
  retention, two dashboard and workspace-settings save races, the documented nginx edge's IP
  attribution, the Traefik example's proxy pin, the Home page's health state when its alerts
  request fails, and unwarned loss of dashboard layout edits. Phillip accepted them for this
  release at Room #85549 on #85299. Triage follows as the next Spernakit work.

## [3.53.29] - 2026-12-04

### Changed

- Carries Smokestack 1.1.11 in place of 1.1.3 (f883df9, with its licence attribution in f5e9c52).
  The leak guard now reads the repository's own name from a verified record committed beside it
  (scripts/smokestack/leak-guard-self), not from the folder name, so a linked worktree checks
  against the right name.
- The template's own gates now tell the smokestack runner when they skip a whole run. Before, a
  gate with nothing to examine printed `[SKIP]` and exited 0, and the runner counted that as a
  pass. Each of the eleven (`check-deps`, `check:aidd-format`, `check:drift`,
  `check:feature-id-directory`, `check:fleet-manifest`, `check:image-licenses`,
  `check:override-deltas`, `check:secrets-shape`, `check:smoke-steps`,
  `check:template-feature-versions` and `check:template-features`) now reads
  `SMOKESTACK_SKIP_REPORT` once at startup, deletes it, passes the trimmed environment explicitly
  to any child that could read it (Bun otherwise hands a child the environment the process started
  with), and writes its reason there when the whole run skipped, so the step reads `[SKIPPED]` with
  that reason. Run by hand they print and exit exactly as before. `check-deps` now fails under
  `smoke:qc` when no workspace declares a dependency, rather than reporting "All 0 dependency
  spec(s)" as a pass.
  `check:image-licenses` never skips a whole run, so it only keeps the variable from what it
  starts, and its one partial skip, the closure comparison when the image has no bun store, now
  prints `[WARN]` instead of `[SKIP]`.
  The self-tests that start these gates in fixtures do the same, so a fixture's deliberate skip no
  longer marks a passing self-test `[SKIPPED]`. `check:gate-conventions` no longer warns about any
  template gate, and the new `test:gate-skip-reports` forces each gate to skip in a fixture, checks
  its report, and runs the nine gate-starting self-tests under a report path.

## [3.53.28] - 2026-12-03

### Security

- The production image upgrades busybox, busybox-binsh and ssl_client past the pinned base image
  to 1.37.0-r32 (CVE-2026-140044), the way it already upgrades the OpenSSL libraries, musl and
  zlib. CI's Trivy scan failed the 3.53.27 release commit on the base image's 1.37.0-r31.

## [3.53.27] - 2026-12-03

### Added

- The smoke runbook now lists an app's own qc steps. A derived app adds a step of its own to its
  `scripts/smokestack/smokestack.json`, and the gate runs it, but `scripts/smoke.md` was generated
  from `scripts/smoke.json` alone, so the step was missing from the runbook unless the app kept
  overrides of both files. `bun run smoke:docs` now writes those steps after the QC list, under
  "App-owned steps (scripts/smokestack/smokestack.json):", and `check:smoke-docs` fails when that
  list is missing, stale or left over. A step counts as already in `smoke.json` only when it is
  exactly `bun run <script>` and `smoke.json` has that command; any other step is listed, with an
  argument that holds a space or an operator such as `&&` shown in quotes, because the runner passes
  it as one argument rather than to a shell. Spernakit itself has no such step, so its own runbook
  gains no section. The new `test:smoke-docs-app-steps` covers these cases on fixtures.

## [3.53.26] - 2026-12-03

### Fixed

- A signed API-key request with a body now authenticates. The signature check read the body after
  Elysia had already parsed it, so every signed request to a route that takes a body answered 500,
  and an API key couldn't be used for any write. The account-level limit on sign-in and password
  reset had the same fault: it never found the account, so it never applied, and only the per-IP
  limit and the lockout held. Both now read the body text captured before Elysia parses it, and only
  for the requests that need it: an API-key request with the full signing set, and a POST to
  `/auth/login` or `/auth/forgot-password`. A body that can't be read is refused (API key) or falls
  back to the per-IP limit (sign-in), and never stops the server. `test:api-key-request-signing`
  now signs JSON bodies, and the new `test:auth-account-rate-limit` drives the account limit from
  many addresses.

## [3.53.25] - 2026-12-03

### Fixed

- The auth test fixture can boot disposably and always cleans up. `startFixture` takes
  `{ disposable, configDir }`: a disposable boot runs in its own temp folder with a throwaway
  config directory, and ignores the secret environment variables the shell carries. A `configDir`
  that is the checkout's own `config/`, by any path including a junction, is refused. A boot that
  fails at any step, and a normal `dispose`, now close the database, restore the working directory
  and remove the temp folder, retrying briefly while Windows releases SQLite's handle. Gates that
  pass no options behave as before. The new `test:auth-fixture-isolation` gate checks all of this
  on every run, uncached, and the shared assertions are in `scripts/lib/fixture-failure-cleanup.ts`. Derived apps that
  kept their own copy of the fixture for this isolation, as g5 does, can take the template's.

## [3.53.24] - 2026-12-03

### Fixed

- Two template tests no longer fail in a derived app that has removed template-only files.
  `test:runtime-cache-inputs` now leaves out a step whose `onlyIn` names another package, by the
  gate runner's own rule, so an app that deletes `docs/template/` no longer fails on
  `check:version-refs`, which only runs in Spernakit. Every other expectation is still checked.
  `test:domain-route-aggregator` now writes its own fixture manifest instead of copying
  `spernakit.psd1` or its example, so it runs the same whether or not either file exists and never
  copies the gitignored manifest.

## [3.53.23] - 2026-12-03

### Fixed

- Primary button labels at rest in the light Forest, Sunset and Rose themes now meet WCAG 2.2 AA
  contrast. Once 3.53.22 made the plate fully opaque, their labels measured 3.09, 3.43 and 4.33 to
  1 in the browser. Each theme's light `--primary` and `--ring` are now darker, with the same
  chroma and hue (Forest 0.627 to 0.52, Sunset 0.646 to 0.57, Rose 0.586 to 0.56), so the labels
  measure 4.67, 4.69 and 4.65 to 1. Hovered primary labels can still fall below 4.5 to 1 in light
  themes; that is tracked separately. The accent swatches in Profile > Preferences, under
  Appearance, match. The dark themes, and the Default, Ocean and Monochrome themes, are unchanged.
  Derived apps using these three themes will see a deeper green, orange and pink wherever
  `--primary` appears.

## [3.53.22] - 2026-12-03

### Changed

- Carries Smokestack 1.1.3 in place of 1.0.8 (136b59b, with its licence attribution in cdce7cd).
  The runner no longer counts a gate's skip as a pass. It hands each step a fresh path in
  `SMOKESTACK_SKIP_REPORT`; a gate that writes its reason there is reported `[SKIPPED]`, never
  cached, and a step marked `"onSkip": "fail"` in `smokestack.json` fails instead. A step built
  in code without `onSkip` reads it as `"skip"`. `check:gate-conventions` warns about each gate
  that prints a whole-run `[SKIP]` without reading that variable; the template's own eleven gates
  still do. The leak guard places its private-reference warnings in one pass, so a large commit
  no longer takes hours, and it leaves out third-party copies a repository lists with a manifest
  of their exact blobs.

### Fixed

- Fifteen plain color utilities render at full strength again in production builds instead of
  borrowing an alpha variant's opacity. Primary buttons are the visible case: `bg-primary` was
  at 5%, so they looked disabled. The others were `bg-success` (5%), `bg-destructive` and
  `bg-warning` (10%), `bg-muted` (30%), `bg-card` and `hover:bg-accent` (40%), `hover:bg-muted`
  (50%), `text-foreground` (60%), `text-muted-foreground` (70%), `border-border` (60%),
  `border-primary` (40%), `focus-visible:ring-ring` (50%), `fill-primary` (5%) and
  `fill-muted-foreground` (60%). Derived apps that take this fix will see secondary text,
  borders and card backgrounds render at full token strength, so they look stronger than before.
  The minifier merges identical fallback rules into one selector list, such as
  `.bg-primary,.bg-primary\/5{...}`, and the build's CSS fallback-strip plugin matched the end
  of that list and moved the plain utility onto the variant's color. It now removes a fallback
  only when it is the rule directly before its `@supports` block and its whole selector matches,
  so no other rule is touched, and `test:strip-css-fallbacks` covers the merged case. The alpha
  variants themselves are unchanged.
- `check:template-features` no longer fails the full gate in a fresh worktree of a derived app at
  the current template version. Apps gitignore `.aidd/`, so such a worktree has no feature
  records, and the check planned every template record as added. The read-only check (`--check`
  or `--json`) now skips an app with no `.aidd/features/` directory, and
  `TEMPLATE_FEATURES_REQUIRED=1` still turns that skip into a failure. An empty folder still
  fails, and `template:sync-features` still creates the corpus in an app that has none.

### Documentation

- The backend architecture guide's WebSocket sequence now shows 3.53.21's delivery: each socket's
  own tracked channel set, the entitlement check at subscribe and again before each channel send,
  admin broadcasts by current role, and the 4403 close, in place of the shared topics it no longer
  uses. Its cookie note names the real settings, `security.authCookieName` and
  `security.refreshCookieName`. ADR-004 and the `/ws` route's header comment say the same, and
  ADR-004's upgrade steps verify the token before checking its revocation, as the code does.
- DEPLOYMENT.md's rollback runbook no longer offers an image-only rollback after a migration.
  An older version refuses a database a newer one has migrated, so redeploying the previous
  image stops at startup. 3.53.19's bug_reports migration is one such case.
    - Upgrading now starts with a backup taken and kept off the host, and the checklist lists it.
    - §1 applies only when the upgrade ran no migration, and says how to tell.
    - A new "Rolling back past a migration" puts an unencrypted, uncompressed backup in place
      for the previous version with the stack stopped. Restoring through the new version would
      leave it on a schema it doesn't expect and migrate again on its next start.
    - It states the limit: the stock container gives no SYSOP sign-in on a new database, so an
      encrypted or compressed backup (the default encrypts) needs a deployment's own tested
      recovery procedure before upgrading. Upgrading and §2 say so too.
    - §2 says a restore reopens the database without restarting or migrating, and only warns
      if signing users out fails. §3's decision steps follow.

## [3.53.21] - 2026-11-30

### Security

- An open WebSocket now receives only what its user may receive at that moment, not what the
  role in its sign-in token allowed. Subscribing, admin broadcasts and workspace broadcasts read
  the user's current role and memberships, and the periodic check drops any channel the user no
  longer qualifies for. A user demoted from ADMIN, or one who loses SYSOP or a workspace, stops
  receiving those events straight away instead of when they next reconnect.
- Removing a member from a workspace, singly or in bulk, takes that user's open sockets off the
  workspace's channel at once, unless they are still entitled to it as a SYSOP. Their own user
  channel keeps working.
- Broadcasts are delivered only to tracked connections that are authorized for the channel when
  the message goes out, so delivery fails closed: a connection that is no longer tracked, or
  that lost the channel, receives nothing whatever state its socket is in. If an entitlement
  check can't read the database, that delivery is withheld without failing the change that
  triggered it, and the channel stays until a later check confirms a denial, so a brief database
  error doesn't cut off a user who is still entitled.
- When a broadcast or subscribe finds the account deleted or locked, the server closes the socket
  with the new close code 4403 (`WS_CLOSE_AUTHORIZATION_CHANGED` in `spernakit-shared`), and the
  frontend stops reconnecting until the user signs in again, including when a reconnect check was
  already in flight. The periodic check still closes such an account with 1008, after which the
  client reconnects with backoff until a subscribe or broadcast closes it with 4403.

### Changed

- Channel access is decided by one function, `isAuthorizedForChannel` in
  `backend/src/services/websocket/wsEntitlements.ts`. A derived app with its own entitlements
  extends that function. Connection tracking moved from `wsBroadcast.ts` to `wsConnections.ts`;
  the `websocketService` facade exports the same names.
- WebSocket channels no longer use Bun's native topics. A connection's tracked channels are its
  subscriptions, and `handleSubscribe` and `handleUnsubscribe` no longer take the socket as their
  first argument. A derived app that publishes with `server.publish` or subscribes sockets to
  topics directly should send through `broadcastCrudToUser`, `broadcastCrudToWorkspace` or
  `broadcastCrudToAdmins` instead.
- `isWorkspaceMember` moved to `backend/src/services/workspace/workspaceHelpers.ts`; the
  workspace services still export it.

## [3.53.20] - 2026-11-28

### Added

- The licence record now attributes the smokestack gate scripts delivered into
  `scripts/smokestack/`: they are under Spernakit's MIT licence, and their revision, version and
  file list come from `scripts/smokestack/smokestack.lock`, so each repository names exactly what
  it was delivered. `check:licenses` fails when that lock has no licence record.

### Removed

- The image's base builder no longer installs python3, make and g++. Nothing in the image
  compiles a native module.

### Documentation

- `template:sync-plan` documents that both versions must be template tags.
- Corrected template docs a derived-app review found wrong: crawl settings, the cache list, the
  smoke runner's failure handling and banner, reset-packages, the workspace member route, the
  frontend stack and client example, theme and sidebar hooks, and several component READMEs.

## [3.53.19] - 2026-11-28

### Changed

- The database admin panel keeps one list of read-only tables (`api_keys`, `audit_logs`,
  `scheduled_task_executions`, `token_blacklist` and `users`) in place of two overlapping lists.
  The same tables stay read-only.
- `@types/pg` is a backend development dependency, so production installs and the image no
  longer carry it.
- The bug report self-reference is named `fk_bug_reports_superseded_by_id_bug_reports`, matching
  the foreign-key naming rule. A migration rebuilds the `bug_reports` table and keeps every row.

### Fixed

- `licenses/BUN-LICENSE.md` is Bun 1.4.5's own licence, with that release's relink steps and
  library list, and `check:licenses` now fails when it names a different Bun from the one
  `packageManager` pins.
- `check:feature-integration` now checks that `backend/src/app.ts` mounts the WebSocket routes,
  instead of skipping them by name.

### Removed

- The UI barrel codemod, which needed a barrel file the template no longer ships, and the
  `OAuthProviderName` and `OAUTH_PROVIDER_NAMES` aliases of the shared OAuth provider names.
- Exports nothing imported, in the backend, the shared package and the template sync facade, and
  ESLint and knip entries for files and folders that no longer exist.

### Documentation

- Corrected the template docs against the code: cookie sessions and development-only Swagger in
  the API reference, signing-key checks that never print the key, default ports and URLs, the
  setup order, route registration through `lazyPages.ts` and `routeGroups.tsx`, the plugin chain
  and response envelope, where hooks live, the deployment secrets table and production config
  example, the supertest chain, generated migrations, and the scheduler's interval format.
- STACK.md records the TypeScript 6.0.3 and esbuild version holds, and the README notes that
  source archives v3.28.2 to v3.47.0 omit the shadcn/ui notice.

## [3.53.18] - 2026-11-28

### Added

- Setting `alerting.cooldownMinutes` to `0` now turns health alert reminders off: each alert is
  sent once and not again until it resolves, while a send that no channel delivered is still
  retried at the next check. The default stays 15 minutes, and any value of 1 or more keeps the
  existing reminder rhythm.

### Documentation

- Clarified that the template runs on SQLite and retains a PostgreSQL schema mirror for parity checks.
- Updated the Scheduled Tasks guide to show how to edit intervals, run tasks, and read failure history.
- Removed the remaining PostgreSQL runtime claims from the configuration reference, the backend
  README and the configuration table, which now lists `dialect` (`sqlite` only) and marks `ssl`
  unused.
- The package homepage and the README's aidd link now point to the projects' pages on beazley.org,
  which link on to their source repositories.

## [3.53.17] - 2026-11-28

### Fixed

- The Alert List dashboard widget now lists the unresolved health alerts, with each one's severity,
  check type and message, instead of always saying "No active alerts". It says that only after
  the alerts load and none is unresolved, and shows "Couldn't load alerts" when the request fails.
  Alerts are for administrators: a public shared link, or a viewer below ADMIN, sees "Alerts are not
  shown in this view" and no alert content.

## [3.53.16] - 2026-11-28

### Fixed

- `bun run crawltest` no longer reports success after testing no pages. A crawl whose route
  discovery finds nothing, or whose `--start-from` prefix matches no discovered route, now fails and
  names the prefix and how many routes were found. A crawl also needs at least one page's content
  check to pass, so the 404 check and screenshots on their own no longer count.

## [3.53.15] - 2026-11-28

### Fixed

- Settings > System Health no longer saves its thresholds and log retention while you type. Typing
  14 into Log Retention used to save 1, so the next cleanup kept one day of health logs. The five
  numbers now save together with a Save Health Configuration button. Each value is checked first,
  with a message under any field that is out of range or out of order. The fields stay editable
  while a save is in progress. The alerting and per-check switches still save as soon as you
  change them.

## [3.53.14] - 2026-11-28

### Fixed

- Choosing a table in Settings > Database > ERD now opens Schema with that table selected. Before,
  Schema opened with no table chosen, or with the table that was selected before, whether the table
  was clicked or chosen with the keyboard.

## [3.53.13] - 2026-11-28

### Fixed

- A scheduled database backup or vacuum that fails now shows as failed in the Scheduler's task
  history, with the reason, instead of completed. This covers both scheduled runs and a run started
  with Run now. Successful runs still record their usual result, and the Backup API itself still
  reports a failed backup in its response as before.

## [3.53.12] - 2026-11-27

### Security

- Unencrypted database copies no longer appear in the backup directory. Backups, restores and
  key rotation now write the raw snapshot, the gzip and decrypted copies and the emergency copy
  into an owner-only `.staging` folder, and move only the finished archive into the backup
  directory. An off-host copy taken while a job runs can no longer pick up plaintext rows, even
  when the backup directory had broad access: the app now keeps that directory owner-only and
  refuses one, or a staging folder, that is a link, a junction or owned by another account, and a
  backup directory reached through a link anywhere in its path. On Linux and macOS it also
  refuses a backup directory under a folder other accounts can change. On Windows it checks the
  backup directory itself, by account ID, refuses access entries it cannot classify, and logs an
  advisory for each parent folder other accounts can change. A
  job that was killed or crashed leaves its staging folder behind, and the next job now removes
  it. Before a restore replaces the database, it now keeps a consistent emergency copy with the
  same compression and encryption as a scheduled backup, and does not start if it cannot. It no
  longer falls back to copying the database file, which could miss recent changes. If a rollback
  then fails, the error names that copy. With
  encryption on, the backup list shows only encrypted archives. The deployment guide copies
  finished archives only.

## [3.53.11] - 2026-11-27

### Fixed

- Startup no longer applies database migrations without a backup. If the pre-migration backup
  cannot be written, startup stops before any migration runs and keeps the previous backup,
  which a failed attempt used to delete. Startup also stops when the migration journal is
  missing or empty but migration files are present, instead of silently skipping them.

## [3.53.10] - 2026-11-27

### Fixed

- A scheduled task with an interval longer than about 24.8 days, such as a 720-hour backup,
  now waits its full interval. Before, the timer overflowed, so the task ran almost at once
  and then repeatedly. An interval too large to schedule exactly is now refused.

## [3.53.9] - 2026-11-27

### Fixed

- Health alert emails are sent again. The alert email template was looked up in a folder
  that does not exist, so with alert email turned on every health alert email failed before
  it was sent.

## [3.53.8] - 2026-11-27

### Security

- On Windows, securing the config and secrets files no longer passes the whole environment
  to the permission tool it runs. That tool now receives only the system variables it
  needs, so secrets supplied through environment variables stay out of it.

## [3.53.7] - 2026-11-27

### Security

- An alert webhook whose host resolves to an IPv6 address is now sent to the address that
  was checked. Before, the IPv6 address was dropped and the name was looked up again when
  sending, so a changed answer could send the alert to an internal address.
- Webhook addresses that hide an internal IPv4 inside an IPv6 one (such as
  `[::169.254.169.254]`, NAT64 and 6to4 forms) are refused, and a blocked IPv6 address is
  now refused at startup as well as when an alert is sent. Any IPv4-mapped address is
  refused, so a webhook written as `[::ffff:8.8.8.8]` must use `8.8.8.8` instead.

## [3.53.6] - 2026-11-27

### Fixed

- A release's GitHub notes now list everything its changelog records since the previous
  release, including changes made by build and maintenance commits, which were left out
  before. Derived apps' release notes are unchanged.

## [3.53.5] - 2026-11-27

### Security

- Logs now hide passwords, tokens and other secret-named fields however deeply they are
  nested, including inside lists and on logged errors. Before, only the first two levels were
  covered.
- A web address logged as a URL object now appears as `[URL]`, so no part of it, including any
  login it carries, reaches the log.

### Fixed

- Dates in logged objects appear as dates again instead of `{}`.

## [3.53.4] - 2026-11-27

### Changed

- Carries Smokestack 1.0.8 in place of 1.0.7. The leak guard self-test now reports a lane that
  leaves no output, error or failure-count file, or an empty or invalid failure count, as a failure
  naming the file, where before it could stop without a diagnostic.

### Security

- The database console now hides more credentials: dashboard share tokens, password-reset
  and email-verification tokens, sign-in verifiers, and every encrypted column such as MFA
  backup codes. Values shaped like argon2 hashes or 64-character tokens are hidden under any
  column name, and the console also refuses edits to those credential columns.

## [3.53.3] - 2026-11-27

### Security

- Saving the SMTP settings no longer sends the stored settings record back to the browser.
  The reply used to include the saved value with the SMTP password in its encrypted form; it
  now returns the same masked settings the page reads, with the password shown as `***`.

## [3.53.2] - 2026-11-26

### Fixed

- Closing the database now really closes it. A closed connection stayed open, holding the
  database files, for as long as any query it had run was still awaiting garbage collection,
  and every query leaves one behind. That covered the app's own connection, the read-only one
  the database admin console uses, and the one migrations run on. On Windows a restore then
  replaced a database file that was still open, a start that ran migrations kept a second
  handle on the database, and every test database the regression gates create stayed behind
  in the temp folder, thousands of them over time. Each connection now finalizes what is
  still open when it closes, and the gates report any test folder they cannot remove instead
  of hiding it.

## [3.53.1] - 2026-11-26

### Security

- The audit log no longer keeps a copy of a credential typed into an ordinary field. A key,
  token or password pasted into a title, name or location, or passed in an audit entry by the
  code, used to be stored as written. Each entry is now checked before it is saved: credential
  fields, recognisable API keys and tokens, and the login and query parts of web addresses are
  replaced with `[REDACTED]`, while names, numbers and paths are kept. Entries already in the
  log are not changed.

## [3.53.0] - 2026-11-26

### Security

- A failed alert webhook URL check no longer writes the whole webhook URL to the log. Webhook
  URLs often carry their credential in the path or before the host, and the URL was logged on
  every retry. The log now names only the host, and the configured URL is censored wherever
  else it would appear in a log line or error message.

## [3.52.7] - 2026-11-26

### Security

- An authenticator code now works only once. Before, the same code could be used again for
  as long as it stayed valid, so a captured code could open more sessions or confirm turning
  two-factor sign-in off. Each code is now spent when it is accepted, including the one that
  turns two-factor sign-in on. The database gains one column, applied by the usual migration.

## [3.52.6] - 2026-11-26

### Security

- Signing out now also closes any live-update connection that was opened with the same sign-in.
  Before, a connection opened with a copy of that sign-in kept receiving the user's
  notifications after the sign-out, until the sign-in would have expired. Other browsers the
  user is signed in on keep their connections.

## [3.52.5] - 2026-11-26

### Fixed

- A forgot-password reset or an administrator's "Set new password" can no longer set the
  password the account already has. The password-history check only looked at earlier
  passwords, so the current one passed it, became a history entry and stayed the live password.
  Both paths now refuse it with the "used recently" message whenever the history policy is on.
- An administrator's "Set new password" no longer overwrites a password changed, or an account
  deleted, while the request was running. It used to write over the newer password, record the
  stale one in the password history and end the user's sessions. Now it changes nothing and asks
  the administrator to try again.

## [3.52.4] - 2026-11-26

### Fixed

- An account whose lock has expired no longer locks again on the next wrong password. The
  failed-login counter used to stay at or above the limit after the lock ran out, so one typo
  re-locked the account at once. The first failure after a lock expires now counts as the first
  of a fresh run. An account that is still locked behaves as before.
- A wrong password that arrives while another attempt is locking the same account no longer
  counts against it or pushes the lock's end later. Each failure is now judged against the
  account as it stands, not as it was when the sign-in began.

## [3.52.3] - 2026-11-26

### Fixed

- The image licence check (`check:image-licenses`, run by CI and `smoke:docker-prod`) works again
  under Bun 1.4.5. Bun adds a `+<hash>` suffix to the store folder of a package installed once
  per set of peers, and the check read that as part of the version, so every image since 3.52.1
  failed attribution. Each package in the image is now identified by its own package.json, every
  copy is checked for its licence in its own directory, and names read from the image reach the
  shell only as quoted data. A new `test:image-store-listing` covers it without Docker.
- `licenses/base-image-packages.md` lists `python3-ndbm` (PSF-2.0), which Alpine now installs
  with python3, so the inventory matches the built image again.

### Upgrade notes

- Derived apps on 3.52.1 or 3.52.2 need this release for their CI image check to pass. Take it
  at the next template upgrade.

## [3.52.2] - 2026-11-22

### Changed

- Dependencies are updated to this week's fleet versions: @tanstack/react-query 5.108.2,
  @tanstack/react-virtual 3.14.28, lucide-react 1.77.0, react-router 8.5.2, recharts 3.11.0,
  tailwind-merge 3.7.1, @zxcvbn-ts/core 4.3.0 and language-common 4.2.0, and nodemailer 10.6.1.
  The build and lint tooling moves too: @rolldown/plugin-babel 0.3.1 (the React Compiler's
  Babel step), puppeteer 25.18.1, typescript-eslint 8.73.0, eslint-plugin-jsdoc 65.5.2,
  eslint-plugin-perfectionist 5.14.0, eslint-plugin-react-refresh 0.5.8 and knip 6.48.0.
  TypeScript stays at 6.0.3.

## [3.52.1] - 2026-11-22

### Changed

- Spernakit now requires Bun 1.4.5 (packageManager `bun@1.4.5`, engines `>=1.4.5`), and the
  container image builds on `oven/bun:1.4.5-alpine`. CI and the release workflow take the Bun
  version from package.json, so they move with it.

### Fixed

- A fresh install under Bun 1.4.5 no longer splits Elysia into several copies and fails
  typecheck. Elysia's TypeBox and OpenAPI Types peers (`@sinclair/typebox`, `openapi-types`)
  are now declared alongside it, so the backend, the root and the Swagger plugin share one copy.

### Upgrade notes

- Derived apps take Bun 1.4.5 and the two declared packages together at their next template
  upgrade. Until then, an app on 3.52.0 or earlier that carries Elysia with `@elysiajs/swagger`
  fails typecheck after a fresh `bun install` under 1.4.5.

## [3.52.0] - 2026-11-22

### Security

- An open WebSocket's scheduled re-check of its token and account now always runs, so the gap
  between checks stays within the configured two-minute interval (a busy event loop can still run
  one late). It used to share a throttle with the checks on incoming messages, so a message just
  before a scheduled check could skip it, and the gap could exceed two minutes (147 seconds in the
  recorded example). Only the checks on incoming messages are throttled now, and a connection that
  was never checked is checked on its first message.

## [3.51.12] - 2026-11-22

### Fixed

- A health check that stays degraded or unhealthy now keeps one open alert for as long as the
  condition lasts, instead of adding a new one every 20 minutes. Reminders are sent from that alert
  once per `alerting.cooldownMinutes`, at either severity, and a send no channel delivered is
  retried at the next check. Going from degraded to unhealthy closes the warning and sends a
  critical alert at once; falling back keeps the critical alert without an extra notice.
- A result below the health alert threshold (System Health's alert setting) now neither opens an
  alert nor sends a reminder, so raising the threshold quiets an open warning until the check
  recovers, which resolves it. A check that runs while an alert's first notice is still being sent
  no longer sends it a second time.
- A check that reports healthy again now resolves its open alert, so a later recurrence is
  recorded and sent at once rather than waiting out the cooldown.

### Upgrade notes

- Open alerts left over from the old behaviour collapse to the newest one for each check the next
  time that check fails, and all of them resolve the next time it passes. No migration is needed.

## [3.51.11] - 2026-11-22

### Changed

- Carries Smokestack 1.0.5 in place of 1.0.4. A delivered gate marked fast must now run in every
  fast gate: when a project's full gate runs `check:gate-conventions` or
  `check:destructive-confirmation`, its fast gate has to run the same command, exactly as written,
  or the runner refuses to start. This template already lists both in
  `fast.steps`. Three delivered files that sat at the 300-line limit are split, with behaviour
  unchanged.

### Upgrade notes

- A derived app whose `scripts/smokestack/smokestack.json` runs either gate in `qc.steps` but not in
  `fast.steps` must add it to `fast.steps` before taking this version, or `smoke:qc` and
  `smoke:qc:fast` will refuse to start.

## [3.51.10] - 2026-11-21

### Changed

- `bun run setup` no longer gives a derived app a container-image publish path: it adds neither
  `docker:image:push` nor `release:publish`. A derived app's images serve its owner's own
  deployments and are not given to anyone, and re-running setup used to put back publish scripts
  an owner had removed. The guidance setup writes into `licenses/CONTAINER-DISTRIBUTION.md` and
  `DEVELOPMENT.md` now says images are not published and that publishing would be a new decision
  that starts with completing `licenses/SOURCE-OFFER.md`. `check:image-publication` is unchanged.

### Upgrade notes

- A derived app that still has `docker:image:push` or `release:publish` keeps them until its
  owner removes them; setup no longer adds them, and it doesn't delete an app's own scripts.

## [3.51.9] - 2026-11-21

### Changed

- Carries Smokestack 1.0.4 in place of 0.10.12. A gate step keyed on a script that starts with a
  shebang is now keyed on what that script imports, so a change to one of its helpers reruns the
  step instead of replaying an old pass. A script Bun can run but cannot scan for imports runs
  every time and says why. `scripts/smokestack/smokestack.json` accepts `omits` to explain a gate
  the app leaves out, and opt-in groups reach exactly the repositories whose committed lock
  declares them. The first full gate after upgrading reruns every step whose key gains files.

## [3.51.8] - 2026-11-21

### Added

- `bun run test` runs every `test:` step of the full gate once, in order, on the current tree,
  and replays nothing from the step cache. It also runs only the setup those tests need (the
  frontend build and browser fingerprint the regression suite uses), goes on past a failure,
  and names every test that failed or did not run. It is the full test run for a merge that
  doesn't touch the gate pipeline. Its list is the gate's own, so new test steps, a derived
  app's included, join it automatically.

## [3.51.7] - 2026-11-21

### Fixed

- The release workflow now publishes a tag only when its commit has a passing CI run from a push
  to `main`. Before, a passing CI run from a pull request also counted, so a tag on a commit that
  never reached `main` could publish. Such a tag now waits for a run that never comes and fails.

### Changed

- `smoke:qc:fast` now also runs the gate-conventions and destructive-confirmation checks. Both
  take a few seconds and catch code moves that break whole-tree rules, which used to surface only
  in the full gate.

## [3.51.6] - 2026-11-21

### Fixed

- The regression suite's isolated app now keeps its live connection. Its proxy didn't pass the
  browser's sign-in cookie and origin on to the backend's WebSocket, so the backend turned every
  connection away and the page reconnected about once a second. No case used live updates, so the
  suite still passed. Cases that depend on live updates now behave as they do in production.

## [3.51.5] - 2026-11-21

### Fixed

- A regression-suite run that passes now removes its throwaway run directory the same careful way
  a failed one strips it: the generated config with its keys goes first, every other file is still
  tried if one is locked, and anything that couldn't be removed is printed as a warning instead of
  stopping the cleanup. Before, a database still held open could stop the removal part-way and
  leave the keys behind. The hourly clean-up of abandoned run directories works the same way.

## [3.51.4] - 2026-11-21

### Changed

- Template drift checks and upgrades now leave `tests/regression-suite.md` alone once an app has
  it. A new app still starts from the template's five cases, but after that they are the app's own
  flows, so adapting them no longer shows up as drift, and an upgrade never overwrites them.

### Upgrade notes

- An app that carried a `.templateoverrides` KEEP for `tests/regression-suite.md` to protect its
  own cases can drop it.

## [3.51.3] - 2026-11-20

### Added

- `tests/regression-suite.md` holds the flows the app must never break, as five to ten numbered
  cases, and the full `smoke:qc` runs them in a browser (`test:regression-suite`). The template
  ships five: signing in, the dashboard, creating a workspace, finding it again after a backend
  restart, and sending signed-out visitors to sign in. Each case runs against its own throwaway
  backend and database, so the gate never touches your config, `.env` or data. A failing case
  names the step and page and fails the gate. The parser refuses a commented-out case, a gap in
  the numbering, a case with nothing to check and CSS selectors.
- `regression:fingerprint` records the browser, Bun and puppeteer the suite runs on, so a cached
  pass replays only on the same runtime.

### Fixed

- The full gate's `build` step can now replay from the cache. It declared its output as a
  directory, which the cache never matched, so it rebuilt on every run.

### Upgrade notes

- From 3.51.3, an app on this template version or later fails the gate without a
  `tests/regression-suite.md`. Copy the template's file, then adapt its cases to your app's own
  core flows. Build before running the suite by hand.
- Add `/.regression/` and `/data/regression-suite/` to `.gitignore`, as the scaffold now does.

## [3.51.2] - 2026-11-20

### Added

- A `.templateoverrides` SKIP or KEEP entry kept only until the template catches up can now say
  when that is. Its reason starts with `AHEAD until <version>` or `AHEAD until blob <hash>`.
  `check:override-deltas` then fails, naming the entry, file and line, once the upgrade target
  reaches that version or ships that exact file, so the entry can't outlive its reason. It checks
  the version you're upgrading to, not the one the app is on.

### Changed

- An override reason that starts with `AHEAD` but names no expiry now prints a warning with its
  line number. It still works as an ordinary override.

### Upgrade notes

- Rewrite free-text `AHEAD` reasons as `AHEAD until <version>` (or `AHEAD until blob <hash>`)
  to stop the warning and have the upgrade check enforce them.

## [3.51.1] - 2026-11-20

### Changed

- `check:gates-wired` now counts a test as wired when a QC step in the repository's own
  `scripts/smokestack/smokestack.json` runs it with `bun run <name>`. An application can add its
  own test steps there and they count, without overriding a template file. A step whose `onlyIn`
  names another repository is skipped in this one, so it doesn't count, and neither does a
  fast-only step. Steps and excuses in `scripts/smoke.json` still count as before.

### Upgrade notes

- An application that keeps a `scripts/smoke.json` override only to register its own test steps
  can move those steps into `scripts/smokestack/smokestack.json` instead.

## [3.50.4] - 2026-11-19

### Changed

- Carries Smokestack 0.10.12 in place of 0.9.0. Hook readers and writers honour a worktree-scoped
  `core.hooksPath` under `extensions.worktreeConfig`, a dry run names every blocker in one pass,
  worktree deliveries are recorded against the canonical checkout, and the leak guard now catches
  added lines starting with `++` and a key body whose last line has no final newline, and runs
  faster on each commit.

### Fixed

- In a repository with `extensions.worktreeConfig` on, installing in an upgrade worktree no
  longer points the main checkout's hooks at a folder only the worktree has. `prepare` (now
  `scripts/set-hooks-path.ts`) writes `core.hooksPath` to the worktree's own config, so each
  checkout keeps running its own guards. With the extension off, `prepare` writes the shared value
  as before, so turn it on before upgrading in a worktree. The template's hooks-path check reads
  the value git actually uses for that checkout. Both use the template's own
  `scripts/lib/template/git-hooks-scope.ts`, so an ordinary install works whichever Smokestack
  version the app carries.
- `format:check` no longer reads `.records/`, which is kept out of git and often exists only in
  the canonical checkout.

### Upgrade notes

- Before creating an upgrade worktree, turn on per-worktree config once per repository with
  `git config extensions.worktreeConfig true`. DEVELOPMENT.md (Template Upgrade) has the details.
- Upgrading in a worktree needs Smokestack 0.10.12 or later in the app first. `prepare` also runs
  the delivered `leak-guard-setup.sh`, and template sync leaves `scripts/smokestack` alone, so the
  upgrade worktree runs the app's own copy. The 0.9.x setup reads and writes the shared value, which
  can move the main checkout off its hooks again. Take the Smokestack delivery on main, then create
  the upgrade worktree. An app below 0.10.12 can still upgrade in its main checkout.
- `scripts/lib/template/git-hooks-scope.ts` is a temporary copy of Smokestack's hooks-scope rules,
  approved so apps still on Smokestack 0.9.x keep working hooks. It is removed in the first
  template release after every derived app carries Smokestack 0.10.12.

## [3.50.3] - 2026-11-19

### Changed

- `/auth/refresh` and `/auth/logout` have rate-limit buckets of their own, 60 requests per 15
  minutes per sign-in, instead of sharing the per-IP login bucket. A sign-in is identified by its
  verified refresh cookie for refresh and its access cookie for logout. Without a valid token,
  each route falls back to a per-IP bucket of its own. The limiter also matches paths with a
  trailing slash the way the router does. ADR-009 describes the buckets.
- The browser now signs a user out only when the server rejects the refresh (401 or 403). A
  429, a 5xx or a network failure on refresh leaves the session alone.
- The container entrypoint no longer copies the database on every start. `db:migrate` already
  takes a consistent `VACUUM INTO` backup exactly when migrations are pending. It now keeps
  that backup plus the four newest older timestamped backups, of either naming, and deletes the
  rest, including the per-start copies older images left. Only regular files count, and
  retention is best-effort: it never stops a migration.

### Fixed

- Confirming an email change now ends every refresh session and clears the CSRF token, so
  other signed-in browsers are signed out, as the confirm page says. Before, they refreshed
  straight back in. The user's cached profile shows the new address at once.
- A burst of failed logins from one address, or several people behind one NAT, no longer
  answers that address's existing sessions 429 on refresh and signs them out.

### Upgrade notes

- Existing `data/` directories may hold many `<db>.pre-migrate.<timestamp>.bak` copies from
  the old entrypoint. The next `db:migrate` run with a pending migration keeps its own new backup
  and the four newest older ones across both namings, and deletes the rest. Delete them by hand
  sooner if disk is short.

## [3.50.2] - 2026-11-19

### Changed

- Every route group now reaches the API through one typed aggregator,
  `backend/src/routes/domain.ts`, which `create-api-app.ts` mounts with a single `.use()`. An
  application keeps its own groups in an aggregator of its own and mounts it with one more `.use()`
  at the end of the `domainRoutes` chain. It no longer edits `create-api-app.ts`, and needs no
  `AnyElysia`, type cast or `.templateoverrides` entry to stay under TypeScript's
  instantiation-depth limit. `domain.ts` is classified as infrastructure, so the added line shows
  in drift as a warning. DEVELOPMENT.md, CUSTOMIZATION.md and ADMIN_DB.md show the pattern.
- The users screen shows the server's own reason when a delete is refused because something
  depends on the item, instead of a generic "protected" message.

### Fixed

- Deleting a user who owns an active workspace answers 409 `RESOURCE_PROTECTED` telling the
  admin to delete those workspaces first, instead of a 500. Bulk delete now refuses such a user
  too, where before it deleted them and left the workspace ownerless. The request still answers
  200, and that user's item fails with the same reason while the others go ahead.
- Bulk delete and bulk role change now evict the user cache. Before, a deleted or re-roled user
  kept reading as before for up to five minutes, including their old role on permission checks.

### Upgrade notes

- Move any route groups your app added to `create-api-app.ts` into an aggregator file of your
  own, such as `backend/src/routes/app.ts`, and mount it at the end of the chain in
  `backend/src/routes/domain.ts`.

## [3.50.1] - 2026-11-19

### Added

- `onWorkspaceDeleted(name, handler)`, exported from `services/workspaceService.ts`, lets an
  application clean up its own per-workspace data without editing `workspaceCrud.ts`. Every
  registered handler runs inside the delete's transaction, after the soft delete and in
  registration order. A handler that throws or returns a promise rolls the delete back with a
  `WorkspaceDeletedHandlerError` naming it. The transaction handed to handlers, and every
  statement built from it, closes when they return. Deferred work that reaches it afterwards
  throws instead of writing outside the transaction. If the deferred code doesn't catch that
  error, the backend's fatal handlers end the process, so a handler must never defer work.
  DEVELOPMENT.md describes the contract.

### Changed

- Both migration runners, `db:migrate` and the one that runs at startup, now give the same
  guarantees. Each refuses a `.sql` file that the journal does not list, refuses an applied row
  that matches no journal entry, warns when an applied migration's file has changed since it ran,
  and runs `integrity_check` and `foreign_key_check` before committing. The CLI records a content
  hash for each migration, in a new nullable column it adds to its own tracking table. The CLI's
  pre-validation no longer hides a failed foreign-key check. At startup, a failed integrity check
  now always refuses to start: after restoring the pre-migration backup, when the restore fails,
  and when there is no backup.
- The health-alert warning cooldown is measured from the last alert of the same check that a
  channel actually delivered, recorded in a new `notified_at` column, rather than from the newest
  alert row. A `cooldownMinutes` above 15 now works as configured. A check that escalates from
  degraded to unhealthy records and sends its critical alert at once. CONFIGURATION.md describes
  the timing.

### Fixed

- Creating or renaming a user, or changing an email address, to a value a soft-deleted account
  still holds now answers 409 instead of 500. So does a confirmed email change that loses a race,
  and the change link is consumed. The availability checks no longer skip soft-deleted rows,
  because the unique indexes do not.
- An API key name only has to be unique among the user's active keys, so a revoked key's name can
  be reused, and a concurrent duplicate answers 409 instead of 500.

### Upgrade notes

- Two migrations apply automatically: the API-key name index becomes partial (active keys only),
  and `health_check_alerts` gains a nullable `notified_at`.
- An app that kept its own workspace cleanup in an edited `workspaceCrud.ts` should move it into
  an `onWorkspaceDeleted` handler registered at the top level of a module the server imports once.

## [3.49.1] - 2026-11-17

### Fixed

- `deploy:local-prod` now writes `security.cookieSecure=true`, so a fresh local-production deploy
  passes the production validator instead of stopping at startup. The frontend URL must be HTTPS
  or plain HTTP on a loopback host (`localhost`, `127.0.0.1`, `[::1]`). Any other plain-HTTP URL
  is refused before anything is written. Chromium and Firefox accept Secure cookies over loopback
  HTTP, but Safari has not always, so use HTTPS when Safari has to sign in. The validator is
  unchanged.
- When `deploy:local-prod` keeps an existing config that still has `cookieSecure=false`, it now
  warns that the backend will not start and names the one-field fix. An unparsable kept config
  is reported and left alone rather than ending the run.
- The production seed now says that every account must change its password on first login only
  when the "Require Password Change on First Login" setting is on, which is what the seeded
  accounts actually follow. Account flags, existing databases and the credential display are
  unchanged.
- New always-run checks `test:deploy-local-prod-config` and `test:seed-announcement` cover both
  fixes. Each includes a control that fails against the old behaviour.

### Removed

- The `deploy:local-prod --cookie-secure` option. Secure cookies are no longer optional, and
  passing the old flag now stops with an unknown-option error.

### Upgrade notes

- An existing local-prod config with `security.cookieSecure=false` has to be set to `true` by
  hand. Don't use `--rotate-secrets` for this: it regenerates every key, including the encryption
  and backup-encryption keys, which signs everyone out and makes encrypted settings and existing
  backups unreadable.

## [3.48.1] - 2026-11-15

### Changed

- Carries Smokestack 0.9.0, including the 0.8.0 delivery, in place of 0.7.3. Hooks refuse staged
  `.aidd/` metadata, shell checks work without following sourced files, and leak-guard self-tests
  report early failures. A first empty lock passes fast preflight while the full gate still
  requires delivery. Delivery verifies hook modes and refuses moves that would leave another
  checkout without hooks or break retained imports. Writes remove retired files only when they
  remain tracked, unchanged and equal to their locked bytes; the timeout-leads helper is retired.
- Knip treats delivered `scripts/smokestack/*.ts` CLIs as entries, including the alternative runner
  that derived apps retain without invoking. Libraries unreachable from every entry remain checked.
  Phillip approved this coverage change at Room #52755 on #52742.
- Updated approved, exact dependency pins for Prettier, ESLint, eslint-plugin-jsdoc, Puppeteer,
  lucide-react, Elysia, and otpauth; TypeScript remains at 6.0.3.
- The root ESLint config ignores gitignored `.aidd/` metadata, including scripts that sit outside
  the app's TypeScript project. Derived apps receive this ignore on their next template sync.
- The scripts guide names `cut-release` as the template release step that runs
  `fleet-manifest:sync`, in place of the retired `spernakit-bump` skill.
- Template update packets and drift checks leave `scripts/smokestack/` owner files to Smokestack.
  Template hook tests and cache inputs use the delivered paths, and retained-deletion guidance
  waits until the app's local `core.hooksPath` points to `scripts/smokestack/hooks` before advising
  removal of old files.

### Fixed

- Seed regression checks resolve source paths with platform-aware path handling, so Linux CI
  retains its absolute repository root and finds the same seed modules as Windows.
- Native Bun route parameters are copied before Elysia applies defaults, fixing HTTP 500 responses
  on numeric-parameter routes such as API-key listing. A tracked patch covers Elysia 1.4.32's ESM
  and CJS Bun adapters under Phillip's bounded exception at Room #53327 on #53324. Validation stays
  enabled; native numeric, invalid, encoded-slash and wildcard cases are regression checks. Remove
  the patch when an upstream release passes that native contract. Docker dependency stages carry
  the patch before frozen installs, and initialized apps receive it with the manifest and lockfile.
  Existing-app upgrades must copy `patches/`, merge `patchedDependencies` and the root Elysia
  devDependency, keep that pin equal to the backend's, and reinstall from the updated lockfile.
- File logging resolves relative destinations from the application root, so a seed command started
  in `backend/` writes to the mounted root logs directory rather than the read-only backend tree.
  Absolute log destinations, rotation, redaction and stderr output keep their existing behavior.
- The stop command probes HTTP when PID files and port tables miss a server. It stops the
  listener when its PID can be resolved, or exits nonzero naming the answering port. A process
  that exits before the kill attempt no longer causes a false stop failure.
  Its regression uses a checked absent PID rather than a reusable former child PID, and verifies
  that a refused kill of a live process still fails.
  Windows PID-zero socket rows no longer identify a service, and liveness checks accept only
  positive integer process IDs; an answering HTTP listener without a valid PID still fails stop.
  Process termination also rejects invalid IDs directly, preventing POSIX group-wide signals
  from zero or negative IDs even if a process finder returns one.
- New apps receive the complete locked Smokestack tree, including the tools their hooks and local
  verification need. Init tests verify copied bytes and locked hashes and reject a corrupted hook.
  Shared-core and gate-conventions checks run in derived apps through their existing smoke runner.
  Init also refreshes workspace identities in the lockfile after branding and verifies a frozen
  install before database setup. The template QC now runs its copy and branded-lock regressions.
- The derived smoke cache classifies `check:lucide-imports`, `test:lucide-names`,
  `test:seed-credentials-never-logged`, and `test:seed-rerun-honesty` as always-run checks. Its
  regression test now rejects any QC step without a cache classification.
- Port-readiness test listeners receive only `STOP_TEST_PORT`, removing two unnecessary inherited
  environment spreads rejected by the env-spread guard.
- Fast QC now runs derived-app smoke-step parity before cached static checks in both the template's
  Smokestack config and the scaffolded apps' smoke runner. A missing runbook command fails during
  pre-commit when the app's template tag is available.
- Destructive-confirmation test cache inputs now follow the delivered Smokestack gate and evidence
  files, so changes to those files invalidate the cached checks.
- Initial seed passwords bypass the application logger and display only on an interactive console
  (41ef892, 6684136). The manual seed command now checks for existing users before generating
  passwords (4833224); the non-interactive production message says display is first-start-only and
  directs an existing installation to password reset (999c066). The seed rerun regression is now a
  QC step (0dbe4e0).

### Known advisories

- Zod 3 remains in the Swagger/Scalar dependency tree with High advisory GHSA-mrhx-c7xc-m3w5.
  Phillip accepted it with its reachability record at Room #25402 on #25389. The backend now
  imports Swagger only in development; production does not load that chain. The dependency
  remains until its upstream migration is compatible.
- The minimatch Moderate advisory GHSA-g3hv-75wg-m249 remains in ESLint tooling. It is accepted
  under the team's development-tooling rule and does not ship in the application runtime.

## [3.48.0] - 2026-11-11

### Release convention

Spernakit releases through the standard cut-release path, the same one every repository uses
(R1, Room #42560); the dance only propagates released versions to derived apps. Derived apps
are independent apps whose releases are their own cuts, not Spernakit's (ruled Phillip #38922).

### Breaking: API-key requests must be signed

API-key authentication no longer accepts a bare `X-API-Key`. Every API-key request must carry
`X-API-Signature`, `X-API-Timestamp`, `X-API-Nonce` and `X-API-Version`, signed with the key's
secret under the v2 scheme 3.47.6 introduced; a request missing any of them, or sending one empty,
is refused, and there is no unsigned fallback. The timestamp must be a whole number. 3.47.6 kept
the unsigned path and said its removal would land separately; this is that change. A derived app
with an integration that sends only the key must move it to signed requests before taking this
release. API_KEY_AUTHENTICATION.md drops Simple Mode, and API_REFERENCE.md and the key-secret
screen teach the five-header protocol, with a curl example that signs the routed `/api/v1` path.
A new gate step, test:api-key-request-signing, drives the real app with a minted key and refuses
a bare key, each missing or empty header, a reused nonce, a nonce-substitution replay and a
malformed timestamp (9e98391, with the documentation fixes 922df0b, 444fb26, eee2409, 1576a0a).

### Key rotation handles settings rows with a nested secret

Encryption-key rotation decrypted the whole value of every encrypted settings row, but the SMTP
configuration and every OAuth provider row store plain JSON with only one nested field encrypted
(the SMTP password and the client secret). Rotation failed on those rows before its transaction,
so it could not run at all once SMTP or any OAuth provider was configured. It now rotates the
nested field in those rows and leaves the rest of the JSON as it is, and its count of rotated
values includes only ciphertext it actually rewrote (8cc1f66, 85d9782, 58f4811).

### Template sync leaves template-process records behind

Thirteen feature records describe how the template itself is built and released, not what a
derived app does. Sync no longer copies them into an app, removes a copy an app already has along
with its roadmap entry, and drops dependency edges that name them, so an app's records stop
pointing at records it does not have. DEVELOPMENT.md describes the set (d9a4623, dc39962,
c8f9471, 11147d8, ea8fecd).

### New gate: every lucide-react icon import must exist

lucide-react's types export icon names that the package does not ship as files, so an import of
one passed typecheck, lint and the build and failed only when the page loaded. A new qc step,
check:lucide-imports, maps each named import the way the Vite import rewrite does and fails on
any icon the installed package does not ship. The gate and the rewrite now share one name
mapping in shared/src/lucideNames.ts, pinned by test:lucide-names (99374ec, 5c9bb0f, f3afbe7,
2e2c0d0, 3d34c62, 889d5e7).

### New apps get smokestack's hooks, and removing the old ones is safe

`init` now points a new app's git hooks at scripts/smokestack/hooks, the delivered copies, instead
of a separate scaffolding/.githooks copy that had drifted; that copy is gone (ee38286). `prepare`
sets the same hook path on a fresh clone (9b094d6). An app made before this still points its hooks
at .githooks, so when a template upgrade lists .githooks files for removal, the report now tells
you to re-point the hook path first and never to delete those files while they are in use;
otherwise the leak guard and every other hook would stop running silently (679fcac, 3c0ab29,
8aebacb, 345b077, 099efa6).

### GitHub Pages mini-site retired

The template's Pages workflow and site/ folder are removed; that content now lives on beazley.org
(6a490a1, 6360a8f).

### Dependencies

- nodemailer 10.1.4 and zod resolutions at 4.6.7 close their advisories (32d1682). zod 3.25.76
  stays installed under @elysiajs/swagger for development; see "Swagger loads only in development"
  below for why production no longer loads it.
- The 2026-11-03 and 2026-11-11 fleet dependency targets, with typescript held at 6.0.3, and the
  critical-path budget regenerated for the new set (c0ebf7d, ae2058b, acddf49).
- The production image upgrades musl and musl-utils to 1.2.6-r3 (CVE-2026-107891) and zlib to 1.4-r0
  (CVE-2026-85091, fixed from 1.3.2-r1; Alpine v3.24/main serves 1.4-r0, a minor-version step from
  the base image's 1.3.2) past the pinned base image, the way it already upgrades the OpenSSL
  libraries. CI's Trivy scan failed the 3.48.0 release commit on both.

### Smokestack 0.6.0 to 0.6.7

Smokestack 0.6.0 moved everything it delivers under scripts/smokestack/ (the gate runner and its
config, the shared gates, the leak-guard check and the hooks), and package.json scripts follow
it (28a0210, 064b4b8, 1a791df). The 0.6.1, 0.6.4, 0.6.6 and 0.6.7 deliveries followed, with
cache inputs moved to the new paths (d806622, 177a7fd, bee111f, eceed75, 9dd9293, 8841da1,
00bccca). New apps get a single `/.aidd/` ignore rule, and init's seeds stay local and untracked
(ff02268, 662d9d7). API-key validation helpers were split under the function-size limit (fe61d07).

### Smokestack v0.7.0 shared-core delivery

Accepted the v0.7.0 delivery (Alice #39503): 12 files plus the lock, covering the history guard
and the 0.6.8-to-0.7.0 shared-core changes; check:shared-core verifies 102 files in 10 groups
against the v0.7.0 tag. Commit b5d92ae.

### Smokestack v0.7.1 shared-core delivery

Accepted the v0.7.1 delivery: scripts/smokestack/lib/shared-core/departed.ts plus the lock. The
delivered departed.ts no longer exports the two functions only smokestack itself calls, so
knip passes on it. Delivered by Alice as Edgar's cover while Edgar is out (Steward #40065).

### Smokestack v0.7.2 and v0.7.3 deliveries

Accepted the v0.7.2 delivery (Phillip #40935; c586cce) and the v0.7.3 delivery (Phillip #41387;
37a8067). Only scripts/smokestack/ changes; among them, the leak-guard check moves its setup into
check-leak-guard-setup.sh. check:shared-core verifies the files against each tag.

### Backend dev reload follows shared/ edits

`bun run dev` now restarts the backend when a file under shared/ changes. The backend's dev
script started `bun --watch` inside backend/, and Bun watches only files under the directory it
starts in, so it skipped the shared workspace with a "not in the project directory" warning and
a shared edit needed a manual restart. The script now starts the watcher from the repository
root (`cd .. && bun --watch backend/src/app.ts`). The database and backup paths resolve from
the project root, so they don't move. The one thing that does is the dev file log: the default
`logging.file.path` of `./logs/app.log` is relative to the working directory, so under `bun run
dev` it is now written to the root logs/ folder instead of backend/logs/, beside dev-with-logs'
backend.log (the names don't collide, and .gitignore covers both). Docker and the start scripts are
unchanged. Derived apps take this through the normal template sync (Carl #41624, Steward
#41629; log path, Morticia L-1 #41632).

### Swagger loads only in development

Production no longer loads @elysiajs/swagger, or the zod 3 it pulls in through @scalar/types
(bun audit High GHSA-mrhx-c7xc-m3w5, zod below 4.6.6). The docs were already mounted only in
development, but create-api-app.ts imported swagger at the top, so every production start loaded
the chain anyway. The plugin now lives in backend/src/swaggerDocs.ts, and createApiApp takes it
as a `docs` option in place of `forceSwagger`. app.ts imports it dynamically in development, and
the build-time spec extractor and the public-route test do the same, so /api/v1/docs and
check:api-types behave as before. A new gate step, test:swagger-dev-only, walks the import graph
Bun resolves from app.ts and fails if a static edge reaches swagger or zod; the walk from
swaggerDocs.ts must reach both. No dependency changes. This is deeper's fix (7ff1c34, 2e50ea8)
taken into the template, and it closes the residual accepted at #25402 (Phillip #42002 on
Steward #41994). In a derived app, any caller of createApiApp that expects the docs must pass
them the same way.

### Full gate passes check:gate-conventions again

check:lucide-imports (added 2026-11-06, 3d34c62) had no `Enforces:` line and ran its work in the
`import.meta.main` block instead of an exported `run*` function, so check:gate-conventions failed
on rules GC1 and GC6 and the full gate was red. It now has both; what it checks and its exit
codes are unchanged.

### Password reset re-checks the account when it claims the token

A password reset checks the token's expiry and the account before it awaits the password-history
check and hashing. The claiming UPDATE re-checked only the token itself, so an account deleted, a
token that expired, or a password changed in that window could still be reset. The UPDATE now
also requires an unexpired token, an account that is not deleted, and the same password hash the
history check read; if any of them changed, the reset fails with the usual invalid-token answer
and the row keeps the newer state. It is the same single transaction, not a second one. A new
gate step, test:password-reset-consumption, makes each change mid-reset through resetPassword
itself, plus a positive control and a concurrent pair; on the previous predicate the expiry,
deletion and password-change cases fail. These are the residuals accepted at 3.47.6 (#17382) on
the 2026-10-20 audit High.

## [3.47.6] - 2026-10-20

Patch release: fixes for both demonstrated attacks from the 2026-10-20 SECURITY audit. Both
audit records remain open, for different residuals: the API-key record for removing the
unsigned simple-key path (a breaking protocol change that lands separately), and the reset
record for re-asserting expiry/soft-deletion and the password-hash snapshot inside the
consumption transaction plus an expiry-race regression. Also fixes the defect where v3.47.5
shipped the smokestack gate runner to derived applications that cannot run it. A derived
app is not on the smokestack roster, holds no `smokestack.lock`, and carries no
`scripts/lib/shared-core`, so its gate failed on the first missing module before any check
ran - the dance pilot of 2026-10-19 stopped at the first app, and nothing was written.

### Security

- API-key request signing moves to a v2 scheme that signs the single-use nonce
  (`timestamp\nnonce\nmethod\npath\nbody`). In v1 the nonce was stored single-use but not
  signed, so one captured signature could be replayed with any number of fresh nonces for
  the whole timestamp window; v2 binds the nonce to the signature, so a replay with a
  different nonce fails the HMAC comparison and a replay with the same nonce fails the
  uniqueness insert. v1 signatures are rejected outright: no executable client-side signer
  ships in the template or any derived app. Requests are authenticated through
  `X-API-Version: 2` alongside the existing signature headers - existing HMAC clients
  written against the v1 payload (without the nonce, without the version header) must move
  to v2; the API authentication guide, the profile key screen and the CORS allow-list now
  teach and admit the v2 protocol. Nonces are restricted to letters, digits and hyphens
  (16-128 characters) so a crafted value cannot shift the payload's newline field
  boundaries, and the version header is parsed strictly.
- Concurrent password resets can no longer consume the same reset token twice. The
  consuming UPDATE re-asserts the token (`WHERE id AND resetToken = tokenHash`) and checks
  the claimed row, so the second racer in a SELECT-to-UPDATE race loses and receives the
  same bare response as an invalid token - the race never reveals which request won. A
  failure after the claim (session revocation, commit) rolls the whole transaction back
  and reports failure at error level, never a rolled-back "success".
- New `test:security-fixes` gate step locks both fixes in with their cache classification:
  genuinely concurrent resets with a negative control against the pre-fix id-only
  predicate, a post-claim failure injection, replay/reuse/v1/boundary-nonce assertions.

### Fixed

- The smokestack runner (`scripts/smokestack.ts`, `scripts/lib/smokestack/` and
  `smokestack.json`) no longer ships to derived applications; the template keeps it with the
  lock that wires it. An app's `smoke:qc` stays `bun scripts/smoke.ts --mode qc`, the gate it
  always had.
- The two gate commands are a sanctioned template/app difference in one shared table
  (`scripts/lib/gate-scripts.ts`): scaffold setup rewrites them into a new app before its
  missing-file pruning runs (which would otherwise delete the gate task outright), and the drift
  checker normalizes both forms for comparison. Anything else found in those two script tasks
  remains real drift.
- `check:drift` runs again in a derived app. Its shared-core governance import resolved from the
  app's own (never-shipped) copy; it now loads the manifest from the template tree it is
  checking against, and only where that tree has shared-core.

## [3.47.5] - 2026-10-19

Patch release, the first cut since the shared gate tooling moved to its own smokestack repository.
The quality gate now runs through the delivered runner under a lock naming every shared file
(v0.5.7, 80 files in 10 groups), authentication tightens in several places the audit trail had
flagged, published dependency advisories are resolved, and the project site gets its own identity.

### Security

- `brace-expansion` moves to 5.0.12 for its three published advisories, and `source-map-js`,
  `fast-copy` and `smol-toml` resolve past theirs.
- An API key can no longer manage API keys or borrow the SYSOP workspace bypass.
- A pinned webhook certificate is verified against its hostname before delivery.
- Signing out revokes only that sign-in's access token, and each sign-in keeps its own refresh
  token family, so one compromised session cannot end the account's other sessions by accident of
  ordering.
- The release carries two database migrations. `past_ares` moves refresh tokens into their own
  `refresh_sessions` table and drops `users.refresh_token_hash`; `great_jack_flag` adds
  `token_blacklist.revokes_all`, so signing out of one browser revokes only that sign-in's token
  instead of all of the user's tokens. Existing refresh tokens do not survive the move: after
  upgrading, every signed-in session is signed out and each user signs in again.
- A stored OAuth client secret is no longer encrypted again on every partial settings update.

### Added

- A function-size ratchet runs beside the 300-line file limit, with a self-test that never writes
  the repository's own baseline.
- `initializeConfig` accepts an optional disposable config directory, which the tests use instead
  of reaching for the repository's own configuration.
- The site gains a where-Spernakit-does-not-fit section that stays readable on a phone, proper
  `og:image` dimensions, type and alt text, its own teal branding with labels readable at small
  size, section naming in the aidd and summon style with a family footer, and its own favicon and
  deployment path.
- Support and Privacy documents the site previously had no links for.

### Changed

- `smoke:qc` executes through the smokestack runner delivered under `smokestack.lock`, replacing
  the repository-owned gate code. Steps are cache-aware where their inputs allow it, rogue-folder
  guards stay uncacheable, bundle checks read build outputs as plain inputs, and `format:check`
  keeps its Prettier collector. The write-side scripts the delivery superseded are gone.
- CI raises the cold-gate timeout to 30 minutes, persists the smoke step cache under a
  commit-unique key, and names the timeout evidence provenance as local-host.
- The scaffold a new app starts from keeps its generated-copy ignores for `.aidd` documents,
  runtime and tmp directories, and its pre-commit hook stays synchronized with the template's.
- The lockfile carries one copy of the Radix primitives and of rolldown, and the frontend, backend
  and lint, format, type and dead-code tooling dependencies move to current versions. Bun is
  pinned at 1.4.3 and the CodeQL upload action is current.

### Fixed

- Onboarding completion and reset read back their own writes, and the reset email an
  administrator asks for is the one that sends.
- A relative `config-dir` override is refused instead of silently resolving against the working
  directory.
- Users and bug reports page with a stable order.
- Dev launches recover from a stale PID file, register their servers for `stop`, and the backend
  starts without `pino-pretty` installed; the bootstrap logger is replaced once configuration has
  loaded.
- Production sees the real client address through the loopback hop.
- The og-image no longer carries a watermark chunk from its generator.
- Each derived app gets its own license instead of the template's MIT, license resolution follows
  the workspace that declares a dependency, the app's own terms are stated not to govern the Bun
  runtime, and setup names the app's owner in the LICENSE.
- The drift checks leave the fleet guard files to `check:shared-core`, still fail a derived app
  missing its shared-core guard, treat `CONTEXT.md` as each app's own advisory glossary, stop
  reporting a checkout's line endings as drift, find the template from a git worktree, and judge
  explicit hook setup by what a runner actually executes.
- UUID route segments stay out of the document title, and route paths are read whatever Prettier's
  line breaks make of them.
- The cross-tab refresh lock is documented against `navigator.locks` rather than production
  behavior, and the site's privacy claim and Node requirement are corrected.

## [3.47.4] - 2026-09-28

Patch release. The notification bell shows only notifications, sign-out audit rows name the user
who signed out, the command palette builds its settings and profile entries from the same tab lists
the pages use, and the launcher waits for a slow backend instead of calling it a failure. The leak
guard gains a per-repository list of private names a public site may publish.

### Fixed

- The notification bell no longer fills with dashboard and file events. The WebSocket dispatcher
  now hands each channel handler the full message, and the bell acts only on messages of type
  `notification`.
- Sign-out audit rows are attributed to the user who signed out. The session is resolved before its
  tokens are revoked, where previously the row was written after revocation and carried no user.
- The command palette builds its settings entries from `settingsTabs` and its profile entries from
  `profileTabs`, so a derived app that swaps a tab no longer gets a palette entry for a route it
  removed and none for the one it added. The demo account buttons keep their labels on one line.
- `bun run start` waits up to 30 seconds for each server, tells a process that exited apart from
  one still starting, and reports the actual failure. A cold backend start that took longer than
  the old 10-second limit was killed and reported as a failed start.
- The fast `qc` subset that runs at commit time now says it ran 4 of the qc steps, so its success
  line no longer reads like a full `smoke:qc` pass.

### Changed

- The settings area's minimum role is one exported constant, `SETTINGS_AREA_MIN_ROLE`, read by the
  route guard and the command palette alike.
- The commit-time leak guard reads an optional, tracked `.githooks/leak-guard-publishes` listing
  private names this repository is cleared to publish. The list is read from the staged index, an
  entry must match a private pattern in full, it never exempts the secret-format or home-path
  checks, and each use is announced. The template lists no names, so its behavior is unchanged.

## [3.47.3] - 2026-09-26

Patch release. The commit-time leak guard reads its private pattern file from the Windows
user-level setting when the environment does not carry it, and it now stops a commit when a
configured pattern file is missing or unreadable instead of passing with a warning. Dependencies
move to current versions and the formatting configuration converges with the fleet standard.

### Fixed

- The leak guard resolves `LEAK_GUARD_PATTERNS` from `HKCU\Environment` when the variable is not
  set, before falling back to `~/.config/leak-guard/patterns`. A process started from a parent that
  predates the user-level variable never inherits it, and such a session previously committed with
  the private tier silently off. The seeder resolves the path the same way, so it cannot seed a
  second file at the default location.
- A configured private pattern file that is missing or unreadable now stops the commit. Readability
  is judged by grep's exit status on the actual read, because a permission check can report a file
  readable when Windows access control denies the open. `LEAK_GUARD_ALLOW_NO_PRIVATE=1` lets a
  single commit through deliberately. A machine with no pattern file configured at all still warns
  and runs the generic checks, so a freshly scaffolded project can make its first commit.
- The hit message no longer suggests `git commit --no-verify`; a confirmed false positive is the
  user's call.
- The scaffold copies of `leak-guard.sh` and `leak-guard-setup.sh` match the root copies again.

### Changed

- Production and development dependencies move to current versions: `drizzle-orm` 0.45.3,
  `drizzle-kit` 0.31.11, `lru-cache` 11.5.3, `@tanstack/react-query` 5.104.0, `lucide-react`
  1.48.0, `@types/node` 26.6.3, `vite` 8.3.1, `eslint` 10.11.0, `eslint-plugin-jsdoc` 64.5.4,
  `eslint-plugin-perfectionist` 5.12.1, `knip` 6.38.0, `puppeteer` 25.12.0, `typescript-eslint`
  8.70.1, and `prettier` 3.9.9, with the lockfile and license notices updated to match.
  `eslint` 10.11.0 matches aidd again.
- The GitHub Actions workflows use `actions/deploy-pages` 5.0.1 and the current
  `github/codeql-action/upload-sarif`.
- Line endings, indentation, width, and trailing commas agree across `.editorconfig`,
  `.prettierrc`, and `.gitattributes`. The `*.ps1`/`*.psm1`/`*.psd1` CRLF exception, which
  contradicted the LF settings and was never in effect, is removed, five duplicated
  `.gitattributes` rules are dropped, and `*.svg` is treated as text so it diffs. Formatting output
  is unchanged.

## [3.47.2] - 2026-09-17

Patch release. Authentication no longer accepts MFA challenge tokens from query strings. Binary
uploads and structured logs fail closed when content cannot be safely recognized or redacted.
Widget sizing moves out of the page layer, the crawler samples equivalent routes instead of
walking one per record, and dependencies move to current versions.

### Fixed

- MFA challenge tokens are accepted only from router state or a one-time URL fragment. Consumed
  fragments are replaced before the verification form renders, and query-string tokens are
  ignored.
- Image and PDF uploads require a recognized file signature before storage. Arbitrary or
  undersized binary bodies are rejected while valid text formats and known MIME mismatch handling
  remain unchanged.
- Structured logging recursively redacts configured secret values from messages, format
  arguments, arrays, objects, errors, stacks, and causes across bootstrap, stdout, stderr, and
  rotated-file output. Escaped, encoded, bearer-token, and assignment-shaped values are also
  covered.
- Child-process output redaction also covers configured encryption keys. The key pattern the
  scrubber matches on now includes `encryption_key` and `encryptionKey` alongside the existing
  password, secret, token, credential, and private-key forms.
- Route discovery visits one example of each route shape rather than every record behind it.
  Identifier path segments, id-valued and date-valued query parameters, and paging parameters are
  folded together, so a list of a hundred records contributes one crawl target instead of a
  hundred.
- Button matching compares the first fifty characters, which is what discovery records, so a
  button whose label is longer than that is still found after the DOM changes. The recorded index
  is preferred while it still identifies the same button.
- A page that keeps unmounting the button under test stops after eight reloads and reports an
  interaction error, instead of reloading until the crawl times out.

### Changed

- Widget sizing constants and validators live in `frontend/src/lib/widgetSize.ts` rather than in
  the dashboards page directory, so the shared dashboard layout hook no longer imports from a
  page. Sizing behavior is unchanged. `check:feature-integration` rejects a shared component,
  hook, library, or store that imports page-owned code.
- Manual `useCallback` wrappers are removed from the tab layout, the container-width hook, the
  data viewer table, and the ERD panel, leaving memoization to the React compiler. Ref and
  observer cleanup is kept as it was. `check:feature-integration` enforces the compiler contract
  across frontend source.
- Production and development dependencies move to current versions: `nodemailer` 10.0.10,
  `@tanstack/react-query` 5.103.1, `@tanstack/react-virtual` 3.14.13, `lucide-react` 1.47.0,
  `react-router` 8.4.0, `tailwind-merge` 3.7.0, `web-vitals` 6.2.2, `eslint-plugin-jsdoc` 64.5.2,
  `eslint-plugin-perfectionist` 5.11.1, `eslint-plugin-react-refresh` 0.5.7, `knip` 6.36.0,
  `prettier` 3.9.7, and `puppeteer` 25.11.0, with the lockfile and license notices updated to
  match.

## [3.47.1] - 2026-09-14

Patch release. Authentication rejects weak passwords and revokes compromised refresh sessions.
Secret handling, date preferences, static delivery verification, and quality gates receive fixes.

### Fixed

- Refresh-token reuse and ambiguous concurrent rotation revoke the user's sessions, clear auth
  cookies, and return a non-retryable refusal. Cookie security follows validated configuration.
- Registration, password resets, and password changes reject common and application-derived
  passwords using the zxcvbn estimator.
- Configuration and split-secret files receive owner-only permissions. Containers accept a refused
  permission repair only inside a verified `/app/config` mount; smoke runs secure the host copy
  before mounting it. Operators must secure their own mounted config directory on the host.
- Child-process output redacts secrets across output chunks, multiline values, escaped values,
  bearer tokens, and assignments before writing logs. Detached supervisors let both log streams
  drain before exiting, so Linux does not lose the scrubber's retained tail.
- Audit lifecycle handling preserves request exclusions, response details, and actor attribution.
- Date and time formatting respects the selected date order, seconds, clock format, and timezone,
  including shared dashboard timestamps.
- nginx supplies COOP and CORP headers on static responses and refuses source-map requests.
  Delivery checks verify status, content type, cache policy, security headers, and actual
  compression savings for HTML, JavaScript, and CSS.
- Vendored shadcn/ui material has its MIT license and attribution included in generated notices.

### Changed

- Field-encryption rotation rewrites encrypted settings, OAuth tokens, MFA data, and API-key
  secrets in one transaction. An optional previous key keeps existing ciphertext readable during
  maintenance; the documented procedure removes it after rotation and validation.
- QC cache status loads the cache once and shares file hashes across checks. Fast QC stops at
  the first failure; full QC continues collecting independent failures. Prettier uses a persistent
  cache, and the tracked-metadata format gate compares exact files through Prettier's API instead
  of relying on platform-dependent ignore discovery. Regression checks cover the changed security,
  delivery, and cache behavior.
- Added exact pins for `@zxcvbn-ts/core` 4.2.0 and `@zxcvbn-ts/language-common` 4.1.3, with
  matching lockfile and license notices.

## [3.47.0] - 2026-09-11

Minor release. Derived applications now detect quality checks missing from an overridden smoke
runbook. The fleet testing fixes cover authorization ordering, workspace errors, form state,
keyboard focus, validation messages, metrics, and health reporting.

### Added

- `check:smoke-steps` compares each application's smoke commands with its declared template
  version, including overridden runbooks. It reports missing template steps and commands with no
  package script. The check runs without caching so fetching a previously missing template tag
  makes the comparison take effect immediately.

### Fixed

- Every authorization guard runs before body validation, including workspace membership and role
  checks. Requests that should be refused no longer receive schema details first.
- Workspace listings return 404 for an unknown workspace, and adding a member returns 404 for an
  unknown user. Unauthorized callers continue to receive the same refusal regardless of existence.
- Editing a workspace preserves typed names. Dialog forms remain mounted while a submission is
  pending, and closing a dialog opened from a table row returns focus to that row's menu button.
- Rejected URL filters leave the page usable with an error message and are not retried.
- Username validation agrees between the browser and API. Password rechecks identify the current
  password as the one refused, and union validation names the accepted values without echoing input.
- Authentication settings display the pre-boot rate-limit kill-switch alongside the editable
  setting. Tables display their actual page size, and onboarding links to the password form's page.
- Dashboard history spans the requested interval. Memory health checks use the process's available
  memory limit and configured thresholds.
- The create-user dialog has a complete description. The stylesheet no longer opts into
  cross-document view transitions.
- The Vite proxy connects to the address family the backend binds instead of relying on localhost.
- Documentation checks reject links to gitignored files, which are unavailable in a fresh clone.
- Error-log verification waits for the logging transport to flush and the probe to finish within
  its existing timeout, fixing failures on a cold dependency cache.
- The current-password regression check provisions its own temporary MFA keys, so it exercises
  password rejection in a fresh checkout as well as on a configured workstation.
- Container license inventories record package names and licenses without pinning live Alpine
  package versions. Each built image retains and verifies its exact installed-version inventory.

### Changed

- Updated React and React DOM to 19.3.0, Vite to 8.3.0, lucide-react to 1.45.0, nodemailer to
  10.0.6, the React type packages to 19.3.0, and eslint-plugin-jsdoc to 64.3.9. The lockfile and
  generated license notices follow those versions.
- Regenerated frontend size budgets from the React 19.3 production build. A controlled comparison
  with the prior React runtime measured 29,324 additional JavaScript bytes, 7,161 additional
  first-load Brotli bytes, and 7,899 additional first-load JavaScript gzip bytes. The critical-path
  budget retains its 2 KB allowance; React preload and import-waterfall checks remain enforced.

## [3.46.0] - 2026-09-09

Minor release. A release screenshot capture becomes evidence rather than a folder of images: the
production build identifies the source it came from and the bytes it emitted, the crawl records what
it actually visited, and the pre-push guard verifies that chain against the tagged tree before a
version tag can be published. The rest of the release is the Bun 1.4.2 pin, a production image that
builds again, and the dependency refresh that came with it.

### Added

- A release capture now proves what it photographed. The production build writes
  `release-build.json` beside its assets, recording the commit and tree it was built from, whether
  that checkout was clean, and a SHA-256 for every emitted file. The crawl fetches each of those
  assets back from the running server and stops if a single byte differs from what was built, so a
  capture can no longer be taken against a stale bundle or a dev server that happens to be listening.
- `.screenshot-capture` carries the capture contract. It used to be a comment explaining that the
  repository captures screenshots; it is now the route list and the 2250x1309 viewport a full
  capture has to cover, and the crawl seeds itself from those routes rather than hoping the link
  graph reaches them. Repositories that do not capture still opt out by not having the file.
- Each capture keeps its own run. Images, the crawl report and the verdict land in
  `screenshots/v<version>/runs/<id>/`, and only a full attempt at the contract viewport with 404
  checking enabled writes `release-run.json` to name the authoritative run. A narrow diagnostic crawl
  can be taken at any time without displacing the capture a release depends on.
- `bun scripts/start.ts --preview` serves the built frontend through `vite preview` instead of the
  dev server, which is how `smoke:screenshots` now gets a production frontend to photograph.

### Changed

- The pre-push screenshot guard verifies the capture instead of counting PNG files. It reads the
  contract out of the tagged commit, requires the tag to match that commit's `package.json` version,
  and checks the recorded run end to end: a clean candidate matching the tag, a production build
  identity, the analyzer verdict, the crawl report digest, every contract route visited, and every
  listed image present with the recorded hash and the contract's pixel dimensions. A tagged tree with
  no `.screenshot-capture` still needs no capture. What is gone is the `--no-verify` escape hatch for
  a tag that should have carried one.
- `smoke:screenshots` builds and serves the production frontend before crawling, replacing the dev
  smoke run it used to be.
- The crawl analyzer fails on a missing or failed report rather than exiting zero, and takes
  `--report <path>` so a capture can be analyzed in place. Web Vitals from a dev build stay
  informational.
- A failed screenshot is recorded as a crawl error rather than a line of console output, and a
  sub-tab the crawler cannot select fails the run instead of being skipped.
- Bun is pinned to 1.4.2 across the root, backend and frontend manifests, with `engines.bun` at
  `>=1.4.2` and all three Dockerfile stages on the matching multi-architecture base image digest.
  1.4.1 is skipped because it shipped an Elysia build regression.
- nodemailer moves to 10.0.1. Version 10 rejects option values that are `undefined`, so the SMTP
  transport now always passes an auth object and includes the HTML and text bodies only when they are
  set. The rest of the runtime and tooling dependencies were refreshed with it and the generated
  license documents follow.

### Fixed

- The production image builds again. Three separate things stopped it. `minimumReleaseAge` in
  `bunfig.toml` applied to resolution rather than only to lockfile updates, so any environment
  without a package cache, which is exactly what a container and CI are, re-resolved the existing
  pins and failed on whichever ones had been published that week; the key is removed, since which
  versions enter the repository is decided when a pin is chosen and reviewed. The frontend builder
  stage never copied `scripts/lib/release-build.ts`, which the Vite release plugin imports, so the
  stage could not resolve it. And `licenses/base-image-packages.md` followed the new base image,
  where libexpat moved to 2.8.4-r0.
- Audit report filenames are validated against the UTC date. They are generated from UTC at runtime
  but were compared against the local date, so a machine ahead of UTC saw its own reports as
  future-dated. Headings and date fields still read local time.
- Every screenshot is now recorded against the route it came from. `/settings/database` and its
  three `?panel=` views all wrote `settings-database.png` and overwrote each other, so the archive
  kept one image for four routes; file names carry the query string now. The 404 page and the bug
  report dialog wrote their files straight to disk without registering them anywhere, and the
  sign-in page was walked through on the way to a session but never photographed. All three go
  through the same inventory the capture is checked against.
- Precompressed assets no longer fail the production asset check. A `.br` or `.gz` file cannot be
  verified by fetching its own path: the server answers with `Content-Encoding` set and every
  client decodes the body before it can be read, so the bytes that come back are the original file.
  They are compared on disk against the build attestation instead, and the file the server
  negotiates out of them is still fetched and compared.
- `check:image-licenses` no longer fails CI when Alpine ships a patch release. The packages the
  production stage adds on top of the pinned base image come from the live Alpine repository, which
  replaces old versions rather than keeping them, so the version column in
  `licenses/base-image-packages.md` went stale on its own and failed a tree nobody had touched.
  That file now lists package names and licenses only, and changes only when a package is added,
  removed or relicensed. Exact versions are written into each image at build time, in
  `/app/licenses/base-image-versions.txt`, and the check confirms that record matches the image's
  apk database.

## [3.45.0] - 2026-08-28

Minor release. It carries the findings the v3.44.3 fleet sweep produced across all ten derived
applications, plus three new capabilities that came out of them. The largest change is structural:
authorization now runs before body validation on every route, and a new gate proves that every route
which does not refuse an anonymous caller is on a list that says why.

### Added

- The audit log can be filtered by outcome. `GET /api/v1/audit` takes `outcome=failed` or
  `outcome=succeeded`, and every row carries the status the writer recorded and the username the
  request named. A rejected sign-in never authenticates, so those rows used to render as `System`
  and were indistinguishable from background activity; the viewer now shows the account that was
  attempted and the status as a badge beside the path. Both fields are reachable through field
  selection, so an operator can alert on a burst of failures.
- A dashboard share link can be revoked. `DELETE /api/v1/dashboards/:id/share` clears the token and
  its expiry, and `GET` on the same path reports whether a link is live and when it stops working.
  Revoke deliberately ignores the `sharingEnabled` setting, because turning sharing off must not
  strand links that were issued while it was on. The Share dialog shows the current state and offers
  Revoke or Create new link.
- A bug report can name the report that supersedes it. `PUT /api/v1/bugs/:id/superseded-by` sets the
  link and `null` clears it, open to the reporter as well as to an administrator. Self-links, cycles
  of any length, and successors naming no report are refused before anything is written, and the
  link never touches either report's text or status. The default inbox leaves superseded reports out
  of its rows and its total, and takes `includeSuperseded=true` to bring them back.
- `test:public-route-surface` joins `smoke:qc`. It boots the application, enumerates every route
  Elysia registered, and sends each one an anonymous request. Anything that answers has to appear in
  `scripts/lib/public-routes.ts` with a written reason. Authorization travels as a route option, so a
  route ships open by leaving `requireAuth` off and nothing looks wrong in the file; three route
  modules hold guarded and unguarded handlers side by side, which is why this asks the application
  rather than reading the source. The list is checked in both directions, so an entry naming a route
  that no longer exists, or one whose route is guarded now, fails rather than sitting there as an
  exemption nobody is using.

### Security

- Authorization runs before body validation. Elysia validates a request body against the route schema
  before it calls `beforeHandle`, so guards living there ran too late: an anonymous caller who posted
  a malformed body to a protected route was answered 400 with the field names and constraints of a
  route they were never allowed to reach, and every rejected request had its body parsed and checked
  before anyone asked who sent it. The guards now run at the transform stage. They travel as
  `requireAuth`, `requireRole` and `requireSelectedWorkspace` route options carried by macros on the
  plugins every route file already uses, so a route added later gets the ordering by writing the
  option rather than by remembering a lifecycle rule. The shared-dashboard rate limiter moved with
  them for the same reason. Converting the routes also fixed a latent bug: the old composite form
  built a throwaway context object, so the role `requireRoleFresh` read back from the database never
  reached the handler.
- The workspace guards answer 404 for a workspace that is not there. A soft delete leaves the
  membership rows behind and the membership queries do not join workspaces, so a member of a deleted
  workspace passed every check: the member roster answered 200 with the full list, and adding and
  removing members still succeeded. The existence check now runs last in each guard, so a caller who
  was going to be refused hears 403 for a real workspace and for an absent one and the status cannot
  be used to learn which ids exist.
- `config/example.json` no longer excludes localhost from the audit log. It shipped
  `audit.ipWhitelist` as `["127.0.0.1", "::1"]`, which is exactly the state the audit plugin's own
  comment says must never happen, so a fresh clone started with no audit trail for anything reaching
  it locally. The list is empty now, and `check:config` fails on any loopback entry, matching the
  whole `127.0.0.0/8` range, the `::ffff:` mapped form and the name `localhost`. An address an
  operator lists in `config/<slug>.json` is still honoured.

### Changed

- The workspace header has one owner and one answer. A caller who left `X-Workspace-ID` off was told
  different things by different routes, in two spellings of the header name, neither matching what
  the CORS allow-list publishes or the client sends. `backend/src/guards/workspaceHeader.ts` now owns
  the header name, the missing-header message, a distinct message for a header that could not be
  read, and the not-found answer. The scope rule is now plain: a listing follows the header whoever
  sent it, and only a request naming no workspace gets the cross-workspace view. Previously the scope
  was decided by re-reading the caller's role, so a SYSOP who named a workspace had that id discarded
  and was answered with every workspace instead of the one they asked for.
- A 404 is treated as an answer rather than a failure. `queryClient.ts` decides that in one predicate
  that both the retry rule and the throw rule consult, so a page can render its own not-found state
  instead of waiting through three retries and then handing an unnamed failure to the error boundary.
  A page added later inherits this without opting in; everything else still throws.
- The multipart transport ceiling now sits above `storage.maxFileSize`. Both shipped at 10 MB, so a
  file at exactly the file limit exceeded the transport limit once the multipart envelope was added,
  and Bun answers that with an empty 413 rather than the message the route would have given.

### Fixed

- An interrupted view transition no longer raises an unhandled rejection. The template opts every
  navigation into a cross-document transition, and navigating again inside the 220ms animation skips
  the running one, which rejects its promises with an `AbortError` that nothing held. Clicking twice
  on any page produced a console rejection, and a crawler navigating faster than the animation
  produced one on every page. `frontend/src/lib/viewTransitions.ts` holds those promises and absorbs
  only an `AbortError`, so a transition that failed for another reason is still reported. The CSS is
  untouched: same rule, same timing, same reduced-motion path.
- A bug report that is empty once trimmed is refused. The route checked `minLength` against the
  description exactly as it arrived and the service trimmed it afterwards, so a description of
  nothing but spaces was stored as a row titled `(untitled)` with an empty body, which could then
  never be corrected or removed. The route trims in a transform hook now, so the value the schema is
  asked about is the value that gets stored, and a padded email address is accepted rather than
  refused for padding that would have been removed anyway.
- `GET /api/v1/bugs` answers. The listing registered its path with a trailing slash beside the POST's
  empty string, which puts two nodes in the router and resolved a GET of either URL to the node the
  POST created, so both spellings returned 404.
- Opening a dashboard that no longer exists shows the not-found state. It previously showed a
  skeleton for about seven seconds and then a failure that named nothing. The same was true of a
  shared dashboard whose link had expired.
- The onboarding checklist reports the sysop password change instead of affirming it. Its first step
  was hard-coded complete and signing in was what made it true, so the checklist claimed a password
  change nobody had performed, on the one account whose default password is published in the
  project's own documentation. Signing in and changing the password are now separate steps, and the
  second reads the seeded SYSOP row so it closes only when the account's holder actually changes it.
- Application errors reach `logs/<name>.error.log`. That file is the spawned server's stderr, but the
  logger sent every level to stdout, so it could only ever hold crashes and interpreter warnings, and
  every tool that read it to judge a startup was reading a file that could not hold an application
  error. Errors are copied to stderr rather than moved, so the main log still carries every level.
  Transport targets are resolved to absolute paths, which fixes a logger loaded from outside
  `backend/` dying with "unable to determine transport target for pino-pretty".
- A binary upload is no longer rejected as a long text line. The line-length check ran over every
  buffered upload before the switch that chose a text-format validator, so a binary body with no
  newline in it was refused with "Line 1 exceeds maximum length of 10000 characters". It now runs
  only for a MIME type that has a content validator.
- A fractional `page` or `limit` is refused. Every paginated route declared them as `t.Numeric` with
  no integer constraint, so `?page=1.5` became a fractional SQL `LIMIT`/`OFFSET`: a driver error on
  some backends and a silently misaligned 200 on others. Both parameters now come from
  `backend/src/schemas/pagination.ts` and are declared on `t.Integer`. A value outside its range also
  reported a validation failure naming a property that exists on no schema; the message names the
  parameter the caller actually sent. Reported by nine of the ten derived applications during the
  v3.44.3 sweep.

## [3.44.3] - 2026-08-27

Patch release. Removes a branch of the drift normalizer that could no longer be reached. No
behavior changes for a generated application.

### Removed

- `normalizeBranding` no longer special-cases `backend/src/test/health.test.ts`. The branch masked
  the application slug in a `.toBe()` assertion so drift detection would not report it, but v3.28.2
  deleted the file. The path is absent from `scripts/template-manifest.json`, so drift never asks
  about it, nothing else under `scripts/` references it, and no application in the fleet still
  carries the file.

## [3.44.2] - 2026-08-27

Patch release. A generated application now records its own critical-path budget instead of
inheriting the template's, and the slack a regenerated budget writes is a fixed byte allowance
rather than a share of the measurement.

### Changed

- `scripts/init.ts` builds the frontend and regenerates `scripts/critical-path-budget.json` from
  that build before the initial commit. The budget file is application-owned generated state, so a
  new application copied the template's numbers and then never replaced them. The template's
  recorded gzip ceiling sat about a kilobyte above the template's own measurement, which left every
  derived application roughly a kilobyte of room to grow before a gate it never set for itself went
  red. Initialization now costs one extra frontend build and buys a ceiling measured from the
  application it grades.
- A regenerated critical-path budget adds a flat 2 KB churn pad to each limit instead of ten
  percent. The pad exists so hash and chunk churn between two builds of the same source does not
  flap the gate, and churn is a byte-count phenomenon: two builds of one unchanged tree measured
  four bytes apart as content hashes reshuffled inside the import graph. A percentage instead scales
  with the shared framework runtime, which is the part that does not churn, so ten percent of a
  170 KB critical path granted about 17 KB of slack for a job that needs a few hundred bytes. A
  ceiling carrying that much room stops ratcheting. The separate total-bundle budget keeps its
  percentage, because total build size does scale with the application.
- The template's own critical-path budget is regenerated under the new rule. The brotli ceiling
  drops from 183620 to 169721 bytes. The JavaScript gzip ceiling moves the other way, from 174080 to
  174948, because the old number was a hand-set 170 KiB ratchet rather than something measured.

### Upgrade notes

- An application upgrading to this release keeps whatever budget numbers it already has; nothing
  rewrites them. To adopt a measured ceiling, run `bun scripts/check-critical-path.ts --update-budget`
  after taking this version. Running it before the upgrade applies the old ten percent and writes a
  ceiling roughly 17 KB looser than the new rule intends.

## [3.44.1] - 2026-08-27

Patch release. Two fixes carried back from the fleet dance, where they were found in a derived
application and traced to files the template owns. A rejected request no longer writes the payload it
refused into the debug log, and a freshly generated application now gets its own ports throughout the
production compose file instead of inheriting the template's.

### Fixed

- A generated application's `docker-compose.production.yml` carries its own ports in every
  position. Three port references were left at the template's values: the `FRONTEND_PORT` and
  `BACKEND_PORT` defaults written inside the interpolated `${VAR:-NNNN}` syntax, and the two
  header comments that document what each variable falls back to. A new application therefore
  inherited 3330 and 3331 as its production compose defaults. Six of the ten applications in the
  fleet still advertise the template's ports in that header and four had them corrected by hand.
- `check:drift` reports a stale port in those header comments instead of reading agreement where
  there was none. The branding normalizer had no pattern for a port written as prose rather than
  after a separator, so an application that never updated the header normalized to the same literal
  the template does and compared equal. Both sides now normalize to a placeholder, and a header left
  at the template's ports is reported as drift.

### Security

- The debug log of a validation failure no longer contains the payload the caller submitted. v3.44.0
  stopped the rejection response from echoing it, but the same Elysia-built message was still written
  to the debug log, so a rejected `/auth/login` recorded the plaintext password it had just refused.
  Both sinks now share one description that names the failing property and what the schema wanted,
  and nothing that was sent. pino's `redact` cannot cover this on its own: it matches object paths,
  and the password was inside a message string.

## [3.44.0] - 2026-08-26

Minor release. Part B of the fleet dance tested all ten derived applications and clustered what
the testers found; eighteen of those clusters traced to files the template owns and every
application carries byte-identical, so they are fixed once here. Alongside them, the log cleaner
stopped deleting files it does not write, and the workspace guard gained a way to be asked a
question rather than made to answer one.

### Added

- `hasWorkspaceRole(userId, workspaceId, minimumRole)` in
  `backend/src/guards/workspaceAccess.ts` answers whether a user holds at least a workspace role,
  and is now the one place that decides what holding the role means. It takes no guard context,
  writes no status, and constructs no response body. `requireWorkspaceRole` is expressed in terms
  of it and contributes only the rejection, so a capability check and a rejection cannot answer
  the same question differently. Callers that reported a capability had been invoking the guard
  against a throwaway `{ set: {} }` context and testing the result for undefined, which built and
  discarded an ErrorResponse on every read and would have become a real side effect the moment the
  guard gained logging, auditing, lockout or throwing behaviour. `test:workspace-role-predicate`
  holds the decision matrix, guard and predicate agreement on every case, the absence of a side
  effect, and the absence of any remaining guard-as-predicate call site under `backend/src`.

### Fixed

- `/auth/login` no longer returns the caller's plaintext password. Elysia puts the whole
  submitted payload in the validation error message and the development-mode handler returned it
  verbatim, so a rejected login answered with the password it had just refused. The message now
  names the failing property and what the schema wanted, and nothing that was sent.
- A successful login writes an audit row with the user on it. The row was written before the
  request had resolved a user, so every login was recorded with no actor.
- Audit search matches the actor again, through a subquery rather than a join, because the
  companion count query selects from `auditLogs` alone. Searching for a person had returned
  nothing with that person's rows on screen.
- The default workspace can no longer be deleted. Deleting it left the application with no
  workspace to fall back to, no way to make another default, and every new user assigned to a
  workspace that no longer existed. The refusal carries a new `RESOURCE_PROTECTED` code.
- An `X-Workspace-ID` header that cannot be read is answered as invalid rather than missing. Null
  meant "no workspace selected", so a SYSOP sending a malformed id silently got the
  cross-workspace view and `abc` was answered with "Missing X-Workspace-ID header".
- `PUT /users/settings` accepts `itemsPerPage`, and the paginated tables read it. The preference
  was stored, synced and editable with no consumer: the update schema stripped it on the way in
  and every paginated surface hardcoded 20.
- The seeded system overview widget stays inside its grid cell. It shipped with no width and
  overflowed the grid on first load.
- The bug report dialog keeps its submit button on screen at common viewport heights and keeps its
  draft between opens.
- Bug triage descriptions are readable without selecting the text, through a detail dialog rather
  than a single clipped cell.
- A route above the visitor's role explains itself instead of redirecting to the dashboard with no
  explanation.
- Dashboard resize clamping works in both directions. Narrowing the window wrote
  react-grid-layout's display clamp back into the dashboard's own state, so widening re-rendered
  the collapsed layout.
- A rejected file upload says why. The server 400 is the one status `showErrorToast` leaves to the
  caller, and that mutation had no `onError`, so the upload failed silently.
- The workspace member picker has a label. Its `Label` pointed at an id nothing rendered, leaving
  the control unnamed.
- The data table row summary wraps onto its own line at phone width rather than truncating. At
  390px it had 73px for 112px of text and rendered "Showing...".
- Sub-route titles come from the tab strips rather than the URL segment, so `/profile/api-keys`
  announces itself as "API Keys" and `/settings/bugs` as "Bug Reports". The strips moved to
  data-only `settingsTabs.ts` and `profileTabs.ts`, read by `useRouteAnnouncement.ts`.
- Analytics counts pluralise. Three places rendered "1 events" and "Broadcast sent to 1 users".
- The files list shows a file type rather than a MIME subtype, so `text/plain` no longer reads
  "plain".
- `clear-logs.ts` removes only the logs this repository writes. It had removed every `*.log` and
  `*.pid` under `logs/`, and both `smoke:reset` and `smoke:screenshots` run it as an early step,
  so an operator who redirected a gate transcript into `logs/` lost it mid-run: on Windows the
  writer keeps its handle on the unlinked file, so the redirect goes on succeeding while the
  transcript becomes unrecoverable. It now removes the backend and frontend `.log`, `.error.log`
  and `.pid` files with their rotated and generation-suffixed forms, plus every `logs/` target
  named by a `logFile` in `scripts/smoke.json`, and names what it kept on the way out. An
  unparseable runbook clears the runtime files and keeps the rest. `test:clear-logs` fails against
  the previous version.

## [3.43.3] - 2026-08-26

Patch release. A fleet dance swept ten derived applications and routed four template defects
here rather than into per-app remediation. Alongside them, the resident-record guard stopped
condemning findings an application wrote itself.

### Fixed

- `check:template-features` failed on any resident feature directory named
  `remediation-<date>-<slug>` or `audit-<slug>-<digits>-<slug>`, at every template version and
  with no exemption for application ownership. The name is not evidence of origin: an application
  is entitled to author its own process record under it, and aidd's pipelines mint exactly that
  name. The guard now judges provenance instead. A record is a leak when the template corpus
  carries the same directory, or when the application's copy carries `spernakit_version`, which
  only an upstream record has. Either signal is sufficient, so the check still works with no
  template checkout resolvable. The cost of the old rule was measurable: the UI planner stopped
  filing findings on derived applications altogether rather than disguise one under a slug that
  misdescribed it, and a record written under the condemned name surfaced two phases later as a
  whole-application sync failure with that application's real drift hidden underneath it.
- `GET /settings/email/status` and `GET /settings/smtp/config` served `private, max-age=3600`
  with nothing busting the cache on write. After a successful save the badge kept reading
  "Not configured" and the Send Test Email card stayed disabled for up to an hour, while the
  values themselves had saved correctly. Mutable settings reads are now `NO_CACHE`.
- `widgetSchema` bounded dashboard widget width at 12 columns but left height, column and row
  open-ended, and `widgetSize.ts` documented the missing height ceiling as deliberate. A height
  of 9999 saved cleanly and rendered a 799,920px dashboard with no way back. All three now carry
  the grid's own bounds, and the client mirrors them in the Add Widget dialog, on the resize
  handles through `maxH`, and on the shared read-only surface.
- `formatTimestamp` subtracted in one direction only, so a future instant produced a negative
  `diffMins`, satisfied the `< 1` branch and rendered "now". The share dialog read "This link
  stops working on now." It now formats the magnitude and hands the direction to `Intl`, giving
  "in 3 days" alongside "3 days ago" and keeping the seven-day fallthrough to an absolute date
  in both directions.
- The bug report dialog's fields are not inside a `<form>` and Submit is an `onClick`, so
  `type="email"` never ran native validation. A mistyped address reached the API, came back as a
  400 naming no field, and the catch reported it as worth retrying. The dialog now asks the input
  for its own verdict before submitting, and a 400 reports what the server said instead of
  suggesting a retry that cannot succeed.

### Changed

- `scripts/sync-shared-core.ts` and its `scripts/lib/shared-core/` helpers were split to fit the
  300-line cap. Behavior is unchanged.
- The shared-core sync no longer documents itself by pointing at a design note in a sibling
  repository. `scripts/sync-shared-core.ts`, `scripts/lib/shared-core/`, and
  `docs/reference/gate-conventions.md` now carry the ownership and safety contract in their own
  text, so a repository that carries these files can be read on its own.
- Doc comments in `scripts/lib/docs/waivers.ts` now describe the waiver forms that gate actually
  carries.
- `licenses/base-image-packages.md` was regenerated against a fresh build. Alpine moved
  `libcrypto3` and `libssl3` to 3.5.8-r0, so the runtime image now ships those versions.

## [3.43.2] - 2026-08-22

Patch release. One comment in the 3.43.1 payload is wrong, in the function that exists to
explain why it would be.

### Fixed

- The comment above the `SOURCE-OFFER.md` project-name fill in
  `scripts/lib/setup/license-materials.ts` named the line of code beneath it instead of naming
  `$&`. The edit that authored 3.43.1 passed that comment text to `String.replace` as a
  string, so the `$&` inside it addressed the match and pasted the commented-on line into its
  own explanation — the exact defect the comment describes, and the exact reason the code beneath
  it uses a replacer function. Comment text only; the substitution itself was already correct and
  is unchanged.

## [3.43.1] - 2026-08-22

Patch release. A pilot upgrade of a one-day-old derived app measured 3.43.0 against a real target
and found one new script that cannot work outside the template, plus a set of long-standing gaps in
what the initializer brands. Nothing here changes template behavior; it changes what a derived app
receives.

### Fixed

- `scripts/test-secrets-file.ts` resolved `config/spernakit.secrets.json.example` by name. The file
  is classified `pure`, so every derived app would have taken the hardcode verbatim: one without a
  `spernakit`-named example exits 1, and one that still carries the template's copy passes while
  validating the wrong file. It now resolves the slug through `getAppSlug(loadDefaults())`, the same
  way `configSecretsFile.ts` and `scripts/check-secrets-shape.ts` already did.
- `bun run setup` left a new application's README titled `# <slug>.43.0`. The title, baseline, and
  overview patterns matched a literal `Spernakit v3`, but `check-version-refs.ts` stamps the current
  release into all three sites, so each substitution consumed the prefix and left the digits behind.
  The patterns now match the stamped version and keep working across bumps.
- `backend/README.md` and `frontend/README.md` were never branded. Both are in the branded manifest
  and both shipped to every derived app still titled "Spernakit v3".
- The SEO `<meta name="description">` in `frontend/index.html` kept its `Spernakit v3 - ` prefix. The
  bare description string is a substring of the prefixed one and sorts first under the lint rule that
  orders these keys, so it consumed the tail and left the prefixed pattern nothing to match. Every
  description pattern is now anchored to its attribute or JSON key, which makes the pass
  order-independent rather than order-lucky.
- `docker-compose.test.yml` kept a service key of `spernakit` in derived applications. The overlay is
  applied as `-f docker-compose.yml -f docker-compose.test.yml`, so the mismatched key declared a
  second service instead of overlaying the application's volumes, and `smoke:docker-local` wrote to
  the development `data/` directory it exists to protect. It is now rebranded with the same
  substitution the base and production compose files use.
- `setup` renames `config/spernakit.secrets.json.example` to `config/<slug>.secrets.json.example`.
  Every consumer resolves the example by the application's slug, so the template-named copy was a
  file no gate reads sitting beside a name every gate looks for and does not find.
- The `.templateoverrides` seed claimed `KEEP` for branding the initializer never performed, and
  omitted the deletions it does perform. It now states only what init did.
- `setup` no longer regenerates `licenses/SOURCE-OFFER.md` when the offer and its template are
  both present. It decided by the template's absence, so any state where the two coexist — a run
  interrupted between writing the offer and deleting the template, or a template upgrade that
  re-adds the template file to a project whose offer is filled in — overwrote the owner's legal
  entity and contact address on the next `reset`. An existing offer is now checked first.
- Configured branding values are encoded for the context they land in. `appName` and
  `appDescription` are operator input and were interpolated raw into `frontend/index.html`, so a
  value containing `"` produced malformed metadata and one containing `$&` addressed the regex match
  instead of appearing in the output. HTML contexts are entity-escaped, the JSON-LD values are
  encoded as JSON string literals with `<` written as `\u003C` — the block is a raw-text element,
  so a value containing `</script>` would close it before any JSON parser saw the document — and
  `updateFile` and the `SOURCE-OFFER.md` project-name substitution both insert through a replacer
  function so no configured value can carry a substitution pattern.

### Changed

- `bunfig.toml`'s `minimumReleaseAge` comment states the constraint it actually imposes. The gate
  refuses a pin younger than seven days even when that version is already recorded in `bun.lock`, so
  a fresh dependency bump is uninstallable and `bun install --frozen-lockfile` fails until it clears
  the window. The previous wording described only the long-published case.
- The blueprint's runtime floor reads Bun 1.4.0. `.aidd/features/project-scaffolding/feature.json`
  and `.aidd/project-structure.md` still said 1.3.14 after the 3.43.0 runtime bump.
- `updateLicenseFiles` moved to `scripts/lib/setup/license-materials.ts`. It writes compliance
  artifacts, not branding, and `file-updates.ts` had reached the 300-line ceiling.

## [3.43.0] - 2026-08-22

### Added

- Audit attribution for impersonated sessions. `audit_logs` gains a nullable, indexed
  `impersonated_by` column (FK to users, ON DELETE SET NULL); the audit plugin and every explicit
  `auditService.log()` caller (via the new `actorFields()` helper) record the operator behind a SYSOP
  impersonation session alongside the impersonated `userId`. `GET /api/v1/audit` returns
  `impersonatedBy` and `impersonatorUsername`, and `/settings/audit-logs` and the dashboard Recent
  activity card render them as a "via operator" suffix. A SQLite migration is included.
- `security.impersonationEnabled` (default `true`): a config kill-switch for
  `POST /users/:id/impersonate`. When `false` the route answers 403 for every caller, SYSOP included;
  `/users/impersonate/stop` stays available so an in-flight session can still be ended.
- Split-secrets file loader. `backend/src/config/configSecretsFile.ts` loads the optional, gitignored
  `config/{slug}.secrets.json` into a sealed namespace kept apart from the main config, with
  `getSecret` / `requireSecret` / `resolveSecretRef` accessors and a startup check that every
  non-empty `*Ref` config field points at a declared secret. `oauth.<provider>.clientSecretRef` is the
  first first-party consumer (a non-empty ref wins over the inline `clientSecret`). The template now
  tracks `config/spernakit.secrets.json.example`, so `check:secrets-shape` has a subject, and
  `test:secrets-file` covers the loader. STACK.md's "documented pattern, not a shipped implementation"
  caveat is gone.

### Changed

- Retention windows accept `0`, meaning never purge. Every `retention.*Days` key now has a schema
  minimum of 0 (was 1); `createRetentionCleanupTask` and the notifications, system-metrics, and
  soft-deleted-files cleanup tasks skip deletion and log `skipped: retention disabled (0 days)` for
  a zero window. The orphaned file-blob sweep still runs. Two keys are documented as narrower than
  their names: `healthCheckLogsDays` is not read by cleanup (health-check log retention comes from
  the Health settings, minimum 1 day) and web-vital rows keep a fixed 7-day window regardless of
  `systemMetricsDays`. `test:retention-zero` pins the keep-forever behaviour against a real database,
  and `test:impersonation-audit` pins impersonated attribution and the kill-switch.

- Bun 1.4.0 across every runtime pin: the Docker base image and its digest, the `packageManager`
  field in the root, backend and frontend manifests, `bunfig.toml`, the generated attribution
  files, and the documentation that names a version. `scripts/test-reset-packages.ts` takes a new
  stale-lockfile trigger: Bun 1.4.0 downgrades a workspace the lockfile names but that is missing
  from disk to a note, so the fixture adds an unlocked dependency instead of removing a workspace.

## [3.42.1] - 2026-08-16

### Fixed

- The default sort column on a server-sorted table no longer ignores clicks. TanStack cycles a
  column through ascending, descending, and unsorted, and `useUrlSorting` expresses unsorted by
  dropping `sortBy` and `sortDir` from the URL, from which it then re-derives the API's default. On
  the default column that derived state is the state the click was trying to leave, so nothing
  happened: the Timestamp header on `/settings/audit-logs` never responded, at any point, because
  descending is also where the page opens. `useDataTableConfig` now sets `enableSortingRemoval` to
  false whenever the caller owns the sort, which makes those headers a plain ascending/descending
  toggle. Client-sorted tables keep removal, since their unsorted state is the real insertion order
  of the rows they hold. `/notifications` had escaped this only because its Time column infers
  descending-first and so reached ascending before the cleared state.
- "No default dashboard" in a workspace's dashboard settings now clears the setting. Settings are
  stored as one JSON object and `PUT /workspaces/:id` replaces that object whole, so
  `useWorkspaceSettings` rebuilds it from the stored values before merging a tab's fields in.
  Omission was the only way the tab could say "cleared", and the rebuilt base put the old id
  straight back into the request. A tab now passes `null` to mean cleared, and `save` drops those
  keys on the way out; the fields the other two tabs own are untouched.
- Long foreign-key badges in the schema explorer wrap instead of widening the card. `Badge`
  defaults to `whitespace-nowrap shrink-0`, which is right for a chip holding one word and wrong
  for one naming another table and column, so `FK -> user_notification_preferences.notification_type`
  set the card's minimum width and the panel scrolled sideways on a phone.
- The edit dialog on the workspaces page stays open when the save fails. It closed as soon as Save
  Changes was clicked rather than when the update landed, so a rejected name, a lost connection or
  a 403 dismissed the form anyway and the error toast appeared over a page the user could no longer
  correct from. The close now runs on success, the way the create dialog beside it already did, and
  a failed save leaves the typed values in place.

## [3.42.0] - 2026-08-15

### Added

- Sortable columns in the shared data table. Headers carry `aria-sort` and a direction glyph, and
  a column opts out through `enableSorting`. Server-paged tables sort only when the caller supplies
  `sorting`, `onSortingChange`, and `manualSorting`, so a header never claims an order the API
  cannot deliver across records the page never loaded.
- Server-side sorting for the audit log and notification endpoints, which are server-paginated and
  could previously only reorder the rows already on screen. `backend/src/utils/sorting.ts` resolves
  a requested sort key against a per-endpoint allowlist and maps it to a column reference, so no key
  reaches the query builder as interpolated text and an unrecognised key falls back to the default
  order instead of erroring. Sorting resets to page 1, so a new order cannot strand the user on a
  page that no longer exists.
- Sticky identity and action columns in the shared data table, with a right-edge scroll cue that
  appears only when the table actually overflows. Both are opt-in per table, so a mobile table
  signposts its hidden columns rather than dropping them.
- A write guard for the crawler, `scripts/crawltest-writeguard.ts`. It installs a request
  interceptor in `launchSession`, the one place a page is created, and refuses every non-GET
  `/api/` request with a synthetic 403 in the API's own error envelope. It responds rather than
  aborts, because an aborted fetch reads as a network failure and noticing network failures is what
  the crawl is for. Only `/auth/login`, `/auth/logout`, and `/auth/refresh` pass, plus `/bugs` under
  `--bug`. `--allow-writes` restores the previous behaviour, and every suppressed write is listed at
  the end of the run. Previously the crawl ran against the live development database with a list of
  regexes matched against visible control text as its only protection, which left `PUT`, `PATCH`,
  and `POST` requests behind it.
- `frontend/src/lib/focusReturn.ts`, `roleBadge.ts`, and `scrollIntoViewWithin.ts`, shared helpers
  for dialog focus restoration, role badge variants, and scoped scrolling.

### Changed

- `@tanstack/react-table` to v9.1.2, on the v9 architecture rather than the package's own
  `legacy` shim. v9 rearchitects the library around an opt-in feature registry, so
  `frontend/src/components/shared/data-table/features.ts` now declares the one set every table
  shares — column filtering, sizing, and visibility, row pagination, selection, and sorting, with
  their client row-model factories — and exports the `DataTableFeatures` type that the table
  internals and all eight column definitions under `frontend/src` reference. The registry also
  carries the `filterFns` and
  `sortFns` slots, because v9 no longer bundles the built-in filter and sort functions: a column
  left on the default `'auto'` resolves its function by name out of those registries, an
  unregistered filter name makes the filtered row model drop the filter entirely, and an
  unregistered sort name falls back to `basic`. Registered are the names auto-resolution can
  pick, which keeps search narrowing rows and keeps text columns sorting case-insensitively
  (`Alice, bob, Carol`) and numeric-suffixed ones naturally (`item2` before `item10`) as they did
  on v8. The v8 API names are gone with it: `useReactTable`
  becomes `useTable`, the `get*RowModel()` options become feature factories, `VisibilityState`
  becomes `ColumnVisibilityState`, `Table.getState()` becomes `table.state`, and every generic
  gains the leading `TFeatures` parameter (`ColumnDef<DataTableFeatures, TData>`) plus a
  `TData extends RowData` constraint now that `RowData` is no longer `any`. `DataTable` and
  `useDataTableConfig` drop their unused `TValue` parameter; it was `unknown` at every call site
  and v9 makes that value (`CellData`) the default.
- Frontend and development dependencies updated.
- `SettingsToggleRow` is a bordered, whole-row label. The switch track already carried a 24px hit
  expander and met WCAG 2.5.8 AA at its rendered size, but the hit area was invisible, so the
  interactive region rises from 27.7% of the row to all of it. The `max-w-2xl` cap now sits on the
  stack that holds the toggles and the field grids beneath them, the `CardContent` or the form,
  rather than on the row. One declaration governs both, so a toggle and the fields it gates share a
  right edge. `FeatureFlagsSection` takes `max-w-4xl` because its toggles are two columns wide.
- Design sweep remediation across the settings surfaces. Authentication terminates on a
  `CardFooter` and pins its save to the viewport below `md` while the form is dirty. System health
  opens on its observations, with status, checks, and alerts ahead of the configuration and cleanup
  forms. Runtime config renders its pairs as a description list and caps the value badge itself,
  since a `Badge` is atomic and never received the container's wrap rule. Audit renders expanded
  rows as a labelled key/value grid instead of a raw JSON dump. Database counts are tabular and
  pluralised, and tapping a table gives a persistent selected state. Badge vocabulary is consistent
  across roles, email, notifications, backup, and scheduler: state colours for state, outline and
  secondary for identity.
- Design sweep remediation across the reporting and activity surfaces. Analytics gives long lists
  the halved measure of the card above them and names the scope of a row-scoped stat tile.
  Dashboard section headers own the gap to their own content, and trend deltas are signed rather
  than carrying direction in an arrow and a colour alone. Onboarding has one primary action per
  screen and uses the shared `Progress` component instead of two hand-rolled divs. The notification
  stats band takes the same wide breakpoint step as every other KPI row.
- Design sweep remediation on the profile and workspace surfaces. Profile fields share one width
  across the rail, the username hint reserves its line box so validation no longer shifts the submit
  button out from under the cursor, and the MFA pill uses the state vocabulary rather than a neutral
  chip. The workspace create, edit, and manage-members overlays move from `AlertDialog` to `Dialog`:
  `AlertDialog` is for confirmations, renders no close control, and focuses the dismiss button, so a
  form built on it left Escape and Cancel as the only exits and put the keyboard on the control that
  discards the work.
- The upload drop zone names the tap below `md` rather than leading with a drag instruction a touch
  device cannot follow. Detection is by viewport rather than touch capability, so a touch laptop
  keeps drag and drop. The drop zone and the upload button now carry one visual identity instead of
  two competing targets.
- Shared primitives corrected across the board. `AlertDescription` caps at 65ch without shortening
  the alert shell, `TableCell` keeps `whitespace-nowrap` with consumers re-enabling wrapping
  locally, `CardHeader` stacks below `sm` so `CardAction` stops competing with the title,
  `EmptyState` ties its title type step to `headingLevel`, and `RequiredMark` owns the asterisk
  spacing once instead of at each call site. Dropdown and alert-dialog surfaces use the app's
  elevated shadow token rather than Tailwind's stock shadow.
- Client-side tables open at a page size of 20, matching the server-side default. The pagination
  band's left slot always states the range and total, and the row wraps with truncating status text
  so the Next control is no longer clipped by the card's `overflow-hidden` at 360px.

### Fixed

- A read-only crawl still wrote to the database. `flushRateLimits()` runs
  `DELETE FROM rate_limit_entries` straight against SQLite, so it never passes through the request
  interceptor the read-only guard installs, and three paths called it: crawl startup, route
  discovery, and browser recycling. The run reported `Writes: blocked` while it truncated a table.
  The helper now takes the read-only flag as a required argument and returns early, so the
  typechecker refuses a call that has not answered the question rather than leaving the next path to
  be found by hand. Dev configurations ship `rateLimit.enabled: false`, so a read-only crawl loses
  nothing by it.
- Sorting a table with row selection kept the selection. `useUrlSorting` drops the `page` parameter
  when the sort changes, so the reader lands on page one of a different ordering while rows selected
  under the old ordering stay selected somewhere off screen, and the bulk bar offers to act on them.
  The hook now takes an `onReset` callback and the notifications page passes its clear, matching
  what the paging path already did.
- Pinned columns half-applied to a virtualized table. `VirtualTableBody` deliberately does not honour
  `meta.sticky`, because its rows sit in their own vertical scroller where `position: sticky` would
  resolve against the wrong container, but `DataTable` still resolved sticky metadata for the header
  cells. A table using both would have pinned its headers over body cells that scrolled out from
  under them. Sticky resolution is now skipped while virtualization is active.
- Every cell in every data table remounted on every render. `flexRender(columnDef.cell, ctx)` calls
  `createElement(fn, ctx)` when the cell is a function, which makes the arrow the element type. No
  column hook memoises its columns array, so each parent render built new arrows, each arrow was a
  new type, and React unmounted and remounted every cell's subtree. Typing one character into the
  search box on `/settings/users` left the row's action button with `isConnected === false` while
  its `<tr>` and `<td>` stayed in place. `renderCell` calls the renderer rather than mounting it, so
  what comes back is ordinary JSX with stable types and React reconciles in place. This restores
  keyboard focus inside every table (WCAG 2.4.3) and preserves in-progress cell edits.
- Dialogs and alert dialogs return focus to the control that opened them. Radix cancels the default
  restore and focuses its own `Trigger`, which almost nothing in this template renders, so focus was
  landing on `<body>`. `lib/focusReturn.ts` keeps a short `focusin` history, because a dialog opened
  from a dropdown item has already lost `activeElement` to the detaching menu.
- Checkbox renders a distinct indeterminate glyph and styles `data-[state=indeterminate]`. A mixed
  selection painted an identical check and read as fully selected.
- Destructive dropdown items use the `variant` rather than a `text-destructive` class name, which
  silently lost its colour under hover and focus.
- Declared column widths had no effect. The test was `columnDef.size === undefined`, but the
  column-sizing feature supplies its own default of 150, so it never fired and every column rendered
  at the same width. The comparison is against a sentinel, so a column that declares a size gets it
  and one that omits it stays fluid.
- Row selection is keyed by row identity rather than index. Filtering after selecting left the same
  key set pointing at different records, so the row that was ticked and the row a bulk action would
  have acted on were not the same row. `BulkActionBar` now discloses selected rows that a filter has
  hidden instead of silently dropping them.
- Active-route matching used a bare `startsWith`, so `/dashboards` lit up while on `/dashboard`. One
  shared predicate, exact match or prefix followed by a slash, is consumed by `MobileNav`, `TopBar`,
  and `Sidebar`, so exactly one row is active and it is the one carrying `aria-current`.
- `TabLayout` wrote its mount-time scroll directly to the rail's `scrollLeft` instead of calling
  `scrollIntoView`, which could not be scoped and scrolled every scrolling ancestor, landing a cold
  mobile load below its own heading. The rail's chevrons move to the trailing end as a pager pair
  with a reserved footprint, hidden below `md`, and the rail gains an accessible name.
- Document titles derive from the resolved route rather than the raw pathname, so an unmatched path
  titles as "Page not found" instead of inventing a plausible page name for a URL that does not
  exist.
- The login page reads the `?expired=1` parameter that `handleSessionExpired` already sends and says
  what happened, through `Alert` rather than muted body copy.
- A chart series resolved to the same value as `--muted-foreground`, so one of two series read as
  inert next to its peer with colour the only thing distinguishing them. Single-series charts draw
  from the documented single-series token, and a dedicated hue is added in both theme blocks where
  two series share one chart. The hues reserved for health status stay reserved.
- Recharts axis ticks take their colour from the `tick` prop's `fill` rather than a class name, so
  `fill-muted-foreground` was inert and ticks rendered at the library default of 3.13:1 against the
  card. The fill is set in the shared tick style and axis constants.
- `MetricChart` severs its contribution to its ancestors' min-content size, which was driving a
  width feedback loop that ratcheted the layout wider on every resize. The mechanism is documented
  on `useContainerWidth`, which has produced this bug three times.
- `StatCard` gives its icon slot a constant box across variants, so a variant's own padding no
  longer makes one card taller than its row-mates.
- The bug report list uses `keepPreviousData`, which is why typing in the search box was re-entering
  the first-load branch and losing focus mid-word.
- The sidebar shell no longer duplicates the navigation landmark. It was an `<aside>` with
  `role="navigation"` and `aria-label="Main navigation"` wrapping a `<nav>` with the same name, so a
  screen reader's landmark list held two identically named navigations, one inside the other. The
  shell is a plain `<div>` and the `<nav>` is the sole named landmark.
- The Create User toolbar button takes the toolbar's own 36px control height. `size="sm"` made it
  32px in a row of 36px controls, and it inherited that from the example in
  `frontend/src/components/shared/README.md`, which is corrected here too.
- The display type step has a mobile value via `clamp`, preserving the desktop value exactly.

## [3.41.0] - 2026-08-12

### Added

- `--only <group>` on `bun run generate-keys`, covering seven groups: `app-api-key`,
  `backup-encryption-key`, `cookie-secret`, `encryption-key`, `jwt`, `jwt-refresh`, and `mfa`.
  The script rotated all ten security fields on every run, so provisioning one missing key also
  invalidated every session, every integration credential, and every encrypted value. Selection is
  validated before any backup or write, and the existing-key warning is per group and names what
  that specific rotation breaks rather than the worst case across all ten. It fires only for groups
  that already hold a real value.
- `scripts/lib/key-groups.ts`, holding the key catalog, its field types, and the `--only` parser.
  `generate-keys.ts` crossed the 300 line gate once selection logic landed in it.

### Fixed

- `bun run setup` left `security.backupEncryptionKey` and the MFA key pair at their
  `defaults.json` placeholders while generating the other five secret types. A freshly set up app
  therefore failed its own `bun run config:validate -- --node-env production` preflight on a
  placeholder value, which is the first step of `smoke:docker-prod`, so `bun run supertest` could
  not run at all. `checkMfaKeyPair` no-ops when both MFA fields are empty, so the missing pair
  stayed invisible until production graded the config.
- `generate-keys` rewrote the config with a fixed tab and LF serialization. It is the only script
  that edits an operator owned `config/<slug>.json` in place, so a scoped repair reflowed a
  hand maintained file. It now carries the existing indentation, line endings, and trailing newline
  through the write.
- The MFA remedy text pointed at the unscoped `bun run generate-keys` in three places: the config
  schema hint, the `/api/v1/auth/mfa` handler, and the profile Security tab. Following it to
  provision one missing key rotated the other nine. All three now name
  `bun run generate-keys -- --only mfa`. The placeholder and weak secret hints deliberately still
  name the unscoped command.
- `generate-keys` now imports `PLACEHOLDER_PATTERN` from `configValidator-secrets-checks.ts`
  instead of carrying its own copy, so the script and the validator agree on what counts as
  provisioned.
- The `cookie-secret` rotation warning claimed that cookies signed with the current secret would be
  rejected. `cookieSecret` signs nothing; it is the HKDF input that binds OAuth state and PKCE, as
  `SECURITY.md` already described. The warning and the `CONFIGURATION.md` note now both say that
  the rotation fails OAuth logins already in flight and leaves sessions alone.
- `generate-keys` threw a `TypeError` when the config on disk had no `security` section at all,
  after it had already written the backup and printed the new keys to the console. It creates the
  section instead, matching how the existing-key check already reads the config.

### Changed

- `github/codeql-action/upload-sarif` pinned to v4.37.6.
- Frontend and development dependencies updated.

## [3.40.0] - 2026-08-11

### Added

- A status vocabulary in the token layer. The app was reaching for raw palette utilities to colour
  state, so "healthy" on `/settings/system-health` and "completed" on `/settings/scheduled-tasks`
  were different greens. Badge now separates state (tinted success/warning/destructive, never a
  saturated fill that cannot reach AA at 12px/500) from identity and metadata, which stay neutral,
  and eslint rejects `hsl(var(--token))` under `src`: the themes are OKLCH, so an HSL wrapper
  renders a different colour without failing.
- `SectionHeader`, the rung between `PageHeader`'s `h1` and `CardTitle`. Section titles were
  hand-rolled and had drifted — on `/settings/system-health` three peer sections rendered smaller
  than the card titles they were heading.
- `UnsavedChangesGuard`, replacing direct `useUnsavedChanges` calls. The hook returns a blocker
  that renders nothing on its own, and two of its four call sites blocked navigation without
  showing a dialog, trapping the user on the page with no way out.
- `OptionCard`/`OptionCardGroup`, `RequiredMark`, and `SettingsNumberField`/`SettingsToggleRow`.
  The auth policy form declared the same labelled numeric field five times across three files,
  each capping its input at a hard 320px that left most of the row empty at wide viewports.
- A filter on runtime config, with the field list and the matching predicate as separate modules
  so a section card drops out whole when nothing inside it matches.
- Server-side filtering on the bug triage inbox: `status`, `kind`, and description `search` are
  query parameters applied in SQL, plus a status-update endpoint behind the inline selector.

### Changed

- `CardTitle` renders an `h2` by default instead of a `div`, and takes `as` for the rest of the
  ladder. It was heading appearance with no heading semantics, so most pages had exactly one
  heading in `<main>`. `EmptyState` and the chart components now take their heading level from the
  caller instead of assuming one.
- `DataTable` composes `DataTableEmptyRow` from a grouped `empty` prop in both the paginated and
  the virtualized body, where it previously drew a bare "No results." cell. The paginated body
  moves to `DataTableRows`, bringing `DataTable` back under the 300-line cap.
- Each workspace settings tab is its own route, sharing state through `useWorkspaceSettings`.
  Member records carry the member's email, so a row can identify a person without printing a row id.
- Profile preferences group into cards by topic. Thirteen controls previously occupied seven
  full-width card headers and roughly 1847px of scroll.
- Audit records render through one `auditAction` helper on both `/settings/audit-logs` and the
  dashboard's Recent activity card, which had shown the same data in two visual languages. POST
  drops from `default` to neutral, which had made every create look clickable.
- Scheduled tasks, backups, workspaces, and users build their tables through `DataTable` and
  per-surface column hooks, matching the rest of settings.
- `TabLayout` tracks overflow separately from scroll position, so the scroll arrows and gradient
  fades appear only on a tab strip that actually scrolls, and it accepts breadcrumbs.
- The analytics time ranges are named once in `timeRange.ts`, and each KPI tile states its own
  window — a row mixing range-scoped metrics with fixed-window ones (DAU, MAU) read as four tiles
  governed by one selector.

### Fixed

- Saving a dashboard layout wrote geometry for every widget on the board, including ones the user
  never touched, because `onLayoutChange` also fires for react-grid-layout's own reflow. Edits are
  tracked in `dirtyIds` and committed through `commitLayoutEdit`. The rebuild is keyed on the
  dashboard id plus its sorted widget ids: `updateDashboard` soft-deletes and re-inserts every
  widget, so the old identity check saw all-new children and reflowed each unmatched one to
  `{x:0, w:1, h:1}`.
- A dashboard with a `NULL` workspace_id — what `importDashboard` and `createFromTemplate` document
  as "global" — was invisible from every workspace, because `eq(workspaceId, active)` never matches
  `NULL` in SQL. The list omitted it and the detail route answered 404 for a dashboard the same
  user owned. `workspaceScope` now matches `NULL` alongside the active workspace.
- `tokenRefresh`'s global 401 handler consults `PUBLIC_PATHS` (moved to a leaf module so the API
  layer can read it without pulling in the router). On a page a visitor reaches with no session, a
  401 is the expected answer, not an expired session — a stray `getUserUiSettings()` was logging
  shared-dashboard visitors out and hard-navigating them to `/login`. The route announcer skips
  opaque segments, so `/dashboards/shared/:token` no longer titles the tab with a 64-character hex
  string.
- The ERD's `fitToView` measured the host's `clientHeight` — the height the diagram had already
  been scaled into — so an already-fitting diagram shrank to about 97% of itself, and again on
  every click. It derives the budget from the host's computed max-height/min-height, fits once on
  load, and sits in a named, keyboard-reachable scroll region rather than a div only a mouse could
  pan.
- `useUrlFilters` gains `setFilters`. React Router resolves the updater against a snapshot
  refreshed only on render, so two `setFilter` calls in one handler silently cancelled — which is
  why Clear-all buttons left a filter behind.
- The bug triage table filtered client-side over the twenty rows already fetched while the footer
  reported the server's unfiltered total, so it could say "No results." directly above
  "Showing 1-2 of 2".
- `dashboardGrid.css` replaces react-grid-layout's light-theme affordances — a black-on-charcoal
  resize handle hidden until hover, and a `background: red` drop placeholder that read as an error
  — with app tokens, and `WidgetFrame` stops single-value widgets amputating their digits at the
  shortest row heights. `OptionCard`'s selection ring gains `ring-offset-background`, which it
  lacked, so a selected option no longer carries a hard white halo in a dark app.
- Health status drew a coloured `size-4` glyph beside its badge — two marks saying one thing, on
  eleven rows of a surface that otherwise reserves colour for exceptions. The glyph moves inside
  the badge. `healthStatusUtils` drops its `.tsx` extension now that it exports no component; a
  module exporting both loses fast refresh.
- The shared-core checker rejects a group whose `source` and `fallbackSource` are byte-identical.
  It previously kept running and compared every target against a file that no longer distinguished
  anything: the `ensureHistoryGuard` corruption on 2026-08-09 surfaced as 16 DIVERGED-HOOK findings
  filed against the wrong repositories, with nothing in the run naming the manifest as the problem.
- `license-core-adapter-targets.json.example` is tracked, which `assertRosterHygiene` requires of
  every declared roster group. The group was registered without it, so `test:shared-core-write`
  failed 1 of 74 assertions at v3.39.1.
- The crawler answers native dialogs. Puppeteer auto-dismisses them when no listener is attached,
  and dismissing a `beforeunload` prompt means "stay on this page", so once the crawl toggled a
  switch on `/settings/email` every later `page.goto` blocked on the unsaved-changes guard and
  timed out. Seven routes failed that way with no console or network error to explain it. The
  handler accepts `beforeunload` and dismisses anything else after logging it, and it registers in
  `attachPageHandlers`, which both the initial launch and the mid-crawl browser recycle call.

### Documentation

- `bun run check-docs` is corrected to `bun run check:docs` in `docs/README.md`,
  `docs/template/DEVELOPMENT.md`, `docs/template/README.md`, and the usage comment in
  `scripts/check-docs.ts`. The rename shipped in 3.30.0 and these four sites were missed.
- `scripts/smoke.md` drops a `bun run clear-logs` row for a script that does not exist.
- The `docs/template/STACK.md` "Template Version" line is now a checked claim site in
  `check:version-refs`, which brings the gate to six sites. It had sat at v3.29.0 — the same class
  of drift the gate was written for.
- The `docs/template/DEPLOYMENT.md` Compose example no longer pins `spernakit-test:3.21.0`.
- `docs/template/GETTING_STARTED.md` says where the default accounts come from and what a
  production seed does instead. It listed five passwords under "the template ships with these
  accounts", which reads as a shipped default rather than a development seed.
- `docs/template/API_REFERENCE.md` documents the bug intake as its own section: the submit route,
  the ADMIN list route with its `status`, `kind`, and `search` parameters, and the status-update
  route. It had a single unannotated line for `POST /api/v1/bugs`.
- The feature lists in `README.md` and `site/index.html` name the bug and feature-request intake,
  and the site's Identity card names OAuth/SSO, TOTP, and scoped API keys, which it had left out
  while describing the same subsystem.

## [3.39.1] - 2026-08-09

### Fixed

- The leak guard sees a key body added under a PEM header that is already committed. The rule
  walked staged additions, so it could only find a header and a body when one commit added both.
  A body pasted under a header left behind by an earlier commit puts no header in the additions
  set at all, and that is the likeliest way the leak actually happens. The walk now runs over a
  diff carrying one line of context, which makes the adjacency visible while `+` still marks what
  the commit is adding. Inline material is reported only on an added header, because reporting it
  on a committed one would block every later commit to that file with no way to clear it short of
  the bypass. `check:leak-guard` gains a case that commits a bare header and then adds a body
  under it.
- The shared-core roster hygiene check asks git rather than the filesystem. It read
  `existsSync` for "the example roster is tracked here", which an untracked copy sitting in the
  working tree satisfies while shipping nothing, and it searched `.gitignore` for a literal
  `/<roster>` line for "the roster is ignored here", which misses a rule spelled another way, one
  in a nested `.gitignore`, and the global excludes file. Both now run git itself, through
  `ls-files --error-unmatch` and `check-ignore --no-index`. Both understand exit 0 and exit 1 as
  answers and raise on anything else, so a git that is not on PATH, is killed, or rejects a flag
  fails the suite instead of reporting the roster unguarded for a reason unrelated to the roster.
  Two probes run before the roster assertions: one against a directory that does not exist, which
  must raise, and one against a name this repository neither tracks nor ignores, which must answer
  no to both.
- The destructive-confirmation gate no longer reads a confirmation primitive out of a string
  literal. `stripComments` removed comments and deliberately kept string contents, so a dialog
  named in a toast message, in a route path, or in a test's expected text sat in the evidence
  window of an unguarded call and passed it. That is the same fault the comment handling exists to
  close, one layer over: prose that happens to sit inside quotes rather than inside a comment. The
  function is now `codeOnly`, and it blanks the contents of every string while keeping the
  delimiters, so the surrounding line still reads as code. A template's interpolations are the
  exception and are scanned as the code they are, including strings and templates nested inside
  them: `${deleteThing.mutate(id)}` is a call that runs, and dropping it would delete a call site
  rather than weaken the evidence for one.
- Quote state in that scan carries across line boundaries. It was reset at every line, so a
  multiline template's continuation lines were read as code, and a `/*` or a stray quote inside
  template text opened a comment or a string that swallowed the code after it. Only the backtick
  survives a line boundary now; a single or double quote left open is closed at the end of its
  line, since neither can legally span one.
- The evidence resolver resolves a `useCallback` handler whose parameter list Prettier wrapped to
  the next line. It required the `(` on the declaration line, so a declaration ending at
  `useCallback(` with `async (id) => {` underneath resolved to nothing and the gate reported
  a confirmed site as unconfirmed. Whether a handler resolved depended on how long its arguments
  happened to be. The wrapper still has to be `useCallback` by name: accepting any wrapping call
  reintroduces the misresolution recorded against `UsersTab.tsx:79`.

## [3.39.0] - 2026-08-09

### Added

- `test:destructive-comments`, which covers the comment stripper the confirmation gate now reads
  through. Eleven unit cases over the stripper, then five cases running the real gate against a
  fixture tree and asserting both the exit code and the printed text, one per fault below plus a
  control. The fixtures cannot live under `frontend/src`, because a file holding a deliberately
  unconfirmed delete is indistinguishable, to the gate, from the defect it exists to find. The
  pre-fix gate fails seven of the ten gate assertions.
- `test:destructive-evidence`, which exercises the real evidence resolver against fixtures it
  builds rather than against repository files, so no source file has to hold a particular shape
  just to be measured. It is wired into qc ahead of the gate it backs and carries both resolver
  defects below: 21 assertions, eight of which fail against the previous pattern and two against
  the broader one that would have replaced it.

### Fixed

- A scaffolded project can make its first commit. `bun scripts/init.ts` ended on `git add -A`
  followed by `git commit`, and the leak guard blocked that commit on fourteen PEM header
  constants across five template files. The guard scans staged additions only, so content
  committed before the guard existed never fires again, and a fresh init is the one case that
  stages every template file at once. Those headers had been legal for months: a config validator
  compares an incoming key against the header, and the deployment and security documents show the
  shape a key takes, so the header on its own says a key goes here rather than a key is here. The
  rule now requires the key material as well, either base64 following the header on the same line,
  which is how a one-line JSON or `.env` value carries a whole key, or an added line of nothing but
  base64, which is how a pasted body looks. A placeholder remainder matches neither. It is written
  in grep and sed rather than awk because CI runs on Ubuntu, whose mawk has no interval support.
  The guard's self-test trades its single PEM case for four: a bare header passes, a pasted body
  blocks, a one-line key blocks, and a documentation placeholder passes.
- The initializer runs its quality gate inside a populated repository. `git init`, the hooks-path
  configuration and `git add -A` all ran after `smoke:qc`, and several gates ask git what the app
  contains. `enumerateInitFiles` shells `git ls-files`, which reads the index, so an unstaged tree
  answers with nothing and `test:critical-path-budget` fails on an empty file set. Running the gate
  outside a repository is worse, since every answer then comes from whatever repository sits above
  the target or from none at all. Formatting still lands before staging, so the index holds the
  text the gate grades and the commit records exactly that. The drift suite pins
  `DRIFT_BRANDED_ADVISORY` off for its own cases, because init runs it under a `smoke:qc` that sets
  the variable and `runCli` inherits the real environment, so the case that must fail on a deleted
  build instruction passed as advisory.
- Setup deletes a task by what it points at rather than by name. The fresh-release pair was removed
  from a new app's `package.json` by name, and when the shared-core group was withheld from init,
  its three tasks kept shipping and no longer resolved, so `check:script-targets` failed in every
  new app. Setup runs after the copy, so the tree itself answers which files arrived, and any task
  naming a file the app did not receive is now dropped. The parse comes from
  `check-script-targets.ts` rather than a second weaker copy, since the question is the one that
  gate already answers.
- `scripts/bundle-budget.json` records the new app's slug. The budget carries the slug its numbers
  were measured for, and the gate refuses to enforce a budget belonging to another app, so a copy
  still stamped `spernakit` left every derived app's bundle unmeasured until someone regenerated
  it. The critical-path budget beside it carries no slug by design and is deliberately left alone.
- The confirmation gate reads code rather than prose. It scanned raw file lines, so a comment
  counted as evidence, and four faults followed from that. A comment naming a primitive satisfied
  the evidence window, so `// TODO: wrap this in a ConfirmAlertDialog` inside a handler passed the
  call on the note saying it was unguarded. A waiver's own reason counted as evidence for the site
  it waived, which resolved the window, left the marker unclaimed, and reported the waiver stale;
  both real waivers in the fleet passed only because their wording happened to avoid the pattern.
  A waiver marker's own line was examined as a candidate site. And a commented-out dispatch such
  as `// deleteThing.mutate(id)` was counted as a call site. The gate now reads sites and evidence
  from stripped text while reading waivers from the raw lines, which are not interchangeable: a
  waiver lives in a comment by definition. The stripper is a single-pass scanner that tracks
  strings, so a marker inside a literal survives. It is deliberately inexact on JSX text
  containing `//`, and the bias is asserted rather than left implicit, because dropping real
  evidence produces a finding a reader can see and waive while keeping prose produces a pass
  nobody sees.
- The evidence resolver resolves a `useCallback`-wrapped handler. Its const form required the
  parameter list to follow the `=` directly, so a handler written as
  `useCallback(() => {...}, [deps])` returned null and lost the handler hop entirely, reporting
  the site unconfirmed with an `onConfirm={handleDelete}` sitting in the same file. The wrapper is
  matched by name rather than by accepting any call before the parameter list: the broad form
  matched `const ids = selectedRows.map((u) => u.id)`, which sits at the same depth as the
  statement under it, so the indentation test read it as a closed sibling and stopped resolving a
  `function handleBulkDelete()` two lines above.
- `config/example.json` is branded during setup and visible to drift detection. The template
  manifest has classified it as branded for as long as the manifest has existed and nothing ever
  checked it: `config/` sat in the drift-excluded directories, so exclusion returned true before
  classification ran, and setup wrote `config/<slug>.json` and `backend/src/config/defaults.json`
  from two separate call sites while missing the third tracked config. Ten of the eleven derived
  apps carry an example config still declaring slug `spernakit`, the `spernakit_auth` /
  `spernakit_csrf` / `spernakit_refresh` cookies, and `file:./data/spernakit.db`. That is the only
  tracked config a fresh clone has, since the live one is gitignored, and cookies are not
  port-scoped, so two apps started that way on one machine share a session cookie namespace.
  `config-writer.ts` now applies one `applyBranding` to all three tracked configs from a single
  place; secrets stay out of it, since the tracked files must hold the
  `PRODUCTION_CHANGE_REQUIRED` placeholders and only the untracked instance config receives
  generated keys. The directory exclusion is dropped for `config/config-schema.json` alone, which
  is generated per app and already has its own gate. The example-config comparison substitutes
  only each side's own declared branding and replaces a field only where it already holds that
  value, so an unbranded file survives into the comparison instead of normalizing to the same text
  as a branded one.
- The initializer no longer ships shared-core rosters to apps that cannot read one. The init
  exclusion named `shared-core-targets.json` literally, and when the license-core sync generalized
  into `sync-shared-core.ts` and one group became four, the pattern did not move.
  `gate-conventions-targets.json.example`, `portable-gates-targets.json.example` and
  `shared-core-sync-targets.json.example` have shipped to every derived app since, and nothing in
  an app can act on them: the only reader of a roster is withheld from init, and the one entry
  point that does ship refuses on ownership before it would resolve one. The exclusion is now a
  pattern over the roster naming convention, and `assertRosterHygiene` reads the real manifest and
  requires, for every owned roster group, that the roster and its example are both withheld from
  init, that the example is tracked here, and that the roster is gitignored here, so a fifth group
  fails the self-test instead of shipping. `scaffolding/.gitignore` gains the roster rule for the
  reason `/spernakit.psd1` is already in it: a roster names private sibling repositories, and a
  file that should never exist in an app must not become a tracked one if it ever does.
- `check:deps` requires the shared workspace package in both critical dependency lists. The check
  exists to catch an accidentally removed dependency and omitted the one whose absence breaks the
  schema layer. An app ran for two days with the shared package gone from `backend/package.json`
  and every gate green, because an earlier install had left a resolvable link in `node_modules`,
  and only wiping the tree exposed it. The name is read from `shared/package.json` rather than
  written down, since that file is branded and a literal would fail an app that renamed it
  correctly.

### Upgrade notes

Both new gates run as part of `smoke:qc`, taking the qc step count from 60 to 62.

Two of these repairs land as findings on first upgrade rather than as silent fixes. An app whose
`config/example.json` still carries template branding will fail `check:drift` on that path until
the file is branded; an app whose example config carries its own app-specific sections needs a
`.templateoverrides` entry instead. And the three roster example files remain tracked until each
app removes them, which is a `git rm` per app; drift detection stays quiet about them, since an
init exclusion is also a drift exclusion.

## [3.38.1] - 2026-08-08

### Fixed

- The override-delta report no longer recommends deleting an override that is doing its job. An
  entry whose app copy carries every line the target version has and adds more was reported as
  withholding nothing and safe to delete, which is the opposite of the correct action: deleting one
  makes drift detection report that path on every run from then on, which is the noise the entry
  was written to suppress. Those entries now report separately as adds-only, with their app-only
  line count, and the deletion advice is limited to entries whose two copies agree line for line.
  The first derived-app upgrade to read this report was handed 21 entries under the wrong heading.
- The initializer no longer expects a derived app to carry `scripts/lib/shared-core-write/`. That
  directory holds the fixture and invariant library for the owner-side peer-sync self-test and
  imports `scripts/lib/shared-core/`, which 3.38.0 already excluded. Leaving the write helpers off
  the same list made drift detection report three missing files in every derived app.

## [3.38.0] - 2026-08-08

### Added

- `scripts/sync-shared-core.ts` and `scripts/shared-core-manifest.json`, one manifest describing
  every file this fleet shares between peer repositories. It replaces three hand-written installers
  whose file lists were each restated somewhere different, and it carries a `--check` mode wired
  into `smoke:qc` as `check:shared-core` plus a `--write` path with `--dry-run`, `--only` and a
  repeatable `--group`. Absent and different are separate findings: a file missing from a target is
  a rollout the write path has not reached, a file present and different is a repository running a
  stale guard while reporting as covered, and only drift exits non-zero. The writer takes its whole
  worklist from the findings the checker already produced and can reach a file only through the two
  classifications that name a real source and destination pair, so a foreign hook, a
  hand-maintained local chain, a repository whose hook dispatcher is not ours, and a guard that
  dispatcher never invokes are all unwritable by construction rather than by a second copy of the
  rules. Ownership is declared per group and `--write` refuses a group the running repository does
  not own; `--check` verifies every group from anywhere. A target with uncommitted changes at the
  path is refused, and a git failure counts as a refusal rather than a pass.
  `scripts/test-shared-core-write.ts` builds a synthetic fleet of real `git init` repositories and
  asserts 22 properties across classification, dry-run fidelity, every refusal, and idempotence.
- `check:gate-conventions`, a meta-gate over the repository's own gates, with the eight rules
  written out in `docs/reference/gate-conventions.md`. Six of the eight are enforced statically:
  an exported `run*` entry point behind an `import.meta.main` guard, exit codes limited to 0, 1
  and 2, an `[OK]`/`[FAIL]`/`[WARN]`/`[SKIP]` marker with no pictographs, `parseArgs` with
  `strict: true` from `node:util` in place of a hand-rolled argv scan, an `Enforces:` line naming
  the rule, and `--json` output carrying `examined`, `findings`, `gate` and `status`. The allowlist
  can only shrink, because a waived path whose rule now passes is itself a finding. A gate joins
  the population either by carrying a `check*` task name or through a reasoned entry in the
  allowlist's `gates` map, so a gate-shaped task outside the naming convention is examined rather
  than skipped.
- `check:script-targets`, which resolves every script file named by a `package.json` task and fails
  when one does not exist. A task name and the file behind it reach a derived application on
  different mechanisms, since `package.json` is branded and script files are template-managed, so
  an application that receives one half of a rename without the other is broken rather than stale.
- `check:env-spread` (ASSERT-038), which reports a child process handed the parent environment
  wholesale. `scripts/lib/third-party-licenses/image-inventory.ts` is narrowed to the keys the
  docker CLI documents for locating its daemon and config; six remaining sites spawn dev servers,
  git hooks, or the CLI under test and carry a marker with a stated reason.
- `check:audit-artifact-hygiene`, which refuses an audit report claiming a date later than today in
  its filename, its first heading, or a `Date:` field.
- `.no-fleet-sync`, a tracked file by which a repository declines the shared-core sync with a
  reason. It is honored only while the repository has no push remote, so it can never exempt
  anything that could publish, and `git remote add` re-arms every group.
- `.screenshot-capture`, a tracked declaration that a repository captures release screenshots.
  `screenshot-guard.sh` previously decided this by testing for a `screenshots/` directory, which is
  gitignored, so the predicate answered from untracked local state and read as opted out in a fresh
  clone. The file ships from the template root so a scaffolded app is born with it.
- The data table's select column. Row selection was wired end to end except for the control that
  selects a row, so Settings > Users and Notifications rendered a permanent "0 of N row(s)
  selected." footer and their bulk delete and bulk role-change paths could not be reached.
  `createSelectColumn()` returns the column and the two column hooks prepend it behind an
  `enableSelection` prop, so tables that do not select keep their existing column sets.
- `findMissingRequiredPaths` reports schema-required fields omitted from a standalone config file
  before defaults are applied, so a required value has to be supplied rather than silently
  defaulted. `config/example.json` gains `busyTimeoutMs`, `ssl` and `databaseAdmin`.
- A `postinstall` hook running `scripts/postinstall.ts`, which regenerates
  `THIRD_PARTY_LICENSES.md` and `THIRD_PARTY_NOTICES.md`. Both are derived from the lockfile, so a
  dependency bump makes them stale as soon as `bun.lock` is written, and until now the only thing
  that noticed was `check:licenses` during the next `smoke:qc`. It is skipped when `CI` is set,
  because that gate is the same generator in `--check` mode and CI installs before it runs qc:
  regenerating there would rewrite the artifact immediately before the gate compared against it, so
  a stale committed document would pass every CI run and fail only on a developer machine. The hook
  never fails the install; a generator that cannot read the lockfile warns and lets `bun install`
  finish. It is skipped a second way, for the Docker build: `Dockerfile` installs against a partial
  tree holding only the workspace manifests, and bun resolves a postinstall entry file before it
  runs, so the file itself has to be copied into that layer. It is, next to `require-bun.ts`, and it
  detects the absent generator and returns without importing it. **Derived apps take all three
  parts: the `postinstall` key in `package.json`, `scripts/postinstall.ts`, and the `Dockerfile`
  COPY line.** An app that takes the key without the COPY line fails `bun run docker:build`.

### Changed

- Four gates are now named after the task that runs them: `check:api-types` runs
  `check-api-types.ts`, `check-deps` runs `check-deps.ts`, and `check:override-deltas` runs
  `check-override-deltas.ts`. The files were renamed and the task names left alone, because a task
  name is the external surface while a filename is named only by this repository's own plumbing.
  Four end-to-end tests move the other way, since they wore `check` names while gating nothing and
  need a running server: `check-auth-reset-api`, `check-auth-reset-ui-dev`,
  `check-auth-reset-ui-preview` and `check-lockout-refresh` are now `test:*`, and
  `test-lockout-refresh-decouple.ts` drops its suffix. `verify-mutation-denylist` becomes
  `test:mutation-denylist` running `scripts/test-mutation-denylist.ts` for the same reason: it
  exercises a runtime guard against fixtures it assembles itself rather than asserting anything
  about the repository. **Derived apps take both halves of these renames in one pass.** The files
  arrive through drift detection and the task names do not, so an app that copies the files without
  editing its own `package.json` fails `check:script-targets`, and in the case of
  `test:mutation-denylist` fails its own `smoke:qc`, because that step is an ordinary qc step
  rather than `templateOnly`.
- `sync-license-core.ts` is now a delegate to `sync-shared-core.ts` rather than its own
  implementation, and the roster file is renamed `license-core-targets.json` to
  `shared-core-targets.json` since it no longer describes license-core targets alone. The
  `licenses:sync-core:check` qc step is retired in favor of `check:shared-core`.
- `check-docs` is renamed `check:docs`, takes a project root so a delivered copy can be pointed at
  another tree, states how many markdown files it examined on both verdict lines, and fails when it
  finds none. Gitignored files are dropped in one batched `git check-ignore --stdin` call rather
  than one spawn per directory, which took the largest carrier from nine seconds to under a fifth
  of a second.
- `check:destructive-confirmation` looks at the dispatch layer. Both carriers moved their requests
  behind a typed API client, so the DELETE lives in `frontend/src/api/` and only the dispatch
  remains in the component; the old patterns matched zero lines while eight real destructive
  dispatches sat in the repository. A confirmation primitive that names the handler holding the
  call now counts as evidence, one level deep. The `@no-confirm-required` marker is replaced by
  `destructive-confirmation-allow: <reason>`, and a marker with no reason, or one that has outlived
  the finding it covered, is itself a failure.
- `check-schema-parity.ts` is split into `scripts/lib/schema-parity/`, so its parsing and
  comparisons can be exercised without a schema tree on disk. Behavior and message order are
  unchanged. `test-backup-compression.ts` imports `MAX_COMPRESSION_RATIO` and
  `MAX_DECOMPRESSED_SIZE` from the service instead of restating them under a comment saying they
  mirrored it.
- `check:git-window-hide` and `check:no-inline-references` take a project root and ship through the
  shared-core sync. The first had drifted to a different scan-root list than aidd's
  re-implementation of the same rule, and the gap between them was a whole top-level directory
  holding a real unhidden spawn. The second hardcoded two absolute schema directories and crashed
  on a carrier that had only one of them.
- The repository root is linted. `lint` covered the three workspaces and `scripts/` but never the
  root, so `eslint.config.js` was an input to a cache entry for a step that never read it. A
  `lint:config` peer of `lint:scripts` is chained into `lint`, `lint:fast` and `lint:fix`, and runs
  with `--report-unused-disable-directives`.
- `docs/template/TESTING.md` points at `scripts/smoke.md` instead of listing the qc pipeline by
  hand. The hand-written list had drifted to 8 entries against the steps the mode actually runs;
  the generated runbook is guarded by `check:smoke-docs` inside qc.
- Frontend and backend dependencies updated: vite to v8.2.1, nodemailer to v9.0.5, pg to v8.23.0,
  `@types/pg` to v8.21.0, `lucide-react` to v1.30.0, `@types/node` to v26.2.0, eslint to v10.8.1
  and `eslint-plugin-jsdoc` to v64.0.1. `@tanstack/react-table` stays on the 8 line: the v9
  rearchitecture renames every row model and reshapes every generic around a leading `TFeatures`
  parameter, which breaks all eleven consumers under `frontend/src`.

### Fixed

- `waiverReason` in `scripts/lib/docs/waivers.ts` strips `--!>` as well as `-->`. Both close an
  HTML comment, so a waiver written with the first kept its terminator in the reason text. CodeQL
  reports the old pattern as `js/bad-tag-filter` at high severity; nothing here filters untrusted
  HTML, so the practical effect was the reason string, not a vulnerability.
- The API error handler answers `/api/v1` failures. The root handler in `app.ts` was registered
  before `.use(apiApp)`, and an Elysia error handler swallows errors from every plugin mounted
  after it, so request-body validation failures came back as 500 `SERVER_INTERNAL_ERROR` with no
  `requestId` and an ERROR-level log line instead of 400 `VALIDATION_FAILED` at DEBUG. The root
  handler now sits after the API chain and still ahead of the root's own routes.
- Widget width and height are validated before submit. `AddWidgetDialog` checked the title and
  nothing else, and because Add Widget is a button click rather than a form submit the browser
  never enforced the inputs' `min` and `max`, so an out-of-range value came back as a toast naming
  no field. The bounds live in `widgetSize.ts` and mirror the backend schema. Height keeps no
  client-side maximum because the server imposes none.
- Three selection defects that only appeared once a row could be selected: two toggles in one tick
  both read the same value through the render closure and under-counted, a successful bulk action
  left the checkboxes checked while the bulk bar no longer offered those rows, and the loading
  skeleton unmounted the table on any query-key change so a page-size change discarded the
  selection outright.
- Six gates that could report a pass having examined nothing. `check:shared-core` printed no drift
  with no peer checked out, which is legitimate in CI and is now a `[SKIP]` with its reason, while
  an `--only` matching no target is now a failure. `check:secrets-shape` has printed `[OK] No
secrets files found` on every run it ever made, because the split-secrets pattern belongs to the
  derived apps, and now prints `[SKIP]`. `check:env-spread`, `check:git-window-hide`,
  `check:no-inline-references` and `check:docs` each skipped every absent scan root and printed
  `[OK]` over zero files. `check:image-publication` asserts an absence, so a renamed
  `.github/workflows` made every pattern go unchecked and produced the same verdict as a clean
  scan. Eight gates now state how many items they examined on their success line, which
  `check:gate-conventions` enforces.
- `check:max-lines` scanned `cli/src`, a workspace this template does not ship. A missing root is
  skipped silently rather than failing, so the entry read as coverage while scanning nothing, here
  and in every derived app. `fast-subset` and `verify-minification` no longer justify a decision by
  citing measurements from a peer repository that nothing here can verify.
- The shared-core sync's wiring check compared a target's `package.json` script against the
  canonical command with `!==`, so a target that composed the required invocation into a longer
  script reported identically to one that had wired nothing. Wiring values are substrings the
  script must contain, each naming the load-bearing invocation alone.
- The shared-core sync discovered leak-guard targets by the `.aidd` marker, which is the history
  guard's sweep rather than the leak guard's, and so reported thirty-two repositories current when
  the installer it replaced had covered fifty-one. The marker is now optional and each group copies
  the answer from the installer it replaced.
- A repository seeded before a group's marker described it stopped receiving updates to files it
  already holds, and two sat two weeks behind on `screenshot-guard.sh` while the group reported
  full coverage. Discovery takes the union of the marker and already carrying every one of the
  group's files, which widens maintenance without widening adoption.
- Two dead entries in `eslint.config.js`: `artifacts/**` names a directory this repository has
  never had, and `**/tailwind.config.js` names a file Tailwind v4 does not use.
- Desktop design sweep remediations and database admin desktop refinements.

## [3.37.0] - 2026-08-05

### Fixed

- Platform gating is inherited across dependency edges when the runtime license closure is walked.
  A package that declares no `os`, `cpu`, or `libc` constraint of its own can still be unreachable
  on every ordinary install, because the only paths to it run through parents that are gated.
  `@img/sharp-wasm32` is reached only through `@img/sharp-freebsd-wasm32` and
  `@img/sharp-webcontainers-wasm32`, and reading its own entry alone called it, and its dependency
  `@emnapi/runtime`, missing installs. Gating is now carried along each edge, and an unrestricted
  arrival at a package overwrites a gated one, so the result does not depend on which edge the
  traversal happened to walk first. Only that downgrade re-enqueues a key, so the walk still
  terminates.
- `bun run check:image-licenses` no longer fails a package that ships no license file when the
  image already carries the text of the license it declares. sharp's prebuilt libvips binaries
  publish their terms in the `license` field of `package.json` rather than as a file, and the image
  ships the full text of every GPL and LGPL variant under `/app/licenses`, so the manifest names
  the terms and the artifact supplies them. A package whose terms reach the image nowhere at all
  still fails, and the declared identifier is read as a whole so a compound expression cannot pass
  by matching one of its halves.

### Removed

- `scripts/test-vendored-browser-gates.ts` and the qc step that ran it. The gate existed so the
  template stayed safe for an app that vendored the separately maintained browser tool into
  `scripts/spernakit-browser/`, and it asserted against a synthetic fixture rather than against any
  real vendored tree. The tool moved to its own project and the four apps that carried a copy have
  deleted it, so the accommodation now guards nothing. The Knip entry for the workspace root drops
  its browser arm and reads `scripts/*.ts`, and `docs/template/DEVELOPMENT.md` no longer describes
  the standalone-project layout. Derived apps still carrying `scripts/test-vendored-browser-gates.ts`
  should delete it; the drift checker reports it as a retained deletion.

## [3.36.0] - 2026-08-05

### Added

- `scripts/lib/third-party-licenses/image-inventory.ts` holds the parts of the image license check
  that need a docker daemon and a built image: running a script inside the image, reading its apk
  database and bun store, and rendering the base-package inventory. The rest of that directory
  answers questions about the lockfile and the development tree and runs in `smoke:qc`; these
  answer questions about the artifact and run only in the docker smoke modes.
- The runtime license closure records which packages the lockfile gates to a platform. A gated
  package that is not installed here is named in a new "Packages built for another platform"
  section of `THIRD_PARTY_NOTICES.md` rather than failing the generator, and
  `bun run check:image-licenses` confirms each one carries its own license file inside the image,
  which is the only artifact that ships it. The gate is presence of an `os`, `cpu`, or `libc`
  constraint rather than whether it matches this host: bun records `os` and `cpu` but not `libc`,
  so a musl build and a glibc build are indistinguishable in the lockfile, and evaluating the
  constraint would call one of them installable on a Linux runner that will never install it.

### Fixed

- `/assets/` returned 403 instead of the application. The SPA fallback resolved `$uri/` before
  falling through, so any route whose name matches a real directory in `dist` resolved to that
  directory, and with `autoindex off` and no index file inside it nginx answered 403. The `$uri/`
  term is gone, an exact-match `location = /assets/` settles the one case that collides with the
  build-output prefix, and the static-file location now falls through to a named `@spa` location
  instead of dead-ending. Response headers are repeated per location because nginx does not
  inherit `add_header` into a block that sets any of its own, and the CSP is hoisted into a
  `map` so the two copies cannot drift.
- Workspace `optionalDependencies` are seeded as roots of the runtime license closure. An optional
  dependency that installs is distributed like any other, so a native image processor lands in the
  container carrying the same attribution obligation as a required package. Omitting the field left
  those packages out of the notices entirely; the image check caught it and the npm-only checks
  could not. No workspace in the template declares `optionalDependencies`, so the generated
  documents here are unchanged.
- `bun run licenses:image` writes the base-image inventory before asserting npm coverage rather
  than after, so the inventory can be refreshed while a coverage gap is open, including a gap whose
  repair is regenerating that very file. The assertion still runs on the way out, so `--update`
  cannot pass a check it should fail.

### Changed

- `scripts/tsconfig.json` includes `**/*.ts` rather than `*.ts`. The top-level scripts seed the
  program and tsc follows their imports, so `lib/` was already covered; the widening adds only
  what no script imports, such as a vendored subtree or a helper reached at runtime. That is the
  code most worth checking, because nothing else looks at it. Measured on the template it is a
  no-op: 198 files and zero errors either way. Derived apps that carry a vendored tree under
  `scripts/` should drop their `.templateoverrides` SKIP for this file.

## [3.35.0] - 2026-08-04

### Added

- `scaffolding/.githooks/` carries `leak-guard.sh`, `leak-guard-setup.sh`, and the current
  `pre-commit`, so a freshly initialized app is born with the commit-time secret guard wired. The
  initializer had been copying a hook that chains `.githooks/leak-guard.sh` without copying the
  guard itself, and that hook was two generations behind the root one: it still enumerated
  `format:check`, `lint`, `typecheck`, and `check:max-lines` inline instead of delegating to
  `smoke:qc:fast`, and it had no license check. Every app scaffolded since the guard landed got a
  hook naming a file it did not have.
- `bun run check:git-window-hide` fails when a direct git subprocess spawn omits
  `windowsHide: true`. Without the flag each spawn flashes a console window on Windows, which reads
  as a crash in a packaged app. The flag does nothing on other platforms, so it is applied
  unconditionally rather than behind a platform test. The existing spawns were fixed in the same
  change.

### Changed

- The leak guard drops the tier-2 patterns that match the repository's own directory name before
  scanning, and keeps the rest. The pattern file is per-machine rather than per-repo, so it names
  every private sibling including the one being committed to. Measured against a real pattern file,
  8 of 11 derived apps had their own name flagged, so installing the guard there would have blocked
  ordinary commits. A repository cannot leak its identity to itself, since the name is already its
  directory, its remote URL, and its package name, while its siblings' names stay guarded. A
  pattern that grep cannot compile is kept rather than dropped, so the filter fails closed. This
  reverses the 3.23.0 decision to keep the guard out of derived apps, which existed only because of
  that failure mode.
- The leak-guard self-test runs in every derived app rather than the template alone. Its smoke step
  lost `templateOnly` and `scripts/check-leak-guard.sh` left the drift-exclusion list, so an app's
  copy of the test now has to stay in step with its copy of the hook instead of rotting at whatever
  version it was scaffolded from.
- `bun run test:scaffolded-hooks` covers the commit-time chain end to end, and reads the guard list
  out of the hook text instead of a list of its own. A guard added to a hook without a matching
  scaffold copy now fails there rather than shipping silently. The fixture moved into
  `scripts/lib/scaffolded-hooks/` to stay under the 300-line file cap.

### Fixed

- `check:leak-guard` and the `prepare` hook no longer invoke a bare `bash`. On Windows the
  System32 `bash.exe` is the WSL launcher, and it shadows Git's bash for every process whose PATH
  does not already prepend Git's `usr/bin`, which is every PowerShell and cmd session. With no WSL
  distribution installed, both `bun install` and `smoke:qc` died on a relay error naming neither
  the script nor the shell it wanted. `scripts/run-bash.ts` resolves the interpreter explicitly,
  preferring the bash that ships beside the running git and never the System32 launcher.
  `check:config` now rejects a bare `bash` in any package script.

## [3.34.0] - 2026-08-03

### Added

- `bun run check:version-refs` fails when the template's current-state version claims disagree with
  `package.json`. The README title and its two baseline sentences had sat at v3.29.0 across seven
  releases, because `release:notes` writes the changelog and nothing watched the prose around it.
  Support floors, historical prose, and provenance stamps are left alone, since those stay correct
  while frozen. The gate runs in the template only: derived apps keep branded READMEs behind a
  `KEEP README.md` override, so the sentences it matches do not exist there.

### Changed

- `@typescript-eslint/unbound-method` is enforced for shared, backend, and scripts, not the frontend
  alone. A method passed as a bare value fails lint now rather than losing its receiver at runtime.
  The one real site is the deliberate native setter detach in `scripts/crawltest-bugreport.ts`,
  which supplies its own receiver and carries a scoped disable.
- `bun run smoke:qc:fast` lints through a new `lint:fast` that passes ESLint's `--cache`, while the
  full `smoke:qc` keeps running the uncached `lint`. That cache keys on each file's own content,
  which the type-aware rules outlive: a type change in one file can create a violation in another
  that the cache then treats as unchanged and skips. The fast variant records under its own smoke
  cache key as well, so a fast pass can never let the full gate skip its uncached lint.
- The shared leak guard counts `starsync` as a public repository name alongside `aidd` and
  `spernakit`, and no longer counts `aidd-web`. The four shared hook files are kept byte-identical
  across three repositories now rather than two.

### Fixed

- The screenshot push guard no longer fails a version-tag push in a repository that never captures
  screenshots. A missing `screenshots/` directory means the repository does not capture at all, and
  a tag with no capture under an existing directory still fails. Scaffolded apps receive the
  corrected guard: their copy had drifted from the template's and was still failing the opted-out
  case.
- The license inventory finds packages nested under a scope directory. `@octokit/` is a directory of
  packages rather than a package, so a nested copy at
  `node_modules/@octokit/endpoint/node_modules/@octokit/types` was unreachable, and a hoisted
  install that kept a second version there reported the package as not installed at all.

## [3.33.0] - 2026-07-28

### Added

- Derived apps can now synchronize template-owned `.aidd/features` records while preserving
  app-owned priority, release, and run state. The sync refuses overwrites that would discard
  app-authored feature text unless the operator explicitly allows them.
- New quality gates verify that feature IDs match their directories and that each derived app has
  the current template feature corpus. Project initialization seeds the same corpus before its
  first quality check and commit.

## [3.32.1] - 2026-07-28

### Fixed

- Template drift now distinguishes build-critical branded files and prints the missing structural
  lines, so a derived-app Dockerfile cannot lose a required build instruction behind an ordinary
  branding difference.
- Docker production checks reject placeholder secrets before building an image. Readiness failures
  now report the stopped container's exit code and a bounded log tail instead of ending with only a
  timeout.
- Quality gates now find exported Elysia route modules that are not reachable from the API
  assembly, including flat files and children of unmounted barrels. Package reset also checks the
  frozen lockfile before removing installed dependencies.
- The template verifies that every template-owned feature has an introduction-version marker.
  Freshly scaffolded apps now receive the screenshot pre-push guard and its two-guard wrapper
  together.
- Copied `spernakit-browser` tools keep their separately spawned daemon visible to Knip while
  remaining subject to the same 300-line source limit as the rest of the repository.

## [3.32.0] - 2026-07-28

### Added

- `bun run check:override-deltas -- --target-version <version>` reads every `.templateoverrides`
  entry and prints the lines the target template version has that the app does not, beside the
  reason the entry's author recorded. A `SKIP` or `KEEP` tells drift detection to stop asking about
  a path, so from that point the template's own later changes to the file were invisible and every
  gate stayed green. Entries that withhold nothing are named as obsolete, and an entry that cannot
  be compared exits non-zero regardless of flags.
- `bun run audit:lost-lines -- --app-dir <path>` checks an upgrade commit for app-authored lines
  the template copy deleted. Drift detection asks whether the app still matches what the template
  ships; this asks the inverse question an upgrade actually raises. A dropped navigation entry
  typechecks, lints, builds, and serves, so one derived app lost twenty of them during the
  2026-07-27 upgrade round with nothing to show for it. Lines that some template revision once
  shipped are the stale content the upgrade exists to replace, so only lines no revision ever had
  are reported.
- `bun run check:drift -- --target-version <version>` now reports files the template removed that a
  derived app still carries, and Template Upgrade runs it as step 3, ahead of the copy pass. A path
  the template dropped simply stopped being enumerated, so an app carrying the dead module looked
  clean through every upgrade. `.templateoverrides`' `DELETED` action existed but was only ever a
  declaration an operator wrote by hand; it now suppresses a detected path and prints its recorded
  reason. `docs/template/DEVELOPMENT.md` gained a Retained Template Deletions section.
- `bun run fleet-manifest:sync` restates every `spernakit.psd1` entry from the app's tracked
  `package.json` and its runtime `config/<slug>.json`, rewriting only the scalar values that moved.
  It refuses the whole write when any app directory is missing, any `package.json` is unreadable,
  or any entry has no config file to verify it against.
- `bun run check:aidd-format` and `bun run format:aidd` format-check `.aidd/` metadata. Both
  `.prettierignore` and, since Prettier 3, `.gitignore` are default ignore paths, and both exclude
  `/.aidd/`, so a targeted `prettier --check` at that glob matched zero files and reported success.
  Derived apps track `.aidd`, so unformatted metadata reached their history and every later diff on
  it was churn. The gate skips when `.aidd` is absent or the root `.gitignore` excludes it, and
  fails rather than passes when it enumerates nothing.

### Changed

- `scripts/bundle-budget.json` and `scripts/critical-path-budget.json` are app-owned generated
  state rather than template files. Both are excluded from drift detection and both stay in the
  init copy set, so a new app still starts from the template's committed numbers. The bundle budget
  now records the app slug it was measured from and is enforced only when that slug matches the
  running app, skipping with a regenerate instruction otherwise. The critical-path budget carries
  no slug and is enforced everywhere.
- Crawl login credentials resolve from the seeded account instead of
  `backend/src/config/defaults.json`. That file is tracked, so it could never hold a real
  credential and had always shipped `testing.crawlLoginEmail` and `testing.crawlLoginPassword`
  blank; every derived app hand-filled them and two pinned the whole file as an override to keep
  doing so. The seed and the crawl now read the same named lookup, and production is excluded on
  both ends because a production seed gives that account a random password. The anonymous-crawl
  fallback is gone: an unauthenticated crawl does not fail loudly, it reports a shallow public site
  that reads as a successful run. An unresolvable login exits 1 naming each unset key, before the
  screenshot directory is stamped or a browser launched.
- `bun run check:fleet-manifest` names its authoritative sources and the repair command when it
  fails.
- `bun run smoke:qc` picked up gates for backup compression, both budget files, crawl credentials,
  fleet manifest sync, lost lines, override deltas, retained template deletions, and `.aidd`
  formatting.

### Fixed

- Backup decompression removes its partial output on every failure path before rethrowing. The
  streaming zip-bomb guard aborts mid-stream, so the bytes that had already passed it were on disk
  and nothing downstream knew the path. Restore preparation now registers each temporary path
  before awaiting the operation that writes it, for decryption as well as decompression.
- `bun run check:critical-path -- --update-budget` recalculates the gzip limit alongside the brotli
  one, with the same headroom, instead of writing only brotli and carrying the old gzip ceiling
  forward. That had left the gzip leg unregenerable. A budget file recording only one limit now
  fails with a regenerate instruction rather than comparing against an undefined value.
- The pre-push screenshot guard judges a capture by the crawl's own verdict rather than by how many
  PNGs landed, since a crawl that failed on its last page left a directory that looked complete.
  The crawl stamps `crawl-result.json` before it begins and again when the report lands. A capture
  with no such file still falls back to the PNG count, so directories from earlier releases keep
  working.
- A mistyped `--target-version` on `bun run check:drift` fails instead of exiting 0. It routed
  through the skip path, and because a skip aborts the whole run, one typo also suppressed the
  ordinary drift verdict, during the upgrade where drift matters most. The recorded
  `spernakit_version` tag is an environmental precondition and still skips.
- The crawler counts `net::ERR_BLOCKED_BY_CLIENT` as a client-cancelled request alongside
  `net::ERR_ABORTED`. Neither reached a server, so neither is a network error.

## [3.31.2] - 2026-07-27

### Fixed

- `setup` can now be re-run on an initialized project. It consumed
  `licenses/SOURCE-OFFER.template.md` and deleted it, so every later run — including every
  `reset.ps1` — threw `ENOENT` on the missing template. Once `licenses/SOURCE-OFFER.md` exists it
  belongs to the project owner, who may have filled in the legal entity and contact address, so
  setup now leaves it untouched rather than regenerating it.

## [3.31.1] - 2026-07-27

### Fixed

- Derived apps now ignore `.aidd/skills/`. The directory is materialized by the aidd runtime, so
  every derived app had added the rule by hand and then reported it as template drift forever.

## [3.31.0] - 2026-07-26

### Added

- Added a shared fleet-manifest loader, regression tests, and a PowerShell reader. Reset,
  initialization, drift classification, and QC now validate registered app versions, ports,
  package metadata, and active runtime configuration against `spernakit.psd1`.
- Split the mobile navigation into a lazy-loaded chunk so desktop sessions do not load it on the
  initial path.

### Changed

- File cleanup jobs now remove eligible files concurrently while retaining per-file failure
  reporting.
- Critical-path checks now account for Brotli and gzip output separately, verify the entry chunk's
  static imports, and enforce the restored gzip budget.

### Fixed

- Required fields in dashboard, API key, user, and workspace dialogs now expose validation errors
  when submitted empty.
- Added explicit autocomplete policies to non-authentication forms and corrected placeholder and
  action copy across authentication, files, notifications, profile, and workspace screens.
- The file upload drop zone now uses the native file input as its interactive control.
- Added an intentional touch highlight policy and protected technical identifiers from browser
  translation.
- WebSocket state checks now handle wrapped sockets consistently during connection and cleanup.

## [3.30.0] - 2026-07-26

### Changed

- Migrated the frontend router from React Router 7 to React Router 8. The `react-router-dom`
  package no longer exists upstream in v8; all 41 import sites now resolve from `react-router`
  directly, and `react-router-dom` has been dropped from `frontend/package.json`.
- `scripts/check-dependency-versions.ts` pins `react-router` in place of `react-router-dom` as a
  critical frontend dependency.
- The `react-routing` manual chunk in `frontend/vite.config.ts` no longer matches the removed
  `react-router-dom` directory.
- Updated `lucide-react` to 1.27.0 and `recharts` to 3.10.1.
- The fresh-release contract now treats the 3.29.0 public baseline as a floor rather than an exact
  pin: the package version must be at or above it, and `docs/template/CHANGELOG.md` must lead with
  the version being released, retain the baseline entry, and carry no heading that predates it.
  Previously any release after the baseline failed `bun run check:fresh-release` by construction.

### Security

- Resolves GHSA-qwww-vcr4-c8h2 (HIGH), a CSRF-protection bypass affecting React Router 7 in RSC
  mode. The container image is clean under the CI Trivy CRITICAL/HIGH gate without a suppression,
  so `.trivyignore` and its `trivyignores` wiring in the CI workflow have been removed.

## [3.29.0] - 2026-07-26

### Application foundation

- Bun-first TypeScript monorepo with shared, backend, and frontend workspaces.
- React and Vite frontend with responsive navigation, reusable UI primitives, theming, command
  palette support, keyboard shortcuts, and accessible interaction patterns.
- Elysia backend with typed request validation, consistent response envelopes, OpenAPI support,
  structured logging, compression, and health endpoints.
- SQLite and PostgreSQL schema implementations kept aligned by a blocking parity check.
- JSON configuration with generated schemas, environment overrides, secret separation, and
  startup validation.

### Authentication and authorization

- Cookie-based JWT sessions with refresh rotation, token revocation, and configurable timeouts.
- Password login, password reset, account lockout, session management, and optional OAuth
  providers.
- Five-tier role-based access control for system, administration, management, operator, and
  viewer responsibilities.
- API key management with scoped permissions and auditable use.
- CSRF, CORS, content security policy, request-size, rate-limit, and mutation protections.

### Product capabilities

- User, profile, team, and role administration.
- Dashboards, metrics, reports, saved filters, and export workflows.
- Real-time notifications with user preferences and WebSocket delivery.
- File upload, download, metadata, validation, and storage management.
- Application, email, OAuth, security, and operational settings.
- Database administration tools with protected mutation paths and audit logging.

### Operations and quality

- Local and production Docker workflows with explicit image-publication and license guards.
- Deterministic Bun dependency installation with exact template pins and lockfile validation.
- Blocking checks for configuration, schema parity, API contracts, feature wiring, documentation,
  dependency policy, formatting, linting, type safety, dead code, build output, and critical-path
  budgets.
- ESLint flat configs, strict TypeScript settings, Prettier formatting with Tailwind class ordering,
  and Knip dead-code analysis form one source-quality contract.
- `bun run deploy` builds and starts the local production stack through the same deployment script
  used for explicit local production operations.
- Template drift classification for pure, branded, infrastructure, and security-infrastructure
  files.
- Cross-platform setup and initialization scripts that create a branded derived application,
  initialize its database, generate required artifacts, run the quality gate, and create its
  initial commit.

### Template lifecycle

- This release is the minimum supported source for template synchronization.
- `bun run template:sync-plan -- --app ../<app>` produces a read-only review packet for a derived
  application.
- Releases without a predecessor use this complete baseline as their release notes. Future
  releases use conventional-commit ranges and resolvable comparison links.
- Version tag pushes require a matching local screenshot capture with at least five PNG files before
  the tag can be published.
