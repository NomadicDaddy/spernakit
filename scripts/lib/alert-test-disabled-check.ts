/**
 * The switched-off case of scripts/test-alert-cooldown.ts: an alert of a check nobody runs any more
 * is closed, alerts of other checks stay, and switching the check back on opens a new one.
 */
import { getDb } from '../../backend/src/db/index.ts';
import { healthCheckAlerts } from '../../backend/src/db/schema/healthChecks.ts';
import { runAndStoreChecks } from '../../backend/src/services/health/healthChecks.ts';
import {
	getHealthConfig,
	updateHealthConfig,
} from '../../backend/src/services/health/healthConfigService.ts';
import { onlyOpenIs, openDisk } from './alert-test-disk.ts';

type Assert = (condition: boolean, message: string) => void;

/** Call it while the disk check is degraded and its alert is open. */
export function disabledCheck(assert: Assert): void {
	const adminId = 1;
	const { enabled } = getHealthConfig();
	const other = 'a check of another module';
	getDb()
		.insert(healthCheckAlerts)
		.values({ checkType: other, message: 'still open', severity: 'warn' })
		.run();
	const isOtherOpen = (): boolean =>
		getDb()
			.select()
			.from(healthCheckAlerts)
			.all()
			.some((alert) => alert.checkType === other && alert.resolvedAt === null);

	runAndStoreChecks();
	assert(onlyOpenIs('warn'), 'Q: the alert of a failing check that is on stays open');
	updateHealthConfig({ enabled: { ...enabled, disk: false } }, adminId);
	runAndStoreChecks();
	assert(openDisk().length === 0, 'Q: the alert of a check that was switched off is closed');
	assert(isOtherOpen(), "Q: another check's alert stays open");
	updateHealthConfig({ enabled }, adminId);
	runAndStoreChecks();
	assert(onlyOpenIs('warn'), 'Q: a check that is switched on again and fails opens a new alert');
}
