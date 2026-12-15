import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** An app the operation was applied to. */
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
	/** App that should be in front again. */
	appName?: string;
	/** App that is in front when the restore finished. */
	frontAppName?: string;
	/** How many activation requests were made. */
	attempts: number;
	/** Why the app did not come back, when it did not. */
	reason?: string;
}

export interface FocusRestore {
	/** Record that the operation ran against this app; the app to bring back is resolved once per run. */
	noteTarget(target: { pid: number; appName?: string }): void;
	/** Bring the host app back once the run's operations have finished. */
	finishRun(signal?: AbortSignal): Promise<FocusRestoreReport | undefined>;
}

export interface FocusRestorePolicy {
	enabled(): boolean;
	/** The app that has to come back: the app hosting the session the operations were asked from. */
	resolveHost(signal?: AbortSignal): Promise<FrontFocus | undefined>;
	readFrontmost(signal?: AbortSignal): Promise<FrontmostApp | undefined>;
	/** Activate one app again; `true` when the platform left that app in front. */
	activateApp(target: FrontFocus): Promise<boolean>;
	/** Pause between an activation request and the read that verifies it. */
	wait?(ms: number): Promise<void>;
}

/**
 * An activation request is not the same thing as a finished activation: macOS and the window server
 * apply it asynchronously, and an app that is still handling the input that raised it can win the
 * race against the request. So the restore loop asks, then *verifies* — and asks again if the app it
 * wanted is still not in front. The report says what is actually true, never what was requested.
 */
const ACTIVATION_ATTEMPTS = 2;
const VERIFY_DELAY_MS = 140;
const RETRY_DELAY_MS = 240;

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The restore is invisible by nature — it either changes what is in front or does nothing — so it
 * leaves a line per run in a log. `PI_COMPUTER_USE_FOCUS_LOG=0` silences it; any other value is the
 * path to append to.
 */
function defaultLogPath(): string {
	if (process.platform === "win32") {
		const base = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
		return join(base, "roam-computer-use", "focus-restore.log");
	}
	if (process.platform === "linux") {
		const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
		return join(base, "roam-computer-use", "focus-restore.log");
	}
	return join(homedir(), "Library", "Caches", "roam-computer-use", "focus-restore.log");
}

const FOCUS_LOG_PATH = defaultLogPath();

/** Append one line to the restore log; the platform layer reports how the host app was found. */
export function focusRestoreLog(message: string): void {
	log(message);
}

function log(message: string): void {
	const setting = process.env.PI_COMPUTER_USE_FOCUS_LOG;
	if (setting === "0") return;
	const path = setting && setting !== "1" ? setting : FOCUS_LOG_PATH;
	try {
		mkdirSync(dirname(path), { recursive: true });
		appendFileSync(path, `${new Date().toISOString()} ${message}\n`);
	} catch {
		// Logging is diagnostic: it must never turn into a failed restore.
	}
}

function describe(app: FrontmostApp | FrontFocus | undefined): string {
	if (!app) return "none";
	return `${app.appName ?? "?"}(${app.pid})`;
}

/** The one-line result an operation reports: only what the user can act on. */
export function focusRestoreLine(report: FocusRestoreReport | undefined): string | undefined {
	if (!report) return undefined;
	const appName = report.appName ?? "the app you were in";
	if (report.outcome === "restored") return `${appName} is back in front.`;
	if (report.outcome === "unavailable") {
		return `could not bring ${appName} back — ${report.reason ?? "activation was ignored"}.`;
	}
	return undefined;
}

/**
 * Some apps raise themselves as soon as they receive input — Electron and VS Code-style windows
 * activate themselves when their web content takes focus or a click lands in it. The raise happens
 * inside the app, so nothing outside it can prevent it.
 *
 * Instead of fighting that per action, remember every app the run operated on and put the app the
 * user asked from back in front once the run is finished. That keeps the target app usable during
 * the run (a restore after each step would push it to the back between steps) and still returns the
 * keyboard to the user's own app at the end. When the user has moved to some third app in the
 * meantime, that app is left alone — a run only ever undoes the displacement it caused itself.
 */
