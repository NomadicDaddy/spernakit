# Gate Conventions

> **Shared-core file.** smokestack owns this file and delivers it with `bun run shared-core:write`
> under the `gate-conventions` group. Every target carries a byte-identical copy, enforced by
> `check:shared-core`. Edit it in smokestack and deliver it outward; an edit made in a copy shows up
> as drift and fails that gate. A write replaces committed drift but refuses uncommitted edits.

A **gate** is a script that asserts something about the repository and fails the build when the
assertion does not hold. Discovery recognizes `check`, `check:<name>` and `check-<name>` tasks,
or a reasoned entry in that repository's `scripts/gate-conventions-allowlist.json` under `gates`
for the handful that assert
under a different verb. At the original survey, aidd and spernakit had roughly sixty between them,
written over two years by whoever needed one, disagreeing on nearly every surface a caller
touches: how they are invoked, what their exit codes mean, where their findings go, and how a known
exception is recorded.

This document is the contract. Every gate in either repository conforms to it or is named in that
repository's `scripts/gate-conventions-allowlist.json` with a reason. `check:gate-conventions`
enforces the statically decidable half; the rest is enforced at review time, using the six-part
shape at the end of this document as the checklist.

This tracked copy is complete. The shared-core sync carries the document and gate together under
its `gate-conventions` group. Edit through the group's declared owner so the next write does not
overwrite a carrier-local change.

## Why the conventions are worth the migration

Three costs motivated this, all of them measured rather than assumed.

**Gates nobody can test.** The survey found fifteen gates running their work at module scope, most
by calling `main()` on the last line. Importing one runs it, so there is nothing a regression
test can call without that side effect, which is
exactly why so few of them have one. aidd's `check-artifact-parity.ts` already makes the argument in
its own header: _"a checker whose own failure paths are never executed is a checker nobody knows
still works."_

**Exit codes that mean different things in different scripts.** spernakit's gates were uniformly
binary at the survey, so a crash on malformed input was indistinguishable from a real violation.
The aidd release family already carried a third code. Rule 2 promotes it fleet-wide.

**Fifteen ad-hoc waiver designs.** The survey found ten in aidd, five in spernakit, no two alike,
several with no place to record why the exception exists. Rule 7 replaces all of them with two
forms, both of which
require a reason.

## The eight rules

### 1. Entry shape

A gate exports its runner and guards its invocation:

```ts
export async function runThing(root = repoRoot()): Promise<number> { … }

if (import.meta.main) {
	exit(await runThing());
}
```

Nothing imperative runs at module scope. A gate that calls `main()` on its last line cannot be
imported by a test, cannot be composed by another gate, and cannot be run twice against two
different roots, which is what a fixture-driven regression needs.

The `root` parameter is what makes the fixture possible: the test points the gate at a scratch
directory holding a deliberately non-conforming input and asserts on the real output. A gate with no
`root` seam can only be tested against the repository it lives in, where the answer is always "pass".

### 2. Exit codes

| Code | Meaning                            |
| ---- | ---------------------------------- |
| `0`  | Pass                               |
| `1`  | Findings                           |
| `2`  | Unexpected error, or bad arguments |

Code `2` is the one that is easy to get wrong. `parseArgs` throws on an unknown flag, and an
uncaught throw exits `1`, so a mistyped flag reports as a finding unless the gate catches it. A gate
that says "one violation" when it was actually invoked wrong is the confusion this rule exists to
end. Catch the parse error, print the usage line, and exit `2`.

Anything that is not a verdict about the repository is a `2`: a missing input file, an unreadable
config, a subprocess that did not run. Reserve `1` for "the repository is in a state this gate
rejects".

### 3. Output

Human-facing summaries and section headers open with a status tag: `[OK]`, `[FAIL]`, `[WARN]`, or
`[SKIP]`. Individual finding lines use the form below, including their rule ID when available.

Findings go to **stderr**, one per line, in the form:

```text
- <path>:<line> <message>
```

The one-line summary goes to **stdout**, so a caller can capture the verdict without capturing the
detail. A gate whose findings and summary are interleaved on the same stream forces every consumer
to parse.

