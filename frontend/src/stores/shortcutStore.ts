import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { debouncedLocalStorage } from '@/lib/debouncedStorage';
import { STORAGE_KEYS } from '@/lib/storageKeys';

interface ShortcutState {
	/** Whether shortcuts made of plain characters (`?`, `g d`) respond. */
	characterKeys: boolean;
	setCharacterKeys: (characterKeys: boolean) => void;
}

/**
 * Keyboard shortcut preference for this browser. Signing out keeps it, unlike the theme and the
 * sidebar: someone who triggers these keys by accident would otherwise have to turn them off again
 * after every sign-in.
 */
const useShortcutStore = create<ShortcutState>()(
	persist(
		(set) => ({
			characterKeys: true,
			setCharacterKeys: (characterKeys: boolean) => {
				set({ characterKeys });
			},
		}),
		{
			migrate: (persisted) => persisted as ShortcutState,
			name: STORAGE_KEYS.shortcuts,
			storage: debouncedLocalStorage<ShortcutState>(),
			version: 1,
		},
	),
);

export { useShortcutStore };
