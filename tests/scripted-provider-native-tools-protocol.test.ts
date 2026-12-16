import type { TranscriptContext } from "@earendil-works/pi-ai";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { observeNativeInputRefusal } from "./fixtures/scripted-model-provider.js";
import {
  ScriptedControl,
  inputForRequest,
  maximumRequests,
  nativeInputRefusalMarkers,
  plans,
  type Marker,
  type NativeInputRefusalMarker,
} from "./fixtures/scriptedProviderControl.js";
import {
  assertNativeToolContext,
  assertNativeToolLoadout,
  assertNativeToolResult,
  nativeReadText,
  nativeToolCalls,
  nativeToolContent,
  nativeToolInput,
  nativeToolPaths,
  nativeToolPlans,
  nativeToolScenario,
} from "./fixtures/scriptedProviderNativeTools.js";

// Pure protocol-policy inputs, not SDK executions, histories, results, or provenance evidence.
const id = "11111111-1111-4111-8111-111111111111";
const child = "22222222-2222-4222-8222-222222222222";
const identity = { provider: "policy-provider", model: "policy-model", api: "policy-api" };
const context = (value: unknown) => value as TranscriptContext["messages"];
const readValue = { content: [{ type: "text", text: nativeReadText }] };
const readInfo = {
  name: "read",
  sourceInfo: { source: "builtin", path: "builtin:read" },
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } },
    required: ["path"],
  },
};
const editInfo = {
  name: "edit",
  sourceInfo: { source: "builtin", path: "builtin:edit" },
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      edits: {
        type: "array",
        items: {
          type: "object",
          properties: { oldText: { type: "string" }, newText: { type: "string" } },
          required: ["oldText", "newText"],
        },
      },
    },
    required: ["path", "edits"],
  },
};

describe("native tools finite protocol policy (rootless)", () => {
  it("closes the four retained native profiles and their callback bounds", () => {
    expect(Object.keys(nativeToolPlans)).toEqual([
      "nativeTool",
      "nativePending",
      "nativeEdit",
      "nativeApiShowcase",
    ]);
    for (const [scenario, plan] of Object.entries(nativeToolPlans)) {
      expect(nativeToolScenario(plan.kind)).toBe(scenario);
      expect(maximumRequests(nativeToolScenario(plan.kind))).toBe(plan.requests);
      expect(inputForRequest(nativeToolScenario(plan.kind), 1)).toBe(nativeToolInput(plan.kind));
      expect(() => nativeToolCalls(plan.kind, plan.requests + 1, id)).toThrow();
    }
  });
  it("requires public builtin source/schema and the exact active tools", () => {
    expect(() => assertNativeToolLoadout("tool", ["read"], [readInfo, editInfo])).not.toThrow();
    expect(() => assertNativeToolLoadout("edit", ["edit"], [editInfo])).not.toThrow();
    expect(() =>
      assertNativeToolLoadout("apiShowcase", ["edit", "read"], [readInfo, editInfo]),
    ).not.toThrow();
    expect(() => assertNativeToolLoadout("tool", ["read", "edit"], [readInfo, editInfo])).toThrow();
    expect(() =>
      assertNativeToolLoadout(
        "edit",
        ["edit"],
        [{ ...editInfo, sourceInfo: { source: "extension", path: "replacement" } }],
      ),
    ).toThrow();
    expect(() =>
      assertNativeToolLoadout(
        "apiShowcase",
        ["read", "edit"],
        [readInfo, { ...editInfo, parameters: { ...editInfo.parameters, required: ["path"] } }],
      ),
    ).toThrow();
  });
  it("refuses foreign/unknown diagnostic schema and unknown/non-native fixture bindings (rootless only)", () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), "native-refusal-scope-")));
    try {
      const control = ScriptedControl.create(parent);
      control.bind(id, "nativeTool");
      control.bind(child, "routingOlder", "older");
      observeNativeInputRefusal(control, child, "native-input-refused-model");
      expect(control.has(child, 1, "native-input-refused-model")).toBe(false);
      observeNativeInputRefusal(
        control,
        id,
        "native-input-refused-secret" as NativeInputRefusalMarker,
      );
      expect(nativeInputRefusalMarkers.some((code) => control.has(id, 1, code))).toBe(false);
      expect(() => control.mark(id, 1, "native-input-refused-secret" as Marker)).toThrow();
      expect(() =>
        observeNativeInputRefusal(
          control,
          "33333333-3333-4333-8333-333333333333",
          "native-input-refused-model",
        ),
      ).not.toThrow();
      expect(() =>
        observeNativeInputRefusal(control, "not-a-session", "native-input-refused-model"),
      ).not.toThrow();
      expect(control.has(id, 1, "input")).toBe(false);
      expect(control.attempts()).toEqual([]);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
  it("retains the existing one-callback older routing setup policy (not SDK execution proof)", () => {
    expect(inputForRequest("routingOlder", 1)).toBe("Review the mobile composer layout");
    expect(plans.routingOlder.final).toBe("Older routing setup complete.");
    expect(maximumRequests("routingOlder")).toBe(1);
  });
  it("rejects continuation without exact prior assistant/result/user linkage", () => {
    const call = nativeToolCalls("tool", 1, id)[0]!;
    const rows = [
      { role: "user", content: nativeToolInput("tool") },
      {
        role: "assistant",
        ...identity,
        stopReason: "toolUse",
        content: nativeToolContent("tool", 1, id),
      },
      { role: "toolResult", toolCallId: call.id, toolName: "read", isError: false, ...readValue },
    ];
    expect(() => assertNativeToolContext(context(rows), "tool", 2, id, identity)).not.toThrow();
    expect(() =>
      assertNativeToolContext(context(rows.slice(0, 2)), "tool", 2, id, identity),
    ).toThrow();
    expect(() =>
      assertNativeToolContext(context([...rows, rows[0]]), "tool", 2, id, identity),
    ).toThrow();
    expect(() => assertNativeToolContext(context(rows), "tool", 2, child, identity)).toThrow();
    expect(() =>
      assertNativeToolContext(context(rows), "tool", 2, id, { ...identity, model: "foreign" }),
    ).toThrow();
    expect(() =>
      assertNativeToolContext(
        context(rows.map((row, index) => (index === 2 ? { ...row, isError: true } : row))),
        "tool",
        2,
        id,
        identity,
      ),
    ).toThrow();
  });
  it("does not accept old mock partial/read/diff text as native completion", () => {
    const read = nativeToolCalls("tool", 1, id)[0]!;
    const edit = nativeToolCalls("edit", 1, id)[0]!;
    expect(() =>
      assertNativeToolResult("tool", read, {
        content: [{ type: "text", text: "Opening /some/file…" }],
      }),
    ).toThrow();
    expect(() =>
      assertNativeToolResult("edit", edit, {
        content: [{ type: "text", text: "Successfully replaced 1 block(s) in /some/file.ts." }],
        details: { diff: "policy input", firstChangedLine: 41 },
      }),
    ).toThrow();
    expect(() =>
      assertNativeToolResult("edit", edit, {
        content: [
          { type: "text", text: `Successfully replaced 1 block(s) in ${nativeToolPaths.edit}.` },
        ],
        details: { diff: "", firstChangedLine: 0 },
      }),
    ).toThrow();
  });
});
