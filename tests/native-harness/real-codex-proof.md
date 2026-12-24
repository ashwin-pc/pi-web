# Real Codex harness, synthetic model proof

Run (opt-in, requires the installed exact version):

```sh
PI_WEB_TEST_REAL_CODEX=1 npx vitest run tests/native-harness/real-codex-*.test.ts tests/native-harness/codex-rewind-real.test.ts
# Optional: PI_WEB_REAL_CODEX_COMMAND=/absolute/path/to/codex
```

Use a pinned executable reporting `codex-cli 0.166.0` (`PI_WEB_REAL_CODEX_COMMAND` overrides the default).
The default suite skips this machine-dependent test rather than silently substituting a fake harness.

## What is real

The production `createCodexAdapter` launches the real Codex app-server. Codex initializes, creates its native thread, accepts the user turn, prepares its actual Responses request/tool catalog, interprets streamed model output, executes `exec_command` (`printf REAL_CODEX_TOOL_OUTPUT`), sends the resulting tool output to the model, and projects the final assistant answer through the production adapter. The test asserts both model requests, the correlated `function_call_output`, actual command output, and final native messages.

Only inference is replaced. A loopback HTTP fixture returns Responses SSE containing a deterministic tool call then final assistant message. This is not the synthetic app-server protocol peer used by the broader deterministic adapter tests. `realCodexFixture(command, { holdFinal: true })` is reusable by higher-level suite drivers. It exposes `command` and the isolated `env` for app-owned adapter construction, and `releaseFinal()` releases the deterministically held final model response. The proof verifies this held state before releasing it; disconnected held responses are discarded.

## Configuration and isolation

Public protocol/configuration sources checked before implementation:

- Installed `codex app-server --help`: default stdio transport and supported `-c key=value` configuration overrides.
- [Codex sample configuration](https://learn.chatgpt.com/docs/config-file/config-sample.md): custom `model_providers`, `base_url`, `wire_api = "responses"`, `requires_openai_auth`, retries, and local-provider example.
- [Public app-server protocol documentation](https://github.com/openai/codex/tree/main/codex-rs/app-server): existing production adapter handles JSON-RPC; no private transport or auth workaround is added here.

The fixture writes a new temporary config with a custom `local_fixture` provider targeting `http://127.0.0.1:<ephemeral port>/v1`, `requires_openai_auth = false`, zero configured retries, analytics/feedback disabled, and a read-only sandbox. The basic model and restart tests use `approval_policy = "never"`. Only the approval canary changes this to `on-request` with a temporary rule requiring review of the fixed `printf` command. Its allowlisted child environment contains only isolated `HOME`, `CODEX_HOME`, `TMPDIR`, and system `PATH`. It neither reads existing profiles nor passes ambient API keys, tokens, proxy variables, or provider configuration. The fixture asserts no Authorization header was sent. Everything is removed after the native process is disposed.

This is normal supported provider configuration, not interception, credential substitution, a fake executable, or an authorization bypass. No external inference/provider is configured or used. This test is **not** an OS-level egress firewall and does not prove absence of every possible incidental network attempt inside Codex.

## Exact scope and limits

- `real-codex-model` verifies the tool output and reasoning effort in the two model requests.
- `real-codex-restart` runs once with Pi plus Codex, and once with Codex alone as the default using an initially deferred draft. It restarts the application on the same isolated storage, checks identical nonempty messages and thread ID without sending another request, then verifies the third model request includes the original prompt, tool result and response as well as the new prompt exactly once.
- `real-codex-edit` uses native touch holds on phone and unfolded Fold. It stages a middle question, cancels, stages again, reloads, sends, and checks that both viewers see the changed history. Another tab's stale edit must fail without a model request. The correction and retained prefix, including the first command output, appear in the actual next request; the target and later questions are absent. A real server restart preserves the thread and the correction. `codex-rewind-real` also checks the driver directly. `thread/revert` requires paginated history; no legacy conversion or cross-process atomic head guard is implied.
- `real-codex-approval` verifies real `accept` and `cancel`, not `decline`. The adapter negotiates `experimentalApi` at initialization. In 0.166 the command approval request actually includes `availableDecisions`, present in `codex app-server generate-json-schema --experimental` but absent in the public schema. The temporary rule offers Allow once and Stop turn. Approval returns the real tool output to the model. Cancellation yields Command declined, a stopped turn and no second model request. Unknown choices and additional permissions fail closed; session and durable grants are not enabled.

These checks are separate from the [shared browser workflows](../../docs/harness-compatibility.md). They do not establish external inference, image support, every possible decision, or real model quality.
