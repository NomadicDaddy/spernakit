/**
 * Somebody whose password was set by an administrator must choose an own one before anything else.
 *
 * That is also the first sign-in of a new production installation. The form is the only page such an
 * account can reach, so an account with a form that doesn't work is locked out.
 */
import { getSeedCredential } from '../../../backend/src/utils/auth/passwordGenerator.ts';
import { ask } from './ask.ts';
import { runStep, type StepContext } from './steps.ts';
import { type Step } from './suite.ts';

const FORM = '/change-password';

function signInSteps(email: string, password: string): Step[] {
	return [
		{ fill: { name: 'Username', role: 'textbox' }, value: email },
		{ fill: { testId: 'login-password' }, value: password },
		{ click: { name: 'Sign in', role: 'button' } },
	];
}

/** Set another user's password as the administrator, then choose an own one as that user. */
export async function playForcedPassword(ctx: StepContext): Promise<void> {
	const { page } = ctx;
	const email = getSeedCredential('VIEWER')?.email;
	if (email === undefined) throw new Error('the seed creates no VIEWER.');
	const given = `Given-${crypto.randomUUID()}-A1!`;
	const own = `Own-${crypto.randomUUID()}-A1!`;

	await ctx.signIn();
	const listed = await ask(page, 'GET', '/users?limit=100');
	const users = Array.isArray(listed.data)
		? (listed.data as { email: string; id: number }[])
		: [];
	const id = users.find((user) => user.email === email)?.id;
	if (id === undefined) throw new Error(`the list of users doesn't name ${email}.`);
	const reset = await ask(page, 'POST', `/users/${String(id)}/reset-password`, {
		mode: 'set',
		password: given,
	});
	if (reset.status !== 200)
		throw new Error(`setting the password answered ${String(reset.status)}.`);

	await page.goto('about:blank');
	const context = page.browserContext();
	await context.deleteCookie(...(await context.cookies()));
	const steps: Step[] = [
		{ goto: '/login' },
		...signInSteps(email, given),
		{ expectUrl: FORM },
		// No other page opens before the password is changed.
		{ goto: '/dashboard' },
		{ expectUrl: FORM },
		{ fill: { testId: 'current-password' }, value: given },
		{ fill: { testId: 'new-password' }, value: own },
		{ fill: { testId: 'confirm-password' }, value: own },
		{ click: { name: 'Change Password', role: 'button' } },
		{ expectUrl: '/login' },
		...signInSteps(email, own),
		{ expectUrl: '/dashboard' },
	];
	for (const [index, step] of steps.entries()) {
		try {
			await runStep(step, ctx);
		} catch (err) {
			const why = err instanceof Error ? err.message : String(err);
			throw new Error(`as ${email}, step ${String(index + 1)}: ${why}`, { cause: err });
		}
	}
}
