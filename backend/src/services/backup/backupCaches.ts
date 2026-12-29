import { clearPasswordChangeCache } from '../../utils/passwordChangeCache.ts';
import { clearAuthSettingsCache } from '../auth/authSecurityService.ts';
import { invalidateHealthCache } from '../health/healthChecks.ts';
import { settingsCache } from '../settings/settingsQueries.ts';
import { clearSmtpConfigCache } from '../smtp/smtpConfigService.ts';
import { clearUserProfileCache } from '../user/userCrudHelpers.ts';

/**
 * Forget what the services remember of the database, after a restore or its rollback put another one
 * in its place. The dashboard's figures aren't among it: they are kept for a few seconds only.
 */
function clearCachesOfReplacedDatabase(): void {
	settingsCache.clear();
	clearAuthSettingsCache();
	clearPasswordChangeCache();
	clearSmtpConfigCache();
	clearUserProfileCache();
	invalidateHealthCache();
}

export { clearCachesOfReplacedDatabase };
