#!/usr/bin/env node
// Self-protection checks: the extension must never launch (or fall back to) the
// application that hosts Pi, on any platform, and must never use it as the
// runtime for the helper installer. See `roam/host-guard.ts`.
import { ROAM_APP_BUNDLE_NAME } from "../roam/identity.mjs";
import {
	assertNotHostApplication,
	hostAppBundle,
	resolveSetupRuntime,
	sameAppBundle,
} from "../roam/host-guard.ts";

let failures = 0;
function check(condition, message) {
	if (condition) {
		console.log(`ok - ${message}`);
		return;
	}
	failures += 1;
	console.error(`not ok - ${message}`);
}

function expectThrow(fn, message) {
	try {
		fn();
	} catch {
		check(true, message);
		return;
	}
	check(false, message);
}

function allows(fn, message) {
	try {
		fn();
		check(true, message);
	} catch {
		check(false, message);
	}
}

console.log("# macOS");
const HOST = "/Applications/Roam.app/Contents/MacOS/roam";
const HELPER = `/Users/someone/Applications/${ROAM_APP_BUNDLE_NAME}/Contents/MacOS/bridge`;

check(hostAppBundle(HOST, "darwin") === "/Applications/Roam.app", "host bundle is derived from the host executable");
check(hostAppBundle("/opt/homebrew/bin/bun", "darwin") === undefined, "PATH runtimes have no owning bundle");
check(sameAppBundle(HOST, "/Applications/roam.app", "darwin") === true, "bundle comparison ignores case and executable name");
check(sameAppBundle(HOST, HELPER, "darwin") === false, "distinct bundles are not conflated");
check(sameAppBundle(HOST, "/opt/homebrew/bin/node", "darwin") === false, "a PATH runtime is never the host bundle");

expectThrow(() => assertNotHostApplication("/Applications/Roam.app", HOST, "darwin"), "launching the hosting app fails closed");
expectThrow(() => assertNotHostApplication(HOST, HOST, "darwin"), "launching the host executable fails closed");
allows(() => assertNotHostApplication(HELPER, HOST, "darwin"), "launching the computer-use helper app is still allowed");

console.log("# Windows");
const HOST_EXE = "C:\\Program Files\\Roam\\Roam.exe";
const WIN_HELPER = "C:\\Users\\someone\\.pi\\agent\\helpers\\pi-computer-use\\windows-bridge.exe";

check(hostAppBundle(HOST_EXE, "win32") === "C:/Program Files/Roam", "the Windows host container is the app directory");
check(hostAppBundle(WIN_HELPER, "win32") === "C:/Users/someone/.pi/agent/helpers/pi-computer-use", "the Windows helper lives in its own directory");
check(
	sameAppBundle(HOST_EXE, "c:\\program files\\roam\\roam.exe", "win32") === true,
	"Windows host comparison ignores case and separator spelling",
);
check(sameAppBundle('"C:\\Program Files\\Roam\\Roam.exe"', HOST_EXE, "win32") === true, "quoted Windows paths still compare equal");
check(sameAppBundle(HOST_EXE, WIN_HELPER, "win32") === false, "the Windows helper is not the host application");
check(sameAppBundle(HOST_EXE, "C:\\Program Files\\nodejs\\node.exe", "win32") === false, "a Windows PATH runtime is not the host application");
check(
	sameAppBundle(HOST_EXE, "C:\\Program Files\\Roam\\resources\\elevate.exe", "win32") === true,
	"any executable inside the host install directory counts as the host",
);

expectThrow(() => assertNotHostApplication(HOST_EXE, HOST_EXE, "win32"), "re-launching the Windows host executable fails closed");
expectThrow(
	() => assertNotHostApplication("C:\\Program Files\\ROAM\\Roam.exe", HOST_EXE, "win32"),
	"a differently-cased path to the Windows host still fails closed",
);
expectThrow(
	() => assertNotHostApplication("C:\\Program Files\\Roam\\resources\\elevate.exe", HOST_EXE, "win32"),
	"launching another executable from the host install directory fails closed",
);
allows(() => assertNotHostApplication(WIN_HELPER, HOST_EXE, "win32"), "launching the Windows helper is still allowed");

