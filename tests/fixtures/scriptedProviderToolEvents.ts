import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  assertSummaryReadCall,
  assertSummaryReadResult,
  assertSummarySeedOwner,
  inspectSummaryFiles,
  isCompactionScenario,
  summaryReadIndex,
  summaryReadMarker,
} from "./scriptedProviderCompaction.js";
import { assertFixtureModel, markdownWait, text } from "./scriptedProviderContexts.js";
import { ScriptedControl, TOOLS } from "./scriptedProviderControl.js";
import {
  assertBuiltinReadTools,
  assertMarkdownReadCall,
  assertMarkdownReadPhase,
  isMarkdownScenario,
  markdownBoundaryDelay,
  markdownRead,
  markdownToolCallId,
} from "./scriptedProviderMarkdown.js";
import {
  assertNativeToolCall,
  assertNativeToolLoadout,
  assertNativeToolResult,
  inspectNativeToolFile,
  isNativeToolScenario,
  nativeToolCalls,
  nativeToolDelay,
  nativeToolPlans,
} from "./scriptedProviderNativeTools.js";
import type { ScriptedRegistrationAPI } from "./scriptedProviderTypes.js";
export function registerScriptedToolEvents(
  pi: ScriptedRegistrationAPI,
  control: ScriptedControl,
): void {
  pi.on("tool_call", async (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    const binding = control.binding(id);
    if (isNativeToolScenario(binding.scenario)) {
      const kind = nativeToolPlans[binding.scenario].kind;
      if (
        !pi.getAllTools ||
        ctx.cwd !== join(dirname(control.root), "workspace") ||
        pi.getSessionName() !== binding.name
      )
        throw new Error("Native tool ownership/registry refused");
      assertFixtureModel(ctx.model);
      assertNativeToolLoadout(kind, pi.getActiveTools(), pi.getAllTools());
      control.requireStartupCommands(id);
      const call = assertNativeToolCall(kind, id, event.toolName, event.toolCallId, event.input);
      if (
        !control.has(id, call.modelRequest, "done") ||
        !control.has(id, call.ordinal, "sdk-tool-start") ||
        control.has(id, call.ordinal, "read-admitted")
      )
        throw new Error("Native SDK tool phase refused");
      const before = inspectNativeToolFile(ctx.cwd, kind, "before");
      control.mark(id, call.ordinal, "read-admitted");
      const delay = nativeToolDelay(kind, call);
      if (delay > 0) await markdownWait(delay, control);
      inspectNativeToolFile(ctx.cwd, kind, "before", before);
      control.mark(id, call.ordinal, "read-boundary");
      return;
    }
    if (isCompactionScenario(binding.scenario)) {
      const index = assertSummaryReadCall(id, event.toolCallId, event.toolName, event.input);
      if (
        binding.scenario === "branchSummaryRetry" ||
        binding.role !== "current" ||
        ctx.cwd !== join(dirname(control.root), "workspace") ||
        pi.getSessionName() !== binding.name ||
        !control.has(id, 1, "input") ||
        !control.has(id, 1, "done") ||
        !control.has(id, 1, summaryReadMarker(index, "start"))
      )
        throw new Error("Summary actual read phase refused");
      assertSummarySeedOwner(control, id, ctx.cwd);
      assertFixtureModel(ctx.model);
      assertBuiltinReadTools(pi.getActiveTools(), pi.getAllTools?.() ?? []);
      inspectSummaryFiles(ctx.cwd);
      control.mark(id, 1, summaryReadMarker(index, "admitted"));
      return;
    }
    if (!isMarkdownScenario(binding.scenario)) return;
    assertFixtureModel(ctx.model);
    assertBuiltinReadTools(pi.getActiveTools(), pi.getAllTools?.() ?? []);
    const read = markdownRead;
    const request = 2;
    assertMarkdownReadCall(binding.scenario, id, event.toolName, event.toolCallId, event.input);
    const workspace = join(dirname(control.root), "workspace");
    if (ctx.cwd !== workspace || readFileSync(join(workspace, read.path), "utf8") !== read.contents)
      throw new Error("SDK read source/cwd mismatch");
    if (pi.getSessionName() !== binding.name) throw new Error("Native read name refused");
    const phase = {
      input: control.has(id, request, "input"),
      done: control.has(id, request, "done"),
      claimed: control.has(id, request, "read-admitted"),
      error: control.has(id, request, "error"),
      aborted: control.has(id, request, "aborted"),
    };
    assertMarkdownReadPhase(phase);
    control.mark(id, request, "read-admitted"); // One immutable claim BEFORE await; NOT a tool result.
    // Public tool_call exposes no AbortSignal. This fixed boundary is bounded, NOT claimed preemptible.
    const delay = markdownBoundaryDelay(binding.scenario, request);
    await markdownWait(delay, control);

    control.mark(id, request, "read-boundary"); // SDK proceeds to its untouched builtin implementation.
  });
  pi.on("tool_execution_start", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    const binding = control.binding(id);
    if (isNativeToolScenario(binding.scenario)) {
      assertFixtureModel(ctx.model);
      control.requireStartupCommands(id);
      if (!pi.getAllTools) throw new Error("Native public tool registry unavailable");
      const kind = nativeToolPlans[binding.scenario].kind;
      assertNativeToolLoadout(kind, pi.getActiveTools(), pi.getAllTools());
      const call = assertNativeToolCall(kind, id, event.toolName, event.toolCallId, event.args);
      control.mark(id, call.ordinal, "sdk-tool-start");
      return;
    }
    if (isCompactionScenario(binding.scenario)) {
      const index = assertSummaryReadCall(id, event.toolCallId, event.toolName, event.args);
      if (
        binding.scenario === "branchSummaryRetry" ||
        binding.role !== "current" ||
        !control.has(id, 1, "done")
      )
        throw new Error("Summary actual read start refused");
      control.mark(id, 1, summaryReadMarker(index, "start"));
    } else if (isMarkdownScenario(binding.scenario)) {
      assertMarkdownReadCall(binding.scenario, id, event.toolName, event.toolCallId, event.args);
      control.mark(id, 2, "sdk-tool-start");
    } else if (
      event.toolCallId === `fixture-${id}` &&
      TOOLS.some((name) => name === event.toolName)
    )
      control.mark(id, 1, "sdk-tool-start");
  });
  pi.on("tool_execution_update", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    if (
      event.toolCallId === `fixture-${id}` &&
      event.toolName === "fixture_echo" &&
      text(event.partialResult.content) === "Echo pending"
    )
      control.mark(id, 1, "sdk-tool-update");
  });
  pi.on("tool_execution_end", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    const binding = control.binding(id);
    if (isNativeToolScenario(binding.scenario)) {
      const kind = nativeToolPlans[binding.scenario].kind;
      const call = Array.from({ length: nativeToolPlans[binding.scenario].requests }, (_, index) =>
        nativeToolCalls(kind, index + 1, id),
      )
        .flat()
        .find((call) => call.id === event.toolCallId && call.name === event.toolName);
      if (
        !call ||
        ctx.cwd !== join(dirname(control.root), "workspace") ||
        !control.has(id, call.ordinal, "read-admitted") ||
        !control.has(id, call.ordinal, "read-boundary")
      )
        throw new Error("Native actual tool-end phase refused");
      if (event.isError) {
        throw new Error("Native tool failed without admitted native cancellation");
      }
      assertNativeToolResult(kind, call, event.result);
      // API read and edit remain concurrent. A read-end event does not establish a stable
      // intermediate file image. Preserve that actual result; edit-end and final drain
      // still require the exact edited postimage and all native FD/ownership guards.
      if (!(kind === "apiShowcase" && call.name === "read"))
        inspectNativeToolFile(ctx.cwd, kind, call.name === "edit" ? "after" : "before");
      control.recordNativeToolEnd(id, call, event.result);
      control.mark(id, call.ordinal, "sdk-tool-end");
      return;
    }
    if (isCompactionScenario(binding.scenario)) {
      const index = summaryReadIndex(id, event.toolCallId);
      if (
        binding.scenario === "branchSummaryRetry" ||
        binding.role !== "current" ||
        event.toolName !== "read" ||
        !control.has(id, 1, summaryReadMarker(index, "admitted"))
      )
        throw new Error("Summary actual read end refused");
      assertSummarySeedOwner(control, id, ctx.cwd);
      assertSummaryReadResult(index, event.result, event.isError);
      inspectSummaryFiles(ctx.cwd);
      control.mark(id, 1, summaryReadMarker(index, "end"));
      return;
    }
    if (isMarkdownScenario(binding.scenario)) {
      if (
        event.toolName !== "read" ||
        event.toolCallId !== markdownToolCallId(id) ||
        event.isError ||
        event.result.content.length !== 1 ||
        event.result.content[0]?.type !== "text" ||
        event.result.content[0].text !== markdownRead.contents ||
        !control.has(id, 2, "read-boundary")
      )
        throw new Error("Actual native read end refused");
      control.mark(id, 2, "sdk-tool-end");
    } else if (
      event.toolCallId === `fixture-${id}` &&
      TOOLS.some((name) => name === event.toolName) &&
      event.isError === (binding.scenario === "toolError")
    )
      control.mark(id, 1, "sdk-tool-end");
  });
}
