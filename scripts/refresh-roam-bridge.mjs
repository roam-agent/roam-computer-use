#!/usr/bin/env node

/**
 * Refresh `roam/bridge/` — the fork-owned set of helper binaries — from the current
 * fork builds under `roam/prebuilt/`, and rewrite its manifest.
 *
 * `node scripts/build-native.mjs` refreshes the platform it just built; run this
 * directly to re-sync the shipped set without rebuilding.
 *
 * A platform whose build is absent is skipped with a warning rather than guessed at,
 * because the manifest records hashes of real bytes. Pass `--strict` (what the release
 * gate uses) to turn a skip into a failure, so a half-populated set can never be
 * mistaken for a complete one.
 */

import fs from "node:fs/promises";

import { ROAM_LOG_PREFIX } from "../roam/identity.mjs";
import { bridgeArtifacts, buildScriptFor, refreshRoamBridgeSet, ROAM_BRIDGE_MANIFEST } from "./lib/roam-bridge.mjs";

function flagValue(name) {
	const index = process.argv.indexOf(name);
	return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : undefined;
}

const strict = process.argv.includes("--strict");
const platformArg = flagValue("--platform") ?? "all";
const allPlatforms = [...new Set(bridgeArtifacts().map((artifact) => artifact.platform))];
if (platformArg !== "all" && !allPlatforms.includes(platformArg)) {
	throw new Error(`unknown platform '${platformArg}'. Supported: ${allPlatforms.join(", ")}, all.`);
}

async function exists(file) {
	try {
		await fs.stat(file);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

const refreshable = [];
for (const platform of platformArg === "all" ? allPlatforms : [platformArg]) {
	const built = bridgeArtifacts().filter((artifact) => artifact.platform === platform);
	const missing = [];
	for (const artifact of built) {
		if (!(await exists(artifact.built))) missing.push(artifact.built);
	}
	if (missing.length > 0) {
		const message = `${platform}: no fork build at ${missing.join(", ")} — skipping (npm run ${buildScriptFor(platform)} to produce it)`;
		if (strict) {
			console.error(`${ROAM_LOG_PREFIX} ${message}`);
			process.exit(1);
		}
		console.warn(`${ROAM_LOG_PREFIX} ${message}`);
		continue;
	}
	refreshable.push(platform);
}

if (refreshable.length === 0) {
	throw new Error("nothing to refresh: no fork builds found under roam/prebuilt/");
}

const manifest = await refreshRoamBridgeSet({ platforms: refreshable });
const summary = manifest.artifacts
	.map((artifact) => `${artifact.path} ${artifact.bytes}B ${artifact.sha256.slice(0, 12)}`)
	.join(", ");
const protocols = Object.entries(manifest.platforms)
	.map(([platform, entry]) => `${platform} protocol ${entry.protocolVersion}`)
	.join(", ");
console.log(`Refreshed ${ROAM_BRIDGE_MANIFEST} (${protocols}): ${summary}`);
