import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { debouncedLocalStorage } from '@/lib/debouncedStorage';
import { DEFAULT_ITEMS_PER_PAGE } from '@/lib/pageSize';
import { STORAGE_KEYS } from '@/lib/storageKeys';

type ContainerWidth = 'centered' | 'full-width';
type Density = 'comfortable' | 'compact' | 'relaxed';
type LayoutMode = 'sidebar' | 'topbar';

interface LayoutState {
	containerWidth: ContainerWidth;
	density: Density;
	/** The layout is the user's own, as the server gave it or they just set it. */
	isLayoutKnown: boolean;
	itemsPerPage: number;
	layoutMode: LayoutMode;
	reset: () => void;
	setContainerWidth: (width: ContainerWidth) => void;
	setDensity: (density: Density) => void;
	setItemsPerPage: (count: number) => void;
	setLayoutMode: (mode: LayoutMode) => void;
}

/** Initial layout values — restored on logout via {@link LayoutState.reset}. */
const LAYOUT_DEFAULTS: Pick<
	LayoutState,
	'containerWidth' | 'density' | 'isLayoutKnown' | 'itemsPerPage' | 'layoutMode'
> = {
	containerWidth: 'centered',
	density: 'comfortable',
	isLayoutKnown: false,
	itemsPerPage: DEFAULT_ITEMS_PER_PAGE,
	layoutMode: 'sidebar',
};

/** Layout mode, container width, density, and rows-per-page state store. */
const useLayoutStore = create<LayoutState>()(
	persist(
		(set) => ({
			...LAYOUT_DEFAULTS,
			reset: () => {
				set(LAYOUT_DEFAULTS);
			},
			setContainerWidth: (containerWidth: ContainerWidth) => {
				set({ containerWidth });
			},
			setDensity: (density: Density) => {
				set({ density });
			},
			setItemsPerPage: (itemsPerPage: number) => {
				set({ itemsPerPage });
			},
			setLayoutMode: (layoutMode: LayoutMode) => {
				set({ isLayoutKnown: true, layoutMode });
			},
		}),
		{
			migrate: (persisted, version) => {
				const state = persisted as Record<string, unknown>;
				// Sequential migrations: add new `if (version < N)` blocks when bumping version
				if (version < 1) {
					state.layoutOverridden = true;
				}
				if (version < 2) {
					state.density = state.density ?? 'comfortable';
				}
				if (version < 3) {
					state.itemsPerPage = state.itemsPerPage ?? DEFAULT_ITEMS_PER_PAGE;
				}
				if (version < 4) {
					state.isLayoutKnown = state.layoutOverridden;
				}
				return {
					containerWidth: (state.containerWidth as ContainerWidth) ?? 'centered',
					density: (state.density as Density) ?? 'comfortable',
					isLayoutKnown: (state.isLayoutKnown as boolean) ?? false,
					itemsPerPage: (state.itemsPerPage as number) ?? DEFAULT_ITEMS_PER_PAGE,
					layoutMode: (state.layoutMode as LayoutMode) ?? 'sidebar',
				};
			},
			name: STORAGE_KEYS.layout,
			storage: debouncedLocalStorage(),
			version: 4,
		},
	),
);

export { DEFAULT_ITEMS_PER_PAGE, useLayoutStore };
export type { ContainerWidth, Density, LayoutMode };
