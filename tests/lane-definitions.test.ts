import { describe, expect, it } from "vitest";
import { defaultLaneDefinitions, sessionLaneDefinitions, laneName } from "../server/shared/sessionLanes.js";
import { applySessionUiStatePatch, defaultSessionUiState, migrateSessionUiState } from "../server/sessionUiState.js";
import { applyUiIntent, captureUiIntents } from "../src/sessions/sessionUiSync.js";

const id = "lane-12345678-1234-4123-8123-123456789abc";
const custom = { id, name: "Research" };
const definitions = [...defaultLaneDefinitions(), custom];
const state = { ...defaultSessionUiState, laneDefinitions: definitions, lanes: [{ sessionId: "kept", lane: id, since: "2025-01-01T00:00:00.000Z" }] };

describe("named lane lifecycle", () => {
  it("protects builtins, opaque IDs, names, and the total limit", () => {
    expect(laneName("  Research  ")).toBe("Research");
    expect(laneName("bad\nname")).toBeUndefined();
    expect(() => sessionLaneDefinitions([...definitions].reverse())).toThrow();
    expect(() => sessionLaneDefinitions([...defaultLaneDefinitions(), { id: "lane-readable", name: "X" }])).toThrow();
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `lane-12345678-1234-4123-8123-${String(i).padStart(12, "0")}`, name: "Duplicate" }));
    expect(sessionLaneDefinitions([...defaultLaneDefinitions(), ...many.slice(0, 29)])).toHaveLength(32);
    expect(() => sessionLaneDefinitions([...defaultLaneDefinitions(), ...many])).toThrow();
  });
  it("migrates v3 without discarding metadata or changing revision", () => {
    const raw = { ...defaultSessionUiState, version: 3, revision: 9, sessionNotes: [{ sessionId: "x", note: "keep", updatedAt: "now" }] };
    const { laneDefinitions: _, ...v3 } = raw;
    expect(migrateSessionUiState(v3)).toEqual({ ...raw, version: 4, laneDefinitions: defaultLaneDefinitions() });
  });
  it("renames by ID and deletes only assignments, preserving session metadata", () => {
    const noted = { ...state, sessionNotes: [{ sessionId: "kept", note: "keep", updatedAt: "now" }] };
    const renamed = applySessionUiStatePatch(noted, { laneSchemaVersion: 4, laneDefinitions: [...defaultLaneDefinitions(), { id, name: "Renamed" }] });
    expect(renamed.lanes).toEqual(state.lanes);
    const deleted = applySessionUiStatePatch(renamed, { laneSchemaVersion: 4, laneDefinitions: defaultLaneDefinitions() });
    expect(deleted.lanes).toEqual([]);
    expect(deleted.sessionNotes).toEqual(noted.sessionNotes);
    expect(() => applySessionUiStatePatch(state, { lanes: [] })).toThrow(/upgrade_required/);
    expect(() => applySessionUiStatePatch(state, { laneDefinitions: defaultLaneDefinitions() })).toThrow(/upgrade_required/);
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
