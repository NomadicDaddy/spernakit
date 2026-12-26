import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { visualizer } from 'rollup-plugin-visualizer';
import { defineConfig, type PluginOption } from 'vite';
import { compression } from 'vite-plugin-compression2';

import { releaseBuildPlugin } from './releaseBuildPlugin.ts';
import { lucideDirectImportsPlugin } from './vite-plugins/lucideDirectImports.ts';
import { backendProxyAuthority } from './vite-plugins/proxyTarget.ts';
import { readServerSettings } from './vite-plugins/serverSettings.ts';
import { stripCssFallbacksPlugin } from './vite-plugins/stripCssFallbacks.ts';

const analyze = process.env.ANALYZE === 'true';
/**
 * Source maps are off by default. `sourcemap: 'hidden'` still emits .map files
 * next to each chunk; the Dockerfile copies dist/ out of the build stage
 * (COPY --from bypasses .dockerignore), and nginx served them from /assets/,
 * so the full original TypeScript source of any derived app was downloadable at
 * a guessable URL. Opt in with SOURCEMAP=true when you need to debug a
 * production build locally.
 */
const sourcemap = process.env.SOURCEMAP === 'true';
const configDir = dirname(fileURLToPath(import.meta.url));

/**
 * Read app metadata from defaults.json so derived apps use configured values without requiring
 * setup-time regex replacements. The host and the ports also follow config/<app>.json, as the
 * backend and start.ts do.
 */
function getDefaultsMeta(): {
	appName: string;
	appSlug: string;
	appVersion: string;
	backendHost: string;
	backendPort: number;
	csrfCookieName: string;
	frontendPort: number;
} {
	const rootDir = resolve(configDir, '..');
	const defaultsPath = resolve(rootDir, 'backend', 'src', 'config', 'defaults.json');
	if (existsSync(defaultsPath)) {
		const defaults = JSON.parse(readFileSync(defaultsPath, 'utf8')) as {
			app?: { name?: string; slug?: string };
			security?: { csrfCookieName?: string };
			server?: { backendPort?: number; frontendPort?: number; host?: string };
		};
		const packagePath = resolve(rootDir, 'package.json');
		const pkg = JSON.parse(readFileSync(packagePath, 'utf8')) as { version?: string };
		const slug = defaults.app?.slug ?? 'app';
		const server = readServerSettings(rootDir, slug, defaults.server);
		return {
			appName: defaults.app?.name ?? 'Application',
			appSlug: slug,
			appVersion: pkg.version ?? '0.0.0',
			backendHost: server.host ?? '127.0.0.1',
			backendPort: server.backendPort ?? 3331,
			csrfCookieName: defaults.security?.csrfCookieName ?? `${slug}_csrf`,
			frontendPort: server.frontendPort ?? 3330,
		};
	}
	return {
		appName: 'Application',
		appSlug: 'app',
		appVersion: '0.0.0',
		backendHost: '127.0.0.1',
		backendPort: 3331,
		csrfCookieName: 'app_csrf',
		frontendPort: 3330,
	};
}

const { appName, appSlug, appVersion, backendHost, backendPort, csrfCookieName, frontendPort } =
	getDefaultsMeta();

/*
 * Dialled by both proxy blocks below. See vite-plugins/proxyTarget.ts for why this is not
 * `localhost`: the backend binds one address family and `localhost` can resolve to the other.
 */
const backendAuthority = backendProxyAuthority(backendHost, backendPort);

