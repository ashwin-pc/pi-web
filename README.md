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
- Shared UI guidance: every harness receives the same conventions for artifacts, links, attachments and rich replies
- Code-review friendly: inspect tool output, edits, Git status, commits, and diffs
- Session-oriented: organize ongoing work with reorderable pinned tabs, drawers, colors, filters, metadata, and conversation navigation
- Rich output: preview artifacts and open Mermaid diagrams in a full-screen viewer

## What changed in 0.6.1?

0.6.1 updates pi-web's bundled Pi runtime to Pi 0.87.1. No separate global Pi installation is required.

See the [0.6.1 release notes](docs/releases/0.6.1.md). For the preceding feature release, see [0.6.0](docs/releases/0.6.0.md).

## Install

Requires Node.js 24 or newer and Git 2.44 or newer. A normal npm installation includes Pi. The bundled Codex and Antigravity drivers need their respective CLIs. For an [installation without Pi](docs/native-harnesses.md#configure-the-host), omit optional dependencies and select a non-Pi harness.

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

Run `/login` inside that terminal CLI, complete provider authentication, then exit Pi. pi-web uses the same local provider credentials. Separately, use pi-web's browser sign-in and **Preferences → Security** to control access to the web application. See [authentication and recovery](docs/passkey-auth.md) for browser setup, migration, and recovery.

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

The session UI is built for small screens first, then scales up to desktop. Sessions are kept in **windows**. A new installation starts with three, **Pinned**, **Parked** and **Bookmarks**, and they are ordinary: rename them, give them another icon, delete them, or add your own with the "+" beside the window tabs. One window always remains.

The tab bar shows one window at a time, and the window tabs at the bottom of the session overview switch it. The overview's Board view lays every window out as a column, so sessions can be dragged from one window to another. Moving a session or starting a new one never changes the window in front. The setting "Keep new sessions in the window" decides whether a new session stays in the window in front or opens as a loose tab.

Right-click a session—or long-press it on touch devices—to open the Inspector Card and change its window, bucket, or optional note. Wherever a window is chosen, one list shows them all; with many windows it scrolls and can be narrowed by typing. Keyboard shortcuts cover keeping the open session in the window in front or removing it (`Ctrl/Cmd+Shift+P`), and moving through that window's sessions (`Ctrl/Cmd+Shift+←/→`, `[` and `]`, or `1`–`9`).

### Keyboard first

Most daily actions have a key, and every key is easy to find:

- **`Ctrl/Cmd+K` searches every action and session.** Type a few letters and press Enter to run an action or jump to a session by name. Each action shows its shortcut, so the search teaches the keys as you use it. On touch screens the same search is in the launcher menu, or press and hold the launcher.
- **`?` (or `Ctrl/Cmd+/`) lists every shortcut**, grouped and filterable. Button tooltips show the same keys.
- **Chords work while you type**: send from anywhere with `Ctrl/Cmd+Enter`, stop a response with `Ctrl/Cmd+.`, change the folder of a new session with `Ctrl/Cmd+D`, attach files with `Ctrl/Cmd+U`, choose a model with `Ctrl/Cmd+Shift+M`.
- **Single keys work while you read**: `.` comments on selected text or focuses the composer, `/` starts a slash command, and `G`, `F`, `T`, `I` and `O` open the changes in git, Files, the conversation tree, session details and the session overview. Single keys never act while a text field has focus, and can be turned off in shortcut help.
- **Extensions bring their own keys.** A panel or a dictation extension declares its shortcut on its contribution; pi-web lists it in shortcut help and the search without any change to core.

The full list and the extension contract are in [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md).

### Cross-session references

Copy a saved message or session link and paste it into another conversation. Markdown links such as `[Decision](/?sessionId=<id>&entryId=<entry-id>)` render as chat-icon citations and open the session at that message. If the message is outside the visible transcript, the UI shows a bounded read-only quote with links to the saved message and its session, without changing branches. With the session-orchestrator extension installed, an agent reads a reference with the `sessions` tool's `read` action, which accepts a session ID or a copied link in `id` and an optional `tail` for short session excerpts; links require the instance's usual access.

### Files

One panel holds every file: what the session made, what is on the machine, and what git sees as changed. All three views open a file in the same viewer, as a preview, as source, or as a diff.

- **Session** lists the artifacts of this session, newest first, under the request that led to them. The files a reply links come first; files the agent only used on the way are folded away. **Show in conversation** goes to the message a file came from. **All sessions here** lists the artifacts of every session in the folder, and the ones no session links. Nothing extra is recorded for this: it is read from the saved conversations, so it also works for old sessions.
- **Browse** shows the whole machine as a tree or as columns, with changed and ignored files marked and the branch of each repository. Search finds files below the folder; typing a path such as `/etc` or `~/notes` goes there.
- **Changes** shows uncommitted changes and history; see [Git](#git-status-graph-and-commit-diffs).

The panel opens on Session when the session has linked something, otherwise on Browse, and then on the view chosen last for that session. A file gets nearly the whole height: beside the list, everything else fits in one row, and the list can be hidden. On a small screen the list and the viewer take turns, and the three views are below the list. A swipe goes to the next file, from a file in the list to its message, or up a column.

The source view is a CodeMirror editor with syntax highlighting, search, line wrapping and adjustable text. A file with unsaved changes stays open while others are viewed, also in another session.

**Only files in the session's folder can be edited.** Everything else is view-only: the server refuses to write outside that folder, also through a symlink. It can read every file its user account can read, just as the agent can, so [access to pi-web](docs/passkey-auth.md) is access to those files. A page from outside the artifacts folder is served in a sandbox and cannot act as pi-web. The server also detects binary and oversized files, writes atomically, and uses revisions to prevent silently overwriting changes made elsewhere.

### Diffs and tool review

A shared diff viewer supports side-by-side or stacked layouts with intraline highlighting. It is used by both edit tool cards and Git diffs, so code review feels consistent across agent changes and repository history.

### Git status, graph, and commit diffs

The **Changes** view of the Files panel (`G`) shows repo status, commit history, per-file diffs and per-commit diffs, and syncs with `fetch --prune origin` followed by `pull --rebase --autostash origin <branch>`. It inspects the selected repository without recursively executing Git inside its submodule worktrees; dirty submodule worktrees are ignored while changed gitlink commits remain visible. An initialized submodule can still be selected as a repository and inspected directly with the same hardening.

Existing Sync can execute a child repository's clean filter in some submodule layouts. That risk predates this PR. PR #266 implements workspace trust, but does not gate Git Sync. A separate follow-up can use its trust model so untrusted workspaces refuse Sync or neutralize their filters, while trusted workspaces retain normal Sync behavior. PR #258 does not add that integration.

### Shared web UI guidance

Every [harness](docs/harness-authoring.md) receives the same [web guidance](contexts/web-ui.md). For example, an agent can save `.pi/web/artifacts/demo.html` in the conversation folder and reply with `[Open demo](/api/artifacts/demo.html)` to show an interactive preview. Ordinary workspace links are not automatically converted. [Instruction support varies by agent](docs/native-harnesses.md#shared-web-guidance); start a new conversation to pick up changes on agents that keep their original instructions.

Bundled Pi extensions add Pi-specific defaults, including automatic session naming from the first prompt.

### pi-web extensions

pi-web supports browser-specific extensions in `.pi/web/extensions` and `~/.pi/web/extensions`. These use pi's extension runtime and a typed contribution API for footers, actions, panels, settings, artifact previews, and Git tabs.

Trusted server-side extensions can also use core-managed, short-lived HTTP clients whose routes and session targets are checked by pi-web. These capabilities reduce credential exposure but do not sandbox installed extension code. See [pi-web extensions](docs/pi-web-extensions.md) and [scoped extension HTTP](docs/extension-http.md), including the bundled [multi-agent session orchestrator](examples/pi-web-extensions/session-orchestrator.ts).

## Screenshots

The README references the same deterministic Playwright visual snapshots used by `tests/e2e/visual.spec.ts`. Desktop and mobile captures are shown side by side, and when visual snapshots are intentionally updated, these images update with them.

### New session

New sessions open with a lightweight animated empty state and a compact working-directory control. The visual baseline waits for the animation’s settled final frame so screenshot comparisons stay deterministic.

| Desktop | Mobile |
| --- | --- |
| ![pi-web new session desktop](tests/e2e/visual.spec.ts-snapshots/new-session-desktop.png) | ![pi-web new session mobile](tests/e2e/visual.spec.ts-snapshots/new-session-mobile.png) |

### Files

Desktop keeps the conversation, the list and the file side by side. On a phone the list and the file take turns.

| Desktop | Mobile |
| --- | --- |
| ![pi-web Files panel desktop](tests/e2e/visual.spec.ts-snapshots/workspace-explorer-desktop.png) | ![pi-web Files panel mobile](tests/e2e/visual.spec.ts-snapshots/workspace-explorer-mobile.png) |

### Diff review

| Desktop | Mobile |
| --- | --- |
| ![pi-web diff review desktop](tests/e2e/visual.spec.ts-snapshots/diff-review-desktop.png) | ![pi-web diff review mobile](tests/e2e/visual.spec.ts-snapshots/diff-review-mobile.png) |

### Session lanes

Windows form a persistent session workspace; Pinned, Parked, and Bookmarks are the three a new installation starts with. The same lane manager becomes a desktop drawer or mobile bottom sheet, with flat session rows, optional notes, bucket markers, timestamps, drag handles, and quick access to the Inspector Card.

| Desktop | Mobile |
| --- | --- |
| ![pi-web session lanes desktop](tests/e2e/visual.spec.ts-snapshots/session-lanes-desktop.png) | ![pi-web session lanes mobile](tests/e2e/visual.spec.ts-snapshots/session-lanes-mobile.png) |

### Changes and history

| Desktop | Mobile |
| --- | --- |
| ![pi-web Git commit diff viewer desktop](tests/e2e/visual.spec.ts-snapshots/git-diff-viewer-desktop.png) | ![pi-web Git commit diff viewer mobile](tests/e2e/visual.spec.ts-snapshots/git-diff-viewer-mobile.png) |

### Conversation tree

**Answer agent questions** in the composer. [Submit a choice or an allowed text answer](docs/native-harnesses.md#answer-an-agent-question) to the waiting turn without sending another prompt. Your draft stays separate. Pi extensions use the same answer form instead of browser pop-ups. [Pending approvals](docs/native-harnesses.md#return-to-an-approval) wait up to seven days by default, even if the last tab closes. On supported Codex and Antigravity sessions, the model pill also shows the approval profile. Tap it to review **Approval profile** without granting permission.

In Pi, **Edit** an earlier question immediately moves the conversation to before that prompt and loads it into the composer. Send creates a new branch; the original remains in the tree. Codex and Antigravity do not expose earlier-message Edit. File changes are not undone. [Editing and recovery limits](docs/native-harnesses.md#correct-an-earlier-message).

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
- `PI_WEB_HARNESSES` - ordered JSON list of bundled names or trusted absolute module paths, first entry is the default for New, never for an existing conversation (see [configuration](docs/native-harnesses.md) and [upgrade and rollback](docs/native-harnesses.md#upgrade-and-rollback))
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

## Preferences and System status

The session drawer footer separates configuration from status. **Preferences** contains appearance, workflow, extension settings, and **Security** management. Its search finds individual controls and extension fields. **System status** opens from the live status chip: expand Connection, Server, Extensions, Devices, or Diagnostics to inspect them. Server restart asks for confirmation; extension errors can be retried with Reload. Devices are read-only here; manage credentials and sign-outs in Preferences → Security. On touch screens, drag the status header down to dismiss it, or use Close.

## Security

This app can drive Pi tools such as `bash`, `write`, and `edit`. Restrict network access and use authenticated access over HTTPS. Human logins share revocable browser sessions; named API tokens are separate machine credentials. See [security design, recovery, and migration](docs/passkey-auth.md). Keep development servers (`npm run dev`) on loopback and read [development server security](docs/dev-server-security.md) for the Vite threat model, hostname policy and the blast radius of a compromised process.
