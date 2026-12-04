# Scripted-provider SDK baseline

These additive tests exercise the normal Main CLI, Pi session factory, ModelRuntime and public SDK. Public `registerProvider`/`streamSimple` supplies finite model-transport responses; the SDK owns agent execution, tool invocation/results, cancellation, context and session entries. No AgentSession/factory replacement or raw stream override is used.

## Running and prerequisites

The fixture targets macOS/Linux with Node24+, POSIX UID/mode/process-group support and these admitted public tools:

- macOS: Command Line Tools framework Python3 (the supported3.9 executable or canonical Current alias), `/usr/bin/pgrep` and `/usr/sbin/lsof`.
- Linux: `/usr/bin/python3`, `/usr/bin/pgrep` and `lsof` at either `/usr/bin/lsof` or `/usr/sbin/lsof`.

Install missing prerequisites with your OS package manager (for example Debian/Ubuntu packages `python3`, `procps`, `lsof`; macOS Python uses Xcode Command Line Tools). The fixture lists the trusted absolute candidates when a tool is missing; shell, cwd and PATH overrides are not executable discovery mechanisms. Canonical targets, executable ownership/mode/identity and supported observer output are checked; missing, denied or unsupported prerequisites fail closed rather than install tools or skip assertions. Unix ownership checks are not a Windows ACL/process implementation. Supported targets do not imply every platform/interpreter combination has been runtime-certified.

```sh
npm run typecheck
npm run test:unit -- tests/scripted-model-provider.test.ts
# Pure policy/privacy units (no child process or model calls):
npm run test:unit -- tests/scripted-provider-resource-policy.test.ts tests/fixture-diagnostics.test.ts
# API-only SDK coverage, no Playwright browser installation needed:
npm run test:unit -- tests/session-scripted-provider-http.test.ts tests/session-scripted-provider-bindings.test.ts tests/session-sdk-attachment-bindings.test.ts
npm test
```

Canonical typecheck checks the application and `tests/tsconfig.sdk-baseline.json`. The full runner keeps typecheck and build parallel, then unit, package-startup, the viewport/auth queue and finally isolated E2E. Its npm tasks use the caller-selected absolute npm CLI through the current Node with `shell:false`; direct runner invocation without `npm_execpath` retains ordinary platform npm lookup. This adds no global installation directory to PATH and does not independently authenticate a caller-selected CLI.

## Transport and admission

One immutable synthetic definition supplies both fresh owned agent `models.json` and public provider registration. Early metadata permits intended initial model selection; it is not proof the extension loaded or transport ran. The unique custom API, `.invalid` base URL and literal inert key do not select a real provider. Zero fixture usage/cost is synthetic data, not measured billing.

Before every prompt, normal APIs and actual SDK callback receipts must agree on the owned session, source, model/API, active pure fixture tools, finite scenario binding and explicitly assigned name. Input refusal returns handled rather than relying on a thrown hook error. Attempts, admitted ordinals and terminal outcomes are independently bounded and correlated; title/retry/foreign calls are not silently ignored.

The immutable scenario plans cover plain output, held Unicode/Markdown streaming, echo-tool partial/final results, a thrown tool error, provider error, Stop and two-turn context. They are not arbitrary runtime payloads. The provider supplies model protocol only. Tool results and SDK lifecycle events are observed, never inserted by the driver.

## Owned CLI and isolation

Each host gets fresh private role directories/configuration and the measured current Node executable, exposed through a private Node-only bin rather than an added installation directory. The optional executable pin is an equality assertion against an actual measurement. Execution uses the owned workspace, not checkout context. A clean temporary path may have an ancestor named `.agents` or an empty `.pi`: names alone are not resources. Actual context files, `.agents/skills`, and unexpected `.pi` resource locations still refuse admission; there is no HOME exemption or adoption of personal settings. Agent/home/settings/environment isolation and physical resource ownership/containment remain required. No original credentials, profiles or model-engine CLI are required; public OS metadata tools are separate prerequisites.

Ordinary source edits no longer require updating a whole-tree digest, an `AGENTS.md` hash or a maintained spec/helper path list. Tests do not invoke Git source snapshots before/after each case. External review may still freeze writers and snapshot source independently. Runtime provider/API/model/input-source/nonce/session/ordinal/tool provenance, command/resource closure and executable/process ownership checks remain product-test guards, not source locks.

Main binds PORT0 normally. Listening progress is only a trigger: a bounded exact-live-PID TCP LISTEN observation, checked against kernel identity before and after, supplies the one literal loopback origin. An authenticated normal API request independently checks that endpoint. Ambiguous listeners, unsupported observations and identity changes fail closed. This uses no production ready IPC or new exit policy. Same-host synthetic trusted-external coverage is not passkey, browser or exact configured-origin parity.

Process/root/resource checks are cooperative observations, not an OS race-free lease, universal same-UID isolation or global filesystem sandbox. Any stronger controller write-denial policy has its own scope and evidence. Fixed observation and lifecycle budgets do not preempt stalled synchronous system calls.

## Settlement and evidence limits

Every owned SDK session is drained through normal abort/wait-idle APIs, requiring `idle:true` and numeric `pendingMessageCount:0`. Owned clients must close without captured transport errors. The host then requests controlled SIGTERM and requires actual exit/close in that expected mode, closed client sockets, scoped group and calibrated role-FD emptiness, stable role identity and the unchanged shared 35s work/55s lifecycle budget. A fulfilled socket close cannot erase a retained wire error. Forced, spontaneous, wrong-mode or uncertain retirement fails and retains the role. No signal authority survives leader exit.

