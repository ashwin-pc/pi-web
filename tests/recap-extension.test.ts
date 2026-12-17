import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import recapExtension from "../examples/pi-web-extensions/recap.js";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-05-20T12:00:00Z");
const CHIP = { suggestions: [{ label: "Catch me up", prompt: "Catch me up on this session: what we set out to do, what is done, and what is still open or waiting on me. Keep it short." }] };
const EMPTY = { suggestions: [] };
function message(id: string, timestamp: unknown, parentId: string | null = null, role = "user") {
  return { type: "message", id, parentId, timestamp: new Date(NOW).toISOString(), message: { role, content: "Hello", timestamp } };
}
function harness(slots = ["composer-suggestion"], kinds = ["rendered"]) {
  const handlers = new Map<string, Function>();
  let branch: any[] = [message("old", NOW - 4 * HOUR)];
  const values: Record<string, unknown> = {};
  const web = {
    capabilities: { slots, kinds },
    contribute: vi.fn(), update: vi.fn(),
    registerSettings: vi.fn(async (_schema: any) => {}),
    getSettings: vi.fn(async () => ({ values })),
  };
  const modelRegistry = { streamSimple: vi.fn(), complete: vi.fn() };
  const ctx = { ui: { web }, sessionManager: { getBranch: () => branch }, modelRegistry };
  recapExtension({ on: (event: string, handler: Function) => handlers.set(event, handler) } as any);
  return {
    web, values, modelRegistry,
    setBranch: (next: any[]) => { branch = next; },
    event: (name: string) => handlers.get(name)!({}, ctx),
    start: () => handlers.get("session_start")!({}, ctx),
    stop: () => handlers.get("session_shutdown")!({}, ctx),
    pull: () => web.contribute.mock.calls.find(call => call[1])![1].render({ action: "suggest" }),
    change: (value: unknown) => {
      values.catchUpAfterHours = value;
      web.registerSettings.mock.calls[0][0].onChange(values, { sessionId: "session" });
    },
  };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("opt-in Recap prompt chip", () => {
  it("has no factory side effects and capability-checks both the slot and kind", async () => {
    const h = harness();
    expect(h.web.contribute).not.toHaveBeenCalled();
    expect(h.web.registerSettings).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    for (const old of [harness([]), harness(undefined, [])]) {
      await old.start(); old.stop();
      expect(old.web.contribute).not.toHaveBeenCalled();
      expect(old.web.registerSettings).not.toHaveBeenCalled();
    }
    await h.start();
    expect(h.web.contribute).toHaveBeenCalledWith("recap.chip", expect.objectContaining({ slot: "composer-suggestion", kind: "rendered", title: "Recap" }));
    expect(h.web.registerSettings).toHaveBeenCalledWith(expect.objectContaining({
      id: "recap.settings", title: "Recap", schemaVersion: 1,
      fields: [expect.objectContaining({ key: "catchUpAfterHours", type: "number", default: 4, min: 0, max: 8760 })],
    }));
    expect(h.pull()).toEqual(CHIP);
    h.stop();
    expect(h.web.contribute).toHaveBeenLastCalledWith("recap.chip", undefined);
  });

  it.each([NOW - 4 * HOUR, String(NOW - 4 * HOUR), new Date(NOW - 4 * HOUR).toISOString()])
  ("accepts the actual latest message timestamp: %s", async timestamp => {
    const h = harness(); h.setBranch([message("latest", timestamp)]); await h.start();
    expect(h.pull()).toEqual(CHIP);
  });

  it.each([undefined, null, "", "  ", "not a date", NaN, Infinity, {}, false])
  ("never falls back to an older message or entry timestamp for unusable newest timestamp: %s", async timestamp => {
    const h = harness();
    h.setBranch([message("old", NOW - 100 * HOUR), message("latest", timestamp, "old")]);
    await h.start(); expect(h.pull()).toEqual(EMPTY);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not offer a chip or timer for an empty session", async () => {
    const h = harness(); h.setBranch([]); await h.start();
    expect(h.pull()).toEqual(EMPTY); expect(vi.getTimerCount()).toBe(0);
  });

  it("uses the default, whole-hour thresholds, limits, and Never without model work", async () => {
    const h = harness(); await h.start();
    expect(h.pull()).toEqual(CHIP);
    h.change(5); expect(h.pull()).toEqual(EMPTY);
    h.change(3.6); expect(h.pull()).toEqual(CHIP);
    h.change(0); expect(h.pull()).toEqual(EMPTY); expect(vi.getTimerCount()).toBe(0);
    h.change(-1); expect(h.pull()).toEqual(EMPTY);
    h.change(undefined); expect(h.pull()).toEqual(CHIP);
    h.change(Infinity); expect(h.pull()).toEqual(CHIP);
    h.setBranch([message("old", NOW - 8760 * HOUR)]);
    h.change(99999); expect(h.pull()).toEqual(CHIP);
    expect(h.modelRegistry.streamSimple).not.toHaveBeenCalled();
    expect(h.modelRegistry.complete).not.toHaveBeenCalled();
  });

  it("recomputes and invalidates immediately when settings change, clearing prior timers", async () => {
    const h = harness(); h.setBranch([message("recent", NOW - HOUR)]); await h.start();
    expect(h.pull()).toEqual(EMPTY); expect(vi.getTimerCount()).toBe(1);
    h.change(1); expect(h.web.update).toHaveBeenLastCalledWith("recap.chip");
    expect(h.pull()).toEqual(CHIP); expect(vi.getTimerCount()).toBe(0);
    h.change(8); expect(h.pull()).toEqual(EMPTY); expect(vi.getTimerCount()).toBe(1);
    h.change(0); expect(h.pull()).toEqual(EMPTY); expect(vi.getTimerCount()).toBe(0);
  });

  it("uses the current branch on every pull and refreshes on agent/branch/compaction events", async () => {
    const h = harness(); await h.start(); expect(h.pull()).toEqual(CHIP);
    for (const name of ["agent_end", "session_tree", "session_compact"]) {
      h.setBranch([message("new-leaf", Date.now())]); h.event(name);
      expect(h.web.update).toHaveBeenLastCalledWith("recap.chip");
      expect(h.pull()).toEqual(EMPTY); expect(vi.getTimerCount()).toBe(1);
      h.setBranch([message("old-leaf", NOW - 4 * HOUR)]);
      expect(h.pull()).toEqual(CHIP); expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("ignores state-only entries, hidden messages, and context edits, but counts visible custom messages", async () => {
    const h = harness();
    const old = message("old", NOW - 4 * HOUR);
    const hidden = { type: "custom_message", id: "hidden", parentId: "old", timestamp: new Date(NOW).toISOString(), customType: "internal", content: "state", display: false };
    const edit = { type: "context_edit", id: "edit", parentId: "hidden", timestamp: new Date(NOW).toISOString(), targetId: "old", replacement: null };
    h.setBranch([old, hidden, edit]); await h.start(); expect(h.pull()).toEqual(CHIP);
    h.setBranch([old, { ...hidden, display: true }]);
    expect(h.pull()).toEqual(EMPTY);
  });

  it("invalidates precisely at the stale crossing and does not keep the process alive", async () => {
    const h = harness(); h.setBranch([message("recent", NOW - 4 * HOUR + 100)]); await h.start();
    expect(h.pull()).toEqual(EMPTY); expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(99); expect(h.web.update).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.web.update).toHaveBeenCalledWith("recap.chip"); expect(h.pull()).toEqual(CHIP);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds long timers and cancels them on shutdown without later updates", async () => {
    const h = harness(); h.values.catchUpAfterHours = 8760; h.setBranch([message("now", NOW)]);
    const schedule = vi.spyOn(globalThis, "setTimeout");
    await h.start();
    expect(schedule.mock.calls.at(-1)?.[1]).toBe(2_147_483_647);
    const handle = schedule.mock.results.at(-1)?.value;
    if (typeof handle?.hasRef === "function") expect(handle.hasRef()).toBe(false);
    await vi.advanceTimersByTimeAsync(2_147_483_647);
    expect(h.pull()).toEqual(EMPTY); expect(vi.getTimerCount()).toBe(1);
    h.web.update.mockClear(); h.stop(); h.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(8760 * HOUR);
    expect(h.web.update).not.toHaveBeenCalled(); expect(h.pull()).toEqual(EMPTY);
    schedule.mockRestore();
  });
});
