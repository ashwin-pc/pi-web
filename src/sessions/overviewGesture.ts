let touchGestureOwner: AbortController | undefined;
let lastWheelAction = -Infinity;

/** Scoped pinch only: native scroll/media zoom stay untouched. Returns listener cleanup. */
export function installOverviewGesture(surface: HTMLElement, action: () => void, direction: "in" | "out" = "in") {
  const controller = new AbortController();
  const signal = controller.signal;
  let initial = 0;
  let fired = false;
  let wheelDistance = 0;
  let wheelTimer: ReturnType<typeof setTimeout> | undefined;
  const excluded = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest("img, video, canvas, iframe, input, textarea, [contenteditable], .filePreview, .imagePreview, .attachment, a, .sessionInspector, .sessionActionsMenu, .sessionOverviewBuckets, button:not(.sessionLaneDrawerItem)"));
  const distance = (touches: TouchList) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  const fire = () => { fired = true; action(); };
  // Native primary touch pointerdown proves the start of a new contact set,
  // even when transition interruption detaches its target before touchstart.
  document.addEventListener("pointerdown", event => {
    if (event.pointerType === "touch" && event.isPrimary) touchGestureOwner = undefined;
  }, { capture: true, signal });
  surface.addEventListener("touchstart", (event) => {
    initial = 0; fired = false;
    // A start whose entire active set is newly changed proves a new native
    // sequence, even if detached prior targets swallowed their terminal ends.
    // IDs can be reused; DOM connectivity is not sequence evidence.
    if (touchGestureOwner && event.changedTouches?.length === event.touches.length) touchGestureOwner = undefined;
    if (touchGestureOwner || event.touches.length !== 2 || excluded(event.target) || Array.from(event.touches).some((touch) => excluded(touch.target))) return;
    initial = distance(event.touches);
  }, { passive: false, signal });
  surface.addEventListener("touchmove", (event) => {
    if (!initial || event.touches.length !== 2) { initial = 0; return; }
    const delta = (direction === "in" ? -1 : 1) * (distance(event.touches) - initial);
    if (!fired && !touchGestureOwner && delta >= Math.max(24, initial * .2)) {
      touchGestureOwner = controller;
      if (event.cancelable) event.preventDefault();
      fire();
    } else if (fired && touchGestureOwner === controller && event.cancelable) event.preventDefault();
  }, { passive: false, signal });
  const reset = (event: TouchEvent) => {
    initial = 0; fired = false;
    if (event.touches.length === 0) touchGestureOwner = undefined;
  };
  document.addEventListener("touchend", reset, { signal });
  document.addEventListener("touchcancel", (event) => {
    reset(event);
    if (touchGestureOwner === controller) touchGestureOwner = undefined;
  }, { signal });
  surface.addEventListener("wheel", (event) => {
    // Ctrl+mouse-wheel is native page zoom. Fractional, small pixel deltas are
    // the conservative trackpad signature; ambiguous/integer/line input wins.
    if (!event.ctrlKey || excluded(event.target) || event.deltaMode !== 0 || !Number.isFinite(event.deltaY) || Number.isInteger(event.deltaY) || Math.abs(event.deltaY) > 12 || event.deltaX !== 0) return;
    if (event.deltaY * (direction === "in" ? 1 : -1) <= 0) { wheelDistance = 0; fired = false; return; }
    if (performance.now() - lastWheelAction < 300) return;
    wheelDistance = Math.max(0, wheelDistance + event.deltaY * (direction === "in" ? 1 : -1));
    if (wheelTimer !== undefined) clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => { wheelDistance = 0; fired = false; }, 250);
    if (!fired && wheelDistance >= 80) { lastWheelAction = performance.now(); if (event.cancelable) event.preventDefault(); fire(); }
  }, { passive: false, signal });
  return () => {
    // Closing can detach the original touch target before touchend reaches
    // document. Release only this listener's claim; never another gesture's.
    if (touchGestureOwner === controller) touchGestureOwner = undefined;
    controller.abort();
    if (wheelTimer !== undefined) clearTimeout(wheelTimer);
  };
}
