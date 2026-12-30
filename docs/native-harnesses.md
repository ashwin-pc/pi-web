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
- Stop targets the active execution. An interrupt request isn't proof of termination. If Codex explicitly refuses Stop, the turn can ask new questions and you can press Stop again. Acknowledged or uncertain interrupts cannot be repeated while awaiting termination. Previously cancelled requests stay closed. Only the owning session can answer an approval. The host offers only request-local native grants. Losing a browser alone does not cancel managed work or its pending decision.
- A managed conversation supports a local display name and up to 16 plain-text follow-ups. This is not steering. The queue survives browser reload, not server restart. It drains only after confirmed success and idle. Stop, failure and connection loss cancel the remainder.
- Codex can restore a stored conversation. Antigravity can reopen [verified text and supported tool history](antigravity.md#verified-restart-recovery) from the same native profile. Some interrupted first turns can be verified independently; arbitrary interruptions and missing native results are not recoverable. A refused reopen never starts a replacement; choose **New session** to start over explicitly.

### Answer an agent question

When an agent asks a structured question, the composer switches to **Your answer**. Your chat draft stays separate and returns when the request is resolved. Fixed choices have no text box. If the agent allows a custom response, choose **Other** to type it. Text questions and editors show their own field directly.

On phones, **Back** and **Next** move between questions without sending anything. Choose **Submit answer** or **Submit answers** to reply to the waiting request. **Skip question** explicitly submits without a selection when allowed. Answers never become a new prompt or permission to run a tool.

**Cancel request** declines the request. For a blocking Codex question this also requests interruption of that turn. Use **Stop** to interrupt the active execution. A permission request instead shows the operation and its offered decisions.

- **Antigravity:** ACP forms, including multiple questions, checkboxes and free-form alternatives. If a version prints a recognized numbered question instead of requesting a form, answer it explicitly in the composer. [Details and limits](antigravity.md).
- **Codex 0.166.0:** supported non-secret `item/tool/requestUserInput` forms. The protocol is experimental. Availability depends on the agent’s existing mode and configuration; pi-web does not enable the tool. A native resolution retires the request even if a viewer still has it open.
- **Pi:** extension `select`, `input` and `editor` calls. Confirmations and permission selections stay separate. This does not install a questionnaire tool or convert terminal widgets.

Reloading or returning to the session retrieves **unresolved requests**, not a saved copy of unsent answers. The first valid reply settles the request for all viewers. The owning harness must still be running. Native questions expire after ten minutes by default; Pi questions default to two minutes unless the extension supplies its own timeout. A restart can lose pending requests. Do not enter secrets.

### Return to an approval

An approval that is already pending waits up to **seven days** by default. You can close the browser and return to the same session. Antigravity and Codex can start waiting with no browser connected. Pi needs a browser connected when the extension asks; otherwise the call returns its default immediately (deny for confirmation), with nothing to resume. The request and its original deadline remain with the live owner; the first valid response settles it for all viewers. Review the operation again before you approve it. Waiting is never consent, and expiry grants nothing.

An adapter or extension can specify a different timeout. Stop, cancellation, a native decision or loss of the agent connection can end the wait earlier. The session may stay busy and hold resources while waiting. This is not a persistent queue: restarting the server or agent can lose a pending decision.

### Change approval mode

Tap the **model pill** in the composer, on a new or existing supported session. Its second line shows the approval profile, or **Approvals** before discovery. On phones, search and models appear first. The filter icon reveals provider, favorites and refresh controls. Use **Approval profile** below the list; **Policy details** explains the selected mode. A pending change is marked **Next** and the picker distinguishes it from the current policy. On a new draft, opening the control can start the agent to discover its actual options without sending a prompt. Simply visiting a draft does not. The profile is shared with this session’s other viewers, not a default for new sessions. Changes require an idle session. Opening the menu never selects a profile or answers a pending decision.

- **Antigravity**: [advertised modes](antigravity.md#approvals-and-execution-time) apply immediately. Accept edits does not approve every command.
- **Codex 0.166.0**: Untrusted, On request and Never ask apply at the next `turn/start` and affect subsequent turns. Never ask can cause an action requiring approval to fail; it does not relax the sandbox or change the reviewer. Granular policies can be observed, not authored here. Codex owns the effective thread settings.
- **Pi** and drivers without policy support have no selector. No UI policy silently grants permission for a pending request.

`POST /api/session/approval-mode` requires the session ID, current opaque policy revision and offered mode ID. A stale selection, busy execution or queued follow-up is rejected. Preselected draft modes and pending turn changes are held in server memory only; a server restart can drop them. Recheck the current setting after a restart. Switching the draft’s agent or workspace clears its selection. No grants or policy defaults are written to the binding ledger.

### Correct an earlier message

Choose **Edit** on a user message (long-press on touch). The composer shows what Send will do. Until you send, the edit is a local draft: nothing moves in the conversation, even if you switch sessions or reload the tab. **× (Cancel edit)** brings back your previous draft. On **Send**, the agent receives the preceding context and the corrected text, not the selected turn or later messages. Neither mode undoes file changes, tool effects or external actions. Only plain text is sent; edits cannot queue, invoke commands or resend attachments. If the conversation has changed, review it and select the message again.

- **Pi** — “Send starts a new branch.” The same staging applies to **Edit from here** in the conversation tree, including inactive branches. Only Send asks the SDK to move to the parent and submit. You can revisit the original branch. If SDK preflight rejects the prompt, pi-web attempts to restore the original position only while it still owns the unchanged destination. An extension can veto or redirect navigation. Explicit Continue, Rerun and Summarize & jump are separate operations.

- **Codex 0.166.0** — “Send removes later messages.” The discarded path is not kept as a branch. Rewind and dispatch are separate operations: inspect the conversation after a failure before resubmitting. Codex uses paginated storage for new persistent threads. Only eligible plain-text turns in complete, idle paginated histories support Edit. Legacy threads are not converted. Keep a **single writer** per native thread: the adapter checks authoritative history immediately before `thread/revert` and the exact retained prefix afterward, but the native API has no atomic expected-head check against other processes.
- **Antigravity 1.5.14** can load a whole session, not rewind it; Edit is unavailable. A custom driver can implement [replacement without branching](harness-authoring.md#optional-history-operations).

## Ownership, storage and rollback

`HarnessSessionService` routes shared operations to a `Harness`. The Pi plugin keeps its original SDK store, JSONL format, web IDs, viewer leases and extensions. Protocol drivers use `host.sessions(adapter)` for common routing, draft preparation, admission, queues, subscriptions, Stop and decisions. Codex and Antigravity use child processes and stdio, not new public listeners. Loaded managed sessions currently remain until disposal or shutdown.

- `GET /api/harnesses` returns `defaultHarnessId` and descriptors with capabilities and `deferred`. Creation accepts `harnessId` and `deferred`. `POST /api/session/selection` changes empty configuration; `POST /api/session/prepare-models` starts explicit setup. `GET /api/interactions?sessionId=…` lists pending questions and approvals from the live owner. `POST /api/interactions/respond` answers one [specific request](harness-authoring.md#questions-and-approvals). These endpoints do not add a transcript or require a data migration. Reload old tabs before using these controls; an unguarded managed Stop is refused.
- Files browsing never starts a cold owner. Native artifact associations require a live owner: after a server restart, session associations are empty and folder artifacts appear unlinked until the conversation is explicitly reopened. Pi associations remain readable from saved history.
- `PI_WEB_HOME/pi-web-native-bindings.json` (fallback: agent directory; override: `PI_WEB_NATIVE_BINDINGS_FILE`) is the single-writer version-1 ledger. It holds web IDs, owner and native references, workspace, summaries including the start of the first message, names, timestamps, draft configuration, startup-draft marker, model intent and admission receipts. Keep it private. Native history stays with its agent. `native:<web-id>` is opaque, **not** a Pi file path. Existing Pi sessions need no migration.
- Optional `nativeSession.replayWitness` and `editReceipts` store a bounded replay digest and fingerprints of accepted replacement requests, not a copy of the transcript. There is no bulk migration. A verified interrupted first turn can acquire a digest on explicit reopen. Older versions cannot open the new tool or interruption digests. `GET /api/messages` can include a per-snapshot `editTargets` map. Pi marks its targets with `effect: "branch"`; managed targets default to replacement. `GET /api/session/tree/edit` reads the original Pi prompt and current target for one tree entry, without navigating. `POST /api/prompt/edit` requires the target, current session, unique client message ID and corrected text. The owner validates the effect, not the browser. Older clients can still call explicit navigation; refresh already-open clients to get deferred Pi Edit. A staged edit and the prior text are tab-local in `sessionStorage` (`pi-web-staged-edits-v1`), or memory-only if unavailable. Reload the same tab to recover an unsent edit. Closing it discards the staged edit; ordinary drafts remain shared.
- The browser saves the chosen ID in `pi-web.creation-harness.v1` and may save a pending first-message ID/text with the draft. The host checkpoints dispatch before sending. If setup fails before the adapter returns or registers a handle, no prompt has been passed to the driver. The same draft becomes editable again with a fresh revision, so a queued stale Send cannot repeat setup. This does not unlock older uncertain records or cases where a handle was handed to the host. An accepted client ID returns its receipt on duplicate submission. If the agent explicitly refuses a prompt before starting it, only that checkpoint is released. Review the conversation and send again deliberately; a preceding Codex rewind is **not** undone. A timeout, uncorrelated receipt or lost connection does not prove refusal. The live owner can confirm a pending send later by reporting that exact execution's terminal result. Even if the turn starts after the timeout, its final user item can link the terminal result by the same client ID and native turn. Idle alone is not proof. Without correlated evidence, including after a restart that lost it, the send remains locked; there is no manual override or automatic replay. Direct-created legacy sessions without a caller-supplied ID get a temporary correlation ID, removed on confirmation. The ledger refuses new admissions at 4,096 IDs per conversation rather than dropping deduplication evidence.

**To roll back a registration**, finish active work, remove it from the ordered list and restart with a valid default. Keep the ledger and the native profile. Disabled IDs remain reserved; requests do not fall back to Pi or the new default. Re-enable the same driver and profile to recover resumable sessions. Returning to Pi alone requires the Pi dependencies and either `["pi"]` or both selection variables unset. Back up the ledger and pending drafts before downgrading the binary. Older writers cannot handle all managed bookmarks or preserve every draft/receipt safeguard. Downgrading cannot restore discarded turns; keep the original agent profile and verify support for its storage mode. Pi storage is independent.
