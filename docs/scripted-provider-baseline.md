# Real-SDK compatibility tests

Mocked application tests cannot detect Pi SDK changes to event order, tool execution,
retained context or session lifecycle. These tests run the normal server and real SDK
with a deterministic local provider, so those regressions can fail CI without a model
service, credentials or generated answers.

The mocked tests, their screenshot baselines and supported devices remain enabled.
This is complementary compatibility coverage, not a replacement UI suite.

## Scope

- Eight API foundations exercise startup, replies, streaming, tool results and errors,
  cancellation and retained two-turn context.
- Six API integrations exercise runtime/event ordering, native tools, attachment
  privacy, background work, explicit session routing and abort.
- Twenty-four browser scenarios connect real execution to tool cards, pending input,
  runtime switching, tree navigation, quotes, literal command-like input, thinking,
  errors, Markdown, custom messages and compaction/recovery. These are 27 Playwright
  tests because one Markdown scenario runs four plain/batched × paced/bursty variants.
  The existing mobile, tablet and desktop projects produce 27 × 3 = 81 records.

[Issue #322](https://github.com/ashwin-pc/pi-web/issues/322) tracks abort during tool
execution, resuming after a server restart and automatic model-request retries.
Those capabilities are not claimed here. Branch-summary retry is a different,
explicitly exercised SDK operation.

## Fixture design

`scripted-provider.ts` registers a local provider and two tools through the public
SDK. It executes declarative steps: text, thinking, tool calls, errors, delays and
named hold/release gates. Scripts are selected by actual session ID or first input;
a default script can answer the SDK's own summarization requests. Example scripts
are data, not provider branches. There are no scenario codecs, nonce/name admission
rules, role registries or session-count bounds.

An append-only JSONL log records actual model requests (messages, tools, model and
native signal), responses and SDK lifecycle events. Behavioral assertions live in
the specs or focused assertion helpers, rather than provider-side refusals. The
SDK—not the fixture—owns the agent loop, native tools, messages, history, queues,
compaction and branch-summary retries. A configured input hook invokes the public
`ctx.compact()` operation; it does not manufacture its result.

`ScriptedHost` handles normal CLI startup, public HTTP/WebSocket access, scripts,
gate releases and cleanup. Each run creates a temporary home, agent directory,
workspace and web home. There is no executable attestation, external process
observer, file-descriptor census or diagnostic publication protocol.

The server currently logs the **configured** port: `PORT=0` prints port zero, and no
existing interface publishes the allocated address. Like the supervisor tests, this
fixture reserves a free loopback port and starts the normal server there. It retries
only an observed `EADDRINUSE` collision, within the same startup budget. Readiness
joins the HTTP session ID to the provider's actual SDK startup observation; it does
not infer ownership from a log line or a default session list.

Teardown closes browser clients and WebSockets, aborts owned SDK sessions through
the API, then signals and waits for the spawned process group. TERM escalates to
KILL if needed, and temporary files are removed. Cancellation assertions run before
this cleanup: killing a test server is not evidence that SDK abort worked. Ordinary
work/lifecycle budgets remain 35/55 seconds.

The SDK fixtures need Node and the existing test dependencies, not Python, pgrep or
lsof. CI exercises macOS and Linux; Windows SDK execution is not claimed.

## Configured extensions, not default-builtin coverage

The isolated agent settings use Pi's supported exact resource exclusions:

```json
{"extensions": ["/absolute/path/to/scripted-provider.ts", "-builtin:codemode", "-builtin:tool-search", "-builtin:mcp"]}
```

Pi 1.10 documents `-builtin:<name>` in Settings → Resources and the public
`InlineExtension.builtin` API. Tests observe the effective resource/tool/command
catalogs: the provider and required ordinary tools must exist, while the configured
builtin extensions, their tools and MCP command must be absent. They tolerate
unrelated catalog entries, additive fields and reworded help text. Active tools and
actual model inputs/results are still checked for the scenario being exercised.
Main's default-builtin tests and product configuration are unchanged.

## Running

```sh
npm ci
npm run typecheck
npm run typecheck:sdk
npm run build
npm run test:unit -- tests/scripted- tests/session-scripted-provider- tests/session-sdk-
npx playwright test tests/e2e/sdk-*.spec.ts --project=mobile --project=tablet --project=desktop --retries=0
npm test
```

The ordinary full suite includes this coverage. The existing opt-in video recorder
is unchanged. There are no new SDK screenshot baselines or production migrations.
