// Public extension surface. Registers the computer-use tools and the
// `/computer-use` configuration command through `src/extension/index.ts`, the
// roam-sdk seam, so an installed copy loads under Roam's resolver instead of a
// direct `@earendil-works/pi-coding-agent` peer import. `npm run test:registration`
// loads this file the way the host does and fails when either registration or
// the seam import regresses.
import { defineTool, type ExtensionAPI } from "../src/extension/index.ts";
import { Type } from "typebox";
import {
	ensureComputerUseSetup,
	executeAct,
	executeEvaluateBrowser,
	executeExpandUi,
	executeInspectUi,
	executeLaunchBrowser,
	executeFind,
	executeNavigateBrowser,
	executeObserve,
	executeReadText,
	executeSearchUi,
	executeWaitFor,
	finishDesktopFocusRestore,
	pruneStatesForCompaction,
	reconstructStateFromBranch,
	setComputerUseActivity,
	shutdownComputerUseSession,
} from "../src/bridge.ts";
import {
	CONFIG_KEYS,
	getComputerUseConfig,
	getLoadedComputerUseConfig,
	loadComputerUseConfig,
	parseConfigAssignment,
	writeProjectConfigValue,
} from "../roam/src/config.ts";
// Fork overlay: user-facing product name, so the palette and status never say upstream's name.
import { ROAM_APP_NAME } from "../roam/index.ts";
import { focusRestoreLine } from "../roam/src/focus-restore.ts";
import { installCompactionPruning } from "../roam/compaction.ts";

const stateId = Type.String({ description: "Required state id owning every @e ref used by this operation" });
const point = { x: Type.Number(), y: Type.Number() };
const mouseButton = Type.Optional(Type.Union([Type.Literal("left"), Type.Literal("right"), Type.Literal("middle")]));
const clickByRef = Type.Object({ action: Type.Literal("click"), ref: Type.String(), button: mouseButton, clickCount: Type.Optional(Type.Number({ minimum: 1, maximum: 3 })) });
const clickByPoint = Type.Object({ action: Type.Literal("click"), ...point, button: mouseButton, clickCount: Type.Optional(Type.Number({ minimum: 1, maximum: 3 })) });
const uiAction = Type.Union([
	Type.Object({ action: Type.Literal("press"), ref: Type.String({ description: "Actionable outline ref" }) }),
	clickByRef,
	clickByPoint,
	Type.Object({ action: Type.Literal("setText"), ref: Type.String({ description: "Editable outline ref" }), text: Type.String() }),
	Type.Object({ action: Type.Literal("typeText"), ref: Type.Optional(Type.String({ description: "Omit after a click to type into the focus established by that click" })), text: Type.String() }),
	Type.Object({ action: Type.Literal("keypress"), ref: Type.Optional(Type.String({ description: "Omit to send keys to the focused control" })), keys: Type.Array(Type.String(), { minItems: 1 }) }),
	Type.Object({ action: Type.Literal("scroll"), ref: Type.Optional(Type.String()), scrollX: Type.Optional(Type.Number()), scrollY: Type.Optional(Type.Number()) }),
	Type.Object({ action: Type.Literal("drag"), path: Type.Array(Type.Object(point), { minItems: 2 }) }),
	Type.Object({ action: Type.Literal("moveMouse"), ...point }),
]);

const conditionProperties = {
	ref: Type.Optional(Type.String({ description: "Specific @e ref to test", maxLength: 128 })),
	scopeRef: Type.Optional(Type.String({ description: "Restrict matching to this @e subtree", maxLength: 128 })),
	text: Type.Optional(Type.String({ description: "Text that must match", maxLength: 512 })),
	role: Type.Optional(Type.String({ description: "Exact normalized role", maxLength: 128 })),
	value: Type.Optional(Type.String({ description: "Exact normalized value; normally pair with ref" })),
	until: Type.Optional(Type.Union([Type.Literal("present"), Type.Literal("absent")], { description: "Desired condition, default present" })),
	timeoutMs: Type.Optional(Type.Number({ description: "Maximum wait, default 10000ms", minimum: 100, maximum: 60000 })),
};

