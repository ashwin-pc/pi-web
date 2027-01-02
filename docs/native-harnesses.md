# Choose the agents pi-web can run

A **harness** runs a conversation. A **model** is a choice within that harness. Changing a model does not move the conversation to another agent.

A normal installation starts with Pi alone. You can instead run Codex, Antigravity, [your own harness](harness-authoring.md), or a combination. All use the same login, server, session list, composer and transcript. Compare [what works in each harness](harness-compatibility.md) before choosing one. **Antigravity restart recovery is restricted to verified histories.**

## Configure the host

Set `PI_WEB_HARNESSES` to a nonempty JSON array in the **server's** environment. The first entry is the default. Restart the whole instance after changing it. Examples for a POSIX shell:

```sh
PI_WEB_HARNESSES='["codex"]' pi-web
PI_WEB_HARNESSES='["antigravity","pi"]' pi-web
PI_WEB_HARNESSES='["pi","codex","antigravity"]' pi-web
PI_WEB_HARNESSES='["/opt/my-agent/plugin.mjs","codex"]' pi-web
```

- Use a bundled name (`pi`, `codex`, `antigravity`) or an absolute path to an operator-trusted module. **Modules execute inside the server with its permissions and environment.** Never load one from an untrusted project. Browser choices are registration IDs, never filenames or commands.
- The [packaged installation index](../harnesses/installed.json) supplies the default `["pi"]` if the list is unset. **Replace absolute paths into the old `examples/pi-web-harnesses/` tree with the installed names `pi`, `codex` or `antigravity`**; those old paths now fail at startup. If you used the preview shorthand `PI_WEB_MULTI_HARNESS=1`, replace it with `PI_WEB_HARNESSES='["pi","codex","antigravity"]'` before restarting. The shorthand is no longer read. Duplicate or invalid entries and unavailable defaults fail startup rather than silently switching agents. An unavailable secondary executable is not selectable. Detection does not establish protocol, login or model readiness.
- A normal npm install includes the Pi SDK. To omit it, use `npm install --omit=optional @ashwin-pc/pi-web` in a new local project and launch, for example, `PI_WEB_HARNESSES='["codex"]' ./node_modules/.bin/pi-web`. This omits **all** optional npm dependencies; use a normal `npm ci` for development. Selecting Pi again requires reinstalling with optional dependencies. Omitting Pi from the list skips its onboarding, SDK, session creation and extension discovery even if installed.
- Install and configure the native CLIs separately. The [Codex adapter](../harnesses/codex/plugin.ts) accepts exactly **0.180.0** (pinned schemas and scripted peer), **0.166.0** (installed CLI tested) and **0.155.0-alpha.16** (legacy fixture). Other protocols fail closed. `PI_WEB_CODEX_COMMAND` defaults to `codex`; `PI_WEB_CODEX_ARGS` accepts a JSON string array. See [Antigravity](antigravity.md) for `agy` and managed or existing profile setup. Drivers using host-assigned web IDs require persistent identity and do not support `PI_WEB_NO_SESSION=1`.

When Codex is enabled with the default arguments or arguments starting with `app-server`, registration runs `--version` once (up to three seconds, 256 stdout bytes). A missing, unsupported or unverifiable CLI appears unavailable in `GET /api/harnesses` when another agent is the default. As with any unavailable default, if Codex is first, startup stops with the reason rather than falling back. Restart after changing the CLI. Only this startup check accepts a numeric build suffix and a single parenthesized channel, as in `0.180.0.1123 (stable)`. The corresponding app-server must still identify its protocol as `0.180.0`. Custom bridge arguments skip it. **Every connection still checks the exact `initialize` protocol**; availability does not guarantee authentication or inference. No prompt or thread is created by this check. Rolling back to a driver without the new profile requires a CLI it supports; do not reset native profiles or the bindings file.

The installation index lists only trusted package directories, in default-first order. Each directory owns `install.json` (startup dependencies, instance settings and optional onboarding) and `plugin.ts`. Selection imports only the requested drivers. A directory added next to them or in the conversation workspace is never a registration. Changing the index or startup metadata requires a full supervisor restart; an ordinary driver implementation update is child-side. Codex and Antigravity ship in `harnesses/` with their private process utilities in `_shared/`, not as server features or SDK exports. Pi still uses its existing local session implementation. All three register through the same `host.sessions()` call.

## Shared web guidance

