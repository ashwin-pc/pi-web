import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tool, text } from "./fixtures/scriptedModel.js";
import { cssBefore, cssAfter } from "./fixtures/scriptedData.js";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
type Binding = { sessionId: string };
import { ScriptedHost, record, rows } from "./fixtures/scriptedHost.js";
const nativeToolPaths = { showcase: "src/native/style.css" };

describe("real SDK native showcase API", () => {
  let app: ScriptedHost | undefined;
  let binding: Binding;
  beforeEach(async () => {
    app = await ScriptedHost.start();
    binding = {
      sessionId: await app.initial({
        name: "Current mock session",
        tools: ["read", "edit"],
        turns: [
          [
            tool(
              "read",
              { path: nativeToolPaths.showcase },
              "call-showcase-read",
            ),
            tool(
              "edit",
              {
                path: nativeToolPaths.showcase,
                edits: [{ oldText: cssBefore, newText: cssAfter }],
              },
              "call-showcase-edit",
            ),
          ],
          [
            text(
              "Visual snapshots now cover the polished desktop and mobile states.\n\n![pi-web workflow](/api/artifacts/e2e-test.jpg)",
            ),
          ],
        ],
      }),
    };
    mkdirSync(join(app.root, "workspace/src/native"), { recursive: true });
    writeFileSync(
      join(app.root, "workspace", nativeToolPaths.showcase),
      cssBefore,
    );
    mkdirSync(join(app.root, "workspace/.pi/web/artifacts"), {
      recursive: true,
    });
    writeFileSync(
      join(app.root, "workspace/.pi/web/artifacts/e2e-test.jpg"),
      readFileSync(
        new URL("./fixtures/showcase-artifact.jpg", import.meta.url),
      ),
    );
  }, 70_000);
  afterEach(async ({ task }) => {
    try {
      await app?.close();
    } finally {
      if (task.result?.state === "fail") console.error(app?.diagnostics());
      app = undefined;
    }
  }, 10_000);

  it("uses genuine owned native paths in showcase tool calls and results", async () => {
    if (!app) throw new Error("Missing owned native showcase host");
    // Preserve POST202 and its body; await the existing genuine SDK end marker, not HTTP polling.
    await app.request("/api/prompt", { message: "showcase" }, 202);
    await app.wait("agent_end", binding.sessionId);
    const messages = rows((await app.get("/api/messages")).messages);
    const assistant = messages
      .filter(
        (message) =>
          Array.isArray(message.toolCalls) &&
          message.toolCalls.some(
            (call) => record(call).id === "call-showcase-read",
          ),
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
      const result = messages
        .filter((message) => message.toolCallId === toolCallId)
        .at(-1);
      expect(result).toMatchObject({
        toolArgs: { path: nativeToolPaths.showcase },
      });
    }
    expect(
      messages
        .filter((message) => message.toolCallId === "call-showcase-edit")
        .at(-1)?.text,
    ).toBe(`Successfully replaced 1 block(s) in ${nativeToolPaths.showcase}.`);
    await app.idle(binding.sessionId);
    expect(app.requests(binding.sessionId)).toHaveLength(2);
    const completed = app.log("tool_execution_end", binding.sessionId);
    const results = app
      .requests(binding.sessionId)[1]!
      .messages.filter((row) => row.role === "toolResult");
    expect(completed).toHaveLength(2);
    expect(results).toHaveLength(2);
    // Concurrent completions and context results correlate by call ID, not order.
    for (const name of ["read", "edit"]) {
      const id = `call-showcase-${name}`;
      const execution = completed.filter((row) => row.toolCallId === id);
      expect(execution).toMatchObject([{ toolName: name, isError: false }]);
      expect(results.filter((row) => row.toolCallId === id)).toMatchObject([
        {
          toolName: name,
          isError: false,
          content: record(execution[0]!.result).content,
        },
      ]);
    }
    expect(
      readFileSync(
        join(app.root, "workspace", nativeToolPaths.showcase),
        "utf8",
      ),
    ).toBe(cssAfter);
  });
});
