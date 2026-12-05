# `roam/` — fork overlay

Fork-local override layer for this checkout. Same idea as the `.roam/` folder and
the `plus` packages in the `pi` repo: **upstream `src/` stays upstream-shaped, and
every deliberate deviation is collected here.**

## What belongs here

1. **Identity** (`identity.mjs`) — the only place the shipped identity is spelled
   out: app bundle name, bundle id, socket directory, release asset, local
   code-signing common name, npm package name, and repository slugs (plus the
   `UPSTREAM_*` values still resolved by upstream-owned code). Everything else
   imports it; `npm run test:identity` fails when a literal reappears elsewhere.
   Changing identity here is a shipping step: a bundle-id change invalidates
   macOS TCC grants, so reinstall the helper and re-enable Accessibility and
   Screen Recording.
2. **Fork bridge set** (`bridge/`) — the fork-owned macOS helper binaries:
   `bridge/macos/<arch>/bridge` for `arm64` and `x64`, plus `bridge/manifest.json`
   recording the protocol version and a SHA-256 per artifact. Generated, never
   hand-edited: `node scripts/build-native.mjs` refreshes it after a build and
   `npm run bridge:refresh` re-mirrors `prebuilt/` after an upstream update.
   `scripts/setup-helper.mjs` installs from here first and only falls back to
   `prebuilt/` when the set is absent, so an upstream sync cannot silently
   reinstate upstream artifacts; `npm run test:bridge-set` enforces all of it.
3. **Redirection wiring** (`redirect.ts`) — which helper app bundle, executable,
   and socket a request is redirected to. Precedence: explicit
   `PI_COMPUTER_USE_HELPER_APP_PATH` > legacy `/Applications` install (when
   writable) > per-user `~/Applications`; socket via `PI_CU_SOCKET_PATH`.
3. **Defect fixing** (`repair.ts`) — the helper daemon outlives Pi, so a stale
   daemon or a stale installed bundle survives a Pi restart and shows up as a
   protocol/executable mismatch (e.g. `expected protocol 7 ... got protocol 6`).
   Repair order: detect → relaunch resolved bundle → reinstall from `roam/bridge`
   → relaunch → re-verify. If it still mismatches, fail closed with an actionable
   message instead of pretending the tool works.

## What does not belong here

- Transport, framing, or scheduling. Those stay in `src/` (`src/platform/*`,
  `src/runtime.ts`).
- Anything that only works by weakening an invariant in `AGENTS.md`.
- Silent mutation of `src/` files beyond the thin import the overlay needs.

## Maintenance contract

`roam/helper-path.mjs` and `roam/identity.mjs` are plain ESM because
`scripts/setup-helper.mjs`, the docs generators, and the check scripts load them
with bare `node`; keep a matching `.d.mts` next to each so `redirect.ts` and
`repair.ts` type-check.

Bumping `ROAM_HELPER_PROTOCOL_VERSION` is a **shipping step**, not just an edit:
regenerate `prebuilt/macos/{arm64,x64}/bridge` (`npm run build:native`), or every
installed helper will be reported — and now actively repaired — as stale.