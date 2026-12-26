#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { renderNotices } from './lib/third-party-licenses/notices-doc.ts';
import { bunLicenseTagError } from './lib/third-party-licenses/runtime-materials.ts';
import { collectVendoredMaterials } from './lib/third-party-licenses/vendored.ts';

await collectVendoredMaterials(resolve('.'));
const temp = mkdtempSync(join(tmpdir(), 'spernakit-vendored-license-'));
mkdirSync(join(temp, 'frontend', 'src', 'components', 'ui'), { recursive: true });
mkdirSync(join(temp, 'licenses'), { recursive: true });
writeFileSync(join(temp, 'frontend', 'src', 'components', 'ui', 'button.tsx'), 'export {};');
writeFileSync(join(temp, 'licenses', 'MIT.txt'), 'MIT fixture');
const revision = 'a'.repeat(40);
const record = {
	materials: [
		{
			copyright: 'fixture',
			includedPaths: ['frontend/src/components/ui/button.tsx'],
			licenseFile: 'licenses/MIT.txt',
			localModificationPolicy: 'fixture policy',
			name: 'shadcn/ui',
			sourceUrl: `https://example.test/repository/tree/${revision}/ui`,
			spdx: 'MIT',
			upstreamRevision: revision,
		},
	],
};
writeFileSync(join(temp, 'licenses', 'vendored-materials.json'), JSON.stringify(record));
await collectVendoredMaterials(temp);

writeFileSync(join(temp, 'frontend', 'src', 'components', 'ui', 'new.tsx'), 'export {};');
let rejected = false;
try {
	await collectVendoredMaterials(temp);
} catch {
	rejected = true;
}
if (!rejected) throw new Error('Unrecorded generated UI file did not fail closed');

// Smokestack's delivery is attributed through its lock: a lock with no record row fails, a row
// takes its revision, version and paths from the lock, and a mismatched owner fails.
const lockRoot = mkdtempSync(join(tmpdir(), 'spernakit-vendored-lock-'));
mkdirSync(join(lockRoot, 'frontend', 'src', 'components', 'ui'), { recursive: true });
mkdirSync(join(lockRoot, 'licenses'), { recursive: true });
mkdirSync(join(lockRoot, 'scripts', 'smokestack'), { recursive: true });
writeFileSync(join(lockRoot, 'frontend', 'src', 'components', 'ui', 'button.tsx'), 'export {};');
writeFileSync(join(lockRoot, 'licenses', 'MIT.txt'), 'MIT fixture');
// As in a derived app, whose LICENSE setup replaces with the owner's own terms.
writeFileSync(join(lockRoot, 'LICENSE'), 'Example Owner. All rights reserved.');
writeFileSync(
	join(lockRoot, 'licenses', 'SMOKESTACK-MIT.txt'),
	readFileSync('licenses/SMOKESTACK-MIT.txt', 'utf8'),
);
const lockCommit = 'b'.repeat(40);
const lock = (owner: string) => ({
	commit: lockCommit,
	groups: {
		runner: { files: { 'scripts/smokestack/smokestack.ts': { sha256: 'c'.repeat(64) } } },
	},
	owner,
	version: '9.9.9',
});
writeFileSync(
	join(lockRoot, 'scripts/smokestack/smokestack.lock'),
	JSON.stringify(lock('smokestack')),
);
const shipped = (await Bun.file('licenses/vendored-materials.json').json()) as {
	materials: { licenseFile: string; name: string }[];
};
const smokestackRow = {
	copyright: 'fixture',
	licenseFile: shipped.materials.find((m) => m.name === 'smokestack')?.licenseFile ?? '',
	localModificationPolicy: 'fixture policy',
	lockFile: 'scripts/smokestack/smokestack.lock',
	name: 'smokestack',
	spdx: 'MIT',
};
const writeRecord = (rows: unknown[]): void =>
	writeFileSync(
		join(lockRoot, 'licenses', 'vendored-materials.json'),
		JSON.stringify({ materials: rows }),
	);
