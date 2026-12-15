/**
 * Fork-native source resolution — `roam/` mirrors the repo tree, so a fork-owned
 * native source shadows its upstream twin instead of editing it:
 *
 *   native/macos/bridge.swift        upstream reference (pristine, never built here)
 *   roam/native/macos/bridge.swift   what this checkout actually compiles
 *
 * Builders, installers, and checks all resolve through this module so they cannot
 * disagree about which source produced a shipped helper.
 */

import fs from "node:fs";
import path from "node:path";

/** Swift sources the macOS helper is compiled from, in link-order. */
export const MACOS_SWIFT_FILES = ["activity_glow.swift", "agent_cursor.swift", "agent_cursor_motion.swift", "bridge.swift"];

/** Swift source for `file`, preferring the fork copy under `roam/native/macos/`. */
export function macosSourcePath(rootDir, file) {
	const fork = path.join(rootDir, "roam", "native", "macos", file);
	return fs.existsSync(fork) ? fork : path.join(rootDir, "native", "macos", file);
}

export function macosSourcePaths(rootDir, files = MACOS_SWIFT_FILES) {
	return files.map((file) => macosSourcePath(rootDir, file));
}

/** True when this checkout compiles a fork-owned copy of `file`. */
export function hasForkSource(rootDir, file) {
	return fs.existsSync(path.join(rootDir, "roam", "native", "macos", file));
}

/** A Windows/Linux crate directory for `platform`, preferring the fork copy under `roam/native/`. */
export function crateDir(rootDir, platform) {
	const fork = path.join(rootDir, "roam", "native", platform, "bridge-rs");
	return fs.existsSync(fork) ? fork : path.join(rootDir, "native", platform, "bridge-rs");
}

/**
 * Where a fork macOS build writes its binary: `roam/prebuilt/macos/<arch>/bridge`,
 * mirroring upstream's `prebuilt/` layout. Upstream `prebuilt/macos` stays pristine.
 */
export function macosPrebuiltPath(rootDir, arch) {
	return path.join(rootDir, "roam", "prebuilt", "macos", arch, "bridge");
}