#!/usr/bin/env node

/**
 * Guards `roam/identity.mjs` as the only place the fork's shipped identity is spelled out.
 *
 * The rename from `pi-computer-use` to `roam-computer-use` had to touch ~17 scripts,
 * because each one carried its own copy of the app name, bundle id, signing identity,
 * or repository URL. This check fails when such a literal reappears anywhere outside the
 * identity module, so the next identity change is a one-file edit.
 *
 * Data files that cannot import JavaScript (`reference-evidence.json`, the docs config
 * schema) and prose (Markdown) are exempt; they are validated against the module instead.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
	ROAM_APP_BUNDLE_NAME,
	ROAM_APP_NAME,
	ROAM_BUNDLE_ID,
	ROAM_LOCAL_SIGNING_COMMON_NAME,
	ROAM_PACKAGE_NAME,
	ROAM_RELEASE_ASSET,
	ROAM_REPO_SLUG,
	ROAM_REPO_URL,
	ROAM_SOCKET_DIR_NAME,
} from "../roam/identity.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IDENTITY_MODULE = "roam/identity.mjs";

const CODE_EXTENSIONS = new Set([".ts", ".mts", ".mjs", ".js", ".cjs", ".sh"]);
// `.claude` holds gitignored local tooling, not shipped code.
const SKIP_DIRS = new Set([".git", ".claude", "node_modules", "docs", "prebuilt", "dist", "package", "coverage"]);

/** Data files that mirror identity values but cannot import them. */
const DATA_ALLOWLIST = new Set([
	"scripts/docs-generators/reference-evidence.json",
	"scripts/docs-generators/config.schema.json",
	"package.json",
	"package-lock.json",
]);

/** Legacy manual fallback that creates a throwaway "Self Signed" certificate, not the shipped identity. */
const SCRIPT_ALLOWLIST = new Set(["scripts/make-signing-cert.cert.sh", "scripts/make-signing-cert.sh"]);

const failures = [];

function* walk(dir) {
	for (const entry of readdirSync(dir)) {
		if (SKIP_DIRS.has(entry)) continue;
		const absolute = path.join(dir, entry);
		const stat = statSync(absolute);
		if (stat.isDirectory()) yield* walk(absolute);
		else yield path.relative(root, absolute);
	}
}

function expect(condition, message) {
	if (!condition) failures.push(message);
}

function relative(file) {
	return file.split(path.sep).join("/");
}

// 1. The identity module must agree with the package manifest and with itself.
const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
expect(manifest.name === ROAM_PACKAGE_NAME, `package.json name must be ${ROAM_PACKAGE_NAME}; got ${manifest.name}`);
expect(
	manifest.repository?.url?.replace(/^git\+/, "").replace(/\.git$/, "") === ROAM_REPO_URL,
	`package.json repository.url must be ${ROAM_REPO_URL}`,
);
expect(
	ROAM_BUNDLE_ID === `com.${ROAM_REPO_SLUG.split("/")[0]}.${ROAM_APP_NAME}`,
	`ROAM_BUNDLE_ID must follow com.<owner>.<app>; got ${ROAM_BUNDLE_ID}`,
);
expect(ROAM_APP_BUNDLE_NAME === `${ROAM_APP_NAME}.app`, "ROAM_APP_BUNDLE_NAME must be <app>.app");
expect(ROAM_RELEASE_ASSET === `${ROAM_APP_BUNDLE_NAME}.zip`, "ROAM_RELEASE_ASSET must be <app>.app.zip");
expect(ROAM_SOCKET_DIR_NAME === ROAM_APP_NAME, "ROAM_SOCKET_DIR_NAME must equal ROAM_APP_NAME");
expect(
	ROAM_LOCAL_SIGNING_COMMON_NAME.length <= 64,
	`local signing identity exceeds the 64-character X.509 commonName limit; got ${ROAM_LOCAL_SIGNING_COMMON_NAME.length}`,
);

// 2. No code file outside the identity module may spell the identity out.
const identityLiterals = [
	ROAM_BUNDLE_ID,
	ROAM_RELEASE_ASSET,
	ROAM_LOCAL_SIGNING_COMMON_NAME,
	`${ROAM_APP_NAME} Local Signing`,
	`${ROAM_APP_NAME}.app`,
	ROAM_REPO_SLUG,
];

for (const file of walk(root)) {
	const rel = relative(file);
	if (rel === IDENTITY_MODULE) continue;
	if (!CODE_EXTENSIONS.has(path.extname(file))) continue;
	if (SCRIPT_ALLOWLIST.has(rel)) continue;

	const source = readFileSync(path.join(root, file), "utf8");
	for (const literal of identityLiterals) {
		if (source.includes(literal)) {
			failures.push(`${rel} hardcodes the shipped identity (${literal}); import it from ${IDENTITY_MODULE}`);
		}
	}
}

// 3. Data files that cannot import must still match the module.
const evidence = JSON.parse(readFileSync(path.join(root, "scripts/docs-generators/reference-evidence.json"), "utf8"));
expect(
	evidence.repositoryUrl === `${ROAM_REPO_URL}/blob/main/`,
	`scripts/docs-generators/reference-evidence.json repositoryUrl must be ${ROAM_REPO_URL}/blob/main/`,
);

if (failures.length) {
	console.error("Identity check failed:\n");
	for (const failure of failures) console.error(`- ${failure}`);
	process.exit(1);
}

console.log(`Checked ${IDENTITY_MODULE} against package.json, generators, and scripts.`);