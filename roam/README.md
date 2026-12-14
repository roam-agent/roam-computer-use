# `roam/` — fork overlay

Fork-local override layer for this checkout. Same idea as the `.roam/` folder and
the `plus` packages in the `pi` repo: **upstream `src/` stays upstream-shaped, and
every deliberate deviation is collected here.**

## Layout — mirrored paths

`roam/` mirrors the repo tree: an override of an existing file lives at the same
relative path and the upstream copy is deleted, so exactly one module owns the
name. Its importers reach across instead:

```ts
// src/platform/macos/backend.ts — upstream file, redirect only
import { macosHelper } from "../../../roam/src/platform/macos/helper.ts";
```

| Upstream file (deleted)          | Fork-owned implementation             |
| -------------------------------- | ------------------------------------- |
| `src/platform/macos/helper.ts`   | `roam/src/platform/macos/helper.ts`   |
| `src/platform/windows/helper.ts` | `roam/src/platform/windows/helper.ts` |

The platform files that consume those modules (`src/platform/macos/backend.ts`,
`browser.ts`, `permissions.ts`, `src/platform/windows/backend.ts`), the extension
entry (`extensions/computer-use.ts`), and the state seams (`src/runtime.ts`,
`src/bridge.ts`) are declared seams: their body stays upstream, and only the
override a declared seam needs points into `roam/` (`src/runtime.ts` keeps
`ResourceScheduler` and re-exports the fork-owned observation store).

Native sources and their build output mirror the tree the same way, but they are
whole-file copies rather than shadows behind a shim, because a Swift build cannot
dispatch through TypeScript:

| Upstream (pristine reference) | Fork-owned build input        |
| ----------------------------- | ----------------------------- |
| `native/macos/bridge.swift`   | `roam/native/macos/bridge.swift`   |
| `prebuilt/macos/<arch>/bridge`| `roam/prebuilt/macos/<arch>/bridge`|

`roam/native-sources.mjs` is the single resolver both sides agree on: a fork twin
wins, an upstream-only file still builds. `native/windows/` and `native/linux/`
have no fork twin today — the Windows and Linux helpers still compile from
upstream sources unchanged — but a Windows build output is fork-owned once it
lands in `roam/prebuilt/windows/` and `roam/bridge/windows/`, which is what makes
it survive an npm upgrade.