console.log("# installer runtime");
const electronRuntime = resolveSetupRuntime({ execPath: HOST, versions: { electron: "37.0.0" }, env: {}, platform: "darwin" });
check(electronRuntime.mode === "host-runtime", "an Electron host is re-entered as its own runtime");
check(electronRuntime.command === HOST, "host runtime re-entry uses the host executable");
check(
	electronRuntime.env.ELECTRON_RUN_AS_NODE === "1" && electronRuntime.env.BUN_BE_BUN === "1",
	"host runtime re-entry keeps the run-as-runtime switches",
);

const windowsElectronRuntime = resolveSetupRuntime({ execPath: HOST_EXE, versions: { electron: "37.0.0" }, env: {}, platform: "win32" });
check(windowsElectronRuntime.mode === "host-runtime", "a Windows Electron host is re-entered as its own runtime");
check(windowsElectronRuntime.command === HOST_EXE, "the Windows host runtime re-entry uses the host executable");

const bunRuntime = resolveSetupRuntime({ execPath: HOST, versions: { bun: "1.2.0" }, env: {}, platform: "darwin" });
check(bunRuntime.mode === "host-runtime", "a Bun standalone host is re-entered as its own runtime");

const nativeHost = resolveSetupRuntime({
	execPath: HOST,
	versions: { node: "22.0.0" },
	env: {},
	platform: "darwin",
	which: (name) => (name === "node" ? "/opt/homebrew/bin/node" : undefined),
});
check(nativeHost.mode === "path", "a native host falls back to a PATH runtime");
check(nativeHost.command === "/opt/homebrew/bin/node", "the PATH runtime is the one that runs the installer");
check(nativeHost.command !== HOST, "a native host is never used as the installer runtime");

const nativeWindowsHost = resolveSetupRuntime({
	execPath: HOST_EXE,
	versions: { node: "22.0.0" },
	env: {},
	platform: "win32",
	which: (name) => (name === "node" ? "C:\\Program Files\\nodejs\\node.exe" : undefined),
});
check(nativeWindowsHost.mode === "path", "a native Windows host falls back to a PATH runtime");
check(nativeWindowsHost.command === "C:\\Program Files\\nodejs\\node.exe", "the Windows PATH runtime runs the installer");
check(sameAppBundle(nativeWindowsHost.command, HOST_EXE, "win32") === false, "the Windows installer runtime is outside the host install directory");

const override = resolveSetupRuntime({
	execPath: HOST,
	versions: { node: "22.0.0" },
	env: { PI_CU_SETUP_RUNTIME: "/usr/local/bin/bun" },
	platform: "darwin",
	which: () => "/opt/homebrew/bin/node",
});
check(override.mode === "override" && override.command === "/usr/local/bin/bun", "an explicit runtime override wins");

expectThrow(
	() => resolveSetupRuntime({ execPath: HOST, versions: { node: "22.0.0" }, env: {}, platform: "darwin", which: () => undefined }),
	"with no runtime available the installer fails closed instead of launching the host app",
);
expectThrow(
	() => resolveSetupRuntime({ execPath: HOST_EXE, versions: { node: "22.0.0" }, env: {}, platform: "win32", which: () => undefined }),
	"the Windows installer fails closed instead of launching the host app",
);
expectThrow(
	() => resolveSetupRuntime({ execPath: HOST_EXE, versions: { node: "22.0.0" }, env: {}, platform: "win32", which: () => HOST_EXE }),
	"a PATH hit inside the Windows host directory is refused rather than treated as a runtime",
);

if (failures > 0) {
	console.error(`${failures} self-protection check(s) failed`);
	process.exit(1);
}
console.log("All self-protection checks passed.");