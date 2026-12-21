# Antigravity harness example

Antigravity is a live-only ACP **v1** integration. Use the same [startup list](native-harnesses.md) as for any other harness: `PI_WEB_HARNESSES='["antigravity"]'` runs it alone, without Pi. The first entry is the default. No agent-specific enable flag is required.

## Local verification and launch notes

Tested with **agy 1.5.14**. The adapter negotiates **ACP protocolVersion 1**. An isolated, network-confined ACP metadata probe verified model and reasoning selection without a prompt. This is not installed-agent inference evidence.

The [plugin](../examples/pi-web-harnesses/antigravity/plugin.ts) registers the driver through `host.sessions`. The empty screen explains the live-only limitation using `lifecycle.coldOpen`, even when no agent picker is needed.

Before launching the [normal app](native-harnesses.md), add these trusted settings in the same shell. The parent directory must exist, but do **not** pre-create the managed profile directory:

```sh
export PI_WEB_HARNESSES='["antigravity"]'
export PI_WEB_ANTIGRAVITY_COMMAND="$(command -v agy)"
export PI_WEB_ANTIGRAVITY_GEMINI_DIR="$HOME/.pi-web-antigravity"
```

A fresh managed profile needs the user's normal native authentication setup; this host never signs in automatically.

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

The host does **not** create a marker, profile directories, files, or changed permissions inside an existing profile. It checks directory metadata only, not source-profile file contents. The explicitly configured external log directory must be an existing private owned `0700` directory disjoint from the profile (neither may be an ancestor of the other); path/symlink/ancestor-inode aliases or overlap are rejected. Host-created native logs have exclusive random names and mode `0600` there. Log contents are not inspected for authentication. No credentials are copied into host state or logs by the adapter.

The **native CLI itself may read and update its normal session, cache and authentication files** in the approved profile. Existing mode is therefore not a read-only filesystem guarantee, permission bypass, OS sandbox, or credential-store isolation mechanism. Native environment and controlled customization/telemetry flags remain the same as managed mode. Any later live invocation still requires its own explicit bounded authorization.

Both modes use the same adapter, transport, admission and confirmed-retirement paths. Ownership claims remain scoped to the existing adapter factory's observed native session IDs; there is no exclusive profile-root lock or newly asserted global session-ID namespace across processes/factories. Normal default composition registers one canonical factory and preserves concurrent-session behavior. Cross-factory ownership policy is a separate limitation, not a guarantee added by this option.

Select the authentication environment deliberately through ordinary native CLI configuration; the adapter does not inspect credentials, copy them, or log in automatically. Any normal native credential-store behavior is owned by the CLI, not a guarantee of Keychain isolation. Catalog availability is executable/configuration availability only, not authenticated readiness. It launches no CLI and creates no profile; profile preparation belongs to explicit session creation.

## Support and limits

The implementation targets new text sessions, streamed text, bounded tool observations, offered permission choices, exact host-execution guarded cancellation, and owned process disposal. Controlled Node ACP peers exercise these contracts; they are not live-provider compatibility evidence. Prior local documentation recorded only bounded historical ACP1 initialize/new, current Default mode, streamed text and correlated `end_turn`; none of that was repeated against the installed binary in this implementation. Tools, permissions and cancellation still require separately authorized live-provider verification. Current deterministic tests exercise those boundaries with real controlled ACP peer subprocesses.

`session/cancel` is a notification, not an acknowledged operation. Sending it does not mean execution stopped: only the original correlated prompt terminal establishes settlement. Host execution IDs are local guards, not invented native turn IDs. Observed native chunks carry session identity only; sequential attribution relies on upstream ACP1 ordering (all prior updates precede the prior prompt terminal). The client cannot distinguish a misordered old chunk during a later prompt.

[Model selection](native-model-selection.md) is available before the first message: opening the normal picker explicitly prepares and retains the eventual ACP session, reads its advertised catalog, and ACKs an explicit choice there. New/state reads alone start no AG process. Missing catalog/auth/setup errors are not replaced with a guessed global/legacy catalog. Preparations are bounded (four handles, 120 seconds idle); intent is revalidated after cleanup/reload, while a warm first prompt uses the same prepared native identity. Metadata setup may leave native files even after process cleanup. Native discovery, cold reopen, complete history, mode changes, attachments, native steering/queue (pi-web separately queues plain-text follow-ups), subagents, client filesystem/terminal and native SDK plugins remain deferred or unsupported. Persistent host bindings are live-only and become unavailable after restart; no empty-transcript resume or hidden fresh-session fallback is performed. ACP1 `session/load` requires complete replay, whereas `session/resume` must not replay: actual complete Antigravity history remains unverified, not impossible.

### Isolated nonempty restart evidence (agy 1.5.14)

`tests/native-harness/real-antigravity-replay.test.ts` is an opt-in macOS probe (`PI_WEB_TEST_REAL_ANTIGRAVITY_REPLAY=1`). It uses the separately installed test binary, a fresh throwaway home/profile/workspace, an empty inherited environment, denied personal-home file access, and denied networking except a rejecting local HTTP server. It performs no login, reads no existing profile, and contacts no inference provider.

A synthetic plain-text prompt timed out after ten seconds with no HTTP requests. After disposing the native process and starting a new one against the same disposable profile, `session/load` returned the same session ID and replayed exactly the persisted `user_message_chunk`. A third process's `session/resume` returned an ACK without replay. This verifies **nonempty user-input persistence and process-restart replay**, not a completed assistant/tool conversation, native continued context, or a normal host restart.

Importantly, `session/load` for a deliberately nonexistent UUID also returned a successful response bearing that UUID and **no replay**. A matching ID and successful ACK are therefore insufficient to establish that prior history exists. The responses observed contain configuration but no expected-history count, digest, or replay-completeness marker. The adapter remains unchanged rather than silently treating this as successful restoration.

Safe host integration needs a trusted expected-history baseline (or an independently validated native history inventory), bounded replay parsing and comparison before publication, and fail-closed rejection of absent, truncated, unsupported or inconsistent replay. The current `AdapterOpenInput` supplies only host/native identity and cwd, not an expected transcript/count/digest. Supporting a persisted verification baseline requires a separately reviewed shared API/storage change and migration policy for preexisting bindings; this probe does not manufacture one in adapter-private files. A controlled subprocess can test restart mechanics but cannot by itself establish the installed CLI's complete-history fidelity.

The current host exposes only request-local ACP choices. Broader `allow_always`/`reject_always` choices are classified as broader grants, omitted by the existing UI, and rejected by the existing server approval boundary; they are never accidentally treated as once-only permissions. Native extensions and host tool injection remain unsupported in this slice. New sessions advertise an empty MCP list. Disabling client filesystem/terminal capabilities and declining permission requests is **not an OS sandbox**: native built-ins may start independently.

`tests/native-harness/antigravity-application.test.ts` uses the actual authenticated normal application and controlled native peers: three-agent selection/list, AG transcript streaming, cross-agent stop/approval rejection, refusal of broader grants, correlated cancellation settlement, same-process reopen and explicit cold-open refusal with no replacement are tested. The fixture uses mock Pi; unchanged #300 tests separately cover real Pi SDK behavior. Retained adapter/protocol/transport/profile tests use isolated synthetic data only. Existing-profile tests verify metadata-only ownership policy and launch flags through the current normal composition, not any personal profile.
