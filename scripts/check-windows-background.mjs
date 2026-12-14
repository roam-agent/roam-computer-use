#!/usr/bin/env node
// Background mode must never activate the target window on Windows.
//
// `native/windows/bridge-rs` raises the window before its raw-input policy check for
// coordinate targets, so a background or headless click on a point would pull the app
// forward and then fail. `roam/src/platform/windows/guard.ts` refuses those requests at
// the platform seam; the semantic (UIA) path stays available.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertNoBackgroundActivation, blockedStepResult, firstBlockedStep } from "../roam/src/platform/windows/guard.ts";

const point = { x: 120, y: 240 };
const ref = { ref: "@e3" };

const clickPoint = (policy) => ({ action: "click", params: {}, target: point, policy, lookId: "look-1" });
const pressRef = (policy) => ({ action: "press", params: {}, target: ref, policy, lookId: "look-1" });
const setTextRef = (policy) => ({ action: "setText", params: { text: "hello" }, target: ref, policy, lookId: "look-1" });
const typeFocused = (policy) => ({ action: "typeText", params: { text: "hi" }, target: { focus: point }, policy, lookId: "look-1" });

// Foreground delivery keeps the full coordinate path.
assert.doesNotThrow(() => assertNoBackgroundActivation(clickPoint("foreground")));
assert.doesNotThrow(() => assertNoBackgroundActivation(typeFocused("foreground")));

// Semantic actions need no foreground step, so background delivery still runs them.
assert.doesNotThrow(() => assertNoBackgroundActivation(pressRef("background")));
assert.doesNotThrow(() => assertNoBackgroundActivation(setTextRef("background")));
assert.doesNotThrow(() => assertNoBackgroundActivation(pressRef("ax_only")));

// Coordinate targets would activate the window first: refuse, and match the helper's code.
assert.throws(
	() => assertNoBackgroundActivation(clickPoint("background")),
	(error) => error.code === "foreground_required" && /Background policy blocks/.test(error.message),
);
assert.throws(() => assertNoBackgroundActivation(clickPoint("ax_only")), (error) => error.code === "coordinate_blocked");
// Raw-input actions never succeed outside the foreground, focused target or not.
for (const policy of ["background", "ax_only"]) {
	assert.throws(() => assertNoBackgroundActivation(typeFocused(policy)), (error) => /Background policy blocks/.test(error.message));
}

// A transaction keeps its allowed prefix and stops exactly where the helper would.
const mixed = [pressRef("background"), clickPoint("background"), pressRef("background")];
assert.equal(firstBlockedStep(mixed), 1);
assert.equal(firstBlockedStep(mixed.map((request) => ({ ...request, policy: "foreground" }))), -1);
const stopped = blockedStepResult(mixed, 1);
assert.equal(stopped.outcome, "didnt");
assert.equal(stopped.stoppedAt, 1);
assert.equal(stopped.steps.length, 1);
assert.equal(stopped.steps[0].error.code, "foreground_required");

// The seam wires the guard into both delivery entrypoints.
const backend = readFileSync(new URL("../src/platform/windows/backend.ts", import.meta.url), "utf8");
assert.match(backend, /assertNoBackgroundActivation\(request\)/, "act() no longer guards activation");
assert.match(backend, /firstBlockedStep\(requests\)/, "actBatch() no longer guards activation");

console.log("windows background guard: ok");