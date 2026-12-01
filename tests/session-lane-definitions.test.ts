import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSessionUiStateStore, defaultSessionUiState } from "../server/sessionUiState.js";
import { defaultLaneDefinitions } from "../server/shared/sessionLanes.js";
import { normalizeSessionUiState, parseSessionUiStateSnapshot, type SessionUiState } from "../src/app/types.js";
import { SessionUiCoordinator, type UiTransport } from "../src/sessions/sessionUiSync.js";
const a = { id: "lane-00000000-0000-4000-8000-000000000001", name: "Project A" };
const b = { id: "lane-00000000-0000-4000-8000-000000000002", name: "Project A" }; // Names intentionally need not be unique.
const since = "2026-01-01T00:00:00.000Z";
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function storage() { const dir = await mkdtemp(join(tmpdir(), "lane-definitions-")); dirs.push(dir); return join(dir, "ui.json"); }
const definitions = (...custom: typeof a[]) => [...defaultLaneDefinitions(), ...custom];

describe("create-only lane definitions", () => {
  it.each([1, 2, 3])("migrates v%s builtins and preserves notes/order on restart", async version => {
    const file = await storage();
    await writeFile(file, JSON.stringify(version === 1 ? { version, pinnedSessions: [{ id: "one" }] } : { version, lanes: [{ sessionId: "one", lane: "parked", since, ...(version === 2 ? { note: "Keep" } : {}) }] }));
    const store = createSessionUiStateStore(file); const before = await store.read();
    expect(before.version).toBe(4); expect(before.laneDefinitions).toEqual(defaultLaneDefinitions());
    const saved = await store.patch({ expectedRevision: before.revision, laneSchemaVersion: 4, laneDefinitions: definitions(a) });
    expect((await createSessionUiStateStore(file).read())).toEqual(saved);
    expect(saved.lanes.map(entry => entry.sessionId)).toEqual(["one"]);
    if (version === 2) expect(saved.sessionNotes[0].note).toBe("Keep");
  });
  it("persists empty custom lanes, duplicate display names and idempotent create retries", async () => {
    const file = await storage(); const store = createSessionUiStateStore(file);
    const first = await store.patch({ expectedRevision: 0, laneSchemaVersion: 4, laneDefinitions: definitions(a, b) });
    const retry = await store.patch({ expectedRevision: first.revision, laneSchemaVersion: 4, laneDefinitions: definitions(a, b) });
    expect(retry.lanes).toEqual([]); expect(retry.laneDefinitions).toEqual(definitions(a, b));
    expect((await createSessionUiStateStore(file).read()).laneDefinitions).toEqual(definitions(a, b));
    expect(parseSessionUiStateSnapshot(retry)?.laneDefinitions).toEqual(definitions(a, b));
  });
  it("rejects legacy destructive lane snapshots and alias collisions without touching custom state", async () => {
    const store = createSessionUiStateStore(await storage());
    const first = await store.patch({ expectedRevision: 0, laneSchemaVersion: 4, laneDefinitions: definitions(a), lanes: [{ sessionId: "custom", lane: a.id, since }, { sessionId: "pin", lane: "pinned", since }] });
    for (const patch of [{ lanes: [] }, { laneSchemaVersion: 3, lanes: [] }, { pinnedSessions: [{ id: "custom" }] }]) {
      await expect(store.patch({ expectedRevision: first.revision, ...patch })).rejects.toThrow("lane_schema_upgrade_required");
      expect(await store.read()).toEqual(first);
    }
    const safe = await store.patch({ expectedRevision: first.revision, pinnedSessions: [], favoriteFolders: ["/safe"] });
    expect(safe.lanes).toEqual([{ sessionId: "custom", lane: a.id, since }]); expect(safe.laneDefinitions).toEqual(definitions(a));
    const prefs = await store.patch({ expectedRevision: safe.revision, bucketLabels: { blue: "Work" } });
    expect(prefs.lanes).toEqual(safe.lanes);
  });
  it("rejects malformed definitions, unknown references and removals atomically", async () => {
    const store = createSessionUiStateStore(await storage());
    const first = await store.patch({ expectedRevision: 0, laneSchemaVersion: 4, laneDefinitions: definitions(a) });
    for (const patch of [
      { laneDefinitions: definitions() }, { laneDefinitions: definitions({ ...a, name: "Changed" }) },
      { laneDefinitions: definitions(a, a) }, { laneDefinitions: definitions({ ...a, id: "user-label" }) },
      { laneDefinitions: definitions({ ...a, name: "x".repeat(41) }) }, { laneDefinitions: definitions({ ...a, name: " padded " }) },
      { lanes: [{ sessionId: "x", lane: b.id, since }], favoriteFolders: ["/not-committed"] }, { lanes: {} }, { pinnedSessions: {} }, { pinnedSessions: [{ id: "" }] },
    ]) {
      await expect(store.patch({ expectedRevision: first.revision, laneSchemaVersion: 4, ...patch })).rejects.toThrow();
      expect(await store.read()).toEqual(first);
    }
  });
  it.each([true, false])("serializes first custom create versus legacy replacement (custom first=%s)", async customFirst => {
    const store = createSessionUiStateStore(await storage());
    const custom = { expectedRevision: 0, laneSchemaVersion: 4, laneDefinitions: definitions(a) };
    const legacy = { expectedRevision: 0, lanes: [{ sessionId: "legacy", lane: "pinned", since }] };
    const result = await Promise.allSettled((customFirst ? [custom, legacy] : [legacy, custom]).map(patch => store.patch(patch)));
    expect(result[0].status).toBe("fulfilled"); expect(result[1].status).toBe("rejected");
    const current = await store.read();
    if (customFirst) await expect(store.patch({ ...legacy, expectedRevision: current.revision })).rejects.toThrow("lane_schema_upgrade_required");
    else expect((await store.patch({ ...custom, expectedRevision: current.revision })).lanes[0].sessionId).toBe("legacy");
  });
  it("rebases concurrent creates then a queued custom move without lost definitions or stale membership", async () => {
    const store = createSessionUiStateStore(await storage());
    const read = async () => normalizeSessionUiState(await store.read());
    const writes: unknown[] = [];
    const transport: UiTransport = { read, postUnread: vi.fn(), patch: async patch => {
      writes.push(patch);
      try { return { status: 200, state: normalizeSessionUiState(await store.patch(patch)) }; }
      catch (error) { return { status: 409, error: (error as Error).message }; }
    } };
    const left = new SessionUiCoordinator(transport, vi.fn(), vi.fn()); const right = new SessionUiCoordinator(transport, vi.fn(), vi.fn());
    await Promise.all([left.start(normalizeSessionUiState({})), right.start(normalizeSessionUiState({}))]);
    const createA = left.mutate({ laneDefinitions: definitions(a) });
    const createB = right.mutate({ laneDefinitions: definitions(b) });
    const move = right.mutate({ lanes: [{ sessionId: "moving", lane: b.id, since }] });
    expect(await Promise.all([createA, createB, move])).toEqual([true, true, true]);
    const final = await store.read(); expect(final.laneDefinitions).toEqual(definitions(a, b)); expect(final.lanes[0].lane).toBe(b.id);
    left.accept(final); right.accept(final); expect(left.projected).toEqual(right.projected);
    left.accept({ ...defaultSessionUiState, revision: 0 }); expect(left.projected?.laneDefinitions).toEqual(definitions(a, b));
    expect(writes.length).toBeGreaterThanOrEqual(3);
  });
  it("does not retry a capability conflict as an ordinary CAS conflict", async () => {
    const patch = vi.fn(async () => ({ status: 409, error: "lane_schema_upgrade_required: Refresh this tab" })); const read = vi.fn(async () => normalizeSessionUiState({}));
    const report = vi.fn(); const coordinator = new SessionUiCoordinator({ read, patch, postUnread: vi.fn() }, vi.fn(), report);
    await coordinator.start(normalizeSessionUiState({}));
    expect(await coordinator.mutate({ laneDefinitions: definitions(a) })).toBe(false);
    expect(patch).toHaveBeenCalledTimes(1); expect(read).toHaveBeenCalledTimes(1); expect(report).toHaveBeenCalledWith(expect.stringContaining("Refresh"));
  });
});
