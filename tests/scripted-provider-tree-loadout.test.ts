import { describe, expect, it, vi } from "vitest";
import {
  registerScriptedProvider,
  type ScriptedRegistrationAPI,
} from "./fixtures/scripted-model-provider.js";
import {
  API,
  MODEL,
  PROVIDER,
  ScriptedControl,
  TOOLS,
  type Scenario,
} from "./fixtures/scriptedProviderControl.js";

// Rootless public-hook policy doubles, not SDK execution evidence.
function harness(scenario: Scenario) {
  const handlers = new Map<string, (event: unknown, context: unknown) => unknown>();
  let active = [...TOOLS, "sessions_read"] as string[];
  const setActiveTools = vi.fn((names: string[]) => {
    active = [...names];
  });
  const pi = {
    registerProvider: vi.fn(),
    registerTool: vi.fn(),
    on: (name: string, callback: (event: unknown, context: unknown) => unknown) => {
      handlers.set(name, callback);
    },
    setActiveTools,
    getActiveTools: () => active,
    getSessionName: () => "Fixture",
  } as unknown as ScriptedRegistrationAPI;
  const control = { binding: () => ({ scenario }) } as unknown as ScriptedControl;
  registerScriptedProvider(pi, control);
  const context = {
    sessionManager: { getSessionId: () => "11111111-1111-4111-8111-111111111111" },
    model: { provider: PROVIDER, id: MODEL, api: API },
  };
  return {
    setActiveTools,
    invoke: (value = context) => handlers.get("session_tree")!({ type: "session_tree" }, value),
    context,
    active: () => active,
  };
}

describe("finite fixture public post-tree tool loadout", () => {
  it.each(["branchSummaryRetry", "messageRerun", "messageContinue"] as const)(
    "reasserts exactly the declared tools for %s",
    (scenario) => {
      const fixture = harness(scenario);
      fixture.invoke();
      expect(fixture.setActiveTools).toHaveBeenCalledExactlyOnceWith([...TOOLS]);
      expect(fixture.active()).toEqual([...TOOLS]);
    },
  );
  it("does not change unrelated native tool profiles", () => {
    const fixture = harness("nativeTool");
    fixture.invoke();
    expect(fixture.setActiveTools).not.toHaveBeenCalled();
    expect(fixture.active()).toContain("sessions_read");
  });
  it("rejects a foreign model before changing the loadout", () => {
    const fixture = harness("messageContinue");
    expect(() =>
      fixture.invoke({ ...fixture.context, model: { ...fixture.context.model, api: "foreign" } }),
    ).toThrow("Wrong fixture model/API");
    expect(fixture.setActiveTools).not.toHaveBeenCalled();
  });
});
