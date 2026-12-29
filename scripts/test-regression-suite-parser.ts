#!/usr/bin/env bun
/**
 * Regression test for the `tests/regression-suite.md` parser.
 *
 * The suite is the one gate an application writes for itself, so the parser is what keeps it from
 * being quietly weakened: a commented-out case, a case that can never fail, a gap left by a deleted
 * case, or a selector that breaks the moment the page is restyled. Each refusal below is one of
 * those, and the last cases check that a sound suite parses into exactly the steps it says.
 *
 * It also pins how the template hands the suite over: init copies it into a new app, and drift and
 * upgrades leave it alone from then on, because the cases are the app's own.
 *
 * The last checks are of the suite's browser: a failed close says what happened
 * (lib/regression/browser-close-cases.ts), and an old form that still asks "Leave site?" doesn't
 * stop the next page (lib/regression/load-page-cases.ts).
 */
import { strict as assert } from 'node:assert';

import { checkBrowserClose } from './lib/regression/browser-close-cases.ts';
import { checkLoadPage } from './lib/regression/load-page-cases.ts';
import { parseSuite, SuiteError, urlMatches, withRunId } from './lib/regression/suite.ts';
import { isFileExcluded, isInitExcluded } from './lib/template/exclusions.ts';

const SIGN_IN =
	'{ "role": "SYSOP", "steps": [{ "goto": "/login" }, { "signIn": true }, { "expectUrl": "/dashboard" }] }';

function suite(blocks: string[]): string {
	return blocks
		.map(
			(block, index) =>
				`## TC-${String(index + 1).padStart(3, '0')}: case ${String(index + 1)}\n\nProse.\n\n\`\`\`tc\n${block}\n\`\`\`\n`,
		)
		.join('\n');
}

function refuses(text: string, pattern: RegExp, label: string): void {
	assert.throws(
		() => parseSuite(text),
		(err: unknown) => err instanceof SuiteError && pattern.test(err.message),
		label,
	);
}

const five = (block: string = SIGN_IN): string[] => [block, SIGN_IN, SIGN_IN, SIGN_IN, SIGN_IN];

// ===== A sound suite parses into the steps it states. =====
const parsed = parseSuite(suite(five()));
assert.equal(parsed.length, 5, 'five cases parse');
assert.equal(parsed[0]?.id, 'TC-001', 'ids are kept');
assert.equal(parsed[0]?.title, 'case 1', 'titles are kept');
assert.deepEqual(parsed[0]?.steps[0], { goto: '/login' }, 'steps are kept in order');
const persistence =
	'{ "role": "SYSOP", "steps": [{ "signIn": true }, { "fill": { "testId": "name" }, "value": "rs-${runId}" }, { "click": { "role": "button", "name": "Save" } }, { "restartBackend": true }, { "signIn": true }, { "expectText": "rs-${runId}" }] }';
assert.equal(parseSuite(suite(five(persistence)))[0]?.steps.length, 6, 'a persistence case parses');
assert.equal(withRunId('rs-${runId}', 'abc'), 'rs-abc', 'the run id is the one substitution');

// ===== Size and numbering. =====
refuses(
	suite([SIGN_IN, SIGN_IN, SIGN_IN, SIGN_IN]),
	/4 case\(s\); it must have 5 to 10/,
	'four cases are too few',
);
refuses(
	suite(Array.from({ length: 11 }, () => SIGN_IN)),
	/11 case\(s\)/,
	'eleven cases are too many',
);
refuses(
	suite(five()).replace('TC-002', 'TC-003'),
	/found TC-003 where TC-002 belongs/,
	'a gap is refused',
);

// ===== Structure. =====
refuses(
	`${suite(five())}\n## TC-006: lonely\n\nNo block here.\n`,
	/TC-006 \(line \d+\) has no tc block/,
	'a heading without a block',
);
refuses(
	`\`\`\`tc\n${SIGN_IN}\n\`\`\`\n${suite(five())}`,
	/has no "## TC-NNN: title" heading/,
	'a block without a heading',
);
refuses(
	`${suite(five())}\n<!--\n## TC-006: off\n\`\`\`tc\n${SIGN_IN}\n\`\`\`\n-->\n`,
	/inside an HTML comment/,
	'a commented-out case is refused',
);
refuses(suite(five('{ "role": "SYSOP", "steps": [ }')), /not JSON/, 'bad JSON names the case');
refuses(
	suite(five('{ "role": "SYSOP", "steps": [{ "goto": "/x" }], "extra": 1 }')),
	/is \{ "role", "steps" \}/,
	'extra block keys are refused',
);

