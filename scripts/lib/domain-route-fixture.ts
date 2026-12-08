/**
 * The source text scripts/test-domain-route-aggregator.ts writes into an app initialized from
 * HEAD: the application aggregator DEVELOPMENT.md describes, the one-line change to domain.ts that
 * mounts it, and a type probe over the real `ReturnType<typeof createApiApp>`.
 */
import ts from 'typescript';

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

/** The parts of domain.ts the extension edits, found by parsing it rather than by matching text. */
interface DomainChain {
	/** Offset just after the `import ... from 'elysia';` declaration, or -1 without one. */
	elysiaImportEnd: number;
	/** Whether `appRoutes` is imported from './app.ts'. */
	importsAppRoutes: boolean;
	/** Offset of the end of the domainRoutes initializer: the chain's last real call. */
	initializerEnd: number;
	/** The identifiers passed to each `.use(...)` in the chain, outermost call first. */
	mounted: string[];
}

function readDomainChain(domainSource: string): DomainChain | null {
	const file = ts.createSourceFile('domain.ts', domainSource, ts.ScriptTarget.Latest, true);
	let elysiaImportEnd = -1;
	let importsAppRoutes = false;
	let initializer: ts.Expression | undefined;
	for (const statement of file.statements) {
		if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
			const from = statement.moduleSpecifier.text;
			const bindings = statement.importClause?.namedBindings;
			const names =
				bindings !== undefined && ts.isNamedImports(bindings)
					? bindings.elements.map((element) => element.name.text)
					: [];
			if (from === 'elysia') elysiaImportEnd = statement.getEnd();
			if (from === './app.ts' && names.includes('appRoutes')) importsAppRoutes = true;
		}
		if (ts.isVariableStatement(statement)) {
			for (const declaration of statement.declarationList.declarations) {
				if (ts.isIdentifier(declaration.name) && declaration.name.text === 'domainRoutes') {
					initializer = declaration.initializer;
				}
			}
		}
	}
	if (initializer === undefined) return null;
	const mounted: string[] = [];
	let link: ts.Expression = initializer;
	while (ts.isCallExpression(link) && ts.isPropertyAccessExpression(link.expression)) {
		const [argument] = link.arguments;
		if (
			link.expression.name.text === 'use' &&
			argument !== undefined &&
			ts.isIdentifier(argument)
		) {
			mounted.push(argument.text);
		}
		link = link.expression.expression;
	}
	return { elysiaImportEnd, importsAppRoutes, initializerEnd: initializer.getEnd(), mounted };
}

/**
 * Apply the documented extension to a copy of domain.ts: import the app aggregator and mount it
 * with one more .use() at the end of the domainRoutes chain.
 *
 * The file is parsed, so comments and string contents never count as calls or as the chain's end.
 * The chain must mount workspaceRoutes, the template's last group, exactly once. A derived app may
 * mount its own groups after it, as the documented pattern allows, so the fixture's .use() goes at
 * the end of the domainRoutes initializer, after the chain's last real call. A derived app that
 * has already mounted its own routes/app.ts is returned unchanged; the probe then replaces that
 * app.ts with the fixture's twelve groups.
 *
 * @param domainSource - The probe app's backend/src/routes/domain.ts
 * @returns The extended source, or null when the chain is missing or has no workspaceRoutes
 */
function extendDomainSource(domainSource: string): null | string {
	const chain = readDomainChain(domainSource);
	if (chain === null || chain.elysiaImportEnd === -1) return null;
	if (chain.mounted.filter((name) => name === 'workspaceRoutes').length !== 1) return null;
	if (chain.importsAppRoutes && chain.mounted.includes('appRoutes')) return domainSource;
	const { elysiaImportEnd, initializerEnd } = chain;
	return [
		domainSource.slice(0, elysiaImportEnd),
		"\n\nimport { appRoutes } from './app.ts';",
		domainSource.slice(elysiaImportEnd, initializerEnd),
		'\n\t.use(appRoutes)',
		domainSource.slice(initializerEnd),
	].join('');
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