```ts
`npm run test:fork-scope` enforces this: a staged path outside the fork's own
directories fails unless it is a declared seam or a deletion whose mirrored module
exists under `roam/`. Fork-only modules that have no
upstream counterpart (`identity.mjs`, `redirect.ts`, `repair.ts`,
`host-guard.ts`, `helper-path.mjs`, `saved-state-store.ts`, `compaction.ts`,
`cdp-port.ts`, `bridge/`) stay at the top of `roam/`, next to the barrel `index.ts`.

## What belongs here

1. **Identity** (`identity.mjs`) — the only place the shipped identity is spelled
   out: app bundle name, bundle id, socket directory, release asset, local
   code-signing common name, npm package name, and repository slugs (plus the
   `UPSTREAM_*` values still resolved by upstream-owned code). Everything else
   imports it; `npm run test:identity` fails when a literal reappears elsewhere.
   Changing identity here is a shipping step: a bundle-id change invalidates
   macOS TCC grants, so reinstall the helper and re-enable Accessibility and
   Screen Recording.
2. **Fork bridge set** (`bridge/`) — the fork-owned helper binaries for every
   platform the extension ships on: `bridge/macos/<arch>/bridge` for `arm64` and
   `x64`, and `bridge/windows/windows-bridge.exe` (one x64 PE), plus
   `bridge/manifest.json` recording, per platform, the protocol version and source
   it came from, and a SHA-256 per artifact. Generated, never hand-edited:
   `node scripts/build-native.mjs` writes `roam/prebuilt/macos/<arch>/bridge` and
   `npm run build:windows` writes `roam/prebuilt/windows/windows-bridge.exe`, each
   refreshing this set, and `npm run bridge:refresh` re-syncs the two (add
   `--strict` to fail instead of skipping a platform with no fork build).
   `scripts/setup-helper.mjs` installs from the set first, then `roam/prebuilt/`,
   then upstream's `prebuilt/` — reporting that last case rather than passing an
   untraceable binary off as the fork build — with a cargo source build only as the
   final fallback, so an upstream sync cannot silently reinstate upstream artifacts.
   `npm run test:bridge-set` enforces all of it; it reads Mach-O and PE headers
   directly instead of shelling out to `file`, so the same check runs on Windows.
3. **Redirection wiring** (`redirect.ts`) — which helper app bundle, executable,
   and socket a request is redirected to. Precedence: explicit
   `PI_COMPUTER_USE_HELPER_APP_PATH` > legacy `/Applications` install (when
   writable) > per-user `~/Applications`; socket via `PI_CU_SOCKET_PATH`.
4. **Self-protection** (`host-guard.ts`) — the extension may never launch,
   re-enter, or substitute the app hosting Pi (macOS `.app` bundle, Windows
   install directory). The installer runtime is resolved and fails closed rather
   than exec'ing the host; only the helper daemon may exit, and only on an
   explicit `shutdown` request.
5. **Defect fixing** (`repair.ts`) — the helper daemon outlives Pi, so a stale
   daemon or a stale installed bundle survives a Pi restart and shows up as a
   protocol/executable mismatch (e.g. `expected protocol 7 ... got protocol 6`).
   Repair order: detect → relaunch resolved bundle → reinstall from `roam/bridge`
   → relaunch → re-verify. If it still mismatches, fail closed with an actionable
   message instead of pretending the tool works.
6. **Compaction pruning** (`saved-state-store.ts`, `compaction.ts`) — the saved
   observations are held in a fork-owned bounded store, because a compaction
   replaces the transcript with a summary and an observation from before it can
   no longer be justified by what the model sees. `session_compact` keeps the
   newest observation per window, tombstones the ids it dropped (bounded by the
   same store limit), and a later `@e`/`@o` reference to one of them fails with
   `State '<id>' was dropped at compaction. Observe the root again.` instead of
   the generic eviction message. It hooks the post-compaction event, not
   `session_before_compact`, because that one is cancellable.
7. **CDP port policy** (`cdp-port.ts`) — the port is a configured value, not a
   random allocation: `9222` unless `cdp_port` (config) or
   `PI_COMPUTER_USE_CDP_PORT` says otherwise. `launch_browser` probes it first
   and adopts a browser already answering DevTools there, launching a managed
   browser only when the port is free, and falling back to a temporary port only
   when an unrelated listener holds it. `src/cdp.ts` and `src/bridge.ts` are the
   declared seams that ask this module; the module itself owns no sockets.

## What does not belong here

- Transport, framing, or scheduling. Those stay in `src/` (`src/platform/*`, and
  `ResourceScheduler` in `src/runtime.ts`; the observation store it re-exports is
  covered by item 6).
- Anything that only works by weakening an invariant in `AGENTS.md`.
- Silent mutation of `src/` files beyond the import redirect a declared seam
  needs.

## Maintenance contract

`roam/helper-path.mjs` and `roam/identity.mjs` are plain ESM because
`scripts/setup-helper.mjs`, the docs generators, and the check scripts load them
with bare `node`; keep a matching `.d.mts` next to each so `redirect.ts` and
`repair.ts` type-check.

Bumping `ROAM_HELPER_PROTOCOL_VERSION` is a **shipping step**, not just an edit:
regenerate `roam/prebuilt/macos/{arm64,x64}/bridge` (`npm run build:native`, which
also refreshes `roam/bridge/`), or every installed helper will be reported — and
now actively repaired — as stale. `WINDOWS_HELPER_PROTOCOL_VERSION` in
`roam/src/platform/windows/helper.ts` is the same step on the other platform
(`npm run build:windows` on a Windows host), and `npm run test:bridge-set` fails if
either version and its committed binary disagree.