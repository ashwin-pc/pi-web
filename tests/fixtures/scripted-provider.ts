import {
  defineTool,
  estimateTokens,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  getCurrentTools,
  type Api,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { setTimeout as delay } from "node:timers/promises";
import {
  API,
  MODEL,
  PROVIDER,
  fixtureTools,
  hold,
  observe,
  readScripts,
  type Script,
} from "./scriptedModel.js";
import { ScriptedWriter } from "./scriptedProviderWriter.js";

const stateKey = Symbol.for("pi-web.scripted-provider.requests");
type State = {
  next: Map<string, number>;
  selected: Map<string, Script>;
  sequence: number;
};
const shared = globalThis as typeof globalThis & { [stateKey]?: State };
const state = (shared[stateKey] ??= {
  next: new Map(),
  selected: new Map(),
  sequence: 0,
});

export default function scriptedProvider(pi: ExtensionAPI): void {
  const root = process.env.PI_WEB_SCRIPTED_ROOT;
  if (!root)
    throw new Error(
      "Scripted provider requires its temporary script directory",
    );
  const scriptFor = (id: string, input?: string): Script | undefined => {
    const scripts = readScripts(root);
    const selected =
      scripts.sessions[id] ??
      state.selected.get(id) ??
      (input === undefined
        ? undefined
        : Object.entries(scripts.inputs ?? {}).find(([prefix]) =>
            input.startsWith(prefix),
          )?.[1]);
    if (selected) state.selected.set(id, selected);
    return selected;
  };
  const activeTools = (id: string, script?: Script) => [
    ...(script?.toolSets?.[state.next.get(id) ?? 0] ??
      script?.tools ??
      fixtureTools),
  ];
  const log = (
    event: Record<string, unknown> & { type: string },
    ctx: ExtensionContext,
  ) => {
    observe(root, {
      ...event,
      sessionId: ctx.sessionManager.getSessionId(),
      sessionFile: ctx.sessionManager.getSessionFile(),
      cwd: ctx.cwd,
    });
  };
  pi.registerProvider(PROVIDER, {
    api: API,
    baseUrl: "https://scripted.invalid",
    apiKey: "local-script-no-network",
    models: [
      {
        id: MODEL,
        name: "Local scripted model",
        reasoning: true,
        input: ["text"],
        contextWindow: 200000,
        maxTokens: 1024,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
      {
        id: "finite-v2",
        name: "Local alternate scripted model",
        reasoning: true,
        input: ["text"],
        contextWindow: 200000,
        maxTokens: 1024,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(
      model: Model<Api>,
      context: TranscriptContext,
      options?: SimpleStreamOptions,
    ) {
      const id = options?.sessionId ?? "unspecified";
      const turn = state.next.get(id) ?? 0;
      state.next.set(id, turn + 1);
      const request = ++state.sequence;
      const script = scriptFor(id) ?? readScripts(root).fallback;
      observe(root, {
        type: "request",
        sessionId: id,
        request,
        turn,
        model,
        messages: context.messages,
        tools: getCurrentTools(context.messages),
        nativeSignal: options?.signal instanceof AbortSignal,
      });
      const writer = new ScriptedWriter(model);
      const { output, stream } = writer;
      void (async () => {
        let openText: number | undefined;
        const flush = () => {
          writer.closeOpenBlocks();
          openText = undefined;
        };
        try {
          options?.signal?.throwIfAborted();
          const steps = script?.turns[turn];
          if (!steps)
            throw new Error(`No script for session ${id}, request ${turn + 1}`);
          stream.push({ type: "start", partial: output });
          for (const step of steps) {
            options?.signal?.throwIfAborted();
            if (step.type === "text") {
              writer.endThinking();
              openText ??= writer.startText();
              for (const [index, chunk] of (
                step.chunks ?? [step.text ?? ""]
              ).entries()) {
                options?.signal?.throwIfAborted();
                writer.textDelta(openText, chunk);
                if (step.pauseMs && (index + 1) % (step.pauseEvery ?? 1) === 0)
                  await delay(step.pauseMs, undefined, {
                    signal: options?.signal,
                  });
              }
            } else if (step.type === "thinking") {
              flush();
              writer.thinking(step.parts);
            } else if (step.type === "toolCall") {
              flush();
              writer.tool({
                type: "toolCall",
                id: step.id,
                name: step.name,
                arguments: step.args,
              });
            } else if (step.type === "hold") {
              observe(root, {
                type: "hold",
                sessionId: id,
                request,
                gate: step.gate,
              });
              await hold(root, step.gate, options?.signal);
            } else if (step.type === "delay")
              await delay(step.milliseconds, undefined, {
                signal: options?.signal,
              });
            else throw new Error(step.message);
          }
          flush();
          output.stopReason = output.content.some(
            (part) => part.type === "toolCall",
          )
            ? "toolUse"
            : "stop";
        } catch (error) {
          flush();
          output.stopReason = options?.signal?.aborted ? "aborted" : "error";
          output.errorMessage =
            output.stopReason === "aborted"
              ? "fixture aborted"
              : error instanceof Error
                ? error.message
                : String(error);
        } finally {
          const input = context.messages.reduce(
            (sum, message) => sum + estimateTokens(message),
            0,
          );
          const generated = estimateTokens(output);
          output.usage = {
            input,
            output: generated,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: input + generated,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          };
          observe(root, {
            type: "response",
            sessionId: id,
            request,
            turn,
            stopReason: output.stopReason,
            signalAborted: options?.signal?.aborted,
            output,
          });
          if (output.stopReason === "stop" || output.stopReason === "toolUse")
            stream.push({
              type: "done",
              reason: output.stopReason,
              message: output,
            });
          else
            stream.push({
              type: "error",
              reason: output.stopReason === "aborted" ? "aborted" : "error",
              error: output,
            });
          stream.end();
        }
      })();
      return stream;
    },
  });
  pi.registerTool(
    defineTool({
      name: "fixture_echo",
      label: "Fixture echo",
      description: "Local echo",
      parameters: Type.Object({ value: Type.String() }),
      async execute(_id, args, signal, update, ctx) {
        const script = scriptFor(ctx.sessionManager.getSessionId());
        if (script?.echoGate) {
          update?.({
            content: [{ type: "text", text: "Echo pending" }],
            details: undefined,
          });
          observe(root, {
            type: "hold",
            sessionId: ctx.sessionManager.getSessionId(),
            gate: script.echoGate,
          });
          await hold(root, script.echoGate, signal);
        }
        return {
          content: [{ type: "text", text: `Echo: ${args.value}` }],
          details: undefined,
          ...(script?.terminateTool ? { terminate: true } : {}),
        };
      },
    }),
  );
  pi.registerTool(
    defineTool({
      name: "fixture_fail",
      label: "Fixture failure",
      description: "Local tool error",
      parameters: Type.Object({ value: Type.String() }),
      async execute() {
        throw new Error("fixture tool failure");
      },
    }),
  );
  pi.on("session_start", (event, ctx) => {
    pi.setActiveTools(fixtureTools);
    log(
      {
        ...event,
        model: ctx.model,
        name: pi.getSessionName(),
        thinking: pi.getThinkingLevel(),
        commands: pi.getCommands(),
      },
      ctx,
    );
  });
  pi.on("input", (event, ctx) => {
    const script = scriptFor(ctx.sessionManager.getSessionId(), event.text);
    if (script?.name && pi.getSessionName() !== script.name)
      pi.setSessionName(script.name);
    pi.setActiveTools(activeTools(ctx.sessionManager.getSessionId(), script));
    log({ ...event }, ctx);
    if (script?.compactOn?.includes(event.text)) {
      ctx.compact({
        onComplete: (result) =>
          observe(root, {
            type: "compact_complete",
            sessionId: ctx.sessionManager.getSessionId(),
            result,
          }),
        onError: (error) =>
          observe(root, {
            type: "compact_error",
            sessionId: ctx.sessionManager.getSessionId(),
            error: String(error),
          }),
      });
      return { action: "handled" };
    }
    return { action: "continue" };
  });
  pi.on("session_tree", (event, ctx) => {
    pi.setActiveTools(
      activeTools(
        ctx.sessionManager.getSessionId(),
        scriptFor(ctx.sessionManager.getSessionId()),
      ),
    );
    log({ ...event }, ctx);
  });
  pi.on("before_agent_start", async (event, ctx) => {
    log({ ...event }, ctx);
    const before = scriptFor(ctx.sessionManager.getSessionId())?.beforeStart;
    if (before) {
      if (before.delayMs)
        await delay(before.delayMs, undefined, { signal: ctx.signal });
      return { message: before.message };
    }
  });
  pi.on("tool_call", async (event, ctx) => {
    log({ ...event }, ctx);
    const script = scriptFor(ctx.sessionManager.getSessionId());
    if (script?.uiQuestions) {
      if (!ctx.hasUI || ctx.signal?.aborted) return { block: true, reason: 'Question fixture unavailable' };
      const selected = await ctx.ui.select('Choose a fixture option', ['First option', 'Second option'], { signal: ctx.signal });
      const input = await ctx.ui.input('Enter fixture text', 'Fixture placeholder', { signal: ctx.signal });
      const edited = await ctx.ui.editor('Edit fixture text', 'prefilled first\nprefilled second');
      const empty = await ctx.ui.editor('Empty fixture editor', 'erase me');
      const cancelled = await ctx.ui.input('Cancel fixture input', 'Do not submit', { signal: ctx.signal });
      log({ type: 'ui_questions_response', selected, input, edited, empty, cancelled: cancelled === undefined }, ctx);
      return { block: true, reason: 'Question-only fixture: no tool execution' };
    }
    if (event.toolName === 'bash' && script?.reviewBash !== undefined) {
      const signal = ctx.signal;
      if (!ctx.hasUI || signal?.aborted || event.input.command !== script.reviewBash) {
        return { block: true, reason: 'Bash review unavailable or command mismatch' };
      }
      const confirmed = await ctx.ui.confirm('Allow bash command?', script.reviewBash, { signal });
      log({ type: 'review_response', confirmed, cancelled: signal?.aborted === true }, ctx);
      if (!confirmed || signal?.aborted) return { block: true, reason: 'Bash command not approved' };
    }
    const milliseconds = script?.toolDelays?.[event.toolName];
    if (milliseconds) await delay(milliseconds);
  });
  pi.on("tool_execution_start", (event, ctx) => log({ ...event }, ctx));
  pi.on("tool_execution_update", (event, ctx) => log({ ...event }, ctx));
  pi.on("tool_execution_end", (event, ctx) => log({ ...event }, ctx));
  pi.on("agent_end", (event, ctx) =>
    log({ ...event, contextUsage: ctx.getContextUsage() }, ctx),
  );
}
