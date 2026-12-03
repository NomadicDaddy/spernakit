/**
 * The CSS fallback strip keeps merged selectors (remediation-20261203-css-fallback-strip-keeps-
 * merged-selectors). The minifier merges identical fallbacks into one selector list, and the old
 * search matched the tail of that list, so plain `.bg-primary` took the 5% `color-mix` rule meant
 * for `.bg-primary\/5`. These fixtures drive the plugin's real generateBundle hook.
 */

import { stripCssFallbacksPlugin } from '../frontend/vite-plugins/stripCssFallbacks.ts';

type CssBundle = Record<string, { source: string; type: 'asset' }>;
type BundleHook = (this: unknown, options: unknown, bundle: CssBundle) => void;

const SUPPORTS = '@supports (color:color-mix(in lab, red, red))';
const MIX_5 = 'background-color:color-mix(in oklab, var(--primary) 5%, transparent)';

let checks = 0;

function assert(condition: boolean, message: string): void {
	if (!condition) throw new Error(message);
	checks++;
}

function strip(css: string): string {
	const hook = stripCssFallbacksPlugin().generateBundle;
	if (typeof hook !== 'function') throw new Error('plugin exposes no generateBundle hook');
	const asset: CssBundle[string] = { source: css, type: 'asset' };
	(hook as unknown as BundleHook).call({}, {}, { 'index.css': asset });
	return asset.source;
}

function expectOutput(name: string, input: string, expected: string): void {
	const output = strip(input);
	assert(output === expected, `${name}:\n  expected ${expected}\n  received ${output}`);
}

// Clause 2, the regression control: a fallback merged into a selector list keeps every other
// selector's declarations, and only the inner selector receives the @supports rule.
const merged = strip(
	`.bg-primary,.bg-primary\\/5{background-color:var(--primary)}` +
		`${SUPPORTS}{.bg-primary\\/5{${MIX_5}}}` +
		`.bg-secondary{background-color:var(--secondary)}`,
);
assert(
	merged.includes('.bg-primary,.bg-primary\\/5{background-color:var(--primary)}'),
	`a merged fallback must keep .bg-primary on var(--primary), got: ${merged}`,
);
assert(
	!/\.bg-primary,[^{]*\{[^}]*color-mix/.test(merged),
	`no merged selector list may receive the color-mix rule, got: ${merged}`,
);
assert(
	merged.includes(`.bg-primary\\/5{${MIX_5}}`) && !merged.includes('@supports'),
	`the inner rule must be unwrapped in place, got: ${merged}`,
);

// Clause 3: an exact single-selector fallback directly before its @supports block is removed.
expectOutput(
	'exact fallback at the start of the stylesheet',
	`.bg-primary\\/5{background-color:var(--primary)}${SUPPORTS}{.bg-primary\\/5{${MIX_5}}}`,
	`.bg-primary\\/5{${MIX_5}}`,
);
expectOutput(
	'exact fallback after another rule',
	`.a{color:red}.bg-primary\\/5{background-color:var(--primary)}${SUPPORTS}{.bg-primary\\/5{${MIX_5}}}`,
	`.a{color:red}.bg-primary\\/5{${MIX_5}}`,
);

// Clause 1 (Roger #81554): the first rule inside an enclosing block also starts a rule.
expectOutput(
	'exact fallback as the first rule of an @layer block',
	`@layer utilities{.bg-primary\\/5{background-color:var(--primary)}${SUPPORTS}{.bg-primary\\/5{${MIX_5}}}}`,
	`@layer utilities{.bg-primary\\/5{${MIX_5}}}`,
);

// A same-named selector that only ends a longer selector never counts as the fallback.
expectOutput(
	'descendant selector ending in the inner selector',
	`.card .x{color:blue}${SUPPORTS}{.x{color:color-mix(in oklab, blue 50%, transparent)}}`,
	`.card .x{color:blue}.x{color:color-mix(in oklab, blue 50%, transparent)}`,
);

// Only the immediately preceding sibling can be the fallback (Roger #81592). An earlier rule with
// the same selector stays, whether a merged rule or another rule sits between them, because
// removing it, such as an unlayered rule ahead of an @layer block, changes the cascade.
expectOutput(
	'merged predecessor inside @layer, same selector unlayered before it',
	'.x{color:red}@layer utilities{.a,.x{color:blue}@supports (display:grid){.x{color:green}}}',
	'.x{color:red}@layer utilities{.a,.x{color:blue}.x{color:green}}',
);
// Morticia #81593 A and B: a same-selector rule in another block, or one that is no fallback.
expectOutput(
	'same selector inside a preceding @media block, merged rule between',
	'@media (hover:hover){.x{color:red}}.a,.x{color:blue}@supports (display:grid){.x{color:green}}',
	'@media (hover:hover){.x{color:red}}.a,.x{color:blue}.x{color:green}',
);
expectOutput(
	'same selector before a merged rule',
	'.x{display:flex}.a,.x{color:blue}@supports (display:grid){.x{color:green}}',
	'.x{display:flex}.a,.x{color:blue}.x{color:green}',
);
expectOutput(
	'same selector earlier in the block, another rule between',
	'.x{color:red}.y{color:blue}@supports (display:grid){.x{color:green}}',
	'.x{color:red}.y{color:blue}.x{color:green}',
);

// Nested @supports blocks are unwrapped.
expectOutput(
	'nested @supports blocks',
	`${SUPPORTS}{@supports (display:grid){.g{display:grid}}}`,
	'.g{display:grid}',
);

// The other strips are unchanged.
expectOutput(
	'@layer properties fallback',
	'.a{color:red}@layer properties{@supports (x:y){*{--tw-x:0}}}.b{color:blue}',
	'.a{color:red}.b{color:blue}',
);
expectOutput(
	'unused @property declaration, used one kept',
	'@property --unused{syntax:"*";inherits:false}@property --used{syntax:"*";inherits:false}.a{width:var(--used)}',
	'@property --used{syntax:"*";inherits:false}.a{width:var(--used)}',
);
expectOutput(
	'datetime base rule and empty @layer components',
	'@layer components;::-webkit-datetime-edit{display:inline-flex}.a{color:red}',
	'.a{color:red}',
);

console.log(`test:strip-css-fallbacks: ${checks} assertions passed`);
