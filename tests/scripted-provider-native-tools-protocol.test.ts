import { afterEach, describe, it, expect, vi } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/compat";
import { ScriptedProviderHostApp } from "./fixtures/scriptedProviderHostApp.js";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { observeNativeInputRefusal, registerScriptedProvider, type ScriptedRegistrationAPI } from "./fixtures/scripted-model-provider.js";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as nativeToolsPolicy from "./fixtures/scriptedProviderNativeTools.js";
import * as websiteRuntimePolicy from "./fixtures/scriptedProviderWebsiteStoryRuntime.js";
import * as githubRuntimePolicy from "./fixtures/scriptedProviderGithubReference.js";
import { scriptedProviderPresentation, scriptedProviderMetadataConfig, scriptedModelsConfig, syntheticProviderMetadata, PROVIDER, MODEL, API, ScriptedControl, nativeInputRefusalMarkers, type Marker, type NativeInputRefusalMarker, plans, isClosedCommandScenario, inputForRequest, maximumRequests, requestOrdinalForScenario } from "./fixtures/scriptedProviderControl.js";
import { nativeToolPlans, nativeToolPaths, nativeToolScenario, nativeToolInput, nativeToolCalls, nativeToolContent, nativeToolDelay, nativeToolPacing, nativeToolNeedsNew, nativeToolFileModeAllowed, assertNativeToolCall, assertNativeToolLoadout, assertNativeToolContext, assertNativeToolResult, assertNativeNew, nativeReadText, nativeCssBefore, nativeCssAfter, type NativeNewPlan } from "./fixtures/scriptedProviderNativeTools.js";
import type { SessionDefaultsStartup } from "./fixtures/scriptedProviderSessionDefaults.js";
import { entryRole } from "../server/session/projection.js";

// Pure protocol-policy inputs, not SDK executions, histories, results, or provenance evidence.
const id = "11111111-1111-4111-8111-111111111111";
const child = "22222222-2222-4222-8222-222222222222";
const identity = { provider: "policy-provider", model: "policy-model", api: "policy-api" };
const context = (value: unknown) => value as TranscriptContext["messages"];
const readValue = { content: [{ type: "text", text: nativeReadText }] };
const readInfo = { name: "read", sourceInfo: { source: "builtin", path: "<builtin:read>" }, parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } }, required: ["path"] } };
const editInfo = { name: "edit", sourceInfo: { source: "builtin", path: "<builtin:edit>" }, parameters: { type: "object", properties: { path: { type: "string" }, edits: { type: "array", items: { type: "object", properties: { oldText: { type: "string" }, newText: { type: "string" } }, required: ["oldText", "newText"] } } }, required: ["path", "edits"] } };

