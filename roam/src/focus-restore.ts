/** The app that was in front when an operation started. */
export interface FrontFocus {
	pid: number;
	appName: string;
	bundleId?: string;
	windowTitle?: string;
	/** Native window identity, so the exact window can be raised again. */
	windowRef?: string;
	windowId?: number;
}

/** Minimal shape read from the platform frontmost probe. */
export interface FrontmostApp {
	pid: number;
	appName?: string;
	bundleId?: string;
	windowTitle?: string;
	windowRef?: string;
	windowId?: number;
}

export type FocusRestoreOutcome = "restored" | "kept" | "unavailable" | "disabled";

export interface FocusRestoreReport {
	outcome: FocusRestoreOutcome;
	/** App that should be in front, from the snapshot. */
	appName?: string;
	/** App that is in front when settling finished. */
	frontAppName?: string;
	/** How many activation requests were made. */
	attempts: number;
	/** Why the app did not come back, when it did not. */
	reason?: string;
}

export interface FocusRestore {
	/** Record the app in front now, or `undefined` when nothing can be recorded. */
	capture(signal?: AbortSignal): Promise<FrontFocus | undefined>;
	/** Put the recorded app back in front unless the operation left it there. */
	settle(snapshot: FrontFocus | undefined): Promise<FocusRestoreReport>;
}

export interface FocusRestorePolicy {
	enabled(): boolean;
	readFrontmost(signal?: AbortSignal): Promise<FrontmostApp | undefined>;
	/** Activate one app again; `true` when the platform accepted the request. */
	activateApp(target: FrontFocus): Promise<boolean>;
	/** Pause between an activation request and the read that verifies it. */
	wait?(ms: number): Promise<void>;
}

/**
 * An activation request is not the same thing as a finished activation: macOS and the window server
 * apply it asynchronously, and an app that is still handling the input that raised it can win the
 * race against the request. So the settle loop asks, then *verifies* — and asks again if the app it
 * wanted is still not in front. The report says what is actually true, never what was requested.
 */
const ACTIVATION_ATTEMPTS = 2;
const VERIFY_DELAY_MS = 140;
const RETRY_DELAY_MS = 240;

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Some apps raise themselves as soon as they receive input — Electron and VS Code-style windows
 * activate themselves when their web content takes focus or a click lands in it. The raise happens
 * inside the app, so nothing outside it can prevent it. Instead of fighting that, remember which app
 * was in front before the operation and put it back in front once the operation is finished, so the
 * app the user was working in keeps the keyboard.
 */
export function createFocusRestorePolicy(policy: FocusRestorePolicy): FocusRestore {
	const wait = policy.wait ?? (async (ms: number) => await new Promise<void>((resolve) => setTimeout(resolve, ms)));

	const capture = async (signal?: AbortSignal): Promise<FrontFocus | undefined> => {
		if (!policy.enabled()) return undefined;
		try {
			const frontmost = await policy.readFrontmost(signal);
			if (!frontmost || !Number.isFinite(frontmost.pid) || frontmost.pid <= 0) return undefined;
			return {
				pid: frontmost.pid,
				appName: frontmost.appName ?? `pid ${frontmost.pid}`,
				...(frontmost.bundleId ? { bundleId: frontmost.bundleId } : {}),
				...(frontmost.windowTitle ? { windowTitle: frontmost.windowTitle } : {}),
				...(frontmost.windowRef ? { windowRef: frontmost.windowRef } : {}),
				...(frontmost.windowId ? { windowId: frontmost.windowId } : {}),
			};
		} catch {
			return undefined;
		}
	};

	const settle = async (snapshot: FrontFocus | undefined): Promise<FocusRestoreReport> => {
		if (!snapshot) return { outcome: "disabled", attempts: 0 };
		if (!policy.enabled()) return { outcome: "disabled", appName: snapshot.appName, attempts: 0 };

		let current: FrontmostApp | undefined;
		let attempts = 0;
		let refused: string | undefined;
		for (let attempt = 0; attempt < ACTIVATION_ATTEMPTS; attempt += 1) {
			try {
				current = await policy.readFrontmost();
			} catch (error) {
				return { outcome: "unavailable", appName: snapshot.appName, attempts, reason: `the frontmost probe failed: ${messageOf(error)}` };
			}
			if (current?.pid === snapshot.pid) {
				return {
					outcome: attempts === 0 ? "kept" : "restored",
					appName: snapshot.appName,
					...(current.appName ? { frontAppName: current.appName } : {}),
					attempts,
				};
			}
			attempts += 1;
			try {
				if (!(await policy.activateApp(snapshot))) refused ??= `${snapshot.appName} refused the activation request`;
			} catch (error) {
				refused ??= `activating ${snapshot.appName} failed: ${messageOf(error)}`;
			}
			await wait(attempt === 0 ? VERIFY_DELAY_MS : RETRY_DELAY_MS);
		}

		try {
			current = await policy.readFrontmost();
		} catch {
			// Keep the last observation; the outcome below already reports the failure.
		}
		if (current?.pid === snapshot.pid) {
			return { outcome: "restored", appName: snapshot.appName, frontAppName: current.appName, attempts };
		}
		const frontAppName = current?.appName;
		return {
			outcome: "unavailable",
			appName: snapshot.appName,
			...(frontAppName ? { frontAppName } : {}),
			attempts,
			reason: refused ?? (frontAppName ? `${frontAppName} is still in front` : "no app claims the front"),
		};
	};

	return { capture, settle };
}