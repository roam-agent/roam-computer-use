/**
 * Single source of truth for the roam fork's shipped identity.
 *
 * Every artifact name, bundle id, socket location, and signing identity the fork
 * installs or publishes is defined here and imported by `roam/` and `scripts/`.
 * Nothing else in the repository may spell these values out; `npm run
 * test:identity` fails if a duplicate literal reappears outside this module.
 *
 * `UPSTREAM_*` names are the values still compiled into or resolved by
 * upstream-owned code (`src/`, `native/`, `extensions/`). They stay here so the
 * deferred part of the identifier rename can be completed in one place.
 */

/** Product name without the scope or the `.app` suffix. */
export const ROAM_APP_NAME = "roam-computer-use";

/** macOS helper app bundle name. */
export const ROAM_APP_BUNDLE_NAME = `${ROAM_APP_NAME}.app`;

/** npm package name. */
export const ROAM_PACKAGE_NAME = "@roam-agent/roam-computer-use";

/** macOS helper bundle identifier written into `Info.plist`. */
export const ROAM_BUNDLE_ID = "com.roam-agent.roam-computer-use";

/** Organization tag used inside the local code-signing identity. */
export const ROAM_SIGNING_ORG = "roam-agent";

/**
 * Common name of the self-signed code-signing identity.
 *
 * X.509 caps `commonName` at 64 characters, so this names the app and its
 * organization instead of repeating the full bundle id: an over-long value makes
 * the identity fail to create and silently falls back to ad-hoc signing.
 */
export const ROAM_LOCAL_SIGNING_COMMON_NAME = `${ROAM_APP_NAME} Local Signing (${ROAM_SIGNING_ORG})`;

/** File name of the signed helper release asset. */
export const ROAM_RELEASE_ASSET = `${ROAM_APP_BUNDLE_NAME}.zip`;

/** Directory below `~/Library/Caches/` that holds the helper socket. */
export const ROAM_SOCKET_DIR_NAME = ROAM_APP_NAME;
export const ROAM_BRIDGE_PLATFORM = "macos";

/** Socket file name inside {@link ROAM_SOCKET_DIR_NAME}. */
export const ROAM_SOCKET_FILE_NAME = "bridge.sock";

/** Prefix for user-facing helper log lines. */
export const ROAM_LOG_PREFIX = `[${ROAM_APP_NAME}]`;

/** GitHub repository slug of the fork. */
export const ROAM_REPO_SLUG = "roam-agent/roam-computer-use";

/** GitHub repository URL of the fork. */
export const ROAM_REPO_URL = `https://github.com/${ROAM_REPO_SLUG}`;

/** npm package name upstream still publishes. */
export const UPSTREAM_PACKAGE_NAME = "@injaneity/pi-computer-use";

/** GitHub repository slug of the upstream project. */
export const UPSTREAM_REPO_SLUG = "injaneity/pi-computer-use";

/** GitHub repository URL of the upstream project. */
export const UPSTREAM_REPO_URL = `https://github.com/${UPSTREAM_REPO_SLUG}`;