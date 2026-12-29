/** Made-up packages through the real compiler: whose types does the throwaway app of the route test read? */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { probeTypePaths } from './probe-type-paths.ts';

const OLD = "export declare const from: 'old types';\n";
const own = (from: string): string => `export declare const from: '${from}';\n`;
const manifest = (rest: object): string => JSON.stringify({ version: '1.0.0', ...rest });

/** Each package has an outdated @types package beside it, but for inner (none) and untyped (nothing else). */
const FILES: Record<string, string> = {
	'back/@scope/tool/lib/main.d.ts': own('scoped'),
	'back/@scope/tool/package.json': manifest({ exports: { types: './lib/main.d.ts' } }),
	'back/@types/bare/index.d.ts': OLD,
	'back/@types/beside/index.d.ts': OLD,
	'back/@types/beside/lib/part/index.d.ts': OLD,
	'back/@types/condition/index.d.ts': OLD,
	'back/@types/ending/index.d.ts': OLD,
	'back/@types/program/index.d.ts': OLD,
	'back/@types/scope__tool/index.d.ts': OLD,
	'back/@types/untyped/index.d.ts': own('only @types'),
	'back/bare/index.d.ts': own('bare index'),
	'back/bare/package.json': manifest({}),
	'back/beside/dist/index.d.ts': own('beside the program'),
	'back/beside/dist/part.d.ts': own('beside the part'),
	'back/beside/package.json': manifest({
		exports: {
			'.': { import: './dist/index.js' },
			'./lib/part': { import: './dist/part.js' },
		},
	}),
	'back/both/index.d.ts': own('backend first'),
	'back/both/package.json': manifest({ types: './index.d.ts' }),
	'back/condition/package.json': manifest({
		exports: { '.': { import: { default: './index.js', types: './types/main.d.ts' } } },
	}),
	'back/condition/types/main.d.ts': own('types condition'),
	'back/ending/package.json': manifest({ types: './types/main' }),
	'back/ending/types/main.d.ts': own('no ending'),
	'back/inner/dist/part.d.ts': own('inner part'),
	'back/inner/package.json': manifest({
		exports: { './lib/part': { import: './dist/part.js' } },
	}),
	'back/program/lib/main.d.ts': own('beside main'),
	'back/program/package.json': manifest({ main: 'lib/main.js' }),
	'back/untyped/package.json': manifest({ main: './index.js' }),
	'package.json': manifest({ dependencies: { inner: '1.0.0' } }),
	'root/@types/both/index.d.ts': OLD,
	'root/both/index.d.ts': own('root folder'),
	'root/both/package.json': manifest({ types: './index.d.ts' }),
};

const EXPECTED: [module: string, types: string][] = [
	['beside', 'beside the program'],
	['beside/lib/part', 'beside the part'],
	['condition', 'types condition'],
	['both', 'backend first'],
	['@scope/tool', 'scoped'],
	['program', 'beside main'],
	['bare', 'bare index'],
	['ending', 'no ending'],
	['untyped', 'only @types'],
	['inner/lib/part', 'inner part'],
];

/**
 * @param assert - Collects what isn't as it should be
 * @param tsc - The path of the pinned compiler
 */
function assertProbeTypePaths(
	assert: (condition: boolean, message: string) => void,
	tsc: string,
): void {
	const dir = mkdtempSync(join(tmpdir(), 'probe-type-paths-'));
	try {
		for (const [file, text] of Object.entries(FILES)) {
			mkdirSync(dirname(join(dir, file)), { recursive: true });
			writeFileSync(join(dir, file), text);
		}
		const lines = EXPECTED.map(
			([module, types], index) =>
				`import { from as from${String(index)} } from '${module}';\nexport const is${String(index)}: '${types}' = from${String(index)};\n`,
		);
		mkdirSync(join(dir, 'app'));
		writeFileSync(join(dir, 'app/main.ts'), lines.join(''));
		const compilerOptions = {
			module: 'ESNext',
			moduleResolution: 'bundler',
			noEmit: true,
			paths: probeTypePaths([join(dir, 'back'), join(dir, 'root')]),
			strict: true,
			types: [],
		};
		writeFileSync(
			join(dir, 'app/tsconfig.json'),
			JSON.stringify({ compilerOptions, files: ['main.ts'] }),
		);
		const run = Bun.spawnSync(['bun', tsc, '-p', join(dir, 'app')], { windowsHide: true });
		assert(
			run.exitCode === 0,
			`4: the probe should read the types that the real build reads:\n${run.stdout.toString()}${run.stderr.toString()}`,
		);
	} finally {
		rmSync(dir, { force: true, recursive: true });
	}
}

export { assertProbeTypePaths };
