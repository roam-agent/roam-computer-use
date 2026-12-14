import { isFocusRestoreEnabled } from "../../config.ts";
import { type FocusRestore, type FrontFocus, type FrontmostApp, createFocusRestorePolicy } from "../../focus-restore.ts";
import { macosHelper } from "./helper.ts";

/**
 * Re-activate an app that an operation displaced. The helper raises the window too, so the app comes
 * back exactly as the user left it, not just minimally active.
 */
async function activateApp(target: FrontFocus): Promise<boolean> {
	const result = await macosHelper.command<{ restored?: boolean; frontmostPid?: number }>("restoreUserFocus", {
		pid: target.pid,
		...(target.windowTitle ? { windowTitle: target.windowTitle } : {}),
		...(target.windowRef ? { windowRef: target.windowRef } : {}),
		...(target.windowId ? { windowId: target.windowId } : {}),
	});
	// The helper reports the app it left in front: a request the window server ignored is not a restore.
	if (typeof result?.frontmostPid === "number") return result.frontmostPid === target.pid;
	return result?.restored === true;
}

/**
 * `restore_focus` on macOS: an app that raises itself to the front on input cannot be stopped from
 * outside, so the app that was frontmost before the transaction is re-activated once it finishes.
 * Other platforms never restore, because they have no equivalent activation path here.
 */
export function createFocusRestore(readFrontmost: (signal?: AbortSignal) => Promise<FrontmostApp | undefined>): FocusRestore {
	return createFocusRestorePolicy({
		enabled: () => isFocusRestoreEnabled(),
		readFrontmost,
		activateApp: async (target) => {
			if (process.platform !== "darwin") return false;
			return await activateApp(target);
		},
	});
}