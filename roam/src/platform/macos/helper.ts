import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
// Fork overlay: redirection wiring and helper defect fixing live outside upstream `src/`.
import {
	ROAM_HELPER_APP_EXECUTABLE_PATH,
	ROAM_HELPER_APP_PATH,
	ROAM_HELPER_BUNDLE_ID,
	ROAM_HELPER_SETUP_TIMEOUT_MS,
	ROAM_HELPER_SOCKET_PATH,
	assertNotHostApplication,
	createHelperRepair,
	isExecutable,
	resolveSetupRuntime,
	usingRedirectedHelperSocket,
} from "../../../index.ts";
import { toBoolean, toFiniteNumber, toOptionalString } from "../../../../src/platform/coerce.ts";
import type { PlatformDiagnostics } from "../../../../src/platform/types.ts";

const COMMAND_TIMEOUT_MS = 15_000;

// Backwards-compatible aliases so `src/` consumers keep importing one module.
export const HELPER_BUNDLE_ID = ROAM_HELPER_BUNDLE_ID;
export const HELPER_APP_PATH = ROAM_HELPER_APP_PATH;
export const HELPER_APP_EXECUTABLE_PATH = ROAM_HELPER_APP_EXECUTABLE_PATH;
export const HELPER_SOCKET_PATH = ROAM_HELPER_SOCKET_PATH;
const usingExternalHelperSocket = usingRedirectedHelperSocket;

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const SETUP_HELPER_SCRIPT = path.join(PACKAGE_ROOT, "scripts", "setup-helper.mjs");

export class HelperTransportError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "HelperTransportError";
	}
}

export class HelperCommandError extends Error {
	readonly code?: string;

	constructor(message: string, code?: string) {
		super(message);
		this.name = "HelperCommandError";
		this.code = code;
	}
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw new Error("Operation aborted.");
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	throwIfAborted(signal);
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(resolve, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new Error("Operation aborted."));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	}).finally(() => signal?.throwIfAborted?.());
}

