# Add a harness without rebuilding pi-web

A harness module translates one agent's protocol into sessions, messages and decisions. It does not host a web server, render a custom composer, or require Pi. Use Node 24+ and a local installation of the pi-web version you intend to run. The harness API is a preview; pin and test the version before upgrading.

**Only load reviewed code from a directory the operator controls.** A plugin is executable server code, not a sandboxed browser extension. It can read the server environment and files. Do not discover plugins from the active workspace, accept browser-supplied paths, forward the entire environment to a child, or log credentials.

## Start with a working module

In an isolated **operator** project with `@ashwin-pc/pi-web` installed locally, copy the shipped Codex example and change its registration to create a separate demonstration driver. Use a disposable workspace and an isolated, configured Codex profile. See [agent versions and setup](native-harnesses.md) first.

```sh
cp -R node_modules/@ashwin-pc/pi-web/examples/pi-web-harnesses/codex ./my-driver
# Keep the copied .ts sources in an ES module scope, even in a CommonJS project.
printf '%s\n' '{"type":"module"}' > ./my-driver/package.json
```

Replace `my-driver/plugin.ts` with:

```ts
import { commandArgs, type HarnessPlugin } from '@ashwin-pc/pi-web/harnesses';
import { createCodexAdapter } from './index.js';

const plugin: HarnessPlugin = ({ env, sessions }) => {
  const driver = createCodexAdapter({
    registrationId: 'my-driver',
    command: env.PI_WEB_CODEX_COMMAND,
    args: commandArgs(env.PI_WEB_CODEX_ARGS, 'PI_WEB_CODEX_ARGS'),
  });
  driver.harness.name = 'My driver';
  return sessions(driver);
};
export default plugin;
```

```sh
export PI_WEB_HARNESSES="$(node -p 'JSON.stringify([require("node:path").resolve("my-driver/plugin.ts")])')"
PI_WEB_CWD=/absolute/path/to/workspace ./node_modules/.bin/pi-web
```

The ordinary workspace opens with this driver alone. No picker is needed. To also offer Pi, put `"pi"` second in the array and ensure the optional Pi dependencies are installed. Changing the registration ID does **not** migrate existing Codex conversations. Keep IDs stable and never reuse one for another agent or profile.

This example still speaks Codex. To support a different protocol, replace the adapter implementation. The [Antigravity example](../examples/pi-web-harnesses/antigravity/plugin.ts) uses ACP instead. Both import only local driver files, Node modules and the public API. A JavaScript plugin may also be a standalone `.mjs` file with no runtime import; `tests/native-harness/fixtures/external-harness.mjs` in the checkout demonstrates this with local deterministic replies. Tests are not shipped in the npm tarball. A global or `npx` installation does not automatically put pi-web on an external module's Node resolution path.

## The two interfaces

The router uses `Harness` for every agent, including Pi. The Pi plugin also attaches private compatibility services for its existing JSONL store, IDs, SDK leases and extensions. Those services are not required or exported for new agents.

An external plugin default-exports a `HarnessPlugin` factory. Return `host.sessions(adapter)` exactly once at startup. This builds the common `Harness` around your `SessionAdapter`. The host supplies durable web IDs, deferred creation, guarded first-send admission, session routing, model intent, local rename, a follow-up queue, authenticated interactions and realtime refresh. You supply native identity, protocol fidelity, execution and history. Do not return a hand-built service or call the factory later from a request.

