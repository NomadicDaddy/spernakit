/**
 * Where the sync puts a record that is new to an app and still open in the template. The template
 * builds it, so in an app with a milestone for parked work it must not land among the app's own.
 */
import { join } from 'node:path';

import { assert } from './assert.ts';
import { parsePlan, type Roadmap } from './expectations.ts';
import { TEMPLATE_VERSION } from './fixture-corpus.ts';
import { readJson, removePath, runSync, writeJson } from './fixture.ts';

const ROADMAP = '.aidd/roadmap.json';
const PARKED = { 'v99.0': { priority: 5 } };
/** Three milestones of its own, one with a name the template uses, one in the place of another. */
const OWN = { MVP: { priority: 1 }, 'v0.2': { priority: 2 }, 'v0.3': { priority: 3 } };
const TEMPLATE = { 'v0.2': { priority: 7 }, 'v3.9': { priority: 3 }, ...PARKED };

function writeRecord(repo: string, id: string, status: string): void {
	writeJson(repo, `.aidd/features/${id}/feature.json`, {
		category: 'infrastructure',
		createdAt: '2026-01-01T00:00:00.000Z',
		description: `Description of ${id}.`,
		id,
		priority: 1,
		spernakit_version: TEMPLATE_VERSION,
		status,
		title: id,
		updatedAt: '2026-01-01T00:00:00.000Z',
	});
}

function writePair(root: string, milestones: object): { app: string; template: string } {
	const app = join(root, 'parked-app');
	const template = join(root, 'parked-template');
	for (const repo of [app, template]) removePath(repo, '.aidd');
	const inTemplate: Record<string, [status: string, milestone: string]> = {
		'open-by-name': ['backlog', 'v0.2'],
		'open-by-place': ['backlog', 'v3.9'],
		'waiting-before': ['completed', 'v3.9'],
		'waiting-there': ['backlog', 'v99.0'],
	};
	for (const [id, [status]] of Object.entries(inTemplate)) writeRecord(template, id, status);
	writeRecord(app, 'waiting-before', 'backlog');
	writeJson(template, 'package.json', { name: 'spernakit', version: TEMPLATE_VERSION });
	writeJson(template, ROADMAP, {
		features: Object.fromEntries(
			Object.entries(inTemplate).map(([id, [, milestone]]) => [
				id,
				{ dependencies: [], milestone },
			]),
		),
		milestones: TEMPLATE,
	});
	writeJson(app, 'package.json', {
		name: 'app',
		spernakit_version: TEMPLATE_VERSION,
		version: '0.2.4',
	});
	writeJson(app, ROADMAP, {
		features: {
			'waiting-before': { dependencies: [], milestone: Object.keys(milestones).at(-1) },
		},
		milestones,
	});
	return { app, template };
}

function placedIn(app: string): string {
	const { features } = readJson(app, ROADMAP) as unknown as Roadmap;
	return Object.entries(features)
		.map(([id, row]) => `${id}=${String(row?.milestone)}`)
		.sort()
		.join();
}

export function expectParkedPlacement(root: string): void {
	const own = writePair(root, { ...OWN, ...PARKED });
	const plan = parsePlan(runSync(own.template, ['--app', own.app, '--check', '--json']).stdout);
	assert(
		plan.entries.filter(({ milestoneRung }) => milestoneRung === 'parked').length === 3,
		`The plan must name the rule for each parked record: ${JSON.stringify(plan.entries)}`,
	);
	const run = runSync(own.template, ['--app', own.app]);
	assert(
		run.exitCode === 0 && run.text.includes('milestone: v99.0 [parked]'),
		`The report must name the rule:\n${run.text}`,
	);
	assert(
		placedIn(own.app) ===
			'open-by-name=v99.0,open-by-place=v99.0,waiting-before=v0.2,waiting-there=v99.0',
		`Open ones are parked, and a completed one leaves v99.0: ${placedIn(own.app)}`,
	);

	const plain = writePair(root, OWN);
	runSync(plain.template, ['--app', plain.app]);
	assert(
		placedIn(plain.app) ===
			'open-by-name=v0.2,open-by-place=v0.3,waiting-before=v0.2,waiting-there=v0.3',
		`Without v99.0, name, place and the last milestone decide: ${placedIn(plain.app)}`,
	);
	const milestones = (): string =>
		Object.keys((readJson(plain.app, ROADMAP) as unknown as Roadmap).milestones).join();
	assert(milestones() === Object.keys(OWN).join(), `v99.0 must not be added: ${milestones()}`);

	removePath(plain.app, ROADMAP);
	runSync(plain.template, ['--app', plain.app]);
	assert(
		milestones() === 'v0.2,v3.9' && placedIn(plain.app).includes('waiting-there=v0.2'),
		`A seeded roadmap has no v99.0 either: ${milestones()} ${placedIn(plain.app)}`,
	);
}
