import { Check, ChevronsUpDown } from 'lucide-react';
import { useState } from 'react';

import type { User } from '@/api/types';

import { LoadFailed } from '@/components/shared/LoadFailed';
import { Button } from '@/components/ui/button';
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

import { useUserSearch } from './useUserSearch';

type PickedUser = Pick<User, 'id' | 'username'>;

interface ActivityUserPickerProps {
	onSelect: (user: PickedUser) => void;
	selected: null | PickedUser;
}

/** Chooses one account out of any number: a page of them at a time, and a search across all. */
function ActivityUserPicker({ onSelect, selected }: ActivityUserPickerProps) {
	const [open, setOpen] = useState(false);
	return (
		<Popover onOpenChange={setOpen} open={open}>
			<PopoverTrigger asChild>
				<Button
					aria-expanded={open}
					aria-label={selected ? `Select user: ${selected.username}` : 'Select user'}
					className="w-[220px] justify-between"
					role="combobox"
					variant="outline">
					<span className="truncate">{selected?.username ?? 'Select a user…'}</span>
					<ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 opacity-50" />
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-72 p-0">
				<UserList
					onSelect={(user) => {
						onSelect(user);
						setOpen(false);
					}}
					selectedId={selected?.id ?? null}
				/>
			</PopoverContent>
		</Popover>
	);
}

interface UserOptionProps {
	isSelected: boolean;
	onPick: (user: User) => void;
	user: User;
}

function UserOption({ isSelected, onPick, user }: UserOptionProps) {
	return (
		<CommandItem onSelect={() => onPick(user)} value={String(user.id)}>
			<Check aria-hidden="true" className={cn('size-4', !isSelected && 'opacity-0')} />
			<span className="flex min-w-0 flex-col">
				<span className="truncate font-medium">{user.username}</span>
				<span className="truncate text-xs text-muted-foreground">{user.email}</span>
			</span>
		</CommandItem>
	);
}

interface PagerProps {
	onPage: (page: number) => void;
	page: number;
	pageCount: number;
}

function Pager({ onPage, page, pageCount }: PagerProps) {
	return (
		<div className="flex items-center justify-between border-t p-2 text-sm">
			<Button
				disabled={page === 1}
				onClick={() => onPage(page - 1)}
				size="sm"
				variant="ghost">
				Previous
			</Button>
			<span aria-live="polite" className="text-muted-foreground tabular-nums">
				Page {page} of {pageCount}
			</span>
			<Button
				disabled={page >= pageCount}
				onClick={() => onPage(page + 1)}
				size="sm"
				variant="ghost">
				Next
			</Button>
		</div>
	);
}

/** The user that Enter picks: the one pointed at or, after a search or on another page, the first. */
function useHighlightedUser(users: User[]): [string, (id: string) => void] {
	const [pointedAt, setPointedAt] = useState('');
	const isListed = users.some((user) => String(user.id) === pointedAt);
	return [isListed ? pointedAt : String(users[0]?.id ?? ''), setPointedAt];
}

interface UserListProps {
	onSelect: (user: PickedUser) => void;
	selectedId: null | number;
}

interface UserOptionsProps extends UserListProps {
	list: ReturnType<typeof useUserSearch>;
}

function UserOptions({ list, onSelect, selectedId }: UserOptionsProps) {
	const pick = ({ id, username }: User): void => {
		// Enter right after typing would take a user of the list before.
		if (!list.isOutdated) onSelect({ id, username });
	};

	return (
		<CommandList>
			<CommandEmpty>{list.isFetching ? 'Loading…' : 'No matching users'}</CommandEmpty>
			<CommandGroup>
				{list.users.map((user) => (
					<UserOption
						isSelected={user.id === selectedId}
						key={user.id}
						onPick={pick}
						user={user}
					/>
				))}
			</CommandGroup>
		</CommandList>
	);
}

function UserList({ onSelect, selectedId }: UserListProps) {
	const list = useUserSearch();
	const [highlighted, setHighlighted] = useHighlightedUser(list.users);

	// Command takes every Enter inside it for the highlighted user, so the buttons are outside.
	return (
		<>
			<Command
				className="h-auto"
				onValueChange={setHighlighted}
				shouldFilter={false}
				value={highlighted}>
				<CommandInput
					aria-label="Search users"
					onValueChange={list.setSearch}
					placeholder="Search by username or email…"
					value={list.search}
				/>
				{!list.hasFailed && (
					<UserOptions list={list} onSelect={onSelect} selectedId={selectedId} />
				)}
			</Command>
			{list.hasFailed && (
				<LoadFailed headingLevel="h4" onRetry={list.retry} what="the users" />
			)}
			{list.pageCount > 1 && (
				<Pager onPage={list.setPage} page={list.page} pageCount={list.pageCount} />
			)}
		</>
	);
}

export { ActivityUserPicker };
export type { PickedUser };
