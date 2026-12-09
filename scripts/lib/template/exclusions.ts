/**
 * What the template does not hand to a derived app, and what it stops asking about afterward.
 *
 * Two different questions share these lists, and keeping them in one file is what stops the answers
 * drifting apart. The COPY question (`isInitExcluded`) decides what the initializer writes into a
 * new app. The DRIFT question (`isFileExcluded`) decides what the checker compares once the app
 * exists. Drift is the wider of the two by construction: everything init withholds, drift also
 * ignores, plus the paths that ship on purpose and then diverge per app.
 *
 * A file that lands on the wrong list fails quietly in both directions. Copy a template-only script
 * into an app and it sits there dead, importing libraries that were never copied; leave a shipped
 * file off the drift list and every app reports it as drifted forever. Both read as ordinary noise
 * in a report nobody re-derives, which is why the reasoning stays written down beside each entry.
 */

// Directories the initializer does NOT copy into a derived app. Shared source of truth: the copier
// (isInitExcluded → enumerateInitFiles) and the drift checker (isFileExcluded) both derive from it,
// so they can never silently diverge about what the template is.
const INIT_EXCLUDED_DIRS = [
	'.agents/',
	'.git/',
	// Keep `.aidd/` here. Removing it would not seed feature records anyway — enumerateInitFiles goes
	// through `git ls-files` and `/.aidd/` is gitignored in the template, so it is invisible to this
	// list — and if it did work it would ship CHANGELOG.md, assertions.md and run artifacts along with
	// them. Feature records are seeded by `seedTemplateFeatures` (lib/init/scaffold.ts), which selects
	// durable records deliberately, and kept current by `sync-template-features.ts`.
	'.aidd/',
	'.claude/',
	'.windsurf/',
	'data/',
	'internal/',
	'logs/',
	'node_modules/',
	'dist/',
	'site/',
	'testing/',
	'upgrade-review/',
	// scaffolding/ is spernakit's copy of what a DERIVED APP should have. It is never synced to an
	// app at this path — its contents are mapped onto app root paths instead (see toTemplatePath).
	'scaffolding/',
];

// Additional exclusions for drift detection (generated/app-specific content):
const DRIFT_EXCLUDED_DIRS = [
	'backups/',
	'docs/', // app-specific docs excluded (docs/template/ re-included in isFileExcluded)
	'drizzle/', // migration state diverges
	'backend/drizzle/', // migration state diverges
	'frontend/public/', // app-specific icons
	'screenshots/', // app-specific
];

// File patterns the initializer does NOT copy into a derived app (spernakit-only scripts, the
// gitignored fleet/registry files, database artifacts, and the deprecated binary lockfile). Mirrors
// init.ps1's $ExcludeFiles. Note bun.lock is DELIBERATELY absent — a derived app must inherit the
// template's exact validated lockfile so `bun i --frozen-lockfile` reproduces the canonical graph.
const INIT_EXCLUDED_PATTERNS = [
	/\.db$/,
	/\.db-journal$/,
	/\.db-wal$/,
	/\.lockb$/,
	/^changes\.ps1$/,
	/^init\.ps1$/,
	/^reset\.ps1$/,
	/^run\.ps1$/,
	/^spernakit\.psd1$/,
	/^spernakit\.json$/,
	/^scripts\/check-fresh-release\.ts$/,
	/^scripts\/lib\/fresh-release\//,
	/^scripts\/test-fresh-release\.ts$/,
	// These controls exercise THIS template's copier and workspace branding, not an app workflow.
	/^scripts\/test-init-(?:exclusions|lockfile-branding)\.ts$/,
	// It backs only the templateOnly check:fleet-manifest, and nothing an app runs imports it. An
	// app that already carries a template copy is told to delete it by the upgrade's deletion scan
	// (findWithheldCopies in deletions.ts).
	/^scripts\/check-fleet-manifest\.ts$/,
	// Init copies the complete locked Smokestack tree. Apps verify those delivered copies locally;
	// holding the tools grants no owner-delivery authority. Apps still run scripts/smoke.ts.
	/^smoke-cache\.json$/,
	/^sync\.ps1$/,
	// A new app starts from the seeded overrides (seedTemplateOverrides), never the source's own:
	// the template tracks none, but a derived app's checkout would hand the new app its KEEPs.
	/^\.templateoverrides$/,
];

