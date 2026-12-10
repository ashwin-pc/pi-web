import { describe, expect, it } from "vitest";
import { API, MODEL, PROVIDER, TOOLS, plans, isClosedCommandScenario, inputForRequest, maximumRequests, requestOrdinalForScenario } from "./fixtures/scriptedProviderControl.js";
import { sdkRetrySettings, type SdkRuntimePreset } from "./fixtures/scriptedProviderRetry.js";
import { recommendedAddonTurn } from "./fixtures/scriptedProviderRecommendedAddons.js";
import { recommendedAddonName, requiredRecommendedAddonTurn, assertRecommendedAddonsBootstrap,
  assertRecommendedAddonContributions, assertRecommendedAddonHistory, assertRecommendedAddonTree } from "./fixtures/recommendedAddonsRuntime.js";

// ROOTLESS validator samples only: no SDK/session, history writer, UI registration, tool execution or native process.
const identity = { provider: PROVIDER, model: MODEL, api: API, tools: TOOLS };
const nonce = "11111111-1111-4111-8111-111111111111";
const sessionId = "22222222-2222-4222-8222-222222222222";
const system = () => ({ role: "system", entryId: "system", parentEntryId: "metadata", raw: { role: "system", timestamp: 1, content: "controlled unit metadata", sections: { system: "controlled" }, toolsAdded: TOOLS.map(name => ({ name, description: "fixture", parameters: {} })) } });
function history(index: number): Record<string, unknown>[] {
  const turn = recommendedAddonTurn(index);
  return turn ? [system(), { role: "user", entryId: "user", parentEntryId: "system", raw: { role: "user", content: [{ type: "text", text: turn.input }] } },
    { role: "assistant", entryId: "assistant", parentEntryId: "user", raw: { role: "assistant", provider: PROVIDER, model: MODEL, api: API, stopReason: "stop", content: [{ type: "text", text: turn.final }] } }] : [];
}
function tree(messages: Record<string, unknown>[]) {
  const leafId = messages.at(-1)?.entryId ?? "metadata";
  return { sessionId, leafId, nodes: [
    { id: "metadata", parentId: null, type: "session_info", isOnActivePath: true, isCurrentLeaf: leafId === "metadata" },
    ...messages.map(row => ({ id: row.entryId, parentId: row.parentEntryId, type: "message", role: row.role, isOnActivePath: true, isCurrentLeaf: row.entryId === leafId })),
  ] };
}

