import { describe, expect, it } from "vitest";
import { maximumRequests, plans } from "./fixtures/scriptedProviderControl.js";
import {
  assertTerminateMessages,
  terminateEchoResult,
  terminatePlan,
} from "./fixtures/scriptedProviderTerminate.js";

// Pure policy examples only; NOT SDK events/history or evidence of a migrated pass.
const identity = { provider: "schema", model: "schema", api: "schema", name: "schema" };
const user = { role: "user", content: "incomplete tool result", timestamp: 1 };
const call = {
  role: "assistant",
  ...identity,
  stopReason: "toolUse",
  timestamp: 2,
  content: [
    {
      type: "toolCall",
      id: "fixture-schema",
      name: "fixture_echo",
      arguments: { value: "synthetic" },
    },
  ],
};
const result = {
  role: "toolResult",
  toolCallId: "fixture-schema",
  toolName: "fixture_echo",
  isError: false,
  timestamp: 3,
  content: [{ type: "text", text: "Echo: synthetic" }],
};
const final = {
  role: "assistant",
  ...identity,
  stopReason: "stop",
  timestamp: 4,
  content: [{ type: "text", text: "Completed after manual continue." }],
};
describe("finite terminate tool-return policy (schema only)", () => {
  it("owns exact original input/final and two callbacks without extending a generic tool scenario", () => {
    expect(terminatePlan).toEqual({
      input: "incomplete tool result",
      final: "Completed after manual continue.",
    });
    expect(plans.incompleteTerminate).toBe(terminatePlan);
    expect(maximumRequests("incompleteTerminate")).toBe(2);
    expect(terminateEchoResult()).toEqual({
      content: [{ type: "text", text: "Echo: synthetic" }],
      details: undefined,
      terminate: true,
    });
  });
  it("accepts input, real-result-shaped tail and continued final as distinct phases", () => {
    expect(() => assertTerminateMessages([user], "schema", "input", identity)).not.toThrow();
    expect(() =>
      assertTerminateMessages([user, call, result], "schema", "tail", identity),
    ).not.toThrow();
    expect(() =>
      assertTerminateMessages([user, call, result, final], "schema", "complete", identity),
    ).not.toThrow();
  });
  it("refuses a premature assistant, error result, second user and scratch literals", () => {
    for (const values of [
      [user, call, result, final],
      [user, call, { ...result, isError: true }],
      [user, call, result, user],
      [{ ...user, content: "fixture:tool" }, call, result],
    ])
      expect(() => assertTerminateMessages(values, "schema", "tail", identity)).toThrow();
    expect(() =>
      assertTerminateMessages(
        [user, call, result, { ...final, content: "Echo complete." }],
        "schema",
        "complete",
        identity,
      ),
    ).toThrow();
  });
  it("refuses foreign tool/model ownership and oversized context", () => {
    expect(() =>
      assertTerminateMessages(
        [user, call, { ...result, toolCallId: "other" }],
        "schema",
        "tail",
        identity,
      ),
    ).toThrow();
    expect(() =>
      assertTerminateMessages(
        [user, { ...call, model: "other" }, result],
        "schema",
        "tail",
        identity,
      ),
    ).toThrow();
    expect(() =>
      assertTerminateMessages(Array(129).fill(user), "schema", "input", identity),
    ).toThrow();
  });
});
