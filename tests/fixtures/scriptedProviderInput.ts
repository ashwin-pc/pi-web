import {
  type ExtensionAPI,
  type ExtensionContext,
  type InputEvent,
  type InputEventResult,
} from "@earendil-works/pi-coding-agent";
import { dirname, join } from "node:path";
import { isAttachmentScenario } from "./scriptedProviderAttachments.js";
import {
  assertCommandInputInput,
  assertConfiguredCommands,
  isCommandInputScenario,
} from "./scriptedProviderCommandInput.js";
import {
  assertSummarySeedOwner,
  compactionPlans,
  inspectSummaryFiles,
  isCompactionScenario,
  summaryInput,
} from "./scriptedProviderCompaction.js";
import { assertFixtureModel, assertFixtureTools } from "./scriptedProviderContexts.js";
import {
  inputForRequest,
  isMessageActionsScenario,
  isQueueScenario,
  isQuoteScenario,
  nativeInputRefusalMarkers,
  plans,
  ScriptedControl,
  seededPlan,
  sessionKey,
  type NativeInputRefusalMarker,
} from "./scriptedProviderControl.js";
import { assertCustomMessageInput } from "./scriptedProviderCustomMessage.js";
import { assertBuiltinReadTools, isMarkdownScenario } from "./scriptedProviderMarkdown.js";
import {
  assertNativeToolLoadout,
  inspectNativeToolFile,
  isNativeToolScenario,
  nativeToolInput,
  nativeToolNames,
  nativeToolPlans,
} from "./scriptedProviderNativeTools.js";
import {
  assertSessionDefaultsName,
  isSessionDefaultsScenario,
  sessionDefaultsInput,
  sessionDefaultsMember,
} from "./scriptedProviderSessionDefaults.js";
import { terminatePlan } from "./scriptedProviderTerminate.js";
export function observeNativeInputRefusal(
  control: ScriptedControl,
  sessionId: string,
  marker: NativeInputRefusalMarker,
): void {
  try {
    if (!nativeInputRefusalMarkers.includes(marker)) return;
    // Failure-only lookup must not adopt an unknown SID through binding's admission check.
    const known = control.read(`${sessionKey(sessionId)}.binding.json`);
    if (
      !known ||
      typeof known !== "object" ||
      Array.isArray(known) ||
      !("scenario" in known) ||
      !isNativeToolScenario(known.scenario) ||
      !isNativeToolScenario(control.binding(sessionId).scenario)
    )
      return;
    if (nativeInputRefusalMarkers.some((code) => control.has(sessionId, 1, code))) return;
    control.mark(sessionId, 1, marker);
  } catch {
    /* Diagnostic failure must not turn the original handled refusal into admission. */
  }
}
export function fixtureInputGuard(
  pi: Pick<ExtensionAPI, "getActiveTools" | "getSessionName"> &
    Partial<
      Pick<ExtensionAPI, "setActiveTools" | "getAllTools" | "getCommands" | "setSessionName">
    >,
  control: ScriptedControl,
  event: InputEvent,
  ctx: Pick<ExtensionContext, "model" | "isIdle"> &
    Partial<Pick<ExtensionContext, "compact">> & {
      cwd?: string;
      sessionManager: Pick<ExtensionContext["sessionManager"], "getSessionId">;
    },
): InputEventResult {
  let nativeFailure: { id: string; step: NativeInputRefusalMarker } | undefined;
  try {
    const id = ctx.sessionManager.getSessionId();
    try {
      assertFixtureModel(ctx.model);
    } catch {
      observeNativeInputRefusal(control, id, "native-input-refused-model");
      return { action: "handled" };
    }
    const binding = control.binding(id);
    if (event.images?.length) {
      if (isNativeToolScenario(binding.scenario))
        observeNativeInputRefusal(control, id, "native-input-refused-images");
      return { action: "handled" };
    }
    if (isNativeToolScenario(binding.scenario)) {
      nativeFailure = { id, step: "native-input-refused-registry" };
      const refuse = (code: NativeInputRefusalMarker): InputEventResult => {
        observeNativeInputRefusal(control, id, code);
        return { action: "handled" };
      };
      const kind = nativeToolPlans[binding.scenario].kind;
      nativeFailure.step = "native-input-refused-cwd";
      if (ctx.cwd !== join(dirname(control.root), "workspace")) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-source";
      if (event.source !== "interactive") return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-streaming";
      if (event.streamingBehavior !== undefined) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-busy";
      if (control.busy(id)) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-idle";
      if (!ctx.isIdle()) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-owner";
      if (binding.role !== "current") return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-sequence";
      const sequence = control.has(id, 1, "input") ? 2 : 1;
      nativeFailure.step = "native-input-refused-text";
      if (event.text !== nativeToolInput(kind, sequence)) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-sequence";
      if (sequence === 2) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-tools";
      if (!pi.getAllTools || !pi.setActiveTools) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-name";
      if (pi.getSessionName() !== binding.name) {
        return refuse(nativeFailure.step);
      }
      nativeFailure.step = "native-input-refused-startup";
      control.requireStartupCommands(id);
      nativeFailure.step = "native-input-refused-commands";
      assertConfiguredCommands(pi.getCommands?.());
      nativeFailure.step = "native-input-refused-tools";
      pi.setActiveTools([...nativeToolNames(kind)]);
      nativeFailure.step = "native-input-refused-loadout";
      assertNativeToolLoadout(kind, pi.getActiveTools(), pi.getAllTools());
      nativeFailure.step = "native-input-refused-file";
      inspectNativeToolFile(ctx.cwd, kind, "before");
      nativeFailure.step = "native-input-refused-exception";
      control.mark(id, sequence, "input");
      return { action: "continue" };
    }
    if (isCompactionScenario(binding.scenario)) {
      const scenario = binding.scenario;
      if (
        binding.role !== "current" ||
        pi.getSessionName() !== binding.name ||
        ctx.cwd !== join(dirname(control.root), "workspace") ||
        event.source !== "interactive" ||
        event.streamingBehavior !== undefined ||
        !ctx.isIdle() ||
        control.busy(id)
      )
        return { action: "handled" };
      assertConfiguredCommands(pi.getCommands?.());
      control.requireStartupCommands(id);
      if (scenario !== "branchSummaryRetry") assertSummarySeedOwner(control, id, ctx.cwd);
      if (scenario === "compactionSummary" && event.text === compactionPlans[scenario].input) {
        const proof = control.summaryProof(id);
        if (!proof || !ctx.compact || control.has(id, 1, "summary-controller-input"))
          return { action: "handled" };
        control.mark(id, 1, "summary-controller-input");
        ctx.compact({
          onComplete: (result) => {
            if (
              result.tokensBefore !== proof.tokensBefore ||
              result.firstKeptEntryId !== proof.targetId
            )
              throw new Error("Native compaction result disagrees with public source proof");
            control.mark(id, 1, "summary-controller-complete");
          },
          onError: () => {
            control.mark(id, 1, "summary-controller-error");
          },
        });
        return { action: "handled" }; // Honest native controller interception: NO stored user/assistant for this input.
      }
      const request = !control.has(id, 1, "input") ? 1 : scenario === "branchSummaryRetry" ? 2 : 3;
      if (
        (request > 1 &&
          (scenario !== "branchSummaryRetry" || !control.has(id, request - 1, "done"))) ||
        control.has(id, request, "input") ||
        event.text !== summaryInput(scenario, request)
      )
        return { action: "handled" };
      if (scenario !== "branchSummaryRetry") {
        if (!pi.getAllTools || !pi.setActiveTools)
          throw new Error("Public builtin read activation missing");
        inspectSummaryFiles(ctx.cwd);
        assertBuiltinReadTools(["read"], pi.getAllTools());
        pi.setActiveTools(["read"]);
        assertBuiltinReadTools(pi.getActiveTools(), pi.getAllTools());
      } else assertFixtureTools(pi.getActiveTools());
      control.mark(id, request, "input");
      return { action: "continue" };
    }

    if (isSessionDefaultsScenario(binding.scenario)) {
      const registry = control.sessionDefaultsRegistry();
      if (!registry || registry.plan.scenario !== binding.scenario || ctx.cwd !== registry.plan.cwd)
        return { action: "handled" };
      const member = sessionDefaultsMember(registry, id);
      if (
        event.source !== "interactive" ||
        event.streamingBehavior !== undefined ||
        control.busy(id) ||
        !ctx.isIdle() ||
        control.has(id, 1, "input")
      )
        return { action: "handled" };
      if (event.text !== sessionDefaultsInput(binding.scenario, member.index) || !pi.setSessionName)
        return { action: "handled" };
      assertSessionDefaultsName(pi.getSessionName(), binding.scenario, member.index, false);
      control.requireStartupCommands(id);
      assertConfiguredCommands(pi.getCommands?.());
      assertFixtureTools(pi.getActiveTools());
      pi.setSessionName(binding.name); // Approved sole blank->prompted transition, before before_agent_start.
      assertSessionDefaultsName(pi.getSessionName(), binding.scenario, member.index, true);
      control.mark(id, 1, "input");
      return { action: "continue" };
    }
    if (pi.getSessionName() !== binding.name) return { action: "handled" };
    if (binding.scenario === "apiEventStream" || binding.scenario === "customMessageCard") {
      if (ctx.cwd !== join(dirname(control.root), "workspace")) return { action: "handled" };
      if (binding.scenario === "customMessageCard") {
        assertCustomMessageInput(
          event.text,
          event.source,
          event.streamingBehavior,
          ctx.isIdle(),
          control.busy(id),
          control.has(id, 1, "input"),
        );
      } else if (
        event.source !== "interactive" ||
        event.streamingBehavior !== undefined ||
        event.text !== plans[binding.scenario].input ||
        control.busy(id) ||
        !ctx.isIdle() ||
        control.has(id, 1, "input")
      )
        return { action: "handled" };
      control.requireStartupCommands(id);
      assertConfiguredCommands(pi.getCommands?.());
      assertFixtureTools(pi.getActiveTools());
      control.mark(id, 1, "input");
      return { action: "continue" };
    }

    if (isCommandInputScenario(binding.scenario)) {
      if (
        event.source !== "interactive" ||
        event.streamingBehavior !== undefined ||
        control.busy(id) ||
        !ctx.isIdle() ||
        control.has(id, 1, "input")
      )
        return { action: "handled" };
      control.requireStartupCommands(id);
      assertConfiguredCommands(pi.getCommands?.());
      assertCommandInputInput(binding.scenario, event.text);
      assertFixtureTools(pi.getActiveTools());

      control.mark(id, 1, "input");
      return { action: "continue" };
    }
    if (isMarkdownScenario(binding.scenario)) {
      if (
        event.streamingBehavior !== undefined ||
        control.busy(id) ||
        !ctx.isIdle() ||
        control.has(id, 2, "input")
      )
        return { action: "handled" };
      assertFixtureTools(pi.getActiveTools());
      const request = control.has(id, 1, "input") ? 2 : 1;
      if (event.text !== inputForRequest(binding.scenario, request)) return { action: "handled" };
      if (request === 2) {
        if (
          !control.has(id, 1, "done") ||
          control.has(id, 1, "error") ||
          control.has(id, 1, "aborted") ||
          !pi.getAllTools ||
          !pi.setActiveTools
        )
          return { action: "handled" };
        assertBuiltinReadTools(["read"], pi.getAllTools()); // Validate registered builtin BEFORE changing the loadout.
        pi.setActiveTools(["read"]);
        assertBuiltinReadTools(pi.getActiveTools(), pi.getAllTools());
      }
      control.mark(id, request, "input");
      return { action: "continue" };
    }
    assertFixtureTools(pi.getActiveTools());
    if (binding.scenario === "incompleteTerminate") {
      if (
        binding.role !== "current" ||
        ctx.cwd !== join(dirname(control.root), "workspace") ||
        pi.getSessionName() !== binding.name ||
        event.source !== "interactive" ||
        event.streamingBehavior !== undefined ||
        event.text !== terminatePlan.input ||
        control.busy(id) ||
        !ctx.isIdle() ||
        control.has(id, 1, "input")
      )
        return { action: "handled" };
      control.requireStartupCommands(id);
      assertConfiguredCommands(pi.getCommands?.());
      control.mark(id, 1, "input");
      return { action: "continue" };
    }
    if (isQuoteScenario(binding.scenario)) {
      if (event.streamingBehavior !== undefined || control.busy(id) || !ctx.isIdle())
        return { action: "handled" };
      control.admitQuotedInput(id, event.text);
      return { action: "continue" };
    }
    if (isAttachmentScenario(binding.scenario)) {
      if (ctx.cwd !== join(dirname(control.root), "workspace")) return { action: "handled" };
      control.admitAttachmentInput(id, event.text, event.streamingBehavior, ctx.isIdle());
      return { action: "continue" };
    }

    if (isMessageActionsScenario(binding.scenario)) {
      if (
        event.streamingBehavior !== undefined ||
        control.busy(id) ||
        !ctx.isIdle() ||
        control.has(id, 2, "input")
      )
        return { action: "handled" };
      const request = control.has(id, 1, "input") ? 2 : 1;
      if (
        event.text !== inputForRequest(binding.scenario, request) ||
        (request === 2 &&
          (!control.has(id, 1, "done") ||
            control.has(id, 1, "error") ||
            control.has(id, 1, "aborted")))
      )
        return { action: "handled" };
      control.mark(id, request, "input");
      return { action: "continue" };
    }
    if (
      binding.scenario === "providerErrorTree" &&
      (event.streamingBehavior !== undefined || control.has(id, 1, "input"))
    )
      return { action: "handled" };
    if (isQueueScenario(binding.scenario)) {
      if (event.streamingBehavior !== undefined) {
        if (ctx.isIdle()) return { action: "handled" };
        control.admitQueueInput(id, event.text, event.streamingBehavior);
      } else {
        if (
          control.busy(id) ||
          !ctx.isIdle() ||
          control.has(id, 1, "input") ||
          event.text !== plans[binding.scenario].input
        )
          return { action: "handled" };
        control.mark(id, 1, "input");
      }
      return { action: "continue" };
    }
    if (control.busy(id) || !ctx.isIdle()) return { action: "handled" };
    const seeded = seededPlan(binding.scenario);
    const request =
      (binding.scenario === "twoTurn" || seeded !== undefined) && control.has(id, 1, "input")
        ? 2
        : 1;
    if (
      seeded &&
      request === 2 &&
      (!control.has(id, 1, "done") || control.has(id, 1, "error") || control.has(id, 1, "aborted"))
    )
      return { action: "handled" };
    const expected = inputForRequest(binding.scenario, request);
    if (event.text !== expected) return { action: "handled" };
    control.mark(id, request, "input");
    return { action: "continue" };
  } catch {
    if (nativeFailure) observeNativeInputRefusal(control, nativeFailure.id, nativeFailure.step);
    // SDK input-handler exceptions are reported then CONTINUE. Always return handled on refusal.
    return { action: "handled" };
  }
}
