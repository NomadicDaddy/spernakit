# Testing & Verification Guide

This guide covers the verification infrastructure retained in Spernakit v3.

## Verification Overview

Spernakit uses smoke tests, crawl tests, and integration scripts to check application health across environments. There are no unit test frameworks; crawltest exercises features end-to-end in the running application.

### Retained Verification Paths

| Command                              | Purpose                                                                           |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| `bun run smoke:qc`                   | Check-only quality gate - typecheck, lint, build, format check, dependency checks |
| `bun run qc:fix`                     | Repair lint/format drift, then run `smoke:qc`                                     |
| `bun run smoke:dev`                  | Start services, crawltest in dev mode, stop                                       |
| `bun run smoke:docker-local`         | Docker Compose local stack + crawltest                                            |
| `bun run smoke:docker-prod`          | Production Docker stack + crawltest                                               |
| `bun run smoke:reset`                | Full reset - clear logs, reset packages, QC, Docker build                         |
| `bun run smoke:screenshots`          | Preview-build crawltest with screenshot capture                                   |
| `bun run supertest`                  | Reset, production Docker and screenshots chain                                    |
| `bun run crawltest`                  | Crawl test in dev mode                                                            |
| `bun run crawltest:preview`          | Crawl test in preview mode                                                        |
| `bun run test:regression-suite`      | The app's never-break flows (`tests/regression-suite.md`) in a browser            |
| `bun run test:auth-reset-api`        | Password reset API endpoint verification                                          |
| `bun run test:auth-reset-ui-dev`     | Password reset UI E2E in dev mode                                                 |
| `bun run test:auth-reset-ui-preview` | Password reset UI E2E in preview mode                                             |

## Quality Control (smoke:qc)

The primary quality gate before every commit:

```bash
bun run smoke:qc
```

Pipeline: see `scripts/smoke.md`, section _QC_, for the steps in the order they run. That document
is generated from `scripts/smoke.json`, plus any app-owned qc steps in
`scripts/smokestack/smokestack.json`, by `bun run smoke:docs`, and `bun run check:smoke-docs` is
itself a qc step, so the list there cannot fall behind the mode it describes. The list was
maintained by hand here until 2026-08-06 and had drifted to 8 entries against the 54 steps the mode
actually ran.

A gate with nothing to examine prints a `[SKIP]` line with its reason and exits 0. Under `smoke:qc`
its entry point also writes that reason to the path the runner passes in `SMOKESTACK_SKIP_REPORT`
(`scripts/lib/skip-report.ts`), so the step reads `[SKIPPED]` with the reason rather than `[PASS]`.
A step marked `onSkip: "fail"` in `scripts/smokestack/smokestack.json` fails instead: `check-deps`
is one, because a run that pins no dependency checks nothing. `bun run test:gate-skip-reports`
forces each template gate to skip in a fixture and checks the report it writes.

The fast inner-loop subset is a different, much shorter chain:

```bash
bun run smoke:qc:fast
```

It runs two comparisons with the template (`check:smoke-steps` and `check:drift`), the six cached static checks (`check:max-lines`, `check:gate-conventions`, `check:destructive-confirmation`, `typecheck`, `format:check`, `lint`) and
two in-memory tests that need no browser or server (`test:crawltest-empty-crawl` and
`test:alert-list-widget`). It builds nothing; the bundle and its size are checked in the full gate. It is what the pre-commit hook (`scripts/smokestack/hooks/pre-commit`) invokes. Run the full
`smoke:qc` for an approved public release or before merging a change to the gate.

## Supertest (Full Validation Chain)

```bash
bun run supertest
```

Runs reset, the production Docker stack and the release screenshot capture. `smoke:dev` and
`smoke:docker-local` are separate commands.

| Step | Command                     | What It Does                                                                                             |
| ---- | --------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1    | `bun run smoke:reset`       | Stop, clear logs, reset the database and packages, migrate and seed, run `smoke:qc`, build Docker images |
| 2    | `bun run smoke:docker-prod` | Production Docker stack, crawltest                                                                       |
| 3    | `bun run smoke:screenshots` | Build the frontend, preview-mode crawl with screenshot capture                                           |

