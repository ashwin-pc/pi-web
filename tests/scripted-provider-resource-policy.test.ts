import { describe, expect, it } from "vitest";
import { assertConfiguredResources } from "./fixtures/scriptedProviderCommandInput.js";
import { fixtureDisabledBuiltinExtensions } from "./fixtures/scriptedProviderRuntime.js";

const provider = "/fixture/scripted-model-provider.ts";
const resources = { extensions: [{ path: provider }] };

describe("configured fixture resources", () => {
  it("uses supported exact exclusions for only the three configured builtins", () => {
    expect(fixtureDisabledBuiltinExtensions).toEqual([
      "-builtin:codemode",
      "-builtin:tool-search",
      "-builtin:mcp",
    ]);
  });
  it("accepts unrelated catalog entries, additive fields and reworded descriptions", () => {
    expect(() =>
      assertConfiguredResources(
        {
          ...resources,
          futureField: true,
          skills: [{ name: "unrelated" }],
          extensions: [
            ...resources.extensions,
            { path: "builtin:future", contributions: { handlers: 20 } },
          ],
        },
        {
          ok: true,
          futureField: true,
          commands: [{ name: "help", description: "New help wording" }, { name: "future" }],
        },
        { provider },
      ),
    ).not.toThrow();
  });
  it("requires the scripted provider and verifies the exclusions actually took effect", () => {
    expect(() =>
      assertConfiguredResources({ extensions: [] }, { commands: [] }, { provider }),
    ).toThrow("provider");
    for (const path of fixtureDisabledBuiltinExtensions.map((value) => value.slice(1))) {
      expect(() =>
        assertConfiguredResources(
          { extensions: [...resources.extensions, { path }] },
          { commands: [] },
          { provider },
        ),
      ).toThrow("exclusion");
    }
    expect(() =>
      assertConfiguredResources(resources, { commands: [{ name: "mcp" }] }, { provider }),
    ).toThrow("exclusion");
  });
});
