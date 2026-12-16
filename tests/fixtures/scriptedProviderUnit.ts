import { normalizeContext, type Api, type Model } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, vi } from "vitest";
import { makeScriptedStream } from "./scripted-model-provider.js";
import {
  API,
  MODEL,
  PROVIDER,
  ScriptedControl,
  TOOLS,
  plans,
  type Scenario,
} from "./scriptedProviderControl.js";

export function scriptedUnitFixtures() {
  const roots: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  return (scenario: Scenario = "plain", admit = true) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "scripted-unit-")));
    roots.push(root);
    const control = ScriptedControl.create(root);
    const id = randomUUID();
    control.bind(id, scenario);
    if (admit) control.mark(id, 1, "input");
    return { root, control, id, stream: makeScriptedStream(control) };
  };
}

export const model: Model<Api> = {
  provider: PROVIDER,
  id: MODEL,
  api: API,
  name: "Fixture",
  baseUrl: "https://scripted.invalid",
  input: ["text"],
  reasoning: false,
  contextWindow: 200_000,
  maxTokens: 1024,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

export function context(scenario: Scenario = "plain") {
  return normalizeContext({
    messages: [{ role: "user", content: plans[scenario].input, timestamp: 1 }],
    tools: TOOLS.map((name) => ({
      name,
      description: "Synthetic",
      parameters: Type.Object({ value: Type.Literal("synthetic") }),
    })),
  });
}
