import type { TranscriptContext } from "@earendil-works/pi-ai";
import { describe,expect,it } from "vitest";
import { API,MODEL,PROVIDER,inputForRequest,maximumRequests } from "./fixtures/scriptedProviderControl.js";
import {
assertEmptyPublicCommands,
assertNextFourContext,
assertNextFourInput,
assertNextFourResourceClosure,
assertNextFourSignal,
assertNextFourStartupCommands,
isNextFourScenario,
nextFourPlans,
nextFourText,
nextFourWebCommands,
type NextFourScenario
} from "./fixtures/scriptedProviderNextFour.js";

// ROOTLESS finite validators, NOT a session/agent emulator, native tool run or command invocation.
const id = "33333333-3333-4333-8333-333333333333";
const identity = { provider: PROVIDER, model: MODEL, api: API };
const scenarios = Object.keys(nextFourPlans) as NextFourScenario[];
const user = (scenario: NextFourScenario) => ({ role: "user", content: [{ type: "text", text: nextFourPlans[scenario].wireInput }], timestamp: 1 });
const context = (messages: unknown[]) => messages as TranscriptContext["messages"];
const paths = { provider: "/fixture/scripted-model-provider.ts", bundled: "/fixture/.pi/extensions/auto-session-name.ts" };
function closedResources(includeBundled = true) {
  const extension = (provider: boolean) => ({ path: provider ? paths.provider : paths.bundled, resolvedPath: provider ? paths.provider : paths.bundled,
    sourceInfo: { path: provider ? paths.provider : paths.bundled, source: provider ? "local" : "cli", scope: provider ? "user" : "temporary", origin: "top-level" },
    contributions: { tools: provider ? 2 : 0, commands: 0, handlers: provider ? 8 : 1, renderers: 0, flags: 0, shortcuts: 0 } });
  return { extensions: [extension(true), ...(includeBundled ? [extension(false)] : [])], skills: [], diagnostics: [] };
}
function closedCommands() {
  return { ok: true, commands: nextFourWebCommands.map(command => ({ ...command, source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } })) };
}

describe("next-four finite transport/input contracts ROOTLESS", () => {
  it.each(scenarios)("%s admits only its exact wire literal and finite callback bound", scenario => {
    const plan = nextFourPlans[scenario];
    expect(Object.isFrozen(plan)).toBe(true);
    expect(isNextFourScenario(scenario)).toBe(true);
    expect(() => assertNextFourInput(scenario, plan.wireInput)).not.toThrow();
    expect(() => assertNextFourInput(scenario, ` ${plan.wireInput}`)).toThrow();
    expect(() => assertNextFourInput(scenario, `${plan.wireInput}\t`)).toThrow();
    expect(maximumRequests(scenario)).toBe(plan.requests);
    for (let request = 1; request <= plan.requests; request++) expect(inputForRequest(scenario, request)).toBe(plan.wireInput);
    for (const request of [0, 3, NaN, 1.5]) expect(() => nextFourText(scenario, request)).toThrow();
    if (plan.requests === 1) expect(() => inputForRequest(scenario, 2)).toThrow();
  });
  it("keeps leading UI bytes distinct from normalized wire literals without trim aliases", () => {
    expect(nextFourPlans.whitespaceReload.uiInput).toBe(" /reload");
    expect(nextFourPlans.whitespaceReload.wireInput).toBe("/reload");
    expect(nextFourPlans.whitespaceShell.uiInput).toBe(" !echo hi");
    expect(nextFourPlans.whitespaceShell.wireInput).toBe("!echo hi");
    for (const scenario of ["whitespaceReload", "whitespaceShell"] as const) expect(() => assertNextFourInput(scenario, nextFourPlans[scenario].uiInput)).toThrow();
    expect(isNextFourScenario("__proto__")).toBe(false);
    expect(isNextFourScenario("fixture:plain")).toBe(false);
  });
  it.each(scenarios)("%s requires exactly the unseeded first user and no images/extra context", scenario => {
    expect(() => assertNextFourContext(context([user(scenario)]), scenario, 1, id, identity)).not.toThrow();
    for (const messages of [[], [user(scenario), user(scenario)], [{ ...user(scenario), content: [{ type: "text", text: "different" }] }],
      [{ ...user(scenario), content: [...user(scenario).content, { type: "image", data: "invalid", mimeType: "image/png" }] }]]) {
      expect(() => assertNextFourContext(context(messages), scenario, 1, id, identity)).toThrow();
    }
  });
  it("uses only an exposed native optional signal; aborted signals fail without a fake tool-call signal", () => {
    expect(() => assertNextFourSignal()).not.toThrow();
    const controller = new AbortController();
    expect(() => assertNextFourSignal(controller.signal)).not.toThrow();
    controller.abort(new Error("rootless cancellation"));
    expect(() => assertNextFourSignal(controller.signal)).toThrow("rootless cancellation");
    expect(() => assertNextFourSignal({ aborted: false } as AbortSignal)).toThrow("Non-native");
  });
});

