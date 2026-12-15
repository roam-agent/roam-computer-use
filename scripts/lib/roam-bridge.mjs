/**
 * The fork-owned set of helper binaries shipped from `roam/bridge/`.
 *
 * Fork builds land in `roam/prebuilt/<platform>/`, mirroring upstream's `prebuilt/`
 * layout without touching it; upstream `prebuilt/` is upstream's own release output
 * and is never installed from this checkout. The fork keeps a second,
 * rename-consistent set under `roam/bridge/` so installs resolve a helper the fork
 * owns and so a shipped binary can be traced to a recorded hash.
 *
 * Two platforms ship in the set, and they are not symmetric:
 *   macos    one thin binary per arch, named `bridge`, protocol from roam/repair.ts
 *   windows  one x64 PE named `windows-bridge.exe`, protocol from the fork's
 *            src/platform/windows/helper.ts
 * So an artifact carries its own path, build location, expected binary format, and
 * protocol platform rather than every caller re-deriving them from a macOS template.
 *
 * `roam/bridge/manifest.json` records a protocol version and source per platform
 * plus a SHA-256 per artifact; `npm run test:bridge-set` fails if an artifact drifts
 * from its manifest, from its architecture, or from the protocol its backend
 * requires.
 *
 * Everything here is pure — no spawning, no network, no side effects. Keep the
 * imports to `roam/identity.mjs` and `roam/native-sources.mjs`:
 * scripts/check-linux-build-scripts.mjs copies this file into a fixture tree that
 * contains only those two.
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
export const WINDOWS_PLATFORM = "windows";
/** The Windows helper ships a single x64 binary; an arm64 build would be a new artifact. */
export const WINDOWS_ARCH = "x64";
export const WINDOWS_BRIDGE_NAME = "windows-bridge.exe";

/** Where the fork ships a macOS helper binary for `arch`. */
export function roamBridgePathForArch(arch) {
	return path.join(ROAM_BRIDGE_DIR, PLATFORM, arch, "bridge");
}

/** Where a fork macOS build writes a helper binary for `arch`. */
export function forkPrebuiltBridgePathForArch(arch) {
	return macosPrebuiltPath(rootDir, arch);
}

/** Where the fork ships the Windows helper. */
export function roamBridgeWindowsPath() {
	return path.join(ROAM_BRIDGE_DIR, WINDOWS_PLATFORM, WINDOWS_BRIDGE_NAME);
}

/** Where a fork Windows build writes the helper before it is promoted to the set. */
export function forkPrebuiltWindowsPath() {
	return path.join(rootDir, "roam", "prebuilt", WINDOWS_PLATFORM, WINDOWS_BRIDGE_NAME);
}

/** Upstream's own Windows prebuilt, kept resolvable but never preferred. */
export function upstreamPrebuiltWindowsPath() {
	return path.join(rootDir, "prebuilt", WINDOWS_PLATFORM, WINDOWS_BRIDGE_NAME);
}

/** Cargo's output for the Windows helper, inside the upstream crate directory. */
export function windowsCargoTargetPath() {
	return path.join(rootDir, "native", WINDOWS_PLATFORM, "bridge-rs", "target", "release", WINDOWS_BRIDGE_NAME);
}

/**
 * The npm script that produces each platform's fork build. macOS has no dedicated
 * script — `build:native` is the macOS build and routes by host — so hints about a
 * missing build name the command that actually exists.
 */
export function buildScriptFor(platform) {
	if (platform === WINDOWS_PLATFORM) return "build:windows";
	if (platform === PLATFORM) return "build:native";
	throw new Error(`no fork build script for platform: ${platform}`);
}

/**
 * Every artifact the fork bridge set must contain, with where each one is built and
 * what it must look like. The manifest, the verifier, and the packager all read this
 * list, so adding a platform means adding an entry here and nowhere else.
 */
export function bridgeArtifacts() {
	return [
		...ARCHES.map((arch) => ({
			platform: PLATFORM,
			arch,
			path: `${PLATFORM}/${arch}/bridge`,
			bridge: roamBridgePathForArch(arch),
			built: forkPrebuiltBridgePathForArch(arch),
			format: `Mach-O ${arch === "x64" ? "x86_64" : "arm64"}`,
			source: "roam/native/macos/bridge.swift",
		})),
		{
			platform: WINDOWS_PLATFORM,
			arch: WINDOWS_ARCH,
			path: `${WINDOWS_PLATFORM}/${WINDOWS_BRIDGE_NAME}`,
			bridge: roamBridgeWindowsPath(),
			built: forkPrebuiltWindowsPath(),
			format: "PE x64",
			source: "roam/native/windows/bridge-rs",
		},
	];
}

/**
 * Protocol version the macOS extension requires, read from the overlay that owns the
 * repair policy. The overlay is TypeScript, so this parses rather than imports.
 */
export async function helperProtocolVersion() {
	const source = await fs.readFile(path.join(rootDir, "roam", "repair.ts"), "utf8");
	const match = /export const ROAM_HELPER_PROTOCOL_VERSION\s*=\s*(\d+)\s*;/.exec(source);
	if (!match) throw new Error("roam/repair.ts does not declare ROAM_HELPER_PROTOCOL_VERSION");
	return Number(match[1]);
}

/**
 * Protocol version the Windows backend requires, read from the fork's copy of
 * src/platform/windows/helper.ts. Declared separately from macOS on purpose: the two
 * helpers are different binaries with independent protocol histories, so a single
 * version for both would be a lie the manifest could not correct.
 */
export async function windowsHelperProtocolVersion() {
	const source = await fs.readFile(path.join(rootDir, "roam", "src", "platform", "windows", "helper.ts"), "utf8");
	const match = /export const WINDOWS_HELPER_PROTOCOL_VERSION\s*=\s*(\d+)\s*;/.exec(source);
	if (!match) throw new Error("roam/src/platform/windows/helper.ts does not declare WINDOWS_HELPER_PROTOCOL_VERSION");
	return Number(match[1]);
}

