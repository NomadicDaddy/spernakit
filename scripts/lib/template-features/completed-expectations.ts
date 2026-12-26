/**
 * Where the sync puts completed records. The template finishes them in milestones of its own, and an
 * app that is still at an earlier version can't have shipped anything in a later one.
 */
import { join } from 'node:path';

import { assert } from './assert.ts';
import { parsePlan, type Roadmap } from './expectations.ts';
import { TEMPLATE_VERSION } from './fixture-corpus.ts';
import { readJson, runSync, writeJson } from './fixture.ts';
import { milestoneAtVersion } from './milestone-version.ts';

const ROADMAP = '.aidd/roadmap.json';
const LADDER = { MVP: { priority: 1 }, 'v0.18': { priority: 2 }, 'v1.0': { priority: 3 } };

/** Every record the app has already, in v1.0, with what the template and the app say about it. */
const EXISTING: Record<string, { app?: object; status: string }> = {
	'done-before': { status: 'completed' },
	'done-now': { app: { status: 'backlog' }, status: 'completed' },
	open: { status: 'backlog' },
	stamped: { app: { shippedVersion: '1.0.0' }, status: 'completed' },
};

function record(id: string, status: string): Record<string, unknown> {
	return {
		category: 'infrastructure',
		createdAt: '2026-01-01T00:00:00.000Z',
		description: `Description of ${id}.`,
		id,
		priority: 1,
		spernakit_version: TEMPLATE_VERSION,
		status,
		title: id,
		updatedAt: '2026-01-01T00:00:00.000Z',
	};
}

/** A template and an app at `version`, both with the records above; `new-*` only in the template. */
function writePair(root: string, version: string): { app: string; template: string } {
	const app = join(root, 'completed-app');
	const template = join(root, 'completed-template');
	const statuses: Record<string, string> = { 'new-done': 'completed', 'new-open': 'backlog' };
	for (const [id, { status }] of Object.entries(EXISTING)) statuses[id] = status;
	const rows = (ids: string[]) =>
		Object.fromEntries(ids.map((id) => [id, { dependencies: [], milestone: 'v1.0' }]));
	for (const [id, status] of Object.entries(statuses)) {
		const own = record(id, status);
		writeJson(template, `.aidd/features/${id}/feature.json`, own);
		if (id in EXISTING) {
			writeJson(app, `.aidd/features/${id}/feature.json`, { ...own, ...EXISTING[id]?.app });
		}
	}
	writeJson(template, 'package.json', { name: 'spernakit', version: TEMPLATE_VERSION });
	writeJson(template, ROADMAP, { features: rows(Object.keys(statuses)), milestones: LADDER });
	writeJson(app, 'package.json', { name: 'app', spernakit_version: TEMPLATE_VERSION, version });
	writeJson(app, ROADMAP, { features: rows(Object.keys(EXISTING)), milestones: LADDER });
	return { app, template };
}

export function expectCompletedPlacement(root: string): void {
	const { app, template } = writePair(root, '0.18.4');
	const plan = parsePlan(runSync(template, ['--app', app, '--check', '--json']).stdout);
	const moved = plan.entries.filter((entry) => entry.milestoneRung === 'version');
	assert(
		moved
			.map((entry) => entry.dirName)
			.sort()
			.join() === 'done-before,done-now,new-done',
		`The three completed records above the app's version move: ${JSON.stringify(plan.entries)}`,
	);
	const run = runSync(template, ['--app', app]);
	assert(run.exitCode === 0, `The placing run must succeed:\n${run.text}`);
	assert(
		run.text.includes('milestone: v1.0 -> v0.18 [version]'),
		`The report must name each move:\n${run.text}`,
	);
	const { features } = readJson(app, ROADMAP) as unknown as Roadmap;
	const placed = Object.entries(features).map(([id, row]) => `${id}=${String(row?.milestone)}`);
	assert(
		placed.sort().join() ===
			'done-before=v0.18,done-now=v0.18,new-done=v0.18,new-open=v1.0,open=v1.0,stamped=v1.0',
		`Open and stamped records stay where they are: ${placed.join()}`,
	);
	assert(
		!('shippedVersion' in readJson(app, '.aidd/features/done-now/feature.json')),
		'The sync never stamps a record.',
	);
	const again = runSync(template, ['--app', app, '--check']);
	assert(again.exitCode === 0, `A second run must find nothing to do:\n${again.text}`);

	const unreadable = writePair(root, 'next');
	const refused = runSync(unreadable.template, ['--app', unreadable.app]);
	assert(
		refused.exitCode === 1 && refused.text.includes("'done-now' is completed"),
		`A version nobody can read must stop the sync and name the record:\n${refused.text}`,
	);

	const at = (version: string, ...names: string[]): null | string =>
		milestoneAtVersion(
			Object.fromEntries(names.map((name, index) => [name, { priority: index }])),
			version,
		);
	assert(at('0.23.2', 'v0.22', 'v0.23', 'v1.0') === 'v0.23', 'The latest one that has started.');
	assert(at('1.2.3-beta', 'v1.2.3', 'v1.2') === 'v1.2.3', 'A suffix does not count.');
	assert(at('0.5.0', 'v1.0', 'later', 'MVP') === 'later', 'Before all: the first unversioned.');
	assert(at('0.23.2', 'v1.0', 'v2.0') === null, 'Only later versions: none fits.');
}
