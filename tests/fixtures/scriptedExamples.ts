import { gate, text, tool, type Script } from "./scriptedModel.js";
import { seedInput, seedReply } from "./scriptedData.js";

// Input/output data only. The provider has no scenario names or family branches.
export const examples = {
  slowTask: {
    input: "slow running task",
    name: "Fixture slowTask",
    turns: [
      [text("Prefix — "), gate("model"), text("**雪🙂**\nTail complete.")],
    ],
  },
  quietRuntime: {
    input: "quiet runtime",
    name: "Fixture quietRuntime",
    turns: [[gate("model"), text()]],
  },
  budgetRegression: {
    input: "budget regression",
    name: "Fixture budgetRegression",
    turns: [[text()]],
  },
  thinkingCard: {
    input: "please show a thinking card",
    name: "Fixture thinkingCard",
    turns: [
      [
        {
          type: "thinking",
          parts: [
            "**Inspecting request**\n\n",
            "First I will inspect the request and decide what to answer.",
          ],
        },
        gate("model"),
        text("Final answer after thinking."),
      ],
    ],
  },
  queueSteer: {
    input: "slow queue demo",
    name: "Fixture queueSteer",
    turns: [[gate("model"), text()], [text()]],
  },
  queueRefresh: {
    input: "slow queue demo",
    name: "Fixture queueRefresh",
    turns: [[gate("model"), text()], [text()]],
  },
  queueFollowUp: {
    input: "slow queue demo",
    name: "Fixture queueFollowUp",
    turns: [[gate("model"), text()], [text()]],
  },
  customMessageCard: {
    input: "slow live message kinds",
    name: "Fixture customMessage",
    beforeStart: {
      delayMs: 650,
      message: {
        customType: "probe",
        content: "hello from an extension",
        display: true,
        details: {
          source: "mock-extension",
          workers: [
            { sessionId: "mock-worker-1", name: "mock worker", status: "ok" },
          ],
        },
      },
    },
    turns: [
      [
        { type: "delay", milliseconds: 500 },
        text("streamed prefix"),
        text("streamed suffix"),
        gate("custom"),
      ],
    ],
  },
  whitespaceReload: {
    input: " /reload",
    name: "Fixture literal reload",
    turns: [[text()]],
  },
  whitespaceShell: {
    input: " !echo hi",
    name: "Fixture literal shell",
    turns: [[text()]],
  },
  nativeTool: {
    input: "tool",
    name: "Current mock session",
    tools: ["read"],
    toolDelays: { read: 150 },
    turns: [
      [tool("read", { path: "src/native/read.txt" }, "read-call")],
      [text()],
    ],
  },
  nativePending: {
    input: "slow pending tool refresh",
    name: "Current mock session",
    tools: ["read"],
    toolDelays: { read: 3000 },
    turns: [
      [tool("read", { path: "src/native/read.txt" }, "read-call")],
      [text()],
    ],
  },
  nativeEdit: {
    input: "edit tool",
    name: "Current mock session",
    tools: ["edit"],
    toolDelays: { edit: 80 },
    turns: [
      [
        tool(
          "edit",
          {
            path: "src/native/example.ts",
            edits: [
              { oldText: "const answer = 41;", newText: "const answer = 42;" },
              {
                oldText: "console.log(answer);",
                newText: "console.info(answer);",
              },
            ],
          },
          "edit-call",
        ),
      ],
      [text()],
    ],
  },
  messageRerun: {
    input: seedInput,
    name: "Fixture rerun",
    turns: [[text(seedReply)], [text()]],
  },
  messageContinue: {
    input: seedInput,
    name: "Fixture continue",
    turns: [[text(seedReply)], [text()]],
  },
  quotePairs: {
    input: seedInput,
    name: "Fixture quotes",
    turns: [[text(seedReply)], [text()], [text()]],
  },
} satisfies Record<string, Script>;
