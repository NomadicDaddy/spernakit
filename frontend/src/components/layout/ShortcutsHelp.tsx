import { useEffect, useState } from 'react';

import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { getShortcuts, type Shortcut } from '@/hooks/useKeyboardShortcuts';
import { useShortcutStore } from '@/stores/shortcutStore';

/** Turns the plain-key shortcuts off for someone whose keyboard or speech input presses them by accident. */
function CharacterKeysSwitch() {
	const characterKeys = useShortcutStore((s) => s.characterKeys);
	const setCharacterKeys = useShortcutStore((s) => s.setCharacterKeys);

	return (
		<div className="flex items-start justify-between gap-4 border-b pb-4">
			<div className="space-y-1">
				<Label htmlFor="character-key-shortcuts">Character-key shortcuts</Label>
				<p className="text-xs text-muted-foreground" id="character-key-shortcuts-hint">
					Plain keys such as ? and g d. Turn them off if you press them by accident;
					shortcuts with Ctrl or Cmd still work.
				</p>
			</div>
			<Switch
				aria-describedby="character-key-shortcuts-hint"
				checked={characterKeys}
				id="character-key-shortcuts"
				onCheckedChange={setCharacterKeys}
			/>
		</div>
	);
}

/** One shortcut with its key, or "Off" for a plain key while those are turned off. */
function ShortcutRow({ shortcut }: { shortcut: Shortcut }) {
	const characterKeys = useShortcutStore((s) => s.characterKeys);
	const responds = characterKeys || /^(?:mod|ctrl)\+/.test(shortcut.key);

	return (
		<div className="flex items-center justify-between py-2">
			<span className="text-sm">{shortcut.description}</span>
			{responds ? (
				<kbd className="rounded bg-muted px-2 py-1 font-mono text-xs">{shortcut.label}</kbd>
			) : (
				<span className="px-2 py-1 text-xs text-muted-foreground">Off</span>
			)}
		</div>
	);
}

/** Dialog listing all registered keyboard shortcuts. Opened with `?` or Ctrl+/, or from the user menu. */
function ShortcutsHelp() {
	const [open, setOpen] = useState(false);

	const items = open ? getShortcuts() : [];

	// Expose open function globally so keyboard handler can trigger it
	useEffect(() => {
		function handleOpen() {
			setOpen(true);
		}
		window.addEventListener('shortcuts-help:open', handleOpen);
		return () => {
			window.removeEventListener('shortcuts-help:open', handleOpen);
		};
	}, []);

	return (
		<Dialog onOpenChange={setOpen} open={open}>
			<DialogContent className="max-w-md">
				<DialogHeader>
					<DialogTitle>Keyboard Shortcuts</DialogTitle>
					<DialogDescription>
						Available keyboard shortcuts for quick navigation and actions.
					</DialogDescription>
				</DialogHeader>
				<CharacterKeysSwitch />
				<div className="space-y-1">
					{items.map((shortcut) => (
						<ShortcutRow key={shortcut.key} shortcut={shortcut} />
					))}
					{items.length === 0 && (
						<p className="text-sm text-muted-foreground">No shortcuts registered.</p>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}

export { ShortcutsHelp };
