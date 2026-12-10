import { describe, it, expect, vi } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { ScriptedProviderHostApp } from "./fixtures/scriptedProviderHostApp.js";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { observeNativeInputRefusal } from "./fixtures/scripted-model-provider.js";
import { ScriptedControl, nativeInputRefusalMarkers, type Marker, type NativeInputRefusalMarker, plans, isClosedCommandScenario, inputForRequest, maximumRequests, requestOrdinalForScenario } from "./fixtures/scriptedProviderControl.js";
import { nativeToolPlans, nativeToolPaths, nativeToolScenario, nativeToolInput, nativeToolCalls, nativeToolContent, nativeToolDelay, nativeToolNeedsNew, nativeToolFileModeAllowed, assertNativeToolCall, assertNativeToolLoadout, assertNativeToolContext, assertNativeToolResult, assertNativeNew, nativeReadText, nativeCssBefore, nativeCssAfter, type NativeNewPlan } from "./fixtures/scriptedProviderNativeTools.js";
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
