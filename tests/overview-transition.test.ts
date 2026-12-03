import { afterEach, describe, expect, it, vi } from "vitest";
import { createOverviewTransition, overviewTransformOrigin } from "../src/sessions/overviewTransition.js";

function element() {
  const properties = new Map<string, { value: string; priority: string }>();
  const classes = new Set<string>();
  return {
    animate: vi.fn(() => ({ pause: vi.fn(), play: vi.fn(), cancel: vi.fn(), finished: new Promise<void>(() => {}) })),
    getBoundingClientRect: vi.fn(() => ({ left: 10, top: 20, right: 210, bottom: 320, width: 200, height: 300 })),
    style: { get viewTransitionName() { return properties.get("view-transition-name")?.value || ""; }, getPropertyValue: (key: string) => properties.get(key)?.value || "", getPropertyPriority: (key: string) => properties.get(key)?.priority || "", setProperty: (key: string, value: string, priority: string) => properties.set(key, { value, priority }) },
    classList: { add: (key: string) => classes.add(key), remove: (key: string) => classes.delete(key), contains: (key: string) => classes.has(key) }, dataset: {} as Record<string, string>,
  } as unknown as HTMLElement;
}
function deferred() { let resolve!: () => void; let reject!: (error: Error) => void; const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function setup(reduced = false, supported = true) {
  const root = element(), messages = element(), panel = element();
  const calls: { apply: () => void; ready: ReturnType<typeof deferred>; done: ReturnType<typeof deferred>; finished: ReturnType<typeof deferred>; skip: ReturnType<typeof vi.fn> }[] = [];
  const start = vi.fn((apply: () => void) => {
    const call = { apply, ready: deferred(), done: deferred(), finished: deferred(), skip: vi.fn() }; calls.push(call);
    return { ready: call.ready.promise, updateCallbackDone: call.done.promise, finished: call.finished.promise, skipTransition: call.skip };
  });
  const listeners = new Map<string, Set<() => void>>();
  const addEventListener = (type: string, callback: () => void) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(callback); };
  const removeEventListener = (type: string, callback: () => void) => listeners.get(type)?.delete(callback);
  vi.stubGlobal("document", { documentElement: root, querySelector: () => panel, startViewTransition: supported ? start : undefined, addEventListener, removeEventListener });
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  vi.stubGlobal("reportError", vi.fn());
  return { root, messages, panel, calls, start, listeners, helper: createOverviewTransition(messages) };
}
afterEach(() => vi.unstubAllGlobals());
describe("overview focus transition lifecycle", () => {
  it("rejects a deferred visual callback after a newer canonical navigation", () => {
    const { messages, calls } = setup(); let owner = 1;
    const helper = createOverviewTransition(messages, () => owner); const update = vi.fn();
    helper.run("overview", update); owner++; calls[0].apply(); helper.flush();
    expect(update).not.toHaveBeenCalled(); expect(calls[0].skip).toHaveBeenCalled();
  });
  it("projects a viewport anchor into captured bounds without morphing surface geometry", () => {
    expect(overviewTransformOrigin({ x: 180, y: 240 }, { left: 20, top: 80, width: 600, height: 400 })).toBe("160px 160px");
    expect(overviewTransformOrigin({ x: 180, y: 240 }, { left: 0, top: 0, width: 1000, height: 800 })).toBe("180px 240px");
    expect(overviewTransformOrigin(undefined, { left: 20, top: 80, width: 600, height: 400 })).toBe("50% 50%");
  });
  it("measures opening anchor only after synchronous mounting and restores prior custom-property priority", async () => {
    const { helper, calls, root, panel } = setup(); root.style.setProperty("--overview-outgoing-origin", "prior", "important");
    const update = vi.fn(); const anchor = vi.fn(() => { expect(update).toHaveBeenCalledTimes(1); return { x: 180, y: 240 }; });
    helper.run("overview", update, anchor); expect(anchor).not.toHaveBeenCalled(); calls[0].apply();
    expect(root.style.getPropertyValue("--overview-outgoing-origin")).toBe("170px 220px");
    expect(vi.mocked(panel.animate).mock.calls[0][0]).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    calls[0].finished.resolve(); await calls[0].finished.promise; await Promise.resolve(); await Promise.resolve();
    expect(root.style.getPropertyValue("--overview-outgoing-origin")).toBe("prior"); expect(root.style.getPropertyPriority("--overview-outgoing-origin")).toBe("important");
  });
  it("restores a preexisting origin on replacement and ready rejection without stale cleanup overwriting the next origin", async () => {
    const { helper, calls, root } = setup(); root.style.setProperty("--overview-outgoing-origin", "prior-origin", "important");
    helper.run("overview", () => {}, () => ({ x: 70, y: 90 })); calls[0].apply();
    helper.run("session", () => {}, () => ({ x: 110, y: 130 }));
    expect(root.style.getPropertyValue("--overview-outgoing-origin")).toBe("prior-origin"); calls[1].apply();
    calls[0].finished.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(root.style.getPropertyValue("--overview-outgoing-origin")).toBe("100px 110px");
    calls[1].ready.reject(new Error("skipped")); calls[1].finished.resolve(); await calls[1].finished.promise; await Promise.resolve(); await Promise.resolve();
    expect(root.style.getPropertyValue("--overview-outgoing-origin")).toBe("prior-origin"); expect(root.style.getPropertyPriority("--overview-outgoing-origin")).toBe("important");
  });
  it("retains the explicit closing anchor before removal and never reuses an earlier anchor on fallback", () => {
    const { helper, calls, root, messages } = setup(); const update = vi.fn();
    const anchor = vi.fn(() => { expect(update).not.toHaveBeenCalled(); return { x: 70, y: 90 }; });
    helper.run("session", update, anchor); expect(anchor).toHaveBeenCalledTimes(1); calls[0].apply();
    expect(root.style.getPropertyValue("--overview-outgoing-origin")).toBe("60px 70px");
    expect(vi.mocked(messages.animate).mock.calls[0][0]).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    helper.run("overview", () => {}, () => undefined); calls[1].apply();
    expect(root.style.getPropertyValue("--overview-outgoing-origin")).toBe("50% 50%");
  });
  it.each([[false, false], [true, true]])("updates immediately without snapshots (reduced=%s supported=%s)", (reduced, supported) => {
    const { helper, start } = setup(reduced, supported); const update = vi.fn(); helper.run("overview", update); expect(update).toHaveBeenCalledTimes(1); expect(start).not.toHaveBeenCalled();
  });
  it("uses separate geometry-independent sources and never awaits the mutation's network work", async () => {
    const { helper, calls, messages, panel, root } = setup(); const network = deferred();
    const update = vi.fn(() => { void network.promise; }); helper.run("overview", update);
    expect(messages.style.viewTransitionName).toBe("overview-conversation"); expect(update).not.toHaveBeenCalled();
    expect(calls[0].apply()).toBeUndefined(); expect(update).toHaveBeenCalledTimes(1);
    expect(messages.style.viewTransitionName).toBe("none"); expect(panel.style.viewTransitionName).toBe("");
    calls[0].finished.resolve(); await calls[0].finished.promise; await Promise.resolve(); await Promise.resolve();
    expect(root.classList.contains("overviewFocusTransition")).toBe(false); expect(panel.style.viewTransitionName).toBe(""); network.resolve();
  });
  it("flushes each rapid intent exactly once and stale completion cannot clean newer styles", async () => {
    const { helper, calls, root, panel } = setup(); const first = vi.fn(), second = vi.fn();
    helper.run("overview", first); helper.run("session", second);
    expect(first).toHaveBeenCalledTimes(1); expect(calls[0].skip).toHaveBeenCalledTimes(1);
    calls[0].apply(); expect(first).toHaveBeenCalledTimes(1);
    calls[0].finished.resolve(); await calls[0].finished.promise; await Promise.resolve(); await Promise.resolve();
    expect(root.dataset.overviewDirection).toBe("session"); expect(panel.style.viewTransitionName).toBe("overview-panel");
    helper.flush(); calls[1].apply(); expect(second).toHaveBeenCalledTimes(1);
  });
  it("handles skipped ready and reports canonical callback failures without retry", async () => {
    const { helper, calls } = setup(); const update = vi.fn(() => { throw new Error("mutation failed"); });
    helper.run("session", update); expect(() => calls[0].apply()).toThrow("mutation failed");
    calls[0].ready.reject(new Error("skipped")); calls[0].done.reject(new Error("mutation failed")); calls[0].finished.reject(new Error("skipped"));
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(1); expect(reportError).toHaveBeenCalledTimes(1);
  });
  it("never starts a superseded or input-canceled incoming animation from a late ready callback", async () => {
    const { helper, calls, panel, messages, listeners } = setup(); helper.run("overview", () => {}); calls[0].apply();
    const animation = vi.mocked(panel.animate).mock.results[0].value;
    [...listeners.get("keydown")!][0](); calls[0].ready.resolve(); await Promise.resolve();
    expect(animation.cancel).toHaveBeenCalled(); expect(animation.play).not.toHaveBeenCalled();
    helper.run("session", () => {}); calls[1].apply();
    const superseded = vi.mocked(messages.animate).mock.results[0].value;
    helper.run("overview", () => {});
    calls[1].ready.resolve(); await Promise.resolve(); expect(superseded.play).not.toHaveBeenCalled(); expect(superseded.cancel).toHaveBeenCalled();
  });
  it("cancels live incoming immediately on ready rejection, without waiting for native finished", async () => {
    const { helper, calls, panel } = setup(); helper.run("overview", () => {}); calls[0].apply();
    const animation = vi.mocked(panel.animate).mock.results[0].value;
    calls[0].ready.reject(new Error("skipped")); await Promise.resolve();
    expect(animation.cancel).toHaveBeenCalled(); expect(animation.play).not.toHaveBeenCalled();
  });
  it("restores ownership after live animation creation fails, reports the error and allows a healthy next transition", async () => {
    const { helper, calls, panel, root, listeners } = setup(); const failure = new Error("animation failed");
    vi.mocked(panel.animate).mockImplementationOnce(() => { throw failure; }); const update = vi.fn(); helper.run("overview", update);
    expect(() => calls[0].apply()).toThrow(failure); calls[0].done.reject(failure); await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(1); expect(reportError).toHaveBeenCalledWith(failure);
    expect(root.classList.contains("overviewFocusTransition")).toBe(false); expect([...listeners.values()].every(set => set.size === 0)).toBe(true);
    const next = vi.fn(); helper.run("overview", next); calls[1].apply(); expect(next).toHaveBeenCalledTimes(1);
  });
  it("interrupts only its own generation, flushing once and removing listeners without consuming events", () => {
    const { helper, calls, listeners } = setup(); const update = vi.fn(); helper.run("overview", update);
    const interrupt = [...listeners.get("keydown")!][0]; interrupt(); calls[0].apply();
    expect(update).toHaveBeenCalledTimes(1); expect(calls[0].skip).toHaveBeenCalledTimes(1);
    expect([...listeners.values()].every(set => set.size === 0)).toBe(true);
    helper.run("session", () => {}); interrupt(); expect(calls[1].skip).not.toHaveBeenCalled();
  });
  it("cleans interruption listeners and skips if a pending canonical mutation throws", () => {
    const { helper, calls, listeners } = setup(); helper.run("overview", () => { throw new Error("canonical failure"); });
    expect(() => [...listeners.get("pointerdown")!][0]()).toThrow("canonical failure");
    expect(calls[0].skip).toHaveBeenCalledTimes(1); expect([...listeners.values()].every(set => set.size === 0)).toBe(true);
  });
  it("restores all prior state even when native API and fallback mutation both throw, then stays usable", () => {
    const { helper, start, messages, root, calls } = setup();
    messages.style.setProperty("view-transition-name", "prior", "important"); root.classList.add("overviewFocusTransition"); root.dataset.overviewDirection = "previous";
    start.mockImplementationOnce(() => { throw new Error("API failed"); });
    const failure = new Error("canonical mutation failed"); const update = vi.fn(() => { throw failure; });
    expect(() => helper.run("overview", update)).toThrow(failure); expect(update).toHaveBeenCalledTimes(1);
    expect(messages.style.viewTransitionName).toBe("prior"); expect(messages.style.getPropertyPriority("view-transition-name")).toBe("important");
    expect(root.classList.contains("overviewFocusTransition")).toBe(true); expect(root.dataset.overviewDirection).toBe("previous");
    const next = vi.fn(); helper.run("overview", next); calls[0].apply(); expect(next).toHaveBeenCalledTimes(1);
  });
  it("falls back on a synchronous native API error and preserves prior styles/classes", () => {
    const { helper, start, messages, root } = setup(); messages.style.setProperty("view-transition-name", "prior", "important"); root.classList.add("overviewFocusTransition"); root.dataset.overviewDirection = "previous";
    start.mockImplementation(() => { throw new Error("API unavailable"); }); const update = vi.fn(); helper.run("overview", update);
    expect(update).toHaveBeenCalledTimes(1); expect(messages.style.viewTransitionName).toBe("prior"); expect(root.classList.contains("overviewFocusTransition")).toBe(true); expect(root.dataset.overviewDirection).toBe("previous");
  });
});
