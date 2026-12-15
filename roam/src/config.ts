import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface ComputerUseConfig {
	browser_use: boolean;
	headless: boolean;
	/** Bring the app that was frontmost before an operation back to the front once it finishes. */
	restore_focus: boolean;
	cursor_overlay: boolean;
	activity_glow: boolean;
	managed_browser: "helium" | "chrome";
	/** Loopback port used for CDP discovery and for `launch_browser`. */
	cdp_port: number;
}

export interface ComputerUseConfigSource {
	path: string;
	exists: boolean;
	values?: Partial<ComputerUseConfig>;
	unknownKeys?: string[];
	error?: string;
}

export interface LoadedComputerUseConfig {
	config: ComputerUseConfig;
	sources: ComputerUseConfigSource[];
	env: Partial<ComputerUseConfig>;
}

const DEFAULT_CONFIG: ComputerUseConfig = {
	browser_use: true,
	headless: false,
	restore_focus: true,
	cursor_overlay: true,
	activity_glow: false,
	managed_browser: "chrome",
	cdp_port: 9222,
};

let activeConfig: ComputerUseConfig = { ...DEFAULT_CONFIG };
let activeLoadedConfig: LoadedComputerUseConfig = { config: activeConfig, sources: [], env: {} };

function parseBoolean(value: unknown): boolean | undefined {
	if (typeof value === "boolean") return value;
	if (typeof value === "number") return value === 1 ? true : value === 0 ? false : undefined;
	if (typeof value !== "string") return undefined;
	const normalized = value.trim().toLowerCase();
	if (["1", "true", "yes", "on", "enabled"].includes(normalized)) return true;
	if (["0", "false", "no", "off", "disabled"].includes(normalized)) return false;
	return undefined;
}

function parsePort(value: unknown): number | undefined {
	const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
	if (!/^\d+$/.test(text)) return undefined;
	const port = Number(text);
	return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined;
}

function normalizePartial(raw: unknown): Partial<ComputerUseConfig> {
	if (!raw || typeof raw !== "object") return {};
	const source = (raw as any).computer_use && typeof (raw as any).computer_use === "object" ? (raw as any).computer_use : raw;
	const out: Partial<ComputerUseConfig> = {};
	const browserUse = parseBoolean((source as any).browser_use);
	const headless = parseBoolean((source as any).headless);
	const restoreFocus = parseBoolean((source as any).restore_focus);
	const cursorOverlay = parseBoolean((source as any).cursor_overlay);
	const activityGlow = parseBoolean((source as any).activity_glow);
	if (browserUse !== undefined) out.browser_use = browserUse;
	if (headless !== undefined) out.headless = headless;
	if (restoreFocus !== undefined) out.restore_focus = restoreFocus;
	if (cursorOverlay !== undefined) out.cursor_overlay = cursorOverlay;
	if (activityGlow !== undefined) out.activity_glow = activityGlow;
	const managedBrowser = (source as any).managed_browser;
	if (managedBrowser === "helium" || managedBrowser === "chrome") out.managed_browser = managedBrowser;
	const cdpPort = parsePort((source as any).cdp_port);
	if (cdpPort !== undefined) out.cdp_port = cdpPort;
	return out;
}

/**
 * Options a config file sets that this build does not implement. Nothing else reports them: an
 * option added by a newer release reads as an inert key here, so a loaded build that predates the
 * option would otherwise look enabled while behaving as if the option were absent.
 */
function unknownOptionKeys(raw: unknown): string[] {
	if (!raw || typeof raw !== "object") return [];
	const source = (raw as any).computer_use && typeof (raw as any).computer_use === "object" ? (raw as any).computer_use : raw;
	const known = new Set<string>([...BOOLEAN_CONFIG_KEYS, "managed_browser", "cdp_port"]);
	return Object.keys(source as Record<string, unknown>).filter((key) => !key.startsWith("$") && key !== "computer_use" && !known.has(key));
}

function readConfigFile(filePath: string): ComputerUseConfigSource {
	if (!existsSync(filePath)) return { path: filePath, exists: false };
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf-8"));
		const unknownKeys = unknownOptionKeys(parsed);
		return { path: filePath, exists: true, values: normalizePartial(parsed), ...(unknownKeys.length ? { unknownKeys } : {}) };
	} catch (error) {
		return { path: filePath, exists: true, error: error instanceof Error ? error.message : String(error) };
	}
}

