import type { FocusRestore, FrontmostApp } from "../focus-restore.ts";
import { createFocusRestore as createMacosFocusRestore } from "./macos/focus-restore.ts";
import { createWindowsFocusRestore } from "./windows/focus-restore.ts";

/**
 * The app a run hands the screen back to is whichever application contains the session, and that is a
 * platform question: macOS resolves it through `NSRunningApplication` on the process ancestry, Windows
 * through the ToolHelp process snapshot plus the window each ancestor owns. Each platform module also
 * gates itself, so a platform without a restore path reports `disabled` instead of pretending.
 */
export function createFocusRestore(
	readFrontmost: (signal?: AbortSignal) => Promise<FrontmostApp | undefined>,
): FocusRestore {
	if (process.platform === "win32") return createWindowsFocusRestore(readFrontmost);
	return createMacosFocusRestore(readFrontmost);
}