Emoji and other pictographs are banned. `check:gate-conventions` enforces the stricter, decidable
form of this: no pictograph anywhere in the gate's source. Whether a given string literal is
reachable by a `console` call is not answerable statically, and a gate whose source contains none at
all satisfies the rule trivially.

ANSI color is allowed only when `stdout.isTTY && !process.env.NO_COLOR`. CI logs and captured
output are not terminals.

### 4. Arguments

`parseArgs({ strict: true })` from `node:util` is the only sanctioned parser. Reading `process.argv`
or `Bun.argv` by hand is a finding, and so is calling `parseArgs` without an explicit `strict: true`,
because a non-strict parse silently accepts a typo'd flag and runs with the default.

Pass script flags directly, for example `bun run check:gate-conventions --root <dir>` or
`bun scripts/check-gate-conventions.ts --root <dir>` in smokestack. Both reach the same strict
parser; the package-script form needs no extra `--` separator.

### 5. Anti-vacuity

A gate that examined zero items **fails**. A gate that passed **states how many items it examined**.

This is the rule with the most history behind it. A gate whose glob stopped matching, whose
directory got renamed, or whose discovery predicate quietly narrowed reports a pass, and a gate that
found nothing looks exactly like a gate that looked at nothing. The count in the success line is
what makes the regression visible:
`32 gates examined` dropping to `4 gates examined` is a defect a reader can see, where `[OK]` is not.

#### Zero examined items

Zero examined items is always a defect in the gate, never a clean repository. If a gate can
legitimately have nothing to look at, it prints `[SKIP]` with the reason and exits `0`. `[SKIP]`
means exactly that: the whole run looked at nothing. A gate that looked and found something to
leave alone says so in its own words, without the tag.

A skip must also reach the runner, which cannot see the gate's output and would otherwise count the
`0` as a pass. The runner hands each step a fresh file path in `SMOKESTACK_SKIP_REPORT`. The gate's
entry point, and only its entry point, reads that variable once at startup and deletes it from its
own environment before it runs or starts anything else, so nothing beneath it can mark the step.
When the gate skips, the entry point writes the reason to that path as one line. Library code that
decides a skip hands the reason back to the entry point and never writes the file itself. Run by
hand, without the runner, the variable is absent and the gate behaves exactly as before.

The runner then reports the step `[SKIPPED]` with that reason. It counts the step as skipped, never
caches it, and forgets any earlier recorded pass for it. A step whose skip is not acceptable carries
`onSkip: "fail"` in `smokestack.json`: its gate's skip then fails the step, and the step is never
replayed from the cache. A step that runs several gates in one package script (`a && b`) is
`[SKIPPED]` when any of them skips, so give a gate that can skip a step of its own.

The count half of this rule is checked statically; the zero-items half is not. Whether a given run
reached nothing is a property of a code path, but whether the success line states a number is a
property of its text. `GC5` therefore reports a gate that **discovers** its population -- reads a
directory, runs a glob, or calls a `find*`/`collect*`-shaped helper -- and has `[OK]` literals but
none interpolating a quantity. One counted success literal satisfies this static check; it does
not prove that every success path prints that count. A gate comparing a fixed pair named in its
own source has no count to state and is out of scope; requiring one there would produce more
waivers than findings.

Name the quantity as a quantity. The check reads the interpolated expression, not the sentence
around it, and recognizes `.length`, `.size`, `.filter(...)`, and identifiers built from a count
vocabulary (`count`, `examined`, `scanned`, `files`, `rows`, `entries`, `packages`, and a handful
more, bare or camelCase). It does this rather than accept any interpolation because
`check-max-lines.ts` passed with `no file exceeds ${MAX_LINES} lines`, and that number is a
threshold, not a count of anything the gate looked at. A gate whose count lives in a domain noun --
`${workflows}`, say -- renames it (`${scanned}`) rather than taking a waiver; the count reads more
plainly for a human that way too.

### 6. Rule linkage

Every gate names the rule it enforces, in a header line:

```ts
/**
 * Enforces: ASSERT-050 (spernakit) / QUAL-006 (aidd) -- every gate follows the conventions in
 * gate-conventions.md (docs/reference/ in smokestack, scripts/smokestack/docs/ where delivered).
 */
```

