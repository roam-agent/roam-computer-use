#!/usr/bin/env node
// Pre-commit scope gate for the roam fork of roam-computer-use.
//
// Same contract as the gate in the pi repo: upstream-owned code stays pristine so
// upstream syncs never conflict, and every deliberate deviation lives in the
// fork's own folder. Here that folder is `roam/`, which mirrors the repo tree: an
// override of `src/platform/macos/helper.ts` lives at `roam/src/platform/macos/helper.ts`,
// and the upstream file is gone — its importers point at the mirrored module, since
// a file at both paths would be two distinct modules with one name.
//
// Three rules:
//   1. A staged path must be fork-owned (a declared prefix or path below), or be
//      the deletion of a module the overlay has taken over.
//   2. A staged file that imports the overlay must be a declared seam, so a new
//      override cannot sneak into upstream `src/` without being reviewed here.
//   3. A declared seam must not also exist under `roam/`: the mirrored path is the
//      module, so the upstream file cannot shadow it with a second definition.
//
// Merge commits don't run pre-commit, so "chore: sync with upstream/main" merges
// stay possible; this gate covers everyday commits, cherry-picks, and amends.
//
// Test hook: `--files a,b,c` checks a synthetic path list instead of the index.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/** The fork's own folders. Everything the fork adds belongs in one of these. */
const FORK_PREFIXES = [
	"roam/", // the overlay itself: redirection wiring + defect fixing
	"scripts/", // fork tooling: this gate, helper setup, docs generators
	".husky/", // hook wiring for this gate
	"docs/content/docs/reference/", // generated from source, must track moved files
	".github/workflows/", // fork-only CI
];

/** Root files the fork owns outright. */
const FORK_PATHS = new Set([
	"package.json",
	"package-lock.json",
	"tsconfig.json",
	"README.md",
	"LICENSE",
	"AGENTS.md",
	"CONTRIBUTING.md",
	".gitignore",
	// Pins LF for the hook scripts below; CRLF would break `sh .husky/pre-commit`.
	".gitattributes",
]);

/**
 * Declared seams: upstream files the overlay is allowed to reach into.
 * Each one keeps its upstream role and delegates the overridden part to `roam/`.
 */
const SEAM_PATHS = new Set([
	// macOS platform files that consume the fork-owned helper module.
	"src/platform/macos/backend.ts",
	"src/platform/macos/browser.ts",
	"src/platform/macos/permissions.ts",
	// Windows platform file that consumes the fork-owned helper module.
	"src/platform/windows/backend.ts",
	// Owns the public tool/command surface; imports the SDK through src/extension/index.ts so an
	// installed copy loads under Roam's resolver instead of a direct peer import.
	"extensions/computer-use.ts",
	// Keeps ResourceScheduler upstream and re-exports the fork-owned observation store, so a
	// compaction can prune saved states without the upstream module carrying that behaviour.
	"src/runtime.ts",
	// Resolves state ids against the fork-owned store and reports the ids a compaction dropped.
	"src/bridge.ts",
	// Asks the fork-owned CDP port policy which loopback port discovery targets, instead of
	// staying inert until PI_COMPUTER_USE_CDP_PORT happens to be set.
	"src/cdp.ts",
]);

/**
 * Rule 3: a seam must not shadow a mirrored fork module. `roam/` mirrors the tree,
 * so `roam/<same path>` *is* the module; a copy at both paths would be two modules
 * with one name and imports would silently disagree about which one is live.
 */
function shadowedModules(files) {
	const violations = [];
	for (const file of files) {
		if (!SEAM_PATHS.has(file)) continue;
		const forkTwin = path.resolve("roam", file);
		if (forkTwin === path.resolve(file)) continue;
		try {
			readFileSync(forkTwin);
		} catch {
			continue; // no mirror: the seam delegates rather than duplicates
		}
		violations.push(file);
	}
	return violations;
}

const OVERLAY_IMPORT_PATTERN = /\bfrom\s*["'][^"']*\broam\//;

function stagedFiles() {
	const result = spawnSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACDMRT"], { encoding: "utf8" });
	if (result.error) {
		console.error("check-fork-scope: could not list staged files:", result.error.message);
		process.exit(2);
	}
	return result.stdout.split("\n").filter(Boolean);
}

/**
 * A deleted upstream file whose mirrored fork module exists: the overlay moved the
 * module into `roam/`, so removing the upstream copy is the point, not a violation.
 */
function isMovedIntoOverlay(file) {
	try {
		readFileSync(path.resolve(file));
		return false; // still on disk: not a move
	} catch {
		// deleted in this commit
	}
	try {
		readFileSync(path.resolve("roam", file));
		return true;
	} catch {
		return false;
	}
}

function isForkOwned(file) {
	return FORK_PATHS.has(file) || SEAM_PATHS.has(file) || FORK_PREFIXES.some((prefix) => file.startsWith(prefix));
}

/** Rule 2: only declared seams may import the overlay. */
function undeclaredSeamImports(files) {
	const violations = [];
	for (const file of files) {
		// Seams are the declared bridge; fork-owned files are the overlay itself.
		if (isForkOwned(file)) continue;
		if (!/\.(?:ts|mts|mjs|js|cjs|tsx)$/.test(file)) continue;
		let source;
		try {
			source = readFileSync(path.resolve(file), "utf8");
		} catch {
			continue; // deleted in this commit: nothing to import
		}
		if (OVERLAY_IMPORT_PATTERN.test(source)) violations.push(file);
	}
	return violations;
}

function main() {
	const filesArgIndex = process.argv.indexOf("--files");
	const files = filesArgIndex === -1 ? stagedFiles() : (process.argv[filesArgIndex + 1] ?? "").split(",").filter(Boolean);

	if (filesArgIndex === -1) {
		const merging = spawnSync("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { stdio: "ignore" }).status === 0;
		if (merging) process.exit(0);
	}

	const offScope = files.filter((file) => !isForkOwned(file) && !isMovedIntoOverlay(file));
	const undeclaredSeams = undeclaredSeamImports(files);
	const shadowedSeams = shadowedModules(files);

	if (offScope.length === 0 && undeclaredSeams.length === 0 && shadowedSeams.length === 0) process.exit(0);

	if (offScope.length > 0) {
		console.error("check-fork-scope: fork commits may only touch the fork's own paths:");
		console.error(`  ${FORK_PREFIXES.join(", ")}`);
		console.error("");
		console.error("Off-scope staged files (restore them, or move the change into roam/ and declare a seam):");
		for (const file of offScope) console.error(`  ${file}`);
		console.error("");
	}

	if (undeclaredSeams.length > 0) {
		console.error("check-fork-scope: these files import the roam/ overlay without being declared seams:");
		for (const file of undeclaredSeams) console.error(`  ${file}`);
		console.error("");
		console.error("Declared seams (SEAM_PATHS):");
		for (const file of SEAM_PATHS) console.error(`  ${file}`);
		console.error("");
		console.error("Keep upstream files delegating and put the override logic in roam/.");
	}

	if (shadowedSeams.length > 0) {
		console.error("check-fork-scope: these seams also exist under roam/, so two modules would shadow each other:");
		for (const file of shadowedSeams) console.error(`  ${file} + roam/${file}`);
		console.error("");
		console.error(`Delete ${shadowedSeams[0]} and point its importers at the mirrored module:`);
		console.error('  import { … } from "../../../roam/<same path as the deleted file>";');
		console.error("");
	}

	console.error("Upstream syncs stay exempt: git does not run pre-commit on merge commits.");
	process.exit(1);
}

main();