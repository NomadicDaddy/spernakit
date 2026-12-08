/**
 * The source text scripts/test-domain-route-aggregator.ts writes into an app initialized from
 * HEAD: the application aggregator DEVELOPMENT.md describes, the one-line change to domain.ts that
 * mounts it, and a type probe over the real `ReturnType<typeof createApiApp>`.
 */

const FIXTURE_GROUP_COUNT = 12;

function groupName(group: number): string {
	return `fixtureGroup${String(group).padStart(2, '0')}`;
}

/**
 * backend/src/routes/app.ts for the probe app: twelve literal route groups in one typed chain, the
 * way an application keeps its own groups.
 *
 * @returns The file's source text
 */
function appRoutesSource(): string {
	const groups: string[] = [];
	const uses: string[] = [];
	for (let group = 1; group <= FIXTURE_GROUP_COUNT; group++) {
		const prefix = `/fx${String(group).padStart(2, '0')}`;
		groups.push(
			`const ${groupName(group)} = new Elysia({ prefix: '${prefix}' }).get('/', () => ({ group: ${String(group)} as const }));`,
		);
		uses.push(`\t.use(${groupName(group)})`);
	}
	return [
		"import { Elysia } from 'elysia';",
		'',
		...groups,
		'',
		"const appRoutes = new Elysia({ name: 'app-routes' })",
		`${uses.join('\n')};`,
		'',
		'export { appRoutes };',
		'',
	].join('\n');
}

/**
 * Blank out comments, keeping every other character (and every newline) at its offset, so a search
 * over the result sees only code and its positions map straight back onto the source. String
 * literals are skipped whole, so a `//` inside one is not read as a comment.
 *
 * @param source - TypeScript source text
 * @returns The source with each comment character replaced by a space
 */
function maskComments(source: string): string {
	const out = source.split('');
	let index = 0;
	while (index < source.length) {
		const pair = source.slice(index, index + 2);
		const char = source.charAt(index);
		if (pair === '//' || pair === '/*') {
			const close = pair === '//' ? '\n' : '*/';
			const found = source.indexOf(close, index + 2);
			const end = found === -1 ? source.length : found + (pair === '//' ? 0 : 2);
			for (let at = index; at < end; at++) if (out[at] !== '\n') out[at] = ' ';
			index = end;
		} else if (char === "'" || char === '"' || char === '`') {
			index++;
			while (index < source.length && source.charAt(index) !== char) {
				index += source.charAt(index) === '\\' ? 2 : 1;
			}
			index++;
		} else {
			index++;
		}
	}
	return out.join('');
}

/**
 * Apply the documented extension to a copy of domain.ts: import the app aggregator and mount it
 * with one more .use() at the end of the domainRoutes chain.
 *
 * Only code inside the `const domainRoutes = ...;` statement counts; comments are ignored. The
 * chain must mount workspaceRoutes, the template's last group, exactly once. A derived app may
 * mount its own groups after it, as the documented pattern allows, so the fixture's .use() goes
 * just before the statement's semicolon, after the chain's last real call. A derived app that has
 * already mounted its own routes/app.ts is returned unchanged; the probe then replaces that app.ts
 * with the fixture's twelve groups.
 *
 * @param domainSource - The probe app's backend/src/routes/domain.ts
 * @returns The extended source, or null when the chain is missing or has no workspaceRoutes
 */
function extendDomainSource(domainSource: string): null | string {
	const code = maskComments(domainSource);
	const start = code.search(/\bconst domainRoutes\s*=/);
	const endAt = start === -1 ? -1 : code.indexOf(';', start);
	if (endAt === -1) return null;
	const chain = code.slice(start, endAt);
	if (chain.match(/\.use\(\s*workspaceRoutes\s*\)/g)?.length !== 1) return null;
	const appImport = "import { appRoutes } from './app.ts';\n";
	if (code.includes(appImport) && /\.use\(\s*appRoutes\s*\)/.test(chain)) return domainSource;
	const extended = `${domainSource.slice(0, endAt)}\n\t.use(appRoutes)${domainSource.slice(endAt)}`;
	return extended.replace(
		"import { Elysia } from 'elysia';\n",
		() => "import { Elysia } from 'elysia';\n\nimport { appRoutes } from './app.ts';\n",
	);
}

/**
 * backend/src/domain-route-probe.ts: type assertions over the composed API type. The two
 * `@ts-expect-error` lines are the control: if a route's type were any or missing, the wrong
 * assertion would hold, the directive would be unused, and the typecheck would fail.
 *
 * @returns The file's source text
 */
function probeSource(): string {
	return [
		"import type { createApiApp } from './create-api-app.ts';",
		'',
		"type Routes = ReturnType<typeof createApiApp>['~Routes']['api']['v1'];",
		'type IsAny<T> = 0 extends 1 & T ? true : false;',
		'type Expect<T extends true> = T;',
		'',
		'export type AppRoutesNotAny = Expect<IsAny<Routes> extends false ? true : false>;',
		"export type KeepsTemplateRoute = Expect<'tasks' extends keyof Routes ? true : false>;",
		'export type KeepsFirstAppRoute = Expect<',
		"\tRoutes['fx01']['get']['response'][200] extends { group: 1 } ? true : false",
		'>;',
		'export type KeepsLastAppRoute = Expect<',
		"\tRoutes['fx12']['get']['response'][200] extends { group: 12 } ? true : false",
		'>;',
		'// @ts-expect-error The last app route answers group 12, so this must not hold.',
		"export type WrongResponseFails = Expect<Routes['fx12']['get']['response'][200] extends { group: 13 } ? true : false>;",
		'// @ts-expect-error No route named fx13 exists.',
		"export type MissingRouteFails = Routes['fx13'];",
		'',
	].join('\n');
}

export { appRoutesSource, extendDomainSource, FIXTURE_GROUP_COUNT, probeSource };
