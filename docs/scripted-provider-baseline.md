# Real-SDK integration tests

These tests complement, rather than replace, pi-web's mocked application tests. Use the mock for deterministic application states, layout, screenshots and rendering edge cases. Use the real SDK where an assertion depends on harness execution or on the boundary between the harness and the application. This follows the [multi-harness testing contract](multi-harness-design.md#validation-plan).

## Coverage

The suite adds three layers:

- **Eight API foundation tests:** normal CLI startup, plain reply, gated stream, tool round trip, tool error, provider error, cancellation and two-turn context.
- **Six API compatibility scenarios:** mapped event ordering and runtime updates, genuine tool calls/results in history, attachment privacy, background execution, explicit session routing and abort.
- **24 browser integration scenarios:** real tool lifecycle and pending-tool restoration, generated edit diffs, thinking and provider errors, steering/follow-up delivery, background runtime and request budgets, tree navigation, quote/history retention, empty-session reuse, literal command-like input, streaming Markdown, extension custom messages, compaction/retry and continuing a genuinely incomplete tool-result turn.

Parameterized cases still run their supported variants and all maintained browser viewports. Existing mocked tests and their screenshot baselines remain enabled and unchanged. There are no additional SDK screenshot baselines. The original opt-in activity video recorder remains a separate capture tool, not a coverage count.

### Known gaps

[Issue #322](https://github.com/ashwin-pc/pi-web/issues/322) tracks missing SDK compatibility tests for:

1. Stopping while a tool is executing, including a decision on the resulting user-visible recovery state.
2. Reopening stored sessions after a server restart.
3. Automatic retry of a failed model request, including event order and attempt counts.

A passing suite does **not** establish these behaviors. The provider-error foundation test deliberately disables automatic retry; branch-summary retry coverage is a different operation. These gaps are follow-up work, not implemented here.

## Running

```sh
npm run typecheck
npm run typecheck:sdk
npm run test:unit -- tests/session-scripted-provider-http.test.ts
npx playwright test tests/e2e/sdk-*.spec.ts --project=mobile --project=tablet --project=desktop
npm test
```

The SDK typecheck follows the retained test entry points and their imported fixtures. CI and the full parallel runner require it in addition to the application typecheck. The full runner also builds fresh assets and runs unit, package-startup and browser tests.

The fixture requires Node 24+, POSIX ownership/process-group support, Python, `pgrep` and `lsof`:

- macOS: Xcode Command Line Tools Python, `/usr/bin/pgrep`, `/usr/sbin/lsof`.
- Linux: `/usr/bin/python3`, `/usr/bin/pgrep`, `/usr/bin/lsof` or `/usr/sbin/lsof` (typically packages `python3 procps lsof`).

Missing or unsupported prerequisites fail explicitly; the tests do not install tools, use personal agent configuration or call an external model service. Windows is not currently supported by this fixture.

## How execution stays genuine

The fixture launches the normal CLI in a fresh private workspace and uses the public `registerProvider`/`streamSimple` interface to supply finite model responses. Pi owns session IDs, model callbacks, context, tool execution/results, lifecycle events, queues and persisted entries. There is no replacement AgentSession/factory, injected lifecycle stream or fabricated tool result.

The isolated agent settings explicitly disable the application's three default builtin extensions (`codemode`, `tool-search`, `mcp`) through the SDK's supported `-builtin:<name>` entries. This preserves the fixture's deliberately closed command/tool surface; it does not replace those extensions or change product defaults. Their application-default behavior has separate product tests. No wildcard exclusion is used, so a future unexpected builtin still fails the existing command/resource checks. This compatibility suite exercises isolated configured extensions, not default-builtin coverage. The syntax is documented in Pi 1.10's Settings → Resources and SDK → InlineExtension references. The startup foundation test verifies the actual public resource catalog, configured tools and command list: these three extensions and their tools/command must be absent, while the provider and expected ordinary tools remain present.

Pi 1.10 rebuilds its tool registry during tree navigation. The fixture uses the public `session_tree` hook to restore its declared two-tool loadout for the three tree/summary profiles before another turn. The public resource check accounts for that ninth registered handler; unexpected tools and foreign model identity still fail. Builtin read/edit profiles are not changed by this hook.

Each prompt is correlated with the actual session, provider/model/API, input source, finite request ordinal and tool loadout. API, WebSocket and native-session observations are checked independently. Browser integration assertions run before supplemental drains and source checks; these checks do not substitute for the UI assertions.

Native tools operate on owned files. The showcase API observes real concurrent read/edit results, including valid intermediate read states, and verifies the final edited bytes independently. Whitespace command-like input is checked against the public command/resource catalog before submission, so the test cannot accidentally execute reload or shell commands.

## Isolation, cleanup and diagnostics

Each host owns its temporary workspace, agent settings, listener and process group. The current Node executable is measured; external observer tools are admitted from fixed platform paths. A kernel listener observation and authenticated API request establish the serving origin. This is cooperative test isolation, not a sandbox against hostile same-user processes.

The fixed work/lifecycle budgets remain 35/55 seconds. Cleanup drains owned SDK sessions through normal abort/wait-idle APIs, closes registered browser clients, requests controlled SIGTERM and checks exit/close, process-group and scoped file-handle retirement. Cleanup failure preserves the primary assertion failure and retains uncertain resources for inspection. This is not proof of graceful application shutdown or persistence across restart.

Failure diagnostics expose bounded sanitized error causes/stacks and scalar metadata. Private role captures may contain raw data and must not be uploaded to PR or CI artifacts. Usage/cost values from the synthetic provider are fixture data, not performance or billing measurements.
