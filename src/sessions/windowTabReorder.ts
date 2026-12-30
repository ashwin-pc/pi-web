/** Window-tab gestures only. The caller owns canonical order, persistence and selection. */
export function attachWindowTabReorder(tabs: HTMLElement, options: {
  writable(): boolean;
  move(id: string, target: string): void;
}) {
  let cancel: (() => void) | undefined;
  let suppressClick = false;
  let touchArmed = false;
  let dragging = false;
  const onTouchStart = (event: TouchEvent) => { if (event.touches.length > 1) cancel?.(); };
  const onTouchMove = (event: TouchEvent) => {
    if (event.touches.length > 1) { cancel?.(); return; }
    if (touchArmed && event.cancelable) event.preventDefault();
  };
  const tabAt = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('[role="tab"][data-lane]') : null;
  const onClick = (event: MouseEvent) => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false; event.preventDefault(); event.stopImmediatePropagation();
  };
  const onDown = (event: PointerEvent) => {
    suppressClick = false;
    if (!options.writable() || !event.isPrimary || event.button !== 0) return;
    const tab = tabAt(event.target);
    if (!tab) return;
    cancel?.();
    const start = event.clientX, startY = event.clientY;
    let armed = event.pointerType !== "touch";
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    dragging = false;
    let target: HTMLElement | undefined;
    const clearTarget = () => { target?.classList.remove("window-reorder-target"); target = undefined; };
    const finish = (commit: boolean) => {
      const destination = target?.dataset.lane;
      const wasDragging = dragging; dragging = false;
      if (holdTimer !== undefined) clearTimeout(holdTimer);
      touchArmed = false;
      clearTarget(); tab.classList.remove("window-reordering", "window-reorder-ready");
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", pointerCancel); window.removeEventListener("blur", abort); window.removeEventListener("keydown", key, true);
      cancel = undefined;
      if (wasDragging) suppressClick = true;
      if (commit && wasDragging && destination && options.writable()) options.move(tab.dataset.lane!, destination);
    };
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      // Before the hold, movement belongs to native scrolling/zooming, not arranging.
      if (!armed) { if (Math.hypot(next.clientX - start, next.clientY - startY) >= 8) finish(false); return; }
      if (!dragging && Math.abs(next.clientX - start) < 6) return;
      dragging = true; tab.classList.add("window-reordering"); next.preventDefault();
      const bounds = tabs.getBoundingClientRect();
      if (next.clientX < bounds.left + 24) tabs.scrollLeft -= 16;
      if (next.clientX > bounds.right - 24) tabs.scrollLeft += 16;
      const hit = tabAt(document.elementFromPoint(next.clientX, next.clientY));
      clearTarget();
      if (hit && hit !== tab && tabs.contains(hit)) { target = hit; target.classList.add("window-reorder-target"); }
    };
    const up = (next: PointerEvent) => { if (next.pointerId === event.pointerId) finish(true); };
    const abort = () => finish(false);
    const pointerCancel = (next: PointerEvent) => { if (next.pointerId === event.pointerId) abort(); };
    const key = (next: KeyboardEvent) => { if (next.key === "Escape") { next.preventDefault(); next.stopImmediatePropagation(); abort(); } };
    cancel = abort;
    if (!armed) holdTimer = setTimeout(() => { armed = true; touchArmed = true; tab.classList.add("window-reorder-ready"); }, 280);
    window.addEventListener("pointermove", move, { passive: false }); window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", pointerCancel); window.addEventListener("blur", abort); window.addEventListener("keydown", key, true);
  };
  tabs.addEventListener("pointerdown", onDown); tabs.addEventListener("click", onClick, true);
  tabs.addEventListener("touchstart", onTouchStart, { passive: true });
  tabs.addEventListener("touchmove", onTouchMove, { passive: false });
  return {
    cancel: () => cancel?.(),
    isDragging: () => dragging,
    dispose: () => { cancel?.(); tabs.removeEventListener("pointerdown", onDown); tabs.removeEventListener("click", onClick, true); tabs.removeEventListener("touchstart", onTouchStart); tabs.removeEventListener("touchmove", onTouchMove); },
  };
}
