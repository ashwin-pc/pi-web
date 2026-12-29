# pi-web

**The best interface for working with your agents.**

[Website](https://ashwin-pc.github.io/pi-web/) · [Getting started](https://ashwin-pc.github.io/pi-web/getting-started/) · [Extensions](https://ashwin-pc.github.io/pi-web/extensions/)

## Isolated instances

Set `PI_WEB_HOME` to isolate pi-web's own state, independently of the agent's credentials, models and sessions (`PI_CODING_AGENT_DIR`):

```bash
PORT=8807 PI_WEB_HOME=/tmp/inst1/web PI_CODING_AGENT_DIR=/tmp/inst1/pi npm run dev
```

Existing per-file overrides take precedence. With `PI_WEB_HOME` unset (or empty), **all existing locations remain unchanged**; no files are moved.

| State | Path under `PI_WEB_HOME` | Existing override |
| --- | --- | --- |
| Login/API token store | `web/auth.json` | `PI_WEB_AUTH_STORE` |
| Pins, markers and UI history | `pi-web-session-ui-state.json` (and sidecars) | `PI_WEB_SESSION_UI_STATE_FILE` |
| Push subscriptions | `pi-web-push.json` | `PI_WEB_PUSH_FILE` |
| Settings | `pi-web-settings.json` | `PI_WEB_SETTINGS_FILE` |
| Managed session ownership and drafts | `pi-web-native-bindings.json` | `PI_WEB_NATIVE_BINDINGS_FILE` |
| Global web extensions | `extensions/` | — |
| Example notepad | `notepad.json`, `notepad-archive.jsonl`, legacy `notepad.md` | `PI_WEB_NOTEPAD_FILE` (archive/markdown follow its location) |
| Example session orchestrator | `orchestrator-state/` | `PI_WEB_ORCHESTRATOR_STATE_DIR` |

Project extensions remain in `<cwd>/.pi/web/extensions`. This version's notepad has no separate database/vault. The session orchestrator owns durable watches and pending wakeup batches; its state-directory precedence is `PI_WEB_ORCHESTRATOR_STATE_DIR`, then `PI_WEB_HOME/orchestrator-state`, then `PI_CODING_AGENT_DIR/orchestrator-state`, defaulting to `~/.pi/agent/orchestrator-state`. Paths use SDK-compatible tilde expansion and absolute resolution. Agent sessions remain under the agent home. See [orchestrator delivery and recovery](docs/pi-web-extensions.md#example-multi-agent-session-orchestration). Extensions with their own resolvable `@ashwin-pc/pi-web` dependency can import the shared `resolveWebHomePath(file, legacyPath, override?)` helper from `@ashwin-pc/pi-web/extensions`. Copied standalone extensions should keep runtime path helpers self-contained and package imports type-only: a global or `npx` install is not on their Node package resolution path.

### Launcher (requires tmux)

```bash
npm run instance -- my-instance --mock
npm run instance -- my-instance --stop
```

`npm run instance -- <name> [--mock] [--worktree]` creates private state folders in `~/.pi/web-instances/<name>/{web,pi}`, chooses a free public/child port pair, and starts `pi-web-<name>` in tmux. It preserves the trusted [harness configuration](docs/native-harnesses.md), clears unrelated inherited `PI_WEB_*` overrides, mints an internal named API token for its readiness check, and prints a single-use password/passkey setup URL plus the stop command. Logs are in `~/.pi/web-instances/<name>/server.log`. Duplicate launches fail without stopping the existing session.

When Pi is selected and `--mock` is absent, the launcher seeds missing `auth.json` and `models.json` from the current `PI_CODING_AGENT_DIR` (or `~/.pi/agent`); it never overwrites existing instance files or copies settings or sessions. **OAuth caveat:** copied credentials can share rotating refresh tokens with the source install; refreshing in either instance can invalidate the other's login. Use API keys or log in separately in the instance to avoid sharing OAuth credentials. `--mock` skips that copy and mocks Pi only; it does not replace external agents.

`--worktree` creates a detached Git worktree at `~/.pi/web-instances/<name>/worktree` from the **current committed HEAD**, reuses it on subsequent launches, and runs both server and agent there. It shares the source checkout's `node_modules` installation via a symlink; uncommitted source changes are not copied. Without the flag, the current checkout is used. `--stop` stops the tmux session and its server, but preserves state and the worktree for reuse.

pi-web is a focused browser workspace for substantial, inspectable agent work across mobile, desktop, and tablet. [`pi`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) is the default and full-capability reference harness. You can [run Pi, Codex, Antigravity or a combination](docs/native-harnesses.md), or [add your own harness](docs/harness-authoring.md) without rebuilding the app. Pi is optional. See the [compatibility matrix](docs/harness-compatibility.md) before choosing. Antigravity can reopen verified text, some tool histories and certain interrupted first turns. See [recovery limits](docs/antigravity.md#verified-restart-recovery) and [native approval modes](docs/native-harnesses.md#change-approval-mode).

It keeps the surrounding work visible—sessions, rich artifacts, files, diagrams, tool output, diffs, and extension-built workflow UI—without trying to become a full IDE.

| Desktop | Mobile |
| --- | --- |
| ![pi-web desktop showcase](tests/e2e/visual.spec.ts-snapshots/hero-showcase-desktop.png) | ![pi-web mobile showcase](tests/e2e/visual.spec.ts-snapshots/hero-showcase-mobile.png) |

## Why pi-web?

- Every-device UI: a responsive experience for phone, tablet, and desktop browsers
- Minimal by design: a focused agent UI, not a full IDE replacement
- Self-aware: pi-web injects web UI context so sessions understand artifacts, images, restarts, and browser-specific behavior
- Code-review friendly: inspect tool output, edits, Git status, commits, and diffs
- Session-oriented: organize ongoing work with reorderable pinned tabs, drawers, colors, filters, metadata, and conversation navigation
- Rich output: preview artifacts and open Mermaid diagrams in a full-screen viewer

## What changed in 0.6.1?

0.6.1 updates pi-web's bundled Pi runtime to Pi 0.87.1. No separate global Pi installation is required.

See the [0.6.1 release notes](docs/releases/0.6.1.md). For the preceding feature release, see [0.6.0](docs/releases/0.6.0.md).

## Install

Requires Node.js 24 or newer and Git 2.44 or newer. A normal npm installation includes Pi. The Codex and Antigravity examples need their respective CLIs. For an [installation without Pi](docs/native-harnesses.md#configure-the-host), omit optional dependencies and select a non-Pi harness.

Install and run pi-web from npm:

```bash
npm i -g @ashwin-pc/pi-web
pi-web
```

Or run pi-web without a global install:

```bash
npx -y @ashwin-pc/pi-web@latest
```

From a GitHub release asset:

```bash
# Download ashwin-pc-pi-web-<version>.tgz from the release page, then:
npm install -g ./ashwin-pc-pi-web-*.tgz
pi-web
```

By default, `pi-web` starts on `http://127.0.0.1:8787` and runs Pi in the directory where you invoke it; override that workspace with `PI_WEB_CWD=/path/to/project pi-web`. On a genuinely unconfigured installation, the terminal prints a single-use, ten-minute setup URL for enrolling a browser password or passkey.

Provider credentials and pi-web login serve different purposes. Configure agent credentials locally through the selected harness. For Pi, configure model-provider credentials through Pi. For interactive provider login, install and launch the Pi terminal CLI:

```bash
npm install -g @earendil-works/pi-coding-agent
pi
```

Run `/login` inside that terminal CLI, complete provider authentication, then exit Pi. pi-web uses the same local provider credentials. Separately, use pi-web's browser sign-in and **Settings → Security** to control access to the web application. See [authentication and recovery](docs/passkey-auth.md) for browser setup, migration, and recovery.

## Run locally with Vite HMR

Clone the repository and install its dependencies first:

```bash
git clone https://github.com/ashwin-pc/pi-web.git
cd pi-web
npm install
npm run dev
```

This starts a stable TypeScript supervisor on `8787` and a restartable child server on `8788`. The public URL still serves:

- Vite frontend with HMR
- Authenticated app routes under `/api/*`
- Realtime WebSocket at `/ws`

The supervisor also exposes:

- `POST /api/restart` - restart the child server after checking supervisor-dependency identity (may interrupt active work; not a full application restart); supervisor updates require [manual stop/start](docs/runtime-restart.md)
- `GET /__supervisor/status` - inspect child PID/generation

Open:

```text
http://127.0.0.1:8787
```

Edit files under `src/` and Vite will update the UI live. If the agent edits `server.ts`, call `POST /api/restart` instead of killing the public server; the supervisor stays alive and the browser reconnects.

By default, Pi operates in the directory where you start this server. To point Pi at another project:

```bash
PI_WEB_CWD="$HOME/projects/example-app" npm run dev
```

## Core features

### Mobile-first sessions

The session UI is built for small screens first, then scales up to desktop. Session lanes keep active work **Pinned**, paused work **Parked**, and useful references in **Bookmarks**. The dedicated lane drawer supports notes, bucket markers, stale parked-session badges, and drag-and-drop ordering within or across lanes, while pinned sessions remain immediately available in the tab bar.

Right-click a session—or long-press it on touch devices—to open the Inspector Card and change its lane, bucket, or optional note. Keyboard shortcuts cover pinning (`Ctrl/Cmd+Shift+P`), parking (`Ctrl/Cmd+Shift+K`), bookmarking (`Ctrl/Cmd+Shift+B`), and moving through the focused lane (`Ctrl/Cmd+Shift+←/→`, `[` and `]`, or `1`–`9`).

### Keyboard first

Most daily actions have a key, and every key is easy to find:

- **`Ctrl/Cmd+K` searches every action and session.** Type a few letters and press Enter to run an action or jump to a session by name. Each action shows its shortcut, so the search teaches the keys as you use it. On touch screens the same search is in the launcher menu, or press and hold the launcher.
- **`?` (or `Ctrl/Cmd+/`) lists every shortcut**, grouped and filterable. Button tooltips show the same keys.
- **Chords work while you type**: send from anywhere with `Ctrl/Cmd+Enter`, stop a response with `Ctrl/Cmd+.`, change the folder of a new session with `Ctrl/Cmd+D`, attach files with `Ctrl/Cmd+U`, choose a model with `Ctrl/Cmd+Shift+M`.
- **Single keys work while you read**: `.` comments on selected text or focuses the composer, `/` starts a slash command, and `G`, `F`, `T`, `I` and `O` open Git, Files, the conversation tree, session details and the session overview. Single keys never act while a text field has focus, and can be turned off in shortcut help.
- **Extensions bring their own keys.** A panel or a dictation extension declares its shortcut on its contribution; pi-web lists it in shortcut help and the search without any change to core.

The full list and the extension contract are in [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md).

### Cross-session references

Copy a saved message or session link and paste it into another conversation. Markdown links such as `[Decision](/?sessionId=<id>&entryId=<entry-id>)` render as chat-icon citations and open the session at that message. If the message is outside the visible transcript, the UI shows a bounded read-only quote with links to the saved message and its session, without changing branches. With the session-orchestrator extension installed, an agent reads a reference with the `sessions` tool's `read` action, which accepts a session ID or a copied link in `id` and an optional `tail` for short session excerpts; links require the instance's usual access.

### Workspace Explorer

The responsive Explorer opens the active session's working directory as a lazy-loaded file tree and a full CodeMirror editor. A dedicated Artifacts scope presents generated project output as a visual gallery, with large interactive previews for images, sandboxed HTML, rendered Markdown, video, and PDFs—without digging through Pi's internal storage folders. Workspace and Artifacts each preserve their folder, scroll, and preview state when switching views or reopening the panel. Browser Back returns an open file or artifact to its prior tree or gallery before closing the panel on the next step. The Explorer supports syntax highlighting, multiple closeable tabs, conflict-aware saves, search and editor shortcuts, line wrapping, pinch or slider font resizing, and a resizable or collapsible tree. Desktop keeps chat, tree, and editor visible together; phones and touch-first foldables switch cleanly between the tree and editor without summoning the keyboard until the editor is tapped.

File access stays scoped to the session working directory. The server rejects path traversal and escaping symlinks, detects binary and oversized files, writes atomically, and uses revisions to prevent silently overwriting changes made elsewhere.

### Diffs and tool review

A shared diff viewer supports side-by-side or stacked layouts with intraline highlighting. It is used by both edit tool cards and Git diffs, so code review feels consistent across agent changes and repository history.

### Git status, graph, and commit diffs

The Git button in the header opens a responsive Git panel for repo status, commit history, per-file diffs, per-commit diffs, and sync with `fetch --prune origin` followed by `pull --rebase --autostash origin <branch>`. The panel inspects the selected repository without recursively executing Git inside its submodule worktrees; dirty submodule worktrees are ignored while changed gitlink commits remain visible. An initialized submodule can still be selected as a repository and inspected directly with the same hardening.

Existing Sync can execute a child repository's clean filter in some submodule layouts. That risk predates this PR. PR #266 implements workspace trust, but does not gate Git Sync. A separate follow-up can use its trust model so untrusted workspaces refuse Sync or neutralize their filters, while trusted workspaces retain normal Sync behavior. PR #258 does not add that integration.

### Self-aware pi context

`contexts/web-ui.md` is injected into agent sessions so pi understands pi-web behavior such as artifact links, image rendering, and supervised restarts. Bundled pi extensions add pi-web defaults, including automatic session naming from the first prompt.

### pi-web extensions

pi-web supports browser-specific extensions in `.pi/web/extensions` and `~/.pi/web/extensions`. These use pi's extension runtime and a typed contribution API for footers, actions, panels, settings, artifact previews, and Git tabs.

Trusted server-side extensions can also use core-managed, short-lived HTTP clients whose routes and session targets are checked by pi-web. These capabilities reduce credential exposure but do not sandbox installed extension code. See [pi-web extensions](docs/pi-web-extensions.md) and [scoped extension HTTP](docs/extension-http.md), including the bundled [multi-agent session orchestrator](examples/pi-web-extensions/session-orchestrator.ts).

## Screenshots

The README references the same deterministic Playwright visual snapshots used by `tests/e2e/visual.spec.ts`. Desktop and mobile captures are shown side by side, and when visual snapshots are intentionally updated, these images update with them.

### New session

New sessions open on **Stillwater** with extra room for your first prompt. Start typing on a keyboard, or tap the input on a touch screen. Select the folder name to change projects. The same composer returns to its usual size after Send. The lake stops animating then, and stays still if you prefer reduced motion or WebGL 2 is unavailable.

Use **Background** to adjust the scene, pick a photo, or choose Plain. **Done** saves preferences in this browser only; photos stay in memory until reload. For custom colors and effects, select **Customize with your agent**, copy the settings, and tell your agent what to change. Paste the returned JSON or open its file, preview it, then choose **Done** or **Cancel**. Nothing is sent to an agent automatically.

| Desktop | Mobile |
| --- | --- |
| ![pi-web new session desktop](tests/e2e/visual.spec.ts-snapshots/new-session-desktop.png) | ![pi-web new session mobile](tests/e2e/visual.spec.ts-snapshots/new-session-mobile.png) |

### Workspace Explorer

The Explorer uses the same session-scoped file tree and CodeMirror editor on every device. Desktop keeps the conversation and workspace side by side, while mobile switches to a focused editor view with a compact back control and touch-safe keyboard behavior.

| Desktop | Mobile |
| --- | --- |
| ![pi-web Workspace Explorer desktop](tests/e2e/visual.spec.ts-snapshots/workspace-explorer-desktop.png) | ![pi-web Workspace Explorer mobile](tests/e2e/visual.spec.ts-snapshots/workspace-explorer-mobile.png) |

### Diff review

| Desktop | Mobile |
| --- | --- |
| ![pi-web diff review desktop](tests/e2e/visual.spec.ts-snapshots/diff-review-desktop.png) | ![pi-web diff review mobile](tests/e2e/visual.spec.ts-snapshots/diff-review-mobile.png) |

### Session lanes

Pinned, Parked, and Bookmarks form a persistent session workspace. The same lane manager becomes a desktop drawer or mobile bottom sheet, with flat session rows, optional notes, bucket markers, timestamps, drag handles, and quick access to the Inspector Card.

| Desktop | Mobile |
| --- | --- |
| ![pi-web session lanes desktop](tests/e2e/visual.spec.ts-snapshots/session-lanes-desktop.png) | ![pi-web session lanes mobile](tests/e2e/visual.spec.ts-snapshots/session-lanes-mobile.png) |

### Git panel

Desktop uses a split master/detail layout; mobile switches between status, graph, diff, and commit detail views.

| Desktop | Mobile |
| --- | --- |
| ![pi-web Git commit diff viewer desktop](tests/e2e/visual.spec.ts-snapshots/git-diff-viewer-desktop.png) | ![pi-web Git commit diff viewer mobile](tests/e2e/visual.spec.ts-snapshots/git-diff-viewer-mobile.png) |

### Conversation tree

**Answer agent questions** in the composer. [Submit a choice or an allowed text answer](docs/native-harnesses.md#answer-an-agent-question) to the waiting turn without sending another prompt. Your draft stays separate. On supported Codex and Antigravity sessions, the model pill also shows the approval profile. Tap it to review **Approval profile** without granting permission.

**Edit** an earlier question without changing the conversation until you send. The composer tells you whether Send starts a new branch (Pi) or removes later messages (eligible Codex threads). **×** cancels and restores your unsent draft. Neither action undoes file changes. [Editing and recovery limits](docs/native-harnesses.md#correct-an-earlier-message).

Navigate even elaborate, nested pi session branches with a compact tree drawer. Alternate paths stay grouped beside their fork, globally packed graph lanes keep nested branch fans from colliding, and the highlighted current path remains easy to follow. The default view keeps tool noise hidden, while the full session structure remains available from the filter.

| Nested branches · Desktop | Nested branches · Mobile |
| --- | --- |
| ![pi-web conversation tree desktop](tests/e2e/visual.spec.ts-snapshots/conversation-tree-desktop.png) | ![pi-web conversation tree mobile](tests/e2e/visual.spec.ts-snapshots/conversation-tree-mobile.png) |

## Production build

```bash
npm run build
npm start
```

`npm start` serves the compiled `dist/` app and API from one process.

## Remote access

pi-web binds to localhost by default. Remote browser login—especially passkeys—needs a secure HTTPS origin. Keep the app on loopback behind a TLS-terminating reverse proxy or secure-networking proxy, set `PI_WEB_AUTH_ORIGIN` to the exact public origin, and restrict direct backend access. A loopback listener does not prove that the browser used plaintext HTTP because a TLS-terminating proxy also connects over loopback. Keeping the application listener on loopback also supports the scoped HTTP client used by server-side extensions; a direct non-loopback-only bind does not.

For example, Tailscale Serve can provide HTTPS while Node remains localhost-only:

```bash
PI_WEB_AUTH_ORIGIN=https://your-machine.your-tailnet.ts.net \
PI_WEB_CWD=/path/to/project \
HOST=127.0.0.1 \
PORT=8787 \
pi-web
```

In another terminal:

```bash
tailscale serve --bg http://127.0.0.1:8787
```

Open the configured HTTPS origin. On a new installation, follow the random, short-lived, single-use setup URL printed by `pi-web`; public HTTPS origins support remote password or passkey setup, while loopback/localhost origins additionally require a loopback peer. Legacy token configuration fails closed; unset it and run `pi-web auth recover` to migrate saved settings and create a replacement password/passkey setup URL. For exact proxy-header requirements, recovery commands, and alternative methods, follow the [authentication guide](docs/passkey-auth.md).

## Environment variables

- `HOST` - bind host, default `127.0.0.1`
- `PORT` - bind port, default `8787`
- `PI_WEB_AUTH_POLICY` - `authenticated` or deliberately `open`
- `PI_WEB_AUTH_METHODS` - comma-separated `passkey,password,external`; saved Settings configuration takes precedence after enrollment/configuration
- `PI_WEB_AUTH_MODE` - compatibility preset: `none`, `passkey`, or `external`
- `PI_WEB_AUTH_ORIGIN` - exact public origin for login/WebAuthn/CSRF and cookie security, including scheme and port; plain HTTP local sessions must explicitly set an `http://localhost...`, `http://127.x...`, or `http://[::1]...` origin while listening on loopback
- `PI_WEB_AUTH_RP_ID` - WebAuthn RP ID, defaults to origin hostname
- `PI_WEB_AUTH_TRUSTED_HEADER` - verified proxy identity header; requires a restricted backend
- `PI_WEB_AUTH_STORE` - authentication database path (default `~/.pi/agent/web/auth.json`); independent dev/production instances must use different paths, otherwise policy and revocation changes are shared live
- `PI_WEB_ALLOWED_HOSTS` - extra hostnames (comma-separated; a leading dot allows subdomains) that may receive open-policy access, trusted-header identity and Vite development requests. IP addresses, `localhost`, the `PI_WEB_AUTH_ORIGIN` hostname and this machine's hostname are always allowed; `*` disables the check. See [development server security](docs/dev-server-security.md)
- `PI_WEB_AUTH_PROXY_PEERS` - exact socket IPs trusted to supply one strictly parsed `X-Forwarded-Host` and a sanitized single-IP `X-Forwarded-For`; the proxy must overwrite caller headers and backend access must be restricted (unset by default)
- `PI_WEB_CWD` - project directory for the agent, default current directory
- `PI_WEB_HARNESSES` - ordered JSON list of bundled names or trusted absolute module paths, first entry is default (see [configuration](docs/native-harnesses.md))
- `PI_WEB_NO_SESSION=1` - use in-memory sessions only
- `PI_WEB_CHILD_HOST` - supervised child bind host, default `127.0.0.1`
- `PI_WEB_CHILD_PORT` - supervised child port, default `PORT + 1` (for example `8788` when `PORT=8787`)
- `PI_WEB_RESTART_GRACE_MS` - delay between child stop/start, default `250`

## Development architecture

The app is TypeScript end-to-end:

- `supervisor.ts` is a small stable dev supervisor that owns the public port and restarts the app server safely
- `server.ts` is the restartable app API/WebSocket server, run directly with `tsx`
- `src/main.ts` bootstraps the modular Vite frontend with HMR; see [docs/frontend-architecture.md](docs/frontend-architecture.md)
- in dev, `server.ts` embeds Vite middleware while `supervisor.ts` proxies API, WebSocket, and HMR traffic; Vite has no listener of its own, only authenticated requests reach it, and production never loads it ([development server security](docs/dev-server-security.md))
- `AGENTS.md` provides normal project-specific pi instructions when the target cwd is this repo

## Security

This app can drive Pi tools such as `bash`, `write`, and `edit`. Restrict network access and use authenticated access over HTTPS. Human logins share revocable browser sessions; named API tokens are separate machine credentials. See [security design, recovery, and migration](docs/passkey-auth.md). Keep development servers (`npm run dev`) on loopback and read [development server security](docs/dev-server-security.md) for the Vite threat model, hostname policy and the blast radius of a compromised process.
