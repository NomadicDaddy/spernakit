import { Plus, Save, X } from 'lucide-react';

import { Spinner } from '@/components/shared/Spinner';
import { Button } from '@/components/ui/button';

import { DashboardHeaderFrame } from './DashboardHeaderFrame';

interface DashboardEditHeaderProps {
	backTo: string;
	canMutate: boolean;
	canShare: boolean;
	dashboardName: string;
	isSharePending: boolean;
	isWriting: boolean;
	onAddWidget: () => void;
	onCancel: () => void;
	onRename: () => void;
	onSave: () => void;
	onShare: () => void;
	widgetCount: number;
}

function DashboardEditHeader({
	backTo,
	canMutate,
	canShare,
	dashboardName,
	isSharePending,
	isWriting,
	onAddWidget,
	onCancel,
	onRename,
	onSave,
	onShare,
	widgetCount,
}: DashboardEditHeaderProps) {
	return (
		<DashboardHeaderFrame
			backTo={backTo}
			canMutate={canMutate}
			canShare={canShare}
			dashboardName={dashboardName}
			isSharePending={isSharePending}
			isWriting={isWriting}
			onRename={onRename}
			onShare={onShare}
			widgetCount={widgetCount}>
			{canMutate && (
				<>
					<Button disabled={isWriting} onClick={onAddWidget} size="sm" variant="outline">
						<Plus aria-hidden className="size-4" />
						Add Widget
					</Button>
					<Button disabled={isWriting} onClick={onSave} size="sm">
						{isWriting ? <Spinner /> : <Save aria-hidden className="size-4" />}
						{isWriting ? 'Saving…' : 'Save'}
					</Button>
					<Button disabled={isWriting} onClick={onCancel} size="sm" variant="ghost">
						<X aria-hidden className="size-4" />
						Cancel
					</Button>
				</>
			)}
		</DashboardHeaderFrame>
	);
}

export { DashboardEditHeader };
export type { DashboardEditHeaderProps };
