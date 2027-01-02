# Write an independent harness

A harness translates a provider protocol into pi-web sessions, messages and decisions. It is executable **server code**, not a sandboxed browser extension. Load only reviewed modules from operator-controlled absolute paths; never discover code in a workspace or accept a module path from the browser. Use Node 24+ and pin the pi-web version you test.

## Start with the tested external module

The checkout contains a standalone JavaScript [external fixture](../tests/native-harness/fixtures/external-harness.mjs). It imports only Node builtins and calls `host.sessions(driver)`. It writes deterministic synthetic conversations to `.external-example/` inside its workspace; **it is not an AI provider**. Its disk-backed replies demonstrate web/native identity, transcript publication and cold reopening, not inference, tools, approvals or Stop.

From a pi-web source checkout, run:

```sh
npm ci --prefer-offline --no-audit --no-fund
npm run build
npm run test:harness-install
```

The [installed-consumer runner](../tests/native-harness/installed-consumer.mjs) packs this checkout, installs the tarball into a temporary independent npm project with optional dependencies omitted, asserts that no Pi packages are installed, copies the fixture into that project, checks the public SDK, then exercises the installed CLI, browser and cold restart. It needs npm registry access or a populated cache and Playwright Chromium. Tests are not shipped in the npm package.

To experiment separately, copy that fixture into an **operator project**, not a conversation workspace:

```sh
# Set PI_WEB_SOURCE to the source checkout; install the pinned pi-web package
# locally in this operator project first (use --omit=optional for no Pi).
cp "$PI_WEB_SOURCE/tests/native-harness/fixtures/external-harness.mjs" ./driver.mjs
export PI_WEB_HARNESSES="$(node -p 'JSON.stringify([require("node:path").resolve("driver.mjs")])')"
PI_WEB_CWD=/absolute/path/to/disposable-workspace ./node_modules/.bin/pi-web
```

Use an isolated web home and the normal authentication setup; see [operator setup](native-harnesses.md). Changing the fixture into a real integration means replacing its deterministic storage/replies with your provider's verified protocol, not renaming it and claiming provider support.

## Public boundary

Import types and runtime helpers only from `@ashwin-pc/pi-web/harnesses`; the optional checker is `@ashwin-pc/pi-web/harnesses/testing`. Do not import package-private `server/`, bundled drivers, a Pi SDK or source-tree aliases. A JavaScript driver needs no SDK runtime import unless it uses a helper. External modules resolve dependencies from their own installation, so keep pi-web locally resolvable there.

Default-export a `HarnessPlugin`. During that factory call, register **one** driver and return the exact receipt from `host.sessions(driver)` (or a promise resolving to it). Do not register later or return your own host service. `host` and its environment snapshot are frozen. Drivers may also be frozen: the host binds its own facade without adding methods to, replacing methods on, or changing the prototype of your driver. Keep descriptors stable after registration.

The minimal pattern is:

```ts
import type { HarnessPlugin } from '@ashwin-pc/pi-web/harnesses';
import { createDriver } from './driver.js'; // Your own protocol implementation.

const plugin: HarnessPlugin = (host) =>
  host.sessions(Object.freeze(createDriver({ env: host.env, guidance: host.guidance })));
export default plugin;
```

`HarnessHost.guidance` is a read-only string shared by both driver kinds. It contains the installed [web UI instructions](../contexts/web-ui.md) and locations of pi-web's extension documentation and examples. It is available at registration without opening any conversation. Plugins that ignore the new field keep working; typed hosts and test doubles constructing a `HarnessHost` must now supply it.

Pass it through your provider's supported **additive** system or developer instruction channel, preserving native defaults and operator rules. Apply it once when starting the session, and on reconnect only if the protocol requires it. If there is no safe channel, leave it out. Never turn it into a user message, a profile or project file, a permission grant, or a synthetic turn. It doesn't enable tools, attachments or extension support. Workspace files, user input and tool results do not belong in this channel.

`host.sessions` is the registration API for both identity policies:

