/**
 * The changelog side of scripts/release-notes.ts: which CHANGELOG.md sections a template release
 * carries. Kept apart so the script stays under the line cap and the rule can be tested directly.
 */

/** A dated version heading in the changelog, capturing its version. */
const VERSION_HEADING = /^## \[(\d+\.\d+\.\d+)]/;

/**
 * A tag without its leading v.
 * @param tag A release tag such as v3.53.5.
 * @returns The version, such as 3.53.5.
 */
export function stripV(tag: string): string {
	return tag.startsWith('v') ? tag.slice(1) : tag;
}

/**
 * The release before `tag` among the version tags on origin. A tag that is only in a clone was
 * never published, so readers can't compare against it and its changes still belong in the notes.
 * The order is by version and not by date: a patch tagged after a later minor would otherwise be
 * picked as the predecessor and silently widen the range.
 * @param refs What git ls-remote --tags printed, newest version first.
 * @param tag The release tag, which origin may not have yet.
 * @returns The preceding tag, or null when there is none.
 */
export function precedingVersionTag(refs: string, tag: string): null | string {
	const tags = refs
		.split('\n')
		.map((line) => line.split('refs/tags/')[1]?.trim() ?? '')
		.filter((name) => /^v?\d+\.\d+\.\d+/.test(name));
	// A tag that isn't there yet is the next release, so the newest one precedes it.
	return tags[tags.indexOf(tag) + 1] ?? null;
}

/**
 * The changelog sections a release carries: from the tagged version's heading down to, but not
 * including, the predecessor's, with headings and text unchanged and in order. The changelog's
 * dated headings are the release's record (R5), so a change shipped under a build- or chore-typed
 * commit is listed as its section records it, and a commit the changelog leaves out is not.
 * @param changelog The CHANGELOG.md text as of the tagged commit.
 * @param tag The release tag.
 * @param previous The predecessor release tag.
 * @returns The sections, ending in one newline.
 */
export function renderChangelogRange(changelog: string, tag: string, previous: string): string {
	const lines = changelog.split(/\r?\n/);
	const headingAt = (version: string): number =>
		lines.findIndex((line) => VERSION_HEADING.exec(line)?.[1] === version);
	const start = headingAt(stripV(tag));
	if (start === -1) throw new Error(`CHANGELOG.md has no entry for ${stripV(tag)}.`);
	const end = headingAt(stripV(previous));
	if (end === -1) {
		throw new Error(`CHANGELOG.md has no entry for the previous release ${stripV(previous)}.`);
	}
	if (end <= start) {
		throw new Error(
			`CHANGELOG.md lists ${stripV(previous)} above ${stripV(tag)}, so the range is empty.`,
		);
	}
	return `${lines.slice(start, end).join('\n').trim()}\n`;
}