describe("recommended add-ons finite startup/runtime contracts ROOTLESS", () => {
  it("selects only a nonce-bound finite startup preset without changing existing retry policies", () => {
    const bootstrap = { version: 1, nonce, preset: "recommendedAddons" };
    expect(() => assertRecommendedAddonsBootstrap(bootstrap, nonce)).not.toThrow();
    for (const value of [null, {}, { ...bootstrap, nonce: "foreign" }, { ...bootstrap, preset: "githubReference" }, { ...bootstrap, version: 2 }, { ...bootstrap, extra: true }]) expect(() => assertRecommendedAddonsBootstrap(value, nonce)).toThrow();
    expect(sdkRetrySettings("recommendedAddons")).toEqual(sdkRetrySettings("standard"));
    for (const preset of ["standard", "githubReference"] as const) expect(sdkRetrySettings(preset)).toEqual({ enabled: false, maxRetries: 0, provider: { maxRetries: 0 } });
    expect(sdkRetrySettings("retryErrors")).toEqual({ enabled: true, maxRetries: 3, baseDelayMs: 1500, maxAgentDelayMs: 1500, provider: { maxRetries: 0 } });
    expect(() => sdkRetrySettings("unknown" as SdkRuntimePreset)).toThrow();
  });
  it("keeps all six roles finite with only artifact and recap prompt authority", () => {
    expect(isClosedCommandScenario("recommendedAddons")).toBe(true); expect(Object.isFrozen(plans.recommendedAddons)).toBe(true);
    expect(maximumRequests("recommendedAddons")).toBe(1); expect(requestOrdinalForScenario("recommendedAddons", 1)).toBe(1);
    for (const request of [0, 2, 3, NaN]) expect(() => requestOrdinalForScenario("recommendedAddons", request)).toThrow();
    expect(() => inputForRequest("recommendedAddons", 1)).toThrow(); // Never guess a role from the scenario alone.
    for (const index of [0, 2, 3, 5]) expect(() => requiredRecommendedAddonTurn(index)).toThrow();
    expect(requiredRecommendedAddonTurn(1).input).toBe("Create an HTML artifact for the launch brief.");
    expect(requiredRecommendedAddonTurn(4).input).toBe("Summarize the launch decision.");
    expect(recommendedAddonName(0)).toBe("Current mock session");
    for (const index of [1, 2, 3, 4, 5]) expect(recommendedAddonName(index)).toBe("Studio launch planning");
    for (const index of [-1, 6, NaN, 1.5]) expect(() => recommendedAddonName(index)).toThrow();
  });
  it("requires six actual public contribution descriptors, not full plugin tools/handlers", () => {
    const rows = [
      ["website-recap-preview", "header-action", "rendered"], ["artifact-reference", "artifact-action", "rendered"],
      ["global-notepad", "panel", "rendered"], ["global-notepad-launcher", "fab", "static"],
      ["github", "git-tab", "rendered"], ["local-git-footer", "footer", "static"],
    ].map(([key, slot, kind]) => ({ version: 1, key, slot, kind }));
    expect(() => assertRecommendedAddonContributions(rows)).not.toThrow();
    for (const changed of [rows.slice(1), [...rows, rows[0]], [rows[0], ...rows.slice(0, -1)], [{ ...rows[0], slot: "tool" }, ...rows.slice(1)]]) expect(() => assertRecommendedAddonContributions(changed)).toThrow();
  });
  it.each([0, 1, 2, 3, 4, 5])("role%s joins real raw/projected history to actual tree entries", index => {
    const messages = history(index);
    expect(assertRecommendedAddonHistory(messages, index, identity)).toBe(messages.length);
    expect(() => assertRecommendedAddonTree(sessionId, messages, tree(messages), index)).not.toThrow();
    expect(() => assertRecommendedAddonTree("foreign", messages, tree(messages), index)).toThrow();
    const wrong = tree(messages); wrong.nodes.push({ id: "foreign", parentId: "metadata", type: "message", role: "assistant", isOnActivePath: false, isCurrentLeaf: false });
    expect(() => assertRecommendedAddonTree(sessionId, messages, wrong, index)).toThrow();
    if (!recommendedAddonTurn(index)) {
      expect(() => assertRecommendedAddonHistory(history(1), index, identity)).toThrow();
      expect(assertRecommendedAddonHistory([system()], index, identity)).toBe(1); // A validated SDK system row isn't a manufactured user/assistant.
      expect(() => assertRecommendedAddonTree(sessionId, [system()], tree([system()]), index)).not.toThrow();
    }
  });
  it.each([1, 4])("role%s refuses foreign model/text/entry identity and invented history", index => {
    const rows = history(index); const original = rows[2]!.raw as Record<string, unknown>;
    for (const patch of [{ provider: "foreign" }, { model: "foreign" }, { api: "foreign" }, { stopReason: "error" }, { content: [{ type: "text", text: "fabricated" }] }]) {
      expect(() => assertRecommendedAddonHistory([rows[0]!, rows[1]!, { ...rows[2], raw: { ...original, ...patch } }], index, identity)).toThrow();
    }
    expect(() => assertRecommendedAddonHistory([...rows, rows[1]!], index, identity)).toThrow();
    expect(() => assertRecommendedAddonHistory([rows[0]!, { ...rows[1], entryId: "system" }, rows[2]!], index, identity)).toThrow();
    const wrongParent = tree(rows); wrongParent.nodes[2]!.parentId = "foreign";
    expect(() => assertRecommendedAddonTree(sessionId, rows, wrongParent, index)).toThrow();
    const wrongLeaf = { ...tree(rows), leafId: "system" };
    expect(() => assertRecommendedAddonTree(sessionId, rows, wrongLeaf, index)).toThrow();
  });
  it("validates rather than discards system metadata", () => {
    const row = system();
    expect(() => assertRecommendedAddonHistory([{ ...row, raw: { ...row.raw, toolsAdded: [{ name: "exec" }] } }], 0, identity)).toThrow();
    expect(() => assertRecommendedAddonHistory([{ ...row, raw: { ...row.raw, customType: "fake" } }], 0, identity)).toThrow();
  });
});
