import { isFocusRestoreEnabled } from "../../config.ts";
import {
	type FocusRestore,
	type FrontFocus,
	type FrontmostApp,
	createFocusRestorePolicy,
	focusRestoreLog,
} from "../../focus-restore.ts";
import { hostAppBundle } from "../../../host-guard.ts";
import { macosHelper } from "./helper.ts";

interface RunningApp {
	appName: string;
	pid: number;
	bundleId?: string;
	isFrontmost?: boolean;
}

interface HostProbe {
	host?: { pid?: unknown; appName?: unknown; bundleId?: unknown; bundlePath?: unknown };
	chain?: { pid?: unknown; appName?: unknown; bundlePath?: unknown }[];
}

function parseRunningApps(result: unknown): RunningApp[] {
	const array = Array.isArray(result) ? result : (result as any)?.apps;
	if (!Array.isArray(array)) return [];
	const apps: RunningApp[] = [];
	for (const raw of array) {
		const pid = Math.trunc(Number((raw as any)?.pid));
		if (!Number.isFinite(pid) || pid <= 0) continue;
		const bundleId = typeof (raw as any)?.bundleId === "string" ? (raw as any).bundleId : undefined;
		apps.push({
			appName: typeof (raw as any)?.appName === "string" ? (raw as any).appName : "Unknown App",
			pid,
			...(bundleId ? { bundleId } : {}),
			isFrontmost: (raw as any)?.isFrontmost === true,
		});
	}
	return apps;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function describeChain(chain: HostProbe["chain"]): string {
	if (!Array.isArray(chain) || !chain.length) return "no bundled application in the ancestry";
	return chain
		.map((step) => {
			const pid = Math.trunc(Number(step?.pid));
			const name = typeof step?.appName === "string" ? step.appName : "?";
			return `${name}(${Number.isFinite(pid) ? pid : "?"})`;
		})
		.join(" < ");
}

/**
 * The app the user asked the run from is whatever application *contains* this process — a desktop
 * client embedding the agent (Roam Desktop, or any other Electron host: the agent runs inside one of
 * its helper bundles) or the terminal hosting a command-line client (`roam`, `bun`, `node` inside
 * Terminal.app, iTerm2, Ghostty, …). The helper walks the process ancestry and names the outermost
 * bundled application, so no client and no terminal is special-cased here.
 *
 * A helper that predates that probe still leaves the two OS-level hints: the `.app` bundle the
 * executable lives in and the `__CFBundleIdentifier` the OS exports to children. Both only work for an
 * embedded client, and both are used only as a fallback.
 */
async function resolveHost(signal?: AbortSignal): Promise<FrontFocus | undefined> {
	try {
		const probe = await macosHelper.command<HostProbe>("hostApp", { pid: process.pid }, { signal });
		focusRestoreLog(`container probe: ${describeChain(probe?.chain)}`);
		const host = probe?.host;
		const pid = Math.trunc(Number(host?.pid));
		if (Number.isFinite(pid) && pid > 0) {
			const appName = typeof host?.appName === "string" && host.appName ? host.appName : "Unknown App";
			const bundleId = typeof host?.bundleId === "string" && host.bundleId ? host.bundleId : undefined;
			return { pid, appName, ...(bundleId ? { bundleId } : {}) };
		}
	} catch (error) {
		focusRestoreLog(`container probe unavailable: ${messageOf(error)} — falling back to bundle hints`);
	}

	const bundleId = process.env.__CFBundleIdentifier?.trim() || undefined;
	const bundle = hostAppBundle(process.execPath);
	const appName = bundle ? bundle.slice(bundle.lastIndexOf("/") + 1).replace(/\.app$/i, "") || undefined : undefined;
	if (!bundleId && !appName) {
		focusRestoreLog("container probe unavailable and no bundle hints — the app to bring back is unknown");
		return undefined;
	}
	const apps = parseRunningApps(await macosHelper.command<unknown>("listApps", {}, { signal }));
	const matches = apps.filter((app) =>
		bundleId ? app.bundleId?.toLowerCase() === bundleId.toLowerCase() : app.appName.toLowerCase() === appName!.toLowerCase(),
	);
	if (!matches.length) return undefined;
	const host = matches.find((app) => app.isFrontmost) ?? matches[0]!;
	focusRestoreLog(`bundle hints named ${host.appName}(${host.pid})`);
	return {
		pid: host.pid,
		appName: host.appName,
		...(host.bundleId ? { bundleId: host.bundleId } : {}),
	};
}

/**
 * Re-activate an app that an operation displaced. The helper reports the app it left in front, so an
 * activation request the window server ignored is not mistaken for a restore.
 */
async function activateApp(target: FrontFocus): Promise<boolean> {
	const result = await macosHelper.command<{ restored?: boolean; frontmostPid?: number }>("restoreUserFocus", { pid: target.pid });
	// The helper reports the app it left in front: a request the window server ignored is not a restore.
	if (typeof result?.frontmostPid === "number") return result.frontmostPid === target.pid;
	return result?.restored === true;
}

/**
 * `restore_focus` on macOS: an app that raises itself to the front on input cannot be stopped from
 * outside, so the app that hosts the session is re-activated once the run's operations finish.
 * Other platforms never restore, because they have no equivalent activation path here.
 */
export function createFocusRestore(readFrontmost: (signal?: AbortSignal) => Promise<FrontmostApp | undefined>): FocusRestore {
	return createFocusRestorePolicy({
		enabled: () => isFocusRestoreEnabled() && process.platform === "darwin",
		resolveHost,
		readFrontmost,
		activateApp,
	});
}