| Driver surface | Contract |
| --- | --- |
| `webIdentity`, `harness` | Use `'host'` and a stable ID matching `^[a-z][a-z0-9_-]{0,63}$`. The bundled names are reserved. Provide a name, enabled/available flags and truthful capabilities with `capabilities.harness === id`. Report unavailable dependencies without creating a conversation. |
| `create(input)` | Create **one** session. Preserve the host's `sessionId` and workspace. Put the provider's ID in `nativeSession.sessionId`, never in place of the web ID. The host checks both before attaching. |
| `open(input)` | Restore the exact native reference, original transcript and context without a prompt. Never substitute an empty session. If unverified, declare `lifecycle.coldOpen.status: 'unsupported'` and reject `open`. The UI warns before sending. |
| `list(cwd)` | Enumerate real native metadata when supported, otherwise return `[]` and declare discovery unsupported. The ordinary drawer lists host bindings; implementing this method does not automatically import other provider conversations. |
| `modelCatalog` or `prepareDraft` | Optional: read choices without starting a session, or explicitly prepare and retain the eventual session. Use handle `modelOperations` for acknowledged changes. Never discover choices with a dummy prompt. See [model selection](native-model-selection.md). |

### Implement a `SessionHandle`

1. `state()` returns a JSON snapshot; `messages()` returns the current transcript. Start idle. Use stable message/part IDs and real tool names, arguments, results and diffs. Omit unobserved cost or usage rather than substituting zero. Never send secrets in snapshots, errors or tool metadata.
2. `subscribe(listener)` returns an unsubscribe function. Update the snapshot and messages **before** notifying listeners. The host refreshes from those reads. Emit `runtime_observed`, transcript updates and an `execution_terminal` tied to the exact execution ID. A successful terminal **and** idle state allow the next queued message to run.
3. `prompt(input)` uses the supplied `executionId` as the host guard, separate from any native turn ID. Preserve the user's `clientMessageId`. Return a dispatch receipt promptly rather than waiting for the whole response. Echo the exact web session and execution IDs. Use `accepted` for a native acknowledgement, `not-exposed` only after successful dispatch on a protocol without one, and `pending` for uncertain acceptance. None implies turn completion. A `pending` receipt leaves the admission locked until the same live owner reports an exact `execution_terminal` (success, failure or interruption). A final user item echoing the supplied `clientMessageId` can link a late-started turn to its terminal via the same execution and native turn IDs. A mismatched receipt, lost owner or idle state alone cannot confirm delivery. Throw `NativePromptRejectedError` from `@ashwin-pc/pi-web/harnesses` **only** for a definitive refusal before a turn starts; the host removes that checkpoint and permits a deliberate new send. Other errors stay uncertain without that independent completion evidence. Never automatically retry a mutation.
4. `interrupt(expectedExecutionId)` must refuse stale targets. Report settlement only on a correlated terminal. Publish pending interactions in state; `respondInteraction` resolves only the current owner’s request, once. A last-viewer disconnect is not cancellation. Implement `cancelInteractions` and bounded, idempotent `dispose()` for actual retirement. Release only resources the driver owns.

Capabilities are not a way to install new server operations. A managed driver currently has plain-text turns, host follow-ups, model controls, transcript, questions and request-local choices. It cannot add Pi SDK extensions, branching, steering, compaction or attachments by setting booleans. Keep unsupported flags false. A portable application/tool API is a separate concern.

### Questions and approvals

Expose `capabilities.interactions`, keep the turn active and publish a fresh `InteractionRequestDto` in `pendingInteractions` before emitting `interaction`. Use opaque request, question and option IDs; retain the mapping to the native RPC and owning execution in the driver. `GET /api/interactions?sessionId=…` reads the live snapshot without opening a process. On settlement, remove the request before emitting `interaction_resolved`. A web refresh is not a native disconnect.