export function createFocusRestorePolicy(policy: FocusRestorePolicy): FocusRestore {
	const wait = policy.wait ?? (async (ms: number) => await new Promise<void>((resolve) => setTimeout(resolve, ms)));
	// The apps this run operated on. Cleared at the run end, whichever branch the restore takes.
	let operated = new Set<number>();

	const noteTarget = (target: { pid: number; appName?: string }): void => {
		const pid = target.pid;
		if (!Number.isFinite(pid) || pid <= 0) return;
		operated.add(pid);
		log(`touched app ${describe({ pid, appName: target.appName })} — run has touched [${[...operated].join(", ")}]`);
	};

	const finishRun = async (signal?: AbortSignal): Promise<FocusRestoreReport | undefined> => {
		const targets = operated;
		operated = new Set();
		// A run that operated no app displaced nothing: restoring would only cost a helper round trip and
		// could report a failure for a run that never left the background.
		if (!targets.size) {
			log("run end — no app was touched, nothing to restore");
			return undefined;
		}
		log(`run end — touched [${[...targets].join(", ")}]`);
		if (!policy.enabled()) {
			log("run end — restore_focus disabled");
			return { outcome: "disabled", attempts: 0 };
		}

		let host: FrontFocus | undefined;
		try {
			host = await policy.resolveHost(signal);
		} catch (error) {
			log(`run end — host app could not be identified: ${messageOf(error)}`);
			return { outcome: "unavailable", attempts: 0, reason: `the app to bring back could not be identified: ${messageOf(error)}` };
		}
		if (!host) {
			log("run end — no host app running, nothing to restore");
			return undefined;
		}
		log(`host app ${describe(host)}`);
		if (targets.has(host.pid)) {
			log("run end — the run touched the host app itself, nothing to restore");
			return undefined;
		}

		const appName = host.appName;
		let current: FrontmostApp | undefined;
		let attempts = 0;
		let refused: string | undefined;
		for (let attempt = 0; attempt < ACTIVATION_ATTEMPTS; attempt += 1) {
			try {
				current = await policy.readFrontmost(signal);
			} catch (error) {
				log(`frontmost probe failed: ${messageOf(error)}`);
				return { outcome: "unavailable", appName, attempts, reason: `the frontmost probe failed: ${messageOf(error)}` };
			}
			if (current?.pid === host.pid) {
				log(`front app ${describe(current)} is the host — ${attempts === 0 ? "kept" : "restored"} after ${attempts} activation(s)`);
				return {
					outcome: attempts === 0 ? "kept" : "restored",
					appName,
					...(current.appName ? { frontAppName: current.appName } : {}),
					attempts,
				};
			}
			// The user moved somewhere this run never touched: their choice wins over the restore.
			if (!current || !targets.has(current.pid)) {
				log(`front app ${describe(current)} was not touched by this run — left alone`);
				return {
					outcome: "kept",
					appName,
					...(current?.appName ? { frontAppName: current.appName } : {}),
					attempts,
					reason: current?.appName ? `the run did not operate ${current.appName}` : undefined,
				};
			}
			attempts += 1;
			log(`front app ${describe(current)} was touched by this run — activating ${describe(host)}, attempt ${attempts}`);
			try {
				const activated = await policy.activateApp(host);
				log(`activation attempt ${attempts} reported ${activated ? "host in front" : "not in front"}`);
				if (!activated) refused ??= `${appName} refused the activation request`;
			} catch (error) {
				log(`activation attempt ${attempts} failed: ${messageOf(error)}`);
				refused ??= `activating ${appName} failed: ${messageOf(error)}`;
			}
			await wait(attempt === 0 ? VERIFY_DELAY_MS : RETRY_DELAY_MS);
		}

		try {
			current = await policy.readFrontmost(signal);
		} catch {
			// Keep the last observation; the outcome below already reports the failure.
		}
		if (current?.pid === host.pid) {
			log(`restored after ${attempts} activation(s)`);
			return { outcome: "restored", appName, frontAppName: current.appName, attempts };
		}
		const frontAppName = current?.appName;
		log(`could not restore — ${refused ?? (frontAppName ? `${frontAppName} still in front` : "no app in front")}`);
		return {
			outcome: "unavailable",
			appName,
			...(frontAppName ? { frontAppName } : {}),
			attempts,
			reason: refused ?? (frontAppName ? `${frontAppName} is still in front` : "no app claims the front"),
		};
	};

	return { noteTarget, finishRun };
}