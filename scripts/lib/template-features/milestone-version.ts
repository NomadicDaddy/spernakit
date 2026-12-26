/**
 * Which milestone a version belongs to, by the rule aidd's roadmap check uses
 * (shared/src/metadata/roadmap-milestones/version-mapping.ts): a milestone named `v1.2` or `v1.2.3`
 * starts at that version and lasts until the next one. Any other name, such as `MVP`, is no version.
 */
import type { RoadmapMilestone } from './types.ts';

type Version = readonly [major: number, minor: number, patch: number];

function toVersion(match: null | RegExpExecArray): null | Version {
	return match && [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

const milestoneStart = (name: string): null | Version =>
	toVersion(/^v(\d+)\.(\d+)(?:\.(\d+))?$/.exec(name));

/** An app version, whose `-prerelease` or `+build` suffix doesn't count. */
const parseVersion = (version: null | string): null | Version =>
	toVersion(/^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$/.exec(version?.trim() ?? ''));

const compare = (a: Version, b: Version): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * Whether a milestone starts after the app's version.
 * @returns False for a milestone that names no version, null when the app's version can't be read
 */
export function isAboveVersion(milestone: string, appVersion: null | string): boolean | null {
	const start = milestoneStart(milestone);
	if (start === null) return false;
	const version = parseVersion(appVersion);
	return version && compare(start, version) > 0;
}

/**
 * The milestone the app's version is in: the latest one that has started. Before all of them it is
 * the first one, by priority, that names no version.
 * @returns The name, or null when no milestone fits or the version can't be read
 */
export function milestoneAtVersion(
	milestones: Record<string, RoadmapMilestone>,
	appVersion: null | string,
): null | string {
	const version = parseVersion(appVersion);
	if (version === null) return null;
	let latest: { name: string; start: Version } | null = null;
	for (const name of Object.keys(milestones)) {
		const start = milestoneStart(name);
		if (start === null || compare(start, version) > 0) continue;
		if (latest === null || compare(start, latest.start) > 0) latest = { name, start };
	}
	if (latest !== null) return latest.name;
	const unversioned = Object.keys(milestones)
		.filter((name) => milestoneStart(name) === null)
		.sort((a, b) => {
			const byPriority =
				(milestones[a]?.priority ?? Infinity) - (milestones[b]?.priority ?? Infinity);
			return byPriority || a.localeCompare(b);
		});
	return unversioned[0] ?? null;
}
