// Windows never silently activates the target window under a background policy.
//
// The Windows helper raises the window (`ensure_foreground`) before it reaches the
// raw-input policy check for a coordinate target, so a background-policy click on a
// point would bring the app forward and *then* fail. The semantic (UIA) path is
// safe: it refuses a coordinate fallback before touching the foreground. This guard
// refuses the activation-prone requests up front, at the platform seam, so
// background/headless delivery fails closed without ever moving the user's focus.
//
// Message and error code mirror `policy_allows_raw_input` in
// `native/windows/bridge-rs/src/input.rs` so callers see the same failure they
// would get from the helper, only without the activation.

import type { HelperActResult, PlatformActRequest } from "../../../../src/platform/types.ts";

/** Actions the Windows helper delivers as global raw input, which a non-foreground
 * policy never permits — rejecting them early just skips a doomed round trip. */
const RAW_INPUT_ACTIONS = new Set(["typeText", "keypress", "drag", "moveMouse"]);

const POLICY_BLOCKED_MESSAGE = "Background policy blocks global Windows coordinate/raw input grounding";

/** True when the helper would call `ensure_foreground` before its policy check. */
function activatesWindow(request: PlatformActRequest): boolean {
	const target = request.target as Record<string, unknown>;
	// `focus` targets carry `preserveFocus`, which skips the foreground step.
	return "x" in target && !("focus" in target);
}

export function assertNoBackgroundActivation(request: PlatformActRequest): void {
	if (request.policy === "foreground") return;
	if (!activatesWindow(request) && !RAW_INPUT_ACTIONS.has(request.action)) return;
	const refusal = new Error(POLICY_BLOCKED_MESSAGE) as Error & { code?: string };
	refusal.code = request.policy === "ax_only" ? "coordinate_blocked" : "foreground_required";
	throw refusal;
}

/** Index of the first step a non-foreground policy cannot deliver, or -1. */
export function firstBlockedStep(requests: PlatformActRequest[]): number {
	return requests.findIndex((request) => {
		if (request.policy === "foreground") return false;
		return activatesWindow(request) || RAW_INPUT_ACTIONS.has(request.action);
	});
}

export function blockedStepResult(requests: PlatformActRequest[], index: number): HelperActResult {
	const request = requests[index];
	const refusal = new Error(POLICY_BLOCKED_MESSAGE) as Error & { code?: string };
	refusal.code = request.policy === "ax_only" ? "coordinate_blocked" : "foreground_required";
	return { outcome: "didnt", stoppedAt: index, error: { code: refusal.code, message: POLICY_BLOCKED_MESSAGE }, steps: [{ outcome: "didnt", error: { code: refusal.code, message: POLICY_BLOCKED_MESSAGE } }] };
}