const findTool = defineTool({
	name: "find_roots",
	label: "Find Roots",
	description: "Find a bounded, ranked set of controllable UI roots with refs, geometry, and focus state.",
	promptSnippet: "Find a target root before observe_ui when needed.",
	parameters: Type.Object({
		text: Type.Optional(Type.String({ description: "Ranked app or title text", maxLength: 256 })),
		app: Type.Optional(Type.String({ description: "Exact normalized app name", maxLength: 256 })),
		bundleId: Type.Optional(Type.String({ description: "Exact bundle id" })),
		pid: Type.Optional(Type.Integer({ minimum: 1, description: "Exact positive process id" })),
		kind: Type.Optional(Type.Union([Type.Literal("window"), Type.Literal("menu"), Type.Literal("sheet"), Type.Literal("popover"), Type.Literal("dialog"), Type.Literal("browser_page")], { description: "Exact root kind" })),
	}),
	execute: executeFind,
});

const observeTool = defineTool({
	name: "observe_ui",
	label: "Observe UI",
	description: "Capture the current/frontmost root or one exact @r root and return a compact list of actionable @e controls plus stateId.",
	promptSnippet: "Primary UI observation tool. Follow with search_ui, expand_ui, inspect_ui, or act_ui.",
	promptGuidelines: [
		"Use mode=semantic to skip OCR and images, visual to force them, and fused for automatic selection.",
		"Use @e outline refs from observe_ui/search_ui for act_ui; pictureOnly refs are coordinate-only and blocked by UI-tree-only policy.",
		"Use search_ui for unlisted controls; expand_ui on the root ref or detail=outline for structure.",
	],
	parameters: Type.Object({
		root: Type.Optional(Type.String({ description: "Exact @r ref issued by find_roots" })),
		mode: Type.Optional(Type.Union([Type.Literal("semantic"), Type.Literal("visual"), Type.Literal("fused")], { description: "Observation mode, default fused" })),
		detail: Type.Optional(Type.Union([Type.Literal("compact"), Type.Literal("outline")], { description: "compact (default) lists actionable refs; outline returns the folded tree" })),
	}),
	execute: executeObserve,
});

const searchUiTool = defineTool({
	name: "search_ui",
	label: "Search UI",
	description: "Return a bounded, deterministically ranked search of the cached outline. At least one predicate is required.",
	promptSnippet: "Find targets not shown in the compact observe_ui output; refine broad searches instead of paging matches.",
	parameters: Type.Object({
		text: Type.Optional(Type.String({ description: "Human-readable text or label", maxLength: 256 })),
		role: Type.Optional(Type.String({ description: "Exact normalized role, e.g. button", maxLength: 128 })),
		capability: Type.Optional(Type.String({ description: "Exact capability, e.g. press", maxLength: 128 })),
		stateId,
	}),
	execute: executeSearchUi,
});

const expandUiTool = defineTool({
	name: "expand_ui",
	label: "Expand UI",
	description: "Unfold bounded local outline context for one @e ref; use the root ref for full structure.",
	promptSnippet: "Expand a specific ref instead of dumping unrelated UI.",
	parameters: Type.Object({ ref: Type.String(), depth: Type.Optional(Type.Number({ minimum: 1, maximum: 8, description: "Subtree depth, default 3" })), stateId }),
	execute: executeExpandUi,
});

const inspectUiTool = defineTool({
	name: "inspect_ui",
	label: "Inspect UI",
	description: "Inspect one exact outline ref with fields, geometry, capabilities, and annotations.",
	promptSnippet: "Use when a target's evidence or provenance matters.",
	parameters: Type.Object({ ref: Type.String(), stateId }),
	execute: executeInspectUi,
});

const actTool = defineTool({
	name: "act_ui",
	label: "Act",
	description: "Perform one or more precisely targeted checked actions and return the successor state.",
	promptSnippet: "Pass dependent click/type steps together and use expect for observable completion.",
	promptGuidelines: ["After clicking an editable region, omit ref from typeText/keypress so input follows the established focus."],
	parameters: Type.Object({ stateId, expect: Type.Optional(Type.Object(conditionProperties)), actions: Type.Array(uiAction, { minItems: 1, maxItems: 20 }) }),
	execute: executeAct,
});

