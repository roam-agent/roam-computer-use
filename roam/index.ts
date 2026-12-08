/**
 * Roam fork overlay entry.
 *
 * This folder is this fork's *extension* surface, mirroring how the pi repo
 * keeps fork-local behavior under its own `.roam/` folder and how the `plus`
 * packages layer over upstream: upstream `src/` stays boring, and every
 * deliberate override is reachable from here.
 *
 * Concerns live here today:
 *  - `identity.ts` — the shipped identity: app bundle, bundle id, socket, signing
 *    identity, package and repository names. The only place these values exist.
 *  - `redirect.ts` — redirection wiring: which helper app/executable/socket.
 *  - `repair.ts`   — defect fixing: protocol/executable mismatch repair.
 *  - `host-guard.ts` — self-protection: never launch or signal the app hosting Pi.
 */
export {
	ROAM_APP_BUNDLE_NAME,
	ROAM_APP_NAME,
	ROAM_BUNDLE_ID,
	ROAM_LOCAL_SIGNING_COMMON_NAME,
	ROAM_LOG_PREFIX,
	ROAM_PACKAGE_NAME,
	ROAM_RELEASE_ASSET,
	ROAM_REPO_SLUG,
	ROAM_REPO_URL,
	ROAM_SIGNING_ORG,
	ROAM_SOCKET_DIR_NAME,
	ROAM_SOCKET_FILE_NAME,
	UPSTREAM_PACKAGE_NAME,
	UPSTREAM_REPO_SLUG,
	UPSTREAM_REPO_URL,
} from "./identity.mjs";
export {
	ROAM_HELPER_APP_EXECUTABLE_PATH,
	ROAM_HELPER_APP_PATH,
	ROAM_HELPER_BUNDLE_ID,
	ROAM_HELPER_SOCKET_PATH,
	daemonResolvesToRedirectedExecutable,
	isExecutable,
	usingRedirectedHelperSocket,
} from "./redirect.ts";
export {
	ROAM_HELPER_PROTOCOL_VERSION,
	ROAM_HELPER_SETUP_TIMEOUT_MS,
	createHelperRepair,
	describeHelperDefect,
	detectHelperDefect,
	type RoamHelperDefect,
	type RoamHelperDefectKind,
	type RoamHelperRepairHost,
} from "./repair.ts";
export { resolveMacosHelperAppPath, type MacosHelperPathOptions } from "./helper-path.mjs";export {
	assertNotHostApplication,
	hostAppBundle,
	resolveSetupRuntime,
	sameAppBundle,
	type ScriptRuntime,
	type ScriptRuntimeMode,
} from "./host-guard.ts";
