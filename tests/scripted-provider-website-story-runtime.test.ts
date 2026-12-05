import { describe, expect, it } from "vitest";
import { API, MODEL, PROVIDER, isClosedCommandScenario, maximumRequests } from "./fixtures/scriptedProviderControl.js";
import { sdkRetrySettings, type SdkRuntimePreset } from "./fixtures/scriptedProviderRetry.js";
import { websiteStoryPlan as plan } from "./fixtures/scriptedProviderWebsiteStory.js";
import { assertWebsiteBootstrap, assertWebsiteStartups, assertWebsiteTools, websiteCalls, websiteResult, assertWebsiteCall, assertWebsiteResult,
  assertWebsiteContext, assertWebsiteHistory, assertWebsiteTree, assertWebsiteFileMode } from "./fixtures/scriptedProviderWebsiteStoryRuntime.js";
import type { SessionDefaultsStartup } from "./fixtures/scriptedProviderSessionDefaults.js";

// ROOTLESS validator samples, not SDK instances, emitted events, persisted histories or executed tools.
const nonce = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const older = "33333333-3333-4333-8333-333333333333";
const identity = { provider: PROVIDER, model: MODEL, api: API, extensionPath: "/owned/provider.ts" };
function startup(index: number): SessionDefaultsStartup {
  return { version: 1, nonce, sessionId: index ? older : id, reason: index ? "new" : "startup", cwd: "/owned/workspace", sessionFile: `/owned/agent/sessions/${index}.jsonl`,
    previousSessionFile: index ? "/owned/agent/sessions/0.jsonl" : null, observedName: null, ...identity };
}
const system = { role: "system", timestamp: 1, content: "controlled unit metadata", sections: { system: "controlled" } };
const user = { role: "user", content: [{ type: "text", text: plan.input }] };
const first = { role: "assistant", ...identity, stopReason: "toolUse", content: [{ type: "text", text: plan.intro }, ...websiteCalls(id)] };
const results = websiteCalls(id).map(call => ({ role: "toolResult", toolName: call.name, toolCallId: call.id, isError: false, content: [{ type: "text", text: websiteResult(call.name) }] }));
const final = { role: "assistant", ...identity, stopReason: "stop", content: [{ type: "text", text: plan.final }] };
function messages() { return [system, user, first, ...results, final].map((raw, index) => ({ role: raw.role, raw, entryId: `entry-${index}`, parentEntryId: index ? `entry-${index - 1}` : "metadata" })); }
function tree(rows = messages()) {
  const leafId = rows.at(-1)?.entryId ?? "metadata";
  return { sessionId: id, leafId, nodes: [{ id: "metadata", parentId: null as string | null, type: "session_info", role: "", isOnActivePath: true, isCurrentLeaf: leafId === "metadata" },
    ...rows.map(row => ({ id: row.entryId, parentId: row.parentEntryId, type: "message", role: row.role, isOnActivePath: true, isCurrentLeaf: row.entryId === leafId }))] };
}
function toolInfos() {
  return [{ name: "read", sourceInfo: { source: "builtin", path: "<builtin:read>" }, parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } }, required: ["path"] } },
    { name: "write", sourceInfo: { source: "builtin", path: "<builtin:write>" }, parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } }];
}

