# Cross-harness user outcomes

Run from the checkout after `npm run build`. Confirmed workflows are in the normal suite. Opt-in probes intentionally **fail** for unmet outcomes, not merely for missing capabilities. Neither a refusal nor a disabled control counts as success.

```sh
npx vitest run tests/native-harness/conformance*.test.ts
npx vitest run --config probes/native-parity/vitest.config.ts
```

Use Playwright Chromium and synthetic accounts only. Each case starts a separate loopback server with disposable state. Pi uses its SDK with scripted model output. Native probes use controlled protocol peers, not live inference. `PI_WEB_TEST_REAL_CODEX=1` optionally adds installed Codex with a loopback Responses model to supported conformance tests.

## Rename and queued follow-ups

`tests/native-harness/conformance-followups.test.ts` exercises the normal rename control, navigation, reload and Stop. The queue test sends a second message during streaming, checks that it survives navigation/reload, finishes the active turn and checks the completed reply and exact ordered user messages after another reload. Native queues are live host state, not steering or restart persistence. The pi-web session name is local display metadata, not a provider-side rename.

## Approval and Stop

`tests/native-harness/pi-extension-approval.test.ts` gates the SDK’s built-in bash tool with a session-scoped `tool_call` hook and `ctx.ui.confirm`. Only the fixed command that appends a line to a disposable workspace file is allowed. The test checks zero executions while pending, one after approval, none after denial or authenticated host abort (even with a late acceptance), and a completed follow-up after reload. `conformance-approval-decisions.test.ts` checks exact permission responses on controlled Codex and Antigravity peers, not execution. Separately, `approvals.probe.ts` checks readability, last-viewer reconnect, and whether Stop is physically reachable while a request is pending. A host abort does not prove in-page Stop. Browser confirmations are not captured in page videos. Use `PI_WEB_PROBE_WIDTH=768 PI_WEB_PROBE_HEIGHT=1024` for Fold.

## Extension continuity and orchestration

`orchestration.probe.ts` installs the repository’s real session orchestrator and submits a browser prompt through Pi’s SDK with scripted model responses. It checks the `sessions` spawn action, the worker’s separate session, parent linkage, a single watch resolution and completion receipt, extension and browser reload, and the receipt in the next model request. This does not test host restart, multiple workers or mixed-harness delegation.

`orchestration-native.probe.ts` checks the prerequisite for using these same extensions: the shared installation must be active and invokable on the target session. It records registration counts, not credentials or protocol bodies. Both native adapters currently fail this check; no worker invocation is fabricated. `notepad.probe.ts` installs both example extensions in disposable state, creates a note through Pi’s panel, then requires the target session to read it and add another. Returning to Pi must still show the original entry even when a target fails. Use `PI_WEB_PROBE_WIDTH=768 PI_WEB_PROBE_HEIGHT=1024` for unfolded Fold. No user profile or global notes are used.

## Restart and touch history

`history.probe.ts` uses 650ms touch holds. The aspirational shared Edit probe requires replacing a middle message (managed Edit is not exposed in this foundation) and, checks the retained prefix and corrected conversation after reload and sends another turn. Only Pi has a separate test that uses the tree and returns to the original branch. Codex and Antigravity are not scored for that Pi-only feature. `cold-refusal` retains the historical recording ID but now requires a restarted owned child, recovery of nonempty messages and successful continuation in the original session. It does not restart the playground or alter the independent safe-refusal check. Use `HISTORY_PROBE_WIDTH=768 HISTORY_PROBE_HEIGHT=1024` for Fold.

The ACP peer advertises load and retains its text history across process retirement. Reopen must use `session/load`, not `session/new`. These are positive outcome tests: **Antigravity Edit remains red** on both viewports because agy 1.5.14 has no prefix rewind. The test is not skipped or replaced with a refusal check. [Installed CLI tests](../../docs/harness-compatibility.md#reproduce) separately inspect Codex and Antigravity model inputs with local scripted endpoints.
