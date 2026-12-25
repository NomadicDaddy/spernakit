/**
 * Guards the default border colour in the built stylesheet.
 *
 * `frontend/src/tailwind.css` gives every element `border-color: var(--border)`. A border without a
 * colour class depends on that rule, and falls back to the text colour when it is missing. The
 * source can be right while the build drops the declaration, so only the built file can show it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { BudgetResult } from './critical-path-budget.ts';

/** A rule for exactly `*` that sets the default border colour, in minified CSS. */
const DEFAULT_BORDER_RULE = /(?:^|[{};])\*\{(?:[^{}]*;)?border-color:var\(--border\)[;}]/;

/** The text of each stylesheet among the assets the first render needs. */
export function readStylesheets(assetsDir: string, assetNames: readonly string[]): string[] {
	return assetNames
		.filter((name) => name.endsWith('.css'))
		.map((name) => readFileSync(join(assetsDir, name), 'utf-8'));
}

/** Fails unless one of the stylesheets sets the default border colour. */
export function evaluateBaseStyles(stylesheets: readonly string[]): BudgetResult {
	if (stylesheets.some((css) => DEFAULT_BORDER_RULE.test(css))) {
		return {
			lines: [
				{ color: 'green', text: '[OK] Built stylesheet sets the default border colour' },
			],
			ok: true,
		};
	}
	return {
		lines: [
			{
				color: 'red',
				text: '[FAIL] No built stylesheet sets border-color: var(--border) on every element.',
			},
			{
				color: 'yellow',
				text: '  Borders without a colour class take the text colour. Check the `*` rule in',
			},
			{
				color: 'yellow',
				text: '  frontend/src/tailwind.css and frontend/vite-plugins/stripCssFallbacks.ts.',
			},
		],
		ok: false,
	};
}
