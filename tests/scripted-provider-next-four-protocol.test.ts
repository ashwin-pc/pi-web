import { describe, expect, it } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { API, MODEL, PROVIDER, inputForRequest, maximumRequests } from "./fixtures/scriptedProviderControl.js";
import { assertBuiltinReadTools, markdownChunks, streamingMarkdownFixtureBlocks } from "./fixtures/scriptedProviderMarkdown.js";
import { nextFourPlans, isNextFourScenario, nextFourRead, nextFourText, nextFourChunks, nextFourChunkDelay, nextFourReadDelay, nextFourInteractionPause, sanitizedMappedEvent, assertSanitizedMappedEvents, nextFourToolCallId,
  assertNextFourInput, assertNextFourContext, assertNextFourReadCall, assertNextFourReadPhase, assertNextFourSignal, assertRunningTimerObservations, type RunningTimerRefresh,
  assertEmptyPublicCommands, assertNextFourStartupCommands, assertNextFourResourceClosure, nextFourWebCommands, type NextFourScenario } from "./fixtures/scriptedProviderNextFour.js";

// ROOTLESS finite validators, NOT a session/agent emulator, native tool run or command invocation.
const id = "33333333-3333-4333-8333-333333333333";
const identity = { provider: PROVIDER, model: MODEL, api: API };
const scenarios = Object.keys(nextFourPlans) as NextFourScenario[];
const user = (scenario: NextFourScenario) => ({ role: "user", content: [{ type: "text", text: nextFourPlans[scenario].wireInput }], timestamp: 1 });
function turns(scenario: NextFourScenario): unknown[] {
  const read = nextFourRead(scenario)!;
  return [user(scenario), { role: "assistant", ...identity, stopReason: "toolUse", content: [
    { type: "text", text: nextFourText(scenario, 1) }, { type: "toolCall", id: nextFourToolCallId(id), name: "read", arguments: { path: read.path } },
  ] }, { role: "toolResult", toolCallId: nextFourToolCallId(id), toolName: "read", isError: false, content: [{ type: "text", text: read.contents }] }];
}
const context = (messages: unknown[]) => messages as TranscriptContext["messages"];
const paths = { provider: "/fixture/scripted-model-provider.ts", bundled: "/fixture/.pi/extensions/auto-session-name.ts" };
function closedResources(includeBundled = true) {
  const extension = (provider: boolean) => ({ path: provider ? paths.provider : paths.bundled, resolvedPath: provider ? paths.provider : paths.bundled,
    sourceInfo: { path: provider ? paths.provider : paths.bundled, source: provider ? "local" : "cli", scope: provider ? "user" : "temporary", origin: "top-level" },
    contributions: { tools: provider ? 2 : 0, commands: 0, handlers: provider ? 8 : 1, renderers: 0, flags: 0, shortcuts: 0 } });
  return { extensions: [extension(true), ...(includeBundled ? [extension(false)] : [])], skills: [], diagnostics: [] };
}
function closedCommands() {
  return { ok: true, commands: nextFourWebCommands.map(command => ({ ...command, source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } })) };
}

