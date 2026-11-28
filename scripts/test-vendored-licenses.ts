#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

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
