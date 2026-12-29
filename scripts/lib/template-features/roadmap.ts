/**
 * Merging the template's roadmap entries into an app's own `.aidd/roadmap.json`.
 *
 * The split of authority is deliberate and narrow:
 *
 *   milestones            never touched. Names are app-owned vocabulary — the template says `MVP`,
 *                         g5 says `mvp-foundation` — and renaming or adding one rewrites how the
 *                         app's own work is organised. The single exception is an app with no
 *                         roadmap at all, where the template's block is the seed.
 *   features.dependencies template-authoritative. This is the repair for the dependency edges apps
 *                         have lost: `applyRoadmap` reads its edge list from here, so a correct
 *                         roadmap makes the next apply RESTORE edges instead of erasing them.
 *   features.milestone    app-authoritative wherever the entry already exists. Only a brand-new
 *                         entry needs a milestone chosen, and it is resolved through a ladder whose
 *                         rung is reported, because guessing in bulk is a thing a human must see.
 *                         A completed record is the exception, new or not: it never stays in a
 *                         milestone above the app's version, unless the app stamped it.
 *                         A new record that is still open goes to the parked milestone, if the app
 *                         has one: the template builds it, so it must not wait among the app's work.
 *
 * A milestone is never invented. An entry naming a milestone the app does not define makes aidd's
 * `roadmap:apply` abort the app's ENTIRE run, so an unresolvable milestone fails the sync instead.
 */

import type {
	FeatureCorpus,
	FeaturePlanEntry,
	MilestoneRung,
	RoadmapDocument,
	RoadmapEntry,
	RoadmapMilestone,
} from './types.ts';

import { isAboveVersion, milestoneAtVersion } from './milestone-version.ts';
import { isEphemeralDir, isTemplateProcessDir } from './source.ts';

/** Where an app keeps records that wait for somebody else. The sync never adds it to a roadmap. */
const PARKED_MILESTONE = 'v99.0';

export interface MilestoneChoice {
	/** The milestone the app had the record in, when the sync moves it. */
	from?: string;
	milestone: string;
	rung: MilestoneRung;
}

/**
 * Map the template's milestone name onto one the app actually defines.
 *
 * exact -> the app uses the same name. priority -> exactly one app milestone sits at the template
 * milestone's priority, so the correspondence is unambiguous. current -> the app's highest-numbered
 * milestone, matching the rule bug2feature already uses for untargeted work. none -> the app defines
 * no milestones, which is not a guess the sync is allowed to make.
 */
export function resolveMilestone(
	templateMilestone: string | undefined,
	templateMilestones: Record<string, RoadmapMilestone>,
	appMilestones: Record<string, RoadmapMilestone>,
): MilestoneChoice | null {
	const appNames = Object.keys(appMilestones).sort();
	if (appNames.length === 0) return null;

	if (templateMilestone !== undefined && Object.hasOwn(appMilestones, templateMilestone)) {
		return { milestone: templateMilestone, rung: 'exact' };
	}

	const templatePriority =
		templateMilestone === undefined
			? undefined
			: templateMilestones[templateMilestone]?.priority;
	if (typeof templatePriority === 'number') {
		const matches = appNames.filter(
			(name) => appMilestones[name]?.priority === templatePriority,
		);
		const only = matches[0];
		if (matches.length === 1 && only !== undefined) {
			return { milestone: only, rung: 'priority' };
		}
	}

	// Ties resolve to the alphabetically first name purely so two runs agree with each other.
	let current = appNames[0] as string;
	for (const name of appNames) {
		const priority = appMilestones[name]?.priority ?? 0;
		if (priority > (appMilestones[current]?.priority ?? 0)) current = name;
	}
	return { milestone: current, rung: 'current' };
}

/** Template edges, minus any pointing at a process artifact — a capability never depends on one. */
function templateDependencies(templateEntry: RoadmapEntry): string[] | undefined {
	if (!Object.hasOwn(templateEntry, 'dependencies')) return undefined;
	const raw = templateEntry.dependencies;
	if (!Array.isArray(raw)) return [];
	return raw.filter(
		(name): name is string =>
			typeof name === 'string' && !isEphemeralDir(name) && !isTemplateProcessDir(name),
	);
}

export interface RoadmapMergeInput {
	app: FeatureCorpus;
	/** The app's own version, or null when its package.json gives none. */
	appVersion: null | string;
	entries: FeaturePlanEntry[];
	template: FeatureCorpus;
}

export interface RoadmapMergeResult {
	changed: boolean;
	/** Milestone chosen for each roadmap entry the sync creates or moves, with its rung. */
	created: Map<string, MilestoneChoice>;
	errors: string[];
	roadmap: null | RoadmapDocument;
}