- A question has `source: 'clarify'`, `kind: 'question'`, `questions`, `timeout` (milliseconds) and an ISO `expiresAt`. A question without `options` accepts text. Use `multiline`, `placeholder` or `initialValue` for an editor; `multiple`, `minSelections`, `maxSelections` and `allowFreeText` for choices. `required` defaults to true. Use ordinary text only; reject secret, unsupported and executable schemas.
- `POST /api/interactions/respond` carries `{sessionId, id, answers, textAnswers?}`. `answers` maps question ID to option ID, option ID array (multi-select) or text (no options). `textAnswers` maps a choice question ID to a custom alternative, never a single-choice ID **and** its alternative. `{sessionId, id, cancelled: true}` is a separate cancellation, not an empty answer. Use `validQuestionResponse(request, response)` from `@ashwin-pc/pi-web/harnesses` and independently recheck session, native request, execution, expiry and transport. Reply to the original RPC; never call `prompt` to answer a structured question.
- An approval uses `source: 'approval'`, complete review context and explicit `choices`. The shared UI only offers request-local decisions without secondary confirmation. It sends `{sessionId, id, choiceID}`. Never use clarification answers to grant authority. `capabilities.approvalModes` lets a user discover profiles on a draft; it is not a catalog or a permission. Return the actual `approvalMode` choices from the owned session and implement `setApprovalMode` only when supported.

### Optional history operations

**Edit is independent of tree navigation.** To enable it, implement `SessionHandle.rewind(reference)`, report `capabilities.operationSupport.edit.status: 'supported'` only when safe, and set `operationTargets.edit = { sessionId, reference }` on eligible completed user rows in `messages()`. Use unique, stable IDs and opaque driver references. Never authorize replay of attachments or unrepresentable input. Return fresh snapshots. Only the host generates the browser-visible, transcript-bound guard; the browser never selects a native ID to rewind.

Under serialized admission, the host rechecks the guard. Your driver must independently check authoritative native history, rewind to **before** the selected turn in the same native session, verify the exact prefix and update `messages()` before resolving. It must not send a prompt, fork a new thread or just filter rendered rows. The host checks the prefix and identity again and calls ordinary `prompt` once. Reject uncertainty rather than guessing; the host blocks further mutations until reconciliation. See the [Codex example](../examples/pi-web-harnesses/codex/index.ts) and [non-tree fixture](../tests/native-harness/fixtures/external-harness.mjs).

**Conditional recovery:** if some conversations can be verified but not all, declare `lifecycle.coldOpen.status: 'deferred'` and give a short user-facing `reason`. Set `nativeSession.status: 'resumable'` with an opaque, nonsecret `replayWitness` (1–128 characters) only after complete, settled history. Invalidate it on mutation, loss or unsupported content. The host persists the reference, clears a previous witness before dispatch, and passes it back to `open` only for eligible sessions without a pending admission. Compare the entire ordered replay with that witness before publishing anything; never copy the supplied witness onto a new or partial history. Require unchanged native and web identity, workspace, idle state and a nonempty transcript. Missing receipts do **not** authorize probing arbitrary IDs. See [Antigravity replay](antigravity.md#verified-restart-recovery).

## Test in layers

Use the exported checker against a **controlled peer and disposable profile**, not a live provider:

```ts
import { checkSessionAdapter } from '@ashwin-pc/pi-web/harnesses/testing';
await checkSessionAdapter(adapter, { cwd: isolatedWorkspace });
```

It opens and disposes **one real empty session**, which may leave native files. It verifies web and native identity, workspace, idle state, JSON serialization, empty history, subscription and cleanup. It sends no prompt and does not prove inference, decisions, Stop or recovery.

Then run the installed CLI with only your plugin. Use normal authentication and a scripted provider. Verify one visible turn, actual tool outcomes, guarded Stop and a follow-up, then reload. For cold-open support, stop the server, start it over the same storage, open the same web ID, compare nonempty history, and check the next model request includes original context without replay. Test missing history and disabled registrations too. See the [compatibility matrix](harness-compatibility.md) for the distinction between browser evidence and installed-agent evidence.

In the pi-web checkout, `npm run build` then `npm run test:harness-install` packs the current project, installs it in a fresh npm consumer with **no Pi packages**, resolves both public exports and drives the external test plugin through the shipped CLI, Chromium and a cold restart. This check needs npm registry access or a populated cache and Playwright Chromium. The normal unit suite separately runs the same browser assertions with Pi imports denied in the source server.
