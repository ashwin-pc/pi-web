type WheelBurst = { mode: "app" | "native"; expires: number; distance: number; fired: boolean; direction?: "in" | "out" };
type TouchSequence = { mode: "pending" | "app" | "native"; fired: boolean; eligible: boolean; initial?: number; direction?: "in" | "out" };
const surfaces = new Map<AbortController, { surface: HTMLElement; direction: "in" | "out" }>();
let shared: AbortController | undefined;
let touchSequence: TouchSequence | undefined;
let touchGestureOwner: AbortController | undefined;
let touchTail: { controller: AbortController; sequence: TouchSequence; targets: WeakMap<EventTarget, AbortController> } | undefined;
let wheelBurst: WheelBurst | undefined;
let physicalControl = false;
let observed = new WeakSet<Event>();
let foldedWheel = new WeakSet<Event>();
const quietMs = 250;
const baselineScale = () => Math.abs((globalThis.visualViewport?.scale ?? 1) - 1) <= .01;
const excluded = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest("img, video, canvas, iframe, input, textarea, [contenteditable], .filePreview, .imagePreview, .attachment, a, .sessionInspector, .sessionActionsMenu, .sessionOverviewBuckets, button:not(.sessionLaneDrawerItem)"));
const within = (surface: HTMLElement, target: EventTarget | null) => target === surface || typeof Node !== "undefined" && target instanceof Node && surface.contains(target);
const distance = (touches: TouchList) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
function releaseTouchTail() { touchTail?.controller.abort(); touchTail = undefined; }
function freshTouchSequence() { releaseTouchTail(); touchSequence = undefined; touchGestureOwner = undefined; }
function nativeTouchSequence() { releaseTouchTail(); touchSequence = { mode: "native", fired: false, eligible: false }; touchGestureOwner = undefined; }
function endTouchContact(event: TouchEvent) {
  if (event.touches.length === 0) freshTouchSequence();
  else if (touchSequence?.mode === "app") touchSequence.eligible = false;
  else if (touchSequence?.mode === "pending") nativeTouchSequence();
}
function retainTouchTail(event: TouchEvent) {
  const sequence = touchSequence;
  if (sequence?.mode !== "app") return;
  if (touchTail?.sequence !== sequence) {
    releaseTouchTail();
    touchTail = { controller: new AbortController(), sequence, targets: new WeakMap() };
  }
  const tail = touchTail;
  // Active contact targets may detach during navigation. Each prevent-only sink
  // retires as soon as its last contact ends; replacements never restore action
  // eligibility, and cannot accumulate references to ended targets.
  for (const target of new Set(Array.from(event.touches, touch => touch.target))) {
    if (tail.targets.has(target)) continue;
    const owner = new AbortController(); const signal = owner.signal;
    tail.targets.set(target, owner);
    tail.controller.signal.addEventListener("abort", () => owner.abort(), { once: true, signal });
    target.addEventListener("touchmove", event => { if (touchSequence === sequence) observeTouchMove(event as TouchEvent); }, { capture: true, passive: false, signal });
    target.addEventListener("touchend", event => {
      const contactEnd = event as TouchEvent;
      if (touchSequence === sequence) endTouchContact(contactEnd);
      if (!Array.from(contactEnd.touches).some(touch => touch.target === target)) { owner.abort(); tail.targets.delete(target); }
    }, { capture: true, signal });
    target.addEventListener("touchcancel", event => { if (touchSequence !== sequence) return; if ((event as TouchEvent).touches.length === 0) freshTouchSequence(); else nativeTouchSequence(); }, { capture: true, signal });
  }
}
function observeTouchStart(event: TouchEvent) {
  if (observed.has(event)) return;
  observed.add(event);
  if (event.touches.length === event.changedTouches?.length) freshTouchSequence();
  touchSequence ??= { mode: "pending", fired: false, eligible: true };
  if (touchSequence.mode === "native") return;
  if (!event.cancelable || !baselineScale() || event.defaultPrevented) { nativeTouchSequence(); return; }
  if (touchSequence.mode === "app") { touchSequence.eligible = false; retainTouchTail(event); event.preventDefault(); return; }
  const contacts = Array.from(event.touches);
  const candidate = [...surfaces].find(([, entry]) => contacts.every(touch => within(entry.surface, touch.target)));
  if (contacts.length > 2 || excluded(event.target) || contacts.some(touch => excluded(touch.target)) || !candidate) { nativeTouchSequence(); return; }
  if (contacts.length === 2) {
    touchSequence.initial = distance(event.touches); touchSequence.direction = candidate[1].direction;
    touchGestureOwner = candidate[0];
  }
  // Start remains pending. Reserve ambiguous two-contact movement before
  // browser default, so sensor jitter cannot permanently reject a real pinch.
}
function observeTouchMove(event: TouchEvent) {
  if (observed.has(event)) return;
  observed.add(event);
  if (!touchSequence || touchSequence.mode === "native") return;
  if (!event.cancelable || !baselineScale()) { nativeTouchSequence(); return; }
  if (touchSequence.mode === "pending") {
    const initial = touchSequence.initial;
    if (!touchSequence.eligible || event.defaultPrevented || !touchGestureOwner || initial === undefined || event.touches.length !== 2) { nativeTouchSequence(); return; }
    const delta = (touchSequence.direction === "in" ? -1 : 1) * (distance(event.touches) - initial);
    // Real contacts often report translation or subpixel jitter before their
    // distance changes. Reserve that undecided prefix rather than irrevocably
    // handing the sequence to browser zoom. Single-contact scrolling never
    // reaches this branch; clear opposite intent still stays native.
    if (Math.abs(delta) <= 1) { event.preventDefault(); return; }
    if (delta < 0) { nativeTouchSequence(); return; }
    touchSequence.mode = "app";
    retainTouchTail(event);
  }
  event.preventDefault();
}
function observeWheel(event: WheelEvent) {
  if (observed.has(event)) return;
  observed.add(event);
  const now = performance.now();
  if (!wheelBurst || now >= wheelBurst.expires) {
    const signature = event.ctrlKey && event.deltaMode === 0 && Number.isFinite(event.deltaY) && !Number.isInteger(event.deltaY) && Math.abs(event.deltaY) <= 12 && event.deltaX === 0;
    const entry = [...surfaces.values()].find(entry => within(entry.surface, event.target));
    const matchingDirection = entry && event.deltaY * (entry.direction === "in" ? 1 : -1) > 0;
    wheelBurst = { mode: !physicalControl && signature && matchingDirection && baselineScale() && event.cancelable && !event.defaultPrevented && !excluded(event.target) ? "app" : "native", expires: now + quietMs, distance: 0, fired: false };
  }
  // Observe ALL wheel events at the document boundary, including outside/media
  // and ordinary scrolling. Native admission can never upgrade before quiet.
  wheelBurst.expires = now + quietMs;
  if (wheelBurst.mode === "native") return;
  if (!event.ctrlKey || !event.cancelable || !baselineScale() || physicalControl) { wheelBurst.mode = "native"; wheelBurst.distance = 0; return; }
  event.preventDefault(); // Own the FIRST event and the whole admitted app tail.
}
function installSharedObservers() {
  if (shared) return;
  shared = new AbortController(); const signal = shared.signal;
  document.addEventListener("keydown", event => { if (event.isTrusted && event.key === "Control") physicalControl = true; }, { capture: true, signal });
  document.addEventListener("keyup", event => { if (event.isTrusted && event.key === "Control") physicalControl = event.ctrlKey; }, { capture: true, signal });
  globalThis.addEventListener?.("blur", () => { physicalControl = false; if (wheelBurst) wheelBurst.mode = "native"; nativeTouchSequence(); }, { signal });
  document.addEventListener("pointerdown", event => { if (event.pointerType === "touch" && event.isPrimary) freshTouchSequence(); }, { capture: true, signal });
  document.addEventListener("touchstart", observeTouchStart, { capture: true, passive: false, signal });
  document.addEventListener("touchmove", observeTouchMove, { capture: true, passive: false, signal });
  document.addEventListener("touchend", endTouchContact, { capture: true, signal });
  document.addEventListener("touchcancel", event => { if (event.touches.length === 0) freshTouchSequence(); else nativeTouchSequence(); }, { capture: true, signal });
  document.addEventListener("wheel", observeWheel, { capture: true, passive: false, signal });
}

