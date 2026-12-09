#!/usr/bin/env node
// Registration gate: an installed copy of this package must expose the
// `/computer-use` command and every computer-use tool to the host.
//
// The extension entry is loaded exactly the way Pi/Roam load it — through its
// default export with a hook-collecting API — so a registration regression
// (dropped tool, renamed command, throwing handler) fails here instead of
// surfacing as a missing slash command after install.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import computerUseExtension from "../extensions/computer-use.ts";

const root = path.resolve(new URL("..", import.meta.url).pathname);
const entrySource = fs.readFileSync(path.join(root, "extensions/computer-use.ts"), "utf8");
const seamSource = fs.readFileSync(path.join(root, "src/extension/index.ts"), "utf8");
const compactionSource = fs.readFileSync(path.join(root, "roam/compaction.ts"), "utf8");

const EXPECTED_TOOLS = [
	"find_roots",
	"observe_ui",
	"search_ui",
	"expand_ui",
	"inspect_ui",
	"act_ui",
	"read_text",
	"wait_for",
	"launch_browser",
	"navigate_browser",
	"evaluate_browser",
];

function loadExtension() {
	const tools = [];
	const commands = new Map();
	const hooks = new Map();
	const api = {
		registerTool: (tool) => tools.push(tool),
		registerCommand: (name, definition) => commands.set(name, definition),
		on: (event, handler) => hooks.set(event, handler),
	};
	computerUseExtension(api);
	return { tools, commands, hooks };
}

async function main() {
	const { tools, commands } = loadExtension();

	const command = commands.get("computer-use");
	assert(command, 'extension does not register the "computer-use" command');
	assert.equal(typeof command.handler, "function", "/computer-use command has no handler");
	assert.equal(typeof command.description, "string", "/computer-use command has no description");
	assert(command.description.trim().length > 0, "/computer-use command description is empty");

	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cu-command-"));
	const notices = [];
	await command.handler("", {
		cwd,
		ui: {
			notify: (message, level) => notices.push({ message: String(message), level }),
		},
	});
	fs.rmSync(cwd, { recursive: true, force: true });
	assert.equal(notices.length, 1, "/computer-use command does not notify");
	assert(/configuration/i.test(notices[0].message), "/computer-use command does not report configuration");
	assert(/Sources:/.test(notices[0].message), "/computer-use command does not report configuration sources");

	const names = tools.map((tool) => tool.name);
	for (const expected of EXPECTED_TOOLS) {
		assert(names.includes(expected), `extension does not register the ${expected} tool`);
	}
	assert.equal(new Set(names).size, names.length, "duplicate tool registration");
	for (const tool of tools) {
		assert.equal(typeof tool.execute, "function", `${tool.name} has no execute function`);
		assert(tool.parameters, `${tool.name} has no parameter schema`);
		assert.equal(typeof tool.label, "string", `${tool.name} has no label`);
	}

	// Tools and the command come from the roam-sdk seam, never a direct SDK import.
	assert(
		/from\s*"\.\.\/src\/extension\/index\.ts"/.test(entrySource),
		"extension entry does not import the SDK through src/extension/index.ts",
	);
	assert(
		!/from\s*"@earendil-works\/pi-coding-agent"/.test(entrySource),
		"extension entry imports @earendil-works/pi-coding-agent directly instead of the seam",
	);
	assert(
		!/from\s*"@roam-agent\/roam-sdk"/.test(entrySource),
		"extension entry imports @roam-agent/roam-sdk directly instead of the seam",
	);
	assert(
		/export\s+\*\s+from\s+"@roam-agent\/roam-sdk"/.test(seamSource),
		"src/extension/index.ts no longer re-exports @roam-agent/roam-sdk",
	);

	assert(
		/installCompactionPruning\(pi, pruneStatesForCompaction\)/.test(entrySource),
		"extension no longer prunes saved states after a compaction",
	);
	assert(
		/pi\.on\("session_compact"/.test(compactionSource) && /pruneStates\(\)/.test(compactionSource),
		"roam/compaction.ts no longer prunes saved states after a compaction",
	);

	console.log(`PASS extension registration (/computer-use + ${tools.length} tools via roam-sdk)`);
}

main().catch((error) => {
	console.error(`FAIL extension registration: ${error.message}`);
	process.exitCode = 1;
});