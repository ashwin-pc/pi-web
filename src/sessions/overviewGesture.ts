type WheelBurst = { mode: "app" | "native"; expires: number; distance: number; fired: boolean; direction?: "in" | "out" };
type TouchSequence = { mode: "pending" | "app" | "native"; fired: boolean };
const surfaces = new Map<HTMLElement, number>();
let shared: AbortController | undefined;
let touchSequence: TouchSequence | undefined;
let touchGestureOwner: AbortController | undefined;
let wheelBurst: WheelBurst | undefined;
let physicalControl = false;
let observed = new WeakSet<Event>();
let foldedWheel = new WeakSet<Event>();
const quietMs = 250;
const baselineScale = () => Math.abs((globalThis.visualViewport?.scale ?? 1) - 1) <= .01;
const excluded = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest("img, video, canvas, iframe, input, textarea, [contenteditable], .filePreview, .imagePreview, .attachment, a, .sessionInspector, .sessionActionsMenu, .sessionOverviewBuckets, button:not(.sessionLaneDrawerItem)"));
const within = (surface: HTMLElement, target: EventTarget | null) => target === surface || typeof Node !== "undefined" && target instanceof Node && surface.contains(target);
function freshTouchSequence() { touchSequence = undefined; touchGestureOwner = undefined; }
function nativeTouchSequence() { touchSequence = { mode: "native", fired: false }; touchGestureOwner = undefined; }
function observeTouchStart(event: TouchEvent) {
  if (observed.has(event)) return;
  observed.add(event);
  if (event.touches.length === event.changedTouches?.length) freshTouchSequence();
  touchSequence ??= { mode: "pending", fired: false };
  if (touchSequence.mode === "native") return;
  if (!event.cancelable || !baselineScale() || event.defaultPrevented) { nativeTouchSequence(); return; }
  if (touchSequence.mode === "app") { event.preventDefault(); return; }
  const contacts = Array.from(event.touches);
  if (contacts.length > 2 || excluded(event.target) || contacts.some(touch => excluded(touch.target)) || ![...surfaces.keys()].some(surface => contacts.every(touch => within(surface, touch.target)))) nativeTouchSequence();
}
function observeTouchMove(event: TouchEvent) {
  if (observed.has(event)) return;
  observed.add(event);
  if (touchSequence?.mode !== "app") { if (touchSequence?.mode === "pending") nativeTouchSequence(); return; }
  if (!event.cancelable || !baselineScale()) { nativeTouchSequence(); return; }
  event.preventDefault();
}
function observeWheel(event: WheelEvent) {
  if (observed.has(event)) return;
  observed.add(event);
  const now = performance.now();
  if (!wheelBurst || now >= wheelBurst.expires) {
    const signature = event.ctrlKey && event.deltaMode === 0 && Number.isFinite(event.deltaY) && !Number.isInteger(event.deltaY) && Math.abs(event.deltaY) <= 12 && event.deltaX === 0;
    const inside = [...surfaces.keys()].some(surface => within(surface, event.target));
    wheelBurst = { mode: !physicalControl && signature && inside && baselineScale() && event.cancelable && !event.defaultPrevented && !excluded(event.target) ? "app" : "native", expires: now + quietMs, distance: 0, fired: false };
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
  document.addEventListener("touchend", event => { if (event.touches.length === 0) freshTouchSequence(); }, { capture: true, signal });
  document.addEventListener("touchcancel", event => { if (event.touches.length === 0) freshTouchSequence(); else nativeTouchSequence(); }, { capture: true, signal });
  document.addEventListener("wheel", observeWheel, { capture: true, passive: false, signal });
}

/** Original baseline app-pinch surfaces: ownership precedes native zoom, not its
 * threshold. Media/inputs and zoomed/unclaimable sequences stay native. Wheel has
 * no reliable device ID; observed physical Control is native, but a key pressed
 * outside the page is unobservable. visualViewport.scale is pinch scale, not
 * desktop browser-menu zoom. Browser menu/key zoom remains available. */
export function installOverviewGesture(surface: HTMLElement, action: () => void, direction: "in" | "out" = "in") {
  const controller = new AbortController(); const signal = controller.signal;
  surfaces.set(surface, (surfaces.get(surface) ?? 0) + 1); installSharedObservers();
  let initial = 0;
  const distance = (touches: TouchList) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  surface.addEventListener("touchstart", event => {
    observeTouchStart(event);
    initial = 0;
    if (touchSequence?.mode === "pending" && event.defaultPrevented) { nativeTouchSequence(); return; }
    if (touchSequence?.mode !== "pending" || event.touches.length !== 2 || !Array.from(event.touches).every(touch => within(surface, touch.target))) return;
    initial = distance(event.touches);
    touchSequence.mode = "app"; touchGestureOwner = controller;
    event.preventDefault();
  }, { passive: false, signal });
  surface.addEventListener("touchmove", event => {
    observeTouchMove(event);
    if (!initial || event.touches.length !== 2 || touchSequence?.mode !== "app" || touchGestureOwner !== controller) { initial = 0; return; }
    const delta = (direction === "in" ? -1 : 1) * (distance(event.touches) - initial);
    if (!touchSequence.fired && delta >= Math.max(24, initial * .2)) { touchSequence.fired = true; action(); }
  }, { passive: false, signal });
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
    const remaining = (surfaces.get(surface) ?? 1) - 1;
    if (remaining) surfaces.set(surface, remaining); else surfaces.delete(surface);
    if (touchGestureOwner === controller) touchGestureOwner = undefined;
    // Admission/fired latches survive surface handoff; messages stay installed.
    // Only final disposal clears shared state and releases all document hooks.
    if (surfaces.size === 0) { shared?.abort(); shared = undefined; freshTouchSequence(); wheelBurst = undefined; physicalControl = false; observed = new WeakSet(); foldedWheel = new WeakSet(); }
  };
}
