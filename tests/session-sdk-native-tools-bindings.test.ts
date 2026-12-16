import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Binding } from "./fixtures/scriptedProviderControl.js";
import { ScriptedProviderHostApp, record, rows } from "./fixtures/scriptedProviderHostApp.js";
import { nativeToolPaths } from "./fixtures/scriptedProviderNativeTools.js";

describe("real SDK native showcase API", () => {
  let app: ScriptedProviderHostApp | undefined;
  let binding: Binding;
  beforeEach(async () => {
    app = await ScriptedProviderHostApp.start();
    ({ binding } = await app.prepareNativeToolScenario("apiShowcase"));
  }, 70_000);
  afterEach(async ({ task }) => {
    try {
      await app?.close();
    } finally {
      if (task.result?.state === "fail") console.error(app?.failureDiagnostics());
      app = undefined;
    }
  }, 10_000);

  it("uses genuine owned native paths in showcase tool calls and results", async () => {
    if (!app) throw new Error("Missing owned native showcase host");
    // Preserve POST202 and its body; await the existing genuine SDK end marker, not HTTP polling.
    await app.request("/api/prompt", { message: "showcase" }, 202);
    await app.nativeApiCompletion(binding);
    const messages = rows((await app.get("/api/messages")).messages);
    const assistant = messages
      .filter(
        (message) =>
          Array.isArray(message.toolCalls) &&
          message.toolCalls.some((call) => record(call).id === "call-showcase-read"),
      )
      .at(-1);
    expect(assistant?.toolCalls).toEqual([
      expect.objectContaining({
        id: "call-showcase-read",
        args: { path: nativeToolPaths.showcase },
      }),
      expect.objectContaining({
        id: "call-showcase-edit",
        args: expect.objectContaining({ path: nativeToolPaths.showcase }),
      }),
    ]);
    for (const toolCallId of ["call-showcase-read", "call-showcase-edit"]) {
      const result = messages.filter((message) => message.toolCallId === toolCallId).at(-1);
      let args: Record<string, unknown>;
      try {
        args = record(result?.toolArgs);
      } catch (cause) {
        throw new Error(
          `Native showcase original GET result: call=${toolCallId}; rowPresent=${result !== undefined}; argsPresent=${result?.toolArgs !== undefined}; argsType=${typeof result?.toolArgs}; argsArray=${Array.isArray(result?.toolArgs)}; returnedResultIds=${messages
            .filter((message) => message.role === "toolResult")
            .map((message) => String(message.toolCallId))
            .join(",")}`,
          { cause },
        );
      }
      expect(args.path).toBe(nativeToolPaths.showcase);
    }
    expect(
      messages.filter((message) => message.toolCallId === "call-showcase-edit").at(-1)?.text,
    ).toBe(`Successfully replaced 1 block(s) in ${nativeToolPaths.showcase}.`);
    await app.nativeToolDrain(binding);
  });
});