const readTextTool = defineTool({
	name: "read_text",
	label: "Read Text",
	description: "Read a fixed-size page from an @e UI ref or immutable @o truncated-output ref.",
	promptSnippet: "Use @e with its stateId; @o continuation refs don't need stateId.",
	parameters: Type.Object({ ref: Type.String(), offset: Type.Optional(Type.Number({ minimum: 0 })), stateId: Type.Optional(stateId) }),
	execute: executeReadText,
});

const waitForTool = defineTool({
	name: "wait_for",
	label: "Wait For",
	description: "Wait for one scoped UI condition and return the successor state.",
	promptSnippet: "Use after asynchronous UI changes instead of polling observe_ui.",
	parameters: Type.Object({ ...conditionProperties, stateId }),
	execute: executeWaitFor,
});

const launchBrowserTool = defineTool({
	name: "launch_browser",
	label: "Launch Browser Context",
	description:
		"Launch the configured Pi-managed CDP browser and return an observed browser-page state. Attaches to a browser already serving DevTools on the configured `cdp_port` instead of starting a second one.",
	promptSnippet: "Use for browser work that needs a managed CDP context.",
	promptGuidelines: ["Prefer curl through bash when the page is directly fetchable."],
	parameters: Type.Object({ url: Type.Optional(Type.String({ maxLength: 8192 })) }),
	execute: executeLaunchBrowser,
});

const navigateBrowserTool = defineTool({
	name: "navigate_browser",
	label: "Navigate Browser",
	description: "Navigate an observed CDP browser-page state to an HTTP(S) URL.",
	promptSnippet: "Native browser windows use act_ui; this tool is CDP-only.",
	parameters: Type.Object({ url: Type.String({ maxLength: 8192 }), stateId }),
	execute: executeNavigateBrowser,
});

const evaluateBrowserTool = defineTool({
	name: "evaluate_browser",
	label: "Evaluate Browser",
	description: "Evaluate targeted JavaScript in a CDP browser-page state; returned output is strictly bounded.",
	promptSnippet: "Prefer observe/search/read; return selected fields, aggregates, or bounded slices.",
	parameters: Type.Object({ stateId, expression: Type.String({ maxLength: 65_536 }) }),
	execute: executeEvaluateBrowser,
});

const COMPUTER_USE_TOOLS = [findTool, observeTool, searchUiTool, expandUiTool, inspectUiTool, actTool, readTextTool, waitForTool, launchBrowserTool, navigateBrowserTool, evaluateBrowserTool];
const COMPUTER_USE_TOOL_NAMES = new Set(COMPUTER_USE_TOOLS.map((tool) => tool.name));

export const COMPUTER_USE_COMMAND_NAME = "computer-use";

const CONFIG_USAGE = `Usage: /${COMPUTER_USE_COMMAND_NAME} <option> <value>\nOptions: ${CONFIG_KEYS.join(", ")}`;

function formatConfigStatus(): string {
	const loaded = getLoadedComputerUseConfig();
	const ignored = loaded.sources.filter((source) => source.unknownKeys?.length);
	return [
		`${ROAM_APP_NAME} configuration`,
		`browser_use: ${loaded.config.browser_use ? "enabled" : "disabled"}`,
		`managed_browser: ${loaded.config.managed_browser}`,
		`cdp_port: ${loaded.config.cdp_port}` + (process.env.PI_COMPUTER_USE_CDP_PORT ? " (from PI_COMPUTER_USE_CDP_PORT)" : ""),
		`headless: ${loaded.config.headless ? "enabled" : "disabled"}`,
		`restore_focus: ${loaded.config.restore_focus ? "enabled" : "disabled"}`,
		`cursor_overlay: ${loaded.config.cursor_overlay ? "enabled" : "disabled"}`,
		`activity_glow: ${loaded.config.activity_glow ? "enabled" : "disabled"}`,
		"",
		"Sources:",
		...loaded.sources.map((source) => `- ${source.path}: ${source.error ? `error: ${source.error}` : source.exists ? "loaded" : "not found"}`),
		...ignored.map((source) => `- ${source.path}: ignored unknown option(s) ${source.unknownKeys!.join(", ")}`),
		`- env overrides: ${Object.keys(loaded.env).join(", ") || "none"}`,
		...ignoredWarning(ignored),
		"",
		CONFIG_USAGE,
	].join("\n");
}