/** The collector must refuse, and with the expected reason, so one check cannot satisfy another. */
async function fails(expected: string, message: string): Promise<void> {
	try {
		await collectVendoredMaterials(lockRoot);
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		if (reason.includes(expected)) return;
		throw new Error(`${message}: refused for another reason: ${reason}`, { cause: err });
	}
	throw new Error(message);
}
writeRecord([record.materials[0]]);
await fails('no material names it', 'A smokestack lock with no record row did not fail');
writeRecord([record.materials[0], smokestackRow]);
const attributed = (await collectVendoredMaterials(lockRoot)).find((m) => m.name === 'smokestack');
if (
	attributed?.upstreamRevision !== lockCommit ||
	attributed.deliveredVersion !== '9.9.9' ||
	attributed.includedPaths.join() !== 'scripts/smokestack/smokestack.ts'
) {
	throw new Error(
		'The smokestack row did not take its revision, version and paths from the lock',
	);
}
const notices = renderNotices({
	closure: [],
	elsewhere: [],
	intro: 'fixture',
	title: 'fixture',
	vendoredMaterials: [attributed],
});
if (
	!/Copyright \(c\) \d{4} Phillip Beazley/.test(notices) ||
	!notices.includes('Permission is hereby granted, free of charge') ||
	notices.includes('All rights reserved')
) {
	throw new Error(`The smokestack notice is not its own MIT text:\n${notices}`);
}
rmSync(join(lockRoot, 'licenses', 'SMOKESTACK-MIT.txt'));
await fails('SMOKESTACK-MIT.txt', 'A missing smokestack notice did not fail');
writeFileSync(
	join(lockRoot, 'licenses', 'SMOKESTACK-MIT.txt'),
	readFileSync('licenses/SMOKESTACK-MIT.txt', 'utf8'),
);
writeFileSync(
	join(lockRoot, 'scripts/smokestack/smokestack.lock'),
	JSON.stringify(lock('someone-else')),
);
await fails(
	'is owned by someone-else',
	'A lock owned by something other than its row did not fail',
);
// Restore the valid owner, so the next case can fail only for the reason it tests.
writeFileSync(
	join(lockRoot, 'scripts/smokestack/smokestack.lock'),
	JSON.stringify(lock('smokestack')),
);
writeRecord([record.materials[0], { ...smokestackRow, upstreamRevision: lockCommit }]);
await fails(
	'so upstreamRevision comes from the lock',
	'A lock-backed row that also states its own revision did not fail',
);
try {
	rmSync(lockRoot, { force: true, recursive: true });
} catch {
	// Best-effort cleanup of a content-free synthetic tree.
}

// The Bun notice records its upstream tag; only the packageManager pin moving must fail it.
if ((await bunLicenseTagError(resolve('.'), '1.4.5')) !== null) {
	throw new Error('The shipped BUN-LICENSE.md does not record tag bun-v1.4.5');
}
writeFileSync(
	join(temp, 'licenses', 'BUN-LICENSE.md'),
	'Source: the `LICENSE.md` of oven-sh/bun at tag `bun-v1.4.5`\n\nBun itself is MIT-licensed.\n',
);
if ((await bunLicenseTagError(temp, '1.4.5')) !== null) {
	throw new Error('A notice whose tag matches the pin was refused');
}
if (!(await bunLicenseTagError(temp, '1.4.6'))?.includes('bun-v1.4.5')) {
	throw new Error('A packageManager pin that moved past the notice tag did not fail');
}
writeFileSync(join(temp, 'licenses', 'BUN-LICENSE.md'), 'Bun itself is MIT-licensed.\n');
if (!(await bunLicenseTagError(temp, '1.4.5'))?.includes('Source line')) {
	throw new Error('A notice with no Source line did not fail');
}
try {
	rmSync(temp, { force: true, recursive: true });
} catch {
	// Best-effort cleanup of a content-free synthetic tree.
}
console.log(
	'[OK] vendored UI provenance is immutable and rejects unrecorded generated files; the Bun notice tag matches the pin',
);