/** Original baseline app-pinch surfaces: ambiguous two-contact movement is
 * reserved until direction is clear, independently of the later action threshold.
 * Opposite movement, media/inputs and zoomed/unclaimable sequences stay native. Wheel has
 * no reliable device ID; observed physical Control is native, but a key pressed
 * outside the page is unobservable. visualViewport.scale is pinch scale, not
 * desktop browser-menu zoom. Browser menu/key zoom remains available. */
export function installOverviewGesture(surface: HTMLElement, action: () => void, direction: "in" | "out" = "in", onProgress?: (fraction: number) => void) {
  const controller = new AbortController(); const signal = controller.signal;
  surfaces.set(controller, { surface, direction }); installSharedObservers();
  surface.addEventListener("touchstart", event => {
    observeTouchStart(event);
    if (touchSequence?.mode === "pending" && event.defaultPrevented) nativeTouchSequence();
  }, { passive: false, signal });
  surface.addEventListener("touchmove", event => {
    observeTouchMove(event);
    const initial = touchSequence?.initial;
    if (initial === undefined || event.touches.length !== 2 || touchSequence?.mode !== "app" || touchGestureOwner !== controller) return;
    const delta = (direction === "in" ? -1 : 1) * (distance(event.touches) - initial);
    // Returning from overview is a lighter-weight intent than entering it.
    // Keep a jitter floor and proportional travel for widely spaced contacts,
    // but require half as much outward travel; inward admission is unchanged.
    const threshold = direction === "out" ? Math.max(12, initial * .1) : Math.max(24, initial * .2);
    // How far the fingers have come toward the threshold, for a caller that shows it; 0 again once it fires or the fingers lift.
    if (touchSequence.eligible && !touchSequence.fired) onProgress?.(delta >= threshold ? 0 : Math.max(0, delta / threshold));
    if (touchSequence.eligible && !touchSequence.fired && delta >= threshold) { touchSequence.fired = true; action(); }
  }, { passive: false, signal });
  if (onProgress) for (const kind of ["touchend", "touchcancel"] as const) surface.addEventListener(kind, () => onProgress(0), { passive: true, signal });
  surface.addEventListener("wheel", event => {
    observeWheel(event);
    const burst = wheelBurst;
    if (foldedWheel.has(event)) return;
    foldedWheel.add(event);
    if (burst?.mode !== "app" || burst.fired || excluded(event.target)) return;
    if (burst.direction !== direction) { burst.distance = 0; burst.direction = direction; }
    const delta = event.deltaY * (direction === "in" ? 1 : -1);
    if (delta <= 0) { burst.distance = 0; return; }
    burst.distance += delta;
    if (burst.distance >= 80) { burst.fired = true; action(); }
  }, { passive: false, signal });
  return () => {
    if (signal.aborted) return;
    controller.abort();
    surfaces.delete(controller);
    if (touchGestureOwner === controller) { if (touchSequence?.mode === "pending") nativeTouchSequence(); else touchGestureOwner = undefined; }
    // Admission/fired latches survive surface handoff; messages stay installed.
    // Only final disposal clears shared state and releases all document hooks.
    if (surfaces.size === 0) { shared?.abort(); shared = undefined; freshTouchSequence(); wheelBurst = undefined; physicalControl = false; observed = new WeakSet(); foldedWheel = new WeakSet(); }
  };
}
