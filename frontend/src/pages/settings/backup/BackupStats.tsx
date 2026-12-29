import { Clock, Database, HardDrive } from 'lucide-react';

import type { BackupFile } from '@/api/backup';

import { StatCard } from '@/components/shared/charts/StatCard';
import { useFormatters } from '@/hooks/useFormatters';
import { formatBytes } from '@/lib/formatters';

/**
 * What the strip above the list used to say was `Last backup: 08/09/2026 16:29
 * [536.04 KB]` — a verbatim duplicate of the first row 30px below it. The three facts an
 * operator actually wants before touching this surface are how recent the newest restore
 * point is, how many exist, and what they cost on disk; the count in particular was only
 * ever rendered inside a pagination line that stayed hidden below 20 backups.
 */
function BackupStats({ backups, isUnknown }: { backups: BackupFile[]; isUnknown: boolean }) {
	const { formatDateTime, formatTimestamp } = useFormatters();
	const totalBytes = backups.reduce((sum, backup) => sum + backup.sizeBytes, 0);
	// Newest first. `lastBackup` is the last attempt, which may have failed and left no archive.
	const latest = backups[0];
	/** Without the list, "Never" and "0" would be claims. */
	const say = (value: number | string) => (isUnknown ? '—' : value);

	return (
		<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
			<StatCard
				icon={<Clock aria-hidden="true" className="size-4" />}
				title="Latest backup"
				value={say(latest ? formatTimestamp(latest.timestamp) : 'Never')}
				{...(latest ? { subtitle: formatDateTime(latest.timestamp) } : {})}
			/>
			<StatCard
				icon={<Database aria-hidden="true" className="size-4" />}
				title="Restore points"
				value={say(backups.length)}
			/>
			<StatCard
				icon={<HardDrive aria-hidden="true" className="size-4" />}
				title="Total size"
				value={say(formatBytes(totalBytes))}
			/>
		</div>
	);
}

export { BackupStats };
