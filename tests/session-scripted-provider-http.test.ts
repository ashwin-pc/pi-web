import { describe, expect, it } from "vitest";
import { expectPrefix } from "./fixtures/scriptedAssertions.js";
import { webGuidance } from "../server/harnesses/guidance.js";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import {
  ScriptedHost,
  withScriptedServer,
  record,
  rows,
} from "./fixtures/scriptedHost.js";
import {
  API,
  MODEL,
  PROVIDER,
  gate,
  text,
  tool,
} from "./fixtures/scriptedModel.js";
import { fixtureDisabledBuiltinExtensions } from "./fixtures/scriptedServerProcess.js";

const script = (
  ...turns: Parameters<ScriptedHost["configure"]>[1]["turns"]
) => ({ name: "Fixture session", input: "hello fixture", turns });
const messages = async (host: ScriptedHost, id: string) =>
  rows((await host.messages(id)).messages).filter(
    (row) => row.role !== "system",
  );
function assistant(
  items: Record<string, unknown>[],
  value: string,
  reason = "stop",
) {
  const row = items.find(
    (item) => item.role === "assistant" && item.text === value,
  );
  expect(row).toMatchObject({
    entryId: expect.any(String),
    raw: {
      role: "assistant",
      provider: PROVIDER,
      model: MODEL,
      api: API,
      stopReason: reason,
    },
  });
  expect(row?.entryId).not.toBe("");
  return record(row);
}
function requestMessages(
  host: ScriptedHost,
  id: string,
  index = 0,
): TranscriptContext["messages"] {
  return host.requests(id)[index]!.messages;
}

