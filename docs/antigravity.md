# Antigravity harness

Antigravity uses ACP **v1**. After a server restart, pi-web can restore [verified text and supported tool conversations](#verified-restart-recovery), not arbitrary histories. Use the same [startup list](native-harnesses.md) as for any other harness: `PI_WEB_HARNESSES='["antigravity"]'` runs it alone, without Pi. The first entry is the default. No agent-specific enable flag is required.

## Local verification and launch notes

Tested with **agy 1.5.14**. The adapter negotiates **ACP protocolVersion 1**. An isolated, network-confined ACP metadata probe verified model and reasoning selection without a prompt. A separate test runs the installed agent with a synthetic local Gemini endpoint through a real pi-web restart. Neither test uses a live model or a personal profile.

The [packaged plugin](../harnesses/antigravity/plugin.ts) registers the driver through `host.sessions`. The empty screen explains the restart restrictions using `lifecycle.coldOpen`, even when no agent picker is needed.

Before launching the [normal app](native-harnesses.md), add these trusted settings in the same shell. The parent directory must exist, but do **not** pre-create the managed profile directory:

```sh
export PI_WEB_HARNESSES='["antigravity"]'
export PI_WEB_ANTIGRAVITY_COMMAND="$(command -v agy)"
export PI_WEB_ANTIGRAVITY_GEMINI_DIR="$HOME/.pi-web-antigravity"
```

A fresh managed profile needs the user's normal native authentication setup; this host never signs in automatically.

## Web guidance

When `initialize` advertises `agentCapabilities.sessionCapabilities.systemPrompt` as an object, pi-web uses [ACP append mode](https://agentclientprotocol.com/protocol/v1/session-setup#system-prompt) on `session/new` and `session/load`. It never selects override. Otherwise, if the peer explicitly advertises `_meta.antigravity.systemPrompt.append: true` under `agentCapabilities` (observed on 1.5.14), pi-web sends the same text as `_meta.antigravity.systemPrompt.append` **only on `session/new`**. Some versions [stack duplicate instructions on load](https://github.com/robbin/paseo-antigravity/issues/19). Persistence across reload, compaction and upgrades depends on the agent; older sessions may not have the guidance. The vendor extension's [classification and metering](https://github.com/google-antigravity/antigravity-cli/issues/2037) are not verified by pi-web.

Without either capability, startup continues without this extra context. A rejected setup is not retried automatically. No instructions are sent through `session/prompt` or `session/list`.

## Trusted startup configuration

All configuration is captured at server startup, never accepted from browser requests:

- `PI_WEB_ANTIGRAVITY_COMMAND`: executable (default `agy`).
- `PI_WEB_ANTIGRAVITY_ARGS`: JSON string array of trusted prefix arguments (default `["acp"]`). Malformed JSON or non-string elements reject startup.
- `PI_WEB_ANTIGRAVITY_PROFILE_MODE`: `managed` (default when unset) or explicit `existing`. Other values reject startup; no automatic fallback.
- `PI_WEB_ANTIGRAVITY_GEMINI_DIR`: canonical absolute Gemini root (managed default `~/.pi-web-antigravity`).
- `PI_WEB_ANTIGRAVITY_APP_DATA_DIR`: safe single relative app-data segment.
- `PI_WEB_ANTIGRAVITY_CLI_DIR_NAME`: safe single relative CLI directory segment.
- `PI_WEB_ANTIGRAVITY_LOG_DIR`: canonical, already-existing owned `0700` external log directory. Mandatory in `existing` mode; optional in `managed` mode, which otherwise keeps logs under its own managed CLI directory.

### Managed profile (unchanged default)

Choose a **new** dedicated path, not an existing personal Gemini profile. The adapter validates containment and rejects conflicting managed isolation flags in prefix arguments. The root's parent must already exist and be canonical; filesystem root, the home directory and its ancestors are rejected. Fresh roots are created with mode `0700` and a private `0600` `.pi-web-antigravity-owner` marker containing exactly `pi-web-antigravity-profile-v1\n`. Reuse requires that exact owned, non-symlink marker and an owned `0700` root; existing app/CLI descendants must also be owned `0700` directories without symlinks. Existing **unmarked** roots are refused, not adopted or chmodded. Marker, symlink, UID or mode conflicts fail without changing existing permissions. Windows UID-policy behavior remains unsupported/unverified. Do not delete a personal profile to satisfy this check; choose a new dedicated root instead.

### Explicit reuse of an approved isolated profile

`existing` mode is an administrator opt-in for a **specifically approved, already isolated profile**, including its previously authorized native login settings. It is not permission to discover arbitrary personal profiles, inspect/copy credentials, or reuse another user's data. Configure all four values explicitly: `GEMINI_DIR`, `APP_DATA_DIR`, `CLI_DIR_NAME`, and external `LOG_DIR` (with the `PI_WEB_ANTIGRAVITY_` prefix). Missing fields reject startup. There is no default-profile search, implicit adoption, or fallback from a managed-profile refusal.

The top profile root must already be canonical, non-symlink, UID-owned and exactly `0700`; the shared home/filesystem-root/ancestor restrictions still apply. Both app and CLI directories must already exist, be UID-owned, and have no symlink components or group/other write bits. Native-created `0755` descendants are permitted: the enclosing `0700` root prevents traversal by other users, and the adapter does not chmod normal native directories to manufacture ownership. This is not protection from other processes running as the same UID.

The host does **not** create a marker, profile directories, files, or changed permissions inside an existing profile. Startup checks directory metadata only. On explicit recovery of a lost first turn, the driver may read only the matching conversation’s native step log for corroboration, as described below. The explicitly configured external log directory must be an existing private owned `0700` directory disjoint from the profile (neither may be an ancestor of the other); path/symlink/ancestor-inode aliases or overlap are rejected. Host-created native logs have exclusive random names and mode `0600` there. Log contents are not inspected for authentication. No credentials are copied into host state or logs by the adapter.

The **native CLI itself may read and update its normal session, cache and authentication files** in the approved profile. Existing mode is therefore not a read-only filesystem guarantee, permission bypass, OS sandbox, or credential-store isolation mechanism. Native environment and controlled customization/telemetry flags remain the same as managed mode. Any later live invocation still requires its own explicit bounded authorization.

Both modes use the same adapter, transport, admission and confirmed-retirement paths. Ownership claims remain scoped to the existing adapter factory's observed native session IDs; there is no exclusive profile-root lock or newly asserted global session-ID namespace across processes/factories. Normal default composition registers one canonical factory and preserves concurrent-session behavior. Cross-factory ownership policy is a separate limitation, not a guarantee added by this option.

Select the authentication environment deliberately through ordinary native CLI configuration; the adapter does not inspect credentials, copy them, or log in automatically. Any normal native credential-store behavior is owned by the CLI, not a guarantee of Keychain isolation. Catalog availability is executable/configuration availability only, not authenticated readiness. It launches no CLI and creates no profile; profile preparation belongs to explicit session creation.

## Support and limits

The implementation targets new text sessions, streamed text, bounded tool observations, offered permission choices, exact host-execution guarded cancellation, and owned process disposal. Controlled Node ACP peers exercise these contracts; they are not live-provider compatibility evidence. Installed CLI text completion and restart are verified separately below. A separate installed CLI probe with a scripted local provider verified an interrupted read and command in the next model request. This does not establish arbitrary crash recovery.

`session/cancel` is a notification, not an acknowledged operation. Sending it does not mean execution stopped: only the original correlated prompt terminal establishes settlement. Host execution IDs are local guards, not invented native turn IDs. Observed native chunks carry session identity only; sequential attribution relies on upstream ACP1 ordering (all prior updates precede the prior prompt terminal). The client cannot distinguish a misordered old chunk during a later prompt.

[Model selection](native-model-selection.md) is available before the first message: opening the normal picker explicitly prepares and retains the eventual ACP session, reads its advertised catalog, and ACKs an explicit choice there. Creating or inspecting a new draft alone starts no AG process. Missing catalog/auth/setup errors are not replaced with a guessed global/legacy catalog. Preparations are bounded (four handles, 120 seconds idle); intent is revalidated after cleanup/reload, while a warm first prompt uses the same prepared native identity. Metadata setup may leave native files even after process cleanup. Native discovery, unrestricted history, attachments, native steering/queue (pi-web separately queues plain-text follow-ups), subagents, client filesystem/terminal and native SDK plugins remain deferred or unsupported.

### Approvals and execution time

Tap the model pill → **Approval profile** while idle. The pill shows the current profile under the model name. The adapter verifies the advertised ACP mode selection with `session/set_config_option` and the returned configuration, without sending a prompt. **Default** follows native permission settings; **Accept edits** allows workspace edits without asking but may still ask before commands; **Plan** is not a read-only guarantee. The tested profile did not advertise Auto. No bypass flag is passed. A mode does not answer pending requests. Antigravity owns the effective mode; check it after a native restart.

The default `session/prompt` no longer ends at two minutes. Only an explicit adapter `promptTimeoutMs` sets a wall-clock deadline. Startup and control calls remain bounded. Each permission request waits up to **seven days** by default (`interactionTimeoutMs`, milliseconds). Closing the browser does not grant or cancel it. The deadline starts when the request arrives, not when you return. Expiry cancels it without granting, even if the timer was delayed during sleep. Stop, process loss and protocol failure can end it earlier.

**Why another prompt for a search?** `run_command` is a shell request even for `ls` or `rg`. **Allow once** answers only that request. [Antigravity’s native command rules and Auto mode](https://antigravity.google/docs/permissions/) depend on the installed version, profile and sandbox. This adapter does not edit those rules, offer Auto, or remember a command as trusted.

### Answering a question

The ACP v1 client advertises `clientCapabilities.elicitation: { form: {} }`. Compatible Antigravity builds send `elicitation/create` and pi-web displays a structured question form—not an approval. Select options or deliberately enter a custom answer, then submit the complete form. No option is selected or submitted automatically, and queued prompts are never answers. The response goes back on the **same RPC and execution**, preserving actual native tool status transitions.

Forms support bounded string fields, boolean choices, single selections and multiple selections. Native `qN`/`qN_other` fields become one question with an optional custom-text alternative; wire field names and option values are mapped to opaque local IDs. Schema order and option labels are retained. Unknown schemas, foreign sessions, stale replies, unknown fields/options and invalid bounds fail closed. Unsupported schema features are rejected rather than silently ignored. Questions expire with cancellation after **10 minutes** by default (`questionTimeoutMs`, milliseconds), independently of the seven-day permission deadline. Stop, prompt completion, disposal and native connection loss invalidate pending answers. A browser reload alone does not. These operations never grant permissions.

A legacy text-only agent can still end its prompt with a pending `ask_question` and print choices as text instead of sending a form. Only that existing strict text fallback applies: type the answer in the normal composer. pi-web checks the call, choices and printed question together; it does not infer a structured request from ordinary assistant prose. A browser reload while the agent remains connected is supported. If the next turn starts with a thought or reply instead of the expected continuation, the old question is marked interrupted without disconnecting the agent. A late result for the same call can still update its original row during that turn. No answer or successful result is inferred from the interruption.

These conversations remain **live-only**. Restarting the agent can cancel an unanswered question. Native `session/load` can omit question details; pi-web does not reconstruct them. The opt-in `PI_WEB_TEST_REAL_ANTIGRAVITY_QUESTION=1` test exercises structured elicitation with the installed CLI and a scripted loopback provider through the normal host, using `env -i`, a fresh isolated profile, a synthetic key and a network sandbox. It is skipped by default; no personal profiles or real inference are used.

### Verified restart recovery

[ACP v1 session setup](https://agentclientprotocol.com/protocol/v1/session-setup) distinguishes `session/load`, which must replay the conversation via `session/update` before replying, from `session/resume`, which does not replay. pi-web requires advertised `loadSession: true` and the **same** native ID, workspace and profile. It does not trust an acknowledgement alone.

- At a successful `end_turn`, the driver can certify ordered, complete user/assistant text and thought parts. It hashes the identity, workspace and canonical history into a versioned `replayWitness` in the existing native binding. Adjacent chunks of the same kind may be split differently. The digest covers order, roles, part kinds and text. Limits: 256 turns, 2 MiB canonical content, plus transport and projection bounds. Native history remains in the CLI profile.
- Version 2 additionally binds completed `read_file` and `run_command` calls to ordered IDs, arguments and available results. Command output and details are required; reads can have no reported output. A permission is never itself evidence of a completed tool. Denied, cancelled, unfinished or unknown operations cannot be certified. Before another prompt the host invalidates the saved digest.
- **Lost first turn:** on opening an unavailable persistent session with a single accepted first submission and an untruncated first-message summary, the driver can corroborate native replay against the matching `brain/<native UUID>/.system_generated/logs/transcript.jsonl`. It requires an exact native listing and workspace, a stable bounded local log, matching user input, thought ordering, tool names and decoded arguments, and one completed native result step per call. Only ACP supplies the transcript; the log is never rendered or stored by pi-web. There must be no final answer or missing tool. The UI shows the interruption, not an invented successful reply. Further opens require an exact `interrupted:v2:` digest. Older binaries cannot reopen these digests.
- No bulk import or replay of operations. Without eligible proof a cold reopen is refused. Other interruptions, unsupported tools, missing logs or changed formats may still prevent recovery. Do not use concurrent external writers.
- On reopen the driver stages the replay privately until the load response. It requires a nonempty exact match. Missing, partial, extra, reordered or changed content, a foreign identity or a failed load yields 409, not a blank conversation. It never submits old prompts, replaces the binding or silently calls `session/new`. Keep the original profile; use **New session** only if you want a separate conversation.
- `session/load` cannot truncate history. agy 1.5.14 does not advertise a native cursor, rewind or prefix fork; shared Edit is not enabled. A conversation cannot be corrected by changing only the displayed transcript.

### Isolated nonempty restart evidence (agy 1.5.14)

`tests/native-harness/real-antigravity-replay.test.ts` is an opt-in macOS probe (`PI_WEB_TEST_REAL_ANTIGRAVITY_REPLAY=1`). It uses the separately installed test binary, a fresh throwaway home/profile/workspace, an empty inherited environment, denied personal-home file access, and denied networking except a rejecting local HTTP server. It performs no login, reads no existing profile, and contacts no inference provider.

A synthetic plain-text prompt timed out after ten seconds with no HTTP requests. After disposing the native process and starting a new one against the same disposable profile, `session/load` returned the same session ID and replayed exactly the persisted `user_message_chunk`. A third process's `session/resume` returned an ACK without replay. This verifies **nonempty user-input persistence and process-restart replay**, not a completed assistant/tool conversation, native continued context, or a normal host restart.

Importantly, `session/load` for a deliberately nonexistent UUID also returned a successful response bearing that UUID and **no replay**. A matching ID and successful ACK are therefore insufficient to establish that prior history exists. The responses observed contain configuration but no expected-history count, digest, or replay-completeness marker. This is why the host requires independent proof of what should be replayed.

`real-antigravity-restart.test.ts` (`PI_WEB_TEST_REAL_ANTIGRAVITY_RESTART=1`) goes further. A fresh isolated `modelProvider: "gemini"` profile, fake key and the [documented `GOOGLE_GEMINI_BASE_URL` override](https://antigravity.google/docs/install/) connect the installed CLI to a loopback fixture under macOS `sandbox-exec`. The authenticated app completes a user/assistant exchange, retires the server, restores both IDs and both messages with **zero model calls during load**, then receives another answer. The follow-up model request includes the prior question, prior answer and new question once each. Only inference is scripted. This does not establish real model quality, arbitrary session fidelity or tool replay.

The current host exposes only request-local ACP choices. Broader `allow_always`/`reject_always` choices are classified as broader grants, omitted by the existing UI, and rejected by the existing server approval boundary; they are never accidentally treated as once-only permissions. Native extensions and host tool injection remain unsupported in this slice. New sessions advertise an empty MCP list. Disabling client filesystem/terminal capabilities and declining permission requests is **not an OS sandbox**: native built-ins may start independently.

`tests/native-harness/antigravity-application.test.ts` uses the actual authenticated normal application and controlled native peers: three-agent selection/list, AG transcript streaming, cross-agent stop/approval rejection, refusal of broader grants, correlated cancellation settlement, same-process reopen and explicit cold-open refusal with no replacement are tested. The fixture uses mock Pi; unchanged #300 tests separately cover real Pi SDK behavior. Retained adapter/protocol/transport/profile tests use isolated synthetic data only. Existing-profile tests verify metadata-only ownership policy and launch flags through the current normal composition, not any personal profile.
