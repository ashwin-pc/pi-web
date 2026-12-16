import { dirname, join } from "node:path";
import { scriptedProjectRoot } from "./scriptedProject.js";
import { assertConfiguredCommands } from "./scriptedProviderCommandInput.js";
import {
  assertSummarySeedOwner,
  captureSummaryProof,
  compactionPlans,
  isCompactionScenario,
} from "./scriptedProviderCompaction.js";
import {
  assertFixtureModel,
  assertFixtureTools,
  fixtureModelState,
} from "./scriptedProviderContexts.js";
import {
  API,
  isMessageActionsScenario,
  MODEL,
  PROVIDER,
  ScriptedControl,
  TOOLS,
} from "./scriptedProviderControl.js";
import {
  assertCustomAbortedAssistant,
  assertCustomMessageHook,
  customMessagePayload,
  customMessageWait,
} from "./scriptedProviderCustomMessage.js";
import { fixtureInputGuard } from "./scriptedProviderInput.js";
import { isNativeToolScenario, nativeToolPlans } from "./scriptedProviderNativeTools.js";
import { assertTerminateEntries } from "./scriptedProviderTerminate.js";
import type { ScriptedRegistrationAPI } from "./scriptedProviderTypes.js";
export function registerScriptedSessionEvents(
  pi: ScriptedRegistrationAPI,
  control: ScriptedControl,
): void {
  pi.on("session_tree", (_event, ctx) => {
    const binding = control.binding(ctx.sessionManager.getSessionId());
    if (binding.scenario !== "branchSummaryRetry" && !isMessageActionsScenario(binding.scenario))
      return;
    assertFixtureModel(ctx.model);
    pi.setActiveTools([...TOOLS]);
    assertFixtureTools(pi.getActiveTools());
  });
  pi.on("before_agent_start", async (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    const binding = control.binding(id);
    if (isNativeToolScenario(binding.scenario)) {
      const kind = nativeToolPlans[binding.scenario].kind;
      return;
    }
    if (binding.scenario !== "customMessageCard") return;
    assertFixtureModel(ctx.model);
    assertFixtureTools(pi.getActiveTools());
    assertConfiguredCommands(pi.getCommands?.());
    if (
      pi.getSessionName() !== binding.name ||
      ctx.cwd !== join(dirname(control.root), "workspace")
    )
      throw new Error("Custom public hook ownership refused");
    if (event.messageType !== "user")
      throw new Error("Custom fixture requires a genuine user-started turn");
    assertCustomMessageHook(
      event.prompt,
      event.images,
      control.has(id, 1, "input"),
      control.has(id, 1, "custom-hook-entered"),
    );
    control.mark(id, 1, "custom-hook-entered");
    await customMessageWait("hook", () => control.remaining(65_000), ctx.signal);
    control.mark(id, 1, "custom-hook-returned");
    return { message: customMessagePayload() }; // SDK owns emission/persistence.
  });
  pi.on("agent_end", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    const binding = control.binding(id);
    if (binding.scenario === "incompleteTerminate") {
      const attempts = control.attempts().filter((item) => item.sessionId === id);
      const request = attempts.length;
      if (
        binding.role !== "current" ||
        (request !== 1 && request !== 2) ||
        attempts.some((item) => item.outcome !== "done") ||
        !control.has(id, 1, "sdk-tool-end") ||
        control.has(id, 2, "input") ||
        ctx.signal?.aborted ||
        pi.getSessionName() !== binding.name ||
        ctx.cwd !== join(dirname(control.root), "workspace")
      )
        throw new Error("Terminate actual SDK end refused");
      assertFixtureModel(ctx.model);
      assertFixtureTools(pi.getActiveTools());
      control.requireStartupCommands(id);
      const entries = ctx.sessionManager.getEntries();
      assertTerminateEntries(entries, id, request === 1 ? "tail" : "complete", {
        provider: PROVIDER,
        model: MODEL,
        api: API,
        name: binding.name,
      });
      if (ctx.sessionManager.getLeafId() !== entries.at(-1)?.id)
        throw new Error("Terminate actual SDK leaf refused");
      control.mark(id, request, "native-sdk-ended");
      return;
    }
    if (isNativeToolScenario(binding.scenario)) {
      assertFixtureModel(ctx.model);
      control.requireStartupCommands(id);
      const attempts = control.attempts().filter((row) => row.sessionId === id);
      const request = attempts.at(-1)?.admitted;
      if (!request || ctx.cwd !== join(dirname(control.root), "workspace"))
        throw new Error("Native SDK end ownership refused");
      if (ctx.signal instanceof AbortSignal && ctx.signal.aborted) {
        throw new Error("Unexpected native cancellation");
      } else {
        const last = event.messages.filter((row) => row.role === "assistant").at(-1);
        if (!last || last.stopReason !== "stop")
          throw new Error("Native SDK successful end has no completed final assistant");
        control.mark(id, request, "native-sdk-ended");
      }
      return;
    }
    if (isCompactionScenario(binding.scenario)) {
      assertFixtureModel(ctx.model);
      assertConfiguredCommands(pi.getCommands?.());
      control.requireStartupCommands(id);
      if (
        binding.role !== "current" ||
        ctx.cwd !== join(dirname(control.root), "workspace") ||
        pi.getSessionName() !== binding.name
      )
        throw new Error("Summary actual SDK end owner refused");
      const prepared = compactionPlans[binding.scenario].preparation;
      if (control.has(id, prepared, "done")) {
        if (binding.scenario !== "branchSummaryRetry") assertSummarySeedOwner(control, id, ctx.cwd);
        control.summaryProof(id, captureSummaryProof(ctx, binding.scenario, control.nonce));
      }
      return; // Read-only public SDK capture in the existing hook; not a synthetic compaction callback.
    }

    if (binding.scenario !== "customMessageCard") return;
    assertFixtureModel(ctx.model);
    assertFixtureTools(pi.getActiveTools());
    const assistants = event.messages.filter((item) => item.role === "assistant");
    if (
      !control.has(id, 1, "custom-hook-returned") ||
      !control.has(id, 1, "input") ||
      assistants.length !== 1 ||
      !(ctx.signal instanceof AbortSignal) ||
      !ctx.signal.aborted
    )
      throw new Error("Actual SDK custom cancellation not observed");
    assertCustomAbortedAssistant(
      assistants[0],
      { provider: PROVIDER, model: MODEL, api: API },
      control.attempts().some((attempt) => attempt.sessionId === id),
    );
    control.mark(id, 1, "custom-sdk-aborted");
  });
  pi.on("session_start", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    control.mark(id, 1, "session-start-entered");
    control.recordStartupCommands(id, pi.getCommands?.());
    const model = ctx.model;
    control.mark(id, 1, `startup-model-${fixtureModelState(model)}`);
    pi.setActiveTools([...TOOLS]);
    assertFixtureTools(pi.getActiveTools());
    control.mark(id, 1, "startup-tools-verified");
    assertFixtureModel(ctx.model);

    control.loaded(id, join(scriptedProjectRoot, "tests/fixtures/scripted-model-provider.ts"));
    control.mark(id, 1, "loaded");
    if (ctx.cwd !== ctx.sessionManager.getCwd()) throw new Error("Actual SDK cwd disagreement");

    control.recordSessionDefaultsStartup({
      version: 1,
      nonce: control.nonce,
      sessionId: id,
      reason: event.reason,
      cwd: ctx.cwd,
      previousSessionFile: event.previousSessionFile ?? null,
      sessionFile: ctx.sessionManager.getSessionFile() ?? null,
      observedName: pi.getSessionName() ?? null,
      provider: ctx.model!.provider,
      model: ctx.model!.id,
      api: ctx.model!.api,
      extensionPath: join(scriptedProjectRoot, "tests/fixtures/scripted-model-provider.ts"),
    });
  });
  pi.on("input", (event, ctx) => fixtureInputGuard(pi, control, event, ctx));
}
