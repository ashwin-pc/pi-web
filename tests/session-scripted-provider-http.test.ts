import { describe, expect, it } from "vitest";
import { plans } from "./fixtures/scriptedProviderControl.js";
import {
  record,
  rows,
  ScriptedProviderHostApp,
  withScriptedHost,
} from "./fixtures/scriptedProviderHostApp.js";
import { fixtureDisabledBuiltinExtensions } from "./fixtures/scriptedProviderRuntime.js";

async function messages(app: ScriptedProviderHostApp, id: string) {
  return rows((await app.messages(id)).messages);
}
function exactAttempts(
  app: ScriptedProviderHostApp,
  id: string,
  outcomes: readonly string[],
): void {
  expect(
    app.control.attempts().map((item) => ({
      sessionId: item.sessionId,
      admitted: item.admitted,
      outcome: item.outcome,
    })),
  ).toEqual(outcomes.map((outcome, index) => ({ sessionId: id, admitted: index + 1, outcome })));
}
function finalizedAssistant(
  items: Record<string, unknown>[],
  expected: string,
  stopReason = "stop",
) {
  const found = items.find((message) => message.role === "assistant" && message.text === expected);
  expect(found).toBeDefined();
  if (!found) throw new Error("Expected assistant missing");
  expect(typeof found.entryId).toBe("string");
  expect(found.entryId).not.toBe("");
  expect(record(found.raw).stopReason).toBe(stopReason);
  return found;
}

