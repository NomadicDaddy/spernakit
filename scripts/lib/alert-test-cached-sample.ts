/**
 * The cached-sample case of scripts/test-alert-cooldown.ts: an aggregate measured before a newer
 * single check never opens, resolves or records anything. Each half primes the aggregate cache that
 * read-only callers share, then changes what the disk check reads within the cache's lifetime. The
 * last case switches the disk check off (alert-test-disabled-check.ts).
 */
import {
	invalidateHealthCache,
	runAllChecks,
	runAndStoreChecks,
} from '../../backend/src/services/health/healthChecks.ts';
import { disabledCheck } from './alert-test-disabled-check.ts';
import { moveDisk, onlyOpenIs, openDisk, resetDisk, runDisk, setDisk } from './alert-test-disk.ts';

type Assert = (condition: boolean, message: string) => void;

const diskStatus = (result: ReturnType<typeof runAllChecks>): string | undefined =>
	result.checks.find((check) => check.checkType === 'disk')?.status;

/** Leave an aggregate in the cache whose disk check read `status`. */
function primeCache(status: 'degraded' | 'healthy'): void {
	setDisk(status);
	invalidateHealthCache();
	if (diskStatus(runAllChecks()) !== status) throw new Error(`the disk did not read ${status}`);
}

export function cachedSamples(assert: Assert): void {
	resetDisk();
	primeCache('degraded');
	moveDisk('healthy');
	assert(diskStatus(runAllChecks()) === 'degraded', 'P: a read-only caller still gets the cache');
	runDisk('healthy');
	assert(
		diskStatus(runAllChecks()) === 'healthy',
		'P: a single check replaces the cached result',
	);

	primeCache('degraded');
	moveDisk('healthy');
	const recovered = runAndStoreChecks();
	assert(diskStatus(recovered) === 'healthy', 'P: a recorded run measures afresh');
	assert(openDisk().length === 0, 'P: an older failure does not open an alert');

	primeCache('healthy');
	moveDisk('degraded');
	runDisk('degraded');
	const failing = runAndStoreChecks();
	assert(diskStatus(failing) === 'degraded', 'P: a recorded run keeps the current failure');
	assert(onlyOpenIs('warn'), 'P: an older healthy result does not resolve the open alert');
	disabledCheck(assert);
	resetDisk();
}