describe("native tools finite protocol policy (rootless)", () => {
  it("round-trips canonical native New and current binding names (fixture schema only)", () => {
    for (const [scenario, name] of [["nativeVisualTool", "Launch research workspace"], ["nativeHero", "showcase"], ["nativeDiffReview", "edit diff"]] as const) {
      const parent = realpathSync(mkdtempSync(join(tmpdir(), "native-binding-name-")));
      try {
        const control = ScriptedControl.create(parent);
        const created = control.bind(id, scenario);
        expect(created.name).toBe(name);
        expect(control.binding(id)).toEqual(created);
        const current = control.bind(child, scenario, "current");
        expect(current.name).toBe("Current mock session");
        expect(control.binding(child)).toEqual(current);
      } finally { rmSync(parent, { recursive: true, force: true }); }
    }
  });
  it("records one closed fixture-refusal code without SDK input/model admission (rootless schema only)", () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), "native-refusal-policy-")));
    try {
      const control = ScriptedControl.create(parent); control.bind(id, "nativeVisualTool");
      expect(nativeInputRefusalMarkers).toHaveLength(18);
      expect(new Set(nativeInputRefusalMarkers).size).toBe(18);
      for (const code of nativeInputRefusalMarkers) expect(code.startsWith("native-input-refused-")).toBe(true);
      observeNativeInputRefusal(control, id, "native-input-refused-source");
      expect(control.has(id, 1, "native-input-refused-source")).toBe(true);
      observeNativeInputRefusal(control, id, "native-input-refused-name");
      expect(control.has(id, 1, "native-input-refused-name")).toBe(false);
      expect(control.has(id, 2, "native-input-refused-source")).toBe(false);
      for (const marker of ["input", "request", "context", "done", "sdk-tool-start", "sdk-tool-end"] as const) expect(control.has(id, 1, marker)).toBe(false);
      expect(control.attempts()).toEqual([]); // Actual fixture counters only; no SDK callback/session/history was invoked.
    } finally { rmSync(parent, { recursive: true, force: true }); }
  });
  it("refuses foreign/unknown diagnostic schema and unknown/non-native fixture bindings (rootless only)", () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), "native-refusal-scope-")));
    try {
      const control = ScriptedControl.create(parent); control.bind(id, "nativeTool"); control.bind(child, "routingOlder", "older");
      observeNativeInputRefusal(control, child, "native-input-refused-model");
      expect(control.has(child, 1, "native-input-refused-model")).toBe(false);
      observeNativeInputRefusal(control, id, "native-input-refused-secret" as NativeInputRefusalMarker);
      expect(nativeInputRefusalMarkers.some(code => control.has(id, 1, code))).toBe(false);
      expect(() => control.mark(id, 1, "native-input-refused-secret" as Marker)).toThrow();
      expect(() => observeNativeInputRefusal(control, "33333333-3333-4333-8333-333333333333", "native-input-refused-model")).not.toThrow();
      expect(() => observeNativeInputRefusal(control, "not-a-session", "native-input-refused-model")).not.toThrow();
      expect(control.has(id, 1, "input")).toBe(false); expect(control.attempts()).toEqual([]);
    } finally { rmSync(parent, { recursive: true, force: true }); }
  });
  it("retains the existing one-callback older routing setup policy (not SDK execution proof)", () => {
    expect(inputForRequest("routingOlder", 1)).toBe("Review the mobile composer layout");
    expect(plans.routingOlder.final).toBe("Older routing setup complete.");
    expect(maximumRequests("routingOlder")).toBe(1);
    expect(nativeToolPlans.nativeActivity.input).toBe("progress demo");
    expect(nativeToolPlans.nativeActivity.requests).toBe(2);
  });
  it("closes exactly ten profiles without expanding request bounds", () => {
    expect(Object.keys(nativeToolPlans)).toHaveLength(10);
    for (const [scenario, plan] of Object.entries(nativeToolPlans)) {
      expect(nativeToolScenario(plan.kind)).toBe(scenario); expect(isClosedCommandScenario(scenario)).toBe(true);
      expect(maximumRequests(nativeToolScenario(plan.kind))).toBe(plan.requests);
      for (let request = 1; request <= plan.requests; request++) {
        expect(requestOrdinalForScenario(nativeToolScenario(plan.kind), request)).toBe(request);
        expect(inputForRequest(nativeToolScenario(plan.kind), request)).toBe(nativeToolInput(plan.kind, plan.kind === "visualTool" && request >= 3 ? 2 : 1));
      }
      expect(() => requestOrdinalForScenario(nativeToolScenario(plan.kind), plan.requests + 1)).toThrow();
    }
    expect(Object.values(nativeToolPaths).every(path => path.startsWith("src/native/") && !path.includes(".."))).toBe(true);
  });
  it("joins genuine raw assistant roles to the canonical presentation-only tree role", () => {
    const projected = (content: unknown) => entryRole({ type: "message", message: { role: "assistant", content } });
    expect(projected(nativeToolContent("treeEdit", 1, id))).toBe("toolCall");
    expect(projected(nativeToolContent("tool", 1, id))).toBe("assistant");
    expect(projected(nativeToolContent("treeEdit", 2, id))).toBe("assistant");
    expect(entryRole({ type: "message", message: { role: "toolResult", content: [] } })).toBe("toolResult");
  });
  it("keeps inputs/read files 0600 and admits only exact 0600/0644 native edit outputs", () => {
    const phases = ["before", "after", "either"] as const;
    for (const { kind } of Object.values(nativeToolPlans)) {
      const edit = ["treeEdit", "edit", "flat", "diffReview", "apiShowcase", "hero"].includes(kind);
      for (const phase of phases) {
        expect(nativeToolFileModeAllowed(kind, phase, 0o600)).toBe(true);
        expect(nativeToolFileModeAllowed(kind, phase, 0o644)).toBe(edit && phase !== "before");
        expect(nativeToolFileModeAllowed(kind, phase, 0o100644)).toBe(edit && phase !== "before");
        for (const base of [0o600, 0o644]) for (const unsafeBit of [0o100, 0o010, 0o001, 0o020, 0o002, 0o1000, 0o2000, 0o4000]) expect(nativeToolFileModeAllowed(kind, phase, base | unsafeBit)).toBe(false);
        for (const mode of [0, 0o400, 0o640, 0o604, 0o660, 0o620, 0o602, 0o664, 0o666, 0o755, 0o1600, 0o2600, 0o4600, 0o1644, 0o2644, 0o4644, -1, NaN, 0o600 + 0.5, 2 ** 32 + 0o600]) expect(nativeToolFileModeAllowed(kind, phase, mode)).toBe(false);
      }
    }
  });
  it("permits only the declared raw flat edit or public SDK prepared form", () => {
    const call = nativeToolCalls("flat", 1, id)[0]!;
    expect(assertNativeToolCall("flat", id, call.name, call.id, call.args)).toEqual(call);
    expect(assertNativeToolCall("flat", id, call.name, call.id, { path: call.args.path, edits: [{ oldText: call.args.oldText, newText: call.args.newText }] })).toEqual(call);
    expect(() => assertNativeToolCall("flat", id, call.name, call.id, { ...call.args, path: "/some/file.ts" })).toThrow();
    expect(() => assertNativeToolCall("flat", child, call.name, call.id, call.args)).toThrow();
  });
  it("requires public builtin source/schema and exact active tools", () => {
    expect(() => assertNativeToolLoadout("tool", ["read"], [readInfo, editInfo])).not.toThrow();
    expect(() => assertNativeToolLoadout("hero", ["edit", "read"], [readInfo, editInfo])).not.toThrow();
    expect(() => assertNativeToolLoadout("flat", ["edit"], [editInfo])).not.toThrow();
    expect(() => assertNativeToolLoadout("tool", ["read", "edit"], [readInfo, editInfo])).toThrow();
    expect(() => assertNativeToolLoadout("flat", ["edit"], [{ ...editInfo, sourceInfo: { source: "extension", path: "replacement" } }])).toThrow();
    expect(() => assertNativeToolLoadout("hero", ["read", "edit"], [readInfo, { ...editInfo, parameters: { ...editInfo.parameters, required: ["path"] } }])).toThrow();
  });
  it("rejects continuation without exact prior assistant/result/user linkage", () => {
    const call = nativeToolCalls("tool", 1, id)[0]!;
    const rows = [{ role: "user", content: nativeToolInput("tool") }, { role: "assistant", ...identity, stopReason: "toolUse", content: nativeToolContent("tool", 1, id) }, { role: "toolResult", toolCallId: call.id, toolName: "read", isError: false, ...readValue }];
    expect(() => assertNativeToolContext(context(rows), "tool", 2, id, identity)).not.toThrow();
    expect(() => assertNativeToolContext(context(rows.slice(0, 2)), "tool", 2, id, identity)).toThrow();
    expect(() => assertNativeToolContext(context([...rows, rows[0]]), "tool", 2, id, identity)).toThrow();
    expect(() => assertNativeToolContext(context(rows), "tool", 2, child, identity)).toThrow();
    expect(() => assertNativeToolContext(context(rows), "tool", 2, id, { ...identity, model: "foreign" })).toThrow();
    expect(() => assertNativeToolContext(context(rows.map((row, index) => index === 2 ? { ...row, isError: true } : row)), "tool", 2, id, identity)).toThrow();
  });
  it("keeps API transport finite/undelayed while hero continues naturally", () => {
    const calls = nativeToolCalls("apiShowcase", 1, id);
    expect(calls.map(call => call.id)).toEqual(["call-showcase-read", "call-showcase-edit"]);
    expect(calls.map(call => nativeToolDelay("apiShowcase", call))).toEqual([0, 0]);
    expect(nativeToolCalls("apiShowcase", 2, id)).toEqual([]);
    expect([1, 2, 3].map(request => nativeToolCalls("hero", request, id).map(call => call.name))).toEqual([["read"], ["edit"], []]);
    for (const text of [nativeCssBefore, nativeCssAfter, ""]) expect(() => assertNativeToolResult("apiShowcase", calls[0]!, { content: [{ type: "text", text }] })).not.toThrow();
    expect(() => assertNativeToolResult("hero", nativeToolCalls("hero", 1, id)[0]!, { content: [{ type: "text", text: nativeCssAfter }] })).toThrow();
    expect(nativeToolDelay("activity", nativeToolCalls("activity", 1, id)[0]!)).toBe(15_000);
    expect(nativeToolDelay("visualTool", nativeToolCalls("visualTool", 3, id)[0]!)).toBe(15_000);
    expect(nativeToolDelay("pending", nativeToolCalls("pending", 1, id)[0]!)).toBe(3000);
  });
  it("paces final callbacks once before text and retains tool-call text pacing", () => {
    for (const kind of ["tool", "pending", "activity", "visualTool"] as const) {
      const finalRequest = nativeToolPlans[nativeToolScenario(kind)].requests;
      const finalCalls = nativeToolCalls(kind, finalRequest, id);
      expect(finalCalls).toEqual([]);
      expect(nativeToolContent(kind, finalRequest, id)).toHaveLength(1);
      const final = nativeToolPacing(kind, finalCalls.length > 0);
      expect(final).toEqual({ beforeContent: 80, afterText: 0 });
      expect(final.beforeContent + final.afterText).toBe(80);
      const toolCalls = nativeToolCalls(kind, 1, id);
      expect(toolCalls).toHaveLength(1);
      expect(nativeToolPacing(kind, toolCalls.length > 0)).toEqual({ beforeContent: 0, afterText: 80 });
    }
  });
  it("keeps every unpaced native profile free of artificial transport waits", () => {
    for (const kind of ["hero", "apiShowcase", "edit", "flat", "treeEdit", "diffReview"] as const) {
      expect(nativeToolPacing(kind, false)).toEqual({ beforeContent: 0, afterText: 0 });
      expect(nativeToolPacing(kind, true)).toEqual({ beforeContent: 0, afterText: 0 });
    }
  });
  it("ROOTLESS API empty-read schema preserves bytes and still requires exact context/source/result linkage", () => {
    const calls = nativeToolCalls("apiShowcase", 1, id); const read = calls[0]!; const edit = calls[1]!;
    const empty = { content: [{ type: "text", text: "" }] };
    // Shape-only edit policy data; not an executed SDK result or postimage certificate.
    const edited = { content: [{ type: "text", text: `Successfully replaced 1 block(s) in ${nativeToolPaths.showcase}.` }], details: { diff: "schema-only nonempty diff", firstChangedLine: 2 } };
    const rows = [
      { role: "user", content: nativeToolInput("apiShowcase") },
      { role: "assistant", ...identity, stopReason: "toolUse", content: nativeToolContent("apiShowcase", 1, id) },
      { role: "toolResult", toolCallId: read.id, toolName: "read", isError: false, ...empty },
      { role: "toolResult", toolCallId: edit.id, toolName: "edit", isError: false, ...edited },
    ];
    expect(() => assertNativeToolContext(context(rows), "apiShowcase", 2, id, identity)).not.toThrow();
    expect(empty.content[0]?.text).toBe("");
    for (const bad of [
      rows.slice(0, 3), [...rows, rows[0]],
      rows.map((row, index) => index === 2 ? { ...row, isError: true } : row),
      rows.map((row, index) => index === 2 ? { ...row, toolCallId: "foreign" } : row),
      rows.map((row, index) => index === 2 ? { ...row, toolName: "edit" } : row),
      rows.map((row, index) => index === 3 ? { ...row, ...empty } : row),
    ]) expect(() => assertNativeToolContext(context(bad), "apiShowcase", 2, id, identity)).toThrow();
    expect(() => assertNativeToolContext(context(rows), "apiShowcase", 2, id, { ...identity, provider: "foreign" })).toThrow();
    expect(() => assertNativeToolCall("apiShowcase", id, "read", "foreign", read.args)).toThrow();
    expect(() => assertNativeToolCall("apiShowcase", id, "read", read.id, { path: "foreign.css" })).toThrow();
    expect(() => assertNativeToolLoadout("apiShowcase", ["read", "edit"], [{ ...readInfo, sourceInfo: { source: "extension", path: "replacement" } }, editInfo])).toThrow();
    for (const malformed of [{ content: [] }, { content: [{ type: "text" }] }, { content: [{ type: "image", text: "" }] }, { content: [{ type: "text", text: "" }, { type: "text", text: "" }] }]) expect(() => assertNativeToolResult("apiShowcase", read, malformed)).toThrow();
    for (const text of [" ", nativeCssBefore.slice(1), nativeCssAfter.slice(0, -1), "Opening file…"]) expect(() => assertNativeToolResult("apiShowcase", read, { content: [{ type: "text", text }] })).toThrow();
    expect(() => assertNativeToolResult("apiShowcase", edit, empty)).toThrow();
    expect(() => assertNativeToolResult("apiShowcase", edit, { ...edited, details: { diff: "", firstChangedLine: 0 } })).toThrow();
    for (const kind of ["tool", "pending", "activity", "hero", "visualTool"] as const) expect(() => assertNativeToolResult(kind, nativeToolCalls(kind, 1, id)[0]!, empty)).toThrow();
  });
  it("does not accept old mock partial/read/diff text as native completion", () => {
    const read = nativeToolCalls("tool", 1, id)[0]!; const edit = nativeToolCalls("edit", 1, id)[0]!;
    expect(() => assertNativeToolResult("tool", read, { content: [{ type: "text", text: "Opening /some/file…" }] })).toThrow();
    expect(() => assertNativeToolResult("edit", edit, { content: [{ type: "text", text: "Successfully replaced 1 block(s) in /some/file.ts." }], details: { diff: "policy input", firstChangedLine: 41 } })).toThrow();
    expect(() => assertNativeToolResult("edit", edit, { content: [{ type: "text", text: `Successfully replaced 1 block(s) in ${nativeToolPaths.edit}.` }], details: { diff: "", firstChangedLine: 0 } })).toThrow();
  });
  it("admits New only from actual-startup shape and exact root lineage", () => {
    const plan: NativeNewPlan = { version: 1, nonce: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", scenario: "nativeHero", rootId: id, cwd: "/policy/workspace", sessionRoot: "/policy/agent/sessions" };
    const root: SessionDefaultsStartup = { version: 1, nonce: plan.nonce, sessionId: id, reason: "startup", previousSessionFile: null, cwd: plan.cwd, sessionFile: `${plan.sessionRoot}/root.jsonl`, observedName: null, extensionPath: "/policy/provider.ts", ...identity };
    const created: SessionDefaultsStartup = { ...root, sessionId: child, reason: "new", previousSessionFile: root.sessionFile, sessionFile: `${plan.sessionRoot}/new.jsonl` };
    expect(() => assertNativeNew(plan, root, created)).not.toThrow();
    expect(() => assertNativeNew(plan, root, { ...created, previousSessionFile: "/foreign.jsonl" })).toThrow();
    expect(() => assertNativeNew(plan, root, { ...created, observedName: "invented" })).toThrow();
    expect(() => assertNativeNew(plan, root, { ...created, api: "foreign" })).toThrow();
    expect(() => assertNativeNew({ ...plan, scenario: "nativeTool" }, root, created)).toThrow();
    expect(Object.values(nativeToolPlans).filter(plan => nativeToolNeedsNew(plan.kind))).toHaveLength(3);
  });
});

