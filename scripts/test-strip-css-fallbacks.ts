/**
 * The CSS fallback strip keeps merged selectors (remediation-20261203-css-fallback-strip-keeps-
 * merged-selectors). The minifier merges identical fallbacks into one selector list, and the old
 * search matched the tail of that list, so plain `.bg-primary` took the 5% `color-mix` rule meant
 * for `.bg-primary\/5`. These fixtures drive the plugin's real generateBundle hook.
 *
 * It also holds that no `.env` file changes a build or a command (lib/dotenv-cases.ts), and that the
 * dev and preview servers take their ports from the app's own config (lib/vite-server-cases.ts).
 */

import { stripCssFallbacksPlugin } from '../frontend/vite-plugins/stripCssFallbacks.ts';
import { evaluateBaseStyles } from './lib/base-style-output.ts';
import { checkDotenvIsIgnored } from './lib/dotenv-cases.ts';
import { checkViteServer } from './lib/vite-server-cases.ts';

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

// A fallback that also sets something the inner rule leaves alone stays whole
// (remediation-20261224-uncoloured-borders-take-the-text-colour). This is the minifier's own output
// for the base `*` rule: dropping it lost the default border colour on every element.
const RING_50 = 'outline-color:color-mix(in oklab, var(--ring) 50%, transparent)';
const BASE_RULE = '*{border-color:var(--border);outline-color:var(--ring)}';
expectOutput(
	'fallback with a declaration of its own',
	`@layer base{${BASE_RULE}${SUPPORTS}{*{${RING_50}}}*{--x:0}}`,
	`@layer base{${BASE_RULE}*{${RING_50}}*{--x:0}}`,
);
expectOutput(
	'placeholder fallback that also sets the opacity',
	`::placeholder{opacity:1;color:currentColor}${SUPPORTS}{::placeholder{color:color-mix(in oklab, currentcolor 50%, transparent)}}`,
	'::placeholder{opacity:1;color:currentColor}::placeholder{color:color-mix(in oklab, currentcolor 50%, transparent)}',
);
expectOutput(
	'fallback whose every declaration is overridden',
	`.x{color:red;fill:red}${SUPPORTS}{.x{fill:blue;color:blue}}`,
	'.x{fill:blue;color:blue}',
);

// The check on the built stylesheet accepts that output and refuses what 3.53.40 shipped.
assert(
	evaluateBaseStyles(['.a{color:red}', `@layer base{${BASE_RULE}*{${RING_50}}}`]).ok,
	'a stylesheet with the default border colour must pass',
);
assert(
	!evaluateBaseStyles([`@layer base{*{${RING_50}}}.border-border{border-color:var(--border)}`])
		.ok,
	'a stylesheet without the default border colour must fail',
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

await checkDotenvIsIgnored(assert);
await checkViteServer(assert);

console.log(`test:strip-css-fallbacks: ${checks} assertions passed`);
