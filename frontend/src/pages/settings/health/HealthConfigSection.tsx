import type { HealthCheckConfig } from '@/api/health';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

import { type HealthConfigMutation, HealthNumericForm } from './HealthNumericForm';
import { CHECK_ORDER } from './healthStatusUtils';

interface HealthConfigSectionProps {
	config: HealthCheckConfig | undefined;
	configLoading: boolean;
	updateConfigMutation: HealthConfigMutation;
}

/**
 * Derived from CHECK_ORDER, not a second hand-written list. This row and the check cards further up
 * the page show the same four checks and used to disagree on their order; keeping the sequence in
 * one place is what stops them drifting apart again.
 */
const enabledChecks = CHECK_ORDER.map((key) => ({
	key,
	label: key.charAt(0).toUpperCase() + key.slice(1),
}));

/**
 * Health check configuration. The alerting switch, the alert threshold and the per-check switches
 * save as soon as they change; the five numeric settings are one form (HealthNumericForm) saved
 * with its own button, so a value is never stored half-typed.
 */
export function HealthConfigSection({
	config,
	configLoading,
	updateConfigMutation,
}: HealthConfigSectionProps) {
	const { isPending, mutate } = updateConfigMutation;

	function handleToggle(key: string, checked: boolean) {
		mutate({ enabled: { ...config?.enabled, [key]: checked } });
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle as="h3">Health Check Configuration</CardTitle>
				<CardDescription>
					Configure health check thresholds, alerting, enable/disable checks, and set log
					retention. Changes require the SYSOP role.
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				{configLoading || !config ? (
					<Skeleton className="h-32 w-full" />
				) : (
					<>
						<div className="grid gap-4 md:grid-cols-2">
							<div className="space-y-2">
								<Label htmlFor="alertsEnabled">Alerting</Label>
								<div className="flex items-center gap-2">
									<Switch
										checked={config.alertsEnabled}
										disabled={isPending}
										id="alertsEnabled"
										onCheckedChange={(checked) =>
											mutate({ alertsEnabled: checked })
										}
									/>
									<Label className="text-sm font-normal" htmlFor="alertsEnabled">
										Generate alerts on health degradation
									</Label>
								</div>
								<p className="text-xs text-muted-foreground">
									When disabled, health checks still run but no alerts are raised
								</p>
							</div>
							<div className="space-y-2">
								<Label htmlFor="alertThreshold">Alert Threshold</Label>
								<Select
									disabled={isPending}
									onValueChange={(value) =>
										mutate({
											alertThreshold:
												value as HealthCheckConfig['alertThreshold'],
										})
									}
									value={config.alertThreshold}>
									<SelectTrigger id="alertThreshold">
										<SelectValue placeholder="Select threshold" />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="degraded">Degraded</SelectItem>
										<SelectItem value="unhealthy">Unhealthy</SelectItem>
									</SelectContent>
								</Select>
								<p className="text-xs text-muted-foreground">
									Minimum severity that triggers an alert
								</p>
							</div>
						</div>
						<HealthNumericForm
							config={config}
							updateConfigMutation={updateConfigMutation}
						/>
						<div className="space-y-3">
							<Label>Enabled Checks</Label>
							<div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
								{enabledChecks.map((check) => (
									<div className="flex items-center gap-2" key={check.key}>
										<Switch
											checked={config.enabled[check.key] ?? true}
											disabled={isPending}
											id={`check-${check.key}`}
											onCheckedChange={(checked) =>
												handleToggle(check.key, checked)
											}
										/>
										<Label className="text-sm" htmlFor={`check-${check.key}`}>
											{check.label}
										</Label>
									</div>
								))}
							</div>
						</div>
					</>
				)}
			</CardContent>
		</Card>
	);
}
