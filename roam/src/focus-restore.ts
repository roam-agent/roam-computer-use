/** The app that was in front when an operation started. */
export interface FrontFocus {
	pid: number;
	appName: string;
	bundleId?: string;
	windowTitle?: string;
}

/** Minimal shape read from the platform frontmost probe. */
export interface FrontmostApp {
	pid: number;
	appName?: string;
	bundleId?: string;
	windowTitle?: string;
}

export type FocusRestoreOutcome = "restored" | "kept" | "unavailable" | "disabled";

export interface FocusRestore {
	/** Record the app in front now, or `undefined` when nothing can be recorded. */
	capture(signal?: AbortSignal): Promise<FrontFocus | undefined>;
	/** Put the recorded app back in front unless the operation left it there. */
	settle(snapshot: FrontFocus | undefined): Promise<FocusRestoreOutcome>;
}

export interface FocusRestorePolicy {
	enabled(): boolean;
	readFrontmost(signal?: AbortSignal): Promise<FrontmostApp | undefined>;
	/** Activate one app again; `true` when the app is frontmost afterwards. */
	activateApp(target: FrontFocus): Promise<boolean>;
}

/**
 * Some apps raise themselves as soon as they receive input — Electron and VS Code-style windows
 * activate themselves when their web content takes focus or a click lands in it. The raise happens
 * inside the app, so nothing outside it can prevent it. Instead of fighting that, remember which app
 * was in front before the operation and put it back in front once the operation is finished, so the
 * app the user was working in keeps the keyboard.
 */
export function createFocusRestorePolicy(policy: FocusRestorePolicy): FocusRestore {
	const capture = async (signal?: AbortSignal): Promise<FrontFocus | undefined> => {
		if (!policy.enabled()) return undefined;
		try {
			const frontmost = await policy.readFrontmost(signal);
			if (!frontmost || !Number.isFinite(frontmost.pid) || frontmost.pid <= 0) return undefined;
			return {
				pid: frontmost.pid,
				appName: frontmost.appName ?? `pid ${frontmost.pid}`,
				bundleId: frontmost.bundleId,
				windowTitle: frontmost.windowTitle,
			};
		} catch {
			return undefined;
		}
	};

	const settle = async (snapshot: FrontFocus | undefined): Promise<FocusRestoreOutcome> => {
		if (!snapshot || !policy.enabled()) return "disabled";
		let current: FrontmostApp | undefined;
		try {
			current = await policy.readFrontmost();
		} catch {
			return "unavailable";
		}
		// Nothing displaced the app that was in front, so there is nothing to put back.
		if (current?.pid === snapshot.pid) return "kept";
		try {
			return (await policy.activateApp(snapshot)) ? "restored" : "unavailable";
		} catch {
			return "unavailable";
		}
	};

	return { capture, settle };
}