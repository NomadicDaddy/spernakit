/**
 * Where a throwaway app without node_modules finds the types of this checkout's packages.
 *
 * TypeScript takes a package's own types before an @types package beside it. A `paths` match skips that rule and
 * knows nothing of a package's `exports`, so an outdated @types package would win: nodemailer brings its own types
 * from version 10 on, and an app may still have @types/nodemailer 8. Without an @types package, an inner module such as
 * nodemailer/lib/addressparser is found through `exports` alone, so the packages that a manifest names count, too.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

type ExportTarget = { [condition: string]: ExportTarget } | null | string;

const slashes = (path: string): string => path.replaceAll('\\', '/');

/** The declaration that an entry of `exports` names itself, or the one beside its program file. */
function declarationOf(root: string, target: ExportTarget | undefined): string | undefined {
	if (typeof target === 'string') {
		const file = join(root, target.replace(/\.([cm]?)js$/, '.d.$1ts'));
		return /\.d\.[cm]?ts$/.test(file) && existsSync(file) ? slashes(file) : undefined;
	}
	if (!target) return undefined;
	for (const condition of ['types', 'import', 'default']) {
		const found = declarationOf(root, target[condition]);
		if (found) return found;
	}
	return undefined;
}

/** Without `exports`: the named declaration, with or without its ending, then the one beside the program, then index. */
function mainDeclarationOf(root: string, names: (string | undefined)[]): string | undefined {
	for (const name of [...names, 'index']) {
		if (!name) continue;
		const own =
			declarationOf(root, name) ??
			declarationOf(root, `${name}.d.ts`) ??
			declarationOf(root, `${name}/index.d.ts`);
		if (own) return own;
	}
	return undefined;
}

function pathsOfPackage(name: string, root: string): Record<string, string[]> {
	const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
		exports?: ExportTarget;
		main?: string;
		types?: string;
		typings?: string;
	};
	const { exports, main, types, typings } = manifest;
	if (exports === undefined || exports === null) {
		const own = mainDeclarationOf(root, [types, typings, main]);
		return own ? { [`${name}/*`]: [`${slashes(root)}/*`], [name]: [own] } : {};
	}
	const entries =
		typeof exports === 'string' || !Object.keys(exports).some((key) => key.startsWith('.'))
			? { '.': exports }
			: exports;
	return Object.fromEntries(
		Object.entries(entries).flatMap(([entry, target]) => {
			const own = declarationOf(root, target);
			return own ? [[`${name}${entry.slice(1)}`, [own]]] : [];
		}),
	);
}

/** The packages that the manifest beside a node_modules folder names. */
function dependenciesBeside(folder: string): string[] {
	const file = join(dirname(folder), 'package.json');
	if (!existsSync(file)) return [];
	const { dependencies, devDependencies } = JSON.parse(readFileSync(file, 'utf8')) as {
		dependencies?: Record<string, string>;
		devDependencies?: Record<string, string>;
	};
	return Object.keys({ ...dependencies, ...devDependencies });
}

/**
 * The `paths` of the throwaway app's tsconfig.
 *
 * @param dependencyFolders - The node_modules folders, the one that counts first at the front
 * @returns The own types of each package that a manifest names or an @types package lies beside, then the @types
 *   folders, then the packages
 */
function probeTypePaths(dependencyFolders: string[]): Record<string, string[]> {
	const paths: Record<string, string[]> = {
		'*': ['/@types/*', '/*'].flatMap((end) =>
			dependencyFolders.map((dir) => `${slashes(dir)}${end}`),
		),
	};
	const typed = dependencyFolders
		.map((dir) => join(dir, '@types'))
		.filter((dir) => existsSync(dir))
		.flatMap((dir) => readdirSync(dir))
		.map((name) => (name.includes('__') ? `@${name.replace('__', '/')}` : name));
	for (const name of new Set([...typed, ...dependencyFolders.flatMap(dependenciesBeside)])) {
		const root = dependencyFolders
			.map((dir) => join(dir, name))
			.find((dir) => existsSync(join(dir, 'package.json')));
		if (root) Object.assign(paths, pathsOfPackage(name, root));
	}
	return paths;
}

export { probeTypePaths };
