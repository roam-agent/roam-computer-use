#!/usr/bin/env node

/**
 * Verifies `roam/bridge/` — the fork-owned macOS helper set — is complete and honest.
 *
 * Fails when: the manifest is missing or malformed, an artifact is absent or has
 * drifted from its recorded SHA-256, an artifact is not the architecture it claims
 * to be, the manifest's protocol disagrees with `roam/repair.ts`, or the fork set
 * disagrees with the upstream `prebuilt/` build it was mirrored from.
 */

import fs from "node:fs";
import { execFileSync } from "node:child_process";

import { ROAM_PACKAGE_NAME } from "../roam/identity.mjs";
import { bridgeSourcePathForArch } from "./setup-helper.mjs";
import {
	ARCHES,
	PLATFORM,
	helperProtocolVersion,
	readRoamBridgeManifest,
	roamBridgePathForArch,
	sha256File,
	upstreamBridgePathForArch,
} from "./lib/roam-bridge.mjs";

const failures = [];

function expect(condition, message) {
	if (!condition) failures.push(message);
}

const requiredProtocol = await helperProtocolVersion();
let manifest;
try {
	manifest = await readRoamBridgeManifest();
} catch {
	failures.push("roam/bridge/manifest.json is missing; run npm run bridge:refresh");
}

if (manifest) {
	expect(manifest.protocolVersion === requiredProtocol, `manifest protocol ${manifest.protocolVersion} != required ${requiredProtocol}`);
	expect(manifest.source === "native/macos/bridge.swift", "manifest must name the Swift source it was built from");
	expect(manifest.packageName === ROAM_PACKAGE_NAME, `manifest package ${manifest.packageName} != ${ROAM_PACKAGE_NAME}`);

	const byArch = new Map((manifest.artifacts ?? []).map((artifact) => [artifact.arch, artifact]));
	for (const arch of ARCHES) {
		const artifact = byArch.get(arch);
		expect(Boolean(artifact), `manifest is missing the ${arch} artifact`);
		if (!artifact) continue;

		const file = roamBridgePathForArch(arch);
		expect(fs.existsSync(file), `${artifact.path} is missing; run npm run bridge:refresh`);
		if (!fs.existsSync(file)) continue;

		const bytes = fs.statSync(file).size;
		expect(bytes === artifact.bytes, `${artifact.path} is ${bytes}B but the manifest records ${artifact.bytes}B`);
		expect((await sha256File(file)) === artifact.sha256, `${artifact.path} does not match its manifest hash; run npm run bridge:refresh`);

		const info = execFileSync("file", [file], { encoding: "utf8" });
		const expectedArch = arch === "x64" ? "x86_64" : "arm64";
		expect(info.includes(expectedArch), `${artifact.path} is not ${expectedArch}: ${info.trim()}`);
	}

	const extra = [...byArch.keys()].filter((arch) => !ARCHES.includes(arch));
	expect(extra.length === 0, `manifest lists unsupported architectures: ${extra.join(", ")}`);

	// Wiring: installs must resolve the fork set, not the upstream prebuilt one.
	for (const arch of ARCHES) {
		expect(
			bridgeSourcePathForArch(arch) === roamBridgePathForArch(arch),
			`helper installation for ${arch} resolves ${bridgeSourcePathForArch(arch)} instead of roam/bridge`,
		);
	}

	// Drift against upstream builds: the fork set exists so an upstream sync cannot
	// silently swap the shipped helper, which only holds if the two agree today.
	for (const arch of ARCHES) {
		const upstream = upstreamBridgePathForArch(arch);
		const artifact = byArch.get(arch);
		if (!artifact || !fs.existsSync(upstream)) continue;
		expect(
			(await sha256File(upstream)) === artifact.sha256,
			`prebuilt/${PLATFORM}/${arch}/bridge has moved ahead of roam/bridge; run npm run bridge:refresh`,
		);
	}
}

if (failures.length) {
	console.error("Bridge set check failed:\n");
	for (const failure of failures) console.error(`- ${failure}`);
	process.exit(1);
}

console.log(`Checked ${PLATFORM} bridge set (protocol ${requiredProtocol}): ${ARCHES.join(", ")}`);