function readEnv(): Partial<ComputerUseConfig> {
	const out: Partial<ComputerUseConfig> = {};
	const browserUse = parseBoolean(process.env.PI_COMPUTER_USE_BROWSER_USE);
	const headless = parseBoolean(process.env.PI_COMPUTER_USE_HEADLESS);
	const restoreFocus = parseBoolean(process.env.PI_COMPUTER_USE_RESTORE_FOCUS);
	const cursorOverlay = parseBoolean(process.env.PI_COMPUTER_USE_CURSOR_OVERLAY);
	const activityGlow = parseBoolean(process.env.PI_COMPUTER_USE_ACTIVITY_GLOW);
	if (browserUse !== undefined) out.browser_use = browserUse;
	if (headless !== undefined) out.headless = headless;
	if (restoreFocus !== undefined) out.restore_focus = restoreFocus;
	if (cursorOverlay !== undefined) out.cursor_overlay = cursorOverlay;
	if (activityGlow !== undefined) out.activity_glow = activityGlow;
	const managedBrowser = process.env.PI_COMPUTER_USE_MANAGED_BROWSER;
	if (managedBrowser === "helium" || managedBrowser === "chrome") out.managed_browser = managedBrowser;
	const cdpPort = parsePort(process.env.PI_COMPUTER_USE_CDP_PORT);
	if (cdpPort !== undefined) out.cdp_port = cdpPort;
	return out;
}

export function loadComputerUseConfig(cwd: string): LoadedComputerUseConfig {
	const sources = [
		readConfigFile(path.join(getAgentDir(), "extensions", "pi-computer-use.json")),
		readConfigFile(path.join(cwd, ".pi", "computer-use.json")),
	];
	const env = readEnv();
	const config = { ...DEFAULT_CONFIG };
	for (const source of sources) {
		if (source.values) Object.assign(config, source.values);
	}
	Object.assign(config, env);
	activeConfig = config;
	activeLoadedConfig = { config, sources, env };
	return activeLoadedConfig;
}

export function getComputerUseConfig(): ComputerUseConfig {
	return activeConfig;
}

export function getLoadedComputerUseConfig(): LoadedComputerUseConfig {
	return activeLoadedConfig;
}

export function isHeadlessMode(): boolean {
	return activeConfig.headless;
}

export function isBrowserUseEnabled(): boolean {
	return activeConfig.browser_use;
}

export function isFocusRestoreEnabled(): boolean {
	return activeConfig.restore_focus;
}

export const BOOLEAN_CONFIG_KEYS = ["browser_use", "headless", "restore_focus", "cursor_overlay", "activity_glow"] as const;

export type BooleanConfigKey = (typeof BOOLEAN_CONFIG_KEYS)[number];
export type ConfigKey = BooleanConfigKey | "managed_browser" | "cdp_port";

export type ConfigValue = boolean | string | number;

/** Every option `/computer-use <option> <value>` accepts, for usage and error text. */
export const CONFIG_KEYS: readonly ConfigKey[] = [...BOOLEAN_CONFIG_KEYS, "managed_browser", "cdp_port"];

export type ConfigAssignment = { key: ConfigKey; value: ConfigValue } | { error: string };

export function projectConfigPath(cwd: string): string {
	return path.join(cwd, ".pi", "computer-use.json");
}

/** One `/computer-use <option> <value>` argument, or `null` when nothing was passed. */
export function parseConfigAssignment(args: string): ConfigAssignment | null {
	const tokens = args.trim().split(/\s+/).filter(Boolean);
	const [key, rawValue, extra] = tokens;
	if (!key) return null;
	if (!rawValue || extra) return { error: "Usage: /computer-use <option> <value>" };
	if (key === "managed_browser") {
		const value = rawValue.toLowerCase();
		if (value !== "chrome" && value !== "helium") return { error: "managed_browser must be chrome or helium." };
		return { key, value };
	}
	if (key === "cdp_port") {
		const port = parsePort(rawValue);
		if (port === undefined) return { error: "cdp_port must be a TCP port between 1 and 65535." };
		return { key, value: port };
	}
	if (!(BOOLEAN_CONFIG_KEYS as readonly string[]).includes(key)) {
		return { error: `Unknown option \`${key}\`. Options: ${CONFIG_KEYS.join(", ")}.` };
	}
	const value = parseBoolean(rawValue);
	if (value === undefined) return { error: `${key} must be on or off.` };
	return { key: key as BooleanConfigKey, value };
}

/**
 * Persists one option in the project config, merging into whatever the file already holds.
 * Returns the file that was written.
 */
