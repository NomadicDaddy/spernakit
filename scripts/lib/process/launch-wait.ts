/** Wait for a launched service. Only its own server counts, never whatever answers on the port. */
import type { LaunchedService } from './stop-launched.ts';

import { isProcessAlive, recordListener } from './pid-files.ts';
import { findOwnListener } from './port-listeners.ts';
import { type PortWaitResult, waitForPort, type WaitForPortOptions } from './ports.ts';

/** `occupied` means that something answered to the end, and it isn't known to be our server. */
export type LaunchResult = 'occupied' | PortWaitResult;

export interface WaitForServiceOptions extends Pick<
	WaitForPortOptions,
	'isUpdating' | 'onUpdating' | 'timeoutMs'
> {
	findListener?: (port: number, launchedPid: number) => null | number;
	label: string;
	logsDir: string;
	port: number;
}

/** Wait until the launched process, or one beneath it, listens on the port, and record that one. */
export async function waitForService(
	service: LaunchedService,
	options: WaitForServiceOptions,
): Promise<LaunchResult> {
	const { findListener = findOwnListener, label, logsDir, port, ...wait } = options;
	let isAnswered = false;
	const result = await waitForPort(port, label, {
		...wait,
		// Asked first in every round, so what an earlier round found doesn't count any more.
		isAlive: () => {
			isAnswered = false;
			return isProcessAlive(service.pid);
		},
		isReady: () => {
			isAnswered = true;
			const pid = findListener(port, service.pid);
			if (pid !== null) service.listener = recordListener(logsDir, service.name, pid);
			return pid !== null;
		},
	});
	return result === 'timeout' && isAnswered ? 'occupied' : result;
}
