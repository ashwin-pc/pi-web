import { defineTool } from "@earendil-works/pi-coding-agent";
import { dirname, join } from "node:path";
import { Type } from "typebox";
import { assertFixtureModel, assertFixtureTools } from "./scriptedProviderContexts.js";
import { checkSignal, ScriptedControl } from "./scriptedProviderControl.js";
import { terminateEchoResult } from "./scriptedProviderTerminate.js";
import type { ScriptedRegistrationAPI } from "./scriptedProviderTypes.js";
export function registerScriptedTools(pi: ScriptedRegistrationAPI, control: ScriptedControl): void {
  const parameters = Type.Object(
    { value: Type.Literal("synthetic") },
    { additionalProperties: false },
  );
  pi.registerTool(
    defineTool({
      name: "fixture_echo",
      label: "Fixture echo",
      description: "Pure synthetic echo",
      parameters,
      async execute(toolCallId, args, signal, onUpdate, ctx) {
        checkSignal(signal);
        const id = ctx.sessionManager.getSessionId();
        const binding = control.binding(id);
        if (binding.scenario === "incompleteTerminate") {
          if (
            binding.role !== "current" ||
            ctx.cwd !== join(dirname(control.root), "workspace") ||
            pi.getSessionName() !== binding.name ||
            toolCallId !== `fixture-${id}` ||
            args.value !== "synthetic" ||
            !control.has(id, 1, "input") ||
            !control.has(id, 1, "done") ||
            !control.has(id, 1, "sdk-tool-start") ||
            control.has(id, 1, "tool-final")
          )
            throw new Error("Terminate actual tool execution refused");
          assertFixtureModel(ctx.model);
          assertFixtureTools(pi.getActiveTools());
          control.requireStartupCommands(id);
          control.mark(id, 1, "tool-final");
          return terminateEchoResult(); // Real execute return; SDK owns ToolResult and clean turn end.
        }
        if (
          binding.scenario !== "tool" ||
          toolCallId !== `fixture-${id}` ||
          args.value !== "synthetic" ||
          !control.has(id, 1, "done")
        )
          throw new Error("fixture tool refused");
        onUpdate?.({ content: [{ type: "text", text: "Echo pending" }], details: undefined });
        control.mark(id, 1, "tool-partial");
        try {
          await control.waitGate(id, 1, "tool", signal);
          checkSignal(signal);
          control.mark(id, 1, "tool-final");
        } catch (primary) {
          try {
            control.mark(id, 1, signal?.aborted ? "aborted" : "error");
          } catch (cleanup) {
            throw new AggregateError([primary, cleanup], "Fixture tool/receipt failure");
          }
          throw primary;
        }
        return { content: [{ type: "text", text: "Echo: synthetic" }], details: undefined };
      },
    }),
  );
  pi.registerTool(
    defineTool({
      name: "fixture_fail",
      label: "Fixture failure",
      description: "Pure synthetic failure",
      parameters,
      async execute(toolCallId, args, signal, _onUpdate, ctx) {
        checkSignal(signal);
        const id = ctx.sessionManager.getSessionId();
        if (
          control.binding(id).scenario !== "toolError" ||
          toolCallId !== `fixture-${id}` ||
          args.value !== "synthetic"
        )
          throw new Error("fixture tool refused");
        throw new Error("fixture tool failure");
      },
    }),
  );
}
