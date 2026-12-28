import { getThresholds } from './healthConfigService.ts';

/** The part of a health check result its alert text is written from. */
interface FailedCheck {
	checkType: string;
	details?: Record<string, unknown>;
	status: string;
}

const BYTES_PER_GB = 1024 ** 3;

const gigabytes = (bytes: number): string => `${(bytes / BYTES_PER_GB).toFixed(1)} GB`;

/**
 * A share as a percentage with one decimal.
 *
 * @param ratio - The share, 0 to 1
 * @param round - How to round; a measured value rounds away from its limit, so that 19.96% never
 * reads as "20%, less than 20%"
 * @returns The percentage
 */
function percent(ratio: number, round: (value: number) => number = Math.round): string {
	// The inner rounding only removes what the multiplication adds, such as 81.00000000000001.
	return `${String(round(Number((ratio * 1000).toFixed(6))) / 10)}%`;
}

/**
 * What a check that ended in an error couldn't do.
 *
 * @param checkType - The check
 * @param directory - The folder it looked at, if it looked at one
 * @returns The start of the sentence; empty for a check this file doesn't know
 */
function failedAction(checkType: string, directory: string): string {
	switch (checkType) {
		case 'database':
			return "The database can't be read";
		case 'disk':
			return `The free space of ${directory} can't be read`;
		case 'filesystem':
			return `Files can't be written to ${directory}`;
		default:
			return '';
	}
}

/**
 * The text for a check this file doesn't know, such as one an app adds: its own message if it has
 * one, otherwise its plain values.
 *
 * @param details - The check's details
 * @returns The text
 */
function describeDetails(details: Record<string, unknown>): string {
	const { message } = details;
	if (typeof message === 'string' && message) return message;
	const values = Object.entries(details)
		.filter(([, value]) => ['boolean', 'number', 'string'].includes(typeof value))
		.map(([name, value]) => `${name}: ${String(value)}`);
	return values.join(', ') || 'The check gave no details';
}

function describeDisk(details: Record<string, unknown>, isUnhealthy: boolean): string {
	const freeBytes = Number(details.freeBytes);
	const totalBytes = Number(details.totalBytes);
	const { diskSpaceDegradedThreshold, diskSpaceUnhealthyThreshold } = getThresholds();
	const limit = isUnhealthy ? diskSpaceUnhealthyThreshold : diskSpaceDegradedThreshold;
	const free = totalBytes > 0 ? freeBytes / totalBytes : 0;
	return `${percent(free, Math.floor)} of the data disk is free (${gigabytes(freeBytes)}), less than ${percent(limit)}`;
}

function describeMemory(details: Record<string, unknown>, isUnhealthy: boolean): string {
	const usedBytes = Number(details.memoryUsedBytes);
	const { memoryHeapDegradedThreshold, memoryHeapUnhealthyThreshold } = getThresholds();
	const limit = isUnhealthy ? memoryHeapUnhealthyThreshold : memoryHeapDegradedThreshold;
	const used = usedBytes / Number(details.memoryLimitBytes);
	return `${percent(used, Math.ceil)} of the available memory is in use (${gigabytes(usedBytes)}), more than ${percent(limit)}`;
}

/**
 * One plain sentence for an alert: what was measured and the limit it passed, or what went wrong.
 * The measured value comes first, so that alerts differ even where a list cuts them short. Type and
 * severity have columns of their own, and the full details stay in the check's log row.
 *
 * @param check - The failing result
 * @returns The alert's message, without a period at the end
 */
function alertMessageFor(check: FailedCheck): string {
	const details = check.details ?? {};
	const isUnhealthy = check.status === 'unhealthy';
	const action = failedAction(check.checkType, String(details.directory));
	if (typeof details.error === 'string') {
		return [action, details.error].filter(Boolean).join(': ');
	}
	switch (check.checkType) {
		case 'disk':
			return describeDisk(details, isUnhealthy);
		case 'memory':
			return describeMemory(details, isUnhealthy);
		default:
			return action || describeDetails(details);
	}
}

export { alertMessageFor };
