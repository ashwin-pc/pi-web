import { describe, expect, it } from "vitest";
import {
  defaults,
  parseScene,
  brief,
  loadSettings,
  saveSettings,
  STORAGE_KEY,
} from "../src/sessions/stillwater/settings.js";

describe("Stillwater settings", () => {
  it("merges validated partial version-one recipes without mutating defaults", () => {
    expect(parseScene('{"version":1,"dim":0}')).toEqual({ ...defaults, dim: 0 });
    expect(defaults.dim).toBe(5);
  });
  it("rejects unknown, dangerous, malformed and out-of-range data", () => {
    for (const text of [
      "null",
      "[]",
      "{}",
      '{"version":2,"dim":3}',
      '{"version":1,"__proto__":{}}',
      '{"version":1,"dim":101}',
      '{"version":1,"motion":1}',
      '{"version":1,"night":"url(x)"}',
      " ".repeat(4097),
    ])
      expect(() => parseScene(text)).toThrow();
  });
  it("copies settings only, with the approved schema", () => {
    expect(brief(defaults)).toContain(JSON.stringify(defaults, null, 2));
    expect(Object.keys(defaults)).toEqual([
      "version",
      "night",
      "mountains",
      "haze",
      "horizon",
      "firelight",
      "stars",
      "mist",
      "embers",
      "ripples",
      "reflection",
      "dim",
      "motion",
      "mascot",
      "keepInChat",
    ]);
  });
  it("persists one browser-local versioned record, never photo bytes", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    expect(saveSettings(defaults, "photo", storage)).toBe(true);
    expect([...values.keys()]).toEqual([STORAGE_KEY]);
    expect(loadSettings(storage)).toEqual({ style: defaults, mode: "lake" });
    expect(saveSettings({ ...defaults, dim: 80 }, "plain", storage)).toBe(true);
    expect(loadSettings(storage).mode).toBe("plain");
    values.set(STORAGE_KEY, "{bad");
    expect(loadSettings(storage)).toEqual({ style: defaults, mode: "lake" });
  });
  it("survives unavailable browser storage", () => {
    const storage = {
      getItem: () => {
        throw Error("denied");
      },
      setItem: () => {
        throw Error("denied");
      },
    };
    expect(loadSettings(storage)).toEqual({ style: defaults, mode: "lake" });
    expect(saveSettings(defaults, "lake", storage)).toBe(false);
  });
});