export async function runProcess(
	command: string,
	args: string[],
	timeoutMs: number,
	signal?: AbortSignal,
	env?: NodeJS.ProcessEnv,
): Promise<void> {
	throwIfAborted(signal);

	await new Promise<void>((resolve, reject) => {
		const child = spawn(command, args, {
			stdio: ["ignore", "pipe", "pipe"],
			env,
		});

		let stderr = "";
		let stdout = "";

		const timer = setTimeout(() => {
			child.kill("SIGTERM");
			cleanup();
			reject(new Error(`Command timed out after ${timeoutMs}ms: ${command} ${args.join(" ")}`));
		}, timeoutMs);

		const onAbort = () => {
			child.kill("SIGTERM");
			cleanup();
			reject(new Error("Operation aborted."));
		};

		const cleanup = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
		};

		child.stdout.on("data", (chunk) => {
			stdout += String(chunk);
		});

		child.stderr.on("data", (chunk) => {
			stderr += String(chunk);
		});

		child.on("error", (error) => {
			cleanup();
			reject(error);
		});

		child.on("close", (code) => {
			cleanup();
			if (code === 0) {
				resolve();
				return;
			}
			const output = [stderr.trim(), stdout.trim()].filter(Boolean).join("\n");
			reject(new Error(`Command failed (${code}): ${command} ${args.join(" ")}\n${output}`.trim()));
		});

		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

export class MacosHelperClient {
	private daemonAvailable = false;
	private requestSequence = 0;
	private diagnosticsCache?: PlatformDiagnostics;

	// Fork overlay: install/protocol repair policy lives in `roam/repair.ts`.
	private readonly repair = createHelperRepair({
		reinstall: async (signal) => {
			// Re-enter Electron and Bun standalone hosts as their JavaScript runtimes.
			// `resolveSetupRuntime` keeps that re-entry honest: for a host that is not
			// provably a JS runtime host it uses a PATH runtime or fails closed, because
			// launching the application that embeds Pi would take this session with it.
			const runtime = resolveSetupRuntime();
			await runProcess(runtime.command, [SETUP_HELPER_SCRIPT, "--runtime"], ROAM_HELPER_SETUP_TIMEOUT_MS, signal, {
				...process.env,
				...runtime.env,
			});
			if (!(await isExecutable(ROAM_HELPER_APP_EXECUTABLE_PATH))) {
				throw new Error(`Failed to install pi-computer-use helper app at ${ROAM_HELPER_APP_PATH}.`);
			}
		},
		restart: async (signal) => {
			await this.restart(signal);
		},
		readDiagnostics: async (signal) => {
			return await this.diagnosticsCommand(signal);
		},
		markDaemonUnavailable: () => {
			this.daemonAvailable = false;
		},
	});

	get diagnostics(): PlatformDiagnostics | undefined {
		return this.diagnosticsCache;
	}

	async ensureInstalled(signal?: AbortSignal): Promise<void> {
		await this.repair.ensureInstalled(signal);
	}

	async launchDaemon(signal?: AbortSignal): Promise<void> {
		if (usingExternalHelperSocket) throw new HelperTransportError(`External helper socket is unavailable at ${HELPER_SOCKET_PATH}.`);
		await mkdir(path.dirname(HELPER_SOCKET_PATH), { recursive: true });
		// Open the resolved bundle directly so a legacy system-wide copy with the
		// same bundle id cannot win LaunchServices resolution.
		// Self-protection: never open the app that hosts this process (see `roam/host-guard.ts`).
		assertNotHostApplication(HELPER_APP_PATH, process.execPath);
		await runProcess("open", ["-n", "-g", HELPER_APP_PATH, "--args", "serve", "--socket", HELPER_SOCKET_PATH], COMMAND_TIMEOUT_MS, signal);
	}

	async daemonCommand<T>(cmd: string, args: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
		return await new Promise<T>((resolve, reject) => {
			const id = `req_${++this.requestSequence}`;
			const socket = net.createConnection(HELPER_SOCKET_PATH);
			let buffer = "";
			const timer = setTimeout(() => { socket.destroy(); reject(new HelperTransportError(`Daemon command '${cmd}' timed out after ${timeoutMs}ms.`)); }, timeoutMs);
			const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); };
			const onAbort = () => { socket.destroy(); cleanup(); reject(new Error("Operation aborted.")); };
			signal?.addEventListener("abort", onAbort, { once: true });
			socket.setEncoding("utf8");
			socket.on("connect", () => socket.write(`${JSON.stringify({ id, cmd, ...args })}\n`));
			socket.on("data", (chunk) => {
				buffer += chunk;
				const newline = buffer.indexOf("\n");
				if (newline < 0) return;
				cleanup();
				socket.end();
				try {
					const parsed = JSON.parse(buffer.slice(0, newline));
					if (parsed.ok === true) resolve(parsed.result as T);
					else reject(new HelperCommandError(parsed?.error?.message ?? `Daemon command '${cmd}' failed.`, parsed?.error?.code));
				} catch (error) {
					reject(error);
				}
			});
			socket.on("error", (error) => { cleanup(); reject(new HelperTransportError(error.message)); });
		});
	}

	async ensureDaemon(signal?: AbortSignal): Promise<boolean> {
		if (this.daemonAvailable) return true;
		try {
			await this.daemonCommand("diagnostics", {}, 1_000, signal);
			this.daemonAvailable = true;
			return true;
		} catch {}
		await this.launchDaemon(signal).catch(() => undefined);
		for (let index = 0; index < 30; index += 1) {
			try {
				await this.daemonCommand("diagnostics", {}, 1_000, signal);
				this.daemonAvailable = true;
				return true;
			} catch {
				await sleep(100, signal);
			}
		}
		return false;
	}

	async command<T>(cmd: string, args: Record<string, unknown> = {}, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<T> {
		const timeoutMs = options?.timeoutMs ?? COMMAND_TIMEOUT_MS;
		if (!(await this.ensureDaemon(options?.signal))) {
			throw new HelperTransportError(`pi-computer-use helper app daemon is unavailable at ${HELPER_APP_PATH}.`);
		}
		try {
			return await this.daemonCommand<T>(cmd, args, timeoutMs, options?.signal);
		} catch (error) {
			this.daemonAvailable = false;
			throw error instanceof Error ? error : new Error(String(error));
		}
	}

	async restart(signal?: AbortSignal): Promise<void> {
		await this.command("shutdown", {}, { signal, timeoutMs: 2_000 }).catch(() => undefined);
		this.daemonAvailable = false;
		await sleep(400, signal);
		if (!(await this.ensureDaemon(signal))) {
			throw new Error(`pi-computer-use helper did not come back after restart. Helper app: ${HELPER_APP_PATH}`);
		}
	}

	async diagnosticsCommand(signal?: AbortSignal): Promise<PlatformDiagnostics> {
		const result = await this.command<any>("diagnostics", {}, { signal });
		const diagnostics = {
			protocolVersion: Math.trunc(toFiniteNumber(result?.protocolVersion, 0)),
			architectureVersion: Math.trunc(toFiniteNumber(result?.architectureVersion, 0)),
			invariants: Array.isArray(result?.invariants) ? result.invariants.filter((value: unknown): value is string => typeof value === "string") : [],
			pid: Math.trunc(toFiniteNumber(result?.pid, 0)),
			parentPid: Math.trunc(toFiniteNumber(result?.parentPid, 0)) || undefined,
			parentAppName: toOptionalString(result?.parentAppName),
			parentBundleId: toOptionalString(result?.parentBundleId),
			parentPath: toOptionalString(result?.parentPath),
			executablePath: toOptionalString(result?.executablePath),
			os: toOptionalString(result?.macOS),
			arch: toOptionalString(result?.arch),
			accessibility: toBoolean(result?.accessibility),
			screenRecording: toBoolean(result?.screenRecording),
		};
		this.diagnosticsCache = diagnostics;
		return diagnostics;
	}

	async ensureProtocol(signal?: AbortSignal): Promise<PlatformDiagnostics> {
		// Defect fixing (detect -> relaunch -> reinstall -> re-verify) is owned by the fork overlay.
		return await this.repair.ensureProtocol(signal);
	}
}

export const macosHelper = new MacosHelperClient();

class MacosActivityGlowConnection {
	private socket?: net.Socket;
	private connecting?: Promise<net.Socket>;
	private tail: Promise<void> = Promise.resolve();
	private requestSequence = 0;

	async setActive(active: boolean): Promise<void> {
		const operation = this.tail.then(async () => {
			const socket = await this.ensureConnection();
			await this.send(socket, active);
		});
		this.tail = operation.catch(() => undefined);
		await operation;
	}

	async close(): Promise<void> {
		await this.tail.catch(() => undefined);
		const socket = this.socket;
		this.socket = undefined;
		this.connecting = undefined;
		if (!socket) return;
		if (socket.writable) socket.end();
		else socket.destroy();
	}

	private async ensureConnection(): Promise<net.Socket> {
		if (this.socket && !this.socket.destroyed) return this.socket;
		if (this.connecting) return await this.connecting;

		this.connecting = (async () => {
			if (!(await macosHelper.ensureDaemon())) {
				throw new HelperTransportError(`pi-computer-use helper app daemon is unavailable at ${HELPER_APP_PATH}.`);
			}
			return await new Promise<net.Socket>((resolve, reject) => {
				const socket = net.createConnection(HELPER_SOCKET_PATH);
				const onError = (error: Error) => {
					socket.destroy();
					reject(new HelperTransportError(error.message));
				};
				socket.once("error", onError);
				socket.once("connect", () => {
					socket.off("error", onError);
					socket.on("error", () => socket.destroy());
					socket.on("close", () => {
						if (this.socket === socket) this.socket = undefined;
					});
					this.socket = socket;
					resolve(socket);
				});
			});
		})();

		try {
			return await this.connecting;
		} finally {
			this.connecting = undefined;
		}
	}

	private async send(socket: net.Socket, active: boolean): Promise<void> {
		await new Promise<void>((resolve, reject) => {
			const id = `activity_${++this.requestSequence}`;
			let buffer = "";
			const timer = setTimeout(() => {
				cleanup();
				socket.destroy();
				reject(new HelperTransportError("Activity glow command timed out."));
			}, 2_000);
			const cleanup = () => {
				clearTimeout(timer);
				socket.off("data", onData);
				socket.off("close", onClose);
			};
			const onClose = () => {
				cleanup();
				reject(new HelperTransportError("Activity glow connection closed."));
			};
			const onData = (chunk: Buffer | string) => {
				buffer += String(chunk);
				const newline = buffer.indexOf("\n");
				if (newline < 0) return;
				cleanup();
				try {
					const response = JSON.parse(buffer.slice(0, newline));
					if (response.id === id && response.ok === true) resolve();
					else reject(new HelperCommandError(response?.error?.message ?? "Activity glow command failed.", response?.error?.code));
				} catch (error) {
					reject(error);
				}
			};
			socket.on("data", onData);
			socket.once("close", onClose);
			socket.write(`${JSON.stringify({ id, cmd: "setActivityGlow", active })}\n`);
		});
	}
}

export const macosActivityGlow = new MacosActivityGlowConnection();
