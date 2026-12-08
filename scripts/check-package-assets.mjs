#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ROAM_APP_BUNDLE_NAME } from "../roam/identity.mjs";

const execFileAsync = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Always packaged: the fork-owned helper set is what installations resolve, so a
// tarball without it would install an upstream binary or none at all. Each artifact
// path comes from the manifest rather than a macOS-shaped template, because the
// Windows helper is `windows/windows-bridge.exe`, not `macos/<arch>/bridge`.
const manifest = JSON.parse(await readFile(path.join(rootDir, "roam", "bridge", "manifest.json"), "utf8"));
const required = [
	"package/package.json",
	"package/roam/bridge/manifest.json",
	...manifest.artifacts.map((artifact) => `package/roam/bridge/${artifact.path}`),
];

// A postinstall or runtime script that imports a sibling module the tarball does
// not carry fails only after publish, at install time on a user's machine.
const packagedModuleRoots = ["package/scripts/", "package/roam/"];
const importPattern = /(?:^|\s)(?:import|export)\s(?:[^'"]*?from\s*)?["'](\.[^"']*)["']/g;

// Packaged only when the checkout carries them: other platforms and the signed
// universal app are assembled by the release workflow, not committed. The fork's own
// Windows helper is no longer one of these — it is in the bridge set above — but the
// upstream prebuilt still ships when a checkout happens to have it, since an npm
// install of an older release may be the only thing a machine has.
const optional = [
	"package/roam/prebuilt/windows/windows-bridge.exe",
	"package/prebuilt/windows/windows-bridge.exe",
	"package/prebuilt/linux/x64/linux-bridge",
	"package/prebuilt/linux/arm64/linux-bridge",
	`package/roam/prebuilt/macos/universal/${ROAM_APP_BUNDLE_NAME}/Contents/MacOS/bridge`,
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
	await assertModuleClosure(tarball, files);

	const packed = JSON.parse(await execFileAsync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }).then((r) => r.stdout));
	const repo = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
	assert.equal(packed.name, repo.name, "tarball package name does not match package.json");
	assert.equal(packed.version, repo.version, "tarball version does not match package.json");
	assert.equal(packed.name, manifest.packageName ?? packed.name, "tarball package name does not match the fork bridge manifest");
} finally {
	if (!suppliedTarball) await rm(tarball, { force: true });
}
console.log("package assets passed");

// Every relative import inside a packaged module must resolve to another packaged
// module; the tarball's `files` allowlist is the only thing keeping siblings out.
async function assertModuleClosure(tarball, files) {
	const modules = [...files]
		.filter((file) => file.endsWith(".mjs") && packagedModuleRoots.some((root) => file.startsWith(root)))
		.sort();
	assert.ok(modules.length > 0, "npm package carries no scripts/ or roam/ modules");

	for (const module of modules) {
		const { stdout } = await execFileAsync("tar", ["-xzOf", tarball, module], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
		for (const specifier of stdout.matchAll(importPattern).map((match) => match[1])) {
			const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(module), specifier));
			const candidates = [resolved, `${resolved}.mjs`, `${resolved}.js`, path.posix.join(resolved, "index.mjs")];
			assert.ok(
				candidates.some((candidate) => files.has(candidate)),
				`${module} imports ${specifier}, which the npm package is missing`,
			);
		}
	}
}

async function createTarball() {
	const options = { encoding: "utf8", maxBuffer: 1024 * 1024 };
	// On Windows `npm` is npm.cmd, which execFile can only launch through a shell. The
	// command is a constant, so nothing caller-controlled reaches that shell.
	const { stdout } = process.platform === "win32"
		? await execFileAsync("npm pack --ignore-scripts --silent", { ...options, shell: true })
		: await execFileAsync("npm", ["pack", "--ignore-scripts", "--silent"], options);
	const filename = stdout.trim().split("\n").reverse().find((line) => line.endsWith(".tgz"));
	assert.ok(filename, "npm pack did not produce a tarball");
	return filename;
}