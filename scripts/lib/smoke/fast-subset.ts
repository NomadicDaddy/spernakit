// The derived-app fast subset (`bun run smoke:qc:fast`, also what pre-commit runs): smoke-step
// parity, template drift, line-limit, types, formatting, lint, and the bundle with its two size
// checks — no crawl or slow project checks. It stops at the first failure. Spernakit itself uses the
// matching fast list in `scripts/smokestack/smokestack.json`; a full `smoke:qc` runs for an approved
// public release.
//
// These are `smoke.json` commands rather than step names because that file is the single source of
// truth for what a qc step is; `selectFastQcSteps` throws if any entry here stops matching, so the
// two cannot silently drift apart.
//
// The order is measured, not intuited: it minimises the time a doomed tree takes to fail. Rank by
// cost ÷ P(fail) — cheap-and-flaky first, expensive-and-reliable last — since that is the ordering
// that minimises expected wasted time, not raw cost and not raw failure rate.
//
// Re-mine before changing. Failure counts are distinct runs (logs containing `[FAIL] <description>`)
// over `.aidd/iterations/*.log`; warm costs are the `duration` fields in `scripts/smoke-cache.json`.
//
//   step             warm cost   fails / 1599 runs   cost ÷ P(fail)   (measured 2026-07-21)
//   check:max-lines     0.28s       3                    149
//   typecheck           9.65s      57                    271
//   format:check        6.40s      25                    409
//   lint               26.98s     105                    411
//
// format:check runs ahead of lint here because lint is this repo's most expensive static check by a
// wide margin (~27s against format:check's ~6s) while their ratios are within 1% of each other — so
// when both would fail, reporting the cheaper one first saves ~27s per doomed commit. That margin is
// the whole justification for the swap, and it is narrow enough that a lint config change can invert
// it: re-mine the table above rather than assuming the order still holds.
//
// leak-guard is not part of this subset: it scans the staged index diff (runtime state), so it is
// uncacheable-by-design and the hook keeps it as a direct call ahead of `smoke:qc:fast`.
// check:smoke-steps goes first: three local template runs took 0.28–0.39s on 2026-11-14, and a
// missing template step must fail before cached checks. Its failure rate is not in the old sample.
// check:drift follows it: about 2s in every derived app on 2026-12-26. It catches a dependency
// changed away from the template, which none of the other steps sees.
//
// The bundle and its size checks come last, in the full gate's order: a dependency can grow the
// bundle past its budget while every step above passes. Together they took 12s on 2026-12-26.
export const FAST_QC_COMMANDS = [
	'bun run check:smoke-steps',
	'bun run check:drift',
	'bun run check:max-lines',
	'bun run typecheck',
	'bun run format:check',
	'bun run lint',
	'bun run build:bundle',
	'bun run verify-minification',
	'bun run check:critical-path',
] as const;