Cite the assertion ID where one exists. Both repositories keep an assertion catalog at
`.aidd/assertions.md`, and the ID is what connects a gate to the invariant it defends and to the
audit that will ask whether the invariant is still enforced.

The ID shapes differ by repository and that is fine. spernakit uses `ASSERT-###`; aidd uses five
prefixes (`BEH`, `DATA`, `QUAL`, `SEC`, `WEB`) across thirty-eight stable IDs that existing audit
reports already cite. Renumbering them would break every citation, so the convention accepts any
`[A-Z]{3,6}-###` shape rather than forcing one scheme onto the other repository.

A gate synced between both repositories names the ID each repository files it under, and the check
requires that **at least one** cited ID resolves in the repository it is running in. Requiring all of
them would make a shared gate unable to cite anything.

`.aidd/` is gitignored fleet-wide, so the catalog is absent in a fresh clone and in CI. There, the
`Enforces:` line is still required and only the ID resolution is skipped.

### 7. Waivers

Exactly two sanctioned forms:

**In-source line marker.** A comment on or above the offending line naming the rule and carrying a
reason. Use this when the exception belongs to one line and the reader of that line needs to know.

**Declared waiver file entry.** An entry in the gate's own waiver file, keyed by whatever the gate
examines, carrying a **mandatory** reason. The gate refuses to run when an entry has no reason; a
reasonless waiver is indistinguishable from an oversight, and it never gets removed because nobody
remembers what it was for.

Nothing else waives. In particular, a waiver file entry that has started passing is itself a
finding, so the list can only shrink. So is an entry naming something the gate no longer examines.

Budget files, `.templateoverrides`, and `templateOnly` in `scripts/smoke.json` are **not** waivers
and are unaffected by this rule. They are configuration: they say what the correct value is or where
a step applies, not that a known violation is tolerated.

### 8. `--json`

A gate does not have to offer `--json`. A gate that does emits these four required envelope keys:

```json
{
	"examined": 32,
	"findings": [{ "line": 14, "message": "…", "path": "scripts/check-thing.ts", "rule": "GC1" }],
	"gate": "check:gate-conventions",
	"status": "pass"
}
```

`status` is `"pass"` or `"fail"`. `examined` is the same count rule 5 requires in the human summary.
The point is that one consumer can read every gate's JSON without a per-gate adapter.

The meta-gate `check:gate-conventions` also emits `declared` (the number of explicitly declared gate
tasks) and `waived` (the array of findings suppressed by the allowlist). These supplement the four
required keys; `examined` already includes gates reached through declared tasks. This exception is
specific to the meta-gate; other gates keep the four-key envelope.

## Enforcement

`scripts/check-gate-conventions.ts` (owner: smokestack, run in every target) enforces the
statically decidable rules. It reads `package.json`, follows every `check*` task and every task the
allowlist's `gates` map declares to the `.ts` file it runs, follows `bun run <task>` references
transitively, and applies the rules to each file's source.

It reads that source with patterns, not a parser, and so do the other source-reading gates
smokestack delivers. Each pattern is a deliberate approximation: it enforces a rule where the rule
shows in the text, and a construct the pattern cannot see is a known limit of the gate, not a pass
it has earned. When a limit is found, it is recorded against the gate in smokestack's records and
fixed there, never patched in a delivered copy.

| ID    | Rule           | Statically enforced                                                                                      |
| ----- | -------------- | -------------------------------------------------------------------------------------------------------- |
| `GC1` | Entry shape    | Yes: exported `run*`, `import.meta.main` guard, no module-scope statements                               |
| `GC2` | Exit codes     | Partly: literal `exit(...)`, `process.exit(...)` and `process.exitCode` assignments use `0`, `1`, or `2` |
| `GC3` | Output         | Partly: a status tag is present, and no pictographs anywhere                                             |
| `GC4` | Arguments      | Partly: hand-read `argv` where the file has no `parseArgs` call, and `parseArgs` carries `strict: true`  |
| `GC5` | Anti-vacuity   | Partly: a discovering gate's `[OK]` line states a count; a whole-run `[SKIP]` reads the skip report      |
| `GC6` | Rule linkage   | Partly: an `Enforces:` line; if IDs are cited and the catalog has IDs, at least one resolves             |
| `GC7` | Waiver forms   | No: reviewed when the gate is migrated                                                                   |
| `GC8` | `--json` shape | Yes: if `--json` appears, all four envelope keys appear                                                  |

