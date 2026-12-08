/**
 * Fork overlay: self-protection for the application that hosts Pi.
 *
 * Pi runs *inside* an app on this machine (Roam desktop is one such host), so the
 * worst thing this extension can do is touch that app as if it were a target:
 * launching a second copy of it, or re-entering its executable as a script
 * runner, wakes the host's single-instance logic and takes down the session the
 * helper is embedded in. Nothing here may terminate a process: the only thing
 * allowed to exit is the helper daemon, and only on an explicit request.
 *
 * The host is identified from its executable, which is the only thing that is
 * common to every platform: macOS and Linux apps are recognized through their
 * enclosing bundle, Windows apps through the directory that holds the executable.
 */
import { execFileSync } from "node:child_process";

export type ScriptRuntimeMode = "override" | "host-runtime" | "path";

export interface ScriptRuntime {
	command: string;
	env: Record<string, string>;
	mode: ScriptRuntimeMode;
}

interface RuntimeVersions {
	bun?: string;
	electron?: string;
	node?: string;
}

type HostPlatform = NodeJS.Platform;

function nonEmpty(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
}

/** Windows paths are case-insensitive, separator-tolerant, and may carry quotes. */
function normalizePath(value: string, platform: HostPlatform = process.platform): string {
	let normalized = value.trim().replace(/^"(.*)"$/, "$1");
	if (platform === "win32") return normalized.replace(/\\/g, "/").replace(/\/+$/, "");
	return normalized.replace(/\/+$/, "");
}

function comparablePath(value: string, platform: HostPlatform): string {
	const normalized = normalizePath(value, platform);
	// macOS filesystems are case-insensitive by default; Windows always is.
	return platform === "linux" ? normalized : normalized.toLowerCase();
}

/** True when `candidate` is the container itself or lives inside it. */
function isInsideContainer(candidate: string, container: string, platform: HostPlatform): boolean {
	const inside = comparablePath(container, platform);
	const path = comparablePath(candidate, platform);
	return path === inside || path.startsWith(`${inside}/`);
}

/**
 * The container that identifies "the host application" for a given executable:
 * the enclosing `.app` bundle on macOS, the executable's directory on Windows,
 * where a packaged app and its helpers share one install folder.
 * Returns `undefined` when the executable is not part of such a container.
 */
export function hostAppBundle(executablePath: string | undefined, platform: HostPlatform = process.platform): string | undefined {
	if (!executablePath) return undefined;
	const normalized = normalizePath(executablePath, platform);
	if (platform === "darwin") {
		const match = /^(.*?\.app)(?:\/|$)/i.exec(normalized);
		return match?.[1];
	}
	if (platform === "win32") {
		const index = normalized.lastIndexOf("/");
		if (index <= 0) return undefined;
		return normalized.slice(0, index);
	}
	return undefined;
}

/**
 * True when both paths name the same host application: same `.app` bundle on
 * macOS, same install directory on Windows, same executable elsewhere.
 * Comparison is case-insensitive where the platform is.
 */
export function sameAppBundle(a: string | undefined, b: string | undefined, platform: HostPlatform = process.platform): boolean {
	if (!a || !b) return false;
	const left = hostAppBundle(a, platform);
	const right = hostAppBundle(b, platform);
	if (left || right) {
		// Either path is (or lives in) a container: they name one application when
		// the container holds the other side, which covers the host executable, a
		// helper nested below the host's install directory, and macOS bundles.
		const leftContainer = left ?? a;
		const rightContainer = right ?? b;
		return isInsideContainer(b, leftContainer, platform) || isInsideContainer(a, rightContainer, platform);
	}
	return comparablePath(a, platform) === comparablePath(b, platform);
}

/**
 * Fail closed before launching anything when the target is the app that hosts
 * this process: launching it starts (or wakes) the host, which is exactly how a
 * helper install can kill the session it was installed for.
 */
export function assertNotHostApplication(targetPath: string, hostExecutablePath: string | undefined, platform: HostPlatform = process.platform): void {
	if (!sameAppBundle(targetPath, hostExecutablePath, platform)) return;
	throw new Error(
		`Refusing to launch ${targetPath}: it is the application hosting this session. ` +
			"Point PI_COMPUTER_USE_HELPER_APP_PATH (or PI_COMPUTER_USE_WINDOWS_HELPER_PATH) at the computer-use helper instead.",
	);
}

/** Path of a `node`/`bun` on PATH. Windows resolves names through `where`, POSIX through `which`. */
function whichExecutable(name: string): string | undefined {
	const [command, args] = process.platform === "win32" ? ["where", [name]] : ["/usr/bin/which", [name]];
	try {
		const output = execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
		const first = output.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
		return nonEmpty(first);
	} catch {
		return undefined;
	}
}

/**
 * Pick the interpreter that runs the helper installer script.
 *
 * The host executable may only be re-entered when it is provably a JavaScript
 * runtime host (`electron` / `bun` present) that honors its run-as-runtime
 * switch. For any other host — a packaged AppKit app, a native shell embedding
 * Pi — re-entering `process.execPath` starts a second copy of that app, so we use
 * a PATH runtime instead, or fail closed without launching anything.
 */
export function resolveSetupRuntime(options: {
	execPath?: string;
	versions?: RuntimeVersions;
	env?: Record<string, string | undefined>;
	which?: (name: string) => string | undefined;
	platform?: HostPlatform;
} = {}): ScriptRuntime {
	const platform = options.platform ?? process.platform;
	const execPath = options.execPath ?? process.execPath;
	const versions = options.versions ?? (process.versions as RuntimeVersions);
	const env = options.env ?? process.env;
	const which = options.which ?? whichExecutable;

	const override = nonEmpty(env.PI_CU_SETUP_RUNTIME);
	if (override) return { command: override, env: {}, mode: "override" };

	if (versions.bun || versions.electron) {
		return {
			command: execPath,
			env: { ELECTRON_RUN_AS_NODE: "1", BUN_BE_BUN: "1" },
			mode: "host-runtime",
		};
	}

	const candidates = platform === "win32" ? ["node", "bun"] : ["node", "bun"];
	for (const name of candidates) {
		const command = which(name);
		if (command && !sameAppBundle(command, execPath, platform)) return { command, env: {}, mode: "path" };
	}

	throw new Error(
		"No JavaScript runtime is available to install the computer-use helper, and the host executable is not a " +
			"runtime host. Refusing to launch it. Set PI_CU_SETUP_RUNTIME to a node or bun executable.",
	);
}