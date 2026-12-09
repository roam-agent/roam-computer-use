#!/usr/bin/env node
// Self-test for scripts/check-fork-scope.mjs: pins the allowed/blocked path
// matrix and all three rules so the gate cannot silently start passing everything.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const gate = path.join(root, "scripts", "check-fork-scope.mjs");
let failures = 0;

function run(cwd, files) {
	const result = spawnSync(process.execPath, [gate, "--files", files.join(",")], { cwd, encoding: "utf8" });
	return { code: result.status, stderr: result.stderr ?? "" };
}

function expect(name, cwd, files, expectedCode, expectedText) {
	const { code, stderr } = run(cwd, files);
	const textOk = expectedText === undefined || stderr.includes(expectedText);
	if (code === expectedCode && textOk) {
		console.log(`  ok   ${name}`);
		return;
	}
	failures += 1;
	console.error(`  FAIL ${name}: expected exit ${expectedCode}${expectedText ? ` and message ${JSON.stringify(expectedText)}` : ""}, got exit ${code}`);
	console.error(stderr.trim().split("\n").map((line) => `       ${line}`).join("\n"));
}

console.log("check-fork-scope: path matrix");
expect("overlay file is allowed", root, ["roam/repair.ts"], 0);
expect("overlay README is allowed", root, ["roam/README.md"], 0);
expect("fork tooling is allowed", root, ["scripts/check-fork-scope.mjs"], 0);
expect("hook wiring is allowed", root, [".husky/pre-commit"], 0);
expect("rebuilt helper binaries are allowed under roam/", root, ["roam/prebuilt/macos/arm64/bridge"], 0);
	expect("upstream prebuilt binaries stay upstream-owned", root, ["prebuilt/macos/arm64/bridge"], 1, "Off-scope staged files");
	expect("fork native sources are allowed under roam/", root, ["roam/native/macos/bridge.swift"], 0);
expect("generated reference docs are allowed", root, ["docs/content/docs/reference/codebase.mdx"], 0);
expect("root wiring files are allowed", root, ["package.json", "tsconfig.json"], 0);
expect("declared seam is allowed", root, ["src/platform/macos/backend.ts"], 0);
expect("declared extension seam is allowed", root, ["extensions/computer-use.ts"], 0);
expect("declared state seam is allowed", root, ["src/runtime.ts", "src/bridge.ts"], 0);
expect("upstream src is blocked", root, ["src/view.ts"], 1, "src/view.ts");
expect("other upstream extension files are blocked", root, ["extensions/other.ts"], 1, "extensions/other.ts");
expect("native helper source is blocked", root, ["native/macos/bridge.swift"], 1, "native/macos/bridge.swift");
expect("hand-written docs are blocked", root, ["docs/content/docs/tools.mdx"], 1, "docs/content/docs/tools.mdx");
expect("one off-scope path fails the whole commit", root, ["roam/repair.ts", "src/state.ts"], 1, "src/state.ts");

console.log("check-fork-scope: overlay import rule");
const fixture = mkdtempSync(path.join(tmpdir(), "fork-scope-"));
try {
	const write = (relativePath, source) => {
		const full = path.join(fixture, relativePath);
		mkdirSync(path.dirname(full), { recursive: true });
		writeFileSync(full, source, "utf8");
	};
	const importOverlay = 'import { macosHelper } from "../../roam/src/platform/macos/helper.ts";\n';
	write("src/platform/macos/backend.ts", importOverlay);
	write("src/platform/windows/backend.ts", importOverlay);
	write("src/view.ts", importOverlay);
	write("src/unrelated.ts", "export const value = 1;\n");

	expect("declared seam may import the overlay", fixture, ["src/platform/macos/backend.ts"], 0);
	expect("undeclared src file may not import the overlay", fixture, ["src/view.ts"], 1, "import the roam/ overlay");
	expect("src file without the overlay import is only checked for scope", fixture, ["src/unrelated.ts"], 1, "Off-scope staged files");

	console.log("check-fork-scope: mirror rule");
	expect("a seam without a mirrored fork module is allowed", fixture, ["src/platform/windows/backend.ts"], 0);
	write("roam/src/platform/windows/helper.ts", importOverlay);
	expect("a moved module may delete its upstream copy", fixture, ["src/platform/windows/helper.ts"], 0);
	write("roam/src/platform/windows/backend.ts", importOverlay);
	expect("a seam duplicated under roam/ is blocked", fixture, ["src/platform/windows/backend.ts"], 1, "shadow each other");
} finally {
	rmSync(fixture, { recursive: true, force: true });
}

if (failures > 0) {
	console.error(`check-fork-scope: ${failures} failure(s)`);
	process.exit(1);
}
console.log("check-fork-scope: all cases pass");