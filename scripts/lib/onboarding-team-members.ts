/**
 * onboarding-team-members.ts
 *
 * The Add team members step counts people an administrator added, whatever became of the seeded
 * accounts. For scripts/test-onboarding-password-step.ts, on a freshly seeded database.
 */
import { eq, getDb } from '../../backend/src/db/index.ts';
import { users } from '../../backend/src/db/schema/users.ts';
import { getOnboardingStatus } from '../../backend/src/services/onboardingService.ts';
import { getSeedUsersWithPasswords } from '../../backend/src/utils/auth/passwordGenerator.ts';

/**
 * @param administratorId - ID of an account that may add others
 * @param assert - Records a failure
 */
function teamMembers(
	administratorId: number,
	assert: (condition: boolean, message: string) => void,
): void {
	const isDone = (): boolean | undefined =>
		getOnboardingStatus().steps.find((step) => step.id === 'add-users')?.completed;
	assert(isDone() === false, 'the seeded accounts alone are not team members');

	const db = getDb();
	db.insert(users)
		.values({
			createdBy: administratorId,
			email: 'member@example.com',
			passwordHash: 'x',
			role: 'VIEWER',
			username: 'member',
		})
		.run();
	assert(isDone() === true, 'an account an administrator added is a team member');

	const viewer = getSeedUsersWithPasswords(false).find((user) => user.role === 'VIEWER');
	db.update(users)
		.set({ isDeleted: true })
		.where(eq(users.username, viewer?.username ?? ''))
		.run();
	assert(isDone() === true, 'deleting a seeded account does not hide the team member');
}

export { teamMembers };