GC1 scans statements beginning at column zero. It permits ordinary declaration initializers and
does not prove they are free of side effects; indented module-scope statements are not checked.
GC2 checks literal codes, not the meaning of each exit path. GC4 reports hand-read `argv` only
when the source has no `parseArgs` call; it does not validate every use beside that call. GC8
checks for key text, not the runtime envelope or its value types.

GC5's skip half follows the gate's relative `.ts` imports within the repository, transitively, and
looks for a `console` call whose first argument opens `[SKIP] `: a string literal, a template that
opens with one or with an expression that does (`${`[SKIP] …`}`), or a name bound in the same file
by `const`, `let` or `var` to such a literal, typed or not. The name counts only as the whole
argument, the first operand of a `+`, or a template's opening expression, in parentheses or not,
so `marker.length`, `marker === x` and `(marker) === x` are not prints. When it finds one, the gate's own file must read
`SMOKESTACK_SKIP_REPORT` from the environment in its code. It checks that the gate reads the
variable, not that every skip path writes the report. The scan recognizes exactly these reads, on
`process.env` or `Bun.env`:

- `env['SMOKESTACK_SKIP_REPORT']` or `env.SMOKESTACK_SKIP_REPORT`, either also through `?.`;
- `env[KEY]` or `env?.[KEY]`, where `KEY` is bound by `const`, `let` or `var` to
  `'SMOKESTACK_SKIP_REPORT'`, typed or not, or is the `SKIP_REPORT` constant imported (under its
  own name or renamed with `as`) from the runner's skip-report.ts;
- a destructuring from `env` with `SMOKESTACK_SKIP_REPORT` as a key, plain or computed.

An access that is only deleted or only assigned isn't a read. Neither are comments, text inside
other strings (help text quoting a print or naming the variable), code that only prints the name,
a destructuring default that happens to be it, a type-only import, or a constant named
`SKIP_REPORT` from any module but skip-report.ts. Three prints aren't seen, so a gate must avoid
them: a marker assembled at runtime (`'[SK' + 'IP] '`, or a name bound to anything but a literal
opening `[SKIP] `); a marker imported from another module (`import { SKIP } from './marks.ts'`,
since bindings are read per file); and a print through an alias of `console`
(`const log = console.log`). The sweep that made the skip half a finding searched for each
separately, and found none in a gate.

A gate the skip half reaches is a `GC5` finding against the gate's own file, and it fails the run
like any other finding. When the print is in a module the gate imports, the finding names that
file. Until 1.1.26 it was a `[WARN]` line, not a finding, while the Spernakit template and its apps
moved their gates to the report. The finding came once this check, run read-only against every
repository the gate-conventions group reaches, listed no gate, and each search above found nothing
a gate prints through.

GC6 accepts an `Enforces:` line with no assertion ID. When IDs are cited, resolution is checked
only if the catalog supplies at least one ID. Review still verifies that a gate cites an existing
assertion where one applies.

Rule 7 has no static form, and rule 5 has one for half of itself. A waiver design is recognizable
only by reading it, and whether a gate fails on zero items is a property of a code path rather than
of its text; both are checked by hand during the phase-2 migration of each gate, which is the point
at which someone is reading it anyway. Whether a success line states a count is text, so that half
is checked here. It was worth splitting: eighteen gates across the two repositories were passing
without saying what they had looked at, and every one of the six found earlier by hand would have
been caught by it.

The findings-to-stderr half of rule 3 is likewise deferred: a gate that calls `console.log` for
findings today is doing so from a code path the migration will replace wholesale, and flagging it
before the reporter exists would produce sixty findings with no available fix.

### The shrinking allowlist

Every gate that does not conform yet is named in `scripts/gate-conventions-allowlist.json`, keyed by
rule:

