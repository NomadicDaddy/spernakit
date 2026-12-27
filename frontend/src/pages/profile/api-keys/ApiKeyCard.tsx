import { Trash2 } from 'lucide-react';

import type { ApiKey, ApiKeyScope } from '@/api/types';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useFormatters } from '@/hooks/useFormatters';

function scopeBadgeVariant(scope: ApiKeyScope) {
	switch (scope) {
		case 'admin':
			return 'destructive' as const;
		case 'write':
			return 'default' as const;
		default:
			return 'secondary' as const;
	}
}

/** Why a key no longer works, or null while it does. */
function endedLabel(key: ApiKey): 'Expired' | 'Revoked' | null {
	if (!key.isActive) return 'Revoked';
	return isPast(key.expiresAt) ? 'Expired' : null;
}

function isPast(date: null | string): boolean {
	return date !== null && new Date(date) <= new Date();
}

interface ApiKeyCardProps {
	keyItem: ApiKey;
	onRevoke: (key: ApiKey) => void;
}

function ApiKeyCard({ keyItem, onRevoke }: ApiKeyCardProps) {
	const { formatDate } = useFormatters();
	const ended = endedLabel(keyItem);
	return (
		<div className="flex items-center justify-between rounded-lg border p-4">
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className="font-medium">{keyItem.keyName}</span>
					<Badge variant={scopeBadgeVariant(keyItem.keyScope)}>{keyItem.keyScope}</Badge>
					{ended && <Badge variant="outline">{ended}</Badge>}
				</div>
				<div className="mt-1 text-xs text-muted-foreground">
					Created {formatDate(keyItem.createdAt)}
					{keyItem.lastUsedAt && (
						<> &middot; Last used {formatDate(keyItem.lastUsedAt)}</>
					)}
					{keyItem.expiresAt && (
						<>
							{' '}
							&middot; {isPast(keyItem.expiresAt) ? 'Expired' : 'Expires'}{' '}
							{formatDate(keyItem.expiresAt)}
						</>
					)}
				</div>
			</div>
			{keyItem.isActive && (
				<Button
					aria-label="Revoke API key"
					onClick={() => onRevoke(keyItem)}
					size="icon"
					variant="ghost">
					<Trash2 className="h-4 w-4" />
				</Button>
			)}
		</div>
	);
}

export { ApiKeyCard };