function ignoredWarning(sources: Array<{ path: string; unknownKeys?: string[] }>): string[] {
	if (!sources.length) return [];
	const keys = [...new Set(sources.flatMap((source) => source.unknownKeys ?? []))];
	return [
		"",
		`This build does not implement ${keys.length === 1 ? "option" : "options"} ${keys.join(", ")}, so ${keys.length === 1 ? "it has" : "they have"} no effect. A newer ${ROAM_APP_NAME} is probably installed on disk; restart Pi to load it.`,
	];
}

export default function computerUseExtension(pi: ExtensionAPI): void {
	let activityGlowActive = false;
	// The session's UI hook, kept so the end-of-run focus restore can say what happened.
	let notifyFocus: ((text: string, level?: "info" | "warning") => void) | undefined;

	for (const tool of COMPUTER_USE_TOOLS) pi.registerTool(tool);

	pi.registerCommand(COMPUTER_USE_COMMAND_NAME, {
		description: `Show or change ${ROAM_APP_NAME} configuration`,
		handler: async (args, ctx) => {
			const assignment = parseConfigAssignment(args);
			if (!assignment) {
				loadComputerUseConfig(ctx.cwd);
				ctx.ui.notify(formatConfigStatus(), "info");
				return;
			}
			if ("error" in assignment) {
				ctx.ui.notify(`${assignment.error}\n${CONFIG_USAGE}`, "warning");
				return;
			}
			let file: string;
			try {
				file = writeProjectConfigValue(ctx.cwd, assignment.key, assignment.value);
			} catch (error) {
				ctx.ui.notify(`${assignment.key} was not written: ${error instanceof Error ? error.message : String(error)}`, "warning");
				return;
			}
			const loaded = loadComputerUseConfig(ctx.cwd);
			const shown = typeof assignment.value === "string" ? assignment.value : assignment.value ? "enabled" : "disabled";
			const overridden = Object.hasOwn(loaded.env, assignment.key);
			const envNote = overridden ? `\nPI_COMPUTER_USE_${assignment.key.toUpperCase()} overrides the file for this session.` : "";
			ctx.ui.notify(`${assignment.key}: ${shown} in ${file}${envNote}\n\n${formatConfigStatus()}`, overridden ? "warning" : "info");
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		const loaded = loadComputerUseConfig(ctx.cwd);
		reconstructStateFromBranch(ctx);
		if (ctx.hasUI) notifyFocus = (text, level) => ctx.ui.notify(text, level);
		if (!ctx.hasUI) return;
		const ignored = loaded.sources.filter((source) => source.unknownKeys?.length);
		if (ignored.length) ctx.ui.notify(ignoredWarning(ignored).filter(Boolean).join("\n"), "warning");
		try { await ensureComputerUseSetup(ctx); } catch (error) { ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning"); }
	});

	pi.on("tool_execution_start", async (event) => {
		const config = getComputerUseConfig();
		if (process.platform !== "darwin" || config.headless || !config.activity_glow || !COMPUTER_USE_TOOL_NAMES.has(event.toolName)) return;
		activityGlowActive = true;
		try { await setComputerUseActivity(true); } catch {}
	});

	pi.on("agent_end", async () => {
		if (activityGlowActive) {
			activityGlowActive = false;
			try { await setComputerUseActivity(false); } catch {}
		}
		// The run is over. An app that raises itself on input cannot be stopped from outside, so the app
		// the user asked from is put back in front here — once, after the last action, not between steps.
		try {
			const line = focusRestoreLine(await finishDesktopFocusRestore());
			if (line) notifyFocus?.(`Focus: ${line}`, "info");
		} catch (error) {
			notifyFocus?.(`Focus: could not bring the app you were in back — ${error instanceof Error ? error.message : String(error)}`, "warning");
		}
	});

	installCompactionPruning(pi, pruneStatesForCompaction);

	pi.on("session_shutdown", async () => {
		activityGlowActive = false;
		try { await setComputerUseActivity(false); } catch {}
		await shutdownComputerUseSession();
	});
}