// Additional real-SDK foundation coverage; existing mocked application tests remain enabled.
// Each case uses the normal CLI, owned kernel listener and authenticated public API.
describe("normal CLI public scripted-provider HTTP foundation", () => {
  it("startup contract: owned kernel listener and authenticated normal CLI", async () => {
    await withScriptedHost(async (app) => {
      expect(app.pid).toBeGreaterThan(0);
      const listener = new URL(app.origin);
      const origin = new URL(app.origin);
      expect(origin.hostname).toBe("127.0.0.1");
      expect(Number(origin.port)).toBeGreaterThan(0);
      const state = await app.get("/api/state");
      expect(state.ok).toBe(true);
      expect(app.owned.has(String(state.sessionId))).toBe(true);
      expect(app.control.loadedSessions().map((item) => item.sessionId)).toContain(
        String(state.sessionId),
      );
      expect(app.control.attempts()).toEqual([]);
      // Observe the real SDK resource catalog, not just the authored settings list.
      const context = await app.get(`/api/session/context?sessionId=${state.sessionId}`);
      const extensionPaths = rows(record(context.resources).extensions).map((item) => item.path);
      expect(extensionPaths).toContain(app.extensionPath);
      for (const excluded of fixtureDisabledBuiltinExtensions)
        expect(extensionPaths).not.toContain(excluded.slice(1));
      const configured = rows(record(context.tools).configured).map((item) => item.name);
      expect(configured).toEqual(
        expect.arrayContaining(["read", "edit", "fixture_echo", "fixture_fail"]),
      );
      expect(configured).not.toContain("codemode");
      expect(configured).not.toContain("tool_search");
      const commands = await app.get(`/api/commands?sessionId=${state.sessionId}`);
      expect(rows(commands.commands).map((item) => item.name)).not.toContain("mcp");
    });
  }, 60_000);

  it("plain: actual session/model/name admission and finalized entry-attributed SDK assistant", async () => {
    await withScriptedHost(async (app) => {
      const binding = await app.create("plain");
      const admitted = await app.prompt(binding);
      expect(admitted.ok).toBe(true);
      expect(admitted.admission).toBe("confirmed");
      await app.control.waitMarker(binding.sessionId, 1, "done");
      const idle = await app.idle(binding.sessionId);
      expect(idle.sessionId).toBe(binding.sessionId);
      expect(idle.isStreaming).toBe(false);
      const items = await messages(app, binding.sessionId);
      expect(
        items.filter((message) => message.role === "user").map((message) => message.text),
      ).toEqual([plans.plain.input]);
      const assistant = finalizedAssistant(items, plans.plain.final);
      expect(assistant.entryId).not.toBe(binding.sessionId);
      expect(record(idle.stats).cost).toBe(0);
      exactAttempts(app, binding.sessionId, ["done"]);
    });
  }, 60_000);

  it("gated stream: real mapped WS prefix precedes explicit Unicode/Markdown tail release", async () => {
    await withScriptedHost(async (app) => {
      const binding = await app.create("stream");
      const wire = await app.observePrefix(binding);
      await app.prompt(binding);
      await app.control.waitMarker(binding.sessionId, 1, "prefix");
      expect(await wire.prefix()).toEqual({
        sessionId: binding.sessionId,
        text: "Prefix — ",
        deltas: 1,
        cumulativePartial: false,
      });
      expect((await app.state(binding.sessionId)).isStreaming).toBe(true);
      expect(app.control.has(binding.sessionId, 1, "done")).toBe(false);
      app.control.release(binding.sessionId, 1, "model");
      await app.control.waitMarker(binding.sessionId, 1, "done");
      await app.idle(binding.sessionId);
      finalizedAssistant(await messages(app, binding.sessionId), plans.stream.final);
      exactAttempts(app, binding.sessionId, ["done"]);
    });
  }, 60_000);

  it("tool roundtrip: real SDK keyed start/update/end, held pure execution and correlated followup", async () => {
    await withScriptedHost(async (app) => {
      const binding = await app.create("tool");
      const id = binding.sessionId;
      await app.prompt(binding);
      await app.control.waitMarker(id, 1, "sdk-tool-start");
      await app.control.waitMarker(id, 1, "sdk-tool-update");
      await app.control.waitMarker(id, 1, "tool-partial");
      expect((await app.state(id)).isStreaming).toBe(true);
      expect(app.control.has(id, 1, "tool-final")).toBe(false);
      expect(app.control.has(id, 2, "request")).toBe(false);
      app.control.release(id, 1, "tool");
      await app.control.waitMarker(id, 1, "sdk-tool-end");
      await app.control.waitMarker(id, 2, "tool-result");
      await app.control.waitMarker(id, 2, "done");
      await app.idle(id);
      const items = await messages(app, id);
      const result = items.find((message) => message.role === "toolResult");
      expect(result).toMatchObject({
        toolCallId: `fixture-${id}`,
        toolName: "fixture_echo",
        text: "Echo: synthetic",
        isError: false,
      });
      expect(typeof result?.entryId).toBe("string");
      expect(result?.entryId).not.toBe("");
      expect(result?.entryId).not.toBe(id);
      expect(result?.entryId).not.toBe(result?.toolCallId);
      finalizedAssistant(items, plans.tool.final);
      exactAttempts(app, id, ["done", "done"]);
    });
  }, 60_000);

  it("tool error: safe throw becomes actual SDK isError result consumed by request two", async () => {
    await withScriptedHost(async (app) => {
      const binding = await app.create("toolError");
      const id = binding.sessionId;
      await app.prompt(binding);
      await app.control.waitMarker(id, 1, "sdk-tool-end");
      await app.control.waitMarker(id, 2, "tool-result");
      await app.control.waitMarker(id, 2, "done");
      await app.idle(id);
      const items = await messages(app, id);
      expect(items.find((message) => message.role === "toolResult")).toMatchObject({
        toolCallId: `fixture-${id}`,
        toolName: "fixture_fail",
        text: "fixture tool failure",
        isError: true,
      });
      finalizedAssistant(items, plans.toolError.final);
      exactAttempts(app, id, ["done", "done"]);
    });
  }, 60_000);

  it("provider error: terminal failure is not success or pending and does not retry", async () => {
    await withScriptedHost(async (app) => {
      const binding = await app.create("providerError");
      await app.prompt(binding);
      await app.control.waitMarker(binding.sessionId, 1, "error");
      await app.idle(binding.sessionId);
      const assistants = (await messages(app, binding.sessionId)).filter(
        (message) => message.role === "assistant",
      );
      expect(assistants).toHaveLength(1);
      const assistant = assistants[0];
      expect(assistant?.isError).toBe(true);
      expect(record(assistant?.raw).stopReason).toBe("error");
      expect(record(assistant?.raw).errorMessage).toBe("fixture provider failure");
      expect(app.control.has(binding.sessionId, 2, "request")).toBe(false);
      exactAttempts(app, binding.sessionId, ["error"]);
    });
  }, 60_000);

  it("Stop via normal abort waitFor idle: real signal, retained prefix, no tail, numeric drain", async () => {
    await withScriptedHost(async (app) => {
      const binding = await app.create("abort");
      const wire = await app.observePrefix(binding);
      await app.prompt(binding);
      await app.control.waitMarker(binding.sessionId, 1, "prefix");
      expect(await wire.prefix()).toEqual({
        sessionId: binding.sessionId,
        text: "Prefix — ",
        deltas: 1,
        cumulativePartial: false,
      });
      const stopped = await app.abort(binding.sessionId);
      expect(stopped).toMatchObject({ ok: true, idle: true, pendingMessageCount: 0 });
      await app.control.waitMarker(binding.sessionId, 1, "aborted");
      expect((await app.state(binding.sessionId)).isStreaming).toBe(false);
      const items = await messages(app, binding.sessionId);
      const assistant = items.find(
        (message) => message.role === "assistant" && record(message.raw).stopReason === "aborted",
      );
      expect(assistant).toMatchObject({ text: "fixture aborted", isError: true });
      expect(typeof assistant?.entryId).toBe("string");
      expect(assistant?.entryId).not.toBe("");
      const raw = record(assistant?.raw);
      expect(raw.stopReason).toBe("aborted");
      expect(raw.errorMessage).toBe("fixture aborted");
      expect(raw.content).toEqual([{ type: "text", text: "Prefix — " }]);
      for (const item of items)
        if (item.role === "assistant")
          expect(
            rows(record(item.raw).content).some(
              (block) => typeof block.text === "string" && block.text.includes("Tail complete"),
            ),
          ).toBe(false);
      exactAttempts(app, binding.sessionId, ["aborted"]);
      expect(app.control.has(binding.sessionId, 1, "done")).toBe(false);
      // This additional numeric SDK receipt owns NONE of the old exact-null HTTP/domain oracles.
    });
  }, 60_000);

  it("two turns: request two inspects real retained user and assistant context for this actual session", async () => {
    await withScriptedHost(async (app) => {
      const binding = await app.create("twoTurn");
      await app.prompt(binding);
      await app.control.waitMarker(binding.sessionId, 1, "done");
      await app.idle(binding.sessionId);
      finalizedAssistant(await messages(app, binding.sessionId), plans.twoTurn.final);
      await app.prompt(binding, true);
      await app.control.waitMarker(binding.sessionId, 2, "context");
      await app.control.waitMarker(binding.sessionId, 2, "done");
      await app.idle(binding.sessionId);
      const items = await messages(app, binding.sessionId);
      expect(
        items.filter((message) => message.role === "user").map((message) => message.text),
      ).toEqual([plans.twoTurn.input, "fixture:second"]);
      finalizedAssistant(items, "Second retained context verified.");
      exactAttempts(app, binding.sessionId, ["done", "done"]);
      expect((await app.state(binding.sessionId)).sessionId).toBe(binding.sessionId);
    });
  }, 60_000);
});
