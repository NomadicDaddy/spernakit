import { Elysia } from 'elysia';

import { getConfig } from '../config/configLoader.ts';
import { HTTP_STATUS } from '../constants/httpStatus.ts';
import { notFoundError, RESOURCE_ERROR_CODES } from '../utils/errorResponse.ts';

/** How long a copy of the file holds. RFC 9116 asks for less than a year. */
const VALID_FOR_MS = 180 * 24 * 60 * 60 * 1000;

/**
 * Where to report a security problem (RFC 9116), at the fixed path scanners and reporters look for,
 * outside the API. An app without a contact of its own has no such file. The end date moves with
 * each response, because one set at build time would pass while the app keeps running.
 */
const securityTxtRoutes = new Elysia({ name: 'security-txt' }).get(
	'/.well-known/security.txt',
	({ set }) => {
		const contact = getConfig().app.securityContact;
		if (contact === '') {
			set.status = HTTP_STATUS.NOT_FOUND;
			return notFoundError('Resource', RESOURCE_ERROR_CODES.RESOURCE_NOT_FOUND);
		}
		set.headers['content-type'] = 'text/plain; charset=utf-8';
		return [
			`Contact: ${contact}`,
			`Expires: ${new Date(Date.now() + VALID_FOR_MS).toISOString()}`,
			'Preferred-Languages: en',
			'',
		].join('\n');
	},
);

export { securityTxtRoutes };
