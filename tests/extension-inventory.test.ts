import { describe, expect, it } from "vitest";
import { extensionDisplayName, extensionInventoryRows } from "../src/settings/extensionInventory.js";

describe("extension inventory", () => {
  it("derives short names from paths without joining schemas by name", () => {
    expect(extensionDisplayName("/extensions/worker.ts")).toBe("worker");
    expect(extensionDisplayName("/extensions/notepad/index.ts")).toBe("notepad");
    expect(extensionDisplayName("C:\\extensions\\worker.mjs")).toBe("worker");
    expect(extensionDisplayName("builtin:mcp")).toBe("builtin:mcp");
  });
  it("deduplicates paths, includes extensions without settings, and matches runtime errors exactly", () => {
    expect(extensionInventoryRows({
      loadedExtensions: [{ path: "/extensions/worker.ts" }, { path: "/other/worker.ts" }, { path: "/extensions/worker.ts" }],
      runtimeErrors: [{ path: "/extensions/worker.ts" }, { path: "/extensions/work.ts" }],
      errors: [{ path: "/broken/index.ts", error: "Failed" }],
    })).toEqual([
      { path: "/extensions/worker.ts", name: "worker", state: "Runtime error" },
      { path: "/other/worker.ts", name: "worker", state: "Loaded" },
      { path: "/broken/index.ts", name: "broken", state: "Failed to load" },
    ]);
  });
  it("keeps known failed paths when an older server omits the inventory", () => {
    expect(extensionInventoryRows({ errors: [{ path: "/broken.ts", error: "Failed" }], runtimeErrors: [{ path: "/unknown.ts" }] })).toEqual([
      { path: "/broken.ts", name: "broken", state: "Failed to load" },
    ]);
    expect(extensionInventoryRows({ loadedExtensions: [], errors: [] })).toEqual([]);
  });
});
