# Contributing

Thanks for helping improve `roam-computer-use`.

## Before you start

Open an issue before starting work. Use it to agree on scope, validation, and any user-facing behavior changes.

## Setup

```bash
npm install
npm test
```

Run this checkout in Pi:

```bash
pi --no-extensions -e .
```

If you change native code, rebuild the helper:

```bash
npm run build:native
```

macOS permissions should normally be granted to:

```text
~/Applications/roam-computer-use.app
```

Existing writable system-wide installs remain at `/Applications/roam-computer-use.app`.

## Validation

Use the smallest check that proves the change:

- Documentation changes: run `npm run docs:check`, proofread changed files, and check touched links or commands.
- TypeScript or schema changes: run `npm test`; if the public tool definition changed, run `npm run docs:generate` first.
- Native helper changes: run `npm run build:native` and `npm test`.
- Behavior changes: run `cubench` against the registered extension tools.

The in-repo legacy benchmark harness was removed because it targeted old direct action tools. Use `cubench` for behavioral validation.

## Fork scope

This repository is the roam fork of `roam-computer-use`. Upstream-owned code (`src/`, `extensions/`, `native/`) stays pristine so upstream syncs stay conflict-free; every deliberate deviation lives in `roam/`:

- `roam/redirect.ts` — redirection wiring: which helper app bundle, executable, and socket a request is redirected to.
- `roam/repair.ts` — defect fixing: protocol/executable mismatch detection, reinstall, relaunch, and fail-closed reporting.
- `roam/helper-path.mjs` — app-bundle resolution used by `scripts/setup-helper.mjs` and the check scripts.

Upstream files may only reach into the overlay through the seams declared in `scripts/check-fork-scope.mjs` (`SEAM_PATHS`) and must stay thin delegations. Everything else belongs in `roam/`.

The shipped identity (`@roam-agent/roam-computer-use`, `roam-computer-use.app`, `com.roam-agent.roam-computer-use`, `~/Library/Caches/roam-computer-use/`) is fork-owned and already renamed. The `PI_COMPUTER_USE_*` env vars, the `pi-computer-use.json` config file, and `~/.pi/agent/helpers/pi-computer-use/` still carry the upstream names because off-scope code resolves them; see "Identity" in `AGENTS.md`.

The gate runs on every commit through husky (`npm install` installs the hook):

```bash
node scripts/check-fork-scope.mjs          # check the staged index
node scripts/check-fork-scope.mjs --files roam/repair.ts,src/bridge.ts  # check a path list
npm run test:fork-scope                    # self-test the gate itself
```

Merge commits are exempt because git does not run pre-commit on them, so upstream syncs remain possible. If you need a new fork-owned path or seam, add it to `check-fork-scope.mjs` in the same commit that needs it — that edit is the review signal.

## Commit messages

Use:

```text
feat|chore|refactor|fix(<scope>): <summary>
```

Examples:

```text
feat(scene): add label association
fix(config): document strict AX env vars
refactor(extension): simplify public tool surface
```

Check a range locally with:

```bash
npm run test:commits -- <base>..<head>
```

## Pull requests

A PR should include:

- the linked issue
- a short description of the user-facing change
- permission, browser, or strict AX impact if relevant
- validation results

Keep unrelated formatting out of the PR. Commit generated reference changes when their source definition changed so CI can verify that the two remain synchronized.

## AI-assisted work

If AI tools helped produce the PR, include the thread or transcript so reviewers can see the context.

## Releases

Release notes use [`notes/release-template.md`](./notes/release-template.md). Maintainers handle releases.