// Patterns excluded from DRIFT only (copied into apps, then diverge per-app): the license inventories
// are generated from each app's own dependency graph, bun.lock resolves per-app, and both size
// budgets are measured from each app's own build (scripts/lib/{bundle,critical-path}-budget.ts).
// The function-size baseline is each app's own count of oversized functions: a new app starts from
// the template's, because its code is the template's, and an existing app records its own the
// first time check:function-size reports that it has none.
const DRIFT_EXCLUDED_PATTERNS = [
	// `config/` used to be excluded as a directory, on the reasoning that setup.ts generates its
	// contents per app. Only two files under it are tracked in the template, and enumeration reads
	// the template's git tree, so an app's own instance configs were never enumerable in the first
	// place — the directory rule bought nothing and hid `config/example.json`, which the manifest
	// classifies as branded. That entry described a comparison that had never run once: ten of the
	// eleven derived apps carry the template's example verbatim, slug `spernakit` and all. Only the
	// generated schema belongs here, and it has its own gate (`check:config-schema-drift`) comparing
	// it against each app's TypeBox source, which is the comparison that can actually be right.
	/^config\/config-schema\.json$/,
	/^THIRD_PARTY_LICENSES\.md$/,
	/^THIRD_PARTY_NOTICES\.md$/,
	/^scripts\/bundle-budget\.json$/,
	/^scripts\/critical-path-budget\.json$/,
	/^scripts\/function-size-baseline\.json$/,
	// The never-break suite: a new app starts from the template's five cases, and from then on
	// they are the app's own flows, like its fixtures. Comparing them would report every adapted
	// case as drift, and an upgrade must never overwrite them; the upgrade only copies the file in
	// when an app has none (presence.ts fails the gate from 3.51.3 without one).
	/^tests\/regression-suite\.md$/,
	/\.lock$/,
];

/**
 * The COPY predicate: true when a file must NOT be copied into a derived app. A strict subset of
 * isFileExcluded — the extra DRIFT_EXCLUDED_* (config/, docs/, drizzle/, bun.lock, ...) ARE copied
 * (setup regenerates config/, migrations must ship) but are not drift-checked afterward.
 */
export function isInitExcluded(filePath: string): boolean {
	// docs/template/ is template-managed and ships to every app.
	if (filePath.startsWith('docs/template/')) return false;

	// spernakit's OWN ignore files are its own — the app-facing versions live in scaffolding/ and
	// are re-introduced under their app paths (see toTemplatePath).
	if (filePath === '.gitignore' || filePath === '.prettierignore') return true;

	for (const dir of INIT_EXCLUDED_DIRS) {
		if (filePath.startsWith(dir)) return true;
	}
	for (const pattern of INIT_EXCLUDED_PATTERNS) {
		if (pattern.test(filePath)) return true;
	}
	return false;
}

export function isFileExcluded(filePath: string): boolean {
	// Everything init excludes, drift excludes too.
	if (isInitExcluded(filePath)) return true;

	// Smokestack delivers its own code, hooks and lock to each derived app. The app-owned runbook
	// lives at scripts/smoke.json; neither a sync packet nor drift compares this owner tree.
	if (filePath.startsWith('scripts/smokestack/')) return true;

	// docs/template/ is template-managed and must NOT be excluded even though docs/ is
	// (the DRIFT_EXCLUDED_DIRS loop below would otherwise catch it under docs/).
	if (filePath.startsWith('docs/template/')) return false;

	// Scripts that only spernakit runs (drift-only exclusion — init copies them inertly, but a
	// derived app never invokes them). read-fleet-manifest.ps1 is spawned only by loadFleetManifest,
	// which apps never reach (the --all push refuses outside spernakit), and test-fleet-manifest.ts
	// backs the templateOnly test:fleet-manifest and is imported by nothing. Not every
	// spernakit-authored script belongs here: sync-license-core.ts ships deliberately, because an
	// app having it is how a wrong-way run gets refused rather than silently succeeding.
	// check-leak-guard.sh left this list in 3.35.0, and scripts/lib/fleet/ left it after 3.53.37:
	// sync-template-features.ts, which apps run as check:template-features, imports
	// lib/fleet/manifest.ts, so a drift-only copy would rot at whatever version the app was
	// scaffolded from while its importer kept moving.
	if (filePath === 'scripts/read-fleet-manifest.ps1') return true;
	if (filePath === 'scripts/test-fleet-manifest.ts') return true;

	// Drift-only directory exclusions (generated/app-specific content copied into apps but not
	// drift-checked).
	for (const dir of DRIFT_EXCLUDED_DIRS) {
		if (filePath.startsWith(dir)) return true;
	}
	// Drift-only file patterns: copied into apps, then diverge per-app (see DRIFT_EXCLUDED_PATTERNS).
	for (const pattern of DRIFT_EXCLUDED_PATTERNS) {
		if (pattern.test(filePath)) return true;
	}
	return false;
}
