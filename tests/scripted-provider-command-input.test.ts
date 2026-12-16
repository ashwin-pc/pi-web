import type { TranscriptContext } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  assertCommandInputContext,
  assertCommandInputInput,
  assertCommandInputSignal,
  assertCommandInputStartupCommands,
  assertConfiguredCommands,
  commandInputPlans,
  commandInputText,
  isCommandInputScenario,
  type CommandInputScenario,
} from "./fixtures/scriptedProviderCommandInput.js";
import {
  API,
  MODEL,
  PROVIDER,
  inputForRequest,
  maximumRequests,
} from "./fixtures/scriptedProviderControl.js";

const id = "33333333-3333-4333-8333-333333333333";
const identity = { provider: PROVIDER, model: MODEL, api: API };
const scenarios = Object.keys(commandInputPlans) as CommandInputScenario[];
const user = (scenario: CommandInputScenario) => ({
  role: "user",
  content: [{ type: "text", text: commandInputPlans[scenario].wireInput }],
  timestamp: 1,
});
const context = (messages: unknown[]) => messages as TranscriptContext["messages"];

describe("literal command-input contracts", () => {
  it.each(scenarios)("%s admits its wire literal and one model callback", (scenario) => {
    const plan = commandInputPlans[scenario];
    expect(isCommandInputScenario(scenario)).toBe(true);
    expect(() => assertCommandInputInput(scenario, plan.wireInput)).not.toThrow();
    expect(() => assertCommandInputInput(scenario, ` ${plan.wireInput}`)).toThrow();
    expect(() => assertCommandInputInput(scenario, `${plan.wireInput}\t`)).toThrow();
    expect(maximumRequests(scenario)).toBe(1);
    expect(inputForRequest(scenario, 1)).toBe(plan.wireInput);
    for (const request of [0, 2, NaN, 1.5])
      expect(() => commandInputText(scenario, request)).toThrow();
  });
  it("distinguishes leading UI whitespace from the submitted literal", () => {
    expect(commandInputPlans.whitespaceReload.uiInput).toBe(" /reload");
    expect(commandInputPlans.whitespaceReload.wireInput).toBe("/reload");
    expect(commandInputPlans.whitespaceShell.uiInput).toBe(" !echo hi");
    expect(commandInputPlans.whitespaceShell.wireInput).toBe("!echo hi");
    expect(isCommandInputScenario("__proto__")).toBe(false);
  });
  it.each(scenarios)("%s reaches the model without extra user or image input", (scenario) => {
    expect(() =>
      assertCommandInputContext(context([user(scenario)]), scenario, 1, id, identity),
    ).not.toThrow();
    for (const messages of [
      [],
      [user(scenario), user(scenario)],
      [{ ...user(scenario), content: [{ type: "text", text: "different" }] }],
      [
        {
          ...user(scenario),
          content: [
            ...user(scenario).content,
            { type: "image", data: "invalid", mimeType: "image/png" },
          ],
        },
      ],
    ]) {
      expect(() =>
        assertCommandInputContext(context(messages), scenario, 1, id, identity),
      ).toThrow();
    }
  });
  it("uses the optional native abort signal", () => {
    expect(() => assertCommandInputSignal()).not.toThrow();
    const controller = new AbortController();
    expect(() => assertCommandInputSignal(controller.signal)).not.toThrow();
    controller.abort(new Error("cancelled"));
    expect(() => assertCommandInputSignal(controller.signal)).toThrow("cancelled");
  });
  it("allows unrelated SDK commands but not the disabled MCP command", () => {
    expect(() => assertConfiguredCommands([{ name: "unrelated", extra: true }])).not.toThrow();
    expect(() => assertConfiguredCommands([{ name: "mcp" }])).toThrow();
  });
  it("joins the actual startup observation to the session, without pinning payload keys", () => {
    const receipt = {
      nonce: "nonce",
      sessionId: id,
      source: "session_start:getCommands",
      available: true,
      excludedBuiltinsAbsent: true,
      future: true,
    };
    expect(() => assertCommandInputStartupCommands(receipt, "nonce", id)).not.toThrow();
    for (const patch of [
      { nonce: "foreign" },
      { sessionId: "foreign" },
      { available: false },
      { excludedBuiltinsAbsent: false },
    ]) {
      expect(() =>
        assertCommandInputStartupCommands({ ...receipt, ...patch }, "nonce", id),
      ).toThrow();
    }
  });
});