// ===== Steps. =====
refuses(
	suite(five('{ "role": "SYSOP", "steps": [{ "goto": "/login" }, { "signIn": true }] }')),
	/at least one expect step/,
	'a case that can never fail',
);
refuses(
	suite(five('{ "role": "SYSOP", "steps": [{ "hover": "/x" }, { "expectUrl": "/x" }] }')),
	/unknown step "hover"/,
	'an unknown action',
);
refuses(
	suite(
		five(
			'{ "role": "SYSOP", "steps": [{ "goto": "https://evil.example/" }, { "expectUrl": "/x" }] }',
		),
	),
	/same-origin/,
	'an absolute URL',
);
refuses(
	suite(
		five(
			'{ "role": "SYSOP", "steps": [{ "goto": "//evil.example/" }, { "expectUrl": "/x" }] }',
		),
	),
	/same-origin/,
	'a protocol-relative URL',
);
refuses(
	suite(
		five(
			'{ "role": "SYSOP", "steps": [{ "click": { "css": ".btn" } }, { "expectUrl": "/x" }] }',
		),
	),
	/a selector is/,
	'a CSS selector',
);
refuses(
	suite(
		five(
			'{ "role": "SYSOP", "steps": [{ "click": { "role": "button" } }, { "expectUrl": "/x" }] }',
		),
	),
	/a selector is/,
	'a role without a name',
);
refuses(
	suite(
		five(
			'{ "role": "SYSOP", "steps": [{ "signIn": true }, { "restartBackend": true }, { "expectUrl": "/x" }] }',
		),
	),
	/restartBackend needs a click, press or fill/,
	'a restart with nothing to persist',
);

// ===== Keyboard activation. =====
const pressCase =
	'{ "role": "SYSOP", "steps": [{ "signIn": true }, { "press": { "role": "button", "name": "Open" }, "key": "Enter" }, { "restartBackend": true }, { "expectUrl": "/x?a=1" }] }';
const pressSteps = parseSuite(suite(five(pressCase)))[0]?.steps;
assert.deepEqual(
	pressSteps?.[1],
	{ key: 'Enter', press: { name: 'Open', role: 'button' } },
	'a press step parses, and counts as an interaction before restartBackend',
);
assert.deepEqual(pressSteps?.[3], { expectUrl: '/x?a=1' }, 'an expectUrl query is kept');
refuses(
	suite(
		five(
			'{ "role": "SYSOP", "steps": [{ "press": { "testId": "a" }, "key": "Tab" }, { "expectUrl": "/x" }] }',
		),
	),
	/press key is "Enter" or " "/,
	'a press key other than Enter or Space',
);
refuses(
	suite(
		five(
			'{ "role": "SYSOP", "steps": [{ "press": { "testId": "a" } }, { "expectUrl": "/x" }] }',
		),
	),
	/press takes exactly "key"/,
	'a press without a key',
);

// ===== A control's live value. =====
const valueCase =
	'{ "role": "SYSOP", "steps": [{ "goto": "/x" }, { "expectValue": { "role": "spinbutton", "name": "Days" }, "value": "30" }] }';
assert.deepEqual(
	parseSuite(suite(five(valueCase)))[0]?.steps[1],
	{ expectValue: { name: 'Days', role: 'spinbutton' }, value: '30' },
	'an expectValue step parses, and is the case expect step',
);
refuses(
	suite(
		five(
			'{ "role": "SYSOP", "steps": [{ "goto": "/x" }, { "expectValue": { "testId": "a" } }] }',
		),
	),
	/expectValue takes exactly "value"/,
	'an expectValue without a value',
);
refuses(
	suite(
		five(
			'{ "role": "SYSOP", "steps": [{ "goto": "/x" }, { "expectValue": { "css": "#a" }, "value": "1" }] }',
		),
	),
	/a selector is/,
	'an expectValue with a CSS selector',
);

// ===== expectUrl matching. =====
assert.equal(urlMatches('/x', '?a=1', '/x'), true, 'a path alone ignores the query');
assert.equal(urlMatches('/y', '', '/x'), false, 'a different path fails');
assert.equal(urlMatches('/x', '?b=2&a=1', '/x?a=1&b=2'), true, 'query order does not matter');
assert.equal(urlMatches('/x', '?a=1', '/x?a=1&b=2'), false, 'a missing parameter fails');
assert.equal(urlMatches('/x', '?a=1&b=2&c=3', '/x?a=1&b=2'), false, 'an extra parameter fails');
assert.equal(urlMatches('/x', '?a=2', '/x?a=1'), false, 'a different value fails');
refuses(
	suite(
		five(
			'{ "role": "SYSOP", "steps": [{ "goto": "/x", "click": { "testId": "a" } }, { "expectUrl": "/x" }] }',
		),
	),
	/exactly one action key/,
	'two actions in one step',
);

// ===== Hand-over: copied at init, then the app's own. =====
assert.equal(isInitExcluded('tests/regression-suite.md'), false, 'init copies the suite');
assert.equal(isFileExcluded('tests/regression-suite.md'), true, 'drift ignores the suite');
// Control: the exclusion names that one file, not tests/ as a whole.
assert.equal(isFileExcluded('tests/other.md'), false, 'other files under tests/ stay compared');

await checkBrowserClose();
await checkLoadPage();

console.log('[OK] regression suite parser test passed.');