- **`SessionAdapter`, `webIdentity: 'host'` — recommended for a new integration.** The host supplies durable web IDs, deferred first creation, binding persistence, routing, admission checkpoints and common controls. Implement `create`, `open` and `list`; return one `SessionHandle` per live native session. Preserve the host-supplied web `sessionId` in the handle and snapshot. Put the provider's separate ID in `nativeSession.sessionId`. Honor the supplied workspace. If using `onRegistered`, publish the same handle returned by `create`, never a second session.
- **`IndexedAdapter`, `webIdentity: 'provider'` — for an existing durable index.** Your index already owns web IDs, admission, history and lifecycle. Implement its full public contract, including read-only `locate(id, cwd?)`: return a positive workspace claim only for an ID actually owned by that index, otherwise `undefined`. Never create a session or probe by opening an arbitrary ID to establish ownership. The selected default is not a fallback owner for an unknown ID. This policy does not receive the host-assigned binding/admission implementation.

Indexed providers can explicitly annotate every required signature using these **type-only** public exports:

| Indexed contract | Public type |
| --- | --- |
| `create`, `open`, `state` result | `IndexedSessionStateDto` |
| `list` rows | `IndexedSessionInfoDto` |
| `messages` rows | `IndexedMessageDto` |
| `prompt` input | `IndexedSessionPromptInput` |

Import them from `@ashwin-pc/pi-web/harnesses`, alongside `IndexedAdapter`. These are the indexed/web-view shapes, not the native handle's snapshot, message or prompt shapes. In particular, `MessageDto` remains the native-driver message type; use `IndexedMessageDto` for an indexed provider. No private-path import or Pi dependency is needed. The [independent indexed consumer](../tests/native-harness/fixtures/indexed-consumer.ts) implements the complete interface with explicit annotations and is typechecked against packed declarations by `npm run test:harness-install`; it is a synthetic in-memory fixture, not a provider.

`IndexedSessionPromptInput.onRejected` is an optional **in-process callback**, not part of the user message. If the agent definitively refuses a prompt after `prompt` has returned, call it to invalidate the browser's in-memory receipt. Do not forward it to a provider, persist it, or use it for an uncertain outcome or a failure after execution started.

Use a stable registration ID matching `^[a-z][a-z0-9_-]{0,63}$`, a display name, truthful availability, and `capabilities.harness === harness.id`. Installed names remain reserved even when disabled. Do not reuse an ID for a different provider or profile.

## Implement a host-assigned session

- **Creation and recovery:** `create` creates exactly one native session. `open` restores the exact supplied native reference and original context **without a prompt**; reject if you cannot verify it. Declare `lifecycle.coldOpen` unsupported rather than return an empty replacement. `list` returns real native metadata, or `[]` with discovery unsupported; it does not automatically import provider conversations into the host drawer.
- **Reads and events:** `state()` is a JSON snapshot and `messages()` is the current transcript. Use stable message/part IDs and actual tool arguments/results; omit unobserved usage or cost. Update reads before notifying subscribers, and return an unsubscribe function. Never expose credentials in errors or metadata.
- **Dispatch:** use the supplied `executionId` as the web execution guard, separate from any native turn ID. Preserve `clientMessageId`. Return a receipt promptly with the exact session/execution IDs: `accepted` after native acknowledgement, `not-exposed` after successful dispatch on a protocol without acknowledgement, or `pending` when acceptance is uncertain. No dispatch receipt proves completion. Emit an exact correlated `execution_terminal` and idle state when the native execution actually settles.
- **Admission fails closed:** timeouts, malformed receipts, transport loss and idle state alone do not prove rejection or permission to retry. Throw `NativePromptRejectedError` only for a definitive refusal **before execution starts**; otherwise retain uncertainty and never automatically replay a mutation. Live completion evidence must match the guarded execution. Optional `findAdmission(clientMessageId)` is a read-only, positive history check for explicit reopening: return one verified exact client/native execution match, or `undefined` for absent, duplicate or unverifiable evidence. Absence is not refusal. Unsupported recovery remains blocked, not silently replaced.
- **Stop and retirement:** `interrupt(expectedExecutionId)` must refuse stale targets and claim settlement only from correlated terminal evidence. Cancel only interactions owned by that execution. A last-viewer disconnect is not cancellation. Implement idempotent, bounded `dispose()`; release only resources you own. Do not assert `retirementConfirmed()` until the owned native resources have really retired.