// https://vite.dev/config/
// eslint-disable-next-line import/no-default-export
export default defineConfig({
	// No .env files, as in bunfig.toml: a .env.production with NODE_ENV=development would make the
	// production build a development one, and its VITE_* values would end up in the bundle.
	envDir: false,
	define: {
		__APP_NAME__: JSON.stringify(appName),
		__APP_SLUG__: JSON.stringify(appSlug),
		__APP_VERSION__: JSON.stringify(appVersion),
		__BACKEND_PORT__: JSON.stringify(backendPort),
		__CSRF_COOKIE_NAME__: JSON.stringify(csrfCookieName),
	},
	build: {
		chunkSizeWarningLimit: 600,
		// A browser without `modulepreload` (Safari before 17) loads the same files, a little later.
		// The polyfill for it would be in every first page load.
		modulePreload: { polyfill: false },
		sourcemap: sourcemap ? 'hidden' : false,
		rollupOptions: {
			output: {
				// Rolldown's native chunking API. The predecessor `manualChunks(id)` callback
				// is only partially honoured under Vite 8/rolldown: it silently dropped the
				// `ui-utils` and `recharts-d3` groups entirely and placed the React runtime
				// (react, jsx-runtime, react-dom/index) into `grid-layout` instead of
				// `react-core`, which put react-grid-layout on every page's critical path
				// behind an extra round trip. `codeSplitting` groups are matched by explicit
				// `priority`, so the assignment below is the one the build actually applies.
				// (rolldown 1.1.5 renamed this option from `advancedChunks`, which now warns
				// on every build and is ignored outright if both are set.)
				//
				// Guard when editing: after any change, confirm the entry chunk does NOT
				// statically import ./grid-layout-*.js and that react-core owns react/*.
				codeSplitting: {
					groups: [
						// Core React runtime + zustand. prop-types/fast-equals are transitive
						// CJS deps of react-grid-layout that are also reachable from the entry;
						// keeping them here stops shared runtime code landing in the grid-layout
						// chunk. The radix primitives AND positioning/sidecar deps used by the
						// eagerly-imported AppShell (react-slot via Button, react-tooltip,
						// react-dropdown-menu, react-separator, react-avatar) ride along
						// because they are statically
						// imported from the entry. Page-only radix (react-select,
						// react-checkbox, react-switch, react-tabs, react-popover via the
						// lazy NotificationBell, etc.) and react-dialog (used by lazy shell
						// controls) are NOT listed here, so the bundler keeps them off the
						// critical path.
						// One group per chunk name: two groups sharing a name emit two chunks.
						//
						// sonner and cmdk were previously co-located here. Both are now
						// lazy-loaded (Toaster via React.lazy in App.tsx, CommandPalette via
						// React.lazy in AppShell, and API-layer toast calls via the
						// dynamic-import adapter in lib/lazyToast.ts), so removing them from
						// this group lets the bundler place each in its own lazy chunk instead
						// of forcing ~27 KB gzip of rendering code onto the critical path.
						{
							name: 'react-core',
							priority: 100,
							test: /node_modules[\\/](?:react|react-dom|scheduler|use-sync-external-store|zustand|prop-types|fast-equals|@radix-ui[\\/](?:react-slot|react-tooltip|react-dropdown-menu|react-separator|react-avatar)|radix-ui|@floating-ui|use-callback-ref)[\\/]/,
						},
						// React Router - split from core to allow parallel loading
						{
							name: 'react-routing',
							priority: 95,
							test: /node_modules[\\/]react-router[\\/]/,
						},
						// TanStack Query is needed at boot (App.tsx creates the QueryClient).
						{
							name: 'react-query',
							priority: 90,
							test: /node_modules[\\/]@tanstack[\\/](?:react-)?query/,
						},
						// TanStack Table/Virtual are only reached from lazy pages (DataTable).
						// Splitting them from Query keeps them off the critical path.
						{
							name: 'react-table',
							priority: 88,
							test: /node_modules[\\/]@tanstack[\\/](?:react-)?(?:table|virtual)/,
						},
						// UI utilities - small but commonly used (pure utilities only)
						{
							name: 'ui-utils',
							priority: 70,
							test: /node_modules[\\/](?:class-variance-authority|clsx|tailwind-merge)[\\/]/,
						},
						// Dialog and scroll-lock internals are only reached from lazy shell
						// controls (mobile nav, bug report, command palette, shortcuts help).
						{
							name: 'radix-dialog',
							priority: 68,
							test: /node_modules[\\/](?:@radix-ui[\\/]react-dialog|aria-hidden|react-remove-scroll|react-remove-scroll-bar|react-style-singleton|use-sidecar|get-nonce)[\\/]/,
						},
						// Sonner toast library — lazy-loaded (Toaster via React.lazy in
						// App.tsx, toast calls via the dynamic-import adapter in
						// lib/lazyToast.ts). Explicit chunk prevents rolldown from merging
						// the shared dynamic-import target back into the entry.
						{
							name: 'sonner-vendor',
							priority: 65,
							test: /node_modules[\\/]sonner[\\/]/,
						},
						// cmdk command palette — lazy-loaded via React.lazy in AppShell.
						{
							name: 'cmdk-vendor',
							priority: 64,
							test: /node_modules[\\/](?:cmdk|command-score)[\\/]/,
						},
						// Charting data layer - d3 math/scale/shape libs (recharts dependency)
						{
							name: 'recharts-d3',
							priority: 60,
							test: /node_modules[\\/](?:d3-[a-z]+|decimal\.js-light|internmap|victory-vendor)[\\/]/,
						},
						// Charting UI - recharts components and helpers (lazy-loaded on chart
						// pages). recharts 3.x pulls a redux store in as an implementation detail.
						{
							name: 'recharts',
							priority: 58,
							test: /node_modules[\\/](?:recharts|es-toolkit|eventemitter3|@reduxjs[\\/]toolkit|redux|react-redux|reselect|immer)[\\/]/,
						},
						// Grid layout - only loaded on CustomDashboardPage.
						{
							name: 'grid-layout',
							priority: 50,
							test: /node_modules[\\/](?:react-grid-layout|react-draggable|react-resizable)[\\/]/,
						},
					],
				},
			},
		},
	},
	optimizeDeps: {
		exclude: ['lucide-react'],
		include: ['react-grid-layout'],
	},
	plugins: [
		releaseBuildPlugin(resolve(configDir, '..')),
		lucideDirectImportsPlugin(),
		/*
		 * React Compiler. @vitejs/plugin-react 6 no longer runs Babel, so its old
		 * `babel: { plugins: [...] }` option is silently ignored and nothing was being
		 * compiled. The compiler now runs through @rolldown/plugin-babel with the preset
		 * plugin-react exports, as aidd does. The template forbids manual memo, useMemo
		 * and useCallback, so this is what provides memoization.
		 */
		react(),
		babel({ presets: [reactCompilerPreset()] }),
		tailwindcss(),
		stripCssFallbacksPlugin(),
		compression({
			algorithms: ['gzip', 'brotliCompress'],
			threshold: 512,
		}),
		...(analyze
			? [
					visualizer({
						filename: 'dist/bundle-analysis.html',
						gzipSize: true,
					}) as PluginOption,
				]
			: []),
	],
	// `vite preview` serves dist/ but does NOT inherit server.proxy, so without this
	// block every /api call 404s and the app cannot log in — which is why measuring
	// Web Vitals against a real production build was never actually possible.
	// In production nginx performs this proxying (docker/nginx.conf).
	preview: {
		port: frontendPort,
		strictPort: true,
		proxy: {
			'/api': {
				changeOrigin: true,
				target: `http://${backendAuthority}`,
			},
			'/ws': {
				target: `ws://${backendAuthority}`,
				ws: true,
			},
		},
	},
	resolve: {
		alias: {
			'@': resolve(configDir, './src'),
		},
		dedupe: ['react', 'react-dom', 'react/jsx-runtime'],
	},
	server: {
		port: frontendPort,
		// The next free port can be the backend of another app, and start.ts waits on this one.
		strictPort: true,
		proxy: {
			'/api': {
				changeOrigin: true,
				target: `http://${backendAuthority}`,
			},
			'/ws': {
				target: `ws://${backendAuthority}`,
				ws: true,
			},
		},
	},
});
