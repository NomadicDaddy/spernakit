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

/**
 * Let the second in which a password was changed end. The change ends every session up to that second,
 * and a session holds its time in whole seconds: one begun within the same second ends with the rest.
 */
async function untilNextSecond(): Promise<void> {
	await Bun.sleep(1000 - (Date.now() % 1000));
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

	await untilNextSecond();
	await page.goto('about:blank');
	const context = page.browserContext();
	await context.deleteCookie(...(await context.cookies()));
	const changed: Step = { expectUrl: '/login' };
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
		changed,
		...signInSteps(email, own),
		{ expectUrl: '/dashboard' },
	];
	for (const [index, step] of steps.entries()) {
		try {
			await runStep(step, ctx);
			if (step === changed) await untilNextSecond();
		} catch (err) {
			const why = err instanceof Error ? err.message : String(err);
			throw new Error(`as ${email}, step ${String(index + 1)}: ${why}`, { cause: err });
		}
	}
}
