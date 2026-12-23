/**
 * The logo claims of `scripts/test-workspace-subresource-existence.ts`.
 *
 * The sidebar shows a workspace's logo to every member. It used to ask the Files download for it,
 * which refuses an `<img>` (no workspace header) and refuses a member who did not upload the file,
 * so everyone but a SYSOP saw a broken image. These claims send what the browser sends: a cookie
 * and no workspace header.
 */
import { getDb } from '../../backend/src/db/index.ts';
import { fileUploads } from '../../backend/src/db/schema/fileUploads.ts';
import { softDelete, upload } from '../../backend/src/services/fileService.ts';
import {
	addMember,
	getById,
	removeMember,
	update,
	updateMemberRole,
} from '../../backend/src/services/workspaceService.ts';
import { getStorageAdapter } from '../../backend/src/storage/index.ts';
import { assert } from './workspace-subresource-tally.ts';
import { type App, call, type World } from './workspace-subresource-world.ts';

/** A 1x1 PNG. */
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64',
);

/** Upload one file into a workspace, by default as the SYSOP, so no member under test owns it. */
async function store(
	world: World,
	workspaceId: number,
	mimeType: string,
	data: Buffer,
	uploadedBy: number = world.sysop.userId,
): Promise<number> {
	const originalName = mimeType === 'image/png' ? 'logo.png' : 'logo.txt';
	const { id } = await upload({
		data,
		mimeType,
		originalName,
		size: data.length,
		uploadedBy,
		workspaceId,
	});
	return id;
}

/** Take the stored bytes away again; the rows go with the temporary database. */
async function removeStored(ids: number[]): Promise<void> {
	const rows = getDb().select().from(fileUploads).all();
	for (const row of rows.filter(({ id }) => ids.includes(id))) {
		await getStorageAdapter().delete(row.storagePath);
		if (row.thumbnailKey) await getStorageAdapter().delete(row.thumbnailKey);
	}
}

/**
 * A workspace admin below global ADMIN may read only their own uploads, so they may not make
 * someone else's file the logo, which would show it to them and to every member.
 *
 * The SYSOP's logo is already saved, and stays the saved one after every refusal.
 */
async function checkLogoChoice(app: App, world: World, savedLogo: number): Promise<void> {
	const { deletedMember: admin, memberWorkspace, sysop } = world;
	const others = await store(world, memberWorkspace, 'image/png', PNG);
	const own = await store(world, memberWorkspace, 'image/png', PNG, admin.userId);
	const save = async (logoFileId: number): Promise<number> => {
		const response = await call(app, 'PUT', `/workspaces/${String(memberWorkspace)}`, admin, {
			settings: { branding: { logoFileId } },
		});
		return response.status;
	};
	updateMemberRole(memberWorkspace, admin.userId, 'ADMIN', sysop.userId);
	try {
		const refused = await save(others);
		assert(
			refused === 403,
			`someone else's file as the logo must be 403, not ${String(refused)}`,
		);
		assert(
			getById(memberWorkspace)?.settings?.branding?.logoFileId === savedLogo,
			'a refused logo must leave the saved one in place',
		);
		const absent = await save(999_999);
		assert(absent === 404, `a logo id naming no file must be 404, not ${String(absent)}`);
		const unchanged = await save(savedLogo);
		assert(unchanged === 200, `an unchanged logo must still save, not ${String(unchanged)}`);
		const mine = await save(own);
		assert(mine === 200, `the caller's own upload must save, not ${String(mine)}`);
	} finally {
		await removeStored([others, own]);
	}
}

/**
 * Claim 7: every member sees the logo of a workspace they belong to, and nobody else's file.
 *
 * @param app - The started application.
 * @param world - The workspaces and accounts the requests name.
 */
async function checkMemberSeesLogo(app: App, world: World): Promise<void> {
	const { emptyWorkspace: second, memberWorkspace: first, outsider, sysop } = world;
	const member = world.deletedMember;
	const logoOf = (id: number, who = member) =>
		call(app, 'GET', `/workspaces/${String(id)}/branding/logo`, who);
	const saveLogo = (id: number, logoFileId: number) =>
		update(id, { settings: { branding: { logoFileId } }, updatedBy: sysop.userId });

	const secondPng = Buffer.concat([PNG, Buffer.from([0])]);
	const stored = [
		await store(world, first, 'image/png', PNG),
		await store(world, second, 'image/png', secondPng),
		await store(world, first, 'text/plain', Buffer.from('not an image')),
	];
	const [firstLogo = 0, secondLogo = 0, textFile = 0] = stored;
	addMember(first, member.userId, 'VIEWER', sysop.userId);
	addMember(second, member.userId, 'VIEWER', sysop.userId);

	try {
		const unset = await logoOf(first);
		assert(unset.status === 404, `no saved logo must answer 404, not ${String(unset.status)}`);

		saveLogo(first, firstLogo);
		saveLogo(second, secondLogo);
		for (const [id, bytes] of [
			[first, PNG],
			[second, secondPng],
		] as const) {
			const seen = await logoOf(id);
			const body = Buffer.from(await seen.arrayBuffer());
			assert(
				seen.status === 200 &&
					seen.headers.get('content-type') === 'image/png' &&
					body.equals(bytes),
				`a member who did not upload the logo must get that workspace's own image (status ${String(seen.status)})`,
			);
		}

		const refused = await logoOf(first, outsider);
		assert(refused.status === 403, `a non-member must get 403, not ${String(refused.status)}`);

		await checkLogoChoice(app, world, firstLogo);
		saveLogo(first, secondLogo);
		const foreign = await logoOf(first);
		assert(
			foreign.status === 404,
			`a logo id naming another workspace's file must answer 404, not ${String(foreign.status)}`,
		);

		saveLogo(first, textFile);
		const text = await logoOf(first);
		assert(text.status === 404, `a non-image must answer 404, not ${String(text.status)}`);

		saveLogo(first, firstLogo);
		softDelete(firstLogo, sysop.userId);
		const deleted = await logoOf(first);
		assert(
			deleted.status === 404,
			`a deleted logo must answer 404, not ${String(deleted.status)}`,
		);
	} finally {
		removeMember(first, member.userId);
		removeMember(second, member.userId);
		await removeStored(stored);
	}
}

export { checkMemberSeesLogo };
