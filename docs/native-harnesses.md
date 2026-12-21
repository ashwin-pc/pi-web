# Choose the agents pi-web can run

A **harness** runs a conversation. A **model** is a choice within that harness. Changing a model does not move the conversation to another agent.

A normal installation starts with Pi alone. You can instead run Codex, Antigravity, [your own harness](harness-authoring.md), or a combination. All use the same login, server, session list, composer and transcript. Compare [what works in each harness](harness-compatibility.md) before choosing one. **Started Antigravity conversations need their original live connection; pi-web cannot reopen them after a server restart.**

## Configure the host

Set `PI_WEB_HARNESSES` to a nonempty JSON array in the **server's** environment. The first entry is the default. Restart the whole instance after changing it. Examples for a POSIX shell:

```sh
PI_WEB_HARNESSES='["codex"]' pi-web
PI_WEB_HARNESSES='["antigravity","pi"]' pi-web
PI_WEB_HARNESSES='["pi","codex","antigravity"]' pi-web
PI_WEB_HARNESSES='["/opt/my-agent/plugin.mjs","codex"]' pi-web
```

- Use a bundled name (`pi`, `codex`, `antigravity`) or an absolute path to an operator-trusted module. **Modules execute inside the server with its permissions and environment.** Never load one from an untrusted project. Browser choices are registration IDs, never filenames or commands.
- An explicit list overrides `PI_WEB_MULTI_HARNESS=1`, a shorthand for all three examples, Pi first. With neither variable the list is `["pi"]`. No separate Antigravity switch is needed. Duplicate or invalid entries and unavailable defaults fail startup rather than silently switching agents. An unavailable secondary executable is not selectable. Detection does not establish protocol, login or model readiness.
- A normal npm install includes the Pi SDK. To omit it, use `npm install --omit=optional @ashwin-pc/pi-web` in a new local project and launch, for example, `PI_WEB_HARNESSES='["codex"]' ./node_modules/.bin/pi-web`. This omits **all** optional npm dependencies; use a normal `npm ci` for development. Selecting Pi again requires reinstalling with optional dependencies. Omitting Pi from the list skips its onboarding, SDK, session creation and extension discovery even if installed.
- Install and configure the native CLIs separately. The [Codex example](../examples/pi-web-harnesses/codex/plugin.ts) accepts **0.166.0** (installed CLI tested) and **0.155.0-alpha.16** (legacy fixture). Other versions fail closed. `PI_WEB_CODEX_COMMAND` defaults to `codex`; `PI_WEB_CODEX_ARGS` accepts a JSON string array. See [Antigravity](antigravity.md) for `agy` and managed or existing profile setup. Host-managed sessions require persistent identity and do not support `PI_WEB_NO_SESSION=1`.

## Try an isolated instance

Use a trusted machine, disposable workspace, unused ports and private data roots. From a checkout with Node 24+, run `npm ci` and `npm run build`. Check `codex --version` before starting this example:

```sh
root=$(mktemp -d)
mkdir -p "$root/web" "$root/pi" "$root/codex" "$root/work"
export PI_WEB_HOME="$root/web" PI_CODING_AGENT_DIR="$root/pi"
export CODEX_HOME="$root/codex" PI_WEB_CWD="$root/work"
export PI_WEB_HARNESSES='["pi","codex"]'
export PI_WEB_CODEX_COMMAND="$(command -v codex)"
export HOST=127.0.0.1 PORT=8887 PI_WEB_CHILD_PORT=8888
export PI_WEB_AUTH_ORIGIN=http://127.0.0.1:8887
npm run start:supervised
```

Use normal pi-web authentication. Fresh agent homes need their own configuration before inference. Keep the same directories for restart tests; temporary directories may be reclaimed by the OS. An existing agent home exposes that agent's login, history and settings to it. Separate storage is not an OS sandbox: tools may affect files outside the workspace.

## Start and continue a conversation

**New session** opens the ordinary composer. With multiple available agents, one picker beside the folder button lets you choose either setting before sending, without losing the draft. The browser remembers the last usable choice for new drafts, not the last conversation you visited. Once a conversation starts, its owner is fixed. There is no cross-agent history import.

- Use the existing [model and thinking controls](native-model-selection.md). Opening the Antigravity model picker can start the eventual session without a prompt. Saved selection intent survives expiry of that prepared process.
- Stop targets the active execution. An interrupt request isn't proof of termination. Only the owning session can answer an approval. The host offers only request-local native grants. Losing a browser alone does not cancel managed work or its pending decision.
- A managed conversation supports a local display name and up to 16 plain-text follow-ups. This is not steering. The queue survives browser reload, not server restart. It drains only after confirmed success and idle. Stop, failure and connection loss cancel the remainder.
- Codex can restore a stored conversation. If a live-only agent connection is lost, use **New session** to start over explicitly. Retiring an unsent draft does not delete provider history.

## Ownership, storage and rollback

`HarnessSessionService` routes shared operations to a `Harness`. The Pi plugin keeps its original SDK store, JSONL format, web IDs, viewer leases and extensions. Protocol drivers use `host.sessions(adapter)` for common routing, draft preparation, admission, queues, subscriptions, Stop and decisions. Codex and Antigravity use child processes and stdio, not new public listeners. Loaded managed sessions currently remain until disposal or shutdown.

- `GET /api/harnesses` returns `defaultHarnessId` and descriptors with capabilities and `deferred`. Creation accepts `harnessId` and `deferred`. `POST /api/session/selection` changes empty configuration; `POST /api/session/prepare-models` starts explicit setup. `GET /api/interactions?sessionId=…` recovers pending managed decisions. Reload old tabs before using these controls; an unguarded managed Stop is refused.
- `PI_WEB_HOME/pi-web-native-bindings.json` (fallback: agent directory; override: `PI_WEB_NATIVE_BINDINGS_FILE`) is the single-writer version-1 ledger. It holds web IDs, owner and native references, workspace, summaries including the start of the first message, names, timestamps, draft configuration, startup-draft marker, model intent and admission receipts. Keep it private. Native history stays with its agent. `native:<web-id>` is opaque, **not** a Pi file path. Existing Pi sessions need no migration.
- The browser saves the chosen ID in `pi-web.creation-harness.v1` and may save a pending first-message ID/text with the draft. Deferred admission is checkpointed before dispatch. An accepted client ID returns its receipt on duplicate submission. Uncertain sends are never replayed automatically. Inspect unresolved work before sending again. The ledger refuses new admissions at 4,096 IDs per conversation rather than dropping deduplication evidence.

**To roll back a registration**, finish active work, remove it from the ordered list and restart with a valid default. Keep the ledger and the native profile. Disabled IDs remain reserved; requests do not fall back to Pi or the new default. Re-enable the same driver and profile to recover resumable sessions. Returning to Pi alone requires the Pi dependencies and either `["pi"]` or both selection variables unset. Back up the ledger and pending drafts before downgrading the binary. Older writers cannot handle managed bookmarks or preserve every draft/receipt safeguard. Pi storage is independent.
