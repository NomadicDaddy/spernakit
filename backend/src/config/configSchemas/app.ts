import { Type } from '../configSchemaHelpers';

export const appSchema = Type.Object({
	description: Type.String(),
	name: Type.String(),
	/** Where security.txt sends reporters; empty means that the app serves no such file. */
	securityContact: Type.String({ default: '' }),
	slug: Type.String(),
});