describe("normal CLI real SDK HTTP foundations", () => {
  it("starts an isolated real SDK session and applies only the configured builtin exclusions", async () => {
    await withScriptedServer(async (host) => {
      expect(host.pid).toBeGreaterThan(0);
      expect(new URL(host.origin).port).not.toBe("0");
      const state = await host.get("/api/state");
      const id = String(state.sessionId);
      expect(host.log("session_start", id)).toHaveLength(1);
      expect(host.requests()).toEqual([]);
      expect(state.model).toMatchObject({ provider: PROVIDER, id: MODEL });
      const context = await host.get(`/api/session/context?sessionId=${id}`);
      expect(String(context.systemPrompt).split(webGuidance)).toHaveLength(2);
      const paths = rows(record(context.resources).extensions).map(
        (row) => row.path,
      );
      expect(paths).toContain(host.extensionPath);
      for (const excluded of fixtureDisabledBuiltinExtensions)
        expect(paths).not.toContain(excluded.slice(1));
      const configured = rows(record(context.tools).configured).map(
        (row) => row.name,
      );
      expect(configured).toEqual(
        expect.arrayContaining([
          "read",
          "edit",
          "fixture_echo",
          "fixture_fail",
        ]),
      );
      expect(configured).not.toContain("codemode");
      expect(configured).not.toContain("tool_search");
      expect(
        rows((await host.get(`/api/commands?sessionId=${id}`)).commands).map(
          (row) => row.name,
        ),
      ).not.toContain("mcp");
    });
  }, 60000);
  it("finalizes an entry-attributed assistant from an actual model request", async () => {
    await withScriptedServer(async (host) => {
      const id = await host.create(script([text()]));
      expect(await host.prompt(id, "hello fixture")).toMatchObject({
        ok: true,
        admission: "confirmed",
      });
      const idle = await host.idle(id);
      expect(idle).toMatchObject({ sessionId: id, isStreaming: false });
      expect(record(idle.stats).cost).toBe(0);
      const history = await messages(host, id);
      expect(
        history.filter((row) => row.role === "user").map((row) => row.text),
      ).toEqual(["hello fixture"]);
      expect(assistant(history, "Mock response.").entryId).not.toBe(id);
      expect(host.requests(id)).toHaveLength(1);
      expect(
        requestMessages(host, id).filter((row) => row.role === "user"),
      ).toMatchObject([{ content: [{ type: "text", text: "hello fixture" }] }]);
      expect(host.log("response", id)).toMatchObject([{ stopReason: "stop" }]);
    });
  }, 60000);
  it("maps genuine WS prefix deltas before the explicitly released Unicode/Markdown tail", async () => {
    await withScriptedServer(async (host) => {
      const id = await host.create(
        script([
          text("Prefix — "),
          gate("tail"),
          { type: "text", chunks: ["**雪", "🙂**\n", "Tail complete."] },
        ]),
      );
      const wire = await host.wire(id);
      await host.prompt(id, "hello fixture");
      await host.wait("hold", id);
      await expectPrefix(wire, id);
      expect((await host.state(id)).isStreaming).toBe(true);
      expect(host.log("response", id)).toEqual([]);
      host.release("tail");
      await host.idle(id);
      assistant(await messages(host, id), "Prefix — **雪🙂**\nTail complete.");
    });
  }, 60000);
  it("runs a keyed SDK tool start/update/end and forwards the real result to the next request", async () => {
    await withScriptedServer(async (host) => {
      const id = await host.create({
        ...script(
          [tool("fixture_echo", { value: "synthetic" }, "echo-call")],
          [text("Tool roundtrip verified.")],
        ),
        echoGate: "echo",
      });
      await host.prompt(id, "hello fixture");
      await host.wait("hold", id);
      expect(host.log("tool_execution_start", id)).toMatchObject([
        { toolCallId: "echo-call", toolName: "fixture_echo" },
      ]);
      expect(host.log("tool_execution_update", id)).toHaveLength(1);
      expect(host.log("tool_execution_end", id)).toEqual([]);
      expect(host.requests(id)).toHaveLength(1);
      expect((await host.state(id)).isStreaming).toBe(true);
      host.release("echo");
      await host.idle(id);
      expect(host.log("tool_execution_end", id)).toMatchObject([
        { toolCallId: "echo-call", isError: false },
      ]);
      expect(
        requestMessages(host, id, 1).filter((row) => row.role === "toolResult"),
      ).toMatchObject([
        {
          toolCallId: "echo-call",
          toolName: "fixture_echo",
          isError: false,
          content: [{ type: "text", text: "Echo: synthetic" }],
        },
      ]);
      const history = await messages(host, id);
      const result = history.find((row) => row.role === "toolResult");
      expect(result).toMatchObject({
        toolCallId: "echo-call",
        toolName: "fixture_echo",
        text: "Echo: synthetic",
        isError: false,
        entryId: expect.any(String),
      });
      for (const other of ["", id, result?.toolCallId])
        expect(result?.entryId).not.toBe(other);
      assistant(history, "Tool roundtrip verified.");
      expect(host.requests(id)).toHaveLength(2);
    });
  }, 60000);
  it("forwards a real SDK isError tool result rather than inventing successful output", async () => {
    await withScriptedServer(async (host) => {
      const id = await host.create(
        script(
          [tool("fixture_fail", { value: "synthetic" }, "failed-call")],
          [text("Tool error observed.")],
        ),
      );
      await host.prompt(id, "hello fixture");
      await host.idle(id);
      expect(host.log("tool_execution_end", id)).toMatchObject([
        { toolCallId: "failed-call", isError: true },
      ]);
      expect(
        requestMessages(host, id, 1).filter((row) => row.role === "toolResult"),
      ).toMatchObject([
        {
          toolCallId: "failed-call",
          toolName: "fixture_fail",
          isError: true,
          content: [{ type: "text", text: "fixture tool failure" }],
        },
      ]);
      const history = await messages(host, id);
      expect(history.find((row) => row.role === "toolResult")).toMatchObject({
        toolCallId: "failed-call",
        toolName: "fixture_fail",
        text: "fixture tool failure",
        isError: true,
      });
      assistant(history, "Tool error observed.");
      expect(host.requests(id)).toHaveLength(2);
    });
  }, 60000);
  it("keeps provider failure terminal without success, pending work or model retries", async () => {
    await withScriptedServer(async (host) => {
      const id = await host.create(
        script([{ type: "error", message: "fixture provider failure" }]),
      );
      await host.prompt(id, "hello fixture");
      const state = await host.idle(id);
      expect(host.requests(id)).toHaveLength(1);
      expect(host.log("response", id)).toMatchObject([{ stopReason: "error" }]);
      expect(
        (await messages(host, id)).filter((row) => row.role === "assistant"),
      ).toMatchObject([
        {
          isError: true,
          raw: {
            stopReason: "error",
            errorMessage: "fixture provider failure",
          },
        },
      ]);
      expect(state).toMatchObject({ isStreaming: false, isRetrying: false });
    });
  }, 60000);
  it("forwards real abort, retains the prefix and omits the unreleased tail", async () => {
    await withScriptedServer(async (host) => {
      const id = await host.create(
        script([text("Prefix — "), gate("stop"), text("forbidden tail")]),
      );
      const wire = await host.wire(id);
      await host.prompt(id, "hello fixture");
      await host.wait("hold", id);
      await expectPrefix(wire, id);
      expect(await host.abort(id)).toMatchObject({
        idle: true,
        pendingMessageCount: 0,
      });
      await host.idle(id);
      expect(host.requests(id)).toMatchObject([{ nativeSignal: true }]);
      expect(host.log("response", id)).toMatchObject([
        { stopReason: "aborted", signalAborted: true },
      ]);
      expect(
        (await messages(host, id)).filter((row) => row.role === "assistant"),
      ).toMatchObject([
        {
          entryId: expect.any(String),
          text: "fixture aborted",
          isError: true,
          raw: {
            stopReason: "aborted",
            errorMessage: "fixture aborted",
            content: [{ type: "text", text: "Prefix — " }],
          },
        },
      ]);
      expect(JSON.stringify(await host.messages(id))).not.toContain(
        "forbidden tail",
      );
      expect(host.requests(id)).toHaveLength(1);
    });
  }, 60000);
  it("retains actual user and assistant context on the second turn of the same SDK session", async () => {
    await withScriptedServer(async (host) => {
      const id = await host.create(
        script([text()], [text("Second retained context verified.")]),
      );
      await host.prompt(id, "hello fixture");
      await host.idle(id);
      await host.prompt(id, "fixture:second");
      await host.idle(id);
      expect(
        requestMessages(host, id, 1).filter((row) => row.role !== "system"),
      ).toMatchObject([
        { role: "user", content: [{ type: "text", text: "hello fixture" }] },
        {
          role: "assistant",
          provider: PROVIDER,
          model: MODEL,
          stopReason: "stop",
          content: [{ type: "text", text: "Mock response." }],
        },
        { role: "user", content: [{ type: "text", text: "fixture:second" }] },
      ]);
      assistant(await messages(host, id), "Second retained context verified.");
      expect(host.requests(id)).toHaveLength(2);
      expect((await host.state(id)).sessionId).toBe(id);
    });
  }, 60000);
});