// Rootless workflow-order tests invoke the actual drain method but deliberately
// stop at preflight: these stubs are NOT SDK sessions, histories or proof receipts.
describe("native visual completion ownership order", () => {
  function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }
  function collector(kind: typeof nativeToolPlans[keyof typeof nativeToolPlans]["kind"]) {
    const root = { sessionId: id } as Parameters<ScriptedProviderHostApp["nativeToolDrain"]>[0];
    const order: string[] = [];
    const idle = deferred<Record<string, unknown>>(); const marker = deferred<void>();
    const idleStarted = deferred<void>(); const markerStarted = deferred<void>();
    const checkpoint = new Error("intentional stop before private/native proof");
    const control = { waitMarker: vi.fn(async () => { order.push("marker"); markerStarted.resolve(undefined); await marker.promise; }) };
    const host = {
      nativeToolPreparation: { root, kind, joined: id }, rootMatches: () => true,
      nativeToolCurrent: () => root, control,
      idle: vi.fn(async () => { order.push("idle"); idleStarted.resolve(undefined); return idle.promise; }),
      preflight: vi.fn(async () => { order.push("preflight"); throw checkpoint; }),
    };
    const run = () => ScriptedProviderHostApp.prototype.nativeToolDrain.call(host as unknown as ScriptedProviderHostApp, root);
    return { root, order, idle, marker, idleStarted, markerStarted, host, control, checkpoint, run };
  }
  it("awaits the actual visualTool SDK-ended4 marker before strict idle and proof preflight", async () => {
    const h = collector("visualTool"); const result = h.run().catch(error => error);
    expect(h.order).toEqual(["marker"]); expect(h.host.idle).not.toHaveBeenCalled();
    expect(h.control.waitMarker).toHaveBeenCalledExactlyOnceWith(id, 4, "native-sdk-ended");
    h.marker.resolve(undefined); await h.idleStarted.promise;
    expect(h.order).toEqual(["marker", "idle"]);
    expect(h.host.idle).toHaveBeenCalledExactlyOnceWith(id, true);
    expect(h.host.preflight).not.toHaveBeenCalled();
    h.idle.resolve({});
    expect(await result).toBe(h.checkpoint);
    expect(h.order).toEqual(["marker", "idle", "preflight"]);
    expect(h.host.preflight).toHaveBeenCalledExactlyOnceWith(h.root);
  });
  it("propagates visualTool SDK-ended marker refusal without entering idle/proof phases", async () => {
    const h = collector("visualTool"); const failure = new Error("SDK completion marker failed");
    const result = h.run().catch(error => error); h.marker.reject(failure);
    expect(await result).toBe(failure);
    expect(h.order).toEqual(["marker"]); expect(h.host.idle).not.toHaveBeenCalled();
    expect(h.control.waitMarker).toHaveBeenCalledExactlyOnceWith(id, 4, "native-sdk-ended");
    expect(h.host.preflight).not.toHaveBeenCalled();
  });
  it("preserves strict idle refusal after SDK-ended instead of treating the marker as idle/proof", async () => {
    const h = collector("visualTool"); const failure = new Error("idle settlement failed");
    const result = h.run().catch(error => error); h.marker.resolve(undefined); await h.idleStarted.promise;
    h.idle.reject(failure); expect(await result).toBe(failure);
    expect(h.order).toEqual(["marker", "idle"]); expect(h.host.preflight).not.toHaveBeenCalled();
    expect(h.control.waitMarker).toHaveBeenCalledExactlyOnceWith(id, 4, "native-sdk-ended");
    expect(h.host.idle).toHaveBeenCalledExactlyOnceWith(id, true);
  });
  it.each(Object.values(nativeToolPlans).filter(plan => plan.kind !== "visualTool"))(
    "preserves the existing $kind collection order and callback ordinal", async plan => {
      const h = collector(plan.kind); const result = h.run().catch(error => error);
      expect(h.order).toEqual(plan.kind === "activity" ? ["idle"] : ["marker"]);
      if (plan.kind !== "activity") h.marker.resolve(undefined);
      await h.idleStarted.promise;
      expect(h.host.idle).toHaveBeenCalledExactlyOnceWith(id, true);
      if (plan.kind === "activity") expect(h.control.waitMarker).not.toHaveBeenCalled();
      else expect(h.control.waitMarker).toHaveBeenCalledExactlyOnceWith(id, plan.requests, "done");
      h.idle.resolve({}); expect(await result).toBe(h.checkpoint);
      expect(h.order).toEqual(plan.kind === "activity" ? ["idle", "preflight"] : ["marker", "idle", "preflight"]);
    },
  );
});

