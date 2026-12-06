import { describe, expect, it } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { compactToolPlan, compactToolRead } from "./fixtures/scriptedProviderCompactTool.js";
import { nextFourPlans, isNextFourScenario, nextFourText, nextFourChunks, nextFourChunkDelay, nextFourRead, nextFourReadDelay, nextFourToolCallId, assertNextFourInput, assertNextFourReadCall, assertNextFourReadPhase, assertNextFourContext } from "./fixtures/scriptedProviderNextFour.js";
import { inputForRequest, maximumRequests, isClosedCommandScenario, API, PROVIDER, MODEL } from "./fixtures/scriptedProviderControl.js";
import { sdkRetrySettings } from "./fixtures/scriptedProviderRetry.js";

// ROOTLESS validator data only: no filesystem/SDK/context/event/session producer.
const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"; const identity = { provider: PROVIDER, model: MODEL, api: API };
const user = { role: "user", content: [{ type: "text", text: "use tool" }], timestamp: 1 };
const toolId = nextFourToolCallId(id);
const continuation = [user, { role: "assistant", ...identity, stopReason: "toolUse", content: [
  { type: "text", text: "Let me check that for you. " }, { type: "toolCall", id: toolId, name: "read", arguments: { path: compactToolRead.path } },
] }, { role: "toolResult", toolCallId: toolId, toolName: "read", isError: false, content: [{ type: "text", text: "file contents here" }] }];
const context = (rows: unknown[]) => rows as TranscriptContext["messages"];
describe("compact tool faithful owned read ROOTLESS", () => {
  it("keeps the literal substring oracle satisfied by an explicit actual owned-relative path", () => {
    expect(nextFourPlans.compactTool).toBe(compactToolPlan); expect(Object.isFrozen(compactToolPlan)).toBe(true); expect(Object.isFrozen(compactToolRead)).toBe(true);
    expect(compactToolPlan).toEqual({ uiInput: "use tool", wireInput: "use tool", input: "use tool", final: "Done reading.", requests: 2 });
    expect(nextFourRead("compactTool")).toEqual({ path: "src/some/file", contents: "file contents here" });
    expect(compactToolRead.path).toContain("/some/file"); expect(compactToolRead.path).not.toBe("/some/file");
    expect(compactToolRead.path.startsWith("/")).toBe(false); expect(compactToolRead.path.split("/")).toEqual(["src", "some", "file"]);
    expect(sdkRetrySettings("standard")).toEqual({ enabled: false, maxRetries: 0, provider: { maxRetries: 0 } });
  });
  it("admits only the closed exact input and two natural finite model contexts", () => {
    expect(maximumRequests("compactTool")).toBe(2); expect(isClosedCommandScenario("compactTool")).toBe(true);
    for (const request of [1, 2]) expect(inputForRequest("compactTool", request)).toBe("use tool");
    expect(() => assertNextFourInput("compactTool", "use tool")).not.toThrow();
    for (const input of [" use tool", "use tool ", "use tool\n", "progress demo", "interleaving test with tool", "use tool again"]) expect(() => assertNextFourInput("compactTool", input)).toThrow();
    for (const request of [0, 3, NaN, 1.5]) expect(() => nextFourText("compactTool", request)).toThrow();
    expect(isNextFourScenario("compactToolOther")).toBe(false);
    expect(() => assertNextFourContext(context([user]), "compactTool", 1, id, identity)).not.toThrow();
    expect(() => assertNextFourContext(context(continuation), "compactTool", 2, id, identity)).not.toThrow();
    for (const rows of [[], [user, user], [user, { role: "assistant", content: [] }]]) expect(() => assertNextFourContext(context(rows), "compactTool", 1, id, identity)).toThrow();
    expect(() => assertNextFourContext(context([user]), "compactTool", 2, id, identity)).toThrow();
  });
  it("requires the same native call path/name/session-scoped ID and completed-before-read phase", () => {
    expect(() => assertNextFourReadCall("compactTool", id, "read", toolId, { path: "src/some/file" })).not.toThrow();
    for (const args of [{ path: "/some/file" }, { path: "src/interleaving.txt" }, { path: "src/some/../file" }, { path: "src/some/file", limit: 1 }]) expect(() => assertNextFourReadCall("compactTool", id, "read", toolId, args)).toThrow();
    expect(() => assertNextFourReadCall("compactTool", id, "echo", toolId, { path: "src/some/file" })).toThrow();
    expect(() => assertNextFourReadCall("compactTool", id, "read", "foreign", { path: "src/some/file" })).toThrow();
    const phase = { input: true, done: true, claimed: false, error: false, aborted: false };
    expect(() => assertNextFourReadPhase(phase)).not.toThrow();
    for (const patch of [{ input: false }, { done: false }, { claimed: true }, { error: true }, { aborted: true }]) expect(() => assertNextFourReadPhase({ ...phase, ...patch })).toThrow();
  });
  it("retains original prefix/final and automatic read boundary without a browser release gate", () => {
    expect(nextFourChunks("compactTool", 1)).toEqual(["Let me check that for you. "]);
    expect(nextFourChunks("compactTool", 2)).toEqual(["Done reading."]);
    expect(nextFourReadDelay("compactTool")).toBe(150);
    for (const request of [1, 2]) expect(nextFourChunkDelay("compactTool", request, 0)).toBe(80);
  });
});