describe("next-four finite transport/input contracts ROOTLESS", () => {
  it("filters ordinary SDK lifecycle events before reading optional assistant update fields", () => {
    for (const type of ["agent_start", "message_start", "message_end", "agent_end", "turn_start", "turn_end", "tool_execution_update"]) expect(sanitizedMappedEvent({ type })).toBeUndefined();
    for (const type of ["tool_execution_start", "tool_execution_end"]) {
      const event = { type }; expect(sanitizedMappedEvent(event)).toBe(event);
    }
    const text = { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "actual" } };
    expect(sanitizedMappedEvent(text)).toBe(text);
    expect(sanitizedMappedEvent({ type: "message_update", assistantMessageEvent: { type: "toolcall_start" } })).toBeUndefined();
    expect(() => sanitizedMappedEvent({ type: "message_update" })).toThrow();
    expect(() => sanitizedMappedEvent(null)).toThrow();
  });
  it.each(scenarios)("%s admits only its exact wire literal and finite callback bound", scenario => {
    const plan = nextFourPlans[scenario];
    expect(Object.isFrozen(plan)).toBe(true);
    expect(isNextFourScenario(scenario)).toBe(true);
    expect(() => assertNextFourInput(scenario, plan.wireInput)).not.toThrow();
    expect(() => assertNextFourInput(scenario, ` ${plan.wireInput}`)).toThrow();
    expect(() => assertNextFourInput(scenario, `${plan.wireInput}\t`)).toThrow();
    expect(maximumRequests(scenario)).toBe(plan.requests);
    for (let request = 1; request <= plan.requests; request++) expect(inputForRequest(scenario, request)).toBe(plan.wireInput);
    for (const request of [0, 3, NaN, 1.5]) expect(() => nextFourText(scenario, request)).toThrow();
    if (plan.requests === 1) expect(() => inputForRequest(scenario, 2)).toThrow();
  });
  it("keeps leading UI bytes distinct from normalized wire literals without trim aliases", () => {
    expect(nextFourPlans.whitespaceReload.uiInput).toBe(" /reload");
    expect(nextFourPlans.whitespaceReload.wireInput).toBe("/reload");
    expect(nextFourPlans.whitespaceShell.uiInput).toBe(" !echo hi");
    expect(nextFourPlans.whitespaceShell.wireInput).toBe("!echo hi");
    for (const scenario of ["whitespaceReload", "whitespaceShell"] as const) expect(() => assertNextFourInput(scenario, nextFourPlans[scenario].uiInput)).toThrow();
    expect(isNextFourScenario("__proto__")).toBe(false);
    expect(isNextFourScenario("fixture:plain")).toBe(false);
  });
  it("uses both exact full rich blocks and existing UTF16 chunk widths with4ms after every chunk", () => {
    for (const request of [1, 2]) {
      expect(nextFourText("collapsePaced", request)).toBe(streamingMarkdownFixtureBlocks[request - 1]);
      expect(nextFourChunks("collapsePaced", request)).toEqual(markdownChunks(request - 1));
      expect(nextFourChunks("collapsePaced", request).join("")).toBe(streamingMarkdownFixtureBlocks[request - 1]);
      for (let index = 0; index < nextFourChunks("collapsePaced", request).length; index++) expect(nextFourChunkDelay("collapsePaced", request, index)).toBe(4);
    }
    expect(nextFourReadDelay("collapsePaced")).toBe(40);
    expect(nextFourRead("collapsePaced")).toEqual({ path: "src/demo.ts", contents: "benchmark reference contents" });
  });
  it("keeps sanitized rich bytes, paced scheduling and both original600ms boundaries", () => {
    expect(nextFourPlans.sanitizedPaced.input).toBe("streaming markdown benchmark paced interaction pause");
    for (const request of [1, 2]) {
      expect(nextFourChunks("sanitizedPaced", request)).toEqual(markdownChunks(request - 1));
      expect(nextFourText("sanitizedPaced", request)).toBe(streamingMarkdownFixtureBlocks[request - 1]);
      expect(nextFourChunkDelay("sanitizedPaced", request, 0)).toBe(4);
    }
    expect(nextFourReadDelay("sanitizedPaced")).toBe(40);
    for (const phase of ["before-first-text-end", "after-read"] as const) {
      expect(nextFourInteractionPause("sanitizedPaced", phase)).toBe(600);
      expect(nextFourInteractionPause("collapsePaced", phase)).toBe(0);
    }
  });
  it("validates sanitized mapped bytes/order only after the UI oracle", () => {
    const text = (index: number) => [
      { assistantMessageEvent: { type: "text_start", contentIndex: 0 } },
      { assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: streamingMarkdownFixtureBlocks[index] } },
      { assistantMessageEvent: { type: "text_end", contentIndex: 0, content: streamingMarkdownFixtureBlocks[index] } },
    ];
    const start = { type: "tool_execution_start", toolName: "read", toolCallId: nextFourToolCallId(id) };
    const end = { ...start, type: "tool_execution_end", isError: false };
    const events = [...text(0), start, end, ...text(1)];
    expect(() => assertSanitizedMappedEvents(events, id)).not.toThrow();
    for (const bad of [events.slice(1), events.slice(0, -1), [...text(0), end, start, ...text(1)], [...events, ...text(1)], [...text(0), { ...start, toolCallId: "foreign" }, end, ...text(1)]]) expect(() => assertSanitizedMappedEvents(bad, id)).toThrow();
  });
  it("retains interleaving prefix space/automatic80ms text boundaries and150ms read boundary", () => {
    expect(nextFourChunks("interleavingRead", 1)).toEqual(["Let me check that for you. "]);
    expect(nextFourChunks("interleavingRead", 2)).toEqual(["Done reading."]);
    expect(nextFourChunkDelay("interleavingRead", 1, 0)).toBe(80);
    expect(nextFourChunkDelay("interleavingRead", 2, 0)).toBe(80);
    expect(nextFourReadDelay("interleavingRead")).toBe(150);
    expect(nextFourRead("interleavingRead")).toEqual({ path: "src/interleaving.txt", contents: "file contents here" });
    expect(() => nextFourChunkDelay("interleavingRead", 1, 1)).toThrow();
    expect(() => nextFourReadDelay("whitespaceReload")).toThrow();
  });
  it("keeps progress demo automatic15000ms read separate from the150ms screenshots profile", () => {
    expect(nextFourPlans.runningTimerRead.input).toBe("progress demo");
    expect(nextFourPlans.runningTimerRead.requests).toBe(2);
    expect(nextFourChunks("runningTimerRead", 1)).toEqual(["Let me check that for you. "]);
    expect(nextFourChunks("runningTimerRead", 2)).toEqual(["Done reading."]);
    for (const request of [1, 2]) expect(nextFourChunkDelay("runningTimerRead", request, 0)).toBe(80);
    expect(nextFourReadDelay("runningTimerRead")).toBe(15_000);
    expect(nextFourRead("runningTimerRead")).toEqual({ path: "src/interleaving.txt", contents: "file contents here" });
    for (const input of ["slow pending tool refresh", "interleaving test with tool", "quiet runtime", "slow progress demo"]) expect(() => assertNextFourInput("runningTimerRead", input)).toThrow();
    expect(nextFourPlans.interleavingRead.input).toBe("interleaving test with tool");
    expect(nextFourReadDelay("interleavingRead")).toBe(150);
  });
  it("joins native current-session start/end with the same persisted pending call after reload AND return", () => {
    const startedAt = "2026-01-01T00:00:00.000Z"; const callId = nextFourToolCallId(id); const entryId = "assistant-entry";
    const start = { type: "tool_execution_start", toolName: "read", toolCallId: callId, args: { path: "src/interleaving.txt" }, startedAt };
    const end = { type: "tool_execution_end", toolName: "read", toolCallId: callId, isError: false, result: { content: [{ type: "text", text: "file contents here" }] }, startedAt };
    const wire = (event: unknown) => ({ type: "agent_event", sessionId: id, event }); const events = [wire(start), wire(end)];
    const refresh = (phase: "reload" | "return", change: { startedAt?: string; entryId?: string; path?: string; model?: string } = {}): RunningTimerRefresh => {
      const call = { type: "toolCall", name: "read", id: callId, arguments: { path: change.path ?? "src/interleaving.txt" }, startedAt: change.startedAt ?? startedAt };
      return { phase, sessionId: id, payload: { messages: [
        { role: "user", raw: user("runningTimerRead") },
        { role: "assistant", entryId: change.entryId ?? entryId, raw: { role: "assistant", ...identity, model: change.model ?? MODEL, stopReason: "toolUse", content: [{ type: "text", text: "Let me check that for you. " }, call] },
          toolCalls: [{ id: callId, toolName: "read", args: call.arguments, startedAt: call.startedAt }] },
      ] } };
    };
    const refreshes = [refresh("reload"), refresh("return")];
    expect(() => assertRunningTimerObservations(id, entryId, events, refreshes, identity)).not.toThrow();
    for (const changed of [events.slice(0, 1), [...events, wire(end)], [...events].reverse(), [{ ...wire(start), sessionId: "foreign" }, wire(end)],
      [wire({ ...start, toolCallId: "foreign" }), wire(end)], [wire(start), wire({ ...end, startedAt: "2026-01-01T00:00:01.000Z" })], [wire(start), wire({ ...end, isError: true })]]) {
      expect(() => assertRunningTimerObservations(id, entryId, changed, refreshes, identity)).toThrow();
    }
    for (const change of [{ startedAt: "2026-01-01T00:00:01.000Z" }, { entryId: "foreign-entry" }, { path: "/some/file" }, { model: "foreign" }]) {
      expect(() => assertRunningTimerObservations(id, entryId, events, [refresh("reload"), refresh("return", change)], identity)).toThrow();
    }
    for (const changed of [[refresh("reload")], [refresh("reload"), refresh("reload")], [{ ...refresh("reload"), sessionId: "foreign" }, refresh("return")],
      [refresh("reload"), { phase: "return" as const, sessionId: id, payload: { messages: [] } }], Array.from({ length: 17 }, () => refresh("return"))]) {
      expect(() => assertRunningTimerObservations(id, entryId, events, changed, identity)).toThrow();
    }
  });
  it.each(scenarios)("%s requires exactly the unseeded first user and no images/extra context", scenario => {
    expect(() => assertNextFourContext(context([user(scenario)]), scenario, 1, id, identity)).not.toThrow();
    for (const messages of [[], [user(scenario), user(scenario)], [{ ...user(scenario), content: [{ type: "text", text: "different" }] }],
      [{ ...user(scenario), content: [...user(scenario).content, { type: "image", data: "invalid", mimeType: "image/png" }] }]]) {
      expect(() => assertNextFourContext(context(messages), scenario, 1, id, identity)).toThrow();
    }
  });
  it.each(["collapsePaced", "sanitizedPaced", "interleavingRead", "runningTimerRead"] as const)("%s validates actual natural assistant/read result continuation context", scenario => {
    const messages = turns(scenario);
    expect(() => assertNextFourContext(context(messages), scenario, 2, id, identity)).not.toThrow();
    for (const changed of [messages.slice(0, 2), [messages[0], messages[2], messages[1]], [...messages, user(scenario)]]) {
      expect(() => assertNextFourContext(context(changed), scenario, 2, id, identity)).toThrow();
    }
    const prior = messages[1] as Record<string, unknown>; const result = messages[2] as Record<string, unknown>;
    for (const patch of [{ model: "foreign" }, { provider: "foreign" }, { api: "foreign" }, { stopReason: "stop" }, { content: [{ type: "text", text: "short approximation" }] }]) {
      expect(() => assertNextFourContext(context([messages[0], { ...prior, ...patch }, result]), scenario, 2, id, identity)).toThrow();
    }
    for (const patch of [{ toolName: "fixture_echo" }, { toolCallId: "wrong" }, { isError: true }, { content: [{ type: "text", text: "fake result" }] }]) {
      expect(() => assertNextFourContext(context([messages[0], prior, { ...result, ...patch }]), scenario, 2, id, identity)).toThrow();
    }
  });
  it("requires exact builtin call name, session-derived call ID and owned relative path", () => {
    for (const scenario of ["collapsePaced", "interleavingRead", "runningTimerRead"] as const) {
      const read = nextFourRead(scenario)!;
      expect(() => assertNextFourReadCall(scenario, id, "read", nextFourToolCallId(id), { path: read.path })).not.toThrow();
      for (const args of [{ path: "/some/file" }, { path: "../outside" }, { path: read.path, offset: 1 }]) expect(() => assertNextFourReadCall(scenario, id, "read", nextFourToolCallId(id), args)).toThrow();
      expect(() => assertNextFourReadCall(scenario, id, "fixture_echo", nextFourToolCallId(id), { path: read.path })).toThrow();
      expect(() => assertNextFourReadCall(scenario, id, "read", "wrong", { path: read.path })).toThrow();
    }
    expect(() => nextFourToolCallId("mock-current")).toThrow();
  });
  it("retains builtin read provenance/schema checks, not a renamed custom tool", () => {
    const info = { name: "read", sourceInfo: { source: "builtin", path: "<builtin:read>" }, parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } }, required: ["path"] } };
    expect(() => assertBuiltinReadTools(["read"], [info])).not.toThrow();
    for (const changed of [{ ...info, sourceInfo: { source: "extension", path: "/fake/read.ts" } }, { ...info, parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } }]) expect(() => assertBuiltinReadTools(["read"], [changed])).toThrow();
    expect(() => assertBuiltinReadTools(["read", "bash"], [info])).toThrow();
  });
  it("rejects absent first admission, replay/overlap and terminal read claims", () => {
    const phase = { input: true, done: true, claimed: false, error: false, aborted: false };
    expect(() => assertNextFourReadPhase(phase)).not.toThrow();
    for (const patch of [{ input: false }, { done: false }, { claimed: true }, { error: true }, { aborted: true }]) expect(() => assertNextFourReadPhase({ ...phase, ...patch })).toThrow();
  });
  it("uses only an exposed native optional signal; aborted signals fail without a fake tool-call signal", () => {
    expect(() => assertNextFourSignal()).not.toThrow();
    const controller = new AbortController();
    expect(() => assertNextFourSignal(controller.signal)).not.toThrow();
    controller.abort(new Error("rootless cancellation"));
    expect(() => assertNextFourSignal(controller.signal)).toThrow("rootless cancellation");
    expect(() => assertNextFourSignal({ aborted: false } as AbortSignal)).toThrow("Non-native");
  });
});

