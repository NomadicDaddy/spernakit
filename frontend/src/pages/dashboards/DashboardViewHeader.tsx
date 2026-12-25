import { Edit2 } from 'lucide-react';

import { Button } from '@/components/ui/button';

import { DashboardHeaderFrame } from './DashboardHeaderFrame';

interface DashboardViewHeaderProps {
	backTo: string;
	canMutate: boolean;
	canShare: boolean;
	dashboardName: string;
	isSharePending: boolean;
	isWriting: boolean;
	onEdit: () => void;
	onRename: () => void;
	onShare: () => void;
	widgetCount: number;
}

function DashboardViewHeader({
	backTo,
	canMutate,
	canShare,
	dashboardName,
	isSharePending,
	isWriting,
	onEdit,
	onRename,
	onShare,
	widgetCount,
}: DashboardViewHeaderProps) {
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
				<Button disabled={isWriting} onClick={onEdit} size="sm" variant="outline">
					<Edit2 aria-hidden className="size-4" />
					Edit
				</Button>
			)}
		</DashboardHeaderFrame>
	);
}

export { DashboardViewHeader };
export type { DashboardViewHeaderProps };