**When to use**: Before releases, after major refactors, or when you need to confirm everything works across all deployment targets.

## Page Testing (Crawl Tests)

Crawl tests verify pages render correctly, have no console errors, and interactive elements work.

### Full Crawl

```bash
bun run crawltest              # Dev mode - discovers and tests every route
bun run crawltest:preview      # Preview mode
```

### Targeted Testing

```bash
# Test a single page
bun scripts/crawltest.ts --page /settings/users

# Test all pages under a route prefix
bun scripts/crawltest.ts --start-from /settings

# Verify the 404 page
bun scripts/crawltest.ts --404

# Combine with screenshots
bun scripts/crawltest.ts --page /dashboard --screenshot-pages
```

### What Crawl Tests Check

- **Content assertions**: Pages have meaningful content (min 50 chars) and headings
- **Where a page ends**: a page may end at itself, at a page below it (`/settings` opens its first
  tab) or, for `/`, `/dashboard` and `/admin`, where those lead. Anywhere else is a
  `REDIRECT_ERROR`, and the page doesn't count as visited. The rules are in `scripts/crawltest-rules.ts`
- **Public pages**: Before it signs in, a full crawl opens every path in
  `frontend/src/routes/publicPaths.ts`, without the token its link would carry. The page must show its
  own message or, in the middle of signing in, lead to `/login`. `--page` and `--start-from` skip this
- **Error detection**: Console errors, uncaught exceptions, network failures, error boundaries. Before the
  crawl signs in and while it restarts its browser, any request may answer 401; after that, only those that check, start
  or renew a session
- **Interactive elements**: Clicks buttons, toggles switches, opens select dropdowns
- **Dialog detection**: Identifies and safely closes modal dialogs
- **Web Vitals**: Captures CLS, FCP, INP, LCP, TTFB measurements — **dev builds only**, see below
- **Screenshots**: Optional full-page captures per route (`--screenshot-pages`)

### Crawltest Web Vitals Are a Dev-Only Signal

The crawler harvests Web Vitals from `[Web Vitals] ` console lines, and
`frontend/src/lib/webVitals.ts` emits those only under `import.meta.env.DEV`. A production build
buffers metrics and POSTs them to the backend silently instead, so **a crawl against a production
build captures zero Web Vitals** — that is expected, not a failure. Only `bun run smoke:dev` and
`bun run crawltest`, both started by hand, measure any.

LCP is settled by the first real input, so on a dev build the crawler presses Shift on each page and
waits up to five seconds for the number. The analysis says how many of the visited pages gave one, and
warns below 80 percent. That never fails a crawl.

Two consequences worth internalising before acting on these numbers:

- Every Web Vitals figure in `logs/crawltest.json` is a **dev-bundle** measurement. Dev React is
  unminified and unoptimized; the values are not comparable to production.
- Dev additionally sets `reportAllChanges: true` for **CLS and INP only**, so those two are the worst
  intermediate value observed rather than the Core Web Vitals definitions (INP p98, CLS
  session-window maximum). They will read worse than reality and must not be compared to CWV
  thresholds. FCP, LCP and TTFB do not use this setting and are the stable values.

Treat crawltest vitals as a relative dev-time smoke signal. **For production numbers, read the field
metrics** the app POSTs to `/api/v1/system/web-vitals`, surfaced under Settings → System Health.

`crawltest` records which build it measured as `servedBuild` in `logs/crawltest.json`, warns when
serving a production build, and refuses `--mode preview` pointed at a dev server. Note that
`--mode` alone selects nothing — the URL comes from `server.frontendUrl` in either case, so whatever
is listening on that port is what gets measured.

### Output

- Console summary with pass/fail status
- Detailed JSON report: `logs/crawltest.json`
- Screenshots (when enabled): `screenshots/v<version>/runs/<run-id>/`, holding the PNGs, the crawl
  report, and a `crawl-result.json` recording the commit, tree, production build and analyzer
  verdict behind them. `screenshots/v<version>/release-run.json` names the run that counts. The
  pre-push screenshot guard reads that chain and refuses a release tag whose capture came from a
  failed crawl, a different commit, or a dirty tree, so a directory full of PNGs is not enough.