```json
{
	"excluded": {
		"scripts/run-bash.ts": "The bash shim, not a gate. Discovery reaches it because …"
	},
	"gates": {
		"verify-minification": "Asserts the built assets against the recorded budget and exits …"
	},
	"waivers": {
		"GC1": {
			"paths": ["scripts/check-thing.ts", "…"],
			"reason": "These gates run their work at module scope, most by calling `main()` …"
		}
	}
}
```

Keyed by rule, not by path, deliberately. Thirty gates do not each have their own story about why
they call `main()` at module scope; they have one story, and repeating it thirty times would make the
file unreadable and the reasons unmaintained.

Four things make the list shrink rather than sit:

- A waived rule that has **started passing** for a path is reported as a finding against the
  allowlist. Fixing a gate forces the waiver out.
- A waived path that is **no longer a gate** is reported.
- An excluded path that **no `check*` task reaches** is reported.
- A declared task that **package.json no longer has**, or that **already matches `check*`**, or
  that **runs no TypeScript file**, is reported.

A waiver with no `reason`, or naming an unknown rule, or with an empty `paths` list, is a parse
error and exits `2`. The gate refuses to run rather than silently honoring it. An `excluded` or
`gates` entry with a missing or blank reason is the same parse error.

`excluded` is a different thing from a waiver: it removes a path from the population entirely,
because it is not a gate. Use it sparingly and say why in the reason.

`gates` is `excluded`'s mirror image, and the only way into the population that is not the naming
convention. It exists because `check*` is a convention and a handful of tasks assert about the
repository and fail the build without obeying it: `verify-compression`, `verify-minification`,
`config:validate`. Before the map existed the meta-gate reported "35 gates
examined", which was true and incomplete -- rule 5's own defect one level up, a pass over the wrong
population rather than over the wrong items. Widening the regex would only have moved the boundary
to a different set of words. The success line reports the whole population as one number and then
says how the declared ones got in, because `discoverGates` takes the map as an input and returns a
single population -- the declared tasks are already inside `examined`, not added to it:

```text
[OK] check:gate-conventions -- 38 gates examined, of which 3 reached the population by declaration
in scripts/gate-conventions-allowlist.json and the rest by the `check*` name; no unwaived
violations, 0 waived.
```

## The six-part shape

This is the required procedure for changing any gate, in either repository. All six parts land in
the **same commit** as the change.

1. **Change the gate.**
2. **Extract its logic into `scripts/lib/<gate>/`.** The entry script parses arguments, calls the
   library, and prints. Everything decidable lives in pure functions the test can call directly.
3. **Add a `scripts/test-<gate>.ts` regression** that spawns the **real** command against a fixture.
   Not the library in-process: the real `bun run check:<gate>` against a scratch directory, asserting
   on its exit code and its actual output. A test that imports the library and calls it never
   exercises the argument parsing, the exit codes, or the output, which is where gates break.
   Include at least one deliberately non-conforming input and assert that it **fails**. A gate that
   is green because it found nothing is indistinguishable from a gate that is green because it looked
   at nothing.
4. **Declare the gate's cache inputs in the active runner's configuration.** For smokestack's
   runner, use the step's `cache` block in `smokestack.json` (at smokestack's root, or
   `scripts/smokestack/smokestack.json` in a consumer). Name every input the gate reads, or mark it
   `uncacheable` with a reason. A glob naming only today's files misses tomorrow's additions.
   Repositories still using the older smoke-cache classifier also update
   `scripts/lib/smoke-cache/steps-*.ts` where that runner consumes it.
5. **Add the step to the active runner's step list.** For smokestack's runner, add it under
   `qc.steps` in that same config, and to `fast.steps` if it belongs in the fast subset. A
   delivered gate that smokestack's manifest marks `"fast": true` must be in the fast subset:
   today `check:gate-conventions` and `check:destructive-confirmation`. The runner refuses a
   config whose qc step runs one of them (`bun run <gate> ...`) while no fast step that runs in
   that repository runs the same command, argument for argument. So a step missing from
   `fast.steps` fails, and so does a `fast.replace` that runs something else or passes other
   arguments, such as `--root` naming another tree. A qc step that `onlyIn` skips in that
   repository is exempt. aidd is configured the same way: its steps, cache inputs and fast subset
   are in `scripts/smokestack/smokestack.json`. Its `bun run smoke:docs` regenerates the step lists
   in `scripts/smoke-qc.md` from that config, and `check:smoke-docs` fails when the two drift.
   Where a repository also keeps `scripts/smoke.json` and its generated
   `scripts/smoke.md` runbook, update those and run its `smoke:docs`; they do not replace the
   smokestack runner's config. smokestack itself has no `smoke:docs` task.
