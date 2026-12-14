#!/usr/bin/env node
// `restore_focus` must put the app that was in front back in front after an operation.
//
// An Electron or VS Code-style app activates itself as soon as its content receives input, and that
// raise happens inside the app: nothing outside can prevent it. The policy in
// `roam/src/focus-restore.ts` records the frontmost app before a desktop transaction and re-activates
// it afterwards. This checks the policy decisions and that `src/bridge.ts` still wires them around the
// transaction, so a refactor cannot quietly drop the promise.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFocusRestorePolicy } from "../roam/src/focus-restore.ts";

function harness({ enabled = true, frontmost = [], activation = true, probeFails = false } = {}) {
	const state = { frontmost: [...frontmost], activated: [] };
	const restore = createFocusRestorePolicy({
		enabled: () => enabled,
		readFrontmost: async () => {
			if (probeFails) throw new Error("probe unavailable");
			return state.frontmost.length ? state.frontmost.shift() : undefined;
		},
		activateApp: async (target) => {
			state.activated.push(target);
			return activation;
		},
	});
	return { state, restore };
}

// The frontmost app is captured before the operation, with the window it showed.
{
	const { state, restore } = harness({ frontmost: [{ pid: 7, appName: "Roam", windowTitle: "Roam" }] });
	const snapshot = await restore.capture();
	assert.deepEqual(snapshot, { pid: 7, appName: "Roam", bundleId: undefined, windowTitle: "Roam" });
	assert.deepEqual(state.activated, []);
}

// A displaced app is put back in front.
{
	const { state, restore } = harness({
		frontmost: [
			{ pid: 7, appName: "Roam", windowTitle: "Roam" },
			{ pid: 99, appName: "Code" },
		],
	});
	const snapshot = await restore.capture();
	assert.equal(await restore.settle(snapshot), "restored");
	assert.deepEqual(state.activated, [{ pid: 7, appName: "Roam", bundleId: undefined, windowTitle: "Roam" }]);
}

// The operation left the frontmost app alone: nothing is re-activated.
{
	const { state, restore } = harness({
		frontmost: [
			{ pid: 7, appName: "Roam" },
			{ pid: 7, appName: "Roam" },
		],
	});
	const snapshot = await restore.capture();
	assert.equal(await restore.settle(snapshot), "kept");
	assert.deepEqual(state.activated, []);
}

// Disabled policy never probes and never activates.
{
	const { state, restore } = harness({
		enabled: false,
		frontmost: [
			{ pid: 7, appName: "Roam" },
			{ pid: 99, appName: "Code" },
		],
	});
	assert.equal(await restore.capture(), undefined);
	assert.equal(await restore.settle(undefined), "disabled");
	assert.deepEqual(state.activated, []);
}

// A probe that fails degrades to no restore instead of failing the operation.
{
	const { restore } = harness({ probeFails: true });
	assert.equal(await restore.capture(), undefined);
}

// An activation the app refused is reported, not claimed as restored.
{
	const { restore } = harness({
		frontmost: [
			{ pid: 7, appName: "Roam" },
			{ pid: 99, appName: "Code" },
		],
		activation: false,
	});
	const snapshot = await restore.capture();
	assert.equal(await restore.settle(snapshot), "unavailable");
}

// The transaction seam captures before dispatch and settles in a finally, so failures restore too.
const bridge = readFileSync(new URL("../src/bridge.ts", import.meta.url), "utf8");
assert.match(
	bridge,
	/const focusBefore = await desktopFocusRestore\.capture\(signal\)/,
	"a desktop transaction no longer captures the frontmost app",
);
assert.match(
	bridge,
	/\} finally \{\n\t\t\/\/ Apps that raise themselves cannot be stopped from outside; put the displaced app back in front\.\n\t\tawait desktopFocusRestore\.settle\(focusBefore\);/,
	"the focus restore must run in a finally so a failed transaction restores focus too",
);

// The option is a real configuration option that `/computer-use` reports.
const config = readFileSync(new URL("../roam/src/config.ts", import.meta.url), "utf8");
assert.match(config, /restore_focus: boolean;/, "restore_focus is not a configuration option");
assert.match(config, /\trestore_focus: true,/, "restore_focus should default to on");
assert.match(config, /PI_COMPUTER_USE_RESTORE_FOCUS/, "restore_focus has no environment override");
const extension = readFileSync(new URL("../extensions/computer-use.ts", import.meta.url), "utf8");
assert.match(extension, /restore_focus: \$\{/, "/computer-use no longer reports restore_focus");

console.log("focus restore: ok");