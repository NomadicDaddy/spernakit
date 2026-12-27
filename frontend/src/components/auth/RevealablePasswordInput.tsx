import type { ComponentProps } from 'react';

import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * A password field with a button that shows what was typed. The button keeps one name and reports
 * its state in `aria-pressed` alone: a name that changed too would say the opposite of the state.
 */
function RevealablePasswordInput(props: Omit<ComponentProps<'input'>, 'className' | 'type'>) {
	const [isShown, setIsShown] = useState(false);
	const Icon = isShown ? EyeOff : Eye;
	return (
		<div className="relative">
			<Input {...props} className="pr-10" type={isShown ? 'text' : 'password'} />
			<Button
				aria-label="Show password"
				aria-pressed={isShown}
				className="absolute top-0 right-0 text-muted-foreground"
				onClick={() => setIsShown(!isShown)}
				size="icon"
				type="button"
				variant="ghost">
				<Icon aria-hidden="true" />
			</Button>
		</div>
	);
}

export { RevealablePasswordInput };
