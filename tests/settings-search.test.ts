import { describe, expect, it, vi } from "vitest";
import { matchSettingsResults, type SettingsSearchResult } from "../src/settings/settingsSearch.js";

const results: SettingsSearchResult[] = [
  { id: "density", kind: "setting", label: "Density", location: "Appearance › Interface", keywords: "compact", activate: vi.fn() },
  { id: "model", kind: "setting", label: "Model for suggestions", location: "Composer › Suggested reply", activate: vi.fn() },
  { id: "restart", kind: "status", label: "Restart server", location: "System status › Server", activate: vi.fn() },
];

describe("settings search", () => {
  it("matches individual labels, locations and aliases with case and whitespace normalization", () => {
    expect(matchSettingsResults(results, "  MODEL   composer ").map(result => result.id)).toEqual(["model"]);
    expect(matchSettingsResults(results, "compact").map(result => result.id)).toEqual(["density"]);
    expect(matchSettingsResults(results, "nothing")).toEqual([]);
    expect(matchSettingsResults(results, " ")).toEqual([]);
  });

  it("preserves kinds and activation actions for non-setting destinations", () => {
    const [result] = matchSettingsResults(results, "restart");
    expect(result.kind).toBe("status");
    result.activate();
    expect(results[2].activate).toHaveBeenCalledOnce();
  });
});
