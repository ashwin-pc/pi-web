import { afterEach, expect, it, vi } from "vitest";
import { overviewPreferencesKey, readOverviewPreferences, writeOverviewPreferences } from "../src/sessions/overviewPreferences.js";
afterEach(() => vi.unstubAllGlobals());
it("round trips only local filters/layout/scroll preferences, never the main view", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) });
  const value = { lane: "pinned" as const, layout: "list" as const, showRead: false, search: "term", scrollTop: 99 };
  writeOverviewPreferences(value); expect(readOverviewPreferences()).toEqual({ ...value, cardSize: 1 });
  expect(JSON.parse(store.get(overviewPreferencesKey)!)).not.toHaveProperty("open");
  store.set(overviewPreferencesKey, JSON.stringify({ version: 1, open: true, lane: "x".repeat(200), search: "a".repeat(900), scrollTop: -5, bucket: "invalid" }));
  expect(readOverviewPreferences()).toMatchObject({ lane: "all", search: "a".repeat(512), scrollTop: 0, bucket: undefined });
  expect(readOverviewPreferences()).not.toHaveProperty("open");
  store.set(overviewPreferencesKey, "bad json"); expect(readOverviewPreferences()).toBeUndefined();
});
it("keeps the board layout and falls back to cards for an unknown one", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) });
  writeOverviewPreferences({ lane: "pinned", layout: "board", showRead: false, search: "", scrollTop: 0 });
  expect(readOverviewPreferences()?.layout).toBe("board");
  store.set(overviewPreferencesKey, JSON.stringify({ version: 1, layout: "timeline" }));
  expect(readOverviewPreferences()?.layout).toBe("cards");
});
it("storage can be entirely unavailable", () => {
  vi.stubGlobal("localStorage", { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } });
  expect(readOverviewPreferences()).toBeUndefined();
  expect(() => writeOverviewPreferences({ lane: "pinned", layout: "cards", showRead: false, search: "", scrollTop: 0 })).not.toThrow();
});
