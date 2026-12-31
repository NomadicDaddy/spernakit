import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { type TaskInfo, updateTask } from '@/api/tasks';

/** Change a task's interval or turn it on or off, and say how that went. */
function useTaskUpdate({ name, title }: TaskInfo) {
	const queryClient = useQueryClient();

	return useMutation({
		mutationFn: (payload: { cronExpression?: string; enabled?: boolean }) =>
			updateTask(name, payload),
		onError: () => {
			toast.error(`Couldn't update “${title}”. Try again.`);
		},
		onSuccess: () => {
			toast.success(`“${title}” updated`);
			// Returned, so the update counts as pending until the row shows the new values.
			return queryClient.invalidateQueries({ queryKey: ['tasks'] });
		},
	});
}

export { useTaskUpdate };
