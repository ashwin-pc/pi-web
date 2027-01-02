# Harness compatibility

[Setup and rollback](native-harnesses.md) · [Model settings](native-model-selection.md) · [Antigravity profiles](antigravity.md) · [Open gaps and opt-in probes](../probes/native-parity/README.md)

The [public harness API](harness-authoring.md) makes agents interchangeable for common operations, not identical in capability. A disabled control, a safe refusal and a simulated tool card are **not** evidence of a working feature. Keep installed-agent evidence separate from the deterministic browser contract.

## User flows

The shared tests run through the ordinary authenticated app. Pi uses the actual SDK with scripted model responses; Codex and Antigravity use deterministic app-server and ACP peer subprocesses. Some application-only layout tests use mock Pi. “Yes” means covered at this layer only. Tests do not use live online inference.

| User outcome | Pi | Codex | Antigravity |
| --- | --- | --- | --- |
| New session, choose folder, preserve text | Yes | Yes, deferred | Yes, deferred |
| [Shared web guidance](native-harnesses.md#shared-web-guidance) without modifying user text | SDK system append | New thread, if operator instructions can be preserved | Advertised ACP append on new/load or vendor append on new |
| First-message model choice, change next turn, repair stale choice | Yes | Staged until turn start | Prepared session and native acknowledgement |
| Thinking selector | Model-dependent | Advertised reasoning efforts | Advertised `thought_level` |
| Send, stream, see one user message and expandable tools | Yes | Yes | Yes |
| Switch sessions, restore partial text on return and browser reconnect | Yes | Yes | Yes |
| Stop, retain partial text, see neutral Stopped after reload, finish follow-up | Yes | Yes | Yes |
| Allow or deny a reviewed action once | SDK bash and file effect | Peer decision receipt | Peer decision receipt |
| Recover pending approval after last viewer leaves; use in-page Stop while pending | Yes | Yes | Yes |
| Answer a question within the current turn | SDK select, input and editor | Non-secret user input on 0.166.0 and 0.180.0 (installed test on 0.166.0 only) | ACP forms, including multi-select and Other |
| Discover approval profiles next to the model | No native profile control | Next turn | Immediate, when advertised |
| Rename and keep name after reload | Yes | Host metadata | Host metadata |
| Queue plain-text follow-ups through browser reload | Yes | In-memory host FIFO | In-memory host FIFO |
| Reopen nonempty history after actual server restart and complete follow-up | Yes | Yes, also installed CLI | Verified text, selected completed tools and narrowly corroborated interrupted first turns |
| Correct an earlier question, discard later context, continue | Yes, via Pi tree | Not exposed | **No**: no native prefix rewind |
| Navigate alternate branches | Pi-specific | Not applicable | Not applicable |
| Mid-turn steering, attachments, retry, compaction, materialized history deletion | Pi features | Not enabled | Not enabled |
| Pi extensions, Notepad panel and tool, shipped orchestrator | Pi only | Not registered | Not registered |
| Cross-harness workers or transparent transfer of conversations | Not supported | Not supported | Not supported |

### What the checks establish

- `context.test.ts` checks package-relative, immutable host delivery to both driver kinds. `pi-session-factory.test.ts`, `codex-guidance.test.ts` and `antigravity-guidance.test.ts` check instruction delivery and preservation. `web-guidance-browser.test.ts` uses a scripted ACP reply and an actual workspace artifact to exercise authenticated, sandboxed HTML in chat, in its own tab and after cold reopen. These checks do not establish live model compliance, vendor persistence or pricing.
- `tests/native-harness/conformance*.test.ts` exercises shared user outcomes. `fixtures/conformanceDriver.ts` provisions the SDK or protocol peer and translates model events and receipts. `mixed-composer-navigation.test.ts` switches between a mock Pi suggestion and a pending native decision, including overview, reload, independent drafts and a touch-accessible Stop. `session-creation.test.ts` covers the Pi-only path and first-send guards. `native-registration.test.ts` checks disabled-owner behavior with saved bindings.
- `host-ownership.test.ts` covers first-entry defaults, retired IDs, deletion and ticketed WebSocket reconnect. `indexed-ownership.test.ts` reverses two independent defaults and rejects conflicting claims. `binding-ledger.test.ts` checks migration and draft retirement; `native-admission-reopen.test.ts` exercises [exact-ID recovery](native-harnesses.md#if-a-send-is-uncertain) and refusal without replay. `harness-ui-capabilities.test.ts` checks a restart warning for a single registered harness and extension health while switching between a non-Pi default and Pi. `harness-host.test.ts` drives the same standalone JavaScript driver from source with Pi imports forbidden and, in the separate install check, through an actual shipped CLI without Pi. The external fixture tests host behavior, not compatibility with a third-party provider.
- Stopping requires a terminal observation, not an HTTP acknowledgement. Pi keeps explicit Stop provenance in memory without rewriting the SDK log. After SDK unload or restart an earlier abort can return to ordinary interruption recovery. Partial text, reload and successful same-session follow-up are tested separately from cold history restoration.
- A shell command stays a command, even when classified as a file read. Preserve actual tool names, arguments, results and native titles. `conformance-operations` checks similar operations and diff presentation. `conformance-shared-read` injects identical controlled inputs to compare rendering **only**; it doesn't prove native availability of Pi's `read` tool.
- `pi-extension-approval.test.ts` uses `tool_call` to gate actual SDK bash. It checks one file append on approval and none on decline or in-page Stop after reload. The same file tests real SDK select, input and multiline editor calls. `structured-questions-browser` checks session ownership, two viewers and a single ACP prompt. `codex-question-browser` checks exact peer replies, separate permissions, native resolution and Stop. `conformance-approval-decisions` checks exact peer decisions after touch interactions, not command execution. `antigravity-cold-reopen-browser` checks recovery guidance and no silent replacement, not successful restoration.
- Pi message-action and conversation-tree browser tests check immediate navigation, the loaded original prompt and retained branches. Earlier-message Edit is not exposed for Codex or Antigravity; standalone `codex-rewind.test.ts` and opt-in `codex-rewind-real.test.ts` cover only the driver's native capability. `verified-reopen.test.ts` checks successful ACP load, incomplete replay and interruption; `antigravity-replay.test.ts` covers reordered, changed and unsupported content.
- The [gap probes](../probes/native-parity/README.md) require actual edit, restart, pending review and extension outcomes and intentionally fail on unsupported paths. The Pi worker check invokes the shipped `sessions` tool, opens the child, verifies one saved completion and checks parent follow-up context. Native registration probes do not simulate a successful worker.

## Installed agents

| Target | Verified scope | Not established |
| --- | --- | --- |
| Pi SDK 1.10.0 | [Scripted provider](scripted-provider-baseline.md), real SDK tools, extensions and browser workflows | External provider behavior |
| Codex 0.180.0 | [Pinned public and negotiated experimental schemas](../tests/native-harness/fixtures/codex-0.180.0/README.md), scripted initialization, model/effort and policy selection, conservative approval decisions, bounded history and turn admission | Live CLI round trip, account authentication, provider readiness or any other protocol version |
| Codex 0.166.0 | Real app-server with [loopback Responses model](../tests/native-harness/real-codex-proof.md): tool execution, reasoning, streaming, Stop/reconnect, approved vs cancelled command, nonempty restart, durable `userMessage.clientId` and turn identity on `thread/read` after restart, standalone driver `thread/revert` and next-request context | Live provider, all native policy combinations or other CLI versions |
| Codex 0.155.0-alpha.16 | Legacy pinned protocol fixtures only | Installed CLI compatibility in this run |
| Antigravity 1.5.14 | Network-confined ACP v1 metadata, catalog, model and thought-level changes, same-prompt `ask_question` answers with a scripted provider, invalid choice rejection and [same-session text recovery and follow-up](antigravity.md#verified-restart-recovery) with the installed CLI and a loopback Gemini endpoint | External inference, unrestricted approvals, arbitrary tools, arbitrary histories or Edit |

`real-codex-question.test.ts` uses the installed 0.166.0 CLI with `default_mode_request_user_input` enabled **only in a disposable test profile**. A scripted loopback model receives the chosen label as the original tool result. pi-web does not turn this experimental feature on for users. `real-antigravity-question.test.ts` checks single choice, multiple questions and multi-select with or without an additional custom answer in the next scripted provider request.

Both examples use the same registration path. For Codex, both standalone and in a mixed catalog, the restart test asserts exact web/thread identity and restored messages, **no** model request on reopen, then prior prompt, tool output and answer in the next model request. Antigravity's `session/load` also acknowledged a nonexistent ID. A matching witness or independent native corroboration of a lost first execution is required. See [approval modes and scopes](native-harnesses.md#change-approval-mode). The installed test verifies the original text exchange appears in the follow-up model request after the server stops and starts again.

## Reproduce

From a clean checkout (Node 24+, supported Chromium environment):

```sh
npm ci
npx playwright install chromium
npm run typecheck
npm run typecheck:sdk
npm run typecheck:native-harness
npm run build
npm run test:native-harness  # focused Vitest run; build first
npm run test:harness-install # fresh npm consumer, no Pi; registry/cache and Chromium required
npm test                     # full parallel runner including package smoke and E2E
```

The native browser tests use production assets and Chromium even when run via `npm run test:unit`. Real CLI checks skip unless explicitly requested. Substitute the path to your installed binary. The Antigravity checks require macOS with `sandbox-exec`.

```sh
PI_WEB_TEST_REAL_CODEX=1 PI_WEB_REAL_CODEX_COMMAND="$(command -v codex)" \
  npx vitest run tests/native-harness/real-codex-*.test.ts tests/native-harness/codex-rewind-real.test.ts \
  tests/native-harness/conformance.test.ts tests/native-harness/conformance-tools.test.ts \
  tests/native-harness/conformance-navigation.test.ts
PI_WEB_TEST_REAL_ANTIGRAVITY_MODELS=1 PI_WEB_REAL_ANTIGRAVITY_COMMAND="$(command -v agy)" \
  npx vitest run tests/native-harness/real-antigravity-models.test.ts
PI_WEB_TEST_REAL_ANTIGRAVITY_REPLAY=1 PI_WEB_REAL_ANTIGRAVITY_COMMAND="$(command -v agy)" \
  npx vitest run tests/native-harness/real-antigravity-replay.test.ts
PI_WEB_TEST_REAL_ANTIGRAVITY_RESTART=1 PI_WEB_REAL_ANTIGRAVITY_COMMAND="$(command -v agy)" \
  npx vitest run tests/native-harness/real-antigravity-restart.test.ts
```

Set `PI_WEB_CAPTURE_HARNESS=1` for optional session-creation screenshots in `.pi/web/artifacts/native-harness/` or `PI_WEB_MIXED_EVIDENCE` to an ignored output directory for mixed-session screenshots. Keep review captures outside the repository history. Update this table with a new supported outcome only after a positive test of that outcome, including recovery where relevant.
