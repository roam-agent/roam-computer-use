#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ROAM_APP_BUNDLE_NAME, ROAM_BRIDGE_PLATFORM } from "../roam/identity.mjs";

const execFileAsync = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Always packaged: the fork-owned helper set is what installations resolve, so a
// tarball without it would install an upstream binary or none at all.
const manifest = JSON.parse(await readFile(path.join(rootDir, "roam", "bridge", "manifest.json"), "utf8"));
const required = [
	"package/package.json",
	"package/roam/bridge/manifest.json",
	...manifest.artifacts.map((artifact) => `package/roam/bridge/${ROAM_BRIDGE_PLATFORM}/${artifact.arch}/bridge`),
];

// Packaged only when the checkout carries them: other platforms and the signed
// universal app are assembled by the release workflow, not committed.
const optional = [
	"package/prebuilt/windows/windows-bridge.exe",
	"package/prebuilt/linux/x64/linux-bridge",
	"package/prebuilt/linux/arm64/linux-bridge",
	`package/prebuilt/macos/universal/${ROAM_APP_BUNDLE_NAME}/Contents/MacOS/bridge`,
]
	.map((entry) => ({
		packaged: entry,
		presentLocally: existsSync(path.join(rootDir, entry.replace(/^package\//, ""))),
	}))
	.filter((entry) => entry.presentLocally)
	.map((entry) => entry.packaged);

const suppliedTarball = process.argv[2];
const tarball = suppliedTarball ?? (await createTarball());
try {
	const { stdout } = await execFileAsync("tar", ["-tzf", tarball], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
	const files = new Set(stdout.split("\n").filter(Boolean));
	for (const file of [...required, ...optional]) assert.ok(files.has(file), `npm package is missing ${file}`);

	const packed = JSON.parse(await execFileAsync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }).then((r) => r.stdout));
	const repo = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
	assert.equal(packed.name, repo.name, "tarball package name does not match package.json");
	assert.equal(packed.version, repo.version, "tarball version does not match package.json");
	assert.equal(packed.name, manifest.packageName ?? packed.name, "tarball package name does not match the fork bridge manifest");
} finally {
	if (!suppliedTarball) await rm(tarball, { force: true });
}
console.log("package assets passed");

async function createTarball() {
	const { stdout } = await execFileAsync("npm", ["pack", "--ignore-scripts", "--silent"], { encoding: "utf8", maxBuffer: 1024 * 1024 });
	const filename = stdout.trim().split("\n").reverse().find((line) => line.endsWith(".tgz"));
	assert.ok(filename, "npm pack did not produce a tarball");
	return filename;
}