// Pure metadata policy only; not evidence of actual SDK registration or persistence.
describe("scoped native visual model presentation", () => {
  it("selects original Mock Model/reasoning/medium only for Hero and Diff Review", () => {
    for (const kind of ["hero", "diffReview"] as const) {
      const presentation = scriptedProviderPresentation(kind);
      expect(presentation).toEqual({ modelName: "Mock Model", reasoning: true, thinkingLevel: "medium", thinkingLevelMap: { minimal: null } });
      expect(Object.isFrozen(presentation.thinkingLevelMap)).toBe(true);
      const config = scriptedProviderMetadataConfig(kind);
      expect(config.api).toBe(API);
      expect(config.models[0]!.id).toBe(MODEL);
      expect(config.models[0]!.name).toBe("Mock Model");
      expect(config.models[0]!.reasoning).toBe(true);
      const model = config.models[0]!;
      expect(model.thinkingLevelMap).toEqual({ minimal: null });
      // Public pure metadata semantics, NOT an actual SDK catalog/session/DOM receipt.
      expect(getSupportedThinkingLevels({ ...model, provider: PROVIDER, api: config.api, baseUrl: config.baseUrl }))
        .toEqual(["off", "low", "medium", "high"]);
      const independent = scriptedProviderMetadataConfig(kind);
      expect(model.thinkingLevelMap).not.toBe(presentation.thinkingLevelMap);
      expect(model.thinkingLevelMap).not.toBe(independent.models[0]!.thinkingLevelMap);
      if (!model.thinkingLevelMap) throw new Error("Configured visual capability map missing");
      model.thinkingLevelMap.low = null; // SDK values stay mutable; only this local policy copy changes.
      expect(independent.models[0]!.thinkingLevelMap).toEqual({ minimal: null });
      expect(scriptedProviderMetadataConfig(kind).models[0]!.thinkingLevelMap).toEqual({ minimal: null });
      expect(scriptedProviderPresentation(kind).thinkingLevelMap).toEqual({ minimal: null });
    }
  });
  it("keeps every other native kind and the default models file unchanged", () => {
    const defaults = scriptedProviderMetadataConfig();
    expect(scriptedProviderPresentation()).toEqual({ modelName: "Finite synthetic fixture", reasoning: false, thinkingLevel: "off" });
    expect(defaults).toStrictEqual({
      name: syntheticProviderMetadata.name, api: syntheticProviderMetadata.api,
      baseUrl: syntheticProviderMetadata.baseUrl, apiKey: syntheticProviderMetadata.apiKey,
      models: [{ ...syntheticProviderMetadata.model, input: [...syntheticProviderMetadata.model.input], cost: { ...syntheticProviderMetadata.model.cost } }],
    });
    expect(defaults.models[0]).not.toHaveProperty("thinkingLevelMap");
    expect(scriptedProviderPresentation()).not.toHaveProperty("thinkingLevelMap");
    for (const { kind } of Object.values(nativeToolPlans)) {
      if (kind === "hero" || kind === "diffReview") continue;
      expect(scriptedProviderMetadataConfig(kind)).toEqual(defaults);
      expect(scriptedProviderPresentation(kind)).toEqual(scriptedProviderPresentation());
      expect(scriptedProviderMetadataConfig(kind).models[0]).not.toHaveProperty("thinkingLevelMap");
      expect(scriptedProviderPresentation(kind)).not.toHaveProperty("thinkingLevelMap");
    }
    expect(scriptedModelsConfig()).toEqual({ providers: { [PROVIDER]: defaults } });
  });
  it("retains actual finite identity/nonpresentation fields and fresh mutable config values", () => {
    const before = JSON.stringify(syntheticProviderMetadata);
    const defaults = scriptedProviderMetadataConfig();
    const visual = scriptedProviderMetadataConfig("hero");
    // Explicit allowed visual differences: display name, reasoning flag, and supported-level map ONLY.
    const { thinkingLevelMap, ...visualIdentity } = visual.models[0]!;
    expect(thinkingLevelMap).toEqual({ minimal: null });
    expect({ ...visualIdentity, name: defaults.models[0]!.name, reasoning: defaults.models[0]!.reasoning }).toEqual(defaults.models[0]);
    expect({ ...visual, models: defaults.models }).toEqual(defaults);
    visual.models[0]!.cost.input = 7;
    visual.models[0]!.input.push("image");
    expect(scriptedProviderMetadataConfig("hero").models[0]!.cost.input).toBe(0);
    expect(scriptedProviderMetadataConfig("hero").models[0]!.input).toEqual(["text"]);
    expect(JSON.stringify(syntheticProviderMetadata)).toBe(before);
  });
});

