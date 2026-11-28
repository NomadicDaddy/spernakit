import { join } from 'node:path';
import { exit } from 'node:process';

const REQUIRED_RUNTIME_LICENSE_FILES = [
	'licenses/BUN-LICENSE.md',
	'licenses/GPL-2.0.txt',
	'licenses/GPL-3.0.txt',
	'licenses/LGPL-2.0.txt',
	'licenses/LGPL-2.1.txt',
	'licenses/LGPL-3.0.txt',
	'licenses/CONTAINER-DISTRIBUTION.md',
	'licenses/base-image-packages.md',
];

/**
 * Why licenses/BUN-LICENSE.md does not match the pinned Bun, or null when it does. Its first line
 * names the upstream tag it was copied from (`bun-v<version>`); a notice from another release can
 * carry a different relink recipe or library list from the runtime the image ships.
 *
 * @param root - The repository root
 * @param bunVersion - The Bun version pinned by package.json packageManager
 * @returns The mismatch to report, or null
 */
export async function bunLicenseTagError(root: string, bunVersion: string): Promise<null | string> {
	const text = await Bun.file(join(root, 'licenses/BUN-LICENSE.md')).text();
	const firstLine = text.split('\n', 1)[0] ?? '';
	const tag = /`bun-v([^`]+)`/.exec(firstLine)?.[1];
	if (!tag) {
		return 'licenses/BUN-LICENSE.md must start with a Source line naming the `bun-v<version>` tag it was copied from';
	}
	if (tag !== bunVersion) {
		return `licenses/BUN-LICENSE.md was copied from bun-v${tag}, but package.json packageManager pins Bun ${bunVersion}: copy LICENSE.md from tag bun-v${bunVersion}`;
	}
	return null;
}

export async function assertRuntimeLicenseFiles(root: string, bunVersion: string): Promise<void> {
	const missing: string[] = [];
	for (const path of REQUIRED_RUNTIME_LICENSE_FILES) {
		if (!(await Bun.file(join(root, path)).exists())) missing.push(path);
	}

	if (missing.length > 0) {
		console.error('Required runtime license material is missing:');
		for (const path of missing) console.error(`  - ${path}`);
		exit(1);
	}

	const tagError = await bunLicenseTagError(root, bunVersion);
	if (tagError) {
		console.error(tagError);
		exit(1);
	}

	const guidance = await Bun.file(join(root, 'licenses/CONTAINER-DISTRIBUTION.md')).text();
	const requiredGuidanceTerms = [
		'not a corresponding-source offer',
		'derived project',
		'complete corresponding source',
		'rebuild or relink Bun',
	];
	const missingTerms = requiredGuidanceTerms.filter((term) => !guidance.includes(term));
	if (missingTerms.length > 0) {
		console.error('licenses/CONTAINER-DISTRIBUTION.md is missing required guidance:');
		for (const term of missingTerms) console.error(`  - ${term}`);
		exit(1);
	}
}
