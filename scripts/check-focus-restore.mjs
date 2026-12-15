#!/usr/bin/env node
// `restore_focus` must put the app the user asked from back in front when the operations finish.
//
// An Electron or VS Code-style app activates itself as soon as its content receives input, and that
// raise happens inside the app: nothing outside can prevent it. The policy in
// `roam/src/focus-restore.ts` therefore remembers the apps a run operates on and re-activates the app
// that hosts the session once the run ends — verifying the result, because an activation request the
// window server ignored is indistinguishable from no request at all. Restoring after every action
// would instead push the target app to the back between steps. This checks the policy decisions and
// that `src/bridge.ts` / `extensions/computer-use.ts` still wire them around a run, so a refactor
// cannot quietly drop the promise.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFocusRestorePolicy, focusRestoreLine } from "../roam/src/focus-restore.ts";

// Diagnostics must not write to the real log while the policy decisions are being checked.
process.env.PI_COMPUTER_USE_FOCUS_LOG = "0";

const HOST = { pid: 7, appName: "Roam", bundleId: "io.github.roam-agent.roam-desktop" };
const TARGET = { pid: 99, appName: "Code" };

function harness({ enabled = true, frontmost = [], activation = true, probeFails = false, host = HOST } = {}) {
	const state = { frontmost: [...frontmost], activated: [], waits: 0 };
	const restore = createFocusRestorePolicy({
		enabled: () => enabled,
		resolveHost: async () => host,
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

// A run that never touched another app has nothing to undo — and must not probe at all.
{
	const { state, restore } = harness({ frontmost: [HOST] });
	assert.equal(await restore.finishRun(), undefined);
	assert.deepEqual(state.frontmost.length, 1, "an idle run must not read the frontmost app");
	assert.deepEqual(state.activated, []);
}

// The app the run operated on is still in front: the session app is put back and the report says so.
{
	const { state, restore } = harness({
		frontmost: [TARGET, HOST],
	});
	restore.noteTarget(TARGET);
	const report = await restore.finishRun();
	assert.equal(report.outcome, "restored");
	assert.equal(report.appName, "Roam");
	assert.equal(report.attempts, 1);
	assert.deepEqual(state.activated, [HOST]);
	assert.equal(focusRestoreLine(report), "Roam is back in front.");
}

// The session app is already in front: nothing is re-activated.
{
	const { state, restore } = harness({ frontmost: [HOST] });
	restore.noteTarget(TARGET);
	assert.equal((await restore.finishRun()).outcome, "kept");
	assert.deepEqual(state.activated, []);
	assert.equal(focusRestoreLine({ outcome: "kept", attempts: 0 }), undefined, "a no-op restore must stay quiet");
}

// The user moved to an app this run never operated: their choice wins over the restore.
{
	const { state, restore } = harness({ frontmost: [{ pid: 1234, appName: "Safari" }] });
	restore.noteTarget(TARGET);
	const report = await restore.finishRun();
	assert.equal(report.outcome, "kept");
	assert.equal(report.frontAppName, "Safari");
	assert.deepEqual(state.activated, [], "an app the run never touched must not be displaced");
}

// A run that operated on the session app itself has nothing to restore.
{
	const { state, restore } = harness({ frontmost: [HOST] });
	restore.noteTarget(HOST);
	assert.equal(await restore.finishRun(), undefined);
	assert.deepEqual(state.activated, []);
}

// A disabled policy never activates, and says so when it was asked about a run that did operate.
{
	const { state, restore } = harness({ enabled: false, frontmost: [TARGET, HOST] });
	restore.noteTarget(TARGET);
	assert.equal((await restore.finishRun()).outcome, "disabled");
	assert.deepEqual(state.activated, []);
}

// A probe that fails degrades to a reported failure instead of throwing.
{
	const { restore } = harness({ probeFails: true });
	restore.noteTarget(TARGET);
	const report = await restore.finishRun();
	assert.equal(report.outcome, "unavailable");
	assert.match(report.reason ?? "", /frontmost probe failed/);
}

// An activation that the app accepted is not trusted on its own: the frontmost app is re-read, and a
// second request is made when the first one did not take effect.
{
	const { state, restore } = harness({ frontmost: [TARGET, TARGET, HOST] });
	restore.noteTarget(TARGET);
	const report = await restore.finishRun();
	assert.equal(report.outcome, "restored");
	assert.equal(report.attempts, 2, "a restore that did not take effect must be retried");
	assert.equal(state.activated.length, 2);
}

// An activation the window server ignored is reported as unavailable, with the app still in front.
{
	const { restore } = harness({ frontmost: [TARGET, TARGET, TARGET], activation: false });
	restore.noteTarget(TARGET);
	const report = await restore.finishRun();
	assert.equal(report.outcome, "unavailable");
	assert.equal(report.frontAppName, "Code");
	assert.match(report.reason ?? "", /refused/);
	assert.match(focusRestoreLine(report) ?? "", /could not bring Roam back/);
}

// The session app is resolved from the host bundle, not from whatever is frontmost when a step begins.
const platform = readFileSync(new URL("../roam/src/platform/macos/focus-restore.ts", import.meta.url), "utf8");
assert.match(platform, /hostAppBundle\(process\.execPath\)/, "the restore target is not the app hosting the session");
assert.match(platform, /__CFBundleIdentifier/, "the host bundle identifier is not used to identify the session app");
assert.match(platform, /result\.frontmostPid === target\.pid/, "an activation request is trusted without verification");

// A restore identified only by pid still raises the app's window: frontmost without a visible window
// looks exactly like a restore that never happened.
const native = readFileSync(new URL("../roam/native/macos/bridge.swift", import.meta.url), "utf8");
assert.match(
	native,
	/kAXMinimizedAttribute as CFString, kCFBooleanFalse/,
	"a restore does not un-minimize the window before raising it",
);
assert.doesNotMatch(
	native,
	/if windowId != nil \|\| windowRef != nil \|\| !targetTitle\.isEmpty \{/,
	"a window is only raised when the restore names one, so a pid-only restore can be frontmost and invisible",
);

// The transaction seam records what the run operates on, and the run end performs the restore.
const bridge = readFileSync(new URL("../src/bridge.ts", import.meta.url), "utf8");
assert.match(
	bridge,
	/desktopFocusRestore\.noteTarget\(\{ pid: target\.pid, appName: target\.appName \}\)/,
	"a desktop transaction no longer records the app it operates on",
);
assert.match(bridge, /export async function finishDesktopFocusRestore/, "the run end has no way to restore focus");
assert.doesNotMatch(
	bridge,
	/desktopFocusRestore\.settle\(/,
	"focus is restored per transaction again, which pushes the target app to the back mid-run",
);
const extension = readFileSync(new URL("../extensions/computer-use.ts", import.meta.url), "utf8");
assert.match(extension, /finishDesktopFocusRestore\(\)/, "the end of a run does not restore focus");
assert.match(extension, /focusRestoreLine\(/, "the end of a run does not report the restore");

// The option is a real configuration option that `/computer-use` reports.
const config = readFileSync(new URL("../roam/src/config.ts", import.meta.url), "utf8");
assert.match(config, /restore_focus: boolean;/, "restore_focus is not a configuration option");
assert.match(config, /\trestore_focus: true,/, "restore_focus should default to on");
assert.match(config, /PI_COMPUTER_USE_RESTORE_FOCUS/, "restore_focus has no environment override");
assert.match(extension, /restore_focus: \$\{/, "/computer-use no longer reports restore_focus");

console.log("focus restore: ok");