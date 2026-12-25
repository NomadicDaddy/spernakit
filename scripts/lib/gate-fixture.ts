/** Throwaway folders in which a test runs a copy of a gate, with the files the gate imports. */
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { importedFiles } from '../smokestack/lib/smokestack/cache-imports.ts';

/** Fills `root` with `files` (relative path to content) and with copies of `copies` from `from`. */
export function fillFixture(
	root: string,
	files: Record<string, string>,
	copies: string[],
	from: string,
): void {
	mkdirSync(root, { recursive: true });
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	for (const path of copies) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		cpSync(join(from, path), join(root, path));
	}
}

/** A gate script and every file it imports: an app's own config module may import more of them. */
export function gateFiles(gate: string, from: string): string[] {
	return [gate, ...importedFiles(from, [gate])];
}
