import { Check, Circle } from 'lucide-react';
import { PASSWORD_MIN_LENGTH, PASSWORD_RULES } from 'spernakit-shared';

import { cn } from '@/lib/utils';

interface PasswordRequirementsProps {
	/** For the password field's `aria-describedby`. */
	id: string;
	password: string;
	requireSpecialCharacter: boolean;
}

type StrengthLevel = 'fair' | 'good' | 'strong' | 'weak';

interface PasswordStrengthIndicatorProps {
	className?: string;
	password: string;
}

/** Shared character-class rules (lowercase, uppercase, digit, special) — mirrors backend. */
const CHARACTER_RULES = PASSWORD_RULES.filter(
	(rule) => rule.id !== 'maxLength' && rule.id !== 'minLength',
);

function calculateStrength(password: string): { level: StrengthLevel; score: number } {
	if (!password) {
		return { level: 'weak', score: 0 };
	}

	let score = 0;

	if (password.length >= PASSWORD_MIN_LENGTH) score += 1;
	if (password.length >= 12) score += 1;
	if (password.length >= 16) score += 1;
	for (const rule of CHARACTER_RULES) {
		if (rule.test(password)) score += 1;
	}

	let level: StrengthLevel;
	if (score <= 2) {
		level = 'weak';
	} else if (score <= 4) {
		level = 'fair';
	} else if (score <= 5) {
		level = 'good';
	} else {
		level = 'strong';
	}

	return { level, score };
}

/**
 * Three semantic hues, four steps. `fair` and `good` share the warning hue and separate on bar
 * opacity and on the score width, because the app has three state colours and inventing a fourth
 * raw palette value here is how colour drifts out of the token pipeline in the first place.
 */
const strengthConfig: Record<StrengthLevel, { barClass: string; color: string; label: string }> = {
	fair: { barClass: 'bg-warning/60', color: 'text-warning', label: 'Fair' },
	good: { barClass: 'bg-warning', color: 'text-warning', label: 'Good' },
	strong: { barClass: 'bg-success', color: 'text-success', label: 'Strong' },
	weak: { barClass: 'bg-destructive', color: 'text-destructive', label: 'Weak' },
};

function PasswordStrengthIndicator({ className, password }: PasswordStrengthIndicatorProps) {
	const { level, score } = calculateStrength(password);

	if (!password) {
		return null;
	}

	const config = strengthConfig[level];
	const maxScore = 7;
	const percentage = (score / maxScore) * 100;

	return (
		<div aria-live="polite" className={cn('space-y-1', className)}>
			<div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
				<div
					className={cn(
						'w-full origin-left transition-[transform,background-color] duration-300',
						config.barClass,
					)}
					style={{ transform: `scaleX(${percentage / 100})` }}
				/>
			</div>
			<p className={cn('text-xs', config.color)}>
				Password strength: <span className="font-medium">{config.label}</span>
			</p>
		</div>
	);
}

/**
 * The rules a password must meet, listed before anything is typed, each marked once it is met. The
 * wording is that of the shared rules, so the list and a refusal say the same.
 */
function PasswordRequirements({
	id,
	password,
	requireSpecialCharacter,
}: PasswordRequirementsProps) {
	const rules = PASSWORD_RULES.filter((rule) => !rule.optional || requireSpecialCharacter);
	return (
		<div className="text-xs text-muted-foreground" id={id}>
			<p>Password must</p>
			<ul className="mt-1 space-y-1">
				{rules.map((rule) => {
					const isMet = password.length > 0 && rule.test(password);
					const Icon = isMet ? Check : Circle;
					return (
						<li
							className={cn('flex items-center gap-1.5', isMet && 'text-success')}
							key={rule.id}>
							<Icon aria-hidden="true" className="size-3 shrink-0" />
							<span>
								{rule.message.replace(/^Password must /, '')}
								<span className="sr-only">{isMet ? ' (met)' : ' (not met)'}</span>
							</span>
						</li>
					);
				})}
			</ul>
		</div>
	);
}

export { PasswordRequirements, PasswordStrengthIndicator };
export type { PasswordRequirementsProps, PasswordStrengthIndicatorProps };