describe("website story native contracts ROOTLESS", () => {
  it("uses the canonical closed preset with unchanged disabled and retry settings", () => {
    expect(isClosedCommandScenario("websiteStory")).toBe(true); expect(maximumRequests("websiteStory")).toBe(2);
    for (const preset of ["websiteStory", "standard", "githubReference", "recommendedAddons"] as const) expect(sdkRetrySettings(preset)).toEqual({ enabled: false, maxRetries: 0, provider: { maxRetries: 0 } });
    expect(sdkRetrySettings("retryErrors")).toEqual({ enabled: true, maxRetries: 3, baseDelayMs: 1500, maxAgentDelayMs: 1500, provider: { maxRetries: 0 } });
    expect(() => sdkRetrySettings("unknown" as SdkRuntimePreset)).toThrow();
    const bootstrap = { version: 1, nonce, preset: "websiteStory" };
    expect(() => assertWebsiteBootstrap(bootstrap, nonce)).not.toThrow();
    for (const bad of [null, { ...bootstrap, nonce: "foreign" }, { ...bootstrap, preset: "standard" }, { ...bootstrap, extra: true }]) expect(() => assertWebsiteBootstrap(bad, nonce)).toThrow();
  });
  it("keeps seeded input private and native-created output secure without chmod or preseeding", () => {
    expect(() => assertWebsiteFileMode(0o100600, false)).not.toThrow();
    expect(() => assertWebsiteFileMode(0o100644, false)).toThrow();
    for (const mode of [0o100600, 0o100644]) expect(() => assertWebsiteFileMode(mode, true)).not.toThrow();
    for (const mode of [0o100640, 0o100604, 0o100666, 0o100620, 0o100602, 0o100700, 0o101600, 0o104600, 0o102600, NaN, -1]) expect(() => assertWebsiteFileMode(mode, true)).toThrow();
  });
  it("requires exactly bounded actual startup identities and native New lineage", () => {
    const check = (rows: readonly SessionDefaultsStartup[]) => assertWebsiteStartups(rows, nonce, "/owned/workspace", "/owned/agent/sessions", identity);
    expect(() => check([startup(0)])).not.toThrow(); expect(() => check([startup(0), startup(1)])).not.toThrow();
    for (const rows of [[], [startup(0), startup(1), startup(1)], [startup(0), { ...startup(1), previousSessionFile: null }],
      [startup(0), { ...startup(1), sessionId: id }], [startup(0), { ...startup(1), sessionFile: startup(0).sessionFile }],
      [{ ...startup(0), model: "foreign" }], [{ ...startup(0), cwd: "/foreign" }], [{ ...startup(0), observedName: "pre-renamed" }]]) expect(() => check(rows)).toThrow();
  });
  it("requires real builtin schemas/provenance instead of custom tools renamed read/write", () => {
    expect(() => assertWebsiteTools(["read", "write"], toolInfos())).not.toThrow();
    for (const active of [["read"], ["write"], ["fixture_echo", "fixture_fail"], ["read", "write", "bash"]]) expect(() => assertWebsiteTools(active, toolInfos())).toThrow();
    const foreign = toolInfos(); foreign[1]!.sourceInfo.source = "extension";
    expect(() => assertWebsiteTools(["read", "write"], foreign)).toThrow();
    const badSchema = toolInfos(); badSchema[1]!.parameters.required = ["path"];
    expect(() => assertWebsiteTools(["read", "write"], badSchema)).toThrow();
    expect(() => assertWebsiteTools(["read", "write"], [...toolInfos(), toolInfos()[1]!])).toThrow();
  });
  it("ties both exact relative calls/results to the actual provider session, never old mock output", () => {
    for (const [index, call] of websiteCalls(id).entries()) {
      expect(assertWebsiteCall(id, call.name, call.id, call.arguments)).toBe(index + 1);
      expect(() => assertWebsiteCall(older, call.name, call.id, call.arguments)).toThrow();
      expect(() => assertWebsiteCall(id, call.name, call.id, { ...call.arguments, path: `/workspace/launch-plan/${call.arguments.path}` })).toThrow();
      expect(() => assertWebsiteCall(id, call.name, call.id, { ...call.arguments, extra: true })).toThrow();
      expect(() => assertWebsiteResult(id, call.name, call.id, [{ type: "text", text: websiteResult(call.name) }], false)).not.toThrow();
      expect(() => assertWebsiteResult(id, call.name, call.id, [{ type: "text", text: websiteResult(call.name) }], true)).toThrow();
    }
    const write = websiteCalls(id)[1]!;
    expect(() => assertWebsiteResult(id, "write", write.id, [{ type: "text", text: `Visual launch brief saved to ${plan.writePath}` }], false)).toThrow();
    expect(() => assertWebsiteCall(id, "write", write.id, { path: plan.writePath, content: "rich browser HTML" })).toThrow();
  });
  it("admits only one user followed by the natural two-result continuation", () => {
    expect(() => assertWebsiteContext([system, user], id, 1, identity)).not.toThrow();
    expect(() => assertWebsiteContext([system, user, first, ...results], id, 2, identity)).not.toThrow();
    for (const bad of [[user, first], [user, first, results[1], results[0]], [user, first, ...results, user], [user, { ...first, model: "foreign" }, ...results],
      [user, first, ...results.map(row => ({ ...row, isError: true }))]]) expect(() => assertWebsiteContext(bad, id, 2, identity)).toThrow();
    expect(() => assertWebsiteContext([user], id, 3, identity)).toThrow();
  });
  it("joins retained SDK entry identities/parents/tree without inventing older conversation", () => {
    const rows = messages();
    expect(() => assertWebsiteHistory(rows, id, false, identity)).not.toThrow(); expect(() => assertWebsiteTree(id, rows, tree(rows))).not.toThrow();
    expect(() => assertWebsiteHistory([], older, true, identity)).not.toThrow();
    expect(() => assertWebsiteHistory([rows[0]!], older, true, identity)).not.toThrow();
    expect(() => assertWebsiteHistory(rows, older, true, identity)).toThrow();
    expect(() => assertWebsiteHistory([...rows, rows[1]!], id, false, identity)).toThrow();
    const wrong = tree(rows); wrong.nodes[3]!.parentId = "foreign";
    expect(() => assertWebsiteTree(id, rows, wrong)).toThrow();
    const hidden = tree(rows); hidden.nodes.push({ id: "hidden", parentId: "metadata", type: "message", role: "assistant", isOnActivePath: false, isCurrentLeaf: false });
    expect(() => assertWebsiteTree(id, rows, hidden)).toThrow();
    expect(() => assertWebsiteTree(older, rows, tree(rows))).toThrow();
  });
});