describe("next-four preprompt public resource/command closure ROOTLESS", () => {
  it("requires actual public command snapshot emptiness, not absence of only reload", () => {
    expect(() => assertEmptyPublicCommands([])).not.toThrow();
    for (const commands of [undefined, {}, [{ name: "reload" }], [{ name: "unrelated" }]]) expect(() => assertEmptyPublicCommands(commands)).toThrow();
  });
  it("binds startup snapshot phase to immutable nonce and actual session", () => {
    const receipt = { version: 1, nonce: "owned-nonce", sessionId: id, source: "session_start:getCommands", available: true, empty: true };
    expect(() => assertNextFourStartupCommands(receipt, "owned-nonce", id)).not.toThrow();
    for (const patch of [{ nonce: "foreign" }, { sessionId: "foreign" }, { source: "input" }, { available: false }, { empty: false }, { extra: true }]) expect(() => assertNextFourStartupCommands({ ...receipt, ...patch }, "owned-nonce", id)).toThrow();
  });
  it("accepts exactly provider-only or provider+hash-pinned bundled module public identities", () => {
    for (const includeBundled of [false, true]) expect(() => assertNextFourResourceClosure(closedResources(includeBundled), closedCommands(), paths)).not.toThrow();
  });
  it("rejects missing/duplicate/hidden/foreign extension paths, provenance and contributions", () => {
    const original = closedResources();
    const first = original.extensions[0]!;
    for (const extensions of [[], [original.extensions[1]!], [first, first], [first, { ...first, path: "/foreign" }],
      [{ ...first, hidden: true }], [{ ...first, resolvedPath: "/foreign" }],
      [{ ...first, sourceInfo: { ...first.sourceInfo, scope: "project" } }],
      [{ ...first, sourceInfo: { ...first.sourceInfo, baseDir: "/unexpected" } }],
      [{ ...first, contributions: { ...first.contributions, commands: 1 } }],
      [{ ...first, contributions: { ...first.contributions, handlers: 7 } }]]) {
      expect(() => assertNextFourResourceClosure({ ...original, extensions }, closedCommands(), paths)).toThrow();
    }
    for (const patch of [{ skills: [{ name: "extra" }] }, { diagnostics: ["error"] }]) expect(() => assertNextFourResourceClosure({ ...original, ...patch }, closedCommands(), paths)).toThrow();
  });
  it("closes templates/skills/extensions through current public commands without a fabricated context.prompts field", () => {
    const original = closedCommands(); const command = original.commands[0]!;
    for (const commands of [original.commands.slice(1), [...original.commands, { ...command, source: "prompt" }],
      [{ ...command, source: "extension" }, ...original.commands.slice(1)], [{ ...command, source: "skill" }, ...original.commands.slice(1)],
      [{ ...command, sourceInfo: { ...command.sourceInfo, source: "unknown" } }, ...original.commands.slice(1)],
      [{ ...command, description: "changed" }, ...original.commands.slice(1)], [{ ...command, unknown: true }, ...original.commands.slice(1)]]) {
      expect(() => assertNextFourResourceClosure(closedResources(), { ok: true, commands }, paths)).toThrow();
    }
  });
});
