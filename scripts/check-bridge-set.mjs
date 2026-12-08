#!/usr/bin/env node
/**
 * Verifies `roam/bridge/` — the fork-owned helper set — is complete and honest.
 *
 * Fails when: the manifest is missing or malformed, an artifact is absent or has
 * drifted from its recorded SHA-256 or size, an artifact is not the binary format it
 * claims to be, a platform's recorded protocol disagrees with the backend that
 * speaks it, or the install resolvers do not actually prefer the fork set.
 *
 * The set spans two platforms that are not interchangeable — per-arch Mach-O
 * `bridge` binaries for macOS and one x64 PE `windows-bridge.exe` — so every check
 * walks `bridgeArtifacts()` instead of assuming a macOS template, and protocols are
 * recorded per platform.
 *
 * Architecture comes from the Mach-O/PE header rather than `file(1)`, because this
 * check has to be runnable on Windows, where that command is not installed.
 */

import fs from "node:fs/promises";

import { ROAM_LOG_PREFIX } from "../roam/identity.mjs";
import {
	ARCHES,
	PLATFORM,
	bridgeArtifacts,
	executableFormatOf,
	platformProtocolVersion,
	readRoamBridgeManifest,
	roamBridgePathForArch,
	roamBridgeWindowsPath,
	sha256File,
} from "./lib/roam-bridge.mjs";
import { bridgeSourcePathForArch, windowsBridgeSource } from "./setup-helper.mjs";

const manifest = await readRoamBridgeManifest();
const expected = bridgeArtifacts();
const recorded = new Map((manifest.artifacts ?? []).map((artifact) => [artifact.path, artifact]));
const problems = [];

// The manifest must describe exactly this set. An artifact missing from it is a
// shipped binary nobody can trace; an entry with no file is a deleted build that
// every later check would still swear was installed.
for (const artifact of expected) {
	const entry = recorded.get(artifact.path);
	if (!entry) {
		problems.push(`${artifact.path}: not recorded in the manifest`);
		continue;
	}
	if (entry.platform !== artifact.platform || entry.arch !== artifact.arch) {
		problems.push(`${artifact.path}: manifest says ${entry.platform}/${entry.arch}, the bridge set defines ${artifact.platform}/${artifact.arch}`);
	}
	const stat = await statOrNull(artifact.bridge);
	if (!stat) {
		problems.push(`${artifact.path}: recorded in the manifest but missing from disk`);
		continue;
	}
	if (stat.size !== entry.bytes) {
		problems.push(`${artifact.path}: manifest records ${entry.bytes} bytes, the file is ${stat.size}`);
	}
	const sha256 = await sha256File(artifact.bridge);
	if (sha256 !== entry.sha256) {
		problems.push(`${artifact.path}: hash ${sha256} does not match the manifest (${entry.sha256})`);
	}
	const format = await executableFormatOf(artifact.bridge);
	if (format !== artifact.format) {
		problems.push(`${artifact.path}: expected ${artifact.format}, found ${format}`);
	}
}
for (const path of recorded.keys()) {
	if (!expected.some((artifact) => artifact.path === path)) {
		problems.push(`${path}: recorded in the manifest but not part of the bridge set`);
	}
}

// A manifest that drifted from the code that speaks the protocol is caught here rather
// than at the first tool call, where the backend can only report a mismatch.
for (const platform of new Set(expected.map((artifact) => artifact.platform))) {
	const required = await platformProtocolVersion(platform);
	const platformEntry = manifest.platforms?.[platform];
	if (platformEntry?.protocolVersion !== required) {
		problems.push(`${platform}: manifest records protocol ${platformEntry?.protocolVersion ?? "nothing"}, the fork backend requires ${required}`);
	}
}

// Installation must resolve the fork set, or the set is decoration and an upstream
// sync silently wins.
for (const arch of ARCHES) {
	const resolved = bridgeSourcePathForArch(arch);
	if (resolved !== roamBridgePathForArch(arch)) {
		problems.push(`macos/${arch}: install resolves ${resolved}, not the fork bridge set`);
	}
}
const windowsSource = windowsBridgeSource();
if (windowsSource?.origin !== "fork-bridge") {
	problems.push(
		`windows: install resolves ${windowsSource ? `${windowsSource.origin} (${windowsSource.path})` : "nothing"}, `
			+ `not the fork bridge set (${roamBridgeWindowsPath()})`,
	);
}

if (problems.length > 0) {
	console.error(`${ROAM_LOG_PREFIX} the fork bridge set is not sound:`);
	for (const problem of problems) console.error(`  - ${problem}`);
	console.error("Restore the committed binaries, or rebuild and refresh: npm run bridge:refresh");
	process.exit(1);
}

for (const artifact of expected) {
	const entry = recorded.get(artifact.path);
	console.log(`${artifact.path}: ${entry.bytes} bytes, ${artifact.format}, sha256 ${entry.sha256.slice(0, 12)}…`);
}
for (const [platform, platformEntry] of Object.entries(manifest.platforms ?? {})) {
	console.log(`${platform}: protocol ${platformEntry.protocolVersion}, source ${platformEntry.source}`);
}
console.log(`installs resolve the fork set for ${[...ARCHES.map((arch) => `${PLATFORM}/${arch}`), "windows"].join(", ")}`);

async function statOrNull(file) {
	try {
		return await fs.stat(file);
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
}