6. **Update template ownership where applicable.** Repositories with
   `scripts/lib/template/classify.ts` update it when ownership changes. For a smokestack delivery,
   update `scripts/shared-core-manifest.json` when the carried file set or paths change.

Part 3 is the one that gets skipped, and parts 1 and 2 exist mostly to make it possible. A gate with
no `root` seam and no exported runner is harder to exercise against a fixture; the original
survey found fifteen gates with that entry-shape problem.

## What belongs in the fast subset

Under team rule R22, a normal change is checked with the fast subset (`smoke:qc:fast`) plus the
focused tests for what changed. The full gate (`smoke:qc`) runs before a release, and before
merging a change to the gate pipeline (Phillip #50195). The fast subset is therefore the gate most commits actually pass, so it must still catch a broken behavior,
not just a broken format.

- **In the fast subset:** the static checks (line cap, typecheck, lint, format) and every local
  behavior test that runs in seconds: unit tests, self-tests and fixture checks that need no
  network, no build and no long-running server or browser. Spawning a short child process, such
  as `git` or the gate under test, is fine.
- **Full gate only:** builds and bundles, network calls (dependency audits, package doctors),
  end-to-end and browser suites, and test suites that take minutes.
- **Decide by measuring.** Time each candidate on its own before leaving it out. On 2026-11-03,
  review found fast gates in five repositories that dropped cheap behavior tests to save
  seconds, and each was corrected. Leave a check out because it is slow, never because it is a test.

smokestack's own fast subset follows this. Beside the statics it runs every `check:*` step that
takes about a second, plus `test:gate-conventions` (about 1 s) and `test:shared-core` (about 16 s).
It leaves four steps to `smoke:qc`: the full `test` suite (minutes), `check:leak-guard` (about
38 s), and `check:shared-core` (about 27 s) and `check:gate-catalogue`, which both read every
consumer repository.

A full-gate step that takes minutes or most of the machine, such as a whole test suite or a build,
should be marked `"heavy": true` in `smokestack.json`. The runner then holds it until no other
gate on the machine is running a heavy step (see the smokestack README, "Heavy steps wait for each
other"). That is a backstop for runner steps only. It does not replace the team's heavy-work slot rule,
which also covers installs, builds and VM runs that never pass through a runner.

## A gate must not write into what it checks

A step whose `smokestack.json` entry has a `cache` block is checked against its inputs and its cache
key twice, before it runs and after it exits 0. If they differ, the runner fails the step, even on
exit 0, with a line naming what moved: "input src/a.txt changed while it ran", "package.json's
scripts changed while it ran", or "the commit changed while it ran" for a step keyed on the commit.
A step that rewrites its own inputs therefore fails every run. A formatter run with `--write` as
a check is one example, and so is a step that regenerates a tracked file it also reads, or commits.
Check with a read-only mode (`--check`), or write somewhere outside the step's inputs.

The rule only covers cached steps. A step with no `cache` block, one marked `uncacheable`, or one
whose key could not be resolved before it ran (`cache: runs, cannot be keyed: ...`) is not
compared and passes on its exit code alone. It only compares the two snapshots, so a change
undone before the step exits isn't seen.

## Adding a new gate

A new gate conforms from the start; there is no grace period and no allowlist entry for it. That is
the entire point of enforcing the convention before migrating the existing gates. The allowlist
records what was already there on the day the meta-gate shipped, and it can only get smaller.

`scripts/check-gate-conventions.ts` is the reference implementation. It satisfies all eight rules,
including the two nobody checks, and is the shape every other gate is migrating toward.
