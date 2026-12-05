/**
 * Roam fork overlay — helper defect fixing.
 *
 * The helper daemon outlives Pi: a stale daemon, a stale installed bundle, or a
 * bundle launched from the legacy system location all survive a Pi restart and
 * surface as a protocol/executable mismatch. This module owns the repair policy
 * (detect -> reinstall -> relaunch -> re-verify) and fails closed when the
 * mismatch persists.
 */
import type { PlatformDiagnostics } from "../src/platform/types.ts";
import { ROAM_APP_NAME } from "./identity.mjs";
import {
	ROAM_HELPER_APP_EXECUTABLE_PATH,
	ROAM_HELPER_APP_PATH,
	ROAM_HELPER_SOCKET_PATH,
	daemonResolvesToRedirectedExecutable,
	isExecutable,
	usingRedirectedHelperSocket,
} from "./redirect.ts";

/** Protocol this checkout's tools speak; the native helpers must match it exactly. */
export const ROAM_HELPER_PROTOCOL_VERSION = 7;

export const ROAM_HELPER_SETUP_TIMEOUT_MS = 60_000;

export type RoamHelperDefectKind = "protocol" | "executable";

export interface RoamHelperDefect {
	kind: RoamHelperDefectKind;
	expectedProtocol: number;
	gotProtocol: number;
	expectedExecutable: string;
	gotExecutable?: string;
}

export interface RoamHelperRepairHost {
	/** Install or reinstall the local helper bundle, then verify its executable. */
	reinstall(signal?: AbortSignal): Promise<void>;
	/** Stop the daemon through the backwards-compatible channel and relaunch the resolved bundle. */
	restart(signal?: AbortSignal): Promise<void>;
	readDiagnostics(signal?: AbortSignal): Promise<PlatformDiagnostics>;
	/** Record that the daemon must be considered gone. */
	markDaemonUnavailable(): void;
}

export function detectHelperDefect(diagnostics: PlatformDiagnostics, executableMatches: boolean): RoamHelperDefect | undefined {
	const protocolStale = diagnostics.protocolVersion !== ROAM_HELPER_PROTOCOL_VERSION;
	if (!protocolStale && executableMatches) return undefined;
	return {
		kind: protocolStale ? "protocol" : "executable",
		expectedProtocol: ROAM_HELPER_PROTOCOL_VERSION,
		gotProtocol: diagnostics.protocolVersion,
		expectedExecutable: ROAM_HELPER_APP_EXECUTABLE_PATH,
		gotExecutable: diagnostics.executablePath,
	};
}

/** Actionable, fail-closed text: names the mismatch, then the remedy that applies to this path. */
export function describeHelperDefect(defect: RoamHelperDefect, remedy: string): string {
	return (
		`${ROAM_APP_NAME} helper mismatch (${defect.kind}): expected protocol ${defect.expectedProtocol} and executable ` +
		`${defect.expectedExecutable}; got protocol ${defect.gotProtocol} and executable ${defect.gotExecutable ?? "unknown"}. ${remedy}`
	);
}

export function createHelperRepair(host: RoamHelperRepairHost) {
	async function inspect(signal?: AbortSignal) {
		const diagnostics = await host.readDiagnostics(signal);
		const executableMatches = await daemonResolvesToRedirectedExecutable(diagnostics.executablePath);
		return { diagnostics, defect: detectHelperDefect(diagnostics, executableMatches) };
	}

	return {
		/**
		 * Install on demand. Installation is a deployment/repair operation, not
		 * part of every new agent process's hot path.
		 */
		async ensureInstalled(signal?: AbortSignal): Promise<void> {
			if (usingRedirectedHelperSocket) return;
			if (await isExecutable(ROAM_HELPER_APP_EXECUTABLE_PATH)) return;
			await host.reinstall(signal);
		},

		/** Protocol/executable compatibility gate, with repair before failing closed. */
		async ensureProtocol(signal?: AbortSignal): Promise<PlatformDiagnostics> {
			const { diagnostics, defect } = await inspect(signal);
			if (!defect) return diagnostics;

			// Stop the stale daemon through the command channel and relaunch the
			// exact bundle resolved by the redirection wiring.
			await host.restart(signal);
			const relaunched = await inspect(signal);
			if (!relaunched.defect) return relaunched.diagnostics;

			// Defect fixing: a stale *installed* bundle cannot be fixed by a
			// relaunch, so reinstall from the prebuilt helper and try once more.
			if (usingRedirectedHelperSocket) {
				host.markDaemonUnavailable();
				throw new Error(
					describeHelperDefect(
						relaunched.defect,
						`An external helper socket is redirected (${ROAM_HELPER_SOCKET_PATH}), so this checkout cannot reinstall it; point PI_CU_SOCKET_PATH at a helper that speaks protocol ${ROAM_HELPER_PROTOCOL_VERSION}.`,
					),
				);
			}
			await host.reinstall(signal);
			await host.restart(signal);
			const repaired = await inspect(signal);
			if (!repaired.defect) return repaired.diagnostics;

			host.markDaemonUnavailable();
			throw new Error(
				describeHelperDefect(
					repaired.defect,
					`Repair already reinstalled ${ROAM_HELPER_APP_PATH} from the prebuilt helper and relaunched it (socket ${ROAM_HELPER_SOCKET_PATH}), and it is still stale; rebuild the prebuilt binary (npm run build:native) and reinstall.`,
				),
			);
		},
	};
}