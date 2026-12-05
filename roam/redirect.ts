/**
 * Roam fork overlay — redirection wiring.
 *
 * Everything that decides *which* helper app, executable, and socket a request
 * is redirected to lives here, so upstream `src/platform/*` stays a pure
 * transport. Keep this module free of transport concerns.
 */
import { constants as fsConstants } from "node:fs";
import { access, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveMacosHelperAppPath } from "./helper-path.mjs";
import { ROAM_BUNDLE_ID, ROAM_SOCKET_DIR_NAME, ROAM_SOCKET_FILE_NAME } from "./identity.mjs";

export const ROAM_HELPER_BUNDLE_ID = ROAM_BUNDLE_ID;

/** Resolved app bundle: explicit override > legacy system install > per-user. */
export const ROAM_HELPER_APP_PATH = resolveMacosHelperAppPath();

/** The exact executable inside the resolved bundle, never a LaunchServices guess. */
export const ROAM_HELPER_APP_EXECUTABLE_PATH = path.join(ROAM_HELPER_APP_PATH, "Contents", "MacOS", "bridge");

const DEFAULT_ROAM_HELPER_SOCKET_PATH = path.join(os.homedir(), "Library", "Caches", ROAM_SOCKET_DIR_NAME, ROAM_SOCKET_FILE_NAME);

/** Socket redirection: an external daemon can be addressed for tests and shared use. */
export const ROAM_HELPER_SOCKET_PATH = process.env.PI_CU_SOCKET_PATH ?? DEFAULT_ROAM_HELPER_SOCKET_PATH;

/** True when an externally mounted socket was requested, so install/repair must stand down. */
export const usingRedirectedHelperSocket = ROAM_HELPER_SOCKET_PATH !== DEFAULT_ROAM_HELPER_SOCKET_PATH;

export async function isExecutable(filePath: string): Promise<boolean> {
	try {
		await access(filePath, fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * Does the daemon running behind the socket come from the redirect we resolved?
 * A legacy bundle with the same bundle id must not pass this check.
 */
export async function daemonResolvesToRedirectedExecutable(reportedExecutablePath?: string): Promise<boolean> {
	if (!reportedExecutablePath) return true;
	const [actualPath, expectedPath] = await Promise.all([
		realpath(reportedExecutablePath).catch(() => path.resolve(reportedExecutablePath)),
		realpath(ROAM_HELPER_APP_EXECUTABLE_PATH).catch(() => path.resolve(ROAM_HELPER_APP_EXECUTABLE_PATH)),
	]);
	return actualPath === expectedPath;
}