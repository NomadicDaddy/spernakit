import { startTransition, type SyntheticEvent } from 'react';

/**
 * Submit handler that runs a form action without emptying the form.
 *
 * React resets a form's uncontrolled inputs whenever a function passed as `<form action>` finishes,
 * also when it finished by returning an error. A mismatched password then costs the user every field
 * they typed. Pass this to `onSubmit` instead of passing the action to `action`; `useActionState`
 * still reports the pending state.
 *
 * @param action - The dispatcher returned by `useActionState`.
 * @returns The form's submit handler.
 */
function keepFormFields(
	action: (formData: FormData) => void,
): (event: SyntheticEvent<HTMLFormElement>) => void {
	return (event) => {
		event.preventDefault();
		const formData = new FormData(event.currentTarget);
		startTransition(() => action(formData));
	};
}

export { keepFormFields };