function seedRoadmap(template: RoadmapDocument, corpus: FeatureCorpus): RoadmapDocument {
	const seeded = structuredClone(template);
	seeded.features = {};
	delete seeded.milestones[PARKED_MILESTONE];
	for (const dirName of corpus.dirs) {
		if (isEphemeralDir(dirName) || isTemplateProcessDir(dirName)) continue;
		const templateEntry = template.features[dirName];
		if (templateEntry === undefined) continue;
		const dependencies = templateDependencies(templateEntry);
		const milestone =
			templateEntry.milestone === PARKED_MILESTONE
				? resolveMilestone(undefined, {}, seeded.milestones)?.milestone
				: templateEntry.milestone;
		seeded.features[dirName] = {
			...templateEntry,
			...(milestone === undefined ? {} : { milestone }),
			...(dependencies === undefined ? {} : { dependencies }),
		};
	}
	return seeded;
}

/**
 * Where a completed record belongs when `milestone` is above the app's version. aidd reports such a
 * record until someone moves it by hand, and the template can't stamp the app's own releases.
 * @returns The move, null when the record stays, or what stops the sync
 */
function moveToAppVersion(
	dirName: string,
	milestone: string,
	input: RoadmapMergeInput,
	milestones: Record<string, RoadmapMilestone>,
): MilestoneChoice | null | string {
	if (input.template.features.get(dirName)?.['status'] !== 'completed') return null;
	if (input.app.features.get(dirName)?.['shippedVersion'] !== undefined) return null;
	const above = isAboveVersion(milestone, input.appVersion);
	if (above === false) return null;
	const target = above === null ? null : milestoneAtVersion(milestones, input.appVersion);
	if (target !== null) return { milestone: target, rung: 'version' };
	const version = input.appVersion ?? 'which package.json does not give';
	return `'${dirName}' is completed, but no milestone fits it at the app's version (${version}); '${milestone}' is later.`;
}

export function mergeRoadmap(input: RoadmapMergeInput): RoadmapMergeResult {
	const { app, entries, template } = input;
	const errors: string[] = [];
	const created = new Map<string, MilestoneChoice>();
	const templateRoadmap = template.roadmap;

	if (templateRoadmap === null) {
		errors.push('The template has no .aidd/roadmap.json, so synced records would be unmapped.');
		return { changed: false, created, errors, roadmap: null };
	}

	// No roadmap at all is the init case: the app has no milestone vocabulary to protect yet, so
	// the template's becomes the starting point. Every later sync merges into it instead.
	if (app.roadmap === null) {
		return {
			changed: true,
			created,
			errors,
			roadmap: seedRoadmap(templateRoadmap, template),
		};
	}

	const before = structuredClone(app.roadmap);
	const next = structuredClone(app.roadmap);

	for (const entry of entries) {
		if (entry.action === 'pruned') {
			// An entry left behind for a deleted directory is a hard error inside `roadmap:apply`.
			delete next.features[entry.dirName];
			continue;
		}
		if (entry.action === 'prune-blocked') continue;

		const templateEntry = templateRoadmap.features[entry.dirName];
		if (templateEntry === undefined) {
			errors.push(`The template roadmap has no entry for '${entry.dirName}'.`);
			continue;
		}

		const dependencies = templateDependencies(templateEntry);
		const existing = next.features[entry.dirName];
		if (existing !== undefined) {
			const from = existing.milestone;
			const move =
				typeof from === 'string'
					? moveToAppVersion(entry.dirName, from, input, next.milestones)
					: null;
			if (typeof move === 'string') {
				errors.push(move);
				continue;
			}
			if (move !== null && from !== undefined) created.set(entry.dirName, { ...move, from });
			next.features[entry.dirName] = {
				...existing,
				...(dependencies === undefined ? {} : { dependencies }),
				...(move === null ? {} : { milestone: move.milestone }),
			};
			continue;
		}

		const isOpen = template.features.get(entry.dirName)?.['status'] !== 'completed';
		const isParked = isOpen && Object.hasOwn(next.milestones, PARKED_MILESTONE);
		const named =
			typeof templateEntry.milestone === 'string' ? templateEntry.milestone : undefined;
		const choice: MilestoneChoice | null = isParked
			? { milestone: PARKED_MILESTONE, rung: 'parked' }
			: resolveMilestone(named, templateRoadmap.milestones, next.milestones);
		if (choice === null) {
			errors.push(
				`'${entry.dirName}' needs a milestone but the app's roadmap defines none; add at least one milestone before syncing.`,
			);
			continue;
		}
		const move = moveToAppVersion(entry.dirName, choice.milestone, input, next.milestones);
		if (typeof move === 'string') {
			errors.push(move);
			continue;
		}
		const placed = move ?? choice;
		created.set(entry.dirName, placed);
		next.features[entry.dirName] = {
			milestone: placed.milestone,
			...(dependencies === undefined ? {} : { dependencies }),
		};
	}

	return { changed: !Bun.deepEquals(before, next), created, errors, roadmap: next };
}
