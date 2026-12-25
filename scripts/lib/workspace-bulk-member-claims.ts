/**
 * Claim 8 of `scripts/test-workspace-subresource-existence.ts`: one user listed twice in a bulk
 * member request changes one membership, and the rest of the batch goes through.
 */
import { assert } from './workspace-subresource-tally.ts';
import { type App, call, listed, type World } from './workspace-subresource-world.ts';

interface BulkAnswer {
	failed: number;
	results: { error?: string; success: boolean; userId: number }[];
	succeeded: number;
	total: number;
}

/** Send one bulk request as the SYSOP and check its totals: two of the three entries succeed. */
async function sendBulk(
	app: App,
	world: World,
	route: string,
	body: unknown,
	repeatedSays: string,
): Promise<void> {
	const path = `/workspaces/${String(world.memberWorkspace)}/members/${route}`;
	const answer = await call(app, 'POST', path, world.sysop, body);
	const { data } = (await answer.json()) as { data?: BulkAnswer };
	const said = `status ${String(answer.status)}, ${JSON.stringify(data)}`;
	assert(
		answer.status === 200 && data?.succeeded === 2 && data.failed === 1 && data.total === 3,
		`${route} must count each membership once (${said})`,
	);
	const refused = data?.results.filter((item) => !item.success) ?? [];
	assert(
		data?.results.length === 3 &&
			refused.length === 1 &&
			refused[0]?.userId === world.targetUserId &&
			refused[0].error === repeatedSays,
		`${route} must refuse the repeated entry with "${repeatedSays}" (${said})`,
	);
}

async function checkRepeatedUserCountsOnce(app: App, world: World): Promise<void> {
	const twice = world.targetUserId;
	const other = world.outsider.userId;
	const memberPath = `/workspaces/${String(world.memberWorkspace)}/members`;
	const roleOf = async (userId: number): Promise<string | undefined> => {
		const members = (await listed(await call(app, 'GET', memberPath, world.sysop))) as {
			role: string;
			userId: number;
		}[];
		return members.find((member) => member.userId === userId)?.role;
	};

	const members = [
		{ role: 'VIEWER', userId: twice },
		{ role: 'ADMIN', userId: twice },
		{ role: 'OPERATOR', userId: other },
	];
	await sendBulk(app, world, 'bulk', { members }, 'User is already a member');
	const roles = [await roleOf(twice), await roleOf(other)];
	assert(
		roles.join(',') === 'VIEWER,OPERATOR',
		`a user listed twice keeps the first role and the other user is added, got ${roles.join(',')}`,
	);

	const userIds = [twice, twice, other];
	await sendBulk(app, world, 'bulk-delete', { userIds }, 'Member not found');
	assert(
		(await roleOf(twice)) === undefined && (await roleOf(other)) === undefined,
		'both users must be gone after the bulk removal',
	);
}

export { checkRepeatedUserCountsOnce };
