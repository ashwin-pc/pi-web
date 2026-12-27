import { describe, expect, it } from "vitest";
import { defaultLaneDefinitions, laneIcon, laneListReadableBy, sessionLaneDefinitions, sessionLaneIcons, laneName } from "../server/shared/sessionLanes.js";
import { isIconName } from "../src/app/icons.js";
import { applySessionUiStatePatch, defaultSessionUiState, migrateSessionUiState } from "../server/sessionUiState.js";
import { applyUiIntent, captureUiIntents } from "../src/sessions/sessionUiSync.js";

const id = "lane-12345678-1234-4123-8123-123456789abc";
const custom = { id, name: "Research" };
const definitions = [...defaultLaneDefinitions(), custom];
const state = { ...defaultSessionUiState, laneDefinitions: definitions, lanes: [{ sessionId: "kept", lane: id, since: "2025-01-01T00:00:00.000Z" }] };

describe("named lane lifecycle", () => {
  it("treats the starter windows as ordinary: any order, any name, removable, but never an empty list", () => {
    expect(sessionLaneDefinitions([...definitions].reverse())).toEqual([...definitions].reverse());
    expect(sessionLaneDefinitions([{ id: "parked", name: "Later" }, custom])).toEqual([{ id: "parked", name: "Later" }, custom]);
    expect(sessionLaneDefinitions([custom])).toEqual([custom]);
    expect(() => sessionLaneDefinitions([])).toThrow();
    expect(() => sessionLaneDefinitions([custom, { ...custom }])).toThrow();
  });
  it("gives every window an icon from a fixed set that the browser can draw", () => {
    expect(sessionLaneDefinitions([{ ...custom, icon: "rocket" }])).toEqual([{ ...custom, icon: "rocket" }]);
    expect(() => sessionLaneDefinitions([{ ...custom, icon: "not-an-icon" }])).toThrow(/icon/);
    expect(sessionLaneIcons.every(isIconName)).toBe(true);
    // A window that was never given one shows its starter icon, or the plain window icon.
    expect(defaultLaneDefinitions().map(lane => laneIcon(lane))).toEqual(["pin", "pause", "bookmark"]);
    expect(laneIcon(custom)).toBe("app-window");
    expect(laneIcon({ id: "pinned", name: "Pinned", icon: "star" })).toBe("star");
    expect(laneIcon(undefined)).toBe("app-window");
  });
  it("protects opaque IDs, names, and the total limit", () => {
    expect(laneName("  Research  ")).toBe("Research");
    expect(laneName("bad\nname")).toBeUndefined();
    expect(() => sessionLaneDefinitions([...defaultLaneDefinitions(), { id: "lane-readable", name: "X" }])).toThrow();
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `lane-12345678-1234-4123-8123-${String(i).padStart(12, "0")}`, name: "Duplicate" }));
    expect(sessionLaneDefinitions([...defaultLaneDefinitions(), ...many.slice(0, 29)])).toHaveLength(32);
    expect(() => sessionLaneDefinitions([...defaultLaneDefinitions(), ...many])).toThrow();
  });
  it("migrates v3 without discarding metadata or changing revision", () => {
    const raw = { ...defaultSessionUiState, version: 3, revision: 9, sessionNotes: [{ sessionId: "x", note: "keep", updatedAt: "now" }] };
    const { laneDefinitions: _, ...v3 } = raw;
    expect(migrateSessionUiState(v3)).toEqual({ ...raw, version: 5, laneDefinitions: defaultLaneDefinitions() });
  });
  it("migrates v4 by version alone: its window list is already valid", () => {
    const v4 = { ...state, version: 4, revision: 3 };
    expect(migrateSessionUiState(v4)).toEqual({ ...v4, version: 5 });
  });
  it("renames by ID and deletes only assignments, preserving session metadata", () => {
    const noted = { ...state, sessionNotes: [{ sessionId: "kept", note: "keep", updatedAt: "now" }] };
    const renamed = applySessionUiStatePatch(noted, { laneSchemaVersion: 5, laneDefinitions: [...defaultLaneDefinitions(), { id, name: "Renamed" }] });
    expect(renamed.lanes).toEqual(state.lanes);
    const deleted = applySessionUiStatePatch(renamed, { laneSchemaVersion: 5, laneDefinitions: defaultLaneDefinitions() });
    expect(deleted.lanes).toEqual([]);
    expect(deleted.sessionNotes).toEqual(noted.sessionNotes);
    expect(() => applySessionUiStatePatch(state, { lanes: [] })).toThrow(/upgrade_required/);
    expect(() => applySessionUiStatePatch(state, { laneDefinitions: defaultLaneDefinitions() })).toThrow(/upgrade_required/);
  });
  it("deletes a starter window like any other and drops only its assignments", () => {
    const mixed = { ...state, lanes: [...state.lanes, { sessionId: "old", lane: "pinned", since: "2025-01-01T00:00:00.000Z" }] };
    const without = applySessionUiStatePatch(mixed, { laneSchemaVersion: 5, laneDefinitions: definitions.filter(lane => lane.id !== "pinned") });
    expect(without.laneDefinitions.map(lane => lane.id)).toEqual(["parked", "bookmarks", id]);
    expect(without.lanes).toEqual(state.lanes);
    expect(() => applySessionUiStatePatch(mixed, { laneSchemaVersion: 5, laneDefinitions: [] })).toThrow();
  });
  it("lets an older tab move sessions only while it can read the whole window list", () => {
    const move = { lanes: [{ sessionId: "kept", lane: "parked", since: "2025-01-01T00:00:00.000Z" }] };
    // Version 4 tabs know custom windows, but need the three starters first and unchanged.
    expect(applySessionUiStatePatch(state, { ...move, laneSchemaVersion: 4 }).lanes).toEqual(move.lanes);
    expect(() => applySessionUiStatePatch(state, { laneSchemaVersion: 4, laneDefinitions: definitions })).toThrow(/upgrade_required/);
    for (const changed of [
      [{ id: "pinned", name: "Main" }, ...definitions.slice(1)],
      [{ id: "pinned", name: "Pinned", icon: "star" as const }, ...definitions.slice(1)],
      definitions.filter(lane => lane.id !== "pinned"),
      [definitions[1], definitions[0], ...definitions.slice(2)],
      [custom, ...defaultLaneDefinitions()],
    ]) {
      expect(laneListReadableBy(changed, 4)).toBe(false);
      expect(laneListReadableBy(changed, 5)).toBe(true);
      const next = { ...state, laneDefinitions: changed };
      expect(() => applySessionUiStatePatch(next, { ...move, laneSchemaVersion: 4 })).toThrow(/upgrade_required/);
      expect(applySessionUiStatePatch(next, { ...move, laneSchemaVersion: 5 }).lanes).toEqual(move.lanes);
      // The version 1 alias addresses the window with the id "pinned".
      expect(() => applySessionUiStatePatch(next, { pinnedSessions: [{ id: "x" }] })).toThrow(/upgrade_required/);
    }
    // A tab older than version 4 knows no window beyond the three starters.
    expect(laneListReadableBy(defaultLaneDefinitions(), undefined)).toBe(true);
    expect(laneListReadableBy(definitions, undefined)).toBe(false);
  });
  it("keeps one window when two tabs delete the last two at once", () => {
    const two = { ...defaultSessionUiState, laneDefinitions: [{ id: "parked", name: "Parked" }, custom] };
    const one = applyUiIntent(two, { kind: "lane-definition", field: "laneDefinitions", id: "parked", operation: "delete" });
    expect(one.laneDefinitions).toEqual([custom]);
    expect(applyUiIntent(one, { kind: "lane-definition", field: "laneDefinitions", id, operation: "delete" })).toEqual(one);
  });
  it("rebases independent creates and refuses rename/move resurrection after deletion", () => {
    const rename = captureUiIntents(state, { laneDefinitions: [...defaultLaneDefinitions(), { id, name: "Renamed" }] });
    const deleted = applyUiIntent(state, { kind: "lane-definition", field: "laneDefinitions", id, operation: "delete" });
    expect(rename.reduce(applyUiIntent, deleted)).toEqual(deleted);
    expect(applyUiIntent(deleted, { kind: "entry", field: "lanes", id: "kept", value: state.lanes[0] })).toEqual(deleted);
    const create = captureUiIntents(defaultSessionUiState, { laneDefinitions: definitions });
    const other = { ...defaultSessionUiState, laneDefinitions: [...defaultLaneDefinitions(), { id: "lane-22345678-1234-4123-8123-123456789abc", name: "Research" }] };
    expect(create.reduce(applyUiIntent, other).laneDefinitions).toHaveLength(5);
    expect(captureUiIntents(state, { laneDefinitions: defaultLaneDefinitions() }).reduce(applyUiIntent, state)).toEqual(deleted);
  });
});
