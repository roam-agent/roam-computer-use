/**
 * Compaction policy for saved observations. A compaction replaces the transcript with a summary,
 * which no longer justifies an observation from before it, so the fork keeps the newest saved
 * observation per window and lets the older ids report that a compaction dropped them.
 */
import type { ExtensionAPI } from "../src/extension/index.ts";

/**
 * Prunes the saved observations after every successful compaction. The hook is
 * `session_compact` rather than `session_before_compact` because the earlier event is cancellable
 * and pruning there would drop live states for a compaction that never happened.
 */
export function installCompactionPruning(pi: ExtensionAPI, pruneStates: () => number): void {
	pi.on("session_compact", () => {
		pruneStates();
	});
}

/** Message for a state id a compaction dropped, so the model re-observes instead of retrying. */
export function compactionDropMessage(stateId: string): string {
	return `State '${stateId}' was dropped at compaction. Observe the root again.`;
}