// Registered-hook collaborator tests ONLY: synthetic policy inputs, no SDK session/factory/history or role roots.
describe("visual metadata registered-hook scope", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  function harness(scenario: "plain" | "nativeVisualTool" | "nativeHero" | "nativeDiffReview" = "plain") {
    vi.spyOn(websiteRuntimePolicy, "websiteStoryBootstrap").mockReturnValue(false);
    vi.spyOn(githubRuntimePolicy, "githubReferenceBootstrap").mockReturnValue(false);
    const nativeLookup = vi.spyOn(nativeToolsPolicy, "nativeToolNewRegistry").mockImplementation(() => { throw new Error("Unexpected extra native-plan lookup"); });
    const binding = { version: 1, nonce: "policy-only", sessionId: id, scenario, name: scenario === "plain" ? "Fixture plain" : scenario === "nativeHero" ? "showcase" : scenario === "nativeDiffReview" ? "edit diff" : "Launch research workspace" };
    const owner = {
      root: "/policy-only/role/bindings", binding: vi.fn(() => binding), has: vi.fn(() => true), mark: vi.fn(),
      recordStartupCommands: vi.fn(), loaded: vi.fn(), recordSessionDefaultsStartup: vi.fn(), recommendedAddonsBootstrap: vi.fn(() => undefined),
    };
    type CapturedHandler = (event: unknown, ctx: ExtensionContext) => unknown;
    const handlers = new Map<string, CapturedHandler>();
    const baseModel = { ...syntheticProviderMetadata.model, input: [...syntheticProviderMetadata.model.input], cost: { ...syntheticProviderMetadata.model.cost }, provider: PROVIDER, api: API, baseUrl: syntheticProviderMetadata.baseUrl };
    let latest: { modelName: string; reasoning: boolean } = { modelName: baseModel.name, reasoning: baseModel.reasoning };
    const find = vi.fn<ExtensionContext["modelRegistry"]["find"]>(() => ({ ...baseModel, name: latest.modelName, reasoning: latest.reasoning }));
    let thinking: ReturnType<NonNullable<ScriptedRegistrationAPI["getThinkingLevel"]>> = "off";
    const registerProvider = vi.fn<ScriptedRegistrationAPI["registerProvider"]>((_name, config) => {
      // Capture the REAL helper's config argument; registry is an inert collaborator, not SDK evidence.
      const model = config.models?.[0];
      if (!model || typeof model.name !== "string" || typeof model.reasoning !== "boolean") throw new Error("Policy registration missing model presentation");
      latest = { modelName: model.name, reasoning: model.reasoning };
    });
    // Preserve the SDK generic method at the API boundary; record the common structural field only.
    const registerTool = vi.fn<(tool: { readonly name: string }) => void>();
    const registerToolFacade: ScriptedRegistrationAPI["registerTool"] = tool => { registerTool(tool); };
    const setThinkingLevel = vi.fn<NonNullable<ScriptedRegistrationAPI["setThinkingLevel"]>>(value => { thinking = value; });
    const getThinkingLevel = vi.fn<NonNullable<ScriptedRegistrationAPI["getThinkingLevel"]>>(() => thinking);
    const api: ScriptedRegistrationAPI = {
      registerProvider, registerTool: registerToolFacade, on(event, handler) { handlers.set(event, handler as unknown as CapturedHandler); return () => undefined; },
      setActiveTools: vi.fn(), getActiveTools: () => ["fixture_echo", "fixture_fail"], getSessionName: () => binding.name,
      getCommands: () => [], setThinkingLevel, getThinkingLevel,
    };
    const ctx = { cwd: "/policy-only/role/workspace", model: baseModel, modelRegistry: { find },
      sessionManager: { getSessionId: () => id, getCwd: () => "/policy-only/role/workspace", getSessionFile: () => "/policy-only/role/agent/sessions/policy.jsonl" },
    } as unknown as ExtensionContext;
    registerScriptedProvider(api, owner as unknown as ScriptedControl);
    const invoke = (event: "session_start" | "before_agent_start") => {
      const handler = handlers.get(event); if (!handler) throw new Error("Actual registered handler missing");
      return handler({ type: event, reason: "startup", prompt: "policy input" }, ctx);
    };
    return { owner, api, ctx, handlers, invoke, nativeLookup, find, registerProvider, registerTool, setThinkingLevel, getThinkingLevel };
  }
  it("keeps actual default startup and default/Tool before-agent hooks free of extra lookup or thinking changes", async () => {
    for (const scenario of ["plain", "nativeVisualTool"] as const) {
      const h = harness(scenario);
      h.invoke("session_start");
      await h.invoke("before_agent_start"); // the registered before-agent handler is genuinely async
      expect(h.nativeLookup).not.toHaveBeenCalled(); expect(h.find).not.toHaveBeenCalled();
      expect(h.setThinkingLevel).not.toHaveBeenCalled(); expect(h.getThinkingLevel).not.toHaveBeenCalled();
      expect(h.registerProvider).toHaveBeenCalledOnce(); expect(h.registerTool).toHaveBeenCalledTimes(2);
      expect(h.handlers.size).toBe(8); expect(h.owner.recordSessionDefaultsStartup).toHaveBeenCalledOnce();
      vi.restoreAllMocks();
    }
  });
  it.each(["nativeHero", "nativeDiffReview"] as const)("uses public registration/catalog/thinking only after admitted %s input", async scenario => {
    const h = harness(scenario);
    h.invoke("session_start");
    expect(h.registerProvider).toHaveBeenCalledOnce(); expect(h.setThinkingLevel).not.toHaveBeenCalled();
    await h.invoke("before_agent_start");
    expect(h.nativeLookup).not.toHaveBeenCalled(); expect(h.owner.has).toHaveBeenCalledWith(id, 1, "input");
    expect(h.registerProvider).toHaveBeenCalledTimes(2); expect(h.registerTool).toHaveBeenCalledTimes(2); expect(h.handlers.size).toBe(8);
    expect(h.find).toHaveBeenCalledExactlyOnceWith(PROVIDER, MODEL);
    expect(h.setThinkingLevel).toHaveBeenCalledExactlyOnceWith("medium"); expect(h.getThinkingLevel).toHaveBeenCalledOnce();
    expect(h.registerProvider.mock.invocationCallOrder[1]!).toBeLessThan(h.find.mock.invocationCallOrder[0]!);
    expect(h.find.mock.invocationCallOrder[0]!).toBeLessThan(h.setThinkingLevel.mock.invocationCallOrder[0]!);
    expect(h.setThinkingLevel.mock.invocationCallOrder[0]!).toBeLessThan(h.getThinkingLevel.mock.invocationCallOrder[0]!);
    expect(h.registerProvider.mock.calls[0]![1].streamSimple).toBe(h.registerProvider.mock.calls[1]![1].streamSimple);
  });
  it("refuses foreign CWD before scoped public mutation", async () => {
    const h = harness("nativeHero"); h.ctx.cwd = "/foreign";
    await expect(h.invoke("before_agent_start")).rejects.toThrow("actual input owner refused");
    expect(h.registerProvider).toHaveBeenCalledOnce(); expect(h.find).not.toHaveBeenCalled(); expect(h.setThinkingLevel).not.toHaveBeenCalled();
  });
  it("does not pretend a rejected public registry profile succeeded", async () => {
    const h = harness("nativeHero"); h.find.mockReturnValue({ ...h.ctx.model!, name: "wrong", reasoning: false });
    await expect(h.invoke("before_agent_start")).rejects.toThrow("model registration refused");
    expect(h.setThinkingLevel).not.toHaveBeenCalled();
  });
  it("does not pretend the public thinking setter avoided clamping", async () => {
    const h = harness("nativeHero"); h.getThinkingLevel.mockReturnValue("off");
    await expect(h.invoke("before_agent_start")).rejects.toThrow("thinking level refused");
    expect(h.setThinkingLevel).toHaveBeenCalledExactlyOnceWith("medium");
  });
});
