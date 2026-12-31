#!/usr/bin/env bun
/**
 * Regression test for route mounting and frontend dependency boundaries.
 *
 * The fixture drives the real package command against an isolated project. A flat Elysia route
 * must fail when unmounted, including when only an unmounted barrel references it. Shared frontend
 * modules must also fail when they import route-owned pages by alias or relative path.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { exit } from 'node:process';

interface RunResult {
	exitCode: number;
	output: string;
}

let checks = 0;

function assert(condition: boolean, message: string): void {
	if (!condition) throw new Error(message);
	checks++;
}

const repoRoot = join(import.meta.dir, '..');
const fixtureParent = join(repoRoot, 'tmp');
mkdirSync(fixtureParent, { recursive: true });
const fixtureRoot = mkdtempSync(join(fixtureParent, 'feature-integration-'));

function write(relativePath: string, content: string): void {
	const target = join(fixtureRoot, relativePath);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, content, 'utf8');
}

function runCheck(): RunResult {
	const result = Bun.spawnSync(
		['bun', 'run', 'check:feature-integration', '--', '--root', fixtureRoot],
		{
			cwd: repoRoot,
			stderr: 'pipe',
			stdout: 'pipe',
		},
	);
	return {
		exitCode: result.exitCode ?? 1,
		output: `${result.stdout.toString()}${result.stderr.toString()}`,
	};
}

try {
	// The frontend half is a registered page and one component, not two empty directories. Rule 5
	// makes the checker fail a run that walked no pages and opened no component file, and it is
	// right to: this fixture's backend cases would otherwise be asserting a pass that half the
	// gate never earned.
	write(
		'frontend/src/routes/lazyPages.ts',
		"export const HomePage = () => import('@/pages/HomePage');\n",
	);
	mkdirSync(join(fixtureRoot, 'frontend/src/pages'), { recursive: true });
	mkdirSync(join(fixtureRoot, 'frontend/src/components'), { recursive: true });
	mkdirSync(join(fixtureRoot, 'frontend/src/hooks'), { recursive: true });
	mkdirSync(join(fixtureRoot, 'frontend/src/lib'), { recursive: true });
	mkdirSync(join(fixtureRoot, 'frontend/src/stores'), { recursive: true });
	write(
		'frontend/src/pages/HomePage.tsx',
		'export default function HomePage() {\n\treturn null;\n}\n',
	);
	write('frontend/src/components/Empty.tsx', 'export const Empty = () => null;\n');
	write(
		'backend/src/create-api-app.ts',
		"import { Elysia } from 'elysia';\nexport const createApiApp = () => new Elysia();\n",
	);
	write(
		'backend/src/routes/admin.ts',
		[
			"import { Elysia } from 'elysia';",
			"export const adminRoutes = new Elysia({ prefix: '/admin' }).get('/', () => 'ok');",
			'',
		].join('\n'),
	);
	write('backend/src/routes/types.ts', 'export interface RouteContext { requestId: string }\n');

	let result = runCheck();
	assert(result.exitCode !== 0, `An unmounted flat route must fail:\n${result.output}`);
	assert(
		result.output.includes('backend/src/routes/admin.ts') &&
			result.output.includes('adminRoutes'),
		`The flat-route failure must name its path and export:\n${result.output}`,
	);

	write(
		'backend/src/routes/index.ts',
		[
			"import { Elysia } from 'elysia';",
			"import { adminRoutes } from './admin.ts';",
			'const apiRoutes = new Elysia().use(adminRoutes);',
			'export { apiRoutes };',
			'',
		].join('\n'),
	);
	result = runCheck();
	assert(
		result.exitCode !== 0 && result.output.includes('backend/src/routes/admin.ts'),
		`An unmounted barrel must not make its child reachable:\n${result.output}`,
	);

	write(
		'backend/src/create-api-app.part1.ts',
		[
			"import { Elysia } from 'elysia';",
			"import { apiRoutes } from './routes/index.ts';",
			'export const routePlugins = new Elysia().use(apiRoutes);',
			'',
		].join('\n'),
	);
	result = runCheck();
	assert(result.exitCode === 0, `A mounted barrel chain must pass:\n${result.output}`);
	assert(
		result.output.includes('[OK] Feature integration check passed (1 page(s) registered, '),
		`The passing fixture must print the success marker and what it examined:\n${result.output}`,
	);

	// The WebSocket routes mount on the root instance in app.ts, not in create-api-app.ts, and carry
	// no exemption by name: unmounted, they fail with their own message; mounted there, they pass.
	write(
		'backend/src/routes/ws/ws.ts',
		[
			"import { Elysia } from 'elysia';",
			"export const wsRoutes = new Elysia({ name: 'ws' }).ws('/ws', {});",
			'',
		].join('\n'),
	);
	result = runCheck();
	assert(
		result.exitCode !== 0 && result.output.includes('backend/src/app.ts must .use(wsRoutes)'),
		`Unmounted WebSocket routes must fail with their own message:\n${result.output}`,
	);
	write(
		'backend/src/app.ts',
		[
			"import { Elysia } from 'elysia';",
			"import { wsRoutes } from './routes/ws/ws.ts';",
			'export const app = new Elysia().use(wsRoutes);',
			'',
		].join('\n'),
	);
	result = runCheck();
	assert(
		result.exitCode === 0,
		`WebSocket routes mounted in app.ts must pass:\n${result.output}`,
	);

	const pageDependencyFixtures = [
		[
			'frontend/src/components/PageLeak.tsx',
			"import { HomePage } from '@/pages/HomePage';\nexport const PageLeak = HomePage;\n",
		],
		[
			'frontend/src/hooks/usePageLeak.ts',
			"import { HomePage } from '../pages/HomePage';\nexport const usePageLeak = HomePage;\n",
		],
		[
			'frontend/src/lib/pageLeak.ts',
			"import '@/pages/HomePage';\nexport const pageLeak = true;\n",
		],
		[
			'frontend/src/stores/pageLeak.ts',
			"export const loadPage = () => import('../pages/HomePage');\n",
		],
	] as const;
	for (const [path, source] of pageDependencyFixtures) write(path, source);

	result = runCheck();
	assert(
		result.exitCode !== 0 &&
			result.output.includes('Forbidden shared-to-page frontend dependencies:'),
		`Shared-to-page imports must fail the integration gate:\n${result.output}`,
	);
	for (const [path] of pageDependencyFixtures) {
		assert(
			result.output.includes(path),
			`The shared-to-page failure must name ${path}:\n${result.output}`,
		);
		rmSync(join(fixtureRoot, path), { force: true });
	}

	result = runCheck();
	assert(
		result.exitCode === 0,
		`Removing every shared-to-page dependency must restore a clean pass:\n${result.output}`,
	);

	const manualMemoizationFixtures = [
		[
			'frontend/src/components/ManualCallback.tsx',
			"import { useCallback } from 'react';\nexport const ManualCallback = () => useCallback(() => null, []);\n",
		],
		[
			'frontend/src/hooks/useManualMemo.ts',
			"import { useMemo as cacheValue } from 'react';\nexport const useManualMemo = () => cacheValue(() => 1, []);\n",
		],
		[
			'frontend/src/lib/ManualMemo.tsx',
			"import React from 'react';\nexport const ManualMemo = React.memo(() => null);\n",
		],
	] as const;
	for (const [path, source] of manualMemoizationFixtures) write(path, source);

	result = runCheck();
	assert(
		result.exitCode !== 0 &&
			result.output.includes('React Compiler source-contract violations:'),
		`Unsuppressed manual memoization must fail the integration gate:\n${result.output}`,
	);
	for (const [path] of manualMemoizationFixtures) {
		assert(result.output.includes(path), `The compiler-contract failure must name ${path}.`);
	}

	for (const [path, source] of manualMemoizationFixtures) {
		write(path, `'use client';\n'use no memo';\n\n${source}`);
	}
	result = runCheck();
	assert(
		result.exitCode === 0,
		`A file-level use-no-memo directive must permit manual memoization:\n${result.output}`,
	);

	// A component that draws a table's parts must opt out of the compiler: by a prop's type or by a call.
	const tableParts = [
		[
			'frontend/src/components/HeadCell.tsx',
			"import type { Header as Heading } from '@tanstack/react-table';\nexport function HeadCell({ header }: { header: Heading<object> }) {\n",
			'	return header.id;\n}\n',
		],
		[
			'frontend/src/components/TableRows.tsx',
			'export function TableRows({ table }: { table: { getRowModel: () => { rows: string[] } } }) {\n',
			'	return table.getRowModel().rows;\n}\n',
		],
		[
			'frontend/src/components/RowCells.tsx',
			"import type { Row } from '@tanstack/react-table';\nexport const RowCells = ({ row }: { row: Row<object> }) => {\n",
			'	return row.id;\n};\n',
		],
		[
			'frontend/src/components/SortArrow.tsx',
			"import type { Column } from '@tanstack/react-table';\ninterface Base { column: Column<object> }\ninterface SortArrowProps extends Base { label: string }\nexport function SortArrow({ column }: SortArrowProps) {\n",
			'	return column.getIsSorted();\n}\n',
		],
		[
			'frontend/src/components/SortMark.tsx',
			"import type { Column } from '@tanstack/react-table';\ninterface Base { column: Column<object> }\ntype SortMarkProps = Base & { label: string };\nexport function SortMark({ column }: SortMarkProps) {\n",
			'	return column.getIsSorted();\n}\n',
		],
	] as const;
	const callbackOnly = 'frontend/src/components/RowPicker.tsx';
	write(
		callbackOnly,
		"import type { Row } from '@tanstack/react-table';\ninterface RowPickerProps { onPick: (row: Row<object>) => void }\nexport function RowPicker({ onPick }: RowPickerProps) {\n	return typeof onPick;\n}\n",
	);
	for (const [path, head, body] of tableParts) write(path, head + body);
	result = runCheck();
	for (const [path] of tableParts) {
		assert(
			result.exitCode === 1 && result.output.includes(`${path}: `),
			`A compiled table part must fail the integration gate (${path}):\n${result.output}`,
		);
	}
	assert(
		!result.output.includes(callbackOnly),
		'A callback that is given a row is no table part.',
	);
	for (const [path, head, body] of tableParts) write(path, `${head}	'use no memo';\n\n${body}`);
	result = runCheck();
	assert(
		result.exitCode === 0,
		`A table part with its own use-no-memo directive must pass:\n${result.output}`,
	);

	console.log(`Feature integration regression test passed (${checks} assertions).`);
} catch (err: unknown) {
	console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
	exit(1);
} finally {
	rmSync(fixtureRoot, { force: true, recursive: true });
}
