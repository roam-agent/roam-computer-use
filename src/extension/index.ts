// Extension seam: all extended logic in this package should import the agent
// SDK through this module, never from `@earendil-works/pi-coding-agent` or
// `@roam-agent/roam-sdk` directly. Core code under `src/` (outside this folder)
// keeps importing `@earendil-works/pi-coding-agent` unchanged.
//
// The SDK is re-exported from `@roam-agent/roam-sdk`, which pins the underlying
// `@earendil-works/pi-coding-agent` version and is loadable under every module
// loader pi uses (jiti at runtime, tsx in check scripts, plain Node ESM).
export * from "@roam-agent/roam-sdk";
