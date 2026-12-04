/**
 * A template gate's half of the runner's skip report (smokestack's gate-conventions.md, "Zero
 * examined items"). The runner hands each step a fresh path in `SMOKESTACK_SKIP_REPORT`; a gate that
 * only prints `[SKIP]` and exits 0 would otherwise read as a pass.
 *
 * Each gate's entry point, under `import.meta.main` and before it runs or starts anything, reads
 * the variable once, deletes it so no child process can mark the step, and passes the path here.
 * Library code that decides a skip hands the reason back to the entry point, which alone writes it.
 * Run by hand the variable is unset, and the writer does nothing.
 */
import { writeFileSync } from 'node:fs';

export type SkipReportWriter = (reason: string) => void;

/** Writes a whole-run skip's reason, one line, to the runner's report path when there is one. */
export function skipReportWriter(path: string | undefined): SkipReportWriter {
	return (reason) => {
		if (path !== undefined) writeFileSync(path, `${reason}\n`);
	};
}
