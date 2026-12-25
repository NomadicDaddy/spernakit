import { useState } from 'react';

import { useWorkspace } from '@/hooks/useWorkspace';
import { cn } from '@/lib/utils';

interface SidebarBrandProps {
	collapsed: boolean;
}

interface WorkspaceLogoProps extends SidebarBrandProps {
	name: string;
	src: string;
}

/** A workspace's logo, or the app name once the image has failed to load. */
function WorkspaceLogo({ collapsed, name, src }: WorkspaceLogoProps) {
	const [failed, setFailed] = useState(false);
	if (failed) return <AppName collapsed={collapsed} />;

	return (
		<img
			alt={`${name} logo`}
			className={cn('h-8 w-auto object-contain', collapsed && 'mx-auto')}
			height={32}
			onError={() => setFailed(true)}
			src={src}
			width={32}
		/>
	);
}

function AppName({ collapsed }: SidebarBrandProps) {
	return (
		<span
			className={cn(
				'bg-clip-text font-display text-xl text-transparent',
				collapsed ? 'mx-auto font-bold' : 'font-semibold tracking-tight',
			)}
			style={{ backgroundImage: 'var(--brand-gradient)' }}
			translate="no">
			{collapsed ? __APP_NAME__[0] : __APP_NAME__}
		</span>
	);
}

/**
 * The mark at the top of the sidebar: the active workspace's logo when it has one that loads,
 * otherwise the app name, or its first letter when the sidebar is collapsed.
 */
function SidebarBrand({ collapsed }: SidebarBrandProps) {
	const { activeWorkspace } = useWorkspace();
	const logoFileId = activeWorkspace?.settings?.branding?.logoFileId;

	if (!activeWorkspace || !logoFileId) return <AppName collapsed={collapsed} />;

	// The file id is only there to make the address change with a new logo.
	const src = `/api/v1/workspaces/${String(activeWorkspace.id)}/branding/logo?v=${String(logoFileId)}`;
	// Keyed by address, so switching workspace tries again after a failed load.
	return <WorkspaceLogo collapsed={collapsed} key={src} name={activeWorkspace.name} src={src} />;
}

export { SidebarBrand };
