#!/usr/bin/env node
// `restore_focus` must put the app that was in front back in front after an operation.
//
// An Electron or VS Code-style app activates itself as soon as its content receives input, and that
// raise happens inside the app: nothing outside can prevent it. The policy in
// `roam/src/focus-restore.ts` records the frontmost app before a desktop transaction and re-activates
// it afterwards — verifying the result, because an activation request the window server ignored is
// indistinguishable from no request at all. This checks the policy decisions and that `src/bridge.ts`
// still wires them around the transaction, so a refactor cannot quietly drop the promise.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFocusRestorePolicy } from "../roam/src/focus-restore.ts";

function harness({ enabled = true, frontmost = [], activation = true, probeFails = false } = {}) {
	const state = { frontmost: [...frontmost], activated: [], waits: 0 };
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
		wait: async () => {
			state.waits += 1;
		},
	});
	return { state, restore };
}

// The frontmost app is captured before the operation, with the window that can be raised again.
{
	const { state, restore } = harness({
		frontmost: [{ pid: 7, appName: "Roam", windowTitle: "Roam", windowRef: "w14", windowId: 79908 }],
	});
	const snapshot = await restore.capture();
	assert.deepEqual(snapshot, { pid: 7, appName: "Roam", windowTitle: "Roam", windowRef: "w14", windowId: 79908 });
	assert.deepEqual(state.activated, []);
}

// A displaced app is put back in front, and the report says so.
{
	const { state, restore } = harness({
		frontmost: [
			{ pid: 7, appName: "Roam", windowTitle: "Roam" },
			{ pid: 99, appName: "Code" },
			{ pid: 7, appName: "Roam" },
		],
	});
	const snapshot = await restore.capture();
	const report = await restore.settle(snapshot);
	assert.equal(report.outcome, "restored");
	assert.equal(report.appName, "Roam");
	assert.equal(report.attempts, 1);
	assert.deepEqual(state.activated, [{ pid: 7, appName: "Roam", windowTitle: "Roam" }]);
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
	assert.equal((await restore.settle(snapshot)).outcome, "kept");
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
	assert.equal((await restore.settle(undefined)).outcome, "disabled");
	assert.deepEqual(state.activated, []);
}

// A probe that fails degrades to no restore instead of failing the operation.
{
	const { restore } = harness({ probeFails: true });
	assert.equal(await restore.capture(), undefined);
}

// An activation that the app accepted is not trusted on its own: the frontmost app is re-read, and a
// second request is made when the first one did not take effect.
{
	const { state, restore } = harness({
		frontmost: [
			{ pid: 7, appName: "Roam" },
			{ pid: 99, appName: "Code" },
			{ pid: 99, appName: "Code" },
			{ pid: 7, appName: "Roam" },
		],
	});
	const snapshot = await restore.capture();
	const report = await restore.settle(snapshot);
	assert.equal(report.outcome, "restored");
	assert.equal(report.attempts, 2, "a restore that did not take effect must be retried");
	assert.equal(state.activated.length, 2);
}

// An activation the window server ignored is reported as unavailable, with the app still in front.
{
	const { restore } = harness({
		frontmost: [{ pid: 7, appName: "Roam" }, { pid: 99, appName: "Code" }, { pid: 99, appName: "Code" }, { pid: 99, appName: "Code" }],
		activation: false,
	});
	const snapshot = await restore.capture();
	const report = await restore.settle(snapshot);
	assert.equal(report.outcome, "unavailable");
	assert.equal(report.frontAppName, "Code");
	assert.match(report.reason ?? "", /refused/);
}

// The transaction seam captures before dispatch, settles after it, and reports the outcome.
const bridge = readFileSync(new URL("../src/bridge.ts", import.meta.url), "utf8");
assert.match(
	bridge,
	/const focusBefore = await desktopFocusRestore\.capture\(signal\)/,
	"a desktop transaction no longer captures the frontmost app",
);
assert.match(
	bridge,
	/const focusReport = await desktopFocusRestore\.settle\(focusBefore\);\n\tif \(failure\) throw failure;\n\treturn withFocusReport\(/,
	"a desktop transaction must settle focus — including after a failed transaction — and report it",
);
assert.match(bridge, /report\.outcome === "unavailable"/, "an unrestorable focus must be reported, not swallowed");

// The option is a real configuration option that `/computer-use` reports.
const config = readFileSync(new URL("../roam/src/config.ts", import.meta.url), "utf8");
assert.match(config, /restore_focus: boolean;/, "restore_focus is not a configuration option");
assert.match(config, /\trestore_focus: true,/, "restore_focus should default to on");
assert.match(config, /PI_COMPUTER_USE_RESTORE_FOCUS/, "restore_focus has no environment override");
const extension = readFileSync(new URL("../extensions/computer-use.ts", import.meta.url), "utf8");
assert.match(extension, /restore_focus: \$\{/, "/computer-use no longer reports restore_focus");

console.log("focus restore: ok");