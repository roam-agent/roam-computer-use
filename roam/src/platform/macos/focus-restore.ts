import { isFocusRestoreEnabled } from "../../config.ts";
import { type FocusRestore, type FrontFocus, type FrontmostApp, createFocusRestorePolicy } from "../../focus-restore.ts";
import { hostAppBundle } from "../../../host-guard.ts";
import { macosHelper } from "./helper.ts";

interface RunningApp {
	appName: string;
	pid: number;
	bundleId?: string;
	isFrontmost?: boolean;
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

/**
 * The app the user asked from is the app hosting this extension, not whichever app happens to be
 * frontmost when a step begins — an operation can start long after the user sent the message. macOS
 * names that app twice: the `.app` bundle the executable lives in, and the bundle identifier the OS
 * exports to its children.
 */
function hostAppName(): string | undefined {
	const bundle = hostAppBundle(process.execPath);
	if (!bundle) return undefined;
	const name = bundle.slice(bundle.lastIndexOf("/") + 1).replace(/\.app$/i, "");
	return name || undefined;
}

async function resolveHost(signal?: AbortSignal): Promise<FrontFocus | undefined> {
	const bundleId = process.env.__CFBundleIdentifier?.trim() || undefined;
	const appName = hostAppName();
	if (!bundleId && !appName) return undefined;
	const apps = parseRunningApps(await macosHelper.command<unknown>("listApps", {}, { signal }));
	const matches = apps.filter((app) =>
		bundleId ? app.bundleId?.toLowerCase() === bundleId.toLowerCase() : app.appName.toLowerCase() === appName!.toLowerCase(),
	);
	if (!matches.length) return undefined;
	const host = matches.find((app) => app.isFrontmost) ?? matches[0]!;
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