describe("next-four preprompt public resource/command closure ROOTLESS", () => {
  it("requires actual public command snapshot emptiness, not absence of only reload", () => {
    expect(() => assertEmptyPublicCommands([])).not.toThrow();
    for (const commands of [undefined, {}, [{ name: "reload" }], [{ name: "unrelated" }]]) expect(() => assertEmptyPublicCommands(commands)).toThrow();
  });
  it("binds startup snapshot phase to immutable nonce and actual session", () => {
    const receipt = { version: 1, nonce: "owned-nonce", sessionId: id, source: "session_start:getCommands", available: true, empty: true };
    expect(() => assertNextFourStartupCommands(receipt, "owned-nonce", id)).not.toThrow();
    for (const patch of [{ nonce: "foreign" }, { sessionId: "foreign" }, { source: "input" }, { available: false }, { empty: false }, { extra: true }]) expect(() => assertNextFourStartupCommands({ ...receipt, ...patch }, "owned-nonce", id)).toThrow();
  });
  it("accepts exactly provider-only or provider+hash-pinned bundled module public identities", () => {
    for (const includeBundled of [false, true]) expect(() => assertNextFourResourceClosure(closedResources(includeBundled), closedCommands(), paths)).not.toThrow();
  });
  it("rejects missing/duplicate/hidden/foreign extension paths, provenance and contributions", () => {
    const original = closedResources();
    const first = original.extensions[0]!;
    for (const extensions of [[], [original.extensions[1]!], [first, first], [first, { ...first, path: "/foreign" }],
      [{ ...first, hidden: true }], [{ ...first, resolvedPath: "/foreign" }],
      [{ ...first, sourceInfo: { ...first.sourceInfo, scope: "project" } }],
      [{ ...first, sourceInfo: { ...first.sourceInfo, baseDir: "/unexpected" } }],
      [{ ...first, contributions: { ...first.contributions, commands: 1 } }],
      [{ ...first, contributions: { ...first.contributions, handlers: 7 } }]]) {
      expect(() => assertNextFourResourceClosure({ ...original, extensions }, closedCommands(), paths)).toThrow();
    }
    for (const patch of [{ skills: [{ name: "extra" }] }, { diagnostics: ["error"] }]) expect(() => assertNextFourResourceClosure({ ...original, ...patch }, closedCommands(), paths)).toThrow();
  });
  it("closes templates/skills/extensions through current public commands without a fabricated context.prompts field", () => {
    const original = closedCommands(); const command = original.commands[0]!;
    for (const commands of [original.commands.slice(1), [...original.commands, { ...command, source: "prompt" }],
      [{ ...command, source: "extension" }, ...original.commands.slice(1)], [{ ...command, source: "skill" }, ...original.commands.slice(1)],
      [{ ...command, sourceInfo: { ...command.sourceInfo, source: "unknown" } }, ...original.commands.slice(1)],
      [{ ...command, description: "changed" }, ...original.commands.slice(1)], [{ ...command, unknown: true }, ...original.commands.slice(1)]]) {
      expect(() => assertNextFourResourceClosure(closedResources(), { ok: true, commands }, paths)).toThrow();
    }
  });
});
