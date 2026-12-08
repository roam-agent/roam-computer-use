/**
 * The fork-owned set of macOS helper binaries shipped from `roam/bridge/`.
 *
 * Fork builds land in `roam/prebuilt/macos/<arch>/bridge`, mirroring upstream's
 * `prebuilt/` layout without touching it; upstream `prebuilt/macos` is upstream's
 * own release output and is never installed from this checkout. The fork keeps a
 * second, rename-consistent set under `roam/bridge/` so installs resolve a helper
 * the fork owns and so a shipped binary can be traced to a recorded hash.
 *
 * `roam/bridge/manifest.json` records the protocol version and a SHA-256 per
 * artifact; `npm run test:bridge-set` fails if an artifact drifts from its
 * manifest, from its architecture, or from the protocol the extension requires.
 */

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ROAM_BRIDGE_PLATFORM, ROAM_PACKAGE_NAME } from "../../roam/identity.mjs";
import { macosPrebuiltPath } from "../../roam/native-sources.mjs";

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const ROAM_BRIDGE_DIR = path.join(rootDir, "roam", "bridge");
export const ROAM_BRIDGE_MANIFEST = path.join(ROAM_BRIDGE_DIR, "manifest.json");

export const PLATFORM = ROAM_BRIDGE_PLATFORM;
export const ARCHES = ["arm64", "x64"];

/** Where the fork ships a helper binary for `arch`. */
export function roamBridgePathForArch(arch) {
	return path.join(ROAM_BRIDGE_DIR, PLATFORM, arch, "bridge");
}

/** Where a fork build writes a helper binary for `arch`. */
export function forkPrebuiltBridgePathForArch(arch) {
	return macosPrebuiltPath(rootDir, arch);
}

/**
 * Protocol version the extension requires, read from the overlay that owns the
 * repair policy. The overlay is TypeScript, so this parses rather than imports.
 */
export async function helperProtocolVersion() {
	const source = await fs.readFile(path.join(rootDir, "roam", "repair.ts"), "utf8");
	const match = /export const ROAM_HELPER_PROTOCOL_VERSION\s*=\s*(\d+)\s*;/.exec(source);
	if (!match) throw new Error("roam/repair.ts does not declare ROAM_HELPER_PROTOCOL_VERSION");
	return Number(match[1]);
}

export async function sha256File(file) {
	const hash = createHash("sha256");
	hash.update(await fs.readFile(file));
	return hash.digest("hex");
}

/**
 * Copy each architecture's fresh build from `roam/prebuilt/` into `roam/bridge/`
 * and rewrite the manifest. Returns the manifest that was written.
 */
export async function refreshRoamBridgeSet({ arches = ARCHES, source = "fork-prebuilt" } = {}) {
	const protocolVersion = await helperProtocolVersion();
	let previous = [];
	try {
		previous = (await readRoamBridgeManifest()).artifacts ?? [];
	} catch {
		previous = [];
	}
	const artifacts = previous.filter((artifact) => !arches.includes(artifact.arch));

	for (const arch of arches) {
		const from = source === "fork-prebuilt" ? forkPrebuiltBridgePathForArch(arch) : source[arch];
		const to = roamBridgePathForArch(arch);
		await fs.mkdir(path.dirname(to), { recursive: true });
		await fs.copyFile(from, to);
		await fs.chmod(to, 0o755);
		const bytes = (await fs.stat(to)).size;
		artifacts.push({
			path: `${PLATFORM}/${arch}/bridge`,
			arch,
			bytes,
			sha256: await sha256File(to),
		});
	}

	artifacts.sort((a, b) => ARCHES.indexOf(a.arch) - ARCHES.indexOf(b.arch));
	const manifest = {
		generatedBy: "scripts/refresh-roam-bridge.mjs",
		packageName: ROAM_PACKAGE_NAME,
		source: "roam/native/macos/bridge.swift",
		protocolVersion,
		artifacts,
	};
	await fs.writeFile(ROAM_BRIDGE_MANIFEST, `${JSON.stringify(manifest, null, "\t")}\n`);
	return manifest;
}

export async function readRoamBridgeManifest() {
	return JSON.parse(await fs.readFile(ROAM_BRIDGE_MANIFEST, "utf8"));
}