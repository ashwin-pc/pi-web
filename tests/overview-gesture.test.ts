import { afterEach, describe, expect, it, vi } from "vitest";
import { installOverviewGesture } from "../src/sessions/overviewGesture.js";

class Surface extends EventTarget {
  excluded = false;
  closest() { return this.excluded ? this : null; }
}
const cleanups: (() => void)[] = [];
function setup() {
  const document = new EventTarget(); vi.stubGlobal("document", document); vi.stubGlobal("Element", Surface);
  const install = (direction: "in" | "out" = "in") => { const surface = new Surface(); const action = vi.fn(); const cleanup = installOverviewGesture(surface as unknown as HTMLElement, action, direction); cleanups.push(cleanup); return { surface, action, cleanup }; };
  return { document, install };
}
function touch(target: EventTarget, kind: string, gap: number, touchTarget = target, count = 2) {
  const event = new Event(kind, { cancelable: true });
  Object.defineProperty(event, "touches", { value: Array.from({ length: count }, (_, i) => ({ clientX: 100 + i * gap, clientY: 100, target: touchTarget })) });
  target.dispatchEvent(event); return event.defaultPrevented;
}
function inward(surface: Surface) { touch(surface, "touchstart", 140); touch(surface, "touchmove", 50); }
afterEach(() => { cleanups.splice(0).forEach(cleanup => cleanup()); vi.unstubAllGlobals(); });

describe("overview touch claim ownership", () => {
  it("fresh all-new native contacts release stale mixed-target ownership even when IDs are reused", () => {
    const { install } = setup(); const old = install(), next = install(); inward(old.surface);
    const start = new Event("touchstart", { cancelable: true });
    const touches = [{ clientX: 100, clientY: 100, target: next.surface, identifier: 1 }, { clientX: 150, clientY: 100, target: next.surface, identifier: 2 }];
    Object.defineProperties(start, { touches: { value: touches }, changedTouches: { value: touches } });
    next.surface.dispatchEvent(start); touch(next.surface, "touchmove", 150);
    expect(next.action).not.toHaveBeenCalled(); touch(next.surface, "touchmove", 0); expect(next.action).toHaveBeenCalledTimes(1);
  });
  it("native primary contact starts a new sequence before an interrupted detached touchstart", () => {
    const { document, install } = setup(); const old = install(), next = install(); inward(old.surface);
    const secondary = new Event("pointerdown"); Object.defineProperties(secondary, { pointerType: { value: "touch" }, isPrimary: { value: false } }); document.dispatchEvent(secondary); inward(next.surface); expect(next.action).not.toHaveBeenCalled();
    const primary = new Event("pointerdown"); Object.defineProperties(primary, { pointerType: { value: "touch" }, isPrimary: { value: true } }); document.dispatchEvent(primary); inward(next.surface); expect(next.action).toHaveBeenCalledTimes(1);
  });
  it("releases a detached surface's claim on teardown without needing its missing document touchend", () => {
    const { install } = setup(); const old = install(); inward(old.surface); expect(old.action).toHaveBeenCalledTimes(1);
    old.cleanup(); const next = install(); inward(next.surface); expect(next.action).toHaveBeenCalledTimes(1);
  });
  it("a nonowner's cleanup cannot steal an active gesture claim", () => {
    const { install } = setup(); const owner = install(), bystander = install(); inward(owner.surface); bystander.cleanup();
    const next = install(); inward(next.surface); expect(next.action).not.toHaveBeenCalled();
    owner.cleanup(); inward(next.surface); expect(next.action).toHaveBeenCalledTimes(1);
  });
  it("touchcancel resets its owner's claim even with a remaining touch; zero-touch end also resets", () => {
    const { document, install } = setup(); const first = install(), next = install(); inward(first.surface);
    touch(document, "touchcancel", 0, first.surface, 1); inward(next.surface); expect(next.action).toHaveBeenCalledTimes(1);
    touch(document, "touchend", 0, next.surface, 0); inward(first.surface); expect(first.action).toHaveBeenCalledTimes(2);
  });
  it("leaves start, opposite and below-threshold native pinches unprevented", () => {
    const { install } = setup(); const { surface, action } = install();
    expect(touch(surface, "touchstart", 100)).toBe(false);
    expect(touch(surface, "touchmove", 150)).toBe(false); expect(action).not.toHaveBeenCalled();
    expect(touch(surface, "touchmove", 90)).toBe(false);
    expect(touch(surface, "touchmove", 60)).toBe(true); expect(action).toHaveBeenCalledTimes(1);
  });
  it("preserves Ctrl mouse-wheel and opposite trackpad zoom, claiming only the triggering fractional event", () => {
    const { install } = setup(); const { surface, action } = install();
    const wheel = (deltaY: number, deltaMode = 0) => { const event = new Event("wheel", { cancelable: true }); Object.defineProperties(event, { ctrlKey: { value: true }, deltaY: { value: deltaY }, deltaX: { value: 0 }, deltaMode: { value: deltaMode } }); surface.dispatchEvent(event); return event.defaultPrevented; };
    expect(wheel(90)).toBe(false); expect(wheel(-90)).toBe(false); expect(wheel(2.5,1)).toBe(false); expect(wheel(-2.5)).toBe(false); expect(action).not.toHaveBeenCalled();
    for(let index=0;index<32;index++) { expect(wheel(-2.5)).toBe(false); expect(wheel(2.5)).toBe(false); }
    expect(action).not.toHaveBeenCalled();
    expect(wheel(-2.5)).toBe(false);
    for(let index=0;index<31;index++) expect(wheel(2.5)).toBe(false);
    expect(wheel(2.5)).toBe(true); expect(action).toHaveBeenCalledTimes(1);
  });
  it("retains media exclusions, unchanged thresholds, and one action for an entire gesture", () => {
    const { install } = setup(); const { surface, action } = install(); const media = new Surface(); media.excluded = true;
    expect(touch(surface, "touchstart", 140, media)).toBe(false); touch(surface, "touchmove", 50, media); expect(action).not.toHaveBeenCalled();
    touch(surface, "touchstart", 140); touch(surface, "touchmove", 130); expect(action).not.toHaveBeenCalled();
    touch(surface, "touchmove", 50); touch(surface, "touchmove", 30); expect(action).toHaveBeenCalledTimes(1);
  });
});
