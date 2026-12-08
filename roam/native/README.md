# `roam/native/` — fork native overlay

Fork-owned native sources for the roam build of this extension live here. This
directory is the native arm of the mirrored overlay: `roam/<same path>` holds the
fork's version of a file, so the upstream `native/` location stays untouched.

```
native/macos/bridge.swift        upstream reference copy (pristine, never built)
roam/native/macos/bridge.swift   what this checkout compiles
```

`native/macos/`, `native/windows/`, and `native/linux/` stay upstream-shaped so an
upstream sync keeps applying cleanly. When the fork needs a different compiled
behavior, the change lands in the `roam/native/` twin instead of the upstream file.
The Windows helper has no source twin: `native/windows/bridge-rs` compiles as-is,
and what the fork owns is its *build output* (see the binaries bullet below).

## Rules

- **Fork fixes go in the twin, upstream stays pristine.** A Swift defect the fork
  fixes is edited only in `roam/native/macos/`; the upstream file keeps the
  upstream text so `git merge` from upstream applies, and the fix is offered
  upstream as its own change. `roam/native-sources.mjs` resolves the pair for the
  build (`scripts/build-native.mjs`), the installer (`scripts/setup-helper.mjs`),
  and the checks (`check-invariants`, `check-macos-native-pure`), so nothing can
  compile the upstream copy by accident.
- **Same native contract.** Code here must keep the architecture version and
  invariant set the rest of the helper protocol depends on. A backend change here
  needs the shared contract tests plus the same black-box properties as any other
  helper change.
- **Binaries do not live here.** `scripts/build-native.mjs` writes
  `roam/prebuilt/macos/<arch>/bridge` and `npm run build:windows` writes
  `roam/prebuilt/windows/windows-bridge.exe`; each promotes its output into
  `roam/bridge/<platform>/`, described by `roam/bridge/manifest.json`. Because
  `roam/` ships in the npm tarball, a committed Windows helper survives an upgrade
  of the upstream package — which is the point of the fork set. `npm run
  test:bridge-set` keeps that set honest, from Windows as well as macOS: it reads
  Mach-O and PE headers itself rather than shelling out to `file`.
- **Self-protection is not optional.** Nothing a helper does here may terminate or
  relaunch the application that hosts Pi; the daemon exits only on an explicit
  request. The TypeScript side of that rule is `roam/host-guard.ts`.

## What the fork changes today

`roam/native/macos/bridge.swift` differs from upstream in one place: root snapshot
assembly. Upstream builds `Dictionary(uniqueKeysWithValues:)`, which traps when two
AX roots resolve to the same identity — a SIGTRAP that kills the helper daemon
mid-session. The fork merges with ordinal-suffixed keys (`mergeRootSnapshot`) so a
duplicate identity is a stable extra root instead of a crash. When upstream adopts
that, delete the twin and let the pristine file build again.

## Layout

```
roam/native/
  README.md
  macos/
    bridge.swift   fork copy of native/macos/bridge.swift (one fix: mergeRootSnapshot)
```

`agent_cursor.swift`, `agent_cursor_motion.swift`, and `activity_glow.swift` have
no fork twin yet — the build resolver links them from upstream unchanged. Adding a
twin is a plain file copy at the mirrored path.