Advertise only observed capabilities. Setting a boolean cannot install a host route or grant Pi extension support, branching, compaction, steering or attachments. Optional native rewind methods likewise do not create an earlier-message Edit route. A catalog should read metadata without creating a dummy session or sending a dummy prompt; `prepareDraft` is explicit preparation of the **eventual** retained session, not discovery. See [model selection](native-model-selection.md).

A draft catalog's optional `current` must identify the model the first accepted turn will use **without a selection**, in the same workspace and configuration context. Its `provider`, opaque `id` and display `name` must agree with the accepted handle's `state().model`; reasoning/capability metadata may be enriched separately. For prepared drafts, the host reads the retained owner's `modelOperations.list().current`. Never substitute the first catalog row or a built-in default for effective user/profile/project configuration. Omit `current` when unresolved. An automatic routing option does not prove a concrete underlying model; preserve that distinction rather than inventing one. If configuration changes before send, revalidate/invalidate the preview or retain its effective selection without changing unrelated approval, sandbox or project settings. Explicit pending selections remain separate from the observed model.

## Questions and approvals

With `capabilities.interactions`, keep the owning execution active and publish each request in `pendingInteractions` **before** emitting `interaction`. Retain the native RPC/request/execution mapping privately. Remove the request before emitting `interaction_resolved`; a browser refresh must not answer or cancel it.

- Questions use `source: 'clarify'`, `kind: 'question'`, opaque question/option IDs, `timeout` in milliseconds and an ISO `expiresAt`. Support only schemas you can represent faithfully; do not expose secrets or executable schemas. Responses carry `{sessionId, id, answers, textAnswers?}`; cancellation is separately `{sessionId, id, cancelled: true}`. Use `validQuestionResponse(request, response)` and independently recheck the native owner, execution, expiry and transport. Reply to the original native request, never by calling `prompt`.
- Approvals use `source: 'approval'`, complete review context and explicit request-local `choices`. The common UI sends `{sessionId, id, choiceID}` and offers only choices it can safely represent without secondary confirmation. Clarification answers never grant authority. `capabilities.approvalModes` lets a user discover profiles on a draft; it is not a catalog or a permission. Return the actual `approvalMode` choices from the owned session and implement `setApprovalMode` only when supported. Set and enforce native cancellation/expiry behavior in your driver; an expired request must not become approval.

## Prove the integration

Use `checkSessionAdapter` from the testing export against a controlled peer and disposable workspace. It creates and disposes **one session** to check identity, idle/empty state, JSON reads, subscription and cleanup. It sends no prompt and proves neither inference nor recovery; do not run it against a real provider as a harmless metadata probe.

To additionally check a no-selection first turn, explicitly opt in **only with a controlled synthetic peer and disposable workspace**:

```ts
await checkSessionAdapter(adapter, {
  cwd: isolatedWorkspace,
  firstTurn: { message: 'Scripted contract input', timeoutMs: 5000 },
});
```

A nonblank message is required; invalid opt-in options fail before adapter calls. This mode reads `modelCatalog(cwd)` if provided, then creates one owner. If the driver supports `prepareDraft`, it uses that instead of creation and checks the retained owner's preview as well. It sends exactly one prompt without model selection or permission grants. It requires an exact session/execution receipt with `acknowledgement: 'accepted'`; `pending` and `not-exposed` are not confirmed admission. When draft `current` is supplied, it checks provider/id/name against the accepted snapshot; omitted current may resolve later. It does not wait for or prove completion, inference, recovery, or consistency after subsequent configuration changes. Discovery, asynchronous reads, creation, dispatch and disposal have bounded waits (default 5000 ms each, configurable from 1 to 60000). A timeout is uncertainty, not cancellation or permission to retry; cleanup is attempted, including retirement of a late-created owner. Never use this mode as a live-provider probe. The default invocation above still discovers nothing and sends no prompt.

Then test real protocol behavior with a synthetic peer: first dispatch and refusal, uncertain admission, duplicate/missing history, exact-ID Stop, interaction expiry, transport loss and disposal. For claimed cold-open support, restart over the same storage, restore the same nonempty transcript and verify the next request carries the original context without replay. Exercise your independent module against the **packed package**, not source aliases. The external fixture and installed-consumer test above establish that packaging boundary, not compatibility with any real provider.
