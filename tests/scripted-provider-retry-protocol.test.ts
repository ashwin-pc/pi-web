import { describe, expect, it } from "vitest";
import { isFinalOnlyPresentationScenario } from "./fixtures/scripted-model-provider.js";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { API, MODEL, PROVIDER, inputForRequest, maximumRequests, requestOrdinalForScenario, isClosedCommandScenario } from "./fixtures/scriptedProviderControl.js";
import { sdkRetrySettings, retryErrorPlan, retry429, retry503, retryError, assertRetryContext, assertRetryAssistant, captureRetrySnapshot, assertRetryWire, type RetryWire, type SdkRuntimePreset } from "./fixtures/scriptedProviderRetry.js";

// ROOTLESS validator inputs only: no SDK/session/history/event producer or timers.
const identity = { provider: PROVIDER, model: MODEL, api: API };
const user = { role: "user" as const, content: [{ type: "text" as const, text: retryErrorPlan.input }], timestamp: 1 };
const assistant = (request: number) => ({ role: "assistant", ...identity, content: request === 5 ? [{ type: "text", text: retryErrorPlan.final }] : [], stopReason: request === 5 ? "stop" : "error", ...(request < 5 ? { errorMessage: retryError(request) } : {}) });
function entries(recovered: boolean): unknown[] {
  const result: unknown[] = [{ id: "meta", parentId: null, type: "session_info" }, { id: "user", parentId: "meta", type: "message", message: user }];
  for (const request of [1, 2, 3, 4]) {
    result.push({ id: `a${request}`, parentId: request === 1 ? "user" : `e${request - 1}`, type: "message", message: assistant(request) });
    if (request < 4) result.push({ id: `e${request}`, parentId: `a${request}`, type: "context_edit", targetId: `a${request}`, replacement: null });
  }
  if (recovered) result.push({ id: "a5", parentId: "e3", type: "message", message: assistant(5) });
  return result;
}
function wire(): RetryWire[] {
  const result: RetryWire[] = [];
  for (const request of [1, 2, 3]) result.push({ kind: "assistant", value: assistant(request) }, { kind: "retry", value: { type: "auto_retry_start", source: "agent", attempt: request, maxAttempts: 3, delayMs: 1500, errorMessage: retry429 } });
  result.push({ kind: "assistant", value: assistant(4) }, { kind: "retry", value: { type: "auto_retry_end", source: "agent", success: false, attempt: 3, finalError: retry503 } }, { kind: "manual", value: true }, { kind: "assistant", value: assistant(5) });
  return result;
}
describe("finite real SDK retry contracts ROOTLESS", () => {
  it("keeps standard private SDK retry disabled and selects only the explicit finite preset", () => {
    expect(sdkRetrySettings("standard")).toEqual({ enabled: false, maxRetries: 0, provider: { maxRetries: 0 } });
    expect(sdkRetrySettings("retryErrors")).toEqual({ enabled: true, maxRetries: 3, baseDelayMs: 1500, maxAgentDelayMs: 1500, provider: { maxRetries: 0 } });
    expect(() => sdkRetrySettings("guessed-title" as SdkRuntimePreset)).toThrow();
    expect(maximumRequests("retryErrors")).toBe(5); expect(isClosedCommandScenario("retryErrors")).toBe(true); expect(isFinalOnlyPresentationScenario("retryErrors")).toBe(true);
    expect(maximumRequests("providerError")).toBe(1); expect(() => requestOrdinalForScenario("plain", 5)).toThrow();
  });
  it("requires the same sole real user and disabled provider retry for every natural callback", () => {
    for (const request of [1, 2, 3, 4, 5]) {
      expect(inputForRequest("retryErrors", request)).toBe("retry failure");
      expect(requestOrdinalForScenario("retryErrors", request)).toBe(request);
      expect(() => assertRetryContext([user] as TranscriptContext["messages"], request, 0)).not.toThrow();
      for (const turns of [[], [user, assistant(1)], [user, user], [{ ...user, content: "Please retry the previous request." }], [{ ...user, content: [...user.content, { type: "image", data: "forbidden", mimeType: "image/png" }] }]]) expect(() => assertRetryContext(turns as unknown as TranscriptContext["messages"], request, 0)).toThrow();
    }
    for (const value of [undefined, 1, 3]) expect(() => assertRetryContext([user] as TranscriptContext["messages"], 1, value)).toThrow();
    for (const request of [0, 6, NaN, 1.5]) expect(() => inputForRequest("retryErrors", request)).toThrow();
  });
  it("keeps exact native error/recovery messages and rejects fabricated phases", () => {
    for (const request of [1, 2, 3, 4, 5]) expect(() => assertRetryAssistant(assistant(request), request, identity)).not.toThrow();
    expect(retryError(4)).toBe(retry503); expect(() => retryError(5)).toThrow();
    for (const patch of [{ provider: "foreign" }, { model: "foreign" }, { api: "foreign" }, { stopReason: "aborted" }, { content: [{ type: "text", text: "fake" }] }, { errorMessage: retry503 }]) expect(() => assertRetryAssistant({ ...assistant(1), ...patch }, 1, identity)).toThrow();
  });
  it("joins real retained failed entries and exact SDK omission targets across manual branching", () => {
    const terminal = captureRetrySnapshot(entries(false), "a4", 4, identity); const recovered = captureRetrySnapshot(entries(true), "a5", 5, identity);
    expect(terminal.nodes.filter(node => node.role === "assistant")).toHaveLength(4);
    expect(recovered.nodes.filter(node => node.type === "context_edit").map(node => node.targetId)).toEqual(["a1", "a2", "a3"]);
    expect(recovered.nodes.find(node => node.id === "a4")).toEqual(terminal.nodes.find(node => node.id === "a4"));
    for (const patch of [{ targetId: "a4" }, { replacement: { content: [] } }, { parentId: "user" }]) {
      const altered = entries(true).map(value => { const row = value as Record<string, unknown>; return row.id === "e1" ? { ...row, ...patch } : row; });
      expect(() => captureRetrySnapshot(altered, "a5", 5, identity)).toThrow();
    }
    expect(() => captureRetrySnapshot(entries(true), "a4", 5, identity)).toThrow();
    expect(() => captureRetrySnapshot([...entries(false), { id: "extra", parentId: "a4", type: "message", message: user }], "a4", 4, identity)).toThrow();
  });
  it("requires three actual1500ms agent retry starts, terminal3 and a real manual-request observation", () => {
    expect(() => assertRetryWire(wire(), identity)).not.toThrow();
    for (const patch of [{ source: "summarization" }, { attempt: 3 }, { maxAttempts: 4 }, { delayMs: 100 }, { errorMessage: retry503 }]) {
      const rows = wire(); rows[1] = { kind: "retry", value: { ...(rows[1]!.value as object), ...patch } };
      expect(() => assertRetryWire(rows, identity)).toThrow();
    }
    expect(() => assertRetryWire(wire().filter(row => row.kind !== "manual"), identity)).toThrow();
    const premature = wire(); [premature[7], premature[8]] = [premature[8]!, premature[7]!]; expect(() => assertRetryWire(premature, identity)).toThrow();
    expect(() => assertRetryWire([...wire(), { kind: "assistant", value: assistant(5) }], identity)).toThrow();
  });
});
