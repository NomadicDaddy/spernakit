/**
 * The override-delta assertions that need no git fixture.
 *
 * `test-override-deltas.ts` drives the shipped CLI against real tags, because the failure it guards
 * was never arithmetic — it was that nobody performed the comparison. These are the opposite
 * shape: they call `computeOverrideDeltas` directly with synthetic readers, because what they pin
 * down is a decision the function makes rather than a comparison it performs, and a fixture built
 * from real tags cannot isolate any of them. They live here so the suite that runs them stays
 * inside the 300-line limit as it grows.
 */
import type { TemplateOverrides } from './types.ts';

import { computeOverrideDeltas, type OverrideDelta } from './override-deltas.ts';
import { isSecurityRelevantPath, SECURITY_INFRASTRUCTURE_FILES } from './security.ts';

/** The suite's own assertion counter, passed in so every check lands in one total. */
export type Assert = (condition: boolean, message: string) => void;

const NO_CLASSIFICATION = {
	branded: [],
	buildCriticalBranded: [],
	infrastructure: [],
	securityInfrastructure: [],
};

/** Security relevance is derived from the checker's own rules, not from the manifest. */
export function assertSecurityRanking(assert: Assert, dockerfile: string): void {
	for (const securityFile of SECURITY_INFRASTRUCTURE_FILES) {
		assert(
			isSecurityRelevantPath(securityFile),
			`Every security-infrastructure file must rank as security-relevant: ${securityFile}`,
		);
	}
	assert(
		isSecurityRelevantPath('docker/nginx.conf') &&
			isSecurityRelevantPath('backend/src/plugins/csrf.ts') &&
			isSecurityRelevantPath('backend/src/guards/role.ts') &&
			isSecurityRelevantPath('scripts/smokestack/hooks/leak-guard.sh'),
		'docker/, plugin, and guard paths must rank as security-relevant',
	);
	assert(
		!isSecurityRelevantPath('frontend/src/App.tsx') && !isSecurityRelevantPath(dockerfile),
		'Ordinary application files must not be ranked security-relevant',
	);
}

/** Ordering the CLI fixture cannot isolate: two security paths sort by path. */
export function assertOrdering(assert: Assert): void {
	const ordered = computeOverrideDeltas({
		appBranding: null,
		classification: NO_CLASSIFICATION,
		overrides: {
			deleted: new Map(),
			keep: new Map([['docker/start.sh', '']]),
			skip: new Map([
				['docker/nginx.conf', ''],
				['frontend/src/App.tsx', ''],
			]),
		} satisfies TemplateOverrides,
		readApp: () => 'same\n',
		readTemplate: () => 'same\n',
	});
	assert(
		ordered.map((e) => e.appPath).join(',') ===
			'docker/nginx.conf,docker/start.sh,frontend/src/App.tsx',
		`Entries must sort security-first then by path: ${ordered.map((e) => e.appPath).join(',')}`,
	);
	assert(
		ordered.every((e) => e.status === 'empty'),
		'Identical content must resolve to an empty delta, whichever action declared it',
	);
}

/**
 * Withholding nothing is not the same as being redundant.
 *
 * An app that has every template line and adds its own is the case an override exists for. Reporting
 * it as `empty` reads as "safe to delete", and deleting it makes drift detection report the path on
 * every run from then on. deeper carried 21 of these into its v3.38.0 upgrade under that heading.
 */
export function assertSupersetIsNotEmpty(assert: Assert): void {
	const [extended] = computeOverrideDeltas({
		appBranding: null,
		classification: NO_CLASSIFICATION,
		overrides: {
			deleted: new Map(),
			keep: new Map(),
			skip: new Map([['backend/src/constants/scheduler.ts', 'adds the app schedule']]),
		} satisfies TemplateOverrides,
		readApp: () => 'shared\nappOwned\n',
		readTemplate: () => 'shared\n',
	});
	assert(
		extended?.status === 'superset',
		`An app copy that adds lines must not report as empty: ${String(extended?.status)}`,
	);
	assert(
		extended?.withheld.length === 0 && extended.appOnly.join(',') === 'appOwned',
		'A superset entry withholds nothing and reports exactly the app-only lines',
	);
}

/** One KEEP entry whose app copy and template copy hold these texts. */
function compare(template: string, app: string): OverrideDelta | undefined {
	return computeOverrideDeltas({
		appBranding: null,
		classification: NO_CLASSIFICATION,
		overrides: {
			deleted: new Map(),
			keep: new Map([['scripts/smoke.json', '']]),
			skip: new Map(),
		} satisfies TemplateOverrides,
		readApp: () => app,
		readTemplate: () => template,
	})[0];
}

/**
 * Only the same text is safe to delete.
 *
 * quorumail's scripts/smoke.json added `"templateOnly": true` to four steps, a line the template has
 * sixteen times. A comparison that only asks whether a line is there somewhere saw no difference,
 * and the report called the entry safe to delete; check:drift then failed without it.
 */
export function assertOnlySameTextIsEmpty(assert: Assert): void {
	const mark = '"templateOnly": true,';
	const template = `a\n${mark}\nb\n${mark}\nc\n`;
	const cases: [string, string, string, number, number][] = [
		['the same text', template, 'empty', 0, 0],
		['the same text with CRLF', template.replaceAll('\n', '\r\n'), 'empty', 0, 0],
		['two more copies of a line', `${template}${mark}\n${mark}\n`, 'superset', 0, 1],
		['one copy fewer', `a\n${mark}\nb\nc\n`, 'delta', 1, 0],
		['a moved line', `b\n${mark}\na\n${mark}\nc\n`, 'rearranged', 0, 0],
		['one comma fewer', template.replace('true,\nc', 'true\nc'), 'rearranged', 0, 0],
		['one more blank line', `${template}\n`, 'rearranged', 0, 0],
	];
	for (const [label, app, status, withheld, appOnly] of cases) {
		const entry = compare(template, app);
		assert(
			entry?.status === status &&
				entry.withheld.length === withheld &&
				entry.appOnly.length === appOnly,
			`${label} must be ${status} (${withheld}, ${appOnly}): ${JSON.stringify(entry)}`,
		);
	}
}
