/**
 * The cooldownMinutes 0 case of scripts/test-alert-cooldown.ts
 * (`.aidd/features/health-check-alerts-management`): 0 turns reminders off, so one persistent
 * condition sends exactly one notification however long it stays open, while a send that no
 * channel delivered is still retried. Reverting isReminderDue to the plain elapsed >= cooldown
 * comparison makes every later check due, which this case catches.
 */
import { getConfig } from '../../backend/src/config/configLoader.ts';
import { isReminderDue } from '../../backend/src/services/notification/alertCooldown.ts';
import { ageOpenRow, MINUTE, resetDisk, runDisk, setDisk } from './alert-test-disk.ts';

type Assert = (condition: boolean, message: string) => void;
type SendsBy = (run: () => void) => Promise<number>;

async function zeroCooldown(
	assert: Assert,
	sendsBy: SendsBy,
	restoreMinutes: number,
): Promise<void> {
	const alerting = getConfig().alerting;
	resetDisk();
	alerting.cooldownMinutes = 0;
	try {
		assert(isReminderDue(null, 0), 'J: with cooldownMinutes 0 an undelivered alert is retried');
		assert(
			!isReminderDue(new Date(Date.now() - 24 * 60 * MINUTE), 0),
			'J: with cooldownMinutes 0 a delivered alert is never due a reminder',
		);
		setDisk('degraded');
		const first = await sendsBy(() => runDisk('degraded'));
		// Three checks, each after its open row's last delivery is 16 minutes old: past three
		// 15-minute windows, so the plain >= comparison would remind at every one.
		const later = await sendsBy(() => {
			for (let window = 0; window < 3; window++) {
				ageOpenRow(16);
				runDisk('degraded');
			}
		});
		assert(
			first === 1 && later === 0,
			`J: cooldownMinutes 0 delivers one notification for a lasting condition (got ${first} then ${later})`,
		);
	} finally {
		alerting.cooldownMinutes = restoreMinutes;
	}
}

export { zeroCooldown };
