import { describe, expect, it } from "vitest";
import {
  assertFixtureModel,
  registerScriptedProvider,
  type ScriptedRegistrationAPI,
} from "./fixtures/scripted-model-provider.js";
import {
  API,
  MODEL,
  PROVIDER,
  scriptedModelsConfig,
  scriptedProviderMetadataConfig,
  syntheticProviderMetadata,
  TOOLS,
} from "./fixtures/scriptedProviderControl.js";
import { scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";
const fixture = scriptedUnitFixtures();
describe("synthetic provider metadata", () => {
  it("derives private models.json and public registration from one isolated metadata definition", () => {
    const config = scriptedModelsConfig();
    const metadata = scriptedProviderMetadataConfig();
    const f = fixture();
    const registrations: Array<Parameters<ScriptedRegistrationAPI["registerProvider"]>[1]> = [];
    const api: ScriptedRegistrationAPI = {
      registerProvider(name, value) {
        expect(name).toBe(PROVIDER);
        registrations.push(value);
      },
      registerTool() {},
      on() {
        return () => undefined;
      },
      setActiveTools() {},
      getActiveTools: () => [...TOOLS],
      getSessionName: () => "Fixture plain",
    };
    registerScriptedProvider(api, f.control);
    const registered = registrations[0];
    if (!registered) throw new Error("Missing public registration");
    const { streamSimple, ...registrationMetadata } = registered;
    expect(typeof streamSimple).toBe("function");
    expect(registrationMetadata).toEqual(config.providers[PROVIDER]);
    expect(metadata).toEqual(registrationMetadata);
    expect(Object.keys(config.providers)).toEqual([PROVIDER]);
    expect(metadata.api).toBe(API);
    expect(metadata.api).not.toBe("openai-completions");
    expect(metadata.baseUrl).toBe("https://scripted.invalid");
    expect(metadata.apiKey).toBe("synthetic-not-a-credential");
    expect(metadata.apiKey.startsWith("!")).toBe(false);
    expect(metadata.models).toEqual([
      {
        id: MODEL,
        name: "Finite synthetic fixture",
        reasoning: false,
        input: ["text"],
        contextWindow: 200_000,
        maxTokens: 1024,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ]);
    expect(Object.isFrozen(syntheticProviderMetadata)).toBe(true);
    expect(Object.isFrozen(syntheticProviderMetadata.model)).toBe(true);
    expect(Object.isFrozen(syntheticProviderMetadata.model.input)).toBe(true);
    expect(Object.isFrozen(syntheticProviderMetadata.model.cost)).toBe(true);
    metadata.models[0].input.push("image");
    metadata.models[0].cost.input = 7;
    expect(scriptedProviderMetadataConfig()).toEqual(config.providers[PROVIDER]);
    expect(f.control.loadedSessions()).toEqual([]);
    expect(f.control.attempts()).toEqual([]);
    expect(() => assertFixtureModel(undefined)).toThrow("absent-model");
  });
});
