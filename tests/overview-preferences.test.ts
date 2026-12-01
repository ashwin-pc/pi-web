import { afterEach, expect, it, vi } from "vitest";
import { createOverviewRestoration, overviewPreferencesKey, readOverviewPreferences, writeOverviewPreferences } from "../src/sessions/overviewPreferences.js";
afterEach(() => vi.unstubAllGlobals());
it("round trips bounded local overview state only", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) });
  const value = { open: true, lane: "pinned", layout: "list" as const, showRead: false, search: "term", scrollTop: 99 };
  writeOverviewPreferences(value); expect(readOverviewPreferences()).toEqual(value);
  store.set(overviewPreferencesKey, JSON.stringify({ version: 1, open: true, lane: "x".repeat(200), search: "a".repeat(900), scrollTop: -5, bucket: "invalid" }));
  expect(readOverviewPreferences()).toMatchObject({ lane: "pinned", search: "a".repeat(512), scrollTop: 0, bucket: undefined });
  store.set(overviewPreferencesKey, "bad json"); expect(readOverviewPreferences()).toBeUndefined();
});
it("startup restoration has one owner and always releases failed initialization read guard", () => {
  const restore = vi.fn();
  const cancelled = createOverviewRestoration(true);
  expect(cancelled.pending).toBe(true);
  cancelled.cancel(); cancelled.settle(true, restore);
  expect(cancelled.pending).toBe(false); expect(restore).not.toHaveBeenCalled();
  const failed = createOverviewRestoration(true);
  failed.settle(false, restore);
  expect(failed.pending).toBe(false); expect(restore).not.toHaveBeenCalled();
  const success = createOverviewRestoration(true);
  success.settle(true, restore); success.settle(true, restore);
  expect(success.pending).toBe(false); expect(restore).toHaveBeenCalledTimes(1);
});
it("storage can be entirely unavailable", () => {
  vi.stubGlobal("localStorage", { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } });
  expect(readOverviewPreferences()).toBeUndefined();
  expect(() => writeOverviewPreferences({ open: false, lane: "pinned", layout: "cards", showRead: false, search: "", scrollTop: 0 })).not.toThrow();
});