Controlled termination is not graceful application disposal, `session_shutdown`-hook success, queued settings/UI flush, cold persistence or arbitrary active/native/remote work completion. Session-entry attribution and independent storage assertions have separate responsibilities.

On failure, SDK fixtures and supervisor readiness helpers print bounded sanitized stdout/stderr error causes and stacks: ordinary messages such as `session not found` and `expected201 got500`, error classes, recognized OS/Node codes and source line/column locations. Repository stack paths become `<project>/…`; other stack paths become `<external>`, and message paths/URLs are aliased. Structured payloads, quoted/opaque values, credential assignments, headers, environment and prompt/context data are redacted with labelled omissions; non-error log prose and function names are omitted. This is a diagnostic projection, not authorization to publish arbitrary raw application output. Critical HTTP/resource-count guards include expected/actual scalar metadata. Original errors/assertions remain the thrown causes; diagnostics do not consume successful HTTP bodies or delay the original immediate prompt202→messagesGET sequence. Existing pipe observers retain bounded data; this change adds no earlier drain scheduling. Supervisor stdout oracles and clocks are unchanged.

Startup diagnostics retain bounded raw head/tail bytes and classification buffers. Failure-only diagnostic files are exclusive mode0600 in the private owned role and capped at32KiB; retained raw channels are capped at16KiB. Base64 is not redaction: never upload these private captures, role directories or raw logs to CI/PR artifacts. The Linux API smoke job deliberately uploads none. Inspect private captures locally only when the public stack/code projection is insufficient. Diagnostic failure preserves primary causes without restoring or revoking an unrelated valid process capability. Callback phase markers distinguish entry/model/tool checks; they are not loaded-success, request-count or model-dispatch substitutes.

Fixture units, actual SDK HTTP/WS scenarios, browser rendering and legacy assertion equivalence are distinct evidence tiers. These tests do not automatically replace domain, component, wire, fault-injection or legacy simulator coverage. Per-case migration must preserve original assertions, negatives, helpers and variants. Validation results, platform qualifications and review-only evidence belong in separate retained reports or PR descriptions, not this maintained contract.

## Unseeded collapse, interleaving and whitespace bindings

`prepareNextFour` creates an empty actual SDK session; `nextFourDrain` runs only after the unchanged UI oracle. `collapsePaced` uses both complete rich Markdown blocks, existing chunk widths and4ms after every chunk, followed by a40ms public tool-call boundary. `interleavingRead` retains its prefix/trailing space,80ms text boundaries and150ms tool-call boundary. Both use two natural SDK assistant callbacks around the untouched builtin `read`, targeting exclusive owned `src/demo.ts` or `src/interleaving.txt` files. These are not a combined legacy mock message, renamed echo tool, browser gate or synthetic tool result. Public tool-call hooks expose no AbortSignal: the fixed boundary wait is bounded, not claimed preemptible. Model callbacks honor only an exposed native optional signal.

Whitespace UI inputs (` /reload`, ` !echo hi`) and wire inputs (`/reload`, `!echo hi`) are separate exact constants, not a trim/alias mechanism. SDK command dispatch precedes input handlers, so pre-prompt closure requires the actual public `pi.getCommands()` startup snapshot plus current normal `/api/session/context` and `/api/commands` reads. The context DTO has no prompts list; the existing commands endpoint supplies the public prompt-template/skill/extension-command projection. Only the exact existing web-only catalog and provider-only or provider+physically owned bundled auto-name module set are admitted. Paths, resolved paths, public source provenance, contribution schemas, empty skills/diagnostics and empty SDK commands must agree before Send. No reload/shell/command executor is invoked. Drains require the single exact user literal, one plain callback for whitespace (two for native reads), exact SDK context/history/model/source/tool-result attribution, real public entry IDs, completed lifecycle receipts and empty queues. This family adds no root-owner fields or wider lifecycle/process authority.

## Session-default pin/reuse bindings

`prepareSessionDefaults` binds the sole actual startup SDK root and names only that root `Current mock session`, without seeding conversation. A finite journal admits two or three browser-created SDK sessions by real public `session_start` identity/reason/cwd/previous-session-file receipts. Their successful normal New responses independently join those actual IDs after the original UI assertions. Hello admission checks this exact startup membership; UUID shape alone never establishes ownership. Browser-created sessions remain unnamed and conversationally empty, including metadata-only SDK entries, until their declared actual user input.

Only the three original ordinary literals are accepted for their preassigned real session roles. The approved input hook validates ownership/lineage/literal/empty-name/model/tools/commands before public `pi.setSessionName`, rechecks that exact declared name before `before_agent_start`, then allows one plain `Mock response.` callback at text index0. No slow/pending profile, producer hold, settlement prewait or response gate is added; blank roles never infer. Existing always-named profiles remain strict. Root public context/command closure happens before browser flow. New sessions share the owned cwd/agent/settings and explicitly known modules; actual startup and input-time public command checks protect the exact ordinary non-command literals. Per-new-role HTTP context/command checks happen after the original oracles, not through a self-HTTP input gate or held creation response. No context prompts/resourceLoader field is invented. Existing next-four command-literal pre-Send closure is unchanged.

Post-oracle drains require complete one-to-one creation joins, exact SDK allocation count, actual independent user/assistant histories and public entry IDs, no blank-role callbacks, zero conversational counts on blank/root sessions, normal empty queues, expected persisted preference and actual lane state. Public session-file paths and predecessor links are metadata observations: no claim that a lazy blank session has a physically persisted file. Cleanup can synchronize only this finite actual SDK startup membership into the existing app-session owner set, even on an early UI failure; this is not process/OS-role adoption or a new health protocol. Work/lifetime budgets and Control's ten-field ownership ABI are unchanged.
