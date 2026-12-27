#!/usr/bin/env bun
/**
 * Gate: the sign-in and recovery pages say what to do next
 * (remediation-20261128-auth-entry-guidance).
 *
 * Renders the real pages and asserts:
 *  1. Sign-in has a "Show password" button after the password field. Pressing it shows the
 *     password and hides it again; its name stays and only `aria-pressed` changes.
 *  2. Registration lists the password rules before anything is typed and marks each one as it is
 *     met. The special-character rule is there only while the server asks for it.
 *  3. "Forgot password" names the app and says "password reset link" before and after sending.
 *  4. A reset link without a token leads to a new request first, then to sign-in.
 *  5. The label above the demo accounts stays on one line, and no accounts means no label.
 *
 * Run: bun scripts/test-auth-entry-guidance.ts
 */
import {
	createChecks,
	loadFromFrontend,
	loadFrontendApp,
	seedBrowserGlobals,
	visibleText,
} from './lib/frontend-render.ts';

const { assert, finish, says } = createChecks('auth-entry-guidance');

seedBrowserGlobals('/login');
const app = await loadFrontendApp();
const appName = String((globalThis as unknown as Record<string, unknown>).__APP_NAME__);

/** Load one component by its file and name. */
async function load(path: string, name: string): Promise<unknown> {
	return (await loadFromFrontend<Record<string, unknown>>(path))[name];
}

function render(component: unknown, props: Record<string, unknown> = {}, special = true): string {
	const client = app.makeClient();
	client.setQueryData(['registration-status'], {
		enabled: true,
		requireSpecialCharacter: special,
	});
	return app.render(client, app.react.createElement(component, props));
}

/** The first tag of this kind that holds `mark`. */
function tagWith(markup: string, tag: string, mark: string): string {
	const tags = markup.match(new RegExp(`<${tag}\\b[^>]*>`, 'g')) ?? [];
	return tags.find((candidate) => candidate.includes(mark)) ?? '';
}

interface Element {
	props: { children?: unknown; onClick?: () => void };
}

/** Render a password field whose button was pressed this many times. */
function renderPressed(field: (props: object) => Element, times: number): string {
	let left = times;
	return render(() => {
		const element = field({ name: 'password' });
		const button = (element.props.children as Element[]).find((child) => child.props.onClick);
		if (left > 0) {
			left -= 1;
			button?.props.onClick?.();
		}
		return element;
	});
}

const login = render(await load('./src/pages/auth/LoginPage.tsx', 'LoginPage'));
const password = tagWith(login, 'input', 'id="password"');
const reveal = tagWith(login, 'button', 'aria-label="Show password"');
for (const mark of ['type="password"', 'name="password"', 'autoComplete="current-password"']) {
	assert(password.includes(mark), `the password field must keep ${mark}: ${password}`);
}
assert(reveal.includes('type="button"'), `the button must not submit the form: ${reveal}`);
assert(reveal.includes('focus-visible:ring'), `the button must show its focus: ${reveal}`);
assert(login.indexOf(password) < login.indexOf(reveal), 'the button must come after the field');

const field = (await load(
	'./src/components/auth/RevealablePasswordInput.tsx',
	'RevealablePasswordInput',
)) as (props: object) => Element;
for (const [times, type, pressed] of [
	[0, 'password', 'false'],
	[1, 'text', 'true'],
	[2, 'password', 'false'],
] as const) {
	const markup = renderPressed(field, times);
	const input = tagWith(markup, 'input', 'name="password"');
	const button = tagWith(markup, 'button', 'aria-label="Show password"');
	const label = `after ${times} presses`;
	assert(input.includes(`type="${type}"`), `${label} the field must be ${type}: ${input}`);
	assert(button.includes(`aria-pressed="${pressed}"`), `${label}, pressed: ${button}`);
}

const RegisterPage = await load('./src/pages/auth/RegisterPage.tsx', 'RegisterPage');
const requirements = await load(
	'./src/components/shared/PasswordStrengthIndicator.tsx',
	'PasswordRequirements',
);
const SPECIAL = 'contain at least one special character';
const RULES = ['be at least 8 characters', 'contain at least one number'];
const register = render(RegisterPage);
says(visibleText(register), [...RULES, SPECIAL], ['(met)'], 'registration, nothing typed');
assert(
	tagWith(register, 'input', 'id="password"').includes('password-requirements') &&
		register.includes('id="password-requirements"'),
	'the password field must name the list as its description',
);
says(visibleText(render(RegisterPage, {}, false)), RULES, [SPECIAL], 'no special character asked');

function listFor(typed: string): string {
	const props = { id: 'list', password: typed, requireSpecialCharacter: true };
	return visibleText(render(requirements, props));
}
says(
	listFor('abcdefgh'),
	['be at least 8 characters (met)', 'one number (not met)', `${SPECIAL} (not met)`],
	[],
	'a password of lowercase letters',
);
says(listFor('Abcdefg1!'), [`${SPECIAL} (met)`], ['(not met)'], 'a password that meets all rules');

interface Hooks {
	H: null | Record<string, unknown>;
}

/** Render a page as it is once its form action has returned `state`; a static render runs none. */
function renderAfterAction(page: () => unknown, state: object): string {
	const react = app.react as unknown as { default: Record<string, Hooks> };
	const name = '__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE';
	const hooks = react.default[name] as Hooks;
	return render(() => {
		const real = hooks.H;
		hooks.H = { ...real, useActionState: () => [state, () => undefined, false] };
		try {
			return page();
		} finally {
			hooks.H = real;
		}
	});
}

const LINK = 'password reset link';
const ResetPasswordPage = (await load(
	'./src/pages/auth/ResetPasswordPage.tsx',
	'ResetPasswordPage',
)) as () => unknown;
const request = visibleText(render(ResetPasswordPage));
says(request, [appName, LINK, 'Send Password Reset Link'], [], 'the request page');
assert(
	!/(?<!password )reset link/i.test(request),
	`the request page must use one term: ${request}`,
);
const sent = visibleText(renderAfterAction(ResetPasswordPage, { error: null, submitted: true }));
says(sent, ['Check Your Email', `a ${LINK} has been sent`], [], 'the page after sending');

const confirm = render(
	await load('./src/pages/auth/ResetPasswordConfirmPage.tsx', 'ResetPasswordConfirmPage'),
);
const links = [...confirm.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((match) => match[1]);
assert(
	links.join() === '/forgot-password,/login',
	`a link without a token leads to ${links.join()}`,
);
says(visibleText(confirm), [`Request a new ${LINK}`], [], 'a link without a token');

const demo = await load('./src/components/auth/DemoAccountButtons.tsx', 'DemoAccountButtons');
const account = { password: 'x', role: 'VIEWER', username: 'viewer' };
assert(render(demo, { accounts: [] }) === '', 'no demo accounts must render nothing');
assert(
	tagWith(render(demo, { accounts: [account] }), 'span', 'whitespace-nowrap') !== '',
	'the label above the demo accounts must stay on one line',
);

finish();