export async function platformProtocolVersion(platform) {
	if (platform === WINDOWS_PLATFORM) return windowsHelperProtocolVersion();
	if (platform === PLATFORM) return helperProtocolVersion();
	throw new Error(`no helper protocol version is known for platform: ${platform}`);
}

export async function sha256File(file) {
	const hash = createHash("sha256");
	hash.update(await fs.readFile(file));
	return hash.digest("hex");
}

/**
 * Name the architecture from the Mach-O or PE header.
 *
 * Read from bytes rather than by shelling out to `file`, which is not installed on a
 * plain Windows box — a check that cannot run on the platform it guards is a check
 * that does not run.
 */
export function executableFormat(buffer) {
	if (buffer.length >= 8 && buffer.readUInt32LE(0) === 0xfeedfacf) {
		const cputype = buffer.readUInt32LE(4);
		if (cputype === 0x0100000c) return "Mach-O arm64";
		if (cputype === 0x01000007) return "Mach-O x86_64";
		return `Mach-O cputype 0x${cputype.toString(16)}`;
	}
	if (buffer.length >= 64 && buffer.readUInt16LE(0) === 0x5a4d) {
		const lfanew = buffer.readUInt32LE(0x3c);
		if (buffer.length >= lfanew + 6 && buffer.readUInt32LE(lfanew) === 0x00004550) {
			const machine = buffer.readUInt16LE(lfanew + 4);
			if (machine === 0x8664) return "PE x64";
			if (machine === 0xaa64) return "PE arm64";
			return `PE machine 0x${machine.toString(16)}`;
		}
		return "PE without a COFF header";
	}
	return "unknown executable format";
}

export async function executableFormatOf(file) {
	const handle = await fs.open(file, "r");
	try {
		const { size } = await handle.stat();
		const buffer = Buffer.alloc(Math.min(size, 4096));
		await handle.read(buffer, 0, buffer.length, 0);
		return executableFormat(buffer);
	} finally {
		await handle.close();
	}
}

/**
 * Copy each requested platform's fresh build from `roam/prebuilt/` into
 * `roam/bridge/` and rewrite the manifest. Returns the manifest that was written.
 *
 * Artifacts for platforms that were not requested are carried over from the previous
 * manifest untouched, so building one platform never rewrites the other's hash. The
 * default is macOS only — the historical behaviour — because a Windows refresh needs
 * a Windows build, and silently refreshing both would fail on a macOS machine.
 */
export async function refreshRoamBridgeSet({
	platforms = [PLATFORM],
	arches = ARCHES,
	source = "fork-prebuilt",
	builtPaths = {},
} = {}) {
	const wanted = bridgeArtifacts().filter(
		(artifact) => platforms.includes(artifact.platform) && (artifact.platform !== PLATFORM || arches.includes(artifact.arch)),
	);
	if (wanted.length === 0) throw new Error(`no bridge artifacts selected for platforms: ${platforms.join(", ")}`);

	let previous = [];
	try {
		previous = (await readRoamBridgeManifest()).artifacts ?? [];
	} catch {
		previous = [];
	}
	// Anything not being refreshed this run keeps its recorded entry; the manifest is
	// only rewritten for artifacts whose bytes just changed. Preserved entries are
	// re-labelled from the artifact table, because a manifest written by an older
	// version of this script predates the `platform` field, and an entry for something
	// that is not part of the set is dropped rather than carried forward.
	const refreshed = new Set(wanted.map((artifact) => artifact.path));
	const known = new Map(bridgeArtifacts().map((artifact) => [artifact.path, artifact]));
	const artifacts = previous
		.filter((artifact) => !refreshed.has(artifact.path) && known.has(artifact.path))
		.map((artifact) => ({ ...artifact, platform: known.get(artifact.path).platform, arch: known.get(artifact.path).arch }));

	for (const artifact of wanted) {
		const from = source === "fork-prebuilt" ? artifact.built : builtPaths[artifact.path];
		if (!from) throw new Error(`no build to refresh ${artifact.path} from; run npm run ${buildScriptFor(artifact.platform)} or pass builtPaths`);
		const to = artifact.bridge;
		await fs.mkdir(path.dirname(to), { recursive: true });
		await fs.copyFile(from, to);
		await fs.chmod(to, 0o755);
		artifacts.push({
			path: artifact.path,
			platform: artifact.platform,
			arch: artifact.arch,
			bytes: (await fs.stat(to)).size,
			sha256: await sha256File(to),
		});
	}

	const order = bridgeArtifacts().map((artifact) => artifact.path);
	artifacts.sort((a, b) => order.indexOf(a.path) - order.indexOf(b.path));
	const platformsRecorded = {};
	for (const platform of new Set(artifacts.map((artifact) => artifact.platform))) {
		platformsRecorded[platform] = {
			protocolVersion: await platformProtocolVersion(platform),
			source: bridgeArtifacts().find((artifact) => artifact.platform === platform).source,
		};
	}
	const manifest = {
		generatedBy: "scripts/refresh-roam-bridge.mjs",
		packageName: ROAM_PACKAGE_NAME,
		platforms: platformsRecorded,
		artifacts,
	};
	await fs.mkdir(ROAM_BRIDGE_DIR, { recursive: true });
	await fs.writeFile(ROAM_BRIDGE_MANIFEST, `${JSON.stringify(manifest, null, "\t")}\n`);
	return manifest;
}

export async function readRoamBridgeManifest() {
	return JSON.parse(await fs.readFile(ROAM_BRIDGE_MANIFEST, "utf8"));
}