export function writeProjectConfigValue(cwd: string, key: ConfigKey, value: ConfigValue): string {
	const file = projectConfigPath(cwd);
	let existing: Record<string, unknown> = {};
	if (existsSync(file)) {
		const raw = readFileSync(file, "utf-8");
		const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${file} must contain a JSON object.`);
		existing = parsed as Record<string, unknown>;
	}
	const wrapped = existing.computer_use && typeof existing.computer_use === "object" && !Array.isArray(existing.computer_use);
	const next = wrapped
		? { ...existing, computer_use: { ...(existing.computer_use as Record<string, unknown>), [key]: value } }
		: { ...existing, [key]: value };
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
	return file;
}

/*
PI_DOCS_REFERENCE_BEGIN reference/configuration

Configuration controls browser access, browser automation ports, strict accessibility execution, focus restoration, the macOS agent cursor, and the macOS activity glow.

## Files

Global config:

```text
~/.pi/agent/extensions/pi-computer-use.json
```

Project config:

```text
.pi/computer-use.json
```

Project config overrides global config. Environment variables override both.

Example:

```json
{
  "browser_use": true,
  "managed_browser": "chrome",
  "cdp_port": 9222,
  "headless": false,
  "restore_focus": true,
  "cursor_overlay": true,
  "activity_glow": true
}
```

Run `/computer-use` in Pi to show the active config and its source. Run `/computer-use <option> <value>` (for example `/computer-use restore_focus off`) to write that option into the project config.

An option file key this build doesn't implement is reported instead of being silently ignored: `/computer-use` lists it under `Sources`, and Pi warns at session start. That happens when a newer release is installed on disk while an older build is still loaded, and the fix is to restart Pi.

## Options

### `browser_use`

Default: `{{config-default:browser_use}}`

When `false`, the extension refuses known browser windows. This is useful for projects that should not control browsers.

Known browser families include Safari, Chrome and Chromium-family browsers, Firefox, Arc, Brave, Edge, Vivaldi, and Helium.

### `managed_browser`

Default: `{{config-default:managed_browser}}`

Selects `"helium"` or `"chrome"` for `launch_browser`. The debugging port comes from [`cdp_port`](#cdp_port).

### `cdp_port`

Default: `{{config-default:cdp_port}}`

The loopback port used for Chrome DevTools Protocol discovery and for `launch_browser`, which reuses a browser already listening there instead of starting a second one. `launch_browser` reuses the endpoint when it answers DevTools on that port, launches a managed browser on it when nothing is listening, and falls back to a temporary port only when another program holds it. Set it when `9222` is taken by something else, or to attach a session to a browser started with a different `--remote-debugging-port`.

### `headless`

Default: `{{config-default:headless}}`

When `true`, actions must remain in the background. Raw pointer events, raw keyboard events, foreground focus fallback, cursor takeover, the agent cursor overlay, and the activity glow are blocked. On macOS, actions that would need synthesized pointer or keyboard input, including every `typeText` and `keypress`, fail with `foreground_required` ([macOS reference](./platforms/macos/actions.mdx#headless-policy)). When `false` (the default), Pi prefers verified semantic activation when it is credible, preserves the focus established by editable clicks for dependent keyboard input, and may retry keyboard input in the foreground when a background attempt conclusively produced no value change. Ambiguous pointer actions are never replayed blindly.

### `restore_focus`

Default: `{{config-default:restore_focus}}`

When `true`, an operation that makes the target app raise itself to the front puts the app you asked from — the application that contains the session, whichever client hosts it — back in front once the operations finish.

Some apps raise themselves as soon as they receive input, and the raise happens inside the app, so nothing outside it can prevent it. Electron and VS Code-style apps are the common case: a posted click or a focus change inside the web content activates the app. Instead of fighting it step by step, Roam records which apps a run operates on and re-activates the app the user asked from when that run ends, so multi-step work stays usable while it happens and the keyboard comes back to you afterwards.

- The restore happens once, at the end of the run — not after every action, which would push the target app to the back between steps.
- The restore only runs when the run actually operated on another app, so a session that never left the background activates nothing.
- The app the user moved to is left alone: when the frontmost app is one this run never touched, the user's own choice wins over the restore.
- The activation request is verified by reading the frontmost app again, and retried once when the window server ignored it. The restore reports `Focus: <app> is back in front.` when it worked and `Focus: could not bring <app> back — <reason>.` when it did not, so a restore that silently does nothing is never mistaken for one that was not asked for.
- Failures to identify or re-activate the app never fail the operations; the actions report as usual and the focus result is reported separately.
- The app is detected from the process ancestry instead of being assumed: a desktop client embedding the agent resolves to the application that contains it, and a command-line client (`roam` in Terminal.app, iTerm2, Ghostty, Windows Terminal, cmd.exe or PowerShell) resolves to the window that hosts it. macOS walks `NSRunningApplication` ancestry up to the outermost application bundle; Windows walks the ToolHelp process snapshot and takes the outermost ancestor that owns a top-level window, restoring it first if it was minimized.
- Every run's detection is logged so the choice can be inspected: `~/Library/Caches/roam-computer-use/focus-restore.log` on macOS, `%LOCALAPPDATA%\roam-computer-use\focus-restore.log` on Windows, `~/.cache/roam-computer-use/focus-restore.log` on Linux. Set `PI_COMPUTER_USE_FOCUS_LOG=0` to silence the log, or to a path to write it somewhere else. A helper that predates the probe reports no host, and the run finishes without a restore instead of failing.

Set it to `false` when the target app should stay in front after each operation, for example while you watch the agent work in that app.

### `cursor_overlay`

Default: `{{config-default:cursor_overlay}}`

When `true`, macOS pointer actions enqueue a click-through agent cursor animation to the native grounded point during non-headless background delivery. Foreground actions that control the physical cursor don't display the overlay. The overlay doesn't move the system pointer, accept input, or delay the action. Set it to `false` for invisible automation. `headless: true` always suppresses it regardless of this setting ([macOS reference](./platforms/macos/actions.mdx#agent-cursor-overlay)).

### `activity_glow`

Default: `{{config-default:activity_glow}}`

When `true`, macOS displays a click-through pulsing border on every screen while a Pi agent is using one of the extension's tools. The border stays visible until the agent run ends. Each Pi session owns its indicator state, so one session cannot hide another session's active indicator. The helper removes a session's state if its connection closes unexpectedly.

The activity glow appears in user screen recordings, but never in the agent's own observations: helper captures always target a single window, so screen-edge overlays are not included. The glow is excluded from accessibility discovery. Other platforms ignore this setting, and `headless: true` always suppresses it ([macOS reference](./platforms/macos/implementation.mdx#activity-glow)).

## Environment variables

```bash
PI_COMPUTER_USE_BROWSER_USE=0
PI_COMPUTER_USE_BROWSER_USE=1
PI_COMPUTER_USE_MANAGED_BROWSER=helium
PI_COMPUTER_USE_MANAGED_BROWSER=chrome
PI_COMPUTER_USE_CHROME_EXECUTABLE=/absolute/path/to/chrome
PI_COMPUTER_USE_HELIUM_EXECUTABLE=/absolute/path/to/helium
PI_COMPUTER_USE_HEADLESS=0
PI_COMPUTER_USE_HEADLESS=1
PI_COMPUTER_USE_RESTORE_FOCUS=0
PI_COMPUTER_USE_RESTORE_FOCUS=1
PI_COMPUTER_USE_CURSOR_OVERLAY=0
PI_COMPUTER_USE_CURSOR_OVERLAY=1
PI_COMPUTER_USE_ACTIVITY_GLOW=0
PI_COMPUTER_USE_ACTIVITY_GLOW=1
PI_COMPUTER_USE_DELIVERY_POLICY=default
PI_COMPUTER_USE_DELIVERY_POLICY=foreground
PI_COMPUTER_USE_CDP_PORT=9222
```

`PI_COMPUTER_USE_CDP_PORT` overrides `cdp_port` for one session.

`PI_COMPUTER_USE_HEADLESS=1` prohibits foreground fallback. `PI_COMPUTER_USE_RESTORE_FOCUS=0` stops Roam from re-activating the app that was in front before each operation. `PI_COMPUTER_USE_DELIVERY_POLICY` is a debugging input; normal policy belongs in configuration rather than individual model calls.

`launch_browser` searches common platform install locations and `PATH`. Use `PI_COMPUTER_USE_CHROME_EXECUTABLE` or `PI_COMPUTER_USE_HELIUM_EXECUTABLE` for an AppImage, portable install, or any non-standard location. An explicit override is authoritative and must name an executable file.

## CDP browser support

`PI_COMPUTER_USE_CDP_PORT` points CDP discovery at a loopback port and defaults to `cdp_port` (`9222`). Launch the browser with `--remote-debugging-port=<port>` (plus the matching `PI_COMPUTER_USE_CDP_PORT` when it differs from `cdp_port`) to attach to a browser you started yourself.

Use a dedicated, non-default profile with `--user-data-dir=<directory>`. Chrome 136 and later ignore remote-debugging switches for the default data directory as a security measure. `launch_browser` already creates a temporary, separate CDP profile when it starts a browser itself.

When CDP is active, discovered pages participate in the same root and state system as desktop UI. `launch_browser` attaches to a browser already listening on the port, otherwise starts one and configures CDP automatically, and either way returns an observed page state. `navigate_browser` and `evaluate_browser` accept only CDP browser-page states; native browser windows continue to use the normal desktop observe/act tools.

Discovery always has a port now, so CDP support is active by default on `cdp_port`; it simply finds no pages while nothing listens there.
PI_DOCS_REFERENCE_END
*/
