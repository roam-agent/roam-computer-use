/**
 * Roam fork overlay — CDP port policy.
 *
 * The fork pins one well-known loopback port (`9222` by default) instead of allocating a random
 * one per launch, so an already-running Chrome opened with `--remote-debugging-port=9222` can be
 * reused, and so a port picked once stays addressable across sessions. The port is configurable
 * (`cdp_port` in the config files, `PI_COMPUTER_USE_CDP_PORT` in the environment), and probing
 * here decides which of three states a port is in: a live DevTools endpoint, a free port, or an
 * unrelated listener this build must not fight over.
 *
 * Keep this module transport-free: `src/cdp.ts` and `src/bridge.ts` own the sockets and the
 * browser process.
 */
import net from "node:net";
import { getComputerUseConfig } from "./src/config.ts";

/** Port `launch_browser` binds, and the port CDP discovery asks for, unless configured otherwise. */
export const DEFAULT_CDP_PORT = 9222;

const PROBE_TIMEOUT_MS = 1_000;

function parsePort(raw: unknown): number | undefined {
	const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
	if (!/^\d+$/.test(text)) return undefined;
	const port = Number(text);
	return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined;
}

/**
 * The port this session discovers and launches on. The environment wins over the config file so a
 * one-off `PI_COMPUTER_USE_CDP_PORT` still redirects a configured session, and the config default
 * (`9222`) wins over nothing.
 */
export function resolveCdpPort(): number {
	return parsePort(process.env.PI_COMPUTER_USE_CDP_PORT) ?? parsePort(getComputerUseConfig().cdp_port) ?? DEFAULT_CDP_PORT;
}

/** `cdp` — a live DevTools endpoint; `free` — nothing listening; `blocked` — an unrelated listener. */
export type CdpPortState = "cdp" | "free" | "blocked";

export interface CdpPortProbe {
	port: number;
	state: CdpPortState;
	/** The `Browser` string from `/json/version`, e.g. `Chrome/140.0.7339.81`. */
	browser?: string;
}

function hasListener(port: number, timeoutMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = net.connect({ port, host: "127.0.0.1" });
		const done = (listening: boolean) => {
			socket.destroy();
			resolve(listening);
		};
		socket.setTimeout(timeoutMs, () => done(false));
		socket.once("connect", () => done(true));
		socket.once("error", () => done(false));
	});
}

function signalOrTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
	if (!signal) return AbortSignal.timeout(timeoutMs);
	return typeof AbortSignal.any === "function" ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : signal;
}

/** Whether `port` currently answers a Chrome DevTools Protocol version request. */
export async function probeCdpPort(port: number, signal?: AbortSignal): Promise<CdpPortProbe> {
	if (!(await hasListener(port, PROBE_TIMEOUT_MS))) return { port, state: "free" };
	try {
		const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: signalOrTimeout(signal, PROBE_TIMEOUT_MS) });
		if (!response.ok) return { port, state: "blocked" };
		const body = (await response.json()) as { Browser?: unknown; "Protocol-Version"?: unknown };
		const browser = typeof body?.Browser === "string" ? body.Browser.trim() : "";
		if (!browser && typeof body?.["Protocol-Version"] !== "string") return { port, state: "blocked" };
		return { port, state: "cdp", ...(browser ? { browser } : {}) };
	} catch {
		// A listener that is not a DevTools endpoint, or one too slow to answer: never adopt it.
		return { port, state: "blocked" };
	}
}

interface CdpTarget {
	type?: string;
	pages?: unknown;
}

/**
 * Makes sure a reusable endpoint has at least one page target, opening one for `url` when the
 * browser was started without a tab. Newer Chromium builds require `PUT /json/new`; older ones
 * only accept `GET`, so both are tried. Returns whether a page target exists afterwards.
 */
export async function ensureCdpPage(port: number, url: string, signal?: AbortSignal): Promise<boolean> {
	const timeout = (extra?: number) => signalOrTimeout(signal, PROBE_TIMEOUT_MS + (extra ?? 0));
	const pageCount = async (): Promise<number> => {
		const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: timeout() });
		const targets = (await response.json()) as CdpTarget[];
		return Array.isArray(targets) ? targets.filter((target) => target?.type === "page").length : 0;
	};
	try {
		if ((await pageCount()) > 0) return true;
	} catch {
		return false;
	}
	const openUrl = `http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`;
	for (const method of ["PUT", "GET"] as const) {
		try {
			const response = await fetch(openUrl, { method, signal: timeout(2_000) });
			if (response.ok) break;
		} catch {
			// Try the next verb.
		}
	}
	try {
		return (await pageCount()) > 0;
	} catch {
		return false;
	}
}