See `scripts/readme.md` for complete CLI reference and configuration options.

### The capture contract

`.screenshot-capture` at the repository root is the route coverage contract. It is JSON: a `schema`
number, a `viewport` of 2250x1309, and `routes`, a list of regular expressions that every release
capture has to visit. A release crawl fails when one of them goes unvisited, which is what stops a
capture that quietly lost pages from passing as a complete one.

Delete the file to stop capturing releases in a repository at all. One with no `.screenshot-capture`
is exempt from the guard, which is the normal state of a CLI or a library.

**A derived app owns its own route list.** The contract ships carrying the template's routes, so an
app that removed one of those pages fails its own release crawl until that entry goes. Trim the
routes the app does not serve, add the ones it added, and record the file in `.templateoverrides` as
a `KEEP` that names which routes differ and why. Leave `schema` and `viewport` alone; the guard
checks both against fixed values, and a capture taken at another size does not verify.

## Regression Suite

`tests/regression-suite.md` lists the five to ten flows the app must never break, such as signing
in, creating its core record and finding it again after a restart. Each case is a `## TC-NNN:`
heading with one fenced `tc` block of JSON steps; the file's own header and
`scripts/lib/regression/suite.ts` describe the step vocabulary. The template ships its own baseline
cases, and each derived app keeps and extends its copy.

The full `smoke:qc` runs it after the build:

1. `regression:fingerprint` records the managed Chrome, Bun and puppeteer in
   `.regression/fingerprint.json`. It always runs.
2. `test:regression-suite` seeds a database once, then gives every case its own copy and its own
   backend under `data/regression-suite/<run>/`, with generated config and keys, on loopback. A
   small proxy serves `frontend/dist` and forwards `/api`. Nothing reads the repository's `config/`
   or `.env`. A failing case names its step, the expectation and the page it was on, and fails the
   gate. A passing run removes its run directory. A failing one keeps only each backend's log and
   any login-error screenshot, deletes the generated config, keys and databases, and prints the
   path; a later run clears it once it is an hour old. The step is cached on the tracked tree, the build and the fingerprint, so an unchanged tree
   replays its pass.

After the cases in the file it runs four of the template's own. `nav-preload`: a navigation link loads its page
on hover and on keyboard focus, before the click. It takes the links from the running app and the pages from
`frontend/src/routes/preload.ts`. The sidebar must show at least one page from that file. The More menu is left out
when all pages fit in the top bar, and so is a part of the top bar that shows no page from that file; the run says
so. `route-focus`: opening `/`, `/admin`, `/settings`, `/profile` or a workspace's settings leads on without moving the focus, and going to
another page moves it to the main region once. `ended-share`: a shared dashboard that is open in a browser disappears once its link has ended. It is left out in
an app that shares no dashboards. `forced-password`: an account whose password an administrator set reaches only the
form for a new one, and signs in with it. With `--suite`, only the cases in the given file run.

To run it by hand, build first, then:

```bash
bun run regression:fingerprint
bun run test:regression-suite
bun scripts/test-regression-suite.ts --suite path/to/other.md   # run a different suite file
```

To retire a flow, delete its case and renumber, so the change shows in review. The parser refuses
a commented-out case, a gap in the numbering, a case with no expectation and CSS selectors. From
3.51.3, an app on that template version or later fails the gate if it has no suite.

## Authentication Reset Testing

Test the password reset flow end-to-end:

```bash
bun run test:auth-reset-api           # API endpoints
bun run test:auth-reset-ui-dev        # UI in dev mode
bun run test:auth-reset-ui-preview    # UI in preview mode
```

## When to Use Each Verification

| Scenario                                        | Command                                         |
| ----------------------------------------------- | ----------------------------------------------- |
| Before every commit                             | `bun run smoke:qc`                              |
| After changing a specific page                  | `bun scripts/crawltest.ts --page /path`         |
| After changing a feature area                   | `bun scripts/crawltest.ts --start-from /prefix` |
| After adding/changing routing or error handling | `bun scripts/crawltest.ts --404`                |
| Before release                                  | `bun run supertest`                             |
