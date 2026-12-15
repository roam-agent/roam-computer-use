# roam-computer-use

<p align="center">
  <img src="./assets/logo/logo3.png" width="50%" alt="roam-computer-use">
</p>

`roam-computer-use` lets AI agents use desktop apps on macOS, Windows, and Linux.

The macOS helper requires macOS 14 or newer; the [macOS reference](./docs/content/docs/reference/platforms/macos/implementation.mdx) maps each platform claim to Apple documentation and the implementation.

An agent can look at an app window, understand the buttons and text inside it, and perform actions like clicking, typing, scrolling, and waiting for something to change. This is useful when the agent needs to work with a normal desktop app instead of an API, a terminal command, or a file.

New to computer use? Start with: [Wait, what exactly is Computer Use?](https://zanechee.dev/what-exactly-is-computer-use/)

## What this package does

This is a Roam extension. After installation, Roam agents get tools for:

- finding open apps and windows
- observing what is visible in a window
- searching the visible interface for text, buttons, and controls
- inspecting parts of the interface in more detail
- clicking, typing, scrolling, and pressing UI controls
- waiting for UI changes

In short: it gives an agent a controlled way to operate desktop software.

## What this package is not

`roam-computer-use` is not a replacement for app APIs or MCP servers. If an app has a reliable direct integration, use that first.

Computer use is most helpful when the only available interface is the app on screen.

## Install

```bash
roam install npm:@roam-agent/roam-computer-use
```

Start Roam and complete the platform setup flow.

On macOS, the runtime installs the helper per user at `~/Applications/roam-computer-use.app` and requests Accessibility and Screen Recording. Existing writable system-wide installs remain at `/Applications/roam-computer-use.app`. Enable both grants for that app in System Settings, then choose Recheck. The [macOS reference](./docs/content/docs/reference/platforms/macos/accessibility.mdx#trust-and-permission) documents the exact APIs and avoids relying on version-specific pane labels.

On Windows, use an interactive desktop session. Windows support uses the platform accessibility APIs and does not use the macOS helper app.

On Linux, run Roam inside the target user's graphical session with a working AT-SPI2 accessibility bus. AT-SPI semantic operations remain background-first. X11 additionally supports EWMH window metadata/focus, window capture, and policy-gated XTEST physical input; strict headless/background policies never use focus or XTEST. Native Wayland remains semantic-only; diagnostics reads portal capability properties without creating a session, and interactive portal use is disabled. See [Linux support](./docs/content/docs/how-to-guides/linux.mdx) for the exact capability matrix and portal status.

Use `/computer-use` inside Roam to show the active configuration and where it came from, and `/computer-use <option> <value>` to write one option into the project config. Operations may let the target app come to the front — some apps raise themselves anyway, and Electron and VS Code-style windows activate themselves as soon as their content takes input — so `restore_focus` (on by default, `PI_COMPUTER_USE_RESTORE_FOCUS=0` to disable) brings **the app your session runs in** back to the front once the operations finish — Roam itself when it hosts the session, your terminal (Terminal.app, iTerm2, Ghostty, Windows Terminal, cmd.exe, PowerShell, …) when you are running the `roam` CLI; the app is detected from the process ancestry, never assumed, on macOS and Windows alike. The restore happens once at the end of a run rather than after every action, so multi-step work stays usable while it happens; the frontmost app is read back to verify the activation, it is retried once when the window server ignored the request, and the result is reported — `Focus: Roam is back in front.` or `Focus: could not bring Roam back — <reason>.` (with the detected app's name in place of `Roam`). So a restore that did not take effect is never mistaken for one that was not needed. If you switch to some third app while the run works, that app is left alone. Every run's detection is logged to `~/Library/Caches/roam-computer-use/focus-restore.log` on macOS, `%LOCALAPPDATA%\roam-computer-use\focus-restore.log` on Windows. For a session that must never activate anything, use `headless` (`PI_COMPUTER_USE_HEADLESS=1`); actions then fail closed with `foreground_required` instead of bringing the app forward.

## Main tools

- `find_roots`
- `observe_ui`
- `search_ui`
- `expand_ui`
- `inspect_ui`
- `act_ui`
- `read_text`
- `wait_for`

Follow the [getting-started tutorial](./docs/content/docs/tutorials/getting-started.mdx), then use the generated [agent state and action contract](./docs/content/docs/reference/agent/contract.mdx) for operating behavior or the generated [tool schema reference](./docs/content/docs/reference/agent/tools.mdx) for exact parameters.

## Documentation

The docs follow [Diátaxis](https://diataxis.fr/) and render through the Next.js/Fumadocs app in [`docs/`](./docs/README.md). Run `npm install --prefix docs` once, then `npm run docs:dev` and open `http://localhost:8080/docs`.

- [Tutorials](./docs/content/docs/tutorials/getting-started.mdx)
- [How-to guides](./docs/content/docs/how-to-guides/troubleshooting.mdx)
- [Explanation](./docs/content/docs/explanation/architecture.mdx)
- [Reference](./docs/content/docs/reference/index.mdx)
- [macOS root targeting](./docs/content/docs/reference/platforms/macos/root-targeting.mdx)
- [Linux support](./docs/content/docs/how-to-guides/linux.mdx)
- [Contributing](./CONTRIBUTING.md)

## Development status

The architecture is centered on immutable, state-scoped observations. Desktop surfaces and CDP pages form one multi-root forest; progressive outline queries remain cached, while live work is ordered per physical resource so independent roots can run in parallel. `act_ui` accepts one or more intent steps, preserves focus across dependent input, verifies delivery, recovers safely, stores one complete successor state, and returns a compact diff when identity confidence allows. Older direct tools such as `screenshot`, `click`, `set_text`, and `computer_actions` are no longer part of the public extension surface.

## License

MIT
