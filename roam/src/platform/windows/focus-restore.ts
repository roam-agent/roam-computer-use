import { isFocusRestoreEnabled } from "../../config.ts";
import {
	type FocusRestore,
	type FrontFocus,
	type FrontmostApp,
	createFocusRestorePolicy,
	focusRestoreLog,
} from "../../focus-restore.ts";
import { windowsHelper } from "./helper.ts";

interface HostProbe {
	host?: { pid?: unknown; appName?: unknown };
	chain?: { pid?: unknown; appName?: unknown; hasWindow?: unknown }[];
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function describeChain(chain: HostProbe["chain"]): string {
	if (!Array.isArray(chain) || !chain.length) return "no process owning a window in the ancestry";
	return chain
		.map((step) => {
			const pid = Math.trunc(Number(step?.pid));
			const name = typeof step?.appName === "string" ? step.appName : "?";
			return `${name}(${Number.isFinite(pid) ? pid : "?"})${step?.hasWindow === true ? "*" : ""}`;
		})
		.join(" < ");
}

/**
 * The app the user asked the run from is whatever application *contains* this process — a desktop
 * client embedding the agent (Roam Desktop, or any other Electron/WebView host) or the terminal
 * hosting a command-line client (`roam`, `bun`, `node` inside Windows Terminal, cmd.exe, PowerShell).
 * The helper walks the process ancestry and names the outermost ancestor that owns a window, so no
 * client and no terminal is special-cased here.
 */
async function resolveHost(signal?: AbortSignal): Promise<FrontFocus | undefined> {
	let probe: HostProbe;
	try {
		probe = await windowsHelper.command<HostProbe>("hostApp", { pid: process.pid }, { signal });
	} catch (error) {
		// An older helper cannot answer: no restore, and no warning for a feature it never had.
		focusRestoreLog(`container probe unavailable: ${messageOf(error)} — no restore on this helper`);
		return undefined;
	}
	focusRestoreLog(`container probe: ${describeChain(probe?.chain)}`);
	const pid = Math.trunc(Number(probe?.host?.pid));
	if (!Number.isFinite(pid) || pid <= 0) {
		focusRestoreLog("container probe found no window-owning app in the ancestry");
		return undefined;
	}
	const appName = typeof probe.host?.appName === "string" && probe.host.appName ? probe.host.appName : "Unknown App";
	return { pid, appName };
}

/**
 * Re-activate the app that was displaced. The helper restores a minimized window and reports the pid
 * it left in front, so a foreground request Windows ignored is not mistaken for a restore.
 */
async function activateApp(target: FrontFocus): Promise<boolean> {
	const result = await windowsHelper.command<{ restored?: boolean; frontmostPid?: number }>("restoreUserFocus", {
		pid: target.pid,
	});
	if (typeof result?.frontmostPid === "number") return result.frontmostPid === target.pid;
	return result?.restored === true;
}

/**
 * `restore_focus` on Windows: the same run-scoped policy as macOS, over Windows' own foreground and
 * window-restore path instead of AppKit activation.
 */
export function createWindowsFocusRestore(
	readFrontmost: (signal?: AbortSignal) => Promise<FrontmostApp | undefined>,
): FocusRestore {
	return createFocusRestorePolicy({
		enabled: () => isFocusRestoreEnabled() && process.platform === "win32",
		resolveHost,
		readFrontmost,
		activateApp,
	});
}