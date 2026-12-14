// CDP port policy checks: the configured default, the config/env precedence, and the three probe
// outcomes `launch_browser` branches on (adopt / launch / fall back to a temporary port).
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DEFAULT_CDP_PORT, ensureCdpPage, probeCdpPort, resolveCdpPort } from "../roam/cdp-port.ts";
import { loadComputerUseConfig, parseConfigAssignment } from "../roam/src/config.ts";

const originalPort = process.env.PI_COMPUTER_USE_CDP_PORT;
function resetEnv() {
	if (originalPort === undefined) delete process.env.PI_COMPUTER_USE_CDP_PORT;
	else process.env.PI_COMPUTER_USE_CDP_PORT = originalPort;
}

function projectDir(config) {
	const dir = mkdtempSync(path.join(tmpdir(), "pi-cdp-port-"));
	if (config) {
		mkdirSync(path.join(dir, ".pi"), { recursive: true });
		writeFileSync(path.join(dir, ".pi", "computer-use.json"), JSON.stringify(config));
	}
	return dir;
}

// The shipped default is the well-known port, not a random allocation.
assert.equal(DEFAULT_CDP_PORT, 9222);
delete process.env.PI_COMPUTER_USE_CDP_PORT;
loadComputerUseConfig(projectDir());
assert.equal(resolveCdpPort(), 9222, "unconfigured sessions target 9222");
assert.equal(loadComputerUseConfig(projectDir()).config.cdp_port, 9222);

// A project config file changes the default for every session under it.
loadComputerUseConfig(projectDir({ cdp_port: 9333 }));
assert.equal(resolveCdpPort(), 9333, "cdp_port from the project config wins over the built-in default");

// The environment wins over the config file, which is what launch_browser pins while it runs.
process.env.PI_COMPUTER_USE_CDP_PORT = "9444";
assert.equal(resolveCdpPort(), 9444, "PI_COMPUTER_USE_CDP_PORT wins over cdp_port");
process.env.PI_COMPUTER_USE_CDP_PORT = "not-a-port";
assert.equal(resolveCdpPort(), 9333, "an unparsable PI_COMPUTER_USE_CDP_PORT falls back to cdp_port");
resetEnv();

// Malformed and out-of-range values are dropped instead of reaching a socket.
assert.equal(loadComputerUseConfig(projectDir({ cdp_port: "9216" })).config.cdp_port, 9216);
assert.equal(loadComputerUseConfig(projectDir({ cdp_port: 70_000 })).config.cdp_port, 9222);
assert.equal(loadComputerUseConfig(projectDir({ cdp_port: "http" })).config.cdp_port, 9222);
assert.deepEqual(parseConfigAssignment("cdp_port 9333"), { key: "cdp_port", value: 9333 });
assert.match(String(parseConfigAssignment("cdp_port 0").error), /cdp_port must be a TCP port/);
assert.match(String(parseConfigAssignment("cdp_port abc").error), /cdp_port must be a TCP port/);
assert.match(String(parseConfigAssignment("cdp_prot 9222").error), /Options: .*cdp_port/);

// Probing distinguishes a DevTools endpoint from a free port and from an unrelated listener.
const freePort = await new Promise((resolve) => {
	const server = net.createServer();
	server.listen(0, "127.0.0.1", () => {
		const { port } = server.address();
		server.close(() => resolve(port));
	});
});
assert.equal((await probeCdpPort(freePort)).state, "free", "a closed port is launchable");

const squatter = http.createServer((_request, response) => {
	response.writeHead(404).end("nope");
});
await new Promise((resolve) => squatter.listen(freePort, "127.0.0.1", resolve));
assert.equal((await probeCdpPort(freePort)).state, "blocked", "a non-CDP listener is never adopted");
await new Promise((resolve) => squatter.close(() => resolve()));

let pages = [];
let created = 0;
const devtools = http.createServer((request, response) => {
	const url = request.url ?? "/";
	if (url.startsWith("/json/version")) {
		response.writeHead(200, { "content-type": "application/json" }).end(
			JSON.stringify({ Browser: "Chrome/140.0.7339.81", "Protocol-Version": "1.3" }),
		);
		return;
	}
	if (url.startsWith("/json/list")) {
		response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(pages));
		return;
	}
	if (url.startsWith("/json/new")) {
		if (request.method !== "PUT") {
			response.writeHead(405).end("use PUT");
			return;
		}
		created += 1;
		pages = [{ type: "page", webSocketDebuggerUrl: `ws://127.0.0.1:${freePort}/devtools/page/1` }];
		response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(pages[0]));
		return;
	}
	response.writeHead(404).end("nope");
});
await new Promise((resolve) => devtools.listen(freePort, "127.0.0.1", resolve));
const probe = await probeCdpPort(freePort);
assert.equal(probe.state, "cdp", "a DevTools endpoint is adopted");
assert.equal(probe.browser, "Chrome/140.0.7339.81");

// An adopted endpoint with no tab gets one before it is observed.
assert.equal(await ensureCdpPage(freePort, "about:blank"), true);
assert.equal(created, 1, "an empty endpoint has a page opened for it");
assert.equal(await ensureCdpPage(freePort, "about:blank"), true);
assert.equal(created, 1, "an endpoint that already has a page is left alone");
pages = [];
devtools.close();
assert.equal(await ensureCdpPage(freePort, "about:blank"), false, "an unreachable endpoint reports no page");
await new Promise((resolve) => devtools.close(() => resolve()));

console.log("CDP port checks passed.");