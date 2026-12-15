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

// `HOST` stands in for whatever application contains the session: a desktop client embedding the
// agent, or the terminal hosting a command-line client. The policy never knows which it is.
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

// The session app is whatever contains the agent process, found by walking its ancestry — not a
// product name, and not "whatever is frontmost when a step begins".
const platform = readFileSync(new URL("../roam/src/platform/macos/focus-restore.ts", import.meta.url), "utf8");
assert.match(platform, /macosHelper\.command<HostProbe>\("hostApp", \{ pid: process\.pid \}/, "the host app is not detected from the process container");
assert.match(platform, /result\.frontmostPid === target\.pid/, "an activation request is trusted without verification");
// The bundle hints only ever run as a fallback for a helper that predates the container probe.
const resolveHostBody = platform.slice(platform.indexOf("async function resolveHost"));
assert.ok(
	resolveHostBody.indexOf('"hostApp"') < resolveHostBody.indexOf("__CFBundleIdentifier"),
	"the OS bundle hints decide the host app before the container probe does",
);
assert.doesNotMatch(platform, /"Roam"|'Roam'/, "a product name is hard-coded into the host detection");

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

// Containment is decided natively: the walk must climb the ancestry and keep the outermost `.app`,
// which is the terminal for a CLI client and the embedding app for one nested in helper bundles.
const nativeHost = native.match(/private func hostApp\(startPid: Int32\)[\s\S]*?\n\t\}/s)?.[0] ?? "";
assert.ok(nativeHost, "the helper cannot report the app that contains the caller");
assert.match(nativeHost, /parentPid\(of: current\)/, "the containment walk does not climb to the parent process");
assert.match(nativeHost, /hasSuffix\("\.app"\) \|\| bundleURL\.path\.contains\("\.app\/"\)/, "a bundled application is not recognised by its bundle");
assert.match(nativeHost, /if isApp \{\s*host = entry/, "the first bundled ancestor wins instead of the outermost one");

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

// Restoring is not a macOS-only promise: the platform dispatcher must route each platform to its own
// containment probe, and Windows must implement the same contract natively.
const dispatch = readFileSync(new URL("../roam/src/platform/focus-restore.ts", import.meta.url), "utf8");
assert.match(dispatch, /process\.platform === "win32"/, "the restore does not route Windows to a Windows implementation");
assert.match(dispatch, /createWindowsFocusRestore/, "Windows has no restore policy");

const windowsPlatform = readFileSync(new URL("../roam/src/platform/windows/focus-restore.ts", import.meta.url), "utf8");
assert.match(windowsPlatform, /windowsHelper\.command<HostProbe>\("hostApp", \{ pid: process\.pid \}/, "the Windows host app is not detected from the process container");
assert.match(windowsPlatform, /"restoreUserFocus"/, "the Windows restore does not ask the helper to bring the app back");
assert.match(windowsPlatform, /frontmostPid === target\.pid/, "Windows trusts an unverified foreground request");
assert.doesNotMatch(windowsPlatform, /"Roam"|'Roam'/, "a product name is hard-coded into the Windows host detection");
// A helper that predates the probe must degrade to "no restore", not to a warning on every run.
assert.match(windowsPlatform, /container probe unavailable[\s\S]{0,120}return undefined;/, "an unsupported container probe is reported as a failed restore");

const windowsCrate = new URL("../roam/native/windows/bridge-rs/", import.meta.url);
const windowsWindow = readFileSync(new URL("src/window.rs", windowsCrate), "utf8");
assert.match(windowsWindow, /pub fn host_app\(start_pid: u64\)/, "the Windows helper cannot report the app that contains the caller");
assert.match(windowsWindow, /fn process_parent_map\(\)/, "the Windows containment walk has no parent table");
assert.match(windowsWindow, /fn first_window_of_pid\(pid: u32\)/, "the Windows containment walk ignores which ancestor owns a window");
assert.match(windowsWindow, /pub fn restore_user_focus\(pid: u64\)/, "the Windows helper cannot bring an app back");
assert.match(windowsWindow, /ensure_foreground\(hwnd\.0 as isize\)/, "the Windows restore is not verified against the foreground window");
assert.match(windowsWindow, /IsIconic\(hwnd\)\.as_bool\(\)/, "the Windows restore leaves a minimized window minimized");
const windowsMain = readFileSync(new URL("src/main.rs", windowsCrate), "utf8");
assert.match(windowsMain, /"hostApp" => handle_host_app/, "the Windows helper does not dispatch the container probe");
assert.match(windowsMain, /"restoreUserFocus" => handle_restore_user_focus/, "the Windows helper does not dispatch the restore");


console.log("focus restore: ok");