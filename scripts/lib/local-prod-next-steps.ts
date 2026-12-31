/** The volume that the image and the compose files set up for the file with the first sign-ins. */
export const SIGN_INS_FOLDER = '/first-sign-ins';

/** What the operator does after `deploy:local-prod` has written the deploy folder. */
export function printNextSteps(deployDir: string, frontendUrl: string, slug: string): void {
	const signIns = `${SIGN_INS_FOLDER}/${slug}-first-sign-ins.txt`;
	console.log(`
Next steps:
  cd ${deployDir}
  docker compose --env-file compose.vars up -d
  docker compose --env-file compose.vars logs -f

App will be reachable at ${frontendUrl}

A new installation writes its first sign-ins into a file. Read it, then delete it:
  docker exec ${slug} cat ${signIns}
  docker exec ${slug} rm ${signIns}`);
}