Both native and indexed drivers receive the same `host.guidance` at registration. It describes artifacts, attachments when present, local conversation references, Markdown, Mermaid, and self-contained HTML previews. It also points to installed extension documentation. The provider still controls project instructions, tools and permissions. The host never adds the guidance to your messages.

- **Pi** appends it to the SDK system prompt for new and reopened sessions.
- **Codex** reads `config/read` for the thread's working directory before `thread/start`. It appends the guidance to existing `developer_instructions` in the start request only. If this optional read is refused or the configuration is ambiguous (including unresolved profiles), the driver leaves the instructions alone. Transport failures still stop setup. `thread/resume` keeps the original thread and its native context; pi-web does not replace its instructions.
- **Antigravity** uses [advertised append support](antigravity.md#web-guidance), never a prompt prefix. Other drivers decide how to deliver guidance through their own protocols.

Native agents may store instructions with a conversation. Updating or rolling back pi-web does not rewrite that history or convert past links. Start a new conversation for current instructions. A model may still choose a different output format. Inline previews require an actual artifact file and link.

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

**New session** opens the ordinary composer. With two to four selectable agents, tap an agent above the folder button to switch without losing the draft. Five or more selectable agents use a dropdown. Unavailable agents don’t count toward that limit. The browser remembers the last usable choice for new drafts, not the last conversation you visited. Once a conversation starts, its owner is fixed. There is no cross-agent history import.

- Use the existing [model and thinking controls](native-model-selection.md). Opening the Antigravity model picker can start the eventual session without a prompt. Saved selection intent survives expiry of that prepared process.
- Stop targets the active execution. An interrupt request isn't proof of termination. If Codex explicitly refuses Stop, the turn can ask new questions and you can press Stop again. Acknowledged or uncertain interrupts cannot be repeated while awaiting termination. Previously cancelled requests stay closed. Only the owning session can answer an approval. The host offers only request-local native grants. Closing the last browser does not by itself cancel a pending decision.
- Codex and Antigravity support a local display name and up to 16 plain-text follow-ups. This is not steering. The queue survives browser reload, not server restart. It drains only after confirmed success and idle. Stop, failure and connection loss cancel the remainder.
- Codex can restore a stored conversation. Antigravity can reopen [verified text and supported tool history](antigravity.md#verified-restart-recovery) from the same native profile. Some interrupted first turns can be verified independently; arbitrary interruptions and missing native results are not recoverable. A refused reopen never starts a replacement; choose **New session** to start over explicitly.

### Answer an agent question

When an agent asks a structured question, the composer switches to **Your answer**. Your chat draft stays separate and returns when the request is resolved. Fixed choices have no text box. If the agent allows a custom response, choose **Other** to type it. Text questions and editors show their own field directly.

On phones, **Back** and **Next** move between questions without sending anything. Choose **Submit answer** or **Submit answers** to reply to the waiting request. **Skip question** explicitly submits without a selection when allowed. Answers never become a new prompt or permission to run a tool.

**Cancel request** declines the request. For a blocking Codex question this also requests interruption of that turn. Use **Stop** to interrupt the active execution. A permission request instead shows the operation and its offered decisions.

- **Antigravity:** ACP forms, including multiple questions, checkboxes and free-form alternatives. If a version prints a recognized numbered question instead of requesting a form, answer it explicitly in the composer. [Details and limits](antigravity.md).
- **Codex 0.166.0 and 0.180.0:** supported non-secret `item/tool/requestUserInput` forms. The protocol is experimental. Availability depends on the agent’s existing mode and configuration; pi-web does not enable the tool. A native resolution retires the request even if a viewer still has it open.
- **Pi:** extension `select`, `input` and `editor` calls. Confirmations and permission selections stay separate. This does not install a questionnaire tool or convert terminal widgets.

Reloading or returning to the session retrieves **unresolved requests**, not a saved copy of unsent answers. The first valid reply settles the request for all viewers. The owning harness must still be running. Antigravity and Codex questions expire after ten minutes by default. An unanswered blocking Codex question also requests interruption of that turn when it expires. Pi questions default to two minutes unless the extension supplies its own timeout. A restart can lose pending requests. Do not enter secrets.

### Return to an approval

An approval that is already pending waits up to **seven days** by default. You can close the browser and return to the same session. Antigravity and Codex can start waiting with no browser connected. Pi needs a browser connected when the extension asks; otherwise the call returns its default immediately (deny for confirmation), with nothing to resume. The request and its original deadline remain with the live owner; the first valid response settles it for all viewers. Review the operation again before you approve it. Waiting is never consent, and expiry grants nothing.

An adapter or extension can specify a different timeout. Stop, cancellation, a native decision or loss of the agent connection can end the wait earlier. The session may stay busy and hold resources while waiting. This is not a persistent queue: restarting the server or agent can lose a pending decision.

### Change approval mode

Tap the **model pill** in the composer, on a new or existing supported session. Its second line shows the approval profile, or **Approvals** before discovery. On phones, search and models appear first. The filter icon reveals provider, favorites and refresh controls. Use **Approval profile** below the list; **Policy details** explains the selected mode. A pending change is marked **Next** and the picker distinguishes it from the current policy. On a new draft, opening the control can start the agent to discover its actual options without sending a prompt. Simply visiting a draft does not. The profile is shared with this session’s other viewers, not a default for new sessions. Changes require an idle session. Opening the menu never selects a profile or answers a pending decision.

- **Antigravity**: [advertised modes](antigravity.md#approvals-and-execution-time) apply immediately. Accept edits does not approve every command.
- **Codex 0.166.0 and 0.180.0**: Untrusted, On request and Never ask apply at the next `turn/start` and affect subsequent turns. Never ask can cause an action requiring approval to fail; it does not relax the sandbox or change the reviewer. Granular policies can be observed, not authored here. Codex owns the effective thread settings.
- **Pi** and drivers without policy support have no selector. No UI policy silently grants permission for a pending request.

`POST /api/session/approval-mode` requires the session ID, current opaque policy revision and offered mode ID. A stale selection, busy execution or queued follow-up is rejected. Preselected draft modes and pending turn changes are held in server memory only; a server restart can drop them. Recheck the current setting after a restart. Switching the draft’s agent or workspace clears its selection. No grants or policy defaults are written to the binding ledger.

### Correct an earlier message

In **Pi**, choose **Edit** on a user message (long-press on touch), or **Edit from here** in the conversation tree. This immediately navigates to before that prompt and loads its text into the ordinary composer. Sending starts a new branch; the original branch remains available in the tree. Navigation can be vetoed or redirected by an SDK extension. File changes, tool effects and external actions are not undone.

The shared protocol driver does not expose earlier-message Edit, including for Codex and Antigravity. A driver's standalone native rewind capability is not a browser or HTTP operation. Continue, Rerun and Summarize & jump remain Pi-specific tree actions.

## Ownership, storage and rollback

Every module registers once with `host.sessions(driver)`. The first entry must be available. It selects the landing session and New, **never** the owner of an existing ID. The [router](../server/harnesses/ownership.ts) checks durable bindings and reserved IDs first. Otherwise, exactly one provider index must confirm ownership without opening the session. No claim means not found; a conflict or disabled binding means no dispatch. Legacy New may ignore an unknown source as a folder hint; this never opens or continues the missing conversation.

- **Provider-assigned IDs.** Pi uses its existing index and JSONL files. Pi sessions, IDs, extension discovery, viewer leases and history need no migration. Removing an indexed provider leaves its sessions in its own store. Give independent indexes disjoint ID spaces.
- **Host-assigned IDs.** Codex and Antigravity use the host's draft, admission and queue services and their own histories, via local child processes and stdio. No new public listener is required. Loaded owners can remain until disposal or shutdown.

- `GET /api/harnesses` returns `defaultHarnessId` and descriptors with capabilities and `deferred`. Creation accepts `harnessId` and `deferred`. `POST /api/session/selection` changes empty configuration; `POST /api/session/prepare-models` starts explicit setup. `GET /api/interactions?sessionId=…` lists pending questions and approvals from the live owner. `POST /api/interactions/respond` answers one [specific request](harness-authoring.md). No endpoint copies the native transcript into host storage. Reload old tabs before using these controls; Stop for a protocol driver needs an execution guard.
- Files browsing never starts a cold owner. Native artifact associations require a live owner: after a server restart, session associations are empty and folder artifacts appear unlinked until the conversation is explicitly reopened. Pi associations remain readable from saved history.
- `PI_WEB_HOME/pi-web-native-bindings.json` (fallback: agent directory; override: `PI_WEB_NATIVE_BINDINGS_FILE`) is a private, single-writer ledger. It holds web IDs, owner and native references, workspace, summaries including the start of the first message, names, timestamps, draft configuration, startup-draft marker, model intent and admission receipts. Keep it private. Native history stays with its agent. `native:<web-id>` is opaque, **not** a Pi file path. Existing Pi sessions need no migration.
- Optional `nativeSession.replayWitness` stores a bounded replay digest, not a transcript copy. There is no bulk migration. A verified interrupted first turn can acquire a digest on explicit reopen. Older versions cannot open the new tool or interruption digests. No staged Edit targets or destructive replacement routes are exposed. Ordinary drafts remain shared; question answers remain separate from the parked chat draft. Refresh existing tabs after upgrading; stale replacement requests are refused, never appended as ordinary prompts. Existing `pi-web-staged-edits-v1` tab storage is ignored, not automatically submitted or migrated. Existing ledger `editReceipts` are retained only as legacy safety evidence: their IDs cannot be reused as ordinary-send receipts, and they cannot authorize interrupted-first-turn recovery. No new replacement receipts are written.
- The browser saves the chosen ID in `pi-web.creation-harness.v1`. For a deferred first Send, it keeps the pending ID and text with the session draft, including any attachment references and quote IDs. Older drafts without these optional fields still load. This path uses the session's matching creation receipt, not the temporary `/api/prompt/receipt` cache for ordinary sends. Neither path automatically resubmits a prompt.
- The host checkpoints dispatch before sending. If setup fails before the adapter returns or registers a handle, no prompt has been passed to the driver. The same draft becomes editable again with a fresh revision, so a queued stale Send cannot repeat setup. This does not unlock older uncertain records or cases where a handle was handed to the host. An accepted client ID returns its receipt on duplicate submission. If the agent explicitly refuses a prompt before starting it, only that checkpoint is released. Review the conversation and send again deliberately. A timeout, uncorrelated receipt or lost connection does not prove refusal. The live owner can confirm a pending send later by reporting that exact execution's terminal result. Even if the turn starts after the timeout, its final user item can link the terminal result by the same client ID and native turn. Idle alone is not proof. Direct-created legacy sessions without a caller-supplied ID get a correlation ID, removed on live confirmation. The ledger refuses new admissions at 4,096 IDs per conversation rather than dropping deduplication evidence.

### If a Send is uncertain

Do not resend. Reopen the same conversation. Opening a saved URL, including viewer bootstrap or reconnect, is also an open. An idle, resumable owner can prove a **single pending** submission using the exact client message ID and a unique native user turn. Codex 0.166.0 and 0.180.0 use `thread/read` with full turns. On a match the host persists acceptance and allows the next deliberate Send. Acceptance proves admission, not a successful result. Listing sessions or browsing Files does not perform this recovery. Text similarity, elapsed time, missing history and a disconnected agent prove nothing. With no authoritative match the lock stays in place; there is no manual override, automatic retry or replacement conversation. New pending sends carry a bounded `pendingPromptId` until confirmation or refusal. Older pending first sends are recognizable, but later receipts from an older build without that marker might represent an earlier-message replacement. They stay locked even on a native ID match. This is separate from [Antigravity interrupted-history verification](antigravity.md#verified-restart-recovery).

### Upgrade and rollback

1. Finish work and pending decisions and check for live-only sessions first. A restart can lose them. Stop the old instance completely before starting another writer. Keep the ledger, native profiles, directories and agent versions together; do not use a rolling upgrade against shared state.
2. This preview reads ledger versions 1 and 2. Reading alone does not rewrite v1. The next write, including creation of a landing draft, atomically writes v2. An existing Pi-only installation needs no conversion. New drafts use a reserved UUIDv8 range (`d3660000-…-8…`), so a retired, unmaterialized draft with no receipts can be removed while its URL stays retired. Old UUIDv4 tombstones, active drafts, materialized sessions, disabled bindings and receipts remain. This is not a cap on real conversations or unsent drafts.
3. **Configuration rollback:** remove a registration and restart with a valid first entry. Disabled ledger IDs stay reserved. Restore the same registration and profile to reopen supported sessions. To return to Pi only, install its dependencies and use `["pi"]` or unset the list.
4. **Binary rollback after a v2 write:** use only a tested build that reads and preserves v2 and reserves the same UUIDv8 range on every lookup. The original v1-only preview is **not** a rollback build: it refuses v2 and cannot protect compacted bookmarks. If no compatible build is available, keep the current binary. Never change the version number by hand, restore an old ledger over newer admissions, or rewind native history to match a backup. Start only one writer and reload existing clients.
