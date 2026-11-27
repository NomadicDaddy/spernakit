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
